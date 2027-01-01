# Repository Guidelines

本文件是所有编码代理与贡献者的项目级规则。交流默认使用中文；代码、命令、路径与标识符保持原文。先读 `README.md` 快速了解现状，文档总索引见 `docs/README.md`。

## 目录与分层

- `app/(app)/<feature>/`：登录后页面，页面私有组件放就近 `_components/`；`app/api/<feature>/route.ts` 是 HTTP Route Handler 薄层；`app/login/`、`app/change-password/` 处理认证页面。
- `components/`：跨路由共享 UI（`layout/`、`ui/`、`form/`、`file/`、`message/`、`operation-log/` 等）。
- `lib/`：`client/` 浏览器请求与 hook、`shared/` 跨端工具与常量、`validators/` Zod 校验、`types/` 类型与错误码，以及合同/客户/发票等领域纯函数。
- `server/`：服务端代码。`auth/`、`config/env.ts`、`db/`、`http/` 为基础设施；业务规则放 `services/<domain>/`；另有 `jobs/`、`events/`、`notifications/`、`storage/`、`audit.ts`。
- `prisma/`：schema、seed 与 migrations；`tests/{unit,api,e2e,fixtures,helpers}/`：测试；`scripts/{dev,prod,release,shared,migrate,data-quality,ops}/`：CLI 与运维脚本；`ops/`：systemd/cron/Nginx 模板。`@/*` 指向仓库根。

## 包管理现实

Node `>=20.9.0`（CI 用 Node 22，pnpm `11.3.0`）。仓库同时跟踪 `package-lock.json` 与 `pnpm-lock.yaml`：

- **pnpm**：`scripts/dev/dev-up.sh`（`npm run dev:setup`）与 `scripts/shared/migrate-deploy.sh` 内部硬编码调用 `pnpm`；GitHub Actions CI 使用 `pnpm install --frozen-lockfile`。
- **npm**：生产 `deploy.sh` / `rollback.sh` 用 `npm ci`（依据 `package.json`、`package-lock.json`、`patches/`，部署脚本另含 `prisma/` 变化判断）与 `npx`。
- 修改依赖时**必须同步更新两份 lockfile**，并验证 `pnpm install --lockfile-only --frozen-lockfile --ignore-scripts` 通过；不要只跑 `pnpm add` 后留下旧的 `package-lock.json` 给生产 `npm ci`。

## 常用命令

```bash
npm run dev:setup        # 起本地 PG/MinIO → migrate-deploy → seed → 100 个 dev 客户 → pnpm dev（前台）
npm run dev              # 仅启动 next dev
npm run dev:down         # 停 next dev 与本地容器（保留 ./docker-data）
npm run typecheck        # tsc --noEmit（build 配了 ignoreBuildErrors，不能省略）
npm run lint             # ESLint 9 flat config
npm test                 # Vitest；跑前必须把 DATABASE_URL 指到隔离测试库
npm run test:e2e         # Playwright 三项目串行；:3000 已有服务时复用
npm run build            # 生产构建（prebuild 会 prisma generate）
npm run db:snapshot      # 生成 gitignored 的 docs/db-schema-snapshot.sql
```

数据库与系统数据：

- 全新库统一用 `bash scripts/shared/migrate-deploy.sh`，并先创建 `qt_app` 角色（见下文迁移规则）。**禁止对当前历史使用 `npm run prisma:migrate`（`prisma migrate dev`）**：shadow DB 重放不兼容既有迁移历史。
- `npm run seed`：写 5 内置角色、`system` 占位用户、5 个种子部门、`DICT_DEFS`（107 条、17 个种子类目）；会重置内置角色权限和种子字典 `label/sort`。
- `npm run seed-roles -- --preserve-permissions`：只补缺角色/system user，不覆盖已有 DB `Role.permissions/name/description`。部署只用这个带参模式。
- `npm run seed:dev-users`：幂等写入 `admin/sales/finance/ops/expert` 5 个测试账号，密码读 `DEV_QUICK_FILL_PASSWORD`（默认 `dev-only-fill`）。登录页快速填充卡只列前 4 个。

## 测试规则（防污染开发库）

