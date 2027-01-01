import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { invoiceAction } from "@/server/services/invoice/action";
import { pfAmount } from "@/lib/shared/print-format";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", () => ({
  requireSession: async (): Promise<SessionUser> => sessionHolder.actor!,
}));

import { GET as invoicePdfRoute } from "@/app/api/invoices/[id]/pdf/route";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T9FX4-${Date.now().toString(36).toUpperCase()}`;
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
  sessionHolder.actor = finance;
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
    { name: "clear red-flush links", run: () => prisma.invoice.updateMany({ where: { id: { in: invoiceIds } }, data: { linkedInvoiceId: null } }) },
    { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } }) },
    { name: "contract", run: () => prisma.contract.deleteMany({ where: { id: contractId } }) },
    { name: "customer", run: () => prisma.customer.deleteMany({ where: { id: customerId } }) },
    { name: "verify TAG zero", run: async () => {
      const [customers, contracts, invoices, payments] = await Promise.all([
        prisma.customer.count({ where: { code: { startsWith: TAG } } }),
        prisma.contract.count({ where: { contractNo: { startsWith: TAG } } }),
        prisma.invoice.count({ where: { OR: [{ invoiceNo: { startsWith: TAG } }, { applicationNo: { startsWith: TAG } }] } }),
        prisma.payment.count({ where: { paymentNo: { startsWith: TAG } } }),
      ]);
      if (customers + contracts + invoices + payments !== 0) {
        throw new Error(`F3/F7 leftover customers=${customers}, contracts=${contracts}, invoices=${invoices}, payments=${payments}`);
      }
    } },
    { name: "reset session", run: async () => { sessionHolder.actor = null; } },
  ], () => prisma.$disconnect());
});

async function mkInvoice(label: string, amount: string, applicationNo?: string) {
  sequence += 1;
  return prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV-${label}`, ...(applicationNo ? { applicationNo } : {}),
      contractId, customerId, customerName: `${TAG}-客户`, invoiceType: "VAT_GENERAL", amount,
      taxRate: "0.06", taxAmount: new Prisma.Decimal(amount).mul("0.06").div("1.06").toDecimalPlaces(2),
      amountExcludingTax: new Prisma.Decimal(amount).div("1.06").toDecimalPlaces(2),
      applyDate: new Date(), actualIssueDate: new Date(), titleType: "COMPANY", titleName: `${TAG}-客户`,
      status: "ISSUED", applicantUserId: finance.id, financeUserId: finance.id,
      attachments: [], createdById: finance.id, updatedById: finance.id,
    },
  });
}

async function mkPayment(label: string, amount: string, invoiceId: string | null) {
  return prisma.payment.create({
    data: {
      paymentNo: `${TAG}-P-${label}`, customerId, contractId, invoiceId, amount,
      receivedAt: new Date("2027-01-01T01:02:03Z"), method: "BANK_TRANSFER",
      bankRefNo: `${TAG}-REF-${label}`, status: "CONFIRMED", confirmedAt: new Date("2027-01-01T01:02:03Z"),
      recorderUserId: finance.id, createdById: finance.id, updatedById: finance.id,
    },
  });
}

describe("发票 PDF 分摊份额与红冲编号边界", () => {
  it("A/B 打印页展示各票 allocatedAmount，并明确区分整笔回款", async () => {
    const invoiceA = await mkInvoice("PDF-A", "1000");
    const invoiceB = await mkInvoice("PDF-B", "1000");
    const multi = await mkPayment("PDF-MULTI", "2000", null);
    const single = await mkPayment("PDF-SINGLE", "500", invoiceA.id);
    await prisma.paymentAllocation.createMany({
      data: [
        { paymentId: multi.id, invoiceId: invoiceA.id, amount: "600" },
        { paymentId: multi.id, invoiceId: invoiceB.id, amount: "800" },
        { paymentId: single.id, invoiceId: invoiceA.id, amount: "200" },
      ],
    });

    const responseA = await invoicePdfRoute(new Request(`http://localhost/api/invoices/${invoiceA.id}/pdf`), {
      params: Promise.resolve({ id: invoiceA.id }),
    });
    const responseB = await invoicePdfRoute(new Request(`http://localhost/api/invoices/${invoiceB.id}/pdf`), {
      params: Promise.resolve({ id: invoiceB.id }),
    });
    expect(responseA.status).toBe(200);
    expect(responseB.status).toBe(200);
    const [htmlA, htmlB] = await Promise.all([responseA.text(), responseB.text()]);

    expect(htmlA).toContain(multi.paymentNo);
    expect(htmlA).toContain(single.paymentNo);
    expect(htmlA).toContain(`计入本票 ${pfAmount(600)}`);
    expect(htmlA).toContain(`计入本票 ${pfAmount(200)}`);
    expect(htmlA).toContain(`整笔 ${pfAmount(2000)}`);
    expect(htmlA).not.toContain(`<td>${pfAmount(2000)} · 到账`);
    expect(htmlA).not.toContain(`<td>${pfAmount(500)} · 到账`);
    expect(htmlB).toContain(multi.paymentNo);
    expect(htmlB).toContain(`计入本票 ${pfAmount(800)}`);
    expect(htmlB).not.toContain(`<td>${pfAmount(2000)} · 到账`);
  });

  it("50 字 applicationNo 与空白显式红冲号仍生成长度不超过 50 的唯一默认号", async () => {
    const applicationNo = `${TAG}-LONG-APP`.padEnd(50, "X").slice(0, 50);
    expect(applicationNo).toHaveLength(50);
    const original = await mkInvoice("RED-LONG", "100", applicationNo);

    const result = await invoiceAction(finance, original.id, {
      action: "red-flush",
      reason: "长申请单号红冲回归",
      redInvoiceNo: "   ",
    }) as { original: { status: string }; redFlush: { id: string; invoiceNo: string | null } };

    expect(result.original.status).toBe("RED_FLUSHED");
    expect(result.redFlush.invoiceNo).toMatch(/^RED-/);
    expect(result.redFlush.invoiceNo!.trim().length).toBeGreaterThan(0);
    expect(result.redFlush.invoiceNo!.length).toBeLessThanOrEqual(50);
  });
});
