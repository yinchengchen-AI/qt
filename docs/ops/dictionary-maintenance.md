# 数据字典与在线参数维护说明

> 最近核对：2026-12-31（代码基线 v0.31.1）。字典条目存 `Dictionary` 表；在线参数覆盖存 `SystemConfig` 表（白名单 23 项）。本文写清仓库里三套字典清单的差异，避免维护改错文件。

## 1. 真源文件与三套清单关系

| 位置 | 符号 | 作用 |
|---|---|---|
| `lib/dictionary/registry.ts` | `DICT_CATEGORY_SPECS` | **管理页分组与可写边界权威来源**：17 个页面类目（5 可维护 + 10 系统只读 + 2 历史归档）、label、`shape`（table/tree）、`binding` 绑定字段、`isDictEditable(category)` |
| `lib/dictionary/categories.ts` | `ALLOWED_DICTIONARY_CATEGORIES` / `dictCategoryEnum` | **16 项 API 白名单**（等于上面 17 项减去 `REGION`，包含 2 个归档 `FOLLOW_*`），用于 `dictCreateSchema` 和 `listAll` 显式 `category` 参数校验 |
| `scripts/shared/dict-defs.ts` | `DICT_DEFS` | **种子初始数据**：107 条、17 个种子类目 = 16 项 API 白名单全部种子 + 预留未注册的 `PERSONNEL_CERT_TYPE`（7 条）；**不含 `REGION`** |
| `lib/dictionary/domain.ts` | `DICT_META` / `DICT_DOMAINS` / `categoriesInDomain` | 旧业务域分组与元数据；加载时只对 `DICT_META` 已存在的键从 specs 同步 `label/readonly/description`（保留 `meta.shape`），**不会自动补新 spec 键或删除旧键** |
| `lib/shared/system-config-schema.ts` | `CONFIG_SPECS` | **23 项在线参数白名单**（`system` 10、`operationLog` 1、`ai` 12），定义类型、默认值、`envKey` 回退、Zod 校验、写权限和单位 |
| `server/services/system/config.ts` | `getConfig` / `ensureConfigFresh` / `writeConfigOverrides` / `resetConfigOverrides` | 在线参数三级回退、15s 进程缓存、保存/恢复默认事务与审计 |

三个集合的关系一句话记牢：

```text
管理页 DICT_CATEGORY_SPECS（17） = 可维护 5 + 系统只读 10（含 REGION）+ 归档 2
API 白名单 ALLOWED（16）          = 上述 17 项去掉 REGION（含归档 2）
种子 DICT_DEFS 类目（17）         = API 白名单 16 + 预留 PERSONNEL_CERT_TYPE（无 REGION）
```

由此推出几个容易踩坑的事实：

- **`REGION` 怎么在页面显示**：`DictManageTab` 对 `REGION` 固定请求 `/api/dictionaries?category=REGION&tree=true`。不带分页/`includeInactive`/关键词参数的 `?category=` 请求命中 `app/api/dictionaries/route.ts` 的 **legacy 快捷分支**：只要求 `requireDictManage(user, READ)`，直接按 category 查 `isActive=true`（`tree=true` 时 `buildDictTree`），**不经过 `listAll` 里的 `assertAllowedCategory`**。
- **`PERSONNEL_CERT_TYPE` 为什么页面看不到却能 legacy 查到**：`dict-defs.ts` 文件头注释写明它“不在白名单，预留给人员证书模块，仅经 legacy `?category=` 分支可读”。它不在 specs、不在 `DICT_META`、不在 16 项白名单；`getDictSummary` 只遍历 specs 所以左侧目录和计数不含它。legacy 快捷分支不校验白名单故 `?category=PERSONNEL_CERT_TYPE` 能读到那 7 条；分页 `listAll({category:'PERSONNEL_CERT_TYPE'})` 则被 `assertAllowedCategory` 400 拒绝。
- **业务表单省市区不用 `REGION` 表**：客户表单 `LocationCascader` 用静态生成的 `lib/shared/china-divisions.ts` 中的 `ZHEJIANG_DIVISIONS`（`npm run divisions` 从 `china-area-data` 生成，含杭州区划与镇街覆盖），不查 `Dictionary.REGION`。表里的 `REGION` 是早期 FineUI 迁移写入的 26 个 `R...` 旧区域遗留。全新库只跑 `npm run seed` 不生成 `REGION` 行，所以管理页 `REGION` 树为空属预期，不影响客户表单所在地选择。

