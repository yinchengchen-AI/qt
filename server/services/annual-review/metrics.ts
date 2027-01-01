import { Prisma } from "@prisma/client";
import type {
  AnnualReviewAging,
  AnnualReviewData,
  AnnualReviewMonthPoint,
  AnnualReviewRankRow,
  AnnualReviewRegionRow,
  AnnualReviewServiceSlice
} from "@/lib/types/annual-review";
import {
  ANNUAL_REVIEW_COMPANY_NAME,
  getAnnualReviewRange
} from "@/lib/annual-review/campaign";
import { businessDateParts, businessIsoDate } from "@/lib/shared/business-date";
import { formatCompact } from "@/lib/shared/format";
import { serviceTypeLabel } from "@/lib/shared/enum-maps";
import { calcGrowthRate } from "@/lib/statistics/ui";
import type { AnnualAgingSummary } from "@/server/services/statistics/annual-aging";

export type AnnualReviewRawContract = {
  customerId: string;
  serviceType: string;
  ownerUserId: string;
  signDate: Date;
  totalAmount: Prisma.Decimal.Value;
};

export type AnnualReviewRawInvoice = {
  amount: Prisma.Decimal.Value;
  actualIssueDate: Date | null;
};

export type AnnualReviewRawPayment = {
  amount: Prisma.Decimal.Value;
  receivedAt: Date;
  method: string;
};

export type AnnualReviewCustomerMeta = {
  city: string | null;
  district: string | null;
  name?: string;
  shortName?: string | null;
};

export type AnnualReviewCoreData = Omit<AnnualReviewData, "viewer">;

type Accumulator = {
  amount: Prisma.Decimal;
  count: number;
};

type IdentifiedAccumulator = Accumulator & { key: string };

function zero(): Accumulator {
  return { amount: new Prisma.Decimal(0), count: 0 };
}

function round2(value: Prisma.Decimal.Value): number {
  return Number(new Prisma.Decimal(value).toFixed(2));
}

function shareOf(part: Prisma.Decimal, total: Prisma.Decimal): number {
  return total.greaterThan(0) ? round2(part.div(total).mul(100)) : 0;
}

function addToMap(map: Map<string, IdentifiedAccumulator>, key: string, amount: Prisma.Decimal.Value): void {
  const row = map.get(key) ?? { key, ...zero() };
  row.amount = row.amount.plus(amount);
  row.count += 1;
  map.set(key, row);
}

function sortDescByAmount(rows: IdentifiedAccumulator[]): IdentifiedAccumulator[] {
  return rows.sort((a, b) => b.amount.comparedTo(a.amount) || a.key.localeCompare(b.key, "zh-CN"));
}

function sumDecimal(values: readonly Prisma.Decimal[]): Prisma.Decimal {
  return values.reduce((acc, value) => acc.plus(value), new Prisma.Decimal(0));
}

