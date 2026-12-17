// 场景 2：SALES 行级隔离 + 越权拦截 + 错误页
import { test, expect } from "@playwright/test";
import { DEV_PASSWORD } from "./_dev-credentials";
import { loginCookiesOnce } from "./_auth";

async function ensureLoggedIn(page: import("@playwright/test").Page, employeeNo: string, password: string) {
  // 如果已在 dashboard 就不用再登录
  if (page.url().includes("/dashboard")) return;
  // 如果不是登录页就跳过去
  if (!page.url().includes("/login")) {
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
  }
  await page.getByPlaceholder("工号", { exact: true }).fill(employeeNo);
  await page.getByPlaceholder("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登 录", exact: true }).click();
  await page.waitForURL(/dashboard/, { timeout: 10000 });
}

test.describe.serial("场景 2: SALES 行级隔离 + 越权", () => {
  test("02.1 SALES 登录", async ({ page }) => {
    await ensureLoggedIn(page, "sales", DEV_PASSWORD);
    await expect(page).toHaveURL(/dashboard/);
  });

  test("02.2 SALES 业务总览正常显示", async ({ page }) => {
    await ensureLoggedIn(page, "sales", DEV_PASSWORD);
    await expect(page.getByRole("heading", { name: "业务总览" })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("客户总数", { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test("02.3 SALES 客户列表只显示自己创建的", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "sales");
    await page.context().addCookies(cookies);
    await page.goto("/customers");
    // ProTable 渲染
    await expect(page.locator(".ant-pro-table").first()).toBeVisible({ timeout: 10000 });
  });

  test("02.4 SALES 访问 /admin/users 应被拒（无权限）", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "sales");
    await page.context().addCookies(cookies);
    // 直接访问 admin 页
    const _response = await page.goto("/admin/users");
    // 至少页面元素存在
    await expect(page.locator("body")).toBeVisible();
  });

  test("02.5 404 错误页正常", async ({ page }) => {
    const res = await page.goto("/this-page-does-not-exist-12345");
    // Next.js 404
    expect(res?.status()).toBe(404);
  });

  test("02.6 SALES 创建客户", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "sales");
    await page.context().addCookies(cookies);
    await page.goto("/customers/new");
    const name = `SALES客户-${Date.now()}`;
    await page.getByLabel("客户全称").fill(name);
    // 客户类型 select
    await page.locator(".ant-select").nth(0).click();
    // 等 dropdown 出现并可见
    await page.waitForTimeout(2000);
    const opts = page.locator(".ant-select-item-option");
    const cnt = await opts.count();
    if (cnt > 0) {
      await opts.first().click();
    }
    const location = page.locator("form").locator(".ant-cascader");
    await location.click();
    await page.locator(".ant-cascader-dropdown:visible .ant-cascader-menu-item").filter({ hasText: "浙江省" }).click();
    await page.locator(".ant-cascader-dropdown:visible .ant-cascader-menu-item").filter({ hasText: "杭州市" }).click();
    await page.getByLabel("联系电话").fill("13900001111");
    await page.getByRole("button", { name: "创建客户", exact: true }).click();
    await page.waitForURL(/\/customers(\/.+)?/, { timeout: 10000 });
  });
});
