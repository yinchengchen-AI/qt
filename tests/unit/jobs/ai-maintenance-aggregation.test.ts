import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';
import type { JobResult } from '@/server/jobs/runner';
import { getMaintenanceNotice } from '@/app/(app)/admin/trash/_components/message-admin-helpers';

const mocks = vi.hoisted(() => {
  const calls: string[] = [];
  const rawQueries: Array<{ text: string; values: unknown[] }> = [];
  const makeAggRow = (): Record<string, unknown> => ({
    feature: 'CONTRACT_PREFILL',
    model: 'deepseek-flash',
    userId: 'u1',
    callCount: 4n,
    successCount: 4n,
    cacheHitCount: 1n,
    promptTokens: 100n,
    completionTokens: 20n,
    promptCacheHitTokens: 50n,
    reasoningTokens: 5n,
    billedPages: 0n,
    nonCacheCount: 3n,
    nonCacheSuccessCount: 3n,
    costEstimate: '0.001200',
    latencySumMs: 4000n,
    helpfulCount: 1n,
    inaccurateCount: 0n,
  });

  const statDeleteMany = vi.fn(async (_args: { where: { date: string } }) => {
    calls.push('stat.deleteMany');
    return { count: 0 };
  });
  const statCreateMany = vi.fn(async (args: { data: Array<Record<string, unknown>> }) => {
    calls.push('stat.createMany');
    return { count: args.data.length };
  });
  const logDeleteMany = vi.fn(async (_args: { where: { createdAt: { gte: Date; lt: Date } } }) => {
    calls.push('log.deleteMany');
    return { count: 4 };
  });
  const logAgg = vi.fn(async (): Promise<Array<Record<string, unknown>>> => [makeAggRow()]);

  const txClient = {
    aiUsageDailyStat: {
      deleteMany: statDeleteMany,
      createMany: statCreateMany,
    },
    aiUsageLog: {
      deleteMany: logDeleteMany,
    },
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push('$queryRaw');
      rawQueries.push({ text: strings.join('?'), values });
      return logAgg();
    },
  };

  return {
    calls,
    rawQueries,
    makeAggRow,
    txClient,
    cacheDeleteMany: vi.fn(async (_args: { where: { expiresAt: { lt: Date } } }) => ({ count: 3 })),
    logFindFirst: vi.fn(
      async (_args: {
        where: { createdAt: { lt: Date } };
        orderBy: { createdAt: 'asc' };
        select: { createdAt: true };
      }): Promise<{ createdAt: Date } | null> => ({
        createdAt: new Date('2026-12-27T00:00:00+08:00'),
      })
    ),
    statDeleteMany,
    statCreateMany,
    logDeleteMany,
    logAgg,
    transaction: vi.fn(async (cb: (txArg: unknown) => Promise<unknown>, _options?: { timeout: number }) =>
      cb(txClient)
    ),
    ensureConfigFresh: vi.fn(async () => {}),
    getConfig: vi.fn((key: string): unknown =>
      key === 'ai.usageDetailRetentionDays' ? 1 : undefined
    ),
    runMessageArchive: vi.fn(async () => ({ archived: 0, batch: 0, remaining: 0, afterDays: 90 })),
  };
});

vi.mock('@/server/jobs/message-archive', () => ({
  runMessageArchive: mocks.runMessageArchive,
}));

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: mocks.ensureConfigFresh,
  getConfig: mocks.getConfig,
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    aiResponseCache: { deleteMany: mocks.cacheDeleteMany },
    aiUsageLog: { findFirst: mocks.logFindFirst },
    $transaction: mocks.transaction,
  },
}));

import {
  getEligibleBusinessDates,
  runAiMaintenance,
  runAiMaintenanceDetailed,
} from '@/server/jobs/ai-maintenance';
import { JOB_DEFINITIONS } from '@/server/jobs/registry';

