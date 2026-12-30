import type { Prisma, AiTask } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import type { RoleCode } from "@/lib/types/enums";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { ACTION, RESOURCE, setRuntimePermissions, type Action, type Permission, type Resource } from "@/lib/shared/permissions";
import { hasPermission } from "@/lib/shared/permissions";
import { canEditContract } from "@/server/services/contract/policy";
import { assertWithinBudget } from "./budget";
import { sha256Hex } from "./grounding";
import { enqueueTaskRow, drainAiTasks, kickAiWorker, registerAiTaskHandler, type AiTaskHandler } from "./task-runner";
import { computePrefillMeta, runPrefillProposalWorkflow, validatePrefillTarget, type PrefillTargetInput } from "./contract-prefill";
import { computeReviewFingerprintInfo, listReviewAttachments, loadReviewTarget, runReviewWorkflow, toReviewTaskView, type ReviewAttachmentOption, type ReviewTaskView } from "./contract-review";
import { canReadAttachment, getAttachmentForRead } from "@/server/storage/presign";

const PREFILL_HOURLY_LIMIT = 30;
const REVIEW_HOURLY_LIMIT = 20;
const VALID_ROLES = new Set(["ADMIN", "SALES", "FINANCE", "OPS", "EXPERT"]);
export type AiCapabilities = {
  configured: boolean;
  enabled: { prefill: boolean; review: boolean; businessReport: boolean };
  limits: { prefillPerHour: number; reviewPerHour: number };
};
function flagOn(raw: string | undefined): boolean {
  return raw !== "false";
}
export function buildCapabilitiesFromValues(input: {
  globalOn: boolean;
  prefillOn: boolean;
  reviewOn: boolean;
  prefillLimit: number;
  reviewLimit: number;
}): AiCapabilities {
  return {
    configured: Boolean(process.env.DEEPSEEK_API_KEY && input.globalOn),
    enabled: {
      prefill: input.prefillOn,
      review: input.reviewOn,
      businessReport: flagOn(process.env.DEEPSEEK_BUSINESS_REPORT_ENABLED)
    },
    limits: { prefillPerHour: input.prefillLimit, reviewPerHour: input.reviewLimit }
  };
}
export function buildCapabilities(): AiCapabilities {
  return buildCapabilitiesFromValues({
    globalOn: getConfig<boolean>("ai.enabled") ?? true,
    prefillOn: getConfig<boolean>("ai.prefillEnabled") ?? true,
    reviewOn: getConfig<boolean>("ai.reviewEnabled") ?? true,
    prefillLimit: getConfig<number>("ai.prefillHourlyLimit") ?? PREFILL_HOURLY_LIMIT,
    reviewLimit: getConfig<number>("ai.reviewHourlyLimit") ?? REVIEW_HOURLY_LIMIT
  });
}
export function assertScenarioEnabled(kind: "PREFILL" | "REVIEW"): void {
  const cap = buildCapabilities();
  if (!cap.configured) throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "AI 服务未配置或已全局停用", 503);
  if (kind === "PREFILL" && !cap.enabled.prefill) throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "合同 PDF 预填功能已停用", 503);
  if (kind === "REVIEW" && !cap.enabled.review) throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "合同正文研判功能已停用", 503);
}
function parsePermissionsJson(raw: unknown): Permission[] {
  if (!Array.isArray(raw)) return [];
  const resources = new Set<string>(Object.values(RESOURCE));
  const actions = new Set<string>(Object.values(ACTION));
  const out: Permission[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = (item as { resource?: unknown }).resource;
    const a = (item as { actions?: unknown }).actions;
    if (typeof r !== "string" || !resources.has(r) || !Array.isArray(a)) continue;
    const validActions = a.filter((x): x is Action => typeof x === "string" && actions.has(x)) as Action[];
    out.push({ resource: r as Resource, actions: validActions });
  }
  return out;
}

