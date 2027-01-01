import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import type { ContractCreateInput, ContractUpdateInput } from "@/lib/validators/contract";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { createContract, updateContract } from "@/server/services/contract";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T8IP${Date.now().toString(36).toUpperCase()}`;
let admin: SessionUser;
let customerId = "";
let sequence = 0;

function input(plan?: unknown, totalAmount = 100): ContractCreateInput {
  sequence += 1;
  return {
    customerId,
    contractNo: `${TAG}-CT${sequence}`,
    title: `${TAG}-合同${sequence}`,
    serviceType: "OTHER",
    signDate: "2026-01-01T00:00:00.000Z",
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: "2027-01-01T00:00:00.000Z",
    totalAmount,
    taxRate: 0.06,
    paymentMethod: "LUMP_SUM",
    attachments: [],
    ...(plan === undefined ? {} : { installmentPlan: plan }),
  } as ContractCreateInput;
}

async function createLegacyContract(plan: Prisma.InputJsonValue) {
  sequence += 1;
  return prisma.contract.create({
    data: {
      contractNo: `${TAG}-LEGACY${sequence}`,
      customerId,
      customerName: `${TAG}-客户`,
      title: `${TAG}-历史合同${sequence}`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00.000Z"),
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2027-01-01T00:00:00.000Z"),
      totalAmount: "100",
      taxRate: "0.06",
      taxAmount: "5.66",
      amountExcludingTax: "94.34",
      paymentMethod: "LUMP_SUM",
      status: "DRAFT",
      ownerUserId: admin.id,
      signerId: admin.id,
      installmentPlan: plan,
      attachments: [],
      createdById: admin.id,
      updatedById: admin.id,
    },
  });
}

beforeAll(async () => {
  const row = await prisma.user.findFirstOrThrow({
    where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  admin = { ...row, email: row.email ?? "admin@example.test", roleCode: "ADMIN", permissions: [] };
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C`,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "05718881111",
      ownerUserId: admin.id,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });
  customerId = customer.id;
});

afterAll(async () => {
  const contracts = await prisma.contract.findMany({ where: { contractNo: { startsWith: TAG } }, select: { id: true } });
  const ids = contracts.map((contract) => contract.id);
  await runCleanupSteps([
    { name: "operation logs", run: () => prisma.operationLog.deleteMany({ where: { entity: "Contract", entityId: { in: ids.length ? ids : ["__none__"] } } }) },
    { name: "review logs", run: () => prisma.contractReviewLog.deleteMany({ where: { contractId: { in: ids.length ? ids : ["__none__"] } } }) },
    { name: "contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: ids.length ? ids : ["__none__"] } } }) },
    { name: "customer", run: () => customerId ? prisma.customer.deleteMany({ where: { id: customerId } }) : Promise.resolve() },
    { name: "verify TAG zero", run: async () => {
      const rows = await prisma.$queryRaw<Array<{ contracts: number; customers: number }>>`
        SELECT
          (SELECT count(*)::int FROM "Contract" WHERE "contractNo" LIKE ${`${TAG}%`}) AS contracts,
          (SELECT count(*)::int FROM "Customer" WHERE code LIKE ${`${TAG}%`}) AS customers
      `;
      expect(rows).toEqual([{ contracts: 0, customers: 0 }]);
    } },
  ], () => prisma.$disconnect());
});

describe("合同分期计划 service 校验", () => {
  it("创建接受合法计划与 0.01 容差，空数组/不匹配/非正金额 422 且零新增", async () => {
    const valid = await createContract(admin, input([
      { phase: "首期", amount: 60 },
      { phase: "尾款", amount: 40 },
    ]));
    expect(valid?.installmentPlan).toEqual([{ phase: "首期", amount: 60 }, { phase: "尾款", amount: 40 }]);
    const tolerant = await createContract(admin, input([{ phase: "首期", amount: 60 }, { phase: "尾款", amount: 40.01 }]));
    expect(tolerant).not.toBeNull();
    const beforeInvalid = await prisma.contract.count({ where: { contractNo: { startsWith: TAG } } });
    await expect(createContract(admin, input([]))).rejects.toMatchObject({ status: 422, errorCode: "VALIDATION_FAILED" });
    await expect(createContract(admin, input([{ phase: "首期", amount: 99 }]))).rejects.toMatchObject({ status: 422, errorCode: "VALIDATION_FAILED" });
    await expect(createContract(admin, input([{ phase: "非法", amount: -1 }, { phase: "其余", amount: 101 }]))).rejects.toMatchObject({ status: 422, errorCode: "VALIDATION_FAILED" });
    expect(await prisma.contract.count({ where: { contractNo: { startsWith: TAG } } })).toBe(beforeInvalid);
  });

  it("更新显式合法计划可写，空数组和降低总额破坏既有合计均 422 且业务字段不变", async () => {
    const created = await createContract(admin, input([{ phase: "首期", amount: 60 }, { phase: "尾款", amount: 40 }]));
    if (!created) throw new Error("create failed");
    const updated = await updateContract(admin, created.id, {
      installmentPlan: [{ phase: "新首期", amount: 50 }, { phase: "新尾款", amount: 50 }],
    });
    expect(updated.installmentPlan).toEqual([{ phase: "新首期", amount: 50 }, { phase: "新尾款", amount: 50 }]);

    await expect(updateContract(admin, created.id, { installmentPlan: [] })).rejects.toMatchObject({ status: 422, errorCode: "VALIDATION_FAILED" });
    await expect(updateContract(admin, created.id, { totalAmount: 99 })).rejects.toMatchObject({ status: 422, errorCode: "VALIDATION_FAILED" });
    const after = await prisma.contract.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.totalAmount.toFixed(2)).toBe("100.00");
    expect(after.installmentPlan).toEqual([{ phase: "新首期", amount: 50 }, { phase: "新尾款", amount: 50 }]);
  });

  it("直接 service 传 null 可清空；无关更新不阻塞历史空数组或畸形非数组 JSON", async () => {
    const created = await createContract(admin, input([{ phase: "整期", amount: 100 }]));
    if (!created) throw new Error("create failed");
    const cleared = await updateContract(admin, created.id, { installmentPlan: null } as unknown as ContractUpdateInput);
    expect(cleared.installmentPlan).toBeNull();

    const emptyLegacy = await createLegacyContract([]);
    const malformedLegacy = await createLegacyContract({ legacy: "unknown-shape" });
    const emptyUpdated = await updateContract(admin, emptyLegacy.id, { title: `${TAG}-空数组无关更新` });
    const malformedUpdated = await updateContract(admin, malformedLegacy.id, { title: `${TAG}-畸形旧值无关更新` });
    expect(emptyUpdated.title).toBe(`${TAG}-空数组无关更新`);
    expect(malformedUpdated.title).toBe(`${TAG}-畸形旧值无关更新`);
  });
});
