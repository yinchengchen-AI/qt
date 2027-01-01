import { Prisma } from "@prisma/client";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { lockPaymentInvoiceScopeInTx } from "./allocation";

const ACTIVE_MATCH_STATUSES = ["AUTO_MATCHED", "CONFIRMED_MATCHED", "MANUAL_MATCHED"] as const;

/** 调用方事务已持有 Payment 行锁后调用：存在活跃匹配银行流水则禁止直接退款。 */
export async function assertPaymentNotMatchedForRefund(tx: Prisma.TransactionClient, paymentId: string): Promise<void> {
  const count = await tx.bankTransaction.count({
    where: { paymentId, deletedAt: null, matchStatus: { in: [...ACTIVE_MATCH_STATUSES] } },
  });
  if (count > 0) {
    throw new ApiError(ERROR_CODES.CONFLICT, "该回款存在有效银行流水匹配，请先在对账中心取消匹配再退款", 409);
  }
}

/**
 * 统一按全局锁顺序（合同 → 发票 → Payment）加行锁后检查银行流水匹配占用。
 * 先持 Payment 行锁再读流水匹配状态，与对账匹配“锁后重读 Payment 状态”互斥，避免并发退款/匹配交叉穿透。
 * 纯 SELECT count 不锁 BankTransaction 行，不会与持 BT 行锁再等待 Payment 锁的解绑事务形成循环死锁。
 */
export async function lockAndAssertRefundableNoMatch(
  tx: Prisma.TransactionClient,
  info: { id: string; contractId: string; invoiceId: string | null },
): Promise<void> {
  await lockPaymentInvoiceScopeInTx(tx, info);
  await assertPaymentNotMatchedForRefund(tx, info.id);
}
