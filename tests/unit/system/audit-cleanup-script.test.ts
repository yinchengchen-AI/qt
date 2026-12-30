import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = join(process.cwd(), 'scripts/prod/audit-cleanup.sh');
let tempDirs: string[] = [];

function runCleanupScript(options: {
  response?: string;
  cronSecret?: string | null;
  args?: string[];
  curlExit?: number;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'qt-audit-cleanup-test-'));
  tempDirs.push(dir);
  const argsFile = join(dir, 'curl-args.txt');
  const dockerArgsFile = join(dir, 'docker-args.txt');
  const fakeCurl = join(dir, 'curl');
  const fakeDocker = join(dir, 'docker');
  const fakePsql = join(dir, 'psql');
  writeFileSync(
    fakeCurl,
    [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$@" > "$CURL_ARGS_FILE"',
      'if [[ -n "${FAKE_CURL_RESPONSE:-}" ]]; then printf "%s" "$FAKE_CURL_RESPONSE"; fi',
      'exit "${FAKE_CURL_EXIT:-0}"',
      '',
    ].join('\n'),
  );
  chmodSync(fakeCurl, 0o755);
  for (const stub of [fakeDocker, fakePsql]) {
    writeFileSync(
      stub,
      [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "$@" >> "$DOCKER_ARGS_FILE"',
        'echo "blocked direct DB tool in test" >&2',
        'exit 97',
        '',
      ].join('\n'),
    );
    chmodSync(stub, 0o755);
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH ?? ''}`,
    APP_URL: 'http://127.0.0.1:3999',
    CURL_ARGS_FILE: argsFile,
    DOCKER_ARGS_FILE: dockerArgsFile,
    FAKE_CURL_RESPONSE: options.response ?? '',
    FAKE_CURL_EXIT: String(options.curlExit ?? 0),
  };
  if (options.cronSecret === undefined || options.cronSecret === null) {
    delete env.CRON_SECRET;
  } else {
    env.CRON_SECRET = options.cronSecret;
  }

  const result = spawnSync('bash', [SCRIPT_PATH, ...(options.args ?? [])], {
    env,
    encoding: 'utf8',
  });
  const curlArgs = existsSync(argsFile)
    ? readFileSync(argsFile, 'utf8').trim().split('\n').filter(Boolean)
    : [];
  const dockerArgs = existsSync(dockerArgsFile)
    ? readFileSync(dockerArgsFile, 'utf8').trim().split('\n').filter(Boolean)
    : [];
  return { ...result, curlArgs, dockerArgs };
}

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe('audit-cleanup.sh 安全包装', () => {
  it('脚本不再包含直连 psql DELETE，而是 curl 调用应用归档接口', () => {
    const sh = readFileSync('scripts/prod/audit-cleanup.sh', 'utf8');
    expect(sh).not.toContain('docker exec');
    expect(sh).not.toMatch(/DELETE\s+FROM/i);
    expect(sh).toContain('/api/jobs/audit-log-archive');
    expect(sh).toContain('x-cron-secret');
  });

  it.each([null, ''])('CRON_SECRET 为 %s 时 stderr 报错并退出 1，绝不调用 curl', (cronSecret) => {
    const r = runCleanupScript({ cronSecret });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('CRON_SECRET');
    expect(r.curlArgs).toEqual([]);
  });

  it('code=0 成功时 exit 0、stdout 保留紧凑 at 字段，并带 x-cron-secret 与 force:true 调接口且不泄露 secret', () => {
    const secret = 'super-secret-cron-token-9988';
    const response = JSON.stringify({
      code: 0,
      data: {
        at: '2026-12-29T04:00:00.000Z',
        results: [{ job: 'audit-log-archive', created: 0, scanned: 3, updated: 3, durationMs: 15 }],
        skipped: false,
        jobRun: { id: 'jr-1', status: 'SUCCESS' },
      },
    });
    const r = runCleanupScript({ cronSecret: secret, response, args: ['5'] });

    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"at":"2026-12-29T04:00:00.000Z"');
    expect(r.stdout).toContain('已忽略');
    expect(`${r.stdout}${r.stderr}`).not.toContain(secret);
    expect(r.dockerArgs).toEqual([]);
    expect(r.curlArgs).toContain(`x-cron-secret: ${secret}`);
    expect(r.curlArgs).toContain('{"force":true}');
    expect(r.curlArgs).toContain('600');
    expect(r.curlArgs).toContain('http://127.0.0.1:3999/api/jobs/audit-log-archive');
  });

  it('并发执行 skipped=true 时打印明确跳过说明并以 0 退出', () => {
    const response = JSON.stringify({
      code: 0,
      data: {
        at: '2026-12-29T04:00:00.000Z',
        results: [],
        skipped: true,
        jobRun: null,
      },
    });
    const r = runCleanupScript({ cronSecret: 'secret-ok', response });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('跳过');
    expect(r.stdout).toContain('"at":"2026-12-29T04:00:00.000Z"');
  });

  it('API 返回 code 非 0 时 exit 1 且不泄露 CRON_SECRET', () => {
    const secret = 'never-print-this-secret-777';
    const r = runCleanupScript({
      cronSecret: secret,
      response: JSON.stringify({ code: 500, message: '内部服务异常', data: null }),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('内部服务异常');
    expect(`${r.stdout}${r.stderr}`).not.toContain(secret);
  });

  it('code=0 但 results[0].error 存在时 exit 1 并在 stderr 输出失败原因', () => {
    const r = runCleanupScript({
      cronSecret: 'secret-ok',
      response: JSON.stringify({
        code: 0,
        data: {
          at: '2026-12-29T04:00:00.000Z',
          results: [{ job: 'audit-log-archive', error: 'MinIO HeadObject 校验失败' }],
          skipped: false,
          jobRun: { id: 'jr-failed', status: 'FAILED' },
        },
      }),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('MinIO HeadObject 校验失败');
  });

  it('响应非合法 JSON 时通过 pipefail 以非 0 退出', () => {
    const r = runCleanupScript({ cronSecret: 'secret-ok', response: '{not-json' });
    expect(r.status).not.toBe(0);
  });

  it('curl 本身失败（HTTP 非 2xx 等）时立即非 0 退出', () => {
    const r = runCleanupScript({ cronSecret: 'secret-ok', curlExit: 22, response: '' });
    expect(r.status).toBe(22);
    expect(`${r.stdout}${r.stderr}`).not.toContain('secret-ok');
  });
});
