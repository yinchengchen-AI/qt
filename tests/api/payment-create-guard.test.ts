// 回款创建校验回归
//
// 覆盖:
//   1) createPayment 拒绝 DRAFT / CLOSED 合同
//   2) createPayment 拒绝非 ISSUED 状态的发票（VOIDED / DRAFT）
//   3) createPayment 登记阶段即校验 R-11 / R-12 超额

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { createPayment } from "@/server/services/payment";
import { createInvoice, invoiceAction } from "@/server/services/invoice";
import { getContractOverview } from "@/server/services/contract";

let dbReachable = false;
const TAG = `TEST-PAY-GUARD-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createdInvoiceIds: string[] = [];
const createdContractNos: string[] = [];
const createdPaymentIds: string[] = [];
let adminUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "ADMIN" } | null = null;
let financeUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "FINANCE" } | null = null;
let testCustomerId: string | null = null;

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
    select: { id: true, employeeNo: true, name: true, email: true, role: { select: { code: true } } }
  });
  const financeRow = await prisma.user.findFirst({
    where: { role: { code: "FINANCE" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true, role: { select: { code: true } } }
  });
  if (!adminRow || !financeRow) return;
  adminUser = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email, roleCode: "ADMIN" };
  financeUser = { id: financeRow.id, employeeNo: financeRow.employeeNo, name: financeRow.name, email: financeRow.email, roleCode: "FINANCE" };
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
});

afterAll(async () => {
  if (!dbReachable) return;
  try {
    // force→CONFIRMED 会写 PAYMENT_RECEIVED 消息 (与 confirm 同路径), 一并清理
    if (createdPaymentIds.length > 0) {
      await prisma.message.deleteMany({ where: { entityKey: { in: createdPaymentIds.map((id) => `PAYMENT_RECEIVED:${id}`) } } });
      await prisma.operationLog.deleteMany({ where: { entityId: { in: createdPaymentIds } } });
      await prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } });
    }
    if (createdInvoiceIds.length > 0) {
      await prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } });
      await prisma.payment.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } });
      await prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
    }
    if (createdContractNos.length > 0) {
      await prisma.contract.deleteMany({ where: { contractNo: { in: createdContractNos } } });
    }
    if (testCustomerId) {
      await prisma.customer.delete({ where: { id: testCustomerId } });
    }
  } catch {
    // ignore
  }
  await prisma.$disconnect();
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable) return;
  if (!adminUser || !financeUser || !testCustomerId) return;
  await fn();
};

const buildAdmin = (): SessionUser => {
  if (!adminUser) throw new Error("admin not bootstrapped");
  return { id: adminUser.id, employeeNo: adminUser.employeeNo, name: adminUser.name, email: adminUser.email, roleCode: "ADMIN", permissions: [] };
};
const buildFinance = (): SessionUser => {
  if (!financeUser) throw new Error("finance not bootstrapped");
  return { id: financeUser.id, employeeNo: financeUser.employeeNo, name: financeUser.name, email: financeUser.email, roleCode: "FINANCE", permissions: [] };
};

async function mkContract(totalAmount: string, suffix: string, status: "DRAFT" | "ACTIVE" | "CLOSED" = "ACTIVE") {
  if (!adminUser || !testCustomerId) throw new Error("setup not ready");
  const no = `${TAG}-${suffix}`;
  createdContractNos.push(no);
  return prisma.contract.create({
    data: {
      contractNo: no,
      customerId: testCustomerId,
      customerName: `${TAG}-客户`,
      title: `${TAG}-title-${suffix}`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      totalAmount,
      taxRate: "0.06",
      taxAmount: "0",
      amountExcludingTax: "0",
      paymentMethod: "LUMP_SUM",
      status,
      ownerUserId: adminUser.id,
      signerId: adminUser.id,
      attachments: [] as unknown as Parameters<typeof prisma.contract.create>[0]["data"]["attachments"],
      createdById: adminUser.id,
      updatedById: adminUser.id
    }
  });
}

// 把任意字符串映射成 20 位纯数字, 避免 issue 时 invoiceNo 撞号
function digits20(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = h >>> 0;
  return u.toString().padStart(10, "0").padEnd(20, "0").slice(-20);
}

async function mkInvoice(contractId: string, amount: number, suffix: string, issue = false) {
  const inv = await createInvoice(buildAdmin(), {
    contractId,
    invoiceNo: `${TAG}-INV-${suffix}`,
    invoiceType: "VAT_SPECIAL",
    amount,
    taxRate: 0.06,
    applyDate: new Date().toISOString(),
    titleType: "COMPANY",
    titleName: `${TAG}-抬头`,
    taxNo: "91330000123456789X",
    attachments: []
  });
  if (!inv) throw new Error("createInvoice returned null");
  createdInvoiceIds.push(inv.id);
  if (issue) {
    await invoiceAction(buildFinance(), inv.id, { action: "submit" });
    await invoiceAction(buildFinance(), inv.id, { action: "issue", invoiceNo: digits20(`${TAG}-ISSUE-${suffix}`), actualIssueDate: new Date().toISOString() });
    const planned = await prisma.payment.findFirst({ where: { invoiceId: inv.id, status: "PLANNED", deletedAt: null } });
    if (planned) createdPaymentIds.push(planned.id);
  }
  return inv;
}

describe("createPayment 合同状态校验", () => {
  it("DRAFT 合同 → 拒绝", guard(async () => {
    const c = await mkContract("100.00", "DRAFT-CT", "DRAFT");
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, amount: 50, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));

  it("CLOSED 合同 → 拒绝", guard(async () => {
    const c = await mkContract("100.00", "CLOSED-CT", "CLOSED");
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, amount: 50, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));
});

describe("createPayment 发票状态校验", () => {
  it("DRAFT 发票 → 拒绝", guard(async () => {
    const c = await mkContract("100.00", "INV-DRAFT");
    const inv = await mkInvoice(c.id, 50, "DRAFT", false);
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 50, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));

  it("VOIDED 发票 → 拒绝", guard(async () => {
    const c = await mkContract("100.00", "INV-VOID");
    const inv = await mkInvoice(c.id, 50, "VOID", true);
    await invoiceAction(buildFinance(), inv.id, { action: "void", reason: "测试作废" });
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 50, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));
});

describe("createPayment 金额前置校验", () => {
  it("超发票金额 → 拒绝 (PAYMENT_OVER_INVOICE)", guard(async () => {
    const c = await mkContract("1000.00", "OVER-INV");
    const inv = await mkInvoice(c.id, 50, "OVER", true);
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 60, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.PAYMENT_OVER_INVOICE });
  }));

  it("超合同总额 → 拒绝 (PAYMENT_OVER_CONTRACT)", guard(async () => {
    const c = await mkContract("50.00", "OVER-CT");
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, amount: 60, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.PAYMENT_OVER_CONTRACT });
  }));
});

// =====================================================
// admin/财务 force 旁路 (P2-3): 用于 CLOSED 合同上补录回款
//   - 触发场景: cron 误关 / admin 误关后, 通过 reopen+force 补录
//   - 安全约束: 仅 ADMIN/FINANCE 可用; force 模式下必须填 forceReason + bankRefNo
//   - 业务校验不变: 金额仍需 ≤ 发票金额 / 合同总额; 流水号查重 (R-10)
//   - v0.26.1 语义升级: force=补录, 隐含钱已到账 → 直接落 CONFIRMED,
//     合同"已回款"口径立即包含, 不再卡在 PLANNED 等二次确认
// =====================================================
describe("createPayment admin/财务 force 旁路 (P2-3)", () => {
  it("ADMIN + force + CLOSED 合同 → 直接 CONFIRMED, remark 含 [FORCE_BACKFILL] 标记", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-OK", "CLOSED");
    const p = await createPayment(
      buildAdmin(),
      { contractId: c.id, amount: 500, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-OK", remark: "客户补打款" },
      { force: true, forceReason: "cron 误关恢复后补录" },
    );
    expect(p.contractId).toBe(c.id);
    expect(p.status).toBe("CONFIRMED");
    expect(p.bankRefNo).toBe("FORCE-REF-OK");
    expect(p.remark).toContain("[FORCE_BACKFILL:cron 误关恢复后补录]");
    expect(p.remark).toContain("客户补打款");
    // 审计真源: OperationLog 落 PAYMENT_FORCE_BACKFILL 一条 (remark 标记只是展示层冗余)
    const log = await prisma.operationLog.findFirst({
      where: { entity: "Payment", entityId: p.id, action: "PAYMENT_FORCE_BACKFILL" }
    });
    expect(log?.actorId).toBe(adminUser?.id);
    // 与 confirm 同路径: 写入 PAYMENT_RECEIVED 消息 (负责人/登记人/管理员收到回款通知)
    const msg = await prisma.message.findFirst({
      where: { entityKey: `PAYMENT_RECEIVED:${p.id}` }
    });
    expect(msg).not.toBeNull();
    // 合同 overview 的已回款口径立即包含本笔 (补录不再显示为 0)
    const overview = await getContractOverview(buildAdmin(), c.id);
    expect(overview.totals.paidAmount).toBe(500);
    createdPaymentIds.push(p.id);
  }));

  it("ADMIN + force + ACTIVE 合同 → 同样直接 CONFIRMED (force=补录语义与合同状态无关)", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-ACTIVE", "ACTIVE");
    const p = await createPayment(
      buildAdmin(),
      { contractId: c.id, amount: 200, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-ACTIVE" },
      { force: true, forceReason: "test" },
    );
    expect(p.contractId).toBe(c.id);
    expect(p.status).toBe("CONFIRMED");
    // 即使 force=true 也加 FORCE_BACKFILL 标记 (审计可追溯: 当时操作是否带 force)
    expect(p.remark ?? "").toContain("[FORCE_BACKFILL:test]");
    createdPaymentIds.push(p.id);
  }));

  it("SALES + force → 403 (非 ADMIN/FINANCE 拒绝 force)", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-SALES", "CLOSED");
    // 借用 finance 账号的身份但伪装 SALES roleCode: force 角色闸门在事务前触发,
    // 先于 assertRecordWritable, 不会打到所有权校验
    const fakeSales: SessionUser = { ...buildFinance(), roleCode: "SALES" };
    await expect(
      createPayment(
        fakeSales,
        { contractId: c.id, amount: 100, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" },
        { force: true, forceReason: "test" },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.FORBIDDEN });
  }));

  it("FINANCE + force + CLOSED 合同 → 直接 CONFIRMED (与 ADMIN 同口径)", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-FIN", "CLOSED");
    const p = await createPayment(
      buildFinance(),
      { contractId: c.id, amount: 300, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-FIN", remark: "财务补录尾款" },
      { force: true, forceReason: "完结后尾款到账" },
    );
    expect(p.contractId).toBe(c.id);
    expect(p.status).toBe("CONFIRMED");
    expect(p.bankRefNo).toBe("FORCE-REF-FIN");
    expect(p.remark).toContain("[FORCE_BACKFILL:完结后尾款到账]");
    const log = await prisma.operationLog.findFirst({
      where: { entity: "Payment", entityId: p.id, action: "PAYMENT_FORCE_BACKFILL" }
    });
    expect(log?.actorId).toBe(financeUser?.id);
    createdPaymentIds.push(p.id);
  }));

  it("force 模式缺 bankRefNo → 422 (直接确认的前提, 与 confirm 的 R-10 查重口径一致)", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-NOREF", "CLOSED");
    const err = await createPayment(
      buildAdmin(),
      { contractId: c.id, amount: 100, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" },
      { force: true, forceReason: "test" },
    ).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
    expect(String((err as Error).message)).toContain("银行流水号");
  }));

  it("force 模式 bankRefNo 与已确认回款重复 → 409 PAYMENT_DUPLICATE_REF", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-DUP", "CLOSED");
    const p1 = await createPayment(
      buildAdmin(),
      { contractId: c.id, amount: 300, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-DUP" },
      { force: true, forceReason: "第一笔" },
    );
    expect(p1.status).toBe("CONFIRMED");
    createdPaymentIds.push(p1.id);
    await expect(
      createPayment(
        buildAdmin(),
        { contractId: c.id, amount: 200, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-DUP" },
        { force: true, forceReason: "同流水号重复" },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.PAYMENT_DUPLICATE_REF });
  }));

  it("ADMIN + force + 不填 forceReason → 400", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-NONOTE", "CLOSED");
    await expect(
      createPayment(
        buildAdmin(),
        { contractId: c.id, amount: 100, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" },
        { force: true },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));

  it("ADMIN + force + DRAFT 合同 → 拒绝 (DRAFT 不在 force 旁路白名单)", guard(async () => {
    const c = await mkContract("1000.00", "FORCE-DRAFT", "DRAFT");
    await expect(
      createPayment(
        buildAdmin(),
        { contractId: c.id, amount: 100, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" },
        { force: true, forceReason: "test" },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));

  it("ADMIN + force + 超合同总额 → 仍拒 (force 不绕过金额校验)", guard(async () => {
    const c = await mkContract("50.00", "FORCE-OVER", "CLOSED");
    await expect(
      createPayment(
        buildAdmin(),
        { contractId: c.id, amount: 60, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-OVER" },
        { force: true, forceReason: "test" },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.PAYMENT_OVER_CONTRACT });
  }));

  it("ADMIN + force + 关联 VOIDED 发票 → 仍拒 (force 不绕过发票状态校验)", guard(async () => {
    // 合同必须 ACTIVE 才能开票, 但 force 旁路不绕过发票 ISSUED 校验
    const c = await mkContract("1000.00", "FORCE-INVVOID", "ACTIVE");
    const inv = await mkInvoice(c.id, 50, "VOID2", true);
    await invoiceAction(buildFinance(), inv.id, { action: "void", reason: "测试作废" });
    await expect(
      createPayment(
        buildAdmin(),
        { contractId: c.id, invoiceId: inv.id, amount: 30, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER", bankRefNo: "FORCE-REF-INVVOID" },
        { force: true, forceReason: "test" },
      ),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
  }));
});

// =====================================================
// 手工 PLANNED 堆积防呆 (P1): 创建预检把手工 PLANNED 计入累计,
// 但排除开票时系统预建的 -PLANNED 后缀记录 (否则已有预建记录的发票死锁)
// =====================================================
describe("createPayment 手工 PLANNED 堆积防呆 (P1)", () => {
  it("系统预建 PLANNED(-PLANNED 后缀) 不计入预检: 发票全额仍可手工登记", guard(async () => {
    const c = await mkContract("1000.00", "PLANNED-AUTO");
    const inv = await mkInvoice(c.id, 50, "AUTO", true); // issue 自动预建 50 的 PLANNED
    const p = await createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 50, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" });
    expect(p.status).toBe("PLANNED");
    createdPaymentIds.push(p.id);
  }));

  it("已有手工 PLANNED 时加本笔超发票额 → PAYMENT_OVER_INVOICE 且提示待确认", guard(async () => {
    const c = await mkContract("1000.00", "PLANNED-STACK");
    const inv = await mkInvoice(c.id, 50, "STACK", true);
    const p1 = await createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 30, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" });
    createdPaymentIds.push(p1.id);
    const err = await createPayment(buildAdmin(), { contractId: c.id, invoiceId: inv.id, amount: 30, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
      .then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ errorCode: ERROR_CODES.PAYMENT_OVER_INVOICE });
    expect(String((err as Error).message)).toContain("待确认");
  }));

  it("合同级: 手工 PLANNED 累计 + 本笔超合同总额 → PAYMENT_OVER_CONTRACT", guard(async () => {
    const c = await mkContract("100.00", "PLANNED-CT");
    const p1 = await createPayment(buildAdmin(), { contractId: c.id, amount: 80, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" });
    createdPaymentIds.push(p1.id);
    await expect(
      createPayment(buildAdmin(), { contractId: c.id, amount: 30, receivedAt: new Date().toISOString(), method: "BANK_TRANSFER" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.PAYMENT_OVER_CONTRACT });
  }));
});