- Vitest 包含真实数据库读写集成测试，`fileParallelism: false`。`tests/helpers/test-db-guard.ts` 只允许 `/qt_biz_ci_test` 或 GitHub Actions 本机临时库，并已通过 `vitest.config.ts` 的 `globalSetup`（`tests/helpers/vitest-global-setup.ts`）在测试启动前**全局强制校验** `process.env.DATABASE_URL`（非隔离库直接拒绝运行）。
- 本地跑全量 `npm test` 必须在命令环境中显式覆盖 `DATABASE_URL` 指向 `/qt_biz_ci_test`，并提前在该库跑完 `migrate-deploy.sh`、`seed`、`seed:dev-users`；不要直接复用 `.env` 的日常 `/qt_biz` 库。
- 部分旧测试在 DB 不可达时会静默 skip。汇报测试结论时以实际 pass 数与失败数为准，不把 skip 当成覆盖。
- Playwright：`chromium` 用本机 Chrome channel，`ipad-portrait`/`iphone-13` 走 WebKit，`workers: 1`；`reuseExistingServer: true`，会复用已在 `:3000` 运行的服务。E2E 同样会写库，需指向测试环境。
- 测试文件命名：Vitest `<feature>.test.ts`，Playwright 新用例 `NN-<flow>.spec.ts`。删字段/删表补充回归测试（参考 `tests/unit/server/milestones-removed.test.ts`）。

## 编码与架构约定

- TypeScript only（遗留 `scripts/migrate/*.mjs` 等可保留）；2 空格缩进、单引号，贴合周边文件风格。`strict`、`noUncheckedIndexedAccess`、`noImplicitOverride` 已开启，未用标识符可 `_` 前缀。
- Server Components 默认；需要 state/effect/浏览器 API 才加 `"use client"`。客户端优先复用 `lib/client/use-action-call.ts`、`use-list-request.ts`、`fetch-api.ts` 等封装。
- 路由段 kebab-case，组件 PascalCase，hook `use-*.ts`，Prisma model PascalCase；新增环境变量同时更新 `server/config/env.ts` 与 `.env.example` 注释（注意 `MIGRATION_DATABASE_URL` 等仅脚本直接读取的变量）。
- **Route Handler 保持薄层**：`requireSession()` → `requirePermission()`（或 `hasPermission`）→ Zod `lib/validators/` 校验 → 调 `server/services/` → `ok/err` 或文件流。不要绕开 service 写跨模块业务规则。
- **权限两层检查**：运行时权限真源是 DB `Role.permissions`（进程缓存 TTL 2s，失败回退 `lib/shared/permissions.ts` 的 `ROLE_PERMISSIONS`）。`requirePermission` 通过不代表业务允许，很多 service 还有 `roleCode === 'ADMIN'` / `'FINANCE'` 硬门与 `server/auth/ownership.ts` 归属守门。
- **读开放、写受限是当前现状**：客户/合同/发票/回款列表与全局搜索对有 `READ` 权限的角色开放跨 owner 浏览；写操作由 `assertRecordWritable` 等限制 `SALES/EXPERT` 只能动自己负责的数据。统计、工作台、回收站仍按 `ownerEq` / `ownerViaContract` 收窄。
- **RLS 不是当前主防线**：`Customer/Contract/Invoice/Payment` 保留了早期 policy，但 `qt_app` 为 `BYPASSRLS` 且策略只认识 `SALES`（不含 `EXPERT`）；多数查询也未包 `rlsTransaction`。详见 `docs/architecture/RLS.md`，不要照抄旧 README 的“双层 RLS 隔离”说法。
- **金额与并发**：业务金额比较用 `Prisma.Decimal` 与 `MONEY_TOLERANCE`（0.01），不用浮点直接算累计上限。状态迁移复用 `server/services/status-machine.ts`（原子 `status IN (...)` 更新）；独立 `runTransition` 用 Serializable + P2034 最多 3 次重试，嵌套事务用 `runTransitionInTx`。**发票级已收/未收、R-11、系统预建计划与账龄实收统一用 `server/services/payment/allocation.ts` 有效分摊口径**（有 `PaymentAllocation` 行按行计且忽略 `Payment.invoiceId`，无行才回退 `invoiceId` 全额；查 allocations 必须取完整未过滤列表防误判回退双算），合同实收 R-12 仍按 `Payment` 总额；统一资金写锁顺序严格 `advisory(ref) → Contract → Invoice（按 id 排序）→ Payment`（流水号 advisory 锁先于行锁，ref 统一 trim 作锁键/查重/落库；对账先锁 `BankTransaction` 行后走该顺序），禁止先持 Contract/Payment 行锁再取 `advisory(ref)`。
- **历史账龄时点**：当前有效实收的历史 cutoff 统一用 `COALESCE(Payment.confirmedAt, receivedAt)`，首次确认写 `confirmedAt`，对账/分摊保留，退出实收池清空；不得用可回溯编辑的 `receivedAt` 绕过确认时点。
- **账龄快照冻结**：趋势与快照补缺共用批量纯计算；过去 `(asOfDate,basis)` 只 `createMany(skipDuplicates)` 补缺，今日才 upsert，不得每小时重写历史快照。
- **枚举表示**：`MessageType` 是 Prisma 原生 enum；多数业务枚举在 Prisma schema 中刻意用 `String`（避免 Prisma enum + `@@index` 校验问题），由 `lib/types/enums.ts`、Zod 与数据库迁移中的原生 enum/约束共同约束。改 `MessageType` 值或 PG enum 必须写迁移并同步 `lib/types/enums.ts`、`server/events/bus.ts`、状态文案映射。
- **附件流**：`POST /api/files/presign-upload` 校验 MIME/大小/目标写权限后建 `Attachment` 行并返回相对代理 URL `/api/files/upload/<id>`；浏览器带 cookie PUT 到该同源路由，服务端写 MinIO。下载走 `/api/files/raw/[id]` 代理流并写下载审计。单文件上限 20 MiB，MIME 白名单 14 种。不要改成浏览器直连 MinIO 而不评审鉴权、网络与 Nginx 影响。
- **审计**：在业务事务内调用 `server/audit.ts#audit`，请求 IP/UA/requestId 由 `AsyncLocalStorage` 自动注入；敏感字段会被 `redact`，高敏部署可设 `AUDIT_FULL_PAYLOAD=false` 只记字段名。

