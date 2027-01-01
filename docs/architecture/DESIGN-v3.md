# qt-biz 系统架构与业务设计

> 文件名沿用历史入口 `DESIGN-v3.md`，内容已重写为 **v0.31.1 当前实现基线**（2026-12-31）。本文不是早期评审稿，也不记录逐版本变更流水账；版本历史见 [CHANGELOG.md](../../CHANGELOG.md)。
>
> 当本文与代码冲突时，以当前代码、`prisma/schema.prisma`、不可变迁移 SQL 和测试为准，并同步修正本文。历史设计稿与实施计划见 [../superpowers/README.md](../superpowers/README.md)，事故复盘见 [../history/README.md](../history/README.md)。

## 1. 系统定位与边界

qt-biz 是杭州企泰安全科技的单机自托管内部业务系统，核心业务链为：

```text
客户 Customer
  └──< 合同 Contract（续签自关联 renewedFromId）
          ├──< 发票 Invoice ──< 回款 Payment（invoiceId 可空）
          │                          └── BankTransaction.paymentId 可空关联
          ├──< 回款 Payment（合同级回款可不指定发票）
          └──< Attachment（交付物/通用附件，同时维护 JSON 快照）
```

### 当前产品模块

- 工作台（`/dashboard`）与全局搜索（顶栏/内容区搜索条）。
- 业务：客户管理、合同工作台、合同管理。
- 财务：开票管理、回款管理、对账中心（银行流水导入与匹配）。
- 统计分析：总览、年度总结、年度经营回顾全屏故事动画（`/annual-review/[year]`）、账龄分析、业绩排行、异常数据。
- 通知中心：消息与公告统一入口 `/messages`；更新日志通过右上角头像菜单进入 `/releases`。
- 员工管理与系统治理：员工、角色权限、部门、系统概览、字典与参数、审计日志、回收与归档、AI 用量与任务。

### 已下线或仅保留历史结构的内容

| 项目 | 当前状态 |
|---|---|
| Project、WorkflowTemplate/Stage/Task/TaskInstance、里程碑 | 表已 DROP（迁移 `20260623`），无项目页面/API；不要在新代码中引用 |
| CompanyAsset、Attachment.assetId/isPrimary | 表和字段已 DROP（`20260628`） |
| 报表中心 ReportDefinition / ReportSnapshot | 建表后在 `20260710` DROP，不是现行模块 |
| ReconciliationRule | DSL 规则从未接线，`20260821` DROP；对账评分逻辑在 `server/services/reconciliation/index.ts` |
| 客户状态字段/客户状态机 | `Customer.status` 等在 `20260629` DROP；客户表单没有状态流转 |
| FollowUp 客户跟进 | 表保留供历史查询，读写 UI 已隐藏；`/api/customers/[id]/follow-ups` 的 GET/POST 固定返回 **410** |
| ContactPerson 联系人子表 | 表与关系仍在 schema，但当前应用无 CRUD service；页面读写 `Customer.contactName/contactTitle/contactPhone` 主联系人字段 |
| 邮件 / 企业微信外部通知 | 已下线；业务提醒只写站内 `Message`（cron 健康脚本可单独向可选飞书 webhook 告警） |
| 经营周报定时推送 | 已停用：`/api/jobs/weekly-report` 和 job code `weekly-business-report` 返回 **410**；`BUSINESS_WEEKLY_REPORT` 枚举值仅为兼容历史数据保留 |

## 2. 技术栈与运行时约束

版本以 `package.json` 为准（禁止从旧文档复制“latest”版本）：

| 层 | 当前依赖 |
|---|---|
| 框架/运行时 | Next.js `16.2.12`（App Router）、React / React DOM `19.2.7`、Node `>=20.9.0`（CI Node 22） |
| 语言/质量 | TypeScript `6.0.3`（strict、`noUncheckedIndexedAccess`）、ESLint `9.39.5` |
| UI | antd `6.4.3`、`@ant-design/pro-components` `3.1.12-0`、`@ant-design/icons` `^5.6.1`、`@ant-design/cssinjs` `2.1.2`、`@ant-design/charts` `2.6.7` |
| 数据与状态 | Prisma / `@prisma/client` `7.9.1`、`@prisma/adapter-pg` `^7.8.0`、PostgreSQL 16、SWR `2.4.1`、zustand `5.0.14` |
| 校验/认证 | zod `4.4.3`、NextAuth `4.24.15`（Credentials + JWT）、`@auth/prisma-adapter` `2.11.3`（已安装但当前未接数据库 session）、bcrypt `6.0.0` |
| 存储/导出 | MinIO（S3 兼容）、`@aws-sdk/client-s3` v3、exceljs `4.4.0` |
| 测试 | Vitest `4.1.11`、Playwright `1.60.0` |

关键配置事实：

- `prisma/schema.prisma` 的 generator 是 **`prisma-client-js`**；多数业务枚举建模为 `String`，只有 `MessageType` 是 Prisma 原生 `enum`。PostgreSQL 中部分列仍是原生 enum（由迁移维护），schema 注释说明了 enum + `@@index` 校验规避原因。
- PrismaClient 通过 `PrismaPg` adapter 连接 `process.env.DATABASE_URL`（`server/db/prisma.ts`）；迁移连接由 `prisma.config.ts` 读 `DATABASE_URL`，因此生产迁移用环境变量覆盖为 `MIGRATION_DATABASE_URL`（owner 账号），不能把 `ALTER TYPE` 等 owner-only DDL 交给运行时账号。
- 主要业务接口是 **Route Handlers**（`app/api/**/route.ts`），不是以 Server Actions 为主。`next.config.mjs` 的 `serverActions.bodySizeLimit` 是 2mb，原生附件上传走独立代理路由。
- `next.config.mjs` 设置 `output: 'standalone'`（保留自包含产物能力）和 `typescript.ignoreBuildErrors: true`；生产 systemd 实际直接运行 `node_modules/next/dist/bin/next start`，所以**必须独立跑 `npm run typecheck`**。
- 全局响应头包含 X-Frame-Options `DENY`、nosniff、Referrer-Policy、Permissions-Policy 与 CSP。CSP 当前允许内联样式/脚本以兼容 antd cssinjs 与 Next；`frame-src` 允许 `'self' blob:` 供 PDF 预览。
- `proxy.ts` 对登录 callback/signin 与 `/api/jobs/run-all` 做 Edge 内存桶限速；应用层还在 `app/api/auth/[...nextauth]/route.ts` 做登录失败 IP 计数。进程内限速只适合当前单实例部署。

## 3. 代码分层与请求生命周期

```text
app/(app)/** page.tsx（RSC 壳或薄客户端页）
  → _components/*（交互、表单、SWR / use-list-request / use-action-call）
    → fetch /api/**（同源 cookie）
      → runWithRequestContext（AsyncLocalStorage 注入 IP/UA/requestId/method/path）
      → requireSession() / requirePermission() / Zod schema
      → server/services/<domain>/（业务规则、ACL、事务、审计、事件）
      → PrismaClient / tx → PostgreSQL 16
      → ok(data) / err(error) 或 xlsx / HTML 打印页 / 流式文件
```

- **Service 是业务规则边界**：Route Handler 不直接堆业务校验；跨模型金额、状态、权限与审计放在 service 内同事务完成。纯校验与格式化优先放 `lib/` 便于单测。
- **客户端取数**：列表优先 `use-list-request.ts`，动作优先 `use-action-call.ts`，统一 HTTP 解析可用 `fetch-api.ts`；消息中心使用专用 `lib/client/message-api.ts` 与 SWR hooks。不要同时给 ProTable 混传互斥的 `dataSource` 与 `request` 状态源。
- **统一 JSON 响应**（`server/http/api.ts`）：
  - 成功：`{ "code": 0, "data": ... }`，HTTP 2xx。
  - `ApiError`：`{ code: <httpStatus>, errorCode, message, details? }`，HTTP 状态与 `code` 一致。
  - Zod 校验失败：HTTP 400，`errorCode = VALIDATION_FAILED`，`details` 只含 `{ path, message }`，不回显原始敏感输入。
  - Prisma `P2002` 唯一冲突：默认映射 HTTP 422 `VALIDATION_FAILED`（部分 service 自己预检并抛 409 或具体业务码）。
  - 未捕获异常：HTTP 500 `INTERNAL_ERROR`，服务端 `console.error` 留堆栈，响应不泄露内部堆栈。
  - Excel、打印 HTML、附件流和审计归档 gzip 不走 JSON envelope。
- **状态与软删并发**：`server/services/status-machine.ts` 的 `runTransitionInTx` 在调用方事务内做前置条件、审计、可选 `ContractReviewLog` 和 `bus.emit`，更新带 `WHERE status IN (allowedSourceStatuses)`，状态不符默认抛 `ENTITY_IMMUTABLE` 403（自动路径可 `silentSkip`）。独立 `runTransition` 额外用 `Serializable` + P2034 最多 3 次重试；嵌在外层事务里时只能调 `runTransitionInTx`。
- **统一软删**：`server/services/soft-delete.ts` 用 `Serializable`（超时 10s、P2034 重试 3 次）完成重查、删除预检、写统一 `deletedAt`、可选子表级联和 `${ENTITY}_SOFT_DELETE` 审计。

## 4. 认证、权限与数据可见性

### 4.1 登录、会话与账号安全

- **身份**：工号统一 `trim().toLowerCase()`，密码 bcrypt 哈希。新建员工由系统生成 10 位随机初始密码并置 `mustChangePassword=true`，明文只在创建响应中一次性返回给操作管理员转交。
- **JWT 寿命与单点登录**：默认记住我 cookie 上限 7 天；不勾“7 天内自动登录/记住我”时自定义 `jwt.encode` 写 8 小时 `exp`。每次成功登录使 `User.sessionVersion + 1`，JWT callback 发现版本不一致即失效——**在新设备登录会踢掉旧设备会话**。
- **权限/状态刷新**：用户身份缓存与角色权限缓存 TTL 均为 2 秒；`roleVersion` 随角色权限修改递增，`updateRole` 主动失效缓存并更新当前进程权限缓存。
- **强制改密**：`requireSession()` 发现 `mustChangePassword=true` 时拒绝普通业务接口（403）；登录页将其导向 `/change-password`。改密成功同时清失败锁定、`sessionVersion + 1`。
- **密码规则**：至少 8 个字符，UTF-8 编码后不超过 72 字节（bcrypt 72 字节上限）。
- **登录锁定**：双层防护——IP 内存桶 5 分钟窗口最多 20 次失败（另有 `proxy.ts` 对 callback/signin 的 5 次/分钟速率桶），账号 DB 失败计数 30 分钟衰减。账号阈值与首次锁定时长由在线参数 `security.userMaxFails`（默认 5）和 `security.userLockMinutes`（默认 15）控制；超过阈值一档（`maxFails + 1`）锁定时长取 `max(60 分钟, 4 × 首次锁定时长)`。
- **忘记密码的真实流程**：当前登录页弹窗只生成“密码重置申请说明”供用户复制发给管理员，**不发送邮件，也不把 token 返回给前端**。管理员在员工列表执行重置后，用户用临时密码登录并强制改密。底层 `PasswordResetToken`（SHA-256 哈希、30 分钟有效、一次性消费）和 `/api/auth/password-reset/confirm` 仍保留，供持有有效 token 的受控集成/测试使用；`/api/auth/password-reset/request` 防枚举统一返回 `{ok:true}` 且不返回原始 token。
- **Cookie 安全**：生产仅在 `FORCE_HTTPS=true` 时使用 Secure Cookie；HTTPS 反代必须开启。安全审查原稿见 `docs/history/security/`，其中文件路径与当时结论需按历史背景阅读。

### 4.2 权限真源、角色与默认矩阵

- **5 个固定角色 code**：`ADMIN`、`SALES`、`FINANCE`、`OPS`、`EXPERT`。`Role` 表虽然有 `createRole` API，但 service 固定抛 403“自定义角色已停用”；系统角色不可删除。修改现有角色权限、名称、描述走角色页与 `ROLE.UPDATE`；`ADMIN` 角色必须保留 `ROLE.READ` 与 `ROLE.UPDATE`，否则拒绝保存。
- **运行时真源是 DB `Role.permissions`**：`requirePermission` / `hasPermission` 先查 2 秒 TTL 的进程内 `runtimePermissions`（由 session callback / `loadRolePermissions` 从 DB 刷新），未命中才回退 `lib/shared/permissions.ts` 的 `ROLE_PERMISSIONS`。
- **客户端只消费会话快照**：账龄 `Authority` 使用 `hasPermissionInList(session.user.permissions, ...)`，不再按 `roleCode` 重查静态默认矩阵。角色详情与编辑页的权限矩阵上方均展示只读治理 Alert，说明第一层 DB 权限、service 角色硬门、读开放/写归属及矩阵不能绕过硬门；Alert 使用 AntD v6 `title` API。
- **跨部署持久化**：日常部署运行 `seed-roles.ts --preserve-permissions`，不覆盖已有角色的 `permissions/name/description`；代码默认权限的新增通过新迁移一次性幂等合入。只有手动无参 `seed-roles` 或全量 `seed` 会重置内置角色权限。
- **菜单不是安全边界**：侧边栏按 `session.user.permissions` 过滤（`components/layout/menu-config.tsx`），页面与 service 仍各自校验权限；直接把非 ADMIN 角色授 `SYSTEM_*` 或写权限时，要同时核对下表的 service 角色硬门。

下面缩写：`R/C/U/D/E` 分别代表 `READ/CREATE/UPDATE/DELETE/EXPORT`。这是 `ROLE_PERMISSIONS` 的**初始默认值**，生产 DB 可在此基础上调整：

