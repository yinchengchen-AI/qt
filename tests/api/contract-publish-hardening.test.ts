// 2A 合同发布/重开闭环强化回归测试
//
// publishContract(user, id, options?: { force?: boolean; reason?: string }):
//   1) 正常发布: requirePermission(CONTRACT.UPDATE) + assertRecordWritable 归属守门
//      (ADMIN 放行; SALES/EXPERT 仅 owner; 非负责人 403);
//      事务锁内校验状态 DRAFT + checkPublishable, 不完整 → 422 CONTRACT_INCOMPLETE
//      (message 含全部缺失项中文描述), 状态保持 DRAFT
//   2) 负责人(非 ADMIN, 有 UPDATE)可正常发布自己资料齐全的 DRAFT → ACTIVE, 审计 force:false
//   3) force=true: 仅 ADMIN (非 ADMIN 403), reason trim 非空 (缺失/空白 422),
//      跳过完整性门槛但仍仅允许 DRAFT; 审计 after 含 force:true + reason
//   4) ACTIVE/CLOSED 合同 force 也拒绝 (不重复发布)
//   5) publish 路由 body 由 contractPublishSchema 校验 (force:"yes" 等非法值拒绝)
//   6) reopen 契约回归: contractReopenSchema 非法枚举拒绝; other 无 reasonNote 拒绝;
//      reopen_for_payment 对 CLOSED 合同成功恢复 ACTIVE
//
// DB 不可达时整组 skip. 全部数据用唯一 TAG 前缀 + 显式 contractNo 直插 (避开 Sequence),
// afterAll 多步独立 try/catch 收集错误, 最后 AggregateError 汇总, 不吞错.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { publishContract, reopenContract } from "@/server/services/contract";
import { contractPublishSchema, contractReopenSchema } from "@/lib/validators/contract";
import { ACTION, RESOURCE, clearRuntimePermissions, setRuntimePermissions } from "@/lib/shared/permissions";

