# 系统菜单重构设计方案（System Menu Redesign）

> **历史快照**：本文是撰写当时的设计稿/探索记录，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

- 日期：2026-12-29
- 状态：已确认（需求澄清 + 分节设计均经用户确认）
- 目标版本：`0.29.0 → 0.30.0`（`npm version minor`，随统一发布闭环上线）
- 交付节奏：`S1`（统一蓝图，单 spec 多批次实施，收束时一次发版部署）

---

## 1. 背景与现状诊断

当前侧栏【系统】菜单挂在 `/admin/dictionaries` 下，共 6 个子菜单：数据字典、操作日志、AI 用量、消息归档、回收站、更新日志。历史版本（v0.24～v0.25）做过几轮 UI 重做，但业务功能与后端闭环存在多处结构性短板。以下结论均来自源码逐行核实：

### 1.1 菜单与权限结构问题

- **更新日志混在管理员菜单里**：更新日志是全员只读页面（`APP_RELEASE.READ`），其余 5 项均为管理功能。普通员工展开【系统】只能看到"更新日志"一项。
- **权限判断存在硬编码与代理**：
  - 菜单层用 `ROLE.CREATE`、`DICTIONARY.CREATE`、`OPERATION_LOG.READ` 代理控制可见性（消息归档、回收站用 `ROLE.CREATE` 冒充"仅管理员"）。
  - service 层硬编码 `if (user.roleCode !== "ADMIN") throw FORBIDDEN`（如 `server/services/admin/trash.ts`、消息归档相关 service），导致即使管理员在【角色权限】页把权限授给其它角色（如 OPS、FINANCE），service 层依然 403。
  - `/admin` 默认 `redirect("/admin/users")`，跳到【员工管理】分组下的员工列表，归属混乱。
- **角色权限矩阵存在丢权限 bug**：
  - `app/(app)/admin/roles/_components/permission-matrix.tsx` 的 `RESOURCE_LIST` 是手写数组，遗漏了 `RESOURCE.RECONCILIATION`。
  - 组件序列化时仅遍历 `RESOURCE_LIST`，管理员每次在角色页保存权限，都会把不在列表中的 `RECONCILIATION` 权限静默丢弃。
- **权限缓存机制现状（本次复用）**：
  - `Role.permissions` 为 JSONB；`lib/validators/role.ts` 与 `server/services/ai/orchestrator.ts` 的资源白名单均已从 `Object.values(RESOURCE)` 派生。
  - NextAuth `session` callback 每次请求调用 `loadRolePermissions(roleCode)`（2s 内存缓存）→ `setRuntimePermissions(roleCode, perms)` 写入 `lib/shared/permissions.ts` 的 `runtimePermissions` Map；`requirePermission(roleCode, resource, action)` 优先读该 Map，未命中回退 `ROLE_PERMISSIONS` 静态矩阵。
  - `server/services/admin/role.ts#updateRole` 已有防锁死保护：`code='ADMIN'` 的角色必须保留 `RESOURCE.ROLE` 的 `READ` + `UPDATE`，且 `permissions` 非空。

### 1.2 各子菜单功能真相

1. **数据字典**（`lib/dictionary/domain.ts`、`server/services/admin/dictionary.ts`）：
   - 17 个条目里，真正被业务使用的可维护字典只有 **5 个**：
     - `CUSTOMER_INDUSTRY` → `Customer.industry`
     - `CUSTOMER_SOURCE` → `Customer.sourceChannel`
     - `SERVICE_TYPE` → `Contract.serviceType`
     - `EDUCATION_LEVEL` → `EmployeeProfile.education`
     - `CONTRACT_TYPE` → `EmployeeProfile.contractType`（员工劳动合同类型，易与业务合同混淆）
   - **2 个死类目**：`FOLLOW_METHOD`（跟进方式）、`FOLLOW_RESULT`（跟进结果）。跟进（FollowUp）功能在 2026-06 已整体下线（`app/api/customers/[id]/follow-ups/route.ts` 注释），但这两个字典仍标 `readonly: false` 可增改，改了无任何业务消费。
   - **9 个枚举/状态机只读类目 + 1 个 REGION 系统只读树**：`CUSTOMER_TYPE`、`CUSTOMER_SCALE`、`CONTRACT_PAYMENT_METHOD`、`INVOICE_TYPE`、`PAYMENT_RECEIVE_METHOD`、`REVIEW_ACTION`、`CONTRACT_STATUS`、`INVOICE_STATUS`、`PAYMENT_STATUS`（9 个）与 `REGION`。
   - **改名称不全局生效、停用后历史变英文 code**：
     - 合同详情页 `app/(app)/contracts/[id]/page.tsx` 用 `serviceTypeLabel(v)`（`lib/shared/enum-maps.ts` 中写死的 `SERVICE_TYPE_MAP[code] ?? code`），不查字典表。
     - 部分统计报表只查 `isActive: true` 的字典项构建 `dictMap`（`server/services/statistics/index.ts` 两处），一旦停用某服务类型，历史合同 label 回退成英文 code。
     - 合同保存时 `server/services/contract/crud.ts` 查 `SERVICE_TYPE` 字典校验（实施时核对是否要求 `isActive: true`：若编辑老合同时该字典项已被停用，未改服务类型也会保存失败——按"未改字段允许保留已停用原值，新选/改选必须是启用项"修正）。
   - **批量操作是前端循环单条请求**：`page.tsx` 的 `onBatchSetActive` 用 for 循环逐个 PATCH；左侧类目条数通过循环 17 次调用 `/api/dictionaries` 获取。
   - 不支持业务引用计数、导入导出。不开放自由新建自定义空类目（每个字典绑定固定业务字段，自由建空类目无表单消费），保持类目白名单注册制。

2. **操作日志**（`server/services/admin/operation-log.ts`、`server/auth/login-audit.ts`、`server/auth/login-rate-limit.ts`）：
   - 查询/排序/字段级 diff 抽屉（`OperationLogDrawer`）/服务端 Excel 导出已较完善，保留。
   - **登录失败被记为 SUCCESS**：`login-audit.ts` 无论成功失败都把 `status` 写死为 `"SUCCESS"`，按"失败"筛选查不到登录失败。
   - **账号被锁只能干等**：`User.lockedUntil` / `failedLoginCount` 支持锁 15/60 分钟，但无管理员手动解锁入口；IP 维度内存限速（5 分钟 20 次，`login-rate-limit.ts` 的 `clearIpFails(ip)`）也未在管理界面调用。
   - **清理脚本绕过审计直接删库**：服务器 crontab 每月 1 号执行 `scripts/prod/audit-cleanup.sh 5`，该脚本用 `docker exec ... psql -U qitai -d qt_biz` 直接 `DELETE FROM "OperationLog"`——不归档备份、不写清理记录，容器名默认 `qitai-postgres`、数据库用户写死 `qitai`（crontab 只传了 `DOCKER_PG=qt-postgres`）。

3. **AI 用量**（`server/services/ai/*`）：
   - 仅有汇总卡 + 调用明细，无趋势图、无按功能/人员/模型成本分摊。
   - **明细 180 天后被物理删除**：`server/jobs/ai-maintenance.ts` 执行 `aiUsageLog.deleteMany` 删除 180 天前记录，长期成本趋势无法追溯。
   - **单价与限额写死**：`pricing.ts` 的 `PEAK_PRICE_USD_PER_1M`、`OCR_USD_PER_PAGE` 为代码常量；`orchestrator.ts` 中 `PREFILL_HOURLY_LIMIT = 30`、`REVIEW_HOURLY_LIMIT = 20` 硬编码；开关依赖 `.env`（`DEEPSEEK_ENABLED` / `DEEPSEEK_PREFILL_ENABLED` / `DEEPSEEK_REVIEW_ENABLED`），改动需重启进程。
   - **异步任务队列不可见**：`AiTask` 模型与 `task-runner.ts` 具备完整租约（`leaseUntil` 5 分钟租期 + 45s 心跳）、退避重试（`attemptCount` / `maxAttempts` 默认 2 / `runAfter`）与终态 `dedupeKey` 置空机制，但管理员没有队列监控、手动重试或唤醒队列的界面。

4. **消息归档**：
   - 后端已具备成熟能力：`server/services/message/index.ts` 中 `listArchivedMessages`（支持 `mode=archive|recycle`、`receiverUserId`、月份、类型、关键词）、`restoreArchivedToInbox`、`adminRestoreRecycled`、`adminPurgeRecycled`、`listUsersForFilter`，以及 `/api/admin/messages-archive/batch` 批量接口和 `/users` 接收人筛选接口。
   - 痛点：入口独立且权限用 `ROLE.CREATE` / `roleCode==='ADMIN'` 硬编码；归档与清除规则虽有 env `MESSAGE_ARCHIVE_AFTER_DAYS` / `MESSAGE_RECYCLE_PURGE_DAYS`，但在模块加载时读成常量 `DEFAULT_AFTER_DAYS` 运行期不可调，且界面看不到"未来多少条即将被清除"。

5. **回收站**（`server/services/admin/trash.ts`、`server/services/soft-delete.ts`）：
   - **假入口**：回收站列出 `Invoice`、`Payment` 两类，但全系统发票/回款根本没有软删入口（发票走 `VOIDED` 作废 / 红冲状态机，无 `DELETE` 路由），这两类永远为空。真实有软删入口的核心业务单据只有 `Customer` 和 `Contract`。
   - **字段残缺且全量假分页**：只返回 `id / entityType / name / deletedAt`（每类硬拉 100 条再 JS 合并排序），无删除人、无原编号上下文、无删除原因、无关联提示；批量恢复由前端逐条循环调单条恢复。
   - **删除门槛反直觉**：`server/services/contract/crud.ts` 只要存在未删除的附件（哪怕 1 份）就拒绝删除合同，用户必须手动先去删附件。删除接口 `DELETE` 不接收 `reason`，审计日志也不记录删除原因。
   - **恢复逻辑粗糙**：直接 `deletedAt: null`，不预检唯一约束（`Contract.contractNo` 是部分唯一索引 `WHERE "deletedAt" IS NULL`，删掉后若别人用同合同号新建，恢复直接撞 P2002 返回笼统"编号已存在"）；父级（合同的所属客户）也在回收站时不提示；恢复后不重算合同进度与状态。
   - **信用代码永久占用**：`Customer.unifiedSocialCreditCode` 是全表 `@unique`（含软删行），客户删除后其信用代码仍被占用，重新录入同一客户直接撞 P2002。（`Customer.code` 由 `nextBusinessNo("CUSTOMER", ...)` 序列生成不会重用，无此问题。）

6. **定时任务与运行环境无界面**：
   - `server/jobs/runner.ts` 的 `runAllJobs` 跑 14 个 job（`Promise.allSettled`），部分包装代码把 `durationMs` 写死为 `0`，无运行记录落库，全靠服务器 `/var/log/qt-cron.log`。历史上发生过 cron 静默失败 9 个月无人察觉的事故。
   - 系统 crontab（`ops/qt-jobs.cron`）每小时整点调 `/api/jobs/run-all`（`Authorization: Bearer ${CRON_SECRET}`），每天 09:00 单独调 `/api/jobs/certificates/expire-check`（`x-cron-secret`）——而 `runAllJobs` 内已包含 `certificate-expiry-check`。
   - 鉴权割裂：`/api/jobs/run-all` 在生产环境只认 `Authorization: Bearer ${CRON_SECRET}`（登录的管理员 session 调也 401）；`/api/jobs/[job]` 只认 session 且 `jobEnum` 只支持 4 个任务。
   - 备份由每天 03:00 系统 cron 跑 `scripts/prod/backup.sh`（本地 `$BACKUP_DIR` + MinIO `qt-backups` 桶镜像），界面看不到最近备份是否成功。

---

## 2. 已确认决策汇总

| 编号 | 决策项 | 最终选定 |
| --- | --- | --- |
| D1 | 改造范围与菜单边界 | **B**：重组【系统】为 5 个功能模块并重做功能；更新日志移出【系统】 |
| D2 | 更新日志新入口 | **A**：放右上角头像下拉菜单，保留 `/releases` 页面地址并增强 |
| D3 | 回收站与删除/恢复规则 | **R1**：去掉假入口、放宽"附件阻碍删合同"、安全恢复闭环；核心单据绝不物理删除；附件在回收站提供恢复，不提供物理删除按钮（原件与 MinIO 对象保留） |
| D4 | 字典类目边界 | 不开放自由新建自定义空类目；收口为 Registry 注册表：5 个可维护、10 个系统内置只读、2 个历史归档只读 |
| D5 | 参数与 AI 策略开放度 | **P-A**：白名单参数入库 + 全部接入真实代码消费免重启；AI 超预算支持 `WARN`（仅告警）/ `BLOCK`（硬拦截）切换，**默认 `WARN`** |
| D6 | 权限模型 | **A1**：默认仅 ADMIN 可见可用，允许管理员在【角色权限】页授权给其它角色；统一标准 Resource 权限，去除 `roleCode==='ADMIN'` 硬编码 |
| D7 | 操作日志保留年限 | **B1**：默认 5 年，页面可调 **3～10 年**；清理一律**先归档上传 MinIO 再删库** |
| D8 | 交付节奏 | **S1**：统一 spec，分批次实施验证，收束时一次发 `v0.30.0` 并部署 |

---

## 3. 总体架构与代码分层

遵循仓库既有分层、命名与组件规范，不引入新框架或大型依赖（图表复用已有 `@ant-design/charts` 2.6.7，Excel 复用 `exceljs` 4.4.0，gzip 压缩复用 Node 内置 `node:zlib`）。

- **前端页面**：`app/(app)/.../page.tsx`（容器 + Tabs，读取 `searchParams` 同步 `?tab=` 深链；`useSearchParams` 需包在 `<Suspense>` 中以满足 Next.js 16 静态检查）+ 同目录 `_components/`（各 Tab 面板与弹窗组件）。
  - 列表请求优先用 `lib/client/use-list-request.ts`（`useListRequest` / `makeListRequest`），写操作用 `lib/client/use-action-call.ts`；跨组件共享状态（字典 labelMap、更新日志未读数）用 SWR key + `mutate`。
  - 表格用 `ProTable`，UI 组件用 antd 6，遵循项目 `Page`、`PageHeader`、`StatusTag`、`DateTimeCell` 规范；不使用卡片嵌套卡片；按钮图标用现有 `@ant-design/icons`（与现有页面一致）。
  - 响应式：`useResponsive()`（`lib/client/use-breakpoint`）适配 `chromium`、`ipad-portrait`、`iphone-13`；小屏表格横向滚动、操作列合理收纳、抽屉宽度 `min(92vw, 720px)`、按钮文字不溢出。
- **API 层**：`app/api/.../route.ts` 保持薄壳——`runWithRequestContext`（需要请求上下文时）→ `requireSession` → Zod 解析 query/body → 调 service → `ok(data)` / `err(e)`（文件下载流接口直接返回 `Response`，出错时 catch 返回 `err(e)`）。
- **Service / 领域层归属**：
  - `lib/shared/permissions.ts`：新增 4 个 `RESOURCE`。
  - `lib/dictionary/registry.ts`（新建）：类目注册表（分组、可编辑性、绑定业务字段）；`lib/dictionary/domain.ts` 与 `categories.ts` 保留原有导出兼容，由 registry 派生或保持一致。
  - `server/services/admin/dictionary.ts`、`server/services/admin/trash.ts`、`server/services/admin/operation-log.ts`：在原有文件上原地扩展（不搬家）。
  - `server/services/soft-delete.ts`、`server/services/customer/crud.ts`、`server/services/contract/crud.ts`：扩展删除预检、软删原因、可选级联软删、恢复后合同重算复用。
  - `lib/shared/system-config-schema.ts`（新建）：`CONFIG_SPECS` 白名单参数元数据与 Zod schema（纯定义，可安全用于前端展示元数据）。
  - `server/services/system/config.ts`（新建）：参数读取、缓存、权限校验、写入/重置与审计。
  - `server/jobs/registry.ts`（新建）：`JOB_REGISTRY` 任务注册表；`server/jobs/runner.ts` 消费注册表并保留兼容导出。
  - `server/services/system/jobs.ts`（新建）：`JobRun` 执行包装、防重入、手动触发、查询。
  - `server/services/system/health.ts`（新建）：健康与备份探针。
  - `server/services/system/archive.ts`（新建）：审计日志归档清理与下载。
  - `server/services/ai/usage.ts`、`pricing.ts`、`orchestrator.ts`、`client.ts`、`task-runner.ts`：扩展日聚合、趋势分摊、配置化开关/限额/单价、预算检查。
  - `server/services/ai/budget.ts`（新建）：预算计算、硬拦截守卫与 WARN 告警记录。
  - `server/services/ai/admin-tasks.ts`（新建）：`AiTask` 队列监控、重试、唤醒。
  - `server/services/app-release/index.ts`：新增全部已读、只读阅读统计（不恢复手工发布/编辑）。
  - `server/auth/job-auth.ts`（新建）：cron secret 与 session 权限双通道鉴权助手。

---

## 4. 数据模型与数据库迁移

### 4.1 迁移组织规范

- 新增**一个**迁移目录（沿用仓库 12 位数字前缀规范确保排序最后，如 `prisma/migrations/202612290001_system_menu_redesign/migration.sql`，实施时若已有更新目录则顺延序号）。
- 手写 SQL 包在 `BEGIN; ... COMMIT;` 中（与 `20260904_message_recycle` 一致），可用 `prisma migrate diff` 辅助核对 DDL；**不使用 `prisma migrate dev`**，应用迁移统一走 `bash scripts/shared/migrate-deploy.sh`（内部 `prisma migrate deploy`）。
- 每张新建表 SQL 末尾显式追加 `GRANT ALL ON TABLE "<TableName>" TO qt_app;`。主键一律 `String @id @default(cuid())`（应用层需要显式生成 ID 时用 `crypto.randomUUID()` 或 `@paralleldrive/cuid2`/项目已有 cuid 工具——实施时查看项目生成 id 惯例，无额外依赖优先 `crypto.randomUUID()`；PG 无 sequence，无需 `GRANT SEQUENCE`）。
- 迁移 SQL 用事务包裹，全部 DDL 和数据订正 SQL 幂等（`IF NOT EXISTS` / `IF EXISTS` / `NOT EXISTS` 防重复）。执行 `npm run prisma:generate` 与 `npm run typecheck` 验证 schema 一致。

### 4.2 新增 4 张表

1. **`SystemConfig`（参数覆盖值，仅存非默认覆盖）**
   - `key String @id @db.VarChar(120)`
   - `value Json`
   - `updatedById String?`（不建 FK，避免账号删除受阻）
   - `createdAt DateTime @default(now()) @db.Timestamptz(6)`
   - `updatedAt DateTime @updatedAt @db.Timestamptz(6)`
   - 无额外索引（行数 < 100，全表读入缓存）。

2. **`JobRun`（任务执行记录）**
   - `id String @id @default(cuid())`
   - `jobName String @db.VarChar(64)`（注册表 code；不为 run-all 另写重复聚合行，各子任务用 `batchId` 关联）
   - `batchId String? @db.VarChar(64)`
   - `triggerType String @db.VarChar(16)`（`CRON` / `MANUAL`）
   - `triggeredById String?`
   - `status String @db.VarChar(16)`（`RUNNING` / `SUCCESS` / `PARTIAL` / `FAILED` / `TIMEOUT`）
   - `startedAt DateTime @db.Timestamptz(6)`
   - `finishedAt DateTime? @db.Timestamptz(6)`
   - `durationMs Int?`
   - `scanned Int @default(0)`、`created Int @default(0)`、`updated Int @default(0)`
   - `summary Json?`
   - `errorMessage String? @db.VarChar(2000)`
   - 普通索引：`@@index([jobName, startedAt])`、`@@index([status, startedAt])`、`@@index([batchId])`
   - **部分唯一索引（SQL 手写，schema 注释说明）**：
     `CREATE UNIQUE INDEX IF NOT EXISTS "JobRun_one_running_per_job" ON "JobRun" ("jobName") WHERE "status" = 'RUNNING';`

