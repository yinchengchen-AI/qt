// 统一 DeepSeek chat/completions 入口: 场景模型档案 + 版本化缓存 + 完整用量与成本日志。
//
// 分层职责:
//   - profile 决定模型、思考开关、max_tokens、超时与 promptVersion; 调用方不各自裸 fetch。
//   - 网络/HTTP 限流 5xx 不在内部重试 (抛 retryable 的 AiCallError 交上层同步/异步策略);
//     输出为空、length 截断或 parse/证据校验失败允许一次立即修复重试, 纠正消息放末尾保留前缀缓存。
//   - HTTP 200 后先提取 usage/model 再做业务 parse: 即使校验失败也按真实 token 与成本记 FAILURE。
//   - 缓存键含 model + promptVersion + cacheScope + 规范化 payload; 同 key 请求用 singleflight 合并。
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { getRequestContext } from "@/server/http/request-context";
import { startOfBusinessDay } from "@/lib/shared/business-date";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { computeMonthStart, recordBudgetWarningIfCrossed } from "./budget";
import { estimateTokenCostUsd } from "./pricing";
import { isAiOutboundEnabled, resolveAiProfile, type AiProfileName, type ResolvedAiProfile } from "./profile";
import { Semaphore } from "./semaphore";

export const AI_FEATURE = {
  // 仅用于历史 AiUsageLog 筛选标签; 新代码不再发起该 feature
  CONTRACT_RISK_ANALYSIS: "CONTRACT_RISK_ANALYSIS",
  BUSINESS_REPORT: "BUSINESS_REPORT",
  CONTRACT_OCR: "CONTRACT_OCR",
  CONTRACT_EXTRACT: "CONTRACT_EXTRACT",
  CONTRACT_PREFILL: "CONTRACT_PREFILL",
  CONTRACT_REVIEW: "CONTRACT_REVIEW"
} as const;
export type AiFeature = (typeof AI_FEATURE)[keyof typeof AI_FEATURE];

export const AI_CALL_STATUS = { SUCCESS: "SUCCESS", FAILURE: "FAILURE" } as const;
export type AiCallStatus = (typeof AI_CALL_STATUS)[keyof typeof AI_CALL_STATUS];

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const ERROR_MESSAGE_MAX = 500;

export class AiCallError extends ApiError {
  aiCode: string;
  retryable: boolean;
  retryAfterMs?: number;

  constructor(
    message: string,
    opts: { status?: number; aiCode: string; retryable?: boolean; retryAfterMs?: number }
  ) {
    super(ERROR_CODES.INTERNAL_ERROR, message, opts.status ?? 502);
    this.name = "AiCallError";
    this.aiCode = opts.aiCode;
    this.retryable = opts.retryable ?? false;
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

export function isAiCallError(e: unknown): e is AiCallError {
  return e instanceof AiCallError;
}

export type AiChatMessage = { role: "system" | "user"; content: string };

export type CallAiChatParams<T> = {
  feature: AiFeature;
  profile: AiProfileName;
  userId: string;
  payload: unknown;
  cacheScope: string;
  messages: AiChatMessage[];
  parse: (content: string) => T;
  force?: boolean;
  ttlMs?: number;
  /** 顶层异步任务自己持久化结果时传 false, 避免与 AiTask.result 双写两份大结果 */
  cacheResult?: boolean;
};

export type AiChatResult<T> = {
  result: T;
  cached: boolean;
  generatedAt: string;
  model: string;
  usageLogId: string | null;
};

type UsageInfo = {
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  promptCacheMissTokens: number;
  reasoningTokens: number;
};

type ChatCompletion = {
  model?: string;
  choices?: Array<{ finish_reason?: string; message?: { content?: string | null } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
};

type UsageLogEntry = {
  feature: string;
  userId: string;
  model: string;
  requestedModel?: string | null;
  cacheHit: boolean;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  reasoningTokens?: number;
  billedPages?: number;
  promptVersion?: string | null;
  costEstimate: number | null;
  latencyMs: number;
  status: AiCallStatus;
  errorMessage?: string;
};

/** 导出供 OCR 等非 chat 调用复用同一安全日志落库。 */
export async function logAiUsage(entry: UsageLogEntry): Promise<string | null> {
  try {
    const row = await prisma.aiUsageLog.create({
      data: {
        feature: entry.feature,
        userId: entry.userId,
        model: entry.model,
        requestedModel: entry.requestedModel ?? null,
        cacheHit: entry.cacheHit,
        promptTokens: Math.max(0, Math.round(entry.promptTokens)),
        completionTokens: Math.max(0, Math.round(entry.completionTokens)),
        promptCacheHitTokens: Math.max(0, Math.round(entry.promptCacheHitTokens ?? 0)),
        promptCacheMissTokens: Math.max(0, Math.round(entry.promptCacheMissTokens ?? 0)),
        reasoningTokens: Math.max(0, Math.round(entry.reasoningTokens ?? 0)),
        billedPages: Math.max(0, Math.round(entry.billedPages ?? 0)),
        promptVersion: entry.promptVersion ?? null,
        costEstimate: entry.costEstimate,
        latencyMs: Math.max(0, Math.round(entry.latencyMs)),
        status: entry.status,
        errorMessage: entry.errorMessage ? entry.errorMessage.slice(0, ERROR_MESSAGE_MAX) : null,
        requestId: getRequestContext()?.requestId ?? null
      }
    });
    if (entry.status === "SUCCESS" && !entry.cacheHit) {
      void recordBudgetWarningIfCrossed().catch((e) => console.warn("[ai-budget] 预算预警检查失败:", e));
    }
    return (row as { id?: string } | null)?.id ?? null;
  } catch (e) {
    console.warn("[ai-client] 用量日志写入失败 (不影响主流程):", e instanceof Error ? e.message : e);
    return null;
  }
}

export function normalizePayload(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (Array.isArray(value)) return value.map(normalizePayload);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, normalizePayload(obj[k])])
    );
  }
  return value;
}

