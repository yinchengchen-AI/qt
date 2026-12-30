import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const cfg = vi.hoisted(() => ({ map: new Map<string, unknown>() }));
type AuditCallInput = { action: string; entity: string; entityId: string; after: { threshold: number; percent: number; [key: string]: unknown } };
const trace = vi.hoisted(() => ({ events: [] as string[] }));
const mocks = vi.hoisted(() => {
  const txExecuteRaw = vi.fn(async (..._args: unknown[]) => 1);
  const txOpLogFindFirst = vi.fn(async (): Promise<{ id: string } | null> => null);
  const txOpLogUpdate = vi.fn(async (_args: unknown) => ({}));
  const tx = {
    $executeRaw: txExecuteRaw,
    operationLog: {
      findFirst: txOpLogFindFirst,
      update: txOpLogUpdate,
      create: vi.fn(async () => ({ id: 'warn-tx-create' })),
    },
  };
  return {
    aggregate: vi.fn(async (): Promise<{ _sum: { costEstimate: unknown } }> => ({ _sum: { costEstimate: 95 } })),
    count: vi.fn(async () => 2),
    create: vi.fn(async (_args: { data: { status: string; errorMessage: string; costEstimate: unknown; userId: string } }) => ({ id: 'u-log-1' })),
    opLogFindFirst: vi.fn(async (): Promise<{ id: string } | null> => null),
    audit: vi.fn(async (_tx: unknown, input: AuditCallInput): Promise<{ id: string; diff: { before: null; after: Record<string, unknown> } }> => ({ id: 'warn-1', diff: { before: null, after: input.after } })),
    txExecuteRaw,
    txOpLogFindFirst,
    txOpLogUpdate,
    tx,
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(tx)),
  };
});

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((k: string) => cfg.map.get(k)),
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    aiUsageLog: { aggregate: mocks.aggregate, count: mocks.count, create: mocks.create },
    operationLog: { findFirst: mocks.opLogFindFirst, update: mocks.txOpLogUpdate },
    $transaction: mocks.transaction,
  },
}));

import {
  assertWithinBudget,
  computeMonthStart,
  getMonthlyBudgetStatus,
  recordBudgetWarningIfCrossed,
} from '@/server/services/ai/budget';

