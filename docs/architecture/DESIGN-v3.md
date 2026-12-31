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

### 3.1 5 个内置角色

| 角色 | `code` | 主要职责 |
|---|---|---|
| 管理员 | `ADMIN` | 全部模块读写 + 用户/角色/员工管理 + 系统概览/字典与参数/审计/回收与归档/AI 治理 |
| 业务人员 | `SALES` | 客户/合同/项目推进;只看自己负责的合同 |
| 财务人员 | `FINANCE` | 开票/回款/对账/统计全权；客户/合同只读 |
| 行政人员 | `OPS` | 部门/公告维护与发布;客户/合同/开票/回款**只读+导出** |
| 技术专家 | `EXPERT` | 类似 SALES 跟进本人客户/合同（行级隔离）；发票/回款只读+导出，对账只读 |

### 3.2 资源 × 操作 × 角色 矩阵

资源（共 18 个）：`USER` `ROLE` `DICTIONARY` `DEPARTMENT` `CUSTOMER` `CONTRACT` `INVOICE` `PAYMENT` `STATISTICS` `MESSAGE` `ANNOUNCEMENT` `APP_RELEASE` `OPERATION_LOG` `RECONCILIATION` `SYSTEM_OPS` `SYSTEM_CONFIG` `SYSTEM_DATA` `AI_USAGE`

操作：`READ` `CREATE` `UPDATE` `DELETE` `EXPORT` (v0.18.0+; AUDIT 已移除)

下表为内置角色的默认 `ROLE_PERMISSIONS`（仅作 seed bootstrap 与 DB 不可用/缓存未命中时的代码兜底；**运行时真源是 DB `Role.permissions`**）：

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
| STATISTICS | CRUD+导出 | R (本人业绩) | R+导出 | R (无金额) | R (本人业绩) |
| MESSAGE | CRUD | CRUD | CRUD | CRUD | CRUD |
| ANNOUNCEMENT | CRUD | R | R | CRUD (改/删限发布人) | R |
| OPERATION_LOG | CRUD+导出 | – | – | – | – |
| APP_RELEASE | CRUD | R | R | R | R |
| RECONCILIATION | CRUD+导出 | – | CRUD+导出 | R | R |
| SYSTEM_OPS | CRUD | – | – | – | – |
| SYSTEM_CONFIG | CRUD+导出 | – | – | – | – |
| SYSTEM_DATA | CRUD | – | – | – | – |
| AI_USAGE | CRUD+导出 | – | – | – | – |

> **行级隔离**：业务人员 (SALES) / 技术专家 (EXPERT) 在 Service 层注入 `ownerUserId = session.userId`；越权访问返回 404。**PG 层 RLS 兜底**（SALES 角色的行上加策略 `USING (current_setting('app.user_id', true) = owner_user_id::text)`，应用层事务开始前 `SET LOCAL app.user_id = ${session.userId}`）。
>
> **资源 action ≠ 直接开放同名 SQL 操作**：`STATISTICS` 接口只消费 `READ/EXPORT`；`OPERATION_LOG` 只开放查询（`READ`）、解锁/留存参数与立即归档（`UPDATE`）、Excel 与归档包下载（`EXPORT`），操作日志本身不可手工增删改；`APP_RELEASE` 只开放 `READ` 系接口与 `UPDATE` 的阅读统计，唯一写入路径是部署脚本 `publish.ts`；`SYSTEM_CONFIG` 的 `DELETE` 在字典条目上落为软停用 `isActive=false`。
>
> **权限 A1 与兼容边界（v0.30.0）**：
> - 菜单 `menu-config.tsx` 中【系统】5 子项依次按 `SYSTEM_OPS/SYSTEM_CONFIG/OPERATION_LOG/SYSTEM_DATA/AI_USAGE` 的 `READ` 过滤；【员工管理】3 子项按 `USER/ROLE/DEPARTMENT` 的 `CREATE` 过滤。`/admin` 服务端壳页调用 `resolveAdminLanding` 按 5 个新资源顺序选首个 `READ` 子页，全无权限回 `/dashboard`。
> - 回收站、消息归档/回收、参数、系统概览/任务、AI 用量/策略/队列及任务触发 API 的 service 均用 `requirePermission`（或 `SYSTEM_*` 权限）鉴权，移除原先的 `roleCode !== "ADMIN"` 硬编码；**合同软删 `softDeleteContract` 明确保留 `CONTRACT.DELETE` + `roleCode === "ADMIN"` 双守门**。角色页自身锁死护栏（ADMIN 必留 ROLE 的 R/U）保留。
> - 迁移 `202612290001_system_menu_redesign` 对 `Role.permissions` 做幂等合并：ADMIN 并入 4 新资源（`SYSTEM_CONFIG`/`AI_USAGE` 含 `EXPORT`）；非 ADMIN 原持 `DICTIONARY` `CREATE` 或 `UPDATE` 的补 `SYSTEM_CONFIG` `CRUD`（无 `EXPORT`），原持 `OPERATION_LOG.READ` 的补 `AI_USAGE.READ`；同 resource actions 并集去重并保持原顺序。因此内置 4 个非 ADMIN 角色默认无 4 新资源，但持旧权限的非 ADMIN 自定义/被改过权限角色获得最小兼容映射，均可在角色页调整。角色权限运行时缓存 TTL 2s，`updateRole` bump `roleVersion` 并主动失效本进程缓存。
> - **跨部署持久化（日常部署不冲角色权限）**：`Role.permissions` 是运行时真源。日常 `deploy.sh` 在 `release:publish` 后、`systemctl restart qt-app.service` 前运行 `seed-roles.ts --preserve-permissions`（保留 `set +e`/`SEED_EXIT` 告警容错）：已存在内置角色的 `update` 仅为 `{ isSystem: true }`，**不覆盖** DB 的 `permissions`/`name`/`description`；仅缺失角色按默认 `ROLE_PERMISSIONS` `create` 补建，`system` 占位用户 upsert 逻辑不变；手动补跑提示同样带 `--preserve-permissions`。因此迁移里的权限合并是**一次性**事件，后续管理员在角色页的授权跨部署保留；后续默认权限新增通过新的幂等迁移合入。只有手动不带参数 `npm run seed-roles` 或显式全量 `npm run seed`（`prisma/seed.ts`）才会把内置角色重置回静态 `ROLE_PERMISSIONS`；部署也不跑全量 `seed` 或 `seed-dicts`。
> - 角色页 `PermissionMatrix` 的 `RESOURCE_LIST` 已包含 `RECONCILIATION` 与 4 个新资源；`serializePermissions` 遍历完整 `byRes` Map 而非固定 `RESOURCE_LIST` 重建，避免勾选任意权限时静默丢失 `RECONCILIATION` 或其他未列出资源授权。
> - 字典 service 非 `EXPORT` 权限兼容 `SYSTEM_CONFIG` 对应 action 或旧 `DICTIONARY` 对应 action 任一命中（内置非 ADMIN 因此可用 `useDict` 读启用下拉，但无 `SYSTEM_CONFIG.READ` 看不到「字典与参数」菜单）；字典导出只认 `SYSTEM_CONFIG.EXPORT`。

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
- `unifiedSocialCreditCode String?`（18 位 GB 32100-2015；v0.30.0 起 Prisma 字段不再标 `@unique`，改由迁移 SQL 建部分唯一索引 `Customer_unifiedSocialCreditCode_key`：`ON ("unifiedSocialCreditCode") WHERE "unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL`——只约束未软删行，软删即释放信用代码）
- `customerType CustomerType`、`industry String?`、`scale CustomerScale?`
- `province`、`city`、`address String?`、`contactPhone`、`contactEmail String?`、`sourceChannel String?`
- `level CustomerLevel @default(C)`
- `ownerUserId String`（→ User；业务人员 创建=自己;OPS/ADMIN 创建=管理员指定）
- `creditLimitAmount Decimal? @db.Decimal(18,2)`、`paymentTermDays Int @default(30)`
- 索引：`@@index([ownerUserId])`、`@@index([level])`
- v0.5.0 起 `status CustomerStatus @default(LEAD)` 与 `@@index([status])` 已删（客户状态机下线）

#### 4.2.4 `ContactPerson` / `FollowUp`（同 v2）

#### 4.2.5 `Contract`
- `contractNo String`（`QT-HT-YYYY-####`；DB 部分唯一索引 `Contract_contractNo_active_key` 仅约束 `deletedAt IS NULL` 的行，软删后合同号可被新合同使用）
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

#### 4.2.14 系统治理四张基础表与审计索引（v0.30.0）