/** 从 DB 实时加载用户与角色权限; 角色级 runtimePermissions 同步刷新 (键为 roleCode, 无跨用户竞态)。 */
export async function loadActiveDbSessionUser(userId: string): Promise<SessionUser> {
  const row = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null, status: "ACTIVE", isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true, role: { select: { code: true, permissions: true } } }
  });
  if (!row || !VALID_ROLES.has(row.role.code)) throw new ApiError(ERROR_CODES.FORBIDDEN, "账号已停用或权限已失效", 403);
  const permissions = parsePermissionsJson(row.role.permissions);
  setRuntimePermissions(row.role.code, permissions);
  return { id: row.id, employeeNo: row.employeeNo, name: row.name, email: row.email, roleCode: row.role.code as RoleCode, permissions };
}
async function refreshHttpRolePermissions(user: SessionUser): Promise<SessionUser> {
  const role = await prisma.role.findUnique({ where: { code: user.roleCode }, select: { permissions: true } });
  if (!role) return { ...user, permissions: [] };
  const permissions = parsePermissionsJson(role.permissions);
  setRuntimePermissions(user.roleCode, permissions);
  return { ...user, permissions };
}

const executeScenarioTask: AiTaskHandler = async (task: AiTask) => {
  await ensureConfigFresh();
  const user = await loadActiveDbSessionUser(task.requestedById);
  if (task.kind === "CONTRACT_PREFILL") {
    assertScenarioEnabled("PREFILL");
    await assertWithinBudget({ feature: "CONTRACT_PREFILL", userId: task.requestedById, model: "deepseek-flash", recordUsageLog: false });
    const out = await runPrefillProposalWorkflow(user, task);
    return { result: out.result, usageLogId: out.usageLogId };
  }
  if (task.kind === "CONTRACT_REVIEW") {
    assertScenarioEnabled("REVIEW");
    await assertWithinBudget({ feature: "CONTRACT_REVIEW", userId: task.requestedById, model: "deepseek-flash", recordUsageLog: false });
    const out = await runReviewWorkflow(user, task);
    return { result: out.result, usageLogId: out.usageLogId, inputFingerprint: out.inputFingerprint };
  }
  throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "未知的 AI 任务类型", 400);
};
let handlerRegistered = false;
export function ensureAiTaskHandlerRegistered(): void {
  if (handlerRegistered) return;
  registerAiTaskHandler(executeScenarioTask);
  handlerRegistered = true;
}
ensureAiTaskHandlerRegistered();

export function kickScenarioWorker(): void {
  ensureAiTaskHandlerRegistered();
  kickAiWorker();
}
export async function runScheduledAiWorker(): Promise<{ job: string; created: number; scanned: number; durationMs: number }> {
  await ensureConfigFresh();
  ensureAiTaskHandlerRegistered();
  const t0 = Date.now();
  const r = await drainAiTasks({ budgetMs: 120_000, maxConcurrent: 4 });
  return { job: "ai-task-worker", created: r.started, scanned: r.started, durationMs: Date.now() - t0 };
}

export async function enqueuePrefillTask(
  user: SessionUser,
  input: PrefillTargetInput & { force?: boolean; reextract?: boolean }
): Promise<{ taskId: string; status: string; reused: boolean }> {
  await ensureConfigFresh();
  assertScenarioEnabled("PREFILL");
  await assertWithinBudget({ feature: "CONTRACT_PREFILL", userId: user.id, model: "deepseek-flash", recordUsageLog: false });
  const fresh = await refreshHttpRolePermissions(user);
  const target = await validatePrefillTarget(fresh, input);
  const meta = await computePrefillMeta(fresh, target);
  const activeKey = sha256Hex(`prefill-active:${fresh.id}:${input.attachmentId}:${input.mode}:${input.contractId ?? ""}`);
  const effectiveForce = Boolean(input.force || input.reextract);
  const { task, reused } = await enqueueTaskRow({
    kind: "CONTRACT_PREFILL",
    userId: fresh.id,
    cacheScope: meta.cacheScope,
    inputFingerprint: meta.inputFingerprint,
    activeKey,
    entityType: input.mode === "EDIT" ? "Contract" : "Attachment",
    entityId: input.mode === "EDIT" ? input.contractId! : input.attachmentId,
    attachmentId: input.attachmentId,
    mode: input.mode,
    options: { sha256: meta.sha256, contractId: input.contractId ?? null, forceOcr: input.reextract === true, forceExtract: input.reextract === true },
    hourlyLimit: getConfig<number>("ai.prefillHourlyLimit") ?? PREFILL_HOURLY_LIMIT,
    force: effectiveForce,
    reuseCompleted: !effectiveForce
  });
  kickScenarioWorker();
  return { taskId: task.id, status: task.status, reused };
}

