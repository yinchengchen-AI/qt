import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { AnalysisReport } from "@/lib/types/business-report";
import type { ReceivablePosition } from "@/lib/types/aging";
import { businessIsoDate } from "@/lib/shared/business-date";
import { AI_FEATURE, callAiChat } from "@/server/services/ai/client";
import {
  factCatalogForPrompt,
  renderFactTemplate,
  type FactMap
} from "@/server/services/ai/grounding";
import type { BusinessReportData } from "@/server/services/statistics/business-report-data";

export type GenerateReportOptions = {
  userId: string;
  cacheScope: string;
  force?: boolean;
};

const REPORT_TEMPLATE_SCHEMA = z.object({
  summary: z.string().trim().min(1).max(1000),
  keyFindings: z.array(z.string().trim().min(1).max(500)).min(1).max(4),
  recommendations: z.array(z.string().trim().min(1).max(500)).min(1).max(3)
}).strict();

function decimalText(value: unknown): string {
  return new Prisma.Decimal(value === undefined || value === null ? "0" : value.toString()).toFixed(2);
}

function cny(value: unknown): string {
  const d = new Prisma.Decimal(value === undefined || value === null ? "0" : value.toString()).toDecimalPlaces(2);
  const neg = d.isNegative() && !d.isZero();
  const [intPart = "0", decPart = "00"] = d.abs().toFixed(2).split(".");
  return `${neg ? "-" : ""}¥${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${decPart}`;
}

function numText(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "0";
}

function pctText(value: unknown): string {
  return `${numText(value)}%`;
}

function signedPctText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "上年无有效基数";
  return `${value > 0 ? "+" : ""}${numText(value)}%`;
}