唯一新增迁移 `prisma/migrations/202612290001_system_menu_redesign/migration.sql` 在单个事务内执行，**四张 `CREATE TABLE IF NOT EXISTS` 后均紧跟 `GRANT ALL ON TABLE "<Table>" TO qt_app;`**（`qt_app` 有 BYPASSRLS 但仍需表级权限）：

- **`SystemConfig`**：在线参数覆盖表。`key String @id @db.VarChar(120)`、`value Json`（JSONB）、`updatedById String?`、`createdAt`/`updatedAt Timestamptz(6)`。只存白名单参数覆盖值，「恢复默认」直接 `deleteMany` 删覆盖行回退 env/默认；不在表内存密钥。
- **`JobRun`**：注册任务的执行记录。`jobName VarChar(64)`、`batchId VarChar(64)?`、`triggerType VarChar(16)`（`CRON`/`MANUAL`）、`triggeredById String?`、`status VarChar(16)`（`RUNNING/SUCCESS/PARTIAL/FAILED/TIMEOUT`）、`startedAt`/`finishedAt`、`durationMs Int?`、`scanned`/`created`/`updated Int @default(0)`、`summary Json?`、`errorMessage VarChar(2000)?`。普通索引 `(jobName, startedAt)`、`(status, startedAt)`、`(batchId)`；部分唯一索引 **`JobRun_one_running_per_job` ON (`jobName`) WHERE `status = 'RUNNING'`** 在 DB 层保证同一任务单飞。
- **`AiUsageDailyStat`**：AI 用量长期日聚合。`date VarChar(10)`（东八区业务日 `YYYY-MM-DD`）、`feature`、`model`、`userId`，以及调用/成功/缓存命中/非缓存与非缓存成功计数、prompt/completion/reasoning/promptCacheHit token、OCR 计费页 `billedPages`、`costEstimate Numeric(14,6)`、`latencySumMs`、有帮助/不准确反馈计数（14 项数值指标）。唯一约束 `@@unique([date, feature, model, userId])`（SQL 名 `AiUsageDailyStat_date_feature_model_userId_key`）+ 索引 `(userId, date)`。维护任务每天事务内先删当日旧聚合、再插新聚合、最后删当日明细，因此天然幂等且重跑不叠加。
- **`ArchiveBatch`**：审计日志归档批次元数据。`fromAt`/`toAt`（本批覆盖的最早/最晚日志时间）、`recordCount`、`fileSize`（压缩字节数）、`bucket`、`objectKey`（`audit-archive/yyyy/mm/...jsonl.gz`）、`sha256`、`triggeredById?`、`jobRunId?`、`createdAt`，索引 `(createdAt)`。只有 MinIO PutObject + HeadObject 大小校验通过后才插入此行，随后才按 id 删 `OperationLog`。
- **`OperationLog` 增补**：新增复合索引 `@@index([entity, action, at])`（SQL `OperationLog_entity_action_at_idx`）；迁移把 `entity='Auth'` 且 `action IN ('LOGIN_FAIL','LOGIN_LOCKED','LOGIN_RATE_LIMITED','PASSWORD_RESET_INVALID')` 的历史 `status='SUCCESS'` 订正为 `'FAILURE'`，运行时 `login-audit.ts` 同步写入 `FAILURE`。
- **未改动项**：迁移不改 `MessageType` PG enum、不新增站内信枚举，也不修改任何历史迁移目录（`23ca935..HEAD` 在 `prisma/migrations` 下仅新增上述一个文件）。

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
| 未回款额（overview 流量差字段） | `MAX(0, 区间已开票额 − 区间已回款额)` | 区间差值（Dashboard 不将其当作应收余额展示） |
| 开票率 / 回款率（overview 字段） | 区间开票额 / 区间新签额；区间回款额 / 区间开票额 | 跨对象流量比值（仅 overview 兼容保留，不作合同履约转化率解读） |
| 业务人员业绩 | 同上 + `ownerUserId=自己` | 月/季/年 |
| 客户分布 | `scale/customerType/status` 三组 groupBy,服务端 label 翻译 | 截止时点 |
| 逾期应收账龄 | 已到期未收（基准日 ≤ asOf）按 `0-30 / 31-60 / 61-90 / 90+` 分桶；未到期、异常隔离、未收总额经 `position` 单列 | 截止时点 |

**口径备注(round-2 锁定)**

- **未回款额 clamp**:`getOverview` 的 `unpaidAmount` 仅为 `MAX(0, 区间开票 − 区间回款)` 兼容字段。Dashboard 不使用它充当未回款或应收，改用 `receivables`（来自 `position`）展示真实的已开票未核销余额。
- **账龄 REFUNDED 处理**:schema 的 `refund` 动作把原 `Payment.status` 翻为 `REFUNDED`(amount 不变)。账龄 paidMap 只聚合 `status ∈ {CONFIRMED, RECONCILED}`——已退款的回款视为从未生效,**不**用符号抵消(否则会从负的净额里错误高估应收)。`getInvoiceAging` 同时返回 `total`(全部超期数)与 `rows`(`rows.length ≤ 100`,按 daysOverdue 降序),前端用 `total` 渲染「共 N 条」与「查看全部 N 条 →」的真实总数。
- **daysOverdue 与未到期排除（v0.30.4 修正）**:`daysOverdue` 沿用 `Date.UTC` 归一日历日差与 `0..30 / 31..60 / 61..90 / >90` 桶边界。所有实时逾期入口（`getAgingBaseRows`、`getAgingByDimensionGrouped`）与 `getAnnualAgingAt` / `getInvoiceAgingForDate` / `AgingSnapshot` 一致：**基准日晚于 `asOf` 一律跳过**（`due` 基准即未到期），绝不因负天数落入 `90+`；`basis="due"` 下实时账龄、年度期末账龄、快照与客户/负责人维度桶同源一致。
- **回款核销时点一致**:实时与按维度聚合的 `paidMap` 只累计 `status ∈ {CONFIRMED, RECONCILED}`、`deletedAt IS NULL` 且 **`receivedAt <= asOf`** 的回款，未来到账日期的回款不提前冲减当前应收。
- **应收 `position` 三类互斥拆分（v0.30.4 新增）**：固定按到期基准 `dueDate ?? actualIssueDate`（不受 `basis`、分页、`buckets` 多选、`minAmount` 影响）。单票未收 `remain = amount - paid > 0.01` 且 `remain` 非正/基准日为空跳过；依次按 ① 命中 `DQ_AGING_EXCLUDED_CODES` 的 OPEN 问题 → `dataQualityExcluded`；② 非隔离且基准日 > `asOf` → `notDue`；③ 非隔离且基准日 ≤ `asOf` → `overdue`（四桶之和）归类。满足 `totalOpenAmount = overdueAmount + notDueAmount + dataQualityExcludedAmount`（`totalOpenCount` 同理），三者互斥且完备，不含未挂发票的预收款。`overdueRatio = overdueAmount / totalOpenAmount * 100`，`over90ShareOfOverdue = buckets["90+"] / overdueAmount * 100`（均保留 2 位小数的百分数数值）。
- **客户分布 label**:`byScale / byType / byStatus` 在路由层用 `lib/shared/enum-maps.ts` 的 `CUSTOMER_SCALE_MAP / CUSTOMER_TYPE_MAP` 翻译成中文,前端 `valueEnum` 不必再维护;`key` 仍保留原始 code 供筛选/导出。
- **业务人员业绩行级隔离**:受限角色 (SALES/EXPERT) short-circuit,只返回自己一行;其它角色查 `isSystem=false AND role.code != "ADMIN" AND status=ACTIVE` 的用户。
- **Top 客户 metric**:`metric=contract` 时筛 `total > 0`,`metric=payment` 时筛 `paymentTotal > 0`,避免按所选维度无数据的客户出现在榜上。
- **账龄基准 `Invoice.dueDate`**: 合同约定付款日(可空);`getInvoiceAging(basis="due")` 优先用 `dueDate`,回退 `actualIssueDate`。
  新增/编辑发票时由用户在开票审核/录入时填写;历史 ISSUED 发票 SQL 回填 `actualIssueDate + 30 天`(迁移 `20260703_aging_redesign`)。
- **历史表保留 `DunningNote`**: Prisma 保留模型及 Invoice / User 关系，仅用于兼容既有数据库与历史数据；无运行时 service / API / UI 入口，也无权限消费者。不得通过新迁移删除该表或历史记录；需要查询时由 DBA 只读访问。

