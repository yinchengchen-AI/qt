import { createHash } from "node:crypto";
import { Prisma, type Attachment, type Contract } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { hasPermission, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { addBusinessMonthsIso, parseIsoDateOnly } from "@/lib/shared/business-date";
import { TAX_RATE_OPTIONS } from "@/lib/validators/_shared";
import type { PrefillFieldName } from "@/lib/validators/contract";
import { assertContractEditable } from "@/server/services/contract/policy";
import { canonicalHash } from "./grounding";
import type { EvidenceRef } from "./grounding";
import { resolveAiProfile } from "./profile";
import { assertReadableContractAttachment, OCR_PIPELINE_VERSION, readAttachmentBuffer } from "./ocr";
import { extractContractDocument, loadActiveServiceOptions, type ContractExtraction, type DocumentExtractionBundle, type PaymentCadence } from "./contract-extract";

export const OWN_COMPANY_NAMES = ["杭州企泰安全科技有限公司", "杭州企泰安全科技"];
export type PrefillMode = "CREATE" | "EDIT";
export type PrefillTargetInput = { attachmentId: string; mode: PrefillMode; contractId?: string };
export type PrefillProposalField = {
  name: PrefillFieldName;
  applicable: boolean;
  value: string | number | null;
  displayValue: string;
  evidence: EvidenceRef | null;
  source: string;
  warning: string | null;
};
export type CustomerCandidate = { id: string; name: string; code: string; matchReason: string };
export type ContractPrefillProposal = {
  taskId: string;
  attachmentId: string;
  originalName: string;
  mode: PrefillMode;
  createdAt: string;
  pageCount: number;
  cached: boolean;
  partyRoleWarning: string | null;
  fields: PrefillProposalField[];
  customerCandidates: CustomerCandidate[];
  referenceOnly: Array<{ label: string; rawText: string; reason: string; evidence: EvidenceRef | null }>;
};
export type ResolvedPrefillTarget = { mode: PrefillMode; attachment: Attachment; contract: Contract | null };

type CustomerMatchResult = {
  value: string | null;
  displayValue: string;
  applicable: boolean;
  evidence: EvidenceRef | null;
  source: string;
  warning: string | null;
  candidates: CustomerCandidate[];
  partyRoleWarning: string | null;
};

function normName(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, "");
}

export function isOwnCompanyName(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = normName(name);
  return OWN_COMPANY_NAMES.some((own) => n.includes(normName(own)));
}

function chineseSmallInt(s: string): number | null {
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (!s || !/^[零一二两三四五六七八九十]+$/.test(s)) return null;
  if (!s.includes("十")) return s.length === 1 ? digits[s]! : null;
  const [tensRaw, onesRaw] = s.split("十");
  const tens = tensRaw ? digits[tensRaw] : 1;
  const ones = onesRaw ? digits[onesRaw] : 0;
  return tens !== undefined && ones !== undefined ? tens * 10 + ones : null;
}

export function parseDurationMonths(text: string): number | null {
  const m = /(\d+|[零一二两三四五六七八九十]+)\s*(?:个)?(年|月)/.exec(text);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : chineseSmallInt(m[1]!);
  if (!n || !Number.isInteger(n)) return null;
  const months = m[2] === "年" ? n * 12 : n;
  return months >= 1 && months <= 1200 ? months : null;
}

export function mapPaymentCadence(cadence: PaymentCadence): string | null {
  const map: Record<PaymentCadence, string | null> = {
    ONE_TIME: "LUMP_SUM", MONTHLY: "BY_MONTH", QUARTERLY: "BY_QUARTER", MILESTONE: "BY_PHASE", UNKNOWN: null
  };
  return map[cadence];
}

export function mapTaxRatePercent(percent: string | undefined): number | null {
  if (percent === undefined || !/^\d+(?:\.\d+)?$/.test(percent)) return null;
  const rate = Number(percent) / 100;
  return (TAX_RATE_OPTIONS as readonly number[]).find((opt) => Math.abs(opt - rate) < 1e-9) ?? null;
}

