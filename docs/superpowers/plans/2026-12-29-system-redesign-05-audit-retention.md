# 系统菜单重构 Batch 5（审计日志与留存治理） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复登录失败审计误标成功问题，扩展操作日志场景/请求链路过滤；新增安全审计和留存治理（保留年限 3～10 年在线可调、MinIO 先归档校验后删库、`ArchiveBatch` 记录与代理下载审计），并将旧服务器清理脚本改为 curl 调应用接口。

**Architecture:** 安全审计聚合放在新文件 `server/services/admin/security-audit.ts`；日志归档放在 `server/services/system/archive.ts`，作为 `JOB_REGISTRY` 的 `audit-log-archive` 任务执行（run-all 24h 节流、页面手动强跑、crontab 月任务 curl 强跑三条入口共用）。下载通过 route 从 S3 `GetObjectCommand` 流式代理返回。

**Tech Stack:** Next.js 16、Prisma 7、`@aws-sdk/client-s3`、Node `node:zlib` / `node:crypto` / `node:stream`、Ant Design 6、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**前置条件:** Batch 1 完成（`ArchiveBatch`、`JobRun`、`executeJob`、`JOB_DEFINITIONS`、`getConfig` 可用；历史 `LOGIN_FAIL` 已订正为 FAILURE）。Batch 3 完成更佳（提供 `ConfigScopePanel` 供留存年限设置复用）。

## Global Constraints

- TypeScript；2 空格缩进、单引号；`noUncheckedIndexedAccess`。
- 审计：`audit()` 的 `diff` 落库为 `{ before, after }`；`login-audit.ts` 直接 `prisma.operationLog.create`，其 `diff` 保持原有 `{ action, employeeNo, reason }` 形状不改。
- 权限：操作日志沿用 `OPERATION_LOG`（`READ` / `UPDATE` / `EXPORT`）；禁止新增 `roleCode === "ADMIN"` 硬编码。归档包下载权限为 `OPERATION_LOG.EXPORT`。
- **数据安全铁律**：日志归档严格按"读取 → gzip 压缩 → `PutObject` → `HeadObject` 校验 ContentLength → 写 `ArchiveBatch` → 只按已导出确切 `id` 列表分块 `deleteMany` → 写审计"顺序执行；前置任一步失败绝不执行 `deleteMany`；禁止用 `at < cutoff` 无 id 边界直接删库。
- `CRON_SECRET` 仅从环境变量读取，不打印到日志。
- 每个 Task 独立 commit，不 bump 版本、不部署；收束跑 `npm run typecheck` + `npm run lint` + `npm test`。

---

### Task 1: 登录失败审计写 FAILURE + `buildOperationLogWhere` 条件扩展

**Files:**
- Modify: `server/auth/login-audit.ts`
- Modify: `server/services/admin/operation-log.ts`
- Modify: `app/api/operation-logs/route.ts`
- Modify: `app/api/operation-logs/export/route.ts`
- Test: `tests/unit/server/operation-log-where.test.ts`（扩展原有文件）与 `tests/unit/server/login-audit-status.test.ts`

**Interfaces:**
- Consumes: 现有 `buildOperationLogWhere`（原返回平铺对象；先读 `tests/unit/server/operation-log-where.test.ts` 同步更新原断言为 `AND` 结构）。
- Produces:
  - `OperationLogQuery` 新增可选 `requestId?: string`、`preset?: OperationLogPreset`、`dictCategory?: string`；导出 `OperationLogPreset = "all" | "failure" | "auth" | "delete" | "role" | "dict"`。
  - `buildOperationLogWhere` 返回 `{ AND: Prisma.OperationLogWhereInput[] }`（空条件返回 `{}`）。
  - `writeLoginAudit` 对 `LOGIN_FAIL` / `LOGIN_LOCKED` / `LOGIN_RATE_LIMITED` / `PASSWORD_RESET_INVALID` 写 `status: "FAILURE"`，其余写 `"SUCCESS"`。

- [ ] **Step 1: 编写失败测试**

先执行 `cat tests/unit/server/operation-log-where.test.ts` 并调整原有断言适配 `w.AND` 数组结构。新建 `tests/unit/server/login-audit-status.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/server/db/prisma", () => ({ prisma: { operationLog: { create: createMock } } }));

import { writeLoginAudit } from "@/server/auth/login-audit";

describe("login-audit status", () => {
  beforeEach(() => createMock.mockClear());
  it("失败类写 FAILURE，成功类写 SUCCESS", async () => {
    for (const action of ["LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED", "PASSWORD_RESET_INVALID"] as const) {
      await writeLoginAudit({ action, employeeNo: "E001" });
      expect(createMock.mock.calls.at(-1)?.[0].data.status).toBe("FAILURE");
    }
    for (const action of ["LOGIN_SUCCESS", "PASSWORD_CHANGED", "PASSWORD_RESET_CONSUMED"] as const) {
      await writeLoginAudit({ action, employeeNo: "E001" });
      expect(createMock.mock.calls.at(-1)?.[0].data.status).toBe("SUCCESS");
    }
  });
});
```

在 `tests/unit/server/operation-log-where.test.ts` 追加：

```ts
  it("支持 requestId 与 dictCategory（路径在 after.category）", () => {
    const w = buildOperationLogWhere({ requestId: "req-1", dictCategory: "SERVICE_TYPE" });
    expect(w.AND).toEqual(expect.arrayContaining([
      { requestId: "req-1" },
      { entity: "Dictionary" },
      { diff: { path: ["after", "category"], equals: "SERVICE_TYPE" } },
    ]));
  });
  it("preset 与 keyword 的 OR 在 AND 下互不覆盖且 keyword 含 ip", () => {
    const w = buildOperationLogWhere({ preset: "role", keyword: "10.0" });
    expect(w.AND).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: expect.objectContaining({ in: expect.arrayContaining(["ROLE_UPDATE"]) }) }),
      expect.objectContaining({ OR: expect.arrayContaining([{ ip: { contains: "10.0", mode: "insensitive" } }]) }),
    ]));
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/login-audit-status.test.ts tests/unit/server/operation-log-where.test.ts`
Expected: 新增用例 FAIL。

- [ ] **Step 3: 实现代码**

1. `login-audit.ts` 的 `status` 改为：

```ts
status: ["LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED", "PASSWORD_RESET_INVALID"].includes(input.action) ? "FAILURE" : "SUCCESS",
```

2. `operation-log.ts` 导出 `OperationLogPreset` 类型、在 `OperationLogQuery` 加上述 3 个可选字段，并把 `buildOperationLogWhere` 替换为（若 Batch 3 已加过 `dictCategory` 平铺 AND 项，整体替换以下函数自动覆盖兼容）：

