import type { RangePreset } from "@/lib/shared/date-range";
import type { Prisma } from "@prisma/client";
import type { DashboardTrendGranularity, DashboardTrendPoint } from "@/lib/types/dashboard";
import {
  buildPeriodTrendBuckets,
  pickPeriodTrendGranularity,
  summarizePeriodTrend,
  type PeriodTrendBucketDef
} from "@/lib/statistics/period-trend";

export type TrendBucketDef = PeriodTrendBucketDef;

export function pickDashboardTrendGranularity(preset: RangePreset | "custom", from: Date, to: Date): DashboardTrendGranularity {
  return pickPeriodTrendGranularity(preset, from, to);
}

export function buildDashboardTrendBuckets(from: Date, to: Date, granularity: DashboardTrendGranularity): TrendBucketDef[] {
  return buildPeriodTrendBuckets(from, to, granularity);
}

export function summarizeDashboardTrend(
  buckets: readonly TrendBucketDef[],
  range: { from: Date; to: Date },
  contracts: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  invoices: readonly { date: Date; amount: Prisma.Decimal.Value }[],
  payments: readonly { date: Date; amount: Prisma.Decimal.Value }[]
): DashboardTrendPoint[] {
  return summarizePeriodTrend(buckets, range, contracts, invoices, payments);
}
