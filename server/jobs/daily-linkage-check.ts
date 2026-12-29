// 联动补盲检查: 判定口径与详情页预警同源, 发送走可配置冷却(默认 14 天) + 关键变化触发。
// A 超期未开票: 仅负责人; B 开票-回款偏差: 负责人 + ACTIVE FINANCE, 缺口比例跨档才提前重发。
import { Prisma } from "@prisma/client";
import { emit } from "@/server/events/bus";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { isNoInvoiceOverdue, isInvoicePaymentGap } from "@/server/services/contract/linkage-checks";
import { flushPendingKicks } from "@/server/notifications/hub";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import type { JobResult } from "./runner";
import {
  REMINDER_LOOKBACK_MS,
  buildCooldownEntityKey,
  buildLastSentMap,
  shouldSendWithCooldown,
  withJobLock
} from "./notification-cooldown";

const DAY_MS = 86_400_000;
const TYPES = ["LINKAGE_NO_INVOICE", "LINKAGE_INVOICE_PAYMENT_GAP"] as const;

export function gapRatioFingerprint(invoiced: Prisma.Decimal.Value, paid: Prisma.Decimal.Value): string {
  const inv = new Prisma.Decimal(invoiced);
  const paidD = new Prisma.Decimal(paid);
  const ratioPct = inv.greaterThan(0) ? paidD.mul(0).plus(inv.minus(paidD)).div(inv).mul(100) : new Prisma.Decimal(0);
  if (ratioPct.greaterThan(60)) return "P60_PLUS";
  if (ratioPct.greaterThan(40)) return "P40_60";
  return "P20_40";
}

