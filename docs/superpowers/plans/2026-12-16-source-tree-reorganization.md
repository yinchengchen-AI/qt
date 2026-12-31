# qt-biz 源码目录重构与过期文件清理 Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变页面 URL、API 和业务行为的前提下，按运行环境与业务领域重组源码、测试和文档，删除失效入口并妥善处理 4 个未跟踪项。迁移方面仅包含用户授权的 `CertificateExpiryNotice` 基线修复 migration，`schema.prisma` 与历史 migrations 保持不变。

**Architecture:** 保留 Next.js App Router 路由，单功能组件向路由 `_components/` 聚合，共享组件按 layout/form/file/ui 分层。共享纯函数放入 `lib/`，Next.js 服务端基础设施进入 `server/auth|config|db|http/`，领域服务进入 `server/services/<domain>/`；每批只移动文件、拆分运行边界并更新引用，随后独立验证。

**Tech Stack:** Next.js 16、React 19、TypeScript 6、Prisma 7、Vitest 4、Playwright 1.60、ESLint 9、npm、Docker Compose、native systemd。

**Spec:** `docs/superpowers/specs/2026-12-16-source-tree-reorganization-design.md`

## Global Constraints

- 保持现有页面 URL、API 路径和业务行为不变。`prisma/schema.prisma` 与全部历史 migration 保持不变；仅允许新增 `prisma/migrations/20261216_certificate_expiry_notice/migration.sql`，创建已建模的 `CertificateExpiryNotice` 表并显式 GRANT 给 `qt_app`。
- 使用 npm；不得新增运行时或开发依赖。Knip 只通过 `npx --yes knip@6.56.0` 临时执行。
- 保留 `public/sw.js`、三份 `scripts/data-quality/` 工具和有历史价值的事故复盘。
- 真实经营报告、一次性脱敏恢复文档只放入已被 `.gitignore` 忽略的 `backups/`，不得纳入 Git。
- `.workbuddy/` 只作为本地工具状态保留，不移动、不提交。
- 每批不得夹带业务逻辑修改；出现回归时停止后续批次，只修复或回退当前批次。
- 每批提交前检查 `git status`，不得包含用户其他文件或测试产物。
- 中间提交不单独 bump 版本或部署；最终统一验证、发补丁版并部署。

## File Structure

- 新建运行边界：`lib/client/`、`lib/shared/`、`lib/types/session.ts`、`server/auth/`、`server/config/`、`server/db/`、`server/http/`。
- 新建领域目录：`lib/{contract,customer,dictionary,invoice,message,operation-log,reconciliation,statistics}/`。
- 新建服务目录：`server/services/{admin,ai,app-release,attachment,dashboard,employee,export,message,payment,reconciliation,search,statistics}/`。
- 新建共享组件目录：`components/{layout,ui,operation-log}/`；单功能组件进入相应 `app/(app)/**/_components/`。
- 新建测试目录：`tests/unit/{components,source-contracts}/`；校验器测试统一到 `tests/unit/validators/`。
- 本地归档：`backups/reports/` 与 `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/`。

---

### Task 1: 建立基线并处理本地未跟踪项

**Files:**
- Modify: `.gitignore`
- Delete local: `.debug-journal.md`
- Move local: `docs/90plus-ar-aging-report-20261126.md` → `backups/reports/2026-11-26-90plus-ar-aging.md`
- Move local: `docs/superpowers/plans/2026-11-26-prod-to-local-sanitized-restore.md` → `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/plan.md`
- Move local: `docs/superpowers/specs/2026-11-26-prod-to-local-sanitized-restore-design.md` → `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/design.md`
- Preserve local: `.workbuddy/memory/2026-09-07.md`, `.workbuddy/memory/2026-10-08.md`

**Interfaces:**
- Consumes: 已确认设计中的本地归档规则。
- Produces: 干净的未跟踪项状态；后续任务只处理已跟踪源码与文档。

- [ ] **Step 1: 记录当前验证基线**

Run:

```bash
npm run typecheck
npm run lint
npm test
```

Expected: 全部通过。若存在失败，记录失败文件和错误并停止；不得把基线失败当作重构回归，也不得在未确认基线时继续搬迁。

- [ ] **Step 2: 归档三份本地文档**

Run:

```bash
mkdir -p backups/reports backups/runbooks/2026-11-26-prod-to-local-sanitized-restore
mv docs/90plus-ar-aging-report-20261126.md backups/reports/2026-11-26-90plus-ar-aging.md
mv docs/superpowers/plans/2026-11-26-prod-to-local-sanitized-restore.md backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/plan.md
mv docs/superpowers/specs/2026-11-26-prod-to-local-sanitized-restore-design.md backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/design.md
rm .debug-journal.md
```

Expected: 三份目标文件存在，三个源路径和 `.debug-journal.md` 不再存在；`.workbuddy/` 内容未改变。

- [ ] **Step 3: 忽略本地调试与工具状态**

在 `.gitignore` 的 agent/tooling 区域加入：

```gitignore
# local debugging and workbuddy state
.debug-journal.md
.workbuddy/
```

Run:

```bash
git check-ignore -v .workbuddy/memory/2026-10-08.md .debug-journal.md
git status --short
```

Expected: 两项均被 `.gitignore` 命中；Git 状态只剩 `.gitignore` 修改，不再出现原来的 4 个未跟踪项。

- [ ] **Step 4: Commit**

```bash
git add .gitignore
git commit -m "chore(cleanup): archive local documents and ignore tool state"
```

---

### Task 2: 删除失效脚本与 Docker 应用部署入口

