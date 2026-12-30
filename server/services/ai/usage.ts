// AI 用量统计与看板查询 service（权限统一使用 RESOURCE.AI_USAGE）。
//
// 能力:
//   - listAiUsageLogs: 分页明细 + 原 13 字段 summary（同一明细 where，保持旧页兼容）。
//   - getAiUsageDashboard: 明细页 + 日聚合/未覆盖明细零重复零遗漏合并 summary、趋势、维度分摊、预算与关联任务。
//   - exportAiUsageLogs: 按筛选条件导出最多 exportMaxRows() 行 xlsx（AI_USAGE.EXPORT）。
//   - UsageFact / factsFromDailyStats / factsFromUsageLogs / summarizeFacts / buildTrend / groupFacts: 纯函数。
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { SessionUser } from '@/lib/types/session';
import { requirePermission } from '@/server/auth/permissions';
import { RESOURCE, ACTION } from '@/lib/shared/permissions';
import { prisma } from '@/server/db/prisma';
import { SYSTEM_USER_ID, isSystemUser } from '@/lib/shared/system';
import { aiFeatureLabel } from '@/lib/shared/ai-feature';
import {
  businessDateParts,
  businessDayStart,
  businessIsoDate,
  startOfBusinessDay,
} from '@/lib/shared/business-date';
import { ensureConfigFresh } from '@/server/services/system/config';
import { getMonthlyBudgetStatus, type BudgetStatus } from '@/server/services/ai/budget';
import { exportMaxRows, exportToXlsx, type ExcelColumn } from '@/server/services/export/excel';
import { exportFileTimestamp } from '@/lib/shared/date-range';
import { formatDateTime } from '@/lib/shared/format';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 2000;
const SUBSET_DETAIL_NOTE =
  '按状态/缓存命中/反馈筛选时，汇总、趋势与分摊基于现存调用明细计算；超出明细保留期已清理的历史不纳入子集统计。';
const MERGE_DETAIL_NOTE =
  '部分早期调用明细已超出保留期清理，上方汇总与趋势包含完整历史聚合，下方明细仅展示现存记录';

