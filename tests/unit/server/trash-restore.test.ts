import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  audit: vi.fn(async () => ({})),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: { $transaction: mocks.transaction },
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));

import { restoreTrashItems, restoreRecord } from '@/server/services/admin/trash';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';

const ADMIN = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
const VALID_CC = '91330100MA27X8KJ1N';
const VALID_CC_2 = '91330100MA27X8KJ2R';

function makeTx() {
  type UpdateArgs = { where: { id: string }; data: Record<string, unknown> };
  return {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    customer: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(async (_args: UpdateArgs) => ({})),
    },
    contract: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(async (_args: UpdateArgs) => ({})),
    },
    attachment: {
      findUnique: vi.fn(),
      update: vi.fn(async (_args: UpdateArgs) => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    announcement: {
      findUnique: vi.fn(),
      update: vi.fn(async (_args: UpdateArgs) => ({})),
    },
    invoice: {
      findUnique: vi.fn(),
      update: vi.fn(async (_args: UpdateArgs) => ({})),
      updateMany: vi.fn(async () => ({ count: 2 })),
    },
    payment: {
      updateMany: vi.fn(async () => ({ count: 3 })),
    },
  };
}

type MockTx = ReturnType<typeof makeTx>;
let tx: MockTx;

function grantSystemDataUpdate(role: string) {
  setRuntimePermissions(role, [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] }]);
}

