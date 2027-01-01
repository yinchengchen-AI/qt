# Prisma Migrations 说明与完整索引

> 本目录下的 `migration.sql` 是生产与测试数据库 schema 演进的历史合同。**已合并到 main 的迁移目录不可删除、重命名或修改 SQL**（详见 [AGENTS.md](../../AGENTS.md) 与 [数据库引导与迁移恢复](../../docs/ops/db-bootstrap.md)）。改动只能通过新增迁移目录完成。
> 本 README 是人类可读索引与规则速查，不替代 SQL 原文；表中的“SQL 涉及对象”由脚本从各 `migration.sql` 去掉注释后机械抽取（含 DML 标 `(DML)`），动态 `EXECUTE` SQL 或 JSON 权限合并细节请直接打开原 SQL 核对。

## 1. 不可变与演进规则

- **禁改历史文件**：已合并迁移改一个字节都会改变 checksum，导致其他环境 `prisma migrate deploy` 校验失败或报 drift。删字段/删表/补权限/补索引用新迁移（`ALTER TABLE ... DROP COLUMN` / `DROP TABLE` / 幂等 `GRANT` / `CREATE INDEX`）。
- **新目录排序必须在最后**：目录名按字符串字典序执行。新迁移使用大于当前最大目录前缀的时间戳（如 `YYYYMMDDHHMM_<name>`，同批次多个目录保持字典序递增），排在当前最后目录之后；不要把新迁移命名成插到历史中间的日期——下表序号也才会保持追加稳定。
- **表级 GRANT 给 `qt_app`（强制）**：`qt_app` 的 `BYPASSRLS` 只旁路 RLS，不旁路表级权限。`DunningNote`（#32 建表、#33 补授权）和 `MessageArchive`（#44 建表、#66 补授权）都出过生产/任务 `42501 permission denied` 事故。所有 `CREATE TABLE` 迁移末尾必须加幂等授权，推荐带角色存在保护（兼容无 `qt_app` 的临时 dev 实例）：

```sql
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "NewTable" TO qt_app;
  END IF;
END $$;
```

  若使用了 PostgreSQL 自增 `SEQUENCE`（本项目多为应用 cuid 主键，通常无独立序列），还需给序列相应 `USAGE`/`SELECT` 权限。漏授权回填用新迁移，不改旧文件。

- **PG 原生 enum 变更**：`MessageType` 在 Prisma schema 中是原生 `enum`（同时映射到 PG `"MessageType"` enum），迁移用 `ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS '...';`；改完同步 `lib/types/enums.ts#MESSAGE_TYPE`、`server/events/bus.ts` 类型映射与前端标签。其他列在 schema 中常声明为 `String` 但数据库底层可能是原生 enum 或带 CHECK——改列类型/约束前查看原始建表与后续 ALTER SQL，不要只看 `schema.prisma` 的 `String` 推断。
- **owner 权限**：`ALTER TABLE` / `ALTER TYPE` 等 DDL 需要对象 owner。生产运行连接 `DATABASE_URL` 若是 `qt_app`（非 owner），跑迁移必须用 `MIGRATION_DATABASE_URL`（owner `qitai`）覆盖给命令环境 `DATABASE_URL`，否则报 `42501 must be owner of ...`。
- **部分唯一索引与手写 DDL**：Prisma schema 表达不了的部分索引、RLS policy、PG enum 顺序与复杂约束以 SQL 为准（例如合同 `contractNo`、客户非空 `unifiedSocialCreditCode` 都是 `WHERE deletedAt IS NULL` 的部分唯一索引）。schema 里不要把它们误加回全表 `@unique`。
- **历史迁移不全是纯 DDL**：早期多个迁移含数据回填、`UPDATE`、权限 JSONB 合并，#43 甚至物理删除了重复的历史 `Message` 行以建立唯一索引。不要脱离 Prisma 迁移跟踪在业务库手工重放历史 SQL。
- **迁移 PR 内合并节奏**：同一未合并 PR 中的多个 WIP 迁移可在合入 main 前 squash 成一条语义清晰的新迁移；**合入 main 后绝不回头合并或改写**。

## 2. 全新数据库引导（必读）

全新空库直接跑裸 `npm run prisma:deploy`（`prisma migrate deploy`）必失败。原因与统一解法：

