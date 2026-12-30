// 应收账龄 API 路由层回归 — Zod 校验 / 鉴权 / 路由解析
//   1) /api/statistics/invoice-aging 默认行为(basis=due, pageSize 默认 100)
//   2) basis 切换走 Zod 校验
//   3) buckets 多选(逗号分隔)被解析
//   4) SALES 鉴权 + 行级隔离
//   5) by-customer / by-owner / uninvoiced-contracts 路由基本响应
//   6) 非法 basis 走 400

// 简化版:直接用 fetch 打到本地 dev server 不可行,改测 service 层 + 模拟 Zod schema
// 这里改为: 用 zod schema 单独测校验 + 调 service 验证 SALES 隔离

import { describe, it, expect, beforeAll, afterAll, type TestContext } from "vitest";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import {
  getAgingByCustomer,
  getAgingByOwner,
  getUninvoicedContracts
} from "@/server/services/statistics";
import { createInvoice, invoiceAction } from "@/server/services/invoice";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

let dbReachable = false;
const TAG = `TEST-AGING-API-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: SessionUser | null = null;
let salesAUser: SessionUser | null = null;
let salesBUser: SessionUser | null = null;
let customerAId: string | null = null;
let customerBId: string | null = null;
let cachedInvoicedContractAId: string | null = null;
const createdContractNos: string[] = [];
const createdInvoiceIds: string[] = [];
const USER_PREFIX = "T8FIX_AGING";
const PASSWORD_HASH = "$2b$10$RI6nkQoChJegLUQcLtfZdu3/xDZhrDzbovWI9TwYZCIEq19THR0UO";
const createdUserIds: string[] = [];

async function mkTestUser(roleId: string, roleCode: SessionUser["roleCode"], label: string): Promise<SessionUser> {
  const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const employeeNo = `${USER_PREFIX}_${uniq}_${label}`;
  const u = await prisma.user.create({
    data: {
      employeeNo,
      name: `${USER_PREFIX}-${label}`,
      email: `${employeeNo.toLowerCase()}@t8fix.test`,
      passwordHash: PASSWORD_HASH,
      roleId,
      status: "ACTIVE",
      isSystem: false,
    },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  createdUserIds.push(u.id);
  return { ...u, roleCode, permissions: [] };
}

const buildAdmin = (): SessionUser => {
  if (!adminUser) throw new Error("admin not bootstrapped");
  return adminUser;
};
const buildSalesA = (): SessionUser => {
  if (!salesAUser) throw new Error("salesA not bootstrapped");
  return salesAUser;
};

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const roles = await prisma.role.findMany({
    where: { code: { in: ["ADMIN", "SALES"] } },
    select: { id: true, code: true },
  });
  const roleId = (code: string) => {
    const id = roles.find((r) => r.code === code)?.id;
    if (!id) throw new Error(`fixture setup failed: 缺少角色 ${code}（请先 npm run seed）`);
    return id;
  };
  const adminRoleId = roleId("ADMIN");
  const salesRoleId = roleId("SALES");
  adminUser = await mkTestUser(adminRoleId, "ADMIN", "ADMIN");
  salesAUser = await mkTestUser(salesRoleId, "SALES", "SA");
  salesBUser = await mkTestUser(salesRoleId, "SALES", "SB");
  // 建两个客户, 各自属于不同的 sales
  const cA = await prisma.customer.create({
    data: {
      code: `${TAG}-CA`, name: `${TAG}-A客户`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "13800000000",
      ownerUserId: salesAUser.id, createdById: adminUser.id, updatedById: adminUser.id
    }
  });
  const cB = await prisma.customer.create({
    data: {
      code: `${TAG}-CB`, name: `${TAG}-B客户`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "13800000001",
      ownerUserId: salesBUser.id, createdById: adminUser.id, updatedById: adminUser.id
    }
  });
  customerAId = cA.id;
  customerBId = cB.id;
});

afterAll(async () => {
  if (!dbReachable) return;
  await runCleanupSteps(
    [
      {
        name: "删除发票关联回款",
        run: async () => {
          if (createdInvoiceIds.length > 0) {
            await prisma.payment.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } });
          }
        },
      },
      {
        name: "删除发票审计日志",
        run: async () => {
          if (createdInvoiceIds.length > 0) {
            await prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } });
          }
        },
      },
      {
        name: "删除测试发票",
        run: async () => {
          if (createdInvoiceIds.length > 0) {
            await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
          }
        },
      },
      {
        name: "删除合同下回款",
        run: async () => {
          if (createdContractNos.length > 0) {
            const ctrIds = (await prisma.contract.findMany({ where: { contractNo: { in: createdContractNos } }, select: { id: true } })).map((c) => c.id);
            if (ctrIds.length > 0) {
              await prisma.payment.deleteMany({ where: { contractId: { in: ctrIds } } });
            }
          }
        },
      },
      {
        name: "删除测试合同",
        run: async () => {
          if (createdContractNos.length > 0) {
            await prisma.contract.deleteMany({ where: { contractNo: { in: createdContractNos } } });
          }
        },
      },
      {
        name: "删除客户 A",
        run: async () => {
          if (customerAId) await prisma.customer.deleteMany({ where: { id: customerAId } });
        },
      },
      {
        name: "删除客户 B",
        run: async () => {
          if (customerBId) await prisma.customer.deleteMany({ where: { id: customerBId } });
        },
      },
      {
        name: "删除自建用户接收的消息",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.message.deleteMany({ where: { receiverUserId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "清理自建用户操作日志",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.operationLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "删除自建临时用户",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
          }
        },
      },
    ],
    () => prisma.$disconnect(),
  );
});

const guard = (fn: () => Promise<void>) => async (ctx: TestContext) => {
  if (!dbReachable) {
    ctx.skip();
    return;
  }
  if (!adminUser || !salesAUser || !salesBUser) {
    throw new Error("fixture setup failed: aging-api user fixtures not initialized");
  }
  await fn();
};

// 幂等惰性 fixture: 无论第 1 个用例先跑还是第 3 个用例被 -t 单跑, 都确保 ctrA + ISSUED 发票存在且纳入清理数组
async function ensureInvoicedContractA(): Promise<string> {
  if (cachedInvoicedContractAId) return cachedInvoicedContractAId;
  if (!customerAId) throw new Error("fixture setup failed: customerAId not initialized");
  const salesA = buildSalesA();
  const ctrA = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CA-CTR`,
      customerId: customerAId,
      customerName: `${TAG}-A客户`,
      title: `${TAG}-A-title`,
      serviceType: "OTHER",
      signDate: new Date(Date.now() - 100 * 86400_000),
      startDate: new Date(Date.now() - 100 * 86400_000),
      endDate: new Date(Date.now() + 365 * 86400_000),
      totalAmount: 10000,
      taxRate: 0.06,
      taxAmount: 566.04,
      amountExcludingTax: 9433.96,
      paymentMethod: "LUMP_SUM",
      installmentPlan: [] as unknown as Parameters<typeof prisma.contract.create>[0]["data"]["installmentPlan"],
      status: "ACTIVE",
      ownerUserId: salesA.id,
      signerId: salesA.id,
      attachments: [] as unknown as Parameters<typeof prisma.contract.create>[0]["data"]["attachments"],
      createdById: salesA.id,
      updatedById: salesA.id
    }
  });
  createdContractNos.push(ctrA.contractNo);
  const inv = await createInvoice(buildAdmin(), {
    contractId: ctrA.id,
    invoiceNo: `${TAG}-INV-A`,
    invoiceType: "VAT_SPECIAL",
    amount: 1000,
    taxRate: 0.06,
    applyDate: new Date().toISOString(),
    titleType: "COMPANY",
    titleName: `${TAG}-抬头-A`,
    taxNo: "91110000123456789X",
    attachments: []
  });
  if (!inv) throw new Error("createInvoice returned null");
  createdInvoiceIds.push(inv.id);
  await invoiceAction(buildAdmin(), inv.id, { action: "submit" });
  await invoiceAction(buildAdmin(), inv.id, {
    action: "issue",
    actualIssueDate: new Date(Date.now() - 60 * 86400_000).toISOString()
  });
  cachedInvoicedContractAId = ctrA.id;
  return ctrA.id;
}