## 2. 管理页 17 个类目边界

入口：【系统 → 字典与参数 → 数据字典】（`/admin/dictionaries?tab=dict`），**页面本身要求 `SYSTEM_CONFIG.READ`**（默认只有 ADMIN 能进）。左侧按 `spec.group` 分三组。

### 2.1 可维护字典（5 类，`group='editable'`, `readonly=false`）

| category | 页面标签 | 业务绑定（引用计数来源） | 消费位置 |
|---|---|---|---|
| `CUSTOMER_INDUSTRY` | 客户行业 | `Customer.industry` | 客户新增/编辑下拉与列表筛选 |
| `CUSTOMER_SOURCE` | 客户来源 | `Customer.sourceChannel` | 客户表单与筛选 |
| `SERVICE_TYPE` | 服务类型 | `Contract.serviceType` | 合同表单、筛选与统计；含 `LEGACY-*` 历史编码（分组展示） |
| `EDUCATION_LEVEL` | 最高学历 | `EmployeeProfile.education` | 员工档案最高学历与学历子表下拉 |
| `CONTRACT_TYPE` | 员工合同类型（员工档案） | `EmployeeProfile.contractType` | 员工档案劳动合同性质下拉；**不是业务销售合同类型** |

### 2.2 系统只读（10 类，`group='system'`, `readonly=true`）

- 9 个平铺类目：`CUSTOMER_TYPE`、`CUSTOMER_SCALE`、`CONTRACT_PAYMENT_METHOD`、`INVOICE_TYPE`、`PAYMENT_RECEIVE_METHOD`、`REVIEW_ACTION`、`CONTRACT_STATUS`、`INVOICE_STATUS`、`PAYMENT_STATUS`；加 1 个树形类目 `REGION`（`shape='tree'`）。
- 全部只读查看；即使角色矩阵授了 `SYSTEM_CONFIG.UPDATE` 或旧 `DICTIONARY.UPDATE`，`assertWritableCategory` 仍返回 403。
- **为什么不开放状态枚举编辑**：状态值由 `lib/types/enums.ts`、Zod、状态机 service 与标签映射共同约束。改数据库字典 label 不会改变状态机允许的 code，开放编辑只会造成“字典改了、业务没变”的假配置。

### 2.3 历史归档（2 类，`group='archived'`, `readonly=true`, `deprecated=true`）

`FOLLOW_METHOD`、`FOLLOW_RESULT` 是 2026-06 下线的客户跟进遗留字典，仅供历史数据与审计追溯查看，后端拒写，新功能不要再接入。

## 3. 日常维护操作规则

### 3.1 权限规则

1. **页面门禁**：`/admin/dictionaries` 要求 `SYSTEM_CONFIG.READ`。只有旧 `DICTIONARY.READ` 的角色可以正常在业务表单拉下拉，但进不了管理页。
2. **Service `requireDictManage(action)`**：非 `EXPORT` 操作接受 `SYSTEM_CONFIG.<action>` 或旧 `DICTIONARY.<action>` 任一；`EXPORT` **只认 `SYSTEM_CONFIG.EXPORT`**。
3. **类目写权限**：所有写操作还过 `assertWritableCategory`（`isDictEditable`），只允许 5 个可维护类目。`DELETE /api/dictionaries/[id]` 执行软停用 `isActive=false`，不物理删除。

### 3.2 新增、编辑、排序、启停与引用保护

