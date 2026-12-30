import { beforeEach, describe, expect, it, vi } from 'vitest';

type SimRow = { id: string; at: Date; diff: Record<string, unknown> };

const store = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; at: Date; diff: Record<string, unknown> }>,
  redactedMode: false,
  events: [] as string[],
  chain: Promise.resolve() as Promise<unknown>,
  used: 95 as unknown,
}));

function matchesWhere(row: SimRow, where: Record<string, unknown>): boolean {
  const at = where.at as { gte?: Date } | undefined;
  if (at?.gte instanceof Date && row.at.getTime() < at.gte.getTime()) return false;
  if (where.action !== undefined && row.diff && (where.action as string) !== 'AI_BUDGET_WARNING') return false;
  const diffCond = where.diff as { path?: string[]; equals?: unknown } | undefined;
  if (diffCond?.path) {
    let cur: unknown = row.diff;
    for (const key of diffCond.path) {
      cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined;
    }
    if (cur !== diffCond.equals) return false;
  }
  return true;
}

const mocks = vi.hoisted(() => {
  const findFirstImpl = async (args: { where?: Record<string, unknown> }, tag: string) => {
    store.events.push(tag);
    await new Promise((r) => setTimeout(r, 5));
    const where = args?.where ?? {};
    const found = store.rows.find((r) => matchesWhere(r, where));
    return found ? { id: found.id } : null;
  };
  const txOpLogFindFirst = vi.fn(async (args: { where?: Record<string, unknown> }) => findFirstImpl(args, 'tx.findFirst'));
  const txOpLogUpdate = vi.fn(async (args: { where: { id: string }; data: { diff: Record<string, unknown> } }) => {
    store.events.push('tx.update');
    const row = store.rows.find((r) => r.id === args.where.id);
    if (!row) throw new Error(`row ${args.where.id} not found`);
    row.diff = args.data.diff;
    return row;
  });
  const tx = {
    $executeRaw: vi.fn(async (..._args: unknown[]) => {
      store.events.push('lock');
      return 1;
    }),
    operationLog: { findFirst: txOpLogFindFirst, update: txOpLogUpdate },
  };
  const transaction = vi.fn(async (cb: (txArg: unknown) => Promise<unknown>) => {
    store.events.push('tx.begin');
    const run = store.chain.then(() => {
      store.events.push('tx.start');
      return cb(tx);
    });
    store.chain = run.catch(() => {});
    return run;
  });
  const audit = vi.fn(async (_tx: unknown, input: { after: Record<string, unknown> }) => {
    store.events.push('audit');
    const after = store.redactedMode
      ? Object.fromEntries(Object.keys(input.after).map((k) => [k, '<redacted>']))
      : input.after;
    const row = { id: `w-${store.rows.length + 1}`, at: new Date('2026-12-29T02:00:00.000Z'), diff: { before: null, after } };
    store.rows.push(row);
    return row;
  });
  return {
    aggregate: vi.fn(async () => ({ _sum: { costEstimate: store.used } })),
    opLogFindFirst: vi.fn(async (args: { where?: Record<string, unknown> }) => findFirstImpl(args, 'fast.findFirst')),
    tx,
    txExecuteRaw: tx.$executeRaw,
    txOpLogFindFirst,
    txOpLogUpdate,
    transaction,
    audit,
  };
});

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((key: string) => {
    if (key === 'ai.monthlyBudgetUsd') return '100';
    if (key === 'ai.budgetWarnPercent') return 80;
    return undefined;
  }),
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    aiUsageLog: { aggregate: mocks.aggregate },
    operationLog: { findFirst: mocks.opLogFindFirst },
    $transaction: mocks.transaction,
  },
}));

import { recordBudgetWarningIfCrossed } from '@/server/services/ai/budget';

const NOW = new Date('2026-12-29T10:00:00+08:00');

