# 杭州企泰安全科技有限公司 业务管理系统 — 完整设计文档（v3，最新版本矩阵审查版）

> 最近同步：2026-07-28（前端移动端适配，当前实现版本更新为 v0.12.0）
> 当前实现版本：v0.12.0（2026-07-28）
> 
> 注意：本文档 v3 基线仍有效，但 §0.5 仅记录到 v0.5.x；v0.6.0 ~ v0.10.1 的详细变更请参见 README.md「最近更新」与「历史里程碑」章节。

## 0. 修订说明（相对 v2）

- **版本矩阵钉到当前 latest**，所有包名与具体版本号写入方案。
- **antd 6 + pro-components 3.x beta** 的破坏性变更与 SSR 注意事项显式列出，避免实现期踩坑。
- **Next 16 + React 19** 下的 Server Action / Route Handler / Cookie / fetch 默认值差异点补充。
- **Prisma 7** 新增的 ESM-only、`prisma-client` generator、ESM 导入方式变化补充。
- **Zod 4** 语法变化点补充。
- **next-auth v4** 在 Next 16 + RSC 下的边界场景补充（v4 与 RSC 协作需要 `auth()` 包装，详见 §8）。

## 0.5 v0.5.x 增量修订说明（2026-06-29）

> 本节记录 v0.5.0 / v0.5.1 / v0.5.1+ 相对本文档 v3 初稿的差异。**§1-§13 主章节内容仍为设计基线**，但有若干字段、状态机、模块、跨模块校验在实现期下线或收紧，详见下表与各章节引用。

### 0.5.1 模块下线清单

| 原模块 | 设计 v3 章节 | 下线版本 | 状态 |
|---|---|---|---|
| 项目管理（Project / WorkflowTemplate / WorkflowTask 等 5 张表） | §4 / §5.6 / §6 / §11 | v0.3.0 (2026-06-23) | **已下线**（DROP + 410 Gone + 5 个 dict 类别移除） |
| 工作流引擎（WorkflowStage / WorkflowTaskInstance） | §5.6 / §7 | v0.3.0 | **已下线**（与项目模块同步） |
| 企业资产库（CompanyAsset） | §4 / §5 | v0.3.0 (2026-06-24) | **已下线**（DROP + 9 目录移除 + ASSET 权限矩阵回收） |
| 通知三通道（email / wechatWork） | §7 | v0.3.0 | **已下线**（统一走站内信） |
| 客户状态机（5 态 + 4 自动规则） | §5.5 / §6 R-02/R-03/R-13 / §11 | v0.5.0 (2026-06-29) | **已下线**（BREAKING） |

### 0.5.2 字段与索引移除

| 表 | 移除字段 / 索引 | 版本 | 备注 |
|---|---|---|---|
| `Customer` | `status / lastAutoAppliedAt / lastAutoRule` 3 列 + `@@index([status])` | v0.5.0 | 迁移 `20260629_drop_customer_status`，idempotent |
| `Customer` | `enum CustomerStatus`（5 态） | v0.5.0 | Prisma enum 整体移除 |
| `Attachment` | `assetId / isPrimary` | v0.3.0 | 与资产库同步下线 |
| `Attachment` | `category` | v0.3.1 | **新增**字段（非移除），员工档案 5 类附件分类 |
| `Message` | `type` 由 `text` 收紧为 `enum MessageType` | v0.3.1 | + `type+receiverUserId+createdAt` 复合索引 |
| `User` | `isSystem Boolean @default(false)` | v0.2.0 | **新增**字段，system 占位用户 |

### 0.5.3 跨模块校验规则变动

| 规则 | 原内容 | 现状态 |
|---|---|---|
| R-02 | 客户非 CLOSED 不能重复签合同 | v0.5.0 删除（客户无 status） |
| R-03 | 客户 status 联动合同生成 | v0.5.0 删除 |
| R-13 | 客户 status 联动回款 | v0.5.0 删除 |
| R-16 | 跨模块状态机抽象 | 仍生效，指向 `server/services/status-machine.ts`（合同 3 态 / 发票 5 态 / 回款 4 态 / 消息 7 态 通用） |
| R-04 | 合同 → ACTIVE 必须 1 个附件 | 仍生效 |
| R-08 | 开票累计 ≤ 合同总额 | 仍生效；DRAFT 计入 |

### 0.5.4 错误码回收

| 错误码 | 触发场景 | 状态 |
|---|---|---|
| `CUSTOMER_STATUS_TRANSITION_INVALID` | 客户状态非法迁移 | v0.5.0 回收 |
| `CUSTOMER_AUTO_*` | 客户自动规则触发 | v0.5.0 回收（4 个） |
| `ASSET_*` | 资产相关 | v0.3.0 回收 |

### 0.5.5 新增枚举值

| 枚举 | 新增值 | 版本 |
|---|---|---|
| `MessageType` | `CERTIFICATE_EXPIRING` | v0.3.1 |
| `StatisticsRange` | `month / quarter / year` | v0.5.1+ |

### 0.5.6 详情页引用

如需查阅下线模块的设计原稿，路径已归档至 `docs/superpowers/specs/_archive/`：

- `2026-06-23-drop-project-and-workflow.md`（项目/工作流）
- `2026-06-23-drop-company-assets.md`（企业资产库）
- `2026-06-28-customer-status-automation.md`（客户状态机 v0.4 设计稿，v0.5.0 触发后归档）
- `2026-06-29-customer-status-deprecation.md`（v0.5.0 下线 deprecation 文档，**当前**）

---

## 1. 技术栈与版本矩阵（钉版本）

---

## 1. 技术栈与版本矩阵（钉版本）

> 所有版本基于 npm registry `latest` 标签核实（截至 2026-06）。

| 层 | 包 | 版本 | 备注 |
|---|---|---|---|
| 框架 | `next` | **16.2.7** | App Router；RSC + Server Actions；React 19 |
| 语言 | `typescript` | **6.0.3** | `strict: true`、`noUncheckedIndexedAccess: true` |
| 运行时 | `react` / `react-dom` | **19.2.7** | 与 Next 16 配套 |
| 数据库 | PostgreSQL | **16.x** | `pgcrypto`、RLS、`generate_series`、窗口函数 |
| ORM | `prisma` / `@prisma/client` | **7.8.0** | Prisma 7 默认 ESM；使用新的 `prisma-client` generator（输出到 `node_modules/.prisma/client`） |
| 校验 | `zod` | **4.4.3** | 用 `z.object(...).meta(...)`；错误用 `z.treeifyError` |
| 认证 | `next-auth` | **4.24.14** | `latest` 仍为 v4；JWT 策略 + Credentials Provider |
| 适配器 | `@auth/prisma-adapter` | **2.11.2** | – |
| UI 库 | `antd` | **6.4.3** | `latest`；React 19 OK；`@ant-design/cssinjs@2.1.2` 内置 |
| 中后台 | `@ant-design/pro-components` | **3.1.12-0（beta）** | antd 6 配套；锁定此 beta 直至官方 `latest` |
| 样式 SSR | `@ant-design/nextjs-registry` | **1.3.0** | RSC 下注入 antd cssinjs 样式 |
| 图标 | `@ant-design/icons` | **6.2.5** | – |
| 图表 | `@ant-design/charts` | **2.6.7** | ProCard 看板 |
| 工具 | `dayjs` | **1.11.21** | Ant 默认时间库 |
| 状态 | `zustand` | **5.0.14** | 客户端轻量状态 |
| 数据请求 | `swr` | **2.4.1** | RSC 之外的客户端数据获取 |
| 导入导出 | `exceljs` | **4.4.0** | xlsx 流式生成 |
| 邮件 | — | — | P3 邮件通道（已下线，事件通知统一走站内信） |
| 加密 | `bcrypt` | **6.0.0** | 密码哈希 |
| 国际化 | `next-intl` | **4.13.0** | zh-CN；预留 en-US |
| 环境变量 | `@t3-oss/env-nextjs` | **0.13.11** | 强类型 env |
| Prisma→Zod | `zod-prisma-types` | **3.3.11** | 生成器（可选；评审通过后用） |
| 测试 | `vitest` | **4.1.8** | 单测 + 集成 |
| E2E | `@playwright/test` | **1.60.0** | – |
| 包管理 | `pnpm` | – | workspace 预留 |

> **实现期必做的版本约束**：在 `package.json` 用 `pnpm.overrides` 锁住 `rc-util`、`@ant-design/cssinjs`、`@ant-design/icons` 三个 antd 子依赖的版本，避免 transitive 升级破坏 antd 6 + pro 3 的兼容性。

---

## 2. antd 6 + pro-components 3.x beta 关键差异（实现前必读）

