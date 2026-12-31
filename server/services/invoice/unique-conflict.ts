// P2002 目标识别: 只把"正式发票号/申请单号"两类唯一冲突映射为友好 422。
// 事务内其他表 (Payment/Sequence/Attachment/Message 等) 的 P2002 必须原样抛出,
// 不得被笼统包装成"发票号或申请单号已被使用"。
//
// 兼容两种 meta 形态:
//   - 经典: meta.target = ["invoiceNo"] / "Invoice_invoiceNo_key"
//   - Prisma 7 driver adapter: meta.driverAdapterError.cause.constraint.fields = ['"invoiceNo"']
//     (字段名带引号; originalMessage 内含约束名 "Invoice_invoiceNo_key")
import { Prisma } from "@prisma/client";

export function isInvoiceNumberUniqueConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  const meta = e.meta as Record<string, unknown> | undefined;
  const candidates: string[] = [];
  const push = (v: unknown): void => {
    if (typeof v === "string") candidates.push(v);
    else if (Array.isArray(v)) v.forEach(push);
  };
  push(meta?.target);
  const cause = (meta?.driverAdapterError as
    | { cause?: { constraint?: { fields?: unknown }; originalMessage?: unknown } }
    | undefined)?.cause;
  push(cause?.constraint?.fields);
  push(cause?.originalMessage);
  return candidates.some((t) => {
    // 字段名可能带 SQL 引号 ('"invoiceNo"'), 去引号后精确匹配, 绝不 substring 乱判
    const field = t.replace(/"/g, "");
    if (field === "invoiceNo" || field === "applicationNo") return true;
    return t.includes("Invoice_invoiceNo_key") || t.includes("Invoice_applicationNo_key");
  });
}
