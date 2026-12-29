import { createHash } from "node:crypto";
import { Prisma, type Contract } from "@prisma/client";
import { z } from "zod";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { hasPermission, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { requirePermission } from "@/server/auth/permissions";
import { businessIsoDate } from "@/lib/shared/business-date";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { canEditContract } from "@/server/services/contract/policy";
import { getContractRisk } from "@/server/services/contract/workbench";
import { RISK_DIMENSION_LABELS } from "@/server/services/contract/risk-report";
import { canReadAttachment, getAttachmentForRead } from "@/server/storage/presign";
import { readAttachmentBuffer, OCR_SUPPORTED_MIMES, OCR_PIPELINE_VERSION } from "./ocr";
import { formatDocumentBlock, DOCUMENT_SYSTEM_PROMPT, extractContractDocument, loadActiveServiceOptions, type ContractExtraction } from "./contract-extract";
import { AI_FEATURE, callAiChat } from "./client";
import { resolveAiProfile } from "./profile";
import { canonicalHash, evidenceRefSchema, factCatalogForPrompt, renderFactTemplate, scrubFreeText, verifyEvidence, type EvidenceRef, type FactMap, type OcrPage } from "./grounding";

export type ConsistencyCheck = {
  code: string;
  severity: "INFO" | "WARNING";
  title: string;
  systemValueText: string;
  documentValueText: string;
  explanation: string;
  evidence: EvidenceRef[];
};
export type ReviewFocusPoint = { title: string; detail: string; evidence: EvidenceRef };
export type ReviewDraft = {
  kind: "PAYMENT" | "RENEWAL" | "INVOICE" | "INTERNAL";
  label: string;
  text: string;
  citedFacts: Array<{ key: string; label: string; valueText: string }>;
};
export type ContractReviewResult = {
  taskId: string;
  generatedAt: string;
  cachedInputs: { ocr: boolean; extraction: boolean };
  document: { attachmentId: string; originalName: string; pageCount: number };
  model: string;
  summary: string;
  citedFacts: Array<{ key: string; label: string; valueText: string; evidence?: EvidenceRef }>;
  keyTerms: {
    amountTax: Array<{ label: string; valueText: string; evidence: EvidenceRef | null; warning?: string }>;
    paymentSummary: { value: string; evidence: EvidenceRef | null } | null;
    paymentMilestones: ContractExtraction["paymentMilestones"];
    obligations: Array<{ category: string; label: string; quote: string; evidence: EvidenceRef }>;
    renewal: { mode: string; modeLabel: string; noticePeriodText: string | null; summary: string; evidence: EvidenceRef | null } | null;
  };
  focusPoints: ReviewFocusPoint[];
  consistencyChecks: ConsistencyCheck[];
  drafts: ReviewDraft[];
};
export type ReviewTaskView = {
  id: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";
  stage: string | null;
  stale: boolean;
  createdAt: string;
  finishedAt: string | null;
  result: ContractReviewResult | null;
  error: { code: string; message: string } | null;
  usageLogId: string | null;
};
export type ReviewAttachmentOption = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isDeliverable: boolean;
  uploadedAt: string;
};

const SYSTEM_STATUS_LABELS: Record<string, string> = { DRAFT: "草稿", ACTIVE: "生效中", CLOSED: "已完结" };
const RISK_LEVEL_LABELS: Record<string, string> = { LOW: "低风险", MEDIUM: "中风险", HIGH: "高风险", CRITICAL: "严重风险" };
const CLAUSE_LABELS: Record<string, string> = { SCOPE: "服务范围", DELIVERABLE: "交付物", ACCEPTANCE: "验收标准", INVOICE: "开票约定", BREACH: "违约与责任", OTHER: "其他关注" };
const RENEWAL_LABELS: Record<string, string> = { MANUAL: "到期协商续签", AUTO_RENEW: "自动续期/顺延表述", PRIORITY_RENEW: "优先续约表述", UNCLEAR: "表述需确认", NO_CLAUSE_FOUND: "未发现明确续签条款" };
const DRAFT_LABELS: Record<ReviewDraft["kind"], string> = { PAYMENT: "客户回款沟通", RENEWAL: "客户续签沟通", INVOICE: "开票/结算协同", INTERNAL: "内部协同备注" };

