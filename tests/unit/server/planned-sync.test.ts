import { describe, it, expect } from "vitest";
import { computeAutoPlannedTarget } from "@/server/services/payment/planned-sync";

describe("系统预建 -PLANNED 回款剩余额度计算", () => {
  it("部分手工回款确认后自动计划扣减，足额后归零取消", () => {
    expect(computeAutoPlannedTarget(1000, 0, 0)).toBe(1000);
    expect(computeAutoPlannedTarget(1000, 400, 0)).toBe(600);
    expect(computeAutoPlannedTarget(1000, 400, 300)).toBe(300);
    expect(computeAutoPlannedTarget(1000, 1000, 0)).toBe(0);
    expect(computeAutoPlannedTarget(1000, 1200, 0)).toBe(0);
  });
});