export async function validatePrefillTarget(user: SessionUser, input: PrefillTargetInput): Promise<ResolvedPrefillTarget> {
  let contract: Contract | null = null;
  if (input.mode === "CREATE") {
    if (!hasPermission(user.roleCode, RESOURCE.CONTRACT, ACTION.CREATE)) throw new ApiError(ERROR_CODES.FORBIDDEN, "无权新建合同", 403);
  } else {
    if (!input.contractId) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "编辑模式预填必须提供 contractId", 400);
    contract = await prisma.contract.findFirst({ where: { id: input.contractId, deletedAt: null } });
    if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    assertContractEditable(user, contract);
  }
  const attachment = await assertReadableContractAttachment(user.id, input.attachmentId);
  if (input.mode === "EDIT" && contract) {
    const belongsToTarget = attachment.contractId === contract.id;
    const ownTmpUpload = attachment.contractId === null && attachment.uploadedById === user.id;
    if (!belongsToTarget && !ownTmpUpload) throw new ApiError(ERROR_CODES.FORBIDDEN, "所选附件不属于当前编辑中的合同", 403);
  }
  return { mode: input.mode, attachment, contract };
}

export async function computePrefillMeta(user: SessionUser, target: ResolvedPrefillTarget) {
  const buf = await readAttachmentBuffer(target.attachment);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const services = await loadActiveServiceOptions();
  const profile = resolveAiProfile("EXTRACT");
  const inputFingerprint = canonicalHash({
    sha256,
    pipelineVersion: OCR_PIPELINE_VERSION,
    model: profile.model,
    promptVersion: profile.promptVersion,
    services: services.map((s) => ({ code: s.code, label: s.label })),
    mode: target.mode,
    contractId: target.contract?.id ?? null,
    contractUpdatedAt: target.contract?.updatedAt?.toISOString() ?? null
  });
  const cacheScope = canonicalHash({
    userId: user.id,
    roleCode: user.roleCode,
    permissions: user.permissions,
    customerRead: hasPermission(user.roleCode, RESOURCE.CUSTOMER, ACTION.READ)
  });
  return { sha256, inputFingerprint, cacheScope };
}

function missingField(name: PrefillFieldName, warning?: string): PrefillProposalField {
  return { name, applicable: false, value: null, displayValue: "未可靠识别", evidence: null, source: "DOCUMENT", warning: warning ?? "未通过原文引文核验或未在合同中识别到" };
}

