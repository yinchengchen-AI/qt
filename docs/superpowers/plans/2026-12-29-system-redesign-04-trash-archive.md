# 系统菜单重构 Batch 4（回收与归档） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重做回收站与消息生命周期：去掉发票/回款假入口、扩充至客户/合同/附件/公告 4 类真实软删数据；放宽"附件阻碍删合同"为可控级联软删；实现带冲突预检、编号改写、父级联动和同批子项恢复的安全事务恢复；客户信用代码软删释放与部分唯一约束；消息归档/回收权限收口 `SYSTEM_DATA` 并接入在线保留规则与手动维护。

**Architecture:** 删除统一走 `softDelete`（扩展 `reason` 与 `cascadeInTx` 同事务钩子，所有级联子项共用主表同一个 `deletedAt` 时间戳）；恢复以"单条主记录独立事务 + 行锁"为边界批量串行执行，精确用 `deletedAt` 相等识别本次连带删除的子项（不误恢复历史单独删除的子项）。跨类型回收站分页用"每类型拉前 `skip+pageSize` 条后按 `(deletedAt desc, id desc)` 稳定排序截取"。

**Tech Stack:** Next.js 16、React 19、Prisma 7（Serializable 事务 / P2002 处理）、Ant Design 6 ProTable、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**前置条件:** Batch 1 已完成（`SystemConfig`/`JobRun`/`executeJob`/`getConfig`/`ensureConfigFresh` 可用，`SYSTEM_DATA` 权限已迁移给 ADMIN）。Batch 3 的参数引擎已可用（本计划读取 `message.archiveAfterReadDays`、`message.purgeDeletedAfterDays` 与 Batch 3 保持一致 key 名；即使 Batch 3 尚未改 `message-archive.ts` 的消费点，本计划读取的 key 与 Batch 3 注册的默认 90/30 一致）。

## Global Constraints

- TypeScript；2 空格缩进、单引号；`noUncheckedIndexedAccess`；`Promise` 链处理明确。
- 权限：回收站与消息归档管理 API 权限为 `SYSTEM_DATA`（读 `READ`、恢复与维护 `UPDATE`、消息彻底删除 `DELETE`），**禁止保留 `roleCode !== "ADMIN"` 硬编码**；用户本人通知中心接口（`restoreMessage` 等）权限不动；`softDeleteContract` 原有管理员删除合同业务限制保持不动。
- 财务合规底线：客户/合同/发票/回款/附件/公告**永不提供物理删除**；合同删除只允许级联软删未删 `Attachment`（`includeAttachments`）、`DRAFT` 状态 `Invoice` 与 `PLANNED` 状态 `Payment`（`includeDrafts`），其它任何状态的发票/回款一律硬阻碍拒绝删除。
- 审计：`audit()` 的 `diff` 为 `{ before, after }`；`unifiedSocialCreditCode` 会被脱敏为 `"***REDACTED***"`，信用代码冲突检查一律实时查 DB；`Attachment` 与 `Announcement` **没有 `updatedById` 列**，不得对其写入 `updatedById`；`Attachment` 无 `createdAt`/`updatedAt`（用 `originalName`、`uploadedAt`、`size`）。
- 客户 `code`（`nextBusinessNo` 序列生成）不改；`Customer.unifiedSocialCreditCode` 部分唯一索引已在 Batch 1 迁移建立。
- 每个 Task 独立 commit，不 bump 版本、不部署；收束跑 `npm run typecheck` + `npm run lint` + `npm test`。

---

### Task 1: `softDelete` 扩展删除原因与级联钩子 + 客户信用代码查重

**Files:**
- Modify: `server/services/soft-delete.ts`
- Modify: `server/services/customer/crud.ts`（`createCustomer`、`updateCustomer`、`softDeleteCustomer`）
- Test: `tests/unit/server/soft-delete-reason.test.ts`

**Interfaces:**
- Consumes: 现有 `softDelete(user, spec)`、`createCustomer` / `updateCustomer`（先读 `customer/crud.ts` 135-170 行确认 `updateCustomer` 签名）。
- Produces:
  - `SoftDeleteSpec` 新增可选 `reason?: string`、`cascadeInTx?: (tx: PrismaNS.TransactionClient, deletedAt: Date) => Promise<Record<string, number>>`。
  - `softDelete(user, spec: SoftDeleteSpec & { id: string })` 返回 `{ id, deletedAt }` 不变；审计 `after` 写 `{ deleted: true, reason: spec.reason ?? null, ...cascadeStats }`。
  - `softDeleteCustomer(user: SessionUser, id: string, options?: { reason?: string })`。
  - 新建/更新客户信用代码查重（空串转 `null`，非空查未删除记录）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/soft-delete-reason.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => ({})),
  findFirst: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ customer: { findFirst: mocks.findFirst, update: mocks.update } })
    )
  }
}));

import { softDelete } from "@/server/services/soft-delete";
import type { SessionUser } from "@/lib/types/session";

describe("softDelete 删除原因与级联统计", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue({ id: "c-1", deletedAt: null });
    mocks.update.mockImplementation(async (args: { data: { deletedAt: Date } }) => ({
      id: "c-1",
      deletedAt: args.data.deletedAt,
    }));
  });

  it("把 reason 和 cascadeInTx 统计写入 audit 的 after", async () => {
    const actor = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;
    const res = await softDelete(actor, {
      entity: "Customer",
      id: "c-1",
      reason: "客户注销重复建档",
      findInTx: (tx, id) => (tx as { customer: { findFirst: typeof mocks.findFirst } }).customer.findFirst({ where: { id } }),
      updateInTx: (tx, id, deletedAt) =>
        (tx as { customer: { update: typeof mocks.update } }).customer.update({ where: { id }, data: { deletedAt } }),
      preDeleteCheck: async () => {},
      cascadeInTx: async () => ({ cascadedAttachments: 2 }),
      audit: { actorId: actor.id, before: { deletedAt: null } },
    });
    expect(res.id).toBe("c-1");
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const payload = mocks.audit.mock.calls[0]![1] as { after: Record<string, unknown> };
    expect(payload.after).toMatchObject({
      deleted: true,
      reason: "客户注销重复建档",
      cascadedAttachments: 2,
    });
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/soft-delete-reason.test.ts`
Expected: FAIL（`after.reason` 未透传）。

- [ ] **Step 3: 修改 `soft-delete.ts` 与 `customer/crud.ts`**

1. `server/services/soft-delete.ts`：
   - `SoftDeleteSpec` 类型中增加 `reason?: string;` 和 `cascadeInTx?: (tx: PrismaNS.TransactionClient, deletedAt: Date) => Promise<Record<string, number>>;`。
   - 在事务回调里 `await spec.updateInTx(...)` 之后、`audit(tx, ...)` 之前执行：
     ```ts
     const cascadeStats = spec.cascadeInTx ? await spec.cascadeInTx(tx, deletedAt) : {};
     ```
   - 把原 `after: { deleted: true }` 改为 `after: { deleted: true, reason: spec.reason ?? null, ...cascadeStats }`。

2. `server/services/customer/crud.ts`：
   - 新增私有辅助函数并在 `createCustomer`（在 `tx.customer.create` 之前）与 `updateCustomer`（读源码找到 update 函数位置，若 `input.unifiedSocialCreditCode !== undefined` 则检查）调用：

```ts
async function assertCreditCodeAvailable(
  tx: Prisma.TransactionClient,
  codeRaw: string | null | undefined,
  excludeId?: string
): Promise<string | null | undefined> {
  if (codeRaw === undefined) return undefined;
  const code = codeRaw?.trim() || null;
  if (code) {
    const dup = await tx.customer.findFirst({
      where: { unifiedSocialCreditCode: code, deletedAt: null, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { name: true },
    });
    if (dup) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `统一社会信用代码已被客户「${dup.name}」使用`, 422);
    }
  }
  return code;
}
```

   注意 `createCustomer` 外层若用 `rlsTransaction` 回调得到 `tx`，在 `tx.customer.create` 前调用 `const normalizedCreditCode = await assertCreditCodeAvailable(tx, input.unifiedSocialCreditCode);` 并将 `data` 里 `unifiedSocialCreditCode: input.unifiedSocialCreditCode || null` 改为 `unifiedSocialCreditCode: normalizedCreditCode || null`（具体以 `createCustomer` 现有 `input` 展开写法为准，确保显式字段不被后续展开覆盖——放展开运算符之后）。`updateCustomer` 中仅当 `input.unifiedSocialCreditCode !== undefined` 时调 `assertCreditCodeAvailable(tx, input.unifiedSocialCreditCode, id)` 并写规范化后的值（先读 `updateCustomer` 实现按其实际 tx 结构接入）。
   - `softDeleteCustomer(user: SessionUser, id: string, options?: { reason?: string })` 签名加可选第三参，并在 `softDelete(user, { ... })` 配置中传入 `reason: options?.reason`（原 `preDeleteCheck` ACTIVE 合同禁删逻辑保持不变）。

- [ ] **Step 4: 运行测试与客户校验回归**

Run: `npx vitest run tests/unit/server/soft-delete-reason.test.ts tests/api/customers-patch.test.ts tests/api/contract-soft-delete-child-data.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add server/services/soft-delete.ts server/services/customer/crud.ts tests/unit/server/soft-delete-reason.test.ts
git commit -m "feat(soft-delete): 软删支持删除原因与级联钩子并完善信用代码查重"
```

---

### Task 2: 合同级联软删与合同/客户删除预检 API

**Files:**
- Modify: `server/services/contract/crud.ts`（`softDeleteContract` 改造并新增 `getContractDeletePrecheck`）
- Modify: `server/services/customer/crud.ts`（新增 `getCustomerDeletePrecheck`）
- Modify: `app/api/contracts/[id]/route.ts` 与 `app/api/customers/[id]/route.ts`（DELETE 支持可选 JSON body）
- Create: `app/api/contracts/[id]/delete-precheck/route.ts` 与 `app/api/customers/[id]/delete-precheck/route.ts`
- Test: `tests/unit/server/contract-delete-cascade.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `softDelete`（`cascadeInTx`、`reason`）；`softDeleteContract` 原权限守门（`CONTRACT.DELETE` + ADMIN 业务限制）保持不动。
- Produces:
  - `getContractDeletePrecheck(user, id)` → `{ attachments, draftInvoices, plannedPayments, blocking: [{ label, count }], canDeleteDirectly, canCascadeDelete }`。
  - `softDeleteContract(user, id, options?: { reason?: string; includeAttachments?: boolean; includeDrafts?: boolean })`。
  - `getCustomerDeletePrecheck(user, id)` → `{ canDelete, blocking, closedContractCount, message }`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/contract-delete-cascade.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  invoiceGroupBy: vi.fn(async () => [] as Array<{ status: string; _count: { _all: number } }>),
  paymentGroupBy: vi.fn(async () => [] as Array<{ status: string; _count: { _all: number } }>),
  attachmentCount: vi.fn(async () => 0),
  attachmentUpdateMany: vi.fn(async () => ({ count: 1 })),
  attachmentFindMany: vi.fn(async () => [{ id: "att-1" }] as Array<{ id: string }>),
  invoiceUpdateMany: vi.fn(async () => ({ count: 1 })),
  paymentUpdateMany: vi.fn(async () => ({ count: 1 })),
  ocrDeleteMany: vi.fn(async () => ({ count: 0 })),
  contractFindFirst: vi.fn(),
  contractUpdate: vi.fn(),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

function makeTx() {
  return {
    contract: { findFirst: mocks.contractFindFirst, update: mocks.contractUpdate },
    invoice: { groupBy: mocks.invoiceGroupBy, updateMany: mocks.invoiceUpdateMany },
    payment: { groupBy: mocks.paymentGroupBy, updateMany: mocks.paymentUpdateMany },
    attachment: { count: mocks.attachmentCount, findMany: mocks.attachmentFindMany, updateMany: mocks.attachmentUpdateMany },
    contractOcrResult: { deleteMany: mocks.ocrDeleteMany },
  };
}

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    contract: { findFirst: mocks.contractFindFirst },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(makeTx())),
  },
}));

