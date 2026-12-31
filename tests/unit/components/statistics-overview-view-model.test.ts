import { describe, expect, it } from "vitest";
import { resolveStatsPeriod } from "@/server/services/statistics/period";
import type { RegionBreakdownItem } from "@/lib/types/statistics-overview";
import {
  buildOverviewExportUrl,
  buildOverviewSummaryRequest,
  buildRegionBarModel
} from "@/app/(app)/statistics/overview/_components/overview-view-model";

describe("统计分析视图模型纯函数", () => {
  it("预设与自定义请求 key 与服务端 period.key 一致，自定义 URL 不传 preset/range", () => {
    const now = new Date("2026-12-15T08:00:00.000Z");
    for (const preset of ["month", "quarter", "year"] as const) {
      const r = buildOverviewSummaryRequest({ kind: "preset", preset });
      expect(r.key).toBe(resolveStatsPeriod({ range: preset }, now).period.key);
      expect(r.url).toBe(`/api/statistics/overview?preset=${preset}`);
    }
    const c = buildOverviewSummaryRequest({ kind: "custom", fromDay: "2026-11-01", toDay: "2026-11-30" });
    const u = new URL(c.url, "http://localhost");
    expect(u.searchParams.get("preset")).toBeNull();
    expect(u.searchParams.get("range")).toBeNull();
    expect(u.searchParams.get("from")).toBe("2026-10-31T16:00:00.000Z");
    expect(u.searchParams.get("to")).toBe("2026-11-30T15:59:59.999Z");
    const server = resolveStatsPeriod({ from: u.searchParams.get("from")!, to: u.searchParams.get("to")! }, now);
    expect(c.key).toBe(server.period.key);
    expect(buildOverviewExportUrl(server.period)).toContain(`from=${encodeURIComponent(server.period.from)}`);
    expect(buildOverviewExportUrl(server.period)).not.toContain("preset=");
  });

  it("区域 Top N + 其余行在所有指标下的展示值之和严格等于全部区域总额", () => {
    const regions: RegionBreakdownItem[] = Array.from({ length: 12 }, (_, i) => ({
      key: `r-${i}`,
      label: `区域${i + 1}`,
      district: `区${i + 1}`,
      town: null,
      contractCount: i + 1,
      dealCustomerCount: i + 1,
      contractAmount: (12 - i) * 1000,
      invoiceAmount: i === 3 ? -500 : i * 123.45,
      paymentAmount: i % 2 === 0 ? i * 200 : 0
    }));
    for (const metric of ["contract", "invoice", "payment"] as const) {
      const field = metric === "contract" ? "contractAmount" : metric === "invoice" ? "invoiceAmount" : "paymentAmount";
      const m = buildRegionBarModel(regions, metric, 5);
      const rowsSum = Math.round(m.rows.reduce((s, r) => s + r.value, 0) * 100) / 100;
      const allSum = Math.round(regions.reduce((s, r) => s + r[field], 0) * 100) / 100;
      expect(rowsSum).toBe(allSum);
      expect(m.total).toBe(allSum);
      const nonZeroCount = regions.filter((r) => r[field] !== 0).length;
      expect(m.rows.filter((r) => r.isOther).length).toBe(nonZeroCount > 5 ? 1 : 0);
      expect(m.rows.every((r) => r.widthPercent >= 0 && r.widthPercent <= 100)).toBe(true);
    }
  });
});
