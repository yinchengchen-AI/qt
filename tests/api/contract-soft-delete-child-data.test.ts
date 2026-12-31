// 软删除合同：子数据级联与硬阻碍规则
//
// 覆盖:
//   1) DRAFT 发票: 未勾选 includeDrafts 拒绝 409 CASCADE_REQUIRED; 勾选后软删成功且与合同同一 deletedAt
//   2) PLANNED 回款: 未勾选 includeDrafts 拒绝 409 CASCADE_REQUIRED; 勾选后软删成功且与合同同一 deletedAt
//   3) 附件: 未勾选 includeAttachments 拒绝 409 CASCADE_REQUIRED; 勾选后软删成功、同一 deletedAt 且清理 OCR 缓存
//   4) ISSUED 非草稿发票: 即使勾选 includeAttachments/includeDrafts 也硬阻碍 403 ENTITY_IMMUTABLE, 不级联任何子数据
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀,跑完自清理.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import {
  createContract,
  softDeleteContract,
  getContractDeletePrecheck,
} from "@/server/services/contract";
import { getCustomerDeletePrecheck } from "@/server/services/customer";

let dbReachable = false;
const TAG = `TEST-CONTRACT-DEL-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: SessionUser | null = null;
let testCustomerId: string | null = null;
const createdContractIds: string[] = [];
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdAttachmentIds: string[] = [];
const createdOcrResultIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE" },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!adminRow) return;
  adminUser = { ...adminRow, roleCode: "ADMIN", permissions: [] };

  const cust = await prisma.customer.create({
    data: {
      code: `${TAG}-CUST`,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      createdById: adminUser.id,
      updatedById: adminUser.id,
      ownerUserId: adminUser.id
    }
  });
  testCustomerId = cust.id;
});

afterAll(async () => {
  if (!dbReachable) return;
  // 按 FK 安全顺序物理清理测试残留 (含软删行), 不用空 catch 吞掉 FK 错误以免静默漏清
  try {
    if (createdContractIds.length > 0) {
      await prisma.operationLog.deleteMany({
        where: { entity: "Contract", entityId: { in: createdContractIds } }
      });
      await prisma.contractReviewLog.deleteMany({
        where: { contractId: { in: createdContractIds } }
      });
    }
    if (createdPaymentIds.length > 0) {
      await prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } });
    }
    if (createdInvoiceIds.length > 0) {
      await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
    }
    if (createdOcrResultIds.length > 0) {
      await prisma.contractOcrResult.deleteMany({
        where: { id: { in: createdOcrResultIds } }
      });
    }
    if (createdAttachmentIds.length > 0) {
      await prisma.contractOcrResult.deleteMany({
        where: { attachmentId: { in: createdAttachmentIds } }
      });
      await prisma.attachment.deleteMany({ where: { id: { in: createdAttachmentIds } } });
    }
    if (createdContractIds.length > 0) {
      await prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } });
    }
    if (testCustomerId) {
      await prisma.customer.deleteMany({ where: { id: testCustomerId } });
    }
  } finally {
    await prisma.$disconnect();
  }
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser || !testCustomerId) return;
  await fn();
};

async function mkContract(suffix: string) {
  if (!adminUser || !testCustomerId) throw new Error("setup not ready");
  const c = await createContract(adminUser, {
    customerId: testCustomerId,
    contractNo: `${TAG}-${suffix}`,
    title: `${TAG}-title-${suffix}`,
    serviceType: "OTHER",
    signDate: "2026-01-01T00:00:00.000Z",
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: "2026-12-31T00:00:00.000Z",
    totalAmount: 10000,
    taxRate: 0.06,
    paymentMethod: "LUMP_SUM",
    attachments: []
  });
  if (!c) throw new Error("createContract returned null");
  createdContractIds.push(c.id);
  return c;
}

async function mkDraftInvoice(contractId: string, suffix: string) {
  if (!adminUser || !testCustomerId) throw new Error("setup not ready");
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-${suffix}`,
      contractId,
      customerId: testCustomerId,
      customerName: `${TAG}-客户`,
      invoiceType: "VAT_GENERAL",
      amount: 1000,
      taxRate: 0.06,
      taxAmount: 60,
      amountExcludingTax: 940,
      applyDate: new Date("2026-01-01T00:00:00Z"),
      titleType: "COMPANY",
      titleName: `${TAG}-抬头`,
      status: "DRAFT",
      applicantUserId: adminUser.id,
      createdById: adminUser.id,
      updatedById: adminUser.id
    }
  });
  createdInvoiceIds.push(inv.id);
  return inv;
}