| 资源 | ADMIN | SALES | FINANCE | OPS | EXPERT |
|---|---|---|---|---|---|
| USER | CRUD | R | R | R | R |
| ROLE | CRUD（创建接口停用） | – | – | – | – |
| DICTIONARY | CRUD | R | R | R | R |
| DEPARTMENT | CRUD | R | R | CRUD | R |
| CUSTOMER | CRUD+E | CRU+E | R+E | R+E | CRU+E |
| CONTRACT | CRUD+E | CRU+E | R+E | R+E | CRU+E |
| INVOICE | CRUD+E | CRU+E | CRUD+E | R+E | R+E |
| PAYMENT | CRUD+E | CR+E | CRUD+E | R+E | R+E |
| STATISTICS | CRUD+E（接口只用 R/E） | R | R+E | R | R |
| MESSAGE | CRUD | CRUD | CRUD | CRUD | CRUD |
| ANNOUNCEMENT | CRUD | R | R | CRUD | R |
| OPERATION_LOG | CRUD+E（接口只用 R/U/E） | – | – | – | – |
| APP_RELEASE | CRUD（接口只用 R/U） | R | R | R | R |
| RECONCILIATION | CRUD+E | – | CRUD+E | R | R |
| SYSTEM_OPS | CRUD（接口用 R/U） | – | – | – | – |
| SYSTEM_CONFIG | CRUD+E | – | – | – | – |
| SYSTEM_DATA | CRUD | – | – | – | – |
| AI_USAGE | CRUD+E | – | – | – | – |

菜单可见性与 action 不总是一一对应：

- 侧边栏【员工管理】子项按 `USER.CREATE`、`ROLE.CREATE`、`DEPARTMENT.CREATE` 过滤，因此默认只有 ADMIN 看到整组。
- 【系统】5 个子项按 `SYSTEM_OPS.READ`、`SYSTEM_CONFIG.READ`、`OPERATION_LOG.READ`、`SYSTEM_DATA.READ`、`AI_USAGE.READ` 过滤；`/admin` 落地页按这组顺序跳到第一个可读子页。
- 字典下拉读取的非导出操作兼容 `SYSTEM_CONFIG.<action>` **或**旧 `DICTIONARY.<action>`（内置非 ADMIN 因此能加载表单下拉），但看不到【字典与参数】页（页面要求 `SYSTEM_CONFIG.READ`）；字典导出只认 `SYSTEM_CONFIG.EXPORT`。

### 4.3 读开放、写归属与角色硬门

**当前不是“SALES/EXPERT 在列表里也只看本人”**，而是按路径分层：

| 层面 | 现行规则 | 代码位置 |
|---|---|---|
| 业务浏览读（客户/合同/发票/回款列表与详情、全局搜索） | 有对应资源 `READ` 即可跨 owner 读取未软删记录；`ownerUserId` 在列表里只是可选筛选条件 | `listCustomers`、`listContracts`、`server/services/search/index.ts` |
| 写归属守门 | `SALES` / `EXPERT` 受 `assertRecordWritable` 约束，只能写 `ownerUserId = 本人` 的客户、合同或相关合同的发票/回款；`ADMIN/FINANCE/OPS` 不受该函数限制，再看各自其他权限门 | `server/auth/ownership.ts`（`isRowRestricted` = SALES 或 EXPERT） |
| 统计、个人工作台、账龄、异常数据等 | 对 `SALES/EXPERT` 注入 `ownerEq` 或 `ownerViaContract`；个人工作台/我的待办明确以当前 session `user.id` 为准 | `server/services/statistics/`、`contract/workbench.ts`、`invoice/data-quality.ts` |
| 回收站列表 | 由 `SYSTEM_DATA.READ` 控制，不是 SALES 个人回收站 | `server/services/admin/trash.ts` |

**即使 DB 给角色勾了对应资源 action，以下 service 硬门仍会生效**：

- 合同手动发布（`POST /api/contracts/[id]/publish`）：ADMIN 或有 `CONTRACT.UPDATE` 的合同负责人，正常发布须通过 `checkPublishable` 完整性校验；`force=true` 强制发布仅 ADMIN 且必填非空 reason。强制完结、重新打开（reopen）：仅 ADMIN；合同软删及删除预检：仅 ADMIN 且有 `CONTRACT.DELETE`。
- 客户负责人转移、合同负责人/签订人改为他人：仅 ADMIN（非 ADMIN 创建合同时负责人只能是本人，ADMIN 默认继承客户负责人）。
- 发票 `issue/reject/void/red-flush`：仅 FINANCE 或 ADMIN，且有 `INVOICE.UPDATE`；force 完结补开与 DQ 重分类同样限 FINANCE/ADMIN；`submit/withdraw/resubmit` 需 `INVOICE.UPDATE`，SALES/EXPERT 还需合同负责人是本人。
- 回款 `confirm/reconcile/refund/return`：仅 FINANCE 或 ADMIN，且有 `PAYMENT.UPDATE`；force 补录与多票分摊编辑同样限 FINANCE/ADMIN；`cancel` 需 `PAYMENT.CREATE`，且限创建人本人或 ADMIN/FINANCE（受限角色还受查询归属约束）。
- 对账中心的导入、自动/手工匹配、确认匹配、取消匹配、忽略、差异处理：即使资源矩阵给了 `RECONCILIATION.CREATE/UPDATE`，service 仍额外要求 `roleCode` 为 FINANCE 或 ADMIN。
- 合同附件与交付物另有归属规则（见 §7）；员工档案完整读取限本人 / ADMIN / OPS（OPS 看他人时 `salary` 置空），编辑向导页前端仅允许 ADMIN，service 要求 `USER.UPDATE`。
- 用户禁用、软删、降级保护：不能对自己执行禁用/软删/降级，不能移除最后一位 ACTIVE ADMIN；管理员踢出他人会话需 `USER.UPDATE`，不能踢自己。

### 4.4 PostgreSQL RLS 的真实位置

`Customer`、`Contract`、`Invoice`、`Payment` 四张表有早期 `*_sales_isolation` policy（Project policy 随表删除，Attachment 临时 policy 已 DROP），但生产/推荐运行角色 `qt_app` 是 `BYPASSRLS`，且 policy 只放行 `SALES`（`app.user_id` 匹配 owner）和 `ADMIN/FINANCE/OPS`，**不包含后来加入的 `EXPERT`**。

应用层主隔离依靠上述 `requirePermission`、service 角色硬门和 `ownership.ts` 归属断言；RLS context helper 与残存 policy 的定位及启用风险详见 [RLS.md](RLS.md)。不要在新代码里假定数据库 RLS 会替漏写的 service 权限检查兜底。

## 5. 数据模型与存储约定

完整字段以 [prisma/schema.prisma](../../prisma/schema.prisma) 为准。本节的模型分组用于快速定位，不复制易过期的完整字段表：

| 领域 | 当前 Prisma 模型与职责 |
|---|---|
| 组织与认证 | `Role`（permissions JSONB）、`User`（roleVersion/sessionVersion/锁定/强制改密/软删）、`Department`（parentId 树）、`PasswordResetToken` |
| 员工档案 | `EmployeeProfile` + 5 子表 `EmployeeEducation`、`EmployeeWorkExperience`、`EmployeeCertificate`、`EmployeeSkill`、`EmployeeEmergencyContact`；`CertificateExpiryNotice`（证书+阈值去重）；敏感字符串字段 AES-256-GCM 加密 |
| 客户与合同 | `Customer`（无 status；省/市/区/镇街、主联系人、负责人）、`ContactPerson`（历史表）、`FollowUp`（已下线表）、`Contract`（手工合同号、3 态、金额税额、负责人/签订人、renewedFromId）、`ContractReviewLog`、`Sequence`（客户/回款编号序列） |
| 发票与回款 | `Invoice`（申请单号 `applicationNo` 系统生成 `QT-INV-YYYY-####` 全表唯一 + 可空正式发票号 `invoiceNo`（issue 环节填写）、6 态、`linkedInvoiceId` 红冲互指、`dueDate`、附件快照）、`InvoiceAuditLog`、`Payment`（5 态、`origin` 区分 `MANUAL`/`SYSTEM_INVOICE_PLAN`/`FORCE_BACKFILL`、可空 `invoiceId`、首次确认时点 `confirmedAt`、流水号与对账人）、`PaymentAllocation`（多票分摊，`PaymentAllocation` 自 `202612311305` 重建：`id` 默认 cuid、`paymentId`/`invoiceId` 双向 `onDelete: Cascade` FK、`amount Decimal(18,2)`、`createdById`、`(paymentId, invoiceId)` 唯一、`invoiceId` 索引、`qt_app` GRANT）、`DunningNote`（催收跟进 append-only 记录：`status` CONTACTED/PROMISED/DISPUTED/LEGAL、`channel` PHONE/WECHAT/EMAIL/VISIT、`lastContactAt`、可空 `promisedDate`、`remark`、`actorId`；无修改/删除接口） |
| 对账与数据质量 | `BankTransaction`（流水、`direction` IN/OUT、`accountNo` 本方账号、匹配状态/分数/原因、`paymentPrevStatus` + `paymentPrevBankRefNo`/`ReceivedAt`/`ReconcileUserId`/`ReconciledAt` 五项回滚快照；`BankTx_Dedupe_Key` 六元组唯一约束 + `BankTransaction_active_payment_uidx` 活跃回款占用部分唯一索引）、`BankImportBatch`（无外键导入批次台账，记录文件名/来源/账号/总行/成功/跳过/失败计数）、`ReconciliationDiscrepancy`（差异记录，`difference` 可正可负，OPEN/RESOLVED）、`InvoiceDataQualityIssue`（发票问题标记 OPEN/RESOLVED） |
| 附件与 OCR | `Attachment`（objectKey 唯一、可空 contract/invoice/employeeProfile 外键、category、isDeliverable、软删）、`ContractOcrResult`（按内容 sha + 用途 + pipeline 版本缓存页文本） |
| 消息与公告 | `Message`（原生 `MessageType`、`entityKey` 去重、readAt、软删 deletedAt）、`MessageArchive`（只追加归档表）、`MessagePreference`（按用户+类型启停，后端/接口在用，`/messages` 页面刻意不展示订阅设置入口）、`Announcement`、`AnnouncementRead` |
| 发布与审计 | `AppRelease`、`AppReleaseRead`、`OperationLog`（before/after diff + IP/UA/requestId/method/path/status） |
| 年度回顾状态 | `AnnualReviewUserState`（`(userId, reviewYear)` 唯一，记录 `lastPromptedSessionVersion`、`startedAt`、`completedAt`、`optOut`；FK 随 User 级联删除，不写软删与操作审计） |
| 字典与治理 | `Dictionary`（`(category, code)` 唯一）、`SystemConfig`（白名单参数覆盖 JSON）、`JobRun`（任务执行记录）、`ArchiveBatch`（审计归档包元数据与 sha256） |
| 统计/风险/AI 派生 | `AgingSnapshot`、`RiskScoreSnapshot`、`AiUsageLog`、`AiUsageDailyStat`、`AiResponseCache`、`AiTask` |

### 数据建模约定

- **软删与部分唯一**：多数业务表用 `deletedAt` 软删。`Contract.contractNo` 通过部分唯一索引只约束 `deletedAt IS NULL`；`Customer.unifiedSocialCreditCode` 在 `202612290001` 后也是仅约束非空且未软删行的部分唯一索引（可空信用代码不互相冲突）。`Invoice.applicationNo` 为系统生成的全表唯一申请单号（`QT-INV-YYYY-####`）；`Invoice.invoiceNo`（正式发票号）自 `202612311302` 起可空，通过仅约束 `WHERE "invoiceNo" IS NOT NULL` 的部分唯一索引去重，**软删行仍占号**（正式发票号永不复用）；`Payment.paymentNo` 也是全表 `@unique`，而 `bankRefNo` 在 DB 不去重，由 service 在 CONFIRMED/RECONCILED 池查重。
- **金额与税额**：合同/发票/回款金额为 `Decimal(18,2)`，税率 `Decimal`；创建/编辑用 `calcTaxBreakdown` 计算税额与不含税金额，比较上限统一 `MONEY_TOLERANCE = 0.01`。前端格式化不能拿 JS `number` 累计值反写业务判定。
- **附件双表示**：`Attachment` 关系表是对象存储索引和 ACL 真源；`Contract.attachments` 与 `Invoice.attachments` 还保存一份 JSON 快照供表单/详情快速渲染。`resolveAttachmentSnapshots` 只绑定 `uploadCompletedAt` 非空（代理 PUT 写 MinIO 成功后才落时间）且属于上传者本人的未绑 tmp 附件（员工档案附件不可重绑，伪造 `legacy-*` 条目被拒绝；既有历史 `legacy-*` 仅允许原样保留），同时写快照；附件软删时 `removeAttachmentFrom...Snapshot` 会清掉快照项。编辑页上传也先落 `tmp/`，取消表单保存不会提前改绑或漏写快照。
- **审计脱敏与加密区别**：`EmployeeProfile` 的 `idCard`、`bankAccount`、`socialSecurityAccount`、`providentFundAccount` 以 AES-256-GCM 加密落库（密钥 `APP_ENC_KEY_HEX`）；身份证号因随机 IV 密文不同，查重在应用层解密比对。发票 `taxNo` **不是加密列**，但在 `OperationLog.diff` 中会被 `server/audit.ts` 列入敏感键打码。

## 6. 状态机与核心业务规则

### 6.1 合同状态机（3 态）

```text
DRAFT ──[自动：字段齐备 + attachments ≥ 1]──▶ ACTIVE
  │                                           │
  └──[手动发布：ADMIN 或有 UPDATE 的负责人；force 仅 ADMIN]─▶│
                                              ├──[自动：已过东八区止期(次日0点) 且开票净额、确认回款双足额]──▶ CLOSED
                                              └──[手动完结：仅 ADMIN]─────────────────────────────▶ CLOSED
CLOSED ──[手动 reopen：仅 ADMIN]──▶ ACTIVE
```

