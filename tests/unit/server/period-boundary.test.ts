// parseFlexibleBoundary 非法真实日历日契约 (T2 Fix Round 1):
//   "2026-02-30" 这类外形合法但不存在的日期, 不得被 new Date() 静默进位成 3 月 2 日,
//   必须与 "not-a-date" 一样抛 400 VALIDATION_FAILED (列表/导出筛选的"非法日期 400"约定)。
import { describe, it, expect } from "vitest";
import { parseFlexibleBoundary } from "@/server/services/statistics/period";
import { ERROR_CODES } from "@/lib/types/errors";

describe("parseFlexibleBoundary - 非法真实日历日抛 400", () => {
  it.each(["2026-02-30", "2026-13-01", "2026-02-30T12:00:00Z", "2026-02-30 12:00"])(
    "%s → ApiError(VALIDATION_FAILED, 400)",
    (raw) => {
      try {
        parseFlexibleBoundary(raw, false);
        expect.unreachable(`${raw} 不应解析成功`);
      } catch (e) {
        expect((e as { errorCode?: string }).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
        expect((e as { status?: number }).status).toBe(400);
      }
    }
  );

  it("not-a-date 维持原有 400 (回归)", () => {
    expect(() => parseFlexibleBoundary("not-a-date", false)).toThrowError(/无效的日期参数/);
  });
});

describe("parseFlexibleBoundary - 合法输入不受影响", () => {
  it("纯日期 2026-02-28 from/to 分别落东八区日起/日终", () => {
    const from = parseFlexibleBoundary("2026-02-28", false);
    const to = parseFlexibleBoundary("2026-02-28", true);
    expect(from.toISOString()).toBe("2026-02-27T16:00:00.000Z");
    expect(to.toISOString()).toBe("2026-02-28T15:59:59.999Z");
    expect(from.getTime()).toBeLessThan(to.getTime());
  });

  it("合法 ISO datetime 原样解析", () => {
    const d = parseFlexibleBoundary("2026-03-01T12:00:00.000Z", false);
    expect(d.toISOString()).toBe("2026-03-01T12:00:00.000Z");
  });

  it("合法带时间的非 UTC ISO 也能解析 (日期部分真实存在)", () => {
    const d = parseFlexibleBoundary("2026-02-28T12:00:00+08:00", true);
    expect(d.toISOString()).toBe("2026-02-28T04:00:00.000Z");
  });
});
