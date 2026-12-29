import { prisma } from "@/server/db/prisma";
import type { JobResult } from "./runner";

const DAY_MS = 86_400_000;

/** 清理过期结果缓存与超期用量明细；不动本地有效 OCR 文本和 AiTask 业务追溯。 */
export async function runAiMaintenance(now = new Date()): Promise<JobResult> {
  const startedAt = Date.now();
  const cacheCutoff = new Date(now.getTime() - 7 * DAY_MS);
  const usageCutoff = new Date(now.getTime() - 180 * DAY_MS);
  const cache = await prisma.aiResponseCache.deleteMany({
    where: { expiresAt: { lt: cacheCutoff } }
  });
  const logs = await prisma.aiUsageLog.deleteMany({
    where: { createdAt: { lt: usageCutoff } }
  });
  return {
    job: "ai-maintenance",
    created: 0,
    scanned: cache.count + logs.count,
    durationMs: Date.now() - startedAt
  };
}
