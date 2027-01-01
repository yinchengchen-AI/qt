import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { createPayment, paymentAction, replacePaymentAllocations } from "@/server/services/payment";
import { PAYMENT_ORIGIN } from "@/lib/payment/policy";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T9FX2-${Date.now().toString(36).toUpperCase()}`;
let finance: SessionUser;
let customerId = "";
let contractId = "";
let sequence = 0;

beforeAll(async () => {
  const user = await prisma.user.findFirstOrThrow({
    where: { role: { code: "FINANCE" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  finance = { ...user, email: user.email ?? "", roleCode: "FINANCE", permissions: [] };
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C`, name: `${TAG}-客户`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "05718885500",
      ownerUserId: finance.id, createdById: finance.id, updatedById: finance.id,
    },
  });
  customerId = customer.id;
  const contract = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT`, customerId, customerName: customer.name, title: `${TAG}-合同`,
      serviceType: "OTHER", signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2027-12-31T00:00:00Z"),
      totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62",
      paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: finance.id, signerId: finance.id,
      attachments: [], createdById: finance.id, updatedById: finance.id,
    },
  });
  contractId = contract.id;
});

afterAll(async () => {
  let invoiceIds: string[] = [];
  let paymentIds: string[] = [];
  await runCleanupSteps([
    { name: "collect own entities", run: async () => {
      invoiceIds = (await prisma.invoice.findMany({ where: { contractId }, select: { id: true } })).map((row) => row.id);
      paymentIds = (await prisma.payment.findMany({ where: { contractId }, select: { id: true } })).map((row) => row.id);
    } },
    { name: "messages", run: () => prisma.message.deleteMany({
      where: { OR: [...paymentIds, ...invoiceIds].map((id) => ({ entityKey: { contains: id } })) },
    }) },
    { name: "operation logs", run: () => prisma.operationLog.deleteMany({
      where: { OR: [
        { entity: "Payment", entityId: { in: paymentIds } },
        { entity: "Invoice", entityId: { in: invoiceIds } },
        { entity: "Contract", entityId: contractId },
        { entity: "Customer", entityId: customerId },
      ] },
    }) },
    { name: "allocations", run: () => prisma.paymentAllocation.deleteMany({
      where: { OR: [{ paymentId: { in: paymentIds } }, { invoiceId: { in: invoiceIds } }] },
    }) },
    { name: "payments", run: () => prisma.payment.deleteMany({ where: { id: { in: paymentIds } } }) },
    { name: "invoice audit logs", run: () => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds } } }) },
    { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } }) },
    { name: "contract", run: () => prisma.contract.deleteMany({ where: { id: contractId } }) },
    { name: "customer", run: () => prisma.customer.deleteMany({ where: { id: customerId } }) },
    { name: "verify TAG zero", run: async () => {
      const [customers, contracts, invoices, payments] = await Promise.all([
        prisma.customer.count({ where: { code: { startsWith: TAG } } }),
        prisma.contract.count({ where: { contractNo: { startsWith: TAG } } }),
        prisma.invoice.count({ where: { invoiceNo: { startsWith: TAG } } }),
        prisma.payment.count({ where: { paymentNo: { startsWith: TAG } } }),
      ]);
      if (customers + contracts + invoices + payments !== 0) {
        throw new Error(`F2 leftover customers=${customers}, contracts=${contracts}, invoices=${invoices}, payments=${payments}`);
      }
    } },
  ], () => prisma.$disconnect());
});

async function mkInvoice(label: string, amount: string) {
  sequence += 1;
  return prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV-${label}`, contractId, customerId, customerName: `${TAG}-客户`,
      invoiceType: "VAT_GENERAL", amount, taxRate: "0.06",
      taxAmount: new Prisma.Decimal(amount).mul("0.06").div("1.06").toDecimalPlaces(2),
      amountExcludingTax: new Prisma.Decimal(amount).div("1.06").toDecimalPlaces(2),
      applyDate: new Date(), actualIssueDate: new Date(), titleType: "COMPANY", titleName: `${TAG}-客户`,
      status: "ISSUED", applicantUserId: finance.id, financeUserId: finance.id,
      attachments: [], createdById: finance.id, updatedById: finance.id,
    },
  });
}

async function mkSystemPlan(invoiceId: string, label: string, amount: string, status = "PLANNED") {
  return prisma.payment.create({
    data: {
      paymentNo: `${TAG}-${label}-PLANNED`, origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN,
      customerId, contractId, invoiceId, amount, receivedAt: new Date(), method: "BANK_TRANSFER",
      status, recorderUserId: finance.id, createdById: finance.id, updatedById: finance.id,
    },
  });
}