3. **`AiUsageDailyStat`（AI 用量日聚合，长期保留 5 年）**
   - `id String @id @default(cuid())`
   - `date String @db.VarChar(10)`（东八区业务日 `YYYY-MM-DD`，用 `lib/shared/business-date.ts` 的 `businessIsoDate` / `businessDayStart`）
   - `feature String @db.VarChar(64)`、`model String @db.VarChar(64)`、`userId String`
   - `callCount Int @default(0)`、`successCount Int @default(0)`、`cacheHitCount Int @default(0)`
   - `promptTokens Int @default(0)`、`completionTokens Int @default(0)`、`reasoningTokens Int @default(0)`、`promptCacheHitTokens Int @default(0)`、`billedPages Int @default(0)`
   - `nonCacheCount Int @default(0)`、`nonCacheSuccessCount Int @default(0)`（用于精确还原现有 `AiUsageSummary` 的 `nonCacheSuccessRate` 等全部 13 项指标，与实时明细口径零偏差）
   - `costEstimate Decimal @default(0) @db.Decimal(14, 6)`
   - `latencySumMs Int @default(0)`（平均耗时口径固定为 `latencySumMs / callCount`）
   - `helpfulCount Int @default(0)`、`inaccurateCount Int @default(0)`
   - `createdAt DateTime @default(now()) @db.Timestamptz(6)`、`updatedAt DateTime @updatedAt @db.Timestamptz(6)`
   - 唯一约束：`@@unique([date, feature, model, userId])`
   - 普通索引：`@@index([userId, date])`（`date` 已被复合唯一索引前缀覆盖，不单建 `@@index([date])` 冗余索引）
   - **不变量**：`AiUsageDailyStat` **只存 `date < 今日（东八区）` 的已结束整日聚合**。当天数据永远从 `AiUsageLog` 实时聚合。

4. **`ArchiveBatch`（审计日志归档批次）**
   - `id String @id @default(cuid())`
   - `fromAt DateTime @db.Timestamptz(6)`、`toAt DateTime @db.Timestamptz(6)`（实际归档数据最小 `at` 与选取时间范围上界）
   - `recordCount Int`、`fileSize Int`（gzip 后字节数）
   - `bucket String @db.VarChar(128)`、`objectKey String @db.VarChar(500)`
   - `sha256 String? @db.VarChar(64)`
   - `triggeredById String?`、`jobRunId String?`
   - `createdAt DateTime @default(now()) @db.Timestamptz(6)`
   - 索引：`@@index([createdAt])`

### 4.3 既有表索引与唯一约束调整

1. **`OperationLog` 新增复合索引**：
   - schema 增加 `@@index([entity, action, at])`
   - SQL：`CREATE INDEX IF NOT EXISTS "OperationLog_entity_action_at_idx" ON "OperationLog" ("entity", "action", "at");`

2. **`Customer.unifiedSocialCreditCode` 改为部分唯一索引**（参照 `Contract.contractNo` 既有模式）：
   - schema 中 `unifiedSocialCreditCode String? @unique` 去掉 `@unique`，加注释指向 migration SQL（仅约束未软删行）。
   - SQL：实施前先查询 `pg_constraint` / `pg_indexes` 核实原唯一约束名（Prisma `@unique` 默认约束名为 `Customer_unifiedSocialCreditCode_key`），若是约束则用 `ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_unifiedSocialCreditCode_key";`（若不存在再走 `DROP INDEX IF EXISTS ...` 兜底），随后：
     ```sql
     CREATE UNIQUE INDEX "Customer_unifiedSocialCreditCode_key"
       ON "Customer" ("unifiedSocialCreditCode")
       WHERE "unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL;
     ```
     （由于原全表唯一约束存在，未删行之间不可能重复，新建部分唯一索引必然成功；注意不要用 `IF NOT EXISTS` 掩盖同名旧索引未删干净的情况——先 DROP 再 CREATE，且 CREATE 幂等保护放在 `DROP` 之后执行。）
   - `server/services/customer/crud.ts` 新建与更新客户时，在写入前显式查重未删除记录中的同 `unifiedSocialCreditCode`（非空时）：命中抛 `ApiError(ERROR_CODES.VALIDATION_FAILED, "统一社会信用代码已被客户「XX」使用", 422)`；更新排除自身 `id`。捕获 P2002 时同样友好提示信用代码冲突。

3. **`Role.permissions` JSONB 权限补齐迁移 SQL（幂等）**：
   - 权限清单：
     - `SYSTEM_OPS`：`["READ","CREATE","UPDATE","DELETE"]`
     - `SYSTEM_CONFIG`：`["READ","CREATE","UPDATE","DELETE","EXPORT"]`
     - `SYSTEM_DATA`：`["READ","CREATE","UPDATE","DELETE"]`
     - `AI_USAGE`：`["READ","CREATE","UPDATE","DELETE","EXPORT"]`
   - 规则：
     - 对 `code = 'ADMIN'` 的角色：把上述 4 项 `{resource, actions}` 幂等并入 `permissions`（已存在该 resource 则合并 actions 去重）。
     - 对 `code <> 'ADMIN'` 的角色：
       - 原 `permissions` 含 `DICTIONARY` 且 actions 含 `"CREATE"` 或 `"UPDATE"` → 补 `SYSTEM_CONFIG` 的 `["READ","CREATE","UPDATE","DELETE"]`。
       - 原 `permissions` 含 `OPERATION_LOG` 且 actions 含 `"READ"` → 补 `AI_USAGE` 的 `["READ"]`。
   - 用 PL/pgSQL `DO $$ ... $$` 块实现（遍历 `Role` 行构造新 JSONB 数组后 UPDATE），确保重复执行两次结果完全一致。

4. **`OperationLog` 历史登录失败状态订正（幂等）**：
   - `UPDATE "OperationLog" SET "status" = 'FAILURE' WHERE "entity" = 'Auth' AND "action" IN ('LOGIN_FAIL','LOGIN_LOCKED','LOGIN_RATE_LIMITED','PASSWORD_RESET_INVALID') AND "status" = 'SUCCESS';`

---

## 5. 权限模型与角色安全

### 5.1 新增 Resource 与静态矩阵

在 `lib/shared/permissions.ts` 的 `RESOURCE` 中新增：

- `SYSTEM_OPS: "SYSTEM_OPS"`（系统概览）
- `SYSTEM_CONFIG: "SYSTEM_CONFIG"`（字典与参数）
- `SYSTEM_DATA: "SYSTEM_DATA"`（回收与归档）
- `AI_USAGE: "AI_USAGE"`（AI 管理）

静态兜底矩阵 `ROLE_PERMISSIONS`：
- `ADMIN` 由 `Object.values(RESOURCE).map(...)` 生成：把 `SYSTEM_CONFIG`、`AI_USAGE` 加入含 `EXPORT` 的分支（与 `OPERATION_LOG` 现状一致），使二者默认拥有 `CRUD + EXPORT`；`SYSTEM_OPS`、`SYSTEM_DATA` 默认 `CRUD`——与 4.3 的 DB 迁移结果严格一致。
- 其它内置角色（SALES / FINANCE / OPS / EXPERT）**不新增**这 4 个 Resource 的权限（保持默认仅 ADMIN）。
- `DICTIONARY` 原有权限不变（所有内置角色仍有 `DICTIONARY.READ` 用于业务表单下拉）。

### 5.2 角色权限矩阵修复

修改 `app/(app)/admin/roles/_components/permission-matrix.tsx`：

1. `RESOURCE_LIST` 补全缺失项：
   - 系统组新增：`SYSTEM_OPS`（系统概览）、`SYSTEM_CONFIG`（字典与参数）、`SYSTEM_DATA`（回收与归档）、`AI_USAGE`（AI 管理）。
   - 财务组补充遗漏项：`RECONCILIATION`（对账中心）。
2. **序列化根治**：`toggle` 与 `selectAllForResource` 构造 `next` 时遍历 `byRes`（内部 Map）的**全部 key**，不再只遍历 `RESOURCE_LIST`；`actions` 为空的项不写入。这样即使未来新增 Resource 忘了加进 UI 列表，保存角色时该权限也会原样保留不丢失。
3. 把序列化抽成可单测的纯函数（如 `serializePermissions(byRes)`）放在组件同文件导出或独立纯函数文件，供单元测试直接验证。

### 5.3 防锁死规则与缓存同步

- 沿用 `server/services/admin/role.ts#updateRole` 现有规则：`code='ADMIN'` 必须保留 `ROLE` 的 `READ` + `UPDATE`，且 `permissions` 非空（拥有 `ROLE.UPDATE` 即可随时自助恢复其它权限，不额外叠加复杂限制）。
- 检查 `role.ts#updateRole` 是否调用了 `server/auth/index.ts` 的 `invalidateRolePermCache(roleCode)`（清空 `loadRolePermissions` 的 2s 缓存）：若未调用则补上（与 `setRuntimePermissions` 一起调用），保证权限修改后下一请求立即生效。

### 5.4 菜单 / Tab / 按钮权限总表

| 菜单 | 路由 | 菜单可见（READ）权限 | Tab（URL `?tab=`） | 写操作权限 |
| --- | --- | --- | --- | --- |
| 系统概览 | `/admin/system` | `SYSTEM_OPS.READ` | `jobs`（默认）、`runs` | 手动执行任务：`SYSTEM_OPS.UPDATE` |
| 字典与参数 | `/admin/dictionaries` | `SYSTEM_CONFIG.READ` | `dict`（默认）、`params` | 字典写：`requireDictManage`（`SYSTEM_CONFIG` 对应动作 OR 旧 `DICTIONARY` 对应动作）；字典导出：`SYSTEM_CONFIG.EXPORT`；业务参数写：`SYSTEM_CONFIG.UPDATE` |
| 审计日志 | `/admin/operation-logs` | `OPERATION_LOG.READ` | `logs`（默认）、`security`、`retention` | 解锁账号 / 改保留年限 / 立即归档清理：`OPERATION_LOG.UPDATE`；导出 Excel 与下载归档包：`OPERATION_LOG.EXPORT` |
| 回收与归档 | `/admin/trash` | `SYSTEM_DATA.READ` | `business`（默认）、`archive`、`msg-recycle` | 恢复 / 立即消息维护：`SYSTEM_DATA.UPDATE`；消息彻底删除：`SYSTEM_DATA.DELETE` |
| AI 用量与任务 | `/admin/ai-usage` | `AI_USAGE.READ` | `overview`（默认）、`tasks`、`policy` | 重试任务 / 唤醒队列 / 修改 AI 策略：`AI_USAGE.UPDATE`；导出用量明细：`AI_USAGE.EXPORT` |
| 更新日志（头像下拉） | `/releases` | `APP_RELEASE.READ` | 无 Tab（支持 `?important=1`） | 标记已读：`APP_RELEASE.READ`；阅读统计查看：`APP_RELEASE.UPDATE` |

说明：
- 页面无菜单 READ 权限直接访问 URL 时展示统一 `ErrorBox`（"无权限访问该模块"）或跳转 `/dashboard`；数据安全完全由 API + service 层 `requirePermission` 保证。
- 业务下拉仍走 `/api/dictionaries?category=X`（`DICTIONARY.READ`），不受 `SYSTEM_CONFIG` 影响。
- `requireDictManage(actor, action)` 助手实现（放在 `server/services/admin/dictionary.ts` 内）：检查 `hasPermission(actor.roleCode, RESOURCE.SYSTEM_CONFIG, action)`；对 `CREATE` / `UPDATE` / `READ` 再兜底检查 `hasPermission(actor.roleCode, RESOURCE.DICTIONARY, action)`；`EXPORT` 只认 `SYSTEM_CONFIG.EXPORT`（避免给普通角色自动放开导出）。不满足抛 `ApiError(ERROR_CODES.FORBIDDEN, ..., 403)`。

---

## 6. 导航、菜单与路由兼容设计

1. **侧栏 `components/layout/dashboard-shell.tsx`**：
   - 【系统】父分组：`path: "/admin"`，`name: "系统"`，`icon: <SettingOutlined />`，无 `permission`（依赖 `filterMenu` 现有逻辑：children 全被过滤掉时自动隐藏父组——已核实 `filterMenu` 实现了此逻辑）。
   - `children` 顺序与权限：
     1. `{ path: "/admin/system", name: "系统概览", permission: { resource: RESOURCE.SYSTEM_OPS, action: ACTION.READ } }`
     2. `{ path: "/admin/dictionaries", name: "字典与参数", permission: { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.READ } }`
     3. `{ path: "/admin/operation-logs", name: "审计日志", permission: { resource: RESOURCE.OPERATION_LOG, action: ACTION.READ } }`
     4. `{ path: "/admin/trash", name: "回收与归档", permission: { resource: RESOURCE.SYSTEM_DATA, action: ACTION.READ } }`
     5. `{ path: "/admin/ai-usage", name: "AI 用量与任务", permission: { resource: RESOURCE.AI_USAGE, action: ACTION.READ } }`
   - 移除原 `更新日志` 子项及 `消息归档`（`/admin/messages`）子项。
   - 面包屑映射（`dashboard-shell.tsx` 中约 860-900 行附近）同步更新：新 5 个子路径分别映射为 `系统 / 系统概览`、`系统 / 字典与参数`、`系统 / 审计日志`、`系统 / 回收与归档`、`系统 / AI 用量与任务`；`/admin/messages` 映射到 `系统 / 回收与归档`；`/releases` 面包屑改为 `首页 / 更新日志`（不再挂在"系统管理"下）。确认 `findSelectedKey` 对这 5 个前缀互不冲突（当前 5 个前缀互不包含，安全）。

2. **头像下拉更新日志入口**：
   - 在 `dashboard-shell.tsx` 用户头像 `Dropdown` 菜单中加入"更新日志"项（icon `FileTextOutlined`），label 带 SWR 未读角标：
     - 用 `useSWR("/api/app-releases/latest", fetcher)` 获取未读数（计算 `Math.max(0, totalPublished - totalRead)`），未读数 > 0 时在文字右侧显示 antd `Badge`（小号 count）；`Dropdown` 触发打开时 `mutate` 重新校验一次。
   - `/releases` 页面与头像下拉共用 `"/api/app-releases/latest"` 这个 SWR key：标记已读或全部已读后调用 `mutate("/api/app-releases/latest")`，头像角标与页面顶部未读提示同步刷新。

3. **路由重定向**：
   - `app/(app)/admin/page.tsx`：改为 Server Component，通过 `getSessionUser()` 获取 `user.permissions`（用 `user.permissions.some(...)` 判断），按 `["/admin/system", "/admin/dictionaries", "/admin/operation-logs", "/admin/trash", "/admin/ai-usage"]` 顺序检查对应 READ 权限，重定向到第一个有权限的地址；均无权限则重定向 `/dashboard`。
   - `app/(app)/admin/messages/page.tsx` 改为重定向页：`redirect("/admin/trash?tab=archive")`（保持书签/外链可用）。

4. **旧 API 兼容**：
   - `/api/dictionaries` GET：保留原有 `?category=X`（仅 category 简单参数时）返回数组（供现有 `useDict`）和带 `pageSize/includeInactive` 返回 `{ list, total, page, pageSize }` 的分页格式不变；新增 `view=summary` 与 `view=labelMap` 分支。
   - `/api/dictionaries/[id]` PATCH、`/api/dictionaries/reorder` POST：保留路由与请求结构。
   - `POST /api/admin/trash`：保留原"单条恢复"路径（入参 `{ entityType, id }`），内部转调新的单条恢复事务函数（返回保持 `{ restored: true, name }` 兼容旧测试），新页面批量/预检走新接口。
   - `/api/admin/messages-archive` 及 `/users`、`/batch`、`/[id]/restore`：路径和返回结构保持不变，只把内部权限守卫从硬编码 `roleCode === "ADMIN"` 改为 `SYSTEM_DATA` 权限检查（见 8.4）。
   - `server/jobs/runner.ts` 保留导出 `runAllJobs(now?)`、`contractExpiringJob(now, admins?)`、`invoiceOverdueJob(now, admins?)` 及返回结构（`JobResult` 字段保留）。业务 job 函数本体保持纯业务不依赖 `JobRun` mock，落库由包装层负责（见 7.2），旧单测平稳过渡。

---

## 7. 共享底座详细设计

### 7.1 参数引擎

**核心原则**：DB `SystemConfig` 只存覆盖值；默认值、env 键名、Zod 校验、写权限全在 `lib/shared/system-config-schema.ts` 的 `CONFIG_SPECS` 中声明。

**数据结构 `ConfigSpec`**：

```ts
export type ConfigScope = "system" | "ai" | "operationLog";

export type ConfigSpec = {
  key: string;                     // 点分命名，如 "contract.expireRemindDays"
  scope: ConfigScope;              // 决定默认分组与查询 scope
  group: string;                   // 前端分组标题，如 "业务提醒"
  label: string;                   // 中文名
  description: string;             // 用途与影响说明
  valueType: "number" | "daysList" | "boolean" | "budgetMode" | "modelPrices" | "decimal" | "nullableDecimal";
  defaultValue: unknown;           // 代码默认值（与当前线上行为一致）
  envKey?: string;                 // 可回退的环境变量名（读取时用最新 process.env，避免模块加载冻结）
  schema: z.ZodTypeAny;            // 值校验 schema
  writePermission: { resource: Resource; action: Action };
  unit?: string;                   // "天"、"分钟"、"年"、"次/小时"、"USD"
  placeholder?: string;
};
```

**读取 API（`server/services/system/config.ts`）**：

- 进程内缓存：`{ loadedAt: number; overrides: Map<string, unknown> }`，TTL **15 秒**（存 DB 覆盖值原始值，env 与默认值在读取时合并）。
- `await ensureConfigFresh(): Promise<void>`：缓存为空或超过 15s 时查 `prisma.systemConfig.findMany()` 一次性替换缓存 Map；并发调用共享同一个 in-flight Promise 防击穿。提供 `_resetConfigCacheForTests()` 供单测隔离。
- `getConfig<T>(key: string): T`（**同步**读内存缓存；未加载时先用 env/默认返回并触发后台加载——所有服务端调用点在入口均已 `await ensureConfigFresh()`）：
  1. `cache.overrides` 中存在该 key → 用它（先过 `spec.schema.safeParse`，非法则回退下一级并 `console.warn`）。
  2. `spec.envKey` 存在且 `process.env[spec.envKey]` 非空 → 按 `valueType` 转换后 `schema.safeParse` 通过则用它（boolean 型 env 沿用现有 `raw !== "false"` 语义；daysList 型 env 用逗号分隔解析整数）。
  3. 回退 `spec.defaultValue`。
- 这样 `orchestrator.ts` 的 `buildCapabilities()`、`pricing.ts` 的 `estimateTokenCostUsd()` 等**同步函数保持同步签名不变**；只需在调用它们的 API route / job / AI worker 入口先 `await ensureConfigFresh()`。

**写入 API（`writeConfigOverrides(actor, values)` / `resetConfigOverrides(actor, keys)`）**：