import { softDeleteContract, getContractDeletePrecheck } from "@/server/services/contract/crud";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;

describe("合同删除级联与硬阻碍规则", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.contractFindFirst.mockResolvedValue({ id: "c-1", status: "DRAFT", contractNo: "HT-1", deletedAt: null });
    mocks.contractUpdate.mockImplementation(async (args: { data: { deletedAt: Date } }) => ({ id: "c-1", deletedAt: args.data.deletedAt }));
    mocks.invoiceGroupBy.mockResolvedValue([]);
    mocks.paymentGroupBy.mockResolvedValue([]);
    mocks.attachmentCount.mockResolvedValue(1);
  });

  it("预检区分可级联附件与硬阻碍已开票/确认回款", async () => {
    mocks.invoiceGroupBy.mockResolvedValueOnce([
      { status: "DRAFT", _count: { _all: 1 } },
      { status: "ISSUED", _count: { _all: 2 } },
      { status: "VOIDED", _count: { _all: 1 } },
    ]);
    mocks.paymentGroupBy.mockResolvedValueOnce([{ status: "CONFIRMED", _count: { _all: 1 } }]);
    const r = await getContractDeletePrecheck(ADMIN, "c-1");
    expect(r.attachments).toBe(1);
    expect(r.draftInvoices).toBe(1);
    expect(r.canCascadeDelete).toBe(false);
    expect(r.blocking.length).toBe(3);
  });

  it("仅附件未勾选级联抛 409，勾选后只写附件 deletedAt 并清理 OCR 缓存", async () => {
    await expect(softDeleteContract(ADMIN, "c-1")).rejects.toMatchObject({
      status: 409, details: expect.objectContaining({ reason: "CASCADE_REQUIRED" }),
    });
    await softDeleteContract(ADMIN, "c-1", { includeAttachments: true, reason: "作废草稿" });
    const attArgs = mocks.attachmentUpdateMany.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined;
    expect(attArgs?.data.deletedAt).toBeInstanceOf(Date);
    expect(attArgs && "updatedById" in attArgs.data).toBe(false);
    expect(mocks.ocrDeleteMany).toHaveBeenCalled();
  });

  it("存在 ISSUED 发票时即使勾选 include 也拒绝且不碰附件", async () => {
    mocks.invoiceGroupBy.mockResolvedValue([{ status: "ISSUED", _count: { _all: 1 } }]);
    await expect(
      softDeleteContract(ADMIN, "c-1", { includeAttachments: true, includeDrafts: true })
    ).rejects.toMatchObject({ status: 403, errorCode: "ENTITY_IMMUTABLE" });
    expect(mocks.attachmentUpdateMany).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/contract-delete-cascade.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 service 与路由**

1. 在 `server/services/contract/crud.ts` 中增加统计与预检函数，并重写 `softDeleteContract`：

```ts
const INVOICE_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿", PENDING_FINANCE: "审批中", ISSUED: "已开具",
  REJECTED: "已驳回", VOIDED: "已作废", RED_FLUSHED: "已红冲",
};
const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PLANNED: "计划", PENDING_FINANCE: "待财务确认", CONFIRMED: "已确认",
  REJECTED: "已驳回", RECONCILED: "已对账", VOIDED: "已作废",
};

async function computeContractDeleteStats(db: Prisma.TransactionClient | typeof prisma, contractId: string) {
  const [attCount, invGroups, payGroups] = await Promise.all([
    db.attachment.count({ where: { contractId, deletedAt: null } }),
    db.invoice.groupBy({ by: ["status"], where: { contractId, deletedAt: null }, _count: { _all: true } }),
    db.payment.groupBy({ by: ["status"], where: { contractId, deletedAt: null }, _count: { _all: true } }),
  ]);
  let draftInvoices = 0, plannedPayments = 0;
  const blocking: Array<{ label: string; count: number }> = [];
  for (const g of invGroups) {
    if (g.status === "DRAFT") draftInvoices += g._count._all;
    else blocking.push({ label: `${INVOICE_STATUS_LABELS[g.status] ?? g.status}发票`, count: g._count._all });
  }
  for (const g of payGroups) {
    if (g.status === "PLANNED") plannedPayments += g._count._all;
    else blocking.push({ label: `${PAYMENT_STATUS_LABELS[g.status] ?? g.status}回款`, count: g._count._all });
  }
  return { attachments: attCount, draftInvoices, plannedPayments, blocking };
}

export type ContractDeletePrecheck = {
  attachments: number; draftInvoices: number; plannedPayments: number;
  blocking: Array<{ label: string; count: number }>;
  canDeleteDirectly: boolean; canCascadeDelete: boolean;
};

export async function getContractDeletePrecheck(user: SessionUser, id: string): Promise<ContractDeletePrecheck> {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.DELETE);
  if (user.roleCode !== "ADMIN") throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可删除合同", 403);
  const existing = await prisma.contract.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  const s = await computeContractDeleteStats(prisma, id);
  const hasCascade = s.attachments + s.draftInvoices + s.plannedPayments > 0;
  return { ...s, canDeleteDirectly: !hasCascade && s.blocking.length === 0, canCascadeDelete: hasCascade && s.blocking.length === 0 };
}

export async function softDeleteContract(
  user: SessionUser,
  id: string,
  options?: { reason?: string; includeAttachments?: boolean; includeDrafts?: boolean }
) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.DELETE);
  if (user.roleCode !== "ADMIN") throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可删除合同", 403);
  const existing = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, status: true, contractNo: true },
  });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  let stats = { attachments: 0, draftInvoices: 0, plannedPayments: 0 };
  return softDelete(user, {
    entity: "Contract",
    id,
    reason: options?.reason,
    findInTx: (tx, contractId) => tx.contract.findFirst({
      where: { id: contractId, deletedAt: null }, select: { id: true, deletedAt: true },
    }),
    preDeleteCheck: async (tx) => {
      const s = await computeContractDeleteStats(tx, id);
      stats = { attachments: s.attachments, draftInvoices: s.draftInvoices, plannedPayments: s.plannedPayments };
      if (s.blocking.length > 0) {
        const desc = s.blocking.map((b) => `${b.label} ${b.count}`).join("、");
        throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, `合同存在${desc}，不可删除（请走合同关闭流程）`, 403);
      }
      if (!options?.includeAttachments && s.attachments > 0) {
        throw new ApiError(ERROR_CODES.CONFLICT, `合同下还有 ${s.attachments} 个附件，请确认是否一并删除`, 409, {
          reason: "CASCADE_REQUIRED", attachments: s.attachments, draftInvoices: s.draftInvoices, plannedPayments: s.plannedPayments,
        });
      }
      if (!options?.includeDrafts && (s.draftInvoices > 0 || s.plannedPayments > 0)) {
        throw new ApiError(ERROR_CODES.CONFLICT, `合同下还有 ${s.draftInvoices} 份草稿发票 / ${s.plannedPayments} 条回款计划，请确认是否一并删除`, 409, {
          reason: "CASCADE_REQUIRED", attachments: s.attachments, draftInvoices: s.draftInvoices, plannedPayments: s.plannedPayments,
        });
      }
    },
    updateInTx: (tx, contractId, deletedAt, actorId) => tx.contract.update({
      where: { id: contractId }, data: { deletedAt, updatedById: actorId }, select: { id: true, deletedAt: true },
    }),
    cascadeInTx: async (tx, deletedAt) => {
      let cascadedAttachments = 0, cascadedDraftInvoices = 0, cascadedPlannedPayments = 0;
      if (options?.includeAttachments && stats.attachments > 0) {
        const atts = await tx.attachment.findMany({ where: { contractId: id, deletedAt: null }, select: { id: true } });
        const ids = atts.map((a) => a.id);
        if (ids.length > 0) {
          const r = await tx.attachment.updateMany({ where: { id: { in: ids } }, data: { deletedAt } });
          cascadedAttachments = r.count;
          await tx.contractOcrResult.deleteMany({ where: { attachmentId: { in: ids } } });
        }
      }
      if (options?.includeDrafts) {
        const ir = await tx.invoice.updateMany({ where: { contractId: id, status: "DRAFT", deletedAt: null }, data: { deletedAt, updatedById: user.id } });
        cascadedDraftInvoices = ir.count;
        const pr = await tx.payment.updateMany({ where: { contractId: id, status: "PLANNED", deletedAt: null }, data: { deletedAt, updatedById: user.id } });
        cascadedPlannedPayments = pr.count;
      }
      return { cascadedAttachments, cascadedDraftInvoices, cascadedPlannedPayments };
    },
    audit: { actorId: user.id, before: { status: existing.status, contractNo: existing.contractNo } },
  });
}
```

2. `customer/crud.ts` 增加 `getCustomerDeletePrecheck(user, id)`（`CUSTOMER.DELETE` 权限 + `ownerEq` 查客户，统计未删 ACTIVE 合同 `active` 与非 ACTIVE 合同 `closedContractCount`；`active > 0` 则 `canDelete: false` 并说明进行中合同数，否则 `canDelete: true` 并说明信用代码释放与历史合同数量）。

3. 两个 DELETE route 安全解析可选 JSON body 并透传：

```ts
const body = (await req.json().catch(() => ({}))) as { reason?: unknown; includeAttachments?: unknown; includeDrafts?: unknown };
const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 200) : undefined;
```

   合同调 `softDeleteContract(user, id, { reason, includeAttachments: body.includeAttachments === true, includeDrafts: body.includeDrafts === true })`，客户调 `softDeleteCustomer(user, id, { reason })`。两个 precheck 路由写标准 GET 薄壳（`requireSession` → service → `ok`/`err`）。

4. 读 `tests/api/contract-soft-delete-child-data.test.ts`，将"仅有附件期望 403 拒删"的旧断言更新为"未勾选级联 409 / 勾选后 200 且附件同批软删"新契约，保留非草稿发票拒删断言。

- [ ] **Step 4: 运行测试**

Run: `npx vitest run tests/unit/server/contract-delete-cascade.test.ts tests/api/contract-soft-delete-child-data.test.ts tests/api/contract-crud-audit.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add server/services/contract/crud.ts server/services/customer/crud.ts "app/api/contracts/[id]/route.ts" "app/api/customers/[id]/route.ts" "app/api/contracts/[id]/delete-precheck/route.ts" "app/api/customers/[id]/delete-precheck/route.ts" tests/unit/server/contract-delete-cascade.test.ts tests/api/contract-soft-delete-child-data.test.ts
git commit -m "feat(contract): 合同支持预检后级联软删附件与草稿并开放删除原因"
```

---

### Task 3: 附件软删补审计 + 业务回收站 4 实体精确分页列表

**Files:**
- Modify: `server/storage/presign.ts`（`markAttachmentSoftDeleted` 补 audit，2 个调用点传 `userId`）
- Modify: `server/services/admin/trash.ts`（重写 `getTrashList`；`restoreRecord` 暂保留旧实现但权限改 `SYSTEM_DATA.UPDATE` 供 Task 4 替换）
- Modify: `app/api/admin/trash/route.ts`（GET 传查询参数）
- Test: `tests/unit/server/trash-list.test.ts`

**Interfaces:**
- Consumes: `requirePermission`、`SYSTEM_DATA`；`Customer / Contract / Attachment / Announcement` 模型字段。
- Produces:
  - `export type TrashEntityType = "Customer" | "Contract" | "Attachment" | "Announcement"`
  - `export type TrashItem = { id: string; entityType: TrashEntityType; name: string; codeLabel: string; statusText: string; deletedAt: string; deletedBy: { name: string; employeeNo: string } | null; reason: string | null; parentDeleted: boolean; relationNote: string }`
  - `getTrashList(user: SessionUser, params?: { entityType?: string; keyword?: string; from?: Date; to?: Date; page?: number; pageSize?: number }): Promise<{ list: TrashItem[]; total: number; page: number; pageSize: number; counts: Record<TrashEntityType, number> }>`（先 `rg "getTrashList\(" app tests` 确认调用点只有 trash 路由）。
  - 纯函数 `mergeTrashPage<T extends { id: string; deletedAt: string }>(groups: T[][], skip: number, take: number): T[]`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/trash-list.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  customerFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  contractFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  attachmentFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  announcementFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  count: vi.fn(async () => 0),
  logFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  userFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    customer: { findMany: mocks.customerFindMany, count: mocks.count, groupBy: vi.fn(async () => []) },
    contract: { findMany: mocks.contractFindMany, count: mocks.count },
    attachment: { findMany: mocks.attachmentFindMany, count: mocks.count },
    announcement: { findMany: mocks.announcementFindMany, count: mocks.count },
    operationLog: { findMany: mocks.logFindMany },
    user: { findMany: mocks.userFindMany },
  },
}));

