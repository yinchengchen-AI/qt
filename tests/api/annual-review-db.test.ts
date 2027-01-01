import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import {
  clearRuntimePermissions,
  ROLE_PERMISSIONS,
  setRuntimePermissions
} from "@/lib/shared/permissions";
import type { RoleCode } from "@/lib/types/enums";
import type { SessionUser } from "@/lib/types/session";
import {
  getAnnualReviewPrompt,
  updateAnnualReviewUserState
} from "@/server/services/annual-review/prompt";
import {
  _clearAnnualReviewCacheForTests,
  getAnnualReviewData
} from "@/server/services/annual-review/service";
const JAN_2027 = new Date("2027-01-15T04:00:00.000Z"); // 2027-01-15 12:00 东八区，回顾 2026
const createdUserIds: string[] = [];
const createdCustomerIds: string[] = [];
const createdContractIds: string[] = [];
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];
let dbReady = false;
let seq = 0;
function nextTag(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}
async function createTestUser(roleCode: RoleCode, label: string, sessionVersion = 1): Promise<SessionUser> {
  const role = await prisma.role.findFirstOrThrow({ where: { code: roleCode } });
  const suffix = nextTag(roleCode);
  const row = await prisma.user.create({
    data: {
      employeeNo: suffix,
      email: `${suffix.toLowerCase()}@annual-review.test`,
      name: label,
      passwordHash: "$2b$10$annualreviewtesthashplaceholder00000000000000000000000000000",
      roleId: role.id,
      status: "ACTIVE",
      isSystem: false,
      sessionVersion
    }
  });
  createdUserIds.push(row.id);
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    name: row.name,
    email: row.email,
    roleCode,
    permissions: ROLE_PERMISSIONS[roleCode],
    sessionVersion
  };
}
const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReady) throw new Error("隔离测试库未就绪");
  await fn();
};
beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
  await prisma.annualReviewUserState.findFirst({ take: 1 });
  dbReady = true;
});
afterAll(async () => {
  _clearAnnualReviewCacheForTests();
  clearRuntimePermissions("OPS");
  clearRuntimePermissions("FINANCE");
  if (createdPaymentIds.length > 0 || createdInvoiceIds.length > 0) {
    await prisma.paymentAllocation.deleteMany({
      where: {
        OR: [
          { paymentId: { in: createdPaymentIds } },
          { invoiceId: { in: createdInvoiceIds } }
        ]
      }
    });
  }
  if (createdPaymentIds.length > 0) await prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } });
  if (createdInvoiceIds.length > 0) await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
  if (createdContractIds.length > 0) await prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } });
  if (createdCustomerIds.length > 0) await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
  if (createdUserIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});
