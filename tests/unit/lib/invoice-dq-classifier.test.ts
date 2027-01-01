import { describe, expect, it } from "vitest";
describe("发票数据质量纯分类与重分类规划", () => {
  it("四类规则保持原口径且 invoiceNo 为 null 时不崩溃不误判号码类", async () => {
    const m = await import("@/lib/invoice/data-quality");
    const classify = m.classifyInvoiceDqIssues;
    expect(typeof classify).toBe("function");
    const pending = classify({ invoiceNo: "0000000123", remark: null, actualIssueDate: null, dueDate: null });
    expect(pending.map((x) => x.code)).toContain("PENDING_INVOICE_NO");
    const nullNo = classify({ invoiceNo: null, remark: "客户不需要发票", actualIssueDate: null, dueDate: null });
    expect(nullNo.map((x) => x.code)).toEqual(["NO_INVOICE_REQUIRED"]);
    const all = classify({
      invoiceNo: "0000000-ABCDUP",
      remark: "发票号重复",
      actualIssueDate: new Date("1990-01-01T00:00:00Z"),
      dueDate: null,
    });
    expect(new Set(all.map((x) => x.code))).toEqual(new Set(["PENDING_INVOICE_NO", "INVALID_AGING_DATE", "DUPLICATE_INVOICE_NO"]));
  });
  it("issueRows 统计命中的问题行数而非不同 code 个数（1 个 code 命中 3 张发票时 issueRows=3）", async () => {
    const m = await import("@/lib/invoice/data-quality");
    const build = m.buildDqPlan;
    expect(typeof build).toBe("function");
    const mkInv = (id: string) => ({ id, invoiceNo: `INV-${id}`, remark: "不需要发票", actualIssueDate: null, dueDate: null, amount: 100 });
    const plan = build([mkInv("1"), mkInv("2"), mkInv("3")], []);
    expect(plan.issueRows).toBe(3);
    expect(plan.affectedInvoices).toBe(3);
    expect(plan.toCreate).toHaveLength(3);
    expect(plan.createCount).toBe(3);
  });
  it("规划覆盖重开 RESOLVED、自动关闭 stale OPEN、更新 detail 与幂等不变", async () => {
    const m = await import("@/lib/invoice/data-quality");
    const invMatch = { id: "in-match", invoiceNo: "INV-NORMAL", remark: "不开票", actualIssueDate: null, dueDate: null, amount: 200 };
    const invNew = { id: "in-new", invoiceNo: "INV-NEW", remark: null, actualIssueDate: new Date("1999-01-01T00:00:00Z"), dueDate: null, amount: 300 };
    const plan = m.buildDqPlan(
      [invMatch, invNew],
      [
        { id: "e-stale", invoiceId: "in-clean", issueCode: "NO_INVOICE_REQUIRED", status: "OPEN", detail: "旧命中详情" },
        { id: "e-reopen", invoiceId: "in-match", issueCode: "NO_INVOICE_REQUIRED", status: "RESOLVED", detail: "不开票" },
        { id: "e-keep", invoiceId: "in-new", issueCode: "INVALID_AGING_DATE", status: "OPEN", detail: "actualIssueDate=1999" },
      ],
    );
    expect(plan.toResolveIds).toContain("e-stale");
    expect(plan.reopenIds).toContain("e-reopen");
    expect(plan.reopenCount).toBe(1);
    expect(plan.autoResolveCount).toBe(1);
    expect(plan.updateCount).toBeGreaterThanOrEqual(1);
    const allItems = m.buildDqPlan([invMatch, invNew], []);
    const simulatedExisting = allItems.toCreate.map((c, i) => ({ id: `sim-${i}`, invoiceId: c.invoiceId, issueCode: c.issueCode, status: "OPEN", detail: c.detail }));
    const second = m.buildDqPlan([invMatch, invNew], simulatedExisting);
    expect(second.createCount + second.reopenCount + second.autoResolveCount + second.updateCount).toBe(0);
    expect(second.unchangedCount).toBe(second.issueRows);
  });
  it("OPEN 但 resolvedAt 非空属于待修复脏状态：计入 toUpdate 而非 unchanged", async () => {
    const { buildDqPlan } = await import("@/lib/invoice/data-quality");
    const inv = { id: "in-open-res", invoiceNo: "INV-OK", remark: "不开票", actualIssueDate: null, dueDate: null, amount: "100" };
    const plan = buildDqPlan(
      [inv],
      [{
        id: "iss-open-res",
        invoiceId: inv.id,
        issueCode: "NO_INVOICE_REQUIRED",
        status: "OPEN",
        detail: "不开票",
        resolvedAt: new Date("2026-01-01T00:00:00.000Z"),
      }],
    );
    expect(plan.updateCount).toBe(1);
    expect(plan.unchangedCount).toBe(0);
    expect(plan.toUpdate).toEqual([{ id: "iss-open-res", detail: "不开票" }]);
  });
  it("金额汇总按分精确累加且结果保留两位小数精度", async () => {
    const { buildDqPlan } = await import("@/lib/invoice/data-quality");
    const rows = ["0.1", "0.2", "0.3", "999999999999.99"].map((amount, i) => ({
      id: `amt-${i}`,
      invoiceNo: "0000000123",
      remark: null,
      actualIssueDate: null,
      dueDate: null,
      amount,
    }));
    const plan = buildDqPlan(rows, []);
    expect(plan.byCode.PENDING_INVOICE_NO.count).toBe(4);
    expect(plan.byCode.PENDING_INVOICE_NO.amount).toBe(1000000000000.59);
  });
});
