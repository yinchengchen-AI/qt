import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, afterEach } from "vitest";
import { getConfigSpec } from "@/lib/shared/system-config-schema";
import { ConfigValueInput, ModelKeyInput } from "@/components/system/config-value-input";
import { renameModelPriceKey, type ModelPriceValues } from "@/lib/shared/config-form";
import { HookHarness } from "@/tests/helpers/hook-harness";

function render(specKey: string, value: unknown, disabled?: boolean) {
  const spec = getConfigSpec(specKey);
  if (!spec) throw new Error(`spec not found: ${specKey}`);
  return renderToStaticMarkup(
    React.createElement(ConfigValueInput, { spec, value, onChange: () => {}, disabled })
  );
}

describe("ConfigValueInput 各 valueType 渲染冒烟", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("number / boolean / budgetMode / decimal / nullableDecimal 正常渲染且无 console 警告", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(render("invoice.overdueRemindDays", 30)).toContain("30");
    expect(render("ai.enabled", true)).toContain('role="switch"');
    expect(render("ai.enabled", false)).toContain('aria-checked="false"');
    expect(render("ai.budgetMode", "WARN")).toContain("仅告警（推荐）");
    expect(render("ai.budgetMode", "WARN")).toContain("硬拦截");
    expect(render("ai.dailyCostLimitUsd", "5")).toContain('value="5"');
    expect(render("ai.dailyCostLimitUsd", "5")).toContain("USD/日");
    expect(render("ai.monthlyBudgetUsd", null)).toContain("留空表示不限");
    expect(render("ai.monthlyBudgetUsd", "200")).toContain('value="200"');

    expect(errSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("daysList 渲染初始文本与提示文案", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = render("contract.expireRemindDays", [30, 7, 1]);
    expect(html).toContain('value="30, 7, 1"');
    expect(html).toContain("逗号分隔 1～365 整数，最多 5 个档位");
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("modelPrices 内置 key 禁改、自定义 key 可改且有删除按钮", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const value = {
      "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
      "custom-model": { cacheHit: "1", cacheMiss: "2", completion: "3" },
    };
    const html = render("ai.modelPricesUsdPer1M", value);
    expect(html).toContain('value="deepseek-flash"');
    expect(html).toMatch(/disabled=""[^>]*value="deepseek-flash"|value="deepseek-flash"[^>]*disabled=""/);
    expect(html).toContain('value="custom-model"');
    expect(html).not.toMatch(/disabled=""[^>]*value="custom-model"/);
    expect(html).toContain("添加模型单价");
    expect(html).toContain('value="0.006"');
    expect(html).toContain('value="3"');
    expect(errSpy).not.toHaveBeenCalled();
  });

});

describe("ModelKeyInput 重命名提交行为（真实 hooks 状态驱动）", () => {
  const PRICE_A: ModelPriceValues = { cacheHit: "0.006", cacheMiss: "0.3", completion: "1.2" };
  const PRICE_B: ModelPriceValues = { cacheHit: "0.044", cacheMiss: "1.32", completion: "3.96" };

  function setup(currentInitial: Record<string, ModelPriceValues>, oldKey: string) {
    let committed = structuredClone(currentInitial);
    const onMapChange = vi.fn((next: Record<string, ModelPriceValues>) => {
      committed = next;
    });
    let currentOldKey = oldKey;
    const onCommit = (nextKey: string): boolean => {
      const next = renameModelPriceKey(committed, currentOldKey, nextKey);
      if (!next) return false;
      if (next !== committed) onMapChange(next);
      return true;
    };
    const harness = new HookHarness(ModelKeyInput, { modelKey: currentOldKey, onCommit });
    const getInput = () => {
      const el = harness.tree as { props: { value: string; onChange: (e: { target: { value: string } }) => void; onBlur: () => void; onPressEnter: (e: { currentTarget: { blur: () => void } }) => void } };
      return el.props;
    };
    return {
      harness,
      getInput,
      onMapChange,
      getCommitted: () => committed,
      syncParentKey: async (nextKey: string) => {
        currentOldKey = nextKey;
        await harness.updateProps({ modelKey: currentOldKey, onCommit });
      },
    };
  }

  it("输入冲突完整名 custom-model-2：打字过程不污染 draft，失焦回退本地 text 且已提交 key 不变", async () => {
    const ctx = setup({ "custom-model": PRICE_A, "custom-model-2": PRICE_B }, "custom-model");
    await ctx.harness.flush();

    for (const typed of ["custom-model-", "custom-model-2"]) {
      ctx.getInput().onChange({ target: { value: typed } });
      await ctx.harness.flush();
    }

    // 打字过程中不应提交半截 key 或覆盖其它行
    expect(ctx.onMapChange).not.toHaveBeenCalled();
    expect(Object.keys(ctx.getCommitted())).toEqual(["custom-model", "custom-model-2"]);
    expect(ctx.getInput().value).toBe("custom-model-2");

    // 失焦提交冲突完整名：本地回退到已提交 key，draft 未被改动
    ctx.getInput().onBlur();
    await ctx.harness.flush();
    expect(ctx.onMapChange).not.toHaveBeenCalled();
    expect(ctx.getCommitted()).toEqual({ "custom-model": PRICE_A, "custom-model-2": PRICE_B });
    expect(ctx.getInput().value).toBe("custom-model");
    ctx.harness.unmount();
  });

  it("失焦或 Enter 才一次性 trim 提交非冲突 key，保留行顺序并同步本地文本", async () => {
    const ctx = setup({ "custom-model": PRICE_A, "custom-model-2": PRICE_B }, "custom-model");
    await ctx.harness.flush();

    ctx.getInput().onChange({ target: { value: "  gpt-x  " } });
    await ctx.harness.flush();
    expect(ctx.onMapChange).not.toHaveBeenCalled();

    ctx.getInput().onBlur();
    await ctx.harness.flush();
    expect(ctx.onMapChange).toHaveBeenCalledTimes(1);
    expect(ctx.getCommitted()).toEqual({ "gpt-x": PRICE_A, "custom-model-2": PRICE_B });
    await ctx.syncParentKey("gpt-x");
    expect(ctx.getInput().value).toBe("gpt-x");

    // Enter 触发 blur 路径，空串不提交并回退
    ctx.getInput().onChange({ target: { value: "   " } });
    await ctx.harness.flush();
    ctx.getInput().onPressEnter({ currentTarget: { blur: () => ctx.getInput().onBlur() } });
    await ctx.harness.flush();
    expect(ctx.onMapChange).toHaveBeenCalledTimes(1);
    expect(ctx.getInput().value).toBe("gpt-x");
    ctx.harness.unmount();
  });
});