/** 主路由与导出路由共用的筛选 query schema（cacheHit 字符串在路由层转 boolean）。 */
export const aiUsageFilterSchema = z.object({
  feature: z.string().optional(),
  model: z.string().trim().max(100).optional(),
  userId: z.string().trim().max(64).optional(),
  status: z.enum(['SUCCESS', 'FAILURE']).optional(),
  cacheHit: z.enum(['true', 'false']).optional(),
  feedback: z.enum(['HELPFUL', 'INACCURATE']).optional(),
  userKeyword: z.string().trim().min(1).max(50).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

export type AiUsageQuery = {
  page: number;
  pageSize: number;
  feature?: string;
  model?: string;
  userId?: string;
  status?: 'SUCCESS' | 'FAILURE';
  cacheHit?: boolean;
  feedback?: 'HELPFUL' | 'INACCURATE';
  /** 姓名/工号模糊匹配, 解析成 userId 列表后过滤 */
  userKeyword?: string;
  from?: Date;
  to?: Date;
};

export type AiUsageRow = {
  id: string;
  feature: string;
  userId: string;
  userName: string;
  userEmployeeNo: string;
  model: string;
  requestedModel: string | null;
  cacheHit: boolean;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  feedback: string | null;
  feedbackAt?: string | null;
  /** USD, 估算口径 (见 ai-client.ts 单价常量); 缓存命中/失败为 null */
  costEstimate: number | null;
  latencyMs: number;
  status: 'SUCCESS' | 'FAILURE';
  errorMessage: string | null;
  requestId: string | null;
  createdAt: string;
};

export type AiUsageSummary = {
  totalCalls: number;
  cacheHitCount: number;
  /** 0-100 整数百分比; 无数据为 0 */
  cacheHitRate: number;
  failureCount: number;
  promptTokens: number;
  completionTokens: number;
  /** USD 合计 (6 位小数) */
  costEstimate: number;
  avgLatencyMs: number;
  billedPages: number;
  promptCacheHitTokens: number;
  nonCacheSuccessRate: number;
  helpfulCount: number;
  inaccurateCount: number;
};

export type AiUsagePage = {
  list: AiUsageRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: AiUsageSummary;
};

export type UsageFact = {
  date: string;
  feature: string;
  model: string;
  userId: string;
  callCount: number;
  successCount: number;
  cacheHitCount: number;
  nonCacheCount: number;
  nonCacheSuccessCount: number;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  costEstimate: number;
  latencySumMs: number;
  helpfulCount: number;
  inaccurateCount: number;
};

export type UsageTrendPoint = {
  date: string;
  callCount: number;
  successCount: number;
  cacheHitCount: number;
  costEstimate: number;
  tokens: number;
};

export type UsageBreakdownItem = {
  key: string;
  label: string;
  callCount: number;
  successRate: number;
  cacheHitRate: number;
  tokens: number;
  costEstimate: number;
  costShare: number;
  avgLatencyMs: number;
  helpfulCount: number;
  inaccurateCount: number;
};

export type AiUsageTaskSummary = {
  id: string;
  status: string;
  kind: string;
  stage: string | null;
  entityType: string | null;
  entityId: string | null;
};

export type AiUsageDashboardRow = AiUsageRow & {
  task: AiUsageTaskSummary | null;
};

export type AiUsageDashboardResult = {
  list: AiUsageDashboardRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: AiUsageSummary;
  trend: UsageTrendPoint[];
  byFeature: UsageBreakdownItem[];
  byUser: UsageBreakdownItem[];
  byModel: UsageBreakdownItem[];
  budget: BudgetStatus;
  partialDetailNote: string | null;
};

type DailyStatLike = {
  date: string;
  feature: string;
  model: string;
  userId: string;
  callCount: number;
  successCount: number;
  cacheHitCount: number;
  nonCacheCount: number;
  nonCacheSuccessCount: number;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  costEstimate: unknown;
  latencySumMs: number;
  helpfulCount: number;
  inaccurateCount: number;
};

type UsageLogFactRow = {
  createdAt: Date;
  feature: string;
  model: string;
  userId: string;
  status: string;
  cacheHit: boolean;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  costEstimate: unknown;
  latencyMs: number;
  feedback: string | null;
};

type UsageFactsFilter = {
  feature?: string;
  status?: string;
  cacheHit?: boolean;
  feedback?: string;
  userIds?: string[];
  model?: string;
};

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

export function factsFromDailyStats(rows: DailyStatLike[]): UsageFact[] {
  return rows.map((r) => ({
    date: r.date,
    feature: r.feature,
    model: r.model,
    userId: r.userId,
    callCount: r.callCount,
    successCount: r.successCount,
    cacheHitCount: r.cacheHitCount,
    nonCacheCount: r.nonCacheCount,
    nonCacheSuccessCount: r.nonCacheSuccessCount,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    promptCacheHitTokens: r.promptCacheHitTokens,
    reasoningTokens: r.reasoningTokens,
    billedPages: r.billedPages,
    costEstimate: Number(r.costEstimate),
    latencySumMs: r.latencySumMs,
    helpfulCount: r.helpfulCount,
    inaccurateCount: r.inaccurateCount,
  }));
}

export function factsFromUsageLogs(rows: UsageLogFactRow[]): UsageFact[] {
  const buckets = new Map<string, UsageFact>();
  for (const r of rows) {
    const date = businessIsoDate(r.createdAt);
    const key = JSON.stringify([date, r.feature, r.model, r.userId]);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        date,
        feature: r.feature,
        model: r.model,
        userId: r.userId,
        callCount: 0,
        successCount: 0,
        cacheHitCount: 0,
        nonCacheCount: 0,
        nonCacheSuccessCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        promptCacheHitTokens: 0,
        reasoningTokens: 0,
        billedPages: 0,
        costEstimate: 0,
        latencySumMs: 0,
        helpfulCount: 0,
        inaccurateCount: 0,
      };
      buckets.set(key, bucket);
    }
    bucket.callCount += 1;
    bucket.successCount += r.status === 'SUCCESS' ? 1 : 0;
    bucket.cacheHitCount += r.cacheHit ? 1 : 0;
    bucket.nonCacheCount += r.cacheHit ? 0 : 1;
    bucket.nonCacheSuccessCount += !r.cacheHit && r.status === 'SUCCESS' ? 1 : 0;
    bucket.promptTokens += r.promptTokens;
    bucket.completionTokens += r.completionTokens;
    bucket.promptCacheHitTokens += r.promptCacheHitTokens;
    bucket.reasoningTokens += r.reasoningTokens;
    bucket.billedPages += r.billedPages;
    bucket.costEstimate += r.costEstimate != null ? Number(r.costEstimate) : 0;
    bucket.latencySumMs += r.latencyMs;
    bucket.helpfulCount += r.feedback === 'HELPFUL' ? 1 : 0;
    bucket.inaccurateCount += r.feedback === 'INACCURATE' ? 1 : 0;
  }
  return Array.from(buckets.values(), (b) => ({ ...b, costEstimate: round6(b.costEstimate) }));
}

