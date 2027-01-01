import { describe, expect, it } from "vitest";
import * as rec from "@/server/services/reconciliation";
import { bankTransactionListQuerySchema, discrepancyListQuerySchema, matchActionSchema } from "@/lib/validators/reconciliation";
type ScoreFn = (
  tx: Record<string, unknown>,
  payment: Record<string, unknown>,
) => { score: number; reasons: string[] };
function getScoreFn(): ScoreFn {
  const fn = (rec as unknown as Record<string, ScoreFn | undefined>).scoreCandidate;
  expect(typeof fn).toBe("function");
  return fn!;
}
const baseTx = {
  bankRefNo: "BANK-REF-001",
  transactionDate: new Date("2026-08-20T02:00:00.000Z"),
  amount: 10000,
  counterpartyName: "杭州测试科技有限公司",
  counterpartyAccount: "6222000011112222",
  summary: "合同款 INV001",
  purpose: "",
};
const basePayment = {
  paymentNo: "PAY-001",
  amount: 10000,
  receivedAt: new Date("2026-08-20T02:00:00.000Z"),
  invoice: { invoiceNo: "INV001" },
  contract: { contractNo: "HT001", customerName: "杭州测试科技有限公司" },
  customer: { name: "杭州测试科技有限公司" },
};
describe("对账候选评分纯规则", () => {
  it("金额+日期+客户名精确满分恰为 100，不再加虚假的历史模式 +3 分", () => {
    const score = getScoreFn();
    const r = score(baseTx, basePayment);
    expect(r.score).toBe(100);
    expect(r.reasons).not.toContain("历史客户交易模式");
  });
  it("1-2 字短子串不触发 0.9 高度相似（客户名称高度匹配）", () => {
    const score = getScoreFn();
    const r = score({ ...baseTx, counterpartyName: "科技", summary: "", counterpartyAccount: null }, basePayment);
    expect(r.reasons).not.toContain("客户名称高度匹配");
    expect(r.score).toBeLessThan(85);
  });
});
describe("对账并发唯一冲突识别与搜索列契约", () => {
  it("isActivePaymentOccupancyConflict 只识别活跃回款占用部分唯一索引冲突", async () => {
    const mod = await import("@/server/services/reconciliation/constraints");
    const fn = mod.isActivePaymentOccupancyConflict;
    expect(fn({ code: "P2002", meta: { target: ["paymentId"] } })).toBe(true);
    expect(fn({ code: "P2002", meta: { driverAdapterError: { cause: { constraint: { fields: ['"paymentId"'] } } } } })).toBe(true);
    expect(fn({ code: "P2002", meta: { target: "BankTransaction_active_payment_uidx" } })).toBe(true);
    expect(fn({ code: "P2002", message: "Unique constraint failed on BankTransaction_active_payment_uidx" })).toBe(true);
    expect(fn({ code: "P2002", meta: { target: ["bankRefNo"] } })).toBe(false);
    expect(fn({ code: "P2002", meta: { target: ["invoiceNo"] } })).toBe(false);
    expect(fn({ code: "P2003", meta: { target: ["paymentId"] } })).toBe(false);
  });
  it("对账搜索专用列的字段名均能被列表 Zod schema 接收且不重名", async () => {
    const mod = await import("@/lib/reconciliation/search-columns");
    const cols = mod.RECONCILIATION_SEARCH_ONLY_COLUMNS as Array<Record<string, unknown>>;
    expect(cols.length).toBeGreaterThanOrEqual(3);
    const keys = new Set<string>(Object.keys(bankTransactionListQuerySchema.shape));
    const names = cols.map((c) => String(c.name ?? c.key ?? c.dataIndex));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(keys.has(name)).toBe(true);
    expect(names).toEqual(expect.arrayContaining(["keyword", "matchStatus", "direction"]));
  });
  it("列表与差异 query 的枚举参数由 Zod 拒绝非法值", () => {
    expect(bankTransactionListQuerySchema.safeParse({ matchStatus: "BOGUS" }).success).toBe(false);
    expect(bankTransactionListQuerySchema.safeParse({ direction: "SIDEWAYS" }).success).toBe(false);
    expect(bankTransactionListQuerySchema.safeParse({ minAmount: -5 }).success).toBe(false);
    expect(discrepancyListQuerySchema.safeParse({ status: "BAD" }).success).toBe(false);
    expect(discrepancyListQuerySchema.safeParse({ severity: "BAD" }).success).toBe(false);
    expect(discrepancyListQuerySchema.safeParse({ status: "OPEN", severity: "CRITICAL" }).success).toBe(true);
    expect(matchActionSchema.safeParse({ action: "unignore" }).success).toBe(true);
    expect(matchActionSchema.safeParse({ action: "bogus" }).success).toBe(false);
  });
  it("isRetryableSerializationError 识别 P2034、driverAdapter 40001/40P01 及非 Prisma 包装错误", async () => {
    const mod = await import("@/server/services/reconciliation/constraints");
    const fn = mod.isRetryableSerializationError;
    expect(fn({ code: "P2034" })).toBe(true);
    expect(fn({ code: "P2010", meta: { driverAdapterError: { cause: { code: "40001", message: "could not serialize access due to concurrent update" } } } })).toBe(true);
    expect(fn({ code: "40001", message: "could not serialize access due to concurrent update" })).toBe(true);
    expect(fn(new Error("deadlock detected"))).toBe(true);
    expect(fn({ code: "P2002" })).toBe(false);
    expect(fn(new Error("some validation error"))).toBe(false);
  });
});