```ts
const DELETE_PRESET_ACTIONS = ["CUSTOMER_SOFT_DELETE", "CONTRACT_SOFT_DELETE", "ATTACHMENT_SOFT_DELETE", "ANNOUNCEMENT_DELETE", "USER_DELETE", "TRASH_RESTORE", "INVOICE_VOID", "INVOICE_RED_FLUSH"];
const ROLE_PRESET_ACTIONS = ["ROLE_UPDATE", "ROLE_DELETE", "USER_CREATE", "USER_UPDATE", "USER_DELETE", "USER_RESET_PASSWORD", "USER_TOGGLE_STATUS", "USER_KICK_SESSIONS"];

export function buildOperationLogWhere(p: Omit<OperationLogQuery, "page" | "pageSize">): Prisma.OperationLogWhereInput {
  const and: Prisma.OperationLogWhereInput[] = [];
  if (p.preset === "failure") and.push({ status: "FAILURE" });
  if (p.preset === "auth") and.push({ entity: "Auth" });
  if (p.preset === "delete") and.push({ action: { in: DELETE_PRESET_ACTIONS } });
  if (p.preset === "role") and.push({ action: { in: ROLE_PRESET_ACTIONS } });
  if (p.preset === "dict") and.push({ entity: "Dictionary" });
  if (p.entity) and.push({ entity: p.entity });
  if (p.action) and.push({ action: p.action });
  if (p.actorId) and.push({ actorId: p.actorId });
  if (p.entityId) and.push({ entityId: p.entityId });
  if (p.ip) and.push({ ip: { contains: p.ip } });
  if (p.requestId) and.push({ requestId: p.requestId });
  if (p.status) and.push({ status: p.status });
  if (p.dictCategory) and.push({ entity: "Dictionary" }, { diff: { path: ["after", "category"], equals: p.dictCategory } });
  if (p.keyword) {
    const c = { contains: p.keyword, mode: "insensitive" as const };
    and.push({ OR: [{ entityId: c }, { path: c }, { requestId: c }, { errorMessage: c }, { ip: c }] });
  }
  if (p.from || p.to) and.push({ at: { ...(p.from ? { gte: p.from } : {}), ...(p.to ? { lte: p.to } : {}) } });
  return and.length > 0 ? { AND: and } : {};
}
```

3. **同步修正 `listOperationLogs` 的 keyword 可读名合并（关键防 bug）**：原代码（约 297-304 行）写 `where.OR = [...or, ...extra]`，若 `buildOperationLogWhere` 改成 `{ AND }` 结构而这里仍挂顶层 `where.OR`，会把"字段命中"和"可读名命中"变成 AND 关系导致搜索不到结果。把该段完整替换为（把 extra 并入 `where.AND` 中 keyword 对应的那一项 `OR` 里）：

```ts
  if (p.keyword) {
    const extra = await resolveDisplayMatchConditions(p.keyword);
    if (extra.length > 0) {
      const andArr: Prisma.OperationLogWhereInput[] = Array.isArray(where.AND)
        ? [...(where.AND as Prisma.OperationLogWhereInput[])]
        : [];
      const idx = andArr.findIndex((c) => c && typeof c === "object" && "OR" in c && Array.isArray((c as { OR?: unknown }).OR));
      if (idx >= 0) {
        const target = andArr[idx] as { OR: Prisma.OperationLogWhereInput[] };
        andArr[idx] = { OR: [...target.OR, ...extra] };
      } else {
        andArr.push({ OR: extra });
      }
      where.AND = andArr;
      delete (where as Record<string, unknown>).OR;
    }
  }
```

4. `app/api/operation-logs/route.ts` 和 `export/route.ts` 的 zod `query` 均加上 `requestId`、`preset`、`dictCategory`（若 Batch 3 已加 `dictCategory` 保留不重复）：

```ts
  requestId: z.string().trim().min(1).max(100).optional(),
  preset: z.enum(["all", "failure", "auth", "delete", "role", "dict"]).optional(),
  dictCategory: z.string().trim().min(1).max(60).optional(),
```

并确保 `export/route.ts` 把这三个字段也传给 `listOperationLogs`（读 `export/route.ts` 中 `listOperationLogs(user, { ... })` 调用处，把 `preset: p.preset, requestId: p.requestId, dictCategory: p.dictCategory` 加进参数对象）。

5. **同步更新 Batch 3 写的字典 where 测试**：打开 `tests/unit/dictionary/dict-where.test.ts`，原断言含 `expect(w.action).toBe("DICTIONARY_UPDATE")` 是平铺结构写法，本任务改为 `AND` 结构后会失败——把它改为 `expect(w.AND).toEqual(expect.arrayContaining([{ action: "DICTIONARY_UPDATE" }]))`（保留 `w.AND` 含 `diff.path` 数组那部分断言不变）。同时检查 `tests/api/operation-logs-export.test.ts` 导出参数透传不受影响。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/server/login-audit-status.test.ts tests/unit/server/operation-log-where.test.ts tests/api/operation-logs.test.ts tests/api/operation-logs-export.test.ts`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/auth/login-audit.ts server/services/admin/operation-log.ts app/api/operation-logs/route.ts app/api/operation-logs/export/route.ts tests/unit/server/operation-log-where.test.ts tests/unit/server/login-audit-status.test.ts
git commit -m "fix(audit): 登录失败审计状态订正并扩展日志过滤条件"
```

---

### Task 2: 安全审计 service 与 API（统计、排行、锁定账号与一键解锁）

**Files:**
- Create: `server/services/admin/security-audit.ts`
- Create: `app/api/operation-logs/security-summary/route.ts`
- Create: `app/api/operation-logs/security-unlock/route.ts`
- Test: `tests/unit/server/security-audit.test.ts`

**Interfaces:**
- Consumes: `prisma.operationLog`（`groupBy` / `findMany`）、`prisma.user`（`findMany` / `findFirst`）、`clearUserFails` 与 `clearIpFails`（`@/server/auth/login-rate-limit`）、`audit`。
- Produces:
  - `getSecuritySummary(user: SessionUser, params: { from: Date; to: Date }): Promise<SecuritySummary>`（`OPERATION_LOG.READ`）。
  - `unlockAccount(user: SessionUser, params: { userId: string; clearIpLimit?: boolean }): Promise<{ unlocked: true }>`（`OPERATION_LOG.UPDATE`）。
  - `SecuritySummary`：
    - `stats: { loginSuccess: number; loginFail: number; loginLocked: number; rateLimited: number }`
    - `topEmployees: Array<{ employeeNo: string; userName: string | null; failCount: number; ipCount: number; lastAt: string }>`（Top 20）
    - `topIps: Array<{ ip: string; failCount: number; employeeCount: number; firstAt: string; lastAt: string; multiAccountSuspect: boolean }>`（Top 20）
    - `lockedUsers: Array<{ userId: string; employeeNo: string; name: string; roleName: string; departmentName: string | null; failedLoginCount: number; lockedUntil: string; remainingMinutes: number; lastFailIp: string | null }>`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/security-audit.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(async () => [] as Array<{ action?: string; _count: { _all: number } }>),
  logFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  logFindFirst: vi.fn(async () => ({ ip: "1.2.3.4" }) as { ip: string } | null),
  userFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  userFindFirst: vi.fn(async () => ({ id: "u-target", employeeNo: "E009" }) as { id: string; employeeNo: string } | null),
  audit: vi.fn(async () => ({})),
  clearUserFails: vi.fn(async () => {}),
  clearIpFails: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    operationLog: { groupBy: mocks.groupBy, findMany: mocks.logFindMany, findFirst: mocks.logFindFirst },
    user: { findMany: mocks.userFindMany, findFirst: mocks.userFindFirst },
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/auth/login-rate-limit", () => ({ clearUserFails: mocks.clearUserFails, clearIpFails: mocks.clearIpFails }));

import { getSecuritySummary, unlockAccount } from "@/server/services/admin/security-audit";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;
const SALES = { id: "s-1", roleCode: "SALES" } as unknown as SessionUser;

