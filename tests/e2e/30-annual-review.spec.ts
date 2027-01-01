import { expect, test, type Page } from "@playwright/test";
import type { AnnualReviewData, AnnualReviewPromptData } from "@/lib/types/annual-review";
import { loginCookiesOnce } from "./_auth";
type MockState = AnnualReviewPromptData["state"];
function makePrompt(partial: Partial<AnnualReviewPromptData> = {}): AnnualReviewPromptData {
  return {
    reviewYear: 2026,
    campaignYear: 2027,
    inWindow: true,
    windowStart: "2026-12-31T16:00:00.000Z",
    windowEnd: "2027-01-31T15:59:59.999Z",
    canView: true,
    shouldPrompt: false,
    showMenuEntry: true,
    state: { startedAt: null, completedAt: null, optOut: false },
    ...partial
  };
}
function makeAnnualData(canSeeNamedRankings: boolean): AnnualReviewData {
  const series = Array.from({ length: 12 }, (_, index) => {
    const month = `${2026}-${String(index + 1).padStart(2, "0")}`;
    const bump = index === 5 ? 220 : index === 8 ? 150 : 40 + index * 4;
    return {
      month,
      contractAmount: bump * 10_000,
      invoiceAmount: (25 + (index % 4) * 18) * 10_000,
      paymentAmount: (18 + (index % 5) * 9) * 10_000
    };
  });
  return {
    year: 2026,
    companyName: "杭州企泰安全科技",
    scope: "COMPANY",
    scopeLabel: "全公司年度经营回顾",
    generatedAt: "2027-01-01T08:00:00.000Z",
    range: { from: "2025-12-31T16:00:00.000Z", to: "2026-12-31T15:59:59.999Z" },
    viewer: { name: canSeeNamedRankings ? "管理用户" : "销售用户", canSeeNamedRankings },
    kpis: {
      contractAmount: 12_146_614.71,
      contractCount: 636,
      contractYoy: 4.03,
      contractCountYoy: 4.09,
      invoiceAmount: 10_324_779.98,
      invoiceCount: 666,
      invoiceYoy: 7.85,
      paymentAmount: 7_898_113.12,
      paymentCount: 578,
      paymentYoy: -15.59
    },
    series,
    highlights: {
      peakContractMonth: { month: "2026-06", amount: 3_908_202.67, count: 70 },
      peakInvoiceMonth: { month: "2026-10", amount: 2_586_545.32 },
      peakPaymentMonth: { month: "2026-11", amount: 1_569_620 },
      peakSignDay: { date: "2026-09-01", amount: 2_010_300.01, count: 6 }
    },
    customers: {
      activeCount: 518,
      firstSignCount: 132,
      previousFirstSignCount: 167,
      existingCount: 386,
      firstSignYoy: -20.96,
      top5Concentration: 52.56,
      avgContractAmountPerCustomer: 23_448.1
    },
    serviceTypes: [
      { label: "社会化服务", contractCount: 54, contractAmount: 8_040_266.66, share: 66.19 },
      { label: "安全生产台账", contractCount: 56, contractAmount: 1_197_300.03, share: 9.85 },
      { label: "风险管控", contractCount: 54, contractAmount: 331_000, share: 2.72 },
      { label: "管理咨询", contractCount: 9, contractAmount: 240_200, share: 1.98 },
      { label: "数据知识产权", contractCount: 9, contractAmount: 270_000, share: 2.22 },
      { label: "其余类型合计", contractCount: 454, contractAmount: 2_068_048.02, share: 17.04 }
    ],
    regions: [
      { district: "余杭区", customerCount: 256, contractCount: 316, contractAmount: 8_346_914.7, share: 68.72 },
      { district: "临平区", customerCount: 247, contractCount: 302, contractAmount: 3_542_600.01, share: 29.17 },
      { district: "萧山区", customerCount: 2, contractCount: 3, contractAmount: 38_500, share: 0.32 },
      { district: "西湖区", customerCount: 3, contractCount: 3, contractAmount: 12_800, share: 0.11 },
      { district: "上城区", customerCount: 2, contractCount: 2, contractAmount: 21_800, share: 0.18 },
      { district: "滨江区", customerCount: 1, contractCount: 1, contractAmount: 4_500, share: 0.04 }
    ],
    regionSummary: { cityCount: 2, districtCount: 6, top2Share: 97.88 },
    teams: {
      ownerCount: 30,
      top5Share: 78.61,
      topOwners: canSeeNamedRankings
        ? [
            { name: "榜首负责人甲", contractCount: 120, contractAmount: 4_000_000, share: 32.93 },
            { name: "负责人乙", contractCount: 90, contractAmount: 2_500_000, share: 20.58 },
            { name: "负责人丙", contractCount: 70, contractAmount: 2_100_000, share: 17.29 },
            { name: "负责人丁", contractCount: 50, contractAmount: 1_200_000, share: 9.88 },
            { name: "负责人戊", contractCount: 40, contractAmount: 800_000, share: 6.59 }
          ]
        : null
    },
    topCustomers: canSeeNamedRankings
      ? [
          { name: "标杆客户阿尔法", contractCount: 8, contractAmount: 2_000_000, share: 16.47 },
          { name: "标杆客户贝塔", contractCount: 5, contractAmount: 1_800_000, share: 14.82 }
        ]
      : null,
    payment: {
      quarterly: [
        { quarter: "Q1", amount: 1_575_376.66 },
        { quarter: "Q2", amount: 1_615_796 },
        { quarter: "Q3", amount: 1_833_221.8 },
        { quarter: "Q4", amount: 2_873_718.66 }
      ],
      bankTransferShare: 99.95
    },
    aging: {
      buckets: { "0-30": 1_200_000, "31-60": 900_000, "61-90": 761_496.66, "90+": 10_340_449.66 },
      totalOverdueAmount: 13_201_946.32,
      over90Amount: 10_340_449.66,
      over90Ratio: 78.33,
      overdueInvoiceCount: 1070,
      dataQualityExcludedAmount: 23_500,
      dataQualityExcludedInvoiceCount: 2
    },
    narrative: {
      keywords: ["稳健增长", "518 家同行", "聚力回款"],
      summaryLine: "全年有效签约 1214.66 万元，518 家成交客户与我们并肩同行。新的一年，一起把回款节奏跑起来。",
      nextFocus: "2027 · 聚力回款与拓新突破"
    },
    notes: {
      historicalNote: "本回顾基于当前业务记录回算已结束自然年。",
      paymentNote: "实收仅统计已确认/已对账回款，不含 PLANNED 计划回款。",
      newCustomerNote: "首签客户指历史首份有效合同签订日落在该自然年的客户。",
      overdueNote: "年末逾期应收按 12 月 31 日 23:59:59.999（东八区）时点回算。"
    }
  };
}
type MockOptions = {
  prompt?: Partial<AnnualReviewPromptData>;
  canSeeNamedRankings?: boolean;
  unreadRelease?: boolean;
  failOptOut?: boolean;
};
async function setupAnnualMocks(page: Page, options: MockOptions = {}) {
  const prompt = makePrompt(options.prompt);
  const state: MockState = { ...prompt.state };
  const statePosts: Array<{ year: number; action: string }> = [];
  await page.route("**/api/annual-review/**", async (route) => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;
    if (pathname.endsWith("/api/annual-review/prompt")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          code: 0,
          data: { ...prompt, shouldPrompt: prompt.shouldPrompt, state: { ...state } }
        })
      });
      return;
    }
    if (pathname.endsWith("/api/annual-review/state") && req.method() === "POST") {
      const body = JSON.parse(req.postData() || "{}") as { year?: number; action?: string };
      statePosts.push({ year: body.year ?? 0, action: body.action ?? "" });
      if (body.action === "optOut" && options.failOptOut) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ code: 500, errorCode: "INTERNAL_ERROR", message: "模拟设置失败" })
        });
        return;
      }
      const iso = "2027-01-15T08:00:00.000Z";
      if (body.action === "start" && !state.startedAt) state.startedAt = iso;
      if (body.action === "complete") {
        state.completedAt = state.completedAt ?? iso;
        prompt.shouldPrompt = false;
      }
      if (body.action === "optOut") {
        state.optOut = true;
        prompt.shouldPrompt = false;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, data: { reviewYear: body.year, state: { ...state } } })
      });
      return;
    }
    const yearMatch = /\/api\/annual-review\/(\d{4})$/.exec(pathname);
    if (yearMatch && req.method() === "GET") {
      const data = makeAnnualData(options.canSeeNamedRankings ?? true);
      data.viewer.name = options.canSeeNamedRankings === false ? "销售用户" : "管理用户";
      data.year = Number(yearMatch[1]);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/app-releases/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/read")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: {} }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        code: 0,
        data: {
          release: options.unreadRelease
            ? {
                id: "rel-annual-e2e",
                version: "v9.9.9",
                title: "测试版本更新弹窗标题",
                summary: "更新摘要",
                content: "更新正文",
                important: false,
                publishedAt: "2026-12-31T10:00:00.000Z"
              }
            : null,
          totalPublished: options.unreadRelease ? 1 : 0,
          totalRead: 0
        }
      })
    });
  });
  return { statePosts };
}
async function loginAs(page: Page, employeeNo: string) {
  const browser = page.context().browser();
  if (!browser) throw new Error("browser missing");
  const cookies = await loginCookiesOnce(browser, employeeNo);
  await page.context().addCookies(cookies);
}
async function gotoApp(page: Page, url: string) {
  await page.goto(url);
  // Next 16 dev 模式左下角 DevTools 工具钮会覆盖全屏播放器左下角控制键（生产构建不渲染）
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
}
// 生产构建（next start）会注册 PWA Service Worker；WebKit 受控页面的透传请求可能绕过 page.route。
// 本 spec 基于 /api/annual-review/** mock 断言，统一禁用 SW 保证 dev 与 next start 下契约一致。
test.use({ serviceWorkers: "block" });

