import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
const allowed = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const TAG = `T7M${Date.now().toString(36).toUpperCase()}`;
const SENTINEL = "__ROLLBACK_T7_MIGRATION__";
async function seedParents(tx: Prisma.TransactionClient, prefix: string) {
  const user = await tx.user.findFirstOrThrow({
    where: { role: { code: "FINANCE" }, deletedAt: null, status: "ACTIVE" },
    select: { id: true },
  });
  const cust = await tx.customer.create({
    data: {
      code: `${prefix}-C`, name: `${prefix}-客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市",
      contactPhone: "05718886600", ownerUserId: user.id, createdById: user.id, updatedById: user.id,
    },
  });
  const ct = await tx.contract.create({
    data: {
      contractNo: `${prefix}-CT`, customerId: cust.id, customerName: cust.name, title: `${prefix}-合同`, serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"), startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2027-01-01T00:00:00Z"),
      totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62",
      paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: user.id, signerId: user.id, attachments: [],
      createdById: user.id, updatedById: user.id,
    },
  });
  const mkInv = (suffix: string) => tx.invoice.create({
    data: {
      invoiceNo: `${prefix}-${suffix}`, contractId: ct.id, customerId: cust.id, customerName: cust.name, invoiceType: "VAT_GENERAL",
      amount: "10000", taxRate: "0.06", taxAmount: "566.04", amountExcludingTax: "9433.96", applyDate: new Date("2026-02-01T00:00:00Z"),
      actualIssueDate: new Date("2026-02-01T00:00:00Z"), titleType: "COMPANY", titleName: cust.name, status: "ISSUED",
      applicantUserId: user.id, attachments: [], createdById: user.id, updatedById: user.id,
    },
  });
  const inv1 = await mkInv("I1");
  const inv2 = await mkInv("I2");
  const mkPay = (suffix: string, opts: { amount: string; status: string; invoiceId?: string | null; deleted?: boolean }) =>
    tx.payment.create({
      data: {
        paymentNo: `${prefix}-P-${suffix}`, customerId: cust.id, contractId: ct.id, invoiceId: opts.invoiceId ?? null,
        amount: opts.amount, receivedAt: new Date("2026-03-01T08:00:00Z"), method: "BANK_TRANSFER", status: opts.status,
        recorderUserId: user.id, createdById: user.id, updatedById: user.id,
        ...(opts.deleted ? { deletedAt: new Date("2026-04-01T00:00:00Z") } : {}),
      },
    });
  return { user, cust, ct, inv1, inv2, mkPay };
}
async function expectRollback(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  await expect(
    prisma.$transaction(async (tx) => {
      await work(tx);
      throw new Error(SENTINEL);
    }),
  ).rejects.toThrow(SENTINEL);
}
const BACKFILL_SQL = `
  INSERT INTO "PaymentAllocation" ("id", "paymentId", "invoiceId", "amount", "createdById", "createdAt", "updatedAt")
  SELECT 'pa_' || pay."id", pay."id", pay."invoiceId", pay."amount", pay."recorderUserId", COALESCE(pay."reconciledAt", pay."receivedAt"), NOW()
  FROM "Payment" pay
  WHERE pay."status" IN ('CONFIRMED', 'RECONCILED')
    AND pay."invoiceId" IS NOT NULL
    AND pay."deletedAt" IS NULL
  ON CONFLICT DO NOTHING
`;
describe("迁移 202612311305_payment_allocations 表结构、约束、GRANT、回填与级联", () => {
  it("确认测试连接为隔离库", async () => {
    const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
    expect(rows[0]?.db).toBe(allowed.pathname.slice(1));
  });
  it("qt_app 具 GRANT ALL（增查改删），索引/列类型/FK 级联符合 schema", async () => {
    const idx = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes WHERE tablename = 'PaymentAllocation'
    `;
    const names = idx.map((r) => r.indexname);
    expect(names).toEqual(expect.arrayContaining(["PaymentAllocation_pkey", "PaymentAllocation_paymentId_invoiceId_key", "PaymentAllocation_invoiceId_idx"]));
    const fks = await prisma.$queryRaw<Array<{ conname: string; confdeltype: string }>>`
      SELECT conname, confdeltype::text AS "confdeltype" FROM pg_constraint
      WHERE conrelid = '"PaymentAllocation"'::regclass AND contype = 'f'
    `;
    expect(fks).toHaveLength(2);
    expect(fks.every((f) => f.confdeltype === "c")).toBe(true);
    const cols = await prisma.$queryRaw<Array<{ column_name: string; data_type: string }>>`
      SELECT column_name, data_type FROM information_schema.columns
      WHERE table_name = 'PaymentAllocation' AND column_name IN ('createdAt', 'updatedAt', 'amount')
    `;
    expect(cols.filter((c) => c.data_type === "timestamp with time zone")).toHaveLength(2);
    expect(cols.find((c) => c.column_name === "amount")?.data_type).toBe("numeric");
    await expectRollback(async (tx) => {
      const p = await seedParents(tx, `${TAG}-GRANT`);
      const pay = await p.mkPay("G1", { amount: "1000", status: "CONFIRMED", invoiceId: p.inv1.id });
      await tx.$executeRaw`SET LOCAL ROLE qt_app`;
      await tx.paymentAllocation.create({
        data: { paymentId: pay.id, invoiceId: p.inv1.id, amount: "1000", createdById: p.user.id },
      });
      const found = await tx.paymentAllocation.findMany({ where: { paymentId: pay.id } });
      expect(found).toHaveLength(1);
      expect(found[0]!.amount.toFixed(2)).toBe("1000.00");
      await tx.paymentAllocation.update({ where: { paymentId_invoiceId: { paymentId: pay.id, invoiceId: p.inv1.id } }, data: { amount: "800" } });
      await tx.paymentAllocation.deleteMany({ where: { paymentId: pay.id } });
      expect(await tx.paymentAllocation.count({ where: { paymentId: pay.id } })).toBe(0);
    });
  });
  it("复合唯一约束 (paymentId, invoiceId) 撞 P2002；不同发票可并存且异常自动回滚零残留", async () => {
    const custPrefix = `${TAG}-UQ`;
    await expect(
      prisma.$transaction(async (tx) => {
        const p = await seedParents(tx, custPrefix);
        const pay = await p.mkPay("U1", { amount: "1000", status: "CONFIRMED", invoiceId: p.inv1.id });
        await tx.paymentAllocation.create({ data: { paymentId: pay.id, invoiceId: p.inv1.id, amount: "400" } });
        await tx.paymentAllocation.create({ data: { paymentId: pay.id, invoiceId: p.inv2.id, amount: "300" } });
        await tx.paymentAllocation.create({ data: { paymentId: pay.id, invoiceId: p.inv1.id, amount: "100" } });
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(await prisma.customer.count({ where: { code: `${custPrefix}-C` } })).toBe(0);
  });
  it("存量回填 SQL 只处理未软删 CONFIRMED/RECONCILED 且 invoiceId 非空行，ON CONFLICT 幂等且不覆盖已有行", async () => {
    await expectRollback(async (tx) => {
      const p = await seedParents(tx, `${TAG}-BF`);
      const p1 = await p.mkPay("B1", { amount: "600", status: "CONFIRMED", invoiceId: p.inv1.id });
      const p6 = await p.mkPay("B6", { amount: "777", status: "RECONCILED", invoiceId: p.inv2.id });
      await p.mkPay("B2", { amount: "200", status: "RECONCILED", invoiceId: null });
      await p.mkPay("B3", { amount: "100", status: "PLANNED", invoiceId: p.inv1.id });
      await p.mkPay("B4", { amount: "50", status: "REFUNDED", invoiceId: p.inv1.id });
      await p.mkPay("B5", { amount: "80", status: "CONFIRMED", invoiceId: p.inv1.id, deleted: true });
      await tx.paymentAllocation.create({
        data: { id: `pa_${p1.id}`, paymentId: p1.id, invoiceId: p.inv1.id, amount: "123.45", createdById: p.user.id },
      });
      await tx.$executeRawUnsafe(BACKFILL_SQL);
      const secondCount = await tx.$executeRawUnsafe(BACKFILL_SQL);
      expect(secondCount).toBe(0);
      const rows = await tx.paymentAllocation.findMany({
        where: { payment: { paymentNo: { startsWith: `${TAG}-BF-P-` } } },
        orderBy: { paymentId: "asc" },
      });
      expect(rows).toHaveLength(2);
      const r1 = rows.find((r) => r.paymentId === p1.id)!;
      const r6 = rows.find((r) => r.paymentId === p6.id)!;
      expect(r1.id).toBe(`pa_${p1.id}`);
      expect(r1.amount.toFixed(2)).toBe("123.45");
      expect(r6.id).toBe(`pa_${p6.id}`);
      expect(r6.amount.toFixed(2)).toBe("777.00");
      expect(r6.invoiceId).toBe(p.inv2.id);
      expect(r6.createdById).toBe(p.user.id);
    });
  });
  it("FK onDelete Cascade：硬删 Payment 自动清理其 PaymentAllocation", async () => {
    await expectRollback(async (tx) => {
      const p = await seedParents(tx, `${TAG}-CAS`);
      const pay = await p.mkPay("C1", { amount: "500", status: "CONFIRMED", invoiceId: p.inv1.id });
      await tx.paymentAllocation.create({ data: { paymentId: pay.id, invoiceId: p.inv1.id, amount: "500" } });
      await tx.payment.delete({ where: { id: pay.id } });
      expect(await tx.paymentAllocation.count({ where: { paymentId: pay.id } })).toBe(0);
    });
  });
});