describe("安全审计与账号解锁", () => {
  beforeEach(() => { _resetRuntimePermissionsForTests(); vi.clearAllMocks(); });

  it("统计卡片按 4 类 action 聚合，SALES 无权限 403", async () => {
    mocks.groupBy.mockResolvedValueOnce([
      { action: "LOGIN_SUCCESS", _count: { _all: 10 } },
      { action: "LOGIN_FAIL", _count: { _all: 4 } },
      { action: "LOGIN_LOCKED", _count: { _all: 2 } },
      { action: "LOGIN_RATE_LIMITED", _count: { _all: 1 } },
    ]);
    const r = await getSecuritySummary(ADMIN, { from: new Date("2026-12-22T00:00:00Z"), to: new Date("2026-12-29T00:00:00Z") });
    expect(r.stats).toEqual({ loginSuccess: 10, loginFail: 4, loginLocked: 2, rateLimited: 1 });
    await expect(getSecuritySummary(SALES, { from: new Date(), to: new Date() })).rejects.toMatchObject({ status: 403 });
  });

  it("unlockAccount 清理用户锁定与最近失败 IP 限速并写审计", async () => {
    await unlockAccount(ADMIN, { userId: "u-target", clearIpLimit: true });
    expect(mocks.clearUserFails).toHaveBeenCalledWith("u-target");
    expect(mocks.clearIpFails).toHaveBeenCalledWith("1.2.3.4");
    expect(mocks.audit).toHaveBeenCalled();
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/security-audit.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `security-audit.ts` 与两个路由**

1. 创建 `server/services/admin/security-audit.ts`：
   - `getSecuritySummary` 先 `requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ)`，然后：
     - `stats`：一次 `prisma.operationLog.groupBy({ by: ["action"], where: { entity: "Auth", action: { in: ["LOGIN_SUCCESS", "LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED"] }, at: range }, _count: { _all: true } })` 汇总 4 字段。
     - 失败明细聚合：`prisma.operationLog.findMany({ where: { entity: "Auth", action: { in: ["LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED"] }, at: range }, select: { entityId: true, ip: true, at: true }, orderBy: { at: "desc" }, take: 20000 })`；在 JS 中按 `entityId || "anonymous"` 聚合 `{ failCount, ipSet, lastAt }` 和按 `ip || "未知来源"` 聚合 `{ failCount, empSet, firstAt, lastAt }`（按 `failCount` 降序各取前 20；`multiAccountSuspect = empSet.size >= 3`；IP 行的 `lastAt` 取 ISO 字符串）。
     - 补工号姓名：对 Top 20 工号（排除 `anonymous`）`user.findMany({ where: { employeeNo: { in: codes } }, select: { employeeNo: true, name: true } })` 填 `userName`（无则 null）。
     - `lockedUsers`：`user.findMany({ where: { lockedUntil: { gt: new Date() }, deletedAt: null }, select: { id: true, employeeNo: true, name: true, failedLoginCount: true, lockedUntil: true, role: { select: { name: true } }, department: { select: { name: true } } } })`；若非空，用一次 `operationLog.findMany({ where: { entity: "Auth", action: "LOGIN_FAIL", entityId: { in: 工号列表 } }, orderBy: { at: "desc" }, select: { entityId: true, ip: true }, take: 2000 })` 按工号取首条非空 `ip` 填入 `lastFailIp`；`remainingMinutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60000))`。
   - `unlockAccount`：先 `requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.UPDATE)`；`prisma.user.findFirst({ where: { id: params.userId } })` 无则抛 404；`ip` 取 `params.clearIpLimit !== false` 时调 `prisma.operationLog.findFirst({ where: { entity: "Auth", action: { in: ["LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED"] }, OR: [{ entityId: target.employeeNo }, { actorId: target.id }] }, orderBy: { at: "desc" }, select: { ip: true } })` 的 `ip`；然后 `await clearUserFails(target.id)`，若 `ip` 非空 `clearIpFails(ip)`；写 `audit(prisma, { actorId: user.id, action: "ACCOUNT_UNLOCK", entity: "User", entityId: target.id, before: { status: "locked_or_requested" }, after: { unlockedByAdmin: true, clearedIp: ip ?? null } })`；返回 `{ unlocked: true }`。

2. 创建两个路由（均 `runWithRequestContext` 薄壳）：
   - `security-summary/route.ts`：`GET` zod `from`/`to`（可选 ISO datetime 字符串，缺省 `to = now`、`from = now - 7天`）→ `ok(await getSecuritySummary(user, { from, to }))`。
   - `security-unlock/route.ts`：`POST` zod `z.object({ userId: z.string().min(1), clearIpLimit: z.boolean().optional() })` → `ok(await unlockAccount(user, body))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/server/security-audit.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/admin/security-audit.ts app/api/operation-logs/security-summary/route.ts app/api/operation-logs/security-unlock/route.ts tests/unit/server/security-audit.test.ts
git commit -m "feat(audit): 新增安全审计统计排行与锁定账号一键解锁接口"
~~~

---

### Task 3: 日志归档 service、`audit-log-archive` 注册与清理脚本改造

**Files:**
- Create: `server/services/system/archive.ts`
- Modify: `server/jobs/registry.ts`（向 `JOB_DEFINITIONS` 加入 `audit-log-archive`）
- Modify: `scripts/prod/audit-cleanup.sh`（重写为 curl 包装，不再直连 DB）
- Modify: `ops/qt-jobs.cron`（仅更新注释，命令行不变）
- Test: `tests/unit/system/audit-archive.test.ts` 与 `tests/unit/system/audit-cleanup-script.test.ts`（检查脚本不含 psql DELETE）

**Interfaces:**
- Consumes: `getS3Client()` / `getBucket()`（`@/server/storage/minio`）、`@aws-sdk/client-s3` 的 `PutObjectCommand` / `HeadObjectCommand` / `GetObjectCommand`、Node `node:zlib`（`gzipSync`）、`node:crypto`（`createHash`）、`node:stream`（`Readable`）、`businessDateParts` / `businessDayStart`、`getConfig` / `ensureConfigFresh`、`audit`、`SYSTEM_USER_ID`、`JobHandlerResult`。
- Produces:
  - `computeRetentionCutoff(now: Date, retentionYears: number): Date`（纯函数，东八区日期回推 N 年后的当日 `00:00:00+08:00`）。
  - `runAuditLogArchive(params: { now?: Date; actorId?: string; jobRunId?: string }): Promise<JobHandlerResult>`（供 `audit-log-archive` 注册闭包调用；`JobHandlerResult.updated` 为本次删除行数，`summary` 含 `archiveBatchId / recordCount / fileSize / remainingCount`）。
  - `getRetentionOverview(user: SessionUser): Promise<{ totalLogs: number; earliestAt: string | null; retentionYears: number; cutoff: string; purgeableCount: number; archiveBatchCount: number; archivedRecordsTotal: number }>`（`OPERATION_LOG.READ`）。
  - `listArchiveBatches(user: SessionUser, params: { page: number; pageSize: number }): Promise<{ list: ArchiveBatchItem[]; total: number; page: number; pageSize: number }>`（`OPERATION_LOG.READ`；`ArchiveBatchItem` 含 `triggeredByName: string | null` 和 ISO 时间字符串）。
  - `openArchiveDownload(user: SessionUser, id: string): Promise<{ body: ReadableStream; fileName: string; size: number }>`（`OPERATION_LOG.EXPORT`；先写 `ARCHIVE_DOWNLOAD` 审计再返回流）。

- [ ] **Step 1: 编写失败测试（核心验证：上传失败绝不删库）**

创建 `tests/unit/system/audit-archive.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const s3Send = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => ({
  logFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  logDeleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => ({ count: args.where.id.in.length })),
  batchCreate: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "ab-1", ...args.data })),
  logCount: vi.fn(async () => 0),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/storage/minio", () => ({
  getS3Client: () => ({ send: s3Send }),
  getBucket: () => "test-bucket",
}));
vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn(() => 5),
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    operationLog: { findMany: mocks.logFindMany, deleteMany: mocks.logDeleteMany, count: mocks.logCount, findFirst: vi.fn(async () => null), aggregate: vi.fn(async () => ({ _count: 0 })) },
    archiveBatch: { create: mocks.batchCreate, findMany: vi.fn(async () => []), count: vi.fn(async () => 0), findUnique: vi.fn(), aggregate: vi.fn(async () => ({ _sum: { recordCount: 0 } })) },
    user: { findMany: vi.fn(async () => []) },
  },
}));

