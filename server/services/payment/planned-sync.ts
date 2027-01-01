import type { Prisma } from "@prisma/client";
import { Prisma as PrismaNS } from "@prisma/client";
import { audit } from "@/server/audit";
import { isSystemPlanPayment } from "@/lib/payment/policy";
import { getEffectivePaidForInvoice } from "./allocation";

export function computeAutoPlannedTarget(
  invoiceAmount: PrismaNS.Decimal.Value,
  confirmedPaid: PrismaNS.Decimal.Value,
  otherManualPlanned: PrismaNS.Decimal.Value,
): number {
  const invoice = new PrismaNS.Decimal(invoiceAmount);
  if (!invoice.isFinite() || invoice.lessThanOrEqualTo(0)) return 0;
  const confirmed = PrismaNS.Decimal.max(0, new PrismaNS.Decimal(confirmedPaid));
  const manual = PrismaNS.Decimal.max(0, new PrismaNS.Decimal(otherManualPlanned));
  const target = invoice.minus(confirmed).minus(manual);
  return (target.greaterThan(0) ? target : new PrismaNS.Decimal(0)).toDecimalPlaces(2).toNumber();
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

  const [payments, confirmedSum] = await Promise.all([
    tx.payment.findMany({
      where: { invoiceId, deletedAt: null, status: { in: ["PLANNED", "CANCELLED"] } },
      select: { id: true, amount: true, status: true, paymentNo: true, origin: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    }),
    getEffectivePaidForInvoice(tx, invoiceId),
  ]);
  let manualPlannedSum = new PrismaNS.Decimal(0);
  const autoPlanned = payments.filter((p) =>
    isSystemPlanPayment(p) && (
      p.status === "PLANNED" ||
      (p.status === "CANCELLED" && new PrismaNS.Decimal(p.amount).lessThanOrEqualTo(0))
    )
  );
  for (const p of payments) {
    const amt = new PrismaNS.Decimal(p.amount);
    if (p.status === "PLANNED" && !isSystemPlanPayment(p)) manualPlannedSum = manualPlannedSum.plus(amt);
  }

  const target = computeAutoPlannedTarget(inv.amount, confirmedSum, manualPlannedSum);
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
