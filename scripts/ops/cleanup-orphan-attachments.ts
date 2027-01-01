#!/usr/bin/env tsx
/**
 * 软删超过 N 天且完全未引用的 tmp/ Attachment；默认 dry-run，--apply 才写库。
 * 与现有附件软删一致，只写 DB deletedAt + audit，不裸删 MinIO 对象；物理对象由存储生命周期/GC 处理。
 * --ids 可把操作限制到明确 id 白名单（去重后最多 1000 个），便于运维点杀与确定性测试。
 */
import { pathToFileURL } from "node:url";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";

export type OrphanAttachmentRow = {
  id: string;
  objectKey: string;
  uploadedAt: Date;
  deletedAt: Date | null;
  contractId: string | null;
  invoiceId: string | null;
  employeeProfileId: string | null;
  isDeliverable?: boolean;
};

export function collectAttachmentIdsFromJson(value: unknown, into: Set<string>): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id) into.add(id);
      continue;
    }
    if (typeof item !== "object" || item === null) continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id === "string" && id.trim()) into.add(id.trim());
  }
}

export function selectOrphanCandidates<T extends OrphanAttachmentRow>(
  rows: readonly T[],
  referencedIds: ReadonlySet<string>,
  cutoff: Date,
): T[] {
  return rows.filter((row) =>
    row.deletedAt === null
    && row.objectKey.startsWith("tmp/")
    && row.uploadedAt.getTime() < cutoff.getTime()
    && row.contractId === null
    && row.invoiceId === null
    && row.employeeProfileId === null
    && row.isDeliverable !== true
    && !referencedIds.has(row.id)
  ).sort((a, b) => a.id.localeCompare(b.id));
}

function parseOlderThanDays(raw: string | undefined): number {
  const value = Number(raw);
  if (raw === undefined || raw.trim() === "" || !Number.isInteger(value) || value < 1) {
    throw new Error("--older-than-days 必须是 >=1 的整数");
  }
  return value;
}