import { getTrashList, mergeTrashPage } from "@/server/services/admin/trash";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const OPS = { id: "ops-1", roleCode: "OPS" } as unknown as SessionUser;

describe("业务回收站 4 实体列表", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ, ACTION.UPDATE] }]);
    mocks.count.mockResolvedValue(0);
    mocks.customerFindMany.mockResolvedValue([]);
    mocks.contractFindMany.mockResolvedValue([]);
    mocks.attachmentFindMany.mockResolvedValue([]);
    mocks.announcementFindMany.mockResolvedValue([]);
    mocks.logFindMany.mockResolvedValue([]);
    mocks.userFindMany.mockResolvedValue([]);
  });

  it("mergeTrashPage 按 deletedAt 降序 id 降序精确截取当前页", () => {
    const g1 = [{ id: "a", deletedAt: "2026-12-01T00:00:00.000Z" }, { id: "b", deletedAt: "2026-12-03T00:00:00.000Z" }];
    const g2 = [{ id: "c", deletedAt: "2026-12-02T00:00:00.000Z" }];
    expect(mergeTrashPage([g1, g2], 1, 2).map((x) => x.id)).toEqual(["c", "a"]);
  });

  it("SALES 无 SYSTEM_DATA 时 403；OPS 有权限时返回分页结构与 counts", async () => {
    const sales = { id: "s1", roleCode: "SALES" } as unknown as SessionUser;
    await expect(getTrashList(sales)).rejects.toMatchObject({ status: 403 });
    const r = await getTrashList(OPS, { page: 1, pageSize: 20 });
    expect(r).toMatchObject({ total: 0, page: 1, pageSize: 20, list: [] });
    expect(Object.keys(r.counts).sort()).toEqual(["Announcement", "Attachment", "Contract", "Customer"]);
  });

  it("提取删除人（查软删审计 actor）与 reason", async () => {
    mocks.customerFindMany.mockResolvedValueOnce([
      { id: "c1", code: "KH01", name: "客户甲", unifiedSocialCreditCode: null, updatedById: "u-other", deletedAt: new Date("2026-12-28T00:00:00Z") },
    ]);
    mocks.count.mockResolvedValueOnce(1);
    mocks.logFindMany.mockResolvedValueOnce([
      { entity: "Customer", entityId: "c1", actorId: "admin-x", at: new Date("2026-12-28T00:00:01Z"), diff: { after: { deleted: true, reason: "重复建档" } } },
    ]);
    mocks.userFindMany.mockResolvedValueOnce([{ id: "admin-x", name: "王管", employeeNo: "E001" }]);
    const r = await getTrashList(OPS, { entityType: "Customer", page: 1, pageSize: 20 });
    expect(r.list[0]?.deletedBy).toEqual({ name: "王管", employeeNo: "E001" });
    expect(r.list[0]?.reason).toBe("重复建档");
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/trash-list.test.ts`
Expected: FAIL（`mergeTrashPage` 未导出或旧函数返回裸数组）。

- [ ] **Step 3: 实现附件审计与 `trash.ts` 列表重写**

1. `server/storage/presign.ts`（顶部无 `audit` import 则补 `import { audit } from "@/server/audit";`）把 `markAttachmentSoftDeleted` 改为：

~~~ts
async function markAttachmentSoftDeleted(attachmentId: string, actorUserId: string): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const att = await tx.attachment.update({ where: { id: attachmentId }, data: { deletedAt: now } });
    await tx.contractOcrResult.deleteMany({ where: { attachmentId } });
    await audit(tx, {
      actorId: actorUserId,
      action: "ATTACHMENT_SOFT_DELETE",
      entity: "Attachment",
      entityId: attachmentId,
      before: { originalName: att.originalName },
      after: { deleted: true, deletedAt: now.toISOString() },
    });
  });
}
~~~

   把 `softDeleteAttachment` 里两处 `await markAttachmentSoftDeleted(attachmentId);` 改为 `await markAttachmentSoftDeleted(attachmentId, userId);`。

2. 重写 `server/services/admin/trash.ts` 的列表与配置部分（`restoreRecord` 的旧实现保留在文件下半部供 Task 4 替换，把它的权限行改为 `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE)` 并保留其内部用到的局部 `ENTITY_CONFIG`——若共用顶层 `ENTITY_CONFIG` 被改名导致编译报错，在 Task 3 直接把旧 `ENTITY_CONFIG` 重命名为 `LEGACY_RESTORE_CONFIG` 供旧 `restoreRecord` 临时引用，Task 4 删除它）：
   - `TRASH_ENTITY_TYPES = ["Customer", "Contract", "Attachment", "Announcement"] as const`；`ACTION_MAP` 软删审计 action 精确映射（`CUSTOMER_SOFT_DELETE` / `CONTRACT_SOFT_DELETE` / `ATTACHMENT_SOFT_DELETE` / `ANNOUNCEMENT_DELETE`）。
   - `mergeTrashPage`：`groups.flat()` 按 `b.deletedAt.localeCompare(a.deletedAt)` 排序（相等时 `b.id.localeCompare(a.id)`），`slice(skip, skip + take)`。
   - `getTrashList`：权限 `requirePermission(..., RESOURCE.SYSTEM_DATA, ACTION.READ)`；`page = Math.max(1, params.page ?? 1)`，`pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20))`，`skip = (page - 1) * pageSize`；构造各类型 `where`（`deletedAt: { not: null, ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) }` + keyword 对应字段 OR）；并发查 4 类型 `count` 得完整 `counts`，若传单一合法 `entityType` 只查该类型 `findMany({ skip, take: pageSize, orderBy })` 并以该类型 count 为 `total`；否则 4 类型各 `findMany({ skip: 0, take: skip + pageSize, orderBy })` 经 `mergeTrashPage` 合并，`total` 为 4 个 count 之和。
   - 映射行字段（时间 `.toISOString()`）：`Customer`（`name`、`codeLabel: code`）、`Contract`（`name: title || contractNo`、`codeLabel: contractNo`、状态中文、`parentDeleted: Boolean(customer?.deletedAt)`、`relationNote` 客户名及已删提示）、`Attachment`（`name: originalName`、`codeLabel` 大小 KB、`relationNote` 所属合同号或发票/员工附件归属）、`Announcement`（`name: title`、`codeLabel` 发布时间、`statusText` 置顶/公告）。
   - 删除人/原因：一次 `operationLog.findMany`（`where: { OR: orConds }`（4 类型各一条 `{ entity, entityId: { in: ids }, action }`），`orderBy: { at: "desc" }`）→ 取首条按 `${entity}:${entityId}` 建 Map → 批量查 `user` 补姓名工号；无审计时 `Customer`/`Contract` 回退 `updatedById` 查用户，附件/公告不回退上传人或发布人；`reason` 从 `diff.after?.reason` 取且过滤 `"***REDACTED***"` / `"<redacted>"` / 空串。

3. `app/api/admin/trash/route.ts`：`GET(req: Request)` 用 zod 解析 URL query（`entityType` 4 枚举可选、`keyword` 可选、`from/to` ISO datetime 可选、`page` 默认 1、`pageSize` 默认 20 上限 100），调 `getTrashList` 返回 `ok(data)`。

- [ ] **Step 4: 运行新测试**

Run: `npx vitest run tests/unit/server/trash-list.test.ts && npx tsc --noEmit`
Expected: 新单测 PASS、`tsc` 通过（若旧回收站 API 测试因列表新结构失败，记入 Task 4 同步更新并在此确认文件名单）。

- [ ] **Step 5: Commit**

~~~bash
git add server/storage/presign.ts server/services/admin/trash.ts app/api/admin/trash/route.ts tests/unit/server/trash-list.test.ts
git commit -m "feat(trash): 回收站覆盖 4 类真实软删数据并补齐删除人原因与精确分页"
~~~

---

### Task 4: 恢复预检、事务恢复与批量恢复接口（含真实 PG 集成测试）

**Files:**
- Modify: `server/services/admin/trash.ts`（替换旧 `restoreRecord` 实现但保留同名导出签名包装；删除 Task 3 的 `LEGACY_RESTORE_CONFIG`）
- Create: `app/api/admin/trash/preflight/route.ts`
- Create: `app/api/admin/trash/restore/route.ts`
- Modify: `app/api/admin/trash/route.ts`（POST 保持 `{ entityType, id }` → `{ restored, name }`）
- Test: `tests/api/trash-redesign.test.ts`（连本地真实 PG 的集成测试，沿用 `tests/api` 的 `TAG` 自清理模式；DB 不可达自动 skip）与 `tests/unit/server/trash-preflight.test.ts`

**Interfaces:**
- Consumes: `prisma`（Serializable 事务、`$executeRaw` 行锁）、`Customer / Contract / Attachment / Announcement` 字段、信用代码格式校验（从 `lib/validators/customer.ts` 找 `unifiedSocialCreditCode` 的 zod 规则或直接检查 18 位正则 `/^[0-9A-Z]{18}$/` 若非空——先读 `lib/validators/customer.ts` 确认现有信用代码正则常量并复用）。
- Produces:
  - `preflightTrashRestore(user: SessionUser, items: Array<{ entityType: string; id: string }>): Promise<{ results: TrashPreflightItem[] }>`（`SYSTEM_DATA.UPDATE`）。
  - `TrashPreflightItem = { entityType: TrashEntityType | string; id: string; label: string; canRestore: boolean; error?: string; conflicts: Array<{ field: "contractNo" | "unifiedSocialCreditCode"; label: string; currentValue: string; suggestedValue: string }>; parent?: { entityType: string; id: string; label: string; isDeleted: boolean }; requiresParentRestore?: boolean }`。
  - `restoreTrashItems(user: SessionUser, items: RestoreItemInput[]): Promise<{ succeeded: Array<{ entityType: string; id: string; name: string }>; failed: Array<{ entityType: string; id: string; name: string; reason: string }>; succeededCount: number; failedCount: number }>`（每条独立事务串行处理）。
  - `restoreRecord(user, entityType, id)` 返回 `{ restored: true, name }`（内部调 `restoreTrashItems` 单条，若 `failedCount > 0` 抛 422 `CONFLICT` 携带该失败 reason）。

- [ ] **Step 1: 先读信用代码正则并编写单测（预检纯逻辑部分）**

执行 `rg -n "unifiedSocialCreditCode" lib/validators/customer.ts -A 6` 确认信用代码校验正则/消息。编写 `tests/unit/server/trash-preflight.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  customerFindUnique: vi.fn(),
  customerFindFirst: vi.fn(),
  contractFindUnique: vi.fn(),
  contractFindFirst: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    customer: { findUnique: mocks.customerFindUnique, findFirst: mocks.customerFindFirst },
    contract: { findUnique: mocks.contractFindUnique, findFirst: mocks.contractFindFirst },
    attachment: { findUnique: vi.fn() },
    announcement: { findUnique: vi.fn() },
  },
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(async () => ({})) }));

