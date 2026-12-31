import { Prisma } from "@prisma/client";
import type { RangePreset } from "@/lib/shared/date-range";
import { businessDateParts, businessDayStart, startOfBusinessDay } from "@/lib/shared/business-date";
import type { DashboardTrendGranularity, DashboardTrendPoint } from "@/lib/types/dashboard";
import { roundMoney2 } from "@/server/services/statistics/receivable-position";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export type TrendBucketDef = { label: string; startMs: number; endMs: number };

export function pickDashboardTrendGranularity(
  preset: RangePreset | "custom",
  from: Date,
  to: Date
): DashboardTrendGranularity {
  if (preset === "month") return "day";
  if (preset === "quarter") return "week";
  if (preset === "year") return "month";
  const spanDays = (to.getTime() - from.getTime()) / DAY_MS;
  if (spanDays <= 62) return "day";
  if (spanDays <= 186) return "week";
  return "month";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 生成首尾相接、互不重叠的闭区间桶 [startMs, endMs]，完整覆盖 [from, to]。 */
export function buildDashboardTrendBuckets(
  from: Date,
  to: Date,
  granularity: DashboardTrendGranularity
): TrendBucketDef[] {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  if (fromMs > toMs) throw new Error("trend from must not be after to");
  const buckets: TrendBucketDef[] = [];

  if (granularity === "day" || granularity === "week") {
    const stepMs = granularity === "day" ? DAY_MS : WEEK_MS;
    let cursor = startOfBusinessDay(from).getTime();
    while (cursor <= toMs) {
      const next = cursor + stepMs;
      const d = businessDateParts(new Date(cursor));
      buckets.push({
        label: `${pad2(d.month)}/${pad2(d.day)}`,
        startMs: cursor,
        endMs: Math.min(next - 1, toMs)
      });
      cursor = next;
    }
    return buckets;
  }

  const fp = businessDateParts(from);
  const tp = businessDateParts(to);
  const singleYear = fp.year === tp.year;
  let y = fp.year;
  let m = fp.month;
  let cursor = businessDayStart(y, m, 1).getTime();
  while (cursor <= toMs) {
    const nextMonth = m === 12 ? { year: y + 1, month: 1 } : { year: y, month: m + 1 };
    const next = businessDayStart(nextMonth.year, nextMonth.month, 1).getTime();
    buckets.push({
      label: singleYear ? `${m}月` : `${y}-${pad2(m)}`,
      startMs: cursor,
      endMs: Math.min(next - 1, toMs)
    });
    y = nextMonth.year;
    m = nextMonth.month;
    cursor = next;
  }
  return buckets;
}

export function summarizeDashboardTrend(
  buckets: readonly TrendBucketDef[],
  range: { from: Date; to: Date },
  contracts: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  invoices: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  payments: readonly { date: Date; amount: Prisma.Decimal.Value }[]
): DashboardTrendPoint[] {
  const contractDec = buckets.map(() => new Prisma.Decimal(0));
  const invoiceDec = buckets.map(() => new Prisma.Decimal(0));
  const paymentDec = buckets.map(() => new Prisma.Decimal(0));
  const fromMs = range.from.getTime();
  const toMs = range.to.getTime();

  const assign = (rows: readonly { date: Date; amount: Prisma.Decimal.Value }[], target: Prisma.Decimal[]) => {
    for (const row of rows) {
      const t = row.date.getTime();
      if (t < fromMs || t > toMs) continue;
      const index = buckets.findIndex((b) => t >= b.startMs && t <= b.endMs);
      if (index >= 0) target[index] = target[index]!.plus(row.amount);
    }
  };

  assign(contracts, contractDec);
  assign(invoices, invoiceDec);
  assign(payments, paymentDec);

  return buckets.map((b, i) => ({
    label: b.label,
    start: new Date(Math.max(b.startMs, fromMs)).toISOString(),
    end: new Date(Math.min(b.endMs, toMs)).toISOString(),
    contractAmount: roundMoney2(contractDec[i]!),
    invoiceAmount: roundMoney2(invoiceDec[i]!),
    paymentAmount: roundMoney2(paymentDec[i]!)
  }));
}
