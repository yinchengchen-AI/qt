import type { JobRun, Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";
import { requirePermission } from "@/server/auth/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { SYSTEM_USER_ID, isSystemUser } from "@/lib/shared/system";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import {
  JOB_DEFINITIONS,
  getJobDefinition,
  type JobDefinition,
  type JobHandlerResult,
} from "@/server/jobs/registry";

const DEFAULT_TIMEOUT_MS = 15 * 60_000;

export type ExecuteJobOptions = {
  code: string;
  triggerType: "CRON" | "MANUAL";
  actorId?: string;
  batchId?: string;
  force?: boolean;
};

export type ExecuteJobResult = {
  skipped: boolean;
  reason?: string;
  nextRunAt?: string | null;
  jobRun: JobRun | null;
};

/**
 * 回收超过超时阈值仍处于 RUNNING 的僵死记录为 TIMEOUT，释放部分唯一索引。
 * 指定 jobName 时按该任务 timeoutMs 计算；未指定时按注册表最大 timeoutMs 保守回收，避免误杀长任务。
 */
export async function reclaimTimedOutRuns(jobName?: string): Promise<number> {
  const now = new Date();
  const timeoutMs = jobName
    ? (getJobDefinition(jobName)?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    : Math.max(DEFAULT_TIMEOUT_MS, ...JOB_DEFINITIONS.map((j) => j.timeoutMs));
  const cutoff = new Date(now.getTime() - timeoutMs);
  const r = await prisma.jobRun.updateMany({
    where: {
      ...(jobName ? { jobName } : {}),
      status: "RUNNING",
      startedAt: { lt: cutoff },
    },
    data: {
      status: "TIMEOUT",
      finishedAt: now,
      errorMessage: "执行超过超时阈值，系统判定超时释放",
    },
  });
  return r.count;
}

/** 返回下次可执行时间（ISO 字符串）；未设节流、从未成功执行或间隔已满时返回 null */
export async function computeNextEligibleAt(job: JobDefinition): Promise<string | null> {
  if (!job.minIntervalHours) return null;
  const last = await prisma.jobRun.findFirst({
    where: { jobName: job.code, status: { in: ["SUCCESS", "PARTIAL"] } },
    orderBy: { finishedAt: "desc" },
    select: { finishedAt: true },
  });
  if (!last?.finishedAt) return null;
  const nextMs = last.finishedAt.getTime() + job.minIntervalHours * 3600_000;
  if (nextMs <= Date.now()) return null;
  return new Date(nextMs).toISOString();
}

/** 执行单个注册任务并落 JobRun；业务失败落 FAILED/PARTIAL 后作为记录返回，不向调用方抛未捕获异常 */
export async function executeJob(opts: ExecuteJobOptions): Promise<ExecuteJobResult> {
  const def = getJobDefinition(opts.code);
  if (!def) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未注册的任务: ${opts.code}`, 400);
  }
  if (opts.triggerType === "MANUAL" && !def.manualEnabled) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `该任务不支持手动执行: ${opts.code}`, 400);
  }

  await reclaimTimedOutRuns(opts.code);

  if (!opts.force && def.minIntervalHours) {
    const nextRunAt = await computeNextEligibleAt(def);
    if (nextRunAt !== null) {
      return {
        skipped: true,
        reason: "距上次执行未满最小间隔",
        nextRunAt,
        jobRun: null,
      };
    }
  }

  let running: JobRun;
  try {
    running = await prisma.jobRun.create({
      data: {
        jobName: opts.code,
        batchId: opts.batchId ?? null,
        triggerType: opts.triggerType,
        triggeredById: opts.actorId ?? null,
        status: "RUNNING",
        startedAt: new Date(),
        scanned: 0,
        created: 0,
        updated: 0,
      },
    });
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "P2002") {
      if (opts.triggerType === "MANUAL") {
        throw new ApiError(ERROR_CODES.CONFLICT, "该任务正在执行中，请稍后重试", 409);
      }
      console.warn(`[executeJob] ${opts.code} 正在执行中，跳过本次 cron 触发`);
      return { skipped: true, reason: "任务正在执行中", jobRun: null };
    }
    throw e;
  }

  const t0 = Date.now();
  let res: JobHandlerResult | undefined;
  let runError: string | null = null;
  try {
    res = await def.run({
      now: new Date(),
      actorId: opts.actorId,
      jobRunId: running.id,
    });
  } catch (e) {
    runError = e instanceof Error ? e.message : String(e);
  }
  const durationMs = Date.now() - t0;
  const finishedAt = new Date();
  const finalStatus = runError !== null ? "FAILED" : res?.error ? "PARTIAL" : "SUCCESS";

  const updateData: Prisma.JobRunUpdateInput = {
    status: finalStatus,
    finishedAt,
    durationMs,
    ...(runError === null
      ? {
          scanned: res?.scanned ?? 0,
          created: res?.created ?? 0,
          updated: res?.updated ?? 0,
          errorMessage: res?.error ? String(res.error).slice(0, 2000) : null,
          ...(res?.summary !== undefined
            ? { summary: res.summary as Prisma.InputJsonValue }
            : {}),
        }
      : {
          errorMessage: String(runError).slice(0, 2000),
        }),
  };

  const updated = await prisma.jobRun.update({
    where: { id: running.id },
    data: updateData,
  });

  if (opts.triggerType === "MANUAL") {
    await audit(prisma, {
      actorId: opts.actorId ?? SYSTEM_USER_ID,
      action: "JOB_TRIGGER_MANUAL",
      entity: "JobRun",
      entityId: running.id,
      before: { status: "RUNNING" },
      after: { jobName: opts.code, status: finalStatus, durationMs },
    });
  }

  return {
    skipped: false,
    jobRun: { ...running, ...updated },
  };
}

export type ListJobRunsParams = {
  page: number;
  pageSize: number;
  jobName?: string;
  status?: string;
  triggerType?: string;
  batchId?: string;
  from?: Date;
  to?: Date;
};

/** 分页查询 JobRun 执行记录（SYSTEM_OPS.READ），时间转 ISO 字符串并附带操作人姓名 */
export async function listJobRuns(
  user: SessionUser,
  params: ListJobRunsParams
): Promise<{
  list: Array<Record<string, unknown> & { triggeredByName: string | null }>;
  total: number;
  page: number;
  pageSize: number;
}> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_OPS, ACTION.READ);

  const where: Prisma.JobRunWhereInput = {
    ...(params.jobName ? { jobName: params.jobName } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(params.triggerType ? { triggerType: params.triggerType } : {}),
    ...(params.batchId ? { batchId: params.batchId } : {}),
    ...(params.from || params.to
      ? {
          startedAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {}),
          },
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.jobRun.findMany({
      where,
      orderBy: [{ startedAt: "desc" }],
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
    }),
    prisma.jobRun.count({ where }),
  ]);

  const actorIds = Array.from(
    new Set(
      rows
        .filter((r) => r.triggeredById && r.triggerType !== "CRON" && !isSystemUser(r.triggeredById))
        .map((r) => r.triggeredById as string)
    )
  );
  const users = actorIds.length > 0
    ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
    : [];
  const nameMap = new Map<string, string>(users.map((u) => [u.id, u.name] as const));

  const list = rows.map((r) => ({
    ...r,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    triggeredByName:
      r.triggeredById && r.triggerType !== "CRON" && !isSystemUser(r.triggeredById)
        ? (nameMap.get(r.triggeredById) ?? null)
        : null,
  }));

  return { list, total, page: params.page, pageSize: params.pageSize };
}