function parseCandidateIds(raw: string): string[] {
  const ids = [...new Set(raw.split(",").map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error("--ids 至少包含一个非空附件 id");
  if (ids.length > 1000) throw new Error("--ids 去重后最多 1000 个");
  return ids;
}

export function parseCleanupOrphanArgs(argv: string[]): {
  apply: boolean;
  olderThanDays?: number;
  candidateIds?: string[];
} {
  let apply = false;
  let dryRun = false;
  let olderThanDays: number | undefined;
  let candidateIds: string[] | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--older-than-days") {
      olderThanDays = parseOlderThanDays(argv[index + 1]);
      index += 1;
    } else if (arg.startsWith("--older-than-days=")) {
      olderThanDays = parseOlderThanDays(arg.slice("--older-than-days=".length));
    } else if (arg.startsWith("--ids=")) {
      candidateIds = parseCandidateIds(arg.slice("--ids=".length));
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  if (apply && dryRun) throw new Error("--apply 与 --dry-run 不能同时使用");
  return { apply, ...(olderThanDays !== undefined ? { olderThanDays } : {}), ...(candidateIds ? { candidateIds } : {}) };
}

function normalizeCandidateIds(candidateIds: readonly string[] | undefined): string[] | undefined {
  if (!candidateIds) return undefined;
  const ids = [...new Set(candidateIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length > 1000) throw new Error("candidateIds 去重后最多 1000 个");
  return ids;
}

async function collectReferencedAttachmentIds(): Promise<Set<string>> {
  // 不过滤父记录 deletedAt：回收站中的软删合同/发票/证书仍保护其快照与引用。
  const [contracts, invoices, avatars, certificates, ocrResults, aiTasks] = await Promise.all([
    prisma.contract.findMany({ select: { attachments: true } }),
    prisma.invoice.findMany({ select: { attachments: true } }),
    prisma.employeeProfile.findMany({ where: { avatarAttachmentId: { not: null } }, select: { avatarAttachmentId: true } }),
    prisma.employeeCertificate.findMany({ where: { attachmentId: { not: null } }, select: { attachmentId: true } }),
    prisma.contractOcrResult.findMany({ select: { attachmentId: true } }),
    prisma.aiTask.findMany({ where: { attachmentId: { not: null } }, select: { attachmentId: true } }),
  ]);
  const referenced = new Set<string>();
  for (const row of contracts) collectAttachmentIdsFromJson(row.attachments, referenced);
  for (const row of invoices) collectAttachmentIdsFromJson(row.attachments, referenced);
  for (const row of avatars) if (row.avatarAttachmentId) referenced.add(row.avatarAttachmentId);
  for (const row of certificates) if (row.attachmentId) referenced.add(row.attachmentId);
  for (const row of ocrResults) referenced.add(row.attachmentId);
  for (const row of aiTasks) if (row.attachmentId) referenced.add(row.attachmentId);
  return referenced;
}

export async function runCleanupOrphanAttachments(options: {
  apply: boolean;
  olderThanDays?: number;
  now?: Date;
  actorId?: string;
  candidateIds?: readonly string[];
}): Promise<{
  mode: "dry-run" | "apply";
  cutoff: string;
  candidateCount: number;
  deletedCount: number;
  candidates: Array<{ id: string; key: string; createdAt: string }>;
}> {
  const olderThanDays = options.olderThanDays ?? 7;
  if (!Number.isInteger(olderThanDays) || olderThanDays < 1) throw new Error("olderThanDays 必须是 >=1 的整数");
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new Error("now 必须是有效时间");
  const cutoff = new Date(now.getTime() - olderThanDays * 86_400_000);
  const candidateIds = normalizeCandidateIds(options.candidateIds);
  const rows = await prisma.attachment.findMany({
    where: {
      deletedAt: null,
      objectKey: { startsWith: "tmp/" },
      uploadedAt: { lt: cutoff },
      contractId: null,
      invoiceId: null,
      employeeProfileId: null,
      isDeliverable: false,
      ...(candidateIds && candidateIds.length > 0 ? { id: { in: candidateIds } } : {}),
    },
    select: {
      id: true,
      objectKey: true,
      uploadedAt: true,
      deletedAt: true,
      contractId: true,
      invoiceId: true,
      employeeProfileId: true,
      isDeliverable: true,
    },
  });
  const referencedIds = await collectReferencedAttachmentIds();
  const candidates = selectOrphanCandidates(rows, referencedIds, cutoff);
  // DTO createdAt 为兼容既有清理报告契约，实际值来自 Attachment.uploadedAt。
  const candidateDtos = candidates.map((row) => ({ id: row.id, key: row.objectKey, createdAt: row.uploadedAt.toISOString() }));
  const baseResult = {
    mode: options.apply ? "apply" as const : "dry-run" as const,
    cutoff: cutoff.toISOString(),
    candidateCount: candidates.length,
    candidates: candidateDtos,
  };
  if (!options.apply) return { ...baseResult, deletedCount: 0 };

  const actorId = options.actorId
    ?? (await prisma.user.findFirst({ where: { employeeNo: "system" }, select: { id: true } }))?.id
    ?? "system";
  let deletedCount = 0;
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const batch = candidates.slice(offset, offset + 100);
    const batchIds = batch.map((row) => row.id);
    await prisma.$transaction(async (tx) => {
      // 缩窄预扫描到写入之间的 TOCTOU：新建立的头像/证书/OCR/AI 引用在事务内再次排除。
      const [avatars, certificates, ocrResults, aiTasks] = await Promise.all([
        tx.employeeProfile.findMany({ where: { avatarAttachmentId: { in: batchIds } }, select: { avatarAttachmentId: true } }),
        tx.employeeCertificate.findMany({ where: { attachmentId: { in: batchIds } }, select: { attachmentId: true } }),
        tx.contractOcrResult.findMany({ where: { attachmentId: { in: batchIds } }, select: { attachmentId: true } }),
        tx.aiTask.findMany({ where: { attachmentId: { in: batchIds } }, select: { attachmentId: true } }),
      ]);
      const blocked = new Set<string>();
      for (const row of avatars) if (row.avatarAttachmentId) blocked.add(row.avatarAttachmentId);
      for (const row of certificates) if (row.attachmentId) blocked.add(row.attachmentId);
      for (const row of ocrResults) blocked.add(row.attachmentId);
      for (const row of aiTasks) if (row.attachmentId) blocked.add(row.attachmentId);

      for (const row of batch) {
        if (blocked.has(row.id)) continue;
        const updated = await tx.attachment.updateMany({
          where: {
            id: row.id,
            deletedAt: null,
            contractId: null,
            invoiceId: null,
            employeeProfileId: null,
            isDeliverable: false,
          },
          data: { deletedAt: now },
        });
        if (updated.count !== 1) continue;
        await audit(tx, {
          actorId,
          action: "ATTACHMENT_ORPHAN_CLEANUP",
          entity: "Attachment",
          entityId: row.id,
          before: { key: row.objectKey, uploadedAt: row.uploadedAt.toISOString() },
          after: { deletedAt: now.toISOString() },
        });
        deletedCount += 1;
      }
    });
  }
  return { ...baseResult, deletedCount };
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const args = parseCleanupOrphanArgs(argv);
  const result = await runCleanupOrphanAttachments(args);
  console.log(JSON.stringify(result));
  return result;
}

const isDirectRun = process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main()
    .catch((error) => {
      console.error(`[cleanup-orphan-attachments] ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
