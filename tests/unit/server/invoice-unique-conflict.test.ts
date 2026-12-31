// isInvoiceNumberUniqueConflict 纯函数单测 (Task 1 Fix Round 1)
// 只映射 Invoice_invoiceNo_key / Invoice_applicationNo_key 两类唯一冲突,
// 同事务内 Payment/Sequence/Attachment 等其他 P2002 一律原样抛出 (不转 422)。

import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { isInvoiceNumberUniqueConflict } from "@/server/services/invoice/unique-conflict";

function p2002(target: unknown) {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields", {
    code: "P2002",
    clientVersion: "7.9.1",
    meta: { target }
  });
}

// Prisma 7 driver adapter 真实形态 (pg 23505): target 为空, 字段名带引号, originalMessage 含约束名
function p2002DriverAdapter(fields: string[], constraintName: string) {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields", {
    code: "P2002",
    clientVersion: "7.9.1",
    meta: {
      modelName: "Invoice",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          originalCode: "23505",
          originalMessage: `duplicate key value violates unique constraint "${constraintName}"`,
          kind: "UniqueConstraintViolation",
          constraint: { fields }
        }
      }
    }
  });
}

describe("isInvoiceNumberUniqueConflict", () => {
  it("字段名形态: invoiceNo/applicationNo → true", () => {
    expect(isInvoiceNumberUniqueConflict(p2002(["invoiceNo"]))).toBe(true);
    expect(isInvoiceNumberUniqueConflict(p2002(["applicationNo"]))).toBe(true);
  });

  it("约束名形态: Invoice_invoiceNo_key / Invoice_applicationNo_key → true", () => {
    expect(isInvoiceNumberUniqueConflict(p2002("Invoice_invoiceNo_key"))).toBe(true);
    expect(isInvoiceNumberUniqueConflict(p2002("Invoice_applicationNo_key"))).toBe(true);
    expect(isInvoiceNumberUniqueConflict(p2002(["Invoice_invoiceNo_key"]))).toBe(true);
    // driver adapter 序列化描述串里含确切约束名也算
    expect(isInvoiceNumberUniqueConflict(p2002('unique constraint "Invoice_invoiceNo_key"'))).toBe(true);
  });

  it("Prisma 7 driver adapter 形态: 带引号字段名/约束名 originalMessage", () => {
    expect(isInvoiceNumberUniqueConflict(p2002DriverAdapter(['"invoiceNo"'], "Invoice_invoiceNo_key"))).toBe(true);
    expect(isInvoiceNumberUniqueConflict(p2002DriverAdapter(['"applicationNo"'], "Invoice_applicationNo_key"))).toBe(true);
    expect(isInvoiceNumberUniqueConflict(p2002DriverAdapter(['"paymentNo"'], "Payment_paymentNo_key"))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002DriverAdapter(['"prefix"', '"year"'], "Sequence_prefix_year_key"))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002DriverAdapter(['"linkedInvoiceId"'], "Invoice_linkedInvoiceId_key"))).toBe(false);
  });

  it("其他唯一目标 → false (绝不乱判)", () => {
    expect(isInvoiceNumberUniqueConflict(p2002(["paymentNo"]))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002(["prefix", "year"]))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002("Invoice_linkedInvoiceId_key"))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002(["contractNo"]))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(p2002(undefined))).toBe(false);
  });

  it("非 P2002 / 非 Prisma 错误 → false", () => {
    expect(
      isInvoiceNumberUniqueConflict(
        new Prisma.PrismaClientKnownRequestError("not found", { code: "P2025", clientVersion: "7.9.1" })
      )
    ).toBe(false);
    expect(isInvoiceNumberUniqueConflict(new Error("P2002"))).toBe(false);
    expect(isInvoiceNumberUniqueConflict(null)).toBe(false);
  });
});