export function buildAnnualReviewCore(input: {
  year: number;
  now: Date;
  contracts: readonly AnnualReviewRawContract[];
  invoices: readonly AnnualReviewRawInvoice[];
  payments: readonly AnnualReviewRawPayment[];
  previousTotals: {
    contractAmount: Prisma.Decimal.Value;
    contractCount: number;
    invoiceAmount: Prisma.Decimal.Value;
    invoiceCount: number;
    paymentAmount: Prisma.Decimal.Value;
    paymentCount: number;
  };
  preYearCustomerIds: readonly string[];
  prePreviousYearCustomerIds: readonly string[];
  serviceTypeLabels: ReadonlyMap<string, string>;
  customerMeta: ReadonlyMap<string, AnnualReviewCustomerMeta>;
  ownerNames: ReadonlyMap<string, string>;
  includeRankings: boolean;
  aging: AnnualAgingSummary;
}): AnnualReviewCoreData {
  const { year, now } = input;
  const range = getAnnualReviewRange(year);

  let contractAmountDec = new Prisma.Decimal(0);
  let contractCount = 0;
  let invoiceAmountDec = new Prisma.Decimal(0);
  let invoiceCount = 0;
  let paymentAmountDec = new Prisma.Decimal(0);
  let paymentCount = 0;

  const monthly = new Map<string, {
    contract: Prisma.Decimal;
    contractCount: number;
    invoice: Prisma.Decimal;
    payment: Prisma.Decimal;
  }>();
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, "0")}`;
    monthly.set(key, {
      contract: new Prisma.Decimal(0),
      contractCount: 0,
      invoice: new Prisma.Decimal(0),
      payment: new Prisma.Decimal(0)
    });
  }

  const contractByCustomer = new Map<string, IdentifiedAccumulator>();
  const contractByOwner = new Map<string, IdentifiedAccumulator>();
  const contractByServiceLabel = new Map<string, IdentifiedAccumulator>();
  const dayAccumulator = new Map<string, IdentifiedAccumulator>();
  const activeCustomerIds = new Set<string>();
  const ownerIds = new Set<string>();

  for (const contract of input.contracts) {
    const monthKey = businessIsoDate(contract.signDate).slice(0, 7);
    const bucket = monthly.get(monthKey);
    if (!bucket || contract.signDate.getTime() < range.from.getTime() || contract.signDate.getTime() > range.to.getTime()) continue;
    const amount = new Prisma.Decimal(contract.totalAmount);
    contractAmountDec = contractAmountDec.plus(amount);
    contractCount += 1;
    bucket.contract = bucket.contract.plus(amount);
    bucket.contractCount += 1;
    activeCustomerIds.add(contract.customerId);
    ownerIds.add(contract.ownerUserId);
    addToMap(contractByCustomer, contract.customerId, amount);
    addToMap(contractByOwner, contract.ownerUserId, amount);

    const rawDictLabel = input.serviceTypeLabels.get(contract.serviceType);
    const label = rawDictLabel?.trim() || serviceTypeLabel(contract.serviceType).trim() || "其他";
    addToMap(contractByServiceLabel, label, amount);

    const dayKey = businessIsoDate(contract.signDate);
    addToMap(dayAccumulator, dayKey, amount);
  }

  for (const invoice of input.invoices) {
    if (!invoice.actualIssueDate) continue;
    if (invoice.actualIssueDate.getTime() < range.from.getTime() || invoice.actualIssueDate.getTime() > range.to.getTime()) continue;
    const bucket = monthly.get(businessIsoDate(invoice.actualIssueDate).slice(0, 7));
    if (!bucket) continue;
    const amount = new Prisma.Decimal(invoice.amount);
    invoiceAmountDec = invoiceAmountDec.plus(amount);
    invoiceCount += 1;
    bucket.invoice = bucket.invoice.plus(amount);
  }

  const quarterlyDec = [new Prisma.Decimal(0), new Prisma.Decimal(0), new Prisma.Decimal(0), new Prisma.Decimal(0)];
  let bankTransferAmountDec = new Prisma.Decimal(0);
  for (const payment of input.payments) {
    if (payment.receivedAt.getTime() < range.from.getTime() || payment.receivedAt.getTime() > range.to.getTime()) continue;
    const parts = businessDateParts(payment.receivedAt);
    const bucket = monthly.get(`${year}-${String(parts.month).padStart(2, "0")}`);
    if (!bucket) continue;
    const amount = new Prisma.Decimal(payment.amount);
    paymentAmountDec = paymentAmountDec.plus(amount);
    paymentCount += 1;
    bucket.payment = bucket.payment.plus(amount);
    const qIndex = Math.floor((parts.month - 1) / 3);
    quarterlyDec[qIndex] = quarterlyDec[qIndex]!.plus(amount);
    if (payment.method === "BANK_TRANSFER") bankTransferAmountDec = bankTransferAmountDec.plus(amount);
  }

  const series: AnnualReviewMonthPoint[] = [...monthly.entries()].map(([month, row]) => ({
    month,
    contractAmount: round2(row.contract),
    invoiceAmount: round2(row.invoice),
    paymentAmount: round2(row.payment)
  }));

  const peakContractEntry = [...monthly.entries()]
    .filter(([, row]) => row.contract.greaterThan(0))
    .sort((a, b) => b[1].contract.comparedTo(a[1].contract) || a[0].localeCompare(b[0]))[0];
  const peakContractMonth = peakContractEntry
    ? { month: peakContractEntry[0], amount: round2(peakContractEntry[1].contract), count: peakContractEntry[1].contractCount }
    : null;

  const peakInvoice = pickMaxPositive(series, (item) => item.invoiceAmount);
  const peakPayment = pickMaxPositive(series, (item) => item.paymentAmount);
  const peakDayEntry = [...dayAccumulator.values()]
    .filter((row) => row.amount.greaterThan(0))
    .sort((a, b) => b.amount.comparedTo(a.amount) || a.key.localeCompare(b.key))[0];
  const peakSignDay = peakDayEntry
    ? { date: peakDayEntry.key, amount: round2(peakDayEntry.amount), count: peakDayEntry.count }
    : null;

  const preYearSet = new Set(input.preYearCustomerIds);
  const prePreviousYearSet = new Set(input.prePreviousYearCustomerIds);
  const activeCount = activeCustomerIds.size;
  let firstSignCount = 0;
  for (const id of activeCustomerIds) {
    if (!preYearSet.has(id)) firstSignCount += 1;
  }
  const existingCount = activeCount - firstSignCount;
  let previousFirstSignCount = 0;
  for (const id of preYearSet) {
    if (!prePreviousYearSet.has(id)) previousFirstSignCount += 1;
  }

  const topCustomersSorted = sortDescByAmount([...contractByCustomer.values()]);
  const top5Customers = topCustomersSorted.slice(0, 5);
  const top5Concentration = shareOf(sumDecimal(top5Customers.map((row) => row.amount)), contractAmountDec);
  const topCustomers: AnnualReviewRankRow[] | null = input.includeRankings
    ? top5Customers.map((row) => {
        const meta = input.customerMeta.get(row.key);
        return {
          name: meta?.shortName?.trim() || meta?.name?.trim() || "未命名客户",
          contractCount: row.count,
          contractAmount: round2(row.amount),
          share: shareOf(row.amount, contractAmountDec)
        };
      })
    : null;

  const sortedServiceLabels = [...contractByServiceLabel.values()]
    .sort((a, b) => b.amount.comparedTo(a.amount) || a.key.localeCompare(b.key, "zh-CN"));
  const serviceTypes: AnnualReviewServiceSlice[] = sortedServiceLabels.slice(0, 5).map((row) => ({
    label: row.key,
    contractCount: row.count,
    contractAmount: round2(row.amount),
    share: shareOf(row.amount, contractAmountDec)
  }));
  if (sortedServiceLabels.length > 5) {
    const rest = sortedServiceLabels.slice(5);
    const restAmountDec = sumDecimal(rest.map((row) => row.amount));
    serviceTypes.push({
      label: "其余类型合计",
      contractCount: rest.reduce((sum, row) => sum + row.count, 0),
      contractAmount: round2(restAmountDec),
      share: shareOf(restAmountDec, contractAmountDec)
    });
  }

  const regionMap = new Map<string, { district: string; amount: Prisma.Decimal; contractCount: number; customers: Set<string> }>();
  const cities = new Set<string>();
  const nonEmptyDistricts = new Set<string>();
  for (const customerId of activeCustomerIds) {
    const meta = input.customerMeta.get(customerId);
    const city = meta?.city?.trim();
    const district = meta?.district?.trim();
    if (city) cities.add(city);
    if (district) nonEmptyDistricts.add(district);
  }
  for (const contract of input.contracts) {
    if (contract.signDate.getTime() < range.from.getTime() || contract.signDate.getTime() > range.to.getTime()) continue;
    const rawDistrict = input.customerMeta.get(contract.customerId)?.district?.trim();
    const district = rawDistrict || "未填写";
    const row = regionMap.get(district) ?? {
      district,
      amount: new Prisma.Decimal(0),
      contractCount: 0,
      customers: new Set<string>()
    };
    row.amount = row.amount.plus(contract.totalAmount);
    row.contractCount += 1;
    row.customers.add(contract.customerId);
    regionMap.set(district, row);
  }
  const sortedRegions = [...regionMap.values()].sort(
    (a, b) => b.amount.comparedTo(a.amount) || a.district.localeCompare(b.district, "zh-CN")
  );
  const toRegionRow = (row: { district: string; amount: Prisma.Decimal; contractCount: number; customers: Set<string> }): AnnualReviewRegionRow => ({
    district: row.district,
    customerCount: row.customers.size,
    contractCount: row.contractCount,
    contractAmount: round2(row.amount),
    share: shareOf(row.amount, contractAmountDec)
  });
  const regions: AnnualReviewRegionRow[] = sortedRegions.slice(0, 6).map(toRegionRow);
  if (sortedRegions.length > 6) {
    const rest = sortedRegions.slice(6);
    const restAmountDec = sumDecimal(rest.map((row) => row.amount));
    regions.push({
      district: "其余区域",
      customerCount: rest.reduce((sum, row) => sum + row.customers.size, 0),
      contractCount: rest.reduce((sum, row) => sum + row.contractCount, 0),
      contractAmount: round2(restAmountDec),
      share: shareOf(restAmountDec, contractAmountDec)
    });
  }
  const top2RegionAmountDec = sumDecimal(sortedRegions.slice(0, 2).map((row) => row.amount));

  const sortedOwners = sortDescByAmount([...contractByOwner.values()]);
  const top5Owners = sortedOwners.slice(0, 5);
  const top5OwnerShare = shareOf(sumDecimal(top5Owners.map((row) => row.amount)), contractAmountDec);
  const topOwners: AnnualReviewRankRow[] | null = input.includeRankings
    ? top5Owners.map((row) => ({
        name: input.ownerNames.get(row.key)?.trim() || "未命名成员",
        contractCount: row.count,
        contractAmount: round2(row.amount),
        share: shareOf(row.amount, contractAmountDec)
      }))
    : null;

  const contractAmount = round2(contractAmountDec);
  const invoiceAmount = round2(invoiceAmountDec);
  const paymentAmount = round2(paymentAmountDec);
  const previousContractAmount = new Prisma.Decimal(input.previousTotals.contractAmount);
  const previousInvoiceAmount = new Prisma.Decimal(input.previousTotals.invoiceAmount);
  const previousPaymentAmount = new Prisma.Decimal(input.previousTotals.paymentAmount);

  const contractYoy = calcGrowthRate(contractAmount, round2(previousContractAmount));
  const paymentYoy = calcGrowthRate(paymentAmount, round2(previousPaymentAmount));
  const firstSignYoy = calcGrowthRate(firstSignCount, previousFirstSignCount);

  const keywordOne = contractYoy === null
    ? "笃行致远"
    : contractYoy > 0
      ? "稳健增长"
      : contractYoy < 0
        ? "承压蓄力"
        : "稳中有进";
  const keywordTwo = activeCount > 0 ? `${activeCount} 家同行` : "深耕客户";
  const keywordThree = paymentYoy !== null && paymentYoy >= 0 ? "乘势而上" : "聚力回款";
  const nextFocus = paymentYoy !== null && paymentYoy < 0 && firstSignYoy !== null && firstSignYoy < 0
    ? `${year + 1} · 聚力回款与拓新突破`
    : paymentYoy !== null && paymentYoy < 0
      ? `${year + 1} · 聚力回款与提质增长`
      : `${year + 1} · 乘势而上再创佳绩`;
  const summaryLine = `全年有效签约 ${formatCompact(contractAmount)} 元，${activeCount} 家成交客户与我们并肩同行。` +
    (paymentYoy !== null && paymentYoy < 0 ? "新的一年，一起把回款节奏跑起来。" : "新的一年，让我们乘势而上、继续并肩前行。");

  const aging: AnnualReviewAging = {
    buckets: input.aging.buckets,
    totalOverdueAmount: input.aging.totalReceivable,
    over90Amount: input.aging.over90Amount,
    over90Ratio: input.aging.over90Ratio,
    overdueInvoiceCount: input.aging.overdueInvoiceCount,
    dataQualityExcludedAmount: input.aging.dataQualityExcludedAmount,
    dataQualityExcludedInvoiceCount: input.aging.dataQualityExcludedInvoiceCount
  };

  return {
    year,
    companyName: ANNUAL_REVIEW_COMPANY_NAME,
    scope: "COMPANY",
    scopeLabel: "全公司业绩（实名榜单按角色分级）",
    generatedAt: now.toISOString(),
    range: { from: range.from.toISOString(), to: range.to.toISOString() },
    kpis: {
      contractAmount,
      contractCount,
      contractYoy,
      contractCountYoy: calcGrowthRate(contractCount, input.previousTotals.contractCount),
      invoiceAmount,
      invoiceCount,
      invoiceYoy: calcGrowthRate(invoiceAmount, round2(previousInvoiceAmount)),
      paymentAmount,
      paymentCount,
      paymentYoy
    },
    series,
    highlights: {
      peakContractMonth,
      peakInvoiceMonth: peakInvoice ? { month: peakInvoice.month, amount: peakInvoice.invoiceAmount } : null,
      peakPaymentMonth: peakPayment ? { month: peakPayment.month, amount: peakPayment.paymentAmount } : null,
      peakSignDay
    },
    customers: {
      activeCount,
      firstSignCount,
      previousFirstSignCount,
      existingCount,
      firstSignYoy,
      top5Concentration,
      avgContractAmountPerCustomer: activeCount > 0 ? round2(contractAmountDec.div(activeCount)) : 0
    },
    serviceTypes,
    regions,
    regionSummary: {
      cityCount: cities.size,
      districtCount: nonEmptyDistricts.size,
      top2Share: shareOf(top2RegionAmountDec, contractAmountDec)
    },
    teams: {
      ownerCount: ownerIds.size,
      top5Share: top5OwnerShare,
      topOwners
    },
    topCustomers,
    payment: {
      quarterly: (["Q1", "Q2", "Q3", "Q4"] as const).map((quarter, index) => ({
        quarter,
        amount: round2(quarterlyDec[index]!)
      })),
      bankTransferShare: paymentAmountDec.greaterThan(0) ? shareOf(bankTransferAmountDec, paymentAmountDec) : null
    },
    aging,
    narrative: {
      keywords: [keywordOne, keywordTwo, keywordThree],
      summaryLine,
      nextFocus
    },
    notes: {
      historicalNote: "本回顾基于当前业务记录回算已结束自然年；合同状态、负责人、客户区域、红冲/退款及数据质量标记取当前值，不是历史快照。",
      paymentNote: "实收仅统计状态为已确认/已对账的回款按到账日（receivedAt）发生的流量，不含 PLANNED 计划回款、已取消与已退款记录。",
      newCustomerNote: "首签客户指历史首份有效合同（未删除、非零金额占位、已生效/完结）签订日落在该自然年的客户；不按系统建档时间判定，避免历史迁移补录虚增新增客户。",
      overdueNote: "年末逾期应收按 12 月 31 日 23:59:59.999（东八区）时点回算，仅含已到基准日且未结清的已开发票；历史实收截止取 COALESCE(confirmedAt, receivedAt) 与有效分摊口径，数据质量隔离金额单独列示。"
    }
  };
}

function pickMaxPositive<T>(items: readonly T[], pick: (item: T) => number): T | null {
  let best: T | null = null;
  let bestValue = 0;
  for (const item of items) {
    const value = pick(item);
    if (value > 0 && (best === null || value > bestValue)) {
      best = item;
      bestValue = value;
    }
  }
  return best;
}