let dbReachable = false;
const TAG = `TEST-PUB-HARD-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let adminUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
let otherSalesUser: SessionUser | null = null;
let testCustomerId: string | null = null;
const createdContractIds: string[] = [];
const createdUserIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const [adminRow, salesRow] = await Promise.all([
    prisma.user.findFirst({
      where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE" },
      select: { id: true, employeeNo: true, name: true, email: true },
    }),
    prisma.user.findFirst({
      where: { role: { code: "SALES" }, deletedAt: null, status: "ACTIVE" },
      select: { id: true, employeeNo: true, name: true, email: true },
    }),
  ]);
  if (!adminRow || !salesRow) return;
  adminUser = { ...adminRow, roleCode: "ADMIN", permissions: [] };
  salesUser = { ...salesRow, roleCode: "SALES", permissions: [] };

  // 第二个 SALES 用户: 验证"非负责人即使有 UPDATE 权限也被归属守门拒绝"
  const otherSalesRow = await prisma.user.create({
    data: {
      employeeNo: `${TAG}-S2`,
      name: `${TAG}-销售乙`,
      email: `${TAG}-s2@example.com`,
      passwordHash: "not-valid",
      role: { connect: { code: "SALES" } },
      status: "ACTIVE",
    },
  });
  createdUserIds.push(otherSalesRow.id);
  otherSalesUser = {
    id: otherSalesRow.id,
    employeeNo: otherSalesRow.employeeNo,
    name: otherSalesRow.name,
    email: otherSalesRow.email,
    roleCode: "SALES",
    permissions: [],
  };

  const cust = await prisma.customer.create({
    data: {
      code: `${TAG}-CUST`,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      createdById: adminRow.id,
      updatedById: adminRow.id,
      ownerUserId: adminRow.id,
    },
  });
  testCustomerId = cust.id;
});

afterAll(async () => {
  if (!dbReachable) return;
  const errors: unknown[] = [];
  const step = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      errors.push(e);
    }
  };
  await step(() =>
    createdContractIds.length > 0
      ? prisma.operationLog.deleteMany({ where: { entity: "Contract", entityId: { in: createdContractIds } } })
      : Promise.resolve(),
  );
  await step(() =>
    createdContractIds.length > 0
      ? prisma.contractReviewLog.deleteMany({ where: { contractId: { in: createdContractIds } } })
      : Promise.resolve(),
  );
  await step(() =>
    createdContractIds.length > 0
      ? prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } })
      : Promise.resolve(),
  );
  await step(() =>
    testCustomerId ? prisma.customer.deleteMany({ where: { id: testCustomerId } }) : Promise.resolve(),
  );
  await step(() =>
    createdUserIds.length > 0
      ? prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
      : Promise.resolve(),
  );
  await step(() => prisma.$disconnect());
  if (errors.length > 0) {
    throw new AggregateError(errors, `contract-publish-hardening 清理失败 ${errors.length} 步`);
  }
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser || !salesUser || !otherSalesUser || !testCustomerId) return;
  await fn();
};

type MkOpts = {
  status: "DRAFT" | "ACTIVE" | "CLOSED";
  suffix: string;
  ownerUserId?: string;
  /** true 时造出满足 checkPublishable 的完整合同 (含非空 attachments) */
  complete?: boolean;
};

async function mkContract(opts: MkOpts) {
  if (!adminUser || !testCustomerId) throw new Error("setup not ready");
  const complete = opts.complete === true;
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-${opts.suffix}`,
      customerId: testCustomerId,
      customerName: `${TAG}-客户`,
      // 不完整合同: 空 title + totalAmount 0 + 空附件 (signDate 等 DateTime 必填, 传合法值)
      title: complete ? `${TAG}-title-${opts.suffix}` : "",
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00Z"),
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      totalAmount: complete ? "10000.00" : "0",
      taxRate: "0.06",
      taxAmount: "0",
      amountExcludingTax: "0",
      paymentMethod: "LUMP_SUM",
      status: opts.status,
      ownerUserId: opts.ownerUserId ?? adminUser.id,
      signerId: opts.ownerUserId ?? adminUser.id,
      attachments: (complete
        ? [{ id: `${TAG}-att-${opts.suffix}`, name: "合同扫描件.pdf", mimeType: "application/pdf", size: 1024 }]
        : []) as unknown as Parameters<typeof prisma.contract.create>[0]["data"]["attachments"],
      createdById: adminUser.id,
      updatedById: adminUser.id,
    },
  });
  createdContractIds.push(c.id);
  return c;
}