1. **先建 `qt_app` 角色**：`20260704`（#33）与 `20260711`（#40）含无 `pg_roles` 保护的 `GRANT ... TO qt_app`，缺角色报 `42704`。CI/纯授权占位用 `DO` 块幂等建 `CREATE ROLE qt_app BYPASSRLS NOLOGIN`；若角色同时充当生产 `DATABASE_URL` 登录账号则必须改为 `LOGIN` 并设密码。
2. **统一用包装脚本**：`bash scripts/shared/migrate-deploy.sh`（CI、`dev:setup` 都用它；内部调用 `pnpm exec prisma`，机器需有 pnpm）。它只对精确匹配的已知 fresh 时序缺口自动处理（循环上限 6 轮），其他失败原样报错退出，绝不瞎 `resolve`：

   - **`20260630_message_type_enum_index`（下表 #29）**：裸 `CREATE TYPE "MessageType"` 撞 #24 预建的 12 值 enum（`42710`）→ `resolve --applied` + 补 `Message.type` 列类型转换与复合索引 DDL，再续跑。
   - **`20260817_reconciliation_fixes`（下表 #47）**：按字典序早于 `20260820_bank_reconciliation` 建表，改 `BankTransaction` 时报 `42P01 relation does not exist` → 先补 4 个幂等 enum 值再 `resolve --applied`，后续建表后由脚本幂等补 `paymentPrevStatus` 列。
   - **`202612311304_reconciliation_hardening`（下表 #71）的 `paymentPrevStatus` 前置缺口**：因 `20260817` 被 `resolve --applied` 跳过，下一轮 `prisma migrate deploy` 单次调用从 `20260820` 建表直接执行到 `1304`（其 CTE `UPDATE` 引用 `"paymentPrevStatus"`），早于循环末尾补列而报 `42703` 并中止事务 → 脚本在 `prisma migrate deploy` 失败后的处理分支（含首次失败和重跑遇到已有 failed `1304` 行报 P3009 两种情况）严格检查数据库真实状态：仅当 `_prisma_migrations` 中 `1304` 为 `finished_at IS NULL AND rolled_back_at IS NULL` 且 `BankTransaction` 表存在但 `paymentPrevStatus` 列不存在时，先幂等补该列，再执行 `migrate resolve --rolled-back 202612311304_reconciliation_hardening`（标回滚、绝不伪装 applied、绝不改已提交 1304 SQL），随后让下一轮 `prisma migrate deploy` 真正重放 `1304` 并记录真实 checksum。若列已存在仍失败则落入未知错误分支原样报错退出。脚本末尾仍保留幂等补列兜底。
   - **`1302` 前置兼容保护（不是迁移 resolve）**：`migrate-deploy.sh` 在迁移循环前、`prod/deploy.sh` 在每次 `prisma migrate deploy` 前，都会先执行纯 SQL 文件 `scripts/shared/pre-migrate-invoice-app.sql`。空库（尚无 `Invoice` 表）或已应用 `1302`（约束已存在）时通过 PL/pgSQL `RETURN` 直接早退跳过（纯 no-op，不使用字面量 `::regclass` 强转避免规划期报错）；仅对未建约束且 `BTRIM(invoiceNo)` 非空重复组，为按 `id` 排序 `rn > 1` 的后序行预填 `APP-<id>`，其余 NULL 行交给 `1302` 原 SQL 回填。事务 `lock_timeout` 10s；脚本失败即中止，绝不修改 `1302` SQL 或 checksum。
   - 包装脚本用 `DATABASE_URL`，生产全新库首跑要显式 `DATABASE_URL="$MIGRATION_DATABASE_URL" bash scripts/shared/migrate-deploy.sh`（机器装 pnpm），详细命令见 [deploy-current.md §7](../../docs/ops/deploy-current.md) 与 [db-bootstrap.md](../../docs/ops/db-bootstrap.md)。

3. **为什么 `scripts/prod/deploy.sh` 的日常迁移步骤不替代它**：`deploy.sh` 内联迁移只执行 `1302` 前置 SQL 兼容保护和 `20260630` enum 冲突兜底（且 fallback 的 `psql` 用 `.env` 的 `DATABASE_URL`），**不兜底** `20260817` 与 `1304` 的 fresh 补偿时序。现有生产库早已越过 `20260817` 所以日常增量无碍；全新库（包括全新生产库首跑）必须先走 `migrate-deploy.sh` 完整引导。

