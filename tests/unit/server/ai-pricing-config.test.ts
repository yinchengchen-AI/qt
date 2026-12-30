import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiTask } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";

const configState = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  refreshValues: new Map<string, unknown>(),
  events: [] as string[],
}));

const db = vi.hoisted(() => ({
  hourlyCounts: new Map<string, number>(),
  createdTasks: [] as Array<Record<string, unknown>>,
  updateManyCalls: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
  claimBatches: [] as Array<Array<Record<string, unknown>>>,
}));

const baseUser: SessionUser = {
  id: "u1",
  employeeNo: "S1",
  name: "测试销售",
  email: "s1@example.com",
  roleCode: "SALES",
  permissions: [],
};

const sessionState = vi.hoisted(() => ({
  user: {
    id: "u1",
    employeeNo: "S1",
    name: "测试销售",
    email: "s1@example.com",
    roleCode: "SALES",
    permissions: [],
  } as SessionUser,
}));

function makeTask(overrides: Record<string, unknown> = {}): AiTask {
  const now = new Date();
  return {
    id: "task-base",
    kind: "CONTRACT_PREFILL",
    status: "PENDING",
    stage: "QUEUED",
    dedupeKey: "dedupe-1",
    inputFingerprint: "fp-1",
    cacheScope: "scope-1",
    requestedById: "u1",
    entityType: "Attachment",
    entityId: "att-1",
    attachmentId: "att-1",
    mode: "CREATE",
    options: {},
    result: null,
    outcome: null,
    usageLogId: null,
    errorCode: null,
    errorMessage: null,
    attemptCount: 0,
    maxAttempts: 2,
    runAfter: now,
    leaseUntil: null,
    startedAt: null,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as AiTask;
}

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {
    configState.events.push("refresh");
    for (const [key, value] of configState.refreshValues) {
      configState.values.set(key, value);
    }
    configState.refreshValues.clear();
  }),
  getConfig: vi.fn((key: string) => configState.values.get(key)),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    role: { findUnique: vi.fn(async () => ({ permissions: [] })) },
    user: {
      findFirst: vi.fn(async () => {
        configState.events.push("loadUser");
        return {
          id: "u1",
          employeeNo: "S1",
          name: "测试销售",
          email: "s1@example.com",
          role: { code: "SALES", permissions: [] },
        };
      }),
    },
    attachment: {
      findFirst: vi.fn(async () => ({ id: "att-1", contractId: "c-1", deletedAt: null })),
    },
    aiTask: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async (args: { where: { status?: unknown; kind?: string } }) => {
        if (args.where.status) return 0;
        return db.hourlyCounts.get(args.where.kind ?? "") ?? 0;
      }),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.createdTasks.push(args.data);
        return makeTask({ ...args.data, id: `task-${db.createdTasks.length}` });
      }),
      updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        db.updateManyCalls.push(args);
        return { count: 1 };
      }),
    },
    $queryRaw: vi.fn(async () => {
      configState.events.push("query");
      return db.claimBatches.shift() ?? [];
    }),
  },
}));

vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => sessionState.user),
}));

vi.mock("@/server/storage/presign", () => ({
  getAttachmentForRead: vi.fn(async () => ({ id: "att-1", deletedAt: null, contractId: "c-1" })),
  canReadAttachment: vi.fn(async () => true),
}));

vi.mock("@/server/services/ai/contract-prefill", () => ({
  validatePrefillTarget: vi.fn(async () => ({
    mode: "CREATE",
    attachment: { id: "att-1", originalName: "合同.pdf", contractId: null },
    contract: null,
  })),
  computePrefillMeta: vi.fn(async () => ({
    cacheScope: "scope-1",
    inputFingerprint: "fp-1",
    sha256: "a".repeat(64),
  })),
  runPrefillProposalWorkflow: vi.fn(async () => {
    throw new Error("开关关闭时不应进入预填工作流");
  }),
}));

