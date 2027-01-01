import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { buildAnnualReviewCore, type AnnualReviewRawContract } from "@/server/services/annual-review/metrics";
import { summarizeAnnualAgingRows, toAnnualAgingData } from "@/server/services/statistics/annual-aging";
import { businessDayStart, businessDayEnd } from "@/lib/shared/business-date";
function contract(customerId: string, day: string, amount: string, serviceType: string, ownerUserId: string): AnnualReviewRawContract {
  return { customerId, serviceType, ownerUserId, signDate: new Date(`${day}T10:00:00+08:00`), totalAmount: amount };
}
const emptyAging = summarizeAnnualAgingRows({ invoices: [], paidMap: new Map(), dqMap: new Map(), asOf: businessDayEnd(2026, 12, 31) });
describe("年度回顾指标纯计算", () => {
  const baseInput = () => ({
    year: 2026,
    now: new Date("2027-01-02T00:00:00.000Z"),
    contracts: [
      contract("c-new1", "2026-01-15", "100.10", "LEGACY-2", "u1"),
      contract("c-new1", "2026-09-01", "200.20", "LEGACY-2", "u1"),
      contract("c-old1", "2026-06-01", "300.30", "LEGACY-5.13", "u2"),
      contract("c-old1", "2026-12-31", "0.40", "LEGACY-5", "u2"),
      contract("c-old2", "2026-03-01", "100.00", "A", "u3"),
      contract("c-3", "2026-03-02", "50", "B", "u4"),
      contract("c-4", "2026-04-02", "40", "C", "u5"),
      contract("c-5", "2026-05-02", "30", "D", "u5"),
      contract("c-6", "2026-05-03", "20", "E", "u5"),
      // 越界与年末边界行：UTC 2026-12-31 16:00 已是东八区 2027-01-01 00:00，应排除
      { customerId: "c-out", serviceType: "A", ownerUserId: "u9", signDate: new Date("2026-12-31T16:00:00Z"), totalAmount: "9999" },
      { customerId: "c-pre", serviceType: "A", ownerUserId: "u9", signDate: new Date("2025-12-31T15:59:59Z"), totalAmount: "8888" }
    ],
    invoices: [
      { amount: "500.00", actualIssueDate: new Date("2026-06-10T00:00:00+08:00") },
      { amount: "-20.00", actualIssueDate: new Date("2026-06-20T00:00:00+08:00") },
      { amount: "999.00", actualIssueDate: null },
      { amount: "5000.00", actualIssueDate: new Date("2027-01-01T00:00:00+08:00") }
    ],
    payments: [
      { amount: "300.00", receivedAt: new Date("2026-02-10T00:00:00+08:00"), method: "BANK_TRANSFER" },
      { amount: "100.00", receivedAt: new Date("2026-11-10T00:00:00+08:00"), method: "CASH" },
      { amount: "700.00", receivedAt: new Date("2027-01-01T00:00:00+08:00"), method: "BANK_TRANSFER" }
    ],
    previousTotals: {
      contractAmount: "600.00",
      contractCount: 5,
      invoiceAmount: "400.00",
      invoiceCount: 4,
      paymentAmount: "500.00",
      paymentCount: 5
    },
    preYearCustomerIds: ["c-old1", "c-old2", "c-pre1", "c-pre2"],
    prePreviousYearCustomerIds: ["c-old1", "c-old2"],
    serviceTypeLabels: new Map<string, string>([
      ["LEGACY-2", "社会化服务"],
      ["LEGACY-5.13", "安全生产台账"],
      ["LEGACY-5", "安全生产台账"]
    ]),
    customerMeta: new Map([
      ["c-new1", { city: "杭州市", district: "余杭区", name: "秘密客户甲全称", shortName: "秘密客户甲简称" }],
      ["c-old1", { city: "杭州市", district: "余杭区", name: "存量客户乙", shortName: null }],
      ["c-old2", { city: "杭州市", district: "临平区", name: "存量客户丙", shortName: null }],
      ["c-3", { city: "宁波市", district: "鄞州区", name: "客户三", shortName: null }],
      ["c-4", { city: "宁波市", district: "海曙区", name: "客户四", shortName: null }],
      ["c-5", { city: "绍兴市", district: "越城区", name: "客户五", shortName: null }],
      ["c-6", { city: "绍兴市", district: "  ", name: "客户六", shortName: null }]
    ]),
    ownerNames: new Map([
      ["u1", "负责人张三"],
      ["u2", "负责人李四"],
      ["u3", "负责人王五"],
      ["u4", "负责人赵六"],
      ["u5", "负责人钱七"]
    ]),
    includeRankings: true,
    aging: emptyAging
  });
  it("首签/存量/成交互斥拆分且不受 createdAt 影响，同比按首签集合差计算", () => {
    const core = buildAnnualReviewCore(baseInput());
    // 当年有效成交客户 c-new1, c-old1, c-old2, c-3..c-6 共 7 家（c-out 已跨入 2027 不计）；首签 = c-new1, c-3..c-6 共 5 家
    expect(core.customers.activeCount).toBe(7);
    expect(core.customers.firstSignCount).toBe(5);
    expect(core.customers.existingCount).toBe(2);
    expect(core.customers.firstSignCount + core.customers.existingCount).toBe(core.customers.activeCount);
    // 上年首签 = preYear 4 个 - prePrevYear 2 个 = 2 个 -> 5 vs 2 => +150%
    expect(core.customers.previousFirstSignCount).toBe(2);
    expect(core.customers.firstSignYoy).toBe(150);
  });
  it("KPI/月度/峰值精确汇总，越界与空开票日排除，负净额月保留", () => {
    const core = buildAnnualReviewCore(baseInput());
    expect(core.kpis.contractAmount).toBe(841);
    expect(core.kpis.contractCount).toBe(9);
    expect(core.kpis.invoiceAmount).toBe(480);
    expect(core.kpis.invoiceCount).toBe(2);
    expect(core.kpis.paymentAmount).toBe(400);
    expect(core.kpis.paymentCount).toBe(2);
    expect(core.series).toHaveLength(12);
    expect(core.series.reduce((s, r) => s + r.contractAmount, 0)).toBeCloseTo(841, 2);
    expect(core.series.reduce((s, r) => s + r.invoiceAmount, 0)).toBeCloseTo(480, 2);
    expect(core.highlights.peakContractMonth).toMatchObject({ month: "2026-06", amount: 300.3, count: 1 });
    expect(core.highlights.peakInvoiceMonth).toEqual({ month: "2026-06", amount: 480 });
    expect(core.highlights.peakPaymentMonth).toEqual({ month: "2026-02", amount: 300 });
    expect(core.highlights.peakSignDay).toMatchObject({ date: "2026-06-01", amount: 300.3 });
    expect(core.payment.bankTransferShare).toBe(75);
  });
  it("服务类型按字典中文 label 合并、不泄漏 LEGACY 编码，尾项合并后对账总盘", () => {
    const core = buildAnnualReviewCore(baseInput());
    const labels = core.serviceTypes.map((s) => s.label);
    expect(labels).not.toContain("LEGACY-2");
    expect(labels.filter((l) => l === "安全生产台账")).toHaveLength(1);
    expect(labels).toContain("其余类型合计");
    const safe = core.serviceTypes.find((s) => s.label === "安全生产台账")!;
    expect(safe.contractCount).toBe(2);
    expect(safe.contractAmount).toBeCloseTo(300.7, 2);
    expect(core.serviceTypes.reduce((s, r) => s + r.contractCount, 0)).toBe(9);
    expect(Number(core.serviceTypes.reduce((s, r) => s + r.contractAmount, 0).toFixed(2))).toBe(841);
    expect(JSON.stringify(core.serviceTypes)).not.toContain("LEGACY-");
  });
  it("区域合计对账总盘且 customerCount 跨桶不重复，覆盖数只算非空值", () => {
    const core = buildAnnualReviewCore(baseInput());
    expect(Number(core.regions.reduce((s, r) => s + r.contractAmount, 0).toFixed(2))).toBe(841);
    expect(core.regions.reduce((s, r) => s + r.contractCount, 0)).toBe(9);
    expect(core.regions.reduce((s, r) => s + r.customerCount, 0)).toBe(7);
    expect(core.regionSummary.cityCount).toBe(3);
    expect(core.regionSummary.districtCount).toBe(5);
    expect(core.regions.some((r) => r.district === "未填写")).toBe(true);
  });
  it("受限口径不查询也不输出实名榜单或姓名，非受限口径按 shortName 优先与归属排序", () => {
    const full = buildAnnualReviewCore(baseInput());
    expect(full.topCustomers?.[0]).toMatchObject({ name: "存量客户乙", contractAmount: 300.7 });
    expect(full.topCustomers?.[1]).toMatchObject({ name: "秘密客户甲简称", contractAmount: 300.3 });
    expect(full.teams.topOwners?.[0]?.name).toBe("负责人李四");
    const masked = buildAnnualReviewCore({ ...baseInput(), includeRankings: false });
    expect(masked.topCustomers).toBeNull();
    expect(masked.teams.topOwners).toBeNull();
    const json = JSON.stringify(masked);
    for (const forbidden of ["秘密客户甲", "存量客户乙", "负责人张三", "负责人李四", "u1"]) {
      // key 仅作 map 索引不进入输出；明确校验内部 ownerId 与姓名都不出现在 JSON 中
      expect(json).not.toContain(forbidden);
    }
    // 全公司汇总指标与有榜单版本完全一致
    expect(masked.kpis).toEqual(full.kpis);
  });
  it("空数据与上年零基数不产生 NaN，同比返回 null 且峰值为 null", () => {
    const zeroAging = summarizeAnnualAgingRows({ invoices: [], paidMap: new Map(), dqMap: new Map(), asOf: businessDayEnd(2026, 12, 31) });
    const core = buildAnnualReviewCore({
      ...baseInput(),
      contracts: [],
      invoices: [],
      payments: [],
      preYearCustomerIds: [],
      prePreviousYearCustomerIds: [],
      previousTotals: { contractAmount: 0, contractCount: 0, invoiceAmount: 0, invoiceCount: 0, paymentAmount: 0, paymentCount: 0 },
      aging: zeroAging
    });
    expect(core.kpis.contractYoy).toBeNull();
    expect(core.customers.firstSignYoy).toBeNull();
    expect(core.highlights.peakContractMonth).toBeNull();
    expect(core.highlights.peakSignDay).toBeNull();
    expect(core.payment.bankTransferShare).toBeNull();
    expect(JSON.stringify(core)).not.toContain("NaN");
  });
  it("年末区间起止 00:00:00.000 与 23:59:59.999 边界精确包含", () => {
    const startC = contract("c-bound", "2026-01-01", "10", "A", "u1");
    startC.signDate = businessDayStart(2026, 1, 1);
    const endC = contract("c-bound2", "2026-12-31", "20", "A", "u1");
    endC.signDate = businessDayEnd(2026, 12, 31);
    const core = buildAnnualReviewCore({
      ...baseInput(),
      contracts: [startC, endC],
      invoices: [{ amount: "5.00", actualIssueDate: endC.signDate }],
      payments: []
    });
    expect(core.kpis.contractAmount).toBe(30);
    expect(core.series[0]?.contractAmount).toBe(10);
    expect(core.series[11]?.contractAmount).toBe(20);
  });
});
describe("年末逾期账龄纯 reducer（与 getAnnualAgingAt 同源）", () => {
  it("只统计已到基准日且未结清发票，DQ 单独隔离，四桶与 90+ 比例精确", () => {
    const asOf = businessDayEnd(2026, 12, 31);
    const day = (iso: string) => new Date(`${iso}T00:00:00+08:00`);
    const summary = summarizeAnnualAgingRows({
      asOf,
      invoices: [
        { id: "i1", customerId: "c1", customerName: "客户一", amount: "1000", actualIssueDate: day("2026-12-01"), dueDate: day("2026-12-21") }, // 逾期 10 天 -> 0-30
        { id: "i2", customerId: "c1", customerName: "客户一", amount: "500", actualIssueDate: day("2026-11-01"), dueDate: day("2026-11-20") }, // 41 天 -> 31-60
        { id: "i3", customerId: "c2", customerName: "客户二", amount: "800", actualIssueDate: day("2026-09-01"), dueDate: day("2026-09-20") }, // 102 天 -> 90+
        { id: "i4", customerId: "c2", customerName: "客户二", amount: "600", actualIssueDate: day("2026-10-01"), dueDate: day("2026-10-15") }, // DQ
        { id: "i5", customerId: "c3", customerName: "客户三", amount: "700", actualIssueDate: day("2026-12-25"), dueDate: day("2027-01-24") }, // 未到期
        { id: "i6", customerId: "c3", customerName: "客户三", amount: "100", actualIssueDate: day("2026-01-01"), dueDate: day("2026-01-20") } // 已收清
      ],
      paidMap: new Map([["i6", new Prisma.Decimal(100)]]),
      dqMap: new Map([["i4", ["INVALID_AGING_DATE"]]]),
    });
    expect(summary.buckets["0-30"]).toBe(1000);
    expect(summary.buckets["31-60"]).toBe(500);
    expect(summary.buckets["61-90"]).toBe(0);
    expect(summary.buckets["90+"]).toBe(800);
    expect(summary.totalReceivable).toBe(2300);
    expect(summary.overdueInvoiceCount).toBe(3);
    expect(summary.over90Ratio).toBe(34.78);
    expect(summary.dataQualityExcludedAmount).toBe(600);
    expect(summary.dataQualityExcludedInvoiceCount).toBe(1);
    const publicShape = toAnnualAgingData(summary);
    expect("overdueInvoiceCount" in publicShape).toBe(false);
    expect(publicShape.totalReceivable).toBe(2300);
  });
});