**Files:**
- Delete: `server/notifications/index.ts`
- Delete: `scripts/migrate/contract-fake-close-recovery.ts`
- Delete: `scripts/migrate/contract-fake-close-recovery.sql`
- Delete: `scripts/migrate/contract-fake-close-recurrent-lock.ts`
- Delete: `scripts/prod/switch-to-native.sh`
- Delete: `Dockerfile`, `.dockerignore`
- Modify: `docker-compose.prod.yml`
- Modify: `next.config.mjs`, `ops/qt-app.service`, `ops/README.md`, `docs/ops/deploy-current.md`
- Modify: `server/services/contract/reopen.ts`

**Interfaces:**
- Consumes: 当前 native systemd 部署、合同正式重开流程。
- Produces: 只保留 Postgres/MinIO 的 compose 服务；后续文档不再引用可执行的退役入口。

- [ ] **Step 1: 删除已确认文件**

```bash
git rm server/notifications/index.ts \
  scripts/migrate/contract-fake-close-recovery.ts \
  scripts/migrate/contract-fake-close-recovery.sql \
  scripts/migrate/contract-fake-close-recurrent-lock.ts \
  scripts/prod/switch-to-native.sh \
  Dockerfile .dockerignore
```

- [ ] **Step 2: 移除 compose 的 app 服务与废弃说明**

从 `docker-compose.prod.yml` 删除第 1–18 行的废弃应用说明，以及 `services:` 下完整的 `app:` 块。保留文件头：

```yaml
# qt-biz 生产基础设施编排：PostgreSQL + MinIO；应用由 native systemd 托管。
#
# 日常用法: set -a; . /opt/qt/.env; set +a
#       export POSTGRES_SUPER_PASSWORD=$(echo "$MIGRATION_DATABASE_URL" | sed -E "s|.*://qitai:([^@]+)@.*|\1|")
#       export MINIO_ROOT_USER="$MINIO_ACCESS_KEY"
#       export MINIO_ROOT_PASSWORD="$MINIO_SECRET_KEY"
#       docker compose -f docker-compose.prod.yml up -d postgres minio
```

Run:

```bash
docker compose -f docker-compose.prod.yml config --services
```

Expected: 只列出 `postgres`、`minio`、`minio-init`，不包含 `app`。

- [ ] **Step 3: 更新当前部署说明和源码注释**

- `next.config.mjs`：将 standalone 注释改为“保留自包含构建产物用于独立打包；当前 native systemd 使用 `next start`”，保留配置值不变。
- `ops/qt-app.service`：删除关于旧镜像启动方式的历史注释。
- `ops/README.md`：删除 Dockerfile 与 app 容器的应急说明，保留 native `next start` 和 PG/MinIO compose 命令。
- `docs/ops/deploy-current.md`：回滚只保留 `rollback.sh --to <sha>`；删除“首次切 native”操作段、手工 `docker build` 应急路径和文件表中的 Dockerfile 行；将 compose 描述改为仅 PG/MinIO。
- `server/services/contract/reopen.ts`：将指向已删除恢复脚本的注释改为“历史批量假完结合一事故见 `docs/history/postmortem/contract-fake-close-recovery.md`；当前单合同恢复统一走本服务”。

Run:

```bash
bash -n scripts/prod/deploy.sh scripts/prod/rollback.sh
npm run typecheck
```

Expected: 两个 shell 脚本语法检查通过，TypeScript 无错误。

- [ ] **Step 4: 检查有效引用并提交**

Use Grep on active source and current ops docs with pattern `switch-to-native|docker build -t qt-app|contract-fake-close-recurrent-lock`。

Expected: 当前操作说明和源码中无有效命令；历史 CHANGELOG/deploy-history 可保留时代叙述。

```bash
git add -A
git commit -m "chore(cleanup): remove obsolete recovery and docker entrypoints"
```

---

### Task 3: 建立共享类型与服务端基础层

**Files:**
- Create: `lib/types/session.ts`, `server/auth/permissions.ts`
- Move/modify: 下表中的基础模块
- Modify: 所有相应 import、Vitest mock 和源码路径字符串

**Interfaces:**
- Consumes: 现有 `SessionUser`、权限矩阵、NextAuth、Prisma、RLS、API 响应实现。
- Produces: `lib/types/session.ts#SessionUser`、`lib/shared/permissions.ts#hasPermission`、`server/auth/permissions.ts#requirePermission`、`server/auth/session.ts#requireSession`，签名保持原样。

- [ ] **Step 1: 移动基础文件**

```bash
mkdir -p lib/types lib/shared server/auth server/config server/db server/http
git mv types/enums.ts lib/types/enums.ts
git mv types/errors.ts lib/types/errors.ts
git mv lib/session.ts server/auth/session.ts
git mv lib/permissions.ts lib/shared/permissions.ts
git mv lib/auth.ts server/auth/index.ts
git mv lib/api.ts server/http/api.ts
git mv lib/request-context.ts server/http/request-context.ts
git mv lib/prisma.ts server/db/prisma.ts
git mv lib/rls.ts server/db/rls.ts
git mv lib/sequence.ts server/db/sequence.ts
git mv lib/env.ts server/config/env.ts
git mv lib/encryption.ts server/auth/encryption.ts
git mv lib/login-audit.ts server/auth/login-audit.ts
git mv lib/login-rate-limit.ts server/auth/login-rate-limit.ts
git mv lib/password-reset.ts server/auth/password-reset.ts
git mv lib/ownership.ts server/auth/ownership.ts
rmdir types
```

- [ ] **Step 2: 提取共享 SessionUser 类型**

Create `lib/types/session.ts`:

```ts
import type { RoleCode } from "@/lib/types/enums";
import type { Action, Resource } from "@/lib/shared/permissions";

export type SessionUser = {
  id: string;
  employeeNo: string;
  name: string;
  email: string;
  roleCode: RoleCode;
  permissions: { resource: Resource; actions: Action[] }[];
};
```

在 `server/auth/session.ts` 删除原类型声明，改为：