async function confirmManual(amount: number, label: string, invoiceId?: string) {
  const payment = await createPayment(finance, {
    contractId, invoiceId, amount, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER",
  });
  await paymentAction(finance, payment.id, { action: "confirm", bankRefNo: `${TAG}-REF-${label}` });
  return payment;
}

describe("系统自动预建计划重激活", () => {
  it("足额确认取消为零后，退款重激活全额计划并写自动调整审计", async () => {
    const invoice = await mkInvoice("REFUND", "500");
    const plan = await mkSystemPlan(invoice.id, "REFUND", "500");
    const payment = await confirmManual(500, "REFUND", invoice.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: plan.id } })).status).toBe("CANCELLED");
    expect(Number((await prisma.payment.findUniqueOrThrow({ where: { id: plan.id } })).amount)).toBe(0);

    await paymentAction(finance, payment.id, { action: "refund", reason: "测试退款重激活" });

    const reactivated = await prisma.payment.findUniqueOrThrow({ where: { id: plan.id } });
    expect(reactivated.status).toBe("PLANNED");
    expect(reactivated.amount.toFixed(2)).toBe("500.00");
    expect(await prisma.operationLog.count({
      where: { entity: "Payment", entityId: plan.id, action: "PAYMENT_PLAN_AUTO_ADJUST" },
    })).toBeGreaterThanOrEqual(1);
  });

  it("多票实收回退为 PLANNED 后清空分摊并重激活各票计划", async () => {
    const invoiceA = await mkInvoice("RETURN-A", "500");
    const invoiceB = await mkInvoice("RETURN-B", "100");
    const planA = await mkSystemPlan(invoiceA.id, "RETURN-A", "500");
    const planB = await mkSystemPlan(invoiceB.id, "RETURN-B", "100");
    const payment = await confirmManual(600, "RETURN");
    await replacePaymentAllocations(finance, payment.id, [
      { invoiceId: invoiceA.id, amount: "500" },
      { invoiceId: invoiceB.id, amount: "100" },
    ]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planA.id } })).status).toBe("CANCELLED");

    await paymentAction(finance, payment.id, { action: "return", reason: "测试退回重激活" });

    for (const [id, amount] of [[planA.id, "500.00"], [planB.id, "100.00"]] as const) {
      const row = await prisma.payment.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe("PLANNED");
      expect(row.amount.toFixed(2)).toBe(amount);
    }
  });

  it("分摊移离 A 后 A 重激活剩余额度，B 足额后收缩为零", async () => {
    const invoiceA = await mkInvoice("MOVE-A", "500");
    const invoiceB = await mkInvoice("MOVE-B", "1000");
    const planA = await mkSystemPlan(invoiceA.id, "MOVE-A", "500");
    const planB = await mkSystemPlan(invoiceB.id, "MOVE-B", "1000");
    const payment = await confirmManual(1000, "MOVE");
    await replacePaymentAllocations(finance, payment.id, [
      { invoiceId: invoiceA.id, amount: "500" },
      { invoiceId: invoiceB.id, amount: "500" },
    ]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planA.id } })).status).toBe("CANCELLED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planB.id } })).amount.toFixed(2)).toBe("500.00");

    await replacePaymentAllocations(finance, payment.id, [{ invoiceId: invoiceB.id, amount: "1000" }]);

    const [afterA, afterB] = await Promise.all([
      prisma.payment.findUniqueOrThrow({ where: { id: planA.id } }),
      prisma.payment.findUniqueOrThrow({ where: { id: planB.id } }),
    ]);
    expect(afterA.status).toBe("PLANNED");
    expect(afterA.amount.toFixed(2)).toBe("500.00");
    expect(afterB.status).toBe("CANCELLED");
    expect(afterB.amount.toFixed(2)).toBe("0.00");
  });

  it("手工取消的正金额系统行保持取消且不计入手工 PLANNED，仅自动零行可重激活", async () => {
    const invoice = await mkInvoice("MANUAL-CANCEL", "1000");
    const manuallyCancelled = await mkSystemPlan(invoice.id, "MANUAL-CANCEL", "1000");
    const autoZero = await mkSystemPlan(invoice.id, "AUTO-ZERO", "0", "CANCELLED");

    await paymentAction(finance, manuallyCancelled.id, { action: "cancel" });

    const [manualRow, zeroRow] = await Promise.all([
      prisma.payment.findUniqueOrThrow({ where: { id: manuallyCancelled.id } }),
      prisma.payment.findUniqueOrThrow({ where: { id: autoZero.id } }),
    ]);
    expect(manualRow.status).toBe("CANCELLED");
    expect(manualRow.amount.toFixed(2)).toBe("1000.00");
    expect(zeroRow.status).toBe("PLANNED");
    expect(zeroRow.amount.toFixed(2)).toBe("1000.00");
  });
});
