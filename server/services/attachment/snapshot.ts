// 附件快照解析统一工具。吃掉 contract.ts:resolveAttachmentSnapshots 和
// invoice.ts:resolveInvoiceAttachmentSnapshots 两个 ~60 行副本。区别仅是绑定目标
// (contractId / invoiceId), 用 bind: "Contract" | "Invoice" 区分。
//
// 行为契约:
//   - 把前端传的附件快照用 DB 真实记录重写(防 spoofing)
//   - 事务内把 presign 时落 tmp/ 的附件绑到目标 entity (contractId / invoiceId)
//   - 已绑当前 entity: 放过
//   - 已绑其它 entity: 拒绝 (防越权)
//   - legacy- 前缀: 原样保留 (历史迁移数据, 不走 DB 校验)
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { Prisma } from "@prisma/client";

const LEGACY_PREFIX = "legacy-";
export const MAX_PER_ENTITY = 5;

/**
 * legacy-* 快照只允许保留“父单据既有快照里已经存在”的历史条目，绝不接受客户端新编一个 legacy id
 * 来冒充附件数量（例如绕过合同自动发布的“至少 1 个附件”门槛）。
 */
export function assertTrustedLegacyAttachments(
  raw: RawAttachment[],
  existingSnapshot?: unknown,
): void {
  const allowed = new Set<string>();
  if (Array.isArray(existingSnapshot)) {
    for (const item of existingSnapshot) {
      if (item && typeof item === "object") {
        const id = (item as { id?: unknown }).id;
        if (typeof id === "string" && id.startsWith(LEGACY_PREFIX)) allowed.add(id);
      }
    }
  }
  const forged = raw.find((r) => r.id.startsWith(LEGACY_PREFIX) && !allowed.has(r.id));
  if (forged) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "无效的历史附件标识，请通过上传附件添加", 400);
  }
}

export type AttachmentBind = "Contract" | "Invoice";

export type RawAttachment = {
  id: string;
  name: string;
  url?: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
};

type ResolvedAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  url?: string;
};

/**
 * 把前端传的附件快照用 DB 真实记录重写(防 spoofing),
 * 同时在事务内把 presign 时落 tmp/ 的附件绑到目标 entity。
 */
export async function resolveAttachmentSnapshots(
  raw: RawAttachment[],
  bind: AttachmentBind,
  entityId: string,
  tx: Prisma.TransactionClient,
  actorUserId?: string,
): Promise<Prisma.InputJsonValue> {
  if (raw.length === 0) return [] as unknown as Prisma.InputJsonValue;
  if (raw.length > MAX_PER_ENTITY) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `附件最多 ${MAX_PER_ENTITY} 个`, 400);
  }
  if (new Set(raw.map((r) => r.id)).size !== raw.length) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "附件列表存在重复项", 400);
  }
  const legacyEntries = raw.filter((r) => r.id.startsWith(LEGACY_PREFIX));
  const realEntries = raw.filter((r) => !r.id.startsWith(LEGACY_PREFIX));

  const resolvedFromDb: ResolvedAttachment[] = [];
  if (realEntries.length > 0) {
    const ids = [...new Set(realEntries.map((r) => r.id))];
    const found = await tx.attachment.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: {
        id: true, originalName: true, mimeType: true, size: true,
        uploadedById: true, uploadedAt: true, contractId: true, invoiceId: true,
        employeeProfileId: true, uploadCompletedAt: true,
      },
    });
    if (found.length !== ids.length) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "附件 id 无效或已删除", 400);
    }
    if (found.some((a) => !a.uploadCompletedAt)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "附件尚未上传完成，请等待上传成功后再保存", 422);
    }
    // 绑定到当前 entity: 没绑过且不属于员工档案 -> 绑过来；临时附件只能由上传者本人绑定
    const toBind = found.filter((a) => !a.contractId && !a.invoiceId && !a.employeeProfileId);
    if (toBind.length > 0) {
      if (actorUserId && toBind.some((a) => a.uploadedById !== actorUserId)) {
        throw new ApiError(ERROR_CODES.FORBIDDEN, "不能绑定他人上传的临时附件", 403);
      }
      const bound = await tx.attachment.updateMany({
        where: { id: { in: toBind.map((a) => a.id) }, deletedAt: null, contractId: null, invoiceId: null, employeeProfileId: null },
        data: bind === "Contract" ? { contractId: entityId } : { invoiceId: entityId },
      });
      if (bound.count !== toBind.length) {
        throw new ApiError(ERROR_CODES.CONFLICT, "部分附件已被删除或绑定状态已变化，请重新选择附件", 409);
      }
    }
    // 已绑当前 entity -> 放过; 已绑其它 -> 拒绝
    const isConflict = (a: typeof found[number]): boolean => {
      if (a.employeeProfileId) return true;
      if (bind === "Contract") {
        if (a.invoiceId) return true;
        if (a.contractId && a.contractId !== entityId) return true;
        return false;
      }
      if (a.contractId) return true;
      if (a.invoiceId && a.invoiceId !== entityId) return true;
      return false;
    };
    const others = found.filter(isConflict);
    if (others.length > 0) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "部分附件已绑定到其它合同/发票", 403);
    }
    resolvedFromDb.push(...found.map((a) => ({
      id: a.id,
      name: a.originalName,
      mimeType: a.mimeType,
      size: a.size,
      uploadedBy: a.uploadedById,
      uploadedAt: a.uploadedAt.toISOString(),
    })));
  }

  // 保持原顺序: legacy 在它提交的位置保留; real 用 DB 记录覆盖
  const byId = new Map<string, ResolvedAttachment>();
  for (const e of legacyEntries) byId.set(e.id, e as ResolvedAttachment);
  for (const e of resolvedFromDb) byId.set(e.id, e);
  return raw.map((r) => byId.get(r.id)!) as unknown as Prisma.InputJsonValue;
}