## 3. 迁移完整索引（序号按目录字典序递增）

序号 `#` 是当前字典序位置（新增迁移排在最后时不改变旧序号）。`prisma/migrations/` 根下的 `migration_lock.toml` 指定 provider 为 `postgresql`，同样不要改。

| # | 迁移目录 | 主题与当前状态说明 | SQL 涉及对象（自动抽取） |
|---:|---|---|---|
| 1 | `20260614_init` | 基线：早期 23 张业务表、FK、原生枚举与 5 张表 RLS policy（部分表/策略后被下线） | `Role`、`User`、`Customer`、`ContactPerson`、`FollowUp`、`Contract` 等 24 项 |
| 2 | `20260615_company_assets` | 企业资产库 v1：CompanyAsset、Attachment 资产字段与 RLS（后被 #26 移除） | `CompanyAsset`、`Attachment` |
| 3 | `20260615_dictionary_parent_code` | Dictionary.parentCode 字段与索引/唯一约束，支持树形字典并回填旧 REGION 父子关系 | `Dictionary` |
| 4 | `20260615_drop_project_milestones` | 移除 Project.milestones 字段 | `Project` |
| 5 | `20260616_contract_signer` | Contract.signerId 签订人字段、FK 与索引 | `Contract` |
| 6 | `20260621_admin_role_seed` | 预置/确保 ADMIN 角色存在（供后续 isSystem 迁移） | `Role` (DML) |
| 7 | `20260621_contract_no_partial_unique` | 合同编号未软删行部分唯一索引 `Contract_contractNo_active_key` | `Contract` |
| 8 | `20260621_customer_district` | Customer.district 区级字段（可空） | `Customer` |
| 9 | `20260621_user_is_system` | User.isSystem 标记，引入后台 system 占位 actor | `User` |
| 10 | `20260622_contract_remark` | Contract.remark 备注字段 | `Contract` |
| 11 | `20260622_drop_project_budget_and_payment_allocation` | 移除 Project.budgetAmount 并 DROP PaymentAllocation 表 | `Project`、`PaymentAllocation` |
| 12 | `20260622_operation_log_audit_fields` | OperationLog 补 UA/requestId/method/path/status 等审计字段与索引 | `OperationLog` |
| 13 | `20260622_project_progress_log_soft_delete` | ProjectProgressLog.deletedAt 软删字段与索引（表后随项目模块 DROP） | `ProjectProgressLog` |
| 14 | `20260623_add_contract_deliverables` | Contract.deliverables JSONB 过渡字段（后被 #19 结构替代） | `Contract` |
| 15 | `20260623_drop_project_and_workflow` | 硬下线 Project 与工作流共 5 张表及相关约束/RLS | `WorkflowTaskInstance`、`WorkflowTask`、`WorkflowStage`、`WorkflowTemplate`、`Project`、`Dictionary` (DML) |
| 16 | `20260624_add_employee_profile` | 建 EmployeeProfile 员工一对一档案表（含 qt_app GRANT） | `EmployeeProfile` |
| 17 | `20260624_attachment_deliverable_id` | Attachment.deliverableId 过渡字段（后被 #19 移除） | `Attachment` |
| 18 | `20260624_attachment_is_primary` | Attachment.isPrimary 字段（后随资产模块 #26 移除） | `Attachment` |
| 19 | `20260625_attachment_is_deliverable` | Attachment.isDeliverable 替代 deliverableId 与 Contract.deliverables 结构 | `Attachment`、`Contract` |
| 20 | `20260626_contract_status_simplify` | Contract.status 早期状态值简化，原值备份到 `_Contract_status_simplify_bak` | `_Contract_status_simplify_bak`、`Contract` (DML) |
| 21 | `20260626_invoice_attachments_json` | Invoice.attachments JSONB 附件快照字段 | `Invoice` |
| 22 | `20260627_add_message_announcement_user_fks` | Message / Announcement 补接收人、发布人用户 FK | `Message`、`Announcement` |
| 23 | `20260627_limit_message_announcement_text` | 限制消息/公告 title 200、content 10000 长度 | `Message`、`Announcement` |
| 24 | `20260627_message_type_enum_bootstrap` | 预建 12 值 `MessageType` PG enum（superset）解时序死锁（导致 #29 fresh 重放撞类型） | `MessageType` enum |
| 25 | `20260628_customer_auto_fields` | Customer 自动状态辅助字段与 2 个客户状态 MessageType 值（客户状态后下线） | `MessageType` enum、`Customer` |
| 26 | `20260628_drop_company_assets` | DROP CompanyAsset，移除附件资产字段并清理资产 RLS policy | `Attachment`、`CompanyAsset`、`Dictionary` (DML) |
| 27 | `20260629_attachment_employee_profile_id` | Attachment.employeeProfileId 员工档案 FK 与索引 | `Attachment`、`EmployeeProfile` |
| 28 | `20260629_drop_customer_status` | DROP Customer.status 与客户状态机字段（历史 BREAKING 下线） | `Customer` |
| 29 | `20260630_message_type_enum_index` | Message.type 转 `MessageType` 类型并建复合索引（**fresh DB 雷区 #1**，由包装脚本处理） | `MessageType` enum、`Message` |
| 30 | `20260701_employee_profile_restructure` | 员工档案重构为 5 张子表、地区/头像/地址与 Attachment.category，新增证书提醒 enum | `MessageType` enum、`EmployeeProfile`、`EmployeeEducation`、`EmployeeWorkExperience`、`EmployeeCertificate`、`EmployeeSkill` 等 8 项 |
| 31 | `20260702_message_type_add_overdue_events` | MessageType 加过期强关/到期未结清枚举值（自动强关后停发，值保留兼容） | `MessageType` enum |
| 32 | `20260703_aging_redesign` | Invoice.dueDate 与索引，建 DunningNote 催收表（当时漏给 qt_app GRANT） | `Invoice`、`DunningNote` |
| 33 | `20260704_grant_dunning_note_qt_app` | 补 DunningNote 给 qt_app 的 GRANT（无角色存在保护，fresh DB 需先建角色） | `DunningNote` |
| 34 | `20260705_app_release` | 建 AppRelease / AppReleaseRead 两张发布记录表（含带保护的 qt_app GRANT） | `AppRelease`、`AppReleaseRead`、`Role` (DML) |
| 35 | `20260705_contract_is_legacy_zero_amount` | Contract.isLegacyZeroAmount 历史占位合同标记与索引（默认统计排除） | `Contract` |
| 36 | `20260706_app_release_git_source` | AppRelease.source（git 来源）及 gitFrom/gitTo/gitCommitCount 等字段 | `AppRelease` |
| 37 | `20260707_report_center` | 建报表中心 ReportDefinition / ReportSnapshot（后在 #39 删除） | `ReportDefinition`、`ReportSnapshot` |
| 38 | `20260708_report_center_status_default` | 调整 ReportSnapshot.status 默认值（表后在 #39 删除） | `ReportSnapshot` |
| 39 | `20260710_drop_report_center` | DROP 报表中心两张表 | `ReportSnapshot`、`ReportDefinition` |
| 40 | `20260711_login_security_hardening` | User 登录锁定/失败计数字段与 PasswordResetToken 表（含无保护 GRANT，fresh DB 需先有角色） | `User`、`PasswordResetToken` |
| 41 | `20260724_message_type_invoice_result` | MessageType 加发票已开具/已驳回枚举值（INVOICE_ISSUED / INVOICE_REJECTED） | `MessageType` enum |
| 42 | `20260724_message_type_paid_invoice_pending` | MessageType 加已回款待补开票提醒枚举值（CONTRACT_PAID_INVOICE_PENDING） | `MessageType` enum |
| 43 | `20260801132108_message_entity_key_dedupe` | Message 补 entityKey 并回填、物理清理重复历史消息后建 (entityKey, receiverUserId) 唯一索引 | `Message` |
| 44 | `20260801132739_message_archive` | 建 MessageArchive 只追加归档表（漏 qt_app GRANT，由 #66 回填） | `MessageArchive` |
| 45 | `20260801151832_user_session_version` | User.sessionVersion 单点登录会话版本字段 | `User` |
| 46 | `20260814_aging_snapshot` | 建 AgingSnapshot 应收账龄日快照表（含 qt_app GRANT） | `AgingSnapshot` |
| 47 | `20260817_reconciliation_fixes` | MessageType 补 4 个对账枚举值 + BankTransaction.paymentPrevStatus（**fresh DB 雷区 #2**：排在 #48 建表前） | `MessageType` enum、`BankTransaction` |
| 48 | `20260820_bank_reconciliation` | 建 BankTransaction / ReconciliationRule / ReconciliationDiscrepancy 对账表与 GRANT（Rule 后于 #49 删除） | `BankTransaction`、`ReconciliationRule`、`ReconciliationDiscrepancy` |
| 49 | `20260821_drop_reconciliation_rule` | DROP 从未接线的 ReconciliationRule 表 | `ReconciliationRule` |
| 50 | `20260822_contract_renewed_from` | Contract.renewedFromId 续签自关联 FK 与索引 | `Contract` |
| 51 | `20260822_message_type_renewal_linkage` | MessageType 加续签提醒与联动补盲枚举值（CONTRACT_RENEWAL_REMIND / LINKAGE_*） | `MessageType` enum |
| 52 | `20260822_message_type_risk_level_up` | MessageType 加风险升档通知枚举值（RISK_LEVEL_UP） | `MessageType` enum |
| 53 | `20260822_operation_log_action_index` | OperationLog(action) 查询索引优化 | `OperationLog` |
| 54 | `20260822_risk_score_snapshot` | 建 RiskScoreSnapshot 合同风险日快照表（含 qt_app GRANT） | `RiskScoreSnapshot` |
| 55 | `20260902_invoice_data_quality` | 建 InvoiceDataQualityIssue 发票数据质量标记表（含 qt_app GRANT） | `AgingSnapshot`、`InvoiceDataQualityIssue` |
| 56 | `20260903_message_preference` | 建 MessagePreference 用户消息类型订阅偏好表（含 qt_app GRANT） | `MessagePreference` |
| 57 | `20260904_message_recycle` | Message.deletedAt 消息软删/回收站字段与索引（30 天清除口径由任务读取配置执行） | `Message` |
| 58 | `20261021_ai_usage_cache` | 建 AiUsageLog 用量日志表与 AiResponseCache 缓存表（含 qt_app GRANT） | `AiUsageLog`、`AiResponseCache` |
| 59 | `20261021_announcement_read` | 建 AnnouncementRead 公告已读回执表（含 qt_app GRANT） | `AnnouncementRead` |
| 60 | `20261021_message_type_business_weekly_report` | MessageType 加 BUSINESS_WEEKLY_REPORT（经营周报后停用，枚举保留兼容） | `MessageType` enum |
| 61 | `20261216_certificate_expiry_notice` | 建 CertificateExpiryNotice 证书阈值去重表（含 qt_app GRANT） | `CertificateExpiryNotice` |
| 62 | `20261216_operation_log_export_permission` | 向 DB 中 `isSystem` 的 ADMIN 角色 permissions 幂等补 OPERATION_LOG.EXPORT（不动其他角色） | `Role` (DML) |
| 63 | `202612280001_ai_usage_profiles_feedback` | AiUsageLog 补场景模型/缓存命中/推理/页数/反馈字段，AiResponseCache 补 model | `AiUsageLog`、`AiResponseCache` |
| 64 | `202612280002_contract_ocr_ai_task` | 建 ContractOcrResult（OCR 缓存）与 AiTask 异步 AI 任务表（含 qt_app GRANT） | `ContractOcrResult`、`AiTask` |
| 65 | `202612290001_system_menu_redesign` | 系统治理重构：建 SystemConfig / JobRun / AiUsageDailyStat / ArchiveBatch，信用代码改部分唯一，一次性幂等合并新菜单角色权限 | `SystemConfig`、`JobRun`、`AiUsageDailyStat`、`ArchiveBatch`、`Customer`、`OperationLog` 等 7 项 |
| 66 | `202612311210_message_archive_grant_qt_app` | 短锁事务幂等回填 MessageArchive 给 qt_app 的 GRANT | `MessageArchive` |
| 67 | `202612311300_finance_safety_foundation` | MessageType 增加 PAYMENT_RETURNED；Payment 增加 `origin` 并回填存量系统预建计划，建 `(origin, status)` 索引 | `MessageType` enum、`Payment` |
| 68 | `202612311301_attachment_upload_integrity` | Attachment 增加 `uploadCompletedAt`（存量回填兼容，新 presign 行由上传代理 PUT 成功后才写入） | `Attachment` |
| 69 | `202612311302_invoice_app_and_customer_invoice_profile` | Invoice 增加全表唯一 `applicationNo` 申请单号（存量回填 `COALESCE(NULLIF(BTRIM(invoiceNo),''),'APP-'||id)`），`invoiceNo` 正式号改可空并降级为仅约束非空值的部分唯一索引（软删行仍占号）；Customer 新增 6 个可空开票资料字段 | `Invoice`、`Customer` |
| 70 | `202612311303_normalize_blank_invoice_no` | 历史空串/纯空格 `invoiceNo` 归一为 NULL（避免占住 #69 部分唯一索引槽位；幂等短锁事务） | `Invoice` |
| 71 | `202612311304_reconciliation_hardening` | BankTransaction 新增 `direction`（IN/OUT）/`accountNo` 与 4 个 unmatch 回滚快照列；去重改为 `BankTx_Dedupe_Key`（账号+流水号+日期+金额+方向+币种）六元组唯一；预清理重复占用后建 `BankTransaction_active_payment_uidx` 活跃回款占用部分唯一索引；新增无外键导入批次台账表 `BankImportBatch`（存量按批次聚合回填并 GRANT qt_app） | `BankTransaction`、`BankImportBatch` |
| 72 | `202612311305_payment_allocations` | 重建多票分摊表 `PaymentAllocation`（`(paymentId, invoiceId)` 唯一、`invoiceId` 索引、双向 `onDelete: Cascade` FK、`qt_app` 幂等 GRANT）；回填存量未软删 `CONFIRMED/RECONCILED` 且 `invoiceId` 非空回款为整笔分摊（`id='pa_'||paymentId`，`ON CONFLICT DO NOTHING` 幂等） | `PaymentAllocation`、`Payment`、`Invoice` |
| 73 | `202612311306_payment_confirmed_at` | Payment 新增首次确认时点 `confirmedAt` 与 `(status, confirmedAt)` 索引；存量已确认/已对账行以 `COALESCE(reconciledAt, receivedAt)` 近似回填，历史已收 cutoff 统一使用 `COALESCE(confirmedAt, receivedAt)` | `Payment` |
| 74 | `202701010001_annual_review_user_state` | 建 `AnnualReviewUserState` 年度经营回顾按「用户 × 回顾年份」隔离的提醒/观看状态表（`sessionVersion` 会话去重、`startedAt`/`completedAt` 首写保留、`optOut` 本年不再提醒、FK Cascade、含 `qt_app` GRANT） | `AnnualReviewUserState` |

