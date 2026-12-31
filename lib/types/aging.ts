export const AGING_BUCKET_KEYS = ["0-30", "31-60", "61-90", "90+"] as const;
export type AgingBucketKey = (typeof AGING_BUCKET_KEYS)[number];
export type AgingBuckets = Record<AgingBucketKey, number>;

/**
 * 时点已开票未收发票余额拆分（固定按到期基准 dueDate ?? actualIssueDate）。
 * 三个分组互斥且完备：逾期(overdue) + 未到期(notDue) + 异常隔离(DQ) = 全部未收(totalOpen)。
 * 不含未挂接发票的预收款；金额单位元，比率均为百分数数值（如 27.67 表示 27.67%）。
 */
export type ReceivablePosition = {
  basisUsed: "due";
  totalOpenAmount: number;
  totalOpenCount: number;
  overdueAmount: number;
  overdueRatio: number;
  overdueInvoiceCount: number;
  notDueAmount: number;
  notDueInvoiceCount: number;
  over90Amount: number;
  over90ShareOfOverdue: number;
  buckets: AgingBuckets;
  dataQualityExcludedAmount: number;
  dataQualityExcludedInvoiceCount: number;
};