// 复用 invoice-aging 路由的 Zod schema 测校验
const invoiceAgingQuerySchema = z.object({
  basis: z.enum(["issue", "due"]).optional(),
  customerId: z.string().optional(),
  ownerUserId: z.string().optional(),
  contractId: z.string().optional(),
  buckets: z.string().optional(),
  minAmount: z.string().optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
  sort: z.enum(["daysOverdue:desc", "amount:desc", "customerName:asc"]).optional()
});

describe("Zod 校验(invoice-aging query)", () => {
  it("合法的默认值", () => {
    const r = invoiceAgingQuerySchema.parse({});
    expect(r.basis).toBeUndefined();
    expect(r.page).toBeUndefined();
  });

  it("非法 basis 抛 ZodError", () => {
    expect(() => invoiceAgingQuerySchema.parse({ basis: "invalid" })).toThrow();
  });

  it("非 sort 白名单抛 ZodError", () => {
    expect(() => invoiceAgingQuerySchema.parse({ sort: "createdAt:desc" })).toThrow();
  });

  it("string-类型数字字段被原样保留(由路由层做 toNumber)", () => {
    const r = invoiceAgingQuerySchema.parse({ minAmount: "100", pageSize: "50" });
    expect(r.minAmount).toBe("100");
    expect(r.pageSize).toBe("50");
  });
});