describe('AI 预算引擎', () => {
  beforeEach(() => {
    mocks.aggregate.mockReset();
    mocks.count.mockReset();
    mocks.create.mockReset();
    mocks.opLogFindFirst.mockReset();
    mocks.audit.mockReset();
    mocks.txExecuteRaw.mockReset();
    mocks.txOpLogFindFirst.mockReset();
    mocks.txOpLogUpdate.mockReset();
    mocks.transaction.mockReset();
    trace.events.length = 0;
    cfg.map.clear();
    cfg.map.set('ai.monthlyBudgetUsd', '100');
    cfg.map.set('ai.budgetMode', 'WARN');
    cfg.map.set('ai.budgetWarnPercent', 80);
    mocks.aggregate.mockResolvedValue({ _sum: { costEstimate: 95 } });
    mocks.count.mockResolvedValue(2);
    mocks.create.mockResolvedValue({ id: 'u-log-1' });
    mocks.opLogFindFirst.mockResolvedValue(null);
    mocks.audit.mockImplementation(async (_tx, input) => {
      trace.events.push('audit');
      return { id: 'warn-1', diff: { before: null, after: input.after } };
    });
    mocks.txExecuteRaw.mockImplementation(async () => {
      trace.events.push('lock');
      return 1;
    });
    mocks.txOpLogFindFirst.mockImplementation(async () => {
      trace.events.push('tx.findFirst');
      return null;
    });
    mocks.txOpLogUpdate.mockImplementation(async () => ({}));
    mocks.transaction.mockImplementation(async (cb) => cb(mocks.tx));
  });

  it('computeMonthStart 东八区当月 1 号零点', () => {
    expect(computeMonthStart(new Date('2026-12-29T15:00:00+08:00')).toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(computeMonthStart(new Date('2026-01-01T00:30:00+08:00')).toISOString()).toBe('2025-12-31T16:00:00.000Z');
  });

  it('WARN 模式即使超预算也不拦截', async () => {
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 150 } });
    await expect(assertWithinBudget({ feature: 'X', userId: 'u1', model: 'deepseek-flash' })).resolves.toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('BLOCK 模式超预算抛 AI_BUDGET_EXCEEDED 且只写 1 条失败日志', async () => {
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 150 } });
    cfg.map.set('ai.budgetMode', 'BLOCK');
    await expect(
      assertWithinBudget({ feature: 'X', userId: 'u1', model: 'deepseek-flash' })
    ).rejects.toMatchObject({ errorCode: 'AI_BUDGET_EXCEEDED', status: 403 });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const data = mocks.create.mock.calls[0]?.[0]?.data;
    expect(data?.status).toBe('FAILURE');
    expect(data?.errorMessage).toContain('AI_BUDGET_EXCEEDED');
    expect(data?.costEstimate).toBeNull();
    expect(data?.userId).toBe('u1');
  });

  it('WARN 超预警线时无当月同档位审计才写入', async () => {
    const now = new Date('2026-12-29T10:00:00+08:00');
    await recordBudgetWarningIfCrossed(now);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0]?.[0]).toBe(mocks.tx);
    const input = mocks.audit.mock.calls[0]?.[1];
    expect(input?.action).toBe('AI_BUDGET_WARNING');
    expect(input?.entity).toBe('SystemConfig');
    expect(input?.entityId).toBe('ai.monthlyBudgetUsd');
    expect(input?.after.threshold).toBe(80);
    expect(mocks.opLogFindFirst).toHaveBeenCalledWith({
      where: {
        action: 'AI_BUDGET_WARNING',
        at: { gte: new Date('2026-11-30T16:00:00.000Z') },
        diff: { path: ['after', 'threshold'], equals: 80 },
      },
      select: { id: true },
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txOpLogFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.txOpLogUpdate).not.toHaveBeenCalled();
    expect(trace.events).toEqual(['lock', 'tx.findFirst', 'audit']);
    mocks.audit.mockClear();
    mocks.transaction.mockClear();
    mocks.opLogFindFirst.mockResolvedValueOnce({ id: 'existing' });
    await recordBudgetWarningIfCrossed(now);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('audit 返回值被脱敏时同事务补回数值 threshold 且保留其它脱敏字段', async () => {
    mocks.audit.mockImplementationOnce(async (_tx, input) => ({
      id: 'warn-redacted',
      diff: {
        before: null,
        after: Object.fromEntries(Object.keys(input.after).map((k) => [k, '<redacted>'])),
      },
    }));
    await recordBudgetWarningIfCrossed(new Date('2026-12-29T10:00:00+08:00'));
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txOpLogUpdate).toHaveBeenCalledTimes(1);
    const updateArgs = mocks.txOpLogUpdate.mock.calls[0]?.[0] as { where: { id: string }; data: { diff: { before: null; after: Record<string, unknown> } } } | undefined;
    expect(updateArgs?.where.id).toBe('warn-redacted');
    expect(updateArgs?.data.diff.after.threshold).toBe(80);
    expect(typeof updateArgs?.data.diff.after.threshold).toBe('number');
    expect(updateArgs?.data.diff.after.category).toBe('<redacted>');
    expect(updateArgs?.data.diff.before).toBeNull();
  });

  it('BLOCK 模式未超预算时放行且不写失败日志', async () => {
    cfg.map.set('ai.budgetMode', 'BLOCK');
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 99.99 } });
    await expect(assertWithinBudget({ feature: 'X', userId: 'u1', model: 'deepseek-flash' })).resolves.toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('BLOCK 超预算但 recordUsageLog 为 false 时抛错且不写失败日志', async () => {
    cfg.map.set('ai.budgetMode', 'BLOCK');
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 150 } });
    await expect(
      assertWithinBudget({ feature: 'CONTRACT_PREFILL', userId: 'u1', model: 'deepseek-flash', recordUsageLog: false })
    ).rejects.toMatchObject({ errorCode: 'AI_BUDGET_EXCEEDED', status: 403 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([null, '', '0', '-5', undefined])('预算未设置或非正值（%s）时不拦截也不写预警审计', async (raw) => {
    cfg.map.set('ai.budgetMode', 'BLOCK');
    if (raw === undefined) cfg.map.delete('ai.monthlyBudgetUsd');
    else cfg.map.set('ai.monthlyBudgetUsd', raw);
    mocks.aggregate.mockResolvedValue({ _sum: { costEstimate: 500 } });
    await expect(assertWithinBudget({ feature: 'X', userId: 'u1', model: 'm' })).resolves.toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(recordBudgetWarningIfCrossed(new Date('2026-12-29T10:00:00+08:00'))).resolves.toBeUndefined();
    expect(mocks.audit).not.toHaveBeenCalled();
    const status = await getMonthlyBudgetStatus(new Date('2026-12-29T10:00:00+08:00'));
    expect(status.monthlyBudgetUsd).toBeNull();
    expect(status.percent).toBeNull();
  });

  it('getMonthlyBudgetStatus 实时聚合当月成本、占比与本月拦截次数', async () => {
    cfg.map.set('ai.budgetMode', 'BLOCK');
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: new Prisma.Decimal('95.5') } });
    mocks.count.mockResolvedValueOnce(3);
    const now = new Date('2026-12-29T10:00:00+08:00');
    const status = await getMonthlyBudgetStatus(now);
    expect(status).toEqual({
      monthlyBudgetUsd: 100,
      usedUsd: 95.5,
      percent: 95.5,
      mode: 'BLOCK',
      warnPercent: 80,
      blockedCountThisMonth: 3,
    });
    expect(mocks.count).toHaveBeenCalledWith({
      where: {
        createdAt: { gte: new Date('2026-11-30T16:00:00.000Z'), lte: now },
        status: 'FAILURE',
        errorMessage: { startsWith: 'AI_BUDGET_EXCEEDED' },
      },
    });
  });

  it('recordBudgetWarningIfCrossed 未达预警线不写审计，达到预算上限记 100 档', async () => {
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 50 } });
    await recordBudgetWarningIfCrossed(new Date('2026-12-29T10:00:00+08:00'));
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.opLogFindFirst).not.toHaveBeenCalled();

    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 120 } });
    await recordBudgetWarningIfCrossed(new Date('2026-12-29T10:00:00+08:00'));
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const input = mocks.audit.mock.calls[0]?.[1];
    expect(input?.after.threshold).toBe(100);
    expect(input?.after.percent).toBe(120);
    expect(mocks.opLogFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ diff: { path: ['after', 'threshold'], equals: 100 } }),
      }),
    );
  });
});
