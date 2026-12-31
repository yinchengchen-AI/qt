import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { prisma } from "@/server/db/prisma";
import { emit } from "@/server/events/bus";
import { _resetRuntimePermissionsForTests, setRuntimePermissions, ROLE_PERMISSIONS } from "@/lib/shared/permissions";
import { RESOURCE } from "@/lib/shared/permissions";
import { startOfBusinessDay } from "@/lib/shared/business-date";
import type { SessionUser } from "@/lib/types/session";
import { createCustomer, listCustomerContracts, updateCustomer, getCustomerOverview } from "@/server/services/customer";
import { createInvoice, getInvoice, updateInvoice } from "@/server/services/invoice/crud";
import { invoiceAction } from "@/server/services/invoice/action";
import { createPayment, paymentAction } from "@/server/services/payment";
import { createContract } from "@/server/services/contract/crud";
import { invoiceCreateSchema, invoiceActionSchema, invoiceUpdateSchema } from "@/lib/validators/invoice";
import { INVOICE_ISSUED_AMOUNT_STATUSES, INVOICE_LIMIT_COUNTED_STATUSES } from "@/lib/invoice/amounts";
import { PAYMENT_ORIGIN } from "@/lib/payment/policy";
import { tickStaleContracts } from "@/server/jobs/stale-contract";
import { contractExpiringJob } from "@/server/jobs/runner";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `TEST-CORE-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const HOUR = 3_600_000;
const DAY = 86_400_000;

let admin: SessionUser;
let finance: SessionUser;
let sales: SessionUser;
let expert: SessionUser;
let baseCustomerId = "";

const trackedCustomerIds: string[] = [];
const trackedContractIds: string[] = [];

async function userForRole(code: "ADMIN" | "FINANCE" | "SALES" | "EXPERT"): Promise<SessionUser> {
  const u = await prisma.user.findFirst({
    where: { role: { code }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  if (!u) throw new Error(`隔离测试库缺少 ${code} 活跃用户，请先执行 seed 与 seed:dev-users`);
  return { id: u.id, employeeNo: u.employeeNo, name: u.name, email: u.email ?? "", roleCode: code, permissions: ROLE_PERMISSIONS[code] };
}

async function mkCustomer(label: string, ownerId: string): Promise<string> {
  const c = await prisma.customer.create({
    data: {
      code: `${TAG}-${label}`,
      name: `${TAG}-客户-${label}`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "05718889999",
      ownerUserId: ownerId,
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  trackedCustomerIds.push(c.id);
  return c.id;
}

async function mkContractDirect(customerId: string, label: string, total = 10000, opts?: { ownerId?: string; endDate?: Date; status?: string; deletedAt?: Date | null }) {
  const ownerId = opts?.ownerId ?? sales.id;
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT-${label}`,
      customerId,
      customerName: `${TAG}-客户-${label}`,
      title: `${TAG}-合同-${label}`,
      serviceType: "OTHER",
      signDate: new Date(Date.now() - 20 * DAY),
      startDate: new Date(Date.now() - 10 * DAY),
      endDate: opts?.endDate ?? new Date(Date.now() + 30 * DAY),
      totalAmount: total,
      taxRate: 0.06,
      taxAmount: 0,
      amountExcludingTax: total,
      paymentMethod: "LUMP_SUM",
      status: opts?.status ?? "ACTIVE",
      ownerUserId: ownerId,
      signerId: ownerId,
      attachments: [],
      deletedAt: opts?.deletedAt ?? null,
      createdById: ownerId,
      updatedById: ownerId,
    },
  });
  trackedContractIds.push(c.id);
  return c;
}

function rawAttachmentRow(a: { id: string; originalName: string; mimeType: string; size: number; uploadedById: string; uploadedAt: Date }) {
  return {
    id: a.id,
    name: a.originalName,
    mimeType: a.mimeType,
    size: a.size,
    uploadedBy: a.uploadedById,
    uploadedAt: a.uploadedAt.toISOString(),
  };
}

