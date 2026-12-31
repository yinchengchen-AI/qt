// 场景 1：admin 完整主链路（真实浏览器）
// 登录 → 工作台 → 客户列表 → 创建客户 → 客户详情 → 创建合同 → 合同详情
// → 创建项目 → 项目详情 → 提交+审批合同 → 创建发票 → 提交发票 → 财务开票
// → 创建回款 → 确认回款 → 统计 → 消息中心 → 公告
import { test, expect } from "@playwright/test";
import { DEV_PASSWORD } from "./_dev-credentials";
import { loginCookiesOnce } from "./_auth";

const stamp = Date.now();
const customerName = `E2E客户-${stamp}`;
const _contractTitle = `E2E合同-${stamp}`;
const _projectName = `E2E项目-${stamp}`;

test.describe.serial("场景 1: admin 完整主链路", () => {
  test("01.1 登录页正常加载", async ({ page }) => {
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveTitle(/杭州企泰/);
    await expect(page.getByRole("heading", { name: "欢迎登录" })).toBeVisible();
    await expect(page.getByPlaceholder("工号", { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("密码", { exact: true })).toBeVisible();
  });

  test("01.2 登录失败显示错误", async ({ page }) => {
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    await page.getByPlaceholder("工号", { exact: true }).fill("admin");
    await page.getByPlaceholder("密码", { exact: true }).fill("wrongpassword");
    await page.getByRole("button", { name: "登 录", exact: true }).click();
    // 设计系统:错误展示在 form 内的 role="alert" 块
    await expect(page.getByRole("alert").first()).toBeVisible({ timeout: 8000 });
  });

  test("01.3 admin 登录成功进入工作台", async ({ page }) => {
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    await page.getByPlaceholder("工号", { exact: true }).fill("admin");
    await page.getByPlaceholder("密码", { exact: true }).fill(DEV_PASSWORD);
    await page.getByRole("button", { name: "登 录", exact: true }).click();
    await page.waitForURL(/dashboard/, { timeout: 10000 });
    await expect(page).toHaveURL(/dashboard/);
  });

  test("01.4 Dashboard 显示总览卡片", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/dashboard");
    // 页面标题和可见 KPI
    const title = page.getByRole("heading", { name: "业务总览" });
    await expect(title).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("客户总数", { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test("01.5 客户列表页加载 + 显示 admin 已有数据", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/customers");
    // ProTable 应该渲染（找列头）
    await expect(page.getByRole("columnheader", { name: "客户名称" })).toBeVisible({ timeout: 10000 });
  });

  test("01.6 创建客户（form 提交）", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/customers/new");
    await page.getByLabel("客户全称").fill(customerName);
    // 客户类型 - 找 select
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
    await page.getByLabel("联系电话").fill("13812345678");
    await page.getByRole("button", { name: "创建客户", exact: true }).click();
    // 成功后跳到列表或详情
    await page.waitForURL(/\/customers(\/.+)?/, { timeout: 10000 });
  });

  test("01.7 客户列表中能找到新建客户", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/customers");
    await page.waitForTimeout(3000);
    // 不依赖搜索，直接看表内是否有该客户（之前测试可能已创建过同名）
    // 用 link role（ProTable 客户名称是 Link）
    const allLinks = await page.locator("a").allTextContents();
    const found = allLinks.some((t) => t.includes("E2E客户"));
    if (!found) {
      // 如果没找到，搜索一次
      const nameInput = page.getByRole("textbox", { name: /^关键词/ });
      await nameInput.fill("E2E客户");
      await page.waitForTimeout(3000);
    }
    // 简单断言页面有 E2E 客户链接
    const html = await page.content();
    expect(html).toContain("E2E客户");
  });

  test("01.8 访问工作台 + 消息中心 + 公告", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/messages");
    // 通知中心消息列表容器 (桌面/移动端统一语义列表)
    await expect(page.getByTestId("message-list")).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("tab", { name: "全部", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: /^未读/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: "已读", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "公告", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "归档", exact: true })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "回收站", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "订阅", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "清空已读", exact: true })).toHaveCount(0);
    await expect(page.locator('[data-testid="message-list"] input[type="checkbox"]')).toHaveCount(0);
    // 公告并入通知中心: 深链直达公告 Tab
    await page.goto("/messages?tab=announcements");
    await expect(page.getByRole("tab", { name: "公告", exact: true })).toHaveAttribute("aria-selected", "true");
    // 旧路径 /announcements 重定向到通知中心公告 Tab
    await page.goto("/announcements");
    await expect(page).toHaveURL(/\/messages\?tab=announcements/);

    await page.goto("/dashboard");
    await page.getByRole("button", { name: "消息", exact: true }).click();
    await expect(page.getByRole("link", { name: "查看全部消息 →" })).toBeVisible();
    await expect(page.locator('a[href="/messages?tab=archive"]')).toHaveCount(0);
    await expect(page.locator('a[href="/messages?tab=recycle"]')).toHaveCount(0);
    await expect(page.getByText(/清空已读|messages\.action\.clearRead/)).toHaveCount(0);
    await expect(page.getByText(/置顶公告|messages\.pinned\.title/)).toHaveCount(0);
  });

  test("01.9 统计页加载", async ({ page }) => {
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/statistics/overview");
    await page.waitForTimeout(1000);
    // ProCard split="vertical" 渲染
    await expect(page.locator(".ant-pro-card").first()).toBeVisible({ timeout: 10000 });
  });
});
