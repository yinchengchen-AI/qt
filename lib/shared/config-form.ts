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

/** 预算硬拦截（BLOCK）跨字段规则：前后端共用同一判断，服务端保持原有 ApiError 包装。 */
export function getConfigCrossFieldError(merged: Record<string, unknown>): string | null {
  if (merged["ai.budgetMode"] !== "BLOCK") return null;
  const b = merged["ai.monthlyBudgetUsd"];
  const ok = typeof b === "string" && b.trim() !== "" && Number.isFinite(Number(b)) && Number(b) > 0;
  return ok ? null : "开启预算硬拦截前必须设置大于 0 的月度预算金额";
}

/**
 * 保存/恢复默认后的部分草稿合并：仅把 appliedKeys 对应的服务端最新 currentValue 合入 prevDraft，
 * 其余 key 的草稿原样保留；若某 appliedKey 在请求期间又被用户编辑（prevDraft 不同于 submittedValues），
 * 保留该并发编辑。服务端值做深拷贝避免引用共享。须配合函数式 setDraft(prev => ...) 使用。
 */
export function mergeSavedConfigDraft(
  prevDraft: Record<string, unknown>,
  latestItems: ReadonlyArray<{ key: string; currentValue: unknown }>,
  appliedKeys: readonly string[],
  submittedValues?: Record<string, unknown>
): Record<string, unknown> {
  const latestByKey = new Map(latestItems.map((item) => [item.key, item.currentValue] as const));
  const next: Record<string, unknown> = { ...prevDraft };
  for (const key of appliedKeys) {
    if (!latestByKey.has(key)) continue;
    if (
      submittedValues &&
      Object.prototype.hasOwnProperty.call(submittedValues, key) &&
      isConfigDirty(prevDraft[key], submittedValues[key])
    ) {
      continue;
    }
    const value = latestByKey.get(key);
    next[key] = value !== null && typeof value === "object" ? structuredClone(value) : value;
  }
  return next;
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