## 数据库迁移硬规则

1. **已提交迁移不可变**：合并到 main 的 `prisma/migrations/<dir>/migration.sql` 禁止删除、改名、改 SQL。删表/删列/补授权一律新建迁移。不要 squash 已发布历史。
2. **全新库前置**：先用 owner 账号确保 `qt_app` 角色存在（PostgreSQL 不支持 `CREATE ROLE IF NOT EXISTS`，推荐 `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN EXECUTE 'CREATE ROLE qt_app BYPASSRLS NOLOGIN'; END IF; END $$;`）。`20260704`、`20260711` 含无保护 `GRANT ... TO qt_app`，缺角色会报 `42704`。
3. **全新库入口**：`bash scripts/shared/migrate-deploy.sh`（内部用 `pnpm exec prisma migrate deploy` 和 `DATABASE_URL`；生产全新库若要以 owner 跑，调用方显式传 `DATABASE_URL="$MIGRATION_DATABASE_URL"`，且机器需有 pnpm）。它只对以下已知 fresh 时序缺口做精确匹配并补偿（循环上限 6 轮）：

   - `20260630_message_type_enum_index`：裸 `CREATE TYPE "MessageType"` 撞 `20260627` 预建 enum（42710）→ resolve `--applied` + 补列类型转换/复合索引 DDL 后继续。
   - `20260817_reconciliation_fixes`：按文件名字典序先于 `20260820_bank_reconciliation` 建表执行，`ALTER TABLE "BankTransaction"` 报 `42P01` → 先补 4 个幂等 enum 值并 `resolve --applied`，后续迁移建表后由脚本幂等补 `paymentPrevStatus` 列。
   - `202612311304_reconciliation_hardening` 的 `paymentPrevStatus` 前置缺口：因 `20260817` 被 resolve 跳过，而下一轮 `migrate deploy` 从 `20260820` 建表直接冲到 `1304`（其 CTE 引用 `paymentPrevStatus`）会早于补列失败（`42703` 导致事务中止）→ 仅当库内同时满足「`1304` 在 `_prisma_migrations` 为 failed 未回滚」且「`BankTransaction` 存在但 `paymentPrevStatus` 列不存在」时，幂等补该列并 `resolve --rolled-back 202612311304_reconciliation_hardening`（**不改 1304 SQL、不伪装 applied**），随后由 `prisma migrate deploy` 正常重放 `1304`。列已存在仍失败则绝不介入。脚本末尾仍保留幂等补列兜底。
   - **`1302` 前置 SQL 兼容保护（非迁移 resolve）**：`migrate-deploy.sh` 与 `deploy.sh` 在 `prisma migrate deploy` 前都会先执行 `scripts/shared/pre-migrate-invoice-app.sql`——空库（无 `Invoice` 表）或 `Invoice_applicationNo_key` 已存在时 PL/pgSQL 直接 `RETURN`（纯 no-op，不用字面量 `::regclass` 强转）；否则仅为 `BTRIM(invoiceNo)` 重复组 `rn > 1` 行预填 `APP-<id>`，其余留给 `1302` 原 SQL。预兼容 SQL 失败立即中止迁移。
   - **除此之外的任何迁移失败绝不自动 `resolve`**。`scripts/prod/deploy.sh` 内联迁移除上述 `1302` 前置 SQL 保护外只兜底 `20260630`，不兜底 `20260817` 与 `1304` 时序；已有生产库早已越过 `20260817` 所以日常增量无碍，**全新生产库首次建库必须先用 `migrate-deploy.sh` 完整引导**。

