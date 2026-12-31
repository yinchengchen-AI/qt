// presign upload / download 业务封装
// - 上传:MIME/大小校验 + 权限/归属校验 + 存储桶检查 + 写 Attachment 记录 + 返回代理上传 URL
// - 下载:鉴权(角色) + 校验对象存在 + 返回代理下载 URL
// 浏览器实际拿数据走 Next.js 代理(/api/files/upload/[id] / /api/files/raw/[id]),
// 而不是直接打 MinIO — 因为 MinIO 绑在 server-localhost:9000,公网到不了;
// 代理让前端只走 3000,不需要在阿里云安全组开 9000
import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { hasPermission, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { RoleCode } from "@/lib/types/enums";
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE,
  ensureBucketAndCors,
  extFromMime,
  getBucket,
  getS3Client,
  isAllowedMimeType,
  slugFilename
} from "./minio";

const UPLOAD_TTL_SEC = 5 * 60; // 5 min
const DOWNLOAD_TTL_SEC = 5 * 60; // 5 min

export type PresignUploadInput = {
  filename: string;
  mimeType: string;
  size: number;
  category?: "GENERAL" | "AVATAR" | "ID_CARD_FRONT" | "ID_CARD_BACK" | "CERTIFICATE";
  contractId?: string | null;
  invoiceId?: string | null;
  employeeProfileId?: string | null;
  uploadedById: string;
  // 合同交付物附件标记 (true = 这是合同"交付物"tab 的实际交付文件);
  // 写权限仅 admin / 合同签订人 / 合同负责人 (assertCanManageDeliverables)
  isDeliverable?: boolean;
};

export type PresignUploadResult = {
  attachmentId: string;
  url: string; // 相对路径,前端直接 PUT
  objectKey: string;
  expiresAt: string; // ISO
};

// 交付物附件写权限: 管理员 / 合同签订人 / 合同负责人 三者之一.
// 在 presignUpload 与 softDeleteAttachment 复用, 行为集中.
// 传 contractId 才能校验; 调用方应保证 contractId 存在 (来自 Attachment.contractId).
async function assertCanManageDeliverables(
  userId: string,
  contractId: string | null
): Promise<void> {
  if (!contractId) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      "交付物附件必须关联到具体合同 (contractId 缺失)",
      422
    );
  }
  const [contract, user] = await Promise.all([
    prisma.contract.findUnique({
      where: { id: contractId },
      select: { ownerUserId: true, signerId: true, deletedAt: true }
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { role: { select: { code: true } } }
    })
  ]);
  if (!contract || contract.deletedAt) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在或已删除", 404);
  }
  const isAdmin = user?.role?.code === "ADMIN";
  const isSigner = contract.signerId === userId;
  const isOwner = contract.ownerUserId === userId;
  if (!isAdmin && !isSigner && !isOwner) {
    throw new ApiError(
      ERROR_CODES.FORBIDDEN,
      "仅管理员/签订人/负责人可管理交付物附件",
      403
    );
  }
}

// H4 归属校验: 非交付物附件此前对 contractId/invoiceId/employeeProfileId 零校验,
// 任意登录用户可向他人合同/发票/档案注入附件。此处按绑定目标逐一校验写权限,
// 与 canReadAttachment 的读侧规则对齐, 防止 IDOR 注入。
async function assertCanAttachToTarget(input: {
  userId: string;
  contractId?: string | null;
  invoiceId?: string | null;
  employeeProfileId?: string | null;
}): Promise<void> {
  const { userId, contractId, invoiceId, employeeProfileId } = input;
  if (!contractId && !invoiceId && !employeeProfileId) return; // tmp 附件: 仅上传者可读, 低风险

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: { select: { code: true } } }
  });
  const roleCode = user?.role?.code;
  if (roleCode === "ADMIN") return; // 管理员全通
  // OPS: 行政维护者, 当前不在放行白名单里 — 表明 OPS 不被预期往合同/发票上传附件.
  // 不显式拒绝(以保持后续如"行政可上传资质附件"扩展点), 由 owner/signer/FINANCE/ADMIN 兜底.

  if (contractId) {
    const contract = await prisma.contract.findUnique({
      where: { id: contractId },
      select: { ownerUserId: true, signerId: true, deletedAt: true }
    });
    if (!contract || contract.deletedAt) {
      throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在或已删除", 404);
    }
    // 与读侧对齐: owner / 签订人 可挂; FINANCE 走读权限也常需附凭证, 一并放行
    if (contract.ownerUserId !== userId && contract.signerId !== userId && roleCode !== "FINANCE") {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "无权向该合同上传附件", 403);
    }
  }

  if (invoiceId) {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        applicantUserId: true,
        createdById: true,
        deletedAt: true,
        contract: { select: { ownerUserId: true, createdById: true } }
      }
    });
    if (!invoice || invoice.deletedAt) {
      throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在或已删除", 404);
    }
    const canInvoice =
      roleCode === "FINANCE" ||
      invoice.applicantUserId === userId ||
      invoice.createdById === userId ||
      invoice.contract?.ownerUserId === userId ||
      invoice.contract?.createdById === userId;
    if (!canInvoice) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "无权向该发票上传附件", 403);
    }
  }

  if (employeeProfileId) {
    const profile = await prisma.employeeProfile.findUnique({
      where: { id: employeeProfileId },
      select: { userId: true }
    });
    if (!profile) {
      throw new ApiError(ERROR_CODES.NOT_FOUND, "员工档案不存在", 404);
    }
    // 仅本人或 ADMIN(已在上面 return) 可向档案上传; 避免向他人档案注入 PII/伪造证件
    if (profile.userId !== userId) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "无权向该员工档案上传附件", 403);
    }
  }
}