- 权限：每个 key 检查 `hasPermission(actor.roleCode, spec.writePermission.resource, spec.writePermission.action)`；任一失败抛 403 `FORBIDDEN` 并指明无权限的参数中文名，**整个请求一个都不写**。
- 跨字段约束校验（在合并"当前其它已生效配置 + 本次 patch"后校验）：
  - `ai.budgetMode === "BLOCK"` 时，`ai.monthlyBudgetUsd` 必须是有效十进制且 `> 0`（否则 400 `VALIDATION_FAILED`："开启预算硬拦截前必须设置大于 0 的月度预算金额"）。
  - 数值范围、数组格式由各 `spec.schema` 校验。
- 事务写入：
  - 在 `prisma.$transaction` 内对每个变更 key `upsert` `SystemConfig`（`updatedById: actor.id`），同时写 `OperationLog` 审计（`entity = "SystemConfig"`、`entityId = key`、`action = "SYSTEM_CONFIG_UPDATE"`、`diff = { category: spec.scope, label: spec.label, before: 旧生效值, after: 新生效值 }`）。
  - 重置：`deleteMany({ where: { key: { in: keys } } })`，审计 `action = "SYSTEM_CONFIG_RESET"`，`diff = { category: spec.scope, label: spec.label, before: 旧生效值, after: 重置后生效值 }`。
  - 事务提交后立即同步刷新本进程缓存 Map（重新 `findMany`），紧接着的读取立即生效（生产单实例 systemd `next start`，单进程内即时生效；多实例开发环境下其它进程最迟 15s TTL 到期后生效）。

**白名单参数完整清单（全部替换真实代码消费点）**：

| key | scope / 分组 | 中文名 | 默认 / env 回退 | 校验约束与写权限 | 代码消费点（改造目标） |
| --- | --- | --- | --- | --- | --- |
| `contract.expireRemindDays` | `system` / 业务提醒 | 合同到期提醒档位 | `[30, 7, 1]` / 无 | `daysList`：1～5 个整数，每个 1～365，去重降序；`SYSTEM_CONFIG.UPDATE` | `server/jobs/runner.ts` `contractExpiringJob` 的 `const targets = [30, 7, 1]` |
| `invoice.overdueRemindDays` | `system` / 业务提醒 | 发票逾期提醒天数 | `30` / 无 | 整数 1～365；`SYSTEM_CONFIG.UPDATE` | `server/jobs/runner.ts` `invoiceOverdueJob` 的 `cutoff`（`now - N 天`） |
| `certificate.expireRemindDays` | `system` / 业务提醒 | 证书临期提醒档位 | `[30, 15, 7]` / 无 | `daysList`：1～5 个整数，每个 1～365；`SYSTEM_CONFIG.UPDATE` | `server/jobs/certificate-expiry-check.ts` 的 `THRESHOLDS` 与查询窗口 `horizon`（`horizon` 改为 `now + max(...thresholds) 天`，循环 `thresholds.filter(t => daysLeft <= t)` 逻辑不变，`CertificateExpiryNotice` 去重表不变） |
| `linkage.noInvoiceDays` | `system` / 业务提醒 | 生效后未开票提醒天数 | `30` / 无 | 整数 1～365；`SYSTEM_CONFIG.UPDATE` | `server/services/contract/linkage-checks.ts` 的 `isNoInvoiceOverdue`（增加可选 `daysOverride` 参数默认用原常量 30 保持纯函数；服务端调用方 `daily-linkage-check.ts` 与 `contract/overview.ts` 先 `ensureConfigFresh` 后传配置值） |
| `linkage.invoicePaymentGapDays` | `system` / 业务提醒 | 开票后回款缺口提醒天数 | `30` / 无 | 整数 1～365；`SYSTEM_CONFIG.UPDATE` | `server/services/contract/linkage-checks.ts` 的 `isInvoicePaymentGap`（增加可选 `daysOverride` 参数默认用 `GAP_MIN_INVOICE_AGE_DAYS` 30，服务端调用方传配置值） |
| `reminder.cooldownDays` | `system` / 业务提醒 | 提醒冷却天数 | `14` / 无 | 整数 1～90；`SYSTEM_CONFIG.UPDATE` | `server/jobs/notification-cooldown.ts` 的 `shouldSendWithCooldown`（增加可选第 4 参 `cooldownMs`，未传时读 `getConfig("reminder.cooldownDays")` 默认 14 天；续签提醒与联动补盲共用此冷却函数同步生效） |
| `message.archiveAfterReadDays` | `system` / 消息留存 | 已读自动归档天数 | `90` / `MESSAGE_ARCHIVE_AFTER_DAYS` | 整数 7～3650；`SYSTEM_CONFIG.UPDATE` | `server/jobs/message-archive.ts`（去掉模块级冻结常量，改为每次执行 `getConfig`） |
| `message.purgeDeletedAfterDays` | `system` / 消息留存 | 软删消息自动清除天数 | `30` / `MESSAGE_RECYCLE_PURGE_DAYS` | 整数 1～3650；`SYSTEM_CONFIG.UPDATE` | `server/jobs/message-recycle-purge.ts`（同上） |
| `security.userLockMinutes` | `system` / 安全策略 | 账号锁定时长 | `15` / 无 | 整数 5～1440（分钟）；`SYSTEM_CONFIG.UPDATE` | `server/auth/login-rate-limit.ts` `recordUserFail` 中 `USER_LOCK_MS`（首次锁定时长；重锁加重规则保持 `Math.max(60, minutes * 4)` 分钟语义并同步注释与测试） |
| `security.userMaxFails` | `system` / 安全策略 | 连续失败锁定阈值 | `5` / 无 | 整数 3～20（次）；`SYSTEM_CONFIG.UPDATE` | `server/auth/login-rate-limit.ts` 的 `USER_FAILS_BEFORE_LOCK`（保留 `LOGIN_POLICY` 导出供引用兼容，判定逻辑用 `getConfig`，同步更新引用测试） |
| `operationLog.retentionYears` | `operationLog` / 数据留存 | 操作日志保留年限 | `5` / 无 | 整数 **3～10**；写权限 `OPERATION_LOG.UPDATE` | `server/services/system/archive.ts` 归档清理 cutoff；`audit-cleanup.sh` 改调应用接口后也走此配置 |
| `ai.enabled` | `ai` / AI 功能开关 | 启用 AI 全局功能 | `true` / `DEEPSEEK_ENABLED` | boolean；`AI_USAGE.UPDATE` | `orchestrator.ts` `buildCapabilities()` 的 `globalOn`（入口先 `ensureConfigFresh`） |
| `ai.prefillEnabled` | `ai` / AI 功能开关 | 启用合同表单预填 | `true` / `DEEPSEEK_PREFILL_ENABLED` | boolean；`AI_USAGE.UPDATE` | `orchestrator.ts` `buildCapabilities().enabled.prefill` |
| `ai.reviewEnabled` | `ai` / AI 功能开关 | 启用合同正文研判 | `true` / `DEEPSEEK_REVIEW_ENABLED` | boolean；`AI_USAGE.UPDATE` | `orchestrator.ts` `buildCapabilities().enabled.review` |
| `ai.prefillHourlyLimit` | `ai` / AI 调用限额 | 预填每小时限额 | `30` / 无 | 整数 1～1000；`AI_USAGE.UPDATE` | `orchestrator.ts` `PREFILL_HOURLY_LIMIT`（`buildCapabilities().limits` 与实际限额拦截处同步替换） |
| `ai.reviewHourlyLimit` | `ai` / AI 调用限额 | 研判每小时限额 | `20` / 无 | 整数 1～1000；`AI_USAGE.UPDATE` | `orchestrator.ts` `REVIEW_HOURLY_LIMIT`（同上） |
| `ai.modelPricesUsdPer1M` | `ai` / 模型单价 | 模型 Token 单价表 | 当前 `PEAK_PRICE_USD_PER_1M` 全部值 | JSON map：key 为模型名，value `{ cacheHit: string, cacheMiss: string, completion: string }`，数值字符串 ≥0 且 ≤1000；`AI_USAGE.UPDATE` | `pricing.ts` `estimateTokenCostUsd`：将配置 map 覆盖合并到内置 map 上查找（只改某一档不丢其它模型），再回退默认模型价 |
| `ai.ocrPriceUsdPerPage` | `ai` / 模型单价 | OCR 每页单价 (USD) | `"0.000225"` / 无 | 十进制字符串 ≥0 且 ≤10；`AI_USAGE.UPDATE` | `pricing.ts` `estimateOcrCostUsd`（`OCR_USD_PER_PAGE` 常量保留导出供测试兼容，计算函数改读配置） |
| `ai.dailyCostLimitUsd` | `ai` / 月度预算 | 每日成本上限护栏 (USD) | `"5"` / `AI_DAILY_COST_LIMIT_USD` | `decimal`：>0 且 ≤100,000 十进制字符串；`AI_USAGE.UPDATE` | `client.ts` `dailyLimitUsd()` / `assertAiReady` 现有每日护栏改读配置（展示在 AI 策略"预算控制"小节，让现有每日 $5 护栏对管理员可见可调） |
| `ai.monthlyBudgetUsd` | `ai` / 月度预算 | 月度预算上限 (USD) | `null`（不限） / 无 | `nullableDecimal`：`null` 或十进制字符串 >0 且 ≤1,000,000；`AI_USAGE.UPDATE` | `client.ts` `assertAiReady` 月度硬拦截与 `budget.ts` 告警状态 |
| `ai.budgetMode` | `ai` / 月度预算 | 超预算处理模式 | `"WARN"` / 无 | `"WARN"` 或 `"BLOCK"`；`AI_USAGE.UPDATE` | `budget.ts` |
| `ai.budgetWarnPercent` | `ai` / 月度预算 | 预算预警比例 | `80` / 无 | 整数 50～100（%）；`AI_USAGE.UPDATE` | `budget.ts` 与看板进度条变色 |
| `ai.usageDetailRetentionDays` | `ai` / 明细留存 | AI 用量明细保留天数 | `180` / 无 | 整数 30～730；写权限 `AI_USAGE.UPDATE` | `server/jobs/ai-maintenance.ts` 的 `180 * DAY_MS`（展示在 AI 策略 Tab 的"明细留存"小节，不在业务参数 Tab 重复出现） |

> 归属一致性规则（消除双入口冲突）：`operationLog.retentionYears` **只在**审计日志-留存治理 Tab 修改；`ai.*` 参数（含 `ai.usageDetailRetentionDays`）**只在** AI 用量-AI 策略 Tab 修改；字典与参数-业务参数 Tab 只展示 `scope === "system"` 的参数（业务提醒 / 消息留存 / 安全策略三组）。每个参数只有一个管理页面，写权限与该菜单写权限一致。

### 7.2 任务注册表与执行引擎

**注册表（`server/jobs/registry.ts`）**：

```ts
export type JobRunContext = { now: Date; actorId?: string; jobRunId: string };
export type JobHandlerResult = {
  created?: number;
  scanned?: number;
  updated?: number;
  summary?: Record<string, unknown>;
  error?: string; // 若业务层捕获了部分失败返回 error，则标记为 PARTIAL
};

export type JobDefinition = {
  code: string;
  name: string;
  description: string;
  scheduleText: string;          // 展示给管理员的调度说明（如 "每小时整点随 run-all 执行"）
  timeoutMs: number;             // 默认 15 * 60_000
  inRunAll: boolean;
  minIntervalHours?: number;     // 最小执行间隔（节流），未设置则每次调度都执行
  manualEnabled: boolean;
  run: (ctx: JobRunContext) => Promise<JobHandlerResult>;
};
```

- 注册表收录现有 14 个 job（`contract-expiring`、`invoice-overdue`、`contract-auto-publish`、`contract-auto-complete`、`contract-stale-notify`、`message-archive`、`message-recycle-purge`、`certificate-expiry-check`、`aging-snapshot`、`risk-score-snapshot`、`contract-renewal-remind`、`daily-linkage-check`、`ai-maintenance`、`ai-task-worker`）+ 新增 1 个：
  - `audit-log-archive`（审计日志归档清理）：`inRunAll: true`、`minIntervalHours: 24`、`manualEnabled: true`、`timeoutMs: 10 * 60_000`。即使服务器 `/etc/cron.d/qt-jobs` 未改，也会由每小时 `run-all` 在间隔满 24h 后自动执行一次；每月 1 号 crontab 调旧脚本（改为 curl 包装）时传 `force: true` 强制执行一次。
- `ai-maintenance` 设 `minIntervalHours: 24`（清理缓存与日聚合不需要每小时跑，减少无效扫描）。
- `certificate-expiry-check` 不设 `minIntervalHours`（保持原有去重逻辑自身防重复发消息）。

**执行器（`server/services/system/jobs.ts` 的 `executeJob(code, opts)`）**：

- 输入：`{ code, triggerType: "CRON" | "MANUAL", actorId?: string, batchId?: string, force?: boolean }`。
- 步骤：
  1. 校验 `code` 在注册表中；`MANUAL` 且 `!manualEnabled` → 400。
  2. **僵死回收**：把 `jobName = code AND status = 'RUNNING' AND startedAt < now - timeoutMs` 的行更新为 `status='TIMEOUT'`, `finishedAt=now`, `errorMessage='执行超过超时阈值，系统判定超时释放'`。
  3. **最小间隔节流**：若 `!force` 且设置了 `minIntervalHours`，查最近一次 `status IN ('SUCCESS','PARTIAL')` 的 `finishedAt`；若距今 `< minIntervalHours` 小时，直接返回 `{ skipped: true, reason, nextRunAt }`，**不插入 `RUNNING` 行**。在 `/api/system/jobs` 列表接口的响应里返回计算出的 `nextEligibleAt` 供按钮禁用与提示。
  4. **插入 `RUNNING` 行**：`prisma.jobRun.create(...)`。捕获 `P2002`（部分唯一索引 `JobRun_one_running_per_job`）：手动触发抛 `ApiError(ERROR_CODES.CONFLICT, "该任务正在执行中，请稍后重试", 409)`；定时触发跳过并 `console.warn`。
  5. **执行与真实计时**：`const t0 = Date.now()`，`await job.run(ctx)`：
     - 返回结果：`status = result.error ? "PARTIAL" : "SUCCESS"`；写 `finishedAt`、`durationMs`、`scanned/created/updated`、`summary`（业务统计 + result.summary）。
     - 抛异常：捕获 message 截断 2000 字符，写 `status = "FAILED"`、`finishedAt`、`durationMs`、`errorMessage`。
     - 完成后返回最终 `jobRun` 记录给调用方（手动触发 HTTP 返回 `ok({ jobRun })`，前端按 `jobRun.status` 显示成功/警告/错误 message，避免 HTTP 500 混淆接口异常与业务任务失败）。
  6. **手动审计**：`triggerType === "MANUAL"` 且实际执行了任务时写 `OperationLog`（`action = "JOB_TRIGGER_MANUAL"`、`entity = "JobRun"`、`entityId = jobRun.id`、`diff = { jobName: code, status, durationMs }`）。

**批量调度 `runAllJobs(now = new Date(), opts?: { triggerType?: "CRON" | "MANUAL"; actorId?: string })`**：

- 取注册表中 `inRunAll: true` 的任务，生成共享 `batchId = crypto.randomUUID()`，以受控并发（并发度 4，避免 14 个任务同时打满 DB 连接池）调用 `executeJob`（内部各自落 `JobRun`、互不抛异常打断别人）。
- 汇总返回原 `JobResult[]` 格式（`{ job: code, created, scanned, updated, durationMs, error? }`；类型 `JobResult` 增加可选 `skipped?: boolean`，被节流跳过的任务返回 `skipped: true` 且 `error` 留空，不影响旧消费方）。
- 业务 job 函数（`contractExpiringJob`、`invoiceOverdueJob` 等）本体只写业务逻辑不直接写 `JobRun` 表；`registry.ts` 的 `run` 闭包负责调用它们并映射为 `JobHandlerResult`（外层执行器用 `Date.now()` 真实计时覆盖 `durationMs`，修复现有写死 `0` 的问题）。

**统一 cron/session 双通道鉴权（`server/auth/job-auth.ts`）**：

- `assertCronOrPermission(req, permission?: { resource, action })`：
  - `CRON_SECRET` 非空且（`Authorization === "Bearer " + secret` 或 `x-cron-secret === secret`）→ 返回 `{ via: "cron" }`。
  - 否则 `const user = await requireSession()`；传了 `permission` 就 `requirePermission(user.roleCode, permission.resource, permission.action)`（未传默认 `SYSTEM_OPS.UPDATE`）；返回 `{ via: "session", user }`。
- 改造现有 3 个入口：
  - `POST /api/jobs/run-all`：鉴权（`CRON_SECRET` 或 `SYSTEM_OPS.UPDATE`），`triggerType` 按鉴权方式定（`cron`→`CRON`，`session`→`MANUAL` 并传 `actorId`），调 `runAllJobs(now, ...)`；**保留响应结构 `{ at, results, source }`**（先读 `scripts/ops/cron-healthcheck.sh` 确认它检查的输出文本特征，确保不破坏健康检查脚本；生产环境 `CRON_SECRET` 未配置时若有 session 权限仍允许登录管理员手动触发，cron 请求无 secret 则 401）。
  - `POST /api/jobs/[job]`：接受注册表中 `manualEnabled` 的 code + `"run-all"`；`weekly-business-report` 继续返回 410 已停用；未知 code 返回 400。body 支持可选 `{ force?: boolean }`。鉴权用 `CRON_SECRET` 或 `SYSTEM_OPS.UPDATE`；返回保持 `{ at, results }` 结构兼容。
  - `POST /api/jobs/certificates/expire-check`：鉴权改用 `assertCronOrPermission`（兼容 `x-cron-secret` 与 `Authorization: Bearer`），内部调 `executeJob("certificate-expiry-check", { triggerType, actorId })` 落 `JobRun`。
- 页面各菜单内嵌的手动触发按钮用自己菜单写权限收口（底层共用 `executeJob`）：
  - 系统概览：`POST /api/system/jobs/run`（`SYSTEM_OPS.UPDATE`）
  - 审计留存：`POST /api/operation-logs/archive-run`（`OPERATION_LOG.UPDATE`）
  - 回收与归档：`POST /api/admin/trash/run-maintenance`（`SYSTEM_DATA.UPDATE`）

### 7.3 审计日志归档清理流程（`server/services/system/archive.ts`）

