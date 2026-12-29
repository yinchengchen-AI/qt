import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async () => [] as Array<{ key: string; value: unknown }>),
  upsert: vi.fn(async () => ({})),
  deleteMany: vi.fn(async () => ({ count: 0 })),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: mocks.findMany, upsert: mocks.upsert, deleteMany: mocks.deleteMany },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ systemConfig: { upsert: mocks.upsert, deleteMany: mocks.deleteMany } })
    ),
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

import { CONFIG_SPECS, getConfigSpec } from "@/lib/shared/system-config-schema";
import {
  ensureConfigFresh,
  getConfig,
  loadOverridesIntoCache,
  parseEnvValue,
  _resetConfigCacheForTests,
} from "@/server/services/system/config";

function mustSpec(key: string) {
  const spec = getConfigSpec(key);
  if (!spec) throw new Error(`未找到测试参数定义: ${key}`);
  return spec;
}

function deferredRows() {
  type Row = { key: string; value: unknown };
  let resolveInner: ((rows: Row[]) => void) | undefined;
  let rejectInner: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<Row[]>((resolve, reject) => {
    resolveInner = resolve;
    rejectInner = reject;
  });
  return {
    promise,
    resolve: (rows: Row[]) => resolveInner?.(rows),
    reject: (reason?: unknown) => rejectInner?.(reason),
  };
}

