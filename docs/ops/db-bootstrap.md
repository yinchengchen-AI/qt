# 数据库初始化、迁移引导与 Drift 恢复

`prisma/migrations/` 下的 SQL 文件是代码与每个已部署数据库 `_prisma_migrations` 表之间的合同。**已提交迁移不可删除、改名或改写 SQL**。本文说明全新空库迁移、两个历史 SQL 雷区、drift/校验和恢复与新增迁移规则。规则同步见 [../../AGENTS.md](../../AGENTS.md)。

## 1. 四个迁移入口的区别

| 入口 | 内部实际执行 | 适用场景与限制 |
|---|---|---|
| `bash scripts/shared/migrate-deploy.sh`（**全新库统一入口**） | 循环执行 `pnpm exec prisma migrate deploy`；只对精确匹配的 `20260630`、`20260817` 以及 `1304` 前置 `paymentPrevStatus` 缺口做受状态约束的 resolve / `rolled-back` 恢复和补偿 DDL（最多 6 轮），最后仍幂等补 `BankTransaction.paymentPrevStatus` 列兜底 | CI、`dev:setup` 和新机引导使用。**内部硬编码 `pnpm exec`**，机器必须有 pnpm。脚本只认 `DATABASE_URL`，不会自动改用 `MIGRATION_DATABASE_URL` |
| `npm run prisma:deploy` / `npx prisma migrate deploy` | 裸跑 `prisma migrate deploy` 应用未应用迁移 | 适合已越过两个历史雷区的**现有库**；**直接跑在全新空库上会撞 `20260630` 和 `20260817` 失败** |
| `scripts/prod/deploy.sh` 内联迁移 | 先执行 `1302` 前置 SQL 兼容保护 `scripts/shared/pre-migrate-invoice-app.sql`（空库/已建约束库纯 no-op，生产用 owner `MIGRATION_DATABASE_URL`），再跑 `prisma migrate deploy`，只兜底 `20260630`（fallback 的 `psql` 用 `.env` 的 `DATABASE_URL`），**不兜底** `20260817`/`1304` 时序 | 只用于**已完成首次迁移引导的现有生产库**日常增量部署。不要用它给全新生产库首跑迁移 |
| `npm run prisma:migrate`（`prisma migrate dev`） | 建 shadow DB 从头校验/重放迁移并生成迁移 | **本项目禁用**。手写 PG enum、部分唯一索引与时序前置历史跟 shadow 全量重放不兼容；保留在 package.json 里不代表允许使用 |

`prisma.config.ts` 的 `datasource.url` 固定读 `process.env.DATABASE_URL`（dotenv 默认不覆盖已存在的进程环境变量）。所以生产要以 owner 跑时，在命令环境显式覆盖 `DATABASE_URL`：

```bash
DATABASE_URL="$MIGRATION_DATABASE_URL" bash scripts/shared/migrate-deploy.sh
DATABASE_URL="$MIGRATION_DATABASE_URL" npx prisma migrate status
```

本地开发 `.env` 的 `DATABASE_URL` 默认就是 owner `qitai`，直接跑包装脚本即可。若用 `npm run prisma:deploy` 跑现有库，也同样通过 `DATABASE_URL=... npm run prisma:deploy` 传入连接，不要临时改 `.env` 后忘恢复。

## 2. 全新库的前置角色与两个 SQL 雷区

### 2.1 前置角色：`qt_app` 必须存在（42704）

`20260704_grant_dunning_note_qt_app` 和 `20260711_login_security_hardening` 含**无 `pg_roles` 保护的** `GRANT ... TO qt_app`。全新库若还没有这个角色，会报 `SQLSTATE 42704: role "qt_app" does not exist` 并留下 failed 迁移记录。

先用 owner/超级用户幂等建角色（PostgreSQL 不支持 `CREATE ROLE IF NOT EXISTS`）：

```bash
docker exec -i qitai-postgres psql -U qitai -d postgres -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    EXECUTE 'CREATE ROLE qt_app BYPASSRLS NOLOGIN';
  END IF;
END $$;
SQL
```

角色属性按用途区分：

- **仅用于迁移 GRANT / CI**：`BYPASSRLS NOLOGIN` 足够（CI 就是这么建的）。`NOLOGIN` 角色不能用密码建立数据库连接，但 owner 可以 `GRANT` 给它或 `SET ROLE` 做权限测试。
- **作为生产运行时 `DATABASE_URL` 用户**：必须有 **`LOGIN` 和密码**（`CREATE USER ... WITH PASSWORD ... BYPASSRLS LOGIN`），并配好 schema `USAGE`、表/序列权限。若已有 `NOLOGIN` 角色要升级为运行时账号，执行 `ALTER ROLE qt_app WITH LOGIN PASSWORD '<强密码>'`。生产完整步骤见 [deploy-current.md §7](deploy-current.md)。

