import { z } from "zod";
import { ANNUAL_REVIEW_MIN_YEAR } from "@/lib/annual-review/campaign";

export const annualReviewYearParamSchema = z.object({
  year: z.coerce.number().int().min(ANNUAL_REVIEW_MIN_YEAR).max(2100)
});

export const annualReviewStateBodySchema = z.strictObject({
  year: z.number().int().min(ANNUAL_REVIEW_MIN_YEAR).max(2100),
  action: z.enum(["start", "complete", "optOut"])
});