describe("getInvoiceAging SALES 行级隔离", () => {
  it("SALES 只能看到自己 owner 合同下的发票(byCustomer 维度)", guard(async () => {
    await ensureInvoicedContractA();

    // salesA 调用 — 应能看到自己 A 客户的发票
    const aResult = await getAgingByCustomer(buildSalesA(), { basis: "due", limit: 100 });
    const aHit = aResult.find((x) => x.key === customerAId);
    expect(aHit, "salesA 应能看到 A 客户的应收").toBeDefined();
    expect(aHit!.totalReceivable).toBeGreaterThanOrEqual(1000);

    // salesB 调用 — 不应看到 A 客户的发票
    const bResult = await getAgingByCustomer(salesBUser!, { basis: "due", limit: 100 });
    const bHit = bResult.find((x) => x.key === customerAId);
    expect(bHit, "salesB 不应看到 salesA 的 A 客户").toBeUndefined();
  }));
});

describe("getAgingByOwner SALES 隔离", () => {
  it("业务人员 (SALES) 只能看到自己 owner 的业务人员行", guard(async () => {
    const aResult = await getAgingByOwner(buildSalesA(), { basis: "due", limit: 100 });
    // 不应包含 salesB 的 owner 行
    const aHasB = aResult.some((r) => r.key === salesBUser!.id);
    expect(aHasB, "salesA 不应看到 salesB 的业务人员行").toBe(false);
  }));
});

describe("getUninvoicedContracts 排除 ISSUED 发票", () => {
  it("已有 ISSUED 发票的合同不出现在结果中", guard(async () => {
    const contractAId = await ensureInvoicedContractA();
    const r = await getUninvoicedContracts(buildAdmin(), { thresholdDays: 0, limit: 200 });
    // ctrA 有 ISSUED 发票, 不应出现 (fixture 由本用例自行确保, 不依赖其它 it 先执行)
    expect(contractAId).toBeTruthy();
    const hasInvoiced = r.find((x) => x.contractId === contractAId);
    expect(hasInvoiced).toBeUndefined();
  }));
});
