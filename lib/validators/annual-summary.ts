import { z } from "zod";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export function createAnnualSummaryQuerySchema(now: () => Date = () => new Date()) {
  return z.object({
    year: z.coerce.number().int().min(2000).optional()
  }).superRefine((value, context) => {
    if (value.year !== undefined && value.year > now().getFullYear()) {
      context.addIssue({ code: "custom", path: ["year"], message: "年度不能超过当前年" });
    }
  });
}

export const annualSummaryQuerySchema = createAnnualSummaryQuerySchema();

export function assertAnnualYear(year: number, now: Date = new Date()): void {
  if (!Number.isInteger(year) || year < 2000) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "年度必须是不早于 2000 的整数", 400);
  }
  if (year > now.getFullYear()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "年度不能超过当前年", 400);
  }
}