function money(v: Prisma.Decimal.Value): string {
  const d = new Prisma.Decimal(v).toDecimalPlaces(2);
  const neg = d.isNegative() && !d.isZero();
  const [i = "0", dec = "00"] = d.abs().toFixed(2).split(".");
  return `${neg ? "-" : ""}¥${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${dec}`;
}
function dateText(d: Date | string): string {
  return businessIsoDate(d instanceof Date ? d : new Date(d));
}
function percentFromRate(rate: Prisma.Decimal.Value): string {
  const n = new Prisma.Decimal(rate).mul(100).toDecimalPlaces(4).toNumber();
  return `${Math.round(n * 100) / 100}%`;
}
function mappedTaxRate(percent: string | undefined): Prisma.Decimal | null {
  if (!percent || !/^\d+(?:\.\d+)?$/.test(percent)) return null;
  const candidate = new Prisma.Decimal(percent).div(100);
  for (const opt of [0, 0.01, 0.03, 0.06, 0.09, 0.13]) {
    if (candidate.minus(opt).abs().lessThan("0.000000001")) return new Prisma.Decimal(opt);
  }
  return null;
}

export type ConsistencySystemFacts = {
  contractNo: string;
  totalAmount: Prisma.Decimal.Value;
  taxRate: Prisma.Decimal.Value;
  signDate: Date | string;
  startDate: Date | string;
  endDate: Date | string;
  status: string;
};