### 8.2 看板 / 导出
- **业务总览工作台（`/dashboard`，v0.30.4 重构）**：严格区分区间流量与时点存量。
  - 区间流量：新签合同额（`ACTIVE/CLOSED`、非 `isLegacyZeroAmount`、`signDate` 在区间内）、已开票净额（`ISSUED/RED_FLUSHED` 净额、含红冲负票张数）、已回款额（`CONFIRMED/RECONCILED`、`receivedAt` 在区间内）+ 上期同进度对比（月→上月同期天数收敛、季→上季同期、年→去年同期、自定义→紧邻前一等长不相交区间；上期 ≤0 时增长率返回 `null`）+ 主趋势图（月按日、季按锚定 7 天段、年按自然月，各桶求和严格等于流量 KPI）。区间边界固定东八区业务日历（`businessDayStart` / `businessDateParts`），不依赖服务器本地 `TZ`。
  - 时点存量：当前未收发票余额（三类互斥拆分 + 四桶逾期结构）、生效中合同累计履约进度（`ACTIVE` 非 legacy 合同总额、累计 `INVOICE_ISSUED_AMOUNT_STATUSES` 净开票、按 `contractId` 累计回款含预收款）、风险与行动（逾期应收、逾期未完结、待财务审核、超期未有效开票按在线 `linkage.noInvoiceDays` 与净开票 ≤0.01、7 天到期；合同类行动按逾期→临期→未开票优先级互斥归类，排除已续签源合同）。
  - Top 5 客户：`byContract`（按区间新签）与 `byPayment`（按区间回款）分别取真 Top 5（均筛金额 >0），前端即时切换不重排伪榜。
  - 同源明细抽屉：卡片、行动项、四桶点击均打开同源钻取抽屉（`GET /api/dashboard/drilldown`），复用同一 where 构造与分类纯函数，服务端返回未分页 `totalCount` / `totalAmount` + 分页 `items`（行链接直达单据详情），保证抽屉合计等于卡片数字。
  - 权限与范围：`SALES`/`EXPERT` 为 `PERSONAL`（`ownerEq` / `ownerViaContract` 行级范围），其余为 `COMPANY`；前端所有入口按 `session.user.permissions`（`hasPermissionInList`）判断目标资源 `READ`；`page.tsx` 为 Server Component 注入 session 用户，数据仍由客户端 SWR 拉取 summary。跨期切换中 `periodMismatch` 明确标注并降透明显示旧区间数据，此时钻取仍按屏幕 `data.period` 请求；AI 卡片默认收起并跟随屏幕已加载的 `period.key`。
  - 废弃展示：移除 Dashboard 上的静态镇街客户分布（与区间无关且漏掉未填镇街客户造成总数不一致）、混入草稿/待审/计划单的状态金额合计饼图/列表（与上方 KPI 冲突）以及顶部常驻 AI 大卡。
- **统计分析总览（`/statistics/overview`，v0.30.5 重构）**：`/statistics` 默认重定向到此页。保留年度总结、账龄分析、业绩排行、异常数据四个专项子页不变，顶部提供四子模块快捷入口。统一区间语义（默认本月，支持 `preset` 或 `from/to`，自定义支持 `YYYY-MM-DD` 东八区自然日与带时区 ISO）；KPI 区分区间流量与时点未收；新增同群转化 `conversion`、区域全量分组与 Top10+精确「其余」客户榜（每个指标下展示行之和严格等于区间流量，页面显示「合计对账一致」）、客户画像（仅 `byScale`/`byType`）与同源钻取抽屉。
- **行政人员（OPS）金额可见性（v0.30.4 文档对齐）**：现行代码权限矩阵与统计/列表 service 并未隐藏 OPS 金额（旧文“无金额”描述已过时），持 `STATISTICS:READ` 即可查看 Dashboard 与统计页金额；本次不额外发明局部遮蔽，同步修正文档描述。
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
- **非年度事实目录口径（v0.30.4）**：非年度（工作台/统计总览）`buildBusinessFactMap` 不再提供跨对象流量比值 `UNPAID_AMOUNT` / `INVOICE_RATE` / `PAYMENT_RATE`；`RECEIVABLE_TOTAL` 改为 `当前未收发票余额`（`position.totalOpenAmount`），新增 `OVERDUE_TOTAL`（当前逾期应收）、`OVERDUE_RATIO`（逾期占总未收比例）、`NOT_DUE_TOTAL`（当前未到期应收），90+ 与 DQ 事实统一取自 `position` 且标签写明占逾期应收/单列。规则降级摘要（`generateLocalSummary`）同步使用上述时点事实。年度分支（`data.annual`）保留原年度事实键。事实目录进入 payload 参与缓存哈希，口径变化自然失效旧缓存。`AiReportCard` 新增可选 `collapsible`（默认 `false`）与 `periodLabel`。

### 8.4 DeepSeek 场景模型与客户端底座

| Profile / 通道 | 默认模型 | 思考与采样参数 | max_tokens / 超时 | 用途 |
|---|---|---|---|---|
| `EXTRACT` | `DEEPSEEK_EXTRACT_MODEL` = `deepseek-flash` | `thinking.disabled`, `temperature=0` | 8192 / 60s | 合同要素提取(唯一结构化提取提示,30 天内容哈希缓存) |
| `REVIEW` | `DEEPSEEK_REVIEW_MODEL` = `deepseek-v4-pro` | `thinking.enabled`, `reasoning_effort="low"`, 不传 temperature | 16384 / 150s | 合同综合研判(摘要模板、重点关注、草稿) |
| `REPORT` | `DEEPSEEK_MODEL` = `deepseek-flash` | `thinking.disabled`, `temperature=0.2` | 1536 / 25s | 经营解读(异常时网络/限流外层再补 1 次后降级规则) |
| OCR 通道 | `/v1/tools/ocr` | `purpose="text_recognition"`, 195s 超时 | 按成功页计费 | PDF/Word/图片识别,原件不入 Files API |

- **客户端协议**:所有 chat 带 `response_format=json_object`、`user_id`(ASCII 用户 id,系统任务用 system,用于上游 KV/安全隔离);思考开启时不传 temperature;`reasoning_content` 不落库。提示结构为“静态系统提示 + 固定分页序列化文档 + 任务指令/完整非空 JSON 形状示例”以利用前缀 KV cache。
- **重试分层**:网络/超时/429/5xx 在 `callAiChat` 内不内重试,抛带 `aiCode/retryable/retryAfterMs` 的 `AiCallError`;仅空白返回、`finish_reason=length`、Schema/引文/占位符失败在 `callAiChat` 内做最多 1 次立即修复(尾部追加 user 纠正消息保留前缀缓存)。HTTP 200 后先取 usage/model 再 `parse`,确保校验失败也按真实 token 记 FAILURE 与成本。
- **计价**:读取 `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`/`reasoning_tokens`;v0.30.0 起 `estimateTokenCostUsd` 与 `estimateOcrCostUsd` 改读在线参数 `ai.modelPricesUsdPer1M`（按模型缓存命中/未命中/输出单价）与 `ai.ocrPriceUsdPerPage`（默认 `0.000225` USD/页，即 `$0.225/千页`），默认值对齐官方高峰刊例保守估算（不假定节假日历）。OCR 写 `billedPages`，token 列记 0。并发信号量限制 OCR=2、LLM=4 且覆盖整个 body 读取。
- **开关与日成本硬护栏**:`isAiOutboundEnabled` 改读在线 `ai.enabled`（全局）与 `ai.prefillEnabled`/`ai.reviewEnabled`（预填/研判开关），三者声明了 envKey（`DEEPSEEK_ENABLED`/`DEEPSEEK_PREFILL_ENABLED`/`DEEPSEEK_REVIEW_ENABLED`）故按 DB > env > 默认回退；`BUSINESS_REPORT` 开关仍读 env `DEEPSEEK_BUSINESS_REPORT_ENABLED`。`assertAiReady`（每次真实 HTTP 出站前、`executeChat` 每次 attempt 开头）先 `ensureConfigFresh()` 检查开关与 `DEEPSEEK_API_KEY`，再查东八区自然日累计 `costEstimate` 是否 ≥ `ai.dailyCostLimitUsd`（默认 `"5"`，回退 `AI_DAILY_COST_LIMIT_USD`），超限抛 `AiCallError`（`aiCode="BUDGET_EXCEEDED"`、`status=503`、`retryable=false`）。`callAiChat` 在 `executeChat` **之前**先查 `AiResponseCache`（非 force 且 `cacheResult !== false` 时命中未过期即直接返回），因此缓存命中不触发该出站闸。可选 `DEEPSEEK_EXTRACT_MODEL` / `DEEPSEEK_REVIEW_MODEL` 覆盖模型名仍走 env。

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
- **限流**:每用户同时最多 2 个活动任务;预填/研判每小时新建上限改读在线 `ai.prefillHourlyLimit` / `ai.reviewHourlyLimit`（默认仍为 30/20，`buildCapabilities` 同步返回给前端），force 同目标 10 秒防抖。
- **AI 后台与权限**：`/admin/ai-usage`（页面名「AI 用量与任务」）统一使用 `RESOURCE.AI_USAGE`（读 `READ`、策略/重试/唤醒 `UPDATE`、导出 `EXPORT`），不再借用 `OPERATION_LOG.READ` 或 `ADMIN` 硬编码。页面分三个 Tab：
  - **用量看板**：`GET /api/admin/ai-usage` 返回汇总、预算状态、日趋势、功能/用户/模型维度占比与明细分页。`fetchFactsForRange` 先查**不带业务筛选**的 `AiUsageDailyStat` 覆盖日期集合 `coveredDates`，再用业务筛选条件查 `coveredDates` 内的日表行，明细只查 `uncoveredDates + today`——从数据源上保证日表与明细**零重叠、零遗漏**。日表事实与明细事实统一映射为 `UsageFact` 后由纯函数 `summarizeFacts` / `buildTrend` / `groupFacts` 聚合。由于日表不含状态/缓存命中/反馈维度，带这三类子集筛选时汇总、趋势与占比退回现存明细口径并在响应 `note` 中提示已清理历史不纳入。导出 `GET /api/admin/ai-usage/export` 走 `exportAiUsageLogs`（`AI_USAGE.EXPORT` + `exportMaxRows()`）。预算查询 `GET /api/admin/ai-usage/budget` 需 `AI_USAGE.READ`。
  - **任务队列**：`GET /api/admin/ai-tasks`（`AI_USAGE.READ`）返回分页列表与计数（识别 `status='RUNNING' AND leaseUntil < now - 2min` 的 `STALLED` 疑似悬挂，`STALLED_LEASE_MS = 2 * 60_000`）；`POST /api/admin/ai-tasks/[id]/retry`（`AI_USAGE.UPDATE`）仅允许 `FAILED` 行，以 `updateMany({ where: { id, status: 'FAILED' }, data: { status: 'PENDING', attemptCount: 0, dedupeKey: <random>, ... } })` CAS 防重，`count=0` 抛 409，成功后写 `AI_TASK_RETRY` 审计并 `kickAiWorker()`；`POST /api/admin/ai-tasks/wake`（`AI_USAGE.UPDATE`）执行 `drainAiTasks({ budgetMs: 20_000, maxConcurrent: 2 })` 并写 `AI_TASK_DRAIN_MANUAL` 审计。前端重试/唤醒完成后经 `loadRef.current(true)` 按最新筛选刷新，且请求序号丢弃过期响应。
  - **AI 策略**：内嵌 `ConfigScopePanel scope="ai"` 编辑 12 项 `ai` 参数（见 §15.1）。
