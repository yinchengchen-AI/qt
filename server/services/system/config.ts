import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { ACTION, RESOURCE, hasPermission } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import {
  CONFIG_SPECS,
  getConfigSpec,
  type ConfigScope,
  type ConfigSpec,
  type ConfigValueType,
} from "@/lib/shared/system-config-schema";

const CACHE_TTL_MS = 15_000;
type ConfigSource = "db" | "env" | "default";
let cache: { loadedAt: number; overrides: Map<string, unknown> } | null = null;
let inflight: Promise<void> | null = null;
let latestIssuedSeq = 0;
let lastAppliedSeq = 0;

export function _resetConfigCacheForTests(): void {
  lastAppliedSeq = ++latestIssuedSeq;
  cache = null;
  inflight = null;
}

export function parseEnvValue(spec: ConfigSpec, raw: string): unknown {
  if (spec.valueType === "boolean") return raw !== "false";
  if (spec.valueType === "number") return Number(raw);
  if (spec.valueType === "daysList") return raw.split(",").map((s) => Number(s.trim()));
  return raw;
}

export async function loadOverridesIntoCache(): Promise<void> {
  const seq = ++latestIssuedSeq;
  try {
    const rows = await prisma.systemConfig.findMany();
    if (seq < lastAppliedSeq) return;
    lastAppliedSeq = seq;
    cache = { loadedAt: Date.now(), overrides: new Map(rows.map((r) => [r.key, r.value as unknown])) };
  } catch (error) {
    if (seq < lastAppliedSeq) return;
    lastAppliedSeq = seq;
    console.warn("[system-config] 读取参数覆盖失败，回退现有缓存或环境变量/默认值", error);
    cache = cache ?? { loadedAt: Date.now(), overrides: new Map() };
  }
}

export function ensureConfigFresh(): Promise<void> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return Promise.resolve();
  if (!inflight) {
    const current = loadOverridesIntoCache().finally(() => {
      if (inflight === current) inflight = null;
    });
    inflight = current;
  }
  return inflight;
}

function resolveEffective(spec: ConfigSpec): { value: unknown; source: ConfigSource } {
  const candidates: Array<{ source: ConfigSource; raw: unknown }> = [];
  if (cache?.overrides.has(spec.key)) candidates.push({ source: "db", raw: cache.overrides.get(spec.key) });
  const envRaw = spec.envKey ? process.env[spec.envKey] : undefined;
  if (envRaw) candidates.push({ source: "env", raw: parseEnvValue(spec, envRaw) });
  candidates.push({ source: "default", raw: spec.defaultValue });
  for (const c of candidates) {
    const parsed = spec.schema.safeParse(c.raw);
    if (parsed.success) return { value: parsed.data as unknown, source: c.source };
    if (c.source !== "default") console.warn(`[system-config] 参数 ${spec.key} 的 ${c.source} 值非法，回退下一级`);
  }
  return { value: spec.defaultValue, source: "default" };
}

export function getConfig<T = unknown>(key: string): T {
  const spec = getConfigSpec(key);
  if (!spec) throw new ApiError(ERROR_CODES.NOT_FOUND, `未注册的系统参数: ${key}`, 404);
  return resolveEffective(spec).value as T;
}

export type ConfigItemView = {
  key: string;
  scope: ConfigScope;
  group: string;
  label: string;
  description: string;
  valueType: ConfigValueType;
  unit?: string;
  currentValue: unknown;
  defaultValue: unknown;
  source: "db" | "env" | "default";
  updatedAt: string | null;
  updatedByName: string | null;
};

function scopeReadResource(scope: ConfigScope) {
  if (scope === "ai") return RESOURCE.AI_USAGE;
  if (scope === "operationLog") return RESOURCE.OPERATION_LOG;
  return RESOURCE.SYSTEM_CONFIG;
}

export function assertCrossFieldRules(merged: Record<string, unknown>): void {
  if (merged["ai.budgetMode"] === "BLOCK") {
    const b = merged["ai.monthlyBudgetUsd"];
    if (typeof b !== "string" || b.trim() === "" || !Number.isFinite(Number(b)) || !(Number(b) > 0)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "开启预算硬拦截前必须设置大于 0 的月度预算金额", 400);
    }
  }
}

function assertCanWrite(actor: SessionUser, spec: ConfigSpec): void {
  if (!hasPermission(actor.roleCode, spec.writePermission.resource, spec.writePermission.action)) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `无权限修改参数「${spec.label}」`, 403);
  }
}

