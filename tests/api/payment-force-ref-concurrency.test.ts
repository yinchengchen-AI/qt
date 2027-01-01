import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { createPayment, paymentAction } from "@/server/services/payment";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T9FX1-${Date.now().toString(36).toUpperCase()}`;
let finance: SessionUser;
let customerId = "";
let contractId = "";

beforeAll(async () => {
  const user = await prisma.user.findFirstOrThrow({
    where: { role: { code: "FINANCE" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  finance = { ...user, email: user.email ?? "", roleCode: "FINANCE", permissions: [] };
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C`, name: `${TAG}-客户`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "05718885500",
      ownerUserId: finance.id, createdById: finance.id, updatedById: finance.id,
    },
  });
  customerId = customer.id;
  const contract = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CT`, customerId, customerName: customer.name, title: `${TAG}-合同`,
      serviceType: "OTHER", signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2027-12-31T00:00:00Z"),
      totalAmount: "10000", taxRate: "0.06", taxAmount: "566.04", amountExcludingTax: "9433.96",
      paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: finance.id, signerId: finance.id,
      attachments: [], createdById: finance.id, updatedById: finance.id,
    },
  });
  contractId = contract.id;
});

afterAll(async () => {
  let paymentIds: string[] = [];
  await runCleanupSteps([
    { name: "collect payments", run: async () => {
      paymentIds = (await prisma.payment.findMany({ where: { contractId }, select: { id: true } })).map((row) => row.id);
    } },
    { name: "messages", run: () => prisma.message.deleteMany({
      where: { OR: paymentIds.map((id) => ({ entityKey: { contains: id } })) },
    }) },
    { name: "operation logs", run: () => prisma.operationLog.deleteMany({
      where: { OR: [
        { entity: "Payment", entityId: { in: paymentIds } },
        { entity: "Contract", entityId: contractId },
        { entity: "Customer", entityId: customerId },
      ] },
    }) },
    { name: "allocations", run: () => prisma.paymentAllocation.deleteMany({ where: { paymentId: { in: paymentIds } } }) },
    { name: "payments", run: () => prisma.payment.deleteMany({ where: { id: { in: paymentIds } } }) },
    { name: "contract", run: () => prisma.contract.deleteMany({ where: { id: contractId } }) },
    { name: "customer", run: () => prisma.customer.deleteMany({ where: { id: customerId } }) },
    { name: "verify TAG zero", run: async () => {
      const [customers, contracts, payments] = await Promise.all([
        prisma.customer.count({ where: { code: { startsWith: TAG } } }),
        prisma.contract.count({ where: { contractNo: { startsWith: TAG } } }),
        prisma.payment.count({ where: { paymentNo: { startsWith: TAG } } }),
      ]);
      if (customers + contracts + payments !== 0) {
        throw new Error(`F1 leftover customers=${customers}, contracts=${contracts}, payments=${payments}`);
      }
    } },
  ], () => prisma.$disconnect());
});

describe("force 补录与 confirm 同流水号并发", () => {
  it("三轮均无死锁，只有一笔入实收且流水号 trim 后一致", async () => {
    for (let round = 1; round <= 3; round += 1) {
      const ref = `${TAG}-REF-${round}`;
      const planned = await prisma.payment.create({
        data: {
          paymentNo: `${TAG}-P-${round}`, customerId, contractId, amount: new Prisma.Decimal("100"),
          receivedAt: new Date(), method: "BANK_TRANSFER", status: "PLANNED",
          recorderUserId: finance.id, createdById: finance.id, updatedById: finance.id,
        },
      });
      const startedAt = Date.now();
      const results = await Promise.allSettled([
        createPayment(finance, {
          contractId, amount: 100, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER",
          bankRefNo: `  ${ref}  `,
        }, { force: true, forceReason: `第 ${round} 轮并发补录` }),
        paymentAction(finance, planned.id, { action: "confirm", bankRefNo: `  ${ref}  ` }),
      ]);
      expect(Date.now() - startedAt).toBeLessThan(15_000);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
        errorCode: ERROR_CODES.PAYMENT_DUPLICATE_REF,
        status: 409,
      });
      const paid = await prisma.payment.findMany({
        where: { contractId, bankRefNo: ref, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
      });
      expect(paid).toHaveLength(1);
      expect(paid[0]!.bankRefNo).toBe(ref);
    }
  }, 60_000);
});
