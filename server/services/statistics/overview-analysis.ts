import { Prisma } from "@prisma/client";
import { CUSTOMER_SCALE_MAP, CUSTOMER_TYPE_MAP } from "@/lib/shared/enum-maps";
import { businessIsoDate } from "@/lib/shared/business-date";
import type {
  CustomerProfileSlice,
  CustomerRankItem,
  RegionBreakdownItem,
  StatsCohortConversion,
  StatsOverviewData
} from "@/lib/types/statistics-overview";
import type { DashboardFlowKpi, DashboardSummary } from "@/lib/types/dashboard";
import { calcGrowthRate } from "@/lib/statistics/ui";
import { buildPeriodTrendBuckets, pickPeriodTrendGranularity, summarizePeriodTrend } from "@/lib/statistics/period-trend";
import { roundMoney2 } from "./receivable-position";
import { normalizeRegionPart, type ResolvedInstantRange } from "./flow-queries";
import type { DashboardScope } from "@/lib/types/dashboard";

export type OverviewFlowRows = {
  contracts: Array<{ id: string; customerId: string; signDate: Date; totalAmount: Prisma.Decimal.Value }>;
  invoices: Array<{ customerId: string; actualIssueDate: Date | null; amount: Prisma.Decimal.Value }>;
  payments: Array<{ customerId: string; receivedAt: Date; amount: Prisma.Decimal.Value }>;
};

export type OverviewCustomerInfo = {
  id: string;
  name: string;
  code: string;
  district: string | null;
  town: string | null;
};

export type PreviousTotals = {
  contract: { sum: Prisma.Decimal.Value; count: number };
  invoice: { sum: Prisma.Decimal.Value; count: number };
  payment: { sum: Prisma.Decimal.Value; count: number };
};

export type OverviewAggregateInput = {
  now: Date;
  range: ResolvedInstantRange;
  period: DashboardSummary["period"];
  rows: OverviewFlowRows;
  previous: PreviousTotals;
  cohortTotals: { invoicedAmount: Prisma.Decimal.Value; paidAmount: Prisma.Decimal.Value };
  receivables: StatsOverviewData["receivables"];
  customerTotal: number;
  newInRange: number;
  customerProfileRaw: {
    byScale: Array<{ key: string | null; count: number }>;
    byType: Array<{ key: string | null; count: number }>;
  };
  townRaw: Array<{ town: string | null; count: number }>;
  customerInfo: Map<string, OverviewCustomerInfo>;
  scopeMeta: { scope: DashboardScope; scopeLabel: string; rowRestricted: boolean };
};

function dec(v: Prisma.Decimal.Value | null | undefined): Prisma.Decimal {
  return new Prisma.Decimal(v ?? 0);
}

function decSum<T>(rows: readonly T[], pick: (r: T) => Prisma.Decimal.Value): Prisma.Decimal {
  return rows.reduce((s, r) => s.plus(dec(pick(r))), new Prisma.Decimal(0));
}

function ratioPct(numerator: Prisma.Decimal, denominator: Prisma.Decimal): number | null {
  return denominator.greaterThan(0) ? roundMoney2(numerator.div(denominator).mul(100)) : null;
}

function toFlowKpi(curDec: Prisma.Decimal, curCount: number, prevSum: Prisma.Decimal.Value, prevCount: number): DashboardFlowKpi {
  const amount = roundMoney2(curDec);
  const previousAmount = roundMoney2(prevSum);
  return {
    amount,
    count: curCount,
    previousAmount,
    previousCount: prevCount,
    growthRate: calcGrowthRate(amount, previousAmount),
    countGrowthRate: calcGrowthRate(curCount, prevCount)
  };
}

export function regionLabelOf(district: string | null, town: string | null): string {
  if (district && town) return `${district} ${town}`;
  if (town) return town;
  if (district) return `${district}（未填镇街）`;
  return "未填写区域";
}

function regionKeyOf(district: string | null, town: string | null): string {
  return JSON.stringify([district, town]);
}

function customerRegion(cust: OverviewCustomerInfo | undefined): { district: string | null; town: string | null; label: string } {
  const district = normalizeRegionPart(cust?.district);
  const town = normalizeRegionPart(cust?.town);
  return { district, town, label: regionLabelOf(district, town) };
}