vi.mock("@/server/services/ai/contract-review", () => ({
  computeReviewFingerprintInfo: vi.fn(async () => ({
    cacheScope: "review-scope",
    inputFingerprint: "review-fp",
    sha256: "b".repeat(64),
  })),
  listReviewAttachments: vi.fn(async () => []),
  loadReviewTarget: vi.fn(async () => ({ id: "c-1", ownerUserId: "u1", status: "DRAFT", deletedAt: null })),
  runReviewWorkflow: vi.fn(async () => ({ result: { ok: true }, usageLogId: "log-1", inputFingerprint: "review-fp" })),
  toReviewTaskView: vi.fn((task: unknown) => task),
}));

vi.mock("@/server/services/ai/task-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/services/ai/task-runner")>();
  return {
    ...actual,
    kickAiWorker: vi.fn(() => {}),
  };
});

import { estimateTokenCostUsd, estimateOcrCostUsd } from "@/server/services/ai/pricing";
import {
  buildCapabilities,
  buildCapabilitiesFromValues,
  enqueuePrefillTask,
  enqueueReviewTask,
  getContractReviewPageState,
  runScheduledAiWorker,
} from "@/server/services/ai/orchestrator";
import { runClaimedAiTask } from "@/server/services/ai/task-runner";
import {
  runPrefillProposalWorkflow,
  validatePrefillTarget,
} from "@/server/services/ai/contract-prefill";
import { GET as capabilitiesGET } from "@/app/api/ai/capabilities/route";

