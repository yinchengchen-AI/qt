import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import {
  autoMatchTransaction,
  autoMatchBatch,
  confirmMatch,
  manualMatch,
  unmatchTransaction,
  ignoreTransaction,
  getReconciliationSummary,
  listBankTransactions,
  getBankTransaction,
  resolveDiscrepancy,
} from "@/server/services/reconciliation";
import { paymentAction, refundPaymentInTx } from "@/server/services/payment";

const TAG = `T5M${Date.now().toString(36).toUpperCase()}`;
let adminUser: SessionUser | null = null;
let financeUser: SessionUser | null = null;
let ready = false;
let seq = 0;
const nextSuffix = (p: string) => `${p}-${++seq}`;
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];
const txIds: string[] = [];
const discrepancyIds: string[] = [];

beforeAll(async () => {
  const [a, f] = await Promise.all([
    prisma.user.findFirst({ where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } }),
    prisma.user.findFirst({ where: { role: { code: "FINANCE" }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } }),
  ]);
  if (!a || !f) return;
  adminUser = { ...a, email: a.email ?? "admin@test.local", roleCode: "ADMIN", permissions: [] };
  financeUser = { ...f, email: f.email ?? "fin@test.local", roleCode: "FINANCE", permissions: [] };
  ready = true;
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!ready || !adminUser || !financeUser) throw new Error("测试基础用户未就绪（应在隔离测试库 seed）");
  await fn();
};
const fin = () => financeUser!;
const admin = () => adminUser!;

afterAll(async () => {
  if (!ready) return;
  const errs: unknown[] = [];
  const step = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { errs.push(e); } };
  await step(async () => {
    const txs = await prisma.bankTransaction.findMany({ where: { OR: [{ id: { in: txIds } }, { bankRefNo: { contains: TAG } }] }, select: { id: true } });
    for (const t of txs) if (!txIds.includes(t.id)) txIds.push(t.id);
  });
  await step(async () => {
    const discs = await prisma.reconciliationDiscrepancy.findMany({
      where: { OR: [{ description: { contains: TAG } }, ...(discrepancyIds.length ? [{ id: { in: discrepancyIds } }] : [])] },
      select: { id: true },
    });
    for (const d of discs) if (!discrepancyIds.includes(d.id)) discrepancyIds.push(d.id);
  });
  const allEntityIds = [...paymentIds, ...invoiceIds, ...contractIds, ...customerIds, ...txIds, ...discrepancyIds];
  const safeIds = allEntityIds.length ? allEntityIds : ["__none__"];
  await step(() => prisma.reconciliationDiscrepancy.deleteMany({ where: { OR: [{ bankTransactionId: { in: txIds.length ? txIds : ["__none__"] } }, { paymentId: { in: paymentIds.length ? paymentIds : ["__none__"] } }, { description: { contains: TAG } }] } }));
  await step(() => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }));
  await step(async () => {
    const chunks = [];
    for (let i = 0; i < safeIds.length; i += 50) chunks.push(safeIds.slice(i, i + 50));
    for (const ch of chunks) {
      const clauses = ch.map((_, i) => `"entityKey" LIKE $${i + 1}`).join(" OR ");
      await prisma.$executeRawUnsafe(`DELETE FROM "Message" WHERE "entityKey" IS NOT NULL AND (${clauses})`, ...ch.map((id) => `%${id}%`));
    }
    await prisma.message.deleteMany({ where: { OR: [{ title: { contains: TAG } }, { content: { contains: TAG } }] } });
  });
  await step(() => prisma.operationLog.deleteMany({ where: { entityId: { in: safeIds } } }));
  await step(() => prisma.bankTransaction.deleteMany({ where: { id: { in: txIds.length ? txIds : ["__none__"] } } }));
  await step(() => prisma.payment.deleteMany({ where: { OR: [{ id: { in: paymentIds.length ? paymentIds : ["__none__"] } }, { contractId: { in: contractIds.length ? contractIds : ["__none__"] } }] } }));
  await step(() => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }));
  await step(() => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : ["__none__"] } } }));
  await step(() => prisma.customer.deleteMany({ where: { id: { in: customerIds.length ? customerIds : ["__none__"] } } }));
  await prisma.$disconnect().catch(() => {});
  if (errs.length) throw new AggregateError(errs, `reconciliation-matching-hardening 清理失败 ${errs.length} 步`);
});

