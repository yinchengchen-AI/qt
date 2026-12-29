// 业务日历固定使用东八区 (Asia/Shanghai 无夏令时), 不依赖部署机系统时区。
const OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function businessDateParts(date: Date): { year: number; month: number; day: number } {
  const d = new Date(date.getTime() + OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function businessIsoDate(date: Date): string {
  const { year, month, day } = businessDateParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function businessDayStart(year: number, month: number, day: number): Date {
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return new Date(`${iso}T00:00:00.000+08:00`);
}

export function businessDayEnd(year: number, month: number, day: number): Date {
  return new Date(businessDayStart(year, month, day).getTime() + DAY_MS - 1);
}

export function startOfBusinessDay(date: Date): Date {
  const p = businessDateParts(date);
  return businessDayStart(p.year, p.month, p.day);
}

/** 严格校验 YYYY-MM-DD 真实日历日 (拒绝 2026-02-30)。 */
export function parseIsoDateOnly(value: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** 在 YYYY-MM-DD 上加 N 个日历月 (月末自动收敛到目标月最后一天)。 */
export function addBusinessMonthsIso(iso: string, months: number): string | null {
  const p = parseIsoDateOnly(iso);
  if (!p || !Number.isInteger(months) || months <= 0 || months > 1200) return null;
  const targetFirst = new Date(Date.UTC(p.year, p.month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(p.day, lastDay);
  const y = targetFirst.getUTCFullYear();
  const m = targetFirst.getUTCMonth() + 1;
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
