// 2A 回款列表筛选对齐 (listPayments):
//   1) method / customerId / receivedAtFrom / receivedAtTo 落 where (东八区起止日, to 含全天)
//   2) includeSystemPlans 显式 "false" 时隐藏 origin=SYSTEM_INVOICE_PLAN 且 status IN (PLANNED,CANCELLED) 的预建行,
//      但已 CONFIRMED 的系统来源回款是真实收款必须保留
//   3) 不传 includeSystemPlans 时保持旧口径 (payment-browse-permissions 兼容基线)
//   4) 非法日期字符串 → 400 VALIDATION_FAILED
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀, 跑完自清理 (AggregateError 汇总, 不吞错).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { listPayments } from "@/server/services/payment";
import { PAYMENT_ORIGIN } from "@/lib/payment/policy";

let dbReachable = false;
const TAG = `TEST-PAY-FILTER-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "ADMIN" } | null = null;
let testCustomerId: string | null = null;
let otherCustomerId: string | null = null;
let testContractId: string | null = null;
const createdPaymentIds: string[] = [];
const createdCustomerIds: string[] = [];

// 业务行 id 句柄 (beforeAll 里建好后供断言)
const ids: Record<string, string> = {};

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!adminRow) return;
  adminUser = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email, roleCode: "ADMIN" };

  const mkCustomer = async (suffix: string) => {
    const c = await prisma.customer.create({
      data: {
        code: `${TAG}-CUST-${suffix}`,
        name: `${TAG}-客户${suffix}`,
        customerType: "ENTERPRISE",
        province: "浙江省",
        city: "杭州市",
        contactPhone: "13800000000",
        createdById: adminUser!.id,
        updatedById: adminUser!.id,
        ownerUserId: adminUser!.id
      }
    });
    createdCustomerIds.push(c.id);
    return c;
  };
  testCustomerId = (await mkCustomer("A")).id;
  otherCustomerId = (await mkCustomer("B")).id;

  const contract = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-HT`,
      customerId: testCustomerId,
      customerName: `${TAG}-客户A`,
      title: `${TAG}-合同`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      totalAmount: "100000",
      taxRate: "0.06",
      taxAmount: "0",
      amountExcludingTax: "0",
      paymentMethod: "LUMP_SUM",
      status: "ACTIVE",
      ownerUserId: adminUser.id,
      signerId: adminUser.id,
      attachments: [],
      createdById: adminUser.id,
      updatedById: adminUser.id
    }
  });
  testContractId = contract.id;

  // 到账日统一取 UTC 04:00 (= 东八区当天中午 12:00), 避开时区边界歧义
  const mk = async (
    key: string,
    data: { origin: string; status: string; method: string; receivedAt: string; customerId?: string }
  ) => {
    const p = await prisma.payment.create({
      data: {
        paymentNo: `${TAG}-${key}`,
        origin: data.origin,
        customerId: data.customerId ?? testCustomerId!,
        contractId: contract.id,
        amount: "100",
        receivedAt: new Date(`${data.receivedAt}T04:00:00Z`),
        method: data.method,
        status: data.status,
        bankRefNo: `${TAG}-REF-${key}`,
        recorderUserId: adminUser!.id,
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdPaymentIds.push(p.id);
    ids[key] = p.id;
  };

  await mk("MANUAL-PLANNED", { origin: PAYMENT_ORIGIN.MANUAL, status: "PLANNED", method: "BANK_TRANSFER", receivedAt: "2026-03-10" });
  await mk("SYS-PLANNED", { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN, status: "PLANNED", method: "BANK_TRANSFER", receivedAt: "2026-03-10" });
  await mk("SYS-CANCELLED", { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN, status: "CANCELLED", method: "BANK_TRANSFER", receivedAt: "2026-03-10" });
  await mk("SYS-CONFIRMED", { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN, status: "CONFIRMED", method: "BANK_TRANSFER", receivedAt: "2026-03-12" });
  await mk("MANUAL-CASH", { origin: PAYMENT_ORIGIN.MANUAL, status: "CONFIRMED", method: "CASH", receivedAt: "2026-03-20" });
});

afterAll(async () => {
  if (!dbReachable) return;
  const errors: unknown[] = [];
  const step = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      errors.push(e);
    }
  };
  await step(() =>
    createdPaymentIds.length > 0
      ? prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } })
      : Promise.resolve()
  );
  await step(() =>
    testContractId ? prisma.contract.deleteMany({ where: { id: testContractId } }) : Promise.resolve()
  );
  await step(() =>
    createdCustomerIds.length > 0
      ? prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } })
      : Promise.resolve()
  );
  await prisma.$disconnect();
  if (errors.length > 0) {
    throw new AggregateError(errors, `payment-list-filters 清理失败 ${errors.length} 步`);
  }
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser || !testContractId) return;
  await fn();
};

const admin = (): SessionUser => {
  if (!adminUser) throw new Error("admin not bootstrapped");
  return { id: adminUser.id, employeeNo: adminUser.employeeNo, name: adminUser.name, email: adminUser.email, roleCode: "ADMIN", permissions: [] };
};

