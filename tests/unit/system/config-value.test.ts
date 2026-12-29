import { describe, it, expect } from "vitest";
import {
  parseDaysListInput,
  isConfigDirty,
  nextCustomModelKey,
  renameModelPriceKey,
  formatConfigSummaryValue,
  mergeSavedConfigDraft,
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

describe("mergeSavedConfigDraft 部分刷新草稿合并", () => {
  it("仅合并已保存 keys 的最新 currentValue，保留其它分组未保存草稿", () => {
    const prevDraft: Record<string, unknown> = {
      "invoice.overdueRemindDays": 45,
      "message.archiveAfterReadDays": 120,
      "ai.budgetWarnPercent": 70,
    };
    const latestItems = [
      { key: "invoice.overdueRemindDays", currentValue: 45 },
      { key: "message.archiveAfterReadDays", currentValue: 90 },
      { key: "ai.budgetWarnPercent", currentValue: 80 },
    ];
    const next = mergeSavedConfigDraft(
      prevDraft,
      latestItems,
      ["invoice.overdueRemindDays"],
      { "invoice.overdueRemindDays": 45 }
    );
    expect(next).toEqual({
      "invoice.overdueRemindDays": 45,
      "message.archiveAfterReadDays": 120,
      "ai.budgetWarnPercent": 70,
    });
    expect(isConfigDirty(latestItems[1]!.currentValue, next["message.archiveAfterReadDays"])).toBe(true);
    expect(isConfigDirty(latestItems[2]!.currentValue, next["ai.budgetWarnPercent"])).toBe(true);
    expect(isConfigDirty(latestItems[0]!.currentValue, next["invoice.overdueRemindDays"])).toBe(false);
    expect(prevDraft["message.archiveAfterReadDays"]).toBe(120);
  });

  it("合并服务端规范化值（如 daysList 排序去重）时不污染 latestItems 引用", () => {
    const serverArr = [30, 7];
    const prevDraft = { "contract.expireRemindDays": [7, 30, 7] };
    const next = mergeSavedConfigDraft(
      prevDraft,
      [{ key: "contract.expireRemindDays", currentValue: serverArr }],
      ["contract.expireRemindDays"],
      { "contract.expireRemindDays": [7, 30, 7] }
    );
    expect(next["contract.expireRemindDays"]).toEqual([30, 7]);
    expect(next["contract.expireRemindDays"]).not.toBe(serverArr);
    (next["contract.expireRemindDays"] as number[]).push(1);
    expect(serverArr).toEqual([30, 7]);
  });

  it("请求期间对其它 key 及同一已提交 key 的并发新编辑均保留（函数式 prev 输入）", () => {
    // 请求开始时快照 draft：A=45 已提交，B=90 未改
    const submittedValues = { "invoice.overdueRemindDays": 45 };
    // 请求在途期间用户把 A 又改成 50、把 B 改成 120，函数式 setDraft(prev => ...) 收到的 prev：
    const prevDuringFlight: Record<string, unknown> = {
      "invoice.overdueRemindDays": 50,
      "message.archiveAfterReadDays": 120,
    };
    const latestItems = [
      { key: "invoice.overdueRemindDays", currentValue: 45 },
      { key: "message.archiveAfterReadDays", currentValue: 90 },
    ];
    const next = mergeSavedConfigDraft(
      prevDuringFlight,
      latestItems,
      ["invoice.overdueRemindDays"],
      submittedValues
    );
    expect(next).toEqual({
      "invoice.overdueRemindDays": 50,
      "message.archiveAfterReadDays": 120,
    });
  });

  it("appliedKeys 在 latestItems 缺失时不丢草稿；不传 submittedValues 时直接同步 appliedKeys", () => {
    const prevDraft = { a: 1, b: 2 };
    const latestItems = [{ key: "b", currentValue: 20 }];
    expect(mergeSavedConfigDraft(prevDraft, latestItems, ["a", "b", "missing"])).toEqual({ a: 1, b: 20 });
    expect(prevDraft).toEqual({ a: 1, b: 2 });
  });
});
