// 回收站恢复重设计 — 真实 PG 集成测试 (仅连 qt_biz_ci_test, 经 /tmp/qt-sdd-scripts/with-ci-db.mjs 运行)
//
// 覆盖:
//   1) 合同附件级联软删 (409 CASCADE_REQUIRED → includeAttachments) + 恢复连带子项 + 审计 reason
//   2) contractNo 部分唯一索引放行同号新建 → 预检冲突 + restoreRecord 422 + override 恢复成功
//   3) 信用代码部分唯一索引 + override unifiedSocialCreditCode: null / "" 置空恢复 + code 不变 + 审计脱敏
//   4) 父客户已删需 restoreWithParent + 批量部分成功部分失败 + 状态保留
//   5) 仅连带恢复同 deletedAt 且 DRAFT/PLANNED 子项: 更早删除的附件不恢复, ISSUED/CONFIRMED 不恢复, CLOSED 状态保留
//   6) Attachment 单独恢复 (不改父合同) / Announcement 恢复 (无 updatedById) / Invoice/Payment 禁止回收站恢复
//
// 不做静默 skip: DB 或 ADMIN fixture 不可达时 beforeAll 直接抛错, 保证所有用例真实执行。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '@/server/db/prisma';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import { softDeleteContract } from '@/server/services/contract';
import { softDeleteCustomer } from '@/server/services/customer';
import { softDeleteAttachment } from '@/server/storage/presign';
import { isValidCreditCode } from '@/lib/customer/credit-code';
import {
  preflightTrashRestore,
  restoreTrashItems,
  restoreRecord,
} from '@/server/services/admin/trash';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';

const TAG_PREFIX = 'TEST-T4-TRASH-';
const TAG = `${TAG_PREFIX}${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const CC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
const CC_ALPHABET = '0123456789ABCDEFGHJKLMNPQRTUWXY';
function makeCreditCode(body17: string): string {
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += CC_ALPHABET.indexOf(body17[i]!) * CC_WEIGHTS[i]!;
  return body17 + CC_ALPHABET[(31 - (sum % 31)) % 31]!;
}

let ccSeq = 100000000 + Math.floor(Math.random() * 10000000);
function nextCreditCode(): string {
  ccSeq += 1;
  const code = makeCreditCode(`91330100${String(ccSeq).padStart(9, '0')}`);
  if (!isValidCreditCode(code)) throw new Error(`生成的测试信用代码未过校验位: ${code}`);
  return code;
}

let adminUser: SessionUser;
const createdCustomerIds: string[] = [];
const createdContractIds: string[] = [];
const createdAttachmentIds: string[] = [];
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdAnnouncementIds: string[] = [];

async function mkCustomer(suffix: string, unifiedSocialCreditCode?: string | null) {
  const c = await prisma.customer.create({
    data: {
      code: `${TAG}-C${suffix}`.slice(0, 50),
      name: `${TAG}-客户${suffix}`,
      customerType: 'ENTERPRISE',
      province: '浙江省',
      city: '杭州市',
      contactPhone: '13800000000',
      createdById: adminUser.id,
      updatedById: adminUser.id,
      ownerUserId: adminUser.id,
      ...(unifiedSocialCreditCode !== undefined ? { unifiedSocialCreditCode } : {}),
    },
  });
  createdCustomerIds.push(c.id);
  return c;
}

async function mkContract(
  customer: { id: string; name: string },
  suffix: string,
  opts?: { contractNo?: string; status?: string }
) {
  const c = await prisma.contract.create({
    data: {
      contractNo: opts?.contractNo ?? `${TAG}-${suffix}`.slice(0, 50),
      customerId: customer.id,
      customerName: customer.name,
      title: `${TAG}-title-${suffix}`,
      serviceType: 'OTHER',
      signDate: new Date('2026-01-01T00:00:00.000Z'),
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T00:00:00.000Z'),
      totalAmount: 10000,
      taxAmount: 566.04,
      amountExcludingTax: 9433.96,
      paymentMethod: 'LUMP_SUM',
      attachments: [],
      status: opts?.status ?? 'DRAFT',
      ownerUserId: adminUser.id,
      signerId: adminUser.id,
      createdById: adminUser.id,
      updatedById: adminUser.id,
    },
  });
  createdContractIds.push(c.id);
  return c;
}

async function mkAttachment(contractId: string | null, suffix: string) {
  const att = await prisma.attachment.create({
    data: {
      objectKey: `test/trash-redesign/${TAG}-${suffix}.txt`,
      bucket: 'test-bucket',
      originalName: `${TAG}-${suffix}.txt`,
      mimeType: 'text/plain',
      size: 10,
      uploadedById: adminUser.id, uploadCompletedAt: new Date(),
      isDeliverable: false,
      ...(contractId ? { contractId } : {}),
    },
  });
  createdAttachmentIds.push(att.id);
  return att;
}

function snapshotOf(att: {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedById: string;
  uploadedAt: Date;
}) {
  return {
    id: att.id,
    name: att.originalName,
    mimeType: att.mimeType,
    size: att.size,
    uploadedBy: att.uploadedById,
    uploadedAt: att.uploadedAt.toISOString(),
  };
}

function readSnapshots(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    : [];
}

async function mkInvoice(
  contract: { id: string; customerId: string; customerName: string },
  suffix: string,
  status: string,
  deletedAt?: Date
) {
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV-${suffix}`,
      contractId: contract.id,
      customerId: contract.customerId,
      customerName: contract.customerName,
      invoiceType: 'VAT_GENERAL',
      amount: 1000,
      taxRate: 0.06,
      taxAmount: 60,
      amountExcludingTax: 940,
      applyDate: new Date('2026-01-01T00:00:00.000Z'),
      ...(status === 'ISSUED' ? { actualIssueDate: new Date('2026-01-05T00:00:00.000Z') } : {}),
      titleType: 'COMPANY',
      titleName: `${TAG}-抬头`,
      status,
      applicantUserId: adminUser.id,
      ...(status === 'ISSUED' ? { financeUserId: adminUser.id } : {}),
      createdById: adminUser.id,
      updatedById: adminUser.id,
      ...(deletedAt ? { deletedAt } : {}),
    },
  });
  createdInvoiceIds.push(inv.id);
  return inv;
}

