import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import {
  ROLE_PERMISSIONS,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions
} from "@/lib/shared/permissions";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import type { AgingBucketKey } from "@/lib/types/aging";
import type { DashboardDrilldownItem, DashboardDrilldownResult } from "@/lib/types/dashboard";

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
import { getDashboardDrilldown, type DashboardDrilldownInput } from "@/server/services/dashboard/drilldown";
import { GET as drilldownRoute } from "@/app/api/dashboard/drilldown/route";

const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const FIXED_NOW = new Date("2026-12-15T08:00:00.000Z");
const DAY = 86_400_000;

type World = Awaited<ReturnType<typeof createDashboardWorld>>;
let world: World;
let salesA: SessionUser;
let salesB: SessionUser;
let contractA1Id = "";
let otherBContractId = "";
let invFutureId = "";
let inv90Id = "";
let invPartId = "";
let invSettledId = "";
let invBId = "";
let overAContractId = "";
let renewedSourceId = "";
let expiringContractId = "";
let uninvoicedOldId = "";

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试：实际 ${rows[0]?.db} != ${expectedDbName}`);
  }
  world = await createDashboardWorld(FIXED_NOW, "TDD");
  salesA = await world.addUser("SALES", "销售甲");
  salesB = await world.addUser("SALES", "销售乙");
  const custA = await world.addCustomer(salesA.id, "甲客户", { createdAt: FIXED_NOW });
  const custB = await world.addCustomer(salesB.id, "乙客户", { createdAt: FIXED_NOW });

  const cA1 = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "正常生效", amount: 100000, signDate: FIXED_NOW, endDate: new Date(FIXED_NOW.getTime() + 30 * DAY) });
  contractA1Id = cA1.id;
  const overA = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "逾期未完结", amount: 60000, signDate: new Date(FIXED_NOW.getTime() - 40 * DAY), startDate: new Date(FIXED_NOW.getTime() - 40 * DAY), endDate: new Date(FIXED_NOW.getTime() - 5 * DAY) });
  overAContractId = overA.id;
  const renewedSource = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "已续签源合同", amount: 50000, signDate: new Date(FIXED_NOW.getTime() - 40 * DAY), startDate: new Date(FIXED_NOW.getTime() - 40 * DAY), endDate: new Date(FIXED_NOW.getTime() - 3 * DAY) });
  renewedSourceId = renewedSource.id;
  await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "续签子合同", amount: 30000, signDate: FIXED_NOW, renewedFromId: renewedSource.id });
  const expiring = await world.addContract({ customer: custA, ownerUserId: salesA.id, label: "临期合同", amount: 70000, signDate: new Date(FIXED_NOW.getTime() - 5 * DAY), startDate: new Date(FIXED_NOW.getTime() - 5 * DAY), endDate: new Date(FIXED_NOW.getTime() + 3 * DAY) });
  expiringContractId = expiring.id;
  const oldNoInv = await world.addContract({
    customer: custA, ownerUserId: salesA.id, label: "长期未开票",
    amount: 90000, signDate: new Date("2020-01-01T00:00:00.000Z"), startDate: new Date("2020-01-01T00:00:00.000Z"), endDate: new Date("2030-01-01T00:00:00.000Z")
  });
  uninvoicedOldId = oldNoInv.id;

  // 超过一页（12 份）本区间有效新签，用于分页核对
  for (let i = 0; i < 12; i++) {
    await world.addContract({
      customer: custA, ownerUserId: salesA.id, label: `批量${i}`, amount: 1000 + i, signDate: FIXED_NOW, endDate: new Date(FIXED_NOW.getTime() + 60 * DAY)
    });
  }
  const b1 = await world.addContract({ customer: custB, ownerUserId: salesB.id, label: "乙合同", amount: 888888, signDate: FIXED_NOW });
  otherBContractId = b1.id;

  const invFuture = await world.addInvoice({
    contract: cA1, actorId: salesA.id, label: "未到期", amount: 10000, actualIssueDate: new Date(FIXED_NOW.getTime() - 30 * DAY), dueDate: new Date(FIXED_NOW.getTime() + 15 * DAY)
  });
  invFutureId = invFuture.id;
  const inv90 = await world.addInvoice({
    contract: cA1, actorId: salesA.id, label: "逾期百天", amount: 8000, actualIssueDate: new Date(FIXED_NOW.getTime() - 130 * DAY), dueDate: new Date(FIXED_NOW.getTime() - 120 * DAY)
  });
  inv90Id = inv90.id;
  const invPart = await world.addInvoice({
    contract: overA, actorId: salesA.id, label: "部分回款", amount: 5000, actualIssueDate: new Date(FIXED_NOW.getTime() - 10 * DAY), dueDate: new Date(FIXED_NOW.getTime() - 10 * DAY)
  });
  invPartId = invPart.id;
  await world.addPayment({ contract: overA, actorId: salesA.id, label: "已到账", amount: 2000, status: "CONFIRMED", receivedAt: new Date(FIXED_NOW.getTime() - DAY), invoiceId: invPart.id });
  await world.addPayment({ contract: overA, actorId: salesA.id, label: "未来到账", amount: 500, status: "CONFIRMED", receivedAt: new Date(FIXED_NOW.getTime() + 60_000), invoiceId: invPart.id });

  const invSettled = await world.addInvoice({
    contract: cA1, actorId: salesA.id, label: "已结清", amount: 3000, actualIssueDate: new Date(FIXED_NOW.getTime() - 20 * DAY), dueDate: new Date(FIXED_NOW.getTime() - 20 * DAY)
  });
  invSettledId = invSettled.id;
  await world.addPayment({ contract: cA1, actorId: salesA.id, label: "结清款", amount: 3000, status: "CONFIRMED", receivedAt: new Date(FIXED_NOW.getTime() - DAY), invoiceId: invSettled.id });

  await world.addInvoice({
    contract: cA1, actorId: salesA.id, label: "异常隔离", amount: 7000, actualIssueDate: new Date(FIXED_NOW.getTime() - 40 * DAY), dueDate: new Date(FIXED_NOW.getTime() - 35 * DAY), dqCode: "PENDING_INVOICE_NO"
  });

  const invB = await world.addInvoice({
    contract: b1, actorId: salesB.id, label: "乙逾期票", amount: 66666, actualIssueDate: new Date(FIXED_NOW.getTime() - 50 * DAY), dueDate: new Date(FIXED_NOW.getTime() - 50 * DAY)
  });
  invBId = invB.id;
});

afterAll(async () => {
  _resetRuntimePermissionsForTests();
  await world.cleanup();
  await prisma.$disconnect();
});

function callService(user: SessionUser, input: DashboardDrilldownInput, page = 1, pageSize = 10): Promise<DashboardDrilldownResult> {
  return getDashboardDrilldown(user, { ...input, page, pageSize }, FIXED_NOW);
}

async function fetchAllItems(user: SessionUser, input: DashboardDrilldownInput): Promise<DashboardDrilldownItem[]> {
  const out: DashboardDrilldownItem[] = [];
  let page = 1;
  while (true) {
    const r = await callService(user, input, page, 7);
    out.push(...r.items);
    if (out.length >= r.totalCount || r.items.length === 0) break;
    page += 1;
  }
  return out;
}

describe("Dashboard 钻取与卡片同源对账", () => {
  it("全部钻取类型的未分页合计与 summary 对应字段逐一相等", async () => {
    const s = await getDashboardSummary(salesA, { range: "month" }, FIXED_NOW);
    const comparisons: Array<{ input: DashboardDrilldownInput; amount: number; count: number }> = [
      { input: { type: "contract-sign", range: "month" }, amount: s.flow.contract.amount, count: s.flow.contract.count },
      { input: { type: "invoice-issued", range: "month" }, amount: s.flow.invoice.amount, count: s.flow.invoice.count },
      { input: { type: "payment-received", range: "month" }, amount: s.flow.payment.amount, count: s.flow.payment.count },
      { input: { type: "active-contract" }, amount: s.fulfillment.activeContractAmount, count: s.fulfillment.activeContractCount },
      { input: { type: "receivable", bucket: "all" }, amount: s.receivables.totalOpenAmount, count: s.receivables.totalOpenCount },
      { input: { type: "receivable", bucket: "overdue" }, amount: s.receivables.overdueAmount, count: s.receivables.overdueInvoiceCount },
      { input: { type: "receivable", bucket: "not-due" }, amount: s.receivables.notDueAmount, count: s.receivables.notDueInvoiceCount },
      { input: { type: "receivable", bucket: "dq" }, amount: s.receivables.dataQualityExcludedAmount, count: s.receivables.dataQualityExcludedInvoiceCount }
    ];
    for (const key of ["0-30", "31-60", "61-90", "90+"] as AgingBucketKey[]) {
      comparisons.push({ input: { type: "receivable", bucket: key }, amount: s.receivables.buckets[key], count: -1 });
    }
    for (const a of s.actions) {
      if (a.key === "overdue-receivable") continue;
      comparisons.push({ input: { type: a.drilldownType }, amount: a.amount, count: a.count });
    }

    for (const c of comparisons) {
      const d = await callService(salesA, c.input);
      expect(d.totalAmount, `${c.input.type}/${c.input.bucket ?? ""} 金额`).toBe(c.amount);
      if (c.count >= 0) expect(d.totalCount, `${c.input.type}/${c.input.bucket ?? ""} 条数`).toBe(c.count);
      expect(d.scopeLabel).toBe(s.meta.scopeLabel);
      expect(d.items.every((i) => i.href.startsWith("/"))).toBe(true);
    }
  });

  it("分页遍历无重复无遗漏，且明细行累加等于未分页总额", async () => {
    const page1 = await callService(salesA, { type: "contract-sign", range: "month" }, 1, 7);
    expect(page1.items.length).toBe(7);
    const all = await fetchAllItems(salesA, { type: "contract-sign", range: "month" });
    expect(all.length).toBe(page1.totalCount);
    expect(page1.totalCount).toBeGreaterThan(10);
    expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
    const sum = all.reduce((s, i) => s.plus(i.amount), new Prisma.Decimal(0)).toDecimalPlaces(2).toNumber();
    expect(sum).toBe(page1.totalAmount);
  });

  it("未来到期不进 90+、异常隔离单列、未来回款不冲减当前未收", async () => {
    const notDue = await callService(salesA, { type: "receivable", bucket: "not-due" }, 1, 50);
    expect(notDue.items.some((i) => i.id === invFutureId)).toBe(true);

    const over90 = await callService(salesA, { type: "receivable", bucket: "90+" }, 1, 50);
    expect(over90.items.some((i) => i.id === invFutureId)).toBe(false);
    expect(over90.items.some((i) => i.id === inv90Id)).toBe(true);

    const allOverdue = await callService(salesA, { type: "receivable", bucket: "overdue" }, 1, 50);
    const partRow = allOverdue.items.find((i) => i.id === invPartId);
    expect(partRow).toBeDefined();
    expect(partRow!.amount).toBe(3000); // 5000 - 2000；未来 500 与未结清单不冲减
    expect(partRow!.faceAmount).toBe(5000);
    expect(allOverdue.items.some((i) => i.id === invSettledId)).toBe(false);
    expect(allOverdue.items.some((i) => i.id === invFutureId)).toBe(false);

    const dq = await callService(salesA, { type: "receivable", bucket: "dq" }, 1, 50);
    expect(dq.totalAmount).toBe(7000);
    expect(dq.totalCount).toBe(1);
    expect(dq.items[0]!.amount).toBe(7000);
    expect(allOverdue.items.some((i) => i.amount === 7000 && i.title.includes("异常隔离"))).toBe(false);
  });

  it("active-contract 逐行累计开票/回款求和等于履约卡总额", async () => {
    const s = await getDashboardSummary(salesA, { range: "month" }, FIXED_NOW);
    const items = await fetchAllItems(salesA, { type: "active-contract" });
    expect(items.length).toBe(s.fulfillment.activeContractCount);
    const sum = (pick: "amount" | "invoicedAmount" | "paidAmount") =>
      Math.round(items.reduce((acc, i) => acc + (i[pick] ?? 0), 0) * 100) / 100;
    expect(sum("amount")).toBe(s.fulfillment.activeContractAmount);
    expect(sum("invoicedAmount")).toBe(s.fulfillment.invoicedAmount);
    expect(sum("paidAmount")).toBe(s.fulfillment.paidAmount);
  });

  it("合同行动分类互斥，已续签源合同不进逾期/临期待办", async () => {
    const overdueIds = (await fetchAllItems(salesA, { type: "contract-overdue" })).map((i) => i.id);
    const expiringIds = (await fetchAllItems(salesA, { type: "contract-expiring" })).map((i) => i.id);
    const uninvoicedIds = (await fetchAllItems(salesA, { type: "contract-uninvoiced" })).map((i) => i.id);

    expect(overdueIds).toContain(overAContractId);
    expect(uninvoicedIds).toContain(uninvoicedOldId);
    expect(expiringIds).toContain(expiringContractId);
    expect(overdueIds).not.toContain(renewedSourceId);
    expect(expiringIds).not.toContain(renewedSourceId);
    expect(overdueIds).not.toContain(uninvoicedOldId);
    expect(uninvoicedIds).not.toContain(expiringContractId);

    const sets = [overdueIds, expiringIds, uninvoicedIds];
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const overlap = sets[i]!.filter((id) => sets[j]!.includes(id));
        expect(overlap).toEqual([]);
      }
    }
  });

  it("行级隔离与逐资源权限：SALES 钻取不含他人单据，缺资源 READ 返回 403", async () => {
    sessionHolder.actor = salesA;
    // 路由走真实当前时间, range=month 会随跨月/跨年漂移; 用覆盖 FIXED_NOW 的显式区间, 保持用例与时间无关
    const res = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=contract-sign&from=2026-12-01&to=2026-12-31&pageSize=50"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.data.items.map((i: { id: string }) => i.id);
    expect(ids).not.toContain(otherBContractId);
    expect(ids).toContain(contractA1Id);

    const arRes = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=receivable&bucket=all&pageSize=50"));
    const arBody = await arRes.json();
    expect(arBody.data.items.map((i: { id: string }) => i.id)).not.toContain(invBId);

    // 非应收类型传 bucket -> 400；分页越界 -> 400；未登录 -> 401
    const badBucket = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=contract-sign&bucket=90%2B"));
    expect(badBucket.status).toBe(400);
    expect((await badBucket.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    const badPage = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=contract-sign&page=0"));
    expect(badPage.status).toBe(400);
    sessionHolder.actor = null;
    expect((await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=contract-sign"))).status).toBe(401);

    setRuntimePermissions("SALES", ROLE_PERMISSIONS.SALES.filter((p) => p.resource !== "CONTRACT"));
    sessionHolder.actor = salesA;
    const noContract = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=active-contract"));
    expect(noContract.status).toBe(403);
    const paymentOk = await drilldownRoute(new Request("http://localhost/api/dashboard/drilldown?type=payment-received&range=month"));
    expect(paymentOk.status).toBe(200);
    _resetRuntimePermissionsForTests();
  });
});