describe('回收站事务恢复 restoreTrashItems / restoreRecord', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    tx = makeTx();
    mocks.transaction.mockImplementation(async (fn: (txClient: unknown) => Promise<unknown>) => fn(tx));
    mocks.audit.mockResolvedValue({});
    grantSystemDataUpdate('ADMIN');
  });

  it('权限校验在循环外：无权限直接抛 403 不进 failed 数组；非 ADMIN 授权后放行', async () => {
    const sales = { id: 's1', roleCode: 'SALES' } as unknown as SessionUser;
    await expect(restoreTrashItems(sales, [{ entityType: 'Customer', id: 'no-such' }])).rejects.toMatchObject({
      status: 403,
    });
    await expect(restoreRecord(sales, 'Customer', 'no-such')).rejects.toMatchObject({ status: 403 });
    expect(mocks.transaction).not.toHaveBeenCalled();

    grantSystemDataUpdate('OPS');
    const ops = { id: 'ops1', roleCode: 'OPS' } as unknown as SessionUser;
    tx.announcement.findUnique.mockResolvedValueOnce({
      id: 'ann1',
      title: '公告A',
      deletedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    const r = await restoreTrashItems(ops, [{ entityType: 'Announcement', id: 'ann1' }]);
    expect(r.succeededCount).toBe(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ actorId: 'ops1', action: 'TRASH_RESTORE', entity: 'Announcement' })
    );
  });

  it('Invoice / Payment / 未知类型不可恢复，restoreRecord 抛 422 CONFLICT', async () => {
    const r = await restoreTrashItems(ADMIN, [
      { entityType: 'Invoice', id: 'inv1' },
      { entityType: 'Payment', id: 'pay1' },
      { entityType: 'Bogus', id: 'b1' },
    ]);
    expect(r.succeededCount).toBe(0);
    expect(r.failedCount).toBe(3);
    for (const f of r.failed) expect(f.reason).toBe('不支持的回收类型');
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();

    await expect(restoreRecord(ADMIN, 'Invoice', 'inv1')).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
      message: '不支持的回收类型',
    });
  });

  it('记录不存在或已恢复时失败；restoreRecord 包装为 422 CONFLICT 并带原因', async () => {
    tx.customer.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'c2',
      name: '未删客户',
      unifiedSocialCreditCode: null,
      deletedAt: null,
    });
    const r = await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'missing' },
      { entityType: 'Customer', id: 'c2' },
    ]);
    expect(r.succeededCount).toBe(0);
    expect(r.failed).toEqual([
      { entityType: 'Customer', id: 'missing', name: 'Customer#missing', reason: '记录不存在或已被恢复' },
      { entityType: 'Customer', id: 'c2', name: 'Customer#c2', reason: '记录不存在或已被恢复' },
    ]);
    expect(tx.customer.update).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);

    tx.customer.findUnique.mockResolvedValueOnce(null);
    await expect(restoreRecord(ADMIN, 'Customer', 'missing')).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
      message: '记录不存在或已被恢复',
    });
  });

  it('Contract 父客户已删：未勾选 restoreWithParent 拒绝；勾选后同事务恢复父客户；父级信用代码冲突拒绝', async () => {
    const baseRow = {
      id: 'k1',
      contractNo: 'HT-1',
      status: 'DRAFT',
      customerId: 'p1',
      deletedAt: new Date('2026-12-20T08:00:00.000Z'),
      customer: {
        id: 'p1',
        name: '父客户',
        deletedAt: new Date('2026-12-19T08:00:00.000Z'),
        unifiedSocialCreditCode: VALID_CC,
      },
    };
    tx.contract.findUnique.mockResolvedValue(baseRow);

    const blocked = await restoreTrashItems(ADMIN, [{ entityType: 'Contract', id: 'k1' }]);
    expect(blocked.failed[0]?.reason).toBe('所属客户也在回收站，请勾选同时恢复所属客户');
    expect(tx.contract.update).not.toHaveBeenCalled();
    expect(tx.customer.update).not.toHaveBeenCalled();

    tx.customer.findFirst.mockResolvedValueOnce({ id: 'other' });
    const ccBlocked = await restoreTrashItems(ADMIN, [
      { entityType: 'Contract', id: 'k1', restoreWithParent: true },
    ]);
    expect(ccBlocked.failed[0]?.reason).toBe('父客户的信用代码已被占用，请先单独恢复客户并处理冲突');
    expect(tx.customer.update).not.toHaveBeenCalled();
    expect(tx.contract.update).not.toHaveBeenCalled();

    tx.customer.findFirst.mockResolvedValueOnce(null); // 父客户信用代码未占用
    tx.contract.findFirst.mockResolvedValueOnce(null); // 原合同号未占用
    const okRes = await restoreTrashItems(ADMIN, [
      { entityType: 'Contract', id: 'k1', restoreWithParent: true },
    ]);
    expect(okRes).toMatchObject({
      succeededCount: 1,
      failedCount: 0,
      succeeded: [{ entityType: 'Contract', id: 'k1', name: 'HT-1' }],
    });
    expect(tx.customer.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
    expect(tx.contract.update).toHaveBeenCalledWith({
      where: { id: 'k1' },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
  });

  it('Contract overrides 校验与 trim、原号兜底、保持原 status 与精确原 deletedAt 连带恢复', async () => {
    const deletedAt = new Date('2026-12-21T09:30:00.000Z');
    tx.contract.findUnique.mockResolvedValue({
      id: 'k2',
      contractNo: 'HT-OLD',
      status: 'ACTIVE',
      customerId: 'p1',
      deletedAt,
      customer: { id: 'p1', name: '客户', deletedAt: null, unifiedSocialCreditCode: null },
    });

    // 撞新号
    tx.contract.findFirst.mockResolvedValueOnce({ id: 'other' });
    const dupNew = await restoreTrashItems(ADMIN, [
      { entityType: 'Contract', id: 'k2', overrides: { contractNo: 'HT-TAKEN' } },
    ]);
    expect(dupNew.failed[0]?.reason).toBe('新合同编号已被使用');

    // 超长新号
    const tooLong = await restoreTrashItems(ADMIN, [
      { entityType: 'Contract', id: 'k2', overrides: { contractNo: 'x'.repeat(51) } },
    ]);
    expect(tooLong.failed[0]?.reason).toContain('长度');
    expect(tx.contract.findFirst).toHaveBeenCalledTimes(1);

    // 无 override 原号被占
    tx.contract.findFirst.mockResolvedValueOnce({ id: 'other2' });
    const dupOld = await restoreTrashItems(ADMIN, [{ entityType: 'Contract', id: 'k2' }]);
    expect(dupOld.failed[0]?.reason).toBe('合同编号已被其他记录占用，请修改编号后恢复');

    // 成功带 override + 级联子项
    tx.contract.findFirst.mockResolvedValueOnce(null);
    const okRes = await restoreTrashItems(ADMIN, [
      { entityType: 'Contract', id: 'k2', overrides: { contractNo: '  HT-NEW  ' } },
    ]);
    expect(okRes.succeeded).toEqual([{ entityType: 'Contract', id: 'k2', name: 'HT-NEW' }]);
    expect(tx.contract.findFirst).toHaveBeenLastCalledWith({
      where: { contractNo: 'HT-NEW', deletedAt: null, id: { not: 'k2' } },
      select: { id: true },
    });
    expect(tx.contract.update).toHaveBeenCalledWith({
      where: { id: 'k2' },
      data: { deletedAt: null, updatedById: 'admin-1', contractNo: 'HT-NEW' },
    });
    const contractUpdateData = tx.contract.update.mock.calls[0]?.[0]?.data;
    expect(contractUpdateData).not.toHaveProperty('status');

    expect(tx.attachment.updateMany).toHaveBeenCalledWith({
      where: { contractId: 'k2', deletedAt },
      data: { deletedAt: null },
    });
    expect(tx.invoice.updateMany).toHaveBeenCalledWith({
      where: { contractId: 'k2', status: 'DRAFT', deletedAt },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
    expect(tx.payment.updateMany).toHaveBeenCalledWith({
      where: { contractId: 'k2', status: 'PLANNED', deletedAt },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
    expect(tx.attachment.update).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(tx, {
      actorId: 'admin-1',
      action: 'TRASH_RESTORE',
      entity: 'Contract',
      entityId: 'k2',
      before: { deleted: true, deletedAt: deletedAt.toISOString() },
      after: {
        deleted: false,
        restoredChildCounts: { attachments: 1, invoices: 2, payments: 3 },
        overrides: { contractNo: '  HT-NEW  ' },
        statusPreserved: true,
      },
    });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 5000,
      timeout: 20000,
    });
  });

  it('Customer overrides.unifiedSocialCreditCode 的 hasCcKey / null / 空串 / 格式 / 查重语义', async () => {
    const row = {
      id: 'cust1',
      name: '客户甲',
      code: 'KH001',
      unifiedSocialCreditCode: VALID_CC,
      deletedAt: new Date('2026-12-22T00:00:00.000Z'),
    };

    // null → 置 null 且不查重
    tx.customer.findUnique.mockResolvedValueOnce(row);
    const clearNull = await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'cust1', overrides: { unifiedSocialCreditCode: null } },
    ]);
    expect(clearNull.succeeded[0]?.name).toBe('客户甲');
    expect(tx.customer.update).toHaveBeenLastCalledWith({
      where: { id: 'cust1' },
      data: { deletedAt: null, updatedById: 'admin-1', unifiedSocialCreditCode: null },
    });
    expect(tx.customer.findFirst).not.toHaveBeenCalled();

    // 空白字符串 → 置 null
    tx.customer.findUnique.mockResolvedValueOnce(row);
    await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'cust1', overrides: { unifiedSocialCreditCode: '   ' } },
    ]);
    expect(tx.customer.update).toHaveBeenLastCalledWith({
      where: { id: 'cust1' },
      data: { deletedAt: null, updatedById: 'admin-1', unifiedSocialCreditCode: null },
    });

    // 非法格式 → 拒绝
    tx.customer.findUnique.mockResolvedValueOnce(row);
    const invalid = await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'cust1', overrides: { unifiedSocialCreditCode: 'INVALID' } },
    ]);
    expect(invalid.failed[0]?.reason).toBe('统一社会信用代码格式错误');

    // 合法但撞未删记录 → 拒绝
    tx.customer.findUnique.mockResolvedValueOnce(row);
    tx.customer.findFirst.mockResolvedValueOnce({ id: 'other' });
    const dupCc = await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'cust1', overrides: { unifiedSocialCreditCode: VALID_CC_2 } },
    ]);
    expect(dupCc.failed[0]?.reason).toBe('统一社会信用代码已被占用');
    expect(invalid.succeededCount).toBe(0);

    // 未传该 key：原值被占抛特定提示；未占用时 update data 不含该字段
    tx.customer.findUnique.mockResolvedValueOnce(row);
    tx.customer.findFirst.mockResolvedValueOnce({ id: 'other' });
    const origDup = await restoreTrashItems(ADMIN, [{ entityType: 'Customer', id: 'cust1', overrides: {} }]);
    expect(origDup.failed[0]?.reason).toBe('统一社会信用代码已被其他记录占用，请修改后再恢复');
    expect(tx.customer.update).toHaveBeenCalledTimes(2);

    tx.customer.findUnique.mockResolvedValueOnce(row);
    tx.customer.findFirst.mockResolvedValueOnce(null);
    await restoreTrashItems(ADMIN, [{ entityType: 'Customer', id: 'cust1' }]);
    expect(tx.customer.update).toHaveBeenLastCalledWith({
      where: { id: 'cust1' },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
    expect(tx.customer.update.mock.calls.at(-1)?.[0]).toEqual({
      where: { id: 'cust1' },
      data: { deletedAt: null, updatedById: 'admin-1' },
    });
  });

  it('Attachment（父合同已删）与 Announcement 主表只更新 { deletedAt: null }，无连带子表更新与 updatedById', async () => {
    tx.attachment.findUnique.mockResolvedValueOnce({
      id: 'att1',
      originalName: '合同扫描件.pdf',
      deletedAt: new Date('2026-12-23T00:00:00.000Z'),
      contractId: 'k-deleted',
      invoiceId: null,
      isDeliverable: false,
      mimeType: 'application/pdf',
      size: 2048,
      uploadedById: 'user-uploader',
      uploadedAt: new Date('2026-12-01T00:00:00.000Z'),
    });
    tx.contract.findUnique.mockResolvedValueOnce({
      deletedAt: new Date('2026-12-22T00:00:00.000Z'),
      attachments: [],
    });
    tx.announcement.findUnique.mockResolvedValueOnce({
      id: 'ann1',
      title: '放假公告',
      deletedAt: new Date('2026-12-23T00:00:00.000Z'),
    });
    const r = await restoreRecord(ADMIN, 'Attachment', 'att1');
    expect(r).toEqual({ restored: true, name: '合同扫描件.pdf' });
    expect(tx.attachment.update).toHaveBeenCalledWith({ where: { id: 'att1' }, data: { deletedAt: null } });
    expect(tx.attachment.updateMany).not.toHaveBeenCalled();
    expect(tx.contract.findUnique).toHaveBeenCalledWith({
      where: { id: 'k-deleted' },
      select: { deletedAt: true, attachments: true },
    });
    expect(tx.contract.update).not.toHaveBeenCalled();
    expect(tx.invoice.update).not.toHaveBeenCalled();
    expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.updateMany).not.toHaveBeenCalled();

    const r2 = await restoreRecord(ADMIN, 'Announcement', 'ann1');
    expect(r2).toEqual({ restored: true, name: '放假公告' });
    expect(tx.announcement.update).toHaveBeenCalledWith({ where: { id: 'ann1' }, data: { deletedAt: null } });
    expect(mocks.audit).toHaveBeenLastCalledWith(
      tx,
      expect.objectContaining({
        entity: 'Announcement',
        after: {
          deleted: false,
          restoredChildCounts: { attachments: 0, invoices: 0, payments: 0 },
          statusPreserved: true,
        },
      })
    );
  });

  it('批量串行执行且部分失败互不回滚；P2002 映射为友好中文提示', async () => {
    const order: string[] = [];
    mocks.transaction.mockImplementation(async (fn: (txClient: unknown) => Promise<unknown>) => {
      const callIdx = mocks.transaction.mock.calls.length;
      order.push(`start-${callIdx}`);
      if (callIdx === 1) throw new Error('模拟第一条失败');
      if (callIdx === 3 || callIdx === 4) {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '7.0.0',
        });
      }
      const res = await fn(tx);
      order.push(`end-${callIdx}`);
      return res;
    });

    tx.customer.findUnique.mockResolvedValue({
      id: 'cust2',
      name: '客户乙',
      unifiedSocialCreditCode: null,
      deletedAt: new Date('2026-12-24T00:00:00.000Z'),
    });

    const r = await restoreTrashItems(ADMIN, [
      { entityType: 'Customer', id: 'fail-tx' },
      { entityType: 'Customer', id: 'cust2' },
      { entityType: 'Customer', id: 'p2002-cust' },
      { entityType: 'Contract', id: 'p2002-contract' },
    ]);
    expect(r.succeededCount).toBe(1);
    expect(r.failedCount).toBe(3);
    expect(r.succeeded[0]).toEqual({ entityType: 'Customer', id: 'cust2', name: '客户乙' });
    expect(r.failed.map((f) => f.reason)).toEqual([
      '模拟第一条失败',
      '统一社会信用代码已被占用，请修改后再恢复',
      '合同编号已被占用，请修改编号后再恢复',
    ]);
    expect(order).toEqual(['start-1', 'start-2', 'end-2', 'start-3', 'start-4']);
  });
});
