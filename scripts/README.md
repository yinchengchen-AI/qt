# 脚本目录与 CLI 使用说明

> 最近核对：2027-01-01（对照 `package.json` 与 `scripts/` 源码）。运行任何写库脚本前先确认当前 `.env` 或环境变量 `DATABASE_URL` 指向哪台机器、哪个库。这些 CLI **不共享应用 session，多数也没有测试库守卫**——把 `DATABASE_URL` 指到生产，它们就会直接改生产。

## 1. 目录分工与通用规则

```text
scripts/
├── data-quality/  当前数据模型的发票数据质量回填、分类、历史 force 回款确认 CLI
├── dev/           本地开发一键启动/停止、开发种子、压测、真实付费 AI 冒烟、UTF-8 检查
├── migrate/       历史迁移脚本（部分已失效于当前 schema，严禁日常运行）
├── ops/           cron 健康自检、孤儿 tmp 附件 dry-run/软删清理 CLI
├── prod/          生产部署、回滚、远端触发、备份、审计归档包装与 cron 同步
├── release/       CHANGELOG 草稿打印与 AppRelease 幂等自动发布
└── shared/        迁移包装、账号/角色/字典种子与同步、区划生成与 schema 快照工具
```

通用注意事项：

- **包管理**：`package.json` 中的脚本用 `npm run <name>` 执行即可，但 `dev:setup` / `dev:up` 与 `migrate-deploy.sh` 内部会调用 `pnpm`。给 `npm run` 脚本传 CLI 参数必须加 `--`，例如 `npm run create-admin -- --employeeNo admin ...`；直接 `npx tsx scripts/...` 调用则直接跟参数。
- **“dry-run”约定不统一，先看脚本源码**：
  - `data-quality/*.ts`、`customer-district-backfill.ts` 与 `ops/cleanup-orphan-attachments.ts`：默认 **dry-run**，需 `--apply` 才写业务表。
  - `contract-status-simplify-dict.ts`：**默认就真写库，只有传 `--dry-run` 才不写**。
  - 任何 `--dry-run` 只针对目标业务写入（具体看实现），仍可能读取外部库或往 `ops/legacy/reports/`、`/tmp` 写报告文件。
- **报告文件会弄脏 git 工作区**：`legacy-fineui.mjs`（即使 dry-run）覆盖写已被 git 跟踪的 `ops/legacy/reports/migrate-report.json`，`verify.mjs` 覆盖跟踪的 `verify-report.json`，`legacy-fixup.mjs` 覆盖跟踪的 `fixup-report.json`；`customer-district-backfill.ts` 也在 `ops/legacy/reports/` 新建未忽略的 JSON 报告。`deploy.sh` preflight 要求 `git status --porcelain` 为空（含未跟踪非忽略文件），所以**不要在生产 `/opt/qt` 随手运行这些脚本**，否则下一次部署会因“工作区有未提交改动”失败。确需运行时先备份原报告，事后清理临时报告、恢复原报告文件，或在不与部署目录冲突的独立 checkout 中执行。
- 打印目标库信息但**不泄露密码**的预检方式（脚本内部一般 `dotenv` 会读 `.env`；这条直接 `node -e` 需要先 source `.env`）：

```bash
set -a && . ./.env && set +a
node -e 'const u=new URL(process.env.DATABASE_URL); console.log({user:u.username,host:u.hostname,port:u.port,database:u.pathname})'
```

## 2. `package.json` 常用脚本速查

### 2.1 开发、构建、测试与数据库

