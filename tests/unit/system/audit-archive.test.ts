import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';
import type { ArchiveBatchItem } from '@/server/services/system/archive';

type FakeLogRow = {
  id: string;
  actorId: string;
  entity: string;
  entityId: string;
  action: string;
  diff: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  method: string | null;
  path: string | null;
  status: string;
  errorMessage: string | null;
  at: Date;
};

type FakeBatchRow = {
  id: string;
  fromAt: Date;
  toAt: Date;
  recordCount: number;
  fileSize: number;
  bucket: string;
  objectKey: string;
  sha256: string | null;
  triggeredById: string | null;
  jobRunId: string | null;
  createdAt: Date;
};

const s3Send = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => ({
  logFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  logDeleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => ({ count: args.where.id.in.length })),
  logCount: vi.fn(async (_args?: { where?: unknown }) => 0),
  logFindFirst: vi.fn(async () => null as { at: Date } | null),
  logAggregate: vi.fn(async () => ({ _count: 0 })),
  batchCreate: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'ab-1', ...args.data })),
  batchFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  batchCount: vi.fn(async () => 0),
  batchFindUnique: vi.fn(async (_args?: { where: { id: string } }) => null as Record<string, unknown> | null),
  batchAggregate: vi.fn(async () => ({ _sum: { recordCount: null as number | null } })),
  userFindMany: vi.fn(async () => [] as Array<{ id: string; name: string; employeeNo: string }>),
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((_key?: string): number => 5),
  audit: vi.fn(async (_tx?: unknown, _input?: Record<string, unknown>) => ({})),
}));

vi.mock('@/server/storage/minio', () => ({
  getS3Client: () => ({ send: s3Send }),
  getBucket: () => 'test-bucket',
}));
vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: mocks.ensureConfigFresh,
  getConfig: mocks.getConfig,
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    operationLog: {
      findMany: mocks.logFindMany,
      deleteMany: mocks.logDeleteMany,
      count: mocks.logCount,
      findFirst: mocks.logFindFirst,
      aggregate: mocks.logAggregate,
    },
    archiveBatch: {
      create: mocks.batchCreate,
      findMany: mocks.batchFindMany,
      count: mocks.batchCount,
      findUnique: mocks.batchFindUnique,
      aggregate: mocks.batchAggregate,
    },
    user: { findMany: mocks.userFindMany },
  },
}));

import {
  computeRetentionCutoff,
  getRetentionOverview,
  listArchiveBatches,
  openArchiveDownload,
  runAuditLogArchive,
} from '@/server/services/system/archive';

function fakeOldRows(n: number): FakeLogRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `log-${i}`,
    actorId: 'u1',
    entity: 'Customer',
    entityId: 'c1',
    action: 'X',
    diff: null,
    ip: null,
    userAgent: null,
    requestId: null,
    method: null,
    path: null,
    status: 'SUCCESS',
    errorMessage: null,
    at: new Date(Date.UTC(2020, 0, 1) + i * 1000),
  }));
}

function fakeBatch(overrides: Partial<FakeBatchRow> = {}): FakeBatchRow {
  return {
    id: 'ab-1',
    fromAt: new Date('2020-01-01T00:00:00.000Z'),
    toAt: new Date('2020-12-31T23:59:59.000Z'),
    recordCount: 42,
    fileSize: 128,
    bucket: 'archive-bucket',
    objectKey: 'audit-archive/2021/01/operation-log-2021-01-01-1609459200000-deadbeef.jsonl.gz',
    sha256: 'deadbeef',
    triggeredById: 'u-admin',
    jobRunId: 'jr-1',
    createdAt: new Date('2026-12-29T04:00:00.000Z'),
    ...overrides,
  };
}

function sessionUser(roleCode: SessionUser['roleCode'] = 'SALES', id = 'u-sales'): SessionUser {
  return {
    id,
    employeeNo: 'E001',
    name: '测试用户',
    email: `${id}@example.com`,
    roleCode,
    permissions: [],
  };
}

function mockS3Success() {
  let lastPutBodyLength = -1;
  s3Send.mockImplementation(async (cmd: { input?: { Body?: Buffer }; constructor: { name: string } }) => {
    if (cmd.constructor.name === 'PutObjectCommand') {
      lastPutBodyLength = cmd.input?.Body?.length ?? 0;
      return { ETag: 'ok' };
    }
    return { ContentLength: lastPutBodyLength };
  });
}

