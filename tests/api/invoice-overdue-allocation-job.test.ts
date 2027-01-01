import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { businessIsoDate } from "@/lib/shared/business-date";
import { invoiceOverdueJob } from "@/server/jobs/runner";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const TAG = `T7OV${Date.now().toString(36).toUpperCase()}`;
const NOW = new Date();
const DAY_KEY = businessIsoDate(NOW).replace(/-/g, "");
const entityKeyOf = (invId: string) => `INVOICE_OVERDUE_PAYMENT:${invId}:${DAY_KEY}`;
let baseMsgIds = new Set<string>();
let baseLoaded = false;
let setupSequence = 0;
const userIds: string[] = [];
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];
beforeAll(async () => {
  const base = await prisma.message.findMany({ where: { type: "INVOICE_OVERDUE_PAYMENT" }, select: { id: true } });
  baseMsgIds = new Set(base.map((m) => m.id));
  baseLoaded = true;
});
async function setup() {
  setupSequence += 1;
  const finRole = await prisma.role.findUniqueOrThrow({ where: { code: "FINANCE" } });
  const u = await prisma.user.create({
    data: { employeeNo: `${TAG}-F${setupSequence}`, name: `${TAG}-财务接收人${setupSequence}`, email: `${TAG}-f${setupSequence}@example.test`, passwordHash: "not-valid", roleId: finRole.id, status: "ACTIVE", isSystem: false },
  });
  userIds.push(u.id);
  const cust = await prisma.customer.create({
    data: { code: `${TAG}-C${setupSequence}`, name: `${TAG}-客户${setupSequence}`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718884455", ownerUserId: u.id, createdById: u.id, updatedById: u.id },
  });
  customerIds.push(cust.id);
  const ct = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT${setupSequence}`, customerId: cust.id, customerName: cust.name, title: `${TAG}-合同${setupSequence}`, serviceType: "OTHER",
      signDate: new Date(NOW.getTime() - 90 * 86400000), startDate: new Date(NOW.getTime() - 90 * 86400000), endDate: new Date(NOW.getTime() + 90 * 86400000),
      totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62", paymentMethod: "LUMP_SUM", status: "ACTIVE",
      ownerUserId: u.id, signerId: u.id, attachments: [], createdById: u.id, updatedById: u.id,
    },
  });
  contractIds.push(ct.id);
  const mkInv = (suffix: string, amt: string, due: Date | null, actualIssueDate = new Date(NOW.getTime() - 45 * 86400000)) => prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-${suffix}`, contractId: ct.id, customerId: cust.id, customerName: cust.name, invoiceType: "VAT_GENERAL",
      amount: amt, taxRate: "0.06", taxAmount: "283.02", amountExcludingTax: "4716.98", applyDate: new Date(NOW.getTime() - 45 * 86400000),
      actualIssueDate, dueDate: due, titleType: "COMPANY", titleName: cust.name, status: "ISSUED",
      applicantUserId: u.id, attachments: [], createdById: u.id, updatedById: u.id,
    },
  });
  return { u, cust, ct, mkInv };
}
afterAll(async () => {
  const errors: unknown[] = [];
  const none = ["__none__"];
  try {
    await runCleanupSteps([
      {
        name: "restore overdue message set",
        run: async () => {
          if (!baseLoaded) return;
          const current = await prisma.message.findMany({ where: { type: "INVOICE_OVERDUE_PAYMENT" }, select: { id: true } });
          const added = current.map((m) => m.id).filter((id) => !baseMsgIds.has(id));
          for (let i = 0; i < added.length; i += 500) {
            await prisma.message.deleteMany({ where: { id: { in: added.slice(i, i + 500) } } });
          }
        },
      },
      { name: "messages to receivers", run: () => prisma.message.deleteMany({ where: { receiverUserId: { in: userIds.length ? userIds : none } } }) },
      { name: "pa", run: () => prisma.paymentAllocation.deleteMany({ where: { OR: [{ paymentId: { in: paymentIds.length ? paymentIds : none } }, { invoiceId: { in: invoiceIds.length ? invoiceIds : none } }] } }) },
      { name: "pay", run: () => prisma.payment.deleteMany({ where: { id: { in: paymentIds.length ? paymentIds : none } } }) },
      { name: "inv", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : none } } }) },
      { name: "ct", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : none } } }) },
      { name: "cust", run: () => prisma.customer.deleteMany({ where: { id: { in: customerIds.length ? customerIds : none } } }) },
      { name: "users", run: () => prisma.user.deleteMany({ where: { id: { in: userIds.length ? userIds : none } } }) },
      { name: "verify tag 0", run: async () => {
        const left = await prisma.customer.count({ where: { code: { startsWith: TAG } } });
        if (left !== 0) throw new Error(`T7OV leftover customers=${left}`);
      } },
    ]);
  } catch (e) { errors.push(e); }
  try { await prisma.$disconnect(); } catch (e) { errors.push(e); }
  if (errors.length) throw new AggregateError(errors, "T7OV 测试清理失败");
});
describe("invoiceOverdueJob 多票分摊已收口径（真库）", () => {
  it("多票足额分摊不通知、部分分摊剩余金额准确、同日重跑幂等且不泄漏消息给无关发票", async () => {
    const s = await setup();
    const duePast = new Date(NOW.getTime() - 40 * 86400000);
    const invFull = await s.mkInv("FULL", "5000", duePast);
    const invPart = await s.mkInv("PART", "5000", duePast);
    const invOtherFuture = await s.mkInv("OTHER", "5000", new Date(NOW.getTime() + 60 * 86400000));
    invoiceIds.push(invFull.id, invPart.id, invOtherFuture.id);
    const pFull = await prisma.payment.create({
      data: { paymentNo: `${TAG}-PF`, customerId: s.cust.id, contractId: s.ct.id, invoiceId: null, amount: "5000", receivedAt: NOW, method: "BANK_TRANSFER", bankRefNo: `${TAG}-RF`, status: "CONFIRMED", recorderUserId: s.u.id, createdById: s.u.id, updatedById: s.u.id },
    });
    const pPart = await prisma.payment.create({
      data: { paymentNo: `${TAG}-PP`, customerId: s.cust.id, contractId: s.ct.id, invoiceId: null, amount: "5000", receivedAt: NOW, method: "BANK_TRANSFER", bankRefNo: `${TAG}-RP`, status: "CONFIRMED", recorderUserId: s.u.id, createdById: s.u.id, updatedById: s.u.id },
    });
    paymentIds.push(pFull.id, pPart.id);
    await prisma.paymentAllocation.create({ data: { paymentId: pFull.id, invoiceId: invFull.id, amount: "5000" } });
    await prisma.paymentAllocation.create({ data: { paymentId: pPart.id, invoiceId: invPart.id, amount: "3200" } });
    await prisma.paymentAllocation.create({ data: { paymentId: pPart.id, invoiceId: invOtherFuture.id, amount: "1800" } });
    await invoiceOverdueJob(NOW, []);
    const fullMsgs = await prisma.message.count({ where: { type: "INVOICE_OVERDUE_PAYMENT", entityKey: entityKeyOf(invFull.id) } });
    expect(fullMsgs).toBe(0);
    const partMsgs = await prisma.message.findMany({
      where: { type: "INVOICE_OVERDUE_PAYMENT", entityKey: entityKeyOf(invPart.id), receiverUserId: s.u.id },
    });
    expect(partMsgs).toHaveLength(1);
    expect(partMsgs[0]!.title).toContain("剩余未回款 ¥1800.00");
    await invoiceOverdueJob(NOW, []);
    expect(await prisma.message.count({ where: { type: "INVOICE_OVERDUE_PAYMENT", entityKey: entityKeyOf(invPart.id), receiverUserId: s.u.id } })).toBe(1);
  });

  it("无 dueDate 按 actualIssueDate + 在线天数回退，多票部分已收金额准确且同日去重", async () => {
    await ensureConfigFresh();
    const remindDays = getConfig<number>("invoice.overdueRemindDays") ?? 30;
    const s = await setup();
    const issueDate = new Date(NOW.getTime() - (remindDays + 5) * 86400000);
    const inv = await s.mkInv("NO-DUE", "5000", null, issueDate);
    const other = await s.mkInv("NO-DUE-OTHER", "5000", new Date(NOW.getTime() + 60 * 86400000), issueDate);
    invoiceIds.push(inv.id, other.id);
    const payment = await prisma.payment.create({
      data: {
        paymentNo: `${TAG}-PND`, customerId: s.cust.id, contractId: s.ct.id, invoiceId: null,
        amount: "5000", receivedAt: NOW, method: "BANK_TRANSFER", bankRefNo: `${TAG}-RND`,
        status: "CONFIRMED", confirmedAt: NOW, recorderUserId: s.u.id, createdById: s.u.id, updatedById: s.u.id,
      },
    });
    paymentIds.push(payment.id);
    await prisma.paymentAllocation.createMany({
      data: [
        { paymentId: payment.id, invoiceId: inv.id, amount: "1200" },
        { paymentId: payment.id, invoiceId: other.id, amount: "800" },
      ],
    });

    await invoiceOverdueJob(NOW, []);
    const messages = await prisma.message.findMany({
      where: { type: "INVOICE_OVERDUE_PAYMENT", entityKey: entityKeyOf(inv.id), receiverUserId: s.u.id },
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.title).toContain("剩余未回款 ¥3800.00");
    expect(messages[0]!.link).toMatchObject({ id: inv.id });

    await invoiceOverdueJob(NOW, []);
    expect(await prisma.message.count({
      where: { type: "INVOICE_OVERDUE_PAYMENT", entityKey: entityKeyOf(inv.id), receiverUserId: s.u.id },
    })).toBe(1);
  });
});
