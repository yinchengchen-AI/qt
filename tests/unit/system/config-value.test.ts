import { describe, it, expect } from "vitest";
import {
  parseDaysListInput,
  isConfigDirty,
  nextCustomModelKey,
  renameModelPriceKey,
  formatConfigSummaryValue,
} from "@/lib/shared/config-form";

describe("参数表单值解析纯函数", () => {
  it("parseDaysListInput 解析并去重降序，非法值返回 null", () => {
    expect(parseDaysListInput("7,30,7,15")).toEqual([30, 15, 7]);
    expect(parseDaysListInput("30， 7")).toEqual([30, 7]);
    expect(parseDaysListInput("abc")).toBeNull();
    expect(parseDaysListInput("0")).toBeNull();
    expect(parseDaysListInput("366")).toBeNull();
  });

  it("isConfigDirty 对数组/对象做内容比较", () => {
    expect(isConfigDirty([30, 7], [30, 7])).toBe(false);
    expect(isConfigDirty([30, 7], [15, 3])).toBe(true);
  });

  it("parseDaysListInput 空串返回空数组，支持空白分隔与边界 1/365", () => {
    expect(parseDaysListInput("")).toEqual([]);
    expect(parseDaysListInput("  \n\t ")).toEqual([]);
    expect(parseDaysListInput(" 7  15\n30\t1 ")).toEqual([30, 15, 7, 1]);
    expect(parseDaysListInput("1，365,1")).toEqual([365, 1]);
    expect(parseDaysListInput("30,")).toEqual([30]);
  });

  it("parseDaysListInput 拒绝小数、负数、科学计数与混入字母的 token", () => {
    for (const bad of ["1.5", "-1", "1e2", "7天", "7;30", "NaN", "Infinity", "08a", "30,abc"]) {
      expect(parseDaysListInput(bad)).toBeNull();
    }
  });

  it("isConfigDirty 将 undefined 与 null/缺省视为同值，区分 falsy 与顺序差异", () => {
    expect(isConfigDirty(undefined, undefined)).toBe(false);
    expect(isConfigDirty(undefined, null)).toBe(false);
    expect(isConfigDirty({ a: undefined }, {})).toBe(false);
    expect(isConfigDirty({ a: 1 }, { a: 1 })).toBe(false);
    expect(isConfigDirty({ a: 1 }, { a: 2 })).toBe(true);
    expect(isConfigDirty([1, 2], [2, 1])).toBe(true);
    expect(isConfigDirty(0, null)).toBe(true);
    expect(isConfigDirty(false, null)).toBe(true);
  });
});

describe("模型单价行编辑与确认摘要纯函数", () => {
  const PRICE_A = { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" };
  const PRICE_B = { cacheHit: "0.044", cacheMiss: "1.32", completion: "3.96" };

  it("nextCustomModelKey 生成不冲突的 custom-model 递增 key", () => {
    expect(nextCustomModelKey({})).toBe("custom-model");
    expect(nextCustomModelKey({ "custom-model": PRICE_A })).toBe("custom-model-2");
    expect(nextCustomModelKey({ "custom-model": PRICE_A, "custom-model-2": PRICE_B })).toBe("custom-model-3");
    expect(nextCustomModelKey({ "custom-model": PRICE_A, "custom-model-3": PRICE_B })).toBe("custom-model-2");
  });

  it("renameModelPriceKey trim 后非空且不与其它 key 冲突，保留原顺序且不修改原对象", () => {
    const current = { alpha: PRICE_A, beta: PRICE_B };
    const renamed = renameModelPriceKey(current, "alpha", "  gamma  ");
    expect(renamed).not.toBeNull();
    expect(Object.keys(renamed!)).toEqual(["gamma", "beta"]);
    expect(renamed!.gamma).toBe(PRICE_A);
    expect(current).toEqual({ alpha: PRICE_A, beta: PRICE_B });

    expect(renameModelPriceKey(current, "alpha", "   ")).toBeNull();
    expect(renameModelPriceKey(current, "alpha", "")).toBeNull();
    expect(renameModelPriceKey(current, "alpha", " beta ")).toBeNull();
    expect(renameModelPriceKey(current, "missing", "gamma")).toBeNull();
    expect(renameModelPriceKey(current, "alpha", " alpha ")).toEqual(current);
  });

  it("formatConfigSummaryValue 输出人类可读摘要而非原始 JSON", () => {
    expect(formatConfigSummaryValue([30, 7, 1], "daysList")).toBe("30, 7, 1");
    expect(formatConfigSummaryValue(true, "boolean")).toBe("开启");
    expect(formatConfigSummaryValue(false, "boolean")).toBe("关闭");
    expect(formatConfigSummaryValue(null, "nullableDecimal")).toBe("不限");
    expect(formatConfigSummaryValue("12.5", "decimal")).toBe("12.5");
    expect(formatConfigSummaryValue(45, "number")).toBe("45");
    expect(formatConfigSummaryValue({ "deepseek-chat": PRICE_A }, "modelPrices")).toBe(
      "deepseek-chat(0.006 / 0.30 / 1.20)"
    );
    expect(formatConfigSummaryValue({}, "modelPrices")).toBe("空（0 个模型）");
  });
});