export async function listConfigsByScope(actor: SessionUser, scope: ConfigScope): Promise<ConfigItemView[]> {
  if (!hasPermission(actor.roleCode, scopeReadResource(scope), ACTION.READ)) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "无权限查看该组系统参数", 403);
  }
  await ensureConfigFresh();
  const specs = CONFIG_SPECS.filter((s) => s.scope === scope);
  const dbRows = await prisma.systemConfig.findMany({ where: { key: { in: specs.map((s) => s.key) } } });
  const dbMap = new Map<string, (typeof dbRows)[number]>(dbRows.map((r) => [r.key, r] as const));
  const updIds = [...new Set(dbRows.map((r) => r.updatedById).filter((x): x is string => Boolean(x)))];
  const users = updIds.length > 0
    ? await prisma.user.findMany({ where: { id: { in: updIds } }, select: { id: true, name: true } })
    : [];
  const nameMap = new Map<string, string>(users.map((u) => [u.id, u.name] as const));
  return specs.map((spec) => {
    const row = dbMap.get(spec.key);
    const eff = resolveEffective(spec);
    return {
      key: spec.key,
      scope: spec.scope,
      group: spec.group,
      label: spec.label,
      description: spec.description,
      valueType: spec.valueType,
      ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
      currentValue: eff.value,
      defaultValue: spec.defaultValue,
      source: eff.source,
      updatedAt: row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
      updatedByName: row?.updatedById ? (nameMap.get(row.updatedById) ?? null) : null,
    };
  });
}

export async function writeConfigOverrides(
  actor: SessionUser,
  values: Record<string, unknown>
): Promise<{ updatedKeys: string[] }> {
  const entries = Object.entries(values);
  if (entries.length === 0) return { updatedKeys: [] };

  // 事务前完成全部存在性、权限、单值 Zod 与合并后跨字段校验，任一失败不落任何 key。
  const specs: ConfigSpec[] = [];
  for (const [k] of entries) {
    const spec = getConfigSpec(k);
    if (!spec) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未知参数: ${k}`, 400);
    assertCanWrite(actor, spec);
    specs.push(spec);
  }

  const validated: Array<{ spec: ConfigSpec; value: unknown }> = [];
  for (const spec of specs) {
    const parsed = spec.schema.safeParse(values[spec.key]);
    if (!parsed.success) {
      throw new ApiError(
        ERROR_CODES.VALIDATION_FAILED,
        `参数「${spec.label}」取值不合法：${parsed.error.issues[0]?.message ?? ""}`,
        400
      );
    }
    validated.push({ spec, value: parsed.data as unknown });
  }

  await ensureConfigFresh();
  const beforeByKey = new Map<string, unknown>();
  const merged: Record<string, unknown> = {};
  for (const s of CONFIG_SPECS) {
    const current = resolveEffective(s).value;
    beforeByKey.set(s.key, current);
    merged[s.key] = current;
  }
  for (const item of validated) merged[item.spec.key] = item.value;
  assertCrossFieldRules(merged);

  const prepared = validated.map(({ spec, value }) => ({
    spec,
    value,
    before: beforeByKey.get(spec.key),
  }));

  await prisma.$transaction(async (tx) => {
    for (const { spec, value, before } of prepared) {
      const jsonValue = value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
      await tx.systemConfig.upsert({
        where: { key: spec.key },
        create: { key: spec.key, value: jsonValue, updatedById: actor.id },
        update: { value: jsonValue, updatedById: actor.id },
      });
      await audit(tx, {
        actorId: actor.id,
        action: "SYSTEM_CONFIG_UPDATE",
        entity: "SystemConfig",
        entityId: spec.key,
        before: { value: before },
        after: { value, category: spec.scope, label: spec.label },
      });
    }
  });
  await loadOverridesIntoCache();
  return { updatedKeys: specs.map((s) => s.key) };
}

function resolveWithoutDb(spec: ConfigSpec): unknown {
  const envRaw = spec.envKey ? process.env[spec.envKey] : undefined;
  if (envRaw) {
    const parsed = spec.schema.safeParse(parseEnvValue(spec, envRaw));
    if (parsed.success) return parsed.data as unknown;
  }
  return spec.defaultValue;
}

export async function resetConfigOverrides(
  actor: SessionUser,
  keys: string[]
): Promise<{ resetKeys: string[] }> {
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) return { resetKeys: [] };

  const specs: ConfigSpec[] = [];
  for (const k of uniqueKeys) {
    const spec = getConfigSpec(k);
    if (!spec) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未知参数: ${k}`, 400);
    assertCanWrite(actor, spec);
    specs.push(spec);
  }

  await ensureConfigFresh();
  const merged: Record<string, unknown> = {};
  const beforeByKey = new Map<string, unknown>();
  for (const s of CONFIG_SPECS) {
    const current = resolveEffective(s).value;
    beforeByKey.set(s.key, current);
    merged[s.key] = current;
  }
  const afterByKey = new Map<string, unknown>();
  for (const spec of specs) {
    const afterValue = resolveWithoutDb(spec);
    afterByKey.set(spec.key, afterValue);
    merged[spec.key] = afterValue;
  }
  assertCrossFieldRules(merged);

  const prepared = specs.map((spec) => ({
    spec,
    before: beforeByKey.get(spec.key),
    after: afterByKey.get(spec.key),
  }));

  await prisma.$transaction(async (tx) => {
    for (const { spec, before, after } of prepared) {
      await tx.systemConfig.deleteMany({ where: { key: spec.key } });
      await audit(tx, {
        actorId: actor.id,
        action: "SYSTEM_CONFIG_RESET",
        entity: "SystemConfig",
        entityId: spec.key,
        before: { value: before },
        after: { value: after, category: spec.scope, label: spec.label },
      });
    }
  });
  await loadOverridesIntoCache();
  return { resetKeys: specs.map((s) => s.key) };
}