- **cutoff 计算**：`years = getConfig("operationLog.retentionYears")`（默认 5，范围 3～10）；`cutoff` 为东八区当前日期回推 `years` 个自然年后的当日 `00:00:00+08:00`（用 `businessDateParts` 计算年月日再构造 `businessDayStart`，保证按整天对齐）。
- **执行步骤（严格顺序，失败即中止，绝不先删后传）**：
  1. `const cutoff`；查询 `at < cutoff` 的记录按 `at asc` 排序拉取最多 **100,000 条**（`take: 100000`）；若 0 条直接返回成功摘要（`recordCount: 0`，不写空文件、不写 `ArchiveBatch`）。
  2. 记录本批确切 `id` 数组（上限 10 万个字符串）与 `minAt = rows[0].at`、`maxAt = rows[rows.length - 1].at`。
  3. 生成 JSONL 文本（每行一条完整 `OperationLog` JSON，`Date` 序列化为 ISO 字符串），用 Node `node:zlib` 的 `gzipSync` 压缩为 Buffer；计算 `sha256 = createHash("sha256").update(buf).digest("hex")`。
  4. 上传到应用现有 MinIO 桶：`getS3Client().send(new PutObjectCommand({ Bucket: getBucket(), Key: objectKey, Body: buf, ContentType: "application/gzip" }))`，其中 `objectKey = "audit-archive/" + 上传年月路径(YYYY/MM) + "/operation-log-" + businessIsoDate(now) + "-" + Date.now() + "-" + sha256.slice(0, 8) + ".jsonl.gz"`。
  5. 上传后 `HeadObjectCommand({ Bucket, Key: objectKey })` 校验对象存在且 `Number(head.ContentLength) === buf.length`。**第 4～5 步任一步失败立即抛异常，绝不执行后续任何 DELETE。**
  6. 写 `ArchiveBatch` 行（`fromAt: minAt`、`toAt: maxAt`、`recordCount: rows.length`、`fileSize: buf.length`、`bucket`、`objectKey`、`sha256`、`triggeredById`、`jobRunId`）。
  7. **只按已导出确切 id 列表分批删除**：把 `ids` 按 5,000 个一组分块，逐块 `prisma.operationLog.deleteMany({ where: { id: { in: chunk } } })` 执行到完成。绝不使用无边界的 `at < cutoff` 直接全删，确保只删已确认归档的精确行。
  8. 写审计日志：`audit(prisma, { actorId: actorId ?? SYSTEM_USER_ID, action: "AUDIT_LOG_ARCHIVE", entity: "OperationLog", entityId: archiveBatch.id, before: { recordCount: rows.length, fromAt: minAt, toAt: maxAt }, after: { objectKey, fileSize: buf.length, sha256 } })`（新日志 `at` 为当前时间，不会被本次删）。
  9. 若库里仍有剩余 `at < cutoff` 的记录（单次超过 10 万条），返回摘要注明 `remainingCount` 供提示再执行一次或留待下轮自动执行；`JobRun.summary` 带上 `recordCount`、`fileSize`、`archiveBatchId`、`remainingCount`。
- **归档包下载**：`GET /api/operation-logs/archive-batches/[id]/download`
  - 校验 `OPERATION_LOG.EXPORT` → 查 `ArchiveBatch`（无则 404）→ `GetObjectCommand` → `Readable.toWeb(body)` 转 Web 流 → 返回 `Response`（`Content-Type: application/gzip`、`Content-Disposition: attachmentHeader("operation-log-archive-" + id + ".jsonl.gz")`、`Content-Length`）→ 写审计 `action = "ARCHIVE_DOWNLOAD"`, `entity = "ArchiveBatch"`, `entityId = id`。

**旧脚本改造（服务器 `/etc/cron.d/qt-jobs` 零改动）**：

- 重写 `scripts/prod/audit-cleanup.sh` 内部逻辑：去掉 `docker exec ... psql` 裸删 SQL，改为：
  - `set -euo pipefail`；读取环境变量 `CRON_SECRET`（crontab 已 source `/opt/qt/.env`）。若为空则打印明确报错到 stderr 并 `exit 1`。
  - 调用：`curl -fsS -X POST -H "x-cron-secret: ${CRON_SECRET}" -H "Content-Type: application/json" -d '{"force":true}' http://127.0.0.1:3000/api/jobs/audit-log-archive`（`[job]` 路由支持 `audit-log-archive` 并透传 `force`；脚本解析响应 JSON `code === 0` 且对应任务非 FAILED 才算成功，失败打印响应内容退出 1）。
  - 位置参数 `$1`（如 `5`）仅打印提示"参数年限已忽略，保留年限以系统『审计日志 → 留存治理』配置为准"，不传给后端。
- 更新 `ops/qt-jobs.cron` 该行注释说明年限在页面配置、清理前自动归档 MinIO；命令行本身保持调用 `audit-cleanup.sh 5` 不变，因此服务器 crontab 文件无需替换，部署后自动生效。同步更新 `docs/ops/` 相关文档。

### 7.4 健康与备份探针（`server/services/system/health.ts`）

- `GET /api/system/health`（`SYSTEM_OPS.READ`）：各探针并发执行，每个包独立 3 秒超时与 try/catch 降级为 `{ ok: false, error: message }`。
  - **应用**：`version`（读当前应用版本号——检查前端 `APP_VERSION` 常量的来源模块，服务端复用同一来源）、`startedAt`（模块级记录进程启动时间）、`uptimeSeconds`、`nodeVersion`、`memoryRssMb`。
  - **数据库**：`SELECT 1` 耗时 ms + 库体积（`pg_database_size(current_database())`）字节数。
  - **MinIO**：`!isMinioEnabled()` 返回 `{ configured: false, ok: null }`；否则 `HeadBucketCommand` 耗时 ms。
  - **磁盘空间**：Node `fs.promises.statfs` 检查 `process.cwd()` 和 `process.env.BACKUP_DIR || "/opt/qt/backups"`（不存在回退 cwd）：计算可用字节与 `freePercent`。阈值 `< 10%` 黄警（warn）、`< 5%` 红警（critical）；`statfs` 失败返回 `available: false` 并记一条 warn。
  - **最近备份**：
    - 扩展 `scripts/prod/backup.sh`：在 `trap` 退出处理中把 `{ ok, finishedAt, durationMs, fileName, sizeBytes, minioMirrored, error? }` 先写 `${BACKUP_DIR}/last-backup.json.tmp` 再 `mv` 原子替换为 `last-backup.json`。`trap` 内先保存 `rc=$?`、写文件全程 `|| true`，最后 `exit $rc`——**绝不因写状态文件失败改变备份脚本原本退出码**。实施时先通读 `backup.sh` 现有变量名（备份产物文件名、大小统计、MinIO mirror 步骤结果），确保状态字段取自真实变量。
    - 接口读取 `last-backup.json`；不存在或解析失败则扫描 `BACKUP_DIR` 最新备份文件的 mtime 兜底估算。判定规则：最后一次 `ok === false` → critical 告警；`lastSuccessAt` 距今超过 **26 小时** → critical 告警。
  - **Cron 心跳**：查最近一条 `triggerType = "CRON"` 的 `JobRun`：没有记录时返回 `lastCronAt: null` 并给 warn 文案（"尚未收到 cron 任务落库记录；若刚部署请在下一个整点后查看"）；有记录且 `startedAt` 距现在超过 **75 分钟** → critical 告警（文案含已间隔分钟数）。
- 响应统一结构：`{ checkedAt, alerts: [{ level: "critical" | "warn", code, message }], app, database, minio, disk, backup, cronHeartbeat }`。AI 预算告警在 `/api/system/health` 里**不混入**（因权限分属 `AI_USAGE`）；由系统概览页单独在有 `AI_USAGE.READ` 权限时额外调预算轻量接口拼入告警横幅，避免越权信息泄露与跨权限 403。

### 7.5 字典注册表与全量 label 解析

**Registry（`lib/dictionary/registry.ts`）**：

```ts
export type DictGroup = "editable" | "system" | "archived";
export type DictBinding = {
  model: "customer" | "contract" | "employeeProfile";
  field: "industry" | "sourceChannel" | "serviceType" | "education" | "contractType";
};
export type DictCategorySpec = {
  category: string;
  label: string;
  group: DictGroup;
  readonly: boolean;
  deprecated?: boolean;
  shape: "table" | "tree";
  description: string;
  readonlyReason?: string;
  binding?: DictBinding;
};
```

- 分组归属（共 17 个，与现有 16 + REGION 完全对应）：
  - `editable`（5 个，`readonly: false`，带 `binding`）：
    - `CUSTOMER_INDUSTRY`（客户行业）→ `{ model: "customer", field: "industry" }`
    - `CUSTOMER_SOURCE`（客户来源）→ `{ model: "customer", field: "sourceChannel" }`
    - `SERVICE_TYPE`（服务类型）→ `{ model: "contract", field: "serviceType" }`
    - `EDUCATION_LEVEL`（最高学历）→ `{ model: "employeeProfile", field: "education" }`
    - `CONTRACT_TYPE`（员工合同类型，label 明确标注"员工合同类型（员工档案）"）→ `{ model: "employeeProfile", field: "contractType" }`
  - `system`（10 个，`readonly: true`）：9 个枚举/状态机类目（附各自 `readonlyReason` 说明由代码枚举/状态机约束）+ `REGION`（`shape: "tree"`，说明由迁移脚本管理）。
  - `archived`（2 个，`readonly: true, deprecated: true`）：`FOLLOW_METHOD`、`FOLLOW_RESULT`，说明"客户跟进（FollowUp）功能已于 2026-06 下线，字典仅供历史查阅"。
- `DICT_META`（`lib/dictionary/domain.ts`）保留导出供现有 import 不报错，但其 `readonly` / `label` / `description` 改由 `DICT_CATEGORY_SPECS` 派生覆盖（消除两处维护不一致）。`assertWritableCategory` 改为检查 `spec.group === "editable"`。
- 员工档案引用计数过滤：统一在 `EmployeeProfile` 引用查询 where 中带 `{ deletedAt: null, user: { deletedAt: null } }`（自身与关联用户均未软删才算有效员工档案）。

**全量 label 解析（解决改名不生效与停用变 code）**：

- `GET /api/dictionaries?view=labelMap&category=X`：权限 `requireSession()`（label 非敏感，业务表单本就展示给所有登录用户）。返回 `ok({ map })`，包含该 category **全部** `Dictionary` 行（**不过滤 `isActive`**）。
- 前端 `lib/client/dict-client.ts` 新增 `useDictLabelMap(category: string): Record<string, string>`：
  - SWR key `["dict-label-map", category]`；`refreshDict(category)` 里同时 `await mutate(["dict-label-map", category])`，保证字典写后下拉与 labelMap 一起刷新。
- 替换与接入点：
  - 合同详情页 `app/(app)/contracts/[id]/page.tsx`：接入 `useDictLabelMap("SERVICE_TYPE")`，渲染 `labelMap[v] ?? serviceTypeLabel(v)`。
  - 统计报表 `server/services/statistics/index.ts` 两处 `dictRows`：去掉 `isActive: true` 过滤（查全部含停用），fallback 顺序统一为 `dictMap.get(code) ?? SERVICE_TYPE_MAP[code] ?? code`。
  - 客户列表、客户详情、员工详情/表单中 `industry` / `sourceChannel` / `education` / `contractType`：凡展示 label 的地方统一用 `useDictLabelMap`（`labelMap[value] ?? value`），下拉选择 options 仍用 `useDict`（active）。
  - 编辑表单中的已停用当前值保护：用 antd Select 时，若当前 `value` 不在 `useDict` 返回的 active options 里但在 `labelMap` 中有中文名，自动在 `options` 末尾追加一项 `{ value: current, label: labelMap[current] + "（已停用）", disabled: true }`——disabled option 在 antd Select 中能正常显示当前中文 label 只是不能重新选中，满足"打开编辑页不改该项也能显示中文名并保存"的需求。
  - 后端合同保存 `serviceType` 校验（`server/services/contract/crud.ts` 约 220 行）：改为"若编辑且 `input.serviceType` 等于数据库当前原值，允许保留已停用值；若新建或值发生变化，则要求对应字典项存在且 `isActive: true`"（保留现有 `LEGACY-*` 兼容逻辑，以源码原逻辑为基础最小修改）。

**引用计数与引用明细**：

- 列表 `GET /api/dictionaries`（分页分支且 `category` 属于 5 个 `editable` 时）：查出当前页行后，收集 `codes`，执行一次对应模型 `groupBy({ by: [field], where: 含未删除过滤且 field in codes, _count: { _all: true } })` 拼出 `usageCount` 附到每行返回。只读/归档类目返回 `usageCount: null`（前端显示 `—`）。
- `GET /api/dictionaries/[id]/usages`（`requireDictManage` READ，参数 `page=1&pageSize=20`）：
  - 按 `binding` 分页 `findMany` + `count`（`orderBy: { createdAt: "desc" }`），统一返回 `{ total, list: [{ id, title, subtitle, href }] }`：
    - `Customer`：`title = name`、`subtitle = "客户编号 " + code`、`href = "/customers/" + id`
    - `Contract`：`title = contractNo + " · " + title`、`subtitle = "合同状态 " + 中文状态`、`href = "/contracts/" + id`
    - `EmployeeProfile`：关联 `user`（`name, employeeNo`）→ `title = user.name`、`subtitle = "工号 " + user.employeeNo`、`href = "/admin/users/" + user.id`
  - 无 `binding` 的类目返回 `{ total: 0, list: [] }`。

**批量事务启停（`POST /api/dictionaries/batch-status`）**：

- `requireDictManage(user, ACTION.UPDATE)`；body `{ ids: string[]（1～200个）, isActive: boolean }`。
- 查出 `id IN ids` 的所有行：若数量 != 请求去重后 ids 数，或有任一行 `group !== "editable"`，或所有行 `category` 不唯一 → 整体 400 拒绝并列出问题，不做静默部分成功。
- 单事务 `updateMany({ where: { id: { in: ids } }, data: { isActive } })` + 审计 `action = isActive ? "DICT_BATCH_ENABLE" : "DICT_BATCH_DISABLE"`、`entity = "Dictionary"`、`entityId = category`、`diff = { category, ids, isActive, count }`（在 `lib/operation-log/format.ts` 中确认 `Dictionary` 的 `entityHref` 不会拼出死链，无对应详情页则返回 null）。
- 返回 `{ updated: count, isActive }`。

**导入导出（exceljs）**：

- 校验规则复用 `lib/validators/dictionary.ts` 现有 `dictCreateSchema` 中的 `code` / `label` / `sort` 子字段 schema（从 `dictCreateSchema.shape.code` / `.label` / `.sort` 取校验器，确保导入与界面新建规则 100% 一致，不自造另一套正则）。已核实的精确约束：`code` 最大 **40** 字符、正则 `/^[A-Z][A-Z0-9_.]*$/`（允许点号）；`label` 最大 **80** 字符；`sort` 为 0～9999 整数默认 0。
- 导出 `GET /api/dictionaries/export?category=X`（`requireDictManage` EXPORT，即 `SYSTEM_CONFIG.EXPORT`）：导出该类目全部行（含停用，`sort asc, code asc`）与 `usageCount`，用 `exportToXlsx` + `attachmentHeader` 返回 xlsx（列：编码、名称、排序、状态、业务引用数、最近更新时间）。
- 模板 `GET /api/dictionaries/import-template?category=X`（`requireDictManage` CREATE）：用 `exceljs` 生成 2 个 Sheet：
  - Sheet1 `"导入数据"`：仅放表头 `编码`、`名称`、`排序`（**不放示例数据行**，防止用户忘删示例直接导入）；列宽设置合理。
  - Sheet2 `"填写说明"`：文字说明编码格式（从现有 `dictCreateSchema` 规则提炼）、名称长度、排序默认值 0、已有编码在两种模式下的行为、单次上限 2000 行/2MB，以及示例对照行（放在说明页而非数据页）。
- 导入预览 `POST /api/dictionaries/import/preview`（`requireDictManage` CREATE）：
  - multipart 字段：`file`、`category`、`mode`（`"createOnly" | "upsertLabel"`，默认 `createOnly`）。
  - 限制：扩展名 `.xlsx`（不区分大小写）、`size <= 2MB`；`ExcelJS.Workbook().xlsx.load(buffer)` 后优先取名为 `"导入数据"` 的 worksheet（没有则取第一个 worksheet）。最多 **2000 个非空数据行**（全空行跳过），超出直接报错。
  - 服务端纯函数 `validateImportRows(existingItems, parsedRows, mode)`：
    - 逐行用共享 `code`/`label`/`sort` schema 校验；
    - 文件内重复 code → `error = "文件内编码重复"`；
    - DB 已存在 `(category, code)`：`createOnly` → `error = "编码已存在"`；`upsertLabel` → `action = "update"`, `beforeLabel = 现有 label`（无错误时）；
    - 其它合法新行 → `action = "create"`（`sort` 未填默认 0）。
  - 返回 `{ summary: { total, createCount, updateCount, errorCount }, rows: [{ rowNumber, code, label, sort, action, beforeLabel?, error? }] }`（preview 只读不写库）。
- 导入执行 `POST /api/dictionaries/import/commit`（`requireDictManage` CREATE；若重算后有 update 行还需 `requireDictManage` UPDATE）：
  - body `{ category, mode, rows: [{ code, label, sort? }] }`（服务端**忽略前端传来的 action/error，重新从 DB 拉现有 code 并完整重跑 `validateImportRows`**）。
  - 若重算 `errorCount > 0` → 抛 400 `VALIDATION_FAILED`，`details` 返回错误行摘要，**整批一条都不写**（全或无事务）。
  - 全部通过后在一个 `prisma.$transaction` 内逐条 `create` / `update`（`update` 仅改 `label` 及显式非 null 的 `sort`，不改 `isActive`/`code`），写一条汇总审计 `action = "DICT_IMPORT"`、`entity = "Dictionary"`、`entityId = category`、`diff = { category, mode, created: c, updated: u, changes: 最多前 200 条 }`。
  - 返回 `{ created, updated }`。

**变更记录 Drawer**：

- 所有字典写审计（create/update/reorder/batch/import/启停）`diff` 中统一带 `category` 字段。
- `listOperationLogs` 与 `buildOperationLogWhere` 新增可选 `dictCategory?: string`：存在时加条件 `diff: { path: ["category"], equals: dictCategory }`（在 `AND` 中与 entity=`Dictionary` 等条件合并）。Drawer 内调 `/api/operation-logs?entity=Dictionary&dictCategory=X&pageSize=20` 展示时间与动作中文标签、操作人，点行打开现有 `OperationLogDrawer` 查看字段级 before/after diff。

### 7.6 AI 日聚合与预算引擎

**日聚合幂等清理（改造 `server/jobs/ai-maintenance.ts`）**：

- 缓存清理保持原逻辑：`AiResponseCache.deleteMany({ where: { expiresAt: { lt: now - 7d } } })`。
- 用量明细清理（`retentionDays = getConfig("ai.usageDetailRetentionDays")`，默认 180）：
  - `cutoff = now.getTime() - retentionDays * 86_400_000`。
  - 计算候选业务日期 `eligibleDates`：先查 `AiUsageLog` 中 `createdAt < cutoff` 的最小 `createdAt`（无则直接跳过明细清理）；从该日期所在东八区日开始逐日递增到昨日，仅保留**该日次日 00:00（`nextDayStart`）时间戳 `< cutoff`** 的日期 `YYYY-MM-DD`。
  - 对 `eligibleDates` 按**每 30 天一个事务批次**执行（`prisma.$transaction(async tx => { ... }, { timeout: 120_000 })`），每批内对每一天顺序执行：
    1. `tx.aiUsageDailyStat.deleteMany({ where: { date: d } })`（删除该日旧聚合，保证重算幂等）。
    2. 用 `tx.$queryRaw` 按 `(feature, model, "userId")` 聚合该日 `[dayStart, nextDayStart)`（东八区当日 0 点至次日 0 点开区间）的 `AiUsageLog`，算出 `callCount / successCount / cacheHitCount / promptTokens / completionTokens / reasoningTokens / costEstimate(COALESCE SUM, 0) / latencySumMs / helpfulCount / inaccurateCount`。
    3. 有聚合行则 `tx.aiUsageDailyStat.createMany({ data: ... })`（`id` 用 `crypto.randomUUID()`）。
    4. `tx.aiUsageLog.deleteMany({ where: { createdAt: { gte: dayStart, lt: nextDayStart } } })` **只删该日明细**。
  - 按批提交保证：每批内整天原子重算+删除；即使后续批次失败，已提交批次已完整落聚合，未提交批次明细原封未动，重跑依然幂等，绝不重复累计也不丢历史。
- 返回结果附带摘要供 `JobRun.summary` 记录 `{ purgedCacheRows, aggregatedDays, aggregatedRows, deletedUsageRows }`。

**看板查询合并口径（`server/services/ai/usage.ts`）**：

