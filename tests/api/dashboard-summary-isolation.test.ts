import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import type { SessionUser } from "@/lib/types/session";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import { getDashboardSummary } from "@/server/services/dashboard";
import { getDashboardDrilldown } from "@/server/services/dashboard/drilldown";
import { prisma } from "@/server/db/prisma";

const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const NOW = new Date("2026-12-20T08:00:00.000Z");
const DAY = 86_400_000;

type World = Awaited<ReturnType<typeof createDashboardWorld>>;
let world: World;
let sales: SessionUser;
let expert: SessionUser;
let admin: SessionUser;
let salesCustId = "";
let expertCustId = "";
let salesContractId = "";
let expertContractId = "";
let salesInvoiceId = "";
let expertInvoiceId = "";

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试：实际 ${rows[0]?.db} != ${expectedDbName}`);
  }
  world = await createDashboardWorld(NOW, "TDI");
  sales = await world.addUser("SALES", "销售");
  expert = await world.addUser("EXPERT", "专家");
  const adminRow = await prisma.user.findFirst({ where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null } });
  if (!adminRow) throw new Error("隔离库缺少 ADMIN 种子账号");
  admin = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email ?? "", roleCode: "ADMIN", permissions: [] };

  const cs = await world.addCustomer(sales.id, "销售客户", { createdAt: NOW, town: `${world.tag}-TOWN` });
  const ce = await world.addCustomer(expert.id, "专家客户", { createdAt: NOW, town: `${world.tag}-TOWN` });
  salesCustId = cs.id;
  expertCustId = ce.id;

  const ctrS = await world.addContract({ customer: cs, ownerUserId: sales.id, label: "销售合同", amount: 11111, signDate: NOW });
  const ctrE = await world.addContract({ customer: ce, ownerUserId: expert.id, label: "专家合同", amount: 22222, signDate: NOW });
  salesContractId = ctrS.id;
  expertContractId = ctrE.id;

  const invS = await world.addInvoice({
    contract: ctrS, actorId: sales.id, label: "销售票", amount: 3333, actualIssueDate: NOW, dueDate: new Date(NOW.getTime() - 10 * DAY)
  });
  const invE = await world.addInvoice({
    contract: ctrE, actorId: expert.id, label: "专家票", amount: 4444, actualIssueDate: NOW, dueDate: new Date(NOW.getTime() - 10 * DAY)
  });
  salesInvoiceId = invS.id;
  expertInvoiceId = invE.id;
  await world.addPayment({ contract: ctrS, actorId: sales.id, label: "销售回款", amount: 1111, status: "CONFIRMED", receivedAt: NOW });
  await world.addPayment({ contract: ctrE, actorId: expert.id, label: "专家回款", amount: 2222, status: "CONFIRMED", receivedAt: NOW });
  await world.addInvoice({
    contract: ctrS, actorId: sales.id, label: "销售待审", amount: 777, status: "PENDING_FINANCE", actualIssueDate: null, dueDate: null
  });
  await world.addInvoice({
    contract: ctrE, actorId: expert.id, label: "专家待审", amount: 888, status: "PENDING_FINANCE", actualIssueDate: null, dueDate: null
  });
});

afterAll(async () => {
  await world.cleanup();
  await prisma.$disconnect();
});

describe("Dashboard 行级隔离（SALES / EXPERT 本人 vs 非受限全量）", () => {
  it("SALES 汇总与 Top/行动项只含本人 owner 数据", async () => {
    const s = await getDashboardSummary(sales, { range: "year" }, NOW);
    expect(s.meta.rowRestricted).toBe(true);
    expect(s.customers).toEqual({ total: 1, newInRange: 1 });
    expect(s.flow.contract.amount).toBe(11111);
    expect(s.flow.invoice.amount).toBe(3333);
    expect(s.flow.payment.amount).toBe(1111);
    expect(s.receivables.totalOpenAmount).toBe(3333);
    expect(s.topCustomers.byContract.every((c) => c.id === salesCustId)).toBe(true);
    expect(s.topCustomers.byContract.some((c) => c.id === expertCustId)).toBe(false);
    expect(s.actions.find((a) => a.key === "invoice-pending-review")).toMatchObject({ count: 1, amount: 777 });
  });

  it("EXPERT 同样只统计本人合同关联的发票与回款（ownerViaContract）", async () => {
    const e = await getDashboardSummary(expert, { range: "year" }, NOW);
    expect(e.meta.rowRestricted).toBe(true);
    expect(e.customers.total).toBe(1);
    expect(e.flow.contract.amount).toBe(22222);
    expect(e.flow.invoice.amount).toBe(4444);
    expect(e.flow.payment.amount).toBe(2222);
    expect(e.receivables.totalOpenAmount).toBe(4444);
  });

  it("非受限 ADMIN 包含两人数据，且 SALES/EXPERT 钻取不含彼此记录", async () => {
    const a = await getDashboardSummary(admin, { range: "year" }, NOW);
    expect(a.meta.rowRestricted).toBe(false);
    expect(a.flow.contract.amount).toBeGreaterThanOrEqual(11111 + 22222);

    const sAr = await getDashboardDrilldown(sales, { type: "receivable", bucket: "all", pageSize: 50 }, NOW);
    const sIds = sAr.items.map((i) => i.id);
    expect(sIds).toContain(salesInvoiceId);
    expect(sIds).not.toContain(expertInvoiceId);

    const eC = await getDashboardDrilldown(expert, { type: "contract-sign", range: "year", pageSize: 50 }, NOW);
    const eIds = eC.items.map((i) => i.id);
    expect(eIds).toContain(expertContractId);
    expect(eIds).not.toContain(salesContractId);
  });
});
