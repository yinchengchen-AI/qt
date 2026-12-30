import { businessDateParts, businessDayStart } from './business-date';

export type OverviewPreset = 'today' | '7d' | '30d' | 'month' | '6m' | '1y';

export function resolvePresetRange(preset: string, now = new Date()): { from: Date; to: Date } {
  const p = businessDateParts(now);
  if (preset === 'today') return { from: businessDayStart(p.year, p.month, p.day), to: now };
  if (preset === 'month') return { from: businessDayStart(p.year, p.month, 1), to: now };
  const daysBack = preset === '7d' ? 6 : preset === '30d' ? 29 : preset === '6m' ? 182 : 364;
  const base = new Date(now.getTime() - daysBack * 86_400_000);
  const bp = businessDateParts(base);
  return { from: businessDayStart(bp.year, bp.month, bp.day), to: now };
}