| 命令 | 实际内容与备注 |
|---|---|
| `npm run dev` | `next dev`（`predev` 先跑 `prisma generate`），默认 <http://localhost:3000> |
| `npm run dev:setup` / `npm run dev:up` | **两者是同一个脚本** `scripts/dev/dev-up.sh`（`dev:up` 不是只起 Docker）：起本地 PG/MinIO、等健康、无 `node_modules` 时 `pnpm install`、`migrate-deploy.sh`、`pnpm prisma:generate`、`seed`、`seed:dev-users`、`seed:dev-customers`（100 个开发客户），最后前台 `pnpm dev` |
| `npm run dev:down` | `scripts/dev/dev-down.sh`：按 `.next-pid.txt` 或 `pkill -f "next dev"` 停 dev，再 `docker compose ... down` 停 MinIO 与 PG 容器；**保留 `./docker-data/` 数据** |
| `npm run build` / `npm run start` | `prebuild` 先 `prisma generate`，再 `next build`（`ignoreBuildErrors: true`）/ `next start` |
| `npm run typecheck` / `npm run lint` / `lint:fix` | `tsc --noEmit`（`pretypecheck` 也跑 generate）/ ESLint 9 flat config |
| `npm test` | `vitest run`（`pretest` 跑 generate），文件串行。**先把 `DATABASE_URL` 指到 `/qt_biz_ci_test`**，见 [README](../README.md) |
| `npm run test:e2e` | `playwright test --project=chromium && ... ipad-portrait && ... iphone-13` 串行链，**前一套失败就停止，不继续后两套**；`:3000` 有服务时复用（`reuseExistingServer: true`），否则自动起 dev |
| `npm run prisma:generate` / `prisma:status` / `prisma:studio` | 生成 client / 查看迁移状态 / 打开 Prisma Studio |
| `npm run prisma:deploy` | 裸 `prisma migrate deploy`，仅用于已越过两个 fresh 雷区的现有库；新空库用 `bash scripts/shared/migrate-deploy.sh` |
| `npm run prisma:migrate` | `prisma migrate dev`——**本项目禁用**（shadow DB 重放不兼容既有历史） |
| `npm run db:snapshot` | 生成 gitignored 的 `docs/db-schema-snapshot.sql`（只按 `schema.prisma` diff），可用 `OUTPUT=/tmp/x.sql npm run db:snapshot` 改输出位置 |

### 2.2 系统种子与账号

| 命令 | 行为与危险边界 |
|---|---|
| `npm run seed` | `prisma/seed.ts`：重置 5 内置角色默认 `permissions/name/description/isSystem`，upsert `system` 占位用户（**不能登录**），对 `DICT_DEFS` upsert（`update: {label,sort}`，保留 `isActive`），upsert 5 个种子部门（`tech/biz/fin` + 技术部下 `tech_ops/tech_web`）。**只限全新库初始化一次** |
| `npm run seed-roles` | 默认把内置角色 `permissions/name/description` 重置为 `ROLE_PERMISSIONS` 并 upsert `system` user。**部署补跑必须用** `npm run seed-roles -- --preserve-permissions`（或 `npx tsx scripts/shared/seed-roles.ts --preserve-permissions`），只补缺角色和 system user、不覆盖已有权限/名称/描述 |
| `npm run seed-dicts` | `scripts/shared/seed-dicts.ts`：对 `DICT_DEFS`（107 条）upsert，`update` 写 `label/sort`、保留已有 `isActive`、不删额外编码；会覆盖你手工改过的中文名/排序 |
| `npm run seed:dev-users` | `scripts/shared/seed-test-users.ts`：幂等 upsert `admin/sales/finance/ops/expert` 5 个账号，密码取 `DEV_QUICK_FILL_PASSWORD`（默认 `dev-only-fill`），`mustChangePassword=false`；**若同名账号曾软删会自动复活**（输出 `[RESURRECT]`）。仅限 dev/test |
| `npm run seed:dev-customers` | `scripts/dev/seed-yuhang-linping-customers.ts`：按 `DEV-YHLP-0001..0100` 前缀幂等建 100 个开发客户并在 5 个测试用户间分配 owner，已存在编号跳过；追加 `--reset` 会**先删除所有 `DEV-YHLP-*` 再重建**（危险，仅本地 dev） |
| `npm run create-admin` | 首次建管理员 CLI（详见 §3.1），生产日常新建员工优先用 Web 页面（有归一化、审计和强制首登改密） |
| `npm run reset-password` | 按工号/id 重置密码 CLI（详见 §3.2），救火用 |

