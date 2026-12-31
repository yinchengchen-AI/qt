import { test, expect, type Page, type Route } from "@playwright/test";
import type { DashboardSummary } from "@/lib/types/dashboard";
import type { RangePreset } from "@/lib/shared/date-range";
import { loginCookiesOnce } from "./_auth";
test.beforeAll(async ({ browser }) => {
  await loginCookiesOnce(browser, "finance");
});
async function ensureLoggedIn(page: Page) {
  const cookies = await loginCookiesOnce(page.context().browser()!, "finance");
  await page.context().addCookies(cookies);
  await expect.poll(async () => (await page.request.get("/api/auth/me")).status()).toBe(200);
}
function isSummaryUrl(url: string): boolean {
  return new URL(url).pathname === "/api/dashboard/summary";
}
function isSummaryRangeUrl(url: string, range: RangePreset): boolean {
  const u = new URL(url);
  return u.pathname === "/api/dashboard/summary" && u.searchParams.get("range") === range;
}
function buildRichSummary(opts: {
  preset: RangePreset | "custom";
  customerTotal?: number;
  from?: string;
  to?: string;
  zeroActions?: boolean;
}): DashboardSummary {
  const customerTotal = opts.customerTotal ?? 12;
  const factor = customerTotal / 12;
  const defaultFrom = opts.preset === "year"
    ? "2025-12-31T16:00:00.000Z"
    : opts.preset === "quarter"
      ? "2026-09-30T16:00:00.000Z"
      : "2026-11-30T16:00:00.000Z";
  const from = opts.from ?? defaultFrom;
  const to = opts.to ?? "2026-12-15T02:00:00.000Z";
  const key = opts.preset === "custom" ? `custom:${from}:${to}` : `preset:${opts.preset}`;
  const baseC = [10000, 20000, 15000, 30000, 12000, 18000];
  const cAmounts = baseC.map((v) => Math.round(v * factor));
  const iAmounts = baseC.map((v) => Math.round(v * 0.6));
  const pAmounts = baseC.map((v) => Math.round(v * 0.45));
  const cSum = cAmounts.reduce((a, b) => a + b, 0);
  const iSum = iAmounts.reduce((a, b) => a + b, 0);
  const pSum = pAmounts.reduce((a, b) => a + b, 0);
  const labels = ["12/01", "12/04", "12/07", "12/10", "12/13", "12/15"];
  const scaleItem = (count: number, amount: number) => ({ count: opts.zeroActions ? 0 : count, amount: opts.zeroActions ? 0 : amount });
  const a0 = scaleItem(4, 18000);
  const a1 = scaleItem(3, 60000);
  const a2 = scaleItem(5, 27500);
  const a3 = scaleItem(2, 33000);
  const a4 = scaleItem(1, 12000);
  return {
    meta: {
      generatedAt: "2026-12-15T02:00:00.000Z",
      scope: "COMPANY",
      scopeLabel: "全公司统计范围",
      rowRestricted: false,
      basis: "due"
    },
    period: {
      key,
      preset: opts.preset,
      from,
      to,
      previousFrom: "2026-10-31T16:00:00.000Z",
      previousTo: "2026-11-15T02:00:00.000Z",
      comparisonLabel: opts.preset === "month" ? "较上月同期" : opts.preset === "quarter" ? "较上季同期" : opts.preset === "year" ? "较去年同期" : "较上一等长区间"
    },
    flow: {
      contract: { amount: cSum, count: 8, previousAmount: Math.round(cSum / 2), previousCount: 4, growthRate: 100, countGrowthRate: 100 },
      invoice: { amount: iSum, count: 6, previousAmount: Math.round(iSum / 2), previousCount: 4, growthRate: 12.5, countGrowthRate: 50, negativeCount: 1 },
      payment: { amount: pSum, count: 4, previousAmount: 0, previousCount: 0, growthRate: null, countGrowthRate: null }
    },
    customers: { total: customerTotal, newInRange: 3 },
    receivables: {
      totalOpenAmount: 35000,
      totalOpenCount: 7,
      overdueAmount: 18000,
      overdueRatio: 51.43,
      overdueInvoiceCount: 4,
      notDueAmount: 12000,
      notDueInvoiceCount: 2,
      over90Amount: 2000,
      over90ShareOfOverdue: 11.11,
      buckets: { "0-30": 8000, "31-60": 5000, "61-90": 3000, "90+": 2000 },
      dataQualityExcludedAmount: 5000,
      dataQualityExcludedInvoiceCount: 1,
      asOf: to
    },
    fulfillment: {
      activeContractCount: 6,
      activeContractAmount: 500000,
      invoicedAmount: 300000,
      paidAmount: 200000,
      invoiceProgress: 60,
      paymentProgress: 40
    },
    actions: [
      { key: "overdue-receivable", severity: "critical", title: "逾期应收", count: a0.count, amount: a0.amount, unit: "张", hint: "按到期日", drilldownType: "receivable", drilldownBucket: "overdue" },
      { key: "contract-overdue", severity: "critical", title: "逾期未完结", count: a1.count, amount: a1.amount, unit: "份", hint: "已过到期日", drilldownType: "contract-overdue" },
      { key: "invoice-pending-review", severity: "warning", title: "待财务审核", count: a2.count, amount: a2.amount, unit: "张", hint: "待审核申请", drilldownType: "invoice-pending-review" },
      { key: "contract-uninvoiced", severity: "warning", title: "超期未有效开票", count: a3.count, amount: a3.amount, unit: "份", hint: "生效满 30 天", drilldownType: "contract-uninvoiced" },
      { key: "contract-expiring", severity: "info", title: "7 天内到期", count: a4.count, amount: a4.amount, unit: "份", hint: "未来 7 天到期", drilldownType: "contract-expiring" }
    ],
    trendGranularity: opts.preset === "quarter" ? "week" : opts.preset === "year" ? "month" : "day",
    trend: labels.map((label, i) => ({
      label,
      start: to,
      end: to,
      contractAmount: cAmounts[i]!,
      invoiceAmount: iAmounts[i]!,
      paymentAmount: pAmounts[i]!
    })),
    topCustomers: {
      byContract: [
        { id: "c-1", name: "签约冠军客户", code: "C001", contractCount: 3, contractAmount: 90000, paymentAmount: 30000 },
        { id: "c-2", name: "回款冠军客户", code: "C002", contractCount: 1, contractAmount: 50000, paymentAmount: 80000 }
      ],
      byPayment: [
        { id: "c-2", name: "回款冠军客户", code: "C002", contractCount: 1, contractAmount: 50000, paymentAmount: 80000 },
        { id: "c-1", name: "签约冠军客户", code: "C001", contractCount: 3, contractAmount: 90000, paymentAmount: 30000 }
      ]
    }
  };
}
async function fulfillSummary(route: Route, summary: DashboardSummary) {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ code: 0, data: summary })
  });
}
async function fulfillSummaryError(route: Route, message: string) {
  await route.fulfill({
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ code: 500, errorCode: "INTERNAL_ERROR", message })
  });
}
async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
}
async function expectAllPanelsVisible(page: Page) {
  const main = page.getByRole("main");
  for (const text of [
    "新签合同额",
    "已开票净额",
    "已回款额",
    "当前未收发票余额",
    "合同 / 开票 / 回款趋势",
    "风险与行动",
    "应收与逾期结构",
    "生效合同履约",
    "Top 5 客户贡献"
  ]) {
    await expect(main.getByText(text, { exact: true }).first()).toBeVisible();
  }
  for (const label of ["逾期 0–30 天", "逾期 31–60 天", "逾期 61–90 天", "逾期 90+ 天"]) {
    await expect(main.getByText(label, { exact: true }).first()).toBeVisible();
  }
}
test("21.1 真实接口：无催收请求、首屏区块与月/季/年/自定义切换无横向溢出", async ({ page }) => {
  const dunningRequests: string[] = [];
  const aiRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path === "/api/statistics/aging/dunning/summary") dunningRequests.push(req.url());
    if (path === "/api/statistics/ai-report") aiRequests.push(req.url());
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await ensureLoggedIn(page);
  const firstResp = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/dashboard");
  await firstResp;
  await expect(page.getByRole("heading", { name: "业务总览" })).toBeVisible();
  await expect(page.getByText("客户总数", { exact: true })).toBeVisible();
  await expectAllPanelsVisible(page);
  await expect(page.getByRole("main").getByText("Top 5 客户（按合同额）", { exact: true })).toHaveCount(0);
  for (const label of ["催收中", "法务介入", "已联系", "客户承诺", "争议"]) {
    await expect(page.getByRole("main").getByText(label, { exact: false })).toHaveCount(0);
  }
  expect(dunningRequests).toEqual([]);
  expect(aiRequests).toEqual([]);
  await expectNoPageOverflow(page);
  const quarterResp = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "quarter") && r.status() === 200);
  await page.getByText("本季", { exact: true }).click();
  await quarterResp;
  await expectAllPanelsVisible(page);
  await expectNoPageOverflow(page);
  const yearResp = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "year") && r.status() === 200);
  await page.getByText("本年", { exact: true }).click();
  await yearResp;
  await expectNoPageOverflow(page);
  const customResp = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return u.pathname === "/api/dashboard/summary" && u.searchParams.has("from") && r.status() === 200;
  });
  await page.getByText("自定义", { exact: true }).click();
  await customResp;
  await expect(page.locator(".ant-picker input").first()).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByText("本月", { exact: true }).click();
  await expect(page.getByTestId("dashboard-data-region")).toHaveAttribute("data-period-key", "preset:month");
  await expect(page.locator(".ant-picker")).toHaveCount(0);
  await page.getByText("按回款", { exact: true }).click();
  await expect(page.getByTestId("top-customer-panel")).toHaveAttribute("data-metric", "payment");
  await page.getByText("按新签", { exact: true }).click();
  await expect(page.getByTestId("top-customer-panel")).toHaveAttribute("data-metric", "contract");
  await expect(page.getByText("账龄结构（应收）", { exact: true })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
test("21.2 真实接口：钻取抽屉合计与 KPI/行动项/账龄桶完全一致，行链接直达详情", async ({ page }) => {
  await ensureLoggedIn(page);
  const summaryResp = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/dashboard");
  const summaryBody = (await (await summaryResp).json()) as { data: DashboardSummary };
  const s = summaryBody.data;
  await expect(page.getByTestId("kpi-contract")).toBeVisible();
  const contractDrill = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return u.pathname === "/api/dashboard/drilldown" && u.searchParams.get("type") === "contract-sign" && r.status() === 200;
  });
  await page.getByTestId("kpi-contract").getByRole("button", { name: "明细" }).click();
  await contractDrill;
  const bodyLocator = page.getByTestId("drilldown-body");
  await expect(bodyLocator).toBeVisible();
  await expect.poll(async () => Number(await bodyLocator.getAttribute("data-total-amount"))).toBe(s.flow.contract.amount);
  expect(Number(await bodyLocator.getAttribute("data-total-count"))).toBe(s.flow.contract.count);
  if (s.flow.contract.count > 0) {
    const href = await page.getByTestId("drilldown-item").first().getAttribute("href");
    expect(href).toMatch(/^\/contracts\//);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const bucketRow = page.getByTestId("receivable-bucket-90+");
  const expectedBucketAmount = Number(await bucketRow.getAttribute("data-amount"));
  const bucketDrill = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return u.pathname === "/api/dashboard/drilldown" && u.searchParams.get("type") === "receivable"
      && u.searchParams.get("bucket") === "90+" && r.status() === 200;
  });
  await bucketRow.click();
  await bucketDrill;
  await expect(page.getByTestId("drilldown-body")).toBeVisible();
  await expect.poll(async () => Number(await page.getByTestId("drilldown-body").getAttribute("data-total-amount"))).toBe(expectedBucketAmount);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const actionRow = page.locator('[data-testid^="action-"]').first();
  if ((await actionRow.count()) > 0) {
    const expectedActionAmount = Number(await actionRow.getAttribute("data-amount"));
    const actionDrill = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/dashboard/drilldown" && r.status() === 200);
    await actionRow.click();
    await actionDrill;
    await expect(page.getByTestId("drilldown-body")).toBeVisible();
    await expect.poll(async () => Number(await page.getByTestId("drilldown-body").getAttribute("data-total-amount"))).toBe(expectedActionAmount);
    await page.keyboard.press("Escape");
  }
});
test("21.3 mock 富数据：主图 canvas 非空、四桶与 DQ 齐全、Top 榜切换与对比标签正确", async ({ page }) => {
  await page.route("**/api/dashboard/summary?**", async (route) => {
    const range = (new URL(route.request().url()).searchParams.get("range") ?? "month") as RangePreset;
    await fulfillSummary(route, buildRichSummary({ preset: range }));
  });
  await ensureLoggedIn(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "业务总览" })).toBeVisible();
  await expectAllPanelsVisible(page);
  await expect(page.getByTestId("receivable-dq")).toBeVisible();
  await expect(page.getByText("较上月同期 无基数", { exact: true })).toBeVisible();
  const canvas = page.locator("main canvas").first();
  await expect(canvas).toBeVisible({ timeout: 20000 });
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const expectedHeight = (page.viewportSize()?.width ?? 1440) < 576 ? 240 : 320;
  expect(Math.abs((box?.height ?? 0) - expectedHeight)).toBeLessThanOrEqual(1);
  const nonBlankPixels = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext("2d");
    if (!ctx) return c.toDataURL().length > 100 ? 1 : 0;
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    let hits = 0;
    for (let i = 3; i < pixels.length; i += 160) if (pixels[i]! > 0) hits += 1;
    return hits;
  });
  expect(nonBlankPixels).toBeGreaterThan(0);
  await expect(page.getByTestId("top-customer-rank").first()).toContainText("签约冠军客户");
  await page.getByText("按回款", { exact: true }).click();
  await expect(page.getByTestId("top-customer-rank").first()).toContainText("回款冠军客户");
  await page.getByText("按新签", { exact: true }).click();
  await expect(page.getByTestId("top-customer-rank").first()).toContainText("签约冠军客户");
  await expectNoPageOverflow(page);
});
test("21.4 首次汇总 500 显示错误并可重试恢复", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/dashboard/summary?**", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await fulfillSummaryError(route, "首次汇总失败");
      return;
    }
    await fulfillSummary(route, buildRichSummary({ preset: "month" }));
  });
  await ensureLoggedIn(page);
  const failed = page.waitForResponse((r) => isSummaryUrl(r.url()) && r.status() === 500);
  await page.goto("/dashboard");
  await failed;
  await expect(page.getByText("首次汇总失败", { exact: true })).toBeVisible();
  const recovered = page.waitForResponse((r) => isSummaryUrl(r.url()) && r.status() === 200);
  await page.getByRole("button", { name: /重\s*试/ }).click();
  await recovered;
  await expect(page.getByTestId("kpi-contract")).toBeVisible();
  await expect(page.getByText("客户总数", { exact: true })).toBeVisible();
  expect(attempts).toBe(2);
});
test("21.5 跨期延迟：标注屏幕暂留旧区间且点击钻取仍按旧区间请求，返回后切新区间", async ({ page }) => {
  let releaseQuarter: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    releaseQuarter = resolve;
  });
  await page.route("**/api/dashboard/summary?**", async (route) => {
    const range = new URL(route.request().url()).searchParams.get("range");
    if (range === "quarter") {
      await gate;
      await fulfillSummary(route, buildRichSummary({ preset: "quarter", customerTotal: 34 }));
      return;
    }
    await fulfillSummary(route, buildRichSummary({ preset: "month", customerTotal: 12 }));
  });
  await page.route("**/api/dashboard/drilldown?**", async (route) => {
    const u = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        code: 0,
        data: {
          type: u.searchParams.get("type"),
          bucket: u.searchParams.get("bucket"),
          title: "明细",
          basisText: "mock",
          scopeLabel: "全公司统计范围",
          range: { from: "2026-11-30T16:00:00.000Z", to: "2026-12-15T02:00:00.000Z" },
          asOf: "2026-12-15T02:00:00.000Z",
          totalCount: 0,
          totalAmount: 0,
          amountLabel: "合同总额",
          page: 1,
          pageSize: 10,
          items: []
        }
      })
    });
  });
  await ensureLoggedIn(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("main").getByText("12", { exact: true })).toBeVisible();
  const qRequest = page.waitForRequest((r) => isSummaryRangeUrl(r.url(), "quarter"));
  await page.getByText("本季", { exact: true }).click();
  await qRequest;
  await expect(page.getByText("数据更新中", { exact: true })).toBeVisible();
  await expect(page.getByTestId("dashboard-data-region")).toHaveAttribute("data-stale", "true");
  await expect(page.getByText(/屏幕暂保留/)).toBeVisible();
  await expect(page.getByRole("main").getByText("12", { exact: true })).toBeVisible();
  const drillRequest = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/dashboard/drilldown");
  await page.getByTestId("kpi-contract").getByRole("button", { name: "明细" }).click();
  const dReq = await drillRequest;
  expect(new URL(dReq.url()).searchParams.get("range")).toBe("month");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const qResp = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "quarter") && r.status() === 200);
  releaseQuarter!();
  await qResp;
  await expect(page.getByRole("main").getByText("34", { exact: true })).toBeVisible();
  await expect(page.getByTestId("dashboard-data-region")).toHaveAttribute("data-stale", "false");
  await expect(page.getByText("数据更新中", { exact: true })).toHaveCount(0);
});
test("21.6 跨期失败：保留旧内容、重试中不混显更新中，重试成功后切新区间", async ({ page }) => {
  let quarterAttempts = 0;
  let releaseRetry: (() => void) | undefined;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await page.route("**/api/dashboard/summary?**", async (route) => {
    const range = new URL(route.request().url()).searchParams.get("range");
    if (range === "quarter") {
      quarterAttempts += 1;
      if (quarterAttempts === 1) {
        await fulfillSummaryError(route, "季度汇总失败");
        return;
      }
      await retryGate;
      await fulfillSummary(route, buildRichSummary({ preset: "quarter", customerTotal: 34 }));
      return;
    }
    await fulfillSummary(route, buildRichSummary({ preset: "month", customerTotal: 12 }));
  });
  await ensureLoggedIn(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("main").getByText("12", { exact: true })).toBeVisible();
  const qFail = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "quarter") && r.status() === 500);
  await page.getByText("本季", { exact: true }).click();
  await qFail;
  await expect(page.getByText("数据刷新失败，当前展示上次成功结果", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("12", { exact: true })).toBeVisible();
  const qRetry = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "quarter") && r.status() === 200);
  await page.getByRole("button", { name: /重\s*试/ }).click();
  await expect(page.getByText("数据刷新失败，当前展示上次成功结果", { exact: true })).toBeVisible();
  await expect(page.getByText("数据更新中", { exact: true })).toHaveCount(0);
  releaseRetry!();
  await qRetry;
  await expect(page.getByRole("main").getByText("34", { exact: true })).toBeVisible();
  await expect(page.getByText("数据刷新失败，当前展示上次成功结果", { exact: true })).toHaveCount(0);
  expect(quarterAttempts).toBe(2);
});
test("21.7 自定义区间发起 from/to 请求且不传 range，行动全零显示全部正常态", async ({ page }) => {
  const customUrls: URL[] = [];
  await page.route("**/api/dashboard/summary?**", async (route) => {
    const u = new URL(route.request().url());
    const range = u.searchParams.get("range");
    if (range === "month" || range === "quarter" || range === "year") {
      await fulfillSummary(route, buildRichSummary({ preset: range }));
      return;
    }
    customUrls.push(u);
    const from = u.searchParams.get("from")!;
    const to = u.searchParams.get("to")!;
    await fulfillSummary(route, buildRichSummary({ preset: "custom", from, to, zeroActions: true }));
  });
  await ensureLoggedIn(page);
  const initialMonth = page.waitForResponse((r) => isSummaryRangeUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/dashboard");
  await initialMonth;
  await expect(page.getByRole("heading", { name: "业务总览" })).toBeVisible();
  await expect(page.getByTestId("kpi-contract")).toBeVisible();
  const customResp = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return isSummaryUrl(r.url()) && u.searchParams.has("from") && r.status() === 200;
  });
  await page.getByText("自定义", { exact: true }).click();
  await customResp;
  expect(customUrls.length).toBeGreaterThanOrEqual(1);
  expect(customUrls[0]!.searchParams.get("from")).toBeTruthy();
  expect(customUrls[0]!.searchParams.get("to")).toBeTruthy();
  expect(customUrls[0]!.searchParams.get("range")).toBeNull();
  await expect(page.getByText("当前范围内暂无高优先级风险或待办", { exact: true })).toBeVisible();
  await expect(page.getByTestId("dashboard-action-panel").getByText("全部正常", { exact: true })).toBeVisible();
  const isPhoneWidth = (page.viewportSize()?.width ?? 1440) < 576;
  await expect(page.locator(".ant-picker")).toHaveCount(isPhoneWidth ? 2 : 1);
  await page.locator(".ant-picker input").first().click();
  await page.waitForTimeout(200);
  await expectNoPageOverflow(page);
  await page.keyboard.press("Escape");
});
