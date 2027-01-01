import { z } from "zod";
import { parseIsoDateOnly } from "@/lib/shared/business-date";

const BUCKET_VALUES = ["0-30", "31-60", "61-90", "90+"] as const;
const SORT_VALUES = ["daysOverdue:desc", "amount:desc", "customerName:asc"] as const;

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalInt = (min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).optional());

const optionalAmount = () =>
  z.preprocess(emptyToUndefined, z.coerce.number().finite().min(0).max(1_000_000_000_000).optional());

const optionalFilterId = () =>
  z.preprocess(emptyToUndefined, z.string().trim().min(1).max(128).optional());

const basisSchema = z.enum(["issue", "due"]).optional();
const optionalAsOf = () => z.preprocess(
  emptyToUndefined,
  z.string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => parseIsoDateOnly(value) !== null, { message: "asOf 必须是真实 YYYY-MM-DD 日期" })
    .optional(),
);

export const agingByCustomerQuerySchema = z.object({
  basis: basisSchema,
  limit: optionalInt(1, 1000),
  minAmount: optionalAmount(),
  asOf: optionalAsOf(),
});

export const agingByOwnerQuerySchema = z.object({
  basis: basisSchema,
  limit: optionalInt(1, 1000),
  minAmount: optionalAmount(),
  asOf: optionalAsOf(),
});

export const agingTrendQuerySchema = z.object({
  days: optionalInt(1, 180),
  basis: basisSchema,
});

export const uninvoicedContractsQuerySchema = z.object({
  thresholdDays: optionalInt(1, 365),
  limit: optionalInt(1, 1000),
  customerId: optionalFilterId(),
  ownerUserId: optionalFilterId(),
  contractId: optionalFilterId(),
});

const bucketsQuerySchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .max(120)
    .refine(
      (value) =>
        value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .every((item) => (BUCKET_VALUES as readonly string[]).includes(item)),
      "无效的账龄分段",
    )
    .optional(),
);

export const invoiceAgingQuerySchema = z.object({
  basis: basisSchema,
  customerId: optionalFilterId(),
  ownerUserId: optionalFilterId(),
  contractId: optionalFilterId(),
  buckets: bucketsQuerySchema,
  minAmount: optionalAmount(),
  page: optionalInt(1, 100000),
  pageSize: optionalInt(1, 200),
  sort: z.enum(SORT_VALUES).optional(),
  asOf: optionalAsOf(),
});

export const statisticsExportQuerySchema = z.object({
  type: z.enum(["overview", "top-customers", "by-region", "aging", "performance"]),
  metric: z.enum(["contract", "payment"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  preset: z.enum(["month", "quarter", "year"]).optional(),
  userId: z.string().optional(),
  dimension: z.enum(["owner", "signer", "region"]).optional(),
  basis: z.enum(["issue", "due"]).optional(),
  customerId: z.string().optional(),
  ownerUserId: z.string().optional(),
  contractId: z.string().optional(),
  buckets: bucketsQuerySchema,
  minAmount: optionalAmount(),
});
