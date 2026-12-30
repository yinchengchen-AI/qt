import { prisma } from '@/server/db/prisma';
import type { Prisma } from '@prisma/client';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';
import { ensureConfigFresh, getConfig } from '@/server/services/system/config';
import { audit } from '@/server/audit';
import { SYSTEM_USER_ID } from '@/lib/shared/system';
import { businessDateParts } from '@/lib/shared/business-date';

export type BudgetStatus = {
  monthlyBudgetUsd: number | null;
  usedUsd: number;
  percent: number | null;
  mode: 'WARN' | 'BLOCK';
  warnPercent: number;
  blockedCountThisMonth: number;
};

/** 东八区当月 1 号 00:00（Asia/Shanghai 无夏令时）。 */
export function computeMonthStart(now = new Date()): Date {
  const p = businessDateParts(now);
  return new Date(`${p.year}-${String(p.month).padStart(2, '0')}-01T00:00:00+08:00`);
}

/** null/空串/非正数/非有限数均视为未设置月预算。 */
function monthlyBudgetNum(): number | null {
  const raw = getConfig<unknown>('ai.monthlyBudgetUsd');
  if (raw == null) return null;
  const s = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function monthCostWhere(now: Date) {
  return { createdAt: { gte: computeMonthStart(now), lte: now } };
}

async function sumMonthUsed(where: ReturnType<typeof monthCostWhere>): Promise<number> {
  const agg = await prisma.aiUsageLog.aggregate({ where, _sum: { costEstimate: true } });
  return Number(agg._sum.costEstimate ?? 0);
}

/** 月预算状态查询：实时聚合当月成本与本月拦截次数。 */
export async function getMonthlyBudgetStatus(now = new Date()): Promise<BudgetStatus> {
  await ensureConfigFresh();
  const budgetNum = monthlyBudgetNum();
  const mode: BudgetStatus['mode'] = getConfig<string>('ai.budgetMode') === 'BLOCK' ? 'BLOCK' : 'WARN';
  const warnPercent = getConfig<number>('ai.budgetWarnPercent') ?? 80;
  const where = monthCostWhere(now);
  const [agg, blockedCountThisMonth] = await Promise.all([
    prisma.aiUsageLog.aggregate({ where, _sum: { costEstimate: true } }),
    prisma.aiUsageLog.count({
      where: { ...where, status: 'FAILURE', errorMessage: { startsWith: 'AI_BUDGET_EXCEEDED' } },
    }),
  ]);
  const usedUsd = Number(agg._sum.costEstimate ?? 0);
  const percent = budgetNum !== null ? Math.round((usedUsd / budgetNum) * 1000) / 10 : null;
  return { monthlyBudgetUsd: budgetNum, usedUsd, percent, mode, warnPercent, blockedCountThisMonth };
}

/**
 * 业务侧预检（orchestrator 入队/执行前传 recordUsageLog: false 避免未出站先落失败日志）。
 * 正式上游出站拦截由 client.ts assertAiReady 内嵌执行，不调用本函数。
 */
export async function assertWithinBudget(params: {
  feature: string;
  userId: string;
  model: string;
  recordUsageLog?: boolean;
  now?: Date;
}): Promise<void> {
  await ensureConfigFresh();
  const budgetNum = monthlyBudgetNum();
  const mode = getConfig<string>('ai.budgetMode') ?? 'WARN';
  if (budgetNum === null || mode !== 'BLOCK') return;
  const now = params.now ?? new Date();
  const used = await sumMonthUsed(monthCostWhere(now));
  if (used < budgetNum) return;
  if (params.recordUsageLog !== false) {
    await prisma.aiUsageLog.create({
      data: {
        feature: params.feature,
        userId: params.userId,
        model: params.model,
        requestedModel: params.model,
        cacheHit: false,
        promptTokens: 0,
        completionTokens: 0,
        costEstimate: null,
        latencyMs: 0,
        status: 'FAILURE',
        errorMessage: `AI_BUDGET_EXCEEDED: 本月预算 $${budgetNum} 已用尽（当前已用 $${used.toFixed(2)}）`,
      },
    });
  }
  throw new ApiError(
    ERROR_CODES.AI_BUDGET_EXCEEDED,
    `本月 AI 预算已达上限（已用 $${used.toFixed(2)} / $${budgetNum}），请联系管理员调整预算或次月再试`,
    403,
    { used, budget: budgetNum },
  );
}

/** 非阻塞触发：按当月最高适用档位写 OperationLog 审计，同档位当月去重。 */
export async function recordBudgetWarningIfCrossed(now = new Date()): Promise<void> {
  await ensureConfigFresh();
  const budgetNum = monthlyBudgetNum();
  if (budgetNum === null) return;
  const warnPercent = getConfig<number>('ai.budgetWarnPercent') ?? 80;
  const ms = computeMonthStart(now);
  const used = await sumMonthUsed(monthCostWhere(now));
  const ratio = budgetNum > 0 ? used / budgetNum : 0;
  const threshold = ratio >= 1 ? 100 : ratio * 100 >= warnPercent ? warnPercent : null;
  if (threshold === null) return;
  const warnWhere = {
    action: 'AI_BUDGET_WARNING',
    at: { gte: ms },
    diff: { path: ['after', 'threshold'], equals: threshold },
  };
  const existingFast = await prisma.operationLog.findFirst({ where: warnWhere, select: { id: true } });
  if (existingFast) return;

  const payload = { category: 'ai', threshold, used, budget: budgetNum, percent: Math.round(ratio * 1000) / 10 };
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ai-budget-warning')::bigint)`;
    const existing = await tx.operationLog.findFirst({ where: warnWhere, select: { id: true } });
    if (existing) return;
    const created = await audit(tx, {
      actorId: SYSTEM_USER_ID,
      action: 'AI_BUDGET_WARNING',
      entity: 'SystemConfig',
      entityId: 'ai.monthlyBudgetUsd',
      after: payload,
    });
    // AUDIT_FULL_PAYLOAD=false 时 audit 会把 after 值替换为 "<redacted>"；
    // threshold 为非敏感预算档位数字，同事务补回数值以保持 diff.after.threshold 去重契约。
    const diffObj = created.diff && typeof created.diff === 'object' && !Array.isArray(created.diff)
      ? (created.diff as Record<string, unknown>)
      : null;
    const afterObj = diffObj?.after && typeof diffObj.after === 'object' && !Array.isArray(diffObj.after)
      ? (diffObj.after as Record<string, unknown>)
      : null;
    if (!afterObj || afterObj.threshold !== threshold) {
      await tx.operationLog.update({
        where: { id: created.id },
        data: {
          diff: {
            before: null,
            after: { ...(afterObj ?? {}), threshold },
          } as Prisma.InputJsonValue,
        },
      });
    }
  });
}