### 2.3 发布、迁移与压测

| 命令 | 说明 |
|---|---|
| `npm run changelog:draft` | 只向 stdout 打印 CHANGELOG 草稿并列出区间内 DB schema 文件，**不写任何文件**。参数：`--patch`（默认）/`--minor`/`--major`，以及空格形式 `--from <ref>`（不支持 `--from=<ref>`） |
| `npm run release:publish` | 执行 `scripts/release/publish.ts` 写 `AppRelease`（详见 §8） |
| `npm run divisions` | 运行 `scripts/shared/generate-divisions.cjs`，重新生成已跟踪的 `lib/shared/china-divisions.ts`（含杭州区划覆盖），不写数据库 |
| `npm run sync-dict` | `scripts/shared/sync-dict-from-enum.ts`，**当前只同步 `CONTRACT_STATUS` 一类**（详见 §3.3），支持 `--dry-run`、`--only=CONTRACT_STATUS`（必须等号形式） |
| `npm run loadtest` | `scripts/dev/loadtest.mjs` 压测 `/api/customers`（GET），**硬编码 admin/123456 登录**，直接跑极易触发锁定，见 §4.1 |
| `npm run migrate:contract-status-dict` / `migrate:customer-district` / `migrate:legacy*` | 见 §5 历史迁移区。**其中 `migrate:legacy*` 已不适配当前 schema，禁止运行** |

`bash scripts/shared/migrate-deploy.sh` 与生产 `prod/deploy.sh` 会在 `prisma migrate deploy` 前先执行 `scripts/shared/pre-migrate-invoice-app.sql`：空库（尚无 `Invoice` 表）或 `Invoice_applicationNo_key` 约束已存在的库通过 PL/pgSQL `RETURN` 直接早退跳过（**纯 no-op**）；仅对尚未建约束的旧库，为 `BTRIM(invoiceNo)` 非空重复组按 `id` 排序 `rn > 1` 的后序行预填 `APP-<id>`（其余 NULL 行由 `1302` 原 SQL 回填），事务 `lock_timeout` 10s。该文件是 1302 的前置兼容保护，不修改任何已发布迁移 SQL，也不走 `migrate resolve`；生产 wrapper 显式用 `DATABASE_URL="$MIGRATION_DATABASE_URL"`（owner），预兼容失败会中止后续迁移。

## 3. `scripts/shared/` 重点 CLI 参数与陷阱

### 3.1 `create-admin.ts`（`npm run create-admin`）

参数：

- 必填：`--employeeNo <工号>`、`--name <姓名>`、`--email <邮箱>`（简版邮箱正则校验）。
- 密码：`--password <密码>`，或环境变量 `CREATE_ADMIN_PASSWORD`，或 TTY 交互提示；都不给且 stdin 非 TTY 时 exit 2。脚本只检查 `password.length >= 8`（**没调用全局 72 字节 `passwordSchema`**），为兼容 bcrypt 仍请控制在 UTF-8 ≤72 字节。
- 可选：`--role <code>`（默认 `ADMIN`，必须已存在于 `Role` 表）、`--phone <手机号>`；`-h` / `--help` 打印帮助。

已知代码边界（与旧注释不同，务必知悉）：

