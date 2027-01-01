import { businessDateParts, businessDayEnd, businessDayStart } from "@/lib/shared/business-date";

export const ANNUAL_REVIEW_COMPANY_NAME = "杭州企泰安全科技";
export const ANNUAL_REVIEW_MIN_YEAR = 2000;

export type AnnualReviewWindow = {
  campaignYear: number;
  reviewYear: number;
  inWindow: boolean;
  windowStart: Date;
  windowEnd: Date;
};

/** 每年东八区 1 月 1 日 00:00:00.000 至 1 月 31 日 23:59:59.999 回顾上一自然年。 */
export function getAnnualReviewWindow(now: Date = new Date()): AnnualReviewWindow {
  const parts = businessDateParts(now);
  const windowStart = businessDayStart(parts.year, 1, 1);
  const windowEnd = businessDayEnd(parts.year, 1, 31);
  const time = now.getTime();
  return {
    campaignYear: parts.year,
    reviewYear: parts.year - 1,
    inWindow: time >= windowStart.getTime() && time <= windowEnd.getTime(),
    windowStart,
    windowEnd
  };
}

export function getAnnualReviewRange(year: number): {
  from: Date;
  to: Date;
  previousFrom: Date;
  previousTo: Date;
} {
  return {
    from: businessDayStart(year, 1, 1),
    to: businessDayEnd(year, 12, 31),
    previousFrom: businessDayStart(year - 1, 1, 1),
    previousTo: businessDayEnd(year - 1, 12, 31)
  };
}

export function maxAnnualReviewYear(now: Date = new Date()): number {
  return businessDateParts(now).year - 1;
}

export function isAnnualReviewYearAllowed(year: number, now: Date = new Date()): boolean {
  return (
    Number.isInteger(year) &&
    year >= ANNUAL_REVIEW_MIN_YEAR &&
    year <= maxAnnualReviewYear(now)
  );
}

/** 年度总结页按钮目标年：选中未结束当年时回落到刚结束的上一年。 */
export function getSummaryReviewTargetYear(selectedYear: number, now: Date = new Date()): number {
  return Math.max(ANNUAL_REVIEW_MIN_YEAR, Math.min(selectedYear, maxAnnualReviewYear(now)));
}

export function shouldPromptForSession(input: {
  now: Date;
  canView: boolean;
  sessionVersion: number;
  lastPromptedSessionVersion: number | null;
  completedAt: Date | null;
  optOut: boolean;
}): boolean {
  if (!input.canView || !getAnnualReviewWindow(input.now).inWindow) return false;
  if (input.completedAt !== null || input.optOut) return false;
  return input.lastPromptedSessionVersion !== input.sessionVersion;
}
