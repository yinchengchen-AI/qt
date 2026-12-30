import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import {
  addBusinessMonthsIso,
  businessDateParts,
  businessIsoDate,
} from '@/lib/shared/business-date';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { SYSTEM_USER_ID } from '@/lib/shared/system';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import { audit } from '@/server/audit';
import { requirePermission } from '@/server/auth/permissions';
import { prisma } from '@/server/db/prisma';
import { ApiError } from '@/server/http/api';
import type { JobHandlerResult } from '@/server/jobs/registry';
import { ensureConfigFresh, getConfig } from '@/server/services/system/config';
import { getBucket, getS3Client } from '@/server/storage/minio';

const ARCHIVE_BATCH_LIMIT = 100_000;
const DELETE_CHUNK_SIZE = 5000;

export type RetentionOverview = {
  totalLogs: number;
  earliestAt: string | null;
  retentionYears: number;
  cutoff: string;
  purgeableCount: number;
  archiveBatchCount: number;
  archivedRecordsTotal: number;
};

export type ArchiveBatchItem = {
  id: string;
  fromAt: string;
  toAt: string;
  recordCount: number;
  fileSize: number;
  bucket: string;
  objectKey: string;
  sha256: string | null;
  triggeredById: string | null;
  triggeredByName: string | null;
  jobRunId: string | null;
  createdAt: string;
};