- **用量先聚合后删（`ai-maintenance`）**：注册为 `inRunAll: true`、`minIntervalHours: 24` 的任务。每次执行先删 `expiresAt < now - 7d` 的 `AiResponseCache`；再按 `ai.usageDetailRetentionDays`（默认 180，30～730）和最早超期明细定位所有满足 **`nextDayStart < now - retentionDays` 的已结束东八区整天**，每 30 天一个 `$transaction`（timeout 120s），每天严格按 **删当日 `AiUsageDailyStat` 旧行 → 原生 SQL `GROUP BY "feature","model","userId"` + `COUNT(*) FILTER (...)` 聚合 14 项指标写入新日表行 → `deleteMany` 删除 `[start, nextStart)` 的 `AiUsageLog`** 原子提交。查询看板合并时天然保持长期历史总量与按日趋势。
- **月度预算 WARN / BLOCK 与日/月边界**（`server/services/ai/budget.ts`）：
  - 东八区当月起点由 `computeMonthStart` 计算（`Asia/Shanghai` 无夏令时），成本按当月 `AiUsageLog.costEstimate` 实时求和；`monthlyBudgetUsd` 为 `null`/空串/非正数时视为未设月预算。
  - `WARN`（默认）只告警不拦截：`logAiUsage` 在非缓存命中 `SUCCESS` 落库后异步调 `recordBudgetWarningIfCrossed`（失败只 warn 不影响主流程）。档位为 `warnPercent`（默认 80）与 100 两档（`ratio >= 1 ? 100 : ratio*100 >= warnPercent ? warnPercent : null`），通过 `audit()` 写 `action='AI_BUDGET_WARNING'`、`entity='SystemConfig'`、`entityId='ai.monthlyBudgetUsd'`、`after.threshold` 为数值档位的记录，去重 `where` 固定含 `at: { gte: 月初 }` 与 `diff: { path: ['after', 'threshold'], equals: threshold }`。**并发安全**：事务内先 `pg_advisory_xact_lock(hashtext('ai-budget-warning')::bigint)`，再复查 `findFirst` 后写 `audit`，同事务随后若发现 `AUDIT_FULL_PAYLOAD=false` 把 `after.threshold` 脱敏成了 `<redacted>` 则只把数值 `threshold` 合并补回 `diff.after`（其它脱敏字段不动）。**不发 `Message`、不新增 `MessageType` enum，每个阈值当月最多一条**。
  - `BLOCK` 双层拦截：① 任务编排 `orchestrator` 在预填/研判入队与 worker 执行前调 `assertWithinBudget({ recordUsageLog: false })`（预检不提前写未出站用量日志）及 `isAiOutboundEnabled` 开关检查；② `client.ts` 的 `assertAiReady` 在真正上游 HTTP 出站前查月预算，若 `mode==='BLOCK'` 且当月已用 ≥ 预算，在 `executeChat` 的 try 循环之外显式调用一次 `logAiUsage` 写**恰好 1 条** `status='FAILURE'`、`cacheHit=false`、`costEstimate=null`、`errorMessage` 以 `AI_BUDGET_EXCEEDED` 开头的记录，随后抛 `AiCallError("本月 AI 预算已达上限...", { status: 503, aiCode: "BUDGET_EXCEEDED", retryable: false })`——不进入循环内的 `logFailure`，因此不会重复记失败日志，worker 见 `retryable=false` 不重试。**底层 `callAiChat` 缓存命中在进 `executeChat`/`assertAiReady` 前已返回，故缓存命中免费放行、不产生出站拦截**。预算汇总查询本身若异常则告警并放行本次（fail-open 保护业务连续性，与缓存/日志降级策略一致）。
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
- `GET /api/statistics/overview?preset=month|quarter|year` 或 `?range=...`（别名）或 `?from&to`（v0.30.5 重构）
  - 需登录 + `STATISTICS:READ`。`preset` 与 `range` 同时传入不同值、`from`/`to` 非法或倒序均返回 **400 `VALIDATION_FAILED`**（不再抛普通 Error 落到 500）；`from`/`to` 支持 `YYYY-MM-DD`（东八区自然日起止）或带时区 ISO；无参数默认本月。
  - 新结构化响应：`meta { generatedAt, asOf, scope, scopeLabel, rowRestricted }`、`period`（与 Dashboard 同结构）、`granularityLabel`、`flow { contract, invoice: FlowKpi & { negativeCount }, payment }`、`receivables`（截至 `period.to` 的三类互斥拆分）、`conversion`（同群新签合同转化：`contractCount, contractAmount, invoicedAmount, paidAmount, invoiceCoverageRate, paymentAchievementRate, invoicedPaymentRatio, asOf, note`）、`customers { total, newInRange }`、`trendGranularity`、`trend`、`breakdown { regions: RegionBreakdownItem[]（全量区域行，合计=flow）, customerRankings: { contract, invoice, payment }（各为 Top 10 + 若有剩余时的其余汇总行，按各自指标值合计=flow） }`、`customerProfile { total, byScale, byType }`（切片 count 之和 = `customers.total`）。
  - 向后兼容保留 legacy 字段：`overview`（数值公式与 `getOverview` 完全一致，页面不消费其跨期比值）、`series`（按月汇总且合计等于 flow）、`distribution: { byScale, byType }`（每项 `{ key, label, count }`，不再虚构不存在的 `byStatus`）、`townDistribution`、`customers { total, newInRange }`（`newInRange` 默认本月新增，不再退化为客户总数）。
  - **默认行为修正（上线需知）**：旧版无参数时 KPI 用全期、趋势退化为近 365 天、`newInRange` 等于全部客户；v0.30.5 起默认明确为本月 `preset:month`，KPI、趋势、新增客户、导出与 AI 解读统一同一区间。外部脚本若需全期请显式传覆盖全期的 `from/to`。