### 2.2 雷区 1：`20260630_message_type_enum_index`（42710 重复 enum）

- 原因：`20260627_message_type_enum_bootstrap` 为解早期时序死锁预建了 12 值 `MessageType` PG enum（超集）。文件名排在后面的 `20260630` 里裸写 `CREATE TYPE "MessageType"`，全新库完整重放必报 `42710 type "MessageType" already exists`。
- 包装脚本仅在该迁移名匹配时处理：先 `pnpm exec prisma migrate resolve --applied 20260630_message_type_enum_index`（SQL 文件不动），再通过 `prisma db execute` 补该迁移被跳过的剩余 DDL（把 `Message.type` 列 `ALTER COLUMN ... TYPE "MessageType" USING "type"::"MessageType"`，删旧 `Message_type_idx`，建 `"Message_type_receiverUserId_createdAt_idx" ("type", "receiverUserId", "createdAt")`），然后继续 `migrate deploy`。

### 2.3 雷区 2：`20260817_reconciliation_fixes`（42P01 表尚未创建）

- 原因：按文件名字符串排序 **`20260817...` 在 `20260820_bank_reconciliation` 之前**。`20260817` 除了 4 个 `RECONCILIATION_*` enum 值外还要给 `BankTransaction` 加 `paymentPrevStatus` 列，但全新库此刻还没建 `BankTransaction` 表，报 **`42P01 relation "BankTransaction" does not exist`**。
- 包装脚本同时匹配 `Migration name: 20260817_reconciliation_fixes` 和 `relation "BankTransaction" does not exist` 才处理：先幂等补 4 条 `ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS ...`（不依赖表），再 `migrate resolve --applied` 跳过这条并续跑后续迁移让 `20260820` 建表。
因此脚本在 `prisma migrate deploy` **失败后的 `elif` 分支**（首次失败或重跑遇到已有 failed `1304` 行报 P3009 都走同一分支）检查数据库真实状态（用 `pg` 查 `_prisma_migrations` 与 `information_schema.columns`，不依赖 Prisma 回显文案）：仅当 `202612311304` 处于 failed 未完成未回滚状态、且 `BankTransaction` 表已存在而 `paymentPrevStatus` 列缺失时，幂等补该列并执行 `migrate resolve --rolled-back 202612311304_reconciliation_hardening`（声明该失败迁移已回滚，随后由下一轮 `prisma migrate deploy` 正常执行并记录真实 checksum；**不修改已提交的 `1304` SQL**）。若 `paymentPrevStatus` 列已存在但 `1304` 仍失败，脚本落入未知错误分支原样非零退出。脚本末尾仍保留幂等补列兜底。

### 2.4 安全边界：为什么其他错误绝不自动 resolve

`migrate resolve --applied` 是告诉 `_prisma_migrations`“这条迁移已经成功执行”。如果真实原因是 SQL 错误、权限不足、数据冲突或连接中断，凭空标 applied 会让数据库**永久跳过结构变更**，上线后才在业务代码里爆缺列/缺索引。因此包装脚本对任何非上述精确特征/数据库状态匹配的错误都原样输出并退出非零（`1304` 走 `--rolled-back` 后必须真实执行 SQL 成功才算 applied）；循环上限 6 次用于防异常死循环。

## 3. 全新环境完整引导步骤

### 3.1 本地全新开发库

一键脚本方式（**全新数据目录必须先建 `qt_app` 角色**，`dev-up.sh` 自己不建角色）：

```bash
cp .env.example .env
docker compose -f docker-compose.postgres.yml up -d
docker exec -i qitai-postgres psql -U qitai -d postgres -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    EXECUTE 'CREATE ROLE qt_app BYPASSRLS NOLOGIN';
  END IF;
END $$;
SQL
npm run dev:setup
```

`dev:setup` 会在 `node_modules` 缺失时装依赖、跑 `migrate-deploy.sh`、`prisma generate`、`seed`、`seed:dev-users`、`seed:dev-customers`（100 条开发客户）并前台启动 `pnpm dev`。若想建干净库、不要 100 条开发客户，执行手动步骤：

```bash
docker compose -f docker-compose.minio.yml up -d
cp .env.example .env
pnpm install
bash scripts/shared/migrate-deploy.sh
npm run prisma:generate
npm run seed
npm run create-admin -- --employeeNo admin --name "系统管理员" --email admin@example.com
npm run dev
```

- 正式/生产数据不要跑 `seed:dev-customers`；本地测试账号需要时再跑 `npm run seed:dev-users`（创建统一 `DEV_QUICK_FILL_PASSWORD` 密码的 5 个账号，并会把软删的同名测试账号复活）。
- `create-admin` CLI 默认不强制首登改密；页面新建员工才生成随机初始密码并设 `mustChangePassword=true`。

