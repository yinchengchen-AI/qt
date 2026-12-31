import type { Prisma } from "@prisma/client";
import type { RangePreset } from "@/lib/shared/date-range";
import { businessDateParts, businessDayStart, startOfBusinessDay } from "@/lib/shared/business-date";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export type PeriodTrendGranularity = "day" | "week" | "month";
export type PeriodTrendPoint = {
  label: string;
  start: string;
  end: string;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};
export type PeriodTrendBucketDef = { label: string; startMs: number; endMs: number };

export function pickPeriodTrendGranularity(
  preset: RangePreset | "custom",
  from: Date,
  to: Date
): PeriodTrendGranularity {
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

export function buildPeriodTrendBuckets(
  from: Date,
  to: Date,
  granularity: PeriodTrendGranularity
): PeriodTrendBucketDef[] {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  if (fromMs > toMs) throw new Error("trend from must not be after to");
  const buckets: PeriodTrendBucketDef[] = [];
  if (granularity === "day" || granularity === "week") {
    const stepMs = granularity === "day" ? DAY_MS : WEEK_MS;
    let cursor = startOfBusinessDay(from).getTime();
    while (cursor <= toMs) {
      const next = cursor + stepMs;
      const d = businessDateParts(new Date(cursor));
      buckets.push({ label: `${pad2(d.month)}/${pad2(d.day)}`, startMs: cursor, endMs: Math.min(next - 1, toMs) });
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

export function summarizePeriodTrend(
  buckets: readonly PeriodTrendBucketDef[],
  range: { from: Date; to: Date },
  contracts: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  invoices: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  payments: readonly { date: Date; amount: Prisma.Decimal.Value }[]
): PeriodTrendPoint[] {
  const contractCents = buckets.map(() => 0);
  const invoiceCents = buckets.map(() => 0);
  const paymentCents = buckets.map(() => 0);
  const fromMs = range.from.getTime();
  const toMs = range.to.getTime();
  const assign = (rows: readonly { date: Date; amount: Prisma.Decimal.Value }[], target: number[]) => {
    for (const row of rows) {
      const t = row.date.getTime();
      if (t < fromMs || t > toMs) continue;
      const index = buckets.findIndex((b) => t >= b.startMs && t <= b.endMs);
      if (index >= 0) target[index] = target[index]! + Math.round(Number(row.amount) * 100);
    }
  };
  assign(contracts, contractCents);
  assign(invoices, invoiceCents);
  assign(payments, paymentCents);
  return buckets.map((b, i) => ({
    label: b.label,
    start: new Date(Math.max(b.startMs, fromMs)).toISOString(),
    end: new Date(Math.min(b.endMs, toMs)).toISOString(),
    contractAmount: contractCents[i]! / 100,
    invoiceAmount: invoiceCents[i]! / 100,
    paymentAmount: paymentCents[i]! / 100
  }));
}
