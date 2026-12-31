import { z } from "zod";
import { ACTION, RESOURCE, type Action, type Resource } from "./permissions";

export type ConfigScope = "system" | "ai" | "operationLog";
export type ConfigValueType = "number" | "daysList" | "boolean" | "budgetMode" | "modelPrices" | "decimal" | "nullableDecimal";

export type ConfigSpec = {
  key: string;
  scope: ConfigScope;
  group: string;
  label: string;
  description: string;
  valueType: ConfigValueType;
  defaultValue: unknown;
  envKey?: string;
  schema: z.ZodTypeAny;
  writePermission: { resource: Resource; action: Action };
  unit?: string;
  placeholder?: string;
};

const sysPerm = { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.UPDATE };
const aiPerm = { resource: RESOURCE.AI_USAGE, action: ACTION.UPDATE };
const auditPerm = { resource: RESOURCE.OPERATION_LOG, action: ACTION.UPDATE };
const intRange = (min: number, max: number) => z.number().int().min(min).max(max);
const daysListSchema = z.array(intRange(1, 365)).min(1).max(5).transform((arr) => [...new Set(arr)].sort((a, b) => b - a));
const nonNegPriceStr = z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) <= 1000);
const modelPricesSchema = z.record(z.string().min(1).max(64), z.object({ cacheHit: nonNegPriceStr, cacheMiss: nonNegPriceStr, completion: nonNegPriceStr }));

const DEFAULT_MODEL_PRICES = {
  "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
  "deepseek-chat": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
  "deepseek-v4-pro": { cacheHit: "0.044", cacheMiss: "1.32", completion: "3.96" },
};

