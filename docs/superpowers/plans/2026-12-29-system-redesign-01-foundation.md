# 系统菜单重构 Batch 1（权限与数据/任务/参数底座） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立系统菜单重构的共享底座：4 个新权限 Resource 与权限矩阵丢权限修复、4 张新表迁移与权限/状态订正、SystemConfig 参数引擎、JobRun 执行器与任务注册表、cron/session 双通道任务鉴权与任务管理 API。

**Architecture:** 按既有 `app/api` 薄壳 + `server/services` 业务层 + `prisma` 分层实现。任务业务函数本体不直接依赖 `JobRun` 表，统一由 `executeJob` 包装执行、计时、防重入和落库；参数读取采用 `ensureConfigFresh()`（异步刷新 15s 进程内缓存）+ `getConfig()`（同步读缓存，三级回退 DB > env > 默认），使现有同步消费函数无需改 async。

**Tech Stack:** Next.js 16 App Router、React 19、TypeScript、Prisma 7 / PostgreSQL 16、Ant Design 6、Zod、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**计划顺序:** 本文件为第 1 份（共 6 份），后续依次为 `02-menu-releases`、`03-dictionary-params`、`04-trash-archive`、`05-audit-retention`、`06-ai-overview-release`（均在 `docs/superpowers/plans/` 下，日期前缀 `2026-12-29-system-redesign-`）。全部完成后在 Batch 6 统一发 `v0.30.0` 并部署。

## Global Constraints

- TypeScript；2 空格缩进、单引号；开启 `strict`、`noUncheckedIndexedAccess`（数组索引访问需兜底如 `rows[0]?.id`）、`noImplicitOverride`、`noFallthroughCasesInSwitch`。环境变量访问遵循现有代码（服务端可直接读 `process.env`，或按 `env.ts` 方式）。
- Node `>=20.9.0`；npm scripts 用 `npm run ...`；跑单个 Vitest 文件用 `npx vitest run <path>`；修改 `prisma/schema.prisma` 后先执行 `npm run prisma:generate`。
- 数据库迁移：绝不执行 `prisma migrate dev`；绝不修改已存在的历史迁移文件；本地应用迁移用 `npx prisma migrate deploy`；每个 `CREATE TABLE` 的 SQL 必须显式包含 `GRANT ALL ON TABLE "<TableName>" TO qt_app;`。
- 权限：权限真源是 DB `Role.permissions`（`requirePermission` 经 `runtimePermissions` 回退静态 `ROLE_PERMISSIONS`）。本次【系统】范围内禁止新增 `roleCode === "ADMIN"` 硬编码守卫或 `ROLE.CREATE` 菜单代理；无关的既有业务权限（如 `softDeleteContract` 原有管理员限制、`updateRole` 的 `ROLE` 读+改护栏）保持不动。
- 审计：统一调 `audit(client, { actorId, action, entity, entityId, before, after })`；落库 `diff` 固定为 `{ before, after }` 两层结构；`unifiedSocialCreditCode` 等敏感字段会被替换为 `"***REDACTED***"`（`AUDIT_FULL_PAYLOAD=false` 时为 `"<redacted>"`），因此业务冲突检查实时查 DB，JSON path 查询写完整路径如 `["after", "category"]`。
- 密钥类配置只留 `.env`，绝不写入 `SystemConfig` 或下发到前端。
- 更新日志保持全自动发布（`publish.ts` 唯一写入路径），不恢复手工新建/编辑/删除接口。
- 每个 Task 独立 commit（Conventional Commits 中文描述）；中间 commit 不执行 `npm version`、不部署。每份计划收束前跑 `npm run typecheck` + `npm run lint` + `npm test`。

---

### Task 1: 新增 4 个权限 Resource、矩阵丢权限修复与预算错误码

**Files:**
- Modify: `lib/shared/permissions.ts`（`RESOURCE` 与 `ROLE_PERMISSIONS.ADMIN`）
- Modify: `app/(app)/admin/roles/_components/permission-matrix.tsx`
- Modify: `lib/types/errors.ts`
- Test: `tests/unit/server/permissions-redesign.test.ts`

**Interfaces:**
- Consumes: 现有 `RESOURCE`、`ACTION`、`ROLE_PERMISSIONS`、`ERROR_CODES`、`ERROR_MESSAGES`。
- Produces:
  - `RESOURCE.SYSTEM_OPS = "SYSTEM_OPS"`、`SYSTEM_CONFIG = "SYSTEM_CONFIG"`、`SYSTEM_DATA = "SYSTEM_DATA"`、`AI_USAGE = "AI_USAGE"`（`Resource` 联合类型自动包含）。
  - 纯函数 `serializePermissions(byRes: Map<string, Set<string>>): Permission[]`（从 `permission-matrix.tsx` 导出，保留 `actions` 非空的全部 Map key）。
  - `ERROR_CODES.AI_BUDGET_EXCEEDED = "AI_BUDGET_EXCEEDED"` 及 `ERROR_MESSAGES` 文案。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/permissions-redesign.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { ACTION, RESOURCE, ROLE_PERMISSIONS } from "@/lib/shared/permissions";
import { serializePermissions } from "@/app/(app)/admin/roles/_components/permission-matrix";
import { ERROR_CODES, ERROR_MESSAGES } from "@/lib/types/errors";