> 这些点必须在 P0 脚手架里落地，否则后续所有页面踩坑。

1. **样式 SSR 必须用 `@ant-design/nextjs-registry`**
   - `app/layout.tsx` 顶层包 `<AntdRegistry>{children}</AntdRegistry>`，否则 RSC 下首屏闪烁。
2. **ConfigProvider 主题 token 结构变化**
   - antd 6 引入 `cssVar: true` 模式（推荐启用，配合 `@ant-design/cssinjs` v2 的 CSS 变量）；`token` API 兼容 5.x，但部分算法名变化（`theme.darkAlgorithm` → `theme.darkColorWeakAlgorithm`，旧名仍兼容但会有 deprecation warning）。
   - 推荐：`theme={{ cssVar: true, hashed: false, token: { colorPrimary: '#1677ff', borderRadius: 6 } }}`。
3. **pro-components 3.x 内部 API 调整**
   - `ProTable` 的 `request` 入参 `{ current, pageSize, ...filters, sorter }`（与 2.x 一致）；但 `valueType` 新增 `'digitRange'`、`'dateWeek'`；旧的 `'money'` 仍可用，但金额列建议直接 `'digit'` + `render` 自行格式化。
   - `ProForm` 在 antd 6 + React 19 下要求 `formProps={{ layout: 'vertical' | 'horizontal' | 'inline' }}` 显式指定；不再从外层 ConfigProvider 全局推断。
4. **React 19 兼容性**
   - antd 6 已支持 `ref` 作为普通 prop（不再需要 `forwardRef`），pro 3 已适配；老自定义组件需去除 `forwardRef`。
   - `useForm` 的 `form` 实例在 RSC 中**不可**直接传递；表单组件必须 `'use client'`。
5. **SSR + 国际化**
   - `ConfigProvider` 必须包裹在 `<AntdRegistry>` 内、外层 `NextIntlClientProvider` 内（如果启用 i18n），顺序：`AntdRegistry > ConfigProvider(locale=zhCN) > NextIntlClientProvider > ProLayout`。
6. **next-auth v4 + Next 16 边界**
   - v4 仍是 `latest`，peer 支持 `next: ^12.2.5 || ^13 || ^14 || ^15 || ^16`；可正常工作。
   - v4 的 `getServerSession()` 在 RSC 中可用，但需用 `authOptions` 显式传入；与 v5 的 `auth()` 写法不同。
   - 强烈建议**会话信息**通过 `getServerSession` 读，**登录登出**走 Route Handler；`useSession` 仅在 Client 组件顶部使用。
7. **Prisma 7 注意事项**
   - Prisma 7 默认 ESM only，`@prisma/client` 改为 `import { PrismaClient } from '@prisma/client'`（CJS 需 `import('@prisma/client')` 动态导入；Node 24 OK）。
   - 使用 `output` 字段把生成的 client 放到 `node_modules/.prisma/client`（默认），构建时无需 `prisma generate`（postinstall 自动）。
   - `$transaction` 隔离级别枚举：`Prisma.TransactionIsolationLevel.Serializable` 仍存在。
8. **Zod 4 语法变化**
   - `z.string().email()` 仍兼容；`z.string().datetime()` 在 4.x 中拆分到 `z.iso.datetime()`。
   - `safeParse` 行为不变；`z.treeifyError(err)` 替代 3.x 的 `errorMap` 树状格式化。
   - 推断类型：`type X = z.infer<typeof schema>` 不变。

---

## 3. 系统角色与权限矩阵

### 3.1 4 个内置角色

| 角色 | `code` | 主要职责 |
|---|---|---|
| 管理员 | `ADMIN` | 全部模块读写 + 用户/角色/字典/审计 |
| 业务人员 | `SALES` | 客户/合同/项目推进;只看自己负责的合同 |
| 财务人员 | `FINANCE` | 开票/回款/对账/统计全权；客户/合同只读 |
| 行政人员 | `OPS` | 部门/公告维护与发布;客户/合同/开票/回款**只读+导出** |

### 3.2 资源 × 操作 × 角色 矩阵

资源：`USER` `ROLE` `DICTIONARY` `DEPARTMENT` `CUSTOMER` `CONTRACT` `INVOICE` `PAYMENT` `STATISTICS` `MESSAGE` `ANNOUNCEMENT` `APP_RELEASE` `OPERATION_LOG`

操作：`READ` `CREATE` `UPDATE` `DELETE` `EXPORT` (v0.18.0+; AUDIT 已移除)

| 资源 \\ 角色 | ADMIN | SALES | FINANCE | OPS | EXPERT |
|---|---|---|---|---|---|
| USER | CRUD | R | R | R | R |
| ROLE | CRUD | – | – | – | – |
| DICTIONARY | CRUD | R | R | R | R |
| DEPARTMENT | CRUD | R | R | CRUD | R |
| CUSTOMER | CRUD+导出 | CRU+导出 (自己) | R+导出 | **R+导出** | CRU+导出 (自己) |
| CONTRACT | CRUD+导出 | CRU+导出 (自己) | R+导出 | R+导出 | CRU+导出 (自己) |
| INVOICE | CRUD+导出 | CRU+导出 (自己合同) | CRUD+导出 | R+导出 | **R+导出** (v0.18.0+) |
| PAYMENT | CRUD+导出 | CR+导出 (自己合同) | CRUD+导出 | R+导出 | **R+导出** |
| STATISTICS | R+导出 | R (本人业绩) | R+导出 | R (无金额) | R (本人业绩) |
| MESSAGE | CRU(自己) | CRU(自己) | CRU(自己) | CRU(自己) | CRU(自己) |
| ANNOUNCEMENT | CRUD | R | R | CRUD (改/删限发布人) | R |
| APP_RELEASE | R | R | R | R | R |
| OPERATION_LOG | R | – | – | – | – |

> **行级隔离**：业务人员 (SALES) / 技术专家 (EXPERT) 在 Service 层注入 `ownerUserId = session.userId`；越权访问返回 404。**PG 层 RLS 兜底**（SALES 角色的行上加策略 `USING (current_setting('app.user_id', true) = owner_user_id::text)`，应用层事务开始前 `SET LOCAL app.user_id = ${session.userId}`）。

---

## 4. 业务对象核心模型

### 4.1 实体关系

```
Customer (1) ──< (N) Contract (1) ──< (N) Invoice (1) ──< (N) Payment
   │                  │                  │                  │
   ├─< ContactPerson   ├─< Attachment     ├─< InvoiceItem    ├─< (历史)PaymentAllocation(N)  ← v0.3.0 随 Project 下线
   ├─< FollowUp        └─< ReviewLog      └─< AuditLog       └─< (历史)RefundLog(N)        ← v0.3.0 同步移除
   └─< OperationLog
   
(v0.3.0 起 Project / Workflow / CompanyAsset 已下线，关系图中不再展示，详见 §0.5.1)
```

### 4.2 Prisma Schema 关键表（节选，按版本钉到 Prisma 7 语法）

> 通用字段：`id String @id @default(cuid())`、`createdAt DateTime @default(now()) @db.Timestamptz(6)`、`updatedAt DateTime @updatedAt @db.Timestamptz(6)`、`createdById String`、`updatedById String`、`deletedAt DateTime? @db.Timestamptz(6)`（软删）。
> 金额：`@db.Decimal(18,2)`；时间：`@db.Timestamptz(6)`；枚举：Prisma `enum`。

```prisma
enum UserStatus { ACTIVE DISABLED }
enum CustomerType { ENTERPRISE GOV OTHER }
enum CustomerScale { LARGE MEDIUM SMALL MICRO }
enum CustomerLevel { A B C D }
// (v0.5.0 起客户状态机下线, `enum CustomerStatus` 移除; Customer 表无 status 字段)
enum FollowMethod { VISIT CALL WECHAT EMAIL OTHER }
enum FollowResult { INTENT NO_INTENT PENDING SIGNED }
enum ServiceType { SAFETY_CONSULT SAFETY_TRAIN HAZARD_ANA EMERGENCY_PLAN EVALUATION OTHER }
enum ContractStatus { DRAFT ACTIVE CLOSED }
enum PaymentMethod { LUMP_SUM BY_PHASE BY_MONTH BY_QUARTER }
enum ReviewAction { SUBMIT APPROVE REJECT WITHDRAW }
enum ProjectStatus { PLANNED IN_PROGRESS SUSPENDED DELIVERED ACCEPTED CLOSED CANCELLED }  // v0.3.0 已下线（Project 模块移除）
enum InvoiceType { VAT_SPECIAL VAT_GENERAL VAT_ELECTRONIC ELEC_NORMAL }
enum TitleType { COMPANY PERSONAL }
enum InvoiceStatus { DRAFT PENDING_FINANCE ISSUED REJECTED VOIDED RED_FLUSHED }
enum PaymentReceiveMethod { BANK_TRANSFER CHECK CASH WECHAT ALIPAY OTHER }
enum PaymentStatus { PLANNED CONFIRMED RECONCILED REFUNDED CANCELLED }
enum MessageType {
  CONTRACT_EXPIRING INVOICE_OVERDUE_PAYMENT PAYMENT_RECEIVED
  CONTRACT_AUTO_EXECUTED CONTRACT_AUTO_COMPLETED CONTRACT_AUTO_EXPIRED
  CONTRACT_AUTO_OVERDUE_TERMINATED CONTRACT_EXPIRED_UNPAID
  CERTIFICATE_EXPIRING
  CUSTOMER_STATUS_SUGGEST CUSTOMER_STATUS_AUTO_APPLIED CUSTOMER_STATUS_AUTO_REVERTED
}  // 后 3 个 CUSTOMER_STATUS_* v0.5.0 起已停止 emit, 保留 enum 值用于历史消息 fallback 渲染
```

