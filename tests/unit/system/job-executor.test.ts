import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { JobDefinition, JobHandlerResult } from '@/server/jobs/registry';

const mocks = vi.hoisted(() => {
  const fakeRun = vi.fn(async (_ctx?: unknown) => ({ created: 2, scanned: 10 }) as JobHandlerResult);
  const fakeJob: JobDefinition = {
    code: 'test-job',
    name: '测试任务',
    description: '测试',
    scheduleText: '手动',
    timeoutMs: 10 * 60_000,
    inRunAll: true,
    minIntervalHours: 24,
    manualEnabled: true,
    run: (ctx) => fakeRun(ctx),
  };
  return {
    updateMany: vi.fn(async () => ({ count: 0 })),
    create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'jr-1', ...args.data })),
    update: vi.fn(async (args: { data: Record<string, unknown> }) => ({
      id: 'jr-1',
      status: 'SUCCESS',
      ...args.data,
    })),
    findFirst: vi.fn(async () => null as { finishedAt: Date | null } | null),
    fakeRun,
    fakeJob,
    audit: vi.fn(async () => ({})),
  };
});

const fakeJob = mocks.fakeJob;

vi.mock('@/server/jobs/registry', () => ({
  JOB_DEFINITIONS: [mocks.fakeJob],
  getJobDefinition: (code: string) => (code === 'test-job' ? mocks.fakeJob : undefined),
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    jobRun: {
      updateMany: mocks.updateMany,
      create: mocks.create,
      update: mocks.update,
      findFirst: mocks.findFirst,
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
  },
}));

import { executeJob, computeNextEligibleAt, reclaimTimedOutRuns } from '@/server/services/system/jobs';
import { _resetRuntimePermissionsForTests } from '@/lib/shared/permissions';

