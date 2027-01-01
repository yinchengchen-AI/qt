import { z } from "zod";

const isoDate = z.iso.datetime();

// 到账日不得为未来日期 (create 必填 / confirm 时可选覆盖共用同一口径)
const notFuture = (v: string) => new Date(v).getTime() <= Date.now();
const methodEnum = z.enum(["BANK_TRANSFER", "CHECK", "CASH", "WECHAT", "ALIPAY", "OTHER"]);

export const paymentCreateSchema = z.object({
  contractId: z.string().min(1, "请选择合同"),
  invoiceId: z.string().optional(),
  amount: z
    .number()
    .positive("金额必须大于 0")
    .max(999999999999.99, "金额超出上限")
    // 字符串形式判定, 避免 0.07*100=7.000000000000001 这类浮点误伤
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v.toString()), "金额最多 2 位小数"),
  receivedAt: isoDate.refine(notFuture, "到账日不得为未来日期"),
  method: methodEnum,
  bankRefNo: z.string().trim().max(50).optional(),
  bankName: z.string().max(50).optional(),
  remark: z.string().max(500).optional()
});

export const paymentActionSchema = z.object({
  action: z.enum(["confirm", "reconcile", "refund", "cancel", "return"]),
  bankRefNo: z.string().trim().max(50).optional(),
  reason: z.string().max(500).optional(),
  // confirm 时可选更正实际到账日 / 收款方式 (预建 PLANNED 的 receivedAt 是开票时间快照)
  receivedAt: isoDate.refine(notFuture, "到账日不得为未来日期").optional(),
  method: methodEnum.optional()
});

export const paymentAllocationsSchema = z.object({
  allocations: z.array(
    z.object({
      invoiceId: z.string().trim().min(1, "请选择分摊发票").max(64),
      amount: z.union([
        z.string().trim().min(1).max(40),
        z.number().finite(),
      ]),
    }),
  ).max(100, "分摊明细最多 100 行"),
});

export type PaymentAllocationsBody = z.infer<typeof paymentAllocationsSchema>;

export type PaymentCreateInput = z.infer<typeof paymentCreateSchema>;
export type PaymentActionInput = z.infer<typeof paymentActionSchema>;

// 回款列表 query:导出供 use-list-request 反射出 KNOWN_KEYS, 也供 app/api/payments/route.ts 用
export const paymentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
  status: z.string().optional(),
  contractId: z.string().optional(),
  invoiceId: z.string().optional(),
  // 收款方式筛选 (与 paymentCreateSchema 同一枚举)
  method: methodEnum.optional(),
  customerId: z.string().optional(),
  // 到账日范围 (东八区起止日; service 用 parseFlexibleBoundary 解析, to 含全天)
  receivedAtFrom: z.string().optional(),
  receivedAtTo: z.string().optional(),
  // 显示系统预建计划: 显式 "false" 时隐藏 origin=SYSTEM_INVOICE_PLAN 的 PLANNED/CANCELLED 预建行;
  // 只认 "true"/"false" 字符串 (杜绝 z.coerce.boolean 把 "false" 转 true 的坑);
  // 不传时 service 保持旧口径全量返回
  includeSystemPlans: z.enum(["true", "false"]).optional(),
});

// 回款导出入参: 与列表同一 schema 剥掉分页 (导出用 exportMaxRows 兜底),
// 防止列表加筛选后导出静默丢条件 (zod 默认 strip 未知键)。
// 保持 ZodObject 本体不加 superRefine, 否则 .omit 不可用; 跨字段检查放 service。
export const paymentExportQuerySchema = paymentListQuerySchema.omit({ page: true, pageSize: true });