#### 4.2.1 `User`
- `employeeNo String @unique`、`name`、`email String @unique`、`phone`、`passwordHash String`、`roleId String @relation(...)`
- `department String?`、`status UserStatus @default(ACTIVE)`、`lastLoginAt DateTime?`、`wechatWorkId String?`
- 索引：`@@index([roleId])`、`@@index([status])`

#### 4.2.2 `Role`
- `code String @unique`、`name`、`description String?`
- `permissions Json`(`{ resource, actions[] }[]`)、`isSystem Boolean @default(false)`

#### 4.2.3 `Customer`
- `code String @unique`（自动 `QT-C-YYYYMM-####`）、`name`、`shortName String?`
- `unifiedSocialCreditCode String? @unique`（18 位 GB 32100-2015）
- `customerType CustomerType`、`industry String?`、`scale CustomerScale?`
- `province`、`city`、`address String?`、`contactPhone`、`contactEmail String?`、`sourceChannel String?`
- `level CustomerLevel @default(C)`
- `ownerUserId String`（→ User；业务人员 创建=自己;OPS/ADMIN 创建=管理员指定）
- `creditLimitAmount Decimal? @db.Decimal(18,2)`、`paymentTermDays Int @default(30)`
- 索引：`@@index([ownerUserId])`、`@@index([level])`
- v0.5.0 起 `status CustomerStatus @default(LEAD)` 与 `@@index([status])` 已删（客户状态机下线）

#### 4.2.4 `ContactPerson` / `FollowUp`（同 v2）

#### 4.2.5 `Contract`
- `contractNo String @unique`（`QT-HT-YYYY-####`）
- `customerId`、`customerName String`（快照）
- `title`、`serviceType ServiceType`
- `signDate DateTime`、`startDate DateTime`、`endDate DateTime`
- `totalAmount Decimal @db.Decimal(18,2)`、`taxRate Decimal @default(0.06) @db.Decimal(6,4)`、`taxAmount Decimal @db.Decimal(18,2)`、`amountExcludingTax Decimal @db.Decimal(18,2)`
- `paymentMethod PaymentMethod`、`installmentPlan Json?`
- `status ContractStatus @default(DRAFT)`
- `ownerUserId String`、`reviewerId String?`、`reviewAt DateTime?`、`reviewComment String?`
- `attachments Json`（`{id,name,url,mimeType,size,uploadedBy,uploadedAt}[]`）

- `completionInvoiceRatio Decimal @default(0.95) @db.Decimal(4,2)`（历史遗留列，自动完结已不再读取——完结阈值收紧为总额 100% 足额）
- 索引：`@@index([customerId])`、`@@index([status])`、`@@index([ownerUserId])`

> **交付物附件**（2026-06 调整）：合同详情"交付物"tab 内直接上传实际交付文件（报告/证书/培训材料 等）作为交付物，不再使用结构化 JSON 清单。复用 `Attachment` 表 + MinIO，加 `isDeliverable Boolean @default(false)` 标记"合同交付物附件"（区别于通用"附件"tab）。上传/删除写权限仅对 **admin / 合同签订人 / 合同负责人** 开放（`server/storage/presign.ts: assertCanManageDeliverables`）。

#### 4.2.6 `ContractReviewLog`
- `contractId`、`reviewerId`、`action ReviewAction`、`comment String?`、`at DateTime @default(now()) @db.Timestamptz(6)`

#### 4.2.7 `Project`（v0.3.0 已下线）

> 本节保留为历史参考。Project 表、`ProjectStatus` enum、`ProjectProgressLog`、`Milestone`、`PaymentAllocation` 已于 v0.3.0 移除。当前业务流：Customer → Contract → Invoice → Payment。

#### 4.2.8 `OperationLog` / `Dictionary` / `Sequence`（同 v2）
- `Sequence` 用于业务编号：唯一 `(prefix, year)`，事务内 `SELECT … FOR UPDATE` 保证并发安全。
- `ProjectProgressLog` 已随 Project 模块于 v0.3.0 下线。

#### 4.2.8 `Invoice`（v0.3.0 起无 `projectId`，Project 已下线）
- `invoiceNo String @unique`、`invoiceCode String?`
- `contractId String`（快照）、`customerId String`（快照）、`customerName String`（快照）
- `invoiceType InvoiceType`
- `amount Decimal @db.Decimal(18,2)`、`taxRate Decimal @db.Decimal(6,4)`、`taxAmount Decimal @db.Decimal(18,2)`、`amountExcludingTax Decimal @db.Decimal(18,2)`
- `applyDate DateTime`、`expectedIssueDate DateTime?`、`actualIssueDate DateTime?`
- `titleType TitleType`、`titleName`、`taxNo String?`、`bankName String?`、`bankAccount String?`、`address String?`、`phone String?`
- `remark String?`、`attachments Json?`
- `status InvoiceStatus @default(DRAFT)`
- `applicantUserId`、`financeUserId String?`、`reviewedAt DateTime?`、`reviewComment String?`
- `linkedInvoiceId String? @unique`（红冲指向蓝字）
- 索引：`@@index([status])`、`@@index([actualIssueDate])`

#### 4.2.10 `InvoiceAuditLog`
- `invoiceId`、`actorId`、`action String`、`before Json?`、`after Json?`、`at DateTime @default(now())`、`comment String?`

#### 4.2.11 `Payment`
- `paymentNo String @unique`（`QT-PAY-YYYY-####`）
- `customerId`、`contractId`、`invoiceId String?`（可空，支持合同预收款）
- `amount Decimal @db.Decimal(18,2)`（正=收款，负=退款）
- `receivedAt DateTime`、`method PaymentReceiveMethod`
- `bankRefNo String? @unique`（`CONFIRMED` 时必填）
- `bankName String?`、`remark String?`
- `status PaymentStatus @default(PLANNED)`
- `recorderUserId`、`reconcileUserId String?`、`reconciledAt DateTime?`
- 索引：`@@index([invoiceId])`、`@@index([contractId])`、`@@index([status])`、`@@index([receivedAt])`

#### 4.2.12 `PaymentAllocation`（v0.3.0 已下线）

> 本节保留为历史参考。`PaymentAllocation` 表随 Project 模块于 v0.3.0 移除。当前 Payment 直接与 Invoice / Contract 关联，`Payment.invoiceId` 可空以支持合同预收款。

#### 4.2.13 `Message` / `Announcement` / `OperationLog`（同 v2）

> **Prisma 7 generator 设定**：
> ```prisma
> generator client {
>   provider = "prisma-client"
>   output   = "../node_modules/.prisma/client"
>   moduleFormat = "esm"
> }
> ```

---

## 5. 状态机

### 5.1 `Contract.status`（v3 简化版：3 个值 + 自动化）
```
DRAFT ──[auto: 字段完整 + 至少 1 附件]──▶ ACTIVE ──[auto: 开票足额]──▶ CLOSED
   │                                       │                          ▲
   │ admin 强制发布                         │ admin 强制完结            │
   ▼                                       │                          │
[ACTIVE]                                    │ ──[auto: endDate<now]────┘
                                            │     reason=expired
                                            │
                                       reason 区分:
                                       completed / terminated / expired
```
- **→ ACTIVE（auto）**：保存/编辑时若 `signDate/startDate/endDate/totalAmount/taxRate/ownerUserId/signerId` 完整且 `attachments.length ≥ 1`，自动从 DRAFT 升 ACTIVE；`isPublishable(c)` 集中判定。
- **→ CLOSED（auto complete）**：`endDate < now` 且开票（ISSUED/RED_FLUSHED 口径）与回款（CONFIRMED + RECONCILED）**双 100% 足额**（0.01 元容差），`tryAutoClose` 每小时扫一次（cron `contract-auto-complete`）。原 95% ratio（env `CONTRACT_COMPLETION_INVOICE_RATIO` / 行级 `completionInvoiceRatio`）与"宽限期强关"（`tryAutoCloseOnOverdue`）已移除。
- **admin 兜底入口**：`POST /api/contracts/[id]/publish`（DRAFT→ACTIVE）、`POST /api/contracts/[id]/close`（ACTIVE→CLOSED, body `{reason: "completed"|"terminated"|"expired"}`）。
- **时间线**：所有自动/手动迁移写 `ContractReviewLog.action`（AUTO_PUBLISH / AUTO_CLOSE_COMPLETED / MANUAL_PUBLISH / MANUAL_CLOSE），详情页时间线可见。

