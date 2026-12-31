import { describe, expect, it } from "vitest";
import {
  bucketOfOverdueDays,
  classifyDueReceivable,
  summarizeReceivableClasses,
  type DueReceivableClass
} from "@/server/services/statistics/receivable-position";

const AS_OF = new Date("2026-12-15T12:00:00.000Z");

function invoiceAt(daysOffset: number, amount = 1000, paid = 0) {
  const basis = new Date(AS_OF.getTime() - daysOffset * 86_400_000);
  return {
    amount,
    paidAmount: paid,
    actualIssueDate: new Date(basis.getTime() - 5 * 86_400_000),
    dueDate: basis,
    isDqExcluded: false
  };
}

describe("classifyDueReceivable", () => {
  it("未来到期（days < 0）归入未到期，绝不进入 90+", () => {
    const future = classifyDueReceivable(invoiceAt(-15), AS_OF);
    expect(future.kind).toBe("not-due");
    if (future.kind === "not-due") {
      expect(future.remaining).toBe(1000);
      expect(future.daysUntilDue).toBe(15);
    }
    expect(bucketOfOverdueDays(0)).toBe("0-30");
  });

  it("逾期四桶边界 0/30/60/90 精确且非负", () => {
    const expected: Array<[number, string]> = [
      [0, "0-30"], [30, "0-30"], [31, "31-60"], [60, "31-60"],
      [61, "61-90"], [90, "61-90"], [91, "90+"], [120, "90+"]
    ];
    for (const [days, bucket] of expected) {
      const cls = classifyDueReceivable(invoiceAt(days), AS_OF);
      expect(cls.kind).toBe("overdue");
      if (cls.kind === "overdue") {
        expect(cls.daysOverdue).toBe(days);
        expect(cls.bucket).toBe(bucket);
      }
    }
  });

  it("dueDate 为空回退 actualIssueDate；部分回款与 <=0.01 结清规则正确", () => {
    const fallback = classifyDueReceivable({
      amount: 1000, paidAmount: 400,
      actualIssueDate: new Date(AS_OF.getTime() - 45 * 86_400_000), dueDate: null, isDqExcluded: false
    }, AS_OF);
    expect(fallback).toMatchObject({ kind: "overdue", remaining: 600, bucket: "31-60" });

    expect(classifyDueReceivable(invoiceAt(10, 1000, 1000), AS_OF)).toEqual({ kind: "skip" });
    expect(classifyDueReceivable(invoiceAt(10, 1000, 999.995), AS_OF)).toEqual({ kind: "skip" });
    expect(classifyDueReceivable(invoiceAt(10, 0, 0), AS_OF)).toEqual({ kind: "skip" });
  });

  it("异常隔离优先于未到期，未来到期的异常票只落 DQ 一组", () => {
    const cls = classifyDueReceivable({ ...invoiceAt(-20), isDqExcluded: true }, AS_OF);
    expect(cls).toEqual({ kind: "dq", remaining: 1000 });
  });
});

describe("summarizeReceivableClasses 互斥完备恒等式", () => {
  it("逾期 + 未到期 + 异常隔离 === 全部未收，桶之和 === 逾期总额", () => {
    const classes: DueReceivableClass[] = [
      classifyDueReceivable(invoiceAt(10, 1000), AS_OF),
      classifyDueReceivable(invoiceAt(40, 2000), AS_OF),
      classifyDueReceivable(invoiceAt(70, 3000), AS_OF),
      classifyDueReceivable(invoiceAt(120, 4000), AS_OF),
      classifyDueReceivable(invoiceAt(-30, 5000), AS_OF),
      classifyDueReceivable({ ...invoiceAt(15, 6000), isDqExcluded: true }, AS_OF)
    ];
    const p = summarizeReceivableClasses(classes);
    expect(p.buckets).toEqual({ "0-30": 1000, "31-60": 2000, "61-90": 3000, "90+": 4000 });
    expect(p.overdueAmount).toBe(10000);
    expect(p.notDueAmount).toBe(5000);
    expect(p.dataQualityExcludedAmount).toBe(6000);
    expect(p.totalOpenAmount).toBe(21000);
    expect(p.overdueAmount + p.notDueAmount + p.dataQualityExcludedAmount).toBe(p.totalOpenAmount);
    expect(p.buckets["0-30"] + p.buckets["31-60"] + p.buckets["61-90"] + p.buckets["90+"]).toBe(p.overdueAmount);
    expect(p.overdueInvoiceCount + p.notDueInvoiceCount + p.dataQualityExcludedInvoiceCount).toBe(p.totalOpenCount);
    expect(p.overdueRatio).toBe(47.62);
    expect(p.over90ShareOfOverdue).toBe(40);
  });

  it("全为 0 时无除零/NaN", () => {
    const p = summarizeReceivableClasses([]);
    expect(p.totalOpenAmount).toBe(0);
    expect(p.overdueRatio).toBe(0);
    expect(p.over90ShareOfOverdue).toBe(0);
    expect(p.totalOpenCount).toBe(0);
  });
});
