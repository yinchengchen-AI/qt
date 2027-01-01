import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { calculateAgingForDate, sumContributionsAt, type DatedAgingContribution } from "@/lib/invoice/aging-calc";
import { getOpenAgingExcludedIssues } from "@/server/services/invoice/data-quality";
import {
  forEachEffectivePaymentContribution,
  PAID_PAYMENT_STATUSES,
  paymentPaidCutoffWhere,
} from "@/server/services/payment/allocation";

export type AgingBatchDate = {
  key: string;
  asOf: Date;
  asOfEnd?: Date;
};

/** 一次取数后计算多个业务日/基准；回款按首次确认时点进入各日有效已收。 */
export async function calculateAgingBatch(input: {
  bases: ReadonlyArray<"issue" | "due">;
  dates: readonly AgingBatchDate[];
  scopeWhere?: Prisma.InvoiceWhereInput;
}) {
  if (input.bases.length === 0 || input.dates.length === 0) return [];
  const invoices = await prisma.invoice.findMany({
    where: {
      deletedAt: null,
      status: "ISSUED",
      ...(input.scopeWhere ?? {}),
    },
    select: { id: true, amount: true, actualIssueDate: true, dueDate: true },
  });
  const invoiceIds = invoices.map((invoice) => invoice.id);
  const maxAsOfEnd = new Date(Math.max(...input.dates.map((date) => (date.asOfEnd ?? date.asOf).getTime())));
  const [dqCodesByInvoice, payments] = await Promise.all([
    getOpenAgingExcludedIssues(invoiceIds),
    invoiceIds.length > 0
      ? prisma.payment.findMany({
          where: {
            status: { in: [...PAID_PAYMENT_STATUSES] },
            deletedAt: null,
            AND: [paymentPaidCutoffWhere(maxAsOfEnd)],
            OR: [
              { invoiceId: { in: invoiceIds } },
              { allocations: { some: { invoiceId: { in: invoiceIds } } } },
            ],
          },
          select: {
            invoiceId: true,
            amount: true,
            confirmedAt: true,
            receivedAt: true,
            allocations: { select: { invoiceId: true, amount: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const invoiceIdSet = new Set(invoiceIds);
  const contributionIndex = new Map<string, DatedAgingContribution[]>();
  for (const payment of payments) {
    const at = (payment.confirmedAt ?? payment.receivedAt).getTime();
    forEachEffectivePaymentContribution(payment, (invoiceId, amount) => {
      // 过滤发生在整笔回款的分摊/回退模式决定之后，且嵌套 allocations 从未过滤。
      if (!invoiceIdSet.has(invoiceId)) return;
      const rows = contributionIndex.get(invoiceId) ?? [];
      rows.push({ at, amount });
      contributionIndex.set(invoiceId, rows);
    });
  }

  return input.dates.flatMap((date) => {
    const asOfEnd = date.asOfEnd ?? date.asOf;
    const paidByInvoice = sumContributionsAt(contributionIndex, invoiceIds, asOfEnd);
    return input.bases.map((basis) => ({
      key: date.key,
      basis,
      ...calculateAgingForDate({
        basis,
        asOf: date.asOf,
        asOfEnd,
        invoices,
        paidByInvoice,
        dqCodesByInvoice,
      }),
    }));
  });
}