4. **新表授权**：`qt_app` 有 `BYPASSRLS` 也只旁路 RLS、不旁路表级 GRANT（`DunningNote` 与 `MessageArchive` 均出过真实 `42501`）。所有 `CREATE TABLE` 迁移末尾加幂等授权，推荐带角色存在保护：

   ```sql
   DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
       GRANT ALL ON TABLE "NewTable" TO qt_app;
     END IF;
   END $$;
   ```

   漏授权的回填也走新迁移，不能改旧 SQL 破坏 checksum。

5. **drift 处理**：本地缺 DB 已应用的迁移文件时，按 `docs/ops/db-bootstrap.md` 用 `git log --all -- <path>` 和 `git show` 恢复原文件；禁止凭空 `migrate resolve --applied` 掩盖 drift。
6. **部分索引与手写 DDL**：部分唯一索引、触发器、PG enum 等 Prisma schema 表达不了的对象写在 migration SQL 中；改 schema 时检查 `schema.prisma` 与 SQL 注释一致，并用 `migrate status` + 隔离库完整重放验证。
7. **热修迁移测试只锁相对约束**：`tests/unit/server/message-archive-grant-migration.test.ts` 已改为校验 #66 目录唯一、排在 `202612290001_system_menu_redesign` 之后、GRANT 合同与 #44 SHA-256 不变，不再断言它是全局最后一个目录。新增排序在 #66 之后的迁移**无需再改该断言**；新目录必须使用大于当前最大前缀的时间戳排在末尾，不得插到 #66 或任何已发布历史迁移前面。

## 字典、参数与 seed 陷阱

- 页面字典分组真源 `lib/dictionary/registry.ts`（5 可维护 + 10 系统只读 + 2 历史归档）；`ALLOWED_DICTIONARY_CATEGORIES` 是另一份 16 项旧白名单；种子 `DICT_DEFS` 还含不在页面注册表的 `PERSONNEL_CERT_TYPE`。改字典逻辑时同时检查这三处与 `lib/dictionary/categories.ts`、`domain.ts`。
- 在线参数真源 `lib/shared/system-config-schema.ts` 的 `CONFIG_SPECS`（23 项：`system` 10 / `operationLog` 1 / `ai` 12）。生效顺序 DB 覆盖 > 声明过的 `envKey` > 默认；密钥（`DEEPSEEK_API_KEY`、`CRON_SECRET`）不进 `SystemConfig`。
- 生产日常部署绝不跑全量 `npm run seed` 或 `seed-dicts`：前者重置角色权限与字典标签/排序，后者重置种子字典 `label/sort`。补跑角色步骤必须带 `--preserve-permissions`。

## 提交、发版、部署闭环