async function mkCustomer(): Promise<{ id: string; name: string }> {
  const name = `${TAG}-客户`;
  const c = await prisma.customer.create({
    data: { code: `${TAG}-C${++seq}`, name, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718889999", ownerUserId: admin().id, createdById: admin().id, updatedById: admin().id },
  });
  customerIds.push(c.id);
  return { id: c.id, name: c.name };
}
async function mkContract(custId: string, custName: string, totalAmount: string, status = "ACTIVE") {
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT-${nextSuffix("K")}`, customerId: custId, customerName: custName, title: `${TAG}-合同`,
      serviceType: "OTHER", signDate: new Date("2026-08-01T00:00:00Z"), startDate: new Date("2026-08-01T00:00:00Z"), endDate: new Date("2027-08-01T00:00:00Z"),
      totalAmount, taxRate: "0.06", taxAmount: "0", amountExcludingTax: totalAmount, paymentMethod: "LUMP_SUM", status,
      ownerUserId: admin().id, signerId: admin().id, attachments: [], createdById: admin().id, updatedById: admin().id,
    },
  });
  contractIds.push(c.id);
  return c;
}
async function mkInvoice(contractId: string, custId: string, amount: string) {
  const amt = new Prisma.Decimal(amount);
  const tax = amt.mul(0.06).div(1.06).toDecimalPlaces(2);
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-I${++seq}`, contractId, customerId: custId, customerName: `${TAG}-客户`, invoiceType: "VAT_GENERAL",
      amount: amt, taxRate: "0.06", taxAmount: tax, amountExcludingTax: amt.minus(tax), applyDate: new Date(), actualIssueDate: new Date(),
      titleType: "COMPANY", titleName: `${TAG}-客户`, status: "ISSUED", applicantUserId: admin().id, financeUserId: fin().id,
      attachments: [], createdById: admin().id, updatedById: admin().id,
    },
  });
  invoiceIds.push(inv.id);
  return inv;
}
async function mkPayment(contractId: string, custId: string, invoiceId: string | null, amount: string, opts?: { status?: string; origin?: string; receivedAt?: Date; bankRefNo?: string }) {
  const p = await prisma.payment.create({
    data: {
      paymentNo: `${TAG}-P${++seq}`, customerId: custId, contractId, invoiceId, amount: new Prisma.Decimal(amount),
      receivedAt: opts?.receivedAt ?? new Date(), method: "BANK_TRANSFER", status: opts?.status ?? "PLANNED",
      origin: opts?.origin ?? "MANUAL", bankRefNo: opts?.bankRefNo ?? null, recorderUserId: admin().id,
      createdById: admin().id, updatedById: admin().id,
    },
  });
  paymentIds.push(p.id);
  return p;
}
async function mkTx(refSuffix: string, amount: number | string, opts?: { date?: Date; direction?: string; matchStatus?: string; paymentId?: string | null; matchScore?: number | null; paymentPrevStatus?: string | null; keywordInSummary?: string }) {
  const t = await prisma.bankTransaction.create({
    data: {
      bankRefNo: `${TAG}-${refSuffix}`, transactionDate: opts?.date ?? new Date(), amount: new Prisma.Decimal(String(amount)),
      currency: "CNY", direction: opts?.direction ?? "IN", accountNo: "",
      matchStatus: opts?.matchStatus ?? "UNMATCHED", paymentId: opts?.paymentId ?? null,
      matchScore: opts?.matchScore == null ? null : new Prisma.Decimal(opts.matchScore),
      paymentPrevStatus: opts?.paymentPrevStatus ?? null,
      summary: opts?.keywordInSummary ?? null,
      importBatchId: `${TAG}-BATCH`, importedById: fin().id,
    },
  });
  txIds.push(t.id);
  return t;
}

