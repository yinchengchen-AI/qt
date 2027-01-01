import { describe, expect, it } from "vitest";
import * as linkageChecks from "@/server/services/contract/linkage-checks";

type NoInvoiceInput = {
  startDate: Date;
  netInvoiced: string;
  asOf?: Date;
  thresholdDays: number;
};
type NoInvoiceEvaluator = (input: NoInvoiceInput) => { daysSinceStart: number; isOverdue: boolean };

const evaluate = (linkageChecks as typeof linkageChecks & {
  evaluateNoInvoiceStatus?: NoInvoiceEvaluator;
}).evaluateNoInvoiceStatus;

function callEvaluator(input: NoInvoiceInput) {
  if (!evaluate) throw new Error("统一 evaluateNoInvoiceStatus 尚未实现");
  return evaluate(input);
}

describe("evaluateNoInvoiceStatus 统一未开票口径", () => {
  const asOf = new Date("2027-01-31T12:00:00+08:00");
  const oldStart = new Date("2026-12-01T00:00:00+08:00");

  it("净额 0 与 0.01 未开票，0.02 已超过容差", () => {
    for (const netInvoiced of ["0", "0.01"]) {
      expect(callEvaluator({ startDate: oldStart, netInvoiced, asOf, thresholdDays: 30 }).isOverdue).toBe(true);
    }
    expect(callEvaluator({ startDate: oldStart, netInvoiced: "0.02", asOf, thresholdDays: 30 }).isOverdue).toBe(false);
  });

  it("生效恰好 30 天不超期，31 天才超期", () => {
    expect(callEvaluator({
      startDate: new Date("2027-01-01T00:00:00+08:00"), netInvoiced: "0", asOf, thresholdDays: 30,
    })).toEqual({ daysSinceStart: 30, isOverdue: false });
    expect(callEvaluator({
      startDate: new Date("2026-12-31T00:00:00+08:00"), netInvoiced: "0", asOf, thresholdDays: 30,
    })).toEqual({ daysSinceStart: 31, isOverdue: true });
  });

  it("未来生效日自然得到负天数且不落预警", () => {
    expect(callEvaluator({
      startDate: new Date("2027-02-01T00:00:00+08:00"), netInvoiced: "0", asOf, thresholdDays: 30,
    })).toEqual({ daysSinceStart: -1, isOverdue: false });
  });

  it("同一 UTC 日期跨过 16:00Z 时按东八区业务日计一天", () => {
    expect(callEvaluator({
      startDate: new Date("2026-12-31T15:59:59.000Z"),
      netInvoiced: "0",
      asOf: new Date("2026-12-31T16:00:00.000Z"),
      thresholdDays: 0,
    })).toEqual({ daysSinceStart: 1, isOverdue: true });
  });
});