- `code`：正则 `^[A-Z][A-Z0-9_.]*$`，最长 40 字符，同 `(category, code)` 唯一，重复新增抛 409；**建后不可改**（`dictUpdateSchema` 只收 `label/sort/isActive`）。5 个可维护类目均为平铺表（create schema 虽允许可选 `parentCode` 并校验同 category 父项存在，业务维护不需要填）。
- `label`：trim 非空、最长 80 字；`sort`：0～9999 整数（默认 0），列表按 `sort asc, code asc` 排序。
- **停用即保护、绝不硬删**：停用后新业务下拉 `useDict` 不再返回，但历史记录用 `useDictLabelMap`（含停用项）仍显示中文名；编辑含旧值的历史记录时表单通过 `lib/shared/dict-options.ts` 注入禁用的“中文名（已停用）”保留选项，避免保存其他字段误清空。
- **后端强校验的不对称边界**：合同 `serviceType` 在 `createContract/updateContract` 里有 `assertServiceTypeInDict`：必须存在，未启用时只允许编辑保留原值（`code === previousCode`），新建或改选停用项报 400。客户 `industry/sourceChannel` 与档案 `education/contractType` 的 Zod 主要是字符串长度限制，**没有同等 service 字典启用校验**，主要靠下拉与停用保留选项约束。开发者不要默认 5 类都有 service code 白名单拦截。
- **引用计数与明细**：5 个可维护类目显示 `usageCount`，可点击查看引用记录并跳转详情（排除软删客户/合同；员工档案额外排除关联软删 `User`）。其余类目引用计数显示 `—`。

### 3.3 Excel 导入与导出

- 导入入口需 `requireDictManage(CREATE)`（`upsertLabel` 若包含已存在编码的更新项，commit 时还会逐项要求 `UPDATE` 权限）。文件限制：`.xlsx` ≤**2MB**，有效数据 **1～2000 行**，列为 `编码 / 名称 / 排序`（模板 sheet 还有“填写说明”）。**编码和名称都为空的行直接跳过**（即使残留排序或格式也不生成幽灵行）。
- 流程：下载模板 → 填数据 → 上传调 `/api/dictionaries/import/preview` 预检 → 确认后调 `/api/dictionaries/import/commit` 提交。**任一行校验失败整批拒绝，绝不部分入库**，全部成功在一个事务里写入并写 `DICT_IMPORT` 审计。
- 两种模式：
  - `createOnly`（仅新增）：文件内部重复 code 或库内已存在 code 均报错；新增项默认 `isActive=true`。
  - `upsertLabel`（新增并更新名称）：新编码新增并默认启用；已有编码更新 `label` 以及**显式填写了的 `sort`**（未填 sort 保留原排序），**绝不改变原 `isActive` 状态**，也不改 `code`。
- 导出 `GET /api/dictionaries/export?category=...`：导出该类目全部条目（含停用），列含编码、名称、排序、状态、业务引用数（只读类目不适用）和更新时间；文件名 `数据字典_<类目名>_<日期>.xlsx`，权限只认 `SYSTEM_CONFIG.EXPORT`。

## 4. 新增或调整字典类目的开发清单

日常业务“改 label/启停已有可维护条目”不用改代码。只有当业务真的新增一种由 `code` 落业务字段的字典类目时才动代码，按下面清单检查：

1. `lib/dictionary/registry.ts`：在 `DICT_CATEGORY_SPECS` 加 `DictCategorySpec`；若可维护，声明 `binding: { model: 'customer'|'contract'|'employeeProfile', field: ... }`（类型 `DictBinding` 目前限定这三模型五字段联合类型，绑定新字段时需同步扩展 `DictBinding` 类型与 `countUsagesByCode` 查询分支！）。
2. `lib/dictionary/categories.ts`：若非特殊树类目需要进入 16 项 API 白名单与创建校验，同步 `ALLOWED_DICTIONARY_CATEGORIES` 与 `DICTIONARY_CATEGORY_LABEL`（若决定支持 REGION 式特殊入口，明确是否加白名单及对应树/分页路由分支）。
3. `lib/dictionary/domain.ts`：在 `DICT_META` 和 `CATEGORY_DOMAIN_MAP` 显式加键与所属域（因为加载同步循环只更新 `DICT_META` 已存在的键，漏加 `DICT_META` 会导致 `DICT_META[cat]` undefined）。
4. `lib/dictionary/tree.ts` / `useDict` 调用点：树形类目确认 `parentCode` 建树与循环父级保护，平铺类目确认表单用 `useDict` 和 `useDictLabelMap` 接入。
5. 种子数据：需要初始条目时在 `scripts/shared/dict-defs.ts` 添加（评估是否放进 `ALLOWED` 与页面 spec，三者不一致要有明确理由并写测试）。状态/固定枚举**不要**因为想改标签就做成可维护字典。
6. 补测试：页面分组、`requireDictManage` 权限与旧 `DICTIONARY` 兼容、非可维护类目拒写、停用 labelMap 保留、引用计数软删过滤、导入整批回滚与权限测试。