import { computeRetentionCutoff, runAuditLogArchive } from "@/server/services/system/archive";

function fakeOldRows(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `log-${i}`, actorId: "u1", entity: "Customer", entityId: "c1", action: "X", diff: null,
    ip: null, userAgent: null, requestId: null, method: null, path: null, status: "SUCCESS",
    errorMessage: null, at: new Date("2020-01-01T00:00:00Z"),
  }));
}

describe("审计日志归档安全顺序", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.logFindMany.mockResolvedValue(fakeOldRows(3) as never);
  });

  it("东八区 cutoff 回推 N 年并落在当日 0 点", () => {
    const now = new Date("2026-12-29T15:30:00+08:00");
    const cutoff = computeRetentionCutoff(now, 5);
    // 2021-12-29 00:00:00+08:00 = UTC 2021-12-28T16:00:00Z
    expect(cutoff.toISOString()).toBe("2021-12-28T16:00:00.000Z");
  });

  it("PutObject 上传失败时绝不调用 operationLog.deleteMany", async () => {
    s3Send.mockRejectedValueOnce(new Error("MinIO 连接失败"));
    await expect(runAuditLogArchive({ now: new Date("2026-12-29T00:00:00Z") })).rejects.toThrow("MinIO 连接失败");
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
    expect(mocks.batchCreate).not.toHaveBeenCalled();
  });

  it("HeadObject 返回大小不符时绝不删库", async () => {
    s3Send
      .mockResolvedValueOnce({ ETag: "etag1" }) // PutObject
      .mockResolvedValueOnce({ ContentLength: 999999 }); // HeadObject 大小不符
    await expect(runAuditLogArchive({})).rejects.toThrow();
    expect(mocks.logDeleteMany).not.toHaveBeenCalled();
  });

  it("上传与 HeadObject 校验通过后：先建批次记录，再按确切 id 列表删库并写审计", async () => {
    s3Send
      .mockResolvedValueOnce({ ETag: "etag1" })
      .mockImplementationOnce(async (cmd: { input?: { ContentLength?: number } }) => ({ ContentLength: undefined }));
    // 第二次调用也返回 ContentLength 由 buffer length 匹配：用 implementation 根据 cmd 类型判断
    s3Send.mockReset();
    s3Send
      .mockResolvedValueOnce({ ETag: "etag1" })
      .mockImplementationOnce(async () => ({ ContentLength: lastPutBodyLength }));
    let lastPutBodyLength = 0;
    s3Send.mockImplementation(async (cmd: { constructor: { name: string }; input: { Body?: Buffer } }) => {
      if (cmd.constructor.name === "PutObjectCommand") {
        lastPutBodyLength = cmd.input.Body?.length ?? 0;
        return { ETag: "ok" };
      }
      return { ContentLength: lastPutBodyLength };
    });
    const r = await runAuditLogArchive({ actorId: "admin-1" });
    expect(mocks.batchCreate).toHaveBeenCalledTimes(1);
    expect(mocks.logDeleteMany).toHaveBeenCalledTimes(1);
    const delArgs = mocks.logDeleteMany.mock.calls[0]![0] as { where: { id: { in: string[] } } };
    expect(delArgs.where.id.in).toEqual(["log-0", "log-1", "log-2"]);
    expect(r.updated).toBe(3);
    expect(mocks.audit).toHaveBeenCalled();
  });
});
~~~

创建 `tests/unit/system/audit-cleanup-script.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("audit-cleanup.sh 安全包装", () => {
  it("脚本不再包含直连 psql DELETE，而是 curl 调用应用归档接口", () => {
    const sh = readFileSync("scripts/prod/audit-cleanup.sh", "utf8");
    expect(sh).not.toContain("docker exec");
    expect(sh).not.toMatch(/DELETE\s+FROM/i);
    expect(sh).toContain("/api/jobs/audit-log-archive");
    expect(sh).toContain("x-cron-secret");
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/audit-archive.test.ts tests/unit/system/audit-cleanup-script.test.ts`
Expected: FAIL（`archive.ts` 不存在、脚本仍是裸 SQL）。

- [ ] **Step 3: 实现 `archive.ts`、注册任务与脚本**

1. 创建 `server/services/system/archive.ts`：
   - `computeRetentionCutoff(now, retentionYears)`：`const p = businessDateParts(now); return new Date(\`${p.year - retentionYears}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}T00:00:00+08:00\`);`（直接拼 ISO `+08:00` 字符串最直观准确，无需额外偏移计算）。
   - `runAuditLogArchive({ now = new Date(), actorId, jobRunId })`：
     - `await ensureConfigFresh();` `const years = getConfig<number>("operationLog.retentionYears"); const cutoff = computeRetentionCutoff(now, years);`
     - `const rows = await prisma.operationLog.findMany({ where: { at: { lt: cutoff } }, orderBy: [{ at: "asc" }, { id: "asc" }], take: 100_000 });` 若空返回 `{ scanned: 0, updated: 0, summary: { recordCount: 0, remainingCount: 0 } }`。
     - 生成 JSONL：`rows.map((r) => JSON.stringify({ ...r, at: r.at.toISOString() })).join("\n") + "\n"`，`buf = gzipSync(Buffer.from(jsonl, "utf8"))`，`sha256 = createHash("sha256").update(buf).digest("hex")`。
     - `objectKey`：`audit-archive/YYYY/MM/operation-log-YYYY-MM-DD-<now.getTime()>-<sha256前8位>.jsonl.gz`（YYYY/MM 取 `businessDateParts(now)` 东八区年月）。
     - `await getS3Client().send(new PutObjectCommand({ Bucket: getBucket(), Key: objectKey, Body: buf, ContentType: "application/gzip" }))`；随后 `const head = await getS3Client().send(new HeadObjectCommand({ Bucket: getBucket(), Key: objectKey })); if (head.ContentLength !== undefined && Number(head.ContentLength) !== buf.length) throw new Error("归档文件校验失败：MinIO 对象大小不一致");`（必须严格 throw 中止）。
     - `const batch = await prisma.archiveBatch.create({ data: { id: randomUUID(), fromAt: rows[0]!.at, toAt: rows[rows.length - 1]!.at, recordCount: rows.length, fileSize: buf.length, bucket: getBucket(), objectKey, sha256, triggeredById: actorId ?? null, jobRunId: jobRunId ?? null } })`（id 用 `randomUUID()` 或让 Prisma `@default(cuid())` 生成——去掉 `id` 字段让默认 cuid 生成更简洁，取 `batch.id`）。
     - 按已导出 `ids = rows.map(r => r.id)` 每 5000 个一组分块 `await prisma.operationLog.deleteMany({ where: { id: { in: chunk } } })` 累加 `deleted`。
     - `remainingCount = await prisma.operationLog.count({ where: { at: { lt: cutoff } } })`。
     - 写审计 `audit(prisma, { actorId: actorId ?? SYSTEM_USER_ID, action: "AUDIT_LOG_ARCHIVE", entity: "OperationLog", entityId: batch.id, before: { recordCount: rows.length }, after: { objectKey, fileSize: buf.length, sha256, deletedCount: deleted } })`。
     - 返回 `{ scanned: rows.length, updated: deleted, summary: { archiveBatchId: batch.id, recordCount: deleted, fileSize: buf.length, remainingCount } }`。
   - `getRetentionOverview` / `listArchiveBatches` / `openArchiveDownload` 按 Interfaces 权限实现（`openArchiveDownload` 中 `GetObjectCommand` 返回的 `res.Body` 用 `Readable.fromWeb(res.Body as never)` 或直接转：Node 20 中 S3 Body 是 `Readable`，用 `const nodeStream = res.Body as import("node:stream").Readable; const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;`；`Content-Length` 用 `batch.fileSize`；先 `await audit(prisma, ... action: "ARCHIVE_DOWNLOAD" ...)` 再返回 `{ body: webStream, fileName, size }`）。