export function computeConsistencyChecks(ex: ContractExtraction, sys: ConsistencySystemFacts, now = new Date()): ConsistencyCheck[] {
  const checks: ConsistencyCheck[] = [];
  if (ex.totalAmount && ex.currency?.value === "CNY" && ex.amountBasis.value !== "UNKNOWN") {
    const docRaw = new Prisma.Decimal(ex.totalAmount.value);
    let docInclusive: Prisma.Decimal | null = null;
    let tol = new Prisma.Decimal("0.01");
    if (ex.amountBasis.value === "TAX_INCLUSIVE") docInclusive = docRaw.toDecimalPlaces(2);
    else {
      const tr = mappedTaxRate(ex.taxRatePercent?.value);
      if (tr !== null) {
        docInclusive = docRaw.mul(new Prisma.Decimal(1).plus(tr)).toDecimalPlaces(2);
        tol = new Prisma.Decimal("1.00");
      }
    }
    const sysTotal = new Prisma.Decimal(sys.totalAmount);
    if (docInclusive && docInclusive.minus(sysTotal).abs().greaterThan(tol)) {
      checks.push({
        code: "TOTAL_AMOUNT_MISMATCH",
        severity: "WARNING",
        title: ex.amountBasis.value === "TAX_INCLUSIVE" ? "原文含税总额与系统合同总额不一致" : "原文不含税金额推算含税总额与系统不一致",
        systemValueText: money(sysTotal),
        documentValueText: money(docInclusive),
        explanation: ex.amountBasis.value === "TAX_INCLUSIVE"
          ? "系统含税合同总额与原文核验金额相差超过允许容差，请核对是否录错或存在未录入补充协议。"
          : "系统含税总额与按原文不含税金额及税率推算的结果存在明显差异，请核对明细四舍五入或合同金额口径。",
        evidence: [ex.totalAmount.evidence]
      });
    }
  }
  if (ex.taxRatePercent) {
    const tr = mappedTaxRate(ex.taxRatePercent.value);
    if (tr !== null) {
      if (!tr.equals(new Prisma.Decimal(sys.taxRate))) {
        checks.push({ code: "TAX_RATE_MISMATCH", severity: "WARNING", title: "原文税率与系统税率不一致", systemValueText: percentFromRate(sys.taxRate), documentValueText: `${ex.taxRatePercent.value}%`, explanation: "系统合同税率与原文引文中的税率档位不一致，请核对适用税率或合同变更约定。", evidence: [ex.taxRatePercent.evidence] });
      }
    } else {
      checks.push({ code: "TAX_RATE_NONSTANDARD", severity: "INFO", title: "原文税率不在系统标准档位", systemValueText: percentFromRate(sys.taxRate), documentValueText: `${ex.taxRatePercent.value}%`, explanation: "原文出现了系统标准税率档位之外的税率表述，请结合纳税人身份与税收条款人工核对。", evidence: [ex.taxRatePercent.evidence] });
    }
  }
  const datePairs: Array<{ label: string; doc: { value: string; evidence: EvidenceRef } | null; sys: Date | string }> = [
    { label: "签订日期", doc: ex.signDate, sys: sys.signDate },
    { label: "服务起期", doc: ex.startDate, sys: sys.startDate },
    { label: "服务止期", doc: ex.endDate, sys: sys.endDate }
  ];
  for (const p of datePairs) {
    if (p.doc && p.doc.value !== dateText(p.sys)) {
      checks.push({ code: "DATE_MISMATCH", severity: "WARNING", title: `${p.label}与原文不一致`, systemValueText: dateText(p.sys), documentValueText: p.doc.value, explanation: `系统记录的${p.label}与合同原件明确日期不一致，请核对是否沿用旧草稿或存在期限变更文件。`, evidence: [p.doc.evidence] });
    }
  }
  if (ex.contractNo && ex.contractNo.value.trim() !== sys.contractNo.trim()) {
    checks.push({ code: "CONTRACT_NO_DIFF", severity: "INFO", title: "原文合同编号与系统编号不同", systemValueText: sys.contractNo, documentValueText: ex.contractNo.value.trim(), explanation: "部分合同印有客户方编号或对方内部编号，请确认两者指代同一合同及是否需要备注。", evidence: [ex.contractNo.evidence] });
  }
  if (ex.renewal?.mode === "AUTO_RENEW" && ex.renewal.evidence && sys.status === "ACTIVE" && new Date(sys.endDate).getTime() < now.getTime()) {
    checks.push({ code: "RENEWAL_DATE_REVIEW", severity: "WARNING", title: "合同已过系统止期且原文含自动续期表述", systemValueText: `${dateText(sys.endDate)}（${SYSTEM_STATUS_LABELS[sys.status] ?? sys.status}）`, documentValueText: ex.renewal.summary, explanation: "原件出现自动续期/顺延约定而系统仍处于到期未完结状态。请人工确认双方是否已续期及是否需要调整止期或发起续签；系统不会据此自动改期。", evidence: [ex.renewal.evidence] });
  }
  return checks;
}
export function parseReviewModelOutput(
  content: string,
  pages: OcrPage[],
  facts: FactMap
): { summary: string; summaryFactKeys: string[]; focusPoints: Array<ReviewFocusPoint & { factKeys: string[] }>; drafts: ReviewDraft[] } {
  const schema = z.object({
    summary: z.string().min(1).max(1000),
    focusPoints: z.array(z.object({ title: z.string().trim().min(1).max(40), detailTemplate: z.string().min(1).max(600), evidence: evidenceRefSchema }).strict()).min(1).max(6),
    drafts: z.array(z.object({ kind: z.enum(["PAYMENT", "RENEWAL", "INVOICE", "INTERNAL"]), template: z.string().min(1).max(1000) }).strict()).max(4)
  }).strict();
  const raw = schema.parse(JSON.parse(content.trim()));
  const summaryRendered = renderFactTemplate(raw.summary, facts, { minLength: 8, maxLength: 500 });
  const focusPoints: Array<ReviewFocusPoint & { factKeys: string[] }> = [];
  for (const p of raw.focusPoints) {
    const ref = verifyEvidence(pages, p.evidence);
    if (!ref) continue;
    try {
      const titleRendered = renderFactTemplate(p.title, facts, { minLength: 1, maxLength: 40 });
      const r = renderFactTemplate(p.detailTemplate, facts, { minLength: 6, maxLength: 260 });
      focusPoints.push({ title: titleRendered.text, detail: r.text, evidence: ref, factKeys: [...new Set([...titleRendered.factKeys, ...r.factKeys])] });
    } catch {
      // 丢弃未过占位符校验的单条
    }
  }
  if (focusPoints.length === 0) throw new Error("重点关注全部未通过原文或占位符校验");
  const drafts: ReviewDraft[] = [];
  const seen = new Set<string>();
  for (const d of raw.drafts) {
    if (seen.has(d.kind)) continue;
    try {
      const r = renderFactTemplate(d.template, facts, { minLength: 6, maxLength: 400 });
      seen.add(d.kind);
      drafts.push({ kind: d.kind, label: DRAFT_LABELS[d.kind], text: r.text, citedFacts: r.factKeys.map((key) => ({ key, label: facts[key]!.label, valueText: facts[key]!.valueText })) });
    } catch {
      // 单条草稿不合格只丢弃该条
    }
  }
  return { summary: summaryRendered.text, summaryFactKeys: summaryRendered.factKeys, focusPoints, drafts };
}

