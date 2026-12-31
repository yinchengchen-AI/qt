// 2A 列表筛选对齐: 三个 listQuerySchema 新增筛选字段的契约测试
//   - contractListQuerySchema: serviceType / ownerUserId
//   - paymentListQuerySchema: method / customerId / receivedAtFrom / receivedAtTo / includeSystemPlans
//   - invoiceListQuerySchema: invoiceType / actualIssueDateFrom / actualIssueDateTo
//   - paymentExportQuerySchema = paymentListQuerySchema.omit(page/pageSize): 导出与列表同筛选
import { describe, it, expect } from "vitest";
import { contractListQuerySchema } from "@/lib/validators/contract";
import { paymentListQuerySchema, paymentExportQuerySchema } from "@/lib/validators/payment";
import { invoiceListQuerySchema } from "@/lib/validators/invoice";

describe("contractListQuerySchema 新筛选", () => {
  it("接受 serviceType 与 ownerUserId", () => {
    const p = contractListQuerySchema.parse({ serviceType: "SECURITY_EVAL", ownerUserId: "u-1" });
    expect(p.serviceType).toBe("SECURITY_EVAL");
    expect(p.ownerUserId).toBe("u-1");
  });

  it("不传新字段时保持可选 (旧调用不炸)", () => {
    const p = contractListQuerySchema.parse({});
    expect(p.serviceType).toBeUndefined();
    expect(p.ownerUserId).toBeUndefined();
  });
});

describe("paymentListQuerySchema 新筛选", () => {
  it("接受 method / customerId / receivedAtFrom / receivedAtTo / includeSystemPlans", () => {
    const p = paymentListQuerySchema.parse({
      method: "BANK_TRANSFER",
      customerId: "c-1",
      receivedAtFrom: "2026-01-01",
      receivedAtTo: "2026-01-31",
      includeSystemPlans: "false"
    });
    expect(p.method).toBe("BANK_TRANSFER");
    expect(p.customerId).toBe("c-1");
    expect(p.receivedAtFrom).toBe("2026-01-01");
    expect(p.receivedAtTo).toBe("2026-01-31");
    expect(p.includeSystemPlans).toBe("false");
  });

  it("includeSystemPlans 只认 'true'/'false' 字符串 (杜绝 z.coerce.boolean 的 'false'→true 坑)", () => {
    expect(paymentListQuerySchema.parse({ includeSystemPlans: "true" }).includeSystemPlans).toBe("true");
    expect(() => paymentListQuerySchema.parse({ includeSystemPlans: "yes" })).toThrow();
    expect(() => paymentListQuerySchema.parse({ includeSystemPlans: "1" })).toThrow();
  });

  it("不传 includeSystemPlans 时为 undefined (service 保持旧口径)", () => {
    expect(paymentListQuerySchema.parse({}).includeSystemPlans).toBeUndefined();
  });
});

describe("paymentExportQuerySchema 与列表同筛选", () => {
  it("剥掉 page/pageSize (导出用 exportMaxRows 兜底), 其余筛选全保留", () => {
    const p = paymentExportQuerySchema.parse({
      page: "3",
      pageSize: "50",
      keyword: "k",
      method: "CASH",
      customerId: "c-9",
      receivedAtFrom: "2026-02-01",
      receivedAtTo: "2026-02-28",
      includeSystemPlans: "true"
    });
    expect(p).not.toHaveProperty("page");
    expect(p).not.toHaveProperty("pageSize");
    expect(p.method).toBe("CASH");
    expect(p.customerId).toBe("c-9");
    expect(p.receivedAtFrom).toBe("2026-02-01");
    expect(p.receivedAtTo).toBe("2026-02-28");
    expect(p.includeSystemPlans).toBe("true");
  });
});

describe("invoiceListQuerySchema 新筛选", () => {
  it("接受 invoiceType / actualIssueDateFrom / actualIssueDateTo", () => {
    const p = invoiceListQuerySchema.parse({
      invoiceType: "VAT_ELECTRONIC",
      actualIssueDateFrom: "2026-01-01",
      actualIssueDateTo: "2026-03-31"
    });
    expect(p.invoiceType).toBe("VAT_ELECTRONIC");
    expect(p.actualIssueDateFrom).toBe("2026-01-01");
    expect(p.actualIssueDateTo).toBe("2026-03-31");
  });

  it("不传新字段时保持可选", () => {
    const p = invoiceListQuerySchema.parse({});
    expect(p.invoiceType).toBeUndefined();
    expect(p.actualIssueDateFrom).toBeUndefined();
    expect(p.actualIssueDateTo).toBeUndefined();
  });
});