describe("候选、评分与批量自动匹配边界", () => {
  it("候选排除已有活跃匹配占用的回款；系统 PLANNED 不受 ±7 天 receivedAt 窗口限制而普通手工计划受限", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "500000");
    const inv = await mkInvoice(ct.id, cust.id, "20000");
    const now = new Date();
    const pOccupied = await mkPayment(ct.id, cust.id, inv.id, "10000", { receivedAt: now });
    const pFree = await mkPayment(ct.id, cust.id, inv.id, "10000", { receivedAt: now });
    const old = new Date(now.getTime() - 30 * 86400_000);
    const pSysOld = await mkPayment(ct.id, cust.id, inv.id, "10000", { origin: "SYSTEM_INVOICE_PLAN", receivedAt: old });
    const pManualOld = await mkPayment(ct.id, cust.id, inv.id, "10000", { origin: "MANUAL", receivedAt: old });
    await mkTx("OCCUPY-OWNER", 10000, { date: now, matchStatus: "AUTO_MATCHED", paymentId: pOccupied.id, matchScore: 90 });
    const targetTx = await mkTx("CAND-TARGET", 10000, { date: now });
    const detail = await getBankTransaction(fin(), targetTx.id);
    const ids = detail.candidates.map((c) => c.payment.id);
    expect(ids).toContain(pFree.id);
    expect(ids).toContain(pSysOld.id);
    expect(ids).not.toContain(pOccupied.id);
    expect(ids).not.toContain(pManualOld.id);
  }));

  it("OUT 流水不自动匹配回款；autoMatchBatch 只扫 IN 且返回独立 failed 字段与守恒计数", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    await mkPayment(ct.id, cust.id, null, "8000");
    const outTx = await mkTx("OUT-AUTO", 8000, { direction: "OUT" });
    await expect(autoMatchTransaction(fin(), outTx.id)).rejects.toMatchObject({ status: 422 });
    const afterOut = await prisma.bankTransaction.findUnique({ where: { id: outTx.id } });
    expect(afterOut?.matchStatus).toBe("UNMATCHED");
    expect(afterOut?.paymentId).toBeNull();

    const inTx = await mkTx("IN-BATCH-NOMATCH", 12345.67, { direction: "IN", date: new Date("2020-01-01T00:00:00Z") });
    const batch = await autoMatchBatch(fin(), [outTx.id, inTx.id]);
    expect(typeof batch.failed).toBe("number");
    expect(batch.matched + batch.suggested + batch.unmatched + batch.failed).toBe(batch.scanned);
    const outAfterBatch = await prisma.bankTransaction.findUnique({ where: { id: outTx.id } });
    expect(outAfterBatch?.matchStatus).toBe("UNMATCHED");
  }));
});