beforeEach(() => {
  vi.clearAllMocks();
  configState.values.clear();
  configState.refreshValues.clear();
  configState.events.length = 0;
  db.hourlyCounts.clear();
  db.createdTasks.length = 0;
  db.updateManyCalls.length = 0;
  db.claimBatches.length = 0;
  sessionState.user = { ...baseUser };
  vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
  vi.stubEnv("DEEPSEEK_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_PREFILL_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_REVIEW_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AI 单价配置化", () => {
  beforeEach(() => {
    configState.values.set("ai.modelPricesUsdPer1M", {
      "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
    });
    configState.values.set("ai.ocrPriceUsdPerPage", "0.000225");
  });

  it("修改单价配置后 Token 成本按新单价计算", () => {
    expect(estimateTokenCostUsd(1_000_000, 1_000_000, "deepseek-flash", 0)).toBeCloseTo(1.5, 4);
    configState.values.set("ai.modelPricesUsdPer1M", {
      "deepseek-flash": { cacheHit: "0.01", cacheMiss: "2.00", completion: "5.00" },
    });
    expect(estimateTokenCostUsd(1_000_000, 1_000_000, "deepseek-flash", 0)).toBeCloseTo(7, 6);
  });

  it("缓存命中单价同样按模型覆盖, 未覆盖模型仍用内置单价", () => {
    configState.values.set("ai.modelPricesUsdPer1M", {
      "deepseek-flash": { cacheHit: "0.0123456", cacheMiss: "2.00", completion: "5.00" },
    });
    expect(estimateTokenCostUsd(1_000_000, 0, "deepseek-flash", 1_000_000)).toBe(0.012346);
    expect(estimateTokenCostUsd(1_000_000, 1_000_000, "deepseek-v4-pro", 0)).toBeCloseTo(5.28, 6);
  });

  it("OCR 单价读取配置", () => {
    configState.values.set("ai.ocrPriceUsdPerPage", "0.001");
    expect(estimateOcrCostUsd(100)).toBeCloseTo(0.1, 6);
  });

  it("OCR 单价配置缺失时回退内置单价", () => {
    configState.values.delete("ai.ocrPriceUsdPerPage");
    expect(estimateOcrCostUsd(100)).toBeCloseTo(0.0225, 6);
  });
});

describe("AI capabilities 配置", () => {
  it("buildCapabilitiesFromValues 按入参计算场景开关与小时限额", () => {
    expect(
      buildCapabilitiesFromValues({
        globalOn: true,
        prefillOn: false,
        reviewOn: true,
        prefillLimit: 8,
        reviewLimit: 11,
      })
    ).toEqual({
      configured: true,
      enabled: { prefill: false, review: true, businessReport: true },
      limits: { prefillPerHour: 8, reviewPerHour: 11 },
    });
  });

  it("buildCapabilitiesFromValues 在 globalOn=false 时 configured 必为 false", () => {
    const cap = buildCapabilitiesFromValues({
      globalOn: false,
      prefillOn: true,
      reviewOn: true,
      prefillLimit: 8,
      reviewLimit: 11,
    });
    expect(process.env.DEEPSEEK_API_KEY).toBe("test-key");
    expect(cap.configured).toBe(false);
  });

  it("buildCapabilities 同步读取在线配置且保留 env 报告开关", () => {
    configState.values.set("ai.enabled", true);
    configState.values.set("ai.prefillEnabled", false);
    configState.values.set("ai.reviewEnabled", true);
    configState.values.set("ai.prefillHourlyLimit", 8);
    configState.values.set("ai.reviewHourlyLimit", 6);
    vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "false");
    expect(buildCapabilities()).toEqual({
      configured: true,
      enabled: { prefill: false, review: true, businessReport: false },
      limits: { prefillPerHour: 8, reviewPerHour: 6 },
    });

    configState.values.set("ai.enabled", false);
    expect(buildCapabilities().configured).toBe(false);
  });

  it("buildCapabilities 未配置在线值时回退默认开关与限额", () => {
    expect(buildCapabilities()).toEqual({
      configured: true,
      enabled: { prefill: true, review: true, businessReport: true },
      limits: { prefillPerHour: 30, reviewPerHour: 20 },
    });
  });
});

describe("AI 开关与小时限额接入任务链路", () => {
  it("预填入队使用在线 prefillHourlyLimit 执行真实小时限额拦截", async () => {
    configState.values.set("ai.prefillHourlyLimit", 8);
    db.hourlyCounts.set("CONTRACT_PREFILL", 7);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).resolves.toMatchObject({
      status: "PENDING",
      reused: false,
    });
    expect(db.createdTasks).toHaveLength(1);

    db.hourlyCounts.set("CONTRACT_PREFILL", 8);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 429,
    });
    expect(db.createdTasks).toHaveLength(1);
  });

  it("研判入队使用在线 reviewHourlyLimit 执行真实小时限额拦截", async () => {
    configState.values.set("ai.reviewHourlyLimit", 3);
    db.hourlyCounts.set("CONTRACT_REVIEW", 2);
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).resolves.toMatchObject({
      status: "PENDING",
      reused: false,
    });
    expect(db.createdTasks).toHaveLength(1);

    db.hourlyCounts.set("CONTRACT_REVIEW", 3);
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).rejects.toMatchObject({
      status: 429,
    });
    expect(db.createdTasks).toHaveLength(1);
  });

  it("小时限额未覆盖时分别回退预填 30、研判 20", async () => {
    db.hourlyCounts.set("CONTRACT_PREFILL", 29);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).resolves.toMatchObject({
      status: "PENDING",
    });
    db.hourlyCounts.set("CONTRACT_PREFILL", 30);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 429,
    });

    db.hourlyCounts.set("CONTRACT_REVIEW", 19);
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).resolves.toMatchObject({
      status: "PENDING",
    });
    db.hourlyCounts.set("CONTRACT_REVIEW", 20);
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).rejects.toMatchObject({
      status: 429,
    });
  });

  it("预填开关关闭只拦截预填, 研判仍可入队且不查预填目标", async () => {
    configState.values.set("ai.prefillEnabled", false);
    configState.values.set("ai.reviewEnabled", true);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 503,
    });
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).resolves.toMatchObject({
      status: "PENDING",
    });
    expect(validatePrefillTarget).not.toHaveBeenCalled();
    expect(db.createdTasks).toHaveLength(1);
  });

  it("全局 AI 开关在线关闭时即使 env 为 true 也拦截预填与研判", async () => {
    configState.values.set("ai.enabled", false);
    configState.values.set("ai.prefillEnabled", true);
    configState.values.set("ai.reviewEnabled", true);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 503,
    });
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).rejects.toMatchObject({
      status: 503,
    });
    expect(db.createdTasks).toHaveLength(0);
    expect(validatePrefillTarget).not.toHaveBeenCalled();
  });

  it("预填入队在场景开关判定前刷新在线配置", async () => {
    configState.values.set("ai.prefillEnabled", true);
    configState.refreshValues.set("ai.prefillEnabled", false);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 503,
    });
    expect(db.createdTasks).toHaveLength(0);
  });

  it("研判入队在场景开关判定前刷新在线配置", async () => {
    configState.values.set("ai.reviewEnabled", true);
    configState.refreshValues.set("ai.reviewEnabled", false);
    await expect(enqueueReviewTask(baseUser, "c-1", { attachmentId: "att-1" })).rejects.toMatchObject({
      status: 503,
    });
    expect(db.createdTasks).toHaveLength(0);
  });

  it("预填入队的 hourlyLimit 读取刷新后的配置", async () => {
    configState.values.set("ai.prefillHourlyLimit", 30);
    configState.refreshValues.set("ai.prefillHourlyLimit", 4);
    db.hourlyCounts.set("CONTRACT_PREFILL", 4);
    await expect(enqueuePrefillTask(baseUser, { attachmentId: "att-1", mode: "CREATE" })).rejects.toMatchObject({
      status: 429,
    });
    expect(db.createdTasks).toHaveLength(0);
  });

  it("场景任务执行器在加载用户与断言开关前刷新配置", async () => {
    configState.values.set("ai.prefillEnabled", true);
    configState.refreshValues.set("ai.prefillEnabled", false);
    const task = makeTask({ kind: "CONTRACT_PREFILL", status: "RUNNING", attemptCount: 1 });

    await expect(runClaimedAiTask(task)).resolves.toBe("FAILED");
    expect(configState.events.slice(0, 2)).toEqual(["refresh", "loadUser"]);
    expect(db.updateManyCalls[0]?.data).toMatchObject({
      status: "FAILED",
      errorMessage: "合同 PDF 预填功能已停用",
    });
    expect(runPrefillProposalWorkflow).not.toHaveBeenCalled();
  });

  it("定时 worker 在扫描任务前先刷新在线配置", async () => {
    await expect(runScheduledAiWorker()).resolves.toMatchObject({
      job: "ai-task-worker",
      created: 0,
      scanned: 0,
    });
    expect(configState.events).toEqual(["refresh", "query"]);
  });

  it("capabilities 路由在组装响应前刷新在线配置", async () => {
    configState.values.set("ai.enabled", true);
    configState.values.set("ai.reviewEnabled", true);
    configState.values.set("ai.reviewHourlyLimit", 20);
    configState.refreshValues.set("ai.reviewEnabled", false);
    configState.refreshValues.set("ai.reviewHourlyLimit", 6);

    const res = await capabilitiesGET(new Request("http://localhost/api/ai/capabilities"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { enabled: { review: boolean }; limits: { reviewPerHour: number } };
    };
    expect(body.data.enabled.review).toBe(false);
    expect(body.data.limits.reviewPerHour).toBe(6);
  });

  it("研判页面状态在读取 capabilities 前刷新在线配置", async () => {
    configState.values.set("ai.enabled", true);
    configState.values.set("ai.reviewEnabled", true);
    configState.values.set("ai.reviewHourlyLimit", 20);
    configState.refreshValues.set("ai.reviewEnabled", false);
    configState.refreshValues.set("ai.reviewHourlyLimit", 6);

    const state = await getContractReviewPageState(baseUser, "c-1");
    expect(state.capabilities.enabled.review).toBe(false);
    expect(state.capabilities.limits.reviewPerHour).toBe(6);
  });
});
