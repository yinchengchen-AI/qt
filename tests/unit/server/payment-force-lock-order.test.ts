import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import { createPayment, paymentAction } from "@/server/services/payment";
import type { SessionUser } from "@/lib/types/session";

const finance: SessionUser = {
  id: "lock-order-finance",
  employeeNo: "lock-order-finance",
  name: "锁序测试财务",
  email: "lock-order@example.test",
  roleCode: "FINANCE",
  permissions: [],
};

function mockTransaction(tx: object) {
  return vi.spyOn(prisma, "$transaction").mockImplementation((async (
    callback: (transaction: object) => Promise<unknown>,
  ) => callback(tx)) as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("回款流水号锁顺序", () => {
  it("force 补录先取 advisory lock，再锁 Contract", async () => {
    const events: string[] = [];
    const stopAfterContractLock = new Error("stop after Contract lock");
    mockTransaction({
      $executeRaw: async () => {
        events.push("advisory");
        return 1;
      },
      $queryRaw: async () => {
        events.push("contract");
        throw stopAfterContractLock;
      },
    });

    await expect(createPayment(finance, {
      contractId: "lock-order-contract",
      amount: 100,
      receivedAt: new Date().toISOString(),
      method: "BANK_TRANSFER",
      bankRefNo: "LOCK-ORDER-REF",
    }, { force: true, forceReason: "锁序回归" })).rejects.toBe(stopAfterContractLock);

    expect(events).toEqual(["advisory", "contract"]);
  });

  it("confirm 保持先取 advisory lock，再锁 Contract", async () => {
    const events: string[] = [];
    const stopAfterContractLock = new Error("stop after Contract lock");
    mockTransaction({
      payment: {
        findFirst: async () => ({
          id: "lock-order-payment",
          contractId: "lock-order-contract",
          invoiceId: null,
          bankRefNo: "LOCK-ORDER-CONFIRM",
          status: "PLANNED",
        }),
      },
      $executeRaw: async () => {
        events.push("advisory");
        return 1;
      },
      $queryRaw: async () => {
        events.push("contract");
        throw stopAfterContractLock;
      },
    });

    await expect(paymentAction(finance, "lock-order-payment", {
      action: "confirm",
      bankRefNo: "LOCK-ORDER-CONFIRM",
    })).rejects.toBe(stopAfterContractLock);

    expect(events).toEqual(["advisory", "contract"]);
  });
});