export function buildBusinessFactMap(data: BusinessReportData): FactMap {
  const o = data.overview;
  const a = data.aging;
  let facts: FactMap = {
    CONTRACT_AMOUNT: { label: "区间合同额", valueText: cny(o.contractAmount) },
    CONTRACT_COUNT: { label: "区间新签合同数", valueText: `${Math.round(o.contractCount)} 份` },
    INVOICE_AMOUNT: { label: "区间已开票金额", valueText: cny(o.invoiceAmount) },
    INVOICE_COUNT: { label: "区间开票张数", valueText: `${Math.round(o.invoiceCount)} 张` },
    PAYMENT_AMOUNT: { label: "区间已回款金额", valueText: cny(o.paymentAmount) },
    PAYMENT_COUNT: { label: "区间回款笔数", valueText: `${Math.round(o.paymentCount)} 笔` }
  };

  if (data.annual) {
    // 年度总结页历史口径事实保持不变
    facts = {
      ...facts,
      UNPAID_AMOUNT: { label: "区间未回款金额", valueText: cny(o.unpaidAmount) },
      INVOICE_RATE: { label: "区间开票率", valueText: pctText(o.invoiceRate) },
      PAYMENT_RATE: { label: "区间回款率", valueText: pctText(o.paymentRate) },
      RECEIVABLE_TOTAL: { label: "期末应收余额", valueText: cny(a.totalReceivable) },
      AGING_0_30: { label: "0-30 天应收", valueText: cny(a.buckets["0-30"]) },
      AGING_31_60: { label: "31-60 天应收", valueText: cny(a.buckets["31-60"]) },
      AGING_61_90: { label: "61-90 天应收", valueText: cny(a.buckets["61-90"]) },
      AGING_90_PLUS: { label: "90+ 天应收", valueText: cny(a.buckets["90+"]) },
      OVER90_AMOUNT: { label: "90 天以上应收", valueText: cny(a.over90Amount) },
      OVER90_RATIO: { label: "90 天以上应收占比", valueText: pctText(a.over90Ratio) },
      DQ_EXCLUDED_AMOUNT: { label: "数据质量隔离金额", valueText: cny(a.dataQualityExcludedAmount) },
      DQ_EXCLUDED_COUNT: { label: "数据质量隔离发票数", valueText: `${Math.round(a.dataQualityExcludedInvoiceCount)} 张` }
    };
  } else {
    // 非年度（工作台/统计总览）不喂跨周期流量比值，统一使用互斥完备的时点应收事实
    const p = resolveReceivablePosition(data);
    facts = {
      ...facts,
      RECEIVABLE_TOTAL: { label: "当前未收发票余额", valueText: cny(p.totalOpenAmount) },
      OVERDUE_TOTAL: { label: "当前逾期应收余额", valueText: cny(p.overdueAmount) },
      OVERDUE_RATIO: { label: "逾期应收占未收总额比例", valueText: pctText(p.overdueRatio) },
      NOT_DUE_TOTAL: { label: "当前未到期应收余额", valueText: cny(p.notDueAmount) },
      AGING_0_30: { label: "逾期 0-30 天应收", valueText: cny(p.buckets["0-30"]) },
      AGING_31_60: { label: "逾期 31-60 天应收", valueText: cny(p.buckets["31-60"]) },
      AGING_61_90: { label: "逾期 61-90 天应收", valueText: cny(p.buckets["61-90"]) },
      AGING_90_PLUS: { label: "逾期 90 天以上应收", valueText: cny(p.buckets["90+"]) },
      OVER90_AMOUNT: { label: "90 天以上逾期应收", valueText: cny(p.over90Amount) },
      OVER90_RATIO: { label: "90 天以上占逾期应收比例", valueText: pctText(p.over90ShareOfOverdue) },
      DQ_EXCLUDED_AMOUNT: { label: "数据质量隔离金额", valueText: cny(p.dataQualityExcludedAmount) },
      DQ_EXCLUDED_COUNT: { label: "数据质量隔离发票数", valueText: `${Math.round(p.dataQualityExcludedInvoiceCount)} 张` }
    };
  }

  (data.series ?? []).slice(-12).forEach((row, index) => {
    const n = index + 1;
    facts[`SERIES_${n}_MONTH`] = { label: `第 ${n} 个趋势月份`, valueText: row.month };
    facts[`SERIES_${n}_CONTRACT`] = { label: `${row.month} 合同额`, valueText: cny(row.contractAmount) };
    facts[`SERIES_${n}_INVOICE`] = { label: `${row.month} 开票额`, valueText: cny(row.invoiceAmount) };
    facts[`SERIES_${n}_PAYMENT`] = { label: `${row.month} 回款额`, valueText: cny(row.paymentAmount) };
  });

  if (data.annual) {
    const an = data.annual;
    facts = {
      ...facts,
      ANNUAL_LABEL: { label: "年度口径", valueText: an.isCurrentYear ? `${an.year} 年截至当前` : `${an.year} 年完整年度` },
      YOY_CONTRACT_AMOUNT: { label: "合同额同比", valueText: signedPctText(an.yoy.contractAmount) },
      YOY_INVOICE_AMOUNT: { label: "开票额同比", valueText: signedPctText(an.yoy.invoiceAmount) },
      YOY_PAYMENT_AMOUNT: { label: "回款额同比", valueText: signedPctText(an.yoy.paymentAmount) },
      YOY_CONTRACT_COUNT: { label: "合同数同比", valueText: signedPctText(an.yoy.contractCount) },
      NEW_CUSTOMER_COUNT: { label: "年度新增客户", valueText: `${Math.round(an.customerStats.newCount)} 个` },
      PREV_NEW_CUSTOMER_COUNT: { label: "上年同期新增客户", valueText: `${Math.round(an.customerStats.previousNewCount)} 个` },
      ACTIVE_CUSTOMER_COUNT: { label: "年度成交客户", valueText: `${Math.round(an.customerStats.activeCount)} 个` },
      TOP5_CONCENTRATION: { label: "Top5客户集中度", valueText: pctText(an.customerStats.top5Concentration) },
      RENEWAL_COUNT: { label: "续签合同数", valueText: `${Math.round(an.contractStats.renewalCount)} 份` },
      RENEWAL_AMOUNT: { label: "续签合同金额", valueText: cny(an.contractStats.renewalAmount) }
    };
  }
  return facts;
}

function resolveReceivablePosition(data: BusinessReportData): ReceivablePosition {
  if (data.aging.position) return data.aging.position;
  const a = data.aging;
  const totalOpenAmount = Math.round((a.totalReceivable + a.dataQualityExcludedAmount) * 100) / 100;
  return {
    basisUsed: "due",
    totalOpenAmount,
    totalOpenCount: 0,
    overdueAmount: a.totalReceivable,
    overdueRatio: totalOpenAmount > 0 ? Math.round((a.totalReceivable / totalOpenAmount) * 10000) / 100 : 0,
    overdueInvoiceCount: 0,
    notDueAmount: 0,
    notDueInvoiceCount: 0,
    over90Amount: a.over90Amount,
    over90ShareOfOverdue: a.over90Ratio,
    buckets: a.buckets,
    dataQualityExcludedAmount: a.dataQualityExcludedAmount,
    dataQualityExcludedInvoiceCount: a.dataQualityExcludedInvoiceCount
  };
}

