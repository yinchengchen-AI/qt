import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";

import {ownerEq} from "@/server/auth/ownership";
import { Prisma } from "@prisma/client";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { audit } from "@/server/audit";
import { listAdminUserIds } from "@/server/events/bus";
import { runTransition, runTransitionInTx, SkipTransition } from "@/server/services/status-machine";
import { flushPendingKicks } from "@/server/notifications/hub";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { SYSTEM_USER_ID } from "@/lib/shared/system";

export async function publishContract(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.UPDATE);
  if (user.roleCode !== "ADMIN") throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可发布合同", 403);
  return prisma.$transaction(async (tx) => {
    const c = await tx.contract.findFirst({ where: { id, deletedAt: null, ...ownerEq(user) } });
    if (!c) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    if (c.status !== "DRAFT") {
      throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, `当前状态 ${c.status} 不可发布（须 DRAFT）`, 403);
    }
    const before = { status: c.status };
    const updated = await tx.contract.update({ where: { id }, data: { status: "ACTIVE", updatedById: user.id } });
    await tx.contractReviewLog.create({
      data: { contractId: id, reviewerId: user.id, action: "MANUAL_PUBLISH", comment: "admin 强制发布" }
    });
    await audit(tx, {
      actorId: user.id, action: "CONTRACT_PUBLISH", entity: "Contract", entityId: id,
      before, after: { status: "ACTIVE" }
    });
    return updated;
  }).then((r) => {
    flushPendingKicks();
    return r;
  });
}


export type ContractCloseReason = "completed" | "terminated" | "expired" | "overdue_terminated";


/**
 * 强制完结: admin 手动从 ACTIVE 推到 CLOSED. reason 区分完结原因, 便于统计.
 * 自动完结 (tryAutoClose) 也走这个函数, source 标记 AUTO/MANUAL.
 */
export async function closeContract(
  user: SessionUser,
  id: string,
  reason: ContractCloseReason,
  source: "AUTO" | "MANUAL" = "MANUAL"
) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.UPDATE);
  if (source === "MANUAL" && user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可完结合同", 403);
  }
  return prisma.$transaction(async (tx) => {
    const c = await tx.contract.findFirst({ where: { id, deletedAt: null, ...ownerEq(user) } });
    if (!c) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    if (c.status !== "ACTIVE") {
      throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, `当前状态 ${c.status} 不可完结（须 ACTIVE）`, 403);
    }
    const before = { status: c.status };
    const updated = await tx.contract.update({
      where: { id },
      data: { status: "CLOSED", reviewComment: reason, updatedById: user.id }
    });
    const action = source === "AUTO" ? `AUTO_CLOSE_${reason.toUpperCase()}` : "MANUAL_CLOSE";
    await tx.contractReviewLog.create({
      data: { contractId: id, reviewerId: user.id, action, comment: reason }
    });
    await audit(tx, {
      actorId: user.id,
      action: `CONTRACT_${action}`,
      entity: "Contract",
      entityId: id,
      before,
      after: { status: "CLOSED", reason }
    });
    return updated;
  }).then((r) => {
    flushPendingKicks();
    return r;
  });
}


// =====================================================
// P11: 合同 360 度视图
// =====================================================

export type PublishableCheck = {
  /** 是否满足 DRAFT → ACTIVE 自动发布的全部前置条件 */
  eligible: boolean;
  /** 缺失的字段/校验项(中英混合, 直接给前端展示用). eligible=true 时为空数组 */
  missing: string[];
};

/**
 * DRAFT → ACTIVE 校验: 字段完整 + 至少 1 附件.
 * 字段: customerId / contractNo / title / serviceType / signDate / startDate / endDate /
 *       totalAmount > 0 / taxRate >= 0 / ownerUserId / signerId + attachments.length > 0
 *
 * 返回结构化结果(而不是单纯 boolean)便于:
 *   - tryAutoPublish 内部 precondition 用 .eligible
 *   - GET /api/contracts/[id]/publish-eligibility 透传给前端, 让 admin 看到具体缺什么
 */
