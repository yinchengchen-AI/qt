# 系统菜单重构 Batch 6（系统概览、AI 用量与任务、收束发版） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成系统概览（健康探针、备份状态、cron 心跳告警、定时任务手动执行与运行记录页面）与 AI 用量重构（日聚合幂等清理、跨年成本趋势与分摊、预算告警与可切硬拦截、模型单价/开关/限额在线策略、AiTask 队列监控重试唤醒），完成 E2E 与回归测试、`v0.30.0` 发版与生产部署闭环。

**Architecture:** 日聚合表 `AiUsageDailyStat` 只存已结束东八区整天数据，清理时按 30 天一批事务内"删旧聚合 → 重新聚合当天 → 插聚合 → 删当天明细"幂等执行；看板把日聚合行和未覆盖日明细统一转成 `UsageFact` 纯数据后用纯函数汇总/趋势/分摊，保证零重复零遗漏。预算拦截放在 `callAiChat` 缓存未命中进入 `executeChat` 之前（`recordUsageLog: true` 且不在 `executeChat` 记账 try/catch 内），保证一次拦截只落一条日志、缓存命中免费放行。

**Tech Stack:** Next.js 16、React 19、TypeScript、Prisma 7、`@aws-sdk/client-s3`、Ant Design 6、`@ant-design/charts` 2.6.7（`Column`）、Vitest、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**前置条件:** Batch 1～5 全部完成（参数引擎与共享表单组件 `ConfigScopePanel`、任务注册表与 `executeJob`、侧栏 5 菜单与 `/admin/system` 壳页、审计与回收重做均已完成）。

## Global Constraints

- TypeScript；2 空格缩进、单引号；`noUncheckedIndexedAccess`；图表组件动态 `import` 关闭 SSR（沿用项目 `next/dynamic(..., { ssr: false })` 惯例避免 SSR `window` 报错）。
- 权限：系统概览与任务 API 用 `SYSTEM_OPS`（读 `READ`、手动跑任务 `UPDATE`）；AI 接口用 `AI_USAGE`（读 `READ`、重试/唤醒/写策略 `UPDATE`、导出 `EXPORT`）；禁止新增 `roleCode === "ADMIN"` 硬编码。
- 预算告警：**不新增 `MessageType` PG enum、不发 `Message` 表**；通过页面常驻横幅 + `OperationLog`（`action = "AI_BUDGET_WARNING"`，写入用 `audit()` 时 `after.threshold` 对应查询 path `["after", "threshold"]`）实现，每阈值当月最多一条。
- 密钥（`DEEPSEEK_API_KEY`、`CRON_SECRET`）只留 `.env`；备份 `trap` 写状态文件失败绝不改变备份脚本原退出码。
- 部署与不可逆操作：严格按仓库 `AGENTS.md` 闭环执行。仅在 Task 10 全量测试（`npm run typecheck` + `npm run lint` + `npm test`）、受影响 E2E 与 `SKIP_ENV_VALIDATION=1 npm run build` 全部通过后，更新文档与 CHANGELOG → `npm version minor` → push → `./scripts/prod/remote-deploy.sh` 部署并线上验证。绝不 `git push --force`。

---

### Task 1: 备份脚本状态文件与健康探针接口

**Files:**
- Modify: `scripts/prod/backup.sh`
- Create: `server/services/system/health.ts`
- Create: `app/api/system/health/route.ts`
- Test: `tests/unit/system/health-alerts.test.ts`

**Interfaces:**
- Consumes: `prisma`、MinIO `getS3Client()` / `getBucket()` / `isMinioEnabled()`（`@/server/config/env`）、Node `fs/promises` 的 `statfs` / `readFile` / `readdir` / `stat`。
- Produces:
  - `type HealthAlert = { level: "critical" | "warn"; code: string; message: string }`
  - 纯函数 `computeHealthAlerts(input: { nowMs: number; dbOk: boolean; minioConfigured: boolean; minioOk: boolean | null; diskFreePercent: number | null; lastBackupOk: boolean | null; lastBackupSuccessAtMs: number | null; lastCronStartedAtMs: number | null }): HealthAlert[]`（阈值全部集中在此，易单测）
  - `getSystemHealth(user: SessionUser): Promise<SystemHealthReport>`（`getSystemHealth` 内 `requirePermission(user.roleCode, RESOURCE.SYSTEM_OPS, ACTION.READ)`）
  - `scripts/prod/backup.sh` 每次退出写 `${BACKUP_DIR}/last-backup.json`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/system/health-alerts.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { computeHealthAlerts } from "@/server/services/system/health";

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
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/health-alerts.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现健康 service、路由与备份脚本状态写入**

1. 创建 `server/services/system/health.ts`（要点代码）：
   - `computeHealthAlerts(input)` 按测试断言精确实现（`MINIO_DOWN` 条件为 `minioConfigured && minioOk === false`；磁盘 `<5` critical / `<10` warn 用同 code `"DISK_LOW"`；备份失败 code `BACKUP_FAILED`、超期 `Date.now() - lastBackupSuccessAtMs > 26*3600_000` code `BACKUP_STALE`；cron 无记录 warn code `CRON_NEVER`、超 75 分钟 critical code `CRON_STALE`；DB 不通 code `DB_DOWN`）。
   - 模块顶部 `const PROCESS_STARTED_AT = new Date();`。
   - `getSystemHealth(user)` 先校验 `SYSTEM_OPS.READ`，然后各探针用 `Promise.all` 并发跑，每个探针包 `try/catch` 与 `Promise.race` 3 秒超时（超时 reject `new Error("探针超时")`）：
     - `app`：`{ ok: true, version: process.env.NEXT_PUBLIC_APP_VERSION ?? "unknown", startedAt: PROCESS_STARTED_AT.toISOString(), uptimeSeconds: Math.round(process.uptime()), nodeVersion: process.version, memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024) }`。
     - `database`：`const t0 = Date.now(); await prisma.$queryRaw\`SELECT 1\`; const rows = await prisma.$queryRaw<Array<{ size: bigint }>>\`SELECT pg_database_size(current_database()) AS size\`;` 转 `{ ok: true, latencyMs: Date.now() - t0, sizeBytes: Number(rows[0]?.size ?? 0) }`。
     - `minio`：`isMinioEnabled()` false → `{ configured: false, ok: null }`；否则 `getS3Client().send(new HeadBucketCommand({ Bucket: getBucket() }))`（`HeadBucketCommand` 从 `@aws-sdk/client-s3` 导入）返回 `{ configured: true, ok: true, latencyMs }`。
     - `disk`：`statfs(process.cwd())`（来自 `node:fs/promises`）计算 `freeBytes = Number(st.bavail) * Number(st.bsize)`、`totalBytes = Number(st.blocks) * Number(st.bsize)`，`freePercent = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 100`。
     - `backup`：读 `path.join(process.env.BACKUP_DIR || "/opt/qt/backups", "last-backup.json")` JSON（用 `node:fs/promises` 的 `readFile`，catch 返回 null）→ 解析 `{ ok, finishedAt, sizeBytes, fileName, minioMirrored }`；若无文件则 `readdir` 目录找 `.dump` 文件按 mtime 最新值兜底 `{ lastSuccessAt: mtime, fileName }`（加 `try/catch` 兜底目录不存在）。
     - `cron`：`prisma.jobRun.findFirst({ where: { triggerType: "CRON" }, orderBy: { startedAt: "desc" }, select: { startedAt: true } })`。
   - 汇总调用 `computeHealthAlerts` 返回 `{ checkedAt: new Date().toISOString(), alerts, app, database, minio, disk, backup, cronHeartbeat }`（各失败探针附带 `ok: false, error` 字段）。

2. 创建 `app/api/system/health/route.ts`：`GET` 包 `runWithRequestContext` + `requireSession()` + `getSystemHealth(user)` + `ok`/`err`（参照 Batch 1 `app/api/system/jobs` 路由写法）。

3. 修改 `scripts/prod/backup.sh`：
   - 在第 30 行 `set -euo pipefail` 之后插入状态初始化与 `trap`（注意放在 `BACKUP_DIR` 赋值之后即 `BACKUP_DIR=${BACKUP_DIR:-./backups}` 行后，用 shell 参数展开默认值避免依赖脚本变量初始化顺序）：

```bash
BACKUP_DIR=${BACKUP_DIR:-./backups}
_BACKUP_START_MS=$(date +%s)
_write_backup_status() {
  local rc="$1"
  mkdir -p "$BACKUP_DIR" 2>/dev/null || true
  local now_iso size_bytes minio_ok ok_flag
  now_iso=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
  size_bytes=$(stat -c%s "${FILE:-/nonexistent}" 2>/dev/null || stat -f%z "${FILE:-/nonexistent}" 2>/dev/null || echo 0)
  if [ "${BACKUP_MIRROR_MINIO:-0}" = "1" ]; then minio_ok="true"; else minio_ok="false"; fi
  if [ "$rc" = "0" ]; then ok_flag="true"; else ok_flag="false"; fi
  local duration_ms=$(( ($(date +%s) - _BACKUP_START_MS) * 1000 ))
  printf '{"ok":%s,"finishedAt":"%s","durationMs":%s,"fileName":"%s","sizeBytes":%s,"minioMirrored":%s,"exitCode":%s}\n' \
    "$ok_flag" "$now_iso" "$duration_ms" "$(basename "${FILE:-backup.dump}")" "${size_bytes:-0}" "$minio_ok" "$rc" \
    > "$BACKUP_DIR/last-backup.json.tmp" 2>/dev/null || true
  mv -f "$BACKUP_DIR/last-backup.json.tmp" "$BACKUP_DIR/last-backup.json" 2>/dev/null || true
}
trap '_rc=$?; trap - EXIT; _write_backup_status "$_rc" || true; exit "$_rc"' EXIT
```

   （Linux 服务器 `stat -c%s` 主用，macOS 开发机 fallback `stat -f%z`；`BACKUP_MIRROR_MINIO` 若在 `auto` 模式被脚本中段改成 1/0，`trap` 在退出时读到的是改后的值。）

- [ ] **Step 4: 运行单测与 shell 语法检查**

Run: `npx vitest run tests/unit/system/health-alerts.test.ts && bash -n scripts/prod/backup.sh`
Expected: 单测 PASS，`bash -n` 退出码 0 无输出。

- [ ] **Step 5: Commit**

```bash
git add scripts/prod/backup.sh server/services/system/health.ts app/api/system/health/route.ts tests/unit/system/health-alerts.test.ts
git commit -m "feat(system): 新增健康探针接口与备份脚本状态文件落盘"
```

---

### Task 2: AI 用量日聚合幂等清理（改造 `ai-maintenance`）

**Files:**
- Modify: `server/jobs/ai-maintenance.ts`
- Test: `tests/unit/jobs/ai-maintenance-aggregation.test.ts`

**Interfaces:**
- Consumes: `getConfig` / `ensureConfigFresh`（Batch 1）；`businessDayStart` / `businessIsoDate` / `businessDateParts`（`@/lib/shared/business-date`）。
- Produces:
  - 纯函数 `getEligibleBusinessDates(now: Date, retentionDays: number, earliestCreatedAt: Date | null): string[]`（返回所有满足"次日东八区 00:00 时间戳 `< now - retentionDays 天`"的 `YYYY-MM-DD` 日期数组，按时间升序）。
  - `runAiMaintenance(now = new Date()): Promise<JobResult>` 返回字段保持 `{ job: "ai-maintenance", created, scanned, updated, durationMs }` 兼容（`updated` 填 `deletedUsageRows`，额外汇总写入调用方 `summary` 的函数另导出 `runAiMaintenanceDetailed(now)` 返回 `{ result: JobResult, detail: Record<string, unknown> }` 供 Batch 1 注册表闭包使用——若 Batch 1 注册表 `ai-maintenance` 的 `run` 闭包直接包了旧 `runAiMaintenance`，本任务同步更新 `registry.ts` 中该条闭包读取 `runAiMaintenanceDetailed` 把 `detail` 放进 `summary`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/jobs/ai-maintenance-aggregation.test.ts`（mock prisma 记录 `$transaction` 内调用顺序，断言顺序为 `aiUsageDailyStat.deleteMany` → `$queryRaw` → `aiUsageDailyStat.createMany` → `aiUsageLog.deleteMany`）：

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: string[] = [];
const mocks = vi.hoisted(() => ({
  cacheDeleteMany: vi.fn(async () => ({ count: 3 })),
  minAgg: vi.fn(async () => [{ min: new Date("2026-06-01T00:00:00+08:00") }]),
  logAgg: vi.fn(async () => ([{
    feature: "CONTRACT_PREFILL", model: "deepseek-flash", userId: "u1",
    callCount: 4n, successCount: 4n, cacheHitCount: 1n,
    promptTokens: 100n, completionTokens: 20n, promptCacheHitTokens: 50n, reasoningTokens: 5n,
    billedPages: 0n, nonCacheCount: 3n, nonCacheSuccessCount: 3n,
    costEstimate: "0.001200", latencySumMs: 4000n, helpfulCount: 1n, inaccurateCount: 0n,
  }])) as unknown as (...args: unknown[]) => Promise<unknown>),
}));

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((key: string) => (key === "ai.usageDetailRetentionDays" ? 180 : undefined)),
}));

vi.mock("@/server/db/prisma", () => {
  const tx = {
    aiUsageDailyStat: {
      deleteMany: vi.fn(async () => { calls.push("stat.deleteMany"); return { count: 0 }; }),
      createMany: vi.fn(async (args: { data: unknown[] }) => { calls.push("stat.createMany"); return { count: args.data.length }; }),
    },
    aiUsageLog: {
      aggregate: mocks.minAgg,
      deleteMany: vi.fn(async () => { calls.push("log.deleteMany"); return { count: 4 }; }),
    },
    $queryRaw: (...args: unknown[]) => { calls.push("$queryRaw"); return mocks.logAgg(...args); },
  };
  return {
    prisma: {
      aiResponseCache: { deleteMany: mocks.cacheDeleteMany },
      aiUsageLog: { aggregate: mocks.minAgg },
      $transaction: vi.fn(async (cb: (txArg: unknown) => Promise<unknown>) => cb(tx)),
    },
  };
});

import { getEligibleBusinessDates, runAiMaintenanceDetailed } from "@/server/jobs/ai-maintenance";

describe("AI 日聚合幂等清理", () => {
  beforeEach(() => { calls.length = 0; vi.clearAllMocks(); });

  it("getEligibleBusinessDates 只选完整结束且整日早于 cutoff 的东八区日期", () => {
    // now = 2026-12-29 12:00 +08:00，保留 1 天 => cutoff = 2026-12-28 12:00 +08:00
    const now = new Date("2026-12-29T12:00:00+08:00");
    const dates = getEligibleBusinessDates(now, 1, new Date("2026-12-26T00:00:00+08:00"));
    // 12-26 次日0点(12-27 00:00) < 12-28 12:00 保留；12-27 次日0点(12-28 00:00) < 12-28 12:00 保留；12-28 次日0点(12-29 00:00) < cutoff 不成立排除
    expect(dates).toEqual(["2026-12-26", "2026-12-27"]);
  });

  it("同一天按 删旧聚合 → 查聚合 → 写新聚合 → 删该日明细 顺序执行，BigInt/Decimal 正确转数值", async () => {
    const now = new Date("2026-12-29T12:00:00+08:00");
    const out = await runAiMaintenanceDetailed(now);
    expect(calls.slice(0, 4)).toEqual(["stat.deleteMany", "$queryRaw", "stat.createMany", "log.deleteMany"]);
    expect(out.detail.deletedUsageRows).toBe(4);
  });
});
```