1. **工号和邮箱不做 trim/lowercase 归一化**（直接 `employeeNo: args.employeeNo` 落库），而登录端会把输入转小写后查 `employeeNo`。**必须传全小写、无空格的工号和邮箱**，否则大写工号创建成功但登录查不到。
2. **密码交互输入会明文回显**：`promptPassword()` 用普通 `readline.question(...)`，输入时没有关闭回显（脚本最后打印的 `not echoed` 只是指结果摘要不再打印密码）。录屏/投屏/共享终端环境不要现场输入真实密码；`--password` 参数则可能留在 shell history 和 `ps` 进程参数里。
3. **直接 Prisma 建号，不写 `OperationLog` 审计**，`mustChangePassword` 走 schema 默认 `false`（创建后可直接登录）。角色表需先 `seed` 或 `seed-roles` 存在目标 role。
4. **软删同名账号不会自动复活**：查重发现 `existing.deletedAt` 非空时不拦截也不更新原行，继续 `prisma.user.create` 撞数据库唯一约束 `P2002` 失败。生产日常建员工请优先用【员工管理 → 新建员工】页面（service 有 lowercase 归一、10 位随机密码、强制首登改密、审计和缓存失效）。

### 3.2 `reset-password.ts`（`npm run reset-password`）

- 定位参数二选一：`--employeeNo <工号>` 或 `--id <cuid>`（至少一个，只查 `deletedAt: null` 用户）；目标用户必须是 `ACTIVE`（非 ACTIVE exit 1）。
- 密码来源：`--password` → 环境变量 `RESET_PASSWORD` → TTY 交互输入（**同样 `readline.question` 明文回显**，非 TTY 无密码 exit 2；**不会自动生成 20 位密码**，脚本顶部旧注释已过时）。
- 密码校验：使用全局 `passwordSchema`（≥8 字符、UTF-8 ≤72 字节），不通过 exit 2；bcrypt cost 12。
- 成功后同一事务：更新密码哈希、`mustChangePassword=true`、清失败计数与锁定、`sessionVersion + 1`、把所有未使用 `PasswordResetToken` 标为已使用。**直接操作 DB、不写 `OperationLog` 审计，也不调用应用进程的 `invalidateAuthCache`**：运行中服务的身份缓存 TTL 为 2 秒，旧 JWT 最迟约 2 秒后失效（Web 页面重置会主动清缓存立即失效）。

### 3.3 `sync-dict-from-enum.ts`（`npm run sync-dict`）

- 尽管文件名和头注释叫“enum 同步器”，源码 `TARGETS` 数组目前**只有 `CONTRACT_STATUS`（DRAFT/ACTIVE/CLOSED）**一项，不会同步其他状态或业务字典。
- 规则：enum 有 DB 缺 → insert；DB 已有 → 更新 `label/sort` 且强制 `isActive=true`；enum 没有但 DB active → 软停用 `isActive=false`。幂等、不物理删行。
- 参数：`--dry-run`（只打印计划不写库）、`--only=CONTRACT_STATUS`（`--only=` 必须紧跟值，`--only CONTRACT_STATUS` 不被识别；传未知类目报错退出）。npm 调用：`npm run sync-dict -- --dry-run`。
- 直接 `new PrismaClient` 写库，不写 service 审计。

## 4. `scripts/dev/` 其他工具

### 4.1 `loadtest.mjs`（`npm run loadtest`）——有锁号风险

- 作用：先向 `${BASE}/api/auth/callback/credentials` 登录，再持续请求 `${BASE}/api/customers`（只发 GET 读请求），统计 200、HTTP 错误、网络错误与延迟。
- 环境变量：`BASE`（默认 `http://localhost:3000`）、`CONCURRENCY`（默认 `50`）、`DURATION_MS`（默认 `5000` 毫秒）。
- **重大限制**：源码把 `employeeNo: "admin"` 和 `password: "123456"` **写死**（不读 env 密码）。当前 `seed:dev-users` 默认密码是 `dev-only-fill`，直接对默认开发库跑会连续密码错误：接口全返回 401 计入 `httpErr`，同时迅速触发 **admin 账号锁定（默认 15 分钟）和 IP 限速（429）**！
- 只在一次性本地压测库先把临时 admin 密码设为脚本预期值（或改本地未提交脚本后恢复）再跑，**严禁对生产 URL 跑**。

### 4.2 `smoke-deepseek-contract.ts`——真实付费 API 冒烟

```bash
npx tsx scripts/dev/smoke-deepseek-contract.ts --confirm-paid
```