## 5. 缓存机制与跨标签页限制

- `lib/client/dict-client.ts` 的 `useDict(category)`：内部维护模块级 `Map<string, DictItem[]>`，同时用 SWR key `["dict", category]`（`fallbackData` 取 Map，`revalidateOnMount: !cache.has(category)`）。首次拉 `/api/dictionaries?category=...`（legacy 分支返回启用 `{code,label}`）成功后写 Map 和 React state。Map 一旦命中，SPA 内再次挂载或切路由**不会重新请求**。
- `useDictLabelMap(category)`：SWR key `["dict-label-map", category]`，请求 `/api/dictionaries?view=labelMap&category=...`（route 先 `requireSession()`，`getDictLabelMap` 查询含停用行返回 `{code: label}`），`revalidateOnFocus=false`，同标签页内切窗口焦点不重拉。
- **本标签页主动刷新**：管理页写操作完成后调 `refreshDict(category)`：清 Map → 重新 fetch 启用列表写回 Map → `mutate(["dict", category], data, { revalidate:false })` 更新所有挂载的 `useDict` → `mutate(["dict-label-map", category])` 重拉全量中文映射。慢请求/切换类目时组件内有 selectedCategory 等保护避免串显（见 `DictManageTab`）。
- **跨标签页不自动同步**：没有 BroadcastChannel，其他标签页各自的模块 Map 和 SWR 缓存仍然命中旧值，且 `revalidateOnFocus=false`。改完字典后让其他标签页用户**整页刷新（F5）**；直接 SQL 改 `Dictionary` 也不会触发 `refreshDict` 或审计，禁止绕过应用改字典。

## 6. 三个手工脚本各自会改什么（防误跑）

| 命令 | 实际行为 | 风险提醒 |
|---|---|---|
| `npm run seed`（`prisma/seed.ts`） | upsert 5 内置角色并把 `permissions/name/description` 重置为代码默认矩阵；upsert `system` 占位 user；对 `DICT_DEFS` 做 `upsert`（`update: { label, sort }`，保留已有 `isActive`）并 upsert 5 个种子部门（3 顶级 + 技术部 2 子部门） | **仅限全新空库初始化一次**。生产日常部署绝不跑；不要在已有自定义权限/字典改名的库上跑 |
| `npm run seed-dicts`（`scripts/shared/seed-dicts.ts`） | 对 `DICT_DEFS` 逐条 `upsert`：`create` 全字段，`update: { label, sort }`（**保留已有 `isActive` 不变**），不删除额外编码 | 会把种子内条目的中文名与排序**重置回初始值**（你在页面上改过的 label 会丢）。确需重跑先用字典导出备份 |
| `npm run sync-dict`（`scripts/shared/sync-dict-from-enum.ts`） | 名字叫“枚举同步器”，但当前 `TARGETS` 白名单**只有 `CONTRACT_STATUS` 一类**（文件头注释提其他业务枚举是过时注释）。规则：enum 有 DB 缺则 insert，已有则更新 `label/sort` 并强制 `isActive=true`，enum 没有但 DB active 则软停用 `isActive=false` | 支持 `--dry-run`、`--only=CONTRACT_STATUS`。它不是全量字典同步器；不要凭文件名以为它会同步 16 个类目 |
| `npm run divisions`（`scripts/shared/generate-divisions.cjs`） | 从 `china-area-data` 重新生成静态 `lib/shared/china-divisions.ts`（含杭州区划覆盖逻辑），**不写数据库** | 产出文件已纳入 git，只有区划源数据调整时运行并提交生成的 ts 文件 |

### 日常部署为什么不会冲掉线上字典和权限

`scripts/prod/deploy.sh` 只依次跑：迁移 `prisma migrate deploy`（迁移里可能有针对特定版本的幂等一次性权限/结构变更）→ `release:publish` → `seed-roles.ts --preserve-permissions` → 重启应用。

