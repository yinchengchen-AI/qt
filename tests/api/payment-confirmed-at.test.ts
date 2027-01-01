import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { createPayment, paymentAction, refundPaymentInTx } from "@/server/services/payment";
import { getEffectivePaidByInvoiceIds } from "@/server/services/payment/allocation";
import { replacePaymentAllocations } from "@/server/services/payment/allocation-service";
import { manualMatch, unmatchTransaction } from "@/server/services/reconciliation";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T8CA${Date.now().toString(36).toUpperCase()}`;
const NONE = ["__none__"];
let financeUser: SessionUser;
let adminUser: SessionUser;
let sequence = 0;
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];
const bankTransactionIds: string[] = [];

async function loadUser(roleCode: "FINANCE" | "ADMIN"): Promise<SessionUser> {
  const user = await prisma.user.findFirstOrThrow({
    where: { role: { code: roleCode }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  return { ...user, email: user.email ?? `${user.employeeNo}@example.test`, roleCode, permissions: [] };
}

async function makeContract() {
  const suffix = ++sequence;
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C${suffix}`,
      name: `${TAG}-客户${suffix}`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "05718886666",
      ownerUserId: financeUser.id,
      createdById: financeUser.id,
      updatedById: financeUser.id,
    },
  });
  customerIds.push(customer.id);
  const contract = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT${suffix}`,
      customerId: customer.id,
      customerName: customer.name,
      title: `${TAG}-合同${suffix}`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00.000Z"),
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2028-01-01T00:00:00.000Z"),
      totalAmount: "1000000",
      taxRate: "0.06",
      taxAmount: "56603.77",
      amountExcludingTax: "943396.23",
      paymentMethod: "LUMP_SUM",
      status: "ACTIVE",
      ownerUserId: financeUser.id,
      signerId: financeUser.id,
      attachments: [],
      createdById: financeUser.id,
      updatedById: financeUser.id,
    },
  });
  contractIds.push(contract.id);
  return { customer, contract };
}

async function makeInvoice(contract: { id: string; customerId: string; customerName: string }, amount = "10000") {
  const suffix = ++sequence;
  const invoice = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV${suffix}`,
      contractId: contract.id,
      customerId: contract.customerId,
      customerName: contract.customerName,
      invoiceType: "VAT_GENERAL",
      amount,
      taxRate: "0.06",
      taxAmount: "0",
      amountExcludingTax: amount,
      applyDate: new Date("2026-01-01T00:00:00.000Z"),
      actualIssueDate: new Date("2026-01-01T00:00:00.000Z"),
      dueDate: new Date("2026-02-01T00:00:00.000Z"),
      titleType: "COMPANY",
      titleName: contract.customerName,
      status: "ISSUED",
      applicantUserId: financeUser.id,
      financeUserId: financeUser.id,
      attachments: [],
      createdById: financeUser.id,
      updatedById: financeUser.id,
    },
  });
  invoiceIds.push(invoice.id);
  return invoice;
}

async function makePayment(
  contract: { id: string; customerId: string },
  options: { invoiceId?: string | null; amount?: string; status?: string; receivedAt?: Date } = {},
) {
  const suffix = ++sequence;
  const payment = await prisma.payment.create({
    data: {
      paymentNo: `${TAG}-P${suffix}`,
      customerId: contract.customerId,
      contractId: contract.id,
      invoiceId: options.invoiceId ?? null,
      amount: options.amount ?? "1000",
      receivedAt: options.receivedAt ?? new Date(),
      method: "BANK_TRANSFER",
      bankRefNo: `${TAG}-REF${suffix}`,
      status: options.status ?? "PLANNED",
      recorderUserId: financeUser.id,
      createdById: financeUser.id,
      updatedById: financeUser.id,
    },
  });
  paymentIds.push(payment.id);
  return payment;
}

async function makeBankTransaction(amount: string) {
  const suffix = ++sequence;
  const transaction = await prisma.bankTransaction.create({
    data: {
      bankRefNo: `${TAG}-BT${suffix}`,
      transactionDate: new Date(),
      amount,
      currency: "CNY",
      direction: "IN",
      accountNo: "T8CA",
      matchStatus: "UNMATCHED",
      importBatchId: `${TAG}-BATCH${suffix}`,
      importedById: financeUser.id,
    },
  });
  bankTransactionIds.push(transaction.id);
  return transaction;
}