### 3.2 全新生产库 / 隔离测试库

生产全新库必须按 [deploy-current.md §7](deploy-current.md) 完成容器启动、`qt_app` LOGIN 角色与 schema 权限、owner 身份跑 `migrate-deploy.sh`、权限核查、`npm run seed` 一次和 `create-admin` 后，再跑 `deploy.sh` 做日常增量部署。

隔离测试库（供本地 Vitest 使用，库名固定约定 `qt_biz_ci_test` 以通过 `test-db-guard`）：先确认 PostgreSQL 实例内已有 `qt_app` 角色，并用 owner 建好 `qt_biz_ci_test` 空库（不存在时 `CREATE DATABASE qt_biz_ci_test OWNER qitai;`），再在命令环境覆盖 `DATABASE_URL`：

```bash
export TEST_DB_URL='postgresql://qitai:qitai_pass@localhost:5432/qt_biz_ci_test?schema=public'
DATABASE_URL="$TEST_DB_URL" bash scripts/shared/migrate-deploy.sh
DATABASE_URL="$TEST_DB_URL" npm run seed
DATABASE_URL="$TEST_DB_URL" npm run seed:dev-users
DATABASE_URL="$TEST_DB_URL" npm test
```

不要把 `.env` 的日常开发库 `/qt_biz` 当全量测试库跑 `npm test`。CI 在全新 PG 16 service 上建 `qt_app`（NOLOGIN 供 GRANT）后走同一 `migrate-deploy.sh` + seed 流程。

## 4. 新增迁移的正确做法（不用 `migrate dev`）

1. **改模型**：更新 `prisma/schema.prisma`，保持仓库约定——`MessageType` 用原生 Prisma enum，多数业务状态/类别字段用 `String` + TS/Zod 约束；金额 `@db.Decimal(18,2)`，时间 `@db.Timestamptz(6)`。
2. **新建迁移目录手写 SQL**：目录名形如 `<排序时间戳>_<snake_case_名称>/migration.sql`，按字符串排序必须排在当前最新目录（现为 `202612311210_...`）**之后**（可用当前日期时分 12 位 `YYYYMMDDHHMM`，若同分钟冲突保证字典序唯一递增）。不要改 `migration_lock.toml`。
3. **前向、注意锁表与部分索引**：加列尽量可空或带默认值；部分唯一索引等只在 SQL 写并注释说明，不要在 `schema.prisma` 同时加 `@unique` 把它变回全表唯一。例如：`CREATE UNIQUE INDEX IF NOT EXISTS "..." ON "Customer"("unifiedSocialCreditCode") WHERE "unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL;`。
4. **`MessageType` 变更**：用 `ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS '...';`，并同步 `lib/types/enums.ts` 的 `MESSAGE_TYPE`、`server/events/bus.ts` 映射和 `lib/shared/status.ts` 标签。
5. **新表必须给 `qt_app` 幂等 GRANT**（BYPASSRLS 不旁路表权限）：

```sql
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "NewTable" TO qt_app;
  END IF;
END $$;
```

6. **权限默认新增需跨环境生效时**：写一次性幂等 JSONB 合并 `Role.permissions` 的迁移（参考 `202612290001_system_menu_redesign`），不要靠部署后跑无参 `seed-roles`（会覆盖线上自定义权限）。
7. **双路径验证**：① 新建一次性空库从 0 跑包装脚本到最新并 `migrate status` 无 pending/failed；② 在已有库副本的隔离测试库上增量迁移并跑相关集成测试。已合并迁移出需求仍新建补偿迁移，不改原文件。

## 5. Drift、checksum 不一致与失败迁移恢复

先用只读命令看真实状态：

```bash
npx prisma migrate status
docker exec -it qitai-postgres psql -U qitai -d qt_biz -c 'SELECT migration_name, started_at, finished_at, rolled_back_at, checksum FROM _prisma_migrations ORDER BY started_at;'
```

### 场景 A：数据库已应用某迁移，但本地缺该目录（drift）

`migrate status` 报 `The migrations from the database are not found locally`。通常是历史误删/改名了目录，或本地切到了太老的分支：

1. 在 git 历史找包含原文件的提交：`git log --all --oneline -- prisma/migrations/<migration_name>/migration.sql`（必要时加 `--full-history`）。
2. 把**原目录原文件名、字节完全一致**的内容恢复出来。命令示例（先确认目标路径正确）：

`git show <commit>:prisma/migrations/<migration_name>/migration.sql > prisma/migrations/<migration_name>/migration.sql`

3. 若不同分支的同名文件内容曾不一样，以**已部署生产库对应的发布 tag/分支**中的原文件为准（`git show vX.Y.Z:<path>` 对照）。恢复后跑 `npx prisma migrate status` 确认 drift 消失，再应用真正未应用的新迁移。
4. **禁止**用 `migrate resolve` 或直接删 `_prisma_migrations` 行掩盖本地缺文件——那只会让仓库永久丢失 schema 演进记录。