export function buildRegionBreakdown(rows: OverviewFlowRows, customerInfo: Map<string, OverviewCustomerInfo>): RegionBreakdownItem[] {
  type Acc = {
    key: string;
    district: string | null;
    town: string | null;
    label: string;
    contractCount: number;
    dealIds: Set<string>;
    contractDec: Prisma.Decimal;
    invoiceDec: Prisma.Decimal;
    paymentDec: Prisma.Decimal;
  };
  const map = new Map<string, Acc>();
  const getAcc = (customerId: string): Acc => {
    const reg = customerRegion(customerInfo.get(customerId));
    const key = regionKeyOf(reg.district, reg.town);
    let acc = map.get(key);
    if (!acc) {
      acc = {
        key,
        district: reg.district,
        town: reg.town,
        label: reg.label,
        contractCount: 0,
        dealIds: new Set(),
        contractDec: new Prisma.Decimal(0),
        invoiceDec: new Prisma.Decimal(0),
        paymentDec: new Prisma.Decimal(0)
      };
      map.set(key, acc);
    }
    return acc;
  };
  for (const c of rows.contracts) {
    const a = getAcc(c.customerId);
    a.contractDec = a.contractDec.plus(dec(c.totalAmount));
    a.contractCount += 1;
    a.dealIds.add(c.customerId);
  }
  for (const i of rows.invoices) {
    getAcc(i.customerId).invoiceDec = getAcc(i.customerId).invoiceDec.plus(dec(i.amount));
  }
  for (const p of rows.payments) {
    getAcc(p.customerId).paymentDec = getAcc(p.customerId).paymentDec.plus(dec(p.amount));
  }
  return [...map.values()]
    .sort((a, b) => {
      const aUnfilled = a.district === null && a.town === null;
      const bUnfilled = b.district === null && b.town === null;
      if (aUnfilled !== bUnfilled) return aUnfilled ? 1 : -1;
      const diff = b.contractDec.minus(a.contractDec).toNumber();
      return diff !== 0 ? diff : a.label.localeCompare(b.label, "zh-CN");
    })
    .map((a) => ({
      key: a.key,
      label: a.label,
      district: a.district,
      town: a.town,
      contractCount: a.contractCount,
      dealCustomerCount: a.dealIds.size,
      contractAmount: roundMoney2(a.contractDec),
      invoiceAmount: roundMoney2(a.invoiceDec),
      paymentAmount: roundMoney2(a.paymentDec)
    }));
}

export function computeCustomerGroups(rows: OverviewFlowRows, customerInfo: Map<string, OverviewCustomerInfo>): CustomerRankItem[] {
  type Acc = { contractDec: Prisma.Decimal; invoiceDec: Prisma.Decimal; paymentDec: Prisma.Decimal; contractCount: number };
  const map = new Map<string, Acc>();
  const getAcc = (customerId: string): Acc => {
    let a = map.get(customerId);
    if (!a) {
      a = { contractDec: new Prisma.Decimal(0), invoiceDec: new Prisma.Decimal(0), paymentDec: new Prisma.Decimal(0), contractCount: 0 };
      map.set(customerId, a);
    }
    return a;
  };
  for (const c of rows.contracts) {
    const a = getAcc(c.customerId);
    a.contractDec = a.contractDec.plus(dec(c.totalAmount));
    a.contractCount += 1;
  }
  for (const i of rows.invoices) getAcc(i.customerId).invoiceDec = getAcc(i.customerId).invoiceDec.plus(dec(i.amount));
  for (const p of rows.payments) getAcc(p.customerId).paymentDec = getAcc(p.customerId).paymentDec.plus(dec(p.amount));
  return [...map.entries()].map(([customerId, a]) => {
    const cust = customerInfo.get(customerId);
    const reg = customerRegion(cust);
    return {
      customerId,
      isOther: false,
      name: cust?.name ?? "未知客户",
      code: cust?.code ?? "",
      regionLabel: reg.label,
      district: reg.district,
      town: reg.town,
      contractCount: a.contractCount,
      contractAmount: roundMoney2(a.contractDec),
      invoiceAmount: roundMoney2(a.invoiceDec),
      paymentAmount: roundMoney2(a.paymentDec)
    };
  }).sort((a, b) => b.contractAmount - a.contractAmount || a.code.localeCompare(b.code));
}

type MetricKey = "contractAmount" | "invoiceAmount" | "paymentAmount";