- **自动发布 `tryAutoPublish`**：新建或编辑保存时在事务内评估，随后每小时 `contract-auto-publish` 再扫。`checkPublishable` 检查客户、合同号、标题、服务类型、签订/起止日期、`totalAmount > 0`、`taxRate >= 0`、负责人、签订人以及 `attachments.length >= 1`。不满足时静默 `SKIPPED`，不写迁移；补齐后保存或下一小时任务自动发布。
- **手动发布 `publishContract`**：`POST /api/contracts/[id]/publish` 接收 `{ force?: boolean; reason?: string }`。正常发布（默认）要求 `CONTRACT.UPDATE` 且通过 `assertRecordWritable` 归属守门（ADMIN 放行，SALES/EXPERT 仅负责人），在 Serializable 事务内先 `FOR UPDATE` 锁行再校验状态为 DRAFT 并跑 `checkPublishable`（P2034 最多重试 3 次），不完整抛 422 `CONTRACT_INCOMPLETE` 并列出缺失项；审计记 `force:false`。强制发布 `force=true` 仅 ADMIN（否则 403）且 `reason` trim 非空（否则 422），跳过完整性门槛但仍仅允许 DRAFT，审计记 `force:true` + reason。两种路径都写 `MANUAL_PUBLISH` review log。详情页“检查并发布”按钮对 ADMIN 或有 `CONTRACT.UPDATE` 的负责人显示，弹窗内预告 `publish-eligibility` 缺失项，ADMIN 额外有“强制发布”勾选；另保留 ADMIN 只读的“检查是否可发布”按钮。
- **自动完结 `tryAutoClose`**：必须同时满足已过东八区服务止期（`endDate` 所在业务日结束，即次日 `00:00+08:00` 起；`lib/contract/schedule.ts#isContractPastEnd`）、有效开票净额 `≥ totalAmount - 0.01`、确认回款（`CONFIRMED + RECONCILED`）`≥ totalAmount - 0.01`。schema 中 `completionInvoiceRatio` 是默认 0.95 的预留存储字段，当前不参与任何计算、校验或自动完结；自动完结固定按 100% 足额减 0.01 容差判断。手动 `publish/close/reopen` 也统一走 `runTransitionInTx` 原子状态更新。
- **分期计划**：`installmentPlan` 提供且非 null 时，必须至少一期、每期金额为有限正数，整数分合计与合同总额差不超过 0.01；创建失败返回 422 `VALIDATION_FAILED` 且零写入。更新显式传 `[]` 同样 422，直接 service 传 `null` 可清空；调整 `totalAmount` 会复核事务内 locked 行的既有非空计划，未触碰计划时历史空数组/畸形非数组 JSON 不阻塞无关更新。合同“详细信息”页签只读展示阶段、金额、计划日期、条件及整数分合计/合同总额，不在编辑表单新增另一套计划编辑器。
- **过期未结清不强关**：宽限期自动强关（`tryAutoCloseOnOverdue`）早已移除；过期且钱/票未齐的合同保持 `ACTIVE`，由 `contract-stale-notify` 发提醒。历史 `reviewComment = overdue_terminated` 和消息枚举仅用于历史兼容。
- **手动完结与重开**：ACTIVE 详情页对 ADMIN 显示“完结”（提交 `reason="terminated"` 业务终止；service/API 另接受 `completed | expired` 供受控调用）。重开 `POST /api/contracts/[id]/reopen` 仅 ADMIN，将 CLOSED → ACTIVE，原因枚举 `recovered_from_fake_close | data_correction | reopen_for_payment | other`（`other` 必须填说明），写 `MANUAL_REOPEN` review log 与审计；详情页对 ADMIN（且有 `CONTRACT.UPDATE`）的 CLOSED 合同显示“重新打开”按钮与原因弹窗。
- **编辑与删除**：
  - 非 ADMIN 只能编辑 `DRAFT` 合同；ADMIN 可编辑 ACTIVE/CLOSED 字段（`status` 与 `customerId` 不从 PATCH 写入）。创建后客户不可换；负责人/签订人改为他人仅 ADMIN。
  - 合同编号 `contractNo` 手工录入（≤50 字），未软删行唯一；软删后同号可重建。
  - 总额调小时，若占额发票合计或已确认回款合计超过新总额（容差 0.01）拒绝保存。
  - 软删仅 ADMIN：非 `DRAFT` 发票或任何非 `PLANNED` 回款构成硬阻碍；附件、草稿发票、计划回款需显式勾选级联软删（同一个 `deletedAt`）。恢复走回收站预检。
- **续签**：新建时可传 `renewedFromId` 指向未删源合同（工作台/研判面板提供续签弹窗），生成新合同链并在详情展示“续签自/续签至”；不新增 `RENEWED` 状态，也不修改源合同状态。已产生续签合同后，源合同的逾期/临期待办不再出现。

### 6.2 发票状态机（6 态）

```text
                 submit                    issue（FINANCE/ADMIN）
DRAFT ───────────────────────▶ PENDING_FINANCE ───────────────────▶ ISSUED
 ▲                               │                                    ├── void（FINANCE/ADMIN，≤24h）──▶ VOIDED
 │            withdraw           ├── reject（FINANCE/ADMIN）          └── red-flush（FINANCE/ADMIN）──▶ RED_FLUSHED
 └───────────────────────────────┘         │                                    （另建一张负数 ISSUED 票）
                                           ▼
                                        REJECTED ── resubmit ──▶ PENDING_FINANCE
```

- **创建与合同状态**：普通创建要求合同 `ACTIVE`（DRAFT/CLOSED 均拒绝），并立即占用合同开票额度（初始状态 DRAFT）。ADMIN/FINANCE 可用 `force=true + forceReason` 在 CLOSED 合同上补建（仍落 **DRAFT**，后续照常 submit/issue），并写 `FORCE_BACKFILL_CREATE` 审计与备注标记。
- **编辑规则**：**所有角色（含 ADMIN）仅 `DRAFT` 或 `REJECTED` 可编辑**票面字段；待审须先撤回，已开票/红冲/作废不可直接改票面（防破坏红冲正负对或篡改已开发票）。`updateInvoice` 在事务内先锁合同再锁发票行、重读状态与归属后复检 R-08/R-11、重算税额，写 `InvoiceAuditLog(action=UPDATE)` 与 `audit(INVOICE_UPDATE)`；`contractId/invoiceNo/applicationNo/status/customerId` 不写入。可选字段支持传 `null` 清空。页面新建开票不再手工录入正式号（系统生成申请单号 `applicationNo`，正式号由财务在 `issue` 开具时录入）；后端 `createInvoice` 为兼容既有 API 调用仍保留可选 `invoiceNo`（省略时正式号落 `null` 并生成 `applicationNo`，显式传入则 trim 后查重写入，软删行仍占号）；`createInvoice`/`updateInvoice` 均写 `OperationLog` 审计。个人抬头不可开增值税专用发票（创建/编辑均校验有效组合）；专票在 submit/resubmit/issue 的状态机 precondition 内复核税号与抬头；`issue` 的 `invoiceNo` 服务端 trim 后非空（缺省回落票面已存值），电子票 20 位数字，`actualIssueDate` 为精确时间且不能晚于当前时间；`reject` 服务端同样强制非空原因。
- **issue 与自动计划**：电子专票/电子普票（`VAT_ELECTRONIC`/`ELEC_NORMAL`）开票时发票号必须匹配 `/^\d{20}$/`；`issue` 记录 `actualIssueDate/financeUserId`，通知申请人 `INVOICE_ISSUED`，并创建一笔票面全额的系统 `PLANNED` 回款（`paymentNo` 以 `-PLANNED` 结尾）。后续确认或手工占用额度时，`syncAutoPlannedPaymentsForInvoice` 把首张未用自动计划调为 `发票金额 − 已确认回款 − 其他手工 PLANNED`，多余自动计划取消（剩余 ≤0 全取消）。
- **reject / withdraw / resubmit**：`reject` 服务端强制非空原因并通知申请人 `INVOICE_REJECTED`；驳回后所有角色均可按草稿规则编辑，随后 `resubmit` 回 `PENDING_FINANCE`（重提复检 R-08 并显式计入本票）。财务处理前可 `withdraw` 回 DRAFT。
- **void 与 red-flush**：
  - `void` 仅 `ISSUED` 且距精确 `actualIssueDate` 不超过 24 小时（前端开票弹窗传精确到分钟的时间戳，不再截当天零点），必须填原因。成功后原票变 `VOIDED`、取消 `PLANNED` 回款（逐笔审计）；**已 `CONFIRMED/RECONCILED` 实收保持原状态、不清流水号、不自动改 `REFUNDED`**，如需真实退款由财务在回款单显式执行 `refund`。
  - `red-flush` 仅 `ISSUED` 且非红冲票，必须填原因。创建一张负金额、`ISSUED` 状态的负数票（红冲票正式号取入参 `redInvoiceNo` → `invoiceNo` → 缺省 `RED-<原申请单号>-<timestamp>`，红冲票也有自己的 `applicationNo`；两者 `linkedInvoiceId` 互指），原票变 `RED_FLUSHED`，取消 `PLANNED` 回款并写 `InvoiceAuditLog(action=RED_FLUSH)`；**同样不自动退款已确认实收**。红冲对 `+A / -A` 合计净额为 0，因此在尚未重开前，有效开票净额与 R-08 占额相对红冲前的 `A` 会立即减少 `A`（为重开正确发票释放额度）；详情页展示关联红冲票、关联回款、未收余额与 `InvoiceAuditLog` 记录。
  - **负数红冲票本身不能再作废或再红冲**（`assertNotRedFlushTicket`）。作废/红冲都不删除原行；发票没有独立 DELETE API，也不是回收站里可单独勾选的恢复类型（但合同软删时同批级联软删的 DRAFT 发票，会在恢复该合同且满足同批删除时间戳条件时被连带恢复）。

### 6.3 回款状态机（5 态）

```text
PLANNED ──confirm（FINANCE/ADMIN）──▶ CONFIRMED ──reconcile（FINANCE/ADMIN）──▶ RECONCILED
  │                                   │  ├── return（FINANCE/ADMIN，填原因）──▶ PLANNED
  │                                   │  └── refund（FINANCE/ADMIN，填原因）──▶ REFUNDED
  └──cancel（创建人/ADMIN/FINANCE）   └── refund ─────────────────────────────▶ REFUNDED
      → CANCELLED
RECONCILED ──refund（填原因）──▶ REFUNDED
CANCELLED、REFUNDED 为终态
```

- **普通登记**：需 `PAYMENT.CREATE`；合同必须 `ACTIVE`；登记时 `invoiceId` 仍是单一默认挂票（属于该合同且 `ISSUED`；不传即合同级回款），**一笔回款的多票分配在入账后通过分摊明细编辑完成**。新记录默认 `PLANNED`。登记阶段预检 R-11/R-12（计入有效分摊已收与手工 PLANNED，排除系统 `-PLANNED`），避免堆积超额待确认单。到账日不能是未来时间，金额最多两位小数。
- **确认**：`PLANNED → CONFIRMED` 必须提供 `bankRefNo`（可更正到账日和收款方式，到账日不得晚于当前时间），复核流水号查重与 R-11/R-12，通知合同负责人、登记人和管理员 `PAYMENT_RECEIVED`，随后同步系统预建计划。
- **首次确认时点与历史已收**：`confirmedAt` 在首次进入 `CONFIRMED` 时写当前时刻；`CONFIRMED → RECONCILED`、对账匹配和多票分摊编辑保留原值，force 直接确认也写操作当前时刻而非回填的 `receivedAt`。退回、退款、取消及 unmatch 恢复到非实收状态时清空；重新确认写新的当前时刻。历史 asOf 有效已收统一要求当前仍为 `CONFIRMED/RECONCILED` 且未软删，并以 `COALESCE(confirmedAt, receivedAt) <= asOfEnd` 截止，防止事后回溯 `receivedAt` 污染历史。迁移 #73 对存量实收行用 `COALESCE(reconciledAt, receivedAt)` **近似回填**（RECONCILED 优先对账时点，CONFIRMED 用到账时点）；该历史口径只反映“当前仍有效的已收在何时进入实收池”，不会把后来退款/退回的记录在过去时点重新演出为已收。
- **退回重录 vs 退款**：`return`（CONFIRMED → PLANNED）只纠正流水号/到账日/方式录入错误、不产生资金流，并给原登记人发 `PAYMENT_RETURNED` 站内信（含原因）；金额不可在退回后修改，金额错误须取消未确认单重登。`refund`（CONFIRMED/RECONCILED → REFUNDED）代表实际资金退回，清掉对账人/对账时间并同步系统计划；`refund` 在 precondition 内按合同→发票（含分摊票并集排序）→回款加行锁后检查存在未软删且 `matchStatus IN (AUTO_MATCHED, CONFIRMED_MATCHED, MANUAL_MATCHED)` 的银行流水时抛 409 `CONFLICT` 要求先取消对账匹配（两条退款路径与 `refundPaymentInTx` 共用 `refund-guard.ts`）。两者都必须填原因；`refund`/`return`/`cancel`/`refundPaymentInTx` 都在同事务删除该回款全部 `PaymentAllocation` 行、保留 `Payment.invoiceId` 原值，并对旧分摊票 ∪ 原 `invoiceId` 全集同步系统计划（因此重确认时无 allocation 行，按保留 `invoiceId` 全额回退计入；部分分摊过再退回重确认的发票贡献会变为整笔回款额）。确认/取消/退款/退回均触发系统计划自愈同步，金额计算统一走 Decimal。
- **多票分摊与有效已收口径**：`PUT /api/payments/[id]/allocations`（service `server/services/payment/allocation-service.ts#replacePaymentAllocations`）要求 `PAYMENT.UPDATE` 且角色为 `FINANCE/ADMIN`，回款须未软删且为 `CONFIRMED/RECONCILED`；目标发票须未软删、`ISSUED` 且**与回款同一合同（跨合同一律 422）**。每行 `amount > 0`、≤2 位小数、同 `invoiceId` 不重复（服务层业务错误 422，Zod 负责结构/长度/类型校验），合计 `≤ payment.amount + MONEY_TOLERANCE`（0.01）。事务用 `runWithKickScope` + Serializable（最多 3 次重试），严格锁顺序 **Contract → Invoice（新旧分摊与 `invoiceId` 并集按 id 排序）→ Payment**；锁后重读并集发现未锁新票则回滚重试，绝不持 Payment 锁再等新 Invoice 锁。逐张受影响发票用“排除本回款旧贡献的有效已收 + 本次贡献”复核 R-11，任一超额整事务回滚。写入规则无歧义：`0` 行删除全部行且 `invoiceId = null`；`1` 行写 1 条分摊且 `invoiceId` 同步为该票（即使只分摊部分金额，本票贡献也是该行金额而非整笔）；`≥2` 行逐行写入且 `invoiceId = null`。审计 `PAYMENT_ALLOCATIONS_UPDATE` 记录前后明细，并按受影响发票重算系统预建计划（`syncAutoPlannedPaymentsForInvoice` 将因足额入账自动归零为 `CANCELLED`/`amount=0` 的系统行纳入候选，实收减少时恢复首行为 `PLANNED` 目标剩余并写 `PAYMENT_PLAN_AUTO_ADJUST`；手工取消保留正金额的行不恢复且不计入手工 PLANNED 占用）。**统一有效已收规则**（`server/services/payment/allocation.ts`）：仅计未软删且 `CONFIRMED/RECONCILED` 的 Payment——有 allocations 行只按行累加且完全忽略 `Payment.invoiceId`，无 allocations 行才回退 `invoiceId` 整笔 `amount`（纯 reducer 与 DB helper 绝不先过滤嵌套 allocations 再判空，杜绝回退双算）。该口径统一用于 `getInvoice`（`confirmedPaidAmount/unpaidAmount/remainingPayableAmount`）、`listInvoices.remainingPayableAmount`、登记/确认/对账 R-11、`syncAutoPlannedPaymentsForInvoice`、账龄 base/position/by-customer/by-owner/趋势/年度与快照 job；发票详情关联回款列表同时纳入直接挂票和分摊指向本票的回款，展示 `allocatedAmount`（计入本票金额）与原 `paymentAmount`（整笔金额）。**合同实收 R-12 与合同/客户回款统计仍按未软删 `CONFIRMED/RECONCILED` Payment 总额（未分配余额属于合同现金）**。对账 `writebackPaymentOnMatch` 从不修改 `Payment.invoiceId`，因此多行分摊回款匹配只链接银行流水、不改分摊；`unmatch` 快照恢复到非 `CONFIRMED/RECONCILED`（如 `PLANNED`）时同事务清分摊并同步计划，恢复到 `CONFIRMED/RECONCILED` 时分摊保留。迁移 `202612311305` 已把存量未软删 `CONFIRMED/RECONCILED` 且 `invoiceId` 非空回款回填为整笔 `PaymentAllocation`（`id='pa_'||paymentId`、`ON CONFLICT DO NOTHING` 幂等）；此后**不要绕过 service 用 SQL 直接改已入池 `Payment.amount/invoiceId` 而不维护分摊行**，否则分摊行作为真源不会随 `Payment.amount` 自动缩放。`DESIGN` 的“`PaymentAllocation` 已 DROP”仅指 `20260622` 历史事件，现行表已由 #72 重建并启用。
- **force 补录回款**：ADMIN/FINANCE 传 `force=true + forceReason`（UI 在 `CLOSED` 合同展开“完结补录”），要求非空且未重复的 `bankRefNo`，**直接落 `CONFIRMED`** 并立即计入合同已回款、即时收缩系统预建计划、发 `PAYMENT_RECEIVED` 和写 `PAYMENT_FORCE_BACKFILL` 审计；创建在事务内先取 trim 后流水号的 `advisory(ref)` 锁再按 Contract → Invoice 顺序锁行（与普通 confirm/对账一致的全局锁顺序 `advisory(ref) → Contract → 排序 Invoice → Payment`，消除持合同锁再等 advisory 的 AB-BA 死锁），流水号统一 trim 值用于锁键、查重与落库后复核 R-11/R-12，防止并发 `force` 超额，`origin` 记为 `FORCE_BACKFILL`。普通登记 `origin=MANUAL` 并写 `PAYMENT_CREATE` 审计。DRAFT 合同即使 force 也不允许。

