import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from '@/lib/shared/permissions';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import { ApiError } from '@/server/http/api';

const sessionMock = vi.hoisted(() => ({
  user: null as SessionUser | null,
}));

const svcMock = vi.hoisted(() => ({
  getRetentionOverview: vi.fn(async (_user: unknown) => ({
    totalLogs: 10,
    earliestAt: '2021-01-01T00:00:00.000Z',
    retentionYears: 5,
    cutoff: '2021-12-29T16:00:00.000Z',
    purgeableCount: 3,
    archiveBatchCount: 2,
    archivedRecordsTotal: 40,
  })),
  listArchiveBatches: vi.fn(
    async (_user: unknown, params: { page: number; pageSize: number }) => ({
      list: [] as Array<Record<string, unknown>>,
      total: 0,
      page: params.page,
      pageSize: params.pageSize,
    }),
  ),
  openArchiveDownload: vi.fn(async (_user: unknown, _id: string) => {
    const bytes = new TextEncoder().encode('gzip-bytes');
    return {
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
      fileName: 'archive.jsonl.gz',
      size: bytes.byteLength,
    };
  }),
  executeJob: vi.fn(
    async (_opts: {
      code: string;
      triggerType: 'MANUAL' | 'CRON';
      actorId?: string;
      force?: boolean;
    }): Promise<{
      skipped: boolean;
      jobRun: {
        id: string;
        status: string;
        updated: number;
        errorMessage: string | null;
      } | null;
    }> => ({
      skipped: false,
      jobRun: {
        id: 'jr-1',
        status: 'SUCCESS',
        updated: 3,
        errorMessage: null,
      },
    }),
  ),
}));

vi.mock('@/server/auth/session', async () => {
  const { ApiError } = await import('@/server/http/api');
  const { ERROR_CODES } = await import('@/lib/types/errors');
  return {
    requireSession: async () => {
      if (!sessionMock.user) {
        throw new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401);
      }
      return sessionMock.user;
    },
  };
});

vi.mock('@/server/services/system/archive', () => ({
  getRetentionOverview: svcMock.getRetentionOverview,
  listArchiveBatches: svcMock.listArchiveBatches,
  openArchiveDownload: svcMock.openArchiveDownload,
}));

vi.mock('@/server/services/system/jobs', () => ({
  executeJob: svcMock.executeJob,
}));

import { GET as retentionGET } from '@/app/api/operation-logs/retention-overview/route';
import { POST as archiveRunPOST } from '@/app/api/operation-logs/archive-run/route';
import { GET as batchesGET } from '@/app/api/operation-logs/archive-batches/route';
import { GET as downloadGET } from '@/app/api/operation-logs/archive-batches/[id]/download/route';

function makeUser(roleCode: SessionUser['roleCode'], id: string): SessionUser {
  return {
    id,
    employeeNo: id,
    name: id,
    email: `${id}@example.com`,
    roleCode,
    permissions: [],
  };
}

function callDownload(id = 'ab-1') {
  return downloadGET(
    new Request(`http://x/api/operation-logs/archive-batches/${id}/download`),
    { params: Promise.resolve({ id }) },
  );
}

