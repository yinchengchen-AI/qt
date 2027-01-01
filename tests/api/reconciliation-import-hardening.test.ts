import { describe, it, expect, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { importBankTransactions, parseStatementFile, parseBankTransactionRow, getBankImportTemplate, listBankTransactions } from "@/server/services/reconciliation";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
const TAG = `TEST-RECON-IMP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const batchIds: string[] = [];
const extraTxIds: string[] = [];
let financeUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
async function actors() {
  if (!financeUser) {
    const f = await prisma.user.findFirstOrThrow({ where: { role: { code: "FINANCE" }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } });
    financeUser = { ...f, email: f.email ?? "fin@example.test", roleCode: "FINANCE", permissions: [] };
    const s = await prisma.user.findFirstOrThrow({ where: { role: { code: "SALES" }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } });
    salesUser = { ...s, email: s.email ?? "sales@example.test", roleCode: "SALES", permissions: [] };
  }
  return { financeUser: financeUser!, salesUser: salesUser! };
}
afterAll(async () => {
  let txIds = [...extraTxIds];
  let batches = [...batchIds];
  const logWhere = () => ({
    OR: [
      { entity: "BankImportBatch", entityId: { in: batches } },
      { entity: "BankTransaction", entityId: { in: txIds } },
    ],
  });
  await runCleanupSteps([
    { name: "collect own bank rows", run: async () => {
      const rows = await prisma.bankTransaction.findMany({
        where: { OR: [{ bankRefNo: { contains: TAG } }, { id: { in: txIds } }, { importBatchId: { in: batches } }] },
        select: { id: true, importBatchId: true },
      });
      txIds = [...new Set([...txIds, ...rows.map((row) => row.id)])];
      batches = [...new Set([...batches, ...rows.map((row) => row.importBatchId)])];
    } },
    { name: "messages", run: () => prisma.message.deleteMany({
      where: { OR: txIds.flatMap((id) => [
        { entityKey: { contains: id } },
        { link: { path: ["id"], equals: id } },
      ]) },
    }) },
    { name: "operation logs", run: () => prisma.operationLog.deleteMany({ where: logWhere() }) },
    { name: "bank transactions", run: () => prisma.bankTransaction.deleteMany({ where: { id: { in: txIds } } }) },
    { name: "bank batches", run: () => prisma.bankImportBatch.deleteMany({ where: { id: { in: batches } } }) },
    { name: "verify own logs zero", run: async () => {
      const left = await prisma.operationLog.count({ where: logWhere() });
      if (left !== 0) throw new Error(`reconciliation-import-hardening leftover OperationLog=${left}`);
    } },
  ], () => prisma.$disconnect());
});
describe("银行导入批次、去重维度与硬约束", () => {
  it("跳过 CSV 空行后第 4 行坏数据错误行号精确报 4（而非数组下标推算 3）", async () => {
    const { financeUser: fin } = await actors();
    const csv = `流水号,交易日期,金额\n${TAG}-OK1,2026-08-20,100\n\n${TAG}-BAD1,2026-02-30,100\n`;
    const rows = await parseStatementFile(Buffer.from(csv, "utf8"), `${TAG}-rows.csv`);
    expect(rows).toHaveLength(2);
    const res = await importBankTransactions(fin, rows, { fileName: `${TAG}-rows.csv`, sourceType: "FILE" });
    batchIds.push(res.batchId);
    expect(res.total).toBe(2);
    expect(res.success).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.errors.map((e) => e.row)).toEqual([4]);
  });
  it("JSON sourceRows 优先决定错误行号并写入 BankImportBatch 计数与审计", async () => {
    const { financeUser: fin } = await actors();
    const rows = [
      { 流水号: `${TAG}-J1`, 交易日期: "2026-08-20", 金额: "50" },
      { 流水号: `${TAG}-J1`, 交易日期: "2026-08-20", 金额: "50" },
      { 流水号: `${TAG}-J2`, 交易日期: "bad-date", 金额: "50" },
    ];
    const res = await importBankTransactions(fin, rows, {
      fileName: `${TAG}-paste.txt`,
      sourceType: "PASTE",
      accountNo: `ACCT-${TAG}`,
      sourceRowNumbers: [11, 15, 22],
    });
    batchIds.push(res.batchId);
    expect(res.success).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.skippedRows.map((s) => s.row)).toEqual([15]);
    expect(res.errors.map((e) => e.row)).toEqual([22]);
    const batch = await prisma.bankImportBatch.findUnique({ where: { id: res.batchId } });
    expect(batch).not.toBeNull();
    expect(batch).toMatchObject({ totalRows: 3, successCount: 1, skippedCount: 1, failedCount: 1, accountNo: `ACCT-${TAG}` });
    const log = await prisma.operationLog.findFirst({ where: { entity: "BankImportBatch", entityId: res.batchId, action: "RECONCILIATION_IMPORT" } });
    expect(log).not.toBeNull();
  });
  it("去重键包含本方账号与收支方向：同流水号不同账号或不同方向不误杀，完全相同才跳过", async () => {
    const { financeUser: fin } = await actors();
    const ref = `${TAG}-SHARED-REF`;
    const r1 = await importBankTransactions(fin, [{ 流水号: ref, 交易日期: "2026-08-20", 金额: "100" }], { accountNo: `ACC-A-${TAG}` });
    const r2 = await importBankTransactions(fin, [{ 流水号: ref, 交易日期: "2026-08-20", 金额: "100" }], { accountNo: `ACC-B-${TAG}` });
    const r3 = await importBankTransactions(fin, [{ 流水号: ref, 交易日期: "2026-08-20", 金额: "-100" }], { accountNo: `ACC-A-${TAG}` });
    const r4 = await importBankTransactions(fin, [{ 流水号: ref, 交易日期: "2026-08-20", 金额: "100" }], { accountNo: `ACC-A-${TAG}` });
    for (const r of [r1, r2, r3, r4]) batchIds.push(r.batchId);
    expect(r1.success).toBe(1);
    expect(r2.success).toBe(1);
    expect(r3.success).toBe(1);
    expect(r3.skipped).toBe(0);
    expect(r4.success).toBe(0);
    expect(r4.skipped).toBe(1);
  });
  it("非 P2002 写入异常返回安全文案不回传原始数据库错误", async () => {
    const { financeUser: fin } = await actors();
    const res = await importBankTransactions(fin, [{ 流水号: `${TAG}-OVERFLOW`, 交易日期: "2026-08-20", 金额: "99999999999999999999.00" }]);
    batchIds.push(res.batchId);
    expect(res.success).toBe(0);
    expect(res.failed).toBe(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toBe("写入失败，请联系管理员查看服务端日志");
    expect(res.errors[0]!.message).not.toMatch(/Prisma|SQL|numeric|overflow|INSERT/i);
  });
  it("数据库存在 BankTx_Dedupe_Key 复合唯一约束与 BankTransaction_active_payment_uidx 部分唯一索引", async () => {
    const mkBase = (ref: string, paymentId: string | null, matchStatus: string) => ({
      bankRefNo: ref,
      transactionDate: new Date("2026-08-20T00:00:00.000Z"),
      amount: new Prisma.Decimal(100),
      currency: "CNY",
      direction: "IN",
      accountNo: "DB-ACC",
      importBatchId: `${TAG}-DB-CONSTRAINT`,
      importedById: "system-test",
      paymentId,
      matchStatus,
    });
    const ref1 = `${TAG}-CON1`;
    const a = await prisma.bankTransaction.create({ data: mkBase(ref1, null, "UNMATCHED") });
    extraTxIds.push(a.id);
    await expect(prisma.bankTransaction.create({ data: mkBase(ref1, null, "UNMATCHED") })).rejects.toMatchObject({ code: "P2002" });
    const b = await prisma.bankTransaction.create({ data: { ...mkBase(ref1, null, "UNMATCHED"), direction: "OUT" } });
    extraTxIds.push(b.id);
    const dummyPay = `${TAG}-DUMMY-PAY`;
    const m1 = await prisma.bankTransaction.create({ data: mkBase(`${TAG}-M1`, dummyPay, "IGNORED") });
    const m2 = await prisma.bankTransaction.create({ data: mkBase(`${TAG}-M2`, dummyPay, "IGNORED") });
    extraTxIds.push(m1.id, m2.id);
    await prisma.bankTransaction.update({ where: { id: m1.id }, data: { matchStatus: "CONFIRMED_MATCHED" } });
    await expect(prisma.bankTransaction.update({ where: { id: m2.id }, data: { matchStatus: "AUTO_MATCHED" } })).rejects.toMatchObject({ code: "P2002" });
  });
  it("qt_app 角色对 BankImportBatch 具备 INSERT/SELECT 表权限（事务内验证后回滚）", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE qt_app`;
        const id = `${TAG}-GRANT-CHECK`;
        await tx.bankImportBatch.create({ data: { id, importedById: "system-test", totalRows: 1, successCount: 1 } });
        const found = await tx.bankImportBatch.findUnique({ where: { id } });
        expect(found?.successCount).toBe(1);
        throw new Error("__ROLLBACK_GRANT_TEST__");
      }),
    ).rejects.toThrow("__ROLLBACK_GRANT_TEST__");
    const persisted = await prisma.bankImportBatch.findUnique({ where: { id: `${TAG}-GRANT-CHECK` } });
    expect(persisted).toBeNull();
  });
  it("模板下载权限与导入一致（SALES 拒绝，FINANCE 返回合法 xlsx 缓冲）", async () => {
    const { financeUser: fin, salesUser: sal } = await actors();
    await expect(getBankImportTemplate(sal)).rejects.toMatchObject({ status: 403 });
    const buf = await getBankImportTemplate(fin);
    expect(buf.length).toBeGreaterThan(100);
  });
  it("导入返回值 direction/currency/accountNo 在列表中可见（listBankTransactions 支持 direction 过滤）", async () => {
    const { financeUser: fin } = await actors();
    const ref = `${TAG}-DIR-LIST`;
    const r = await importBankTransactions(fin, [{ 流水号: ref, 交易日期: "2026-08-20", 金额: "-66", 币种: "cny", 本方账号: "OWN-1" }], { accountNo: "OWN-1" });
    batchIds.push(r.batchId);
    expect(r.success).toBe(1);
    const listed = await listBankTransactions(fin, {
      page: 1, pageSize: 20, direction: "OUT", keyword: ref,
    });
    expect(listed.total).toBe(1);
    expect(listed.list[0]).toMatchObject({ direction: "OUT", amount: expect.anything(), currency: "CNY", accountNo: "OWN-1" });
    expect(Number(listed.list[0]!.amount)).toBe(66);
    expect(parseBankTransactionRow({ 流水号: ref, 交易日期: "2026-08-20", 金额: "-66" }, 2).direction).toBe("OUT");
  });
  it("超 JS 安全整数但符合 Decimal(18,2) 的金额按精确字符串写库不丢分毫", async () => {
    const { financeUser: fin } = await actors();
    const exactStr = "9007199254740993.00";
    expect(Number(exactStr).toFixed(2)).not.toBe(exactStr); // 证明若经 JS Number 中转就会丢精度
    const r = await importBankTransactions(fin, [{ 流水号: `${TAG}-BIGINT`, 交易日期: "2026-08-20", 金额: exactStr }]);
    batchIds.push(r.batchId);
    expect(r.success).toBe(1);
    const row = await prisma.bankTransaction.findFirst({ where: { bankRefNo: `${TAG}-BIGINT` } });
    expect(row?.amount.toFixed(2)).toBe(exactStr);
  });
  it("存量批次聚合回填 SQL 幂等（事务内验证 LEGACY 字段与 ON CONFLICT DO NOTHING 后回滚）", async () => {
    const batchId = `${TAG}-BACKFILL-BATCH`;
    const base = {
      bankRefNo: `${TAG}-BF`,
      amount: new Prisma.Decimal(50),
      currency: "CNY",
      direction: "IN",
      accountNo: "",
      importBatchId: batchId,
    };
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.bankTransaction.create({ data: { ...base, bankRefNo: `${base.bankRefNo}-1`, transactionDate: new Date("2026-08-20T00:00:00Z"), importedById: "importer-first", importedAt: new Date("2026-08-20T01:00:00Z") } });
        await tx.bankTransaction.create({ data: { ...base, bankRefNo: `${base.bankRefNo}-2`, transactionDate: new Date("2026-08-20T00:00:00Z"), importedById: "importer-second", importedAt: new Date("2026-08-20T02:00:00Z") } });
        await tx.bankTransaction.create({ data: { ...base, bankRefNo: `${base.bankRefNo}-3`, transactionDate: new Date("2026-08-20T00:00:00Z"), importedById: "importer-third", importedAt: new Date("2026-08-20T03:00:00Z") } });
        const runBackfill = () => tx.$executeRaw`
          INSERT INTO "BankImportBatch"
            ("id", "fileName", "sourceType", "accountNo", "totalRows", "successCount", "skippedCount", "failedCount", "importedById", "createdAt")
          SELECT "importBatchId", NULL, 'LEGACY', NULL, COUNT(*)::INTEGER, COUNT(*)::INTEGER, 0, 0,
                 (array_agg("importedById" ORDER BY "importedAt"))[1], MIN("importedAt")
          FROM "BankTransaction"
          WHERE "importBatchId" = ${batchId}
          GROUP BY "importBatchId"
          ON CONFLICT ("id") DO NOTHING
        `;
        expect(await runBackfill()).toBe(1);
        const b = await tx.bankImportBatch.findUniqueOrThrow({ where: { id: batchId } });
        expect(b).toMatchObject({ sourceType: "LEGACY", totalRows: 3, successCount: 3, skippedCount: 0, failedCount: 0, importedById: "importer-first" });
        expect(b.createdAt.getTime()).toBe(new Date("2026-08-20T01:00:00Z").getTime());
        expect(await runBackfill()).toBe(0);
        expect(await tx.bankImportBatch.count({ where: { id: batchId } })).toBe(1);
        throw new Error("__ROLLBACK_BACKFILL_TEST__");
      }),
    ).rejects.toThrow("__ROLLBACK_BACKFILL_TEST__");
    expect(await prisma.bankImportBatch.findUnique({ where: { id: batchId } })).toBeNull();
  });
});