### 6.4 两套发票金额口径（最容易混淆）

统一定义在 `lib/invoice/amounts.ts`：

| 常量 | 包含状态 | 用途 |
|---|---|---|
| `INVOICE_LIMIT_COUNTED_STATUSES` | `DRAFT`, `PENDING_FINANCE`, `ISSUED`, `RED_FLUSHED`（红冲原票 +A 与红冲负票 `ISSUED` −A 净 0） | R-08 占合同开票额度；防止提交后从额度里“隐身”；`REJECTED` 与 `VOIDED` 不占额 |
| `INVOICE_ISSUED_AMOUNT_STATUSES` | `ISSUED`（含负数红冲票）、`RED_FLUSHED`（原票 +A） | 合同“已开票”展示、自动完结开票足额判断、开票净额统计；红冲对净额为 0 |

### 6.5 核心规则清单（沿用历史 R 编号，编号稀疏是有意的）

| 规则 | 现行实现 | 主要错误表现 |
|---|---|---|
| R-01 信用代码 | 可选；填写时 trim+大写并过加权校验（`isValidCreditCode`）；未软删客户间唯一（DB 部分唯一索引 + service 查重） | Zod 格式错 HTTP 400 `VALIDATION_FAILED`；重复由 service 抛 422 `VALIDATION_FAILED` |
| R-04 发布条件 | 自动发布要求关键字段齐备且 `attachments.length ≥ 1`；不满足静默跳过 | `publish-eligibility` 返回 `{status, eligible, missing[]}`；手动 publish 正常发布在锁内复查同一门槛（不完整 422 列出缺失项），`force=true` 仅 ADMIN 可跳过（见 §6.1） |
| R-07 合同自动完结 | 已过东八区服务止期（止期次日 0 点起）且开票净额与 `CONFIRMED+RECONCILED` 回款均 `≥ totalAmount - 0.01` | 自动任务条件不符 `SKIPPED`；手动 close 状态不符 403 `ENTITY_IMMUTABLE` |
| R-08 合同开票限额 | 占额口径累计 + 本票 `≤ totalAmount + 0.01`；创建、改金额、提交、重提、开票均复检；`FOR UPDATE` 锁合同行防并发双过 | 422 `INVOICE_OVER_LIMIT`；合同状态非 ACTIVE 为 422 `CONTRACT_STATUS_INVALID` |
| R-09 发票号码合规 | `applicationNo` 全表唯一；正式号 `invoiceNo` 部分唯一（仅非空值，含软删行）；两类电子票 issue 时须 20 位数字；专票 submit/resubmit/issue 须有 15/17/18/20 位字母数字税号且不得为个人抬头 | 422 `INVOICE_INFO_INVALID` 或 422 `VALIDATION_FAILED`（撞唯一） |
| R-10 银行流水号唯一 | 仅未软删且 `CONFIRMED/RECONCILED` 的 `bankRefNo` 不可重复；confirm/force/匹配写回前均先取 `advisory(ref)`（锁键统一为 trim 后 `bankRefNo`）再按行锁顺序加锁，禁止先持 Contract/Payment 行锁再取 `advisory(ref)`；PLANNED 可重复 | 409 `PAYMENT_DUPLICATE_REF`；confirm 缺流水号 400 `VALIDATION_FAILED` |
| R-11 发票回款上限 | 按统一有效分摊已收累计（有 allocation 按行、无 allocation 回退 `invoiceId` 全额）`≤ invoice.amount + 0.01`；登记预检计入手工 PLANNED，confirm/对账写回/分摊编辑按受影响票逐张复核 `otherPaid + proposed`，锁合同/发票/Payment 行防并发超限 | 422 `PAYMENT_OVER_INVOICE` |
| R-12 合同回款上限 | 合同下未软删 `CONFIRMED/RECONCILED` Payment 总额 `≤ contract.totalAmount + 0.01`（含尚未分配到发票的回款现金），登记预检含手工 PLANNED；**不因分摊合计 `< payment.amount` 降低合同实收** | 422 `PAYMENT_OVER_CONTRACT` |
| R-14 客户删除保护 | 仅 `ACTIVE` 未删合同阻止客户软删；历史合同保留不级联删；软删后释放信用代码供未删新客户使用 | 403 `ENTITY_IMMUTABLE`（预检接口返回 `canDelete:false` 与原因） |
| R-16 通用状态迁移 | 合同/发票/回款状态迁移统一走 `status-machine.ts` 原子状态条件更新 + 事务内审计/日志/事件 | 默认 403 `ENTITY_IMMUTABLE`；未登录 401 `UNAUTHORIZED`；无权限 403 `FORBIDDEN`；不存在 404 `NOT_FOUND` |

### 银行流水导入与对账规则（现行口径）

- **导入与批次**：CSV/TXT 去 BOM 后 `TextDecoder('utf-8', {fatal:true})` 失败回退 `gb18030`；CSV 与 xlsx 行挂非枚举 `__sourceRow` 源物理行号（空行跳过后保留原行号，JSON 粘贴传 `sourceRows`）。金额负数/括号负数解析为 `direction="OUT"` 正绝对值，支持借贷方向列覆盖与借贷分列（单边 0 忽略）；日期固定东八区解析并保留 ISO 毫秒。去重键 `BankTx_Dedupe_Key` 为 `(accountNo, bankRefNo, transactionDate, amount, direction, currency)`。导入逐行插入（P2002 跳过、非 P2002 只回安全文案并服务端记日志），完成后在事务内 upsert `BankImportBatch` 四计数并 `audit(RECONCILIATION_IMPORT)`；模板 `GET /api/reconciliation/import-template` 主 sheet 仅表头。`RECONCILIATION.*` 写操作与导入仍叠加 FINANCE/ADMIN service 硬门。
- **`RECONCILED` 的两个来源**：回款进入 `RECONCILED` 有两个来源——① 对账中心金额一致匹配（`confirmMatch`/`manualMatch`）；② 回款详情页线下“对账”按钮（`paymentAction` `reconcile`，`CONFIRMED → RECONCILED`）。不要写成“只有对账中心匹配才推进 RECONCILED”。
- **两步自动匹配**：`autoMatchTransaction`/`autoMatchBatch` 只处理 `direction="IN"` 的 `UNMATCHED` 流水（OUT 拒绝单条自动匹配，批量只扫 IN，单批上限 200 且返回独立 `failed` 计数与 `scanned/batchLimit`）。候选排除已有活跃匹配流水的回款（`MATCHED_STATUSES`），系统 `PLANNED` 计划豁免 ±7 天 `receivedAt` 窗口；候选池分普通窗口池 150 + 系统计划池 50 两池共 ≤200 后评分排序截断（防新系统计划挤掉窗口内普通候选），无假“历史模式 +3”（满分恰 100），短于 4 字子串不给 0.9 相似度。高置信自动匹配在事务内按 `BT→Contract→Invoice→Payment` 加锁并锁后复核回款未软删且仍处 `PLANNED/CONFIRMED`（与并发退款互斥，防绑到已退款回款），再条件 `updateMany` 把流水置 `AUTO_MATCHED`（不改 Payment、不发 `PAYMENT_RECEIVED`），写审计并发 `entityKey` 带时间戳的通知（取消后再匹配可再次通知），事务经 `runWithKickScope` 提交后推送。
- **确认/手工写回**：源流水只允许 `UNMATCHED` 或 `AUTO_MATCHED`（同目标幂等返回；已确认匹配改绑其他回款或 `AUTO_MATCHED` 改选不同回款均 422 提示先 `unmatch`；`IGNORED` 先 `unignore`）。事务封装 Serializable + P2034/40001 重试 + `runWithKickScope`，锁顺序为 `BankTransaction` 行 → advisory(ref) → `Contract` → `Invoice` → `Payment` 行并锁后重读 Payment 状态；`assertPaymentNotOccupied` 与 `BankTransaction_active_payment_uidx` 部分唯一索引双重保证一个回款最多被一条活跃流水占用，P2002 占用冲突在外层映射为友好 422 `ApiError`。金额一致（≤0.01）推进 `RECONCILED`；金额不一致创建 `AMOUNT_MISMATCH`（`difference` 存带正负号的 `流水-回款`，绝对值 >100 `HIGH`，复用同流水 OPEN 差异不重复建），`PLANNED` 回款推进 `CONFIRMED`（非 `RECONCILED`），已 `CONFIRMED` 保持 `CONFIRMED`；仅 `PLANNED` 新入池发 `PAYMENT_RECEIVED`（`entityKey=PAYMENT_RECEIVED:<paymentId>` 与回款 confirm 一致）并同步系统计划。完整快照以 `paymentPrevStatus` 与 `paymentPrevReceivedAt` 同时非空判定；无快照或半快照首次确认写入/补齐完整五项快照，完整快照绝不覆盖。
- **解绑/忽略/差异/退款**：`unmatch` 仅允许非 `UNMATCHED`（`UNMATCHED` 422）；无完整快照（含历史只有 `paymentPrevStatus` 的半快照）或源状态 `IGNORED` 时只重置流水表绝不动 Payment；有完整快照且回款仍处 `CONFIRMED/RECONCILED` 按快照精确恢复五项字段并同步计划，关联 `OPEN` 差异自动 `RESOLVED`。解绑恢复至 `CONFIRMED/RECONCILED` 且原 `prevBankRefNo` 非空时，在 Contract 锁前按序取 `advisory(prevRef)` 并锁后复查 R-10，若已被其他已确认/已对账回款占号则抛 409 `PAYMENT_DUPLICATE_REF` 整事务回滚、保留原匹配。`ignore` 仅 `UNMATCHED`（已忽略幂等）写审计；`unignore` 仅 `IGNORED → UNMATCHED` 写审计不动 Payment（前端恢复忽略按钮调用 `unignore`）。`resolveDiscrepancy` 用 `updateMany({id, status:'OPEN'})` 原子防重 + 审计（重复 409、不存在 404）。退款前置行锁检查活跃匹配流水存在即 409。

## 7. 附件、对象存储与访问控制

代码位于 `server/storage/{minio,presign}.ts`、`app/api/files/**` 和 `lib/client/upload-client.ts`。历史函数名 `uploadFileToMinIO` / `presignUpload` 容易误导，**现行传输不走浏览器直连 MinIO 的 presigned URL**：

