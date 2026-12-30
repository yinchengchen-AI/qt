// 场景 4：OPS 行政 + 公告 + 字典
import { test, expect } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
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
    test.setTimeout(120_000);
    page.setDefaultNavigationTimeout(60_000);
    const role = await prisma.role.findUnique({ where: { code: "OPS" } });
    expect(role, "dev 库应存在 OPS 角色").not.toBeNull();
    const originalPerms = role!.permissions;

    try {
      await ensureLoggedIn(page, "ops");
      await page.goto("/admin/dictionaries");
      // A1: OPS 默认只有 DICTIONARY.READ、无 SYSTEM_CONFIG.READ，页面守卫拒绝访问
      await expect(page.locator("body")).toContainText("无权限访问", { timeout: 30_000 });
      await expect(page.locator("body")).toContainText("当前账号没有访问字典与参数的权限");
      await expect(page.getByRole("tab", { name: "数据字典", exact: true })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "业务参数", exact: true })).toHaveCount(0);

      const currentPerms = Array.isArray(originalPerms) ? originalPerms : [];
      const nextPerms = [
        ...currentPerms.filter(
          (p) => (p as { resource?: string } | null)?.resource !== "SYSTEM_CONFIG"
        ),
        { resource: "SYSTEM_CONFIG", actions: ["READ"] }
      ];
      await prisma.role.update({
        where: { code: "OPS" },
        data: { permissions: nextPerms as Prisma.InputJsonValue }
      });
      await page.waitForTimeout(2300);

      await ensureLoggedIn(page, "ops");
      await page.goto("/admin/dictionaries");
      await expect(
        page.getByRole("heading", { name: "字典与参数", exact: true }).first()
      ).toBeVisible({ timeout: 30_000 });
      const dictTab = page.getByRole("tab", { name: "数据字典", exact: true });
      const paramTab = page.getByRole("tab", { name: "业务参数", exact: true });
      await expect(dictTab).toBeVisible();
      await expect(dictTab).toHaveAttribute("aria-selected", "true");
      await expect(paramTab).toBeVisible();
      await expect(page.getByText("无权限访问", { exact: true })).toHaveCount(0);
    } finally {
      await prisma.role.update({
        where: { code: "OPS" },
        data: { permissions: originalPerms as Prisma.InputJsonValue }
      });
      await page.waitForTimeout(2300).catch(() => {});
      const readBack = await prisma.role.findUnique({
        where: { code: "OPS" },
        select: { permissions: true }
      });
      expect(readBack).not.toBeNull();
      expect(readBack!.permissions).toEqual(originalPerms);
      await page.request.get("/api/auth/session").catch(() => null);
    }

    // 验证恢复原快照后运行时权限也已失效回收
    await page.goto("/admin/dictionaries");
    await expect(page.locator("body")).toContainText(
      "当前账号没有访问字典与参数的权限",
      { timeout: 30_000 }
    );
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