export function computeRetentionCutoff(now: Date, retentionYears: number): Date {
  if (!Number.isInteger(retentionYears) || retentionYears < 0) {
    throw new Error('非法保留年限');
  }
  const offsetMonths = -retentionYears * 12;
  let iso = addBusinessMonthsIso(businessIsoDate(now), offsetMonths);
  if (!iso) {
    // addBusinessMonthsIso 当前仅接受正月份偏移；负偏移在此按东八区日历日回推并做月末收敛。
    const p = businessDateParts(now);
    const targetYear = p.year - retentionYears;
    const lastDay = new Date(Date.UTC(targetYear, p.month, 0)).getUTCDate();
    const day = Math.min(p.day, lastDay);
    iso = `${targetYear}-${String(p.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  if (!iso) throw new Error('非法保留年限');
  return new Date(`${iso}T00:00:00+08:00`);
}

export async function runAuditLogArchive({
  now = new Date(),
  actorId,
  jobRunId,
}: {
  now?: Date;
  actorId?: string;
  jobRunId?: string;
} = {}): Promise<JobHandlerResult> {
  await ensureConfigFresh();
  const years = getConfig<number>('operationLog.retentionYears');
  const cutoff = computeRetentionCutoff(now, years);
  const rows = await prisma.operationLog.findMany({
    where: { at: { lt: cutoff } },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
    take: ARCHIVE_BATCH_LIMIT,
  });

  if (rows.length === 0) {
    return { scanned: 0, updated: 0, summary: { recordCount: 0, remainingCount: 0 } };
  }

  const jsonl =
    rows
      .map((r) => JSON.stringify({ ...r, at: r.at instanceof Date ? r.at.toISOString() : r.at }))
      .join('\n') + '\n';
  const buf = gzipSync(Buffer.from(jsonl, 'utf8'));
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const p = businessDateParts(now);
  const yyyy = String(p.year).padStart(4, '0');
  const mm = String(p.month).padStart(2, '0');
  const dateIso = businessIsoDate(now);
  const objectKey = `audit-archive/${yyyy}/${mm}/operation-log-${dateIso}-${now.getTime()}-${sha256.slice(0, 8)}.jsonl.gz`;
  const bucket = getBucket();

  await getS3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: buf,
      ContentType: 'application/gzip',
    }),
  );
  const head = await getS3Client().send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
  if (head.ContentLength === undefined || Number(head.ContentLength) !== buf.length) {
    throw new Error(
      `归档文件校验失败：MinIO 对象大小不一致（期望 ${buf.length}，实际 ${String(head.ContentLength)}）`,
    );
  }

  const batch = await prisma.archiveBatch.create({
    data: {
      fromAt: rows[0]!.at,
      toAt: rows[rows.length - 1]!.at,
      recordCount: rows.length,
      fileSize: buf.length,
      bucket,
      objectKey,
      sha256,
      triggeredById: actorId ?? null,
      jobRunId: jobRunId ?? null,
    },
  });

  const ids = rows.map((r) => r.id);
  let deleted = 0;
  for (let i = 0; i < ids.length; i += DELETE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + DELETE_CHUNK_SIZE);
    const res = await prisma.operationLog.deleteMany({ where: { id: { in: chunk } } });
    deleted += res.count;
  }

  const remainingCount = await prisma.operationLog.count({ where: { at: { lt: cutoff } } });

  try {
    await audit(prisma, {
      actorId: actorId ?? SYSTEM_USER_ID,
      action: 'AUDIT_LOG_ARCHIVE',
      entity: 'OperationLog',
      entityId: batch.id,
      before: { recordCount: rows.length },
      after: { objectKey, fileSize: buf.length, sha256, deletedCount: deleted },
    });
  } catch (e) {
    console.error('[audit-archive] 审计日志写入失败（数据已完成归档删除）:', e);
  }

  return {
    scanned: rows.length,
    updated: deleted,
    summary: { archiveBatchId: batch.id, recordCount: deleted, fileSize: buf.length, remainingCount },
  };
}

export async function getRetentionOverview(user: SessionUser): Promise<RetentionOverview> {
  requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ);
  await ensureConfigFresh();
  const retentionYears = getConfig<number>('operationLog.retentionYears');
  const cutoff = computeRetentionCutoff(new Date(), retentionYears);

  const [totalLogs, purgeableCount, earliest, archiveBatchCount, agg] = await Promise.all([
    prisma.operationLog.count(),
    prisma.operationLog.count({ where: { at: { lt: cutoff } } }),
    prisma.operationLog.findFirst({ orderBy: { at: 'asc' }, select: { at: true } }),
    prisma.archiveBatch.count(),
    prisma.archiveBatch.aggregate({ _sum: { recordCount: true } }),
  ]);

  return {
    totalLogs,
    earliestAt: earliest?.at.toISOString() ?? null,
    retentionYears,
    cutoff: cutoff.toISOString(),
    purgeableCount,
    archiveBatchCount,
    archivedRecordsTotal: agg._sum.recordCount ?? 0,
  };
}

export async function listArchiveBatches(
  user: SessionUser,
  params: { page: number; pageSize: number },
): Promise<{ list: ArchiveBatchItem[]; total: number; page: number; pageSize: number }> {
  requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ);
  const safePage = Math.max(1, params.page);
  const safeSize = Math.min(100, Math.max(1, params.pageSize));

  const [rows, total] = await Promise.all([
    prisma.archiveBatch.findMany({
      orderBy: { createdAt: 'desc' },
      skip: (safePage - 1) * safeSize,
      take: safeSize,
    }),
    prisma.archiveBatch.count(),
  ]);

  const userIds = Array.from(
    new Set(rows.map((r) => r.triggeredById).filter((id): id is string => id !== null)),
  );
  const users =
    userIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, employeeNo: true },
        })
      : [];
  const userNameMap = new Map(users.map((u) => [u.id, u.name]));

  const list: ArchiveBatchItem[] = rows.map((r) => ({
    id: r.id,
    fromAt: r.fromAt.toISOString(),
    toAt: r.toAt.toISOString(),
    recordCount: r.recordCount,
    fileSize: r.fileSize,
    bucket: r.bucket,
    objectKey: r.objectKey,
    sha256: r.sha256,
    triggeredById: r.triggeredById,
    triggeredByName: r.triggeredById ? (userNameMap.get(r.triggeredById) ?? null) : null,
    jobRunId: r.jobRunId,
    createdAt: r.createdAt.toISOString(),
  }));

  return { list, total, page: safePage, pageSize: safeSize };
}

export async function openArchiveDownload(
  user: SessionUser,
  id: string,
): Promise<{ body: ReadableStream; fileName: string; size: number }> {
  requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.EXPORT);
  const batch = await prisma.archiveBatch.findUnique({ where: { id } });
  if (!batch) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, '归档批次不存在', 404);
  }

  const res = await getS3Client().send(
    new GetObjectCommand({ Bucket: batch.bucket || getBucket(), Key: batch.objectKey }),
  );
  if (!res.Body) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, '归档文件不存在', 404);
  }
  const body =
    res.Body instanceof Readable
      ? (Readable.toWeb(res.Body) as unknown as ReadableStream)
      : (res.Body as unknown as ReadableStream);

  await audit(prisma, {
    actorId: user.id,
    action: 'ARCHIVE_DOWNLOAD',
    entity: 'ArchiveBatch',
    entityId: id,
    after: {
      objectKey: batch.objectKey,
      recordCount: batch.recordCount,
      fileSize: batch.fileSize,
    },
  });

  return {
    body,
    fileName: batch.objectKey.split('/').pop() || `operation-log-archive-${batch.id}.jsonl.gz`,
    size: batch.fileSize,
  };
}
