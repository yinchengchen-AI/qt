import { describe, expect, it } from 'vitest';
import { assertAllowedTestDatabaseUrl } from '@/tests/helpers/test-db-guard';

const LOCAL_QT_BIZ = 'postgresql://qitai:qitai_pass@localhost:5432/qt_biz?schema=public';
const LOCAL_CI_DB = 'postgresql://qitai:qitai_pass@localhost:5432/qt_biz_ci_test?schema=public';

describe('测试库写操作安全防线', () => {
  it('本地显式隔离库 /qt_biz_ci_test 允许执行', () => {
    const u = assertAllowedTestDatabaseUrl(LOCAL_CI_DB, {});
    expect(u.pathname).toBe('/qt_biz_ci_test');
    expect(u.hostname).toBe('localhost');
  });

  it('非 GitHub Actions 环境下本机 /qt_biz（dev 库）一律拒绝，即使设 CI=true', () => {
    expect(() => assertAllowedTestDatabaseUrl(LOCAL_QT_BIZ, {})).toThrow(/拒绝在非隔离库运行测试/);
    expect(() =>
      assertAllowedTestDatabaseUrl(LOCAL_QT_BIZ, { GITHUB_ACTIONS: 'false' }),
    ).toThrow(/拒绝在非隔离库运行测试/);
  });

  it('GitHub Actions=true 且 loopback 主机时允许 CI 临时 service 库 /qt_biz', () => {
    const u = assertAllowedTestDatabaseUrl(LOCAL_QT_BIZ, { GITHUB_ACTIONS: 'true' });
    expect(u.pathname).toBe('/qt_biz');
  });

  it('即使 GITHUB_ACTIONS=true 也不放行非 loopback 远端主机数据库', () => {
    const remoteUrl = 'postgresql://qitai:qitai_pass@192.0.2.10:5432/qt_biz?schema=public';
    expect(() => assertAllowedTestDatabaseUrl(remoteUrl, { GITHUB_ACTIONS: 'true' })).toThrow(
      /拒绝在非隔离库运行测试/,
    );
  });

  it('DATABASE_URL 缺失或非法 URL 时拒绝执行', () => {
    expect(() => assertAllowedTestDatabaseUrl('', {})).toThrow(/拒绝在非隔离库运行测试/);
    expect(() => assertAllowedTestDatabaseUrl('not-a-url', { GITHUB_ACTIONS: 'true' })).toThrow(
      /拒绝在非隔离库运行测试/,
    );
  });
});
