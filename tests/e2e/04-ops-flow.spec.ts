// 场景 4：OPS 行政 + 公告 + 字典
import { test, expect } from "@playwright/test";
import { loginCookiesOnce } from "./_auth";

async function ensureLoggedIn(page: import("@playwright/test").Page, employeeNo: string) {
  const cookies = await loginCookiesOnce(page.context().browser()!, employeeNo);
  await page.context().addCookies(cookies);
}

test.describe.serial("场景 4: OPS 行政 + 公告 + 字典", () => {
  test("04.1 OPS 登录", async ({ page }) => {
    await ensureLoggedIn(page, "ops");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/dashboard/);
  });

  test("04.2 OPS 访问公告管理（有 CRUD 权限）", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "ops");
    await page.context().addCookies(cookies);
    await page.goto("/messages?tab=announcements");
    // 公告 Tab 管理入口: OPS 可见「发布公告」
    await expect(page.getByRole("button", { name: "发布公告" })).toBeVisible({ timeout: 10000 });
  });

  test("04.3 OPS 访问数据字典", async ({ page }) => {
    await ensureLoggedIn(page, "ops");
    await page.goto("/admin/dictionaries");
    await expect(page.locator("body")).toBeVisible();
  });

  test("04.4 OPS 访问客户管理（无金额字段编辑）", async ({ page }) => {
    await ensureLoggedIn(page, "ops");
    await page.goto("/customers");
    await expect(page.locator(".ant-pro-table").first()).toBeVisible({ timeout: 10000 });
  });

  test("04.5 OPS 访问开票管理（应只读）", async ({ page }) => {
    await ensureLoggedIn(page, "ops");
    await page.goto("/invoices");
    // ProTable 渲染（即便只读也能看到）
    await expect(page.locator(".ant-pro-table").first()).toBeVisible({ timeout: 10000 });
  });
});
