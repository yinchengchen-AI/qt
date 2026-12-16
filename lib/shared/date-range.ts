// 前后端统一的日期范围处理。避免 dayjs.toISOString() 带本地时区偏移
// 导致服务端按 UTC 解析后出现边界日期偏移一天的问题。
import type { Dayjs } from "dayjs";

export type DateRange = { from?: Date; to?: Date };

function isValidDate(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

/**
 * 把查询字符串里的 from/to 解析成 Date，并校验有效性。
 * 调用方应已经用 Zod 等校验过字段存在性，这里只保证能转成合法 Date。
 */
export function parseDateRangeQuery(params: { from?: string; to?: string }): DateRange {
  const from = params.from ? new Date(params.from) : undefined;
  const to = params.to ? new Date(params.to) : undefined;
  if (from !== undefined && !isValidDate(from)) {
    throw new Error(`无效的日期 from: ${params.from}`);
  }
  if (to !== undefined && !isValidDate(to)) {
    throw new Error(`无效的日期 to: ${params.to}`);
  }
  return { from, to };
}

/**
 * 把 DatePicker 选中的 [Dayjs, Dayjs] 转成传给后端的 query string。
 * 统一取开始日 00:00:00 UTC、结束日 23:59:59.999 UTC，保证语义与界面一致。
 */
export function toDateRangeQuery(range: [Dayjs, Dayjs] | null | undefined): { from?: string; to?: string } {
  if (!range || !range[0] || !range[1]) return {};
  const from = range[0].startOf("day").toISOString();
  const to = range[1].endOf("day").toISOString();
  return { from, to };
}

/**
 * 默认统计区间:本月 1 号 00:00 (本地) ~ 当前时刻。
 * 未传预设或自定义区间时,各统计模块统一使用本月,避免口径漂移。
 */
export function defaultMonthRange(): DateRange {
  const now = new Date();
  return {
    from: new Date(now.getFullYear(), now.getMonth(), 1),
    to: now
  };
}

/**
 * 导出文件名用时间戳: YYYY-MM-DD_HHMM (精确到分, 避免同日多次导出覆盖)
 * 用本地时区, 不是 UTC, 跟用户在文件管理器看到的"今天"一致
 */
export function exportFileTimestamp(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}`
  );
}

/**
 * 把查询参数解析成最终使用的 DateRange：调用方传了 from/to 就用,否则用默认本月。
 * 各统计页路由(业绩排行 / 总览 / 账龄)统一用这个,避免手写 parse + fallback 漂移。
 */
export function resolveDateRangeQuery(params: { from?: string; to?: string }): DateRange {
  const parsed = parseDateRangeQuery(params);
  const fallback = defaultMonthRange();
  return {
    from: parsed.from ?? fallback.from,
    to: parsed.to ?? fallback.to
  };
}

/** 统计区间预设(与 dashboard 的月/季/年 Segmented 一致) */
export type RangePreset = "month" | "quarter" | "year";

/** 预设区间起始(本地时区零点);to 返回当前时刻 */
export function presetRange(preset: RangePreset, now: Date = new Date()): DateRange {
  const from = (() => {
    if (preset === "month") return new Date(now.getFullYear(), now.getMonth(), 1);
    if (preset === "year") return new Date(now.getFullYear(), 0, 1);
    const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
    return new Date(now.getFullYear(), qStartMonth, 1);
  })();
  return { from, to: now };
}

export function resolveAnnualRange(year: number, now: Date = new Date()): {
  range: DateRange;
  previousRange: DateRange;
  isCurrentYear: boolean;
} {
  const isCurrentYear = year === now.getFullYear();
  const range = isCurrentYear
    ? { from: new Date(year, 0, 1), to: new Date(now) }
    : { from: new Date(year, 0, 1), to: new Date(year, 11, 31, 23, 59, 59, 999) };
  const previousRange = isCurrentYear
    ? {
        from: new Date(year - 1, 0, 1),
        to: new Date(
          year - 1,
          now.getMonth(),
          Math.min(now.getDate(), new Date(year - 1, now.getMonth() + 1, 0).getDate()),
          now.getHours(),
          now.getMinutes(),
          now.getSeconds(),
          now.getMilliseconds()
        )
      }
    : {
        from: new Date(year - 1, 0, 1),
        to: new Date(year - 1, 11, 31, 23, 59, 59, 999)
      };
  return { range, previousRange, isCurrentYear };
}

/**
 * 统一的统计区间解析:预设 > 自定义 from/to > 默认本月。
 * 全统计模块(总览 / 业绩排行 / 账龄)统一用它,消除
 * "全期 / 本月 / 预设"三套兜底语义漂移。
 */
export function resolveStatsRange(params: { preset?: RangePreset; from?: string; to?: string }, now: Date = new Date()): DateRange {
  if (params.preset === "month" || params.preset === "quarter" || params.preset === "year") {
    return presetRange(params.preset, now);
  }
  const parsed = parseDateRangeQuery(params);
  if (parsed.from || parsed.to) {
    // 用户只给一端时,另一端用默认本月补全,避免"从某日起至今/至今前"歧义
    const fallback = defaultMonthRange();
    return { from: parsed.from ?? fallback.from, to: parsed.to ?? fallback.to };
  }
  return defaultMonthRange();
}
