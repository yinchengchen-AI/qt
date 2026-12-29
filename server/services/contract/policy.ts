import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { requirePermission } from "@/server/auth/permissions";
import { assertRecordWritable } from "@/server/auth/ownership";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";

export type ContractEditGateTarget = { ownerUserId: string; status: string; deletedAt?: Date | null };

/** 与 updateContract 原错误码、状态码、文案保持一致的可编辑守门。 */
export function assertContractEditable(user: SessionUser, existing: ContractEditGateTarget): void {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.UPDATE);
  if (existing.deletedAt) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  assertRecordWritable(user, existing.ownerUserId, "合同");
  if (user.roleCode !== "ADMIN" && existing.status !== "DRAFT") {
    throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "当前状态不可修改", 403);
  }
}

export function canEditContract(user: SessionUser, existing: ContractEditGateTarget): boolean {
  try {
    assertContractEditable(user, existing);
    return true;
  } catch {
    return false;
  }
}