### 5.2 `Project.status`
```
PLANNED ─start─▶ IN_PROGRESS ─suspend─▶ SUSPENDED ─resume─▶ IN_PROGRESS
                   │                       │
                   │ deliver               │ cancel
                   ▼                       ▼
                DELIVERED ─accept─▶ ACCEPTED ─auto(合同结清)─▶ CLOSED
                   │                       ▲
                   └──customer reject──────┘ (回 IN_PROGRESS, 记录 rejectReason)
```

### 5.3 `Invoice.status`
```
DRAFT ─submit─▶ PENDING_FINANCE ─issue(finance)─▶ ISSUED ─redFlush(finance)─▶ RED_FLUSHED
                  │                              │
                  │ reject                       │ void(finance, 当日)
                  ▼                              ▼
                REJECTED                       VOIDED
```
- `issue` 触发：自动创建 `Payment{ status: PLANNED, amount: invoice.amount, invoiceId: ... }`。
- `redFlush`：生成负数 `Invoice`，原记录置 `RED_FLUSHED`，`linkedInvoiceId` 互指；同时取消原 PLANNED Payment。
- **撤回 / 重提（实务闭环）**：`withdraw` PENDING_FINANCE → DRAFT（财务处理前申请人/管理员取回修改）；`resubmit` REJECTED → PENDING_FINANCE（驳回后修改重提，复检 R-08 且显式计入本票金额）；REJECTED 可编辑（非 admin 限 DRAFT/REJECTED）。

### 5.4 `Payment.status`
```
PLANNED ─confirm(finance)─▶ CONFIRMED ─reconcile(finance)─▶ RECONCILED
   │                          │                                (终态, 不可改)
   │                          └──refund(finance)──▶ REFUNDED(终态)
   └──cancel(创建人, PLANNED 态)──▶ CANCELLED
```
- **退回重录（实务闭环）**：`return` CONFIRMED → PLANNED（财务确认后录入错误，与 refund 区分、不产生资金流；退回后可重新确认或取消）。

### 5.5 `Customer`(无 status 字段)

> v0.5.0 起客户表下线 `status` 字段及关联的状态机/自动化/撤销横幅(原 5 态 LEAD/NEGOTIATING/SIGNED/LOST/FROZEN + 4 条自动规则 + 7 天可撤销窗口); 客户跟进(`FollowUp`)已在 v0.3.1 软下线。
> 业务方后续定义新流程。完整下线原因 / 数据迁移 / 历史消息处理见
> [docs/superpowers/specs/2026-06-29-customer-status-deprecation.md](../superpowers/specs/2026-06-29-customer-status-deprecation.md)。

## 6. 跨模块校验规则（核心规则清单）

规则由 `server/services/<domain>/` 中的 Service 在同一 Prisma 事务（`isolationLevel: 'Serializable'`）中执行；DB 唯一索引兜底关键唯一性。

| 编号 | 触发 | 规则 | 错误码 |
|---|---|---|---|
| R-01 | 客户 `unifiedSocialCreditCode` | 18 位 + GB 32100-2015 加权校验（Zod 自定义 `.refine`） | `CUSTOMER_CREDIT_CODE_INVALID` |
| R-04 | 合同 `→ ACTIVE` | 字段完整 + 至少 1 附件（`isPublishable`） | `CONTRACT_INCOMPLETE` |
| R-05 | 新建项目 | 所属合同 `status = ACTIVE` | `PROJECT_CONTRACT_NOT_EFFECTIVE` |
| R-06 | 项目 `endDate` | `≤ contract.endDate` | `PROJECT_DATE_OUT_OF_RANGE` |
| R-07 | 合同 `→ CLOSED` (auto completed) | `endDate < now` + 开票 (ISSUED/RED_FLUSHED) 与回款 (CONFIRMED+RECONCILED) 均 `≥ totalAmount − 0.01` (双 100% 足额) | `CONTRACT_NOT_COMPLETABLE` |
| R-08 | 开票 `submit/issue` | `SUM(已开票 ISSUED) + 当前 ≤ contract.totalAmount` | `INVOICE_OVER_LIMIT` |
| R-09 | 开票 `→ ISSUED` | 电子发票号 20 位合规(公司抬头税号选填) | `INVOICE_INFO_INVALID` |
| R-10 | 回款 `→ CONFIRMED` | `bankRefNo` 全局唯一 | `PAYMENT_DUPLICATE_REF` |
| R-11 | 回款 `→ CONFIRMED` | 该发票下累计回款 ≤ 发票金额 | `PAYMENT_OVER_INVOICE` |
| R-12 | 回款 `→ CONFIRMED` | 合同级累计回款 ≤ 合同总额 | `PAYMENT_OVER_CONTRACT` |
| R-14 | 删除 | 终态记录禁止物理删除 | `ENTITY_IMMUTABLE` |
| R-15 | 用户 `DISABLED` | 名下 ACTIVE 合同需先转移 owner | `USER_HAS_ACTIVE_OWNERSHIP` |
| R-16 | 状态机迁移 | 强制走 Service；事务内 `Serializable` + 行锁；通用抽象集中在 `server/services/status-machine.ts` | (entity-specific) |

> **错误码约定**：`{ENTITY}_{REASON}` 大写下划线；前端 ProForm `onFinish` 失败时按 `errorCode` 映射到 `errorCodeMessageMap` 文案 + 字段级错误从 `details.fieldErrors` 注入 ProForm `error`。

---

## 7. 消息提醒规则

| 事件 | 触发 | 接收人 | 模板 |
|---|---|---|---|
| `CONTRACT_PENDING_REVIEW` | 合同 `→ PENDING_REVIEW` | 审批人（默认 ADMIN） | 「合同 `{contractNo}` 等待您审批，签订日期 {signDate}」 |
| `CONTRACT_EXPIRING` | 定时任务：`endDate − 30/7/1` 天 | 合同负责人 + 管理员 | 「合同 `{contractNo}` 将于 {n} 天后到期」 |
| `INVOICE_OVERDUE_PAYMENT` | 定时任务：`actualIssueDate + 30` 天未全额回款 | 合同负责人 + 财务 | 「发票 `{invoiceNo}` 已开票 {n} 天，剩余未回款 ¥{amount}」 |
| `PAYMENT_RECEIVED` | 回款 `→ CONFIRMED` | 合同负责人 | 「客户 {customerName} 回款 ¥{amount} 已确认」 |
| `PROJECT_DUE` | 定时任务：项目 `endDate − 7` 天 | 项目负责人 + 合同负责人 | 「项目 `{projectNo}` 将于 {n} 天后计划完成」 |

**实现**：领域事件总线（`server/events/bus.ts`）→ 写 `Message` 表 → 站内信（顶栏铃铛 + `/messages`）。邮件 / 企业微信通道已下线，运维侧不再持有任何凭据。

---

## 8. 统计分析

### 8.1 指标口径

| 指标 | 公式 | 时间维度 |
|---|---|---|
| 合同额 | `SUM(Contract.totalAmount where status ∈ {ACTIVE,CLOSED})` | 月/季/年/任意区间 |
| 已开票额 | `SUM(Invoice.amount where status=ISSUED and actualIssueDate ∈ 区间)` | 同上 |
| 已回款额 | `SUM(Payment.amount where status ∈ {CONFIRMED,RECONCILED} and receivedAt ∈ 区间)` | 同上 |
| 未回款额 | `MAX(0, 已开票额 − 已回款额)` | 截止时点 |
| 开票率 | 已开票额 / 合同额 | 按合同/客户 |
| 回款率 | 已回款额 / 已开票额 | 按合同/客户 |
| 业务人员业绩 | 同上 + `ownerUserId=自己` | 月/季/年 |
| 客户分布 | `scale/customerType/status` 三组 groupBy,服务端 label 翻译 | 截止时点 |
| 应收账款账龄 | `0-30 / 31-60 / 61-90 / 90+` 分桶 | 截止时点 |