async function matchLocalCustomer(user: SessionUser, ex: ContractExtraction): Promise<CustomerMatchResult> {
  const a = ex.partyAName?.value ?? null;
  const b = ex.partyBName?.value ?? null;
  const aOwn = isOwnCompanyName(a);
  const bOwn = isOwnCompanyName(b);
  let partyRoleWarning: string | null = null;
  let otherName: { value: string; evidence: EvidenceRef } | null = null;
  let credit: { value: string; evidence: EvidenceRef } | null = null;
  if (aOwn && !bOwn) {
    otherName = ex.partyBName;
    credit = ex.partyBCreditCode;
  } else if (bOwn && !aOwn) {
    otherName = ex.partyAName;
    credit = ex.partyACreditCode;
  } else {
    partyRoleWarning = a && b
      ? "甲乙方识别结果无法唯一排除本方公司（杭州企泰），请人工选择客户"
      : "未完整识别甲乙方主体，无法自动判断客户方，请人工选择客户";
  }
  const evidence = credit?.evidence ?? otherName?.evidence ?? ex.contractNo?.evidence ?? null;
  if (!hasPermission(user.roleCode, RESOURCE.CUSTOMER, ACTION.READ)) {
    return { value: null, displayValue: otherName?.value ?? "未识别客户名称", applicable: false, evidence, source: "DOCUMENT", warning: "当前角色无客户列表读取权限，请手动选择客户", candidates: [], partyRoleWarning };
  }
  if (partyRoleWarning || (!credit && !otherName)) {
    return { value: null, displayValue: otherName?.value ?? "未识别客户名称", applicable: false, evidence, source: "DOCUMENT", warning: partyRoleWarning ?? "未识别到可匹配的客户名称/税号", candidates: [], partyRoleWarning };
  }
  const select = { id: true, name: true, code: true } as const;
  if (credit) {
    const rows = await prisma.customer.findMany({
      where: { deletedAt: null, unifiedSocialCreditCode: credit.value.trim().toUpperCase() },
      select,
      take: 5
    });
    const unique = Array.from(new Map(rows.map((c) => [c.id, c])).values());
    if (unique.length === 1) {
      const c = unique[0]!;
      return { value: c.id, displayValue: c.name, applicable: true, evidence: credit.evidence, source: "EXACT_CREDIT_CODE", warning: null, candidates: [{ ...c, matchReason: "统一社会信用代码完全一致" }], partyRoleWarning: null };
    }
  }
  if (!otherName) {
    return { value: null, displayValue: "仅识别到信用代码但未匹配客户", applicable: false, evidence: credit?.evidence ?? null, source: "DOCUMENT", warning: "信用代码未匹配现有客户，请人工选择", candidates: [], partyRoleWarning: null };
  }
  const exactRows = await prisma.customer.findMany({
    where: { deletedAt: null, OR: [{ name: otherName.value }, { shortName: otherName.value }] },
    select,
    take: 10
  });
  const exactMap = new Map<string, { id: string; name: string; code: string }>();
  for (const c of exactRows) {
    if (normName(c.name) === normName(otherName.value)) exactMap.set(c.id, c);
  }
  const exact = Array.from(exactMap.values());
  if (exact.length === 1) {
    const c = exact[0]!;
    return { value: c.id, displayValue: c.name, applicable: true, evidence: otherName.evidence, source: "EXACT_CUSTOMER_NAME", warning: null, candidates: [{ ...c, matchReason: "客户名称精确匹配" }], partyRoleWarning: null };
  }
  if (exact.length > 1) {
    return { value: null, displayValue: otherName.value, applicable: false, evidence: otherName.evidence, source: "DOCUMENT", warning: "匹配到多条同名客户，请人工确认", candidates: exact.map((c) => ({ ...c, matchReason: "同名候选" })), partyRoleWarning: null };
  }
  const trimmed = otherName.value.trim();
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length));
  const fuzzy = prefix.length >= 2
    ? await prisma.customer.findMany({ where: { deletedAt: null, name: { contains: prefix } }, select, take: 5 })
    : [];
  return { value: null, displayValue: otherName.value, applicable: false, evidence: otherName.evidence, source: "DOCUMENT", warning: "未精确匹配现有客户，请人工选择（下方候选仅为名称部分相似项）", candidates: fuzzy.map((c) => ({ ...c, matchReason: "名称前缀相似候选" })), partyRoleWarning: null };
}