- `GET /api/statistics/invoice-aging?basis=issue|due&customerId=&ownerUserId=&contractId=&buckets=0-30,31-60&minAmount=&page=1&pageSize=20|50|100&sort=daysOverdue:desc|amount:desc|customerName:asc`
  - 账龄基准 `basis`: `issue` 走 `Invoice.actualIssueDate`;`due` 走 `Invoice.dueDate`(回退到 `actualIssueDate`)。
    ISHCN 发票 SQL 回填 `dueDate = actualIssueDate + 30 天`,非 ISSUED 状态保持 NULL。
  - 桶多选 `buckets`: 逗号分隔; 不传或 4 桶都选 = 不过滤
  - 响应 `{ buckets, total, rows, summary, position, byCustomer, byOwner, pagination, basisUsed }`:
    - `buckets` 为逾期四桶（不含未来基准日）；`total`/`rows` 为过滤后逾期行数与当前页（`pageSize` 最大 200）
    - `summary`: `{ totalReceivable, over90Amount, over90Ratio, largestInvoice, customerCount, ownerCount, dataQualityExcludedAmount, dataQualityExcludedInvoiceCount }`（基于过滤后逾期行；`dataQualityExcluded` 隔离统计只针对已到期行）
    - `position`（v0.30.4 新增）：`ReceivablePosition`（固定到期基准的三类互斥拆分，字段见 §8.1），不受分页、`buckets` 多选、`minAmount` 过滤影响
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
  - `type=overview`（v0.30.5 重构）：接受 `preset` 或 `from/to`（同 overview API 规则），需 `STATISTICS:EXPORT`；与 `/api/statistics/overview` 共用 `collectStatisticsOverviewBase` + `aggregateOverview`，输出 5 个 sheet：`核心指标`、`趋势明细`（含合计行）、`区域分析`（含合计行）、`客户贡献`（含合计行）、`客户画像`。金额为原生数字单元格，百分比行 `单位` 列为 `%`（不再混入金额列），不再导出误导性的「未回款额/区间开票率」行；超出 `exportMaxRows()` 时通过追加「其余合计」行保证导出列合计仍等于 KPI 总盘。文件名仍为 `总览_<YYYY-MM-DD_HHmm>.xlsx`。
  - 路由末尾补了未知类型兜底 `throw ApiError(400)`，消除隐式 `undefined` 返回。
- `GET /api/dashboard/summary?range=month|quarter|year` 或 `from=<ISO>&to=<ISO>`（v0.30.4 重构内部 BFF）
  - 需登录 + `STATISTICS:READ`；预设优先于 `from/to`，自定义时 `from > to` 返回 400 `VALIDATION_FAILED`。
  - 响应 `DashboardSummary`：`{ meta: { generatedAt, scope: "COMPANY"|"PERSONAL", scopeLabel, rowRestricted, basis: "due" }, period: { key, preset, from, to, previousFrom, previousTo, comparisonLabel }, flow: { contract, invoice: FlowKpi & { negativeCount }, payment }, customers: { total, newInRange }, receivables, fulfillment, actions, trendGranularity, trend, topCustomers: { byContract, byPayment } }`。
  - `FlowKpi = { amount, count, previousAmount, previousCount, growthRate, countGrowthRate }`（`*Rate`/`*Ratio`/`Progress` 均为百分数数值；`growthRate` 在上期 ≤0 时为 `null`）。`receivables` 为 `position` 去掉 `basisUsed` 并加 `asOf`。所有日期区间为 ISO 字符串；`trend` 各序列求和等于 `flow` 对应金额。
- `GET /api/dashboard/drilldown`（v0.30.4 新增，同源明细抽屉数据源）
  - 参数：`type ∈ { contract-sign, invoice-issued, payment-received, active-contract, receivable, invoice-pending-review, contract-overdue, contract-expiring, contract-uninvoiced }`；区间类可传 `range` 或 `from/to`；`type=receivable` 时可传 `bucket ∈ { all, overdue, not-due, dq, 0-30, 31-60, 61-90, 90+ }`（非应收类型传 `bucket` 返回 400）；`page >= 1`（默认 1），`pageSize` 1..50（默认 10）。
  - 权限：需 `STATISTICS:READ` 及目标资源 `READ`（合同类 `CONTRACT`、发票/应收类 `INVOICE`、回款类 `PAYMENT`），数据范围同 summary 的 `ownerEq`/`ownerViaContract`。
  - 响应 `{ type, bucket, title, basisText, scopeLabel, range, asOf, totalCount, totalAmount, amountLabel, page, pageSize, items }`。`totalCount`/`totalAmount` 为分页前全量合计（`amountLabel` 区分合同总额/开票净额/回款金额/未收余额/申请金额），与 summary 对应卡片完全相等；`items` 含 `id, href, code, title, customerName, contractNo, amount, faceAmount, date, status, statusDomain, daysOverdue, daysUntilDue, invoicedAmount, paidAmount`，`href` 直达对应单据详情。
  - v0.30.5 增强：抽取共享校验 `lib/validators/drilldown.ts`（`drilldownQuerySchema`），同时挂载于 `GET /api/dashboard/drilldown` 与新增 `GET /api/statistics/drilldown`（统计分析页使用后者路径）。区间流量三类 `type ∈ {contract-sign, invoice-issued, payment-received}` 新增可选过滤参数 `customerId`（指定客户）或 `district`+`town`（指定客户区域，空串表示未填；`customerId` 与区域参数互斥、非区间流量类型传过滤参数均返回 400）；`from/to` 同时支持 `YYYY-MM-DD` 与带时区 ISO。应收 `type=receivable` 的统计时点改为 `resolved.to`（预设等于当前时刻，自定义历史区间等于区间末），保证区间末应收卡与抽屉一致。


### 9.8 消息/公告
- `GET /api/messages`：`unread=true|false` 三态筛选；页码模式传 `page/pageSize` 返回 `total`，显式带 `cursor` 参数（首页 `?cursor=`）进入游标模式并返回 `nextCursor`（v0.31.0 修复游标首页无 `nextCursor`）；保留 `q/types/categories` 与归档/回收站兼容 API。
- `PATCH /api/messages/:id`（幂等标已读）、`POST /api/messages/mark-all-read`（body `{}` 全量未读，支持 scope body 兼容）；SSE `GET /api/messages/stream` 推 `ready` / `message:new` / `kick`，hub 订阅表与广播函数由 `globalThis.__qt_notification_hub_runtime` 跨 HMR 共享。
- `GET/POST /api/announcements`、`PATCH/DELETE /api/announcements/[id]`、`POST /api/announcements/[id]/read`（`createMany skipDuplicates` 原子幂等回执）、`GET /api/announcements/[id]/reads`（发布人本人 / ADMIN / OPS 可见）。

### 9.9 基础数据
- `GET/POST /api/users`、`GET/PATCH /api/users/[id]`、`POST /api/users/[id]/reset-password` 等：按 `USER` 对应 action 与 service 规则鉴权；`GET/POST /api/roles`、`GET/PATCH/DELETE /api/roles/[id]` 按 `ROLE` 权限（角色页菜单按 `ROLE.CREATE` 显示）。
- **字典与在线参数**：
  - `GET /api/dictionaries`（支持旧式 `?category=` 下拉、`view=summary`、`view=labelMap` 或分页列表）、`POST /api/dictionaries`（仅 5 类可维护）、`GET/PATCH/DELETE /api/dictionaries/[id]`（DELETE=软停用）、`POST /api/dictionaries/batch-status`、`POST /api/dictionaries/reorder`、`GET /api/dictionaries/[id]/usages`。
  - 字典非导出操作权限为 `SYSTEM_CONFIG.<action>` 或旧 `DICTIONARY.<action>` 任一，且写入还需类目属于 `isDictEditable`；导出 `GET /api/dictionaries/export` 仅认 `SYSTEM_CONFIG.EXPORT`，模板 `GET /api/dictionaries/import-template` 需 `CREATE`，导入 `POST /api/dictionaries/import/preview` 与 `POST /api/dictionaries/import/commit` 入口均需 `CREATE`（走 `requireDictManage`），其中 `commit` 的 `upsertLabel` 模式在更新已存在编码行时还额外调用 `requireDictManage(user, ACTION.UPDATE)`（新建编码行不需要 UPDATE）。
  - `GET /api/system/config`（按 scope 读参数视图：`system` 需 `SYSTEM_CONFIG.READ`、`operationLog` 需 `OPERATION_LOG.READ`、`ai` 需 `AI_USAGE.READ`）、`PUT /api/system/config`（写覆盖，按每个 spec 的 `writePermission` 校验）、`POST /api/system/config/reset`（恢复默认，同样按 spec 写权限校验）。
