import { describe, expect, it } from "vitest";
import {
  getAnnualReviewRange,
  getAnnualReviewWindow,
  getSummaryReviewTargetYear,
  isAnnualReviewYearAllowed,
  shouldPromptForSession
} from "@/lib/annual-review/campaign";
import { clamp01, easeOutCubic, partialPolylinePoints, staggerProgress } from "@/lib/annual-review/animation";
import { getAnnualReviewScenes } from "@/lib/annual-review/scenes";
import { formatAmountParts } from "@/lib/annual-review/format";
describe("年度回顾东八区活动窗口", () => {
  it("严格在 1/1 00:00:00.000+08 至 1/31 23:59:59.999+08 开启并回顾上一自然年", () => {
    expect(getAnnualReviewWindow(new Date("2026-12-31T15:59:59.999Z"))).toMatchObject({
      campaignYear: 2026,
      reviewYear: 2025,
      inWindow: false
    });
    const start = getAnnualReviewWindow(new Date("2026-12-31T16:00:00.000Z"));
    expect(start).toMatchObject({ campaignYear: 2027, reviewYear: 2026, inWindow: true });
    expect(start.windowStart.toISOString()).toBe("2026-12-31T16:00:00.000Z");
    expect(start.windowEnd.toISOString()).toBe("2027-01-31T15:59:59.999Z");
    expect(getAnnualReviewWindow(new Date("2027-01-31T15:59:59.999Z")).inWindow).toBe(true);
    expect(getAnnualReviewWindow(new Date("2027-01-31T16:00:00.000Z")).inWindow).toBe(false);
    expect(getAnnualReviewWindow(new Date("2028-01-01T00:00:00.000+08:00")).reviewYear).toBe(2027);
  });
  it("完整年度区间精确到东八区年末 23:59:59.999，与进程时区无关", () => {
    const range = getAnnualReviewRange(2026);
    expect(range.from.toISOString()).toBe("2025-12-31T16:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-31T15:59:59.999Z");
    expect(range.previousFrom.toISOString()).toBe("2024-12-31T16:00:00.000Z");
    expect(range.previousTo.toISOString()).toBe("2025-12-31T15:59:59.999Z");
  });
  it("只允许查询已结束自然年，年度总结页默认当年时回落到上一年", () => {
    const now = new Date("2027-01-01T02:00:00.000Z");
    expect(isAnnualReviewYearAllowed(2026, now)).toBe(true);
    expect(isAnnualReviewYearAllowed(2027, now)).toBe(false);
    expect(isAnnualReviewYearAllowed(1999, now)).toBe(false);
    expect(isAnnualReviewYearAllowed(2026.5, now)).toBe(false);
    expect(isAnnualReviewYearAllowed(2027, new Date("2028-01-01T00:00:00+08:00"))).toBe(true);
    expect(getSummaryReviewTargetYear(2027, now)).toBe(2026);
    expect(getSummaryReviewTargetYear(2025, now)).toBe(2025);
  });
});
describe("按登录会话去重的提醒判定", () => {
  const base = {
    now: new Date("2027-01-15T04:00:00.000Z"),
    canView: true,
    sessionVersion: 12,
    lastPromptedSessionVersion: null as number | null,
    completedAt: null as Date | null,
    optOut: false
  };
  it("首次会话、未完成、未 optOut 才提示", () => {
    expect(shouldPromptForSession(base)).toBe(true);
    expect(shouldPromptForSession({ ...base, lastPromptedSessionVersion: 11 })).toBe(true);
    expect(shouldPromptForSession({ ...base, lastPromptedSessionVersion: 12 })).toBe(false);
  });
  it("看完、本年不再提醒、无权限、窗口外均不提示", () => {
    expect(shouldPromptForSession({ ...base, completedAt: new Date() })).toBe(false);
    expect(shouldPromptForSession({ ...base, optOut: true })).toBe(false);
    expect(shouldPromptForSession({ ...base, canView: false })).toBe(false);
    expect(shouldPromptForSession({ ...base, now: new Date("2027-02-01T00:00:00+08:00") })).toBe(false);
  });
});
describe("动画数学与分镜配置", () => {
  it("缓动与交错进度边界收敛", () => {
    expect(clamp01(-2)).toBe(0);
    expect(clamp01(3)).toBe(1);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6);
    for (const i of [0, 3, 9]) {
      expect(staggerProgress(0, i, 10)).toBe(0);
      expect(staggerProgress(1, i, 10)).toBe(1);
    }
  });
  it("折线按弧长比例精确截取", () => {
    const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    expect(partialPolylinePoints(points, 0)).toEqual([]);
    expect(partialPolylinePoints(points, 0.25)).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }]);
    expect(partialPolylinePoints(points, 0.5)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
    expect(partialPolylinePoints(points, 1)).toEqual(points);
  });
  it("10 幕时长合计 116 秒且 key 唯一，金额格式化稳定", () => {
    const scenes = getAnnualReviewScenes(2026);
    expect(scenes).toHaveLength(10);
    expect(new Set(scenes.map((s) => s.key)).size).toBe(10);
    expect(scenes.reduce((sum, s) => sum + s.durationMs, 0)).toBe(116_000);
    expect(formatAmountParts(12_146_614.71)).toEqual({ value: "1,214.66", unit: "万元" });
    expect(formatAmountParts(230_000_000)).toEqual({ value: "2.30", unit: "亿元" });
    expect(formatAmountParts(8_800)).toEqual({ value: "8,800.00", unit: "元" });
  });
});