describe("系统重构权限资源与角色矩阵", () => {
  it("RESOURCE 包含 4 个新系统资源", () => {
    expect(RESOURCE.SYSTEM_OPS).toBe("SYSTEM_OPS");
    expect(RESOURCE.SYSTEM_CONFIG).toBe("SYSTEM_CONFIG");
    expect(RESOURCE.SYSTEM_DATA).toBe("SYSTEM_DATA");
    expect(RESOURCE.AI_USAGE).toBe("AI_USAGE");
  });

  it("ADMIN 静态兜底拥有新资源且 CONFIG/AI 含 EXPORT；非 ADMIN 静态角色默认不含", () => {
    const adminMap = new Map(ROLE_PERMISSIONS.ADMIN.map((p) => [p.resource, p.actions]));
    expect(adminMap.get(RESOURCE.SYSTEM_OPS)).toEqual(expect.arrayContaining([ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.DELETE]));
    expect(adminMap.get(RESOURCE.SYSTEM_CONFIG)).toEqual(expect.arrayContaining([ACTION.EXPORT]));
    expect(adminMap.get(RESOURCE.AI_USAGE)).toEqual(expect.arrayContaining([ACTION.EXPORT]));
    for (const role of ["SALES", "FINANCE", "OPS", "EXPERT"] as const) {
      const resources = ROLE_PERMISSIONS[role].map((p) => p.resource);
      for (const r of [RESOURCE.SYSTEM_OPS, RESOURCE.SYSTEM_CONFIG, RESOURCE.SYSTEM_DATA, RESOURCE.AI_USAGE]) {
        expect(resources).not.toContain(r);
      }
    }
  });

  it("serializePermissions 不丢弃 REONCILIATION 或未知资源", () => {
    const map = new Map<string, Set<string>>([
      ["RECONCILIATION", new Set(["READ", "EXPORT"])],
      ["FUTURE_CUSTOM_RES", new Set(["READ"])],
      ["EMPTY_RES", new Set<string>()],
    ]);
    const out = serializePermissions(map);
    expect(out).toEqual(expect.arrayContaining([
      { resource: "RECONCILIATION", actions: expect.arrayContaining(["READ", "EXPORT"]) },
      { resource: "FUTURE_CUSTOM_RES", actions: ["READ"] },
    ]));
    expect(out.find((p) => p.resource === "EMPTY_RES")).toBeUndefined();
  });

  it("注册 AI_BUDGET_EXCEEDED 错误码与文案", () => {
    expect(ERROR_CODES.AI_BUDGET_EXCEEDED).toBe("AI_BUDGET_EXCEEDED");
    expect(ERROR_MESSAGES.AI_BUDGET_EXCEEDED).toContain("预算");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/permissions-redesign.test.ts`
Expected: FAIL（`serializePermissions` 未导出或新 `RESOURCE` 属性不存在）。

- [ ] **Step 3: 实现权限常量、矩阵序列化与错误码**

1. 在 `lib/shared/permissions.ts` 的 `RESOURCE` 对象中（`RECONCILIATION` 后）追加：

```ts
  SYSTEM_OPS: "SYSTEM_OPS",
  SYSTEM_CONFIG: "SYSTEM_CONFIG",
  SYSTEM_DATA: "SYSTEM_DATA",
  AI_USAGE: "AI_USAGE",
```

并修改 `ROLE_PERMISSIONS.ADMIN` 的 map 分支（含 `EXPORT` 的条件数组中追加 `resource === RESOURCE.SYSTEM_CONFIG || resource === RESOURCE.AI_USAGE`）：

```ts
  ADMIN: Object.values(RESOURCE).map((resource) =>
    resource === RESOURCE.STATISTICS || resource === RESOURCE.CUSTOMER || resource === RESOURCE.CONTRACT ||
    resource === RESOURCE.INVOICE || resource === RESOURCE.PAYMENT || resource === RESOURCE.RECONCILIATION ||
    resource === RESOURCE.OPERATION_LOG || resource === RESOURCE.SYSTEM_CONFIG || resource === RESOURCE.AI_USAGE
      ? { resource, actions: [...CRUD, ACTION.EXPORT] }
      : { resource, actions: CRUD }
  ),
```

2. 修改 `permission-matrix.tsx`：
   - 在 `RESOURCE_LIST` 的 `APP_RELEASE` 行后追加：
     ```ts
     { value: RESOURCE.SYSTEM_OPS, label: "系统概览", group: "系统" },
     { value: RESOURCE.SYSTEM_CONFIG, label: "字典与参数", group: "系统" },
     { value: RESOURCE.SYSTEM_DATA, label: "回收与归档", group: "系统" },
     { value: RESOURCE.AI_USAGE, label: "AI 管理", group: "系统" },
     ```
     并在财务分组 `{ value: RESOURCE.INVOICE, label: "开票", group: "财务" }` 后补一行 `{ value: RESOURCE.RECONCILIATION, label: "对账中心", group: "财务" },`。
   - 在组件外新增导出纯函数，并让 `toggle`、`selectAllForResource` 的序列化统一调用它（替换原来 `for (const r of RESOURCE_LIST)` 的循环序列化）：

```ts
export function serializePermissions(byRes: Map<string, Set<string>>): Permission[] {
  const next: Permission[] = [];
  for (const [res, actions] of byRes.entries()) {
    if (actions.size > 0) next.push({ resource: res, actions: Array.from(actions) });
  }
  return next;
}
```

3. 在 `lib/types/errors.ts` 的 `ERROR_CODES` 中 `CONFLICT` 后加 `AI_BUDGET_EXCEEDED: "AI_BUDGET_EXCEEDED",`，在 `ERROR_MESSAGES` 中 `CONFLICT` 后加 `AI_BUDGET_EXCEEDED: "本月 AI 预算已达上限，请联系管理员调整预算",`。

- [ ] **Step 4: 运行测试确认通过并回归角色测试**

Run: `npx vitest run tests/unit/server/permissions-redesign.test.ts tests/unit/server/role-update.test.ts`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add lib/shared/permissions.ts lib/types/errors.ts "app/(app)/admin/roles/_components/permission-matrix.tsx" tests/unit/server/permissions-redesign.test.ts
git commit -m "feat(permissions): 新增 4 个系统权限资源并修复角色矩阵丢权限问题"
```

---

### Task 2: Prisma Schema 4 新模型与完整迁移 SQL

**Files:**
- Modify: `prisma/schema.prisma`（`Customer`、`OperationLog`、文件末尾追加 4 个 model）
- Create: `prisma/migrations/202612290001_system_menu_redesign/migration.sql`（先 `ls prisma/migrations | tail -3` 确认最大序号，若已有更晚目录则顺延序号）
- Test: `tests/unit/server/system-migration.test.ts`

**Interfaces:**
- Consumes: 现有 `Customer.unifiedSocialCreditCode`（约束名 `Customer_unifiedSocialCreditCode_key`）、`OperationLog` 字段。
- Produces（后续所有批次依赖的 Prisma delegate 与字段）：
  - `prisma.systemConfig`：`key, value, updatedById, createdAt, updatedAt`
  - `prisma.jobRun`：`id, jobName, batchId, triggerType, triggeredById, status, startedAt, finishedAt, durationMs, scanned, created, updated, summary, errorMessage`
  - `prisma.aiUsageDailyStat`：`id, date, feature, model, userId, callCount, successCount, cacheHitCount, promptTokens, completionTokens, reasoningTokens, promptCacheHitTokens, billedPages, nonCacheCount, nonCacheSuccessCount, costEstimate, latencySumMs, helpfulCount, inaccurateCount, createdAt, updatedAt`
  - `prisma.archiveBatch`：`id, fromAt, toAt, recordCount, fileSize, bucket, objectKey, sha256, triggeredById, jobRunId, createdAt`
  - `Customer.unifiedSocialCreditCode`（无 `@unique`，部分唯一索引在 SQL 维护）

- [ ] **Step 1: 编写失败测试（参照 `tests/unit/server/milestones-removed.test.ts` 的 Prisma 元数据检查模式）**

创建 `tests/unit/server/system-migration.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

describe("系统菜单重构 schema 与迁移 SQL 合同", () => {
  it("4 张新表在 Prisma Client 元数据中注册", () => {
    for (const m of ["SystemConfig", "JobRun", "AiUsageDailyStat", "ArchiveBatch"]) {
      expect(Boolean((Prisma as unknown as Record<string, unknown>)[`${m}ScalarFieldEnum`])).toBe(true);
    }
  });

  it("AiUsageDailyStat 含支撑 13 项汇总指标的完整列", () => {
    const fields = (Prisma as unknown as Record<string, Record<string, string>>).AiUsageDailyStatScalarFieldEnum ?? {};
    for (const f of ["date", "feature", "model", "userId", "callCount", "successCount", "cacheHitCount", "promptTokens", "completionTokens", "reasoningTokens", "promptCacheHitTokens", "billedPages", "nonCacheCount", "nonCacheSuccessCount", "costEstimate", "latencySumMs", "helpfulCount", "inaccurateCount"]) {
      expect(f in fields).toBe(true);
    }
  });

  it("迁移 SQL 为所有新表显式 GRANT qt_app 且含部分唯一索引与权限迁移", () => {
    const base = path.join(process.cwd(), "prisma/migrations");
    const dir = readdirSync(base).find((d) => d.endsWith("_system_menu_redesign"));
    expect(dir).toBeTruthy();
    const sql = readFileSync(path.join(base, dir!, "migration.sql"), "utf8");
    for (const t of ["SystemConfig", "JobRun", "AiUsageDailyStat", "ArchiveBatch"]) {
      expect(sql).toContain(`GRANT ALL ON TABLE "${t}" TO qt_app;`);
    }
    expect(sql).toContain(`"JobRun_one_running_per_job"`);
    expect(sql).toContain(`WHERE "status" = 'RUNNING'`);
    expect(sql).toContain(`DROP CONSTRAINT IF EXISTS "Customer_unifiedSocialCreditCode_key"`);
    expect(sql).toContain(`"unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL`);
    expect(sql).toContain(`"SYSTEM_OPS"`);
    expect(sql).toContain(`'LOGIN_FAIL'`);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run prisma:generate && npx vitest run tests/unit/server/system-migration.test.ts`
Expected: FAIL（新模型未在 schema 定义）。

- [ ] **Step 3: 修改 `schema.prisma` 并编写迁移 SQL**

1. `prisma/schema.prisma`：`Customer` 的 `unifiedSocialCreditCode String? @unique` 改为 `unifiedSocialCreditCode String? // 部分唯一索引见 system_menu_redesign 迁移，仅约束未软删行`；`OperationLog` 在 `@@index([status])` 后加 `  @@index([entity, action, at])`；文件末尾追加：

```prisma
model SystemConfig {
  key         String   @id @db.VarChar(120)
  value       Json
  updatedById String?
  createdAt   DateTime @default(now()) @db.Timestamptz(6)
  updatedAt   DateTime @updatedAt @db.Timestamptz(6)
}

model JobRun {
  id            String    @id @default(cuid())
  jobName       String    @db.VarChar(64)
  batchId       String?   @db.VarChar(64)
  triggerType   String    @db.VarChar(16)
  triggeredById String?
  status        String    @db.VarChar(16)
  startedAt     DateTime  @db.Timestamptz(6)
  finishedAt    DateTime? @db.Timestamptz(6)
  durationMs    Int?
  scanned       Int       @default(0)
  created       Int       @default(0)
  updated       Int       @default(0)
  summary       Json?
  errorMessage  String?   @db.VarChar(2000)

  @@index([jobName, startedAt])
  @@index([status, startedAt])
  @@index([batchId])
  // 部分唯一索引 JobRun_one_running_per_job (jobName) WHERE status='RUNNING' 由 migration SQL 维护
}

model AiUsageDailyStat {
  id                   String   @id @default(cuid())
  date                 String   @db.VarChar(10)
  feature              String   @db.VarChar(64)
  model                String   @db.VarChar(64)
  userId               String
  callCount            Int      @default(0)
  successCount         Int      @default(0)
  cacheHitCount        Int      @default(0)
  promptTokens         Int      @default(0)
  completionTokens     Int      @default(0)
  reasoningTokens      Int      @default(0)
  promptCacheHitTokens Int      @default(0)
  billedPages          Int      @default(0)
  nonCacheCount        Int      @default(0)
  nonCacheSuccessCount Int      @default(0)
  costEstimate         Decimal  @default(0) @db.Decimal(14, 6)
  latencySumMs         Int      @default(0)
  helpfulCount         Int      @default(0)
  inaccurateCount      Int      @default(0)
  createdAt            DateTime @default(now()) @db.Timestamptz(6)
  updatedAt            DateTime @updatedAt @db.Timestamptz(6)

  @@unique([date, feature, model, userId])
  @@index([userId, date])
}

model ArchiveBatch {
  id            String   @id @default(cuid())
  fromAt        DateTime @db.Timestamptz(6)
  toAt          DateTime @db.Timestamptz(6)
  recordCount   Int
  fileSize      Int
  bucket        String   @db.VarChar(128)
  objectKey     String   @db.VarChar(500)
  sha256        String?  @db.VarChar(64)
  triggeredById String?
  jobRunId      String?
  createdAt     DateTime @default(now()) @db.Timestamptz(6)

  @@index([createdAt])
}
```

2. 编写迁移 SQL（包在 `BEGIN; ... COMMIT;` 内）：
   - 4 张 `CREATE TABLE`（字段与上述模型严格对应：`@db.VarChar(n)` 写 `VARCHAR(n)`、其余 String 写 `TEXT`、`Json` 写 `JSONB`、`Timestamptz(6)` 写 `TIMESTAMP(6) WITH TIME ZONE`、`Decimal(14,6)` 写 `NUMERIC(14,6)`、`@default(now())` 写 `DEFAULT CURRENT_TIMESTAMP`、整型默认值写 `DEFAULT 0`、主键 `PRIMARY KEY`），带全部普通索引与 `AiUsageDailyStat` 的 `("date","feature","model","userId")` 唯一索引；每张表后紧跟 `GRANT ALL ON TABLE "<Name>" TO qt_app;`。
   - `CREATE INDEX IF NOT EXISTS "OperationLog_entity_action_at_idx" ON "OperationLog" ("entity", "action", "at");`
   - `CREATE UNIQUE INDEX "JobRun_one_running_per_job" ON "JobRun" ("jobName") WHERE "status" = 'RUNNING';`
   - 依次执行：`ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_unifiedSocialCreditCode_key";`、`DROP INDEX IF EXISTS "Customer_unifiedSocialCreditCode_key";`，再 `CREATE UNIQUE INDEX "Customer_unifiedSocialCreditCode_key" ON "Customer" ("unifiedSocialCreditCode") WHERE "unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL;`。
   - 执行历史订正：`UPDATE "OperationLog" SET "status" = 'FAILURE' WHERE "entity" = 'Auth' AND "action" IN ('LOGIN_FAIL','LOGIN_LOCKED','LOGIN_RATE_LIMITED','PASSWORD_RESET_INVALID') AND "status" = 'SUCCESS';`
   - 用 PL/pgSQL `DO $$ ... $$` 幂等补齐 `Role.permissions`（对 `code='ADMIN'` 并入 4 项：`SYSTEM_OPS` CRUD、`SYSTEM_CONFIG` CRUD+EXPORT、`SYSTEM_DATA` CRUD、`AI_USAGE` CRUD+EXPORT；对 `code<>'ADMIN'`：原含 `DICTIONARY` 的 `CREATE`/`UPDATE` 补 `SYSTEM_CONFIG` CRUD，原含 `OPERATION_LOG` 的 `READ` 补 `AI_USAGE` 的 `["READ"]`；合并同 resource 的 actions 去重，写回为 JSONB 数组，重复执行结果不变）。

- [ ] **Step 4: 本地真实 PG 应用迁移并验证 `qt_app` 表权限**

```bash
npm run prisma:generate
npx prisma migrate deploy
npx prisma migrate status
set -a; . ./.env; set +a; psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c 'SET ROLE qt_app; SELECT count(*) FROM "SystemConfig"; SELECT count(*) FROM "JobRun"; SELECT count(*) FROM "AiUsageDailyStat"; SELECT count(*) FROM "ArchiveBatch"; RESET ROLE;'
```

Expected: 迁移 applied 且状态 up to date；`qt_app` 下 4 个 `SELECT count(*)` 成功无 `permission denied`（本机若无 `psql`，可用 `node` + `pg` 连接执行同样 SQL 验证，或用 `docker exec qitai-postgres psql -U qitai -d qt_biz -c '...'`）。

- [ ] **Step 5: 运行单测并 Commit**

Run: `npx vitest run tests/unit/server/system-migration.test.ts`
Expected: PASS。

```bash
git add prisma/schema.prisma prisma/migrations tests/unit/server/system-migration.test.ts
git commit -m "feat(db): 新增系统重构 4 张基础表与权限/信用代码迁移"
```

---

### Task 3: 参数元数据 `CONFIG_SPECS` 与读取缓存引擎

**Files:**
- Create: `lib/shared/system-config-schema.ts`
- Create: `server/services/system/config.ts`
- Test: `tests/unit/system/system-config.test.ts`

**Interfaces:**
- Consumes: `prisma.systemConfig`、`RESOURCE` / `ACTION` / `hasPermission`、`audit`。
- Produces（后续批次与 Task 4 依赖的精确签名）：
  - `ConfigScope = "system" | "ai" | "operationLog"`；`ConfigValueType`（见代码）。
  - `ConfigSpec`（字段：`key, scope, group, label, description, valueType, defaultValue, envKey?, schema, writePermission, unit?, placeholder?`）。
  - `CONFIG_SPECS: readonly ConfigSpec[]`（22 项）、`getConfigSpec(key: string): ConfigSpec | undefined`。
  - `ensureConfigFresh(): Promise<void>`、`getConfig<T = unknown>(key: string): T`、`parseEnvValue(spec: ConfigSpec, raw: string): unknown`（纯函数）、`_resetConfigCacheForTests(): void`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/system/system-config.test.ts`（本文件在 Task 4 会继续追加写/重置用例）：

~~~ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async () => [] as Array<{ key: string; value: unknown }>),
  upsert: vi.fn(async () => ({})),
  deleteMany: vi.fn(async () => ({ count: 0 })),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: mocks.findMany, upsert: mocks.upsert, deleteMany: mocks.deleteMany },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ systemConfig: { upsert: mocks.upsert, deleteMany: mocks.deleteMany } })
    ),
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

import { CONFIG_SPECS, getConfigSpec } from "@/lib/shared/system-config-schema";
import { ensureConfigFresh, getConfig, _resetConfigCacheForTests } from "@/server/services/system/config";

describe("参数引擎 CONFIG_SPECS 与读取缓存", () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    _resetConfigCacheForTests();
    vi.clearAllMocks();
    mocks.findMany.mockResolvedValue([]);
  });
  afterEach(() => { process.env = { ...OLD_ENV }; });

  it("共 23 个白名单参数且 scope 数量正确（system=10, operationLog=1, ai=12）", () => {
    expect(CONFIG_SPECS).toHaveLength(23);
    expect(CONFIG_SPECS.filter((s) => s.scope === "system")).toHaveLength(10);
    expect(CONFIG_SPECS.filter((s) => s.scope === "operationLog")).toHaveLength(1);
    expect(CONFIG_SPECS.filter((s) => s.scope === "ai")).toHaveLength(12);
  });

  it("三级回退 DB 覆盖 > env > 默认；缓存 TTL 内只查一次库", async () => {
    process.env.MESSAGE_ARCHIVE_AFTER_DAYS = "120";
    mocks.findMany.mockResolvedValue([{ key: "message.archiveAfterReadDays", value: 60 }]);
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(60);
    await ensureConfigFresh();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);

    _resetConfigCacheForTests();
    mocks.findMany.mockResolvedValue([]);
    await ensureConfigFresh();
    expect(getConfig("message.archiveAfterReadDays")).toBe(120);
    delete process.env.MESSAGE_ARCHIVE_AFTER_DAYS;
    expect(getConfig("message.archiveAfterReadDays")).toBe(90);
  });

  it("DB 覆盖值不符合 Zod 约束时回退默认且写权限声明存在", async () => {
    mocks.findMany.mockResolvedValue([{ key: "operationLog.retentionYears", value: 1 }]);
    await ensureConfigFresh();
    expect(getConfig("operationLog.retentionYears")).toBe(5);
    expect(getConfigSpec("operationLog.retentionYears")?.writePermission).toEqual({ resource: "OPERATION_LOG", action: "UPDATE" });
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/system-config.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `system-config-schema.ts` 与 `config.ts` 读取侧**

1. 创建 `lib/shared/system-config-schema.ts`（22 项完整定义，`writePermission` 按 scope 设置）：

~~~ts
import { z } from "zod";
import { ACTION, RESOURCE, type Action, type Resource } from "./permissions";

export type ConfigScope = "system" | "ai" | "operationLog";
export type ConfigValueType = "number" | "daysList" | "boolean" | "budgetMode" | "modelPrices" | "decimal" | "nullableDecimal";

export type ConfigSpec = {
  key: string;
  scope: ConfigScope;
  group: string;
  label: string;
  description: string;
  valueType: ConfigValueType;
  defaultValue: unknown;
  envKey?: string;
  schema: z.ZodTypeAny;
  writePermission: { resource: Resource; action: Action };
  unit?: string;
  placeholder?: string;
};

const sysPerm = { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.UPDATE };
const aiPerm = { resource: RESOURCE.AI_USAGE, action: ACTION.UPDATE };
const auditPerm = { resource: RESOURCE.OPERATION_LOG, action: ACTION.UPDATE };
const intRange = (min: number, max: number) => z.number().int().min(min).max(max);
const daysListSchema = z.array(intRange(1, 365)).min(1).max(5).transform((arr) => [...new Set(arr)].sort((a, b) => b - a));
const nonNegPriceStr = z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) <= 1000);
const modelPricesSchema = z.record(z.string().min(1).max(64), z.object({ cacheHit: nonNegPriceStr, cacheMiss: nonNegPriceStr, completion: nonNegPriceStr }));

const DEFAULT_MODEL_PRICES = {
  "deepseek-flash": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
  "deepseek-chat": { cacheHit: "0.006", cacheMiss: "0.30", completion: "1.20" },
  "deepseek-v4-pro": { cacheHit: "0.044", cacheMiss: "1.32", completion: "3.96" },
};

export const CONFIG_SPECS: readonly ConfigSpec[] = [
  { key: "contract.expireRemindDays", scope: "system", group: "业务提醒", label: "合同到期提醒档位", description: "合同到期前 N 天触发提醒（逗号分隔档位），下个整点任务生效", valueType: "daysList", defaultValue: [30, 7, 1], schema: daysListSchema, writePermission: sysPerm, unit: "天" },
  { key: "invoice.overdueRemindDays", scope: "system", group: "业务提醒", label: "发票逾期提醒天数", description: "发票开具超过 N 天未足额回款时触发逾期提醒", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "certificate.expireRemindDays", scope: "system", group: "业务提醒", label: "证书临期提醒档位", description: "员工证书到期前提醒档位（逗号分隔）；已过期证书按原规则补发", valueType: "daysList", defaultValue: [30, 15, 7], schema: daysListSchema, writePermission: sysPerm, unit: "天" },
  { key: "linkage.noInvoiceDays", scope: "system", group: "业务提醒", label: "生效后未开票提醒天数", description: "合同生效满 N 天仍无已开票发票时触发联动提醒与预警", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "linkage.invoicePaymentGapDays", scope: "system", group: "业务提醒", label: "开票后回款缺口提醒天数", description: "最新发票开具满 N 天且回款缺口超 20% 时触发联动提醒", valueType: "number", defaultValue: 30, schema: intRange(1, 365), writePermission: sysPerm, unit: "天" },
  { key: "reminder.cooldownDays", scope: "system", group: "业务提醒", label: "提醒冷却天数", description: "续签提醒与联动补盲同一接收人的重复提醒冷却间隔（关键变化除外）", valueType: "number", defaultValue: 14, schema: intRange(1, 90), writePermission: sysPerm, unit: "天" },
  { key: "message.archiveAfterReadDays", scope: "system", group: "消息留存", label: "已读自动归档天数", description: "消息已读满 N 天后由定时任务移入归档表", valueType: "number", defaultValue: 90, envKey: "MESSAGE_ARCHIVE_AFTER_DAYS", schema: intRange(7, 3650), writePermission: sysPerm, unit: "天" },
  { key: "message.purgeDeletedAfterDays", scope: "system", group: "消息留存", label: "软删消息自动清除天数", description: "用户软删的消息满 N 天后永久物理清除", valueType: "number", defaultValue: 30, envKey: "MESSAGE_RECYCLE_PURGE_DAYS", schema: intRange(1, 3650), writePermission: sysPerm, unit: "天" },
  { key: "security.userLockMinutes", scope: "system", group: "安全策略", label: "账号首次锁定时长", description: "连续登录失败达到阈值后的首次锁定时长", valueType: "number", defaultValue: 15, schema: intRange(5, 1440), writePermission: sysPerm, unit: "分钟" },
  { key: "security.userMaxFails", scope: "system", group: "安全策略", label: "连续失败锁定阈值", description: "连续登录失败多少次后锁定账号", valueType: "number", defaultValue: 5, schema: intRange(3, 20), writePermission: sysPerm, unit: "次" },
  { key: "operationLog.retentionYears", scope: "operationLog", group: "数据留存", label: "操作日志保留年限", description: "仅保留最近 N 年操作日志，超期日志先压缩归档到 MinIO 再删除（最低 3 年）", valueType: "number", defaultValue: 5, schema: intRange(3, 10), writePermission: auditPerm, unit: "年" },
  { key: "ai.enabled", scope: "ai", group: "AI 功能开关", label: "启用 AI 全局功能", description: "总开关（删除数据库设置后回退 DEEPSEEK_ENABLED 环境变量）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.prefillEnabled", scope: "ai", group: "AI 功能开关", label: "启用合同表单预填", description: "合同 PDF 智能预填开关（回退 DEEPSEEK_PREFILL_ENABLED）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_PREFILL_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.reviewEnabled", scope: "ai", group: "AI 功能开关", label: "启用合同正文研判", description: "合同原件风险研判开关（回退 DEEPSEEK_REVIEW_ENABLED）", valueType: "boolean", defaultValue: true, envKey: "DEEPSEEK_REVIEW_ENABLED", schema: z.boolean(), writePermission: aiPerm },
  { key: "ai.prefillHourlyLimit", scope: "ai", group: "AI 调用限额", label: "预填每小时限额", description: "同一用户每小时可发起合同预填任务上限", valueType: "number", defaultValue: 30, schema: intRange(1, 1000), writePermission: aiPerm, unit: "次/小时" },
  { key: "ai.reviewHourlyLimit", scope: "ai", group: "AI 调用限额", label: "研判每小时限额", description: "同一用户每小时可发起合同研判任务上限", valueType: "number", defaultValue: 20, schema: intRange(1, 1000), writePermission: aiPerm, unit: "次/小时" },
  { key: "ai.modelPricesUsdPer1M", scope: "ai", group: "模型单价", label: "模型 Token 单价表 (USD/1M)", description: "按模型设置缓存命中、未命中与输出单价", valueType: "modelPrices", defaultValue: DEFAULT_MODEL_PRICES, schema: modelPricesSchema, writePermission: aiPerm, unit: "USD/1M" },
  { key: "ai.dailyCostLimitUsd", scope: "ai", group: "月度预算", label: "每日成本上限护栏 (USD)", description: "所有真实 AI 出站（含 OCR）的东八区自然日成本保守上限（回退 AI_DAILY_COST_LIMIT_USD 环境变量）", valueType: "decimal", defaultValue: "5", envKey: "AI_DAILY_COST_LIMIT_USD", schema: z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) > 0 && Number(s) <= 100000), writePermission: aiPerm, unit: "USD/日" },
  { key: "ai.ocrPriceUsdPerPage", scope: "ai", group: "模型单价", label: "OCR 每页单价 (USD)", description: "OCR 页数成本估算单价（美元/页）", valueType: "decimal", defaultValue: "0.000225", schema: nonNegPriceStr.refine((s) => Number(s) <= 10), writePermission: aiPerm, unit: "USD/页" },
  { key: "ai.monthlyBudgetUsd", scope: "ai", group: "月度预算", label: "月度预算上限 (USD)", description: "自然月 AI 成本预算上限，留空表示不限；开启硬拦截时必填大于 0", valueType: "nullableDecimal", defaultValue: null, schema: z.union([z.null(), z.string().regex(/^\d+(\.\d+)?$/).refine((s) => Number(s) > 0 && Number(s) <= 1_000_000)]), writePermission: aiPerm, unit: "USD" },
  { key: "ai.budgetMode", scope: "ai", group: "月度预算", label: "超预算处理模式", description: "WARN 仅告警（默认）；BLOCK 达到预算后拒绝新 AI 上游调用（缓存命中仍免费放行）", valueType: "budgetMode", defaultValue: "WARN", schema: z.enum(["WARN", "BLOCK"]), writePermission: aiPerm },
  { key: "ai.budgetWarnPercent", scope: "ai", group: "月度预算", label: "预算预警比例 (%)", description: "本月成本占预算比例达到该百分比时预警", valueType: "number", defaultValue: 80, schema: intRange(50, 100), writePermission: aiPerm, unit: "%" },
  { key: "ai.usageDetailRetentionDays", scope: "ai", group: "明细留存", label: "AI 用量明细保留天数", description: "超期明细先汇总写入长期日统计表再删除，历史趋势不受影响", valueType: "number", defaultValue: 180, schema: intRange(30, 730), writePermission: aiPerm, unit: "天" },
];

export function getConfigSpec(key: string): ConfigSpec | undefined {
  return CONFIG_SPECS.find((s) => s.key === key);
}
~~~

2. 创建 `server/services/system/config.ts`（读取缓存侧；写入函数在 Task 4 追加）：

~~~ts
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { getConfigSpec, type ConfigSpec } from "@/lib/shared/system-config-schema";

const CACHE_TTL_MS = 15_000;
let cache: { loadedAt: number; overrides: Map<string, unknown> } | null = null;
let inflight: Promise<void> | null = null;

export function _resetConfigCacheForTests(): void {
  cache = null;
  inflight = null;
}

export function parseEnvValue(spec: ConfigSpec, raw: string): unknown {
  if (spec.valueType === "boolean") return raw !== "false";
  if (spec.valueType === "number") return Number(raw);
  if (spec.valueType === "daysList") return raw.split(",").map((s) => Number(s.trim()));
  return raw;
}

async function loadOverridesIntoCache(): Promise<void> {
  const rows = await prisma.systemConfig.findMany();
  cache = { loadedAt: Date.now(), overrides: new Map(rows.map((r) => [r.key, r.value as unknown])) };
}

export async function ensureConfigFresh(): Promise<void> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return;
  if (!inflight) {
    inflight = loadOverridesIntoCache().finally(() => { inflight = null; });
  }
  return inflight;
}

export function getConfig<T = unknown>(key: string): T {
  const spec = getConfigSpec(key);
  if (!spec) throw new ApiError(ERROR_CODES.NOT_FOUND, `未注册的系统参数: ${key}`, 404);
  const candidates: Array<{ source: string; raw: unknown }> = [];
  if (cache?.overrides.has(key)) candidates.push({ source: "db", raw: cache.overrides.get(key) });
  if (spec.envKey && process.env[spec.envKey]) {
    candidates.push({ source: "env", raw: parseEnvValue(spec, process.env[spec.envKey]!) });
  }
  candidates.push({ source: "default", raw: spec.defaultValue });
  for (const c of candidates) {
    const parsed = spec.schema.safeParse(c.raw);
    if (parsed.success) return parsed.data as T;
    if (c.source !== "default") console.warn(`[system-config] 参数 ${key} 的 ${c.source} 值非法，回退下一级`);
  }
  return spec.defaultValue as T;
}
~~~

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/system/system-config.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/system-config-schema.ts server/services/system/config.ts tests/unit/system/system-config.test.ts
git commit -m "feat(config): 新增 22 项系统参数白名单与三级回退读取缓存"
~~~

---

### Task 4: 参数写入 / 重置 service（权限、跨字段约束与审计）

**Files:**
- Modify: `server/services/system/config.ts`
- Test: `tests/unit/system/system-config.test.ts`（追加 describe 块）

**Interfaces:**
- Consumes: Task 3 的 `CONFIG_SPECS`、`getConfigSpec`、`getConfig`、`ensureConfigFresh`、`_resetConfigCacheForTests`。
- Produces:
  - `ConfigItemView = { key: string; scope: ConfigScope; group: string; label: string; description: string; valueType: ConfigValueType; unit?: string; currentValue: unknown; defaultValue: unknown; source: "db" | "env" | "default"; updatedAt: string | null; updatedByName: string | null }`
  - `listConfigsByScope(actor: SessionUser, scope: ConfigScope): Promise<ConfigItemView[]>`（校验对应 scope READ 权限：`system`→`SYSTEM_CONFIG.READ`、`ai`→`AI_USAGE.READ`、`operationLog`→`OPERATION_LOG.READ`）
  - `writeConfigOverrides(actor: SessionUser, values: Record<string, unknown>): Promise<{ updatedKeys: string[] }>`
  - `resetConfigOverrides(actor: SessionUser, keys: string[]): Promise<{ resetKeys: string[] }>`
  - `assertCrossFieldRules(merged: Record<string, unknown>): void`（纯函数，供单测直接测）

- [ ] **Step 1: 在 `tests/unit/system/system-config.test.ts` 末尾追加失败测试**

先把文件顶部的 `import { ... } from "@/server/services/system/config"` 扩展加上 `writeConfigOverrides`、`resetConfigOverrides`、`listConfigsByScope`、`assertCrossFieldRules`，`prisma` mock 中补充 `user: { findMany: vi.fn(async () => [{ id: "admin-1", name: "管理员" }]) }`（若 `$transaction` 内使用 `audit` 已 mock 即可），然后追加：

~~~ts
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

describe("参数写入与重置", () => {
  const SYS = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;
  beforeEach(() => {
    _resetConfigCacheForTests();
    _resetRuntimePermissionsForTests();
    setRuntimePermissions("ADMIN", [
      { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.UPDATE] },
      { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] },
    ]);
  });

  it("无写权限的 key 混入 patch 时整体 403 且不调用事务", async () => {
    await expect(
      writeConfigOverrides(SYS, { "contract.expireRemindDays": [15, 5], "ai.enabled": false })
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("BLOCK 模式必须配置大于 0 的预算金额", () => {
    expect(() => assertCrossFieldRules({ "ai.budgetMode": "BLOCK", "ai.monthlyBudgetUsd": null })).toThrow();
    expect(() => assertCrossFieldRules({ "ai.budgetMode": "BLOCK", "ai.monthlyBudgetUsd": "100" })).not.toThrow();
  });

  it("合法写入执行 upsert 并立即刷新缓存生效", async () => {
    mocks.upsert.mockImplementation(async (args: { where: { key: string }; create: { value: unknown } }) => {
      mocks.findMany.mockResolvedValue([{ key: args.where.key, value: args.create.value }]);
      return {};
    });
    const r = await writeConfigOverrides(SYS, { "contract.expireRemindDays": [14, 3] });
    expect(r.updatedKeys).toEqual(["contract.expireRemindDays"]);
    expect(getConfig("contract.expireRemindDays")).toEqual([14, 3]);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/system-config.test.ts`
Expected: 新增用例 FAIL。

- [ ] **Step 3: 在 `config.ts` 追加实现**

在 `server/services/system/config.ts` 中 import `audit`、`hasPermission`、`ACTION, RESOURCE`、`type SessionUser`、`CONFIG_SPECS` 和类型，追加：

~~~ts
export type ConfigItemView = {
  key: string; scope: ConfigScope; group: string; label: string; description: string; valueType: ConfigValueType;
  unit?: string; currentValue: unknown; defaultValue: unknown; source: "db" | "env" | "default";
  updatedAt: string | null; updatedByName: string | null;
};

function scopeReadResource(scope: ConfigScope) {
  if (scope === "ai") return RESOURCE.AI_USAGE;
  if (scope === "operationLog") return RESOURCE.OPERATION_LOG;
  return RESOURCE.SYSTEM_CONFIG;
}

function resolveEffective(spec: ConfigSpec): { value: unknown; source: "db" | "env" | "default" } {
  if (cache?.overrides.has(spec.key)) {
    const p = spec.schema.safeParse(cache.overrides.get(spec.key));
    if (p.success) return { value: p.data, source: "db" };
  }
  if (spec.envKey && process.env[spec.envKey]) {
    const p = spec.schema.safeParse(parseEnvValue(spec, process.env[spec.envKey]!));
    if (p.success) return { value: p.data, source: "env" };
  }
  return { value: spec.defaultValue, source: "default" };
}

export function assertCrossFieldRules(merged: Record<string, unknown>): void {
  if (merged["ai.budgetMode"] === "BLOCK") {
    const b = merged["ai.monthlyBudgetUsd"];
    if (typeof b !== "string" || !(Number(b) > 0)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "开启预算硬拦截前必须设置大于 0 的月度预算金额", 400);
    }
  }
}

function assertCanWrite(actor: SessionUser, spec: ConfigSpec): void {
  if (!hasPermission(actor.roleCode, spec.writePermission.resource, spec.writePermission.action)) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `无权限修改参数「${spec.label}」`, 403);
  }
}

export async function listConfigsByScope(actor: SessionUser, scope: ConfigScope): Promise<ConfigItemView[]> {
  if (!hasPermission(actor.roleCode, scopeReadResource(scope), ACTION.READ)) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "无权限查看该组系统参数", 403);
  }
  await ensureConfigFresh();
  const specs = CONFIG_SPECS.filter((s) => s.scope === scope);
  const userIds = [...new Set(CONFIG_SPECS.map(() => "").filter(Boolean))];
  void userIds;
  const dbRows = await prisma.systemConfig.findMany({ where: { key: { in: specs.map((s) => s.key) } } });
  const dbMap = new Map(dbRows.map((r) => [r.key, r]));
  const updIds = [...new Set(dbRows.map((r) => r.updatedById).filter((x): x is string => Boolean(x)))];
  const users = updIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: updIds } }, select: { id: true, name: true } }) : [];
  const nameMap = new Map(users.map((u) => [u.id, u.name]));
  return specs.map((spec) => {
    const row = dbMap.get(spec.key);
    // 若 DB 值非法回退 env/默认时 source 也应如实反映
    const eff = resolveEffective(spec);
    return {
      key: spec.key, scope: spec.scope, group: spec.group, label: spec.label, description: spec.description,
      valueType: spec.valueType, ...(spec.unit ? { unit: spec.unit } : {}),
      currentValue: eff.value, defaultValue: spec.defaultValue, source: eff.source,
      updatedAt: row ? row.updatedAt.toISOString() : null,
      updatedByName: row?.updatedById ? (nameMap.get(row.updatedById) ?? null) : null,
    };
  });
}