- **系统概览、任务与健康**（全部在 service 层 `requirePermission`）：
  - `GET /api/system/health`（`SYSTEM_OPS.READ`）、`GET /api/system/jobs`（`SYSTEM_OPS.READ`）、`GET /api/system/job-runs`（`SYSTEM_OPS.READ`）、`POST /api/system/jobs/run`（`SYSTEM_OPS.UPDATE`，body `{ jobName: "all" | code }`）。
  - 通用任务触发入口 `POST /api/jobs/run-all`、`POST /api/jobs/[job]`、`POST /api/jobs/certificates/expire-check` 统一走 `assertCronOrPermission`：有效 `Authorization: Bearer ${CRON_SECRET}` 或 `x-cron-secret` 走 `via="cron"`（落 `triggerType='CRON'`），否则要求登录 session 且具 `SYSTEM_OPS.UPDATE`（落 `triggerType='MANUAL'` 并带 `actorId`）。`[job]` 只接受已注册且 `manualEnabled=true` 的 code；退役的 `weekly-business-report` 保持 410。
- **审计与留存**：
  - `GET /api/operation-logs`、`GET /api/operation-logs/[id]`、`GET /api/operation-logs/meta` 及安全汇总 `GET /api/operation-logs/security-summary`、留存概览 `GET /api/operation-logs/retention-overview`、批次分页 `GET /api/operation-logs/archive-batches`：需 `OPERATION_LOG.READ`。
  - `POST /api/operation-logs/security-unlock`（解锁）、`POST /api/operation-logs/archive-run`（手动触发 `audit-log-archive`）：需 `OPERATION_LOG.UPDATE`。
  - `GET /api/operation-logs/export`、`GET /api/operation-logs/archive-batches/[id]/download`：需 `OPERATION_LOG.EXPORT`（下载直接流式返回 gzip 二进制）。
- **回收与归档**：
  - `GET /api/admin/trash`（业务回收 4 类分页列表，`SYSTEM_DATA.READ`）、`GET /api/admin/trash/retention-rules`（消息留存规则与预计处理量预览，`SYSTEM_DATA.READ`）。
  - `POST /api/admin/trash/preflight`（恢复冲突预检）、`POST /api/admin/trash/restore`（事务恢复；旧 `POST /api/admin/trash` body `{entityType,id}` 兼容入口同样走恢复）、`POST /api/admin/trash/run-maintenance`（手动触发 `message-archive` / `message-recycle-purge`）：需 `SYSTEM_DATA.UPDATE`。
  - 管理端消息归档/回收服务统一改按 `SYSTEM_DATA`：`listArchivedMessages`/`listUsersForFilter` 需 `READ`，`restoreArchivedToInbox`/`adminRestoreRecycled` 需 `UPDATE`，`adminPurgeRecycled` 需 `DELETE`。
- **AI 用量、策略与队列**：`GET /api/admin/ai-usage`（`AI_USAGE.READ`）、`GET /api/admin/ai-usage/budget`（`AI_USAGE.READ`）、`GET /api/admin/ai-usage/export`（`AI_USAGE.EXPORT`）、`GET /api/admin/ai-tasks`（`AI_USAGE.READ`）、`POST /api/admin/ai-tasks/[id]/retry` 与 `POST /api/admin/ai-tasks/wake`（均 `AI_USAGE.UPDATE`）。
- **更新日志（只读 API）**：`GET /api/app-releases`、`GET /api/app-releases/latest`、`GET /api/app-releases/[id]`、`POST /api/app-releases/[id]/read`、`POST /api/app-releases/read-all` 需 `APP_RELEASE.READ`；`GET /api/app-releases/[id]/read-stats` 需 `APP_RELEASE.UPDATE`。写入仍只走 `scripts/release/publish.ts`。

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
4. **字典**：`useDict(category)`（启用下拉）与 `useDictLabelMap(category)`（含停用的中文名映射）在 `lib/client/dict-client.ts` 中以模块 `Map` + SWR 缓存；管理端写后调用 `refreshDict(category)` 同步刷新同标签页的启用列表与 labelMap。只有 5 类可维护字典在【系统 → 字典与参数】开放编辑。
5. **权限**：`<Authority>` 组件（封装 `useAccess()`）按权限点控制按钮可见性；行级数据过滤由后端保证。
6. **图表**：`@ant-design/charts@2.6.7` 属于浏览器端库，**必须动态 `import` 并关闭 SSR**（沿用项目 `next/dynamic(() => import('@ant-design/charts').then((m) => m.Column), { ssr: false })` 惯例，如 AI 用量看板趋势柱图与现有 `dashboard-charts.tsx`），避免服务端预渲染访问 `window` 报错；antd 6 组件属性遵循现行 API（如 `Progress` 用 `size={[-1, 4]}` 而非废弃 `strokeWidth`）。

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
  /releases
  /admin/{users,roles,departments,system,dictionaries,operation-logs,trash,ai-usage}
  # /admin/page.tsx → 按权限重定向；/admin/messages/page.tsx → /admin/trash?tab=archive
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
- **通知中心**：左侧单入口 `/messages`（全部 / 未读 / 已读 / 公告四页签，`?tab=unread|read|announcements` 深链）；右上角铃铛 Badge 打开 `NotificationDrawer`（游标加载更多）。页面与抽屉共用 `components/message/message-item.tsx` + `lib/client/use-message-list.ts` / `use-message-actions.ts`（乐观标已读、跨组件请求去重与缓存事件同步），`DashboardShell` 单次 `useMessageRealtime` 协调 SSE。公告页内阅读/管理能力按实时 `ANNOUNCEMENT` 权限点控制。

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
- **认证**：账号密码（工号大小写不敏感）+ bcrypt 校验（不启用图形验证码）；IP 维度 5 分钟窗口最多 20 次失败（进程内存 `ipBuckets`）；用户维度首次锁定阈值 `security.userMaxFails`（默认 5 次）与首次锁定时长 `security.userLockMinutes`（默认 15 分钟）从在线参数读取，达到 `maxFails + 1` 次后的锁定时长取 `max(60 分钟, 4 × lockMs)`，失败计数 30 分钟衰减；预留企业微信/SSO 接入位（不实现）。
- **审计**：所有状态流转、关键金额字段修改、终态记录、登录认证结果（含失败/锁定/IP 限速/重置令牌失败记 `FAILURE`）入 `OperationLog` / `*AuditLog`；默认保留 **5 年**，`operationLog.retentionYears` 可在线调 **3～10 年**。**超期日志不直接 DELETE**：先 gzip 上传 MinIO `audit-archive/`、`HeadObject` 校验字节数并落 `ArchiveBatch` 后，才按确切 id 分块删库（详见 §15.4）。
- **删除策略**：默认软删除（`deletedAt`），终态财务/业务记录禁止物理删除。客户与合同号/信用代码采用仅约束未软删行的部分唯一索引，软删即释放编码；业务回收站仅恢复客户/合同/附件/公告 4 类（发票走作废/红冲）；合同软删保留 ADMIN 守门、删除预检硬阻碍与非草稿级联确认规则（详见 §15.3）。
- **国际化**：默认 `zh-CN`；预留 `next-intl@4.13.0` 接入位。
- **安全**：密码 `bcrypt@6.0.0`；敏感字段（身份证/银行卡/税号）AES-256-GCM 加密存储；写接口 Zod 校验 + 权限校验。
- **部署**：生产为自托管单机 native systemd（`qt-app.service` 跑 Next.js Node 进程），PostgreSQL 16 与 MinIO 由 docker compose 提供，cron 经 `/etc/cron.d/qt-jobs` 调本机 `127.0.0.1:3000` 应用接口；在线参数在单进程缓存 TTL 15s 内生效。早期“Vercel + Neon”设想已不适用于当前部署（详见 [docs/ops/deploy-current.md](../ops/deploy-current.md)）。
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

## 15. 系统治理与数据生命周期架构约束（v0.30.0）

> 本节汇总系统菜单重构后的现行服务端/前端架构合同；§0.3～§12 中早期 P0～P3 规划文字（如 Vercel Cron、ADMIN 专属字典/回收、改 label 后续全面字典化等）凡与本节冲突，以本节与代码为准。历史方案稿与事故档案不在本节改写。

### 15.1 在线参数中心（`server/services/system/config.ts`）

