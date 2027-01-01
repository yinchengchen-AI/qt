/**
 * 多票分摊写服务与生命周期联动（权限硬门 + 全局锁顺序 + Serializable 重试 + 同事务审计与计划同步）。
 * 本文件不 import server/services/payment/index.ts，避免与 re-export 形成循环依赖。
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { audit } from "@/server/audit";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { isRetryableSerializationError } from "@/server/services/reconciliation/constraints";
import {
  assertInvoicePaidLimitInTx,
  collectSortedInvoiceIds,
  lockInvoicesSortedForUpdate,
} from "./allocation";
import { syncAutoPlannedPaymentsForInvoice } from "./planned-sync";
const EDITABLE_STATUSES = new Set(["CONFIRMED", "RECONCILED"]);
const MAX_ALLOC_ROWS = 100;
const TX_RETRY = 3;
class AllocationLockSetChangedError extends Error {}
export type ReplaceAllocationInput = {
  invoiceId: string;
  amount: string | number | Prisma.Decimal;
};
export type ReplaceAllocationResult = {
  paymentId: string;
  invoiceId: string | null;
  allocations: Array<{ invoiceId: string; amount: string }>;
  unallocatedAmount: string;
};
function normalizeDomainRows(input: readonly ReplaceAllocationInput[]): Array<{ invoiceId: string; amount: Prisma.Decimal; amountText: string }> {
  if (!Array.isArray(input) || input.length > MAX_ALLOC_ROWS) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `分摊明细最多 ${MAX_ALLOC_ROWS} 行`, 422);
  }
  const seen = new Set<string>();
  return input.map((row) => {
    const invoiceId = typeof row?.invoiceId === "string" ? row.invoiceId.trim() : "";
    if (!invoiceId || invoiceId.length > 64) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "分摊发票 ID 无效", 422);
    }
    if (seen.has(invoiceId)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "同一发票不能重复出现在分摊明细中", 422);
    }
    seen.add(invoiceId);
    let dec: Prisma.Decimal;
    try {
      if (typeof row.amount === "string" && row.amount.trim() === "") throw new Error("empty");
      dec = row.amount instanceof Prisma.Decimal ? row.amount : new Prisma.Decimal(String(row.amount).trim());
    } catch {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "分摊金额必须是有效数字", 422);
    }
    if (!dec.isFinite() || !dec.greaterThan(0)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "每行分摊金额必须大于 0", 422);
    }
    if (dec.decimalPlaces() > 2) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "每行分摊金额最多保留两位小数", 422);
    }
    return { invoiceId, amount: dec, amountText: dec.toDecimalPlaces(2).toFixed(2) };
  });
}
/** 在已持有 Contract → Invoice 锁的事务内按排序发票逐张同步系统预建计划，避免死锁与遗漏 invoiceId=null 的多票回款。 */
export async function syncPaymentPlansForInvoiceIdsInTx(
  tx: Prisma.TransactionClient,
  invoiceIds: readonly string[],
  actorId: string,
): Promise<void> {
  for (const invoiceId of collectSortedInvoiceIds(invoiceIds)) {
    await syncAutoPlannedPaymentsForInvoice(tx, invoiceId, actorId);
  }
}
/**
 * 回款离开实收池时同事务清空其全部分摊（保留 Payment.invoiceId 作未来重确认默认回退挂票），
 * 并对旧分摊票 ∪ 原 invoiceId 全部触发计划同步。
 */
