import type { ConfigValueType } from "./system-config-schema";

export type ModelPriceValues = {
  cacheHit: string;
  cacheMiss: string;
  completion: string;
};

export function parseDaysListInput(text: string): number[] | null {
  const parts = text.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 365) return null;
    nums.push(n);
  }
  return [...new Set(nums)].sort((a, b) => b - a);
}

export function isConfigDirty(current: unknown, draft: unknown): boolean {
  return JSON.stringify(current ?? null) !== JSON.stringify(draft ?? null);
}

/** 生成不与现有模型 key 冲突的新增 key（custom-model、custom-model-2 递增）。 */
export function nextCustomModelKey(existing: Record<string, unknown>, base = "custom-model"): string {
  if (!Object.prototype.hasOwnProperty.call(existing, base)) return base;
  let n = 2;
  while (Object.prototype.hasOwnProperty.call(existing, `${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/**
 * 重命名模型单价 key：trim 后非空、不与其它 key 冲突，保持原有行顺序且不修改入参。
 * 非法（空串、冲突、原 key 不存在）返回 null。
 */
export function renameModelPriceKey(
  current: Record<string, ModelPriceValues>,
  oldKey: string,
  nextKey: string
): Record<string, ModelPriceValues> | null {
  const trimmed = nextKey.trim();
  if (!trimmed || !Object.prototype.hasOwnProperty.call(current, oldKey)) return null;
  if (trimmed === oldKey) return current;
  if (Object.prototype.hasOwnProperty.call(current, trimmed)) return null;
  return Object.fromEntries(
    Object.entries(current).map(([k, v]) => (k === oldKey ? [trimmed, v] : [k, v]))
  );
}

/** 保存确认弹窗中的值摘要，避免把 daysList/modelPrices 直接 dump 成难读的长 JSON。 */
export function formatConfigSummaryValue(value: unknown, valueType?: ConfigValueType): string {
  if (valueType === "boolean" && typeof value === "boolean") return value ? "开启" : "关闭";
  if (Array.isArray(value)) return value.join(", ");
  if (value === null || value === undefined || value === "") {
    return valueType === "nullableDecimal" ? "不限" : "未设置";
  }
  if (valueType === "modelPrices" && typeof value === "object") {
    const entries = Object.entries(value as Record<string, Partial<ModelPriceValues>>);
    if (entries.length === 0) return "空（0 个模型）";
    return entries
      .map(([k, p]) => `${k}(${p?.cacheHit ?? "-"} / ${p?.cacheMiss ?? "-"} / ${p?.completion ?? "-"})`)
      .join("，");
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
