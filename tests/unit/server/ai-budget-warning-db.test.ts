import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
import { prisma } from '@/server/db/prisma';
import { runCleanupSteps } from '@/tests/helpers/run-cleanup-steps';
import { assertAllowedTestDatabaseUrl } from '@/tests/helpers/test-db-guard';
import { computeMonthStart, recordBudgetWarningIfCrossed } from '@/server/services/ai/budget';

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((key: string) => {
    if (key === 'ai.monthlyBudgetUsd') return '100';
    if (key === 'ai.budgetWarnPercent') return 80;
    return undefined;
  }),
}));

let dbReachable = false;
let monthStart = computeMonthStart(new Date());
let baselineMonthCount = 0;
const beforeIds = new Set<string>();
const createdIds: string[] = [];
let restoreAggregate: (() => void) | null = null;
let restoreFindFirst: (() => void) | null = null;
let setMonthCost: ((v: number) => void) | null = null;

function thresholdOf(diff: unknown): unknown {
  if (!diff || typeof diff !== 'object' || Array.isArray(diff)) return undefined;
  const after = (diff as Record<string, unknown>).after;
  if (!after || typeof after !== 'object' || Array.isArray(after)) return undefined;
  return (after as Record<string, unknown>).threshold;
}

async function queryMonthRows() {
  return prisma.operationLog.findMany({
    where: { action: 'AI_BUDGET_WARNING', at: { gte: monthStart } },
    select: { id: true, diff: true },
  });
}

beforeAll(async () => {
  try {
    const allowedUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
    const expectedDbName = allowedUrl.pathname.replace(/^\//, '');
    const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
    const dbName = rows[0]?.db ?? '';
    if (dbName !== expectedDbName) {
      throw new Error(`拒绝在非隔离库运行测试: 实际连接库 ${dbName} 与允许目标 ${expectedDbName} 不符`);
    }
    dbReachable = true;
    monthStart = computeMonthStart(new Date());
    baselineMonthCount = await prisma.operationLog.count({
      where: { action: 'AI_BUDGET_WARNING', at: { gte: monthStart } },
    });
    const existing = await queryMonthRows();
    for (const r of existing) beforeIds.add(r.id);
    const spy = vi.spyOn(prisma.aiUsageLog, 'aggregate');
    setMonthCost = (v: number) => {
      spy.mockResolvedValue({ _sum: { costEstimate: v } } as never);
    };
    restoreAggregate = () => {
      spy.mockRestore();
    };
    // 仍调用真实 PG findFirst 并返回真实查询结果，仅在查询完成后注入 25ms 网络往返延迟，
    // 让 8 个并发外层预检确定性地在彼此 insert 提交前完成读取（模拟真实并发跨档竞争窗口）。
    const realFindFirst = prisma.operationLog.findFirst.bind(prisma.operationLog);
    const findSpy = vi.spyOn(prisma.operationLog, 'findFirst').mockImplementation((async (...args: unknown[]) => {
      const row = await (realFindFirst as (...a: unknown[]) => Promise<unknown>)(...args);
      await new Promise((r) => setTimeout(r, 25));
      return row;
    }) as never);
    restoreFindFirst = () => {
      findSpy.mockRestore();
    };
    setMonthCost(95);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('拒绝在非隔离库运行')) throw e;
    dbReachable = false;
  }
});

afterAll(async () => {
  await runCleanupSteps([
    {
      name: '按追踪 id 删除本次测试新增的预算预警审计行',
      run: async () => {
        if (createdIds.length > 0) {
          await prisma.operationLog.deleteMany({ where: { id: { in: createdIds } } });
        }
      },
    },
    {
      name: '恢复 prisma.aiUsageLog.aggregate spy',
      run: async () => {
        restoreAggregate?.();
        restoreFindFirst?.();
      },
    },
  ]);
});

describe('AI 预算预警审计真实 Postgres 并发去重集成测试', () => {
  it('并发 8 连发同档位在真实 advisory lock 下只新增 1 行 threshold=80 审计', async (ctx: TestContext) => {
    if (!dbReachable) return ctx.skip();
    setMonthCost?.(95);
    const now = new Date();
    monthStart = computeMonthStart(now);
    await Promise.all(Array.from({ length: 8 }, () => recordBudgetWarningIfCrossed(now)));
    const all = await queryMonthRows();
    const newRows = all.filter((r) => !beforeIds.has(r.id));
    for (const r of newRows) createdIds.push(r.id);
    expect(newRows).toHaveLength(1);
    expect(thresholdOf(newRows[0]?.diff)).toBe(80);
    expect(typeof thresholdOf(newRows[0]?.diff)).toBe('number');
  });

  it('跨到 100% 档连续调用两次仅新增 1 条 threshold=100 审计', async (ctx: TestContext) => {
    if (!dbReachable) return ctx.skip();
    setMonthCost?.(105);
    await recordBudgetWarningIfCrossed(new Date());
    await recordBudgetWarningIfCrossed(new Date());
    const all = await queryMonthRows();
    const freshRows = all.filter((r) => !beforeIds.has(r.id) && !createdIds.includes(r.id));
    for (const r of freshRows) createdIds.push(r.id);
    expect(freshRows).toHaveLength(1);
    expect(thresholdOf(freshRows[0]?.diff)).toBe(100);
    expect(typeof thresholdOf(freshRows[0]?.diff)).toBe('number');
  });

  it('清理本测试创建的行后数量恢复测试前基线且无追踪 id 残留', async (ctx: TestContext) => {
    if (!dbReachable) return ctx.skip();
    const tracked = [...createdIds];
    await prisma.operationLog.deleteMany({ where: { id: { in: tracked } } });
    const remaining = await prisma.operationLog.count({ where: { id: { in: tracked } } });
    const afterMonthCount = await prisma.operationLog.count({
      where: { action: 'AI_BUDGET_WARNING', at: { gte: monthStart } },
    });
    expect(tracked).toHaveLength(2);
    expect(remaining).toBe(0);
    expect(afterMonthCount).toBe(baselineMonthCount);
    createdIds.length = 0;
  });
});
