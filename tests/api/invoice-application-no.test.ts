// Task 1 (2A): 发票申请单号 applicationNo / 正式号 invoiceNo 分离 + 专票资料门行为回归
//
// 覆盖:
//   1) createInvoice 自动生成 QT-INV-YYYY-#### 申请单号 (序号年/月取自东八区 businessDateParts, 全表唯一)
//   2) invoiceNo 创建期可省略 (落 null), 多张 null 草稿共存; 显式传 invoiceNo 向后兼容 (trim 后写入)
//   3) 正式号部分唯一: 软删行继续占号, create/issue 撞号友好 422 而非 500
//   4) issue 空正式号 422; 票面已存 invoiceNo 时 issue 沿用; 提供的正式号 trim 后写入
//   5) 专票资料门: submit/resubmit/issue 校验 15/17/18/20 位字母数字税号 + 拦截 PERSONAL 抬头 (普票不受阻)
//   6) 红冲: redInvoiceNo 优先, fallback input.invoiceNo, 再 fallback RED-<applicationNo>-<ts>; 红冲票有自己的 applicationNo
//   7) updateInvoice 忽略 invoiceNo/applicationNo
//   8) 驳回通知与全局搜索: invoiceNo=null 时展示 applicationNo, 不出现 "null"/"undefined"
//
// 序号东八区年界用 vi.useFakeTimers({ toFake: ["Date"] }) 伪造真实时钟验证
// (UTC 2026-12-31 16:30 = 东八区 2027-01-01), 不 mock businessDateParts 本身。
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀, 跑完自清理.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { nextBusinessNo } from "@/server/db/sequence";
import { createInvoice, updateInvoice, getInvoice, invoiceAction } from "@/server/services/invoice";
import { searchAll } from "@/server/services/search";
import { getContractOverview } from "@/server/services/contract/overview";

