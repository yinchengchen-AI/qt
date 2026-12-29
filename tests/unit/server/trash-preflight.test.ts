import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  customerFindUnique: vi.fn(),
  customerFindFirst: vi.fn(),
  contractFindUnique: vi.fn(),
  contractFindFirst: vi.fn(),
  attachmentFindUnique: vi.fn(),
  announcementFindUnique: vi.fn(),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    customer: { findUnique: mocks.customerFindUnique, findFirst: mocks.customerFindFirst },
    contract: { findUnique: mocks.contractFindUnique, findFirst: mocks.contractFindFirst },
    attachment: { findUnique: mocks.attachmentFindUnique },
    announcement: { findUnique: mocks.announcementFindUnique },
  },
}));
vi.mock('@/server/audit', () => ({ audit: vi.fn(async () => ({})) }));

import { preflightTrashRestore } from '@/server/services/admin/trash';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';

const ADMIN = { id: 'a1', roleCode: 'ADMIN' } as unknown as SessionUser;
const VALID_CC = '91330100MA27X8KJ1N';

describe('恢复预检冲突与父级判断', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions('ADMIN', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ, ACTION.UPDATE, ACTION.DELETE] },
    ]);
  });

  it('合同号已被占用时返回 conflicts 与建议新编号，父客户已删时 requiresParentRestore=true', async () => {
    mocks.contractFindUnique.mockResolvedValueOnce({
      id: 'c1',
      contractNo: 'HT-100',
      customerId: 'cust1',
      deletedAt: new Date(),
      customer: { name: '客户A', deletedAt: new Date() },
    });
    mocks.contractFindFirst.mockResolvedValueOnce({ id: 'other' }); // 查重发现被占
    const { results } = await preflightTrashRestore(ADMIN, [{ entityType: 'Contract', id: 'c1' }]);
    expect(results[0]?.canRestore).toBe(true);
    expect(results[0]?.conflicts[0]).toMatchObject({ field: 'contractNo', currentValue: 'HT-100' });
    expect(results[0]?.conflicts[0]?.suggestedValue).toBeTruthy();
    expect(results[0]?.conflicts[0]?.suggestedValue).not.toBe('HT-100');
    expect(results[0]?.conflicts[0]?.suggestedValue).toBe('HT-100-R');
    expect(results[0]?.requiresParentRestore).toBe(true);
    expect(results[0]?.parent).toEqual({
      entityType: 'Customer',
      id: 'cust1',
      label: '客户A',
      isDeleted: true,
    });
    // 1 次原号查重 + 1 次候选 -R 查重（未占用），不许多调
    expect(mocks.contractFindFirst).toHaveBeenCalledTimes(2);
  });

  it('已恢复（deletedAt 为 null）的记录预检 canRestore=false 且不再查冲突', async () => {
    mocks.contractFindUnique.mockResolvedValueOnce({
      id: 'c2',
      contractNo: 'HT-101',
      customerId: 'cust1',
      deletedAt: null,
      customer: { name: '客户A', deletedAt: null },
    });
    const { results } = await preflightTrashRestore(ADMIN, [{ entityType: 'Contract', id: 'c2' }]);
    expect(results[0]?.canRestore).toBe(false);
    expect(results[0]?.error).toBe('记录未处于回收站状态');
    expect(results[0]?.conflicts).toEqual([]);
    expect(mocks.contractFindFirst).not.toHaveBeenCalled();
  });

  it('记录不存在返回 canRestore=false 与“记录不存在”，不继续查冲突', async () => {
    mocks.contractFindUnique.mockResolvedValueOnce(null);
    mocks.customerFindUnique.mockResolvedValueOnce(null);
    const { results } = await preflightTrashRestore(ADMIN, [
      { entityType: 'Contract', id: 'missing-c' },
      { entityType: 'Customer', id: 'missing-cust' },
    ]);
    expect(results).toEqual([
      {
        entityType: 'Contract',
        id: 'missing-c',
        label: 'missing-c',
        canRestore: false,
        error: '记录不存在',
        conflicts: [],
      },
      {
        entityType: 'Customer',
        id: 'missing-cust',
        label: 'missing-cust',
        canRestore: false,
        error: '记录不存在',
        conflicts: [],
      },
    ]);
    expect(mocks.contractFindFirst).not.toHaveBeenCalled();
    expect(mocks.customerFindFirst).not.toHaveBeenCalled();
  });

  it('Invoice / Payment / 未知类型一律报“不支持的回收类型”且不查库', async () => {
    const { results } = await preflightTrashRestore(ADMIN, [
      { entityType: 'Invoice', id: 'inv1' },
      { entityType: 'Payment', id: 'pay1' },
      { entityType: 'Unknown', id: 'u1' },
    ]);
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.canRestore).toBe(false);
      expect(r.error).toBe('不支持的回收类型');
      expect(r.conflicts).toEqual([]);
      expect(r.label).toBe(r.id);
    }
    expect(mocks.contractFindUnique).not.toHaveBeenCalled();
    expect(mocks.customerFindUnique).not.toHaveBeenCalled();
    expect(mocks.attachmentFindUnique).not.toHaveBeenCalled();
    expect(mocks.announcementFindUnique).not.toHaveBeenCalled();
  });

  it('合同号未占用时不产生 conflict 且只查重一次；title 存在时 label 拼接编号', async () => {
    mocks.contractFindUnique.mockResolvedValueOnce({
      id: 'c3',
      title: '安全咨询合同',
      contractNo: 'HT-102',
      customerId: 'cust1',
      deletedAt: new Date(),
      customer: { name: '客户A', deletedAt: null },
    });
    mocks.contractFindFirst.mockResolvedValueOnce(null);
    const { results } = await preflightTrashRestore(ADMIN, [{ entityType: 'Contract', id: 'c3' }]);
    expect(results[0]).toMatchObject({
      label: '安全咨询合同（HT-102）',
      canRestore: true,
      conflicts: [],
    });
    expect(results[0]?.parent).toBeUndefined();
    expect(results[0]?.requiresParentRestore).toBeFalsy();
    expect(mocks.contractFindFirst).toHaveBeenCalledTimes(1);
  });

  it('候选编号依次尝试 -R、-R2 且最长不超过 50 字符；20 次全占用时 suggestedValue 为空串', async () => {
    const longNo = 'HT-' + '9'.repeat(70);
    mocks.contractFindUnique.mockResolvedValueOnce({
      id: 'c4',
      contractNo: longNo,
      customerId: 'cust1',
      deletedAt: new Date(),
      customer: { name: '客户A', deletedAt: null },
    });
    mocks.contractFindFirst
      .mockResolvedValueOnce({ id: 'occ-0' }) // 原号占用
      .mockResolvedValueOnce({ id: 'occ-1' }) // -R 占用
      .mockResolvedValueOnce(null); // -R2 可用

    const first = await preflightTrashRestore(ADMIN, [{ entityType: 'Contract', id: 'c4' }]);
    expect(first.results[0]?.conflicts[0]?.suggestedValue).toBe(longNo.slice(0, 46) + '-R2');
    expect(first.results[0]?.conflicts[0]?.suggestedValue.length).toBeLessThanOrEqual(50);
    expect(mocks.contractFindFirst).toHaveBeenCalledTimes(3);

    vi.clearAllMocks();
    mocks.contractFindUnique.mockResolvedValueOnce({
      id: 'c5',
      contractNo: 'HT-FULL',
      customerId: 'cust1',
      deletedAt: new Date(),
      customer: { name: '客户A', deletedAt: null },
    });
    mocks.contractFindFirst.mockResolvedValue({ id: 'always-occupied' });
    const second = await preflightTrashRestore(ADMIN, [{ entityType: 'Contract', id: 'c5' }]);
    expect(second.results[0]?.conflicts[0]?.suggestedValue).toBe('');
    expect(mocks.contractFindFirst).toHaveBeenCalledTimes(21);
  });

  it('Customer 信用代码被未删记录占用时报 conflict，信用代码为空则不查重', async () => {
    mocks.customerFindUnique.mockResolvedValueOnce({
      id: 'cust1',
      name: '客户甲',
      unifiedSocialCreditCode: VALID_CC,
      deletedAt: new Date(),
    });
    mocks.customerFindFirst.mockResolvedValueOnce({ id: 'other-cust' });
    const conflicted = await preflightTrashRestore(ADMIN, [{ entityType: 'Customer', id: 'cust1' }]);
    expect(conflicted.results[0]).toMatchObject({ label: '客户甲', canRestore: true });
    expect(conflicted.results[0]?.conflicts).toEqual([
      {
        field: 'unifiedSocialCreditCode',
        label: '统一社会信用代码',
        currentValue: VALID_CC,
        suggestedValue: '',
      },
    ]);
    expect(mocks.customerFindFirst).toHaveBeenCalledWith({
      where: { unifiedSocialCreditCode: VALID_CC, deletedAt: null, id: { not: 'cust1' } },
      select: { id: true },
    });

    mocks.customerFindUnique.mockResolvedValueOnce({
      id: 'cust2',
      name: '客户乙',
      unifiedSocialCreditCode: null,
      deletedAt: new Date(),
    });
    const noCc = await preflightTrashRestore(ADMIN, [{ entityType: 'Customer', id: 'cust2' }]);
    expect(noCc.results[0]).toMatchObject({ canRestore: true, conflicts: [] });
    expect(mocks.customerFindFirst).toHaveBeenCalledTimes(1);
  });

  it('Attachment 父合同已删时附 parent 提示但不强制 requiresParentRestore；Announcement 取 title', async () => {
    mocks.attachmentFindUnique.mockResolvedValueOnce({
      id: 'att1',
      originalName: '检测报告.pdf',
      deletedAt: new Date(),
      contractId: 'c9',
      contract: { deletedAt: new Date(), contractNo: 'HT-900' },
    });
    mocks.announcementFindUnique.mockResolvedValueOnce({
      id: 'ann1',
      title: '春节假期通知',
      deletedAt: new Date(),
    });
    const { results } = await preflightTrashRestore(ADMIN, [
      { entityType: 'Attachment', id: 'att1' },
      { entityType: 'Announcement', id: 'ann1' },
    ]);
    expect(results[0]).toMatchObject({
      label: '检测报告.pdf',
      canRestore: true,
      conflicts: [],
      parent: { entityType: 'Contract', id: 'c9', label: 'HT-900', isDeleted: true },
    });
    expect(results[0]?.requiresParentRestore).toBeFalsy();
    expect(results[1]).toMatchObject({ label: '春节假期通知', canRestore: true, conflicts: [] });
  });

  it('预检最多处理前 100 条', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ entityType: 'Invoice', id: `inv-${i}` }));
    const { results } = await preflightTrashRestore(ADMIN, items);
    expect(results).toHaveLength(100);
    expect(results[99]?.id).toBe('inv-99');
  });

  it('权限守门：无 SYSTEM_DATA.UPDATE 抛 403 且不查库；非 ADMIN 授权后可预检', async () => {
    const sales = { id: 's1', roleCode: 'SALES' } as unknown as SessionUser;
    await expect(preflightTrashRestore(sales, [{ entityType: 'Contract', id: 'c1' }])).rejects.toMatchObject({
      status: 403,
    });
    expect(mocks.contractFindUnique).not.toHaveBeenCalled();

    setRuntimePermissions('OPS', [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.UPDATE] }]);
    const ops = { id: 'ops1', roleCode: 'OPS' } as unknown as SessionUser;
    mocks.announcementFindUnique.mockResolvedValueOnce(null);
    const { results } = await preflightTrashRestore(ops, [{ entityType: 'Announcement', id: 'x' }]);
    expect(results[0]?.canRestore).toBe(false);
  });
});
