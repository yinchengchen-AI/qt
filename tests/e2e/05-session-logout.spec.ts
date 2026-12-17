// 场景 5：会话生命周期 + 登出 + 多用户切换
import { test } from "@playwright/test";
import { DEV_PASSWORD } from "./_dev-credentials";
import { loginCookiesOnce } from "./_auth";

test.describe.serial("场景 5: 会话生命周期", () => {
  test("05.1 登出后再访问 dashboard 应跳回登录", async ({ page }) => {
    // 辅助 admin 登录使用已验证的测试会话
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/dashboard");

    // 找登出按钮（右上角下拉）
    // ProLayout 通常在 user dropdown
    // 直接调 next-auth signout endpoint
    await page.goto("/api/auth/signout");
    // NextAuth signout 页有 "Sign out" 按钮
    const signoutBtn = page.getByRole("button", { name: /Sign out|登出|注销/ });
    if (await signoutBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await signoutBtn.click();
    }
    await page.waitForTimeout(1000);

    // 再访问 dashboard 应该被 redirect 到 /login
    await page.goto("/dashboard");
    await page.waitForURL(/login/, { timeout: 10000 });
  });

  test("05.2 同一浏览器切换 admin → sales", async ({ page, context }) => {
    test.setTimeout(90_000);
    // 清 cookies
    await context.clearCookies();
    // admin 侧使用已验证的测试会话
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await context.addCookies(cookies);
    await page.goto("/dashboard");
    // 退出
    await page.goto("/api/auth/signout");
    const signoutBtn = page.getByRole("button", { name: /Sign out|登出|注销/ });
    if (await signoutBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await signoutBtn.click();
    }
    await page.waitForTimeout(500);
    // sales 登录
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    await page.getByPlaceholder("工号", { exact: true }).fill("sales");
    await page.getByPlaceholder("密码", { exact: true }).fill(DEV_PASSWORD);
    const submitSales = async () => {
      const responsePromise = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/auth/callback/credentials" && response.request().method() === "POST"
      );
      await page.getByRole("button", { name: "登 录", exact: true }).click();
      return responsePromise;
    };
    let salesResponse = await submitSales();
    console.log(`[DIAG 05.2] sales credentials status=${salesResponse.status()}`);
    if (salesResponse.status() === 429) {
      console.log("[DIAG 05.2] credentials rate limited; waiting 60s before one retry");
      await page.waitForTimeout(60_000);
      salesResponse = await submitSales();
      console.log(`[DIAG 05.2] retry credentials status=${salesResponse.status()}`);
    }
    if (!salesResponse.ok()) throw new Error(`sales login failed with HTTP ${salesResponse.status()}`);
    try {
      await page.waitForURL(/dashboard/, { timeout: 10000 });
    } catch (error) {
      const readyState = await page.evaluate(() => document.readyState);
      throw new Error(`sales login navigation failed after HTTP ${salesResponse.status()}; url=${page.url()} readyState=${readyState}`, { cause: error });
    }
  });
});
