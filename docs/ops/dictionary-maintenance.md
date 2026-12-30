# 数据字典与参数维护说明(v0.30.0 起)

> 现行文档对应左侧【系统 → 字典与参数】（`/admin/dictionaries`）的两个 Tab：`数据字典` 与 `业务参数`。进入该页面菜单需 `SYSTEM_CONFIG.READ`。
>
> 字典相关有三个不同层次的定义文件，职责不要混淆：
> - **管理端分组与可写性权威**：`lib/dictionary/registry.ts` 的 `DICT_CATEGORY_SPECS`（17 个 UI 类目 = 5 可维护 + 10 系统只读 + 2 历史归档，`isDictEditable()` 决定能否写）。
> - **API 类目白名单**：`lib/dictionary/categories.ts` 的 `ALLOWED_DICTIONARY_CATEGORIES`（16 类 = 5 个可维护类目 + 9 个枚举/状态机类目 + 2 个历史归档；不含 `REGION`）。
> - **种子初始条目来源**：`scripts/shared/dict-defs.ts` 的 `DICT_DEFS`（17 个种子 category = 上述 16 类 + 预留的 `PERSONNEL_CERT_TYPE`，不含由区域同步脚本管理的 `REGION`）。`prisma/seed.ts` 与 `scripts/shared/seed-dicts.ts` 都从这里 import；它只定义**种子初始值**，不再单独决定页面能维护哪些类目。

## 一、三组类目与维护边界

| 管理端分组 | 类目数 | 用途与消费方 | 维护方式 |
|---|---|---|---|
| **可维护字典**（`editable`） | **5**：客户行业 `CUSTOMER_INDUSTRY`、客户来源 `CUSTOMER_SOURCE`、服务类型 `SERVICE_TYPE`、最高学历 `EDUCATION_LEVEL`、员工合同类型 `CONTRACT_TYPE` | 分别绑定 `Customer.industry`、`Customer.sourceChannel`、`Contract.serviceType`、`EmployeeProfile.education`、`EmployeeProfile.contractType`；供业务表单下拉、筛选、列表与详情 label 展示 | 在【字典与参数 → 数据字典】新增、改 label/sort、启停、批量启停、导入/导出；后端 `isDictEditable` 强校验 |
| **系统内置枚举**（`system`） | **10**：上述 16 类白名单中的 9 个枚举/状态机类目（客户类型、客户规模、合同付款方式、发票类型、收款方式、审批动作、合同状态、开票状态、回款状态）+ `REGION` 行政区域树 | code 受 TS 枚举、后端 Zod 或状态机约束；`REGION` 由省市区同步脚本/迁移统一管理 | **页面与 service 双重只读**（写接口拒写），仅可查看、检索与导出 |
| **历史归档**（`archived`） | **2**：跟进方式 `FOLLOW_METHOD`、跟进结果 `FOLLOW_RESULT` | 原客户跟进（`FollowUp`）功能已于 2026-06 下线，仅为历史字典数据保留查阅 | **只读且标记 `deprecated`**：不支持新增、编辑、启停或导入 |

**为什么只开放这 5 类可维护**：它们直接作为字符串 code 存入对应业务字段，页面改 label 或停用能一致反映到下拉与历史 labelMap。其余 9 个枚举/状态机类目的 code 被后端校验与状态流转硬约束，`REGION` 由行政树同步管理，跟进方式/结果对应的业务功能已下线；把它们开放编辑会让后台改动与真实业务规则脱节（见 §六）。

## 二、类目数量关系与权限

数量关系一句话记住：**管理页显示 17 类（5 + 10 + 2）；API 管理白名单 16 类（17 类去掉 `REGION`）；种子 `DICT_DEFS` 覆盖另外 17 个 category（16 类白名单加 `PERSONNEL_CERT_TYPE`）**。

