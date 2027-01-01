import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

async function loadComponent() {
  return import("@/app/(app)/contracts/[id]/_components/installment-plan").catch(() => null);
}

describe("InstallmentPlanSection 只读展示", () => {
  it("展示阶段/金额/计划日期/条件及整数分合计与合同总额", async () => {
    const mod = await loadComponent();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const html = renderToStaticMarkup(createElement(mod.InstallmentPlanSection, {
      plan: [
        { phase: "首付款", amount: 60, dueDate: "2026-06-01T00:00:00.000Z", condition: "合同签订" },
        { phase: "尾款", amount: 40 },
      ],
      totalAmount: "100.00",
    }));
    for (const text of ["分期计划", "阶段", "金额", "计划日期", "条件", "首付款", "尾款", "合同签订", "合计金额", "合同总额"]) {
      expect(html).toContain(text);
    }
    expect(html.match(/¥100\.00/g)?.length).toBe(2);
    expect(html).toContain("¥60.00");
    expect(html).toContain("¥40.00");
    expect(html).toContain("2026-06-01");
    expect(html).toContain("<td");
  });

  it("null/空数组/非数组不渲染，畸形旧行安全降级", async () => {
    const mod = await loadComponent();
    expect(mod).not.toBeNull();
    if (!mod) return;
    for (const plan of [null, [], { legacy: true }]) {
      expect(renderToStaticMarkup(createElement(mod.InstallmentPlanSection, { plan, totalAmount: 100 }))).toBe("");
    }
    const html = renderToStaticMarkup(createElement(mod.InstallmentPlanSection, {
      plan: [null, { phase: 123, amount: Number.NaN, dueDate: 456, condition: false }],
      totalAmount: 100,
    }));
    expect(html).toContain("分期计划");
    expect(html).not.toContain("NaN");
  });
});
