import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
const TAG = `T6DGB${Date.now().toString(36).toUpperCase()}`;
let adminId = "";
let customerId = "";
const contractIds: string[] = [];
const invoiceIds: string[] = [];
async function setup() {
  if (adminId) return;
  adminId = (await prisma.user.findFirstOrThrow({ where: { role: { code: "ADMIN" }, deletedAt: null }, select: { id: true } })).id;
  customerId = (await prisma.customer.create({
    data: { code: `${TAG}-C`, name: `${TAG}-客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718880022", ownerUserId: adminId, createdById: adminId, updatedById: adminId },
  })).id;
}
async function mkInv(suffix: string, legacyNo: string, amount: string, actualIssueDate: Date, dueDate: Date) {
  const ct = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-${suffix}-CT`, customerId, customerName: `${TAG}-客户`, title: `${TAG}-合同`, serviceType: "OTHER",
      signDate: new Date(), startDate: new Date(), endDate: new Date(Date.now() + 60 * 86400000), totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62",
      paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: adminId, signerId: adminId, attachments: [], createdById: adminId, updatedById: adminId,
    },
  });
  contractIds.push(ct.id);
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-${legacyNo}`, contractId: ct.id, customerId, customerName: `${TAG}-客户`, invoiceType: "VAT_GENERAL",
      amount: amount, taxRate: "0.06", taxAmount: "56.60", amountExcludingTax: "943.40", applyDate: new Date(),
      actualIssueDate, dueDate, titleType: "COMPANY", titleName: `${TAG}-客户`, status: "ISSUED", applicantUserId: adminId, attachments: [], createdById: adminId, updatedById: adminId,
    },
  });
  invoiceIds.push(inv.id);
  return inv;
}
afterAll(async () => {
  const none = ["__none__"];
  const ids = [...invoiceIds, ...contractIds, ...(customerId ? [customerId] : [])];
  await runCleanupSteps([
    { name: "backfill DQ", run: () => prisma.invoiceDataQualityIssue.deleteMany({ where: { invoiceId: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "backfill action logs", run: () => prisma.operationLog.deleteMany({ where: { action: "INVOICE_DQ_DATE_BACKFILL", entityId: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "backfill entity logs", run: () => prisma.operationLog.deleteMany({ where: { entityId: { in: ids.length ? ids : none } } }) },
    { name: "backfill invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "backfill contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : none } } }) },
    { name: "backfill customer", run: () => (customerId ? prisma.customer.deleteMany({ where: { id: customerId } }) : Promise.resolve()) },
  ], () => prisma.$disconnect());
});
describe("异常日期回填：只修异常字段且事务审计", () => {
  it("纯函数：仅 dueDate 异常不改 actualIssueDate，仅 actualIssueDate 异常不改 dueDate", async () => {
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const plan = m.planInvoiceDqDateFix;
    expect(typeof plan).toBe("function");
    const goodA = new Date("2026-03-10T02:00:00.000Z");
    const goodD = new Date("2026-06-15T00:00:00.000Z");
    const bad = new Date("1999-01-01T00:00:00.000Z");
    const legacy = new Date("2026-03-10T00:00:00+08:00");
    const p1 = plan({ actualIssueDate: goodA, dueDate: bad }, legacy);
    expect(Object.prototype.hasOwnProperty.call(p1.data, "actualIssueDate")).toBe(false);
    expect(p1.data.dueDate).toBeInstanceOf(Date);
    expect(p1.resolveIssue).toBe(true);
    const p2 = plan({ actualIssueDate: bad, dueDate: goodD }, legacy);
    expect(p2.data.actualIssueDate?.getTime()).toBe(legacy.getTime());
    expect(Object.prototype.hasOwnProperty.call(p2.data, "dueDate")).toBe(false);
    expect(p2.resolveIssue).toBe(true);
  });
  it("真库集成：dry-run 不写；apply 限定目标发票、只改异常字段、关闭 OPEN 问题并写审计，非 OPEN/非目标行不动", async () => {
    await setup();
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const goodA = new Date("2026-03-10T02:00:00.000Z");
    const goodD = new Date("2026-06-15T00:00:00.000Z");
    const badA = new Date("1999-02-01T00:00:00.000Z");
    const badD = new Date("1998-05-01T00:00:00.000Z");
    const invA = await mkInv("A", "LEG-A", "100", goodA, badD);
    const invB = await mkInv("B", "LEG-B", "200", badA, goodD);
    const invC = await mkInv("C", "LEG-C", "300", badA, badD);
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invA.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" } });
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invB.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" } });
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invC.id, issueCode: "INVALID_AGING_DATE", status: "RESOLVED", resolvedAt: new Date() } });
    const legacyRows = [
      { id: "101", invoiceNo: `${TAG}-LEG-A`, amount: 100, invoiceDate: "2026-03-10 00:00:00" },
      { id: "102", invoiceNo: `${TAG}-LEG-B`, amount: 200, invoiceDate: "2026-02-01 00:00:00" },
      { id: "103", invoiceNo: `${TAG}-LEG-C`, amount: 300, invoiceDate: "2026-04-01 00:00:00" },
    ];
    const invOutside = await mkInv("OUT", "LEG-OUT", "400", badA, badD);
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invOutside.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" } });
    const allRows = [
      ...legacyRows,
      { id: "104", invoiceNo: `${TAG}-LEG-OUT`, amount: 400, invoiceDate: "2026-05-01 00:00:00" },
    ];
    const targetIds = [invA.id, invB.id, invC.id];
    const dry = await m.runBackfillInvoiceDqDates({ apply: false, legacyRows: allRows, invoiceIds: targetIds });
    expect(dry.updated).toBe(0);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invA.id } })).dueDate?.getTime()).toBe(badD.getTime());
    const applied = await m.runBackfillInvoiceDqDates({ apply: true, legacyRows: allRows, invoiceIds: targetIds });
    expect(applied.updated).toBe(2);
    const aAfter = await prisma.invoice.findUniqueOrThrow({ where: { id: invA.id } });
    expect(aAfter.actualIssueDate?.getTime()).toBe(goodA.getTime());
    expect(aAfter.dueDate && aAfter.dueDate > new Date("2000-01-01")).toBe(true);
    const bAfter = await prisma.invoice.findUniqueOrThrow({ where: { id: invB.id } });
    expect(bAfter.dueDate?.getTime()).toBe(goodD.getTime());
    expect(bAfter.actualIssueDate?.getTime()).toBe(new Date("2026-02-01T00:00:00+08:00").getTime());
    const cAfter = await prisma.invoice.findUniqueOrThrow({ where: { id: invC.id } });
    expect(cAfter.actualIssueDate?.getTime()).toBe(badA.getTime());
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invOutside.id } })).dueDate?.getTime()).toBe(badD.getTime());
    const resolvedCount = await prisma.invoiceDataQualityIssue.count({ where: { invoiceId: { in: [invA.id, invB.id] }, status: "RESOLVED", resolvedAt: { not: null } } });
    expect(resolvedCount).toBe(2);
    expect(await prisma.operationLog.count({ where: { action: "INVOICE_DQ_DATE_BACKFILL", entityId: { in: [invA.id, invB.id] } } })).toBe(2);
  });
  it("纯函数：旧系统源日期本身无效或早于 2000 时不回填", async () => {
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const bad = new Date("1999-01-01T00:00:00Z");
    expect(m.planInvoiceDqDateFix({ actualIssueDate: bad, dueDate: bad }, bad)).toEqual({ data: {}, resolveIssue: false });
    expect(m.planInvoiceDqDateFix({ actualIssueDate: bad, dueDate: bad }, new Date("invalid"))).toEqual({ data: {}, resolveIssue: false });
  });
  it("金额匹配使用 Decimal + MONEY_TOLERANCE：超过 2^53 的 Decimal 差值不被 Number 舍入误判相等", async () => {
    await setup();
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const badA = new Date("1999-02-01T00:00:00.000Z");
    const inv = await mkInv("BIGDEC", "LEG-BIGDEC", "9007199254740993.00", badA, new Date("2026-03-01T00:00:00Z"));
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: inv.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" } });
    const legacyRows = [
      { id: "301", invoiceNo: `${TAG}-LEG-BIGDEC`, amount: 9007199254740992, invoiceDate: "2026-01-01 00:00:00" },
    ];
    const dry = await m.runBackfillInvoiceDqDates({ apply: false, legacyRows, invoiceIds: [inv.id] });
    expect(dry.matched).toBe(0);
    expect(dry.updated).toBe(0);
    const parsed = m.parseLegacyCsv("ID\tInvoiceNo\tInvoiceAmount\tInvoiceDate\n302\tLEG-BIGDEC\t9007199254740993.00\t2026-01-01 00:00:00\n");
    expect(parsed[0]?.amount).toBe("9007199254740993.00");
  });
  it("并发安全：预读后另一事务人工修好日期，回填拿锁重读时不覆盖人工值", async () => {
    await setup();
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const badD = new Date("1998-05-01T00:00:00.000Z");
    const userFixedD = new Date("2026-07-20T00:00:00.000+08:00");
    const inv = await mkInv("RACE", "LEG-RACE", "500", new Date("2026-06-20T00:00:00.000Z"), badD);
    await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: inv.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" } });
    const legacyRows = [{ id: "201", invoiceNo: `${TAG}-LEG-RACE`, amount: 500, invoiceDate: "2026-01-01 00:00:00" }];

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => { locked = resolve; });
    const external = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${inv.id} FOR UPDATE`;
      await tx.invoice.update({ where: { id: inv.id }, data: { dueDate: userFixedD } });
      locked();
      await gate;
    }, { timeout: 20000 });

    await lockedPromise;
    const running = m.runBackfillInvoiceDqDates({ apply: true, legacyRows, invoiceIds: [inv.id] });
    try {
      let sawWaitingLock = false;
      for (let i = 0; i < 60; i += 1) {
        const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT COUNT(*)::bigint AS n
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FOR UPDATE%'
            AND query ILIKE '%Invoice%'
        `;
        if (Number(rows[0]?.n ?? 0) > 0) {
          sawWaitingLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(sawWaitingLock).toBe(true);
    } finally {
      release();
    }
    await external;
    const result = await running;
    expect(result.updated).toBe(0);
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.dueDate?.getTime()).toBe(userFixedD.getTime());
    expect(await prisma.operationLog.count({ where: { action: "INVOICE_DQ_DATE_BACKFILL", entityId: inv.id } })).toBe(0);
  }, 30000);
  it("parseLegacyCsv 解析 TSV 表头并保持原列语义", async () => {
    const m = await import("@/scripts/data-quality/backfill-invoice-dq-dates");
    const rows = m.parseLegacyCsv("ID\tInvoiceNo\tInvoiceAmount\tInvoiceDate\n10\tN1\t123.45\t2026-01-02 00:00:00\n");
    expect(rows).toEqual([{ id: "10", invoiceNo: "N1", amount: "123.45", invoiceDate: "2026-01-02 00:00:00" }]);
    const dateOnly = m.parseLegacyCsv("ID\tInvoiceNo\tInvoiceAmount\tInvoiceDate\n11\tN2\t10\t2026-01-02\n");
    expect(dateOnly[0]?.invoiceDate).toBe("2026-01-02");
  });
});