export function summarizeFacts(facts: UsageFact[]): AiUsageSummary {
  let totalCalls = 0;
  let cacheHitCount = 0;
  let nonCacheCount = 0;
  let nonCacheSuccessCount = 0;
  let failureCount = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let billedPages = 0;
  let promptCacheHitTokens = 0;
  let cost = 0;
  let latencySum = 0;
  let helpfulCount = 0;
  let inaccurateCount = 0;

  for (const f of facts) {
    totalCalls += f.callCount;
    cacheHitCount += f.cacheHitCount;
    nonCacheCount += f.nonCacheCount;
    nonCacheSuccessCount += f.nonCacheSuccessCount;
    failureCount += f.callCount - f.successCount;
    promptTokens += f.promptTokens;
    completionTokens += f.completionTokens;
    billedPages += f.billedPages;
    promptCacheHitTokens += f.promptCacheHitTokens;
    cost += f.costEstimate;
    latencySum += f.latencySumMs;
    helpfulCount += f.helpfulCount;
    inaccurateCount += f.inaccurateCount;
  }

  return {
    totalCalls,
    cacheHitCount,
    cacheHitRate: totalCalls > 0 ? Math.round((cacheHitCount / totalCalls) * 100) : 0,
    failureCount,
    promptTokens,
    completionTokens,
    costEstimate: round6(cost),
    avgLatencyMs: totalCalls > 0 ? Math.round(latencySum / totalCalls) : 0,
    billedPages,
    promptCacheHitTokens,
    nonCacheSuccessRate: nonCacheCount > 0 ? Math.round((nonCacheSuccessCount / nonCacheCount) * 100) : 0,
    helpfulCount,
    inaccurateCount,
  };
}

export function buildTrend(facts: UsageFact[], allDates: string[]): UsageTrendPoint[] {
  const byDate = new Map<string, { callCount: number; successCount: number; cacheHitCount: number; cost: number; tokens: number }>();
  for (const f of facts) {
    const cur = byDate.get(f.date) ?? { callCount: 0, successCount: 0, cacheHitCount: 0, cost: 0, tokens: 0 };
    cur.callCount += f.callCount;
    cur.successCount += f.successCount;
    cur.cacheHitCount += f.cacheHitCount;
    cur.cost += f.costEstimate;
    cur.tokens += f.promptTokens + f.completionTokens;
    byDate.set(f.date, cur);
  }
  return allDates.map((date) => {
    const cur = byDate.get(date);
    return {
      date,
      callCount: cur?.callCount ?? 0,
      successCount: cur?.successCount ?? 0,
      cacheHitCount: cur?.cacheHitCount ?? 0,
      costEstimate: round6(cur?.cost ?? 0),
      tokens: cur?.tokens ?? 0,
    };
  });
}