### 场景 B：本地有迁移文件，数据库尚未应用

常见于 `git pull` 后未跑迁移。确认连接串正确（生产以 `DATABASE_URL="$MIGRATION_DATABASE_URL"` 传 owner）后执行迁移并 `migrate status` 复核。正常存量库增量用 `prisma migrate deploy` 即可；若目标是未初始化的新空库，用包装脚本完整引导。

### 场景 C：已应用迁移 checksum 不一致（历史 SQL 被改过）

说明本地文件内容与 DB 记录应用时的内容不同。从 git tag/历史提交找到与 DB 一致的原始文件（对照生产发布 tag `git show vX.Y.Z:<path>` 最快），把本地工作区文件恢复成与 DB 完全一致的字节版本，再跑 `migrate status`。如果错误版本已经在某个库被执行过，不要继续改旧文件对齐，先摸清库实际结构，再通过**新增补偿迁移**收敛 schema。

### 场景 D：增量迁移执行失败（P3018，`finished_at` 为空）

1. 先查错误 SQLSTATE（42501 权限、42P07 已存在、23505 唯一冲突等）与实际 DB 对象，判断该迁移是否已在事务内整体回滚，还是留下部分 DDL/enum 变更。
2. **仅限尚未合入 main 的本分支新迁移**：修好这条新迁移 SQL，由负责人确认失败残留已回滚/清理后执行 `migrate resolve --rolled-back <name>`，再重跑 deploy。
3. **已合入 main 或已在其他环境应用的迁移**：文件不可改；处理残留后用**新补偿迁移**继续。除包装脚本明确支持的两个历史雷区外，不要把自动 `resolve --applied` 套到未知失败上。

## 6. 为什么不能把历史迁移 squash 成一个 init

生产库 `_prisma_migrations` 已记录全部已应用迁移的目录名与 checksum。如果把几十个目录删成一个 `init`，所有已部署环境跑 `migrate deploy` 都会报本地缺迁移（drift）或被迫清库重置；新空库虽然看似省事，却毁掉所有存量环境的升级路径与审计链。同一个**尚未合入 main** 的 PR 内的多个 WIP 迁移可以在合并前整理成一条语义清晰的新迁移；一旦合并即冻结。截至 v0.31.1 仓库共 **66 个迁移目录**（完整索引见 [../../prisma/migrations/README.md](../../prisma/migrations/README.md)）。

## 7. 本地开发库重建与 schema 快照

### 7.1 本地开发库清空重建（仅限本地，生产严禁）

本地 compose 用的是**宿主机绑定目录** `./docker-data/postgres`（`./docker-data/postgres:/var/lib/postgresql/data`），不是旧文档写的具名卷 `qt-biz_postgres_data`；仓库也没有旧文档引用的 `docker-compose.dev.yml`。因此只跑 `docker volume rm` 根本清不掉数据。

1. 用 `npm run dev:down` 停掉本地 dev 与 PG/MinIO 容器（确认无残留进程占用数据目录）。
2. 确认你当前在**本地开发机仓库根目录**，且 `./docker-data/postgres` 的数据无需保留。删除该本地目录，或先改名备份为 `./docker-data/postgres.bak-<日期>`（它位于 gitignored 的 `docker-data/` 下）。**绝不能对服务器 `/opt/qt/docker-data/postgres` 做此操作**。
3. 重新按 §3.1 拉起 PG/MinIO → 确保 `qt_app` 角色存在 → `migrate-deploy.sh` → `seed` → 需要时 `seed:dev-users`。

### 7.2 生成 schema DDL 快照（只读参考，不入 git）

```bash
npm run db:snapshot
OUTPUT=/tmp/current-schema.sql npm run db:snapshot
```

`scripts/shared/dump-current-schema.ts` 实际执行 `npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`（从 Prisma schema 生成“空库 → 当前 schema”的 DDL），加注释头写到默认 `docs/db-schema-snapshot.sql` 或 `OUTPUT` 指定路径，不写 `_prisma_migrations`。脚本开头要求环境里有非空 `DATABASE_URL`（即使这条 diff 不连数据库），所以 `.env` 需先配置。

注意两个边界：

- 快照**只看 `schema.prisma`**：手写 SQL 里的部分唯一索引、RLS policy、`GRANT ... TO qt_app`、额外 PG enum 值等可能不完整。查真实库策略/索引/权限请用 `psql` 查 `pg_policies`、`pg_indexes`、`information_schema` 或只读 `pg_dump --schema-only` 到 `/tmp` 对比（不要直接拿整份 dump 当迁移重放）。
- 默认输出文件已在 `.gitignore`（文件内带生成时间戳），**不要 `git add -f` 提交**。