```ts
import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

export type { SessionUser } from "@/lib/types/session";

export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  return (session?.user as SessionUser | undefined) ?? null;
}

export async function requireSession(): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  return u;
}
```

- [ ] **Step 3: 拆分服务端 requirePermission**

从 `lib/shared/permissions.ts` 删除 `ERROR_CODES`、`ApiError` import 和 `requirePermission` 函数，其余常量、缓存、类型与 `hasPermission` 保持原实现。

Create `server/auth/permissions.ts`:

```ts
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { RoleCode } from "@/lib/types/enums";
import {
  hasPermission,
  type Action,
  type Resource
} from "@/lib/shared/permissions";

export function requirePermission(
  role: RoleCode,
  resource: Resource,
  action: Action
): void {
  if (!hasPermission(role, resource, action)) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `角色 ${role} 无权 ${action} ${resource}`, 403);
  }
}
```

- [ ] **Step 4: 更新所有导入与 mock**

按以下映射修改 import；文件内部相对 import 同步改为对应 alias：

```text
@/types/enums                 → @/lib/types/enums
@/types/errors                → @/lib/types/errors
@/lib/auth                    → @/server/auth
@/lib/api                     → @/server/http/api
@/lib/request-context         → @/server/http/request-context
@/lib/prisma                  → @/server/db/prisma
@/lib/rls                     → @/server/db/rls
@/lib/sequence                → @/server/db/sequence
@/lib/env                     → @/server/config/env
@/lib/encryption              → @/server/auth/encryption
@/lib/login-audit             → @/server/auth/login-audit
@/lib/login-rate-limit        → @/server/auth/login-rate-limit
@/lib/password-reset          → @/server/auth/password-reset
@/lib/ownership               → @/server/auth/ownership
@/lib/session.requireSession  → @/server/auth/session.requireSession
@/lib/session.SessionUser     → @/lib/types/session.SessionUser
@/lib/permissions.hasPermission and permission types → @/lib/shared/permissions
@/lib/permissions.requirePermission                  → @/server/auth/permissions
```

将所有 `vi.mock("@/lib/session", ...)`、`importOriginal<typeof import("@/lib/session")>()` 和注释中的当前模块路径改为 `@/server/auth/session`。`tests/permissions-runtime.test.ts` 中 `requirePermission` 单独从 `@/server/auth/permissions` 导入，其余权限 API 从 `@/lib/shared/permissions` 导入。

- [ ] **Step 5: 验证并提交**

```bash
npm run typecheck
npx vitest run tests/permissions-runtime.test.ts tests/permissions.test.ts tests/login-security.test.ts tests/unit/lib/auth.test.ts
npm run lint
```

Expected: 全部通过。`resolvePermissions` 对未知自定义角色的现有运行时行为不变。

```bash
git add -A
git commit -m "refactor(core): separate shared types and server infrastructure"
```

---

### Task 4: 整理客户端、共享与领域 lib

**Files:**
- Move: 下列 49 个 `lib/` 根文件
- Modify: 所有相应 import、相对 import、文档中的当前源码路径

**Interfaces:**
- Consumes: Task 3 的共享类型和服务端基础层。
- Produces: `lib/client/` 只含客户端逻辑，`lib/shared/` 只含通用逻辑，领域纯函数按业务目录提供，原导出签名不变。

- [ ] **Step 1: 移动客户端与共享工具**

```bash
mkdir -p lib/client lib/shared
git mv lib/copy.ts lib/client/copy.ts
git mv lib/dev-quick-fill.ts lib/client/dev-quick-fill.ts
git mv lib/dict-client.ts lib/client/dict-client.ts
git mv lib/excel-client.ts lib/client/excel-client.ts
git mv lib/fetch-api.ts lib/client/fetch-api.ts
git mv lib/navigation.ts lib/client/navigation.ts
git mv lib/print-client.ts lib/client/print-client.ts
git mv lib/upload-client.ts lib/client/upload-client.ts
git mv lib/use-action-call.ts lib/client/use-action-call.ts
git mv lib/use-breakpoint.ts lib/client/use-breakpoint.ts
git mv lib/use-contract-title-autofill.ts lib/client/use-contract-title-autofill.ts
git mv lib/use-list-request.ts lib/client/use-list-request.ts
git mv lib/use-message-stream.ts lib/client/use-message-stream.ts
git mv lib/use-region-options.ts lib/client/use-region-options.ts
git mv lib/use-status-enum.ts lib/client/use-status-enum.ts
git mv lib/user-lookup.ts lib/client/user-lookup.ts
git mv lib/china-divisions.ts lib/shared/china-divisions.ts
git mv lib/date-range.ts lib/shared/date-range.ts
git mv lib/enum-maps.ts lib/shared/enum-maps.ts
git mv lib/env-bool.ts lib/shared/env-bool.ts
git mv lib/extract-option-label.ts lib/shared/extract-option-label.ts
git mv lib/format.ts lib/shared/format.ts
git mv lib/i18n.ts lib/shared/i18n.ts
git mv lib/known-keys.ts lib/shared/known-keys.ts
git mv lib/logger.ts lib/shared/logger.ts
git mv lib/money-tolerance.ts lib/shared/money-tolerance.ts
git mv lib/money.ts lib/shared/money.ts
git mv lib/print-format.ts lib/shared/print-format.ts
git mv lib/region.ts lib/shared/region.ts
git mv lib/safe-callback-url.ts lib/shared/safe-callback-url.ts
git mv lib/status.ts lib/shared/status.ts
git mv lib/system.ts lib/shared/system.ts
git mv lib/tax.ts lib/shared/tax.ts
```

- [ ] **Step 2: 移动领域纯函数**

