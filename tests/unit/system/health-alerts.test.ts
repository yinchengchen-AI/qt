import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  jobRunFindFirst: vi.fn(),
  isMinioEnabled: vi.fn(),
  getS3Client: vi.fn(),
  getBucket: vi.fn(),
  s3Send: vi.fn(),
  statfs: vi.fn(),
  readFile: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    jobRun: { findFirst: mocks.jobRunFindFirst },
  },
}));

vi.mock("@/server/config/env", () => ({
  isMinioEnabled: mocks.isMinioEnabled,
}));

vi.mock("@/server/storage/minio", () => ({
  getS3Client: mocks.getS3Client,
  getBucket: mocks.getBucket,
}));

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  statfs: mocks.statfs,
  readFile: mocks.readFile,
  readdir: mocks.readdir,
  stat: mocks.stat,
}));

vi.mock("@/server/auth/session", () => ({
  requireSession: mocks.requireSession,
}));

import { computeHealthAlerts, getSystemHealth } from "@/server/services/system/health";
import { GET as healthGET } from "@/app/api/system/health/route";

const BASE = {
  nowMs: Date.UTC(2026, 11, 29, 4, 0, 0),
  dbOk: true,
  minioConfigured: true,
  minioOk: true,
  diskFreePercent: 35,
  lastBackupOk: true,
  lastBackupSuccessAtMs: Date.UTC(2026, 11, 29, 2, 0, 0), // 2 小时前
  lastCronStartedAtMs: Date.UTC(2026, 11, 29, 4, 0, 0),
};

describe("健康告警阈值规则", () => {
  it("全部健康时返回空告警数组", () => {
    expect(computeHealthAlerts(BASE)).toEqual([]);
  });

  it("PG 或 MinIO 不可达触发 critical", () => {
    expect(computeHealthAlerts({ ...BASE, dbOk: false }).some((a) => a.code === "DB_DOWN" && a.level === "critical")).toBe(true);
    expect(computeHealthAlerts({ ...BASE, minioOk: false }).some((a) => a.code === "MINIO_DOWN" && a.level === "critical")).toBe(true);
    expect(computeHealthAlerts({ ...BASE, minioConfigured: false, minioOk: null }).some((a) => a.code === "MINIO_DOWN")).toBe(false);
  });

  it("磁盘 <10% 黄警、<5% 红警", () => {
    expect(computeHealthAlerts({ ...BASE, diskFreePercent: 9.5 }).find((a) => a.code === "DISK_LOW")?.level).toBe("warn");
    expect(computeHealthAlerts({ ...BASE, diskFreePercent: 4.9 }).find((a) => a.code === "DISK_LOW")?.level).toBe("critical");
  });

  it("备份失败或超过 26 小时无成功备份触发 critical；未跑过首备不直接判死", () => {
    expect(computeHealthAlerts({ ...BASE, lastBackupOk: false }).some((a) => a.code === "BACKUP_FAILED" && a.level === "critical")).toBe(true);
    const old = Date.UTC(2026, 11, 28, 1, 0, 0); // 27 小时前
    expect(computeHealthAlerts({ ...BASE, lastBackupSuccessAtMs: old }).some((a) => a.code === "BACKUP_STALE")).toBe(true);
    expect(computeHealthAlerts({ ...BASE, lastBackupOk: null, lastBackupSuccessAtMs: null }).some((a) => a.level === "critical")).toBe(false);
  });

  it("已有 cron 记录且超过 75 分钟未跑触发心跳告警，无记录只给 warn", () => {
    const late = BASE.nowMs - 76 * 60_000;
    expect(computeHealthAlerts({ ...BASE, lastCronStartedAtMs: late }).some((a) => a.code === "CRON_STALE" && a.level === "critical")).toBe(true);
    expect(computeHealthAlerts({ ...BASE, lastCronStartedAtMs: null }).some((a) => a.code === "CRON_NEVER" && a.level === "warn")).toBe(true);
  });

  it("阈值边界值精确判定：26 小时/75 分钟整不告警，diskFreePercent 为 null 不告警", () => {
    const exact26h = { ...BASE, lastBackupSuccessAtMs: BASE.nowMs - 26 * 3600_000 };
    expect(computeHealthAlerts(exact26h).some((a) => a.code === "BACKUP_STALE")).toBe(false);
    expect(computeHealthAlerts({ ...exact26h, lastBackupSuccessAtMs: BASE.nowMs - 26 * 3600_000 - 1 }).some((a) => a.code === "BACKUP_STALE")).toBe(true);

    const exact75m = { ...BASE, lastCronStartedAtMs: BASE.nowMs - 75 * 60_000 };
    expect(computeHealthAlerts(exact75m).some((a) => a.code === "CRON_STALE")).toBe(false);
    expect(computeHealthAlerts({ ...exact75m, lastCronStartedAtMs: BASE.nowMs - 75 * 60_000 - 1 }).some((a) => a.code === "CRON_STALE" && a.level === "critical")).toBe(true);

    expect(computeHealthAlerts({ ...BASE, diskFreePercent: null, minioOk: null })).toEqual([]);
  });

  it("磁盘或备份探针失败分别产生 DISK_PROBE_FAILED 与 BACKUP_PROBE_FAILED 且不重复误报", () => {
    const diskAlerts = computeHealthAlerts({ ...BASE, diskOk: false, diskFreePercent: null });
    expect(diskAlerts).toContainEqual({
      level: "warn",
      code: "DISK_PROBE_FAILED",
      message: "磁盘空间探测失败，请检查服务器磁盘状态",
    });
    expect(diskAlerts.some((a) => a.code === "DISK_LOW")).toBe(false);

    const backupAlerts = computeHealthAlerts({ ...BASE, backupProbeOk: false, lastBackupOk: null });
    expect(backupAlerts).toContainEqual({
      level: "critical",
      code: "BACKUP_PROBE_FAILED",
      message: "备份状态探测失败（无法读取备份目录或状态文件），请检查备份目录挂载与权限",
    });
    expect(backupAlerts.some((a) => a.code === "BACKUP_FAILED")).toBe(false);
  });
});