**口径备注(round-2 锁定)**

- **未回款额 clamp**:`paymentAmount` 包含 `invoiceId IS NULL` 的预付款,可能大于 `invoiceAmount`,`unpaidAmount` 实际计算为 `Math.max(0, invoiceAmount − paymentAmount)`,避免出现 `-¥X`。
- **账龄 REFUNDED 处理**:schema 的 `refund` 动作把原 `Payment.status` 翻为 `REFUNDED`(amount 不变)。账龄 paidMap 只聚合 `status ∈ {CONFIRMED, RECONCILED}`——已退款的回款视为从未生效,**不**用符号抵消(否则会从负的净额里错误高估应收)。`getInvoiceAging` 同时返回 `total`(全部超期数)与 `rows`(`rows.length ≤ 100`,按 daysOverdue 降序),前端用 `total` 渲染「共 N 条」与「查看全部 N 条 →」的真实总数。
- **daysOverdue 计算**:走 `Date.UTC` 归一日历日差(不是 `ms / 86_400_000`),避免 DST/时区边界差一天。`actualIssueDate` 在未来(时钟漂移/录错)统一归入 `90+` 段。
- **客户分布 label**:`byScale / byType / byStatus` 在路由层用 `lib/shared/enum-maps.ts` 的 `CUSTOMER_SCALE_MAP / CUSTOMER_TYPE_MAP` 翻译成中文,前端 `valueEnum` 不必再维护;`key` 仍保留原始 code 供筛选/导出。
- **业务人员业绩行级隔离**:受限角色 (SALES/EXPERT) short-circuit,只返回自己一行;其它角色查 `isSystem=false AND role.code != "ADMIN" AND status=ACTIVE` 的用户。
- **Top 客户 metric**:`metric=contract` 时筛 `total > 0`,`metric=payment` 时筛 `paymentTotal > 0`,避免按所选维度无数据的客户出现在榜上。
- **账龄基准 `Invoice.dueDate`**: 合同约定付款日(可空);`getInvoiceAging(basis="due")` 优先用 `dueDate`,回退 `actualIssueDate`。
  新增/编辑发票时由用户在开票审核/录入时填写;历史 ISSUED 发票 SQL 回填 `actualIssueDate + 30 天`(迁移 `20260703_aging_redesign`)。
- **历史表保留 `DunningNote`**: Prisma 保留模型及 Invoice / User 关系，仅用于兼容既有数据库与历史数据；无运行时 service / API / UI 入口，也无权限消费者。不得通过新迁移删除该表或历史记录；需要查询时由 DBA 只读访问。

### 8.2 看板 / 导出
- 管理员/财务：合同/开票/回款总览、账龄、客户 Top10、员工 Top10。
- 业务人员 / 技术专家: 本人业绩 + 我的客户 / 合同 / 回款进度。
- 行政人员：基础信息统计（金额字段隐藏）。
- 导出：`exceljs@4.4.0` 流式生成；权限跟随 `EXPORT`；文件名按 type 区分（总览/Top 客户/区域统计/员工业绩/合同列表/客户列表/回款列表/开票列表）+ 时间戳后缀（如 `区域统计_2026-06-28.xlsx`）；中文文件名通过 `server/services/export/excel.ts` `attachmentHeader()` 走 RFC 5987 双形式（`filename=ASCII_fallback; filename*=UTF-8''<percent-encoded>`），避免 Node `Headers` 拒绝非 ASCII 抛 500。
- **导出行数兜底**:路由统一调用 `exportMaxRows()`(env `EXPORT_MAX_ROWS`,默认 5000,硬上限 10000)切到 `rows.slice(0, MAX_ROWS)`,防止员工/客户全量导出 OOM。
- **总览「新增客户」字段**:响应里叫 `customers.newInRange`,在已选时间区间内 `createdAt ∈ [from, to]` 计数;无区间时退化为全量(并非"本月")——文案/字段名一致标注区间语义。

### 8.3 AI 经营解读

- **入口**:`GET /api/statistics/ai-report`,支持 `range=month|quarter|year` 或自定义 `from/to`;页面只在用户点击后请求,`force=1` 跳过缓存重新生成。
- **数据流**:`SessionUser` → `collectBusinessReportData` → 现有 `getOverview/getInvoiceAging/getTimeSeries` → `callAiChat`。权威指标仍由统计 Service 计算,SALES / EXPERT 行级隔离不变。
- **出域最小化**:prompt 只含东八区日历区间和事实目录(`key/label/valueText`),不含客户名、员工名、发票号、联系人或银行信息;区间只序列化日历日保证同日缓存稳定。
- **输出约束(事实占位符)**:模型只返回 `.strict()` 的 `summary/keyFindings/recommendations` 字符串模板,任何数值、金额、比例或日期必须用 `{{fact:KEY}}` 引用事实目录;模板其余部分出现阿拉伯数字、未知 key 或未闭合括号即拒绝。服务端 `renderFactTemplate` 替换为权威格式化值,`keyFindings` 每条至少引用 1 个事实;替代原易误杀的数字白名单。
- **展示与降级**:`AnalysisReport` 返回替换后的字符串,并新增可选 `evidenceFacts`(引用指标 label + valueText)与 `usageLogId`;卡片显示「引用指标」标签及 AI 结果反馈按钮。无 Key、开关关闭、预算超限、上游失败或两轮校验失败回退 `source=LOCAL` 规则摘要并带 `notice`,绝不伪装 AI。
- **缓存**:默认 24h,键为 `sha256(feature + model + promptVersion + scope + canonical(payload))`;`force=1` 跳过读取但仍写缓存。

### 8.4 DeepSeek 场景模型与客户端底座

| Profile / 通道 | 默认模型 | 思考与采样参数 | max_tokens / 超时 | 用途 |
|---|---|---|---|---|
| `EXTRACT` | `DEEPSEEK_EXTRACT_MODEL` = `deepseek-flash` | `thinking.disabled`, `temperature=0` | 8192 / 60s | 合同要素提取(唯一结构化提取提示,30 天内容哈希缓存) |
| `REVIEW` | `DEEPSEEK_REVIEW_MODEL` = `deepseek-v4-pro` | `thinking.enabled`, `reasoning_effort="low"`, 不传 temperature | 16384 / 150s | 合同综合研判(摘要模板、重点关注、草稿) |
| `REPORT` | `DEEPSEEK_MODEL` = `deepseek-flash` | `thinking.disabled`, `temperature=0.2` | 1536 / 25s | 经营解读(异常时网络/限流外层再补 1 次后降级规则) |
| OCR 通道 | `/v1/tools/ocr` | `purpose="text_recognition"`, 195s 超时 | 按成功页计费 | PDF/Word/图片识别,原件不入 Files API |

- **客户端协议**:所有 chat 带 `response_format=json_object`、`user_id`(ASCII 用户 id,系统任务用 system,用于上游 KV/安全隔离);思考开启时不传 temperature;`reasoning_content` 不落库。提示结构为“静态系统提示 + 固定分页序列化文档 + 任务指令/完整非空 JSON 形状示例”以利用前缀 KV cache。
- **重试分层**:网络/超时/429/5xx 在 `callAiChat` 内不内重试,抛带 `aiCode/retryable/retryAfterMs` 的 `AiCallError`;仅空白返回、`finish_reason=length`、Schema/引文/占位符失败在 `callAiChat` 内做最多 1 次立即修复(尾部追加 user 纠正消息保留前缀缓存)。HTTP 200 后先取 usage/model 再 `parse`,确保校验失败也按真实 token 记 FAILURE 与成本。
- **计价**:读取 `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`/`reasoning_tokens`,按官方高峰未命中/缓存命中/输出刊例保守估算(不假定节假日历);OCR 按 `$0.225/千页` 写 `billedPages`,token 列记 0(官方说明 OCR token 不计费)。并发信号量限制 OCR=2、LLM=4 且覆盖整个 body 读取。
- **预算与开关**:`DEEPSEEK_ENABLED` 全局及三个场景开关(`"true"/"false"` 转 boolean)在出站前检查;`AI_DAILY_COST_LIMIT_USD`(默认 5)按东八区自然日汇总 `costEstimate`,超限拒绝新出站。可选 `DEEPSEEK_EXTRACT_MODEL` / `DEEPSEEK_REVIEW_MODEL` 覆盖模型。

### 8.5 合同原件 OCR、预填与合同研判