export async function loadReviewTarget(user: SessionUser, contractId: string): Promise<Contract> {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.READ);
  const contract = await prisma.contract.findFirst({ where: { id: contractId, deletedAt: null } });
  if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  return contract;
}

async function buildSystemContext(user: SessionUser, contract: Contract, now = new Date()) {
  const facts: FactMap = {
    CUSTOMER_NAME: { label: "客户名称", valueText: contract.customerName },
    CONTRACT_TITLE: { label: "合同标题", valueText: contract.title },
    SYS_CONTRACT_NO: { label: "系统合同编号", valueText: contract.contractNo },
    SYS_TOTAL_AMOUNT: { label: "系统含税合同额", valueText: money(contract.totalAmount) },
    SYS_TAX_RATE: { label: "系统税率", valueText: percentFromRate(contract.taxRate) },
    SYS_SIGN_DATE: { label: "系统签订日", valueText: dateText(contract.signDate) },
    SYS_START_DATE: { label: "系统服务起期", valueText: dateText(contract.startDate) },
    SYS_END_DATE: { label: "系统服务止期", valueText: dateText(contract.endDate) },
    SYS_STATUS: { label: "系统合同状态", valueText: SYSTEM_STATUS_LABELS[contract.status] ?? contract.status }
  };
  const canInvoice = hasPermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const canPayment = hasPermission(user.roleCode, RESOURCE.PAYMENT, ACTION.READ);
  if (canInvoice) {
    const inv = await prisma.invoice.aggregate({
      where: { contractId: contract.id, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }, deletedAt: null },
      _sum: { amount: true }
    });
    const invoiced = new Prisma.Decimal(inv._sum.amount?.toString() ?? "0");
    facts.INVOICED_AMOUNT = { label: "累计已开票金额", valueText: money(invoiced) };
    if (canPayment) {
      const pay = await prisma.payment.aggregate({
        where: { contractId: contract.id, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
        _sum: { amount: true }
      });
      const paid = new Prisma.Decimal(pay._sum.amount?.toString() ?? "0");
      facts.PAID_AMOUNT = { label: "累计已回款金额", valueText: money(paid) };
      facts.INVOICE_PAYMENT_GAP = { label: "已开票未回款缺口", valueText: money(Prisma.Decimal.max(new Prisma.Decimal(0), invoiced.minus(paid))) };
    }
  }
  facts.DAYS_OVERDUE = { label: "超过系统服务止期天数", valueText: `${Math.max(0, Math.floor((now.getTime() - contract.endDate.getTime()) / 86_400_000))} 天` };
  facts.DAYS_TO_END = { label: "距系统服务止期剩余天数", valueText: `${Math.max(0, Math.ceil((contract.endDate.getTime() - now.getTime()) / 86_400_000))} 天` };
  let riskSummaryForPrompt: Record<string, unknown> | null = null;
  try {
    const risk = await getContractRisk(user, contract.id);
    if (risk) {
      facts.RISK_SCORE = { label: "系统规则风险分", valueText: `${risk.score} 分` };
      facts.RISK_LEVEL = { label: "系统规则风险等级", valueText: RISK_LEVEL_LABELS[risk.level] ?? risk.level };
      riskSummaryForPrompt = {
        scoreFact: "RISK_SCORE",
        levelFact: "RISK_LEVEL",
        dimensions: Object.entries(risk.dimensions).map(([key, dim], idx) => {
          const factKey = `DIM_${idx + 1}_SCORE`;
          const label = RISK_DIMENSION_LABELS[key as keyof typeof RISK_DIMENSION_LABELS] ?? key;
          facts[factKey] = { label: `${label}得分`, valueText: `${dim.score} 分` };
          return { label, scoreFact: factKey };
        })
      };
    }
  } catch {
    // 规则风险读取失败不阻断正文研判
  }
  const flags = {
    canCreateInvoice: hasPermission(user.roleCode, RESOURCE.INVOICE, ACTION.CREATE),
    canCreatePayment: hasPermission(user.roleCode, RESOURCE.PAYMENT, ACTION.CREATE),
    canRenew: hasPermission(user.roleCode, RESOURCE.CONTRACT, ACTION.CREATE),
    canEditContract: canEditContract(user, contract)
  };
  const snapshot = { systemFacts: factCatalogForPrompt(facts), risk: riskSummaryForPrompt, flags, remark: contract.remark ? scrubFreeText(contract.remark) : null };
  return { systemFacts: facts, flags, snapshot };
}