- `PERSONNEL_CERT_TYPE` 不在 UI 17 类中，也不在 `ALLOWED_DICTIONARY_CATEGORIES` 中：分页/关键字/含停用的管理查询和写入会被拒绝；不带分页/筛选参数的旧式 `GET /api/dictionaries?category=PERSONNEL_CERT_TYPE` 兼容分支仍可直读启用项。
- **菜单权限 vs 字典 API 兼容权限**：左侧【系统 → 字典与参数】菜单要求 `SYSTEM_CONFIG.READ`。字典 service 的 `requireDictManage` 对非 `EXPORT` 操作允许 `SYSTEM_CONFIG` 对应 action **或**旧 `DICTIONARY` 对应 action 任一命中；因此内置非 ADMIN 角色（默认只有 `DICTIONARY.READ`）仍能调用 `useDict` 读取启用下拉，但看不到「字典与参数」菜单。导出（`/api/dictionaries/export`）只认 `SYSTEM_CONFIG.EXPORT`；下载导入模板要求 `CREATE`。
- 全局 label 映射 `GET /api/dictionaries?view=labelMap&category=...` 登录即可读，覆盖启用与停用项，供历史数据中文回显。

## 三、权威来源与真实消费口径

- **管理页侧栏、分组标题、只读原因与绑定统计字段**：`lib/dictionary/registry.ts` 的 `DICT_CATEGORY_SPECS`；`lib/dictionary/domain.ts` 的 `DICT_META` 在模块加载时会按它同步已存在条目的 `readonly`、label 与 description。
- **允许进入管理分页/新增接口的 category 集合**：`lib/dictionary/categories.ts` 的 `ALLOWED_DICTIONARY_CATEGORIES`（16 类）。写入还需再过 `isDictEditable(category)`（只放行 5 类）。
- **初始种子条目**：`scripts/shared/dict-defs.ts` 的 `DICT_DEFS`（去掉了已下线的 `CUSTOMER_STATUS` 与从未进白名单的 `PROJECT_STATUS`）。`REGION` 不在 `DICT_DEFS` 中，由区域同步/迁移脚本维护。
- **下拉与展示**：业务下拉用 `useDict(category)` 只拉 `isActive=true` 项；列表/详情/表单中文 label 用 `useDictLabelMap(category)` 拉全量（含停用）`code → label` 映射。`SERVICE_TYPE` 中 `LEGACY-` 前缀条目仍可通过 `groupDictByLegacy` 分组展示；固定状态徽章/PDF 若直接引用 `lib/shared/enum-maps.ts` 的状态枚举 map，则按该 map 显示。

## 四、修改字典条目流程

### 1. 改 label / 排序 / 启停（仅 5 类可维护字典）

进入【系统 → 字典与参数 → 数据字典】，左侧选「可维护字典」下的类目后操作，**不需要改代码或重启服务**：
- `label` 最长 80 字符，`sort` 为 0～9999 整数（列表默认按 `sort asc, code asc` 排列）。写操作要求 `SYSTEM_CONFIG.UPDATE`（或旧 `DICTIONARY.UPDATE`），新增要求 `CREATE`。
- 启停可单行切换或用「批量启停」（`POST /api/dictionaries/batch-status`，一次仅处理同一可维护类目）。
- 页面在写操作完成后调用 `refreshDict(category)`：同标签页的启用下拉 `useDict` 与中文映射 `useDictLabelMap` 都会刷新。慢请求返回有乱序保护，不会用旧响应覆盖已切换的新视图；重排时对相同 `sort` 值也能稳定提交并保持顺序。

### 2. 新增条目与编码规则（仅 5 类）

选对应可维护类目点「新增字典项」，填 code + label + sort（可维护 5 类均为平铺表，`parentCode` 不用于它们）。**CODE 建后不可改**（`dictUpdateSchema` 只接受 `label`/`sort`/`isActive`；改业务编码需要新建编码再停用旧编码）。

> **code 规则**：`/^[A-Z][A-Z0-9_.]*$/` 且最长 40 字符（允许点号，如 `SERVICE.01`），同一 `(category, code)` 数据库唯一。不要用全小写、中划线或数字起始的 code。

### 3. 加新类目(罕见)

新增一个管理页可见类目不能只改 `DICT_DEFS`，需同步评估并修改：
1. `lib/dictionary/registry.ts` 的 `DICT_CATEGORY_SPECS`（分组、label、只读性、形态、说明；若为可维护类还需声明 `binding` 模型与字段，才能统计引用数/查明细）。
2. `lib/dictionary/categories.ts` 的 `ALLOWED_DICTIONARY_CATEGORIES` 与 `DICTIONARY_CATEGORY_LABEL`（若允许进入管理 API）。
3. `lib/dictionary/domain.ts` 的 `DICT_META`、`CATEGORY_DOMAIN_MAP`（以及新域对应的 `DICT_DOMAINS`）；模块加载时的注册表对齐循环只更新 `DICT_META` 中已存在的键，新类目必须显式补 `DICT_META` 条目。
4. 若需要初始种子数据，在 `scripts/shared/dict-defs.ts` 的 `DICT_DEFS` 添加条目；若希望业务表单使用，还要在对应业务表单接入 `useDict` / `useDictLabelMap`，并补权限与集成测试。

