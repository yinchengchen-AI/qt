import { test, expect, type Locator } from "@playwright/test";
import { loginCookiesOnce } from "./_auth";

async function ensureSubmenuOpen(titleLocator: Locator) {
  const li = titleLocator.locator("xpath=..");
  await expect(async () => {
    const cls = (await li.getAttribute("class")) ?? "";
    if (!cls.includes("ant-menu-submenu-open")) {
      await titleLocator.click();
    }
    await expect(li).toHaveClass(/ant-menu-submenu-open/, { timeout: 2000 });
  }).toPass({ timeout: 10_000 });
}

test("从用户管理进入部门管理后切换启用筛选不触发缓存类型冲突", async ({ page }) => {
  const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
  await page.context().addCookies(cookies);

  const departmentsResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/api/departments?pageSize=500&tree=true&includeInactive=true") &&
      response.ok()
  );
  await page.goto("/admin/users");
  await departmentsResponse;
  if ((page.viewportSize()?.width ?? 1024) < 768) {
    await page.getByRole("button", { name: "打开导航" }).click();
  }
  const menuScope = (page.viewportSize()?.width ?? 1024) < 768
    ? page.locator(".qt-nav-drawer")
    : page.locator(".ant-layout-sider");
  const empTitle = menuScope.locator(".ant-menu-submenu-title").filter({ hasText: "员工管理" }).first();
  await ensureSubmenuOpen(empTitle);
  await page.getByRole("link", { name: "部门管理", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/departments$/);
  await expect(page.getByRole("heading", { name: "部门管理", exact: true })).toBeVisible();

  await page.getByRole("switch", { name: "含停用 仅启用" }).click();

  await expect(page.getByRole("tree")).toBeVisible();
  await expect(page.getByText("500", { exact: true })).toHaveCount(0);
});