describe('留存治理与归档路由', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetRuntimePermissionsForTests();
    sessionMock.user = makeUser('ADMIN', 'admin-1');

    svcMock.getRetentionOverview.mockImplementation(async () => ({
      totalLogs: 10,
      earliestAt: '2021-01-01T00:00:00.000Z',
      retentionYears: 5,
      cutoff: '2021-12-29T16:00:00.000Z',
      purgeableCount: 3,
      archiveBatchCount: 2,
      archivedRecordsTotal: 40,
    }));
    svcMock.listArchiveBatches.mockImplementation(async (_user, params) => ({
      list: [],
      total: 0,
      page: params.page,
      pageSize: params.pageSize,
    }));
    svcMock.openArchiveDownload.mockImplementation(async () => {
      const bytes = new TextEncoder().encode('gzip-bytes');
      return {
        body: new ReadableStream({
          start(c) {
            c.enqueue(bytes);
            c.close();
          },
        }),
        fileName: 'archive.jsonl.gz',
        size: bytes.byteLength,
      };
    });
    svcMock.executeJob.mockImplementation(async () => ({
      skipped: false,
      jobRun: {
        id: 'jr-1',
        status: 'SUCCESS',
        updated: 3,
        errorMessage: null,
      },
    }));
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it('retention-overview：ADMIN 返回 200 与 7 字段概览透传', async () => {
    const res = await retentionGET(
      new Request('http://x/api/operation-logs/retention-overview'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      code: 0,
      data: {
        totalLogs: 10,
        earliestAt: '2021-01-01T00:00:00.000Z',
        retentionYears: 5,
        cutoff: '2021-12-29T16:00:00.000Z',
        purgeableCount: 3,
        archiveBatchCount: 2,
        archivedRecordsTotal: 40,
      },
    });
    expect(svcMock.getRetentionOverview).toHaveBeenCalledWith(sessionMock.user);
  });

  it('retention-overview：未登录返回 401 错误包装且不调用 service', async () => {
    sessionMock.user = null;
    const res = await retentionGET(
      new Request('http://x/api/operation-logs/retention-overview'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body).toEqual({
      code: 401,
      errorCode: ERROR_CODES.UNAUTHORIZED,
      message: '请先登录',
    });
    expect(svcMock.getRetentionOverview).not.toHaveBeenCalled();
  });

  it('retention-overview：SALES 无 OPERATION_LOG.READ 时路由层返回 403', async () => {
    sessionMock.user = makeUser('SALES', 's1');
    const res = await retentionGET(
      new Request('http://x/api/operation-logs/retention-overview'),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.FORBIDDEN);
    expect(svcMock.getRetentionOverview).not.toHaveBeenCalled();
  });

  it('archive-run：把 force:true、MANUAL、actorId 传给 executeJob 并返回 { jobRun }', async () => {
    const res = await archiveRunPOST(
      new Request('http://x/api/operation-logs/archive-run', { method: 'POST' }),
    );
    expect(res.status).toBe(200);
    expect(svcMock.executeJob).toHaveBeenCalledTimes(1);
    expect(svcMock.executeJob).toHaveBeenCalledWith({
      code: 'audit-log-archive',
      triggerType: 'MANUAL',
      actorId: 'admin-1',
      force: true,
    });
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(Object.keys(body.data)).toEqual(['jobRun']);
    expect(body.data.jobRun).toEqual({
      id: 'jr-1',
      status: 'SUCCESS',
      updated: 3,
      errorMessage: null,
    });
  });

  it('archive-run：executeJob 返回 jobRun 为 null 时仍包装为 { jobRun: null }', async () => {
    svcMock.executeJob.mockImplementation(async () => ({
      skipped: true,
      jobRun: null,
    }));
    const res = await archiveRunPOST(
      new Request('http://x/api/operation-logs/archive-run', { method: 'POST' }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ code: 0, data: { jobRun: null } });
    expect(svcMock.executeJob).toHaveBeenCalledTimes(1);
  });

  it('archive-run：SALES 无 OPERATION_LOG.UPDATE 返回 403 且不调用 executeJob', async () => {
    sessionMock.user = makeUser('SALES', 's1');
    const res = await archiveRunPOST(
      new Request('http://x/api/operation-logs/archive-run', { method: 'POST' }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.FORBIDDEN);
    expect(svcMock.executeJob).not.toHaveBeenCalled();
  });

  it('细粒度权限：仅授予 SALES OPERATION_LOG.READ 时可读概览/批次，不可执行归档/下载', async () => {
    setRuntimePermissions('SALES', [
      { resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] },
    ]);
    sessionMock.user = makeUser('SALES', 's1');

    const overviewRes = await retentionGET(
      new Request('http://x/api/operation-logs/retention-overview'),
    );
    expect(overviewRes.status).toBe(200);
    expect(svcMock.getRetentionOverview).toHaveBeenCalledTimes(1);

    const batchesRes = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches'),
    );
    expect(batchesRes.status).toBe(200);
    expect(svcMock.listArchiveBatches).toHaveBeenCalledTimes(1);

    const runRes = await archiveRunPOST(
      new Request('http://x/api/operation-logs/archive-run', { method: 'POST' }),
    );
    expect(runRes.status).toBe(403);
    expect(svcMock.executeJob).not.toHaveBeenCalled();

    const downloadRes = await callDownload();
    expect(downloadRes.status).toBe(403);
    expect(svcMock.openArchiveDownload).not.toHaveBeenCalled();
  });

  it('archive-batches：默认分页 page=1 pageSize=20 透传给 listArchiveBatches', async () => {
    const res = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches'),
    );
    expect(res.status).toBe(200);
    expect(svcMock.listArchiveBatches).toHaveBeenCalledWith(sessionMock.user, {
      page: 1,
      pageSize: 20,
    });
    const body = await res.json();
    expect(body).toEqual({
      code: 0,
      data: { list: [], total: 0, page: 1, pageSize: 20 },
    });
  });

  it('archive-batches：合法自定义分页 page=2 pageSize=50 透传并返回列表', async () => {
    svcMock.listArchiveBatches.mockImplementation(async (_user, params) => ({
      list: [{ id: 'ab-1', recordCount: 100 }],
      total: 51,
      page: params.page,
      pageSize: params.pageSize,
    }));
    const res = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches?page=2&pageSize=50'),
    );
    expect(res.status).toBe(200);
    expect(svcMock.listArchiveBatches).toHaveBeenCalledWith(sessionMock.user, {
      page: 2,
      pageSize: 50,
    });
    const body = await res.json();
    expect(body).toEqual({
      code: 0,
      data: {
        list: [{ id: 'ab-1', recordCount: 100 }],
        total: 51,
        page: 2,
        pageSize: 50,
      },
    });
  });

  it('archive-batches：page=0 被 zod 拒绝返回 400 且不调用 service', async () => {
    const res = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches?page=0'),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe(400);
    expect(body.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(svcMock.listArchiveBatches).not.toHaveBeenCalled();
  });

  it('archive-batches：pageSize=101 被 zod 拒绝返回 400 且不调用 service', async () => {
    const res = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches?pageSize=101'),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe(400);
    expect(body.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(svcMock.listArchiveBatches).not.toHaveBeenCalled();
  });

  it('archive-batches：SALES 无 OPERATION_LOG.READ 返回 403 且不调用 service', async () => {
    sessionMock.user = makeUser('SALES', 's1');
    const res = await batchesGET(
      new Request('http://x/api/operation-logs/archive-batches'),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.FORBIDDEN);
    expect(svcMock.listArchiveBatches).not.toHaveBeenCalled();
  });

  it('download：返回 200 二进制流与 gzip / attachment / Content-Length / no-store 响应头', async () => {
    const res = await callDownload('ab-1');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/gzip');
    expect(res.headers.get('Content-Disposition')).toContain('attachment');
    expect(res.headers.get('Content-Disposition')).toContain('archive.jsonl.gz');
    expect(res.headers.get('Content-Length')).toBe('10');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.text()).toBe('gzip-bytes');
    expect(svcMock.openArchiveDownload).toHaveBeenCalledWith(
      sessionMock.user,
      'ab-1',
    );
  });

  it('download：SALES 无 OPERATION_LOG.EXPORT 返回 403 且不调用 openArchiveDownload', async () => {
    sessionMock.user = makeUser('SALES', 's1');
    const res = await callDownload('ab-1');
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.FORBIDDEN);
    expect(svcMock.openArchiveDownload).not.toHaveBeenCalled();
  });

  it('download：未登录返回 401 且不调用 openArchiveDownload', async () => {
    sessionMock.user = null;
    const res = await callDownload('ab-1');
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.UNAUTHORIZED);
    expect(svcMock.openArchiveDownload).not.toHaveBeenCalled();
  });

  it('download：service 抛 ApiError(404) 时映射为 404 JSON 而非二进制流', async () => {
    svcMock.openArchiveDownload.mockImplementation(async () => {
      throw new ApiError(ERROR_CODES.NOT_FOUND, '归档批次不存在', 404);
    });
    const res = await callDownload('missing');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = await res.json();
    expect(body.errorCode).toBe(ERROR_CODES.NOT_FOUND);
    expect(body.message).toBe('归档批次不存在');
  });
});