### 4. 引用保护、停用与导入导出

- **引用计数与明细**：5 类可维护字典列表显示「业务引用」数（统计未软删 `Customer`/`Contract`；员工档案统计未软删 `EmployeeProfile` 且关联 `User` 未软删），点击可分页查看引用记录标题、副标题并跳转对应详情。
- **停用即保护，绝不硬删**：`DELETE /api/dictionaries/[id]` 在 service 中执行软停用 `isActive=false`。有引用项仍可在确认后停用——页面弹窗明示当前引用条数与影响；停用后新业务下拉不再返回该项，但历史数据因全量 labelMap 仍显示中文名。编辑已有该值时，表单 Select 会追加一个禁用的「中文名（已停用）」选项保留当前值，避免保存无关字段时误清空或回显裸 code。**不要**绕过应用直接用 SQL 物理删 `Dictionary` 行。
- **Excel 导入**：下载模板（含「导入数据」「填写说明」两个 sheet）后上传 `.xlsx`（≤2MB、数据行 1～2000 行，列 `编码/名称/排序`）。先走 `/api/dictionaries/import/preview` 预检再 commit：
  - `createOnly`（仅新增）：文件内部重复编码或库内已存在编码均报错，新编码默认 `isActive=true`。
  - `upsertLabel`（新增并更新名称）：新编码新增并默认启用；已有编码更新 `label` 及显式填写的 `sort`（未填 sort 保留原排序），**不改变原 `isActive`**。
  - 任一行校验失败整批拒绝、不部分入库；成功提交写 `DICT_IMPORT` 审计。
- **Excel 导出**：`GET /api/dictionaries/export?category=...` 导出该类目全部条目（含停用），列含编码、名称、排序、启用状态、业务引用数（只读类目显示 `—`）与最近更新时间；需 `SYSTEM_CONFIG.EXPORT`。

## 五、生产部署顺序

### 日常升级（现有生产库）

直接走标准部署（见 [deploy-current.md](deploy-current.md)）。日常 `deploy.sh` 按顺序执行 `sync-cron.sh`（前置同步阶段）、`prisma migrate deploy`、`release:publish`、`seed-roles.ts --preserve-permissions`，然后重启 `qt-app.service`；**不会执行全量 `npm run seed` 或 `seed-dicts`**：
- **角色权限、字典与在线参数跨部署保留**：`seed-roles.ts --preserve-permissions` 对已存在的 5 个内置角色只执行 `update: { isSystem: true }`，**绝不覆盖** DB 中的 `permissions`、`name`、`description`；只有缺失的内置角色才按代码默认矩阵 `create` 补建，`system` 占位用户照旧 upsert。数据库迁移负责把默认权限新增/角色兼容映射**一次性幂等合并**到 `Role.permissions`，之后日常部署不再用代码矩阵重置权限。因此：① 迁移合入的权限映射保留；② 管理员在【角色权限】页给内置角色（含给非 ADMIN 角色授 `AI_USAGE`/`SYSTEM_*` 等）额外做的自定义授权在后续日常部署后仍然有效；③ 在线改过的字典 `label`/`sort`/启停状态与 `SystemConfig` 参数覆盖也原样保留。
- **手动重置命令要分清**：只有运维**手动执行不带参数的 `npm run seed-roles`**（直接 `tsx` 调用时不传 `--preserve-permissions`）才会把 5 个内置角色的 `permissions`/`name`/`description` 重置回静态 `ROLE_PERMISSIONS`；显式执行全量 `npm run seed` 也会经 `prisma/seed.ts` 把内置角色重置回代码矩阵。运维日常补跑部署种子步骤时务必带 `--preserve-permissions`（`deploy.sh` 告警中给出的补跑命令已带该参数）。
- `scripts/shared/seed-dicts.ts` 的 upsert 是 `update: { label, sort }`（保留已有行 `isActive` 不变）：**手工重跑 `npm run seed-dicts` 会把 `DICT_DEFS` 收录条目的 label 和 sort 覆盖回种子初始值**！若确需重跑，先用字典导出功能备份，并知悉自定义新增但不在 `DICT_DEFS` 中的编码不会被删。

