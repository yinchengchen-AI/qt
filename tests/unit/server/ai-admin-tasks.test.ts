import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AiTaskFindArgs = {
  where?: Record<string, unknown>;
  select?: Record<string, boolean>;
  orderBy?: Array<Record<string, string>>;
  skip?: number;
  take?: number;
};

const mocks = vi.hoisted(() => ({
  findMany: vi.fn<(args?: AiTaskFindArgs) => Promise<Array<Record<string, unknown>>>>(async () => []),
  count: vi.fn<(args?: { where?: Record<string, unknown> }) => Promise<number>>(async () => 0),
  findUnique: vi.fn<(args: { where: { id: string } }) => Promise<Record<string, unknown> | null>>(),
  updateMany: vi.fn<
    (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>
  >(async () => ({ count: 1 })),
  userFindMany: vi.fn<
    (args?: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>
  >(async () => []),
  contractFindMany: vi.fn<
    (args?: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>
  >(async () => []),
  audit: vi.fn<(tx: unknown, input: Record<string, unknown>) => Promise<unknown>>(async () => ({})),
  kickAiWorker: vi.fn<() => void>(),
  drainAiTasks: vi.fn<
    (opts?: { budgetMs?: number; maxConcurrent?: number; joinExisting?: boolean }) => Promise<{ started: number; alreadyRunning?: boolean }>
  >(async () => ({ started: 3 })),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    aiTask: {
      findMany: mocks.findMany,
      count: mocks.count,
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
    user: { findMany: mocks.userFindMany },
    contract: { findMany: mocks.contractFindMany },
  },
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/services/ai/task-runner', () => ({
  kickAiWorker: mocks.kickAiWorker,
  drainAiTasks: mocks.drainAiTasks,
}));

import {
  listAdminAiTasks,
  retryAdminAiTask,
  wakeAiQueue,
} from '@/server/services/ai/admin-tasks';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';

const ADMIN = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
const FIXED_NOW = new Date('2026-12-29T16:30:00.000Z');

const SELECTED_FIELD_NAMES = [
  'id',
  'kind',
  'status',
  'stage',
  'requestedById',
  'entityType',
  'entityId',
  'attachmentId',
  'mode',
  'attemptCount',
  'maxAttempts',
  'runAfter',
  'leaseUntil',
  'startedAt',
  'finishedAt',
  'errorCode',
  'errorMessage',
  'usageLogId',
  'createdAt',
  'updatedAt',
];

function makeTaskRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 't-list-1',
    kind: 'CONTRACT_REVIEW',
    status: 'PENDING',
    stage: 'QUEUED',
    requestedById: 'u-1',
    entityType: 'Contract',
    entityId: 'c-1',
    attachmentId: null,
    mode: null,
    attemptCount: 0,
    maxAttempts: 2,
    runAfter: new Date('2026-12-29T03:45:00.000Z'),
    leaseUntil: null,
    startedAt: null,
    finishedAt: null,
    errorCode: null,
    errorMessage: null,
    usageLogId: null,
    createdAt: new Date('2026-12-29T03:00:00.000Z'),
    updatedAt: new Date('2026-12-29T03:30:00.000Z'),
    ...overrides,
  };
}

describe('AI 任务队列管理', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.findMany.mockReset();
    mocks.count.mockReset();
    mocks.findUnique.mockReset();
    mocks.updateMany.mockReset();
    mocks.userFindMany.mockReset();
    mocks.contractFindMany.mockReset();
    mocks.audit.mockReset();
    mocks.kickAiWorker.mockReset();
    mocks.drainAiTasks.mockReset();
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.userFindMany.mockResolvedValue([]);
    mocks.contractFindMany.mockResolvedValue([]);
    mocks.audit.mockResolvedValue({});
    mocks.kickAiWorker.mockReturnValue(undefined);
    mocks.drainAiTasks.mockResolvedValue({ started: 3 });
    setRuntimePermissions('ADMIN', [
      { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ, ACTION.UPDATE] },
    ]);
    mocks.findUnique.mockResolvedValue({
      id: 't1',
      status: 'FAILED',
      kind: 'CONTRACT_PREFILL',
      attemptCount: 2,
      errorCode: 'UPSTREAM_TIMEOUT',
    });
    mocks.updateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetRuntimePermissionsForTests();
  });

  it('失败任务重试原地 CAS 重置为 PENDING 并唤醒 worker', async () => {
    const r = await retryAdminAiTask(ADMIN, 't1');
    expect(r).toEqual({ taskId: 't1', status: 'PENDING' });
    const arg = mocks.updateMany.mock.calls[0]?.[0] as {
      where: { id: string; status: string };
      data: Record<string, unknown>;
    };
    expect(arg.where).toEqual({ id: 't1', status: 'FAILED' });
    expect(arg.data.status).toBe('PENDING');
    expect(arg.data.attemptCount).toBe(0);
    expect(typeof arg.data.dedupeKey).toBe('string');
    expect(mocks.kickAiWorker).toHaveBeenCalled();
  });

  it('并发重试已被抢占（updateMany count=0）时抛 409 且不唤醒', async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(retryAdminAiTask(ADMIN, 't1')).rejects.toMatchObject({ status: 409 });
    expect(mocks.kickAiWorker).not.toHaveBeenCalled();
  });

  it('非 FAILED 任务拒绝重试', async () => {
    mocks.findUnique.mockResolvedValueOnce({ id: 't1', status: 'RUNNING' });
    await expect(retryAdminAiTask(ADMIN, 't1')).rejects.toMatchObject({ status: 400 });
  });

  it('wakeAiQueue 调用 drainAiTasks 并写审计，无权限拒绝', async () => {
    const r = await wakeAiQueue(ADMIN);
    expect(r).toEqual({ started: 3 });
    expect(mocks.drainAiTasks).toHaveBeenCalled();
    const ops = { id: 'ops', roleCode: 'OPS' } as unknown as SessionUser;
    await expect(wakeAiQueue(ops)).rejects.toMatchObject({ status: 403 });
  });

  it('重试清理执行与错误字段、生成不同 dedupeKey 并写审计；不存在抛 404', async () => {
    await retryAdminAiTask(ADMIN, 't1');
    await retryAdminAiTask(ADMIN, 't1');

    const firstData = mocks.updateMany.mock.calls[0]?.[0]?.data;
    const secondData = mocks.updateMany.mock.calls[1]?.[0]?.data;
    expect(firstData).toEqual({
      status: 'PENDING',
      attemptCount: 0,
      stage: null,
      dedupeKey: expect.stringMatching(/^CONTRACT_PREFILL:t1:[0-9a-f-]{36}$/),
      runAfter: expect.any(Date),
      leaseUntil: null,
      startedAt: null,
      finishedAt: null,
      errorCode: null,
      errorMessage: null,
    });
    expect(firstData?.dedupeKey).not.toBe(secondData?.dedupeKey);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(mocks.audit.mock.calls[0]?.[1]).toEqual({
      actorId: 'admin-1',
      action: 'AI_TASK_RETRY',
      entity: 'AiTask',
      entityId: 't1',
      before: { status: 'FAILED', attemptCount: 2 },
      after: { status: 'PENDING', attemptCount: 0 },
    });

    mocks.findUnique.mockResolvedValueOnce(null);
    await expect(retryAdminAiTask(ADMIN, 'missing')).rejects.toMatchObject({
      status: 404,
      errorCode: ERROR_CODES.NOT_FOUND,
    });
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
  });

  it('仅 READ 权限可列表但不能重试或唤醒，wake 传精确 drain 参数与审计', async () => {
    setRuntimePermissions('ADMIN', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    const listed = await listAdminAiTasks(ADMIN, { page: 1, pageSize: 20 });
    expect(listed).toMatchObject({ total: 0, page: 1, pageSize: 20, list: [] });
    await expect(retryAdminAiTask(ADMIN, 't1')).rejects.toMatchObject({ status: 403 });
    await expect(wakeAiQueue(ADMIN)).rejects.toMatchObject({ status: 403 });
    expect(mocks.drainAiTasks).not.toHaveBeenCalled();

    setRuntimePermissions('ADMIN', [
      { resource: RESOURCE.AI_USAGE, actions: [ACTION.UPDATE] },
    ]);
    await expect(listAdminAiTasks(ADMIN, { page: 1, pageSize: 20 })).rejects.toMatchObject({
      status: 403,
    });
    await wakeAiQueue(ADMIN);
    expect(mocks.drainAiTasks).toHaveBeenCalledWith({ budgetMs: 20_000, maxConcurrent: 2, joinExisting: false });
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), {
      actorId: 'admin-1',
      action: 'AI_TASK_DRAIN_MANUAL',
      entity: 'AiTask',
      entityId: 'queue',
      after: { started: 3 },
    });
  });

  it('wakeAiQueue 在已有队列 drain 运行时传 joinExisting=false 并返回及审计 alreadyRunning', async () => {
    mocks.drainAiTasks.mockResolvedValueOnce({ started: 0, alreadyRunning: true });
    const r = await wakeAiQueue(ADMIN);
    expect(r).toEqual({ started: 0, alreadyRunning: true });
    expect(mocks.drainAiTasks).toHaveBeenCalledTimes(1);
    expect(mocks.drainAiTasks).toHaveBeenCalledWith({
      budgetMs: 20_000,
      maxConcurrent: 2,
      joinExisting: false,
    });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), {
      actorId: 'admin-1',
      action: 'AI_TASK_DRAIN_MANUAL',
      entity: 'AiTask',
      entityId: 'queue',
      after: { started: 0, alreadyRunning: true },
    });
  });

  it('bucket=pendingNow 保留 status/runAfter、只选 20 个非大字段且 6 项全局计数与卡片筛选一致', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const todayStart = new Date('2026-12-29T16:00:00.000Z');
    const countCases = [
      { where: { status: 'PENDING', runAfter: { lte: FIXED_NOW } }, value: 11 },
      { where: { status: 'PENDING', runAfter: { gt: FIXED_NOW } }, value: 12 },
      { where: { status: 'RUNNING' }, value: 13 },
      {
        where: { status: 'RUNNING', leaseUntil: { lt: new Date('2026-12-29T16:28:00.000Z') } },
        value: 14,
      },
      { where: { status: 'FAILED', createdAt: { gte: todayStart } }, value: 15 },
      { where: { status: 'SUCCEEDED', createdAt: { gte: todayStart } }, value: 16 },
    ];
    mocks.count.mockImplementation(async (args) => {
      const where = args?.where;
      if (where && 'AND' in where) return 37;
      const hit = countCases.find(
        (item) => JSON.stringify(item.where) === JSON.stringify(where),
      );
      return hit?.value ?? -1;
    });

    const r = await listAdminAiTasks(ADMIN, {
      page: 0,
      pageSize: 500,
      bucket: 'pendingNow',
    });

    expect(r.total).toBe(37);
    expect(r.page).toBe(1);
    expect(r.pageSize).toBe(100);
    expect(r.counts).toEqual({
      pendingNow: 11,
      pendingRetry: 12,
      running: 13,
      stalled: 14,
      failedToday: 15,
      succeededToday: 16,
    });
    expect(mocks.count).toHaveBeenCalledTimes(7);

    const findArgs = mocks.findMany.mock.calls[0]?.[0];
    expect(findArgs?.where).toEqual({
      AND: [{ status: 'PENDING', runAfter: { lte: FIXED_NOW } }],
    });
    expect(findArgs?.skip).toBe(0);
    expect(findArgs?.take).toBe(100);
    expect(findArgs?.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(findArgs?.select).toEqual({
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
    });
    expect(SELECTED_FIELD_NAMES).toHaveLength(20);
  });

  it('status=STALLED 转为 RUNNING + 租约过期条件，映射用户/合同/时长/isStalled/ISO 日期', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const stalledBefore = new Date('2026-12-29T16:28:00.000Z');
    mocks.findMany.mockResolvedValue([
      makeTaskRow({
        id: 't-stalled',
        status: 'RUNNING',
        stage: 'RUNNING',
        leaseUntil: new Date('2026-12-29T16:27:59.000Z'),
        startedAt: new Date('2026-12-29T16:20:00.000Z'),
      }),
      makeTaskRow({
        id: 't-done',
        status: 'SUCCEEDED',
        stage: 'DONE',
        requestedById: 'system',
        entityType: 'Attachment',
        entityId: 'att-1',
        attachmentId: 'att-1',
        mode: 'CREATE',
        attemptCount: 1,
        runAfter: new Date('2026-12-29T16:19:00.000Z'),
        startedAt: new Date('2026-12-29T16:20:00.000Z'),
        finishedAt: new Date('2026-12-29T16:20:01.250Z'),
        createdAt: new Date('2026-12-29T16:18:00.000Z'),
        updatedAt: new Date('2026-12-29T16:20:01.250Z'),
      }),
    ]);
    mocks.count.mockResolvedValueOnce(2).mockResolvedValue(0);
    mocks.userFindMany.mockResolvedValue([{ id: 'u-1', name: '张三', employeeNo: 'E001' }]);
    mocks.contractFindMany.mockResolvedValue([
      { id: 'c-1', contractNo: 'HT-2026-001', title: '年度安全咨询合同' },
    ]);

    const r = await listAdminAiTasks(ADMIN, { page: 1, pageSize: 20, status: 'STALLED' });

    expect(mocks.findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [{ status: 'RUNNING', leaseUntil: { lt: stalledBefore } }],
    });
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany.mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ['u-1', 'system'] } },
      select: { id: true, name: true, employeeNo: true },
    });
    expect(mocks.contractFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.contractFindMany.mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ['c-1'] } },
      select: { id: true, contractNo: true, title: true },
    });
    expect(r.total).toBe(2);
    expect(r.list).toEqual([
      {
        id: 't-stalled',
        kind: 'CONTRACT_REVIEW',
        status: 'RUNNING',
        stage: 'RUNNING',
        requestedById: 'u-1',
        entityType: 'Contract',
        entityId: 'c-1',
        attachmentId: null,
        mode: null,
        attemptCount: 0,
        maxAttempts: 2,
        runAfter: '2026-12-29T03:45:00.000Z',
        leaseUntil: '2026-12-29T16:27:59.000Z',
        startedAt: '2026-12-29T16:20:00.000Z',
        finishedAt: null,
        errorCode: null,
        errorMessage: null,
        usageLogId: null,
        createdAt: '2026-12-29T03:00:00.000Z',
        updatedAt: '2026-12-29T03:30:00.000Z',
        userName: '张三',
        userEmployeeNo: 'E001',
        contractNo: 'HT-2026-001',
        contractId: 'c-1',
        contractTitle: '年度安全咨询合同',
        durationMs: null,
        isStalled: true,
      },
      {
        id: 't-done',
        kind: 'CONTRACT_REVIEW',
        status: 'SUCCEEDED',
        stage: 'DONE',
        requestedById: 'system',
        entityType: 'Attachment',
        entityId: 'att-1',
        attachmentId: 'att-1',
        mode: 'CREATE',
        attemptCount: 1,
        maxAttempts: 2,
        runAfter: '2026-12-29T16:19:00.000Z',
        leaseUntil: null,
        startedAt: '2026-12-29T16:20:00.000Z',
        finishedAt: '2026-12-29T16:20:01.250Z',
        errorCode: null,
        errorMessage: null,
        usageLogId: null,
        createdAt: '2026-12-29T16:18:00.000Z',
        updatedAt: '2026-12-29T16:20:01.250Z',
        userName: '系统',
        userEmployeeNo: '',
        contractNo: null,
        contractId: null,
        contractTitle: null,
        durationMs: 1250,
        isStalled: false,
      },
    ]);
  });

  it('status 与 bucket 同时传入通过 AND 叠加，userKeyword/keyword/from/to/kind 全部透传', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const from = new Date('2026-12-28T16:00:00.000Z');
    const to = new Date('2026-12-29T16:00:00.000Z');
    mocks.userFindMany.mockResolvedValueOnce([{ id: 'u-9' }]);
    mocks.contractFindMany.mockResolvedValueOnce([{ id: 'c-9' }]);

    await listAdminAiTasks(ADMIN, {
      page: 2,
      pageSize: 30,
      status: 'PENDING',
      bucket: 'pendingRetry',
      kind: 'CONTRACT_PREFILL',
      userKeyword: '  张三  ',
      keyword: ' HT-9 ',
      from,
      to,
    });

    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany.mock.calls[0]?.[0]).toEqual({
      where: {
        OR: [
          { name: { contains: '张三', mode: 'insensitive' } },
          { employeeNo: { contains: '张三', mode: 'insensitive' } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    expect(mocks.contractFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.contractFindMany.mock.calls[0]?.[0]).toEqual({
      where: {
        OR: [
          { contractNo: { contains: 'HT-9', mode: 'insensitive' } },
          { title: { contains: 'HT-9', mode: 'insensitive' } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    expect(mocks.findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        { status: 'PENDING' },
        { status: 'PENDING', runAfter: { gt: FIXED_NOW } },
        { kind: 'CONTRACT_PREFILL' },
        { requestedById: { in: ['u-9'] } },
        { entityType: 'Contract', entityId: { in: ['c-9'] } },
        { createdAt: { gte: from, lte: to } },
      ],
    });
    expect(mocks.findMany.mock.calls[0]?.[0]).toMatchObject({ skip: 30, take: 30 });
  });

  it('userKeyword 或合同 keyword 无命中时落入 __none__ 空集条件而不放行全量', async () => {
    mocks.userFindMany.mockResolvedValueOnce([]);
    mocks.contractFindMany.mockResolvedValueOnce([]);

    await listAdminAiTasks(ADMIN, {
      page: 1,
      pageSize: 20,
      userKeyword: '不存在用户',
      keyword: '不存在合同',
    });

    expect(mocks.findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        { requestedById: { in: ['__none__'] } },
        { entityType: 'Contract', entityId: { in: ['__none__'] } },
      ],
    });
  });
});