- `seed-roles --preserve-permissions` 对已存在的 5 个内置角色 update 只写 `{ isSystem: true }`，不动 `permissions/name/description`；只补建缺失角色（按代码 `ROLE_PERMISSIONS`）并照旧 upsert `system` 占位用户。
- 部署**不执行** `npm run seed` 或 `seed-dicts`，所以页面改过的字典 `label/sort/isActive` 与 `SystemConfig` 在线覆盖跨部署保留。
- 手动补跑部署角色步骤必须带参：`npx tsx scripts/shared/seed-roles.ts --preserve-permissions`（npm 调用写法 `npm run seed-roles -- --preserve-permissions`）。不带参会全量重置内置角色权限/名称/描述。

## 7. 在线参数白名单（23 项，免重启）

在线参数与字典共用“系统在线配置”治理思路，但存 `SystemConfig(key, value JSON)`，由 `CONFIG_SPECS` 严格白名单控制（不在 23 项内的 key 写入直接 400）。

### 7.1 参数分布与所在页面

| 所在页面 | scope | 项数 | 查看 / 修改权限 | 包含的参数 key（默认值） |
|---|---|---|---|---|
| 【系统 → 字典与参数 → 业务参数】（`/admin/dictionaries?tab=params`） | `system` | **10** | `SYSTEM_CONFIG.READ` / `SYSTEM_CONFIG.UPDATE` | `contract.expireRemindDays`（`[30,7,1]` 天）、`invoice.overdueRemindDays`（30 天）、`certificate.expireRemindDays`（`[30,15,7]` 天）、`linkage.noInvoiceDays`（30 天）、`linkage.invoicePaymentGapDays`（30 天）、`reminder.cooldownDays`（14 天，1～90）、`message.archiveAfterReadDays`（90 天，回退 `MESSAGE_ARCHIVE_AFTER_DAYS`）、`message.purgeDeletedAfterDays`（30 天，回退 `MESSAGE_RECYCLE_PURGE_DAYS`）、`security.userMaxFails`（5 次，3～20）、`security.userLockMinutes`（15 分钟，5～1440） |
| 【系统 → 审计日志 → 留存治理】 | `operationLog` | **1** | `OPERATION_LOG.READ` / `OPERATION_LOG.UPDATE` | `operationLog.retentionYears`（5 年，整数 3～10） |
| 【系统 → AI 用量与任务 → AI 策略】 | `ai` | **12** | `AI_USAGE.READ` / `AI_USAGE.UPDATE` | 开关：`ai.enabled`（回退 `DEEPSEEK_ENABLED`）、`ai.prefillEnabled`（回退 `DEEPSEEK_PREFILL_ENABLED`）、`ai.reviewEnabled`（回退 `DEEPSEEK_REVIEW_ENABLED`），默认均 `true`；小时限额：`ai.prefillHourlyLimit`（30）、`ai.reviewHourlyLimit`（20）（1～1000 次/小时）；单价：`ai.modelPricesUsdPer1M`（按模型的 cacheHit/cacheMiss/completion 价格表）、`ai.ocrPriceUsdPerPage`（`"0.000225"` USD/页）；预算：`ai.dailyCostLimitUsd`（`"5"`，回退 `AI_DAILY_COST_LIMIT_USD`）、`ai.monthlyBudgetUsd`（`null` 不限）、`ai.budgetMode`（`"WARN"` / `"BLOCK"`，默认 WARN）、`ai.budgetWarnPercent`（80，50～100）；留存：`ai.usageDetailRetentionDays`（180 天，30～730） |

### 7.2 生效、校验与审计规则

