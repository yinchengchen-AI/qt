import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/types/session";
import { collectAnnualBusinessReportData, collectBusinessReportData } from "@/server/services/statistics/business-report-data";
import { buildBusinessReportPayload } from "@/server/services/ai/report-generation";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";
import { annualSummaryFixture } from "@/tests/fixtures/annual-summary";
import { getInvoiceAging, getOverview, getTimeSeries } from "@/server/services/statistics";
import {
  agingResultFixture,
  businessReportDataFixture,
  overviewFixture,
  reportRange,
  seriesFixture
} from "@/tests/fixtures/business-report";

vi.mock("@/server/services/statistics", () => ({
  getOverview: vi.fn(),
  getInvoiceAging: vi.fn(),
  getTimeSeries: vi.fn()
}));

vi.mock("@/server/services/statistics/annual-summary", () => ({ getAnnualSummary: vi.fn() }));

beforeEach(() => {
  vi.mocked(getOverview).mockResolvedValue(overviewFixture);
  vi.mocked(getTimeSeries).mockResolvedValue(seriesFixture);
  vi.mocked(getInvoiceAging).mockResolvedValue(agingResultFixture);
});

describe("collectBusinessReportData", () => {
  it("复用统计 Service 并排除发票号和明细分组", async () => {
    const user = { id: "sales-1", roleCode: "SALES" } as SessionUser;
    const result = await collectBusinessReportData(user, reportRange);

    expect(getOverview).toHaveBeenCalledWith(user, reportRange);
    expect(getTimeSeries).toHaveBeenCalledWith(user, reportRange);
    expect(getInvoiceAging).toHaveBeenCalledWith(user, {
      basis: "due",
      page: 1,
      pageSize: 1,
      sort: "daysOverdue:desc"
    });
    expect(result).toEqual(businessReportDataFixture);
    expect(JSON.stringify(result)).not.toContain("PRIVATE-001");
    expect(JSON.stringify(result)).not.toContain("i-private");
  });
});

describe("collectAnnualBusinessReportData", () => {
  it("仅白名单年度聚合进入最终 payload，客户和员工标识被剔除", async () => {
    const annual = annualSummaryFixture();
    annual.customers[0]!.name = "PRIVATE-CUSTOMER";
    annual.customers[0]!.key = "PRIVATE-CUSTOMER-ID";
    annual.team![0]!.name = "PRIVATE-OWNER";
    annual.team![0]!.key = "PRIVATE-OWNER-ID";
    annual.aging.customers[0]!.name = "PRIVATE-AGING-CUSTOMER";
    vi.mocked(getAnnualSummary).mockResolvedValue(annual);
    const user = { id: "admin-1", roleCode: "ADMIN" } as SessionUser;

    const result = await collectAnnualBusinessReportData(user, 2026);
    const payloadText = JSON.stringify(buildBusinessReportPayload(result));

    expect(getAnnualSummary).toHaveBeenCalledWith(user, 2026);
    expect(result.annual?.yoy.contractAmount).toBe(25);
    expect(result.annual?.contractStats.renewalAmount).toBe(400);
    expect(payloadText).toContain("Top5客户集中度");
    expect(payloadText).not.toContain("PRIVATE-CUSTOMER");
    expect(payloadText).not.toContain("PRIVATE-OWNER");
    expect(payloadText).not.toContain("PRIVATE-AGING-CUSTOMER");
    expect(payloadText).not.toContain("topCustomers");
    expect(payloadText).not.toContain("team");
  });
});
