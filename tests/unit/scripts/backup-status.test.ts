import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HAS_ARG_FN = `
has_arg() {
  local needle="$1"
  shift
  local arg
  for arg in "$@"; do
    if [ "$arg" = "$needle" ]; then return 0; fi
  done
  return 1
}
`;

const DOCKER_MOCK = `#!/usr/bin/env bash
set -u
printf '%s\\n' "$*" >> "$MOCK_DOCKER_LOG"
${HAS_ARG_FN}
if has_arg pg_dump "$@"; then
  if [ "\${MOCK_FAIL_DUMP:-0}" = "1" ]; then
    echo "mock pg_dump failed" >&2
    exit 5
  fi
  printf 'FAKE_DUMP_BYTES'
  exit 0
fi
if has_arg pg_restore "$@"; then
  printf 'entry-1\\nentry-2\\n'
  exit 0
fi
exit 0
`;

const MC_MOCK = `#!/usr/bin/env bash
set -u
printf '%s\\n' "$*" >> "$MOCK_MC_LOG"
${HAS_ARG_FN}
if has_arg cp "$@"; then
  if [ "\${MOCK_FAIL_MC_CP:-0}" = "1" ]; then
    echo "mock mc cp failed" >&2
    exit 7
  fi
fi
exit 0
`;

const MV_MOCK = `#!/usr/bin/env bash
set -u
if [ -n "\${MOCK_MV_LOG:-}" ]; then
  printf '%s\\n' "$*" >> "$MOCK_MV_LOG"
fi
exec /bin/mv "$@"
`;

