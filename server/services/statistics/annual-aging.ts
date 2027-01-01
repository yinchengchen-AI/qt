import { Prisma } from "@prisma/client";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import type { AnnualAgingData } from "@/lib/types/annual-summary";
import { bucketOfOverdueDays, daysBetweenUtcCalendar } from "./receivable-position";

export type AnnualAgingSummary = AnnualAgingData & {
  overdueInvoiceCount: number;
};

export type AnnualAgingInvoiceRow = {
  id: string;
  customerId: string;
  customerName: string;
  amount: Prisma.Decimal.Value;
  actualIssueDate: Date | null;
  dueDate: Date | null;
};

export function emptyAnnualAgingSummary(): AnnualAgingSummary {
  return {
    buckets: { "0-30": 0, "31-60": 0, "61-90": 0, "90+": 0 },
    totalReceivable: 0,
    over90Amount: 0,
    over90Ratio: 0,
    dataQualityExcludedAmount: 0,
    dataQualityExcludedInvoiceCount: 0,
    overdueInvoiceCount: 0,
    customers: []
  };
}

export function toAnnualAgingData(summary: AnnualAgingSummary): AnnualAgingData {
  return {
    buckets: summary.buckets,
    totalReceivable: summary.totalReceivable,
    over90Amount: summary.over90Amount,
    over90Ratio: summary.over90Ratio,
    dataQualityExcludedAmount: summary.dataQualityExcludedAmount,
    dataQualityExcludedInvoiceCount: summary.dataQualityExcludedInvoiceCount,
    customers: summary.customers
  };
}

/** 年度总结与年度回顾共用的逾期应收纯 reducer；paidMap 必须来自完整分摊口径。 */
export function summarizeAnnualAgingRows(input: {
  invoices: readonly AnnualAgingInvoiceRow[];
  paidMap: ReadonlyMap<string, Prisma.Decimal>;
  dqMap: ReadonlyMap<string, readonly string[]>;
  asOf: Date;
}): AnnualAgingSummary {
  const result = emptyAnnualAgingSummary();
  const customerMap = new Map<string, { name: string; total: Prisma.Decimal; over90: Prisma.Decimal; count: number }>();
  let dataQualityExcludedAmount = new Prisma.Decimal(0);
  let overdueInvoiceCount = 0;

  for (const invoice of input.invoices) {
    const basisDate = invoice.dueDate ?? invoice.actualIssueDate;
    if (!basisDate) continue;
    const remaining = new Prisma.Decimal(invoice.amount).minus(input.paidMap.get(invoice.id) ?? 0);
    if (remaining.lessThanOrEqualTo(MONEY_TOLERANCE)) continue;
    if (input.asOf.getTime() < new Date(basisDate).getTime()) continue;
    if (input.dqMap.get(invoice.id)?.length) {
      dataQualityExcludedAmount = dataQualityExcludedAmount.plus(remaining);
      result.dataQualityExcludedInvoiceCount += 1;
      continue;
    }
    const days = daysBetweenUtcCalendar(input.asOf, new Date(basisDate));
    const key = bucketOfOverdueDays(days);
    overdueInvoiceCount += 1;
    result.buckets[key] = Number(new Prisma.Decimal(result.buckets[key]).plus(remaining).toFixed(2));
    const customer = customerMap.get(invoice.customerId) ?? {
      name: invoice.customerName,
      total: new Prisma.Decimal(0),
      over90: new Prisma.Decimal(0),
      count: 0
    };
    customer.total = customer.total.plus(remaining);
    if (key === "90+") customer.over90 = customer.over90.plus(remaining);
    customer.count += 1;
    customerMap.set(invoice.customerId, customer);
  }

  result.totalReceivable = Number(
    new Prisma.Decimal(result.buckets["0-30"])
      .plus(result.buckets["31-60"])
      .plus(result.buckets["61-90"])
      .plus(result.buckets["90+"])
      .toFixed(2)
  );
  result.over90Amount = result.buckets["90+"];
  result.over90Ratio = result.totalReceivable > 0
    ? Number(new Prisma.Decimal(result.over90Amount).div(result.totalReceivable).mul(100).toFixed(2))
    : 0;
  result.dataQualityExcludedAmount = Number(dataQualityExcludedAmount.toFixed(2));
  result.overdueInvoiceCount = overdueInvoiceCount;
  result.customers = [...customerMap.entries()].map(([key, row]) => ({
    key,
    name: row.name,
    totalReceivable: Number(row.total.toFixed(2)),
    over90Amount: Number(row.over90.toFixed(2)),
    invoiceCount: row.count
  })).sort((a, b) => b.totalReceivable - a.totalReceivable || a.name.localeCompare(b.name, "zh-CN"));
  return result;
}