import { preflightTrashRestore } from "@/server/services/admin/trash";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "a1", roleCode: "ADMIN" } as unknown as SessionUser;

describe("恢复预检冲突与父级判断", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions("ADMIN", [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ, ACTION.UPDATE, ACTION.DELETE] }]);
  });

  it("合同号已被占用时返回 conflicts 与建议新编号，父客户已删时 requiresParentRestore=true", async () => {
    mocks.contractFindUnique.mockResolvedValueOnce({ id: "c1", contractNo: "HT-100", customerId: "cust1", deletedAt: new Date(), customer: { name: "客户A", deletedAt: new Date() } });
    mocks.contractFindFirst.mockResolvedValueOnce({ id: "other" }); // 查重发现被占
    const { results } = await preflightTrashRestore(ADMIN, [{ entityType: "Contract", id: "c1" }]);
    expect(results[0]?.canRestore).toBe(true);
    expect(results[0]?.conflicts[0]).toMatchObject({ field: "contractNo", currentValue: "HT-100" });
    expect(results[0]?.conflicts[0]?.suggestedValue).toBeTruthy();
    expect(results[0]?.suggestedValue).not.toBe("HT-100");
    expect(results[0]?.requiresParentRestore).toBe(true);
  });

  it("已恢复（deletedAt 为 null）的记录预检 canRestore=false", async () => {
    mocks.contractFindUnique.mockResolvedValueOnce({ id: "c2", contractNo: "HT-101", customerId: "cust1", deletedAt: null, customer: { name: "客户A", deletedAt: null } });
    const { results } = await preflightTrashRestore(ADMIN, [{ entityType: "Contract", id: "c2" }]);
    expect(results[0]?.canRestore).toBe(false);
  });
});
~~~

- [ ] **Step 2: 运行单测确认失败**

Run: `npx vitest run tests/unit/server/trash-preflight.test.ts`
Expected: FAIL（`preflightTrashRestore` 未导出）。

- [ ] **Step 3: 实现预检、恢复事务与 3 个接口**

在 `server/services/admin/trash.ts` 实现（删除 `LEGACY_RESTORE_CONFIG`）：