```bash
mkdir -p lib/contract lib/customer lib/dictionary lib/invoice lib/message lib/operation-log lib/reconciliation lib/statistics
git mv lib/contract-billing.ts lib/contract/billing.ts
git mv lib/contract-title.ts lib/contract/title.ts
git mv lib/credit-code.ts lib/customer/credit-code.ts
git mv lib/customer-update.ts lib/customer/update.ts
git mv lib/dict-domain.ts lib/dictionary/domain.ts
git mv lib/dict-tree.ts lib/dictionary/tree.ts
git mv lib/dictionary-categories.ts lib/dictionary/categories.ts
git mv lib/invoice-amounts.ts lib/invoice/amounts.ts
git mv lib/invoice-data-quality.ts lib/invoice/data-quality.ts
git mv lib/message-categories.ts lib/message/categories.ts
git mv lib/message-link.ts lib/message/link.ts
git mv lib/message-types.ts lib/message/types.ts
git mv lib/message-unread.ts lib/message/unread.ts
git mv lib/operation-log-format.ts lib/operation-log/format.ts
git mv lib/statement-text.ts lib/reconciliation/statement-text.ts
git mv lib/stats-ui.ts lib/statistics/ui.ts
```

- [ ] **Step 3: 更新 import 和字符串路径**

将旧 alias 精确替换为上表新 alias，例如：

```text
@/lib/copy                  → @/lib/client/copy
@/lib/format                → @/lib/shared/format
@/lib/contract-billing      → @/lib/contract/billing
@/lib/customer-update       → @/lib/customer/update
@/lib/dict-tree             → @/lib/dictionary/tree
@/lib/invoice-amounts       → @/lib/invoice/amounts
@/lib/message-link          → @/lib/message/link
@/lib/operation-log-format  → @/lib/operation-log/format
@/lib/stats-ui              → @/lib/statistics/ui
```

对其余移动文件应用同一表中的完整路径，不用模糊字符串替换。更新 `tests/customer-location.test.ts` 中 `lib/customer-update.ts` 和 `lib/region.ts` 的读取路径，以及源码注释中仍描述当前位置的路径。

- [ ] **Step 4: 验证并提交**

```bash
npm run typecheck
npx vitest run tests/lib tests/unit/lib tests/customer-location.test.ts tests/dev-quick-fill.test.ts tests/menu-filter.test.ts tests/safe-callback-url.test.ts
npm run lint
```

Expected: 全部通过；`lib/client/` 与 `lib/shared/` 中无 `@/server/` import。

```bash
git add -A
git commit -m "refactor(lib): group client shared and domain utilities"
```

---

### Task 5: 按领域重组服务端服务

**Files:**
- Move: 8 个残留服务端 `lib/` 文件和现有 `server/services/` 根文件
- Modify: 所有相应 import、barrel、Vitest mock 和测试源码路径

**Interfaces:**
- Consumes: Task 3/4 的基础模块和共享库。
- Produces: 各领域服务目录；`@/server/services/{app-release,dashboard,message,payment,reconciliation,search,statistics}` 通过各自 `index.ts` 保持原导入路径可用。

- [ ] **Step 1: 将残留服务端 lib 归入服务层**

```bash
mkdir -p server/services/attachment server/services/export server/services/app-release
git mv lib/attachment-snapshot.ts server/services/attachment/snapshot.ts
git mv lib/excel.ts server/services/export/excel.ts
git mv lib/print-html.ts server/services/export/print-html.ts
git mv lib/git.ts server/services/app-release/git.ts
git mv lib/git-format.ts server/services/app-release/git-format.ts
git mv lib/release-plan.ts server/services/app-release/release-plan.ts
git mv lib/soft-delete.ts server/services/soft-delete.ts
git mv lib/status-machine.ts server/services/status-machine.ts
```

- [ ] **Step 2: 聚合 AI、消息、统计和发布服务**

```bash
mkdir -p server/services/ai server/services/message server/services/statistics
git mv server/services/ai-client.ts server/services/ai/client.ts
git mv server/services/ai-report-generation.ts server/services/ai/report-generation.ts
git mv server/services/ai-usage.ts server/services/ai/usage.ts
git mv server/services/contract-ai.ts server/services/ai/contract-ai.ts
git mv server/services/personalized-recommendations.ts server/services/ai/personalized-recommendations.ts
git mv server/services/announcement.ts server/services/message/announcement.ts
git mv server/services/message-preference.ts server/services/message/preference.ts
git mv server/services/message.ts server/services/message/index.ts
git mv server/services/annual-dimensions.ts server/services/statistics/annual-dimensions.ts
git mv server/services/annual-summary-details.ts server/services/statistics/annual-summary-details.ts
git mv server/services/annual-summary.ts server/services/statistics/annual-summary.ts
git mv server/services/business-report-data.ts server/services/statistics/business-report-data.ts
git mv server/services/statistics.ts server/services/statistics/index.ts
git mv server/services/app-release.ts server/services/app-release/index.ts
```

- [ ] **Step 3: 聚合 admin、employee 与其余领域服务**

```bash
mkdir -p server/services/admin server/services/employee server/services/dashboard server/services/payment server/services/reconciliation server/services/search
git mv server/services/department.ts server/services/admin/department.ts
git mv server/services/dictionary.ts server/services/admin/dictionary.ts
git mv server/services/operation-log.ts server/services/admin/operation-log.ts
git mv server/services/role.ts server/services/admin/role.ts
git mv server/services/trash.ts server/services/admin/trash.ts
git mv server/services/user.ts server/services/admin/user.ts
git mv server/services/employee-certificate.ts server/services/employee/certificate.ts
git mv server/services/employee-education.ts server/services/employee/education.ts
git mv server/services/employee-emergency-contact.ts server/services/employee/emergency-contact.ts
git mv server/services/employee-profile.ts server/services/employee/profile.ts
git mv server/services/employee-skill.ts server/services/employee/skill.ts
git mv server/services/employee-work-experience.ts server/services/employee/work-experience.ts
git mv server/services/dashboard.ts server/services/dashboard/index.ts
git mv server/services/payment.ts server/services/payment/index.ts
git mv server/services/reconciliation.ts server/services/reconciliation/index.ts
git mv server/services/natural-language-search.ts server/services/search/natural-language-search.ts
git mv server/services/search.ts server/services/search/index.ts
git mv server/services/invoice-data-quality.ts server/services/invoice/data-quality.ts
git mv server/services/risk-trend-prediction.ts server/services/contract/risk-trend-prediction.ts
```

