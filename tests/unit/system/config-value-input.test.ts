import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, afterEach } from "vitest";
import { getConfigSpec } from "@/lib/shared/system-config-schema";
import { ConfigValueInput } from "@/components/system/config-value-input";
import { ConfigScopePanel } from "@/components/system/config-scope-panel";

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

  it("ConfigScopePanel 初始挂载可渲染 loading 态（不发起真实请求）", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    const html = renderToStaticMarkup(React.createElement(ConfigScopePanel, { scope: "system", readOnly: true }));
    expect(html).toContain("ant-spin");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
