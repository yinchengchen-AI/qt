import { businessDateParts, businessDayEnd, businessDayStart, businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";
import type { DashboardSummary, DashboardTopCustomer, DashboardTrendPoint } from "@/lib/types/dashboard";
import { buildDrilldownUrl as buildSharedDrilldownUrl } from "@/lib/statistics/drilldown";
import type { StatsRangeSelection } from "@/lib/statistics/display";

export {
  AGING_BUCKET_LABEL,
  buildSparklinePoints,
  formatDashboardMoney,
  formatExactMoney,
  formatGrowthChip,
  formatPercentNumber,
  formatPeriodKindLabel,
  formatPeriodRangeText,
  formatPeriodShortLabel,
  formatSelectionPendingLabel,
  isPeriodMismatch,
  isPresetPeriod,
  sharePercent
} from "@/lib/statistics/display";
export {
  DRILLDOWN_DATE_LABEL,
  DRILLDOWN_TITLE_LABEL,
  canOpenDrilldown,
  canReadResource
} from "@/lib/statistics/drilldown";
export type { DrilldownTarget } from "@/lib/statistics/drilldown";
export type { StatsUserContext as DashboardUserContext } from "@/lib/statistics/drilldown";
export type DashboardRangeSelection = StatsRangeSelection;

export const TREND_SERIES = ["新签合同", "已开票", "已回款"] as const;

export function buildSummaryRequest(selection: StatsRangeSelection): { key: string; url: string } {
  if (selection.kind === "preset") {
    return { key: `preset:${selection.preset}`, url: `/api/dashboard/summary?range=${selection.preset}` };
  }
  const a = parseIsoDateOnly(selection.fromDay);
  const b = parseIsoDateOnly(selection.toDay);
  if (!a || !b || selection.fromDay > selection.toDay) return buildSummaryRequest({ kind: "preset", preset: "month" });
  const fromIso = businessDayStart(a.year, a.month, a.day).toISOString();
  const toIso = businessDayEnd(b.year, b.month, b.day).toISOString();
  const qs = new URLSearchParams({ from: fromIso, to: toIso });
  return { key: `custom:${fromIso}:${toIso}`, url: `/api/dashboard/summary?${qs.toString()}` };
}

export function buildDrilldownUrl(
  target: Parameters<typeof buildSharedDrilldownUrl>[0],
  period: DashboardSummary["period"],
  page: number,
  pageSize: number
): string {
  return buildSharedDrilldownUrl(target, period, page, pageSize, "/api/dashboard/drilldown");
}

export function defaultCustomDays(now: Date = new Date()): { fromDay: string; toDay: string } {
  const p = businessDateParts(now);
  return {
    fromDay: businessIsoDate(businessDayStart(p.year, p.month, 1)),
    toDay: businessIsoDate(now)
  };
}

export function buildTrendLineData(trend: readonly DashboardTrendPoint[]): {
  label: string;
  type: (typeof TREND_SERIES)[number];
  value: number;
}[] {
  return trend.flatMap((p) => [
    { label: p.label, type: "新签合同" as const, value: p.contractAmount },
    { label: p.label, type: "已开票" as const, value: p.invoiceAmount },
    { label: p.label, type: "已回款" as const, value: p.paymentAmount }
  ]);
}

export function buildTopCustomerBarRows(rows: readonly DashboardTopCustomer[], metric: "contract" | "payment") {
  const valueOf = (r: DashboardTopCustomer) => (metric === "contract" ? r.contractAmount : r.paymentAmount);
  const max = rows.reduce((m, r) => Math.max(m, valueOf(r)), 0);
  return rows.map((r, index) => ({
    row: r,
    rank: index + 1,
    value: valueOf(r),
    widthPercent: max > 0 ? Math.max(2, (valueOf(r) / max) * 100) : 0
  }));
}