export function computeCacheKey(
  feature: AiFeature,
  model: string,
  payload: unknown,
  cacheScope?: string,
  promptVersion?: string
): string {
  const canonical = JSON.stringify(normalizePayload(payload));
  const versionPart = promptVersion ? `:${promptVersion}` : "";
  const scope = cacheScope ? `:${cacheScope}` : "";
  return createHash("sha256").update(`${feature}:${model}${versionPart}${scope}:${canonical}`).digest("hex");
}

/** 保留旧导出名供成本单测/调用方使用; 新增可选第 4 参数传入真实缓存命中 tokens。 */
export function estimateCostUsd(
  promptTokens: number,
  completionTokens: number,
  model = "deepseek-flash",
  promptCacheHitTokens = 0
): number {
  return estimateTokenCostUsd(promptTokens, completionTokens, model, promptCacheHitTokens);
}

function dailyLimitUsd(): number {
  const raw = Number(getConfig<string | undefined>("ai.dailyCostLimitUsd") ?? "5");
  return Number.isFinite(raw) && raw > 0 ? raw : 5;
}

/** 出站前置闸: 开关、Key、东八区当日成本保守上限。OCR 也复用此闸。 */
export async function assertAiReady(feature: string, userId?: string): Promise<void> {
  await ensureConfigFresh();
  const now = new Date();
  if (!isAiOutboundEnabled(feature)) {
    throw new AiCallError("AI 功能已被管理员停用", { status: 503, aiCode: "AI_DISABLED", retryable: false });
  }
  if (!process.env.DEEPSEEK_API_KEY) {
    throw new AiCallError("AI 分析未配置 (DEEPSEEK_API_KEY 未设置)", {
      status: 503,
      aiCode: "AI_NOT_CONFIGURED",
      retryable: false
    });
  }
  try {
    const aggregate = prisma.aiUsageLog.aggregate;
    if (typeof aggregate !== "function") return;
    const agg = await prisma.aiUsageLog.aggregate({
      where: { createdAt: { gte: startOfBusinessDay(now) } },
      _sum: { costEstimate: true }
    });
    const spent = new Prisma.Decimal(agg._sum.costEstimate?.toString() ?? "0");
    if (spent.greaterThanOrEqualTo(new Prisma.Decimal(dailyLimitUsd()))) {
      throw new AiCallError("今日 AI 预算已达上限，请明日再试或联系管理员", {
        status: 503,
        aiCode: "BUDGET_EXCEEDED",
        retryable: false
      });
    }
    const monthBudgetStr = getConfig<string | null>("ai.monthlyBudgetUsd");
    const monthMode = getConfig<string>("ai.budgetMode") ?? "WARN";
    if (
      monthBudgetStr != null &&
      monthBudgetStr.trim() !== "" &&
      Number(monthBudgetStr) > 0 &&
      Number.isFinite(Number(monthBudgetStr)) &&
      monthMode === "BLOCK"
    ) {
      const mStart = computeMonthStart(now);
      const mAgg = await prisma.aiUsageLog.aggregate({
        where: { createdAt: { gte: mStart, lte: now } },
        _sum: { costEstimate: true }
      });
      const spentMonth = new Prisma.Decimal(mAgg._sum.costEstimate?.toString() ?? "0");
      if (spentMonth.greaterThanOrEqualTo(new Prisma.Decimal(monthBudgetStr))) {
        // 在 executeChat 循环 try 之前抛出, 不会触发内部 logFailure; 此处先记恰好 1 条失败日志供拦截次数统计
        await logAiUsage({
          feature,
          userId: userId ?? "system",
          model: "unknown",
          requestedModel: null,
          cacheHit: false,
          promptTokens: 0,
          completionTokens: 0,
          costEstimate: null,
          latencyMs: 0,
          status: AI_CALL_STATUS.FAILURE,
          errorMessage: `AI_BUDGET_EXCEEDED: 本月预算 $${monthBudgetStr} 已用尽（已用 $${spentMonth.toFixed(2)}）`
        });
        throw new AiCallError(`本月 AI 预算已达上限（已用 $${spentMonth.toFixed(2)} / $${monthBudgetStr}），请联系管理员调整预算`, {
          status: 503,
          aiCode: "BUDGET_EXCEEDED",
          retryable: false
        });
      }
    }
  } catch (e) {
    if (e instanceof AiCallError) throw e;
    // 预算查询异常不阻塞主流程 (与缓存/日志降级一致), 只告警
    console.warn("[ai-client] 预算汇总查询失败, 本次继续:", e instanceof Error ? e.message : e);
  }
}