1. `preflightTrashRestore`：先 `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE)`；遍历 `items`（最多 100 个）逐项构造 `TrashPreflightItem`：
   - `entityType` 非 4 合法类型 → `canRestore: false, error: "不支持的回收类型"`（注意 `Invoice`/`Payment` 也不在合法类型内）。
   - `Customer`：`findUnique({ where: { id } })`；`!row || !row.deletedAt` → `canRestore: false`；信用代码非空时 `customer.findFirst({ where: { unifiedSocialCreditCode: row.unifiedSocialCreditCode, deletedAt: null, id: { not: row.id } } })` 非空则加入 `conflicts`（`field: "unifiedSocialCreditCode"`、`label: "统一社会信用代码"`、`currentValue: row.unifiedSocialCreditCode`、`suggestedValue: ""`）。
   - `Contract`：`findUnique({ where: { id }, include: { customer: { select: { name: true, deletedAt: true } } } })`；`contractNo` 调内部 `suggestContractNo(txOrDb, baseNo, excludeId)` 查重：当存在未删同号记录时生成建议值 `base.slice(0, 46) + "-R"`（50 字内，若还撞递增 `-R2` 等最多试 20 次，找不到可用建议值给 `""` 让用户手填）；`customer.deletedAt` 非空则 `parent = { entityType: "Customer", id: customerId, label: customer.name, isDeleted: true }` 且 `requiresParentRestore = true`。
   - `Attachment`：`findUnique`（无 `include` 关联需要时 `include: { contract: { select: { deletedAt: true, contractNo: true } } }`），`name = originalName`，若所属合同已删在返回结构中附带提示（可用 `parent` 带 `isDeleted: true` 但 `requiresParentRestore` 不设 true，允许单独恢复附件）。
   - `Announcement`：`findUnique` 取 `title`。
   - `canRestore` 在记录仍处于软删状态时为 `true`（即使存在 `conflicts` 也允许用户通过 `overrides` 修复后恢复；`conflicts.length > 0` 时前端必须要求用户填写 `overrides` 值或选择建议值才能提交）。

2. `restoreTrashItems(user, items)`：
   - `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE)`。
   - 结果容器 `succeeded` / `failed`；**串行** `for (const item of items)`：内部调用 `restoreOneInTx(actorId, item)`，捕获异常把 `e.message` 放入 `failed`（`name` 取预检/读取时的名称兜底 `item.id`）。
   - `restoreOneInTx` 在 `prisma.$transaction(async tx => { ... }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 5000, timeout: 20000 })` 内执行，捕获 `P2002` 转成友好中文错误（合同提示"合同编号已被占用，请修改编号后再恢复"、客户提示"统一社会信用代码已被占用，请修改后再恢复"）：
     - 用 `tx.$queryRaw` 按类型执行 `SELECT id FROM "Customer" WHERE id = ${id} FOR UPDATE`（或对应表名）锁行，然后重新查当前行（含 `contractNo`、`deletedAt`、`customer` 等必要字段），若 `!row || !row.deletedAt` 抛 `"记录不存在或已被恢复"`。
     - **父级处理**：
       - `Contract` 且 `customer.deletedAt != null`：若 `!item.restoreWithParent` 抛 `"所属客户也在回收站，请勾选同时恢复所属客户"`；否则在同一事务内先检查父客户信用代码是否与未删记录冲突（若冲突抛 `"父客户的信用代码已被占用，请先单独恢复客户并处理冲突"`），再 `tx.customer.update({ where: { id: customerId }, data: { deletedAt: null, updatedById: actorId } })`。
       - `Attachment` 若 `contractId` 且所属合同已软删：允许恢复附件本身（`deletedAt: null`）。
     - **overrides 与主表更新**：
       - `Contract`：若 `item.overrides?.contractNo` 非空 trim 后使用（校验长度 1～50），先查是否与其它未删合同撞号（撞则抛 `"新合同编号已被使用"`），再更新 `{ deletedAt: null, updatedById: actorId, ...(newNo ? { contractNo: newNo } : {}) }`；若原 `contractNo` 未给 override 但被其它未删占用则预检冲突兜底抛 `"合同编号已被其他记录占用，请修改编号后恢复"`。
       - `Customer`：`item.overrides?.unifiedSocialCreditCode` 若显式提供则 trim 后空串转 `null`，非空校验正则并查未删冲突（排除自身）；`overrides` 未传该字段时，检查原信用代码是否已被未删记录占用（占用则抛冲突提示），不占用则保留原值。更新 `{ deletedAt: null, updatedById: actorId, ...(显式传了信用代码 ? { unifiedSocialCreditCode: 新值 } : {}) }`。
       - `Attachment` / `Announcement`：只更新 `{ deletedAt: null }`。
     - **连带恢复同批子项（仅 Contract）**：用主合同**原始 `row.deletedAt`** 精确等值条件：
       - `tx.attachment.updateMany({ where: { contractId: id, deletedAt: row.deletedAt }, data: { deletedAt: null } })`
       - `tx.invoice.updateMany({ where: { contractId: id, status: "DRAFT", deletedAt: row.deletedAt }, data: { deletedAt: null, updatedById: actorId } })`
       - `tx.payment.updateMany({ where: { contractId: id, status: "PLANNED", deletedAt: row.deletedAt }, data: { deletedAt: null, updatedById: actorId } })`
       - 累加为 `restoredChildCounts = { attachments, invoices, payments }`（注意：`Attachment` 只写 `deletedAt`）。
     - **写审计**：`await audit(tx, { actorId, action: "TRASH_RESTORE", entity: rowEntityType, entityId: id, before: { deleted: true, deletedAt: row.deletedAt.toISOString() }, after: { deleted: false, restoredChildCounts, ...(overrides ? { overrides } : {}), statusPreserved: true } })`。
     - 返回该条 `{ entityType, id, name }` 推入 `succeeded`。

3. `restoreRecord(user, entityType, id)` 包装：调 `restoreTrashItems(user, [{ entityType, id }])`，若 `failed.length > 0` 抛 `new ApiError(ERROR_CODES.CONFLICT, failed[0]!.reason, 422)`，否则返回 `{ restored: true, name: succeeded[0]!.name }`。

4. 新建 `app/api/admin/trash/preflight/route.ts` 与 `restore/route.ts`（Zod 校验 body；`preflight` 同时支持单条 `{ entityType, id }` 与 `{ items }`，用 zod union 或 normalize 成数组后调 service 统一返回 `{ results }`）。`app/api/admin/trash/route.ts` 的 POST 保持原 schema 和 `restoreRecord(user, input.entityType, input.id)` 调用不变。

- [ ] **Step 4: 编写并运行真实 PG 集成测试**

创建 `tests/api/trash-redesign.test.ts`，完全仿照 `tests/api` 其它文件的 `beforeAll`（`prisma.$queryRaw\`SELECT 1\`` 设 `dbReachable`）+ `afterAll` 清理 `TAG` 数据（清理顺序：先物理清理测试创建的软删记录、再删测试客户/用户，注意 `Contract` 删不掉有子项时可按 id 直接 `prisma.contract.deleteMany` 测试行、`Attachment` 测试行先删 `contractOcrResult` 再删，最后删客户；管理员 `SessionUser` 用 `{ id: 真实adminUserId, employeeNo: ..., name: ..., email: ..., roleCode: "ADMIN", permissions: [] }` 构造，并在 `beforeAll` 里 `setRuntimePermissions("ADMIN", ROLE_PERMISSIONS.ADMIN)` 保证权限缓存就绪）。用例必须覆盖：

1. 合同带 1 个附件时 `softDeleteContract(admin, id)` 抛 409；传 `{ includeAttachments: true, reason: "误建合同" }` 后合同和附件 `deletedAt` 相等且不为 null；预检通过；`restoreTrashItems` 恢复后合同 `deletedAt` 为 null、附件恢复为 null、`reason` 在 `TRASH_RESTORE` 前一条软删审计里可见。
2. 合同删掉后手工新建同 `contractNo` 合同成功（部分唯一索引放行），恢复旧合同时预检返回冲突，`overrides: { contractNo: 新编号 }` 恢复成功且 `contractNo` 已更新。
3. 客户信用代码软删后可新建同信用代码新客户；恢复旧客户预检报信用代码冲突，给 `overrides: { unifiedSocialCreditCode: null }`（或新值）恢复成功。
4. 父客户先软删（仅无 ACTIVE 合同时可软删），合同也软删（通过直接 tx update 或构造场景），未传 `restoreWithParent` 恢复失败，传 `restoreWithParent: true` 后两者一起恢复；批量恢复混入 1 条不存在 id 时 `succeededCount` 与 `failedCount` 都正确。

Run: `npx vitest run tests/unit/server/trash-preflight.test.ts tests/api/trash-redesign.test.ts`
Expected: PASS（本地 `qitai-postgres` 在跑，`dbReachable` 应为 true 而非 skip）。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/admin/trash.ts app/api/admin/trash/route.ts app/api/admin/trash/preflight/route.ts app/api/admin/trash/restore/route.ts tests/unit/server/trash-preflight.test.ts tests/api/trash-redesign.test.ts
git commit -m "feat(trash): 实现带冲突预检与级联子项恢复的安全事务恢复"
~~~

---

### Task 5: 消息归档/回收权限收口 `SYSTEM_DATA` + 留存规则与手动维护接口

**Files:**
- Modify: `server/services/message/index.ts`（5 个管理专用函数权限替换）
- Modify: `server/services/admin/trash.ts`（追加 `getTrashRetentionRules(user)`）
- Create: `app/api/admin/trash/retention-rules/route.ts`
- Create: `app/api/admin/trash/run-maintenance/route.ts`
- Test: `tests/unit/server/trash-retention-rules.test.ts` 与更新 `tests/api/admin-messages-archive.test.ts`（如需适配文案）

