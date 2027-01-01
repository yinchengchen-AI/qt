import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import * as allocation from "@/server/services/payment/allocation";

describe("Payment.confirmedAt 历史已收 cutoff", () => {
  it("生成 COALESCE(confirmedAt, receivedAt) <= cutoff 的等价 Prisma 条件", () => {
    const cutoff = new Date("2026-06-30T15:59:59.999Z");
    expect(allocation.paymentPaidCutoffWhere?.(cutoff)).toEqual({
      OR: [
        { confirmedAt: { lte: cutoff } },
        { AND: [{ confirmedAt: null }, { receivedAt: { lte: cutoff } }] },
      ],
    });
  });

  it("逐笔先决定分摊或回退模式，再向访问器输出完整有效贡献", () => {
    const visits: Array<{ invoiceId: string; amount: string }> = [];
    const visit = (invoiceId: string, amount: Prisma.Decimal) => {
      visits.push({ invoiceId, amount: amount.toFixed(2) });
    };
    allocation.forEachEffectivePaymentContribution?.({
      invoiceId: "legacy-target",
      amount: "999.00",
      allocations: [
        { invoiceId: "inv-a", amount: "300.00" },
        { invoiceId: "inv-b", amount: "400.00" },
      ],
    }, visit);
    allocation.forEachEffectivePaymentContribution?.({
      invoiceId: "inv-c",
      amount: "500.00",
      allocations: [],
    }, visit);
    expect(visits).toEqual([
      { invoiceId: "inv-a", amount: "300.00" },
      { invoiceId: "inv-b", amount: "400.00" },
      { invoiceId: "inv-c", amount: "500.00" },
    ]);
  });
});
