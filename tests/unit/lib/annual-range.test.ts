import { describe, expect, it } from "vitest";
import { resolveAnnualRange } from "@/lib/shared/date-range";
import { calcGrowthRate } from "@/lib/statistics/ui";
import {
  annualSummaryQuerySchema,
  createAnnualSummaryQuerySchema
} from "@/lib/validators/annual-summary";
import { assertAnnualYear } from "@/server/services/statistics/annual-summary";

describe("resolveAnnualRange", () => {
  it("当前年统计到当前时刻，同比截止上年同月同日同时刻", () => {
    const now = new Date(2026, 11, 4, 10, 30, 45, 123);
    const result = resolveAnnualRange(2026, now);

    expect(result.isCurrentYear).toBe(true);
    expect(result.range.from).toEqual(new Date(2026, 0, 1));
    expect(result.range.to).toEqual(now);
    expect(result.previousRange.from).toEqual(new Date(2025, 0, 1));
    expect(result.previousRange.to).toEqual(new Date(2025, 11, 4, 10, 30, 45, 123));
  });

  it("历史年及上一年均使用完整自然年", () => {
    const result = resolveAnnualRange(2025, new Date(2026, 11, 4, 10, 30));

    expect(result.isCurrentYear).toBe(false);
    expect(result.range.from).toEqual(new Date(2025, 0, 1));
    expect(result.range.to).toEqual(new Date(2025, 11, 31, 23, 59, 59, 999));
    expect(result.previousRange.from).toEqual(new Date(2024, 0, 1));
    expect(result.previousRange.to).toEqual(new Date(2024, 11, 31, 23, 59, 59, 999));
  });

  it("闰日上年同期钳制到 2 月 28 日，不滚入 3 月", () => {
    const result = resolveAnnualRange(2028, new Date(2028, 1, 29, 9, 15));

    expect(result.previousRange.to).toEqual(new Date(2027, 1, 28, 9, 15));
  });
});

describe("年度参数与同比", () => {
  it("query 缺省有效，拒绝非整数和未来年份", () => {
    expect(annualSummaryQuerySchema.parse({}).year).toBeUndefined();
    expect(annualSummaryQuerySchema.safeParse({ year: "2026.5" }).success).toBe(false);
    expect(annualSummaryQuerySchema.safeParse({ year: new Date().getFullYear() + 1 }).success).toBe(false);
  });

  it("跨年后按请求时刻校验新当前年，不依赖模块加载年份", () => {
    const nextYear = new Date().getFullYear() + 1;
    const schema = createAnnualSummaryQuerySchema(() => new Date(nextYear, 0, 1));

    expect(schema.parse({ year: nextYear }).year).toBe(nextYear);
    expect(schema.safeParse({ year: nextYear + 1 }).success).toBe(false);
  });

  it("Service 入口也拒绝未来年份", () => {
    expect(() => assertAnnualYear(new Date().getFullYear() + 1)).toThrow("年度不能超过当前年");
  });

  it("上年零或负基数不计算增长率", () => {
    expect(calcGrowthRate(110, 100)).toBe(10);
    expect(calcGrowthRate(100, 0)).toBeNull();
    expect(calcGrowthRate(100, -20)).toBeNull();
  });
});
