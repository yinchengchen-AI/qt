/**
 * 应收账龄口径需要隔离的数据质量问题。
 * DUPLICATE_INVOICE_NO 只打标不隔离, 因此不在该列表里。
 */
export const DQ_AGING_EXCLUDED_CODES = [
  "PENDING_INVOICE_NO",
  "NO_INVOICE_REQUIRED",
  "INVALID_AGING_DATE",
] as const;

export type AgingExcludedIssueCode = (typeof DQ_AGING_EXCLUDED_CODES)[number];

/** 判断某个 issueCode 是否应被账龄主口径隔离。 */
export function isAgingExcludedIssueCode(code: string): boolean {
  return (DQ_AGING_EXCLUDED_CODES as readonly string[]).includes(code);
}
