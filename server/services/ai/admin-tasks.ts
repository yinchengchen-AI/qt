import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/prisma';
import { requirePermission } from '@/server/auth/permissions';
import { audit } from '@/server/audit';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { businessDateParts, businessDayStart } from '@/lib/shared/business-date';
import { isSystemUser } from '@/lib/shared/system';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import { ApiError } from '@/server/http/api';
import { drainAiTasks, kickAiWorker } from '@/server/services/ai/task-runner';

const STALLED_LEASE_MS = 2 * 60_000;

const AI_TASK_ADMIN_SELECT = {
  id: true,
  kind: true,
  status: true,
  stage: true,
  requestedById: true,
  entityType: true,
  entityId: true,
  attachmentId: true,
  mode: true,
  attemptCount: true,
  maxAttempts: true,
  runAfter: true,
  leaseUntil: true,
  startedAt: true,
  finishedAt: true,
  errorCode: true,
  errorMessage: true,
  usageLogId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AiTaskSelect;

export type AiTaskAdminRow = {
  id: string;
  kind: string;
  status: string;
  stage: string | null;
  requestedById: string;
  entityType: string | null;
  entityId: string | null;
  attachmentId: string | null;
  mode: string | null;
  attemptCount: number;
  maxAttempts: number;
  runAfter: string;
  leaseUntil: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  usageLogId: string | null;
  createdAt: string;
  updatedAt: string;
  userName: string;
  userEmployeeNo: string;
  contractNo: string | null;
  contractId: string | null;
  contractTitle: string | null;
  durationMs: number | null;
  isStalled: boolean;
};

export type AiTaskCounts = {
  pendingNow: number;
  pendingRetry: number;
  running: number;
  stalled: number;
  failedToday: number;
  succeededToday: number;
};

export type ListAdminAiTasksParams = {
  page: number;
  pageSize: number;
  status?: string;
  bucket?: 'pendingNow' | 'pendingRetry';
  kind?: string;
  userKeyword?: string;
  keyword?: string;
  from?: Date;
  to?: Date;
};

export async function listAdminAiTasks(
  user: SessionUser,
  params: ListAdminAiTasksParams,
): Promise<{
  list: AiTaskAdminRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: AiTaskCounts;
}> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ);

  const now = new Date();
  const stalledBefore = new Date(now.getTime() - STALLED_LEASE_MS);
  const p = businessDateParts(now);
  const todayStart = businessDayStart(p.year, p.month, p.day);
  const and: Prisma.AiTaskWhereInput[] = [];

  if (params.status === 'STALLED') {
    and.push({ status: 'RUNNING', leaseUntil: { lt: stalledBefore } });
  } else if (params.status) {
    and.push({ status: params.status });
  }

  if (params.bucket === 'pendingNow') {
    and.push({ status: 'PENDING', runAfter: { lte: now } });
  } else if (params.bucket === 'pendingRetry') {
    and.push({ status: 'PENDING', runAfter: { gt: now } });
  }

  if (params.kind) {
    and.push({ kind: params.kind });
  }

  const userKeyword = params.userKeyword?.trim();
  if (userKeyword) {
    const matchedUsers = await prisma.user.findMany({
      where: {
        OR: [
          { name: { contains: userKeyword, mode: 'insensitive' } },
          { employeeNo: { contains: userKeyword, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    const ids = matchedUsers.map((u) => u.id);
    and.push({ requestedById: { in: ids.length ? ids : ['__none__'] } });
  }

  const keyword = params.keyword?.trim();
  if (keyword) {
    const matchedContracts = await prisma.contract.findMany({
      where: {
        OR: [
          { contractNo: { contains: keyword, mode: 'insensitive' } },
          { title: { contains: keyword, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    const cIds = matchedContracts.map((c) => c.id);
    and.push({
      entityType: 'Contract',
      entityId: { in: cIds.length ? cIds : ['__none__'] },
    });
  }

  if (params.from || params.to) {
    and.push({
      createdAt: {
        ...(params.from ? { gte: params.from } : {}),
        ...(params.to ? { lte: params.to } : {}),
      },
    });
  }

  const where: Prisma.AiTaskWhereInput = and.length > 0 ? { AND: and } : {};
  const page = Math.max(1, params.page);
  const pageSize = Math.min(100, Math.max(1, params.pageSize));

  const [
    rows,
    total,
    pendingNow,
    pendingRetry,
    running,
    stalled,
    failedToday,
    succeededToday,
  ] = await Promise.all([
    prisma.aiTask.findMany({
      where,
      select: AI_TASK_ADMIN_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.aiTask.count({ where }),
    prisma.aiTask.count({ where: { status: 'PENDING', runAfter: { lte: now } } }),
    prisma.aiTask.count({ where: { status: 'PENDING', runAfter: { gt: now } } }),
    prisma.aiTask.count({ where: { status: 'RUNNING' } }),
    prisma.aiTask.count({ where: { status: 'RUNNING', leaseUntil: { lt: stalledBefore } } }),
    prisma.aiTask.count({ where: { status: 'FAILED', createdAt: { gte: todayStart } } }),
    prisma.aiTask.count({ where: { status: 'SUCCEEDED', createdAt: { gte: todayStart } } }),
  ]);

  const userIds = Array.from(
    new Set(rows.map((r) => r.requestedById).filter((id) => id.length > 0)),
  );
  const contractIds = Array.from(
    new Set(
      rows.flatMap((r) => (r.entityType === 'Contract' && r.entityId ? [r.entityId] : [])),
    ),
  );

  const [users, contracts] = await Promise.all([
    userIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, employeeNo: true },
        })
      : Promise.resolve([]),
    contractIds.length > 0
      ? prisma.contract.findMany({
          where: { id: { in: contractIds } },
          select: { id: true, contractNo: true, title: true },
        })
      : Promise.resolve([]),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u]));
  const contractMap = new Map(contracts.map((c) => [c.id, c]));

  const list: AiTaskAdminRow[] = rows.map((r) => {
    const u = userMap.get(r.requestedById);
    const c = r.entityType === 'Contract' && r.entityId ? contractMap.get(r.entityId) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      stage: r.stage,
      requestedById: r.requestedById,
      entityType: r.entityType,
      entityId: r.entityId,
      attachmentId: r.attachmentId,
      mode: r.mode,
      attemptCount: r.attemptCount,
      maxAttempts: r.maxAttempts,
      runAfter: r.runAfter.toISOString(),
      leaseUntil: r.leaseUntil ? r.leaseUntil.toISOString() : null,
      startedAt: r.startedAt ? r.startedAt.toISOString() : null,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      usageLogId: r.usageLogId,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      userName: u ? u.name : isSystemUser(r.requestedById) ? '系统' : r.requestedById,
      userEmployeeNo: u?.employeeNo ?? '',
      contractNo: c?.contractNo ?? null,
      contractId: r.entityType === 'Contract' ? r.entityId : null,
      contractTitle: c?.title ?? null,
      durationMs:
        r.finishedAt && r.startedAt
          ? Math.max(0, r.finishedAt.getTime() - r.startedAt.getTime())
          : null,
      isStalled:
        r.status === 'RUNNING' &&
        r.leaseUntil !== null &&
        r.leaseUntil.getTime() < stalledBefore.getTime(),
    };
  });

  return {
    list,
    total,
    page,
    pageSize,
    counts: {
      pendingNow,
      pendingRetry,
      running,
      stalled,
      failedToday,
      succeededToday,
    },
  };
}

export async function retryAdminAiTask(
  user: SessionUser,
  taskId: string,
): Promise<{ taskId: string; status: string }> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.UPDATE);

  const existing = await prisma.aiTask.findUnique({ where: { id: taskId } });
  if (!existing) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, '任务不存在', 404);
  }
  if (existing.status !== 'FAILED') {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, '仅失败状态的任务可重试', 400);
  }

  const res = await prisma.aiTask.updateMany({
    where: { id: taskId, status: 'FAILED' },
    data: {
      status: 'PENDING',
      attemptCount: 0,
      stage: null,
      dedupeKey: `${existing.kind}:${taskId}:${randomUUID()}`,
      runAfter: new Date(),
      leaseUntil: null,
      startedAt: null,
      finishedAt: null,
      errorCode: null,
      errorMessage: null,
    },
  });
  if (res.count === 0) {
    throw new ApiError(ERROR_CODES.CONFLICT, '任务已被重试，请刷新查看', 409);
  }

  await audit(prisma, {
    actorId: user.id,
    action: 'AI_TASK_RETRY',
    entity: 'AiTask',
    entityId: taskId,
    before: { status: 'FAILED', attemptCount: existing.attemptCount },
    after: { status: 'PENDING', attemptCount: 0 },
  });
  kickAiWorker();

  return { taskId, status: 'PENDING' };
}

export async function wakeAiQueue(user: SessionUser): Promise<{ started: number; alreadyRunning?: boolean }> {
  requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.UPDATE);

  const r = await drainAiTasks({ budgetMs: 20_000, maxConcurrent: 2, joinExisting: false });
  await audit(prisma, {
    actorId: user.id,
    action: 'AI_TASK_DRAIN_MANUAL',
    entity: 'AiTask',
    entityId: 'queue',
    after: { started: r.started, ...(r.alreadyRunning ? { alreadyRunning: true } : {}) },
  });
  return r.alreadyRunning ? { started: r.started, alreadyRunning: true } : { started: r.started };
}