- **本地 OCR 缓存 `ContractOcrResult`**:`ensureContractOcr` 先验附件未软删且 `canReadAttachment`,从 MinIO 读字节算 SHA-256,未命中调 `requestOcrText`。官方 multipart 要求 `purpose` 在 `file` 前;响应可能有前导换行且 HTTP 200 带 `error` 对象,解析时均处理;任一页 `finish_reason != "stop"` 整次失败。清洗剥离 ref/box 标签并还原 LaTeX 转义(`\(6\%\)`、`50\,000`),`pipelineVersion=ocr-text-v2`;超过 120 页或 30 万字符报 `DOCUMENT_LIMIT_EXCEEDED` 不缓存、不截断。软删附件事务内删除派生 OCR 行。
- **共享要素提取 `ContractExtraction`**(`feature=CONTRACT_EXTRACT`):模型用 `.strict()` Zod 输出主体、合同号/标题、服务类型 code/text、日期/期限、金额/税率/含税口径/币种、付款节奏/节点、续签模式与条款引文。内层可选键 `.nullish()` 归一,单项不过核验只剔除该项;非空候选全未过引文核验或 Schema 失败触发 1 次修复。
  - 引文核验:quote 去空白 NFKC 后 6~240 字且为目标页连续子串;金额与 quote 内金额 Decimal 等值、日期与 quote 内日期相等、税率须匹配 quote 百分数、编号/信用代码须在 quote 中出现;文本 value 须为原文连续词。
  - `serviceTypeCode` 是系统内部编码,不要求出现在合同正文,只要求属于激活 `SERVICE_TYPE` 字典且 quote 含 `serviceTypeText` 原文词。
- **预填组装(纯规则,不再二次调 LLM)**:
  - 本方主体:归一化名称包含「杭州企泰安全科技有限公司/杭州企泰安全科技」的一方为本方,另一方为候选客户;两方均匹配或均不匹配则不自动选客户。
  - 客户本地匹配:只在有 `CUSTOMER:READ` 时查询,依次按信用代码精确、名称精确唯一(0 多条时模糊前缀最多 5 条只作人工候选)匹配;绝不把客户全表发给模型。
  - 表单字段映射:`customerId`(仅 CREATE 可填)、`contractNo`(查重占用禁选)、`title`(2~200)、`serviceType`(激活 code 映射)、三个日期(显式优先;止期缺失时可由明确 N 年/N 个月 `durationText` 在起算日上确定性加算并标注推算)、`totalAmount`/`taxRate`(CNY 已核验 + 含税口径明确;不含税仅在标准税率下 Decimal 推算含税价;非 CNY/口径不明不自动填)、`paymentMethod`(`ONE_TIME/MONTHLY/QUARTERLY/MILESTONE` → `LUMP_SUM/BY_MONTH/BY_QUARTER/BY_PHASE`)。不触碰 `signerId/ownerUserId/installmentPlan`。
- **预填交互与采纳统计**:CREATE 只默认勾选未触碰且为空/可替换默认值的项,EDIT 全部默认不勾且 `customerId` 禁填。应用时统一回填表单并同步客户标签 map、自动标题 ref 基线。保存走原 create/update Service 与校验/自动发布/审计;`aiProposalTaskId/aiAppliedFields` 显式剥离不落 `Contract`,成功后 best-effort 写 `AiTask.outcome` 对比保留/修改。
- **合同研判 `CONTRACT_REVIEW`**:
  - 一致性核查完全由服务端 `computeConsistencyChecks` 用固定模板生成(含税/不含税金额容差比较、标准税率/非标税率提示、显式日期差异、编号差异、自动续期表述与系统到期未完结复核),不由 LLM 写结论。
  - Pro 只产出 `summary`、`focusPoints`(引文 + 模板)、`drafts`(模板);标题/正文/草稿均过 `renderFactTemplate` 禁裸数字与 key 白名单,focus 每条必须有通过校验的 quote;focus 全废视为失败,单条废 draft 丢弃。上下文事实按实时 `INVOICE/PAYMENT READ` 权限裁剪,不主动带员工名/联系方式,备注经脱敏。
  - `inputFingerprint` 绑定 `ocr.textSha256`(未识别时临时用文件 sha 标记) + 提取/研判模型与 promptVersion + 服务字典 + 当前系统事实快照 + focus + `cacheScope`(用户与权限哈希);GET 判断 `stale` 只查本地 OCR 与 DB 快照不调模型。结果只存 `AiTask.result`,不全文复制 OCR `pages`。
  - 前端在现有「风险分析」区挂载(不新增页面 Tab,工作台抽屉同源复用),用 Segmented 切换条款要点/一致性核查/沟通草稿;证据打开 `FilePreviewModal`(新增可选 `page` 拼 `#page=N` 并在不支持 fragment 的浏览器显示页码标签);动作链接(回款/开票/续签 Modal/编辑)按服务端实时权限标志显示。
- **接口与退役**:新增 `GET /api/ai/capabilities`、`POST /api/contracts/ai-prefill`、`GET /api/ai/tasks/[id]`、`GET|POST /api/contracts/[id]/ai-review`、`POST /api/ai/usage/[id]/feedback`;全部 JSON Zod `.strict()`。旧 `GET /api/contracts/[id]/ai-analysis` 返回 410 `LEGACY_CONTRACT_AI_RETIRED`。

### 8.6 AI 异步任务、权限复核与用量治理

- **`AiTask` 队列**:`status` 用 String(`PENDING/RUNNING/SUCCEEDED/FAILED`,项目约定不建 PG enum);`dedupeKey` 只在活动状态非空唯一,终态原子置 null。原子 SQL CTE + `FOR UPDATE SKIP LOCKED` 认领并递增 `attemptCount`;租约 5 分钟、45 秒心跳续租,完成更新带 `id+status='RUNNING'+attemptCount` fencing 防旧 worker 覆盖重领任务。`maxAttempts=2`,瞬时错误退避 `runAfter`,非瞬时直接 FAILED。非 `force` 复用相同 `inputFingerprint+cacheScope` 成功结果;`force` 不绕过活动任务去重。进程内 drain 单例合并,入队即时 kick、轮询顺带 kick、每小时 `run-all` 兜底。
- **实时权限与防 IDOR**:Worker 与轮询均按 `requestedById` 从 DB 重查未软删、ACTIVE、非系统用户及其 `Role.permissions`,调用 `setRuntimePermissions(roleCode, perms)` 更新角色级缓存(同角色一致,无跨用户竞态);非属主轮询 404,权限撤销在查业务表前 403,附件软删/解绑返回 410 且 `result=null`。
- **限流**:每用户同时最多 2 个活动任务;预填/研判每小时新建上限 30/20;force 同目标 10 秒防抖。
- **用量表与后台**:`AiUsageLog` 增加请求模型、缓存命中/未命中 token、推理 token、页数、promptVersion、反馈与时间;`/admin/ai-usage` 展示并筛选反馈。`ai-maintenance` job 清理过期 7 天以上缓存与 180 天前用量日志。新表迁移均显式 `GRANT ALL ... TO qt_app`。
- **推送与通知治理**:`BUSINESS_WEEKLY_REPORT` 停止发送(两个 job 入口均 410,job 代码删除),历史枚举/消息保留并归财务分类但不可再订阅。续签提醒只发 `owner`;续签、`LINKAGE_NO_INVOICE`、`LINKAGE_INVOICE_PAYMENT_GAP` 用 14 天冷却 + 指纹变化触发(last-sent 查含软删消息;冷却 14 天小于 30 天回收站硬删窗口;指纹不含逐日变化的天数),事务级 `pg_try_advisory_xact_lock` 防并发;其他消息类型不改。
- **自然语言搜索(P0 修复)**:东八区业务日历、季度语序优先、周一开头周区间、金额精确/比较/区间语义、`gt/gte/lt/lte`,域不兼容状态不剥离硬查;下拉标注为前 5 条预览。完整受控 AST 筛选列入 P2(需 P1 指标达标后启动)。
- **后续阶段门槛(P2)**:P1 上线后需满足:≥8 个不同真人用户成功使用且 ≥4 人跨周复用;本地 30 份真实历史合同金标集(不入 git)展示字段精确率 ≥98%、证据引文校验通过率 100%;提交时采纳字段未修改率 ≥60%;研判有反馈样本 ≥20 条且好评率 ≥80%。达标后再按单合同问答 → 工作台批量建议 → 合同列表显式 AI 筛选(`aiPlanId` 绑定用户、编译后合并到 list Service 权限 where)顺序逐项立项;外部法规检索只可在与用户确认后的公开关键词上做本地受控 Search API 调用,绝不把私域正文交给自主联网工具。

---

## 9. 接口契约

> Next.js 16 Route Handlers（`app/api/.../route.ts`）；统一响应 `{ code: 0, data, message }` / 错误 `{ code: !=0, errorCode, message, details? }`。
> 列表统一参数 `page/pageSize/sort/keyword/filter[...]`；分页返回 `{ list, total, page, pageSize }`。
> 所有写接口使用 Zod（4.4.3）schema 校验；Service 入口 `schema.parse(input)`。