let dbReachable = false;
const TAG = `TEST-INV-APPNO-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const testStart = new Date();
const createdInvoiceIds: string[] = [];
const createdContractNos: string[] = [];
const createdContractIds: string[] = [];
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
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  const financeRow = await prisma.user.findFirst({
    where: { role: { code: "FINANCE" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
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
  // 多步独立清理: 任一步失败不跳过后续, 全部跑完后统一抛 AggregateError (不吞错)
  const errors: unknown[] = [];
  const step = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      errors.push(e);
    }
  };
  const allEntityIds = [...createdInvoiceIds, ...createdContractIds, ...createdPaymentIds, ...(testCustomerId ? [testCustomerId] : [])];
  await step(() => createdPaymentIds.length > 0
    ? prisma.payment.deleteMany({ where: { id: { in: createdPaymentIds } } })
    : Promise.resolve());
  // 先清自身产生的 OperationLog (audit diff 含 TAG 值; 按收集的 entityId 精确清理)
  await step(() => allEntityIds.length > 0
    ? prisma.operationLog.deleteMany({ where: { entityId: { in: allEntityIds } } })
    : Promise.resolve());
  await step(() => createdInvoiceIds.length > 0
    ? prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } })
    : Promise.resolve());
  await step(() => createdInvoiceIds.length > 0
    ? prisma.payment.deleteMany({ where: { invoiceId: { in: createdInvoiceIds } } })
    : Promise.resolve());
  // 硬删覆盖软删行 (软删占号用例产生的 deletedAt 行也一并清除)
  await step(() => createdInvoiceIds.length > 0
    ? prisma.invoice.deleteMany({ where: { id: { in: createdInvoiceIds } } })
    : Promise.resolve());
  await step(() => createdContractNos.length > 0
    ? prisma.contract.deleteMany({ where: { contractNo: { in: createdContractNos } } })
    : Promise.resolve());
  await step(async () => {
    if (!adminUser) return;
    await prisma.message.deleteMany({
      where: {
        receiverUserId: adminUser.id,
        type: { in: ["INVOICE_ISSUED", "INVOICE_REJECTED"] },
        createdAt: { gte: testStart }
      }
    });
  });
  await step(async () => {
    if (testCustomerId) await prisma.customer.delete({ where: { id: testCustomerId } });
  });
  await prisma.$disconnect();
  if (errors.length > 0) {
    throw new AggregateError(errors, `afterAll 清理失败 ${errors.length} 步`);
  }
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

// 迁移/generate 前 schema 尚无 applicationNo, 用窄断言读字段 (RED 期返回 undefined)
const appNoOf = (v: unknown): string | null =>
  (v as { applicationNo?: string | null } | null | undefined)?.applicationNo ?? null;

async function mkContract(totalAmount: string, suffix: string) {
  if (!adminUser || !testCustomerId) throw new Error("setup not ready");
  const no = `${TAG}-${suffix}`;
  createdContractNos.push(no);
  const contract = await prisma.contract.create({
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
      status: "ACTIVE",
      ownerUserId: adminUser.id,
      signerId: adminUser.id,
      attachments: [] as unknown as Parameters<typeof prisma.contract.create>[0]["data"]["attachments"],
      createdById: adminUser.id,
      updatedById: adminUser.id
    }
  });
  createdContractIds.push(contract.id);
  return contract;
}

type CreateArgs = Parameters<typeof createInvoice>[1];

// 构造 createInvoice 入参; RED 期 InvoiceCreateInput 仍要求 invoiceNo, 省略场景经 unknown 断言绕过类型
function baseInput(contractId: string, overrides: Record<string, unknown> = {}): CreateArgs {
  return {
    contractId,
    invoiceType: "VAT_SPECIAL",
    amount: 50,
    taxRate: 0.06,
    applyDate: new Date().toISOString(),
    titleType: "COMPANY",
    titleName: `${TAG}-抬头`,
    taxNo: "91330000123456789X",
    attachments: [],
    ...overrides
  } as unknown as CreateArgs;
}

async function mkInvoice(contractId: string, overrides: Record<string, unknown> = {}) {
  const inv = await createInvoice(buildAdmin(), baseInput(contractId, overrides));
  if (!inv) throw new Error("createInvoice returned null");
  createdInvoiceIds.push(inv.id);
  return inv;
}

// submit + issue; issue 自动建的 PLANNED 回款收集 id 便于清理
async function submitAndIssue(invoiceId: string, invoiceNo: string) {
  await invoiceAction(buildFinance(), invoiceId, { action: "submit" });
  await invoiceAction(buildFinance(), invoiceId, {
    action: "issue",
    invoiceNo,
    actualIssueDate: new Date().toISOString()
  });
  const planned = await prisma.payment.findFirst({
    where: { invoiceId, status: "PLANNED", deletedAt: null }
  });
  if (planned) createdPaymentIds.push(planned.id);
}

describe("申请单号自动生成与正式号分离", () => {
  it("创建省略 invoiceNo → 落 null; applicationNo 按东八区序号生成且多张唯一", guard(async () => {
    const c = await mkContract("1000.00", "APPNO");
    const inv1 = await mkInvoice(c.id, { amount: 100 });
    const inv2 = await mkInvoice(c.id, { amount: 200 });
    expect(inv1.invoiceNo).toBeNull();
    expect(inv2.invoiceNo).toBeNull();
    expect(appNoOf(inv1)).toMatch(/^QT-INV-\d{4}-\d{4}$/);
    expect(appNoOf(inv2)).toMatch(/^QT-INV-\d{4}-\d{4}$/);
    expect(appNoOf(inv1)).not.toBe(appNoOf(inv2));
  }));

  it("显式 invoiceNo 向后兼容: trim 后写入, applicationNo 仍自动生成", guard(async () => {
    const c = await mkContract("100.00", "EXPLICIT");
    const inv = await mkInvoice(c.id, { invoiceNo: `  ${TAG}-EXPLICIT-NO  ` });
    expect(inv.invoiceNo).toBe(`${TAG}-EXPLICIT-NO`);
    expect(appNoOf(inv)).toMatch(/^QT-INV-\d{4}-\d{4}$/);
  }));

  it("显式 invoiceNo 撞号 (含软删占号) → 422 而非 DB 撞 unique 变 500", guard(async () => {
    const c = await mkContract("100.00", "SOFTDEL-APP");
    const inv = await mkInvoice(c.id, { invoiceNo: `${TAG}-OCCUPIED` });
    await prisma.invoice.update({ where: { id: inv.id }, data: { deletedAt: new Date() } });
    await expect(
      createInvoice(buildAdmin(), baseInput(c.id, { invoiceNo: `${TAG}-OCCUPIED` }))
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
  }));

  it("invoiceNo=null 草稿可按 applicationNo 全局搜索命中且不崩", guard(async () => {
    const c = await mkContract("100.00", "SEARCH-NULL");
    const inv = await mkInvoice(c.id, { amount: 66 });
    const appNo = appNoOf(inv);
    expect(appNo).toMatch(/^QT-INV-\d{4}-/);
    const result = await searchAll(buildAdmin(), appNo!);
    const hit = result.invoices.items.find((i) => i.id === inv.id) as
      | { id: string; invoiceNo: string | null; applicationNo?: string }
      | undefined;
    expect(hit).toBeTruthy();
    expect(hit!.invoiceNo).toBeNull();
    expect(hit!.applicationNo).toBe(appNo);
  }));
});

describe("issue 正式号门", () => {
  it("invoiceNo 为空且未提供正式号 → issue 422 INVOICE_INFO_INVALID", guard(async () => {
    const c = await mkContract("100.00", "ISSUE-EMPTY");
    const inv = await mkInvoice(c.id);
    await invoiceAction(buildFinance(), inv.id, { action: "submit" });
    await expect(
      invoiceAction(buildFinance(), inv.id, { action: "issue", actualIssueDate: new Date().toISOString() })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.status).toBe("PENDING_FINANCE");
  }));

  it("票面已存 invoiceNo 时 issue 沿用旧号", guard(async () => {
    const c = await mkContract("100.00", "ISSUE-KEEP");
    const inv = await mkInvoice(c.id, { invoiceNo: `${TAG}-KEEP-NO` });
    await invoiceAction(buildFinance(), inv.id, { action: "submit" });
    await invoiceAction(buildFinance(), inv.id, { action: "issue", actualIssueDate: new Date().toISOString() });
    const planned = await prisma.payment.findFirst({ where: { invoiceId: inv.id, status: "PLANNED", deletedAt: null } });
    if (planned) createdPaymentIds.push(planned.id);
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.status).toBe("ISSUED");
    expect(after.invoiceNo).toBe(`${TAG}-KEEP-NO`);
  }));

  it("issue 提供的正式号 trim 后写入; 与软删行撞号 → 422", guard(async () => {
    const c = await mkContract("100.00", "ISSUE-TRIM");
    const inv = await mkInvoice(c.id);
    await submitAndIssue(inv.id, `  ${TAG}-TRIMMED-NO  `);
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.invoiceNo).toBe(`${TAG}-TRIMMED-NO`);

    // 软删行继续占用正式号: 另一张票 issue 用同号 → 422
    await prisma.invoice.update({ where: { id: inv.id }, data: { deletedAt: new Date() } });
    const inv2 = await mkInvoice(c.id);
    await invoiceAction(buildFinance(), inv2.id, { action: "submit" });
    await expect(
      invoiceAction(buildFinance(), inv2.id, {
        action: "issue",
        invoiceNo: `${TAG}-TRIMMED-NO`,
        actualIssueDate: new Date().toISOString()
      })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
  }));
});

describe("专票资料门 (submit/resubmit/issue)", () => {
  it("专票缺税号 → submit 422; 普票缺税号不受阻", guard(async () => {
    const c = await mkContract("1000.00", "VAT-GATE");
    const special = await mkInvoice(c.id, { taxNo: undefined });
    await expect(
      invoiceAction(buildFinance(), special.id, { action: "submit" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: special.id } })).status).toBe("DRAFT");

    const general = await mkInvoice(c.id, { invoiceType: "VAT_GENERAL", taxNo: undefined, amount: 60 });
    await submitAndIssue(general.id, `${TAG}-GENERAL-OK`);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: general.id } })).status).toBe("ISSUED");
  }));

  it("专票税号格式非法 → submit 422; 15/17/18/20 位字母数字放行", guard(async () => {
    const c = await mkContract("1000.00", "VAT-FORMAT");
    const bad = await mkInvoice(c.id, { taxNo: "123" });
    await expect(
      invoiceAction(buildFinance(), bad.id, { action: "submit" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });

    const ok15 = await mkInvoice(c.id, { taxNo: "123456789012345" });
    await invoiceAction(buildFinance(), ok15.id, { action: "submit" });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: ok15.id } })).status).toBe("PENDING_FINANCE");

    const ok20 = await mkInvoice(c.id, { taxNo: "ABCD1234abcd1234EFGH" });
    await invoiceAction(buildFinance(), ok20.id, { action: "submit" });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: ok20.id } })).status).toBe("PENDING_FINANCE");
  }));

  it("专票 + 个人抬头 (存量脏数据路径) → submit 422", guard(async () => {
    if (!adminUser || !testCustomerId) throw new Error("setup not ready");
    const c = await mkContract("100.00", "VAT-PERSONAL");
    // 绕过创建期拦截直接落库, 模拟历史脏数据: submit 的资料门在状态机 precondition 内仍须拦截
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-DIRTY-PERSONAL`,
        contractId: c.id,
        customerId: testCustomerId,
        customerName: `${TAG}-客户`,
        invoiceType: "VAT_SPECIAL",
        amount: 10,
        taxRate: 0.06,
        taxAmount: 0,
        amountExcludingTax: 10,
        applyDate: new Date(),
        titleType: "PERSONAL",
        titleName: "张三",
        taxNo: "91330000123456789X",
        status: "DRAFT",
        applicantUserId: adminUser.id,
        attachments: [],
        createdById: adminUser.id,
        updatedById: adminUser.id
      }
    });
    createdInvoiceIds.push(inv.id);
    await expect(
      invoiceAction(buildFinance(), inv.id, { action: "submit" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });
  }));

  it("提交后税号被清空 → issue 422; 驳回后 resubmit 同样 422, 补回税号可重提", guard(async () => {
    const c = await mkContract("100.00", "VAT-ISSUE-GATE");
    const inv = await mkInvoice(c.id, { invoiceNo: `${TAG}-VAT-ISSUE` });
    await invoiceAction(buildFinance(), inv.id, { action: "submit" });
    // 模拟资料在提交后被清空 (直改库): issue 的资料门在 precondition 内校验 current
    await prisma.invoice.update({ where: { id: inv.id }, data: { taxNo: null } });
    await expect(
      invoiceAction(buildFinance(), inv.id, { action: "issue", actualIssueDate: new Date().toISOString() })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });

    await invoiceAction(buildFinance(), inv.id, { action: "reject", reason: "资料不全" });
    await expect(
      invoiceAction(buildFinance(), inv.id, { action: "resubmit" })
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.INVOICE_INFO_INVALID, status: 422 });

    await prisma.invoice.update({ where: { id: inv.id }, data: { taxNo: "91330000123456789X" } });
    await invoiceAction(buildFinance(), inv.id, { action: "resubmit" });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("PENDING_FINANCE");
  }));
});