function buildKeyTerms(ex: ContractExtraction): ContractReviewResult["keyTerms"] {
  const amountTax: ContractReviewResult["keyTerms"]["amountTax"] = [];
  if (ex.totalAmount) amountTax.push({ label: "原文金额", valueText: money(ex.totalAmount.value), evidence: ex.totalAmount.evidence });
  amountTax.push({ label: "含税口径", valueText: ex.amountBasis.value === "TAX_INCLUSIVE" ? "含税" : ex.amountBasis.value === "TAX_EXCLUSIVE" ? "不含税" : "未明确含税口径", evidence: ex.amountBasis.evidence });
  if (ex.taxRatePercent) amountTax.push({ label: "原文税率", valueText: `${ex.taxRatePercent.value}%`, evidence: ex.taxRatePercent.evidence });
  if (ex.currency) amountTax.push({ label: "币种", valueText: ex.currency.value === "CNY" ? "人民币" : "非人民币", evidence: ex.currency.evidence });
  return {
    amountTax,
    paymentSummary: ex.paymentSummary,
    paymentMilestones: ex.paymentMilestones,
    obligations: ex.clauses.map((c) => ({ category: c.category, label: CLAUSE_LABELS[c.category] ?? "其他", quote: c.evidence.quote, evidence: c.evidence })),
    renewal: ex.renewal ? { mode: ex.renewal.mode, modeLabel: RENEWAL_LABELS[ex.renewal.mode] ?? ex.renewal.mode, noticePeriodText: ex.renewal.noticePeriodText, summary: ex.renewal.summary, evidence: ex.renewal.evidence } : null
  };
}
async function fingerprintFromParts(args: {
  user: SessionUser;
  textSha256: string;
  systemSnapshot: unknown;
  focus: string;
}): Promise<{ inputFingerprint: string; cacheScope: string }> {
  const services = await loadActiveServiceOptions();
  const exProfile = resolveAiProfile("EXTRACT");
  const rvProfile = resolveAiProfile("REVIEW");
  const cacheScope = canonicalHash({ userId: args.user.id, roleCode: args.user.roleCode, permissions: args.user.permissions });
  return {
    cacheScope,
    inputFingerprint: canonicalHash({
      textSha256: args.textSha256,
      extract: { model: exProfile.model, promptVersion: exProfile.promptVersion, services },
      system: args.systemSnapshot,
      review: { model: rvProfile.model, effort: rvProfile.reasoningEffort ?? null, promptVersion: rvProfile.promptVersion },
      focus: args.focus,
      cacheScope
    })
  };
}

export async function computeReviewFingerprintInfo(
  user: SessionUser,
  contractId: string,
  attachmentId: string,
  focus = ""
): Promise<{ inputFingerprint: string; sha256: string; textSha256: string | null; cacheScope: string }> {
  const contract = await loadReviewTarget(user, contractId);
  const att = await getAttachmentForRead(attachmentId);
  if (!att || att.deletedAt) throw new ApiError(ERROR_CODES.NOT_FOUND, "附件不存在或已删除", 404);
  if (!(await canReadAttachment(att, user.id))) throw new ApiError(ERROR_CODES.FORBIDDEN, "无权读取此附件", 403);
  if (!(OCR_SUPPORTED_MIMES as readonly string[]).includes(att.mimeType)) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请选择 PDF、Word 或 JPG/PNG 合同正文附件", 422);
  const buf = await readAttachmentBuffer(att);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const localOcr = await prisma.contractOcrResult.findFirst({
    where: { attachmentId, sha256, purpose: "text_recognition", pipelineVersion: OCR_PIPELINE_VERSION },
    select: { textSha256: true }
  });
  const textSha256 = localOcr?.textSha256 ?? null;
  const system = await buildSystemContext(user, contract);
  const fp = await fingerprintFromParts({ user, textSha256: textSha256 ?? `FILE:${sha256}`, systemSnapshot: system.snapshot, focus });
  return { ...fp, sha256, textSha256 };
}