export async function writeConfigOverrides(actor: SessionUser, values: Record<string, unknown>): Promise<{ updatedKeys: string[] }> {
  await ensureConfigFresh();
  const entries = Object.entries(values);
  if (entries.length === 0) return { updatedKeys: [] };
  const specs = entries.map(([k, v]) => {
    const spec = getConfigSpec(k);
    if (!spec) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未知参数: ${k}`, 400);
    assertCanWrite(actor, spec);
    const parsed = spec.schema.safeParse(v);
    if (!parsed.success) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `参数「${spec.label}」取值不合法：${parsed.error.issues[0]?.message ?? ""}`, 400);
    return { spec, value: parsed.data as unknown };
  });
  const merged: Record<string, unknown> = {};
  for (const s of CONFIG_SPECS) merged[s.key] = resolveEffective(s).value;
  for (const e of specs) merged[e.spec.key] = e.value;
  assertCrossFieldRules(merged);

  await prisma.$transaction(async (tx) => {
    for (const { spec, value } of specs) {
      const before = resolveEffective(spec).value;
      await tx.systemConfig.upsert({
        where: { key: spec.key },
        create: { key: spec.key, value: value as Prisma.InputJsonValue, updatedById: actor.id },
        update: { value: value as Prisma.InputJsonValue, updatedById: actor.id },
      });
      await audit(tx, {
        actorId: actor.id, action: "SYSTEM_CONFIG_UPDATE", entity: "SystemConfig", entityId: spec.key,
        before: { value: before }, after: { value, category: spec.scope, label: spec.label },
      });
    }
  });
  await loadOverridesIntoCache();
  return { updatedKeys: specs.map((s) => s.spec.key) };
}

export async function resetConfigOverrides(actor: SessionUser, keys: string[]): Promise<{ resetKeys: string[] }> {
  await ensureConfigFresh();
  const specs = [...new Set(keys)].map((k) => {
    const spec = getConfigSpec(k);
    if (!spec) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未知参数: ${k}`, 400);
    assertCanWrite(actor, spec);
    return spec;
  });
  if (specs.length === 0) return { resetKeys: [] };
  const merged: Record<string, unknown> = {};
  for (const s of CONFIG_SPECS) merged[s.key] = resolveEffective(s).value;
  for (const s of specs) {
    const envVal = s.envKey && process.env[s.envKey] ? parseEnvValue(s, process.env[s.envKey]!) : undefined;
    const ep = envVal !== undefined ? s.schema.safeParse(envVal) : null;
    merged[s.key] = ep?.success ? ep.data : s.defaultValue;
  }
  assertCrossFieldRules(merged);
  await prisma.$transaction(async (tx) => {
    for (const spec of specs) {
      const before = resolveEffective(spec).value;
      await tx.systemConfig.deleteMany({ where: { key: spec.key } });
      await audit(tx, {
        actorId: actor.id, action: "SYSTEM_CONFIG_RESET", entity: "SystemConfig", entityId: spec.key,
        before: { value: before }, after: { value: merged[spec.key], category: spec.scope, label: spec.label },
      });
    }
  });
  await loadOverridesIntoCache();
  return { resetKeys: specs.map((s) => s.key) };
}
~~~

