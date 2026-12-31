import { test, expect, type Page, type Route } from "@playwright/test";
import ExcelJS from "exceljs";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import type { RangePreset } from "@/lib/shared/date-range";
import { buildOverviewExportUrl } from "@/app/(app)/statistics/overview/_components/overview-view-model";
import { loginCookiesOnce } from "./_auth";
test.beforeAll(async ({ browser }) => {
  await loginCookiesOnce(browser, "finance");
  await loginCookiesOnce(browser, "sales");
});
async function ensureLoggedIn(page: Page, employeeNo = "finance") {
  const cookies = await loginCookiesOnce(page.context().browser()!, employeeNo);
  await page.context().addCookies(cookies);
  await expect.poll(async () => (await page.request.get("/api/auth/me")).status()).toBe(200);
}
function isOverviewUrl(url: string): boolean {
  return new URL(url).pathname === "/api/statistics/overview";
}
function isOverviewPresetUrl(url: string, preset: RangePreset): boolean {
  const u = new URL(url);
  return u.pathname === "/api/statistics/overview" && u.searchParams.get("preset") === preset;
}
function buildRichOverview(opts: { preset: RangePreset | "custom"; from?: string; to?: string }): StatsOverviewData {
  const defaultFrom = opts.preset === "year" ? "2025-12-31T16:00:00.000Z" : opts.preset === "quarter" ? "2026-09-30T16:00:00.000Z" : "2026-11-30T16:00:00.000Z";
  const from = opts.from ?? defaultFrom;
  const to = opts.to ?? "2026-12-15T02:00:00.000Z";
  const key = opts.preset === "custom" ? `custom:${from}:${to}` : `preset:${opts.preset}`;
  const cVals = Array.from({ length: 12 }, (_, i) => (12 - i) * 10000 + 5000);
  const iVals = Array.from({ length: 12 }, (_, i) => (12 - i) * 6000 + 2000);
  const pVals = Array.from({ length: 12 }, (_, i) => (12 - i) * 4000 + 1000);
  const cSum = cVals.reduce((a, b) => a + b, 0);
  const iSum = iVals.reduce((a, b) => a + b, 0);
  const pSum = pVals.reduce((a, b) => a + b, 0);
  const regions = cVals.map((cv, i) => ({
    key: `k-${i}`,
    label: `测试区${i + 1} 街道`,
    district: `测试区${i + 1}`,
    town: "街道",
    contractCount: i + 1,
    dealCustomerCount: i + 1,
    contractAmount: cv,
    invoiceAmount: iVals[i]!,
    paymentAmount: pVals[i]!
  }));
  const makeCust = (i: number) => ({
    customerId: `cust-${i}`,
    isOther: false,
    name: `统计示例客户${i + 1}`,
    code: `C${i + 1}`,
    regionLabel: `测试区${(i % 12) + 1}`,
    district: `测试区${(i % 12) + 1}`,
    town: "街道",
    contractCount: 1,
    contractAmount: cVals[i]!,
    invoiceAmount: iVals[i]!,
    paymentAmount: pVals[i]!
  });
  const rank = (field: "contractAmount" | "invoiceAmount" | "paymentAmount") => {
    const items = Array.from({ length: 12 }, (_, i) => makeCust(i)).sort((a, b) => b[field] - a[field]);
    const top = items.slice(0, 10);
    const rest = items.slice(10);
    return [
      ...top,
      { customerId: null, isOther: true, name: `其余 ${rest.length} 家客户合计`, code: "", regionLabel: "", district: null, town: null, contractCount: 0, contractAmount: rest.reduce((s, r) => s + r.contractAmount, 0), invoiceAmount: rest.reduce((s, r) => s + r.invoiceAmount, 0), paymentAmount: rest.reduce((s, r) => s + r.paymentAmount, 0) }
    ];
  };
  return {
    meta: { generatedAt: to, asOf: to, scope: "COMPANY", scopeLabel: "全公司统计范围", rowRestricted: false },
    period: { key, preset: opts.preset, from, to, previousFrom: "2026-10-31T16:00:00.000Z", previousTo: "2026-11-15T02:00:00.000Z", comparisonLabel: opts.preset === "month" ? "较上月同期" : opts.preset === "quarter" ? "较上季同期" : opts.preset === "year" ? "较去年同期" : "较上一等长区间" },
    granularityLabel: opts.preset === "month" ? "按日统计" : opts.preset === "quarter" ? "每 7 天分段统计" : opts.preset === "year" ? "按月统计" : "按日统计",
    flow: {
      contract: { amount: cSum, count: 30, previousAmount: 70000, previousCount: 10, growthRate: 12.5, countGrowthRate: 5 },
      invoice: { amount: iSum, count: 20, previousAmount: 50000, previousCount: 15, growthRate: 8.2, countGrowthRate: 3, negativeCount: 1 },
      payment: { amount: pSum, count: 18, previousAmount: 0, previousCount: 0, growthRate: null, countGrowthRate: null }
    },
    receivables: {
      totalOpenAmount: 35000, totalOpenCount: 7, overdueAmount: 18000, overdueRatio: 51.43, overdueInvoiceCount: 4,
      notDueAmount: 12000, notDueInvoiceCount: 2, over90Amount: 2000, over90ShareOfOverdue: 11.11,
      buckets: { "0-30": 8000, "31-60": 5000, "61-90": 3000, "90+": 2000 },
      dataQualityExcludedAmount: 5000, dataQualityExcludedInvoiceCount: 1, asOf: to
    },
    conversion: {
      contractCount: 30, contractAmount: cSum, invoicedAmount: Math.round(cSum * 0.6), paidAmount: Math.round(cSum * 0.4),
      invoiceCoverageRate: 60, paymentAchievementRate: 40, invoicedPaymentRatio: 66.67, asOf: to,
      note: "同群口径：只追踪本区间新签的合同"
    },
    customers: { total: 120, newInRange: 9 },
    trendGranularity: opts.preset === "year" ? "month" : opts.preset === "quarter" ? "week" : "day",
    trend: cVals.map((c, i) => ({ label: `${12}/${String(i + 1).padStart(2, "0")}`, start: from, end: to, contractAmount: c, invoiceAmount: iVals[i]!, paymentAmount: pVals[i]! })),
    breakdown: { regions, customerRankings: { contract: rank("contractAmount"), invoice: rank("invoiceAmount"), payment: rank("paymentAmount") } },
    customerProfile: { total: 120, byScale: [{ key: "LARGE", label: "大型", count: 20 }, { key: "MEDIUM", label: "中型", count: 50 }, { key: null, label: "未填写", count: 50 }], byType: [{ key: "ENTERPRISE", label: "企业", count: 100 }, { key: "GOV", label: "政府", count: 20 }] },
    overview: { contractAmount: cSum, invoiceAmount: iSum, paymentAmount: pSum, unpaidAmount: 0, invoiceRate: 50, paymentRate: 50, contractCount: 30, invoiceCount: 20, paymentCount: 18 },
    series: [{ month: "2026-12", contractAmount: cSum, invoiceAmount: iSum, paymentAmount: pSum }],
    distribution: { byScale: [], byType: [] },
    townDistribution: []
  };
}
async function fulfillJson(route: Route, data: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
}
async function expectNoOverflow(page: Page) {
  const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(o.s).toBeLessThanOrEqual(o.c + 1);
}
async function expectPanels(page: Page) {
  const main = page.getByRole("main");
  for (const t of ["新签合同额", "已开票净额", "已回款额", "区间经营趋势", "新签合同同群转化", "多维经营贡献", "客户结构画像", "逾期账龄结构（时点）"]) {
    await expect(main.getByText(t, { exact: true }).first()).toBeVisible();
  }
}
test("28.1 真实接口：/statistics 重定向、区间与子模块导航完整、预设和维度切换无横向溢出", async ({ page }) => {
  const aiRequests: string[] = [];
  const pageErrors: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/statistics/ai-report") aiRequests.push(r.url()); });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await ensureLoggedIn(page);
  const first = page.waitForResponse((r) => isOverviewPresetUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/statistics");
  await first;
  await expect(page).toHaveURL(/\/statistics\/overview/);
  await expect(page.getByRole("heading", { name: "统计分析" })).toBeVisible();
  await expectPanels(page);
  await expect(page.locator(".ant-pro-card").first()).toBeVisible();
  await expect(page.getByText("客户总数", { exact: true })).toBeVisible();
  await expect(page.getByText("区域维度见「区域统计」", { exact: false })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "统计分析子模块" });
  for (const t of ["年度总结", "账龄分析", "业绩排行", "异常数据"]) {
    await expect(nav.getByRole("link", { name: new RegExp(t) })).toBeVisible();
  }
  expect(aiRequests).toEqual([]);
  await expectNoOverflow(page);
  const q = page.waitForResponse((r) => isOverviewPresetUrl(r.url(), "quarter") && r.status() === 200);
  await page.getByText("本季", { exact: true }).click();
  await q;
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-period-key", "preset:quarter");
  await expectNoOverflow(page);
  const y = page.waitForResponse((r) => isOverviewPresetUrl(r.url(), "year") && r.status() === 200);
  await page.getByText("本年", { exact: true }).click();
  await y;
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-period-key", "preset:year");
  const customResp = page.waitForResponse((r) => { const u = new URL(r.url()); return u.pathname === "/api/statistics/overview" && u.searchParams.has("from") && r.status() === 200; });
  await page.getByText("自定义", { exact: true }).click();
  await customResp;
  await expect(page.locator(".ant-picker input").first()).toBeVisible();
  await expectNoOverflow(page);
  await page.getByText("本月", { exact: true }).click();
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-period-key", "preset:month");
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-stale", "false");
  const bd = page.getByTestId("breakdown-panel");
  await bd.getByText("按客户", { exact: true }).click();
  await expect(bd).toHaveAttribute("data-dim", "customer");
  await bd.getByText("回款额", { exact: true }).click();
  await expect(bd).toHaveAttribute("data-metric", "payment");
  await page.getByTestId("profile-panel").getByText("规模", { exact: true }).click();
  await expect(page.getByTestId("profile-panel")).toHaveAttribute("data-mode", "scale");
  await expectNoOverflow(page);
  expect(pageErrors).toEqual([]);
});
test("28.2 真实接口：钻取抽屉与卡片/多维行/四桶一致，Excel 导出与页面数据同源", async ({ page }) => {
  await ensureLoggedIn(page);
  const sResp = page.waitForResponse((r) => isOverviewPresetUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/statistics/overview");
  const api = (await (await sResp).json()).data as StatsOverviewData;
  await expect(page.getByTestId("ov-kpi-invoice")).toBeVisible();
  const invDrill = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/statistics/drilldown" && r.status() === 200);
  await page.getByTestId("ov-kpi-invoice").getByRole("button", { name: "明细" }).click();
  await invDrill;
  await expect(page.getByTestId("drilldown-body")).toBeVisible();
  await expect.poll(async () => Number(await page.getByTestId("drilldown-body").getAttribute("data-total-amount"))).toBe(api.flow.invoice.amount);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const clickableRows = page.locator('[data-testid="breakdown-row"]');
  if ((await clickableRows.count()) > 0) {
    const rowVal = Number(await clickableRows.first().getAttribute("data-value"));
    const dResp = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/statistics/drilldown" && r.status() === 200);
    await clickableRows.first().click();
    await dResp;
    await expect.poll(async () => Number(await page.getByTestId("drilldown-body").getAttribute("data-total-amount"))).toBe(rowVal);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  }
  const bucketRow = page.getByTestId("ov-bucket-0-30");
  const bucketExpected = Number(await bucketRow.getAttribute("data-amount"));
  const bDrill = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/statistics/drilldown" && r.status() === 200);
  await bucketRow.click();
  await bDrill;
  await expect.poll(async () => Number(await page.getByTestId("drilldown-body").getAttribute("data-total-amount"))).toBe(bucketExpected);
  await page.keyboard.press("Escape");
  const exportUrl = buildOverviewExportUrl(api.period);
  const expRes = await page.request.get(exportUrl);
  expect(expRes.status()).toBe(200);
  const wb = new ExcelJS.Workbook();
  const bytes = new Uint8Array(await expRes.body());
  await wb.xlsx.load(bytes.slice().buffer);
  expect(wb.worksheets.length).toBe(5);
  const ws2 = wb.getWorksheet("趋势明细")!;
  expect(Number(ws2.lastRow!.getCell(4).value)).toBe(api.flow.contract.amount);
  expect(Number(ws2.lastRow!.getCell(5).value)).toBe(api.flow.invoice.amount);
  expect(Number(ws2.lastRow!.getCell(6).value)).toBe(api.flow.payment.amount);
  await page.getByTestId("overview-export-button").click();
  await expect(page.getByText("统计分析 Excel 已开始下载", { exact: true })).toBeVisible();
});
test("28.3 mock 富数据：趋势 canvas 非空且三指标多维行之和恒等于总盘", async ({ page }) => {
  await page.route("**/api/statistics/overview?**", async (route) => {
    const u = new URL(route.request().url());
    const p = u.searchParams.get("preset") as RangePreset | null;
    await fulfillJson(route, buildRichOverview({ preset: p ?? "custom", from: u.searchParams.get("from") ?? undefined, to: u.searchParams.get("to") ?? undefined }));
  });
  await ensureLoggedIn(page);
  const firstResp = page.waitForResponse((r) => isOverviewPresetUrl(r.url(), "month") && r.status() === 200);
  await page.goto("/statistics/overview");
  const mockData = (await (await firstResp).json()).data as StatsOverviewData;
  await expect(page.getByRole("heading", { name: "统计分析" })).toBeVisible();
  await expectPanels(page);
  const canvas = page.locator("main canvas").first();
  await expect(canvas).toBeVisible({ timeout: 20000 });
  const box = await canvas.boundingBox();
  const expectedH = (page.viewportSize()?.width ?? 1440) < 576 ? 240 : 320;
  expect(Math.abs((box?.height ?? 0) - expectedH)).toBeLessThanOrEqual(1);
  const hits = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext("2d");
    if (!ctx) return c.toDataURL().length > 100 ? 1 : 0;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < px.length; i += 160) if (px[i]! > 0) n += 1;
    return n;
  });
  expect(hits).toBeGreaterThan(0);
  const bd = page.getByTestId("breakdown-panel");
  for (const [label, expected] of [["合同额", mockData.flow.contract.amount], ["开票额", mockData.flow.invoice.amount], ["回款额", mockData.flow.payment.amount]] as const) {
    await bd.getByText(label, { exact: true }).click();
    await expect(bd.getByText("合计对账一致", { exact: true })).toBeVisible();
    const sum = await bd.locator("[data-value]").evaluateAll((els) => Math.round(els.reduce((s, el) => s + Number(el.getAttribute("data-value")), 0) * 100) / 100);
    expect(sum).toBe(expected);
  }
  await expectNoOverflow(page);
});
test("28.4 首次 500 显示错误并可重试恢复", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/statistics/overview?**", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: 500, errorCode: "INTERNAL_ERROR", message: "首次统计失败" }) });
      return;
    }
    await fulfillJson(route, buildRichOverview({ preset: "month" }));
  });
  await ensureLoggedIn(page);
  const failed = page.waitForResponse((r) => isOverviewUrl(r.url()) && r.status() === 500);
  await page.goto("/statistics/overview");
  await failed;
  await expect(page.getByText("首次统计失败", { exact: true })).toBeVisible();
  const ok = page.waitForResponse((r) => isOverviewUrl(r.url()) && r.status() === 200);
  await page.getByRole("button", { name: /重\s*试/ }).click();
  await ok;
  await expect(page.getByTestId("ov-kpi-contract")).toBeVisible();
  expect(attempts).toBe(2);
});
test("28.5 跨期延迟保留旧区间并标注屏幕旧数据，钻取仍按旧区间查询", async ({ page }) => {
  let releaseQ: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseQ = resolve; });
  await page.route("**/api/statistics/overview?**", async (route) => {
    const p = new URL(route.request().url()).searchParams.get("preset");
    if (p === "quarter") {
      await gate;
      await fulfillJson(route, buildRichOverview({ preset: "quarter" }));
      return;
    }
    await fulfillJson(route, buildRichOverview({ preset: "month" }));
  });
  await page.route("**/api/statistics/drilldown?**", async (route) => {
    await fulfillJson(route, {
      type: "contract-sign", bucket: null, title: "明细", basisText: "mock", scopeLabel: "全公司", range: null, asOf: "2026-12-15T02:00:00.000Z",
      totalCount: 0, totalAmount: 0, amountLabel: "合同总额", page: 1, pageSize: 10, items: []
    });
  });
  await ensureLoggedIn(page);
  await page.goto("/statistics/overview");
  await expect(page.getByTestId("ov-kpi-contract")).toBeVisible();
  const qReq = page.waitForRequest((r) => isOverviewPresetUrl(r.url(), "quarter"));
  await page.getByText("本季", { exact: true }).click();
  await qReq;
  await expect(page.getByText("数据更新中", { exact: true })).toBeVisible();
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-stale", "true");
  await expect(page.getByText(/屏幕暂保留/)).toBeVisible();
  const drillReq = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/statistics/drilldown");
  await page.getByTestId("ov-kpi-contract").getByRole("button", { name: "明细" }).click();
  const dr = await drillReq;
  expect(new URL(dr.url()).searchParams.get("preset")).toBeNull();
  expect(new URL(dr.url()).searchParams.get("range")).toBe("month");
  await page.keyboard.press("Escape");
  releaseQ!();
  await expect(page.getByTestId("overview-data-region")).toHaveAttribute("data-period-key", "preset:quarter");
});
test("28.6 SALES 无 STATISTICS:EXPORT 权限时隐藏导出按钮但统计与钻取可用", async ({ page }) => {
  await ensureLoggedIn(page, "sales");
  await page.goto("/statistics/overview");
  await expect(page.getByRole("heading", { name: "统计分析" })).toBeVisible();
  await expect(page.getByTestId("ov-kpi-contract")).toBeVisible({ timeout: 20000 });
  await expect(page.getByText("本人负责口径", { exact: true })).toBeVisible();
  await expect(page.getByTestId("overview-export-button")).toHaveCount(0);
  const d = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/statistics/drilldown" && r.status() === 200);
  await page.getByTestId("ov-kpi-contract").getByRole("button", { name: "明细" }).click();
  await d;
  await expect(page.getByTestId("drilldown-body")).toBeVisible();
});
