import { z } from "zod";
import { CONTRACT_PAYMENT_METHOD } from "@/lib/types/enums";
import { attachmentUrlSchema, taxRateSchema } from "@/lib/validators/_shared";

export const PREFILL_FIELD_NAMES = [
  "customerId", "contractNo", "title", "serviceType", "signDate", "startDate",
  "endDate", "totalAmount", "taxRate", "paymentMethod", "remark"
] as const;
export type PrefillFieldName = (typeof PREFILL_FIELD_NAMES)[number];

const isoDate = z.iso.datetime();

const attachment = z.object({
  id: z.string(),
  name: z.string().min(1),
  // url optional: 新流程存 MinIO objectKey, 下载时实时签 URL
  // 旧数据 (https://placeholder.local/...) 仅在历史列表展示
  url: attachmentUrlSchema,
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  uploadedBy: z.string(),
  uploadedAt: z.string()
});

// 合同结构化交付物 (deliverables JSON) 已下线: 实际交付文件走 Attachment.isDeliverable
// (合同详情"交付物"tab 内上传, 写权限仅 admin / 签订人 / 负责人)
// 保留 DeliverableInput 类型别名避免老 import 报错; 实际 schema 不再使用

export const contractCreateSchema = z.object({
  customerId: z.string().min(1, "请选择客户"),
  // 合同编号:改为手工录入,不再由系统按 Sequence 生成;
  // 唯一性由 DB @unique + service 层校验 P2002 兜底
  contractNo: z.string().min(1, "请填写合同编号").max(50, "合同编号不超过 50 字"),
  title: z.string().min(2, "合同标题至少 2 个字符").max(200),
  serviceType: z.string().min(1),  // 兼容 LEGACY-* 旧服务类型 (Dictionary 校验在 service 层做)
  signDate: isoDate,
  startDate: isoDate,
  endDate: isoDate,
  totalAmount: z.number().positive("合同总额必须大于 0"),
  taxRate: taxRateSchema.default(0.06),
  paymentMethod: z.enum(CONTRACT_PAYMENT_METHOD),
  // 签订人:前端表单默认选当前登录员工,允许 admin 改成任意员工;
  // 不传时 service 层回退为当前 user.id,避免历史调用方漏字段
  signerId: z.string().min(1).optional(),
  // 负责人:前端表单默认跟 customer.ownerUserId 一致(继承客户业务负责人);
  // admin 可显式改成任意 ACTIVE 员工(支持跨部门代签/转交).
  // 不传时 service 层回退为 customer.ownerUserId.
  ownerUserId: z.string().min(1).optional(),
  // 合同备注: 自由文本, 跟 reviewComment (审批意见) 区分; 500 字符上限跟付款备注对齐
  // 允许 null: PATCH 时传 {remark: null} 表示显式清空; 不传 / undefined 表示不动
  remark: z.union([z.string().max(500), z.null()]).optional(),
  // 续签链路 (Phase 1.5): 仅在创建时接受, 指向源合同 id; 存在性/未删/非自身在 service 层校验
  renewedFromId: z.string().min(1).optional(),
  installmentPlan: z
    .array(
      z.object({
        phase: z.string().min(1),
        amount: z.number().positive(),
        dueDate: isoDate.optional(),
        condition: z.string().optional()
      })
    )
    .optional(),
  // AI 预填追踪字段: service 显式剥离, 只用于回写 AiTask.outcome, 不落 Contract 表
  aiProposalTaskId: z.string().min(1).max(64).optional(),
  aiAppliedFields: z.array(z.enum(PREFILL_FIELD_NAMES)).max(11).optional(),
  // 合同结构化交付物 (deliverables JSON) 已下线; 实际交付文件走 Attachment.isDeliverable=true
  attachments: z.array(attachment).default([])
});

// 更新时客户不可更换;签订人允许改 (仅 admin,service 层对非 admin 变更 422)
export const contractUpdateSchema = contractCreateSchema
  .omit({ customerId: true })
  .partial()
  .extend({
    attachments: z.array(attachment).optional()
  });

/**
 * 合同发布 (publish) 请求体.
 * 正常发布不传 body; force=true 为 ADMIN 强制发布, 必填 reason (service 层校验非空).
 */
export const contractPublishSchema = z.object({
  force: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
});
export type ContractPublishInput = z.infer<typeof contractPublishSchema>;

/**
 * 合同 reopen (admin 重新打开已完结合同) 请求体.
 * 跟 server/services/contract/reopen.ts 的 ContractReopenReason 保持同步.
 * reason=other 时必填 reasonNote, 在 service 层校验.
 */
export const contractReopenSchema = z.object({
  reason: z.enum([
    "recovered_from_fake_close",
    "data_correction",
    "reopen_for_payment",
    "other",
  ]),
  reasonNote: z.string().max(500).optional(),
});
export type ContractReopenInput = z.infer<typeof contractReopenSchema>;

export type ContractCreateInput = z.infer<typeof contractCreateSchema>;
export type ContractUpdateInput = z.infer<typeof contractUpdateSchema>;
// 旧: 合同结构化交付物条目; 现已下线, 类型保留仅作占位以避免老 import 编译报错
export type DeliverableInput = { id: string; name: string };

// 合同列表 query:导出供 use-list-request 反射出 KNOWN_KEYS, 也供 app/api/contracts/route.ts 用
export const contractListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  // max=1000: 开票新建页合同下拉一次性加载所有 ACTIVE 合同 (pageSize=1000), 普通列表默认 20
  pageSize: z.coerce.number().int().min(1).max(1000).default(20),
  keyword: z.string().optional(),
  status: z.string().optional(),
  customerId: z.string().optional(),
  // 客户区域 (省/市/区/镇街): equals 匹配, 走 customer 关系过滤; 与客户列表"所在地区"筛选对齐
  province: z.string().optional(),
  city: z.string().optional(),
  district: z.string().optional(),
  town: z.string().optional(),
  // 含历史占位合同: 默认 false, 列表隐藏 legacy-fineui.mjs 写的 0.01 占位合同; 审计/对账时手动打开
  includeLegacyZeroAmount: z.string().optional(),
  // 个人工作台: mine=true 时服务端从 session 注入 ownerUserId, 忽略客户端传入的任何他人 id
  mine: z.string().optional(),
  // 服务类型筛选: 等于匹配 (字典 SERVICE_TYPE code)
  serviceType: z.string().trim().min(1).optional(),
  // 负责人筛选: 读开放现状下 ownerUserId 只是可选过滤条件 (写仍按归属守门);
  // mine=true 时路由层以 session 用户覆盖该值, 客户端传他人 id 不生效
  ownerUserId: z.string().trim().min(1).optional(),
});