同时把文件顶部的 `import { getConfigSpec, type ConfigSpec }` 补上 `CONFIG_SPECS, type ConfigScope, type ConfigValueType` 和 `import type { Prisma } from "@prisma/client";`（删除上面代码片段里占位用的两行无意义 `userIds` 变量——写文件时直接去掉那两行）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/system/system-config.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/system/config.ts tests/unit/system/system-config.test.ts
git commit -m "feat(config): 实现参数在线写入与恢复默认事务及审计"
~~~

---

### Task 5: 任务注册表 `JOB_REGISTRY` 与 `JobRun` 执行器

**Files:**
- Create: `server/jobs/registry.ts`
- Create: `server/services/system/jobs.ts`
- Test: `tests/unit/system/job-executor.test.ts`

**Interfaces:**
- Consumes: 各 `server/jobs/*` 业务函数（不 import `runner.ts` 顶层以防循环依赖：`contract-expiring` / `invoice-overdue` 在 `run` 闭包内 `await import("./runner")` 动态引入）。
- Produces:
  - `JobRunContext = { now: Date; actorId?: string; jobRunId: string }`、`JobHandlerResult = { created?: number; scanned?: number; updated?: number; summary?: Record<string, unknown>; error?: string }`、`JobDefinition`（字段见代码）。
  - `JOB_DEFINITIONS: readonly JobDefinition[]`（本 Task 先含 14 个现有 job；`audit-log-archive` 在 Batch 5 加入）、`getJobDefinition(code: string): JobDefinition | undefined`。
  - `executeJob(opts: { code: string; triggerType: "CRON" | "MANUAL"; actorId?: string; batchId?: string; force?: boolean }): Promise<{ skipped: boolean; reason?: string; nextRunAt?: string | null; jobRun: JobRun | null }>`。
  - `reclaimTimedOutRuns(jobName?: string): Promise<number>`、`computeNextEligibleAt(job: JobDefinition): Promise<string | null>`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/system/job-executor.test.ts`（用 `vi.mock("@/server/jobs/registry")` 注入一个测试任务，隔离真实业务）：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { JobDefinition } from "@/server/jobs/registry";

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 0 })),
  create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "jr-1", ...args.data })),
  update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "jr-1", status: "SUCCESS", ...args.data })),
  findFirst: vi.fn(async () => null as { finishedAt: Date | null } | null),
  fakeRun: vi.fn(async () => ({ created: 2, scanned: 10 })),
  audit: vi.fn(async () => ({})),
}));

const fakeJob: JobDefinition = {
  code: "test-job", name: "测试任务", description: "测试", scheduleText: "手动",
  timeoutMs: 10 * 60_000, inRunAll: true, minIntervalHours: 24, manualEnabled: true,
  run: (...args: unknown[]) => mocks.fakeRun(...args) as never,
};

vi.mock("@/server/jobs/registry", () => ({
  JOB_DEFINITIONS: [fakeJob],
  getJobDefinition: (code: string) => (code === "test-job" ? fakeJob : undefined),
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    jobRun: {
      updateMany: mocks.updateMany, create: mocks.create, update: mocks.update, findFirst: mocks.findFirst,
      findMany: vi.fn(async () => []), count: vi.fn(async () => 0),
    },
  },
}));

import { executeJob, computeNextEligibleAt } from "@/server/services/system/jobs";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";

describe("JobRun 执行器", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue(null);
    mocks.fakeRun.mockResolvedValue({ created: 2, scanned: 10 });
  });

  it("未满 minIntervalHours 且无 force 时跳过且不插入 RUNNING", async () => {
    mocks.findFirst.mockResolvedValueOnce({ finishedAt: new Date(Date.now() - 60 * 60_000) }); // 1 小时前刚成功过
    const r = await executeJob({ code: "test-job", triggerType: "CRON" });
    expect(r.skipped).toBe(true);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.fakeRun).not.toHaveBeenCalled();
  });

  it("正常执行落 SUCCESS、真实 durationMs 并在 MANUAL 时写审计", async () => {
    const r = await executeJob({ code: "test-job", triggerType: "MANUAL", actorId: "u1" });
    expect(r.skipped).toBe(false);
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({ data: { status: "RUNNING", jobName: "test-job", triggerType: "MANUAL" } });
    const lastUpdate = mocks.update.mock.calls.at(-1)?.[0] as { data: { status: string; durationMs: number; created: number } };
    expect(lastUpdate.data.status).toBe("SUCCESS");
    expect(lastUpdate.data.created).toBe(2);
    expect(typeof lastUpdate.data.durationMs).toBe("number");
    expect(mocks.audit).toHaveBeenCalled();
  });

  it("业务抛异常时落 FAILED 且不向外抛出未捕获异常", async () => {
    mocks.fakeRun.mockRejectedValueOnce(new Error("boom-fail"));
    const r = await executeJob({ code: "test-job", triggerType: "MANUAL", actorId: "u1" });
    const lastUpdate = mocks.update.mock.calls.at(-1)?.[0] as { data: { status: string; errorMessage: string } };
    expect(lastUpdate.data.status).toBe("FAILED");
    expect(lastUpdate.data.errorMessage).toContain("boom-fail");
    expect(r.jobRun).toBeTruthy();
  });

  it("computeNextEligibleAt 按最近一次成功时间加最小间隔计算", async () => {
    const finishedAt = new Date(Date.now() - 1 * 3600_000);
    mocks.findFirst.mockResolvedValueOnce({ finishedAt });
    const next = await computeNextEligibleAt(fakeJob);
    expect(next).toBe(new Date(finishedAt.getTime() + 24 * 3600_000).toISOString());
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/job-executor.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `registry.ts` 与 `jobs.ts` 执行核心**

1. 创建 `server/jobs/registry.ts`：
   - 定义并导出 `JobRunContext`、`JobHandlerResult`、`JobDefinition`。
   - 写私有 helper `wrap(res: { created?: number; scanned?: number; updated?: number; error?: string } & Record<string, unknown>): JobHandlerResult`：提取 `created/scanned/updated/error`，把不含 `durationMs` 的统计字段或整个对象（去掉 `durationMs` 防误导）放进 `summary`。
   - 导出 `JOB_DEFINITIONS: readonly JobDefinition[]` 按序包含 14 个现有 job：
     - `contract-expiring`（合同到期提醒，`run` 内 `await import("./runner")` 调 `contractExpiringJob(ctx.now)`）、`invoice-overdue`（发票逾期提醒，同理调 `invoiceOverdueJob(ctx.now)`）、`contract-auto-publish`（合同自动发布，调 `tickPublishableDrafts()`）、`contract-auto-complete`（合同自动完结，调 `tickCompletionCandidates(ctx.now)`）、`contract-stale-notify`（合同过期未结清提醒，调 `tickStaleContracts(ctx.now)`）、`message-archive`（消息归档，调 `runMessageArchive(ctx.now)` 映射 `{ created: r.archived, scanned: r.batch, summary: { archived: r.archived } }`）、`message-recycle-purge`（软删消息清除，调 `runMessageRecyclePurge(ctx.now)` 映射 `{ updated: r.purged, scanned: r.batch }`）、`certificate-expiry-check`（证书到期检查，调 `runCertificateExpiryCheck(ctx.now)` 映射 `{ created: r.sent, scanned: r.scanned, summary: { ...r }, error: r.errors > 0 ? \`\${r.errors} 条处理失败\` : undefined }`）、`aging-snapshot`（账龄快照，调 `runAgingSnapshot(ctx.now)` 映射 `{ updated: r.upserted }`）、`risk-score-snapshot`（合同风险快照，调 `runRiskScoreSnapshot(ctx.now)` 用 `wrap`）、`contract-renewal-remind`（续签提醒，调 `runContractRenewalRemind(ctx.now)` 用 `wrap`）、`daily-linkage-check`（联动补盲检查，调 `runDailyLinkageCheck(ctx.now)` 用 `wrap`）、`ai-maintenance`（AI 缓存与用量维护，`inRunAll: true, minIntervalHours: 24`，调 `runAiMaintenance(ctx.now)` 用 `wrap`）、`ai-task-worker`（AI 异步任务队列，调 `runScheduledAiWorker()` 用 `wrap`）。
     - 全部 `inRunAll: true`、`manualEnabled: true`（定时任务都可手动单跑，`ai-task-worker` 也允许）、`timeoutMs: 15 * 60_000`（`ai-task-worker` 设 `timeoutMs: 15 * 60_000` 足够，`message-archive` 等默认），`scheduleText` 写中文调度说明（如 `"每小时整点随 run-all 执行"`，`ai-maintenance` 写 `"每 24 小时一次（随每小时 run-all 节流检查）"`）。
   - 导出 `getJobDefinition(code)`。

2. 创建 `server/services/system/jobs.ts`：
   - `reclaimTimedOutRuns(jobName?)`：查 `jobName` 对应注册表（无参数时遍历注册表算各自超时——简单实现：若传 `jobName` 用该 job 的 `timeoutMs`，不传则取 `minTimeoutMs` 或直接按 30 分钟全局最小兜底；推荐在 `executeJob` 内单 job 按自身 `timeoutMs` 调用，列表接口对每个超时任务批量回收）；`updateMany({ where: { ...(jobName ? { jobName } : {}), status: "RUNNING", startedAt: { lt: cutoff } }, data: { status: "TIMEOUT", finishedAt: now, errorMessage: "执行超过超时阈值，系统判定超时释放" } })` 返回 `count`。
   - `computeNextEligibleAt(job)`：若 `!job.minIntervalHours` 返回 `null`；查 `prisma.jobRun.findFirst({ where: { jobName: job.code, status: { in: ["SUCCESS", "PARTIAL"] } }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } })`；无则 `null`，有则 `new Date(r.finishedAt.getTime() + job.minIntervalHours * 3600_000)`，若早于当前时间返回 `null`（已到期可立即跑），否则返回 ISO 字符串。
   - `executeJob(opts)`：按测试断言流程实现（未注册抛 400；`MANUAL && !manualEnabled` 抛 400；`reclaimTimedOutRuns(opts.code)`；非 `force` 且节流未到 → 返回 `{ skipped: true, reason: "距上次执行未满最小间隔", nextRunAt, jobRun: null }`；`create` RUNNING 行捕获 `P2002`（检查 `(e as { code?: string }).code === "P2002"`）：手动抛 `ApiError(ERROR_CODES.CONFLICT, "该任务正在执行中，请稍后重试", 409)`，cron 返回 `{ skipped: true, reason: "任务正在执行中", jobRun: null }`；执行 `t0 = Date.now()`，`try { const res = await job.run({ now: new Date(), actorId: opts.actorId, jobRunId: running.id }); }` 更新状态 `res.error ? "PARTIAL" : "SUCCESS"`、写 `finishedAt/durationMs/scanned/created/updated/summary`；`catch` 写 `FAILED/errorMessage`；返回前若更新对象缺失（mock 返回 `{...args.data}` 已含状态）用 `updated` 作为 `jobRun` 返回；`MANUAL` 且非 skipped 时 `await audit(prisma, { actorId: opts.actorId ?? "system", action: "JOB_TRIGGER_MANUAL", entity: "JobRun", entityId: running.id, after: { jobName: opts.code, status: finalStatus, durationMs } })`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/system/job-executor.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/jobs/registry.ts server/services/system/jobs.ts tests/unit/system/job-executor.test.ts
git commit -m "feat(jobs): 新增任务注册表与 JobRun 执行包装器"
~~~

---

### Task 6: `runAllJobs` 委托注册表、`job-auth` 双通道与 `/api/jobs/*` 统一改造

**Files:**
- Create: `server/auth/job-auth.ts`
- Modify: `server/services/system/jobs.ts`（追加 `runAllJobsViaRegistry` 与 `listJobRuns`）
- Modify: `server/jobs/runner.ts`（`JobResult` 加可选 `skipped?: boolean`；`runAllJobs` 改为委托注册表；保留 `contractExpiringJob` / `invoiceOverdueJob` 导出）
- Modify: `app/api/jobs/run-all/route.ts`、`app/api/jobs/[job]/route.ts`、`app/api/jobs/certificates/expire-check/route.ts`
- Test: `tests/unit/system/job-auth.test.ts` 与 `tests/unit/system/run-all-registry.test.ts`

**Interfaces:**
- Consumes: `getJobDefinition` / `JOB_DEFINITIONS`、`executeJob`、现有 `requireSession` 与 `requirePermission`。
- Produces:
  - `assertCronOrPermission(req: Request, permission?: { resource: Resource; action: Action }): Promise<{ via: "cron" } | { via: "session"; user: SessionUser }>`。
  - `runAllJobsViaRegistry(opts: { now?: Date; triggerType: "CRON" | "MANUAL"; actorId?: string }): Promise<JobResult[]>`。
  - `listJobRuns(user: SessionUser, params: { page: number; pageSize: number; jobName?: string; status?: string; triggerType?: string; batchId?: string; from?: Date; to?: Date }): Promise<{ list: Array<Record<string, unknown> & { triggeredByName: string | null }>; total: number; page: number; pageSize: number }>`（`SYSTEM_OPS.READ`；行字段转 ISO 字符串并附 `triggeredByName`）。
  - `server/jobs/runner.ts` 的 `runAllJobs(now = new Date())` 改为调用 `runAllJobsViaRegistry({ now, triggerType: "CRON" })`（保留 `runAllJobs` 函数签名不变）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/system/job-auth.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sessionMock = vi.hoisted(() => ({ current: null as { id: string; roleCode: string } | null }));
vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => {
    if (!sessionMock.current) throw Object.assign(new Error("请先登录"), { status: 401 });
    return sessionMock.current;
  }),
}));

