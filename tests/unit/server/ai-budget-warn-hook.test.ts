import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(async () => ({ id: 'usage-log-1' })),
  recordBudgetWarningIfCrossed: vi.fn(async () => {}),
}));

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn(() => undefined),
}));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    aiUsageLog: { create: mocks.create },
  },
}));
vi.mock('@/server/services/ai/budget', () => ({
  computeMonthStart: vi.fn(() => new Date('2026-11-30T16:00:00.000Z')),
  recordBudgetWarningIfCrossed: mocks.recordBudgetWarningIfCrossed,
}));

import { logAiUsage } from '@/server/services/ai/client';

function entry(overrides?: { status?: 'SUCCESS' | 'FAILURE'; cacheHit?: boolean }) {
  return {
    feature: 'CONTRACT_PREFILL',
    userId: 'u1',
    model: 'deepseek-flash',
    requestedModel: 'deepseek-flash',
    cacheHit: overrides?.cacheHit ?? false,
    promptTokens: 10,
    completionTokens: 5,
    costEstimate: overrides?.status === 'FAILURE' ? null : 0.001,
    latencyMs: 12,
    status: overrides?.status ?? 'SUCCESS',
    ...(overrides?.status === 'FAILURE' ? { errorMessage: 'upstream failed' } : {}),
  } as const;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ id: 'usage-log-1' });
  mocks.recordBudgetWarningIfCrossed.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logAiUsage 预算预警挂钩触发条件与兜底', () => {
  it('SUCCESS 且非缓存命中时触发 1 次 recordBudgetWarningIfCrossed', async () => {
    const id = await logAiUsage(entry({ status: 'SUCCESS', cacheHit: false }));
    await vi.waitFor(() => expect(mocks.recordBudgetWarningIfCrossed).toHaveBeenCalledTimes(1));
    expect(id).toBe('usage-log-1');
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('SUCCESS 缓存命中或 FAILURE 时不触发预警检查', async () => {
    await expect(logAiUsage(entry({ status: 'SUCCESS', cacheHit: true }))).resolves.toBe('usage-log-1');
    await expect(logAiUsage(entry({ status: 'FAILURE', cacheHit: false }))).resolves.toBe('usage-log-1');
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.recordBudgetWarningIfCrossed).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it('预警检查 reject 时只 warn 一次且不产生 unhandled rejection、不影响日志返回值', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mocks.recordBudgetWarningIfCrossed.mockRejectedValueOnce(new Error('boom'));
      const id = await logAiUsage(entry({ status: 'SUCCESS', cacheHit: false }));
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1));
      expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('[ai-budget]');
      expect(id).toBe('usage-log-1');
      expect(mocks.create).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
