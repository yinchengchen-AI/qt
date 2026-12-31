import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { createInvoice, getInvoice, updateInvoice, listInvoices } from "@/server/services/invoice";
import { invoiceAction } from "@/server/services/invoice/action";
import { createPayment, paymentAction } from "@/server/services/payment";
import { confirmMatch } from "@/server/services/reconciliation";
import { softDeleteAttachment } from "@/server/storage/presign";

const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const TAG = `TEST-PLANSYNC-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

let adminInfo: { id: string; employeeNo: string; name: string; email: string } | null = null;
let financeInfo: { id: string; employeeNo: string; name: string; email: string } | null = null;
let testCustomerId = "";
let testCustomerBId = "";

const createdContractIds: string[] = [];
const createdInvoiceIds: string[] = [];
const createdTxIds: string[] = [];
const createdAttachmentIds: string[] = [];
const createdCustomerIds: string[] = [];

const buildAdmin = (): SessionUser => {
  if (!adminInfo) throw new Error("admin not bootstrapped");
  return { ...adminInfo, roleCode: "ADMIN", permissions: [] };
};

const buildFinance = (): SessionUser => {
  if (!financeInfo) throw new Error("finance not bootstrapped");
  return { ...financeInfo, roleCode: "FINANCE", permissions: [] };
};

function digits20(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString().padStart(10, "0").padEnd(20, "0").slice(-20);
}

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试: 实际连接库 ${rows[0]?.db} != ${expectedDbName}`);
  }
  const [admin, finance] = await Promise.all([
    prisma.user.findFirst({
      where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null, isSystem: false },
      select: { id: true, employeeNo: true, name: true, email: true },
    }),
    prisma.user.findFirst({
      where: { role: { code: "FINANCE" }, status: "ACTIVE", deletedAt: null, isSystem: false },
      select: { id: true, employeeNo: true, name: true, email: true },
    }),
  ]);
  if (!admin || !finance) throw new Error("隔离测试库缺少 ADMIN / FINANCE 种子用户");
  adminInfo = admin;
  financeInfo = finance;

  const mkCustomer = (suffix: string) => prisma.customer.create({
    data: {
      code: `${TAG}-${suffix}`,
      name: `${TAG}-客户-${suffix}`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      createdById: admin.id,
      updatedById: admin.id,
      ownerUserId: admin.id,
    },
  });
  const [ca, cb] = await Promise.all([mkCustomer("CUST-A"), mkCustomer("CUST-B")]);
  testCustomerId = ca.id;
  testCustomerBId = cb.id;
  createdCustomerIds.push(ca.id, cb.id);
});

afterAll(async () => {
  try {
    const payments = createdContractIds.length > 0
      ? await prisma.payment.findMany({ where: { contractId: { in: createdContractIds } }, select: { id: true } })
      : [];
    const allPaymentIds = payments.map((p) => p.id);
    await prisma.bankTransaction.deleteMany({ where: { id: { in: createdTxIds } } });
    await prisma.reconciliationDiscrepancy.deleteMany({
      where: {
        OR: [
          { bankTransactionId: { in: createdTxIds } },
          { paymentId: { in: allPaymentIds } },
          { invoiceId: { in: createdInvoiceIds } },
        ],
      },
    });
    await prisma.attachment.deleteMany({ where: { id: { in: createdAttachmentIds } } });
    await prisma.payment.deleteMany({ where: { id: { in: allPaymentIds } } });
    await prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } });
    await prisma.operationLog.deleteMany({
      where: {
        OR: [
          { entity: "Payment", entityId: { in: allPaymentIds } },
          { entity: "Invoice", entityId: { in: createdInvoiceIds } },
          { entity: "BankTransaction", entityId: { in: createdTxIds } },
          { entity: "Attachment", entityId: { in: createdAttachmentIds } },
        ],
      },
    });
    await prisma.message.deleteMany({
      where: {
        OR: [
          { title: { contains: TAG } },
          { content: { contains: TAG } },
          { entityKey: { contains: TAG } },
          ...allPaymentIds.map((id) => ({ entityKey: { contains: id } })),
          ...createdInvoiceIds.map((id) => ({ entityKey: { contains: id } })),
        ],
      },
    });
    if (createdInvoiceIds.length > 0) {
      await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
    }
    if (createdContractIds.length > 0) {
      await prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }
  } catch (e) {
    console.error("[planned-payment-and-snapshot cleanup failed]", e);
  } finally {
    await prisma.$disconnect();
  }
});

