import { businessDateParts, businessDayEnd, businessDayStart, businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";
import type { RangePreset } from "@/lib/shared/date-range";
import type { DashboardSummary } from "@/lib/types/dashboard";
import type { CustomerProfileSlice, RegionBreakdownItem } from "@/lib/types/statistics-overview";

export {
  AGING_BUCKET_LABEL,
  buildSparklinePoints,
  formatDashboardMoney,
  formatExactMoney,
  formatGrowthChip,
  formatPercentNumber,
  formatPeriodRangeText,
  formatPeriodShortLabel,
  formatSelectionPendingLabel,
  isPeriodMismatch,
  isPresetPeriod,
  sharePercent
} from "@/lib/statistics/display";
export {
  canExportStatistics,
  canOpenDrilldown,
  canReadResource
} from "@/lib/statistics/drilldown";
export type { DrilldownTarget } from "@/lib/statistics/drilldown";
export type { StatsUserContext as OverviewUserContext } from "@/lib/statistics/drilldown";
export type { StatsRangeSelection as OverviewRangeSelection } from "@/lib/statistics/display";

export const OVERVIEW_TREND_SERIES = ["新签合同", "已开票", "已回款"] as const;

export type BreakdownMetric = "contract" | "invoice" | "payment";
export const METRIC_FIELD: Record<BreakdownMetric, "contractAmount" | "invoiceAmount" | "paymentAmount"> = {
  contract: "contractAmount",
  invoice: "invoiceAmount",
  payment: "paymentAmount"
};
export const METRIC_LABEL: Record<BreakdownMetric, string> = {
  contract: "新签合同额",
  invoice: "已开票净额",
  payment: "已回款额"
};
export const METRIC_DRILLDOWN_TYPE: Record<BreakdownMetric, "contract-sign" | "invoice-issued" | "payment-received"> = {
  contract: "contract-sign",
  invoice: "invoice-issued",
  payment: "payment-received"
};

export function buildOverviewSummaryRequest(selection: import("@/lib/statistics/display").StatsRangeSelection): { key: string; url: string } {
  if (selection.kind === "preset") {
    return { key: `preset:${selection.preset}`, url: `/api/statistics/overview?preset=${selection.preset}` };
  }
  const a = parseIsoDateOnly(selection.fromDay);
  const b = parseIsoDateOnly(selection.toDay);
  if (!a || !b || selection.fromDay > selection.toDay) return buildOverviewSummaryRequest({ kind: "preset", preset: "month" });
  const fromIso = businessDayStart(a.year, a.month, a.day).toISOString();
  const toIso = businessDayEnd(b.year, b.month, b.day).toISOString();
  const qs = new URLSearchParams({ from: fromIso, to: toIso });
  return { key: `custom:${fromIso}:${toIso}`, url: `/api/statistics/overview?${qs.toString()}` };
}

/** 导出 URL 始终按屏幕当前展示的数据 period 构造，保证导出 Excel 合计 = 屏幕卡片数字。 */
export function buildOverviewExportUrl(period: DashboardSummary["period"]): string {
  if (period.preset !== "custom") return `/api/statistics/export?type=overview&preset=${period.preset}`;
  const qs = new URLSearchParams({ type: "overview", from: period.from, to: period.to });
  return `/api/statistics/export?${qs.toString()}`;
}

export function defaultOverviewCustomDays(now: Date = new Date()): { fromDay: string; toDay: string } {
  const p = businessDateParts(now);
  return { fromDay: businessIsoDate(businessDayStart(p.year, p.month, 1)), toDay: businessIsoDate(now) };
}

export function buildOverviewTrendData(trend: DashboardSummary["trend"]): {
  label: string;
  type: (typeof OVERVIEW_TREND_SERIES)[number];
  value: number;
}[] {
  return trend.flatMap((p) => [
    { label: p.label, type: "新签合同" as const, value: p.contractAmount },
    { label: p.label, type: "已开票" as const, value: p.invoiceAmount },
    { label: p.label, type: "已回款" as const, value: p.paymentAmount }
  ]);
}

export type RegionBarRow = {
  key: string;
  label: string;
  value: number;
  widthPercent: number;
  isOther: boolean;
  region: RegionBreakdownItem | null;
};

/** 从完整区域数组取 Top N，剩余合并为「其余」；各 metric 行值之和严格等于全部区域之和。 */
export function buildRegionBarModel(
  regions: readonly RegionBreakdownItem[],
  metric: BreakdownMetric,
  topN = 8
): { rows: RegionBarRow[]; total: number } {
  const field = METRIC_FIELD[metric];
  const totalCents = regions.reduce((s, r) => s + Math.round(r[field] * 100), 0);
  const total = totalCents / 100;
  const pool = regions
    .filter((r) => r[field] !== 0)
    .sort((a, b) => b[field] - a[field] || a.label.localeCompare(b.label, "zh-CN"));
  const top = pool.slice(0, Math.max(1, topN));
  const rest = pool.slice(Math.max(1, topN));
  const toRow = (r: RegionBreakdownItem, isOther: boolean): Omit<RegionBarRow, "widthPercent"> => {
    const valueCents = isOther
      ? rest.reduce((s, x) => s + Math.round(x[field] * 100), 0)
      : Math.round(r[field] * 100);
    const value = valueCents / 100;
    return {
      key: isOther ? "__other__" : r.key,
      label: isOther ? `其余 ${rest.length} 个区域合计` : r.label,
      value,
      isOther,
      region: isOther ? null : r
    };
  };
  const rows = top.map((r) => toRow(r, false));
  if (rest.length > 0) rows.push(toRow(rest[0]!, true));
  const maxShown = rows.reduce((m, r) => Math.max(m, r.value > 0 ? r.value : 0), 0);
  return {
    total,
    rows: rows.map((r) => ({
      ...r,
      widthPercent: r.value > 0 && maxShown > 0 ? Math.min(100, Math.max(2, (r.value / maxShown) * 100)) : 0
    }))
  };
}

export type CustomerBarRow = {
  key: string;
  label: string;
  code: string;
  regionLabel: string;
  contractCount: number;
  value: number;
  widthPercent: number;
  isOther: boolean;
  customerId: string | null;
};

export function buildCustomerBarModel(
  items: readonly import("@/lib/types/statistics-overview").CustomerRankItem[],
  metric: BreakdownMetric
): { rows: CustomerBarRow[]; total: number } {
  const field = METRIC_FIELD[metric];
  const total = items.reduce((s, r) => s + Math.round(r[field] * 100), 0) / 100;
  const maxShown = items.reduce((m, i) => Math.max(m, i[field] > 0 ? i[field] : 0), 0);
  const rows = items.map((i, idx) => {
    const value = i[field];
    return {
      key: i.isOther ? "__other__" : (i.customerId ?? `idx-${idx}`),
      label: i.name,
      code: i.code,
      regionLabel: i.regionLabel,
      contractCount: i.contractCount,
      value,
      widthPercent: value > 0 && maxShown > 0 ? Math.min(100, Math.max(2, (value / maxShown) * 100)) : 0,
      isOther: i.isOther,
      customerId: i.customerId
    };
  });
  return { rows, total };
}

export function buildProfileSlicesModel(slices: readonly CustomerProfileSlice[], total: number): (CustomerProfileSlice & { ratio: number })[] {
  return slices.map((s) => ({ ...s, ratio: total > 0 ? (s.count / total) * 100 : 0 }));
}

export function isPresetOverviewPreset(preset: RangePreset | "custom"): preset is RangePreset {
  return preset === "month" || preset === "quarter" || preset === "year";
}