async function mkPayment(
  contract: { id: string; customerId: string },
  suffix: string,
  status: string,
  deletedAt?: Date
) {
  const pay = await prisma.payment.create({
    data: {
      paymentNo: `${TAG}-PAY-${suffix}`,
      customerId: contract.customerId,
      contractId: contract.id,
      amount: 1000,
      receivedAt: new Date('2026-01-01T00:00:00.000Z'),
      method: 'BANK_TRANSFER',
      status,
      recorderUserId: adminUser.id,
      createdById: adminUser.id,
      updatedById: adminUser.id,
      ...(deletedAt ? { deletedAt } : {}),
    },
  });
  createdPaymentIds.push(pay.id);
  return pay;
}

async function mkAnnouncement(suffix: string) {
  const ann = await prisma.announcement.create({
    data: {
      title: `${TAG}-公告-${suffix}`,
      content: `${TAG} 测试公告正文`,
      publishUserId: adminUser.id,
      targetRoles: [],
    },
  });
  createdAnnouncementIds.push(ann.id);
  return ann;
}

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: 'ADMIN' }, deletedAt: null, status: 'ACTIVE' },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  if (!adminRow) throw new Error('CI 测试库缺少 ACTIVE 的 ADMIN 用户');
  adminUser = { ...adminRow, roleCode: 'ADMIN', permissions: [] };
  setRuntimePermissions('ADMIN', [
    { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ, ACTION.UPDATE, ACTION.DELETE] },
    { resource: RESOURCE.CONTRACT, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.DELETE] },
    { resource: RESOURCE.CUSTOMER, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.DELETE] },
  ]);
});

