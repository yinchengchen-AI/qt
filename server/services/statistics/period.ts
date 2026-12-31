import type { RangePreset } from "@/lib/shared/date-range";
import {
  businessDateParts,
  businessDayEnd,
  businessDayStart,
  parseIsoDateOnly,
  startOfBusinessDay
} from "@/lib/shared/business-date";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { DashboardPeriodPreset, DashboardSummary } from "@/lib/types/dashboard";

const DAY_MS = 86_400_000;

export type StatsRangeInput = {
  range?: RangePreset;
  from?: string;
  to?: string;
};

export type ResolvedStatsPeriod = {
  from: Date;
  to: Date;
  period: DashboardSummary["period"];
};

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

function timeOfBusinessDayMs(date: Date): number {
  return date.getTime() - startOfBusinessDay(date).getTime();
}

/** 解析 YYYY-MM-DD（东八区自然日起止）或 ISO datetime；非法输入抛 400 ApiError（绝不落到 500）。 */
export function parseFlexibleBoundary(raw: string, isEnd: boolean): Date {
  const trimmed = raw.trim();
  // 外形是 YYYY-MM-DD 开头 (纯日期或带时间/时区) 但日期本身不存在 (如 2026-02-30):
  // 直接 400, 禁止落到 new Date() 被静默进位成 3 月 2 日 (列表/导出筛选"非法日期 400"约定)
  const datePrefix = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (datePrefix && !parseIsoDateOnly(`${datePrefix[1]}-${datePrefix[2]}-${datePrefix[3]}`)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `无效的日期参数: ${raw}`, 400);
  }
  const ymd = parseIsoDateOnly(trimmed);
  if (ymd) return isEnd ? businessDayEnd(ymd.year, ymd.month, ymd.day) : businessDayStart(ymd.year, ymd.month, ymd.day);
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `无效的日期参数: ${raw}`, 400);
  }
  return d;
}

export function resolveStatsPeriod(input: StatsRangeInput = {}, now: Date = new Date()): ResolvedStatsPeriod {
  if (input.range !== undefined && input.range !== "month" && input.range !== "quarter" && input.range !== "year") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "无效的统计区间预设", 400);
  }
  const preset = input.range;
  const p = businessDateParts(now);
  if (preset) {
    const from = preset === "month"
      ? businessDayStart(p.year, p.month, 1)
      : preset === "year"
        ? businessDayStart(p.year, 1, 1)
        : businessDayStart(p.year, Math.floor((p.month - 1) / 3) * 3 + 1, 1);
    const to = new Date(now.getTime());
    const { previousFrom, previousTo, comparisonLabel } = previousCalendarRange(to, from, preset, p);
    return buildResult(from, to, previousFrom, previousTo, comparisonLabel, preset, `preset:${preset}`);
  }
  if (input.from !== undefined || input.to !== undefined) {
    const from = input.from !== undefined ? parseFlexibleBoundary(input.from, false) : startOfBusinessDay(now);
    const to = input.to !== undefined ? parseFlexibleBoundary(input.to, true) : new Date(now.getTime());
    if (from.getTime() > to.getTime()) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "from 不能晚于 to", 400);
    }
    const durationMs = Math.max(1, to.getTime() - from.getTime());
    const previousFrom = new Date(from.getTime() - durationMs);
    const previousTo = new Date(from.getTime() - 1);
    const key = `custom:${from.toISOString()}:${to.toISOString()}`;
    return buildResult(from, to, previousFrom, previousTo, "较上一等长区间", "custom", key);
  }
  return resolveStatsPeriod({ range: "month" }, now);
}

function previousCalendarRange(to: Date, from: Date, preset: RangePreset, p: { year: number; month: number; day: number }): {
  previousFrom: Date;
  previousTo: Date;
  comparisonLabel: string;
} {
  const elapsedDays = Math.max(0, Math.floor((startOfBusinessDay(to).getTime() - startOfBusinessDay(from).getTime()) / DAY_MS));
  const timeMs = timeOfBusinessDayMs(to);
  if (preset === "month") {
    const prev = shiftYearMonth(p.year, p.month, -1);
    const count = daysInMonth(prev.year, prev.month);
    const previousFrom = businessDayStart(prev.year, prev.month, 1);
    const offsetDays = Math.min(elapsedDays, count - 1);
    const candidate = new Date(previousFrom.getTime() + offsetDays * DAY_MS + timeMs);
    const end = businessDayEnd(prev.year, prev.month, count);
    return { previousFrom, previousTo: new Date(Math.min(candidate.getTime(), end.getTime())), comparisonLabel: "较上月同期" };
  }
  if (preset === "quarter") {
    const prevStart = shiftYearMonth(p.year, Math.floor((p.month - 1) / 3) * 3 + 1, -3);
    const secondMonth = shiftYearMonth(prevStart.year, prevStart.month, 1);
    const prevEndMonth = shiftYearMonth(prevStart.year, prevStart.month, 2);
    const lastDay = daysInMonth(prevEndMonth.year, prevEndMonth.month);
    const totalDays = daysInMonth(prevStart.year, prevStart.month)
      + daysInMonth(secondMonth.year, secondMonth.month)
      + lastDay;
    const previousFrom = businessDayStart(prevStart.year, prevStart.month, 1);
    const offsetDays = Math.min(elapsedDays, totalDays - 1);
    const candidate = new Date(previousFrom.getTime() + offsetDays * DAY_MS + timeMs);
    const end = businessDayEnd(prevEndMonth.year, prevEndMonth.month, lastDay);
    return { previousFrom, previousTo: new Date(Math.min(candidate.getTime(), end.getTime())), comparisonLabel: "较上季同期" };
  }
  const prevYear = p.year - 1;
  const totalDays = daysInMonth(prevYear, 2) === 29 ? 366 : 365;
  const previousFrom = businessDayStart(prevYear, 1, 1);
  const offsetDays = Math.min(elapsedDays, totalDays - 1);
  const candidate = new Date(previousFrom.getTime() + offsetDays * DAY_MS + timeMs);
  const end = businessDayEnd(prevYear, 12, 31);
  return { previousFrom, previousTo: new Date(Math.min(candidate.getTime(), end.getTime())), comparisonLabel: "较去年同期" };
}

function buildResult(
  from: Date,
  to: Date,
  previousFrom: Date,
  previousTo: Date,
  comparisonLabel: string,
  preset: DashboardPeriodPreset,
  key: string
): ResolvedStatsPeriod {
  return {
    from,
    to,
    period: {
      key,
      preset,
      from: from.toISOString(),
      to: to.toISOString(),
      previousFrom: previousFrom.toISOString(),
      previousTo: previousTo.toISOString(),
      comparisonLabel
    }
  };
}