- [ ] **Step 4: 更新领域入口、导入和发布脚本**

保留 contract/customer/invoice 现有 `index.ts`，只更新其内部导出和 import。将 `scripts/release/changelog-draft.ts` 的 Git/发布工具导入改为：

```ts
import {
  getCommitsInRange,
  getLastReleaseTag,
  readPackageVersion,
  resolveGitRef,
  type GitCommit
} from "@/server/services/app-release/git";
import { filterReleaseNoise } from "@/server/services/app-release/release-plan";
```

将 `scripts/release/publish.ts` 的对应导入改为：

```ts
import {
  getCommitsInRange,
  getHeadSha,
  listReleaseTags,
  readPackageVersion,
  resolveGitRef
} from "@/server/services/app-release/git";
import { formatReleaseContent } from "@/server/services/app-release/git-format";
import {
  filterReleaseNoise,
  planFromTag,
  shouldMarkImportant
} from "@/server/services/app-release/release-plan";
```

两份脚本头注释中的 `lib/release-plan`、`lib/git-format` 等当前模块路径同步改成新路径。

更新所有服务与 API 的新路径；其中以下旧 alias 因目标为 `index.ts` 而保持不变：

```text
@/server/services/app-release
@/server/services/dashboard
@/server/services/message
@/server/services/payment
@/server/services/reconciliation
@/server/services/search
@/server/services/statistics
```

- [ ] **Step 5: 验证并提交**

```bash
npm run typecheck
npx vitest run tests/unit/server tests/jobs tests/api \
  tests/unit/lib/excel.test.ts tests/unit/lib/ownership.test.ts \
  tests/unit/lib/print-html.test.ts tests/unit/lib/soft-delete.test.ts \
  tests/unit/lib/status-machine.test.ts
npm run lint
```

Expected: 全部通过；release 脚本 import 无旧 `@/lib/git`、`@/lib/git-format`、`@/lib/release-plan`。

```bash
git add -A
git commit -m "refactor(services): group server services by business domain"
```

---

### Task 6: 页面组件归位与共享组件分层

**Files:**
- Move: 下列 40 个组件
- Preserve: `components/form/**`, `components/file/**`, `components/statistics/ai-report-card.tsx`
- Modify: 所有相应 import 和源码路径测试

**Interfaces:**
- Consumes: Task 4 的客户端和共享工具。
- Produces: 路由 `_components/` 与共享 `components/layout|ui|operation-log/`；组件导出名、props 和 UI 行为不变。

- [ ] **Step 1: 移动应用壳和通用 UI**

```bash
mkdir -p components/layout components/ui components/operation-log
git mv components/dashboard-shell.tsx components/layout/dashboard-shell.tsx
git mv components/global-search.tsx components/layout/global-search.tsx
git mv components/mobile-bottom-nav.tsx components/layout/mobile-bottom-nav.tsx
git mv components/pwa-register.tsx components/layout/pwa-register.tsx
git mv components/release-popup.tsx components/layout/release-popup.tsx
git mv components/callout.tsx components/ui/callout.tsx
git mv components/detail-page-skeleton.tsx components/ui/detail-page-skeleton.tsx
git mv components/empty-state.tsx components/ui/empty-state.tsx
git mv components/form-page-skeleton.tsx components/ui/form-page-skeleton.tsx
git mv components/page-header.tsx components/ui/page-header.tsx
git mv components/page.tsx components/ui/page.tsx
git mv components/stat-grid.tsx components/ui/stat-grid.tsx
git mv components/status-tag.tsx components/ui/status-tag.tsx
git mv components/table-cells.tsx components/ui/table-cells.tsx
git mv components/admin/operation-log-drawer.tsx components/operation-log/operation-log-drawer.tsx
```

- [ ] **Step 2: 移动 dashboard 与 statistics 组件**

```bash
mkdir -p 'app/(app)/dashboard/_components' 'app/(app)/statistics/aging/_components' 'app/(app)/statistics/annual-summary/_components'
git mv components/dashboard-aging-mini.tsx 'app/(app)/dashboard/_components/dashboard-aging-mini.tsx'
git mv components/dashboard/dashboard-charts.tsx 'app/(app)/dashboard/_components/dashboard-charts.tsx'
git mv components/dashboard/dashboard-kpis.tsx 'app/(app)/dashboard/_components/dashboard-kpis.tsx'
git mv components/dashboard/dashboard-status-overview.tsx 'app/(app)/dashboard/_components/dashboard-status-overview.tsx'
git mv components/dashboard/dashboard-todos.tsx 'app/(app)/dashboard/_components/dashboard-todos.tsx'
git mv components/dashboard/dashboard-top-customers.tsx 'app/(app)/dashboard/_components/dashboard-top-customers.tsx'
git mv components/dashboard/dashboard-view-model.ts 'app/(app)/dashboard/_components/dashboard-view-model.ts'
git mv components/aging-summary.tsx 'app/(app)/statistics/aging/_components/aging-summary.tsx'
git mv components/authority.tsx 'app/(app)/statistics/aging/_components/authority.tsx'
git mv components/statistics/annual-summary-client.tsx 'app/(app)/statistics/annual-summary/_components/annual-summary-client.tsx'
```

