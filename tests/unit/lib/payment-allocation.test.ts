import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
async function clientMod() {
  return import("@/lib/payment/allocation");
}
async function serverMod() {
  return import("@/server/services/payment/allocation");
}
describe("客户端安全整数公分摊辅助（无浮点误差）", () => {
  it("分摊发票候选只接受正金额，负红冲票与零金额票不进入下拉", async () => {
    const m = await clientMod() as Awaited<ReturnType<typeof clientMod>> & {
      isPositiveAllocationInvoiceAmount?: (value: string | number) => boolean;
    };
    expect(m.isPositiveAllocationInvoiceAmount?.("-100")).toBe(false);
    expect(m.isPositiveAllocationInvoiceAmount?.(0)).toBe(false);
    expect(m.isPositiveAllocationInvoiceAmount?.("0.01")).toBe(true);
    expect(m.isPositiveAllocationInvoiceAmount?.(1000)).toBe(true);
  });

  it("parseMoneyCents / sumAllocationCents / formatCents 严格校验两位小数与整数安全范围", async () => {
    const m = await clientMod();
    expect(m.parseMoneyCents("0.10")).toBe(10);
    expect(m.parseMoneyCents("0.2")).toBe(20);
    expect(m.parseMoneyCents(12.34)).toBe(1234);
    expect(m.parseMoneyCents("1.234")).toBeNull();
    expect(m.parseMoneyCents("-1")).toBeNull();
    expect(m.parseMoneyCents("")).toBeNull();
    expect(m.parseMoneyCents("abc")).toBeNull();
    expect(m.parseMoneyCents("9007199254740993.01")).toBeNull();
    expect(m.sumAllocationCents([0.1, 0.2, "0.3"])).toBe(60);
    expect(m.sumAllocationCents(["10.00", "bad"])).toBeNaN();
    expect(m.formatCents(30)).toBe("0.30");
    expect(m.formatCents(-150)).toBe("-1.50");
    expect(m.formatCents(123456789)).toBe("1,234,567.89");
    expect(m.formatCents(-123456700)).toBe("-1,234,567.00");
  });
  it("validateAllocationDraftRows 返回合计、未分配余额、重复与越界原因（容差 1 分）", async () => {
    const m = await clientMod();
    const ok = m.validateAllocationDraftRows(
      [{ invoiceId: "A", amount: "300.00" }, { invoiceId: "B", amount: "200" }],
      "1000.00",
    );
    expect(ok.valid).toBe(true);
    expect(ok.totalCents).toBe(50000);
    expect(ok.remainingCents).toBe(50000);
    expect(m.validateAllocationDraftRows([{ invoiceId: "A", amount: "1000.01" }], "1000.00").valid).toBe(true);
    expect(m.validateAllocationDraftRows([{ invoiceId: "A", amount: "1000.02" }], "1000.00").valid).toBe(false);
    const dup = m.validateAllocationDraftRows(
      [{ invoiceId: "A", amount: "100" }, { invoiceId: "A", amount: "200" }],
      "1000",
    );
    expect(dup.valid).toBe(false);
    expect(dup.duplicateIds).toEqual(["A"]);
    expect(m.validateAllocationDraftRows([{ invoiceId: "A", amount: "0" }], "1000").valid).toBe(false);
    expect(m.validateAllocationDraftRows([{ invoiceId: "A", amount: "1.005" }], "1000").valid).toBe(false);
    expect(m.validateAllocationDraftRows([], "1000")).toMatchObject({ valid: true, totalCents: 0, remainingCents: 100000 });
  });
});
describe("computeEffectivePaidMap 逐笔有效分摊纯 reducer", () => {
  it("有 allocations 时只按分摊行计且绝不回退 invoiceId；无 allocations 才回退全额", async () => {
    const { computeEffectivePaidMap } = await serverMod();
    const map = computeEffectivePaidMap([
      { invoiceId: "A", amount: "1000", allocations: [] },
      {
        invoiceId: "B",
        amount: "1000",
        allocations: [{ invoiceId: "A", amount: "300" }, { invoiceId: "C", amount: "200" }],
      },
      { invoiceId: null, amount: "500", allocations: [{ invoiceId: "C", amount: "50" }] },
    ]);
    expect(map.get("A")?.toFixed(2)).toBe("1300.00");
    expect(map.get("C")?.toFixed(2)).toBe("250.00");
    expect(map.get("B") ?? new Prisma.Decimal(0)).toEqual(new Prisma.Decimal(0));
  });
  it("单行部分分摊 500/1000 只贡献 500，未分配 500 不计入任何发票", async () => {
    const { computeEffectivePaidMap } = await serverMod();
    const map = computeEffectivePaidMap([
      { invoiceId: "A", amount: "1000", allocations: [{ invoiceId: "A", amount: "500" }] },
    ]);
    expect(map.get("A")?.toFixed(2)).toBe("500.00");
  });
  it("targetInvoiceIds 过滤在模式判断之后：过滤集合外的 allocation 不得触发 invoiceId 回退", async () => {
    const { computeEffectivePaidMap } = await serverMod();
    const item = {
      invoiceId: "A",
      amount: "1000",
      allocations: [{ invoiceId: "B", amount: "600" }],
    };
    const onlyA = computeEffectivePaidMap([item], ["A"]);
    expect(onlyA.get("A") ?? new Prisma.Decimal(0)).toEqual(new Prisma.Decimal(0));
    const onlyB = computeEffectivePaidMap([item], ["B"]);
    expect(onlyB.get("B")?.toFixed(2)).toBe("600.00");
  });
});