describe("确认匹配、差额入账、快照与并发不变量", () => {
  it("AUTO_MATCHED 不动 Payment；确认后推进并写快照；unmatch 恢复原始 bankRefNo/receivedAt 并清快照", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const inv = await mkInvoice(ct.id, cust.id, "50000");
    const origReceived = new Date("2026-08-05T03:00:00.000Z");
    const payment = await mkPayment(ct.id, cust.id, inv.id, "20000", { receivedAt: origReceived, bankRefNo: `${TAG}-PRE-EXISTING-REF` });
    const tx = await mkTx("SNAP-LINK", 20000, { date: new Date("2026-08-18T08:00:00Z"), matchStatus: "AUTO_MATCHED", paymentId: payment.id, matchScore: 95 });
    // AUTO_MATCHED 状态本身未推进 Payment
    const beforeConfirm = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(beforeConfirm.status).toBe("PLANNED");

    await confirmMatch(fin(), tx.id, payment.id);
    const afterConfirm = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(afterConfirm.status).toBe("RECONCILED");
    expect(afterConfirm.bankRefNo).toBe(tx.bankRefNo);
    const txConfirmed = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(txConfirmed.paymentPrevStatus).toBe("PLANNED");
    expect(txConfirmed.paymentPrevBankRefNo).toBe(`${TAG}-PRE-EXISTING-REF`);
    expect(txConfirmed.paymentPrevReceivedAt?.getTime()).toBe(origReceived.getTime());

    await unmatchTransaction(fin(), tx.id);
    const reverted = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(reverted.status).toBe("PLANNED");
    expect(reverted.bankRefNo).toBe(`${TAG}-PRE-EXISTING-REF`);
    expect(reverted.receivedAt.getTime()).toBe(origReceived.getTime());
    expect(reverted.reconcileUserId).toBeNull();
    const txAfterUnmatch = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(txAfterUnmatch.matchStatus).toBe("UNMATCHED");
    expect(txAfterUnmatch.paymentId).toBeNull();
    expect(txAfterUnmatch.paymentPrevStatus).toBeNull();
    expect(txAfterUnmatch.paymentPrevBankRefNo).toBeNull();
  }));

  it("paymentPrevStatus 为 null 时 unmatch 只重置流水表，绝不触碰 Payment（即使命中旧启发式签名）", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const txDate = new Date("2026-08-12T08:00:00.000Z");
    const ref = `${TAG}-HEURISTIC-REF`;
    const payment = await mkPayment(ct.id, cust.id, null, "10000", { status: "CONFIRMED", receivedAt: txDate, bankRefNo: ref });
    const tx = await mkTx("NO-SNAP-UNMATCH", 10000, { date: txDate, matchStatus: "AUTO_MATCHED", paymentId: payment.id, paymentPrevStatus: null });
    await unmatchTransaction(fin(), tx.id);
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("CONFIRMED");
    expect(after.bankRefNo).toBe(ref);
    expect(after.receivedAt.getTime()).toBe(txDate.getTime());
  }));

  it("金额不一致（流水少收）推进 CONFIRMED 而非 RECONCILED，差额带正负号、严重度按绝对值、重复 confirm 幂等", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const inv = await mkInvoice(ct.id, cust.id, "50000");
    const payment = await mkPayment(ct.id, cust.id, inv.id, "20000");
    const tx = await mkTx("SHORT-MISMATCH", 19950, { date: new Date() });
    await confirmMatch(fin(), tx.id, payment.id);
    const afterPay = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(afterPay.status).toBe("CONFIRMED");
    expect(afterPay.reconcileUserId).toBeNull();
    expect(afterPay.reconciledAt).toBeNull();
    const disc = await prisma.reconciliationDiscrepancy.findFirstOrThrow({ where: { bankTransactionId: tx.id, type: "AMOUNT_MISMATCH" } });
    discrepancyIds.push(disc.id);
    expect(disc.difference?.toFixed(2)).toBe("-50.00");
    expect(disc.severity).toBe("MEDIUM");
    const msgCount = await prisma.message.count({ where: { entityKey: `RECONCILIATION_DISCREPANCY:${disc.id}` } });
    expect(msgCount).toBeGreaterThan(0);
    const receivedMsg = await prisma.message.count({ where: { entityKey: `PAYMENT_RECEIVED:${payment.id}` } });
    expect(receivedMsg).toBeGreaterThan(0);

    await confirmMatch(fin(), tx.id, payment.id);
    const allDisc = await prisma.reconciliationDiscrepancy.count({ where: { bankTransactionId: tx.id, type: "AMOUNT_MISMATCH", status: "OPEN" } });
    expect(allDisc).toBe(1);
    expect(await prisma.message.count({ where: { entityKey: `PAYMENT_RECEIVED:${payment.id}` } })).toBe(receivedMsg);
  }));

  it("银行流水多于回款时差额为正号且 >100 为 HIGH，PLANNED 同样只推进 CONFIRMED", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const payment = await mkPayment(ct.id, cust.id, null, "10000");
    const tx = await mkTx("OVER-MISMATCH", 10500);
    await confirmMatch(fin(), tx.id, payment.id);
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("CONFIRMED");
    const disc = await prisma.reconciliationDiscrepancy.findFirstOrThrow({ where: { bankTransactionId: tx.id, type: "AMOUNT_MISMATCH" } });
    discrepancyIds.push(disc.id);
    expect(disc.difference?.toFixed(2)).toBe("500.00");
    expect(disc.severity).toBe("HIGH");
  }));

  it("已 CONFIRMED_MATCHED/MANUAL_MATCHED 流水改绑其他回款必须先 unmatch；同目标重复 confirm 幂等", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const p1 = await mkPayment(ct.id, cust.id, null, "3000");
    const p2 = await mkPayment(ct.id, cust.id, null, "3000");
    const tx = await mkTx("NO-REBIND", 3000);
    await manualMatch(fin(), tx.id, p1.id);
    await expect(manualMatch(fin(), tx.id, p2.id)).rejects.toMatchObject({ status: 422 });
    await expect(confirmMatch(fin(), tx.id, p2.id)).rejects.toMatchObject({ status: 422 });
    const same = await manualMatch(fin(), tx.id, p1.id);
    expect(same.paymentId).toBe(p1.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p2.id } })).status).toBe("PLANNED");
  }));

  it("并发对两笔流水确认同一回款：仅一个成功且 loser 收到友好业务错误而非原始 P2002", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const payment = await mkPayment(ct.id, cust.id, null, "4000");
    const tx1 = await mkTx("RACE-A", 4000);
    const tx2 = await mkTx("RACE-B", 4000);
    const results = await Promise.allSettled([confirmMatch(fin(), tx1.id, payment.id), confirmMatch(fin(), tx2.id, payment.id)]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const err = (rejected[0] as PromiseRejectedResult).reason;
    expect(err).toBeInstanceOf(ApiError);
    expect([409, 422]).toContain((err as ApiError).status);
    const activeCount = await prisma.bankTransaction.count({
      where: { paymentId: payment.id, deletedAt: null, matchStatus: { in: ["AUTO_MATCHED", "CONFIRMED_MATCHED", "MANUAL_MATCHED"] } },
    });
    expect(activeCount).toBe(1);
  }));

  it("取消匹配关闭关联 OPEN 差异", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const payment = await mkPayment(ct.id, cust.id, null, "5000");
    const tx = await mkTx("UNMATCH-CLOSE-DISC", 6000);
    await confirmMatch(fin(), tx.id, payment.id);
    const disc = await prisma.reconciliationDiscrepancy.findFirstOrThrow({ where: { bankTransactionId: tx.id, status: "OPEN" } });
    await unmatchTransaction(fin(), tx.id);
    const closed = await prisma.reconciliationDiscrepancy.findUniqueOrThrow({ where: { id: disc.id } });
    expect(closed.status).toBe("RESOLVED");
    expect(closed.resolvedAt).not.toBeNull();
  }));
});