function thresholds(): number[] {
  return store.rows
    .map((r) => (r.diff.after as Record<string, unknown>).threshold)
    .filter((x): x is number => typeof x === 'number')
    .sort((a, b) => a - b);
}

beforeEach(() => {
  store.rows.length = 0;
  store.redactedMode = false;
  store.events.length = 0;
  store.chain = Promise.resolve();
  store.used = 95;
  vi.clearAllMocks();
  mocks.audit.mockImplementation(async (_tx, input) => {
    store.events.push('audit');
    const after = store.redactedMode
      ? Object.fromEntries(Object.keys(input.after).map((k) => [k, '<redacted>']))
      : input.after;
    const row = { id: `w-${store.rows.length + 1}`, at: new Date('2026-12-29T02:00:00.000Z'), diff: { before: null, after } };
    store.rows.push(row);
    return row;
  });
  mocks.txExecuteRaw.mockImplementation(async () => {
    store.events.push('lock');
    return 1;
  });
});

describe('recordBudgetWarningIfCrossed 闭环去重（真实过滤内存表，不手喂第二次返回值）', () => {
  it('用例 A：第一次写入能被后续查询命中；80 与 100 档各最多 1 条', async () => {
    await recordBudgetWarningIfCrossed(NOW);
    await recordBudgetWarningIfCrossed(NOW);
    expect(store.rows).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(thresholds()).toEqual([80]);

    store.used = 105;
    await recordBudgetWarningIfCrossed(NOW);
    expect(store.rows).toHaveLength(2);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(thresholds()).toEqual([80, 100]);

    await recordBudgetWarningIfCrossed(NOW);
    expect(store.rows).toHaveLength(2);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(thresholds()).toEqual([80, 100]);
  });

  it('用例 B：模拟 AUDIT_FULL_PAYLOAD=false 脱敏时连续调用仍只写 1 行且补回数值 threshold', async () => {
    store.redactedMode = true;
    await recordBudgetWarningIfCrossed(NOW);
    await recordBudgetWarningIfCrossed(NOW);
    expect(store.rows).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const after = store.rows[0]?.diff.after as Record<string, unknown>;
    expect(after.threshold).toBe(80);
    expect(typeof after.threshold).toBe('number');
    expect(after.category).toBe('<redacted>');
    expect(after.used).toBe('<redacted>');
    expect(mocks.txOpLogUpdate).toHaveBeenCalledTimes(1);
  });

  it('用例 C：每次事务内先取 advisory lock 再查重写入，SQL 含 pg_advisory_xact_lock', async () => {
    store.used = 50;
    await recordBudgetWarningIfCrossed(NOW);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();

    store.used = 95;
    store.events.length = 0;
    await recordBudgetWarningIfCrossed(NOW);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txExecuteRaw).toHaveBeenCalledTimes(1);
    const rawCall = mocks.txExecuteRaw.mock.calls[0] as unknown[] | undefined;
    const sqlStrings = rawCall?.[0] as Array<string> | undefined;
    expect(Array.isArray(sqlStrings)).toBe(true);
    expect(sqlStrings?.join('')).toContain('pg_advisory_xact_lock');
    const lockIdx = store.events.indexOf('lock');
    const txFindIdx = store.events.indexOf('tx.findFirst');
    const auditIdx = store.events.indexOf('audit');
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(txFindIdx).toBeGreaterThan(lockIdx);
    expect(auditIdx).toBeGreaterThan(txFindIdx);
  });

  it('并发 4 次跨档同时触发（外层预检全部落空）经事务锁与锁内复查仍只落 1 行', async () => {
    await Promise.all(Array.from({ length: 4 }, () => recordBudgetWarningIfCrossed(NOW)));
    expect(store.rows).toHaveLength(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(thresholds()).toEqual([80]);
    expect(mocks.transaction).toHaveBeenCalledTimes(4);
    expect(mocks.txExecuteRaw).toHaveBeenCalledTimes(4);
  });
});