- **注册表驱动**：`CONFIG_SPECS` 共 23 项（`system` 10 / `operationLog` 1 / `ai` 12），每个 `ConfigSpec` 定义 `key`、`scope`、`group`、`label`、`description`、`valueType`（`number | daysList | boolean | budgetMode | modelPrices | decimal | nullableDecimal`）、`defaultValue`、可选 `envKey`、Zod `schema`、`writePermission`、`unit?`。`daysList` 的 Zod transform 会去重并按从大到小排序（1～5 个 1～365 整数）。
- **三级回退与脏值降级**：`resolveEffective(spec)` 候选顺序为 `db`（仅当 `cache.overrides.has(key)`）→ `env`（仅当声明了 `envKey` 且 `process.env[envKey]` 非空，经 `parseEnvValue` 按类型转换）→ `default`。依次 `spec.schema.safeParse`，第一个通过者生效并标记 `source`；DB/env 失败打 `console.warn` 后尝试下一级，最终必有默认值兜底。
- **缓存与并发加载护栏**：进程级缓存 `{ loadedAt, overrides: Map }` 的 TTL 为 `15_000ms`；`ensureConfigFresh()` 命中 TTL 直接返回，过期则复用同一 `inflight` Promise 合并并发加载。`latestIssuedSeq` / `lastAppliedSeq` 单调序号保证**慢响应回来后若序号早于最新已应用加载则直接丢弃**，不会把旧快照覆盖回新值。加载 DB 失败时保留现有 `cache`（无缓存则置空覆盖 Map），读取侧继续回退 env/默认。
- **写入与恢复默认**：
  - `writeConfigOverrides(actor, values)`：空对象直接返回；先对每个 key 校验已注册、`hasPermission(actor.roleCode, spec.writePermission.resource, spec.writePermission.action)` 和单值 Zod，再基于当前生效值构造合并后 `merged` 调 `assertCrossFieldRules`（当前唯一跨字段规则：`ai.budgetMode === 'BLOCK'` 要求 `ai.monthlyBudgetUsd` 为 >0 的有效数）。任一失败发生在事务前。
  - 然后在 `prisma.$transaction` 内逐个 `systemConfig.upsert`（JS `null` 映射为 `Prisma.JsonNull`）并 `audit(tx, ...)` 写 `SYSTEM_CONFIG_UPDATE`（`entity='SystemConfig'`，`entityId=key`，`before/after` 含生效 `value` 与 `category/label`）；`resetConfigOverrides` 同样先过权限与合并后跨字段校验，再事务内 `deleteMany` 删覆盖行 + 写 `SYSTEM_CONFIG_RESET`（`after` 记录回退后的 env/默认值）。任一项失败整批回滚，**无部分写入**。
  - 两个函数都在事务提交后 `await loadOverridesIntoCache()`，立即刷新当前进程覆盖表；其它进程最多 15s TTL 后刷新。消费端（提醒、冷却、消息归档/清除、登录锁定、AI 开关/限额/单价/日预算/留存天数、审计归档年限）均在消费点先 `ensureConfigFresh()` 再 `getConfig()`，改参数不需要重启进程。

### 15.2 任务注册表、`JobRun` 执行器与系统健康探针

- **任务注册表（`server/jobs/registry.ts`）**：15 个 `JobDefinition` 统一声明 `code`、`name`、`description`、`scheduleText`、`timeoutMs`（默认 15min，`audit-log-archive` 10min）、`inRunAll`、`manualEnabled`、可选 `minIntervalHours`（`ai-maintenance` 与 `audit-log-archive` 为 24h）与 `run(ctx)`。`run` 返回 `{ scanned?, created?, updated?, summary?, error? }`——业务层捕获部分失败时返回 `error` 字符串而不抛出，外层据此落 `PARTIAL`。
- **执行包装器（`server/services/system/jobs.ts` `executeJob`）**：
  1. 先 `reclaimTimedOutRuns(code)`：把该任务 `startedAt < now - timeoutMs` 仍为 `RUNNING` 的行更新为 `TIMEOUT`（写 `finishedAt` 与超时说明），释放部分唯一索引。
  2. 若非 `force` 且声明了 `minIntervalHours`，按最近一次 `status IN ('SUCCESS','PARTIAL')` 的 `finishedAt` 计算 `nextRunAt`；未到时间直接返回 `{ skipped: true, nextRunAt, jobRun: null }`（**不写空 JobRun**）。
  3. 插入 `RUNNING` 行；若撞部分唯一索引 `JobRun_one_running_per_job`（Prisma `P2002`），手动触发抛 409，cron 触发返回 `skipped: true` 并打 warn。
  4. 调 `def.run({ now, actorId, jobRunId })`，外层 `Date.now()` 计真实 `durationMs`（剥离 handler 自带 `durationMs` 防重名）；异常落 `FAILED`，`res.error` 非空落 `PARTIAL`，否则 `SUCCESS`，同时写 `finishedAt`、计数、`summary` 与截断到 2000 字的 `errorMessage`。业务执行失败以记录形式返回给调用方，不抛未捕获异常。
  5. `MANUAL` 触发额外 `audit` 写 `JOB_TRIGGER_MANUAL`；批量入口 `runAllJobsViaRegistry` 给同一批任务分配共享 `batchId`。
- **双通道鉴权（`server/auth/job-auth.ts`）**：`assertCronOrPermission(req, permission?)` 在配置了 `CRON_SECRET` 时先精确比对 `Authorization: Bearer <secret>` 或 `x-cron-secret`（命中返回 `{ via: 'cron' }`）；否则 `requireSession()` 并 `requirePermission(user.roleCode, SYSTEM_OPS, UPDATE)`（可通过参数传其他 permission），返回 `{ via: 'session', user }`。路由据此把 cron 通道落 `triggerType='CRON'`、session 通道落 `'MANUAL'` 与操作人 id。密钥只从 env 读。
- **健康探针（`server/services/system/health.ts`）**：`getSystemHealth` 需 `SYSTEM_OPS.READ`，并行跑应用、DB（`SELECT 1` + `pg_database_size`）、MinIO（`HeadBucket`）、磁盘（`statfs`）、备份与 cron 心跳探针（外部 IO 包 3s `withTimeout`）。`computeHealthAlerts(input)` 是纯函数（只依赖入参 `nowMs`，便于确定性单测），阈值规则见用户手册 §12.9（含探针失败 `DISK_PROBE_FAILED` warn 与 `BACKUP_PROBE_FAILED` critical）。备份探针读 `${BACKUP_DIR || '/opt/qt/backups'}/last-backup.json`，缺文件时回退扫描目录最新 `.dump`；`backup.sh` 用 `EXIT` trap 写 `.tmp` 成功后 `mv` 生成状态 JSON（`minioMirrored` 仅在 `mc cp` 实际成功后为 `true`），trap 最后 `exit "$_rc"` 保持备份脚本原始退出码。
- **前端可观测（`SystemOverviewClient`）**：`SYSTEM_OPS.UPDATE` 控制手动执行按钮；`runJob` 用 `lockRef.current` 在 `fetch` 前同步上锁、`finally` 释放，在途期间禁用所有手动执行按钮（拦截同帧双击与批量/单行交叉并发）；`runs`、`history` 与抽屉请求各带序号 ref，仅最新序号更新 state/loading，`PARTIAL/FAILED` 错误提示统一加中文前缀「部分完成：/任务执行失败：」便于识别与测试。

### 15.3 字典注册表与软删恢复事务模型

- **字典注册表与绑定**：`DICT_CATEGORY_SPECS` 的 5 个 `editable` 项各声明唯一 `binding`：`(customer, industry)`、`(customer, sourceChannel)`、`(contract, serviceType)`、`(employeeProfile, education)`、`(employeeProfile, contractType)`。`countUsagesByCode` 按对应字段 `groupBy` 计数，统一过滤业务行 `deletedAt: null`（员工档案额外过滤关联 `user.deletedAt: null`）；`getDictUsages` 复用同口径分页返回可直接跳转的链接。其余类目 `binding` 为空，`usageCount` 返回 `null`。
- **写入护栏与 label 保护**：`createDict`/`updateDict`/`softDisableDict`/`reorder` 都先 `requireDictManage` 再经 `assertWritableCategory`（内部调 `isDictEditable`）校验目标类目可写，`batchSetDictStatus` 对所选行的 `category` 检查 `isDictEditable`，不接受 UI 传入 `readonly` 绕过。`softDisableDict` 对已是 `isActive=false` 的行直接 noop 返回，否则更新并写 `before/after` 快照（审计 `before` 与 `after` 字段键在同一动作内严格一致，消除“未变字段被误报变更”的假 diff）。`getDictLabelMap` 按 `category` 拉全表（含停用）构造 `{ [code]: label }`；`lib/shared/dict-options.ts` 的纯函数 `withInactiveCurrentOption` 与 `appendDisabledOptionToGroups` 在表单当前值不在启用 options 且 labelMap 有中文名时，注入 `label + "（已停用）"`、`disabled: true` 的保留选项（保留原 code 值不被误改）。
- **软删统一执行器（`server/services/soft-delete.ts`）**：`softDelete(user, spec)` 跑 Serializable 事务，在事务内 `findInTx` 重查未删行 → `preDeleteCheck` → 以单个 `const deletedAt = new Date()` 调 `updateInTx` 更新主表 → `cascadeInTx(tx, deletedAt)` 用**同一个 `deletedAt`** 级联子表 → `audit` 写 `${ENTITY}_SOFT_DELETE`（`after` 合并 `deleted: true`、`reason: spec.reason ?? null` 与级联计数）。遇到 Prisma 写冲突 `P2034` 最多尝试 3 次。
- **预检硬阻碍与级联边界**：
  - 客户：`softDeleteCustomer` 注入 `ownerEq(user)` 归属过滤，`ACTIVE` 未删合同数 >0 抛 `ENTITY_IMMUTABLE`；不级联删除历史合同。信用代码唯一性由 DB 部分唯一索引保证，service 查重同时只看 `deletedAt: null`。
  - 合同：`getContractDeletePrecheck` 与 `softDeleteContract` 都先查 `CONTRACT.DELETE` 再显式检查 `user.roleCode === "ADMIN"`。`computeContractDeleteStats` 只统计 `deletedAt: null` 子项：非 `DRAFT` 发票与所有非 `PLANNED` 回款进入 `blocking`（任何勾选都不能越过）；未删 `attachments` 需 `includeAttachments=true`、未删草稿发票/计划回款需 `includeDrafts=true`，否则在 `preDeleteCheck` 抛 409（`details.reason = 'CASCADE_REQUIRED'` 及计数）。事务级联只对未软删子行 `updateMany` 写同一 `deletedAt`，并对本次软删附件 `deleteMany` 清理 `ContractOcrResult`。
