import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { JobRun } from '@prisma/client';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  executeJob: vi.fn(),
  getTrashRetentionRules: vi.fn(),
}));

vi.mock('@/server/auth/session', () => ({
  requireSession: mocks.requireSession,
}));
vi.mock('@/server/services/system/jobs', () => ({
  executeJob: mocks.executeJob,
}));
vi.mock('@/server/services/admin/trash', () => ({
  getTrashRetentionRules: mocks.getTrashRetentionRules,
}));

import { POST as runMaintenancePOST } from '@/app/api/admin/trash/run-maintenance/route';
import { GET as retentionRulesGET } from '@/app/api/admin/trash/retention-rules/route';

function makeSessionUser(roleCode: SessionUser['roleCode'], id = `u-${roleCode}`): SessionUser {
  return {
    id,
    employeeNo: id,
    name: id,
    email: `${id}@example.com`,
    roleCode,
    permissions: [],
  };
}

function makeJobRun(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: 'jr-1',
    jobName: 'message-archive',
    batchId: null,
    triggerType: 'MANUAL',
    triggeredById: 'u-OPS',
    status: 'SUCCESS',
    startedAt: new Date('2026-12-29T08:00:00.000Z'),
    finishedAt: new Date('2026-12-29T08:00:01.000Z'),
    durationMs: 1000,
    scanned: 12,
    created: 12,
    updated: 0,
    summary: { archived: 12 },
    errorMessage: null,
    ...overrides,
  };
}

function postMaintenance(body?: unknown, rawBody?: string): Request {
  return new Request('http://localhost/api/admin/trash/run-maintenance', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(rawBody !== undefined
      ? { body: rawBody }
      : body !== undefined
        ? { body: JSON.stringify(body) }
        : {}),
  });
}

describe('POST /api/admin/trash/run-maintenance', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    mocks.requireSession.mockReset();
    mocks.executeJob.mockReset();
    mocks.getTrashRetentionRules.mockReset();
    mocks.requireSession.mockResolvedValue(makeSessionUser('OPS'));
    mocks.executeJob.mockResolvedValue({ jobRun: makeJobRun(), skipped: false });
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it('无 SYSTEM_DATA.UPDATE（含仅有 READ）返回 403 且不调用 executeJob', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
    ]);

    const res = await runMaintenancePOST(
      postMaintenance({ task: 'message-archive' })
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
    });
    expect(mocks.executeJob).not.toHaveBeenCalled();
  });

  it('非 ADMIN 有 SYSTEM_DATA.UPDATE 时透传手动执行参数并返回 jobRun/skipped/reason', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] },
    ]);

    const archiveRes = await runMaintenancePOST(
      postMaintenance({ task: 'message-archive' })
    );
    expect(archiveRes.status).toBe(200);
    const archiveBody = await archiveRes.json();
    expect(archiveBody).toEqual({
      code: 0,
      data: {
        jobRun: JSON.parse(JSON.stringify(makeJobRun())),
        skipped: false,
        reason: null,
      },
    });
    expect(mocks.executeJob).toHaveBeenNthCalledWith(1, {
      code: 'message-archive',
      triggerType: 'MANUAL',
      actorId: 'u-OPS',
      force: true,
    });

    const purgeJobRun = makeJobRun({
      id: 'jr-2',
      jobName: 'message-recycle-purge',
      summary: { purged: 4 },
      created: 0,
      updated: 4,
    });
    mocks.executeJob.mockResolvedValueOnce({
      jobRun: purgeJobRun,
      skipped: false,
    });
    const purgeRes = await runMaintenancePOST(
      postMaintenance({ task: 'message-recycle-purge' })
    );
    expect(purgeRes.status).toBe(200);
    expect((await purgeRes.json()).data).toEqual({
      jobRun: JSON.parse(JSON.stringify(purgeJobRun)),
      skipped: false,
      reason: null,
    });
    expect(mocks.executeJob).toHaveBeenNthCalledWith(2, {
      code: 'message-recycle-purge',
      triggerType: 'MANUAL',
      actorId: 'u-OPS',
      force: true,
    });
  });

  it('executeJob 返回 skipped 时返回 jobRun=null 与 reason', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] },
    ]);
    mocks.executeJob.mockResolvedValueOnce({
      jobRun: null,
      skipped: true,
      reason: '已有相同任务正在执行',
    });

    const res = await runMaintenancePOST(
      postMaintenance({ task: 'message-recycle-purge' })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      code: 0,
      data: {
        jobRun: null,
        skipped: true,
        reason: '已有相同任务正在执行',
      },
    });
  });

  it('未登录返回 401 且不调用 executeJob', async () => {
    mocks.requireSession.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401)
    );

    const res = await runMaintenancePOST(
      postMaintenance({ task: 'message-archive' })
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      code: 401,
      errorCode: ERROR_CODES.UNAUTHORIZED,
    });
    expect(mocks.executeJob).not.toHaveBeenCalled();
  });

  it('非法 JSON、空对象或非白名单 task 返回 400 且不调用 executeJob', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] },
    ]);

    const requests = [
      postMaintenance(undefined, '{broken-json'),
      postMaintenance({}),
      postMaintenance({ task: 'audit-log-archive' }),
      postMaintenance({ task: 'message-archive,message-recycle-purge' }),
    ];
    for (const req of requests) {
      const res = await runMaintenancePOST(req);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: 400,
        errorCode: ERROR_CODES.VALIDATION_FAILED,
      });
    }
    expect(mocks.executeJob).not.toHaveBeenCalled();
  });

  it('executeJob 抛出的 ApiError 按统一 err 结构映射', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] },
    ]);
    mocks.executeJob.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.CONFLICT, '任务正在执行中', 409)
    );

    const res = await runMaintenancePOST(
      postMaintenance({ task: 'message-archive' })
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 409,
      errorCode: ERROR_CODES.CONFLICT,
      message: '任务正在执行中',
    });
  });
});