- **代码/脚本/schema 功能或修复改动**：先本地验证 `npm run typecheck` + `npm run lint` + 隔离库 `npm test`（高风险改动跑相关 Playwright）→ 更新 `CHANGELOG.md`、`README` 最近更新/版本与受影响 `docs/` → `npm version patch|minor|major`（自动改版本、生成 `chore(release): bump to vX.Y.Z` commit 与 tag）→ 非强制 push（commit 与 tag）→ `./scripts/prod/remote-deploy.sh`（或服务器 `sudo -E ./scripts/prod/deploy.sh`）。一个 session 收束发一版，不强制每个中间 commit bump。
- **纯文档/注释改动**：完成 typecheck/lint 或适用的文档检查后可不 bump 版本、不部署，随下次部署顺带上线；commit message 用 `docs(<scope>): ...`。执行 `git push`、部署或写生产操作遵循用户当轮明确边界；**未经用户明确要求绝不 `git push --force`、重写历史、删库删数据**。
- Conventional Commits：`feat(scope): ...`、`fix(scope): ...`、`docs(scope): ...`、`refactor(scope): ...`、`chore(scope): ...`、`test(scope): ...`，正文可用中文。PR 写明动机、变更摘要、验证命令/截图，显式标注 schema/migration、auth、storage 影响。
- **禁止提交**：`.env`、`.deploy-target`、`docker-data/`、`backups/`、`docs/*部署记录*.md`（均见 `.gitignore`）。
- **版本号展示**：`next.config.mjs#computeAppVersion()` 生成 `<package version>+<git short sha>.<MMDD>`，无 `.git` 时回落 `NEXT_PUBLIC_APP_VERSION` 或 `"v2.0"`。不要手改 `package.json` version 却忘打 tag；README/AGENTS 提到的当前版本要与 `package.json` 同步。
- **AppRelease 唯一写路径**：部署脚本在重启前执行 `npx tsx scripts/release/publish.ts`：读 `package.json` version，取上一 `v*` tag 到 HEAD 的非噪音 commit，幂等写 `AppRelease(source=GIT_COMMITS)`。同版本未软删记录已存在则跳过；失败只告警不阻断部署，可手动 `npm run release:publish` 补跑（发布人默认 `admin`，可由 `RELEASE_PUBLISHER_EMPLOYEE_NO` 覆盖；查不到则回退首个 ACTIVE ADMIN）。没有手工新建发布记录的页面或写 API。
- **CHANGELOG 草稿**：发版前 `npm run changelog:draft`（支持 `--patch|--minor|--major`、`--from <ref>`）只向 stdout 输出草稿并提示 DB schema 变更文件，人工润色后放入 `CHANGELOG.md` 顶部。

## 部署与安全速查

- 生产形态：`/opt/qt` 下 native `qt-app.service`（`127.0.0.1:3000`），PG 16 / MinIO 在 Docker（`docker-compose.prod.yml`，仅绑 `127.0.0.1`），Nginx 反代 80。`deploy.sh` 在 `next build` 前会**先停旧应用释放内存**，构建期存在短暂停机，不是零停机滚动发布。
- 常用入口：服务器 `cd /opt/qt && sudo -E ./scripts/prod/deploy.sh`；本地 `./scripts/prod/remote-deploy.sh [--dry-run] [--no-tmux]`；回滚 `bash scripts/prod/rollback.sh [--to <sha|tag>] [--list] [--skip-smoke]`。回滚不执行 DB 反向迁移。
- 详细流程只维护在 [docs/ops/deploy-current.md](docs/ops/deploy-current.md) 与 [docs/ops/operations-runbook.md](docs/ops/operations-runbook.md)，不要在 AGENTS/README 复制大段脚本步骤导致二次漂移。
- MinIO 永不暴露公网；HTTPS 站点生产必须设 `FORCE_HTTPS=true`；首次部署或改密钥后核对 `.env` 与 cron `source .env` 行为。不要读取、打印或外发与任务无关的密钥/私钥/凭据文件。

## 文档维护约定

- 当前事实只写在持续维护文档：`README.md`、`docs/README.md`、`docs/architecture/`、`docs/user/`、`docs/ops/`（不含 `deploy-history/`）、`docs/reference/`、`scripts/README.md`、`ops/README.md`、`prisma/migrations/README.md`。
- 改代码行为时同步更新对应持续维护文档和 `CHANGELOG.md`；不要把版本流水账追加进用户手册或架构文档末尾。
- `docs/superpowers/`、`docs/history/`、`docs/ops/deploy-history/`、`CHANGELOG.md` 的旧版本段落属于历史记录：不篡改当时事实，只修复链接或加归档说明。发现历史方案与代码冲突，在持续维护文档写清当前事实并链接归档。
