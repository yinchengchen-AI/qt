import { z } from "zod";
import { CUSTOMER_SCALE, CUSTOMER_TYPE } from "@/lib/types/enums";
import { isValidCreditCode } from "@/lib/customer/credit-code";

export const customerCreateSchema = z.object({
  name: z.string().min(2, "客户名称至少 2 个字符").max(100),
  shortName: z.string().max(50).optional(),
  unifiedSocialCreditCode: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z
      .string()
      .max(18, "统一社会信用代码不超过 18 位")
      .refine((v) => !v || isValidCreditCode(v), { message: "统一社会信用代码格式错误" })
      .optional()
  ),
  customerType: z.enum(CUSTOMER_TYPE),
  industry: z.string().max(50).optional(),
  scale: z.enum(CUSTOMER_SCALE).optional(),
  province: z.string().min(1, "请输入省份").max(20),
  city: z.string().min(1, "请输入城市").max(40),
  // 区级 (district) 可选 — 老数据 (迁移前) 经常空着, 4 级只填前 3 级时也允许为空
  district: z.string().max(40).optional(),
  // 镇街 (town) 与 district 同语义 — 4 级级联最末级, 客户表单里跟着 cascader 自动填充, 表层只读展示
  town: z.string().max(50).optional(),
  address: z.string().max(200).optional(),
  contactName: z.string().max(50).optional(),
  contactTitle: z.string().max(50).optional(),
  contactPhone: z.string().min(5, "请输入联系电话").max(20),
  sourceChannel: z.string().max(50).optional(),
  // 客户开票资料 (Task 1): 均可空; null 表示显式清空, 空串由 service 归一为 null
  invoiceTitle: z.string().max(100).nullable().optional(),
  invoiceTaxNo: z.string().max(30).nullable().optional(),
  invoiceBankName: z.string().max(50).nullable().optional(),
  invoiceBankAccount: z.string().max(50).nullable().optional(),
  invoiceAddress: z.string().max(200).nullable().optional(),
  invoicePhone: z.string().max(20).nullable().optional(),
  ownerUserId: z.string().trim().min(1, "负责人不能为空").max(64).optional()
});

export const customerUpdateSchema = customerCreateSchema.partial();

export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;
export type CustomerUpdateInput = z.infer<typeof customerUpdateSchema>;

// 客户列表 query:导出供 use-list-request 反射出 KNOWN_KEYS, 也供 app/api/customers/route.ts 用,
// 不再在 route 文件里 inline 定义。
export const customerListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  // max=1000: aging 页的'客户'下拉一次性加载 (pageSize=200), 普通列表默认 20
  pageSize: z.coerce.number().int().min(1).max(1000).default(20),
  keyword: z.string().optional(),
  scale: z.string().optional(),
  customerType: z.string().optional(),
  industry: z.string().optional(),
  province: z.string().optional(),
  city: z.string().optional(),
  district: z.string().optional(),
  town: z.string().optional(),
  ownerUserId: z.string().optional(),
  createdAtFrom: z.string().optional(),
  createdAtTo: z.string().optional(),
});

