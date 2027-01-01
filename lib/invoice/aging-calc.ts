import { Prisma } from "@prisma/client";
import { businessDayDiff } from "@/lib/shared/business-date";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { AGING_BUCKET_KEYS, type AgingBucketKey, type AgingBuckets } from "@/lib/types/aging";

export type AgingCalcInvoice = {
  id: string;
  amount: Prisma.Decimal.Value;
  actualIssueDate: Date | null;
  dueDate: Date | null;
};

export type AgingCalcItem = {
  invoiceId: string;
  daysOverdue: number;
  remaining: number;
  bucket: AgingBucketKey;
};

export type DatedAgingContribution = {
  at: number;
  amount: Prisma.Decimal;
};

function round2(value: Prisma.Decimal.Value): number {
  return new Prisma.Decimal(value).toDecimalPlaces(2).toNumber();
}

function bucketOf(days: number): AgingBucketKey {
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

export function calculateAgingForDate(input: {
  basis: "issue" | "due";
  asOf: Date;
  asOfEnd?: Date;
  invoices: readonly AgingCalcInvoice[];
  paidByInvoice: ReadonlyMap<string, Prisma.Decimal>;
  dqCodesByInvoice: ReadonlyMap<string, readonly string[]>;
}) {
  const asOfEnd = input.asOfEnd ?? input.asOf;
  const bucketDecimals = Object.fromEntries(
    AGING_BUCKET_KEYS.map((key) => [key, new Prisma.Decimal(0)]),
  ) as Record<AgingBucketKey, Prisma.Decimal>;
  const items: AgingCalcItem[] = [];
  let totalReceivableDecimal = new Prisma.Decimal(0);
  let dataQualityExcludedAmountDecimal = new Prisma.Decimal(0);
  let dataQualityExcludedInvoiceCount = 0;
  const dataQualityByCodeDecimals = new Map<string, { amount: Prisma.Decimal; invoiceCount: number }>();

  for (const invoice of input.invoices) {
    const basisDate = input.basis === "issue"
      ? invoice.actualIssueDate
      : (invoice.dueDate ?? invoice.actualIssueDate);
    if (!basisDate) continue;
    if (invoice.actualIssueDate !== null && invoice.actualIssueDate.getTime() > asOfEnd.getTime()) continue;
    if (basisDate.getTime() > input.asOf.getTime()) continue;

    const remainingDecimal = new Prisma.Decimal(invoice.amount).minus(input.paidByInvoice.get(invoice.id) ?? 0);
    if (remainingDecimal.lessThanOrEqualTo(MONEY_TOLERANCE)) continue;
    const remaining = round2(remainingDecimal);
    const dqCodes = input.dqCodesByInvoice.get(invoice.id);
    if (dqCodes && dqCodes.length > 0) {
      dataQualityExcludedAmountDecimal = dataQualityExcludedAmountDecimal.plus(remaining);
      dataQualityExcludedInvoiceCount += 1;
      for (const code of dqCodes) {
        const current = dataQualityByCodeDecimals.get(code) ?? { amount: new Prisma.Decimal(0), invoiceCount: 0 };
        current.amount = current.amount.plus(remaining);
        current.invoiceCount += 1;
        dataQualityByCodeDecimals.set(code, current);
      }
      continue;
    }

    const daysOverdue = businessDayDiff(input.asOf, basisDate);
    const bucket = bucketOf(daysOverdue);
    items.push({ invoiceId: invoice.id, daysOverdue, remaining, bucket });
    bucketDecimals[bucket] = bucketDecimals[bucket].plus(remaining);
    totalReceivableDecimal = totalReceivableDecimal.plus(remaining);
  }

  return {
    items,
    buckets: Object.fromEntries(
      AGING_BUCKET_KEYS.map((key) => [key, round2(bucketDecimals[key])]),
    ) as AgingBuckets,
    totalReceivable: round2(totalReceivableDecimal),
    invoiceCount: items.length,
    dataQualityExcludedAmount: round2(dataQualityExcludedAmountDecimal),
    dataQualityExcludedInvoiceCount,
    dataQualityByCode: Object.fromEntries(
      [...dataQualityByCodeDecimals.entries()].map(([code, value]) => [code, {
        amount: round2(value.amount),
        invoiceCount: value.invoiceCount,
      }]),
    ),
  };
}

export function sumContributionsAt(
  index: ReadonlyMap<string, ReadonlyArray<DatedAgingContribution>>,
  invoiceIds: readonly string[] | undefined,
  cutoff: Date,
): Map<string, Prisma.Decimal> {
  const out = new Map<string, Prisma.Decimal>();
  for (const invoiceId of invoiceIds ?? [...index.keys()]) {
    for (const contribution of index.get(invoiceId) ?? []) {
      if (contribution.at > cutoff.getTime()) continue;
      out.set(invoiceId, (out.get(invoiceId) ?? new Prisma.Decimal(0)).plus(contribution.amount));
    }
  }
  return out;
}