- 输入时间范围对齐东八区整天（默认"本月"：本月 1 日至今天），生成范围内完整日期列表 `allDates`（`YYYY-MM-DD`），`todayStr = businessIsoDate(now)`。
- 拆分：`pastDates` = `allDates.filter(d => d < todayStr)`；`includeToday = allDates.includes(todayStr)`。
- 查 `AiUsageDailyStat` 中 `date IN pastDates` 的记录；从查出的记录中取 `date` 去重得 `coveredPastDates`（实际存在聚合行的日期）。
- `uncoveredDates` = `pastDates` 中不在 `coveredPastDates` 里的日期，加上 `includeToday` 时的 `todayStr`：对 `uncoveredDates` 按 `[dayStart, nextDayStart)` 区间条件用 `prisma.aiUsageLog.findMany` 只 select 看板所需轻量列查出（通常只有"今天"的少量明细；若历史某天零调用则查出来也是 0，不会重复因为该日无 `AiUsageDailyStat` 行）。
- **不变量保证无重复无遗漏**：任何一天要么有 `AiUsageDailyStat` 聚合行（整天来自聚合表），要么没有（整天来自明细表，含零调用的空日），绝不混算同一天；趋势图按 `allDates` 顺序输出并补 0。
- 看板返回结构（在 `GET /api/admin/ai-usage` 响应 data 中新增字段，原 `list` 保留分页明细；`summary` 改为用合并聚合计算保证 >180 天筛选也准确，`avgLatencyMs` 口径与现有保持一致，先读源码对齐）：
  - `summary`：现有字段全集。
  - `trend: [{ date, callCount, successCount, cacheHitCount, costEstimate: number, tokens: number }]`（覆盖范围内每一天）。
  - `byFeature`、`byUser`、`byModel` 三个分摊数组，每项 `{ key, label, callCount, successRate, cacheHitRate, tokens, costEstimate, costShare, avgLatencyMs, helpfulCount, inaccurateCount }`（`byFeature` 的 `label` 复用现有 `ai-usage/page.tsx` 的 feature 中文映射并提取到共享位置如 `lib/shared/ai-feature.ts`，若页面原本没有中文映射则新建统一映射表）。
  - `budget: { monthlyBudgetUsd: number | null, usedUsd: number, percent: number | null, mode: "WARN" | "BLOCK", warnPercent: number, blockedCountThisMonth: number }`（按东八区自然月计算，不受筛选影响）。
  - `partialDetailNote: string | null`（当筛选开始日期对应的明细已早于现存最早 `AiUsageLog.createdAt` 且该日已有日聚合时，返回"部分早期调用明细已超出保留期清理，上方汇总与趋势包含完整历史聚合，下方明细仅展示现存记录"提示文案，否则 null）。
- `GET /api/admin/ai-usage/export`（新增，`AI_USAGE.EXPORT`）：复用当前筛选导出调用明细 xlsx（上限 `exportMaxRows()`）。
- `listAiUsageLogs` 权限从 `OPERATION_LOG.READ` 改为 `AI_USAGE.READ`（迁移 SQL 已给原 `OPERATION_LOG.READ` 持有者补 `AI_USAGE.READ`，不破坏现有用户）。

**预算引擎（`server/services/ai/budget.ts`）**：

- `getMonthlyBudgetStatus(now = new Date())`：
  - `await ensureConfigFresh()`；读 `ai.monthlyBudgetUsd`（null 表示不限）、`ai.budgetMode`（`WARN`/`BLOCK`）、`ai.budgetWarnPercent`（默认 80）。
  - 当月范围：东八区当月 1 号 `00:00:00+08:00` 至 `now`（本月明细保留期最少 30 天，本月明细必然全在 `AiUsageLog` 中未被清理，直接 sum `AiUsageLog` 即精确值）：
    - `used = Number(aggregate._sum.costEstimate ?? 0)`。
    - `blockedCountThisMonth`：`count({ where: { createdAt: { gte: monthStart }, status: "FAILURE", errorMessage: { startsWith: "AI_BUDGET_EXCEEDED" } } })`。
- `assertWithinBudget({ feature, userId, model, recordUsageLog }: ...)`：
  - `monthlyBudgetUsd === null` 或 `mode !== "BLOCK"` 直接返回。
  - 实时 `aggregate` 当月 `_sum.costEstimate`；若 `used >= Number(monthlyBudgetUsd)`：
    - 若 `recordUsageLog !== false`：写一条 `AiUsageLog`（`status: "FAILURE"`、`feature`、`userId`、`model`、`requestedModel: model`、`cacheHit: false`、tokens 全 0、`costEstimate: null`、`latencyMs: 0`、`errorMessage: "AI_BUDGET_EXCEEDED: ..."`）。
    - 抛 `ApiError(ERROR_CODES.AI_BUDGET_EXCEEDED, "本月 AI 预算已达上限，请联系管理员调整预算或次月再试", 403, { used, budget })`（`ERROR_CODES` 与 `ERROR_MESSAGES` 新增 `AI_BUDGET_EXCEEDED`）。
- **挂钩位置（缓存命中免费放行，一次拦截只记一条日志）**：
  - 先读 `server/services/ai/client.ts` 找到缓存查询与上游 HTTP 调用的分界：在**缓存命中返回之后、真实发起上游 DeepSeek 请求之前**插入预算检查，并确保外层的用量记账 catch 不会为同一拦截重复写第二条 `AiUsageLog`（用专用错误标记或把预算检查放在记账包装之外实现，配单测断言拦截一次只产生 1 条 `AiUsageLog`）。
  - `orchestrator.ts` 入队入口（`assertScenarioEnabled` 旁）加轻量预检 `recordUsageLog: false`（超预算直接拦截入队给用户即时提示）；异步任务 `executeScenarioTask` 执行前同样预检 `recordUsageLog: false`（抛出的 `AI_BUDGET_EXCEEDED` 在 `task-runner.ts` 的 `errorInfo` 中识别为 `retryable: false`，直接置 FAILED 不再无意义退避重试）。
- **WARN 告警（不新增 `MessageType` PG enum，不发 `Message` 表）**：
  - 理由：新增 `MessageType` 需迁移 PG enum、同步 `bus.ts` 与消息中文映射和订阅偏好，且用户订阅开关可能屏蔽管理员告警。
  - 双通道实现：
    1. **页面常驻告警横幅**：AI 用量看板接口的 `budget` 数据驱动看板顶部黄色（≥预警线且 <100%）/红色（≥100%）Alert 横幅；系统概览页若当前用户有 `AI_USAGE.READ` 权限，额外拉取预算状态合并到系统概览顶部告警列表。
    2. **跨阈值审计日志**：在成功写入非缓存 `AiUsageLog` 后统一挂异步 `recordBudgetWarningIfCrossed()`（catch 只 `console.error` 不影响主流程）：若 `budget` 非空且 `used >= budget * warnPercent/100`，计算档位 `level = used >= budget ? 100 : warnPercent`（满额 100 与预警线两档），查询本月是否已存在 `action = "AI_BUDGET_WARNING"` 且 `diff` 路径 `["threshold"]` 等于 `level` 的 `OperationLog`（`at >= monthStart`），不存在才写一条（`actorId = SYSTEM_USER_ID`、`entity = "SystemConfig"`、`entityId = "ai.monthlyBudgetUsd"`、`diff = { category: "ai", threshold: level, used, budget, percent }`）。AI 策略 Tab 提供链接跳审计日志查 `action=AI_BUDGET_WARNING`。

### 7.7 AI 任务队列扩展（`server/services/ai/admin-tasks.ts`）

基于已核实的 `AiTask` 字段与 `task-runner.ts` 机制实现，不改写底层状态机：

- `listAdminAiTasks(user, params)`（`AI_USAGE.READ`）：
  - 筛选：`status`、`kind`、`userKeyword`（先查匹配姓名/工号的 User id 集合再过滤 `requestedById in`）、`keyword`（合同编号/标题，先查 Contract id 集合）、`from/to`（按 `createdAt`）。
  - 分页 `findMany` + `count`：**select 明确排除 `result` 和 `options` 大 JSON 字段**，只取元数据字段（`attemptCount, maxAttempts, runAfter, leaseUntil, startedAt, finishedAt, createdAt, updatedAt, entityType, entityId, attachmentId, usageLogId, stage, errorCode, errorMessage`）。
  - 批量补充：发起人 `User`（姓名/工号，一次 `findMany`）与关联合同 `contractNo/title`（先核实 `AiTask.entityType` 在 orchestrator 中的实际取值，对指向 Contract 的行批量查 `Contract` 拼链接）。
  - 同接口返回 `counts`：`pendingNow`（`status='PENDING', runAfter <= now`）、`pendingRetry`（`status='PENDING', runAfter > now`）、`running`、`failedToday`、`succeededToday`、`stalled`（`status='RUNNING' AND leaseUntil < now - 2分钟`，留心跳宽限）。
- `retryAdminAiTask(user, taskId)`（`AI_USAGE.UPDATE`）：
  - 查原任务，必须 `status === "FAILED"`（否则 400"仅失败任务可手动重试，排队或执行中的任务请勿重复提交"）。
  - **原地乐观锁重置（不新建行）**：直接调 `prisma.aiTask.updateMany`：
    - `where: { id: taskId, status: "FAILED" }`（数据库层 CAS 乐观锁，并发双击只有一个 `count === 1`，其余 `count === 0` 抛 `CONFLICT` 409"任务已被重试，请刷新查看"）。
    - `data: { status: "PENDING", stage: "QUEUED", attemptCount: 0, runAfter: new Date(), leaseUntil: null, startedAt: null, finishedAt: null, errorCode: null, errorMessage: null, dedupeKey: "manual-retry:" + taskId + ":" + crypto.randomUUID().slice(0, 8) }`（保留 `inputFingerprint` / `cacheScope` / `options` 业务上下文不变；`dedupeKey` 赋唯一非空值符合"活动任务非空"约定且绝不撞 `@unique`）。
  - 更新成功后调用 `kickAiWorker()` 立即唤醒。
  - 写审计 `action = "AI_TASK_RETRY"`、`entity = "AiTask"`、`entityId = taskId`（原任务 ID 不变，审计链连续）、`diff = { kind: task.kind, previousAttemptCount: task.attemptCount, previousErrorCode: task.errorCode }`。
  - 返回 `{ taskId, status: "PENDING" }`。
  - 设计理由（自审修正）：不调用 `enqueueTaskRow` 是因为该函数内部含"每用户最多 2 个活动任务抛 429"限制、`hourlyLimit` 拦截以及默认 `reuseCompleted` 会复用已有 SUCCEEDED 任务直接返回不真跑——这些业务入队规则会误伤管理员运维重试。原地重置保留 `taskId` 与原 `options`，前端该行状态直接翻转为 PENDING，体验直观且无重复入队限制。
- `wakeAiQueue(user)`（`AI_USAGE.UPDATE`）：
  - 调 `drainAiTasks({ budgetMs: 20_000, maxConcurrent: 2 })`（自带 `activeDrain` Promise 单例防重入）。
  - 返回 `{ started }`；写审计 `AI_TASK_DRAIN_MANUAL`。

---

## 8. 各页面详细设计与 API 契约

### 8.1 系统概览 `/admin/system`（权限 `SYSTEM_OPS`）

- Tabs：`jobs`（默认，运行状态与定时任务）、`runs`（运行记录）。
- `jobs` 布局：
  - 顶部告警横幅列表（`/api/system/health` 返回的 `alerts`；若当前用户同时具备 `AI_USAGE.READ`，额外拉取 AI 预算状态，把"本月 AI 预算已达预警线/已超预算（当前模式：仅告警/硬拦截）"并入告警横幅，点击可跳 AI 看板或 AI 策略）。无异常时不渲染横幅区域。
  - 4 个健康卡片（桌面 4 列、iPad 2 列、手机 1 列，单层 `Card` 展示不嵌套）：
    1. 应用运行：状态 Tag、版本号、启动时间、运行时长、Node 版本、进程内存 RSS MB。
    2. 数据库 PG：连通 Tag + 延迟 ms + 库体积（MB/GB 格式化）。
    3. 对象存储 MinIO：桶可达 Tag + 延迟 ms（未启用显示灰色"未配置"Tag）。
    4. 磁盘与备份：可用磁盘 GB 与剩余百分比（<10% 黄 / <5% 红）；最近成功备份时间、备份文件名、大小、MinIO 镜像状态 Tag（未镜像/失败标黄或红）。
  - 定时任务表格（页面主体）：
    - 工具栏：`执行全部到期任务`（Popconfirm 说明"将按各任务最小间隔规则触发 run-all，近期已执行过的维护类任务会自动跳过"，调 `POST /api/system/jobs/run` body `{ jobName: "all" }`）、手动刷新按钮、状态筛选 Select（全部/执行中/异常/正常）。
    - 列：任务名称（中文名 + code 副行）、功能说明、调度策略（`scheduleText` + 若有 `minIntervalHours` 显示"最小间隔 Nh"）、上次执行（状态 Tag：执行中 loading 蓝/成功绿/部分成功橙/失败红/超时红/从未执行灰 + 开始时间 + 耗时）、产出摘要（`扫描 S · 新建 C · 更新 U` 或 `summary` 关键值）、下次可执行（若未到 `nextEligibleAt` 显示可执行时间）、操作（`立即执行`：RUNNING 中或未到 `nextEligibleAt` 时禁用并 Tooltip 说明原因；`历史`）。
    - 自动刷新：当前列表存在 `status === "RUNNING"` 的记录时每 5 秒轮询一次 `/api/system/jobs`；无 RUNNING 时停止轮询。
    - `立即执行`：调 `POST /api/system/jobs/run` `{ jobName: code }`，返回 `jobRun` 后按状态 `message.success` / `message.warning`（PARTIAL）/ `message.error`（FAILED，内容含 `errorMessage`），并刷新任务表格。
    - `历史`：打开 Drawer 调 `GET /api/system/job-runs?jobName=...` 展示该任务最近运行记录（分页）与 `summary` / `errorMessage` 展开详情。
- `runs` 布局（`?tab=runs`）：
  - `ProTable` 服务端分页查 `/api/system/job-runs`，筛选：任务 Select、状态、触发方式（定时 CRON / 手动 MANUAL）、时间范围。
  - 列：开始时间、任务名、触发方式 Tag、操作人（triggeredById 关联姓名或"系统 cron"）、状态 Tag、耗时、产出（scanned/created/updated）、操作（展开查看 `summary` JSON 格式化与完整 `errorMessage`）。
  - 支持 URL `?tab=runs&batchId=xxx` 过滤同批次任务，提供"清除批次过滤" Tag。

**API 表**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/system/health` | `SYSTEM_OPS.READ` | 健康探针汇总 + alerts 列表 |
| GET | `/api/system/jobs` | `SYSTEM_OPS.READ` | 注册表元数据 + 每任务最近一次 JobRun + 是否有 RUNNING + nextEligibleAt |
| POST | `/api/system/jobs/run` | `SYSTEM_OPS.UPDATE` | body `{ jobName: string }`（`"all"` 或单个注册 code）；返回单任务 `{ jobRun, skipped?, reason? }` 或 run-all `{ results }` |
| GET | `/api/system/job-runs` | `SYSTEM_OPS.READ` | 分页参数 `page/pageSize/jobName/status/triggerType/batchId/from/to`（返回行含 `triggeredByName` best-effort 解析） |

### 8.2 字典与参数 `/admin/dictionaries`（权限 `SYSTEM_CONFIG`）

- Tabs：`dict`（默认，数据字典）、`params`（业务参数）。
- `dict`：
  - 左侧类目导航（桌面左侧 240px 面板，移动端顶部 Select 或 Drawer 选择）：通过一次 `GET /api/dictionaries?view=summary` 获取 17 个类目的 `{ category, label, group, readonly, deprecated, total, activeCount }`，分 3 组展示——`可维护字典`（5）、`系统内置枚举`（10，含只读 Tag）、`历史归档`（2，默认折叠可展开）。替换原页面循环 17 次 fetch 拿 count 的写法。
  - 右侧顶部：当前类目名称、用途说明 `Alert`（只读显示 `readonlyReason`、归档显示已下线说明）、搜索框（code/label）、`显示已停用` Switch（默认开，与原 `includeInactive` 默认 true 一致）。
  - 工具栏（仅 `editable` 显示写按钮，前端按 `user.permissions` 的 `SYSTEM_CONFIG` 对应动作显隐，service 仍强校验 `requireDictManage`）：
    - `新建字典项`、`导入`、`导出`（`SYSTEM_CONFIG.EXPORT`，只读类目也允许导出）、`下载模板`（仅 editable）、`批量启用` / `批量停用`（选中行后可用，调后端 `batch-status` 事务接口替代前端循环 PATCH）、`变更记录`、`调整排序`（切换排序模式，拖拽手柄或上下移按钮调现有 `/api/dictionaries/reorder`）。
  - 表格列（可维护类目）：名称 `label`、编码 `code`（等宽 Tag）、状态（启用/停用 Tag）、**业务引用**（`usageCount` 数字链接按钮，点击打开引用明细 Drawer；只读类目显示 `—`）、排序 `sort`、更新时间 `updatedAt`（`DateTimeCell`）、操作（`编辑`、`停用`/`启用`）。行多选 Checkbox 仅在 `editable` 显示。
  - 新建/编辑 Drawer：code 在编辑时只读展示（提示"编码创建后不可修改，避免历史数据失配"），label 与 sort 可编辑；编辑 label 时若该行 `usageCount > 0` 显示提示"保存后，引用此项的 N 条业务记录显示名称将同步更新"。
  - 停用保护：点击`停用`时若 `usageCount > 0` 弹 Modal："当前有 N 条有效业务记录正在使用「label」。停用后：① 新增/编辑业务记录时不能在下拉中再选它；② 这 N 条历史记录仍会正常显示中文名称「label」，不会变成编码。" 附`查看引用记录`次级按钮；`usageCount === 0` 直接 Popconfirm 停用。
  - 引用明细 Drawer：标题 `引用明细 · 当前项名称`，分页表格/列表展示 `title`、`subtitle` 与"打开业务记录"链接（`href`），服务端分页调 `/api/dictionaries/[id]/usages`。
  - 导入 Modal：`Upload`（`beforeUpload={() => false}` 本地暂存文件，仅 `.xlsx` ≤2MB）+ 模式 `Radio.Group`（`仅新增（编码已存在时报错）` 默认 / `新增并更新已有编码的名称`）→ `解析预览` 按钮（构造 FormData 调 `import/preview`）→ 预览 `Table`（行号、编码、名称、排序、动作 Tag 新增/更新/错误、说明或错误原因）→ 底部显示统计；`errorCount > 0` 时禁用确认导入按钮并提示"请修正错误行后重新上传"；全部合法时`确认导入`调 `import/commit` → 成功提示新增/更新条数、关闭 Modal、`refreshDict(category)` 并刷新当前表格。
  - 变更记录 Drawer：内嵌简化日志表格（调 `/api/operation-logs?entity=Dictionary&dictCategory=当前类目`），点行打开 `OperationLogDrawer` 看 diff。
  - 所有字典写操作成功后都调 `refreshDict(category)`（同时刷新下拉缓存与全量 labelMap）并刷新当前表格。
- `params`：
  - 调 `GET /api/system/config?scope=system` 获取参数详情数组（每项含 `key, group, label, description, valueType, unit, currentValue, defaultValue, source: "db"|"env"|"default", updatedAt, updatedByName`）。
  - 按 `group`（业务提醒、消息留存、安全策略）分区块展示表单控件（number → InputNumber；daysList → 封装 `DaysListInput` 小组件输入逗号分隔正整数并前端规整去重排序；boolean → Switch）。
  - 每项显示来源 Tag（`数据库设置`蓝 / `env 变量`紫 / `系统默认`灰）与最近修改时间/人；`source === "db"` 时显示`恢复默认`按钮（Popconfirm → `POST /api/system/config/reset` `{ keys: [key] }`）。
  - 区块底部`保存本组修改`按钮：比对 dirty keys 弹确认 Modal 列出"参数中文名: 原值 → 新值"；若调小了 `message.purgeDeletedAfterDays` 或 `message.archiveAfterReadDays` 显示橙色警示"调小保留天数后，下次清理/归档任务将按新标准处理更多数据"。调 `PUT /api/system/config` 保存后重新拉取配置并提示成功。

**字典与参数 API 表**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/dictionaries?view=summary` | `requireDictManage` READ | 17 个类目元数据与条数汇总 |
| GET | `/api/dictionaries?view=labelMap&category=X` | 登录即可 | `{ map }` 全量含停用 code→label |
| GET | `/api/dictionaries`（原参数） | `listAll` 内权限同步改为 `DICTIONARY.READ` 或 `SYSTEM_CONFIG.READ` 任一满足即可（兼容原下拉与新管理页） | 分页分支对 editable 行附 `usageCount` |
| GET | `/api/dictionaries/[id]/usages` | `requireDictManage` READ | 分页引用明细 `{ total, list: [{ id, title, subtitle, href }] }` |
| POST/PATCH/reorder | 原有 3 个写路由 | `requireDictManage` 对应动作 | 保留原入参/返回；审计 `diff` 补 `category` |
| POST | `/api/dictionaries/batch-status` | `requireDictManage` UPDATE | 事务批量启停 `{ ids, isActive }` |
| GET | `/api/dictionaries/export?category=X` | `SYSTEM_CONFIG.EXPORT` | xlsx 流式下载 |
| GET | `/api/dictionaries/import-template?category=X` | `requireDictManage` CREATE | xlsx 模板下载 |
| POST | `/api/dictionaries/import/preview` | `requireDictManage` CREATE | multipart 解析与预检（只读） |
| POST | `/api/dictionaries/import/commit` | `requireDictManage` CREATE（含 update 需 UPDATE） | 服务端重校验 + 全或无事务导入 + 审计 |
| GET | `/api/system/config?scope=...` | 按 scope：`system`→`SYSTEM_CONFIG.READ`，`ai`→`AI_USAGE.READ`，`operationLog`→`OPERATION_LOG.READ` | 返回对应 scope 参数详情列表（不含敏感值） |
| PUT | `/api/system/config` | 逐 key 校验各自 `writePermission` | body `{ values: Record<string, unknown> }` 事务写入 + diff 审计 |
| POST | `/api/system/config/reset` | 逐 key 校验各自 `writePermission` | body `{ keys: string[] }` 删除覆盖 + 审计 |