export function buildBusinessReportPayload(data: BusinessReportData): Record<string, unknown> {
  const facts = buildBusinessFactMap(data);
  return {
    统计区间: {
      开始: data.range.from ? businessIsoDate(data.range.from) : null,
      结束: data.range.to ? businessIsoDate(data.range.to) : null
    },
    可用事实目录: factCatalogForPrompt(facts)
  };
}

/**
 * 解析并渲染模型模板。数字/金额/日期必须来自 {{fact:KEY}}，不存在“白名单里见过就能乱用”的漏洞。
 */
export function parseAiReport(
  text: string,
  data: BusinessReportData
): Pick<AnalysisReport, "summary" | "keyFindings" | "recommendations" | "evidenceFacts"> {
  const parsed = REPORT_TEMPLATE_SCHEMA.parse(JSON.parse(text.trim()));
  const facts = buildBusinessFactMap(data);
  const summary = renderFactTemplate(parsed.summary, facts, { minLength: 8, maxLength: 500 });
  const findings = parsed.keyFindings.map((t) => {
    const r = renderFactTemplate(t, facts, { minLength: 4, maxLength: 220 });
    if (r.factKeys.length === 0) throw new Error("每条关键发现必须至少引用一个事实占位符");
    return r;
  });
  const recs = parsed.recommendations.map((t) => renderFactTemplate(t, facts, { minLength: 4, maxLength: 220 }));
  const used = new Set([...summary.factKeys, ...findings.flatMap((f) => f.factKeys), ...recs.flatMap((r) => r.factKeys)]);
  return {
    summary: summary.text,
    keyFindings: findings.map((f) => f.text),
    recommendations: recs.map((r) => r.text),
    evidenceFacts: Array.from(used).map((key) => ({
      key,
      label: facts[key]!.label,
      valueText: facts[key]!.valueText
    }))
  };
}

const SYSTEM_PROMPT = [
  "你是企业经营分析助手。只能根据给定事实目录写定性解读。",
  "严禁在文字中直接写任何阿拉伯数字（包括金额、百分比、数量、日期、月份）；凡需引用数值、金额、比例、日期或趋势月份，一律使用 {{fact:KEY}} 占位符（KEY 必须来自给定事实目录的 key）。",
  "例：模板里写“本期合同额为 {{fact:CONTRACT_AMOUNT}}，逾期应收占比为 {{fact:OVERDUE_RATIO}}”，程序会把占位符替换成权威格式化数值。",
  "只能使用目录中列出的 key，不能自行计算新指标，不能推测输入之外的客户、员工、事件或因果，不作确定性预测。",
  "输出严格 JSON（不要 Markdown 代码块）：",
  "{\"summary\":\"本期整体表现…，合同额 {{fact:CONTRACT_AMOUNT}}。\",\"keyFindings\":[\"逾期应收占比为 {{fact:OVERDUE_RATIO}}，需关注…\"],\"recommendations\":[\"围绕逾期应收制定跟进计划\"]}",
  "summary 一句话至两句；keyFindings 1-4 条且每条至少一个事实占位符；recommendations 1-3 条可执行建议。"
].join("\n");

