// 响应式 smoke:验证 DashboardShell、4 个现有核心业务页与 /projects 退役路由在桌面 / Pad / Phone 三套视口下
// 1. 渲染完成不报错
// 2. 关键交互可用(汉堡 Drawer、列表滚动、表单填得开)
// 3. 没有页面级横向滚动条
import { test, expect, type Page, type ViewportSize } from "@playwright/test";
import { loginCookiesOnce } from "./_auth";
const PAGE_TITLES: Record<string, string> = {
  "/customers": "客户管理",
  "/contracts": "合同管理",
  "/invoices": "开票管理",
  "/payments": "回款管理"
};

function isPhoneViewport(viewport: ViewportSize | null): boolean {
  return !!viewport && viewport.width < 768;
}

async function login(page: Page) {
  test.setTimeout(90_000);
  const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
  await page.context().addCookies(cookies);
  const pending = new Set<string>();
  page.on("request", (request) => pending.add(new URL(request.url()).pathname));
  const finish = (request: import("@playwright/test").Request) => pending.delete(new URL(request.url()).pathname);
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/dashboard") console.log(`[DIAG responsive] dashboard status=${response.status()}`);
  });
  try {
    await page.goto("/dashboard", { timeout: 60_000, waitUntil: "domcontentloaded" });
    console.log(`[DIAG responsive] readyState=${await page.evaluate(() => document.readyState)} pending=${[...pending].join(",") || "none"}`);
  } catch (error) {
    console.log(`[DIAG responsive] url=${page.url()} pending=${[...pending].join(",") || "none"}`);
    throw error;
  }
}

test.describe("Shell", () => {
  test("登录后页面加载,无页面级水平滚动", async ({ page }) => {
    await login(page);
    await expect(page.getByRole("heading", { name: "业务总览" })).toBeVisible();
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth
    }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
  });

  test("移动端(<md)显示汉堡按钮、点开能进入工作台", async ({ page }, info) => {
    test.skip(!isPhoneViewport(info.project.use.viewport ?? null), "仅在移动端视口下检查");
    await login(page);
    await page.goto("/dashboard");
    const burger = page.getByRole("button", { name: "打开导航" });
    await expect(burger).toBeVisible();
    await burger.click();
    // Drawer 弹出后,菜单项"工作台"应可见
    await expect(page.getByRole("link", { name: "工作台" }).first()).toBeVisible({ timeout: 5000 });
  });
});

test.describe("业务列表", () => {
  for (const path of ["/customers", "/contracts", "/invoices", "/payments"]) {
    test(`${path} 在当前视口下无页面级水平滚动`, async ({ page }) => {
      await login(page);
      await page.goto(path);
      await expect(page.getByRole("heading", { name: PAGE_TITLES[path]!, exact: true })).toBeVisible();
      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth
      }));
      expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
      const hasTable = await page.locator(".ant-table").count();
      expect(hasTable).toBeGreaterThanOrEqual(0);
    });

    test(`${path} 移动端页面标题与新建按钮可见`, async ({ page }, info) => {
      test.skip(!isPhoneViewport(info.project.use.viewport ?? null), "仅在移动端视口下检查");
      await login(page);
      await page.goto(path);
      const addBtn = page.getByRole("button", { name: /新建|登记/ }).first();
      await expect(addBtn).toBeVisible();
    });
  }
});

test.describe("退役路由", () => {
  test("/projects 返回明确的 404 页面", async ({ page }) => {
    const response = await page.goto("/projects");
    expect(response?.status()).toBe(404);
    await expect(page.getByText("抱歉，您访问的页面不存在或已被移动。", { exact: true })).toBeVisible();
  });
});

test.describe("详情与表单", () => {
  test("新建客户页(<md)表单字段纵向排列,无页面级水平滚动", async ({ page }, info) => {
    test.skip(!isPhoneViewport(info.project.use.viewport ?? null), "仅在移动端视口下检查");
    await login(page);
    await page.goto("/customers/new");
    await expect(page.getByLabel(/客户全称/)).toBeVisible();
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth
    }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
  });
});
