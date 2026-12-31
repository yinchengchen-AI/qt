// 2A 发票列表筛选对齐 (listInvoices):
//   - invoiceType 精确匹配落 where
//   - actualIssueDateFrom / actualIssueDateTo 东八区起止日 (to 含全天) 落 actualIssueDate 范围
//   - 非法日期字符串 → 400 VALIDATION_FAILED
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀, 跑完自清理 (AggregateError 汇总, 不吞错).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { listInvoices } from "@/server/services/invoice";

let dbReachable = false;
const TAG = `TEST-INV-FILTER-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "ADMIN" } | null = null;
let testCustomerId: string | null = null;
let testContractId: string | null = null;
const createdInvoiceIds: string[] = [];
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
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!adminRow) return;
  adminUser = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email, roleCode: "ADMIN" };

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

  const contract = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-HT`,
      customerId: cust.id,
      customerName: `${TAG}-客户`,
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
  createdContractIds.push(contract.id);

  // 第二份合同: 合同号含独特子串 ZZONLY, 用于"关键词按合同号命中"测试
  // (该子串不出现在任何发票号/申请单号/客户名里)
  const contract2 = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-ZZONLY-HT2`,
      customerId: cust.id,
      customerName: `${TAG}-客户`,
      title: `${TAG}-合同2`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      totalAmount: "50000",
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
  createdContractIds.push(contract2.id);

  // actualIssueDate 统一取 UTC 04:00 (= 东八区当天中午 12:00), 避开时区边界歧义
  const mk = async (key: string, invoiceType: string, actualIssueDate: string | null, contractId?: string) => {
    const inv = await prisma.invoice.create({
      data: {
        applicationNo: `${TAG}-APP-${key}`,
        contractId: contractId ?? contract.id,
        customerId: cust.id,
        customerName: `${TAG}-客户`,
        invoiceType,
        amount: "100",
        taxRate: "0.06",
        taxAmount: "6",
        amountExcludingTax: "94",
        applyDate: new Date("2026-01-15T04:00:00Z"),
        actualIssueDate: actualIssueDate ? new Date(`${actualIssueDate}T04:00:00Z`) : null,
        titleType: "COMPANY",
        titleName: `${TAG}-抬头`,
        status: actualIssueDate ? "ISSUED" : "DRAFT",
        applicantUserId: adminUser!.id,
        createdById: adminUser!.id,
        updatedById: adminUser!.id
      }
    });
    createdInvoiceIds.push(inv.id);
    ids[key] = inv.id;
  };

  await mk("DRAFT-GENERAL", "VAT_GENERAL", null);
  await mk("ELEC-FEB", "VAT_ELECTRONIC", "2026-02-15");
  await mk("SPECIAL-MAR", "VAT_SPECIAL", "2026-03-01");
  await mk("SECOND-HT", "VAT_GENERAL", null, contract2.id);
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
    createdInvoiceIds.length > 0
      ? prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } })
      : Promise.resolve()
  );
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
    throw new AggregateError(errors, `invoice-list-filters 清理失败 ${errors.length} 步`);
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
  const { list } = await listInvoices(admin(), {
    page: 1,
    pageSize: 100,
    contractId: testContractId!,
    ...params
  } as Parameters<typeof listInvoices>[1]);
  return list.map((r) => r.id);
};

describe("invoiceType 筛选", () => {
  it("invoiceType=VAT_ELECTRONIC 只命中电子专票", guard(async () => {
    const got = await listIds({ invoiceType: "VAT_ELECTRONIC" });
    expect(got).toContain(ids["ELEC-FEB"]);
    expect(got).not.toContain(ids["DRAFT-GENERAL"]);
    expect(got).not.toContain(ids["SPECIAL-MAR"]);
  }));
});

describe("actualIssueDate 范围筛选", () => {
  it("From/To=2026-02-01 ~ 2026-02-28 只命中 2 月已开票", guard(async () => {
    const got = await listIds({ actualIssueDateFrom: "2026-02-01", actualIssueDateTo: "2026-02-28" });
    expect(got).toContain(ids["ELEC-FEB"]);
    expect(got).not.toContain(ids["SPECIAL-MAR"]);
    expect(got).not.toContain(ids["DRAFT-GENERAL"]);
  }));

  it("只传 From=2026-03-01 → 命中 3 月票, 不含 2 月票与未开票草稿", guard(async () => {
    const got = await listIds({ actualIssueDateFrom: "2026-03-01" });
    expect(got).toContain(ids["SPECIAL-MAR"]);
    expect(got).not.toContain(ids["ELEC-FEB"]);
    expect(got).not.toContain(ids["DRAFT-GENERAL"]);
  }));

  it("只传 To=2026-02-28 → 命中 2 月票, 不含 3 月票 (actualIssueDate 为空的草稿不进范围)", guard(async () => {
    const got = await listIds({ actualIssueDateTo: "2026-02-28" });
    expect(got).toContain(ids["ELEC-FEB"]);
    expect(got).not.toContain(ids["SPECIAL-MAR"]);
  }));

  it("To 含结束日全天 (东八区): From/To 同为 2026-03-01 命中当天票", guard(async () => {
    const got = await listIds({ actualIssueDateFrom: "2026-03-01", actualIssueDateTo: "2026-03-01" });
    expect(got).toContain(ids["SPECIAL-MAR"]);
    expect(got).not.toContain(ids["ELEC-FEB"]);
  }));

  it("非法日期字符串 → 400 VALIDATION_FAILED", guard(async () => {
    await expect(listIds({ actualIssueDateFrom: "not-a-date" })).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED
    });
  }));

  it("外形合法但不存在的日历日 2026-02-30 → 400 (不得被 Date 静默进位)", guard(async () => {
    await expect(listIds({ actualIssueDateTo: "2026-02-30" })).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      status: 400
    });
  }));
});

describe("关键词按合同号命中", () => {
  it("用第二份合同号的独特子串搜索 → 只命中该合同下的发票", guard(async () => {
    const { list } = await listInvoices(admin(), {
      page: 1,
      pageSize: 100,
      customerId: testCustomerId!,
      keyword: "ZZONLY"
    } as Parameters<typeof listInvoices>[1]);
    const got = list.map((r) => r.id);
    expect(got).toContain(ids["SECOND-HT"]);
    expect(got).not.toContain(ids["DRAFT-GENERAL"]);
    expect(got).not.toContain(ids["ELEC-FEB"]);
    expect(got).not.toContain(ids["SPECIAL-MAR"]);
  }));

  it("用第一份合同号的子串搜索 → 命中其 3 张发票, 不误中第二份合同的发票", guard(async () => {
    const firstNo = `${TAG}-HT`;
    const { list } = await listInvoices(admin(), {
      page: 1,
      pageSize: 100,
      customerId: testCustomerId!,
      keyword: firstNo
    } as Parameters<typeof listInvoices>[1]);
    const got = list.map((r) => r.id);
    expect(got).toContain(ids["DRAFT-GENERAL"]);
    expect(got).toContain(ids["ELEC-FEB"]);
    expect(got).toContain(ids["SPECIAL-MAR"]);
    // 第二份合同号是 `${TAG}-ZZONLY-HT2`, 不含 `${TAG}-HT` 连续子串, 不应误中
    expect(got).not.toContain(ids["SECOND-HT"]);
  }));
});