### 8.3 审计日志 `/admin/operation-logs`（权限 `OPERATION_LOG`）

- Tabs：`logs`（默认，操作日志）、`security`（安全审计）、`retention`（留存治理）。
- `logs`：
  - 保留现有 `ProTable` 全部筛选/排序/列/diff 抽屉/导出能力，并扩展：
    - `preset` 场景 `Segmented`：`all`（全部，默认）、`failure`（仅失败）、`auth`（登录与安全）、`delete`（删除与恢复）、`role`（角色与权限）、`dict`（字典与参数）。
    - `preset` 在 `buildOperationLogWhere` 中处理（action 名均已核对源码）：`failure` → `status: "FAILURE"`；`auth` → `entity: "Auth"`；`delete`（前端 label 显示"删除与作废"）→ `action: { in: ["CUSTOMER_SOFT_DELETE", "CONTRACT_SOFT_DELETE", "ATTACHMENT_SOFT_DELETE", "ANNOUNCEMENT_DELETE", "USER_DELETE", "TRASH_RESTORE", "INVOICE_VOID", "INVOICE_RED_FLUSH"] }`；`role`（前端 label"角色与账号"）→ `action: { in: ["ROLE_UPDATE", "ROLE_DELETE", "USER_CREATE", "USER_UPDATE", "USER_DELETE", "USER_RESET_PASSWORD", "USER_TOGGLE_STATUS", "USER_KICK_SESSIONS"] }`；`dict` → `entity: "Dictionary"`。preset 与手选筛选按 `AND` 叠加（`AND` 数组合并避免同字段 key 覆盖）；导出 `/api/operation-logs/export` 同步支持 `preset`、`dictCategory`、`requestId`。
    - `requestId` 输入框精确过滤；`OperationLogDrawer`（现有 props 为 `{ logId: string | null; onClose: () => void }`）新增可选 prop `onFilterRequestId?: (requestId: string) => void`：详情区若有 `requestId` 且传了该 prop，显示按钮`查看本次请求全部日志`，点击调用 `onFilterRequestId(requestId)` 并 `onClose()` 关闭抽屉（外层回调把 `requestId` 设入筛选、清空 `preset` 后刷新列表并更新 URL query）。
  - 支持 URL 参数 `keyword`、`ip`、`action`、`entity`、`requestId` 初始化筛选（供安全审计页联动跳转过来）。
- `security`（`?tab=security`）：
  - 顶部时间 `RangePicker`（预设今天/近24小时/近7天/近30天，默认近 7 天，点查询触发刷新）。
  - 4 个 `Statistic` 卡：登录成功次数、登录失败次数、账号锁定次数、IP 限速拦截次数（来自 `entity='Auth'` 对应 action 计数）。
  - 双栏排行（桌面两列、移动端堆叠）：
    - 左表"失败尝试工号 Top 20"：尝试工号（`entityId`）、匹配姓名（按工号匹配未删 User，匹配不到显示"未注册工号"灰 Tag）、失败次数、涉及 IP 数、最近失败时间；操作`查看日志`跳 `?tab=logs&entity=Auth&keyword=<工号>`。
    - 右表"失败来源 IP Top 20"：IP（空值归"未知来源"）、失败次数、尝试工号数、首次/最近失败时间、行为提示（`distinctEmployeeNo >= 3` 显示橙 Tag"一 IP 多账号尝试"）；操作`查看日志`跳 `?tab=logs&ip=<IP>&status=FAILURE`。
  - 当前锁定账号表（实时状态，不受上方时间筛选影响，标题旁注明"实时数据"）：工号、姓名、角色、部门、连续失败次数、锁定截止时间、剩余分钟数、最近失败来源 IP、操作`立即解锁`（Popconfirm → `POST /api/operation-logs/security-unlock` `{ userId, clearIpLimit: true }` → 成功后刷新并提示"已解锁，账号可立即尝试登录"）。
- `retention`（`?tab=retention`）：
  - 概览 4 卡：操作日志总条数、最早日志时间、当前保留年限、按当前规则预计可归档清理条数。
  - 保留年限设置：InputNumber（min=3, max=10）+ 保存（调 `PUT /api/system/config` `{ values: { "operationLog.retentionYears": n } }`）+ `恢复默认 5 年`（调 reset）+ 说明文案"低于 3 年不可保存（合规下限保护）；缩短年限后下次执行清理会处理更多历史日志"。
  - 立即执行区：预览文案"当前截止时间：YYYY-MM-DD 00:00（东八区），预计影响 X 条日志。执行前会先压缩上传至 MinIO 备份，上传校验失败绝不删除数据库记录。" + 按钮`立即执行一次归档清理`（Popconfirm 确认，按钮 loading 防重复点击 → `POST /api/operation-logs/archive-run` → 按返回 `jobRun.status` 提示成功（含本次归档条数）或失败原因 → 刷新概览与批次列表）。
  - 历史归档批次 `Table`（服务端分页）：归档数据时间范围（`fromAt ~ toAt` 日期）、记录条数、压缩包大小（格式化 MB/KB）、SHA-256 前 12 位（Tooltip 完整值）、执行时间、执行人（或系统 cron）、操作`下载归档包`（仅有 `OPERATION_LOG.EXPORT` 权限显示，复用 `downloadExcel(url, fallbackName)` 下载 blob）。

**审计新增/扩展 API 表**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/operation-logs`（及 `/export`） | 原 `OPERATION_LOG.READ` / `EXPORT` | 扩展支持 `requestId`、`preset`、`dictCategory`；keyword 补含 `ip` 模糊匹配 |
| GET | `/api/operation-logs/security-summary` | `OPERATION_LOG.READ` | 参数 `from/to`；返回 4 统计卡、工号 Top20、IP Top20、当前锁定账号列表（含最近失败 IP） |
| POST | `/api/operation-logs/security-unlock` | `OPERATION_LOG.UPDATE` | body `{ userId, clearIpLimit? }`；调 `clearUserFails(userId)` + 可选 `clearIpFails(ip)` + 审计 `ACCOUNT_UNLOCK` |
| GET | `/api/operation-logs/retention-overview` | `OPERATION_LOG.READ` | 总条数、最早时间、当前年限、cutoff、预计可清理条数、归档批次汇总 |
| POST | `/api/operation-logs/archive-run` | `OPERATION_LOG.UPDATE` | 立即执行 `audit-log-archive`（`force: true`），返回 `{ jobRun }` |
| GET | `/api/operation-logs/archive-batches` | `OPERATION_LOG.READ` | `ArchiveBatch` 分页（含 `triggeredByName`） |
| GET | `/api/operation-logs/archive-batches/[id]/download` | `OPERATION_LOG.EXPORT` | 服务端 MinIO 代理流式下载 + `ARCHIVE_DOWNLOAD` 审计 |

**登录审计写入修复（`server/auth/login-audit.ts`）**：`status` 改为根据 action 判定——`LOGIN_FAIL` / `LOGIN_LOCKED` / `LOGIN_RATE_LIMITED` / `PASSWORD_RESET_INVALID` 写 `"FAILURE"`，其余写 `"SUCCESS"`。

### 8.4 回收与归档 `/admin/trash`（权限 `SYSTEM_DATA`）

- Tabs：`business`（默认，业务回收站）、`archive`（消息归档）、`msg-recycle`（消息回收）。原 `/admin/messages` 重定向到 `/admin/trash?tab=archive`。
- `business`：
  - 顶部统计徽标条：客户 / 合同 / 附件 / 公告在回收站的数量（由 `GET /api/admin/trash` 响应中的 `counts` 提供）。
  - 筛选栏：类型 Select（全部/客户/合同/附件/公告，无发票/回款假入口）、关键词输入（名称/编号/信用代码/文件名/标题）、删除时间 `RangePicker`、查询/重置。
  - 服务端精确分页列表（跨类型合并排序算法）：
    - 指定单一 `entityType` 时：直接该模型 `count` + `findMany({ skip, take: pageSize, orderBy: [{ deletedAt: "desc" }, { id: "desc" }] })`。
    - `entityType` 为全部时：4 个模型分别 `count` 得 `totals`；每个模型 `findMany({ where, skip: 0, take: skip + pageSize, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], select: ... })`；4 组合并按 `deletedAt` 降序、`id` 降序稳定排序后 `slice(skip, skip + pageSize)`，`total = sum(totals)`。结果 100% 准确不漏记录。
    - 4 类记录字段映射（以 schema 实际列名为准）：`Customer` 用 `name` 与 `code`、`unifiedSocialCreditCode`；`Contract` 用 `title` 与 `contractNo` 及关联 `customer: { select: { id, name, deletedAt } }`；`Attachment` 文件名用 **`originalName`**（映射为 `name`）、另有 `size` / `mimeType` / `uploadedAt`（**Attachment 无 `createdAt`、无 `updatedById` 列**，排序只用 `deletedAt` 与 `id`）与归属 `contract.contractNo`；`Announcement` 用 `title` 与 `publishAt`。统一输出：`id`、`entityType`、`deletedAt`、`name`、`codeLabel`、`statusText`、`parentDeleted`、`deletedBy`、`reason`、`relationNote`。
    - 各实体对应的软删审计 action 精确值（已核对源码）：`Customer` → `CUSTOMER_SOFT_DELETE`、`Contract` → `CONTRACT_SOFT_DELETE`（均由 `soft-delete.ts` 的 `${entity.toUpperCase()}_SOFT_DELETE` 生成）、`Announcement` → `ANNOUNCEMENT_DELETE`（`server/services/message/announcement.ts` 已有）、`Attachment` → **`ATTACHMENT_SOFT_DELETE`**（本次新增补写，见下条）。
    - **附件软删补写审计**：修改 `server/storage/presign.ts` 的 `markAttachmentSoftDeleted` 为接收操作者 `userId` 与可选 `reason`，在同一事务内更新 `deletedAt`、清理 `contractOcrResult`（现有行为保留），并调用 `audit(tx, { actorId: userId, action: "ATTACHMENT_SOFT_DELETE", entity: "Attachment", entityId: attachmentId, before: { originalName }, after: { deleted: true, reason: reason ?? null } })`。MinIO 对象保持保留不删（已核实代码中无物理删 MinIO 的后置 GC，恢复附件时原件仍在可正常下载；OCR 缓存删除后后续按需重新识别）。
    - 删除人 `deletedBy` 与删除原因 `reason` 提取：收集当前页记录的 `entity` 与 `entityId`，一次性查 `OperationLog`（`OR` 各类型 `{ entity, entityId: { in: ids }, action: 对应精确软删 action }`，`orderBy: { at: "desc" }`），按 `${entity}:${entityId}` 取第一条审计；批量查 `actorId` 对应 `User`（`name, employeeNo`）填 `deletedBy`。若无审计记录：`Customer`/`Contract` 回退 `updatedById` 对应用户（最后修改者，备注说明回退），**`Attachment` 不得用 `uploadedById`（上传人）冒充删除人**、`Announcement` 无 `updatedById` 也不回退发布人——统一返回 `null`（前端显示"历史未记录"）。`reason` 从该条审计 `diff.after?.reason` 读取（`audit()` 的 `diff` 结构为 `{ before, after }`）：仅接受非空字符串，且若等于 `"***REDACTED***"` 或 `"<redacted>"`（`audit.ts` 敏感字段脱敏标记）视为 null（前端显示 `—`）。
  - 表格列：类型 Tag（客户蓝/合同绿/附件紫/公告青）、名称与编号（主行名称、副行编号/关联信息）、删除人、删除原因（省略 Tooltip）、删除时间（`DateTimeCell`）、关联/状态提示（如合同"父客户已删"橙 Tag、客户"关联有效合同 N 份"）、操作（`恢复`）。支持当前页行多选 + `批量恢复（N）`按钮。
  - 恢复预检 `POST /api/admin/trash/preflight`（`SYSTEM_DATA.UPDATE`）：
    - 入参支持单条 `{ entityType, id }` 或 `{ items: [...] }`（上限 100），统一返回 `{ results: PreflightItem[] }`。
    - 每项：`{ entityType, id, canRestore, error?, label, conflicts: [{ field, label, currentValue, suggestedValue }], parent?: { entityType, id, label, isDeleted }, requiresParentRestore?: boolean }`。
    - 记录不存在或已恢复 → `canRestore: false, error: "记录不存在或已被恢复"`。
    - `Contract`：`contractNo` 被其它未删合同占用 → 加入 `conflicts`（`suggestedValue` 生成 `原编号-R` 并截断到 **50** 字以内（合同编号 max 50），若仍冲突递增 `-R2` 等直到不冲突）；`customer.deletedAt` 非空 → `parent` 填客户信息且 `requiresParentRestore: true`。
    - `Customer`：`unifiedSocialCreditCode` 非空且被其它未删客户占用 → 加入 `conflicts`（`suggestedValue: ""` 建议留空后补或填新值）。
    - 附件所属合同若已删，在 `relationNote` 中提示"所属合同仍在回收站"，允许恢复附件但不强制父级。
  - 恢复执行 `POST /api/admin/trash/restore`（`SYSTEM_DATA.UPDATE`）：
    - 入参 `{ items: [{ entityType, id, overrides?: { contractNo?: string, unifiedSocialCreditCode?: string }, restoreWithParent?: boolean }] }`（1～100 条）。
    - **执行策略：每条主记录一个独立事务**，串行执行，收集 `succeeded: [{ entityType, id, name }]` 与 `failed: [{ entityType, id, name, reason }]`，返回 `{ succeeded, failed, succeededCount, failedCount }`（HTTP 200，部分失败不抛整体 500）。
    - 单条事务内部步骤：
      1. 事务内重读目标行（必须 `deletedAt != null`）并加行锁防并发重复恢复。
      2. 若父级处于软删（如合同父客户已删）：若 `restoreWithParent` 为 true，在同一事务内先恢复父对象（父对象也有唯一冲突则本条失败回滚并提示父级冲突原因）；若 `restoreWithParent` 不为 true 且该子项属于合同 → 抛业务错误"所属客户也在回收站，请勾选同时恢复所属客户"进入 `failed`（预检已强制提示，后端兜底一致）。
      3. 应用 `overrides`（`contractNo` 非空且 ≤50 字；`unifiedSocialCreditCode` 空串转 `null`，非空复用现有信用代码格式校验且查未删冲突——信用代码在审计中会被脱敏为 `***REDACTED***`，因此预检与冲突校验**全部实时查 DB `Customer.unifiedSocialCreditCode`，不读审计快照**）→ 更新主表 `deletedAt: null`；`updatedById: actor.id` **仅对拥有该列的 `Customer` 和 `Contract` 写入**，`Attachment` 与 `Announcement` 无 `updatedById` 列只更新 `deletedAt`。若改写编号在审计记录 `overrides`（敏感字段由 `audit` 自动脱敏）。
      4. **连带恢复同批软删子项**：合同恢复时，把 `deletedAt` **严格等于主合同原 `deletedAt`** 的 `Attachment`（只更新 `deletedAt: null`）、以及 `status = 'DRAFT'` 的 `Invoice`、与 `status = 'PLANNED'` 的 `Payment`（更新 `deletedAt: null` 与 `updatedById`）恢复；**绝不恢复 `deletedAt` 早于主合同删除时间的子项**（删除前单独删的保持软删）。`diff` 记录 `restoredChildCounts`。客户恢复无需连带（客户软删原本只改 customer 行）。
      5. **保持原状态不变、由既有定时任务自然收敛（自审修正）**：`Contract` 无物化累计开票/回款列（业务进度在查询时实时聚合 `Invoice`/`Payment`，还原 `deletedAt` 后自动纳入统计），因此恢复后**保留原 `status` 不变**（DRAFT 恢复仍为 DRAFT，避免恢复旧草稿瞬间自动发布成生效合同造成意外），也不即时触发 `tryAutoPublish`/`tryAutoClose`；由系统既有的每小时 `contract-auto-publish` / `contract-auto-complete` 定时任务按正常周期自然按规则评估收敛。
      6. 写 `TRASH_RESTORE` 审计（`entity = entityType`、`entityId = id`、`actorId = actor.id`、`before: { deleted: true, deletedAt }`、`after: { deleted: false, restoredChildCounts, overrides, statusPreserved: true }`）。
  - 兼容旧 `POST /api/admin/trash`：入参 `{ entityType, id }` 内部调上述同一恢复事务函数（无 overrides、冲突抛 422 `CONFLICT` 明确提示），成功返回 `{ restored: true, name }` 保持旧返回契约。
- `archive`（消息归档）与 `msg-recycle`（消息回收）：
  - 将现有 `app/(app)/admin/messages/page.tsx` 拆为 `_components/MessageArchiveTab.tsx` 与 `_components/MessageRecycleTab.tsx`（去掉内部 mode Segmented，分别固定 `mode="archive"` 与 `mode="recycle"`），保留现有筛选（接收人下拉、类型中文 StatusTag、月份、关键词）与恢复/移回收件箱/彻底删除/批量接口。
  - 顶部规则概览条数据由 `GET /api/admin/trash/retention-rules`（`SYSTEM_DATA.READ`）返回：`{ archiveAfterReadDays, purgeDeletedAfterDays, purgeNext7DaysCount, overduePurgeCount, archivePendingEstimate }`（基于当前 `SystemConfig` 生效天数计算 `Message` 表对应 count）。
  - `archive` Tab 规则条："已读满 N 天自动归档 · 当前符合归档条件待处理 M 条" + `立即执行归档`按钮（`POST /api/admin/trash/run-maintenance` `{ task: "message-archive" }`，同步返回 `jobRun` 后提示结果并刷新列表与规则条）。若用户同时有 `SYSTEM_CONFIG.UPDATE` 权限，额外显示`调整保留天数`链接跳 `/admin/dictionaries?tab=params`。
  - `msg-recycle` Tab 新增"预计清除时间"列（`deletedAt + purgeDeletedAfterDays 天`，剩余 ≤3 天橙 Tag"即将清除"）与规则条（"未来 7 天内将自动清除 X 条 · 已超期待清理 Y 条"）+ `立即清理超期消息`按钮（`run-maintenance` `task: "message-recycle-purge"`，严格按现有超期 cutoff 逻辑只清已超期数据）。
- **权限收口（消除 `roleCode === "ADMIN"` 硬编码）**：
  - `server/services/admin/trash.ts` 改为 `requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.READ / UPDATE)`，移除 `roleCode` 硬判断和多余 `CUSTOMER.READ` 硬检查。
  - `server/services/message/index.ts` 中**管理员归档/回收专用函数**（`listArchivedMessages`、`restoreArchivedToInbox`、`adminRestoreRecycled`、`adminPurgeRecycled`、`listUsersForFilter` 及对应 batch 管理入口）权限改为 `SYSTEM_DATA`（读 READ、恢复/移回 UPDATE、彻底删除 DELETE）。用户本人消息接口（`restoreMessage`、`softDeleteMessage` 等）权限逻辑**完全不动**。逐一 grep 核对 `roleCode` 判断改全。

**业务删除放宽与预检（客户/合同页面联动改动）**：

- 合同删除预检 `GET /api/contracts/[id]/delete-precheck`（`CONTRACT.DELETE` + `ownerEq(user)`）返回 `{ attachments, draftInvoices, plannedPayments, blocking: [{ label, count }], canDeleteDirectly, canCascadeDelete }`：
  - 可级联子项（均 `deletedAt: null, contractId: id`）：未删附件 `attachments`、`status = "DRAFT"` 的发票 `draftInvoices`、`status = "PLANNED"` 的回款计划 `plannedPayments`。
  - 硬阻碍 `blocking`（存在即不可删除）：除 `DRAFT` 外的所有其它状态发票（按状态中文 label 分组计数，如已开具/审批中/已驳回/已作废/已红冲）+ 除 `PLANNED` 外的所有其它状态回款（已登记/已确认/已对账等资金流水）。规则简单保守：只允许级联清理纯草稿与附件，任何进入过财务流程或税务留痕的票据一律保留。
  - `canDeleteDirectly` = 可级联与硬阻碍全为 0；`canCascadeDelete` = 硬阻碍全为 0 且可级联 > 0。
- 客户删除预检 `GET /api/customers/[id]/delete-precheck`（`CUSTOMER.DELETE` + `ownerEq`）：维持现有"有 ACTIVE 进行中合同禁删"规则，返回 `{ canDelete, blocking, closedContractCount, message }` 供前端提示。
- 软删执行扩展（`soft-delete.ts` / `contract/crud.ts` / `customer/crud.ts`）：
  - `SoftDeleteSpec` 增加可选 `reason?: string` 与 `cascadeInTx?: (tx, deletedAt: Date) => Promise<Record<string, number>>`；audit `after` 写 `{ deleted: true, reason: reason ?? null, ...cascadeStats }`。
  - `softDeleteContract(user, id, options?: { reason?: string; includeAttachments?: boolean; includeDrafts?: boolean })`：在 Serializable 事务内重新统计，有硬阻碍抛 `ENTITY_IMMUTABLE`；无硬阻碍但存在附件未传 `includeAttachments` 或存在草稿/计划未传 `includeDrafts` → 抛 `CONFLICT`（409，`message = "合同下仍有附件或草稿子项，请确认是否一并删除"`，`details = { reason: "CASCADE_REQUIRED", attachments, draftInvoices, plannedPayments }`）。通过校验后主表与级联子项使用**同一个 `deletedAt` 变量**同事务更新：`Contract` 写 `{ deletedAt, updatedById }`，`DRAFT` 的 `Invoice` 与 `PLANNED` 的 `Payment` 写 `{ deletedAt, updatedById }`，`Attachment` **无 `updatedById` 列只写 `{ deletedAt }`**（并同事务删除这些级联附件的 `contractOcrResult` 缓存，与单独软删附件的 `markAttachmentSoftDeleted` 行为一致，审计主合同 `after.cascadedAttachments` 已记录数量，不逐个附件刷审计行）。
  - `DELETE /api/contracts/[id]` 与 `DELETE /api/customers/[id]`：`const body = await req.json().catch(() => ({}))` 安全解析可选 JSON body（`reason` 选填 ≤200 字、合同 `includeAttachments`/`includeDrafts` 选填 boolean），不带 body 的旧调用完全兼容。
  - 前端删除入口（grep 现有调用客户/合同 DELETE 的按钮所在页面统一改造）：点击删除先调 `delete-precheck` → Modal 展示硬阻碍（若有则红字列出且禁用确认按钮）或可级联勾选框（默认勾选）+ 删除原因 TextArea（选填）→ 确认发带 JSON body 的 DELETE；若返回 409 `CASCADE_REQUIRED`（并发新增附件）则重新 precheck 提示确认。

**回收与归档 API 汇总**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/admin/trash` | `SYSTEM_DATA.READ` | 参数 `entityType/keyword/from/to/page/pageSize`，返回 `{ list, total, page, pageSize, counts }` |
| POST | `/api/admin/trash` | `SYSTEM_DATA.UPDATE` | 原单条恢复兼容入口 `{ entityType, id }` → `{ restored, name }` |
| POST | `/api/admin/trash/preflight` | `SYSTEM_DATA.UPDATE` | 恢复前预检（单条或 `{ items }`）→ `{ results }` |
| POST | `/api/admin/trash/restore` | `SYSTEM_DATA.UPDATE` | 批量/带 overrides 恢复 `{ items }` → `{ succeeded, failed, succeededCount, failedCount }` |
| GET | `/api/admin/trash/retention-rules` | `SYSTEM_DATA.READ` | 消息留存天数与待归档/未来7天清除/超期未清统计 |
| POST | `/api/admin/trash/run-maintenance` | `SYSTEM_DATA.UPDATE` | body `{ task: "message-archive" \| "message-recycle-purge" }` → `{ jobRun }` |
| `/api/admin/messages-archive*` | 全部保留原路由与返回 | service 内改 `SYSTEM_DATA` 对应动作 | 读 READ、恢复 UPDATE、彻底删除 DELETE |
| GET | `/api/contracts/[id]/delete-precheck` | `CONTRACT.DELETE` + owner | 合同删除子项预检 |
| GET | `/api/customers/[id]/delete-precheck` | `CUSTOMER.DELETE` + owner | 客户删除预检 |

