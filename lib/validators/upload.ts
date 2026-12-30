// /api/files/presign-upload 共享 body schema
// 抽出来便于在 vitest 直接 import 测试,避免 from "@/app/api/..." 反向依赖
import { z } from "zod";

export const presignUploadBodySchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(127),
  size: z.number().int().positive(),
  contractId: z.string().optional().nullable(),
  invoiceId: z.string().optional().nullable(),
  employeeProfileId: z.string().optional().nullable(),
  // 合同交付物附件标记 (true 表示这是合同详情"交付物"tab 上传的交付文件, 写权限仅 admin / 签订人 / 负责人)
  isDeliverable: z.boolean().optional().default(false),
  // PR6:附件分类。GENERAL(默认)/ AVATAR / ID_CARD_FRONT / ID_CARD_BACK / CERTIFICATE
  category: z.enum(["GENERAL", "AVATAR", "ID_CARD_FRONT", "ID_CARD_BACK", "CERTIFICATE"]).optional().default("GENERAL")
});

export type PresignUploadBody = z.infer<typeof presignUploadBodySchema>;

/** 与服务端 MinIO 上传共用同一份白名单/大小上限，供浏览器 beforeUpload 提前拦截。 */
export const UPLOAD_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
  "text/plain",
  "text/csv",
  "application/zip"
] as const;

export const MAX_UPLOAD_FILE_SIZE = 20 * 1024 * 1024;

export function validateUploadFileMeta(file: { type?: string; size?: number }): string | null {
  const size = Number(file.size ?? 0);
  const mime = file.type || "application/octet-stream";
  if (!Number.isFinite(size) || size <= 0 || size > MAX_UPLOAD_FILE_SIZE) {
    return `文件大小必须在 1B ~ ${MAX_UPLOAD_FILE_SIZE / 1024 / 1024}MB 之间`;
  }
  if (!(UPLOAD_ALLOWED_MIME_TYPES as readonly string[]).includes(mime)) {
    return `不支持的文件类型：${mime}，请上传 PDF、Office、图片、文本或 ZIP 文件`;
  }
  return null;
}

/** 表单提交前校验 UploadFile[]：上传中或失败项必须阻止提交，避免静默丢附件。 */
export function getUploadListValidationError(files: unknown): string | null {
  if (!Array.isArray(files) || files.length === 0) return null;
  for (const item of files) {
    if (!item || typeof item !== "object") continue;
    const status = (item as { status?: unknown }).status;
    if (status === "error") return "有附件上传失败，请移除失败项后重新上传";
    if (status === "uploading") return "附件仍在上传中，请等待上传完成后再保存";
  }
  return null;
}

export function uploadListReadyRule() {
  return {
    validator: async (_rule: unknown, value: unknown) => {
      const err = getUploadListValidationError(value);
      if (err) throw new Error(err);
    }
  };
}
