import { describe, expect, it } from "vitest";

async function loadHelper() {
  return import("@/lib/contract/installment").catch(() => null);
}

describe("validateInstallmentPlanTotal", () => {
  it("null/undefined 不校验，非数组与空数组按 allowEmpty 分别处理", async () => {
    const mod = await loadHelper();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(mod.validateInstallmentPlanTotal(null, 100)).toBeNull();
    expect(mod.validateInstallmentPlanTotal(undefined, 100)).toBeNull();
    expect(mod.validateInstallmentPlanTotal({ legacy: true }, 100)).toBe("分期计划必须是数组");
    expect(mod.validateInstallmentPlanTotal([], 100)).toBe("分期计划至少包含一期");
    expect(mod.validateInstallmentPlanTotal([], 100, { allowEmpty: true })).toBeNull();
  });

  it("每期必须是有有限正金额的 object，拒绝 NaN/Infinity/负数/零/字符串", async () => {
    const mod = await loadHelper();
    expect(mod).not.toBeNull();
    if (!mod) return;
    for (const plan of [null, "bad", { amount: -1 }, { amount: 0 }, { amount: Number.NaN }, { amount: Number.POSITIVE_INFINITY }, { amount: "100" }]) {
      const input = plan === null ? [null] : plan === "bad" ? ["bad"] : [plan];
      expect(mod.validateInstallmentPlanTotal(input, 100)).toBe("分期每期金额须大于0");
    }
    expect(mod.validateInstallmentPlanTotal([{ amount: 100 }], 100)).toBeNull();
  });

  it("整数分累计允许 0.01 容差，拒绝 0.02 差异与非有限合同总额", async () => {
    const mod = await loadHelper();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(mod.validateInstallmentPlanTotal([{ amount: 60 }, { amount: 40 }], 100)).toBeNull();
    expect(mod.validateInstallmentPlanTotal([{ amount: 60 }, { amount: 40.01 }], "100.00")).toBeNull();
    expect(mod.validateInstallmentPlanTotal([{ amount: 60 }, { amount: 40.02 }], 100)).toBe("分期计划金额合计须等于合同总额（容差0.01）");
    expect(mod.validateInstallmentPlanTotal([{ amount: 100 }], Number.NaN)).toBe("分期计划金额合计须等于合同总额（容差0.01）");
    expect(mod.validateInstallmentPlanTotal([{ amount: 100 }], "not-a-number")).toBe("分期计划金额合计须等于合同总额（容差0.01）");
  });
});
