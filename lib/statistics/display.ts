import type { RangePreset } from "@/lib/shared/date-range";
import { businessDateParts, businessIsoDate } from "@/lib/shared/business-date";
import type { DashboardPeriodPreset, DashboardSummary } from "@/lib/types/dashboard";
import type { AgingBucketKey } from "@/lib/types/aging";

export const AGING_BUCKET_LABEL: Record<AgingBucketKey, string> = {
  "0-30": "逾期 0–30 天",
  "31-60": "逾期 31–60 天",
  "61-90": "逾期 61–90 天",
  "90+": "逾期 90+ 天"
};

export type StatsRangeSelection =
  | { kind: "preset"; preset: RangePreset }
  | { kind: "custom"; fromDay: string; toDay: string };

export type PeriodSelectionLike = { preset: RangePreset | "custom"; from: string; to: string };
const FULL_FORMATTER = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COMPACT_FORMATTER = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatExactMoney(value: number | null | undefined): string {
  const v = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const neg = v < 0;
  return `${neg ? "-" : ""}¥${FULL_FORMATTER.format(Math.abs(v))}`;
}

export function formatDashboardMoney(value: number | null | undefined): { text: string; unit: string; full: string } {
  const v = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const abs = Math.abs(v);
  const neg = v < 0;
  const scale = abs >= 100_000_000 ? 100_000_000 : abs >= 10_000 ? 10_000 : 1;
  const unit = scale === 100_000_000 ? "亿" : scale === 10_000 ? "万" : "";
  return {
    text: `${neg ? "-" : ""}¥${COMPACT_FORMATTER.format(abs / scale)}`,
    unit,
    full: formatExactMoney(v)
  };
}

export function formatPercentNumber(value: number, digits = 1): string {
  return `${(Number.isFinite(value) ? value : 0).toFixed(digits)}%`;
}

export function formatGrowthChip(growthRate: number | null, comparisonLabel: string): {
  text: string;
  direction: "up" | "down" | "flat";
} {
  if (growthRate === null || !Number.isFinite(growthRate)) {
    return { text: `${comparisonLabel} 无基数`, direction: "flat" };
  }
  if (growthRate > 0) return { text: `${comparisonLabel} +${growthRate.toFixed(2)}%`, direction: "up" };
  if (growthRate < 0) return { text: `${comparisonLabel} ${growthRate.toFixed(2)}%`, direction: "down" };
  return { text: `${comparisonLabel} 0.00%`, direction: "flat" };
}

export function formatPeriodShortLabel(period: Pick<DashboardSummary["period"], "preset" | "from" | "to">): string {
  const fromParts = businessDateParts(new Date(period.from));
  if (period.preset === "month") return `${fromParts.year}年${fromParts.month}月`;
  if (period.preset === "quarter") return `${fromParts.year}年Q${Math.floor((fromParts.month - 1) / 3) + 1}`;
  if (period.preset === "year") return `${fromParts.year}年`;
  return `${businessIsoDate(new Date(period.from))} ~ ${businessIsoDate(new Date(period.to))}`;
}

export function formatPeriodRangeText(period: Pick<PeriodSelectionLike, "from" | "to">): string {
  return `${businessIsoDate(new Date(period.from))} ~ ${businessIsoDate(new Date(period.to))}`;
}

export function formatSelectionPendingLabel(selection: StatsRangeSelection): string {
  if (selection.kind === "preset") {
    return selection.preset === "month" ? "本月" : selection.preset === "quarter" ? "本季" : "本年";
  }
  return `${selection.fromDay} ~ ${selection.toDay}`;
}

export function formatPeriodKindLabel(preset: DashboardPeriodPreset): string {
  if (preset === "month") return "月度";
  if (preset === "quarter") return "季度";
  if (preset === "year") return "年度";
  return "自定义区间";
}

export function isPeriodMismatch(displayedKey: string, requestedKey: string): boolean {
  return displayedKey !== requestedKey;
}

export function isPresetPeriod(preset: DashboardPeriodPreset): preset is RangePreset {
  return preset === "month" || preset === "quarter" || preset === "year";
}

export function sharePercent(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

export function buildSparklinePoints(values: readonly number[], width = 160, height = 28): string {
  if (values.length === 0) return "";
  if (values.length === 1) return `0,${(height / 2).toFixed(2)} ${width},${(height / 2).toFixed(2)}`;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = span > 0 ? height - 3 - ((v - min) / span) * (height - 6) : height / 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}
