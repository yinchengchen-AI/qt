import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import type { SessionUser } from "@/lib/types/session";
import { ERROR_CODES } from "@/lib/types/errors";
import { ApiError } from "@/server/http/api";
import { ROLE_PERMISSIONS, _resetRuntimePermissionsForTests, setRuntimePermissions } from "@/lib/shared/permissions";
import { resolveDashboardPeriod } from "@/server/services/dashboard/range";

const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...mod,
    requireSession: async (): Promise<SessionUser> => {
      if (!sessionHolder.actor) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
      return sessionHolder.actor;
    }
  };
});

import { prisma } from "@/server/db/prisma";
import { getDashboardSummary } from "@/server/services/dashboard";
import { GET as getSummaryRoute } from "@/app/api/dashboard/summary/route";

const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const TAG = `TEST-DASH-RNG-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const FIXED_NOW = new Date("2026-12-15T08:00:00.000Z");
const monthRes = resolveDashboardPeriod({ range: "month" }, FIXED_NOW);
const mMid = new Date((monthRes.from.getTime() + monthRes.to.getTime()) / 2);
const prevMid = new Date(
  (new Date(monthRes.period.previousFrom).getTime() + new Date(monthRes.period.previousTo).getTime()) / 2
);

let ownerA: SessionUser;
let ownerB: SessionUser;
const userIds: string[] = [];
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];

function toActor(u: { id: string; employeeNo: string; name: string; email: string | null }, roleCode: SessionUser["roleCode"]): SessionUser {
  return { id: u.id, employeeNo: u.employeeNo, name: u.name, email: u.email ?? "", roleCode, permissions: [] };
}

async function makeUser(tag: string): Promise<SessionUser> {
  const u = await prisma.user.create({
    data: {
      employeeNo: `${TAG}-${tag}`,
      name: `${TAG}-${tag}姓名`,
      email: `${TAG}-${tag}@example.com`,
      passwordHash: "not-valid",
      isSystem: true,
      role: { connect: { code: "SALES" } }
    },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  userIds.push(u.id);
  return toActor(u, "SALES");
}

async function makeCustomer(code: string, ownerId: string, createdAt: Date) {
  const c = await prisma.customer.create({
    data: {
      code: `${TAG}-${code}`,
      name: `${TAG}-${code}客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      ownerUserId: ownerId,
      createdById: ownerId,
      updatedById: ownerId,
      createdAt
    }
  });
  customerIds.push(c.id);
  return c;
}

async function makeContract(opts: {
  suffix: string;
  customerId: string;
  customerName: string;
  ownerId: string;
  amount: number;
  signDate: Date;
  startDate?: Date;
  endDate?: Date;
  status?: string;
  isLegacy?: boolean;
}) {
  const amount = new Prisma.Decimal(opts.amount);
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-CTR-${opts.suffix}`,
      customerId: opts.customerId,
      customerName: opts.customerName,
      title: `${TAG}-合同${opts.suffix}`,
      serviceType: "OTHER",
      signDate: opts.signDate,
      startDate: opts.startDate ?? opts.signDate,
      endDate: opts.endDate ?? new Date(opts.signDate.getTime() + 365 * 86_400_000),
      totalAmount: amount,
      taxRate: new Prisma.Decimal("0.06"),
      taxAmount: amount.mul("0.06").div("1.06").toDecimalPlaces(2),
      amountExcludingTax: amount.div("1.06").toDecimalPlaces(2),
      paymentMethod: "LUMP_SUM",
      installmentPlan: [],
      status: opts.status ?? "ACTIVE",
      isLegacyZeroAmount: opts.isLegacy ?? false,
      ownerUserId: opts.ownerId,
      signerId: opts.ownerId,
      attachments: [],
      createdById: opts.ownerId,
      updatedById: opts.ownerId
    }
  });
  contractIds.push(c.id);
  return c;
}

async function makeInvoice(opts: {
  suffix: string;
  contractId: string;
  customerId: string;
  customerName: string;
  amount: number;
  status: string;
  actualIssueDate: Date | null;
  dueDate?: Date | null;
}) {
  const amount = new Prisma.Decimal(opts.amount);
  const abs = amount.abs();
  const taxAmount = abs.mul("0.06").div("1.06").toDecimalPlaces(2);
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV-${opts.suffix}`,
      contractId: opts.contractId,
      customerId: opts.customerId,
      customerName: opts.customerName,
      invoiceType: "VAT_SPECIAL",
      amount,
      taxRate: new Prisma.Decimal("0.06"),
      taxAmount: amount.isNegative() ? taxAmount.negated() : taxAmount,
      amountExcludingTax: amount.minus(amount.isNegative() ? taxAmount.negated() : taxAmount),
      applyDate: opts.actualIssueDate ?? FIXED_NOW,
      actualIssueDate: opts.actualIssueDate,
      dueDate: opts.dueDate ?? null,
      titleType: "COMPANY",
      titleName: `${TAG}-抬头`,
      status: opts.status,
      applicantUserId: ownerA.id,
      attachments: [],
      createdById: ownerA.id,
      updatedById: ownerA.id
    }
  });
  invoiceIds.push(inv.id);
  return inv;
}