### 全新装机初始化（空库一次性）

全新库请先按 `AGENTS.md` / [db-bootstrap.md](db-bootstrap.md) 准备 `qt_app` 角色并通过统一入口 `bash scripts/shared/migrate-deploy.sh` 应用迁移（含已知 fresh DB 雷区补偿与新表 `qt_app` GRANT），再执行：

```bash
# 一次性写入 5 内置角色 + system actor + 5 部门 + DICT_DEFS 初始字典
npm run seed

# 创建首个管理员
npm run create-admin -- --employeeNo admin --name "系统管理员" --email admin@example.com --password '<强密码>'
```

系统初始账号（开发/测试环境）另用 `npm run seed:dev-users`。初始化完成后字典与参数的日常维护都转到页面进行。

## 六、为什么系统枚举不做“逐步开放编辑”(现行设计约束)

`CONTRACT_STATUS_MAP`、`INVOICE_STATUS_MAP`、`PAYMENT_STATUS_MAP` 等枚举/状态机映射由代码状态机和 Zod 校验共同约束（`CUSTOMER_STATUS_MAP` 已随 v0.5.0 下线，`PROJECT_STATUS_MAP` 更早已移除）。后台改字典 label 不会改变状态机允许的迁移路径，开放编辑只会制造“字典改了、业务不变”的假配置；同理，`REGION` 必须保持全国行政编码一致，跟进类字典对应的业务模块已下线。

因此 v0.30.0 的正式架构决定是**固定 5 类可维护业务字典 + 10 类系统只读 + 2 类历史归档**，而不是把“把 16 类全部字典化”继续列为待办。未来若业务确实要把某个新字段做成字典驱动，应按 §四.3 新增独立可维护类目并直接以 code 落业务字段，而不是开放既有状态机枚举。

## 七、缓存机制与已知限制

- **启用下拉缓存**：`lib/client/dict-client.ts` 的 `useDict(category)` 同时维护模块级 `Map` 与 SWR key `["dict", category]`，数据来自 `/api/dictionaries?category=<cat>`（只返回 `isActive=true`，按 `sort` 排序）；SWR 配置 `revalidateOnMount: !cache.has(category)`，因此模块 `Map` 命中时再次 mount 或 SPA 内切换路由都不会重新请求。
- **全量 labelMap 缓存**：`useDictLabelMap(category)` 使用 SWR key `["dict-label-map", category]`，请求 `/api/dictionaries?view=labelMap&category=...`，`revalidateOnFocus=false`，覆盖含停用项的中文名。
- **同标签页刷新**：字典管理页新增/编辑/启停/批量操作完成后调用 `refreshDict(category)`，清模块 `Map` 缓存、重新拉启用列表，无重验证地更新 `["dict", category]`，并触发 `["dict-label-map", category]` 重新拉取；当前标签页内下拉和历史 label 即刻一致。
- **跨标签页不主动广播**：没有 BroadcastChannel 推送，且其它标签页的模块级 `Map` 同样已命中缓存；其它已打开的标签页需**刷新整个页面**（或关闭后重开标签页）才能拉到最新字典下拉与 label——SPA 内路由切换不会清该缓存、不会触发重新拉取（与本节“同标签页刷新”由 `refreshDict` 主动清缓存的路径不同）。直接 SQL 改库同样不会触发前端缓存刷新，应避免手工改库。

## 八、在线参数白名单（23 项，免重启）

在线参数与数据字典同属系统配置在线治理能力，但存储在 `SystemConfig` 表、分散在下列三处页面维护，并由 `lib/shared/system-config-schema.ts` 的 `CONFIG_SPECS` 严格白名单控制（共 23 项，不在白名单内的 key 写入直接 400）：

