// 2A 合同列表筛选对齐 (listContracts):
//   - serviceType 精确匹配落 where
//   - ownerUserId 精确匹配落 where (列表"负责人"筛选; mine=true 的路由注入逻辑不受影响)
//   - 两个条件叠加时与现有 deletedAt/isLegacyZeroAmount/关键词 OR 不互相覆盖
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀, 跑完自清理 (AggregateError 汇总, 不吞错).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { listContracts } from "@/server/services/contract";

let dbReachable = false;
const TAG = `TEST-HT-FILTER-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "ADMIN" } | null = null;
let salesUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "SALES" } | null = null;
let testCustomerId: string | null = null;
const createdContractIds: string[] = [];
const ids: Record<string, string> = {};

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const load = async (code: "ADMIN" | "SALES", employeeNo: string) =>
    prisma.user.findFirst({
      where: { role: { code }, employeeNo, deletedAt: null },
      select: { id: true, employeeNo: true, name: true, email: true }
    });
  const [adminRow, salesRow] = await Promise.all([load("ADMIN", "admin"), load("SALES", "sales")]);
  if (!adminRow || !salesRow) return;
  adminUser = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email, roleCode: "ADMIN" };
  salesUser = { id: salesRow.id, employeeNo: salesRow.employeeNo, name: salesRow.name, email: salesRow.email, roleCode: "SALES" };

  const cust = await prisma.customer.create({
    data: {
      code: `${TAG}-CUST`,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      createdById: adminUser.id,
      updatedById: adminUser.id,
      ownerUserId: adminUser.id
    }
  });
  testCustomerId = cust.id;

  const mk = async (key: string, serviceType: string, ownerUserId: string) => {
    const c = await prisma.contract.create({
      data: {
        contractNo: `${TAG}-${key}`,
        customerId: cust.id,
        customerName: `${TAG}-客户`,
        title: `${TAG}-合同-${key}`,
        serviceType,
        signDate: new Date("2026-01-01T00:00:00Z"),
        startDate: new Date("2026-01-01T00:00:00Z"),
        endDate: new Date("2026-12-31T00:00:00Z"),
        totalAmount: "10000",
        taxRate: "0.06",
        taxAmount: "0",
        amountExcludingTax: "0",
        paymentMethod: "LUMP_SUM",
        status: "ACTIVE",
        ownerUserId,
        signerId: adminUser!.id,
        attachments: [],
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdContractIds.push(c.id);
    ids[key] = c.id;
  };

  await mk("EVAL-ADMIN", "SECURITY_EVAL", adminUser.id);
  await mk("EVAL-SALES", "SECURITY_EVAL", salesUser.id);
  await mk("OTHER-ADMIN", "OTHER", adminUser.id);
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
    createdContractIds.length > 0
      ? prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } })
      : Promise.resolve()
  );
  await step(() =>
    testCustomerId ? prisma.customer.deleteMany({ where: { id: testCustomerId } }) : Promise.resolve()
  );
  await prisma.$disconnect();
  if (errors.length > 0) {
    throw new AggregateError(errors, `contract-list-filters 清理失败 ${errors.length} 步`);
  }
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser || !salesUser || !testCustomerId) return;
  await fn();
};

const admin = (): SessionUser => {
  if (!adminUser) throw new Error("admin not bootstrapped");
  return { id: adminUser.id, employeeNo: adminUser.employeeNo, name: adminUser.name, email: adminUser.email, roleCode: "ADMIN", permissions: [] };
};

const listIds = async (params: Record<string, unknown>) => {
  const { list } = await listContracts(admin(), {
    page: 1,
    pageSize: 100,
    customerId: testCustomerId!,
    ...params
  } as Parameters<typeof listContracts>[1]);
  return list.map((r) => r.id);
};

describe("serviceType 筛选", () => {
  it("serviceType=SECURITY_EVAL 命中 2 张评估合同, 不含 OTHER", guard(async () => {
    const got = await listIds({ serviceType: "SECURITY_EVAL" });
    expect(got).toContain(ids["EVAL-ADMIN"]);
    expect(got).toContain(ids["EVAL-SALES"]);
    expect(got).not.toContain(ids["OTHER-ADMIN"]);
  }));

  it("serviceType=OTHER 只命中 OTHER 合同", guard(async () => {
    const got = await listIds({ serviceType: "OTHER" });
    expect(got).toContain(ids["OTHER-ADMIN"]);
    expect(got).not.toContain(ids["EVAL-ADMIN"]);
  }));
});

describe("ownerUserId 筛选", () => {
  it("ownerUserId=sales 只命中销售名下合同", guard(async () => {
    const got = await listIds({ ownerUserId: salesUser!.id });
    expect(got).toContain(ids["EVAL-SALES"]);
    expect(got).not.toContain(ids["EVAL-ADMIN"]);
    expect(got).not.toContain(ids["OTHER-ADMIN"]);
  }));

  it("serviceType + ownerUserId 叠加取交集", guard(async () => {
    const got = await listIds({ serviceType: "SECURITY_EVAL", ownerUserId: adminUser!.id });
    expect(got).toContain(ids["EVAL-ADMIN"]);
    expect(got).not.toContain(ids["EVAL-SALES"]);
    expect(got).not.toContain(ids["OTHER-ADMIN"]);
  }));

  it("ownerUserId + 关键词同传: 关键词 OR 分支不被覆盖", guard(async () => {
    const got = await listIds({ ownerUserId: salesUser!.id, keyword: `${TAG}-客户` });
    expect(got).toContain(ids["EVAL-SALES"]);
    expect(got).not.toContain(ids["EVAL-ADMIN"]);
  }));
});
