import { z } from "zod";
import { DASHBOARD_DRILLDOWN_TYPES, DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS } from "@/lib/types/dashboard";
import { parseIsoDateOnly } from "@/lib/shared/business-date";

const ISO_WITH_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

function isValidDateInput(s: string): boolean {
  if (parseIsoDateOnly(s.trim())) return true;
  return ISO_WITH_TZ.test(s.trim()) && !Number.isNaN(new Date(s).getTime());
}

function timeOfInput(s: string): number {
  const ymd = parseIsoDateOnly(s.trim());
  if (ymd) return Date.UTC(ymd.year, ymd.month - 1, ymd.day);
  return new Date(s).getTime();
}

export const drilldownQuerySchema = z.object({
  type: z.enum(DASHBOARD_DRILLDOWN_TYPES),
  range: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  bucket: z.enum(DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS).optional(),
  customerId: z.string().min(1).max(64).optional(),
  district: z.string().max(80).optional(),
  town: z.string().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10)
}).superRefine((value, context) => {
  if (value.bucket !== undefined && value.type !== "receivable") {
    context.addIssue({ code: "custom", path: ["bucket"], message: "bucket 仅用于应收钻取" });
  }
  const flowType = value.type === "contract-sign" || value.type === "invoice-issued" || value.type === "payment-received";
  if (!flowType && (value.customerId !== undefined || value.district !== undefined || value.town !== undefined)) {
    context.addIssue({ code: "custom", path: ["customerId"], message: "客户/区域筛选仅用于区间合同、开票、回款钻取" });
  }
  if (value.customerId !== undefined && (value.district !== undefined || value.town !== undefined)) {
    context.addIssue({ code: "custom", path: ["customerId"], message: "customerId 与区域筛选不能同时使用" });
  }
  if (value.from !== undefined && !isValidDateInput(value.from)) {
    context.addIssue({ code: "custom", path: ["from"], message: "无效的 from 日期（支持 YYYY-MM-DD 或带时区 ISO）" });
  }
  if (value.to !== undefined && !isValidDateInput(value.to)) {
    context.addIssue({ code: "custom", path: ["to"], message: "无效的 to 日期（支持 YYYY-MM-DD 或带时区 ISO）" });
  }
  if (!value.range && value.from && value.to && isValidDateInput(value.from) && isValidDateInput(value.to)) {
    if (timeOfInput(value.from) > timeOfInput(value.to)) {
      context.addIssue({ code: "custom", path: ["from"], message: "from 不能晚于 to" });
    }
  }
});