describe("忽略/取消忽略/差异防重与退款保护", () => {
  it("ignore 仅限 UNMATCHED 且写审计；unignore 与 IGNORED unmatch 不动 Payment；UNMATCHED unmatch 拒绝 422", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const payment = await mkPayment(ct.id, cust.id, null, "7000");
    const matchedTx = await mkTx("IGN-MATCHED", 7000, { matchStatus: "CONFIRMED_MATCHED", paymentId: payment.id });
    await expect(ignoreTransaction(fin(), matchedTx.id)).rejects.toMatchObject({ status: 422 });

    const tx = await mkTx("IGN-FLOW", 800);
    const ignored = await ignoreTransaction(fin(), tx.id);
    expect(ignored.matchStatus).toBe("IGNORED");
    expect(await prisma.operationLog.count({ where: { entity: "BankTransaction", entityId: tx.id, action: "RECONCILIATION_IGNORE" } })).toBe(1);
    await ignoreTransaction(fin(), tx.id); // 幂等
    const un = await (await import("@/server/services/reconciliation")).unignoreTransaction(fin(), tx.id);
    expect(un.matchStatus).toBe("UNMATCHED");
    expect(await prisma.operationLog.count({ where: { entity: "BankTransaction", entityId: tx.id, action: "RECONCILIATION_UNIGNORE" } })).toBe(1);
    await expect((await import("@/server/services/reconciliation")).unignoreTransaction(fin(), tx.id)).rejects.toMatchObject({ status: 422 });
    await expect(unmatchTransaction(fin(), tx.id)).rejects.toMatchObject({ status: 422 });

    const ignWithPay = await mkTx("IGN-WITH-PAY", 100, { matchStatus: "IGNORED", paymentId: payment.id, paymentPrevStatus: "PLANNED" });
    await unmatchTransaction(fin(), ignWithPay.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("PLANNED");
    expect((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: ignWithPay.id } })).matchStatus).toBe("UNMATCHED");
  }));

  it("resolveDiscrepancy 原子防重与并发只写一条审计", guard(async () => {
    const rec = await import("@/server/services/reconciliation");
    const d1 = await prisma.reconciliationDiscrepancy.create({ data: { type: "AMOUNT_MISMATCH", severity: "LOW", status: "OPEN", description: `${TAG}-RESOLVE-1` } });
    discrepancyIds.push(d1.id);
    await rec.resolveDiscrepancy(fin(), d1.id, "已核实调整");
    await expect(rec.resolveDiscrepancy(fin(), d1.id, "再次处理")).rejects.toMatchObject({ status: 409 });
    expect(await prisma.operationLog.count({ where: { entity: "ReconciliationDiscrepancy", entityId: d1.id, action: "RECONCILIATION_DISCREPANCY_RESOLVE" } })).toBe(1);
    await expect(rec.resolveDiscrepancy(fin(), "missing-disc-id-000", "不存在")).rejects.toMatchObject({ status: 404 });

    const d2 = await prisma.reconciliationDiscrepancy.create({ data: { type: "AMOUNT_MISMATCH", severity: "LOW", status: "OPEN", description: `${TAG}-RESOLVE-RACE` } });
    discrepancyIds.push(d2.id);
    const results = await Promise.allSettled([resolveDiscrepancy(fin(), d2.id, "甲处理"), resolveDiscrepancy(fin(), d2.id, "乙处理")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await prisma.operationLog.count({ where: { entity: "ReconciliationDiscrepancy", entityId: d2.id, action: "RECONCILIATION_DISCREPANCY_RESOLVE" } })).toBe(1);
  }));

  it("有活跃匹配流水的回款禁止直接退款(409)；取消匹配按快照恢复 CONFIRMED 后可正常退款", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const payment = await mkPayment(ct.id, cust.id, null, "6000", { status: "CONFIRMED" });
    const tx = await mkTx("REFUND-GUARD", 6000);
    await manualMatch(fin(), tx.id, payment.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("RECONCILED");
    await expect(paymentAction(fin(), payment.id, { action: "refund", reason: "客户退款" })).rejects.toMatchObject({ status: 409 });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("RECONCILED");
    await expect(
      prisma.$transaction((txDb) =>
        refundPaymentInTx(txDb, { id: payment.id, status: "RECONCILED", amount: payment.amount, remark: null }, fin().id, "客户退款"),
      ),
    ).rejects.toMatchObject({ status: 409 });

    await unmatchTransaction(fin(), tx.id);
    const restored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(restored.status).toBe("CONFIRMED");
    await paymentAction(fin(), payment.id, { action: "refund", reason: "取消匹配后退款" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("REFUNDED");
  }));
});