### 8.5 AI 用量与任务 `/admin/ai-usage`（权限 `AI_USAGE`）

- 路由沿用 `/admin/ai-usage`，权限从 `OPERATION_LOG` 切换到 `AI_USAGE`。
- Tabs：`overview`（默认，用量看板）、`tasks`（任务队列）、`policy`（AI 策略）。
- `overview`：
  - 筛选栏：时间预设（今天/近7天/近30天/本月[默认]/上月/近6个月/近1年/自定义 RangePicker）、功能场景 `feature` Select（中文 label）、操作人 `userKeyword`（姓名/工号）、状态（成功/失败）、缓存命中（全部/命中/未命中）、反馈（全部/有帮助/不准确）。"重置"恢复默认本月。
  - 预算进度区（顶部通栏，始终按自然月口径并标注"本月自然月累计"）：`Progress` 进度条显示本月已用成本 / 预算（未设预算显示已用成本并标注"未设置预算上限"），按 `warnPercent` 与 100% 变色；右侧 Tag 显示模式（`仅告警`蓝 / `硬拦截`橙）与本月拦截次数。当 `percent >= warnPercent`（或未设预算不告警）上方显示黄色（<100%）/红色（≥100%）`Alert` 横幅。
  - 6 个汇总统计卡：保留现有字段（总调用、缓存命中率、Token 合计、估算成本 USD、失败数/率、平均耗时），来自接口 `summary`（已含日聚合合并，跨年准确）。
  - 趋势图区：标题"用量与成本趋势" + 指标 Segmented（`估算成本(USD)` 默认 / `调用次数` / `Token 量`）+ `@ant-design/charts` 的 `Column` 柱状图渲染 `trend`（`autoFit`、固定高度 280px、日期跨度大时横轴 label 自动抽样）。数据为空时显示 `Empty` 而不是空画布报错。
  - 成本分摊表：Segmented 切换 `按功能场景`（`byFeature`）/ `按操作人`（`byUser`）/ `按模型`（`byModel`），紧凑 `Table` 展示维度名、调用次数、成功率、缓存命中率、Token 合计、估算成本 USD、成本占比（百分比 + 细 Progress）、平均耗时、反馈（有帮助/不准确）。点击行`筛选明细`把下方明细表筛选到该维度并滚动定位。
  - 调用明细 `ProTable`：
    - `partialDetailNote` 非空时表格上方显示黄色提示 Alert。
    - 列保留现有信息并优化可读性（失败原因悬停 Tooltip）；工具栏`导出明细`按钮（`AI_USAGE.EXPORT` 显示）调导出接口下载 xlsx。
    - 点击行打开**明细详情 Drawer**：展示 `requestId`、`promptVersion`、`model` 与 `requestedModel`、`promptCacheHitTokens` / `promptCacheMissTokens` / `reasoningTokens` / `billedPages`、`latencyMs`、完整可复制 `errorMessage`、`feedback` 与 `feedbackAt`；若接口在行数据附带 `task` 摘要（后端按本页 `usageLogId` 批量查 `AiTask` 关联）则显示任务状态 Tag、`stage`、跳"任务队列"链接与关联合同链接（`/contracts/[id]`）。
- `tasks`（任务队列）：
  - 顶部 6 个可点击统计卡：立即待跑 `pendingNow`、退避待重试 `pendingRetry`、执行中 `running`、疑似悬挂 `stalled`、今日成功 `succeededToday`、今日失败 `failedToday`；点击卡片把对应筛选设入表格（`stalled` 作为特殊 `status` 值传给后端转换 where）。
  - 工具栏：`立即唤醒队列处理`（`AI_USAGE.UPDATE` 显示，Popconfirm 说明将在服务端立即领取处理可运行任务、最多同步等待约 20 秒 → 调 `POST /api/admin/ai-tasks/wake` → 提示本次启动数并刷新）。
  - 筛选：类型（全部/合同预填/合同研判）、状态（含"疑似悬挂"）、发起人关键词、合同/关键词、创建时间范围。
  - 表格列：类型中文 Tag、状态 + `stage`、发起人（姓名/工号）、关联对象（合同号链接 `/contracts/[id]` 或附件说明）、尝试次数 `attemptCount/maxAttempts`、下次运行 `runAfter`（`DateTimeCell`，退避中显示"待自动重试"）、耗时、错误信息（`errorCode` + `errorMessage` 省略 Tooltip）、创建时间、操作（`重试` 仅 `status === "FAILED"` 且有 `AI_USAGE.UPDATE` 时显示，Popconfirm → retry → 提示"已重新加入队列"并刷新）。
  - 自动刷新：存在 `running > 0` 或 `pendingNow > 0` 时每 4 秒刷新一次，稳定后停止。
- `policy`（AI 策略）：
  - 数据源 `GET /api/system/config?scope=ai`（`AI_USAGE.READ`），写调 `PUT /api/system/config` 与 `reset`（服务端卡 `AI_USAGE.UPDATE`）。
  - 用 `Divider` 标题分 5 小节（不用嵌套卡片）：
    1. **功能开关**（`ai.enabled`、`ai.prefillEnabled`、`ai.reviewEnabled`）：Switch + 来源 Tag；`Alert type="info"` 说明："此处开关保存在数据库，优先生效。点击『恢复默认』将删除数据库覆盖值，重新回退到 `.env` 中的 `DEEPSEEK_*` 环境变量（未设置 env 则回退系统默认开启）"。
    2. **每小时调用限额**（`ai.prefillHourlyLimit`、`ai.reviewHourlyLimit`）：InputNumber 1～1000。
    3. **模型 Token 单价**（`ai.modelPricesUsdPer1M`）：可编辑行表格（模型名 Key、缓存命中价、未命中输入价、输出价，单位 USD / 1M tokens，InputNumber 精度 6 位、min 0），支持添加自定义模型行与移除自定义行（内置默认模型行不可删只可改价）；底部 `恢复内置官方刊例价`（reset 该 key）。另含 `ai.ocrPriceUsdPerPage`（USD/页）输入。
    4. **月度预算与超预算策略**（`ai.monthlyBudgetUsd`、`ai.budgetMode`、`ai.budgetWarnPercent`）：预算 InputNumber（可清空为 `null` 表示不限）+ Radio（`WARN 仅告警（推荐）` / `BLOCK 硬拦截`）+ 预警比例 InputNumber（50～100）。选 `BLOCK` 但预算未填 >0 时前端红字提示并禁止提交。展示实时本月预算使用进度摘要。
    5. **用量明细留存**（`ai.usageDetailRetentionDays`）：InputNumber 30～730 天，说明"超期明细先按天汇总写入长期日统计表（保留 5 年）再删除，历史趋势与分摊不受影响，由每日维护任务自动执行"。
  - 底部操作条：`保存全部修改`（收集 dirty keys 弹 diff 确认 Modal 后一次提交 `PUT /api/system/config`）；若用户有 `OPERATION_LOG.READ` 权限显示链接`查看预算预警审计记录`跳 `/admin/operation-logs?tab=logs&action=AI_BUDGET_WARNING`。

**AI API 汇总**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/admin/ai-usage` | `AI_USAGE.READ` | 返回 `{ list, total, summary, trend, byFeature, byUser, byModel, budget, partialDetailNote }`（明细行附关联 `task` 摘要） |
| GET | `/api/admin/ai-usage/export` | `AI_USAGE.EXPORT` | 当前筛选导出 xlsx |
| GET | `/api/admin/ai-tasks` | `AI_USAGE.READ` | `AiTask` 分页（不返回大 JSON）+ `counts`；`status` 支持特殊值 `"STALLED"` |
| POST | `/api/admin/ai-tasks/[id]/retry` | `AI_USAGE.UPDATE` | 乐观锁原地重置 FAILED 任务为 PENDING（attemptCount 归零）+ kick worker → `{ taskId, status }` |
| POST | `/api/admin/ai-tasks/wake` | `AI_USAGE.UPDATE` | 调 `drainAiTasks` 唤醒队列 → `{ started }` |
| `/api/system/config?scope=ai`（GET/PUT/reset） | 按 `AI_USAGE` 权限 | AI 策略读取与写入 |

### 8.6 更新日志 `/releases`（移入头像下拉，全员 `APP_RELEASE.READ`）

- **原则**：尊重仓库既定架构决策（AGENTS.md："手工发布入口已移除，写入唯一路径是 `publish.ts`"），**不恢复**手工新建、编辑标题/正文、软删版本的写接口；管理端增强严格限定在**只读阅读统计**。
- 页面体验与 bug 修复：
  - **修复未读永不减少 bug**：原页面只读未读数、展开详情从不调 read 接口。重做后：
    - 展开某条更新（`toggle` 展开时）若未读，调用 `POST /api/app-releases/[id]/read`（已核实为 POST）标记已读，成功后本地更新已读状态并 `mutate("/api/app-releases/latest")` 同步刷新头像下拉角标与页面顶部未读提示。
    - 顶部增加`全部标为已读`按钮（`unreadCount > 0` 时可用）→ `POST /api/app-releases/read-all` → 成功后 `mutate` 刷新计数。
  - 顶部工具条：当前运行版本 `Tag`（当前版本对应项高亮"当前版本"徽标，主版本段规范化去 `v` 后比较）；`仅看重要更新` Switch；关键词输入（搜版本号/标题/概要）。
  - 服务端 `/api/app-releases` GET 扩展可选 `keyword`（`version`/`title`/`summary` insensitive）与 `importantOnly`（`"true"` 时 `important: true`），保持原分页返回结构。
  - 卡片展示 `version`、`title`、`important` 红标、`publishedAt`、`summary`；展开用现有白名单 Markdown 渲染展示 `content`（保持现有安全渲染方式），底部小字显示来源（`GIT_COMMITS` 显示"自动同步自代码提交"及 `gitCommitCount`、`gitFrom`～`gitTo` 前 7 位短 sha）。
- 只读阅读统计（仅对有 `APP_RELEASE.UPDATE` 权限的用户显示）：
  - 每条卡片或"阅读统计"视图显示 `已读 X/Y` 标签（后端列表接口对有 `APP_RELEASE.UPDATE` 的用户附带 `readCount` 字段，或 Drawer 点开再查——采用点开再查减少列表接口开销，但提供汇总视图时可一并 groupBy 返回）。
  - 点击打开 Drawer 调 `GET /api/app-releases/[id]/read-stats`：顶部显示应读人数、已读、未读与已读率 Progress；下方 Tabs 显示"未读名单（姓名/工号/角色）"与"已读名单（姓名/工号/首次阅读时间）"。统计对象：`status='ACTIVE' AND deletedAt=null AND isSystem=false` 的用户。数据只读。

**更新日志 API 表**：

| Method | Path | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/app-releases` | `APP_RELEASE.READ` | 扩展可选 `keyword`、`importantOnly` 筛选，分页结构不变 |
| GET | `/api/app-releases/latest` | 原逻辑不变 | `totalPublished, totalRead` 结构不变 |
| POST | `/api/app-releases/[id]/read` | 原逻辑不变 | 复用 `markReleaseRead`（upsert 幂等，首次 readAt 不变） |
| POST | `/api/app-releases/read-all` | `APP_RELEASE.READ` | 差集批量 `createMany({ skipDuplicates: true })` 写入未读版本已读记录（不改首次 readAt）→ `{ markedCount }` |
| GET | `/api/app-releases/[id]/read-stats` | `APP_RELEASE.UPDATE` | 只读统计 `{ totalUsers, readCount, unreadCount, readRate, readers, nonReaders }` |

说明：`app/api/app-releases/read-all/route.ts` 静态段优先级高于动态段 `[id]`，Next.js 路由不会冲突。

---

## 9. 错误处理、安全与回退边界

1. **统一响应与错误码**：
   - 复用 `ApiError`（第 4 参 `details` 由 `err(e)` 透传）与 `ok`；Zod 错误由 `err()` 统一转 400 `VALIDATION_FAILED`。
   - 新增 `ERROR_CODES.AI_BUDGET_EXCEEDED = "AI_BUDGET_EXCEEDED"` 及 `ERROR_MESSAGES` 文案"本月 AI 预算已达上限"。其余复用 `VALIDATION_FAILED` / `FORBIDDEN` / `NOT_FOUND` / `CONFLICT` / `ENTITY_IMMUTABLE`。
   - 前端错误统一展示 `e.message`（后端中文业务提示），未知异常兜底"操作失败，请稍后重试"。