- 不加 `--confirm-paid`：只打印跳过提示并正常退出（exit 0），不发起上游调用。
- 加 `--confirm-paid` 后：① 安全护栏要求 `.env` 的 `DATABASE_URL` hostname 必须是 `localhost`、`127.0.0.1` 或 `::1`；② 要求已配 `DEEPSEEK_API_KEY`；③ 内置生成纯合成英文 1 页 PDF（无真实客户数据）调生产 `requestOcrText`、要素提取（Flash 非思考 + 引文校验）和研判链路（chat 传 `cacheResult: false` 不写结果缓存）。
- 会**产生真实 DeepSeek OCR/模型费用**并在本地 DB 写 `AiUsageLog` 用量记录（不写客户/合同业务表）；需要本地 DB 已初始化字典等系统数据。

### 4.3 编码检查脚本

`utf8-doctor.sh` / `.ps1` 检查编码环境，`enable-utf8.ps1` 幂等配置 Windows PowerShell UTF-8。注意 `utf8-doctor.sh` **退出码恒为 0**（末尾无显式 `exit 1`），要看输出 `FAIL` 字样；详见 [中文乱码排障](../docs/reference/encoding.md)。

## 5. `scripts/migrate/` 历史迁移区（多数不要再跑）

### 5.1 一次性字典/字段回填脚本

| npm 脚本 | 默认行为与参数 | 当前定位 |
|---|---|---|
| `npm run migrate:contract-status-dict` → `contract-status-simplify-dict.ts` | **默认真写库**！加 `--dry-run`（`npm run migrate:contract-status-dict -- --dry-run`）只预览。软停用非 `DRAFT/ACTIVE/CLOSED` 的 active `CONTRACT_STATUS` 项并 upsert 新 3 项 | 2026-06 合同状态简化配套一次性迁移。当前该字典已是系统只读且种子已含新 3 态，日常不要跑 |
| `npm run migrate:customer-district` → `customer-district-backfill.ts` | **默认 dry-run**；加 `--apply` 才写（`:dry` npm 别名就是传 `--dry-run`）。按地址与静态区划树回填历史空 `district` | 历史脏地址辅助回填。运行会在 `ops/legacy/reports/` 生成 JSON 报告文件（未 gitignore），跑完清理临时报告避免 git 变脏。不走应用 service |

### 5.2 旧 FineUI MySQL 迁移（`migrate:legacy*` 系列——禁止在当前库运行）

2026-06 迁移归档背景见 [ops/legacy/README.md](../ops/legacy/README.md)。当前代码状态下：

| 脚本 / npm 命令 | 现状 | 为什么不要跑 |
|---|---|---|
| `legacy-fineui.mjs`（`migrate:legacy`、`migrate:legacy:dry`） | **已失效于当前 schema** | 源码调用 `pg.project.create(...)`，而 `Project` 表早已 DROP、Prisma Client 无 `project` delegate。虽支持 `--dry-run` 不写 PG，仍写跟踪报告 `ops/legacy/reports/migrate-report.json` |
| `verify.mjs`（`migrate:legacy:verify`） | **已失效** | 多处 `pg.project.count()/findMany()`，当前 Prisma Client 无 `project`，运行即报错；还覆盖写跟踪的 `verify-report.json` |
| `legacy-fixup.mjs`（`migrate:legacy:fixup`） | **历史破坏性脚本，禁止运行** | 无 dry-run 保护，连源码写死参数的旧 MySQL，重配 `Payment.invoiceId`（180 天窗口）、按旧 areas 改客户地区，并给无电话客户创建已下线 `ContactPerson` 记录；覆盖写跟踪的 `fixup-report.json` |
| `legacy-attachments.mjs`（`migrate:legacy:attachments`、`...:dry`） | **历史附件专项，非日常工具** | 把 `LEGACY_UPLOAD_DIR`（默认 `/tmp/legacy-upload`）文件 PUT 到 MinIO、插 `Attachment` 并替换 `Contract.attachments` JSON 的 `legacy-*`；支持 `--dry-run`、`--limit=N`、`--contract=<id>`（均需等号连接值）。只在明确恢复历史附件并审阅代码/备份后才可考虑 |