describe("汇总卡互斥与列表筛选口径一致", () => {
  it("UNMATCHED(非建议)与 SUGGESTED 互斥且 summary 增量等于各自口径，列表 UNMATCHED+keyword 不串入建议行", guard(async () => {
    const before = await getReconciliationSummary(fin());
    const plainNull = await mkTx("SUM-PLAIN-NULL", 101, { matchScore: null });
    const plain50 = await mkTx("SUM-PLAIN-50", 102, { matchScore: 50 });
    const sug75 = await mkTx("SUM-SUG-75", 103, { matchScore: 75 });
    const after = await getReconciliationSummary(fin());
    expect(after.unmatchedCount - before.unmatchedCount).toBe(2);
    expect(after.suggestedCount - before.suggestedCount).toBe(1);

    const kwShared = TAG; // 三行 bankRefNo 均含 TAG
    const unList = await listBankTransactions(fin(), { page: 1, pageSize: 100, matchStatus: "UNMATCHED", keyword: kwShared });
    const unIds = unList.list.map((t) => t.id);
    expect(unIds).toEqual(expect.arrayContaining([plainNull.id, plain50.id]));
    expect(unIds).not.toContain(sug75.id);
    const sugList = await listBankTransactions(fin(), { page: 1, pageSize: 100, matchStatus: "SUGGESTED", keyword: kwShared });
    expect(sugList.list.map((t) => t.id)).toContain(sug75.id);
    expect(sugList.list.every((t) => Number(t.matchScore) >= 60)).toBe(true);
  }));

  it("日期过滤 endDate 包含东八区当日全天、startDate 起算，非法日历日抛 400", guard(async () => {
    const d1 = await mkTx("DATE-IN-RANGE", 55, { date: new Date("2026-08-20T15:30:00+08:00") });
    await mkTx("DATE-NEXT-DAY", 55, { date: new Date("2026-08-21T00:00:00+08:00") });
    const res = await listBankTransactions(fin(), { page: 1, pageSize: 50, keyword: `${TAG}-DATE-`, startDate: "2026-08-20", endDate: "2026-08-20" });
    expect(res.list.map((t) => t.id)).toEqual([d1.id]);
    await expect(listBankTransactions(fin(), { page: 1, pageSize: 50, startDate: "2026-02-30" })).rejects.toMatchObject({ status: 400 });
  }));
});