import { assertCronOrPermission } from "@/server/auth/job-auth";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";

describe("job 双通道鉴权", () => {
  const OLD = process.env.CRON_SECRET;
  beforeEach(() => { _resetRuntimePermissionsForTests(); sessionMock.current = null; process.env.CRON_SECRET = "s3cret"; });
  afterEach(() => { if (OLD === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = OLD; });

  it("支持 Authorization Bearer 与 x-cron-secret 两种头", async () => {
    expect((await assertCronOrPermission(new Request("http://x", { headers: { Authorization: "Bearer s3cret" } }))).via).toBe("cron");
    expect((await assertCronOrPermission(new Request("http://x", { headers: { "x-cron-secret": "s3cret" } }))).via).toBe("cron");
  });

  it("无 secret 头时走 session 并要求 SYSTEM_OPS.UPDATE 权限", async () => {
    sessionMock.current = { id: "u-ops", roleCode: "OPS" };
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }]);
    await expect(assertCronOrPermission(new Request("http://x"))).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.UPDATE] }]);
    const r = await assertCronOrPermission(new Request("http://x"));
    expect(r.via).toBe("session");
  });
});
~~~

创建 `tests/unit/system/run-all-registry.test.ts`（mock `executeJob` 与 `registry`，测 `runAllJobsViaRegistry` 汇总映射与 `skipped` 字段，不连 DB）：