1. 前端选择文件，先按 `lib/validators/upload.ts` 检查大小和 MIME（`validateUploadFileMeta` / `uploadListReadyRule`）。
2. `POST /api/files/presign-upload`（登录态）：校验文件名（1～255 字）、MIME 白名单、1B～20MiB 大小，以及绑定目标写权限；创建 `Attachment` 行并分配 `objectKey`，返回 `{ attachmentId, url: "/api/files/upload/<id>", objectKey, expiresAt }`。若 MinIO 未完整配置返回 503；权限/MIME/大小非法在连存储前先返回对应 4xx。
3. 浏览器携带 session cookie 向返回的同源 `url` 发起 `PUT`（raw body）。`/api/files/upload/[id]` 再次要求登录且**仅该 Attachment 的 `uploadedById` 本人**可写，检查记录创建时间距今不超过 5 分钟、文件大小与声明完全一致，然后用 S3 SDK `PutObjectCommand` 写入私有桶，成功后写入 `uploadCompletedAt`。presign 刚建但未完成 PUT 的行 `uploadCompletedAt` 为 NULL，不能绑定合同/发票。
4. 保存业务表单时提交附件元信息（`id/name/mimeType/size/url` 等），service 把 tmp 附件绑定到 `contractId`/`invoiceId` 并刷新 JSON 快照；表单校验规则会拦截仍处于 `uploading` 或 `error` 状态的附件项。
5. 下载/预览调用 `POST /api/files/[id]/presign-download` 获取元数据与相对地址 `/api/files/raw/<id>`，再 GET 该地址；raw 路由校验软删状态与读取权限，从 MinIO 流式返回（带 RFC 5987 `filename*`、`nosniff`、`private, max-age=60`），并写 `ATTACHMENT_DOWNLOAD` 审计。

### 存储路径与限制

- `objectKey` 规则：
  - 合同：`contracts/<contractId>/<yyyy>/<mm>/<attachmentId>-<safeName>.<ext>`
  - 发票：`invoices/<invoiceId>/<yyyy>/<mm>/<attachmentId>-<safeName>.<ext>`
  - 员工档案：`employee-profiles/<employeeProfileId>/<yyyy>/<mm>/<attachmentId>-<safeName>.<ext>`
  - 尚未绑定：`tmp/<yyyy>/<mm>/<attachmentId>-<safeName>.<ext>`
- 允许 14 种 MIME：PDF、doc、docx、xls、xlsx、JPEG、PNG、WebP、GIF、BMP、TIFF、`text/plain`、`text/csv`、ZIP。明确拒绝 SVG、HTML、JS、音视频和可执行文件（防 XSS/脚本风险）。单文件硬上限 `20 MiB`；Nginx 只为 `location ^~ /api/files/upload/` 放宽到 `25m`，其余请求 `2m`。
- `category`：`GENERAL`（默认）、`AVATAR`、`ID_CARD_FRONT`、`ID_CARD_BACK`、`CERTIFICATE`；`isDeliverable=true` 表示合同交付物。

### 附件 ACL 摘要

- **绑定目标写权限（非交付物）**：ADMIN 全通；合同附件限合同负责人、签订人或 FINANCE；发票附件限 FINANCE、发票申请人/创建人、所属合同负责人/创建人；员工档案附件限档案本人或 ADMIN。未绑定任何目标的 tmp 附件允许上传者本人使用。
- **交付物（`isDeliverable=true`）**：必须关联合同，写管理权限仅 ADMIN、合同签订人、合同负责人。详情页交付物上传/删除 UI 同口径。
- **读取权限**：上传者本人可读（但父合同/发票已软删时附件一并不可读）；档案附件（含反向关联的头像/证书附件）仅档案本人 / ADMIN / OPS；绑定合同/发票的附件对拥有对应父资源 `READ` 权限的角色开放（ADMIN/FINANCE 也可读）；**纯 tmp 未绑定附件只限上传者本人**（其他角色包括 FINANCE 不提前放行）。员工档案 PII 附件不能因“业务读开放”被其他角色绕过。
- **删除**：逻辑软删 `Attachment.deletedAt`，MinIO 对象保留；附件软删同时删除关联 `ContractOcrResult` 并清理合同/发票 JSON 快照。交付物删除走交付物权限；**已 `ISSUED` 发票的附件非 ADMIN 不可删除**；其余普通附件上传者本人、合同负责人、发票申请人/创建人/合同负责人/创建人或 ADMIN 可删；员工档案已挂 `employeeProfileId` 的附件，除上传者本人外仅 ADMIN 可删。回收站可恢复 `Attachment`（对象仍在 MinIO）。
- **孤儿 tmp 运维清理**：`scripts/ops/cleanup-orphan-attachments.ts` 默认 dry-run，`--apply` 才按 `uploadedAt` 超过 7 天（可调）软删未绑合同/发票/档案且未被任何快照、头像、证书、OCR 或 AiTask 引用的 `tmp/` 行；软删父记录的 JSON 引用仍受保护，`--ids` 提供最多 1000 个白名单。分批事务复查新引用并逐行写 `ATTACHMENT_ORPHAN_CLEANUP`；不新增 JOB_DEFINITIONS，不物理删除 MinIO 对象，也不删除 OCR/父记录。完整命令与 DTO 说明见 [scripts/README.md](../../scripts/README.md)。

## 8. 通知、公告、发布记录与全局搜索

### 8.1 站内消息与 SSE

- **写入与事件**：`MessageType` 是 Prisma + PostgreSQL 原生 enum，必须与 `lib/types/enums.ts#MESSAGE_TYPE`、`server/events/bus.ts` 的 `DomainEventType` 和迁移 enum 值保持同步（新增 `PAYMENT_RETURNED` 见迁移 `202612311300`）。业务事件经 `bus.emit` 写入 `Message`，按 `MessagePreference` 过滤接收人；`@@unique([entityKey, receiverUserId])` 配合 `skipDuplicates` 去重，`emit` 返回**真实插入条数**（全重复返回 0 且不广播旧行）。状态机 `runTransitionInTx` 透传 `entityKey`。事务内 `emit` 通过 ALS 作用域（`runWithKickScope`）按事务隔离收集待推送接收人，**仅在该事务 commit 后**推送 `kick`，回滚丢弃且不串扰并发事务；非事务路径正确识别 `PrismaClient.$connect` 立即推送（不依赖 `flushPendingKicks`），SSE hub 运行态挂在 `globalThis` 防 HMR 僵尸订阅。
- **通知中心 UI 契约**：`/messages` 只有 **全部（`/messages`）/ 未读（`?tab=unread`）/ 已读（`?tab=read`）/ 公告（`?tab=announcements`）** 四个页签。`archive`、`recycle` 或未知 `tab` 参数回退“全部”。`app/(app)/announcements/page.tsx` 307 跳到 `/messages?tab=announcements`，公告详情 `/announcements/[id]` 保留独立路由。
- **刻意不展示的用户入口**：当前 `/messages` 页面不提供订阅设置、高级筛选、批量勾选、清空已读或用户侧归档/回收站入口。后端兼容 API（preferences、recycle、archive restore、batch 等）仍存在，不能因 API 存在就写进普通用户操作手册。
- **分页与实时一致性**：`GET /api/messages` 不带 `cursor` 参数时走 `page/pageSize` 并返回 `total`；URL 显式包含 `cursor`（首页允许 `?cursor=` 空串）即走游标模式返回 `nextCursor`。铃铛抽屉用游标“加载更多”，关闭抽屉不拉取；顶部 `DashboardShell` 只挂载一次实时订阅，页面与抽屉共享乐观已读缓存，点击消息链接乐观标已读且不阻塞跳转。
- **未读统计口径**：铃铛与未读页签只统计本人未软删 `Message.readAt IS NULL`；公告未读单独按 `AnnouncementRead` 回执计算，公告不会给每个角色用户批量插 `Message` 行。

### 8.2 公告权限与已读回执

- **可见性**：公告满足未软删、`targetRoles` 为空或包含当前角色 code、当前时间在 `effectiveFrom/effectiveTo` 范围内（两端可空，UI 按起日 00:00 / 止日 23:59:59.999 组装并校验起止顺序），按 `pinned desc, publishAt desc` 排序。有 `ANNOUNCEMENT.READ` 即可读。
- **发布与维护**：发布需 `ANNOUNCEMENT.CREATE`（默认 ADMIN、OPS）；改删需对应 `ANNOUNCEMENT.UPDATE/DELETE` **且**是发布人本人或 ADMIN（默认只有 OPS 拥有非 ADMIN 的公告 CRUD，所以 OPS 也不能改删他人公告，服务端明确拒绝）。
- **阅读回执**：进入详情或触发 `POST /api/announcements/[id]/read` 时用 `createMany({ skipDuplicates: true })` 原子写 `(userId, announcementId)`，保留首次 `readAt`，防 StrictMode 并发撞唯一索引。
- **已读名单**：`GET /api/announcements/[id]/reads` 允许发布人本人 / ADMIN / OPS（且有 `ANNOUNCEMENT.READ`）；应读分母为当前 ACTIVE、未软删、非 system 且角色命中 `targetRoles` 的用户数。

### 8.3 更新日志（AppRelease）

- **写入唯一路径**：`scripts/release/publish.ts`（部署自动调用或手动 `npm run release:publish`）。读取 `package.json` 版本，从上一 release tag 到 HEAD 取 commit、过滤 `chore(release)`/`docs(release)` 等噪音后生成标题/概要/正文，`source=GIT_COMMITS` 落库；同版本未软删记录已存在则跳过。无新建发布 API，页面只读。
- **阅读与弹窗**：有 `APP_RELEASE.READ` 的登录用户在头像菜单“更新日志”看分页列表、搜索版本号/关键词、展开标记已读或全部已读。登录后若有未读最新发布，`DashboardShell` 弹窗提示；`important=true` 影响视觉权重和筛选，不改变主列表 `publishedAt desc` 时间线。
- **阅读统计**：`APP_RELEASE.UPDATE` 可看某条版本的应读/已读/未读人数、已读率与两份名单；分母为 ACTIVE、未软删、非 system 用户。`AppReleaseRead` 的 `readAt` 以首次阅读为准（`upsert update:{}` / `createMany skipDuplicates`）。

### 8.4 全局搜索

- 搜索条对输入防抖 300ms，关键词 trim 后 **2～50 字符** 才查库；输入转义 `\ % _` 防止 LIKE 通配符注入。客户、合同、发票、回款四组各返回前 5 条预览和命中总数，保留最近 5 条本地历史（localStorage）；桌面支持 `Ctrl/Cmd + K` 聚焦。
- **权限与可见性**：逐组检查对应资源 `READ`（无权限组不查库返回空），排除软删记录；**读开放**，不按 owner 过滤，与业务列表一致。“查看全部”跳对应列表 `?keyword=...`。
- **自然语言条件**：`server/services/search/natural-language-search.ts` 在本地解析中文时间范围（东八区业务日历、周一为一周起点）、金额比较/区间、类别与状态词；解析出结构化条件后生成受控 where 并回显识别标签。状态词只在目标类别状态域匹配时应用，域不兼容的类别宁可不返回也不剥离状态硬查；不调用外部 LLM。

## 9. 统计、风险评分与 AI

### 9.1 工作台与统计口径

- **权限与行范围**：统计读取要求 `STATISTICS.READ`，导出要求 `STATISTICS.EXPORT`；钻取同时要求目标资源 `READ`（合同类 `CONTRACT`、发票/应收类 `INVOICE`、回款类 `PAYMENT`）。`SALES/EXPERT` 的统计按本人负责的 `ownerUserId`（部分个人业绩口径含签订人，按具体 service 注释）收窄，`meta.rowRestricted` / `scopeLabel` 明示范围；其他默认角色为全公司口径。
- **基础时间字段**：新签合同按 `Contract.signDate`（合同额）；开票流量按 `Invoice.actualIssueDate`（有效开票净额口径 `ISSUED + RED_FLUSHED`，负数红冲票形成抵减并单列 `negativeCount`）；回款流量按 `Payment.receivedAt`（`CONFIRMED + RECONCILED`）。统计默认排除 `isLegacyZeroAmount=true` 的历史 0.01 占位合同（合同列表提供显式开关查看，统计不混入）。
- **区间与同期对比**：工作台和统计总览支持 `month`（默认本月）/`quarter`/`year` 预设或自定义 `from/to`（东八区 `YYYY-MM-DD` 或带时区 ISO）；KPI、趋势、新增客户、区间末应收、钻取和导出共用同一个解析后的 `[from, to]`。切换区间加载中时页面保留上次成功结果并明确提示当前屏幕区间，防止误把旧数据当新区间导出。
- **时点应收三类互斥拆分**（`server/services/statistics/receivable-position.ts`）：按统计时点把 `ISSUED` 且剩余未收 `> 0.01` 的发票分为 **数据质量隔离（DQ）/ 未到期 / 逾期**。`due` 基准取 `dueDate ?? actualIssueDate`；判定顺序 **DQ 优先于未到期与逾期**，保证三类合计等于未收总额。逾期天数按东八区业务日历日差计算，分四桶 `0-30`、`31-60`、`61-90`、`90+`，基准日晚于时点的不算逾期。

### 9.2 各统计子模块