追溯当年迁移结果只需只读查看 `ops/legacy/reports/` 已归档报告与 `ops/legacy/README.md`。

## 6. `scripts/data-quality/`（默认 dry-run，显式 `--apply` 才写）

三个脚本都用 `npx tsx scripts/data-quality/<name>.ts` 运行（`package.json` 无单独 npm 别名）：

| 脚本 | 作用 | 执行方式 |
|---|---|---|
| `backfill-invoice-dq-dates.ts` | 仅对 `OPEN INVALID_AGING_DATE` 的未删 `ISSUED` 发票按旧 TSV CSV 回填早于 2000-01-01 的异常日期字段（不改正常日期字段；源日期无效/<2000 跳过；金额保留原始字符串经 `Prisma.Decimal` 与 `MONEY_TOLERANCE` 比对，不经 Number 浮点）；`--apply` 分块事务内 `FOR UPDATE` 重读最新值后更新并写 `INVOICE_DQ_DATE_BACKFILL` 审计 | 先 `--dry-run`（默认）看 candidates/matched/skipped/samples，确认后 `--apply`；只处理异常日期，其它三类问题由分类脚本/在线重检测处理 |
| `classify-invoice-dq.ts` | 调共享 DQ runner（`lib/invoice/data-quality.ts` + `server/services/invoice/data-quality.ts`）重分类四类问题：新增 OPEN、重开 RESOLVED（清 resolvedAt）、自动关闭 stale OPEN、更新 detail；`issueRows` 表示问题项数，另打印 `affectedInvoices` 与各变更计数 | 先 `--dry-run`（默认，零写入）看汇总，确认后 `--apply`（Serializable 事务，写 `INVOICE_DQ_RECLASSIFY` 审计，`actorId=system`、`entityId=SCRIPT`）；异常数据页对 FINANCE/ADMIN（有 `INVOICE.UPDATE`）也提供在线预览确认入口 |
| `confirm-force-backfill-payments.ts` | 处理 v0.26.1 之前遗留为 PLANNED 的 force 补录回款，逐笔调用 `paymentAction(confirm)`（缺 `bankRefNo` 跳过并容错） | 先 `--dry-run` 预览，确认后 `--apply`；`--apply` 会改回款状态、发 `PAYMENT_RECEIVED` 消息并写审计，操作前务必备份 |

其中 `backfill-invoice-dq-dates.ts` 只覆盖异常字段：`actualIssueDate` 异常时回填匹配旧票据的 `invoiceDate`；`dueDate` 异常时统一补为该旧票据 `invoiceDate + 30 天`，即使 `actualIssueDate` 正常也是如此。这个 +30 天是合成账期假设，不是原始票据的到期日数据，也不是按当前正常 `actualIssueDate` 再推 30 天，执行 `--apply` 前务必先审 `--dry-run` 样本。

这些脚本读取 `DATABASE_URL`（部分直接连 DB、部分调 service），**没有“非本地库拒绝执行”保护**，执行前务必用 §1 的 URL 解析命令确认库名并先备份。

## 7. `scripts/prod/` 与 `scripts/ops/`（运维脚本）

