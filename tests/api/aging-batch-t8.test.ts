import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import { businessDayEnd, businessDayStart, parseIsoDateOnly } from "@/lib/shared/business-date";
import { calculateAgingForDate } from "@/lib/invoice/aging-calc";
import { DQ_AGING_EXCLUDED_CODES } from "@/lib/invoice/data-quality";
import { getEffectivePaidByInvoiceIds } from "@/server/services/payment/allocation";
import {
  getAgingByCustomer,
  getAgingByOwner,
  getAgingTrend,
  getInvoiceAging,
} from "@/server/services/statistics";

const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...mod,
    requireSession: async (): Promise<SessionUser> => {
      if (!sessionHolder.actor) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
      return sessionHolder.actor;
    },
  };
});

import { GET as byCustomerRoute } from "@/app/api/statistics/aging/by-customer/route";
import { GET as byOwnerRoute } from "@/app/api/statistics/aging/by-owner/route";
import { GET as invoiceAgingRoute } from "@/app/api/statistics/invoice-aging/route";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

type World = Awaited<ReturnType<typeof createDashboardWorld>>;
const worlds: World[] = [];
let world: World;
let admin: SessionUser;
let sales: SessionUser;
let mainCustomerId = "";
let otherCustomerId = "";
let mainInvoiceAId = "";
let mainInvoiceDId = "";
let now = new Date("2035-06-30T04:00:00.000Z");
let year = 2035;