| 模块/路由 | 口径与交互要点 |
|---|---|
| 工作台 `/dashboard` | 区间流量（新签/开票净额/回款、上一等长区间对比、趋势）+ 时点应收三类构成 + 生效合同履约（开票/回款进度）+ 风险行动 + 客户贡献；应收时点取解析后区间止点 `resolved.to`（预设区间即当前时刻），应收卡片与 `GET /api/dashboard/drilldown`（bucket `all/overdue/not-due/dq/...`）按同一时点计算，自定义历史区间后来才到账的回款不提前扣减 |
| 总览 `/statistics/overview`（`/statistics` 重定向至此） | 区间流量 KPI、同群新签转化（这批合同后续累计开票/回款）、区域/客户贡献（Top 10 + 其余合计行与总盘对账）、客户类型/规模画像、逾期速览；`GET /api/statistics/drilldown` 支持客户或区域过滤（互斥） |
| 年度总结 `/statistics/annual-summary` | 指定自然年公司/个人年度同比、月度趋势、新签与续签拆分、Top5 客户集中度、团队/客户/区域/服务类型、期末逾期应收与 DQ 隔离提示；导出 Excel 明细/汇总与浏览器打印 PDF；附白名单事实的 AI 经营解读 |
| 年度经营回顾 `/annual-review/[year]` | 全屏分幕故事动画（10 幕，约 116 秒，Portal 挂 `document.body`），全公司年度同比、月度趋势与峰值、首签/存量客户拆分、服务 label 合并、区域覆盖、团队/客户榜（实名榜分级）、回款季度与年末逾期四桶；详见下方约定 |
| 账龄分析 `/statistics/aging` | `basis=due`（默认，`dueDate ?? actualIssueDate`）或 `issue`（`actualIssueDate`）；只把已到基准日且未收 >0.01 的有效已开发票放进逾期四桶，支持桶/客户/负责人/合同/最低金额筛选。Tab：明细（发票号旁有催收直达链接）、按客户、按业务人员、未开票合同。未开票合同 Tab 判定为 `ACTIVE` 且 `INVOICE_ISSUED_AMOUNT_STATUSES`（`ISSUED`+`RED_FLUSHED`）净额 ≤ `MONEY_TOLERANCE`（0.01），按合同生效日 `startDate` 与当前日的东八区 `businessDayDiff` 计算 `daysSinceStart`（接口返回字段已由 `daysSinceSign` 更名，`signDate` 仍返回仅作展示，列表按 `startDate` 升序），`daysSinceStart > thresholdDays` 标超期；`thresholdDays` 未显式传时读在线 `linkage.noInvoiceDays`（UI 不传死 30，显式 query 支持 1～365），并透传共享 `customerId/ownerUserId/contractId`（与统计 owner 隔离取交集）。账龄趋势（默认近 30 天，1～180 天）全局角色优先读 `AgingSnapshot`（缺失日期按东八区业务日一次性批量取发票/OPEN 隔离 DQ/含完整 allocations 的有效回款后由纯函数逐日分桶，查询次数恒定不随天数增长），SALES/EXPERT 为保行范围不用全局快照、恒按 owner 范围批量实时计算；趋势与快照按东八区业务日末时点计算（已收 cutoff 为 `COALESCE(confirmedAt, receivedAt) <= 当日末`，过滤在回款级先于分摊归属）。未开票 Tab、合同工作台待办、合同详情预警、工作台行动项与 `daily-linkage-check` 共用 `linkage-checks.ts` 同一 evaluator（`startDate` + 东八区 `businessDayDiff` + 净 `INVOICE_ISSUED_AMOUNT_STATUSES` ≤ `MONEY_TOLERANCE` + 严格 `daysSinceStart > thresholdDays`，阈值 1～365 整数）。账龄 Excel 导出明细按服务端 200 行分页循环聚合至导出上限 `MAX_ROWS`，不再因单页 200 上限静默截断为 200 行。页面 `position` 字段固定给 due 口径三类应收全量位置，不受分页和桶筛选影响。统计路由数值 query 参数统一在 `lib/validators/statistics.ts` / `lib/validators/invoice-dq.ts` 用 Zod `coerce.number().finite().int()` 与范围校验，NaN/负数/越界一律返回 400 |
| 业绩排行 `/statistics/performance` | `dimension=owner`（负责人）、`signer`（签约人，默认）、`region`（区域，剔除“未填写”排行行但脚注展示未填写客户数）；指标合同额/已开票/已回款/合同数；区间 month/quarter/year 或自定义；点击行开明细抽屉或区域客户跳转；导出 xlsx 和打印 HTML（浏览器另存 PDF），需 `STATISTICS.EXPORT` |
| 异常数据 `/statistics/data-quality` | 展示 `OPEN/RESOLVED` 记录、问题发票数和涉及金额，无逐条手工“标记已处理”按钮。四类 `issueCode`：`PENDING_INVOICE_NO`（占位发票号，隔离账龄）、`NO_INVOICE_REQUIRED`（内部无票收据，隔离）、`INVALID_AGING_DATE`（异常账龄日期，隔离）、`DUPLICATE_INVOICE_NO`（历史重复号，**只打标不隔离**）。具 `INVOICE.UPDATE` 且角色为 `ADMIN/FINANCE` 的用户可见“重新检测数据质量”：先调 `POST /api/statistics/invoice-data-quality/reclassify`（`apply:false` 默认预览、零写入），弹窗展示现有 OPEN 与目标命中汇总及将新增/重开/自动关闭/明细更新条数，确认后 `apply:true` 在 Serializable 事务内重读最新数据原子写入并刷新列表与卡片，写 `INVOICE_DQ_RECLASSIFY` 审计（含 before/after OPEN 汇总）。CLI `scripts/data-quality/classify-invoice-dq.ts` 与在线 service 共用 `lib/invoice/data-quality.ts` 分类与规划函数；`backfill-invoice-dq-dates.ts` 仅处理 `OPEN INVALID_AGING_DATE` 的 `ISSUED` 发票，只覆盖早于 2000-01-01 的异常日期字段（不改正常字段），事务内行锁重读后更新、关闭仍异常的 OPEN 问题并写 `INVOICE_DQ_DATE_BACKFILL` 审计 |

#### 年度经营回顾动画与登录提醒（`server/services/annual-review/`）

- **活动窗口**：每年东八区 `1 月 1 日 00:00:00.000` 至 `1 月 31 日 23:59:59.999` 自动开启上一自然年（`getAnnualReviewWindow`，固定 +08:00 计算，不依赖服务器/浏览器时区，也不依赖 cron）。仅允许回放 `2000` 年至 `当前东八年 - 1` 的已结束自然年；窗口外取消自动弹窗，保留年度总结页按钮、头像菜单与直达 URL 回放。
- **按登录会话提醒一次**：`GET /api/annual-review/prompt` 读取 `(userId, reviewYear = 当前东八年 - 1)` 行；当窗口内、`STATISTICS.READ` 有效、`completedAt IS NULL`、`optOut = false` 且 `lastPromptedSessionVersion !== session.user.sessionVersion` 时，以带 `OR(lastPromptedSessionVersion IS NULL, != sessionVersion)` 的 `updateMany` 原子认领（行不存在并发 `create` 撞 P2002 安全返回 false），保证同一登录会话内刷新、StrictMode 双调用与并发请求只有一次返回 `shouldPrompt: true`。认领后立即返回弹窗所需 DTO，前端用派生状态 `open = shouldPrompt && !dismissed` 展示，与 `ReleasePopup` 互斥（年度邀请优先，关闭后再弹更新记录；邀请接口失败静默放行）。
- **完成与 opt-out 按年隔离**：`POST /api/annual-review/state` 支持 `start`/`complete`/`optOut`，首次时间戳通过「先确保行存在、再带 `IS NULL`/`optOut=false` 条件 `updateMany`」保证只写第一次；到达末幕前端幂等上报 `complete`，看完或“本年不再提醒”只结束当前 `reviewYear` 的自动提醒，下一年度自动重新开启。无 `STATISTICS.READ` 时 prompt 接口返回 HTTP 200 `canView=false/shouldPrompt:false`（不刷 403、不落状态行），状态写入接口不校验统计权限但严格只写本人行。
- **全公司汇总 + 榜单分级**：年度回顾不看个人 `ownerEq`，所有持 `STATISTICS.READ` 用户拿到同一套全公司 `kpis/series`；实名 `topCustomers` 与 `teams.topOwners` 仅对 `!isRowRestricted(user)`（ADMIN/FINANCE/OPS）查询并返回，SALES/EXPERT 为 `null` 且不查询姓名，展示公司集中度/户均等非个人指标。服务端 10 分钟有界 Map 缓存（key 仅 `${year}:rank|agg` 两种、最多 4 项），`viewer` 逐请求注入；响应头 `Cache-Control: private, no-store`。
- **特有口径**：首签客户 = 当年有有效合同客户集 `∩` 非（年初前有效合同客户集），存量成交 = 当年有效成交 − 首签（两者互斥加总 = 成交客户）；上年首签 = 年初前客户集 − 上年年初前客户集，刻意避开 2026-06 历史迁移造成的 `Customer.createdAt` 虚高。服务类型按字典中文 `label` 合并并取 Top5 + `其余类型合计`（不出现 `LEGACY-*` code）；不展示 `renewedFromId` 续签指标（历史关联不全）。年末逾期应收与 `getAnnualAgingAt` 共用纯 reducer `summarizeAnnualAgingRows`，时点精确取 `businessDayEnd(year,12,31)`，已收按完整 `PaymentAllocation` 优先/回退与 `COALESCE(confirmedAt, receivedAt)` cutoff 计算。

账龄计算真源为纯函数 `lib/invoice/aging-calc.ts#calculateAgingForDate`：先确定基准日，再排除 `actualIssueDate > asOfEnd` 的历史未来开票行（`actualIssueDate=null` 仍按既定基准 fallback）、未到基准日与剩余 `<=0.01` 行，最后隔离 OPEN DQ 并进入四桶；每张票的 `remaining` 只四舍五入一次，再以 Decimal 累计主桶、DQ 金额/票数/byCode。旧私有 `getInvoiceAgingForDate` 曾把 DQ 判断放在基准日判断之前并使用 UTC 日末，已随这次同源改造移除；`position/positionEntries` 仍保留固定 due 基准、DQ 优先且包含未到期票的独立三类口径。

趋势日期轴按东八区业务日，日末为 `23:59:59.999+08:00`。非受限角色优先读已有快照，缺失日由 `server/services/statistics/aging-batch.ts` 一次读取发票、OPEN DQ 和含完整 allocations 的相关回款后逐日纯函数分桶；受限角色不读全局快照，也以同一批量 helper 计算本人范围。查询数与天数无关（非受限最多 4 次基础查询、受限最多 3 次），回款贡献按 `confirmedAt ?? receivedAt` 进入每日 cutoff。年度账龄也使用同一 `COALESCE(confirmedAt, receivedAt)` 截止规则。

`runAgingSnapshot` 每次只 upsert 今日两个基准；过去日期仅对缺失 `(asOfDate,basis)` 使用 `createMany(skipDuplicates:true)`，已存在及并发刚插入的历史行均不改写。返回 `upserted` 为“实际历史补缺行数 + 今日 upsert 的 2 行”，不是扫描的总键数。`invoiceCount` 是非 DQ 主桶发票数，`dataQualityExcluded` 是隔离金额。`invoice-aging`、`aging/by-customer`、`aging/by-owner` 的 `asOf=YYYY-MM-DD` 经真实日历 Zod 校验并转换为东八区日末；客户/负责人维度与实时主表共用 base rows，`minAmount` 对两者的**维度合计**过滤，`limit` 范围为 1～1000。

### 9.3 Excel、打印 PDF 与导出限制

- 导出 `GET /api/statistics/export` 的 `type` 为 `overview | top-customers | by-region | aging | performance`；未知类型返回 400。`type=overview` 输出 5 个 sheet（`核心指标`、`趋势明细`、`区域分析`、`客户贡献`、`客户画像`），金额/数量为 Excel 原生数字，超 `exportMaxRows()` 时追加“其余合计”保证合计等于总盘。
- `exportMaxRows()`（`server/services/export/excel.ts`）读 `EXPORT_MAX_ROWS`，默认 **5000**、硬上限 **10000**（≤0 或非数字回默认）。客户、合同、发票、回款、统计、审计和 AI 用量导出均消费该上限；业务列表分页接口自身另有 pageSize 上限。
- 页面“导出 PDF”主要是路由生成打印友好的 HTML 并在新窗口打开，由浏览器“另存为 PDF”（`openPrintWindow` / `print-html.ts`）；附件原件预览才是 PDF/图片等二进制流。
- 中文文件名通过 `attachmentHeader()` 的 RFC 5987 `filename*=UTF-8''...` 输出，兼容浏览器与 Excel。

### 9.4 合同风险评分与工作台待办

- **基础五维加权分**（`server/services/contract/risk-score.ts`，0～100 整数）：
  - 到期逾期 `expiry` 权重 **0.30**：逾期 30 天满分；
  - 回款进度落后 `payment` 权重 **0.25**：时间进度与回款比例差 50 个百分点满分；
  - 开票进度落后 `invoicing` 权重 **0.20**：同理；
  - 客户历史强关信用 `customerCredit` 权重 **0.15**：样本合同 <3 份固定 20 分，否则按历史 `overdue_terminated` 占比；
  - 合同金额相对该客户均价偏离 `amountAnomaly` 权重 **0.10**：有效样本 <3 或偏离 ≤50% 为 0，偏离 ≥200% 满分（中间线性）。
- 等级阈值：`score <= 30` LOW，`<= 60` MEDIUM，`<= 80` HIGH，`> 80` CRITICAL。`risk-score-snapshot` 保存生效合同当日快照（幂等 upsert），较上一快照升档且达到 HIGH/CRITICAL 时发 `RISK_LEVEL_UP`。
- `server/services/contract/risk-score-enhanced.ts` 在此基础上提供增强风险明细；合同详情概览、风险抽屉与 `/api/contracts/[id]/risk*` 共用风险口径。
- 合同工作台的**指标卡、我的待办、风险预警**只看当前登录人名下未删除 `ACTIVE` 合同，KPI 为我的活跃合同、即将到期、逾期合同、风险预警。“我的待办”优先级为：逾期 → 7 天内到期 → 生效满 `linkage.noInvoiceDays`（默认 30 天）且累计有效开票净额 ≤0.01。已产生续签合同的源合同不再出现逾期/临期待办；逾期分支 `continue` 后同一合同不再重复生成临期/未开票待办；未开票分支按 `linkage.noInvoiceDays` 独立判断。下方“我的合同”表格请求 `GET /api/contracts?mine=true`：服务端强制 `ownerUserId = session.user.id`，但**不限制为 ACTIVE**，默认展示本人名下全部未删除、非 legacy 零元占位合同（含 `DRAFT/ACTIVE/CLOSED`）。手机底部导航“我的”指向该工作台。
- **手机底部导航**：纯函数 `lib/layout/mobile-nav.ts` 按 `roleCode` 生成项目并按“路径段边界 + 最长 href”决定唯一选中态。FINANCE 固定为工作台/开票/回款/对账/消息 5 项；其他角色保持工作台/合同/消息/我的 4 项，`/contracts/workbench` 选中“我的”而非“合同”，FINANCE `/payments/reconciliation` 选中“对账”而非“回款”。链接使用 `minWidth:0`、10px 不换行短标签与 20px 图标，保留安全区与消息 Badge。

