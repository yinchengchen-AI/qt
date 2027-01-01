import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { businessDayStart } from "@/lib/shared/business-date";

async function loadCalc() {
  return import("@/lib/invoice/aging-calc").catch(() => null);
}

function businessDateDaysBefore(asOf: Date, days: number): Date {
  const shifted = new Date(asOf.getTime() - days * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(shifted);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return businessDayStart(value("year"), value("month"), value("day"));
}

describe("calculateAgingForDate 纯账龄计算", () => {
  it("0/1/30/31/60/61/90/91 天边界进入正确桶且总额与数量精确", async () => {
    const calc = await loadCalc();
    expect(calc).not.toBeNull();
    if (!calc) return;
    const asOf = new Date("2026-06-30T23:00:00.000+08:00");
    const cases = [
      { days: 0, amount: "100", bucket: "0-30" },
      { days: 1, amount: "200", bucket: "0-30" },
      { days: 30, amount: "300", bucket: "0-30" },
      { days: 31, amount: "400", bucket: "31-60" },
      { days: 60, amount: "500", bucket: "31-60" },
      { days: 61, amount: "600", bucket: "61-90" },
      { days: 90, amount: "700", bucket: "61-90" },
      { days: 91, amount: "800", bucket: "90+" },
    ] as const;
    const result = calc.calculateAgingForDate({
      basis: "due",
      asOf,
      invoices: cases.map((item) => ({
        id: `inv-${item.days}`,
        amount: item.amount,
        actualIssueDate: new Date("2026-01-01T00:00:00.000+08:00"),
        dueDate: businessDateDaysBefore(asOf, item.days),
      })),
      paidByInvoice: new Map(),
      dqCodesByInvoice: new Map(),
    });
    expect(result.items.map((item) => ({ invoiceId: item.invoiceId, daysOverdue: item.daysOverdue, bucket: item.bucket }))).toEqual(
      cases.map((item) => ({ invoiceId: `inv-${item.days}`, daysOverdue: item.days, bucket: item.bucket })),
    );
    expect(result.buckets).toEqual({ "0-30": 600, "31-60": 900, "61-90": 1300, "90+": 800 });
    expect(result.totalReceivable).toBe(3600);
    expect(result.invoiceCount).toBe(8);
  });

  it("按顺序排除无基准、未来开票、未来基准，并保留 actualIssueDate 为空的 due 历史行", async () => {
    const calc = await loadCalc();
    expect(calc).not.toBeNull();
    if (!calc) return;
    const asOf = new Date("2026-06-30T15:59:59.999Z");
    const result = calc.calculateAgingForDate({
      basis: "due",
      asOf,
      asOfEnd: asOf,
      invoices: [
        { id: "no-basis", amount: "10", actualIssueDate: null, dueDate: null },
        { id: "future-issue", amount: "20", actualIssueDate: new Date("2026-07-01T00:00:00.000+08:00"), dueDate: new Date("2026-06-01T00:00:00.000+08:00") },
        { id: "future-due-dq", amount: "30", actualIssueDate: new Date("2026-06-01T00:00:00.000+08:00"), dueDate: new Date("2026-07-01T00:00:00.000+08:00") },
        { id: "null-issue-legacy", amount: "40", actualIssueDate: null, dueDate: new Date("2026-06-29T00:00:00.000+08:00") },
        { id: "issue-after-exact-end", amount: "50", actualIssueDate: new Date("2026-07-01T00:00:00.000+08:00"), dueDate: new Date("2026-06-30T00:00:00.000+08:00") },
      ],
      paidByInvoice: new Map(),
      dqCodesByInvoice: new Map([["future-due-dq", ["INVALID_AGING_DATE"]]]),
    });
    expect(result.items).toEqual([
      expect.objectContaining({ invoiceId: "null-issue-legacy", daysOverdue: 1, remaining: 40, bucket: "0-30" }),
    ]);
    expect(result.dataQualityExcludedAmount).toBe(0);
    expect(result.dataQualityExcludedInvoiceCount).toBe(0);
  });

  it("剩余 <=0.01 排除，DQ 金额/票数/byCode 独立于主桶且使用 rounded remaining", async () => {
    const calc = await loadCalc();
    expect(calc).not.toBeNull();
    if (!calc) return;
    const asOf = new Date("2026-06-30T15:59:59.999Z");
    const dueDate = new Date("2026-06-01T00:00:00.000+08:00");
    const actualIssueDate = new Date("2026-05-01T00:00:00.000+08:00");
    const result = calc.calculateAgingForDate({
      basis: "due",
      asOf,
      invoices: [
        { id: "zero", amount: "100", actualIssueDate, dueDate },
        { id: "one-cent", amount: "100", actualIssueDate, dueDate },
        { id: "two-cents", amount: "100", actualIssueDate, dueDate },
        { id: "dq", amount: "80.105", actualIssueDate, dueDate },
        { id: "normal", amount: "20", actualIssueDate, dueDate },
      ],
      paidByInvoice: new Map([
        ["zero", new Prisma.Decimal("100.01")],
        ["one-cent", new Prisma.Decimal("99.99")],
        ["two-cents", new Prisma.Decimal("99.98")],
        ["dq", new Prisma.Decimal("0.005")],
      ]),
      dqCodesByInvoice: new Map([["dq", ["INVALID_AGING_DATE", "PENDING_INVOICE_NO"]]]),
    });
    expect(result.items.map((item) => item.invoiceId)).toEqual(["two-cents", "normal"]);
    expect(result.totalReceivable).toBe(20.02);
    expect(result.invoiceCount).toBe(2);
    expect(result.dataQualityExcludedAmount).toBe(80.1);
    expect(result.dataQualityExcludedInvoiceCount).toBe(1);
    expect(result.dataQualityByCode).toEqual({
      INVALID_AGING_DATE: { amount: 80.1, invoiceCount: 1 },
      PENDING_INVOICE_NO: { amount: 80.1, invoiceCount: 1 },
    });
  });
});

describe("sumContributionsAt", () => {
  it("按回款确认时点 cutoff 累计目标发票，边界时刻包含且支持多票贡献", async () => {
    const calc = await loadCalc();
    expect(calc).not.toBeNull();
    if (!calc) return;
    const cutoff = new Date("2026-06-30T15:59:59.999Z");
    const index = new Map([
      ["inv-a", [
        { at: cutoff.getTime() - 1, amount: new Prisma.Decimal("100") },
        { at: cutoff.getTime(), amount: new Prisma.Decimal("20") },
        { at: cutoff.getTime() + 1, amount: new Prisma.Decimal("999") },
      ]],
      ["inv-b", [{ at: cutoff.getTime() - 1, amount: new Prisma.Decimal("50") }]],
      ["inv-c", [{ at: cutoff.getTime() - 1, amount: new Prisma.Decimal("500") }]],
    ]);
    const result = calc.sumContributionsAt(index, ["inv-a", "inv-b"], cutoff);
    expect(result.get("inv-a")?.toFixed(2)).toBe("120.00");
    expect(result.get("inv-b")?.toFixed(2)).toBe("50.00");
    expect(result.has("inv-c")).toBe(false);
  });
});