function actor(roleCode: SessionUser["roleCode"], id = "u-admin"): SessionUser {
  return { id, employeeNo: id, name: id, email: `${id}@x.com`, roleCode, permissions: [] };
}

function setupHealthyProbes() {
  mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join(" ");
    return sql.includes("pg_database_size") ? [{ size: 4096n }] : [];
  });
  mocks.jobRunFindFirst.mockResolvedValue({ startedAt: new Date(Date.now() - 5 * 60_000) });
  mocks.isMinioEnabled.mockReturnValue(true);
  mocks.getBucket.mockReturnValue("qt-attachments");
  mocks.s3Send.mockResolvedValue({});
  mocks.getS3Client.mockReturnValue({ send: mocks.s3Send });
  mocks.statfs.mockResolvedValue({ bavail: 3500, bsize: 1024, blocks: 10000 });
  mocks.readFile.mockResolvedValue(
    JSON.stringify({
      ok: true,
      finishedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      durationMs: 1200,
      fileName: "qt_biz_latest.dump",
      sizeBytes: 2048,
      minioMirrored: true,
      exitCode: 0,
    }),
  );
  mocks.readdir.mockResolvedValue([]);
  mocks.stat.mockRejectedValue(new Error("ENOENT"));
  mocks.requireSession.mockResolvedValue(actor("ADMIN"));
}