### 9.5 DeepSeek OCR、AI 预填、研判与经营解读

AI 是可选增强，不是主流程硬依赖：

| 场景 | 触发位置/权限 | 模型与降级 | 主要约束 |
|---|---|---|---|
| 经营解读 `BUSINESS_REPORT` | 工作台与统计总览 `AiReportCard`（按需生成、默认折叠）、年度总结 | `REPORT` profile：默认 `DEEPSEEK_MODEL` = `deepseek-flash`，非思考；未配 `DEEPSEEK_API_KEY` 或开关关闭时降级**规则摘要**并明确标识 | 白名单事实输入与数字占位校验（grounding），展示引用指标并支持 `HELPFUL/INACCURATE` 反馈；开关 `DEEPSEEK_BUSINESS_REPORT_ENABLED` 仅 env，不在 23 项在线白名单 |
| 合同原件 OCR + 预填 `CONTRACT_PREFILL` | 合同新建页 AI 预填弹窗（编辑场景需合同上下文） | 先 OCR（`deepseek-ocr` 工具接口），再 `EXTRACT` profile（`DEEPSEEK_EXTRACT_MODEL` 默认 `deepseek-flash`，非思考、temperature 0） | 需 `CONTRACT.CREATE`（编辑模式要求目标合同与附件归属合法）和 `CUSTOMER.READ` 才能匹配客户；只生成提案与页码引文，**逐项由用户确认后才填入表单**，保存时回写采纳字段追踪，不自动绕过业务校验 |
| 合同正文研判 `CONTRACT_REVIEW` | 合同详情/研判面板发起 | 先读合同原件 OCR（按内容 sha 缓存复用），再 `REVIEW` profile（`DEEPSEEK_REVIEW_MODEL` 默认 `deepseek-v4-pro`，开启思考 `reasoningEffort: low`） | 需 `CONTRACT.READ` 且对所选附件有 `canReadAttachment` 权限；输出条款/履约一致性与沟通草稿，页面按当前权限给出开票/回款/续签/编辑建议入口，不自动改合同状态 |

通用 AI 约束：

- **支持文件与体量**：OCR 支持 PDF、doc、docx、JPEG、PNG 五种 MIME（比通用附件 14 种少），读取附件上限 20MiB；`ocr.ts` 流水线常量上限为 120 页、300,000 字符。加密、损坏、返回页序或结束原因不完整的文件明确报错，不把半截 OCR 当全文。
- **异步任务**：预填与研判通过 `AiTask` 队列持久化，入队后唤醒 worker 执行，前端轮询 `GET /api/ai/tasks/[id]`；`ai-task-worker` 注册任务也会由 run-all 消费。worker 执行前按任务发起人重新加载 ACTIVE DB 用户与当前 DB 权限复核，权限被收回后任务不能继续借旧快照越权。
- **模型档案与客户端**：`server/services/ai/profile.ts` 集中定义 `EXTRACT/REVIEW/REPORT/SEARCH` profile（模型、思考、max_tokens、超时、promptVersion）；`client.ts` 统一出站、singleflight、缓存键（模型 + promptVersion + scope + 规范化 payload，缓存 TTL 24h）、JSON/引文校验失败的一次修复重试和 `AiUsageLog` 计量。网络/5xx 不在底层盲重试，交上层按 `retryable` 处理。
- **预算与开关**：在线 `ai.enabled` 是总开关；`ai.prefillEnabled` 与 `ai.reviewEnabled` 分别控制对应场景，OCR/要素提取在任一相关开关开启时可用。成本按东八区日/月计算：日成本上限 `ai.dailyCostLimitUsd`（默认 $5）始终硬拦截；月预算 `ai.monthlyBudgetUsd` 默认不限，`budgetMode=WARN` 只在超 `warnPercent` 或 100% 时写去重的 `AI_BUDGET_WARNING` 审计和页面提示，`BLOCK` 则拒绝新的真实上游调用但**免费放行缓存命中**。预算汇总读取异常时对业务 fail-open 并告警。
- **治理后台**：`/admin/ai-usage` 三个 Tab（`用量看板`、`任务队列`、`AI 策略`）需 `AI_USAGE.READ`；导出需 `AI_USAGE.EXPORT`；重试失败任务（CAS 防并发，仅 FAILED 可重置为 PENDING）、手动唤醒队列、修改 12 项 AI 在线参数需 `AI_USAGE.UPDATE`。用量明细默认保留 180 天，超期先按东八区日聚合进 `AiUsageDailyStat` 再删明细，长期趋势不丢；过期响应缓存清 7 天前记录。

## 10. 定时任务、系统治理与数据生命周期

### 10.1 定时任务注册表（15 个任务）

真源 `server/jobs/registry.ts`。`POST /api/jobs/run-all`（或 `/api/jobs/[job]` 传 `run-all`）经 `runner.runAllJobs` 委托 `runAllJobsViaRegistry`，筛选 `inRunAll=true`，共享 `batchId`、并发 **4** 执行，单任务经 `executeJob` 包装落 `JobRun`：

| 分组 | `code` | 说明与节流 |
|---|---|---|
| 合同提醒与状态 | `contract-expiring` | 生效合同到期前档位（默认 30/7/1 天）提醒负责人+ADMIN，按日去重 |
| | `invoice-overdue` | 有 `dueDate` 按东八区到期日次日逾期判定，无 `dueDate` 回退 `actualIssueDate` 满 `invoice.overdueRemindDays`（默认 30）且未收余额 >0.01；未收余额按统一有效分摊已收口径（`getEffectivePaidByInvoiceIds`：分摊行优先、无分摊回退 `invoiceId` 整笔）计算 `remaining`，多票分摊足额不再误提醒、部分分摊通知准确本票剩余；排除 `NO_INVOICE_REQUIRED` 隔离项，提醒负责人+ADMIN+FINANCE，按东八区日期 `entityKey` 去重且按真实插入数计 `created` |
| | `contract-auto-publish` | 扫描并自动发布满足条件的 DRAFT 合同 |
| | `contract-auto-complete` | 扫描并完结过期且开票/回款双足额 ACTIVE 合同 |
| | `contract-stale-notify` | 过期未结清（未足额回款或待补票）提醒负责人+ADMIN，按日去重；不强关 |
| | `contract-renewal-remind` | 到期未续签提醒负责人，受 `reminder.cooldownDays`（默认 14 天）与指纹变化控制 |
| | `daily-linkage-check` | 生效满 `linkage.noInvoiceDays` 未开票、开票后满 `linkage.invoicePaymentGapDays` 且回款缺口 >20% 的联动提醒，受冷却控制 |
| 消息生命周期 | `message-archive` | 已读满 `message.archiveAfterReadDays`（默认 90 天）移入 `MessageArchive`，单批最多 1000 条 |
| | `message-recycle-purge` | 软删满 `message.purgeDeletedAfterDays`（默认 30 天）的 `Message` 物理清除，单批最多 1000 条 |
| 证书与快照 | `certificate-expiry-check` | 扫描临期与过期 1 年内员工证书按配置档位（默认 30/15/7 及过期档）发送；`CertificateExpiryNotice` 按 `(certificateId, threshold)` 防重复。除 run-all 外每天 09:00 有独立 cron 入口 |
| | `aging-snapshot` | 批量刷新今日 `issue/due` 快照并补齐近 30 天缺失历史；历史已冻结日期不改写，返回实际补缺数 + 今日 2 行 |
| | `risk-score-snapshot` | 生效合同风险日快照、升档 HIGH/CRITICAL 通知 |
| AI 与审计维护 | `ai-maintenance` | 清 7 天前过期响应缓存，超期用量明细先日聚合后删；`minIntervalHours: 24` |
| | `ai-task-worker` | 消费 `AiTask` 队列（单轮预算 120s、并发上限 4） |
| | `audit-log-archive` | 超保留年限操作日志先归档到 MinIO 再删库；`minIntervalHours: 24`，timeout 10min；另有每月 1 号 04:00 cron `force:true` |

**任务执行语义**（`server/services/system/jobs.ts`）：

- 执行前先回收超时仍为 `RUNNING` 的旧记录为 `TIMEOUT`（默认 timeout 15 分钟，审计归档 10 分钟）。
- `minIntervalHours` 在未到间隔时直接 `{ skipped: true }` 返回，**不写空 JobRun**（手动触发或 API `force:true` 可绕过节流）。
- 同一 `code` 的并发单飞由 PostgreSQL 部分唯一索引 **`JobRun_one_running_per_job`（`WHERE status='RUNNING'`）**保证；手动撞运行中抛 409，cron 通道返回 skipped。
- 结果状态：`SUCCESS` / `PARTIAL`（handler 返回 `error` 字段表示部分失败）/ `FAILED` / `TIMEOUT`；记录 `durationMs/scanned/created/updated/summary/errorMessage`。手动触发写 `JOB_TRIGGER_MANUAL` 审计。
- **双通道鉴权**（`assertCronOrPermission`）：`Authorization: Bearer ${CRON_SECRET}` 或 `x-cron-secret` 精确匹配走 cron（`CRON`）；否则要求登录 session + `SYSTEM_OPS.UPDATE`（记 `MANUAL` 与操作人）。`POST /api/system/jobs/run` 供系统概览页按 session + `SYSTEM_OPS.UPDATE` 触发单个任务或批量。

### 10.2 在线参数中心（23 项）

- 白名单真源 `lib/shared/system-config-schema.ts`：`system` 10 项、`operationLog` 1 项、`ai` 12 项，共 **23 项**；表存于 `SystemConfig(key, value JSONB)`，不在白名单的 key 写入直接 400。
- **三级回退**：`DB 覆盖 > 该 spec 声明的 envKey > 代码默认值`；每层先用该 spec 的 Zod schema 校验，坏值告警后落下一级。“恢复默认”删除对应 DB 行，回到 env/默认。
- **免重启与一致性**：进程内缓存 TTL **15 秒**；保存/重置在事务内先完成全部 key、逐项写权限、Zod 与跨字段规则（`ai.budgetMode=BLOCK` 时月预算必须 >0）校验，再 upsert/delete 并写 `SYSTEM_CONFIG_UPDATE` / `SYSTEM_CONFIG_RESET` 审计，任一失败整批回滚。提交后立即刷新本进程缓存，慢查询有序号护栏不会覆盖新值。单机单进程下保存即生效，无需重启 systemd。
- 具体参数、所在页面、权限和 `envKey` 清单见 [../ops/dictionary-maintenance.md](../ops/dictionary-maintenance.md)。

### 10.3 回收与归档（`/admin/trash`）

页面有三个 Tab（URL `?tab=`）：`business` 业务回收站、`archive` 消息归档、`msg-recycle` 消息回收（标签依次为“业务回收站”“消息归档”“消息回收”）。全部要求对应 `SYSTEM_DATA` 权限（默认 ADMIN）。

- **业务回收站**：只覆盖 **Customer / Contract / Attachment / Announcement** 四类；发票、回款、员工用户不在恢复白名单。
- **预检恢复**：`POST /api/admin/trash/preflight`（最多 100 项）只读检查软删状态、信用代码/合同号是否与未删行冲突（合同号给建议新号）、父客户是否仍在回收站。信用代码冲突可填新码或清空为 null（需过格式校验），合同号冲突填 1～50 字新号。
- **执行恢复**：`POST /api/admin/trash/restore` 需 `SYSTEM_DATA.UPDATE`，每条记录独立 `Serializable` 事务（`FOR UPDATE` 行锁），单条失败收集进 `failed[]` 不回滚其他成功项；事务内二次复核冲突并写 `TRASH_RESTORE` 审计。
  - 合同父客户仍软删时须勾选 `restoreWithParent=true` 且父客户信用代码无冲突，一并恢复父客户。
  - 只连带恢复 `deletedAt = 该合同本次 originalDeletedAt` 的子附件、DRAFT 发票和 PLANNED 回款，**不会误复活此前单独删除的子行**。附件父合同仍删时只提示父关系，不强制连带恢复父合同。
- **消息归档恢复（admin）**：从 `MessageArchive` 恢复会在同一事务插入一条**新 cuid、`readAt=null` 的 `Message`** 并删除归档源行，使接收人重新收到未读消息。
- **消息回收恢复/清除（admin）**：恢复只把原 `Message.deletedAt` 清为 `null`（保留原 `readAt` 和原 id），单次 ids ≤200；物理清除需 `SYSTEM_DATA.DELETE` 且只删已软删行。用户侧同名兼容接口则限定 `receiverUserId=self`，页面不暴露这些按钮。

### 10.4 操作审计、安全审计与留存归档

- **审计写入**：`audit(tx, ...)` 在业务事务内写 `OperationLog`，`AsyncLocalStorage` 提供 IP/UA/requestId/method/path。敏感键（密码、bankAccount、bankRefNo、taxNo、信用代码、idCard、手机号、email 等）统一替换 `***REDACTED***`；`AUDIT_FULL_PAYLOAD=false` 时 before/after 只保留字段结构名（值记 `<redacted>`）。`login-audit.ts` 把登录失败、锁定、IP 限速和密码重置失败记为 `status='FAILURE'`。
- **三个审计 Tab**（`/admin/operation-logs?tab=`）：
  - `logs` 操作日志：按预设（全部/失败/认证/删除/角色/字典）、actor、entity、action、状态、时间筛选，查看详情、导出 Excel（需 `OPERATION_LOG.EXPORT`）。
  - `security` 安全审计：登录/锁定/重置等安全汇总与最近记录（`OPERATION_LOG.READ`）；解锁账号需 `OPERATION_LOG.UPDATE`，清 `User` 失败计数/锁定并在当前单实例进程内清该用户最近失败 IP 桶，写 `ACCOUNT_UNLOCK`，不改密码或 `mustChangePassword`。
  - `retention` 留存治理：查看保留年限、截止时间、可归档条数、累计归档批次数与批次列表（`OPERATION_LOG.READ`）；下载归档 gzip 需 `OPERATION_LOG.EXPORT`；手动立即执行归档需 `OPERATION_LOG.UPDATE`。