export async function presignUpload(input: PresignUploadInput): Promise<PresignUploadResult> {
  if (!isAllowedMimeType(input.mimeType)) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `不支持的文件类型:${input.mimeType};允许:${[...ALLOWED_MIME_TYPES].join(", ")}`,
      400
    );
  }
  if (input.size <= 0 || input.size > MAX_FILE_SIZE) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `文件大小必须在 1B ~ ${MAX_FILE_SIZE / 1024 / 1024}MB 之间`,
      400
    );
  }
  if (!input.filename || input.filename.length > 255) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "filename 无效", 400);
  }

  // 交付物附件写权限校验: 必须在 contractId 存在的前提下, 用户是 admin / 签订人 / 负责人
  // 非交付物附件 (isDeliverable=false) 走下方的归属校验 (H4)
  // 校验与归属权限先于存储桶配置解析: 非法/越权请求即使未配置 MinIO 也应返回准确的 4xx 错误
  const isDeliverable = input.isDeliverable === true;
  if (isDeliverable) {
    await assertCanManageDeliverables(input.uploadedById, input.contractId ?? null);
  } else {
    await assertCanAttachToTarget({
      userId: input.uploadedById,
      contractId: input.contractId ?? null,
      invoiceId: input.invoiceId ?? null,
      employeeProfileId: input.employeeProfileId ?? null
    });
  }

  await ensureBucketAndCors();
  const bucket = getBucket();
  const ext = extFromMime(input.mimeType);
  const safeName = slugFilename(input.filename).replace(/\.[^.]+$/, "") || "file";

  // 先写 Attachment 记录,拿到 cuid 作为 objectKey 一部分
  // 这样下载时直接按 id 查即可,objectKey 永远从 DB 出,不会因前端篡改而越权
  const now = new Date();
  const att = await prisma.attachment.create({
    data: {
      objectKey: "placeholder", // 下面立即覆盖
      bucket,
      originalName: input.filename,
      mimeType: input.mimeType,
      size: input.size,
      uploadedById: input.uploadedById,
      contractId: input.contractId ?? null,
      invoiceId: input.invoiceId ?? null,
      employeeProfileId: input.employeeProfileId ?? null,
      isDeliverable,
      category: input.category ?? "GENERAL",
      uploadCompletedAt: null
    }
  });
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  // 路径规则:
  //   合同关联: contracts/{contractId}/{yyyy}/{mm}/{cuid}-{name}.{ext}
  //   发票关联: invoices/{invoiceId}/{yyyy}/{mm}/{cuid}-{name}.{ext}
  //   员工档案关联: employee-profiles/{employeeProfileId}/{yyyy}/{mm}/{cuid}-{name}.{ext}
  //   暂未绑定: tmp/{yyyy}/{mm}/{cuid}-{name}.{ext}
  const objectKey = input.contractId
    ? `contracts/${input.contractId}/${yyyy}/${mm}/${att.id}-${safeName}.${ext}`
    : input.invoiceId
      ? `invoices/${input.invoiceId}/${yyyy}/${mm}/${att.id}-${safeName}.${ext}`
      : input.employeeProfileId
        ? `employee-profiles/${input.employeeProfileId}/${yyyy}/${mm}/${att.id}-${safeName}.${ext}`
        : `tmp/${yyyy}/${mm}/${att.id}-${safeName}.${ext}`;

  await prisma.attachment.update({
    where: { id: att.id },
    data: { objectKey }
  });

  // 走 Next.js 代理 — 前端 PUT 到 /api/files/upload/<id>,路由会做鉴权 + 写 MinIO
  const url = `/api/files/upload/${att.id}`;
  return {
    attachmentId: att.id,
    url,
    objectKey,
    expiresAt: new Date(now.getTime() + UPLOAD_TTL_SEC * 1000).toISOString()
  };
}