~~~ts
import { describe, it, expect, vi } from "vitest";

vi.mock("@/server/services/system/jobs", () => ({
  executeJob: vi.fn(async ({ code }: { code: string }) =>
    code === "job-a"
      ? { skipped: false, jobRun: { status: "SUCCESS", created: 3, scanned: 10, updated: 1, durationMs: 25 } }
      : { skipped: true, reason: "最小间隔未满", jobRun: null }
  ),
}));

import { runAllJobsViaRegistry } from "@/server/services/system/jobs";
import { executeJob } from "@/server/services/system/jobs";

vi.mock("@/server/jobs/registry", () => ({
  JOB_DEFINITIONS: [
    { code: "job-a", inRunAll: true },
    { code: "job-b", inRunAll: true },
    { code: "job-skip-all", inRunAll: false },
  ],
}));

describe("runAllJobsViaRegistry", () => {
  it("仅跑 inRunAll 的任务并把结果映射为兼容 JobResult", async () => {
    const list = await runAllJobsViaRegistry({ now: new Date(), triggerType: "CRON" });
    expect(executeJob).toHaveBeenCalledTimes(2);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ job: "job-a", created: 3, scanned: 10, updated: 1, durationMs: 25 });
    expect(list[1]).toMatchObject({ job: "job-b", skipped: true, created: 0, scanned: 0 });
  });
});
~~~