export function groupFacts(
  facts: UsageFact[],
  dimension: 'feature' | 'user' | 'model',
  userNameMap?: Map<string, { name: string; employeeNo: string }>,
): UsageBreakdownItem[] {
  type Bucket = {
    key: string;
    callCount: number;
    successCount: number;
    cacheHitCount: number;
    promptTokens: number;
    completionTokens: number;
    latencySumMs: number;
    cost: number;
    helpfulCount: number;
    inaccurateCount: number;
  };
  const buckets = new Map<string, Bucket>();
  for (const f of facts) {
    const key = dimension === 'feature' ? f.feature : dimension === 'user' ? f.userId : f.model;
    let b = buckets.get(key);
    if (!b) {
      b = { key, callCount: 0, successCount: 0, cacheHitCount: 0, promptTokens: 0, completionTokens: 0, latencySumMs: 0, cost: 0, helpfulCount: 0, inaccurateCount: 0 };
      buckets.set(key, b);
    }
    b.callCount += f.callCount;
    b.successCount += f.successCount;
    b.cacheHitCount += f.cacheHitCount;
    b.promptTokens += f.promptTokens;
    b.completionTokens += f.completionTokens;
    b.latencySumMs += f.latencySumMs;
    b.cost += f.costEstimate;
    b.helpfulCount += f.helpfulCount;
    b.inaccurateCount += f.inaccurateCount;
  }

  const partial = Array.from(buckets.values(), (b) => ({
    key: b.key,
    callCount: b.callCount,
    successRate: b.callCount > 0 ? Math.round((b.successCount / b.callCount) * 100) : 0,
    cacheHitRate: b.callCount > 0 ? Math.round((b.cacheHitCount / b.callCount) * 100) : 0,
    tokens: b.promptTokens + b.completionTokens,
    costEstimate: round6(b.cost),
    avgLatencyMs: b.callCount > 0 ? Math.round(b.latencySumMs / b.callCount) : 0,
    helpfulCount: b.helpfulCount,
    inaccurateCount: b.inaccurateCount,
  }));
  const totalCost = partial.reduce((sum, item) => sum + item.costEstimate, 0);

  const items: UsageBreakdownItem[] = partial.map((item) => {
    const label =
      dimension === 'feature'
        ? aiFeatureLabel(item.key)
        : dimension === 'model'
          ? item.key
          : isSystemUser(item.key) || item.key === SYSTEM_USER_ID
            ? '系统'
            : (userNameMap?.get(item.key)?.name ?? item.key);
    return {
      ...item,
      label,
      costShare: totalCost > 0 ? Math.round((item.costEstimate / totalCost) * 1000) / 10 : 0,
    };
  });

  return items.sort(
    (a, b) =>
      b.costEstimate - a.costEstimate ||
      b.callCount - a.callCount ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

/** 纯函数: 查询参数 -> Prisma where (userKeyword 已在外层解析成 userIds 后并入)。导出供单测断言 */
export function buildAiUsageWhere(
  p: Omit<AiUsageQuery, 'page' | 'pageSize' | 'userKeyword'> & { userIds?: string[] },
): Prisma.AiUsageLogWhereInput {
  const effectiveUserIds = p.userIds !== undefined ? p.userIds : p.userId ? [p.userId] : undefined;
  return {
    ...(p.feature ? { feature: p.feature } : {}),
    ...(p.model ? { model: p.model } : {}),
    ...(p.status ? { status: p.status } : {}),
    ...(p.cacheHit === undefined ? {} : { cacheHit: p.cacheHit }),
    ...(p.feedback ? { feedback: p.feedback } : {}),
    ...(effectiveUserIds !== undefined ? { userId: { in: effectiveUserIds } } : {}),
    ...(p.from || p.to
      ? {
          createdAt: {
            ...(p.from ? { gte: p.from } : {}),
            ...(p.to ? { lte: p.to } : {}),
          },
        }
      : {}),
  };
}

const ROW_SELECT = {
  id: true,
  feature: true,
  userId: true,
  model: true,
  requestedModel: true,
  cacheHit: true,
  promptTokens: true,
  completionTokens: true,
  promptCacheHitTokens: true,
  reasoningTokens: true,
  billedPages: true,
  feedback: true,
  feedbackAt: true,
  costEstimate: true,
  latencyMs: true,
  status: true,
  errorMessage: true,
  requestId: true,
  createdAt: true,
} satisfies Prisma.AiUsageLogSelect;

const USAGE_FACT_SELECT = {
  createdAt: true,
  feature: true,
  model: true,
  userId: true,
  status: true,
  cacheHit: true,
  promptTokens: true,
  completionTokens: true,
  promptCacheHitTokens: true,
  reasoningTokens: true,
  billedPages: true,
  costEstimate: true,
  latencyMs: true,
  feedback: true,
} satisfies Prisma.AiUsageLogSelect;

/** userKeyword (姓名/工号 contains) -> userId 列表; 无命中返回空数组 (外层会得到空结果) */
async function resolveUserIds(keyword: string): Promise<string[]> {
  const contains = { contains: keyword, mode: 'insensitive' as const };
  const users = await prisma.user.findMany({
    where: { OR: [{ name: contains }, { employeeNo: contains }] },
    select: { id: true },
    take: 200,
  });
  return users.map((u) => u.id);
}

async function resolveKeywordUserIds(keyword: string): Promise<string[]> {
  const ids = await resolveUserIds(keyword);
  return ids.length > 0 ? ids : ['__no_match__']; // 短路: 保证空结果而不是误放行全量
}

/** 分页或导出明细行查询 + 操作人补名 + Decimal/Date 序列化（不算 summary 聚合）。 */
async function queryUsageRows(
  where: Prisma.AiUsageLogWhereInput,
  pagination?: { skip: number; take: number },
): Promise<{ list: AiUsageRow[]; total: number }> {
  const [list, count] = await Promise.all([
    prisma.aiUsageLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(pagination ? { skip: pagination.skip, take: pagination.take } : { take: exportMaxRows() }),
      select: ROW_SELECT,
    }),
    pagination ? prisma.aiUsageLog.count({ where }) : Promise.resolve(null),
  ]);

  const humanIds = Array.from(new Set(list.map((r) => r.userId))).filter((id) => !isSystemUser(id));
  const users =
    humanIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: humanIds } },
          select: { id: true, name: true, employeeNo: true },
        })
      : [];
  const userMap = new Map(users.map((u) => [u.id, u]));

  const rows: AiUsageRow[] = list.map((r) => {
    const u = userMap.get(r.userId);
    const system = isSystemUser(r.userId) || r.userId === SYSTEM_USER_ID;
    return {
      ...r,
      userName: system ? '系统' : (u?.name ?? r.userId),
      userEmployeeNo: system ? 'SYSTEM' : (u?.employeeNo ?? ''),
      costEstimate: r.costEstimate === null ? null : Number(r.costEstimate),
      status: (r.status === 'FAILURE' ? 'FAILURE' : 'SUCCESS') as AiUsageRow['status'],
      createdAt: r.createdAt.toISOString(),
      feedbackAt: r.feedbackAt ? r.feedbackAt.toISOString() : null,
    };
  });

  return { list: rows, total: count ?? rows.length };
}

