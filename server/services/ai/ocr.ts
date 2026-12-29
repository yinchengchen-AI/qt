import { createHash } from "node:crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { Attachment } from "@prisma/client";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { canReadAttachment, getAttachmentForRead } from "@/server/storage/presign";
import { getS3Client } from "@/server/storage/minio";
import { AiCallError, AI_FEATURE, assertAiReady, deepseekToolBaseUrl, logAiUsage } from "./client";
import { cleanOcrPageText, sha256TextPages, type OcrPage } from "./ocr-pages";
import { estimateOcrCostUsd } from "./pricing";
import { Semaphore } from "./semaphore";
export const OCR_SUPPORTED_MIMES = [
  "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/jpeg", "image/png"
] as const;
export type OcrSupportedMime = (typeof OCR_SUPPORTED_MIMES)[number];
export const OCR_PIPELINE_VERSION = "ocr-text-v2";
export const OCR_API_VERSION = "ocr-api-v1";
export const MAX_AI_DOCUMENT_PAGES = 120;
export const MAX_AI_DOCUMENT_CHARS = 300_000;
const MAX_BYTES = 20 * 1024 * 1024;
const OCR_TIMEOUT_MS = 195_000;
const ocrHttpSemaphore = new Semaphore(2);
export function isOcrSupportedMime(mime: string): mime is OcrSupportedMime {
  return (OCR_SUPPORTED_MIMES as readonly string[]).includes(mime);
}
function extForMime(mime: string): string {
  switch (mime) {
    case "application/pdf": return "pdf";
    case "application/msword": return "doc";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": return "docx";
    case "image/jpeg": return "jpg";
    case "image/png": return "png";
    default: return "bin";
  }
}
export async function readAttachmentBuffer(att: Pick<Attachment, "bucket" | "objectKey" | "size">): Promise<Buffer> {
  const obj = await getS3Client().send(new GetObjectCommand({ Bucket: att.bucket, Key: att.objectKey }));
  if (!obj.Body) throw new ApiError(ERROR_CODES.NOT_FOUND, "附件对象为空", 404);
  if (obj.ContentLength !== undefined && obj.ContentLength > MAX_BYTES) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件超过 20MB 上限", 413);
  const chunks: Buffer[] = [];
  const stream = obj.Body as unknown as AsyncIterable<Uint8Array>;
  if (typeof stream[Symbol.asyncIterator] === "function") {
    let total = 0;
    for await (const chunk of stream) {
      const b = Buffer.from(chunk);
      total += b.length;
      if (total > MAX_BYTES) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件超过 20MB 上限", 413);
      chunks.push(b);
    }
    return Buffer.concat(chunks, total);
  }
  const buf = Buffer.from(await (obj.Body as unknown as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
  if (buf.length > MAX_BYTES) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件超过 20MB 上限", 413);
  return buf;
}
export async function assertReadableContractAttachment(userId: string, attachmentId: string): Promise<Attachment> {
  const att = await getAttachmentForRead(attachmentId);
  if (!att || att.deletedAt) throw new ApiError(ERROR_CODES.NOT_FOUND, "附件不存在或已删除", 404);
  if (!(await canReadAttachment(att, userId))) throw new ApiError(ERROR_CODES.FORBIDDEN, "无权读取此附件", 403);
  if (!isOcrSupportedMime(att.mimeType)) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅支持 PDF、Word（doc/docx）或 JPG/PNG 图片合同附件", 422);
  return att;
}
type OcrApiPage = { index?: number; text?: string; finish_reason?: string };
type OcrApiResponse = {
  page_count?: number;
  pages?: OcrApiPage[];
  error?: { message?: string; type?: string; code?: string };
};
function classifyOcrError(messageRaw: string | undefined, status: number, retryAfter: string | null): AiCallError {
  const m = messageRaw ?? "";
  const retryAfterMs = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter) ? Math.min(60_000, Number(retryAfter) * 1000) : undefined;
  if (status === 401 || status === 403) return new AiCallError("AI OCR 服务鉴权失败，请联系管理员检查 Key", { status: 502, aiCode: "OCR_AUTH_FAILED" });
  if (status === 402) return new AiCallError("AI OCR 账户余额不足，请联系管理员", { status: 503, aiCode: "INSUFFICIENT_BALANCE" });
  if (status === 429 || /rate.?limit|too many/i.test(m)) {
    return new AiCallError("OCR 识别繁忙，请稍后重试", { status: 503, aiCode: "OCR_RATE_LIMIT", retryable: true, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
  }
  if (/password|密码|cannot be parsed|format is not supported|cannot be decoded|1000 pages|more than 1,000|too large|max 100 MiB|file is too large|open password/i.test(m)) {
    return new AiCallError("合同文件无法识别：可能已加密、格式不支持、页数超过 1000 或文件过大", { status: 422, aiCode: "OCR_DOCUMENT_INVALID" });
  }
  if (status === 408 || status >= 500 || /busy|temporarily unavailable|timed out|out of time|gateway_timeout|internal server error|internal error|retry later/i.test(m)) {
    return new AiCallError("OCR 服务暂时繁忙或识别超时，请稍后重试", { status: 503, aiCode: "OCR_TRANSIENT", retryable: true, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
  }
  if (status === 400 || status === 413 || status === 422) return new AiCallError("合同文件不符合 OCR 识别要求（格式/页数/体积超限或已加密）", { status: 422, aiCode: "OCR_DOCUMENT_INVALID" });
  return new AiCallError("OCR 识别未完成，请稍后重试", { status: 502, aiCode: "OCR_FAILED", retryable: false });
}
async function logOcrFailure(userId: string, failure: AiCallError, startedAt: number): Promise<void> {
  await logAiUsage({
    feature: AI_FEATURE.CONTRACT_OCR, userId, model: "deepseek-ocr", requestedModel: "deepseek-ocr", cacheHit: false,
    promptTokens: 0, completionTokens: 0, promptVersion: OCR_API_VERSION, costEstimate: null,
    latencyMs: Date.now() - startedAt, status: "FAILURE", errorMessage: failure.message
  });
}
export async function requestOcrText(
  userId: string,
  buffer: Buffer,
  mimeType: string,
  filenameHint?: string
): Promise<{ pages: OcrPage[]; pageCount: number }> {
  if (!isOcrSupportedMime(mimeType)) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "不支持的 OCR 文件类型", 422);
  if (buffer.length === 0 || buffer.length > MAX_BYTES) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件为空或超过 20MB 上限", 400);
  await assertAiReady(AI_FEATURE.CONTRACT_OCR);
  const startedAt = Date.now();
  const form = new FormData();
  form.append("purpose", "text_recognition");
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), filenameHint ?? `contract.${extForMime(mimeType)}`);
  let res: Response | undefined;
  let raw = "";
  try {
    const release = await ocrHttpSemaphore.acquire();
    try {
      res = await fetch(`${deepseekToolBaseUrl()}/v1/tools/ocr`, {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(OCR_TIMEOUT_MS)
      });
      raw = await res.text().catch(() => "");
    } finally {
      release();
    }
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    const failure = new AiCallError(timeout ? "OCR 识别超时，请稍后重试" : "OCR 网络请求失败", { status: 503, aiCode: timeout ? "OCR_TIMEOUT" : "OCR_NETWORK", retryable: true });
    await logOcrFailure(userId, failure, startedAt);
    throw failure;
  }
  let body: OcrApiResponse = {};
  let jsonOk = true;
  try {
    body = JSON.parse(raw) as OcrApiResponse;
  } catch {
    jsonOk = false;
  }
  if (!res) {
    const failure = new AiCallError("OCR 未获得响应", { status: 503, aiCode: "OCR_NETWORK", retryable: true });
    await logOcrFailure(userId, failure, startedAt);
    throw failure;
  }
  const fail = async (f: AiCallError): Promise<never> => {
    await logOcrFailure(userId, f, startedAt);
    throw f;
  };
  if (!jsonOk) return fail(classifyOcrError(undefined, res.ok ? 502 : res.status, res.headers.get("retry-after")));
  if (body.error) return fail(classifyOcrError(body.error.message ?? body.error.type, res.status, res.headers.get("retry-after")));
  if (!res.ok) return fail(classifyOcrError(undefined, res.status, res.headers.get("retry-after")));
  const apiPages = body.pages;
  const pageCount = Number(body.page_count);
  if (!Array.isArray(apiPages) || !Number.isInteger(pageCount) || pageCount < 1 || apiPages.length !== pageCount) {
    return fail(new AiCallError("OCR 返回页数结构不完整", { status: 502, aiCode: "OCR_BAD_SCHEMA", retryable: true }));
  }
  const sorted = [...apiPages].sort((a, b) => Number(a.index) - Number(b.index));
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    if (p.index !== i || typeof p.text !== "string") return fail(new AiCallError("OCR 页码序列异常", { status: 502, aiCode: "OCR_BAD_PAGE_INDEX", retryable: true }));
    if (p.finish_reason !== "stop") return fail(new AiCallError("部分页面 OCR 输出不完整，请重试或拆分文件", { status: 502, aiCode: "OCR_PAGE_INCOMPLETE", retryable: true }));
  }
  const pages: OcrPage[] = sorted.map((p, i) => ({ page: i + 1, text: cleanOcrPageText(p.text!) }));
  const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0);
  if (pageCount > MAX_AI_DOCUMENT_PAGES || totalChars > MAX_AI_DOCUMENT_CHARS) {
    return fail(new AiCallError(`合同篇幅超出全文研判上限（${pageCount} 页 / ${totalChars} 字符），请上传仅含合同正文的文件`, { status: 422, aiCode: "DOCUMENT_LIMIT_EXCEEDED" }));
  }
  await logAiUsage({
    feature: AI_FEATURE.CONTRACT_OCR, userId, model: "deepseek-ocr", requestedModel: "deepseek-ocr", cacheHit: false,
    promptTokens: 0, completionTokens: 0, billedPages: pageCount, promptVersion: OCR_API_VERSION,
    costEstimate: estimateOcrCostUsd(pageCount), latencyMs: Date.now() - startedAt, status: "SUCCESS"
  });
  return { pages, pageCount };
}
export type EnsureOcrResult = {
  id: string;
  attachmentId: string;
  sha256: string;
  textSha256: string;
  mimeType: string;
  pageCount: number;
  pages: OcrPage[];
  cached: boolean;
};
export async function ensureContractOcr(
  user: { id: string },
  attachmentId: string,
  opts?: { force?: boolean; expectedSha256?: string }
): Promise<EnsureOcrResult> {
  const att = await assertReadableContractAttachment(user.id, attachmentId);
  const buffer = await readAttachmentBuffer(att);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (opts?.expectedSha256 && sha256 !== opts.expectedSha256) {
    throw new AiCallError("合同附件在任务执行前发生变化，请重新发起识别", { status: 409, aiCode: "ATTACHMENT_CHANGED", retryable: false });
  }
  const purpose = "text_recognition";
  if (!opts?.force) {
    const existing = await prisma.contractOcrResult.findFirst({
      where: { attachmentId: att.id, sha256, purpose, pipelineVersion: OCR_PIPELINE_VERSION }
    });
    if (existing) {
      const pages = JSON.parse(JSON.stringify(existing.pages)) as OcrPage[];
      return { id: existing.id, attachmentId: att.id, sha256: existing.sha256, textSha256: existing.textSha256, mimeType: existing.mimeType, pageCount: existing.pageCount, pages, cached: true };
    }
  }
  const recognized = await requestOcrText(user.id, buffer, att.mimeType, `contract-${att.id}.${extForMime(att.mimeType)}`);
  const textSha256 = sha256TextPages(recognized.pages);
  const saved = await prisma.contractOcrResult.upsert({
    where: { attachmentId_sha256_purpose_pipelineVersion: { attachmentId: att.id, sha256, purpose, pipelineVersion: OCR_PIPELINE_VERSION } },
    create: {
      attachmentId: att.id, sha256, textSha256, mimeType: att.mimeType, purpose, pipelineVersion: OCR_PIPELINE_VERSION,
      pageCount: recognized.pageCount, pages: recognized.pages
    },
    update: { textSha256, mimeType: att.mimeType, pageCount: recognized.pageCount, pages: recognized.pages }
  });
  return {
    id: saved.id, attachmentId: att.id, sha256: saved.sha256, textSha256: saved.textSha256, mimeType: saved.mimeType,
    pageCount: saved.pageCount, pages: recognized.pages, cached: false
  };
}