**Interfaces:**
- Consumes: `requirePermission`、`RESOURCE.SYSTEM_DATA`、`getConfig` / `ensureConfigFresh`、`executeJob`（Batch 1）。
- Produces:
  - `getTrashRetentionRules(user: SessionUser): Promise<{ archiveAfterReadDays: number; purgeDeletedAfterDays: number; purgeNext7DaysCount: number; overduePurgeCount: number; archivePendingEstimate: number }>`（`SYSTEM_DATA.READ`）。
  - `server/services/message/index.ts` 中以下 5 个函数替换硬编码 `if (user.roleCode !== "ADMIN")` 为精确权限：
    - `listArchivedMessages`（约 499 行）→ `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.READ)`（同时若函数内还有 `RESOURCE.MESSAGE` 权限行保留与否：直接替换 `if` 块为 `requirePermission(..., SYSTEM_DATA, READ)`，因为 ADMIN 有全部权限；确保文件顶部已 import `RESOURCE`（第 16 行已 import `requirePermission`，检查 `RESOURCE, ACTION` 是否已 import，没有则补）。
    - `restoreArchivedToInbox`（约 596 行）→ `SYSTEM_DATA.UPDATE`
    - `adminRestoreRecycled`（约 636 行）→ `SYSTEM_DATA.UPDATE`
    - `adminPurgeRecycled`（约 666 行）→ `SYSTEM_DATA.DELETE`
    - `listUsersForFilter`（约 698 行）→ `SYSTEM_DATA.READ`
    注意保留其余普通用户消息函数（第 145-388 行用 `RESOURCE.MESSAGE` 和 `725/781/807` 行用户维度函数）**完全不动**。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/trash-retention-rules.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ count: vi.fn(async () => 5) }));
vi.mock("@/server/db/prisma", () => ({ prisma: { message: { count: mocks.count } } }));
vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((k: string) => (k === "message.archiveAfterReadDays" ? 90 : 30)),
}));

import { getTrashRetentionRules } from "@/server/services/admin/trash";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

describe("消息留存规则预览", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.count.mockResolvedValue(7);
  });
  it("按参数引擎天数计算并返回 5 项统计，权限为 SYSTEM_DATA.READ", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] }]);
    const ops = { id: "ops", roleCode: "OPS" } as unknown as SessionUser;
    const r = await getTrashRetentionRules(ops);
    expect(r).toEqual({
      archiveAfterReadDays: 90, purgeDeletedAfterDays: 30,
      purgeNext7DaysCount: 7, overduePurgeCount: 7, archivePendingEstimate: 7,
    });
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/trash-retention-rules.test.ts`
Expected: FAIL（`getTrashRetentionRules` 未导出）。

- [ ] **Step 3: 实现 service 与路由并跑消息归档测试**

1. 在 `server/services/admin/trash.ts` 实现 `getTrashRetentionRules`：`requirePermission(..., SYSTEM_DATA.READ)`，`await ensureConfigFresh()`，取两个天数 `a` 和 `p`；`now = Date.now()`；三个 `prisma.message.count` 并行：
   - `purgeNext7DaysCount`：`{ deletedAt: { not: null, lte: new Date(now - (p - 7) * 86400_000), gt: new Date(now - p * 86400_000) } }`（当 `p < 7` 时"未来 7 天"会覆盖全部未超期消息，表达式在 `p <= 7` 时简化为 `deletedAt > new Date(now - p * 86400_000)`（未来 7 天内只要会到期即全部未超期软删消息——用 `p - 7` 为负数时直接不加 `gt` 边界更严谨：构造 `gt` 条件当 `p - 7 > 0` 时才加）。
   - `overduePurgeCount`：`{ deletedAt: { not: null, lte: new Date(now - p * 86400_000) } }`。
   - `archivePendingEstimate`：`{ readAt: { not: null, lte: new Date(now - a * 86400_000) }, deletedAt: null }`。

2. 创建两个路由（均 `requireSession` + `runWithRequestContext`）：
   - `retention-rules/route.ts`：`GET` → `ok(await getTrashRetentionRules(user))`。
   - `run-maintenance/route.ts`：`POST` zod `z.object({ task: z.enum(["message-archive", "message-recycle-purge"]) })` → 先 `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE)`（或直接调 `executeJob` 前显式校验 `SYSTEM_DATA.UPDATE`）→ `const r = await executeJob({ code: body.task, triggerType: "MANUAL", actorId: user.id, force: true }); return ok({ jobRun: r.jobRun, skipped: r.skipped });`。

3. 修改 `server/services/message/index.ts` 的 5 处权限（按 Interfaces 行号与函数名定位精确替换 `if` 块）。Run 验证：
Run: `npx vitest run tests/unit/server/trash-retention-rules.test.ts tests/api/admin-messages-archive.test.ts tests/api/messages-recycle.test.ts tests/api/messages-read-clear.test.ts`
Expected: PASS（若 `admin-messages-archive.test.ts` 有测试设 `runtimePermissions` 残留导致 ADMIN 被拒，在测试 `beforeEach` 调 `_resetRuntimePermissionsForTests()` 或在测试里给非 ADMIN 授权场景补充新用例：新增一个用例验证"被授 `SYSTEM_DATA.READ` 的非 ADMIN 角色可以调用 GET `/api/admin/messages-archive` 返回 200"，直接证明硬编码已去除！）。

- [ ] **Step 4: Commit**

~~~bash
git add server/services/message/index.ts server/services/admin/trash.ts app/api/admin/trash/retention-rules/route.ts app/api/admin/trash/run-maintenance/route.ts tests/unit/server/trash-retention-rules.test.ts tests/api/admin-messages-archive.test.ts
git commit -m "feat(messages): 消息归档与回收权限收口 SYSTEM_DATA 并新增留存规则接口"
~~~

---

### Task 6: 业务回收站 Tab（`BusinessTrashTab`）与业务删除确认弹窗

**Files:**
- Create: `app/(app)/admin/trash/_components/BusinessTrashTab.tsx`
- Create: `components/business/entity-delete-button.tsx`（供客户/合同现有删除按钮替换或复用的受控弹窗确认组件）
- Test: `tests/unit/trash/trash-view-helpers.test.ts`

**Interfaces:**
- Consumes: `GET /api/admin/trash`、`POST /api/admin/trash/preflight`、`POST /api/admin/trash/restore`（Batch 4 Task 4 接口契约）；删除预检接口 `GET /api/contracts/[id]/delete-precheck` 与 `/api/customers/[id]/delete-precheck`（Task 2）。
- Produces:
  - `<BusinessTrashTab />`（props 为空，内部自取数据与权限显隐，供 Task 7 的 `/admin/trash` 容器挂载）。
  - 纯函数 `normalizePreflightResponse(raw: unknown): TrashPreflightView[]` 或 `canSubmitRestore(item: { conflicts: unknown[]; overrides?: Record<string, string> | null }): boolean` 放 `lib/shared/trash-restore-form.ts` 并配单测（`canSubmitRestore` 规则：所有 `conflicts` 字段在 `overrides` 中都有非 undefined 值——其中 `contractNo` 必须非空字符串且不等于 `currentValue`？合同号允许改任意非空值只要非原冲突值由后端校验，前端校验 `contractNo` 非空、`unifiedSocialCreditCode` 允许空串（表示置空）只要有该 key 即可）。
  - `<EntityDeleteButton entityType="customer" | "contract" entityId={...} label? 触发器 onDeleted={() => void} />` 默认导出一个按钮：点击先 GET precheck，然后弹 Modal 显示硬阻碍（禁确认）或可级联 Checkbox（默认全勾）+ 删除原因 TextArea，确认发 `DELETE`（带 JSON body）成功后 `message.success("已删除，可在系统 → 回收与归档中恢复")` 并调 `onDeleted`。

- [ ] **Step 1: 编写恢复表单纯函数测试**

创建 `lib/shared/trash-restore-form.ts` 前先写 `tests/unit/trash/trash-restore-form.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { canSubmitRestore } from "@/lib/shared/trash-restore-form";