export function checkPublishable(c: {
  customerId: string;
  contractNo: string;
  title: string;
  serviceType: string;
  signDate: Date | null;
  startDate: Date | null;
  endDate: Date | null;
  totalAmount: { toString(): string } | number | string;
  taxRate: { toString(): string } | number | string;
  ownerUserId: string;
  signerId: string;
  attachments: unknown;
}): PublishableCheck {
  const missing: string[] = [];
  if (!c.customerId) missing.push("客户 (customerId)");
  if (!c.contractNo) missing.push("合同编号 (contractNo)");
  if (!c.title) missing.push("合同标题 (title)");
  if (!c.serviceType) missing.push("服务类型 (serviceType)");
  if (!c.signDate) missing.push("签订日期 (signDate)");
  if (!c.startDate) missing.push("开始日期 (startDate)");
  if (!c.endDate) missing.push("结束日期 (endDate)");
  const total = Number(c.totalAmount);
  const tax = Number(c.taxRate);
  if (!(total > 0)) missing.push("合同总额 > 0 (totalAmount)");
  if (!(tax >= 0)) missing.push("税率 >= 0 (taxRate)");
  if (!c.ownerUserId) missing.push("项目负责人 (ownerUserId)");
  if (!c.signerId) missing.push("签订人 (signerId)");
  const att = c.attachments;
  if (!Array.isArray(att) || att.length === 0) missing.push("至少 1 个附件 (attachments)");
  return { eligible: missing.length === 0, missing };
}

/** @deprecated 用 checkPublishable().eligible 替代; 保留仅为旧 caller 不破坏编译 */
export function isPublishable(c: Parameters<typeof checkPublishable>[0]): boolean {
  return checkPublishable(c).eligible;
}

/**
 * 在事务内尝试 DRAFT → ACTIVE. 状态不匹配 / 字段不满足 → 静默 no-op.
 * 写入 ContractReviewLog + audit + emit 通知. SYSTEM_USER_ID 作为 actor.
 */

export async function tryAutoPublish(tx: Prisma.TransactionClient, contractId: string): Promise<"PUBLISHED" | "SKIPPED"> {
  const result = await runTransitionInTx(
    tx,
    {
      entity: "Contract",
      loadInTx: (t) => t.contract.findFirst({
        where: { id: contractId, deletedAt: null },
        select: { id: true, status: true, contractNo: true, ownerUserId: true, signerId: true, customerId: true, title: true, serviceType: true, signDate: true, startDate: true, endDate: true, totalAmount: true, taxRate: true, attachments: true },
      }),
      from: ["DRAFT"],
      to: "ACTIVE",
      precondition: (c) => {
        // 字段不全视作 SKIPPED 静默跳过, 由后续 PATCH 重新评估
        if (!checkPublishable(c).eligible) throw new SkipTransition();
      },
      audit: (c) => ({
        actorId: SYSTEM_USER_ID,
        action: "CONTRACT_AUTO_PUBLISH",
        before: { status: c.status },
        after: { status: "ACTIVE" },
      }),
      reviewLog: () => ({
        reviewerId: SYSTEM_USER_ID,
        action: "AUTO_PUBLISH",
        comment: "字段完整 + 附件就位, 系统自动发布",
      }),
      event: async (c, t) => {
        const admins = await listAdminUserIds(t);
        return {
          type: "CONTRACT_AUTO_EXECUTED",
          payload: { contractId: c.id, contractNo: c.contractNo },
          receivers: Array.from(new Set([c.ownerUserId, ...admins])),
        };
      },
      silentSkip: true,
    },
  );
  return result.result === "DONE" ? "PUBLISHED" : "SKIPPED";
}

