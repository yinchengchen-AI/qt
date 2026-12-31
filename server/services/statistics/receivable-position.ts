import { Prisma } from "@prisma/client";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { AGING_BUCKET_KEYS, type AgingBucketKey, type AgingBuckets, type ReceivablePosition } from "@/lib/types/aging";

const DAY_MS = 86_400_000;

export function roundMoney2(v: Prisma.Decimal.Value): number {
  return new Prisma.Decimal(v).toDecimalPlaces(2).toNumber();
}

/** 按 UTC 日历日差计算整数天数，与既有统计账龄 daysBetween 保持完全一致。 */
export function daysBetweenUtcCalendar(later: Date, earlier: Date): number {
  const a = Date.UTC(later.getUTCFullYear(), later.getUTCMonth(), later.getUTCDate());
  const b = Date.UTC(earlier.getUTCFullYear(), earlier.getUTCMonth(), earlier.getUTCDate());
  return Math.floor((a - b) / DAY_MS);
}

/** 逾期四桶。调用方必须先排除基准日晚于 asOf 的记录，保证 days >= 0。 */
export function bucketOfOverdueDays(days: number): AgingBucketKey {
  if (days <= 30) return "0-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

export type DueReceivableClass =
  | { kind: "skip" }
  | { kind: "dq"; remaining: number }
  | { kind: "not-due"; remaining: number; daysUntilDue: number }
  | { kind: "overdue"; remaining: number; daysOverdue: number; bucket: AgingBucketKey };

export function dueBasisDate(inv: { dueDate: Date | null; actualIssueDate: Date | null }): Date | null {
  return inv.dueDate ?? inv.actualIssueDate;
}

/**
 * 按到期基准把一张未结清已开票发票分到 DQ 隔离 / 未到期 / 逾期之一。
 * DQ 优先于未到期，确保三个类别互斥且覆盖全部未收余额。
 */
export function classifyDueReceivable(
  input: {
    amount: Prisma.Decimal.Value;
    paidAmount: Prisma.Decimal.Value;
    actualIssueDate: Date | null;
    dueDate: Date | null;
    isDqExcluded: boolean;
  },
  asOf: Date
): DueReceivableClass {
  const refDate = dueBasisDate(input);
  if (!refDate) return { kind: "skip" };
  const remain = new Prisma.Decimal(input.amount).minus(new Prisma.Decimal(input.paidAmount ?? 0));
  if (remain.lessThanOrEqualTo(MONEY_TOLERANCE)) return { kind: "skip" };
  const remaining = roundMoney2(remain);
  if (input.isDqExcluded) return { kind: "dq", remaining };
  if (asOf.getTime() < refDate.getTime()) {
    return { kind: "not-due", remaining, daysUntilDue: Math.max(0, -daysBetweenUtcCalendar(asOf, refDate)) };
  }
  const daysOverdue = daysBetweenUtcCalendar(asOf, refDate);
  return { kind: "overdue", remaining, daysOverdue, bucket: bucketOfOverdueDays(daysOverdue) };
}

export function summarizeReceivableClasses(classes: readonly DueReceivableClass[]): ReceivablePosition {
  const bucketDec = Object.fromEntries(AGING_BUCKET_KEYS.map((k) => [k, new Prisma.Decimal(0)])) as Record<AgingBucketKey, Prisma.Decimal>;
  let notDueDec = new Prisma.Decimal(0);
  let dqDec = new Prisma.Decimal(0);
  let notDueCount = 0;
  let dqCount = 0;

  for (const cls of classes) {
    if (cls.kind === "overdue") {
      bucketDec[cls.bucket] = bucketDec[cls.bucket]!.plus(cls.remaining);
    } else if (cls.kind === "not-due") {
      notDueDec = notDueDec.plus(cls.remaining);
      notDueCount += 1;
    } else if (cls.kind === "dq") {
      dqDec = dqDec.plus(cls.remaining);
      dqCount += 1;
    }
  }

  const overdueDec = AGING_BUCKET_KEYS.reduce((sum, k) => sum.plus(bucketDec[k]!), new Prisma.Decimal(0));
  const totalOpenDec = overdueDec.plus(notDueDec).plus(dqDec);
  const overdueCount = overdueCountFromBuckets(classes);
  const buckets = Object.fromEntries(
    AGING_BUCKET_KEYS.map((k) => [k, bucketDec[k]!.toDecimalPlaces(2).toNumber()])
  ) as AgingBuckets;
  const overdueAmount = overdueDec.toDecimalPlaces(2).toNumber();
  const totalOpenAmount = totalOpenDec.toDecimalPlaces(2).toNumber();
  const over90Amount = buckets["90+"];

  return {
    basisUsed: "due",
    totalOpenAmount,
    totalOpenCount: overdueCount + notDueCount + dqCount,
    overdueAmount,
    overdueRatio: totalOpenDec.greaterThan(0) ? roundMoney2(overdueDec.div(totalOpenDec).mul(100)) : 0,
    overdueInvoiceCount: overdueCount,
    notDueAmount: notDueDec.toDecimalPlaces(2).toNumber(),
    notDueInvoiceCount: notDueCount,
    over90Amount,
    over90ShareOfOverdue: overdueDec.greaterThan(0) ? roundMoney2(new Prisma.Decimal(over90Amount).div(overdueDec).mul(100)) : 0,
    buckets,
    dataQualityExcludedAmount: dqDec.toDecimalPlaces(2).toNumber(),
    dataQualityExcludedInvoiceCount: dqCount
  };
}

function overdueCountFromBuckets(classes: readonly DueReceivableClass[]): number {
  return classes.reduce((count, cls) => count + (cls.kind === "overdue" ? 1 : 0), 0);
}
