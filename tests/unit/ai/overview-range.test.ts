import { describe, expect, it } from 'vitest';
import { resolvePresetRange } from '@/lib/shared/ai-overview-range';

describe('AI 看板时间预设', () => {
  it('本月从东八区当月 1 号 0 点开始', () => {
    const now = new Date('2026-12-29T12:00:00+08:00');
    const r = resolvePresetRange('month', now);
    expect(r.from.toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(r.to.getTime()).toBe(now.getTime());
  });

  it('近7天起点在东八区某天的 0 点且距现在不超过 7 天', () => {
    const now = new Date('2026-12-29T12:00:00+08:00');
    const r = resolvePresetRange('7d', now);
    const diff = now.getTime() - r.from.getTime();
    expect(diff).toBeGreaterThan(5 * 86_400_000);
    expect(diff).toBeLessThanOrEqual(7 * 86_400_000);
  });

  it('今天和近30天返回非空且起点不晚于终点的区间', () => {
    const now = new Date('2026-12-29T12:00:00+08:00');
    const today = resolvePresetRange('today', now);
    const last30d = resolvePresetRange('30d', now);

    expect(today.from).toBeInstanceOf(Date);
    expect(today.to).toBeInstanceOf(Date);
    expect(today.from.getTime()).toBeLessThanOrEqual(today.to.getTime());
    expect(today.from.toISOString()).toBe('2026-12-28T16:00:00.000Z');
    expect(last30d.from).toBeInstanceOf(Date);
    expect(last30d.to).toBeInstanceOf(Date);
    expect(last30d.from.getTime()).toBeLessThanOrEqual(last30d.to.getTime());
    expect(last30d.from.toISOString()).toBe('2026-11-29T16:00:00.000Z');
  });
});