- [ ] **Step 3: 移动 admin、customer、contract 与 announcement 组件**

```bash
mkdir -p 'app/(app)/admin/users/_components' 'app/(app)/admin/users/[id]/_components' 'app/(app)/admin/roles/_components'
mkdir -p 'app/(app)/customers/_components' 'app/(app)/contracts/_components' 'app/(app)/contracts/[id]/_components' 'app/(app)/contracts/workbench/_components'
mkdir -p 'app/(app)/announcements/[id]/_components' 'app/(app)/messages/_components'
git mv components/admin/department-tree-select.tsx 'app/(app)/admin/users/_components/department-tree-select.tsx'
git mv components/admin/permission-matrix.tsx 'app/(app)/admin/roles/_components/permission-matrix.tsx'
git mv components/employee-profile/expiry-badge.tsx 'app/(app)/admin/users/[id]/_components/expiry-badge.tsx'
git mv components/employee-profile/profile-wizard.tsx 'app/(app)/admin/users/[id]/_components/profile-wizard.tsx'
git mv components/employee-profile/province-city-district.tsx 'app/(app)/admin/users/[id]/_components/province-city-district.tsx'
git mv components/employee-profile/subtable-editor.tsx 'app/(app)/admin/users/[id]/_components/subtable-editor.tsx'
git mv components/customers/customer-form.tsx 'app/(app)/customers/_components/customer-form.tsx'
git mv components/contract/operation-timeline.tsx 'app/(app)/contracts/[id]/_components/operation-timeline.tsx'
git mv components/workbench/expiry-badge.tsx 'app/(app)/contracts/workbench/_components/expiry-badge.tsx'
git mv components/workbench/renewal-modal.tsx 'app/(app)/contracts/workbench/_components/renewal-modal.tsx'
git mv components/workbench/workbench-todo-list.tsx 'app/(app)/contracts/workbench/_components/workbench-todo-list.tsx'
git mv components/workbench/risk-drawer.tsx 'app/(app)/contracts/_components/risk-drawer.tsx'
git mv components/workbench/risk-report-view.tsx 'app/(app)/contracts/_components/risk-report-view.tsx'
git mv components/notifications/announcement-read-reporter.tsx 'app/(app)/announcements/[id]/_components/announcement-read-reporter.tsx'
git mv components/notifications/announcement-tab.tsx 'app/(app)/messages/_components/announcement-tab.tsx'
```

- [ ] **Step 4: 更新组件与页面 import**

按迁移表更新所有 alias；同一目录内移动的 dashboard、employee-profile 组件保持原文件名，原有相对 import 继续有效。跨目录引用必须改为完整新 alias，例如：

```text
@/components/dashboard-shell                 → @/components/layout/dashboard-shell
@/components/page-header                     → @/components/ui/page-header
@/components/admin/operation-log-drawer      → @/components/operation-log/operation-log-drawer
@/components/dashboard/dashboard-kpis        → @/app/(app)/dashboard/_components/dashboard-kpis
@/components/customers/customer-form         → @/app/(app)/customers/_components/customer-form
@/components/workbench/risk-drawer           → @/app/(app)/contracts/_components/risk-drawer
@/components/workbench/risk-report-view      → @/app/(app)/contracts/_components/risk-report-view
@/components/notifications/announcement-tab  → @/app/(app)/messages/_components/announcement-tab
```

更新 `tests/customer-location.test.ts` 对客户表单组件的读取路径。`components/statistics/ai-report-card.tsx` 被 dashboard 与多个 statistics 页面共享，保留原位并更新其内部 import。

- [ ] **Step 5: 验证并提交**

```bash
npm run typecheck
npm run lint
npx vitest run tests/customer-location.test.ts tests/unit/dashboard-view-model.test.ts tests/unit/security-headers.test.ts
```

Expected: 全部通过；`components/` 中无 `@/server/` import，单功能组件已从全局组件目录移出。

```bash
git add -A
git commit -m "refactor(components): colocate feature components and group shared ui"
```

---

### Task 7: 统一 Vitest 测试目录

**Files:**
- Move: 下列 31 个测试文件
- Modify: 相对 import、源码路径字符串和对应注释

**Interfaces:**
- Consumes: 前序任务的新源码路径。
- Produces: `tests/unit/` 下按 lib/server/components/jobs/validators/source-contracts 分类的测试；Vitest glob 不变。

- [ ] **Step 1: 移动根目录测试**

```bash
mkdir -p tests/unit/source-contracts tests/unit/lib tests/unit/server
git mv tests/customer-location.test.ts tests/unit/source-contracts/customer-location.test.ts
git mv tests/pdf-routes-unified.test.ts tests/unit/source-contracts/pdf-routes-unified.test.ts
git mv tests/dev-quick-fill.test.ts tests/unit/lib/dev-quick-fill.test.ts
git mv tests/menu-filter.test.ts tests/unit/lib/menu-filter.test.ts
git mv tests/permissions-runtime.test.ts tests/unit/lib/permissions-runtime.test.ts
git mv tests/permissions.test.ts tests/unit/lib/permissions.test.ts
git mv tests/safe-callback-url.test.ts tests/unit/lib/safe-callback-url.test.ts
git mv tests/login-security.test.ts tests/unit/server/login-security.test.ts
git mv tests/milestones-removed.test.ts tests/unit/server/milestones-removed.test.ts
git mv tests/risk-score-snapshot-schema.test.ts tests/unit/server/risk-score-snapshot-schema.test.ts
git mv tests/storage-presign.test.ts tests/unit/server/storage-presign.test.ts
```

- [ ] **Step 2: 合并 lib、jobs、validators 与组件测试**