describe("T5 复审并发与半快照边界回归", () => {
  it("autoMatch 与并发退款交错：外层持 Payment 行锁提交 REFUNDED 后，autoMatch 不得绑定到已退款回款", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const inv = await mkInvoice(ct.id, cust.id, "23456");
    const payment = await mkPayment(ct.id, cust.id, inv.id, "23456", { status: "CONFIRMED", receivedAt: new Date() });
    const tx = await mkTx("AUTOMATCH-RACE-LOCK", 23456, { date: new Date(), keywordInSummary: `发票号 ${inv.invoiceNo}` });
    // 提高对方名相似度以稳达高置信分
    await prisma.bankTransaction.update({ where: { id: tx.id }, data: { counterpartyName: cust.name } });

    let autoPromise: Promise<{ ok: true } | { ok: false; error: unknown }> | null = null;
    await prisma.$transaction(async (outerTx) => {
      await outerTx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
      autoPromise = autoMatchTransaction(fin(), tx.id).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      // 给事务外候选读取充足时间：旧实现会在此窗口内直接改完 BankTransaction 并 resolve
      await new Promise((r) => setTimeout(r, 400));
      await outerTx.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED", bankRefNo: `${TAG}-EXT-REF` } });
    }, { timeout: 15_000 });

    const outcome = await autoPromise!;
    const pAfter = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    const btAfter = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(pAfter.status).toBe("REFUNDED");
    // 绝不允许 REFUNDED 回款上还挂着活跃匹配流水
    expect(btAfter.matchStatus).toBe("UNMATCHED");
    expect(btAfter.paymentId).toBeNull();
    expect(outcome.ok).toBe(false);
  }));

  it("AUTO_MATCHED 上的历史半快照（有 prevStatus 无 prevReceivedAt）在首次 confirm 时补齐为当前回款完整快照", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const origReceived = new Date("2026-08-07T02:00:00.000Z");
    const payment = await mkPayment(ct.id, cust.id, null, "3100", { receivedAt: origReceived, bankRefNo: `${TAG}-HALF-ORIG` });
    const tx = await mkTx("HALF-ON-AUTO", 3100, {
      matchStatus: "AUTO_MATCHED",
      paymentId: payment.id,
      paymentPrevStatus: "CONFIRMED",
      date: new Date("2026-08-09T00:00:00.000Z"),
    });
    await confirmMatch(fin(), tx.id, payment.id);
    const txSnap = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(txSnap.paymentPrevStatus).toBe("PLANNED");
    expect(txSnap.paymentPrevReceivedAt?.getTime()).toBe(origReceived.getTime());
    expect(txSnap.paymentPrevBankRefNo).toBe(`${TAG}-HALF-ORIG`);

    await unmatchTransaction(fin(), tx.id);
    const restored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(restored.status).toBe("PLANNED");
    expect(restored.bankRefNo).toBe(`${TAG}-HALF-ORIG`);
  }));

  it("历史已确认匹配上的半快照解绑时保守跳过 Payment，不把流水号/对账字段清成 null", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "100000");
    const refNow = `${TAG}-CURRENT-MATCH-REF`;
    const payment = await mkPayment(ct.id, cust.id, null, "4500", { status: "RECONCILED", bankRefNo: refNow });
    await prisma.payment.update({ where: { id: payment.id }, data: { reconcileUserId: fin().id, reconciledAt: new Date() } });
    const tx = await mkTx("LEGACY-HALF-CONFIRMED", 4500, {
      matchStatus: "CONFIRMED_MATCHED",
      paymentId: payment.id,
      paymentPrevStatus: "CONFIRMED",
    });
    await unmatchTransaction(fin(), tx.id);
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.bankRefNo).toBe(refNow);
    expect(after.status).toBe("RECONCILED");
    expect(after.reconcileUserId).toBe(fin().id);
    expect(after.reconciledAt).not.toBeNull();
    expect((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } })).matchStatus).toBe("UNMATCHED");
  }));

  it("unmatch 恢复原 CONFIRMED 流水号时遵守 R-10：原号已被其他回款确认占用则 409 并保留原匹配，释放占用后可恢复", guard(async () => {
    const cust = await mkCustomer();
    const ct = await mkContract(cust.id, cust.name, "200000");
    const xRef = `${TAG}-X-ORIG-REF`;
    const payA = await mkPayment(ct.id, cust.id, null, "5200", { status: "CONFIRMED", bankRefNo: xRef });
    const txY = await mkTx("RESTORE-R10-TXY", 5200, { date: new Date() });
    await manualMatch(fin(), txY.id, payA.id);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payA.id } })).status).toBe("RECONCILED");

    // 回款 B 合法确认占用已被 A 让出的 X 流水号
    const payB = await mkPayment(ct.id, cust.id, null, "2100", { status: "PLANNED" });
    await paymentAction(fin(), payB.id, { action: "confirm", bankRefNo: xRef });

    await expect(unmatchTransaction(fin(), txY.id)).rejects.toMatchObject({ status: 409 });
    const aStill = await prisma.payment.findUniqueOrThrow({ where: { id: payA.id } });
    expect(aStill.status).toBe("RECONCILED");
    expect(aStill.bankRefNo).toBe(txY.bankRefNo);
    expect((await prisma.bankTransaction.findUniqueOrThrow({ where: { id: txY.id } })).matchStatus).toBe("MANUAL_MATCHED");

    // B 退款释放 X 后，再 unmatch A 成功恢复 CONFIRMED + X
    await paymentAction(fin(), payB.id, { action: "refund", reason: "测试释放原流水号" });
    await unmatchTransaction(fin(), txY.id);
    const aRestored = await prisma.payment.findUniqueOrThrow({ where: { id: payA.id } });
    expect(aRestored.status).toBe("CONFIRMED");
    expect(aRestored.bankRefNo).toBe(xRef);
  }));
});
