import { Prisma } from "@prisma/client";
import { evaluateNoInvoiceStatus } from "@/server/services/contract/linkage-checks";
import { isContractExpiringSoon, isContractPastEnd } from "@/lib/contract/schedule";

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
  if (!renewed && isContractPastEnd(source.endDate, now)) {
    return "contract-overdue";
  }
  if (!renewed && isContractExpiringSoon(source.endDate, now, EXPIRING_WINDOW_DAYS)) {
    return "contract-expiring";
  }
  if (evaluateNoInvoiceStatus({
    startDate: source.startDate,
    netInvoiced: source.invoicedAmount,
    asOf: now,
    thresholdDays: noInvoiceDays,
  }).isOverdue) {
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