/**
 * R-07: 合同满足完结条件 → ACTIVE → CLOSED.
 *
 * 三个硬前置条件 (全部满足才关):
 *   1. endDate < now                  (合同已过自然到期日)
 *   2. 开票足额  (已开票金额 >= totalAmount - MONEY_TOLERANCE, 即 100% 足额)
 *   3. 回款足额  (CONFIRMED + RECONCILED 之和 >= totalAmount - MONEY_TOLERANCE)
 *
 * 状态不匹配 / 任一前置条件不满足 → 静默 no-op.
 *
 * reason 在自动路径下恒为 "completed" (合同自然到期 + 钱齐了, 项目完结).
 *   - "expired" 作为 reason 仅用于 manual close (admin 选 expired 兜底);
 *     自动路径不再产生, 因为 endDate<now + 双足额 已经隐含 "expired", 但 reason 字段
 *     仍标 "completed" 跟 "人工因客户跑路标 terminated" 区分开。
 *   - "overdue_terminated" 历史上由已移除的宽限期强关 (tryAutoCloseOnOverdue) 产生,
 *     该规则取消后仅作为历史数据兼容保留 (risk-score/workbench 仍统计历史强关合同)。
 *
 * 注: DESIGN-v3.md R-07 提到的"项目全 ACCEPTED/CLOSED"在当前 schema 下无 Project 子表支撑,
 *     简化为仅校验开票+回款; 验收环节由 admin 在前端操作中体现 (人工确认后手动调 closeContract).
 */
export async function tryAutoClose(contractId: string, now: Date): Promise<"CLOSED" | "SKIPPED"> {
  const result = await runTransition({
    entity: "Contract",
    id: contractId,
    loadInTx: (tx) => tx.contract.findFirst({
      where: { id: contractId, deletedAt: null },
      select: { id: true, status: true, contractNo: true, totalAmount: true, endDate: true, ownerUserId: true },
    }),
    from: ["ACTIVE"],
    to: "CLOSED",
    precondition: async (c, tx) => {
      // 条件 1: endDate < now (合同已过自然到期日)
      if (!c.endDate || c.endDate >= now) throw new SkipTransition();

      // 条件 2/3 共用阈值: 合同总额 100% 足额 (0.01 元容差)
      const total = new Prisma.Decimal(c.totalAmount.toString());
      const effectiveThreshold = total.minus(MONEY_TOLERANCE);

      // 条件 2: 开票足额 (口径含 RED_FLUSHED: 红冲对 +A/−A 净 0, 避免红冲+重开+回款后永远漏关)
      const invoiced = await tx.invoice.aggregate({
        where: { contractId, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }, deletedAt: null },
        _sum: { amount: true },
      });
      const invoicedSum = new Prisma.Decimal(invoiced._sum.amount?.toString() ?? "0");
      if (invoicedSum.lessThan(effectiveThreshold)) throw new SkipTransition();

      // 条件 3: 回款足额 (CONFIRMED + RECONCILED 都算入账;PLANNED 不算)
      const paid = await tx.payment.aggregate({
        where: { contractId, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
        _sum: { amount: true },
      });
      const paidSum = new Prisma.Decimal(paid._sum.amount?.toString() ?? "0");
      if (paidSum.lessThan(effectiveThreshold)) throw new SkipTransition();
    },
    extraData: () => ({ reviewComment: "completed" as ContractCloseReason }),
    audit: () => ({
      actorId: SYSTEM_USER_ID,
      action: "CONTRACT_AUTO_CLOSE_COMPLETED",
      before: { status: "ACTIVE" },
      after: { status: "CLOSED", reason: "completed" },
    }),
    reviewLog: () => ({
      reviewerId: SYSTEM_USER_ID,
      action: "AUTO_CLOSE_COMPLETED",
      comment: "合同已过到期日且开票回款双 100% 足额, 系统自动完结",
    }),
    event: async (c, tx) => {
      const admins = await listAdminUserIds(tx);
      return {
        type: "CONTRACT_AUTO_COMPLETED",
        payload: { contractId: c.id, contractNo: c.contractNo, reason: "completed", endDate: c.endDate },
        receivers: Array.from(new Set([c.ownerUserId, ...admins])),
      };
    },
    silentSkip: true,
  });
  return result.result === "DONE" ? "CLOSED" : "SKIPPED";
}
