import { describe, expect, it } from "vitest";
import { ACTION, RESOURCE, type Permission } from "@/lib/shared/permissions";
import { resolveDashboardPeriod } from "@/server/services/dashboard/range";
import {
  buildDrilldownUrl,
  buildSparklinePoints,
  buildSummaryRequest,
  canOpenDrilldown,
  formatDashboardMoney,
  formatExactMoney,
  formatGrowthChip,
  formatPeriodRangeText,
  formatPeriodShortLabel,
  sharePercent,
  type DashboardUserContext
} from "@/app/(app)/dashboard/_components/dashboard-view-model";
import type { DashboardSummary } from "@/lib/types/dashboard";

describe("formatDashboardMoney / formatExactMoney", () => {
  it("按万/亿自适应且单位干净，负数与千分位正确", () => {
    expect(formatDashboardMoney(0)).toMatchObject({ text: "¥0.00", unit: "" });
    expect(formatDashboardMoney(9999.99)).toMatchObject({ text: "¥9,999.99", unit: "" });
    expect(formatDashboardMoney(10000)).toMatchObject({ text: "¥1.00", unit: "万" });
    expect(formatDashboardMoney(12345678)).toMatchObject({ text: "¥1,234.57", unit: "万", full: "¥12,345,678.00" });
    expect(formatDashboardMoney(99999000)).toMatchObject({ text: "¥9,999.90", unit: "万" });
    expect(formatDashboardMoney(100249000)).toMatchObject({ text: "¥1.00", unit: "亿" });
    expect(formatDashboardMoney(-12345)).toMatchObject({ text: "-¥1.23", unit: "万", full: "-¥12,345.00" });
    expect(formatDashboardMoney(-250000000)).toMatchObject({ text: "-¥2.50", unit: "亿" });
  });

  it("精确格式负号位于 ¥ 之前，不产生 ¥- 或 万 元", () => {
    expect(formatExactMoney(-1234.5)).toBe("-¥1,234.50");
    expect(formatExactMoney(null)).toBe("¥0.00");
    const combined = formatDashboardMoney(100000);
    expect(`${combined.text} ${combined.unit}`.trim()).not.toContain("万 元");
  });
});

describe("formatGrowthChip / sharePercent", () => {
  it("上期基数为 null 时不伪造增长率", () => {
    expect(formatGrowthChip(null, "较上月同期")).toEqual({ text: "较上月同期 无基数", direction: "flat" });
    expect(formatGrowthChip(12.34, "较上月同期")).toEqual({ text: "较上月同期 +12.34%", direction: "up" });
    expect(formatGrowthChip(-55.44, "较上月同期")).toEqual({ text: "较上月同期 -55.44%", direction: "down" });
    expect(formatGrowthChip(0, "较去年同期")).toEqual({ text: "较去年同期 0.00%", direction: "flat" });
  });

  it("分母为 0 时占比安全为 0", () => {
    expect(sharePercent(10, 0)).toBe(0);
    expect(sharePercent(25, 200)).toBe(12.5);
  });
});

describe("buildSummaryRequest / buildDrilldownUrl", () => {
  it("预设与自定义 query 构造正确，且自定义 key 与服务端 period.key 完全一致", () => {
    const month = buildSummaryRequest({ kind: "preset", preset: "month" });
    expect(month.key).toBe("preset:month");
    expect(month.url).toBe("/api/dashboard/summary?range=month");

    const custom = buildSummaryRequest({ kind: "custom", fromDay: "2026-12-01", toDay: "2026-12-31" });
    const url = new URL(custom.url, "http://localhost");
    expect(url.searchParams.get("range")).toBeNull();
    expect(url.searchParams.get("from")).toBe("2026-11-30T16:00:00.000Z");
    expect(url.searchParams.get("to")).toBe("2026-12-31T15:59:59.999Z");
    const serverPeriod = resolveDashboardPeriod({ from: url.searchParams.get("from")!, to: url.searchParams.get("to")! }, new Date("2026-12-31T02:00:00.000Z"));
    expect(custom.key).toBe(serverPeriod.period.key);

    const invalid = buildSummaryRequest({ kind: "custom", fromDay: "2026-12-31", toDay: "2026-12-01" });
    expect(invalid.key).toBe("preset:month");
  });

  it("钻取 URL 跟随屏幕已展示 period，区间类带区间、时点类不带区间", () => {
    const presetPeriod: DashboardSummary["period"] = {
      key: "preset:quarter",
      preset: "quarter",
      from: "2026-09-30T16:00:00.000Z",
      to: "2026-12-31T02:00:00.000Z",
      previousFrom: "2026-06-30T16:00:00.000Z",
      previousTo: "2026-09-30T02:00:00.000Z",
      comparisonLabel: "较上季同期"
    };
    const flowUrl = new URL(buildDrilldownUrl({ type: "contract-sign" }, presetPeriod, 2, 10), "http://localhost");
    expect(flowUrl.searchParams.get("range")).toBe("quarter");
    expect(flowUrl.searchParams.get("page")).toBe("2");

    const arUrl = new URL(buildDrilldownUrl({ type: "receivable", bucket: "90+" }, presetPeriod, 1, 10), "http://localhost");
    expect(arUrl.searchParams.get("range")).toBeNull();
    expect(arUrl.searchParams.get("bucket")).toBe("90+");

    const customPeriod = { ...presetPeriod, key: "custom:x", preset: "custom" as const };
    const customFlow = new URL(buildDrilldownUrl({ type: "invoice-issued" }, customPeriod, 1, 10), "http://localhost");
    expect(customFlow.searchParams.get("range")).toBeNull();
    expect(customFlow.searchParams.get("from")).toBe(customPeriod.from);
    expect(customFlow.searchParams.get("to")).toBe(customPeriod.to);
  });
});

describe("日期展示 / sparkline / 权限门禁", () => {
  it("用东八区业务日历格式化 UTC ISO 区间边界", () => {
    const p = {
      preset: "month" as const,
      from: "2026-11-30T16:00:00.000Z",
      to: "2026-12-31T01:56:00.000Z"
    };
    expect(formatPeriodRangeText(p)).toBe("2026-12-01 ~ 2026-12-31");
    expect(formatPeriodShortLabel(p)).toBe("2026年12月");
  });

  it("sparkline 空数组与恒值边界稳定", () => {
    expect(buildSparklinePoints([])).toBe("");
    expect(buildSparklinePoints([5])).toBe("0,14.00 160,14.00");
    expect(buildSparklinePoints([3, 3, 3])).toBe("0.00,14.00 80.00,14.00 160.00,14.00");
  });

  it("canOpenDrilldown 同时要求 STATISTICS.READ 和目标资源 READ", () => {
    const permissions: Permission[] = [
      { resource: RESOURCE.STATISTICS, actions: [ACTION.READ] },
      { resource: RESOURCE.INVOICE, actions: [ACTION.READ] }
    ];
    const user: DashboardUserContext = { id: "u1", employeeNo: "e1", name: "测试", roleCode: "SALES", permissions };
    expect(canOpenDrilldown(user, "invoice-issued")).toBe(true);
    expect(canOpenDrilldown(user, "receivable")).toBe(true);
    expect(canOpenDrilldown(user, "contract-sign")).toBe(false);
    expect(canOpenDrilldown(user, "payment-received")).toBe(false);
    expect(canOpenDrilldown({ ...user, permissions: [permissions[1]!] }, "invoice-issued")).toBe(false);
  });
});