export async function enqueueReviewTask(
  user: SessionUser,
  contractId: string,
  input: { attachmentId: string; focus?: string; force?: boolean; reextract?: boolean }
): Promise<{ taskId: string; status: string; reused: boolean }> {
  await ensureConfigFresh();
  assertScenarioEnabled("REVIEW");
  await assertWithinBudget({ feature: "CONTRACT_REVIEW", userId: user.id, model: "deepseek-flash", recordUsageLog: false });
  const fresh = await refreshHttpRolePermissions(user);
  await loadReviewTarget(fresh, contractId);
  const linked = await prisma.attachment.findFirst({ where: { id: input.attachmentId, contractId, deletedAt: null }, select: { id: true } });
  if (!linked) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "所选附件不属于该合同", 422);
  const focus = (input.focus ?? "").trim().slice(0, 100);
  const fp = await computeReviewFingerprintInfo(fresh, contractId, input.attachmentId, focus);
  const activeKey = sha256Hex(`review-active:${fresh.id}:${contractId}:${input.attachmentId}`);
  const effectiveForce = Boolean(input.force || input.reextract);
  const { task, reused } = await enqueueTaskRow({
    kind: "CONTRACT_REVIEW",
    userId: fresh.id,
    cacheScope: fp.cacheScope,
    inputFingerprint: fp.inputFingerprint,
    activeKey,
    entityType: "Contract",
    entityId: contractId,
    attachmentId: input.attachmentId,
    options: { focus, sha256: fp.sha256, forceOcr: input.reextract === true, forceExtract: input.reextract === true },
    hourlyLimit: getConfig<number>("ai.reviewHourlyLimit") ?? REVIEW_HOURLY_LIMIT,
    force: effectiveForce,
    reuseCompleted: !effectiveForce
  });
  kickScenarioWorker();
  return { taskId: task.id, status: task.status, reused };
}

export type GenericTaskStatusView = {
  id: string;
  kind: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";
  stage: string | null;
  createdAt: string;
  finishedAt: string | null;
  result: unknown;
  error: { code: string; message: string } | null;
  usageLogId: string | null;
};
function genericStatus(task: AiTask): GenericTaskStatusView["status"] {
  return task.status === "PENDING" || task.status === "RUNNING" || task.status === "SUCCEEDED" || task.status === "FAILED" ? task.status : "FAILED";
}
async function assertTaskAccessNow(user: SessionUser, task: AiTask): Promise<void> {
  const opts = (task.options ?? {}) as { contractId?: string };
  if (task.kind === "CONTRACT_PREFILL") {
    if (!task.attachmentId) throw new ApiError(ERROR_CODES.NOT_FOUND, "任务不存在", 404);
    const att = await getAttachmentForRead(task.attachmentId);
    if (!att || att.deletedAt) throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "原附件已删除，预填结果不再可用", 410);
    await validatePrefillTarget(user, {
      attachmentId: task.attachmentId,
      mode: task.mode === "EDIT" ? "EDIT" : "CREATE",
      ...(opts.contractId ? { contractId: opts.contractId } : {})
    });
    return;
  }
  if (task.kind === "CONTRACT_REVIEW") {
    if (!task.entityId || !task.attachmentId) throw new ApiError(ERROR_CODES.NOT_FOUND, "任务不存在", 404);
    await loadReviewTarget(user, task.entityId);
    const att = await getAttachmentForRead(task.attachmentId);
    if (!att || att.deletedAt || att.contractId !== task.entityId) throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "原附件已删除或解绑，研判结果不再展示", 410);
    if (!(await canReadAttachment(att, user.id))) throw new ApiError(ERROR_CODES.FORBIDDEN, "无权查看该附件研判结果", 403);
  }
}
export async function getOwnTaskStatus(sessionUser: SessionUser, taskId: string): Promise<GenericTaskStatusView> {
  const task = await prisma.aiTask.findUnique({ where: { id: taskId } });
  if (!task || task.requestedById !== sessionUser.id) throw new ApiError(ERROR_CODES.NOT_FOUND, "任务不存在", 404);
  const fresh = await loadActiveDbSessionUser(sessionUser.id);
  await assertTaskAccessNow(fresh, task);
  kickScenarioWorker();
  const status = genericStatus(task);
  return {
    id: task.id,
    kind: task.kind,
    status,
    stage: task.stage,
    createdAt: task.createdAt.toISOString(),
    finishedAt: task.finishedAt ? task.finishedAt.toISOString() : null,
    result: status === "SUCCEEDED" ? task.result : null,
    error: status === "FAILED" ? { code: task.errorCode ?? "AI_TASK_FAILED", message: task.errorMessage ?? "AI 任务未完成" } : null,
    usageLogId: task.usageLogId
  };
}

