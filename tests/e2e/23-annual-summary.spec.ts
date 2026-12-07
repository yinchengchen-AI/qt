import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { loginCookiesOnce } from "./_auth";
import type { AnnualSummaryData } from "@/lib/types/annual-summary";

const CURRENT_YEAR = new Date().getFullYear();

test.beforeAll(async ({ browser }, testInfo) => {
  await loginCookiesOnce(browser, "finance");
  if (testInfo.project.name === "chromium") await loginCookiesOnce(browser, "sales");
});

function fixture(year: number, scope: "COMPANY" | "PERSONAL"): AnnualSummaryData {
  const range = { from: `${year}-01-01T00:00:00.000Z`, to: `${year}-12-04T10:30:00.000Z` };
  return {
    year,
    scope,
    scopeLabel: scope === "COMPANY" ? "全公司业绩" : "销售（S001）的个人业绩",
    generatedAt: `${CURRENT_YEAR}-12-04T10:30:00.000Z`,
    isCurrentYear: year === CURRENT_YEAR,
    range,
    previousRange: { from: `${year - 1}-01-01T00:00:00.000Z`, to: `${year - 1}-12-04T10:30:00.000Z` },
    overview: {
      contractAmount: 1100,
      invoiceAmount: 600,
      paymentAmount: 300,
      unpaidAmount: 300,
      invoiceRate: 54.55,
      paymentRate: 50,
      contractCount: 11,
      invoiceCount: 6,
      paymentCount: 3
    },
    previousOverview: {
      contractAmount: 1000,
      invoiceAmount: 500,
      paymentAmount: 250,
      unpaidAmount: 250,
      invoiceRate: 50,
      paymentRate: 50,
      contractCount: 10,
      invoiceCount: 5,
      paymentCount: 2
    },
    yoy: { contractAmount: 10, invoiceAmount: 20, paymentAmount: 20, contractCount: 10, newCustomers: 60 },
    series: [{ month: `${year}-01`, contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }],
    team: scope === "COMPANY" ? [{ key: "u1", name: "年度员工甲", employeeNo: "E001", contractCount: 11, contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }] : null,
    customers: [{ key: "c1", name: "年度客户甲", code: "C001", contractCount: 2, contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }],
    regions: [{ key: "余杭区:仓前街道", name: "余杭区 仓前街道", district: "余杭区", town: "仓前街道", customerCount: 1, contractCount: 2, contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }],
    customerStats: { newCount: 8, previousNewCount: 5, activeCount: 6, top5Concentration: 80 },
    contractStats: {
      newCount: 9,
      renewalCount: 2,
      renewalAmount: 200,
      byServiceType: [{ key: "OTHER", label: "其他服务", contractCount: 11, contractAmount: 1100 }]
    },
    aging: {
      buckets: { "0-30": 100, "31-60": 0, "61-90": 0, "90+": 20 },
      totalReceivable: 120,
      over90Amount: 20,
      over90Ratio: 16.67,
      dataQualityExcludedAmount: 0,
      dataQualityExcludedInvoiceCount: 0,
      customers: [{ key: "c1", name: "年度客户甲", totalReceivable: 120, over90Amount: 20, invoiceCount: 2 }]
    },
    historicalNote: "本报告基于当前业务记录回算，不是历史快照。"
  };
}

async function mockAnnual(page: Page, scope: "COMPANY" | "PERSONAL") {
  await page.route("**/api/statistics/annual-summary?**", async (route) => {
    const url = new URL(route.request().url());
    const year = Number(url.searchParams.get("year") ?? CURRENT_YEAR);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ code: 0, data: fixture(year, scope) })
    });
  });
}

async function login(page: Page, role: "finance" | "sales") {
  const cookies = await loginCookiesOnce(page.context().browser()!, role);
  await page.context().addCookies(cookies);
}