export async function clearPaymentAllocationsAndSyncPlansInTx(
  tx: Prisma.TransactionClient,
  paymentId: string,
  fallbackInvoiceId: string | null,
  actorId: string,
): Promise<string[]> {
  const oldRows = await tx.paymentAllocation.findMany({
    where: { paymentId },
    select: { invoiceId: true },
  });
  if (oldRows.length > 0) {
    await tx.paymentAllocation.deleteMany({ where: { paymentId } });
  }
  const affected = collectSortedInvoiceIds([fallbackInvoiceId], oldRows.map((r) => r.invoiceId));
  await syncPaymentPlansForInvoiceIdsInTx(tx, affected, actorId);
  return affected;
}
export async function replacePaymentAllocations(
  user: SessionUser,
  paymentId: string,
  allocations: readonly ReplaceAllocationInput[],
): Promise<ReplaceAllocationResult> {
  requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.UPDATE);
  if (user.roleCode !== "ADMIN" && user.roleCode !== "FINANCE") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅财务或管理员可编辑发票分摊", 403);
  }
  const targetRows = normalizeDomainRows(allocations);
  const targetIds = targetRows.map((r) => r.invoiceId);
  for (let attempt = 1; attempt <= TX_RETRY; attempt += 1) {
    const pre = await prisma.payment.findFirst({
      where: { id: paymentId },
      select: { id: true, contractId: true },
    });
    if (!pre) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款不存在", 404);
    try {
      return await runWithKickScope(() => prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Contract" WHERE "id" = ${pre.contractId} FOR UPDATE`;
        const contract = await tx.contract.findUnique({
          where: { id: pre.contractId },
          select: { id: true, deletedAt: true },
        });
        if (!contract || contract.deletedAt) {
          throw new ApiError(ERROR_CODES.NOT_FOUND, "回款所属合同不存在或已删除", 404);
        }
        const prePayment = await tx.payment.findUnique({
          where: { id: paymentId },
          select: { id: true, invoiceId: true, contractId: true },
        });
        if (!prePayment) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款不存在", 404);
        if (prePayment.contractId !== pre.contractId) {
          throw new AllocationLockSetChangedError("合同归属在锁前发生变化");
        }
        const preAllocIds = (await tx.paymentAllocation.findMany({
          where: { paymentId },
          select: { invoiceId: true },
        })).map((r) => r.invoiceId);
        const lockInvoiceIds = collectSortedInvoiceIds([prePayment.invoiceId], preAllocIds, targetIds);
        await lockInvoicesSortedForUpdate(tx, lockInvoiceIds);
        await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`;
        const current = await tx.payment.findUnique({ where: { id: paymentId } });
        if (!current) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款不存在", 404);
        const oldAllocRows = await tx.paymentAllocation.findMany({
          where: { paymentId },
          select: { id: true, invoiceId: true, amount: true },
          orderBy: [{ invoiceId: "asc" }, { id: "asc" }],
        });
        const lockedSet = new Set(lockInvoiceIds);
        const affectedIds = collectSortedInvoiceIds(
          [current.invoiceId],
          oldAllocRows.map((r) => r.invoiceId),
          targetIds,
        );
        if (affectedIds.some((id) => !lockedSet.has(id))) {
          throw new AllocationLockSetChangedError("锁后发现新的分摊发票并集");
        }
        if (current.deletedAt !== null || !EDITABLE_STATUSES.has(current.status)) {
          throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅已确认或对账且未删除的回款可编辑发票分摊", 422);
        }
        const sumTarget = targetRows.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
        if (sumTarget.greaterThan(current.amount.plus(MONEY_TOLERANCE))) {
          throw new ApiError(
            ERROR_CODES.VALIDATION_FAILED,
            `分摊合计 ¥${sumTarget.toFixed(2)} 不能超过回款金额 ¥${current.amount.toFixed(2)}（容差 ¥0.01）`,
            422,
          );
        }
        const invoiceRows = affectedIds.length
          ? await tx.invoice.findMany({
              where: { id: { in: affectedIds } },
              select: { id: true, contractId: true, status: true, amount: true, deletedAt: true },
            })
          : [];
        const invoiceById = new Map(invoiceRows.map((inv) => [inv.id, inv] as const));
        for (const row of targetRows) {
          const inv = invoiceById.get(row.invoiceId);
          if (!inv || inv.deletedAt !== null) {
            throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `分摊目标发票 ${row.invoiceId} 不存在或已删除`, 422);
          }
          if (inv.contractId !== current.contractId) {
            throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "分摊发票必须与回款属于同一合同（不支持跨合同分摊）", 422);
          }
          if (inv.status !== "ISSUED") {
            throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅已开票（ISSUED）状态的发票可参与回款分摊", 422);
          }
        }
        // 精确不变量：新 allocations 非空时本回款贡献只来自这些行；空时 invoiceId 同步置 null，回退也贡献 0。
        const newInvoiceId = targetRows.length === 1 ? targetRows[0]!.invoiceId : null;
        await assertInvoicePaidLimitInTx(tx, {
          excludePaymentId: paymentId,
          proposed: {
            invoiceId: newInvoiceId,
            amount: current.amount,
            allocations: targetRows.map((r) => ({ invoiceId: r.invoiceId, amount: r.amount })),
          },
          invoiceIdsToCheck: affectedIds,
        });
        await tx.paymentAllocation.deleteMany({ where: { paymentId } });
        if (targetRows.length > 0) {
          const now = new Date();
          await tx.paymentAllocation.createMany({
            data: targetRows.map((row) => ({
              id: randomUUID(),
              paymentId,
              invoiceId: row.invoiceId,
              amount: row.amount,
              createdById: user.id,
              createdAt: now,
              updatedAt: now,
            })),
          });
        }
        await tx.payment.update({
          where: { id: paymentId },
          data: { invoiceId: newInvoiceId, updatedById: user.id },
        });
        await syncPaymentPlansForInvoiceIdsInTx(tx, affectedIds, user.id);
        const resultPayload: ReplaceAllocationResult = {
          paymentId,
          invoiceId: newInvoiceId,
          allocations: targetRows.map((r) => ({ invoiceId: r.invoiceId, amount: r.amountText })),
          unallocatedAmount: current.amount.minus(sumTarget).toDecimalPlaces(2).toFixed(2),
        };
        await audit(tx, {
          actorId: user.id,
          action: "PAYMENT_ALLOCATIONS_UPDATE",
          entity: "Payment",
          entityId: paymentId,
          before: {
            invoiceId: current.invoiceId,
            allocations: oldAllocRows.map((r) => ({ invoiceId: r.invoiceId, amount: r.amount.toFixed(2) })),
          },
          after: {
            invoiceId: resultPayload.invoiceId,
            allocations: resultPayload.allocations,
            unallocatedAmount: resultPayload.unallocatedAmount,
          },
        });
        return resultPayload;
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15_000,
        maxWait: 10_000,
      }));
    } catch (e) {
      const retryable = e instanceof AllocationLockSetChangedError || isRetryableSerializationError(e);
      if (retryable && attempt < TX_RETRY) continue;
      if (retryable) {
        throw new ApiError(ERROR_CODES.CONFLICT, "并发修改发票分摊冲突，请稍后重试", 409);
      }
      throw e;
    }
  }
  throw new ApiError(ERROR_CODES.CONFLICT, "并发修改发票分摊冲突，请稍后重试", 409);
}