## 4. 三个特别需要记住的历史点

- **`_Contract_status_simplify_bak`**：#20 状态简化时把旧 `Contract.status` 备份进过一张备份表；历史上代码/SQL 已不依赖它，但它是否在具体库仍存在、是否清理属于运维数据保留决策——未经授权不要 `DROP` 任何 `_bak` 表，也不要在代码里依赖它。
- **`20260630` 的已知失败与 `resolve`**：#29 原 SQL 在 fresh DB 上的预期失败由 `scripts/shared/migrate-deploy.sh` 显式识别并补完剩余 DDL；**其他迁移即使报“已存在/缺表”也先查真实原因，不要照抄 `resolve --applied`**。
- **热修迁移测试只锁相对约束**：`tests/unit/server/message-archive-grant-migration.test.ts` 已改为校验 #66 目录唯一、排在 `202612290001_system_menu_redesign` 之后、GRANT 合同与 #44 SHA-256 不变，不再要求它位于 `migrationDirs` 末位。新增排在 #67 之后的迁移无需修改该断言，只需把新目录排在当前最后目录之后并在上表追加索引；**绝不要为了排序把新迁移命名插到历史目录中间**。

## 5. 常用只读检查命令

```bash
npx prisma migrate status
ls -1 prisma/migrations | sort
git log --oneline -- prisma/migrations/<某个迁移目录>
```

恢复本地缺失的已应用迁移文件、处理 checksum 不一致或本地重建绑定目录数据库的完整步骤见 [../../docs/ops/db-bootstrap.md](../../docs/ops/db-bootstrap.md)。
