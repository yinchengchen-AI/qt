import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyDueReceivable } from "@/server/services/statistics/receivable-position";
import { isContractPastEnd } from "@/lib/contract/schedule";
import { computeRemainingPayableAmount, computeUnpaidInvoiceAmount } from "@/lib/invoice/amounts";
import { invoiceActionSchema, invoiceCreateSchema, invoiceUpdateSchema } from "@/lib/validators/invoice";
import { expiryTone } from "@/app/(app)/contracts/workbench/_components/expiry-badge";

afterEach(() => {
  vi.useRealTimers();
});

describe("东八区业务日边界不变量", () => {
  it("到期日当地零点存储后，当天上午按东八区日差为 0 天而非 UTC 差出来的 1 天", () => {
    const due = new Date("2026-12-31T00:00:00+08:00");
    const morning = new Date("2026-12-31T09:00:00+08:00");
    const cls = classifyDueReceivable({ amount: 1000, paidAmount: 0, actualIssueDate: due, dueDate: due, isDqExcluded: false }, morning);
    expect(cls).toMatchObject({ kind: "overdue", daysOverdue: 0, bucket: "0-30" });

    const prevNight = new Date("2026-12-30T23:30:00+08:00");
    const beforeDue = classifyDueReceivable({ amount: 1000, paidAmount: 0, actualIssueDate: due, dueDate: due, isDqExcluded: false }, prevNight);
    expect(beforeDue).toMatchObject({ kind: "not-due", daysUntilDue: 1 });
  });

  it("合同服务止期包含当天，次日 00:00（东八区）才算过期", () => {
    const end = "2026-12-31T00:00:00+08:00";
    expect(isContractPastEnd(end, new Date("2026-12-31T23:59:00+08:00"))).toBe(false);
    expect(isContractPastEnd(end, new Date("2027-01-01T00:00:00+08:00"))).toBe(true);
  });

  it("到期标签使用东八区日差：当天显示今天到期、次日显示逾期 1 天", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T10:00:00+08:00"));
    expect(expiryTone("2026-12-31T00:00:00+08:00")).toEqual({ color: "orange", label: "今天到期" });
    vi.setSystemTime(new Date("2027-01-01T08:00:00+08:00"));
    expect(expiryTone("2026-12-31T00:00:00+08:00")).toEqual({ color: "red", label: "逾期 1 天" });
  });
});

describe("金额与校验口径", () => {
  it("可再登记额度用 Decimal，未收余额只减已确认实收", () => {
    expect(computeRemainingPayableAmount("100.01", "66.66")).toBe(33.35);
    expect(computeUnpaidInvoiceAmount("1000", "400")).toBe(600);
  });

  it("个人专票拒绝、出票号去空格、可选字段 null 清空", () => {
    expect(invoiceCreateSchema.safeParse({
      contractId: "c1", invoiceNo: "INV1", invoiceType: "VAT_SPECIAL", amount: 100,
      taxRate: 0.06, applyDate: "2026-01-01T00:00:00.000Z", titleType: "PERSONAL", titleName: "张三",
    }).success).toBe(false);
    expect(invoiceActionSchema.safeParse({ action: "issue", invoiceNo: "  " }).success).toBe(false);
    expect(invoiceUpdateSchema.safeParse({ dueDate: null, taxNo: null }).success).toBe(true);
  });
});