export async function listAiUsageLogs(user: SessionUser, p: AiUsageQuery): Promise<AiUsagePage> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ);

  let userIds: string[] | undefined;
  if (p.userKeyword) userIds = await resolveKeywordUserIds(p.userKeyword);
  const where = buildAiUsageWhere({ ...p, ...(userIds !== undefined ? { userIds } : {}) });

  const [{ list, total }, agg, cacheHitCount, failureCount, nonCacheCount, nonCacheSuccessCount, helpfulCount, inaccurateCount] = await Promise.all([
    queryUsageRows(where, { skip: (p.page - 1) * p.pageSize, take: p.pageSize }),
    prisma.aiUsageLog.aggregate({
      where,
      _sum: { promptTokens: true, completionTokens: true, promptCacheHitTokens: true, billedPages: true, costEstimate: true },
      _avg: { latencyMs: true },
    }),
    prisma.aiUsageLog.count({ where: { ...where, cacheHit: true } }),
    prisma.aiUsageLog.count({ where: { ...where, status: 'FAILURE' } }),
    prisma.aiUsageLog.count({ where: { ...where, cacheHit: false } }),
    prisma.aiUsageLog.count({ where: { ...where, cacheHit: false, status: 'SUCCESS' } }),
    prisma.aiUsageLog.count({ where: { ...where, feedback: 'HELPFUL' } }),
    prisma.aiUsageLog.count({ where: { ...where, feedback: 'INACCURATE' } }),
  ]);

  return {
    list,
    total,
    page: p.page,
    pageSize: p.pageSize,
    summary: {
      totalCalls: total,
      cacheHitCount,
      cacheHitRate: total > 0 ? Math.round((cacheHitCount / total) * 100) : 0,
      failureCount,
      promptTokens: agg._sum.promptTokens ?? 0,
      completionTokens: agg._sum.completionTokens ?? 0,
      costEstimate: agg._sum.costEstimate === null ? 0 : Number(agg._sum.costEstimate),
      avgLatencyMs: Math.round(agg._avg.latencyMs ?? 0),
      billedPages: agg._sum.billedPages ?? 0,
      promptCacheHitTokens: agg._sum.promptCacheHitTokens ?? 0,
      nonCacheSuccessRate: nonCacheCount > 0 ? Math.round((nonCacheSuccessCount / nonCacheCount) * 100) : 0,
      helpfulCount,
      inaccurateCount,
    },
  };
}