export function chatBaseUrl(): string {
  return (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
}

export function deepseekToolBaseUrl(): string {
  return chatBaseUrl().replace(/\/v1$/, "");
}

function sanitizeUpstreamUserId(userId: string): string {
  if (/^[A-Za-z0-9_-]{1,128}$/.test(userId)) return userId;
  return createHash("sha256").update(userId).digest("hex").slice(0, 48);
}

function parseUsage(body: ChatCompletion): UsageInfo {
  const u = body.usage;
  const promptTokens = Math.max(0, Number(u?.prompt_tokens ?? 0) || 0);
  const hit = Math.min(promptTokens, Math.max(0, Number(u?.prompt_cache_hit_tokens ?? 0) || 0));
  const missRaw = u?.prompt_cache_miss_tokens;
  const promptCacheMissTokens = missRaw === undefined ? promptTokens - hit : Math.max(0, Number(missRaw) || 0);
  return {
    promptTokens,
    completionTokens: Math.max(0, Number(u?.completion_tokens ?? 0) || 0),
    promptCacheHitTokens: hit,
    promptCacheMissTokens,
    reasoningTokens: Math.max(0, Number(u?.completion_tokens_details?.reasoning_tokens ?? 0) || 0)
  };
}

function httpFailure(status: number, retryAfterHeader: string | null): AiCallError {
  const retryAfterMs = retryAfterHeader && /^\d+(\.\d+)?$/.test(retryAfterHeader)
    ? Math.min(60_000, Number(retryAfterHeader) * 1000)
    : undefined;
  if (status === 401 || status === 403) {
    return new AiCallError("AI 服务鉴权失败 (请检查 DEEPSEEK_API_KEY)", { aiCode: "AUTH_FAILED", retryable: false });
  }
  if (status === 402) {
    return new AiCallError("AI 服务账户余额不足，请联系管理员充值", { aiCode: "INSUFFICIENT_BALANCE", retryable: false });
  }
  if (status === 429) {
    return new AiCallError("AI 服务限流中, 请稍后再试", {
      aiCode: "RATE_LIMITED",
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
    });
  }
  if (status >= 500) {
    return new AiCallError(`AI 服务异常 (HTTP ${status})`, { aiCode: `HTTP_${status}`, retryable: true });
  }
  return new AiCallError(`AI 服务请求被拒绝 (HTTP ${status})`, { aiCode: `HTTP_${status}`, retryable: false });
}

function buildRequestBody(profile: ResolvedAiProfile, messages: AiChatMessage[], maxTokens: number, userId: string) {
  const body: Record<string, unknown> = {
    model: profile.model,
    messages,
    response_format: { type: "json_object" },
    thinking: { type: profile.thinkingEnabled ? "enabled" : "disabled" },
    max_tokens: maxTokens,
    stream: false,
    user_id: sanitizeUpstreamUserId(userId)
  };
  if (profile.thinkingEnabled) {
    body.reasoning_effort = profile.reasoningEffort ?? "low";
  } else if (profile.temperature !== undefined) {
    body.temperature = profile.temperature;
  }
  return body;
}

function errorSummaryForLog(e: unknown): string {
  if (e && typeof e === "object" && Array.isArray((e as { issues?: unknown }).issues)) {
    const issues = (e as { issues: Array<{ path?: Array<string | number>; message?: string }> }).issues;
    return issues.slice(0, 4).map((i) => `${(i.path ?? []).join(".") || "root"}: ${i.message ?? "invalid"}`).join("; ");
  }
  return e instanceof Error ? e.message : "unknown";
}

const inFlight = new Map<string, Promise<AiChatResult<unknown>>>();
const llmHttpSemaphore = new Semaphore(4);

export async function callAiChat<T>(params: CallAiChatParams<T>): Promise<AiChatResult<T>> {
  const profile = resolveAiProfile(params.profile);
  const cacheResult = params.cacheResult !== false;
  const cacheKey = computeCacheKey(
    params.feature,
    profile.model,
    params.payload,
    params.cacheScope,
    profile.promptVersion
  );

  if (cacheResult && !params.force) {
    try {
      const hit = await prisma.aiResponseCache.findUnique({ where: { cacheKey } });
      if (hit && hit.expiresAt.getTime() > Date.now()) {
        await prisma.aiResponseCache
          .update({ where: { id: hit.id }, data: { hitCount: { increment: 1 } } })
          .catch((e) => console.warn("[ai-client] hitCount 更新失败:", e instanceof Error ? e.message : e));
        const loggedModel = hit.model ?? profile.model;
        const usageLogId = await logAiUsage({
          feature: params.feature,
          userId: params.userId,
          model: loggedModel,
          requestedModel: profile.model,
          cacheHit: true,
          promptTokens: 0,
          completionTokens: 0,
          promptVersion: profile.promptVersion,
          costEstimate: null,
          latencyMs: 0,
          status: AI_CALL_STATUS.SUCCESS
        });
        return {
          result: hit.response as T,
          cached: true,
          generatedAt: hit.createdAt.toISOString(),
          model: loggedModel,
          usageLogId
        };
      }
    } catch (e) {
      console.warn("[ai-client] 缓存读取失败, 回退真实调用:", e instanceof Error ? e.message : e);
    }
  }

  const flightKey = `${cacheKey}:${params.userId}:${params.force ? "force" : "normal"}:${cacheResult}`;
  const existing = inFlight.get(flightKey);
  if (existing) return existing as Promise<AiChatResult<T>>;

  const promise = executeChat(params, profile, cacheKey, cacheResult);
  inFlight.set(flightKey, promise as Promise<AiChatResult<unknown>>);
  try {
    return await promise;
  } finally {
    inFlight.delete(flightKey);
  }
}

async function executeChat<T>(
  params: CallAiChatParams<T>,
  profile: ResolvedAiProfile,
  cacheKey: string,
  cacheResult: boolean
): Promise<AiChatResult<T>> {
  const url = `${chatBaseUrl()}/chat/completions`;
  const ttlMs = params.ttlMs ?? CACHE_TTL_MS;
  let messages = [...params.messages];
  let maxTokens = profile.maxTokens;

  for (let attempt = 0; attempt < 2; attempt++) {
    await assertAiReady(params.feature, params.userId);
    const startedAt = Date.now();
    let res: Response | undefined;
    let rawText = "";
    let lastUsage: UsageInfo = { promptTokens: 0, completionTokens: 0, promptCacheHitTokens: 0, promptCacheMissTokens: 0, reasoningTokens: 0 };
    let resolvedModel = profile.model;
    const logFailure = (message: string, u: UsageInfo = lastUsage, logCost = res?.ok ?? false) =>
      logAiUsage({
        feature: params.feature,
        userId: params.userId,
        model: resolvedModel,
        requestedModel: profile.model,
        cacheHit: false,
        ...u,
        promptVersion: profile.promptVersion,
        costEstimate: logCost ? estimateTokenCostUsd(u.promptTokens, u.completionTokens, resolvedModel, u.promptCacheHitTokens) : null,
        latencyMs: Date.now() - startedAt,
        status: AI_CALL_STATUS.FAILURE,
        errorMessage: message
      });

    try {
      const release = await llmHttpSemaphore.acquire();
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`
          },
          body: JSON.stringify(buildRequestBody(profile, messages, maxTokens, params.userId)),
          signal: AbortSignal.timeout(profile.timeoutMs)
        });
        rawText = await res.text().catch(() => "");
      } finally {
        release();
      }
    } catch (e) {
      const name = e instanceof Error ? e.name : "network";
      const apiErr = new AiCallError(`AI 服务请求失败 (${name})`, {
        aiCode: name === "TimeoutError" ? "TIMEOUT" : "NETWORK",
        retryable: true
      });
      await logFailure(apiErr.message);
      throw apiErr;
    }

    let body: ChatCompletion = {};
    let jsonOk = true;
    try {
      body = JSON.parse(rawText) as ChatCompletion;
    } catch {
      jsonOk = false;
    }
    const usage = parseUsage(body);
    resolvedModel = body.model || profile.model;
    lastUsage = usage;

    if (!res.ok) {
      const failure = httpFailure(res.status, res.headers.get("retry-after"));
      await logFailure(failure.message);
      throw failure;
    }
    if (!jsonOk) {
      await logFailure("AI 服务响应非合法 JSON", usage, false);
      throw new AiCallError("AI 服务响应异常 (非 JSON 响应)", {
        aiCode: "UPSTREAM_NON_JSON",
        retryable: true
      });
    }

    const choice = body.choices?.[0];
    const finishReason = choice?.finish_reason;
    const content = typeof choice?.message?.content === "string" ? choice.message.content : "";
    if (finishReason === "content_filter") {
      await logFailure("AI 输出触发内容安全拦截");
      throw new AiCallError("AI 输出未通过内容安全校验", {
        aiCode: "CONTENT_FILTERED",
        retryable: false
      });
    }
    if (finishReason === "length") {
      await logFailure("AI 输出因 max_tokens 截断 (finish_reason=length)");
      if (attempt === 0) {
        maxTokens = Math.min(32_768, maxTokens * 2);
        messages = [...params.messages, { role: "user", content: "上一次回答因长度被截断。请压缩冗余措辞，完整输出要求的 JSON 对象。" }];
        continue;
      }
      throw new AiCallError("AI 输出长度超限，请缩小分析范围", { aiCode: "OUTPUT_TRUNCATED", retryable: false });
    }
    if (!content.trim()) {
      await logFailure("AI 服务返回为空");
      if (attempt === 0) {
        messages = [...params.messages, { role: "user", content: "上一次返回为空。请只输出非空 JSON 对象，不要输出解释性前言或 Markdown 代码块。" }];
        continue;
      }
      throw new AiCallError("AI 服务返回为空", { aiCode: "AI_EMPTY_OUTPUT", retryable: true });
    }

    let parsed: T;
    try {
      parsed = params.parse(content);
    } catch (e) {
      const reason = errorSummaryForLog(e);
      await logFailure(`AI 输出校验失败 (${reason})`);
      if (attempt === 0) {
        messages = [
          ...params.messages,
          {
            role: "user",
            content: `上一次输出未通过程序校验：${reason.slice(0, 600)}。请只修正这些问题，严格按 JSON 示例输出；数字和金额必须使用指定的事实占位符，正文引文必须逐字来自所标页码。`
          }
        ];
        continue;
      }
      throw new AiCallError("AI 输出未通过结构与原文校验，请重新生成", {
        aiCode: "AI_OUTPUT_INVALID",
        retryable: false
      });
    }

    if (cacheResult) {
      const expiresAt = new Date(Date.now() + ttlMs);
      try {
        await prisma.aiResponseCache.upsert({
          where: { cacheKey },
          create: {
            cacheKey,
            feature: params.feature,
            model: resolvedModel,
            response: parsed as Prisma.InputJsonValue,
            expiresAt
          },
          update: {
            model: resolvedModel,
            response: parsed as Prisma.InputJsonValue,
            expiresAt,
            hitCount: 0
          }
        });
      } catch (e) {
        console.warn("[ai-client] 缓存写入失败 (不影响主流程):", e instanceof Error ? e.message : e);
      }
    }

    const usageLogId = await logAiUsage({
      feature: params.feature,
      userId: params.userId,
      model: resolvedModel,
      requestedModel: profile.model,
      cacheHit: false,
      ...usage,
      promptVersion: profile.promptVersion,
      costEstimate: estimateTokenCostUsd(usage.promptTokens, usage.completionTokens, resolvedModel, usage.promptCacheHitTokens),
      latencyMs: Date.now() - startedAt,
      status: AI_CALL_STATUS.SUCCESS
    });

    return {
      result: parsed,
      cached: false,
      generatedAt: new Date().toISOString(),
      model: resolvedModel,
      usageLogId
    };
  }

  throw new AiCallError("AI 调用未完成", { aiCode: "AI_UNKNOWN", retryable: false });
}