2. `server/jobs/registry.ts`：在 `JOB_DEFINITIONS` 数组末尾追加（import `runAuditLogArchive` from `@/server/services/system/archive`——检查循环依赖：`archive.ts` import 的是 `type { JobHandlerResult } from "@/server/jobs/registry"`（`import type` 编译后擦除，无运行时循环！用 `import type` 即可安全相互引用类型））：

~~~ts
  {
    code: "audit-log-archive",
    name: "审计日志归档清理",
    description: "将超过保留年限的操作日志压缩上传至 MinIO 备份，校验成功后删除数据库超期记录",
    scheduleText: "每天一次（随每小时 run-all 按 24h 最小间隔节流），另每月 1 号 cron 强制执行",
    timeoutMs: 10 * 60_000,
    inRunAll: true,
    minIntervalHours: 24,
    manualEnabled: true,
    run: async (ctx) => runAuditLogArchive({ now: ctx.now, actorId: ctx.actorId, jobRunId: ctx.jobRunId }),
  },
~~~

   同时把 `JobHandlerResult` 对应 `executeJob` 的映射检查一遍：`JobHandlerResult` 本身就有 `summary` 字段，`executeJob` 应把 `res.summary` 写入 `JobRun.summary`（确认 Batch 1 `jobs.ts` 实现里写的是 `summary: (res as { summary?: unknown }).summary ?? res` 或 `res.summary ?? {...}`——在 `registry.ts` 其它任务也返回 `summary` 时确保 `jobs.ts` 落库 `JobRun.summary` 字段！若 Batch 1 `jobs.ts` 只写了 `{ created, scanned, updated }` 漏了 `summary`，在本任务顺手修正 `jobs.ts` 更新处为 `summary: (res.summary ?? res) as Prisma.InputJsonValue` 并跑 `job-executor.test.ts` 验证）。

3. 重写 `scripts/prod/audit-cleanup.sh`（保留可执行权限 `chmod +x` 不变）：

~~~bash
#!/usr/bin/env bash
# 审计日志归档清理（包装脚本）：调用应用内受管任务，先压缩上传 MinIO 再删库。
# crontab 每月 1 号调用方式保持不变；参数 $1（历史年限）仅作提示，年限以系统页面配置为准。
set -euo pipefail

if [[ -z "${CRON_SECRET:-}" ]]; then
  echo "[audit-cleanup] ERROR: CRON_SECRET 未设置，拒绝执行" >&2
  exit 1
fi

APP_URL="${APP_URL:-http://127.0.0.1:3000}"
if [[ $# -ge 1 ]]; then
  echo "[audit-cleanup] 提示：命令行年限参数 $1 已忽略，保留年限以系统『审计日志 → 留存治理』配置为准"
fi

RESP=$(curl -fsS -m 600 -X POST -H "x-cron-secret: ${CRON_SECRET}" -H "Content-Type: application/json" \
  -d '{"force":true}' "${APP_URL}/api/jobs/audit-log-archive")
echo "$RESP"

# 校验响应 JSON code === 0 且任务未失败
node -e '
const j = JSON.parse(process.argv[1]);
if (j.code !== 0) { console.error("[audit-cleanup] API 返回非 0 code:", j.message || j.code); process.exit(1); }
const r = Array.isArray(j.data?.results) ? j.data.results[0] : null;
if (r && r.error) { console.error("[audit-cleanup] 任务失败:", r.error); process.exit(1); }
' "$RESP"
~~~

   （与 Batch 1 `/api/jobs/[job]` 响应格式对齐：`[job]` 返回 `{ at, results }`；若 Batch 1 单任务响应包含 `jobRun` 也支持——让 `[job]` 保持返回 `{ at, results }` 格式兼容此脚本）。同时更新 `ops/qt-jobs.cron` 中审计清理注释（说明年限在页面配、先归档后删、脚本参数 5 仅为兼容保留）。

- [ ] **Step 4: 运行测试与 shell 检查**

Run: `npx vitest run tests/unit/system/audit-archive.test.ts tests/unit/system/audit-cleanup-script.test.ts tests/unit/system/job-executor.test.ts && bash -n scripts/prod/audit-cleanup.sh`
Expected: 全部 PASS 且 `bash -n` 退出码 0。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/system/archive.ts server/jobs/registry.ts server/services/system/jobs.ts scripts/prod/audit-cleanup.sh ops/qt-jobs.cron tests/unit/system/audit-archive.test.ts tests/unit/system/audit-cleanup-script.test.ts
git commit -m "feat(audit): 实现先归档 MinIO 再删库的日志清理任务并改造旧脚本"
~~~

---

### Task 4: 留存治理概览、立即执行、批次查询与下载路由

**Files:**
- Create: `app/api/operation-logs/retention-overview/route.ts`
- Create: `app/api/operation-logs/archive-run/route.ts`
- Create: `app/api/operation-logs/archive-batches/route.ts`
- Create: `app/api/operation-logs/archive-batches/[id]/download/route.ts`
- Test: `tests/unit/server/archive-routes.test.ts`（用 `vi.mock` mock service 层并 mock `requireSession` 验证路由权限/参数透传与下载 Response headers，模式参考 `tests/api/admin-messages-archive.test.ts` 的 `vi.mock("@/server/auth/session")`）

**Interfaces:**
- Consumes: Batch 1 `executeJob`、Task 3 `getRetentionOverview` / `listArchiveBatches` / `openArchiveDownload`、`attachmentHeader`（`@/server/services/export/excel`）。
- Produces: 4 个可用 HTTP 端点：
  - `GET /api/operation-logs/retention-overview`（`OPERATION_LOG.READ`）
  - `POST /api/operation-logs/archive-run`（`OPERATION_LOG.UPDATE`，调 `executeJob({ code: "audit-log-archive", triggerType: "MANUAL", actorId: user.id, force: true })` 返回 `{ jobRun }`）
  - `GET /api/operation-logs/archive-batches`（`OPERATION_LOG.READ`）
  - `GET /api/operation-logs/archive-batches/[id]/download`（`OPERATION_LOG.EXPORT`，返回二进制 `Response`）

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/archive-routes.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const sessionMock = vi.hoisted(() => ({ user: null as { id: string; roleCode: string; permissions?: unknown[] } | null }));
const svcMock = vi.hoisted(() => ({
  getRetentionOverview: vi.fn(async () => ({ totalLogs: 10, retentionYears: 5 })),
  listArchiveBatches: vi.fn(async () => ({ list: [], total: 0, page: 1, pageSize: 20 })),
  openArchiveDownload: vi.fn(async () => ({ body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("gzip-bytes")); c.close(); } }), fileName: "archive.jsonl.gz", size: 10 })),
  executeJob: vi.fn(async () => ({ skipped: false, jobRun: { id: "jr-1", status: "SUCCESS" } })),
}));

