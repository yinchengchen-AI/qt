import { z } from "zod";
import { DQ_ISSUE_CODES } from "@/lib/invoice/data-quality";

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalInt = (min: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
  );

export const invoiceDqReclassifySchema = z.object({
  apply: z.boolean().optional().default(false),
});

export const invoiceDataQualityListQuerySchema = z.object({
  issueCode: z
    .string()
    .trim()
    .max(120)
    .refine(
      (value) =>
        value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .every((code) => (DQ_ISSUE_CODES as readonly string[]).includes(code)),
      "无效的问题类型",
    )
    .optional(),
  status: z.enum(["OPEN", "RESOLVED"]).optional(),
  keyword: z.string().trim().max(200).optional(),
  page: optionalInt(1, 100000),
  pageSize: optionalInt(1, 200),
});