```bash
mkdir -p tests/unit/components tests/unit/server/app-release tests/unit/validators tests/unit/jobs
git mv tests/lib/department-list-query.test.ts tests/unit/lib/department-list-query.test.ts
git mv tests/lib/dict-group.test.ts tests/unit/lib/dict-group.test.ts
git mv tests/lib/use-list-request.test.ts tests/unit/lib/use-list-request.test.ts
git mv tests/lib/dict-create-schema.test.ts tests/unit/validators/dict-create-schema.test.ts
git mv tests/lib/git-format.test.ts tests/unit/server/app-release/git-format.test.ts
git mv tests/lib/release-plan.test.ts tests/unit/server/app-release/release-plan.test.ts
git mv tests/jobs/message-recycle-purge.test.ts tests/unit/jobs/message-recycle-purge.test.ts
git mv tests/unit/dashboard-view-model.test.ts tests/unit/components/dashboard-view-model.test.ts
git mv tests/unit/lib/validators/attachment-url.test.ts tests/unit/validators/attachment-url.test.ts
git mv tests/unit/lib/validators/customer.test.ts tests/unit/validators/customer.test.ts
git mv tests/unit/lib/validators/employee-profile.test.ts tests/unit/validators/employee-profile.test.ts
git mv tests/unit/lib/validators/page-size.test.ts tests/unit/validators/page-size.test.ts
git mv tests/unit/lib/validators/user-with-profile.test.ts tests/unit/validators/user-with-profile.test.ts
```

- [ ] **Step 3: 让服务端测试跟随被测模块**

```bash
git mv tests/unit/lib/auth.test.ts tests/unit/server/auth.test.ts
git mv tests/unit/lib/check-publishable.test.ts tests/unit/server/check-publishable.test.ts
git mv tests/unit/lib/excel.test.ts tests/unit/server/excel.test.ts
git mv tests/unit/lib/ownership.test.ts tests/unit/server/ownership.test.ts
git mv tests/unit/lib/print-html.test.ts tests/unit/server/print-html.test.ts
git mv tests/unit/lib/soft-delete.test.ts tests/unit/server/soft-delete.test.ts
git mv tests/unit/lib/status-machine.test.ts tests/unit/server/status-machine.test.ts
```

- [ ] **Step 4: 修正移动后的相对 import 与描述**

将 `../lib/permissions`、`../server/storage/minio` 等依赖原测试位置的相对 import 改为 `@/lib/shared/permissions`、`@/server/storage/minio` 等 alias。将测试标题和注释中的当前模块路径改为新路径；历史背景说明保留原事件含义。

Run:

```bash
git ls-files tests | awk -F/ '((NF == 2 && $2 ~ /\.test\.ts$/) || (NF == 3 && ($2 == "lib" || $2 == "jobs") && $3 ~ /\.test\.ts$/)) { print }'
```

Expected: 无输出，确认 `tests/` 根目录、`tests/lib/`、`tests/jobs/` 均无直接散放的 `.test.ts` 文件。不要使用 `git ls-files 'tests/*.test.ts' ...` 做空输出断言，因为 Git pathspec 的 `*` 会跨目录匹配；保留的 `tests/api/`、`tests/unit/` 等嵌套测试不受影响。

- [ ] **Step 5: 运行完整 Vitest 并提交**

```bash
npm test
npm run typecheck
npm run lint
```

Expected: 全部通过，Vitest 发现全部移动后的测试，无空测试套件。

```bash
git add -A
git commit -m "test(structure): consolidate unit test directories"
```

---

### Task 8: 文档归位并同步新目录体系

**Files:**
- Move: `docs/DESIGN-messages-v2.md` → `docs/superpowers/specs/2026-10-27-messages-v2-design.md`
- Move: `docs/DESIGN-messages-archive-recycle.md` → `docs/superpowers/specs/2026-10-27-messages-archive-recycle-design.md`
- Move: `docs/encoding.md` → `docs/reference/encoding.md`
- Modify: `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, `scripts/README.md`
- Modify: `docs/user/USER_MANUAL.md`, `docs/history/postmortem/contract-fake-close-recovery.md`
- Modify: `CHANGELOG.md` 中指向消息设计的有效 Markdown 链接

**Interfaces:**
- Consumes: 最终源码、测试和部署目录。
- Produces: 可由 `docs/README.md` 发现的文档结构；当前文档无退役命令或旧源码路径。

- [ ] **Step 1: 移动文档并修正链接**

```bash
git mv docs/DESIGN-messages-v2.md docs/superpowers/specs/2026-10-27-messages-v2-design.md
git mv docs/DESIGN-messages-archive-recycle.md docs/superpowers/specs/2026-10-27-messages-archive-recycle-design.md
git mv docs/encoding.md docs/reference/encoding.md
```

将归档回收设计中的相对链接改为 `[2026-10-27-messages-v2-design.md](../specs/2026-10-27-messages-v2-design.md)`。将 CHANGELOG 中指向 `docs/DESIGN-messages-v2.md` 的 Markdown 链接改为新路径；历史版本正文的事实叙述不重写。

- [ ] **Step 2: 更新项目与脚本文档**

- `README.md`：项目结构改成最终目录；删除 Dockerfile 行；脚本命令继续使用 npm；保留当前版本徽章，最近更新在 Task 9 写入。
- `AGENTS.md`：更新模块组织、测试目录、部署 quick reference；删除 `switch-to-native.sh` 和 Docker fallback 说明；保留 migration 不可变、qt_app GRANT 和发布闭环规范。
- `CLAUDE.md`：同步源码结构和测试路径，不改变现有工具指引。
- `scripts/README.md`：列出 `data-quality/dev/migrate/ops/prod/release/shared` 的实际职责和 npm 入口，删除 pnpm 与旧目录描述。
- `docs/README.md`：在 reference 增加 `encoding.md`，在 specs 增加两份消息设计；保留 history 和 superpowers 归档说明。

- [ ] **Step 3: 清理当前操作指引**

`docs/user/USER_MANUAL.md` 中删除 `contract-fake-close-recovery.ts`、旧文档路径和 pnpm 命令，当前指引改为：

```text
合同需要补录回款或纠正错误完结时，由有权限的用户在合同详情使用“重新打开”，填写原因后按正常开票、回款流程补录。历史批量事故背景见 docs/history/postmortem/contract-fake-close-recovery.md；该文档中的退役脚本不再提供。
```

在事故复盘文首加入：

```md
> **历史复盘，非当前操作手册。** 文中 2026-06 的批量恢复和复发 lock 脚本已退役并从仓库删除；当前单合同恢复统一使用合同重开服务。下文命令仅用于理解当时处置过程，不得直接执行。
```

- [ ] **Step 4: 检查旧路径和文档差异**

Use Grep on `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/README.md`, `docs/user/`, `docs/ops/deploy-current.md`, `scripts/README.md` with pattern `switch-to-native|contract-fake-close-recovery\.ts|contract-fake-close-recurrent-lock|docs/DESIGN-messages|docs/encoding\.md|@/types/|@/lib/session|@/lib/prisma`。

Expected: 当前文档无旧有效路径；事故复盘和历史归档中的明确历史引用除外。

```bash
git diff --check
npm run lint
```

Expected: 无 whitespace 错误，lint 通过。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "docs(cleanup): align documentation with reorganized source tree"
```