注：实现 `$queryRaw` 聚合 SQL 时 `COUNT(*)::bigint` 在 JS 侧 `Number(...)` 转换，`SUM(...)` 用 `COALESCE(SUM(...), 0)` 并对每个数值字段显式 `Number(row.field ?? 0)`（`Prisma.Decimal` 传 `Number()` 也可，写 SQL 用 `COALESCE(SUM("costEstimate"), 0)::float8 AS "costEstimate"` 直接转 number 最稳，避免 BigInt/Decimal 序列化坑）。若 Prisma mock 的 `$queryRaw` 接受模板参数，在 vi.mock 中定义 `tx.$queryRaw = vi.fn(async () => rows)` 普通函数即可兼容模板字符串调用。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/jobs/ai-maintenance-aggregation.test.ts`
Expected: FAIL（`getEligibleBusinessDates` / `runAiMaintenanceDetailed` 未导出）。

- [ ] **Step 3: 实现 `ai-maintenance.ts` 改造并更新注册表闭包**

重写 `server/jobs/ai-maintenance.ts`（保留 `runAiMaintenance` 默认导出签名）：

```ts
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/prisma";
import type { JobResult } from "./runner";
import { businessDateParts, businessDayStart } from "@/lib/shared/business-date";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";

const DAY_MS = 86_400_000;

/** 计算满足"该日次日 00:00(东八区) < now - retentionDays"的全部已结束业务日 */
export function getEligibleBusinessDates(now: Date, retentionDays: number, earliestCreatedAt: Date | null): string[] {
  if (!earliestCreatedAt) return [];
  const cutoffMs = now.getTime() - retentionDays * DAY_MS;
  const p = businessDateParts(earliestCreatedAt);
  let cur = businessDayStart(p.year, p.month, p.day);
  const out: string[] = [];
  while (true) {
    const nextDayStart = new Date(cur.getTime() + DAY_MS);
    if (nextDayStart.getTime() >= cutoffMs) break;
    out.push(businessIsoDate(cur));
    cur = nextDayStart;
    if (out.length > 4000) break; // 防御性上限
  }
  return out;
}

export async function runAiMaintenanceDetailed(now = new Date()) {
  await ensureConfigFresh();
  const retentionDays = getConfig<number>("ai.usageDetailRetentionDays");
  const cacheCutoff = new Date(now.getTime() - 7 * DAY_MS);
  const cache = await prisma.aiResponseCache.deleteMany({ where: { expiresAt: { lt: cacheCutoff } } });

  const minRow = await prisma.aiUsageLog.aggregate({ where: { createdAt: { lt: new Date(now.getTime() - retentionDays * DAY_MS) } }, _min: { createdAt: true } });
  const dates = getEligibleBusinessDates(now, retentionDays, minRow._min.createdAt ?? null);
  let aggregatedDays = 0, aggregatedRows = 0, deletedUsageRows = 0;

  for (let i = 0; i < dates.length; i += 30) {
    const batch = dates.slice(i, i + 30);
    await prisma.$transaction(async (tx) => {
      for (const d of batch) {
        const [y, m, day] = d.split("-").map(Number);
        const start = businessDayStart(y!, m!, day!);
        const nextStart = new Date(start.getTime() + DAY_MS);
        await tx.aiUsageDailyStat.deleteMany({ where: { date: d } });
        const rows = await tx.$queryRaw<Array<Record<string, string | number | bigint>>>`
          SELECT "feature", "model", "userId",
            COUNT(*) AS "callCount",
            COUNT(*) FILTER (WHERE "status" = 'SUCCESS') AS "successCount",
            COUNT(*) FILTER (WHERE "cacheHit" = true) AS "cacheHitCount",
            COALESCE(SUM("promptTokens"), 0) AS "promptTokens",
            COALESCE(SUM("completionTokens"), 0) AS "completionTokens",
            COALESCE(SUM("promptCacheHitTokens"), 0) AS "promptCacheHitTokens",
            COALESCE(SUM("reasoningTokens"), 0) AS "reasoningTokens",
            COALESCE(SUM("billedPages"), 0) AS "billedPages",
            COUNT(*) FILTER (WHERE "cacheHit" = false) AS "nonCacheCount",
            COUNT(*) FILTER (WHERE "cacheHit" = false AND "status" = 'SUCCESS') AS "nonCacheSuccessCount",
            COALESCE(SUM("costEstimate"), 0)::float8 AS "costEstimate",
            COALESCE(SUM("latencyMs"), 0) AS "latencySumMs",
            COUNT(*) FILTER (WHERE "feedback" = 'HELPFUL') AS "helpfulCount",
            COUNT(*) FILTER (WHERE "feedback" = 'INACCURATE') AS "inaccurateCount"
          FROM "AiUsageLog"
          WHERE "createdAt" >= ${start} AND "createdAt" < ${nextStart}
          GROUP BY "feature", "model", "userId"
        `;
        if (rows.length > 0) {
          await tx.aiUsageDailyStat.createMany({
            data: rows.map((r) => ({
              id: randomUUID(),
              date: d,
              feature: String(r.feature),
              model: String(r.model),
              userId: String(r.userId),
              callCount: Number(r.callCount), successCount: Number(r.successCount), cacheHitCount: Number(r.cacheHitCount),
              promptTokens: Number(r.promptTokens), completionTokens: Number(r.completionTokens),
              promptCacheHitTokens: Number(r.promptCacheHitTokens), reasoningTokens: Number(r.reasoningTokens),
              billedPages: Number(r.billedPages), nonCacheCount: Number(r.nonCacheCount),
              nonCacheSuccessCount: Number(r.nonCacheSuccessCount), costEstimate: new Prisma.Decimal(String(r.costEstimate ?? 0)),
              latencySumMs: Number(r.latencySumMs), helpfulCount: Number(r.helpfulCount), inaccurateCount: Number(r.inaccurateCount),
            })),
          });
          aggregatedRows += rows.length;
        }
        const del = await tx.aiUsageLog.deleteMany({ where: { createdAt: { gte: start, lt: nextStart } } });
        deletedUsageRows += del.count;
        if (rows.length > 0 || del.count > 0) aggregatedDays++;
      }
    }, { timeout: 120_000 });
  }

  const detail = { purgedCacheRows: cache.count, aggregatedDays, aggregatedRows, deletedUsageRows, retentionDays };
  return {
    result: { job: "ai-maintenance", created: 0, scanned: aggregatedRows + cache.count, updated: deletedUsageRows, durationMs: 0 },
    detail,
  };
}

export async function runAiMaintenance(now = new Date()): Promise<JobResult> {
  const r = await runAiMaintenanceDetailed(now);
  return { ...r.result, durationMs: Date.now() - now.getTime() };
}
```

（注意：`runAiMaintenance` 的 `durationMs` 用 `Date.now() - now.getTime()` 在传入固定 `now` 的单测里可能为负——执行器层会统一用自己的 `Date.now()` 计时覆盖，但独立调用 `runAiMaintenance` 时应在函数开头记 `const t0 = Date.now()`，结尾 `durationMs: Date.now() - t0`，请按此修正实现；同时 `minRow` 直接 `await prisma.aiUsageLog.findFirst({ where: { createdAt: { lt: cutoff } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } })` 更简单且避开 mock 形状不一致，单测相应 mock `findFirst` 返回 `{ createdAt: new Date(...) }`，请把上面测试中的 `minAgg` mock 对应改为 `findFirst` mock 保持一致！）

同步修改 `server/jobs/registry.ts` 中 `ai-maintenance` 那一项的 `run` 闭包：调用 `const r = await runAiMaintenanceDetailed(ctx.now)` 并返回 `{ created: r.result.created, scanned: r.result.scanned, updated: r.result.updated, summary: r.detail }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/jobs/ai-maintenance-aggregation.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add server/jobs/ai-maintenance.ts server/jobs/registry.ts tests/unit/jobs/ai-maintenance-aggregation.test.ts
git commit -m "feat(ai): 用量明细清理改为先按天幂等聚合落库再删除"
```

---

### Task 3: 模型单价与 AI 开关/限额参数配置化（`pricing.ts` 与 `orchestrator.ts`）

**Files:**
- Modify: `server/services/ai/pricing.ts`
- Modify: `server/services/ai/orchestrator.ts`
- Modify: `app/api/ai/capabilities/route.ts`（`ok` 前 `await ensureConfigFresh()`）
- Test: `tests/unit/server/ai-pricing-config.test.ts`

**Interfaces:**
- Consumes: `getConfig` / `ensureConfigFresh`（Batch 1）。
- Produces:
  - `estimateTokenCostUsd` 与 `estimateOcrCostUsd` 保持同步签名，读取配置单价（模型价格 map 按字段覆盖内置默认单价）。
  - `buildCapabilities()` 保持同步签名与返回结构，开关和 `limits` 从 `getConfig` 读取；`orchestrator.ts` 入队与 worker 入口先 `await ensureConfigFresh()` 且 `hourlyLimit` 读配置。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/ai-pricing-config.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg = vi.hoisted(() => ({ values: new Map<string, unknown>() }));

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((key: string) => cfg.values.get(key)),
}));

import { estimateTokenCostUsd, estimateOcrCostUsd } from "@/server/services/ai/pricing";

describe("AI 单价配置化", () => {
  beforeEach(() => {
    cfg.values.clear();
    cfg.values.set("ai.modelPricesUsdPer1M", {
      "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
    });
    cfg.values.set("ai.ocrPriceUsdPerPage", "0.000225");
  });

  it("修改单价配置后 Token 成本按新单价计算", () => {
    expect(estimateTokenCostUsd(1_000_000, 1_000_000, "deepseek-flash", 0)).toBeCloseTo(1.5, 4);
    cfg.values.set("ai.modelPricesUsdPer1M", {
      "deepseek-flash": { cacheHit: "0.01", cacheMiss: "2.00", completion: "5.00" },
    });
    expect(estimateTokenCostUsd(1_000_000, 1_000_000, "deepseek-flash", 0)).toBeCloseTo(7, 6);
  });

  it("OCR 单价读取配置", () => {
    cfg.values.set("ai.ocrPriceUsdPerPage", "0.001");
    expect(estimateOcrCostUsd(100)).toBeCloseTo(0.1, 6);
  });
});
~~~

并在同一文件追加 `buildCapabilities` 测试（用 `vi.mock("@/server/db/prisma")` 等阻断 DB 副作用或改用动态 import——若直接 import `orchestrator.ts` 在单测里拉起重依赖，改测独立纯函数 `buildCapabilitiesFromValues`；**推荐把 `buildCapabilities` 的核心计算抽成 `orchestrator.ts` 导出的纯函数 `buildCapabilitiesFromValues(input: { globalOn: boolean; prefillOn: boolean; reviewOn: boolean; prefillLimit: number; reviewLimit: number }): AiCapabilities`，单测纯函数零副作用**，补两个断言：`prefillOn=false` 时 `enabled.prefill === false`、`prefillLimit=8` 时 `limits.prefillPerHour === 8`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/ai-pricing-config.test.ts`
Expected: FAIL（价格未读配置）。

- [ ] **Step 3: 修改 `pricing.ts` 和 `orchestrator.ts`**

1. `server/services/ai/pricing.ts`（顶部加 `import { getConfig } from "@/server/services/system/config";`）：
   - `estimateTokenCostUsd` 的 `price` 改为：

~~~ts
  const overrides = getConfig<Record<string, { cacheHit: string; cacheMiss: string; completion: string }> | undefined>("ai.modelPricesUsdPer1M") ?? {};
  const base = PEAK_PRICE_USD_PER_1M[model] ?? DEFAULT_MODEL_PRICE;
  const overrideForModel = overrides[model];
  const price = {
    cacheHit: overrideForModel?.cacheHit ?? base.cacheHit,
    cacheMiss: overrideForModel?.cacheMiss ?? base.cacheMiss,
    completion: overrideForModel?.completion ?? base.completion,
  };
~~~

   - `estimateOcrCostUsd` 的乘数改为 `getConfig<string>("ai.ocrPriceUsdPerPage") || OCR_USD_PER_PAGE`。

2. `server/services/ai/orchestrator.ts`：
   - 顶部加 `import { ensureConfigFresh, getConfig } from "@/server/services/system/config";`。
   - 抽纯函数并改 `buildCapabilities`（保持 `enabled.prefill` 语义为 `prefillOn` 而非与 `globalOn` 相与，`assertScenarioEnabled` 原本先判 `cap.configured` 再判场景开关）：

