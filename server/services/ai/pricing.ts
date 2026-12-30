import { Prisma } from "@prisma/client";
import { getConfig } from "@/server/services/system/config";

// DeepSeek 官方 Models & Pricing (核对日期 2026-12-28):
// https://api-docs.deepseek.com/quick_start/pricing/
// 成本只作保守上限估算: 按高峰单价, 输入区分实际上游 prompt_cache_hit/miss_tokens。
const PEAK_PRICE_USD_PER_1M: Record<string, { cacheHit: string; cacheMiss: string; completion: string }> = {
  "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
  "deepseek-chat": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" }, // 历史调用兼容
  "deepseek-v4-pro": { cacheHit: "0.044", cacheMiss: "1.32", completion: "3.96" }
};
const DEFAULT_MODEL_PRICE = PEAK_PRICE_USD_PER_1M["deepseek-flash"]!;

export const OCR_USD_PER_PAGE = "0.000225"; // $0.225 / 1,000 pages

export function estimateTokenCostUsd(
  promptTokens: number,
  completionTokens: number,
  model = "deepseek-flash",
  promptCacheHitTokens = 0
): number {
  const overrides = getConfig<Record<string, { cacheHit: string; cacheMiss: string; completion: string }> | undefined>(
    "ai.modelPricesUsdPer1M"
  ) ?? {};
  const base = PEAK_PRICE_USD_PER_1M[model] ?? DEFAULT_MODEL_PRICE;
  const overrideForModel = overrides[model];
  const price = {
    cacheHit: overrideForModel?.cacheHit ?? base.cacheHit,
    cacheMiss: overrideForModel?.cacheMiss ?? base.cacheMiss,
    completion: overrideForModel?.completion ?? base.completion
  };
  const prompt = Math.max(0, promptTokens);
  const hit = Math.min(prompt, Math.max(0, promptCacheHitTokens));
  const miss = prompt - hit;
  const cost = new Prisma.Decimal(miss)
    .mul(price.cacheMiss)
    .plus(new Prisma.Decimal(hit).mul(price.cacheHit))
    .plus(new Prisma.Decimal(Math.max(0, completionTokens)).mul(price.completion))
    .div(1_000_000);
  return cost.toDecimalPlaces(6).toNumber();
}

export function estimateOcrCostUsd(pageCount: number): number {
  const ocrPrice = getConfig<string | undefined>("ai.ocrPriceUsdPerPage") || OCR_USD_PER_PAGE;
  return new Prisma.Decimal(Math.max(0, pageCount)).mul(ocrPrice).toDecimalPlaces(6).toNumber();
}
