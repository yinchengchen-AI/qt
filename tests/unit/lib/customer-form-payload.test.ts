import { describe, expect, it } from "vitest";
import { buildCustomerFormPayload } from "@/lib/customer/form-payload";

describe("buildCustomerFormPayload — 客户表单提交载荷", () => {
  const regionText = { province: "浙江省", city: "杭州市", district: undefined, town: undefined };

  it("ProForm onFinish 滤掉空串时，仍从原始表单值取到空串并显式传 null 清空开票字段", () => {
    const valuesFromProFormOnFinish = { name: "客户甲", customerType: "ENTERPRISE", ownerUserId: "user-1", region: ["330000", "330100"] };
    const rawFormValues = {
      name: "客户甲",
      customerType: "ENTERPRISE",
      invoiceTitle: "  新抬头  ",
      invoiceBankName: "",
      invoiceBankAccount: "  ",
      ownerUserId: "user-1"
    };

    const payload = buildCustomerFormPayload(valuesFromProFormOnFinish, rawFormValues, { isAdmin: true, ...regionText });

    expect(payload.invoiceBankName).toBeNull();
    expect(payload.invoiceBankAccount).toBeNull();
    expect(payload.invoiceTitle).toBe("新抬头");
    expect(Object.prototype.hasOwnProperty.call(payload, "invoiceTaxNo")).toBe(false);
    expect(payload.ownerUserId).toBe("user-1");
    expect(payload.province).toBe("浙江省");
    expect(payload.city).toBe("杭州市");
    expect("region" in payload).toBe(false);
  });

  it("非 ADMIN 提交始终剥离 ownerUserId；显式 null 保持清空语义", () => {
    const payload = buildCustomerFormPayload(
      { name: "客户乙", ownerUserId: "user-1" },
      { invoicePhone: null, ownerUserId: "user-1" },
      { isAdmin: false, ...regionText }
    );

    expect("ownerUserId" in payload).toBe(false);
    expect(payload.invoicePhone).toBeNull();
  });
});
