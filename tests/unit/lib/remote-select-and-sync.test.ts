import { describe, it, expect, vi } from "vitest";
import * as remoteEntitySelect from "@/components/form/remote-entity-select";
import { syncKeywordFieldToUrl } from "@/lib/client/use-keyword-url-sync";
import { computeRemainingPayableAmount } from "@/lib/invoice/amounts";

const { buildEntitySearchUrl } = remoteEntitySelect;
const formatInvoiceOptionLabel = (remoteEntitySelect as typeof remoteEntitySelect & {
  formatInvoiceOptionLabel?: (record: Record<string, unknown>) => string;
}).formatInvoiceOptionLabel;

describe("远程实体搜索 URL 与回款剩余额度", () => {
  it("invoice 下拉 pageSize 始终不超过 100，并默认只查 ISSUED", () => {
    const url = new URL(buildEntitySearchUrl("invoice", "INV", { contractId: "c1" }), "http://localhost");
    expect(url.pathname).toBe("/api/invoices");
    expect(url.searchParams.get("pageSize")).toBe("100");
    expect(url.searchParams.get("status")).toBe("ISSUED");
    expect(url.searchParams.get("contractId")).toBe("c1");
  });

  it("computeRemainingPayableAmount 扣除已确认与手工计划回款并下限 0", () => {
    expect(computeRemainingPayableAmount(1000, 200)).toBe(800);
    expect(computeRemainingPayableAmount("1000", 1200)).toBe(0);
    expect(computeRemainingPayableAmount(0.3, 0.2)).toBe(0.1);
  });

  it("发票正式号为 null 或空串时标签回退申请单号", () => {
    for (const invoiceNo of [null, ""]) {
      expect(formatInvoiceOptionLabel?.({
        invoiceNo,
        applicationNo: "APP-0001",
        amount: 1000,
        remainingPayableAmount: 400,
      })).toBe("APP-0001 · ¥1,000.00 · 未回 ¥400.00");
    }
  });
});

describe("URL keyword 同步表单", () => {
  it("仅当表单值与 URL 不一致时 setFieldsValue 并触发 submit", () => {
    let value: unknown = "";
    const setFieldsValue = vi.fn((v: Record<string, unknown>) => { value = v.keyword; });
    const form = { getFieldValue: () => value, setFieldsValue };
    expect(syncKeywordFieldToUrl("kw1", form)).toBe(true);
    expect(value).toBe("kw1");
    expect(syncKeywordFieldToUrl("kw1", form)).toBe(false);
    expect(setFieldsValue).toHaveBeenCalledTimes(1);
  });
});
