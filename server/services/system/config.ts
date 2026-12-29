import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { getConfigSpec, type ConfigSpec } from "@/lib/shared/system-config-schema";

const CACHE_TTL_MS = 15_000;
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

export function getConfig<T = unknown>(key: string): T {
  const spec = getConfigSpec(key);
  if (!spec) throw new ApiError(ERROR_CODES.NOT_FOUND, `未注册的系统参数: ${key}`, 404);
  const candidates: Array<{ source: string; raw: unknown }> = [];
  if (cache?.overrides.has(key)) candidates.push({ source: "db", raw: cache.overrides.get(key) });
  const envRaw = spec.envKey ? process.env[spec.envKey] : undefined;
  if (envRaw) candidates.push({ source: "env", raw: parseEnvValue(spec, envRaw) });
  candidates.push({ source: "default", raw: spec.defaultValue });
  for (const c of candidates) {
    const parsed = spec.schema.safeParse(c.raw);
    if (parsed.success) return parsed.data as T;
    if (c.source !== "default") console.warn(`[system-config] 参数 ${key} 的 ${c.source} 值非法，回退下一级`);
  }
  return spec.defaultValue as T;
}