const listIds = async (params: Record<string, unknown>) => {
  const { list } = await listPayments(admin(), {
    page: 1,
    pageSize: 100,
    contractId: testContractId!,
    ...params
  } as Parameters<typeof listPayments>[1]);
  return list.map((r) => r.id);
};

describe("includeSystemPlans 系统预建计划开关", () => {
  it("不传 flag 时保持旧口径: 5 笔全部可见 (含系统预建 PLANNED/CANCELLED)", guard(async () => {
    const got = await listIds({});
    for (const key of ["MANUAL-PLANNED", "SYS-PLANNED", "SYS-CANCELLED", "SYS-CONFIRMED", "MANUAL-CASH"]) {
      expect(got).toContain(ids[key]);
    }
  }));

  it("includeSystemPlans='true' 显式打开: 同样全部可见", guard(async () => {
    const got = await listIds({ includeSystemPlans: "true" });
    for (const key of ["MANUAL-PLANNED", "SYS-PLANNED", "SYS-CANCELLED", "SYS-CONFIRMED", "MANUAL-CASH"]) {
      expect(got).toContain(ids[key]);
    }
  }));

  it("includeSystemPlans='false': 隐藏系统预建 PLANNED/CANCELLED, 保留 CONFIRMED 系统回款与手工行", guard(async () => {
    const got = await listIds({ includeSystemPlans: "false" });
    expect(got).not.toContain(ids["SYS-PLANNED"]);
    expect(got).not.toContain(ids["SYS-CANCELLED"]);
    // 已 CONFIRMED 的系统来源回款是真实收款, 必须保留
    expect(got).toContain(ids["SYS-CONFIRMED"]);
    expect(got).toContain(ids["MANUAL-PLANNED"]);
    expect(got).toContain(ids["MANUAL-CASH"]);
  }));

  it("includeSystemPlans=false (boolean 兼容) 与字符串同口径", guard(async () => {
    const got = await listIds({ includeSystemPlans: false });
    expect(got).not.toContain(ids["SYS-PLANNED"]);
    expect(got).toContain(ids["SYS-CONFIRMED"]);
  }));
});

describe("method / customerId / 到账日范围", () => {
  it("method=CASH 只命中现金行", guard(async () => {
    const got = await listIds({ method: "CASH" });
    expect(got).toContain(ids["MANUAL-CASH"]);
    expect(got).not.toContain(ids["MANUAL-PLANNED"]);
    expect(got).not.toContain(ids["SYS-CONFIRMED"]);
  }));

  it("customerId=其他客户 → 本合同行全部不命中", guard(async () => {
    const { list, total } = await listPayments(admin(), {
      page: 1,
      pageSize: 100,
      customerId: otherCustomerId!
    } as Parameters<typeof listPayments>[1]);
    expect(total).toBe(0);
    expect(list).toHaveLength(0);
  }));

  it("customerId=本客户 → 命中本合同 5 笔", guard(async () => {
    const got = await listIds({ customerId: testCustomerId! });
    for (const key of ["MANUAL-PLANNED", "SYS-PLANNED", "SYS-CANCELLED", "SYS-CONFIRMED", "MANUAL-CASH"]) {
      expect(got).toContain(ids[key]);
    }
  }));

  it("receivedAtFrom/To=2026-03-10 当天 (东八区含全天) 只命中 3-10 的 3 笔", guard(async () => {
    const got = await listIds({ receivedAtFrom: "2026-03-10", receivedAtTo: "2026-03-10" });
    expect(got).toContain(ids["MANUAL-PLANNED"]);
    expect(got).toContain(ids["SYS-PLANNED"]);
    expect(got).toContain(ids["SYS-CANCELLED"]);
    expect(got).not.toContain(ids["SYS-CONFIRMED"]);
    expect(got).not.toContain(ids["MANUAL-CASH"]);
  }));

  it("只传 receivedAtFrom=2026-03-15 → 只剩 3-20 的现金行", guard(async () => {
    const got = await listIds({ receivedAtFrom: "2026-03-15" });
    expect(got).toContain(ids["MANUAL-CASH"]);
    expect(got).not.toContain(ids["SYS-CONFIRMED"]);
  }));

  it("只传 receivedAtTo=2026-03-10 → 命中 3-10 三笔, 不含之后", guard(async () => {
    const got = await listIds({ receivedAtTo: "2026-03-10" });
    expect(got).toContain(ids["MANUAL-PLANNED"]);
    expect(got).not.toContain(ids["SYS-CONFIRMED"]);
    expect(got).not.toContain(ids["MANUAL-CASH"]);
  }));

  it("非法日期字符串 → 400 VALIDATION_FAILED", guard(async () => {
    await expect(listIds({ receivedAtFrom: "not-a-date" })).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED
    });
  }));

  it("外形合法但不存在的日历日 2026-02-30 → 400 (不得被 Date 静默进位)", guard(async () => {
    await expect(listIds({ receivedAtFrom: "2026-02-30" })).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      status: 400
    });
    await expect(listIds({ receivedAtTo: "2026-02-30" })).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      status: 400
    });
  }));
});
