import type { Prisma } from "@prisma/client";
import { audit } from "@/server/audit";

export function computeAutoPlannedTarget(invoiceAmount: number, confirmedPaid: number, otherManualPlanned: number): number {
  if (!Number.isFinite(invoiceAmount) || invoiceAmount <= 0) return 0;
  const target = invoiceAmount - Math.max(0, confirmedPaid) - Math.max(0, otherManualPlanned);
  return Math.max(0, Math.round((target + Number.EPSILON) * 100) / 100);
}

/**
 * 同步发票名下的系统预建 `-PLANNED` 计划，使其与尚未入账的剩余额度一致。
 * 必须在已更新本笔 Payment 状态的同一事务内调用（仅处理 ISSUED 发票）。
 */
export async function syncAutoPlannedPaymentsForInvoice(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  actorId: string
): Promise<void> {
  const inv = await tx.invoice.findFirst({
    where: { id: invoiceId, deletedAt: null },
    select: { id: true, amount: true, status: true }
  });
  if (!inv || inv.status !== "ISSUED") return;

  const payments = await tx.payment.findMany({
    where: { invoiceId, deletedAt: null },
    select: { id: true, amount: true, status: true, paymentNo: true },
    orderBy: { createdAt: "asc" }
  });

  let confirmedSum = 0;
  let manualPlannedSum = 0;
  const autoPlanned = payments.filter((p) => p.status === "PLANNED" && p.paymentNo.endsWith("-PLANNED"));
  for (const p of payments) {
    const amt = Number(p.amount);
    if (p.status === "CONFIRMED" || p.status === "RECONCILED") confirmedSum += amt;
    else if (p.status === "PLANNED" && !p.paymentNo.endsWith("-PLANNED")) manualPlannedSum += amt;
  }

  const target = computeAutoPlannedTarget(Number(inv.amount), confirmedSum, manualPlannedSum);
  for (let i = 0; i < autoPlanned.length; i++) {
    const row = autoPlanned[i]!;
    const nextAmount = i === 0 ? target : 0;
    const nextStatus = nextAmount <= 0 ? "CANCELLED" : "PLANNED";
    if (row.status === nextStatus && Math.abs(Number(row.amount) - nextAmount) < 0.005) continue;
    await tx.payment.update({
      where: { id: row.id },
      data: {
        amount: nextAmount,
        status: nextStatus,
        updatedById: actorId
      }
    });
    await audit(tx, {
      actorId,
      action: nextStatus === "CANCELLED" ? "PAYMENT_PLAN_AUTO_CANCEL" : "PAYMENT_PLAN_AUTO_ADJUST",
      entity: "Payment",
      entityId: row.id,
      before: { amount: Number(row.amount), status: row.status },
      after: { amount: nextAmount, status: nextStatus, invoiceId }
    });
  }
}