---

### Task 9: 全量验证、发布与部署

**Files:**
- Modify: `CHANGELOG.md`, `README.md`, `AGENTS.md` 的版本基线（若文档包含固定版本）
- Modify: `package.json`, `package-lock.json` via `npm version patch`
- Create: Git release tag via `npm version patch`

**Interfaces:**
- Consumes: Tasks 1–8 的全部迁移与清理。
- Produces: 可部署的补丁版本、推送的 main/tag、远端 smoke 结果。

- [ ] **Step 1: 运行静态检查与完整 Vitest**

```bash
npm run typecheck
npm run lint
npm test
git diff --check
```

Expected: 全部通过；记录实际测试文件数、通过数和跳过数，用于 README 质量基线。

- [ ] **Step 2: 运行生产构建和完整三端 E2E**

```bash
npm run build
npm run test:e2e
```

Expected: 构建成功；chromium、ipad-portrait、iphone-13 全部通过。若本地基础设施未运行，先使用 `npm run dev:setup` 的标准能力准备 PG/MinIO，再重跑原命令；不得减少测试项目或跳过失败用例来通过验收。

- [ ] **Step 3: 复查无引用文件和路径残留**

Run:

```bash
npx --yes knip@6.56.0 --no-progress
```

Expected: `Unused files` 只允许以下 4 个已人工确认的动态/CLI 入口：`public/sw.js` 和三份 `scripts/data-quality/*.ts`。Knip 对既存未使用 export 的报告不得新增由本次搬迁产生的孤立模块。

Use Grep on source and current docs with pattern `@/types/|@/lib/session|@/lib/prisma|@/lib/auth|@/lib/api|@/lib/git|@/lib/print-html|@/components/dashboard/|@/components/workbench/`。

Expected: 源码无旧 import；历史设计、计划和 CHANGELOG 的时代叙述不当作有效 import。

Run:

```bash
git diff --name-status v0.28.2..HEAD -- prisma/migrations
git diff --exit-code v0.28.2..HEAD -- prisma/schema.prisma
git status --short
```

Expected: 第一条命令仅输出 `A	prisma/migrations/20261216_certificate_expiry_notice/migration.sql`；第二条无输出，确认 `schema.prisma` 未变。该 migration 只新增已建模的 `CertificateExpiryNotice` 表、索引和 `GRANT ALL ON TABLE "CertificateExpiryNotice" TO qt_app;`，全部历史 migration 保持不变。Git 状态只包含本任务要提交的文档与版本文件，测试产物未进入状态。

- [ ] **Step 4: 更新变更日志和质量基线**

Run:

```bash
npm run changelog:draft
```

将草稿润色后写入 `CHANGELOG.md` 顶部，概述目录分层、失效入口删除、测试与文档整理，并明确“`schema.prisma` 与历史 migrations 无变化；仅新增 `20261216_certificate_expiry_notice` 基线修复 migration，创建已建模的 `CertificateExpiryNotice` 表并包含 `qt_app` GRANT”。更新 README 最近更新和质量基线为 Step 1/2 的实际结果；AGENTS 中固定版本基线同步到即将发布的补丁版本。

先提交发布文档，确保 `npm version` 运行时工作区干净：

```bash
git add CHANGELOG.md README.md AGENTS.md
git commit -m "docs(release): v0.28.3 source tree cleanup"
```

- [ ] **Step 5: 创建补丁版本**

```bash
npm version patch -m "chore(release): bump to v%s"
```

Expected: 从 v0.28.2 生成 v0.28.3 的 release commit 和 tag，package.json 与 package-lock.json 一致。

- [ ] **Step 6: 推送并部署**

```bash
git push origin main --follow-tags
./scripts/prod/remote-deploy.sh
```

Expected: 远端 `deploy.sh` 完成 preflight、native build、PG/MinIO 检查、migration deploy、release publish、systemctl restart、smoke 和 cron 健康检查。若脚本转为远端 tmux 执行，读取其输出所示的远端日志直到明确成功或失败，不把“已触发”当作“已部署”。

- [ ] **Step 7: 最终确认**

```bash
git status --short
git log -3 --oneline --decorate
```

Expected: 工作区无本次任务遗留变更；HEAD 为 v0.28.3 release commit，tag 与 origin 同步。最终回复列出删除项、迁移规模、实际验证结果、部署版本和任何明确保留的本地归档路径。
