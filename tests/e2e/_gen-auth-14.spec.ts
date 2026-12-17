// 一次性脚本: 登录 admin 存 storageState, 供 14-* test 复用
// 用法: npx playwright test _gen-auth-14 --project=chromium
import { test } from "@playwright/test";
import { ensureValidStorageState } from "./_auth";

const STORAGE_STATE_PATH = "tests/e2e/.auth/14-admin.json";

test("生成 admin storage state", async ({ browser }) => {
  await ensureValidStorageState(browser, "admin", STORAGE_STATE_PATH);
});
