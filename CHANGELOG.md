# Changelog

本文件记录 qt-biz 每个版本的详细变更。项目快速入口请见 [README.md](README.md)。

## v0.32.1(2027-01-02)热修复：会话失效（单点互踢/禁用/删除）导致 500 死循环（错误编号 1278669662）

修复线上 P1 可用性故障：账号在另一台设备/标签页登录（单点登录 `sessionVersion` 不一致）、被管理员禁用/删除，或改密/重置密码导致旧 JWT 版本过期后，旧会话访问系统报 500 并展示 `错误编号: 1278669662`，且浏览器 Cookie 未被清除，刷新或点击返回工作台都重复 500，用户无法自行回到登录页重新登录。

### 根因链路

NextAuth v4 的 `session` 路由在 `jwt` 回调返回 `null`（本项目用于踢下线）后，仍会继续调用 `session` 回调并把结果写入 `response.body`，随后调用 `jwt.encode({ token: null })`：

1. 自定义 `jwt.encode` 将 `token: null` 透传给 `defaultJwtEncode`；后者默认参数 `token = {}` 对 `null` 不生效，`new EncryptJWT(null)` 抛 `TypeError: JWT Claims Set MUST be an object`（日志中的 `[next-auth][error][JWT_SESSION_ERROR]`）。
2. `jwt.encode` 抛错被 NextAuth 捕获时，`response.body` 已被赋值为 `session` 回调返回的 `{ ...session, user: undefined }`。`getServerSession` 只检查 `Object.keys(body).length` 而 `user: undefined` 也是自有键，于是返回真值对象 `{ user: undefined }`；HTTP `/api/auth/session` 在 RSC 内 `setCookie` 又是空操作，失效 Cookie 留在浏览器里。
3. `app/(app)/layout.tsx` 仅判断 `if (!session)` 后读取 `session.user.mustChangePassword`，抛出 `Cannot read properties of undefined (reading 'mustChangePassword')`，以 `digest: '1278669662'` 渲染全局 500 页。

### 修复内容

- **`jwt.encode` 空 token 保护**（`server/auth/index.ts`）：`token` 为空（`null/undefined`）时直接返回 `""`。NextAuth 原生 `SessionStore.chunk("")` 此时只下发已有会话 Cookie（含 `.0/.1` 分片）的 `Max-Age=0` 删除项而不写入空 JWT，`/api/auth/session` 在下一次响应中干净清除浏览器失效 Cookie，不再产生 `JWT_SESSION_ERROR`。
- **`session` 回调输出零键空 body**：token 为空或缺 `uid`/`roleCode` 时返回 `{}`（与 NextAuth 自身无 sessionToken 时的未登录响应完全一致），保证 `getServerSession` 与客户端 `fetchData`/`useSession` 都严格得到 `null`（未登录），绝不再返回 `{ user: undefined }`。
- **页面空值守卫与回跳提示**：`app/(app)/layout.tsx`、`app/page.tsx` 统一改为 `!session?.user` 判空（与 dashboard/overview/change-password 页对齐）；受保护布局对携带已失效会话 Cookie（含分片 Cookie）的请求回跳 `/login?reason=session-revoked`，展示“在另一台设备登录已自动登出”提示（对齐 `USER_MANUAL.md`），无 Cookie 的普通访客回跳纯 `/login`。

### 兼容与影响声明

- **Auth / 权限语义**：单点互踢（新登录 `sessionVersion +1` 踢旧设备）、禁用/删除立即失效、改密后重新登录、`remember` 未勾选 8h / 勾选 7d 的 JWT 硬上限以及 2s `loadActiveUser` 身份缓存 TTL 均保持不变；不改 `Role.permissions`、不改权限矩阵。仅把“会话失效”的落地表现从 500 死循环修正为跳登录页并清 Cookie。
- **DB schema / migrations**：无变化（0 新迁移，历史 SQL 零改动）。**Storage**：无变化。无需人工清库或改用户密码；已被卡住的用户部署后刷新页面（浏览器后台 `/api/auth/session` 也会清 Cookie）即自动回登录页。
- **测试与验证**：新增 `tests/unit/server/auth-session-revocation.test.ts`（4 例，直接驱动 NextAuth `AuthHandler` + 真实 JWE 加解密）与 `tests/e2e/31-session-revocation.spec.ts`（顶号跳登录/清 Cookie/免手动清 Cookie 直接重登成功/禁用账号）。`typecheck`、`lint`、生产 `build` 通过；隔离库 Vitest 2341 通过（19 个失败均为本机 Windows `spawnSync npx/tsx ENOENT`、WSL 无 `/bin/bash` 与 SQL CRLF 环境差异，与本改动无关，CI Ubuntu 无此问题）；生产模式 Chromium E2E 会话失效 3 例 + 会话生命周期 2 例 + `auto-login` 2 例全通过（连续跑时注意登录接口同 IP 5 次/分钟限流）。

## v0.32.0(2027-01-01)核心业务与财务闭环升级与 2026 年度经营回顾：全屏动画、多票分摊、对账加固与资金并发治理

本版合并发布两条已完成并统一验证的主线：① 按“先止损、再补流程与对账闭环、后做模型与统计结构升级”落地核心业务与财务模块改造（覆盖前后端、数据库迁移、CLI 脚本、测试与持续维护文档）；② 上线 2026 年度经营回顾全屏故事动画与每年 1 月自动登录提醒（含独立提醒状态表与接口）。历史迁移 SQL 零修改、零依赖新增、两份 lockfile 未变；**不静默改写 `Role.permissions` 或种子字典**。

### 数据库、认证与存储影响（显式声明）

- **DB schema / migrations：有变化**。新增 **8 个迁移目录**（迁移 README 序号 **#67–#74**，全部位于 #66 `202612311210_message_archive_grant_qt_app` 之后），所有已提交历史 `migration.sql` 保持字节不变（checksum 实测一致）：

| # | 迁移目录 | 核心内容与数据回填 |
|---|---|---|
| 67 | `202612311300_finance_safety_foundation` | PG 原生 `MessageType` 增加 `PAYMENT_RETURNED`；`Payment.origin`（默认 `'MANUAL'`，区分 `MANUAL` / `SYSTEM_INVOICE_PLAN` / `FORCE_BACKFILL`）存量 `-PLANNED` 行回填为 `SYSTEM_INVOICE_PLAN` 并建 `(origin, status)` 索引 |
| 68 | `202612311301_attachment_upload_integrity` | `Attachment.uploadCompletedAt`：存量回填 `uploadedAt` 兼容；新 `presign` 建行为 `NULL`，仅浏览器同源 PUT 写 MinIO 成功后由服务端写入完成时间 |
| 69 | `202612311302_invoice_app_and_customer_invoice_profile` | `Invoice.applicationNo` 全表非空唯一（Prisma `@default(cuid())` 客户端默认不落 SQL DEFAULT；service 创建显式写东八区 `QT-INV-YYYY-####` 序号，存量回填 `COALESCE(NULLIF(BTRIM(invoiceNo),''),'APP-'||id)`）；`invoiceNo` 改可空并降级为 `WHERE "invoiceNo" IS NOT NULL` 部分唯一索引（**含软删行仍占正式号**，正式号永不复用）；`Customer` 新增 6 个可空开票资料字段 |
| 70 | `202612311303_normalize_blank_invoice_no` | 存量空串/纯空格 `invoiceNo` 归一为 `NULL`（幂等，避免占住部分唯一索引槽位） |
| 71 | `202612311304_reconciliation_hardening` | `BankTransaction` 新增 `direction`（`IN/OUT`）、`accountNo` 及 4 个解绑回滚快照列；六元组唯一约束 `BankTx_Dedupe_Key`（`accountNo, bankRefNo, transactionDate, amount, direction, currency`）；CTE 释放历史重复活跃占用 loser 流水（保留流水行并清占用字段）后建部分唯一索引 `BankTransaction_active_payment_uidx`；新建无外键导入批次台账表 `BankImportBatch`（存量按批次聚合回填并带角色保护 `GRANT` 给 `qt_app`） |
| 72 | `202612311305_payment_allocations` | 重建多票分摊表 `PaymentAllocation`（`(paymentId, invoiceId)` 唯一索引、`invoiceId` 索引、双向 `onDelete: Cascade` FK、`qt_app` 幂等 `GRANT`）；存量未软删 `CONFIRMED/RECONCILED` 且 `invoiceId` 非空回款按整笔回填为分摊行（`id='pa_'||paymentId`，`ON CONFLICT DO NOTHING` 幂等） |
| 73 | `202612311306_payment_confirmed_at` | `Payment.confirmedAt TIMESTAMPTZ(6)` 可空与 `(status, confirmedAt)` 索引；存量 `CONFIRMED/RECONCILED` 行以 `COALESCE(reconciledAt, receivedAt)` **近似回填**（注释标明近似值），历史已收 cutoff 统一使用 `COALESCE(confirmedAt, receivedAt)` |
| 74 | `202701010001_annual_review_user_state` | 年度经营回顾按「用户 × 回顾年份」隔离的提醒/观看状态表 `AnnualReviewUserState`（`(userId, reviewYear)` 唯一、`sessionVersion` 会话去重、`startedAt/completedAt/optOut` 状态、FK Cascade、`qt_app` 幂等 `GRANT`） |

- **全新库引导与 `1302` 前置兼容保护（migration wrapper 行为变化）**：
  - `migrate-deploy.sh`（CI、`dev:setup`、全新库统一入口）除原有 `20260630` enum 撞型与 `20260817` 先于建表失败两条补偿外，新增 **1304 引用 `paymentPrevStatus` 早于补偿列** fresh 时序缺口的精确恢复：仅当库内同时存在未解决 failed `1304` 记录且 `BankTransaction` 表存在而 `paymentPrevStatus` 列缺失时，幂等补列后执行 `migrate resolve --rolled-back` 再由 `prisma migrate deploy` 真实重放（绝不伪装 `--applied`，列已存在仍失败则原样退出；循环上限 6 轮）。修复前全新库会在 `1304` 卡死（CI fresh DB 也会失败）。
  - 新增非迁移纯 SQL 文件 `scripts/shared/pre-migrate-invoice-app.sql`：`migrate-deploy.sh`（循环前）与生产 `scripts/prod/deploy.sh`（每次 `prisma migrate deploy` 前，用 owner `MIGRATION_DATABASE_URL` 与 `npx`）都会执行，防止存量库中 `'INV-1'` 与 `' INV-1 '` 这类原始不同但 `BTRIM` 相同的 `invoiceNo` 在 `1302` 回填 `applicationNo` 时撞唯一约束。空库（无 `Invoice` 表）或约束已存在库通过 PL/pgSQL `RETURN` 直接早退（纯 no-op，不用字面量 `::regclass` 强转）；否则仅为重复组按 `id` 排序 `rn > 1` 的行预填 `APP-<id>`，其余 NULL 行交给 `1302` 原 SQL 回填。预兼容失败立即中止迁移；**不改 `1302` SQL 或 checksum**。生产只读核查确认当前生产 `trim_collision_groups=0` 且 `1300–1306` 均未应用，生产预兼容将匹配 0 行。
  - `scripts/prod/deploy.sh` 日常增量迁移除上述 `1302` 前置 SQL 保护外仍只额外兜底 `20260630`，**不兜底** `20260817` 与 `1304` fresh 时序；已有生产库早已越过 `20260817` 所以日常无碍，**全新生产库首次建库必须先用 `migrate-deploy.sh` 完整引导**。
- **Auth / 权限运行时语义**：认证方式（NextAuth Credentials + JWT）与 DB `Role.permissions` 真源不变，不改 `Role.permissions`、不改默认角色矩阵、不静默剥权。**前端按钮与 `Authority` 显隐**从按静态 `roleCode` 矩阵改为读取会话 `session.user.permissions`（`hasPermissionInList`），与后端第一层权限真源一致；后端 `requirePermission` 与服务层 `FINANCE/ADMIN`、`ADMIN` 角色硬门及归属校验继续并存。年度回顾数据接口复用 `STATISTICS.READ`（不改 `ROLE_PERMISSIONS` 矩阵、不动 DB `Role.permissions`），不修改 JWT 签发逻辑，仅读取会话已有的 `session.user.sessionVersion`（`SessionUser` 类型新增可选字段）；与 `AppRelease` 更新弹窗互斥（年度邀请优先）。
- **Storage（附件存储）：路径与网络模型不变**（年度回顾本身不读写附件，无 Storage 改动）。仍走 `/api/files/presign-upload` 建 `Attachment` 行 → 浏览器带 cookie PUT `/api/files/upload/[id]` 同源代理写 MinIO → `/api/files/raw/[id]` 代理下载；MinIO 不公网暴露。收紧的是**附件完整性校验**（见下）。

### 行为与接口契约变化（上线与外部脚本需知）

- **发票编号与状态规则**：
  - 新建开票页不再手工填写正式 `invoiceNo`，保存后自动生成申请单号 `applicationNo`；正式号在财务“确认开票（`issue`）”弹窗录入（必填、trim 后非空且唯一，电子票 20 位）。后端 `createInvoice` API 向后兼容仍接受可选 `invoiceNo`（显式传入则 trim 后写入查重；省略落 `null`），`applicationNo` 不可通过创建/更新接口指定或修改。展示码统一 `invoiceNo || applicationNo`（空正式号回退申请单号，前端标注“待开具”），发票搜索同时匹配申请单号、正式号、合同号与客户。
  - **票面编辑收紧**：`updateInvoice` **所有角色（含 ADMIN）仅限 `DRAFT/REJECTED`**（事务内先锁合同再锁发票行重读状态与归属、R-08/R-11 校验、税额重算，写 `OperationLog` + `InvoiceAuditLog` 双审计；支持 `null` 清空可选字段）。正式号只能在 `issue` 录入（`updateInvoice` 始终忽略 `invoiceNo`/`applicationNo`）。
  - **专票资料门**：`PERSONAL + VAT_SPECIAL` 在创建/编辑即拒绝；增值税专用发票在 `submit`/`resubmit`/`issue` 状态机 precondition 内校验非个人抬头且 `taxNo` 为 15/17/18/20 位字母数字，否则 422 `INVOICE_INFO_INVALID`（草稿保存允许暂缺）。客户开票资料 6 字段支持 `null` 显式清空与纯空白字符串归一 `NULL`，审计对 `invoiceTaxNo`/`invoiceBankAccount`/`invoicePhone` 脱敏。
  - **作废/红冲与实收解耦**：`void`/`red-flush` 仅取消未确认 `PLANNED` 回款（并同步系统计划），**不再把已 `CONFIRMED/RECONCILED` 实收自动改为 `REFUNDED`**。红冲支持可选 `redInvoiceNo`（默认 `RED-<applicationNo>-<ts>`，超 50 字历史申请单号自动使用有界唯一默认号，恒 ≤50 字），红冲负票拥有自己的 `applicationNo`。账龄/工作台未开票净额口径按 `INVOICE_ISSUED_AMOUNT_STATUSES`（`ISSUED`+`RED_FLUSHED`）净额计算。
- **多票分摊与统一有效已收（核心口径）**：
  - 新接口 `PUT /api/payments/[id]/allocations`（薄路由 + Zod，service `replacePaymentAllocations`）：需 `PAYMENT.UPDATE` 且角色 `FINANCE/ADMIN`；仅未软删 `CONFIRMED/RECONCILED` 回款可编辑；目标发票须未软删、`ISSUED` 且**同合同**（跨合同 422）。每行 `amount > 0`、≤2 位小数、同票不重复，合计 `≤ payment.amount + 0.01`；逐受影响发票（新旧并集）复核“排除本回款旧贡献的有效已收 + 本次分摊 ≤ 票面 + 0.01”（R-11），任一超额整事务回滚。
  - 写库规则：`0` 行清空分摊并置 `invoiceId = null`；`1` 行写 1 行并置 `invoiceId` 为该票（部分分摊也只贡献该行金额）；`≥2` 行逐行写入且 `invoiceId = null`。审计 `PAYMENT_ALLOCATIONS_UPDATE` 记录前后明细，并同步受影响发票系统预建计划。
  - **统一有效已收规则**（`server/services/payment/allocation.ts`）：仅未软删 `CONFIRMED/RECONCILED` 回款计入——**有 allocations 行只按行累加（完全忽略 `Payment.invoiceId`），无 allocations 行才回退 `invoiceId` 整笔金额**（嵌套 allocations 查询不带过滤，杜绝部分行触发全额回退双算）。统一用于发票详情/列表 `remainingPayableAmount`/`confirmedPaidAmount`、创建/确认/调额/对账 R-11、系统计划同步、账龄与快照、发票逾期提醒任务。发票详情与 PDF 的“回款记录”按“计入本票金额（`allocatedAmount`）”展示（与整笔不同时标注“整笔”），关联列表同时包含直接挂票和分摊指向本票的回款。**合同实收 R-12 与合同/客户回款统计仍按合同下实收 `Payment` 总额（未分配余额属合同现金）**。
  - **生命周期联动**：`refund`/`cancel`/`return`（`CONFIRMED→PLANNED`）及解绑恢复到非实收状态时，同事务删除该回款分摊行（保留 `Payment.invoiceId` 作默认回退挂票）并同步计划；解绑恢复到实收状态时保留分摊。对账 `manualMatch`/`confirmMatch` 不改写 `Payment.invoiceId`。前端在回款详情提供“发票分摊明细”表与受控编辑弹窗（仅同合同正金额 `ISSUED` 发票下拉、排除已选重复与负数红冲票、千分位实时合计/未分配、超额禁用保存、失败留弹窗显示原因、成功才关窗刷新）。
- **`Payment.confirmedAt` 首次确认时点**：`PLANNED→CONFIRMED/RECONCILED` 与 force 直接确认写当前写入时刻（force 不受回溯 `receivedAt` 影响）；`CONFIRMED→RECONCILED` 与分摊编辑保留原 `confirmedAt`；退款、退回（`→PLANNED`）、取消与解绑恢复非实收清空为 `null`（重确认写新确认时刻）。历史 asOf 已收按“当前 `CONFIRMED/RECONCILED` 未软删且 `COALESCE(confirmedAt, receivedAt) <= asOfEnd`”在回款级先过滤再按完整分摊归属，防止 `receivedAt` 回溯修改污染；历史已退款时点不回溯重演（冻结快照本就不重写）。
- **系统预建计划重激活**：因足额入账被自动归零为 `CANCELLED`/¥0 的系统预建行，在退款、退回、解绑回计划或移走分摊使有效已收下降时，自动恢复为 `PLANNED` 剩余目标额（写 `PAYMENT_PLAN_AUTO_ADJUST` 审计）；**人工手动取消（仍保留正金额）的系统行不恢复**且不计入手动 PLANNED 占用。
- **合同发布/重开**：`publishContract` 正常发布（默认）要求 `CONTRACT.UPDATE` 且通过归属守门（ADMIN 或合同负责人，非负责人 FINANCE/OPS 运行时获 UPDATE 也不可代发）并强制 `checkPublishable` 完整性检查，缺项抛 **422 `CONTRACT_INCOMPLETE`**（message 含中文缺失项）——旧的“无条件直接发布”调用需补全资料或走强制发布；`force: true` 仅 ADMIN 且 `reason` trim 非空（审计记录 `force` 与 `reason`），仍只允许从合法状态发布。合同详情页新增“检查并发布”（含缺失项提示与仅 ADMIN 可见的强制发布+原因）与“重新打开”（ADMIN + `CONTRACT.UPDATE`、4 枚举 reason、`other` 必填说明）弹窗。自动完结与工作台过期按东八区“止期次日 0 点”判定；工作台逾期 KPI/待办只算 `ACTIVE` 自有合同（不再混入 `CLOSED` 历史强关 `overdue_terminated`）。
- **列表筛选与导出**：
  - 合同列表新增 `serviceType`、`ownerUserId`；发票列表新增 `invoiceType`、`actualIssueDateFrom/To`（东八区起止日），关键词增加合同号匹配；回款列表新增 `method`、`customerId`、`receivedAtFrom/To`、`includeSystemPlans`（`"true"/"false"`）。`listPayments` service 默认口径不变；前端“显示系统预建计划”开关默认关闭并显式传 `includeSystemPlans: "false"`（只隐藏 `SYSTEM_INVOICE_PLAN` 的 `PLANNED/CANCELLED` 预建行，已确认/已对账系统来源真实回款保留），列表与导出同当前筛选参数。ProTable 可搜索列不设自定义错位 `key`，并有反射 `KNOWN_KEYS` 的契约测试锁定。
  - 发票导出 Excel 新增“申请单号”“到期日”，修复“合同号”与“发票号”空值；日期边界 `parseFlexibleBoundary` 严格拒绝 `2026-02-30` 类不存在日历日（400 而非静默进位）。账龄 Excel 导出明细按 200 行/页循环聚合至导出上限 `MAX_ROWS`（不再静默截断在 200 行）。
- **统计与账龄接口参数**：
  - `GET /api/statistics/aging/uninvoiced-contracts` **响应字段更名**：`daysSinceSign` → **`daysSinceStart`**（`signDate` 仍返回作展示，列表改按 `startDate` 升序）。5 个消费方（统计未开票 Tab、工作台待办、合同详情 `warnings.noInvoice`、工作台行动项、`daily-linkage-check`）统一为同一 evaluator：`startDate` + 东八区 `businessDayDiff` + 净有效开票 `≤ MONEY_TOLERANCE(0.01)`（`0.00`/`0.01` 算未开票）+ 严格 `daysSinceStart > thresholdDays`；`thresholdDays` 默认读在线 `linkage.noInvoiceDays`，直接 query/参数限定 **1～365 整数**（不一致旧口径已消除）。
  - `/api/statistics/aging/by-customer`、`/by-owner`、`/invoice-aging` 支持可选严格 `asOf=YYYY-MM-DD`（真实日历日，转东八区当日末；非法日期 400 非 500），`by-owner` 补 `minAmount`（按维度合计过滤，与客户维度一致）；维度聚合与 `getInvoiceAging` 主表同源。统计其余内联 `Number(query)` 全部改 Zod 校验（NaN/负数/越界返回 400）。工作台自定义区间应收卡片与下钻统一用 `resolved.to`。
- **银行导入与对账写回**：
  - 负数金额/支出列/方向列解析为 `direction='OUT'` 且 `amount` 为正绝对值（`0` 拒绝，方向列优先于借贷分列，括号负数兼容）；`OUT` 流水不参与自动匹配（明确拒绝，可忽略）。支持本方 `accountNo`、币种（默认 `CNY`），去重键改为六元组并由 DB `BankTx_Dedupe_Key` 兜底（P2002 计 `skipped` 而非失败）。CSV/TXT 先 UTF-8 fatal 解码、失败回退内置 `gb18030`（GBK 流水无需新增依赖）；行号使用真实物理行号（跳过空行仍报原始行号，粘贴支持 `sourceRows`）。新增 `GET /api/reconciliation/import-template` 下载标准 xlsx 模板（鉴权与导入一致）。导入批次写 `BankImportBatch`（`totalRows/successCount/skippedCount/failedCount`）与批次审计，非 P2002 错误不向客户端泄露原始 Prisma 错误串；前端导入弹窗支持本方账号、下载模板、展示并导出/复制完整失败+跳过明细（CSV 公式注入中和、剪贴板制表符/换行清理）。
  - 对账写回状态机：金额一致推进 `RECONCILED`；金额不一致（容差 0.01 外）推进 `PLANNED→CONFIRMED`（非 `RECONCILED`）并创建带正负号差额（`流水-回款`）的 `AMOUNT_MISMATCH` 差异（|差额|>100 为 HIGH，同流水 OPEN 差异去重）。完整 `paymentPrev*` 快照（状态、原流水号、到账时间、对账人、对账时间）仅首次写回且完整时记录、绝不二次覆盖；无快照或历史半快照解绑只重置流水表不动 Payment。有完整快照解绑按快照精确恢复并同步计划，若原流水号已与其他实收回款冲突抛 409 `PAYMENT_DUPLICATE_REF` 整事务回滚；解绑恢复回非实收状态同时清分摊。活跃匹配流水占用部分唯一索引 `BankTransaction_active_payment_uidx` 保证一笔回款最多被一条活跃流水占用，P2002 映射为友好业务错误（兼容 Prisma 7 driver adapter 嵌套 meta）。存在有效银行匹配的 `Payment` 直接退款被拦截（409，提示先取消匹配）。
- **全局资金锁顺序**：统一为 **`advisory(ref) → Contract → Invoice（按 id 排序）→ Payment`**（对账先锁 `BankTransaction` 行后走同一后续顺序）。修复了 `createPayment(force)` 原先“先锁合同、后取流水号 advisory 锁”与普通 confirm/对账“先取 advisory 再锁合同”构成的 AB-BA 死锁窗口；confirm 的流水号 `ref` 统一 trim 后同时用于 advisory 锁键、查重、落库与审计（消除空白差异绕过锁键）。多票分摊编辑本身严格 `Contract → 排序 Invoice → Payment`（无 advisory 冲突，Serializable + P2034 最多 3 次重试，锁后复查发票并集变化触发重试）。
- **历史账龄趋势与快照**：
  - 纯分桶逻辑抽到 `lib/invoice/aging-calc.ts`（无 Prisma 单例），与 `getInvoiceAging` 同源（顺序统一为基准日到达 → 剩余 >0.01 → DQ 隔离；修复旧内部 `getInvoiceAgingForDate` 把未来基准日 DQ 金额提前计入 `dataQualityExcluded` 的漂移；仅 `DQ_AGING_EXCLUDED_CODES` 隔离）。`position` 三类应收拆分与 `summary.dataQualityExcludedAmount` 的既定差异保留。历史存在性校验 `actualIssueDate <= asOfEnd`（空 `actualIssueDate` 走既定 `basisDate` 回退）。
  - `getAgingTrend` 按东八区业务日轴：非受限角色仍优先用 `AgingSnapshot`（缺失日一次性批量取数回算），受限角色不读全局快照、按 owner 范围一次批量计算全部缺失日——查询次数由每 30 天 90+ 次降为**恒定 ≤4 次**。今日点按当日业务日末口径与快照一致。
  - `runAgingSnapshot` **不再每小时重写过去 29 天**：过去日期仅对缺失键 `createMany({ skipDuplicates: true })`（已存在及并发刚写入行均不改写），今日两个基准 `upsert`；返回 `upserted` 改为**实际写入行数**（历史新增行数 + 今日 2 行），`days` 参数非有限整数或 ≤0 时直接返回 `{ upserted: 0, days: 0 }` 零写入。任务注册描述已同步，任务总数仍为 **15**。

### 安全、权限、附件与通知止损（阶段 1 与后续闭环）

- **客户与归属**：`ownerUserId` 空串、越权指定他人（非 ADMIN）、不存在或停用员工负责人拒绝；客户转移写审计。客户/合同/发票/回款列表“读开放”保留（有 `READ` 可跨负责人浏览），但客户相关子端点补 `CUSTOMER.READ` 检查、写操作继续由 `assertRecordWritable` 限制本人归属；统计、工作台、回收站与受限角色查询强制 `ownerEq/ownerViaContract` 交集（防 query `ownerUserId` 覆盖越权 IDOR）。客户 360 已开票净额与已回款口径修正并同步标签/PDF。
- **权限治理 UI**：角色详情与编辑页矩阵上方新增只读说明 Alert（如实说明 DB `Role.permissions` 约 2 秒缓存真源、经代码核对的 `FINANCE/ADMIN` 与 `ADMIN` 硬门类别、读开放/写归属范围及矩阵不能绕过 service 硬门）。合同发布按钮显隐与后端 `CONTRACT.UPDATE` 对齐（定制去掉 ADMIN 的 UPDATE 时不再显示死按钮）。回款/发票/客户详情 SWR 错误显示可重试 `ErrorBox`；列表“新建/导出”按会话权限显隐，手机 KPI `mobileColumns=2` 防挤压。
- **附件完整性**：新 presign 行 `uploadCompletedAt` 为 `NULL`（存量回填兼容）；绑定合同/发票前必须 `uploadCompletedAt` 非空（拒绝未完成上传或伪造 legacy 快照绕过发布门槛）、tmp 附件只能上传者本人绑定、不重复、不重绑其它父级或员工档案；绑定 `updateMany` 增加 `deletedAt: null` 与影响行数复核（并发删除返回 409 领域冲突），legacy 信任集在事务内基于锁后 `locked.attachments` 校验；历史 `legacy-` 项仅允许保留父单据原有快照 ID。纯 tmp 附件仅上传者可读、父单据软删不可读、已开发票附件非 ADMIN 不可删；软删附件同步从合同/发票 JSON 快照过滤（MinIO 对象保留给存储生命周期/GC）。
- **通知、提醒与日期**：`MessageType` 新增 `PAYMENT_RETURNED`（退回重录通知登记人，枚举/schema/builder/文案映射同步）；`emit` 返回真实插入数（0 插入不广播）；事务内通知 kick 通过 ALS `runWithKickScope` 绑定事务作用域，**commit 后才推送、回滚丢弃、并发事务互不提前/错发**。提醒按东八区日期 `YYYYMMDD` 拼 `entityKey` 去重并按真实插入数累计 `created`；合同到期提醒过滤软删；发票逾期提醒有 `dueDate` 按东八区到期日判定、无 `dueDate` 回退 `invoice.overdueRemindDays`（读在线参数）且排除 `NO_INVOICE_REQUIRED` 隔离发票，剩余未收用统一有效分摊已收计算。序列号年份/月改用东八区 `businessDateParts`。
- **会话/登录/搜索/前端健壮性**：登录表单、JWT/session 空值保护，`GlobalSearch` `highlight` 对可空 `invoiceNo` 安全且搜索发票支持申请单号；发票/回款/客户/合同详情页补齐展示字段、正式号只读说明、红冲弹窗可选红字发票号、催收登记弹窗与完整的关联回款份额列。前端清理本次涉及页面的 AntD v6 弃用属性（`Alert message`→`title`、`Space direction`→`orientation`、`Drawer width`→`size`、`Modal maskClosable`→`mask.closable`、风险报告 `List` 改语义列表），消除相关页面 dev 弃用警告（非本次范围的 `releases/page.tsx` 与 `profile-wizard.tsx` 未改动）。
- **财务移动端底部导航**：`FINANCE` 角色手机底部导航为 5 项紧凑入口（工作台 `/dashboard`、开票 `/invoices`、回款 `/payments`、对账 `/payments/reconciliation`、消息 `/messages`）；其他角色保持原 4 项不变。选中态按路径段边界最长 `href` 前缀匹配（`/payments/reconciliation` 精确选中“对账”而非“回款”；非财务 `/contracts/workbench` 只选中“我的”不选中“合同”）。纯函数与 375px/390px 浏览器几何均锁定无溢出重叠。
- **分期计划与预留字段**：`installmentPlan` 显式传入时必须为非空数组、每期 `amount > 0` 且合计等于合同 `totalAmount`（容差 0.01，整数分计算，422 `VALIDATION_FAILED`）；更新时计算生效 `plan` 与生效 `total`（调低 `totalAmount` 也会校验既有非空计划），未触碰的历史 `[]`/非数组旧 JSON 不阻塞无关编辑（保持 Zod `.omit` 兼容，不对 schema 挂 `.superRefine`）。合同详情“详细信息”内新增只读“分期计划”表与合计/合同总额展示。`completionInvoiceRatio`（默认 0.95）经核实**当前不参与任何计算或校验**，文档已如实标注为预留存储字段。

### 年度经营回顾全屏故事动画与登录提醒

新增数据驱动的年度经营回顾全屏故事动画与每年 1 月登录提醒机制（当前正处于 2027 年 1 月窗口内，部署上线后符合条件用户在窗口期登录将收到 2026 年度回顾邀请）：

- **路由与形态**：新增 `/annual-review/[year]`（位于 `app/(app)` 下继承登录与强制改密守卫，仅允许查看 `2000` 年至上一已结束自然年），10 幕约 116 秒全屏故事动画，深海军蓝 + 品牌蓝 + 香槟金舞台，纯 SVG + `requestAnimationFrame` 驱动数字滚动与图表生长，不引入新依赖、不渲染 MP4。支持播放/暂停、上一/下一幕、点进度段跳幕、重播、键盘方向键/空格/Esc、触屏横滑切幕；切后台自动暂停；`prefers-reduced-motion` 默认暂停并直接显示终值。舞台通过 React Portal 挂到 `document.body`，避免外层 `Content` 的 `.app-anim-in` 变换包含块导致 `position: fixed` 错位。
- **每年自动循环**：每年东八区 `1 月 1 日 00:00:00.000` 至 `1 月 31 日 23:59:59.999` 自动开启上一自然年（2027-01 回顾 2026，2028-01 自动回顾 2027），不依赖 cron 或手工开关。窗口外不再自动弹窗，仍可从年度总结页头部按钮、右上角头像菜单或直达链接回放。
- **提醒规则**：新增 `AnnualReviewUserState`（`(userId, reviewYear)` 唯一）。`GET /api/annual-review/prompt` 在窗口内以 `session.user.sessionVersion` 原子认领本会话一次提醒（同一登录会话刷新与并发不重复弹，跨设备一致）；点“稍后看”/X/Esc 仅跳过本次；到达最后一幕幂等写 `completedAt`、或点“本年不再提醒”写 `optOut=true` 后，本年度不再自动提醒，但不影响下一年度自动开启。与登录后 `AppRelease` 版本更新弹窗互斥：年度邀请优先，`AppRelease` 在邀请关闭后或无邀请时再弹（邀请接口异常静默放行旧弹窗）。
- **数据与权限**：数据接口要求 `STATISTICS.READ`（复用现有资源，不改 `ROLE_PERMISSIONS` 矩阵、不动 DB `Role.permissions`）。所有具权限角色看**全公司**汇总、月度曲线、服务结构、区域与账龄；实名 Top5 客户与负责人金额榜仅不受行级限制的角色（`ADMIN/FINANCE/OPS`，`!isRowRestricted`）在服务端查询并返回，SALES/EXPERT 返回 `null` 且服务端不查询姓名，只看非个人集中度等汇总卡。服务端 10 分钟有界内存缓存仅按 `${year}:rank|agg` 两个变体缓存非用户聚合结果（最多 4 个 key），`viewer` 逐请求合并。
- **业务口径**：区间统一用 `businessDayStart(y,1,1)` / `businessDayEnd(y,12,31)` 东八区边界，金额全程 `Prisma.Decimal`。新增客户按“历史首份有效合同（ACTIVE/CLOSED、非 0.01 占位、未软删）签日落在当年”计算（避免 2026-06 迁移补录导致 `createdAt` 虚增到两千余家），并与存量成交客户互斥加总成年度成交客户；服务类型按字典中文 `label` 合并展示（Top5 + 其余合计，不展示 `LEGACY-*` 原始编码）；实收按 `receivedAt` 统计 `CONFIRMED/RECONCILED`（排除 PLANNED 计划、退款、取消）；年末逾期应收在精确年末时点按有效分摊 + `COALESCE(confirmedAt,receivedAt)` cutoff 与 DQ 隔离回算（`getAnnualAgingAt` 抽出的共享纯 reducer `server/services/statistics/annual-aging.ts` 复用，原返回结构不变）。因续签关联 `renewedFromId` 历史覆盖不全，动画不展示续签指标。
- **新增 API**：`GET /api/annual-review/prompt`、`POST /api/annual-review/state`（`start|complete|optOut`，strict Zod 拒绝越权字段）、`GET /api/annual-review/[year]`；统一返回 `Cache-Control: private, no-store`。

年度回顾数据与迁移边界：新增 `prisma/schema.prisma` 模型 `AnnualReviewUserState` 与新迁移 `prisma/migrations/202701010001_annual_review_user_state`（排在 `202612311306` 之后，含 `pg_roles` 保护与 `GRANT ALL ON TABLE "AnnualReviewUserState" TO qt_app`，不改写任何已提交迁移）。
### 催收、数据质量与运维 CLI

- **催收跟进闭环（`DunningNote`）**：发票详情新增“催收跟进记录”区与“登记催收跟进”弹窗（状态 `CONTACTED/PROMISED/DISPUTED/LEGAL`、渠道 `PHONE/WECHAT/EMAIL/VISIT`、最近联系时间、可选承诺付款日、备注 ≤1000 字），账龄列表提供“催收”直达。API 仅 `GET/POST /api/invoices/[id]/dunning`（**append-only 只追加，无修改/删除接口**）；要求 `PAYMENT.CREATE`，SALES/EXPERT 还须通过合同归属写校验；service 内二次校验枚举、真实日历日期（拒 `2026-02-30`）与 `promisedDate` 空串归 `null`，写库与 `DUNNING_NOTE_CREATE` 审计同事务。
- **数据质量（DQ）在线治理**：分类规则抽为纯函数 `lib/invoice/data-quality.ts#classifyInvoiceDqIssues`，离线脚本与在线 service 共用。异常数据页新增“重新检测数据质量”（按权限显隐，服务端 `INVOICE.UPDATE` + `FINANCE/ADMIN` 硬门）与预览确认弹窗：默认 `apply: false` 只预览将新增 OPEN / 自动 RESOLVED / 重新 OPEN 计数（`entityId` 审计标识 `ONLINE_RECLASSIFY`、`actorId` 为操作人），确认 `apply: true` 在 Serializable 事务内执行、清理脏 `resolvedAt`、幂等重跑全 0 并写审计。`classify-invoice-dq.ts` 修 dry-run `issueRows` 把问题项数与发票行数混淆的 bug、默认 dry-run 且自动关闭/重开失效项、事务+审计；`backfill-invoice-dq-dates.ts` 只覆盖判为异常的日期字段（异常 `dueDate` 用 `invoiceDate + 30 天` 合成账期假设已在 `scripts/README.md` 明示）、事务内行锁复核与审计、默认 dry-run。
- **孤儿 `tmp/` 附件清理 CLI**：新增 `scripts/ops/cleanup-orphan-attachments.ts`（**默认 dry-run**，仅 `--apply` 写库；支持 `--dry-run`、`--older-than-days=N`（整数 ≥1，默认 7）与 `--ids=a,b,c` 白名单）。候选须 `deletedAt IS NULL`、`objectKey` 以 `tmp/` 开头、`uploadedAt < now - N 天`、三个父外键（`contractId/invoiceId/employeeProfileId`）与交付物标记均为空，且 ID **不在任何引用集中**：扫描全部（含软删回收站父行）合同/发票 `attachments` JSON（兼容字符串与 `{id}` 元素）、员工头像 `avatarAttachmentId`、证书附件、OCR 结果 `ContractOcrResult.attachmentId`、AI 任务 `AiTask.attachmentId`。`--apply` 每 100 条一批在事务内复查标量引用并以守卫 `updateMany` 条件更新，仅对实际翻转行写 `ATTACHMENT_ORPHAN_CLEANUP` 审计；**只软删 DB 行**（不删 OCR 缓存、不删 MinIO 对象——物理对象留待存储生命周期清理，与现有软删惯例一致），**不新增定时任务**（保持 15 个任务不变）。
- **测试防线与测试卫生**：Vitest 全局 `globalSetup` 对所有测试强制接入 `test-db-guard`（本机非 `/qt_biz_ci_test` 直接拒绝启动、0 用例执行）；新增/加固测试使用 TAG 前缀与 `runCleanupSteps` 聚合错误（不吞清理异常），精确按 `(entity, entityId)` 清理自身审计和自身实体键清理消息，多份旧发票/对账测试审计泄漏修复后经连续两轮实测 `OperationLog` 总行数净增量为 0。

### 验证

以下结果均在两条主线合并后的最终代码提交上实测（代码/测试提交 `ae32e0a4`；其后仅追加纯 `CHANGELOG.md` 发布说明提交，已用 `git diff` 核实产品代码、测试与迁移零差异）：

- **代码门禁与生产构建**：`npm run typecheck`（退出码 0）、`npm run lint`（退出码 0）、`npm run build`（退出码 0，Next 16 Turbopack 编译 9.2s，含 `/annual-review/[year]` 与 `/api/annual-review/*` 路由；仓库 `ignoreBuildErrors` 由独立 typecheck 兜底）。
- **全量 Vitest**（显式 `DATABASE_URL` 指向隔离库 `/qt_biz_ci_test`、默认 `hookTimeout` 配置、机器无并发构建/迁移负载）：**323 个测试文件、2356 个用例全部通过（0 failed / 0 skipped，退出码 0，耗时 87.19s）**。曾有一次与后台迁移演练并发跑出的单文件 `beforeAll` 超时，已在无并发负载下用两次全量运行（88.22s 与 87.19s）证实为环境并发抖动而非代码缺陷。
- **迁移双路径与 `qt_app` 权限演练**（`qt_app` 角色均已预建）：
  - 全新库 0→74（`migrate-deploy.sh`）：一次通过，`prisma migrate status` = `Database schema is up to date!`；`_prisma_migrations` finished 目录数 74、未解决 failed = 0、`1300–1306` + `202701010001` 共 8 个新迁移全 finished；`PaymentAllocation`、`BankImportBatch`、`AnnualReviewUserState` 对 `qt_app` 的 SELECT/INSERT/UPDATE/DELETE 权限全部 `true`，`SET LOCAL ROLE qt_app` 对三表运行时增删改查实测成功且 `ROLLBACK` 零残留；`Invoice.applicationNo` NULL 数 = 0。
  - 模拟生产 66→74（严格按 `scripts/prod/deploy.sh` 原样顺序：先 `npx prisma db execute --file scripts/shared/pre-migrate-invoice-app.sql`（`MIGRATION_DATABASE_URL` owner 连接），再 `DATABASE_URL="$MIGRATION_DATABASE_URL" npx prisma migrate deploy`）：在精确 66 迁移基线注入 `'INV-A'` 与 `' INV-A '` 两条 `BTRIM` 冲突发票，`migrate deploy` **一次通过退出码 0、未走 20260630 fallback**；升级后两条 `applicationNo` 分别为 `INV-A`、`APP-sim_i2`，`applicationNo` NULL=0；旧全表 `Invoice_invoiceNo_key` 约束已移除、部分唯一索引 `WHERE ("invoiceNo" IS NOT NULL)` 生效（实测插入两条 `invoiceNo=NULL` 成功、重复非空正式号触发 `unique_violation` 被拒）；预兼容 SQL 重复执行纯 no-op 不改已回填值；8 个新迁移全部 finished、未解决 failed=0；`qt_app` 对三张新表增删改查实测全通过且回滚零残留。
- **合并后 Playwright 与真实浏览器验收**（隔离 worktree 以生产构建 `next start` 跑在 `3126` 端口，服务与 Playwright 进程均只连从 `/qt_biz_ci_test` 克隆出的专用库 `qt_biz_ci_e2e_verify`，已核实服务器连接不触及本地日常库 `/qt_biz`）：
  - `tests/e2e/30-annual-review.spec.ts` 三项目（chromium / ipad-portrait / iphone-13）：**11 passed / 10 skipped / 0 failed**（10 个均为 spec 内显式声明的桌面专属条件跳过，桌面项目对应全部执行）。
  - 自定义真实后端与真实数据库端到端脚本（非 mock 数据）：**5/5 通过**——ADMIN 实名榜返回且带 `Cache-Control: private, no-store`、SALES `topCustomers`/`teams.topOwners` 由服务端返回 `null`；未来年份 API 返回 `400 VALIDATION_FAILED` 且页面路由返回 `404`；真实 PG 上首次 `prompt` 认领 `shouldPrompt=true` → 同会话第二次 `false` 且 `lastPromptedSessionVersion` 精确落库、`POST state` strict Zod 拒绝多余字段且不改变数据、`optOut` false→true 后不再弹；浏览器播放器 `start` 与末幕 `complete` 均真实完成 NULL→非空落库；桌面 Chrome 与移动端 WebKit（390px）舞台切幕/暂停/触控正常，`pageerror=0`；测试状态行快照恢复后基线零丢失、新增零残留。
  - 财务 UI 回归 `03-finance-flow.spec.ts` + `05-invoice-payment-flow.spec.ts`（chromium）：**11 passed / 0 failed**（覆盖财务各页可达、客户/合同创建与强制发布准备、UI 新建开票自动生成 `QT-INV-YYYY-####` 申请单号、提交与录入 20 位正式号确认开票、UI 登记回款、确认并对账）。
  - 移动端 PWA `20-mobile-pwa.spec.ts`（三项目）：**10 passed / 5 skipped / 0 failed**（5 个均为文件内既有的手机/非手机视口条件跳过；含 `20.3` 手机底部导航消息跳转、`20.5` 平板不渲染手机底部导航、manifest 与 `/sw.js` 可达）。
  - 真实账号密码登录主链路 `01-admin-full-flow.spec.ts`（chromium）：**9 passed / 0 failed**（含表单提交、列表检索、工作台/消息/公告/统计页）。桌面与手机年度回顾截图已人工核查，全屏 Portal 舞台无底部导航遮挡、控制栏无重叠。
- **合并后 E2E 隔离加固（发版前实测发现并修复，仅测试侧改动、生产代码零改动）**：
  - `tests/e2e/30-annual-review.spec.ts` 增加 `test.use({ serviceWorkers: "block" })`：生产构建 `PwaRegister` 会注册 `/sw.js`，WebKit 受控页面的透传请求会绕过 `page.route` 使 `/api/annual-review/2026` mock 漏拦截打到真实后端（已在 `next start` 下复现 ipad/iphone 2 例失败并验证修复后全过）。
  - 新增 `tests/e2e/_global-setup.ts` 并挂入 `playwright.config.ts#globalSetup`：对 5 个种子测试账号按活动年份幂等写入 `lastPromptedSessionVersion = sessionVersion`（不改 `completedAt`/`optOut`），消除 1 月邀请弹窗在旧 E2E 用例首屏遮罩拦截点击的顺序依赖（已在 `next start` 下复现 `05.2` 表单、`20.3` 底部导航被弹窗拦截并验证修复后全过）；同时增加 E2E `DATABASE_URL` 隔离库守卫（仅放行 loopback `/qt_biz_ci_*` 或 GitHub Actions loopback 临时库，拒绝本地日常 `/qt_biz`）。
  - 补充非阻塞观察：`server/services/annual-review/prompt.ts` 有意采用“先 `create` 撞 P2002 捕获降级再 `updateMany`”的并发幂等模式（已有 12 并发集成测试锁定语义），但 Prisma 客户端全局 `log: ['error']` 会把已捕获的 P2002 也打印到服务端日志；接口与状态结果正确，本次不改变该并发实现。
- **发版前保护与 `publish` 预检**：生产当前 HEAD 为 `v0.31.1`（`ae052a53`）、`git status` 干净、`qt-app.service` active、`_prisma_migrations` 未解决 failed=0、线上尚无 `v0.32.0` 的 `AppRelease`。已执行生产手动备份 `qt_biz_20270101_214535.dump`（12,782,424 字节，`last-backup.json` `ok=true, minioMirrored=true`），并在备份脚本之外独立复跑 `pg_restore --list`（360 条目通过）与 `mc stat` 远端对象核验（OK）；已建手工回滚分支 `rollback-backup-20270101214556` 指向 `ae052a53`（注意回滚不回滚 DB，本次迁移均为增量前向）。已记录线上基线：`Role.permissions` 聚合 md5 `01a858d1967747b4bdba8c31d261e326`、角色数 5、未软删用户数 52。`publish` 纯函数预检 `planFromTag` = `v0.31.1`、`gitCommitCount` 54、无发版噪音 commit 混入，`title/summary/content` 长度（23/33/1810）均远低于 `200/500/10000` 上限。
- **发布边界**：用户已明确指令“年度回顾已完成，推送并部署”，本次按该授权执行非强制 `git push`（`main` 与 annotated tag `v0.32.0`）并运行 `./scripts/prod/remote-deploy.sh` 标准生产部署；绝不使用 `--force`，不修改任何已提交迁移 SQL。

## v0.31.1(2026-12-31)消息归档 qt_app GRANT 权限回填热修

v0.31.0 上线后巡检发现并确认一个上线前即存在的生产数据库表级权限缺陷：`MessageArchive` 表自 `20260801132739_message_archive` 建表以来漏了对应用运行时账号 `qt_app` 授权，导致定时消息归档与管理端消息归档查询报 `42501`。本版仅新增一个幂等 `GRANT` 回填迁移修复权限，**不改写任何已提交迁移，不改表结构、业务数据、认证或存储，也不触碰 `Role.permissions`**。

### 根因与线上影响（来自 v0.31.0 上线后只读巡检）

- 历史迁移 `prisma/migrations/20260801132739_message_archive/migration.sql` 执行了 `CREATE TABLE "MessageArchive"` 与索引，但没有 `GRANT ... TO qt_app;`。`qt_app` 是 `BYPASSRLS` 运行时角色，**只旁路 RLS 不旁路表级 GRANT**。
- 生产实测 `has_table_privilege('qt_app', 'public."MessageArchive"', ...)` 的 `SELECT`/`INSERT`/`DELETE` 均为 `false`；`JobRun` 与 journal 中 `message-archive` 每小时整点及部署自检 `run-all` 均报 `Invalid prisma.messageArchive.createMany() ... Code: 42501, permission denied for table MessageArchive`。
- 安全影响：归档任务的 `$transaction`（`messageArchive.createMany` 失败后中止）**完整回滚**，不会半截删除 `Message` 主表行，业务数据零丢失；超 90 天已读消息暂未归档，管理员后台 `listArchivedMessages` 查询 `MessageArchive` 同样因缺 `SELECT` 权限不可用。其余 JobRun 在 `run-all` 自检中均成功，无其他表缺权限。

### 变更（migration / 权限显式说明）

- 新增 `prisma/migrations/202612311210_message_archive_grant_qt_app/migration.sql`：
  - `BEGIN; SET LOCAL lock_timeout = '5s';` 短事务执行，避免长时间等锁。
  - 带 `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app')` 保护（与 `20261228` 系列迁移同风格），内部执行 `GRANT ALL ON TABLE "MessageArchive" TO qt_app;`（PG `GRANT` 天然幂等，重复执行无副作用）；`COMMIT;` 结束。
  - 无 `DROP`/`TRUNCATE`/`DELETE` 或 `Role.permissions` 更新；纯权限回填，**无表结构 schema 变化**。
- 历史迁移 `20260801132739_message_archive` 保持字节级原样（测试以 SHA-256 锁定），排序位于全部已提交迁移之后（12 位时间戳 `202612311210` > `202612290001`）。
- 新增 `tests/unit/server/message-archive-grant-migration.test.ts` 锁定目录唯一且排最后、GRANT 语句与保护存在、无破坏性 SQL、历史文件 SHA-256 不变。

### 验证

- 真实 PG 迁移前后对照（本地两个独立测试库 `qt_biz_msg_test`、`qt_biz_ci_test`，均预置 `qt_app` 角色且原本权限 `sel/ins/del = false`）：
  - 经 `bash scripts/shared/migrate-deploy.sh` 从 65 个迁移正常升级到 **66 个迁移**；新迁移 SQL 另用 `prisma db execute` 直接重放一次验证幂等，退出码 0。
  - 迁移后两个库 `has_table_privilege('qt_app', 'public."MessageArchive"', ...)` 的 `SELECT`/`INSERT`/`DELETE` **全部变为 `true`**；在 `BEGIN READ ONLY` 事务内 `SET LOCAL ROLE qt_app` 实际以运行时角色 `SELECT` `MessageArchive` 正常执行（无 `42501`），随后 `ROLLBACK` 零残留写入。
- `npm run typecheck`：PASS（0 error）；`npm run lint`：PASS（0 error / 0 warning）。
- 全量 `npm test`（在已应用 66 个迁移的隔离库 `qt_biz_ci_test` 上）：**264 个测试文件、2018 个用例全部通过（0 failed）**，`Duration 68.54s`（较 v0.31.0 净增 1 个测试文件、3 个用例）。
- 生产构建冒烟（`SKIP_ENV_VALIDATION=1 npm run build`，独立 worktree）：PASS（9.0s 编译成功，142 个静态页全部生成）。线上部署后将实测 `qt_app` 权限、手动触发 `message-archive` JobRun `SUCCESS` 及历史 `AppRelease` 条目补齐结果并在汇报中确认。
- 发布流程：按用户明确要求执行非强制 `git push`（`main` 与 tag `v0.31.1`）并立即通过 `./scripts/prod/remote-deploy.sh` 部署到生产。

## v0.31.0(2026-12-31)通知中心重构：统一实时与已读状态流、自适应消息流与公告阅读闭环

重构 `/messages` 通知中心页、顶部铃铛通知抽屉与公告 Tab/详情页。保留 v0.25.15 明确收敛的四页签产品契约（**全部 / 未读 / 已读 / 公告**，不加回订阅设置、高级筛选、批量勾选、清空已读或归档/回收站用户入口），重做展示组件、客户端数据流、SSE 协调与公告阅读体验。**DB schema / migrations、auth、storage 均无变化**（不改 `prisma/schema.prisma`、不新增或改写任何迁移、不改权限矩阵）。

### 行为与接口说明（上线与外部脚本需知）

- **页签与 URL**：默认「全部」为干净的 `/messages`（不自动补 `?tab=all`，保持底部导航精确 URL 契约）；支持 `?tab=unread`、`?tab=read`、`?tab=announcements` 深链，切换用 `router.push` 可前进/后退；`archive`/`recycle`/未知参数回退「全部」。`/announcements` 继续 307 重定向到 `/messages?tab=announcements`；公告详情返回链接直连 `/messages?tab=announcements`。
- **文案与无障碍命名**：`messages.title` 由「消息中心」统一为「通知中心」（侧边栏与面包屑原本即为「通知中心」）；顶栏铃铛按钮 `aria-label` 保持「消息」不变。`MobileBottomNav` 新增 `aria-label="底部导航"`。带文字+图标按钮与两个汉字按钮补显式 `aria-label`，避免 antd 图标 `aria-label="plus"` 或自动插空格（`发 布`/`取 消`）混入可访问名。通知抽屉由 antd 6 弃用的 `width/height` 改用 `size`。
- **`GET /api/messages` cursor 协议修复（增量放宽，默认页码行为不变）**：
  - 不带 `cursor` 参数时仍走 `page`/`pageSize` offset 分页并返回 `total`，`cursorMode: false` 传给 service。
  - URL 显式包含 `cursor` 参数（`cursorMode: true`）即走游标查询；允许 `?cursor=`（空串，`z.string().max(200)` 替代原 `.min(1)`）表示游标首页——修复旧实现 `useCursor = !!params.cursor` 导致首页即使传空 cursor 也走页码分支、永远返回 `nextCursor: null` 的问题。后续页传非空 `nextCursor`，末页 `nextCursor: null`。
- **既有接口形状保持**：`PATCH /api/messages/[id]`、`POST /api/messages/mark-all-read`、`GET /api/announcements*` 请求/响应结构不变（客户端全部已读改发带 `Content-Type: application/json` 的 `{}` body，服务端兼容）。
- **公告可见性口径澄清**：公告未读按 `AnnouncementRead` 回执计算，显示在公告标题旁；顶栏铃铛与消息未读页签只统计本人未软删 `Message.readAt = null`，两者分开。发布到公告 Tab 不会向每个角色用户自动写入 `Message` 行；邮件/企业微信外部推送通道维持已下线状态（`USER_MANUAL` 原先的多通道/富文本/左侧公告入口等过时描述已同步纠正）。

### 变更与缺陷修复

- **refactor(messages) 展示与模块拆分**：`page.tsx` 改为 Server Component + `<Suspense>` 薄壳，逻辑下沉 `_components/messages-center.tsx`；`NotificationDrawer` 从 850 行 `DashboardShell` 抽出为 `components/layout/notification-drawer.tsx`。页面与抽屉共用 `components/message/message-item.tsx`（真实 Next `<Link>` 支持键盘/新标签/预取 + 独立 `标记已读` 图标按钮，桌面与移动端自适应不横滑表格），消除旧 `ProTable` 同时传 `dataSource` 与 `request` 导致的数据/分页/SSE 三套状态打架。补齐骨架屏、首次加载错误重试、刷新失败保留旧列表 Alert、空未读态「查看全部消息」引导与标准分页器。
- **refactor(messages) 实时与已读状态收口**：
  - 新增 `lib/client/message-api.ts`（统一 HTTP/JSON/业务码校验，抛带 `status/errorCode/details` 的 `ApiRequestError`）与 `lib/message/center.ts`（页签解析/URL/相对时间/行归一化/多页去重合并）。
  - `useMessagePage` 使用精确 SWR key 缓存（切换筛选不串显上一页签旧行）；`useDrawerMessages` 使用 `useSWRInfinite` 游标加载（`persistSize` 保留展开页数，`revalidateAll: false` 避免每次 kick 全量重拉已加载页），关闭时 key 为 `null` 不发请求。
  - `useMessageActions` 乐观更新红点与所有挂载列表缓存（事件总线 `lib/message/cache.ts` 本地归并），跨组件共享进行中 Promise（同一消息并发标读只发一次 PATCH、只扣一次未读）。点击业务链接乐观标已读且不 `await` 阻塞跳转；`silent` 仅抑制成功 toast，失败仍提示并触发 `refreshUnread` + 列表重拉对账。「全部已读」跨组件合并请求并同步所有缓存。
  - `DashboardShell` 单次挂载 `useMessageRealtime`：替代原页面和抽屉各自订阅 SSE 导致双份重拉；`use-message-stream` 入口对 `message:new` 做 TTL/容量有界去重并归一化负载（防 5s 回查窗口重复推同一条导致未读多加）。`message:new` 乐观 `+1` 后合并一批尾部对账（防并发响应乱序覆盖）；`kick` 覆盖事务内 emit 只发 kick 的链路，页面隐藏时跳过重拉列表。
- **fix(notifications) SSE hub 跨 HMR 状态撕裂（实测复现）**：原 `scheduler.ts` 的 interval 挂在 `globalThis` 跨热更新保留，`hub.ts` 的 `subscribers` Map 与 `pendingKickUsers` 却是模块级变量——修改 hub 触发热更新后新订阅进入新 Map，旧定时器仍向旧 Map 里的僵尸连接推 kick（`curl -N` 实测只收到 `ready` 收不到 `kick`，所有客户端断开后 scheduler 仍恒定 `kicked 1 connections`）。改为 `globalThis.__qt_notification_hub_runtime` 统一持有两张表与最新 `broadcastKickAllNow` 指针，导出的 `broadcastKickAll()` 经指针转发到最新实现；`notifications-hmr.test.ts` 用 `vi.resetModules()` 模拟 HMR 锁定。
- **fix(announcement) 详情 RSC 客户端崩溃（真实浏览器 E2E 抓出）**：`app/(app)/announcements/[id]/page.tsx` 作为 Server Component 解构 `const { Paragraph, Text } = Typography`（antd 客户端引用代理解构得到 `undefined`），打开公告详情即抛 `Element type is invalid ... Check the render method of AnnouncementDetailPage` 整页崩溃，已读上报组件无法挂载。改为原生语义 HTML + 根级直引 `Tag/Button`，页面标题直接用公告标题并补面包屑 `通知中心 / 公告详情`，已读上报正常执行。
- **fix(announcement) 回执并发 422 与重复上报**：原 `upsert({ update: {} })` 在 StrictMode 双 effect 并发 `POST .../read` 时实测撞 `(userId, announcementId)` 唯一索引被映射为 422。服务层改为 `createMany({ skipDuplicates: true })`（PG `ON CONFLICT DO NOTHING`）+ `findUniqueOrThrow`，原子保留首次 `readAt`；`AnnouncementReadReporter` 加会话内已上报/进行中集合（失败移出允许重试）。清理表单多余的未挂载 `form.resetFields()` 消除 `useForm is not connected` 警告。
- **refactor(announcement) 公告 Tab 与表单**：SWR 列表 + 防抖搜索（300ms）+ 标准 `Pagination`（替代手写上一页/下一页）；移除 Modal 内嵌 `FormCard`、两列半宽孤行与不准的顶部提示横幅；按 `editingItem` `key` + `initialValues` 初始化表单，修复只有单边生效日期时回填异常；本地起止倒置拦截不发请求，后端 `effectiveFrom/effectiveTo` 错误统一映射回 `effectiveRange` 并保留弹窗输入。已读名单弹窗加进度条、分页读者列表（每页 10 条）与错误重试；删除支持失败保留确认框并在删掉末页最后一条时回退有效页；保留并测试 OPS 不能改删他人公告的归属契约。

### 验证

- `npm run typecheck`：PASS（0 error，`tsc --noEmit`，`prisma generate` 已跑）；`npm run lint`：PASS（0 error / 0 warning，`eslint .`）。
- 全量 Vitest 在独立 worktree 连接 `test-db-guard` 指定隔离库 `/qt_biz_ci_test` 运行：**263 个测试文件、2015 个用例全部通过（0 failed）**，`Duration 75.14s`。此后仅改动 `MobileBottomNav` 的 `aria-label` 与 `20-mobile-pwa` 定位器（无单测引用该组件），并已重跑全量 `typecheck`、`lint` 与相关 Playwright 用例确认通过。新增覆盖：页签 URL 映射/旧参数回退、SSE 解析与去重、乐观已读缓存归并与事件总线、跨组件并发标读去重与失败提示、实时协调器合并对账与隐藏页跳过重拉、列表/抽屉 SWR key 与事件解绑、消息/公告 API 封装、页签/抽屉/消息项/公告权限与表单模型组件行为、公告详情 RSC 无 `undefined` 元素树、公告并发已读落库与 HMR hub 重实例化回归。
- CI 同款生产构建冒烟 `SKIP_ENV_VALIDATION=1 npm run build`（独立 worktree 连测试库）：PASS（8.8s 编译成功，142 个静态页生成完成；路由表含 `ƒ /messages`、`ƒ /announcements/[id]` 及全部 `/api/messages/*`）。
- Playwright（独立 dev server `:3107` 连独立库 `qt_biz_msg_test`，自定义配置关闭自带 webServer，绝不占用或重启并行任务的 `:3000`）：
  - 新增 `tests/e2e/29-notification-center.spec.ts`（使用临时 SALES/OPS 用户与自清理 fixture）在最终代码上 `chromium` / `ipad-portrait`（WebKit）/ `iphone-13`（WebKit）各 **4/4** 通过，合计 **12/12 全过**。覆盖四页签/URL 深链/前进后退/旧参数回退/无横向溢出/禁用订阅等契约、单条标读同步页签与顶栏红点并落库、链接点击标读跳转、绕过 `bus.emit` 直接落库经 SSE `kick` 12s 内无刷新自动出现（实测约 4s 内出现）、抽屉 20→27 游标加载更多与全部已读、公告发布/详情已读回执消除红点/单边起期编辑回填/已读名单/搜索删除/OPS 改删归属隔离。
  - 既有契约回归：`01-admin-full-flow` 的 `01.8` 与 `04-ops-flow` 的 `04.2` 在三个视口各 **6/6 全过**；`20-mobile-pwa` 的 `20.3` iPhone 端 PASS（桌面端按用例手机专属规则跳过）——其中修正了原 `locator('nav').last()` 会被 Next dev 浮层隐藏的 `<nav class="error-overlay-pagination">` 抢占的问题，改用底部导航地标角色定位。
- 视觉与几何验收（`/tmp/qt-msg-shots/` 共 11 张截图已人工目检）：桌面 `1440×900`、iPad `820×1180`、iPhone `390×844` 下消息全部/抽屉/公告/发布弹窗/已读弹窗/详情共 11 个状态均无横向溢出、无按钮重叠、抽屉头标题与按钮无挤压、`pageErrors` 为 **0**；确认带链接消息同时展示「标记已读」与跳转箭头。dev 左下角的 `1 Issue` 经 `original-stack-frames` 调用栈核实来自既有 `GlobalSearch`（`components/layout/global-search.tsx:428`）的 React 19 `element.ref` 警告，非本次重构引入（原抽屉 `width/height` 警告与表单未挂载警告已消除）。
- 数据安全：本次 DB 写测试全部在 `qt_biz_msg_test` 与 `qt_biz_ci_test` 上运行（包装器强制覆盖子进程 `DATABASE_URL`，遵守 `test-db-guard` 未改测试防线）；本地开发库 `/qt_biz` 核查本次测试前缀 `E2E-MSG` / `VIS` 在客户、公告、消息表中残留均为 **0**，未软删客户数保持基线 **152**。`prisma/schema.prisma` 与 `prisma/migrations` git diff 为空。
- 发布边界：沿用上一轮用户明确边界及全局安全约束，本次执行到本地验证、文档、`npm version` 提交与 tag 为止；**未执行 `git push`、未执行生产部署、未运行 `release:publish`**。后续确认上线时执行 `git push` 与 `./scripts/prod/remote-deploy.sh` 即可。

## v0.30.5(2026-12-31)统计分析总览重构：区间/时点/同群分层、多维对账与五表同源导出

重构「统计分析 → 总览」（`/statistics/overview`，即左侧菜单「统计分析」入口 `/statistics` 与 v0.30.4 工作台右上角「统计报表」按钮的共同落点，页面标题即为「统计分析」）。旧页存在明显口径分裂：无参数时 KPI 调用 `getOverview({})` 统计**全期累计**，下方 `getTimeSeries` 却退化为**近 365 天**趋势，而副行 `newInRange` 退化为全部客户数，显示成「152 家新增」；页面不显示具体日期；副标题指向已并入业绩排行的旧菜单「区域统计」；接口算了 `townDistribution`/`distribution` 却未渲染；非法 `from` 日期走普通 `Error` 返回 500；导出把跨期差额写成「未回款额」并把百分比放进「金额」列。本轮在不改动年度总结、账龄分析、业绩排行、异常数据四个成熟专项子页的前提下，重做总览与其 API、钻取、Excel 导出。**DB schema / migrations、auth、storage 均无变化**（不新增迁移、不改 `prisma/schema.prisma`、不改写任何已提交迁移）。

### 行为与契约说明（上线与外部脚本需知）

- **`GET /api/statistics/overview` 默认区间行为修正（上线需知）**：查询参数改为支持 `preset=month|quarter|year`（推荐，另兼容别名 `range`；两者同时传不同值返回 400）与 `from`/`to`（同时支持 `YYYY-MM-DD` 东八区自然日起止与带时区 ISO datetime）。**无参数默认明确为本月（`period.preset = "month"`、`period.key = "preset:month"`）**，KPI、趋势、新增客户、导出与 AI 解读统一同一 `[from, to]` 区间；外部脚本若需全期请显式传覆盖全期的 `from/to`。
  - 参数校验修正：`from`/`to` 非法字符串（如 `not-a-date`、`2026-13-45`）或 `from > to` 返回 **400 `VALIDATION_FAILED`**（旧版 `parseDateRangeQuery` 抛普通 `Error` 导致 **500**）；未登录 401；无 `STATISTICS:READ` 403。
  - 响应**增量扩展并保留 legacy 字段**：新增结构化字段 `meta { generatedAt, asOf, scope, scopeLabel, rowRestricted }`、`period`（与 Dashboard 同结构）、`granularityLabel`、`flow { contract, invoice: FlowKpi & { negativeCount }, payment }`、`receivables`（截至 `period.to` 的三类互斥拆分）、`conversion`（同群转化）、`breakdown { regions, customerRankings }`、`customerProfile { total, byScale, byType }`、`trendGranularity`、`trend` 等；保留 `overview`（字段公式与 `getOverview` 完全一致，`toEqual` 级对账）、`series`（按月汇总且合计=flow）、`customers { total, newInRange }`、`distribution: { byScale, byType }`（`{ key, label, count }`）、`townDistribution`。**文档修正**：旧 DESIGN 写的 `distribution.byStatus` 实际从未由代码返回（客户状态字段早已下线），本次文档与类型同步移除该虚构字段；页面不展示跨期比值 `overview.invoiceRate/paymentRate` 或区间差额 `overview.unpaidAmount`。
- **新增 `GET /api/statistics/drilldown` 与钻取过滤参数扩展**：
  - 抽取共享校验 `lib/validators/drilldown.ts`（`drilldownQuerySchema`），`GET /api/dashboard/drilldown` 与新增 `GET /api/statistics/drilldown` 使用同一校验与 `getDashboardDrilldown` service。
  - 区间流量三类 `type ∈ { contract-sign, invoice-issued, payment-received }` 新增可选过滤：`customerId`（指定客户）或 `district`+`town`（指定客户区域，空串代表未填，区域空值归一化后与分组严格一一对应）。`customerId` 与区域参数互斥、非上述三类传过滤参数、`from`/`to` 非法均返回 400。
  - 应收 `type=receivable` 统计时点统一为 `resolved.to`（预设即当前时刻，自定义历史区间为区间末），保证区间末应收卡与抽屉合计一致。
- **Excel `type=overview` 同源 5-sheet 重构（需 `STATISTICS:EXPORT`）**：
  - `type=overview` 分支移到通用 `parseDateRangeQuery` 之前执行，与 `/api/statistics/overview` 共用 `collectStatisticsOverviewBase` + `aggregateOverview`，非法日期同样返回 400。
  - 输出 5 个工作表：`核心指标`（列：类别/指标/数值/单位/口径与说明；含区间说明元信息行）、`趋势明细`（末行合计）、`区域分析`（全量区域行，末行合计）、`客户贡献`（末行合计）、`客户画像`（规模/类型切片及占比）。
  - 金额与数量为 **Excel 原生数字单元格**（`#,##0.00` / `#,##0` 格式），百分比数值单位列标 `%`（不再放在「金额」列下）；**删除误导性的「未回款额」「区间开票率/回款率」导出行**；所有明细 sheet 的合计行与页面对应 KPI 严格相等，超出 `exportMaxRows()` 时按「其余合计」行汇总剩余项，保证导出列合计不因截断而偏离总盘。文件名保持 `总览_<YYYY-MM-DD_HHmm>.xlsx` 兼容下载习惯。
- **`/api/statistics/export` 兜底契约**：路由末尾补 `throw ApiError(VALIDATION_FAILED, "不支持的导出类型", 400)`，消除函数隐式返回 `undefined` 的路径（对所有正常 `type` 分支行为不变）。

### 变更

- **feat(statistics)** 新同群转化与多维聚合服务：`server/services/statistics/overview-analysis.ts`（纯函数聚合，可独立单测）与 `overview-service.ts`（DB 采集，两波并发常数次轻量查询，无 N+1）。**同群转化 `conversion`** 只追踪本区间新签的这批合同集合（`contractId` 来自有效新签合同集）截至 `period.to` 的累计已开票净额与累计回款，给出开票覆盖率、回款达成率与已开票回款占比（分母为 0 返回 `null`），与区间流量形成清晰区分。全量区域分组按客户 `district/town` 归一化归桶（缺失客户信息或空镇街归入「未填写区域」，不静默丢金额）；各指标客户排行服务端直接计算 Top 10 + 「其余 N 家客户合计」行（含负数净额处理），保证每个指标下展示行之和严格等于 `flow` 总盘。
- **feat(statistics)** 现代浅色统计分析总览 UI（`_components/` 模块化拆分 + CSS Module）：顶部四宫格快捷入口直达年度总结/账龄分析/业绩排行/异常数据；四张 KPI（流量三张带 sparkline 与同期 chip，时点未收一张带三类构成条）；主趋势 `Line`（G2 原生 `axis.y.labelFormatter` 万/亿刻度、`axis.x.labelOverlap` 防重叠、固定配色 domain/range、千分位精确 tooltip）；新签合同同群转化三阶视觉漏斗；多维经营贡献（区域/客户 × 合同额/开票额/回款额切换，「其余」行合并显示且绿色 **「合计对账一致」** 徽标实测行和=总盘）；客户结构画像（类型/规模堆叠条 + 分类列表）；逾期账龄四桶速览（点击进入同源钻取或「进入账龄分析」）；AI 经营解读跟随屏幕 `data.period` 的精确 `from/to` 生成。
- **feat(statistics)** 同源钻取抽屉升级为共享组件 `components/statistics/drilldown-drawer.tsx`（`endpoint` 参数支持 `/api/dashboard/drilldown` 与 `/api/statistics/drilldown`），并修复抽屉 portal 到 body 后原 CSS 变量不在继承链上导致汇总条底色/文字变量失效的问题（改为在 Drawer 自身根节点注入 `token` CSS 变量）。Dashboard 抽屉改为薄封装，行为与样式同步受益。
- **refactor(statistics)** 抽取跨页面共享纯模块，消除重复实现：`lib/statistics/display.ts`（金额/单位/增长率/区间标签/sparkline）、`lib/statistics/period-trend.ts`（纯整数分累加分桶汇总，无时区漂移且无 Prisma runtime 依赖）、`lib/statistics/drilldown.ts`（钻取 URL/权限标签判断）、`server/services/statistics/period.ts`（通用区间与同期解析）、`server/services/statistics/flow-queries.ts`（统一 flow where 构造与区域空值过滤）。Dashboard 原模块改为转发/别名导出，外部导入路径与行为保持不变。
- **fix(statistics)** 权限与空值细节：导出按钮按 `hasPermissionInList(user.permissions, STATISTICS, EXPORT)` 精确渲染（SALES 默认无 EXPORT 直接不显示按钮，不再点了才弹 403 toast；实测 SALES 默认仍保留统计与钻取）；多维「其余」汇总行可能大于单项第一名，条形宽度基准改为含「其余」行的最大展示值并 clamp 100%（单测抓出并修复潜在超宽）；手机端子模块导航为 2×2 紧凑网格，首屏可见全部四张 KPI 主体；页面改 Server Component 注入 `session.user`、客户端 SWR 获取数据，跨期陈旧数据防误读逻辑与 Dashboard 一致。

### 验证

- `npm run typecheck`：PASS（0 error，`tsc --noEmit`）；`npm run lint`：PASS（0 error / 0 warning，`eslint .`）。
- 隔离库 `/qt_biz_ci_test` 全量 Vitest（`node /tmp/qt-sdd-scripts/with-ci-db.mjs npm test`）：PASS，**250 个测试文件、1963 个用例全部通过（0 failed）**，Vitest `Duration 63.66s`（较 v0.30.4 的 247 文件 / 1952 用例净增 3 个测试文件、11 条用例：纯聚合守恒与截断单测、视图模型单测、真实 PG 总览 API/导出/钻取过滤集成测试）。Dashboard 全量 API 测试随全量套件一并回归通过。跑完核查本次夹具前缀 `TSO-` 的残留用户/客户均为 **0**。
- CI 同款生产构建冒烟 `SKIP_ENV_VALIDATION=1 npm run build`：PASS；`.next/app-path-routes-manifest.json` 确认含 `ƒ /statistics/overview`、`/api/statistics/overview`、`/api/statistics/drilldown`、`/api/dashboard/drilldown`。
- Playwright 连隔离库 `qt_biz_ci_test`（先暂停上一轮为用户启动的 3000 端口 dev server，由测试 `webServer` 独占 3000 端口并连隔离库，跑完后恢复，避免 `.next` 并发与误连开发库）：
  - **最终代码下**新增 `tests/e2e/28-statistics-overview.spec.ts`（6 用例）+ `tests/e2e/22-ai-business-report.spec.ts`（2 用例）在 `chromium` / `ipad-portrait` / `iphone-13` 各 **8/8 通过（合计 24/24、0 failed）**。覆盖 `/statistics` 重定向与首屏、子模块导航、预设/自定义区间切换与无横向溢出、真实接口钻取抽屉与卡片/多维行/四桶一致、页面内 `ExcelJS` 解析 5-sheet 导出合计与 API 一致与 UI 下载成功提示（Chromium 与 WebKit 双引擎均通过）、canvas 非空像素与三指标切换「合计对账一致」、首次 500 重试、跨期延迟钻取仍按旧区间查询、SALES 隐藏导出但保留统计与钻取。
  - 同轮回归通过：`01-admin-full-flow` 的 `01.9 统计页加载`、`03-finance-flow` 的 `03.4 FINANCE 访问统计总览`（验证 `.ant-pro-card` 锚点兼容）、`21-dashboard.spec.ts` chromium **7/7**（验证共享抽屉/分桶/查询重构对 Dashboard 零回归）、`99-performance-region.spec.ts` **2/2**（区域下钻与客户列表跳转、业绩导出与权限 403 正常）。按任务边界未重跑全仓未改动模块的全量 E2E。
- 真实浏览器视觉与交互验收（独立 3100 端口 dev server 连隔离库 + 高保真多量级 fixture）：桌面 `1440×900`、iPad `820×1180`、iPhone `390×844` 下 KPI 卡互不重叠、数值宽度在卡片内、主页面/抽屉/自定义日历弹层均无横向溢出，**图表 hover tooltip 实测渲染带千分位与两位小数的精确金额**（如 `¥21,200,000.00`）且全程 `pageErrors` 为空；已目检桌面首屏、hover 图、多维贡献面板、抽屉与手机首屏/抽屉/日历截图（`/tmp/qt-shots/stats-*`）。
- 数据安全只读核实：本地开发库 `/qt_biz` 前后计数逐项一致（客户 152；合同 ACTIVE/CLOSED/DRAFT = 77/8/7；发票 DRAFT/ISSUED/PENDING_FINANCE/REJECTED = 1/6/26/1；回款 CONFIRMED/PLANNED = 2/2），**开发库零测试写入**。`prisma/schema.prisma` 与 `prisma/migrations` git diff 为空。
- 发布边界：沿用上一轮用户明确选择的边界，本次执行到本地验证、文档、`npm version` 提交与 tag 为止；**未执行 `git push`、未执行生产部署、未运行 `release:publish`**。后续确认上线时执行 `git push` 与 `./scripts/prod/remote-deploy.sh` 即可。

## v0.30.4(2026-12-31)业务总览重构：区间流量与时点存量分离、同源钻取与账龄口径修正

重建工作台「业务总览」（`/dashboard`），解决旧版「表达不生动」背后的深层口径误导：区间流量与时点存量混算（本地真实数据曾出现真实未收发票 `¥65,050` 而 KPI 副文案「未回款」仅 `2,050`、「开票率」按区间开票÷区间新签显示 `0.02%`）、同屏分组合计与 KPI 对不上（草稿/计划单混入状态合计；26 张 `PENDING_FINANCE` 因 `actualIssueDate` 为空进不了按开票日过滤的状态分布）、未到期发票因负天数被实时账龄归入 `90+`、静态镇街分布漏掉未填镇街客户导致与总数不一致、下钻到列表页既不预填状态也不保持统计行级范围。**DB schema / migrations、auth、storage 均无变化**（不新增迁移、不改 `prisma/schema.prisma`、不改写任何已提交迁移）。

### 行为与契约说明（上线与外部脚本需知）

- **Dashboard 内部页面 BFF DTO 重构（非对外公开 API）**：`GET /api/dashboard/summary` 保留路径与 `range=month|quarter|year`、`from`/`to`（ISO datetime）参数；预设优先于 `from/to`，无预设自定义区间 `from > to` 返回 **400 `VALIDATION_FAILED`**。响应改为 `{ meta, period, flow, customers, receivables, fulfillment, actions, trendGranularity, trend, topCustomers: { byContract, byPayment } }`：旧字段 `overview`、`agingBuckets`、`contracts`、`invoices`、`payments`、单数组 `topCustomers`、`townDistribution` 不再返回，仓库内调用与测试 fixture 已同步更新。所有 `*Rate`/`*Ratio`/`*Progress` 均为百分数数值，`growthRate` 在上期基数 ≤0 时为 `null`。
- **新增同源明细钻取接口 `GET /api/dashboard/drilldown`**：支持 `contract-sign` / `invoice-issued` / `payment-received` / `active-contract` / `receivable`（`bucket` 支持 `all|overdue|not-due|dq` 与四个逾期桶）/ `invoice-pending-review` / `contract-overdue` / `contract-expiring` / `contract-uninvoiced`，`page`（默认 1）、`pageSize`（默认 10，1..50）。需 `STATISTICS:READ` + 目标资源 `READ`，返回分页前全量 `totalCount`/`totalAmount`（`amountLabel` 明确合同总额/开票净额/回款金额/未收余额/申请金额）与分页 `items`（`href` 直达单据详情）。卡片、行动项、四桶、履约的展示与钻取复用同一组 where 构造和纯分类函数，服务端保证抽屉合计等于卡片数字。非应收类型传 `bucket`、`page < 1`、`pageSize > 50` 均返回 400。
- **共享实时账龄口径修正（影响 `/statistics/aging`、账龄导出与非年度 AI 解读）**：
  - 实时 `getAgingBaseRows` 与 `getAgingByDimensionGrouped`（`getAgingByCustomer` / `getAgingByOwner`）补上与年度/快照一致的 **`基准日 > asOf`（未到期）跳过** 条件，未到期发票不再因负天数进入 `90+`；同时 `paidMap` 只累计 **`receivedAt <= asOf`** 的 `CONFIRMED/RECONCILED` 回款（未来到账日期不提前冲减当前应收）。既有 `daysBetween`（UTC 日历日差）与 `0..30 / 31..60 / 61..90 / >90` 桶边界不变，`AgingBucketKey` 仍为四桶。
  - 新增纯函数模块 `server/services/statistics/receivable-position.ts` 与 `ReceivablePosition` 类型；`AgingQuery` 增加可选 `asOf`。`/api/statistics/invoice-aging` 响应与 `AgingResult` 增量返回 `position`（固定到期基准 `dueDate ?? actualIssueDate`，不受 `basis`、分页、`buckets` 多选、`minAmount` 影响），满足三类互斥完备恒等式 **`totalOpenAmount = overdueAmount + notDueAmount + dataQualityExcludedAmount`**（`totalOpenCount` 同理），不含未挂票预收款。原 `summary.dataQualityExcludedAmount` 保持只计已到期隔离行的语义，`position` 对全未收池记账（含未来到期且带 DQ 的票只落 `position` 的 DQ 组）。
  - `/statistics/aging` 页 KPI「应收总额」更名 **「逾期应收」**（英文 `Overdue Receivable`），90+ 副文案注明「占逾期应收」，客户/负责人维度「总应收」列更名「逾期应收」；`basis=due` 且存在未到期时新增副行提示「另有未到期已开票未收 ¥X（N 张），不计入上方逾期四桶」。
- **AI 经营解读事实口径**：非年度（工作台/统计总览）`buildBusinessFactMap` 不再向模型提供 `UNPAID_AMOUNT`（区间未回款金额）、`INVOICE_RATE`、`PAYMENT_RATE` 跨周期流量比值；`RECEIVABLE_TOTAL` 改为 `当前未收发票余额`（`position.totalOpenAmount`），新增 `OVERDUE_TOTAL` / `OVERDUE_RATIO` / `NOT_DUE_TOTAL`，四桶/90+/DQ 事实标签与 `position` 对齐；非年度 `generateLocalSummary` 同步改用真实未收与逾期数据。年度分支（`data.annual`）保持原事实键不变。事实目录参与 payload 缓存哈希，旧缓存自然不命中。`AiReportCard` 新增可选 `collapsible`（默认 `false`，统计总览页行为不变）与 `periodLabel`。
- **权限与范围（OPS 文档纠偏）**：SALES/EXPERT 在 Dashboard 保持 `PERSONAL`（`ownerEq`/`ownerViaContract`）行级范围，其余角色为 `COMPANY`，`scopeLabel` 由服务端返回，删除前端写死角色说明。按现行代码权限矩阵与 service 实际行为，持 `STATISTICS:READ` 的角色（含 OPS）可见金额；修正 DESIGN 旧「行政（无金额）」过时描述，不额外发明局部遮蔽。前端所有钻取/模块链接按 `session.user.permissions` 经新增的 `hasPermissionInList` 判断，不复用旧的仅查角色兜底的 `Authority`。无 `STATISTICS:READ` 时 summary 在入口即返回 403（未登录 401）。

### 变更

- **feat(dashboard)** 页面分层与信息架构：`page.tsx` 改为 Server Component（从 `getServerSession` 注入 `session.user` 给 `DashboardClient`），数据仍由客户端 SWR 请求 `/api/dashboard/summary`，保留 `keepPreviousData`、手动重试、首次错误恢复与延迟刷新状态。现代浅色经营指挥舱：主题变量 CSS Module、6px 圆角、无渐变/无卡片套卡片；四张 KPI（新签合同额、已开票净额、已回款额、当前未收发票余额）区分流量/时点标签、轻量内联 SVG sparkline 或三类构成条、同期对比 chip（`null` 显示「无基数」，不伪造 `+100%`）；主趋势为 G2 原生 `axis.y.labelFormatter` 万/亿刻度三序列 `Line`（`domain`+`range` 固定配色，图例开关不改其他线颜色，月按日/季按锚定 7 天段/年按月且各桶求和精确等于流量 KPI；全零流量显示明确空态而非假平线）；右侧「风险与行动」五类待办互斥优先级排列、全零显示「全部正常」；下方应收三类构成+四桶 meter、生效合同履约双进度、「按新签/按回款」双真 Top 5 条形榜（各自独立查询分组生成 Top 5）；底部 AI 解读默认折叠。移除镇街静态分布、混入草稿/计划的状态合计面板与顶部常驻 AI 大卡。
- **feat(dashboard)** 同源明细抽屉 `dashboard-drilldown-drawer.tsx`：响应式宽度（手机全宽，antd v6 `size`）、打开时快照当前 `period`、按目标 key 重置分页、显示未分页合计与「与卡片同源汇总」标识、口径说明与资源范围；自适应行列表（无横向滚动表格），展示状态标签、日期、票面/剩余、逾期或距到期天数、累计开票/回款，行内直达详情页。
- **fix(dashboard)** 数据可读性与防误读：跨期切换中 `data.period.key` 与请求 key 不一致时显示「数据更新中」+「屏幕暂保留旧区间」描述并将数据区降透明度，此时点开钻取仍按屏幕 `data.period` 查询；刷新失败保留旧数据并标明当前屏幕区间。金额统一负号在 `¥` 前（`-¥` 而非 `¥-`），大数字自适应 `万`/`亿` 单位不产生「万 元」拼接，`<1万` 直接 `¥x,xxx.xx`，Tooltip 恒显完整精确金额。
- **fix(dashboard)** 移动端与响应式：手机（`<576px`）自定义区间改为「开始日期 / 结束日期」两个单月 `DatePicker`（自动保证起止不颠倒），修复双月 `RangePicker` 弹层在 390px 视口把页面撑到 588px 的横向溢出；KPI 卡 2×2 网格、紧凑单行标签 + 右侧箭头图标按钮（带可访问名称）；手机端行动中心自动排在趋势图之前。区间边界与趋势归桶固定东八区业务日历（`businessDateParts`/`businessDayStart`），不受服务器本地 `TZ` 影响。
- **fix(statistics)** 共享账龄上述未到期与回款时点修复、`position` 透传，清理 `bucketOf` 负数归 `90+` 分支。
- **refactor(ai-report)** 非年度事实目录与规则降级摘要切换至 `position`，`SYSTEM_PROMPT` 示例同步更新。

### 验证

- `npm run typecheck`：PASS（0 error，`tsc --noEmit`）；`npm run lint`：PASS（0 error / 0 warning，`eslint .`）。区间与账龄纯单测在默认时区及 `TZ=UTC` 下均 PASS（证明东八区日历分桶/预设不依赖机器时区）。
- 隔离库 `/qt_biz_ci_test` 全量 Vitest（通过 `node /tmp/qt-sdd-scripts/with-ci-db.mjs npm test`，将 `DATABASE_URL` 与 `DIRECT_URL` 注入 `/qt_biz_ci_test`）：PASS，**247 个测试文件、1952 个用例全部通过（0 failed）**，Vitest `Duration 61.57s`（较 v0.30.3 基线 243 文件 / 1926 用例净增 4 文件 / 26 用例）。Dashboard 新增与重写的真实库 API 测试全部接入 `assertAllowedTestDatabaseUrl` 与 `SELECT current_database()` 强校验（替换旧「能连库即写数据」守卫）。全量跑完后核查本次 dashboard 夹具前缀的残留用户/客户/合同均为 **0**；共享账龄回归覆盖实时四桶 == 轻量四桶 == 年度期末桶 == 客户/负责人维度合计、`position` 不受过滤/分页影响。
- CI 同款生产构建冒烟 `SKIP_ENV_VALIDATION=1 npm run build`：PASS（`.next/app-path-routes-manifest.json` 含 `ƒ /dashboard`、`/api/dashboard/summary`、`/api/dashboard/drilldown`）。
- Playwright 连隔离库 `qt_biz_ci_test`（独立 dev server、测试与 server 进程环境均注入 `DATABASE_URL=/qt_biz_ci_test`，运行前确认 3000 端口无残留 server）：
  - 最终代码下 `21-dashboard.spec.ts`（7 用例）+ `22-ai-business-report.spec.ts`（2 用例）在 `chromium` / `ipad-portrait` / `iphone-13` 各 **9/9 通过（合计 27/27）**：含真实接口钻取抽屉与卡片/行动/90+ 桶金额对账、无催收请求与无催收文案、月/季/年/自定义切换、首次 500 重试、跨期延迟钻取仍按屏幕旧区间请求、跨期 500 重试中保留错误且不混显「数据更新中」、canvas 非空像素校验、Top 双榜切换、全零行动「全部正常」、自定义日历弹层打开后无页面级横向溢出。
  - 另通过 `15-aging-redesign.spec.ts` 三端 **15/15**、跨页锚点回归 `01-admin-full-flow.spec.ts -g 01.4`、`02-row-isolation.spec.ts -g 02.2`、`responsive.spec.ts -g "登录后页面加载"` 各 **1/1**。上述相关浏览器检查合计 **45 项通过、0 failed**。按任务边界未重跑全仓未改动的 `npm run test:e2e` 全量三端。
- 真实浏览器视觉验收（独立 3100 端口 dev server 连隔离库，注入高保真多量级数据并截图目检）：桌面 `1440×900`、iPad `820×1180`、iPhone `390×844` 下 KPI 卡片互不重叠、数值宽度不越出卡片边界、主页面/明细抽屉/日历弹层均无横向溢出、`pageErrors` 为空；逐张目检桌面与手机首屏、应收结构卡、履约进度卡、Top 5 卡、明细抽屉与手机单面板日历。过程中实测抓出并修复手机双月 `RangePicker` 588px 横向溢出与 plots 2.6 `yAxis` 配置不映射导致刻度未格式化两处问题。
- 数据安全只读核实：全程本地开发库 `/qt_biz` 仅执行只读查询，验证前后计数逐项一致（客户 152；合同 ACTIVE/CLOSED/DRAFT = 77/8/7；发票 DRAFT/ISSUED/PENDING_FINANCE/REJECTED = 1/6/26/1；回款 CONFIRMED/PLANNED = 2/2），**开发库零测试写入**。`git diff` 确认 `prisma/schema.prisma` 与 `prisma/migrations` 零差异。
- 发布边界：按用户明确要求，本次执行到本地验证、文档、`npm version` 提交与 tag 为止；**未执行 `git push`、未执行 `scripts/prod/remote-deploy.sh` / `deploy.sh` 生产部署、未运行 `release:publish`**。后续确认上线时再执行 `git push` 与 `./scripts/prod/remote-deploy.sh`（服务器 `deploy.sh` 会自动跑 `release:publish`）。

## v0.30.3(2026-12-30)全模块表单可用性治理：强制改密闭环与高频录入断点修复

基于全模块表单体验审计（`docs/superpowers/specs/2026-12-30-form-usability-exploration.md`），落地第一批 Wave 0 确定性断点热修与一批零迁移 Wave 1 高频录入提效，覆盖登录/密码/建号、客户、合同、开票、回款、员工档案、对账中心和后台治理表单，并抽取共享校验回填、上传守卫、SPA 返回栈与远程实体下拉基建。**DB schema 无变化**（不新增迁移，`prisma/schema.prisma` 未改动，不改写任何已提交迁移）。

### 行为与契约说明（上线与外部脚本需知）

- **认证与密码（auth-affecting）**：
  - 新建用户、管理员重置密码和 CLI `reset-password` 统一置 `mustChangePassword=true`。带标记用户在登录后跳转 `/change-password`：访问 `(app)` 业务页面被服务端布局重定向，调用走 `requireSession()` 的业务 API 返回 **403**；改密接口用 `getServerSession` 鉴权所以对带标记会话可用。改密成功、token 重置成功和管理员重置密码都会递增 `sessionVersion`（踢掉旧 JWT）、清登录失败计数/锁定并作废该账号所有未使用的重置 token。本人改密成功后浏览器 `signOut` 回 `/login?passwordChanged=1` 重新登录。
  - 密码全链路统一为 **≥ 8 字符且 UTF-8 编码 ≤ 72 字节**（前后端同一 `passwordSchema`/`passwordFieldRule`）。`/api/auth/password-reset/confirm` 由旧“最多 128 字符”收紧到 72 UTF-8 字节，超限返回 400 而不再由 bcrypt 静默截断。
  - `POST /api/users`、`PATCH /api/users/[id]`、`PATCH /api/users/[id]/with-profile`、`POST /api/users/[id]/toggle-status` 响应统一剥离 `passwordHash`（此前只修了列表/详情 GET，写接口仍带出哈希）。
  - 登录页「忘记密码」改为生成并一键复制“联系管理员重置说明”，**不再调用** `/api/auth/password-reset/request`（不再产生用户拿不到原始链接的 token 记录）；该后端接口与 `/login?resetToken=...` 消费接口保留兼容。
  - 开发种子 `seed:dev-users` 重置测试账号密码时同步清锁并写回 `mustChangePassword=false`，保证快速填充登录不会被强制改密卡住。
- **API 与统计口径（增量兼容，导入 `failed` 语义有修正）**：
  - `GET /api/invoices` 新增可选 `customerId` 参数，列表与 `GET /api/invoices/[id]` 新增只读附加字段 `remainingPayableAmount`；导出 `/api/invoices/export` 同步接受 `customerId`。`GET /api/contracts/[id]` 新增 `occupiedAmount`（真实已占开票额度）。以上均为新增字段，旧字段不变。
  - 对账导入 `/api/reconciliation/import` 响应新增 `skipped` 与 `skippedRows`；**`failed` 改为真实失败行数**（旧实现写 `failed: total - success`，把批内/库内重复跳过也算成失败），严格满足 `total = success + skipped + failed`；**负数支出不再取绝对值导入**而是报错拒绝；粘贴导入也限制单次 5000 行；`POST .../match` 的 `confirm-match`/`manual-match` 缺 `paymentId` 时返回 400 参数校验错而不再是 500。若有外部脚本依赖旧 `failed` 口径需同步调整。
- **存储与附件（storage-affecting）**：`softDeleteAttachment` 在软删 `Attachment` 后额外从 `Invoice.attachments` JSON 快照中过滤该附件 ID（MinIO 对象仍保留给 GC、不改权限规则、不影响交付物逻辑），消除“删后仍在列表、保存报已删 ID、再删 404”死锁。前端共享上传预检与服务端一致的 MIME 白名单和单文件 20MB 上限，上传中/上传失败项禁止提交。
- **刻意保留的产品契约（未按提案放开）**：发票编辑页 `invoiceNo` 采用**只读展示**（`updateInvoice` 忽略改号的安全 guard 不动，正式号由财务在确认开票弹窗填写或更正）；消息中心“订阅”偏好 UI **不加回**（v0.25.15 刻意下线且有 E2E 断言锁定，偏好 API 保留）；紧急联系人维持“建议至少填写 1 位”提示，不强加未拍板的硬必填；自定义角色创建仍按策略关闭。

### 变更

- **fix(forms)**：新增 `lib/client/form-error.ts`（API/Zod `details`/`fieldErrors`/常见 `errorCode` 映射中文 label，`setFields` + `scrollToField` + 去重汇总提示）；`useActionCall` 安全处理非 JSON/HTTP 错误并支持 `formatSuccessMessage`；`passwordFieldRule`（≥8 字符且 UTF-8 ≤72 字节）与统一上传规则/包装（预检、错误原因提示、拦截 `uploading/error` 项提交）；新增应用内路由栈 `RouteHistoryTracker` 修复 `useGoBack` 不再误判 SPA 来源（取消按钮在合同/开票新建与编辑恢复有效跳转），共享 `RemoteEntitySelect` 与客户/合同/发票/回款列表 `useKeywordUrlSync`（URL `?keyword=` 下钻幂等同步输入框并触发查询）。
- **fix(auth)**：新增 `POST /api/auth/password-change`（当前密码 `bcrypt` 校验、5 次/5 分钟错误窗口限速、新旧不同、UTF-8 ≤72 字节、事务清锁踢会话作废 token 并写脱敏审计）与 `/change-password` 页面，接通登录跳转、`(app)` 布局和 `requireSession` 三层强制改密；建号/重置密码归一 `employeeNo`/`email`（trim+lowercase）和 `name`（trim）；登录页忘记密码改诚实指引、兼容旧 `?resetRequired=1`；密码弹窗去 `maxLength={72}` 误截中文并接字段错误回填。
- **fix(admin-users/roles)**：新建/编辑员工角色下拉改纯字符串 label + `showSearch`（中英文/代码均可搜）；新建 ADMIN 不允许禁用状态；员工列表补角色筛选并与导出同口径；重置密码弹窗接字节上限规则、预填失败保留并加“下次登录须改密”说明；初始密码弹窗改 `App` 上下文 `modal.info`，展示工号并支持「复制账号与密码」，保留「知道了」→「现在补全档案」两段引导；角色列表收敛为单个真实 `keyword` 筛选列。
- **fix(customer)**：客户所在地改为单个可见 `region` 字段 + 可搜索级联（至少省/市两级，错误直接显示在级联下方），修复 `LocationCascader` 因忽略空 `selectedOptions` 而吞掉清空事件的 bug；改选/清空地区保留门牌后缀；税号失焦与服务端统一 trim+大写、支持税号关键词搜索；客户详情加「新建合同」直达预填（`?customerId=`），合同新建支持该参数回显与负责人联动。
- **fix(contract)**：合同新建接 loading/取消/字段回填，按返回 `status` 提示真实结果（按钮文案「保存合同」）；编辑页合并附件按总数 ≤5 管控并在已满时隐藏追加控件；AI 预填关闭即清空勾选/建议/轮询，应用客户时 ADMIN 继承负责人；续签弹窗补 loading、结束 > 开始校验，并允许修改服务类型与税率（提示文案保留“续签合同已创建”前缀兼容既有断言）。
- **fix(invoice-payment)**：回款新建修 `pageSize=1000` 400 导致发票下拉为空、排除非 `ISSUED`/负额票、切合同清旧票与自动金额、自动填剩余未回（用 `remainingPayableAmount`，排除系统 `-PLANNED` 占额）、URL 仅带 `invoiceId` 反查合同预填、`force` 流水号条件必填与真实成功提示；回款详情确认/退回/退款合并为受控 `Modal + Form`（预填流水号、必填/原因校验、loading、**仅成功关窗**）。开票详情财务确认弹窗加实际开票日期（默认今天、禁未来）与电子票 20 位前端校验，已开正额票支持「登记回款」直达；开票新建加「填入剩余可开额度」与开票备注，修客户请求竞态与合同真实 `occupiedAmount`；发票编辑发票号改只读说明；`softDeleteAttachment` 清发票快照；系统 `-PLANNED` 在手工回款 `confirm` 与对账确认写回时同事务自动减额、足额归零取消。
- **fix(employee-profile)**：修档案分步保存响应双层解包与乐观锁基线/字段基线/`profileId` 更新（消除第二次保存必 409 与覆盖死循环、新档案缺锁）；按显式切片字段做差量清空，日期/选择项清为 `null` 真正落库（不再假清空），证书删附件显式解绑，技能默认中级，工作/教育/证书日期顺序校验，头像/证书上传走共享包装并处理 `onError`；去重复步骤 Tag。
- **fix(reconciliation)**：导入负数拒收、严格小数与日历日期校验、重复计 `skipped` 并保留真实 Excel 行号；部分失败保留弹窗/原文/文件，支持复制全部失败原因与下载完整 CSV；自动匹配按 `action` 提示真实结果；`AUTO_MATCHED` 列表行与抽屉一键确认；抽屉接入远程搜索回款 `manual-match`；取消匹配/忽略二次确认且忽略可恢复；非财务隐藏导入/批量匹配入口；差异列表默认 `OPEN` + 状态/严重度筛选 + 分页 + 关联单据跳转。
- **fix(admin-forms)**：字典新增/编辑抽屉统一关闭 reset、父级停用禁选、code 自动大写、sort 整数精度、只忽略表单校验 reject 并提示网络错误；参数面板数字清空存 `null` 不再跳 0、本组统一 schema 校验、预算 `BLOCK` 跨字段规则前后端共用即时拦截；公告止期按 `endOf('day')` 提交、起止顺序前后端合并校验、失败保留弹窗、发布按权限点、改/删叠加“发布人或 ADMIN”归属判断。

### 验证

- `npm run typecheck`：PASS（0 error，`tsc --noEmit`）；`npm run lint`：PASS（0 error / 0 warning，`eslint .`）。
- 隔离库 `/qt_biz_ci_test` 全量 `npm test`：PASS，**243 个测试文件、1926 个用例全部通过（0 failed）**，Vitest `Duration 58.09s`（较 v0.30.2 基线 234 文件 / 1889 用例净增 9 文件 / 37 用例；含新增真实 PG 集成测试 `tests/api/auth-password-flow.test.ts`、`tests/api/planned-payment-and-snapshot.test.ts` 及扩展的对账导入/匹配测试，测试前核对 `current_database()` 与 `test-db-guard`）。
- CI 同款生产构建冒烟 `SKIP_ENV_VALIDATION=1 npm run build`：PASS（Turbopack 编译 8.3s，静态页 140/140 生成，路由表包含 `/change-password` 与 `/api/auth/password-change`）。
- Playwright chromium（系统 Chrome，`--project=chromium`，dev server 与测试进程均注入 `DATABASE_URL=/qt_biz_ci_test` 并经进程环境与 `pg_stat_activity` 核实隔离）：15 个相关 E2E 文件**合并单次运行 66 passed、6 skipped、0 failed（2.8 min）**；6 个 skip 均为 `responsive.spec.ts` 内原有的移动端视口条件 `test.skip`。本机未跑 `ipad-portrait` / `iphone-13` 全量 E2E 项目与全部未改动模块 E2E。
- 额外 9 组定制 Playwright 真实浏览器场景（独立 3100 端口 dev server 连 `/qt_biz_ci_test`）**9/9 通过**：忘记密码零假 token 请求、强制改密页面/API 双拦截与改密重登全闭环、角色下拉中英文搜索与 ADMIN 禁禁用及两段弹窗、角色列表 keyword 筛选、SPA 返回栈回工作台、客户列表连续两次下钻发新关键词查询、级联 `showSearch` 保留门牌与清空地区拦提交（实测抓出并修复 `LocationCascader` 清空吞事件缺陷）、回款确认 409 保留弹窗输入与空流水号前端拦截、参数面板数字清空不跳 0 与 `BLOCK` 预算前端拦截且 0 次写库。临时用户/客户清理后残留为 0，开发库 `/qt_biz` 零测试写入（已只读核实）。
- 按用户与全局规则边界，本版本地完成验证、文档、commit 与版本 tag；**未执行 `git push` 与生产部署**，待确认后再走推送与 `scripts/prod/deploy.sh`（或本机 `remote-deploy.sh`）闭环。

## v0.30.2(2026-12-30)修复真实库写测试安全防线对 GitHub CI 临时库的兼容

`v0.30.1` CI 进一步暴露：新补的两条真实库写集成测试（预算预警 advisory lock 并发去重、角色种子脚本 CLI）的安全防线把允许库名写死为 `/qt_biz_ci_test`，而 GitHub Actions 一次性 PG16 service 容器的库名按 workflow 配置为 `/qt_biz`，导致防线在 CI 主动抛错拒绝执行。**DB schema 无变化**。

### 变更

- **fix(ci)**：抽出共享测试库防线 `assertAllowedTestDatabaseUrl`（`tests/helpers/test-db-guard.ts`）——本地仍只允许 `/qt_biz_ci_test`（本地 dev 库 `/qt_biz` 在非 `GITHUB_ACTIONS=true` 下即使设 `CI=true` 也一律拒绝写入）；对 `GITHUB_ACTIONS === 'true'` 且数据库 URL 主机为 `localhost`/`127.0.0.1` 的 GitHub runner 本机临时 service 库放行，并额外核对实际连接库 `current_database()` 与 URL 目标一致。新增 5 条纯函数边界单测覆盖全部放行与拒绝分支，原集成测试断言零放宽。发布前已在独立 PG16 临时容器（库名 `qt_biz`、无 `.env`、`GITHUB_ACTIONS=true`）完整彩排 `migrate-deploy` + `seed` + `seed:dev-users` + 全量 Vitest 全绿。

## v0.30.1(2026-12-30)修复 v0.30.0 CI 附件上传测试暴露的存储桶校验顺序问题

`v0.30.0` 推送后 GitHub Actions 真实 PG16（无 MinIO 环境变量）CI 兜底发现：`tests/api/contract-deliverable-attachments.test.ts` 原在 fixture 不足时静默早退（本次零断言治理后已改为真实执行 15 条用例），暴露出 `presignUpload` 在权限/参数校验之前就解析 MinIO 桶名（`getBucket()`），在无 MinIO 环境下把本应有的 `VALIDATION_FAILED`/`NOT_FOUND`/`FORBIDDEN` 变成 `MINIO_BUCKET 未配置`。**DB schema 无变化**（不新增迁移，`202612290001_system_menu_redesign` 与 v0.30.0 完全相同）。

### 变更

- **fix(attachment)**：`presignUpload` 将目标参数与归属/写权限校验前置到 `ensureBucketAndCors()`/`getBucket()` 之前——未关联合同、合同不存在/已软删、无写权限的请求在未配置 MinIO 时也返回准确的 4xx 业务错误；存储桶检查仅在真正落 `Attachment` 记录前执行。上传代理 URL 生成仍不直接调用 S3，业务行为与权限规则不变。
- **test(attachment)**：`contract-deliverable-attachments.test.ts` 为 `getBucket` 增加仅在 `process.env.MINIO_BUCKET` 缺失时的测试桶名回退（本地 `.env` 有配置时仍用真实桶名，CI 下真实 `ensureBucketAndCors` 首行 return 不发网络请求），不跳过任何用例、不放宽原断言；本地已在模拟 CI 无 MinIO 环境与正常 `.env` 环境分别跑通全量 233 文件 / 1884 用例。

## v0.30.0(2026-12-30)【系统】菜单重构：参数在线治理、任务调度可视与数据生命周期闭环

本次重构把原先分散、依赖改 `.env` 重启或仅限 ADMIN 硬编码的系统后台能力，收敛为「员工管理」之外的【系统】5 个子菜单与统一 RBAC 资源权限。围绕运行可观测、参数在线治理、字典引用保护、软删安全恢复、审计合规留存与 AI 成本/队列治理补齐闭环，并将更新日志移到所有角色都能直接找到的头像下拉入口。**本版核心收益是配置调整免重启、后台任务执行可追踪、删除与恢复有预检和边界、日志与 AI 明细清理前先安全归档/聚合。**

**DB schema 有变化：新增 1 个迁移 `202612290001_system_menu_redesign`；新建 `SystemConfig`、`JobRun`、`AiUsageDailyStat`、`ArchiveBatch` 四表且迁移均显式 `GRANT ALL ... TO qt_app`；`Customer.unifiedSocialCreditCode` 改为仅约束未软删行的部分唯一索引；迁移幂等补齐 ADMIN 新权限并对原持 DICTIONARY 写权限或 OPERATION_LOG.READ 的非 ADMIN 角色做兼容映射（内置非 ADMIN 角色默认无新权限），同时订正历史登录失败审计 `status`；不改写任何已提交迁移或历史 `MessageType` 枚举。**

### 变更

- **feat(system)**：左侧【系统】固定为 `系统概览`（`/admin/system`）、`字典与参数`（`/admin/dictionaries`）、`审计日志`（`/admin/operation-logs`）、`回收与归档`（`/admin/trash`）、`AI 用量与任务`（`/admin/ai-usage`）5 个子菜单，按各资源 `READ` 权限过滤，父组无可见子项即隐藏；员工列表、角色权限、部门管理归入左侧【员工管理】。访问 `/admin` 按 `SYSTEM_OPS → SYSTEM_CONFIG → OPERATION_LOG → SYSTEM_DATA → AI_USAGE` 顺序重定向到首个可读子页（ADMIN 默认 `/admin/system`，均无权限回 `/dashboard`）；旧 `/admin/messages` 自动跳转 `/admin/trash?tab=archive`。【系统概览】顶部展示应用运行、数据库、MinIO、磁盘与备份（含 cron 心跳）健康卡与分级告警横幅：DB/MinIO 不可达、磁盘剩余 <5%、最近备份失败为 critical，磁盘 <10% 为 warn，有历史成功备份但超过 26 小时未成功备份为 critical，从未有 CRON `JobRun` 为 warn、CRON 超过 75 分钟未触发为 critical；仅在具 `AI_USAGE.READ` 时额外拉取预算状态。内置 15 个任务注册表与执行包装器，统一双通道鉴权（`CRON_SECRET` Bearer / `x-cron-secret`，否则登录 session + `SYSTEM_OPS.UPDATE`，去掉仅 ADMIN 硬编码），每次真实执行落 `JobRun`（`CRON/MANUAL`、批次、状态 `RUNNING/SUCCESS/PARTIAL/FAILED/TIMEOUT`、耗时、扫描/新增/更新计数、summary 与错误信息），手动触发另写 `JOB_TRIGGER_MANUAL` 审计。任务受 `minIntervalHours` 节流、各任务超时阈值（默认 15 分钟，`audit-log-archive` 10 分钟）超时 RUNNING 自动回收为 `TIMEOUT`、数据库部分唯一索引 `WHERE "status" = 'RUNNING'` 单飞互斥三重保护；前端「立即执行」（`SYSTEM_OPS.UPDATE`）与执行历史查询加同步单飞锁、在途全按钮禁用和请求序号防乱序覆盖。运行记录 Tab 支持按任务、状态、触发方式筛选与展开查看运行详情，定时任务 Tab 行内可打开单任务「执行历史」Drawer；cron 未触发的心跳与备份状态可在健康卡直接巡检。

- **feat(config)**：新增 23 项在线参数白名单（`lib/shared/system-config-schema.ts`），覆盖值与默认值分层存 `SystemConfig`：10 项 `system` 在【字典与参数 → 业务参数】（`SYSTEM_CONFIG.READ` 查看、`UPDATE` 修改，含 6 项提醒档位/阈值/冷却、2 项消息已读归档与软删清除天数、2 项账号锁定阈值与首次锁定时长），1 项 `operationLog.retentionYears` 在【审计日志 → 留存治理】（`OPERATION_LOG.UPDATE`），12 项 `ai` 在【AI 用量与任务 → AI 策略】（`AI_USAGE.UPDATE`，含全局/预填/研判 3 个开关、预填/研判每小时限额默认 30/20、模型 Token 单价表与 OCR 每页单价、每日成本上限、月度预算/模式/预警比例、用量明细留存天数）。读取按 **DB > env > 默认** 三级回退（DB 或 env 值未过 Zod 校验时告警并落下一级），只有声明了 `envKey` 的参数回退对应 env；支持批量保存与「恢复默认」，事务内先做全部键权限、单值 Zod 及合并后跨字段校验（如切 `BLOCK` 必须已有 >0 月预算）再写库/删覆盖，同时写 `SYSTEM_CONFIG_UPDATE` / `SYSTEM_CONFIG_RESET` 审计，任一失败整批不落库。提交后立即刷新本进程缓存，其余进程在 15s 缓存 TTL 内自动收敛（带序号防慢响应覆盖新值），消费点真实读取参数，无需重启服务。AI 模型 Token 单价（区分缓存命中/未命中/输出）与 OCR 单价接入真实成本估算，小时限额接入任务新建校验；经营解读专用 env 开关、模型名与 `DEEPSEEK_API_KEY` 仍保留在 `.env`。预算护栏分两层：① 日成本上限 `ai.dailyCostLimitUsd`（默认 `$5`，回退 `AI_DAILY_COST_LIMIT_USD`）始终是东八区自然日真实出站硬护栏，不受月度 `WARN` 放宽；② 月度预算 `ai.monthlyBudgetUsd`（默认不限）+ `ai.budgetMode`（默认 `WARN`）+ `ai.budgetWarnPercent`（默认 80%，可调 50～100%）。`WARN` 只在【AI 用量与任务 → 用量看板】预算进度区与告警横幅提示，并在非缓存成功调用计费落库后检查预警档（`warnPercent` 与 100% 两档）写 `OperationLog`：`action = "AI_BUDGET_WARNING"`，按 `diff` path `["after", "threshold"]` 匹配同档去重，事务内 advisory lock 保证并发及跨进程下每阈值当月最多一条，`AUDIT_FULL_PAYLOAD=false` 时也保留数值 `after.threshold`；**不发站内信、不写 `Message` 表、不新增 `MessageType` 枚举**。`BLOCK` 在当月已用成本达到预算后拦截新的真实 AI 上游出站（缓存命中在闸门前直接命中返回、免费放行），拦截恰好写入 1 条 `status = FAILURE`、`errorMessage` 以 `AI_BUDGET_EXCEEDED` 开头的 `AiUsageLog`，抛出 `aiCode = BUDGET_EXCEEDED`、`retryable = false` 的错误使异步任务不再重试。

- **feat(dictionary)**：【字典与参数 → 数据字典】以 `lib/dictionary/registry.ts` 为类目分组与可写性权威，左侧分为 **可维护字典**（5 类：客户行业、客户来源、服务类型、最高学历、员工合同类型）、**系统内置枚举**（10 类系统只读：客户类型、客户规模、合同付款方式、发票类型、收款方式、审批动作、合同状态、开票状态、回款状态、行政区域树）与 **历史归档**（2 类只读：跟进方式、跟进结果，原客户跟进功能下线遗留）。仅 5 类可维护字典允许新增、改中文名/排序、单条或批量启停，编码 `^[A-Z][A-Z0-9_.]*$`（最长 40）同类别唯一且建后不可改；后端 `isDictEditable` 与 16 类 `ALLOWED_DICTIONARY_CATEGORIES` 双重拒写其余类目。可维护字典展示真实业务引用数（排除软删客户/合同，员工档案同时排除软删用户）并可分页查看引用明细与跳转，有引用时停用弹窗明确提示「新业务不可选、历史仍显示中文名」；删除操作一律软停用 `isActive=false`，不物理删除。全局展示改用全量 `labelMap`（`?view=labelMap`）解析中文名，编辑表单对当前已停用值自动追加禁用的「中文名（已停用）」选项，避免历史值回显裸 code 或被误清空；`refreshDict` 同步刷新启用下拉与 labelMap 缓存。支持类目搜索、显示停用筛选、排序调整与写后过期响应/重复 sort 竞态保护，并修正审计前后快照键不一致导致的误报变更。支持下载 Excel 模板、`.xlsx` 导入预检与事务提交（≤2MB、单次最多 2000 行；`createOnly` 仅新增且文件或库内重复编码均报错，`upsertLabel` 新增并更新名称/显式排序但不改启用状态；任一行错误整批不导入）以及按类目导出 xlsx（含状态、业务引用数与更新时间）。权限除导出只认 `SYSTEM_CONFIG.EXPORT`、模板要求 CREATE 外，非导出字典管理兼容 `SYSTEM_CONFIG` 或旧 `DICTIONARY` 对应 action；但进入「字典与参数」菜单需 `SYSTEM_CONFIG.READ`。注意 `seed-dicts` 会把 `DICT_DEFS` 内条目的 label/sort 覆盖回种子值；日常 `deploy.sh` 不跑全量 `npm run seed` 或 `seed-dicts`（只以 `--preserve-permissions` 补缺内置角色/system user），字典在线修改不会被部署冲掉。

- **feat(trash)**：【回收与归档】整合为三个 Tab：**业务回收站**（`?tab=business`）、**消息归档**（`?tab=archive`）、**消息回收**（`?tab=msg-recycle`），页面读取统一要求 `SYSTEM_DATA.READ`（旧 `/admin/messages` 重定向到消息归档 Tab）。业务回收站只覆盖 **客户、合同、附件、公告** 4 类真实软删数据，不再显示发票/回款（发票按业务走作废/红冲，非草稿财务单据不进回收站恢复），支持类型、关键字、删除时间筛选、精确分页与四类计数，展示删除人、可获取的删除原因与关联说明。删除侧补齐预检与原因：客户删除预检遇 `ACTIVE` 进行中合同硬阻碍，否则提示信用代码释放及非进行中历史合同保留不删；合同软删保留 `CONTRACT.DELETE` + `ADMIN` 双守门，预检把 **所有非 `DRAFT` 状态发票与所有非 `PLANNED` 状态回款（含已作废/已驳回/已取消等）一律作为硬阻碍**，无硬阻碍时须显式确认勾选才可同事务级联软删未删附件、`DRAFT` 发票、`PLANNED` 回款（附件软删同步清派生 OCR 缓存，子项共享同一 `deletedAt`），支持填写删除原因写入 `audit.after.reason`。信用代码部分唯一索引仅约束未软删行，客户软删后原信用代码即可被新客户使用；合同号沿用未软删行部分唯一索引。恢复前先做冲突预检（`SYSTEM_DATA.UPDATE`，单批最多 100 项），恢复按每条独立 Serializable 事务 + 行锁串行执行（批量中单条失败不回滚已成功项），结果弹窗分别列出成功与失败原因并写 `TRASH_RESTORE` 审计：① 客户信用代码冲突可改填合法新码或留空（置 NULL）恢复；② 合同号冲突可改新合同号，所属父客户也在回收站时须勾选「同时恢复所属客户」（父客户信用代码若被占用须先单独处理客户），且**仅连带恢复与主合同 `deletedAt` 精确相等的同批附件、`DRAFT` 发票、`PLANNED` 回款**，合同保持原状态；③ 附件允许单独恢复（所属合同仍在回收站只提示不阻断）；④ 公告恢复不改状态。消息归档支持跨用户按接收人、月份、类型、关键字筛选与批量「移到收件箱」（`SYSTEM_DATA.UPDATE`：事务内删除归档行并新建 `readAt=null` 的未读收件箱消息，写 `MESSAGE_ARCHIVE_RESTORE` 审计）；消息回收恢复需 `SYSTEM_DATA.UPDATE`、彻底删除需 `SYSTEM_DATA.DELETE`（均限软删消息、单批最多 200 个并二次确认）。顶部常驻消息留存规则预览（已读归档默认 90 天、软删清除默认 30 天及预计处理量），具 `SYSTEM_CONFIG.READ + UPDATE` 可调留存参数，具 `SYSTEM_DATA.UPDATE` 可手动触发消息归档/清除维护任务并落 `JobRun`。

- **feat(audit)**：【审计日志】重组为 **操作日志**（`?tab=logs`）、**安全审计**（`?tab=security`）、**留存治理**（`?tab=retention`）三个 Tab，沿用 `OPERATION_LOG` 权限而非角色硬编码。登录审计代码将 `LOGIN_FAIL`、`LOGIN_LOCKED`、`LOGIN_RATE_LIMITED`、`PASSWORD_RESET_INVALID` 写为 `status = "FAILURE"`（不再误记 `SUCCESS`），迁移同步订正历史误标行并新增 `OperationLog(entity, action, at)` 索引；操作日志筛选支持结果状态、请求 ID、IP、实体/动作与关键字合并，从安全审计 Top 20 排行表「日志」按钮带入的筛选会通过 ProForm submit 真实提交进列表请求，保留字段级中文 diff 抽屉与 xlsx 导出（`OPERATION_LOG.EXPORT`）。【安全审计】默认近 7 天展示登录成功、登录失败、账号锁定、IP 限速拦截 4 张统计卡、失败工号 Top 20、来源 IP Top 20（同一 IP 下失败涉及的不同工号 **≥3 个**时标记「一 IP 多账号」橙色标签，2 个及以下不标记）及当前锁定账号列表（`OPERATION_LOG.READ`）；具 `OPERATION_LOG.UPDATE` 可一键解锁账号（清用户失败计数/锁定，默认同时清其最近失败来源 IP 在当前进程内存中的限流计数，写 `ACCOUNT_UNLOCK` 审计）；两张 Top 20 排行表操作列的「日志」按钮可联动跳回操作日志 Tab 并带入筛选（4 张统计卡仅展示计数、不可点击）。【留存治理】展示日志总量、最早时间、截止时间、预计可归档条数与归档批次累计；`operationLog.retentionYears` 默认 5 年、可在 **3～10 年**在线修改并即时生效（`OPERATION_LOG.UPDATE`）。归档任务 `audit-log-archive` 按 `at < 东八区截止时间` 升序单批最多取 100,000 条，先序列化 JSONL 并 gzip 压缩上传到 MinIO `audit-archive/yyyy/mm/...jsonl.gz`，再 `HeadObject` 校验对象 `ContentLength` 等于压缩字节数，随后创建 `ArchiveBatch`（起止时间、条数、文件大小、bucket、objectKey、sha256、触发人与 `jobRunId`），最后才按确切 id 每 5,000 条分块删除数据库日志并写 `AUDIT_LOG_ARCHIVE` 审计；**上传、HeadObject 校验或建批任一步失败都会中止任务，绝不删除数据库日志**。页面支持查看归档批次（`OPERATION_LOG.READ`）、立即执行一次归档（`OPERATION_LOG.UPDATE`，复用任务单飞/超时保护）与下载 `.jsonl.gz` 归档包（`OPERATION_LOG.EXPORT`）；除随每小时 `run-all` 按 24 小时最小间隔节流外，服务器每月 1 号 04:00 的 cron 通过脚本 `force:true` 强制执行。

- **feat(ai)**：【AI 用量与任务】整合为 **用量看板**（`?tab=overview`）、**任务队列**（`?tab=tasks`）、**AI 策略**（`?tab=policy`）三个 Tab，接口权限统一收口 `AI_USAGE`（查看 `READ`、策略修改/重试/唤醒 `UPDATE`、导出 `EXPORT`），不再复用 `OPERATION_LOG.READ`。用量看板支持本月/今天/近 7 天/近 30 天/近 6 个月/近 1 年预设与自定义区间、功能/模型/操作人/状态/缓存命中/反馈筛选，展示调用量、非缓存成功率、缓存命中率、Token（含缓存命中与推理 token）、OCR 页数、估算成本、平均耗时与反馈汇总，提供日趋势与按功能/操作人/模型维度占比表、明细表与详情 Drawer（可查看请求 ID 与关联 AI 任务）以及按当前筛选导出 xlsx。查询以未按业务筛选的日聚合覆盖日期集合为准，将 `AiUsageDailyStat` 与未覆盖日期及今天的 `AiUsageLog` 明细合并为统一事实集，保证历史日表与现存明细**零重叠、零遗漏**；按状态/缓存命中/反馈等子集筛选时因日表不含这些维度，页面明确提示仅基于现存明细统计、已清理历史不纳入子集。长期趋势由 `ai-maintenance` 保障：按 `ai.usageDetailRetentionDays`（默认 180 天，30～730 可调）筛出已结束的东八区完整业务日（次日 00:00 严格早于 `now - retentionDays`），每 30 天一个事务、每天在同一事务内依次「删当日旧日表行 → 按 `(date, feature, model, userId)` 聚合 14 项计数/token/页数/成本/耗时/反馈指标写入 `AiUsageDailyStat` → 删除当日 `AiUsageLog` 明细」原子提交，幂等可重跑，同时清理过期 7 天以上响应缓存。看板趋势柱图按项目惯例 `next/dynamic(..., { ssr: false })` 动态加载 `@ant-design/charts` 避免 SSR `window` 报错，细分进度条改用 antd 6 `size={[-1, 4]}` 消除废弃告警。任务队列提供 6 张可点击统计卡与状态/分桶（如退避待重试）/类型/关键字/时间筛选和轮询，识别 `RUNNING` 租约过期的「疑似悬挂（STALLED）」任务；具 `AI_USAGE.UPDATE` 可对 `FAILED` 任务「重试」（条件更新 CAS 防并发重复重试：置回 `PENDING`、尝试次数归零、生成新 `dedupeKey`、立即触发 worker 并写 `AI_TASK_RETRY` 审计）与「立即唤醒队列处理」（受 20s 预算与并发 2 约束的 drain 并写 `AI_TASK_DRAIN_MANUAL` 审计）。重试与唤醒异步返回后统一读取最新筛选闭包刷新，不再用发起请求时的旧筛选覆盖用户新筛选。

- **fix(roles)**：修复角色权限矩阵序列化丢权限问题：旧 `PermissionMatrix` 只按硬编码 `RESOURCE_LIST` 重建数组，而列表漏了 `RECONCILIATION`，导致只要勾选/全选/清空任意权限就会把已有的 `RECONCILIATION` 从保存值中静默丢掉。现补回财务组「对账中心（RECONCILIATION）」与系统组 4 个新资源行（系统概览 `SYSTEM_OPS`、字典与参数 `SYSTEM_CONFIG`、回收与归档 `SYSTEM_DATA`、AI 管理 `AI_USAGE`），序列化改为遍历完整 `byRes` Map，未在固定列表中的既有资源权限也不会被误删。`ROLE_PERMISSIONS` 中 ADMIN 默认补齐 4 新资源（`SYSTEM_CONFIG`/`AI_USAGE` 含 `EXPORT`，`SYSTEM_OPS`/`SYSTEM_DATA` 为 CRUD），FINANCE/OPS/EXPERT 原有 `RECONCILIATION` 权限保持不变。按权限 A1，业务回收站、消息归档/回收、系统参数/概览/任务与 AI 接口移除 `roleCode === 'ADMIN'` 硬编码，改由 `SYSTEM_DATA`、`SYSTEM_CONFIG`、`SYSTEM_OPS`、`AI_USAGE`、`OPERATION_LOG` 对应 action 在 service 层强校验（前端按钮同步按权限显示）；**合同软删 `softDeleteContract` 明确保留 `CONTRACT.DELETE` + ADMIN 业务守门**，角色管理自身的锁死护栏不变。内置非 ADMIN 角色（SALES/FINANCE/OPS/EXPERT）默认没有 4 个新资源，但可在【员工管理 → 角色权限】（`/admin/roles`）给指定角色授权；迁移对历史非 ADMIN 角色做幂等兼容合并：原持 `DICTIONARY` `CREATE` 或 `UPDATE` 的补 `SYSTEM_CONFIG` `READ/CREATE/UPDATE/DELETE`（不自动给 `EXPORT`），原持 `OPERATION_LOG.READ` 的补 `AI_USAGE.READ`（原 `SYSTEM_CONFIG` 等已有 resource 的 actions 合并去重、不改顺序，重复执行结果不变）。迁移中的角色兼容合并只在执行数据库迁移时发生一次；此后日常 `deploy.sh` 调用 `seed-roles --preserve-permissions` **不再覆盖**已有角色的 DB `permissions`/`name`/`description`，因此迁移映射结果与管理员在角色页后续做的额外授权跨部署持续有效（内置非 ADMIN 默认仍无 4 新资源，但在角色页授予后不会被后续日常部署冲掉；后续代码默认矩阵新增权限继续通过新的幂等迁移合入）。

- **fix(release)**：更新日志从侧栏移到**右上角头像下拉「更新日志」**（带未读数 Badge；角标的 latest 查询按 `APP_RELEASE.READ` 门控，内置 5 角色均有该权限）进入 `/releases`，普通员工无需任何新系统权限即可查看。修复旧列表页点击展开详情却不调用标读接口的问题：现在展开单条即自动 `POST /api/app-releases/[id]/read` 幂等标读（后端 upsert 不覆盖首次 `readAt`），前端以会话内已标读集合防并发重复请求、失败时移除以便重试，并同步刷新全局 `/api/app-releases/latest` SWR 缓存；未读提示以服务端 `totalPublished - totalRead` 为准，支持「全部标为已读」（差集 `createMany + skipDuplicates`，不改已有已读时间）。列表新增关键词搜索（覆盖标题、摘要、版本号）、「仅看重要更新」开关（仅筛选不改变 `publishedAt` 倒序）、来源提交范围说明与移动端适配。具 `APP_RELEASE.UPDATE` 权限的角色可在阅读统计 Drawer 查看某版本的应读人数、已读/未读人数、阅读率及已读（含阅读时间）/未读名单（应读口径为 `ACTIVE`、未软删、非系统账号）；无 `UPDATE` 的只读角色不显示统计按钮。未读弹窗关闭或跳完整记录时会先完成标读再刷新头像下拉未读缓存；新增 `isSameReleaseVersion` 在比较运行版本与发版版本时剥离空白、前导 `v/V` 和 `+` 构建后缀，避免 `<base>+<sha>.<MMDD>` 与 `vX.Y.Z` 误判不一致，并在匹配当前运行版本的列表项上显示绿色「当前版本」标签。

- **chore(ops)**：`scripts/prod/audit-cleanup.sh` 不再直接连库删数据，改为受管 cron 包装器：强制要求环境变量 `CRON_SECRET`（缺失立即非零退出），以 `curl -fsS -m 600 -X POST -H "x-cron-secret: ..." -d '{"force":true}'` 调用 `${APP_URL:-http://127.0.0.1:3000}/api/jobs/audit-log-archive`，并解析 JSON 响应检查 `code === 0` 与首条任务结果无 `error`（`skipped` 并发占用视为正常跳过返回 0，接口报错或任务失败均非零退出）。服务器 `/etc/cron.d/qt-jobs` 的月 1 号 04:00 调用命令行本身无需手工修改：历史位置参数 `5` 仅兼容保留并打印忽略提示，真实保留年限统一取【审计日志 → 留存治理】页面配置；`ops/qt-jobs.cron` 仅同步注释说明，`deploy.sh` / `rollback.sh` 既有的 `sync-cron.sh` 机制会在注释有差异时先备份再幂等安装。`scripts/prod/backup.sh` 新增 `EXIT` trap 状态落盘：备份结束（无论成功或失败）向 `${BACKUP_DIR}/last-backup.json` 先写 `.tmp` 再原子 `mv`，记录 `ok`、`finishedAt`、`durationMs`、`fileName`、`sizeBytes`、`minioMirrored` 与真实 `exitCode`；写状态目录、写文件或 `mv` 失败全部 `|| true` 吞掉并 `exit "$_rc"` 还原原码，**绝不改变备份脚本原退出码**。系统概览备份探针优先读取该状态文件，缺失或记录失败时回退扫描最新 `.dump` 文件兜底判断最近成功时间，支撑 >26h 未成功备份与备份失败告警。此外，`scripts/shared/seed-roles.ts` 新增 `--preserve-permissions` 部署模式：已存在内置角色的 `update` 只写 `{ isSystem: true }`（保留 DB `permissions`/`name`/`description`），缺失角色仍按默认矩阵创建，system 占位 user upsert 逻辑不变；`deploy.sh` 在 `release:publish` 后、重启应用前改跑 `npx tsx scripts/shared/seed-roles.ts --preserve-permissions`，失败告警里的手动补跑命令也同步带该参数（保持 `set +e`/`SEED_EXIT` 容错结构不变）。日常部署相对顺序为 `migrate deploy`（一次性权限兼容合并迁移）→ `release:publish` → `seed-roles --preserve-permissions` → `systemctl restart qt-app.service`；部署**不跑全量 `npm run seed` 或 `seed-dicts`**，只有手动执行不带参数的 `npm run seed-roles` 或显式跑全量 `npm run seed` 才会把内置角色权限重置回静态 `ROLE_PERMISSIONS`。

### 验证

- `npm run typecheck`（0 error）与 `npm run lint`（0 error / 0 warning）：PASS（R1 代码修复后实测均退出码 0；R0 文档后非增量 `tsc --noEmit --incremental false` 亦曾实测退出码 0）。
- 初始隔离库准备（R0 已做）：只 DROP/CREATE 隔离 PG 16 库 `qt_biz_ci_test`（dev 库 `qt_biz` 未动；65 个迁移经 `scripts/shared/migrate-deploy.sh` 全部应用，含 `202612290001_system_menu_redesign`；`npm run seed` 与 `npm run seed:dev-users` 均退出码 0）。R0 常规全量 `with-ci-db.mjs npm test` 与首轮 `--expect.requireAssertions` 各为 229 文件 / 1857 用例（0 failed / 0 skipped，`Duration 50.05s` / `48.89s`）。
- R1 `seed-roles` 部署保留权限修复验证（按 R1 约束全程未 DROP 任何库，Vitest 均经 `with-ci-db.mjs` 指向同一 `qt_biz_ci_test`）：
  - TDD：新增 `tests/unit/scripts/seed-roles-cli.test.ts` 在旧 `seed-roles.ts` 上实测 RED（退出码 1：`expect(afterPreserve.permissions)` 收到 11 项默认矩阵而非哨兵 `[{ resource: "AI_USAGE", actions: ["READ"] }]`），修改脚本后单文件 `--expect.requireAssertions` GREEN `1 passed (1)`（`Duration 1.37s`）。
  - 最终代码态全量零断言复核：`node /tmp/qt-sdd-scripts/with-ci-db.mjs npx vitest run --expect.requireAssertions` → **230 个测试文件、1858 个用例全部 PASS（0 failed / 0 skipped）**，Vitest `Duration 53.19s`。
  - `bash -n scripts/prod/deploy.sh` 退出码 0，脚本权限位保持 `100755`。
- 最终代码态 `SKIP_ENV_VALIDATION=1 npm run build`：退出码 0（Turbopack 编译 9.4s，静态页生成 138/138 耗时 371ms，外层包装墙钟 13s；产物写入 gitignored `.next`）。
- Playwright 三端 E2E 与既有回归沿用同一前端/浏览器代码基线（`73676b0`）的 Task 10 实测与独立评审通过结论（R1 仅改部署种子脚本、Shell 调用与测试，不改前端运行代码）：新增 `27-system-redesign.spec.ts` 在 `chromium` / `ipad-portrait` / `iphone-13` 各 `3 passed`（0 failed / 0 skipped），既有受影响 spec 与响应式回归可执行项全部通过、0 failed（仅保留原文件既有的显式视口条件 skip）。

## v0.29.0(2026-12-29)DeepSeek 应用重规划：合同原件智能与低效推送治理

DeepSeek 应用从“低采用的通用摘要与周报推送”重构为“合同原件理解 + 可核验经营解读 + 确定性规则兜底”。生产基线核查发现旧 AI 上线两个月仅 2 个用户使用（27 条日志、3 次失败全部为数字白名单误杀），近 30 天约 2.1 万条非删除消息几乎无人阅读（周报 85 条全部未读），而 91.4% 的合同已有 PDF 原件但 AI 从未读取正文。本版围绕合同全链路重排优先级，并先治理消息噪音。**DB schema 有变化：新增 2 个迁移（`202612280001_ai_usage_profiles_feedback`、`202612280002_contract_ocr_ai_task`）；新建 `ContractOcrResult`、`AiTask` 两表并在迁移中包含 `qt_app` GRANT 判重块；不改写任何已提交迁移或历史 `MessageType` 枚举值。**

### 变更

- **feat(ai-client)**：统一 `callAiChat` 引入场景模型档案 `profile`（`EXTRACT`/`REVIEW`/`REPORT`/`SEARCH`）、版本化缓存键（含 `model + promptVersion + thinking/effort + cacheScope`）、`cacheScope` 必填隔离、同 key 请求 singleflight 合并与 `user_id` 上游 KV 隔离。思考开启时不再发送 `temperature`；显式发送 `max_tokens` 并处理 `finish_reason=length` / `content_filter` / 空白 JSON，输出校验失败支持一次尾部追加纠正消息的立即修复（保留前缀缓存）。网络/429/5xx 不在内部盲目重试，改为抛带 `retryable` 与 `retryAfterMs` 的类型化错误交上层策略。
- **feat(pricing)**：计价对齐官方 2026-12 现行刊例并读取 `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`/`reasoning_tokens`（仍按高峰价保守估算，OCR 严格按 `$0.225/千页` 计费而不把参考 token 当计费量）。修复此前模型输出校验失败时已消耗 token 被记为 0 的问题；`res.text()` 非 JSON 响应安全捕获，日志与错误永不带 API key。
- **feat(ocr)**：接入官方 `POST /v1/tools/ocr`（`purpose=text_recognition` 先置于 file 前），**不使用 Files API 存储远端文件**。识别结果按页清洗（去除 ref/box 坐标标签并还原上游常见 LaTeX 转义 `\%`、`\,`、`\(` 等，OCR 清洗版本 `ocr-text-v2`）后落本地 `ContractOcrResult`；只在所有页 `finish_reason="stop"` 且不超过 `120` 页 / `30` 万字符业务上限时缓存，绝不截断冒充全文。软删附件在同一事务删除派生 OCR 全文。
- **feat(grounding)**：新增两类硬核验——① 原文证据核验（页码存在、NFKC 去空白后连续子串，且金额/日期/百分数税率/编号值必须在 quote 中一致；`serviceTypeCode` 只校验属于激活字典且 quote 含对应服务名称原文，不要求内部 code 出现在合同里）；② 事实占位符模板 `{{fact:KEY}}`（模板其余部分禁止任何阿拉伯数字，由服务端替换为权威格式化值并返回引用事实列表）。
- **feat(contract-prefill)**：新建与编辑合同新增「从附件识别预填」。DeepSeek Flash（非思考、`temperature=0`）只提取经硬校验的共享要素（30 天内容哈希缓存）；其后客户匹配（优先信用代码精确匹配、其次名称精确唯一匹配，绝不把客户全表发给模型、模糊候选只供人工选）、服务类型/付款方式映射、含税与不含税 `Decimal` 换算、标准税率档位（0/1/3/6/9/13%）校验、期限原文确定性换算与重复合同号查重全部由服务端规则完成。甲方/乙方通过本方公司名（杭州企泰）排除识别客户方，主体不明不自动选客户。
  - 预览弹窗支持当前值/建议值对比、原文页码定位预览、未核验或约束不符字段折叠参考；CREATE 默认勾选未被用户触碰的可替换字段，EDIT 全部默认不勾且永不替换客户。回填同步客户标签、负责人映射基础状态与标题自动填充基线（用实时 `isFieldTouched` 与表单 store 值判断，不依赖渲染闭包）。
  - 保存仍走原 `POST /api/contracts` / `PATCH /api/contracts/[id]` 及全部业务校验/自动发布/审计；`aiProposalTaskId`、`aiAppliedFields` 在 service 入口显式剥离、绝不写入 `Contract` 表，只 best-effort 回写 `AiTask.outcome` 统计最终保留/修改字段数。
- **feat(contract-review)**：合同详情与工作台风险抽屉中的旧 `AI 分析` 区升级为「合同研判（基于原件）」，旧 `/api/contracts/[id]/ai-analysis` 返回 410 墓碑，删除旧薄摘要 `contract-ai.ts`。研判支持选择合同附件（默认最新非交付物 PDF）、`reextract` 强制重识别与 `focus` 关注点（≤100 字），采用分段视图展示条款要点、服务端确定性一致性核查（金额/含税口径、税率、日期、编号差异与自动续期表述复核，全部由固定模板生成）及可一键复制的场景化沟通草稿（金额/日期/客户名/合同号全部走事实占位符）。模型只写摘要模板、重点关注与草稿，所有展示主张附通过核验的页码引文；每份结果可提交「有帮助 / 不准确」反馈。
- **feat(ai-tasks)**：新增 `AiTask` 数据库持久任务队列与 worker（`PENDING/RUNNING/SUCCEEDED/FAILED`、活动任务 `dedupeKey` 唯一、5 分钟租约与 45 秒心跳、attempt fencing、2 次最大尝试与退避 `runAfter`、终态原子清 `dedupeKey`）。Nginx 60s 超时不再影响长任务：入队立即后台触发、前端轮询顺带唤醒、每小时 `run-all` 兜底。Worker 每次从 DB 实时加载用户与 `Role.permissions` 刷新角色级权限缓存后再执行；任务查询仅属主可见（他人 404），结果返回前重查当前权限与附件/合同活性（权限撤销、账号停用或附件软删时拒绝并隐藏旧结果）。
  - 限流与成本护栏：单用户最多 2 个活动任务，预填/研判每小时新建上限 30/20 次，force 10 秒防抖且并发双击仍附加到同一活动任务；OCR HTTP 并发上限 2、LLM 并发上限 4（信号量覆盖整个响应体读取）；`AI_DAILY_COST_LIMIT_USD`（默认 `$5`，按东八区自然日）与 `DEEPSEEK_ENABLED` / 场景开关在每次真实出站前检查。新增 `GET /api/ai/capabilities`、`GET /api/ai/tasks/[id]`、`POST /api/ai/usage/[id]/feedback`。
- **feat(report)**：经营解读用 `{{fact:...}}` 事实占位符替换原“正则数字白名单”（根治生产中“输出含 6/4 即误杀回退”的问题）；模型只写定性文字，数字与格式化值由服务端注入。卡片新增“引用指标”标签和 AI 结果反馈按钮；无 Key、开关关闭、预算超限、上游失败或两轮校验失败仍明确返回 `source=LOCAL` 规则摘要并显示原因。`AnalysisReport` 新增可选 `evidenceFacts`、`usageLogId`，向后兼容。
- **feat(report-retire)**：**经营周报停止发送**——从 `runAllJobs` 与 `ops/qt-jobs.cron` 移除，`/api/jobs/weekly-report` 和 `/api/jobs/weekly-business-report` 均返回 410 墓碑，删除 job 实现；历史 `BUSINESS_WEEKLY_REPORT` PG 枚举值与历史消息保留渲染并归入财务分类，但订阅设置不再展示死开关（`isSubscribable=false`）。历史消息不做任何软删或已读改写。
- **fix(notify)**：治理占月消息量约 72.7% 的三类提醒（不动其他类型）：续签提醒接收人从 `owner + 全部 ADMIN` 改为**仅 owner**；续签与两类联动提醒由周键/日键重复改为**按接收人 14 天冷却 + 实质指纹变化提前触发**，last-sent 统计包含软删消息防用户删消息后立即重发；缺口偏差指纹按 `P20_40/P40_60/P60_PLUS` 档位跨档升级；每次 job 用事务级 `pg_try_advisory_xact_lock` 防并发重入；对旧周键/日键指纹做兼容归一避免上线首轮补发洪峰。冷却参数 14 天小于回收站 30 天 purge 窗口。
- **fix(search)**：自然语言搜索先修确定性解析——所有相对日期统一东八区业务日历（`23:59:59.999` 日末）、周日“本周”不再算到下周；“去年Q3”优先识别季度而不再被“去年”覆盖；裸“50万”由错误的 50–75 万改为精确 50 万，另支持超过/至少/不超过/区间/左右（±10%）语义并区分 `gt/gte/lt/lte`；“活跃发票”等域不兼容状态不再静默删除 status 后返回假命中；下拉提示明确为“已识别条件（下拉预览各类前 5 条）”，AI 筛选计划编译列入后续阶段。
- **chore(usage)**：`/admin/ai-usage` 补齐请求/实际模型映射、缓存命中与推理 token、OCR 识别页数、单次调用成功率、用户反馈筛选与汇总；新增每日幂等维护 job 清理过期 7 天以上的 `AiResponseCache` 与 180 天前 `AiUsageLog`。
- **chore(ops)**：Nginx 保持全局 `client_max_body_size 2m`，新增 `location ^~ /api/files/upload/` 单独 `25m`（对齐应用 20MiB 上限），修复生产扫描件 >2MB 上传被 Nginx 413 拦截；`deploy.sh` 自检 3MiB 未登录 PUT 经 Nginx 80 端口返回 401（若 413 明确报错）。新增 `scripts/prod/sync-cron.sh`（未变化零写入，变化先备份到 `/var/backups/qt-cron` 再安装并重启 cron），`deploy.sh` 与 `rollback.sh` 自动同步 cron，确保移除周报行真正落到服务器 `/etc/cron.d/qt-jobs`。
- **env**：保留 `DEEPSEEK_API_KEY/DEEPSEEK_BASE_URL/DEEPSEEK_MODEL`；新增可选 `DEEPSEEK_EXTRACT_MODEL`（默认 `deepseek-flash`）、`DEEPSEEK_REVIEW_MODEL`（默认 `deepseek-v4-pro`）、`DEEPSEEK_ENABLED`、`DEEPSEEK_PREFILL_ENABLED`、`DEEPSEEK_REVIEW_ENABLED`、`DEEPSEEK_BUSINESS_REPORT_ENABLED`（均为字符串 `"true"/"false"` 开关）与 `AI_DAILY_COST_LIMIT_USD`（默认 `5`）。现有生产 `.env` 无需新增配置即可运行默认策略，可用 env 覆盖或一键停用。

### 安全与非目标边界

- 合同原文仅在用户确认开启的页面显式点击后出域到 DeepSeek 官方 API；不用远端 Files API，不给读合同原文的模型开启联网搜索/URL 抓取工具，防文档内提示注入外泄。
- 额外拼接的数据库自由文本（备注）经手机号/银行卡/身份证/邮箱脱敏；员工姓名、联系人电话、银行账号、证件信息不主动进入研判提示词；子资源金额汇总按用户实时 `INVOICE/PAYMENT READ` 权限裁剪。
- AI 不直接改合同金额/税率/止期/状态、不确认回款、不生成 `installmentPlan` 或 `PLANNED` 回款、不自动发客户消息、不根据 AI 提取的自动续签条款自动改期或压制提醒、不鉴定印章真伪、不作法律结论。自动续期相关处理必须人工修改业务数据后由规则引擎生效。

### 验证

- `npm run typecheck`、`npm run lint`（0 warning）、`git diff --check`、`SKIP_ENV_VALIDATION=1 npm run build`：全部 PASS。
- 全新隔离 PG 16 库（完整重放全部迁移含两份新迁移 + `seed` + `seed:dev-users`）执行 `npm test`：**153 个测试文件、1219 个用例全部 PASS（0 failed / 0 skipped）**。
- Playwright（隔离库，route mock AI 付费接口、预填最后真实写入合同 API）：`25-contract-ai-prefill`、`26-contract-ai-review` 在 `chromium` / `ipad-portrait` / `iphone-13` 三项目全部 PASS；`22-ai-business-report`、`19-risk-report` 可执行项全部 PASS；自包含修正后的 `08-contract-edit-permission` 三项目各 3/3 PASS。
- 真实 DeepSeek API 合成合同冒烟（`scripts/dev/smoke-deepseek-contract.ts --confirm-paid`，仅 1 页纯虚构英文 PDF，不碰业务数据）实测通过：OCR 成功（约 2.2s）→ Flash 非思考要素提取一次通过（约 1.9s，合同号/总额/税率 6%/含税口径/日期/服务类型映射/分期节奏/自动续期均核验）→ Pro `reasoning_effort=low` 研判通过（约 31–40s，摘要与草稿金额全部由占位符渲染、重点关注全部带原文子串引文）。

## v0.28.4(2026-12-28)DeepSeek 切换最新模型 deepseek-flash

经营解读、合同风险 AI 分析与经营周报统一从已停止维护的旧别名 `deepseek-chat` 切换到 DeepSeek 官方现行模型 ID `deepseek-flash`（当前指向最新 DeepSeek-V4.1-Flash-1214）。**DB schema / migrations 无变化**。

### 变更

- **feat(ai)**: `DEEPSEEK_MODEL` 默认值与 `.env.example` 由 `deepseek-chat` 改为 `deepseek-flash`（如需 Pro 旗舰可配置 `deepseek-v4-pro`）；请求显式携带 `thinking: { type: "disabled" }`，关闭 V4 系列默认开启的思考模式，保持原有低延迟非思考 JSON 输出与 `temperature: 0.3` 行为。
- **feat(ai)**: 经营解读与合同风险分析的返回模型名、`AiUsageLog.model` 及成本估算优先采用上游响应返回的真实 `model`，缓存命中时记录请求模型名，避免别名路由下展示与实际执行模型不一致。
- **fix(ai)**: 成本估算单价由旧 V3.2 的 $0.27 / $1.10 更新为现行高峰未命中刊例：`deepseek-flash` 输入 $0.30 / 输出 $1.20（每 1M tokens），`deepseek-v4-pro` 输入 $1.32 / 输出 $3.96（错峰半价与缓存命中折扣未计入，仍为估算上限）。
- **chore(deploy)**: 同步将生产 `/opt/qt/.env` 的 `DEEPSEEK_MODEL` 更新为 `"deepseek-flash"`（生产由 systemd `EnvironmentFile` 注入该变量，仅改代码默认值不会覆盖）。缓存键含模型名，切换后旧模型缓存自动不再命中，无需清库。

### 验证

- `npm run typecheck`、`npm run lint`、`git diff --check`: PASS。
- `npm test`: 146 个测试文件、1204 个用例全部 PASS，0 failed / 0 skipped（隔离库 `qt_biz_ds_v0284`）。
- 生产 DeepSeek Key 直连实测：`GET /models` 仅返回 `deepseek-flash`（V4.1-Flash-1214）与 `deepseek-v4-pro`；旧别名 `deepseek-chat` 上游实际返回 `model: "deepseek-flash"`；`deepseek-flash` + `thinking.type=disabled` JSON 输出正常。

## v0.28.3(2026-12-17)源码目录分层与验证基线收尾

按路由与业务领域重组源码、服务、组件、测试和文档，清理失效部署及恢复入口，保留现有业务行为、URL 与 API。**`schema.prisma` 与全部历史 migrations 无变化；仅新增 `20261216_certificate_expiry_notice` 基线修复 migration，创建已建模的 `CertificateExpiryNotice` 表、索引，并包含 `GRANT ALL ON TABLE "CertificateExpiryNotice" TO qt_app;`**。

### 变更

- **fix(baseline)**: 数据库测试改为串行执行，避免共享测试库并行污染；补齐证书到期通知去重表 migration 及 schema 回归测试。
- **fix(auth)**: 用户身份缓存改为同一 Node 进程内由 `globalThis` 共享，确保独立 Next route bundles 共享缓存与失效操作；保留 ACTIVE、sessionVersion 校验与 2 秒 TTL，不涉及跨进程 invalidation。
- **fix(invoice)**: 发票详情在真实 session user 就绪后才执行客户端权限计算，避免 SWR 数据先到导致空 role 触发 `.some()` 异常；不改变服务端授权。
- **test(e2e)**: 修复真实认证覆盖与测试会话边界，辅助会话经 `/api/auth/me` 验证，专用 UI 登录保留；补齐固定 429 窗口的有界恢复、SSE 页面条件等待、当前 selector、唯一有效测试身份证与 failure-path cleanup；三个 project 改为顺序独立进程，各自由 Playwright 启停隔离 dev server，保留全部项目、测试与业务断言。
- **refactor(core)**: `lib/` 按 client、shared、types、validators 与业务领域分层；认证、环境、数据库和 HTTP 基础设施归入 `server/auth`、`server/config`、`server/db`、`server/http`，领域服务归入 `server/services/<domain>/`。
- **refactor(components)**: 路由专属组件迁入对应 `_components/`，共享组件按 layout、form、file、ui、operation-log 等领域归位；同步更新源码、测试和发布脚本 import。
- **test(structure)**: Vitest 按 unit、api、fixtures 与 source-contracts 整理，修正认证与权限测试模块路径；Playwright 三端项目和断言保持不变。
- **docs(cleanup)**: 当前 README、AGENTS、CLAUDE、用户手册、架构、运维与脚本说明同步最终目录；消息设计和编码排障文档归入可发现的新位置，历史复盘保留时代叙述与醒目警告。
- **chore(cleanup)**: 删除 7 个失效入口文件：旧通知 barrel、三份合同假完结恢复脚本、首次 native 切换脚本、Dockerfile 与 `.dockerignore`；生产 Compose 仅保留 PostgreSQL / MinIO 基础设施，应用继续由 native systemd 托管。
- **chore(archive)**: 本地经营报告与脱敏恢复 runbook 分别归档到 ignored 的 `backups/reports/2026-11-26-90plus-ar-aging.md`、`backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/`；`.debug-journal.md` 已删除，`.workbuddy/` 保持本地且被忽略，均未提交。

### 验证

- `npm run typecheck`、`npm run lint`、`git diff --check`: PASS。
- `npm test`: 146 个测试文件、1201 个用例全部 PASS，0 failed / 0 skipped（含独立 auth module 回归；隔离库 `qt_biz_baseline_c`）。
- `npm run build`: PASS（隔离库 `qt_biz_baseline_c`）。
- `npm run test:e2e`: 327 个场景中 264 个 PASS、63 个按既有 browser/viewport 规则跳过，0 failed / 0 did not run；Chromium 100 + 9 skipped、iPad 80 + 29 skipped、iPhone 84 + 25 skipped。
- `npx --yes knip@6.56.0 --no-progress`: Unused files 仅 `public/sw.js` 与三份 `scripts/data-quality/*.ts` 人工确认入口；旧 alias 在源码及当前文档中无残留。

## v0.28.2(2026-12-16)操作日志 Excel 导出重做

操作日志导出改为服务端同步生成 Excel，沿用当前筛选与排序，并补充字段级变更明细。**DB schema / migrations: 新增 `20261216_operation_log_export_permission`，仅更新 ADMIN 角色的 `Role.permissions` JSON，无表结构变化**。

### 变更

- **feat(operation-log)**: 新增 `GET /api/operation-logs/export`，服务端生成 xlsx；复用全局导出上限，默认 5000 行、硬上限 10000 行。
- **feat(operation-log)**: 导出 18 列，覆盖时间、结果、操作人、对象、请求审计信息、失败原因、变更字段数、变更字段列表及变更前后 JSON。
- **refactor(operation-log)**: 页面改用「导出 Excel」单次下载，保留当前筛选与排序，移除浏览器端自动翻页 CSV 和 1000 行限制。
- **feat(permissions)**: ADMIN 默认权限及现有数据库角色增加 `OPERATION_LOG EXPORT`。
- **test**: 新增路由级 Excel 解析测试，覆盖筛选与排序参数、导出上限、完整列内容和无权限 403。

### 验证

- `npm run typecheck`、`npm run lint`、`npm run build`: PASS。
- 操作日志相关 9 个测试、权限相关 16 个测试 PASS；数据库迁移已应用并确认 ADMIN 权限包含 `EXPORT`。
- 完整 `npm test` 为 1195 / 1197 通过；2 个失败仍为既有证书任务在本地缺少 `CertificateExpiryNotice` 表，本次未修改证书逻辑或相关数据库结构。

## v0.28.1(2026-12-07)部门启用筛选修复

修复从员工管理进入部门管理后切换“含停用 / 仅启用”触发前端 500 错误页的问题，并修正布尔查询参数解析，确保“仅启用”真正排除停用部门。**DB schema / migrations: 无变化**。

### 变更

- **fix(department)**: 统一员工管理与部门管理在同一 SWR 缓存键下的数据结构，部门页从响应对象的 `tree` 字段读取数组，避免将缓存对象当作数组调用 `.map()`。
- **fix(api)**: 部门列表的 `tree`、`includeInactive` 改用字符串布尔解析，`"false"` 不再被误判为 `true`。
- **test**: 新增员工管理 → 部门管理 → 切换启用筛选的三端真实浏览器回归，以及布尔查询参数单元测试。

### 验证

- `npm run typecheck`、`npm run lint`、`npm run build`: PASS。
- 新增 Playwright 回归在 chromium / iPad / iPhone 三项目全部通过；新增 Vitest 参数解析用例通过。
- 完整 `npm test` 为 1193 / 1195 通过；2 个失败仍为既有证书任务在本地缺少 `CertificateExpiryNotice` 表，本次未修改证书逻辑或数据库。

## v0.28.0(2026-12-07)年度业绩总结

新增公司 / 个人年度业绩总结，集中呈现同比、月度趋势、团队 / 客户 / 区域 / 服务类型、续签与期末逾期应收；PDF 与 Excel 可直接用于年度汇报和逐类对账。**DB schema / migrations: 无变化**。

### 变更

- **feat(statistics)**: 新增 `/statistics/annual-summary` 与年度只读 API。当前年对比上年同期，历史年对比完整上一年；覆盖合同、开票、回款、新增 / 成交客户、Top5 集中度、新签 / 续签和期末 90+ 风险。
- **feat(ownership)**: 年度维度与明细采用 strict-owner，排除“本人签约但他人负责”的合同；客户 / 区域从合同 owner 的结果集反查，团队完整保留 ADMIN、停用及已删除 owner 的历史业绩。
- **feat(export)**: PDF 提供 TopN 调节行；Excel 提供年度总览、完整维度及合同 / 开票 / 回款三类明细。红冲原票、负票和未关联发票的预收款均保留，表尾取全量总计，截断只影响明细展示。
- **feat(ai)**: 年度经营解读按需生成，缓存按年份、用户和角色隔离；prompt 仅含白名单聚合指标，不含客户 / 员工名称或 ID、合同 / 发票明细，支持规则摘要降级和切年请求取消。
- **fix(aging)**: 年度期末应收按精确截止时间计算，排除期末后发票与回款，不将当前时刻扩张到 UTC 日末。
- **test**: 增加年度区间、strict-owner、跨年度聚合、期末边界、三类明细、动态导出权限、AI 白名单及三端真实流程回归；用户手册补充完整指标口径与历史回算说明。

### 验证

- `npm run typecheck`、`npm run lint`、`npm run build`: PASS。
- 年度相关及共用 AI Vitest 回归: 39 个用例 PASS；新增 Playwright 三项目: 10 passed / 2 skipped（SALES 角色仅在 chromium 验证，避免既有登录限流）。
- 真实年度 API → 页面 → PDF / Excel 流程通过，三类导出明细总计与年度 API 对平。
- 完整 `npm test` 为 1192 / 1194 通过；2 个失败均为既有证书任务在本地缺少 `CertificateExpiryNotice` 表时产生大量错误并超过 5 秒，相关测试文件独立运行通过，本功能未修改证书逻辑或数据库。
- 完整 Playwright 为 122 passed / 59 failed / 65 skipped / 81 did not run；年度用例全部通过，失败集中在既有登录、`networkidle`、区域和 responsive 场景。用户在知悉上述既有验证结果后明确要求提交并部署，本次发版不改变证书逻辑或既有 E2E 场景。



## v0.27.1(2026-11-25)CI 供应链策略修复

将 `@types/node` 从 22.20.6 调整为 22.20.5。22.20.6 发布于本版推送当天,触发 CI pnpm minimumReleaseAge 检查;22.20.5 仍满足 Vite 8 的 `>=22.12.0` 要求且符合既有供应链策略,**不通过放宽安全检查绕过**。**DB schema / migrations: 无变化**。

### 验证

- `pnpm install --frozen-lockfile`: PASS,无 minimumReleaseAge 例外项。
- `npm run typecheck`、`npm run lint`: PASS。
- `npm test`: 136 个文件、1168 个用例全部 PASS。

## v0.27.0(2026-11-25)AI 经营解读与周报增强

工作台、统计总览和经营周报新增可核验、可降级的经营解读。指标仍由现有统计 Service 计算,AI 只生成摘要、关键发现和跟进建议;页面按需调用,权限与行级隔离不变。**DB schema / migrations: 无变化**。

### 变更

- **feat(statistics)**: 新增 `GET /api/statistics/ai-report` 和共用「经营解读」卡片;支持月 / 季 / 年及自定义区间,页面加载不自动调用模型,切换区间清除旧结果,「重新生成」使用 `force=1`。
- **feat(ai)**: 用真实 DeepSeek 调用替换原 AI 报表占位实现;结构化输出经 Zod 校验,数字白名单拒绝输入之外的金额、比例和日期。无 Key、超时、上游异常或非法输出时明确回退 `LOCAL` 规则摘要。
- **feat(security)**: AI 缓存新增 `cacheScope=userId:roleCode`,不同用户不共享经营解读缓存;旧合同风险缓存键保持兼容。prompt 只含聚合指标和日历区间,排除客户名、员工名、发票号及其他明细。
- **feat(jobs)**: 经营周报复用同一报告服务,消息标记「AI 生成」或「规则摘要」;无接收人不生成,同周幂等、退订和 xlsx 附件行为不变。
- **chore(deps)**: `@types/node` 22.10.0 → 22.20.6,满足 Vite 8 类型要求并恢复标准 `npm install`;同步 package-lock 与 pnpm-lock。
- **test**: 合并消息 Service 的重复 mock,隔离临时测试用户与 ADMIN 通知,按发票号定位通知断言;E2E 复用共享登录态、避免 SSE 下等待 `networkidle`,并稳定移动端按钮操作。

### 验证

- `npm run typecheck`、`npm run lint`、`npm run build`: PASS。
- `npm test`: 136 个文件、1168 个用例全部 PASS。
- Playwright(`22-ai-business-report`、`21-dashboard`、`03-finance-flow`): chromium / iPad / iPhone 共 39 个用例全部 PASS;覆盖按需请求、区间切换、规则降级、移动端和原财务流程。
- 真实 DeepSeek 验收: finance 在工作台与统计页生成成功,统计页命中缓存;SALES 使用独立缓存范围。`/admin/ai-usage` 对应 `BUSINESS_REPORT` SUCCESS 记录包含 Token、延迟和估算成本,缓存命中记录 Token 为 0。

## v0.26.2(2026-11-23)PDF 打印样式统一收尾

5 个 PDF 打印路由(客户/合同/发票/回款/业绩排行)统一走 `lib/print-html.ts` 模板 + `lib/print-format.ts` 的 `pf*` 格式化(可空文本空值渲染 "—"、金额带 ¥ 千分位);本次补齐路由迁移收尾、删除模板历史死代码。**DB schema / migrations: 无变化**。

### 变更

- **refactor(print)**: 新增 `lib/print-format.ts`(`pfText/pfAmount/pfDate/pfDateTime/pfPercent/pfPerson`,全部包装 `lib/format.ts`),5 个 PDF 路由从各自内联 `fmtDate/fmtAmount` 助手切到统一 `pf*`,空值口径统一为 "—"。
- **refactor(print)**: 删除 `lib/print-html.ts` 已无使用方的 `signer-detail` 整套 CSS(v0.21.9 移除旧 employee-performance PDF 路由后残留,与统一模板视觉冲突)及 `footer` 字段 / `legacy-footer` 样式(全部路由无人使用)。
- **fix(print)**: 发票 PDF 抬头名称走 `pfText`(个人发票无抬头时渲染 "—" 而非空白格);回款记录空数据改 `emptyText` 占位,删除伪造的 `(无)` 行。
- **fix(print)**: 合同 PDF 付款方式 / 状态枚举回退包 `pfText`,空值不再渲染空白格。
- **chore(print)**: 业绩排行 PDF 删除冗余 `signature: true`(默认即 true)。

### 验证

- `npm run typecheck`、`npm run lint`: PASS。
- `npm test`: 133 文件、1153 用例 PASS。
- 新增回归: `tests/unit/lib/print-html.test.ts` 11 例(品牌 header / 汇总卡 tone / 富表 rowClass·cellClass 钩子 / emptyText / 签字区 / 页面方向 / HTML 转义 / 无死代码残留);`tests/unit/lib/print-format.test.ts` 7 例(`pf*` 格式化口径);`tests/pdf-routes-unified.test.ts` 4 例(路由字段格式约定,防后续加字段回退)。

## v0.26.1(2026-11-20)force 补录回款直接确认

修复"合同完结后补录回款、合同上已回款仍显示 0"的断点:force 补录(仅 ADMIN/财务可用)隐含钱已到账,本笔直接落为已确认并计入合同回款口径,同时补齐银行流水号必填与查重。**DB schema / migrations: 无变化**。

### 变更

- **fix(payment)**: `createPayment` force 分支本笔直接落 `CONFIRMED`(原 `PLANNED`),合同列表/详情/统计的已回款口径立即包含;普通登记仍走"登记 → 财务确认"两步,状态机其余迁移不变。
- **fix(payment)**: force 模式必填 `bankRefNo` + R-10 流水号查重(advisory lock 防并发,与 confirm 同口径);R-11/R-12 超额校验不弱化;审计 `PAYMENT_FORCE_BACKFILL` 补充 `status` 字段。
- **feat(payment)**: force 补录与 confirm 同路径发 `PAYMENT_RECEIVED` 通知(合同负责人 + 登记人 + 管理员)。

### 数据修复

- 新增 `scripts/data-quality/confirm-force-backfill-payments.ts`:以 system actor 调 `paymentAction confirm` 补确认存量 PLANNED + `[FORCE_BACKFILL:` 标记的回款(状态机 + 审计 + 校验同人工路径,支持 `--dry-run` / `--apply`,缺流水号自动跳过)。

### 验证

- `npm run typecheck`、`npm run lint`: PASS。
- `npm test`: 130 文件、1116 用例 PASS(14 skipped);并行运行中 `statistics-performance.test.ts` 曾出现文件级 flake,独立运行 14/14 PASS,与本次改动无关。
- 新增/更新回归: force 缺银行流水号 → 422;流水号重复 → 409;force 成功后合同 overview `paidAmount` 立即包含本笔且写入回款通知消息。

## v0.26.0(2026-11-20)账龄与 Dashboard 契约清理

删除催收记录、法务状态和智能催款建议的运行时入口，保留中性的逾期回款跟进提醒与合同风险能力；同时完成 Dashboard 数据口径、行级隔离、请求恢复和组件边界优化。**DB schema / migrations: 无变化**。

### 变更

- **feat(aging)**: 删除催收 CRUD / 汇总 / 智能建议页面、service、权限和测试入口；账龄页保留明细、客户、业务人员、未开票合同、四个账龄桶、KPI 和导出。
- **change(api)**: `/api/statistics/aging/dunning-notes[/:id]`、`/api/statistics/aging/dunning/summary`、`/api/statistics/aging/collection-advice` 均不再提供运行时路由，已登录 GET 返回 404。
- **change(aging-excel)**: 账龄 Excel 删除“已有催收”“最新催收状态”两列，保留发票号、客户、合同号、剩余未收、基准等账龄字段；Aging 行不再返回催收字段。
- **refactor(messages)**: 自动逾期提醒、开票-回款偏差提醒与风险建议统一使用“跟进回款 / 回款跟进”；提醒事件、合同详情预警、风险 AI 和经营周报保留。
- **fix(dashboard)**: SALES / EXPERT 镇街分布只统计本人客户；统一 Dashboard DTO 与四桶账龄口径，轻量桶与完整账龄一致，不请求未消费 distribution。
- **fix(dashboard)**: 首次汇总失败可重试；切换区间刷新失败保留上次成功数据并允许重试；延迟刷新保留旧内容并显示更新状态。
- **refactor(dashboard)**: 拆分 KPI、待办、图表、状态和 Top 客户组件，图表动态加载；页面使用 SWR `keepPreviousData`，无重复 DTO、`as never` 或手写主请求 effect。

### 数据保留

- Prisma `DunningNote` 模型、Invoice / User 关系及全部历史 migrations 原样保留，仅作为历史数据表存在；系统不再提供对应 UI / API / 权限消费者，需要查询时由 DBA 只读访问。
- 未执行 DELETE / DROP / TRUNCATE，未新增数据迁移；本地只读验证表存在且 `COUNT(*)=0`。生产部署前后计数及不变性核验由发布收尾执行。

### 验证

- `npm run typecheck`、`npm run lint`、`npm run build`: PASS；构建路由清单不含四组已删除路由。
- 三文件 Playwright 最终恢复结果为 37 passed / 18 failed / 14 skipped：Dashboard 15/15、账龄 15/15 均通过；18 个失败全部来自未改动 `responsive.spec.ts` 的已知登录、navigation / networkidle 及 `/projects` 404 场景，未修复或新增 skip。`01-admin-full-flow.spec.ts -g 01.4` 3/3、`02-row-isolation.spec.ts -g 02.2` 3/3 均通过。
- Dashboard 覆盖三端区间、KPI、四桶、图表、无横向溢出、无 dunning 请求，以及首次错误重试、刷新失败保留旧数据和延迟刷新；账龄覆盖基准切换、四个保留 Tab、移动端和四组路由 404。账龄 Excel 测试实际生成并读取 xlsx 表头。
- `npm test` 最终恢复运行为 130/130 文件、1128/1128 用例 PASS。此前并行运行曾出现 `employee-profile.test.ts` 外键清理与 `messages-v2-routes.test.ts` mock 调用波动；两个原文件分别有 15/15、14/14 的独立 PASS 记录，另一次 messages 独立运行仍复现 6 个失败，作为间歇性测试环境问题保留在预发布报告。
- 浏览器验收覆盖 Dashboard、账龄、消息与合同详情的中性提醒；四组删除路由实际返回 404，Network 未出现 dunning / collection-advice 请求。`git diff --exit-code -- prisma/schema.prisma prisma/migrations` 零差异。

## v0.25.15(2026-10-27)通知中心核心功能简化

### 变更

- **refactor(messages)**: 用户通知中心收敛为「全部 / 未读 / 已读 / 公告」四个页签，保留消息查看、单条已读、全部已读、SSE 实时通知和公告管理；移除分类/关键词/日期筛选、批量操作、订阅设置、清空已读及重复置顶公告卡片。
- **refactor(layout)**: 顶部通知抽屉同步移除置顶公告摘要、清空已读、归档和回收站入口，仅保留消息列表、加载更多、全部已读与查看全部。

### 兼容性

- 归档/回收站数据模型、API、自动清理任务和管理员 `/admin/messages` 页面均保留；旧 `?tab=archive|recycle` 链接回退到「全部」。无 DB schema 或权限变更。

## v0.25.14(2026-10-25)next 回退 16.2.12(生产构建 OOM)

v0.25.13 将 next 升级到 16.3.5 后,生产服务器(3.5GB 内存)next build 持续被 OOM killer 杀掉(exit 137,连续 6 次尝试;swappiness 60/100、min_free_kbytes、zram 压缩 swap 均未解决,内核几乎不 swap 构建进程的匿名页)。回退 next 到 16.2.12(与 eslint-config-next 版本一致),其余依赖升级全部保留。**DB schema / migrations: 无变化**。

变更:
- **fix(deps)**: next ^16.3.5 → 16.2.12(生产 next build OOM 回退;eslint-config-next 保持 16.2.12 本就匹配)
- **chore(server)**: 生产机 sysctl swappiness 0 → 60(/etc/sysctl.conf + /etc/sysctl.d/99-qt-build.conf,修复阿里云默认 0 导致 OOM 先于 swap 触发的问题)+ zram 3G lz4 压缩 swap(zram-swap.service 持久化,min_free_kbytes=131072),缓解后续构建内存峰值
- **保留 v0.25.13 其余升级**: vitest 4.1.11 + vite 8.0.16 / mysql2 ^3.24.4 / sharp ^0.35.4 / overrides 刷新,package-lock 与 pnpm-lock 同步

### 测试

- **test**: typecheck / lint 全绿;vitest 全量并发下仍有 5 个左右既有抖动(Windows 本地共享 dev 库导致,失败集合每次不同、单独运行全过,与本改动无关)

## v0.25.13(2026-10-25)依赖升级:next 16.3.5 / vitest 4.1.11 / vite 8

例行依赖升级,无业务功能变化。**DB schema / migrations: 无变化**。

变更:
- **chore(deps)**: next 16.2.12 → ^16.3.5;vitest 4.1.8 → 4.1.11 并显式补 vite 8.0.16 devDependency(peerOptional);mysql2 ^3.22.5 → ^3.24.4;sharp ^0.35.3 → ^0.35.4
- **chore(deps)**: overrides 刷新 —— 去掉 minimatch@5/@10 的 brace-expansion 补丁(已随版本内置),新增 baseline-browser-mapping / browserslist / fast-uri / nanoid / js-yaml / deepmerge-ts / mysql2;package-lock 与 pnpm-lock 同步刷新(CI 走 pnpm install --frozen-lockfile)
- **测试**: typecheck / lint 全绿;vitest 失败用例单独运行均通过,本地 Windows 全量并发跑共享 dev 库存在既有抖动,与本次升级无关

## v0.25.12(2026-10-21)公告已读回执 + AI 用量缓存 + 经营周报

本版新增三个功能:公告已读回执与阅读统计、AI 用量统计与结果缓存、经营周报定时推送。**DB schema 有变化:3 个迁移(1 张新表 AnnouncementRead、2 张新表 AiUsageLog/AiResponseCache、MessageType 枚举加值),新表均已含 GRANT qt_app 判重块**。

### 新增

- **feat(announcement)**: 公告已读回执 — 新增 `AnnouncementRead` 表(仿 AppReleaseRead:幂等 upsert、首次 readAt 不刷新);公告详情页 mount 静默上报 `POST /api/announcements/[id]/read`(复用 visibilityWhere 404 语义防越权探测);公告 Tab 未读公告标题红点加粗。
- **feat(announcement)**: 阅读统计 — `GET /api/announcements/[id]/reads` 返回已读名单 + 应读分母(targetRoles 空=全员,非空按角色)与未读数,仅发布人本人或 ADMIN/OPS 可查;公告卡片加「已读 N/M 人」Modal 名单。
- **feat(ai)**: 统一 AI client(`server/services/ai-client.ts`)— sha256 缓存 key(feature+model+规范化 payload)、24h TTL、`AiResponseCache` 命中直接返回、`AiUsageLog` 记录 token/耗时/成本估算/失败原因;`?force=1` 跳过缓存。合同风险 AI 分析改为薄 prompt 组装层接入。
- **feat(ai)**: `/admin/ai-usage` 用量页(OPERATION_LOG.READ,仅 ADMIN)— 汇总卡(总调用/命中率/token/估算成本 USD)+ feature/status/缓存命中/用户/时间范围过滤;风险报告 AI 摘要命中缓存时显示「缓存结果 · 生成于 …」并支持「重新生成」。
- **feat(jobs)**: 经营周报定时推送 — 每周一 09:00(cron `0 9 * * 1` + hourly run-all 兜底)给 ADMIN∪FINANCE 发站内信:上周业绩总览 + 账龄摘要 + 业绩排行 Top,附 xlsx 明细(MinIO 失败降级纯文本);`entityKey` 按 ISO 周幂等,admin 可手动 `?force` 补跑;MessageType 新增 `BUSINESS_WEEKLY_REPORT`(归 FINANCE 类别,偏好设置页可退订)。

### 测试

- **test**: typecheck / lint / vitest 全绿(128 文件,1128 用例);新增 announcement-read(6)、ai-client(13)、ai-usage(8)、weekly-business-report(7)等用例。

## v0.25.11(2026-09-20)合同完结判定收紧

### 变更

- **change(contract)**: 自动完结收紧为**双 100% 足额** — `tryAutoClose` 阈值从"总额 × 95%(env `CONTRACT_COMPLETION_INVOICE_RATIO` / 行级 `completionInvoiceRatio` 可调)"改为"开票与回款均 ≥ 总额 − 0.01 容差";两个 env 变量与行级覆盖读取一并移除(DB 列保留兼容, 无迁移)。
- **change(contract)**: **取消宽限期自动强关** — 删除 `tryAutoCloseOnOverdue`(endDate + 60 天宽限仍未结清 → CLOSED)及 `lock:overdue_skip:*` 豁免机制;过期未结清合同保持 ACTIVE, 由 hourly `contract-stale-notify` 催款提醒 + admin 手动完结兜底。
- **change(contract)**: 风险报告 expiry 建议文案去掉"N 天后自动强关"表述, 改为催收导向; `buildRiskReport` / `buildRecommendations` 移除 `graceDays` 参数。

### 说明

- 历史 `reason=overdue_terminated` 的 CLOSED 合同保持终态不受影响; 工作台/风险评分的"历史强关"统计口径保留。如需恢复某合同走 admin 重新打开(reopen 后不会再被自动强关)。
- 手动完结(admin 强制)与 reopen 行为不变; `CONTRACT_AUTO_OVERDUE_TERMINATED` 消息类型保留(PG enum + 历史消息兼容), 不再触发。

### 测试

- **test(contract)**: `contract-auto-close` 新增回归用例 — 已到期 + 开票足额 + 回款 95% → SKIPPED(收紧后 95% 不再过关)。
- **test(contract)**: 删除 `tryAutoCloseOnOverdue` 用例组(随函数移除); `risk-report` / `contract-risk` 断言适配新文案。

## v0.25.10(2026-09-20)员工档案模块检查修复

### 修复

- **fix(employee-profile)**: 向导上传头像从未落库 — `normalizeValues` 取的是 UploadFile 顶层 `id`,但 antd 把上传返回值挂在 `response` 里(同文件证书路径是对的),`avatarAttachmentId` 一直没写进档案;e2e 14.2 补头像持久化断言防回归。
- **fix(employee-profile)**: 头像/证书扫描件读权限兜底 — 向导上传这两类附件未挂 `employeeProfileId`(tmp),`canReadAttachment` 只认 `employeeProfileId`,导致档案本人/OPS 看头像 403、FINANCE 反而因 tmp 放行可读;现经 `avatarOfProfile`/`certificateAttachments` 反向关系归属档案,口径与档案附件一致(本人/ADMIN/OPS,FINANCE 拒绝),档案已存在时上传直接传 `employeeProfileId`。
- **fix(employee-profile)**: 新建档案创建移入事务 — 原 `employeeProfile.create` 在 `$transaction` 外,事务失败留下无子表/审计的空壳 profile;并发双建撞 `userId` 唯一约束被全局 P2002 兜底映射成误导性的 "编号已存在" 422,现明确 409。
- **fix(employee-profile)**: 审计 payload 携带 Prisma Decimal 导致序列化崩溃 — 第二次更新已有薪资的档案时,`before` 快照里的 Decimal 无法写入 Json 审计字段(必崩);新增 `auditSafeValue`(Decimal→number, Date→ISO),并同步修复 `updateUserWithProfile` 同隐患。
- **fix(employee-profile)**: ADMIN 可见身份证附件 — P0-5 注释写 "非 ADMIN 不返回 ID_CARD_FRONT/BACK",实现却是无条件过滤(ADMIN 也拿不到);现 ADMIN 附件列表含身份证照,非 ADMIN 仍只回 GENERAL(列表层遮蔽,下载侧 `canReadAttachment` 才是真管控)。
- **fix(employee-profile)**: 敏感字段支持清空 + 薪资 coerce 陷阱 — idCard/salary/银行卡/开户行/社保/公积金接受 `null` 显式清空;修复 salary 传 `""`/`null` 被 `z.coerce.number()` 吞成 0 的问题(union 按 `""`→undefined、null→null、数字→写入 顺序匹配);向导侧同步转换(idCard `""`→null,salary 保留 null),非敏感可选字符串字段(地址/岗位等)维持 null 拒绝的原契约。
- **fix(employee-profile)**: 身份证应用层查重 — 随机 IV 加密使密文永不重复,`idCard @unique` 形同虚设;现保存前解密比对全员档案(排除自身),重复 → 422。
- **fix(employee-profile)**: 409 预检口径统一 — 预检 `actual > expected` 改为 `actual !== expected`,与事务内条件 update(WHERE updatedAt = expected)严格相等一致,消除基线"超前"(时钟偏差)时预检放行、事务却 409 的自相矛盾。

### 变更

- **change(employee-profile)**: 详情页证书卡片新增「查看扫描件」下载入口 — 原证书附件上传后全站没有任何查看路径(只写不看)。
- **change(employee-profile)**: 移除 PR1 遗留的 `EMPLOYEE_PROFILE_WRITABLE_FIELDS` 临时 allowlist — zod validator 已是字段唯一真源。
- **change(employee-profile)**: 删除 5 组从未被调用的子表 REST 端点(`/api/employee-skills|certificates|educations|work-experiences|emergency-contacts`,10 个路由文件)— 前端向导只走 `with-profile`,属死代码攻击面;service 层保留(list 被详情复用,create 等有单测覆盖)。

### 测试

- **test(employee-profile)**: `employee-profile-visibility` 新增 12 用例 — tmp 头像/证书扫描件的 OPS/本人/FINANCE/SALES 读权限、ADMIN/OPS 身份证照列表可见性;beforeAll 增加头像/证书扫描件/身份证照 fixtures。
- **test(employee-profile)**: service 测试新增 4 用例 — idCard/salary 传 null 清空落库、身份证查重(他人重复 422 / 排除自身 / 全量路径同口径);既有加密用例换用独立测试身份证号,避免并行测试文件共用 dev 库时查重互撞。
- **test(employee-profile)**: validator 测试新增 6 用例 — salary null/空串/字符串数字、idCard null、敏感字段 null、非敏感字段 null 仍拒绝。
- **test(e2e)**: 14.2 补两条断言 — 头像持久化(`img[src*='/api/files/raw/']`)与「查看扫描件」链接可见。

> **DB schema / migrations: 无变化。**

## v0.25.9(2026-09-20)完结补开/补录体验加固

### 修复

- **fix(invoice)**: force 补开发票写结构化审计 — `createInvoice` force 路径新增 `InvoiceAuditLog`(`action=FORCE_BACKFILL_CREATE`, comment=补开原因)。原先唯一的审计痕迹是 remark 里的 `[FORCE_BACKFILL]` 文本前缀, 而 remark 可被 `updateInvoice` 编辑(标记可被无意/有意抹掉), 且只能 LIKE 模糊筛查; 现审计真源落到不可变日志表, remark 标记保留为展示层冗余。
- **fix(payment)**: force 补录回款同步写 `OperationLog`(`entity=Payment`, `action=PAYMENT_FORCE_BACKFILL`, diff 含金额/合同/原因, 自动带 IP/UA/requestId), 与 `contract/reopen.ts` 同 `audit()` 基建。零 schema 变更。

### 变更

- **change(contracts)**: 合同详情页开票/回款 tab 新增入口按钮 — ACTIVE 合同显示「新建开票」「登记回款」, CLOSED 合同仅 ADMIN/FINANCE 显示「补开发票」「补录回款」, 均带 `?contractId=` 直达对应新建页。
- **change(invoices/new)**: 支持 `?contractId=` 预置(对齐回款新建页) — 预载合同并回显税率/客户抬头, 选中完结合同同样出现"完结补开"区块; 额度提示在 occupiedAmount 未知(详情接口不带)时隐藏。
- **change(invoices/new,payments/new)**: 非 ADMIN/FINANCE 角色的合同下拉不再显示已完结(CLOSED)选项, 避免选完表单才被拦; URL 直达完结合同的场景仍由警告 Alert + 服务端闸门兜底。
- **change(invoices/new,payments/new)**: 完结合同补开/补录提交前增加二次确认弹窗(重操作防误触)。

### 测试

- **test(invoice,payment)**: `invoice-create-force` / `payment-create-guard` 的 force 成功用例补审计断言(InvoiceAuditLog / OperationLog 行存在且 actor/comment 正确); payment 测试 afterAll 增加 OperationLog 清理。

> **DB schema / migrations: 无变化。**

## v0.25.8(2026-09-20)已完结合同补开发票/补录回款

### 修复

- **fix(invoice)**: 已完结(CLOSED)合同此前**完全无法补开发票** — 后端 `createInvoice` 硬校验"须 ACTIVE"且无旁路, 前端开票新建页合同下拉只查 ACTIVE 导致完结合同根本选不到。现新增与回款侧同口径的**完结补录旁路**: ADMIN/FINANCE 传 `force=true + forceReason` 即可在 CLOSED 合同补开发票; remark 自动追加 `[FORCE_BACKFILL:原因]` 审计标记; R-08 累计开票上限仍生效(force 不绕过金额校验), DRAFT 合同不在旁路白名单。
- **fix(payment)**: force 旁路角色由**仅 ADMIN 放宽为 ADMIN + FINANCE**, 与发票侧对齐 — 财务做账补录不再需要先找管理员。服务端角色闸门(防前端伪造 force) + CLOSED 白名单 + R-11/R-12 金额校验口径不变。
- **test(intelligence)**: 修复 `intelligent-enhancements` 趋势预测测试日期漂移 — `identifyTrendPattern` 的 cutoff 以真实当前时间为基准, 测试写死 `NOW=2026-08-18` 使快照在 30 天 lookback 外全部被过滤, 2026-09-17 起"能识别上升趋势"恒红; 改为动态 `new Date()`。

### 变更

- **change(invoices/new)**: 开票新建页合同下拉纳入已完结(CLOSED)合同(带"（已完结）"后缀); 选中完结合同后出现"完结补开"区块 — admin/财务必填补开原因后提交(自动带 `force`), 其余角色显示拦截提示。
- **change(payments/new)**: 回款登记页"完结补录"区块对财务角色开放(原仅 admin), 提示文案同步更新。

### 测试

- **test(invoice)**: 新增 `tests/api/invoice-create-force.test.ts`(7 用例): CLOSED 无 force 拒绝 / ADMIN+force+CLOSED 成功且 remark 带审计标记 / FINANCE+force 成功 / SALES+force 403 / 缺 forceReason 400 / DRAFT 合同拒绝 / 超 R-08 上限仍拒。
- **test(payment)**: `tests/api/payment-create-guard.test.ts` 更新: "FINANCE+force→403" 改为 "SALES+force→403", 新增 "FINANCE+force+CLOSED→成功"。

> **DB schema / migrations: 无变化。**

## v0.25.7(2026-09-09)README 重构与代码审查修复

### 修复

- **fix(code-review)**: 修复代码审查发现的 11 项风险 — `contract-billing.ts` NOT_STARTED 阈值收紧(`< TOLERANCE`, 0.01 元边界正确归 IN_PROGRESS); R-11 错误消息补充容差说明; 统一使用 `TOLERANCE` 常量。
- **fix(deploy)**: `deploy.sh` 在 `next build` 前停止旧服务释放内存, 防构建期 OOM(3.5G 内存 ECS 实证)。

### 变更

- **docs(readme)**: README 全面重构 — 新增项目概述、核心功能说明、环境配置、常见问题排查。

## v0.25.6(2026-09-07)合同/开票金额链路守卫补全

### 修复

- **fix(invoice)**: `updateInvoice` 改小金额时增加 **R-11(per-invoice 累计回款 ≤ 发票金额)** 复检守卫。原先仅复检 R-08(合同级), 降额时已 CONFIRMED/RECONCILED 的回款可能超过新发票金额, 进入"已回款 > 已开票"的不一致状态; 现以 `MONEY_TOLERANCE` (0.01 元) 为容差, 复检范围含手工 PLANNED + CONFIRMED + RECONCILED(系统预建的 `-PLANNED` 后缀 PLANNED 在同一事务内被 `updateMany` 同步改金额, 复检时排除避免与后续同步互相打架). 升额或不变时不触发.
- **fix(payment)**: `createPayment` 关联非 ISSUED 状态发票时的错误信息补充红冲场景提示(原票 RED_FLUSHED 与红冲负票均不可直接挂回款, 后者由 R-11 自然拦截).

### 变更

- **change(contract-billing)**: `getBillingStatus` / `getPaymentStatus` 的 NOT_STARTED 判定由 `invoiced <= TOLERANCE` 收紧为 `invoiced <= 0`. 此前 0.01 元开票会被判定为"未开票", 0.005 元(理论上不会由 2 位精度 DB 产生)同样误判; 现仅 0 / 负净额(red-flush 反向) 视为未开, 0.01 元起算归 IN_PROGRESS. COMPLETED 仍保留 0.01 元容差.

### 测试

- **test(invoice)**: 新增 `tests/unit/server/invoice-update-r11-guard.test.ts`(5 用例): 改大/不变不触发 R-11 复检; 降额超额拦截; 降额但容差内放行; 降额超容差拦截.
- **test(contract-billing)**: `tests/unit/lib/contract-billing.test.ts` 补 0.01 元 IN_PROGRESS 用例, 改写 0.005 元用例为 IN_PROGRESS, 负净额用例保持 NOT_STARTED.

> **DB schema / migrations: 无变化。**

## v0.25.5(2026-09-05)系统-回收站页面重做

`/admin/trash`(系统分组下回收站)按「简洁实用」重做,与消息归档/通知中心风格对齐:

### 变更

- **change(admin/trash)**: 文案全部走 i18n(`trash.*`, 新增 zh/en 键), 删除时间列统一 `DateTimeCell` 组件。
- **change(admin/trash)**: 新增工具栏 — 类型筛选 Select(全部/客户/合同/发票/回款) + 关键词搜索(名称/编号) + 刷新(前端筛选, 后端全量接口不变)。
- **change(admin/trash)**: 新增行选择 + 批量恢复(逐条调用恢复 API, 成功/失败分条提示);空状态保留「返回」入口。

> 纯前端 UI 重构:后端 `/api/admin/trash` 与权限(仅 ADMIN)不变。

## v0.25.4(2026-09-05)面包屑与实际页面匹配修复

全量比对 46 个 `(app)` 页面路由与 header 面包屑映射(`CRUMB_LABEL` / `BREADCRUMB_OVERRIDE`),修复 4 处不匹配:

### 修复

- **fix(nav)**: `/admin/messages` 面包屑由「系统管理 / 通知中心」改为「系统管理 / 消息归档」(`BREADCRUMB_OVERRIDE` 覆盖,拆段后 messages 命中通知中心键)。
- **fix(nav)**: `/contracts/workbench` 由「合同管理 / workbench」改为「合同管理 / 合同工作台」。
- **fix(nav)**: `/admin/certificates/expiring` 由「系统管理 / certificates / expiring」改为「系统管理 / 证书管理 / 到期预警」。
- **fix(nav)**: `/admin/users/[id]/edit-profile` 增加「编辑档案」段映射。

> 其余 42 个页面映射核对无误(含 3 个重定向页 `/admin` `/statistics` `/announcements`)。动态详情页(`contracts/[id]` 等)第二段显示实体 id:合同 id 即编号可读;客户/发票/回款等 UUID 详情页显示原始 id 为架构兜底(header 面包屑无实体名称来源),如需实体名可后续页面级自定义。

## v0.25.3(2026-09-05)系统-消息归档页面重做

`/admin/messages`(系统分组下消息归档)按「简洁实用」重做,与通知中心风格对齐:

### 变更

- **change(admin/messages)**: 类型列由英文枚举 Tag 改为 `StatusTag(domain=message)` 中文标签 + 语义色(与 v0.25.2 标签补全联动)。
- **change(admin/messages)**: 类型筛选下拉由英文枚举改为 `getStatusOptions("message")` 中文选项,枚举值透传后端不变。
- **change(admin/messages)**: 归档月份筛选由原生 `<input type=month>` 换为 antd `DatePicker(picker=month)`,支持清空看全部月份。
- **change(admin/messages)**: 工具栏控件统一 antd 并紧凑对齐通知中心;归档空状态文案入 i18n(`admin.messagesArchive.empty.archive`)。
- **i18n**: 新增 `admin.messagesArchive.filter.receiver` / `admin.messagesArchive.empty.archive`(zh/en)。

> 纯前端 UI 重构:API、数据模型、操作(移回收件箱/恢复/彻底删除)与权限均不变。

## v0.25.2(2026-09-05)消息类型中文标签补全

`lib/status.ts` 的 MESSAGE 映射此前只覆盖 12 个类型,对账中心、风险升级、续签提醒、联动补盲等 8 个应用层类型与 3 个已下线客户状态类型在消息列表/归档/回收站中直接回退显示英文枚举值。补齐全部 23 个类型的中文标签与语义色。

### 修复

- **fix(status)**: 新增 `RECONCILIATION_AUTO_MATCHED`(对账自动匹配)/`RECONCILIATION_SUGGESTION`(对账建议)/`RECONCILIATION_DISCREPANCY`(对账差异)/`RECONCILIATION_WEEKLY_REPORT`(对账周报)/`RISK_LEVEL_UP`(风险升级)/`CONTRACT_RENEWAL_REMIND`(续签提醒)/`LINKAGE_NO_INVOICE`(联动无发票)/`LINKAGE_INVOICE_PAYMENT_GAP`(联动票款缺口) 8 个应用层类型标签。
- **fix(status)**: 补 `CUSTOMER_STATUS_SUGGEST`/`CUSTOMER_STATUS_AUTO_APPLIED`/`CUSTOMER_STATUS_AUTO_REVERTED` 3 个已下线类型标签(历史数据在归档/回收站仍会显示)。

## v0.25.1(2026-09-05)messages 页面简洁实用重构

通知中心(/messages)消息列表部分按「简洁实用」原则简化,公告/归档/回收站与导航架构不变:

### 变更

- **change(messages)**: 删除左侧分类侧栏(6 个大按钮),分类筛选收敛为工具栏内紧凑 Select(未读计数以文本展示),布局由双栏改单列。
- **change(messages)**: 主列表删除独立「状态」列,未读改为行内红点 + 标题加粗表达,列噪减少一列。
- **change(messages)**: 移动端复用同一分类 Select,删除专用 `SelectCategoryMobile` 组件。
- **change(messages)**: PageHeader 按钮顺序调整为「全部已读 / 订阅设置 / 清除已读」,公告 Tab 仍隐藏消息专属操作。

> 纯前端 UI 重构:API、数据模型、公告组件、Tabs(含公告/归档/回收站)与 deep link 均不变。

## v0.25.0(2026-09-05)通知中心:消息与公告模块重构

把散在「消息与公告」分组下的消息中心、公告、更新日志三个入口重构成统一**通知中心**,更新日志移入「系统」分组:

- **通知中心** = 消息 + 公告 + 回收站,`/messages` 单入口,Tabs 切换。
- **公告并入通知中心**: 新增「公告」Tab,公告阅读 + 管理一体,ADMIN/OPS 可直接在 Tab 内发布/编辑/删除;普通用户看到时间线卡片(置顶优先、目标角色、生效期、内容预览),点标题进详情页。
- **更新日志移入「系统」分组**: 原「消息与公告」分组合并为「通知中心」单入口,`/releases` 挂到「系统」分组下(全员可见)。
- 旧路径 `/announcements` 保留兼容,重定向到 `/messages?tab=announcements`;公告详情页 `/announcements/[id]` 保持独立。

### 新增

- **feat(notifications)**: `components/notifications/announcement-tab.tsx` — 公告 Tab 组件(时间线卡片 + 搜索 + 分页 + 发布/编辑/删除 Modal),复用 `/api/announcements`,零后端改动。
- **feat(messages)**: `/messages` Tabs 新增「公告」,支持 `?tab=announcements` deep link。

### 变更

- **change(nav)**: 侧边栏「消息与公告」分组合并为「通知中心」单入口(icon Bell);「系统」分组新增「更新日志」(`/releases`,APP_RELEASE READ 全员可见)。面包屑 `messages` 标签改为「通知中心」。
- **change(announcements)**: `/announcements` 列表页改为重定向 `/messages?tab=announcements`(公告管理能力随 Tab 保留,权限矩阵不变)。
- **change(messages)**: 公告 Tab 下隐藏消息侧栏/搜索/批量工具与 pinned 公告卡(公告 Tab 内有完整列表)。

### 测试

- **test(e2e)**: 01-admin 全流程 + 04-ops 流程更新为访问 `/messages?tab=announcements`,OPS 校验「发布公告」按钮可见;`/announcements` 校验重定向。

## v0.24.1(2026-09-05)修复完结合同无法登记回款

合同完结(CLOSED)后收到尾款/质保金等补录场景,此前 UI 上登记回款页的合同下拉只过滤 ACTIVE,导致完结合同选不到——后端预留的 admin force 补录旁路没有入口。

### 修复

- **fix(payments)**: 登记回款页(`/payments/new`)合同下拉放开 CLOSED 合同,选项标注「已完结」;admin 选中完结合同后出现「补录原因」必填输入,提交自动携带 `force=true + forceReason` 走后端 `createPayment` force 旁路(remark 落 `[FORCE_BACKFILL]` 审计标记)。
- **fix(payments)**: 非管理员选中完结合同显示「仅管理员可补录回款」提示并拦截提交(保持后端权限边界:force 仅 ADMIN)。
- **fix(payments)**: URL 带 `?contractId=` 直达登记页时预载合同信息,完结补录提示/原因输入与手动选择走同一套逻辑。

> 说明:后端 `createPayment` 对 CLOSED 合同本就拒绝(防误操作),仅 ADMIN + force + forceReason 可旁路;本次仅补齐 UI 入口,不改后端权限与金额校验。

## v0.24.0(2026-09-04)消息归档与回收站统一重做

把消息系统当前散在三个地方的"删除/归档"概念(用户硬删、90 天自动归档、admin 业务回收站)统一成两套用户可见视图 + 一套管理视角:

- **归档** = 自动归档,数据来自 `MessageArchive` (read+90d cron); `/messages` 加 tab, `/admin/messages` 升级为跨用户视图 + 恢复到收件箱。
- **回收站** = 软删,`Message` 加 `deletedAt`; 30 天 cron hard delete; `/messages` 加 tab, `/admin/messages` 切到"回收站"模式可恢复/真删。

`MessageArchive` 保留 append-only 语义; `/admin/trash` 不动(继续管业务记录)。**DB schema 有变化**: 新增迁移 `20260904_message_recycle`。

### 新增

- **feat(messages)**: `Message.deletedAt` 软删列 + 部分索引 (仅索引已软删行, 常驻 inbox 不增加索引成本) + `receiverUserId, deletedAt` 复合索引。`qt_app` 已有表级 GRANT, 新列自动覆盖。
- **feat(messages)**: `/messages` 页面加 **归档** + **回收站** 两个 tab,独立 ProTable + 独立行操作 (移到收件箱 / 恢复 / 彻底删除) + 独立批量 bar。支持 `?tab=archive` / `?tab=recycle` deep link。
- **feat(messages)**: 归档 tab 行/批量操作"移到收件箱"调 `POST /api/messages/archive/[id]/restore` (新, owner 校验), 行为是 `create new Message row + delete MessageArchive row`, `readAt = null` 视为新送达。
- **feat(messages)**: 回收站 tab 行/批量操作 "恢复" 调 `batchMutate action:"restore"`, 保留原 `readAt` 状态; "彻底删除" 调 `batchMutate action:"purge"`, 立即 hard delete (跳过 30 天等), 二次确认。
- **feat(admin)**: `/admin/messages` 顶部 `Segmented` 切换 **归档 / 回收站** 模式, 新增列 receiverName (从 `/api/admin/messages-archive/users` 拉 User 表 name + employeeNo), 月份 / 接收人 / 类型 / q 多维过滤。
- **feat(admin)**: 归档模式行操作 "移到收件箱" 走 `POST /api/admin/messages-archive/[id]/restore` (新, admin 校验, 跨用户); 回收站模式行/批量操作 "恢复" / "彻底删除" 走 `POST /api/admin/messages-archive/batch` (新, body `{ids, mode, action}`)。
- **feat(jobs)**: `runMessageRecyclePurge` (新) 把 `Message.deletedAt < (now - N天)` 的软删行 hard delete, 批量 1000, `$transaction` 包, env `MESSAGE_RECYCLE_PURGE_DAYS` (默认 30)。挂在 `server/jobs/runner.ts` 03:00 hourly tick 内 `runMessageArchive` 之后。

### 变更

- **change(messages)**: 之前 `DELETE /api/messages/[id]` 是 `prisma.message.delete` (hard delete), 现在改为软删 (set `deletedAt = now`)。行为变化: 误删可在 30 天内从回收站恢复, 30 天后由 cron 真正清掉。审计 `MESSAGE_DELETE` → `MESSAGE_RECYCLE`。
- **change(messages)**: `POST /api/messages/read/clear` 同样改为软删, `recycled: N` 取代 `deleted: N`。
- **change(messages)**: `buildMessageWhere` 新增 `includeDeleted?: boolean` 旁路开关, inbox 路径默认加 `where.deletedAt = null` 过滤; `getUnreadCount` / `unreadSummary` 同步排除已软删。
- **change(jobs)**: `runMessageArchive` candidates query 增加 `deletedAt: null` 过滤, 跳过已软删的行 (防止归档泄露 + 与 recycle-purge 职责清晰分开)。
- **change(admin)**: `listArchivedMessages` 服务扩展支持 `mode: "archive" | "recycle"`, recycle 模式从 `Message.deletedAt != null` 查, 配合 `?deletedBefore` / `?deletedAfter` 范围过滤。
- **change(i18n)**: `messages.batch.deleteConfirmContent` 从 "将永久删除所选消息,不可恢复" 改为 "将把所选消息移入回收站, 30 天后自动清除"。

### 新增 API 端点

- `POST /api/messages/[id]/restore` — owner 恢复软删单条
- `POST /api/messages/[id]/purge` — owner 硬删单条 (跳过 30 天)
- `GET /api/messages/recycle` — 列自己已软删
- `GET /api/messages/archive` — 列自己归档
- `POST /api/messages/archive/[id]/restore` — owner 恢复自己归档到收件箱
- `POST /api/admin/messages-archive/[id]/restore` — admin 跨用户恢复 (body `{mode}`)
- `POST /api/admin/messages-archive/batch` — admin 批量恢复/硬删 (body `{ids, mode, action}`)
- `GET /api/admin/messages-archive/users` — 接收人下拉数据

修改端点:
- `GET /api/messages` 加 `?includeDeleted=true` 切换回收站视图
- `POST /api/messages/batch` action 扩为 `markRead | delete | restore | purge`
- `GET /api/admin/messages-archive` 加 `?mode=archive|recycle` (默认 archive)

### 审计

新增 `MESSAGE_RECYCLE` / `MESSAGE_RESTORE` / `MESSAGE_PURGE` / `MESSAGE_BATCH_RECYCLE` / `MESSAGE_BATCH_RESTORE` / `MESSAGE_BATCH_PURGE` / `MESSAGE_BATCH_RESTORE_ADMIN` / `MESSAGE_BATCH_PURGE_ADMIN` / `MESSAGE_ARCHIVE_RESTORE` / `MESSAGE_ARCHIVE_RESTORE_USER` / `MESSAGE_RECYCLE_PURGE`。`MESSAGE_DELETE` (单条) 已被 `MESSAGE_RECYCLE` 替代, 老 API path 仍兼容。

### 测试

- typecheck / lint / vitest 全绿: 122 文件 / 1062 用例 (新增 34 例)。
- `tests/api/messages-recycle.test.ts` (16 例): 软删 / 恢复 / 硬删 / 批量 / 越权 / recycle 列表 / archive 列表 / 用户恢复归档。
- `tests/api/messages-archive-user.test.ts` (4 例): 用户侧归档接口契约。
- `tests/api/admin-messages-archive.test.ts` (11 例): mode 切换 / admin 恢复归档 / admin 恢复回收站 / admin 硬删 / 非 admin 403。
- `tests/jobs/message-recycle-purge.test.ts` (4 例): 30 天阈值 / 边界 / batch 1000 / 事务。
- `tests/unit/server/message.test.ts` 改 5 例: 软删/clearReadMessages 行为变更。
- `tests/api/messages-v2-routes.test.ts` 增 3 例: `?includeDeleted` 三态契约 (对齐 v0.22.1 的 zod 三态修复)。

### 文档

- **docs**: 新增 `docs/DESIGN-messages-archive-recycle.md` (§ 0-12, 12 节, 完整覆盖动机/数据模型/服务层/Jobs/API/UI/i18n/审计/测试/部署/兼容性/未做项)。
- **i18n**: 中英两套, 新增 ~30 个 key (`messages.tab.{archive,recycle}` / `messages.action.{moveToRecycle,moveToInbox,restore,purge}` / `messages.recycle.*` / `messages.toast.*` / `messages.batch.*` / `messages.drawer.{viewArchive,viewRecycle}` / `admin.messagesArchive.{mode,action,batch,column,filter,confirm,empty}.*`)。

### 部署

- 标准 `npm version minor` + `scripts/prod/deploy.sh`;新迁移幂等 (`ALTER TABLE ... ADD COLUMN` 在 Prisma 7 自动 IF NOT EXISTS)。
- 回滚: `scripts/prod/rollback.sh` 回代码 (DB 列保留, 所有读路径都通过 `buildMessageWhere` 过滤, 不影响功能)。
- env (可选): `MESSAGE_RECYCLE_PURGE_DAYS` 默认 30, 紧急情况下调成 0 跑一次 cron 立即清空。

## v0.23.0(2026-09-03)合同/开票/回款状态机实务闭环

完善三大状态机的实务流转,补齐此前"走不通"的业务路径。**DB schema / migrations: 无变化**(全部在既有状态集内流转,不新增状态值)。

### 新增

- **feat(invoice)**：新增 `withdraw` 撤回(`PENDING_FINANCE → DRAFT`)。提交后发现填错、财务尚未处理前,申请人(限本人合同行级权限)/管理员可取回修改;财务已处理则不可撤回,走驳回。审计 `INVOICE_WITHDRAW`。
- **feat(invoice)**：新增 `resubmit` 重提(`REJECTED → PENDING_FINANCE`)。被驳回后业务修改正确可再次提交,precondition 复检 R-08(累计开票 ≤ 合同总额)且**显式计入本票金额**(`includeSelf`),堵住"两张驳回票先后重提叠加超限"的漏洞。审计 `INVOICE_RESUBMIT`。
- **feat(invoice)**：非 admin 允许编辑 `REJECTED` 发票(此前仅 DRAFT),支撑"驳回→修改→重提"闭环;状态门控原子化更新为 `status IN (DRAFT, REJECTED)`。
- **feat(payment)**：新增 `return` 退回重录(`CONFIRMED → PLANNED`)。财务确认后发现金额/流水号/到账日录错,可退回业务重录;与 `refund` 区分——**不产生资金流**,退回后保持 PLANNED 可重新确认或取消。必填退回原因,审计 `PAYMENT_RETURN`。

### 修复

- **fix(statemachine)**：修复 `publishContract` / `closeContract` / `paymentAction` / `createPayment` / `invoiceAction` 中 `flushPendingKicks()` 写在 `return prisma.$transaction(...)` 之后导致**永不执行**的真实时通知缺陷(此前依赖 5s scheduler 兜底),改为事务 commit 后 `.then()` flush。

### 测试

- **test(invoice)**：`tests/api/invoice-withdraw-resubmit.test.ts` 9 例(撤回 / 越权 / 终态不可撤 / 无权限角色、重提成功 / 重提超限 includeSelf 复检 / 无超限通过 / DRAFT 不可重提、REJECTED 可编辑)。
- **test(payment)**：`tests/api/payment-return.test.ts` 5 例(退回成功 / 必填原因 / 非 CONFIRMED 不可退 / SALES 越权 / 退回后可重新确认)。
- typecheck / lint / vitest 全绿:119 文件 / 1028 用例(新增 14 例)。

### 文档

- **docs**：USER_MANUAL 发票 §8.4 / 回款 §9.1/§9.4 补齐撤回、重提、退回重录流程;DESIGN-v3 §5.3/§5.4 补实现增量说明。


## v0.22.2(2026-09-03)messages-v2-routes typecheck 修复

拉取 v0.22.1 后新增的 `tests/api/messages-v2-routes.test.ts` 在 `noUncheckedIndexedAccess` 下报 3 处 TS2532（`listCalls[0]` 被判 possibly undefined），阻塞 `npm run typecheck`。**DB schema / migrations: 无变化。**

### 修复

- **fix(test)**：`tests/api/messages-v2-routes.test.ts` 3 处 `listCalls[0].unread` 改为 `listCalls[0]!.unread`（行内已有 `toHaveLength(1)` 保证索引存在，非空断言不改断言语义）。

### 不变

- 部署方式、API 形状、Service 接口、DB schema 均不变。直接 `npm version patch` 上 v0.22.2，无迁移。

### 测试

- typecheck / lint / vitest 全绿：117 文件 / 1014 用例。

## v0.22.1(2026-09-03)消息中心「全部」tab / 抽屉空白 hotfix

v0.22.0 上线后收到一个紧急反馈:消息中心「全部」选项卡和 Dashboard 消息抽屉都不显示内容。

### 修复

- **fix(messages)**:`GET /api/messages` 的 zod schema 把缺失的 `?unread` 参数从 `undefined` 折叠成 `false`,导致 `buildMessageWhere` 错误地加上 `readAt: { not: null }` 过滤 = 只显示已读消息。Admin 账号 1211 条全部未读 / 0 条已读,所以列表为空。修复:transform 区分三态(`true` / `false` / `undefined`),对齐「无参=全部」的契约。`server/services/message.ts` 的 `buildMessageWhere` 语义保持不变。
- **test(messages)**:`tests/api/messages-v2-routes.test.ts` 加 3 个 zod lock 用例,显式断言 `?unread` 缺失 → `undefined`、`?unread=true` → `true`、`?unread=false` → `false`,防止回退。

### 不变

- 部署方式、API 形状、Service 接口、DB schema 均不变。直接 `npm version patch` 上 v0.22.1,无迁移。

## v0.22.0(2026-09-03)消息中心前后端重做

消息中心 v2 重构：把 20+ `MessageType` 拆到 6 个业务分类（合同/财务/对账/证书/系统/历史），列表支持类型/关键词/日期多维筛选 + 批量操作 + 游标分页，新增用户订阅偏好 + 实时 `message:new` 推送 + 后台按类未读汇总。**DB schema 有变化：新增 `MessagePreference` 表。**

详见 [docs/superpowers/specs/2026-10-27-messages-v2-design.md](docs/superpowers/specs/2026-10-27-messages-v2-design.md)。

### 新增

- **feat(messages)**：新增 `MessagePreference(userId, type, enabled)` 表，缺省即视为 enabled=true；用户可逐类型退订，迁移 `20260903_message_preference`。
- **feat(messages)**：新增 `GET /api/messages/unread-summary`，按 category 返回未读分布，供侧边栏 badge。
- **feat(messages)**：新增 `POST /api/messages/batch`，body `{ ids, action: 'markRead' | 'delete' }`，上限 200；审计 `MESSAGE_BATCH_READ` / `MESSAGE_BATCH_DELETE`。
- **feat(messages)**：新增 `GET /api/messages/preferences` 与 `PUT /api/messages/preferences`，支持逐类型开关；审计 `MESSAGE_PREFERENCE_UPDATE`。
- **feat(realtime)**：SSE 协议升级，新增 `message:new` 事件携带完整 row payload；前端收到后直接 prepend 到列表顶部、unread badge +1，不再走 fetch。`kick` 事件保留作为兜底。
- **feat(events)**：把 20+ inline switch 拆到 `server/events/builder-registry.ts` 注册表，新增 `FALLBACK_BUILDER_FACTORY` 兜底未知 type；`bus.emit` 写入前过滤用户退订类型。

### 增强

- **enh(messages)**：`GET /api/messages` 新增 `cursor`（base64 游标分页）/ `types` / `categories` / `q`（title+content 模糊匹配）/ `from` / `to`（ISO 8601 createdAt 范围）参数；返回 `nextCursor` + `unreadCount`。
- **enh(messages)**：`POST /api/messages/mark-all-read` 与 `POST /api/messages/read/clear` 接受 scope body（types/categories/q/from/to），限定操作范围；空 body 时与旧行为一致（全部）。
- **enh(messages)**：`GET /api/admin/messages-archive` 新增 `types` / `q` 过滤；归档页 UI 升级。
- **enh(ui)**：`/messages` 页面重做：左侧分类 sidebar（全部/合同/财务/对账/证书/系统）+ 顶部 toolbar（搜索/日期）+ 行勾选批量操作 bar + 订阅设置 Drawer。
- **enh(ui)**：Dashboard 抽屉接入 `message:new` 事件实时 prepend；`useMessageStream` 共享 SSE，新增 `onNewMessage` listener。
- **enh(i18n)**：新增 30+ 中英 `messages.*` 文案键（category / toolbar / batch / preferences）。

### 重构

- **refactor(events)**：`bus.ts` 不再内联渲染 switch，全部走 `builder-registry.ts`。
- **refactor(services)**：`buildMessageWhere` 共享 where 构造器，list/markAllRead/clearRead/batchMutate 复用。

### 测试

- **test(messages)**：新增 `tests/api/messages-v2-routes.test.ts`（8 用例）：unread-summary / batch / preferences 路由的登录/未登录/body 校验。
- **test(messages)**：新增 `tests/unit/lib/message-categories.test.ts`（11 用例）：categoryOf / isSubscribable / isMessageCategory。
- **test(messages)**：更新 `tests/unit/server/events-bus.test.ts` 的 prisma mock，加入 `messagePreference.findMany` stub。

## v0.21.14(2026-09-03)消息路由锁定 + 账龄测试隔离 + 前端错误透传

v0.21.13 代码审查发现 4 项问题:账龄数据质量测试 fixture 泄漏、消息路由缺少锁定测试、抽屉/页面 fetch 错误静默、README 版本漂移。本次逐一修复。**DB schema 无变化。**

### 修复
- **fix(messages)**: dashboard-shell 标记已读补 else 分支 + 两处 fetch 包裹 try/catch,错误时弹 `actionFailed` 提示; `lib/i18n` 新增 `messages.toast.actionFailed`(中/英)。

### 测试
- **test(messages)**: 新增 `tests/api/messages-read-clear.test.ts`,锁定 `POST /api/messages/read/clear` 和 `POST /api/messages/mark-all-read`——静态 import 路由文件(删则编译失败),覆盖已登录 200 + 未登录 401。
- **test(aging)**: `tests/api/aging-data-quality.test.ts` S3(byCustomer 维度)改用独立 `testCustomer2Id`,消除与 S1/S2 共享 `testCustomerId` 导致的 fixture 泄漏。

### 文档
- **docs(readme)**: 同步 badge 与版本行至 v0.21.13。

## v0.21.13(2026-09-03)消息中心「清空已读」按钮修复

顶栏消息中心抽屉与 `/messages` 页的「清空已读」按钮此前点击无反应——前端调用 `POST /api/messages/read/clear`,但该 API 路由从未提交(服务层 `clearReadMessages`、UI、i18n 均已存在),请求 404 后静默失败。**DB schema 无变化。**

### 修复
- **fix(messages)**:新增 `app/api/messages/read/clear/route.ts`(POST;鉴权 + 仅删当前用户已读消息 + `MESSAGE_CLEAR_READ` 审计),与 `mark-all-read` 路由同构;抽屉「清空已读」失败时弹错误提示,不再静默无响应。

## v0.21.12(2026-09-02)统计分析新增异常数据

统计分析下新增「异常数据」台账页，把发票数据质量问题（占位发票号、内部无票收据、异常账龄日期、历史重复编号）从治理后台变成可视化报表。**DB schema 无变化。**

### 新增
- **feat(statistics)**：新增 `GET /api/statistics/invoice-data-quality`，按问题类型/状态/关键词/分页返回异常台账，并聚合待处理记录、去重发票数、问题发票金额。
- **feat(statistics)**：统计分析菜单新增「异常数据」页面 `/statistics/data-quality`，支持待处理/已处理切换、类型与关键词筛选、发票号下钻。

### 测试
- 新增 `tests/api/invoice-data-quality.test.ts`，覆盖 summary 去重口径、类型/状态/关键词过滤。

## v0.21.11(2026-09-02)账龄异常日期回填脚本

新增旧 FineUI 发票日期回填脚本，按发票号迁移顺序精确匹配，金额不一致或源日期缺失时跳过，只修正 `INVALID_AGING_DATE` 对应的历史异常日期。**DB schema 无变化。**

### 新增
- **feat(data-quality)**：新增 `scripts/data-quality/backfill-invoice-dq-dates.ts`，支持 `--dry-run` / `--apply`。

## v0.21.10(2026-09-02)应收账龄数据质量隔离

新增发票级数据质量问题表和分类脚本，把 `00000000` 占位发票号、无需发票、异常账龄日期等历史脏数据从应收账龄主口径隔离，避免 90+ 被异常数据抬高。**DB schema 有变化：新增 `InvoiceDataQualityIssue`，`AgingSnapshot` 增加数据质量隔离字段。**

### 新增
- **feat(aging)**：新增 `InvoiceDataQualityIssue` 表，记录 `PENDING_INVOICE_NO / NO_INVOICE_REQUIRED / INVALID_AGING_DATE / DUPLICATE_INVOICE_NO` 四类问题，支持 `OPEN / RESOLVED` 状态。
- **feat(aging)**：新增 `scripts/data-quality/classify-invoice-dq.ts`，支持 `--dry-run` / `--apply` 幂等打标。
- **feat(statistics)**：`getInvoiceAging`、`getAgingByCustomer/Owner`、账龄趋势和 `AgingSnapshot` 统一排除 OPEN 的隔离问题，同时返回 `dataQualityExcluded` 金额和发票数。
- **feat(dunning)**：智能催款建议同步排除被隔离的问题发票。

### 测试
- 新增 `tests/api/aging-data-quality.test.ts`，覆盖 OPEN 隔离、RESOLVED 恢复、客户维度隔离。

## v0.21.9(2026-09-01)业绩排行导出口径统一(PDF 三维度 + xlsx 明细 sheet)

业绩排行页导出全面切换到统一排行口径,解决「PDF 固定 signer 口径与页面维度不一致」「xlsx 新旧两套实现并存」两个问题。**DB schema 无变化**。

### 新增
- **feat(statistics)**:xlsx 导出 `type=performance` 新增 Sheet 2「业务明细」——合同级明细按排行维度分组 (owner/signer → 员工, region → 区域),组末小计 + 末行总计,超 `exportMaxRows()` 截断并在总计行如实标注;数据源 `getPerformanceContractDetail` 与各维度排行同口径 (owner/region 排除 legacy 零额合同, signer 沿用 `getSignerSummary` 历史口径不排除)
- **feat(statistics)**:新增 `GET /api/statistics/performance/pdf?dimension=&preset=&from=&to=` 业绩排行打印页 (浏览器「另存为 PDF」)——支持 owner/signer/region 三维度 + preset 快捷区间,排行表含总计行,明细表分组小计/总计与 xlsx 同款;region 维度下页面「导出 PDF」按钮不再隐藏

### 移除
- **refactor(statistics)**:删除旧打印端点 `/api/statistics/employee-performance/pdf` (固定 signer 口径,与页面维度不一致时出数对不上) 及 xlsx 导出 `type=employee-performance` 分支 (`buildEmployeePerformanceXlsx`,页面早已无入口);抽屉明细端点 `employee-performance/detail` 与 `by-signer` 保留不动

### 测试
- **test(statistics)**:`tests/api/statistics-performance.test.ts` 新增 `getPerformanceContractDetail` 3 例 (三维度分组 + legacy 零额口径) 与 PDF 路由 4 例 (owner/region 表头、非法 dimension 400、SALES 无 EXPORT 403)

## v0.21.8(2026-08-27)自然语言搜索 + 智能催款接线(Phase 5 落地第一批)

把 v0.21.6 引入的六个智能化服务模块中的两个接上真实入口,其余四个仍无调用方(见文末备注)。**DB schema 无变化**。

### 新增
- **feat(search)**:全局搜索框接入自然语言检索——"找去年Q3的合同""本月大额合同"等查询自动解析 时间/金额/状态/类别 条件并按类别收窄查库,下拉顶部回显已识别条件("智能筛选: 本月 · 大额 · 合同");无结构化条件的查询行为与原来完全一致
- **feat(aging)**:账龄分析页新增「催款建议」Tab——按合同聚合逾期发票,结合客户付款习惯(按时率/平均延迟/偏好付款方式/催收响应率)生成紧急度排序的催款建议;话术 Popover 一键复制,「记录催收」一键打开催收 Drawer
- **feat(api)**:新增 `GET /api/statistics/aging/collection-advice`(DUNNING.READ 鉴权;SALES/EXPERT 行级隔离与账龄页同口径);数据组装层 `server/services/collection-advice.ts`,口径与 `getInvoiceAging(basis=due)` 一致

### 修复(Phase 5 模块潜伏 bug,接线时暴露)
- **fix(nlp)**:`natural-language-search.ts` Payment where 误用不存在的 `customerName` 列 → 改走 `customer.name` 关系(此前一旦带关键词查回款必 Prisma 报错)
- **fix(nlp)**:合同时间条件由"合同完整落在区间内"(startDate≥from AND endDate≤to)改为"startDate 落在区间内",跨季长合同不再全部漏掉
- **fix(nlp)**:新增 `extractResidualKeyword`——剥离已识别的 时间/金额/状态/类别词与语气词后的残余才作 ILIKE 关键词(旧 `keywords` 按空白切分,"找去年Q3的合同"会整串进 where 必零命中);残余关键词经 LIKE 通配符转义;"的"只在紧贴类别词或 token 开头时剥离,不误伤"美的集团"类品牌名
- **fix(search)**:NL 命中时下拉隐藏"查看全部"并禁用 Enter 跳列表页(列表页只认 keyword,不认结构化条件,跳转会口径不一致)

### 测试
- **test(nlp)**:新增 `tests/unit/server/nl-search.test.ts`(10 例纯函数:残余关键词提取、计划生成、类别收窄、状态词不串域、通配符转义)
- **test(api)**:`tests/api/search.test.ts` 新增 2 例 NL 集成;新增 `tests/api/collection-advice.test.ts`(4 例:合同聚合/已付清·未到期·DRAFT 排除/SALES 行级隔离/权限收窄 403),DB 不可达自动 skip
- typecheck 0 errors / lint 0 warnings / vitest 969 通过(4 例失败为本地 .env 数据库凭证失效的既有 DB 测试,与本次改动无关)

### 备注
- `smart-collection` 话术规则消费的付款方式取值(snake_case)与 `Payment.method` 的 DB 值(BANK_TRANSFER 等)不一致,组装层 `collection-advice.ts#normalizeMethod` 负责归一化
- Phase 5 其余模块状态:`risk-score-enhanced` 有路由 `/api/contracts/[id]/risk/enhanced` 但无前端调用;`risk-trend-prediction` / `ai-report-generation` / `personalized-recommendations` 仍无任何调用方

## v0.21.7(2026-08-21)智能化增强模块修复

修复 v0.21.6 引入的六个 Phase 5 智能服务模块的质量问题，并接入首个调用方。**DB schema 无变化**。

### 修复
- **fix(risk)**：`risk-score-enhanced.ts` 移除 `Math.random()`，行业风险评分改为确定性映射（LOW=20 / MEDIUM=50 / HIGH=85），保证同输入同输出、可审计、可测试
- **fix(risk)**：统一增强版权重与文档一致——新维度 5%+5%+3%=13%，原五维度等比例压缩为 87%
- **refactor(risk)**：`risk-score-enhanced.ts` 复用 `risk-score.ts#computeRiskScore`，消除约 100 行重复逻辑
- **fix(collection)**：`smart-collection.ts` 正确返回 `contractNo`（不再误传 `contractId`）
- **fix(ai)**：`smart-collection.ts` / `ai-report-generation.ts` 未配置 `DEEPSEEK_API_KEY` 时明确抛 503，不再伪装成本地生成
- **fix(nlp)**：`natural-language-search.ts#toSearchParams` 按 category（contract/customer/invoice/payment）返回对应模型的 where 条件
- **fix(prediction)**：`risk-trend-prediction.ts` 增加输入校验（非法日期、越界分数、负 lookback/daysAhead 等回退到安全默认值）
- **fix(recommendation)**：`personalized-recommendations.ts` 根据 `workingHours` 计算 `avgResponseTime`，并移除 `dueDate` 非空断言

### 接入
- **feat(api)**：新增 `GET /api/contracts/[id]/risk/enhanced`，暴露 Phase 5 增强风险评分，供详情页后续接入

### 测试
- **test(intelligent)**：新增 `tests/unit/server/intelligent-enhancements.test.ts`（21 例），覆盖增强评分确定性、权重、催款 `contractNo`、趋势校验、自然语言分类 where、个性化工作时长、LLM 未配置报错
- typecheck / lint / vitest 全绿（110 文件，960 用例）

## v0.21.6(2026-08-21)智能化增强模块

新增六个智能化服务模块，覆盖风险预测增强与用户体验优化。**DB schema 无变化**。

### 风险预测增强
- **feat(risk)**：增强版风险评分引擎 (`risk-score-enhanced.ts`)，在原五维度基础上新增三个维度：行业风险（基于行业违约率）、历史逾期率（客户历史逾期比例）、季节性因素（淡旺季影响），权重从 100% 调整为 87% + 13% 新维度
- **feat(risk)**：智能催款建议系统 (`smart-collection.ts`)，基于客户付款习惯生成个性化话术，分析付款行为模式，智能计算催款紧急度（LOW/MEDIUM/HIGH/CRITICAL），提供最优催款时机建议
- **feat(risk)**：风险趋势预测服务 (`risk-trend-prediction.ts`)，基于历史快照预测未来 7/14/30 天风险走势，识别趋势模式（上升/下降/平稳/波动），生成趋势分析报告

### 用户体验优化
- **feat(search)**：自然语言搜索服务 (`natural-language-search.ts`)，支持自然语言查询（如"找去年Q3的合同"），解析时间范围、金额范围、状态等条件
- **feat(report)**：AI 业务分析报表服务 (`ai-report-generation.ts`)，基于业务数据生成自然语言分析摘要，识别关键趋势和异常，提供可视化建议
- **feat(recommendation)**：个性化推荐服务 (`personalized-recommendations.ts`)，分析用户工作模式，智能排序待办优先级，生成个性化提醒

- **测试**:typecheck / lint 全绿

## v0.21.5(2026-08-19)主线整合：远端 v0.21.x + 合同深化路线图

并行开发汇合：远端 v0.21.0-v0.21.4（操作日志体验、框架加宽、详情页概览收敛）与合同深化路线图 v0.20.3-v0.20.8（工作台/风险引擎/续签/联动补盲/风险报告/移动端/DeepSeek AI）合并为一条主线。**注：因并行开发，历史中同时存在两个 v0.20.3（本线"个人合同工作台"与远线"对账修复"），git tag 与 CHANGELOG 均按实际发生保留；此后版本号回到单一递增序列**。

整合要点:
- **详情页概览**:采用远端一行三卡 StatGrid（进度条内建于卡片）+ 保留路线图的预警 Alert（超期未开票/开票-回款偏差）、续签链「续签自/至」链接、「风险分析」区块——双方设计语义兼容，无功能丢失
- **schema**:`MessageType` 取双方枚举并集（`RECONCILIATION_*` 4 值 + `RISK_LEVEL_UP`/`CONTRACT_RENEWAL_REMIND`/`LINKAGE_NO_INVOICE`/`LINKAGE_INVOICE_PAYMENT_GAP` 4 值）
- **fix(migrate)**:`scripts/shared/migrate-deploy.sh` 扩展第二个 fresh-DB 重放雷区处理——`20260817_reconciliation_fixes` 文件名排序先于 `20260820_bank_reconciliation` 建表迁移，全新库重放必报 42P01（relation "BankTransaction" does not exist）；按 20260630 既有模式自动处理（幂等 enum DDL → `migrate resolve --applied` → 续跑建表 → 幂等补列），scratch 库完整重放验证 56 迁移全过。**此问题在远线 v0.21.x 上 CI fresh replay 必现，本修复随整合生效**
- **测试**:typecheck / lint 全绿；vitest 939 用例全绿（双方测试合集）

## v0.21.4(2026-08-19)合同详情页概览金额改用 ¥ 千分位格式

**DB schema 无变化**。

变更:
- **feat(contract)**：概览三卡（合同总额 / 已开票 / 已回款）金额从 "X.X 万" 改为 `formatCurrency` 的 ¥ 千分位两位小数格式（如 ¥2,000.00)，与详细信息 tab 的 `CurrencyCell` 口径一致；删除 `fmtWan` 辅助函数
- **测试**:typecheck / lint / vitest 全绿（100 文件，829 用例）

## v0.21.3(2026-08-19)合同详情页概览收敛

合同详情页「概览」tab 从 4 个堆叠区块收敛为一行三卡，消除重复信息。**DB schema 无变化**。

变更:
- **feat(contract)**：概览合并为一个 `StatGrid columns=3`——合同总额（description 带开票/回款计数）、已开票、已回款；后两张卡底部带占合同总额百分比的细进度条（除零保护）,description 内嵌状态 Tag（沿用 COMPLETED→success / IN_PROGRESS→processing 配色）
- **feat(contract)**：删除与统计卡数字完全重复的「开票状态 / 回款状态」独立卡片，以及开票数/回款数计数卡（tab 标签已带计数）
- **fix(contract)**:PageHeader 副标题过期文案修正——原列了不存在的「项目」tab，改为真实 7 个 tab（概览/详细信息/交付物/开票/回款/操作记录/附件）
- **测试**:typecheck / lint / vitest 全绿（100 文件，829 用例）

## v0.21.2(2026-08-19)操作日志时间段选择与查询再优化

操作日志的时间交互收敛进搜索表单：RangePicker 内置预设取代头部快捷按钮；列表补列头排序；keyword 搜索扩展到对象可读名。**DB schema 无变化**。

变更:
- **feat(operation-log)**:时间范围 RangePicker 内置 10 个预设（近 1 小时 / 近 24 小时 / 今天 / 昨天 / 近 7 天 / 近 30 天 / 本周（周一起算，手动计算不依赖 dayjs locale)/ 本月 / 上月 / 本年），移除头部快捷按钮；预设 value 用函数形式，点击时才取当前时间，长开页面不会拿到过期区间
- **feat(operation-log)**：时间（默认倒序）/ 动作 / 对象列头排序，后端 `sortBy`/`sortOrder` 白名单 + id 同向兜底保证分页稳定；操作人列不支持排序（actorId 无关联表，按 id 排序无意义）
- **feat(operation-log)**:`keyword` 除 对象ID / 请求路径 / 请求ID / 失败原因 外，新增命中对象可读名（合同号 / 合同标题 / 客户编号 / 客户名 / 发票号 / 回款号 / 用户名 / 工号，每类实体 id 上限 200 防 in 列表过大）;CSV 导出走同一查询自动生效
- **测试**:`operation-log-where.test.ts` 补 `buildOperationLogOrderBy` 3 例（缺省 / 白名单 / 非法值回退）;`tests/api/operation-logs.test.ts` 补 keyword 命中客户可读名、action asc/desc 排序与缺省 at desc 2 例；typecheck / lint / vitest 全绿（100 文件，829 用例）

## v0.21.1(2026-08-19)框架内容页宽度提高 15%

桌面端框架内容区最大宽度由 1280px 提高到 1472px(+15%),移动端逻辑不变(仍放开限制铺到 100%)。**DB schema 无变化**。

变更:
- **feat(layout)**:`components/page.tsx` 的 `Page` 组件桌面端 `maxWidth` 1280 → 1472,所有使用该组件的业务页面统一生效
- **测试**:typecheck / lint / vitest 全绿(100 文件,824 用例)

## v0.20.3(2026-08-17)对账中心与开票/回款规则对齐修复

## v0.21.0(2026-08-19)操作日志前后端体验优化

操作日志模块整体升级：列表行内直接展示关联对象可读名并可跳转详情、过滤候选值改为日志中真实出现过的数据、新增关键字模糊搜索，并修复搜索区时间范围过滤长期不生效的 bug。**DB schema 有变化：新增迁移 `20260822_operation_log_action_index`（`OperationLog(action)` 索引，无新表无需 GRANT）**。

变更:
- **fix(operation-log)**:列表搜索区"时间范围"过滤长期不生效——列 transform 返回 `from/to` 而 request 读的是 `atRange`,条件被静默丢弃；现统一由 request 读 `from/to`,快速区间按钮改用 dayjs 对象回填表单
- **feat(operation-log)**:列表行内展示关联对象可读名（合同号+标题 / 客户编号+名称 / 发票号 / 回款号 / 用户）,批量分组查询避免 N+1;有详情页的对象可直接点击跳转
- **feat(operation-log)**:新增 `GET /api/operation-logs/meta`——返回日志里真实出现过的 entity / action / actor,前端"对象 / 动作 / 操作人"过滤从硬编码候选改为动态下拉(可搜索),操作人不再要求手填用户 ID
- **feat(operation-log)**:新增 `keyword` 模糊过滤(不区分大小写),一条关键字同时匹配 对象ID / 请求路径 / 请求ID / 失败原因
- **feat(operation-log)**:失败行"失败"标签悬停显示失败原因;详情抽屉 diff 字段名带中文映射(状态/金额/合同编号等 50+ 高频字段,未命中回退原名);请求 ID / IP / 对象 ID 一键复制
- **feat(operation-log)**:CSV 导出自动翻页(上限 1000 行,带进度提示),导出内容补 对象可读名 / 失败原因两列
- **refactor(operation-log)**:列表/详情逻辑下沉到 `server/services/operation-log.ts`(薄路由+可测 service),回款详情可读名从内部 id 改为 paymentNo
- **perf(operation-log)**:`OperationLog(action)` 补索引,动作过滤不再全表扫描
- **测试**:新增 `tests/unit/server/operation-log-where.test.ts`(where 构建纯函数 6 例)与 `tests/api/operation-logs.test.ts`(真实 DB:权限 403 / keyword 命中 path+errorMessage+entityId / entityDisplay 解析 / meta 动态候选 / detail 404,5 例);typecheck / lint / vitest 全绿(100 文件,824 用例);dev 冒烟 meta/list/detail 401、页面 307 正常


对账中心上线后做动态走查（真实 DB 跑 service 全链路），发现并修复一批与回款/开票模块的耦合缺口：对账通知因 PG enum 缺值全部静默丢失、对账确认绕过回款确认的金额校验与到账通知、`RECONCILED` 状态无人驱动、手动匹配不回写流水号、消息中心通知点击无跳转。**DB schema 有变化：新增迁移 `20260817_reconciliation_fixes`（`MessageType` 补 4 个 `RECONCILIATION_*` 枚举值 + `BankTransaction.paymentPrevStatus` 列）**。

变更:
- **fix(messages)**:MessageType PG enum 补 `RECONCILIATION_AUTO_MATCHED`/`SUGGESTION`/`DISCREPANCY`/`WEEKLY_REPORT`——v0.20.0 误判"生产 qt_app 非 enum owner"而只注册应用层枚举，但 `Message.type` 列仍是原生 enum，Prisma 写库被拒且被 service try/catch 吞掉，对账通知全部静默丢失；迁移以 `MIGRATION_DATABASE_URL`（qitai，DB owner）执行，与 20260701/20260702/20260724 三个历史 ALTER TYPE 迁移同路径
- **fix(reconciliation)**:`confirmMatch`/`manualMatch` 重构为共享 writeback，与回款模块 confirm 同规则——R-10 流水号唯一（409）/ R-11 累计≤发票金额 / R-12 累计≤合同总额（PLANNED 新入账时校验）+ advisory lock + 合同/发票行锁；此前对账确认直接 `payment.update` 绕过全部校验，超额回款可确认入账
- **fix(reconciliation)**:对账确认终态改为 `RECONCILED`（记 `reconcileUserId`/`reconciledAt`），对账中心成为"对账"动作的实际驱动者；PLANNED→RECONCILED 补发 `PAYMENT_RECEIVED` 到账通知（合同 owner/登记人/管理员），已 CONFIRMED 的不重复发
- **fix(reconciliation)**:`manualMatch` 与 `confirmMatch` 写回对称——回写 `bankRefNo`、推进状态、金额不一致同样记 `AMOUNT_MISMATCH` 差异
- **fix(reconciliation)**:`unmatch` 用新增 `paymentPrevStatus` 列精确回滚（PLANNED/CONFIRMED 各归各位并清对账人/对账时间），修复前的旧数据退化到原启发式（bankRefNo+receivedAt 签名）
- **feat(messages)**:补发 `RECONCILIATION_SUGGESTION`（建议匹配）与 `RECONCILIATION_DISCREPANCY`（差异提醒）通知；差异通知链接指向关联流水
- **fix(messages)**:消息链接 `kind=reconciliation` 接入 `MESSAGE_LINK_PATH`，新增 `/payments/reconciliation/[id]` 重定向到列表页 `?txId=` 并自动打开详情抽屉——此前通知点击无跳转
- **测试**:一致性测试移除对账类型豁免（4 个类型纳入 PG enum 校验 + 落库 smoke）；新增 7 个回归用例（R-10/R-11/R-12 拦截、RECONCILED 终态与 receivedAt 语义、PAYMENT_RECEIVED 发送与去重、差异通知、终态回款拒绝匹配、CONFIRMED 精确回滚）;typecheck / lint / vitest 全绿（98 文件，813 用例）；生产 build 通过；真实 DB 动态复验 7 项全过（自动匹配通知落库 / R-11 拦截 / 到账通知 / RECONCILED 终态 / unmatch 回滚 / manualMatch 对称 / 链接生成）

## v0.20.8(2026-08-19)DeepSeek 合同风险 AI 分析（Phase 4b）

风险报告接入 DeepSeek LLM：详情页与工作台抽屉的「AI 分析」区一键生成自然语言风险摘要与跟进话术，出域数据最小化（仅合同号/客户名/金额/评分，不含个人敏感字段），key 走 `lib/env.ts` 校验仅服务端可见。**DB schema / migrations: 无变化**。

变更:
- **feat(ai)**:`server/services/contract-ai.ts` — DeepSeek chat/completions 封装（OpenAI 兼容）；结构化 prompt 要求 `json_object` 输出并稳健解析（容忍 markdown 包裹/首尾杂讯）；20s 超时；401/429/5xx/网络错误分类映射 502，未配置 key 明确 503（不伪装本地生成）；错误信息永不携带 key
- **feat(api)**:`GET /api/contracts/[id]/ai-analysis` 薄壳路由（requireSession → getContractRisk 复用行级读权限 → LLM），返回 `{ summary, talkTracks[], model, generatedAt }`
- **feat(ui)**:`RiskReportView` 底部「AI 分析」区——按钮触发生成（不自动调用省 token），loading / 摘要 Alert / 话术列表 / 错误可重试；工作台抽屉与合同详情页共用自动获得
- **chore(env)**:新增 `DEEPSEEK_API_KEY`（可选）/ `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL`（默认 `deepseek-chat`）；key 仅入本地 `.env`（gitignored），`.env.example` 占位
- **test**:`tests/unit/server/contract-ai.test.ts` 11 用例（mock fetch：prompt 结构含报告字段、JSON 解析、401/429/500/空返回/解析失败/网络超时/无 key 503）；E2E 19.4（结果或降级错误均正常呈现不白屏）；真实 smoke 经 dev 路由调用 DeepSeek 成功（摘要与话术贴合风险数据）
- **明确不做**:条款合规检查（需条款文本 + 附件 OCR，spec 注明单独立项）；结果缓存与计费统计
- **测试**:typecheck / lint / vitest 全绿（106 文件，913 用例 × 3 连跑）；E2E 五 spec 全 project 32 通过 / 37 跳过 / 0 失败

## v0.20.7(2026-08-19)移动端适配 + PWA（Phase 5）

移动端体验补齐：PWA 可添加到主屏幕（standalone 启动、应用壳缓存 + 离线兜底，Service Worker 不拦截 API 防陈旧数据），手机端底部固定导航（工作台/合同/消息/我的 + 未读角标），风险报告雷达图窄屏降级条形图，工作台统计卡 2×2 网格。**DB schema / migrations: 无变化**。

变更:
- **feat(pwa)**:`app/manifest.ts`（standalone、品牌主题色）+ `public/sw.js`（应用壳缓存 + 离线回退，明确不拦截 `/api` 与非 GET——会话与业务数据永远走网络）+ `PwaRegister`（仅生产注册，dev 不污染调试）+ 图标 192/512（品牌 SVG 经 Playwright 截图生成）；推送不在本期——spec §8.3 明确 PWA 推送仅作站内信增强通道，关键提醒以站内信为准
- **feat(mobile)**:`MobileBottomNav` 底部固定导航（工作台 `/dashboard` / 合同 `/contracts` / 消息 `/messages`（未读角标）/ 我的 `/contracts/workbench`），仅手机断点渲染，主内容区底部留 64px 占位防遮挡
- **feat(mobile)**:风险报告 `RiskReportView` 手机端 Radar 雷达图降级为 Column 纵向条形图（spec §8.2：窄屏雷达标签重叠不可读）；`StatGrid` 新增 `mobileColumns` 属性（默认 1 零影响），合同工作台统计卡手机端 2×2
- **test**:`tests/e2e/20-mobile-pwa.spec.ts` 5 用例（manifest/SW 可达、2×2 网格、底部导航可见可跳转、图表降级渲染、非手机断点不渲染导航；iPad project 虽是 isMobile 但 820px 走侧边栏——guard 按视口宽度区分）
- **测试**:typecheck / lint / vitest 全绿（105 文件，902 用例 × 2 连跑）；E2E 五 spec（16-20）全 project 29 通过 / 20 跳过 / 0 失败

## v0.20.6(2026-08-19)规则引擎风险报告（Phase 4a）

合同风险报告上线：基于 Phase 2 评分与快照，纯本地计算输出结构化报告（五维度明细、加权公式串、多条业务化建议、30 天趋势与主因维度），工作台风险抽屉与合同详情页「风险分析」区块共用同一视图。**DB schema / migrations: 无变化**。

变更:
- **feat(risk)**:`server/services/contract/risk-report.ts` 纯函数报告构建器（spec §7.2 契约）——`weightedScore` 公式串与示例逐字符一致（`67×0.30 + 80×0.25 + 60×0.20 + 33×0.15 + 0×0.10 = 57.1 → 四舍五入 57`）；建议升级为多条（原始分 ≥50 的维度降序取 Top 3，催款带剩余金额、逾期带宽限期倒数、开票带缺口，趋势上升 ≥10 分追加主因建议）；`trendSummary { days, from, to, mainDriver }`（窗口内各维度增量最大者，快照 < 2 个时为 null 显示「数据积累中」）
- **feat(risk)**:`computeContractRisks` 透出 `totalAmount / paidAmount / invoicedAmount / daysOverdue` 与 `dimensionRaw`（报告构建免二次查询）；`GET /api/contracts/[id]/risk` 响应追加 `weightedScore / trendSummary / asOf`，`recommendations` 升级为多条（向后兼容）
- **feat(detail)**:抽取 `RiskReportView` 共享组件（雷达 + 维度明细 + 加权公式 + 趋势折线 + 建议列表），工作台风险抽屉与合同详情页概览 tab 新增「风险分析」区块复用（不新增 Tab）
- **test**:`tests/unit/server/risk-report.test.ts` 10 用例（§7.2 公式串验算 / mainDriver 判定 / 建议排序与文案）；API 测试补报告契约断言；`tests/e2e/19-risk-report.spec.ts` 3 用例
- **测试**:typecheck / lint / vitest 全绿（105 文件，902 用例 × 2 连跑）；E2E 四 spec（16-19）全 project 21 通过 / 30 跳过 / 0 失败

## v0.20.5(2026-08-18)续签跟进 + 联动补盲（Phase 1.5/3）

合同深化路线图 Phase 1.5 与 Phase 3 落地：续签链路（`renewedFromId` 自关联 + 每周提醒 + 工作台一键续签 Modal），联动补盲两条每日检查（超期未开票 / 开票-回款偏差）+ 详情页概览增强（双进度条、预警 Alert、续签链链接）。**DB schema 有变化：迁移 `20260822_contract_renewed_from`（`Contract.renewedFromId` + FK `ON DELETE SET NULL` + 索引）+ `20260822_message_type_renewal_linkage`（`MessageType` 追加 `CONTRACT_RENEWAL_REMIND` / `LINKAGE_NO_INVOICE` / `LINKAGE_INVOICE_PAYMENT_GAP` 三个值）**。

变更:
- **feat(renewal)**:`Contract.renewedFromId` 续签链路（不加 RENEWED 状态，源合同走既有自动完结/强关收尾，状态机零改动）；`contract-renewal-remind` job 对到期超 30 天未续签合同每周提醒（entityKey `合同:ISO周` 同周去重，owner+admin）
- **feat(renewal)**:创建接口接受 `renewedFromId`（源合同存在性 404 校验，审计快照带上）；工作台待办 overdue/expiring 项旁「续签」按钮 → RenewalModal 预填源合同字段（日期默认原 endDate+1 起同跨度可编辑）→ 走正常 DRAFT 创建流程；创建成功后源合同待办消失（服务端按 renewal 记录排除）
- **feat(linkage)**:`linkage-checks.ts` 共享判定模块（job 与详情页 overview 同源，防口径漂移）——超期未开票（生效 30 天无已开票发票）与开票-回款偏差（已开票≥1万 且回款缺口>20% 且最新发票开具超 30 天，与 INVOICE_OVERDUE_PAYMENT 按发票粒度互补）
- **feat(linkage)**:`daily-linkage-check` job 按日 entityKey 去重；未开票提醒发 owner，偏差提醒发 owner+财务
- **feat(detail)**:合同详情页概览区新增开票/回款双进度条、未结预警 Alert（点击锚跳发票/回款列表）、续签链「续签自/续签至」双向链接
- **fix(test-infra)**:`RiskScoreSnapshot` FK 由 RESTRICT 改 CASCADE（迁移未上 main，合规编辑；快照为纯派生数据，合同硬删随之清理）——根治并发测试 fixture 清理撞 FK；三个新 job 的 emit 加 P2003 容忍（并发测试清理竞态，生产全软删不触发）；`payment-browse-permissions` 的 EXPERT 解析钉到种子账号 employeeNo（原 `findFirst` 无序匹配会撞并发临时用户）
- **test**:新增 `tests/api/contract-renewal.test.ts` 8 用例、`tests/api/linkage-check.test.ts` 13 用例（纯函数边界 + job 去重 + overview 透出）、`tests/e2e/18-renewal-linkage.spec.ts` 5 用例（续签 Modal 全流程 + 详情页增强，Prisma 直造 fixture）
- **测试**:typecheck / lint / vitest 全绿（104 文件，892 用例 × 3 连跑）；E2E 三 spec（16/17/18）全 project 18 通过 / 24 跳过 / 0 失败

## v0.20.4(2026-08-18)合同风险预警引擎（Phase 2）

合同风险五维度评分引擎上线：到期/付款/开票/客户信用/金额异常加权总分映射四级（低/中/高/严重），每日快照支撑趋势与升档检测，工作台风险卡接入真实计数，风险抽屉展示雷达图 + 30 天趋势 + 建议操作。**DB schema 有变化：迁移 `20260822_risk_score_snapshot`（新表 `RiskScoreSnapshot`，含 `GRANT ALL ... TO qt_app`）+ `20260822_message_type_risk_level_up`（`MessageType` 追加 `RISK_LEVEL_UP`，走 20260724 已验证的 ALTER TYPE 路径）**。

变更:
- **feat(risk)**:`server/services/contract/risk-score.ts` — 五维度分段函数纯计算（逾期 30 天满分 / 进度落后 50pp 满分 / 客户样本<3 固定 20 分 / 金额偏离 50%-200% 线性）+ 批量预聚合入口（payment/invoice/客户历史各一次查询，禁 N+1）
- **feat(risk)**:`server/jobs/risk-score-snapshot.ts` 挂入 `runAllJobs` — 每日对全部 ACTIVE 合同算分幂等 upsert 快照；与昨日快照比对，升档至 HIGH/CRITICAL 发 `RISK_LEVEL_UP` 站内信（owner+admin，entityKey 同日同档去重，降档再升档会重发属有意为之）；job 完成后给 admin 发当日汇总一条
- **feat(api)**:`GET /api/contracts/my-risk`（我的 MEDIUM+ 风险合同降序）+ `GET /api/contracts/[id]/risk`（单合同实时分 + 五维明细 + 近 30 天趋势 + 建议操作）；`/api/contracts/my-stats` 的 risk 从占位 0 改为真实 HIGH+CRITICAL 计数
- **feat(workbench)**:风险抽屉组件（列表 → 详情：Radar 五维 + Line 趋势 + 建议，图表库 dynamic import 不拖工作台首屏）；风险卡真实计数 +「查看风险合同」入口；我的合同表新增风险列（中/高/严重标色）
- **fix(e2e)**:`tests/e2e/_auth.ts` 进程内共享登录态 — 根治 proxy.ts 登录限速（5 次/分钟/IP）导致的多 spec 并发登录 429；桌面用例在移动端 project 跳过（侧边栏分组/跳转属桌面交互，移动端由专项 viewport 用例覆盖）
- **test**:新增 `tests/unit/server/risk-score.test.ts` 36 用例（分段函数边界 + spec §7.2 验算口径）、`tests/api/contract-risk.test.ts` 8 用例（快照幂等/升档去重/汇总去重/my-risk/my-stats/越权 null）、`tests/risk-score-snapshot-schema.test.ts` 9 用例（迁移回归）、`tests/e2e/17-contract-risk.spec.ts`；workbench 测试改独立用户 fixture（并发文件隔离）
- **测试**:typecheck / lint / vitest 全绿（102 文件，871 用例）；E2E 三 project 13 通过 / 14 跳过 / 0 失败

## v0.20.3(2026-08-18)个人合同工作台 Phase 1

新增个人合同工作台页面，集成统计卡、待办列表、我的合同表格，支持按 ownerUserId 行级隔离过滤合同（mine=true），防止越权枚举。**DB schema / migrations: 无变化**。

变更:
- **feat(workbench)**:新增 `/api/contracts/my-stats`（活跃/即将到期/逾期/风险预警）和 `/api/contracts/my-todos`（优先级排序待办：逾期 > 7 天内到期 > 未开票）两个薄壳 API
- **feat(workbench)**:工作台页面 `/contracts/workbench` — StatGrid 四卡片 + WorkbenchTodoList + ProTable（mine=true 复用合同列表列）
- **feat(workbench)**:侧边栏「合同工作台」菜单项（业务组内）
- **feat(contracts)**:合同列表支持 `mine=true` 按 ownerUserId 过滤，服务端从 session 注入（忽略客户端传入的他人 id）
- **test**:新增 `tests/api/contract-workbench.test.ts` 12 用例（mock + DB-reachable 双层）+ `tests/e2e/16-contract-workbench.spec.ts` 5 用例
- **测试**:typecheck / lint / vitest 全绿（99 文件，818 用例）
## v0.20.2(2026-08-17)对账规则配置（ReconciliationRule）下线

删除 v0.20.0 引入但从未接线的对账规则配置：匹配引擎不读规则表、前端无配置入口、DSL 为拍脑袋设计，表/CRUD API/service 全属死代码。**DB schema 有变化：新增迁移 `20260821_drop_reconciliation_rule`（`DROP TABLE "ReconciliationRule"`）**。

变更:
- **chore(reconciliation)**:删 `ReconciliationRule` model、`GET/POST /api/reconciliation/rules` 与 `PATCH/DELETE .../rules/[id]` 两组路由、service 的 `listRules/createRule/updateRule/deleteRule`、validators 的规则 schema（约 130 行）
- **docs(db)**:迁移索引补齐 41-44 号（user_session_version / aging_snapshot / bank_reconciliation / drop_reconciliation_rule），主题跳转补"对账中心"
- **测试**:typecheck / lint / vitest 全绿（98 文件，806 用例）;dev 冒烟：rules API 404、对账 summary 正常 401

## v0.20.1(2026-08-17)对账中心可用性修复与导入增强

对 v0.20.0 对账中心做全链路走查（浏览器实操 + DB 落账核对），修复一批实用性与数据一致性问题：部署后角色权限不同步导致全员 403 且页面静默空数据、取消匹配不回滚回款状态、操作后表格不刷新、导入只支持手贴 JSON 等。**DB schema / migrations: 无变化**。

变更:
- **fix(deploy)**:`deploy.sh` 在 migrate 后新增 `seed-roles` 幂等步骤（失败只告警不阻断）——权限以 DB `Role.permissions` 为准，新增 `RECONCILIATION` 资源只改代码矩阵不同步 DB 会导致线上全员 403
- **fix(reconciliation)**:`unmatchTransaction` 改事务内回滚 `confirmMatch` 对 Payment 的副作用——清掉本流水写入的 `bankRefNo`；仅当确为本对账推进（bankRefNo 匹配且 receivedAt == 交易日期）才退回 PLANNED，不误退原本就 CONFIRMED 的回款，消除孤儿状态
- **fix(reconciliation)**:`confirmMatch`/`manualMatch` 新增回款一对一占用校验，已被其它流水占用的回款 422 拒绝（报"该回款已关联银行流水 xxx"）
- **feat(reconciliation)**:导入三通道——上传 `.xlsx`/`.csv` 文件（服务端 exceljs 解析，日期单元格/带逗号金额正确处理，5MB、5000 行上限）、Excel 复制表格直接粘贴（TSV）、保留 JSON 粘贴；新增前后端共用解析器 `lib/statement-text.ts`；导入失败行明细弹窗展示
- **fix(reconciliation)**:ProTable 接入 `actionRef`，匹配/取消/忽略/批量/导入/确认后表格与统计卡自动刷新（此前需手动刷新，行状态纹丝不动）；列表请求失败显式 `message.error`，403 不再静默显示"暂无数据"
- **feat(reconciliation)**:筛选下拉与状态标签新增"建议匹配"（UNMATCHED + ≥60 分的虚拟状态），服务端 `matchStatus=SUGGESTED` 翻译为对应查询，建议记录不再无处可找
- **fix(reconciliation)**:搜索区瘦身——表格列全部 `search: false`，只留关键词/匹配状态/交易日期区间三个有效项，消除"操作列变搜索框"与重复"匹配状态"（React duplicate key 告警）
- **fix(reconciliation)**:差异处理改逐项弹窗（点该项"标记处理"→ 填说明（必填）→ 确认），处理完列表自动刷新；非财务角色隐藏按钮
- **fix(layout)**:面包屑补 `reconciliation` → "对账中心"
- **测试**:新增 8 用例（占用防护 / unmatch 回滚 / SUGGESTED 筛选 / CSV·TSV·xlsx 解析）;typecheck / lint / vitest 全绿（98 文件，806 用例）;浏览器全链路复验通过

## v0.20.0(2026-08-20)发票与回款自动对账匹配

新增对账中心模块：银行流水导入、多维度自动匹配引擎、差异处理与对账确认全流程。**DB schema 有变化：新增 `BankTransaction`/`ReconciliationRule`/`ReconciliationDiscrepancy` 3 张表（迁移 `20260820_bank_reconciliation`，含 `GRANT ALL ... TO qt_app`）**。

变更:
- **feat(reconciliation)**:银行流水 Excel/CSV 导入（`POST /api/reconciliation/import`），支持中文字段映射（流水号/交易日期/金额/对方户名/摘要）、同批次去重、跨批次唯一约束防重复；导入结果含成功/失败/错误明细
- **feat(reconciliation)**:多维度自动匹配引擎 — 金额（40%权重，精确/容差/近似分级）、日期（20%，±0/1/3/7天分级）、客户名称相似度（25%，公共子串比例）、摘要关键词（15%，发票号/合同号/回款单号识别）、历史交易模式（5%）；高置信度（≥80分且领先第二名≥20分）自动匹配写 `AUTO_MATCHED`，中置信度（60-79分）标记建议
- **feat(reconciliation)**:对账中心页面 `/payments/reconciliation` — 6 项统计卡片（待匹配/建议/自动待确认/已确认/已忽略/差异）、ProTable 流水列表（关键词/状态/日期/金额筛选）、详情 Drawer（含候选匹配列表带分数与依据）、批量自动匹配按钮、差异处理 Drawer
- **feat(reconciliation)**:匹配操作 API — `POST /api/reconciliation/transactions/[id]/match` 支持 auto-match/confirm-match/manual-match/unmatch/ignore；`confirm-match` 联动更新 Payment.bankRefNo + 状态推进 PLANNED→CONFIRMED，金额差异自动写 `ReconciliationDiscrepancy`
- **feat(reconciliation)**:差异处理 — `GET /api/reconciliation/discrepancies` 列表 + `POST .../resolve` 标记处理，支持严重程度分级（LOW/MEDIUM/HIGH/CRITICAL）
- **feat(permissions)**:新增 `RECONCILIATION` 资源权限 — ADMIN/FINANCE CRUD+EXPORT，SALES/OPS/EXPERT 只读；规则配置仅 ADMIN 可写
- **feat(messages)**:新增 4 类对账消息 — `RECONCILIATION_AUTO_MATCHED`（自动匹配待确认）、`RECONCILIATION_SUGGESTION`（建议匹配）、`RECONCILIATION_DISCREPANCY`（差异提醒）、`RECONCILIATION_WEEKLY_REPORT`（周报，预留）
- **测试**:新增 `tests/api/reconciliation.test.ts` 20 用例 — 解析（标准/英文/YYYYMMDD/异常）、导入（批量/去重/跨批重复/权限）、自动匹配（高置信度/无候选/重复处理）、匹配操作（确认/手动/取消/忽略）、查询（统计/列表/筛选）;typecheck / lint / vitest 全绿（97 文件，795 用例）

## v0.19.9(2026-08-17)账龄分析明细列表翻页失效修复

账龄分析页「明细」tab 翻页点击无效:page/pageSize 只存在 `DetailTable` 本地 state,从未进查询串——请求恒为 `page=1&pageSize=20`(服务端早已支持分页参数,有 schema 测试),onChange 只是用相同参数重拉。代码注释里甚至留了 "实际生产:把 page/pageSize 也放 filter" 的 TODO。**DB schema / migrations: 无变化**。

变更:
- **fix(statistics)**:page/pageSize 提升到页面层并进 `/api/statistics/invoice-aging` 查询串,翻页/改页大小真正生效;filter 变化自动重置到第 1 页;删除 DetailTable 本地分页 state 与无效 `onChanged` 透传
- **fix(statistics)**:当前页为空但 total>0(如末页数据被并发变化抽空)时仍渲染表格+分页器,不再困死在空态页
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例)

## v0.19.8(2026-08-17)CI 修复:seed 前补 prisma generate

CI 二跑再进一步(迁移 resolve 路径与 build job 均通过),挂在 seed 步:fresh node_modules 的 `@prisma/client` 没有生成 client(postinstall 只跑 patch-package),`pnpm seed` 报 `does not provide an export named 'Prisma'`。test job 在迁移前补显式 `prisma generate`(无需 DB,与 dev-up.sh "显式跑一次保险" 同理)。**DB schema / migrations: 无变化**;纯 CI 配置改动,无需部署。

- **测试**:CI 三跑全绿——test job 1m44s(迁移 resolve 路径生效,vitest 96 文件 775/775 无 skip)+ build job 56s

## v0.19.7(2026-08-17)CI 修复:fresh DB 迁移重放雷区自动化 + 测试 fixture 自愈

CI 首跑暴露两个 fresh DB 才能发现的问题,均已修复并全流程本地彩排(scratch PG 16 从建库到 775 用例全绿)。**DB schema / migrations: 无变化**;CI/脚本/测试/docs 改动,不影响运行时,无需部署。

变更:
- **fix(ci)**:CI 迁移步骤撞 fresh DB 已知雷区——`20260630_message_type_enum_index` 裸 `CREATE TYPE` 必撞 `20260627` 预建 enum(42710);封装 `scripts/shared/migrate-deploy.sh`:只在 deploy 报错点名 20260630 时才 `migrate resolve --applied` + 补列转换/索引 DDL 再续跑(与 `prisma/migrations/README.md` #29 文档化路径一致),其它失败原样报错绝不 resolve;`migrate status` 不点名失败迁移,判定依据是 deploy 的 P3018 "Migration name:" 输出
- **fix(dev)**:`dev:setup` 从 `migrate dev`(shadow DB 重放,与迁移历史不兼容,AGENTS.md 明令禁止)改为同一 `migrate-deploy.sh` 入口——此前新机器跑 dev:setup 必挂 P3006
- **fix(test)**:`tests/api/contract-no-partial-unique.test.ts` 不再 `findFirstOrThrow` 依赖环境已有客户(fresh DB 必挂),改为 beforeAll 自建 TAG 前缀客户 fixture + afterAll 清理;无用户(seed 未跑)时整组 skip
- **docs(ops)**:AGENTS.md 修正 `docs/db-bootstrap.md` 失效引用(已迁至 `docs/ops/db-bootstrap.md`)、数据库迁移节补 fresh DB 两坑(qt_app 角色 + 20260630);`docs/ops/db-bootstrap.md` 同步补 "fresh DB 的两个已知坑" 小节
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例);scratch PG 16 全新库完整彩排:建 qt_app 角色 → migrate-deploy.sh(自动 resolve)→ seed/seed:dev-users → vitest 775/775

## v0.19.6(2026-08-17)CI 门禁上线 + CHANGELOG 草稿半自动化

发版闭环加固:GitHub Actions CI 在每次 push/PR 时用真实 PG(迁移+seed)跑 lint/typecheck/vitest + 生产构建冒烟;新增 `npm run changelog:draft` 从 commits 生成 CHANGELOG 草稿,不用手翻 git log。**DB schema / migrations: 无变化**;CI/工具/docs 改动,不影响运行时,无需部署,随下次上线顺带同步。

变更:
- **ci(workflow)**:新增 `.github/workflows/ci.yml`——test job(postgres:16 service → 建 qt_app 角色(20260704/20260711 两个无保护 GRANT 迁移依赖) → migrate deploy → seed + seed:dev-users → lint → typecheck → vitest)与 build job(`SKIP_ENV_VALIDATION=1` next build 冒烟,抓 tsc 查不出的 RSC/构建期错误)并行;`pnpm-workspace.yaml` 是 gitignored 本机文件,CI 按 allowBuilds 白名单重建(否则 pnpm 11 install 报 ERR_PNPM_IGNORED_BUILDS)
- **feat(dev)**:新增 `scripts/release/changelog-draft.ts` + `npm run changelog:draft`(`--patch/--minor/--major/--from <ref>`),复用 `lib/git` + `lib/release-plan` 与 release:publish 同口径过滤 release 噪音;自动检测 `prisma/migrations` + `schema.prisma` 改动预填 "DB schema" 行
- **docs(agents)**:闭环粒度明确为"一个功能/修复(或一个工作 session)一次",中间 commit 不强制各自 bump+部署;补充 CI 兜底定位与 changelog:draft 用法
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例);changelog:draft 空区间/正常区间两条路径实测;workflow YAML 语法校验通过

## v0.19.5(2026-08-17)移除 scheduler.ts 失效的 eslint-disable 指令

依赖按 lockfile 同步后 eslint 9.18→9.39.5,`declare global` 中的 `var` 不再被 `no-var` 命中,`server/notifications/scheduler.ts` 原有 `eslint-disable-next-line no-var` 变成未使用指令并报 warning。**DB schema / migrations: 无变化**;注释类改动,无需部署,随下次上线顺带。

变更:
- **chore(lint)**:删除 `server/notifications/scheduler.ts` 中失效的 `eslint-disable-next-line no-var`(新版 eslint 下 `no-var` 不再检查 ambient 声明,指令未使用触发 reportUnusedDisableDirectives 警告)
- **fix(dev)**:本地 `pnpm-workspace.yaml`(gitignored)`unrs-resolver` 占位符 `set this to true or false` 导致 pnpm 11 install 报 ERR_PNPM_IGNORED_BUILDS,改为 `true` —— 仅本地文件,不进仓库,记录在案供其他机器参考
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例)

## v0.19.4(2026-08-16)聚合搜索框移至内容区 sticky 吸附条

搜索框从顶栏右侧移至内容区顶部,sticky 吸附在 Header 下方——随页面滚动始终保持可见,任何页面任何滚动位置都能直接搜索。**DB schema / migrations: 无变化**。

变更:
- **feat(search)**:搜索条移至 Content 顶部 sticky(top=Header 高度, zIndex 低于 Header),居中限宽 720px,实色背景遮挡滚动内容;顶栏右侧移除搜索框,只留消息与头像
- **feat(search)**:`GlobalSearch` 新增 `block` 全宽模式:宽度 100% + 下拉跟随输入框宽度;手机端直接显示输入框(不再走"图标→展开 fixed 条"两步流程)
- **fix(search)**:手机端隐藏 `Ctrl K` 徽标(无物理键盘场景)
- **test(e2e)**:登录 waitForURL timeout 10s→20s(dev 按需编译 + 多项目连续跑时登录 POST 偶发 >10s;生产构建无此问题)
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例);playwright 三项目(chromium/ipad/iphone)各 3 用例全过;桌面+移动端 sticky 滚动截图验证

## v0.19.3(2026-08-16)全局搜索框外观与实用性优化

顶栏聚合搜索框视觉与交互双重升级:分组彩色图标、快捷键唤起、搜索历史、Enter 直达列表页。**DB schema / migrations: 无变化**。

变更:
- **feat(search)**:Ctrl+K / ⌘K 全局快捷键聚焦搜索框(手机端展开全宽输入条);输入框右侧常驻 `Ctrl K` 徽标提示(非 Mac 自动切换文案)
- **feat(search)**:搜索历史(localStorage 最近 5 条,仅在真实跳转时写入);空输入聚焦显示「最近搜索」分组,单条可删
- **feat(search)**:Enter 智能跳转——未用 ↑↓ 导航时跳首个命中类的「查看全部」列表页(带 ?keyword=);用过 ↑↓ 则交给 antd 默认选中,两者不冲突
- **feat(search)**:1 字符输入显示「再输入 1 个字符开始搜索」提示(此前静默无反馈)
- **style(search)**:下拉分组标题加彩色图标(客户蓝/合同紫/发票青/回款绿);「查看全部 N 条」整行醒目化(主色+虚线分隔+右箭头);空态/失败态带图标,失败可点击重试;输入框 240→280px,下拉 420→480px
- **fix(search)**:修复下拉闪烁竞态——fill 输入后防抖 300ms 窗口内 loading=false+data=null 导致下拉闪关并触发 antd onOpenChange(false) 锁死 open 状态,改为 trimmedLen>=1 常开(e2e 实测复现)
- **测试**:e2e 新增 2 用例(Ctrl+K 聚焦+历史记录 / Enter 跳查看全部);typecheck / lint / vitest 全绿(96 文件,775 用例);playwright chromium 3 用例全过

## v0.19.2(2026-08-16)remote-deploy.sh 退出码假阴性修复

修复本地触发远端部署的两个退出码判定缺陷:部署成功后脚本误报"30 分钟 stream 超时"(exit 124),以及潜在的 deploy 失败被误记为成功。**DB schema / migrations: 无变化**;纯运维脚本(本地触发端)改动,随下次部署顺带同步远端。

变更:
- **fix(deploy)**:`scripts/prod/remote-deploy.sh` tmux 会话退出分支从"误报 stream 超时"改为 ssh 读远端 `/tmp/qt-deploy.log` 的 `EXIT=` 标记并以其为真实退出码(EXIT= 由 tmux 内命令写入日志文件,不出现在 capture-pane 输出,原 grep 永不命中)
- **fix(deploy)**:tmux 内命令加 `set -o pipefail`:否则 `deploy.sh | tee` 的 `$?` 是 tee 的退出码(恒 0),deploy.sh 失败会被误记为 EXIT=0
- **测试**:bash -n 语法检查通过;--dry-run 回归正常

## v0.19.1(2026-08-16)全局搜索对齐 read-open 权限口径

全局搜索从行级隔离改为读开放(read-open),与列表页读口径一致(v0.18.4 Wave 3 权限改造同策略):SALES/EXPERT 现在可跨 owner 搜索客户/合同/发票/回款。此前搜索仍走 ownerEq/ownerViaContract 行级隔离,与列表页"读开放、写守门"行为不一致(列表页可见的记录搜不到)。**DB schema / migrations: 无变化**。

变更:
- **fix(search)**:`server/services/search.ts` 四组 where 去掉 `ownerEq` / `ownerViaContract` 行级隔离注入,与列表页读口径对齐(`lib/ownership.ts` 注释: owner 过滤仅统计/工作台/回收站口径使用);逐组 READ 权限门禁(`hasPermission`,无权限组返回空分组且不查库)、LIKE 通配符转义、分组 total 统计保留不变
- **fix(search)**:`GlobalSearch` 恢复为自管理组件(AutoComplete 下拉式,防抖/高亮/分组/移动端展开),清理合并时混入的受控弹窗调用与 ⌘K 快捷键残留
- **test(search)**:`tests/api/search.test.ts` 用例"SALES 只命中自己名下记录"改为"SALES 跨 owner 可见 (read-open, 与列表页同口径)",断言 SALES 也能搜到 admin 名下客户
- **测试**:typecheck / lint / vitest 全绿(96 文件,775 用例)

## v0.19.0(2026-08-14)统计模块收口:业绩排行三维度合并 + 账龄趋势快照预计算

「员工业绩」与「区域统计」两页合并为统一的「业绩排行」页(按员工 / 按签约人 / 按区域三维度切换);账龄趋势图从每次请求实时重算 30 天改为读每日快照表。**DB schema 有变化:新增 `AgingSnapshot` 表(迁移 `20260814_aging_snapshot`,含 `GRANT ALL ... TO qt_app`)**。

变更:
- **feat(statistics)**:`/statistics/performance` 重做为统一业绩排行页 — 维度 Segmented(员工/签约人/区域,默认签约人)+ 指标 Segmented(合同额/已开票/已回款/合同数)单图切换;区间改为预设(本月/本季/本年,默认本年)优先、RangePicker 自定义兜底;区域维度行点击下钻 `/customers?district=&town=`,「未填写」行不进图表 Top N;员工/签约人维度保留业绩明细抽屉与 PDF 导出
- **feat(statistics)**:新增 `GET /api/statistics/performance?dimension=owner|signer|region&preset=&from=&to=&limit=`,服务端 `getPerformanceRanking` 复用 `getEmployeePerformance` / `getSignerSummary` / `getRegionStatistics` 三个既有口径,行级隔离在子服务内天然生效
- **feat(statistics)**:导出新增 `type=performance&dimension=...`(`业绩排行_<dimension>_<ts>.xlsx`);旧 `type=by-region` 导出保留兼容
- **feat(statistics)**:新增 `AgingSnapshot` 表 + `server/jobs/aging-snapshot.ts`(cron 每日幂等 upsert 近 30 天 × 2 基准的全局账龄桶);`getAgingTrend` 非受限角色改读快照表(单次 findMany),快照缺失日回退实时计算,受限角色(SALES/EXPERT)恒走实时计算维持行级隔离
- **refactor(lib)**:新增 `lib/date-range.ts#resolveStatsRange`(预设 > 自定义 > 默认本月,消除各统计页兜底语义漂移)与 `lib/stats-ui.ts`(统计页共享的比率阈值 / 色板 / 排名 emoji / 账龄桶常量)
- **remove(statistics)**:删除 `/statistics/by-region` 页面与菜单项(功能并入业绩排行「按区域」维度);菜单「员工业绩」更名「业绩排行」
- **fix(auth)**:登录 `sessionVersion +1` 后补 `invalidateAuthCache(user.id)`,且 jwt callback 登录分支直接落 `token.sessionVersion = user.sessionVersion`;修复快速重登(2s 缓存窗口内)签发的新 token 被旧缓存覆盖成旧 sessionVersion、缓存过期后被单点校验误踢的缺陷(e2e 连续登录同账号复现)
- **测试**:新增 `tests/api/statistics-performance.test.ts`(12 用例:三维度口径 / limit 截断 / preset 区间 / SALES 行级隔离);重写 `tests/e2e/99-performance-region.spec.ts` + `99-region-drilldown.spec.ts`(下钻区域改用 `seed:dev-customers` 固定 tier 余杭区/瓶窑镇,废弃 networkidle 改等具体响应,登录后统一关闭 AppRelease 弹窗);typecheck / lint / vitest 全绿(96 文件,782 用例)

## v0.18.11(2026-08-14)工作台月度/季度/年度 Top 5 客户按区间过滤 + 待审待开票计数修复

修复工作台月/季/年切换时数据不准确的问题:Top 5 客户此前漏传区间参数,显示的是全期数据(而非所选 月度/季度/年度 区间);「待审/待开票」此前因按 `actualIssueDate` 过滤而恒为 0,现改为独立计数待财务审核发票存量。**DB schema / migrations: 无变化**。

变更:
- **fix(dashboard)**:`app/api/dashboard/summary/route.ts` `getTopCustomers(user, "contract", 5)` 补传 `range` 参数,Top 5 客户按统计区间过滤(与 `statistics/top-customers` 同口径)
- **fix(dashboard)**:`app/api/dashboard/summary/route.ts` 新增 PENDING_FINANCE 发票独立 count(按当前存量,不受 `actualIssueDate` 区间过滤影响,与 90+ 账龄/催收中/法务介入等待办预警同口径),response `invoices.pending` 承接;修复「待审 X 张待开票」与「待办预警-待开票」恒为 0 的缺陷
- **fix(dashboard)**:`app/(app)/dashboard/page.tsx` KPI 副文案与待办预警改用 `inv.pending`,删除对 `byStatus` 中 PENDING_FINANCE 的查找
- **测试**:新增 `tests/api/dashboard-summary-range.test.ts`(3 用例:month 区间 Top 过滤 / from-to 全期对照组 / pending 独立计数);typecheck / lint / vitest 全绿(95 文件,775 用例)

## v0.18.10(2026-08-14)工作台客户区域分布柱状图恢复按镇街彩虹色

客户区域分布柱状图恢复 `colorField="town"` 按镇街彩虹着色(每个镇街独立颜色,图例可区分),保留 v0.18.9 的 Top 10 + 其他 聚合与空镇街「未录入」标注。**DB schema / migrations: 无变化**。

变更:
- **fix(dashboard)**:`app/(app)/dashboard/page.tsx` 区域分布图恢复 `colorField="town"` 彩虹着色(因已聚合 Top 10 + 其他,图例最多 11 项,不再有几十项巨型图例)
- **测试**:typecheck / lint / vitest 全绿(94 文件,772 用例)

## v0.18.9(2026-08-14)工作台客户区域分布柱状图视觉打磨

工作台「客户区域分布」柱状图视觉打磨:去除彩虹色与巨型图例,聚合 Top 10 + 其他,空镇街标注。**DB schema / migrations: 无变化**。

变更:
- **fix(dashboard)**:`app/(app)/dashboard/page.tsx` 区域分布图去掉 `colorField="town"` 彩虹色与自动生成的几十项图例,改用单色(品牌主色) + `legend: false`
- **fix(dashboard)**:前端按 count 聚合 **Top 10 + 其他**(后端 `townDistribution` 已按数量降序,口径不变);未录入镇街的客户标为「未录入」
- **fix(dashboard)**:x 轴标签 `autoHide: true` 防长镇街名重叠;卡片副标题在截断时显示「前 10」
- **测试**:typecheck / lint / vitest 全绿(94 文件,772 用例)

## v0.18.8(2026-08-14)合同详情页操作记录动作中文标签 + 语义色

合同详情页「操作记录」时间线 + 点击节点打开的详情抽屉,动作标识从英文原始码(经 StatusTag 回退显示)统一改为中文标签 + 语义色 Tag。**DB schema / migrations: 无变化**。

变更:
- **fix(contract)**:`components/contract/operation-timeline.tsx` 动作列改用 `<Tag color={shortActionTone(action)}>{shortActionLabel(action)}</Tag>`,中文标签 + 语义色(正向绿 / 负向红 / 进行中蓝 / 待定橙 / 中性灰)
- **fix(contract)**:`components/admin/operation-log-drawer.tsx` 详情抽屉「动作」字段同步改为中文标签 + 语义色
- **refactor(lib)**:`lib/operation-log-format.ts` 的 `ACTION_LABELS` 升级为 `ACTION_META`(label + tone 语义色),新增 `shortActionTone()`
- **测试**:typecheck / lint / vitest 全绿(94 文件,772 用例)

## v0.18.7(2026-08-14)消息中心前端显示优化 (Wave 2)

消息中心前端显示打磨:补齐抽屉的「加载更多」与「置顶公告」缺口,统一类型标签样式,消除冗余列与单条已读后的分页跳动。**DB schema / migrations: 无变化**。

变更:
- **fix(messages)**:抽屉加载更多 — 原 `loadMessages` 仅拉第 1 页 10 条(`messages.drawer.loadMore` 文案预留却从未接线),现支持分页追加,带 `hasMore` / `loading` 态
- **feat(messages)**:抽屉置顶公告 — 打开抽屉 / 收到 SSE kick 时拉取 `/api/announcements/pinned`,列表顶部渲染置顶公告区
- **fix(messages)**:单条已读后分页跳动 — 标记已读 / 删除 / 清空由 `reloadAndRest`(重置到第 1 页)改为 `reload`(保留当前分页)
- **refactor(messages)**:合并冗余列 — 消息页「标题」列 + 「内容」列 + `详情` 气泡合并为单一「消息」列(标题加粗 + 内容两行截断预览),移除硬编码「详情」气泡与未使用的 `Popover` 导入
- **fix(messages)**:类型标签统一 — 抽屉内手写的 `m.type` 彩色 `Tag` 改为 `<StatusTag status={m.type} domain="message" />`,与消息页一致;删除不再使用的 `MESSAGE_TYPE_COLORS` 映射
- **feat(i18n)**:新增 `messages.column.message` / `messages.drawer.loading`(中英文)
- **测试**:typecheck / lint / vitest 全绿(94 文件,772 用例)

## v0.18.6(2026-08-13)消息中心优化:事件驱动推送 + 跨页未读同步 + 置顶公告

消息中心体验升级:后端 emit 事件后即时定向 SSE kick(替代纯 5s 轮询兜底),前端跨页面共享未读计数 + SSE 监听,Drawer 与消息页统一置顶公告展示。**DB schema / migrations: 无变化**。

变更:
- **feat(notifications)**:后端事件驱动推送 — emit() 在非事务路径立即 broadcastKick(receivers),事务路径 queueKickKick 延迟到 $transaction commit 后 flushPendingKicks;5s scheduler 保留为安全兜底
- **feat(notifications)**:hub 新增 queueKickKick / flushPendingKicks / _pendingKickCount,invoice/payment/contract/status-machine 事务后自动 flush
- **feat(messages)**:前端 SSE 单例 — lib/use-message-stream.ts 重构为模块级单 EventSource + listener registry,多消费者共享单一连接
- **feat(messages)**:跨页未读同步 — lib/message-unread.ts 共享 SWR useUnreadCount() hook + refreshUnread() 全局 mutate,Dashboard Shell 与消息页统一数据源
- **feat(messages)**:置顶公告 — GET /api/announcements/pinned 端点,消息页顶部 Card 展示 pinned announcements,Drawer 同步展示
- **feat(i18n)**:9 组中英文 key(tab 标签/空态/drawer 提示/加载更多/查看全部/置顶公告标题)
- **测试**:typecheck / lint 通过

## v0.18.5(2026-08-13)行级隔离前端收口 (Wave 3)

行级隔离(RLS)前端收口:后端服务层已有 owner 校验(见 v0.18.4 前 permissions 系列提交),本版本对齐页面层——非管理员查看/编辑他人数据的入口全部按 owner 判定,直接访问 URL 也有 403/降级兜底。**DB schema / migrations: 无变化**。

变更:
- **feat(workflow)**:客户详情页编辑按钮 owner 判定(SALES/EXPERT 仅本人可编辑),编辑页直接访问兜底(T10)
- **feat(workflow)**:合同详情页编辑按钮 owner 判定(草稿放宽管理员),编辑页直接访问兜底(T11)
- **feat(workflow)**:发票详情页 owner 判定(仅 ADMIN/FINANCE/owner),`getInvoice` 带出 `contract.ownerUserId`,`Invoice` 类型补 owner 字段,编辑页直接访问兜底,新建页合同选择器只列本人合同(T12)
- **feat(workflow)**:回款新建页合同选择器 owner 过滤,只列本人合同(T13)
- **feat(workflow)**:员工档案 403 降级基本联系卡(不外泄敏感字段),敏感区仅 ADMIN 可见,证书到期页门禁放开 OPS 查看(T14)
- **测试**:typecheck / lint / vitest 全绿(94 文件,772 用例)

## v0.18.4(2026-08-11) 全局搜索

新增全局搜索功能，支持跨客户/合同/发票/回款快速检索。

变更:
- **feat(search)**:全局搜索 — Header 右侧搜索图标 + `Cmd+K` / `Ctrl+K` 快捷键触发
  - 搜索范围:客户(名称/编号/联系人/电话)、合同(合同号/标题/客户名)、发票(发票号/代码/客户名)、回款(回款号/流水号/客户名)
  - 实时搜索:300ms 防抖，按实体类型分组展示，键盘导航(↑↓ 选择 / Enter 跳转 / Esc 关闭)
  - 权限控制:RBAC + 行级隔离(SALES/EXPERT 只能搜自己负责的数据)
  - API: `GET /api/search?q=keyword`，返回 `{ customers, contracts, invoices, payments }`
- **test(search)**:搜索服务测试覆盖 — 11 个用例(关键词校验/各实体搜索/结果结构/行级隔离)

新增文件:
- `server/services/search.ts` — 搜索业务逻辑
- `app/api/search/route.ts` — API 路由
- `components/global-search.tsx` — 搜索 Modal 组件
- `tests/api/search.test.ts` — API 测试

---

## v0.17.0(2026-08-02) 去掉 docker fallback 应急回退

docker qt-app 镜像 (`qt-app:latest` **DEPRECATED**) 已删, 留出来的 1.49GB 不再用。
不再维护 docker 应急回退能力 — release 永远 forward, native 是唯一路径。

变更:
- **`docker rmi qt-app:latest`** (**DEPRECATED**): 镜像已删; 服务器现在只跑 postgres + minio 两个容器 (active)
- **`scripts/prod/rollback.sh`**:移除 `--docker` flag; 调它现在 unknown flag 报错退出
- **`scripts/prod/deploy.sh`**:磁盘清理段简化, 只清 dangling intermediate + builder cache; 无 KEEP=1 的 qt-app 保留逻辑
- **`scripts/prod/switch-to-native.sh`**:标记为历史脚本 (一次性已用); docker qt-app 不再存在, 再跑会在 preflight `docker inspect qt-app` 失败退出
- **`docker-compose.prod.yml` `app:` 块** 保持注释; pg/minio 块正常 (数据卷 + Dockerfile 留着, 仅为文档/历史参考)

回滚 (自此只有 native 路径):
- `bash scripts/prod/rollback.sh` — 默认 HEAD~1
- `bash scripts/prod/rollback.sh --to <sha|tag>` — 任意 commit
- `bash scripts/prod/rollback.sh --list` — 候选

磁盘影响:
| 项 | 前 | 后 |
|---|---|---|
| docker images 总占用 | ~1.94GB | ~451MB |
| 总盘 avail | 16G | **21G** |
| Use% | 67% | **56%** |

如果未来需要复活 docker fallback, 见 v0.17.1 段。

---

## v0.17.1(2026-08-02) 全链路标 DEPRECATED

v0.17.0 仅清理了镜像, 没改 docs/code 里的引用。v0.17.1 统一打 `DEPRECATED` 标签:

- `Dockerfile` 顶部 16 行 `~~~~~~~~~~~~~~~~~~~~~~~~~~~~ DEPRECATED ~~~~~~~~~~~~~~~~~~~~~~~~~~~~` banner; 原代码保留 (应急 docker build 还能用)
- `docker-compose.prod.yml` 顶部 banner; `app:` 块加 DEPRECATED 注释
- `scripts/prod/deploy.sh:62` 错误信息改成 "qt-app:latest 镜像已 DEPRECATED, 不再是 fallback"
- `scripts/prod/rollback.sh:33` 注释明确标 DEPRECATED
- `scripts/prod/remote-deploy.sh:32` 注释里的 `[remote] ==> docker build qt-app:v0.13.8` 文档示例换成 native
- `AGENTS.md` / `README.md` / `docs/ops/deploy-current.md` 同步加 `**DEPRECATED**` 标记

历史档案 (`CHANGELOG.md` v0.16 及更早段, `docs/ops/deploy-history/*.md`) **不动** — 历史就是历史。

复活 docker fallback 的 3 步 (仍在, 但 DEPRECATED):
```
git checkout <commit>
docker build -t qt-app:latest .   # Dockerfile 不动, build chain 没破
docker compose -f docker-compose.prod.yml up -d app  # 反注释 app 块
```

建议: 当前 49G / 21G 够用, 维持 native。

---

---

## v0.18.0(2026-08-02) 权限矩阵梳理 + 三处 service 守门加固

非 ADMIN 四个角色的权限做了重新分配, 同时 3 处 service 入口补强. 详见 docs/history/security/permissions-audit-2026-08-02.md (审计报告).

### 权限矩阵调整

- DUNNING (催收): SALES / EXPERT 从 CRUD 降为 CR (现场可记录/查看, 不能改既有条目); FINANCE 从 CRU 升为 CRUD (财务对账留痕, 拿全控). 此前 SALES 拿到 DELETE 可以删催收, 审计链断.
- EXPERT.INVOICE: 从 CRU+导出 降为 R+导出 (技术专家不再开票/改票). 商业发起归 SALES. EXPERT 仍能在交付完成后导出对账数据.
- EXPERT.DUNNING: 与 SALES 对齐改 CR.

### Service 守门加固

- trash 服务: getTrashList / restoreRecord 入口硬卡 roleCode === ADMIN. 此前只检 CUSTOMER.READ, 任意有读权限的角色绕过菜单都能直接 GET /api/admin/trash 拉到全公司软删清单.
- announcement 服务: updateAnnouncement / softDeleteAnnouncement 加 publishUserId === actor.id || roleCode === ADMIN 守门. 此前 OPS 之间可互相改/删他人公告.
- storage/presign.ts 加注明确 OPS 不在合同/发票附件白名单, 由 owner/signer/FINANCE/ADMIN 兜底; 行为不变.

### 清理 / 文档

- lib/permissions.ts 删 ACTION.AUDIT 死枚举 + components/admin/permission-matrix.tsx 同步去列 (原本就只有空列).
- docs/user/USER_MANUAL.md 3.2 权限矩阵同步变更; 3.1 OPS 职责描述明确为"部门 / 公告 / 字典 R".
- docs/architecture/DESIGN-v3.md 3.2 同步.

### 影响 / 兼容性

- SALES / EXPERT: 不能 update / delete 催收记录; EXPERT 不能再开票. 通过 Authority 自动隐藏按钮.
- OPS: 菜单里"部门/公告"工作流未受影响; 仅交叉用户修改他人公告 / 删合同/回收站被服务层挡住.
- DB schema / migrations: 无变化 (纯 role 矩阵 + 入口守卫, DB 通用).

## v0.18.1(2026-08-02) 权限细化 + 数据字典只读/拒写

v0.18.0 权限收紧的延伸: 同主题内把 EXPERT/OPS 行级再细一刀, 干掉「编辑不生效」的假功能, 修字典的 4 个隐藏 bug, 把字典种子双源并一. 详见 `docs/superpowers/specs/2026-08-02-permissions-dictionary-redesign-design.md` 与 `docs/superpowers/plans/2026-08-02-permissions-dictionary-redesign.md`.

### 权限矩阵精细化

- EXPERT: PAYMENT 从 `CR+导出` 降为 `R+导出`, DUNNING 从 `CR` 降为 `R`. EXPERT 仍是客户/合同的主体 (行级隔离同 SALES), 但钱相关一刀切只读 + 商业动作 (开票/回款登记/催收记录) 归 SALES 与财务.
- OPS: CUSTOMER 从 `CRU+导出` 降为 `R+导出`. 客户资料 owner 是销售, 行政不再代录.
- SALES / FINANCE 不动.

### `/admin/roles` 只读化

- 服务层: `createRole` 一律 403 (自定义角色已停用); 系统角色 (isSystem) 的 `permissions/code` 不可改, 仅 `name/description` 可改 (展示文案).
- 路由层: 删除 `/admin/roles/new` 与 `/admin/roles/[id]/edit` 页面; 列表页加 Alert 说明运行时真源是 `lib/permissions.ts` 的硬编码矩阵, 不是 DB.
- `PermissionMatrix` 补齐 14 资源 (原缺 DEPARTMENT / DUNNING / APP_RELEASE).

### 数据字典 9 类枚举约束只读

约束来源是 `types/enums.ts` 的 zod 枚举 + 状态机代码, 字典表改 label/sort 不生效, 反误导:

- `lib/dict-domain.ts` `DICT_META` 给 CUSTOMER_TYPE / CUSTOMER_SCALE / CONTRACT_PAYMENT_METHOD / INVOICE_TYPE / PAYMENT_RECEIVE_METHOD / REVIEW_ACTION / CONTRACT_STATUS / INVOICE_STATUS / PAYMENT_STATUS 翻 `readonly: true`.
- `server/services/dictionary.ts` 加 `assertWritableCategory`, `createDict` / `updateDict` / `softDisableDict` / `reorder` 对 readonly 类目统一抛 `403 FORBIDDEN`.
- 前端 `DictEditDrawer` / `DictTableView` / `CreateDictDrawer` 原生按 `readonly` 渲染锁标 + 禁写, 业务逻辑只需翻标记.

### 字典 bug 修复

- **`refreshDict` 真正失效 `useDict` 缓存**: 原 `subs/notify` 是死代码, 从不注册回调. 改用 SWR `mutate("dict-{category}")`, admin 字典页新增/编辑/启停/批量后调用 `refreshDict(category)`, 同标签页其他页面下拉即时刷新. **跨标签页不广播**(已知限制, 写入维护文档).
- **`DictEditDrawer` 只读判断改用 `category`**: 原代码用 `code` 头字符判断与具体业务耦合, 改成读 `DICT_META[cat].readonly`.
- **删除合同详情页幽灵 `useDict("PAYMENT_METHOD")`**: 类目不存在 (正确名 `CONTRACT_PAYMENT_METHOD`), 永远返回空数组; 改成直接用 `PAYMENT_METHOD_MAP` (覆盖全部 4 个枚举值).
- **建字典 code 正则放宽**: `/^[A-Z][A-Z0-9_.]*$/` (允许点号), 与存量树形 code (如 `R2.30`) 对齐; 前端 `CreateDictDrawer` 的 zod 校验同步.

### 字典种子双源合一

- 新增唯一定义源 `scripts/shared/dict-defs.ts`, `prisma/seed.ts` 与 `scripts/shared/seed-dicts.ts` 都从它 import, 消除此前 6 条 SERVICE_TYPE label 漂移.
- 移除已下线的 `CUSTOMER_STATUS` (v0.5.0) 与从未进白名单的 `PROJECT_STATUS`. 保留 `PERSONNEL_CERT_TYPE` (人员证书模块预留, 仅 legacy 分支可读).
- 字典 `ALLOWED_DICTIONARY_CATEGORIES` / `BUSINESS_CATEGORIES` 加 `EDUCATION_LEVEL` (员工-最高学历) 与 `CONTRACT_TYPE` (员工-合同类型), 重新归类为业务域.

### 文档同步

- `docs/user/USER_MANUAL.md` §3.1/§3.2 EXPERT·OPS 矩阵、§12.2 角色页只读说明、§12.4 字典 9 类只读规则.
- `docs/architecture/DESIGN-v3.md` §3.1 OPS、§3.2 矩阵同步 v0.18.1.
- `docs/ops/dictionary-maintenance.md` 整体重写: 单点真源改 `dict-defs.ts`、3 处加类目清单、code 正则、`refreshDict` 已知限制.

### 影响 / 兼容性

- EXPERT: 不能登记回款 / 记录催收; OPS: 不能新建/编辑客户. 走现有 `Authority` 自动隐藏按钮, 但旧 IFLOW 直接命中会被 service 拒 (403).
- 字典前端: 9 类只读类目立刻禁用所有写按钮 (历史数据不受影响).
- DB schema / migrations: 无变化 (纯 role 矩阵细化 + 字典 schema 旁路拒绝, 与 v0.18.0 同).

## v0.18.2(2026-08-02) 修复 deploy.sh 的 npm ci devDeps 漏装

v0.18.1 首次部署失败定位: 服务器 `.env` 设了 `NODE_ENV=production`, `deploy.sh:71 set -a; . ./.env` 会把它注入 npm ci 的环境, 而 npm 看到 production 会自动 omit=dev, 把 `prisma / tsx / vitest / eslint` 等 devDependencies 全部跳过安装。表现是 `npx prisma generate` 临时下载 prisma 找不到 `prisma/config` 模块 → `Failed to load config file`。

v0.18.0 部署时靠 prisma 在 node_modules 残留, 没暴露; v0.18.1 那次 `npm ci` 把残留清掉了, 才触发。

### 改动

- `scripts/prod/deploy.sh` 在 `npm ci` 前 `save_NODE_ENV="$NODE_ENV"; unset NODE_ENV`, 调用完后 `export NODE_ENV="$save_NODE_ENV"` 还原 (供 `next build` 与 systemd runtime 用 production 语义)。
- **不动 `.env` / `.npmrc`**: `NODE_ENV=production` 是运行时配置 (Next + systemd), 不能改。

### 验证

- 服务器手动 `unset NODE_ENV && npm ci` 后 `node_modules/.bin/prisma` 出现, `prisma generate` 通过。
- 本机重启 `npm run typecheck / lint / test` 全绿 (86 文件 / 661 用例)。

## v0.18.3(2026-08-02) ADMIN 可在 /admin/roles 直接调整角色权限 (运行时真源由代码矩阵翻到 DB)

v0.18.0 / v0.18.1 把权限矩阵收紧 + 把 `/admin/roles` 改成只读, 当时的口径是「运行时真源 = lib/permissions.ts 硬编码矩阵, DB 副本仅展示」。本版本反转这个口径: **运行时真源改为 DB `Role.permissions`**, admin 可在 `/admin/roles` 直接编辑 (含系统角色), 保存后 ≤2s 内全员生效. 自定义角色 (createRole) 仍未开放, 单独再做.

### 真源翻转

- `lib/permissions.ts`: 顶部 `ROLE_PERMISSIONS` 改为 seed bootstrap + DB 不可用兜底, 新增 `runtimePermissions` 进程级缓存; `hasPermission` / `requirePermission` 先查缓存, 查不到回退矩阵. 导出 `setRuntimePermissions` / `clearRuntimePermissions` / `_resetRuntimePermissionsForTests` 给上层调用.
- `lib/auth.ts`: `session` callback 每次请求 `loadRolePermissions(roleCode)` 从 DB 拉当前权限 (2s TTL rolePermCache), 灌进 `runtimePermissions` 并挂到 `session.user.permissions`. DB 不可用时 fallback 到 `ROLE_PERMISSIONS` (避免一个 DB 抖动让全员 500).
- 现有 173 处 `requirePermission(roleCode, ...)` 调用 **零改动** — 签名不变, 行为变化是透明的.
- `scripts/shared/seed-roles.ts` 不动: 仍然把 `ROLE_PERMISSIONS` upsert 到 DB, 兼容 fresh DB bootstrap.

### `/admin/roles` 编辑入口

- 列表页: 行操作加 **「编辑权限」** → `/admin/roles/[id]/edit`; Alert 文案从「运行时真源是代码矩阵」改为「运行时真源是 DB, 编辑后 ≤2s 全员生效」.
- 详情页: 加 **「编辑权限」** 按钮跳编辑页; 副标题展示更新时间, 方便 audit 对照.
- 新增 `/admin/roles/[id]/edit` 编辑页:
  - 名称 / 说明: `<Input>` + `<Input.TextArea>` 受控 (覆盖范围跟现有 API 一致).
  - 权限矩阵: 复用 `components/admin/permission-matrix.tsx` (早已支持 `onChange` / `readOnly`).
  - ADMIN 角色: 顶部黄色 Alert 提醒 [角色] 资源的读+改必须保留, 否则保存被服务端拒; 客户端先做 disabled 兜底.
  - dirty 检测 + 保存按钮 disabled; 保存 → `PATCH /api/roles/[id]`, 成功后 toast + 跳详情.

### `updateRole` service 安全护栏

- 去掉 v0.18.0/0.18.1 的「系统角色 permissions/code 不可改 → 403」拦截. 现在 admin 可改任意角色, 含 5 个系统角色.
- **ADMIN 锁死护栏**: ADMIN 角色 permissions 必须保留 `RESOURCE.ROLE` 的 `READ + UPDATE`. 缺失任一即 `403 FORBIDDEN 锁死护栏` — 否则后续无人能调回 (含你自己).
- **空 permissions** → `400 VALIDATION_FAILED 权限不能为空`.
- **code 改名去重**: 改成已存在 → `409 角色代码 X 已被使用`. 系统角色 code 改成 `RoleCode` 联合外的值 → `400 系统角色代码必须是 ADMIN/SALES/FINANCE/OPS/EXPERT 之一` (避免运行时崩).
- **等价 permissions / 仅改名** → 不触发缓存失效 (permissionsEqual 函数判定).

### 缓存失效策略 (≤2s 全员生效)

每次 `updateRole` 检测到 permissions 或 code 真有变化:
1. `prisma.user.findMany({ roleId })` → 拿所有活跃用户 id.
2. `prisma.user.updateMany` → 所有这些用户 `roleVersion + 1` (用户能感知到 epoch 变化).
3. 对每个用户 `invalidateAuthCache(uid)` 清 2s `userCache` — 下个请求 jwt callback 重读 DB.
4. `invalidateRolePermCache(existing.code)` + (如 code 改名) `invalidateRolePermCache(updated.code)`.
5. `setRuntimePermissions(updated.code, newPerms)` 立即让本进程生效 — 即使其他用户的 userCache 还没失效, 他们访问的 service 也会读到新权限.

`deleteRole` 同步清 `clearRuntimePermissions(code)` + `invalidateRolePermCache(code)`, 避免残余权限被后续请求看到.

### 旧行为的兼容

- 5 个 `dev:test` 账号 (`admin/sales/finance/ops/expert`) 登录后看到的权限与之前完全一致 — 因为 seed 把 `ROLE_PERMISSIONS` 写到了 DB, session callback 从 DB 读到的就是同一份.
- `tests/permissions.test.ts` 10 条硬编码矩阵断言原样通过.
- `createRole` 仍 `403 FORBIDDEN` (自定义角色另行单独做, 不是本次范围).

### 测试

- 新增 `tests/unit/server/role-update.test.ts` (15 条): 锁死护栏 / 空权限 / 缓存失效 / code 改名护栏 / 审计字段 / `deleteRole` 清缓存.
- 新增 `tests/permissions-runtime.test.ts` (7 条): `setRuntimePermissions` / `clearRuntimePermissions` / `_resetRuntimePermissionsForTests` 单测, 含 DB-only 自定义角色场景.
- 全量 `vitest run`: 88 个文件 / 683 条用例全绿.
- E2E 通过 dev server + curl 走通: admin 登录 → PATCH SALES → 重登 sales 看新权限 → restore → ADMIN 锁死护栏 403 → 空权限 400 → code 改名冲突 409 → code 改名超联合 400 → 全链路 SALES 用户 `roleVersion` 从 2 → 3.

### 影响 / 兼容性

- 行为变化对用户透明: 5 个 dev 账号登录后看到的菜单/按钮与之前完全相同 (DB 与旧硬编码矩阵完全对齐).
- admin 的「新能力」: 直接调权, 不再需要改 `lib/permissions.ts` + 发版 + 跑 seed. 风险面更广, 因此同时上了 ADMIN 锁死护栏.
- DB schema / migrations: 无变化 (纯运行时逻辑).
- 现有 173 处 `requirePermission` 调用零改动 (签名兼容).

---

## v0.16.0(2026-08-02) 部署架构迁移 — native systemd 主路径

部署耗时从 ~14 分钟压到 30s–2min,根因 3.5GB ECS 内存被 dockerd (1.7GB) + hermes-agent (0.5GB) 吃掉大头,build 阶段只能 swap。

变更:
- **`scripts/prod/deploy.sh`** 全面重写:native `next build`(复 `.next/cache/` 走 Turbopack 增量)替换 `docker build`;`systemctl restart qt-app.service` 替换 `compose up -d app`
- **`scripts/prod/rollback.sh`** 重写:默认 native 回滚(`git checkout + 增量 build`);`--docker` flag 切回 docker 应急
- **`scripts/prod/switch-to-native.sh`** (新增):首次切 native 的一键脚本,自动停 docker qt-app、enable systemd、smoke test、备份 `docker-compose.prod.yml.bak-pre-native`
- **`ops/qt-app.service`** 同步:跟实际部署一致(User=root + 直接 node 启动)
- **postgres / minio 仍留 docker**:数据卷 `/opt/qt/docker-data/` 不动
- **`npm ci` 智能跳过**:仅在 `package.json / package-lock.json / patches/ / prisma/` 变化时跑,常规部署 0s
- **release:publish / prisma migrate deploy** 也走 native,不再 docker run --rm
- **`docker image prune` KEEP=1** (`qt-app:latest` DEPRECATED): 留 1 版给 `--docker` 应急用

性能 vs 原架构:
| 改动类型 | 原 docker deploy | 新 native deploy |
|---|---|---|
| 纯文档/注释 | ~14min | ~30s |
| 改 lib 工具 | ~14min | ~1-2min |
| 改 prisma schema | ~15min(需重 build) | ~2-3min(client 重生)+ migrate |
| 改 package.json | ~15min | ~1min + npm ci |
| Lockfile 大变 | ~15min | ~3min(npm ci) |

回滚:
- 上一版本:`bash scripts/prod/rollback.sh`(默认)
- 任意 commit: `bash scripts/prod/rollback.sh --to <sha>`
- 应急到 docker: `bash scripts/prod/rollback.sh --docker`

详细文档: [docs/ops/deploy-current.md](docs/ops/deploy-current.md)

---

## 重大里程碑

- **v0.15.0(2026-08-01)**: 强制单点登录 — User 加 sessionVersion 字段,登录时 +1, jwt callback 校验不等时返 null; 旧设备的 JWT 立即失效; admin 可在员工详情页"踢出所有设备"按钮主动让某用户下线。渐进式动迁(只影响 deploy 后新登录,旧会话不受打扰)
- **v0.14.0(2026-08-01)**: 消息中心全面优化 — 行级去重(entityKey + @@unique + skipDuplicates)压 58% 增长;MessageArchive 归档表 90d cron + admin 查看页(/admin/messages);SSE 端点 + 进程内 hub + 5s kick 调度把通知延迟从 60s 压缩到 ≤5s;i18n 系统升级支持参数占位符;Bell badge overflowCount=99+ 上限;UI 新增"清空已读"批量按钮。详细见 README 「最近更新」v0.14.0 段
- **v0.10.2(2026-07-17)**: 业务不变量与行级隔离修复 — R-08 开票上限补 PENDING_FINANCE 口径 + submit/issue 复检 + 锁合同行消竞态;EXPERT 行级隔离生效(`isRowRestricted`);账龄统计越权;红冲"已开票"口径统一(`INVOICE_ISSUED_AMOUNT_STATUSES`);raw 软删附件 404 + presign-upload 归属校验;with-profile 接入"最后 ADMIN"护栏,详见 README 「最近更新」v0.10.2 段
- **v0.10.1(2026-07-13)**: 安全与并发修复 — 密码重置链路加固 + 文件下载代理审计/响应头 + 回款确认 FOR UPDATE + advisory lock + 合同总额调小锁行 + Zod 错误脱敏,详见 README 「最近更新」v0.10.1 段
- **v0.10.0(2026-07-11)**: 登录安全加固 — 限速 + 失败计数锁定 + 审计日志 + 自服务密码重置 + 开放重定向 URL 白名单;新增 `User.mustChangePassword / failedLoginCount / lockedUntil / lastFailedLoginAt / roleVersion` 5 字段 + 新表 `PasswordResetToken`(migration `20260711_login_security_hardening`),详见 [docs/history/security/login-security-review-2026-07-11.md](docs/history/security/login-security-review-2026-07-11.md) 与 README 「最近更新」v0.10.0 段
- **v0.9.7(2026-07-08)**: 日期与日期时间显示/导出统一为 `YYYY-MM-DD` 风格 — `lib/format.ts` 切到本地时区 + 18 处 `toLocaleDateString/toLocaleString('zh-CN')` 改走中央 helper;空值回退(`""` / `"—"` / `"-"`)按各调用点原地保留
- **v0.8.2(2026-07-04)**: 回滚 9a48265 (CI 暴露 schema migration 冲突, 19 个代码/lib 文件 + 3 migration 目录回退到 ced7665) + README 乱码修复(从 v0.8.1 还原 blob + 追加修复叙事段) + 删 CI/GitHub 自动部署 (改回本地开发 + 运维手动部署)
- **v0.8.0(2026-07-03)**: 报表中心 PDF 5 字段对齐 + Excel 多 sheet + 移除自动生成 (cron 删了, 走手动) + 文件名时间戳 (YYYY-MM-DD_HHMM)
- **v0.6.0(2026-06-29)**:cron 静默失败 9 个月事故复盘 (242 个合同 269 万应收恢复) + reopen API + force 旁路 + cron-healthcheck 自检 + 强关 7/3/1 醒目文案 + postmortem reopen vs force 业务选择指南 + Timeline icon 对称 + serviceTypeLabel helper + by-region Tooltip
- **v0.5.1+(2026-06-29)**:统计区间月度/季度/年度切换 + dashboard 客户统计口径重命名 + system actor seed + 合同 owner 默认值 + 证书页 bug + 迁移漂移恢复 + AI 团队配置 + 清理 18 个孤儿脚本/lib 文件
- **v0.5.1(2026-06-29)**:Excel 导出文件名国际化 + 合同选择器显示合同总额
- **v0.5.0(2026-06-29)**:客户状态机下线(硬删, BREAKING; 5 态/4 规则/撤销横幅 全删; Customer 表无 status)
- **v0.3.0(2026-06-23/24)**:企业资产库下线 + 统计分析 round-2 收尾 + 合同 7→3 状态机 + 项目/工作流模块删除
- **v0.2.0(2026-06-22)**:合同/项目收紧 + 业务纯化
- **v0.1.0(2026-06-11)**:上线前清理 — 清空 136 个 lint warnings,登录页 + 顶部导航品牌化,统一仓库 `core.autocrlf=false`
- **v0.1.0-rc.1**:MinIO 接入(presign upload/download + Attachment 表 + CORS);Docker 合并为单 image;合同/发票上传/预览/下载/删除端到端打通
- **P3**:RLS 策略 + 备份脚本 + Vercel Cron(原通知三通道已合并到站内信)
- **P2**:领域事件总线 + 4 个定时任务 + 统计分析 + xlsx 导出 + 软删除
- **P1**:四大模块 CRUD + 16 条跨模块校验 + 27/27 e2e
- **P0**:项目脚手架 + 登录 + 字典种子 + 5 角色权限

## 详细变更

### v0.15.0(2026-08-01) 强制单点登录

- **User 新增 `sessionVersion Int @default(0)` 字段**,migration `20260801151832_user_session_version`
- **登录时 +1**:`authorize()` 成功后 `prisma.user.update({ data: { sessionVersion: { increment: 1 } } })`, 用新值签发 JWT
- **JWT 携带 `sessionVersion`**:`lib/auth.ts` declare module "next-auth" JWT/Session/User 都加上
- **jwt callback 校验**:`loadActiveUser` 缓存(2s TTL)多查 `sessionVersion` 一列,**不增加 DB 请求数**; `token.sessionVersion !== u.sessionVersion` 返 null
  - 校验失败 → NextAuth 把 null 当无 session → 重定向到 `/login?error=SessionRequired`
  - 缓存命中最多 2s 延迟,实际生效几乎实时
- **前端提示**:`app/login/login-client.tsx` `useEffect` 监听 `?error=SessionRequired` 或 `?reason=session-revoked`,显示"您的账号在另一台设备登录,已自动登出。如非本人操作,请尽快修改密码"
- **Admin 主动踢人**:
  - service `kickUserSessions(actor, targetUserId)` (server/services/user.ts): `+1 sessionVersion` + 写 `USER_KICK_SESSIONS` audit + 调 `invalidateAuthCache` 清缓存
  - API `POST /api/admin/users/[id]/kick-sessions` (admin 限定, USER.UPDATE 权限)
  - UI 按钮 `/admin/users/[id]` 页面 "踢出所有设备" (DisconnectOutlined 图标, danger 风格) + 二次确认 Modal, 成功后 mutateUser 刷新
- **不动 roleVersion** (已存在但未启用, 职责留给"角色变更失效"用)
- **不动 mustChangePassword** (独立流)
- **不重发事件到旧设备** (新设备 +1 时不通知旧设备, 用户下次访问自动跳登录页; 复杂度低)

测试:
- `tests/unit/lib/auth.test.ts` (新, 4 用例):
  - `normalizeEmployeeNo` trim + toLowerCase + null/undefined
  - `invalidateAuthCache` 不抛
  - `prisma.user.update({ sessionVersion: { increment: 1 } })` SQL intent 验证
  - 完整 jwt callback sessionVersion 校验在 e2e 覆盖 (tests/api/auth-*.test.ts)

验证:
- typecheck 0 / lint 0 / test **84 files / 643 tests 全过** (新增 4 个 auth 测试)
- 渐进式动迁: 部署后只影响新登录的设备, 现有已登录用户 JWT 仍是旧 sessionVersion (default 0), 仍匹配, 不受打扰

### v0.14.0(2026-08-01) 消息中心全面优化

#### 行级去重 (PR 2)
- Prisma schema: Message 新增 `entityKey String?` (业务实体键 `type:linkId`) + `@@unique([entityKey, receiverUserId])` (NULL 多行不冲突);migration `20260801132108_message_entity_key_dedupe` 一次性 backfill 4482 条历史 link.id 为 entityKey + `keep_min` 去重
- `server/events/bus.ts`:`DomainEvent.entityKey?` 可选字段;`createMany({ data, skipDuplicates: true })` 作 @@unique 兜底
- 5 个 emit 调用点显式传 entityKey: stale-contract × 2 / certificate-expiry-check / runner × 2 / payment
- `server/services/message.ts`: 新增 `clearReadMessages(user)` — 批量 deleteMany + 单条 `MESSAGE_CLEAR_READ` audit
- `app/api/messages/read/clear/route.ts`: POST 一键清空接口
- UI: `/messages` PageHeader 加"清空已读"按钮(带二次确认);Header drawer 在 inbox 全已读时显示"清空"链接

#### 归档 (PR 3)
- 新 `MessageArchive` 表 (append-only): id, receiverUserId, type, title, content, link, entityKey, readAt, createdAt, **archivedAt**
- migration `20260801132739_message_archive`
- `server/jobs/message-archive.ts`: `runMessageArchive(now)` — 找 `readAt != null && readAt < (now - 90d)` 的消息(BATCH 1000)→ $transaction: `messageArchive.createMany({ skipDuplicates })` + `message.deleteMany`;env `MESSAGE_ARCHIVE_AFTER_DAYS` 覆盖默认 90
- `server/jobs/runner.ts`: 在 `runAllJobs` 末尾注册 `message-archive` (与现有 5 个 job 同过 hourly tick)
- `app/api/admin/messages-archive/route.ts` + `app/(app)/admin/messages/page.tsx`: ADMIN 专属只读页(月份过滤 + ProTable,列含类型/标题/内容/接收人/链接/创建/归档时间)
- `server/services/message.ts`: `listArchivedMessages` 显式校验 `roleCode === "ADMIN"` (兜底 403)

#### SSE 实时通知 (PR 4)
- 新 `app/api/messages/stream/route.ts`: GET, runtime=nodejs, maxDuration=3600, dynamic=force-dynamic, 25s 心跳 `:keepalive`, 立即推 `event: ready`
- 新 `server/notifications/hub.ts`: 进程内 in-memory `Map<userId, Set<Subscriber>>` + `subscribe / broadcastKick / broadcastKickAll`
- 新 `server/notifications/scheduler.ts`: 5s setInterval `broadcastKickAll`;globalThis 哨兵防 Next.js dev hot-reload 重复启动;`interval.unref()` 不阻塞进程退出
- 新 `lib/use-message-stream.ts`: EventSource hook, `onKick` callback;卸载自动 close
- 新 `lib/logger.ts`: 轻量 debug/info/warn/error,无外部依赖
- `components/dashboard-shell.tsx`: 60s polling 之后挂 `useMessageStream onKick = loadUnread + (drawerOpen ? loadMessages)`;60s polling 保留作为 EventSource 失败的兜底
- `ops/nginx/qt-biz.conf`: 加 `/api/messages/stream` SSE 块 — `proxy_buffering off`, `proxy_cache off`, `proxy_read_timeout 1h`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`

#### UI 微调 (PR 1)
- `components/dashboard-shell.tsx`: Bell badge 加 `overflowCount={99}`, 超过显示 `99+` 避免 4 位数压力
- `lib/i18n.ts`: `format()` 占位符替换 + `getT`/`useT` 接受 `params`;加 `messages.toast.markedRead` (zh/en)
- `app/(app)/messages/page.tsx`: 硬编码 `msg.success(\`已标记 ${n} 条消息为已读\`)` 改用 `t("messages.toast.markedRead", { n })`

#### 验证
- typecheck 0 errors / lint 0 warnings / **test 83 files / 639 tests 全过** (新增 11 用例: events-bus skipDuplicates + message clearRead + message-archive cron + notifications-hub)
- 生产数据验证: migration 后 entityKey backfill 4482/4482 = 100% 覆盖, zero (entityKey, receiverUserId) 重复行
- 部署注意: 服务器 `sudo cp ops/nginx/qt-biz.conf /etc/nginx/conf.d/qt-biz.conf && sudo nginx -t && sudo systemctl reload nginx` 让 SSE block 生效

### v0.13.9(2026-08-01) KPI 口径说明与全站 tooltip/subtitle 批量校正

- **KPI 标题 ⓘ 口径**(dashboard/page.tsx):对照 server/services/statistics.ts + lib/invoice-amounts.ts + prisma/schema.prisma 实际实现, 4 个 KPI tooltip 描述与代码一致:
  - 客户总数:`deletedAt IS NULL` + `本期新增按 createdAt`
  - 合同总额:`status IN [ACTIVE, CLOSED]` + `isLegacyZeroAmount = false` + `signDate` + `totalAmount` (含税)
  - 已开票额:口径 `INVOICE_ISSUED_AMOUNT_STATUSES = [ISSUED, RED_FLUSHED]` (v0.10.2 起统一);RED_FLUSHED 原票按 +A 计入,冲票 ISSUED 按 -A 计入,一对红冲净额归零;DRAFT/PENDING_FINANCE/REJECTED/VOIDED 不计
  - 已回款额:`status IN [CONFIRMED, RECONCILED]` + `receivedAt`;PLANNED/REFUNDED/CANCELLED 不计

- **账龄 KPI ⓘ**:补 `dueDate` 缺时 fallback 到 `actualIssueDate` + 应收 = 发票金额 − 已回款 (>0.01 元才计入) + 超期公式 + 两种基准的语义差异 (due = 合同违约;issue = 账龄流转)

- **全站 tooltip/subtitle 批量修正**(9 处,详见 commit fc7aa0b2):
  - `customers/new` subtitle:删除 v0.5.0 已硬删的 "进入洽谈中状态" 误导句
  - `admin/users/[id]/edit` 姓名字段:删除错位的 tooltip(之前说"不可修改",但姓名字段可编辑)
  - `invoices/new` FormSection:"已生效或执行中" → "生效中 (ACTIVE)"(合同 enum 实际只有 DRAFT/ACTIVE/CLOSED)
  - `invoices/new` 剩余可开票额度 hint:"含草稿/待审" → "草稿/待审/已开/红冲"(INVOICE_LIMIT_COUNTED_STATUSES 实际 4 个状态)
  - `admin/trash` subtitle:删除 v0.3.0 已删的 "项目、工作流模板"
  - `dashboard` subtitle:加 permHint ⓘ 说明
  - `lib/i18n aging.subtitle`:"按发票/到期日" → "按开票日/到期日"
  - `invoices/new` subtitle:"提交后由财务审核" → "保存后可在详情页提交财务审核"(保存只是 DRAFT)
  - `contracts/[id]/edit` subtitle:补 "止期必须晚于起期, 否则无法保存" 约束

**版本号**: `0.13.8` → `0.13.9` (patch bump,纯文档/UI文案,无 schema / API 契约变更)

**部署说明**: 无 migration, deploy.sh 常规流程。release:publish 自动写 AppRelease (覆盖 b53ccecd + fc7aa0b2 共 2 个 docs commit), 用户登录弹窗展示。

### v0.13.8(2026-08-01) 部署链路优化:远端触发 + preflight + 一键回滚

- **抽出公共库** `scripts/prod/_lib.sh`: `log` / `log_warn` / `log_err` / `log_ok` / `preflight_check` / `smoke_test` / `require_root_or_docker`,`deploy.sh` 和 `rollback.sh` 通过 self-rewrite 护栏把它复制到 `/tmp` 再 source(避免 self-rewrite 路径丢函数)。
- **`deploy.sh` 加 preflight**(替换原来散落的 echo): 检查 `.env` 含 8 个关键 key + git 干净 + 磁盘 ≥3G + 可用内存 ≥1500MB(warn) + `qt-postgres`/`qt-minio` 容器健康。任一硬失败即 exit 1,给出可操作修法。
- **`deploy.sh` 持久化日志**: 每次输出同时写到 `/var/log/qt-deploy.log`(`DEPLOY_LOG=: ` 关闭);`smoke_test` 由 `_lib.sh` 提供,失败时提示跑 `rollback.sh`。
- **新增 `scripts/prod/remote-deploy.sh`**: 本地 Mac 一键触发远端 deploy。默认读 `~/Downloads/QT.pem` (或 `~/.ssh/qt_deploy.pem`),目标主机配在 `.deploy-target` (gitignored),远端 `tmux` hold 会话跑 deploy.sh + 本地 `capture-pane` stream `[remote]` 前缀日志 + 退出码回传。`--dry-run` 只显示 ssh 配置。
- **新增 `scripts/prod/rollback.sh`**: 默认切到上一版; `--list` 看历史, `--to v0.13.6` 指定版本, `--skip-smoke` 紧急跳过。切完跑 `smoke_test`,失败自动回滚到切之前状态。
- **文档拆分**: 原 `docs/ops/deploy-ecs.md` (2077 行, 累计 v0.1.0~v0.13.7 所有部署记录 + 事故复盘) 移到 `docs/ops/deploy-history/v0.1.0-to-v0.13.7-deploy-records.md`;日常部署文档重写为 `docs/ops/deploy-current.md` (130 行)。`docs/README.md` 文档地图同步更新,`AGENTS.md` 加 Deploy Quick Reference 段。
- **`.gitignore`**: 新增 `.deploy-target` / `.deploy-target.*` / `*.pem.local` (模板是 `.deploy-target.example`,已 commit)。
- **`scripts/prod/deploy.sh` 内部清理**: 移除冗余 `echo`,历史教训注释从函数体移到 `_lib.sh` 顶部注释块(单一来源),236 → 239 行但**可读性提升**(原 50% 行是历史注释)。


### v0.13.7(2026-07-31) 合同编辑支持管理员变更签订人 + 依赖升级

- **合同编辑页新增「签订人」字段**: 管理员可搜索改为任意在职员工 (代录修正场景); 非 admin 只读展示, 提交时剥离该字段。服务端与负责人变更同口径: 非 admin 改为他人 422, 目标员工非 ACTIVE 400, 传现值无害放行; 变更纳入 `CONTRACT_UPDATE` 审计 diff (`server/services/contract/crud.ts`)。
- **校验 schema**: `contractUpdateSchema` 不再剔除 `signerId`; `customerId` 仍不可更换 (service 层显式丢弃)。
- **依赖升级**: next 16.2.7→16.2.12 / prisma 7.8.0→7.9.1 / eslint 9.18→9.39.5 / next-auth 4.24.14→4.24.15 / tsx 4.23.1 等; 新增 `overrides` 加固 (brace-expansion / nodemailer / postcss / sharp / exceljs→uuid); eslint 忽略 `docker-data/`。
- **测试**: `contract-update-validation` 改写原"signerId 剔除"用例, 新增 4 例 — admin 变更生效 / DISABLED 员工 400 / 非 admin 422 / 传现值放行 (全套 623 tests 通过)。

**版本号**: `0.13.6` → `0.13.7` (patch bump)

**部署说明**: 无 schema 变更、无新 migration,`deploy.sh` 常规流程。

### v0.13.6(2026-07-29) 统计分析 4 页视觉 + 布局改版

> 与 v0.13.5 dashboard 改版同一语言:KPI 图形化(icon + progress)、风险/核心信息前置、删重复内容。纯前端,数据获取与 API 不变。

- **overview**: 移除「客户区域分布」section(与 dashboard 完全重复);「合同/开票/回款趋势」提为唯一主图;`StatGrid columns={5}`(仅 4 项)修为 4;KPI 加 icon/progress;修 `prefix:"¥"` + `formatCurrency` 双 ¥ 折行。
- **by-region**: 删除常驻 `Alert`(默认本年度说明并入 subtitle);KPI 加 icon/progress;图表/明细表/Top N 不动。
- **aging**: `QueryFilter` 改默认折叠(原 6 字段常驻展开,移动端占满首屏);`AgingSummary` 同步去双 ¥。
- **performance**: 4 个同构柱状图(合同额/已开票/已回款/合同数)合并为单图 + `Segmented` 切换,员工固定配色(employeeColorMap)原样保留;窄屏卡片标题去指标名防换行;KPI 加 icon/progress;明细抽屉不动。

**版本号**: `0.13.5` → `0.13.6` (patch bump)

**部署说明**:无 schema 变更、无新 migration、无 API 变更,`deploy.sh` 常规流程。

### v0.13.5(2026-07-29) 工作台视觉 + 布局改版

> Dashboard 首屏信息层级重排:风险信号前置、图表不再独占整行、KPI 图形化。纯前端改动,数据全部来自现有 `/api/dashboard/summary` + `/api/statistics/aging/dunning/summary`。

- **头部**: 月/季/年 `Segmented` 移入 `PageHeader` actions;区间日期 + 本月/季/年 Tag 收成一行,权限提示收进 ⓘ Tooltip(原独立 HintBox 行删除)。
- **KPI 区**: 4 卡加图标(客户/合同/开票/回款),开票率与回款率加卡片底部细进度条;`StatGrid` 的 `StatItem` 新增可选 `icon` / `progress` 属性(其它使用方零影响)。
- **待办预警条(新)**: 待开票(PENDING_FINANCE)、90+ 账龄金额、催收中合计、法务介入,仅非零项渲染,色块左边框 + 点击跳 `/invoices` / `/statistics/aging`。
- **布局**: 镇街柱状图 24 栏 420px → 16 栏 320px(移动端 260px);合同状态由文字行改 `@ant-design/charts` Pie donut(8 栏,状态语义配色,总数入副标题);开票/回款概况 12/12 分栏,每个状态下加金额占比细条;Top 5 客户行内加合同额占比条形背景(以第一名为 100%)。
- **账龄**: 90+ 卡片金额 >0 时红框红底 + 左红边强化。

**版本号**: `0.13.4` → `0.13.5` (patch bump)

**部署说明**:无 schema 变更、无新 migration、无 API 变更,`deploy.sh` 常规流程。

### 部署提速: Dockerfile 换国内源(未发版,随下次构建生效)

> v0.13.7 部署实证: 依赖升级导致缓存全破时构建 25 分钟, 瓶颈全在 ECS 拉外网 — npm 官方源 8KB/s、apk dl-cdn ~250s、daocloud docker mirror ~150KB/s。本次只改 `Dockerfile`, 不改应用行为、不带版本号, 下次 `deploy.sh` 构建自动生效。

- **apk 换阿里云源** (deps/build/runner 三阶段): `dl-cdn.alpinelinux.org` → `mirrors.aliyun.com`, 服务器实测 16 包 5.6s (原 ~250s)。
- **npm 换 npmmirror CDN**: `npm ci --registry=https://registry.npmmirror.com --no-audit --no-fund`, 实测 99 包 6.4s (官方源 8KB/s); 整项目 `npm ci` 预计 387s → 1-2min。
- **BuildKit npm 缓存挂载** (`--mount=type=cache,target=/root/.npm`): lockfile 变化时只下载增量 tarball, npm 缓存不再随镜像层作废。
- **docker registry mirror**: 公共 mirror (1panel/rat.dev) 实测不可用; 已配阿里云个人加速器 `2yeh01gi.mirror.aliyuncs.com` 为首选 (daemon.json, reload 生效), daocloud 兜底; 实测 alpine 拉取 ~2.5x 提速。基础镜像仅 digest 变化时重拉, 影响偶发。

### 部署脚本改进(未发版,随下次部署生效)

> 以下为纯 `scripts/prod/deploy.sh` 运维改动,不改应用行为、不带版本号,随下一次 `deploy.sh` 的 `git pull` 生效(re-exec 护栏保证新脚本完整执行)。

- **构建零停机首选**(`227e2f9e`):内存兜底从"无条件停 qt-app"改为首选全部容器在线构建,仅当构建被 OOM Kill(exit=137)才停 qt-app(不够再停 PG/MinIO)重试一次。此前每次部署都有整个 build 时长(~4 min)的停机(v0.13.4 部署实证)。
- **自我改写护栏**(`3635c8ec`):脚本在任何动作前复制自身到 /tmp 并 re-exec 稳定副本,防止 `git pull` 中途更新 deploy.sh 自身导致 bash 按旧字节偏移续读、静默跳过步骤(v0.13.2 部署实证,release:publish 段曾被整段跳过)。

### v0.13.4(2026-07-29) 更新日志列表取消重要置顶

> `/releases` 列表排序从 `important desc, publishedAt desc` 改为纯 `publishedAt desc`,重要更新不再置顶;`important` 仅保留弹窗视觉权重与未读首条选择(`getLatestUnreadRelease` 排序不变)。回归测试改为「旧且重要 vs 新且普通」断言不置顶。

**版本号**: `0.13.3` → `0.13.4` (patch bump)

**部署说明**:无 schema 变更、无新 migration,`deploy.sh` 常规流程。

### v0.13.3(2026-07-29) 更新日志完全自动发布 + 应用全 Docker 化

> 两件事:(1) 更新日志取消手工"发布更新"功能,完全自动发布;(2) 应用从 native systemd 迁移到全 Docker 部署。

**更新日志:移除手工发布入口(feat,破坏性)**

- 删除 `/admin/releases` 管理页、「发布更新」菜单项、`POST /api/app-releases`(创建)、`PATCH/DELETE /api/app-releases/[id]`、`/api/app-releases/preview-from-git`。
- API 只保留只读:`GET` 列表/详情/`latest` + `POST [id]/read`;service 移除 `createRelease/updateRelease/softDeleteRelease`,写入唯一路径是 `scripts/release/publish.ts`(部署时一次性容器直写 Prisma)。
- 删除 `lib/validators/app-release.ts` 及其 schema 测试;i18n 清掉 admin 专用 `releases.*` key(保留用户时间线 `history.*` / `tag.important` / `release.popup.*`)。
- 想重新生成某版本更新日志:DB 软删旧记录后重跑 `release:publish`(幂等跳过逻辑不变)。

**部署:应用全 Docker 化(feat)**

- 根目录新增多阶段 `Dockerfile`(node:22-alpine:deps → build standalone → runner);runner 含全量 node_modules + scripts/lib/server 源码 + git,`migrate deploy` 与 `release:publish` 以一次性容器执行(`.git` 只读挂载)。
- `next.config.mjs` 加 `output: 'standalone'`;`lib/env.ts` 加 `SKIP_ENV_VALIDATION`(仅构建期跳过 fail-fast,运行时不变)。
- `docker-compose.prod.yml` 新增 `app` 服务(host 网络,`.env` 127.0.0.1 地址零改动);`deploy.sh` 改为:git pull → docker build → 容器内 migrate + release:publish → `compose up -d app`;镜像 tag 保留最近 3 版本,回滚秒级。
- `package-lock.json` 重新生成(原锁文件与 package.json 不同步);`npm ci --legacy-peer-deps` 对齐 pnpm 实际安装树。
- 灰度验证:服务器构建镜像 → 3001 并行烟测(含 cron run-all / release:publish 幂等)→ 切流 3000,native systemd qt-app 已 stop+disable(留作回滚)。

**版本号**: `0.13.2` → `0.13.3` (patch bump)

**部署说明**:无 schema 变更、无新 migration。本次部署首次走新 Docker 版 `deploy.sh` 全流程(自身即灰度验证后的正式路径)。

### v0.13.2(2026-07-29) 更新日志随部署自动发布

> 更新日志(AppRelease)此前全靠管理员在 `/admin/releases` 手敲发布;schema 里的 `source/gitFrom/gitTo/gitCommitCount` 字段和 `scripts/release/generate.ts` 是从未落地的遗留设计。本次重新设计为随部署自动发布:版本 bump → push → 服务器 `deploy.sh` 时自动生成并发布更新日志,用户登录即弹窗,零人工操作。

**自动发布链路(feat)**

- 新增 `scripts/release/publish.ts`:读 `package.json` 版本 → `git log <上一 release tag>..HEAD` → 过滤 `chore(release)`/`docs(release)` 发版噪音 commit → `lib/git-format.ts` 生成 title/summary/content → 幂等写 AppRelease(`source=GIT_COMMITS`,git 元数据补齐;任一 commit 带 breaking `!` 标记自动标重要)+ audit。发布人默认工号 `admin`,env `RELEASE_PUBLISHER_EMPLOYEE_NO` 可覆盖,回落第一个 ACTIVE ADMIN。
- `scripts/prod/deploy.sh` 在 build 成功后、restart 前自动执行 `npm run release:publish`;失败只 `[WARN]` 不阻断部署,可手动补跑。同版本已存在(含人工发布)则幂等跳过;想重新生成先在 `/admin/releases` 删除旧记录。
- 新增 `lib/release-plan.ts` 纯函数(噪音过滤 / important 判定 / tag 区间选择)+ `lib/git.ts#listReleaseTags()`;9 条新单测。

**管理页(feat)**

- `/admin/releases` 列表新增「来源」列:蓝色 Tag「自动生成」(tooltip 显示基于 N 条提交)/「手动」,i18n 中英镜像。手工发布 / 编辑 / 删除入口保留作兜底。

**版本号**: `0.13.1` → `0.13.2` (patch bump)

**部署说明**:无 schema 变更、无新 migration,`deploy.sh` 常规流程即可;部署后 v0.13.2 的更新日志由新链路自动发布(首个自动发布的版本)。

### v0.13.1(2026-07-29) 编辑开票页合同编号显示修复

> 编辑开票页「合同编号」显示的是 contractId(cuid)而非合同编号:`getInvoice` 只返回 Invoice 标量,而 Invoice 表无 `contractNo` 字段,前端 `contractNo ?? contractId` 兜底落空。查询 include 合同 `contractNo` 并平铺返回。无 schema 变更,无 API 契约变更(响应仅新增字段)。

**版本号**: `0.13.0` → `0.13.1` (patch bump)

**部署说明**:无 schema 变更、无新 migration,`deploy.sh` 常规流程即可。

### v0.13.0(2026-07-29) 员工档案每步独立保存 + 前端修复 + 开票税号放宽

> 员工档案向导支持每步独立保存(部分提交 + 乐观锁);修复一批档案前端真实 bug;确认开票移除"公司抬头必填税号"拦截;e2e 套件对齐登录页改版。无 schema 变更,无 API 契约变更(请求语义向后兼容)。

**员工档案:每步独立保存(feat)**

- 向导每步新增「保存本步」按钮:只校验并提交当前步切片(profile 字段按步切分,子表数组按步整体替换),保存后停留本页;最后一步「提交」仍是全量保存并返回详情页。
- 每次保存成功用响应里的最新 `updatedAt` 刷新乐观锁基线,连续分步保存不误报 409;409 覆盖确认弹窗在分步保存场景不跳转。
- 后端 `updateUserFullProfile` 乐观锁覆盖子表单保存:payload 只含子表(profile 字段为空)且带 `expectedUpdatedAt` 时,用条件 `updateMany` 显式 touch `updatedAt`,并发覆盖仍返回 409。
- 紧急联系人电话后端放行座机(`0xx-xxxxxxxx`),与前端校验对齐。

**员工档案:前端 bug 修复(fix)**

- 省市区级联受控失效:`Cascader` value 只由 initial 推导导致选择被回退;改内部 state + 按最深一级找回显路径,向导内用 `Form.useWatch` 取值,直辖市两级树回显正确。
- 详情页「重置密码」按钮从空实现接通完整 Modal(复用列表页 `POST /api/users/:id/reset-password`);HeroHeader 显示已上传头像;禁用/启用改 `message` + SWR `mutate`(去掉整页 reload)。
- 编辑向导头像回显:已有头像映射为 upload 列表项,删除列表项即清空头像(`avatarAttachmentId: null`)。
- `normalizeValues` 统一剔除 profile 的 null 值(服务端 null 初值 / 直辖市 `district: null` 会被 zod 拒绝,原路径保存必 400)。
- 新增身份证 / 紧急联系人电话 / 银行卡号格式校验;子表删除加 Popconfirm;向导头部移动端单列。

**开票(fix)**

- 确认开票(`→ ISSUED`)移除"公司抬头必须填写税号"的 422 拦截;R-09 现仅保留"电子发票号必须 20 位数字"。税号在新建/编辑表单本为选填,红冲 / PDF / 导出均按可空展示。

**e2e 套件修复(test)**

- 登录页改版后 16 个 spec 共 57 处过时选择器全部替换(placeholder `工号`/`密码` exact;按钮 accessible name 为带空格的「登 录」)。
- 修复 WebKit 水合竞态(`goto("/login")` 后补 `networkidle` 等待)、14 号 spec beforeAll 的 storageState ENOENT、3 处过时业务断言(「薪资」→「月薪(税前)」、「P5」exact、01.1 品牌断言改「欢迎登录」)。
- spec 12 新增「保存本步」断言(Step 1 / Step 4 分步保存 + 全量提交不弹 409)。

**测试**: Vitest 622/622(新增 7 用例:validator 6 + 乐观锁子表分支 1);e2e 01.1 / 12 / 14 三项目(chromium / iPad / iPhone)全绿;typecheck / ESLint 0 error。

**版本号**: `0.12.0` → `0.13.0` (minor bump, 每步独立保存新功能)

**部署说明**:无 schema 变更、无新 migration,`deploy.sh` 常规流程即可。

### v0.12.0(2026-07-28) 前端移动端适配强化

> 基于最新 UI 审查,对管理后台多个页面进行移动端/窄屏适配,覆盖详情、列表、弹窗、抽屉、搜索区、权限矩阵等场景,提升小屏设备可用性。无 schema 变更,无 API 契约变更。

**响应式详情与列表**

- `ProDescriptions` 响应式列数:角色详情、部门详情等详情页根据断点动态调整列数,避免窄屏下字段挤压重叠。
- 多张 `ProTable` 补齐 `scroll.x` / `sticky` / 小屏分页:证书、部门成员、发布、公告、消息等列表在窄屏下可横向滚动、表头吸顶、分页器适配。
- 操作日志快速区间、字典搜索框、新建角色模板选择器等搜索/筛选区在窄屏下自动换行或收缩,避免布局溢出。

**响应式弹窗与抽屉**

- `Modal` / `Drawer` 宽度改为响应式:公告、发布、字典、新建用户等弹窗/抽屉根据视口宽度动态调整,小屏下占满或接近占满宽度。

**权限矩阵与工作台**

- 权限矩阵窄屏下缩小列宽并隐藏资源 code,保留权限开关可读性。
- 工作台极窄屏隐藏权限提示,避免顶部提示条占用过多垂直空间。

**版本号**: `0.11.0` → `0.12.0` (minor bump, 前端移动端适配)

**部署说明**:无 schema 变更、无新 migration,直接重启 `next start` 即可生效。

### v0.11.0(2026-07-24) 合同 / 开票 / 回款 全模块逻辑审查修复(24 项)

> 对三个核心模块做了一轮完整代码逻辑审查并修复全部确认问题:P0 功能失效 4 项、P1 数据一致性 / 业务漏洞 12 项、P2/P3 不一致与健壮性问题若干。新增 24 个回归测试,全量 615 用例全绿。

**P0 功能失效**:
- 回款登记页「取消」按钮无效(`onCancel={() => goBack}` 未调用)
- 回款导出 Excel「关联发票号」列恒为空(listPayments select 缺 invoice 关系)
- SALES/EXPERT 无法取消自己登记的 PLANNED 回款(权限自相矛盾):cancel 改走 CREATE 权限 + 创建人校验
- 发票详情页「提交」按钮只有财务可见(服务端本就不限):销售可提交自己的草稿

**P1 数据一致性 / 业务漏洞**:
- `Invoice.dueDate` 补齐写入链路(validator → service → 新建/编辑表单「到期日」选填),账龄 basis=due 不再恒空
- 红冲票(负数票)禁止再作废 / 再红冲,净额自洽
- `updateInvoice` 状态门控 TOCTOU:非 admin 的 update 带 `status: "DRAFT"` 条件
- R-08 累计开票复检全部加合同行 `FOR UPDATE` 锁(create/update/submit/issue),并发不再超额;顺带消除 dummy update 污染合同 `updatedAt`
- 票号唯一性:P2002 → 422 友好报错,预校验与 DB unique 同口径(含软删行)
- 回款 confirm 可更正到账日 / 收款方式(修复预建回款 receivedAt=开票时间的账龄失真)
- 发票作废/红冲取消 PLANNED 回款补审计日志;admin 改 ISSUED 票金额自动同步预建回款
- issue 补 R-09 公司抬头税号强校验;驳回 / 开票站内信通知申请人(`INVOICE_ISSUED` / `INVOICE_REJECTED`)
- 合同创建/编辑补 `CONTRACT_CREATE` / `CONTRACT_UPDATE` 审计(操作记录 tab 不再空白)
- 新增「合同过期 + 回款足额但开票不足额」每日提醒 `CONTRACT_PAID_INVOICE_PENDING`(原三条路径的盲区)
- updateContract 税额重算改用事务内 locked 行;补 serviceType 字典校验;非 admin 显式指定他人负责人 → 422
- `nextBusinessNo` 支持传入外层 tx,修复回滚跳号

**P2/P3**:作废文案与 24h 窗口对齐、三个列表补 id 排序 tiebreaker、stale 阈值统一 Decimal+容差、逾期提醒浮点改 Decimal、金额入参 2 位小数+上限、到账日不得为未来、refund 清对账字段、publish-eligibility 补 READ 权限、死代码/拼写/过期注释清理。

**版本号**: `0.10.6` → `0.11.0` (minor bump, 含新功能:到期日字段、新消息类型、新提醒分支)

**部署说明**:
- 含 2 个新 migration(MessageType 枚举加 `INVOICE_ISSUED` / `INVOICE_REJECTED` / `CONTRACT_PAID_INVOICE_PENDING`),部署时执行 `npm run prisma:deploy`
- 行为变更注意:非 admin 不能再显式指定他人为合同负责人(前端表单已同步收窄);手工 PLANNED 回款计入登记预检(开票自动预建的不计入)

### v0.10.6(2026-07-23) 客户列表「来源」列替换为「联系人」列

> 客户管理列表表格不再展示「来源」(sourceChannel 字典),改为展示主联系人(`contactName · contactTitle`),与导出 Excel、详情 PDF 的口径保持一致;无联系人数据显示 `—`。纯前端列调整,无 schema 变更、无 API 契约变更(列表 API 本就返回全字段)。详情页「来源渠道」与新建/编辑表单「客户来源」保留不变。

- `app/(app)/customers/page.tsx`: 删除来源列 + `CUSTOMER_SOURCE` 字典渲染;新增联系人列(宽 140,`ellipsis`);`Customer` 类型去掉 `sourceChannel`,补 `contactName` / `contactTitle`
- 验证: `npm run typecheck` 通过;ESLint 零告警

**版本号**: `0.10.5` → `0.10.6` (patch bump, 纯 UI 列调整, 无 schema 变更, 无 API 契约变更)

**部署说明**: 直接重启 `next start` 即可生效

### v0.10.5(2026-07-19) 金额+税率表单统一 + 开票页合同联动

> 合同/开票四个表单的"金额+税率"字段收敛为共享组件(带税额实时预览);新建开票页选合同后自动继承合同税率并显示剩余可开票额度,金额超限前端即时提示。无 schema 变更;合同列表 API 返回新增 `occupiedAmount` 字段(纯新增, 向后兼容)。

**共享表单组件** (新增 `components/form/amount-tax-fields.tsx` + `lib/tax.ts`):
- `AmountTaxFields`: 统一合同新建/编辑、开票新建/编辑四处手写的 ProFormDigit+ProFormSelect;`ProFormDependency` 实时预览"税额 ≈ ¥x · 不含税金额 ≈ ¥y"(标注以服务端计算为准)
- `lib/tax.ts` 零依赖纯计算(`calcTaxBreakdownPreview`),公式与 `lib/money.ts#calcTaxBreakdown` 严格一致, parity 测试兜底;`lib/money.ts` 依赖 `@prisma/client` 不可进客户端 bundle, 服务端仍走 Prisma.Decimal 权威计算
- 编辑页不传字段级 `initialValue`, 由 form 级 `initialValues` 回显, 避免默认值冲突

**开票页合同联动** (`app/(app)/invoices/new/page.tsx` + `server/services/contract/crud.ts`):
- 选合同自动 `setFieldsValue({ taxRate })` 继承合同税率(此前固定默认 6%, 与合同税率不一致时需人工对账)
- 合同下方常驻"剩余可开票额度 ≈ 合同总额 − 已占用(含草稿/待审)";`listContracts` 新增 `occupiedAmount`(R-08 额度占用口径 `INVOICE_LIMIT_COUNTED_STATUSES`),与展示口径 `invoicedAmount`(ISSUED+RED_FLUSHED)注释区分, 前端提示与服务端 R-08 校验同口径
- 金额超剩余额度时 antd `warningOnly` 校验即时黄条提示(不阻断提交, 服务端 R-08 仍是权威拦截)

**测试**:
- 新增 `tests/unit/lib/tax.test.ts`: 预览函数用例 + 与 `calcTaxBreakdown` 的 (金额 × 税率) parity 矩阵 + 容差哨兵
- 新增 `tests/api/contract-list-occupied-amount.test.ts`: DRAFT/ISSUED 计入 occupiedAmount、VOIDED 不计、invoicedAmount 仅 ISSUED
- 全量 Vitest 回归: 579 通过 / 10 跳过 (2 个文件因本机 dev DB `User` 表夹具问题失败, 已用 stash 在干净树复现确认为既有问题, 与本次改动无关); `npm run typecheck` 通过; ESLint 零告警
- UI 端到端实测: 选合同税率继承回弹(13% → 合同 6%)、剩余额度提示、超限 warning、编辑页回显均正确

**版本号**: `0.10.4` → `0.10.5` (patch bump, 表单统一 + 开票 UX 增强, 无 schema 变更, API 纯新增字段向后兼容)

**部署说明**:
- 无 schema 变更、无新 migration, `prisma migrate deploy` 无增量(deploy.sh 会执行但为空跑)
- 直接重启 `next start` 即可生效

### v0.10.4(2026-07-18) 合同列表客户区域筛选 + 区域逻辑共享化

> 合同管理页新增"按客户区域查询"、列表"客户区域"列与导出区域列;并把合同/客户两端重复的区域逻辑(级联拉取、路径拆分、展示拼接、Prisma where)收敛到共享模块。无 schema 变更, 无 API 契约变更 (列表/导出 query 新增 4 个可选参数, 向后兼容)。

**合同列表区域筛选** (`app/(app)/contracts/page.tsx` + `server/services/contract/crud.ts` + `lib/validators/contract.ts`):
- 搜索区新增"客户区域"级联 (省/市/区/镇街, `changeOnSelect` 可停在任一级);虚拟字段 `region` 在 request 回调拆成 `province/city/district/town` 4 个标量传给后端,走 `customer` 关系过滤
- 列表新增"客户区域"展示列 (4 级拼接);导出 XLSX 同步带"客户区域"列并跟随当前筛选
- `listContracts` 返回行拍平为 `customerProvince/City/District/Town` (include 一次 join, 无 N+1)

**区域逻辑共享化** (新增 `lib/region.ts` + `lib/use-region-options.ts`):
- `buildRegionWhere()`: 合同/客户两个 service 统一为 equals + insensitive (此前合同侧裸 equals、客户侧 insensitive, 两页口径不一)
- `formatRegion()`: 统一 5 处区域拼接 (合同页列、合同导出、客户页列、客户导出、客户 PDF)
- `splitRegionPath()` + `useRegionOptions()`: 消除两页逐字复制的级联 fetcher/路径拆分
- 级联 options 末尾追加"未知"节点: legacy-fineui 导入客户 `province="未知"` 不在行政区划树内, 此前永远无法被区域筛选命中, 现在可筛出并人工清理
- 地区数据拉取失败时两页显式 `message.warning` 提示 (此前 SWR 静默吞错, 级联无声变空面板)

**导出健壮性** (`app/api/contracts/export/route.ts`):
- 删除本地私有 zod schema, 复用 `contractListQuerySchema.omit({ page, pageSize })` — 防止两处 schema 漂移后导出静默丢筛选条件; omit 是因为列表 schema 的分页默认值 (1/20) 会覆盖 `exportMaxRows` 兜底
- `listContracts` 新增 `countTotal` 可选参数, 导出传 `false` 跳过用不到的 `contract.count`

**测试**:
- 新增 `tests/api/contract-list-region.test.ts`: 7 个用例覆盖单条件/组合/纯区域过滤与拍平字段返回
- `tests/customer-location.test.ts`: 3 处源码断言从锁旧内联拼接改为锁 `formatRegion` 调用, 守卫意图不变
- 全量 Vitest 回归: 571 通过 / 10 跳过 (2 个文件因本机 dev DB `User` 表夹具问题失败, 已用 stash 在干净树复现确认为既有问题, 与本次改动无关); `npm run typecheck` 通过; ESLint 零告警

**版本号**: `0.10.3` → `0.10.4` (patch bump, 新筛选维度 + 重构, 无 schema 变更, 无 API 契约变更)

**部署说明**:
- 无 schema 变更、无新 migration, `prisma migrate deploy` 不需要跑
- 直接重启 `next start` 即可生效

### v0.10.3(2026-07-18) 发布更新流程简化

> 把"手写发布"和"git 自动生成"两个 Modal 合并为单一表单 + 表单顶部"从 git 自动填充"按钮,history 页去掉 Timeline 装饰。无 schema 变更, 无 API 契约变更。

**管理员发布页合并** (`app/(app)/admin/releases/page.tsx`):
- 删除第二个 Modal (`releases.gitModal.*`);"从 git 自动生成"改为表单顶部一颗副按钮,点击拉 `/api/app-releases/preview-from-git` 草稿,只覆盖空字段,管理员审阅后直接保存
- release 列表删掉 commit 数 / `fromGit` badge;git 来源元数据不再透出到 UI

**更新日志页收紧** (`app/(app)/releases/page.tsx`):
- 从 antd Timeline 改为扁平卡片列表;除"版本号 + 重要红点"外的节点装饰全部移除;未读提示沿用顶部一条 banner

**Validator 收紧** (`lib/validators/app-release.ts`):
- 删除 M-1 自动加 `v` 前缀的 transform;显式要求 `v` 开头 + 含数字, 长度 1-50;一并消除 `V0.7.0 → vV0.7.0` 这种边角 case

**Preview / Service / git-format** (`app/api/app-releases/preview-from-git/route.ts` + `server/services/app-release.ts` + `lib/git-format.ts`):
- preview 响应只回 `{ version, title, summary, content, commitCount }`;`commits` / `from` / `to` / `truncated` 不再外露
- `createRelease` 入参去掉 `source` / `gitFrom` / `gitTo` / `gitCommitCount` (DB 列保留以兼容存量, 新建行一律 MANUAL / null)
- `formatReleaseContent` 不再做事先的 `v` 归一化,由 validator 把关

**清理**:
- 删除未在 `package.json` 注册的 `scripts/release/generate.ts` CLI 脚本 (admin 按钮行为已覆盖)
- `lib/i18n.ts` 删 14 个 `releases.gitModal.*` / `releases.fromGit` / `releases.tag.fromGit` 键;新增 `releases.autoFill` / `releases.autoFillHint` / `releases.toast.autoFilled`

**新增/更新测试**:
- `tests/lib/app-release-schema.test.ts`: 反映新版本号规则 (`v` 开头 + 含数字),以及 "已带 v 透传" / "缺 v 被拒"
- `tests/lib/git-format.test.ts`: 用例 "version 自动补 v 前缀" 改写为 "version 透传原样"
- `tests/api/app-release.test.ts`: 移除 git source 相关用例,加 "不传 important 默认 false"
- 全量 Vitest 回归: 72 文件 / 572 用例全绿; `npm run typecheck` 通过

**版本号**: `0.10.2` → `0.10.3` (patch bump, UX 重构 + 接口精简, 无 schema 变更, 无 API 契约变更)

**部署说明**:
- 无 schema 变更、无新 migration, `prisma migrate deploy` 不需要跑
- 直接重启 `next start` 即可生效
- **行为变化提醒**: i18n 删 14 个键,前端已无残留引用 (admin 的 git Modal 已删除);preview 端点响应字段缩减,只有内部 UI 在用,无第三方消费者

### v0.10.2(2026-07-17) 业务不变量与行级隔离修复

> 针对一次六路并行代码审查发现的 2 项 Critical + 5 项 High 缺陷进行修复, 无 schema 变更, 无 API 契约变更。

**累计开票上限 R-08 双重缺陷** (`lib/invoice-amounts.ts` 新增 + `server/services/invoice/{crud,action}.ts` + `server/services/contract/crud.ts`):
- R-08 口径此前漏掉 `PENDING_FINANCE`, 发票提交(DRAFT→PENDING_FINANCE)即在额度校验中"隐身", 顺序操作即可无限超额开票。新建统一常量 `INVOICE_LIMIT_COUNTED_STATUSES`(含 PENDING_FINANCE)收敛三处硬编码(create/update/调低合同总额守卫), 一张票生命周期内恰好计一次
- `submit`/`issue` 流转挂 `precondition` 复检 R-08(对齐 DESIGN-v3.md:393), 堵住"提交后隐身"与"并发绕过"两条超额路径
- `createInvoice` 由"先 findFirst 快照读 → SUM → INSERT"改为事务内 dummy UPDATE 锁合同行(模式同 `updateContract`), 消除并发 TOCTOU 超额竞态

**EXPERT 行级隔离缺失** (`lib/ownership.ts` + `server/services/dunning.ts` + `server/services/statistics.ts`):
- `ownerEq`/`ownerViaContract` 此前只判 `SALES`, EXPERT 零过滤可读/改/导出全公司客户/合同/发票/回款。抽 `isRowRestricted`(SALES+EXPERT)统一判断, 与 DESIGN-v3.md:183 / init RLS 策略对齐
- `dunning.ts` 的 `whereForUser` 同步纳入 EXPERT, 并修正"EXPERT 看到全部"的漂移注释
- `statistics.ts` 三处 `isSales` 特判(员工业绩 short-circuit + 两处 owner/signer 并集查询)统一改 `isRowRestricted`, 避免 EXPERT 丢失 signerId 维度

**账龄统计越权 (IDOR)** (`server/services/statistics.ts`):
- `getInvoiceAging` 的 `ownerUserId` 入参此前用对象展开覆盖隔离注入, 受限角色传他人 id 即可查看/导出他人账龄明细。现对受限角色强制等于自己

**红冲后"已开票"口径错乱** (`lib/invoice-amounts.ts` + contract/status·crud·overview + statistics):
- 红冲对 = 原票 `RED_FLUSHED(+A)` + 负票 `ISSUED(−A)`, 净贡献应为 0, 但所有 `status:"ISSUED"` 金额聚合把它算成 `−A` → 红冲+重开+全额回款后合同永远卡 ACTIVE 且无通知, 统计金额每笔红冲少计 2A。新建 `INVOICE_ISSUED_AMOUNT_STATUSES`(ISSUED+RED_FLUSHED)统一"已开票有效金额"口径: tryAutoClose / 合同列表 / 概览 / statistics 六处金额聚合; 账龄/应收口径(四处 `status:"ISSUED"`)语义不同, 明确保留

**附件安全两处** (`app/api/files/raw/[id]/route.ts` + `server/storage/presign.ts`):
- raw 下载代理此前不查 `deletedAt`, 已软删附件凭 id 仍可下载。补 `att.deletedAt` → 404, 与 presign-download 一致
- presign-upload 对 `contractId/invoiceId/employeeProfileId` 此前零归属校验, 任意登录用户可向他人合同/发票/档案注入附件。新增 `assertCanAttachToTarget` 按绑定目标逐一校验(ADMIN / 合同 owner·signer / FINANCE / 档案本人)

**with-profile 绕过"最后 ADMIN"护栏** (`server/services/employee-profile.ts` + `server/services/user.ts`):
- `updateUserFullProfile` 此前直接 `tx.user.update(input.user)`, 未走 `assertNotSelfAndNotLastAdmin`, 一条请求即可禁用/降级最后一位 ACTIVE ADMIN 致系统无可用管理员。现复用该护栏(导出共享)对齐 `updateUser` 语义, roleId/status 变更后调 `invalidateAuthCache`

**新增/更新测试**:
- 新增 `tests/api/ownership-isolation.test.ts`(6 用例): ownership 助手语义 + 真实 `getInvoiceAging` 越权被堵
- 扩充 `tests/api/invoice-amount.test.ts`(2 用例): 提交后隐身超额被拦、改额 P1-1 复检拦截
- 更新 `tests/unit/server/contract-update-amount-guard.test.ts`: 状态断言改引用 `INVOICE_LIMIT_COUNTED_STATUSES` 常量, 防口径再漂移
- 全量 Vitest 回归: 71 文件 / 572 用例全绿; `npm run typecheck` 通过

**版本号**: `0.10.1` → `0.10.2`(patch bump, 缺陷修复, 无 schema 变更, 无 breaking)

**部署说明**:
- 无 schema 变更、无新 migration, `prisma migrate deploy` 不需要跑
- 直接重启 `next start` 即可生效
- **行为变化提醒**: EXPERT 角色从"可见全公司数据"变为"仅见自己名下数据"(行级隔离生效), 若有 EXPERT 账号依赖全量视图需提前知会

### v0.10.1(2026-07-13) 安全与并发修复

> 针对 v0.10.0 上线后安全审计发现的 5 处中高风险点进行修复, 无 schema 变更, 无 API 契约变更。

**密码重置链路加固** (`lib/password-reset.ts` + `app/api/auth/password-reset/*`):
- request 接口不再把原始 reset token / 完整 reset URL 写入 `OperationLog.diff`, 仅记录 `expiresAt` 与 `issuedByIp`
- confirm 接口把 "消费 token" 与 "写新密码" 包进同一 Prisma 事务; token 消费使用 `updateMany` 条件抢锁, 避免并发下同一 token 被重复消费导致账号可被多次改密

**文件下载代理加固** (`app/api/files/raw/[id]/route.ts`):
- 路由入口接入 `runWithRequestContext`, 为审计提供 IP/UA/requestId/method/path
- 每次成功下载写入 `OperationLog` (`entity=Attachment`, `action=ATTACHMENT_DOWNLOAD`), `diff` 仅含文件名/mime/大小, 不含 MinIO bucket/objectKey
- 响应头增加 `X-Content-Type-Options: nosniff` 与 `X-Frame-Options: DENY`

**回款确认并发竞争** (`server/services/payment.ts`):
- confirm 前置条件中对 `Contract` / `Invoice` 行加 `FOR UPDATE` 锁, 序列化同一合同/发票下的并发确认
- 对 `bankRefNo` 使用 `pg_advisory_xact_lock(hashtext(...))` 事务级分布式锁, 防止同一流水号被并发确认导致重复

**合同总额调小并发竞争** (`server/services/contract/crud.ts`):
- `updateContract` 事务内先 `UPDATE Contract SET updatedAt=now() WHERE id AND deletedAt IS NULL` 锁行, 并重新读取 `status`/`totalAmount`
- 校验基于锁行后的最新 `totalAmount`, 避免事务外快照被并发覆盖导致超额调小
- 最终 update 的 `where` 增加 `deletedAt: null`, 防止并发软删后仍更新幽灵行

**Zod 校验错误脱敏** (`lib/api.ts`):
- `err()` 对 ZodError 的 `details` 仅返回 `{ path, message }[]`, 不再把完整 `ZodError` 对象(含原始输入值)暴露给前端

**新增/更新测试**:
- 更新 `tests/unit/server/contract-update-amount-guard.test.ts` mock, 适配事务内锁行读取 `totalAmount` 的新逻辑
- 全量 Vitest 回归: 70 文件 / 564 用例全绿

**版本号**: `0.10.0` → `0.10.1`(patch bump, 安全修复, 无 schema 变更, 无 breaking)

**部署说明**:
- 无 schema 变更、无新 migration, `prisma migrate deploy` 不需要跑
- 直接重启 `next start` 即可生效; 反代 / CDN 缓存层建议 purge 一次以刷新新增响应头
- 无 frontend breaking, 已登录用户下次刷新即生效

### v0.10.0(2026-07-11) 登录安全加固 + 自服务密码重置

> v0.9.x 阶段登录链路只有 bcrypt 校验, 无失败计数 / 限速 / 审计 / 密码自服务重置.
> 本次按 [docs/history/security/login-security-review-2026-07-11.md](docs/history/security/login-security-review-2026-07-11.md) 触发的修复集, 一次性把 P1/P2 全部上线.
> Schema 改动: User 表新增 5 字段 + 新表 PasswordResetToken (migration `20260711_login_security_hardening`).

**Schema 变更** (`prisma/migrations/20260711_login_security_hardening/migration.sql`):
- `User.mustChangePassword Boolean @default(false)` — legacy 迁移 / admin 重置后强制改密
- `User.failedLoginCount Int @default(0)` — 连续失败计数, 登录成功清零
- `User.lockedUntil DateTime?` — 临时锁定到期时间 (DB 索引), 过期自动失效
- `User.lastFailedLoginAt DateTime?` — 衰减窗口判断用
- `User.roleVersion Int @default(0)` — 角色/权限变更时 +1, JWT 携带, 缓存命中检查
- 新表 `PasswordResetToken` (tokenHash 唯一索引, 30min TTL, 一次性消费, 申请人/消费人 IP+UA 全留痕)

**限速双层防护**:
- **IP 维度** (in-memory, `lib/login-rate-limit.ts` + `app/api/auth/[...nextauth]/route.ts` 包裹层): 5min 窗口内 20 次失败 → 429
- **用户维度** (DB 持久化, 跨实例可见): 5 次失败锁 15min, 第 6 次起锁 60min, 距上次失败 30min+ 视为新一轮

**登录审计** (`lib/login-audit.ts`):
- 8 类事件写 `OperationLog` (entity="Auth"): LOGIN_SUCCESS / LOGIN_FAIL / LOGIN_LOCKED / LOGIN_RATE_LIMITED / PASSWORD_RESET_REQUESTED / PASSWORD_RESET_CONSUMED / PASSWORD_RESET_INVALID / PASSWORD_CHANGED
- `diff` 字段记 employeeNo + reason (e.g. `failed_count=3`, `locked_until=2026-07-11T...`), 不写明文密码 / token
- `/api/operation-logs` 直接展示审计时间线, 无需新 schema

**自服务密码重置** (`lib/password-reset.ts` + 2 个 API):
- `POST /api/auth/password-reset/request` — 校验 (employeeNo, email) 匹配, 签发 token, **统一返回 200** 防枚举; reset URL 写到 `OperationLog` (action=PASSWORD_RESET_LINK), 管理员通过 `/api/operation-logs` 查链接后内部送达
- `POST /api/auth/password-reset/confirm` — 校验 token + 写新密码 + 清锁定; 区分 NOT_FOUND/EXPIRED/ALREADY_USED, 对外统一 "链接无效或已过期"
- 5min/5 次 IP 限速防 token 洪水

**登录页改动** (`app/login/page.tsx`):
- 「忘记密码?」由 mailto 改为 Modal 申请表单 (employeeNo + email)
- 新增 `?resetToken=xxx` 改密页 (覆盖原有登录表单), 改密成功后 `router.replace("/login")`
- 登录成功后 `mustChangePassword=true` 跳 `?resetRequired=1` 强制改密
- `callbackUrl` 解析从黑名单 (`//`, `/\\`, `/%5C`, `/%2f`) 升级到 URL 解析白名单, 禁 `javascript:` / `data:` / `vbscript:` / userinfo / `///evil.com` / 反斜杠绕过 / 跨 origin
- `router.push(callbackUrl) + router.refresh()` 改为 `router.replace + await refresh`, 修竞态
- 工号 `trim().toLowerCase()` 归一化, 消除 `@unique` 大小写敏感引起的双账号隐患

**其他安全点**:
- `lib/auth.ts` 缓存 TTL 30s → 2s, JWT 显式写 `token.exp`, 杜绝 "老 token 跨升级保留旧 exp" 窗口
- `lib/auth.ts#normalizeEmployeeNo` 导出, 登录 / authorize / scripts 共用
- `next.config.mjs` 加 CSP / X-Frame-Options DENY / nosniff / Referrer-Policy / Permissions-Policy 全站响应头
- `lib/auth.ts#lastLoginAt` 失败包 try/catch, 不阻塞登录主流程
- `lib/auth.ts#secret` 走 `env.NEXTAUTH_SECRET` (启动期 fail-fast), 不直接读 `process.env`
- `prisma/seed.ts` + `scripts/shared/seed-roles.ts` 的 system 占位 user 改用 `bcrypt(randomBytes(32))`, 杜绝固定 `$2b$10$ZZZ...` 占位串在不同 bcrypt 实现下的不稳定行为
- `scripts/shared/seed-test-users.ts` 加 `NODE_ENV=production` 守门, 防止误在生产覆盖 5 个内置账号密码
- `scripts/migrate/legacy-fineui.mjs` 不再批量设 `123456`, 每个用户随机 22 字符密码 + `mustChangePassword=true`, 落地后由管理员通过 reset 流程送达

**新增测试**:
- `tests/login-security.test.ts` — 14 个测试 (IP 限速 + 工号归一化 + token hash 抗碰撞 + buildResetUrl)
- `tests/safe-callback-url.test.ts` — 9 个测试 (开放重定向各种绕过)

**版本号**: `0.9.7` → `0.10.0` (minor bump, 含 schema 变更 + 新表 + API 端点, 涉及契约)

**部署说明**:
- **必须**跑 `npx prisma migrate deploy` 应用 `20260711_login_security_hardening` (新增 1 表 + 5 列)
- 现有用户新字段都是 NOT NULL + DEFAULT, 老数据零迁移成本 (PG 把 NULL/缺省按 DEFAULT 填充)
- 现有 `id="system"` 占位用户的 `passwordHash` migration 不会重写 (仅 DDL); 若想让它也用随机 hash, 部署后手动跑 `pnpm seed-roles` 覆盖即可
- `next.config.mjs` 加了响应头, 反代 / CDN 缓存层需要 purge 一次, 避免老资源仍走旧头
- 无 frontend breaking, 已登录用户下次刷新即生效 (新 schema 字段实时读)

### v0.9.7(2026-07-08) 日期与日期时间显示/导出统一为 YYYY-MM-DD 风格

> 此前 `lib/format.ts` 的 `formatDate`/`formatDateTime` 依赖 `zh-CN` locale,输出 `2026/06/09` 与 `2026/06/09 17:30`;
> 同时全库散落 18 处裸 `new Date(x).toLocaleDateString('zh-CN')` / `toLocaleString('zh-CN')`,与中央函数行为分裂。
> 本次把中央函数切到本地时区的 `YYYY-MM-DD` / `YYYY-MM-DD HH:mm`,所有调用点统一走中央 helper。

**中央函数改造** (`lib/format.ts`):
- 新增 `formatYmd(d)` / `formatHm(d)` 两个内部工具,纯本地时区拼接,无 locale 依赖
- `formatDate` → `YYYY-MM-DD`,`formatDateTime` → `YYYY-MM-DD HH:mm`,空值仍返回 `-`

**18 处调用点统一**:
- 显示/页面 (8): `components/release-popup`、`components/admin/operation-log-drawer`、`components/dashboard-shell`、`app/(app)/admin/{operation-logs,trash,users}/page.tsx`、`app/(app)/admin/users/page.tsx` (CSV 导出)、`app/(app)/announcements/page.tsx`、`app/(app)/payments/[id]/page.tsx`
- 导出/CSV (5): `app/api/{contracts,customers,invoices,payments}/export/route.ts` + 上述 users 导出 — 空值回退保留为 `""`
- PDF 路由 (4): `app/api/{contracts,customers,invoices,payments}/[id]/pdf/route.ts` + `lib/print-html.ts` — 空值回退保留为 `"—"`
- 统计 PDF (1): `app/api/statistics/employee-performance/pdf/route.ts` — 空值回退保留为 `"-"`

**保留不动**:
- `server/events/bus.ts` 本地 `formatDate` 本就 `toISOString().slice(0,10)`,已是 `YYYY-MM-DD`
- `scripts/migrate/{contract-fake-close-recovery,contract-fake-close-recurrent-lock}.ts` 本地 `formatDate` 用于 SQL 表名 `YYYYMMDD`,非用户可见

**版本号**: `0.9.6` → `0.9.7`(patch bump,纯 UI 文案统一,无 schema 变更,无 API 契约变更,无 breaking)

**部署说明**:
- 无 schema 变更、无新 migration,`prisma migrate deploy` 不需要跑
- 重启 next start 即可生效(无缓存文件、无服务端状态依赖)
- 导出 CSV/Excel 列宽可按需调整(日期字段从 14 → 10 字符宽度更紧凑)

### v0.8.2(2026-07-04) 回滚 9a48265 + README 乱码修复 + 删 CI/Deploy 自动化

> `9a48265` 那次 commit 引入 3 个 prisma migration 试图下线报表中心,但在 fresh DB 上按时间序 apply 时与历史 migration `20260707_report_center` 冲突(同一 `ReportDefinition` 表被两次 CREATE 字段结构不同的版本),CI 在 `prisma drift` 和 `vitest` 两个 job 的 `prisma migrate deploy` 步骤上失败。本版本决定回滚该 commit 的代码 + migration 改动,保留 v0.8.1 状态;同时彻底删除 CI 和 GitHub 自动部署(workflow 文件 + 依赖),改回「本地开发 + 运维手动部署」模式。

**回滚 9a48265 (一)**:
- 原因: `9a48265` 的 3 条 migration(`20260704_report_center_redesign` / `20260704_report_ready_message_type` / `20260709_drop_report_center`)在 fresh DB 上跑会撞上历史 `20260707_report_center` (e543c41) 已经创建的 `ReportDefinition` / `ReportSnapshot` 表,CI 红
- 范围: 19 个代码/lib/test/seed 文件 + 3 个 migration 目录全部回退到 `ced7665` (9a48265 父) 状态
- 保留: `app/(app)/reports/*` 页面、`server/services/report.ts` 报表 service、`lib/report-labels.ts` 标签字典等全部复活
- 后续: 报表中心下线需用单一 migration(不带中间临时状态)重做,跟 `20260707_report_center` 复用同一组表结构,**不能再独立 CREATE TABLE ReportDefinition**

**README 乱码修复 (二)**:
- 根因: `9a48265` commit 提交时,`README.md` 被以错误编码写入 git blob(8200+ 简体汉字保存为 UTF-8 mojibake 形态,UTF-8 严格解码虽然通过但语义全部变成繁体/日文汉字)
- 修复: 从 `185b9c7` (v0.8.1) 还原 blob 后,**追加** v0.8.2 changelog 段(本节)
- 影响: `185b9c7` 之后的 README 历史 blame 在 v0.8.2 这条 commit 处归位,后续 commit 仍能正常追溯

**删 CI / GitHub 自动部署 (三)**:
- 移除: `.github/workflows/ci.yml` (-193 行) + `.github/workflows/deploy.yml` (-26 行),共 -219 行
- 根因: CI 流程的 `prisma deploy` fallback 自身有 bug(在 9a48265 之前/之后都失败),叠加 v0.8.2 schema migration 冲突,导致 CI 持续红灯 + 自动部署反复挂掉,生产环境被推到不一致状态
- 替代方案: 改回**本地开发 + 运维手动部署**模式,`scripts/prod/deploy.sh` 仍保留(加入 enum fallback 兜底,跟原 CI fallback 行为一致),生产部署由运维 SSH 上去手动 `sudo -E ./scripts/prod/deploy.sh`
- 后续: `next.config.mjs#computeAppVersion()` 仍能在 dev 上正常派生版本号 chip(依赖本地 `.git`),登录页右上角显示不变

**保留: `scripts/prod/deploy.sh` 加 enum fallback**:
- 修了 `20260630_message_type_enum_index` vs `20260627_message_type_enum_bootstrap` 的 enum 冲突,逻辑跟原 CI fallback 一致
- 走 fallback 时用 admin `DATABASE_URL` (qt_app, BYPASSRLS) 跑 `ALTER TYPE`,因为 `MIGRATION_DATABASE_URL` 是降权账号

**版本号**: `0.8.1` -> `0.8.2`(patch bump,仅文档 + 回滚 + 删 CI,无新增功能,无 schema 变更,无应用层 breaking 变更)
**部署说明**:
- 无 schema 变更、无新 migration
- `prisma migrate deploy` 不需要跑(生产 DB 仍在 v0.8.1 之前的 38 条 migration 状态)
- 如果生产已经按 `9a48265` 部署过(可能有 3 条新 migration 记录),需要手动 `migrate resolve --rolled-back` 这 3 条记录(DB 不会有真实 schema 污染,因为 v0.7 报表中心表早已存在,9a48265 的下线 migration 是 `DROP IF EXISTS` 兜底,不影响生产)
- 删 CI 后,**生产部署改回运维手动 SSH + `sudo -E ./scripts/prod/deploy.sh`**;deploy.sh 内的 enum fallback 会自动处理已知冲突

### v0.8.1(2026-07-04) 代码审计修复: 状态机并发安全 + 金额不变式 + 客户端竞态防护

> v0.8.0 报表中心上线后,对全项目做了一次代码审计,修复 10 个高优先级 bug,补充 2 组单元测试。本次覆盖 11 个文件,0 个新迁移,0 个 API 契约变更。

**状态机并发安全 (一)** (`lib/status-machine.ts`):
- `runTransitionInTx` 的 `UPDATE` 现在把源状态写进 `WHERE` (`status: { in: allowedSourceStatuses }`), 防止并发读-改-写覆盖
- 并发导致 Prisma `P2025` (无行匹配) 时,`silentSkip=true` 返回 `SKIPPED`,否则抛出 `ENTITY_IMMUTABLE` 或自定义 `mismatchError`
- 新增 `tests/unit/lib/status-machine.test.ts` 8 个单测覆盖 WHERE 子句 / P2025 映射 / 非 P2025 传播 / `SkipTransition` 行为

**合同金额不变式 (二)** (`server/services/contract/crud.ts`):
- `ADMIN` 调小 `totalAmount` 时,事务内聚合该合同下 `DRAFT/ISSUED/RED_FLUSHED` 发票金额与 `CONFIRMED/RECONCILED` 回款金额
- 任一聚合值超过新总额 + 0.01 元容差,抛 `INVOICE_OVER_LIMIT` / `PAYMENT_OVER_CONTRACT` (422)
- 新增 `tests/unit/server/contract-update-amount-guard.test.ts` 7 个单测覆盖允许/拦截/容差边界

**金额精度 (三)**:
- `server/services/contract/status.ts`: `tryAutoClose` / `tryAutoCloseOnOverdue` 阈值计算改用 `Prisma.Decimal`,避免 `total * ratio` 浮点漂移
- `server/services/invoice/action.ts`: 红冲创建负数发票时使用 `new Prisma.Decimal(...).negated()` 替代 `-Number(...)`;`PLANNED` 回款 `paymentNo` 改为 `nextBusinessNo("PAYMENT")-PLANNED`,避免时间戳冲突

**客户端竞态防护 (四)**:
- `lib/use-list-request.ts`: 加 `requestIdRef` 序号, 忽略过期请求的 `setData`
- `app/(app)/dashboard/page.tsx`: `fetch` 加 `AbortController`,effect cleanup 中 abort
- `app/(app)/statistics/aging/page.tsx`: `useMemo` 副作用改为 `useEffect`,`refetchAging` 内加请求序号/abort 保护

**参数与 JSON 校验 (五)**:
- `app/api/statistics/export/route.ts`: `minAmount` 转换后检查 `Number.isNaN`,非法时返回 400
- `server/storage/presign.ts`: `contract.attachments` 元素用 Zod schema 校验,异常结构回退空数组

**测试加固 (六)**:
- 修复 `tests/api/signer-contract-detail.test.ts` SALES 隔离断言,使其对本测试 TAG 创建的合同做断言,避免被 seeded 数据污染
- 全量测试: `npm test` 71 文件 / 565 测试全部通过

**版本号**: `0.8.0` → `0.8.1`(patch bump,仅 bugfix + 测试,无 schema 变更,无 breaking change)
**部署说明**: 无 schema 变更,无新迁移;`prisma migrate deploy` 不需要跑;业务上仅 `ADMIN` 缩小合同总额时新增校验,正常流程不受影响

### v0.8.0(2026-07-03)报表中心重做: PDF 5 字段 + 多 sheet Excel + 文件名时间戳

> v0.7.0 报表中心上线后, 跟 2026年5月业务明细.pdf 模板对齐, 把员工业绩做成跟原版一致的"按签约人 + 万元小计"结构。本次覆盖 11 个 commit, 涉及 12 个文件, 0 个新迁移 (数据沿用 v0.7 的 ReportDefinition / ReportSnapshot 表)。

**核心变更 (一) PDF 5 字段对齐**:
- 员工业绩明细表严格按原 PDF 模板 5 列: 所属区域 / 企业名称 / 服务项目 / 签约人 / 合同金额(元)
- 末列"小计(万元)"只在签约人小计行 + 全公司合计行填值, 合同行空
- 签约人小计行"签约人"位置写 "{姓名} 小计", 不带工号; 全公司合计行写 "全公司合计"
- 视觉: 粗黑边框 + 浅黄/灰底色 + 居中表头 + 金额右对齐 + tabular-nums 等宽数字
- 签约明细不再输出: `userId / employeeNo / serviceType 代码 / signDate / contractNo / rowType` (内部主键/枚举 code, 不外露)

**Excel 多 sheet (二)**:
- `lib/excel.ts` 新增 `exportToMultiSheetXlsx` (多 sheet 导出, 31 字符 sheet 名截断, 非法字符转 `_`)
- 报表中心导出 Excel: 1 sheet "员工业绩明细(按签约人)" 6 列; 跟 PDF 字段一一对应
- 删了之前的"员工业绩汇总" sheet (跟 KPI 卡片重复, 跟 PDF 不符)

**数据口径 (三) 改用签约人**:
- 新增 `getSignerSummary` (按 signerId 聚合 合同/开票/回款) 跟 `getSignerContractDetail` (合同级明细) 同维度
- 旧 `getEmployeePerformance` (按 ownerUserId 聚合) 弃用, 但保留兼容 (新 payload.signerSummary 优先)
- 详情页 + Excel + PDF 全部走"签约人"口径, 1 个人在同一张报表里"汇总 + 明细"逻辑自洽

**移除自动生成 (四) 简化**:
- 详情页进入不再静默建快照 (`getOrBuildSnapshot` 拆为 `findSnapshot` 只读 + `generateSnapshot` 显式生成)
- 找不到快照时返 404 + 中文提示, 前端走"未生成"空态 + 大"立即生成报表"按钮
- 删 `server/jobs/report-snapshot.ts` + `runner.ts` 里 cron 调用
- 保留 `scripts/shared/backfill-report-snapshots.ts` (一次性手动补历史用)
- 每日 0 点 cron 不再自动跑报表生成

**API 拆分 (五)**:
- `POST /api/reports/snapshots` body 加 `action` 字段: `snapshotId` 走 `regenerateSnapshot`, `action=generate` 走 `generateSnapshot`, 否则 `findSnapshot`
- `POST /api/reports/export` 支持两种模式: `snapshotId` 走快照, `code+periodType+from/to` 走实时 (CUSTOM 周期永不写快照, 但仍要能导出)
- `server/services/report.ts` 拆出 `buildExportSectionsFromResult` helper, snapshot 和 live 两条路径共用 section 构造

**文件名时间戳 (六)**:
- 所有导出文件名统一 `YYYY-MM-DD_HHMM` 格式 (精确到分), 避免同日多次导出覆盖
- `lib/date-range.ts` 新增 `exportFileTimestamp()` helper, 本地时区
- 影响: reports / statistics / customers / payments / invoices / contracts 共 6 个 export 路由
- PDF 另存: print-html `<title>` 加 `_{periodLabel}_{ts}` 后缀, 浏览器"另存为 PDF"对话框默认用这个名
- Content-Disposition 同步加 `filename="..."` (defensive, 给直接下载的客户端)

**测试 (七)**:
- `tests/api/reports.test.ts` — 重写为 9 个新测试 (findSnapshot 404 / generateSnapshot 创建 / hash skip / CUSTOM live / regenerate / permissions)
- `tests/api/reports-export.test.ts` — 8 个测试 (5 PDF 5 字段 + 1 不再有汇总 + 2 实时查询)
- `tests/api/signer-contract-detail.test.ts` — 3 个新测试 (字段对齐 + SALES 隔离 + 权限)
- 删 `tests/lib/report-period.test.ts` 里 `previousPeriod` 相关测试 (函数一起删)

**生产数据**:
- 跑 `pnpm tsx scripts/shared/backfill-report-snapshots.ts --year 2026` 补全 2026 年 1-12 月快照 (36 个组合, 6 月/7 月/Q3/年 是已生成的)
- 2026-07-03 实测 5月员工业绩: 16 个签约人共 62 笔合同, 总 410,880 元 (41.09 万), 跟 PDF 数据完全一致

**版本号**: `0.7.0` → `0.8.0` (minor bump, 新功能为主, 1 个 breaking: 报表中心不再自动生成)
**部署说明**: 无 schema 变更, 无新迁移; `prisma migrate deploy` 不需要跑; `report-snapshot` cron job 已从 `runner.ts` 移除, `qt-jobs.cron` 注释同步去掉; 现有快照数据无需迁移

### v0.7.0(2026-07-03)应收账龄重设计 + 催收功能

> 在 v0.6.0 事故复盘之后,继续推进"应收侧的可控性"建设。本次以 `Invoice.dueDate` + `DunningNote` 为核心,补齐账龄 / 催收 / 跟单的全链路。

**新模型 (一) DunningNote**(8 字段催收记录):
- `server/services/dunning.ts` + `prisma/schema.prisma` 新 model:`DunningNote` (`invoiceId` FK CASCADE → `Invoice`, `actorId` FK RESTRICT → `User` 防 actor 误删)
- 字段:`status` (CONTACTED / PROMISED / DISPUTED / LEGAL) / `promisedDate` / `lastContactAt` / `channel` (PHONE / WECHAT / EMAIL / VISIT) / `remark` / `actorId`
- 索引:`(invoiceId)` / `(status)` / `(actorId, createdAt)`
- 业务语义: 单一催收动作 = 1 行 DunningNote;PROMISED 状态填 `promisedDate`(客户承诺付款日);最近一次联系 = `lastContactAt` 用于"距上次跟进 N 天"提醒

**Schema 增量 (二)**:
- `Invoice.dueDate` (TIMESTAMPTZ, nullable): 合同约定付款日,账龄 `basis=due` 用;为 null 时回退 `actualIssueDate` 计龄。`@@index([dueDate])` 加快扫描
- `Contract.owner` 反向关系补建:之前 `User.ownedContracts` 漏配(只配了 `signedContracts`),导致 `ownerUserName` 渲染走 `String` fallback 而非 `relation` join
- 迁移 `20260703_aging_redesign`(单事务): `ADD COLUMN dueDate` + `CREATE TABLE DunningNote` + 3 索引 + 1 FK + 回填(只有 ISSUED 且 dueDate 为空的发票,默认 `actualIssueDate + 30 天`,其它状态保持 NULL 等用户后续录入)
- 兼容:不动历史 migration,只新增对象,跟 `AGENTS.md` "不可变迁移" 规则一致

**API 路由 (三) 7 条**:
- `GET /api/statistics/aging/by-customer` — 按客户维度分账龄档(0-30/30-60/60-90/90+)
- `GET /api/statistics/aging/by-owner` — 按合同负责人维度(给 SALES 排行 + ADMIN 巡检)
- `GET /api/statistics/aging/trend` — 账龄趋势(对比 7/30/90 天前快照)
- `GET /api/statistics/aging/uninvoiced-contracts` — 未开票合同清单(账龄基于合同止期)
- `GET/POST /api/statistics/aging/dunning-notes` + `[id]` — 催收记录 CRUD(REST 风格)
- `GET /api/statistics/aging/dunning/summary` — 催收汇总(每张发票的最近 N 条催收)

**组件 (四) 4 个**:
- `components/aging-summary.tsx` — 4 档账龄汇总卡片(总应收 / 0-30 / 30-60 / 90+)
- `components/dashboard-aging-mini.tsx` — dashboard 嵌入的迷你账龄视图
- `components/dunning-drawer.tsx` — 催收抽屉(详情页/列表页内嵌,展示 + 新增催收记录)
- `components/authority.tsx` — `<Authority>` 通用权限包装(替换 `lib/permissions.ts` 旧 `useCanX` 系列,统一前端权限渲染)

**统计页改造 (五)**:
- `app/(app)/statistics/aging/page.tsx` — 700+ 行重写,新交互:客户 / 负责人双维度切换 + 催收入口
- `app/(app)/statistics/by-region/page.tsx` / `performance/page.tsx` — 微调联动
- `app/(app)/dashboard/page.tsx` — 加 aging mini
- `app/api/statistics/export/route.ts` / `invoice-aging/route.ts` — 导出 + invoice aging API 适配 dueDate basis

**基础设施 (六)**:
- `lib/permissions.ts` — 加 9 行新资源/动作的权限映射(STATISTICS.AGING_READ, DUNNING.*)
- `lib/i18n.ts` — 加 150+ 行 dunning / aging / authority 词条
- `components/callout.tsx` — 微调
- `server/services/statistics.ts` — 581 行重写,统一 dueDate basis 抽象

**测试 (七)**:
- `tests/api/aging.test.ts` / `aging-api.test.ts` / `dunning.test.ts` — 单测覆盖 3 大 API + 边界(dueDate null 回退 / cascade delete / force actor)
- `tests/api/statistics-aggregation.test.ts` — 加 41 行新场景
- `tests/e2e/15-aging-redesign.spec.ts` — Playwright 端到端(详情页打开催收抽屉 + 录入催收 + 列表显示)

**文档 (八)**:
- `docs/architecture/DESIGN-v3.md` — 加 59 行(账龄重设计 + DunningNote 实体 + dueDate basis 规则)
- `docs/user/USER_MANUAL.md` — 加 27 行(账龄页使用 + 催收流程 + Authority 组件用法)

**版本号**: `0.6.0` → `0.7.0`(minor bump,新功能 + 新 schema,无 breaking change)
**部署说明**: 含 1 个新迁移(`20260703_aging_redesign`),含 DunningNote 表创建 + Invoice.dueDate 加列 + 回填;首次部署后 ISSUED 发票的 dueDate 会被自动回填为 `actualIssueDate + 30 天`,财务可在开票审核时手动覆盖

### v0.6.0 (2026-06-29) cron 静默失败 9 个月事故复盘 + 运维监控 + 修复

> 2025-09 ~ 2026-06-28 期间 cron 静默失败 9 个月无人察觉,恢复后 `tryAutoCloseOnOverdue` 批量强关 209 个 overdue_terminated 合同 + 31 个 admin 误关 + 2 个 completed 异常 = 共 242 个 CLOSED 合同 269 万应收被锁死。本次发版以"修复 + 防再发"为核心。

**修复 (一) reopen + force 旁路** (`4502f182`)：

- **feat(contract)**:新增 `POST /api/contracts/[id]/reopen` 接口, admin 专属, CLOSED → ACTIVE。4 档 `reason` 枚举 (`recovered_from_fake_close` / `data_correction` / `reopen_for_payment` / `other`, `other` 必填 `reasonNote`), 完整事务 + `ContractReviewLog` (`action=MANUAL_REOPEN`) + audit log + `reviewComment` 标记 `reopened:<reason>` 便于追溯
- **feat(payment)**: `createPayment` 加 `force: true` / `forceReason` 旁路, 仅 ADMIN 可用, 仅 CLOSED 合同允许, 业务校验保留 (金额/发票), `remark` 自动追加 `[FORCE_BACKFILL:<reason>]` 审计标记
- **feat(api)**: `POST /api/payments` body 加 `force + forceReason` overlay (不进 `PaymentCreateInput` 主 schema, 避免污染前端类型)
- **docs**: postmortem `docs/history/postmortem/cron-silent-failure-postmortem.md` (完整复盘 + 鱼骨图 + 修复时间线) + `docs/history/postmortem/contract-fake-close-recovery.md` (修复方案 + 选择指南) + `scripts/migrate/contract-fake-close-recovery.{sql,ts}` (事务 + 备份 + 审计 + 回滚 SQL)
- **部署记录**: 2026-06-29 已执行恢复脚本, 242 个合同已恢复 ACTIVE, 财务可补录回款

**防再发 (二) cron 健康监控** (`af734c28`)：

- **feat(ops)**: `scripts/ops/cron-healthcheck.sh` (183 行) — 每小时第 5 分钟跑的自检脚本, 4 维度检查 (crond 服务 / qt-cron.log 最近 2h 写入 / qt-app 3000 端口 / PostgreSQL 容器 healthy), 失败写日志 + 可选飞书 webhook 告警
- **chore(ops)**: `ops/qt-jobs.cron` 加 `5 * * * * cron-healthcheck.sh` 条目 (跟 `0 * * * * run-all` 错开, 防止互相干扰)
- **feat(deploy)**: `scripts/prod/deploy.sh` 加 deploy 后自检 — `/etc/cron.d/qt-jobs` 必须含 `source .env` + 立即触发 `run-all` 验证 token + 跑一次 `cron-healthcheck.sh` (防 deploy 静默 break cron)
- **feat(events)**: `server/events/bus.ts` `CONTRACT_EXPIRED_UNPAID` 文案分档 — `daysUntilForceClose` ∈ {7, 3, 1} 红色醒目 `⚠️【强关预警】` + 立即处理指引; = 0 时 `⚠️ 今天将被系统强关`; 其它普通 `还剩 N 天`
- **docs**: `docs/user/USER_MANUAL.md` 新增 §16 运维小贴士 (30 秒自检 / 健康监控 / 强关文案规则 / deploy 报错排查 / 应急处理入口)

**选择指南 (三) postmortem 补 reopen vs force** (`c959b300`)：

- **docs(postmortem)**: `docs/history/postmortem/contract-fake-close-recovery.md` 新增 §4.4 / §4.5 — 4 档典型场景对应推荐路径 (历史批量 → SQL / 单合同误关 → reopen / CLOSED 补录 → force / DRAFT 拒绝), 关键提醒 (reopen 后 cron 仍可能再次强关, 正确流程是 reopen → 立即补录 → tryAutoComplete), 接口 curl 示例

**审查修复 (四)** (`dd3cfa29`)：

- **fix(contract)**: 合同操作日志 Timeline SUCCESS 补 `CheckCircleFilled` (`var(--ant-color-success)`) icon, 跟 FAILURE 的 `CloseCircleFilled` 对称
- **chore(contract)**: `reopen` route 文件末尾补 newline (diff 标 `\ No newline at end of file`, eslint 警告)
- **fix(statistics)**: by-region 柱状图 `groupedChartData` 加 `fullName` 字段, tooltip.title 显示完整"区 + 街道"组合 (解决跨区同名镇街在 X 轴重复条目难区分)

**代码清理 (五)** (`07324d63`)：

- **refactor(lib)**: 抽 `serviceTypeLabel(value: unknown): string` helper (lib/enum-maps.ts), 替换 5 处散落的 `SERVICE_TYPE_MAP[v] ?? v ?? "—"` 写法 (客户详情合同 tab / 付款详情 / 合同详情 / xlsx 导出 / PDF 导出), 客户端/服务端通用, 未来新增 serviceType code 不会漏改

**质量基线**：typecheck 0 错误, lint 0 warning, vitest 56 文件 / 452 测试全过, deploy smoke test 全绿, post-deploy cron-healthcheck 5 维度全 OK

**部署期特别提醒**：本次 deploy.sh 已自动跑 cron 自检, 但 `cron-healthcheck.sh` 是新加脚本, 服务器**首次安装**需要手工执行：

```bash
sudo cp /opt/qt/ops/qt-jobs.cron /etc/cron.d/qt-jobs
sudo chmod 644 /etc/cron.d/qt-jobs
sudo systemctl restart crond
/opt/qt/scripts/ops/cron-healthcheck.sh --verbose  # 验证
```

后续 deploy 会自动验证 `cron-healthcheck.sh --once`, 不会再"装完忘装"。

### v0.5.1+ (2026-06-29) 增量小修

> 本节汇总 v0.5.1 之后、HEAD 之前的所有 commit(16 个)。覆盖客户状态机下线后的清理、客户统计区间增强、系统 actor 自动状态机、合同默认负责人、证书页 bug、迁移漂移恢复、AI 团队配置。

- **feat(dashboard)**:统计区间支持月度 / 季度 / 年度切换(`StatisticsRange` 新枚举,顶部 Tab 与 URL `?range=` 同步,后端 `getOverview({ range })` 入参)
- **refactor(dashboard)**: `customers.newThisMonth` → `newInRange`(语义对齐统计区间,Top 客户与 dashboard 一致)
- **fix(customer)**:详情页 `select` 移除 v0.5.0 已删的 `status / lastAutoAppliedAt` 字段
- **fix(seed)**:seed upsert system actor(`id=system`)—— 自动状态机转换需要 `actorId`,否则 `tryAutoComplete` / `tryAutoCloseOnExpiry` 抛外键错
- **fix(contract)**:`SALES` 创建合同时 `ownerUserId` 默认 = 当前 user,与详情页 `ownerUserId` 一致;补 `tests/unit/server/contract-create.test.ts` 用例
- **chore(contract)**:合同 Timeline 切 antd 6 API(`TimelineItem dot` → `dot` 接受 ReactNode),失败状态加红 icon
- **chore(payments)**:清未使用的 `Tag` 导入(antd 6 lint 警告)
- **fix(certificates)**:到期证书页 `request` 解包错位(`response` 二层包)→ 直接读 `data.items`
- **chore(db)**:恢复漂移的 3 个迁移文件(从 git 历史找回,不能 `migrate resolve` 凭空标记),加 `docs/ops/db-bootstrap.md` + `prisma db-schema-snapshot.sql` 兜底脚本
- **chore(deps)**:`dev / test / typecheck` 加 `predev` 钩子自动 `prisma generate`,免手动 build 漏掉 client
- **feat(dev)**:登录页测试账号对齐 5 个内置角色(原 4 个,加 `expert` 用于权限矩阵测试,不进快速填充卡)
- **chore(harness)**:初始化 Mavis 团队配置(`.harness/` + `AGENTS.md`),`harness / developer / prisma-expert / backend-expert / ui-expert / code-reviewer` 6 个 rein,详见 [.harness/agent.md](.harness/agent.md)

### v0.5.1(2026-06-28)Excel 导出文件名国际化 + 合同选择器增强

小版本集中修 8 个 xlsx 导出端点(统计 4 / 合同 / 客户 / 回款 / 开票)的 `Content-Disposition` 中文文件名 + 客户端 `downloadExcel` 解析。涉及 [lib/excel.ts](server/services/export/excel.ts) 新增 `attachmentHeader()`,[app/api/statistics/export/route.ts](app/api/statistics/export/route.ts) 等 8 个导出路由 + [app/api/files/raw/[id]/route.ts](app/api/files/raw/%5Bid%5D/route.ts) 文件下载。

- **fix(statistics)**:`区域统计` 等中文 xlsx 文件名在 Node `Headers` API 抛 `TypeError: Cannot convert argument to a ByteString`(byte 22, value 21306)→ 500。统一改 `attachmentHeader()` 走 `filename=ASCII_fallback; filename*=UTF-8''<percent-encoded>` 双形式,老 IE 拿 ASCII、现代浏览器拿 UTF-8。同步覆盖 `/api/files/raw/[id]` 文件下载(`originalName` 也是中文,同一根因)
- **feat(form)**:新建开票 / 登记回款的合同 `ProFormSelect` option label 拼接 `合同号 · 合同标题 · 合同总额`,下拉搜索时可一眼看到合同金额;`Contract` 类型补 `totalAmount: string` 字段
- **fix(payment)**:登记回款 `FormCard` headerHint 渲染 `合同：undefined(客户名)`,根因是 `onChange` 拼 `pickedContract` 时漏塞 `contractNo`。option 改成 `contract: c` 整份合同塞入,`setPickedContract(o?.contract ?? null)`,以后扩字段不会再踩
- **refactor(invoice)**:开票表单合同选择器 option 同步对齐成 `contract: c` 写法,onChange 从 `o.contract?.customerId` 取值,两张表单结构统一
- **refactor(client)**:`lib/excel-client.ts` 的 `downloadExcel` 解析 `Content-Disposition` 之前用 `/filename=([^;]+)/` 拿到 ASCII 兜底而丢掉中文,改成优先 `filename*=UTF-8''` + `decodeURIComponent`,fallback 才退到 ASCII;三个统计页(总览/Top 客户/区域/员工业绩)改用 `downloadExcel(url)`,文件名以服务端 `Content-Disposition` 为单一来源,删手写 `<a download="中文.xlsx">`
- **test(unit)**:`tests/unit/lib/excel.test.ts` 加 4 条 `attachmentHeader` 单测(中文 / 纯 ASCII / 带空格 / `encodeURIComponent` round-trip),11/11 通过;端到端验证 8 个导出端点 200,文件名均带中文

### v0.5.0(2026-06-29)客户状态机下线(硬删)

业务反馈 v0.4.0 上线的客户状态机(5 态 + 4 条自动规则 + 7 天可撤销横幅)语义不清 / 自动化规则常误判, 整体硬下线。设计: [docs/superpowers/specs/2026-06-29-customer-status-deprecation.md](docs/superpowers/specs/2026-06-29-customer-status-deprecation.md)。

- **chore(customer)**:删 `Customer.status / lastAutoAppliedAt / lastAutoRule` 3 列 + `@@index([status])` (`Customer_status_idx`); 删 `enum CustomerStatus`(5 态); migration `20260629_drop_customer_status`(`DROP INDEX IF EXISTS` + `DROP COLUMN IF EXISTS`, idempotent, 状态列 v0.4.0 起为 String 故无需 backfill)
- **chore(lib)**:删 `lib/customer-status-transitions.ts` / `lib/customer-auto-rules.ts`; `lib/{status,dict-domain,dictionary-categories,use-status-enum,validators/customer,env,customer-update}.ts` 移除 `customer` StatusDomain 引用 / 字典 / 校验字段 / 错误码 `CUSTOMER_STATUS_TRANSITION_INVALID` / `CUSTOMER_AUTO_*`
- **chore(server)**:删 `server/services/customer/{status,automation}.ts` + `server/services/customer-status.ts` + `server/jobs/customer-status-suggest.ts`; 改 `server/services/customer/{crud,index}.ts` / `server/services/contract/{crud,status}.ts` / `server/jobs/runner.ts` / `server/events/bus.ts` / `server/services/statistics.ts` 移除外发调用
- **chore(api)**:删 `POST /api/customers/[id]/revert` 路由; 改 `GET/PATCH /api/customers/[id]` / `GET /api/customers/export` / `GET /api/jobs/[job]` / `GET /api/statistics/overview` 移除外发
- **chore(ui)**:删 `components/customers/auto-status-banner.tsx`; 详情页/列表页/表单移除「变更状态」入口 + 撤销横幅; 客户 PDF 改用合同级状态
- **chore(types|events|errors)**:`MessageType` enum 3 个 `CUSTOMER_STATUS_*` 值**保留**(历史消息 fallback); `bus.ts` `default` 分支渲染为「历史消息」; `operation-log-format.ts` `CUSTOMER_STATUS_*` action 返 null
- **refactor(schema)**:跨模块校验 R-02 / R-03 / R-13 删; R-16 指向 `lib/status-machine.ts`(通用抽象, 仍 4 实体共用)
- **chore(tests)**:删 `tests/{api,unit,unit/server}/customer-status*.test.ts` + `tests/e2e/08-customer-status.spec.ts`; 修 5 个 contract-* test + `customers-patch` / `customer-update` / `validators/customer` / `events-bus` / `contract-create-validation` / `customer-contract-overview-ownership` / e2e `05-invoice-payment-flow`
- **chore(docs)**:DESIGN-v3 §5.5 → deprecation 链接; PROJECT_SUMMARY §3.3.2 → 简化为 deprecation 总结; USER_MANUAL §5.1 状态表 / §5.6 客户状态自动联动 / FAQ Q5 全删; README 删 §3 客户状态机节 + 删 R-02/R-13; v0.4.0 spec `2026-06-28-customer-status-automation.md` 移入 `docs/superpowers/specs/_archive/`
- **test**:vitest 425/425(54 files, -14 customer-status 用例); typecheck 0 error; eslint 0 warning; 后续 e2e(跳过 08-customer-status)待 commit 前跑

提交 `BREAKING CHANGE` 一次性合并(单 commit, 涵盖所有 schema/lib/server/api/ui/types/tests/docs 改动)。

### v0.3.1(2026-06-26)员工档案 + 证书到期 cron + 资产下线 + 导航重构

- **feat(employee-profile)**:`EmployeeProfile` 表 + 5 张子表(教育/证书/工作经历/合同/家庭成员),`Attachment.category` 字段,`MessageType.CERTIFICATE_EXPIRING` 枚举值
- **feat(employee-profile)**:PR7-PR11 五批 — 批量操作 + 向导/子表打磨 + E2E 覆盖 + P0 阻塞修复 12 项 + 用户手册 v0.4 重做
- **feat(certificate)**:证书到期 cron 30/15/7 档(`certificate-expiry-check`)+ 列表页 + 用户列表 badge
- **chore(refactor)**:下线公司资产库(CompanyAsset)模块 — DROP CompanyAsset + DROP Attachment.assetId/isPrimary + DROP POLICY + DELETE 字典 ASSET_TAG(资产模块生命周期 13 天)
- **feat(message)**:Message.type 从 text 收紧到 enum MessageType(7 枚举值),加 type+receiverUserId+createdAt 复合索引
- **refactor(nav)**:统一返回按钮走 `useGoBack()` hook(浏览器历史优先 + fallback 兜底),删 30+ 处硬编码 `router.push('/x')`;详情页 5 分组合并为 ProfileHero + 卡片网格
- **fix(nav)**:消息中心 PageHeader 加 type='navigation' 提示
- **fix(lint)**:antd 新 API — `Space direction='vertical'` → `orientation='vertical'`
- **fix(dashboard)**:summary 接口把 range 塞进 overview 返回
- **fix(statistics)**:员工业绩页默认本月区间(与 dashboard 一致)
- **fix(invoice)**:开票保存 applyDate 改用 dayjs().toISOString() 兼容 string/dayjs
- **fix(invoice-new)**:合同下拉 pageSize 100 → 1000
- **fix(contract-export)**:新增项目负责人列,签订人/负责人只显示姓名
- **fix(users)**:详情页删右侧 Anchor 解决 active 不同步;SWR 多解一层;修 DepartmentTreeSelect 集成;加保存按钮;skeleton 永远卡死
- **test(e2e)**:场景 14 - 员工档案 CRUD + 附件上传端到端覆盖
- **chore(test)**:删 `tests/e2e/13-employee-batch-ops.spec.ts`(多选链路已移除)

**部署期观察**:6 个新迁移在 v0.3.0 → v0.3.1 之间手工应用(`20260630_message_type_enum_index` 试 3 次才成功),本次 1 commit `b2e9f1bdf` 是纯 refactor,deploy.sh 一键跑。详见 `docs/部署记录 — qt-biz v0.1.0 — Aliyun ECS.md` v0.3.1 节

**已知问题**:`contract-auto-complete` job 偶发 `TransactionWriteConflict`(PostgreSQL 40001,单实例 3.5G 机器无分布式锁,193 行扫描里 1 条失败);job 缺 retry loop,v0.3.2 / v0.4.0 跟进

### v0.3.0(2026-06-24)企业资产库模块下线

> 沿用 `20260623_drop_project_and_workflow` 的硬下线模式:删表 + 删代码 + 删权限 + 删菜单。详见 `prisma/migrations/20260628_drop_company_assets/`、`lib/permissions.ts`、`components/dashboard-shell.tsx`。

- **chore(asset)**:`CompanyAsset` 表 + `Attachment.assetId/isPrimary` 列 DROP,`RESOURCE.ASSET` 与 5 角色 ASSET 权限矩阵回收,`asset-expiring` 定时任务 / `ASSET_EXPIRING` 消息链路拆除
- `app/(app)/assets/`、`app/api/assets/`、`components/assets/`、`server/services/asset{,-stats,-expiry-job}.ts`、`lib/{assets,validators/asset}.ts`、`prisma/seed-assets.ts` 整目录/文件移除
- `ASSET_TYPE` / `ASSET_STATUS` / `ASSET_TYPE_MAP` / `ASSET_STATUS_MAP` / `ASSET_*` 错误码 / `menu.assets` / `asset.*` i18n 全部清掉
- 3 个 `seed:assets` / `migrate:asset-primary-attachments[:dry]` npm script 移除
- `ASSET_TAG` 字典白名单与 seed 同步清掉

### v0.3.0(2026-06-24)统计分析 round-2 收尾

详见 [docs/history/code-review/phase-review.md](docs/history/code-review/phase-review.md) 末尾 Round-2 修复节、[docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md) §8 / §9.7、[docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md) §11。

- **chore(statistics)**:round-2 工具与脚本入库 — `lib/date-range.ts` 统一前后端日期范围,`scripts/dev/seed-customers-contracts.ts` dev 测试数据,`scripts/shared/cleanup-minio-objects.ts` MinIO 桶清理
- **test(statistics)**:`tests/api/statistics-aggregation.test.ts` 4 条真实 DB 集成断言(账龄 total / REFUNDED 抵消 / unpaidAmount clamp / SALES short-circuit)
- **fix(statistics)**:修复 `unpaidAmount === 0` 断言(改用 delta 法验证 clamp 行为)
- **chore**:删除 `tests/e2e/99-debug-spacing.spec.ts`(引用已下线的 `/assets/new?type=PERFORMANCE`)

### v0.3.0(2026-06-23)合同 7→3 状态机 + 项目/工作流模块删除

- **chore(workflow)**:彻底删除项目管理和工作流引擎模块 — Project / WorkflowTemplate / WorkflowStage / WorkflowTask / WorkflowTaskInstance 五张表 DROP,5 个 dict 类别 `PROJECT_STATUS` 移除,12 个 dead 路由改 410 Gone,`action` 8→5,清掉 ~50 个 dead 字段/路由/文件
- **refactor(contract)**:合同状态机 7 态 → 3 态(DRAFT / ACTIVE / CLOSED)。SQL 迁移带断言(失败会回滚)+ 备份到 `_Contract_status_simplify_bak`;`migrate:contract-status-dict` 软停用 6 旧 code + upsert 3 新 code。4668 合同一次性收敛(524 ACTIVE / 4109 CLOSED / 35 DRAFT)
- **feat(contract)**:合同自动状态机 — `contract-auto-publish`(DRAFT 字段完整+附件 → ACTIVE)和 `contract-auto-complete`(ACTIVE 开票足额 → CLOSED)两个 cron job 落地
- **feat(customer)**:客户状态机 — 字段 `status` (ACTIVE / INACTIVE / PENDING) + 服务层规则(v0.4.0 升级为 5 态, v0.5.0 整体下线)
- **feat(announcement,message)**:公告详情页 + 消息未读计数 + 事件总线收敛
- **feat(invoice,payment)**:发票/回款详情页用 enum map 显示中文标签
- **feat(jobs)**:加 `/api/jobs/contract-expiry` 单跑端点
- **fix(invoice)**:R-08 累计开票包含 DRAFT,避免超额创建草稿
- **chore(refactor)**:6 月业务收紧 — 删 `Project.budgetAmount` + `PaymentAllocation` + OperationLog 审计字段;6 个 ts-nocheck 全部清退
- **feat(data)**:旧 FineUI MySQL 数据迁移 CLI 落盘

部署期 hotfix(`6c3cd090`):Zod v4 `.partial()` 不允许在含 `.refine()` 的 schema 上 — `lib/validators/announcement.ts` 拆出 `announcementFields` 单点真理;`20260626_invoice_attachments_json` 加 `IF NOT EXISTS` 幂等。

### v0.2.0(2026-06-22)合同/项目收紧 + 业务纯化

> 注:v0.3.0 之后此版本引入的"项目"功能已被删除,以下记录保留作历史参考。

- **feat(contract)**:合同管理新增「负责人」字段,创建/编辑可从员工列表选任意 ACTIVE 员工,默认继承 `customer.ownerUserId`
- **feat(project)**:项目详情页 admin-only 删除按钮(状态门控 `PLANNED / CANCELLED`,级联软删 `WorkflowTaskInstance` + `ProjectProgressLog`)。v0.3.0 后随项目模块整体下线
- **feat(payment)**:回款列表关键字搜索扩到「客户名称」
- **refactor(clean-up)**:项目回归纯业务 —— 移除「项目预算」+「回款分配明细」两个非核心横切功能
- **feat(audit)**:`OperationLog` 补 6 字段 `userAgent / requestId / method / path / status / errorMessage` + 配套索引 + 500 字符 `userAgent` CHECK 约束
- **feat(api)**:`GET /api/operation-logs` 增 6 字段与 `ip(contains) / status` 过滤;新增详情接口 `GET /api/operation-logs/[id]` 含 entity 名称 best-effort 反查
- **feat(ui)**:`/admin/operation-logs` 重写 — 状态 / IP 列、6 档快速时间区间、系统用户紫色徽标、动作中文标签、CSV 导出(带 BOM),行点击打开抽屉
- **feat(contract)**:合同状态机自动转换落地 — `tryAutoExecuteContract` / `tryAutoCompleteContract` / `tryAutoExpireContract` 三个钩子 + `runContractExpiryJob` 每日 01:00 扫过期合同
- **feat(schema)**:`User.isSystem Boolean @default(false)` + 迁移创建 `system` 占位用户(不可登录)