async function mkAttachment(contractId: string, suffix: string) {
  if (!adminUser) throw new Error("setup not ready");
  const att = await prisma.attachment.create({
    data: {
      objectKey: `tmp/2026/01/${TAG}-${suffix}.txt`,
      bucket: "test-bucket",
      originalName: `${TAG}-${suffix}.txt`,
      mimeType: "text/plain",
      size: 10,
      uploadedById: adminUser.id, uploadCompletedAt: new Date(),
      contractId
    }
  });
  createdAttachmentIds.push(att.id);
  return att;
}

describe("softDeleteContract 子数据级联与硬阻碍", () => {
  it("DRAFT 发票: 未勾选 includeDrafts 拒绝 409, 勾选后软删成功且与合同同一 deletedAt", guard(async () => {
    const c = await mkContract("DRAFT-INVOICE");
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-INV-DRAFT`,
        contractId: c.id,
        customerId: testCustomerId!,
        customerName: `${TAG}-客户`,
        invoiceType: "VAT_GENERAL",
        amount: 1000,
        taxRate: 0.06,
        taxAmount: 60,
        amountExcludingTax: 940,
        applyDate: new Date("2026-01-01T00:00:00Z"),
        titleType: "COMPANY",
        titleName: `${TAG}-抬头`,
        status: "DRAFT",
        applicantUserId: adminUser!.id,
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdInvoiceIds.push(inv.id);
    await expect(softDeleteContract(adminUser!, c.id)).rejects.toMatchObject({
      status: 409,
      errorCode: ERROR_CODES.CONFLICT,
      details: expect.objectContaining({ reason: "CASCADE_REQUIRED", draftInvoices: 1 })
    });
    const stillThere = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(stillThere?.deletedAt).toBeNull();

    const precheck = await getContractDeletePrecheck(adminUser!, c.id);
    expect(precheck).toMatchObject({
      draftInvoices: 1,
      canDeleteDirectly: false,
      canCascadeDelete: true,
      blocking: []
    });

    await softDeleteContract(adminUser!, c.id, { includeDrafts: true, reason: "清理草稿" });
    const invRow = await prisma.invoice.findUnique({ where: { id: inv.id } });
    const cRow = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(invRow?.deletedAt).not.toBeNull();
    expect(cRow?.deletedAt).not.toBeNull();
    expect(invRow?.deletedAt?.getTime()).toBe(cRow?.deletedAt?.getTime());
    expect(invRow?.updatedById).toBe(adminUser!.id);

    const log = await prisma.operationLog.findFirst({
      where: { entity: "Contract", entityId: c.id, action: "CONTRACT_SOFT_DELETE" }
    });
    const diff = log?.diff as { after?: Record<string, unknown> } | null;
    expect(diff?.after).toMatchObject({
      deleted: true,
      reason: "清理草稿",
      cascadedDraftInvoices: 1,
      cascadedPlannedPayments: 0
    });
  }));

  it("PLANNED 回款: 未勾选 includeDrafts 拒绝 409, 勾选后软删成功且与合同同一 deletedAt", guard(async () => {
    const c = await mkContract("PLANNED-PAYMENT");
    const pay = await prisma.payment.create({
      data: {
        paymentNo: `${TAG}-PAY-PLANNED`,
        customerId: testCustomerId!,
        contractId: c.id,
        amount: 1000,
        receivedAt: new Date("2026-01-01T00:00:00Z"),
        method: "BANK_TRANSFER",
        status: "PLANNED",
        recorderUserId: adminUser!.id,
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdPaymentIds.push(pay.id);
    await expect(softDeleteContract(adminUser!, c.id)).rejects.toMatchObject({
      status: 409,
      errorCode: ERROR_CODES.CONFLICT,
      details: expect.objectContaining({ reason: "CASCADE_REQUIRED", plannedPayments: 1 })
    });

    await softDeleteContract(adminUser!, c.id, { includeDrafts: true });
    const payRow = await prisma.payment.findUnique({ where: { id: pay.id } });
    const cRow = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(payRow?.deletedAt).not.toBeNull();
    expect(payRow?.deletedAt?.getTime()).toBe(cRow?.deletedAt?.getTime());
    expect(payRow?.updatedById).toBe(adminUser!.id);
  }));

  it("附件: 未勾选 includeAttachments 拒绝 409, 勾选后软删成功、同一 deletedAt 并清理 OCR 缓存", guard(async () => {
    const c = await mkContract("ATTACHMENT");
    const att = await mkAttachment(c.id, "ATT");
    const ocr = await prisma.contractOcrResult.create({
      data: {
        attachmentId: att.id,
        sha256: "a".repeat(64),
        textSha256: "b".repeat(64),
        mimeType: "text/plain",
        pageCount: 1,
        pages: [{ page: 1, text: `${TAG}-ocr` }]
      }
    });
    createdOcrResultIds.push(ocr.id);

    await expect(softDeleteContract(adminUser!, c.id)).rejects.toMatchObject({
      status: 409,
      errorCode: ERROR_CODES.CONFLICT,
      details: expect.objectContaining({ reason: "CASCADE_REQUIRED", attachments: 1 })
    });

    await softDeleteContract(adminUser!, c.id, { includeAttachments: true, reason: "清理附件" });
    const attRow = await prisma.attachment.findUnique({ where: { id: att.id } });
    const cRow = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(attRow?.deletedAt).not.toBeNull();
    expect(attRow?.deletedAt?.getTime()).toBe(cRow?.deletedAt?.getTime());
    expect(await prisma.contractOcrResult.findUnique({ where: { id: ocr.id } })).toBeNull();
  }));

  it("ISSUED 非草稿发票: 即使勾选 include 也硬阻碍 403, 附件与草稿均不被级联", guard(async () => {
    const c = await mkContract("ISSUED-INVOICE");
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-INV-ISSUED`,
        contractId: c.id,
        customerId: testCustomerId!,
        customerName: `${TAG}-客户`,
        invoiceType: "VAT_GENERAL",
        amount: 1000,
        taxRate: 0.06,
        taxAmount: 60,
        amountExcludingTax: 940,
        applyDate: new Date("2026-01-01T00:00:00Z"),
        actualIssueDate: new Date("2026-01-05T00:00:00Z"),
        titleType: "COMPANY",
        titleName: `${TAG}-抬头`,
        status: "ISSUED",
        applicantUserId: adminUser!.id,
        financeUserId: adminUser!.id,
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdInvoiceIds.push(inv.id);
    const draftInv = await mkDraftInvoice(c.id, "INV-DRAFT-BLOCKED");
    const att = await mkAttachment(c.id, "ATT-BLOCKED");

    await expect(
      softDeleteContract(adminUser!, c.id, { includeAttachments: true, includeDrafts: true })
    ).rejects.toMatchObject({
      status: 403,
      errorCode: ERROR_CODES.ENTITY_IMMUTABLE
    });

    const cRow = await prisma.contract.findUnique({ where: { id: c.id } });
    const invRow = await prisma.invoice.findUnique({ where: { id: inv.id } });
    const draftRow = await prisma.invoice.findUnique({ where: { id: draftInv.id } });
    const attRow = await prisma.attachment.findUnique({ where: { id: att.id } });
    expect(cRow?.deletedAt).toBeNull();
    expect(invRow?.deletedAt).toBeNull();
    expect(draftRow?.deletedAt).toBeNull();
    expect(attRow?.deletedAt).toBeNull();

    const precheck = await getContractDeletePrecheck(adminUser!, c.id);
    expect(precheck.canDeleteDirectly).toBe(false);
    expect(precheck.canCascadeDelete).toBe(false);
    expect(precheck.blocking).toEqual([{ label: "已开具发票", count: 1 }]);

    // 顺带用真实 DB 验证客户删除预检桶导出与返回形状 (本组合同均非 ACTIVE)
    const custPrecheck = await getCustomerDeletePrecheck(adminUser!, testCustomerId!);
    expect(custPrecheck.canDelete).toBe(true);
    expect(custPrecheck.blocking).toEqual([]);
    expect(custPrecheck.closedContractCount).toBe(1);
    expect(custPrecheck.message).toContain("统一社会信用代码");
    expect(custPrecheck.message).toContain("1 份历史合同");
  }));
});
