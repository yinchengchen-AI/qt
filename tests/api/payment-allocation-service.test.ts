import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { computeEffectivePaidMap, getEffectivePaidByInvoiceIds, getEffectivePaidForInvoice } from "@/server/services/payment/allocation";
import { getInvoice, listInvoices, updateInvoice } from "@/server/services/invoice/crud";
import { getInvoiceAging, getReceivablePositionDetail } from "@/server/services/statistics";
import { createPayment, getPayment, paymentAction, refundPaymentInTx } from "@/server/services/payment";
import { manualMatch, unmatchTransaction } from "@/server/services/reconciliation";
assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const TAG = `T7S${Date.now().toString(36).toUpperCase()}`;
let financeUser: SessionUser;
let salesUser: SessionUser;
let seq = 0;
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];
const btIds: string[] = [];
async function loadUser(code: "FINANCE" | "ADMIN" | "SALES"): Promise<SessionUser> {
  const u = await prisma.user.findFirstOrThrow({
    where: { role: { code }, deletedAt: null, status: "ACTIVE" },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  return { ...u, email: u.email ?? `${u.employeeNo}@example.test`, roleCode: code, permissions: [] };
}
async function mkContract(amount = "200000", ownerId = financeUser.id) {
  const n = ++seq;
  const cust = await prisma.customer.create({
    data: { code: `${TAG}-C${n}`, name: `${TAG}-客户${n}`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718885500", ownerUserId: ownerId, createdById: financeUser.id, updatedById: financeUser.id },
  });
  customerIds.push(cust.id);
  const ct = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT${n}`, customerId: cust.id, customerName: cust.name, title: `${TAG}-合同${n}`, serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"), startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2027-06-01T00:00:00Z"),
      totalAmount: amount, taxRate: "0.06", taxAmount: new Prisma.Decimal(amount).mul("0.06").div("1.06").toDecimalPlaces(2),
      amountExcludingTax: new Prisma.Decimal(amount).div("1.06").toDecimalPlaces(2), paymentMethod: "LUMP_SUM", status: "ACTIVE",
      ownerUserId: ownerId, signerId: ownerId, attachments: [], createdById: financeUser.id, updatedById: financeUser.id,
    },
  });
  contractIds.push(ct.id);
  return { ct, cust };
}
async function mkInvoice(ct: { id: string; customerId: string; customerName: string }, opts: { amount: string; status?: string }) {
  const n = ++seq;
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV${n}`, contractId: ct.id, customerId: ct.customerId, customerName: ct.customerName, invoiceType: "VAT_GENERAL",
      amount: opts.amount, taxRate: "0.06", taxAmount: new Prisma.Decimal(opts.amount).mul("0.06").div("1.06").toDecimalPlaces(2).toFixed(2),
      amountExcludingTax: new Prisma.Decimal(opts.amount).div("1.06").toDecimalPlaces(2).toFixed(2), applyDate: new Date("2026-01-10T00:00:00Z"),
      actualIssueDate: new Date("2026-01-10T00:00:00Z"), dueDate: new Date(Date.UTC(2026, 1, 10)),
      titleType: "COMPANY", titleName: ct.customerName, status: opts.status ?? "ISSUED", applicantUserId: financeUser.id, financeUserId: financeUser.id,
      attachments: [], createdById: financeUser.id, updatedById: financeUser.id,
    },
  });
  invoiceIds.push(inv.id);
  return inv;
}
async function mkPayment(ct: { id: string; customerId: string }, opts: { amount: string; status?: string; invoiceId?: string | null; origin?: string; paymentNoSuffix?: string }) {
  const n = ++seq;
  const p = await prisma.payment.create({
    data: {
      paymentNo: `${TAG}-P${n}${opts.paymentNoSuffix ?? ""}`, origin: opts.origin ?? "MANUAL", customerId: ct.customerId, contractId: ct.id,
      invoiceId: opts.invoiceId === undefined ? null : opts.invoiceId, amount: opts.amount, receivedAt: new Date("2026-02-01T08:00:00Z"),
      method: "BANK_TRANSFER", bankRefNo: opts.status === "PLANNED" ? null : `${TAG}-REF${n}`, status: opts.status ?? "CONFIRMED",
      recorderUserId: financeUser.id, reconcileUserId: opts.status === "RECONCILED" ? financeUser.id : null,
      reconciledAt: opts.status === "RECONCILED" ? new Date("2026-02-02T08:00:00Z") : null,
      createdById: financeUser.id, updatedById: financeUser.id,
    },
  });
  paymentIds.push(p.id);
  return p;
}
async function directAlloc(paymentId: string, invoiceId: string, amount: string) {
  return prisma.paymentAllocation.create({ data: { paymentId, invoiceId, amount } });
}
async function svc() {
  return import("@/server/services/payment/allocation-service");
}
beforeAll(async () => {
  [financeUser, salesUser] = await Promise.all([loadUser("FINANCE"), loadUser("SALES")]);
});
afterAll(async () => {
  const errors: unknown[] = [];
  const none = ["__none__"];
  let cs = [...customerIds];
  let cts = [...contractIds];
  let invs = [...invoiceIds];
  let pays = [...paymentIds];
  let bts = [...btIds];
  let discIds: string[] = [];
  try {
    const extraCs = await prisma.customer.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } });
    cs = [...new Set([...cs, ...extraCs.map((x) => x.id)])];
    const extraCts = await prisma.contract.findMany({ where: { OR: [{ id: { in: cts } }, { customerId: { in: cs.length ? cs : none } }] }, select: { id: true } });
    cts = [...new Set([...cts, ...extraCts.map((x) => x.id)])];
    invs = [...new Set([...invs, ...(await prisma.invoice.findMany({ where: { contractId: { in: cts.length ? cts : none } }, select: { id: true } })).map((x) => x.id)])];
    pays = [...new Set([...pays, ...(await prisma.payment.findMany({ where: { OR: [{ contractId: { in: cts.length ? cts : none } }, { customerId: { in: cs.length ? cs : none } }] }, select: { id: true } })).map((x) => x.id)])];
    bts = [...new Set([...bts, ...(await prisma.bankTransaction.findMany({ where: { OR: [{ paymentId: { in: pays.length ? pays : none } }, { importBatchId: { startsWith: TAG } }] }, select: { id: true } })).map((x) => x.id)])];
    discIds = (await prisma.reconciliationDiscrepancy.findMany({
      where: { OR: [{ paymentId: { in: pays.length ? pays : none } }, { bankTransactionId: { in: bts.length ? bts : none } }] },
      select: { id: true },
    })).map((d) => d.id);
  } catch (e) { errors.push(e); }
  const logEntityIds = [...cs, ...cts, ...invs, ...pays, ...bts, ...discIds];
  try {
    await runCleanupSteps([
      { name: "pa", run: () => prisma.paymentAllocation.deleteMany({ where: { OR: [{ paymentId: { in: pays.length ? pays : none } }, { invoiceId: { in: invs.length ? invs : none } }] } }) },
      { name: "disc", run: () => prisma.reconciliationDiscrepancy.deleteMany({ where: { id: { in: discIds.length ? discIds : none } } }) },
      { name: "bt", run: () => prisma.bankTransaction.deleteMany({ where: { id: { in: bts.length ? bts : none } } }) },
      { name: "messages", run: async () => {
        for (let i = 0; i < logEntityIds.length; i += 40) {
          const chunk = logEntityIds.slice(i, i + 40);
          await prisma.$executeRaw`DELETE FROM "Message" WHERE "entityKey" IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(${chunk}::text[]) AS u(id) WHERE "entityKey" LIKE '%' || u.id || '%' OR "link"::text LIKE '%' || u.id || '%')`;
        }
      } },
      { name: "logs", run: () => prisma.operationLog.deleteMany({ where: { entityId: { in: logEntityIds.length ? logEntityIds : none } } }) },
      { name: "invoice logs", run: () => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invs.length ? invs : none } } }) },
      { name: "payments", run: () => prisma.payment.deleteMany({ where: { id: { in: pays.length ? pays : none } } }) },
      { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invs.length ? invs : none } } }) },
      { name: "contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: cts.length ? cts : none } } }) },
      { name: "customers", run: () => prisma.customer.deleteMany({ where: { id: { in: cs.length ? cs : none } } }) },
      { name: "verify customers 0", run: async () => {
        const left = await prisma.customer.count({ where: { code: { startsWith: TAG } } });
        if (left !== 0) throw new Error(`allocation tests leftover customers=${left}`);
      } },
    ]);
  } catch (e) { errors.push(e); }
  try { await prisma.$disconnect(); } catch (e) { errors.push(e); }
  if (errors.length) throw new AggregateError(errors, "T7S 测试清理存在失败步骤");
});
describe("多票分摊 service：权限、校验、写库规则与统一已收", () => {
  it("权限与非法参数/跨合同/状态门：SALES 403、PLANNED 422、跨合同 422、非 ISSUED 422、重复/非正/超合 422 且失败零写入", async () => {
    const { replacePaymentAllocations } = await svc();
    const { ct } = await mkContract();
    const invA = await mkInvoice(ct, { amount: "10000" });
    const invBSame = await mkInvoice(ct, { amount: "10000" });
    const invDraft = await mkInvoice(ct, { amount: "1000", status: "DRAFT" });
    const other = await mkContract();
    const invOther = await mkInvoice(other.ct, { amount: "10000" });
    const pOk = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: invA.id });
    const pPlan = await mkPayment(ct, { amount: "1000", status: "PLANNED", invoiceId: invA.id });
    await expect(replacePaymentAllocations(salesUser, pOk.id, [{ invoiceId: invA.id, amount: "100" }])).rejects.toMatchObject({ status: 403 });
    await expect(replacePaymentAllocations(financeUser, "no-such-payment-t7", [{ invoiceId: invA.id, amount: "100" }])).rejects.toMatchObject({ status: 404 });
    await expect(replacePaymentAllocations(financeUser, pPlan.id, [{ invoiceId: invA.id, amount: "100" }])).rejects.toMatchObject({ status: 422 });
    await expect(replacePaymentAllocations(financeUser, pOk.id, [{ invoiceId: invOther.id, amount: "100" }])).rejects.toMatchObject({ status: 422 });
    await expect(replacePaymentAllocations(financeUser, pOk.id, [{ invoiceId: invDraft.id, amount: "100" }])).rejects.toMatchObject({ status: 422 });
    await expect(replacePaymentAllocations(financeUser, pOk.id, [{ invoiceId: invA.id, amount: "100" }, { invoiceId: invA.id, amount: "200" }])).rejects.toMatchObject({ status: 422 });
    for (const bad of ["0", "0.00", "-1", "1.005", "abc", Number.NaN]) {
      await expect(replacePaymentAllocations(financeUser, pOk.id, [{ invoiceId: invA.id, amount: bad }])).rejects.toMatchObject({ status: 422 });
    }
    await expect(replacePaymentAllocations(financeUser, pOk.id, [{ invoiceId: invA.id, amount: "600" }, { invoiceId: invBSame.id, amount: "401" }])).rejects.toMatchObject({ status: 422 });
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: pOk.id } });
    expect(after.invoiceId).toBe(invA.id);
    expect(after.status).toBe("CONFIRMED");
    expect(await prisma.paymentAllocation.count({ where: { paymentId: pOk.id } })).toBe(0);
  });
  it("单行部分 500、多行 300/400、空数组清空三态写库精确且不双算，未分配部分只进合同实收，getPayment 返回分摊明细", async () => {
    const { replacePaymentAllocations } = await svc();
    const { ct } = await mkContract();
    const invA = await mkInvoice(ct, { amount: "5000" });
    const invB = await mkInvoice(ct, { amount: "5000" });
    const p = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: invA.id });
    expect((await getInvoice(financeUser, invA.id)).confirmedPaidAmount).toBe(1000);
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: "500" }]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).invoiceId).toBe(invA.id);
    const invADetail = await getInvoice(financeUser, invA.id);
    expect(invADetail.confirmedPaidAmount).toBe(500);
    expect(invADetail.unpaidAmount).toBe(4500);
    expect(invADetail.remainingPayableAmount).toBe(4500);
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("500.00");
    const contractCash = await prisma.payment.aggregate({ where: { contractId: ct.id, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null }, _sum: { amount: true } });
    expect(contractCash._sum.amount?.toFixed(2)).toBe("1000.00");
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: 300 }, { invoiceId: invB.id, amount: "400.00" }]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).invoiceId).toBeNull();
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("300.00");
    expect((await getEffectivePaidForInvoice(prisma, invB.id)).toFixed(2)).toBe("400.00");
    const detail = await getPayment(financeUser, p.id);
    expect(detail.invoiceId).toBeNull();
    expect(detail.allocations).toHaveLength(2);
    expect(await prisma.operationLog.count({ where: { entityId: p.id, action: "PAYMENT_ALLOCATIONS_UPDATE" } })).toBe(2);
    await replacePaymentAllocations(financeUser, p.id, []);
    expect(await prisma.paymentAllocation.count({ where: { paymentId: p.id } })).toBe(0);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).invoiceId).toBeNull();
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("0.00");
    expect((await getEffectivePaidForInvoice(prisma, invB.id)).toFixed(2)).toBe("0.00");
  });
  it("嵌套 allocations 过滤陷阱不发生；getInvoice/listInvoices/账龄/position 全部走有效分摊口径并关联本票分摊回款", async () => {
    const { ct } = await mkContract();
    const invA = await mkInvoice(ct, { amount: "5000" });
    const invB = await mkInvoice(ct, { amount: "5000" });
    const pTrap = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: invA.id });
    await directAlloc(pTrap.id, invB.id, "600");
    expect((await getEffectivePaidByInvoiceIds(prisma, [invA.id])).get(invA.id) ?? new Prisma.Decimal(0)).toEqual(new Prisma.Decimal(0));
    await mkPayment(ct, { amount: "200", status: "CONFIRMED", invoiceId: invA.id });
    const pMulti = await mkPayment(ct, { amount: "1000", status: "RECONCILED", invoiceId: null });
    await directAlloc(pMulti.id, invA.id, "100");
    await directAlloc(pMulti.id, invB.id, "50");
    expect((await getInvoice(financeUser, invA.id)).confirmedPaidAmount).toBe(300);
    expect((await getInvoice(financeUser, invB.id)).confirmedPaidAmount).toBe(650);
    const list = await listInvoices(financeUser, { page: 1, pageSize: 20, contractId: ct.id });
    expect(list.list.find((r) => r.id === invA.id)!.remainingPayableAmount).toBe(4700);
    const aging = await getInvoiceAging(financeUser, { basis: "due", customerId: invA.customerId, pageSize: 50 });
    expect(aging.rows.find((r) => r.invoiceId === invA.id)?.remaining).toBe(4700);
    const posDetail = await getReceivablePositionDetail(financeUser, new Date());
    expect(posDetail.entries.find((r) => r.invoiceId === invA.id)?.remaining).toBe(4700);
    const detailA = await getInvoice(financeUser, invA.id);
    const relPayments = detailA.payments as Array<{ id: string; allocatedAmount?: number; paymentAmount?: number }>;
    expect(relPayments.find((r) => r.id === pMulti.id)?.allocatedAmount).toBe(100);
    expect(relPayments.find((r) => r.id === pMulti.id)?.paymentAmount).toBe(1000);
    expect(relPayments.some((r) => r.id === pTrap.id)).toBe(false);
  });
  it("新回款预检与 PLANNED 确认 R-11 采用有效已收（多票分摊支付 invoiceId=null 也不漏算）", async () => {
    const { ct } = await mkContract("100000");
    const invC = await mkInvoice(ct, { amount: "1000" });
    const invD = await mkInvoice(ct, { amount: "5000" });
    const multiPaid = await mkPayment(ct, { amount: "800", status: "CONFIRMED", invoiceId: null });
    await directAlloc(multiPaid.id, invC.id, "600");
    await directAlloc(multiPaid.id, invD.id, "200");
    const nowIso = new Date(Date.now() - 60_000).toISOString();
    await expect(createPayment(financeUser, { contractId: ct.id, invoiceId: invC.id, amount: 450, receivedAt: nowIso, method: "BANK_TRANSFER", bankRefNo: `${TAG}-CPX` })).rejects.toMatchObject({ status: 422, errorCode: "PAYMENT_OVER_INVOICE" });
    const pConfirm = await mkPayment(ct, { amount: "500", status: "PLANNED", invoiceId: invC.id });
    await expect(paymentAction(financeUser, pConfirm.id, { action: "confirm", bankRefNo: `${TAG}-CFM${Date.now()}` })).rejects.toMatchObject({ status: 422, errorCode: "PAYMENT_OVER_INVOICE" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: pConfirm.id } })).status).toBe("PLANNED");
  });
  it("replace 逐票 R-11 原子回滚：任一受影响票超额时全部不写，合法调整逐票通过", async () => {
    const { replacePaymentAllocations } = await svc();
    const { ct } = await mkContract();
    const invA = await mkInvoice(ct, { amount: "1000" });
    const invB = await mkInvoice(ct, { amount: "800" });
    await mkPayment(ct, { amount: "600", status: "CONFIRMED", invoiceId: invA.id });
    await mkPayment(ct, { amount: "350", status: "CONFIRMED", invoiceId: invB.id });
    const p = await mkPayment(ct, { amount: "700", status: "CONFIRMED", invoiceId: null });
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: "400" }]);
    await expect(replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: "200" }, { invoiceId: invB.id, amount: "460" }])).rejects.toMatchObject({ status: 422, errorCode: "PAYMENT_OVER_INVOICE" });
    const rows = await prisma.paymentAllocation.findMany({ where: { paymentId: p.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amount.toFixed(2)).toBe("400.00");
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invB.id, amount: "450" }]);
    expect((await getEffectivePaidForInvoice(prisma, invB.id)).toFixed(2)).toBe("800.00");
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("600.00");
  });
  it("调小票面 R-11 复检使用有效分摊已收+手工 PLANNED：单行部分分摊不按整笔误拦，多行分摊不漏算", async () => {
    const { ct } = await mkContract("500000");
    const invPartial = await mkInvoice(ct, { amount: "1000", status: "DRAFT" });
    const invMulti = await mkInvoice(ct, { amount: "1000", status: "DRAFT" });
    const invOther = await mkInvoice(ct, { amount: "5000" });
    const pPart = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: invPartial.id });
    await directAlloc(pPart.id, invPartial.id, "300");
    await updateInvoice(financeUser, invPartial.id, { amount: 500 });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invPartial.id } })).amount.toFixed(2)).toBe("500.00");
    const pMulti = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: null });
    await directAlloc(pMulti.id, invMulti.id, "400");
    await directAlloc(pMulti.id, invOther.id, "600");
    await mkPayment(ct, { amount: "100", status: "PLANNED", invoiceId: invMulti.id });
    await expect(updateInvoice(financeUser, invMulti.id, { amount: 450 })).rejects.toMatchObject({ status: 422, errorCode: "PAYMENT_OVER_INVOICE" });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invMulti.id } })).amount.toFixed(2)).toBe("1000.00");
  });
});
describe("生命周期（refund/return/cancel/refundPaymentInTx）与对账联动", () => {
  it("退款/退回/取消/refundPaymentInTx 清分摊保留 invoiceId，多票 invoiceId=null 计划同步全部受影响票，重确认按原 invoiceId 全额回退", async () => {
    const { replacePaymentAllocations } = await svc();
    const { ct } = await mkContract("500000");
    const invA = await mkInvoice(ct, { amount: "5000" });
    const invB = await mkInvoice(ct, { amount: "5000" });
    const p = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: null });
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: "400" }, { invoiceId: invB.id, amount: "600" }]);
    const planA = await mkPayment(ct, { amount: "5000", status: "PLANNED", invoiceId: invA.id, origin: "SYSTEM_INVOICE_PLAN", paymentNoSuffix: "-PLANNED" });
    const planB = await mkPayment(ct, { amount: "5000", status: "PLANNED", invoiceId: invB.id, origin: "SYSTEM_INVOICE_PLAN", paymentNoSuffix: "-PLANNED" });
    await replacePaymentAllocations(financeUser, p.id, [{ invoiceId: invA.id, amount: "400" }, { invoiceId: invB.id, amount: "600" }]);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planA.id } })).amount.toFixed(2)).toBe("4600.00");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planB.id } })).amount.toFixed(2)).toBe("4400.00");
    await paymentAction(financeUser, p.id, { action: "refund", reason: "真实退回客户" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("REFUNDED");
    expect(await prisma.paymentAllocation.count({ where: { paymentId: p.id } })).toBe(0);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planA.id } })).amount.toFixed(2)).toBe("5000.00");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: planB.id } })).amount.toFixed(2)).toBe("5000.00");
    const pSingle = await mkPayment(ct, { amount: "1000", status: "CONFIRMED", invoiceId: invA.id });
    await replacePaymentAllocations(financeUser, pSingle.id, [{ invoiceId: invA.id, amount: "300" }]);
    await paymentAction(financeUser, pSingle.id, { action: "return", reason: "流水号录错退回" });
    const afterReturn = await prisma.payment.findUniqueOrThrow({ where: { id: pSingle.id } });
    expect(afterReturn.status).toBe("PLANNED");
    expect(afterReturn.invoiceId).toBe(invA.id);
    expect(await prisma.paymentAllocation.count({ where: { paymentId: pSingle.id } })).toBe(0);
    await paymentAction(financeUser, pSingle.id, { action: "confirm", bankRefNo: `${TAG}-RECF${Date.now()}` });
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("1000.00");
    const pCancel = await mkPayment(ct, { amount: "200", status: "PLANNED", invoiceId: invB.id });
    await directAlloc(pCancel.id, invB.id, "100");
    await paymentAction(financeUser, pCancel.id, { action: "cancel" });
    expect(await prisma.paymentAllocation.count({ where: { paymentId: pCancel.id } })).toBe(0);
    const pInTx = await mkPayment(ct, { amount: "300", status: "CONFIRMED", invoiceId: invB.id });
    await directAlloc(pInTx.id, invB.id, "150");
    await prisma.$transaction(async (tx) => {
      await refundPaymentInTx(tx, { id: pInTx.id, status: "CONFIRMED", amount: new Prisma.Decimal("300"), remark: null }, financeUser.id, "子事务退款");
    });
    expect(await prisma.paymentAllocation.count({ where: { paymentId: pInTx.id } })).toBe(0);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: pInTx.id } })).invoiceId).toBe(invB.id);
  });
  it("对账匹配 R-11 按有效已收防超收且不改 invoiceId；unmatch 回 PLANNED 清分摊并同步、回 CONFIRMED 保留分摊", async () => {
    const { ct } = await mkContract("200000");
    const invA = await mkInvoice(ct, { amount: "1000" });
    const invB = await mkInvoice(ct, { amount: "2000" });
    const invC = await mkInvoice(ct, { amount: "1000" });
    const paidOnA = await mkPayment(ct, { amount: "600", status: "CONFIRMED", invoiceId: null });
    await directAlloc(paidOnA.id, invA.id, "600");
    const plannedA = await mkPayment(ct, { amount: "500", status: "PLANNED", invoiceId: invA.id });
    const btBlock = await mkBt("500", `${TAG}-BT-BLOCK`);
    await expect(manualMatch(financeUser, btBlock.id, plannedA.id)).rejects.toMatchObject({ status: 422, errorCode: "PAYMENT_OVER_INVOICE" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: plannedA.id } })).status).toBe("PLANNED");
    expect((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: btBlock.id } })).matchStatus).toBe("UNMATCHED");
    const pFromPlanned = await mkPayment(ct, { amount: "500", status: "PLANNED", invoiceId: invB.id });
    const bt1 = await mkBt("500", `${TAG}-BT-U1`);
    await manualMatch(financeUser, bt1.id, pFromPlanned.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: pFromPlanned.id } })).status).toBe("RECONCILED");
    await directAlloc(pFromPlanned.id, invB.id, "200");
    await directAlloc(pFromPlanned.id, invC.id, "300");
    await unmatchTransaction(financeUser, bt1.id);
    const restoredPlanned = await prisma.payment.findUniqueOrThrow({ where: { id: pFromPlanned.id } });
    expect(restoredPlanned.status).toBe("PLANNED");
    expect(restoredPlanned.invoiceId).toBe(invB.id);
    expect(await prisma.paymentAllocation.count({ where: { paymentId: pFromPlanned.id } })).toBe(0);
    const pFromConfirmed = await mkPayment(ct, { amount: "500", status: "CONFIRMED", invoiceId: invB.id });
    const bt2 = await mkBt("500", `${TAG}-BT-U2`);
    await manualMatch(financeUser, bt2.id, pFromConfirmed.id);
    await directAlloc(pFromConfirmed.id, invB.id, "300");
    await unmatchTransaction(financeUser, bt2.id);
    const restoredConfirmed = await prisma.payment.findUniqueOrThrow({ where: { id: pFromConfirmed.id } });
    expect(restoredConfirmed.status).toBe("CONFIRMED");
    expect(restoredConfirmed.invoiceId).toBe(invB.id);
    const keptRows = await prisma.paymentAllocation.findMany({ where: { paymentId: pFromConfirmed.id } });
    expect(keptRows).toHaveLength(1);
    expect(keptRows[0]!.amount.toFixed(2)).toBe("300.00");
  });
});
describe("并发分摊不变量", () => {
  it("两笔回款并发争同一发票额度不超收（恰一笔 422），同一笔并发改分摊最终不重复且精确一次计入", async () => {
    const { replacePaymentAllocations } = await svc();
    const { ct } = await mkContract("200000");
    const invA = await mkInvoice(ct, { amount: "1000" });
    const p1 = await mkPayment(ct, { amount: "800", status: "CONFIRMED", invoiceId: null });
    const p2 = await mkPayment(ct, { amount: "800", status: "CONFIRMED", invoiceId: null });
    const settled = await Promise.allSettled([
      replacePaymentAllocations(financeUser, p1.id, [{ invoiceId: invA.id, amount: "600" }]),
      replacePaymentAllocations(financeUser, p2.id, [{ invoiceId: invA.id, amount: "600" }]),
    ]);
    expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(settled.filter((r) => r.status === "rejected" && (r.reason as { status?: number })?.status === 422)).toHaveLength(1);
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe("600.00");
    await Promise.all([
      replacePaymentAllocations(financeUser, p1.id, [{ invoiceId: invA.id, amount: "200" }]),
      replacePaymentAllocations(financeUser, p1.id, [{ invoiceId: invA.id, amount: "250" }]),
    ]);
    const finalRows = await prisma.paymentAllocation.findMany({ where: { paymentId: p1.id } });
    expect(finalRows).toHaveLength(1);
    expect(["200.00", "250.00"]).toContain(finalRows[0]!.amount.toFixed(2));
    const loaded = await prisma.payment.findMany({
      where: { id: { in: [p1.id, p2.id] } },
      select: { invoiceId: true, amount: true, allocations: { select: { invoiceId: true, amount: true } } },
    });
    const expected = computeEffectivePaidMap(loaded, [invA.id]).get(invA.id) ?? new Prisma.Decimal(0);
    expect((await getEffectivePaidForInvoice(prisma, invA.id)).toFixed(2)).toBe(expected.toFixed(2));
  }, 30000);
});
async function mkBt(amount: string, ref: string) {
  const bt = await prisma.bankTransaction.create({
    data: { bankRefNo: ref, transactionDate: new Date("2026-03-05T00:00:00Z"), amount, direction: "IN", importBatchId: `${TAG}-BATCH`, importedById: financeUser.id, matchStatus: "UNMATCHED" },
  });
  btIds.push(bt.id);
  return bt;
}
