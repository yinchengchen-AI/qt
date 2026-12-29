import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type MockConfigRow = {
  key: string;
  value: unknown;
  updatedAt?: Date;
  updatedById?: string | null;
};

type MockUpsertArgs = {
  where: { key: string };
  create: { key?: string; value: unknown; updatedById?: string | null };
  update?: { value: unknown; updatedById?: string | null };
};

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async (_args?: unknown): Promise<MockConfigRow[]> => []),
  upsert: vi.fn(async (_args: MockUpsertArgs) => ({})),
  deleteMany: vi.fn(async (_args: { where: { key: string } }) => ({ count: 0 })),
  userFindMany: vi.fn(async (_args?: unknown): Promise<Array<{ id: string; name: string }>> => [
    { id: "admin-1", name: "管理员" },
  ]),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: mocks.findMany, upsert: mocks.upsert, deleteMany: mocks.deleteMany },
    user: { findMany: mocks.userFindMany },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ systemConfig: { upsert: mocks.upsert, deleteMany: mocks.deleteMany } })
    ),
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

import { Prisma } from "@prisma/client";
import { CONFIG_SPECS, getConfigSpec } from "@/lib/shared/system-config-schema";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import {
  ensureConfigFresh,
  getConfig,
  loadOverridesIntoCache,
  parseEnvValue,
  writeConfigOverrides,
  resetConfigOverrides,
  listConfigsByScope,
  assertCrossFieldRules,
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

type FakeConfigRow = { key: string; value: unknown; updatedAt: Date; updatedById: string | null };

function useConfigTable(initial: FakeConfigRow[] = []) {
  let rows = initial.map((r) => ({ ...r }));
  let tick = 0;
  mocks.findMany.mockImplementation(async (args?: unknown) => {
    const inKeys = (args as { where?: { key?: { in?: string[] } } } | undefined)?.where?.key?.in;
    return rows.filter((r) => !inKeys || inKeys.includes(r.key));
  });
  mocks.upsert.mockImplementation(async (args: MockUpsertArgs) => {
    const value = args.create.value === Prisma.JsonNull ? null : args.create.value;
    const updatedById = args.update?.updatedById ?? args.create.updatedById ?? null;
    const updatedAt = new Date(Date.UTC(2026, 11, 29, 12, 0, tick++));
    const existing = rows.find((r) => r.key === args.where.key);
    if (existing) {
      existing.value = value;
      existing.updatedAt = updatedAt;
      existing.updatedById = updatedById;
    } else {
      rows.push({ key: args.where.key, value, updatedAt, updatedById });
    }
    return {};
  });
  mocks.deleteMany.mockImplementation(async (args: { where: { key: string } }) => {
    const before = rows.length;
    rows = rows.filter((r) => r.key !== args.where.key);
    return { count: before - rows.length };
  });
}

function setAdminPermissions(options: { aiWrite?: boolean; logWrite?: boolean; logRead?: boolean } = {}) {
  setRuntimePermissions("ADMIN", [
    { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.UPDATE] },
    { resource: RESOURCE.AI_USAGE, actions: options.aiWrite ? [ACTION.READ, ACTION.UPDATE] : [ACTION.READ] },
    {
      resource: RESOURCE.OPERATION_LOG,
      actions: options.logWrite ? [ACTION.READ, ACTION.UPDATE] : options.logRead ? [ACTION.READ] : [],
    },
  ]);
}