const EXPECTED_STAT_KEYS = [
  'date',
  'feature',
  'model',
  'userId',
  'callCount',
  'successCount',
  'cacheHitCount',
  'promptTokens',
  'completionTokens',
  'promptCacheHitTokens',
  'reasoningTokens',
  'billedPages',
  'nonCacheCount',
  'nonCacheSuccessCount',
  'costEstimate',
  'latencySumMs',
  'helpfulCount',
  'inaccurateCount',
].sort();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.rawQueries.length = 0;

  mocks.ensureConfigFresh.mockReset().mockResolvedValue(undefined);
  mocks.getConfig
    .mockReset()
    .mockImplementation((key: string) =>
      key === 'ai.usageDetailRetentionDays' ? 1 : undefined
    );
  mocks.cacheDeleteMany.mockReset().mockResolvedValue({ count: 3 });
  mocks.logFindFirst
    .mockReset()
    .mockResolvedValue({ createdAt: new Date('2026-12-27T00:00:00+08:00') });
  mocks.logAgg.mockReset().mockImplementation(async () => [mocks.makeAggRow()]);
  mocks.statDeleteMany.mockReset().mockImplementation(async () => {
    mocks.calls.push('stat.deleteMany');
    return { count: 0 };
  });
  mocks.statCreateMany.mockReset().mockImplementation(async (args) => {
    mocks.calls.push('stat.createMany');
    return { count: args.data.length };
  });
  mocks.logDeleteMany.mockReset().mockImplementation(async () => {
    mocks.calls.push('log.deleteMany');
    return { count: 4 };
  });
  mocks.transaction
    .mockReset()
    .mockImplementation(async (cb) => cb(mocks.txClient));
});

