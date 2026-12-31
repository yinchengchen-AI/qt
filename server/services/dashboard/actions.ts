import { Prisma } from "@prisma/client";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { isNoInvoiceOverdue } from "@/server/services/contract/linkage-checks";

const DAY_MS = 86_400_000;
const EXPIRING_WINDOW_DAYS = 7;

export type ContractActionCategory = "contract-overdue" | "contract-expiring" | "contract-uninvoiced";

export type ContractActionSource = {
  id: string;
  startDate: Date;
  endDate: Date | null;
  totalAmount: Prisma.Decimal.Value;
  invoicedAmount: Prisma.Decimal.Value;
};

/**
 * 合同类行动项互斥归类（优先级：逾期未完结 > 7 天内到期 > 超期未有效开票）。
 * 已续签源合同不产生逾期/临期续约类待办；未有效开票按在线配置天数与净开票额 <= 0.01 判定。
 */
export function classifyContractActionCategory(
  source: ContractActionSource,
  renewedSourceIds: ReadonlySet<string>,
  noInvoiceDays: number,
  now: Date
): ContractActionCategory | null {
  const renewed = renewedSourceIds.has(source.id);
  if (!renewed && source.endDate && source.endDate.getTime() < now.getTime()) {
    return "contract-overdue";
  }
  const in7Days = now.getTime() + EXPIRING_WINDOW_DAYS * DAY_MS;
  if (!renewed && source.endDate && source.endDate.getTime() >= now.getTime() && source.endDate.getTime() <= in7Days) {
    return "contract-expiring";
  }
  const netInvoiced = new Prisma.Decimal(source.invoicedAmount);
  const hasEffectiveInvoice = netInvoiced.greaterThan(MONEY_TOLERANCE);
  if (isNoInvoiceOverdue({ status: "ACTIVE", startDate: source.startDate }, hasEffectiveInvoice, now, noInvoiceDays)) {
    return "contract-uninvoiced";
  }
  return null;
}

export function filterContractActionRows<T extends ContractActionSource>(
  rows: readonly T[],
  category: ContractActionCategory,
  renewedSourceIds: ReadonlySet<string>,
  noInvoiceDays: number,
  now: Date
): T[] {
  return rows.filter((row) => classifyContractActionCategory(row, renewedSourceIds, noInvoiceDays, now) === category);
}
