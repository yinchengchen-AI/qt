// 发票"占用合同开票额度"的状态口径 (R-08) — 唯一权威定义。
import { Prisma } from "@prisma/client";
//
// 背景: 此前 invoice/crud.ts、contract/crud.ts 各自硬编码 ["DRAFT","ISSUED","RED_FLUSHED"],
// 漏了 PENDING_FINANCE, 导致发票一旦提交(DRAFT→PENDING_FINANCE)就从额度校验中"隐身",
// 可顺序操作无限超额开票。统一收敛到这里, 所有 R-08 累计校验必须消费此常量。
//
// 口径推演(一张票生命周期内恰好计一次):
//   DRAFT(草稿占额) → PENDING_FINANCE(待审仍占额) → ISSUED(已开占额)
//     → VOIDED(作废, 释放, 不计) / RED_FLUSHED(原票保留 +A, 配套负票 ISSUED −A, 净 0)
//   红冲对净额为 0 自洽; REJECTED(驳回)视同未提交, 不占额。
export const INVOICE_LIMIT_COUNTED_STATUSES = [
  "DRAFT",
  "PENDING_FINANCE",
  "ISSUED",
  "RED_FLUSHED",
] as const;

// "已开票有效金额"展示/判定口径 (区别于上面的额度占用口径)。
// 用于合同已开票列、tryAutoClose 开票足额判断、统计"已开票额/开票率"。
// ISSUED(含红冲负票 −A) + RED_FLUSHED(原票 +A) → 红冲对净 0; DRAFT/PENDING_FINANCE 未实际开具, 不计。
export const INVOICE_ISSUED_AMOUNT_STATUSES = [
  "ISSUED",
  "RED_FLUSHED",
] as const;

/**
 * 新回款「可再登记额度」 = 票面金额 - (已确认/已对账 + 手工在途 PLANNED) 占用，下限 0。
 * 注意：这不是「未收余额」；未收余额只减已确认/已对账实收，不含在途计划。
 */
export function computeRemainingPayableAmount(invoiceAmount: unknown, occupiedPaymentAmount: unknown): number {
  const invoice = new Prisma.Decimal(String(invoiceAmount ?? 0));
  const occupied = new Prisma.Decimal(String(occupiedPaymentAmount ?? 0));
  if (!invoice.isFinite() || !occupied.isFinite()) return 0;
  const remaining = invoice.minus(occupied);
  return (remaining.greaterThan(0) ? remaining : new Prisma.Decimal(0)).toDecimalPlaces(2).toNumber();
}

/** 发票真实未收余额 = 票面金额 - 已确认/已对账实收（不含任何 PLANNED 计划），下限 0。 */
export function computeUnpaidInvoiceAmount(invoiceAmount: unknown, confirmedPaidAmount: unknown): number {
  const invoice = new Prisma.Decimal(String(invoiceAmount ?? 0));
  const paid = new Prisma.Decimal(String(confirmedPaidAmount ?? 0));
  if (!invoice.isFinite() || !paid.isFinite()) return 0;
  const unpaid = invoice.minus(paid);
  return (unpaid.greaterThan(0) ? unpaid : new Prisma.Decimal(0)).toDecimalPlaces(2).toNumber();
}