describe("红冲申请单号与正式号", () => {
  it("redInvoiceNo 优先; 红冲票有独立 applicationNo; 关联展示带双方申请单号", guard(async () => {
    const c = await mkContract("100.00", "RED-CUSTOM");
    const inv = await mkInvoice(c.id, { invoiceType: "VAT_GENERAL", taxNo: undefined });
    await submitAndIssue(inv.id, `${TAG}-RED-SRC`);
    const result = (await invoiceAction(buildFinance(), inv.id, {
      action: "red-flush",
      reason: "开错票",
      redInvoiceNo: `${TAG}-RED-CUSTOM-NO`
    } as unknown as Parameters<typeof invoiceAction>[2])) as { redFlush: { id: string; invoiceNo: string } };
    createdInvoiceIds.push(result.redFlush.id);
    expect(result.redFlush.invoiceNo).toBe(`${TAG}-RED-CUSTOM-NO`);
    expect(appNoOf(result.redFlush)).toMatch(/^QT-INV-\d{4}-\d{4}$/);
    expect(appNoOf(result.redFlush)).not.toBe(appNoOf(inv));

    const originalDetail = (await getInvoice(buildAdmin(), inv.id)) as unknown as {
      linkedInvoice?: { id: string; invoiceNo: string | null; applicationNo?: string } | null;
    };
    expect(originalDetail.linkedInvoice?.id).toBe(result.redFlush.id);
    expect(originalDetail.linkedInvoice?.applicationNo).toBe(appNoOf(result.redFlush));

    const redDetail = (await getInvoice(buildAdmin(), result.redFlush.id)) as unknown as {
      redFlushInverse?: { id: string; invoiceNo: string | null; applicationNo?: string } | null;
    };
    expect(redDetail.redFlushInverse?.id).toBe(inv.id);
    expect(redDetail.redFlushInverse?.applicationNo).toBe(appNoOf(inv));
  }));

  it("红冲号 fallback 为 RED-<applicationNo>-<ts>; 重复 redInvoiceNo → 422", guard(async () => {
    const c = await mkContract("100.00", "RED-FALLBACK");
    const inv = await mkInvoice(c.id, { invoiceType: "VAT_GENERAL", taxNo: undefined });
    await submitAndIssue(inv.id, `${TAG}-RED-FB-SRC`);
    const result = (await invoiceAction(buildFinance(), inv.id, {
      action: "red-flush",
      reason: "开错票"
    })) as { redFlush: { id: string; invoiceNo: string } };
    createdInvoiceIds.push(result.redFlush.id);
    expect(result.redFlush.invoiceNo.startsWith(`RED-${appNoOf(inv)}-`)).toBe(true);

    const inv2 = await mkInvoice(c.id, { invoiceType: "VAT_GENERAL", taxNo: undefined });
    await submitAndIssue(inv2.id, `${TAG}-RED-DUP-SRC`);
    await expect(
      invoiceAction(buildFinance(), inv2.id, {
        action: "red-flush",
        reason: "开错票",
        redInvoiceNo: `${TAG}-RED-FB-SRC`
      } as unknown as Parameters<typeof invoiceAction>[2])
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
  }));
});

describe("updateInvoice 忽略编号字段", () => {
  it("传入 invoiceNo/applicationNo 均被忽略, 编号保持原值", guard(async () => {
    const c = await mkContract("100.00", "UPD-GUARD");
    const inv = await mkInvoice(c.id, { invoiceNo: `${TAG}-UPD-ORIGIN` });
    const originalAppNo = appNoOf(inv);
    const updated = await updateInvoice(buildAdmin(), inv.id, {
      invoiceNo: `${TAG}-UPD-HACK`,
      applicationNo: "QT-INV-0000-9999",
      titleName: `${TAG}-新抬头`
    } as unknown as Parameters<typeof updateInvoice>[2]);
    expect(updated.invoiceNo).toBe(`${TAG}-UPD-ORIGIN`);
    expect(appNoOf(updated)).toBe(originalAppNo);
    expect(updated.titleName).toBe(`${TAG}-新抬头`);
  }));
});

describe("通知空值安全", () => {
  it("驳回 invoiceNo=null 的发票 → 站内信标题展示 applicationNo, 不含 null/undefined", guard(async () => {
    if (!adminUser) throw new Error("admin not bootstrapped");
    const c = await mkContract("100.00", "NOTIFY-NULL");
    const inv = await mkInvoice(c.id);
    const appNo = appNoOf(inv);
    await invoiceAction(buildFinance(), inv.id, { action: "submit" });
    await invoiceAction(buildFinance(), inv.id, { action: "reject", reason: "抬头有误" });
    const msg = await prisma.message.findFirst({
      where: {
        receiverUserId: adminUser.id,
        type: "INVOICE_REJECTED",
        createdAt: { gte: testStart },
        title: { contains: appNo ?? "__none__" }
      },
      orderBy: { createdAt: "desc" }
    });
    expect(msg).toBeTruthy();
    expect(msg!.title).not.toContain("null");
    expect(msg!.title).not.toContain("undefined");
  }));
});

describe("东八区序号年界 (仅 fake Date, 不 mock businessDateParts)", () => {
  it("UTC 年界两侧分别落到 2026/2027; 月度序号 QT-C-202701; 结束后恢复 Sequence", guard(async () => {
    // 快照会涉及的 Sequence 行: 结束后原本不存在的删掉, 原本存在的恢复原 lastValue
    const seqKeys = [
      { prefix: "QT-INV-2027", year: 2027 },
      { prefix: "QT-INV-2026", year: 2026 },
      { prefix: "QT-C-202701", year: 2027 }
    ];
    const snapshot = new Map<string, number | null>();
    for (const k of seqKeys) {
      const row = await prisma.sequence.findUnique({ where: { prefix_year: { prefix: k.prefix, year: k.year } } });
      snapshot.set(k.prefix, row ? row.lastValue : null);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // UTC 2026-12-31 16:30 = 东八区 2027-01-01 00:30 → 新年
      vi.setSystemTime(new Date("2026-12-31T16:30:00.000Z"));
      expect(await nextBusinessNo("INVOICE")).toMatch(/^QT-INV-2027-\d{4}$/);
      expect(await nextBusinessNo("CUSTOMER", { yyyymm: true })).toMatch(/^QT-C-202701-\d{4}$/);
      // UTC 2026-12-31 15:59:59 = 东八区 2026-12-31 23:59:59 → 仍属旧年
      vi.setSystemTime(new Date("2026-12-31T15:59:59.000Z"));
      expect(await nextBusinessNo("INVOICE")).toMatch(/^QT-INV-2026-\d{4}$/);
    } finally {
      vi.useRealTimers();
      for (const k of seqKeys) {
        const before = snapshot.get(k.prefix);
        if (before === null || before === undefined) {
          await prisma.sequence.deleteMany({ where: { prefix: k.prefix, year: k.year } });
        } else {
          await prisma.sequence.updateMany({ where: { prefix: k.prefix, year: k.year }, data: { lastValue: before } });
        }
      }
    }
  }));
});

describe("并发撞号 P2002 友好映射", () => {
  it("4 个不同合同并发同号创建 → 恰 1 成功, 其余 ApiError 422 而非原始 P2002", guard(async () => {
    // createInvoice 只锁各自合同行, 跨合同互不串行: 预查重全部放行后撞库唯一索引,
    // 真正打到外层 P2002 → 422 映射分支 (Invoice_invoiceNo_key)
    const contracts = await Promise.all([
      mkContract("100.00", "CC-1"),
      mkContract("100.00", "CC-2"),
      mkContract("100.00", "CC-3"),
      mkContract("100.00", "CC-4")
    ]);
    const sharedNo = `${TAG}-CC-SHARED`;
    const results = await Promise.allSettled(
      contracts.map((c) => mkInvoice(c.id, { invoiceNo: sharedNo }))
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(3);
    for (const r of bad) {
      const reason = (r as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(ApiError);
      expect(reason).toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
    }
    // DB 不变量: 同号只有 1 行
    expect(await prisma.invoice.count({ where: { invoiceNo: sharedNo } })).toBe(1);
  }));
});

describe("展示回退一致性 (invoiceNo || applicationNo)", () => {
  it("invoiceNo 为空串的脏数据行, 合同 overview DTO 回退展示 applicationNo", guard(async () => {
    const c = await mkContract("100.00", "EMPTY-NO-DTO");
    const inv = await mkInvoice(c.id, { invoiceType: "VAT_GENERAL", taxNo: undefined });
    // 模拟历史脏数据: 正式号是空白串而非 null (部分唯一索引下空串也占号, 本测试独占)
    await prisma.invoice.update({ where: { id: inv.id }, data: { invoiceNo: "" } });
    const ov = await getContractOverview(buildAdmin(), c.id);
    const row = ov.invoices.find((i) => i.id === inv.id);
    expect(row).toBeTruthy();
    expect(row!.invoiceNo).toBe(appNoOf(inv));
    expect(row!.invoiceNo).not.toBe("");
  }));
});
