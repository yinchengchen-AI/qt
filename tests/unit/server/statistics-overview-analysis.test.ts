import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { aggregateOverview, capCustomerGroupsForExport, capRegionsForExport, computeCustomerGroups, type OverviewAggregateInput } from "@/server/services/statistics/overview-analysis";
import type { OverviewCustomerInfo } from "@/server/services/statistics/overview-analysis";
const D = (s: string) => new Prisma.Decimal(s);
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
function makeInput(): OverviewAggregateInput {
  const from = new Date("2026-12-01T00:00:00+08:00");
  const to = new Date("2026-12-15T16:00:00+08:00");
  const mMid = new Date(from.getTime() + (to.getTime() - from.getTime()) / 2);
  const prevFrom = new Date("2026-11-01T00:00:00+08:00");
  const customerInfo = new Map<string, OverviewCustomerInfo>();
  const contracts: OverviewAggregateInput["rows"]["contracts"] = [];
  for (let i = 1; i <= 15; i++) {
    const cid = `cust-${i}`;
    customerInfo.set(cid, {
      id: cid,
      name: `客户${i}`,
      code: `C${String(i).padStart(3, "0")}`,
      district: i % 3 === 0 ? null : "余杭区",
      town: i % 3 === 0 ? null : (i % 2 === 0 ? "五常街道" : "仓前街道")
    });
    contracts.push({ id: `ctr-${i}`, customerId: cid, signDate: mMid, totalAmount: i * 1000 });
  }
  // 加一个不在 customerInfo 中的 customerId，验证也不丢金额（归入未填写区域）
  contracts.push({ id: "ctr-orphan", customerId: "cust-missing", signDate: mMid, totalAmount: D("777.50") });
  const invoices: OverviewAggregateInput["rows"]["invoices"] = [
    { customerId: "cust-1", actualIssueDate: mMid, amount: 5000 },
    { customerId: "cust-2", actualIssueDate: mMid, amount: 2000 },
    { customerId: "cust-2", actualIssueDate: mMid, amount: -3500 },
    { customerId: "cust-orphan", actualIssueDate: mMid, amount: 120.25 }
  ];
  const payments: OverviewAggregateInput["rows"]["payments"] = [
    { customerId: "cust-1", receivedAt: mMid, amount: 2500 },
    { customerId: "cust-2", receivedAt: mMid, amount: 800 },
    { customerId: "cust-2", receivedAt: mMid, amount: 7000 }
  ];
  return {
    now: to,
    range: { from, to },
    period: { key: `custom:${from.toISOString()}:${to.toISOString()}`, preset: "custom", from: from.toISOString(), to: to.toISOString(), previousFrom: prevFrom.toISOString(), previousTo: new Date(from.getTime() - 1).toISOString(), comparisonLabel: "较上一等长区间" },
    rows: { contracts, invoices, payments },
    previous: { contract: { sum: 0, count: 0 }, invoice: { sum: 10000, count: 3 }, payment: { sum: 4000, count: 2 } },
    cohortTotals: { invoicedAmount: 6200, paidAmount: 3300 },
    receivables: {
      totalOpenAmount: 1500, totalOpenCount: 3, overdueAmount: 1000, overdueRatio: 66.67, overdueInvoiceCount: 2,
      notDueAmount: 400, notDueInvoiceCount: 1, over90Amount: 0, over90ShareOfOverdue: 0,
      buckets: { "0-30": 600, "31-60": 400, "61-90": 0, "90+": 0 }, dataQualityExcludedAmount: 100, dataQualityExcludedInvoiceCount: 0,
      asOf: to.toISOString()
    },
    customerTotal: 20,
    newInRange: 5,
    customerProfileRaw: { byScale: [{ key: "LARGE", count: 8 }, { key: null, count: 12 }], byType: [{ key: "ENTERPRISE", count: 15 }, { key: "GOV", count: 5 }] },
    townRaw: [],
    customerInfo,
    scopeMeta: { scope: "COMPANY", scopeLabel: "全公司统计范围", rowRestricted: false }
  };
}
describe("aggregateOverview 纯聚合守恒", () => {
  it("trend、全量区域、Top10+其余客户榜在所有指标上都与总盘金额严格相等（含负数净额与缺失客户）", () => {
    const d = aggregateOverview(makeInput());
    const expectedC = sum(Array.from({ length: 15 }, (_, i) => (i + 1) * 1000)) + 777.5;
    expect(d.flow.contract.amount).toBe(expectedC);
    expect(d.flow.contract.previousAmount).toBe(0);
    expect(d.flow.contract.growthRate).toBeNull();
    expect(d.flow.invoice.amount).toBe(3620.25); // 5000 + 2000 - 3500 + 120.25
    expect(d.flow.invoice.negativeCount).toBe(1);
    expect(d.flow.payment.amount).toBe(10300);
    for (const field of ["contractAmount", "invoiceAmount", "paymentAmount"] as const) {
      const flowAmount = field === "contractAmount" ? d.flow.contract.amount : field === "invoiceAmount" ? d.flow.invoice.amount : d.flow.payment.amount;
      expect(sum(d.trend.map((t) => t[field]))).toBe(flowAmount);
      expect(sum(d.breakdown.regions.map((r) => r[field]))).toBe(flowAmount);
    }
    expect(d.breakdown.regions.at(-1)?.label).toBe("未填写区域");
    expect(d.breakdown.customerRankings.contract.at(-1)?.isOther).toBe(true);
    for (const key of ["contract", "invoice", "payment"] as const) {
      const field = key === "contract" ? "contractAmount" : key === "invoice" ? "invoiceAmount" : "paymentAmount";
      expect(sum(d.breakdown.customerRankings[key].map((r) => r[field]))).toBe(d.flow[key].amount);
    }
    expect(d.customers.newInRange).toBe(5);
    expect(d.customerProfile.byScale.reduce((s, x) => s + x.count, 0)).toBe(20);
    expect(d.customerProfile.byType.reduce((s, x) => s + x.count, 0)).toBe(20);
    expect(d.conversion.contractAmount).toBe(d.flow.contract.amount);
    const expectedInvRate = new Prisma.Decimal(6200).div(expectedC).mul(100).toDecimalPlaces(2).toNumber();
    expect(d.conversion.invoiceCoverageRate).toBe(expectedInvRate);
    expect(d.conversion.paymentAchievementRate).toBe(new Prisma.Decimal(3300).div(expectedC).mul(100).toDecimalPlaces(2).toNumber());
  });
  it("导出客户/区域行截断后行数受限但各数值列合计仍与全集一致", () => {
    const input = makeInput();
    const groups = computeCustomerGroups(input.rows, input.customerInfo);
    const cappedC = capCustomerGroupsForExport(groups, 4);
    expect(cappedC.length).toBeLessThanOrEqual(4);
    for (const k of ["contractAmount", "invoiceAmount", "paymentAmount", "contractCount"] as const) {
      expect(sum(cappedC.map((r) => r[k]))).toBe(sum(groups.map((r) => r[k])));
    }
    const d = aggregateOverview(input);
    const cappedR = capRegionsForExport(d.breakdown.regions, 2);
    expect(cappedR.length).toBe(2);
    for (const k of ["contractAmount", "invoiceAmount", "paymentAmount", "contractCount", "dealCustomerCount"] as const) {
      expect(sum(cappedR.map((r) => r[k]))).toBe(sum(d.breakdown.regions.map((r) => r[k])));
    }
  });
  it("分母为 0 时同群转化率返回 null 而非 0 或 NaN", () => {
    const input = makeInput();
    input.rows = { contracts: [], invoices: [], payments: [] };
    input.cohortTotals = { invoicedAmount: 0, paidAmount: 0 };
    const d = aggregateOverview(input);
    expect(d.conversion.invoiceCoverageRate).toBeNull();
    expect(d.conversion.paymentAchievementRate).toBeNull();
    expect(d.conversion.invoicedPaymentRatio).toBeNull();
    expect(d.flow.invoice.growthRate).toBe(-100); // (0 - 10000) / 10000 = -100%
  });
});
