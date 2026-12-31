import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import type { SessionUser } from "@/lib/types/session";
import {
  getAgingByCustomer,
  getAgingByOwner,
  getAnnualAgingAt,
  getInvoiceAging,
  getInvoiceAgingBuckets,
  getReceivablePositionDetail
} from "@/server/services/statistics";
import { getDashboardDrilldown } from "@/server/services/dashboard/drilldown";
import { createDashboardWorld } from "@/tests/fixtures/dashboard-business";
import { prisma } from "@/server/db/prisma";

const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const DAY = 86_400_000;
let AS_OF: Date;
type World = Awaited<ReturnType<typeof createDashboardWorld>>;
let world: World;
let owner: SessionUser;
let customerId = "";
let futDueId = "";
let partInvoiceId = "";
let issueVsDueId = "";
let dqFutureId = "";

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试：实际 ${rows[0]?.db} != ${expectedDbName}`);
  }
  AS_OF = new Date();
  world = await createDashboardWorld(AS_OF, "TAGB");
  owner = await world.addUser("SALES", "账龄负责人");
  const cust = await world.addCustomer(owner.id, "账龄客户");
  customerId = cust.id;
  const ctr = await world.addContract({
    customer: cust, ownerUserId: owner.id, label: "账龄合同", amount: 100000,
    signDate: new Date(AS_OF.getTime() - 200 * DAY), startDate: new Date(AS_OF.getTime() - 200 * DAY)
  });

  const futDue = await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "未来到期",
    amount: 10000, actualIssueDate: new Date(AS_OF.getTime() - 30 * DAY), dueDate: new Date(AS_OF.getTime() + 20 * DAY)
  });
  futDueId = futDue.id;
  await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "逾期120天",
    amount: 5000, actualIssueDate: new Date(AS_OF.getTime() - 130 * DAY), dueDate: new Date(AS_OF.getTime() - 120 * DAY)
  });
  const part = await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "部分回款",
    amount: 2000, actualIssueDate: new Date(AS_OF.getTime() - 20 * DAY), dueDate: new Date(AS_OF.getTime() - 10 * DAY)
  });
  partInvoiceId = part.id;
  await world.addPayment({ contract: ctr, actorId: owner.id, label: "正常回款", amount: 1500, status: "CONFIRMED", receivedAt: new Date(AS_OF.getTime() - DAY), invoiceId: part.id });
  await world.addPayment({ contract: ctr, actorId: owner.id, label: "未来回款", amount: 300, status: "CONFIRMED", receivedAt: new Date(AS_OF.getTime() + 3600_000), invoiceId: part.id });
  await world.addPayment({ contract: ctr, actorId: owner.id, label: "计划回款", amount: 400, status: "PLANNED", receivedAt: new Date(AS_OF.getTime() - DAY), invoiceId: part.id });
  await world.addPayment({ contract: ctr, actorId: owner.id, label: "已退款", amount: 400, status: "REFUNDED", receivedAt: new Date(AS_OF.getTime() - DAY), invoiceId: part.id });

  await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "无到期回退开票",
    amount: 800, actualIssueDate: new Date(AS_OF.getTime() - 45 * DAY), dueDate: null
  });
  const ivd = await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "开票60到期20",
    amount: 1200, actualIssueDate: new Date(AS_OF.getTime() - 60 * DAY), dueDate: new Date(AS_OF.getTime() - 20 * DAY)
  });
  issueVsDueId = ivd.id;
  await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "已到期隔离",
    amount: 700, actualIssueDate: new Date(AS_OF.getTime() - 50 * DAY), dueDate: new Date(AS_OF.getTime() - 40 * DAY), dqCode: "PENDING_INVOICE_NO"
  });
  const dqFut = await world.addInvoice({
    contract: ctr, actorId: owner.id, label: "未到期隔离",
    amount: 900, actualIssueDate: new Date(AS_OF.getTime() - 10 * DAY), dueDate: new Date(AS_OF.getTime() + 25 * DAY), dqCode: "NO_INVOICE_REQUIRED"
  });
  dqFutureId = dqFut.id;
});

afterAll(async () => {
  await world.cleanup();
  await prisma.$disconnect();
});

describe("共享实时账龄口径修复回归", () => {
  it("未来到期不进 90+，未来回款不提前冲减，due 四桶精确且轻量桶同源", async () => {
    const report = await getInvoiceAging(owner, { basis: "due", asOf: AS_OF, pageSize: 200 });
    expect(report.buckets).toEqual({ "0-30": 1700, "31-60": 800, "61-90": 0, "90+": 5000 });
    expect(report.rows.find((r) => r.invoiceId === futDueId)).toBeUndefined();
    expect(report.rows.find((r) => r.invoiceId === partInvoiceId)).toMatchObject({ remaining: 500, daysOverdue: 10, bucket: "0-30" });
    expect(report.rows.every((r) => r.daysOverdue >= 0)).toBe(true);

    const lightweight = await getInvoiceAgingBuckets(owner);
    expect(lightweight).toEqual(report.buckets);
    expect(lightweight["90+"]).toBe(5000);
  });

  it("position 三类互斥完备（含未到期 DQ 不丢失），且不受分页/桶/minAmount 参数影响", async () => {
    const base = await getInvoiceAging(owner, { basis: "due", asOf: AS_OF, pageSize: 200 });
    const p = base.position;
    expect(p.overdueAmount).toBe(7500);
    expect(p.overdueInvoiceCount).toBe(4);
    expect(p.notDueAmount).toBe(10000);
    expect(p.notDueInvoiceCount).toBe(1);
    expect(p.dataQualityExcludedAmount).toBe(1600);
    expect(p.dataQualityExcludedInvoiceCount).toBe(2);
    expect(p.totalOpenAmount).toBe(19100);
    expect(p.totalOpenCount).toBe(7);
    expect(p.overdueRatio).toBe(39.27);
    expect(p.over90ShareOfOverdue).toBe(66.67);
    expect(p.overdueAmount + p.notDueAmount + p.dataQualityExcludedAmount).toBe(p.totalOpenAmount);
    expect(base.summary.dataQualityExcludedAmount).toBe(700);
    expect(base.summary.dataQualityExcludedInvoiceCount).toBe(1);

    const filtered = await getInvoiceAging(owner, {
      basis: "due", asOf: AS_OF, buckets: ["90+"], minAmount: 999999, page: 2, pageSize: 1
    });
    expect(filtered.buckets).toEqual({ "0-30": 0, "31-60": 0, "61-90": 0, "90+": 0 });
    expect(filtered.position).toEqual(p);

    const detail = await getReceivablePositionDetail(owner, AS_OF);
    const sumEntries = detail.entries.reduce((s, e) => s.plus(e.remaining), new Prisma.Decimal(0)).toDecimalPlaces(2).toNumber();
    expect(sumEntries).toBe(p.totalOpenAmount);

    const dAll = await getDashboardDrilldown(owner, { type: "receivable", bucket: "all" }, AS_OF);
    const dNotDue = await getDashboardDrilldown(owner, { type: "receivable", bucket: "not-due" }, AS_OF);
    const dDq = await getDashboardDrilldown(owner, { type: "receivable", bucket: "dq" }, AS_OF);
    expect(dAll.totalAmount).toBe(19100);
    expect(dAll.totalCount).toBe(7);
    expect(dNotDue.totalAmount).toBe(10000);
    expect(dDq.totalAmount).toBe(1600);
    expect(dNotDue.items.map((i) => i.id)).not.toContain(dqFutureId);
    expect(dDq.items.map((i) => i.id)).toEqual(expect.arrayContaining([dqFutureId]));
  });

  it("issue 与 due 基准切换准确，年度口径与客户/负责人维度合计一致", async () => {
    const issueReport = await getInvoiceAging(owner, { basis: "issue", asOf: AS_OF, pageSize: 200 });
    expect(issueReport.buckets).toEqual({ "0-30": 10500, "31-60": 2000, "61-90": 0, "90+": 5000 });
    expect(issueReport.rows.find((r) => r.invoiceId === issueVsDueId)?.bucket).toBe("31-60");
    expect(issueReport.position.notDueAmount).toBe(10000);
    expect(issueReport.position.buckets["0-30"]).toBe(1700);

    const annual = await getAnnualAgingAt(owner, AS_OF);
    expect(annual.buckets).toEqual({ "0-30": 1700, "31-60": 800, "61-90": 0, "90+": 5000 });
    expect(annual.totalReceivable).toBe(7500);
    expect(annual.dataQualityExcludedAmount).toBe(700);

    const byCust = (await getAgingByCustomer(owner, { basis: "due", limit: 100, asOf: AS_OF })).find((r) => r.key === customerId);
    expect(byCust).toBeDefined();
    expect(byCust!.totalReceivable).toBe(7500);
    expect(byCust!.bucket90).toBe(5000);
    expect(byCust!.invoiceCount).toBe(4);

    const byOwner = (await getAgingByOwner(owner, { basis: "due", limit: 100, asOf: AS_OF })).find((r) => r.key === owner.id);
    expect(byOwner).toBeDefined();
    expect(byOwner!.totalReceivable).toBe(7500);
    expect(byOwner!.bucket90).toBe(5000);
  });
});
