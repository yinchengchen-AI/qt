import { describe, it, expect } from 'vitest';
import { formatDurationMs, formatUptime } from '@/lib/shared/format-duration';

describe('耗时与运行时长格式化', () => {
  it('formatDurationMs', () => {
    expect(formatDurationMs(null)).toBe('—');
    expect(formatDurationMs(450)).toBe('450ms');
    expect(formatDurationMs(1250)).toBe('1.3s');
    expect(formatDurationMs(65_000)).toBe('1m 5s');
  });
  it('formatUptime', () => {
    expect(formatUptime(3600)).toBe('1 小时 0 分');
    expect(formatUptime(90061)).toBe('1 天 1 小时');
  });
});