function listAllDates(rangeFrom: Date, rangeTo: Date): string[] {
  const allDates: string[] = [];
  let cursor = startOfBusinessDay(rangeFrom);
  const lastIso = businessIsoDate(rangeTo);
  while (allDates.length < MAX_RANGE_DAYS && businessIsoDate(cursor) <= lastIso) {
    allDates.push(businessIsoDate(cursor));
    cursor = new Date(cursor.getTime() + DAY_MS);
  }
  return allDates;
}

function dayRangeCondition(iso: string): Prisma.AiUsageLogWhereInput {
  const start = businessDayStart(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));
  return { createdAt: { gte: start, lt: new Date(start.getTime() + DAY_MS) } };
}

/**
 * 合并口径核心：
 * - 子集筛选（status/cacheHit/feedback 任一存在）：只查现存明细，避免把整组日表混入子集；
 * - 全量合并：coveredDates 由不带业务过滤的 distinct date 决定。已覆盖日只取日表，未覆盖过去日只取明细，今天永远只取明细。
 */
export async function fetchFactsForRange(
  rangeFrom: Date,
  rangeTo: Date,
  filter: UsageFactsFilter,
): Promise<{ facts: UsageFact[]; allDates: string[]; partialDetailNote: string | null }> {
  const allDates = listAllDates(rangeFrom, rangeTo);

  if (filter.status !== undefined || filter.cacheHit !== undefined || filter.feedback !== undefined) {
    const logRows = await prisma.aiUsageLog.findMany({
      where: {
        createdAt: { gte: rangeFrom, lte: rangeTo },
        ...(filter.feature ? { feature: filter.feature } : {}),
        ...(filter.model ? { model: filter.model } : {}),
        ...(filter.status !== undefined ? { status: filter.status } : {}),
        ...(filter.cacheHit !== undefined ? { cacheHit: filter.cacheHit } : {}),
        ...(filter.feedback !== undefined ? { feedback: filter.feedback } : {}),
        ...(filter.userIds !== undefined ? { userId: { in: filter.userIds } } : {}),
      },
      select: USAGE_FACT_SELECT,
      take: 200_000,
    });
    return { facts: factsFromUsageLogs(logRows), allDates, partialDetailNote: SUBSET_DETAIL_NOTE };
  }

  const todayStr = businessIsoDate(new Date());
  const pastDates = allDates.filter((d) => d < todayStr);
  const includeToday = allDates.includes(todayStr);

  const coveredRows =
    pastDates.length > 0
      ? await prisma.aiUsageDailyStat.findMany({
          where: { date: { in: pastDates } },
          select: { date: true },
          distinct: ['date'],
        })
      : [];
  const coveredSet = new Set(coveredRows.map((r) => r.date));
  const uncoveredDates = pastDates.filter((d) => !coveredSet.has(d));
  const detailDates = [...uncoveredDates, ...(includeToday ? [todayStr] : [])];

  const dailyWhere: Prisma.AiUsageDailyStatWhereInput = {
    date: { in: pastDates },
    ...(filter.feature ? { feature: filter.feature } : {}),
    ...(filter.userIds !== undefined ? { userId: { in: filter.userIds } } : {}),
    ...(filter.model ? { model: filter.model } : {}),
  };
  const detailBusinessWhere: Prisma.AiUsageLogWhereInput = {
    ...(filter.feature ? { feature: filter.feature } : {}),
    ...(filter.model ? { model: filter.model } : {}),
    ...(filter.userIds !== undefined ? { userId: { in: filter.userIds } } : {}),
  };

  const [dailyRows, detailLogRows, earliestDetail] = await Promise.all([
    pastDates.length > 0
      ? prisma.aiUsageDailyStat.findMany({ where: dailyWhere })
      : Promise.resolve([]),
    detailDates.length > 0
      ? prisma.aiUsageLog.findMany({
          where: { AND: [{ OR: detailDates.map(dayRangeCondition) }, detailBusinessWhere] },
          select: USAGE_FACT_SELECT,
        })
      : Promise.resolve([]),
    prisma.aiUsageLog.findFirst({
      where: {},
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
  ]);

  const facts = [...factsFromDailyStats(dailyRows), ...factsFromUsageLogs(detailLogRows)];
  const partialDetailNote =
    coveredSet.size > 0 && (!earliestDetail || rangeFrom.getTime() < earliestDetail.createdAt.getTime())
      ? MERGE_DETAIL_NOTE
      : null;
  return { facts, allDates, partialDetailNote };
}

export async function getAiUsageDashboard(
  user: SessionUser,
  p: AiUsageQuery & { model?: string; userId?: string },
): Promise<AiUsageDashboardResult> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ);
  await ensureConfigFresh();

  const now = new Date();
  const monthParts = businessDateParts(now);
  const defaultFrom = businessDayStart(monthParts.year, monthParts.month, 1);
  const rangeFrom = startOfBusinessDay(p.from ?? defaultFrom);
  const rangeTo = p.to ?? now;

  let userIds: string[] | undefined;
  if (p.userId) {
    userIds = [p.userId];
  } else if (p.userKeyword) {
    userIds = await resolveKeywordUserIds(p.userKeyword);
  }

  const listWhere = buildAiUsageWhere({
    ...p,
    ...(userIds !== undefined ? { userIds } : {}),
    from: rangeFrom,
    to: rangeTo,
  });
  const factsFilter: UsageFactsFilter = {
    ...(p.feature ? { feature: p.feature } : {}),
    ...(p.status !== undefined ? { status: p.status } : {}),
    ...(p.cacheHit !== undefined ? { cacheHit: p.cacheHit } : {}),
    ...(p.feedback !== undefined ? { feedback: p.feedback } : {}),
    ...(userIds !== undefined ? { userIds } : {}),
    ...(p.model ? { model: p.model } : {}),
  };

  const [pageResult, factResult, budget] = await Promise.all([
    queryUsageRows(listWhere, { skip: (p.page - 1) * p.pageSize, take: p.pageSize }),
    fetchFactsForRange(rangeFrom, rangeTo, factsFilter),
    getMonthlyBudgetStatus(),
  ]);

  const { facts, allDates, partialDetailNote } = factResult;
  const ids = pageResult.list.map((row) => row.id);
  const factHumanIds = Array.from(new Set(facts.map((f) => f.userId))).filter(
    (id) => !isSystemUser(id) && id !== SYSTEM_USER_ID,
  );

  const [tasks, nameUsers] = await Promise.all([
    ids.length > 0
      ? prisma.aiTask.findMany({
          where: { usageLogId: { in: ids } },
          select: {
            id: true,
            status: true,
            kind: true,
            stage: true,
            entityType: true,
            entityId: true,
            usageLogId: true,
          },
        })
      : Promise.resolve([]),
    factHumanIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: factHumanIds } },
          select: { id: true, name: true, employeeNo: true },
        })
      : Promise.resolve([]),
  ]);

  const taskMap = new Map<string, AiUsageTaskSummary>();
  for (const t of tasks) {
    if (!t.usageLogId || taskMap.has(t.usageLogId)) continue;
    taskMap.set(t.usageLogId, {
      id: t.id,
      status: t.status,
      kind: t.kind,
      stage: t.stage,
      entityType: t.entityType,
      entityId: t.entityId,
    });
  }
  const userNameMap = new Map(nameUsers.map((u) => [u.id, { name: u.name, employeeNo: u.employeeNo }]));
  const list: AiUsageDashboardRow[] = pageResult.list.map((row) => ({
    ...row,
    task: taskMap.get(row.id) ?? null,
  }));

  return {
    list,
    total: pageResult.total,
    page: p.page,
    pageSize: p.pageSize,
    summary: summarizeFacts(facts),
    trend: buildTrend(facts, allDates),
    byFeature: groupFacts(facts, 'feature'),
    byUser: groupFacts(facts, 'user', userNameMap),
    byModel: groupFacts(facts, 'model'),
    budget,
    partialDetailNote,
  };
}