describe("publishContract 正常发布 (force 非 true)", () => {
  it("资料不完整的 DRAFT → 422 CONTRACT_INCOMPLETE, message 含缺失项中文, 状态仍 DRAFT", guard(async () => {
    const c = await mkContract({ status: "DRAFT", suffix: "INCOMPLETE" });
    const err = await publishContract(adminUser!, c.id).then(
      () => null,
      (e) => e as { errorCode?: string; status?: number; message?: string },
    );
    expect(err).not.toBeNull();
    expect(err!.errorCode).toBe(ERROR_CODES.CONTRACT_INCOMPLETE);
    expect(err!.status).toBe(422);
    // 缺失项中文描述必须全部出现在 message 里 (空 title/总额 0/缺附件)
    expect(err!.message).toContain("合同标题");
    expect(err!.message).toContain("总额");
    expect(err!.message).toContain("附件");
    const after = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(after?.status).toBe("DRAFT");
  }));

  it("资料齐全 DRAFT 由 SALES 负责人正常发布 → ACTIVE, 审计记录 force:false", guard(async () => {
    const c = await mkContract({
      status: "DRAFT",
      suffix: "OWNER-PUB",
      ownerUserId: salesUser!.id,
      complete: true,
    });
    const updated = await publishContract(salesUser!, c.id);
    expect(updated.status).toBe("ACTIVE");
    const dbRow = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(dbRow?.status).toBe("ACTIVE");
    const log = await prisma.operationLog.findFirst({
      where: { entity: "Contract", entityId: c.id, action: "CONTRACT_PUBLISH" },
      orderBy: { at: "desc" },
    });
    expect(log).not.toBeNull();
    const diff = log!.diff as { after?: { force?: boolean } } | null;
    expect(diff?.after?.force).toBe(false);
    const review = await prisma.contractReviewLog.findFirst({
      where: { contractId: c.id, action: "MANUAL_PUBLISH" },
    });
    expect(review).not.toBeNull();
  }));

  it("非负责人非 ADMIN (有 UPDATE 权限的 SALES) 发布他人合同 → 403 FORBIDDEN", guard(async () => {
    const c = await mkContract({
      status: "DRAFT",
      suffix: "NOT-OWNER",
      ownerUserId: adminUser!.id,
      complete: true,
    });
    await expect(publishContract(otherSalesUser!, c.id)).rejects.toMatchObject({
      errorCode: ERROR_CODES.FORBIDDEN,
      status: 403,
    });
    const after = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(after?.status).toBe("DRAFT");
  }));

  it("运行时被授予 CONTRACT.UPDATE 的 FINANCE/OPS 非负责人 → 正常发布他人合同仍 403 且不激活", guard(async () => {
    for (const roleCode of ["FINANCE", "OPS"] as const) {
      const row = await prisma.user.findFirstOrThrow({
        where: { role: { code: roleCode }, deletedAt: null, status: "ACTIVE" },
        select: { id: true, employeeNo: true, name: true, email: true },
      });
      const u: SessionUser = {
        id: row.id,
        employeeNo: row.employeeNo,
        name: row.name,
        email: row.email ?? `${row.employeeNo}@example.test`,
        roleCode,
        permissions: [],
      };
      const c = await mkContract({
        status: "DRAFT",
        suffix: `${roleCode}-NOT-OWNER`,
        ownerUserId: salesUser!.id,
        complete: true,
      });
      setRuntimePermissions(roleCode, [{ resource: RESOURCE.CONTRACT, actions: [ACTION.UPDATE] }]);
      try {
        await expect(publishContract(u, c.id)).rejects.toMatchObject({
          errorCode: ERROR_CODES.FORBIDDEN,
          status: 403,
        });
      } finally {
        clearRuntimePermissions(roleCode);
      }
      const after = await prisma.contract.findUnique({ where: { id: c.id } });
      expect(after?.status).toBe("DRAFT");
    }
  }));
});

