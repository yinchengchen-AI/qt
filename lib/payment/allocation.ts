/**
 * 多票分摊的客户端安全整数分工具（零 import，不引入 @prisma/client 或 server 单例）。
 * 页面实时合计/禁用保存用整数分运算；服务端 Decimal 分摊真源在 server/services/payment/allocation.ts。
 */
export const ALLOCATION_TOLERANCE_CENTS = 1;

export function isPositiveAllocationInvoiceAmount(value: string | number): boolean {
  return Number(value) > 0;
}

export function parseMoneyCents(value: string | number): number | null {
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [wholeRaw, fracRaw = ""] = text.split(".");
  const whole = Number(wholeRaw);
  const frac = Number(fracRaw.padEnd(2, "0"));
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  const cents = whole * 100 + frac;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 任一元素非法时返回 NaN，让调用方明确判无效而不是把坏行静默当 0。 */
export function sumAllocationCents(values: readonly (string | number)[]): number {
  let sum = 0;
  for (const value of values) {
    const cents = parseMoneyCents(value);
    if (cents === null) return Number.NaN;
    sum += cents;
  }
  return sum;
}

export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}`;
}

export type AllocationDraftRowInput = {
  invoiceId?: string | null;
  amount?: string | number | null;
};

export type AllocationDraftValidation = {
  valid: boolean;
  duplicateIds: string[];
  totalCents: number;
  paymentCents: number;
  remainingCents: number;
  reasons: string[];
};

export function validateAllocationDraftRows(
  rows: readonly AllocationDraftRowInput[],
  paymentAmount: string | number,
  toleranceCents: number = ALLOCATION_TOLERANCE_CENTS,
): AllocationDraftValidation {
  const paymentCents = parseMoneyCents(paymentAmount) ?? 0;
  const reasons = new Set<string>();
  const seen = new Map<string, number>();
  let totalCents = 0;
  for (const row of rows) {
    const invoiceId = row.invoiceId?.trim() ?? "";
    if (!invoiceId) {
      reasons.add("请选择分摊发票");
    } else {
      seen.set(invoiceId, (seen.get(invoiceId) ?? 0) + 1);
    }
    const cents = row.amount === undefined || row.amount === null ? null : parseMoneyCents(row.amount);
    if (cents === null || cents <= 0) {
      reasons.add("每行分摊金额须大于 0 且最多两位小数");
    } else {
      totalCents += cents;
    }
  }
  const duplicateIds = [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  if (duplicateIds.length > 0) reasons.add("同一发票不能重复添加分摊行");
  if (totalCents > paymentCents + toleranceCents) reasons.add("分摊合计不能超过回款金额（容差 ¥0.01）");
  return {
    valid: reasons.size === 0,
    duplicateIds,
    totalCents,
    paymentCents,
    remainingCents: paymentCents - totalCents,
    reasons: [...reasons],
  };
}
