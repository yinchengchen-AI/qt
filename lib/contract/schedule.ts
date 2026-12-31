import { businessDayDiff, businessDayStart, businessDateParts } from "@/lib/shared/business-date";

const DAY_MS = 86_400_000;

/**
 * 合同服务止期对应的「次日 0 点（东八区）」时刻。
 * 止期当天包含在合同服务期内，次日 00:00 起才算逾期/过期。
 */
export function contractEndExclusive(endDate: Date | string): Date {
  const p = businessDateParts(new Date(endDate));
  return new Date(businessDayStart(p.year, p.month, p.day).getTime() + DAY_MS);
}

export function isContractPastEnd(endDate: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!endDate) return false;
  return now.getTime() >= contractEndExclusive(endDate).getTime();
}

/** 距到期日业务日的天数（正数=剩余天数，0=今天到期，负数=已逾期天数）。 */
export function businessDaysUntilEnd(endDate: Date | string, now: Date = new Date()): number {
  return businessDayDiff(new Date(endDate), now);
}

/** 7 天内到期（含今天）判定：按东八区业务日，从 [今天, 今天+7天]。 */
export function isContractExpiringSoon(endDate: Date | string | null | undefined, now: Date = new Date(), windowDays = 7): boolean {
  if (!endDate) return false;
  const days = businessDaysUntilEnd(endDate, now);
  return days >= 0 && days <= windowDays;
}