| 所在页面位置 | scope | 项数 | 查看 / 修改权限 | 参数范围 |
|---|---|---|---|---|
| 【系统 → 字典与参数 → 业务参数】 | `system` | **10** | `SYSTEM_CONFIG.READ` / `SYSTEM_CONFIG.UPDATE` | 合同到期提醒档位（默认 30/7/1 天）、发票逾期提醒天数（30）、证书临期提醒档位（30/15/7）、生效后未开票天数（30）、开票后回款缺口天数（30）、提醒冷却天数（14，范围 1～90）；消息已读自动归档天数（90，回退 `MESSAGE_ARCHIVE_AFTER_DAYS`）、软删消息自动清除天数（30，回退 `MESSAGE_RECYCLE_PURGE_DAYS`）；账号连续失败锁定阈值（5 次）与首次锁定时长（15 分钟）。达到阈值后下一次锁定仍取首次时长，达到 `阈值 + 1` 次失败后的锁定取 `max(60 分钟, 4 × 首次锁定时长)` |
| 【系统 → 审计日志 → 留存治理】 | `operationLog` | **1** | `OPERATION_LOG.READ` / `OPERATION_LOG.UPDATE` | `operationLog.retentionYears` 操作日志保留年限（默认 5 年，整数 3～10 年） |
| 【系统 → AI 用量与任务 → AI 策略】 | `ai` | **12** | `AI_USAGE.READ` / `AI_USAGE.UPDATE` | 3 个开关 `ai.enabled`/`ai.prefillEnabled`/`ai.reviewEnabled`（分别回退 `DEEPSEEK_ENABLED`/`DEEPSEEK_PREFILL_ENABLED`/`DEEPSEEK_REVIEW_ENABLED`）；2 个小时限额 `ai.prefillHourlyLimit`(30)/`ai.reviewHourlyLimit`(20)；模型 Token 单价 `ai.modelPricesUsdPer1M` 与 OCR 每页单价 `ai.ocrPriceUsdPerPage`(默认 `0.000225` USD，即 $0.225/千页)；日成本上限 `ai.dailyCostLimitUsd`(默认 5，回退 `AI_DAILY_COST_LIMIT_USD`)；月预算 `ai.monthlyBudgetUsd`(默认空=不限)、`ai.budgetMode`(默认 `WARN`，可切 `BLOCK`)、预警比例 `ai.budgetWarnPercent`(默认 80，50～100)；用量明细留存天数 `ai.usageDetailRetentionDays`(默认 180，30～730) |

统一读取与写入规则：
- **三级回退**：生效值按 **DB 覆盖 > env（仅该 spec 声明了 `envKey` 时）> 代码默认值** 解析；DB 或 env 值不符合该项 Zod schema 时打警告并继续落下一级，不让坏配置击穿业务。「恢复默认」删除对应 DB 覆盖行后重新按 env/默认解析。
- **免重启生效**：Node 进程内缓存 TTL 为 **15 秒**（`CACHE_TTL_MS = 15_000`），读取接口/消费点按需 `ensureConfigFresh()`；保存（`PUT /api/system/config`）与恢复默认（`POST /api/system/config/reset`）在事务提交后立即重载本进程缓存。因此本进程立即生效，其它 Node 进程最迟在 15s TTL 到期后的下一次读取生效。缓存加载带请求序号，旧慢查询不会覆盖新写入后的缓存。
- **事务、权限与审计**：保存与重置都在写库前完成全部键存在性、每项写权限、Zod 值校验与合并后的跨字段校验（`budgetMode=BLOCK` 时 `monthlyBudgetUsd` 必须为 >0 数值），随后在同一 DB 事务内 upsert/delete `SystemConfig` 并调用 `audit()` 写 `SYSTEM_CONFIG_UPDATE` / `SYSTEM_CONFIG_RESET`（entity 为 `SystemConfig`，entityId 为参数 key）；任一项失败全部回滚。
- **密钥与未在线化配置**：`DEEPSEEK_API_KEY`、`CRON_SECRET` 只存 `.env`；模型名（`DEEPSEEK_MODEL`/`DEEPSEEK_EXTRACT_MODEL`/`DEEPSEEK_REVIEW_MODEL`）与经营解读开关 `DEEPSEEK_BUSINESS_REPORT_ENABLED` 仍从 env 读取，不在 23 项在线白名单内。AI 月度 `WARN` 预算预警只写页面横幅与 `OperationLog`（`AI_BUDGET_WARNING`），不发站内信、不改 `MessageType`；`BLOCK` 与 `operationLog` 归档规则详见用户手册 §12.8 与 §12.5。