- **恢复状态机（`server/services/admin/trash.ts`）**：
  - 实体白名单 `TRASH_ENTITY_TYPES = ['Customer', 'Contract', 'Attachment', 'Announcement']`；任何其他 `entityType`（含 `Invoice`/`Payment`）在列表参数校验或 `preflight`/`restore` 中直接拒绝。
  - `preflightTrashRestore`（最多 100 项）只读检查存在性、`deletedAt` 是否非空、信用代码/合同号是否被未软删记录占用（合同号占用时 `suggestContractNo` 计算可用新编号）以及父客户是否仍在回收站；附件父合同在回收站只返回 `parent` 提示，不设置 `requiresParentRestore`。
  - `restoreTrashItems`（`SYSTEM_DATA.UPDATE`）串行遍历 items，每项独立 `prisma.$transaction(..., { isolationLevel: 'Serializable', maxWait: 5000, timeout: 20000 })`，事务第一步对目标主表行 `SELECT id ... FOR UPDATE` 行锁。单条抛错被捕获收集进 `failed[]`，不回滚其它已提交项；成功项在同一事务写 `TRASH_RESTORE`。
  - 恢复内部再次复核冲突（不能信任预检后状态）：客户 `overrides.unifiedSocialCreditCode` 键存在时支持改新码或空串→`null`，格式用 `isValidCreditCode` 校验；合同 `contractNo` 冲突可改 1～50 字新码，父客户仍删时必须 `restoreWithParent=true` 且父客户信用代码无冲突才一并清父客户 `deletedAt`；子项连带恢复的条件严格为 `contractId = id AND deletedAt = originalDeletedAt`（外加发票 `status='DRAFT'`、回款 `status='PLANNED'`），**不会恢复非同批删除的子行**。P2002 被统一映射为可读 409 冲突文案。
- **消息归档 vs 消息回收的不同恢复语义**：
  - `MessageArchive` 移回收件箱（`restoreArchivedToInbox`）：单事务内**插入新 `Message`（新 cuid、`readAt: null`）+ 删除 `MessageArchive` 源行**，让接收人重新收到未读提醒；归档源不留在原表。
  - 软删 `Message` 恢复（`adminRestoreRecycled`）：只 `updateMany` 把 `deletedAt` 置 `null`（保留原 `readAt`），限 `deletedAt IS NOT NULL` 且单次 ids ≤200；物理清除 `adminPurgeRecycled` 需 `SYSTEM_DATA.DELETE` 且只删已软删消息。

### 15.4 安全审计与日志先归档后删流水线

- **解锁的服务端副作用**：`unlockAccount` 需 `OPERATION_LOG.UPDATE`，先查目标用户存在，若 `clearIpLimit !== false`（页面固定传 `true`）则查其最近一条失败类 Auth 审计取 `ip`；随后 `clearUserFails(target.id)` 直接更新 DB `User`（`failedLoginCount: 0, lockedUntil: null, lastFailedLoginAt: null`），若有 `ip` 再调 `clearIpFails(ip)` 从当前 Node 进程内存 `ipBuckets` 删除该 IP 桶（当前生产为单机单进程 systemd，立即生效），最后写 `ACCOUNT_UNLOCK` 审计。它不改 `passwordHash` 与 `mustChangePassword`。
- **归档流水线的不可逆点（`server/services/system/archive.ts`）**：
  - 读取侧时间计算 `computeRetentionCutoff(now, years)` 按东八区业务日历回推 N 年（处理闰年 2 月 29 日收敛到目标月末）后构造当天 `00:00:00+08:00` 的 timestamptz 截止时间，查询 `at < cutoff`。
  - 单批最多 `ARCHIVE_BATCH_LIMIT = 100_000` 行（按 `at asc, id asc` 稳定排序，跨批可续跑直到 `remainingCount=0`）。压缩字节先算 `sha256` 和 `objectKey = audit-archive/${yyyy}/${mm}/operation-log-${dateIso}-${nowMs}-${sha256前8位}.jsonl.gz`。
  - **不可逆删除点严格在最后**：`PutObjectCommand` 成功 → `HeadObjectCommand` 成功且 `Number(head.ContentLength) === buf.length` → `prisma.archiveBatch.create` 成功，这三步**全部同步 await 且不设 catch 吞错**，任何一步失败直接向上抛，路由/执行器据此落任务失败/脚本非零退出，**数据库删除循环根本不会执行**。
  - 只有建批成功拿到 `batch.id` 后才按 `ids` 切片（`DELETE_CHUNK_SIZE = 5000`）循环 `operationLog.deleteMany({ where: { id: { in: chunk } } })` 累计实际删除数，再查剩余超期数。删除后的 `AUDIT_LOG_ARCHIVE` 审计单独包在 `try/catch` 里（失败只 `console.error`，不回滚已上传对象和 `ArchiveBatch`，也不把已完成的安全删除伪报为归档失败）。
  - 归档包下载 `openArchiveDownload`（`OPERATION_LOG.EXPORT`）根据批次表里的 `bucket`/`objectKey` 调 S3 `GetObjectCommand`，把 Node `Readable` 转成 Web `ReadableStream` 由路由以 `application/gzip` + `Content-Length` 直接流式返回，不在应用内存整包重读解析，也不把 MinIO 暴露给公网；返回前写 `ARCHIVE_DOWNLOAD` 审计（记录 `objectKey`、批次数与文件大小）。
- **cron 包装脚本职责分离**：Shell 脚本不拼 SQL、不直连 `pg_dump`/`psql` 删表，只做鉴权、HTTP 调用和退出码翻译；业务规则（保留年限、批次大小、MinIO key 规则、`JobRun` 记录、审计）集中在 service，页面手动执行、cron 月度强制与 `run-all` 日节流三个入口复用同一段代码。

### 15.5 更新日志与权限模型的当前边界

- 更新日志保留“只读 API + `publish.ts` 唯一写库”边界：`listReleases` 排序纯按 `publishedAt desc`（`important` 只控制视觉标签、未读首条优先级和 `importantOnly` 过滤，不打乱时间线）；关键词 `keyword` 增加对 `version` 的 `contains insensitive` 匹配。
- `markReleaseRead` 用 `(userId, releaseId)` 复合唯一键 `upsert`（`update: {}` 保留首次 `readAt`）；`markAllReleasesRead` 先在事务外/批量查出全量未删发布与当前用户已读集合求差集，差集非空才 `createMany({ skipDuplicates: true })`，不重写既有 `readAt`。前端展开单条时以会话内 `Set` 做并发去重（接口失败移除 id 允许重试），成功后 `mutate` `/api/app-releases/latest` 同步头像角标与未读弹窗。
- `getReleaseReadStats` 要求 `APP_RELEASE.UPDATE`；应读用户分母固定为 `status='ACTIVE', deletedAt=null, isSystem=false`（离职停用、软删与 `system` 占位账号不计入阅读率），返回 `readRate` 四舍五入到 0.1% 以及已读（含 `readAt`）/未读（含角色名）两份名单，纯只读不修改任何阅读记录。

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