afterAll(async () => {
  try {
    const allEntityIds = [
      ...createdCustomerIds,
      ...createdContractIds,
      ...createdAttachmentIds,
      ...createdAnnouncementIds,
    ];
    if (allEntityIds.length > 0) {
      await prisma.operationLog.deleteMany({ where: { entityId: { in: allEntityIds } } });
    }
    if (createdContractIds.length > 0) {
      await prisma.contractReviewLog.deleteMany({ where: { contractId: { in: createdContractIds } } });
    }
    if (createdPaymentIds.length > 0) {
      await prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } });
    }
    if (createdInvoiceIds.length > 0) {
      await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
    }
    if (createdAttachmentIds.length > 0) {
      await prisma.contractOcrResult.deleteMany({ where: { attachmentId: { in: createdAttachmentIds } } });
      await prisma.attachment.deleteMany({ where: { id: { in: createdAttachmentIds } } });
    }
    if (createdAnnouncementIds.length > 0) {
      await prisma.announcement.deleteMany({ where: { id: { in: createdAnnouncementIds } } });
    }
    if (createdContractIds.length > 0) {
      await prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }
  } finally {
    _resetRuntimePermissionsForTests();
  }
});

describe('回收站恢复重设计（真实 PG 约束与事务）', () => {
  it('合同带附件删除需确认级联、同 deletedAt 软删，恢复后合同与附件还原且删除原因在审计可见', async () => {
    const cust = await mkCustomer('C1');
    const c = await mkContract(cust, 'K1');
    const att = await mkAttachment(c.id, 'K1-ATT');

    await expect(softDeleteContract(adminUser, c.id)).rejects.toMatchObject({
      status: 409,
      errorCode: ERROR_CODES.CONFLICT,
      details: expect.objectContaining({ reason: 'CASCADE_REQUIRED', attachments: 1 }),
    });

    await softDeleteContract(adminUser, c.id, { includeAttachments: true, reason: '误建合同' });
    const cDeleted = await prisma.contract.findUnique({ where: { id: c.id } });
    const attDeleted = await prisma.attachment.findUnique({ where: { id: att.id } });
    expect(cDeleted?.deletedAt).not.toBeNull();
    expect(attDeleted?.deletedAt).not.toBeNull();
    expect(attDeleted?.deletedAt?.getTime()).toBe(cDeleted?.deletedAt?.getTime());

    const pre = await preflightTrashRestore(adminUser, [{ entityType: 'Contract', id: c.id }]);
    expect(pre.results[0]).toMatchObject({ canRestore: true, conflicts: [] });
    expect(pre.results[0]?.requiresParentRestore).toBeFalsy();

    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Contract', id: c.id }]);
    expect(restored).toMatchObject({
      succeededCount: 1,
      failedCount: 0,
      succeeded: [{ entityType: 'Contract', id: c.id, name: c.contractNo }],
    });

    const cAfter = await prisma.contract.findUnique({ where: { id: c.id } });
    const attAfter = await prisma.attachment.findUnique({ where: { id: att.id } });
    expect(cAfter?.deletedAt).toBeNull();
    expect(attAfter?.deletedAt).toBeNull();

    const logs = await prisma.operationLog.findMany({
      where: { entity: 'Contract', entityId: c.id },
      orderBy: { at: 'asc' },
    });
    const softLog = logs.find((l) => l.action === 'CONTRACT_SOFT_DELETE');
    const restoreLog = logs.find((l) => l.action === 'TRASH_RESTORE');
    expect(softLog).toBeDefined();
    expect(restoreLog).toBeDefined();
    const softDiff = softLog?.diff as { after?: Record<string, unknown> } | null;
    expect(softDiff?.after?.reason).toBe('误建合同');
    const restoreDiff = restoreLog?.diff as {
      before?: Record<string, unknown>;
      after?: Record<string, unknown>;
    } | null;
    expect(restoreDiff?.before).toMatchObject({ deleted: true });
    expect(restoreDiff?.after).toMatchObject({
      deleted: false,
      restoredChildCounts: { attachments: 1, invoices: 0, payments: 0 },
      statusPreserved: true,
    });
    expect(softLog!.at.getTime()).toBeLessThanOrEqual(restoreLog!.at.getTime());
  });

  it('合同号部分唯一索引放行同号新建，恢复旧合同预检报冲突、无 override 抛 422、override 后成功', async () => {
    const cust = await mkCustomer('C2');
    const sharedNo = `${TAG}-DUP`.slice(0, 50);
    const newNo = `${TAG}-DUP-NEW`.slice(0, 50);
    const oldC = await mkContract(cust, 'K2-OLD', { contractNo: sharedNo });
    await softDeleteContract(adminUser, oldC.id, { reason: '停用旧合同' });

    const newC = await mkContract(cust, 'K2-NEW', { contractNo: sharedNo });
    expect(newC.contractNo).toBe(sharedNo);

    const pre = await preflightTrashRestore(adminUser, [{ entityType: 'Contract', id: oldC.id }]);
    const item = pre.results[0];
    expect(item?.canRestore).toBe(true);
    expect(item?.conflicts).toHaveLength(1);
    expect(item?.conflicts[0]).toMatchObject({ field: 'contractNo', currentValue: sharedNo });
    expect(item?.conflicts[0]?.suggestedValue).toBeTruthy();
    expect(item?.conflicts[0]?.suggestedValue).not.toBe(sharedNo);

    await expect(restoreRecord(adminUser, 'Contract', oldC.id)).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
    });
    expect((await prisma.contract.findUnique({ where: { id: oldC.id } }))?.deletedAt).not.toBeNull();

    const restored = await restoreTrashItems(adminUser, [
      { entityType: 'Contract', id: oldC.id, overrides: { contractNo: newNo } },
    ]);
    expect(restored).toMatchObject({
      succeededCount: 1,
      failedCount: 0,
      succeeded: [{ entityType: 'Contract', id: oldC.id, name: newNo }],
    });

    const oldAfter = await prisma.contract.findUnique({ where: { id: oldC.id } });
    const newAfter = await prisma.contract.findUnique({ where: { id: newC.id } });
    expect(oldAfter?.deletedAt).toBeNull();
    expect(oldAfter?.contractNo).toBe(newNo);
    expect(newAfter?.deletedAt).toBeNull();
    expect(newAfter?.contractNo).toBe(sharedNo);

    const restoreLog = await prisma.operationLog.findFirst({
      where: { entity: 'Contract', entityId: oldC.id, action: 'TRASH_RESTORE' },
    });
    const diff = restoreLog?.diff as { after?: Record<string, unknown> } | null;
    expect(diff?.after?.overrides).toMatchObject({ contractNo: newNo });
  });

  it('客户信用代码软删后可新建同码客户，override null / 空串置空恢复成功且客户 code 不变、审计脱敏', async () => {
    const cc = nextCreditCode();
    expect(isValidCreditCode(cc)).toBe(true);
    const oldCust = await mkCustomer('C3-OLD', cc);
    const oldCode = oldCust.code;
    await softDeleteCustomer(adminUser, oldCust.id, { reason: '重复建档' });

    const newCust = await mkCustomer('C3-NEW', cc);
    expect(newCust.unifiedSocialCreditCode).toBe(cc);

    const pre = await preflightTrashRestore(adminUser, [{ entityType: 'Customer', id: oldCust.id }]);
    expect(pre.results[0]?.canRestore).toBe(true);
    expect(pre.results[0]?.conflicts).toEqual([
      {
        field: 'unifiedSocialCreditCode',
        label: '统一社会信用代码',
        currentValue: cc,
        suggestedValue: '',
      },
    ]);

    const restored = await restoreTrashItems(adminUser, [
      { entityType: 'Customer', id: oldCust.id, overrides: { unifiedSocialCreditCode: null } },
    ]);
    expect(restored).toMatchObject({
      succeededCount: 1,
      failedCount: 0,
      succeeded: [{ entityType: 'Customer', id: oldCust.id, name: oldCust.name }],
    });

    const oldAfter = await prisma.customer.findUnique({ where: { id: oldCust.id } });
    const newAfter = await prisma.customer.findUnique({ where: { id: newCust.id } });
    expect(oldAfter?.deletedAt).toBeNull();
    expect(oldAfter?.unifiedSocialCreditCode).toBeNull();
    expect(oldAfter?.code).toBe(oldCode);
    expect(newAfter?.deletedAt).toBeNull();
    expect(newAfter?.unifiedSocialCreditCode).toBe(cc);

    const restoreLog = await prisma.operationLog.findFirst({
      where: { entity: 'Customer', entityId: oldCust.id, action: 'TRASH_RESTORE' },
    });
    const diff = restoreLog?.diff as { after?: { overrides?: Record<string, unknown> } } | null;
    expect(diff?.after?.overrides?.unifiedSocialCreditCode).toBe('***REDACTED***');

    // 再补验证 overrides 传空字符串 "" 同样清空信用代码
    await softDeleteCustomer(adminUser, newCust.id, { reason: '再次删除验证空串' });
    const restoredBlank = await restoreTrashItems(adminUser, [
      { entityType: 'Customer', id: newCust.id, overrides: { unifiedSocialCreditCode: '' } },
    ]);
    expect(restoredBlank.succeededCount).toBe(1);
    expect((await prisma.customer.findUnique({ where: { id: newCust.id } }))?.unifiedSocialCreditCode).toBeNull();
  });

  it('父客户已删时合同需 restoreWithParent 才恢复；批量混入不存在 id 时部分成功部分失败', async () => {
    const parent = await mkCustomer('C4-P');
    const k = await mkContract(parent, 'K4', { status: 'DRAFT' });

    await softDeleteCustomer(adminUser, parent.id, { reason: '客户先删' });
    await softDeleteContract(adminUser, k.id, { reason: '合同后删' });

    const pre = await preflightTrashRestore(adminUser, [{ entityType: 'Contract', id: k.id }]);
    expect(pre.results[0]).toMatchObject({
      canRestore: true,
      requiresParentRestore: true,
      parent: { entityType: 'Customer', id: parent.id, label: parent.name, isDeleted: true },
    });

    const withoutParent = await restoreTrashItems(adminUser, [{ entityType: 'Contract', id: k.id }]);
    expect(withoutParent.succeededCount).toBe(0);
    expect(withoutParent.failedCount).toBe(1);
    expect(withoutParent.failed[0]?.reason).toBe('所属客户也在回收站，请勾选同时恢复所属客户');
    expect((await prisma.contract.findUnique({ where: { id: k.id } }))?.deletedAt).not.toBeNull();

    await expect(restoreRecord(adminUser, 'Contract', k.id)).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
    });

    const missingId = `${TAG}-no-such-id`;
    const mixed = await restoreTrashItems(adminUser, [
      { entityType: 'Contract', id: k.id, restoreWithParent: true },
      { entityType: 'Contract', id: missingId },
    ]);
    expect(mixed.succeededCount).toBe(1);
    expect(mixed.failedCount).toBe(1);
    expect(mixed.succeeded[0]).toMatchObject({ entityType: 'Contract', id: k.id });
    expect(mixed.failed[0]).toMatchObject({
      entityType: 'Contract',
      id: missingId,
      reason: '记录不存在或已被恢复',
    });

    expect((await prisma.customer.findUnique({ where: { id: parent.id } }))?.deletedAt).toBeNull();
    const kAfter = await prisma.contract.findUnique({ where: { id: k.id } });
    expect(kAfter?.deletedAt).toBeNull();
    expect(kAfter?.status).toBe('DRAFT');
  });

  it('合同恢复只连带同批 deletedAt 的 DRAFT 发票/PLANNED 回款/附件，ISSUED/CONFIRMED 与旧删除附件不动且 status 保留', async () => {
    const cust = await mkCustomer('C5');
    const k = await mkContract(cust, 'K5', { status: 'CLOSED' });
    const attSame = await mkAttachment(k.id, 'K5-ATT-SAME');
    const attEarlier = await mkAttachment(k.id, 'K5-ATT-EARLIER');
    const earlierTs = new Date(Date.now() - 3600_000);
    await prisma.attachment.update({ where: { id: attEarlier.id }, data: { deletedAt: earlierTs } });

    const invDraft = await mkInvoice(k, 'K5-DRAFT', 'DRAFT');
    const payPlanned = await mkPayment(k, 'K5-PLANNED', 'PLANNED');

    await softDeleteContract(adminUser, k.id, {
      includeAttachments: true,
      includeDrafts: true,
      reason: '完结清理',
    });
    const kDeleted = await prisma.contract.findUnique({ where: { id: k.id } });
    const originalDeletedAt = kDeleted!.deletedAt!;
    expect(originalDeletedAt).not.toBeNull();
    expect((await prisma.attachment.findUnique({ where: { id: attEarlier.id } }))?.deletedAt?.getTime()).toBe(
      earlierTs.getTime()
    );

    // 构造与主合同 deletedAt 完全相等但非 DRAFT/PLANNED 的发票与回款 (历史遗留脏数据对抗场景)
    const invIssued = await mkInvoice(k, 'K5-ISSUED', 'ISSUED', originalDeletedAt);
    const payConfirmed = await mkPayment(k, 'K5-CONFIRMED', 'CONFIRMED', originalDeletedAt);

    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Contract', id: k.id }]);
    expect(restored).toMatchObject({ succeededCount: 1, failedCount: 0 });

    const kAfter = await prisma.contract.findUnique({ where: { id: k.id } });
    expect(kAfter?.deletedAt).toBeNull();
    expect(kAfter?.status).toBe('CLOSED');
    expect((await prisma.attachment.findUnique({ where: { id: attSame.id } }))?.deletedAt).toBeNull();
    expect((await prisma.attachment.findUnique({ where: { id: attEarlier.id } }))?.deletedAt?.getTime()).toBe(
      earlierTs.getTime()
    );

    const invDraftAfter = await prisma.invoice.findUnique({ where: { id: invDraft.id } });
    expect(invDraftAfter?.deletedAt).toBeNull();
    expect(invDraftAfter?.status).toBe('DRAFT');
    expect(invDraftAfter?.updatedById).toBe(adminUser.id);
    const payPlannedAfter = await prisma.payment.findUnique({ where: { id: payPlanned.id } });
    expect(payPlannedAfter?.deletedAt).toBeNull();
    expect(payPlannedAfter?.status).toBe('PLANNED');

    expect((await prisma.invoice.findUnique({ where: { id: invIssued.id } }))?.deletedAt?.getTime()).toBe(
      originalDeletedAt.getTime()
    );
    expect((await prisma.payment.findUnique({ where: { id: payConfirmed.id } }))?.deletedAt?.getTime()).toBe(
      originalDeletedAt.getTime()
    );

    const restoreLog = await prisma.operationLog.findFirst({
      where: { entity: 'Contract', entityId: k.id, action: 'TRASH_RESTORE' },
    });
    const diff = restoreLog?.diff as { after?: Record<string, unknown> } | null;
    expect(diff?.after?.restoredChildCounts).toEqual({ attachments: 1, invoices: 1, payments: 1 });
    expect(diff?.after).not.toHaveProperty('overrides');
  });

  it('Attachment 可单独恢复不改已删父合同，Announcement 正常恢复；Invoice/Payment 不可经回收站恢复', async () => {
    const cust = await mkCustomer('C6');
    const k = await mkContract(cust, 'K6');
    const att = await mkAttachment(k.id, 'K6-ATT');
    await softDeleteContract(adminUser, k.id, { includeAttachments: true, reason: '合同附件一起删' });

    const preAtt = await preflightTrashRestore(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(preAtt.results[0]).toMatchObject({
      canRestore: true,
      parent: { entityType: 'Contract', id: k.id, isDeleted: true },
    });
    expect(preAtt.results[0]?.requiresParentRestore).toBeFalsy();

    const restoredAtt = await restoreTrashItems(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(restoredAtt).toMatchObject({ succeededCount: 1, failedCount: 0 });
    expect((await prisma.attachment.findUnique({ where: { id: att.id } }))?.deletedAt).toBeNull();
    expect((await prisma.contract.findUnique({ where: { id: k.id } }))?.deletedAt).not.toBeNull();

    await expect(restoreRecord(adminUser, 'Attachment', att.id)).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
      message: '记录不存在或已被恢复',
    });

    const ann = await mkAnnouncement('A1');
    await prisma.announcement.update({ where: { id: ann.id }, data: { deletedAt: new Date() } });
    const preAnn = await preflightTrashRestore(adminUser, [{ entityType: 'Announcement', id: ann.id }]);
    expect(preAnn.results[0]).toMatchObject({ label: ann.title, canRestore: true });
    const restoredAnn = await restoreRecord(adminUser, 'Announcement', ann.id);
    expect(restoredAnn).toEqual({ restored: true, name: ann.title });
    expect((await prisma.announcement.findUnique({ where: { id: ann.id } }))?.deletedAt).toBeNull();
    const annLog = await prisma.operationLog.findFirst({
      where: { entity: 'Announcement', entityId: ann.id, action: 'TRASH_RESTORE' },
    });
    expect(annLog).not.toBeNull();

    // 软删的发票与回款即使真实躺在回收状态也不可经回收站恢复
    const inv = await mkInvoice(k, 'K6-INV', 'DRAFT', new Date());
    const pay = await mkPayment(k, 'K6-PAY', 'PLANNED', new Date());
    const preFin = await preflightTrashRestore(adminUser, [
      { entityType: 'Invoice', id: inv.id },
      { entityType: 'Payment', id: pay.id },
    ]);
    for (const r of preFin.results) {
      expect(r).toMatchObject({ canRestore: false, error: '不支持的回收类型' });
    }
    const resFin = await restoreTrashItems(adminUser, [
      { entityType: 'Invoice', id: inv.id },
      { entityType: 'Payment', id: pay.id },
    ]);
    expect(resFin.succeededCount).toBe(0);
    expect(resFin.failedCount).toBe(2);
    await expect(restoreRecord(adminUser, 'Payment', pay.id)).rejects.toMatchObject({
      status: 422,
      errorCode: ERROR_CODES.CONFLICT,
    });
    expect((await prisma.invoice.findUnique({ where: { id: inv.id } }))?.deletedAt).not.toBeNull();
    expect((await prisma.payment.findUnique({ where: { id: pay.id } }))?.deletedAt).not.toBeNull();
  });

  it('单独恢复经真实软删移除的合同附件时补回父合同 JSON 快照且不重复', async () => {
    const cust = await mkCustomer('C7');
    const k = await mkContract(cust, 'K7-SNAPSHOT');
    const att = await mkAttachment(k.id, 'K7-ATT-SNAPSHOT');
    await prisma.contract.update({
      where: { id: k.id },
      data: { attachments: [snapshotOf(att)] },
    });

    await softDeleteAttachment(att.id, adminUser.id);
    const afterDelete = await prisma.contract.findUniqueOrThrow({
      where: { id: k.id },
      select: { attachments: true },
    });
    expect(readSnapshots(afterDelete.attachments).map((a) => a.id)).not.toContain(att.id);
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: att.id } })).deletedAt).not.toBeNull();

    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(restored.failed).toEqual([]);
    expect(restored).toMatchObject({
      succeededCount: 1,
      failedCount: 0,
      succeeded: [{ entityType: 'Attachment', id: att.id, name: att.originalName }],
    });
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: att.id } })).deletedAt).toBeNull();

    const afterRestore = await prisma.contract.findUniqueOrThrow({
      where: { id: k.id },
      select: { attachments: true },
    });
    const list = readSnapshots(afterRestore.attachments);
    const matched = list.filter((a) => a.id === att.id);
    expect(matched).toHaveLength(1);
    expect(matched[0]).toEqual({
      id: att.id,
      name: att.originalName,
      mimeType: att.mimeType,
      size: att.size,
      uploadedBy: adminUser.id,
      uploadedAt: expect.any(String),
    });
    expect((matched[0]!.uploadedAt as string)).toBe(new Date(matched[0]!.uploadedAt as string).toISOString());
  });

  it('父合同 JSON 已含附件 id 时单独恢复幂等不重复追加', async () => {
    const cust = await mkCustomer('C8');
    const k = await mkContract(cust, 'K8-IDEMPOTENT');
    const att = await mkAttachment(k.id, 'K8-ATT-IDEMPOTENT');
    await prisma.contract.update({
      where: { id: k.id },
      data: { attachments: [snapshotOf(att)] },
    });
    await prisma.attachment.update({
      where: { id: att.id },
      data: { deletedAt: new Date('2026-12-28T08:00:00.000Z') },
    });

    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(restored).toMatchObject({ succeededCount: 1, failedCount: 0 });
    const afterRestore = await prisma.contract.findUniqueOrThrow({
      where: { id: k.id },
      select: { attachments: true },
    });
    const list = readSnapshots(afterRestore.attachments);
    expect(list.filter((a) => a.id === att.id)).toHaveLength(1);
    expect(list).toHaveLength(1);
  });

  it('父合同已有 5 个其它附件时单独恢复失败并整体回滚附件软删状态', async () => {
    const cust = await mkCustomer('C9');
    const k = await mkContract(cust, 'K9-FULL');
    const att = await mkAttachment(k.id, 'K9-ATT-FULL');
    await prisma.contract.update({
      where: { id: k.id },
      data: { attachments: [snapshotOf(att)] },
    });
    await softDeleteAttachment(att.id, adminUser.id);

    const others = Array.from({ length: 5 }, (_, i) => ({
      id: `${TAG}-OTHER-${i}`,
      name: `其它附件${i}.txt`,
      mimeType: 'text/plain',
      size: 100 + i,
      uploadedBy: adminUser.id,
      uploadedAt: new Date('2026-12-20T00:00:00.000Z').toISOString(),
    }));
    await prisma.contract.update({
      where: { id: k.id },
      data: { attachments: others },
    });

    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(restored.succeededCount).toBe(0);
    expect(restored.failedCount).toBe(1);
    expect(restored.failed).toEqual([
      expect.objectContaining({
        id: att.id,
        reason: expect.stringContaining('附件已满 5 个'),
      }),
    ]);
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: att.id } })).deletedAt).not.toBeNull();
    const afterRestore = await prisma.contract.findUniqueOrThrow({
      where: { id: k.id },
      select: { attachments: true },
    });
    expect(readSnapshots(afterRestore.attachments).map((a) => a.id)).toEqual(others.map((o) => o.id));
  });

  it('单独恢复发票附件且父发票 JSON 缺快照时幂等补回发票快照', async () => {
    const cust = await mkCustomer('C10');
    const k = await mkContract(cust, 'K10-INV');
    const inv = await mkInvoice(k, 'K10-INV', 'DRAFT');
    const att = await mkAttachment(null, 'K10-ATT-INV');
    await prisma.attachment.update({
      where: { id: att.id },
      data: { invoiceId: inv.id },
    });

    await softDeleteAttachment(att.id, adminUser.id);
    const restored = await restoreTrashItems(adminUser, [{ entityType: 'Attachment', id: att.id }]);
    expect(restored).toMatchObject({ succeededCount: 1, failedCount: 0 });
    const afterRestore = await prisma.invoice.findUniqueOrThrow({
      where: { id: inv.id },
      select: { attachments: true },
    });
    const list = readSnapshots(afterRestore.attachments).filter((a) => a.id === att.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: att.id,
      name: att.originalName,
      uploadedBy: adminUser.id,
      uploadedAt: att.uploadedAt.toISOString(),
    });
  });
});