beforeAll(async () => {
  [financeUser, adminUser] = await Promise.all([loadUser("FINANCE"), loadUser("ADMIN")]);
});

afterAll(async () => {
  let customers = [...customerIds];
  let contracts = [...contractIds];
  let invoices = [...invoiceIds];
  let payments = [...paymentIds];
  let transactions = [...bankTransactionIds];
  const errors: unknown[] = [];
  try {
    customers = [...new Set([...customers, ...(await prisma.customer.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((row) => row.id)])];
    contracts = [...new Set([...contracts, ...(await prisma.contract.findMany({ where: { contractNo: { startsWith: TAG } }, select: { id: true } })).map((row) => row.id)])];
    invoices = [...new Set([...invoices, ...(await prisma.invoice.findMany({ where: { OR: [{ id: { in: invoices.length ? invoices : NONE } }, { contractId: { in: contracts.length ? contracts : NONE } }] }, select: { id: true } })).map((row) => row.id)])];
    payments = [...new Set([...payments, ...(await prisma.payment.findMany({ where: { OR: [{ id: { in: payments.length ? payments : NONE } }, { contractId: { in: contracts.length ? contracts : NONE } }] }, select: { id: true } })).map((row) => row.id)])];
    transactions = [...new Set([...transactions, ...(await prisma.bankTransaction.findMany({ where: { OR: [{ id: { in: transactions.length ? transactions : NONE } }, { importBatchId: { startsWith: TAG } }] }, select: { id: true } })).map((row) => row.id)])];
  } catch (error) {
    errors.push(error);
  }
  const entityIds = [...customers, ...contracts, ...invoices, ...payments, ...transactions];
  try {
    await runCleanupSteps([
      { name: "discrepancies", run: () => prisma.reconciliationDiscrepancy.deleteMany({ where: { OR: [{ paymentId: { in: payments.length ? payments : NONE } }, { bankTransactionId: { in: transactions.length ? transactions : NONE } }] } }) },
      { name: "messages", run: async () => {
        await prisma.message.deleteMany({ where: { OR: [{ title: { contains: TAG } }, { content: { contains: TAG } }] } });
        for (const id of entityIds) {
          await prisma.$executeRaw`DELETE FROM "Message" WHERE "entityKey" LIKE ${`%${id}%`}`;
        }
      } },
      { name: "operation logs", run: () => prisma.operationLog.deleteMany({ where: { entityId: { in: entityIds.length ? entityIds : NONE } } }) },
      { name: "allocations", run: () => prisma.paymentAllocation.deleteMany({ where: { OR: [{ paymentId: { in: payments.length ? payments : NONE } }, { invoiceId: { in: invoices.length ? invoices : NONE } }] } }) },
      { name: "bank transactions", run: () => prisma.bankTransaction.deleteMany({ where: { id: { in: transactions.length ? transactions : NONE } } }) },
      { name: "invoice audit logs", run: () => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoices.length ? invoices : NONE } } }) },
      { name: "payments", run: () => prisma.payment.deleteMany({ where: { id: { in: payments.length ? payments : NONE } } }) },
      { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoices.length ? invoices : NONE } } }) },
      { name: "contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: contracts.length ? contracts : NONE } } }) },
      { name: "customers", run: () => prisma.customer.deleteMany({ where: { id: { in: customers.length ? customers : NONE } } }) },
      { name: "verify TAG zero", run: async () => {
        const [customerLeft, contractLeft, paymentLeft, transactionLeft] = await Promise.all([
          prisma.customer.count({ where: { code: { startsWith: TAG } } }),
          prisma.contract.count({ where: { contractNo: { startsWith: TAG } } }),
          prisma.payment.count({ where: { paymentNo: { startsWith: TAG } } }),
          prisma.bankTransaction.count({ where: { importBatchId: { startsWith: TAG } } }),
        ]);
        expect({ customerLeft, contractLeft, paymentLeft, transactionLeft }).toEqual({ customerLeft: 0, contractLeft: 0, paymentLeft: 0, transactionLeft: 0 });
      } },
    ]);
  } catch (error) {
    errors.push(error);
  }
  try {
    await prisma.$disconnect();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length > 0) throw new AggregateError(errors, "T8CA 测试清理失败");
});

