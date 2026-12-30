import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  customerFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  contractFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  attachmentFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  announcementFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  count: vi.fn(async () => 0),
  logFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  userFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    customer: { findMany: mocks.customerFindMany, count: mocks.count, groupBy: vi.fn(async () => []) },
    contract: { findMany: mocks.contractFindMany, count: mocks.count },
    attachment: { findMany: mocks.attachmentFindMany, count: mocks.count },
    announcement: { findMany: mocks.announcementFindMany, count: mocks.count },
    operationLog: { findMany: mocks.logFindMany },
    user: { findMany: mocks.userFindMany },
  },
}));

import { getTrashList, mergeTrashPage } from '@/server/services/admin/trash';
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';

const OPS = { id: 'ops-1', roleCode: 'OPS' } as unknown as SessionUser;

describe('业务回收站 4 实体列表', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions('OPS', [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ, ACTION.UPDATE] }]);
    mocks.count.mockResolvedValue(0);
    mocks.customerFindMany.mockResolvedValue([]);
    mocks.contractFindMany.mockResolvedValue([]);
    mocks.attachmentFindMany.mockResolvedValue([]);
    mocks.announcementFindMany.mockResolvedValue([]);
    mocks.logFindMany.mockResolvedValue([]);
    mocks.userFindMany.mockResolvedValue([]);
  });

  it('mergeTrashPage 按 deletedAt 降序 id 降序精确截取当前页', () => {
    const g1 = [{ id: 'a', deletedAt: '2026-12-01T00:00:00.000Z' }, { id: 'b', deletedAt: '2026-12-03T00:00:00.000Z' }];
    const g2 = [{ id: 'c', deletedAt: '2026-12-02T00:00:00.000Z' }];
    expect(mergeTrashPage([g1, g2], 1, 2).map((x) => x.id)).toEqual(['c', 'a']);
  });

  it('SALES 无 SYSTEM_DATA 时 403；OPS 有权限时返回分页结构与 counts', async () => {
    const sales = { id: 's1', roleCode: 'SALES' } as unknown as SessionUser;
    await expect(getTrashList(sales)).rejects.toMatchObject({ status: 403 });
    const r = await getTrashList(OPS, { page: 1, pageSize: 20 });
    expect(r).toMatchObject({ total: 0, page: 1, pageSize: 20, list: [] });
    expect(Object.keys(r.counts).sort()).toEqual(['Announcement', 'Attachment', 'Contract', 'Customer']);
  });

  it('提取删除人（查软删审计 actor）与 reason', async () => {
    mocks.customerFindMany.mockResolvedValueOnce([
      { id: 'c1', code: 'KH01', name: '客户甲', unifiedSocialCreditCode: null, updatedById: 'u-other', deletedAt: new Date('2026-12-28T00:00:00Z') },
    ]);
    mocks.count.mockResolvedValueOnce(1);
    mocks.logFindMany.mockResolvedValueOnce([
      { entity: 'Customer', entityId: 'c1', actorId: 'admin-x', at: new Date('2026-12-28T00:00:01Z'), diff: { after: { deleted: true, reason: '重复建档' } } },
    ]);
    mocks.userFindMany.mockResolvedValueOnce([{ id: 'admin-x', name: '王管', employeeNo: 'E001' }]);
    const r = await getTrashList(OPS, { entityType: 'Customer', page: 1, pageSize: 20 });
    expect(r.list[0]?.deletedBy).toEqual({ name: '王管', employeeNo: 'E001' });
    expect(r.list[0]?.reason).toBe('重复建档');
  });

  it('mergeTrashPage 同时间按 id 降序且不修改入参数组', () => {
    const g1 = [{ id: 'a', deletedAt: '2026-12-03T00:00:00.000Z' }];
    const g2 = [
      { id: 'c', deletedAt: '2026-12-03T00:00:00.000Z' },
      { id: 'b', deletedAt: '2026-12-03T00:00:00.000Z' },
    ];
    const snapshot = g2.map((x) => x.id);
    expect(mergeTrashPage([g1, g2], 0, 2).map((x) => x.id)).toEqual(['c', 'b']);
    expect(g2.map((x) => x.id)).toEqual(snapshot);
  });

  it('全类型非空跨类型第 1/2 页按窗口取数、合并排序后无交集且 total/counts 精确', async () => {
    const baseMs = Date.UTC(2026, 11, 29, 12, 0, 0);
    const customerRows = Array.from({ length: 25 }, (_, i) => ({
      id: `cust-${String(i).padStart(3, '0')}`,
      code: `KH${String(i).padStart(3, '0')}`,
      name: `客户${i}`,
      unifiedSocialCreditCode: null,
      updatedById: null,
      deletedAt: new Date(baseMs - i * 4 * 60_000),
    }));
    const contractRows = Array.from({ length: 25 }, (_, j) => ({
      id: `cont-${String(j).padStart(3, '0')}`,
      title: `合同${j}`,
      contractNo: `HT${String(j).padStart(3, '0')}`,
      status: 'DRAFT',
      customerName: `客户${j}`,
      updatedById: null,
      deletedAt: new Date(baseMs - (j * 4 + 2) * 60_000),
      customer: null,
    }));

    mocks.count.mockResolvedValue(15);
    mocks.customerFindMany.mockImplementation(async (args?: { skip?: number; take?: number }) => {
      const skip = args?.skip ?? 0;
      return customerRows.slice(skip, skip + (args?.take ?? customerRows.length));
    });
    mocks.contractFindMany.mockImplementation(async (args?: { skip?: number; take?: number }) => {
      const skip = args?.skip ?? 0;
      return contractRows.slice(skip, skip + (args?.take ?? contractRows.length));
    });

    const expectedOrderedIds = [
      ...customerRows.map((r) => ({ id: r.id, deletedAt: r.deletedAt.toISOString() })),
      ...contractRows.map((r) => ({ id: r.id, deletedAt: r.deletedAt.toISOString() })),
    ]
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.id.localeCompare(a.id))
      .map((x) => x.id);

    const page1 = await getTrashList(OPS, { page: 1, pageSize: 20 });
    const page2 = await getTrashList(OPS, { page: 2, pageSize: 20 });

    for (const findMany of [
      mocks.customerFindMany,
      mocks.contractFindMany,
      mocks.attachmentFindMany,
      mocks.announcementFindMany,
    ]) {
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ skip: 0, take: 20 }));
      expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ skip: 0, take: 40 }));
    }

    expect(page1).toMatchObject({
      total: 60,
      page: 1,
      pageSize: 20,
      counts: { Customer: 15, Contract: 15, Attachment: 15, Announcement: 15 },
    });
    expect(page2).toMatchObject({
      total: 60,
      page: 2,
      pageSize: 20,
      counts: { Customer: 15, Contract: 15, Attachment: 15, Announcement: 15 },
    });
    expect(page1.list).toHaveLength(20);
    expect(page2.list).toHaveLength(20);
    expect(page1.list.map((x) => x.id)).toEqual(expectedOrderedIds.slice(0, 20));
    expect(page2.list.map((x) => x.id)).toEqual(expectedOrderedIds.slice(20, 40));

    const page1Ids = new Set(page1.list.map((x) => x.id));
    expect(page2.list.filter((x) => page1Ids.has(x.id))).toEqual([]);
  });

  it('非法 entityType 抛 400；空页不查审计与用户', async () => {
    await expect(getTrashList(OPS, { entityType: 'Invoice' })).rejects.toMatchObject({ status: 400 });
    expect(mocks.count).not.toHaveBeenCalled();

    const r = await getTrashList(OPS, { page: 2, pageSize: 10 });
    expect(r.list).toEqual([]);
    expect(mocks.logFindMany).not.toHaveBeenCalled();
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });

  it('无直接审计时 Customer/Contract 回退 updatedById，Attachment/Announcement 不回退上传/发布人且脱敏 reason 置 null', async () => {
    const deletedAt = new Date('2026-12-28T10:00:00.000Z');
    mocks.contractFindMany.mockResolvedValueOnce([
      {
        id: 'ct1', title: '', contractNo: 'HT01', status: 'ACTIVE', customerName: '客户乙', updatedById: 'u-updater',
        deletedAt, customer: { name: '客户乙', deletedAt },
      },
    ]);
    mocks.attachmentFindMany.mockResolvedValueOnce([
      {
        id: 'a1', originalName: '报告.pdf', size: 2048, isDeliverable: true, employeeProfileId: null, deletedAt,
        contract: { contractNo: 'HT01', deletedAt }, invoice: null, uploadedById: 'uploader-1',
      },
    ]);
    mocks.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);
    mocks.announcementFindMany.mockResolvedValueOnce([
      { id: 'n1', title: '元旦通知', publishAt: new Date('2026-12-20T00:00:00.000Z'), pinned: true, deletedAt, publishUserId: 'pub-1' },
    ]);
    mocks.logFindMany.mockResolvedValueOnce([
      { entity: 'Attachment', entityId: 'a1', actorId: 'att-actor', at: deletedAt, diff: { after: { deleted: true, reason: '***REDACTED***' } } },
    ]);
    mocks.userFindMany.mockResolvedValueOnce([
      { id: 'att-actor', name: '删附件人', employeeNo: 'E900' },
      { id: 'u-updater', name: '最后修改人', employeeNo: 'E100' },
    ]);

    const r = await getTrashList(OPS, { page: 1, pageSize: 20 });
    expect(mocks.logFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    const byId = new Map(r.list.map((x) => [x.id, x]));
    expect(byId.get('a1')?.deletedBy).toEqual({ name: '删附件人', employeeNo: 'E900' });
    expect(byId.get('a1')?.reason).toBeNull();
    expect(byId.get('a1')?.codeLabel).toBe('2 KB');
    expect(byId.get('a1')?.parentDeleted).toBe(true);
    expect(byId.get('ct1')?.deletedBy).toEqual({ name: '最后修改人', employeeNo: 'E100' });
    expect(byId.get('ct1')?.name).toBe('HT01');
    expect(byId.get('ct1')?.statusText).toBe('生效中');
    expect(byId.get('ct1')?.parentDeleted).toBe(true);
    expect(byId.get('n1')?.deletedBy).toBeNull();
    expect(byId.get('n1')?.statusText).toBe('置顶公告');
  });
});