export type ReviewPageState = {
  defaultAttachmentId: string | null;
  selectedAttachmentId: string | null;
  attachmentOptions: ReviewAttachmentOption[];
  capabilities: AiCapabilities;
  actions: { canCreateInvoice: boolean; canCreatePayment: boolean; canRenew: boolean; canEditContract: boolean };
  task: ReviewTaskView | null;
};
export async function getContractReviewPageState(
  sessionUser: SessionUser,
  contractId: string,
  requestedAttachmentId?: string
): Promise<ReviewPageState> {
  await ensureConfigFresh();
  const fresh = await refreshHttpRolePermissions(sessionUser);
  const contract = await loadReviewTarget(fresh, contractId);
  const options = await listReviewAttachments(contractId);
  const optionIds = new Set(options.map((o) => o.id));
  const defaultAttachmentId = options.find((o) => !o.isDeliverable)?.id ?? options[0]?.id ?? null;
  const selectedAttachmentId = requestedAttachmentId && optionIds.has(requestedAttachmentId) ? requestedAttachmentId : null;
  const where: Prisma.AiTaskWhereInput = {
    kind: "CONTRACT_REVIEW",
    entityType: "Contract",
    entityId: contractId,
    requestedById: fresh.id,
    attachmentId: selectedAttachmentId ?? { in: Array.from(optionIds) }
  };
  const latest = await prisma.aiTask.findFirst({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const effectiveAttachmentId = selectedAttachmentId ?? latest?.attachmentId ?? defaultAttachmentId;
  let stale = false;
  if (latest && effectiveAttachmentId && latest.status === "SUCCEEDED") {
    try {
      const opts = (latest.options ?? {}) as { focus?: string };
      const current = await computeReviewFingerprintInfo(fresh, contractId, effectiveAttachmentId, opts.focus ?? "");
      stale = current.inputFingerprint !== latest.inputFingerprint;
    } catch {
      stale = false;
    }
  }
  return {
    defaultAttachmentId: latest?.attachmentId ?? defaultAttachmentId,
    selectedAttachmentId: effectiveAttachmentId,
    attachmentOptions: options,
    capabilities: buildCapabilities(),
    actions: {
      canCreateInvoice: hasPermission(fresh.roleCode, RESOURCE.INVOICE, ACTION.CREATE),
      canCreatePayment: hasPermission(fresh.roleCode, RESOURCE.PAYMENT, ACTION.CREATE),
      canRenew: hasPermission(fresh.roleCode, RESOURCE.CONTRACT, ACTION.CREATE),
      canEditContract: canEditContract(fresh, contract)
    },
    task: latest ? toReviewTaskView(latest, stale) : null
  };
}

export async function submitAiUsageFeedback(user: SessionUser, usageLogId: string, feedback: "HELPFUL" | "INACCURATE") {
  const log = await prisma.aiUsageLog.findUnique({ where: { id: usageLogId }, select: { id: true, userId: true } });
  if (!log || log.userId !== user.id) throw new ApiError(ERROR_CODES.NOT_FOUND, "用量记录不存在", 404);
  const updated = await prisma.aiUsageLog.update({
    where: { id: usageLogId },
    data: { feedback, feedbackAt: new Date() },
    select: { id: true, feedback: true, feedbackAt: true }
  });
  return { id: updated.id, feedback: updated.feedback, feedbackAt: updated.feedbackAt?.toISOString() ?? null };
}