export async function generateLLMReport(
  data: BusinessReportData,
  opts: GenerateReportOptions
): Promise<AnalysisReport> {
  const payload = buildBusinessReportPayload(data);
  const { result, cached, generatedAt, model, usageLogId } = await callAiChat({
    feature: AI_FEATURE.BUSINESS_REPORT,
    profile: "REPORT",
    userId: opts.userId,
    cacheScope: opts.cacheScope,
    payload,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `经营事实目录:\n${JSON.stringify(payload, null, 2)}` }
    ],
    parse: (content) => parseAiReport(content, data),
    force: opts.force
  });

  return {
    ...result,
    usageLogId,
    generatedAt,
    source: "AI",
    model,
    cached,
    notice: null
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function generateLocalSummary(data: BusinessReportData, now = new Date()): AnalysisReport {
  const o = data.overview;
  const a = data.aging;
  if (!data.annual) {
    const p = resolveReceivablePosition(data);
    const keyFindings = [
      `当前逾期应收 ${decimalText(p.overdueAmount)} 元，占未收发票余额 ${p.overdueRatio}%`,
      `90 天以上逾期应收 ${decimalText(p.over90Amount)} 元，占逾期应收 ${p.over90ShareOfOverdue}%`,
      `当前未到期已开票未收 ${decimalText(p.notDueAmount)} 元`,
      ...(p.dataQualityExcludedAmount > 0
        ? [`数据质量隔离金额 ${decimalText(p.dataQualityExcludedAmount)} 元，单列不计入逾期与未到期应收`]
        : [])
    ];
    const recommendations = [
      ...(p.overdueAmount > 0 ? ["优先跟进逾期应收发票，逐笔核对回款计划"] : []),
      ...(p.over90Amount > 0 ? ["复核 90 天以上逾期应收并制定专项跟进计划"] : []),
      ...(p.dataQualityExcludedAmount > 0 ? ["先处理账龄数据质量隔离项"] : [])
    ];
    return {
      summary: `本期合同额 ${decimalText(o.contractAmount)} 元，已开票 ${decimalText(o.invoiceAmount)} 元，已回款 ${decimalText(o.paymentAmount)} 元；当前未收发票余额 ${decimalText(p.totalOpenAmount)} 元，其中逾期 ${decimalText(p.overdueAmount)} 元`,
      keyFindings,
      recommendations: recommendations.length > 0 ? recommendations : ["保持当前开票与回款跟进节奏"],
      generatedAt: now.toISOString(),
      source: "LOCAL",
      model: null,
      cached: false,
      notice: null
    };
  }
  const keyFindings = [
    ...(data.annual?.yoy.contractAmount !== null && data.annual?.yoy.contractAmount !== undefined
      ? [`合同额同比 ${data.annual.yoy.contractAmount}%`]
      : []),
    ...(data.annual
      ? [`续签合同 ${data.annual.contractStats.renewalCount} 份，金额 ${decimalText(data.annual.contractStats.renewalAmount)} 元`]
      : []),
    `90+ 天应收 ${decimalText(a.over90Amount)} 元，占比 ${a.over90Ratio}%`,
    ...(a.dataQualityExcludedAmount > 0
      ? [`数据质量隔离金额 ${decimalText(a.dataQualityExcludedAmount)} 元，不计入当前应收口径`]
      : [])
  ];
  const recommendations = [
    ...(o.paymentRate < 70 ? ["优先跟进已开票未回款合同"] : []),
    ...(a.over90Ratio > 20 ? ["复核 90+ 天应收并制定逐笔跟进计划"] : []),
    ...(a.dataQualityExcludedAmount > 0 ? ["先处理账龄数据质量隔离项"] : [])
  ];

  return {
    summary: `本期合同额 ${decimalText(o.contractAmount)} 元，已开票 ${decimalText(o.invoiceAmount)} 元，已回款 ${decimalText(o.paymentAmount)} 元，回款率 ${o.paymentRate}%`,
    keyFindings,
    recommendations: recommendations.length > 0 ? recommendations : ["保持当前开票与回款跟进节奏"],
    generatedAt: now.toISOString(),
    source: "LOCAL",
    model: null,
    cached: false,
    notice: null
  };
}

export async function generateBusinessReport(
  data: BusinessReportData,
  opts: GenerateReportOptions
): Promise<AnalysisReport> {
  const { isAiOutboundEnabled } = await import("@/server/services/ai/profile");
  const hasKey = Boolean(process.env.DEEPSEEK_API_KEY);
  if (!hasKey || !isAiOutboundEnabled(AI_FEATURE.BUSINESS_REPORT)) {
    return { ...generateLocalSummary(data), notice: "AI 解读未配置或已停用，当前展示规则摘要" };
  }
  try {
    return await generateLLMReport(data, opts);
  } catch (e) {
    // 网络/限流/5xx 属瞬时错误时补一次短延迟重试 (callAiChat 对网络类不做内部重试，避免重试风暴)
    const retryable = Boolean(e && typeof e === "object" && (e as { retryable?: unknown }).retryable);
    if (retryable) {
      await sleep(1000);
      try {
        return await generateLLMReport(data, { ...opts, force: true });
      } catch {
        // fall through to local summary
      }
    }
    const aiCode = e && typeof e === "object" && typeof (e as { aiCode?: unknown }).aiCode === "string"
      ? (e as { aiCode: string }).aiCode
      : "";
    const notice = aiCode === "BUDGET_EXCEEDED"
      ? "今日 AI 预算已达上限，当前展示规则摘要"
      : aiCode === "AI_OUTPUT_INVALID"
        ? "AI 输出未通过事实占位符校验，当前展示规则摘要"
        : "AI 解读暂不可用，当前展示规则摘要";
    return { ...generateLocalSummary(data), notice };
  }
}
