import { readdir, readFile, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { prisma } from "@/server/db/prisma";
import { isMinioEnabled } from "@/server/config/env";
import { getBucket, getS3Client } from "@/server/storage/minio";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const PROCESS_STARTED_AT = new Date();

const BACKUP_STALE_MS = 26 * 3600_000;
const CRON_STALE_MS = 75 * 60_000;
const PROBE_TIMEOUT_MS = 3000;

export type HealthAlert = { level: "critical" | "warn"; code: string; message: string };

export type SystemHealthReport = {
  checkedAt: string;
  alerts: HealthAlert[];
  app: {
    ok: true;
    version: string;
    startedAt: string;
    uptimeSeconds: number;
    nodeVersion: string;
    memoryRssMb: number;
  };
  database: { ok: boolean; latencyMs: number | null; sizeBytes: number | null; error?: string };
  minio: { configured: boolean; ok: boolean | null; latencyMs: number | null; error?: string };
  disk: { ok: boolean; freeBytes: number | null; totalBytes: number | null; freePercent: number | null; error?: string };
  backup: {
    ok: boolean;
    lastSuccessAt: string | null;
    lastBackupOk: boolean | null;
    fileName: string | null;
    sizeBytes: number | null;
    minioMirrored: boolean | null;
    error?: string;
  };
  cronHeartbeat: { ok: boolean; lastStartedAt: string | null; error?: string };
};

export type HealthAlertInput = {
  nowMs: number;
  dbOk: boolean;
  minioConfigured: boolean;
  minioOk: boolean | null;
  diskFreePercent: number | null;
  diskOk?: boolean;
  lastBackupOk: boolean | null;
  backupProbeOk?: boolean;
  lastBackupSuccessAtMs: number | null;
  lastCronStartedAtMs: number | null;
};

/** 健康告警阈值纯函数：时间基准一律取入参 nowMs，保证可重现。 */
export function computeHealthAlerts(input: HealthAlertInput): HealthAlert[] {
  const alerts: HealthAlert[] = [];

  if (!input.dbOk) {
    alerts.push({ level: "critical", code: "DB_DOWN", message: "数据库连接异常，请立即检查 PostgreSQL 状态" });
  }
  if (input.minioConfigured && input.minioOk === false) {
    alerts.push({ level: "critical", code: "MINIO_DOWN", message: "MinIO 对象存储连接异常，请检查存储服务状态" });
  }
  if (input.diskOk === false) {
    alerts.push({ level: "warn", code: "DISK_PROBE_FAILED", message: "磁盘空间探测失败，请检查服务器磁盘状态" });
  }
  if (input.diskFreePercent !== null) {
    if (input.diskFreePercent < 5) {
      alerts.push({
        level: "critical",
        code: "DISK_LOW",
        message: `磁盘剩余空间不足 ${input.diskFreePercent.toFixed(1)}%（<5%），请立即清理磁盘`,
      });
    } else if (input.diskFreePercent < 10) {
      alerts.push({
        level: "warn",
        code: "DISK_LOW",
        message: `磁盘剩余空间偏低 ${input.diskFreePercent.toFixed(1)}%（<10%），请关注清理`,
      });
    }
  }

  if (input.backupProbeOk === false) {
    alerts.push({ level: "critical", code: "BACKUP_PROBE_FAILED", message: "备份状态探测失败（无法读取备份目录或状态文件），请检查备份目录挂载与权限" });
  }
  if (input.lastBackupOk === false) {
    alerts.push({ level: "critical", code: "BACKUP_FAILED", message: "最近一次数据库备份失败，请检查备份脚本与日志" });
  }
  if (input.lastBackupSuccessAtMs !== null && input.nowMs - input.lastBackupSuccessAtMs > BACKUP_STALE_MS) {
    alerts.push({ level: "critical", code: "BACKUP_STALE", message: "超过 26 小时无成功备份，请检查备份定时任务" });
  }

  if (input.lastCronStartedAtMs === null) {
    alerts.push({ level: "warn", code: "CRON_NEVER", message: "暂无定时任务执行记录，请确认 cron 是否已配置" });
  } else if (input.nowMs - input.lastCronStartedAtMs > CRON_STALE_MS) {
    alerts.push({ level: "critical", code: "CRON_STALE", message: "定时任务超过 75 分钟未触发，请检查 cron 调度状态" });
  }

  return alerts;
}

function withTimeout<T>(p: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("探针超时")), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message || String(e) : String(e);
}

function toIsoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function probeApp(): SystemHealthReport["app"] {
  return {
    ok: true,
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? "unknown",
    startedAt: PROCESS_STARTED_AT.toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
  };
}

async function probeDatabase(): Promise<SystemHealthReport["database"]> {
  try {
    const t0 = Date.now();
    await withTimeout(prisma.$queryRaw`SELECT 1`);
    const rows = await withTimeout(
      prisma.$queryRaw<Array<{ size: bigint }>>`SELECT pg_database_size(current_database()) AS size`,
    );
    return { ok: true, latencyMs: Date.now() - t0, sizeBytes: Number(rows[0]?.size ?? 0) };
  } catch (e) {
    return { ok: false, latencyMs: null, sizeBytes: null, error: errorMessage(e) };
  }
}

