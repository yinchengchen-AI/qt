import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { roundMoney2 } from "@/server/services/statistics/receivable-position";
import { activeContractScopeWhere } from "./queries";

export type ActiveContractContextRow = {
  id: string;
  contractNo: string;
  title: string;
  customerName: string;
  startDate: Date;
  endDate: Date | null;
  totalAmount: Prisma.Decimal;
  /** 累计已开票净额（INVOICE_ISSUED_AMOUNT_STATUSES，与合同详情一致） */
  invoicedAmount: Prisma.Decimal;
  /** 累计合同回款（CONFIRMED/RECONCILED，按 contractId，含未挂票预收款） */
  paidAmount: Prisma.Decimal;
};

export type ActiveContractContext = {
  rows: ActiveContractContextRow[];
  renewedSourceIds: Set<string>;
  noInvoiceDays: number;
};

export function sumContextDecimal(
  rows: readonly ActiveContractContextRow[],
  pick: (row: ActiveContractContextRow) => Prisma.Decimal
): number {
  return roundMoney2(rows.reduce((sum, row) => sum.plus(pick(row)), new Prisma.Decimal(0)));
}

/** 一次批量加载范围内 ACTIVE 非 legacy 合同及其累计开票/回款与续签关系，供履约卡与合同钻取共用。 */
export async function loadActiveContractContext(user: SessionUser): Promise<ActiveContractContext> {
  const configPromise = ensureConfigFresh().then(() => getConfig<number>("linkage.noInvoiceDays") ?? 30);
  const contracts = await prisma.contract.findMany({
    where: activeContractScopeWhere(user),
    select: {
      id: true,
      contractNo: true,
      title: true,
      customerName: true,
      startDate: true,
      endDate: true,
      totalAmount: true
    },
    orderBy: [{ signDate: "desc" }, { id: "desc" }]
  });
  const noInvoiceDays = await configPromise;
  const ids = contracts.map((c) => c.id);
  if (ids.length === 0) return { rows: [], renewedSourceIds: new Set(), noInvoiceDays };

  const [invoiceRows, paymentRows, renewalRows] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["contractId"],
      where: {
        contractId: { in: ids },
        status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
        deletedAt: null
      },
      _sum: { amount: true }
    }),
    prisma.payment.groupBy({
      by: ["contractId"],
      where: {
        contractId: { in: ids },
        status: { in: ["CONFIRMED", "RECONCILED"] },
        deletedAt: null
      },
      _sum: { amount: true }
    }),
    prisma.contract.findMany({
      where: { renewedFromId: { in: ids }, deletedAt: null },
      select: { renewedFromId: true }
    })
  ]);

  const invoicedMap = new Map(invoiceRows.map((r) => [r.contractId, new Prisma.Decimal(r._sum.amount ?? 0)]));
  const paidMap = new Map(paymentRows.map((r) => [r.contractId, new Prisma.Decimal(r._sum.amount ?? 0)]));
  const renewedSourceIds = new Set(
    renewalRows.map((r) => r.renewedFromId).filter((id): id is string => Boolean(id))
  );

  return {
    rows: contracts.map((c) => ({
      id: c.id,
      contractNo: c.contractNo,
      title: c.title,
      customerName: c.customerName,
      startDate: c.startDate,
      endDate: c.endDate,
      totalAmount: new Prisma.Decimal(c.totalAmount),
      invoicedAmount: invoicedMap.get(c.id) ?? new Prisma.Decimal(0),
      paidAmount: paidMap.get(c.id) ?? new Prisma.Decimal(0)
    })),
    renewedSourceIds,
    noInvoiceDays
  };
}
