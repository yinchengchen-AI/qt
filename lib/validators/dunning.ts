import { z } from "zod";
import { DUNNING_STATUS, DUNNING_CHANNEL } from "@/lib/types/enums";

export const dunningCreateSchema = z.object({
  status: z.enum(DUNNING_STATUS),
  channel: z.enum(DUNNING_CHANNEL),
  lastContactAt: z.string().trim().min(1, "联系时间格式无效").optional(),
  promisedDate: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z.union([z.string().trim().min(1), z.null()]).optional(),
  ),
  remark: z.string().trim().max(1000, "备注最长 1000 字").optional().nullable(),
});

export type DunningCreateInput = z.infer<typeof dunningCreateSchema>;
