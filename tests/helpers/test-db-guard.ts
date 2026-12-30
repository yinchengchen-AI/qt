/**
 * 真实 DB 写集成测试的库级安全防线：
 * - 本地只允许显式隔离测试库 /qt_biz_ci_test（绝不碰本地 dev 库 /qt_biz）；
 * - GitHub Actions 临时 runner（GITHUB_ACTIONS === 'true' 且数据库 URL 主机为 loopback）
 *   允许其一次性 service 库（CI workflow 中库名为 /qt_biz）。
 * 其它环境（例如本机手动设 CI=true 指向 localhost/qt_biz）一律拒绝执行写测试。
 */
export function assertAllowedTestDatabaseUrl(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  env: Record<string, string | undefined> = process.env,
): URL {
  if (!databaseUrl) {
    throw new Error('拒绝在非隔离库运行测试：DATABASE_URL 未设置');
  }
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('拒绝在非隔离库运行测试：DATABASE_URL 不是合法 URL');
  }
  const isIsolatedTestDb = url.pathname === '/qt_biz_ci_test';
  const isGithubActionsLoopback =
    env.GITHUB_ACTIONS === 'true' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!isIsolatedTestDb && !isGithubActionsLoopback) {
    throw new Error(
      `拒绝在非隔离库运行测试：DATABASE_URL 必须指向 /qt_biz_ci_test 或 GitHub Actions 本机临时库，当前为 ${url.pathname} (host=${url.hostname})`,
    );
  }
  return url;
}