describe("getSystemHealth 探针聚合与权限", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupHealthyProbes();
  });

  it("无 SYSTEM_OPS.READ 权限时 requirePermission 拒绝且不执行任何探针", async () => {
    await expect(getSystemHealth(actor("SALES"))).rejects.toMatchObject({ status: 403 });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.jobRunFindFirst).not.toHaveBeenCalled();
    expect(mocks.statfs).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.getS3Client).not.toHaveBeenCalled();
  });

  it("数据库探针 reject 时 database.ok=false 且不拖垮其它探针", async () => {
    mocks.queryRaw.mockRejectedValue(new Error("connection refused"));

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.database).toMatchObject({ ok: false, latencyMs: null, sizeBytes: null });
    expect(report.database.error).toContain("connection refused");
    expect(report.app.ok).toBe(true);
    expect(report.minio).toMatchObject({ configured: true, ok: true });
    expect(report.disk).toMatchObject({ ok: true, freeBytes: 3500 * 1024, totalBytes: 10000 * 1024 });
    expect(report.disk.freePercent).toBeCloseTo(35);
    expect(report.backup).toMatchObject({ ok: true, lastBackupOk: true, fileName: "qt_biz_latest.dump" });
    expect(report.cronHeartbeat.ok).toBe(true);
    expect(report.alerts.some((a) => a.code === "DB_DOWN" && a.level === "critical")).toBe(true);
    expect(report.alerts.some((a) => ["MINIO_DOWN", "DISK_LOW", "BACKUP_FAILED"].includes(a.code))).toBe(false);
  });

  it("备份 last-backup.json 有效时按状态文件字段精确映射", async () => {
    const finishedAt = "2026-12-29T02:00:00.000Z";
    mocks.readFile.mockResolvedValue(
      JSON.stringify({
        ok: true,
        finishedAt,
        durationMs: 3000,
        fileName: "qt_biz_20261229_020000.dump",
        sizeBytes: 987654,
        minioMirrored: false,
        exitCode: 0,
      }),
    );

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.backup).toEqual({
      ok: true,
      lastSuccessAt: finishedAt,
      lastBackupOk: true,
      fileName: "qt_biz_20261229_020000.dump",
      sizeBytes: 987654,
      minioMirrored: false,
    });
    expect(mocks.readdir).not.toHaveBeenCalled();
  });

  it("最近一次备份 ok=false 时 lastBackupOk=false、lastSuccessAt 用 .dump mtime 兜底并触发 BACKUP_FAILED", async () => {
    const dumpMs = Date.UTC(2026, 11, 29, 1, 30, 0);
    mocks.readFile.mockResolvedValue(
      JSON.stringify({
        ok: false,
        finishedAt: new Date().toISOString(),
        fileName: "qt_biz_failed.dump",
        sizeBytes: 0,
        minioMirrored: false,
        exitCode: 1,
      }),
    );
    mocks.readdir.mockResolvedValue(["last.dump"]);
    mocks.stat.mockResolvedValue({ mtimeMs: dumpMs, size: 777 });

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.backup).toMatchObject({
      ok: true,
      lastBackupOk: false,
      lastSuccessAt: new Date(dumpMs).toISOString(),
      fileName: "qt_biz_failed.dump",
      sizeBytes: 0,
    });
    expect(report.alerts.some((a) => a.code === "BACKUP_FAILED" && a.level === "critical")).toBe(true);
  });

  it("无 last-backup.json 时走最新 .dump mtime 兜底并忽略非 .dump 文件", async () => {
    const olderMs = Date.UTC(2026, 11, 28, 3, 0, 0);
    const newerMs = Date.UTC(2026, 11, 29, 3, 0, 0);
    mocks.readFile.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    mocks.readdir.mockResolvedValue(["old.dump", "notes.txt", "new.dump"]);
    mocks.stat.mockImplementation(async (p: string) => {
      if (p.endsWith("old.dump")) return { mtimeMs: olderMs, size: 100 };
      if (p.endsWith("new.dump")) return { mtimeMs: newerMs, size: 200 };
      throw new Error(`unexpected stat: ${p}`);
    });

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.backup).toEqual({
      ok: true,
      lastSuccessAt: new Date(newerMs).toISOString(),
      lastBackupOk: null,
      fileName: "new.dump",
      sizeBytes: 200,
      minioMirrored: null,
    });
    expect(mocks.stat).toHaveBeenCalledTimes(2);
    expect(report.alerts.some((a) => a.code === "BACKUP_FAILED")).toBe(false);
  });

  it("备份目录不可读且无状态文件时 backup.ok=false 并产生 BACKUP_PROBE_FAILED 而非 BACKUP_FAILED/STALE", async () => {
    mocks.readFile.mockRejectedValue(new Error("ENOENT"));
    mocks.readdir.mockRejectedValue(new Error("backup dir missing"));

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.backup).toMatchObject({
      ok: false,
      lastSuccessAt: null,
      lastBackupOk: null,
      fileName: null,
      sizeBytes: null,
      minioMirrored: null,
    });
    expect(report.backup.error).toContain("backup dir missing");
    expect(report.alerts.some((a) => a.code === "BACKUP_PROBE_FAILED" && a.level === "critical")).toBe(true);
    expect(report.alerts.some((a) => a.code === "BACKUP_FAILED" || a.code === "BACKUP_STALE")).toBe(false);
  });

  it("statfs 探测失败时 disk.ok=false 并产生 DISK_PROBE_FAILED 而不产生 DISK_LOW", async () => {
    mocks.statfs.mockRejectedValue(new Error("statfs permission denied"));

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.disk).toMatchObject({ ok: false, freeBytes: null, totalBytes: null, freePercent: null });
    expect(report.alerts.some((a) => a.code === "DISK_PROBE_FAILED" && a.level === "warn")).toBe(true);
    expect(report.alerts.some((a) => a.code === "DISK_LOW")).toBe(false);
  });

  it("MinIO 未配置时不发 HeadBucket 请求且不报 MINIO_DOWN；cron 无记录给 CRON_NEVER warn", async () => {
    mocks.isMinioEnabled.mockReturnValue(false);
    mocks.jobRunFindFirst.mockResolvedValue(null);

    const report = await getSystemHealth(actor("ADMIN"));

    expect(report.minio).toEqual({ configured: false, ok: null, latencyMs: null });
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(report.cronHeartbeat).toEqual({ ok: true, lastStartedAt: null });
    expect(report.alerts.some((a) => a.code === "MINIO_DOWN")).toBe(false);
    expect(report.alerts.some((a) => a.code === "CRON_NEVER" && a.level === "warn")).toBe(true);
  });

  it("路由 GET 包装 runWithRequestContext + requireSession + ok/err", async () => {
    const okRes = await healthGET(new Request("http://localhost/api/system/health"));
    const okBody = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(okBody.code).toBe(0);
    expect(okBody.data.app.ok).toBe(true);
    expect(Array.isArray(okBody.data.alerts)).toBe(true);

    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401));
    const unauthRes = await healthGET(new Request("http://localhost/api/system/health"));
    const unauthBody = await unauthRes.json();
    expect(unauthRes.status).toBe(401);
    expect(unauthBody.code).toBe(401);
  });
});