beforeAll(async () => {
  const db = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  if (db[0]?.name !== "qt_biz_ci_test") throw new Error(`拒绝在非测试库运行：${db[0]?.name}`);
  [admin, finance, sales, expert] = await Promise.all([
    userForRole("ADMIN"), userForRole("FINANCE"), userForRole("SALES"), userForRole("EXPERT"),
  ]);
  baseCustomerId = await mkCustomer("BASE", sales.id);
});

afterAll(async () => {
  try {
    const custRows = await prisma.customer.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } });
    const customerIds = [...new Set([...trackedCustomerIds, ...custRows.map((c) => c.id)])];
    const ctRows = await prisma.contract.findMany({
      where: { OR: [{ contractNo: { startsWith: TAG } }, { customerId: { in: customerIds } }, { id: { in: trackedContractIds } }] },
      select: { id: true },
    });
    const contractIds = [...new Set(ctRows.map((c) => c.id))];
    const invRows = await prisma.invoice.findMany({
      where: { OR: [{ contractId: { in: contractIds } }, { invoiceNo: { contains: TAG } }] },
      select: { id: true },
    });
    const invoiceIds = invRows.map((i) => i.id);
    const payRows = await prisma.payment.findMany({
      where: { OR: [{ contractId: { in: contractIds } }, { invoiceId: { in: invoiceIds } }] },
      select: { id: true },
    });
    const paymentIds = payRows.map((p) => p.id);
    const attRows = await prisma.attachment.findMany({
      where: { OR: [{ originalName: { contains: TAG } }, { objectKey: { contains: TAG } }, { contractId: { in: contractIds } }, { invoiceId: { in: invoiceIds } }] },
      select: { id: true },
    });
    const attachmentIds = attRows.map((a) => a.id);

    const entityIds = [...customerIds, ...contractIds, ...invoiceIds, ...paymentIds, ...attachmentIds];
    await prisma.message.deleteMany({
      where: {
        OR: [
          { entityKey: { contains: TAG } },
          ...entityIds.map((id) => ({ entityKey: { contains: id } })),
          ...contractIds.map((id) => ({ link: { path: ["id"], equals: id } })),
        ],
      },
    });
    await prisma.bankTransaction.deleteMany({ where: { OR: [{ bankRefNo: { startsWith: TAG } }, { paymentId: { in: paymentIds } }] } });
    await prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await prisma.contractReviewLog.deleteMany({ where: { contractId: { in: contractIds } } });
    await prisma.contractOcrResult.deleteMany({ where: { attachmentId: { in: attachmentIds } } });
    await prisma.operationLog.deleteMany({ where: { entityId: { in: entityIds } } });
    await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
    await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    await prisma.contract.deleteMany({ where: { id: { in: contractIds } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  } finally {
    _resetRuntimePermissionsForTests();
    await prisma.$disconnect();
  }
});