（注意测试 mock 了 `@/server/services/system/jobs` 时 `runAllJobsViaRegistry` 也从同一模块 import 会被 mock 掉——**修正**：本测试直接 import 真实模块 `jobs.ts`（它内部对 `registry` 的 import 已被 mock），在 mock `jobs.ts` 时不要整体 mock `jobs.ts`，而是改为 mock `prisma` 与 `registry` 用测试任务列表（如 `test-a` / `test-b`）跑真实 `runAllJobsViaRegistry`；或者把 `runAllJobsViaRegistry` 放在 `server/jobs/run-all.ts` 新文件并 import `executeJob` 和 `JOB_DEFINITIONS`，测试只 mock `@/server/services/system/jobs` 的 `executeJob` 和 `@/server/jobs/registry`，从 `@/server/jobs/run-all` import `runAllJobsViaRegistry` 测真实聚合逻辑——**采用此独立文件 `server/jobs/run-all.ts` 方案最干净无自 mock 问题**！）

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/job-auth.test.ts tests/unit/system/run-all-registry.test.ts`
Expected: FAIL（`job-auth.ts` / `run-all.ts` 不存在）。

- [ ] **Step 3: 实现双通道鉴权、批量调度与各 jobs 路由**

1. 创建 `server/auth/job-auth.ts`：

~~~ts
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION, type Resource, type Action } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

export async function assertCronOrPermission(
  req: Request,
  permission?: { resource: Resource; action: Action }
): Promise<{ via: "cron" } | { via: "session"; user: SessionUser }> {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    if (req.headers.get("authorization") === `Bearer ${secret}` || req.headers.get("x-cron-secret") === secret) {
      return { via: "cron" };
    }
  }
  const user = await requireSession();
  const perm = permission ?? { resource: RESOURCE.SYSTEM_OPS, action: ACTION.UPDATE };
  requirePermission(user.roleCode, perm.resource, perm.action);
  return { via: "session", user };
}
~~~

2. 创建 `server/jobs/run-all.ts`（导出 `runAllJobsViaRegistry` 与兼容类型）：
   - 内部用受控并发 4 执行 `JOB_DEFINITIONS.filter(j => j.inRunAll)`（简单 worker pool：维护 index 游标，启动 4 个 async worker 循环取下一个任务直到取完）。
   - 每个任务调 `executeJob({ code: job.code, triggerType: opts.triggerType, actorId: opts.actorId, batchId })`（`batchId = crypto.randomUUID()` 全部子任务共享）：
     - 若 `r.skipped || !r.jobRun` → 返回 `{ job: job.code, created: 0, scanned: 0, durationMs: 0, skipped: true }`。
     - 否则返回 `{ job: job.code, created: r.jobRun.created ?? 0, scanned: r.jobRun.scanned ?? 0, ...(r.jobRun.updated !== null && r.jobRun.updated !== undefined ? { updated: r.jobRun.updated } : {}), durationMs: r.jobRun.durationMs ?? 0, ...(r.jobRun.status === "FAILED" || r.jobRun.status === "PARTIAL" ? { error: r.jobRun.errorMessage ?? "任务部分失败" } : {}) }`。

3. `server/services/system/jobs.ts` 追加 `listJobRuns`：`requirePermission(user.roleCode, RESOURCE.SYSTEM_OPS, ACTION.READ)`；组合 where（`jobName/status/triggerType/batchId` 精确匹配、`startedAt` 区间），分页 `findMany`（`orderBy: [{ startedAt: "desc" }]`）+ `count`；批量查 `triggeredById` 对应的 `User` 填 `triggeredByName`（null 或 cron 触发时返回 `null`，前端显示"系统 cron"）；行转 `{ ...r, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null, triggeredByName }`。

4. `server/jobs/runner.ts`：
   - `JobResult` 加 `skipped?: boolean;`。
   - `runAllJobs` 函数体替换为：
     ```ts
     export async function runAllJobs(now = new Date(), opts?: { triggerType?: "CRON" | "MANUAL"; actorId?: string }): Promise<JobResult[]> {
       return runAllJobsViaRegistry({ now, triggerType: opts?.triggerType ?? "CRON", ...(opts?.actorId ? { actorId: opts.actorId } : {}) });
     }
     ```
     （`runAllJobsViaRegistry` 用动态 import `@/server/jobs/run-all` 避免任何静态环；`contractExpiringJob` 和 `invoiceOverdueJob` 函数本体及导出保持不变供 `registry.ts` 调用。）

5. 三个 `/api/jobs/*` 路由：
   - `app/api/jobs/run-all/route.ts`：去掉原来"production 只认 Bearer"分支，统一：
     `const auth = await assertCronOrPermission(req);` → `const results = await runAllJobs(new Date(), { triggerType: auth.via === "cron" ? "CRON" : "MANUAL", ...(auth.via === "session" ? { actorId: auth.user.id } : {}) });` → `return ok({ at: new Date().toISOString(), results, source: auth.via === "cron" ? "cron" : "session" });`（包 `runWithRequestContext` + try/catch `err(e)`）。
   - `app/api/jobs/[job]/route.ts`：鉴权改 `assertCronOrPermission(req)`；`job` 参数校验：`if (job === "weekly-business-report") throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "经营周报推送已停用", 410);`；`job === "run-all"` 走 `runAllJobs(...)` 返回 `ok({ at, results })`；否则 `const def = getJobDefinition(job); if (!def || !def.manualEnabled) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, \`未知或不支持的任务: \${job}\`, 400);`；解析 body `{ force: z.boolean().optional() }`（`await req.json().catch(() => ({}))`）；若 `job === "audit-log-archive"`（由 Batch 5 注册进 `JOB_DEFINITIONS` 后自动可用）或任意任务统一走：
     `const r = await executeJob({ code: job, triggerType: auth.via === "cron" ? "CRON" : "MANUAL", ...(auth.via === "session" ? { actorId: auth.user.id } : {}), force: Boolean(body.force) });` 返回 `ok({ at: new Date().toISOString(), results: r.jobRun ? [{ job, created: r.jobRun.created, scanned: r.jobRun.scanned, updated: r.jobRun.updated, durationMs: r.jobRun.durationMs ?? 0, ...(r.jobRun.status === "FAILED" || r.jobRun.status === "PARTIAL" ? { error: r.jobRun.errorMessage ?? "失败" } : {}) }] : [], skipped: r.skipped, jobRun: r.jobRun })`（`results` 数组保持兼容，`audit-cleanup.sh` 解析 `results[0].error` 与 `code === 0` 正好可用）。
   - `app/api/jobs/certificates/expire-check/route.ts`：把原来只读 `x-cron-secret` 的逻辑改为 `const auth = await assertCronOrPermission(req);` → 调 `executeJob({ code: "certificate-expiry-check", triggerType: auth.via === "cron" ? "CRON" : "MANUAL", ...(auth.via === "session" ? { actorId: auth.user.id } : {}), force: true })` → `return ok({ data: r.jobRun ?? { skipped: true } })`（保留 `ok({ data: ... })` 外层形状）。

- [ ] **Step 4: 运行测试并回归 jobs 相关单测**

Run: `npx vitest run tests/unit/system/job-auth.test.ts tests/unit/system/run-all-registry.test.ts tests/jobs tests/unit/jobs`
Expected: 全部 PASS（如旧测试调用 `runAllJobs` 且 mock 了特定业务函数导致行为变化，检查这些测试并让其 mock 底层业务函数而非 `runAllJobs` 内部，或在 `runner.ts` 保持可注入调用结构——运行后按实际失败测试最小适配）。

- [ ] **Step 5: Commit**

~~~bash
git add server/auth/job-auth.ts server/jobs/run-all.ts server/services/system/jobs.ts server/jobs/runner.ts app/api/jobs/run-all/route.ts "app/api/jobs/[job]/route.ts" app/api/jobs/certificates/expire-check/route.ts tests/unit/system/job-auth.test.ts tests/unit/system/run-all-registry.test.ts
git commit -m "feat(jobs): 定时任务入口统一双通道鉴权并接入执行记录"
~~~

---

### Task 7: 系统任务概览、手动执行与运行记录 API

**Files:**
- Modify: `server/services/system/jobs.ts`（追加 `listJobsOverview(user)`、`runJobFromOverview(user, jobName)`）
- Create: `app/api/system/jobs/route.ts`
- Create: `app/api/system/jobs/run/route.ts`
- Create: `app/api/system/job-runs/route.ts`
- Test: `tests/unit/system/jobs-overview.test.ts`

**Interfaces:**
- Consumes: `getJobDefinition` / `JOB_DEFINITIONS`、`reclaimTimedOutRuns`、`computeNextEligibleAt`、`executeJob`、`runAllJobs`。
- Produces:
  - `listJobsOverview(user: SessionUser)`（`SYSTEM_OPS.READ`）→ 返回 `JobOverviewItem[]`：`{ code, name, description, scheduleText, minIntervalHours: number | null, timeoutMs: number, manualEnabled: boolean, running: boolean, lastRun: { id: string; status: string; startedAt: string; finishedAt: string | null; durationMs: number | null; created: number; scanned: number; updated: number; errorMessage: string | null; summary: unknown } | null, nextEligibleAt: string | null }`。
  - `runJobFromOverview(user: SessionUser, jobName: string)`（`SYSTEM_OPS.UPDATE`）：`jobName === "all"` 时调 `runAllJobs(new Date(), { triggerType: "MANUAL", actorId: user.id })` 返回 `{ kind: "all", results }`；否则校验 `def` 存在且 `manualEnabled` 后调 `executeJob({ code: jobName, triggerType: "MANUAL", actorId: user.id, force: false })` 返回 `{ kind: "single", ...r }`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/system/jobs-overview.test.ts`（mock prisma `jobRun` 查询与权限）：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  updateMany: vi.fn(async () => ({ count: 0 })),
}));
vi.mock("@/server/db/prisma", () => ({
  prisma: { jobRun: { findMany: mocks.findMany, updateMany: mocks.updateMany } },
}));

import { listJobsOverview } from "@/server/services/system/jobs";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

describe("系统概览任务列表", () => {
  beforeEach(() => { _resetRuntimePermissionsForTests(); vi.clearAllMocks(); });
  it("SALES 无 SYSTEM_OPS 拒绝，ADMIN 返回 14 个任务元数据", async () => {
    const sales = { id: "s", roleCode: "SALES" } as unknown as SessionUser;
    await expect(listJobsOverview(sales)).rejects.toMatchObject({ status: 403 });
    const admin = { id: "a", roleCode: "ADMIN" } as unknown as SessionUser;
    const list = await listJobsOverview(admin);
    expect(list.length).toBeGreaterThanOrEqual(14);
    expect(list[0]).toHaveProperty("nextEligibleAt");
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/jobs-overview.test.ts`
Expected: FAIL（`listJobsOverview` 未导出）。

- [ ] **Step 3: 实现 service 与 3 个路由**

1. 在 `server/services/system/jobs.ts` 实现 `listJobsOverview`：先 `requirePermission(user.roleCode, RESOURCE.SYSTEM_OPS, ACTION.READ)`；对每个注册 job 执行超时回收（可一次 `reclaimTimedOutRuns()` 按全局最小超时或循环调用各 job 超时回收——14 次小 update 都在毫秒级，直接 `for (const job of JOB_DEFINITIONS) await reclaimTimedOutRuns(job.code)`）；然后 `prisma.jobRun.findMany` 一次拉出这些 job 最近的若干记录（简单写法：`prisma.jobRun.findMany({ where: { jobName: { in: JOB_DEFINITIONS.map(j => j.code) } }, orderBy: { startedAt: "desc" }, take: 500 })`，在 JS 里按 `jobName` 分组取每组首条作为 `lastRun` 及是否含 `status === "RUNNING"` 作为 `running`）；同时计算 `nextEligibleAt`（复用已查出的最近一次 SUCCESS/PARTIAL 的 `finishedAt` 在内存算，无需再查 DB）。按 `JOB_DEFINITIONS` 顺序返回。
   实现 `runJobFromOverview` 按 Interfaces 规则。

2. 创建 3 个路由（包 `runWithRequestContext`，`requireSession`）：
   - `app/api/system/jobs/route.ts`：`GET` → `ok(await listJobsOverview(user))`。
   - `app/api/system/jobs/run/route.ts`：`POST` zod `z.object({ jobName: z.string().min(1).max(64) })` → `ok(await runJobFromOverview(user, body.jobName))`。
   - `app/api/system/job-runs/route.ts`：`GET` zod 解析 `page`（默认 1）、`pageSize`（默认 20 上限 100）、`jobName/status/triggerType/batchId/from/to` 可选 → `ok(await listJobRuns(user, parsed))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/system/jobs-overview.test.ts tests/unit/system/job-executor.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/system/jobs.ts app/api/system/jobs/route.ts app/api/system/jobs/run/route.ts app/api/system/job-runs/route.ts tests/unit/system/jobs-overview.test.ts
git commit -m "feat(system): 新增任务概览与运行记录查询及手动触发接口"
~~~

---

### Task 8: Batch 1 收口全量验证

**Files:**
- Modify: 本批次范围内因接口变化需要适配的既有测试（以测试实际报错为准）

**Interfaces:**
- Consumes: Task 1～7 全部产出。

- [ ] **Step 1: 跑 typecheck 与 lint 并清零本次引入的错误**

Run: `npm run typecheck && npm run lint`
Expected: `tsc` 0 error；eslint 对本次新增/修改文件 0 error（若全量 lint 有仓库既有 warning 不阻塞；若有 error 先确认是否本次引入并修复）。若 TS 报 `JobResult.updated` 可选字段比较或 `Prisma.InputJsonValue` 转换问题，用 `as Prisma.InputJsonValue` 显式断言或条件展开修正，不要用 `any`。

- [ ] **Step 2: 跑全量 Vitest 并修复回归**

Run: `npm test`
Expected: 全部测试文件 PASS。重点检查：
- `tests/unit/server/dictionary-readonly.test.ts`、`tests/unit/jobs/`（runner 相关测试若直接测 `runAllJobs` 内部函数顺序，确认 `runAllJobs` 委托注册表后行为一致）。
- `tests/unit/server/operation-log-where.test.ts`（本批未改返回结构应无变化）。
- 若 `prisma migrate deploy` 在本地已应用新表，连库集成测试可正常读写新表；检查有没有测试硬编码了 `RESOURCE` 数量或权限矩阵行数（用 `rg -n "Object.keys\\(RESOURCE\\)|ROLE_PERMISSIONS.ADMIN" tests` 排查），如有则更新为新值（17+4=21 个资源——以 `Object.values(RESOURCE).length` 实际值为准，用表达式而非硬编码数字断言）。

- [ ] **Step 3: 修复后重跑确认全绿并 Commit**

Run: `npm run typecheck && npm test`
Expected: 全绿后执行：

~~~bash
git add -A tests lib server
git commit -m "test(system): Batch 1 底座改造回归测试适配" || true
~~~