- **先归档后删除的不可逆顺序**（`server/services/system/archive.ts`）：

  1. 保留年限取在线参数 `operationLog.retentionYears`（默认 5，允许 3～10 年；shell 脚本尾参只是兼容提示、会被忽略），按东八区日历回推 N 年零点 cutoff（闰年 2/29 收敛月末）。
  2. 取最早超期记录最多 **100,000** 条（`at asc, id asc`）生成 JSONL，gzip 压缩并计算 sha256。
  3. `PutObject` 到业务桶 `audit-archive/yyyy/mm/*.jsonl.gz` → `HeadObject` 校验字节数一致 → 创建 `ArchiveBatch` 行。**任一步失败立即中止，绝不删 DB 日志。**
  4. 建批成功后按 **5,000** 条一批按确切 `id` 集合 `deleteMany`；跨批剩余可下次续跑。最后写 `AUDIT_LOG_ARCHIVE` 审计（若这一步自身失败只记错误日志，不回滚已经上传的对象和已删记录）。
  5. 下载归档包从 MinIO 流式返回 `application/gzip`，并写 `ARCHIVE_DOWNLOAD` 审计；MinIO 不直接暴露公网。

### 10.5 系统概览与健康探针

- `/admin/system`（`SYSTEM_OPS.READ`）展示应用版本/uptime/内存、PostgreSQL 延迟与库大小、MinIO `HeadBucket`、磁盘剩余、最近备份与 cron 心跳，并提供任务列表、`JobRun` 运行记录和手动执行任务（`SYSTEM_OPS.UPDATE`）。
- `GET /api/system/health` 要求登录并校验 `SYSTEM_OPS.READ`（见 `server/services/system/health.ts`），**不是匿名健康探针**。外部负载检查当前用 `/login` 返回 200/307 或 TCP 3000；仓库 `ops/nginx/qt-biz.conf` 里 `/healthz` 代理到 `/api/healthz` 的旧写法指向不存在的路由，使用前需按 [../ops/operations-runbook.md](../ops/operations-runbook.md) 处理。
- 健康告警阈值：DB 或已配置 MinIO 不通为 critical；磁盘可用比例 `<5%` critical、`<10%` warn，磁盘探测失败 warn；`BACKUP_DIR`（默认 `/opt/qt/backups`）状态读取失败 critical、最近备份失败或超过 **26 小时**无成功备份 critical；无 cron 记录 warn、最近任务开始距今超过 **75 分钟** critical。
- 备份脚本 `scripts/prod/backup.sh` 每次退出时通过 `trap` 原子写 `<BACKUP_DIR>/last-backup.json`（`.tmp` 后 rename），只有实际成功上传到 MinIO 才把 `minioMirrored` 写为 `true`。

## 11. 接口与路由速查（真实存在）

下表是分组索引而非穷举 schema；精确参数以对应 `app/api/**/route.ts` 和 `lib/validators/` 为准。表中 `:id` 是简写，实际目录是 `[id]`。

| 领域 | 主要端点（方法 + 路径） |
|---|---|
| 认证 | NextAuth `/api/auth/session`、`/api/auth/signin`、`/api/auth/signout`、`/api/auth/callback/credentials`；`GET /api/auth/me`；`POST /api/auth/password-change`；`POST /api/auth/password-reset/request`、`/api/auth/password-reset/confirm` |
| 工作台与搜索 | `GET /api/dashboard/summary`、`GET /api/dashboard/drilldown`、`GET /api/search?q=` |
| 客户 | `GET/POST /api/customers`，`GET/PATCH/DELETE /api/customers/[id]`；`GET /api/customers/[id]/overview`、`contracts`、`delete-precheck`、`pdf`；`GET /api/customers/export`；`follow-ups` 返回 410 |
| 合同与工作台 | `GET/POST /api/contracts`，`GET/PATCH/DELETE /api/contracts/[id]`；`GET /api/contracts/[id]/overview`、`operation-logs`、`publish-eligibility`、`pdf`、`risk`、`risk/enhanced`、`ai-analysis`；`POST /api/contracts/[id]/publish`、`close`、`reopen`、`ai-review`；`POST /api/contracts/ai-prefill`；`GET /api/contracts/export`、`my-stats`、`my-risk`、`my-todos`（后三个完整前缀为 `/api/contracts/...`） |
| 发票 | `GET/POST /api/invoices`，`GET/PATCH /api/invoices/[id]`；`POST /api/invoices/[id]/[action]`（`submit/issue/reject/void/red-flush/withdraw/resubmit`）；`GET/POST /api/invoices/[id]/dunning`（催收列表与追加登记，无 PUT/PATCH/DELETE）；`GET /api/invoices/[id]/pdf`（“回款记录”直接复用 `getInvoice` 的 `inv.payments`，按 `allocatedAmount` 计入本票金额展示，与整笔不同时并列标注 `整笔`，不再只按 `invoiceId` 查整笔漏多票分摊）、`GET /api/invoices/export` |
| 回款 | `GET/POST /api/payments`，`GET /api/payments/[id]`（无 PATCH 编辑路由，错误走 `return` 重录或退款）；`POST /api/payments/[id]/[action]`（`confirm/reconcile/refund/cancel/return`）；`PUT /api/payments/[id]/allocations`（编辑同合同多票分摊，需 `PAYMENT.UPDATE` + `FINANCE/ADMIN`，返回最新 `getPayment` 含 `allocations`）；`GET /api/payments/[id]/pdf`、`GET /api/payments/export` |
| 对账 | `POST /api/reconciliation/import`、`GET /api/reconciliation/summary`、`GET /api/reconciliation/transactions`、`GET /api/reconciliation/transactions/[id]`、`POST /api/reconciliation/transactions/[id]/match`、`POST /api/reconciliation/transactions/batch-match`、`GET /api/reconciliation/discrepancies`、`POST /api/reconciliation/discrepancies/[id]/resolve` |
| 统计 | `/api/statistics/` 下：`overview`、`drilldown`、`invoice-aging`、`aging/by-customer`、`aging/by-owner`、`aging/trend`、`aging/uninvoiced-contracts`、`performance`、`performance/pdf`、`employee-performance`、`employee-performance/by-signer`、`employee-performance/detail`、`annual-summary`、`annual-summary/export`、`annual-summary/pdf`、`top-customers`、`by-region`、`export`、`ai-report`、`invoice-data-quality`（除标注外均为 GET）、`POST /api/statistics/invoice-data-quality/reclassify`（需 `INVOICE.UPDATE` 且 `ADMIN/FINANCE`）。`invoice-aging` 与两个 aging 维度支持严格真实日期 `asOf`（东八区日末），两个维度均支持 `minAmount` 合计过滤与 1～1000 `limit` |
| 消息/公告 | `GET /api/messages`、`PATCH/DELETE /api/messages/[id]`、`POST /api/messages/mark-all-read`、`batch`、`read/clear`（后两个完整前缀 `/api/messages/`）；`GET /api/messages/unread-count`、`unread-summary`、`stream`；兼容接口 `/api/messages/preferences`、`archive`、`archive/[id]/restore`、`recycle`、`[id]/restore`、`[id]/purge`；`GET/POST /api/announcements`、`GET/PATCH/DELETE /api/announcements/[id]`、`POST /api/announcements/[id]/read`、`GET /api/announcements/[id]/reads`、`GET /api/announcements/pinned` |
| 发布日志 | `GET /api/app-releases`、`latest`、`[id]`；`POST /api/app-releases/[id]/read`、`/api/app-releases/read-all`；`GET /api/app-releases/[id]/read-stats`（发布内容只读） |
| 年度回顾 | `GET /api/annual-review/prompt`、`POST /api/annual-review/state`、`GET /api/annual-review/[year]`（除 `state` 仅写本人提示状态外，均要求 `STATISTICS.READ`；`[year]` 限已结束自然年） |
| 文件 | `POST /api/files/presign-upload`、`PUT /api/files/upload/[id]`、`POST /api/files/[id]/presign-download`、`GET /api/files/raw/[id]`、`DELETE /api/files/[id]` |
| 用户/角色/部门/档案 | `GET/POST /api/users`，`GET/PATCH/DELETE /api/users/[id]`、`POST /api/users/[id]/reset-password`、`toggle-status`（POST 完整前缀 `/api/users/[id]/`）；`POST /api/admin/users/[id]/kick-sessions`；`GET /api/users/[id]/profile`、`GET/PATCH /api/users/[id]/with-profile`；`GET/POST /api/roles`、`GET/PATCH/DELETE /api/roles/[id]`（POST 被 service 拒）；`GET/POST /api/departments`、`GET/PATCH/DELETE /api/departments/[id]`、`POST /api/departments/[id]/move`；`GET /api/certificates/expiring` |
| 字典与参数 | `GET/POST /api/dictionaries` 及 `/api/dictionaries/` 下 `batch-status`、`reorder`、`export`、`import-template`、`import/preview`、`import/commit`、`[id]/usages`，以及 `GET/PATCH/DELETE /api/dictionaries/[id]`；`GET/PUT /api/system/config`、`POST /api/system/config/reset`；`GET /api/divisions` |
| 系统/任务 | `GET /api/system/health`、`jobs`、`job-runs`（完整前缀 `/api/system/`），`POST /api/system/jobs/run`；`POST /api/jobs/run-all`、`/api/jobs/[job]`、`/api/jobs/certificates/expire-check`；墓碑 `POST /api/jobs/weekly-report` |
| 审计 | `/api/operation-logs` 及 `[id]`、`meta`、`security-summary`、`retention-overview`、`archive-batches`（GET），`POST /api/operation-logs/security-unlock`、`archive-run`，`GET /api/operation-logs/export`、`archive-batches/[id]/download` |
| 回收/消息归档 | `GET /api/admin/trash`、`POST /api/admin/trash`（兼容恢复）、`POST /api/admin/trash/preflight`、`restore`、`run-maintenance`，`GET /api/admin/trash/retention-rules`；`/api/admin/messages-archive` 及 `users`、`[id]/restore`、`batch` |
| AI 治理 | `GET /api/admin/ai-usage`、`export`、`budget`；`GET /api/admin/ai-tasks`、`POST /api/admin/ai-tasks/wake`、`POST /api/admin/ai-tasks/[id]/retry`；`GET /api/ai/capabilities`、`GET /api/ai/tasks/[id]`、`POST /api/ai/usage/[id]/feedback` |

### 兼容重定向与墓碑

- `app/page.tsx`：未登录 → `/login`，已登录 → `/dashboard`。
- `/announcements` → `/messages?tab=announcements`（307）；`/statistics` → `/statistics/overview`（307）；`/admin/messages` → `/admin/trash?tab=archive`（307）；`/admin` 按用户权限选择系统子页或 `/dashboard`。
- `GET/POST /api/customers/[id]/follow-ups` → **410**；`POST /api/jobs/weekly-report` → **410**；`POST /api/jobs/weekly-business-report` → **410**。墓碑返回 410 是为了让旧脚本/缓存客户端明确失败，不要当临时故障无限重试。

## 12. 测试、CI 与生产运行架构

- **测试分层**：`tests/unit/` 纯函数/迁移合同/服务单测，`tests/api/` service 与路由集成，`tests/jobs/`、`tests/lib/` 补充领域覆盖，`tests/e2e/` Playwright 真实浏览器。Vitest 配置 `include: ["tests/**/*.test.ts"]`、`fileParallelism: false`。
- **数据库测试安全**：全量 Vitest 必须在隔离库（约定 `/qt_biz_ci_test`）执行；CI 使用一次性 PG 16 service 容器。准备命令见 [../../README.md](../../README.md)，规则见 [../../AGENTS.md](../../AGENTS.md)。
- **CI 两路**（`.github/workflows/ci.yml`）：
  - `test`：PG 16 service（`qitai/qitai_pass`）→ `pnpm install --frozen-lockfile` → 创建 `qt_app` 角色 → `prisma generate` → `bash scripts/shared/migrate-deploy.sh` → `pnpm seed && pnpm seed:dev-users` → lint、typecheck、Vitest。
  - `build`：pnpm 安装 + prisma generate + `SKIP_ENV_VALIDATION=1 pnpm run build`，抓 RSC/构建期错误。
- **生产拓扑**：阿里云 Linux `/opt/qt`，`qt-app.service` 以 `User=root` 在 `127.0.0.1:3000` 运行 Next start；Docker Compose 只跑 `postgres:16-alpine`（容器 `qt-postgres`，目录 `/opt/qt/docker-data/postgres`）和 MinIO（`qt-minio`，目录 `/opt/qt/docker-data/minio`，附件桶与 `qt-backups` 桶私有）。宿主机 Nginx 反代到 3000（SSE `/api/messages/stream` 关 buffering、超时 1h；文件上传 location 25m）。
- **定时调度**：`/etc/cron.d/qt-jobs`（每次任务命令内 `set -a && . /opt/qt/.env && set +a`）每小时整点 POST `run-all`，每小时第 5 分钟跑 `cron-healthcheck.sh`，03:00 跑数据库备份并镜像 `qt-backups`，每月 1 日 04:00 跑审计归档清理，每天 09:00 跑证书到期检查。完整流程见 [../ops/deploy-current.md](../ops/deploy-current.md) 与 [../ops/operations-runbook.md](../ops/operations-runbook.md)。
- **扩展边界**：当前缓存（用户/权限/在线参数/IP 限速）、SSE hub、AI worker 触发和单机 cron 按单实例运行设计。若未来横向扩多实例，必须外置限速/缓存、改造 SSE 跨实例广播（当前进程内 hub 不跨进程）、使用共享队列协调 worker，并把 cron 单飞与 leader 选举放到共享基础设施上；不能只加机器实例数量。