| 脚本 | 风险级别与调用方式 | 文档入口 |
|---|---|---|
| `prod/deploy.sh` | **生产发布/写库/重启**：服务器 `/opt/qt` 下 `sudo -E ./scripts/prod/deploy.sh`（build 前先停服） | [deploy-current.md](../docs/ops/deploy-current.md) |
| `prod/rollback.sh` | **生产代码切换/重建**：`--list`（只读）、`--to <sha>`、`--to <tag>`、`--skip-smoke`。已知 `.rollback-*` 分支名非法导致自动备份失败、且切到 detached HEAD，用前务必先做手工备份分支 | [deploy-current.md §5](../docs/ops/deploy-current.md) |
| `prod/remote-deploy.sh` | 本地触发远端 SSH/tmux：`--dry-run`（仍需本地私钥和 `DEPLOY_HOST`）、`--no-tmux`、`-h`/`--help`；环境变量 `DEPLOY_TARGET_FILE`、`DEPLOY_KEY` | [deploy-current.md §4](../docs/ops/deploy-current.md) |
| `prod/sync-cron.sh` | 同步 `ops/qt-jobs.cron` 到目标文件（默认 `/etc/cron.d/qt-jobs`，也可传第一个参数自定义路径）。写 `/etc/*` 需 root；有差异先备份。**本地无风险测试（已实测）**：`QT_CRON_BACKUP_DIR=/tmp/qt-cron-backup-test bash scripts/prod/sync-cron.sh /tmp/qt-jobs.test`——必须同时覆盖 `QT_CRON_BACKUP_DIR`，因为脚本会无条件先 `mkdir -p` 默认备份目录 `/var/backups/qt-cron`，不覆盖普通用户会权限失败；非 `/etc/` 目标且未设 `QT_CRON_RESTART=1` 时不重启系统 cron | [ops/README.md](../ops/README.md) |
| `prod/backup.sh` | **写备份文件/清理超期备份**：dump PG 到 `BACKUP_DIR`、可选镜像 MinIO 并写 `last-backup.json`，按 `DAYS_TO_KEEP`（默认 30）删旧 `.dump`。参数由环境变量控制（`DOCKER_PG`、`BACKUP_DIR`、`BACKUP_MIRROR_MINIO`、`MINIO_BACKUP_BUCKET`、`DAYS_TO_KEEP`、`MIGRATION_DATABASE_URL` 等） | [operations-runbook.md §4](../docs/ops/operations-runbook.md) |
| `prod/audit-cleanup.sh` | **高危删库前归档**：需环境已 source `CRON_SECRET`，POST `${APP_URL:-http://127.0.0.1:3000}/api/jobs/audit-log-archive`（`x-cron-secret` + `{"force":true}`）。尾参 `$1` 年限只打印忽略提示，实际年限以页面参数为准；归档验证失败不删日志 | [operations-runbook.md §5](../docs/ops/operations-runbook.md) |
| `ops/cron-healthcheck.sh` | 检查 crond、最近任务日志、3000 端口、`/login` 与 PG `pg_isready`；写 `/var/log/qt-cron.log`，有 fail 且配 `FEISHU_WEBHOOK_URL` 时发 webhook。**退出码有效**（fail=1，warn/ok=0）。详细输出只传 `--verbose`（脚本本就跑一次即退出，`--once` 变量未使用，且只解析 `$1`） | [operations-runbook.md §3](../docs/ops/operations-runbook.md) |

### 7.1 `cleanup-orphan-attachments.ts`：孤儿 tmp 附件软删

```bash
# 默认就是 dry-run；显式 --dry-run 也完全相同，均不写 DB/审计
npx tsx scripts/ops/cleanup-orphan-attachments.ts --dry-run

# 仅预览两个指定 id 的 14 天候选（--ids 去重后最多 1000 个）
npx tsx scripts/ops/cleanup-orphan-attachments.ts --dry-run --older-than-days 14 --ids=id1,id2

# 核对目标库与候选后才允许写；--apply 和 --dry-run 同时传会报错退出
npx tsx scripts/ops/cleanup-orphan-attachments.ts --apply --older-than-days=7
```

候选必须同时满足：未软删、`objectKey` 以 `tmp/` 开头、`uploadedAt < 当前时间 - N 天`（默认 7 天，N 为 ≥1 整数，等于 cutoff 也不算）、`contractId/invoiceId/employeeProfileId` 全空且非交付物。`uploadedById` 只是上传者，不被误当作绑定关系。输出 DTO 的 `createdAt` 为兼容报告契约，实际承载 `uploadedAt` 的 ISO 值。