async function mkContract(customerId: string, customerName: string, totalAmount: string, suffix: string) {
  if (!adminInfo) throw new Error("admin not bootstrapped");
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-${suffix}`,
      customerId,
      customerName,
      title: `${TAG}-合同-${suffix}`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      totalAmount,
      taxRate: "0.06",
      taxAmount: "0",
      amountExcludingTax: "0",
      paymentMethod: "LUMP_SUM",
      status: "ACTIVE",
      ownerUserId: adminInfo.id,
      signerId: adminInfo.id,
      attachments: [] as unknown as Prisma.InputJsonValue,
      createdById: adminInfo.id,
      updatedById: adminInfo.id,
    },
  });
  createdContractIds.push(c.id);
  return c;
}

async function mkIssuedInvoice(contractId: string, amount: number, suffix: string) {
  const inv = await createInvoice(buildAdmin(), {
    contractId,
    invoiceNo: `${TAG}-APPLY-${suffix}`,
    invoiceType: "VAT_SPECIAL",
    amount,
    taxRate: 0.06,
    applyDate: new Date().toISOString(),
    titleType: "COMPANY",
    titleName: `${TAG}-抬头-${suffix}`,
    taxNo: "91330000123456789X",
    attachments: [],
  });
  if (!inv) throw new Error("createInvoice returned null");
  createdInvoiceIds.push(inv.id);
  await invoiceAction(buildFinance(), inv.id, { action: "submit" });
  await invoiceAction(buildFinance(), inv.id, {
    action: "issue",
    invoiceNo: digits20(`${TAG}-${suffix}`),
  });
  return inv;
}

async function getSystemAutoPlanned(invoiceId: string) {
  return prisma.payment.findFirst({
    where: { invoiceId, paymentNo: { endsWith: "-PLANNED" }, deletedAt: null },
    orderBy: { createdAt: "asc" },
  });
}

describe("系统 -PLANNED 计划收尾与剩余可回口径（真实 PG）", () => {
  it("确认系统 -PLANNED 自身时正常入账，不会被自动收尾误改或误取消", async () => {
    const c = await mkContract(testCustomerId, `${TAG}-客户-CUST-A`, "2000", "SELF-C");
    const inv = await mkIssuedInvoice(c.id, 1000, "SELF");
    const auto = await getSystemAutoPlanned(inv.id);
    expect(auto).not.toBeNull();
    expect(Number(auto!.amount)).toBe(1000);
    expect(auto!.status).toBe("PLANNED");

    await paymentAction(buildFinance(), auto!.id, {
      action: "confirm",
      bankRefNo: `${TAG}-SELF-REF`,
    });

    const after = await prisma.payment.findUniqueOrThrow({ where: { id: auto!.id } });
    expect(after.status).toBe("CONFIRMED");
    expect(Number(after.amount)).toBe(1000);
    expect(after.bankRefNo).toBe(`${TAG}-SELF-REF`);
    const stillPlanned = await prisma.payment.count({
      where: { invoiceId: inv.id, status: "PLANNED", deletedAt: null },
    });
    expect(stillPlanned).toBe(0);
    const detail = await getInvoice(buildFinance(), inv.id);
    expect(detail?.remainingPayableAmount).toBe(0);
  });

  it("手工回款确认后系统计划先减额、足额后归零取消，remainingPayableAmount 全程与创建预检一致", async () => {
    const c = await mkContract(testCustomerId, `${TAG}-客户-CUST-A`, "5000", "PARTIAL-C");
    const inv = await mkIssuedInvoice(c.id, 1000, "PARTIAL");
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(1000);

    const m1 = await createPayment(buildAdmin(), {
      contractId: c.id,
      invoiceId: inv.id,
      amount: 400,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
    });
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(600);
    expect(Number((await getSystemAutoPlanned(inv.id))!.amount)).toBe(1000);

    await paymentAction(buildFinance(), m1.id, {
      action: "confirm",
      bankRefNo: `${TAG}-PARTIAL-REF-1`,
    });
    const autoMid = await getSystemAutoPlanned(inv.id);
    expect(autoMid?.status).toBe("PLANNED");
    expect(Number(autoMid?.amount)).toBe(600);
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(600);

    const m2 = await createPayment(buildAdmin(), {
      contractId: c.id,
      invoiceId: inv.id,
      amount: 600,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
    });
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(0);
    await paymentAction(buildFinance(), m2.id, {
      action: "confirm",
      bankRefNo: `${TAG}-PARTIAL-REF-2`,
    });

    const autoFinal = await getSystemAutoPlanned(inv.id);
    expect(autoFinal?.status).toBe("CANCELLED");
    expect(Number(autoFinal?.amount)).toBe(0);
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(0);
    const plannedLeft = await prisma.payment.count({
      where: { invoiceId: inv.id, status: "PLANNED", deletedAt: null },
    });
    expect(plannedLeft).toBe(0);
    const confirmedSum = await prisma.payment.aggregate({
      where: { invoiceId: inv.id, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
      _sum: { amount: true },
    });
    expect(Number(confirmedSum._sum.amount)).toBe(1000);
  });

  it("对账 confirmMatch 将手工 PLANNED 推进 RECONCILED 后同样扣减系统 -PLANNED", async () => {
    if (!financeInfo) throw new Error("finance not bootstrapped");
    const c = await mkContract(testCustomerId, `${TAG}-客户-CUST-A`, "3000", "RECON-C");
    const inv = await mkIssuedInvoice(c.id, 800, "RECON");
    const manual = await createPayment(buildAdmin(), {
      contractId: c.id,
      invoiceId: inv.id,
      amount: 300,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
    });
    const tx = await prisma.bankTransaction.create({
      data: {
        bankRefNo: `${TAG}-RECON-TX-1`,
        transactionDate: new Date(),
        amount: 300,
        matchStatus: "UNMATCHED",
        importBatchId: TAG,
        importedById: financeInfo.id,
      },
    });
    createdTxIds.push(tx.id);

    const matched = await confirmMatch(buildFinance(), tx.id, manual.id);
    expect(matched.matchStatus).toBe("CONFIRMED_MATCHED");
    const afterPayment = await prisma.payment.findUniqueOrThrow({ where: { id: manual.id } });
    expect(afterPayment.status).toBe("RECONCILED");
    const autoAfter = await getSystemAutoPlanned(inv.id);
    expect(autoAfter?.status).toBe("PLANNED");
    expect(Number(autoAfter?.amount)).toBe(500);
    expect((await getInvoice(buildFinance(), inv.id))?.remainingPayableAmount).toBe(500);
  });

  it("listInvoices 支持 customerId 精确过滤并附带剩余可回金额", async () => {
    const cB = await mkContract(testCustomerBId, `${TAG}-客户-CUST-B`, "2000", "CUSTB-C");
    const invB = await mkIssuedInvoice(cB.id, 700, "CUSTB");

    const listB = await listInvoices(buildFinance(), { page: 1, pageSize: 50, customerId: testCustomerBId });
    const countB = await prisma.invoice.count({ where: { customerId: testCustomerBId, deletedAt: null } });
    expect(listB.total).toBe(countB);
    expect(listB.list.length).toBeGreaterThan(0);
    for (const row of listB.list) expect(row.customerId).toBe(testCustomerBId);
    const rowB = listB.list.find((r) => r.id === invB.id);
    expect(rowB).toBeDefined();
    expect(rowB!.remainingPayableAmount).toBe(700);

    const listA = await listInvoices(buildFinance(), { page: 1, pageSize: 100, customerId: testCustomerId });
    for (const row of listA.list) expect(row.customerId).toBe(testCustomerId);
    expect(listA.list.some((r) => r.id === invB.id)).toBe(false);
  });

  it("删除发票附件同步清理 Invoice.attachments 快照，随后用剩余快照保存不再报已删附件", async () => {
    if (!adminInfo) throw new Error("admin not bootstrapped");
    const c = await mkContract(testCustomerId, `${TAG}-客户-CUST-A`, "5000", "ATT-C");
    const mkAtt = (name: string) => prisma.attachment.create({
      data: {
        objectKey: `${TAG}/${name}.pdf`,
        bucket: "qt-test",
        originalName: `${name}.pdf`,
        mimeType: "application/pdf",
        size: 1024,
        uploadedById: adminInfo!.id, uploadCompletedAt: new Date(),
      },
    });
    const attA = await mkAtt(`${TAG}-A`);
    const attB = await mkAtt(`${TAG}-B`);
    createdAttachmentIds.push(attA.id, attB.id);

    const toRaw = (a: typeof attA) => ({
      id: a.id,
      name: a.originalName,
      mimeType: a.mimeType,
      size: a.size,
      uploadedBy: a.uploadedById,
      uploadedAt: a.uploadedAt.toISOString(),
    });

    const inv = await createInvoice(buildAdmin(), {
      contractId: c.id,
      invoiceNo: `${TAG}-ATT-INV`,
      invoiceType: "VAT_SPECIAL",
      amount: 600,
      taxRate: 0.06,
      applyDate: new Date().toISOString(),
      titleType: "COMPANY",
      titleName: `${TAG}-附件抬头`,
      attachments: [toRaw(attA), toRaw(attB)],
    });
    if (!inv) throw new Error("createInvoice returned null");
    createdInvoiceIds.push(inv.id);

    await softDeleteAttachment(attA.id, adminInfo.id);

    const snapshotRow = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    const idsInSnapshot = (snapshotRow.attachments as Array<{ id?: string }>).map((x) => x.id);
    expect(idsInSnapshot).toEqual([attB.id]);
    expect(idsInSnapshot).not.toContain(attA.id);

    const refreshed = await getInvoice(buildAdmin(), inv.id);
    const refreshedIds = (refreshed?.attachments as Array<{ id: string }>).map((x) => x.id);
    expect(refreshedIds).toEqual([attB.id]);

    const saved = await updateInvoice(buildAdmin(), inv.id, {
      attachments: [toRaw(attB)],
    });
    expect((saved.attachments as Array<{ id: string }>).map((x) => x.id)).toEqual([attB.id]);
  });
});