function isoDate(month: number, day: number, targetYear = year): string {
  return `${targetYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dayEnd(month: number, day: number): Date {
  const parts = parseIsoDateOnly(isoDate(month, day));
  if (!parts) throw new Error("invalid test date");
  return businessDayEnd(parts.year, parts.month, parts.day);
}

function atBusinessTime(month: number, day: number, hour: number): Date {
  const start = businessDayStart(year, month, day);
  return new Date(start.getTime() + hour * 3_600_000);
}

async function findSnapshotFreeWindow() {
  for (let candidate = 2035; candidate <= 2045; candidate += 1) {
    const count = await prisma.agingSnapshot.count({
      where: {
        asOfDate: {
          gte: new Date(`${candidate}-06-01T00:00:00.000Z`),
          lte: new Date(`${candidate}-06-30T00:00:00.000Z`),
        },
      },
    });
    if (count === 0) {
      year = candidate;
      now = new Date(`${candidate}-06-30T04:00:00.000Z`);
      return;
    }
  }
  throw new Error("找不到 2035-2045 年间无快照的 6 月测试窗口");
}

beforeAll(async () => {
  await findSnapshotFreeWindow();
  world = await createDashboardWorld(now, "T8AB");
  worlds.push(world);
  [admin, sales] = await Promise.all([world.addUser("ADMIN", "管理员"), world.addUser("SALES", "主负责人")]);
  const otherOwner = await world.addUser("SALES", "其他负责人");
  const mainCustomer = await world.addCustomer(sales.id, "主客户");
  mainCustomerId = mainCustomer.id;
  const mainContract = await world.addContract({
    customer: mainCustomer,
    ownerUserId: sales.id,
    label: "主合同",
    amount: 100000,
    signDate: atBusinessTime(1, 1, 1),
  });
  const invoiceA = await world.addInvoice({
    contract: mainContract,
    actorId: sales.id,
    label: "到期6月10日",
    amount: 1000,
    actualIssueDate: atBusinessTime(6, 1, 1),
    dueDate: atBusinessTime(6, 10, 0),
  });
  mainInvoiceAId = invoiceA.id;
  await world.addInvoice({
    contract: mainContract,
    actorId: sales.id,
    label: "未来开票但到期日较早",
    amount: 9000,
    actualIssueDate: atBusinessTime(7, 1, 0),
    dueDate: atBusinessTime(6, 1, 0),
  });
  const invoiceD = await world.addInvoice({
    contract: mainContract,
    actorId: sales.id,
    label: "开票90+到期0-30",
    amount: 500,
    actualIssueDate: atBusinessTime(3, 1, 0),
    dueDate: atBusinessTime(6, 1, 0),
  });
  mainInvoiceDId = invoiceD.id;
  await world.addInvoice({
    contract: mainContract,
    actorId: sales.id,
    label: "DQ隔离",
    amount: 300,
    actualIssueDate: atBusinessTime(5, 1, 0),
    dueDate: atBusinessTime(6, 5, 0),
    dqCode: "PENDING_INVOICE_NO",
  });

  const legacyPayment = await world.addPayment({
    contract: mainContract,
    actorId: sales.id,
    label: "回溯到账日但6月20日才确认",
    amount: 400,
    status: "CONFIRMED",
    receivedAt: atBusinessTime(6, 10, 1),
    invoiceId: invoiceA.id,
  });
  await prisma.payment.update({ where: { id: legacyPayment.id }, data: { confirmedAt: atBusinessTime(6, 20, 12) } });
  const multiPayment = await world.addPayment({
    contract: mainContract,
    actorId: sales.id,
    label: "6月25日确认多票分摊",
    amount: 300,
    status: "CONFIRMED",
    receivedAt: atBusinessTime(6, 1, 1),
    invoiceId: null,
  });
  await prisma.payment.update({ where: { id: multiPayment.id }, data: { confirmedAt: atBusinessTime(6, 25, 12) } });
  await prisma.paymentAllocation.createMany({
    data: [
      { paymentId: multiPayment.id, invoiceId: invoiceA.id, amount: "100" },
      { paymentId: multiPayment.id, invoiceId: invoiceD.id, amount: "200" },
    ],
  });
  await world.addPayment({
    contract: mainContract,
    actorId: sales.id,
    label: "计划中不计入",
    amount: 50,
    status: "PLANNED",
    receivedAt: atBusinessTime(6, 1, 1),
    invoiceId: invoiceA.id,
  });
  await world.addPayment({
    contract: mainContract,
    actorId: sales.id,
    label: "已退款不计入",
    amount: 50,
    status: "REFUNDED",
    receivedAt: atBusinessTime(6, 1, 1),
    invoiceId: invoiceD.id,
  });

  const otherCustomer = await world.addCustomer(otherOwner.id, "其他客户");
  otherCustomerId = otherCustomer.id;
  const otherContract = await world.addContract({
    customer: otherCustomer,
    ownerUserId: otherOwner.id,
    label: "其他合同",
    amount: 1000,
    signDate: atBusinessTime(1, 1, 1),
  });
  await world.addInvoice({
    contract: otherContract,
    actorId: otherOwner.id,
    label: "其他负责人100元",
    amount: 100,
    actualIssueDate: atBusinessTime(6, 1, 0),
    dueDate: atBusinessTime(6, 1, 0),
  });
});

afterEach(() => {
  sessionHolder.actor = null;
});

afterAll(async () => {
  const steps = worlds.reverse().map((item) => ({ name: `cleanup ${item.tag}`, run: () => item.cleanup() }));
  for (const item of worlds) {
    steps.push({ name: `verify ${item.tag}`, run: async () => {
      const rows = await prisma.$queryRaw<Array<{ customers: number; contracts: number; invoices: number; payments: number; users: number }>>`
        SELECT
          (SELECT count(*)::int FROM "Customer" WHERE code LIKE ${`${item.tag}%`}) AS customers,
          (SELECT count(*)::int FROM "Contract" WHERE "contractNo" LIKE ${`${item.tag}%`}) AS contracts,
          (SELECT count(*)::int FROM "Invoice" WHERE "invoiceNo" LIKE ${`${item.tag}%`}) AS invoices,
          (SELECT count(*)::int FROM "Payment" WHERE "paymentNo" LIKE ${`${item.tag}%`}) AS payments,
          (SELECT count(*)::int FROM "User" WHERE "employeeNo" LIKE ${`${item.tag}%`}) AS users
      `;
      expect(rows).toEqual([{ customers: 0, contracts: 0, invoices: 0, payments: 0, users: 0 }]);
    } });
  }
  await runCleanupSteps(steps, () => prisma.$disconnect());
});

async function expectPureParity(basis: "issue" | "due", asOf: Date) {
  const invoices = await prisma.invoice.findMany({
    where: { customerId: mainCustomerId, deletedAt: null, status: "ISSUED" },
    select: { id: true, amount: true, actualIssueDate: true, dueDate: true },
  });
  const dqRows = await prisma.invoiceDataQualityIssue.findMany({
    where: { invoiceId: { in: invoices.map((invoice) => invoice.id) }, status: "OPEN", issueCode: { in: [...DQ_AGING_EXCLUDED_CODES] } },
    select: { invoiceId: true, issueCode: true },
  });
  const dqCodesByInvoice = new Map<string, string[]>();
  for (const row of dqRows) {
    dqCodesByInvoice.set(row.invoiceId, [...(dqCodesByInvoice.get(row.invoiceId) ?? []), row.issueCode]);
  }
  const paidByInvoice = await getEffectivePaidByInvoiceIds(prisma, invoices.map((invoice) => invoice.id), { confirmedOrReceivedLte: asOf });
  const expected = calculateAgingForDate({ basis, asOf, asOfEnd: asOf, invoices, paidByInvoice, dqCodesByInvoice });
  const actual = await getInvoiceAging(admin, { basis, customerId: mainCustomerId, asOf, page: 1, pageSize: 200 });
  expect(actual.buckets).toEqual(expected.buckets);
  expect(actual.total).toBe(expected.invoiceCount);
  expect(actual.summary.totalReceivable).toBe(expected.totalReceivable);
  expect(actual.dataQualityExcluded).toEqual({
    amount: expected.dataQualityExcludedAmount,
    invoiceCount: expected.dataQualityExcludedInvoiceCount,
    byCode: expected.dataQualityByCode,
  });
}

describe("实时账龄与批量趋势同源", () => {
  it("getInvoiceAging 与纯函数在 due/issue 多时点一致，并锁定 confirmedAt 与未来开票手算值", async () => {
    for (const basis of ["due", "issue"] as const) {
      for (const asOf of [dayEnd(6, 9), dayEnd(6, 10), dayEnd(6, 20), dayEnd(6, 25)]) {
        await expectPureParity(basis, asOf);
      }
    }
    const beforeConfirmation = await getInvoiceAging(admin, { basis: "due", customerId: mainCustomerId, asOf: dayEnd(6, 10), pageSize: 200 });
    expect(beforeConfirmation.buckets).toEqual({ "0-30": 1500, "31-60": 0, "61-90": 0, "90+": 0 });
    expect(beforeConfirmation.rows.find((row) => row.invoiceId === mainInvoiceAId)?.remaining).toBe(1000);
    expect(beforeConfirmation.dataQualityExcluded.amount).toBe(300);

    const afterMulti = await getInvoiceAging(admin, { basis: "due", customerId: mainCustomerId, asOf: dayEnd(6, 25), pageSize: 200 });
    expect(afterMulti.summary.totalReceivable).toBe(800);
    expect(afterMulti.rows.find((row) => row.invoiceId === mainInvoiceAId)?.remaining).toBe(500);
    expect(afterMulti.rows.find((row) => row.invoiceId === mainInvoiceDId)?.remaining).toBe(300);
    const issue = await getInvoiceAging(admin, { basis: "issue", customerId: mainCustomerId, asOf: dayEnd(6, 10), pageSize: 200 });
    expect(issue.buckets).toEqual({ "0-30": 1000, "31-60": 0, "61-90": 0, "90+": 500 });
  });

  it("受限角色 30 天缺失快照只批量查一次基础数据，东八区关键日期金额与手算一致", async () => {
    const spies = [
      vi.spyOn(prisma.invoice, "findMany"),
      vi.spyOn(prisma.payment, "findMany"),
      vi.spyOn(prisma.invoiceDataQualityIssue, "findMany"),
      vi.spyOn(prisma.agingSnapshot, "findMany"),
    ];
    try {
      const points = await getAgingTrend(sales, { days: 30, basis: "due" }, { now });
      const queryCount = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      expect(queryCount).toBeLessThan(15);
      expect(spies[0]!.mock.calls.length).toBe(1);
      expect(spies[1]!.mock.calls.length).toBe(1);
      expect(points).toHaveLength(30);
      expect(points[0]?.date).toBe(isoDate(6, 1));
      expect(points[29]?.date).toBe(isoDate(6, 30));
      const byDate = new Map(points.map((point) => [point.date, point]));
      expect(byDate.get(isoDate(6, 9))).toMatchObject({ total: 500, dataQualityExcluded: 300, byBucket: { "0-30": 500, "31-60": 0, "61-90": 0, "90+": 0 } });
      expect(byDate.get(isoDate(6, 10))).toMatchObject({ total: 1500, dataQualityExcluded: 300 });
      expect(byDate.get(isoDate(6, 20))).toMatchObject({ total: 1100, dataQualityExcluded: 300 });
      expect(byDate.get(isoDate(6, 25))).toMatchObject({ total: 800, dataQualityExcluded: 300 });
      expect(byDate.get(isoDate(6, 30))).toMatchObject({ total: 800, dataQualityExcluded: 300 });
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it("非受限角色缺失快照同样固定 <=4 次基础查询，缺失点与实时全公司口径一致", async () => {
    const spies = [
      vi.spyOn(prisma.invoice, "findMany"),
      vi.spyOn(prisma.payment, "findMany"),
      vi.spyOn(prisma.invoiceDataQualityIssue, "findMany"),
      vi.spyOn(prisma.agingSnapshot, "findMany"),
    ];
    let points: Awaited<ReturnType<typeof getAgingTrend>>;
    try {
      points = await getAgingTrend(admin, { days: 30, basis: "due" }, { now });
      const queryCount = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      expect(queryCount).toBeLessThan(15);
      expect(queryCount).toBeLessThanOrEqual(4);
      expect(spies[0]!.mock.calls.length).toBe(1);
      expect(spies[1]!.mock.calls.length).toBe(1);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    const realtime = await getInvoiceAging(admin, { basis: "due", asOf: dayEnd(6, 10), pageSize: 200 });
    const point = points.find((item) => item.date === isoDate(6, 10));
    expect(point).toMatchObject({
      total: realtime.summary.totalReceivable,
      byBucket: realtime.buckets,
      dataQualityExcluded: realtime.dataQualityExcluded.amount,
    });
  });

  it("非受限角色优先使用已有快照而不重算该日", async () => {
    let snapshotYear = year + 1;
    while (await prisma.agingSnapshot.count({ where: { asOfDate: new Date(`${snapshotYear}-06-30T00:00:00.000Z`), basis: "due" } }) > 0) {
      snapshotYear += 1;
    }
    const snapshotNow = new Date(`${snapshotYear}-06-30T04:00:00.000Z`);
    const asOfDate = new Date(`${snapshotYear}-06-30T00:00:00.000Z`);
    await prisma.agingSnapshot.create({
      data: {
        asOfDate,
        basis: "due",
        bucket0_30: "11",
        bucket31_60: "22",
        bucket61_90: "33",
        bucket90: "44",
        totalReceivable: "110",
        invoiceCount: 4,
        dataQualityExcluded: "55",
        dataQualityInvoiceCount: 1,
      },
    });
    try {
      const points = await getAgingTrend(admin, { days: 1, basis: "due" }, { now: snapshotNow });
      expect(points).toEqual([{
        date: `${snapshotYear}-06-30`,
        total: 110,
        byBucket: { "0-30": 11, "31-60": 22, "61-90": 33, "90+": 44 },
        dataQualityExcluded: 55,
      }]);
    } finally {
      await prisma.agingSnapshot.deleteMany({ where: { asOfDate, basis: "due" } });
    }
  });
});

describe("账龄维度与 asOf 路由硬化", () => {
  it("客户/负责人独立维度与完整报表一致，owner 支持维度合计 minAmount", async () => {
    const asOf = dayEnd(6, 10);
    const report = await getInvoiceAging(admin, { basis: "due", asOf, page: 1, pageSize: 200 });
    expect(await getAgingByCustomer(admin, { basis: "due", asOf, limit: 1000 })).toEqual(report.byCustomer);
    expect(await getAgingByOwner(admin, { basis: "due", asOf, limit: 1000 })).toEqual(report.byOwner);
    const filteredOwners = await getAgingByOwner(admin, { basis: "due", asOf, limit: 1000, minAmount: 1000 });
    expect(filteredOwners.map((row) => row.key)).toEqual([sales.id]);
    expect(filteredOwners[0]?.totalReceivable).toBe(1500);
  });

  it("路由严格拒绝虚假 asOf、owner 非法 minAmount/limit，并把合法日期解释为东八区日末", async () => {
    sessionHolder.actor = admin;
    const invalidCases: Array<[string, (request: Request) => Promise<Response>]> = [
      ["/api/statistics/aging/by-customer?asOf=2026-02-30", byCustomerRoute],
      ["/api/statistics/aging/by-owner?asOf=2026-13-01", byOwnerRoute],
      ["/api/statistics/aging/by-owner?minAmount=-1", byOwnerRoute],
      ["/api/statistics/aging/by-owner?limit=0", byOwnerRoute],
      ["/api/statistics/invoice-aging?asOf=not-a-date", invoiceAgingRoute],
    ];
    for (const [url, handler] of invalidCases) {
      const response = await handler(new Request(`http://localhost${url}`));
      expect(response.status, url).toBe(400);
    }

    const customerResponse = await byCustomerRoute(new Request(`http://localhost/api/statistics/aging/by-customer?basis=due&limit=1000&asOf=${isoDate(6, 10)}`));
    expect(customerResponse.status).toBe(200);
    const customerRows = (await customerResponse.json()).data as Array<{ key: string; totalReceivable: number }>;
    expect(customerRows.find((row) => row.key === mainCustomerId)?.totalReceivable).toBe(1500);
    expect(customerRows.find((row) => row.key === otherCustomerId)?.totalReceivable).toBe(100);

    const ownerResponse = await byOwnerRoute(new Request(`http://localhost/api/statistics/aging/by-owner?basis=due&limit=1000&minAmount=1000&asOf=${isoDate(6, 10)}`));
    expect(ownerResponse.status).toBe(200);
    const ownerRows = (await ownerResponse.json()).data as Array<{ key: string; totalReceivable: number }>;
    expect(ownerRows).toEqual([expect.objectContaining({ key: sales.id, totalReceivable: 1500 })]);

    const invoiceResponse = await invoiceAgingRoute(new Request(`http://localhost/api/statistics/invoice-aging?basis=due&pageSize=200&asOf=${isoDate(6, 10)}`));
    expect(invoiceResponse.status).toBe(200);
    const invoiceBody = (await invoiceResponse.json()).data as { byCustomer: Array<{ key: string; totalReceivable: number }> };
    expect(invoiceBody.byCustomer.find((row) => row.key === mainCustomerId)?.totalReceivable).toBe(1500);
  });
});
