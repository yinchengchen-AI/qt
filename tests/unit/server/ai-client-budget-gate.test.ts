import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted(() => ({ map: new Map<string, unknown>() }));
const db = vi.hoisted(() => ({
  monthSpent: '0',
  daySpent: '0',
  logs: [] as Array<Record<string, unknown>>,
  aggregateArgs: [] as Array<{ where?: { createdAt?: { gte?: Date; lte?: Date } } }>,
  cacheRow: null as null | {
    id: string;
    cacheKey: string;
    feature: string;
    model: string | null;
    response: unknown;
    hitCount: number;
    expiresAt: Date;
    createdAt: Date;
  },
}));

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((k: string) => cfg.map.get(k)),
}));
vi.mock('@/server/audit', () => ({ audit: vi.fn(async () => ({})) }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    operationLog: { findFirst: vi.fn(async () => ({ id: 'op-existing' })) },
    aiResponseCache: {
      findUnique: vi.fn(async () => db.cacheRow),
      update: vi.fn(async () => ({})),
      upsert: vi.fn(async () => ({})),
    },
    aiUsageLog: {
      aggregate: vi.fn(async (args: { where?: { createdAt?: { gte?: Date; lte?: Date } } }) => {
        db.aggregateArgs.push(args);
        const isMonthQuery = args?.where?.createdAt?.lte !== undefined;
        return { _sum: { costEstimate: isMonthQuery ? db.monthSpent : db.daySpent } };
      }),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.logs.push(args.data);
        return { id: `log-${db.logs.length}` };
      }),
    },
  },
}));

import { AI_FEATURE, AiCallError, assertAiReady, callAiChat, computeCacheKey } from '@/server/services/ai/client';

function expectedMonthStartMs(): number {
  const cn = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), 1) - 8 * 60 * 60 * 1000;
}

beforeEach(() => {
  cfg.map.clear();
  cfg.map.set('ai.enabled', true);
  cfg.map.set('ai.prefillEnabled', true);
  cfg.map.set('ai.reviewEnabled', true);
  cfg.map.set('ai.monthlyBudgetUsd', '100');
  cfg.map.set('ai.budgetMode', 'BLOCK');
  cfg.map.set('ai.dailyCostLimitUsd', '5');
  db.monthSpent = '0';
  db.daySpent = '0';
  db.logs = [];
  db.aggregateArgs = [];
  db.cacheRow = null;
  vi.stubEnv('DEEPSEEK_API_KEY', 'test-key');
  vi.stubEnv('DEEPSEEK_EXTRACT_MODEL', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('assertAiReady 月度预算硬拦截', () => {
  it('月预算 BLOCK 且当月已用达上限时拒绝并恰好写 1 条 FAILURE 日志', async () => {
    db.monthSpent = '200';
    db.daySpent = '0';
    const err = await assertAiReady('CONTRACT_PREFILL', 'user-1').then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AiCallError);
    expect(err).toMatchObject({ aiCode: 'BUDGET_EXCEEDED', status: 503, retryable: false });
    expect(db.logs).toHaveLength(1);
    expect(db.logs[0]).toMatchObject({ status: 'FAILURE', userId: 'user-1', costEstimate: null });
    expect(String(db.logs[0]?.errorMessage)).toContain('AI_BUDGET_EXCEEDED');
    const monthAgg = db.aggregateArgs.find((a) => a.where?.createdAt?.lte !== undefined);
    expect(monthAgg?.where?.createdAt?.gte?.getTime()).toBe(expectedMonthStartMs());
  });

  it('monthMode 为 WARN 时不拦截也不写预算失败日志', async () => {
    cfg.map.set('ai.budgetMode', 'WARN');
    db.monthSpent = '200';
    db.daySpent = '0';
    await expect(assertAiReady('CONTRACT_PREFILL', 'user-1')).resolves.toBeUndefined();
    expect(db.logs).toHaveLength(0);
  });

  it('预算为 null、空串或 0 时即使 BLOCK 模式也不拦截', async () => {
    for (const val of [null, '', '0']) {
      cfg.map.set('ai.monthlyBudgetUsd', val);
      db.monthSpent = '200';
      await expect(assertAiReady('CONTRACT_PREFILL', 'user-1')).resolves.toBeUndefined();
    }
    expect(db.logs).toHaveLength(0);
  });

  it('callAiChat 正式出站被月预算拦截时只落 1 条日志且不发上游请求', async () => {
    db.monthSpent = '150';
    db.daySpent = '0';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const err = await callAiChat<{ ok: boolean }>({
      feature: AI_FEATURE.CONTRACT_PREFILL,
      profile: 'EXTRACT',
      userId: 'user-1',
      payload: { contractNo: 'QT-2026-099' },
      cacheScope: 'user-1',
      messages: [{ role: 'user', content: 'extract' }],
      parse: (c) => JSON.parse(c) as { ok: boolean },
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AiCallError);
    expect(err).toMatchObject({ aiCode: 'BUDGET_EXCEEDED', status: 503, retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.logs).toHaveLength(1);
    expect(db.logs[0]).toMatchObject({ status: 'FAILURE', userId: 'user-1' });
    expect(String(db.logs[0]?.errorMessage)).toContain('AI_BUDGET_EXCEEDED');
  });

  it('缓存命中在月预算已超限时仍免费放行且不写失败日志', async () => {
    db.monthSpent = '200';
    db.daySpent = '0';
    const key = computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, 'deepseek-flash', { contractNo: 'QT-2026-001' }, 'u1', 'contract-extract-v1');
    db.cacheRow = {
      id: 'c1',
      cacheKey: key,
      feature: AI_FEATURE.CONTRACT_EXTRACT,
      model: 'deepseek-flash',
      response: { summary: '缓存命中' },
      hitCount: 1,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date('2026-12-01T00:00:00Z'),
    };
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await callAiChat<{ summary: string }>({
      feature: AI_FEATURE.CONTRACT_EXTRACT,
      profile: 'EXTRACT',
      userId: 'u1',
      payload: { contractNo: 'QT-2026-001' },
      cacheScope: 'u1',
      messages: [{ role: 'user', content: 'extract' }],
      parse: (c) => JSON.parse(c) as { summary: string },
    });
    expect(r).toMatchObject({ cached: true, result: { summary: '缓存命中' } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.logs).toHaveLength(1);
    expect(db.logs[0]).toMatchObject({ status: 'SUCCESS', cacheHit: true, costEstimate: null });
    expect(db.aggregateArgs).toHaveLength(0);
  });

  it('日预算超限保持原行为：拦截但不写 AiUsageLog 失败日志', async () => {
    db.monthSpent = '10';
    db.daySpent = '6';
    await expect(assertAiReady('CONTRACT_PREFILL', 'user-1')).rejects.toMatchObject({
      aiCode: 'BUDGET_EXCEEDED',
      status: 503,
      retryable: false,
    });
    expect(db.logs).toHaveLength(0);
  });

  it('assertAiReady 在判定在线开关前先刷新配置缓存', async () => {
    const { ensureConfigFresh } = await import('@/server/services/system/config');
    vi.mocked(ensureConfigFresh).mockImplementationOnce(async () => {
      cfg.map.set('ai.enabled', false);
    });
    await expect(assertAiReady('CONTRACT_PREFILL', 'user-1')).rejects.toMatchObject({
      aiCode: 'AI_DISABLED',
      status: 503,
    });
    expect(db.logs).toHaveLength(0);
  });
});
