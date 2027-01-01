import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { nextBusinessNo } from "@/server/db/sequence";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { PaymentCreateInput, PaymentActionInput } from "@/lib/validators/payment";
import { Prisma } from "@prisma/client";
import type { Prisma as PrismaNS } from "@prisma/client";
import { emit, listAdminUserIds } from "@/server/events/bus";
import { assertRecordWritable, ownerViaContract, parseStatusList } from "@/server/auth/ownership";
import { runTransitionInTx } from "@/server/services/status-machine";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { lockAndAssertRefundableNoMatch } from "./refund-guard";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { audit } from "@/server/audit";
import { syncAutoPlannedPaymentsForInvoice } from "./planned-sync";
import {
  assertInvoicePaidLimitInTx,
  collectSortedInvoiceIds,
  getInvoiceOccupiedByInvoiceIds,
  lockPaymentInvoiceScopeInTx,
} from "./allocation";
import {
  clearPaymentAllocationsAndSyncPlansInTx,
  syncPaymentPlansForInvoiceIdsInTx,
} from "./allocation-service";
export { replacePaymentAllocations } from "./allocation-service";
import { manualPlannedPaymentWhere, PAYMENT_ORIGIN } from "@/lib/payment/policy";
import { parseFlexibleBoundary } from "@/server/services/statistics/period";

export async function listPayments(
  user: SessionUser,
  params: {
    page: number;
    pageSize: number;
    keyword?: string;
    status?: string;
    contractId?: string;
    invoiceId?: string;
    // 收款方式 / 客户筛选 (2A 列表筛选对齐)
    method?: string;
    customerId?: string;
    // 到账日范围: 东八区起止日 (to 含结束日全天); 非法字符串由 parseFlexibleBoundary 抛 400
    receivedAtFrom?: string;
    receivedAtTo?: string;
    // 显示系统预建计划: 仅显式 "false"/false 时隐藏 origin=SYSTEM_INVOICE_PLAN 的
    // PLANNED/CANCELLED 预建行; 不传保持旧口径全量 (payment-browse-permissions 兼容基线);
    // 已 CONFIRMED/RECONCILED 的系统来源回款是真实收款, 任何情况下都保留
    includeSystemPlans?: string | boolean;
  }
) {
  requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.READ);
  const { page, pageSize, keyword, status, contractId, invoiceId, method, customerId, receivedAtFrom, receivedAtTo, includeSystemPlans } = params;
  const statusList = parseStatusList(status);
  const hideSystemPlans = includeSystemPlans === "false" || includeSystemPlans === false;
  const receivedAtFromDate = receivedAtFrom ? parseFlexibleBoundary(receivedAtFrom, false) : undefined;
  const receivedAtToDate = receivedAtTo ? parseFlexibleBoundary(receivedAtTo, true) : undefined;
  const where: Prisma.PaymentWhereInput = {
    deletedAt: null,
    ...(statusList ? { status: { in: statusList } } : {}),
    ...(contractId ? { contractId } : {}),
    ...(invoiceId ? { invoiceId } : {}),
    ...(method ? { method } : {}),
    ...(customerId ? { customerId } : {}),
    ...(receivedAtFromDate || receivedAtToDate
      ? { receivedAt: { ...(receivedAtFromDate ? { gte: receivedAtFromDate } : {}), ...(receivedAtToDate ? { lte: receivedAtToDate } : {}) } }
      : {}),
    // NOT 与上方 keyword OR 平级合并, 不覆盖任何已有分支
    ...(hideSystemPlans
      ? { NOT: { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN, status: { in: ["PLANNED", "CANCELLED"] } } }
      : {}),
    ...(keyword
      ? {
          // 关键字命中:回款号 / 银行流水号 / 客户名称;
          // customer 用 Prisma 关系过滤 (payment.customerId -> customer.name),
          // 一并排除软删客户避免历史脏数据. 这样查询是单 SQL,不走 N+1 反查.
          OR: [
            { paymentNo: { contains: keyword, mode: "insensitive" } },
            { bankRefNo: { contains: keyword, mode: "insensitive" } },
            { customer: { name: { contains: keyword, mode: "insensitive" }, deletedAt: null } }
          ]
        }
      : {}),
    // 读放开: SALES/EXPERT 全量可读 (role-browse-permissions); 行级 owner 过滤仅统计/工作台口径使用
  };
  const [list, total] = await Promise.all([
    // 关联合同只带出"上下文字段"(合同号/标题/客户/服务类型/金额), 列表"合同"列渲染用;
    // 不带 deliverables — 交付物仅在合同管理侧展示, 回款不掺杂该业务.
    prisma.payment.findMany({
      where,
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, paymentNo: true, customerId: true, contractId: true, invoiceId: true,
        amount: true, receivedAt: true, method: true, bankRefNo: true, bankName: true,
        remark: true, status: true, recorderUserId: true, reconcileUserId: true,
        reconciledAt: true, confirmedAt: true, createdAt: true, updatedAt: true, createdById: true,
        updatedById: true, deletedAt: true,
        contract: { select: { contractNo: true, title: true, customerName: true, serviceType: true, totalAmount: true } },
        // 导出 Excel"关联发票号"列用 (正式号可空时回落申请单号); 列表页 UI 不消费该字段
        invoice: { select: { invoiceNo: true, applicationNo: true } }
      }
    }),
    prisma.payment.count({ where })
  ]);
  return { list, total, page, pageSize };
}