describe('GET /api/admin/trash/retention-rules', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    mocks.requireSession.mockReset();
    mocks.executeJob.mockReset();
    mocks.getTrashRetentionRules.mockReset();
    mocks.requireSession.mockResolvedValue(makeSessionUser('OPS'));
    mocks.getTrashRetentionRules.mockResolvedValue({
      archiveAfterReadDays: 90,
      purgeDeletedAfterDays: 30,
      purgeNext7DaysCount: 4,
      overduePurgeCount: 2,
      archivePendingEstimate: 9,
    });
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it('200 透传 getTrashRetentionRules 的 5 项统计结果', async () => {
    const res = await retentionRulesGET(
      new Request('http://localhost/api/admin/trash/retention-rules', {
        method: 'GET',
      })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      code: 0,
      data: {
        archiveAfterReadDays: 90,
        purgeDeletedAfterDays: 30,
        purgeNext7DaysCount: 4,
        overduePurgeCount: 2,
        archivePendingEstimate: 9,
      },
    });
    expect(mocks.getTrashRetentionRules).toHaveBeenCalledTimes(1);
    expect(mocks.getTrashRetentionRules).toHaveBeenCalledWith(
      makeSessionUser('OPS')
    );
  });

  it('未登录经 err 映射为 401，service 权限异常经 err 映射为 403', async () => {
    mocks.requireSession.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401)
    );
    const unauthRes = await retentionRulesGET(
      new Request('http://localhost/api/admin/trash/retention-rules', {
        method: 'GET',
      })
    );
    expect(unauthRes.status).toBe(401);
    expect(mocks.getTrashRetentionRules).not.toHaveBeenCalled();

    mocks.getTrashRetentionRules.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.FORBIDDEN, '角色 OPS 无权 READ SYSTEM_DATA', 403)
    );
    const forbiddenRes = await retentionRulesGET(
      new Request('http://localhost/api/admin/trash/retention-rules', {
        method: 'GET',
      })
    );
    expect(forbiddenRes.status).toBe(403);
    expect(await forbiddenRes.json()).toMatchObject({
      code: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
      message: '角色 OPS 无权 READ SYSTEM_DATA',
    });
  });
});