export async function exportAiUsageLogs(
  user: SessionUser,
  p: AiUsageQuery & { model?: string },
): Promise<{ buffer: Uint8Array; fileName: string }> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.EXPORT);

  let userIds: string[] | undefined;
  if (p.userKeyword) userIds = await resolveKeywordUserIds(p.userKeyword);
  const where = buildAiUsageWhere({ ...p, ...(userIds !== undefined ? { userIds } : {}) });
  const { list } = await queryUsageRows(where);

  const exportRows = list.map((r) => ({
    createdAt: formatDateTime(r.createdAt),
    featureLabel: aiFeatureLabel(r.feature),
    feature: r.feature,
    model: r.model,
    requestedModel: r.requestedModel ?? '',
    userName: r.userName,
    userEmployeeNo: r.userEmployeeNo,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    totalTokens: r.promptTokens + r.completionTokens,
    promptCacheHitTokens: r.promptCacheHitTokens,
    reasoningTokens: r.reasoningTokens,
    billedPages: r.billedPages,
    cacheHit: r.cacheHit ? '是' : '否',
    status: r.status === 'SUCCESS' ? '成功' : '失败',
    costEstimate: r.costEstimate,
    latencyMs: r.latencyMs,
    feedback: r.feedback === 'HELPFUL' ? '有帮助' : r.feedback === 'INACCURATE' ? '不准确' : '',
    feedbackAt: r.feedbackAt ? formatDateTime(r.feedbackAt) : '',
    requestId: r.requestId ?? '',
    errorMessage: r.errorMessage ?? '',
  }));
  type ExportRow = (typeof exportRows)[number];
  const columns: Array<ExcelColumn<ExportRow>> = [
    { header: '时间', key: 'createdAt', width: 20 },
    { header: '功能', key: 'featureLabel', width: 24 },
    { header: '功能代码', key: 'feature', width: 26 },
    { header: '模型', key: 'model', width: 20 },
    { header: '请求模型', key: 'requestedModel', width: 20 },
    { header: '操作人', key: 'userName', width: 16 },
    { header: '工号', key: 'userEmployeeNo', width: 14 },
    { header: '输入 Tokens', key: 'promptTokens', width: 14 },
    { header: '输出 Tokens', key: 'completionTokens', width: 14 },
    { header: '总 Tokens', key: 'totalTokens', width: 14 },
    { header: '缓存命中 Tokens', key: 'promptCacheHitTokens', width: 16 },
    { header: '推理 Tokens', key: 'reasoningTokens', width: 14 },
    { header: '识别页数', key: 'billedPages', width: 12 },
    { header: '缓存命中', key: 'cacheHit', width: 10 },
    { header: '状态', key: 'status', width: 10 },
    { header: '估算成本(USD)', key: 'costEstimate', width: 16 },
    { header: '耗时(ms)', key: 'latencyMs', width: 12 },
    { header: '用户反馈', key: 'feedback', width: 12 },
    { header: '反馈时间', key: 'feedbackAt', width: 20 },
    { header: '请求 ID', key: 'requestId', width: 28 },
    { header: '错误信息', key: 'errorMessage', width: 40 },
  ];

  const xlsx = await exportToXlsx(exportRows, columns);
  return {
    buffer: new Uint8Array(xlsx),
    fileName: `AI用量明细_${exportFileTimestamp()}.xlsx`,
  };
}
