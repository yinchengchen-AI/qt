import type { AnnualSummaryData } from "@/lib/types/annual-summary";

export function annualSummaryFixture(year = 2026, scope: "COMPANY" | "PERSONAL" = "COMPANY"): AnnualSummaryData {
  return {
    year,
    scope,
    scopeLabel: scope === "COMPANY" ? "全公司业绩" : "销售（S001）的个人业绩",
    generatedAt: "2026-12-07T01:30:00.000Z",
    isCurrentYear: true,
    range: { from: `${year}-01-01T00:00:00.000Z`, to: "2026-12-07T01:30:00.000Z" },
    previousRange: { from: `${year - 1}-01-01T00:00:00.000Z`, to: "2025-12-07T01:30:00.000Z" },
    overview: {
      contractAmount: 1000,
      invoiceAmount: 600,
      paymentAmount: 300,
      unpaidAmount: 300,
      invoiceRate: 60,
      paymentRate: 50,
      contractCount: 2,
      invoiceCount: 3,
      paymentCount: 1
    },
    previousOverview: {
      contractAmount: 800,
      invoiceAmount: 500,
      paymentAmount: 250,
      unpaidAmount: 250,
      invoiceRate: 62.5,
      paymentRate: 50,
      contractCount: 1,
      invoiceCount: 2,
      paymentCount: 1
    },
    yoy: { contractAmount: 25, invoiceAmount: 20, paymentAmount: 20, contractCount: 100, newCustomers: 100 },
    series: [{ month: `${year}-01`, contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 }],
    team: scope === "COMPANY" ? [{ key: "owner-1", name: "负责人甲", employeeNo: "E001", contractCount: 2, contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 }] : null,
    customers: [{ key: "customer-1", name: "客户甲", code: "C001", contractCount: 2, contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 }],
    regions: [{ key: "余杭区:仓前街道", name: "余杭区 仓前街道", district: "余杭区", town: "仓前街道", customerCount: 1, contractCount: 2, contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 }],
    customerStats: { newCount: 2, previousNewCount: 1, activeCount: 1, top5Concentration: 100 },
    contractStats: {
      newCount: 1,
      renewalCount: 1,
      renewalAmount: 400,
      byServiceType: [{ key: "OTHER", label: "其他服务", contractCount: 2, contractAmount: 1000 }]
    },
    aging: {
      buckets: { "0-30": 100, "31-60": 0, "61-90": 0, "90+": 20 },
      totalReceivable: 120,
      over90Amount: 20,
      over90Ratio: 16.67,
      dataQualityExcludedAmount: 0,
      dataQualityExcludedInvoiceCount: 0,
      customers: [{ key: "customer-1", name: "客户甲", totalReceivable: 120, over90Amount: 20, invoiceCount: 1 }]
    },
    historicalNote: "本报告基于当前业务记录回算，不是历史快照。"
  };
}
