import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.hoisted(() => {
  process.env.DEEPSEEK_API_KEY = "test-key";
  delete process.env.DEEPSEEK_MODEL;
  delete process.env.DEEPSEEK_EXTRACT_MODEL;
  delete process.env.DEEPSEEK_REVIEW_MODEL;
});

const db = vi.hoisted(() => ({
  cacheRow: null as null | {
    id: string; cacheKey: string; feature: string; model: string | null; response: unknown;
    hitCount: number; expiresAt: Date; createdAt: Date;
  },
  findUniqueCalls: 0,
  updateCalls: 0,
  upsertCalls: 0,
  upsertData: [] as Array<Record<string, unknown>>,
  createFails: false,
  spent: "0",
  logSeq: 0,
  logs: [] as Array<Record<string, unknown>>
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    aiResponseCache: {
      findUnique: async () => { db.findUniqueCalls += 1; return db.cacheRow; },
      update: async () => { db.updateCalls += 1; return {}; },
      upsert: async (args: { create: Record<string, unknown> }) => {
        db.upsertCalls += 1;
        db.upsertData.push(args.create);
        return {};
      }
    },
    aiUsageLog: {
      aggregate: async () => ({ _sum: { costEstimate: db.spent } }),
      create: async (args: { data: Record<string, unknown> }) => {
        if (db.createFails) throw new Error("db down");
        db.logs.push(args.data);
        db.logSeq += 1;
        return { id: `log-${db.logSeq}` };
      }
    }
  }
}));

vi.mock("@/server/services/ai/budget", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/services/ai/budget")>();
  return { ...mod, recordBudgetWarningIfCrossed: vi.fn(async () => {}) };
});

import { AI_FEATURE, AiCallError, callAiChat, computeCacheKey, estimateCostUsd, normalizePayload } from "@/server/services/ai/client";

function fetchImpl(status: number, body: unknown, headers?: Record<string, string>) {
  const fn = vi.fn().mockImplementation(async () => new Response(
    typeof body === "string" ? body : JSON.stringify(body),
    { status, headers: { "Content-Type": "application/json", ...headers } }
  ));
  vi.stubGlobal("fetch", fn);
  return fn;
}

function callOnce(overrides?: Partial<Parameters<typeof callAiChat<{ summary: string }>>[0]>) {
  return callAiChat<{ summary: string }>({
    feature: AI_FEATURE.CONTRACT_EXTRACT,
    profile: "EXTRACT",
    userId: "u1",
    cacheScope: "u1",
    payload: { contractNo: "QT-2026-001" },
    messages: [{ role: "user", content: "输出 json: {\"summary\": string}" }],
    parse: (c) => JSON.parse(c) as { summary: string },
    ...overrides
  });
}

beforeEach(() => {
  vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
  vi.stubEnv("DEEPSEEK_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_PREFILL_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_REVIEW_ENABLED", "true");
  vi.stubEnv("AI_DAILY_COST_LIMIT_USD", "5");
  db.cacheRow = null;
  db.findUniqueCalls = 0;
  db.updateCalls = 0;
  db.upsertCalls = 0;
  db.upsertData = [];
  db.createFails = false;
  db.spent = "0";
  db.logSeq = 0;
  db.logs = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("computeCacheKey / estimateCostUsd", () => {
  it("对象 key 顺序无关, promptVersion/cacheScope/model 参与隔离", () => {
    const a = { x: 1, y: { b: 2, a: 1 } };
    const b = { y: { a: 1, b: 2 }, x: 1 };
    expect(JSON.stringify(normalizePayload(a))).toBe(JSON.stringify(normalizePayload(b)));
    const k = computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, "m", a, "s1", "v1");
    expect(computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, "m", b, "s1", "v1")).toBe(k);
    expect(computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, "m", a, "s1", "v2")).not.toBe(k);
    expect(computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, "m", a, "s2", "v1")).not.toBe(k);
  });

  it("高峰刊例与缓存命中折扣估算正确", () => {
    expect(estimateCostUsd(1_000_000, 1_000_000)).toBeCloseTo(1.5, 6);
    expect(estimateCostUsd(1_000_000, 1_000_000, "deepseek-v4-pro")).toBeCloseTo(5.28, 6);
    expect(estimateCostUsd(1_000_000, 1_000_000, "deepseek-flash", 1_000_000)).toBeCloseTo(1.206, 6);
  });
});