describe("参数引擎 CONFIG_SPECS 与读取缓存", () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    _resetConfigCacheForTests();
    vi.clearAllMocks();
    mocks.findMany.mockReset();
    mocks.findMany.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...OLD_ENV };
  });

  it("共 23 个白名单参数且 scope 数量正确（system=10, operationLog=1, ai=12）", () => {
    expect(CONFIG_SPECS).toHaveLength(23);
    expect(CONFIG_SPECS.filter((s) => s.scope === "system")).toHaveLength(10);
    expect(CONFIG_SPECS.filter((s) => s.scope === "operationLog")).toHaveLength(1);
    expect(CONFIG_SPECS.filter((s) => s.scope === "ai")).toHaveLength(12);
  });

  it("三级回退 DB 覆盖 > env > 默认；缓存 TTL 内只查一次库", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    mocks.findMany.mockResolvedValue([{ key: "message.archiveAfterReadDays", value: 60 }]);
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(60);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    _resetConfigCacheForTests();
    mocks.findMany.mockResolvedValue([]);
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    delete process.env.MESSAGE_ARCHIVE_AFTER_DAYS;
    expect(getConfig("message.archiveAfterReadDays")).toBe(90);
  });

  it("DB 覆盖值不符合 Zod 约束时回退默认且写权限声明存在", async () => {
    mocks.findMany.mockResolvedValue([{ key: "operationLog.retentionYears", value: 1 }]);
    await ensureConfigFresh();
    expect(getConfig("operationLog.retentionYears")).toBe(5);
    expect(getConfigSpec("operationLog.retentionYears")?.writePermission).toEqual({ resource: "OPERATION_LOG", action: "UPDATE" });
  });

  it("所有 defaultValue 通过自身 schema 校验，key 唯一且写权限按 scope 划分", () => {
    expect(new Set(CONFIG_SPECS.map((s) => s.key)).size).toBe(23);
    for (const spec of CONFIG_SPECS) {
      expect(spec.schema.safeParse(spec.defaultValue).success).toBe(true);
      const resource = spec.scope === "system"
        ? "SYSTEM_CONFIG"
        : spec.scope === "ai"
          ? "AI_USAGE"
          : "OPERATION_LOG";
      expect(spec.writePermission).toEqual({ resource, action: "UPDATE" });
    }
    expect(CONFIG_SPECS.some((s) => s.envKey === "DEEPSEEK_API_KEY" || s.envKey === "CRON_SECRET")).toBe(false);
    expect(mustSpec("ai.dailyCostLimitUsd")).toMatchObject({
      envKey: "AI_DAILY_COST_LIMIT_USD",
      defaultValue: "5",
    });
  });

  it("daysList 校验 1~5 个 1~365 整数并去重降序转换", () => {
    const schema = mustSpec("contract.expireRemindDays").schema;
    expect(schema.safeParse([1, 30, 7, 7])).toEqual({ success: true, data: [30, 7, 1] });
    expect(schema.safeParse([]).success).toBe(false);
    expect(schema.safeParse([1, 2, 3, 4, 5, 6]).success).toBe(false);
    expect(schema.safeParse([0]).success).toBe(false);
    expect(schema.safeParse([366]).success).toBe(false);
    expect(schema.safeParse([1.5]).success).toBe(false);
  });

  it("非法 DB 值依次回退 env 与默认，非法 env 再回退默认且布尔 false 生效", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    process.env.DEEPSEEK_ENABLED = "false";
    process.env.AI_DAILY_COST_LIMIT_USD = "12.5";
    mocks.findMany.mockResolvedValue([
      { key: "message.archiveAfterReadDays", value: 2 },
      { key: "ai.enabled", value: "yes" },
      { key: "ai.dailyCostLimitUsd", value: "0" },
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await ensureConfigFresh();

    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    expect(getConfig("ai.enabled")).toBe(false);
    expect(getConfig("ai.dailyCostLimitUsd")).toBe("12.5");

    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "not-a-number";
    expect(getConfig("message.archiveAfterReadDays")).toBe(90);
    expect(warn).toHaveBeenCalled();
  });

  it("缓存未加载时 getConfig 保持同步并回退 env/默认，parseEnvValue 按类型转换", () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "45";
    expect(getConfig("message.archiveAfterReadDays")).toBe(45);
    expect(mocks.findMany).not.toHaveBeenCalled();
    for (const spec of CONFIG_SPECS) {
      expect(() => getConfig(spec.key)).not.toThrow();
      expect(spec.schema.safeParse(getConfig(spec.key)).success).toBe(true);
    }

    expect(parseEnvValue(mustSpec("ai.enabled"), "false")).toBe(false);
    expect(parseEnvValue(mustSpec("ai.enabled"), "true")).toBe(true);
    expect(parseEnvValue(mustSpec("message.archiveAfterReadDays"), "60")).toBe(60);
    expect(parseEnvValue(mustSpec("contract.expireRemindDays"), "30, 7,1")).toEqual([30, 7, 1]);
    expect(parseEnvValue(mustSpec("ai.budgetMode"), "BLOCK")).toBe("BLOCK");
    expect(() => getConfig("not.registered")).toThrow("未注册的系统参数: not.registered");
  });

  it("并发 ensureConfigFresh 共享加载且超过 15s TTL 后重新查库", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let release: (() => void) | undefined;
    const pending = new Promise<Array<{ key: string; value: unknown }>>((resolve) => {
      release = () => resolve([{ key: "message.archiveAfterReadDays", value: 60 }]);
    });
    mocks.findMany.mockReturnValueOnce(pending);

    const first = ensureConfigFresh();
    const second = ensureConfigFresh();
    expect(first).toBe(second);
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([first, second]);
    expect(getConfig("message.archiveAfterReadDays")).toBe(60);

    now += 14_999;
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    mocks.findMany.mockResolvedValueOnce([{ key: "message.archiveAfterReadDays", value: 120 }]);
    now += 1;
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
  });

  it("读库 reject 时 console.warn 并写入空覆盖缓存回退 env/默认，15s 内不反复查库", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.findMany.mockRejectedValueOnce(new Error("db temporarily unavailable"));

    await expect(ensureConfigFresh()).resolves.toBeUndefined();
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    expect(getConfig("invoice.overdueRemindDays")).toBe(30);
    expect(warn).toHaveBeenCalledTimes(1);

    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
  });

  it("mock prisma 缺少 systemConfig 导致同步抛错时同样容错回退默认值", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.findMany.mockImplementationOnce(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'findMany')");
    });

    await expect(ensureConfigFresh()).resolves.toBeUndefined();
    expect(getConfig("invoice.overdueRemindDays")).toBe(30);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reset 后旧加载晚到 resolve 不覆盖 reset 后新加载的值", async () => {
    const oldQuery = deferredRows();
    const newQuery = deferredRows();
    mocks.findMany
      .mockReturnValueOnce(oldQuery.promise)
      .mockReturnValueOnce(newQuery.promise);

    const oldLoad = ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    _resetConfigCacheForTests();
    const newLoad = ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);

    newQuery.resolve([{ key: "message.archiveAfterReadDays", value: 120 }]);
    await newLoad;
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);

    oldQuery.resolve([{ key: "message.archiveAfterReadDays", value: 60 }]);
    await oldLoad;
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
  });

  it("写后直刷 loadOverridesIntoCache 不被先发起但晚到的旧 ensureConfigFresh 覆盖", async () => {
    const preWriteQuery = deferredRows();
    mocks.findMany
      .mockReturnValueOnce(preWriteQuery.promise)
      .mockResolvedValueOnce([{ key: "message.archiveAfterReadDays", value: 120 }]);

    const preWriteLoad = ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    await loadOverridesIntoCache();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);

    preWriteQuery.resolve([{ key: "message.archiveAfterReadDays", value: 60 }]);
    await preWriteLoad;
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
  });

  it("reset 后旧加载晚到 reject 不写入带新 loadedAt 的空缓存而阻断后续查库", async () => {
    delete process.env.MESSAGE_ARCHIVE_AFTER_DAYS;
    const oldQuery = deferredRows();
    mocks.findMany
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValueOnce([{ key: "message.archiveAfterReadDays", value: 120 }]);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const oldLoad = ensureConfigFresh();
    _resetConfigCacheForTests();

    oldQuery.reject(new Error("stale query failed after reset"));
    await expect(oldLoad).resolves.toBeUndefined();
    expect(getConfig("message.archiveAfterReadDays")).toBe(90);

    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
  });

  it("新缓存已生效后旧加载晚到 reject 不覆盖新缓存或刷新 TTL", async () => {
    const oldQuery = deferredRows();
    mocks.findMany
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValueOnce([{ key: "message.archiveAfterReadDays", value: 120 }]);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const oldLoad = ensureConfigFresh();
    _resetConfigCacheForTests();
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);

    oldQuery.reject(new Error("stale query failed after newer cache applied"));
    await expect(oldLoad).resolves.toBeUndefined();
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
  });
});