describe("恢复表单提交校验", () => {
  const conflictItem = {
    canRestore: true,
    conflicts: [{ field: "contractNo", currentValue: "HT-1", suggestedValue: "HT-1-R" }],
  };
  it("有冲突时必须填写非空 overrides.contractNo", () => {
    expect(canSubmitRestore(conflictItem, {})).toBe(false);
    expect(canSubmitRestore(conflictItem, { contractNo: "HT-1-R" })).toBe(true);
  });
  it("信用代码冲突允许显式置空字符串，但必须显式给出该字段；无冲突无父级阻碍直接可提交", () => {
    const ccItem = { canRestore: true, conflicts: [{ field: "unifiedSocialCreditCode", currentValue: "91330100X", suggestedValue: "" }] };
    expect(canSubmitRestore(ccItem, {})).toBe(false);
    expect(canSubmitRestore(ccItem, { unifiedSocialCreditCode: "" })).toBe(true);
    expect(canSubmitRestore({ canRestore: true, conflicts: [], requiresParentRestore: false }, {})).toBe(true);
    expect(canSubmitRestore({ canRestore: true, conflicts: [], requiresParentRestore: true }, {})).toBe(false); // 父级未勾选连带恢复
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/trash/trash-restore-form.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现纯函数、`BusinessTrashTab` 与 `EntityDeleteButton`**

1. 创建 `lib/shared/trash-restore-form.ts`：

~~~ts
export type RestoreFormRuleInput = {
  canRestore: boolean;
  conflicts: Array<{ field: string; currentValue: string }>;
  requiresParentRestore?: boolean;
};

export function canSubmitRestore(
  item: RestoreFormRuleInput,
  overrides: Record<string, string>,
  restoreWithParent = false
): boolean {
  if (!item.canRestore) return false;
  if (item.requiresParentRestore && !restoreWithParent) return false;
  for (const c of item.conflicts) {
    const v = overrides[c.field];
    if (v === undefined) return false;
    if (c.field === "contractNo" && !v.trim()) return false;
  }
  return true;
}
~~~

2. 创建 `app/(app)/admin/trash/_components/BusinessTrashTab.tsx`（完整 `"use client"` 组件）：
   - 权限：`useSession()` 取 `session?.user.permissions` 判断 `canRestore = has(SYSTEM_DATA, UPDATE)`（本地 helper `const can = (r: string, a: string) => perms.some(p => p.resource === r && p.actions.includes(a as never))` 注意用 `Resource`/`Action` 类型断言或直接比较字符串，`permission.resource === "SYSTEM_DATA"` 字符串比较最直观）。
   - 数据加载 `load()`：把 `entityType`（"" 全部 / Customer / Contract / Attachment / Announcement）、`keyword`、`dateRange`（RangePicker 转 ISO 字符串 from/to）、`page`、`pageSize` 拼 query 调 `GET /api/admin/trash` 返回 `{ list, total, counts }`；写操作后用 `reload` 刷新。
   - 顶部 4 个统计 Tag 或 `Space` 徽标（显示 `counts` 中 4 类数量），工具栏：类型 `Select`（全部/客户/合同/附件/公告）、`Input.Search` 关键词、时间 `RangePicker`、刷新按钮；`canRestore` 且选中行时显示`批量恢复 (N)`按钮。
   - 用 `Table`（或 `ProTable` 手动 dataSource+loading+pagination onChange 更直观，推荐 antd `Table` 手动受控分页避免 ProTable request 重复触发与 state 同步复杂度）：列定义：
     - 类型 `Tag`（`Customer` 蓝客户 / `Contract` 绿合同 / `Attachment` 紫附件 / `Announcement` 青公告）
     - 名称与编号（主行粗体 `name`，副行 12px 灰字 `codeLabel`）
     - 删除人（`deletedBy ? name + employeeNo小字 : "历史未记录"`）
     - 删除原因（`reason ?? "—"`，`ellipsis` Tooltip）
     - 删除时间（`DateTimeCell` 或 `formatDateTime(r.deletedAt)`）
     - 关联提示（`parentDeleted` 时橙色 Tag"父级已删除" + `relationNote`）
     - 操作（`canRestore` 显示`恢复`链接按钮，点击调 `openRestore([r])`）
   - `openRestore(rows)` 恢复 Modal 流程：
     - 先调 `POST /api/admin/trash/preflight` body `{ items: rows.map(r => ({ entityType: r.entityType, id: r.id })) }` 拿 `{ results }`。
     - Modal 状态 `preflightList`、`overridesMap`（`Record<key, Record<string, string>>`，初始化时把每个 `conflicts` 的 `suggestedValue` 填入默认值，减少用户打字！）、`parentChecks`（`Record<key, boolean>`，对 `requiresParentRestore` 默认 true，`key = entityType + ":" + id`）。
     - Modal 内容：若全部 `canRestore === false` 显示错误说明；否则用列表渲染每条预检项：名称、`canRestore=false` 显示灰字原因、每个 `conflict` 显示红字"X 已被占用"和 `<Input>`（`value = overrides[key][field]`，`onChange` 更新对应值，`contractNo` 提示修改为新编号，`unifiedSocialCreditCode` 提示可填新信用代码或留空）；若 `requiresParentRestore` 显示必选 `<Checkbox checked disabled>`（已默认强制勾选且禁用取消，或允许取消但由 `canSubmitRestore` 校验禁提交——用默认勾选 + 说明文字"将连同所属客户一并恢复"更稳）；普通父级提示文字说明。
     - 确认按钮 disabled 条件：所有预检项 `!canRestore` 或任一 `canRestore` 项不满足 `canSubmitRestore(item, overridesMap[key] ?? {}, parentChecks[key] ?? false)`。
     - 确认调 `POST /api/admin/trash/restore` body `{ items: 可恢复项 map 带 overrides（仅当该条有 conflicts 或用户改了值时传）与 restoreWithParent }` → 成功后把结果存入 `resultModal` state 展示 `<Modal open>` 显示"成功 X 条 / 失败 Y 条"及失败列表（名称 + reason）；有成功项时 `await load()` 刷新列表并清空选中。

3. 创建 `components/business/entity-delete-button.tsx`（完整 `"use client"`）：
   - Props：`{ entity: "customer" | "contract"; id: string; children?: React.ReactNode; onDeleted?: () => void }`（不传 `children` 时默认渲染 `<Button danger size="small">删除</Button>`）。
   - 点击调 `GET /api/${entity === "contract" ? "contracts" : "customers"}/${id}/delete-precheck`：
     - 若非 ok `message.error(j.message)` 不弹窗。
     - 打开 Modal：显示预检信息；`entity === "contract"` 时显示 `precheck.blocking`（若有 → Alert type="error" 列出每项 label+count 并禁用确认按钮）以及可级联勾选：`<Checkbox checked={includeAtt} onChange={...}>一并删除 {precheck.attachments} 个附件</Checkbox>`（`attachments > 0` 时显示）、`<Checkbox checked={includeDraft} onChange={...}>一并删除 {precheck.draftInvoices} 份草稿发票与 {precheck.plannedPayments} 条回款计划</Checkbox>`（草稿合计 >0 时显示）；`entity === "customer"` 显示 `message` 与 `blocking`；底部"删除原因（选填）"`<Input.TextArea rows={2} maxLength={200} />`。
     - 确认发 `fetch(.../route DELETE, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })`（`payload` 含 `reason`，合同含 `includeAttachments` 和 `includeDrafts`），成功 `onDeleted?.()`，失败若 `j.details?.reason === "CASCADE_REQUIRED"` 重新拉 precheck 并提示用户勾选。

- [ ] **Step 4: 运行测试与类型检查**

Run: `npx vitest run tests/unit/trash/trash-restore-form.test.ts && npx tsc --noEmit`
Expected: PASS，`tsc` 无错误（注意 `page.tsx` 尚未替换不影响编译）。

- [ ] **Step 5: Commit**

~~~bash
git add app/\(app\)/admin/trash/_components/BusinessTrashTab.tsx components/business/entity-delete-button.tsx lib/shared/trash-restore-form.ts tests/unit/trash/trash-restore-form.test.ts
git commit -m "feat(trash): 新增业务回收站 Tab 与安全删除预检确认组件"
~~~

---

### Task 7: 消息归档/回收面板迁移、`/admin/trash` 容器与 `/admin/messages` 重定向

**Files:**
- Create: `app/(app)/admin/trash/_components/MessageAdminPanels.tsx`（导出一个内部 `MessageAdminPanel({ mode })` 和 `MessageArchivePanel`、`MessageRecyclePanel` 两个薄包装，DRY）
- Modify: `app/(app)/admin/trash/page.tsx`（重写为 Tabs 容器，接 `business` / `archive` / `msg-recycle`）
- Modify: `app/(app)/admin/messages/page.tsx`（替换为重定向页）
- Modify: `app/(app)/contracts/[id]/page.tsx` 与 `app/(app)/customers/[id]/page.tsx`（接入 Task 6 的 `EntityDeleteButton`）
- Test: 类型检查 + 本批次旧回收站测试断言同步

**Interfaces:**
- Consumes: `/api/admin/messages-archive`（参数 `mode=archive|recycle`、`month`、`receiverUserId`、`types`（逗号分隔）、`q`、`page`、`pageSize`、`deletedBefore/deletedAfter`）、`/api/admin/messages-archive/users`、`/[id]/restore`（body `{ mode: "archive" }`）、`/batch`（body `{ ids, mode, action: "restore" | "purge" }`）、`/api/admin/trash/retention-rules`、`/api/admin/trash/run-maintenance`（Task 5）。
- Produces: 完整可用的 `/admin/trash` 三 Tab 页面，`/admin/messages` 自动跳转 `/admin/trash?tab=archive`。

- [ ] **Step 1: 实现 `MessageAdminPanels.tsx`（完整组件）**

创建 `app/(app)/admin/trash/_components/MessageAdminPanels.tsx`（`"use client"`），核心为一个共享组件 `MessagePanel({ mode }: { mode: "archive" | "recycle" })`，外层导出 `MessageArchivePanel = () => <MessagePanel mode="archive" />` 和 `MessageRecyclePanel = () => <MessagePanel mode="recycle" />`：
- 沿用原 `messages/page.tsx` 的数据结构与常量（把原文件的 `ArchiveRow`/`RecycleRow`/`UserMini`、`MESSAGE_TYPE_OPTIONS = getStatusOptions("message")`、`buildMessageLinkHref`、`StatusTag`、`useT`、`useResponsive`、`formatDateTime`/`DateTimeCell` 搬入本文件 import，保证类型一致）。
- 状态：`month: string`（默认空字符串而非默认当月，方便查看全部归档——原页面默认当月保留原逻辑或默认空均可，默认空让用户能看到归档数据更友好，下拉 `DatePicker.MonthPicker` 可清空）、`q`、`types: string[]`、`receiverUserId?: string`、`users: UserMini[]`、`selectedRowKeys: React.Key[]`、`busy`；`rules` 状态（`retention-rules` 接口返回）。
- 拉取 `/api/admin/messages-archive/users`（`useEffect` 首次）填 `users`（`Select showSearch optionFilterProp="label"` options 映射 `{ value: u.id, label: \`\${u.name} (\${u.employeeNo})\` }`）。
- 筛选栏（紧凑 `Space wrap`）：`Select` 接收人（可清空）、`mode === "archive"` 时 `DatePicker` `picker="month"`（`allowClear` 转 `YYYY-MM`）、`Select` 类型多选 `options={MESSAGE_TYPE_OPTIONS}`、`Input` 关键词（回车/搜索触发 reload）、`刷新`按钮。
- 顶部留存规则条（`rules` 非空渲染 `<Alert type="info" showIcon .../>`）：
  - `archive` 模式：`message={\`已读满 \${rules.archiveAfterReadDays} 天自动归档 · 当前符合归档条件待处理 \${rules.archivePendingEstimate} 条\`}`，右侧按钮 `立即执行归档`（调 `POST /api/admin/trash/run-maintenance` `{ task: "message-archive" }` → 按返回 `jobRun.status` 提示成功/失败 → 重新拉 `rules` 并 `actionRef.current?.reload()`）。若 `useSession` 权限含 `SYSTEM_CONFIG.UPDATE` 显示 `<Link href="/admin/dictionaries?tab=params">调整保留天数</Link>`。
  - `recycle` 模式：`message={\`软删满 \${rules.purgeDeletedAfterDays} 天自动清除 · 未来 7 天将清除 \${rules.purgeNext7DaysCount} 条 · 已超期待清理 \${rules.overduePurgeCount} 条\`}`，右侧按钮 `立即清理超期消息`（Popconfirm 确认只清已超期 → 调 `run-maintenance` `{ task: "message-recycle-purge" }` → 刷新）。
- 表格 `ProTable`（`rowKey="id"`、`search={false}`、`actionRef`、`rowSelection` 受控 `selectedRowKeys`、`scroll={{ x: "max-content" }}`）：
  - 列：类型（`StatusTag` `domain="message"`，沿用原页 `StatusTag` 用法）、接收人（用 `users` map 显示 `name (employeeNo)` 找不到显示 `receiverUserId`）、标题与内容（标题粗体，内容 `Paragraph ellipsis={{ rows: 1, expandable: true }}`）、链接对象（`buildMessageLinkHref(r.link)` 非空时 `<Link href={...}>查看关联业务</Link>`，先读原 `messages/page.tsx` 中 `buildMessageLinkHref` 的调用签名对齐参数——若参数是整行 `r` 或 `r.link` 按原代码调用）、创建时间（`formatDateTime`）、归档时间 `archivedAt`（archive 模式）或软删时间 `deletedAt` + **预计清除时间列**（recycle 模式：`dayjs(r.deletedAt).add(rules?.purgeDeletedAfterDays ?? 30, "day").format("YYYY-MM-DD")` 且距今天数 ≤3 显示橙 Tag"即将清除"）。
  - 操作列：`archive` 显示 `移回收件箱`（`Popconfirm` → `POST /api/admin/messages-archive/${r.id}/restore` body `{ mode: "archive" }`）；`recycle` 显示 `恢复`（调 batch `{ ids: [r.id], mode: "recycle", action: "restore" }`）和 `彻底删除`（`Popconfirm` 红色警示不可恢复 → batch `action: "purge"`）。
  - 工具栏 `toolBarRender`（或表格上方 `Space` 按钮组）：选中项 >0 时显示 `批量恢复/移回`（archive 调 batch `{ ids, mode: "archive", action: "restore" }`；recycle 调 `action: "restore"`）与 recycle 时的 `批量彻底删除`（Popconfirm 后 `action: "purge"`），成功后清空 `selectedRowKeys`、刷新表格与 `rules`。

- [ ] **Step 2: 重写 `/admin/trash` 容器与 `/admin/messages` 重定向**

`app/(app)/admin/trash/page.tsx` 完整替换为（`Suspense` 包 `useSearchParams`）：

~~~tsx
"use client";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "antd";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { BusinessTrashTab } from "./_components/BusinessTrashTab";
import { MessageArchivePanel, MessageRecyclePanel } from "./_components/MessageAdminPanels";

const VALID_TABS = new Set(["business", "archive", "msg-recycle"]);

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const raw = sp.get("tab") ?? "business";
  const tab = VALID_TABS.has(raw) ? raw : "business";
  return (
    <Page>
      <PageHeader title="回收与归档" subtitle="已删除业务数据的恢复，以及全公司消息归档与回收站的生命周期管理" />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/trash?tab=${k}`)}
        items={[
          { key: "business", label: "业务回收站", children: <BusinessTrashTab /> },
          { key: "archive", label: "消息归档", children: <MessageArchivePanel /> },
          { key: "msg-recycle", label: "消息回收", children: <MessageRecyclePanel /> },
        ]}
      />
    </Page>
  );
}

export default function TrashPage() {
  return <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}><Inner /></Suspense>;
}
~~~

`app/(app)/admin/messages/page.tsx` 完整替换为：

~~~tsx
import { redirect } from "next/navigation";

export default function LegacyAdminMessagesPage() {
  redirect("/admin/trash?tab=archive");
}
~~~

（若 `/admin/messages` 目录下还有 `_components` 子组件被其它地方 import，用 `rg "admin/messages/_components" app components` 确认无人引用；无人引用则保留目录不删或一并清理未被引用的旧文件，优先保守保留未引用文件但确保它们 lint 不报 error——若旧 `_components` 仅被 `page.tsx` 用现在未引用了只要自身无 lint error 也可保留；执行 `npx eslint "app/(app)/admin/messages"` 确认 0 error）。

- [ ] **Step 3: 接入业务删除按钮（`EntityDeleteButton`）**

1. `app/(app)/contracts/[id]/page.tsx`：把约 191 行的 `handleDelete` 函数与删除按钮的 `onClick={handleDelete}` 替换为渲染 `<EntityDeleteButton entity="contract" id={id} onDeleted={() => router.push("/contracts")} />`（先读删除按钮所在 JSX 位置，用该组件替换原删除 `<Button>`，保留原按钮的权限显隐条件包裹）。
2. 客户详情页 `app/(app)/customers/[id]/page.tsx`：在导出 PDF / 编辑按钮区（约 219-222 行 `extra` 按钮组）检查是否有删除权限（客户删除沿用 `CUSTOMER.DELETE` 权限判断），若没有客户删除入口则在有权限时补上 `<EntityDeleteButton entity="customer" id={id} onDeleted={() => router.push("/customers")} />`（若已有删除按钮则替换为 `EntityDeleteButton`）。若原 `handleDelete` 未使用的 `modal`/`msg` 变量变成未使用导致 eslint 报错，一并清理未用变量。

- [ ] **Step 4: 类型检查、lint 与旧测试适配**

Run: `npx tsc --noEmit && npx eslint "app/(app)/admin/trash" "app/(app)/admin/messages" "app/(app)/contracts/[id]/page.tsx" "app/(app)/customers/[id]/page.tsx"`
并执行 `rg -n "getTrashList|回收站" tests/unit tests/api -l` 检查旧回收站测试（如 `tests/api` 里断言 `Invoice`/`Payment` 类型筛选或 `getTrashList` 返回数组的测试）：更新为新契约（`data.list`、`data.counts`、合法类型 4 种、`POST /api/admin/trash` 返回 `{ restored, name }` 不变）。补一条 E2E 重定向断言留待 Batch 6 E2E 统一跑，或在这里用 Vitest 检查 redirect 函数存在。

- [ ] **Step 5: Commit**

~~~bash
git add app/\(app\)/admin/trash app/\(app\)/admin/messages "app/(app)/contracts/[id]/page.tsx" "app/(app)/customers/[id]/page.tsx" tests
git commit -m "feat(trash): 回收与归档三 Tab 页面整合并迁移消息归档回收能力"
~~~

---

### Task 8: Batch 4 收口全量验证

**Files:**
- Modify: 因本批接口/返回结构升级需更新的既有测试

- [ ] **Step 1: 全仓搜索回收站与软删接口引用**

Run: `rg -n "getTrashList|/api/admin/trash|restoreRecord" tests app -g '*.ts' -g '*.tsx'`
检查所有调用点：确保新页面只走新接口；旧测试若直接调用 `getTrashList(user)` 期望数组，改为传分页参数并按 `{ list, total, counts }` 断言，同时把原"发票/回款类型可恢复"的测试场景删除或改为合同/客户场景（因为发票/回款本无软删功能，不再出现在回收站）。

- [ ] **Step 2: 跑全量 typecheck、lint、Vitest**

Run: `npm run typecheck && npm run lint && npm test`
Expected: 全绿。特别关注：
- `tests/api/trash-redesign.test.ts` 在真实 PG 上执行成功（不是 skip；用 `npx vitest run tests/api/trash-redesign.test.ts --reporter=verbose` 确认每个 it 都运行了且通过，包含部分唯一索引信用代码释放和同批附件连带恢复断言）。
- `tests/api/admin-messages-archive.test.ts` 权限改造后原 ADMIN 用例通过、新增"被授 `SYSTEM_DATA` 的非 ADMIN 可访问、未授权非 ADMIN 403"用例通过。
- 若 `Attachment` 软删相关既有测试 mock 了 `prisma.$transaction` 未包含 `attachment.update` 返回 `originalName` 字段（我们在 `markAttachmentSoftDeleted` 新增 audit 读了 `att.originalName`），补齐对应测试 mock 返回值（不改业务行为）。

- [ ] **Step 3: Commit 收尾**

~~~bash
git add tests server app
git commit -m "test(trash): Batch 4 回收与归档改造回归测试收口" || true
~~~