async function probeMinio(): Promise<SystemHealthReport["minio"]> {
  if (!isMinioEnabled()) {
    return { configured: false, ok: null, latencyMs: null };
  }
  try {
    const t0 = Date.now();
    await withTimeout(getS3Client().send(new HeadBucketCommand({ Bucket: getBucket() })));
    return { configured: true, ok: true, latencyMs: Date.now() - t0 };
  } catch (e) {
    return { configured: true, ok: false, latencyMs: null, error: errorMessage(e) };
  }
}

async function probeDisk(): Promise<SystemHealthReport["disk"]> {
  try {
    const st = await withTimeout(statfs(process.cwd()));
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    const freePercent = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 100;
    return { ok: true, freeBytes, totalBytes, freePercent };
  } catch (e) {
    return { ok: false, freeBytes: null, totalBytes: null, freePercent: null, error: errorMessage(e) };
  }
}

type LatestDump = {
  fileName: string;
  sizeBytes: number;
  mtimeMs: number;
};

async function findLatestDump(dir: string): Promise<LatestDump | null> {
  const entries = await readdir(dir);
  const dumpNames = entries.filter((name) => name.endsWith(".dump"));
  const items = await Promise.all(
    dumpNames.map(async (fileName): Promise<LatestDump | null> => {
      try {
        const st = await stat(path.join(dir, fileName));
        return { fileName, sizeBytes: st.size, mtimeMs: st.mtimeMs };
      } catch {
        // 并发清理导致单个旧 dump 消失时跳过该文件
        return null;
      }
    }),
  );
  let latest: LatestDump | null = null;
  for (const item of items) {
    if (item && (!latest || item.mtimeMs > latest.mtimeMs)) {
      latest = item;
    }
  }
  return latest;
}

function parseStatusJson(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

async function runBackupProbe(): Promise<SystemHealthReport["backup"]> {
  const dir = process.env.BACKUP_DIR || "/opt/qt/backups";
  let raw: string | null = null;
  try {
    raw = await readFile(path.join(dir, "last-backup.json"), "utf8");
  } catch {
    raw = null;
  }
  const status = parseStatusJson(raw);

  if (status) {
    const finishedIso = status.ok === true ? toIsoOrNull(status.finishedAt) : null;
    const fallbackDump = finishedIso ? null : await findLatestDump(dir).catch(() => null);
    return {
      ok: true,
      lastSuccessAt: finishedIso ?? (fallbackDump ? new Date(fallbackDump.mtimeMs).toISOString() : null),
      lastBackupOk: typeof status.ok === "boolean" ? status.ok : null,
      fileName: typeof status.fileName === "string" ? status.fileName : null,
      sizeBytes: typeof status.sizeBytes === "number" ? status.sizeBytes : null,
      minioMirrored: typeof status.minioMirrored === "boolean" ? status.minioMirrored : null,
    };
  }

  const latest = await findLatestDump(dir);
  return {
    ok: true,
    lastSuccessAt: latest ? new Date(latest.mtimeMs).toISOString() : null,
    lastBackupOk: null,
    fileName: latest?.fileName ?? null,
    sizeBytes: latest?.sizeBytes ?? null,
    minioMirrored: null,
  };
}

async function probeBackup(): Promise<SystemHealthReport["backup"]> {
  try {
    return await withTimeout(runBackupProbe());
  } catch (e) {
    return {
      ok: false,
      lastSuccessAt: null,
      lastBackupOk: null,
      fileName: null,
      sizeBytes: null,
      minioMirrored: null,
      error: errorMessage(e),
    };
  }
}

async function probeCronHeartbeat(): Promise<SystemHealthReport["cronHeartbeat"]> {
  try {
    const row = await withTimeout(
      prisma.jobRun.findFirst({
        where: { triggerType: "CRON" },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true },
      }),
    );
    return { ok: true, lastStartedAt: row?.startedAt ? row.startedAt.toISOString() : null };
  } catch (e) {
    return { ok: false, lastStartedAt: null, error: errorMessage(e) };
  }
}

export async function getSystemHealth(user: SessionUser): Promise<SystemHealthReport> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_OPS, ACTION.READ);

  const [app, database, minio, disk, backup, cronHeartbeat] = await Promise.all([
    Promise.resolve(probeApp()),
    probeDatabase(),
    probeMinio(),
    probeDisk(),
    probeBackup(),
    probeCronHeartbeat(),
  ]);

  const nowMs = Date.now();
  const alerts = computeHealthAlerts({
    nowMs,
    dbOk: database.ok,
    minioConfigured: minio.configured,
    minioOk: minio.ok,
    diskFreePercent: disk.freePercent,
    diskOk: disk.ok,
    lastBackupOk: backup.lastBackupOk,
    backupProbeOk: backup.ok,
    lastBackupSuccessAtMs: backup.lastSuccessAt ? new Date(backup.lastSuccessAt).getTime() : null,
    lastCronStartedAtMs: cronHeartbeat.lastStartedAt ? new Date(cronHeartbeat.lastStartedAt).getTime() : null,
  });

  return {
    checkedAt: new Date(nowMs).toISOString(),
    alerts,
    app,
    database,
    minio,
    disk,
    backup,
    cronHeartbeat,
  };
}