export type PresignDownloadInput = {
  attachmentId: string;
  userId: string;
};

export type PresignDownloadResult = {
  url: string;
  expiresAt: string;
  originalName: string;
  size: number;
  mimeType: string;
};

// 通用读取附件 + 鉴权(被 presignDownload 和 /api/files/raw/[id] 共用)
// 保证下载授权逻辑只有一份,行为一致
export type AttachmentForRead = NonNullable<Awaited<ReturnType<typeof getAttachmentForRead>>>;

export async function getAttachmentForRead(id: string) {
  return prisma.attachment.findUnique({
    where: { id },
    include: {
      invoice: {
        select: {
          id: true,
          deletedAt: true,
          applicantUserId: true,
          createdById: true,
          contractId: true,
          contract: { select: { ownerUserId: true, createdById: true } }
        }
      },
      contract: { select: { id: true, deletedAt: true } },
      // 头像/证书扫描件可能未挂 employeeProfileId(新建档案时档案尚不存在,先落 tmp),
      // 保存后通过反向关系归属到档案 —— 读侧按档案附件同一口径判定
      avatarOfProfile: { select: { userId: true } },
      certificateAttachments: { take: 1, select: { profile: { select: { userId: true } } } }
    }
  });
}

export async function canReadAttachment(att: AttachmentForRead, userId: string): Promise<boolean> {
  // 鉴权规则(放行其一即可):
  //   1) 上传者本人
  //   2) 员工档案附件(PII, 含身份证照): 仅 档案本人 / ADMIN / OPS, 不走下方 FINANCE 全员放行
  //   3) 头像/证书扫描件(经反向关系归属到档案, 未挂 employeeProfileId 的 tmp): 同 2)
  //   4) ADMIN / FINANCE 角色(非档案附件)
  //   5) 合同/发票附件: 任何对父资源有 READ 权限的角色 (读放开后随行级读口径)
  //   6) 都没有(tmp 上传) -> 仅上传者可读
  // 父单据已软删的附件不再对外提供下载/预览（回收站恢复后恢复可读）
  if (att.deletedAt || att.contract?.deletedAt || att.invoice?.deletedAt) return false;
  if (att.uploadedById === userId) return true;

  // 单次查询: 角色 (读放开后合同 owner 检查已并入角色 READ 判定, 无需再拉合同行)
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: { select: { code: true } } } });
  // 员工档案附件收紧 (role-browse-permissions todo 2): 本人 / ADMIN / OPS 之外一律拒绝
  if (att.employeeProfileId) {
    if (u?.role?.code === "ADMIN" || u?.role?.code === "OPS") return true;
    const profile = await prisma.employeeProfile.findUnique({
      where: { id: att.employeeProfileId },
      select: { userId: true }
    });
    return profile?.userId === userId;
  }
  // 反向关系兜底: 头像(avatarOfProfile) / 证书扫描件(certificateAttachments→profile)
  const profileOwnerId =
    att.avatarOfProfile?.userId ??
    att.certificateAttachments?.[0]?.profile?.userId;
  if (profileOwnerId) {
    if (u?.role?.code === "ADMIN" || u?.role?.code === "OPS") return true;
    return profileOwnerId === userId;
  }
  // 纯 tmp 未绑定附件：除上传者本人（上面已放行）外不对其他角色开放
  if (!att.contractId && !att.invoiceId) return false;
  if (u?.role?.code === "ADMIN" || u?.role?.code === "FINANCE") return true;
  // 读放开 (role-browse-permissions todo 9): 附件下载随父记录 READ 权限放开
  const role = u?.role?.code as RoleCode | undefined;
  if (att.contractId && role && hasPermission(role, RESOURCE.CONTRACT, ACTION.READ)) return true;
  if (att.invoiceId && role && hasPermission(role, RESOURCE.INVOICE, ACTION.READ)) return true;
  return false;
}

