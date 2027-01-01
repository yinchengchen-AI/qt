import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import { businessDayDiff } from "@/lib/shared/business-date";
import { _resetConfigCacheForTests } from "@/server/services/system/config";
import { getUninvoicedContracts } from "@/server/services/statistics";
import { getDashboardSummary } from "@/server/services/dashboard";
import { getDashboardDrilldown } from "@/server/services/dashboard/drilldown";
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
import { GET as uninvoicedRoute } from "@/app/api/statistics/aging/uninvoiced-contracts/route";
import { GET as byCustomerRoute } from "@/app/api/statistics/aging/by-customer/route";
import { GET as byOwnerRoute } from "@/app/api/statistics/aging/by-owner/route";
import { GET as trendRoute } from "@/app/api/statistics/aging/trend/route";
import { GET as invoiceAgingRoute } from "@/app/api/statistics/invoice-aging/route";
import { GET as dqListRoute } from "@/app/api/statistics/invoice-data-quality/route";
import { GET as exportRoute } from "@/app/api/statistics/export/route";
const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const worlds: Array<Awaited<ReturnType<typeof createDashboardWorld>>> = [];
afterEach(() => {
  sessionHolder.actor = null;
  vi.useRealTimers();
});
afterAll(async () => {
  const errors: unknown[] = [];
  for (const world of worlds.reverse()) {
    try { await world.cleanup(); } catch (e) { errors.push(e); }
  }
  await prisma.$disconnect().catch(() => {});
  if (errors.length) throw new AggregateError(errors, "统计测试数据清理失败");
});
async function getUser(roleCode: SessionUser["roleCode"]): Promise<SessionUser> {
  const row = await prisma.user.findFirstOrThrow({
    where: { role: { code: roleCode }, deletedAt: null, status: "ACTIVE" },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  return { ...row, email: row.email ?? `${row.employeeNo}@example.test`, roleCode, permissions: [] };
}
function getReq(path: string): Request {
  return new Request(`http://localhost${path}`);
}
describe("未开票合同净有效开票口径、在线阈值、东八区日差与共享筛选", () => {
  it("红冲净额 <=0.01 仍算未有效开票，默认阈值取 linkage.noInvoiceDays 且显式 thresholdDays 可覆盖", async () => {
    const db = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
    expect(db[0]?.db).toBe(allowedDbUrl.pathname.slice(1));
    const world = await createDashboardWorld(new Date("2027-01-15T15:30:00.000Z"), "T6UN");
    worlds.push(world);
    const salesA = await world.addUser("SALES", "负责人甲");
    const salesB = await world.addUser("SALES", "负责人乙");
    const custA = await world.addCustomer(salesA.id, "净额客户A");
    const custB = await world.addCustomer(salesB.id, "筛选客户B");
    const signDate = new Date("2027-01-05T16:30:00.000Z");
    const mkC = (label: string, ownerId: string, customer: { id: string; name: string }) =>
      world.addContract({ customer, ownerUserId: ownerId, label, amount: 50000, signDate, endDate: new Date("2028-01-01T00:00:00Z") });
    const cNone = await mkC("完全未开", salesA.id, custA);
    const cOffset = await mkC("红冲全抵", salesA.id, custA);
    const cBoundary = await mkC("净额一分钱", salesA.id, custA);
    const cDraftOnly = await mkC("仅草稿", salesA.id, custA);
    const cPartial = await mkC("净额六千", salesA.id, custA);
    const cIssued = await mkC("已开一万", salesA.id, custA);
    const cOtherOwner = await mkC("乙负责无票", salesB.id, custB);
    await world.addInvoice({ contract: cOffset, actorId: salesA.id, label: "原票", amount: 10000, status: "RED_FLUSHED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cOffset, actorId: salesA.id, label: "红字", amount: -10000, status: "ISSUED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cBoundary, actorId: salesA.id, label: "正", amount: 10, status: "ISSUED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cBoundary, actorId: salesA.id, label: "负", amount: -9.99, status: "ISSUED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cDraftOnly, actorId: salesA.id, label: "草稿", amount: 5000, status: "DRAFT", actualIssueDate: null });
    await world.addInvoice({ contract: cPartial, actorId: salesA.id, label: "正", amount: 10000, status: "ISSUED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cPartial, actorId: salesA.id, label: "负", amount: -4000, status: "ISSUED", actualIssueDate: signDate });
    await world.addInvoice({ contract: cIssued, actorId: salesA.id, label: "已开", amount: 10000, status: "ISSUED", actualIssueDate: signDate });
    const finance = await getUser("FINANCE");
    const prevConfig = await prisma.systemConfig.findUnique({ where: { key: "linkage.noInvoiceDays" } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T15:30:00.000Z"));
    try {
      await prisma.systemConfig.upsert({
        where: { key: "linkage.noInvoiceDays" },
        create: { key: "linkage.noInvoiceDays", value: 8 },
        update: { value: 8 },
      });
      _resetConfigCacheForTests();
      const scoped = await getUninvoicedContracts(finance, { customerId: custA.id, limit: 100 });
      const ids = new Set(scoped.map((r) => r.contractId));
      expect(ids).toEqual(new Set([cNone.id, cOffset.id, cBoundary.id, cDraftOnly.id]));
      expect(ids.has(cPartial.id)).toBe(false);
      expect(ids.has(cIssued.id)).toBe(false);
      const noneRow = scoped.find((r) => r.contractId === cNone.id)!;
      expect(noneRow.daysSinceStart).toBe(businessDayDiff(new Date(), signDate));
      expect(noneRow.daysSinceStart).toBe(9);
      expect(noneRow.isOverdue).toBe(true);
      const override = await getUninvoicedContracts(finance, { customerId: custA.id, thresholdDays: 12, limit: 100 });
      expect(override.find((r) => r.contractId === cNone.id)!.isOverdue).toBe(false);
      sessionHolder.actor = finance;
      const httpRes = await uninvoicedRoute(getReq(`/api/statistics/aging/uninvoiced-contracts?customerId=${custA.id}&limit=50`));
      expect(httpRes.status).toBe(200);
      const httpRows = (await httpRes.json()).data as Array<{ contractId: string }>;
      expect(new Set(httpRows.map((r) => r.contractId))).toEqual(ids);
      const byOwnerRes = await uninvoicedRoute(getReq(`/api/statistics/aging/uninvoiced-contracts?ownerUserId=${salesB.id}&customerId=${custB.id}&limit=50`));
      expect(byOwnerRes.status).toBe(200);
      const byOwnerRows = (await byOwnerRes.json()).data as Array<{ contractId: string; ownerUserId: string }>;
      expect(byOwnerRows.map((r) => r.contractId)).toEqual([cOtherOwner.id]);
      expect(byOwnerRows.every((r) => r.ownerUserId === salesB.id)).toBe(true);
      sessionHolder.actor = salesA;
      const crossRes = await uninvoicedRoute(getReq(`/api/statistics/aging/uninvoiced-contracts?ownerUserId=${salesB.id}&limit=50`));
      expect(crossRes.status).toBe(200);
      expect((await crossRes.json()).data).toEqual([]);
    } finally {
      _resetConfigCacheForTests();
      if (prevConfig) {
        await prisma.systemConfig.update({
          where: { key: "linkage.noInvoiceDays" },
          data: { value: prevConfig.value as Prisma.InputJsonValue },
        });
      } else {
        await prisma.systemConfig.deleteMany({ where: { key: "linkage.noInvoiceDays" } });
      }
      _resetConfigCacheForTests();
    }
  });
});
describe("统计接口 query 参数 Zod 校验（非法数值一律 400 而非 200/500）", () => {
  it("所有涉及内联数字转换的统计路由拒绝 NaN、负数、零分页与越界值", async () => {
    sessionHolder.actor = await getUser("FINANCE");
    const cases: Array<[string, (req: Request) => Promise<Response>]> = [
      ["/api/statistics/aging/by-customer?limit=abc", byCustomerRoute],
      ["/api/statistics/aging/by-customer?limit=-1", byCustomerRoute],
      ["/api/statistics/aging/by-customer?minAmount=abc", byCustomerRoute],
      ["/api/statistics/aging/by-customer?minAmount=-5", byCustomerRoute],
      ["/api/statistics/aging/by-owner?limit=abc", byOwnerRoute],
      ["/api/statistics/aging/by-owner?limit=-2", byOwnerRoute],
      ["/api/statistics/aging/trend?days=abc", trendRoute],
      ["/api/statistics/aging/trend?days=-5", trendRoute],
      ["/api/statistics/aging/trend?days=0", trendRoute],
      ["/api/statistics/aging/trend?days=181", trendRoute],
      ["/api/statistics/aging/uninvoiced-contracts?thresholdDays=abc", uninvoicedRoute],
      ["/api/statistics/aging/uninvoiced-contracts?thresholdDays=-1", uninvoicedRoute],
      ["/api/statistics/aging/uninvoiced-contracts?thresholdDays=0", uninvoicedRoute],
      ["/api/statistics/aging/uninvoiced-contracts?limit=0", uninvoicedRoute],
      ["/api/statistics/invoice-aging?minAmount=abc", invoiceAgingRoute],
      ["/api/statistics/invoice-aging?minAmount=-1", invoiceAgingRoute],
      ["/api/statistics/invoice-aging?page=abc", invoiceAgingRoute],
      ["/api/statistics/invoice-aging?pageSize=-2", invoiceAgingRoute],
      ["/api/statistics/invoice-data-quality?page=abc", dqListRoute],
      ["/api/statistics/invoice-data-quality?page=-1", dqListRoute],
      ["/api/statistics/invoice-data-quality?pageSize=0", dqListRoute],
      ["/api/statistics/export?type=aging&minAmount=abc", exportRoute],
      ["/api/statistics/export?type=aging&minAmount=-10", exportRoute],
    ];
    for (const [url, handler] of cases) {
      const res = await handler(getReq(url));
      expect(res.status, url).toBe(400);
      const body = await res.json();
      expect(body.code, url).toBe(400);
    }
  });
});
describe("工作台历史自定义区间应收卡片与下钻时点一致", () => {
  it("getDashboardSummary 应收时点使用 resolved.to 并与 drilldown 总额/分桶完全一致", async () => {
    const fixedNow = new Date("2026-06-01T00:00:00.000Z");
    const world = await createDashboardWorld(fixedNow, "T6HIS");
    worlds.push(world);
    const sales = await world.addUser("SALES", "历史口径销售");
    const cust = await world.addCustomer(sales.id, "历史客户", { createdAt: new Date("2026-01-01T00:00:00Z") });
    const contract = await world.addContract({
      customer: cust,
      ownerUserId: sales.id,
      label: "历史合同",
      amount: 10000,
      signDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2027-01-01T00:00:00Z"),
    });
    await world.addInvoice({
      contract,
      actorId: sales.id,
      label: "历史逾期票",
      amount: 1000,
      actualIssueDate: new Date("2026-01-10T00:00:00Z"),
      dueDate: new Date("2026-02-01T00:00:00Z"),
    });
    const inv2 = await world.addInvoice({
      contract,
      actorId: sales.id,
      label: "后回款未到期票",
      amount: 500,
      actualIssueDate: new Date("2026-01-15T00:00:00Z"),
      dueDate: new Date("2026-02-15T00:00:00Z"),
    });
    await world.addPayment({
      contract,
      actorId: sales.id,
      label: "区间后才到账",
      amount: 500,
      status: "CONFIRMED",
      receivedAt: new Date("2026-02-20T00:00:00Z"),
      invoiceId: inv2.id,
    });
    const input = { from: "2026-01-01", to: "2026-02-10", page: 1, pageSize: 50 };
    const summary = await getDashboardSummary(sales, input, fixedNow);
    const allDrill = await getDashboardDrilldown(sales, { ...input, type: "receivable", bucket: "all" }, fixedNow);
    const overdueDrill = await getDashboardDrilldown(sales, { ...input, type: "receivable", bucket: "overdue" }, fixedNow);
    const notDueDrill = await getDashboardDrilldown(sales, { ...input, type: "receivable", bucket: "not-due" }, fixedNow);
    expect(summary.period.to).toBe("2026-02-10T15:59:59.999Z");
    expect(allDrill.asOf).toBe(summary.period.to);
    expect(summary.receivables.asOf).toBe(summary.period.to);
    expect(summary.receivables.totalOpenAmount).toBe(1500);
    expect(summary.receivables.totalOpenAmount).toBe(allDrill.totalAmount);
    expect(summary.receivables.overdueAmount).toBe(1000);
    expect(summary.receivables.overdueAmount).toBe(overdueDrill.totalAmount);
    expect(summary.receivables.notDueAmount).toBe(500);
    expect(summary.receivables.notDueAmount).toBe(notDueDrill.totalAmount);
  });
});