function rankWithOther(groups: readonly CustomerRankItem[], metric: MetricKey): CustomerRankItem[] {
  const field = metric as keyof Pick<CustomerRankItem, MetricKey>;
  const pool = groups.filter((g) => g[field] !== 0).sort((a, b) => b[field] - a[field] || a.code.localeCompare(b.code));
  const top = pool.slice(0, 10);
  const rest = pool.slice(10);
  if (rest.length === 0) return top;
  const sum = (pick: keyof Pick<CustomerRankItem, MetricKey>) => roundMoney2(decSum(rest, (r) => r[pick]));
  return [
    ...top,
    {
      customerId: null,
      isOther: true,
      name: `其余 ${rest.length} 家客户合计`,
      code: "",
      regionLabel: "",
      district: null,
      town: null,
      contractCount: 0,
      contractAmount: sum("contractAmount"),
      invoiceAmount: sum("invoiceAmount"),
      paymentAmount: sum("paymentAmount")
    }
  ];
}

/** 导出客户表最多 maxRows 行，超出部分按合同额排序汇总为「其余客户合计」行，三列金额合计仍等于区间总额。 */
export function capCustomerGroupsForExport(groups: readonly CustomerRankItem[], maxRows: number): CustomerRankItem[] {
  const cap = Math.max(1, Math.floor(maxRows));
  const sorted = [...groups].sort((a, b) => b.contractAmount - a.contractAmount || a.code.localeCompare(b.code));
  if (sorted.length <= cap) return sorted;
  const top = sorted.slice(0, cap - 1);
  const rest = sorted.slice(cap - 1);
  const sum = (pick: MetricKey) => roundMoney2(decSum(rest, (r) => r[pick]));
  return [
    ...top,
    {
      customerId: null,
      isOther: true,
      name: `其余 ${rest.length} 家客户合计`,
      code: "",
      regionLabel: "",
      district: null,
      town: null,
      contractCount: rest.reduce((s, r) => s + r.contractCount, 0),
      contractAmount: sum("contractAmount"),
      invoiceAmount: sum("invoiceAmount"),
      paymentAmount: sum("paymentAmount")
    }
  ];
}

export function capRegionsForExport(regions: readonly RegionBreakdownItem[], maxRows: number): RegionBreakdownItem[] {
  const cap = Math.max(1, Math.floor(maxRows));
  if (regions.length <= cap) return [...regions];
  const top = regions.slice(0, cap - 1);
  const rest = regions.slice(cap - 1);
  return [
    ...top,
    {
      key: "__other__",
      label: `其余 ${rest.length} 个区域合计`,
      district: null,
      town: null,
      contractCount: rest.reduce((s, r) => s + r.contractCount, 0),
      dealCustomerCount: rest.reduce((s, r) => s + r.dealCustomerCount, 0),
      contractAmount: roundMoney2(decSum(rest, (r) => r.contractAmount)),
      invoiceAmount: roundMoney2(decSum(rest, (r) => r.invoiceAmount)),
      paymentAmount: roundMoney2(decSum(rest, (r) => r.paymentAmount))
    }
  ];
}

function buildProfileSlices(
  rows: Array<{ key: string | null; count: number }>,
  map: Record<string, string>
): CustomerProfileSlice[] {
  return rows
    .map((r) => ({
      key: r.key,
      label: r.key ? (map[r.key] ?? r.key) : "未填写",
      count: r.count
    }))
    .sort((a, b) => {
      if (a.key === null && b.key !== null) return 1;
      if (b.key === null && a.key !== null) return -1;
      return b.count - a.count;
    });
}

