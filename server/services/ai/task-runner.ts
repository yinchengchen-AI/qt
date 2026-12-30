import { Prisma, type AiTask } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export type AiTaskKind = "CONTRACT_PREFILL" | "CONTRACT_REVIEW";
export type ScenarioTaskOutput = { result: unknown; usageLogId?: string | null; inputFingerprint?: string };
export type AiTaskHandler = (task: AiTask) => Promise<ScenarioTaskOutput>;

const LEASE_MS = 5 * 60 * 1000;
let registeredHandler: AiTaskHandler | null = null;

export function registerAiTaskHandler(handler: AiTaskHandler): void {
  registeredHandler = handler;
}

export type EnqueueRowInput = {
  kind: AiTaskKind;
  userId: string;
  cacheScope: string;
  inputFingerprint: string;
  activeKey: string;
  entityType?: string;
  entityId?: string;
  attachmentId?: string;
  mode?: string;
  options?: Record<string, unknown>;
  hourlyLimit: number;
  force?: boolean;
  reuseCompleted?: boolean;
};

export async function enqueueTaskRow(input: EnqueueRowInput): Promise<{ task: AiTask; reused: boolean }> {
  const activeSame = await prisma.aiTask.findFirst({ where: { dedupeKey: input.activeKey } });
  if (activeSame) return { task: activeSame, reused: true };
  if (input.reuseCompleted !== false && !input.force) {
    const completed = await prisma.aiTask.findFirst({
      where: {
        kind: input.kind,
        requestedById: input.userId,
        status: "SUCCEEDED",
        inputFingerprint: input.inputFingerprint,
        cacheScope: input.cacheScope
      },
      orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }]
    });
    if (completed) return { task: completed, reused: true };
  }
  const now = Date.now();
  const userActive = await prisma.aiTask.count({
    where: { requestedById: input.userId, status: { in: ["PENDING", "RUNNING"] } }
  });
  if (userActive >= 2) {
    throw new ApiError(ERROR_CODES.CONFLICT, "你有 2 个 AI 任务正在处理，请等待完成后再提交", 429);
  }
  const hourly = await prisma.aiTask.count({
    where: { requestedById: input.userId, kind: input.kind, createdAt: { gte: new Date(now - 60 * 60 * 1000) } }
  });
  if (hourly >= input.hourlyLimit) {
    throw new ApiError(ERROR_CODES.CONFLICT, `AI 任务触发过于频繁（每小时上限 ${input.hourlyLimit} 次），请稍后再试`, 429);
  }
  if (input.force) {
    const recentForce = await prisma.aiTask.findFirst({
      where: {
        requestedById: input.userId,
        kind: input.kind,
        entityId: input.entityId ?? null,
        attachmentId: input.attachmentId ?? null,
        createdAt: { gte: new Date(now - 10_000) }
      },
      select: { id: true }
    });
    if (recentForce) throw new ApiError(ERROR_CODES.CONFLICT, "操作过于频繁，请 10 秒后再重试", 429);
  }
  try {
    const task = await prisma.aiTask.create({
      data: {
        kind: input.kind,
        status: "PENDING",
        stage: "QUEUED",
        dedupeKey: input.activeKey,
        inputFingerprint: input.inputFingerprint,
        cacheScope: input.cacheScope,
        requestedById: input.userId,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        attachmentId: input.attachmentId ?? null,
        mode: input.mode ?? null,
        options: (input.options ?? {}) as Prisma.InputJsonValue,
        maxAttempts: 2,
        runAfter: new Date()
      }
    });
    return { task, reused: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const raced = await prisma.aiTask.findUnique({ where: { dedupeKey: input.activeKey } });
      if (raced) return { task: raced, reused: true };
    }
    throw e;
  }
}

async function claimRunnableTasks(limit: number): Promise<AiTask[]> {
  if (limit <= 0) return [];
  return prisma.$queryRaw<AiTask[]>`
    WITH candidates AS (
      SELECT id
      FROM "AiTask"
      WHERE ("status" = 'PENDING' AND "runAfter" <= NOW())
         OR ("status" = 'RUNNING' AND "leaseUntil" IS NOT NULL AND "leaseUntil" < NOW())
      ORDER BY "createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "AiTask" AS t
    SET "status" = 'RUNNING',
        "stage" = 'RUNNING',
        "attemptCount" = t."attemptCount" + 1,
        "leaseUntil" = NOW() + INTERVAL '5 minutes',
        "startedAt" = COALESCE(t."startedAt", NOW()),
        "updatedAt" = NOW()
    FROM candidates c
    WHERE t.id = c.id
    RETURNING t.*
  `;
}