describe("参数写入与重置", () => {
  const OLD_ENV = { ...process.env };
  const SYS = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;

  beforeEach(() => {
    process.env = { ...OLD_ENV };
    _resetConfigCacheForTests();
    _resetRuntimePermissionsForTests();
    mocks.findMany.mockReset();
    mocks.findMany.mockResolvedValue([]);
    mocks.upsert.mockReset();
    mocks.upsert.mockResolvedValue({});
    mocks.deleteMany.mockReset();
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    mocks.userFindMany.mockReset();
    mocks.userFindMany.mockResolvedValue([{ id: "admin-1", name: "管理员" }]);
    mocks.audit.mockReset();
    mocks.audit.mockResolvedValue({});
    setAdminPermissions();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...OLD_ENV };
    _resetRuntimePermissionsForTests();
    _resetConfigCacheForTests();
  });

  it("无写权限的 key 混入 patch 时整体 403 且不调用事务写入", async () => {
    await expect(
      writeConfigOverrides(SYS, { "contract.expireRemindDays": [15, 5], "ai.enabled": false })
    ).rejects.toMatchObject({ status: 403, errorCode: "FORBIDDEN" });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("任一 key 无写权限优先于其它 key 的 Zod 错误返回 403，且无任何写入", async () => {
    await expect(
      writeConfigOverrides(SYS, { "contract.expireRemindDays": [0], "ai.enabled": false })
    ).rejects.toMatchObject({ status: 403, errorCode: "FORBIDDEN" });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("未知参数与非法取值均在事务前抛 400，合法 key 也不会被部分写入", async () => {
    await expect(
      writeConfigOverrides(SYS, { "invoice.overdueRemindDays": 45, "not.registered": 1 })
    ).rejects.toMatchObject({ status: 400, errorCode: "VALIDATION_FAILED" });
    await expect(
      writeConfigOverrides(SYS, { "invoice.overdueRemindDays": 45, "contract.expireRemindDays": [] })
    ).rejects.toMatchObject({ status: 400, errorCode: "VALIDATION_FAILED" });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("BLOCK 模式跨字段纯函数拒绝 null/空串/非字符串/非正数，接受大于 0 的字符串", () => {
    for (const bad of [null, "", "   ", "0", "-1", "Infinity", 100, true, ["100"]]) {
      expect(() =>
        assertCrossFieldRules({ "ai.budgetMode": "BLOCK", "ai.monthlyBudgetUsd": bad })
      ).toThrowError(expect.objectContaining({ status: 400, errorCode: "VALIDATION_FAILED" }));
    }
    expect(() =>
      assertCrossFieldRules({ "ai.budgetMode": "BLOCK", "ai.monthlyBudgetUsd": "100" })
    ).not.toThrow();
    expect(() =>
      assertCrossFieldRules({ "ai.budgetMode": "WARN", "ai.monthlyBudgetUsd": null })
    ).not.toThrow();
  });

  it("跨字段规则按当前生效值 + 本次 patch 合并校验：已有预算可只切 BLOCK，否则需同批给预算", async () => {
    setAdminPermissions({ aiWrite: true });
    useConfigTable([
      { key: "ai.monthlyBudgetUsd", value: "200", updatedAt: new Date("2026-12-01T00:00:00.000Z"), updatedById: "admin-1" },
    ]);

    const ok = await writeConfigOverrides(SYS, { "ai.budgetMode": "BLOCK" });
    expect(ok).toEqual({ updatedKeys: ["ai.budgetMode"] });
    expect(getConfig("ai.budgetMode")).toBe("BLOCK");
    expect(getConfig("ai.monthlyBudgetUsd")).toBe("200");

    useConfigTable();
    _resetConfigCacheForTests();
    await expect(writeConfigOverrides(SYS, { "ai.budgetMode": "BLOCK" })).rejects.toMatchObject({
      status: 400,
      errorCode: "VALIDATION_FAILED",
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);

    useConfigTable();
    const both = await writeConfigOverrides(SYS, {
      "ai.budgetMode": "BLOCK",
      "ai.monthlyBudgetUsd": "88.5",
    });
    expect(both.updatedKeys).toEqual(["ai.budgetMode", "ai.monthlyBudgetUsd"]);
    expect(getConfig("ai.budgetMode")).toBe("BLOCK");
    expect(getConfig("ai.monthlyBudgetUsd")).toBe("88.5");
  });

  it("合法写入执行 upsert（含 updatedById 与审计）并在提交后立即刷新缓存生效", async () => {
    useConfigTable([
      {
        key: "contract.expireRemindDays",
        value: [30, 7, 1],
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        updatedById: "admin-1",
      },
    ]);
    await ensureConfigFresh();
    mocks.audit.mockClear();

    const r = await writeConfigOverrides(SYS, {
      "contract.expireRemindDays": [7, 14, 14],
      "invoice.overdueRemindDays": 45,
    });

    expect(r).toEqual({ updatedKeys: ["contract.expireRemindDays", "invoice.overdueRemindDays"] });
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "contract.expireRemindDays" },
        create: expect.objectContaining({ key: "contract.expireRemindDays", value: [14, 7], updatedById: "admin-1" }),
        update: expect.objectContaining({ value: [14, 7], updatedById: "admin-1" }),
      })
    );
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      {
        actorId: "admin-1",
        action: "SYSTEM_CONFIG_UPDATE",
        entity: "SystemConfig",
        entityId: "contract.expireRemindDays",
        before: { value: [30, 7, 1] },
        after: { value: [14, 7], category: "system", label: "合同到期提醒档位" },
      }
    );
    expect(getConfig("contract.expireRemindDays")).toEqual([14, 7]);
    expect(getConfig("invoice.overdueRemindDays")).toBe(45);
  });

  it("nullableDecimal 写入 null 使用 Prisma.JsonNull 落库并在读取时恢复为 null", async () => {
    setAdminPermissions({ aiWrite: true });
    useConfigTable([
      { key: "ai.monthlyBudgetUsd", value: "300", updatedAt: new Date(), updatedById: "admin-1" },
    ]);
    await ensureConfigFresh();
    expect(getConfig("ai.monthlyBudgetUsd")).toBe("300");

    await writeConfigOverrides(SYS, { "ai.monthlyBudgetUsd": null });

    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "ai.monthlyBudgetUsd" },
        create: expect.objectContaining({ value: Prisma.JsonNull }),
        update: expect.objectContaining({ value: Prisma.JsonNull }),
      })
    );
    expect(getConfig("ai.monthlyBudgetUsd")).toBeNull();
  });

  it("空 patch 返回空 updatedKeys 且不开启写入", async () => {
    await expect(writeConfigOverrides(SYS, {})).resolves.toEqual({ updatedKeys: [] });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("重置有权限校验：混入无 OPERATION_LOG.UPDATE 的 key 时整体 403 且不删除", async () => {
    useConfigTable([
      { key: "invoice.overdueRemindDays", value: 60, updatedAt: new Date(), updatedById: "admin-1" },
      { key: "operationLog.retentionYears", value: 8, updatedAt: new Date(), updatedById: "admin-1" },
    ]);
    await ensureConfigFresh();

    await expect(
      resetConfigOverrides(SYS, ["invoice.overdueRemindDays", "operationLog.retentionYears"])
    ).rejects.toMatchObject({ status: 403, errorCode: "FORBIDDEN" });
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(getConfig("invoice.overdueRemindDays")).toBe(60);
  });

  it("重置未知参数抛 400，空数组直接返回空结果", async () => {
    await expect(resetConfigOverrides(SYS, ["unknown.key"])).rejects.toMatchObject({
      status: 400,
      errorCode: "VALIDATION_FAILED",
    });
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    await expect(resetConfigOverrides(SYS, [])).resolves.toEqual({ resetKeys: [] });
  });

  it("重置恢复 env 生效值并写 SYSTEM_CONFIG_RESET 审计，提交后缓存立即生效且 key 去重", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    useConfigTable([
      {
        key: "message.archiveAfterReadDays",
        value: 60,
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        updatedById: "admin-1",
      },
    ]);
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(60);
    mocks.audit.mockClear();

    const r = await resetConfigOverrides(SYS, [
      "message.archiveAfterReadDays",
      "message.archiveAfterReadDays",
    ]);

    expect(r).toEqual({ resetKeys: ["message.archiveAfterReadDays"] });
    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { key: "message.archiveAfterReadDays" } });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      {
        actorId: "admin-1",
        action: "SYSTEM_CONFIG_RESET",
        entity: "SystemConfig",
        entityId: "message.archiveAfterReadDays",
        before: { value: 60 },
        after: { value: 120, category: "system", label: "已读自动归档天数" },
      }
    );
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
  });

  it("重置无 env 的参数回退默认值并在审计 after 带重置后生效值", async () => {
    useConfigTable([
      { key: "invoice.overdueRemindDays", value: 60, updatedAt: new Date(), updatedById: "admin-1" },
    ]);
    await ensureConfigFresh();

    const r = await resetConfigOverrides(SYS, ["invoice.overdueRemindDays"]);

    expect(r).toEqual({ resetKeys: ["invoice.overdueRemindDays"] });
    expect(getConfig("invoice.overdueRemindDays")).toBe(30);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "SYSTEM_CONFIG_RESET",
        entityId: "invoice.overdueRemindDays",
        before: { value: 60 },
        after: { value: 30, category: "system", label: "发票逾期提醒天数" },
      })
    );
  });

  it("重置导致合并后跨字段约束破坏时在事务前拒绝（BLOCK 下重置预算回退 null）", async () => {
    setAdminPermissions({ aiWrite: true });
    useConfigTable([
      { key: "ai.budgetMode", value: "BLOCK", updatedAt: new Date(), updatedById: "admin-1" },
      { key: "ai.monthlyBudgetUsd", value: "100", updatedAt: new Date(), updatedById: "admin-1" },
    ]);
    await ensureConfigFresh();

    await expect(resetConfigOverrides(SYS, ["ai.monthlyBudgetUsd"])).rejects.toMatchObject({
      status: 400,
      errorCode: "VALIDATION_FAILED",
    });
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("listConfigsByScope 列表视图与来源标识", () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env = { ...OLD_ENV };
    _resetConfigCacheForTests();
    _resetRuntimePermissionsForTests();
    mocks.findMany.mockReset();
    mocks.findMany.mockResolvedValue([]);
    mocks.upsert.mockReset();
    mocks.upsert.mockResolvedValue({});
    mocks.deleteMany.mockReset();
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    mocks.userFindMany.mockReset();
    mocks.userFindMany.mockResolvedValue([{ id: "admin-1", name: "管理员" }]);
    mocks.audit.mockReset();
    mocks.audit.mockResolvedValue({});
    setRuntimePermissions("VIEWER", [
      { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...OLD_ENV };
    _resetRuntimePermissionsForTests();
    _resetConfigCacheForTests();
  });

  function actor(roleCode: string): SessionUser {
    return { id: "viewer-1", roleCode } as unknown as SessionUser;
  }

  it("按 scope 校验对应 READ 权限：system / ai / operationLog 各自独立且越权不查库", async () => {
    await expect(listConfigsByScope(actor("VIEWER"), "system")).resolves.toHaveLength(10);
    const callsBeforeDenied = mocks.findMany.mock.calls.length;

    for (const scope of ["ai", "operationLog"] as const) {
      await expect(listConfigsByScope(actor("VIEWER"), scope)).rejects.toMatchObject({
        status: 403,
        errorCode: "FORBIDDEN",
      });
    }
    expect(mocks.findMany).toHaveBeenCalledTimes(callsBeforeDenied);

    setRuntimePermissions("AI_VIEWER", [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    await expect(listConfigsByScope(actor("AI_VIEWER"), "ai")).resolves.toHaveLength(12);
    await expect(listConfigsByScope(actor("AI_VIEWER"), "system")).rejects.toMatchObject({ status: 403 });
    await expect(listConfigsByScope(actor("AI_VIEWER"), "operationLog")).rejects.toMatchObject({ status: 403 });

    setRuntimePermissions("LOG_VIEWER", [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    await expect(listConfigsByScope(actor("LOG_VIEWER"), "operationLog")).resolves.toHaveLength(1);
    await expect(listConfigsByScope(actor("LOG_VIEWER"), "system")).rejects.toMatchObject({ status: 403 });
    await expect(listConfigsByScope(actor("LOG_VIEWER"), "ai")).rejects.toMatchObject({ status: 403 });
  });

  it("返回完整展示字段，正确区分 db / env / default 来源并映射修改时间与修改人姓名", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    const updatedAt = new Date("2026-12-29T01:02:03.000Z");
    mocks.findMany.mockResolvedValue([
      {
        key: "contract.expireRemindDays",
        value: [21, 7],
        updatedAt,
        updatedById: "user-1",
      },
    ]);
    mocks.userFindMany.mockResolvedValue([{ id: "user-1", name: "张三" }]);

    const items = await listConfigsByScope(actor("VIEWER"), "system");
    expect(items).toHaveLength(10);
    const byKey = new Map(items.map((item) => [item.key, item]));

    const dbItem = byKey.get("contract.expireRemindDays");
    expect(dbItem).toMatchObject({
      key: "contract.expireRemindDays",
      scope: "system",
      group: "业务提醒",
      label: "合同到期提醒档位",
      valueType: "daysList",
      unit: "天",
      currentValue: [21, 7],
      defaultValue: [30, 7, 1],
      source: "db",
      updatedAt: "2026-12-29T01:02:03.000Z",
      updatedByName: "张三",
    });
    expect(dbItem?.description).toBe(mustSpec("contract.expireRemindDays").description);

    const envItem = byKey.get("message.archiveAfterReadDays");
    expect(envItem).toMatchObject({
      currentValue: 120,
      defaultValue: 90,
      source: "env",
      updatedAt: null,
      updatedByName: null,
    });

    const defaultItem = byKey.get("invoice.overdueRemindDays");
    expect(defaultItem).toMatchObject({
      currentValue: 30,
      defaultValue: 30,
      source: "default",
      updatedAt: null,
      updatedByName: null,
    });

    setRuntimePermissions("AI_VIEWER", [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    const aiItems = await listConfigsByScope(actor("AI_VIEWER"), "ai");
    expect(aiItems).toHaveLength(12);
    expect(aiItems.find((i) => i.key === "ai.enabled")).not.toHaveProperty("unit");
  });

  it("DB 覆盖值非法时 source 如实回退为 env 或 default，且 updatedAt 缺失时不崩溃", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.findMany.mockResolvedValue([
      { key: "message.archiveAfterReadDays", value: 2 },
      { key: "invoice.overdueRemindDays", value: 0 },
    ]);

    const items = await listConfigsByScope(actor("VIEWER"), "system");
    const byKey = new Map(items.map((item) => [item.key, item]));

    expect(byKey.get("message.archiveAfterReadDays")).toMatchObject({
      currentValue: 120,
      source: "env",
    });
    expect(byKey.get("invoice.overdueRemindDays")).toMatchObject({
      currentValue: 30,
      source: "default",
      updatedAt: null,
      updatedByName: null,
    });
    expect(warn).toHaveBeenCalled();
  });

  it("DB 有 updatedById 但用户查询未命中时 updatedByName 回退 null；无 updatedById 时不查用户表", async () => {
    mocks.findMany.mockResolvedValue([
      { key: "invoice.overdueRemindDays", value: 40, updatedById: "ghost", updatedAt: new Date("2026-12-20T00:00:00.000Z") },
      { key: "linkage.noInvoiceDays", value: 20, updatedById: null, updatedAt: new Date("2026-12-21T00:00:00.000Z") },
    ]);
    mocks.userFindMany.mockResolvedValue([]);

    const items = await listConfigsByScope(actor("VIEWER"), "system");
    const overdue = items.find((i) => i.key === "invoice.overdueRemindDays");
    expect(overdue).toMatchObject({ source: "db", currentValue: 40, updatedByName: null });

    _resetConfigCacheForTests();
    mocks.findMany.mockResolvedValue([
      { key: "linkage.noInvoiceDays", value: 20, updatedById: null, updatedAt: new Date("2026-12-21T00:00:00.000Z") },
    ]);
    mocks.userFindMany.mockClear();
    const onlyNullUpdater = await listConfigsByScope(actor("VIEWER"), "system");
    expect(onlyNullUpdater.find((i) => i.key === "linkage.noInvoiceDays")).toMatchObject({
      source: "db",
      updatedByName: null,
    });
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });
});