export async function presignDownload(input: PresignDownloadInput): Promise<PresignDownloadResult> {
  const att = await getAttachmentForRead(input.attachmentId);
  if (!att || att.deletedAt) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "附件不存在或已删除", 404);
  }
  if (!(await canReadAttachment(att, input.userId))) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "无权下载此附件", 403);
  }

  await ensureBucketAndCors();
  const client = getS3Client();

  // 校验对象真实存在(defense-in-depth:raw 路由会再 GetObject 一次)
  try {
    await client.send(new HeadObjectCommand({ Bucket: att.bucket, Key: att.objectKey }));
  } catch {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "对象在 MinIO 中不存在", 404);
  }

  // 走 Next.js 代理 — 前端 GET /api/files/raw/<id>,路由会做同样的鉴权 + 流式回对象
  const url = `/api/files/raw/${att.id}`;
  return {
    url,
    expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SEC * 1000).toISOString(),
    originalName: att.originalName,
    size: att.size,
    mimeType: att.mimeType
  };
}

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

// 软删除
export async function softDeleteAttachment(attachmentId: string, userId: string): Promise<void> {
  const att = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    include: { invoice: { select: { id: true, status: true, applicantUserId: true, createdById: true, contractId: true, contract: { select: { ownerUserId: true, createdById: true } } } } }
  });
  if (!att || att.deletedAt) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "附件不存在", 404);
  }
  // 交付物附件 (isDeliverable=true): admin / 合同签订人 / 合同负责人 三者之一才能删
  // 走 assertCanManageDeliverables 复用同一份鉴权逻辑
  if (att.isDeliverable) {
    await assertCanManageDeliverables(userId, att.contractId);
    await markAttachmentSoftDeleted(attachmentId, userId);
    return;
  }
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: { select: { code: true } } }
  });
  const isAdmin = u?.role?.code === "ADMIN";
  // 已开具发票的凭证附件属于票面归档资料，非管理员不可直接删除（含上传者本人）
  if (att.invoice?.status === "ISSUED" && !isAdmin) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "已开具发票的凭证附件不可删除；如需调整请联系管理员", 403);
  }
  // 非交付物附件: 沿用旧规则 — 上传者本人 / 合同 owner / 发票 applicant / 发票所属合同 owner / admin
  // 员工档案附件: 仅 ADMIN 可删除
  if (att.uploadedById !== userId) {
    if (att.employeeProfileId && !isAdmin) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "无权删除此附件", 403);
    }
    let allowed = false;
    if (att.contractId) {
      const c = await prisma.contract.findUnique({
        where: { id: att.contractId },
        select: { ownerUserId: true }
      });
      if (c?.ownerUserId === userId) allowed = true;
    }
    if (!allowed && att.invoice) {
      if (att.invoice.applicantUserId === userId || att.invoice.createdById === userId) {
        allowed = true;
      } else if (att.invoice.contract) {
        const c = att.invoice.contract;
        if (c.ownerUserId === userId || c.createdById === userId) allowed = true;
      }
    }
    if (!isAdmin && !allowed) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "无权删除此附件", 403);
    }
  }
  await markAttachmentSoftDeleted(attachmentId, userId);
  // 同步清理合同 attachments JSON 快照,避免详情页/编辑页出现已删除附件
  if (att.contractId && !att.isDeliverable) {
    await removeAttachmentFromContractSnapshot(att.contractId, attachmentId);
  }
  if (att.invoiceId && !att.isDeliverable) {
    await removeAttachmentFromInvoiceSnapshot(att.invoiceId, attachmentId);
  }
}

async function removeAttachmentFromContractSnapshot(contractId: string, attachmentId: string): Promise<void> {
  const contract = await prisma.contract.findUnique({
    where: { id: contractId },
    select: { id: true, deletedAt: true, attachments: true }
  });
  if (!contract || contract.deletedAt) return;
  const attachmentSchema = z.array(z.object({ id: z.string().optional() }).passthrough());
  const parsed = attachmentSchema.safeParse(contract.attachments);
  const list = parsed.success ? parsed.data : [];
  const filtered = list.filter((a) => a.id !== attachmentId);
  if (filtered.length !== list.length) {
    await prisma.contract.update({
      where: { id: contractId },
      data: { attachments: filtered as Prisma.InputJsonValue }
    });
  }
}

async function removeAttachmentFromInvoiceSnapshot(invoiceId: string, attachmentId: string): Promise<void> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, deletedAt: true, attachments: true }
  });
  if (!invoice || invoice.deletedAt) return;
  const attachmentSchema = z.array(z.object({ id: z.string().optional() }).passthrough());
  const parsed = attachmentSchema.safeParse(invoice.attachments);
  const list = parsed.success ? parsed.data : [];
  const filtered = list.filter((a) => a.id !== attachmentId);
  if (filtered.length !== list.length) {
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { attachments: filtered as Prisma.InputJsonValue }
    });
  }
}