test.describe("年度经营回顾动画与登录提醒", () => {
  test("登录后优先弹年度邀请且不与版本弹窗叠加，稍后看后再弹版本更新", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "互斥状态机在桌面项目验证");
    const deprecationWarnings: string[] = [];
    page.on("console", (msg) => {
      if (msg.text().includes("maskClosable")) deprecationWarnings.push(msg.text());
    });
    await setupAnnualMocks(page, { prompt: { shouldPrompt: true }, unreadRelease: true });
    await loginAs(page, "finance");
    await gotoApp(page, "/dashboard");
    const promptTitle = page.getByText("2026 年度经营回顾已上线");
    await expect(promptTitle).toBeVisible();
    await expect(page.getByText("测试版本更新弹窗标题")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("annual-prompt.png"), animations: "disabled" });
    // 在既有 ReleasePopup 打开前断言：新邀请弹窗自身零 antd 弃用警告（ReleasePopup 旧 maskClosable 不在本次范围）
    expect(deprecationWarnings).toHaveLength(0);
    await page.getByRole("button", { name: "稍后看", exact: true }).click();
    await expect(promptTitle).toHaveCount(0);
    await expect(page.getByText("测试版本更新弹窗标题")).toBeVisible();
  });
  test("立即观看跳转全屏播放器，暂停/切幕/键盘/跳幕/末幕完成/重播与 Esc 退出闭环", async ({ page }, testInfo) => {
    const { statePosts } = await setupAnnualMocks(page, { prompt: { shouldPrompt: true } });
    await loginAs(page, "finance");
    await gotoApp(page, "/dashboard");
    await expect(page.getByText("2026 年度经营回顾已上线")).toBeVisible();
    await page.getByRole("button", { name: "立即观看", exact: true }).click();
    await expect(page).toHaveURL(/\/annual-review\/2026$/);
    await expect(page.getByText("2026 年度经营回顾已上线")).toHaveCount(0);
    const scene = page.getByTestId("annual-review-scene");
    await expect(scene).toHaveAttribute("data-scene-key", "intro");
    await page.getByRole("button", { name: "暂停播放", exact: true }).click();
    await expect(page.getByRole("button", { name: "继续播放", exact: true })).toBeVisible();
    await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "下一幕", exact: true }).click();
    await expect(scene).toHaveAttribute("data-scene-key", "overview");
    await expect(page.getByText("1,214.66")).toBeVisible();
    await page.getByRole("button", { name: "下一幕", exact: true }).click();
    await expect(scene).toHaveAttribute("data-scene-key", "monthly");
    await page.getByRole("button", { name: "开票净额", exact: true }).click();
    await expect(page.getByRole("button", { name: "开票净额", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.mouse.click(4, 120);
    await page.keyboard.press("ArrowRight");
    await expect(scene).toHaveAttribute("data-scene-key", "customers");
    await expect(page.getByText("132 首签", { exact: true })).toBeVisible();
    await expect(page.getByText("386 存量")).toBeVisible();
    await page.getByRole("button", { name: /跳到第 10 幕/ }).click();
    await expect(scene).toHaveAttribute("data-scene-key", "finale");
    await expect(page.getByRole("link", { name: "查看 2026 完整年度总结", exact: true })).toBeVisible();
    await expect.poll(() => statePosts.some((p) => p.action === "complete")).toBe(true);
    if (testInfo.project.name === "chromium") {
      await page.screenshot({ path: testInfo.outputPath("annual-finale.png"), animations: "disabled" });
    }
    await page.getByRole("button", { name: "重新播放", exact: true }).click();
    await expect(scene).toHaveAttribute("data-scene-key", "intro");
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/\/annual-review\/2026$/);
    await expect(page.getByText("2026 年度经营回顾已上线")).toHaveCount(0);
  });
  test("本年不再提醒成功关闭并不再弹，失败时保留弹窗提示错误", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "optOut 分支桌面验证");
    const okMock = await setupAnnualMocks(page, { prompt: { shouldPrompt: true } });
    await loginAs(page, "finance");
    await gotoApp(page, "/dashboard");
    await expect(page.getByText("2026 年度经营回顾已上线")).toBeVisible();
    await page.getByRole("button", { name: "本年不再提醒", exact: true }).click();
    await expect(page.getByText("2026 年度经营回顾已上线")).toHaveCount(0);
    expect(okMock.statePosts.some((p) => p.action === "optOut" && p.year === 2026)).toBe(true);

    const failPage = await page.context().newPage();
    await setupAnnualMocks(failPage, { prompt: { shouldPrompt: true }, failOptOut: true });
    await loginAs(failPage, "admin");
    await failPage.goto("/dashboard");
    await failPage.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await expect(failPage.getByText("2026 年度经营回顾已上线")).toBeVisible();
    await failPage.getByRole("button", { name: "本年不再提醒", exact: true }).click();
    await expect(failPage.getByText("模拟设置失败")).toBeVisible();
    await expect(failPage.getByText("2026 年度经营回顾已上线")).toBeVisible();
    await failPage.close();
  });
  test("受限 SALES 看全公司汇总但无实名榜，口径弹窗 zIndex 高于舞台且 Esc 不误退页面", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "权限与弹窗层级桌面验证");
    await setupAnnualMocks(page, { canSeeNamedRankings: false });
    await loginAs(page, "sales");
    await gotoApp(page, "/annual-review/2026");
    await page.getByRole("button", { name: "暂停播放", exact: true }).click();
    await page.getByRole("button", { name: /跳到第 7 幕/ }).click();
    await expect(page.getByText("榜首负责人甲")).toHaveCount(0);
    await expect(page.getByText(/实名负责人与客户榜单仅向不受行级数据限制/)).toBeVisible();
    await page.getByRole("button", { name: "查看统计口径说明", exact: true }).click();
    const modal = page.getByRole("dialog");
    await expect(modal.getByText("2026 年度回顾 · 统计口径说明")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("2026 年度回顾 · 统计口径说明")).toHaveCount(0);
    await expect(page).toHaveURL(/\/annual-review\/2026$/);
  });
  test("reduced-motion 默认暂停并直接展示终值，三视口无横向溢出与舞台越界", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await setupAnnualMocks(page);
    await loginAs(page, "finance");
    await gotoApp(page, "/annual-review/2026");
    const scene = page.getByTestId("annual-review-scene");
    await expect(scene).toHaveAttribute("data-scene-key", "intro");
    await expect(page.getByRole("button", { name: "继续播放", exact: true })).toBeVisible();
    await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
    await page.waitForTimeout(600);
    await expect(scene).toHaveAttribute("data-scene-key", "intro");
    const metrics = await page.evaluate(() => {
      const stage = document.querySelector('[data-testid="annual-review-stage"]')!.getBoundingClientRect();
      return {
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        left: stage.left,
        top: stage.top,
        right: stage.right,
        bottom: stage.bottom
      };
    });
    expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
    expect(metrics.left).toBeGreaterThanOrEqual(-1);
    expect(metrics.top).toBeGreaterThanOrEqual(-1);
    expect(metrics.right).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.bottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
    // 检查每一幕在手机/平板/桌面都无页面级横向滚动且控制按钮可见
    for (const idx of [2, 4, 6, 7, 8]) {
      await page.getByRole("button", { name: new RegExp(`跳到第 ${idx + 1} 幕`) }).click();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(page.getByRole("button", { name: "退出年度回顾", exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: /跳到第 2 幕/ }).click();
    if (testInfo.project.name === "chromium" || testInfo.project.name === "iphone-13") {
      await page.screenshot({ path: testInfo.outputPath(`annual-overview-${testInfo.project.name}.png`), animations: "disabled" });
    }
  });
  test("年度总结页按钮与头像菜单入口均可直达年度回顾", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "入口导航桌面验证");
    await setupAnnualMocks(page, { prompt: { shouldPrompt: false, showMenuEntry: true } });
    await loginAs(page, "finance");
    await gotoApp(page, "/statistics/annual-summary?year=2026");
    const link = page.getByRole("link", { name: "观看 2026 年度回顾", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/annual-review/2026");
    await gotoApp(page, "/dashboard");
    await page.locator(".ant-dropdown-trigger").last().click();
    const menuItem = page.getByRole("menuitem", { name: /2026 年度回顾/ });
    await expect(menuItem).toBeVisible();
    await expect(menuItem.getByText("1月专题")).toBeVisible();
    await menuItem.click();
    await expect(page).toHaveURL(/\/annual-review\/2026$/);
  });
  test("未结束自然年与非法年份直达链接返回 404 页而不是白屏", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "404 边界桌面验证");
    await setupAnnualMocks(page);
    await loginAs(page, "finance");
    await gotoApp(page, "/annual-review/2099");
    await expect(page.getByText("抱歉，您访问的页面不存在或已被移动。")).toBeVisible();
    await gotoApp(page, "/annual-review/1999");
    await expect(page.getByText("抱歉，您访问的页面不存在或已被移动。")).toBeVisible();
  });
});