export async function getPayment(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.READ);
  const p = await prisma.payment.findFirst({
    where: { id, deletedAt: null },
    include: {
      invoice: { select: { id: true, invoiceNo: true, applicationNo: true, amount: true } },
      allocations: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, invoiceId: true, amount: true, createdAt: true,
          invoice: { select: { id: true, invoiceNo: true, applicationNo: true, amount: true, status: true } },
        },
      },
      bankTransactions: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true, bankRefNo: true, transactionDate: true, amount: true,
          matchStatus: true, matchScore: true, matchedAt: true, counterpartyName: true,
        },
      },
      // 合同上下文(合同号/标题/客户/服务类型/金额), 详情页"关联合同"卡展示用;
      // 不带 deliverables — 交付物属于合同管理范畴, 不在回款侧展示
      contract: { select: { contractNo: true, title: true, customerName: true, serviceType: true, totalAmount: true, status: true, paymentMethod: true, signDate: true } }
    }
  });
  if (!p) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款不存在", 404);
  return p;
}

export async function createPayment(
  user: SessionUser,
  input: PaymentCreateInput,
  options?: { force?: boolean; forceReason?: string },
) {
  requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.CREATE);
  // admin/财务 force 补录: 仅 ADMIN/FINANCE 可用, 用于 CLOSED 合同上补录回款
  // (典型场景: 历史强关遗留 / admin 误关后, 款已到账补账)。
  // v0.26.1 语义: force 隐含钱已到账 → 本笔直接落 CONFIRMED 并通知,
  // 合同"已回款"口径立即包含; 前提: 必填银行流水号 + R-10 查重 (与 confirm 同口径)。
  if (options?.force && user.roleCode !== "ADMIN" && user.roleCode !== "FINANCE") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员或财务可强制录回款（force）", 403);
  }
  if (options?.force === true && !options.forceReason?.trim()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "force 模式下必须填写 forceReason 说明", 400);
  }
  const forceRef = options?.force === true ? input.bankRefNo?.trim() : undefined;
  if (options?.force === true && !forceRef) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "force 补录直接确认，必须填写银行流水号", 422);
  }

  return runWithKickScope(() => prisma.$transaction(async (tx) => {
    if (forceRef) {
      // 与 confirm / 对账统一：先按流水号取 advisory lock，再锁 Contract → Invoice → Payment。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${forceRef})::bigint)`;
    }
    // 先锁合同行，序列化同一合同下的并发登记/补录确认（R-11/R-12 预检也受保护）
    await tx.$queryRaw`SELECT id FROM "Contract" WHERE id = ${input.contractId} AND "deletedAt" IS NULL FOR UPDATE`;
    const contract = await tx.contract.findFirst({
      where: { id: input.contractId, deletedAt: null }
    });
    if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    // 写守门: SALES/EXPERT 只能在自己名下的合同登记回款 (读放开后由显式断言替代行过滤)
    assertRecordWritable(user, contract.ownerUserId, "回款");
    if (contract.status !== "ACTIVE") {
      // 旁路: ADMIN/FINANCE + force + CLOSED 合同允许登记回款
      // (其它状态如 DRAFT 不允许, 防止误操作)
      const canBypass =
        options?.force === true &&
        (user.roleCode === "ADMIN" || user.roleCode === "FINANCE") &&
        contract.status === "CLOSED";
      if (!canBypass) {
        throw new ApiError(
          ERROR_CODES.VALIDATION_FAILED,
          `合同 ${contract.contractNo} 当前状态 ${contract.status}，不可登记回款（须 ACTIVE${options?.force ? "，或 admin/财务 force + CLOSED" : ""}）`,
          422,
        );
      }
    }
    // force = 补录语义 (v0.26.1): 隐含钱已到账 → 本笔直接落 CONFIRMED,
    // 合同"已回款"口径立即包含, 不再卡在 PLANNED 等二次确认。
    // 直接确认的前提: 必须有银行流水号且不与已确认池重复 (R-10, 与 confirm 同口径)。
    if (options?.force === true) {
      // R-10: 流水号唯一 (在 CONFIRMED/RECONCILED 池里, 已删除记录不占号)
      const dup = await tx.payment.findFirst({
        where: { bankRefNo: forceRef, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
      });
      if (dup) throw new ApiError(ERROR_CODES.PAYMENT_DUPLICATE_REF, `流水号 ${forceRef} 已存在`, 409);
    }
    let inv: Awaited<ReturnType<typeof tx.invoice.findFirst>> = null;
    if (input.invoiceId) {
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${input.invoiceId} AND "deletedAt" IS NULL FOR UPDATE`;
      inv = await tx.invoice.findFirst({ where: { id: input.invoiceId, deletedAt: null } });
      if (!inv || inv.contractId !== input.contractId) {
        throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不属于该合同", 404);
      }
      if (inv.status !== "ISSUED") {
        // DRAFT/PENDING_FINANCE/REJECTED/VOIDED/RED_FLUSHED 都不允许直接挂回款;
        // 注: 红冲产生的负票本身也是 ISSUED, 但 amount<0, 会被下方 R-11 自然拦截
        // (sum + 正amount > 负invoiceAmount + TOL)
        throw new ApiError(
          ERROR_CODES.VALIDATION_FAILED,
          "仅已开票（ISSUED）状态的发票可关联回款",
          422
        );
      }
    }
    const paymentNo = await nextBusinessNo("PAYMENT", undefined, tx);
    // 登记阶段即做金额前置校验, 避免"登记通过、确认时才报超额"
    // 即使 force 模式也校验: 防止 force 旁路下被滥用为超额录入
    const TOL = MONEY_TOLERANCE;
    const inputAmt = new Prisma.Decimal(input.amount.toString());
    if (input.invoiceId && inv) {
      // 有效已收（分摊口径）+ 手工在途 PLANNED；多票分摊回款 invoiceId 为 null 时也不能漏算本票分摊。
      const occupiedMap = await getInvoiceOccupiedByInvoiceIds(tx, [inv.id]);
      const sumAmt = occupiedMap.get(inv.id) ?? new Prisma.Decimal(0);
      const invAmt = new Prisma.Decimal(inv.amount.toString());
      if (sumAmt.plus(inputAmt).greaterThan(invAmt.plus(TOL))) {
        throw new ApiError(ERROR_CODES.PAYMENT_OVER_INVOICE, "该发票累计回款将超过发票金额（已存在待确认回款，请先确认或取消）", 422);
      }
    }
    const sumC = await tx.payment.aggregate({
      where: {
        contractId: contract.id,
        deletedAt: null,
        OR: [
          { status: { in: ["CONFIRMED", "RECONCILED"] } },
          manualPlannedPaymentWhere(),
        ]
      },
      _sum: { amount: true }
    });
    const sumCAmt = new Prisma.Decimal(sumC._sum.amount?.toString() ?? "0");
    const contractAmt = new Prisma.Decimal(contract.totalAmount.toString());
    if (sumCAmt.plus(inputAmt).greaterThan(contractAmt.plus(TOL))) {
      throw new ApiError(ERROR_CODES.PAYMENT_OVER_CONTRACT, "该合同累计回款将超过合同总额（已存在待确认回款，请先确认或取消）", 422);
    }
    // force 模式下追加审计标记到 remark, 方便后续筛查所有 force 录入的回款
    const baseRemark = input.remark ?? "";
    const finalRemark =
      options?.force === true
        ? `[FORCE_BACKFILL:${options.forceReason?.trim().slice(0, 200) ?? "n/a"}] ${baseRemark}`.trim()
        : baseRemark || null;
    const created = await tx.payment.create({
      data: {
        paymentNo,
        origin: options?.force === true ? PAYMENT_ORIGIN.FORCE_BACKFILL : PAYMENT_ORIGIN.MANUAL,
        customerId: contract.customerId,
        contractId: input.contractId,
        invoiceId: input.invoiceId ?? null,
        amount: input.amount,
        receivedAt: new Date(input.receivedAt),
        method: input.method,
        bankRefNo: input.bankRefNo?.trim() || null,
        bankName: input.bankName ?? null,
        remark: finalRemark,
        // force 补录直接确认; 普通登记保持 PLANNED 走财务确认两步
        status: options?.force === true ? "CONFIRMED" : "PLANNED",
        confirmedAt: options?.force === true ? new Date() : null,
        recorderUserId: user.id,
        createdById: user.id,
        updatedById: user.id
      }
    });
    // force 补录写 OperationLog (审计真源, remark 里的 FORCE_BACKFILL 标记只是展示层冗余;
    // audit() 自动带 IP/UA/requestId/diff, 与 contract/reopen.ts 同基建)
    if (options?.force === true) {
      await audit(tx, {
        actorId: user.id,
        action: "PAYMENT_FORCE_BACKFILL",
        entity: "Payment",
        entityId: created.id,
        after: {
          paymentNo,
          contractId: contract.id,
          invoiceId: input.invoiceId ?? null,
          amount: input.amount,
          status: "CONFIRMED",
          forceReason: options.forceReason?.trim().slice(0, 500) ?? null
        }
      });
      // 与 confirm 同路径发 PAYMENT_RECEIVED 通知 (合同负责人 + 登记人 + 管理员)
      const admins = await listAdminUserIds(tx);
      await emit(tx, {
        type: "PAYMENT_RECEIVED",
        payload: { paymentId: created.id, paymentNo, amount: Number(created.amount), customerName: contract.customerName },
        entityKey: `PAYMENT_RECEIVED:${created.id}`,
        receivers: Array.from(new Set([contract.ownerUserId, user.id, ...admins])),
      });
    }
    if (options?.force !== true) {
      await audit(tx, {
        actorId: user.id,
        action: "PAYMENT_CREATE",
        entity: "Payment",
        entityId: created.id,
        after: {
          paymentNo: created.paymentNo,
          contractId: created.contractId,
          invoiceId: created.invoiceId,
          amount: created.amount.toString(),
          status: created.status,
          method: created.method,
          receivedAt: created.receivedAt.toISOString(),
        },
      });
    } else if (created.invoiceId) {
      // force 直接落 CONFIRMED：立即收缩系统预建计划，避免计划虚高
      await syncAutoPlannedPaymentsForInvoice(tx, created.invoiceId, user.id);
    }
    return created;
  }));
}

// 在事务内将一笔 Payment 从 CONFIRMED/RECONCILED 退到 REFUNDED,
// 统一走 server/services/status-machine.ts 状态机框架。
// 供 paymentAction.refund 与 invoiceAction(void/red-flush) 复用。
export async function refundPaymentInTx(
  tx: PrismaNS.TransactionClient,
  payment: { id: string; status: string; amount: Prisma.Decimal; remark: string | null },
  userId: string,
  reason: string,
  remarkPrefix = "退款",
): Promise<Record<string, unknown>> {
  const result = await runTransitionInTx(tx, {
    entity: "Payment",
    loadInTx: (t) => t.payment.findFirst({
      where: { id: payment.id, deletedAt: null },
      select: { id: true, status: true, amount: true, remark: true, contractId: true, invoiceId: true, paymentNo: true, customerId: true },
    }),
    from: ["CONFIRMED", "RECONCILED"],
    to: "REFUNDED",
    precondition: (current, t) =>
      lockAndAssertRefundableNoMatch(t, { id: current.id, contractId: current.contractId, invoiceId: current.invoiceId }),
    extraData: (current) => ({
      remark: `${remarkPrefix}:${reason}${current.remark ? ` | 原备注:${current.remark}` : ""}`,
      reconcileUserId: null,
      reconciledAt: null,
      confirmedAt: null,
      updatedById: userId,
    }),
    audit: (current) => ({
      actorId: userId,
      action: "PAYMENT_REFUND",
      before: { status: current.status, amount: Number(current.amount) },
      after: { status: "REFUNDED", reason },
    }),
    mismatchError: { code: ERROR_CODES.ENTITY_IMMUTABLE, status: 403, message: (_c, to) => `当前状态不可退款(目标: ${to})` },
  });
  if (!result.updated) throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "退款状态迁移失败", 403);
  await clearPaymentAllocationsAndSyncPlansInTx(tx, payment.id, result.updated.invoiceId, userId);
  return result.updated;
}

// 状态机：confirm / reconcile / refund / cancel
// 主体改走 server/services/status-machine.ts:runTransitionInTx, 4 个 arm 共用 mismatchError 覆写
// ENTITY_IMMUTABLE 403, 角色校验 (FINANCE/ADMIN) 留在 caller.
export async function paymentAction(user: SessionUser, id: string, input: PaymentActionInput): Promise<Record<string, unknown>> {
  // 权限按动作分流: cancel 只需 CREATE (SALES/EXPERT 有, 修复其无法取消自己登记的 PLANNED),
  // 能否取消仍由下方 precondition 限定"创建人本人或 ADMIN/FINANCE";
  // confirm/reconcile/refund 需 UPDATE (FINANCE/ADMIN), 且有 requireFinance 门控
  if (input.action === "cancel") {
    requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.CREATE);
  } else {
    requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.UPDATE);
  }
  return runWithKickScope(() => prisma.$transaction(async (tx) => {
    const commonLoad = (t: typeof tx) => t.payment.findFirst({
      where: { id, deletedAt: null, ...(ownerViaContract(user) as Prisma.PaymentWhereInput) },
    });
    const requireFinance = () => {
      if (user.roleCode !== "FINANCE" && user.roleCode !== "ADMIN") {
        throw new ApiError(ERROR_CODES.FORBIDDEN, `仅财务可${input.action === "confirm" ? "确认" : input.action === "reconcile" ? "对账" : "退款"}`, 403);
      }
    };
    const mismatch = { code: ERROR_CODES.ENTITY_IMMUTABLE, status: 403 } as const;
    const TOL = MONEY_TOLERANCE;
    let confirmAllocationInvoiceIds: string[] = [];

    if (input.action === "confirm") {
      requireFinance();
      const confirmRef = (current: { bankRefNo: string | null }) =>
        (input.bankRefNo ?? current.bankRefNo)?.trim();
      const result = await runTransitionInTx(tx, {
        entity: "Payment",
        loadInTx: commonLoad,
        from: ["PLANNED"],
        to: "CONFIRMED",
        precondition: async (current, t) => {
          const ref = confirmRef(current);
          if (!ref) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请填写银行流水号", 400);
          // 加分布式锁防止同一流水号并发确认导致重复
          await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ref})::bigint)`;
          // 严格锁顺序 Contract → Invoice(sorted, 含分摊票并集) → Payment，序列化同合同并发确认
          confirmAllocationInvoiceIds = await lockPaymentInvoiceScopeInTx(t, {
            id: current.id, contractId: current.contractId, invoiceId: current.invoiceId,
          });
          // R-10: 流水号唯一 (在 CONFIRMED/RECONCILED 池里, 已删除记录不占号)
          const dup = await t.payment.findFirst({
            where: { bankRefNo: ref, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null, NOT: { id: current.id } },
          });
          if (dup) throw new ApiError(ERROR_CODES.PAYMENT_DUPLICATE_REF, `流水号 ${ref} 已存在`, 409);
          // R-11: 按有效分摊已收口径检查拟入池后每张受影响发票累计 ≤ 票面金额
          const allocRows = await t.paymentAllocation.findMany({
            where: { paymentId: current.id },
            select: { invoiceId: true, amount: true },
          });
          await assertInvoicePaidLimitInTx(t, {
            excludePaymentId: current.id,
            proposed: { invoiceId: current.invoiceId, amount: current.amount, allocations: allocRows },
            invoiceIdsToCheck: confirmAllocationInvoiceIds,
          });
          // R-12: 累计回款 ≤ 合同总额
          const sumC = await t.payment.aggregate({
            where: { contractId: current.contractId, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null, NOT: { id: current.id } },
            _sum: { amount: true },
          });
          const contract = await t.contract.findUniqueOrThrow({ where: { id: current.contractId } });
          const sumCAmt = new Prisma.Decimal(sumC._sum.amount?.toString() ?? "0");
          const contractAmt = new Prisma.Decimal(contract.totalAmount.toString());
          if (sumCAmt.plus(current.amount.toString()).greaterThan(contractAmt.plus(TOL))) {
            throw new ApiError(ERROR_CODES.PAYMENT_OVER_CONTRACT, "该合同累计回款将超过合同总额", 422);
          }
        },
        extraData: (current) => {
          const confirmNow = new Date();
          return {
            bankRefNo: confirmRef(current),
            // 预建/登记时的 receivedAt 可能是开票时间快照, confirm 时允许更正为实际到账日
            ...(input.receivedAt ? { receivedAt: new Date(input.receivedAt) } : {}),
            ...(input.method ? { method: input.method } : {}),
            confirmedAt: current.confirmedAt ?? confirmNow,
          };
        },
        audit: (current) => {
          const ref = confirmRef(current);
          return {
            actorId: user.id,
            action: "PAYMENT_CONFIRM",
            before: { status: current.status, bankRefNo: current.bankRefNo },
            after: { status: "CONFIRMED", bankRefNo: ref },
          };
        },
        event: async (current, t) => {
          const ct = await t.contract.findUniqueOrThrow({ where: { id: current.contractId }, select: { ownerUserId: true } });
          const admins = await listAdminUserIds(t);
          const customer = await t.customer.findUniqueOrThrow({ where: { id: current.customerId }, select: { name: true } });
          return {
            type: "PAYMENT_RECEIVED",
            payload: { paymentId: current.id, paymentNo: current.paymentNo, amount: Number(current.amount), customerName: customer.name },
            entityKey: `PAYMENT_RECEIVED:${current.id}`,
            receivers: Array.from(new Set([ct.ownerUserId, current.recorderUserId, ...admins])),
          };
        },
        mismatchError: { ...mismatch, message: (_c, to) => `仅 PLANNED 可确认(目标: ${to})` },
      });
      if (result.result === "DONE" && result.updated) {
        await syncPaymentPlansForInvoiceIdsInTx(
          tx,
          collectSortedInvoiceIds([result.updated.invoiceId], confirmAllocationInvoiceIds),
          user.id,
        );
      }
      return result.updated!;
    }

    if (input.action === "reconcile") {
      requireFinance();
      const result = await runTransitionInTx(tx, {
        entity: "Payment",
        loadInTx: commonLoad,
        from: ["CONFIRMED"],
        to: "RECONCILED",
        extraData: (current) => {
          const now = new Date();
          return {
            reconcileUserId: user.id,
            reconciledAt: now,
            confirmedAt: current.confirmedAt ?? now,
          };
        },
        audit: () => ({ actorId: user.id, action: "PAYMENT_RECONCILE", before: { status: "CONFIRMED" }, after: { status: "RECONCILED" } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 CONFIRMED 可对账(目标: ${to})` },
      });
      return result.updated!;
    }

    if (input.action === "refund") {
      requireFinance();
      const reason = (input.reason ?? "").trim();
      if (!reason) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "退款需填写原因", 400);
      const result = await runTransitionInTx(tx, {
        entity: "Payment",
        loadInTx: commonLoad,
        from: ["CONFIRMED", "RECONCILED"],
        to: "REFUNDED",
        // P1-2: 把原 payment 翻为 REFUNDED, 累计和 (R-11/R-12) 自动从 CONFIRMED/RECONCILED 池里掉出来
        // 退款即失去对账语义, 清空对账人/对账时间
      precondition: (current, t) =>
        lockAndAssertRefundableNoMatch(t, { id: current.id, contractId: current.contractId, invoiceId: current.invoiceId }),
        extraData: (current) => ({
          remark: `退款:${reason}${current.remark ? ` | 原备注:${current.remark}` : ""}`,
          reconcileUserId: null,
          reconciledAt: null,
          confirmedAt: null,
          updatedById: user.id,
        }),
        audit: (current) => ({
          actorId: user.id,
          action: "PAYMENT_REFUND",
          before: { status: current.status, amount: Number(current.amount) },
          after: { status: "REFUNDED", reason },
        }),
        mismatchError: { ...mismatch, message: (_c, to) => `当前状态不可退款(目标: ${to})` },
      });
      if (result.updated) {
        await clearPaymentAllocationsAndSyncPlansInTx(tx, id, result.updated.invoiceId, user.id);
      }
      return result.updated!;
    }

    if (input.action === "cancel") {
      const result = await runTransitionInTx(tx, {
        entity: "Payment",
        loadInTx: commonLoad,
        from: ["PLANNED"],
        to: "CANCELLED",
        extraData: () => ({ confirmedAt: null }),
        precondition: async (current, t) => {
          await lockPaymentInvoiceScopeInTx(t, { id: current.id, contractId: current.contractId, invoiceId: current.invoiceId });
          if (current.recorderUserId !== user.id && user.roleCode !== "ADMIN" && user.roleCode !== "FINANCE") {
            throw new ApiError(ERROR_CODES.FORBIDDEN, "仅创建人或财务可取消", 403);
          }
        },
        audit: (current) => ({
          actorId: user.id,
          action: "PAYMENT_CANCEL",
          before: { status: "PLANNED", amount: Number(current.amount), bankRefNo: current.bankRefNo },
          after: { status: "CANCELLED" },
        }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 PLANNED 可取消(目标: ${to})` },
      });
      if (result.updated) {
        await clearPaymentAllocationsAndSyncPlansInTx(tx, id, result.updated.invoiceId, user.id);
      }
      return result.updated!;
    }

    if (input.action === "return") {
      // 实务: 财务确认后发现流水号/到账日/方式录错, 退回重录 (CONFIRMED -> PLANNED)。
      // 注意：当前 Payment 无金额编辑接口，金额录错应取消未确认单重登或走退款，不得把文案承诺成可改金额。
      // 与 refund 的区别: refund 是实际退款给客户(终态, 资金流反转); return 只是登记错误回退,
      // 不产生资金流, 退回后保持 PLANNED，核对后由财务重新确认(confirm 支持覆盖流水号/到账日/方式)。
      requireFinance();
      const reason = (input.reason ?? "").trim();
      if (!reason) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "退回需填写原因", 400);
      const result = await runTransitionInTx(tx, {
        entity: "Payment",
        loadInTx: commonLoad,
        from: ["CONFIRMED"],
        to: "PLANNED",
        precondition: async (current, t) => {
          await lockPaymentInvoiceScopeInTx(t, { id: current.id, contractId: current.contractId, invoiceId: current.invoiceId });
        },
        extraData: (current) => ({
          remark: `退回重录:${reason}${current.remark ? ` | 原备注:${current.remark}` : ""}`,
          confirmedAt: null,
          updatedById: user.id,
        }),
        audit: (current) => ({
          actorId: user.id,
          action: "PAYMENT_RETURN",
          before: { status: current.status, amount: Number(current.amount), bankRefNo: current.bankRefNo },
          after: { status: "PLANNED", reason },
        }),
        event: async (current) => ({
          type: "PAYMENT_RETURNED",
          payload: {
            paymentId: current.id,
            paymentNo: current.paymentNo,
            amount: Number(current.amount),
            reason,
          },
          entityKey: `PAYMENT_RETURNED:${current.id}:${Date.now()}`,
          receivers: [current.recorderUserId],
        }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 CONFIRMED 可退回(目标: ${to})` },
      });
      if (result.updated) {
        await clearPaymentAllocationsAndSyncPlansInTx(tx, id, result.updated.invoiceId, user.id);
      }
      return result.updated!;
    }

    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "未知动作", 400);
  }));
}