test("FINANCE 查看公司与历史年度，核心板块和导出入口可见", async ({ page }) => {
  await login(page, "finance");
  await mockAnnual(page, "COMPANY");
  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR}`);

  await expect(page.getByRole("heading", { name: `${CURRENT_YEAR} 年度业绩总结` })).toBeVisible();
  await expect(page.getByText(/全公司业绩/).first()).toBeVisible();
  await expect(page.getByText("年度员工甲", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("年度客户甲", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("其他服务", { exact: true })).toBeVisible();
  await expect(page.getByText("同比 +10%", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "导出 PDF" })).toBeVisible();
  await expect(page.getByRole("button", { name: "导出 Excel" })).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("annual-summary.png"), fullPage: false, animations: "disabled" });

  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR - 1}`);
  await expect(page.getByRole("heading", { name: `${CURRENT_YEAR - 1} 年度业绩总结` })).toBeVisible();
});

test("SALES 只看个人年度总结，默认不显示团队与导出入口", async ({ page }) => {
  test.skip(test.info().project.name !== "chromium", "共享登录限流下，角色隔离在桌面项目验证");
  await login(page, "sales");
  await mockAnnual(page, "PERSONAL");
  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR}`);

  await expect(page.getByText(/销售（S001）的个人业绩/).first()).toBeVisible();
  await expect(page.getByText("年度客户甲", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("年度员工甲", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导出 PDF" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导出 Excel" })).toHaveCount(0);
});

test("年度 AI 按需生成并携带年份，切年清空旧结果", async ({ page }) => {
  const requests: string[] = [];
  await login(page, "finance");
  await mockAnnual(page, "COMPANY");
  await page.route("**/api/statistics/ai-report?**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        code: 0,
        data: {
          summary: "年度经营摘要",
          keyFindings: ["合同额同比 25%"],
          recommendations: ["跟进逾期应收"],
          generatedAt: "2026-12-07T01:30:00.000Z",
          source: "LOCAL",
          model: null,
          cached: false,
          notice: null
        }
      })
    });
  });
  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR}`);
  await page.getByRole("button", { name: "生成经营解读" }).click();

  await expect(page.getByText("年度经营摘要", { exact: true })).toBeVisible();
  expect(new URL(requests[0]!).searchParams.get("year")).toBe(String(CURRENT_YEAR));
  expect(requests).toHaveLength(1);

  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR - 1}`);
  await expect(page.getByText("年度经营摘要", { exact: true })).toHaveCount(0);
});

test("真实年度 API、页面、PDF 与 Excel 同源可用", async ({ page }) => {
  await login(page, "finance");
  const apiResponse = await page.request.get(`/api/statistics/annual-summary?year=${CURRENT_YEAR}`);
  expect(apiResponse.status()).toBe(200);
  const apiBody = await apiResponse.json();
  expect(apiBody.code).toBe(0);
  const annual = apiBody.data as AnnualSummaryData;
  expect(annual.scope).toBe("COMPANY");

  await page.goto(`/statistics/annual-summary?year=${CURRENT_YEAR}`);
  await expect(page.getByRole("heading", { name: `${CURRENT_YEAR} 年度业绩总结` })).toBeVisible();
  await expect(page.getByText(/全公司业绩/).first()).toBeVisible();

  const pdfResponse = await page.request.get(`/api/statistics/annual-summary/pdf?year=${CURRENT_YEAR}`);
  expect(pdfResponse.status()).toBe(200);
  expect(await pdfResponse.text()).toContain(`${CURRENT_YEAR}年度业绩总结`);

  const excelResponse = await page.request.get(`/api/statistics/annual-summary/export?year=${CURRENT_YEAR}`);
  expect(excelResponse.status()).toBe(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(await excelResponse.body()).buffer);
  expect(workbook.getWorksheet("合同明细")?.getRow(workbook.getWorksheet("合同明细")!.rowCount).getCell(7).value)
    .toBe(annual.overview.contractAmount);
  expect(workbook.getWorksheet("开票明细")?.getRow(workbook.getWorksheet("开票明细")!.rowCount).getCell(7).value)
    .toBe(annual.overview.invoiceAmount);
  expect(workbook.getWorksheet("回款明细")?.getRow(workbook.getWorksheet("回款明细")!.rowCount).getCell(8).value)
    .toBe(annual.overview.paymentAmount);
});