describe("客户权限与归属安全不变量", () => {
  it("listCustomerContracts 消费 CUSTOMER.READ，去掉运行时权限后拒绝", async () => {
    try {
      setRuntimePermissions("EXPERT", (ROLE_PERMISSIONS.EXPERT ?? []).filter((p) => p.resource !== RESOURCE.CUSTOMER));
      await expect(listCustomerContracts(expert, baseCustomerId)).rejects.toMatchObject({ errorCode: "FORBIDDEN", status: 403 });
      setRuntimePermissions("EXPERT", ROLE_PERMISSIONS.EXPERT ?? []);
      await expect(listCustomerContracts(expert, baseCustomerId)).resolves.toBeInstanceOf(Array);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });

  it("ownerUserId 空串/越权指定/幽灵员工全部被拒且原归属不变，合法 ADMIN 转移写审计", async () => {
    await expect(updateCustomer(sales, baseCustomerId, { ownerUserId: "" } as never)).rejects.toMatchObject({ status: 400 });
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: baseCustomerId } })).ownerUserId).toBe(sales.id);

    await expect(updateCustomer(sales, baseCustomerId, { ownerUserId: finance.id })).rejects.toMatchObject({ errorCode: "FORBIDDEN", status: 403 });
    await expect(createCustomer(sales, {
      name: `${TAG}-越权新建`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市",
      contactPhone: "05718887777", ownerUserId: finance.id,
    })).rejects.toMatchObject({ status: 403 });
    await expect(createCustomer(admin, {
      name: `${TAG}-幽灵负责人`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市",
      contactPhone: "05718887777", ownerUserId: `ghost-${TAG}`,
    })).rejects.toMatchObject({ status: 400 });

    const moved = await updateCustomer(admin, baseCustomerId, { ownerUserId: sales.id });
    expect(moved.ownerUserId).toBe(sales.id);
    // 先转给 admin 再转回 sales，确认真实变更审计
    await updateCustomer(admin, baseCustomerId, { ownerUserId: admin.id });
    await updateCustomer(admin, baseCustomerId, { ownerUserId: sales.id });
    expect(await prisma.operationLog.count({ where: { entity: "Customer", entityId: baseCustomerId, action: "CUSTOMER_UPDATE" } })).toBeGreaterThanOrEqual(2);
  });
});