### 9.1 认证与会话
- `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`

### 9.2 客户
- `GET/POST /api/customers`、`GET/PATCH /api/customers/:id`
- `POST /api/customers/:id/follow-ups`、`GET /api/customers/:id/contracts`

### 9.3 合同
- `GET/POST /api/contracts`、`PATCH /api/contracts/:id`
- `POST /:id/submit|approve|reject|withdraw|terminate`
- `GET /:id/projects|invoices|payments`

### 9.4 项目
- `GET/POST /api/projects`、`PATCH /api/projects/:id`
- `POST /:id/start|suspend|resume|deliver|accept|close|cancel|progress`

### 9.5 开票
- `GET/POST /api/invoices`、`PATCH /api/invoices/:id`（仅 DRAFT）
- `POST /:id/submit|issue|reject|void|red-flush`

### 9.6 回款
- `GET/POST /api/payments`
- `POST /:id/confirm|reconcile|refund|cancel|allocate`

### 9.7 统计
- `GET /api/statistics/overview?from&to&groupBy=month|customer|sales`
  - 响应 `customers: { total, newInRange }`(旧字段 `newThisMonth` 已废弃)
  - 响应 `distribution: { byScale, byType, byStatus }`,每项含 `{ key, label, count }`
- `GET /api/statistics/invoice-aging?basis=issue|due&customerId=&ownerUserId=&contractId=&buckets=0-30,31-60&minAmount=&page=1&pageSize=20|50|100&sort=daysOverdue:desc|amount:desc|customerName:asc`
  - 账龄基准 `basis`: `issue` 走 `Invoice.actualIssueDate`;`due` 走 `Invoice.dueDate`(回退到 `actualIssueDate`)。
    ISHCN 发票 SQL 回填 `dueDate = actualIssueDate + 30 天`,非 ISSUED 状态保持 NULL。
  - 桶多选 `buckets`: 逗号分隔; 不传或 4 桶都选 = 不过滤
  - 响应 `{ buckets, total, rows, summary, byCustomer, byOwner, pagination, basisUsed }`:
    - 旧字段 `buckets/total/rows` 保 dashboard 后向兼容(rows 截到 pageSize)
    - `summary`: `{ totalReceivable, over90Amount, over90Ratio, largestInvoice, customerCount, ownerCount }`
    - `byCustomer/byOwner`: `{ key, name, totalReceivable, bucket0_30/31_60/61_90/90+, over90Ratio, invoiceCount }`, 按 totalReceivable 降序
    - `pagination`: `{ page, pageSize, total, totalPages }`(`total` 是 filtered 后行数)
- `GET /api/statistics/aging/by-customer?basis=&limit=20&minAmount=`
  - 不分页, 内部走 groupBy 拿全量聚合, 避免 pageSize 截断; limit 限制返回 Top N
- `GET /api/statistics/aging/by-owner?basis=&limit=20`
- `GET /api/statistics/aging/uninvoiced-contracts?thresholdDays=30&limit=50`
  - ACTIVE 且无 ISSUED 发票的合同, signDate 升序, `isOverdue = daysSinceSign > thresholdDays`
- `GET /api/statistics/aging/trend?days=30&basis=`
  - 读 AgingSnapshot 预计算表(每日 cron 幂等 upsert 近 30 天);快照缺失的日期回退实时计算;受限角色(SALES/EXPERT)恒走实时计算以维持行级隔离
- 历史 dunning-notes / dunning/summary / collection-advice 路由已删除，不属于现行 API；已登录请求返回 404。
- `GET /api/statistics/top-customers?metric=contract|payment&limit=10&from=&to=`
  - `from/to` 同时作用于 `Contract.signDate` / `Invoice.actualIssueDate` / `Payment.receivedAt`
- `GET /api/statistics/employee-performance?userId=&from=&to=`
  - `userId` 不传时全员(非系统、非 ADMIN、ACTIVE);业务人员 (SALES) 强制只看自己
- `GET /api/statistics/performance?dimension=owner|signer|region&preset=month|quarter|year&from=&to=&limit=`(统一业绩排行,原 by-region 页并入 dimension=region)
- `GET /api/statistics/performance/pdf?dimension=owner|signer|region&preset=&from=&to=`(业绩排行打印页 HTML,浏览器「另存为 PDF」;与页面表格 / xlsx 导出同口径,需 `STATISTICS:EXPORT`)
- `GET /api/statistics/export?type=overview|top-customers|aging|by-region|performance&metric=&from=&to=&preset=&dimension=&userId=&basis=&customerId=&ownerUserId=&contractId=&buckets=&minAmount=`
  - 需 `STATISTICS:EXPORT` 权限;单次最多 `exportMaxRows()` 行
  - `type=aging` 时额外接受账龄专属参数(basis / customerId / ownerUserId / contractId / buckets / minAmount),
    文件名 `账龄分析_<basis>_<YYYY-MM-DD>.xlsx`


### 9.8 消息/公告
- `GET /api/messages?unread=true`、`PATCH /api/messages/:id`、`POST /api/messages/mark-all-read`
- `GET/POST /api/announcements`

### 9.9 基础数据
- `GET/POST/PATCH/DELETE /api/users|roles|dictionaries`（ADMIN）
- `GET /api/operation-logs`（ADMIN）

---

## 10. 前端架构（antd 6 + pro-components 3.x）

### 10.1 全局（实现期必须遵循）

1. **`app/layout.tsx`** 顺序：
   ```tsx
   <AntdRegistry>            {/* @ant-design/nextjs-registry */}
     <ConfigProvider locale={zhCN} theme={{ cssVar: true, hashed: false, token: {...} }}>
       <NextIntlClientProvider messages={...}> {/* 预留 */}
         <ProLayout>{children}</ProLayout>
       </NextIntlClientProvider>
     </ConfigProvider>
   </AntdRegistry>
   ```
2. **请求层**：`swr@2.4.1` + `fetch`，统一错误处理（`code !== 0` → `message.error`），401 跳登录。
3. **状态**：`zustand@5.0.14` 管理用户信息、字典缓存、消息未读数。
4. **字典**：`useDict(category)` Hook，登录后从 `/api/dictionaries` 拉取并按 `category` 缓存。
5. **权限**：`<Authority>` 组件（封装 `useAccess()`）按权限点控制按钮可见性；行级数据过滤由后端保证。
6. **图表**：`@ant-design/charts@2.6.7`，统计页统一封装 `<ChartCard>` 组件。

### 10.2 目录

```
/app
  layout.tsx
  page.tsx
  /login
  /dashboard
  /customers /contracts /projects /invoices /payments
  /statistics/{overview,aging,performance}
  /messages /announcements
  /admin/{users,roles,dictionaries,operation-logs}
/app/api/...
/components
  /pro-extensions/{EditableTable,ImportButton,ExportButton,StatusTag,ErrorCodeMessage}.tsx
  /charts
/lib
  /request.ts /auth.ts /prisma.ts /excel.ts /validators.ts /access.ts /dict.ts
/server
  /domain/{customer,contract,project,invoice,payment}/rules.ts
  /services/*
  /events/bus.ts
  /jobs/{contract-expiring,invoice-overdue,contract-expiry,certificate-expiry-check}.ts
/prisma
  schema.prisma migrations/ seed.ts
/types
```

### 10.3 关键页面组件约定
- **列表页**：`<ProTable request={...} toolBarRender columns>`；金额列 `valueType: 'digit'` + `render: (v) => formatRMB(v)`；日期 `valueType: 'dateTime'`；状态 `render: (_, r) => <StatusTag value={r.status} />`。
- **表单页**：`<ProForm formProps={{ layout: 'vertical' }}>` + `ProFormText/ProFormDigit/ProFormSelect/ProFormDatePicker/ProFormTreeSelect/ProFormUpload`；保存走 Server Action；服务端 `safeParseAsync` + `z.treeifyError` 错误回灌 ProForm `error`。
- **详情页**：`<ProDescriptions>` + Tabs（合同详情：项目 / 开票 / 回款 / 审计日志）。
- **审批流**：当前状态驱动动态按钮（`<Space><Button onClick={submit}>提交审批</Button>...</Space>`）；按钮包 `<Authority code="CONTRACT_APPROVE">`。
- **统计页**：`<ProCard split="vertical">` + `<StatisticCard>` + `@ant-design/charts`。
- **消息中心**：右上角铃铛 Badge + Drawer 列表；点击 `link` 跳详情页。

---

## 11. 关键测试用例

> Vitest 4.1.8 覆盖 Service/规则；Playwright 1.60.0 覆盖 E2E 审批/开票/回款关键链路。