2. **并发与冲突处理**：
   - `JobRun` 同任务防并发：部分唯一索引 `WHERE status = 'RUNNING'` 为最终防线，捕获 `P2002` 转 409"该任务正在执行中"（手动）或跳过（cron）；前端按钮 loading 禁用双保险。
   - 僵死 `RUNNING` 回收：进程崩溃留下的超时 `RUNNING` 记录在 `executeJob` 和 `GET /api/system/jobs` 查询前自动标记为 `TIMEOUT` 释放索引，不永久卡死任务。
   - 回收恢复：每条独立事务 + 行锁防双击重复恢复；`overrides` 后仍撞 `P2002` 在单条事务 catch 中转为中文冲突原因写入 `failed` 列表，不影响其它记录。
3. **财务与数据安全底线**：
   - 客户/合同/发票/回款/附件/公告均**不提供物理删除按钮**（消息回收记录沿用现有 `adminPurgeRecycled` 与超期自动 purge）。附件在回收站只提供恢复，MinIO 原件与附件行保留，不做不可逆附件硬删。
   - 日志清理严格"上传 MinIO + HeadObject 校验大小 → 写 `ArchiveBatch` → 只按已导出确切 id 列表分 5000 块 `deleteMany` → 写清理审计"，任何前置步骤失败不删任何 DB 行。
   - AI 明细清理严格"按天事务内重算日聚合并落库 → 删该日明细"，30 天一小批事务，重跑幂等不重复累计。
4. **权限与信息安全**：
   - 所有新 service 写操作调 `requirePermission`（或 `requireDictManage`）基于 DB 权限真源。
   - 移除本次范围内 `roleCode !== "ADMIN"` 硬编码（含消息归档管理 service）；非本次范围（如 `/admin/users` 员工管理）原有逻辑不动，不扩大改动面。
   - 权限矩阵序列化遍历 `byRes` 全量 key 根治丢权限 bug；角色保存经 `lib/validators/role.ts`（已基于 `Object.values(RESOURCE)` 派生）。
   - 参数表不存任何密钥（API Key、Webhook、数据库密码、CRON_SECRET 留在 `.env`）；参数值严格 Zod 范围与跨字段约束校验。
   - Excel 导入限制 `.xlsx`、2MB、2000 行，服务端 commit 全量重校验，防恶意文件与前端篡改。
   - 审计下载走 Next 服务端代理（不外泄内网 MinIO 地址）并记下载审计；AI 任务列表不返回合同原文结果大 JSON。
5. **兼容回退**：
   - 所有在线参数支持"恢复默认"（删 DB 覆盖行）即时回退原 env/代码行为；AI 硬拦截误开可秒级切回 `WARN`。
   - 旧路由 `/admin/messages` 重定向保留书签兼容；旧 API `/api/admin/trash` POST、`/api/dictionaries*` 写路由、`/api/admin/messages-archive*` 保持路径可用。
   - 服务器 `/etc/cron.d/qt-jobs` 无需修改；`audit-cleanup.sh` 内部改为 curl 调应用归档接口，输出仍写 `/var/log/qt-cron.log` 兼容现有 `cron-healthcheck.sh`（已核实该脚本只检查 `qt-cron.log` 最近 2 小时写入 mtime 和端口/PG/crond 状态，不 grep `run-all` 响应字段）。

---

## 10. 测试策略

遵循 Vitest（`tests/unit/`、`tests/api/`）与 Playwright（`tests/e2e/`）。新 Vitest 文件 `<feature>.test.ts`，E2E 文件 `NN-<flow>.spec.ts`（编号接现有最大值顺延）。

### 10.1 单元测试（`tests/unit/`）

- **参数引擎**（mock prisma 的 `systemConfig`）：三级回退 DB > env > 默认；非法 DB 值回退默认；Zod 边界（日志年限 2/11 拒绝、3/10 通过；预警比例 49/101 拒绝；daysList 越界拒绝）；跨字段规则（`BLOCK` 无正预算拒绝，`WARN` 无预算允许）；缓存 TTL 内不重复查库、写入后立即生效、`reset` 后回退 env/默认；无权限 key 混入 patch 时整体拒绝且未调用写库。
- **权限与矩阵**：`ROLE_PERMISSIONS.ADMIN` 含新 4 资源且 `SYSTEM_CONFIG`/`AI_USAGE` 含 `EXPORT`，非 ADMIN 静态角色不含新资源；矩阵序列化纯函数输入含 `RECONCILIATION` 或未知 resource 时保留不丢。
- **字典 Registry 与 label**：17 个类目分组严格 5/10/2；5 个可维护类目均有合法 `binding`；label 解析优先级"字典（含停用）→ 静态 map → code"；停用项被编辑旧合同（未改值）允许保存、改选已停用值拒绝。
- **字典导入校验**：空行跳过、超 2000 行拒绝、code/label 复用 `dictCreateSchema` 规则、文件内重复 code、`createOnly` 遇已有 code 报错、`upsertLabel` 已有 code 变 update 且 `beforeLabel` 正确；混入错误行时 commit 拒绝整批。
- **日志安全与 where**：`writeLoginAudit` 对 4 个失败类 action 写 `FAILURE`、其余写 `SUCCESS`；`buildOperationLogWhere` 对 `requestId`/`preset`/`dictCategory` 生成正确 where；年限 cutoff 东八区日界跨年计算正确。
- **任务调度逻辑**：`minIntervalHours` 节流与 `nextEligibleAt` 计算（不足跳过、满间隔执行、`force: true` 跳过节流）；超时 `RUNNING` 判 `TIMEOUT` 边界；返回 `error` 映射 `PARTIAL`、抛异常映射 `FAILED`。
- **AI 日聚合与预算**：东八区日界切分（UTC 16:00 为次日 0 点边界）；已覆盖日不重复查明细、未覆盖日只查明细的日期集合正确；平均耗时无除零；预算 `WARN` 不拦截、`BLOCK` 超限抛 `AI_BUDGET_EXCEEDED` 且只记一条失败日志，`task-runner` `errorInfo` 对 `AI_BUDGET_EXCEEDED` 判 `retryable: false`。

### 10.2 API / 集成测试（`tests/api/`，沿用现有测试基建）

先查看 `tests/api/` 现有 setup（mock session 方式、真实 PG 或 mock prisma 惯例），沿用同一基建：

- **权限矩阵集成**：SALES 默认访问 5 个新菜单核心 API 均 403；给 OPS 授 `SYSTEM_CONFIG.READ` 后能读配置/字典管理查询，写配置 403；补授 `SYSTEM_CONFIG.UPDATE` 后能写且审计落表。给非 ADMIN 授 `SYSTEM_DATA` 后可访问回收站/消息归档，无 `SYSTEM_DATA.DELETE` 时彻底删消息 403（验证已去除 `roleCode==='ADMIN'` 硬编码）。测试后恢复角色权限快照并清权限缓存。
- **Schema 权限验证（本地 docker PG 验证 + SQL 断言）**：4 张新表存在且执行 `SET ROLE qt_app` 后可 insert/select/update/delete（验证 `GRANT` 无 42501）；`JobRun` 部分唯一索引阻止两条同 jobName `RUNNING` 但允许多条终态；`Customer.unifiedSocialCreditCode` 允许一条软删一条未删同值共存。
- **回收与删除/恢复闭环集成**：合同仅带附件直接删返回 409 `CASCADE_REQUIRED`；带 `includeAttachments: true` 删除成功且合同与附件 `deletedAt` 相等、审计含 `reason`；合同有非草稿发票/回款即使传 include 也 `ENTITY_IMMUTABLE` 拒绝；合同号被占用时预检返回冲突与建议值、`overrides` 恢复成功；连带恢复只恢复同 `deletedAt` 子项、更早单独删的子项仍软删；父客户已删未勾选 `restoreWithParent` 不能恢复、勾选后同事务一起恢复；客户软删后可用原信用代码新建、恢复旧客户信用代码冲突进 `failed`；批量恢复混合结果正确。
- **日志归档集成（mock S3 client `send` 或 `minio.ts` 客户端）**：`PutObject` 失败或 `HeadObject` 大小不符 → DB 日志一条不删、`ArchiveBatch` 不新增；上传成功 → 仅超期已导出 id 被删、新日志保留、`ArchiveBatch` 与 SHA-256 正确、有 `AUDIT_LOG_ARCHIVE` 审计；下载无 `OPERATION_LOG.EXPORT` 403、有权限返回 gzip 字节并记下载审计。
- **AI 集成**：`ai-maintenance` 清理超期明细前落 `AiUsageDailyStat` 且合计一致、重跑不重复；看板"已聚合日 + 未聚合当日"汇总与趋势精确不重复；预算 `BLOCK` 超限时缓存未命中上游调用不被发起、只写 1 条 `AI_BUDGET_EXCEEDED` 日志，切回 `WARN` 立即恢复；失败 `AiTask` 重试原地重置为 PENDING（`attemptCount=0`、错误字段清空、`dedupeKey` 非空唯一）、并发重复提交只有一个成功、不受业务入队 `userActive` 上限误拦、非 FAILED 重试 400。
- **参数消费集成**：改 `contract.expireRemindDays` 后 `contractExpiringJob` 按新档位扫描；改 `message.archiveAfterReadDays` 后归档任务按新阈值；改 `ai.prefillHourlyLimit` 后限额生效值改变；改 `ai.usageDetailRetentionDays` 后维护任务按新保留期。
- **更新日志集成**：`read-all` 后当前用户 `totalRead === totalPublished` 且幂等；`read-stats` 对有 `APP_RELEASE.UPDATE` 用户排除停用/软删/系统用户计数正确，无权限 403；`keyword` 与 `importantOnly` 筛选正确。

### 10.3 E2E（`tests/e2e/`）

- 新增 E2E（编号顺延，如 `32-system-redesign.spec.ts`）：
  1. **管理员菜单与导航**：登录 ADMIN → 侧栏【系统】展开恰为 5 个新子菜单（顺序正确，无"消息归档"和"更新日志"）；头像下拉有"更新日志"且点击进入 `/releases`（面包屑为更新日志，不含"系统管理"）；访问 `/admin` 跳 `/admin/system`；访问 `/admin/messages` 落到 `/admin/trash?tab=archive`。
  2. **更新日志已读闭环**：`/releases` 展开未读项或点"全部标为已读"后顶部未读为 0，刷新后仍为 0，头像下拉角标同步消失（用测试管理员账号并记录/恢复基线）。
  3. **系统概览与手动任务**：进入系统概览 → 健康卡与任务表渲染 → 选一个安全无副作用任务手动执行 → 看到结果反馈与状态更新 → 切到运行记录 Tab 能看到该记录。
  4. **字典与参数**：左侧三组齐全且跟进方式在归档组只读 → 新建随机 code 测试字典项（测后停用清理，因字典不允许硬删）→ 引用数列存在；业务参数 Tab 修改提醒天数保存成功再恢复默认成功。
  5. **回收与归档**：三个 Tab 切换且 URL `?tab=` 同步；类型筛选只有客户/合同/附件/公告。
  6. **审计日志**：三个 Tab 可切换；安全审计统计卡与锁定账号表加载；留存治理年限 InputNumber 最小 3 限制生效。
  7. **AI 用量与任务**：三个 Tab 切换渲染，桌面趋势图渲染非空、任务队列加载、AI 策略开关与预算模式控件可见。
  8. **角色授权与移动端**：SALES 默认侧栏无【系统】；给 OPS 授 `AI_USAGE.READ` 后 OPS 能看到【系统】下仅"AI 用量与任务"且可正常打开，未授权菜单/API 仍拦截（测试后恢复权限）。`ipad-portrait` 与 `iphone-13` project 下核心新页面无页面级横向溢出（`scrollWidth <= innerWidth + 1`）、关键标题与操作按钮可见可达。
- **既有测试回归修复**：全局 grep `tests/` 中引用旧菜单（`/admin/messages` 侧栏入口、`系统管理`面包屑、`/admin` 跳 `/admin/users`、回收站发票/回款选项）的断言更新为新预期；权限矩阵行数断言同步更新。不删测试回避问题。
- **闭环验证命令**：每批次跑 `npm run typecheck` + `npm run lint` + `npm test`；收束发版前加跑受影响/新增 E2E 与生产构建冒烟（`SKIP_ENV_VALIDATION=1 npm run build`）。

---

## 11. 实施批次规划（S1 统一蓝图，内部 6 批）

每批内测试与实现同步推进，批末跑 `typecheck + lint + vitest` 验证；session 内中间 commit 不各自 bump 版本、不中途部署，收束时统一发一版。

1. **Batch 1｜权限、数据迁移与任务/参数底座**
   - 新增 4 个 `RESOURCE`、静态 ADMIN 矩阵对齐、`permission-matrix.tsx` 补全与序列化根治、`role.ts` 权限缓存即时失效核查。
   - `prisma/schema.prisma` 4 新模型 + `OperationLog` 复合索引 + `Customer.unifiedSocialCreditCode` 去 `@unique`；新迁移 SQL（建表 + `GRANT ... TO qt_app` + 部分唯一索引 + Role JSONB 幂等迁移 + LOGIN_FAIL 历史订正 + 客户信用代码部分唯一索引）本地应用验证。
   - 参数引擎（`CONFIG_SPECS` 全部定义 + `config.ts` 读写/缓存/重置/审计）与单测。
   - `JobRun` 执行器 `executeJob` 与查询、`JOB_REGISTRY`（先注册现有 14 个 job，`audit-log-archive` 在 Batch 5 完整实现后注册进 `inRunAll`）、`runner.ts` 兼容改造、`job-auth.ts` 与 3 个 `/api/jobs/*` 入口统一；相关测试。
2. **Batch 2｜菜单骨架切换与更新日志迁移**
   - `dashboard-shell.tsx` 5 菜单与权限、面包屑、头像下拉更新日志入口（SWR 未读角标）；`/admin` 重定向、`/admin/messages` 重定向。
   - `/admin/system` 路由骨架（权限兜底 ErrorBox，Batch 6 填完整内容，保证菜单不 404）。
   - `/releases` 页增强 + `read-all` / `read-stats` API + 测试；旧菜单相关测试断言同步修复。
3. **Batch 3｜字典与参数重做 + 参数消费点接入**
   - `registry.ts` 与 `domain.ts` 对齐、`view=summary`、`view=labelMap` 与 `useDictLabelMap`、全量 label 替换与停用原值编辑保留规则。
   - 引用计数 `/usages`、批量 `batch-status`、导入导出/模板 preview/commit、变更记录与 `dictCategory` 过滤。
   - 前端 `/admin/dictionaries` 重写（`dict` + `params` Tab）。
   - 全部 `scope=system` 参数接入真实消费点并逐项写生效测试。
4. **Batch 4｜回收与归档重做**
   - 客户信用代码显式查重（未删范围）；`soft-delete` 支持 `reason` 与 `cascadeInTx`；合同/客户删除预检 API 与前端删除弹窗升级；合同级联软删。
   - `trash.ts` 4 实体精确分页、删除人/原因、批量 `preflight`、事务恢复（overrides、`restoreWithParent`、同 `deletedAt` 子项连带、状态重算 best-effort）与批量 `restore`；保留兼容 POST。
   - 消息管理 service 权限改 `SYSTEM_DATA`；`retention-rules` 与 `run-maintenance`；前端 `/admin/trash` 三 Tab。
5. **Batch 5｜审计日志与安全留存治理**
   - `login-audit.ts` 失败类写 `FAILURE`（历史数据已在 Batch 1 迁移订正）；`buildOperationLogWhere` 扩展；安全审计聚合与解锁 API。
   - `archive.ts` 归档清理（MinIO 校验后按 id 分批删）+ `ArchiveBatch` 查询与代理下载；`audit-log-archive` 注册任务正式注册 `inRunAll: true`。
   - `audit-cleanup.sh` 改 curl 包装、`ops/qt-jobs.cron` 注释与 `cron-healthcheck.sh` 核查。
   - 前端 `/admin/operation-logs` 三 Tab 与 `OperationLogDrawer` 联动增强。
6. **Batch 6｜系统概览、AI 用量与任务 + 收束发版**
   - 健康探针 + `backup.sh` `last-backup.json` 扩展 + 系统概览完整前端。
   - `ai-maintenance` 日聚合同事务清理、`usage.ts` 合并看板与导出、`pricing.ts` 单价配置化、`orchestrator.ts` 开关/限额配置化、`budget.ts` 预算与 `client.ts`/`task-runner.ts` 挂钩、`admin-tasks.ts` 队列管理 API；前端 `/admin/ai-usage` 三 Tab 重做。
   - 全量验证（typecheck + lint + vitest + 新增/受影响 E2E 三端 + `SKIP_ENV_VALIDATION=1 npm run build`）；文档、CHANGELOG、版本 bump、push 与生产部署（见第 12 节）。

---

## 12. 发布与部署闭环（遵循仓库 AGENTS.md）

1. **文档同步**：
   - 运行 `npm run changelog:draft` 辅助生成草稿，人工润色为面向业务的标题与概述（系统菜单 5 模块重构、参数在线免重启调整、定时任务与系统健康可视、回收站安全恢复与信用代码释放、字典引用保护与导入导出、登录安全审计与日志归档备份、AI 预算与日聚合长周期统计），写入 `CHANGELOG.md` 顶部并标注 DB schema 变更。
   - 更新 `README.md` 三处版本标识：顶部 release badge（约第 9 行 `release-v0.29.0` → `release-v0.30.0`）、开头"当前版本"引用行（约第 14 行 `当前版本: v0.29.0` → `v0.30.0` 与日期）、最近更新小节顶部（约第 405 行前插入 `### v0.30.0(2026-12-30)` 新版本说明；注：日期按实际发版日填，约第 387 行历史"基线刷新于 v0.28.3(2026-12-17)"为历史质量基线记录保持不动）；同步把 `AGENTS.md` 中"当前 base 与 README 同步在 `0.28.3`"的旧数字更新为 `0.30.0`（原文 0.28.3 已与 README 0.29.0 脱节，一并修正）。
   - 更新受影响文档：`docs/ops/` 中备份状态文件与日志归档说明（年限改在系统页面配置、清理先归档 MinIO、服务器 `/etc/cron.d/qt-jobs` 无需手工替换）、权限/字典相关文档，以及 `docs/architecture/DESIGN-v3.md` 中 `/admin` 路由清单的最小必要同步。
2. **版本与提交**：`npm version minor`（自动产出 `0.30.0`、release commit 与 tag `v0.30.0`，不手改 `package.json` version）。
3. **推送与生产部署**：`git push`（含 tag），本地执行 `./scripts/prod/remote-deploy.sh`（远端 tmux 跑 `deploy.sh`：native build → compose PG/MinIO → `prisma migrate deploy` → `release:publish` 自动写 `v0.30.0` 更新日志 → `systemctl restart qt-app.service` → smoke → cron 健康检查）。轮询远端部署结果直到完成。
4. **线上验证清单**：
   - 页面版本号 chip 显示 `0.30.0+<sha>.<MMDD>`；头像下拉可见 `v0.30.0` 更新日志且普通员工可正常打开。
   - ADMIN 打开 5 个新子菜单加载正常；系统概览 DB/MinIO 探针正常、手动触发一个轻量任务能看到 `JobRun` 落库。
   - 非 ADMIN 员工侧栏无【系统】（未被授权时），业务表单行业/服务类型下拉正常显示中文 label。
   - 迁移应用成功无 `qt_app` 42501 权限报错；下一个整点后 `JobRun` 出现新的 `CRON` 触发记录，确认线上 cron 链路正常。