describe('JobRun 执行器', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    fakeJob.manualEnabled = true;
    mocks.findFirst.mockResolvedValue(null);
    mocks.fakeRun.mockResolvedValue({ created: 2, scanned: 10 });
    mocks.update.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: 'jr-1',
      status: 'SUCCESS',
      ...args.data,
    }));
    mocks.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: 'jr-1',
      ...args.data,
    }));
    mocks.updateMany.mockResolvedValue({ count: 0 });
  });

  it('未满 minIntervalHours 且无 force 时跳过且不插入 RUNNING', async () => {
    mocks.findFirst.mockResolvedValueOnce({ finishedAt: new Date(Date.now() - 60 * 60_000) }); // 1 小时前刚成功过
    const r = await executeJob({ code: 'test-job', triggerType: 'CRON' });
    expect(r.skipped).toBe(true);
    expect(r.jobRun).toBeNull();
    expect(typeof r.nextRunAt).toBe('string');
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.fakeRun).not.toHaveBeenCalled();
  });

  it('force=true 时忽略最小间隔节流正常执行', async () => {
    mocks.findFirst.mockResolvedValue({ finishedAt: new Date(Date.now() - 60 * 60_000) });
    const r = await executeJob({ code: 'test-job', triggerType: 'CRON', force: true });
    expect(r.skipped).toBe(false);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.fakeRun).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('正常执行落 SUCCESS、真实 durationMs 并在 MANUAL 时写审计', async () => {
    const r = await executeJob({ code: 'test-job', triggerType: 'MANUAL', actorId: 'u1' });
    expect(r.skipped).toBe(false);
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      data: { status: 'RUNNING', jobName: 'test-job', triggerType: 'MANUAL' },
    });
    const lastUpdate = mocks.update.mock.calls.at(-1)?.[0] as {
      data: { status: string; durationMs: number; created: number };
    };
    expect(lastUpdate.data.status).toBe('SUCCESS');
    expect(lastUpdate.data.created).toBe(2);
    expect(typeof lastUpdate.data.durationMs).toBe('number');
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorId: 'u1',
        action: 'JOB_TRIGGER_MANUAL',
        entity: 'JobRun',
        entityId: 'jr-1',
        after: expect.objectContaining({ jobName: 'test-job', status: 'SUCCESS' }),
      }),
    );
    expect(r.jobRun).toMatchObject({ id: 'jr-1', status: 'SUCCESS', created: 2, scanned: 10 });
  });

  it('业务抛异常时落 FAILED 且不向外抛出未捕获异常', async () => {
    mocks.fakeRun.mockRejectedValueOnce(new Error('boom-fail'));
    const r = await executeJob({ code: 'test-job', triggerType: 'MANUAL', actorId: 'u1' });
    const lastUpdate = mocks.update.mock.calls.at(-1)?.[0] as {
      data: { status: string; errorMessage: string };
    };
    expect(lastUpdate.data.status).toBe('FAILED');
    expect(lastUpdate.data.errorMessage).toContain('boom-fail');
    expect(r.jobRun).toBeTruthy();
    expect(r.jobRun?.status).toBe('FAILED');
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  it('res.summary 写入 JobRun.summary，且 res.error 时标记为 PARTIAL', async () => {
    mocks.fakeRun.mockResolvedValueOnce({
      created: 1,
      scanned: 5,
      updated: 3,
      summary: { sent: 1, skipped: 2, note: '部分失败详情' },
      error: '2 条处理失败',
    });
    const r = await executeJob({ code: 'test-job', triggerType: 'MANUAL', actorId: 'u1' });
    const lastUpdate = mocks.update.mock.calls.at(-1)?.[0] as {
      data: { status: string; summary?: Record<string, unknown>; created: number; updated: number };
    };
    expect(lastUpdate.data.status).toBe('PARTIAL');
    expect(lastUpdate.data.summary).toEqual({ sent: 1, skipped: 2, note: '部分失败详情' });
    expect(lastUpdate.data.created).toBe(1);
    expect(lastUpdate.data.updated).toBe(3);
    expect(r.jobRun?.status).toBe('PARTIAL');
    expect(r.jobRun?.summary).toEqual({ sent: 1, skipped: 2, note: '部分失败详情' });
  });

  it('正常成功返回 summary 时同样持久化到 JobRun.summary', async () => {
    mocks.fakeRun.mockResolvedValueOnce({
      created: 4,
      scanned: 9,
      summary: { archived: 4, remaining: 0 },
    });
    const r = await executeJob({ code: 'test-job', triggerType: 'CRON' });
    expect(lastUpdateData().summary).toEqual({ archived: 4, remaining: 0 });
    expect(r.jobRun?.summary).toEqual({ archived: 4, remaining: 0 });
    expect(r.jobRun?.status).toBe('SUCCESS');
  });

  it('未注册 code 与 manualEnabled=false 的手动触发抛 400', async () => {
    await expect(executeJob({ code: 'unknown-job', triggerType: 'MANUAL' })).rejects.toMatchObject({
      status: 400,
    });
    fakeJob.manualEnabled = false;
    await expect(executeJob({ code: 'test-job', triggerType: 'MANUAL' })).rejects.toMatchObject({
      status: 400,
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('create 撞 P2002：MANUAL 抛 409，CRON 返回 skipped', async () => {
    mocks.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
    await expect(executeJob({ code: 'test-job', triggerType: 'MANUAL', actorId: 'u1' })).rejects.toMatchObject({
      status: 409,
      message: '该任务正在执行中，请稍后重试',
    });

    mocks.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
    const cronRes = await executeJob({ code: 'test-job', triggerType: 'CRON' });
    expect(cronRes).toMatchObject({ skipped: true, reason: '任务正在执行中', jobRun: null });
    expect(mocks.fakeRun).not.toHaveBeenCalled();
  });

  it('reclaimTimedOutRuns 把超时 RUNNING 记录标为 TIMEOUT 并返回回收条数', async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 2 });
    const count = await reclaimTimedOutRuns('test-job');
    expect(count).toBe(2);
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ jobName: 'test-job', status: 'RUNNING' }),
        data: expect.objectContaining({ status: 'TIMEOUT' }),
      }),
    );
  });

  it('computeNextEligibleAt 按最近一次成功时间加最小间隔计算', async () => {
    const finishedAt = new Date(Date.now() - 1 * 3600_000);
    mocks.findFirst.mockResolvedValueOnce({ finishedAt });
    const next = await computeNextEligibleAt(fakeJob);
    expect(next).toBe(new Date(finishedAt.getTime() + 24 * 3600_000).toISOString());
  });
});

function lastUpdateData(): { summary?: Record<string, unknown> } {
  return (mocks.update.mock.calls.at(-1)?.[0] as { data: { summary?: Record<string, unknown> } }).data;
}