1. **客户**：信用代码错误 → 400 `CUSTOMER_CREDIT_CODE_INVALID`；客户下无 ACTIVE/CLOSED 合同尝试 `→ SIGNED` 失败。
2. **合同**：缺附件/字段不完整时 `→ ACTIVE` 自动跳过（保持 DRAFT）失败；同客户下「同标题+同签订日」重复合同被拒；编号 `QT-HT-2025-0001` 并发生成无重复。
3. **项目**：合同非 ACTIVE 时禁止新建项目；项目 `endDate > contract.endDate` 被拒；`ACCEPTED` 之后才能让合同进入 CLOSED。
4. **开票**：已开票 90 万时再开 20 万 → 422 `INVOICE_OVER_LIMIT`；红冲后负数记录正确生成且原记录变 `RED_FLUSHED`，PLANNED Payment 自动 `CANCELLED`。
5. **回款**：`bankRefNo` 重复 → 409 `PAYMENT_DUPLICATE_REF`；同一发票累计回款超过发票金额 → 422；`RECONCILED` 记录尝试修改 → 403 `ENTITY_IMMUTABLE`；预收款无 invoiceId 时可入账并通过 `allocate` 拆分配。
6. **权限**：SALES 访问他人 `customerId` 详情 → 404；FINANCE 尝试改客户金额相关字段 → 403；OPS 在开票列表看不到任何记录；SALES 收件箱收不到非自己的 `MESSAGE`。
7. **消息**：`INVOICE_OVERDUE_PAYMENT` 在开票 +30 天自动创建对应 Message；标记已读后 `unreadCount` 正确。
8. **统计**：构造 1 个月数据，统计接口 `groupBy=month` 的「已开票额/已回款额」与 SQL 聚合一致（误差 0.01）；账龄分桶口径正确；`unpaidAmount` 不为负（预付款场景下 clamp 到 0）；`getInvoiceAging.total` 等于全部超期数（可能 > 100）；`getTopCustomers` 接受 `from/to` 时合同/开票/回款聚合同步收窄；业务人员 (SALES) 访问 `getEmployeePerformance` 只返回自己一行。
9. **审计**：所有状态机迁移在 `OperationLog` / `*AuditLog` 中留痕，含 `actorId` 与 `before/after diff`；密码/敏感字段永不入日志。
10. **前端 antd 6**：ProTable 分页/排序/筛选参数正确传递；按钮权限按 `<Authority>` 隐藏；金额格式 `¥1,234,567.00` 一致；`AntdRegistry` SSR 样式无首屏闪烁。

---

## 12. 实施路线

| 阶段 | 产出 | 验收 |
|---|---|---|
| **P0 脚手架** | Next.js 16 + TS 6 strict + Prisma 7 + NextAuth v4 + antd 6 + pro 3 + AntdRegistry；5 角色/字典种子；ESLint/Prettier/Typecheck/Test CI | `pnpm dev` 启动；5 角色可登录；首页 ProLayout 正常渲染；样式无闪烁 |
| **P1 主链路** | 客户/合同/开票/回款 四大模块 CRUD + 状态机 + 关键校验 + ProTable/ProForm 页面 | §11 用例 1-6 全部通过；E2E 主链路 Playwright 全绿 |
| **P2 支撑** | 消息提醒（Vercel Cron + 站内信）、统计看板、xlsx 导出、操作日志 | §11 用例 7-9 全部通过；导出 1 万行统计 P95 < 2s |
| **P3 完善** | SSO 接入、备份脚本、压测报告（原通知三通道已并入站内信） | 200 并发列表查询 P95 < 500ms |

---

## 13. Assumptions（默认决定，可改）

- **技术栈**：`next@16.2.7` + `react@19.2.7` + `typescript@6.0.3` + `antd@6.4.3` + `@ant-design/pro-components@3.1.12-0(beta)` + `prisma@7.8.0` + `next-auth@4.24.14` + `zod@4.4.3` + `vitest@4.1.8` + `@playwright/test@1.60.0`；包管理 **pnpm**。
- **pro-components beta 风险接受**：3.x 仍是 beta，承担小幅 API 变动风险；P0 阶段第一周做 antd 6 + pro 3 的"Hello ProTable"冒烟，验证 SSR 样式/React 19 兼容，再启动主链路开发。
- **数据库**：PG 16；金额 `numeric(18,2)`；时间 `timestamptz(6)`；启用 `pgcrypto`；**SALES 行级隔离用 RLS 兜底**（应用层 `SET LOCAL app.user_id`）。
- **业务编号**：`QT-{类型简码}-YYYY-####`；4 位年内流水；`Sequence` 表 + 行锁；默认全局递增。
- **税率**：默认 6%；可由合同覆盖。
- **电子发票号**：20 位数字（代码 12 + 号码 8），符合国标。
- **合同完结阈值**：开票+回款**双 100% 足额**（0.01 元容差）；原 95% `completionInvoiceRatio` 与宽限期强关已移除（列为历史遗留）。
- **认证**：账号密码 + 图形验证码（3 次失败 15 分钟锁定）；预留企业微信/SSO 接入位（不实现）。
- **审计**：所有状态流转、关键金额字段修改、终态记录操作入 `OperationLog` / `*AuditLog`，保留 5 年。
- **删除策略**：默认软删除（`deletedAt`）；终态记录禁止物理删除。
- **国际化**：默认 `zh-CN`；预留 `next-intl@4.13.0` 接入位。
- **安全**：密码 `bcrypt@6.0.0`；敏感字段（身份证/银行卡/税号）AES-256-GCM 加密存储；写接口 Zod 校验 + 权限校验。
- **部署**：默认 Vercel（应用）+ Neon（PG 16）；自托管 Docker Compose 在 P3 阶段提供。
- **不做**：本轮不写代码、不做 UI 设计稿（用 antd 6 默认主题）、不做移动端/小程序（仅 Web 响应式）、不实现 SSO/邮件/企业微信（仅保留配置位与 P3 钩子）。

---

## 14. 增量索引（v0.3.x / v0.5.x 相对本文档的差异）

> 本节作为索引，详细修订说明见 §0.5；架构层面无破坏性变更。

| 类别 | 项 | 版本 | 详细 |
|---|---|---|---|
| 模块下线 | 项目管理 / 工作流引擎 | v0.3.0 | §0.5.1 |
| 模块下线 | 企业资产库 | v0.3.0 | §0.5.1 |
| 模块下线 | 客户状态机 | v0.5.0 | §0.5.1 |
| 模块下线 | 通知三通道（email/wechatWork） | v0.3.0 | §0.5.1 |
| 字段新增 | `Attachment.category` | v0.3.1 | §0.5.2 |
| 字段新增 | `Message.type` 收紧为 enum | v0.3.1 | §0.5.2 |
| 字段新增 | `User.isSystem` | v0.2.0 | §0.5.2 |
| 字段移除 | `Customer.status / lastAutoAppliedAt / lastAutoRule` | v0.5.0 | §0.5.2 |
| 字段移除 | `Attachment.assetId / isPrimary` | v0.3.0 | §0.5.2 |
| 校验规则 | R-02 / R-03 / R-13 客户 status 相关 | v0.5.0 | §0.5.3 |
| 校验规则 | R-16 跨模块状态机抽象 | 仍生效 | §0.5.3 |
| 错误码 | `CUSTOMER_STATUS_*` / `CUSTOMER_AUTO_*` 4 个 | v0.5.0 | §0.5.4 |
| 错误码 | `ASSET_*` | v0.3.0 | §0.5.4 |
| 枚举值 | `MessageType.CERTIFICATE_EXPIRING` | v0.3.1 | §0.5.5 |
| 枚举值 | `StatisticsRange month/quarter/year` | v0.5.1+ | §0.5.5 |
| 归档 spec | 项目/工作流 / 资产库 / 客户状态机 v0.4 设计稿 | 各版本 | §0.5.6 |

---

> **下一步**：请您审阅本文档。重点确认：
> 1. **是否接受 pro-components 3.x beta 的不稳定风险**？若否，将方案降级为 antd 5.29.3 + pro 2.8.10（稳定组），其它版本保持。
> 2. §3 权限矩阵 + RLS 行级兜底是否合用？
> 3. §4 实体模型与字段（合同/开票/回款三块金额口径）是否完整？
> 4. §5 状态机的合法迁移是否覆盖实际操作？（注意：§5.5 客户状态机已下线，详见 §0.5）
> 5. §6 校验规则是否需要增减？（R-02/R-03/R-13 已下线，详见 §0.5.3）
> 6. §13 默认假设里有没有需要调整的（编号规则、税率、阈值、SSO、部署方式）？
>
> 审阅通过后回复「按文档进入实现」即可进入 P0 脚手架阶段。