export async function buildPrefillProposal(
  user: SessionUser,
  target: ResolvedPrefillTarget,
  bundle: DocumentExtractionBundle,
  taskId: string
): Promise<ContractPrefillProposal> {
  const ex = bundle.extraction;
  const services = await loadActiveServiceOptions();
  const serviceLabel = new Map(services.map((s) => [s.code, s.label]));
  const fields: PrefillProposalField[] = [];
  const referenceOnly: ContractPrefillProposal["referenceOnly"] = [];
  const customer = await matchLocalCustomer(user, ex);
  fields.push({
    name: "customerId",
    applicable: target.mode === "CREATE" && customer.applicable,
    value: target.mode === "CREATE" ? customer.value : null,
    displayValue: customer.displayValue,
    evidence: customer.evidence,
    source: customer.source,
    warning: target.mode === "EDIT" ? "编辑合同不可更换客户，此处仅供核对原件主体" : customer.warning
  });
  const no = ex.contractNo?.value.trim() ?? null;
  if (no && no.length <= 50) {
    const dup = await prisma.contract.findFirst({
      where: { contractNo: no, deletedAt: null, ...(target.contract ? { NOT: { id: target.contract.id } } : {}) },
      select: { id: true }
    });
    fields.push({ name: "contractNo", applicable: !dup, value: no, displayValue: no, evidence: ex.contractNo!.evidence, source: "DOCUMENT", warning: dup ? "该合同编号已被现有未删除合同占用，请修改后保存" : null });
  } else {
    fields.push(missingField("contractNo"));
  }
  fields.push(ex.title && ex.title.value.length >= 2 && ex.title.value.length <= 200
    ? { name: "title", applicable: true, value: ex.title.value, displayValue: ex.title.value, evidence: ex.title.evidence, source: "DOCUMENT", warning: null }
    : missingField("title"));
  const stCode = ex.serviceTypeCode?.value ?? null;
  if (stCode && serviceLabel.has(stCode)) {
    fields.push({ name: "serviceType", applicable: true, value: stCode, displayValue: `${serviceLabel.get(stCode)} (${stCode})`, evidence: ex.serviceTypeCode!.evidence, source: "DICT_MAPPING", warning: null });
  } else {
    fields.push({ ...missingField("serviceType"), displayValue: ex.serviceTypeText?.value ?? "未可靠识别", evidence: ex.serviceTypeText?.evidence ?? null, warning: ex.serviceTypeText ? "原文服务内容未能映射到当前激活服务类型字典" : missingField("serviceType").warning });
    if (ex.serviceTypeText) referenceOnly.push({ label: "原文服务内容", rawText: ex.serviceTypeText.value, reason: "未自动映射服务类型字典", evidence: ex.serviceTypeText.evidence });
  }
  const signIso = ex.signDate?.value && parseIsoDateOnly(ex.signDate.value) ? ex.signDate.value : null;
  const startIso = ex.startDate?.value && parseIsoDateOnly(ex.startDate.value) ? ex.startDate.value : null;
  fields.push(signIso
    ? { name: "signDate", applicable: true, value: signIso, displayValue: signIso, evidence: ex.signDate!.evidence, source: "DOCUMENT", warning: null }
    : missingField("signDate"));
  fields.push(startIso
    ? { name: "startDate", applicable: true, value: startIso, displayValue: startIso, evidence: ex.startDate!.evidence, source: "DOCUMENT", warning: null }
    : missingField("startDate"));
  let endIso = ex.endDate?.value && parseIsoDateOnly(ex.endDate.value) ? ex.endDate.value : null;
  let endDerived = false;
  let endEvidence = ex.endDate?.evidence ?? null;
  if (!endIso && ex.durationText) {
    const months = parseDurationMonths(ex.durationText.value);
    const anchor = startIso ?? signIso;
    if (months && anchor) {
      endIso = addBusinessMonthsIso(anchor, months);
      endDerived = endIso !== null;
      endEvidence = ex.durationText.evidence;
    }
  }
  const anchorStart = startIso ?? signIso;
  if (endIso && (!anchorStart || new Date(`${endIso}T00:00:00+08:00`).getTime() <= new Date(`${anchorStart}T00:00:00+08:00`).getTime())) {
    fields.push({ ...missingField("endDate"), displayValue: endIso, evidence: endEvidence, warning: "原文止期未晚于起期，未自动填入（请人工核对修改）" });
  } else if (endIso) {
    fields.push({ name: "endDate", applicable: true, value: endIso, displayValue: endIso, evidence: endEvidence, source: endDerived ? "DERIVED_DURATION" : "DOCUMENT", warning: endDerived ? "由合同期限原文与起算日期推算，请人工核对" : null });
  } else {
    fields.push({ ...missingField("endDate"), displayValue: ex.durationText?.value ?? "未可靠识别", evidence: ex.durationText?.evidence ?? null });
    if (ex.durationText) referenceOnly.push({ label: "期限原文", rawText: ex.durationText.value, reason: "未能确定性换算起止日期", evidence: ex.durationText.evidence });
  }
  const taxRate = mapTaxRatePercent(ex.taxRatePercent?.value);
  fields.push(taxRate !== null && ex.taxRatePercent
    ? { name: "taxRate", applicable: true, value: taxRate, displayValue: `${Math.round(taxRate * 100)}%`, evidence: ex.taxRatePercent.evidence, source: "DOCUMENT", warning: null }
    : { ...missingField("taxRate"), displayValue: ex.taxRatePercent?.value ? `${ex.taxRatePercent.value}%` : "未可靠识别", evidence: ex.taxRatePercent?.evidence ?? null, warning: ex.taxRatePercent ? "税率不在系统允许的 0/1/3/6/9/13% 档位内，请手动选择" : missingField("taxRate").warning });
  let amountField: PrefillProposalField = missingField("totalAmount");
  if (ex.totalAmount) {
    const rawAmount = new Prisma.Decimal(ex.totalAmount.value);
    const currencyKnown = ex.currency?.value === "CNY";
    if (!currencyKnown || ex.amountBasis.value === "UNKNOWN") {
      const warning = !currencyKnown ? "未核验为人民币金额，未自动填入" : "未能确认原文金额是含税还是不含税，未自动填入含税总额";
      amountField = { ...missingField("totalAmount"), displayValue: `${ex.totalAmount.value}（口径/币种待确认）`, evidence: ex.totalAmount.evidence, warning };
      referenceOnly.push({ label: "原文金额", rawText: `${ex.totalAmount.value} 元（${ex.amountBasis.value}）`, reason: warning, evidence: ex.totalAmount.evidence });
    } else if (ex.amountBasis.value === "TAX_INCLUSIVE") {
      const total = rawAmount.toDecimalPlaces(2).toNumber();
      if (total > 0) amountField = { name: "totalAmount", applicable: true, value: total, displayValue: `¥${total.toFixed(2)}（含税）`, evidence: ex.totalAmount.evidence, source: "DOCUMENT", warning: null };
    } else if (taxRate !== null) {
      const gross = rawAmount.mul(new Prisma.Decimal(1).plus(taxRate)).toDecimalPlaces(2);
      if (gross.greaterThan(0)) amountField = { name: "totalAmount", applicable: true, value: gross.toNumber(), displayValue: `¥${gross.toFixed(2)}（由不含税推算）`, evidence: ex.totalAmount.evidence, source: "DERIVED_TAX_GROSS_UP", warning: "合同原文金额为不含税口径，已按已核验税率推算含税总额，请人工核对" };
    } else {
      amountField = { ...missingField("totalAmount"), displayValue: `${ex.totalAmount.value}（不含税）`, evidence: ex.totalAmount.evidence, warning: "原文为不含税金额但税率非标准档位或缺失，未自动推算含税总额" };
    }
  }
  fields.push(amountField);
  const mappedPayment = mapPaymentCadence(ex.paymentCadence.value);
  if (mappedPayment && ex.paymentCadence.evidence) {
    const labels: Record<string, string> = { LUMP_SUM: "一次性", BY_MONTH: "按月", BY_QUARTER: "按季", BY_PHASE: "按阶段" };
    fields.push({ name: "paymentMethod", applicable: true, value: mappedPayment, displayValue: labels[mappedPayment] ?? mappedPayment, evidence: ex.paymentCadence.evidence, source: "PAYMENT_MAPPING", warning: null });
  } else {
    fields.push(missingField("paymentMethod", "付款条款未明确对应一次性/按月/按季/按阶段，请人工选择"));
  }
  if (ex.paymentSummary) {
    referenceOnly.push({ label: "付款条款摘要（参考）", rawText: ex.paymentSummary.value, reason: "仅供核对付款方式选择；不写入 installmentPlan 或自动生成回款计划", evidence: ex.paymentSummary.evidence });
  }
  for (const m of ex.paymentMilestones.slice(0, 8)) {
    referenceOnly.push({ label: `付款节点：${m.label}`, rawText: [m.ratioOrAmountText, m.conditionText].filter(Boolean).join("；"), reason: "结构化分期计划尚未启用，仅展示原文参考", evidence: m.evidence });
  }
  return {
    taskId,
    attachmentId: target.attachment.id,
    originalName: target.attachment.originalName,
    mode: target.mode,
    createdAt: new Date().toISOString(),
    pageCount: bundle.ocr.pageCount,
    cached: bundle.ocr.cached && bundle.extractionCached,
    partyRoleWarning: customer.partyRoleWarning,
    fields,
    customerCandidates: customer.candidates,
    referenceOnly
  };
}

export async function runPrefillProposalWorkflow(
  user: SessionUser,
  task: { id: string; attachmentId: string | null; mode: string | null; options: unknown }
): Promise<{ result: ContractPrefillProposal; usageLogId: string | null }> {
  if (!task.attachmentId) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "预填任务缺少 attachmentId", 400);
  const opts = (task.options ?? {}) as { forceOcr?: boolean; forceExtract?: boolean; sha256?: string; contractId?: string };
  const target = await validatePrefillTarget(user, {
    attachmentId: task.attachmentId,
    mode: task.mode === "EDIT" ? "EDIT" : "CREATE",
    ...(opts.contractId ? { contractId: opts.contractId } : {})
  });
  const bundle = await extractContractDocument(user, task.attachmentId, {
    ...(opts.sha256 ? { expectedSha256: opts.sha256 } : {}),
    forceOcr: opts.forceOcr === true,
    forceExtract: opts.forceExtract === true
  });
  const proposal = await buildPrefillProposal(user, target, bundle, task.id);
  return { result: proposal, usageLogId: bundle.extractionUsageLogId };
}