- **三级回退**：`resolveEffective(spec)` 候选顺序为 **DB 覆盖 → 该 spec 声明了 `envKey` 且 env 非空的 env 值（按类型 parse）→ `defaultValue`**。每层用 `spec.schema.safeParse` 校验，失败打 warn 落到下一级，不会让坏值击穿业务。“恢复默认”删除该 key 的 `SystemConfig` 行后回到 env/默认。
- **`linkage.noInvoiceDays` 消费方**：合同工作台“未开票”待办（按 `startDate` 生效满 N 天且累计有效开票净额 ≤0.01）、合同详情预警与每日联动补盲 job，以及统计分析账龄页“未开票合同”Tab 的默认 `thresholdDays`（该 Tab 未显式传 `thresholdDays` 时读取本参数，按签订日东八区 `businessDayDiff > thresholdDays` 标红；显式 query 参数优先）。因此调大/调小本参数无需改代码或重启，最迟 15 秒缓存 TTL 后在各读取端生效（本进程保存后立即刷新缓存）。
- **`invoice.overdueRemindDays` 消费方**：`invoice-overdue` 定时提醒任务对无 `dueDate` 发票的“开票满 N 天”回退窗口（有 `dueDate` 的发票仍按到期日次日判逾期），其剩余未收金额按多票有效分摊已收口径（`getEffectivePaidByInvoiceIds`）计算，部分/多票分摊不会按 `Payment.invoiceId` 漏算或误算整笔。
- **档位类型 `daysList`**：接受 1～5 个 1～365 整数，Zod transform 自动**去重并按从大到小排序**（如 `[7,30,7]` 规范成 `[30,7]`）。
- **跨字段校验**：保存和重置前基于“当前生效值 + 本次修改”计算合并结果；`ai.budgetMode === "BLOCK"` 时 `ai.monthlyBudgetUsd` 必须是 >0 且 ≤1,000,000 的数值字符串，否则整批拒绝。月 BLOCK 只拦真实上游调用，缓存命中免费放行；日成本上限 `ai.dailyCostLimitUsd` 是独立护栏。
- **登录锁定参数联动**：`security.userMaxFails` 与 `security.userLockMinutes` 在 `server/auth/login-rate-limit.ts` 的 `recordUserFail` 消费（消费前 `ensureConfigFresh`）。达到 `userMaxFails` 第 N 次失败锁 `userLockMinutes`；继续累加到阈值后一档（`nextCount > userMaxFails`）锁 `max(60 分钟, 4 × userLockMinutes)`。距上次失败超过 30 分钟计数先衰减归零。
- **缓存与多进程**：`CACHE_TTL_MS = 15_000`。读取端 `ensureConfigFresh()` 命中 TTL 直接返回；过期时复用 `inflight` Promise 合并并发加载，`latestIssuedSeq/lastAppliedSeq` 序号防止慢查询覆盖新写入。DB 读失败时保留现有 cache（无 cache 则空覆盖表）回退 env/默认。保存/重置在事务提交后 `await loadOverridesIntoCache()` 立即刷新本进程，多进程部署最迟 15s 收敛（当前生产单实例即立即生效）。
- **事务与审计**：写入前在事务外一次性校验 key 已注册、逐项 `spec.writePermission`、单值 Zod 和跨字段规则；然后在同一 DB 事务内 upsert 或 `deleteMany` 删覆盖行并写 `SYSTEM_CONFIG_UPDATE` / `SYSTEM_CONFIG_RESET`（`entity='SystemConfig'`，`entityId=<参数 key>`，`diff` 记录 value/category/label），任一失败整批回滚。

### 7.3 哪些配置不在 23 项里

以下仍只从 `.env` / 进程环境读取，改后需重启 `qt-app.service`：

- 密钥与连接：`DATABASE_URL`、`MIGRATION_DATABASE_URL`、`NEXTAUTH_SECRET`、`APP_ENC_KEY_HEX`、`CRON_SECRET`、`MINIO_*`。
- AI 密钥、端点与模型名：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`（默认 `deepseek-flash`）、`DEEPSEEK_EXTRACT_MODEL`（默认 `deepseek-flash`）、`DEEPSEEK_REVIEW_MODEL`（默认 `deepseek-v4-pro`）。
- 经营解读专属开关：`DEEPSEEK_BUSINESS_REPORT_ENABLED`（`isAiOutboundEnabled('BUSINESS_REPORT')` 先查在线 `ai.enabled` 再读这个 env，默认非 `"false"` 即开；不在 `CONFIG_SPECS` 内，因此页面 AI 策略里改不到它）。
- 导出上限 `EXPORT_MAX_ROWS`、Cookie 协议 `FORCE_HTTPS`、日志完整载荷开关 `AUDIT_FULL_PAYLOAD`、备份目录 `BACKUP_DIR` 与 webhook `FEISHU_WEBHOOK_URL`（cron 脚本读取）。

详细页面操作说明见 [用户手册 §12.2](../user/USER_MANUAL.md)；预算与归档的安全边界见 [系统架构与业务设计](../architecture/DESIGN-v3.md)。