function errorInfo(e: unknown): { code: string; message: string; retryable: boolean; retryAfterMs?: number } {
  const obj = e as { aiCode?: unknown; errorCode?: unknown; retryable?: unknown; retryAfterMs?: unknown; message?: unknown; status?: unknown } | null;
  const code = typeof obj?.aiCode === "string" ? obj.aiCode : typeof obj?.errorCode === "string" ? obj.errorCode : "AI_TASK_FAILED";
  const isApiError = e instanceof ApiError;
  const rawMessage = typeof obj?.message === "string" ? obj.message : "";
  const message = isApiError || obj?.aiCode ? (rawMessage || "AI 服务调用失败") : "AI 处理失败，请稍后重试";
  const info: { code: string; message: string; retryable: boolean; retryAfterMs?: number } = {
    code,
    message: message.slice(0, 300),
    retryable: Boolean(obj?.retryable)
  };
  if (typeof obj?.retryAfterMs === "number" && Number.isFinite(obj.retryAfterMs)) info.retryAfterMs = obj.retryAfterMs;
  if (code === "AI_BUDGET_EXCEEDED" || code === "BUDGET_EXCEEDED") info.retryable = false;
  return info;
}

export async function runClaimedAiTask(task: AiTask, handlerOverride?: AiTaskHandler): Promise<"SUCCEEDED" | "RETRIED" | "FAILED"> {
  const handler = handlerOverride ?? registeredHandler;
  if (!handler) throw new Error("AI 任务处理器未注册");
  const attemptNo = task.attemptCount;
  const heartbeat = setInterval(() => {
    void prisma.aiTask.updateMany({
      where: { id: task.id, status: "RUNNING", attemptCount: attemptNo },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS) }
    }).catch(() => {});
  }, 45_000);
  heartbeat.unref?.();
  try {
    if (attemptNo > task.maxAttempts) {
      const info = { code: "MAX_ATTEMPTS_EXCEEDED", message: "AI 任务多次尝试仍未完成，请稍后重新发起", retryable: false };
      await finishFailure(task, attemptNo, info, false);
      return "FAILED";
    }
    const output = await handler(task);
    const data: Prisma.AiTaskUpdateManyMutationInput = {
      status: "SUCCEEDED",
      stage: "DONE",
      result: JSON.parse(JSON.stringify(output.result)) as Prisma.InputJsonValue,
      usageLogId: output.usageLogId ?? null,
      inputFingerprint: output.inputFingerprint ?? task.inputFingerprint,
      finishedAt: new Date(),
      leaseUntil: null,
      dedupeKey: null,
      errorCode: null,
      errorMessage: null
    };
    await prisma.aiTask.updateMany({ where: { id: task.id, status: "RUNNING", attemptCount: attemptNo }, data });
    return "SUCCEEDED";
  } catch (e) {
    const info = errorInfo(e);
    const willRetry = info.retryable && attemptNo < task.maxAttempts;
    await finishFailure(task, attemptNo, info, willRetry);
    return willRetry ? "RETRIED" : "FAILED";
  } finally {
    clearInterval(heartbeat);
  }
}

async function finishFailure(
  task: AiTask,
  attemptNo: number,
  info: { code: string; message: string; retryable: boolean; retryAfterMs?: number },
  willRetry: boolean
): Promise<void> {
  const baseDelay = attemptNo <= 1 ? 15_000 : 60_000;
  const delayMs = info.retryAfterMs !== undefined ? Math.max(baseDelay, Math.min(60_000, info.retryAfterMs)) : baseDelay;
  const now = new Date();
  await prisma.aiTask.updateMany({
    where: { id: task.id, status: "RUNNING", attemptCount: attemptNo },
    data: {
      status: willRetry ? "PENDING" : "FAILED",
      stage: willRetry ? "QUEUED" : "DONE",
      runAfter: willRetry ? new Date(now.getTime() + delayMs) : now,
      leaseUntil: null,
      ...(willRetry ? {} : { dedupeKey: null, finishedAt: now }),
      errorCode: info.code,
      errorMessage: info.message
    }
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let activeDrain: Promise<{ started: number }> | null = null;

export async function drainAiTasks(opts?: { budgetMs?: number; maxConcurrent?: number; joinExisting?: boolean }): Promise<{ started: number; alreadyRunning?: boolean }> {
  if (activeDrain) {
    if (opts?.joinExisting === false) return { started: 0, alreadyRunning: true };
    return activeDrain;
  }
  const budgetMs = opts?.budgetMs ?? 120_000;
  const maxConcurrent = Math.max(1, Math.min(4, opts?.maxConcurrent ?? 4));
  const startedAt = Date.now();
  activeDrain = (async () => {
    const active = new Set<Promise<unknown>>();
    let started = 0;
    while (Date.now() - startedAt < budgetMs) {
      const slots = Math.max(0, maxConcurrent - active.size);
      if (slots > 0) {
        const claimed = await claimRunnableTasks(slots);
        for (const task of claimed) {
          const p = runClaimedAiTask(task)
            .catch((e) => console.warn("[ai-task] 未捕获任务异常:", e instanceof Error ? e.message : e))
            .finally(() => active.delete(p));
          active.add(p);
          started += 1;
        }
        if (claimed.length > 0) continue;
      }
      if (active.size === 0) break;
      await Promise.race([Promise.race(Array.from(active)), sleep(300)]);
    }
    return { started };
  })();
  try {
    return await activeDrain;
  } finally {
    activeDrain = null;
  }
}

export function kickAiWorker(): void {
  void drainAiTasks({ budgetMs: 120_000, maxConcurrent: 4 }).catch((e) => {
    console.warn("[ai-task] worker 触发失败:", e instanceof Error ? e.message : e);
  });
}
