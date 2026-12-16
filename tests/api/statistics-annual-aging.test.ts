import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { getAnnualAgingAt } from "@/server/services/statistics";

const TAG = `TEST-ANNUAL-AGING-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let dbReachable = false;
let sales: SessionUser | null = null;
let salesId = "";
let adminId = "";
let customerId = "";
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    return;
  }
  const admin = await prisma.user.findFirst({ where: { role: { code: "ADMIN" }, deletedAt: null }, select: { id: true } });
  const salesRow = await prisma.user.create({
    data: {
      employeeNo: `${TAG}-S`,
      name: `${TAG}-销售`,
      email: `${TAG}@example.com`,
      passwordHash: "not-valid",
      role: { connect: { code: "SALES" } }
    },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!admin) return;
  adminId = admin.id;
  salesId = salesRow.id;
  sales = { ...salesRow, roleCode: "SALES", permissions: [] };
  const customer = await prisma.customer.create({
    data: {
      code: TAG,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      ownerUserId: salesRow.id,
      createdById: salesRow.id,
      updatedById: salesRow.id
    }
  });
  customerId = customer.id;

  const makeContract = async (suffix: string, ownerUserId: string) => {
    const contract = await prisma.contract.create({
      data: {
        contractNo: `${TAG}-${suffix}`,
        customerId,
        customerName: `${TAG}-客户`,
        title: `${TAG}-${suffix}`,
        serviceType: "OTHER",
        signDate: new Date(2026, 0, 1),
        startDate: new Date(2026, 0, 1),
        endDate: new Date(2027, 0, 1),
        totalAmount: 1000,
        taxRate: 0.06,
        taxAmount: 60,
        amountExcludingTax: 940,
        paymentMethod: "LUMP_SUM",
        attachments: [],
        status: "ACTIVE",
        ownerUserId,
        signerId: ownerUserId,
        createdById: ownerUserId,
        updatedById: ownerUserId
      }
    });
    contractIds.push(contract.id);
    return contract;
  };
  const owned = await makeContract("OWNED", salesRow.id);
  const future = await makeContract("FUTURE", salesRow.id);
  const other = await makeContract("OTHER", adminId);

  const makeInvoice = async (contractId: string, suffix: string, issue: Date, due: Date, amount: number) => {
    const invoice = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-INV-${suffix}`,
        contractId,
        customerId,
        customerName: `${TAG}-客户`,
        invoiceType: "VAT_SPECIAL",
        amount,
        taxRate: 0.06,
        taxAmount: amount * 0.06,
        amountExcludingTax: amount * 0.94,
        applyDate: issue,
        actualIssueDate: issue,
        dueDate: due,
        titleType: "COMPANY",
        titleName: `${TAG}-抬头`,
        status: "ISSUED",
        applicantUserId: salesRow.id,
        attachments: [],
        createdById: salesRow.id,
        updatedById: salesRow.id
      }
    });
    invoiceIds.push(invoice.id);
    return invoice;
  };
  const overdue = await makeInvoice(owned.id, "OVERDUE", new Date(2026, 8, 1), new Date(2026, 8, 30), 1000);
  await makeInvoice(owned.id, "DUE-NOW", new Date(2026, 11, 1), new Date(2026, 11, 31, 23, 30), 100);
  await makeInvoice(future.id, "FUTURE", new Date(2027, 0, 1), new Date(2026, 11, 1), 500);
  await makeInvoice(other.id, "OTHER", new Date(2026, 8, 1), new Date(2026, 8, 30), 700);
  const dqFuture = await makeInvoice(owned.id, "DQ-FUTURE-DUE", new Date(2026, 11, 1), new Date(2027, 0, 31), 200);
  const dqDue = await makeInvoice(owned.id, "DQ-DUE", new Date(2026, 8, 1), new Date(2026, 8, 30), 300);
  const dqPaid = await makeInvoice(owned.id, "DQ-PAID", new Date(2026, 8, 1), new Date(2026, 8, 30), 400);
  await prisma.invoiceDataQualityIssue.createMany({
    data: [dqFuture, dqDue, dqPaid].map((invoice) => ({
      invoiceId: invoice.id,
      issueCode: "INVALID_AGING_DATE",
      status: "OPEN"
    }))
  });

  const makePayment = async (invoiceId: string, suffix: string, receivedAt: Date, amount: number) => {
    const payment = await prisma.payment.create({
      data: {
        paymentNo: `${TAG}-PAY-${suffix}`,
        customerId,
        contractId: owned.id,
        invoiceId,
        amount,
        receivedAt,
        method: "BANK_TRANSFER",
        status: "CONFIRMED",
        recorderUserId: salesRow.id,
        createdById: salesRow.id,
        updatedById: salesRow.id
      }
    });
    paymentIds.push(payment.id);
  };
  await makePayment(overdue.id, "BEFORE", new Date(2026, 11, 31, 23, 0), 200);
  await makePayment(overdue.id, "AFTER", new Date(2026, 11, 31, 23, 45), 300);
  await makePayment(dqPaid.id, "DQ-PAID", new Date(2026, 11, 1), 400);
});

afterAll(async () => {
  if (!dbReachable) return;
  await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
  await prisma.contract.deleteMany({ where: { id: { in: contractIds } } });
  if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
  if (salesId) await prisma.user.deleteMany({ where: { id: salesId } });
});

describe("getAnnualAgingAt", () => {
  it("严格截止到期末时刻，不纳入期末后回款、期末后开票或他人合同", async (ctx) => {
    if (!dbReachable || !sales) return ctx.skip();
    const result = await getAnnualAgingAt(sales, new Date(2026, 11, 31, 23, 30));

    expect(result.buckets["90+"]).toBe(800);
    expect(result.buckets["0-30"]).toBe(100);
    expect(result.totalReceivable).toBe(900);
    expect(result.dataQualityExcludedAmount).toBe(300);
    expect(result.dataQualityExcludedInvoiceCount).toBe(1);
    expect(result.customers).toEqual([
      expect.objectContaining({ name: `${TAG}-客户`, totalReceivable: 900, over90Amount: 800, invoiceCount: 2 })
    ]);
  });

  it("本地凌晨也不扩张到 UTC 日末", async (ctx) => {
    if (!dbReachable || !sales) return ctx.skip();
    const result = await getAnnualAgingAt(sales, new Date(2026, 11, 31, 0, 30));

    expect(result.buckets["90+"]).toBe(1000);
    expect(result.buckets["0-30"]).toBe(0);
    expect(result.totalReceivable).toBe(1000);
    expect(result.dataQualityExcludedAmount).toBe(300);
    expect(result.dataQualityExcludedInvoiceCount).toBe(1);
  });
});