describe('审计日志归档安全顺序', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    s3Send.mockReset();
    _resetRuntimePermissionsForTests();

    mocks.logFindMany.mockReset();
    mocks.logFindMany.mockImplementation(async () => fakeOldRows(3));
    mocks.logDeleteMany.mockReset();
    mocks.logDeleteMany.mockImplementation(async (args) => ({ count: args.where.id.in.length }));
    mocks.logCount.mockReset();
    mocks.logCount.mockImplementation(async () => 0);
    mocks.logFindFirst.mockReset();
    mocks.logFindFirst.mockImplementation(async () => null);
    mocks.batchCreate.mockReset();
    mocks.batchCreate.mockImplementation(async (args) => ({ id: 'ab-1', ...args.data }));
    mocks.batchFindMany.mockReset();
    mocks.batchFindMany.mockImplementation(async () => []);
    mocks.batchCount.mockReset();
    mocks.batchCount.mockImplementation(async () => 0);
    mocks.batchFindUnique.mockReset();
    mocks.batchFindUnique.mockImplementation(async () => null);
    mocks.batchAggregate.mockReset();
    mocks.batchAggregate.mockImplementation(async () => ({ _sum: { recordCount: null } }));
    mocks.userFindMany.mockReset();
    mocks.userFindMany.mockImplementation(async () => []);
    mocks.ensureConfigFresh.mockReset();
    mocks.ensureConfigFresh.mockImplementation(async () => {});
    mocks.getConfig.mockReset();
    mocks.getConfig.mockImplementation(() => 5);
    mocks.audit.mockReset();
    mocks.audit.mockImplementation(async () => ({}));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    _resetRuntimePermissionsForTests();
  });

  it('东八区 cutoff 回推 N 年并落在当日 0 点', () => {
    const now = new Date('2026-12-29T15:30:00+08:00');
    const cutoff = computeRetentionCutoff(now, 5);
    expect(cutoff.toISOString()).toBe('2021-12-28T16:00:00.000Z');
  });

  it('闰日 2/29 回推到非闰年收敛到 2/28，回推到闰年保留 2/29', () => {
    const leapNow = new Date('2024-02-29T10:00:00+08:00');
    expect(computeRetentionCutoff(leapNow, 3).toISOString()).toBe('2021-02-27T16:00:00.000Z');
    expect(computeRetentionCutoff(leapNow, 5).toISOString()).toBe('2019-02-27T16:00:00.000Z');
    expect(computeRetentionCutoff(leapNow, 4).toISOString()).toBe('2020-02-28T16:00:00.000Z');
  });

  it('非法保留年限拒绝生成 cutoff', () => {
    expect(() => computeRetentionCutoff(new Date('2026-12-29T00:00:00+08:00'), Number.NaN)).toThrow();
    expect(() => computeRetentionCutoff(new Date('2026-12-29T00:00:00+08:00'), -1)).toThrow();
  });

  it('PutObject 上传失败时绝不调用 operationLog.deleteMany', async () => {
    s3Send.mockRejectedValueOnce(new Error('MinIO 连接失败'));
    await expect(runAuditLogArchive({ now: new Date('2026-12-29T00:00:00Z') })).rejects.toThrow('MinIO 连接失败');
    expect(s3Send).toHaveBeenCalledTimes(1);
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
    expect(mocks.batchCreate).not.toHaveBeenCalled();
  });

  it.each([999999, undefined])('HeadObject ContentLength 为 %s 时绝不删库也不建批次', async (contentLength) => {
    s3Send
      .mockResolvedValueOnce({ ETag: 'etag1' })
      .mockResolvedValueOnce({ ContentLength: contentLength });
    await expect(runAuditLogArchive({})).rejects.toThrow();
    expect(mocks.batchCreate).not.toHaveBeenCalled();
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
  });

  it('上传与 HeadObject 校验通过后：先建批次记录，再按确切 id 列表删库并写审计', async () => {
    let lastPutBodyLength = -1;
    const order: string[] = [];
    s3Send.mockImplementation(async (cmd: { input?: { Body?: Buffer }; constructor: { name: string } }) => {
      if (cmd.constructor.name === 'PutObjectCommand') {
        order.push('put');
        lastPutBodyLength = cmd.input?.Body?.length ?? 0;
        return { ETag: 'ok' };
      }
      order.push('head');
      return { ContentLength: lastPutBodyLength };
    });
    const r = await runAuditLogArchive({ actorId: 'admin-1' });
    expect(order).toEqual(['put', 'head']);
    expect(mocks.batchCreate).toHaveBeenCalledTimes(1);
    expect(mocks.logDeleteMany).toHaveBeenCalledTimes(1);
    const delArgs = mocks.logDeleteMany.mock.calls[0]![0] as { where: { id: { in: string[] } } };
    expect(delArgs.where).toEqual({ id: { in: ['log-0', 'log-1', 'log-2'] } });
    expect(r.updated).toBe(3);
    expect(mocks.audit).toHaveBeenCalled();
  });

  it('archiveBatch.create 失败时绝不调用 operationLog.deleteMany', async () => {
    mockS3Success();
    mocks.batchCreate.mockRejectedValueOnce(new Error('DB 写批次失败'));
    await expect(runAuditLogArchive({})).rejects.toThrow('DB 写批次失败');
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('0 行超期日志时不调 S3、不建批次也不删库', async () => {
    mocks.logFindMany.mockResolvedValueOnce([]);
    const r = await runAuditLogArchive({ now: new Date('2026-12-29T00:00:00Z') });
    expect(r).toEqual({
      scanned: 0,
      updated: 0,
      summary: { recordCount: 0, remainingCount: 0 },
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(mocks.batchCreate).not.toHaveBeenCalled();
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
  });

  it('全链路顺序为读取→上传→校验→建批次→按 id 删除→统计剩余→写审计，且包内容与 key 元数据完整', async () => {
    const events: string[] = [];
    const putInputs: Array<{ Bucket?: string; Key?: string; Body?: Buffer; ContentType?: string }> = [];
    let lastPutBodyLength = -1;
    s3Send.mockImplementation(async (cmd: {
      constructor: { name: string };
      input: { Bucket?: string; Key?: string; Body?: Buffer; ContentType?: string };
    }) => {
      if (cmd.constructor.name === 'PutObjectCommand') {
        events.push('put');
        putInputs.push(cmd.input);
        lastPutBodyLength = cmd.input.Body?.length ?? 0;
        return { ETag: 'ok' };
      }
      events.push('head');
      return { ContentLength: lastPutBodyLength };
    });
    mocks.batchCreate.mockImplementationOnce(async (args) => {
      events.push('create');
      return { id: 'ab-1', ...args.data };
    });
    mocks.logDeleteMany.mockImplementationOnce(async (args) => {
      events.push('delete');
      return { count: args.where.id.in.length };
    });
    mocks.logCount.mockImplementationOnce(async () => {
      events.push('count');
      return 17;
    });
    mocks.audit.mockImplementationOnce(async () => {
      events.push('audit');
      return {};
    });

    const now = new Date('2026-12-29T15:30:00+08:00');
    const r = await runAuditLogArchive({ now, actorId: 'admin-1', jobRunId: 'jr-9' });

    expect(events).toEqual(['put', 'head', 'create', 'delete', 'count', 'audit']);
    const expectedCutoff = new Date('2021-12-28T16:00:00.000Z');
    expect(mocks.logFindMany).toHaveBeenCalledWith({
      where: { at: { lt: expectedCutoff } },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
      take: 100_000,
    });
    expect(mocks.ensureConfigFresh).toHaveBeenCalledTimes(1);
    expect(mocks.getConfig).toHaveBeenCalledWith('operationLog.retentionYears');
    expect(mocks.logCount).toHaveBeenCalledWith({ where: { at: { lt: expectedCutoff } } });

    const put = putInputs[0]!;
    const gz = put.Body!;
    expect(put.Bucket).toBe('test-bucket');
    expect(put.ContentType).toBe('application/gzip');
    const sha256 = createHash('sha256').update(gz).digest('hex');
    expect(put.Key).toBe(`audit-archive/2026/12/operation-log-2026-12-29-${now.getTime()}-${sha256.slice(0, 8)}.jsonl.gz`);

    const lines = gunzipSync(gz).toString('utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: 'log-0', at: '2020-01-01T00:00:00.000Z' });

    const batchData = mocks.batchCreate.mock.calls[0]![0].data;
    expect(batchData).not.toHaveProperty('id');
    expect(batchData).toEqual({
      fromAt: new Date('2020-01-01T00:00:00.000Z'),
      toAt: new Date('2020-01-01T00:00:02.000Z'),
      recordCount: 3,
      fileSize: gz.length,
      bucket: 'test-bucket',
      objectKey: put.Key,
      sha256,
      triggeredById: 'admin-1',
      jobRunId: 'jr-9',
    });
    expect(r).toEqual({
      scanned: 3,
      updated: 3,
      summary: { archiveBatchId: 'ab-1', recordCount: 3, fileSize: gz.length, remainingCount: 17 },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorId: 'admin-1',
        action: 'AUDIT_LOG_ARCHIVE',
        entity: 'OperationLog',
        entityId: 'ab-1',
        before: { recordCount: 3 },
        after: expect.objectContaining({ objectKey: put.Key, fileSize: gz.length, sha256, deletedCount: 3 }),
      }),
    );
  });

  it('无 actorId / jobRunId 时归档批次记空触发人、审计 actor 回退 SYSTEM_USER_ID', async () => {
    mockS3Success();
    await runAuditLogArchive({});
    expect(mocks.batchCreate.mock.calls[0]![0].data).toMatchObject({
      triggeredById: null,
      jobRunId: null,
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actorId: 'system', action: 'AUDIT_LOG_ARCHIVE' }),
    );
  });

  it('超过 5000 条时按 5000 分块仅按 id 删除，并累加 deleteMany 返回的真实删除数', async () => {
    const rows = fakeOldRows(5001);
    mocks.logFindMany.mockResolvedValueOnce(rows);
    mocks.logDeleteMany
      .mockReset()
      .mockImplementationOnce(async () => ({ count: 4998 }))
      .mockImplementationOnce(async () => ({ count: 1 }));
    mockS3Success();

    const r = await runAuditLogArchive({ now: new Date('2026-12-29T00:00:00Z') });

    expect(mocks.logDeleteMany).toHaveBeenCalledTimes(2);
    const firstWhere = mocks.logDeleteMany.mock.calls[0]![0].where;
    const secondWhere = mocks.logDeleteMany.mock.calls[1]![0].where;
    expect(Object.keys(firstWhere)).toEqual(['id']);
    expect(firstWhere.id.in).toHaveLength(5000);
    expect(firstWhere.id.in[0]).toBe('log-0');
    expect(firstWhere.id.in[4999]).toBe('log-4999');
    expect(secondWhere).toEqual({ id: { in: ['log-5000'] } });
    expect(r.updated).toBe(4999);
    expect(r.scanned).toBe(5001);
    expect(r.summary).toMatchObject({ recordCount: 4999 });
  });

  it('删除完成后最终审计写库失败只记录 console.error，不把已删数据误报为任务失败', async () => {
    mockS3Success();
    mocks.audit.mockRejectedValueOnce(new Error('audit DB down'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await runAuditLogArchive({ actorId: 'admin-1' });
      expect(r.updated).toBe(3);
      expect(r.summary).toMatchObject({ archiveBatchId: 'ab-1', recordCount: 3 });
      expect(mocks.logDeleteMany).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    } finally {
      consoleSpy.mockRestore();
    }
  });
});

describe('留存治理查询、批次列表与归档下载', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    s3Send.mockReset();
    _resetRuntimePermissionsForTests();
    mocks.logCount.mockReset();
    mocks.logCount.mockImplementation(async () => 0);
    mocks.logFindFirst.mockReset();
    mocks.logFindFirst.mockImplementation(async () => null);
    mocks.batchFindMany.mockReset();
    mocks.batchFindMany.mockImplementation(async () => []);
    mocks.batchCount.mockReset();
    mocks.batchCount.mockImplementation(async () => 0);
    mocks.batchFindUnique.mockReset();
    mocks.batchFindUnique.mockImplementation(async () => null);
    mocks.batchAggregate.mockReset();
    mocks.batchAggregate.mockImplementation(async () => ({ _sum: { recordCount: null } }));
    mocks.userFindMany.mockReset();
    mocks.userFindMany.mockImplementation(async () => []);
    mocks.ensureConfigFresh.mockReset();
    mocks.ensureConfigFresh.mockImplementation(async () => {});
    mocks.getConfig.mockReset();
    mocks.getConfig.mockImplementation(() => 5);
    mocks.audit.mockReset();
    mocks.audit.mockImplementation(async () => ({}));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    _resetRuntimePermissionsForTests();
  });

  it('无 OPERATION_LOG.READ / EXPORT 权限的 SALES 三个入口全部 403 且不访问 S3', async () => {
    const user = sessionUser('SALES');
    await expect(getRetentionOverview(user)).rejects.toMatchObject({ status: 403 });
    await expect(listArchiveBatches(user, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
    await expect(openArchiveDownload(user, 'ab-1')).rejects.toMatchObject({ status: 403 });
    expect(s3Send).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('getRetentionOverview 用 OPERATION_LOG.READ（非角色硬编码）返回完整 7 字段', async () => {
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T15:30:00+08:00'));
    mocks.logCount.mockImplementation(async (args) => (args?.where ? 12 : 120));
    mocks.logFindFirst.mockImplementation(async () => ({ at: new Date('2019-03-01T08:00:00.000Z') }));
    mocks.batchCount.mockImplementation(async () => 4);
    mocks.batchAggregate.mockImplementation(async () => ({ _sum: { recordCount: 345 } }));

    const r = await getRetentionOverview(sessionUser('SALES'));

    expect(r).toEqual({
      totalLogs: 120,
      earliestAt: '2019-03-01T08:00:00.000Z',
      retentionYears: 5,
      cutoff: '2021-12-28T16:00:00.000Z',
      purgeableCount: 12,
      archiveBatchCount: 4,
      archivedRecordsTotal: 345,
    });
    expect(mocks.ensureConfigFresh).toHaveBeenCalledTimes(1);
    expect(mocks.logCount).toHaveBeenCalledWith({ where: { at: { lt: new Date('2021-12-28T16:00:00.000Z') } } });
    expect(mocks.logFindFirst).toHaveBeenCalledWith({
      orderBy: { at: 'asc' },
      select: { at: true },
    });
  });

  it('getRetentionOverview 无最早日志或聚合为空时回退 null / 0', async () => {
    mocks.logCount.mockImplementation(async (args) => (args?.where ? 0 : 0));
    const r = await getRetentionOverview(sessionUser('ADMIN'));
    expect(r.earliestAt).toBeNull();
    expect(r.archivedRecordsTotal).toBe(0);
    expect(r.totalLogs).toBe(0);
  });

  it('listArchiveBatches 分页收敛、ISO 时间序列化并一次批量补齐执行人姓名', async () => {
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    const b1 = fakeBatch({ id: 'ab-1', triggeredById: 'u-1' });
    const b2 = fakeBatch({ id: 'ab-2', triggeredById: 'u-missing', sha256: null, jobRunId: null });
    mocks.batchFindMany.mockResolvedValueOnce([b1, b2]);
    mocks.batchCount.mockResolvedValueOnce(23);
    mocks.userFindMany.mockResolvedValueOnce([{ id: 'u-1', name: '张三', employeeNo: 'E001' }]);

    const r = await listArchiveBatches(sessionUser('SALES'), { page: 0, pageSize: 500 });

    const expected: ArchiveBatchItem[] = [
      {
        id: 'ab-1',
        fromAt: '2020-01-01T00:00:00.000Z',
        toAt: '2020-12-31T23:59:59.000Z',
        recordCount: 42,
        fileSize: 128,
        bucket: 'archive-bucket',
        objectKey: b1.objectKey,
        sha256: 'deadbeef',
        triggeredById: 'u-1',
        triggeredByName: '张三',
        jobRunId: 'jr-1',
        createdAt: '2026-12-29T04:00:00.000Z',
      },
      {
        id: 'ab-2',
        fromAt: '2020-01-01T00:00:00.000Z',
        toAt: '2020-12-31T23:59:59.000Z',
        recordCount: 42,
        fileSize: 128,
        bucket: 'archive-bucket',
        objectKey: b2.objectKey,
        sha256: null,
        triggeredById: 'u-missing',
        triggeredByName: null,
        jobRunId: null,
        createdAt: '2026-12-29T04:00:00.000Z',
      },
    ];
    expect(r).toEqual({ list: expected, total: 23, page: 1, pageSize: 100 });
    expect(mocks.batchFindMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 100,
    });
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['u-1', 'u-missing'] } },
      select: { id: true, name: true, employeeNo: true },
    });
  });

  it('listArchiveBatches 正常分页 skip 计算正确且空批次不查用户表', async () => {
    const r = await listArchiveBatches(sessionUser('ADMIN'), { page: 3, pageSize: 15 });
    expect(r).toEqual({ list: [], total: 0, page: 3, pageSize: 15 });
    expect(mocks.batchFindMany).toHaveBeenCalledWith({
      orderBy: { createdAt: 'desc' },
      skip: 30,
      take: 15,
    });
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });

  it('仅有 OPERATION_LOG.READ 无 EXPORT 时不能下载归档包', async () => {
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    await expect(openArchiveDownload(sessionUser('SALES'), 'ab-1')).rejects.toMatchObject({ status: 403 });
    expect(s3Send).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('仅有 OPERATION_LOG.EXPORT 时下载 Node Readable 前已写 ARCHIVE_DOWNLOAD 审计并返回 Web 流', async () => {
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.EXPORT] }]);
    const payload = Buffer.from('node-readable-gzip-bytes');
    mocks.batchFindUnique.mockResolvedValueOnce(fakeBatch({ fileSize: payload.length, recordCount: 42 }));
    const events: string[] = [];
    s3Send.mockImplementationOnce(async () => {
      events.push('s3');
      return { Body: Readable.from([payload]), ContentLength: payload.length };
    });
    mocks.audit.mockImplementationOnce(async () => {
      events.push('audit');
      return {};
    });

    const r = await openArchiveDownload(sessionUser('SALES', 'user-export'), 'ab-1');

    expect(events).toEqual(['s3', 'audit']);
    expect(r.body).toBeInstanceOf(ReadableStream);
    expect(r.fileName).toBe('operation-log-2021-01-01-1609459200000-deadbeef.jsonl.gz');
    expect(r.size).toBe(payload.length);
    expect(s3Send).toHaveBeenCalledTimes(1);
    const cmd = s3Send.mock.calls[0]![0] as GetObjectCommand;
    expect(cmd).toBeInstanceOf(GetObjectCommand);
    expect(cmd.input).toMatchObject({
      Bucket: 'archive-bucket',
      Key: 'audit-archive/2021/01/operation-log-2021-01-01-1609459200000-deadbeef.jsonl.gz',
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorId: 'user-export',
        action: 'ARCHIVE_DOWNLOAD',
        entity: 'ArchiveBatch',
        entityId: 'ab-1',
        after: { objectKey: fakeBatch().objectKey, recordCount: 42, fileSize: payload.length },
      }),
    );

    const received = Buffer.from(await new Response(r.body).arrayBuffer());
    expect(received.equals(payload)).toBe(true);
  });

  it('openArchiveDownload 兼容已是 Web ReadableStream 的 Body，并在 bucket 为空时回退 getBucket()', async () => {
    const payload = Buffer.from('web-stream-bytes');
    mocks.batchFindUnique.mockResolvedValueOnce(fakeBatch({ bucket: '' }));
    s3Send.mockResolvedValueOnce({
      Body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
    });

    const r = await openArchiveDownload(sessionUser('ADMIN'), 'ab-1');
    const received = Buffer.from(await new Response(r.body).arrayBuffer());

    expect(received.equals(payload)).toBe(true);
    expect(s3Send.mock.calls[0]![0]).toBeInstanceOf(GetObjectCommand);
    expect((s3Send.mock.calls[0]![0] as GetObjectCommand).input.Bucket).toBe('test-bucket');
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ARCHIVE_DOWNLOAD' }),
    );
  });

  it('归档批次不存在返回 404，不访问 S3 也不写下载审计', async () => {
    mocks.batchFindUnique.mockResolvedValueOnce(null);
    await expect(openArchiveDownload(sessionUser('ADMIN'), 'missing')).rejects.toMatchObject({
      status: 404,
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('MinIO 对象 Body 为空返回 404 且不写成功下载审计', async () => {
    mocks.batchFindUnique.mockResolvedValueOnce(fakeBatch());
    s3Send.mockResolvedValueOnce({});
    await expect(openArchiveDownload(sessionUser('ADMIN'), 'ab-1')).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