describe("AnnualReview 提示与状态真实 PG 集成", () => {
  it("同一登录会话只提醒一次，新 sessionVersion 再提醒一次", guard(async () => {
    const u = await createTestUser("SALES", "ARV用户A", 10);
    const first = await getAnnualReviewPrompt(u, JAN_2027);
    expect(first).toMatchObject({ reviewYear: 2026, inWindow: true, canView: true, shouldPrompt: true });
    expect(first.state.completedAt).toBeNull();
    const secondSameSession = await getAnnualReviewPrompt(u, JAN_2027);
    expect(secondSameSession.shouldPrompt).toBe(false);
    const refreshedBrowser = await getAnnualReviewPrompt({ ...u, sessionVersion: 10 }, JAN_2027);
    expect(refreshedBrowser.shouldPrompt).toBe(false);
    const nextLogin = await getAnnualReviewPrompt({ ...u, sessionVersion: 11 }, JAN_2027);
    expect(nextLogin.shouldPrompt).toBe(true);
  }));
  it("并发首次建档与并发更新会话版本各只放行一次提醒（无重复弹窗）", guard(async () => {
    const fresh = await createTestUser("SALES", "ARV并发用户1", 77);
    const firstWave = await Promise.all(
      Array.from({ length: 12 }, () => getAnnualReviewPrompt(fresh, JAN_2027))
    );
    expect(firstWave.filter((r) => r.shouldPrompt)).toHaveLength(1);
    // 已有上一会话提示记录的行，再并发 12 个新会话请求（走 updateMany 行锁分支）
    const existing = await createTestUser("SALES", "ARV并发用户2", 1);
    await getAnnualReviewPrompt(existing, JAN_2027);
    const secondWave = await Promise.all(
      Array.from({ length: 12 }, () => getAnnualReviewPrompt({ ...existing, sessionVersion: 2 }, JAN_2027))
    );
    expect(secondWave.filter((r) => r.shouldPrompt)).toHaveLength(1);
  }));
  it("start/complete/optOut 只记首次时间戳，按 reviewYear 隔离且不影响下一年度", guard(async () => {
    const u = await createTestUser("ADMIN", "ARV生命周期用户", 1);
    const t1 = new Date("2027-01-10T02:00:00.000Z");
    const t2 = new Date("2027-01-12T02:00:00.000Z");
    const s1 = await updateAnnualReviewUserState(u, 2026, "start", t1);
    const s2 = await updateAnnualReviewUserState(u, 2026, "start", t2);
    expect(s2.state.startedAt).toBe(s1.state.startedAt);
    const o1 = await updateAnnualReviewUserState(u, 2026, "optOut", t1);
    const o2 = await updateAnnualReviewUserState(u, 2026, "optOut", t2);
    expect(o2.state.optOut).toBe(true);
    expect(o1.state).toEqual(o2.state); // optOut 幂等且 optedOutAt 不后移
    expect((await getAnnualReviewPrompt({ ...u, sessionVersion: 5 }, JAN_2027)).shouldPrompt).toBe(false);
    // 下一年度（2028 年 1 月回顾 2027）自动重新开始
    const nextYear = await getAnnualReviewPrompt({ ...u, sessionVersion: 5 }, new Date("2028-01-15T04:00:00.000Z"));
    expect(nextYear).toMatchObject({ reviewYear: 2027, inWindow: true, shouldPrompt: true });
    expect(nextYear.state).toEqual({ startedAt: null, completedAt: null, optOut: false });
  }));
  it("complete 后任何新会话都不再自动提醒，中途 start 不算完成，用户之间互不影响", guard(async () => {
    const u1 = await createTestUser("FINANCE", "ARV完成用户1", 1);
    const u2 = await createTestUser("FINANCE", "ARV完成用户2", 1);
    await updateAnnualReviewUserState(u1, 2026, "start", JAN_2027);
    expect((await getAnnualReviewPrompt({ ...u1, sessionVersion: 2 }, JAN_2027)).shouldPrompt).toBe(true);
    const done = await updateAnnualReviewUserState(u1, 2026, "complete", JAN_2027);
    expect(done.state.completedAt).not.toBeNull();
    expect((await getAnnualReviewPrompt({ ...u1, sessionVersion: 3 }, JAN_2027)).shouldPrompt).toBe(false);
    const afterStartAgain = await updateAnnualReviewUserState(u1, 2026, "start", new Date("2027-01-20T00:00:00Z"));
    expect(afterStartAgain.state.completedAt).toBe(done.state.completedAt);
    expect((await getAnnualReviewPrompt({ ...u2, sessionVersion: 1 }, JAN_2027)).shouldPrompt).toBe(true);
  }));
  it("无 STATISTICS.READ 或窗口外不提示且不写入状态行", guard(async () => {
    const ops = await createTestUser("OPS", "ARV行政无统计权限用户", 1);
    setRuntimePermissions("OPS", [{ resource: "USER" as never, actions: ["READ"] }]);
    try {
      const noPerm = await getAnnualReviewPrompt(ops, JAN_2027);
      expect(noPerm.canView).toBe(false);
      expect(noPerm.shouldPrompt).toBe(false);
      expect(noPerm.showMenuEntry).toBe(false);
    } finally {
      clearRuntimePermissions("OPS");
    }
    const outside = await getAnnualReviewPrompt(ops, new Date("2027-02-01T00:00:00+08:00"));
    expect(outside.inWindow).toBe(false);
    expect(outside.shouldPrompt).toBe(false);
    const rows = await prisma.annualReviewUserState.count({ where: { userId: ops.id } });
    expect(rows).toBe(0);
  }));
});
describe("AnnualReview 公司全量数据、权限分级与历史口径真实 PG 集成", () => {
  it("SALES 看公司汇总但无实名榜与姓名泄漏；首签抗迁移；分摊优先级与 confirmedAt 年末 cutoff 精确生效", guard(async () => {
    const ownerName = `ARV负责人张三${seq + 100}`;
    const custOldName = `ARV私密老客户全称${seq + 101}`;
    const custNewName = `ARV私密新客户全称${seq + 102}`;
    const custShort = `ARV新客简称${seq + 103}`;
    const admin1 = await createTestUser("ADMIN", "ARV管理甲", 1);
    const admin2 = await createTestUser("ADMIN", "ARV管理乙", 1);
    const salesViewer = await createTestUser("SALES", "ARV受限浏览者", 1);
    const owner = await createTestUser("SALES", ownerName, 1);
    const now = new Date("2027-01-15T08:00:00.000Z");
    const year = 2026;
    _clearAnnualReviewCacheForTests();
    const baselineAdmin = await getAnnualReviewData(admin1, year, now);
    const baselineSales = await getAnnualReviewData(salesViewer, year, now);
    expect(baselineAdmin.kpis.contractAmount).toBe(baselineSales.kpis.contractAmount);

    const mkCustomer = async (name: string, shortName: string | null, district: string, createdAt: Date) => {
      const suffix = nextTag("c");
      const c = await prisma.customer.create({
        data: {
          code: `ARV-CODE-${suffix}`,
          name,
          shortName,
          customerType: "ENTERPRISE",
          province: "浙江省",
          city: "杭州市",
          district,
          contactPhone: "13800000000",
          ownerUserId: owner.id,
          createdById: owner.id,
          updatedById: owner.id,
          createdAt
        }
      });
      createdCustomerIds.push(c.id);
      return c;
    };
    const cOld = await mkCustomer(custOldName, null, "余杭区", new Date("2026-06-20T08:00:00Z")); // 像迁移补录的 2026 createdAt
    const cNew = await mkCustomer(custNewName, custShort, "临平区", new Date("2027-01-03T08:00:00Z"));

    const mkContract = async (customerId: string, customerName: string, signDate: Date, amount: string, status: string) => {
      const no = `ARV-CONTRACT-${nextTag("no")}`;
      const dec = new Prisma.Decimal(amount);
      const c = await prisma.contract.create({
        data: {
          contractNo: no,
          customerId,
          customerName,
          title: `${customerName}安全服务合同`,
          serviceType: "LEGACY-2",
          signDate,
          startDate: signDate,
          endDate: new Date(signDate.getTime() + 180 * 86_400_000),
          totalAmount: dec,
          taxRate: new Prisma.Decimal("0.06"),
          taxAmount: new Prisma.Decimal(0),
          amountExcludingTax: dec,
          paymentMethod: "BY_PHASE",
          status,
          ownerUserId: owner.id,
          signerId: owner.id,
          attachments: [],
          createdById: owner.id,
          updatedById: owner.id
        }
      });
      createdContractIds.push(c.id);
      return c;
    };
    // cOld 在 2020 已有有效合同 -> 2026 不是首签；另放 1 个 DRAFT 草稿 2026 应被排除
    await mkContract(cOld.id, cOld.name, new Date("2020-05-01T00:00:00+08:00"), "10000.00", "CLOSED");
    await mkContract(cOld.id, cOld.name, new Date("2026-03-01T10:00:00+08:00"), "123456.78", "ACTIVE");
    const cNew2026 = await mkContract(cNew.id, cNew.name, new Date("2026-09-01T10:00:00+08:00"), "987654321.00", "ACTIVE");
    await mkContract(cNew.id, cNew.name, new Date("2026-02-01T10:00:00+08:00"), "555555.00", "DRAFT");

    const mkInvoice = async (contractId: string, customerId: string, customerName: string, amount: string, issueIso: string, dueIso: string) => {
      const no = `ARV-INV-${nextTag("i")}`;
      const dec = new Prisma.Decimal(amount);
      const inv = await prisma.invoice.create({
        data: {
          invoiceNo: no,
          applicationNo: no,
          contractId,
          customerId,
          customerName,
          invoiceType: "VAT_SPECIAL",
          amount: dec,
          taxRate: new Prisma.Decimal("0.06"),
          taxAmount: new Prisma.Decimal(0),
          amountExcludingTax: dec,
          applyDate: new Date(`${issueIso}T00:00:00+08:00`),
          actualIssueDate: new Date(`${issueIso}T00:00:00+08:00`),
          dueDate: new Date(`${dueIso}T00:00:00+08:00`),
          titleType: "COMPANY",
          titleName: customerName,
          status: "ISSUED",
          applicantUserId: owner.id,
          createdById: owner.id,
          updatedById: owner.id
        }
      });
      createdInvoiceIds.push(inv.id);
      return inv;
    };
    const inv1 = await mkInvoice(cNew2026.id, cNew.id, cNew.name, "100000.00", "2026-05-01", "2026-06-01");
    const inv2 = await mkInvoice(cNew2026.id, cNew.id, cNew.name, "60000.00", "2026-05-02", "2026-06-02");
    await mkInvoice(cNew2026.id, cNew.id, cNew.name, "77777.00", "2026-12-25", "2027-01-24"); // 年末未到期，不进逾期

    const mkPayment = async (contractId: string, customerId: string, invoiceId: string | null, amount: string, receivedIso: string, confirmedIso: string | null, status: string) => {
      const p = await prisma.payment.create({
        data: {
          paymentNo: `ARV-PAY-${nextTag("p")}`,
          customerId,
          contractId,
          invoiceId,
          amount: new Prisma.Decimal(amount),
          receivedAt: new Date(`${receivedIso}T12:00:00+08:00`),
          confirmedAt: confirmedIso ? new Date(`${confirmedIso}T12:00:00+08:00`) : null,
          method: "BANK_TRANSFER",
          status,
          recorderUserId: owner.id,
          createdById: owner.id,
          updatedById: owner.id
        }
      });
      createdPaymentIds.push(p.id);
      return p;
    };
    // P1 invoiceId 挂 inv1，但分摊行把 4 万全分给 inv2 -> 有分摊时 invoiceId 必须被忽略
    const p1 = await mkPayment(cNew2026.id, cNew.id, inv1.id, "40000.00", "2026-08-01", "2026-08-01", "CONFIRMED");
    await prisma.paymentAllocation.create({
      data: { paymentId: p1.id, invoiceId: inv2.id, amount: new Prisma.Decimal("40000.00") }
    });
    // P2 receivedAt 在 2026 年末前、首次 confirmedAt 在 2027-01-05 -> 2026-12-31 历史已收 cutoff 不应扣它
    await mkPayment(cNew2026.id, cNew.id, inv1.id, "20000.00", "2026-12-30", "2027-01-05", "CONFIRMED");
    // PLANNED 计划回款不进实收流量也不抵减账龄
    await mkPayment(cNew2026.id, cNew.id, inv1.id, "99999.00", "2026-09-01", null, "PLANNED");

    _clearAnnualReviewCacheForTests();
    const afterAdmin = await getAnnualReviewData(admin1, year, now);
    _clearAnnualReviewCacheForTests();
    const afterSales = await getAnnualReviewData(salesViewer, year, now);
    _clearAnnualReviewCacheForTests();
    const afterAdmin2 = await getAnnualReviewData(admin2, year, now); // 命中 admin 缓存但 viewer 必须各自独立

    const expectedContractDelta = 123456.78 + 987654321.0;
    expect(Number((afterAdmin.kpis.contractAmount - baselineAdmin.kpis.contractAmount).toFixed(2))).toBeCloseTo(expectedContractDelta, 2);
    expect(afterAdmin.kpis.contractCount - baselineAdmin.kpis.contractCount).toBe(2); // DRAFT 与 2020 合同不计，2026 ACTIVE 共 2 份
    // SALES 看到的公司全量流量与 ADMIN 完全一致
    expect(afterSales.kpis).toEqual(afterAdmin.kpis);
    expect(afterSales.series).toEqual(afterAdmin.series);
    expect(Number((afterSales.kpis.contractAmount - baselineSales.kpis.contractAmount).toFixed(2))).toBeCloseTo(expectedContractDelta, 2);

    // 客户：成交 +2（cOld, cNew 都是新建客户），首签只 +1（只有 cNew；cOld 虽有 2026 createdAt 但 2020 已签约）
    expect(afterAdmin.customers.activeCount - baselineAdmin.customers.activeCount).toBe(2);
    expect(afterAdmin.customers.firstSignCount - baselineAdmin.customers.firstSignCount).toBe(1);

    // 年末逾期：inv1 100000（P1 分摊给 inv2 不扣 inv1，P2 在 cutoff 后才 confirmed 也不扣）+ inv2 60000-40000=20000 = +120000；未到期与 PLANNED 不计
    expect(Number((afterAdmin.aging.totalOverdueAmount - baselineAdmin.aging.totalOverdueAmount).toFixed(2))).toBe(120000);
    expect(afterAdmin.aging.overdueInvoiceCount - baselineAdmin.aging.overdueInvoiceCount).toBe(2);

    // 实名榜单分级与缓存隔离
    expect(afterAdmin.topCustomers?.[0]?.name).toBe(custShort);
    expect(afterAdmin.teams.topOwners?.[0]?.name).toBe(ownerName);
    expect(afterAdmin2.viewer).toEqual({ name: admin2.name, canSeeNamedRankings: true });
    expect(afterSales.viewer).toEqual({ name: salesViewer.name, canSeeNamedRankings: false });
    expect(afterSales.topCustomers).toBeNull();
    expect(afterSales.teams.topOwners).toBeNull();
    const salesJson = JSON.stringify(afterSales);
    for (const forbidden of [custOldName, custNewName, custShort, ownerName]) {
      expect(salesJson).not.toContain(forbidden);
    }

    // 年份边界与服务权限硬门
    await expect(getAnnualReviewData(admin1, 2027, now)).rejects.toMatchObject({ status: 400 });
    setRuntimePermissions("FINANCE", []);
    try {
      const finUser = { ...admin1, roleCode: "FINANCE" as RoleCode };
      await expect(getAnnualReviewData(finUser, 2026, now)).rejects.toMatchObject({ status: 403 });
    } finally {
      clearRuntimePermissions("FINANCE");
    }
  }), 30_000);
});
