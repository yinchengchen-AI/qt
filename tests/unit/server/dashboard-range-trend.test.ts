import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/http/api";
import { resolveDashboardPeriod } from "@/server/services/dashboard/range";
import {
  buildDashboardTrendBuckets,
  pickDashboardTrendGranularity,
  summarizeDashboardTrend
} from "@/server/services/dashboard/trend";

describe("resolveDashboardPeriod（东八区业务日历）", () => {
  it("月度本月 1 日零点起、至 now；月末 31 日同期对齐收敛到上月最后一天同时刻", () => {
    const now = new Date("2026-03-31T07:30:00.000Z"); // 2026-03-31 15:30 +08:00
    const r = resolveDashboardPeriod({ range: "month" }, now);
    expect(r.from.toISOString()).toBe("2026-02-28T16:00:00.000Z"); // 3/1 00:00 CST
    expect(r.to.toISOString()).toBe(now.toISOString());
    expect(r.period.previousFrom).toBe("2026-01-31T16:00:00.000Z"); // 2/1 00:00 CST
    expect(r.period.previousTo).toBe("2026-02-28T07:30:00.000Z"); // 2/28 15:30 CST（非闰年收敛）
    expect(r.period.comparisonLabel).toBe("较上月同期");
    expect(r.period.key).toBe("preset:month");
  });

  it("季度跨年与年度去年同期区间正确且上期末早于本期初", () => {
    const now = new Date("2027-01-15T02:00:00.000Z"); // 2027-01-15 10:00 CST
    const q = resolveDashboardPeriod({ range: "quarter" }, now);
    expect(q.from.toISOString()).toBe("2026-12-31T16:00:00.000Z");
    expect(q.period.previousFrom).toBe("2026-09-30T16:00:00.000Z");
    expect(new Date(q.period.previousTo).getTime()).toBeLessThan(q.from.getTime());
    expect(q.period.comparisonLabel).toBe("较上季同期");

    const y = resolveDashboardPeriod({ range: "year" }, now);
    expect(y.from.toISOString()).toBe("2026-12-31T16:00:00.000Z");
    expect(y.period.previousFrom).toBe("2025-12-31T16:00:00.000Z");
    expect(y.period.comparisonLabel).toBe("较去年同期");
  });

  it("自定义区间前后等长且不相交；from > to 抛 400；预设优先", () => {
    const now = new Date("2026-12-31T02:00:00.000Z");
    const from = "2026-12-01T00:00:00.000Z";
    const to = "2026-12-11T00:00:00.000Z";
    const r = resolveDashboardPeriod({ from, to }, now);
    expect(r.period.preset).toBe("custom");
    expect(r.period.previousFrom).toBe("2026-11-21T00:00:00.000Z");
    expect(r.period.previousTo).toBe("2026-11-30T23:59:59.999Z");
    expect(new Date(r.period.previousTo).getTime()).toBeLessThan(r.from.getTime());
    expect(r.period.comparisonLabel).toBe("较上一等长区间");

    expect(() => resolveDashboardPeriod({ from: to, to: from }, now)).toThrowError(ApiError);
    try {
      resolveDashboardPeriod({ from: to, to: from }, now);
    } catch (e) {
      expect(e).toMatchObject({ status: 400, errorCode: "VALIDATION_FAILED" });
    }

    const presetWins = resolveDashboardPeriod({ range: "month", from, to }, now);
    expect(presetWins.period.key).toBe("preset:month");
  });
});

describe("trend 分桶与汇总守恒", () => {
  it("粒度选择：月按日、季按 7 天段、年按月；自定义按时长", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(pickDashboardTrendGranularity("month", from, from)).toBe("day");
    expect(pickDashboardTrendGranularity("quarter", from, from)).toBe("week");
    expect(pickDashboardTrendGranularity("year", from, from)).toBe("month");
    expect(pickDashboardTrendGranularity("custom", from, new Date(from.getTime() + 30 * 86_400_000))).toBe("day");
    expect(pickDashboardTrendGranularity("custom", from, new Date(from.getTime() + 100 * 86_400_000))).toBe("week");
    expect(pickDashboardTrendGranularity("custom", from, new Date(from.getTime() + 300 * 86_400_000))).toBe("month");
  });

  it("week 桶首尾相接无重叠，边界时刻只落一桶，trend 求和等于流量总额", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-01-31T23:59:59.999Z");
    const buckets = buildDashboardTrendBuckets(from, to, "week");
    expect(buckets.length).toBe(5); // 4 个完整 7 天段 + 3 天尾段
    for (let i = 0; i < buckets.length - 1; i++) {
      expect(buckets[i]!.endMs + 1).toBe(buckets[i + 1]!.startMs);
    }
    expect(buckets[buckets.length - 1]!.endMs).toBe(to.getTime());

    const b1Start = buckets[1]!.startMs;
    const contracts = [
      { date: new Date(b1Start - 1), amount: "100.10" },
      { date: new Date(b1Start), amount: "200.20" },
      { date: new Date(from.getTime() - 1), amount: "999" }, // 区间外不计
      { date: to, amount: "300.30" }
    ];
    const trend = summarizeDashboardTrend(buckets, { from, to }, contracts, [], []);
    const sum = trend.reduce((s, t) => s + t.contractAmount, 0);
    expect(Number(sum.toFixed(2))).toBe(600.6);
    expect(trend[0]!.contractAmount).toBe(100.1);
    expect(trend[1]!.contractAmount).toBe(200.2);
  });

  it("月度自然月分桶按东八区日历归属：UTC 月末 16:00 即次月零点", () => {
    const from = new Date("2026-01-31T16:00:00.000Z"); // 2/1 00:00 CST
    const to = new Date("2026-03-31T15:59:59.999Z"); // 3/31 23:59:59.999 CST
    const buckets = buildDashboardTrendBuckets(from, to, "month");
    expect(buckets.map((b) => b.label)).toEqual(["2月", "3月"]);
    const invoices = [
      { date: new Date("2026-02-28T15:59:59.999Z"), amount: 100 }, // 2/28 23:59:59 CST -> 2月
      { date: new Date("2026-02-28T16:00:00.000Z"), amount: 200 } // 3/1 00:00 CST -> 3月
    ];
    const trend = summarizeDashboardTrend(buckets, { from, to }, [], invoices, []);
    expect(trend.map((t) => t.invoiceAmount)).toEqual([100, 200]);
  });
});