~~~ts
export function buildCapabilitiesFromValues(input: {
  globalOn: boolean; prefillOn: boolean; reviewOn: boolean; prefillLimit: number; reviewLimit: number;
}): AiCapabilities {
  return {
    configured: Boolean(process.env.DEEPSEEK_API_KEY && input.globalOn),
    enabled: {
      prefill: input.prefillOn,
      review: input.reviewOn,
      businessReport: flagOn(process.env.DEEPSEEK_BUSINESS_REPORT_ENABLED)
    },
    limits: { prefillPerHour: input.prefillLimit, reviewPerHour: input.reviewLimit }
  };
}

export function buildCapabilities(): AiCapabilities {
  return buildCapabilitiesFromValues({
    globalOn: getConfig<boolean>("ai.enabled") ?? true,
    prefillOn: getConfig<boolean>("ai.prefillEnabled") ?? true,
    reviewOn: getConfig<boolean>("ai.reviewEnabled") ?? true,
    prefillLimit: getConfig<number>("ai.prefillHourlyLimit") ?? PREFILL_HOURLY_LIMIT,
    reviewLimit: getConfig<number>("ai.reviewHourlyLimit") ?? REVIEW_HOURLY_LIMIT,
  });
}
~~~

   （注意测试里 `process.env.DEEPSEEK_API_KEY` 若未设，`globalOn=false` 时 `configured` 必为 false；测试断言 `cap.configured === false` 恒成立。）
   - `enqueuePrefillTask` / `enqueueReviewTask` 第一行加 `await ensureConfigFresh();`，`hourlyLimit` 分别改为 `getConfig<number>("ai.prefillHourlyLimit")` / `getConfig<number>("ai.reviewHourlyLimit")`；`executeScenarioTask` 与 `runScheduledAiWorker` 开头也加 `await ensureConfigFresh();`。
   - `app/api/ai/capabilities/route.ts`：在返回 `ok(buildCapabilities())` 之前加 `await ensureConfigFresh();` 并补 import。

- [ ] **Step 4: 运行测试并回归 AI 相关测试**