export async function runReviewWorkflow(
  user: SessionUser,
  task: { id: string; entityId: string | null; attachmentId: string | null; options: unknown }
): Promise<{ result: ContractReviewResult; usageLogId: string | null; inputFingerprint: string }> {
  if (!task.entityId || !task.attachmentId) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "研判任务缺少合同或附件 id", 400);
  const opts = (task.options ?? {}) as { focus?: string; forceOcr?: boolean; forceExtract?: boolean; sha256?: string };
  const contract = await loadReviewTarget(user, task.entityId);
  const att = await getAttachmentForRead(task.attachmentId);
  if (!att || att.deletedAt) throw new ApiError(ERROR_CODES.NOT_FOUND, "附件不存在或已删除", 404);
  if (!(await canReadAttachment(att, user.id))) throw new ApiError(ERROR_CODES.FORBIDDEN, "无权读取此附件", 403);
  const bundle = await extractContractDocument(user, task.attachmentId, {
    ...(opts.sha256 ? { expectedSha256: opts.sha256 } : {}),
    forceOcr: opts.forceOcr === true,
    forceExtract: opts.forceExtract === true
  });
  const pages = bundle.ocr.pages;
  const sysCtx = await buildSystemContext(user, contract);
  const consistencyChecks = computeConsistencyChecks(bundle.extraction, {
    contractNo: contract.contractNo,
    totalAmount: contract.totalAmount,
    taxRate: contract.taxRate,
    signDate: contract.signDate,
    startDate: contract.startDate,
    endDate: contract.endDate,
    status: contract.status
  });
  const focus = opts.focus ?? "";
  const fp = await fingerprintFromParts({ user, textSha256: bundle.ocr.textSha256, systemSnapshot: sysCtx.snapshot, focus });
  const facts: FactMap = { ...sysCtx.systemFacts };
  if (bundle.extraction.totalAmount) facts.DOC_TOTAL_AMOUNT = { label: "原文核验金额", valueText: money(bundle.extraction.totalAmount.value), evidence: bundle.extraction.totalAmount.evidence };
  if (bundle.extraction.endDate) facts.DOC_END_DATE = { label: "原文服务止期", valueText: bundle.extraction.endDate.value, evidence: bundle.extraction.endDate.evidence };
  if (bundle.extraction.signDate) facts.DOC_SIGN_DATE = { label: "原文签订日期", valueText: bundle.extraction.signDate.value, evidence: bundle.extraction.signDate.evidence };
  const promptContext = {
    事实目录: factCatalogForPrompt(facts),
    风险规则摘要: sysCtx.snapshot.risk,
    一致性核查: consistencyChecks,
    可执行操作权限: sysCtx.flags,
    备注摘要: sysCtx.snapshot.remark
  };
  const userPrompt = [
    formatDocumentBlock(pages),
    "",
    "<verified_extraction>",
    JSON.stringify(bundle.extraction),
    "</verified_extraction>",
    "",
    "<verified_system_context>",
    JSON.stringify(promptContext),
    "</verified_system_context>",
    "",
    "任务：基于上方已核验原文引文、要素提取和系统上下文，输出合同履约研判 JSON。",
    "硬性规则：",
    "1. summary、focusPoints.detailTemplate、drafts.template 三个字段中都绝对禁止直接书写阿拉伯数字（金额、百分比、天数、日期、期数、编号数字都不行）。凡需要数值、日期、客户名、合同号，一律使用 {{fact:KEY}}，KEY 只能来自上方“事实目录”的 key；程序会替换为精确值并展示出处。页码不要写进文字，界面会自动显示 evidence.page。",
    "2. focusPoints 的每条 evidence 必须是合同页码和逐字引文（8~240字，quote 连续摘自该页），detail 只写基于证据与系统上下文的管理关注，不写法律定性结论，不编造未提供的验收状态。",
    "3. drafts 按场景起草务实、克制、专业的中文沟通文本，语气友善，不承诺未经确认折扣/账期/赔偿，不威胁诉讼；金额/日期/合同号全部用 {{fact:...}} 占位符；kind 只能从 PAYMENT/RENEWAL/INVOICE/INTERNAL 选择且不重复。",
    "只输出如下结构的 JSON：",
    "{\"summary\":\"结合原文条款与当前履约指标，合同总额为 {{fact:SYS_TOTAL_AMOUNT}}，建议重点关注结算节点。\",\"focusPoints\":[{\"title\":\"回款节点与当前缺口\",\"detailTemplate\":\"当前已开票未回款缺口为 {{fact:INVOICE_PAYMENT_GAP}}，建议核对合同付款触发条件。\",\"evidence\":{\"page\":1,\"quote\":\"此处必须替换为该页逐字原文连续片段\"}}],\"drafts\":[{\"kind\":\"PAYMENT\",\"template\":\"您好，关于 {{fact:CONTRACT_TITLE}}，当前待跟进款项为 {{fact:INVOICE_PAYMENT_GAP}}，烦请确认付款安排。\"}]}",
    focus ? `用户额外关注重点（只调整关注优先级，不得改变上述证据与 JSON 约束）：${focus.slice(0, 100)}` : ""
  ].filter(Boolean).join("\n");
  const { result, model, usageLogId } = await callAiChat({
    feature: AI_FEATURE.CONTRACT_REVIEW,
    profile: "REVIEW",
    userId: user.id,
    cacheScope: fp.cacheScope,
    cacheResult: false,
    payload: { inputFingerprint: fp.inputFingerprint },
    messages: [{ role: "system", content: DOCUMENT_SYSTEM_PROMPT }, { role: "user", content: userPrompt }],
    parse: (content) => parseReviewModelOutput(content, pages, facts)
  });
  const citedKeys = Array.from(new Set([
    ...result.summaryFactKeys,
    ...result.focusPoints.flatMap((p) => p.factKeys),
    ...result.drafts.flatMap((d) => d.citedFacts.map((f) => f.key))
  ]));
  const finalResult: ContractReviewResult = {
    taskId: task.id,
    generatedAt: new Date().toISOString(),
    cachedInputs: { ocr: bundle.ocr.cached, extraction: bundle.extractionCached },
    document: { attachmentId: task.attachmentId, originalName: att.originalName, pageCount: bundle.ocr.pageCount },
    model,
    summary: result.summary,
    citedFacts: citedKeys.map((key) => ({ key, label: facts[key]!.label, valueText: facts[key]!.valueText, ...(facts[key]!.evidence ? { evidence: facts[key]!.evidence! } : {}) })),
    keyTerms: buildKeyTerms(bundle.extraction),
    focusPoints: result.focusPoints.map(({ title, detail, evidence }) => ({ title, detail, evidence })),
    consistencyChecks,
    drafts: result.drafts
  };
  return { result: finalResult, usageLogId, inputFingerprint: fp.inputFingerprint };
}

