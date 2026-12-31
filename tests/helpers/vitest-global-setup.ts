import { assertAllowedTestDatabaseUrl } from "./test-db-guard";

/**
 * Vitest 全局启动守卫：所有测试文件（包括未逐个接入 test-db-guard 的历史用例）
 * 在启动前统一校验 DATABASE_URL，拒绝误连日常开发库或生产库。
 */
export default function setup(): void {
  assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
}