describe("Payment.confirmedAt 迁移与生命周期", () => {
  it("迁移提供 timestamptz(6) 列和 status+confirmedAt 索引", async () => {
    const columns = await prisma.$queryRaw<Array<{ data_type: string; datetime_precision: number | null }>>`
      SELECT data_type, datetime_precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Payment' AND column_name = 'confirmedAt'
    `;
    expect(columns).toEqual([{ data_type: "timestamp with time zone", datetime_precision: 6 }]);
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'Payment' AND indexname = 'Payment_status_confirmedAt_idx'
    `;
    expect(indexes).toEqual([{ indexname: "Payment_status_confirmedAt_idx" }]);
  });

  it("确认、对账、退回、重确认、退款和取消遵循首次确认时点规则", async () => {
    const { contract } = await makeContract();
    const invoice = await makeInvoice(contract);
    const payment = await createPayment(financeUser, {
      contractId: contract.id,
      invoiceId: invoice.id,
      amount: 1000,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
      bankRefNo: `${TAG}-LIFE-INITIAL`,
    });
    paymentIds.push(payment.id);
    expect(payment.status).toBe("PLANNED");
    expect(payment.confirmedAt).toBeNull();

    const beforeConfirm = Date.now();
    await paymentAction(financeUser, payment.id, { action: "confirm" });
    const afterConfirm = Date.now();
    const confirmed = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.confirmedAt!.getTime()).toBeGreaterThanOrEqual(beforeConfirm);
    expect(confirmed.confirmedAt!.getTime()).toBeLessThanOrEqual(afterConfirm);
    const firstConfirmedAt = confirmed.confirmedAt!;

    await paymentAction(financeUser, payment.id, { action: "reconcile" });
    const reconciled = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(reconciled.confirmedAt?.toISOString()).toBe(firstConfirmedAt.toISOString());

    const returnable = await createPayment(financeUser, {
      contractId: contract.id,
      invoiceId: invoice.id,
      amount: 1000,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
      bankRefNo: `${TAG}-LIFE-RETURN`,
    });
    paymentIds.push(returnable.id);
    await paymentAction(financeUser, returnable.id, { action: "confirm" });
    const beforeReturnConfirmedAt = (await prisma.payment.findUniqueOrThrow({ where: { id: returnable.id } })).confirmedAt;
    expect(beforeReturnConfirmedAt).toBeInstanceOf(Date);
    await paymentAction(financeUser, returnable.id, { action: "return", reason: `${TAG}-退回` });
    const returned = await prisma.payment.findUniqueOrThrow({ where: { id: returnable.id } });
    expect(returned.status).toBe("PLANNED");
    expect(returned.confirmedAt).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 20));
    await paymentAction(financeUser, returnable.id, { action: "confirm", bankRefNo: `${TAG}-LIFE-RECONFIRM` });
    const reconfirmed = await prisma.payment.findUniqueOrThrow({ where: { id: returnable.id } });
    expect(reconfirmed.confirmedAt!.getTime()).toBeGreaterThan(beforeReturnConfirmedAt!.getTime());

    await paymentAction(financeUser, returnable.id, { action: "refund", reason: `${TAG}-退款` });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: returnable.id } })).confirmedAt).toBeNull();

    const cancelled = await makePayment(contract, { invoiceId: invoice.id });
    await prisma.$executeRaw`UPDATE "Payment" SET "confirmedAt" = ${new Date()} WHERE id = ${cancelled.id}`;
    await paymentAction(financeUser, cancelled.id, { action: "cancel" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: cancelled.id } })).confirmedAt).toBeNull();

    const refundedInTx = await makePayment(contract, { invoiceId: invoice.id, status: "CONFIRMED" });
    await prisma.$executeRaw`UPDATE "Payment" SET "confirmedAt" = ${new Date()} WHERE id = ${refundedInTx.id}`;
    await prisma.$transaction(async (tx) => {
      await refundPaymentInTx(tx, {
        id: refundedInTx.id,
        status: "CONFIRMED",
        amount: new Prisma.Decimal(refundedInTx.amount),
        remark: refundedInTx.remark,
      }, financeUser.id, `${TAG}-事务退款`);
    });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: refundedInTx.id } })).confirmedAt).toBeNull();
  });

  it("force 补录以写入时刻确认，分摊编辑不改变 confirmedAt", async () => {
    const { contract } = await makeContract();
    const invoiceA = await makeInvoice(contract);
    const invoiceB = await makeInvoice(contract);
    const backdated = new Date("2020-01-01T00:00:00.000Z");
    const beforeCreate = Date.now();
    const payment = await createPayment(adminUser, {
      contractId: contract.id,
      invoiceId: invoiceA.id,
      amount: 1000,
      receivedAt: backdated.toISOString(),
      method: "BANK_TRANSFER",
      bankRefNo: `${TAG}-FORCE`,
    }, { force: true, forceReason: `${TAG}-测试补录` });
    paymentIds.push(payment.id);
    const afterCreate = Date.now();
    expect(payment.confirmedAt).toBeInstanceOf(Date);
    expect(payment.receivedAt.toISOString()).toBe(backdated.toISOString());
    expect(payment.confirmedAt!.getTime()).toBeGreaterThanOrEqual(beforeCreate);
    expect(payment.confirmedAt!.getTime()).toBeLessThanOrEqual(afterCreate);
    const confirmedAt = payment.confirmedAt!;

    await replacePaymentAllocations(financeUser, payment.id, [
      { invoiceId: invoiceA.id, amount: "400" },
      { invoiceId: invoiceB.id, amount: "600" },
    ]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).confirmedAt?.toISOString()).toBe(confirmedAt.toISOString());
  });

  it("对账匹配设置或保留首次确认时点，取消匹配按原状态清空或保留", async () => {
    const { contract } = await makeContract();
    const invoice = await makeInvoice(contract);
    const planned = await makePayment(contract, { invoiceId: invoice.id, amount: "1000" });
    const plannedTx = await makeBankTransaction("1000");
    await manualMatch(financeUser, plannedTx.id, planned.id);
    const matchedPlanned = await prisma.payment.findUniqueOrThrow({ where: { id: planned.id } });
    expect(matchedPlanned.status).toBe("RECONCILED");
    expect(matchedPlanned.confirmedAt).not.toBeNull();
    await unmatchTransaction(financeUser, plannedTx.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planned.id } })).confirmedAt).toBeNull();

    const confirmed = await makePayment(contract, { invoiceId: invoice.id, amount: "1000", status: "CONFIRMED" });
    const originalConfirmedAt = new Date("2026-03-01T08:00:00.000Z");
    await prisma.$executeRaw`UPDATE "Payment" SET "confirmedAt" = ${originalConfirmedAt} WHERE id = ${confirmed.id}`;
    const confirmedTx = await makeBankTransaction("1000");
    await manualMatch(financeUser, confirmedTx.id, confirmed.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: confirmed.id } })).confirmedAt?.toISOString()).toBe(originalConfirmedAt.toISOString());
    await unmatchTransaction(financeUser, confirmedTx.id);
    const restored = await prisma.payment.findUniqueOrThrow({ where: { id: confirmed.id } });
    expect(restored.status).toBe("CONFIRMED");
    expect(restored.confirmedAt?.toISOString()).toBe(originalConfirmedAt.toISOString());
  });

  it("历史 cutoff 不受 receivedAt 回溯污染，旧行 confirmedAt 为空时仍回退 receivedAt", async () => {
    const { contract } = await makeContract();
    const invoice = await makeInvoice(contract);
    const payment = await makePayment(contract, { invoiceId: invoice.id, amount: "1000" });
    await paymentAction(financeUser, payment.id, { action: "confirm" });
    const confirmedAt = (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).confirmedAt!;
    expect(confirmedAt).toBeInstanceOf(Date);
    const earlier = new Date(confirmedAt.getTime() - 60_000);
    const later = new Date(confirmedAt.getTime() + 60_000);
    await prisma.payment.update({ where: { id: payment.id }, data: { receivedAt: earlier } });

    expect((await getEffectivePaidByInvoiceIds(prisma, [invoice.id], { confirmedOrReceivedLte: earlier })).get(invoice.id)).toBeUndefined();
    expect((await getEffectivePaidByInvoiceIds(prisma, [invoice.id], { confirmedOrReceivedLte: later })).get(invoice.id)?.toFixed(2)).toBe("1000.00");

    await prisma.$executeRaw`UPDATE "Payment" SET "confirmedAt" = NULL WHERE id = ${payment.id}`;
    expect((await getEffectivePaidByInvoiceIds(prisma, [invoice.id], { confirmedOrReceivedLte: earlier })).get(invoice.id)?.toFixed(2)).toBe("1000.00");
  });
});