describe("callAiChat 参数、缓存与日志", () => {
  it("非思考 EXTRACT 显式传参并记录真实 model/tokens/成本与 usageLogId", async () => {
    const fn = fetchImpl(200, {
      model: "deepseek-flash-actual",
      choices: [{ finish_reason: "stop", message: { content: '{"summary":"s"}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens_details: { reasoning_tokens: 0 } }
    });
    const r = await callOnce();
    expect(r).toMatchObject({ result: { summary: "s" }, cached: false, model: "deepseek-flash-actual", usageLogId: "log-1" });
    expect(fn).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fn.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({
      model: "deepseek-flash", thinking: { type: "disabled" }, temperature: 0,
      max_tokens: 8192, user_id: "u1", response_format: { type: "json_object" }
    });
    expect(body.tools).toBeUndefined();
    expect(db.upsertData[0]).toMatchObject({ model: "deepseek-flash-actual" });
    expect(db.logs[0]).toMatchObject({
      status: "SUCCESS", model: "deepseek-flash-actual", requestedModel: "deepseek-flash",
      promptTokens: 100, completionTokens: 50, promptCacheHitTokens: 20, promptCacheMissTokens: 80
    });
  });

  it("REVIEW 开启思考模式时不传 temperature, 传 low reasoning_effort", async () => {
    const fn = fetchImpl(200, {
      model: "deepseek-v4-pro",
      choices: [{ finish_reason: "stop", message: { content: '{"summary":"deep"}' } }],
      usage: { prompt_tokens: 500, completion_tokens: 200, completion_tokens_details: { reasoning_tokens: 80 } }
    });
    const r = await callOnce({ profile: "REVIEW", feature: AI_FEATURE.CONTRACT_REVIEW, cacheResult: false });
    expect(r.model).toBe("deepseek-v4-pro");
    const body = JSON.parse(String(fn.mock.calls[0]![1]?.body));
    expect(body.thinking).toEqual({ type: "enabled" });
    expect(body.reasoning_effort).toBe("low");
    expect(body.temperature).toBeUndefined();
    expect(body.max_tokens).toBe(16384);
    expect(db.upsertCalls).toBe(0);
    expect(db.logs[0]).toMatchObject({ reasoningTokens: 80 });
  });

  it("缓存命中不调 fetch, 使用缓存记录的真实 model 并写本次命中日志", async () => {
    const fn = fetchImpl(200, {});
    const key = computeCacheKey(AI_FEATURE.CONTRACT_EXTRACT, "deepseek-flash", { contractNo: "QT-2026-001" }, "u1", "contract-extract-v1");
    db.cacheRow = {
      id: "c1", cacheKey: key, feature: AI_FEATURE.CONTRACT_EXTRACT, model: "deepseek-flash-cached",
      response: { summary: "缓存" }, hitCount: 1, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date("2026-12-01T00:00:00Z")
    };
    const r = await callOnce();
    expect(r).toMatchObject({ cached: true, model: "deepseek-flash-cached", usageLogId: "log-1" });
    expect(fn).not.toHaveBeenCalled();
    expect(db.logs[0]).toMatchObject({ cacheHit: true, promptTokens: 0, model: "deepseek-flash-cached" });
  });

  it("force=true 跳过缓存读取但仍写缓存", async () => {
    fetchImpl(200, { choices: [{ finish_reason: "stop", message: { content: '{"summary":"新"}' } }] });
    const r = await callOnce({ force: true });
    expect(r.cached).toBe(false);
    expect(db.findUniqueCalls).toBe(0);
    expect(db.upsertCalls).toBe(1);
  });
});

describe("callAiChat 失败与修复边界", () => {
  it("网络异常不内重试, retryable=true 并写 FAILURE", async () => {
    const fn = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fn);
    await expect(callOnce()).rejects.toMatchObject({ status: 502, retryable: true, aiCode: "TIMEOUT" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(db.logs).toHaveLength(1);
    expect(db.logs[0]).toMatchObject({ status: "FAILURE", cacheHit: false });
  });

  it("HTTP 429 映射 retryable 并解析 Retry-After", async () => {
    fetchImpl(429, {}, { "Retry-After": "2" });
    try {
      await callOnce();
      throw new Error("should throw");
    } catch (e) {
      expect(e).toBeInstanceOf(AiCallError);
      expect(e).toMatchObject({ retryable: true, aiCode: "RATE_LIMITED", retryAfterMs: 2000 });
    }
  });

  it("解析失败修复一次后仍失败: 两次 HTTP 都按真实 token 记失败日志", async () => {
    const fn = fetchImpl(200, {
      model: "deepseek-flash",
      choices: [{ finish_reason: "stop", message: { content: "not json" } }],
      usage: { prompt_tokens: 321, completion_tokens: 45 }
    });
    await expect(callOnce()).rejects.toMatchObject({ aiCode: "AI_OUTPUT_INVALID", retryable: false });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(db.logs).toHaveLength(2);
    for (const log of db.logs) {
      expect(log).toMatchObject({ status: "FAILURE", promptTokens: 321, completionTokens: 45 });
      expect(Number(log.costEstimate)).toBeGreaterThan(0);
    }
    const secondBody = JSON.parse(String(fn.mock.calls[1]![1]?.body));
    expect(secondBody.messages).toHaveLength(2);
    expect(secondBody.messages[0].content).toBe("输出 json: {\"summary\": string}");
  });

  it("finish_reason=length 触发一次加倍 max_tokens 修复", async () => {
    const fn = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: '{"sum' } }], usage: { prompt_tokens: 10, completion_tokens: 8192 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ model: "deepseek-flash", choices: [{ finish_reason: "stop", message: { content: '{"summary":"ok"}' } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }), { status: 200 }));
    vi.stubGlobal("fetch", fn);
    const r = await callOnce();
    expect(r.result).toEqual({ summary: "ok" });
    const secondBody = JSON.parse(String(fn.mock.calls[1]![1]?.body));
    expect(secondBody.max_tokens).toBe(16384);
  });

  it("预算超限或全局开关关闭时不发 fetch", async () => {
    const fn = fetchImpl(200, {});
    db.spent = "5.000001";
    await expect(callOnce()).rejects.toMatchObject({ status: 503, aiCode: "BUDGET_EXCEEDED" });
    db.spent = "0";
    vi.stubEnv("DEEPSEEK_ENABLED", "false");
    await expect(callOnce()).rejects.toMatchObject({ status: 503, aiCode: "AI_DISABLED" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("日志写库失败只 warn 不阻塞结果", async () => {
    fetchImpl(200, { choices: [{ finish_reason: "stop", message: { content: '{"summary":"s"}' } }] });
    db.createFails = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = await callOnce();
      expect(r.result).toEqual({ summary: "s" });
      expect(r.usageLogId).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});