describe("publishContract 强制发布 (force === true)", () => {
  it("非 ADMIN (负责人本人) 传 force:true → 403", guard(async () => {
    const c = await mkContract({
      status: "DRAFT",
      suffix: "SALES-FORCE",
      ownerUserId: salesUser!.id,
      complete: true,
    });
    await expect(
      publishContract(salesUser!, c.id, { force: true, reason: "越权尝试" }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.FORBIDDEN, status: 403 });
  }));

  it("无 CONTRACT.UPDATE 权限的角色传 force:true → 403", guard(async () => {
    const noPerm = {
      id: "nobody",
      employeeNo: "X0",
      name: "无权限",
      email: "expert-force@example.test",
      roleCode: "EXPERT",
      permissions: [],
    } as SessionUser;
    const c = await mkContract({ status: "DRAFT", suffix: "NOPERM-FORCE", complete: true });
    await expect(
      publishContract(noPerm, c.id, { force: true, reason: "x" }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.FORBIDDEN, status: 403 });
  }));

  it("ADMIN force 缺 reason / 纯空白 reason → 422", guard(async () => {
    const c1 = await mkContract({ status: "DRAFT", suffix: "FORCE-NOREASON" });
    await expect(
      publishContract(adminUser!, c1.id, { force: true }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
    const c2 = await mkContract({ status: "DRAFT", suffix: "FORCE-BLANK" });
    await expect(
      publishContract(adminUser!, c2.id, { force: true, reason: "   " }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED, status: 422 });
  }));

  it("ADMIN force + 合法 reason 发布不完整 DRAFT → ACTIVE, 审计含 reason 与 force:true", guard(async () => {
    const c = await mkContract({ status: "DRAFT", suffix: "FORCE-OK" });
    const reason = "历史合同补录，资料后补";
    const updated = await publishContract(adminUser!, c.id, { force: true, reason: ` ${reason} ` });
    expect(updated.status).toBe("ACTIVE");
    const log = await prisma.operationLog.findFirst({
      where: { entity: "Contract", entityId: c.id, action: "CONTRACT_PUBLISH" },
      orderBy: { at: "desc" },
    });
    expect(log).not.toBeNull();
    const diff = log!.diff as { after?: { force?: boolean; reason?: string } } | null;
    expect(diff?.after?.force).toBe(true);
    expect(diff?.after?.reason).toBe(reason);
    const review = await prisma.contractReviewLog.findFirst({
      where: { contractId: c.id, action: "MANUAL_PUBLISH" },
    });
    expect(review?.comment).toContain(reason);
  }));

  it("ACTIVE 合同 force 发布 → 拒绝 (不重复发布)", guard(async () => {
    const c = await mkContract({ status: "ACTIVE", suffix: "FORCE-ACTIVE", complete: true });
    await expect(
      publishContract(adminUser!, c.id, { force: true, reason: "重复发布" }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.ENTITY_IMMUTABLE });
    const after = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(after?.status).toBe("ACTIVE");
  }));

  it("CLOSED 合同 force 发布 → 拒绝", guard(async () => {
    const c = await mkContract({ status: "CLOSED", suffix: "FORCE-CLOSED", complete: true });
    await expect(
      publishContract(adminUser!, c.id, { force: true, reason: "重复发布" }),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.ENTITY_IMMUTABLE });
  }));
});

describe("contractPublishSchema 路由 body 校验", () => {
  it("空 body / 合法组合通过", () => {
    expect(contractPublishSchema.safeParse({}).success).toBe(true);
    expect(contractPublishSchema.safeParse({ force: false }).success).toBe(true);
    expect(contractPublishSchema.safeParse({ force: true, reason: "原因" }).success).toBe(true);
  });

  it("force 非 boolean (如字符串 yes) → 拒绝", () => {
    expect(contractPublishSchema.safeParse({ force: "yes" }).success).toBe(false);
    expect(contractPublishSchema.safeParse({ reason: 123 }).success).toBe(false);
  });
});

describe("合同重开契约回归", () => {
  it("contractReopenSchema 非法枚举 reason → 拒绝", () => {
    expect(contractReopenSchema.safeParse({ reason: "typo_reason" }).success).toBe(false);
    expect(contractReopenSchema.safeParse({ reason: "reopen_for_payment" }).success).toBe(true);
  });

  it("reason=other 无 reasonNote → 拒绝 (VALIDATION_FAILED)", guard(async () => {
    const c = await mkContract({ status: "CLOSED", suffix: "REOPEN-NONOTE", complete: true });
    await expect(
      reopenContract(adminUser!, c.id, "other"),
    ).rejects.toMatchObject({ errorCode: ERROR_CODES.VALIDATION_FAILED });
    const after = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(after?.status).toBe("CLOSED");
  }));

  it("reopen_for_payment 对 CLOSED 合同 → ACTIVE", guard(async () => {
    const c = await mkContract({ status: "CLOSED", suffix: "REOPEN-OK", complete: true });
    const updated = await reopenContract(adminUser!, c.id, "reopen_for_payment");
    expect(updated.status).toBe("ACTIVE");
    const after = await prisma.contract.findUnique({ where: { id: c.id } });
    expect(after?.status).toBe("ACTIVE");
  }));
});
