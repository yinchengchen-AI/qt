import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { ROLE_PERMISSIONS, ACTION, _resetRuntimePermissionsForTests, setRuntimePermissions } from "@/lib/shared/permissions";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import { resolveStatsPeriod } from "@/server/services/statistics/period";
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
import { getStatisticsOverview } from "@/server/services/statistics/overview-service";
import { getOverview } from "@/server/services/statistics";
import { GET as overviewRoute } from "@/app/api/statistics/overview/route";
import { GET as exportRoute } from "@/app/api/statistics/export/route";
import { GET as drilldownRoute } from "@/app/api/statistics/drilldown/route";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const NOW = new Date();
const monthRes = resolveStatsPeriod({ range: "month" }, NOW);
const mMid = new Date((monthRes.from.getTime() + monthRes.to.getTime()) / 2);
const prevMid = new Date(
  (new Date(monthRes.period.previousFrom).getTime() + new Date(monthRes.period.previousTo).getTime()) / 2
);
type World = Awaited<ReturnType<typeof createDashboardWorld>>;
let world: World;
let salesA: SessionUser;
let salesB: SessionUser;
let finance: SessionUser;
let custAId = "";
let custBId = "";
let custBName = "";
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) throw new Error(`拒绝在非隔离库运行测试：实际 ${rows[0]?.db} != ${expectedDbName}`);
  world = await createDashboardWorld(NOW, "TSO");
  salesA = await world.addUser("SALES", "统计甲");
  salesB = await world.addUser("SALES", "统计乙");
  const fRow = await prisma.user.findFirst({ where: { employeeNo: "finance", deletedAt: null, status: "ACTIVE" } });
  if (!fRow) throw new Error("隔离库缺少 finance 账号");
  finance = { id: fRow.id, employeeNo: fRow.employeeNo, name: fRow.name, email: fRow.email ?? "", roleCode: "FINANCE", permissions: [] };
  const custA = await world.addCustomer(salesA.id, "甲公司", { district: "余杭区", town: "仓前街道", createdAt: mMid });
  const custB = await world.addCustomer(salesA.id, "乙单位", { district: "西湖区", town: null, createdAt: prevMid });
  custAId = custA.id;
  custBId = custB.id;
  custBName = custB.name;
  await prisma.customer.update({ where: { id: custA.id }, data: { scale: "LARGE" } });
  const custB2 = await world.addCustomer(salesB.id, "乙的私客", { district: "拱墅区", town: "祥符街道", createdAt: mMid });
  const a1 = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "新签A1", amount: 100000, signDate: mMid, endDate: new Date(NOW.getTime() + 60 * 86400000) });
  const a2 = await world.addContract({ customer: custB, ownerUserId: salesA.id, label: "新签A2", amount: 50000, signDate: mMid, endDate: new Date(NOW.getTime() + 60 * 86400000) });
  await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "草稿", amount: 999999, signDate: mMid, status: "DRAFT" });
  await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "迁移零元", amount: 0.01, signDate: mMid, isLegacy: true });
  const prevC = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "上月合同", amount: 40000, signDate: prevMid });
  const b1 = await world.addContract({ customer: custB2, ownerUserId: salesB.id, label: "乙新签", amount: 777777, signDate: mMid });
  const ia1 = await world.addInvoice({ contract: a1, actorId: salesA.id, label: "A1票", amount: 30000, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(NOW.getTime() - 10 * 86400000) });
  await world.addInvoice({ contract: a2, actorId: salesA.id, label: "A2票", amount: 20000, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(NOW.getTime() + 20 * 86400000) });
  await world.addInvoice({ contract: prevC, actorId: salesA.id, label: "老合同本月开票", amount: 20000, status: "ISSUED", actualIssueDate: mMid, dueDate: new Date(NOW.getTime() + 30 * 86400000) });
  await world.addInvoice({ contract: a1, actorId: salesA.id, label: "待审票", amount: 8888, status: "PENDING_FINANCE", actualIssueDate: null, dueDate: null });
  await world.addInvoice({ contract: b1, actorId: salesB.id, label: "乙票", amount: 66666, status: "ISSUED", actualIssueDate: mMid, dueDate: mMid });
  await world.addPayment({ contract: a1, actorId: salesA.id, label: "新合同回款", amount: 12000, status: "CONFIRMED", receivedAt: mMid, invoiceId: ia1.id });
  await world.addPayment({ contract: prevC, actorId: salesA.id, label: "老合同本月回款", amount: 15000, status: "CONFIRMED", receivedAt: mMid });
  await world.addPayment({ contract: prevC, actorId: salesA.id, label: "上月回款", amount: 3000, status: "CONFIRMED", receivedAt: prevMid });
  await world.addPayment({ contract: a1, actorId: salesA.id, label: "计划回款", amount: 9999, status: "PLANNED", receivedAt: mMid });
});
afterEach(() => {
  _resetRuntimePermissionsForTests();
  sessionHolder.actor = null;
});
afterAll(async () => {
  _resetRuntimePermissionsForTests();
  await world.cleanup();
  await prisma.$disconnect();
});
describe("统计分析总览精确口径与同群转化", () => {
  it("区间流量、同群转化、时点应收、区域/画像合计与新增客户全部精确", async () => {
    const s = await getStatisticsOverview(salesA, { preset: "month" }, NOW);
    expect(s.meta.scope).toBe("PERSONAL");
    expect(s.period.key).toBe("preset:month");
    expect(s.flow.contract).toMatchObject({ amount: 150000, count: 2, previousAmount: 40000, previousCount: 1, growthRate: 275 });
    expect(s.flow.invoice).toMatchObject({ amount: 70000, count: 3, negativeCount: 0 });
    expect(s.flow.payment).toMatchObject({ amount: 27000, count: 2, previousAmount: 3000, previousCount: 1, growthRate: 800 });
    expect(s.conversion).toMatchObject({
      contractCount: 2,
      contractAmount: 150000,
      invoicedAmount: 50000,
      paidAmount: 12000,
      invoiceCoverageRate: 33.33,
      paymentAchievementRate: 8,
      invoicedPaymentRatio: 24
    });
    expect(s.receivables).toMatchObject({
      overdueAmount: 18000,
      notDueAmount: 40000,
      totalOpenAmount: 58000,
      overdueRatio: 31.03,
      overdueInvoiceCount: 1
    });
    expect(s.receivables.buckets).toEqual({ "0-30": 18000, "31-60": 0, "61-90": 0, "90+": 0 });
    expect(s.customers).toEqual({ total: 2, newInRange: 1 });
    expect(s.customerProfile.byScale.reduce((acc, x) => acc + x.count, 0)).toBe(2);
    expect(s.customerProfile.byScale.map((x) => [x.label, x.count])).toEqual([["大型", 1], ["未填写", 1]]);
    expect(s.customerProfile.byType.reduce((acc, x) => acc + x.count, 0)).toBe(2);
    expect(s.breakdown.regions.length).toBe(2);
    const sumField = (k: "contractAmount" | "invoiceAmount" | "paymentAmount") => sum(s.breakdown.regions.map((r) => r[k]));
    expect(sumField("contractAmount")).toBe(150000);
    expect(sumField("invoiceAmount")).toBe(70000);
    expect(sumField("paymentAmount")).toBe(27000);
    expect(s.breakdown.regions.find((r) => r.district === "西湖区")?.town).toBeNull();
    for (const key of ["contract", "invoice", "payment"] as const) {
      const field = key === "contract" ? "contractAmount" : key === "invoice" ? "invoiceAmount" : "paymentAmount";
      expect(sum(s.breakdown.customerRankings[key].map((r) => r[field]))).toBe(s.flow[key].amount);
      expect(sum(s.trend.map((t) => t[field]))).toBe(s.flow[key].amount);
      expect(sum(s.series.map((t) => t[field]))).toBe(s.flow[key].amount);
    }
    const legacyRef = await getOverview(salesA, { from: new Date(s.period.from), to: new Date(s.period.to) });
    expect(s.overview).toEqual(legacyRef);
  });
  it("ADMIN 包含他人数据，默认区间统一为本月且客户数不被误写进新签榜", async () => {
    const adminRow = await prisma.user.findFirst({ where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE" } });
    const admin: SessionUser = { id: adminRow!.id, employeeNo: adminRow!.employeeNo, name: adminRow!.name, email: adminRow!.email ?? "", roleCode: "ADMIN", permissions: [] };
    const a = await getStatisticsOverview(admin, {}, NOW);
    expect(a.period.preset).toBe("month");
    expect(a.meta.scope).toBe("COMPANY");
    expect(a.flow.contract.amount).toBeGreaterThanOrEqual(150000 + 777777);
    expect(a.breakdown.regions.length).toBeGreaterThanOrEqual(2);
    const b = await getStatisticsOverview(salesB, { preset: "month" }, NOW);
    expect(b.customers.total).toBe(1);
    expect(b.customers.newInRange).toBe(1);
    expect(JSON.stringify(b.breakdown.customerRankings.contract)).not.toContain(custBName);
  });
});
describe("overview 路由参数校验与 drilldown 过滤对账", () => {
  it("支持 preset 与 YYYY-MM-DD，非法日期/冲突/倒序返回 400 而非 500", async () => {
    sessionHolder.actor = salesA;
    const okRes = await overviewRoute(new Request("http://localhost/api/statistics/overview?preset=month"));
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.data.period.key).toBe("preset:month");
    const aliasRes = await overviewRoute(new Request("http://localhost/api/statistics/overview?range=month"));
    expect((await aliasRes.json()).data.flow).toEqual(okBody.data.flow);
    const ymdRes = await overviewRoute(new Request("http://localhost/api/statistics/overview?from=2026-10-01&to=2026-10-31"));
    expect(ymdRes.status).toBe(200);
    const ymdBody = await ymdRes.json();
    expect(ymdBody.data.period.preset).toBe("custom");
    expect(ymdBody.data.period.from).toBe("2026-09-30T16:00:00.000Z");
    expect(ymdBody.data.period.to).toBe("2026-10-31T15:59:59.999Z");
    for (const qs of ["from=not-a-date", "from=2026-12-20&to=2026-12-01", "preset=month&range=quarter", "from=2026-13-45"]) {
      const r = await overviewRoute(new Request(`http://localhost/api/statistics/overview?${qs}`));
      expect(r.status, qs).toBe(400);
      expect((await r.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    sessionHolder.actor = null;
    expect((await overviewRoute(new Request("http://localhost/api/statistics/overview"))).status).toBe(401);
  });
  it("区域/客户筛选钻取的合计与多维分析行严格相等，非法筛选组合 400", async () => {
    sessionHolder.actor = salesA;
    const from = monthRes.from.toISOString();
    const to = NOW.toISOString();
    const sRes = await overviewRoute(new Request(`http://localhost/api/statistics/overview?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    const s = (await sRes.json()).data as StatsOverviewData;
    const qBase = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const rRegion = await drilldownRoute(new Request(`http://localhost/api/statistics/drilldown?type=contract-sign&district=${encodeURIComponent("余杭区")}&town=${encodeURIComponent("仓前街道")}&${qBase}`));
    expect(rRegion.status).toBe(200);
    const dRegion = (await rRegion.json()).data;
    const expectedRegion = s.breakdown.regions.find((r) => r.district === "余杭区" && r.town === "仓前街道")!;
    expect(dRegion.totalAmount).toBe(expectedRegion.contractAmount);
    expect(dRegion.totalCount).toBe(expectedRegion.contractCount);
    const rCust = await drilldownRoute(new Request(`http://localhost/api/statistics/drilldown?type=payment-received&customerId=${custAId}&${qBase}`));
    const dCust = (await rCust.json()).data;
    const expectedCust = s.breakdown.customerRankings.payment.find((r) => r.customerId === custAId)!;
    expect(dCust.totalAmount).toBe(expectedCust.paymentAmount);
    const rCustInv = await drilldownRoute(new Request(`http://localhost/api/statistics/drilldown?type=invoice-issued&customerId=${custBId}&${qBase}`));
    const dCustInv = (await rCustInv.json()).data;
    expect(dCustInv.totalAmount).toBe(s.breakdown.customerRankings.invoice.find((r) => r.customerId === custBId)!.invoiceAmount);
    for (const qs of [`type=receivable&customerId=${custAId}`, `type=contract-sign&customerId=${custAId}&district=x`, `type=contract-sign&from=bad-date`, `type=receivable&district=x`]) {
      const r = await drilldownRoute(new Request(`http://localhost/api/statistics/drilldown?${qs}`));
      expect(r.status, qs).toBe(400);
    }
  });
});
describe("统计分析 Excel 导出：与 API 同源、无权限拦截", () => {
  it("默认 SALES 无 STATISTICS:EXPORT 返回 403，临时授权后导出仍限定本人范围", async () => {
    sessionHolder.actor = salesA;
    const forbidden = await exportRoute(new Request("http://localhost/api/statistics/export?type=overview&preset=month"));
    expect(forbidden.status).toBe(403);
    setRuntimePermissions("SALES", ROLE_PERMISSIONS.SALES.map((p) => p.resource === "STATISTICS" ? { ...p, actions: [...p.actions, ACTION.EXPORT] } : p));
    const ok = await exportRoute(new Request(`http://localhost/api/statistics/export?type=overview&from=${encodeURIComponent(monthRes.from.toISOString())}&to=${encodeURIComponent(NOW.toISOString())}`));
    expect(ok.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await ok.arrayBuffer());
    const ws3 = wb.getWorksheet("区域分析")!;
    expect(Number(ws3.lastRow!.getCell(4).value)).toBe(150000);
    const badDate = await exportRoute(new Request("http://localhost/api/statistics/export?type=overview&from=bad-date"));
    expect(badDate.status).toBe(400);
  });
  it("FINANCE 导出 5 个 sheet，行合计与 API 完全一致且没有误导性的未回款行", async () => {
    sessionHolder.actor = finance;
    const from = monthRes.from.toISOString();
    const to = NOW.toISOString();
    const qs = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const apiRes = await overviewRoute(new Request(`http://localhost/api/statistics/overview?${qs}`));
    const api = (await apiRes.json()).data as StatsOverviewData;
    const expRes = await exportRoute(new Request(`http://localhost/api/statistics/export?type=overview&${qs}`));
    expect(expRes.status).toBe(200);
    expect(expRes.headers.get("content-type")).toContain("spreadsheetml");
    const cd = expRes.headers.get("content-disposition") ?? "";
    expect(decodeURIComponent(cd)).toContain("总览");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await expRes.arrayBuffer());
    expect(wb.worksheets.map((w) => w.name)).toEqual(["核心指标", "趋势明细", "区域分析", "客户贡献", "客户画像"]);
    const ws1 = wb.getWorksheet("核心指标")!;
    let sawContractAmount = false;
    ws1.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const name = String(row.getCell(2).value ?? "");
      expect(name).not.toContain("未回款");
      if (name === "新签合同额") {
        sawContractAmount = true;
        expect(typeof row.getCell(3).value).toBe("number");
        expect(row.getCell(3).value).toBe(api.flow.contract.amount);
      }
    });
    expect(sawContractAmount).toBe(true);
    for (const [sheetName, colOffset] of [["趋势明细", 3], ["区域分析", 3], ["客户贡献", 4]] as const) {
      const ws = wb.getWorksheet(sheetName)!;
      const last = ws.lastRow!;
      expect(Number(last.getCell(colOffset + 1).value)).toBe(api.flow.contract.amount);
      expect(Number(last.getCell(colOffset + 2).value)).toBe(api.flow.invoice.amount);
      expect(Number(last.getCell(colOffset + 3).value)).toBe(api.flow.payment.amount);
      let cSum = 0, iSum = 0, pSum = 0;
      for (let r = 2; r < last.number; r++) {
        cSum += Number(ws.getRow(r).getCell(colOffset + 1).value) || 0;
        iSum += Number(ws.getRow(r).getCell(colOffset + 2).value) || 0;
        pSum += Number(ws.getRow(r).getCell(colOffset + 3).value) || 0;
      }
      expect(Math.round(cSum * 100) / 100).toBe(api.flow.contract.amount);
      expect(Math.round(iSum * 100) / 100).toBe(api.flow.invoice.amount);
      expect(Math.round(pSum * 100) / 100).toBe(api.flow.payment.amount);
    }
  });
});