vi.mock("@/server/auth/session", () => ({
  requireSession: async () => {
    if (!sessionMock.user) throw Object.assign(new Error("请先登录"), { status: 401, errorCode: "UNAUTHORIZED" });
    return sessionMock.user;
  },
}));
vi.mock("@/server/services/system/archive", () => ({
  getRetentionOverview: svcMock.getRetentionOverview,
  listArchiveBatches: svcMock.listArchiveBatches,
  openArchiveDownload: svcMock.openArchiveDownload,
}));
vi.mock("@/server/services/system/jobs", () => ({ executeJob: svcMock.executeJob }));

import { GET as retentionGET } from "@/app/api/operation-logs/retention-overview/route";
import { POST as archiveRunPOST } from "@/app/api/operation-logs/archive-run/route";
import { GET as batchesGET } from "@/app/api/operation-logs/archive-batches/route";
import { GET as downloadGET } from "@/app/api/operation-logs/archive-batches/[id]/download/route";

describe("留存治理路由", () => {
  beforeEach(() => { vi.clearAllMocks(); sessionMock.user = { id: "admin-1", roleCode: "ADMIN", permissions: [{ resource: "OPERATION_LOG", actions: ["READ", "UPDATE", "EXPORT"] }] }; });

  it("archive-run 把 force:true 与 MANUAL 传给 executeJob", async () => {
    const res = await archiveRunPOST(new Request("http://x/api/operation-logs/archive-run", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(svcMock.executeJob).toHaveBeenCalledWith(expect.objectContaining({ code: "audit-log-archive", triggerType: "MANUAL", force: true }));
  });

  it("download 路由返回 gzip Content-Type 与 Content-Disposition", async () => {
    const res = await downloadGET(new Request("http://x/api/operation-logs/archive-batches/ab-1/download"), { params: Promise.resolve({ id: "ab-1" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/gzip");
    expect(res.headers.get("Content-Disposition")).toContain("attachment");
  });

  it("未登录返回 401 错误包装", async () => {
    sessionMock.user = null;
    const res = await retentionGET(new Request("http://x/api/operation-logs/retention-overview"));
    expect(res.status).toBe(401);
  });
});
~~~

注意：`archive-run` 若只调 `executeJob`（其内部 `SYSTEM_OPS` 无关、它本身不做用户权限检查）则路由层**必须先显式校验 `OPERATION_LOG.UPDATE` 权限**——在 `archive-run` 调用 `executeJob` 之前加 `requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.UPDATE)`（`getRetentionOverview` 等 service 内部已有权限校验）。测试里 `user.permissions` 已设置或补 `setRuntimePermissions("ADMIN", ...)` 确保 `requirePermission` 通过（在测试 `beforeEach` 加 `_resetRuntimePermissionsForTests()` 让 ADMIN 回退静态全权限）。同样 `retention-overview` 和 `batches` 即使 service 内校验，也推荐在 service 内保留校验即可（`getRetentionOverview` 内部已实现 `OPERATION_LOG.READ`）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/archive-routes.test.ts`
Expected: FAIL（4 个路由文件不存在）。

- [ ] **Step 3: 实现 4 个路由**

每个路由都包 `runWithRequestContext(req, async () => { try { ... } catch (e) { return err(e); } })`（下载路由也包 try/catch，成功时直接返回 `Response` 不走 `ok` 包装）：
1. `retention-overview`：`const user = await requireSession(); return ok(await getRetentionOverview(user));`（`getRetentionOverview` 内部含 `requirePermission(..., OPERATION_LOG, READ)`；若 Task 3 漏加则在此补 `requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ)`）。
2. `archive-run`：按上面权限说明先 `requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.UPDATE)`，再 `const r = await executeJob({ code: "audit-log-archive", triggerType: "MANUAL", actorId: user.id, force: true }); return ok({ jobRun: r.jobRun });`。
3. `archive-batches`：zod `page`（默认 1）、`pageSize`（默认 20 上限 100）→ `ok(await listArchiveBatches(user, { page, pageSize }))`。
4. `download`：`const { id } = await params; const file = await openArchiveDownload(user, id); return new Response(file.body, { status: 200, headers: { "Content-Type": "application/gzip", "Content-Disposition": attachmentHeader(file.fileName), "Content-Length": String(file.size) } });`（`openArchiveDownload` 内已校验 `OPERATION_LOG.EXPORT` 并写 `ARCHIVE_DOWNLOAD` 审计）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/server/archive-routes.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add app/api/operation-logs/retention-overview/route.ts app/api/operation-logs/archive-run/route.ts app/api/operation-logs/archive-batches/route.ts "app/api/operation-logs/archive-batches/[id]/download/route.ts" tests/unit/server/archive-routes.test.ts
git commit -m "feat(audit): 新增留存治理与归档包下载接口"
~~~

---

### Task 5: 安全审计 Tab 与留存治理 Tab 组件

**Files:**
- Create: `app/(app)/admin/operation-logs/_components/SecurityAuditTab.tsx`
- Create: `app/(app)/admin/operation-logs/_components/RetentionTab.tsx`
- Test: `tests/unit/audit/retention-view.test.ts`（测试 `formatBytes` 纯函数与年限范围边界）

**Interfaces:**
- Consumes: Task 2 `GET /api/operation-logs/security-summary` / `POST .../security-unlock`、Task 4 `retention-overview` / `archive-run` / `archive-batches` / `[id]/download`；Batch 3 的 `<ConfigScopePanel scope="operationLog" />`。
- Produces:
  - `<SecurityAuditTab onViewLogs: (filter: { keyword?: string; ip?: string; entity?: string; status?: string }) => void />`（接收回调让外层切到 `logs` Tab 并带上过滤条件）。
  - `<RetentionTab />`（内部自取概览、执行归档并刷新批次列表，年限配置区直接渲染 `<ConfigScopePanel scope="operationLog" />`）。
  - 纯函数 `formatBytes(bytes: number): string` 放 `lib/shared/format-bytes.ts` 供留存与概览复用并配单测。

- [ ] **Step 1: 编写 `formatBytes` 测试**

创建 `tests/unit/audit/retention-view.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { formatBytes } from "@/lib/shared/format-bytes";

describe("formatBytes", () => {
  it("格式化 B/KB/MB/GB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.0 GB");
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/audit/retention-view.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `formatBytes.ts` 和两个 Tab 组件**

1. 创建 `lib/shared/format-bytes.ts`：

~~~ts
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes, idx = 0;
  while (val >= 1024 && idx < units.length - 1) { val /= 1024; idx++; }
  return `${idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}
~~~

2. 创建 `SecurityAuditTab.tsx`（完整 `"use client"`）：
   - `RangePicker`（`dayjs` 范围，默认 `[dayjs().subtract(7, "day").startOf("day"), dayjs()]`）+ `查询`按钮触发 `load()`；`useEffect` 初次挂载 `load()`。
   - 请求 `GET /api/operation-logs/security-summary?from=...&to=...`（转 ISO）存 `data`（类型按 `SecuritySummary` 在前端声明同构 interface）。
   - 顶部 4 个 `Statistic` 卡（用 `Row gutter={[12,12]}` + `Col xs={12} md={6}` 包简单边框容器，不嵌套卡片）：登录成功（绿值）、登录失败（红值）、账号锁定（橙值）、IP 限速拦截（紫值）。
   - 当前锁定账号 `Table`（标题行"当前锁定账号" + `<Tag color="blue">实时</Tag>`）：列为工号、姓名、角色、部门、失败次数、锁定截止时间（`formatDateTime`）、剩余分钟、最近失败 IP、`操作`（`canUnlock` 权限（`useSession` 判断 `OPERATION_LOG.UPDATE`）时显示 `<Popconfirm title="确认立即解锁该账号？" onConfirm={() => unlock(u.userId)}><Button size="small" type="link">立即解锁</Button></Popconfirm>`）。`unlock` 调 POST `security-unlock` `{ userId, clearIpLimit: true }` → `message.success("已解锁")` → `load()`。
   - 双栏排行（`Row` + 两个 `Col xs={24} lg={12}`）：
     - 左"失败尝试工号 Top 20"：`Table` `size="small"` `pagination={false}`，列：工号（带 `userName` 或灰 Tag"未注册工号"）、失败次数、涉及 IP 数、最近失败、操作`日志`（点击调 `onViewLogs({ entity: "Auth", keyword: r.employeeNo })`）。
     - 右"失败来源 IP Top 20"：列：IP、`multiAccountSuspect` 时橙 Tag"一 IP 多账号"、失败次数、尝试工号数、最近失败、操作`日志`（调 `onViewLogs({ ip: r.ip === "未知来源" ? undefined : r.ip, entity: "Auth", status: "FAILURE" })`）。
   - 所有表格加 `scroll={{ x: "max-content" }}` 或合适 x 宽度保证手机端不撑破页面。

3. 创建 `RetentionTab.tsx`（完整 `"use client"`）：
   - 状态：`overview`（`GET /api/operation-logs/retention-overview` 返回字段）、`batches`（`list/total`）与分页、`running`（执行按钮 loading）；`loadAll()` 并发请求 overview 和 batches；`useEffect` 初次 `loadAll()`。
   - 顶部 4 个统计卡：日志总条数、最早日志时间（`earliestAt ? formatDate(earliestAt) : "—"`）、当前保留年限（`${retentionYears} 年`）、预计可归档条数（`purgeableCount`）。
   - 年限设置区（标题 `Typography.Title level={5}` "保留年限设置"）：直接渲染 `<ConfigScopePanel scope="operationLog" />`（它自带 3～10 范围由服务端校验、来源 Tag、保存确认和恢复默认；给 `ConfigScopePanel` 外层 div 加 `onClickCapture` 不需要——保存成功后需刷新概览，最简单方式是在 `<ConfigScopePanel scope="operationLog" />` 上方加说明并在保存按钮流程后由用户/自动刷新：给 `ConfigScopePanel` 加一个**可选回调 prop `onSaved?: () => void`**——在 Batch 3 `ConfigScopePanel` 接口上补充 `onSaved?: () => void` 并在保存/恢复默认成功后调用，本任务实施时同步在 `components/system/config-scope-panel.tsx` 加 `onSaved` prop 并在 props 类型中声明，然后 `<ConfigScopePanel scope="operationLog" onSaved={() => void loadOverview()} />` 联动刷新上方概览数字，完美闭环！）。
   - 立即执行区：`<Alert type="info" showIcon message={\`截止时间 \${formatDate(overview.cutoff)} 之前的日志将先压缩上传 MinIO 归档备份，校验成功后才删除数据库记录\`} />` + `<Popconfirm title={\`确认立即归档清理预计 \${overview.purgeableCount} 条超期日志？\`} onConfirm={runNow}><Button type="primary" danger loading={running} disabled={overview.purgeableCount === 0}>立即执行一次归档清理</Button></Popconfirm>`；`runNow` 调 `POST /api/operation-logs/archive-run`，解析 `{ jobRun }`：若 `jobRun?.status === "SUCCESS"` `message.success(\`归档清理完成，已处理 \${jobRun.updated ?? 0} 条\`)` 否则 `message.error(jobRun?.errorMessage ?? "归档清理失败")`（若 `jobRun` 为空提示未执行），完成后 `loadAll()`。
   - 归档批次 `Table`（受控分页调 `loadBatches(p)`）：归档数据起止（`formatDate(fromAt)` ~ `formatDate(toAt)`）、记录条数、文件大小（`formatBytes(fileSize)`）、SHA-256（前 12 位 + Tooltip 完整 sha）、执行时间、执行人（`triggeredByName ?? "系统 cron"`）、操作`下载归档包`（`canExport` 有 `OPERATION_LOG.EXPORT` 权限时显示，点击调 `downloadExcel(\`/api/operation-logs/archive-batches/\${r.id}/download\`, \`operation-log-archive-\${r.id}.jsonl.gz\`)` 并用 try/catch 提示下载失败）。

- [ ] **Step 4: 运行单测与类型检查**

Run: `npx vitest run tests/unit/audit/retention-view.test.ts && npx tsc --noEmit`
Expected: PASS，`tsc` 通过（含 `ConfigScopePanel` 新增 `onSaved` 可选 prop 编译无误）。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/format-bytes.ts components/system/config-scope-panel.tsx app/\(app\)/admin/operation-logs/_components/SecurityAuditTab.tsx app/\(app\)/admin/operation-logs/_components/RetentionTab.tsx tests/unit/audit/retention-view.test.ts
git commit -m "feat(audit): 新增安全审计与留存治理前端面板组件"
~~~

---

### Task 6: `OperationLogDrawer` 扩展与审计页面三 Tab 接线

**Files:**
- Modify: `components/operation-log/operation-log-drawer.tsx`（新增可选 `onFilterRequestId` prop）
- Move（`git mv`）+ Modify: `app/(app)/admin/operation-logs/page.tsx` → `app/(app)/admin/operation-logs/_components/OperationLogsTab.tsx`
- Create（`page.tsx` 重写为容器）: `app/(app)/admin/operation-logs/page.tsx`

**Interfaces:**
- Consumes: Task 1 的 `preset` / `requestId` 接口、Task 5 的 `<SecurityAuditTab onViewLogs={...} />` 与 `<RetentionTab />`。
- Produces:
  - `OperationLogDrawer` props 扩展为 `{ logId: string | null; onClose: () => void; onFilterRequestId?: (requestId: string) => void }`（向后兼容旧调用）。
  - `<OperationLogsTab initialFilter?: LogTabFilter; onConsumeInitialFilter?: () => void />`。

- [ ] **Step 1: 用 `git mv` 迁移原日志页文件保留历史**

执行 shell：

~~~bash
mkdir -p "app/(app)/admin/operation-logs/_components"
git mv "app/(app)/admin/operation-logs/page.tsx" "app/(app)/admin/operation-logs/_components/OperationLogsTab.tsx"
~~~

修改 `OperationLogsTab.tsx`（保留原 ProTable 列定义不动，做增量改）：
- 原默认导出改为 `export function OperationLogsTab({ initialFilter, onConsumeInitialFilter }: { initialFilter?: { preset?: string; keyword?: string; ip?: string; entity?: string; status?: string }; onConsumeInitialFilter?: () => void })`；外层 `<Page>` 和 `<PageHeader>` 替换为 `<div>` 包裹（外层容器已带 `Page`/`PageHeader`），把原 `PageHeader` 的`导出 Excel`按钮移到 ProTable 的 `toolBarRender`（保持导出时带上当前筛选）。
- 顶部加 `const [preset, setPreset] = useState<string>("all");` 与 `<Segmented>`（选项：`all` 全部 / `failure` 仅失败 / `auth` 登录与安全 / `delete` 删除与作废 / `role` 角色与账号 / `dict` 字典与参数），切换时 `setPreset(v)` 并 `setTimeout(() => actionRef.current?.reload(), 0)`；ProTable `request` 回调里构造参数时用 `{ ...params, preset }`；`buildQuery`（原文件内的辅助函数）中补 `requestId` 和 `preset`（非 `"all"` 时）拼接 qs，导出 Excel 的 URL 参数也补这两个。
- 在 ProTable `columns` 加一个仅搜索用的列 `{ title: "请求ID", dataIndex: "requestId", hideInTable: true }`，保证用户在搜索表单可直接输入 `requestId` 过滤（原 `requestId` 已在 table columns 中展示则确认其 `search` 开启即可）。
- 处理 `initialFilter` 联动（`useEffect` 依赖 `initialFilter`）：当 `initialFilter` 非空时，`setPreset(initialFilter.preset ?? "all")`，`formRef.current?.setFieldsValue({ keyword: initialFilter.keyword, ip: initialFilter.ip, entity: initialFilter.entity, status: initialFilter.status })`，`setTimeout(() => actionRef.current?.reload(), 80)` 并 `onConsumeInitialFilter?.()`。
- `<OperationLogDrawer>` 传 `onFilterRequestId={(rid) => { setPreset("all"); formRef.current?.setFieldsValue({ requestId: rid }); setTimeout(() => actionRef.current?.reload(), 50); }}`。

- [ ] **Step 2: 修改 `OperationLogDrawer` 支持按钮回调**

在 `components/operation-log/operation-log-drawer.tsx` 中：`Props` 增加 `onFilterRequestId?: (requestId: string) => void;`，解构参数补上它；在渲染 `requestId` 元数据处（grep `requestId` 定位）值后追加：当 `data?.requestId && onFilterRequestId` 时渲染 `<Button type="link" size="small" onClick={() => { onFilterRequestId(data.requestId!); onClose(); }}>查看本次请求全部日志</Button>`。

- [ ] **Step 3: 新建审计页面三 Tab 容器 `app/(app)/admin/operation-logs/page.tsx`**

~~~tsx
"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "antd";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { OperationLogsTab } from "./_components/OperationLogsTab";
import { SecurityAuditTab } from "./_components/SecurityAuditTab";
import { RetentionTab } from "./_components/RetentionTab";

type LogPresetFilter = { preset?: string; keyword?: string; ip?: string; entity?: string; status?: string };
const TABS = new Set(["logs", "security", "retention"]);

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const rawTab = sp.get("tab") ?? "logs";
  const tab = TABS.has(rawTab) ? rawTab : "logs";
  const [pendingFilter, setPendingFilter] = useState<LogPresetFilter | undefined>(() => {
    const fromUrl: LogPresetFilter = {};
    for (const k of ["preset", "keyword", "ip", "entity", "status"] as const) {
      const v = sp.get(k);
      if (v) (fromUrl as Record<string, string>)[k] = v;
    }
    return Object.keys(fromUrl).length > 0 ? fromUrl : undefined;
  });

  return (
    <Page>
      <PageHeader title="审计日志" subtitle="业务操作流水、登录安全审计与日志归档留存管理" />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/operation-logs?tab=${k}`)}
        items={[
          { key: "logs", label: "操作日志", children: <OperationLogsTab initialFilter={pendingFilter} onConsumeInitialFilter={() => setPendingFilter(undefined)} /> },
          {
            key: "security", label: "安全审计",
            children: <SecurityAuditTab onViewLogs={(f) => { setPendingFilter(f); router.replace("/admin/operation-logs?tab=logs"); }} />,
          },
          { key: "retention", label: "留存治理", children: <RetentionTab /> },
        ]}
      />
    </Page>
  );
}

export default function OperationLogsPage() {
  return <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}><Inner /></Suspense>;
}
~~~

- [ ] **Step 4: 运行类型检查、lint 与测试回归**

Run: `npx tsc --noEmit && npx eslint components/operation-log "app/(app)/admin/operation-logs" && npx vitest run tests/unit/server/operation-log-where.test.ts tests/api/operation-logs.test.ts`
Expected: 全部通过。

- [ ] **Step 5: Commit**

~~~bash
git add components/operation-log/operation-log-drawer.tsx "app/(app)/admin/operation-logs"
git commit -m "feat(audit): 审计日志三 Tab 整合与请求 ID 链路追踪联动"
~~~

---

### Task 7: Batch 5 收口全量验证与安全顺序复核

**Files:**
- Modify: 相关测试适配文件（如有）

- [ ] **Step 1: 归档安全不变量代码复核**

打开 `server/services/system/archive.ts` 逐行对照以下铁律确认代码顺序：
1. `rows` 查询在 `PutObjectCommand` 之前；
2. `HeadObjectCommand` 在 `archiveBatch.create` 之前，且大小不符必抛异常；
3. `archiveBatch.create` 在第一次 `operationLog.deleteMany` 之前；
4. 每次 `operationLog.deleteMany` 的 `where` 只有 `{ id: { in: chunk } }`（不直接带 `at` 范围全删）；
5. `audit` 写 `AUDIT_LOG_ARCHIVE` 在最后，且不会因为 `audit` 抛错把已删数据说成未删（`audit` 正常连库写日志，若审计写失败只 `console.error` 还是上抛？删除已完成时审计写失败应 `console.error` 记录而不抛出"任务失败"误导用户以为没删——实现时把最后这条审计包 try/catch `console.error`，前面 DB 删除都在完成后回报真实 `deleted` 数量；相应单测已 mock audit resolve，不影响）。
若任一点不符，立即修正并重跑 `npx vitest run tests/unit/system/audit-archive.test.ts`。

- [ ] **Step 2: 跑全量 typecheck、lint、Vitest**

Run: `npm run typecheck && npm run lint && npm test`
Expected: 全绿。重点确认：
- `operation-log` 导出与查询测试全通过（`AND` 结构与可读名合并修复无回归）。
- 登录安全测试（`rg -l "login-audit|LOGIN_FAIL" tests` 找到的测试文件）全通过（注意 `login-audit.ts` 改 `status` 后，若有旧测试断言 `LOGIN_FAIL` 落库 `status: "SUCCESS"`，更新为 `"FAILURE"`）。
- shell 脚本 `bash -n scripts/prod/audit-cleanup.sh` 与 `bash -n scripts/prod/backup.sh` 语法正常；`scripts/prod/audit-cleanup.sh` 可执行权限仍为 755（执行 `ls -l scripts/prod/audit-cleanup.sh` 确认含 `x` 权限位；若无 `x` 执行 `chmod +x scripts/prod/audit-cleanup.sh` 并重新 commit 权限变更）。

- [ ] **Step 3: Commit 收尾**

~~~bash
git add scripts/prod/audit-cleanup.sh tests server
git commit -m "test(audit): Batch 5 审计与留存治理回归收口" || true
~~~