export const CONFIG_SPECS: readonly ConfigSpec[] = [
  { key: "contract.expireRemindDays", scope: "system", group: "业务提醒", label: "合同到期提醒档位", description: "合同到期前 N 天触发提醒（逗号分隔档位），下个整点任务生效", valueType: "daysList", defaultValue: [30, 7, 1], schema: daysListSchema, writePermission: sysPerm, unit: "天" },
  { key: "invoice.overdueRemindDays", scope: "system", group: "业务提醒", label: "发票逾期提醒天数", description: "发票有到期日(dueDate)时按到期日逾期提醒；未填到期日时按开具满 N 天未足额回款提醒", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "certificate.expireRemindDays", scope: "system", group: "业务提醒", label: "证书临期提醒档位", description: "员工证书到期前提醒档位（逗号分隔）；已过期证书按原规则补发", valueType: "daysList", defaultValue: [30, 15, 7], schema: daysListSchema, writePermission: sysPerm, unit: "天" },
  { key: "linkage.noInvoiceDays", scope: "system", group: "业务提醒", label: "生效后未开票提醒天数", description: "合同生效满 N 天仍无已开票发票时触发联动提醒与预警", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "linkage.invoicePaymentGapDays", scope: "system", group: "业务提醒", label: "开票后回款缺口提醒天数", description: "最新发票开具满 N 天且回款缺口超 20% 时触发联动提醒", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "reminder.cooldownDays", scope: "system", group: "业务提醒", label: "提醒冷却天数", description: "续签提醒与联动补盲同一接收人的重复提醒冷却间隔（关键变化除外）", valueType: "number", defaultValue: 14, schema: intRange(1, 90), writePermission: sysPerm, unit: "天" },
  { key: "message.archiveAfterReadDays", scope: "system", group: "消息留存", label: "已读自动归档天数", description: "消息已读满 N 天后由定时任务移入归档表", valueType: "number", defaultValue: 90, envKey: "MESSAGE_ARCHIVE_AFTER_DAYS", schema: intRange(7, 3650), writePermission: sysPerm, unit: "天" },
  { key: "message.purgeDeletedAfterDays", scope: "system", group: "消息留存", label: "软删消息自动清除天数", description: "用户软删的消息满 N 天后永久物理清除", valueType: "number", defaultValue: 30, envKey: "MESSAGE_RECYCLE_PURGE_DAYS", schema: intRange(1, 3650), writePermission: sysPerm, unit: "天" },
  { key: "security.userLockMinutes", scope: "system", group: "安全策略", label: "账号首次锁定时长", description: "连续登录失败达到阈值后的首次锁定时长", valueType: "number", defaultValue: 15, schema: intRange(5, 1440), writePermission: sysPerm, unit: "分钟" },
  { key: "security.userMaxFails", scope: "system", group: "安全策略", label: "连续失败锁定阈值", description: "连续登录失败多少次后锁定账号", valueType: "number", defaultValue: 5, schema: intRange(3, 20), writePermission: sysPerm, unit: "次" },
  { key: "operationLog.retentionYears", scope: "operationLog", group: "数据留存", label: "操作日志保留年限", description: "仅保留最近 N 年操作日志，超期日志先压缩归档到 MinIO 再删除（最低 3 年）", valueType: "number", defaultValue: 5, schema: intRange(3, 10), writePermission: auditPerm, unit: "年" },
  { key: "ai.enabled", scope: "ai", group: "AI 功能开关", label: "启用 AI 全局功能", description: "总开关（删除数据库设置后回退 DEEPSEEK_ENABLED 环境变量）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.prefillEnabled", scope: "ai", group: "AI 功能开关", label: "启用合同表单预填", description: "合同 PDF 智能预填开关（回退 DEEPSEEK_PREFILL_ENABLED）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_PREFILL_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.reviewEnabled", scope: "ai", group: "AI 功能开关", label: "启用合同正文研判", description: "合同原件风险研判开关（回退 DEEPSEEK_REVIEW_ENABLED）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_REVIEW_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.prefillHourlyLimit", scope: "ai", group: "AI 调用限额", label: "预填每小时限额", description: "同一用户每小时可发起合同预填任务上限", valueType: "number", defaultValue: 30, schema: intRange(1, 1000), writePermission: aiPerm, unit: "次/小时" },
  { key: "ai.reviewHourlyLimit", scope: "ai", group: "AI 调用限额", label: "研判每小时限额", description: "同一用户每小时可发起合同研判任务上限", valueType: "number", defaultValue: 20, schema: intRange(1, 1000), writePermission: aiPerm, unit: "次/小时" },
  { key: "ai.modelPricesUsdPer1M", scope: "ai", group: "模型单价", label: "模型 Token 单价表 (USD/1M)", description: "按模型设置缓存命中、未命中与输出单价", valueType: "modelPrices", defaultValue: DEFAULT_MODEL_PRICES, schema: modelPricesSchema, writePermission: aiPerm, unit: "USD/1M" },
  { key: "ai.dailyCostLimitUsd", scope: "ai", group: "月度预算", label: "每日成本上限护栏 (USD)", description: "所有真实 AI 出站（含 OCR）的东八区自然日成本保守上限（回退 AI_DAILY_COST_LIMIT_USD 环境变量）", valueType: "decimal", defaultValue: "5", envKey: "AI_DAILY_COST_LIMIT_USD", schema: z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) > 0 && Number(s) <= 100000), writePermission: aiPerm, unit: "USD/日" },
  { key: "ai.ocrPriceUsdPerPage", scope: "ai", group: "模型单价", label: "OCR 每页单价 (USD)", description: "OCR 页数成本估算单价（美元/页）", valueType: "decimal", defaultValue: "0.000225", schema: nonNegPriceStr.refine((s) => Number(s) <= 10), writePermission: aiPerm, unit: "USD/页" },
  { key: "ai.monthlyBudgetUsd", scope: "ai", group: "月度预算", label: "月度预算上限 (USD)", description: "自然月 AI 成本预算上限，留空表示不限；开启硬拦截时必填大于 0", valueType: "nullableDecimal", defaultValue: null, schema: z.union([z.null(), z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) > 0 && Number(s) <= 1_000_000)]), writePermission: aiPerm, unit: "USD" },
  { key: "ai.budgetMode", scope: "ai", group: "月度预算", label: "超预算处理模式", description: "WARN 仅告警（默认）；BLOCK 达到预算后拒绝新 AI 上游调用（缓存命中仍免费放行）", valueType: "budgetMode", defaultValue: "WARN", schema: z.enum(["WARN", "BLOCK"]), writePermission: aiPerm },
  { key: "ai.budgetWarnPercent", scope: "ai", group: "月度预算", label: "预算预警比例 (%)", description: "本月成本占预算比例达到该百分比时预警", valueType: "number", defaultValue: 80, schema: intRange(50, 100), writePermission: aiPerm, unit: "%" },
  { key: "ai.usageDetailRetentionDays", scope: "ai", group: "明细留存", label: "AI 用量明细保留天数", description: "超期明细先汇总写入长期日统计表再删除，历史趋势不受影响", valueType: "number", defaultValue: 180, schema: intRange(30, 730), writePermission: aiPerm, unit: "天" },
];

export function getConfigSpec(key: string): ConfigSpec | undefined {
  return CONFIG_SPECS.find((s) => s.key === key);
}