Run: `npx vitest run tests/unit/server/ai-pricing-config.test.ts tests/unit/server/ai-client.test.ts tests/api/ai-new-routes.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/ai/pricing.ts server/services/ai/orchestrator.ts app/api/ai/capabilities/route.ts tests/unit/server/ai-pricing-config.test.ts
git commit -m "feat(ai): 模型单价与 AI 开关/小时限额接入在线系统参数"
~~~

---

### Task 4: AI 预算引擎（`budget.ts`）与调用挂钩

**Files:**
- Create: `server/services/ai/budget.ts`
- Modify: `server/services/ai/client.ts`
- Modify: `server/services/ai/task-runner.ts`（`errorInfo` 对 `AI_BUDGET_EXCEEDED` 设 `retryable: false`）
- Modify: `server/services/ai/orchestrator.ts`（入队/任务执行前预检 `recordUsageLog: false`）
- Test: `tests/unit/server/ai-budget.test.ts`

**Interfaces:**
- Consumes: `getConfig` / `ensureConfigFresh`、`prisma.aiUsageLog` / `prisma.operationLog`、`audit` / `SYSTEM_USER_ID`、`ERROR_CODES.AI_BUDGET_EXCEEDED`。
- Produces:
  - `BudgetStatus = { monthlyBudgetUsd: number | null; usedUsd: number; percent: number | null; mode: "WARN" | "BLOCK"; warnPercent: number; blockedCountThisMonth: number }`
  - `getMonthlyBudgetStatus(now?: Date): Promise<BudgetStatus>`（读配置并实时聚合当月 `AiUsageLog`）。
  - `computeMonthStart(now?: Date): Date`（纯函数，东八区当月 1 号 00:00）。
  - `assertWithinBudget(params: { feature: string; userId: string; model: string; recordUsageLog?: boolean; now?: Date }): Promise<void>`（`recordUsageLog` 默认 `true`：当 `mode === "BLOCK"` 且已配置预算且 `used >= budget` 时，若 `recordUsageLog` 为 true 写一条 `status: "FAILURE"`、`errorMessage: "AI_BUDGET_EXCEEDED: ..."`、`costEstimate: null` 的 `AiUsageLog`，然后抛 `ApiError(ERROR_CODES.AI_BUDGET_EXCEEDED, ..., 403)`）。**职责分工**：正式上游出站拦截统一由 `client.ts` 的 `assertAiReady` 内嵌月预算块执行（记 `AiUsageLog` 并抛 `AiCallError`，不调用本函数）；本函数在业务侧只用于 `orchestrator.ts` 入队前预检（显式传 `recordUsageLog: false`，避免未出站就先落失败日志）及本任务单测自验（测默认 `recordUsageLog: true` 分支）。
  - `recordBudgetWarningIfCrossed(now?: Date): Promise<void>`（非阻塞异步由 `logAiUsage` 在写入非缓存日志成功后触发 `.catch(...)`；写入的审计走 `audit()` 使 `diff.after.threshold` 与查询 path `["after", "threshold"]` 对齐）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/ai-budget.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg = vi.hoisted(() => ({ map: new Map<string, unknown>() }));
const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(async () => ({ _sum: { costEstimate: 95 } })),
  count: vi.fn(async () => 2),
  create: vi.fn(async () => ({ id: "u-log-1" })),
  opLogFindFirst: vi.fn(async () => null),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((k: string) => cfg.map.get(k)),
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    aiUsageLog: { aggregate: mocks.aggregate, count: mocks.count, create: mocks.create },
    operationLog: { findFirst: mocks.opLogFindFirst },
  },
}));

import { assertWithinBudget, computeMonthStart, getMonthlyBudgetStatus, recordBudgetWarningIfCrossed } from "@/server/services/ai/budget";

describe("AI 预算引擎", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cfg.map.clear();
    cfg.map.set("ai.monthlyBudgetUsd", "100");
    cfg.map.set("ai.budgetMode", "WARN");
    cfg.map.set("ai.budgetWarnPercent", 80);
    mocks.aggregate.mockResolvedValue({ _sum: { costEstimate: 95 } });
  });

  it("computeMonthStart 东八区当月 1 号零点", () => {
    expect(computeMonthStart(new Date("2026-12-29T15:00:00+08:00")).toISOString()).toBe("2026-11-30T16:00:00.000Z");
  });

  it("WARN 模式即使超预算也不拦截", async () => {
    mocks.aggregate.mockResolvedValueOnce({ _sum: { costEstimate: 150 } });
    await expect(assertWithinBudget({ feature: "X", userId: "u1", model: "deepseek-flash" })).resolves.toBeUndefined();
  });

  it("BLOCK 模式超预算抛 AI_BUDGET_EXCEEDED 且只写 1 条失败日志", async () => {
    cfg.map.set("ai.budgetMode", "BLOCK");
    await expect(
      assertWithinBudget({ feature: "X", userId: "u1", model: "deepseek-flash" })
    ).rejects.toMatchObject({ errorCode: "AI_BUDGET_EXCEEDED", status: 403 });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const data = (mocks.create.mock.calls[0]?.[0] as { data: { status: string; errorMessage: string } }).data;
    expect(data.status).toBe("FAILURE");
    expect(data.errorMessage).toContain("AI_BUDGET_EXCEEDED");
  });

  it("WARN 超预警线时无当月同档位审计才写入", async () => {
    await recordBudgetWarningIfCrossed(new Date("2026-12-29T10:00:00+08:00"));
    expect(mocks.audit).toHaveBeenCalledTimes(1); // 95/100 >= 80% 记预警档；若也超 100% 则另算
    mocks.audit.mockClear();
    mocks.opLogFindFirst.mockResolvedValue({ id: "existing" });
    await recordBudgetWarningIfCrossed(new Date("2026-12-29T10:00:00+08:00"));
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/ai-budget.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `budget.ts` 并完成 3 处挂钩**

1. 创建 `server/services/ai/budget.ts`：
   - 顶部 import：`prisma`、`ApiError`、`ERROR_CODES`、`ensureConfigFresh/getConfig`、`audit`、`SYSTEM_USER_ID`（`@/lib/shared/system`）、`businessDateParts`（`@/lib/shared/business-date`）。
   - **注意不 import `./client`**（`client.ts` 会 import 本模块的 `assertWithinBudget` 与 `recordBudgetWarningIfCrossed`，避免循环依赖；写拦截日志直接用 `prisma.aiUsageLog.create`）。
   - `computeMonthStart(now = new Date())`：`const p = businessDateParts(now); return new Date(\`${p.year}-${String(p.month).padStart(2, "0")}-01T00:00:00+08:00\`);`。
   - `getMonthlyBudgetStatus(now)`：`await ensureConfigFresh()`；读三个预算配置；`const ms = computeMonthStart(now)`；并行 `aggregate({ where: { createdAt: { gte: ms, lte: now } }, _sum: { costEstimate: true } })` 和 `count({ where: { createdAt: { gte: ms, lte: now }, status: "FAILURE", errorMessage: { startsWith: "AI_BUDGET_EXCEEDED" } } })`；`used = Number(...)`，`percent = budget !== null && Number(budget) > 0 ? Math.round((used / Number(budget)) * 1000) / 10 : null`。
   - `assertWithinBudget`：先 `await ensureConfigFresh()`；若预算为 null 或 mode !== `"BLOCK"` 直接 return；实时 `aggregate` 当月 `used`；若 `used >= budget`：若 `params.recordUsageLog !== false` 执行 `prisma.aiUsageLog.create`（字段：`feature, userId, model, requestedModel: model, cacheHit: false, promptTokens: 0, completionTokens: 0, costEstimate: null, latencyMs: 0, status: "FAILURE", errorMessage: \`AI_BUDGET_EXCEEDED: 本月预算 \$\${budget} 已用尽（当前已用 \$\${used.toFixed(2)}）\``），然后 `throw new ApiError(ERROR_CODES.AI_BUDGET_EXCEEDED, \`本月 AI 预算已达上限（已用 $\${used.toFixed(2)} / $\${budget}），请联系管理员调整预算或次月再试\`, 403, { used, budget })`。
   - `recordBudgetWarningIfCrossed`：`await ensureConfigFresh()`；读预算；若预算为 null 直接 return；实时算 `used` 和 `ratio = used / budget`；计算需记录的最高档位 `threshold = ratio >= 1 ? 100 : (ratio * 100 >= warnPercent ? warnPercent : null)`（若 `threshold === null` 直接返回）；查当月是否已有该 `threshold` 的审计：`prisma.operationLog.findFirst({ where: { action: "AI_BUDGET_WARNING", at: { gte: ms }, diff: { path: ["after", "threshold"], equals: threshold } }, select: { id: true } })`，不存在才 `await audit(prisma, { actorId: SYSTEM_USER_ID, action: "AI_BUDGET_WARNING", entity: "SystemConfig", entityId: "ai.monthlyBudgetUsd", after: { category: "ai", threshold, used, budget, percent: ratio * 100 } })`。

2. `server/services/ai/client.ts` 挂钩（精确位置已核实）：
   - 顶部 import 加 `import { assertWithinBudget, recordBudgetWarningIfCrossed } from "./budget";` 和 `import { ensureConfigFresh } from "@/server/services/system/config";`。
   - 在 `logAiUsage` 的 `return (row as { id?: string } | null)?.id ?? null;` **之前**加：若 `entry.status === "SUCCESS" && !entry.cacheHit` 则 `void recordBudgetWarningIfCrossed().catch((e) => console.warn("[ai-budget] 预算预警检查失败:", e));`（非阻塞）。
  - 3. **统一收口到 `assertAiReady`（覆盖 `callAiChat` 与 OCR 所有真实出站，且不在 `executeChat` 记账 try 内）**：
     - `client.ts` 中 `dailyLimitUsd()` 改为读配置（回退 env/默认）：`const raw = Number(getConfig<string>("ai.dailyCostLimitUsd") ?? "5"); return Number.isFinite(raw) && raw > 0 ? raw : 5;`。
     - `assertAiReady` 签名扩展为 `export async function assertAiReady(feature: string, userId?: string): Promise<void>`（可选第 2 参向后兼容所有旧调用），函数开头加 `await ensureConfigFresh();`，`executeChat` 中 `await assertAiReady(params.feature);` 改为 `await assertAiReady(params.feature, params.userId);`（缓存命中在 `callAiChat` 上方已 return 根本不进 `executeChat`，所以缓存命中永远不经过预算拦截，天然免费放行！）。
     - 在 `assertAiReady` 现有 `try` 块内日预算检查代码之后追加月预算硬拦截检查（**不要放在 `callAiChat` 的 flightKey 前重复拦截**）：

~~~ts
    const monthBudgetStr = getConfig<string | null>("ai.monthlyBudgetUsd");
    const monthMode = getConfig<string>("ai.budgetMode") ?? "WARN";
    if (monthBudgetStr !== null && monthMode === "BLOCK") {
      const mStart = computeMonthStart(now);
      const mAgg = await prisma.aiUsageLog.aggregate({
        where: { createdAt: { gte: mStart, lte: now } }, _sum: { costEstimate: true },
      });
      const spentMonth = new Prisma.Decimal(mAgg._sum.costEstimate?.toString() ?? "0");
      if (spentMonth.greaterThanOrEqualTo(new Prisma.Decimal(monthBudgetStr))) {
        // 这里抛 AiCallError 会直接跳出 executeChat 循环（其 try 块在 assertAiReady 之后才开始），
        // 不会触发 logFailure；先在此处手动记恰好 1 条失败用量日志供页面"本月拦截次数"统计。
        await logAiUsage({
          feature, userId: userId ?? "system", model: "unknown", requestedModel: null,
          cacheHit: false, promptTokens: 0, completionTokens: 0, costEstimate: null, latencyMs: 0,
          status: AI_CALL_STATUS.FAILURE,
          errorMessage: `AI_BUDGET_EXCEEDED: 本月预算 $${monthBudgetStr} 已用尽（已用 $${spentMonth.toFixed(2)}）`,
        });
        throw new AiCallError(`本月 AI 预算已达上限（已用 $${spentMonth.toFixed(2)} / $${monthBudgetStr}），请联系管理员调整预算`, {
          status: 503, aiCode: "BUDGET_EXCEEDED", retryable: false,
        });
      }
    }
~~~

     （`now` 变量若上方日预算处是内联 `new Date()` 则在此定义 `const now = new Date();` 并把上方日预算 `startOfBusinessDay` 也复用该 `now`；抛出的 `AiCallError` 会被 `assertAiReady` 自己的 `catch (e) { if (e instanceof AiCallError) throw e; ... }` 原样重抛，绝不会被当"查询异常"吞掉！同时把 `budget.ts` 的 `computeMonthStart` import 到 `client.ts` 顶部——`budget.ts` 不 import `client.ts`，无循环依赖。）
     - 同步把 `budget.ts` 中 `assertWithinBudget` 的实现定位为"纯预检（供 orchestrator 入队前调用 `recordUsageLog: false`）"：保留导出与单测兼容，但正式出站拦截统一由上面 `assertAiReady` 执行，不在 `callAiChat` 或 `executeScenarioTask` 里再重复调用带 `recordUsageLog: true` 的版本（`orchestrator.ts` 入队预检传 `recordUsageLog: false` 仅提前拦截提示用户，不会写库不会重复）。

4. `server/services/ai/task-runner.ts` 的 `errorInfo` 函数：在 `return info;` 前加 `if (code === "AI_BUDGET_EXCEEDED" || code === "BUDGET_EXCEEDED") info.retryable = false;`（双 code 兜底，防止预算耗尽的任务反复退避重试）。
4. `server/services/ai/orchestrator.ts`：`executeScenarioTask` 在 `assertScenarioEnabled` 之后按任务类型调 `await assertWithinBudget({ feature: task.kind, userId: task.requestedById, model: "unknown", recordUsageLog: false })`（`model` 参数实际可用于日志模型字段，此处 `recordUsageLog` 为 false 不落日志所以传 `"unknown"` 即可，更好用 `task.kind` 对应默认模型名或直接 `"deepseek-flash"` 占位）；在 `enqueuePrefillTask` / `enqueueReviewTask` 的 `assertScenarioEnabled` 之后加 `await assertWithinBudget({ feature: "CONTRACT_PREFILL" / "CONTRACT_REVIEW", userId: user.id, model: "deepseek-flash", recordUsageLog: false })`（`enqueuePrefillTask` / `enqueueReviewTask` 已在 Task 3 首行 `await ensureConfigFresh()`）。import `assertWithinBudget` from `./budget`。

- [ ] **Step 4: 运行测试并回归 AI client / task 测试**

Run: `npx vitest run tests/unit/server/ai-budget.test.ts tests/unit/server/ai-client.test.ts tests/api/ai-task-persistence.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/ai/budget.ts server/services/ai/client.ts server/services/ai/task-runner.ts server/services/ai/orchestrator.ts tests/unit/server/ai-budget.test.ts
git commit -m "feat(ai): 新增月度预算告警与可切换硬拦截引擎并接入调用链"
~~~

---

### Task 5: AI 用量看板聚合（日聚合+明细合并纯函数）、导出与预算轻量接口

**Files:**
- Modify: `server/services/ai/usage.ts`
- Create: `lib/shared/ai-feature.ts`（功能场景 code→中文名统一映射，前端与后端共用）
- Modify: `app/api/admin/ai-usage/route.ts`（调新看板聚合函数，zod 扩展可选 `model`、`userId` 精确过滤）
- Create: `app/api/admin/ai-usage/export/route.ts`
- Create: `app/api/admin/ai-usage/budget/route.ts`（供系统概览有 `AI_USAGE.READ` 权限时拉取轻量预算数据）
- Test: `tests/unit/server/ai-usage-merge.test.ts`

**Interfaces:**
- Consumes: `getMonthlyBudgetStatus`（Task 4）、`getConfig`、东八区工具 `businessIsoDate` / `businessDayStart` / `businessDateParts`。
- Produces:
  - `lib/shared/ai-feature.ts` 导出 `AI_FEATURE_LABELS: Record<string, string>` 与 `aiFeatureLabel(code: string): string`（先读 `app/(app)/admin/ai-usage/page.tsx` 现有的 feature 选项/映射（若有），把项目所有 AI feature code 收录中文名并 fallback 原 code）。
  - `UsageFact` 中间聚合结构（字段见代码）与 4 个纯函数：
    - `factsFromDailyStats(rows): UsageFact[]`、`factsFromUsageLogs(rows): UsageFact[]`
    - `summarizeFacts(facts: UsageFact[]): AiUsageSummary`（精确还原 13 项原字段）
    - `buildTrend(facts: UsageFact[], allDates: string[]): Array<{ date: string; callCount: number; successCount: number; cacheHitCount: number; costEstimate: number; tokens: number }>`
    - `groupFacts(facts: UsageFact[], dimension: "feature" | "user" | "model", userNameMap?: Map<string, { name: string; employeeNo: string }>): UsageBreakdownItem[]`
  - `getAiUsageDashboard(user: SessionUser, p: AiUsageQuery & { model?: string; userId?: string }): Promise<AiUsageDashboardResult>`（`AI_USAGE.READ`；返回 `{ list, total, page, pageSize, summary, trend, byFeature, byUser, byModel, budget, partialDetailNote }`）。
  - `listAiUsageLogs` 的权限从 `OPERATION_LOG.READ` 改为 `AI_USAGE.READ`（原 `buildAiUsageWhere` 签名保留兼容旧单测）。

- [ ] **Step 1: 编写纯函数失败测试**

创建 `tests/unit/server/ai-usage-merge.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { summarizeFacts, buildTrend, groupFacts, factsFromDailyStats, type UsageFact } from "@/server/services/ai/usage";

const fact = (over: Partial<UsageFact>): UsageFact => ({
  date: "2026-12-20", feature: "CONTRACT_PREFILL", model: "deepseek-flash", userId: "u1",
  callCount: 0, successCount: 0, cacheHitCount: 0, nonCacheCount: 0, nonCacheSuccessCount: 0,
  promptTokens: 0, completionTokens: 0, promptCacheHitTokens: 0, reasoningTokens: 0, billedPages: 0,
  costEstimate: 0, latencySumMs: 0, helpfulCount: 0, inaccurateCount: 0, ...over,
});

describe("AI 日聚合与明细合并纯函数", () => {
  it("summarizeFacts 精确还原 13 项 summary 指标", () => {
    const s = summarizeFacts([
      fact({ callCount: 4, successCount: 3, cacheHitCount: 1, nonCacheCount: 3, nonCacheSuccessCount: 2, promptTokens: 100, completionTokens: 20, costEstimate: 0.5, latencySumMs: 4000, helpfulCount: 1 }),
    ]);
    expect(s).toMatchObject({
      totalCalls: 4, cacheHitCount: 1, cacheHitRate: 25, failureCount: 1,
      promptTokens: 100, completionTokens: 20, costEstimate: 0.5, avgLatencyMs: 1000,
      nonCacheSuccessRate: 67, helpfulCount: 1,
    });
  });

  it("buildTrend 补齐无数据日期为 0 并保持日期顺序", () => {
    const t = buildTrend([fact({ date: "2026-12-21", callCount: 2, costEstimate: 0.2 })], ["2026-12-20", "2026-12-21", "2026-12-22"]);
    expect(t.map((x) => [x.date, x.callCount])).toEqual([["2026-12-20", 0], ["2026-12-21", 2], ["2026-12-22", 0]]);
  });

  it("groupFacts 计算成本占比并按成本降序", () => {
    const rows = groupFacts([
      fact({ userId: "u1", costEstimate: 1, callCount: 1 }),
      fact({ userId: "u2", costEstimate: 3, callCount: 3 }),
    ], "user", new Map([["u1", { name: "张三", employeeNo: "E1" }], ["u2", { name: "李四", employeeNo: "E2" }]]));
    expect(rows[0]?.costEstimate).toBe(3);
    expect(rows[0]?.costShare).toBe(75);
  });

  it("factsFromDailyStats 转换 Decimal 为 number", () => {
    const rows = factsFromDailyStats([{ date: "2026-12-01", feature: "F", model: "M", userId: "u", callCount: 1, successCount: 1, cacheHitCount: 0, nonCacheCount: 1, nonCacheSuccessCount: 1, promptTokens: 10, completionTokens: 2, promptCacheHitTokens: 0, reasoningTokens: 0, billedPages: 0, costEstimate: "0.123" as unknown as number, latencySumMs: 50, helpfulCount: 0, inaccurateCount: 0 }]);
    expect(rows[0]?.costEstimate).toBeCloseTo(0.123, 6);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/ai-usage-merge.test.ts`
Expected: FAIL（函数未导出）。

- [ ] **Step 3: 实现纯函数与合并查询**

1. 创建 `lib/shared/ai-feature.ts`：先读 `app/(app)/admin/ai-usage/page.tsx` 里 feature 中文映射/选项（搜索 `feature` 附近的 options 或 map），收录项目实际出现的 AI feature code（如合同预填、合同研判、经营分析等）为 `AI_FEATURE_LABELS`，导出 `aiFeatureLabel(code: string) { return AI_FEATURE_LABELS[code] ?? code; }`。
2. 在 `server/services/ai/usage.ts` 中：
   - `listAiUsageLogs` 权限行改为 `requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ);`（在文件顶部或常量 `AI_USAGE` 的 resource 判断——若旧 `tests/api/ai-usage.test.ts` 测试非 ADMIN 无 `OPERATION_LOG` 返回 403，改成无 `AI_USAGE` 角色同样 403，原测试大概率继续通过）。
   - 定义并导出 `UsageFact` 类型（上面测试列出的全部字段）。
   - 实现 `factsFromDailyStats(rows)`（`costEstimate: Number(r.costEstimate)` 及其余字段原样）与 `factsFromUsageLogs(rows)`：对传入的明细行数组按 `(businessIsoDate(createdAt), feature, model, userId)` 分桶累加出同样的 `UsageFact`（每条明细 `callCount=1`、`successCount = status === "SUCCESS" ? 1 : 0`、`cacheHitCount = cacheHit ? 1 : 0`、`nonCacheCount = cacheHit ? 0 : 1`、`nonCacheSuccessCount = !cacheHit && status === "SUCCESS" ? 1 : 0`、`costEstimate = r.costEstimate ? Number(r.costEstimate) : 0`、`latencySumMs = r.latencyMs` 等）。
   - 实现 `summarizeFacts(facts)`（逐字段 sum 后按原 13 字段公式计算，`costEstimate` 四舍五入 6 位小数 `Math.round(cost * 1e6) / 1e6` 避免浮点误差如 `0.1+0.2=0.30000000000000004`）、`buildTrend`（按 `allDates` 顺序累加每天 callCount/successCount/cacheHitCount/costEstimate/tokens=promptTokens+completionTokens）、`groupFacts`（按 dimension 分组累加并计算 `successRate = callCount ? Math.round(successCount/callCount*100) : 0`、`cacheHitRate`、`costShare = 总成本>0 ? Math.round(本组成本/总成本*1000)/10 : 0`（百分比数字带 1 位小数）等字段，`label` 对 feature 用 `aiFeatureLabel`、对 user 用 `userNameMap`（或系统用户显示"系统"）、对 model 用原 model 字符串；按 `costEstimate` 降序排序）。
   - 实现私有查询 `fetchFactsForRange(rangeFrom: Date, rangeTo: Date, filter: { feature?: string; status?: string; cacheHit?: boolean; userIds?: string[]; model?: string }): Promise<{ facts: UsageFact[]; partialDetailNote: string | null }>`：
     - 生成范围内所有东八区日期 `allDates`（从 `businessIsoDate(rangeFrom)` 到 `businessIsoDate(rangeTo)` 逐日递增，`businessDayStart` 对齐边界）。
     - 注意：**看板筛选条件中的 `status` 和 `cacheHit` 如果细化到子集，用预聚合日表（只有汇总值）无法拆分某一天的子集状态（例如只看 status=FAILURE 时，日表只能给 `callCount - successCount`）**！
       **自审规避口径错误**：当用户选择了**状态/缓存命中/反馈**这类不能从日聚合全量列精确还原的筛选时（`status !== undefined || cacheHit !== undefined || feedback !== undefined`），看板汇总与趋势直接对 `AiUsageLog` 现存明细计算（并在响应 `partialDetailNote` 注明"按状态/缓存/反馈筛选时统计基于现存调用明细，超出明细保留期的历史不纳入子集统计"）；当**未选这三项子集筛选**（即常规看板、成本趋势、预算、分摊场景）时，走"日聚合表 + 未覆盖日明细"全量合并口径（可以叠加 `feature`、`model`、`userIds` 过滤，因为日聚合表本身就有 `feature`/`model`/`userId` 维度，这三项按日聚合过滤 100% 精确！）。这是保证数据准确的严谨设计！
     - 全量合并路径：
       a) `pastDates = allDates.filter(d => d < todayStr)`，查 `prisma.aiUsageDailyStat.findMany({ where: { date: { in: pastDates }, ...(feature ? { feature } : {}), ...(userIds ? { userId: { in: userIds } } : {}), ...(model ? { model } : {}) } })` 得 `dailyRows` 与 `coveredDates = new Set(dailyRows.map(r => r.date))`。
       b) `uncoveredDates = pastDates.filter(d => !coveredDates.has(d))`；若 `includeToday` 加入 `todayStr`；把 `uncoveredDates` 每个日期转成区间 `{ gte: businessDayStart(...), lt: 次日0点 }` 的 `OR` 条件（空数组则直接跳过明细查询），带 `feature/model/userId` 过滤查 `prisma.aiUsageLog.findMany` 并 `factsFromUsageLogs` 聚合。
       c) `facts = [...factsFromDailyStats(dailyRows), ...detailFacts]`；检查 `partialDetailNote`：查 `prisma.aiUsageLog.findFirst({ where: {}, orderBy: { createdAt: "asc" }, select: { createdAt: true } })`，若最早明细存在且 `rangeFrom.getTime() < earliestDetail.getTime()` 且 `uncoveredDates.length > 0`（说明中间有未覆盖日可能已被删了部分明细）或简单在 `rangeFrom < earliestDetail` 时返回提示文案即可（保守提示不误报统计错误）。
   - 实现 `getAiUsageDashboard(user, p)`：先 `requirePermission(..., RESOURCE.AI_USAGE, ACTION.READ)`；`await ensureConfigFresh()`；处理默认时间范围（若 `!p.from && !p.to`，默认本月 1 号 00:00 至 now）；把 `rangeFrom` 对齐东八区当日 0 点、`rangeTo` 对齐东八区次日 0 点前 1ms（即 `businessDayStart(明日)` 减 1ms）保证整天口径；`userIds` 优先用 `p.userId` 单值（新增精确用户筛选）否则按 `p.userKeyword` 调 `resolveUserIds`；并行拉取：明细页 `list`/`total`（复用 `listAiUsageLogs` 内部查询逻辑或调 `listAiUsageLogs`——`listAiUsageLogs` 会按原 where 查 summary 略浪费但每月数据量小可接受；更好是把明细查询抽成内部函数 `queryUsageRows(user, p)` 只查明细 `list/total` 不算原 summary，`listAiUsageLogs` 也改为调它组装以保持原函数测试全通过）、`fetchFactsForRange`、以及 `getMonthlyBudgetStatus()`（Budget 不受筛选条件影响）；用 `summarizeFacts`/`buildTrend`/`groupFacts` 生成看板数据组装返回；`partialDetailNote` 取子集模式或合并模式的提示文案。
   - 按本页 `list` 的 id 集查 `prisma.aiTask.findMany({ where: { usageLogId: { in: ids } }, select: { id: true, status: true, kind: true, stage: true, entityType: true, entityId: true } })` 映射附到每行 `task` 字段（无则 null）。

3. 路由：
   - `app/api/admin/ai-usage/route.ts`：zod 加 `model: z.string().optional()`、`userId: z.string().optional()`；调 `getAiUsageDashboard` 返回 `ok`。
   - `app/api/admin/ai-usage/export/route.ts`：`GET` 同筛选 zod 校验后调用 `listAiUsageLogs` 或新导出 service 函数（写 `exportAiUsageLogs(user, p)` 在 `usage.ts` 用 `exportToXlsx` 导出最多 `exportMaxRows()` 行明细 xlsx），权限在 `exportAiUsageLogs` 内校验 `AI_USAGE.EXPORT`，返回 xlsx Response（`attachmentHeader`）。
   - `app/api/admin/ai-usage/budget/route.ts`：`GET` 先 `requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ)` 再 `ok(await getMonthlyBudgetStatus())`。

- [ ] **Step 4: 运行纯函数测试与原 AI 用量测试**

Run: `npx vitest run tests/unit/server/ai-usage-merge.test.ts tests/api/ai-usage.test.ts`
Expected: PASS（若 `ai-usage.test.ts` 中非 ADMIN 测试授予 `OPERATION_LOG.READ` 期望访问 AI 用量 200——Batch 1 迁移 SQL 在真实 DB 里已给原 `OPERATION_LOG.READ` 持有者补 `AI_USAGE.READ`，但若测试用内存 `SessionUser` 直接调 service `requirePermission` 读的是 `runtimePermissions` 而不是迁移后的 DB，则将该测试 mock 的权限对象改为 `RESOURCE.AI_USAGE` 并补一个只含 `OPERATION_LOG` 的拒绝用例，在 commit 说明）。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/ai/usage.ts lib/shared/ai-feature.ts app/api/admin/ai-usage/route.ts app/api/admin/ai-usage/export/route.ts app/api/admin/ai-usage/budget/route.ts tests/unit/server/ai-usage-merge.test.ts tests/api/ai-usage.test.ts
git commit -m "feat(ai): 用量看板接入日聚合合并、趋势分摊、预算进度与导出接口"
~~~

---

### Task 6: AI 任务队列管理 service 与 API

**Files:**
- Create: `server/services/ai/admin-tasks.ts`
- Create: `app/api/admin/ai-tasks/route.ts`
- Create: `app/api/admin/ai-tasks/[id]/retry/route.ts`
- Create: `app/api/admin/ai-tasks/wake/route.ts`
- Test: `tests/unit/server/ai-admin-tasks.test.ts`

**Interfaces:**
- Consumes: `prisma.aiTask` / `prisma.user` / `prisma.contract`、`enqueueTaskRow`（不用，用原地乐观锁重置）与 `kickAiWorker` / `drainAiTasks`（从 `./task-runner` import）、`audit`。
- Produces:
  - `listAdminAiTasks(user: SessionUser, params: { page: number; pageSize: number; status?: string; bucket?: "pendingNow" | "pendingRetry"; kind?: string; userKeyword?: string; keyword?: string; from?: Date; to?: Date }): Promise<{ list: AiTaskAdminRow[]; total: number; page: number; pageSize: number; counts: AiTaskCounts }>`（`AI_USAGE.READ`；`status` 支持 `"STALLED"` 特殊值转换为 `{ status: "RUNNING", leaseUntil: { lt: new Date(Date.now() - 2 * 60_000) } }`；若传 `bucket: "pendingNow"` 则 where 强制加 `{ status: "PENDING", runAfter: { lte: now } }`，传 `bucket: "pendingRetry"` 则强制加 `{ status: "PENDING", runAfter: { gt: now } }`）。路由 `app/api/admin/ai-tasks/route.ts` 的 zod 同步增加 `bucket: z.enum(["pendingNow", "pendingRetry"]).optional()` 并透传。
  - `AiTaskCounts = { pendingNow: number; pendingRetry: number; running: number; stalled: number; failedToday: number; succeededToday: number }`（今日按东八区零点 `businessDayStart` 计算）。
  - `AiTaskAdminRow`：元数据字段（不含 `result`/`options` 大 JSON）+ `userName`、`userEmployeeNo`、`contractNo`、`contractId`、`contractTitle`、`durationMs: number | null`（已完成 `finishedAt - startedAt`）、`isStalled: boolean`（`status === "RUNNING" && leaseUntil < now - 2min`）。
  - `retryAdminAiTask(user: SessionUser, taskId: string): Promise<{ taskId: string; status: string }>`（`AI_USAGE.UPDATE`；原地 `updateMany` CAS `status: "FAILED"` → `PENDING`，`attemptCount: 0`、清错误字段、赋唯一活动 `dedupeKey`，更新后 `kickAiWorker()` 与 `audit` `AI_TASK_RETRY`；非 FAILED 预检抛 400）。
  - `wakeAiQueue(user: SessionUser): Promise<{ started: number }>`（`AI_USAGE.UPDATE`；调 `drainAiTasks({ budgetMs: 20_000, maxConcurrent: 2 })` 并写审计 `AI_TASK_DRAIN_MANUAL`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/ai-admin-tasks.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  count: vi.fn(async () => 0),
  findUnique: vi.fn(),
  updateMany: vi.fn(async () => ({ count: 1 })),
  audit: vi.fn(async () => ({})),
  kickAiWorker: vi.fn(),
  drainAiTasks: vi.fn(async () => ({ started: 3 })),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    aiTask: { findMany: mocks.findMany, count: mocks.count, findUnique: mocks.findUnique, updateMany: mocks.updateMany },
    user: { findMany: vi.fn(async () => []) },
    contract: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/services/ai/task-runner", () => ({ kickAiWorker: mocks.kickAiWorker, drainAiTasks: mocks.drainAiTasks }));

import { retryAdminAiTask, wakeAiQueue } from "@/server/services/ai/admin-tasks";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;

describe("AI 任务队列管理", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions("ADMIN", [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ, ACTION.UPDATE] }]);
    mocks.findUnique.mockResolvedValue({ id: "t1", status: "FAILED", kind: "CONTRACT_PREFILL", attemptCount: 2, errorCode: "UPSTREAM_TIMEOUT" });
    mocks.updateMany.mockResolvedValue({ count: 1 });
  });

  it("失败任务重试原地 CAS 重置为 PENDING 并唤醒 worker", async () => {
    const r = await retryAdminAiTask(ADMIN, "t1");
    expect(r).toEqual({ taskId: "t1", status: "PENDING" });
    const arg = mocks.updateMany.mock.calls[0]?.[0] as { where: { id: string; status: string }; data: Record<string, unknown> };
    expect(arg.where).toEqual({ id: "t1", status: "FAILED" });
    expect(arg.data.status).toBe("PENDING");
    expect(arg.data.attemptCount).toBe(0);
    expect(typeof arg.data.dedupeKey).toBe("string");
    expect(mocks.kickAiWorker).toHaveBeenCalled();
  });

  it("并发重试已被抢占（updateMany count=0）时抛 409 且不唤醒", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(retryAdminAiTask(ADMIN, "t1")).rejects.toMatchObject({ status: 409 });
    expect(mocks.kickAiWorker).not.toHaveBeenCalled();
  });

  it("非 FAILED 任务拒绝重试", async () => {
    mocks.findUnique.mockResolvedValueOnce({ id: "t1", status: "RUNNING" });
    await expect(retryAdminAiTask(ADMIN, "t1")).rejects.toMatchObject({ status: 400 });
  });

  it("wakeAiQueue 调用 drainAiTasks 并写审计，无权限拒绝", async () => {
    const r = await wakeAiQueue(ADMIN);
    expect(r).toEqual({ started: 3 });
    expect(mocks.drainAiTasks).toHaveBeenCalled();
    const ops = { id: "ops", roleCode: "OPS" } as unknown as SessionUser;
    await expect(wakeAiQueue(ops)).rejects.toMatchObject({ status: 403 });
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/ai-admin-tasks.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 service 与 3 个路由**

1. 创建 `server/services/ai/admin-tasks.ts`：
   - `listAdminAiTasks`：权限 `AI_USAGE.READ`；构造 `where`（`status === "STALLED"` 时用 `{ status: "RUNNING", leaseUntil: { lt: new Date(now - 2 * 60_000) } }`；普通 status 精确匹配；`kind` 精确；时间 `createdAt` 区间；`userKeyword` 先查 `user.findMany` 得 ids 后 `requestedById: { in: ids.length ? ids : ["__none__"] }`；`keyword` 先查 `contract.findMany({ where: { OR: [{ contractNo: contains }, { title: contains }] }, select: { id: true } })` 后按 `entityId` in 匹配合同 id 或 `attachmentId` contains——对合同关键词筛选构造 `OR: [{ entityId: { in: cIds } }]` 且限定 `entityType: "Contract"`）。
   - `select` **明确列出非大字段**（不含 `result`/`options`）：`id, kind, status, stage, requestedById, entityType, entityId, attachmentId, mode, attemptCount, maxAttempts, runAfter, leaseUntil, startedAt, finishedAt, errorCode, errorMessage, usageLogId, createdAt, updatedAt`。
   - 分页 `findMany` + `count`；6 个 `counts` 用 `prisma.aiTask.count` 并发计算（东八区今日零点 `todayStart = businessDayStart(...)`）。
   - 批量补用户名（`user.findMany`）和合同号（收集 `entityType === "Contract" && entityId` 或根据 orchestrator 实际 `entityType` 值（`Contract` 大驼峰，前面 rg 已核实 orchestrator 写的是 `"Contract"` 与 `"Attachment"`）批量查 `contract.findMany`），映射为 `AiTaskAdminRow`（所有日期 `.toISOString()`，`durationMs` 计算，`isStalled` 标记）。
   - `retryAdminAiTask` 与 `wakeAiQueue` 按测试断言精确实现（`new ApiError(ERROR_CODES.CONFLICT, "任务已被重试，请刷新查看", 409)`）。

2. 3 个路由（`runWithRequestContext` + `requireSession`）：
   - `app/api/admin/ai-tasks/route.ts`：`GET` zod 解析 `page`（默认 1）、`pageSize`（默认 20 上限 100）、`status`（枚举 `PENDING/RUNNING/SUCCEEDED/FAILED/STALLED` 可选）、`kind`（枚举 `CONTRACT_PREFILL/CONTRACT_REVIEW` 可选）、`userKeyword/keyword` 可选、`from/to` 可选 ISO → 调 service 返回 `ok`。
   - `app/api/admin/ai-tasks/[id]/retry/route.ts`：`POST` `await params` 取 `id` → `ok(await retryAdminAiTask(user, id))`。
   - `app/api/admin/ai-tasks/wake/route.ts`：`POST` → `ok(await wakeAiQueue(user))`（注意 Next.js 静态段 `wake` 优先于动态段 `[id]`，且本目录动态段叫 `[id]` 路径为 `[id]/retry`，与 `wake` 不冲突）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/server/ai-admin-tasks.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/ai/admin-tasks.ts app/api/admin/ai-tasks/route.ts "app/api/admin/ai-tasks/[id]/retry/route.ts" app/api/admin/ai-tasks/wake/route.ts tests/unit/server/ai-admin-tasks.test.ts
git commit -m "feat(ai): 新增 AI 异步任务队列监控、重试与唤醒接口"
~~~

---

### Task 7: 系统概览完整前端（替换壳页）

**Files:**
- Create: `app/(app)/admin/system/_components/SystemOverviewClient.tsx`
- Modify: `app/(app)/admin/system/page.tsx`（替换占位注释为 `<SystemOverviewClient />`）
- Create: `lib/shared/format-duration.ts`
- Test: `tests/unit/system/overview-format.test.ts`

**Interfaces:**
- Consumes: `/api/system/health`（Task 1）、Batch 1 `/api/system/jobs` / `run` / `/api/system/job-runs`、可选 `/api/admin/ai-usage/budget`（Task 5，仅在有 `AI_USAGE.READ` 时调用）、`formatBytes`（`@/lib/shared/format-bytes`）。
- Produces: `<SystemOverviewClient />`（支持 `?tab=jobs|runs`）及 `formatDurationMs` / `formatUptime` 纯函数。

- [ ] **Step 1: 编写时长格式化失败测试**

创建 `tests/unit/system/overview-format.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { formatDurationMs, formatUptime } from "@/lib/shared/format-duration";

describe("耗时与运行时长格式化", () => {
  it("formatDurationMs", () => {
    expect(formatDurationMs(null)).toBe("—");
    expect(formatDurationMs(450)).toBe("450ms");
    expect(formatDurationMs(1250)).toBe("1.3s");
    expect(formatDurationMs(65_000)).toBe("1m 5s");
  });
  it("formatUptime", () => {
    expect(formatUptime(3600)).toBe("1 小时 0 分");
    expect(formatUptime(90061)).toBe("1 天 1 小时");
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败并实现 `format-duration.ts`**

Run: `npx vitest run tests/unit/system/overview-format.test.ts` → FAIL。随后创建 `lib/shared/format-duration.ts`：

~~~ts
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatUptime(seconds: number): string {
  const totalMin = Math.floor(Math.max(0, seconds) / 60);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} 天 ${h} 小时`;
  return `${h} 小时 ${m} 分`;
}
~~~

重跑确认 PASS。

- [ ] **Step 3: 实现 `SystemOverviewClient.tsx` 并接入页面**

创建 `app/(app)/admin/system/_components/SystemOverviewClient.tsx`（`"use client"`）：
- `useSearchParams` 同步 `tab`（`jobs` 默认 / `runs`），切换 `router.replace(\`/admin/system?tab=\${k}\`)`。
- 权限：`useSession()` 取 `canRun`（`SYSTEM_OPS.UPDATE`）与 `canAi`（`AI_USAGE.READ`）。
- 数据加载：
  - `health`：拉 `GET /api/system/health`；手动刷新按钮。
  - `jobs`：拉 `GET /api/system/jobs` 存数组；`useEffect` 若 `jobs.some(j => j.running)` 则 `const t = setInterval(loadJobs, 5000); return () => clearInterval(t);` 否则不轮询。
  - `aiBudget`：仅 `canAi` 时拉 `GET /api/admin/ai-usage/budget`。
- `jobs` Tab 视图：
  - 告警列表：`health.alerts` +（若 `budget?.percent !== null && budget.percent >= budget.warnPercent` 追加预算告警文案与级别）逐条 `<Alert type={level === "critical" ? "error" : "warning"} showIcon style={{ marginBottom: 8 }} />`。
  - 4 个健康卡（`Row gutter={[12, 12]}` + `Col xs={24} sm={12} xl={6}` 单层 `<Card size="small">`）：
    1. 应用运行：状态 Tag、版本、运行时长 `formatUptime(uptimeSeconds)`、启动时间、Node 版本、内存 RSS MB。
    2. 数据库：连通状态 Tag、延迟 ms、库体积 `formatBytes(sizeBytes)`。
    3. MinIO：未配置灰 Tag 或延迟 ms 与状态 Tag。
    4. 磁盘与备份：可用空间百分比 `disk.freePercent?.toFixed(1)`（无数据显示 `—`）、最近成功备份时间、文件名、大小 `formatBytes`、MinIO 镜像 Tag。
  - 定时任务 `Table`（`pagination={false}`、`rowKey="code"`、`scroll={{ x: 980 }}`）：工具栏放 `执行全部到期任务`（Popconfirm 后调 `POST /api/system/jobs/run` `{ jobName: "all" }` 提示完成并刷新）和 `刷新`；列：任务名称（`name` + 灰字 `code`）、说明、调度策略（`scheduleText`）、上次执行（状态 Tag 颜色映射 `SUCCESS`绿 / `PARTIAL`橙 / `FAILED`红 / `TIMEOUT`红 / `RUNNING` processing + `startedAt` 与 `formatDurationMs(durationMs)`，无则"从未执行"）、产出（`扫描/新建/更新` 数字）、下次可执行（`nextEligibleAt ? formatDateTime : "现在可执行"`）、操作（`立即执行`（`disabled={!canRun || r.running || Boolean(r.nextEligibleAt)}`）和 `历史` 打开该任务历史 Drawer）。
  - 历史 Drawer：请求 `/api/system/job-runs?jobName=...&pageSize=50`，展示状态/开始时间/耗时/错误摘要，行展开看 `summary`。
- `runs` Tab 视图：受控 `Table` 调 `/api/system/job-runs` 带 `page/pageSize/jobName/status/triggerType`，上方筛选任务 `Select`、状态 `Select`、触发方式 `Select`（CRON/MANUAL）与查询按钮；列含触发人（`triggeredByName ?? "系统 cron"`）和 `errorMessage`。
- 修改 `app/(app)/admin/system/page.tsx`：import `Suspense` 与 `SystemOverviewClient`，将 `{/* SYSTEM_OVERVIEW_PLACEHOLDER... */}` 替换为 `<Suspense fallback={<div>加载中…</div>}><SystemOverviewClient /></Suspense>`。

- [ ] **Step 4: 运行测试、类型检查与 lint**

Run: `npx vitest run tests/unit/system/overview-format.test.ts && npx tsc --noEmit && npx eslint "app/(app)/admin/system"`
Expected: 全部通过。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/format-duration.ts app/\(app\)/admin/system tests/unit/system/overview-format.test.ts
git commit -m "feat(system): 系统概览健康卡片、告警横幅与定时任务执行前端落地"
~~~

### Task 8: AI 用量看板 Tab（`AiUsageOverviewTab`）

**Files:**
- Create: `lib/shared/ai-overview-range.ts`
- Create: `app/(app)/admin/ai-usage/_components/AiUsageOverviewTab.tsx`
- Test: `tests/unit/ai/overview-range.test.ts`

**Interfaces:**
- Consumes: `GET /api/admin/ai-usage`（Task 5 返回 `{ list, total, page, pageSize, summary, trend, byFeature, byUser, byModel, budget, partialDetailNote }`）、`GET /api/admin/ai-usage/export`、`lib/shared/ai-feature.ts`（Task 5 `AI_FEATURE_LABELS` / `aiFeatureLabel`）、`@ant-design/charts` 的 `Column`（动态 import 关闭 SSR）。
- Produces: `resolvePresetRange(preset: string, now?: Date): { from: Date; to: Date }` 与 `<AiUsageOverviewTab />`。

- [ ] **Step 1: 编写时间预设失败测试**

创建 `tests/unit/ai/overview-range.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { resolvePresetRange } from "@/lib/shared/ai-overview-range";

describe("AI 看板时间预设", () => {
  it("本月从东八区当月 1 号 0 点开始", () => {
    const now = new Date("2026-12-29T12:00:00+08:00");
    const r = resolvePresetRange("month", now);
    expect(r.from.toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(r.to.getTime()).toBe(now.getTime());
  });
  it("近7天起点在东八区某天的 0 点且距现在不超过 7 天", () => {
    const now = new Date("2026-12-29T12:00:00+08:00");
    const r = resolvePresetRange("7d", now);
    const diff = now.getTime() - r.from.getTime();
    expect(diff).toBeGreaterThan(5 * 86_400_000);
    expect(diff).toBeLessThanOrEqual(7 * 86_400_000);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败并实现 `ai-overview-range.ts`**

Run: `npx vitest run tests/unit/ai/overview-range.test.ts` → FAIL。然后创建 `lib/shared/ai-overview-range.ts`：

~~~ts
import { businessDateParts, businessDayStart } from "./business-date";

export type OverviewPreset = "today" | "7d" | "30d" | "month" | "6m" | "1y";

export function resolvePresetRange(preset: string, now = new Date()): { from: Date; to: Date } {
  const p = businessDateParts(now);
  if (preset === "today") return { from: businessDayStart(p.year, p.month, p.day), to: now };
  if (preset === "month") return { from: businessDayStart(p.year, p.month, 1), to: now };
  const daysBack = preset === "7d" ? 6 : preset === "30d" ? 29 : preset === "6m" ? 182 : 364;
  const base = new Date(now.getTime() - daysBack * 86_400_000);
  const bp = businessDateParts(base);
  return { from: businessDayStart(bp.year, bp.month, bp.day), to: now };
}
~~~

重跑测试确认 PASS。

- [ ] **Step 3: 实现 `AiUsageOverviewTab.tsx`（完整客户端组件）**

创建 `app/(app)/admin/ai-usage/_components/AiUsageOverviewTab.tsx`（`"use client"`）：
- 顶部图表动态加载（参照项目 `dashboard-charts.tsx` 写法）：`const ColumnChart = dynamic(() => import("@ant-design/charts").then((m) => m.Column), { ssr: false });`（import `dynamic` from `next/dynamic`）。参照 `app/(app)/statistics/performance/page.tsx` 的 `<Column ... />` props 写法对齐属性名。
- 类型定义：在前端声明 `DashboardResp`（含 `list: UsageRow[]`、`total`、`summary`（原 13 字段）、`trend: Array<{ date: string; callCount: number; successCount: number; cacheHitCount: number; costEstimate: number; tokens: number }>`、`byFeature/byUser/byModel` 数组（每项 `{ key, label, callCount, successRate, cacheHitRate, tokens, costEstimate, costShare, avgLatencyMs, helpfulCount, inaccurateCount }`）、`budget: { monthlyBudgetUsd: number | null; usedUsd: number; percent: number | null; mode: "WARN" | "BLOCK"; warnPercent: number; blockedCountThisMonth: number }`、`partialDetailNote: string | null`）。`UsageRow` 在现有类型基础上加可选 `task?: { id: string; status: string; kind: string; stage: string | null; entityType: string | null; entityId: string | null } | null`。
- 权限：`canExport` 由 `useSession()` 判断含 `AI_USAGE.EXPORT`。
- 筛选与分页状态：`preset`（默认 `"month"`）、`customRange`（`[Dayjs, Dayjs] | null`）、`feature`、`userKeyword`、`status`、`cacheHit`（`"true"|"false"`）、`feedback`、`page`（默认 1）、`pageSize`（默认 20）、`metric`（`cost|calls|tokens`）、`dim`（`feature|user|model`）、`detail`（`DashboardResp | null`）、`loading`、`selectedRow`（详情 Drawer 行对象）。
- 请求 `load()`：根据 `customRange` 或 `resolvePresetRange(preset)` 得 `from/to` 转 ISO，拼 `page/pageSize/feature/userKeyword/status/cacheHit/feedback/from/to` 请求 `GET /api/admin/ai-usage`；`j.code === 0` 时 `setDetail(j.data)` 否则 `message.error(j.message)`；`useEffect` 在筛选或页码变化时触发（改筛选条件时重置 `page=1`）。
- 渲染区块（从上到下，不套娃卡片）：
  1. **预算进度区**（`detail?.budget` 存在时）：标题行"本月 AI 预算（自然月累计）" + 模式 Tag（`BLOCK` 橙"硬拦截" / `WARN` 蓝"仅告警"）+ `blockedCountThisMonth` 拦截次数文案；设置了预算渲染 `<Progress percent={Math.min(100, budget.percent ?? 0)} strokeColor={budget.percent! >= 100 ? "#cf1322" : budget.percent! >= budget.warnPercent ? "#fa8c16" : "#1677ff"} format={() => \`\${budget.percent}%\`} />` 与金额说明，未设预算显示已用估算成本与"未设置预算上限"；当 `percent !== null && percent >= warnPercent` 显示黄/红 `<Alert showIcon />`（文案含当前模式影响说明及 `<Link href="/admin/ai-usage?tab=policy">前往 AI 策略调整</Link>`）。
  2. **筛选栏**（`Space wrap`）：预设 `Select`（本月/今天/近7天/近30天/近6个月/近1年）、自定义 `RangePicker`（`onChange` 设 `customRange` 并 `setPage(1)`）、功能 `Select`（`AI_FEATURE_LABELS` 转 options，allowClear showSearch）、操作人 `Input`、状态/缓存/反馈三个 `Select`（均 allowClear 中文标签）与 `重置`按钮；右侧 `导出明细` 按钮（`canExport` 显示，带当前筛选 URL 调 `downloadExcel` 并 catch 报错）。
  3. **6 个汇总卡**（`Row` + `Col xs={12} md={8} xl={4}` 单层 `Card size="small"`）：总调用、缓存命中率、Token 合计（`toLocaleString()`）、估算成本 USD（4 位小数）、失败数（含失败率说明）、平均耗时 ms（无数据显示 `—`）。
  4. **趋势图**：指标 `Segmented`（`cost` 估算成本 / `calls` 调用次数 / `tokens` Token 量）+ 非空时 `<ColumnChart data={trend} xField="date" yField={metric === "cost" ? "costEstimate" : metric === "calls" ? "callCount" : "tokens"} height={280} autoFit />`（空则 `Empty`）。
  5. **分摊表**：维度 `Segmented`（功能/操作人/模型）+ 紧凑 `Table`（列：名称、调用、成功率、缓存命中率、Token、成本、占比 `costShare%` 带细 Progress、平均耗时、反馈 `helpful/inaccurate`、操作`按此筛选`——点击把维度值同步到对应筛选 state 并 `setPage(1)` 重新加载看板与明细）。
  6. **明细表**：`partialDetailNote` 非空先显示黄色 Alert；受控分页 `Table`（`scroll={{ x: 1100 }}`、点击行打开详情）列：时间、功能中文、模型、操作人、Token、缓存 Tag、耗时、成本、状态 Tag（失败行包 Tooltip 显示 `errorMessage`）、反馈 Tag。
  7. **明细详情 Drawer**：`Descriptions` 展示全部元数据（时间、feature、model/requestedModel、prompt/completion/cacheHit/reasoning tokens、billedPages、costEstimate、latencyMs、requestId、反馈时间）+ `errorMessage` 完整可复制展示；`selectedRow.task` 存在时显示任务状态 Tag、类型中文与阶段，附 `<Link href="/admin/ai-usage?tab=tasks">前往任务队列</Link>` 及关联合同链接（`task.entityType === "Contract"` 时 `/contracts/${task.entityId}`）。

- [ ] **Step 4: 运行测试、类型检查与 lint**

Run: `npx vitest run tests/unit/ai/overview-range.test.ts && npx tsc --noEmit && npx eslint "app/(app)/admin/ai-usage"`
Expected: 全部通过。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/ai-overview-range.ts app/\(app\)/admin/ai-usage/_components/AiUsageOverviewTab.tsx tests/unit/ai/overview-range.test.ts
git commit -m "feat(ai): 实现 AI 用量看板趋势分摊、预算进度与明细追踪 Tab"
~~~

### Task 9: AI 任务队列 Tab、AI 策略 Tab 与页面三 Tab 容器

**Files:**
- Create: `app/(app)/admin/ai-usage/_components/AiTasksTab.tsx`
- Modify: `app/(app)/admin/ai-usage/page.tsx`（重写为三 Tab 容器）
- Test: `tests/unit/ai/task-status-label.test.ts`（状态/阶段文案映射纯函数测试）

**Interfaces:**
- Consumes: Task 6 的 `/api/admin/ai-tasks` 系列接口（`GET` 返回 `{ list, total, page, pageSize, counts }`、`POST /[id]/retry`、`POST /wake`）、Batch 3 的 `<ConfigScopePanel scope="ai" />`。
- Produces: `<AiTasksTab />` 与完整可用的 `/admin/ai-usage?tab=overview|tasks|policy` 页面。

- [ ] **Step 1: 编写任务状态展示纯函数测试**

创建 `lib/shared/ai-task-labels.ts` 前先写 `tests/unit/ai/task-status-label.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { aiTaskStatusMeta } from "@/lib/shared/ai-task-labels";

describe("AI 任务状态文案", () => {
  it("状态中文与颜色映射正确", () => {
    expect(aiTaskStatusMeta("PENDING")).toMatchObject({ text: expect.stringContaining("排队") });
    expect(aiTaskStatusMeta("FAILED").color).toBe("red");
    expect(aiTaskStatusMeta("SUCCEEDED").color).toBe("green");
  });
});
~~~

实现 `lib/shared/ai-task-labels.ts`：`aiTaskStatusMeta(status: string): { text: string; color: string }`（`PENDING` 蓝"排队中"（退避场景页面另判 `runAfter`）、`RUNNING` processing"执行中"、`SUCCEEDED` green"已成功"、`FAILED` red"已失败"，默认灰 status），并导出 `AI_TASK_KIND_LABELS = { CONTRACT_PREFILL: "合同预填", CONTRACT_REVIEW: "合同研判" }`。重跑测试 PASS。

- [ ] **Step 2: 实现 `AiTasksTab.tsx`（完整客户端组件）**

创建 `app/(app)/admin/ai-usage/_components/AiTasksTab.tsx`（`"use client"`）：
- 权限：`canUpdate = useSession` 含 `AI_USAGE.UPDATE`。
- 状态：`counts`（6 项统计）、`rows`、`total`、`loading`、`statusFilter`（默认空字符串全部）、`bucketFilter`（可选 `"pendingNow" | "pendingRetry"`）、`kindFilter`、`keyword`（合同号/标题关键词）、`page/pageSize`、`selectedRow`（详情 Drawer）。统计卡点击映射：点"立即待跑"设 `bucketFilter="pendingNow"` 并清空 `statusFilter`；点"退避待重试"设 `bucketFilter="pendingRetry"` 并清空 `statusFilter`；点"执行中"设 `statusFilter="RUNNING"` 清空 `bucketFilter`；点"疑似悬挂"设 `statusFilter="STALLED"` 清空 `bucketFilter`；点"今日成功"设 `statusFilter="SUCCEEDED"` 并把 `from` 设为今日零点；点"今日失败"设 `statusFilter="FAILED"` 且 `from` 今日零点（`load` 拼 query 时非空 `bucketFilter` 传 `bucket` 参数、非空 `statusFilter` 传 `status` 参数，手动切换筛选 Select 时清空 `bucketFilter`）。
- `load()`：拼 `page/pageSize/status/kind/keyword/from` 请求 `GET /api/admin/ai-tasks` 存 `{ list, total, counts }`；`useEffect` 挂载与筛选变化时加载；自动轮询：若 `counts.running > 0 || counts.pendingNow > 0` 每 4 秒静默 `load()`（不闪全屏 loading，设 `silent` 参数）。
- 顶部 6 个可点击统计卡（`Row` + `Col xs={8} md={4}` 每个 `<Card size="small" hoverable onClick={...}>`）：立即待跑 `pendingNow`、退避待重试 `pendingRetry`、执行中 `running`、疑似悬挂 `stalled`、今日成功 `succeededToday`、今日失败 `failedToday`。
- 工具栏（`Space wrap`）：类型 `Select`（合同预填/合同研判）、状态 `Select`（全部/PENDING/RUNNING/SUCCEEDED/FAILED/STALLED 中文标签）、关键词 `Input.Search`（搜合同号/标题）、`刷新` 按钮、右侧 `立即唤醒队列处理`（`canUpdate` 显示，Popconfirm 后调 `POST /api/admin/ai-tasks/wake`，按钮 `loading` 期间防重复点击，返回后 `message.success(\`已唤醒队列，本次启动处理 \${j.data.started} 个任务\`)` 并 `load()`）。
- 表格 `Table`（受控分页、`scroll={{ x: 1150 }}`、点击行打开详情 Drawer）列：
  - 类型（`AI_TASK_KIND_LABELS[kind] ?? kind` 蓝 Tag）
  - 状态与阶段（状态 Tag 用 `aiTaskStatusMeta(r.status)`；若 `r.isStalled` 额外加橙 Tag"疑似悬挂"；下方灰字小字 `stage ?? ""`）
  - 发起人（`userName` + 工号小字）
  - 关联对象（`r.contractNo ? <Link href={"/contracts/" + r.contractId}>{r.contractNo}</Link> : r.entityId ? "附件/对象 " + r.entityId.slice(-6) : "—"`）
  - 尝试次数（`attemptCount / maxAttempts`）
  - 下次运行（`formatDateTime(runAfter)`；若 `status === "PENDING" && new Date(runAfter) > new Date()` 下方显示灰字"退避等待后自动重试"）
  - 耗时（`formatDurationMs(r.durationMs)`）
  - 错误信息（`errorCode` 小 Tag + `errorMessage` `ellipsis` Tooltip）
  - 创建时间
  - 操作（仅 `r.status === "FAILED" && canUpdate` 显示 `<Popconfirm title="确认重新排队执行该失败任务？" onConfirm={(e) => { e?.stopPropagation(); retry(r.id); }}><Button size="small" type="link" onClick={(e) => e.stopPropagation()}>重试</Button></Popconfirm>`，注意阻止行点击冒泡）
  - `retry(id)` 调 `POST /api/admin/ai-tasks/[id]/retry`：成功 `message.success("已重新加入队列")` 并 `load()`，失败 `message.error(j.message)`。
- 详情 Drawer：展示该任务全部非敏感元数据（ID 可复制、kind、状态、阶段、尝试次数、maxAttempts、runAfter、startedAt、finishedAt、创建/更新时间、errorCode、完整 errorMessage、关联合同链接），明确不展示大段合同原文内容。

- [ ] **Step 3: 重写 `app/(app)/admin/ai-usage/page.tsx` 三 Tab 容器**

~~~tsx
"use client";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "antd";
import { useSession } from "next-auth/react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { AiUsageOverviewTab } from "./_components/AiUsageOverviewTab";
import { AiTasksTab } from "./_components/AiTasksTab";
import { ConfigScopePanel } from "@/components/system/config-scope-panel";

const VALID = new Set(["overview", "tasks", "policy"]);

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const perms = session?.user.permissions ?? [];
  const canRead = perms.some((p) => p.resource === "AI_USAGE" && p.actions.includes("READ"));
  const canUpdateAi = perms.some((p) => p.resource === "AI_USAGE" && p.actions.includes("UPDATE"));
  const raw = sp.get("tab") ?? "overview";
  const tab = VALID.has(raw) ? raw : "overview";

  if (session && !canRead) {
    return <Page><PageHeader title="AI 用量与任务" /><div style={{ color: "#cf1322" }}>无权限：当前账号没有查看 AI 用量与任务的权限，请联系管理员授权</div></Page>;
  }
  return (
    <Page>
      <PageHeader title="AI 用量与任务" subtitle="AI 成本与用量趋势、异步任务队列监控和在线运行策略" />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/ai-usage?tab=${k}`)}
        items={[
          { key: "overview", label: "用量看板", children: <AiUsageOverviewTab /> },
          { key: "tasks", label: "任务队列", children: <AiTasksTab /> },
          { key: "policy", label: "AI 策略", children: <ConfigScopePanel scope="ai" readOnly={!canUpdateAi} /> },
        ]}
      />
    </Page>
  );
}

export default function AiUsagePage() {
  return <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}><Inner /></Suspense>;
}
~~~

- [ ] **Step 4: 运行测试、类型检查与 lint**

Run: `npx vitest run tests/unit/ai/task-status-label.test.ts && npx tsc --noEmit && npx eslint "app/(app)/admin/ai-usage"`
Expected: 全部通过（注意检查 `policy` 里的模型单价表 `ConfigScopePanel` 在只读模式下隐藏保存/恢复按钮已在 Batch 3 `ConfigScopePanel` 实现）。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/ai-task-labels.ts app/\(app\)/admin/ai-usage tests/unit/ai/task-status-label.test.ts
git commit -m "feat(ai): 完成 AI 任务队列与策略 Tab 及三 Tab 页面整合"
~~~

---

### Task 10: 新增系统重构 E2E 与既有 E2E 回归修复

**Files:**
- Create: `tests/e2e/27-system-redesign.spec.ts`
- Modify: 所有因菜单/权限矩阵/页面结构变化受影响的既有 E2E（由 rg 与运行结果确定）

**Interfaces:**
- Consumes: Playwright `loginCookiesOnce(browser, employeeNo)`（`./_auth`），`prisma`（造测试前置数据与权限修改后恢复），dev 测试账号 `admin` / `sales` / `ops`（`npm run seed:dev-users` 已幂等建立；若本地库缺 dev 账号，运行命令前先执行 `npm run seed:dev-users`）。

- [ ] **Step 1: 编写 `tests/e2e/27-system-redesign.spec.ts`（完整 Playwright 代码）**

要求所有测试使用 `const cookies = await loginCookiesOnce(page.context().browser()!, 工号); await page.context().addCookies(cookies);` 登录（非登录专项不走密码表单避免触发限流），并在涉及改角色权限的用例里用 `try/finally` 恢复原 `Role.permissions` 快照且调用 `prisma.user.updateMany` 或直接恢复后确保缓存 ≤2s 失效（测试间 `waitForTimeout(2200)` 或重新登录拿新 cookie）。

测试文件包含以下完整用例（用 `test.describe` 分组，所有 `test` 串行 `workers: 1`）：

1. **`【系统】菜单结构、头像下拉更新日志与路由跳转`（桌面断言为主；窄屏 viewport 时先点移动端菜单抽屉按钮打开侧栏再断言——可参考 `responsive.spec.ts` 里打开移动菜单的 selector）**：
   - ADMIN 登录 → 若 `viewport.width < 768` 跳过菜单树点击断言（菜单在抽屉内，单独在移动端用例测页面可达），桌面展开【系统】（点击文本 `系统` 的 `.ant-menu-submenu-title`）断言可见菜单项依次为 `系统概览`、`字典与参数`、`审计日志`、`回收与归档`、`AI 用量与任务`（用 `page.locator('.ant-menu-submenu-open .ant-menu-item')` 过滤文本或逐个 `getByRole('menuitem', { name: ... })` 断言可见，且"消息归档"不在可见系统子菜单中）。
   - 直接 `page.goto("/admin")` → 断言最终 URL 匹配 `/admin/system`。
   - 点击右上角头像区域打开 Dropdown（定位 `header .ant-dropdown-trigger` 或 avatar 父元素），断言菜单里出现 `更新日志`，点击后 URL 为 `/releases`，页面标题含更新日志（或页面文本可见"更新日志"且不含"系统管理"面包屑）。
   - 在 `/releases` 页面点击`全部标为已读`按钮（若可见/未禁用），断言顶部未读提示消失，刷新后仍未读为 0。
   - 直接 `page.goto("/admin/messages")` 断言 URL 变为包含 `/admin/trash` 且 `tab=archive`。
2. **`非管理员默认看不到【系统】，授权 AI_USAGE.READ 后只见对应菜单`**：
   - 用 `prisma.role.findUnique({ where: { code: "SALES" } })` 保存原 permissions 快照。
   - 先用 `sales` 登录访问 `GET /api/admin/ai-usage`（`page.request.get`）断言返回 403。
   - 在 DB 里给 SALES 角色 permissions 追加 `{ resource: "AI_USAGE", actions: ["READ"] }`（测试结束 `finally` 恢复原 JSON 快照），等待 2.2 秒缓存 TTL 后重新用 `sales` 登录（重新 `loginCookiesOnce`）→ 访问 `/admin/ai-usage` 断言页面加载"用量看板" Tab 且 `/api/admin/ai-usage` 请求 200；同时访问 `/admin/trash` 调 `page.request.get("/api/admin/trash")` 断言 403。
3. **`五个系统子页面冒烟与移动端无横向溢出`**（本文件三个 project `chromium`、`ipad-portrait`、`iphone-13` 都会跑，用例内部自适应）：
   - ADMIN 登录后依次 `page.goto` 访问 `/admin/system`、`/admin/dictionaries`、`/admin/operation-logs?tab=security`、`/admin/operation-logs?tab=retention`、`/admin/trash?tab=business`、`/admin/ai-usage?tab=overview`、`/admin/ai-usage?tab=tasks`：
     - 每个页面断言主标题 `h1` / 页面标题文本可见（用 `page.locator("body")` 含对应标题文字），无 Next.js 报错红屏文本（断言 `body` 不含"Application error"和"Internal Server Error"）。
     - 断言 `await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)` 为 true（确保移动端页面级不横向溢出，表格自身 `scroll` 容器在内部滚动不影响页面级 `documentElement.scrollWidth`）。
   - 在 `/admin/trash?tab=business` 断言业务类型筛选存在且不含"发票"/"回款"选项文案（点击类型 Select 后下拉列表只出现客户/合同/附件/公告）。
   - 在 `/admin/system` 桌面视口断言健康卡（"数据库"/"MinIO"/"应用"字样）和任务表至少显示"合同"相关任务行，若有`立即执行`可用按钮挑一个轻量任务（如 `ai-task-worker` 或 `message-archive` 行）点击并处理确认框（若有 Popconfirm 点"确定"），等待出现成功或失败结果反馈（不强制断言业务结果 SUCCESS，因为空库任务也可能正常 SUCCESS——断言出现消息提示且该行状态列不再是加载占位）。

- [ ] **Step 2: 排查并修复既有 E2E 因菜单变更受影响的断言**

执行：`rg -n '消息归档|更新日志|数据字典|/admin/messages|系统管理' tests/e2e -g '*.spec.ts'` 与 `rg -n '角色权限|permission-matrix' tests/e2e -g '*.spec.ts'`。
- 若有 E2E 通过【系统】点击"更新日志"：改为通过右上角头像下拉点击"更新日志"。
- 若有 E2E 从【系统】点击"数据字典"：新菜单名是"字典与参数"（URL 仍为 `/admin/dictionaries` 不变，直接 goto URL 或点新菜单名）。
- 若有权限矩阵 E2E 断言行数或勾选对账中心：检查新矩阵包含"对账中心"和 4 个新系统资源，按实际新 UI 对齐（不改业务预期）。

- [ ] **Step 3: 本地启动/复用 dev server 跑新 E2E（桌面项目先跑通，再跑 iPad/手机）**

先确保 dev 账号存在：`npm run seed:dev-users`（幂等 upsert 5 个 dev 账号，不破坏业务数据；若本地库尚未 seed 过基础角色则先 `npm run seed`——先运行 `npm run seed:dev-users`，若报缺 Role 再跑 `npm run seed`）。

运行命令（Playwright config 会自动 `npm run dev` 或复用已起的 3000 端口服务）：
~~~bash
npx playwright test --project=chromium tests/e2e/27-system-redesign.spec.ts
npx playwright test --project=ipad-portrait tests/e2e/27-system-redesign.spec.ts
npx playwright test --project=iphone-13 tests/e2e/27-system-redesign.spec.ts
~~~
Expected: 三个 project 全部 PASS。若因 `channel: "chrome"` 本机未装 Chrome 导致 browser launch 失败，如实记录并在安装 Chrome 的环境跑；不要用跳过测试来伪造通过。若有选择器因文案微调失败，修正选择器使其稳健（用 `getByRole` / 明确 URL 断言，不用脆弱的长 CSS 链）。跑完后把因本次修复涉及的核心回归 E2E（操作日志导出/回收相关，如 `tests/e2e` 中搜索回收站与操作日志的既有 spec）也跑一遍 `--project=chromium` 确认无回归。

- [ ] **Step 4: Commit**

~~~bash
git add tests/e2e
git commit -m "test(e2e): 新增系统菜单重构三端 E2E 并回归既有断言"
~~~

### Task 11: 全量验证、文档与 CHANGELOG、`v0.30.0` 发版与生产部署闭环

**Files:**
- Modify: `CHANGELOG.md`、`README.md`、`AGENTS.md`
- Modify: `docs/` 下涉及现行系统菜单/回收站/日志保留/权限矩阵的现行文档（以 rg 检索结果为准，不改 `docs/history/` 与历史复盘档案）
- Modify: `package.json` 与 `package-lock.json`（由 `npm version minor` 自动修改，不手工改版本号）

**Interfaces:**
- Consumes: Batch 1～6 全部实现与测试通过结果。
- Produces: `v0.30.0` release commit 与 git tag（推送远端），生产环境部署到 `v0.30.0` 且 `AppRelease` 有自动生成的 `v0.30.0` 更新日志。

- [ ] **Step 1: 全量基础验证与生产构建冒烟（缺一不可，红了必须先修再发）**

Run:
~~~bash
npm run typecheck
npm run lint
npm test
SKIP_ENV_VALIDATION=1 npm run build
~~~
Expected: 4 个命令全部退出码 0（typecheck 0 error、eslint 通过、Vitest 全绿、生产 build 成功无类型/编译错误）。确认 Task 10 的三端新 E2E 和受影响旧 E2E 已通过；若此步修复了代码，必须重新跑相关测试与 `SKIP_ENV_VALIDATION=1 npm run build` 直至全绿。

- [ ] **Step 2: 检索并更新受影响文档**

先检索现行文档中的过时描述：
~~~bash
rg -n "消息归档|/admin/messages|数据字典|系统管理.*回收站|回收站.*恢复|保留 5 年|audit-cleanup|0\.28\.3|0\.29\.0" README.md AGENTS.md docs/user docs/ops docs/architecture CHANGELOG.md -g '*.md'
~~~
对现行文档（如 `docs/user/USER_MANUAL.md`、`docs/ops/deploy-current.md`、`docs/architecture/DESIGN-v3.md`）做最小必要同步：
- 【系统】菜单新 5 子菜单名称与路径说明；更新日志移至右上角头像下拉 `/releases`；旧 `/admin/messages` 自动跳 `/admin/trash?tab=archive`。
- 在线参数白名单可在【系统 → 字典与参数 → 业务参数】与 AI 策略/留存治理页修改（DB > env > 默认三级回退，恢复默认回退 env）；字典新增引用计数、停用中文保留、导入导出；回收站不再显示发票/回款类型（发票走作废/红冲），支持连带附件/草稿恢复与信用代码释放。
- 操作日志保留年限默认 5 年可在 3～10 年调整；超期日志先压缩上传 MinIO `audit-archive/` 再删库；服务器 `/etc/cron.d/qt-jobs` 无需手工替换（旧 `audit-cleanup.sh` 已改为 curl 调应用接口）；定时任务每次执行落 `JobRun` 可在系统概览查看。

- [ ] **Step 3: 生成并润色 CHANGELOG、更新 README / AGENTS 版本号**

1. 运行 `npm run changelog:draft`（默认从上一 release tag `v0.29.0` 到 HEAD 汇总 commits）查看草稿。
2. 在 `CHANGELOG.md` 的 `## v0.29.0(...)` 上方插入新版本段落，标题与概述风格对齐 v0.29.0：
   - 标题：`## v0.30.0(<实际日期 YYYY-MM-DD>)【系统】菜单重构：参数在线治理、任务调度可视与数据生命周期闭环`
   - 概述段必须显式写明 **DB schema 变化**："DB schema 有变化：新增 1 个迁移 `<实际迁移目录名>_system_menu_redesign`；新建 `SystemConfig`、`JobRun`、`AiUsageDailyStat`、`ArchiveBatch` 四表且迁移均显式 `GRANT ALL ... TO qt_app`；`Customer.unifiedSocialCreditCode` 改为仅约束未软删行的部分唯一索引；迁移幂等补齐 `Role.permissions` 中 ADMIN 的新权限并订正历史登录失败审计 `status`；不改写任何已提交迁移或历史 `MessageType` 枚举。"
   - `### 变更` 下列出条目（每条以 `**feat(xxx)**` / `**fix(xxx)**` 开头）：`feat(system)` 系统概览与任务调度、`feat(config)` 参数在线免重启与 AI 日/月预算、`feat(dictionary)` 字典三组分类与引用保护/导入导出/label 修复、`feat(trash)` 回收与归档合并及安全恢复/信用代码释放/附件级联软删、`feat(audit)` 安全审计解锁与日志先归档后删、`feat(ai)` 日聚合长期趋势与队列重试唤醒、`fix(roles)` 权限矩阵丢 `RECONCILIATION` 修复与矩阵补全、`fix(release)` 更新日志自动标记已读与阅读统计、`chore(ops)` `audit-cleanup.sh` 与 `backup.sh` 改造。
3. 更新 `README.md`：第 9 行 badge `release-v0.29.0` → `release-v0.30.0`；第 14 行 `当前版本: v0.29.0` → `v0.30.0`（日期同步）；在最近更新小节顶部插入 `### v0.30.0(...)` 摘要（3～5 行要点）。
4. 更新 `AGENTS.md` 中 `当前 base 与 README 同步在 \`0.28.3\`` 为 `0.30.0`。
5. Commit 文档与 CHANGELOG：
~~~bash
git add CHANGELOG.md README.md AGENTS.md docs
git commit -m "docs(release): 更新 v0.30.0 CHANGELOG 与系统菜单相关文档"
~~~

- [ ] **Step 4: 用 `npm version` 正式发版并推送（绝不 force push）**

先确认工作树干净：`git status --short`（若有未提交文件先确认归属并提交，不遗留脏文件进 npm version）。
执行：
~~~bash
npm version minor -m "chore(release): bump to v%s"
node -p "require('./package.json').version"
git tag --list v0.30.0
~~~
Expected: 打印 `0.30.0`；`git log -1 --oneline` 为 `chore(release): bump to v0.30.0`；tag `v0.30.0` 存在（npm 默认生成 tag `v0.30.0`）。

推送远端 main 与 tag：
~~~bash
git push origin main --follow-tags
~~~
若提示远端有新提交被拒绝（non-fast-forward）：先 `git pull --rebase origin main`，解决冲突后重跑 `npm run typecheck && npm test`，再 `git push origin main --follow-tags`（绝不使用 `--force`）。
CI 兜底核查：若本机有 `gh` 且已登录，执行 `gh run list --branch main --limit 3` 与 `gh run watch <run-id>` 观察 push 触发的 GitHub Actions CI 两路（lint/typecheck/vitest 与生产 build 冒烟）通过；若 CI 红了，先修复重推再部署。若 `gh` 不可用，如实说明并在部署日志 smoke 环节把关。

- [ ] **Step 5: 触发生产部署并持续跟踪至完成**

在本地 Mac 仓库根目录执行（脚本会自动读取 `.deploy-target` 与默认 SSH 密钥路径，用 tmux 在远端跑 `deploy.sh` 并向本地 stream 日志）：
~~~bash
./scripts/prod/remote-deploy.sh
~~~
执行要点：
- 远端完整 `native build` 可能需要数分钟——本地运行该命令时设置足够长的命令超时并定期轮询（不要 30 秒没输出就杀掉重开导致并发部署！）。若本地网络断开 ssh 退出但脚本提示远端 tmux 仍在运行，按提示用 ssh 连接服务器查看 `/var/log/qt-deploy.log` 尾部或 `tmux ls` / `tmux attach` 等待结束，**绝不在上一次部署尚未结束时重复触发第二次部署**。
- 观察日志依次包含：`git pull`、native build 成功、`prisma migrate deploy` 成功应用 `<新迁移名>_system_menu_redesign`、`release:publish`（自动写入 `v0.30.0` 更新日志）、`systemctl restart qt-app.service`、`smoke` 冒烟通过、cron 健康检查。若中途失败，先按日志排障修复再按闭环重发（新 patch 版本）或按运维手册处理；紧急故障时参考 `bash scripts/prod/rollback.sh`（在服务器上操作前向用户说明）。

- [ ] **Step 6: 线上验证（全部通过后向用户汇报闭环完成）**

部署成功后在生产环境逐项核对：
1. 页面左上角/右上角或登录页版本 chip 显示以 `0.30.0+` 开头的版本号（由 `computeAppVersion` 派生）。
2. 管理员登录：侧栏【系统】恰为 `系统概览 / 字典与参数 / 审计日志 / 回收与归档 / AI 用量与任务` 5 项；点击头像下拉可见 `更新日志` 且列表中存在自动生成的 `v0.30.0` 记录。
3. 系统概览：数据库、MinIO 探针显示正常；手动执行一个轻量任务（如 `ai-task-worker`）返回成功结果，运行记录 Tab 能看到该条 `JobRun`。
4. 字典与参数：左侧出现可维护 5 项 / 系统只读 10 项 / 历史归档 2 项；在业务参数里改一个非关键阈值（如提醒冷却天数改一个值再恢复默认）确认保存与"恢复默认"成功，服务不重启进程（`pid` 不变，`uptime` 不归零）。
5. 回收与归档：三个 Tab 正常，业务回收站筛选只有客户/合同/附件/公告；旧链接 `/admin/messages` 自动跳转。
6. 审计日志与 AI 用量：安全审计与留存治理 Tab 加载正常；AI 用量看板显示本月预算进度与趋势图。
7. 普通员工（非 ADMIN 且未授新权限）账号：侧栏不显示【系统】；从头像下拉能打开更新日志；客户/合同表单行业与服务类型下拉正常显示中文 label。
8. 定时任务 cron 链路落库验证（只读查询）：在服务器上执行只读 SQL（用 `.env` 中 `DATABASE_URL` 或 docker exec 只读查询，绝不修改生产数据）：
   ~~~bash
   docker exec qt-postgres psql -U qitai -d qt_biz -c "SELECT \"jobName\", \"status\", \"startedAt\", \"durationMs\" FROM \"JobRun\" WHERE \"triggerType\" = 'CRON' ORDER BY \"startedAt\" DESC LIMIT 5;"
   ~~~
   （若下一整点还没到，上一条 cron 记录可能尚未产生：手动触发的 `MANUAL` 记录应已存在，隔一个整点后再查确认出现 `triggerType='CRON'` 的新记录；生产 DB 用户名以服务器实际 `.env` 为准，不用假设值硬查——可改用 `cd /opt/qt && set -a && . ./.env && set +a && npx prisma db execute` 不适用 SELECT，改用 `node -e` 通过项目 `prisma` 客户端只读查询 `prisma.jobRun.findMany({ where: { triggerType: "CRON" }, orderBy: { startedAt: "desc" }, take: 5 })` 最稳妥，不依赖 psql 用户名！）

全部核对通过后，整理汇报：新菜单 5 模块功能变化、修复的历史隐藏问题清单、版本号 `v0.30.0`、已跑验证命令与结果、线上部署与验证结果。