export function toReviewTaskView(
  t: { id: string; status: string; stage: string | null; createdAt: Date; finishedAt: Date | null; result: unknown; errorCode: string | null; errorMessage: string | null; usageLogId: string | null },
  stale = false
): ReviewTaskView {
  const status = (["PENDING", "RUNNING", "SUCCEEDED", "FAILED"].includes(t.status) ? t.status : "FAILED") as ReviewTaskView["status"];
  return {
    id: t.id,
    status,
    stage: t.stage,
    stale,
    createdAt: t.createdAt.toISOString(),
    finishedAt: t.finishedAt ? t.finishedAt.toISOString() : null,
    result: status === "SUCCEEDED" && t.result ? (t.result as ContractReviewResult) : null,
    error: status === "FAILED" ? { code: t.errorCode ?? "AI_TASK_FAILED", message: t.errorMessage ?? "AI 研判未完成" } : null,
    usageLogId: t.usageLogId
  };
}

export async function listReviewAttachments(contractId: string): Promise<ReviewAttachmentOption[]> {
  const rows = await prisma.attachment.findMany({
    where: { contractId, deletedAt: null, mimeType: { in: [...OCR_SUPPORTED_MIMES] } },
    orderBy: [{ isDeliverable: "asc" }, { uploadedAt: "desc" }],
    select: { id: true, originalName: true, mimeType: true, size: true, isDeliverable: true, uploadedAt: true }
  });
  return rows.map((r) => ({ id: r.id, name: r.originalName, mimeType: r.mimeType, size: r.size, isDeliverable: r.isDeliverable, uploadedAt: r.uploadedAt.toISOString() }));
}
