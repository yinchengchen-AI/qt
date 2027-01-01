import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createCustomer, updateCustomer } from "@/server/services/customer";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T9FX11-${Date.now().toString(36).toUpperCase()}`;
let admin: SessionUser;
let customerId = "";

beforeAll(async () => {
  const user = await prisma.user.findFirstOrThrow({
    where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  admin = { ...user, email: user.email ?? "", roleCode: "ADMIN", permissions: [] };
});

afterAll(async () => {
  await runCleanupSteps([
    { name: "customer logs", run: () => prisma.operationLog.deleteMany({ where: { entity: "Customer", entityId: customerId } }) },
    { name: "customer", run: () => prisma.customer.deleteMany({ where: { id: customerId } }) },
    { name: "verify TAG zero", run: async () => {
      const left = await prisma.customer.count({ where: { name: { startsWith: TAG } } });
      if (left !== 0) throw new Error(`F11 leftover customers=${left}`);
    } },
  ], () => prisma.$disconnect());
});

describe("客户开票资料纯空白归一", () => {
  it("create/update 六字段空白均为 null，非空白字符串原样保留", async () => {
    const created = await createCustomer(admin, {
      name: `${TAG}-客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市",
      contactPhone: "05718885500", invoiceTitle: "  非空白抬头  ", invoiceTaxNo: "   ",
      invoiceBankName: "   ", invoiceBankAccount: "   ", invoiceAddress: "   ", invoicePhone: "   ",
    });
    customerId = created.id;
    expect(created.invoiceTitle).toBe("  非空白抬头  ");
    for (const key of ["invoiceTaxNo", "invoiceBankName", "invoiceBankAccount", "invoiceAddress", "invoicePhone"] as const) {
      expect(created[key], key).toBeNull();
    }

    const cleared = await updateCustomer(admin, customerId, {
      invoiceTitle: "   ", invoiceTaxNo: "   ", invoiceBankName: "   ",
      invoiceBankAccount: "   ", invoiceAddress: "   ", invoicePhone: "   ",
    });
    for (const key of ["invoiceTitle", "invoiceTaxNo", "invoiceBankName", "invoiceBankAccount", "invoiceAddress", "invoicePhone"] as const) {
      expect(cleared[key], key).toBeNull();
    }

    const preserved = await updateCustomer(admin, customerId, { invoiceTitle: "  新抬头  " });
    expect(preserved.invoiceTitle).toBe("  新抬头  ");
  });
});
