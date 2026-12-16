import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { ownerEq } from "@/server/auth/ownership";
import { audit } from "@/server/audit";

/**
 * 合同重新打开的原因枚举. 用于 reopenContract 接口, 写进 ContractReviewLog.comment
 * + audit log, 方便后续追溯 reopen 的真实原因.
 *
 * 设计原则: 用固定枚举 + 可选 reasonNote, 避免自由文本污染审计字段.
 * 新增 reason 时: 同步更新 reopenReasonSchema (lib/validators/contract.ts).
 */
export const REOPEN_REASONS = [
  "recovered_from_fake_close", // cron 误关恢复 (常用于 overdue_terminated 的批量恢复)
  "data_correction",            // 管理员手工修正错误关闭
  "reopen_for_payment",         // 财务补录回款 (合同已正常完结但漏录付款)
  "other",                      // 其它原因, 必填 reasonNote 说明
] as const;

export type ContractReopenReason = (typeof REOPEN_REASONS)[number];

/**
 * Admin 重新打开已完结合同: CLOSED → ACTIVE
 *
 * 触发场景:
 *   1. 历史被宽限期强关的合同 (reason=overdue_terminated, 该自动强关规则已移除),
 *      需要恢复后让财务补录回款
 *   2. admin 手动 closeContract 后发现误操作, 需要重开
 *   3. 合同正常完结 (reason=completed) 但财务漏录部分回款, 临时重开补录
 *
 * 限制:
 *   - 仅 ADMIN 角色可调用 (审计可追溯)
 *   - 当前状态必须为 CLOSED (DRAFT / ACTIVE 拒绝, ENTITY_IMMUTABLE 403)
 *   - 走完整事务 + ContractReviewLog + audit log
 *   - reviewComment 改为 "reopened:<reason>" 作为审计标记
 *
 * 注: 宽限期自动强关 (tryAutoCloseOnOverdue) 已移除, 重开后不会再被自动强关;
 *   合同只会在"到期 + 开票回款双 100% 足额"时由 tryAutoClose 自动完结.
 *
 * 历史批量假完结合一事故见 `docs/history/postmortem/contract-fake-close-recovery.md`；
 * 当前单合同恢复统一走本服务。
 */
export async function reopenContract(
  user: SessionUser,
  id: string,
  reason: ContractReopenReason,
  reasonNote?: string,
) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.UPDATE);
  if (user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可重新打开合同", 403);
  }
  if (reason === "other" && !reasonNote?.trim()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "reason=other 时必须填写 reasonNote 说明", 400);
  }

  return prisma.$transaction(async (tx) => {
    // 用 ownerEq 跟其它 service 一致; ADMIN 是全可见, 这里不影响行为但保持统一
    const c = await tx.contract.findFirst({
      where: { id, deletedAt: null, ...ownerEq(user) },
      select: { id: true, status: true, contractNo: true, totalAmount: true, endDate: true, ownerUserId: true },
    });
    if (!c) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    if (c.status !== "CLOSED") {
      throw new ApiError(
        ERROR_CODES.ENTITY_IMMUTABLE,
        `当前状态 ${c.status} 不可重新打开（须 CLOSED）`,
        403,
      );
    }

    const before = { status: c.status };
    const noteSuffix = reasonNote?.trim() ? `:${reasonNote.trim().slice(0, 200)}` : "";
    const updated = await tx.contract.update({
      where: { id },
      data: {
        status: "ACTIVE",
        // 用 "reopened:<reason>" 前缀作为审计标记, 后续查询/统计可识别
        reviewComment: `reopened:${reason}${noteSuffix}`,
        updatedById: user.id,
      },
    });
    await tx.contractReviewLog.create({
      data: {
        contractId: id,
        reviewerId: user.id,
        action: "MANUAL_REOPEN",
        comment: `数据修复:从 CLOSED 重新打开为 ACTIVE. reason=${reason}${reasonNote ? ` (${reasonNote})` : ""}`,
      },
    });
    await audit(tx, {
      actorId: user.id,
      action: "CONTRACT_MANUAL_REOPEN",
      entity: "Contract",
      entityId: id,
      before,
      after: { status: "ACTIVE", reason, reasonNote: reasonNote ?? null },
    });
    return updated;
  });
}