引用保护覆盖所有 `Contract.attachments` / `Invoice.attachments` JSON（支持字符串和 `{id}` 项，**软删父记录也参与保护**）、`EmployeeProfile.avatarAttachmentId`、`EmployeeCertificate.attachmentId`、`ContractOcrResult.attachmentId` 与 `AiTask.attachmentId`。`--apply` 按 100 条分批事务，事务内复查头像/证书/OCR/AI 新引用，再用条件 `updateMany` 软删；每个实际删除行写 `ATTACHMENT_ORPHAN_CLEANUP` 审计，竞争后 count=0 不写审计。`candidateCount/candidates` 是初始预览集合，`deletedCount` 是实际软删数。

该 CLI 与正常附件软删一样**只软删 DB 行，不删除 MinIO 对象，也不删除 OCR 或父业务记录**；物理 `tmp/` 对象留给 MinIO 生命周期/GC。它不注册为定时任务。`--ids` 是非空 id 白名单，建议运维排障与测试优先使用。**执行 `--apply` 前必须按 §1 核实 `DATABASE_URL` 并做好备份；脚本本身没有生产库守卫。**

## 8. `scripts/release/` 发布自动化细节

### 8.1 `changelog-draft.ts`（`npm run changelog:draft`）

- 默认取“最新 `v*` tag → HEAD”（也可 `--from <ref>` 指定起点，空格分隔），按 `package.json` version 预推下一版本号（`--patch` 默认 / `--minor` / `--major`）。
- 用 `filterReleaseNoise` 过滤 `chore(release)` / `docs(release)` 等噪音，按 commit type 分节打印到 stdout，并检测区间内 `prisma/migrations` 和 `prisma/schema.prisma` 变更文件预填 DB schema 提示。**脚本不落盘**，人工润色后粘贴到 `CHANGELOG.md` 顶部。

### 8.2 `publish.ts`（`npm run release:publish`）

- 读取 `package.json` version 拼成 `vX.Y.Z`；若 DB 已存在同 `version` 且 `deletedAt` 为空的 `AppRelease`，直接 skip 退出（幂等保护已有记录）。
- 区间由 `planFromTag(tags, currentVersionTag)` 决定：当前版本 tag 已存在时取上一个 release tag 到 HEAD，不存在时取最新 release tag 到 HEAD；无 tag 首发布最多回看 30 个 commit，区间上限 200 条 commit。生成标题/概要/正文并以 `source='GIT_COMMITS'` 写入 `gitFrom/gitTo/gitCommitCount` 和 `audit`。
- 发布人取 `RELEASE_PUBLISHER_EMPLOYEE_NO`（默认 `"admin"`，查 ACTIVE 未删用户，找不到回落最早 ACTIVE ADMIN；没有 ACTIVE ADMIN 则失败 exit 1）。数据库连接读 `DATABASE_URL`（`dotenv` 也会读 `.env`）。
- 由 `deploy.sh` 调用失败只告警不阻断部署；手动在服务器补跑可先 `set -a && . /opt/qt/.env && set +a` 再执行。想重新生成某版本：先在 DB 把该版本旧 `AppRelease` 行软删（`deletedAt`），再重跑脚本（特意不覆盖未软删同版本行）。

## 9. CI 与脚本闭环

`.github/workflows/ci.yml` 在 push/PR 到 main 时跑两路：

1. `test`：Node 22 + pnpm 11.3.0、PG 16 service；建 `qt_app` 角色、`prisma generate`、`bash scripts/shared/migrate-deploy.sh`、`pnpm seed && pnpm seed:dev-users`，再跑 lint、typecheck、Vitest（CI 的 loopback service 库被 `test-db-guard` 明确放行）。
2. `build`：`SKIP_ENV_VALIDATION=1` 下 `next build` 冒烟。

CI 不代替本地闭环，也不会在 push 后自动部署生产。