export async function runDailyLinkageCheck(now = new Date()): Promise<JobResult> {
  const t0 = Date.now();
  await ensureConfigFresh();
  const noInvoiceDays = getConfig<number>("linkage.noInvoiceDays");
  const gapDays = getConfig<number>("linkage.invoicePaymentGapDays");
  const cooldownMs = getConfig<number>("reminder.cooldownDays") * DAY_MS;
  const noInvoiceCutoff = new Date(now.getTime() - noInvoiceDays * DAY_MS);

  const outcome = await withJobLock("qt-job:daily-linkage-check", async (tx) => {
    const contracts = await tx.contract.findMany({
      where: { status: "ACTIVE", deletedAt: null },
      select: { id: true, contractNo: true, customerName: true, startDate: true, status: true, ownerUserId: true }
    });
    if (contracts.length === 0) return { scanned: 0, created: 0 };
    const ids = contracts.map((c) => c.id);

    const [invoicedAgg, paidAgg] = await Promise.all([
      tx.invoice.groupBy({
        by: ["contractId"],
        where: { contractId: { in: ids }, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }, deletedAt: null },
        _sum: { amount: true },
        _max: { actualIssueDate: true }
      }),
      tx.payment.groupBy({
        by: ["contractId"],
        where: { contractId: { in: ids }, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
        _sum: { amount: true }
      })
    ]);
    const invoicedByContract = new Map(
      invoicedAgg.map((i) => [i.contractId, { amount: new Prisma.Decimal(i._sum.amount?.toString() ?? "0"), latest: i._max.actualIssueDate }])
    );
    const paidByContract = new Map(
      paidAgg.map((p) => [p.contractId, new Prisma.Decimal(p._sum.amount?.toString() ?? "0")])
    );

    const recentMessages = await tx.message.findMany({
      where: {
        type: { in: [...TYPES] },
        createdAt: { gte: new Date(now.getTime() - Math.max(REMINDER_LOOKBACK_MS, cooldownMs + DAY_MS)) }
      },
      select: { type: true, receiverUserId: true, link: true, entityKey: true, createdAt: true }
    });
    const lastByType = new Map<string, ReturnType<typeof buildLastSentMap>>(
      TYPES.map((type) => [type, buildLastSentMap(recentMessages.filter((m) => m.type === type))])
    );

    const finance = await tx.user.findMany({
      where: { role: { code: "FINANCE" }, deletedAt: null, status: "ACTIVE", isSystem: false },
      select: { id: true }
    });
    const financeIds = finance.map((f) => f.id);
    let created = 0;

    for (const c of contracts) {
      const invoiced = invoicedByContract.get(c.id);
      const hasIssuedInvoice = Boolean(invoiced && invoiced.amount.greaterThan(0));
      const lastMapNoInvoice = lastByType.get("LINKAGE_NO_INVOICE")!;
      const lastMapGap = lastByType.get("LINKAGE_INVOICE_PAYMENT_GAP")!;

      const wantsNoInvoice =
        c.startDate.getTime() <= noInvoiceCutoff.getTime() && isNoInvoiceOverdue(c, hasIssuedInvoice, now, noInvoiceDays);
      if (wantsNoInvoice) {
        const fingerprint = "NO_INVOICE_BASE";
        const receivers = [c.ownerUserId].filter((uid) => {
          const last = lastMapNoInvoice.get(`${c.id}|${uid}`);
          const effectiveLast = last && /^\d{4}-\d{2}-\d{2}$/.test(last.fingerprint) ? { ...last, fingerprint } : last;
          return shouldSendWithCooldown(effectiveLast, fingerprint, now, cooldownMs);
        });
        if (receivers.length > 0) {
          const daysSinceStart = Math.floor((now.getTime() - c.startDate.getTime()) / DAY_MS);
          try {
            const sent = await emit(tx, {
              type: "LINKAGE_NO_INVOICE",
              payload: { contractId: c.id, contractNo: c.contractNo, customerName: c.customerName, daysSinceStart },
              entityKey: buildCooldownEntityKey("LINKAGE_NO_INVOICE", c.id, now, fingerprint),
              receivers
            });
            if (sent > 0) created++;
          } catch (e) {
            if ((e as { code?: string })?.code !== "P2003") throw e;
          }
        }
      }

      const paid = paidByContract.get(c.id) ?? new Prisma.Decimal(0);
      if (isInvoicePaymentGap({
        status: c.status,
        invoicedAmount: invoiced?.amount ?? 0,
        paidAmount: paid,
        latestInvoiceDate: invoiced?.latest ?? null
      }, now, gapDays)) {
        const fingerprint = gapRatioFingerprint(invoiced!.amount, paid);
        const receivers = Array.from(new Set([c.ownerUserId, ...financeIds])).filter((uid) => {
          const last = lastMapGap.get(`${c.id}|${uid}`);
          const effectiveLast = last && /^\d{4}-\d{2}-\d{2}$/.test(last.fingerprint) ? { ...last, fingerprint } : last;
          return shouldSendWithCooldown(effectiveLast, fingerprint, now, cooldownMs);
        });
        if (receivers.length > 0) {
          const inv = invoiced!.amount;
          const gap = inv.minus(paid);
          try {
            const sent = await emit(tx, {
              type: "LINKAGE_INVOICE_PAYMENT_GAP",
              payload: {
                contractId: c.id,
                contractNo: c.contractNo,
                customerName: c.customerName,
                invoicedAmount: inv.toFixed(2),
                paidAmount: paid.toFixed(2),
                gapAmount: gap.toFixed(2),
                gapRatio: gap.div(inv).mul(100).toFixed(1)
              },
              entityKey: buildCooldownEntityKey("LINKAGE_INVOICE_PAYMENT_GAP", c.id, now, fingerprint),
              receivers
            });
            if (sent > 0) created++;
          } catch (e) {
            if ((e as { code?: string })?.code !== "P2003") throw e;
          }
        }
      }
    }

    return { scanned: contracts.length, created };
  });

  flushPendingKicks();
  return {
    job: "daily-linkage-check",
    created: outcome?.created ?? 0,
    scanned: outcome?.scanned ?? 0,
    durationMs: Date.now() - t0
  };
}