export function aggregateOverview(input: OverviewAggregateInput): StatsOverviewData {
  const { rows, range, period, previous } = input;
  const cDec = decSum(rows.contracts, (c) => c.totalAmount);
  const iDec = decSum(rows.invoices, (i) => i.amount);
  const pDec = decSum(rows.payments, (p) => p.amount);
  const negativeCount = rows.invoices.filter((i) => dec(i.amount).lessThan(0)).length;
  const contract = toFlowKpi(cDec, rows.contracts.length, previous.contract.sum, previous.contract.count);
  const invoice = { ...toFlowKpi(iDec, rows.invoices.length, previous.invoice.sum, previous.invoice.count), negativeCount };
  const payment = toFlowKpi(pDec, rows.payments.length, previous.payment.sum, previous.payment.count);

  const trendGranularity = pickPeriodTrendGranularity(period.preset, range.from, range.to);
  const buckets = buildPeriodTrendBuckets(range.from, range.to, trendGranularity);
  const trend = summarizePeriodTrend(
    buckets,
    range,
    rows.contracts.map((c) => ({ date: c.signDate, amount: c.totalAmount })),
    rows.invoices.filter((i) => i.actualIssueDate).map((i) => ({ date: i.actualIssueDate!, amount: i.amount })),
    rows.payments.map((p) => ({ date: p.receivedAt, amount: p.amount }))
  );
  const granularityLabel = trendGranularity === "day" ? "按日统计" : trendGranularity === "week" ? "每 7 天分段统计" : "按月统计";

  const contractAmountDec = cDec;
  const invInDec = dec(input.cohortTotals.invoicedAmount);
  const paidInDec = dec(input.cohortTotals.paidAmount);
  const conversion: StatsCohortConversion = {
    contractCount: rows.contracts.length,
    contractAmount: roundMoney2(contractAmountDec),
    invoicedAmount: roundMoney2(invInDec),
    paidAmount: roundMoney2(paidInDec),
    invoiceCoverageRate: ratioPct(invInDec, contractAmountDec),
    paymentAchievementRate: ratioPct(paidInDec, contractAmountDec),
    invoicedPaymentRatio: ratioPct(paidInDec, invInDec),
    asOf: range.to.toISOString(),
    note: "同群口径：只追踪本区间新签的这批有效合同截至区间末的累计已开票净额与累计回款（按当前状态回算，非历史快照；含预收款时回款达成率可能超过 100%）。"
  };

  const groups = computeCustomerGroups(rows, input.customerInfo);
  const byScale = buildProfileSlices(input.customerProfileRaw.byScale, CUSTOMER_SCALE_MAP);
  const byType = buildProfileSlices(input.customerProfileRaw.byType, CUSTOMER_TYPE_MAP);

  const legacyUnpaidDec = iDec.minus(pDec);
  const legacyOverview = {
    contractAmount: contract.amount,
    invoiceAmount: invoice.amount,
    paymentAmount: payment.amount,
    unpaidAmount: roundMoney2(legacyUnpaidDec.greaterThan(0) ? legacyUnpaidDec : new Prisma.Decimal(0)),
    invoiceRate: ratioPct(iDec, cDec) ?? 0,
    paymentRate: ratioPct(pDec, iDec) ?? 0,
    contractCount: contract.count,
    invoiceCount: invoice.count,
    paymentCount: payment.count
  };

  const monthBuckets = buildPeriodTrendBuckets(range.from, range.to, "month");
  const monthlyTrend = summarizePeriodTrend(
    monthBuckets,
    range,
    rows.contracts.map((c) => ({ date: c.signDate, amount: c.totalAmount })),
    rows.invoices.filter((i) => i.actualIssueDate).map((i) => ({ date: i.actualIssueDate!, amount: i.amount })),
    rows.payments.map((p) => ({ date: p.receivedAt, amount: p.amount }))
  );
  const series = monthlyTrend.map((t) => ({
    month: businessIsoDate(new Date(t.start)).slice(0, 7),
    contractAmount: t.contractAmount,
    invoiceAmount: t.invoiceAmount,
    paymentAmount: t.paymentAmount
  }));

  const townDistribution = [...input.townRaw]
    .map((t) => ({ town: t.town, count: t.count }))
    .sort((a, b) => b.count - a.count);

  return {
    meta: {
      generatedAt: input.now.toISOString(),
      asOf: range.to.toISOString(),
      scope: input.scopeMeta.scope,
      scopeLabel: input.scopeMeta.scopeLabel,
      rowRestricted: input.scopeMeta.rowRestricted
    },
    period,
    granularityLabel,
    flow: { contract, invoice, payment },
    receivables: input.receivables,
    conversion,
    customers: { total: input.customerTotal, newInRange: input.newInRange },
    trendGranularity,
    trend,
    breakdown: {
      regions: buildRegionBreakdown(rows, input.customerInfo),
      customerRankings: {
        contract: rankWithOther(groups, "contractAmount"),
        invoice: rankWithOther(groups, "invoiceAmount"),
        payment: rankWithOther(groups, "paymentAmount")
      }
    },
    customerProfile: { total: input.customerTotal, byScale, byType },
    overview: legacyOverview,
    series,
    distribution: { byScale, byType },
    townDistribution
  };
}
