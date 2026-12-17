import { z } from "zod";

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