describe("scripts/prod/backup.sh 真实脚本离线状态写入", () => {
  let tmpRoot = "";
  let mockBinDir = "";
  let mockMcPath = "";
  let caseSeq = 0;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qt-backup-status-"));
    mockBinDir = path.join(tmpRoot, "bin");
    fs.mkdirSync(mockBinDir, { recursive: true });
    fs.writeFileSync(path.join(mockBinDir, "docker"), DOCKER_MOCK, "utf8");
    fs.chmodSync(path.join(mockBinDir, "docker"), 0o755);
    fs.writeFileSync(path.join(mockBinDir, "mv"), MV_MOCK, "utf8");
    fs.chmodSync(path.join(mockBinDir, "mv"), 0o755);
    mockMcPath = path.join(mockBinDir, "mc");
    fs.writeFileSync(mockMcPath, MC_MOCK, "utf8");
    fs.chmodSync(mockMcPath, 0o755);
  });

  afterAll(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function runBackup(extraEnv: Record<string, string>, prepare?: (caseDir: string) => void) {
    caseSeq += 1;
    const caseDir = path.join(tmpRoot, `case-${caseSeq}`);
    fs.mkdirSync(caseDir, { recursive: true });
    prepare?.(caseDir);
    const statusPath = path.join(caseDir, "last-backup.json");
    const tmpStatusPath = path.join(caseDir, "last-backup.json.tmp");
    const dockerLog = path.join(caseDir, "docker.log");
    const mcLog = path.join(caseDir, "mc.log");
    const mvLog = path.join(caseDir, "mv.log");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${mockBinDir}:${process.env.PATH ?? ""}`,
      MC: mockMcPath,
      BACKUP_DIR: caseDir,
      DOCKER_PG: "mock-pg",
      BACKUP_MIRROR_MINIO: "1",
      MINIO_ACCESS_KEY: "mock-access-key",
      MINIO_SECRET_KEY: "mock-secret-key",
      MINIO_ENDPOINT: "http://127.0.0.1:9000",
      MINIO_ALIAS: "local",
      MINIO_BACKUP_BUCKET: "qt-backups",
      DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/mockdb",
      MIGRATION_DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/mockdb",
      DAYS_TO_KEEP: "30",
      MOCK_FAIL_DUMP: "0",
      MOCK_FAIL_MC_CP: "0",
      MOCK_DOCKER_LOG: dockerLog,
      MOCK_MC_LOG: mcLog,
      MOCK_MV_LOG: mvLog,
      ...extraEnv,
    };
    const res = spawnSync("bash", ["scripts/prod/backup.sh"], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    const readLog = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
    return {
      res,
      statusPath,
      tmpStatusPath,
      mvLog,
      dockerLog: readLog(dockerLog),
      mcLog: readLog(mcLog),
      readStatus: (): Record<string, unknown> => JSON.parse(fs.readFileSync(statusPath, "utf8")),
    };
  }

  it("A 全成功且镜像开启：ok=true、minioMirrored=true 且状态文件已原子落盘", () => {
    const r = runBackup({});
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(0);
    const status = r.readStatus();
    expect(status).toMatchObject({ ok: true, minioMirrored: true, exitCode: 0 });
    expect(Number(status.sizeBytes)).toBeGreaterThan(0);
    expect(fs.existsSync(r.tmpStatusPath)).toBe(false);
    expect(r.dockerLog).toContain("pg_dump");
    expect(r.mcLog).toContain("cp ");
  });

  it("B MinIO 镜像 cp 失败：脚本非零退出且状态 ok=false、minioMirrored=false、exitCode 不被 trap 改写", () => {
    const r = runBackup({ MOCK_FAIL_MC_CP: "1" });
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(7);
    expect(r.readStatus()).toMatchObject({ ok: false, minioMirrored: false, exitCode: 7 });
    expect(r.mcLog).toContain("cp ");
    expect(fs.existsSync(r.tmpStatusPath)).toBe(false);
  });

  it("C pg_dump 失败：脚本非零退出、镜像未执行且状态 ok=false、minioMirrored=false", () => {
    const r = runBackup({ MOCK_FAIL_DUMP: "1" });
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(5);
    expect(r.readStatus()).toMatchObject({ ok: false, minioMirrored: false, exitCode: 5 });
    expect(r.dockerLog).toContain("pg_dump");
    expect(r.mcLog).not.toContain("cp ");
    expect(fs.existsSync(r.tmpStatusPath)).toBe(false);
  });

  it("D 显式关闭 MinIO 镜像：脚本成功但 minioMirrored=false", () => {
    const r = runBackup({ BACKUP_MIRROR_MINIO: "0" });
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(0);
    expect(r.readStatus()).toMatchObject({ ok: true, minioMirrored: false, exitCode: 0 });
    expect(fs.existsSync(r.tmpStatusPath)).toBe(false);
  });

  it("E 文件名含双引号与反斜杠时 last-backup.json 仍是合法 JSON 且 fileName 指向真实文件", () => {
    const r = runBackup({
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/mock"q\\db',
      MIGRATION_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/mock"q\\db',
    });
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(0);
    const status = r.readStatus();
    expect(String(status.fileName)).toContain('mock"q\\db');
    expect(fs.existsSync(path.join(path.dirname(r.statusPath), String(status.fileName)))).toBe(true);
    expect(status).toMatchObject({ ok: true, minioMirrored: true });
  });

  it("F 临时状态文件写入失败时不执行 mv，保留原有状态文件且不覆盖", () => {
    const sentinel = '{"sentinel":true}\n';
    const r = runBackup({}, (caseDir) => {
      fs.writeFileSync(path.join(caseDir, "last-backup.json"), sentinel, "utf8");
      fs.mkdirSync(path.join(caseDir, "last-backup.json.tmp"), { recursive: true });
      fs.writeFileSync(path.join(caseDir, "last-backup.json.tmp", "keep"), "x", "utf8");
    });
    expect(r.res.error).toBeUndefined();
    expect(r.res.status).toBe(0);
    expect(fs.existsSync(r.mvLog)).toBe(false);
    expect(fs.readFileSync(r.statusPath, "utf8")).toBe(sentinel);
  });
});
