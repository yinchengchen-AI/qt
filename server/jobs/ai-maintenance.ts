import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/prisma';
import type { JobResult } from './runner';
import { businessDateParts, businessDayStart, businessIsoDate } from '@/lib/shared/business-date';
import { ensureConfigFresh, getConfig } from '@/server/services/system/config';

const DAY_MS = 86_400_000;

type RawMetric = string | number | bigint | Prisma.Decimal | null | undefined;

type DailyUsageAggregateRow = {
  feature: string;
  model: string;
  userId: string;
  callCount: RawMetric;
  successCount: RawMetric;
  cacheHitCount: RawMetric;
  promptTokens: RawMetric;
  completionTokens: RawMetric;
  promptCacheHitTokens: RawMetric;
  reasoningTokens: RawMetric;
  billedPages: RawMetric;
  nonCacheCount: RawMetric;
  nonCacheSuccessCount: RawMetric;
  costEstimate: RawMetric;
  latencySumMs: RawMetric;
  helpfulCount: RawMetric;
  inaccurateCount: RawMetric;
};

/** 计算满足“该日次日 00:00(东八区)严格早于 now - retentionDays 天”的全部已结束业务日。 */
export function getEligibleBusinessDates(
  now: Date,
  retentionDays: number,
  earliestCreatedAt: Date | null
): string[] {
  if (!earliestCreatedAt || !Number.isFinite(retentionDays) || retentionDays <= 0) return [];
  const cutoffMs = now.getTime() - retentionDays * DAY_MS;
  const p = businessDateParts(earliestCreatedAt);
  let cur = businessDayStart(p.year, p.month, p.day);
  const out: string[] = [];
  while (true) {
    const nextDayStart = new Date(cur.getTime() + DAY_MS);
    if (nextDayStart.getTime() >= cutoffMs) break;
    out.push(businessIsoDate(cur));
    cur = nextDayStart;
    if (out.length > 4000) break; // 防御性上限
  }
  return out;
}

/**
 * 先按东八区整天把超期用量明细幂等聚合到 AiUsageDailyStat 再删明细；同时清理 7 天前过期响应缓存。
 * 每批最多 30 天一个事务，每天内严格按 删旧聚合 → 聚合查询 → 写新聚合 → 删当日明细 执行，整批原子提交。
 */
export async function runAiMaintenanceDetailed(
  now = new Date()
): Promise<{ result: JobResult; detail: Record<string, unknown> }> {
  await ensureConfigFresh();
  const retentionDays = getConfig<number>('ai.usageDetailRetentionDays');
  const cacheCutoff = new Date(now.getTime() - 7 * DAY_MS);
  const cache = await prisma.aiResponseCache.deleteMany({
    where: { expiresAt: { lt: cacheCutoff } },
  });

  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const minRow = await prisma.aiUsageLog.findFirst({
    where: { createdAt: { lt: cutoff } },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  const dates = getEligibleBusinessDates(now, retentionDays, minRow?.createdAt ?? null);
  let aggregatedDays = 0;
  let aggregatedRows = 0;
  let deletedUsageRows = 0;

  for (let i = 0; i < dates.length; i += 30) {
    const batch = dates.slice(i, i + 30);
    await prisma.$transaction(
      async (tx) => {
        for (const d of batch) {
          const start = businessDayStart(
            Number(d.slice(0, 4)),
            Number(d.slice(5, 7)),
            Number(d.slice(8, 10))
          );
          const nextStart = new Date(start.getTime() + DAY_MS);

          await tx.aiUsageDailyStat.deleteMany({ where: { date: d } });
          const rows = await tx.$queryRaw<DailyUsageAggregateRow[]>`
            SELECT "feature", "model", "userId",
              COUNT(*) AS "callCount",
              COUNT(*) FILTER (WHERE "status" = 'SUCCESS') AS "successCount",
              COUNT(*) FILTER (WHERE "cacheHit" = true) AS "cacheHitCount",
              COALESCE(SUM("promptTokens"), 0) AS "promptTokens",
              COALESCE(SUM("completionTokens"), 0) AS "completionTokens",
              COALESCE(SUM("promptCacheHitTokens"), 0) AS "promptCacheHitTokens",
              COALESCE(SUM("reasoningTokens"), 0) AS "reasoningTokens",
              COALESCE(SUM("billedPages"), 0) AS "billedPages",
              COUNT(*) FILTER (WHERE "cacheHit" = false) AS "nonCacheCount",
              COUNT(*) FILTER (WHERE "cacheHit" = false AND "status" = 'SUCCESS') AS "nonCacheSuccessCount",
              COALESCE(SUM("costEstimate"), 0) AS "costEstimate",
              COALESCE(SUM("latencyMs"), 0) AS "latencySumMs",
              COUNT(*) FILTER (WHERE "feedback" = 'HELPFUL') AS "helpfulCount",
              COUNT(*) FILTER (WHERE "feedback" = 'INACCURATE') AS "inaccurateCount"
            FROM "AiUsageLog"
            WHERE "createdAt" >= ${start}::timestamptz AND "createdAt" < ${nextStart}::timestamptz
            GROUP BY "feature", "model", "userId"
          `;

          if (rows.length > 0) {
            await tx.aiUsageDailyStat.createMany({
              data: rows.map((r) => ({
                date: d,
                feature: String(r.feature),
                model: String(r.model),
                userId: String(r.userId),
                callCount: Number(r.callCount ?? 0),
                successCount: Number(r.successCount ?? 0),
                cacheHitCount: Number(r.cacheHitCount ?? 0),
                promptTokens: Number(r.promptTokens ?? 0),
                completionTokens: Number(r.completionTokens ?? 0),
                promptCacheHitTokens: Number(r.promptCacheHitTokens ?? 0),
                reasoningTokens: Number(r.reasoningTokens ?? 0),
                billedPages: Number(r.billedPages ?? 0),
                nonCacheCount: Number(r.nonCacheCount ?? 0),
                nonCacheSuccessCount: Number(r.nonCacheSuccessCount ?? 0),
                costEstimate: new Prisma.Decimal(String(r.costEstimate ?? 0)),
                latencySumMs: Number(r.latencySumMs ?? 0),
                helpfulCount: Number(r.helpfulCount ?? 0),
                inaccurateCount: Number(r.inaccurateCount ?? 0),
              })),
            });
            aggregatedRows += rows.length;
          }

          const del = await tx.aiUsageLog.deleteMany({
            where: { createdAt: { gte: start, lt: nextStart } },
          });
          deletedUsageRows += del.count;
          if (rows.length > 0 || del.count > 0) aggregatedDays++;
        }
      },
      { timeout: 120_000 }
    );
  }

  const detail = {
    purgedCacheRows: cache.count,
    aggregatedDays,
    aggregatedRows,
    deletedUsageRows,
    retentionDays,
  };
  return {
    result: {
      job: 'ai-maintenance',
      created: 0,
      scanned: aggregatedRows + cache.count,
      updated: deletedUsageRows,
      durationMs: 0,
    },
    detail,
  };
}

/** 兼容旧 JobResult 入口（durationMs 按实际执行耗时计算）。 */
export async function runAiMaintenance(now = new Date()): Promise<JobResult> {
  const t0 = Date.now();
  const r = await runAiMaintenanceDetailed(now);
  return { ...r.result, durationMs: Date.now() - t0 };
}
