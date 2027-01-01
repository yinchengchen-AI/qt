import { z } from "zod";

// =====================================================
// 银行流水导入
// =====================================================

export const bankTransactionImportSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "至少导入一行数据").max(5000, "单次最多导入 5000 行"),
  accountNo: z.string().trim().max(100).optional(),
  sourceRows: z.array(z.number().int().positive()).max(5000, "sourceRows 长度超限").optional(),
  fileName: z.string().max(255).optional(),
});

export type BankTransactionImportInput = z.infer<typeof bankTransactionImportSchema>;

// =====================================================
// 银行流水查询
// =====================================================

export const bankTransactionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  matchStatus: z.enum(["UNMATCHED", "SUGGESTED", "AUTO_MATCHED", "CONFIRMED_MATCHED", "MANUAL_MATCHED", "IGNORED"]).optional(),
  keyword: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  minAmount: z.coerce.number().finite().nonnegative().optional(),
  maxAmount: z.coerce.number().finite().nonnegative().optional(),
  direction: z.enum(["IN", "OUT"]).optional(),
});

export type BankTransactionListQuery = z.infer<typeof bankTransactionListQuerySchema>;

// =====================================================
// 匹配操作
// =====================================================

export const matchActionSchema = z.object({
  action: z.enum(["auto-match", "confirm-match", "manual-match", "unmatch", "ignore", "unignore"]),
  paymentId: z.string().optional(),
}).superRefine((value, ctx) => {
  if ((value.action === "confirm-match" || value.action === "manual-match") && !value.paymentId) {
    ctx.addIssue({ code: "custom", path: ["paymentId"], message: "请选择要匹配的回款记录" });
  }
});

export type MatchActionInput = z.infer<typeof matchActionSchema>;

export const batchMatchSchema = z.object({
  transactionIds: z.array(z.string()).optional(),
});

export type BatchMatchInput = z.infer<typeof batchMatchSchema>;

// =====================================================
// 差异处理
// =====================================================

export const discrepancyListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["OPEN", "RESOLVED"]).optional(),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
});

export type DiscrepancyListQuery = z.infer<typeof discrepancyListQuerySchema>;

export const resolveDiscrepancySchema = z.object({
  resolution: z.string().min(1, "请填写处理结果").max(1000),
});

export type ResolveDiscrepancyInput = z.infer<typeof resolveDiscrepancySchema>;
