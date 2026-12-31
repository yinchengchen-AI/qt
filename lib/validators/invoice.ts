import { z } from "zod";
import { attachmentUrlSchema, taxRateSchema } from "@/lib/validators/_shared";

const isoDate = z.iso.datetime();

const attachment = z.object({
  id: z.string(),
  name: z.string().min(1),
  // url optional: 新流程存 MinIO objectKey, 下载时实时签 URL
  url: attachmentUrlSchema,
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedBy: z.string(),
  uploadedAt: z.string()
});

const crossFieldInvoiceCheck = (
  value: { invoiceType?: string; titleType?: string },
  ctx: z.RefinementCtx,
) => {
  if (value.invoiceType === "VAT_SPECIAL" && value.titleType === "PERSONAL") {
    ctx.addIssue({
      code: "custom",
      path: ["titleType"],
      message: "个人抬头不可开增值税专用发票",
    });
  }
};

const notFutureIssueDate = (v: string) => new Date(v).getTime() <= Date.now() + 30_000;

const invoiceAmountSchema = z
  .number()
  .positive("金额必须大于 0")
  .max(999999999999.99, "金额超出上限")
  // 字符串形式判定, 避免 0.07*100=7.000000000000001 这类浮点误伤; 与 payment 口径一致
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v.toString()), "金额最多 2 位小数");

export const invoiceCreateSchema = z.object({
  contractId: z.string().min(1, "请选择合同"),
  // 发票号改为手工录入,不再由系统生成 DRAFT-{timestamp};系统 id 仍保留
  invoiceNo: z.string().trim().min(1, "请填写发票号").max(50, "发票号不超过 50 字"),
  invoiceType: z.enum(["VAT_SPECIAL", "VAT_GENERAL", "VAT_ELECTRONIC", "ELEC_NORMAL"]),
  amount: invoiceAmountSchema,
  taxRate: taxRateSchema.default(0.06),
  applyDate: isoDate,
  expectedIssueDate: isoDate.optional(),
  // 合同约定付款日 (账龄 basis=due); 选填
  dueDate: isoDate.optional(),
  titleType: z.enum(["COMPANY", "PERSONAL"]),
  titleName: z.string().min(1, "请填写抬头名称").max(100),
  taxNo: z.string().max(30).optional(),
  bankName: z.string().max(50).optional(),
  bankAccount: z.string().max(50).optional(),
  address: z.string().max(200).optional(),
  phone: z.string().max(20).optional(),
  remark: z.string().max(500).optional(),
  attachments: z.array(attachment).default([])
}).superRefine(crossFieldInvoiceCheck);

export const invoiceUpdateSchema = z.object({
  contractId: z.string().min(1).optional(),
  invoiceNo: z.string().trim().min(1).max(50).optional(),
  invoiceType: z.enum(["VAT_SPECIAL", "VAT_GENERAL", "VAT_ELECTRONIC", "ELEC_NORMAL"]).optional(),
  amount: invoiceAmountSchema.optional(),
  taxRate: taxRateSchema.optional(),
  applyDate: isoDate.optional(),
  expectedIssueDate: isoDate.nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  titleType: z.enum(["COMPANY", "PERSONAL"]).optional(),
  titleName: z.string().min(1, "请填写抬头名称").max(100).optional(),
  taxNo: z.string().max(30).nullable().optional(),
  bankName: z.string().max(50).nullable().optional(),
  bankAccount: z.string().max(50).nullable().optional(),
  address: z.string().max(200).nullable().optional(),
  phone: z.string().max(20).nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
  attachments: z.array(attachment).optional(),
}).superRefine(crossFieldInvoiceCheck);

export const invoiceActionSchema = z.object({
  action: z.enum(["submit", "issue", "reject", "void", "red-flush", "withdraw", "resubmit"]),
  reason: z.string().max(500).optional(),
  invoiceNo: z.string().trim().min(1, "发票号不能为空").max(50).optional(),
  actualIssueDate: isoDate.refine(notFutureIssueDate, "实际开票时间不能晚于当前时间").optional()
});

export type InvoiceCreateInput = z.infer<typeof invoiceCreateSchema>;
export type InvoiceUpdateInput = z.infer<typeof invoiceUpdateSchema>;
export type InvoiceActionInput = z.infer<typeof invoiceActionSchema>;

// 发票列表 query:导出供 use-list-request 反射出 KNOWN_KEYS, 也供 app/api/invoices/route.ts 用
export const invoiceListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
  status: z.string().optional(),
  contractId: z.string().optional(),
  customerId: z.string().optional(),
});