describe("客户 360 与发票/回款跨表口径不变量", () => {
  it("客户 360 仅汇总有效开票与确认实收，不含草稿/驳回/作废/计划/取消/退款", async () => {
    const cid = await mkCustomer("OV", sales.id);
    const ct = await mkContractDirect(cid, "OV-CT", 20000);
    const mkInv = async (suffix: string, amount: number, status: string) => prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-OV-${suffix}`, contractId: ct.id, customerId: cid, customerName: ct.customerName,
        invoiceType: "VAT_SPECIAL", amount, taxRate: 0.06, taxAmount: 0, amountExcludingTax: amount,
        applyDate: new Date(), actualIssueDate: status === "ISSUED" ? new Date() : null,
        titleType: "COMPANY", titleName: ct.customerName, status, applicantUserId: sales.id,
        createdById: sales.id, updatedById: sales.id,
      },
    });
    await mkInv("OK", 10000, "ISSUED");
    await mkInv("DR", 2000, "DRAFT");
    await mkInv("RJ", 3000, "REJECTED");
    await mkInv("VD", 1500, "VOIDED");

    const mkPay = (suffix: string, amount: number, status: string, origin: string) => prisma.payment.create({
      data: {
        paymentNo: `${TAG}-P-${suffix}${origin === PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN ? "-PLANNED" : ""}`,
        origin, customerId: cid, contractId: ct.id, amount, receivedAt: new Date(),
        method: "BANK_TRANSFER", status, recorderUserId: sales.id, createdById: sales.id, updatedById: sales.id,
      },
    });
    await mkPay("AUTO", 10000, "PLANNED", PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN);
    await mkPay("MPLAN", 800, "PLANNED", PAYMENT_ORIGIN.MANUAL);
    await mkPay("CAN", 500, "CANCELLED", PAYMENT_ORIGIN.MANUAL);
    await mkPay("REF", 700, "REFUNDED", PAYMENT_ORIGIN.MANUAL);
    await mkPay("CONF", 2500, "CONFIRMED", PAYMENT_ORIGIN.MANUAL);
    await mkPay("RECON", 1500, "RECONCILED", PAYMENT_ORIGIN.MANUAL);

    const ov = await getCustomerOverview(admin, cid);
    expect(ov.totals.invoicedTotal).toBe(10000);
    expect(ov.totals.paidTotal).toBe(4000);
    expect(ov.totals.contractTotal).toBe(20000);
  });

  it("发票创建/编辑写审计、可选字段可清空，跨字段与出票参数防御生效", async () => {
    const ct = await mkContractDirect(baseCustomerId, "AUD-CT", 50000);
    const base = {
      contractId: ct.id, invoiceNo: `${TAG}-AUD-INV`, invoiceType: "VAT_SPECIAL" as const, amount: 1000,
      taxRate: 0.06, applyDate: new Date().toISOString(), dueDate: new Date(Date.now() + 10 * DAY).toISOString(),
      titleType: "COMPANY" as const, titleName: "公司A", taxNo: "91330000123456789X", attachments: [],
    };
    expect(invoiceCreateSchema.safeParse({ ...base, titleType: "PERSONAL" }).success).toBe(false);
    await expect(createInvoice(sales, { ...base, invoiceNo: `${TAG}-P-INV`, titleType: "PERSONAL" })).rejects.toMatchObject({ status: 422 });
    expect(invoiceUpdateSchema.safeParse({ dueDate: null }).success).toBe(true);
    expect(invoiceActionSchema.safeParse({ action: "issue", invoiceNo: "   " }).success).toBe(false);
    expect(invoiceActionSchema.safeParse({ action: "issue", actualIssueDate: "2099-01-01T00:00:00.000Z" }).success).toBe(false);

    const inv = (await createInvoice(sales, base))!;
    expect(inv).toBeTruthy();
    expect(await prisma.operationLog.count({ where: { entity: "Invoice", entityId: inv.id, action: "INVOICE_CREATE" } })).toBe(1);
    expect(await prisma.invoiceAuditLog.count({ where: { invoiceId: inv.id, action: "CREATE" } })).toBe(1);

    await updateInvoice(sales, inv.id, { dueDate: null, remark: "" });
    const afterClear = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(afterClear.dueDate).toBeNull();
    expect(afterClear.remark).toBeNull();
    expect(await prisma.operationLog.count({ where: { entity: "Invoice", entityId: inv.id, action: "INVOICE_UPDATE" } })).toBe(1);

    await invoiceAction(sales, inv.id, { action: "submit" });
    await expect(invoiceAction(finance, inv.id, { action: "reject", reason: "  " })).rejects.toMatchObject({ status: 400 });
    await expect(invoiceAction(finance, inv.id, { action: "issue", invoiceNo: "   " })).rejects.toMatchObject({ status: 422 });
    await expect(invoiceAction(finance, inv.id, { action: "issue", actualIssueDate: "2099-01-01T00:00:00.000Z" })).rejects.toMatchObject({ status: 400 });
  });

  it("红冲不改写已确认实收、红冲对净额为 0 释放重开额度且详情可追溯关联", async () => {
    const ct = await mkContractDirect(baseCustomerId, "RF-CT", 10000);
    const inv = (await createInvoice(sales, {
      contractId: ct.id, invoiceNo: `${TAG}-RF-APPLY`, invoiceType: "VAT_SPECIAL", amount: 1000,
      taxRate: 0.06, applyDate: new Date().toISOString(), titleType: "COMPANY", titleName: "公司A", taxNo: "91330000123456789X", attachments: [],
    }))!;
    await invoiceAction(sales, inv.id, { action: "submit" });
    await invoiceAction(finance, inv.id, { action: "issue", invoiceNo: "01999999999999999999" });

    const p = await createPayment(sales, {
      contractId: ct.id, invoiceId: inv.id, amount: 400, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER",
    });
    await paymentAction(finance, p.id, { action: "confirm", bankRefNo: `${TAG}-RF-REF` });

    await invoiceAction(finance, inv.id, { action: "red-flush", reason: "票面金额有误需换开" });
    const paidAfter = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(paidAfter.status).toBe("CONFIRMED");
    expect(paidAfter.bankRefNo).toBe(`${TAG}-RF-REF`);
    expect(await prisma.operationLog.count({ where: { entity: "Payment", entityId: p.id, action: "PAYMENT_REFUND" } })).toBe(0);

    const [limitAgg, issuedAgg] = await Promise.all([
      prisma.invoice.aggregate({ where: { contractId: ct.id, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] } }, _sum: { amount: true } }),
      prisma.invoice.aggregate({ where: { contractId: ct.id, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] } }, _sum: { amount: true } }),
    ]);
    expect(new Prisma.Decimal(limitAgg._sum.amount ?? 0).toNumber()).toBe(0);
    expect(new Prisma.Decimal(issuedAgg._sum.amount ?? 0).toNumber()).toBe(0);

    const detail = await getInvoice(sales, inv.id);
    expect(detail.linkedInvoice?.amount.toString()).toBe("-1000");
    expect(detail.confirmedPaidAmount).toBe(400);
  });
});

describe("回款并发补录、退回通知与状态机 entityKey", () => {
  it("并发 force 补录受合同/发票行锁约束不超 R-11，成功者即时收缩系统预建计划", async () => {
    const ct = await mkContractDirect(baseCustomerId, "FORCE-CONC", 1000);
    const inv = (await createInvoice(sales, {
      contractId: ct.id, invoiceNo: `${TAG}-FC-INV`, invoiceType: "VAT_SPECIAL", amount: 500,
      taxRate: 0.06, applyDate: new Date().toISOString(), titleType: "COMPANY", titleName: "公司A", taxNo: "91330000123456789X", attachments: [],
    }))!;
    await invoiceAction(sales, inv.id, { action: "submit" });
    await invoiceAction(finance, inv.id, { action: "issue", invoiceNo: "01988888888888888888" });

    const nowIso = new Date().toISOString();
    const results = await Promise.allSettled([
      createPayment(finance, { contractId: ct.id, invoiceId: inv.id, amount: 300, receivedAt: nowIso, method: "BANK_TRANSFER", bankRefNo: `${TAG}-FC-A` }, { force: true, forceReason: "并发补录A" }),
      createPayment(finance, { contractId: ct.id, invoiceId: inv.id, amount: 300, receivedAt: nowIso, method: "BANK_TRANSFER", bankRefNo: `${TAG}-FC-B` }, { force: true, forceReason: "并发补录B" }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ errorCode: "PAYMENT_OVER_INVOICE" });

    const confirmedSum = await prisma.payment.aggregate({
      where: { invoiceId: inv.id, status: "CONFIRMED", deletedAt: null }, _sum: { amount: true },
    });
    expect(Number(confirmedSum._sum.amount)).toBe(300);
    const autoPlan = await prisma.payment.findFirstOrThrow({
      where: { invoiceId: inv.id, origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN, deletedAt: null },
    });
    expect(Number(autoPlan.amount)).toBe(200);
    expect(autoPlan.status).toBe("PLANNED");
  });

  it("状态机透传 entityKey，重复 emit 返回真实插入数 0；退回发 PAYMENT_RETURNED 通知", async () => {
    const ct = await mkContractDirect(baseCustomerId, "RET-CT", 5000);
    const p = await createPayment(sales, {
      contractId: ct.id, amount: 500, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER",
    });
    await paymentAction(finance, p.id, { action: "confirm", bankRefNo: `${TAG}-RET-REF1` });
    const receivedKey = `PAYMENT_RECEIVED:${p.id}`;
    expect(await prisma.message.count({ where: { entityKey: receivedKey } })).toBeGreaterThanOrEqual(1);

    const again = await emit(prisma, {
      type: "PAYMENT_RECEIVED",
      entityKey: receivedKey,
      payload: { paymentId: p.id, paymentNo: p.paymentNo, amount: 500, customerName: "客户" },
      receivers: [p.recorderUserId],
    });
    expect(again).toBe(0);

    await paymentAction(finance, p.id, { action: "return", reason: "流水号录错请核对" });
    const retMsgs = await prisma.message.findMany({
      where: { type: "PAYMENT_RETURNED", receiverUserId: p.recorderUserId, entityKey: { contains: p.id } },
    });
    expect(retMsgs.length).toBe(1);
    expect(retMsgs[0]!.content).toContain("流水号录错请核对");
  });
});

describe("提醒去重/软删过滤与附件绑定完整性", () => {
  it("固定实体跨天可再次收到过期未结清提醒，同日重复执行不再新增且 created 不虚报", async () => {
    const endDate = new Date(startOfBusinessDay(new Date()).getTime() - 5 * DAY);
    const ct = await mkContractDirect(baseCustomerId, "STALE", 10000, { endDate });
    const day1 = new Date(startOfBusinessDay(new Date()).getTime() + 9 * HOUR);
    const day2 = new Date(day1.getTime() + 2 * DAY);
    const prefix = `CONTRACT_EXPIRED_UNPAID:${ct.id}:`;

    const r1 = await tickStaleContracts(day1);
    const count1 = await prisma.message.count({ where: { entityKey: { startsWith: prefix } } });
    expect(r1.created).toBeGreaterThanOrEqual(1);
    expect(count1).toBeGreaterThan(0);

    await tickStaleContracts(day2);
    const count2 = await prisma.message.count({ where: { entityKey: { startsWith: prefix } } });
    expect(count2).toBeGreaterThan(count1);

    const r3 = await tickStaleContracts(day2);
    const count3 = await prisma.message.count({ where: { entityKey: { startsWith: prefix } } });
    expect(r3.created).toBe(0);
    expect(count3).toBe(count2);
  });

  it("已软删 ACTIVE 合同不再触发合同到期提醒", async () => {
    const baseDay = startOfBusinessDay(new Date());
    const endDate = new Date(baseDay.getTime() + 30 * DAY + HOUR);
    const ct = await mkContractDirect(baseCustomerId, "SOFTDEL", 10000, { endDate, deletedAt: new Date() });
    await contractExpiringJob(new Date(), []);
    expect(await prisma.message.count({ where: { entityKey: { startsWith: `CONTRACT_EXPIRING:${ct.id}:` } } })).toBe(0);
  });

  it("未上传完成附件不能保存合同，完成后可绑定并自动发布；伪造 legacy id 被拒", async () => {
    const att = await prisma.attachment.create({
      data: {
        objectKey: `${TAG}/pending-upload.txt`, bucket: "test-bucket", originalName: `${TAG}-待上传.txt`,
        mimeType: "text/plain", size: 100, uploadedById: sales.id, uploadCompletedAt: null,
      },
    });
    const input = {
      customerId: baseCustomerId, contractNo: `${TAG}-ATT-CT`, title: "附件完整性测试合同", serviceType: "OTHER",
      signDate: new Date(Date.now() - 2 * DAY).toISOString(), startDate: new Date(Date.now() - DAY).toISOString(),
      endDate: new Date(Date.now() + 20 * DAY).toISOString(), totalAmount: 1000, taxRate: 0.06 as const,
      paymentMethod: "LUMP_SUM" as const, attachments: [rawAttachmentRow(att)],
    };
    await expect(createContract(sales, input)).rejects.toMatchObject({ status: 422 });
    expect(await prisma.contract.count({ where: { contractNo: input.contractNo } })).toBe(0);

    const ready = await prisma.attachment.update({ where: { id: att.id }, data: { uploadCompletedAt: new Date() } });
    const created = (await createContract(sales, { ...input, attachments: [rawAttachmentRow(ready)] }))!;
    trackedContractIds.push(created.id);
    expect(created.status).toBe("ACTIVE");
    expect(created.attachments).toHaveLength(1);

    await expect(createContract(sales, {
      ...input, contractNo: `${TAG}-ATT-LEGACY`,
      attachments: [{ ...rawAttachmentRow(ready), id: "legacy-forged-1" }],
    })).rejects.toMatchObject({ status: 400 });
  });

});