async function makePayment(opts: {
  suffix: string;
  contractId: string;
  customerId: string;
  amount: number;
  status: string;
  receivedAt: Date;
  invoiceId?: string | null;
}) {
  const p = await prisma.payment.create({
    data: {
      paymentNo: `${TAG}-PAY-${opts.suffix}`,
      customerId: opts.customerId,
      contractId: opts.contractId,
      invoiceId: opts.invoiceId ?? null,
      amount: new Prisma.Decimal(opts.amount),
      receivedAt: opts.receivedAt,
      method: "BANK_TRANSFER",
      status: opts.status,
      recorderUserId: ownerA.id,
      createdById: ownerA.id,
      updatedById: ownerA.id
    }
  });
  paymentIds.push(p.id);
  return p;
}

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试：实际 ${rows[0]?.db} != ${expectedDbName}`);
  }

  ownerA = await makeUser("A");
  ownerB = await makeUser("B");
  const custA = await makeCustomer("CA", ownerA.id, mMid);
  const custA2 = await makeCustomer("CA2", ownerA.id, prevMid);
  const custB = await makeCustomer("CB", ownerB.id, mMid);

  const m1 = await makeContract({ suffix: "M1", customerId: custA.id, customerName: custA.name, ownerId: ownerA.id, amount: 100000, signDate: mMid });
  const m2 = await makeContract({ suffix: "M2", customerId: custA2.id, customerName: custA2.name, ownerId: ownerA.id, amount: 50000, signDate: mMid, status: "CLOSED" });
  await makeContract({ suffix: "DRAFT", customerId: custA.id, customerName: custA.name, ownerId: ownerA.id, amount: 999999, signDate: mMid, status: "DRAFT" });
  await makeContract({ suffix: "LEGACY", customerId: custA.id, customerName: custA.name, ownerId: ownerA.id, amount: 0.01, signDate: mMid, isLegacy: true });
  const prevC = await makeContract({ suffix: "PREV", customerId: custA.id, customerName: custA.name, ownerId: ownerA.id, amount: 40000, signDate: prevMid });

  // ownerB 的区间大额合同与回款用于验证 SALES 行级隔离
  const b1 = await makeContract({ suffix: "B1", customerId: custB.id, customerName: custB.name, ownerId: ownerB.id, amount: 777777, signDate: mMid });
  await makeInvoice({ suffix: "B-INV", contractId: b1.id, customerId: custB.id, customerName: custB.name, amount: 66666, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(FIXED_NOW.getTime() - 5 * 86_400_000) });

  const i1 = await makeInvoice({ suffix: "I1", contractId: m1.id, customerId: custA.id, customerName: custA.name, amount: 30000, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(FIXED_NOW.getTime() - 10 * 86_400_000) });
  await makeInvoice({ suffix: "I2", contractId: m1.id, customerId: custA.id, customerName: custA.name, amount: 25000, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(FIXED_NOW.getTime() + 20 * 86_400_000) });
  await makeInvoice({ suffix: "IRF", contractId: m1.id, customerId: custA.id, customerName: custA.name, amount: 10000, status: "RED_FLUSHED", actualIssueDate: mMid });
  await makeInvoice({ suffix: "INEG", contractId: m1.id, customerId: custA.id, customerName: custA.name, amount: -10000, status: "ISSUED", actualIssueDate: mMid });
  await makeInvoice({ suffix: "IPREVINV", contractId: prevC.id, customerId: custA.id, customerName: custA.name, amount: 15000, status: "ISSUED", actualIssueDate: prevMid, dueDate: new Date(FIXED_NOW.getTime() + 30 * 86_400_000) });
  await makeInvoice({ suffix: "IPEND1", contractId: m1.id, customerId: custA.id, customerName: custA.name, amount: 4444, status: "PENDING_FINANCE", actualIssueDate: null });
  await makeInvoice({ suffix: "IPEND2", contractId: m2.id, customerId: custA2.id, customerName: custA2.name, amount: 5556, status: "PENDING_FINANCE", actualIssueDate: null });

  await makePayment({ suffix: "P1", contractId: m1.id, customerId: custA.id, amount: 12000, status: "CONFIRMED", receivedAt: mMid, invoiceId: i1.id });
  await makePayment({ suffix: "P2", contractId: m1.id, customerId: custA.id, amount: 20000, status: "RECONCILED", receivedAt: mMid, invoiceId: null });
  await makePayment({ suffix: "PPLAN", contractId: m1.id, customerId: custA.id, amount: 8000, status: "PLANNED", receivedAt: mMid });
  await makePayment({ suffix: "PPREV", contractId: prevC.id, customerId: custA.id, amount: 10000, status: "CONFIRMED", receivedAt: prevMid });
  await makePayment({ suffix: "PC2", contractId: m2.id, customerId: custA2.id, amount: 45000, status: "CONFIRMED", receivedAt: mMid });
});

afterEach(() => {
  _resetRuntimePermissionsForTests();
  sessionHolder.actor = null;
});

afterAll(async () => {
  _resetRuntimePermissionsForTests();
  if (paymentIds.length > 0) await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  if (invoiceIds.length > 0) {
    await prisma.invoiceDataQualityIssue.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
    await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
  }
  if (contractIds.length > 0) await prisma.contract.deleteMany({ where: { id: { in: contractIds } } });
  if (customerIds.length > 0) await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe("Dashboard 区间流量与时点存量精确口径", () => {
  it("SALES 本人范围内流量/红冲净额/真实未收应收/累计履约全部精确且互不混算", async () => {
    const s = await getDashboardSummary(ownerA, { range: "month" }, FIXED_NOW);
    expect(s.meta.scope).toBe("PERSONAL");
    expect(s.meta.rowRestricted).toBe(true);

    expect(s.flow.contract).toMatchObject({
      amount: 150000, count: 2, previousAmount: 40000, previousCount: 1, growthRate: 275
    });
    // 新签 15 万（草稿 999999、legacy 0.01、ownerB 777777 均排除）；上期 4 万 -> +275%
    expect(s.flow.invoice).toMatchObject({ amount: 55000, count: 4, negativeCount: 1 });
    expect(s.flow.payment).toMatchObject({ amount: 77000, count: 3, previousAmount: 10000, previousCount: 1, growthRate: 670 });

    // 真实未收 = 逾期 I1 剩余(30000-12000=18000) + 未到期 I2(25000) + 未到期上月票(15000) = 58000
    // 旧错误公式「区间开票 − 区间回款」会得到 55000 - 77000 截断为 0，严重失真
    expect(s.receivables).toMatchObject({
      overdueAmount: 18000,
      overdueInvoiceCount: 1,
      notDueAmount: 40000,
      notDueInvoiceCount: 2,
      totalOpenAmount: 58000,
      totalOpenCount: 3,
      over90Amount: 0,
      overdueRatio: 31.03
    });
    expect(s.receivables.buckets).toEqual({ "0-30": 18000, "31-60": 0, "61-90": 0, "90+": 0 });

    // 生效中履约只含 M1(10万) + PREV(4万)=14万；累计开票净额含上月 1.5 万=7万；累计回款含上月 1 万=4.2 万（CLOSED 的 M2 回款不计入生效合同池）
    expect(s.fulfillment).toEqual({
      activeContractCount: 2,
      activeContractAmount: 140000,
      invoicedAmount: 70000,
      paidAmount: 42000,
      invoiceProgress: 50,
      paymentProgress: 30
    });
    expect(s.customers).toEqual({ total: 2, newInRange: 1 });

    const pending = s.actions.find((a) => a.key === "invoice-pending-review")!;
    expect(pending).toMatchObject({ title: "待财务审核", count: 2, amount: 10000, unit: "张" });
    expect(JSON.stringify(s.actions)).not.toContain("待开票");

    // Top 客户：新签榜 CA(10万) > CA2(5万)，回款榜 CA2(4.5万) > CA(3.2万)，两榜顺序不同且各自为真 Top
    expect(s.topCustomers.byContract.slice(0, 2).map((c) => [c.code, c.contractAmount])).toEqual([
      [`${TAG}-CA`, 100000],
      [`${TAG}-CA2`, 50000]
    ]);
    expect(s.topCustomers.byPayment.slice(0, 2).map((c) => [c.code, c.paymentAmount])).toEqual([
      [`${TAG}-CA2`, 45000],
      [`${TAG}-CA`, 32000]
    ]);

    const sumTrend = (pick: "contractAmount" | "invoiceAmount" | "paymentAmount") =>
      Math.round(s.trend.reduce((sum, t) => sum + t[pick], 0) * 100) / 100;
    expect(s.trendGranularity).toBe("day");
    expect(sumTrend("contractAmount")).toBe(s.flow.contract.amount);
    expect(sumTrend("invoiceAmount")).toBe(s.flow.invoice.amount);
    expect(sumTrend("paymentAmount")).toBe(s.flow.payment.amount);
  });

  it("季度/年度区间放大时流量同步放大，ADMIN 汇总包含 ownerB", async () => {
    const q = await getDashboardSummary(ownerA, { range: "quarter" }, FIXED_NOW);
    expect(q.flow.contract.amount).toBe(190000); // 150000 本月 + 40000 上月（同季 Q4）
    expect(q.trendGranularity).toBe("week");
    const y = await getDashboardSummary(ownerA, { range: "year" }, FIXED_NOW);
    expect(y.trendGranularity).toBe("month");
    expect(y.flow.contract.amount).toBeGreaterThanOrEqual(q.flow.contract.amount);

    const adminUser = await prisma.user.findFirst({ where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE" } });
    expect(adminUser).not.toBeNull();
    const admin: SessionUser = {
      id: adminUser!.id,
      employeeNo: adminUser!.employeeNo,
      name: adminUser!.name,
      email: adminUser!.email,
      roleCode: "ADMIN",
      permissions: []
    };
    const company = await getDashboardSummary(admin, { range: "month" }, FIXED_NOW);
    expect(company.meta.scope).toBe("COMPANY");
    expect(company.flow.contract.amount).toBeGreaterThanOrEqual(150000 + 777777);
  });
});

describe("summary 路由校验与权限", () => {
  it("自定义 from/to 与预设优先级正确，非法日期/区间返回 400", async () => {
    sessionHolder.actor = ownerA;
    const from = "2026-10-05T00:00:00.000Z";
    const to = "2026-10-20T23:59:59.999Z";
    const customRes = await getSummaryRoute(new Request(`http://localhost/api/dashboard/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    expect(customRes.status).toBe(200);
    const customBody = await customRes.json();
    expect(customBody.data.period.preset).toBe("custom");
    expect(customBody.data.period.from).toBe(from);
    expect(customBody.data.period.to).toBe(to);

    const bothRes = await getSummaryRoute(new Request(`http://localhost/api/dashboard/summary?range=month&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    expect(bothRes.status).toBe(200);
    expect((await bothRes.json()).data.period.key).toBe("preset:month");

    const badStr = await getSummaryRoute(new Request("http://localhost/api/dashboard/summary?from=not-a-date"));
    expect(badStr.status).toBe(400);
    expect((await badStr.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);

    const reversed = await getSummaryRoute(new Request(`http://localhost/api/dashboard/summary?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`));
    expect(reversed.status).toBe(400);
    expect((await reversed.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);

    sessionHolder.actor = null;
    const anon = await getSummaryRoute(new Request("http://localhost/api/dashboard/summary"));
    expect(anon.status).toBe(401);
  });

  it("角色被移除 STATISTICS.READ 时 summary 返回 403，移除 INVOICE.READ 时 invoice 钻取返回 403", async () => {
    const limited = ROLE_PERMISSIONS.SALES.filter((p) => p.resource !== "STATISTICS");
    setRuntimePermissions("SALES", limited);
    sessionHolder.actor = ownerA;
    const noStat = await getSummaryRoute(new Request("http://localhost/api/dashboard/summary?range=month"));
    expect(noStat.status).toBe(403);

    _resetRuntimePermissionsForTests();
    setRuntimePermissions("SALES", ROLE_PERMISSIONS.SALES.filter((p) => p.resource !== "INVOICE"));
    const { GET: getDrilldownRoute } = await import("@/app/api/dashboard/drilldown/route");
    const noInvoice = await getDrilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=receivable"));
    expect(noInvoice.status).toBe(403);
  });
});