describe('AI 日聚合幂等清理', () => {
  it('getEligibleBusinessDates 只选完整结束且整日早于 cutoff 的东八区日期', () => {
    // now = 2026-12-29 12:00 +08:00，保留 1 天 => cutoff = 2026-12-28 12:00 +08:00
    const now = new Date('2026-12-29T12:00:00+08:00');
    const dates = getEligibleBusinessDates(now, 1, new Date('2026-12-26T00:00:00+08:00'));
    // 12-26、12-27 次日 0 点均严格早于 12-28 12:00；12-28 次日为 12-29 00:00 不成立
    expect(dates).toEqual(['2026-12-26', '2026-12-27']);

    // cutoff 恰为 2026-12-27 00:00 +08:00 时，12-26 的次日 0 点等于 cutoff，严格 < 不成立
    const midnightCutoffNow = new Date('2026-12-28T00:00:00+08:00');
    expect(getEligibleBusinessDates(midnightCutoffNow, 1, new Date('2026-12-26T00:00:00+08:00'))).toEqual([]);
    expect(getEligibleBusinessDates(midnightCutoffNow, 1, new Date('2026-12-24T16:30:00.000Z'))).toEqual([
      '2026-12-25',
    ]);
    expect(getEligibleBusinessDates(now, 1, null)).toEqual([]);
    expect(getEligibleBusinessDates(now, 0, new Date('2026-12-26T00:00:00+08:00'))).toEqual([]);
    expect(getEligibleBusinessDates(now, -1, new Date('2026-12-26T00:00:00+08:00'))).toEqual([]);
    expect(getEligibleBusinessDates(now, Number.NaN, new Date('2026-12-26T00:00:00+08:00'))).toEqual([]);
  });

  it('同一天按 删旧聚合 → 查聚合 → 写新聚合 → 删该日明细 顺序执行，BigInt/Decimal 正确转数值', async () => {
    const now = new Date('2026-12-29T12:00:00+08:00');
    const out = await runAiMaintenanceDetailed(now);

    expect(mocks.calls.slice(0, 4)).toEqual([
      'stat.deleteMany',
      '$queryRaw',
      'stat.createMany',
      'log.deleteMany',
    ]);
    expect(mocks.calls).toEqual([
      'stat.deleteMany',
      '$queryRaw',
      'stat.createMany',
      'log.deleteMany',
    ]);
    expect(out.detail.deletedUsageRows).toBe(4);
    expect(out.detail.aggregatedDays).toBe(1);
    expect(out.detail.aggregatedRows).toBe(1);
    expect(out.result.updated).toBe(4);

    expect(mocks.ensureConfigFresh).toHaveBeenCalledTimes(1);
    expect(mocks.getConfig).toHaveBeenCalledWith('ai.usageDetailRetentionDays');
    expect(mocks.cacheDeleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date('2026-12-22T12:00:00+08:00') } },
    });
    expect(mocks.logFindFirst).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2026-12-28T12:00:00+08:00') } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.transaction.mock.calls[0]?.[1]).toEqual({ timeout: 120_000 });

    const start = new Date('2026-12-27T00:00:00+08:00');
    const nextStart = new Date('2026-12-28T00:00:00+08:00');
    expect(mocks.statDeleteMany).toHaveBeenCalledWith({ where: { date: '2026-12-27' } });
    expect(mocks.logDeleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.logDeleteMany).toHaveBeenCalledWith({
      where: { createdAt: { gte: start, lt: nextStart } },
    });

    expect(mocks.rawQueries).toHaveLength(1);
    const raw = mocks.rawQueries[0]!;
    expect(raw.values).toEqual([start, nextStart]);
    expect(raw.text).toContain('FROM "AiUsageLog"');
    expect(raw.text).toContain('WHERE "createdAt" >= ?::timestamptz AND "createdAt" < ?::timestamptz');
    expect(raw.text).toContain('GROUP BY "feature", "model", "userId"');
    expect(raw.text).toContain('COUNT(*) FILTER (WHERE "cacheHit" = false) AS "nonCacheCount"');
    expect(raw.text).toContain(
      'COUNT(*) FILTER (WHERE "cacheHit" = false AND "status" = \'SUCCESS\') AS "nonCacheSuccessCount"'
    );
    expect(raw.text).not.toContain('2026-12-27');

    expect(mocks.statCreateMany).toHaveBeenCalledTimes(1);
    const data = mocks.statCreateMany.mock.calls[0]![0].data;
    expect(data).toHaveLength(1);
    const row = data[0]!;
    expect(Object.keys(row).sort()).toEqual(EXPECTED_STAT_KEYS);
    expect(row).toMatchObject({
      date: '2026-12-27',
      feature: 'CONTRACT_PREFILL',
      model: 'deepseek-flash',
      userId: 'u1',
      callCount: 4,
      successCount: 4,
      cacheHitCount: 1,
      promptTokens: 100,
      completionTokens: 20,
      promptCacheHitTokens: 50,
      reasoningTokens: 5,
      billedPages: 0,
      nonCacheCount: 3,
      nonCacheSuccessCount: 3,
      latencySumMs: 4000,
      helpfulCount: 1,
      inaccurateCount: 0,
    });
    expect(row.costEstimate).toBeInstanceOf(Prisma.Decimal);
    expect((row.costEstimate as Prisma.Decimal).toFixed(6)).toBe('0.001200');

    expect(out.detail).toEqual({
      purgedCacheRows: 3,
      aggregatedDays: 1,
      aggregatedRows: 1,
      deletedUsageRows: 4,
      retentionDays: 1,
    });
    expect(out.result).toEqual({
      job: 'ai-maintenance',
      created: 0,
      scanned: 4,
      updated: 4,
      durationMs: 0,
    });
  });

  it('数值字段为 null 时按 0 兜底且成本按 Decimal 精度转换', async () => {
    const row = {
      ...mocks.makeAggRow(),
      promptTokens: null,
      completionTokens: undefined,
      costEstimate: null,
    };
    mocks.logAgg.mockResolvedValueOnce([row]);

    await runAiMaintenanceDetailed(new Date('2026-12-29T12:00:00+08:00'));

    const statRow = mocks.statCreateMany.mock.calls[0]![0].data[0]!;
    expect(statRow.promptTokens).toBe(0);
    expect(statRow.completionTokens).toBe(0);
    expect(statRow.callCount).toBe(4);
    expect((statRow.costEstimate as Prisma.Decimal).toFixed(6)).toBe('0.000000');
  });

  it('当日无聚合行时跳过 createMany 但仍按序执行并精确删除当日范围', async () => {
    mocks.logAgg.mockResolvedValueOnce([]);
    mocks.logDeleteMany.mockImplementationOnce(async () => {
      mocks.calls.push('log.deleteMany');
      return { count: 0 };
    });

    const out = await runAiMaintenanceDetailed(new Date('2026-12-29T12:00:00+08:00'));

    expect(mocks.calls).toEqual(['stat.deleteMany', '$queryRaw', 'log.deleteMany']);
    expect(mocks.statCreateMany).not.toHaveBeenCalled();
    expect(mocks.logDeleteMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          gte: new Date('2026-12-27T00:00:00+08:00'),
          lt: new Date('2026-12-28T00:00:00+08:00'),
        },
      },
    });
    expect(out.detail).toEqual({
      purgedCacheRows: 3,
      aggregatedDays: 0,
      aggregatedRows: 0,
      deletedUsageRows: 0,
      retentionDays: 1,
    });
    expect(out.result.scanned).toBe(3);
    expect(out.result.updated).toBe(0);
  });

  it('没有 cutoff 前明细时不开启聚合事务但仍清理过期缓存', async () => {
    mocks.logFindFirst.mockResolvedValueOnce(null);

    const out = await runAiMaintenanceDetailed(new Date('2026-12-29T12:00:00+08:00'));

    expect(mocks.cacheDeleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.logFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.calls).toEqual([]);
    expect(mocks.statDeleteMany).not.toHaveBeenCalled();
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
    expect(out.detail).toEqual({
      purgedCacheRows: 3,
      aggregatedDays: 0,
      aggregatedRows: 0,
      deletedUsageRows: 0,
      retentionDays: 1,
    });
  });

  it('同一日期重跑时每次先删旧聚合再写新聚合且汇总计数不跨次累加', async () => {
    const now = new Date('2026-12-29T12:00:00+08:00');
    const first = await runAiMaintenanceDetailed(now);
    const second = await runAiMaintenanceDetailed(now);
    const fourStep = ['stat.deleteMany', '$queryRaw', 'stat.createMany', 'log.deleteMany'];

    expect(mocks.calls).toEqual([...fourStep, ...fourStep]);
    expect(mocks.statDeleteMany).toHaveBeenNthCalledWith(1, { where: { date: '2026-12-27' } });
    expect(mocks.statDeleteMany).toHaveBeenNthCalledWith(2, { where: { date: '2026-12-27' } });
    expect(mocks.statCreateMany).toHaveBeenCalledTimes(2);
    expect(mocks.statCreateMany.mock.calls[0]![0].data).toEqual(
      mocks.statCreateMany.mock.calls[1]![0].data
    );
    expect(first.detail.deletedUsageRows).toBe(4);
    expect(second.detail.deletedUsageRows).toBe(4);
    expect(second.detail.aggregatedRows).toBe(1);
  });

  it('候选日期按 30 天一批事务执行且每天 SQL 与 deleteMany 使用相同东八区半开区间', async () => {
    mocks.getConfig.mockReturnValue(2);
    mocks.logFindFirst.mockResolvedValueOnce({
      createdAt: new Date('2026-10-31T16:30:00.000Z'), // 东八区 2026-11-01 00:30
    });
    const now = new Date('2026-12-05T00:00:00+08:00'); // cutoff = 2026-12-03 00:00 +08:00

    const out = await runAiMaintenanceDetailed(now);

    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.transaction.mock.calls[0]?.[1]).toEqual({ timeout: 120_000 });
    expect(mocks.transaction.mock.calls[1]?.[1]).toEqual({ timeout: 120_000 });
    expect(mocks.statDeleteMany).toHaveBeenCalledTimes(31);
    expect(mocks.logDeleteMany).toHaveBeenCalledTimes(31);
    expect(mocks.rawQueries).toHaveLength(31);
    expect(mocks.statDeleteMany.mock.calls[0]?.[0]).toEqual({ where: { date: '2026-11-01' } });
    expect(mocks.statDeleteMany.mock.calls[29]?.[0]).toEqual({ where: { date: '2026-11-30' } });
    expect(mocks.statDeleteMany.mock.calls[30]?.[0]).toEqual({ where: { date: '2026-12-01' } });
    expect(mocks.statDeleteMany).not.toHaveBeenCalledWith({ where: { date: '2026-12-02' } });

    for (let i = 0; i < 31; i++) {
      const expectedDate = i < 30 ? `2026-11-${String(i + 1).padStart(2, '0')}` : '2026-12-01';
      const [y, m, d] = expectedDate.split('-').map(Number);
      const start = new Date(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T00:00:00+08:00`);
      const nextStart = new Date(start.getTime() + 86_400_000);
      expect(mocks.statDeleteMany.mock.calls[i]?.[0]).toEqual({ where: { date: expectedDate } });
      expect(mocks.rawQueries[i]?.values).toEqual([start, nextStart]);
      expect(mocks.logDeleteMany.mock.calls[i]?.[0]).toEqual({
        where: { createdAt: { gte: start, lt: nextStart } },
      });
    }

    expect(out.detail).toEqual({
      purgedCacheRows: 3,
      aggregatedDays: 31,
      aggregatedRows: 31,
      deletedUsageRows: 124,
      retentionDays: 2,
    });
    expect(out.result.scanned).toBe(34);
    expect(out.result.updated).toBe(124);
  });

  it('runAiMaintenance 兼容 JobResult 且固定未来 now 时 durationMs 仍非负', async () => {
    const now = new Date(Date.now() + 60 * 60_000);
    mocks.logFindFirst.mockResolvedValueOnce({
      createdAt: new Date(now.getTime() - 2 * 86_400_000),
    });

    const result: JobResult = await runAiMaintenance(now);

    expect(result.job).toBe('ai-maintenance');
    expect(result.created).toBe(0);
    expect(typeof result.scanned).toBe('number');
    expect(result.updated).toBeGreaterThanOrEqual(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.durationMs).toBeLessThan(60_000);
    expect(result).not.toHaveProperty('detail');
  });

  it('注册表 ai-maintenance 闭包调用 detailed 并把 detail 写入 summary', async () => {
    const def = JOB_DEFINITIONS.find((item) => item.code === 'ai-maintenance');
    expect(def).toBeDefined();

    const now = new Date('2026-12-29T12:00:00+08:00');
    const res = await def!.run({ now, jobRunId: 'jr-ai-maint' });

    expect(res).toEqual({
      created: 0,
      scanned: 4,
      updated: 4,
      summary: {
        purgedCacheRows: 3,
        aggregatedDays: 1,
        aggregatedRows: 1,
        deletedUsageRows: 4,
        retentionDays: 1,
      },
    });
    expect(def).toMatchObject({
      code: 'ai-maintenance',
      inRunAll: true,
      minIntervalHours: 24,
      manualEnabled: true,
      timeoutMs: 15 * 60_000,
    });
    expect(def!.description).toContain('系统参数');
    expect(def!.description).not.toContain('180 天前');
  });
  it('message-archive 注册表把 archived 映射到 created 且手动提示读取同一字段', async () => {
    mocks.runMessageArchive.mockResolvedValueOnce({
      archived: 9,
      batch: 12,
      remaining: 3,
      afterDays: 90,
    });
    const def = JOB_DEFINITIONS.find((item) => item.code === 'message-archive');
    expect(def).toBeDefined();

    const now = new Date('2026-12-29T12:00:00+08:00');
    const res = await def!.run({ now, jobRunId: 'jr-message-archive' });
    expect(res).toEqual({
      created: 9,
      scanned: 12,
      summary: { archived: 9, remaining: 3, afterDays: 90 },
    });
    expect(res.updated).toBeUndefined();

    const notice = getMaintenanceNotice('message-archive', {
      code: 0,
      data: {
        skipped: false,
        jobRun: { status: 'SUCCESS', created: res.created, updated: res.updated ?? 0 },
      },
    });
    expect(notice).toEqual({ type: 'success', text: '归档完成，本次归档 9 条' });
  });
});
