# 全模块表单填写体验探索与改进路线图

> **历史快照**：本文是撰写当时的设计稿/探索记录，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> 基线：v0.30.2（commit `6446e13`）  
> 日期：2026-12-30  
> 范围：所有菜单模块、详情页动作弹窗、工作台弹窗、登录与密码链路、后台治理表单、列表筛选表单、附件与导入录入。  
> 性质：初版为现状审计与改进提案（审计当时未改业务代码）；后续已按本文路线图落地第一批 Wave 0 断点修复 + 部分零迁移 Wave 1 提效，**实际落地清单与产品契约边界以文末 [§15 v0.30.3 实施回执](#15-v0303-实施回执已落地--有意差异--后续排期) 为准**。

## 0. 结论先行

**有很大改进空间，但第一优先级不是“加默认值、把页面做短”，而是先修掉一批“看起来能填、实际提交无效或走不通”的断点。**

本次发现分三层：

1. **确定性断点（先修）**：回款发票下拉固定返回 400 导致永远为空；发票号在编辑页能改、后端却丢弃且返回成功；员工档案分步保存第二次误报 409 并陷入“覆盖后再保存再 409”死循环，清空日期提示成功但旧值仍在；合同/开票新建取消按钮点击无效；强制改密跳到无人处理的 query 参数；自助找回密码签发了 token 却没有任何人拿得到原始链接；发票附件删除后 JSON 快照不清理，导致“删不掉又存不了”。
2. **高频录入摩擦（紧接着做）**：级联选地区覆盖手填门牌地址；选 A 合同的发票后切到 B 合同仍保留 A 的发票；系统 `-PLANNED` 计划回款与手工回款双轨并行；财务确认弹窗清空已有流水号、失败照样关窗丢输入；对账导入把负数支出取绝对值当回款、全部失败仍清空原文；上传中点保存会静默漏掉未传完附件；全局搜索“查看全部”下钻关键词进不了列表；SPA 返回依赖 `document.referrer` 跳错页。
3. **结构性简化机会（产品拍板后做）**：草稿期发票号与开票后税票号码混在同一字段；合同“保存草稿”文案与数据库 `NOT NULL` + 全字段必填规则冲突；附件同时存 `Attachment` 关系表与 JSON 快照；表单同时混用 ProForm、原生 `Form`、`useState/ref` + `Modal.confirm` 三套范式。

**最值得保留并推广的现有本地模式**（不需要引入新表单库）：

- `useContractTitleAutofill` 的“只覆盖空值或上次自动值，不覆盖用户手改值”原则（可推广到地址、开票抬头、税率、回款金额联动）。
- `ContractPrefillModal` 的逐项勾选、页码引文、人工触碰字段保护（需修入口位置和关闭后残留状态）。
- `DictImportModal` 的“模板下载 → 解析预览 → 行级错误 → 零错误才能提交”（最适合直接复用到银行流水导入）。
- `EntityDeleteButton` 删除预检 + 子项勾选 + 软删可恢复提示。
- `BusinessTrashTab` 恢复预检 + 冲突建议值 + 连带父级恢复 + 部分成功结果展示。
- `ConfigScopePanel` 分组脏值检测 + 修改前后 diff 确认 + 缩短保留期警示。

## 1. 盘点范围与验证方法

### 1.1 模块与表单入口清单

| 域 | 覆盖的表单/录入入口 |
|---|---|
| 登录与账号安全 | 登录、带 token 改密、申请重置密码、管理员重置密码（列表页与详情页两套）、首次改密跳转链路 |
| 工作台与全局搜索 | 工作台月/季/年切换、AI 解读反馈、顶栏全局搜索（历史、NL 搜索、下钻 `?keyword=`）、返回导航 |
| 客户管理 | 客户新建/编辑共用表单、列表 ProTable 筛选与导出、删除预检弹窗、联系人主数据、负责人归属 |
| 合同管理 | 合同新建/编辑、AI 原件识别预填弹窗、续签弹窗、详情强制完结确认、发布资格检查、附件与交付物上传/删除、列表筛选、合同工作台筛选与风险抽屉 |
| 开票管理 | 开票新建/编辑、详情开票/红冲/驳回/作废 4 个动作弹窗、额度与抬头联动、凭证附件、列表筛选 |
| 回款管理 | 回款新建（含完结补录 force）、详情确认/退回重录/退款弹窗与对账/取消按钮、`-PLANNED` 计划回款衔接、列表筛选 |
| 对账中心 | 银行流水文件/粘贴/JSON 导入弹窗、候选匹配与自动匹配、人工匹配入口、忽略/取消匹配、差异处理列表与标记处理弹窗、筛选区 |
| 统计分析 | 总览日期范围、年度总结年份与导出、账龄 QueryFilter（基准/账龄段/客户/负责人/合同/最小金额）、业绩预设与自定义区间/维度、异常数据筛选与状态切换 |
| 消息与公告 | 个人消息 Tab/分页/已读/全部已读、公告发布/编辑弹窗、公告已读名单、后台消息归档/回收筛选与批量恢复/彻底删除、消息订阅偏好接口（当前无 UI） |
| 员工管理 | 新建员工、编辑账号、5 步档案向导（基础/岗位合同/敏感/履历/证书）、紧急联系人/工作/教育/技能/证书 5 类子表编辑器、状态启停、踢出设备、证书到期页 |
| 部门与角色 | 部门新建/编辑、树/列表视图、删除部门、部门树选择器；角色列表搜索、角色权限矩阵编辑 |
| 系统治理 | 字典新建/编辑抽屉、字典导入预览弹窗、字典排序与批量启停；业务/AI/日志留存参数面板；操作日志筛选/导出/安全解锁；回收站恢复冲突表单；手动任务执行；系统任务运行筛选；AI 用量与任务筛选/重试 |

### 1.2 证据标记与验证边界

- **[实测]**：本地启动 Next.js dev server，用真实 Chrome（headless）+ 本地 PostgreSQL/MinIO 做 UI 或 API 验证。临时创建的用户、档案、客户、合同、发票、回款均在 `finally` 中按外键依赖硬删除清理，最终复查相关临时前缀记录数为 **0**。
- **[代码确认]**：前后端代码路径闭环确定，未逐项做写库复现。报告明确区分两类确定性。
- **测试期临时拦截（不改源码）**：为验证上传失败提示，拦截了一次 `presign-upload` 返回带原因的 400；为观察回款发票下拉在接口能返回时的下游行为，浏览器内临时把 `pageSize=1000` 改写为 `100`。两者均未改仓库文件。
- 工作结束时开发 server 已停止，临时登录态文件已删除。

## 2. 跨模块共性问题（一次修好，所有模块受益）

### 2.1 三套表单范式混用：按钮状态、校验与关窗规则不一致

当前并存：`ProForm submitter={false}` + 外部 `SubmitBar`；原生 antd `Form` + Drawer/Modal；纯 `useState/useRef` 塞进 `Modal.confirm` 或裸 `div`（如角色编辑页）。

- **取消按钮无效【实测】**：
  - `app/(app)/contracts/new/page.tsx:419` `onCancel={() => goBack}`（函数没执行）。【实测】点击后 URL 停在 `/contracts/new`。
  - `app/(app)/invoices/new/page.tsx:466`、`app/(app)/invoices/[id]/edit/page.tsx:372` 同写法。编辑页【实测】点击后仍停在原 URL；新建页同构代码确认。
  - 回款新建 `payments/new/page.tsx:295` 传 `onCancel={goBack}`（写法正确，但 `goBack` 自身有下述问题）。
- **外部提交按钮没有 loading 锁**：`components/form/FormSection.tsx:103-159` 的 `SubmitBar` 支持 `loading`，但客户、合同、开票、回款都没传；`ProForm submitter={false}` 的内部提交态不会驱动它。慢网络连点存在重复创建风险。
- **`useGoBack` 在 SPA 软跳转下误判【实测】**：`lib/client/navigation.ts:27-35` 用 `document.referrer.startsWith(window.location.origin)` 判断是否 `router.back()`；`document.referrer` 是首次完整文档加载的来源，SPA `router.push` 不更新它。【实测】直接打开 `/dashboard` → 全局搜索进客户详情 → 点“返回”，落到 `/customers` 而不是 `/dashboard`。所有把 `goBack` 传给返回/取消的页面都受影响。

**建议**：新增轻量本地 `useFormAction` / `<FormModal>`（沿用 antd/ProForm）：统一 `submitting` 防重、上传中禁提交、`onCancel` 调真实返回函数、脏值离开确认、成功才关窗并清状态、失败回填字段错误并 `scrollToField`。受控 `<Modal open confirmLoading onOk={() => form.submit()}>` 配合 `<Form onFinish>` 只在成功回调 `setOpen(false)`，天然避免失败关窗。

### 2.2 错误只弹一句话：Zod 只显示第一个英文 key，字段错误不回填

- `server/http/api.ts:33-50` 返回 `details: [{ path, message }]`，但 `message` 只拼第一个错误加“还有 N 个错误”，`path` 是 `contractNo` / `unifiedSocialCreditCode` 等英文 key，用户看不到其余错误。
- 业务唯一性错误有的带值，有的混在一起（`server/services/admin/user.ts:143-148` 的 `工号或邮箱已被使用`）；Prisma `P2002` 统一映射成 `编号已存在`（`server/http/api.ts:53-57`），不区分字段也不告诉撞的是哪条。
- 前端几乎全部只 `message.error(j.message)`，未见业务表单调用 `form.setFields`。
- `lib/client/use-action-call.ts:28-38` 默认成功提示统一 `操作成功`（不区分自动匹配已命中/仅给建议/NO_MATCH 或各动作差异）；`res.json()` 不防非 JSON 网关错误，502 HTML 会让用户看到英文 JSON 解析错误。

**建议**：新增结构化 `fieldErrors`（兼容保留 `details`）+ 共享 `FIELD_LABELS`；Zod 摘要列出全部或前 3 个中文可读字段错误；`errorCode`/冲突记录 ID 支持“查看已有记录”链接；唯一性字段 `onBlur` 预检；`useActionCall` 支持按动作自定义成功文案与安全解析非 JSON 响应。

### 2.3 附件上传链路的 4 个系统性问题

1. **上传未完成点保存会静默丢文件【代码确认】**
   - 合同新建 `contracts/new/page.tsx:144-147`、合同编辑 `:170-172`、开票新建 `invoices/new/page.tsx:156-158`、开票编辑 `:185-187` 都只取 `f.response` 再 filter 有 `id` 的项。
   - 文件仍在 `uploading` 时没有 `response.id`，代码静默丢掉该文件继续提交：合同因无附件保持 DRAFT、发票少带凭证，稍后上传完成的文件游离在快照外。
   - **改法**：文件非全部 `status === 'done'` 时禁用提交并在 `onFinish` 兜底提示“附件仍在上传中”。
2. **上传失败只把文件名标红，无原因文本【实测】**
   - `lib/client/upload-client.ts:89-107` `proCustomRequest` 只调 `options.onError`，注释说调用方弹 message，但合同/发票页都没传提示回调。
   - 【实测】拦截 `presign-upload` 返回 400 `文件类型不支持：演示拦截原因`，发出请求 1 次、文件进入错误样式，但页面 message/notification 文本为 **空**。
   - **改法**：`proCustomRequest(opts, { onError })` 显式提示错误原因；`beforeUpload` 先查 MIME/大小/分类。
3. **合同编辑合并新旧附件，5 个上限口径不一致【代码确认】**
   - 编辑页合并 `existing + newlyUploaded`（`contracts/[id]/edit/page.tsx:169-180`），服务端 `resolveAttachmentSnapshots` 限制合并总量 `MAX_PER_ENTITY = 5`（`server/services/attachment/snapshot.ts:16,50-53`）；上传控件 `max={5}` 只管本次新增。
   - 已有 3 个再加 3 个前端放行、提交报“附件最多 5 个”。旧附件 `allowDelete={false}` 要求去详情页删（`:379-385`），跨页删后回到未刷新编辑页还可能把已删 ID 提交报“附件 id 无效或已删除”。
   - **改法**：编辑表单内直接管理完整附件列表（移除新加项即时移除，已有项支持删除并走统一确认），按当前可见总数提示 `n/5`，禁超量添加。
4. **发票附件删除不清 JSON 快照，造成“删不掉又存不了”死锁【代码确认】**
   - `server/storage/presign.ts:420-423` 删除附件只清理 `Contract.attachments`，**不清理 `Invoice.attachments`**；而发票详情/编辑列表直接读发票 JSON（`server/services/invoice/crud.ts:36-50`），`onDeleted` 只 `mutate()`。
   - 链条：① 删除提示“附件已删除”，重拉后文件仍在列表；② 点“保存开票”合并旧 JSON 中的已删 ID，服务端只查 `deletedAt:null` 报 `附件 id 无效或已删除`；③ 再点删除，`softDeleteAttachment` 见已软删直接 404 `附件不存在`（`:378-380`）。表单内无解。
   - 只读 SQL 核对当前本地库：未删合同/发票 JSON 引用已删/不存在附件的记录为 **0 条**（尚未触发或存量已避开），但代码路径一旦在 UI 删除发票附件即触发。
   - **改法**：立即在 `softDeleteAttachment` 同事务对称清理 `Invoice.attachments`；编辑页合并时过滤已删 ID。中期以 `Attachment` 表（`deletedAt IS NULL`）为展示与 `checkPublishable` 真源（目前 `server/services/contract/status.ts:140-141` 也读 JSON），退役双写快照。

其它附件细节：

- 合同附件文案“至少上传 1 个盖章版的合同 PDF”（`contracts/new:400`），但控件无 `accept` 限制，发布校验只数数组长度，Word/ZIP 都算可发布；文案与规则对齐其一。
- 头像提示 JPG/PNG 5MB（`profile-wizard.tsx:356-358`），后端是 14 种 MIME、20MB（`server/storage/minio.ts:105-126`）；头像 `customRequest` 无 `catch` 调 `onError`（`:345-353`），失败会卡在 uploading 并产生未处理 rejection。
- 档案头像/证书扫描件未复用 `PreviewableProFormUploadButton`，非图片预览修复在向导里没生效；证书回显名写死“已上传证书”（`:98`）无法区分。
- 交付物 Tab 在非 ProForm 下用 `UploadButton`（`contracts/[id]/page.tsx:158-174`）且未关 `showUploadList`，上传成功后刷新上方列表、控件自身文件项也留着，同一文件可能出现两份；纯触发上传设 `showUploadList:false`。

### 2.4 脏值离开保护、草稿恢复、列表/Tab 与 URL 同步缺失

- 全仓业务表单没有 `beforeunload` 或未保存离开确认，也无表单会话草稿；填到一半去查资料或误取消，内容全丢。
- **URL `?keyword=` 只放 `initialValues`【实测】**：客户、合同、开票、回款 4 个列表都是 `form={{ initialValues: { keyword: initialKeyword } }}`（`customers/page.tsx:163` 等），全局搜索“查看全部”走 `router.push(base + '?keyword=...')`（`components/layout/global-search.tsx:204-206`）。【实测】在 `/customers` 连续两次全局搜索回车：第一次 URL 变 `kw1`、关键词输入框仍空；换 `kw2` 再回车，URL 变 `kw2`、输入框仍空，且没有发出任何 `/api/customers` 查询请求。
- **消息中心 Tab 不同步 URL【代码确认】**：`app/(app)/messages/page.tsx:48-49,243-247` 只在 `useState` 初始读一次 `?tab=`，`onChange` 不改 URL；已在 `/messages` 时访问 `/announcements`（重定向到 `/messages?tab=announcements`）也可能仍停在原 Tab，切 Tab 后刷新又回到 URL 里的旧 Tab。
- 列表筛选/页码不写 URL，跨页返回容易回到默认第 1 页。

**建议**：列表 `keyword` 和核心筛选/分页同步 URL，URL 变化时幂等 `setFieldsValue + submit`（参考年度总结 `annual-summary-client.tsx:82-86,110-115`）；消息 Tab 受控于 `searchParams` 并在 `onChange` `router.replace`；返回用应用内来源栈或显式 `from` 参数；长表单加会话草稿恢复。

### 2.5 文案中的技术术语与下线模块残留

- 合同强制完结弹窗展示 `endDate < now`、`reviewComment`、`completed/expired/terminated`（`contracts/[id]/page.tsx:318-323`）；发布检查提示等 `tickPublishableDrafts`（`:285`）；部门状态提示展示 `isActive = false`（`departments/[id]/edit/page.tsx:181`）；开票额度说明写 `R-08 ... 同源`（`invoices/new:286`）。
- 客户表单字典指引仍写「系统管理 → 数据字典」（`customer-form.tsx:111`），v0.30 已是「系统 → 字典与参数」；客户表单写“类型决定后续合同 / 项目流程”（`:147`），客户列表副标题写“线索、签约、跟进与等级”（`customers/page.tsx:150`），客户详情副标题还列“项目”（`customers/[id]/page.tsx:231`），实际状态机/跟进/项目均已下线。
- **改法**：主文案统一业务中文，枚举值、规则编号、任务名放 tooltip/技术详情；一次性清理下线模块残留文案。

## 3. 认证、找回密码与账号安全表单

### 3.1 P0：强制改密链路完全没接上【代码确认 + 迁移脚本证实触发面】

- 旧系统迁移脚本给账号写 `mustChangePassword: true`（`scripts/migrate/legacy-fineui.mjs:251,260`）。
- 登录成功检查到该标记后跳 `/login?resetRequired=1`（`app/login/login-client.tsx:224-227`）。
- 全仓 `resetRequired` **只出现在这一行跳转**，没有任何组件或接口消费；登录页只认 `resetToken`（`:175,249-266`），所以这里渲染的是**普通登录表单**。
- `app/(app)/layout.tsx:7-15` 只检查 `session` 存在，**不检查 `session.user.mustChangePassword`**：带标记用户既看不到改密表单，又能直接访问内部业务 URL。

**改法**：在 `app/(app)/layout.tsx` 加服务端守门（`mustChangePassword` 时重定向到专用已登录改密页，或让 `/login?resetRequired=1` 正确渲染已登录改密表单）；新增已登录改密 API（校验当前密码或基于 session 强制改密 + 限流 + 审计），成功后置 `mustChangePassword=false`、清锁定/失败计数、`sessionVersion` +1 并刷新 session，确保 JWT 标记同步清除。

### 3.2 P0：新建/重置密码的“首次改密”与“旧会话失效”承诺未兑现【代码确认】

- `User.mustChangePassword` 默认 `false`（`prisma/schema.prisma:92-93`）；`createUser` 只写 `passwordHash`（`server/services/admin/user.ts:152-162`）；`resetPassword` 也只更新 `passwordHash`（`:346-353`），既不设 `mustChangePassword=true`，也不递增 `sessionVersion`。
- JWT 失效只看 `token.sessionVersion !== u.sessionVersion`（`server/auth/index.ts:326-330`），仅 `invalidateAuthCache` 踢不掉已签发 JWT。
- 但 UI/手册写着：“要求首次登录后修改”（`admin/users/new/page.tsx:48`）、“设置后旧密码立即失效，已登录会话会要求重新登录”（`admin/users/page.tsx:342`、`admin/users/[id]/page.tsx:688`）。
- **改法**：新建和重置统一设 `mustChangePassword: true`，重置同时 `sessionVersion: { increment: 1 }` 并作废未用重置 token；若产品不想强制改密，则改文案，二选一一致。

### 3.3 P0：“忘记密码 → 向管理员索取链接”拿不到链接，且密码超 72 字节会被截断【代码确认】

- 申请接口签发 token 后，原始 token 既不返回给前端，也不发邮件/站内信，只写 `expiresAt` 审计（`app/api/auth/password-reset/request/route.ts:76-107`），DB 只存 SHA-256 hash（`server/auth/password-reset.ts:8-17` 明确说明不返回 token）。
- 前端却提示“请联系管理员索取”（`login-client.tsx:129,141-142`），用户手册也如此写。管理员在员工列表只能直接重置密码，**没有任何入口能取得这条链接**；且多次申请不去重旧 token（`password-reset.ts:40`）。
- 长度不一致：token 改密允许 128 **字符**（`password-reset/confirm/route.ts:16`），管理员重置允许 72 **字符**（`validators/user.ts:41-46`），而 bcrypt 只取 72 **字节**；中文多字节密码不到 72 字也会超 72 字节被静默截断。
- **建议（贴合当前无邮件投递现状）**：
  - 近期推荐方案 A：把忘记密码弹窗改成**一键通知管理员协助重置**——匹配工号+邮箱后向有员工管理权限的管理员发站内消息（不含 token/密码），页面如实提示“已通知管理员，请联系管理员获取临时密码”，复用现有消息总线即可。
  - 方案 B（将来接入邮件/IM 再启用）：真实投递一次性链接，签发新 token 时作废旧未用 token。
  - 所有密码统一 `min 8` 字符 + `UTF-8 byteLength <= 72`（前后端同规则）。

### 3.4 员工新建/编辑/重置表单改进

1. **工号与邮箱未归一化【代码确认，可能导致账号永远无法登录】**
   - 登录 `employeeNo` 强制 `trim().toLowerCase()`（`server/auth/index.ts:168-173,205`），找回密码申请对工号/邮箱同样小写化（`password-reset/request/route.ts:30-31`）。
   - `userCreateSchema` / `createUser` 不 trim、不小写（`lib/validators/user.ts:7-9`、`server/services/admin/user.ts:143-159`）。录入 `ZS001` 会原样入库，登录查 `zs001` → 新账号登不上；`"Admin"` 与 `"admin"` 可同时入库但登录只命中一个。
   - **改法**：Zod 在长度/格式与唯一性预检之前 `.trim().toLowerCase()`（工号、邮箱），姓名 `trim()`；对存量账号做一次只读检查看有无大小写/空格脏值。
2. **角色下拉 `showSearch` 输入什么都匹配不到【实测】**
   - 新建/编辑员工角色 `options.label` 是 `<Space>` JSX 节点，却配 `optionFilterProp="label"`（`admin/users/new/page.tsx:28-33,212`、`admin/users/[id]/edit/page.tsx:65-70,204`）。
   - 【实测】输入“管理员”或 `SALES`，可见选项都是 **0 条**。
   - **改法**：`label` 用纯字符串供搜索和选中回显，用 `optionRender` 渲染右侧灰色 code；或自定义 `filterOption` 同时匹配 `name`/`code`。
3. **创建后连续弹两个 Modal，账号信息割裂**
   - 先弹初始密码（弹窗里没有工号可复制，`admin/users/new/page.tsx:37-83`），关闭后再弹是否补档案（`:86-106`）。给新员工发账号通常需要“工号+密码+登录地址”一起发。
   - **改法**：合并为一个成功面板：工号、初始密码、角色集中展示，“复制密码”“复制完整账号信息”两个按钮，主行动“去补全档案”，次行动“完成 / 再建一个”。档案完整度后续用列表徽标/筛选提醒，不必强迫当场填完 5 步。
4. **状态与角色联动提前提示，危险停用确认一致**
   - 后端禁止 `DISABLED` 直接创建 ADMIN（`server/services/admin/user.ts:140-142`），前端仍可选“禁用”，提交后才报错；选角色 code=ADMIN 时直接禁用“禁用”选项并说明原因。
   - 账号编辑页把状态改成“禁用”没有任何确认（`admin/users/[id]/edit/page.tsx:215-240`），列表点“禁用”却有确认。统一危险状态变更确认，并在停用前预检提示名下 ACTIVE 合同/负责人归属影响。
5. **重置密码改“一键随机生成 + 复制”**
   - 列表页和详情页重复复制了两份手输两遍密码的 Modal（`admin/users/page.tsx:344-363`、`admin/users/[id]/page.tsx:690-709`）。后端新建本就有 `randomPassword`（`admin/user.ts:21-36`），重置默认生成强随机密码（保留可选自定义折叠项），成功后统一复用新建的成功复制面板。
6. **录入格式清洗**：银行卡号去空格再校验（现在 `/^[0-9]{8,19}$/` 拒绝网银复制空格）；身份证前后端共用同一套含校验位纯函数（当前前端只查形状 `profile-wizard.tsx:367`，后端才查校验位），末位 `x` 统一转大写。

## 4. 客户、合同、开票、回款主链路

### 4.1 客户管理

#### A. 地区级联覆盖门牌、隐藏字段校验错误不可见【实测】

`app/(app)/customers/_components/customer-form.tsx`：

- **地址被覆盖**：`handleCascadeChange`（`:81-90`）每次级联变化都写 `address: labels.filter(Boolean).join("")`。【实测】先填 `浙江省杭州市西湖区测试路1号 3幢 502室（手动补充）`，再选省市区级联，文本框变成 `浙江省杭州市西湖区`，门牌全丢。
- **省市错误不可见**：必填规则放在 `:203-207` 的 `<Form.Item noStyle><Input type="hidden"/></Form.Item>` 上，`noStyle` 不渲染错误提示；上方红星球是另一个 `<div>`（`:186-189`）没绑错误状态。
- **状态双轨**：组件外用 `cascadeValue` state 存 code，表单内又存 4 个 label 隐藏字段，`useEffect` 按 label 在 `ZHEJIANG_DIVISIONS` 反查 code（`:66-79`），历史地名变更时容易断链或不同步。

**改法（纯前端简化，后端契约不变）**：

- 只用一个 `region` 路径字段放进正常 `<Form.Item name="region" label="所在地" rules={[{required:true,...}]}>` 包裹 `LocationCascader`，删掉 `cascadeValue` state 和 4 个隐藏 Input；提交时拆成 `province/city/district/town` 四个值。校验失败会在级联框下正常显示。
- `LocationCascader` 开启 `showSearch`（现在没开），支持直接搜索街道/区县，减少逐级点击。
- `address` 只表达街道/门牌/楼栋详情（标签改“详细地址（街道、门牌号等）”），区域与详情展示时拼接；只在地址为空或仍等于上次自动前缀时才自动更新区域部分，绝不整串覆盖手填门牌。

#### B. 税号、查重、负责人、联系人与跨模块衔接

- **企业税号提示“企业必填”但规则全员选填，且不容忍空格/小写**：占位写“企业必填，政府/事业单位可空”（`:133`），`customerCreateSchema`（`lib/validators/customer.ts:8-12`）只校验非空格式；`isValidCreditCode` 只认大写（`lib/customer/credit-code.ts:8-18`），而 service 校验后的 trim 又发生在 Zod 之后（`server/services/customer/crud.ts:125`），首尾空格也会报错。建议 Zod 前处理 `trim().toUpperCase()` 后校验；产品确认企业客户是否真必填，若必填按 `customerType` 条件必填，否则改文案。重码报错走字段级提示并附已有客户链接。
- **关键字搜不到税号**：`listCustomers` keyword 只查 `name/shortName/code/contactPhone`（`server/services/customer/crud.ts:63-70`），不含 `unifiedSocialCreditCode`。客户列表搜索和新建合同选客户都吃这个接口；把税号加入 `OR` 能显著减少拿着营业执照却重复建客户。
- **负责人无法在表单指定/转移**：类型里有 `ownerUserId`（`customer-form.tsx:38`）但从不渲染；`createCustomer` 默认归创建人（管理员建的客户也归管理员，`crud.ts:145`），`updateCustomer` 支持 ADMIN 转移（`:179-185`）却无 UI。给 ADMIN 加业务负责人远程下拉（新建默认自己），非管理员只读显示当前负责人。客户列表负责人筛选目前只拉前 100 人本地 enum（`customers/page.tsx:47-61`），改远程搜索。
- **多联系人 `ContactPerson` 模型闲置**：Prisma 有 `ContactPerson`（`prisma/schema.prisma:356-372`），README 仍宣传多联系人，实际表单和详情只有一组 `contactName/contactTitle/contactPhone` 扁平字段，无子表 CRUD 入口。需产品确认：若业务有商务/安全/财务多个对接人，详情页加折叠“更多联系人”子表（新建首屏仍只填主联系人）；若只做单联系人，修正文档预期，别误导用户找不存在的功能。
- **开票资料重复录入（含专票开户行账号）**：客户主数据没有 `bankName/bankAccount`（`invoices/new:241-246` 保持空）。零迁移做法：给发票列表查询加 `customerId` 参数（`Invoice.customerId` 已有索引，`invoiceListQuerySchema` 尚未开放该参数），新建开票选客户后取该客户最近一张发票的抬头/开户行/账号/地址电话作可改默认值，用户手改后不覆盖；稳定后再评估客户独立开票资料档案。
- **跨模块快捷开单**：
  - 新建客户后只跳详情（`customers/new:28`），无“保存并新建合同”；`/contracts/new` 也不支持 URL `?customerId=` 预填客户。两者补上后形成“建客户→建合同”最短路径。
  - 客户详情开票/回款空态只写“请先创建开票/请先登记回款”（`customers/[id]/page.tsx:194,220`）没有按钮；顶部只有编辑和导出 PDF。补上下文动作按钮（新建合同预填客户；登记回款/开票先引导选该客户的有效合同）。

### 4.2 合同管理

#### A. “保存草稿”名不副实，创建成功提示可能报错状态【代码确认】

- 新建页按钮“保存草稿”、文案“字段完整且附件就位后自动发布”（`contracts/new/page.tsx:118,414,420`），但表单把客户、编号、服务类型、标题、付款方式、签订人、签订日、起止日、总额、税率全部设为必填（`:179-380`；管理员还要负责人必填 `:314`）。
- `contractCreateSchema` 同样要求上述字段（`lib/validators/contract.ts:29-48`），Prisma 核心列也都是 `NOT NULL`（`prisma/schema.prisma:406-424`）。结果当前 DRAFT 基本只能是“字段全满、缺附件”，不能存金额/日期未定的草稿；而后端 `checkPublishable` 与前端资格检查还在检查那些表单根本不允许留空的字段（`server/services/contract/status.ts:126-141`）。
- 更直接的误导：`createContract` 在事务里已调 `tryAutoPublish`，提交后返回重新查询的 `createdRow`（`server/services/contract/crud.ts:320-358`）。只要用户传了附件，合同**创建完已是 `ACTIVE`**，前端却无视 `j.data.status` 固定弹 `\"合同已创建（草稿）...\"`（`contracts/new:166`）。

**建议（分档）**：

- **近期（零迁移）**：按返回的真实 `status` 提示 `已保存并自动生效` / `已保存草稿（还差附件）`；增加按用户隔离的浏览器 sessionStorage 会话草稿（填到一半去查资料/被打断可恢复，不往 DB 写占位假数据）；若业务上 DRAFT 就是“未传盖章件”，把按钮和提示改成准确的“保存（待补合同附件）/保存并生效”。
- **中期（产品确认要跨设备存字段不全草稿才做，需迁移）**：新迁移把允许后补的核心列改可空，服务端拆宽版 `contractDraftSchema` 与严版发布 schema，所有金额/日期消费方做空值保护，草稿列表直接展示“缺 N 项”清单。不要靠默认 `0`、假日期塞满非空列伪造草稿（会重演占位发票号问题）。
- **详情页发布闭环**：草稿满足条件时“检查是否可发布”只让用户等每小时 `tickPublishableDrafts`（`contracts/[id]/page.tsx:283-286`），想立即生效只能进编辑页点一次保存。注意现有 `POST /publish` 调的是绕过完整性检查的 `publishContract`（`server/services/contract/status.ts:18-41`），不要直接把它暴露给普通用户；提供走 `tryAutoPublish` 前置条件的“立即检查并生效”（owner/admin 可用，齐了就当场生效，不齐列出中文缺失项并给补齐入口）。
- **附件口径对齐**：若要求“盖章 PDF”就在发布校验核对类型，若只要求合同原件文件就改文案；避免文案写 PDF 实际 ZIP 也能自动生效。

#### B. 合同表单布局、默认值与 AI 预填

- **桌面全单列太长**：新建和编辑在签约主体/合同信息都用 `FormGrid columns={1}`（`contracts/new:172,245,280`）。用 2～3 列排“编号+付款方式、签订人+负责人、日期”，客户/标题/备注整行，窄屏 `FormGrid` 本来就会自降 1 列。
- **日期默认值与 `disabledDate`**：签订日默认今天，服务起期跟随签订日（未手改时），止期提供“1 年/按合同月数”快捷默认；起止日互相 `disabledDate` 禁非法日期，不用等提交报错。
- **合同编号**：占位“保存后不再校验可改”（`contracts/new:249`）语义不通，统一为“草稿可修改；生效后谨慎修改”。保留手输，加 `trim`、失焦查重，并可参考最近同前缀给一个**可点击采用的参考编号**（由用户确认，不强行自增）。支持“复制已有合同”预填。
- **人员下拉停用回显**：签订人/负责人只拉 `status=ACTIVE`（`contracts/new:293-330`），编辑已有合同时原负责人/签订人已停用会缺 label。像 `withInactiveCurrentOption` 一样给当前值追加只读“已停用”展示项，用户改选时才强制选 ACTIVE 员工。
- **AI 预填入口绕路**：按钮在右上（`contracts/new:120-124`），空态却提示先去表单底部“合同附件”上传文件（`contract-prefill-modal.tsx:192-194`），用户得底部上传→回顶部识别→再回底部保存。把“上传原件并识别”放在签约主体旁：选文件→直接上传→开预填弹窗→应用（同时把原件纳入表单附件列表）。
- **AI 应用后漏派生联动、关闭不清状态【代码确认】**：
  - `onApply` 用 `setFieldsValue`（`contracts/new:445-454`），不触发手动 `onChange`。代码补了 `selectedCustomerLabel`，漏了手动选客户时的负责人继承（`:192-195`），管理员应用 AI 客户后必填“负责人”仍为空或还是旧客户的负责人。
  - `ContractPrefillModal` 本身一直挂载，只内层 Modal `destroyOnHidden`（`contract-prefill-modal.tsx:154-160`）：关闭不清 `proposal/checked/selectedId`，`onCancel` 也不 abort 正在跑的任务；重开直接显示上次建议且可立即应用，容易误贴到不同上下文。
  - **改法**：关闭时 abort 并重置状态（或重开明确显示缓存来源时间并按当前表单 touched 重新计算勾选）；应用客户统一走与手动选择一致的派生函数（label 缓存、负责人、标题基线）。

#### C. 续签弹窗（合同工作台）

`contracts/workbench/_components/renewal-modal.tsx`：

- `confirmLoading={false}` 写死（`:126`），源合同加载中主按钮不禁用（`:130,137`）。
- 日期只有 `required`（`:148-156`），没有结束>开始校验；编号置空必填无建议值（`:76`）。
- `taxRate`、`serviceType` 强制沿用源合同且不显示（`:98,103`），续签税率变了只能建后再改（若带附件创建即 ACTIVE，非管理员还不能直接改）。
- 日期跨度按 `diff('day')` 平移（`:73,80`），跨大小月不如按“1 年 / 原月数”顺延符合合同直觉。

**改法**：补 `submitting`、源数据未就绪禁点、日期顺序与 `disabledDate`；编号给可编辑建议值；主区放编号/金额/日期，服务类型、税率、负责人折叠在“沿用源合同（可改）”；周期按 `start.add(1,'year').subtract(1,'day')` 或显式“按原天数”选项。

### 4.3 开票管理

#### A. 草稿强制填发票号 vs 开票环节才出号，编辑改号又被静默丢弃

**问题链条**：

1. 新建开票草稿强制填 `invoiceNo`（`invoices/new/page.tsx:311-320`、`lib/validators/invoice.ts:20` 只限 `1～50` 字，不校验电子票 20 位）。
2. 业务上申请人先建草稿提交财务，实际号码由财务在“确认开票”弹窗填（`invoices/[id]/page.tsx:158-167`；后端 `invoice/action.ts:164-180` 在这才对电子票验 `^\d{20}$` 并允许改号查重）。
3. 申请人建草稿时根本没有税票号，只能编占位号。仓库专门有 `PENDING_INVOICE_NO` 数据质量问题识别 `0000000` 开头占位号（`scripts/data-quality/classify-invoice-dq.ts:6,38`），正是这类历史操作的后遗症。
4. `Invoice.invoiceNo` 是 `String @unique` 非空（`prisma/schema.prisma:480`），预校验连软删行也算占用（`invoice/crud.ts:114-120`），误编的号码永远无法复用。
5. **编辑改号静默丢弃【实测】**：编辑页允许编辑 `invoiceNo` 且必填（`invoices/[id]/edit/page.tsx:150,230-239`），保存提示“开票已保存”；但 `updateInvoice` 显式 `delete safeInput.invoiceNo`（`server/services/invoice/crud.ts:198-203`）。【实测】直接发 `PATCH {invoiceNo:'DIRECT-...'}` 返回 HTTP 200、`code:0`，再 GET 值仍是原号码。
6. 列表列已写 `r.invoiceNo ? ... : '未开'` 兜底（`invoices/page.tsx:94`），UI 已预留无号草稿形态，只是 schema/DB 没放开。

**建议（两步）**：

- **第一步（零迁移，先止血）**：允许 `updateInvoice` 在 `DRAFT/REJECTED` 更新 `invoiceNo`（查重冲突返回字段级错误；不允许改他人不可改状态），或若暂不放开编辑就把编辑页该字段立即设为只读并写明“由财务在开票环节填写”，**绝不能继续可编辑+成功提示+静默丢弃**。新建页文案和规则在目标态前对齐，不自动塞 `0000000` 类污染号。
- **第二步（推荐目标态，需 1 个简单迁移 + 消费方类型排查）**：新迁移 `ALTER TABLE "Invoice" ALTER COLUMN "invoiceNo" DROP NOT NULL`（PostgreSQL 普通 UNIQUE 约束天然允许多个 `NULL` 并存，多张无号草稿可共存）；`invoiceCreateSchema.invoiceNo` 可空，只在 `issue` 强制写号查重。列表对无号草稿用申请标识/短编号链接（或另加只读 `applyNo` 申请编号）。若产品希望软删后释放号码复用，再把全表唯一约束改为 `WHERE "invoiceNo" IS NOT NULL`（必要时加 `AND "deletedAt" IS NULL`）的部分唯一索引，全部走新增迁移。同步排查 PDF/Excel/打印/回款列对 `invoiceNo` 的可空处理。
- **已开票记录别绕过红冲改金额**：`updateInvoice` 允许 admin 改任意状态金额/税率/抬头（`invoice/crud.ts:192-195`）。建议 `ISSUED` 即便 admin 也只改备注类信息，金额调整引导红冲重开。

#### B. 新建开票其它简化点

- **剩余额度与建议金额**：选合同已带客户抬头和税率，但不带建议开票金额；剩余额度只显示一行小字，超额规则还是 `warningOnly: true`（`invoices/new:347-360`），用户可一路提交吃服务端 422。加“填入剩余可开 ¥X”快捷按钮与超额内联提示（服务端仍并发权威校验）。从合同详情带 `?contractId=` 预载时 `occupiedAmount` 写死 `null`（`:85-89`），反而看不到剩余额度提示，补预载额度信息使 URL 进入与手选一致。
- **异步客户请求竞态**：手工选合同 `onChange` 里 `fetch` 客户详情没有取消/序号保护（`:232-250`），快速从合同 A 改选 B 时，A 客户响应晚到会把 A 抬头/税号写进 B 表单。加 AbortController/请求序号；已手改的抬头/税率后续联动遵循“只填空或上次自动值”。
- **文案自相矛盾**：“抬头名称自动锁定为客户全称,可手动改”（`:125`）改成“已带出客户全称，可调整”。`PERSONAL` 个人抬头可收起对公开户行等字段减少噪音（保留已填值或显式确认清除）。
- **新建页缺备注输入框**：`invoiceCreateSchema` 支持 `remark`，编辑页也有（`edit:333-340`），新建页却漏放 `remark` 输入（payload 里 `...values` 也拿不到它）。申请人无法写“合并开具/特殊要求”，只能等驳回。补一个“开票备注（选填）”。
- **财务开票弹窗**：`handleIssue` 只查非空（`invoices/[id]/page.tsx:70`），无电子票 20 位内联校验；`actualIssueDate` 写死 `new Date()`（`:71`），后端明明支持传 `actualIssueDate`，财务补录昨日已开票无法填真实开票日。改受控 Form Modal：按 `invoiceType` 规则、可选 PDF/文本提取票号辅助、`actualIssueDate` DatePicker 默认今天禁未来、loading 与失败保留输入。后续也可自动按合同账期建议 `dueDate`（不强制覆盖）。
- **红冲/驳回/作废**：给 3～4 个常用原因快捷标签（税号/抬头/金额有误、合同变更等）点击填入可再改。驳回前端要求必填原因（`:82`），后端 `invoice/action.ts:227` 却不强制 `trim()` 非空，若业务要求驳回必说明原因应服务端同步强制。作废按钮写“24小时内”（`:117`）而代码也是按 24h 判断（`invoice/action.ts:247`），但报错文案写“已超过当日”，统一错误文案。

### 4.4 回款管理

#### A. P0：新建回款的发票下拉因 `pageSize=1000` 超上限 100 永远为空【实测】

- `payments/new/page.tsx:198` 请求 `/api/invoices?pageSize=1000&contractId=...`，而 `lib/validators/invoice.ts:62` 规定 `invoiceListQuerySchema.pageSize` 最大 **100**。
- 本地服务端日志明确出现 `GET /api/invoices?pageSize=1000&contractId=...&keyword= 400`；前端 `payments/new:201-202` 收到非 0 `code` 只 `return []` 静默处理。
- 结果：**无论从哪个入口进入，只要打开发票下拉，可选项永远是空的**。由于 `invoiceId` 允许留空作预收款，这很容易被误当成“该合同还没发票”，把本应关联发票的回款全存成预收款。
- 全仓扫了其它写死 `pageSize` 的请求，只有这一处超过对应接口上限。
- **改法**：立即改 `pageSize=100` 并传后端支持的状态过滤，失败显示可重试错误而非空数组。长期用共享远程分页选择器，不让页面猜 `pageSize`。

#### B. 发票过滤、切合同联动与建议金额【部分实测】

即使测试期把 `pageSize` 改成 100 让接口能返回，仍有一串联动问题：

1. **展示了不能挂回款的发票【实测】**
   - 下拉没传 `status` 过滤（`payments/new:197-208`），label 只有 `发票号 · ¥金额`，不显示状态。
   - 【实测】合同有 `ISSUED` 与 `REJECTED` 时，下拉两张都列出来；后端 `createPayment` 只接受 `ISSUED`（`server/services/payment/index.ts:144-153`），选了驳回票提交才报 422。
   - 红冲负数票状态也是 `ISSUED`，应一并排除（`amount <= 0`）。
   - **改法**：查 `status=ISSUED` 并过滤 `amount > 0`，label 显示票号、票面金额、剩余未回款。
2. **切换合同不清 `invoiceId`，URL 预设合同还永远劫持查询【实测】**
   - 发票 request 写 `const cid = presetContract ?? pickedContract?.id`（`:195`）：带 `?contractId=A` 进入后手动改选合同 B，发票查询仍然查 A。
   - 发票 `ProFormSelect` 没有随合同变化的 `params/dependencies`；`contractId` 的 `onChange` 只 `setPickedContract`，不清 `invoiceId`。
   - 【实测】选完 A 的发票后改选合同 B，发票控件**仍保留 A 的发票**，且切换后未发出新的发票列表请求，提交只会吃后端 `发票不属于该合同` 404。
   - **改法**：用 `Form.useWatch('contractId')` 作为唯一真源（URL 参数只当初值），发票 `params` 受控传当前 `contractId`；合同变更时若已选 `invoiceId` 不属于新合同立即清空。
3. **选发票不带金额，提示文案也不准确**
   - 选项已带 `amount`，但 `invoiceId` 的 `onChange` 是 `() => undefined`（`:210`）；顶部却写“选了发票后金额应与发票一致”（`:99`），实际允许部分回款/多次回款。
   - **改法**：选项展示剩余未回款额，选发票默认填入“剩余未回款额”（已足额或剩余≤0 的票禁用选择并说明），用户可改成部分金额；只有金额为空或仍是上次自动值时才覆盖。
4. **`?invoiceId=` 预设是半拉子功能，详情页又无“登记回款”直达**
   - 代码读 `presetInvoice` 放进初值（`:54,109`），但不反查其 `contractId`，没有 `contractId` 时发票下拉 disabled（`:190`）；全仓也没有页面生成 `?invoiceId=` 链接。
   - **改法**：发票详情加“登记回款”按钮跳 `/payments/new?contractId=${invoice.contractId}&invoiceId=${invoice.id}`；新建页若只有 `invoiceId` 先拉发票详情补 `contractId` 和客户信息，形成闭环。

#### C. `-PLANNED` 系统计划与手工回款双轨，确认后旧计划不消【代码确认】

- 发票 `issue` 自动建全额 `PLANNED` 回款，`paymentNo` 以 `-PLANNED` 结尾（`server/services/invoice/action.ts:199-215`）。
- 用户再去“登记回款”手工建同发票回款时，`createPayment` 特意把 `-PLANNED` **排除在预检求和外**（`server/services/payment/index.ts:166-170,185-189`），所以同一发票可同时存在自动全额计划与手工计划。
- 手工回款 `confirm` 成功（`:314-390`）**没有任何代码取消或调减同发票下的 `-PLANNED`**；全仓检索 `-PLANNED` 只有创建、改票额同步金额、预检排除，没有确认后的收尾。
- 后果：10 万发票手工收 10 万并确认后，列表里还挂着一条 10 万的 `PLANNED` 待确认计划；后续谁误点它的“财务确认”，还会因发票累计超额报错。
- **改法（同时改录入入口与服务收口，需补状态机测试）**：
  1. 新建/确认入口优先展示该发票或合同已有的 `PLANNED` 计划（含 `-PLANNED`），给“按实际到账修改金额并确认”——让同一笔计划记录被实际到账消费，而不是再建平行记录。为此 `confirm` 支持显式 `amount` 覆盖并重算 R-11/R-12（当前 `confirm` 只用 `current.amount`）。
  2. 若保留手工新建，手工回款确认入池后同事务取消或按剩余未收额调减同发票下未被银行流水占用的 `-PLANNED` 记录，写审计并避免重复到账通知。

#### D. 财务确认/退回/退款弹窗：清旧值、空值静默关、失败丢输入【实测】

`app/(app)/payments/[id]/page.tsx`：

- 打开确认把 `bankRefNoRef.current` 置空（`:64`），不预填 `payment.bankRefNo`，而后端确认本就支持不传时用原流水号（`server/services/payment/index.ts:322`）。
- 空流水号点“确定”执行 `Modal.destroyAll(); return;`（`:107`），无提示直接关窗。
- `run` 失败返回 `false`（`use-action-call.ts:33`），但确认 `onOk`、回车分支、退回、退款都不判断返回值，照样结束 `onOk` 或主动 `destroyAll`。
- 【实测】临时 PLANNED 回款已存 `bankRefNo`：弹窗输入初始为 `""`；空值点“确 定”后可见弹窗为 0、无任何提示、状态仍 `PLANNED`；重开填重复流水号点“确 定”，页面弹出流水号重复错误，但弹窗**同时关闭**（可见弹窗 0），输入丢失，状态仍 `PLANNED`。
- 退回/退款原因无前端必填校验（服务端 400 后照样关窗），且后端把原因反复拼进用户 `remark`（`server/services/payment/index.ts:275,418,469`），多次操作后备注堆满 `退款:... | 原备注:退回重录:...` 前缀。原因应单独记录审计/结构化字段，`remark` 保留用户原始备注。
- **PLANNED 不能直接改错**：无编辑页，`app/api/payments/[id]/route.ts` 只有 GET 没有 PATCH。金额/日期/关联发票填错只能取消再重录。支持 `PLANNED` 编辑（尤其配合上面的“直接确认已有计划并改金额”）可省去大量取消重建。
- **小错位**：
  - `receivedAt` 服务端禁未来日期（`lib/validators/payment.ts:18`），新建页 DatePicker 却没 `disabledDate`（`payments/new:247-252`），选明天提交后才吃 422；加禁未来日并统一 PLANNED 下“到账日/预计日期”文案。
  - 收款方式新建页写死 6 项常量（`payments/new:22-29`），列表筛选用字典 `PAYMENT_RECEIVE_METHOD`（`payments/page.tsx:38-39`），统一来源（字典+常量兜底）。
  - 完结补录 `force=true` 服务端会**直接落 `CONFIRMED`** 且强制银行流水号（`server/services/payment/index.ts:125-137,217`），前端 `bankRefNo` 却只有选填规则（`payments/new:260-266`），且成功提示固定写“回款已登记（计划中）”（`:145`）→ 补录成功提示错了状态！补录模式下把流水号条件必填，确认文案写“补录后直接确认入账”，成功提示显示“已确认入账”。

#### E. 列表筛选与页面副标题不符【代码确认】

- 合同列表副标题写“支持按客户、状态筛选”（`contracts/page.tsx:81`），实际搜索列只有关键词、含历史占位开关、客户区域、状态；schema 支持的 `customerId` 没做筛选控件（`lib/validators/contract.ts:107`），合同编号/标题/客户名也都不在 `keyword` 之外做精确客户筛选（关键词列本身可用）。
- 开票列表副标题写“支持按状态、客户、合同筛选”（`invoices/page.tsx:57`），实际只有关键词（搜发票号/客户名）和状态；schema 已支持 `contractId`（`invoiceListQuerySchema`）却未放出选择控件，也无客户或日期范围筛选。
- 回款列表副标题写“按合同、发票、状态筛选”（`payments/page.tsx:61`），schema 支持 `contractId/invoiceId`（`paymentListQuerySchema:43-44`），实际搜索区只有关键词和状态。
- **改法**：补合同/客户/发票远程搜索筛选控件（接到 `EntitySelect`），导出复用当前筛选参数（现有 `searchRef` 已这么做，保持）；把 URL 筛选同步补上。

## 5. 对账中心：导入—匹配—差异处理的实际可用性

### 5.1 银行流水导入：高风险数据变形与失败清原文【代码确认】

1. **负数支出被 `Math.abs` 转成正数回款（高风险）**
   - `server/services/reconciliation/index.ts:121-135` 接受非零金额后返回 `Math.abs(amount)`（注释“回款只取正数”）。银行完整流水里的 `-50000` 对外付款会被变成 `+50000` 收入入库，进入匹配候选甚至推高回款统计。
   - **改法**：绝不把负数取绝对值当收入。识别正负号/借贷方向，支出在预览中标“非回款支出（跳过）”并计入跳过汇总，用户确认后只导入收入行；无法判断方向的异常行明确标错。
2. **解析宽松与格式兼容问题**
   - 金额 `parseFloat(amountClean)`（`:123`）会把 `"100abc"` 当 `100`；改为去千分位/币种符号后严格十进制正则校验。
   - 日期只处理字符串格式（`:106-118`），Excel 序列号日期（如 `45992`）会被当字符串传给 `new Date` 判无效；CSV 直接 `buffer.toString('utf-8')`（`:155-156`），国内银行常见 GBK 编码 CSV 会乱码。预览阶段做编码/日期识别并行列级标错。
3. **全部/部分失败也清空用户原文，还弹绿色成功样式提示**
   - 前端 `handleImport` 只看 `j.code === 0`（批次跑完，不代表行全成功）就 `message.success("导入完成: 成功 X, 失败 Y")`，随后关弹窗、清空 `importText` 和文件列表（`reconciliation/page.tsx:240-257`）。
   - 若 100 行全部校验失败，用户看到绿色“导入完成”，弹窗关闭，刚粘贴的 100 行原文没了；错误 Modal 只显示前 20 条（`:247`）。
   - 批内重复只留第一条且不计跳过数（`reconciliation/index.ts:239-246`），DB `P2002` 直接 `continue` 静默跳过（`:259-263`）。重复导入同一文件显示“成功 0 条，失败 0 条”，用户不知道发生了什么。
   - 解析失败行号用过滤后下标 `i+2`（`:230`），Excel 中间空行已被过滤（`:178`），后续报错行号与原表错位。
4. **权限与预览缺口**
   - “导入流水”按钮没按 `isFinance` 控制（`reconciliation/page.tsx:381`），同排“批量自动匹配”却禁用了非财务（`:384`）；只读角色能打开弹窗填完才吃 403。
   - 没有模板下载、字段映射和导入预览；列表 `endDate` 直接 `new Date('YYYY-MM-DD')`（`server/services/reconciliation/index.ts:999`）是零点，若交易时间带时分秒会漏结束日当天后续交易，按 `< 次日零点` 或 `endOf('day')` 处理。

**改造建议（直接复用 `DictImportModal` 骨架）**：加后端 `preview` dry-run（不写库）与模板下载，预览汇总 `收入可导入 X / 重复跳过 Y / 支出跳过 Z / 错误 W` 和真实原表行号、行级错误表与错误 CSV 下载；用户确认后只提交明确的有效收入行；提交结果保留弹窗与原文直到用户主动关，展示 `新增/重复跳过/错误` 三类真实计数。

### 5.2 自动匹配后无“确认”按钮，人工匹配能力没接上【代码确认】

1. **`AUTO_MATCHED` 写着“自动匹配待确认”，UI 却没有确认入口**
   - 统计卡叫“自动匹配待确认”（`reconciliation/page.tsx:399`），但列表操作列对 `AUTO_MATCHED` 只显示“取消”（`:364-368`）；Drawer 候选列表只在 `UNMATCHED` 渲染（`:525`），底部 `AUTO_MATCHED` 也只给“取消匹配”（`:576-580`）。
   - 用户想确认一笔系统已自动匹配的流水，只能先点“取消”（退回 `UNMATCHED` 并触发 Payment 回滚逻辑），再从候选里找回来点“确认匹配”。
   - **改法**：`AUTO_MATCHED` 在列表和 Drawer 提供主按钮“确认匹配”，调用已有 `confirm-match` 并传 `selectedTx.payment.id`（显示已匹配的金额/回款号）。上线前补 API + E2E 测试确认 `confirmMatch` 在 `AUTO_MATCHED` 起点下的状态推进与 `bankRefNo` 写入行为（`writebackPaymentOnMatch` 允许 `PLANNED/CONFIRMED`）。
2. **后端有 `manual-match`，前端从未调用**
   - `matchActionSchema`、路由、`manualMatch` 服务都已实现（`lib/validators/reconciliation.ts:35`、`server/services/reconciliation/index.ts:837-860`），但页面所有候选按钮都走 `confirm-match`（`page.tsx:172-175,537`）。
   - 候选只取 `score >= 40` 的前 10 条（`server/services/reconciliation/index.ts:1058-1067`）。遇到合并付款、部分款、日期差较远的到账，候选里可能没有目标回款，用户无处按单号/发票号/合同/金额手工搜。
   - **改法**：Drawer 加“手工选择其它回款”远程搜索（查未占用的 `PLANNED/CONFIRMED` 回款），选中调已有 `manual-match`。
3. **“匹配”反馈误导**
   - 行内/Drawer 自动匹配用 `runAction`（`:167-170`），只要 `code=0` 就弹“操作成功”；后端返回 `action: 'NO_MATCH'`（无候选或全低于 40 分，`reconciliation/index.ts:478-494`）时也弹成功。
   - **改法**：`handleAutoMatch` 读取返回的 `action`，分别提示 `已自动匹配，待确认` / `已给出候选建议，请确认` / `未找到合适回款，可手工搜索`。
4. **忽略无确认且不可撤销**
   - Drawer“忽略（非回款）”直接执行（`:571-573`）；`IGNORED` 状态没有“取消忽略”按钮。给忽略加轻确认/原因，并支持恢复为待匹配（后端补明确 action 或复用安全回退，写清审计动作）。

### 5.3 金额不一致直接成对账终态，差异处理只写说明【代码确认】

- `writebackPaymentOnMatch` 对金额差 `>0.01` 创建 `AMOUNT_MISMATCH` 差异（`server/services/reconciliation/index.ts:673-690`），但不阻断，继续把 Payment 改成 `RECONCILED` 终态并写流水号（`:738-761`）。前端候选行没有醒目差额警告，点同一个“确认匹配”就把金额不一致的款对账完成。
- 差异抽屉 `DiscrepancyList`（`page.tsx:634-745`）：
  - 固定 `pageSize:50` 且**不传 `status:'OPEN'`**（`:643-653`），已处理和未处理混在一个无分页 List 里，超过 50 条看不到后续；
  - 条目没有关联流水/回款/发票跳转链接（UI 类型都没声明这些 ID）；
  - “标记处理”只弹 TextArea 写一句话（`:728-743`），后端只改 `status='RESOLVED'` 存文字（`reconciliation/index.ts:1128-1136`），不改错配、不调金额、不处理尾差。
- **改法**：默认只查 `OPEN` 并加状态筛选和分页；显示关联单据链接；提供“处理动作 + 说明”组合（取消错配重新匹配 / 关联到正确回款 / 跳转调整回款或退款 / 确认尾差原因）；匹配前差额超容差时标红差额并二次确认是否记差异入账。
- 列表 6 个统计卡（待匹配/建议/自动待确认等，`page.tsx:394-404`）目前不可点击，做成点击即切换对应状态筛选能少找一次下拉。

## 6. 统计分析、工作台与全局搜索

### 6.1 工作台

- 月/季/年 Segmented + 按需生成经营解读，无多余表单，已足够轻量，**不需要强加筛选表单**。
- 小提升：Top 5 客户卡（`dashboard/_components/dashboard-top-customers.tsx`）纯文本不可点，加客户详情链接省一次搜索；保留现有口径 tooltip。

### 6.2 总览、业绩、账龄与年度总结

- **时间预设交互不统一**：
  - 总览 `statistics/overview/page.tsx:99` 只有 RangePicker（清空即无界时间），没有“本月/本季/本年”快捷预设。
  - 业绩页清空自定义 RangePicker 时 `onRangeChange` 把 `preset` 和 `range` 都置 `null`（`statistics/performance/page.tsx:131-134`），结果 `applyRangeParams` 既不传 `preset` 也不传 `from/to`（`:96-104`），界面空白但查询口径不透明。
  - **改法**：抽共享 `DateRangePresetBar`（预设 + RangePicker），清空回落到明确默认预设或显式“全部时间”。
- **账龄筛选预载前 200 本地过滤，客户/合同互不约束【代码确认】**：
  - `statistics/aging/page.tsx:129-151` 一次拉 `pageSize=200` 的客户/合同做本地 `filterOption`（`:287-305`），第 201 个以后客户或老合同搜不到；客户/负责人 label 不带编号，重名难选。
  - 选了客户 A 后，合同下拉仍列所有合同，能同时选“客户 A + 客户 B 的合同”这种矛盾组合，只显示空结果不提示冲突。筛选区默认 `defaultCollapsed={true}`（`:245`）也把常用客户筛选藏起来。
  - **改法**：客户/合同改远程搜索，label 带编号；合同 request 跟随当前 `customerId`，客户变更清掉不匹配的 `contractId`；首屏展示一行常用筛选。
- **年度总结**：年份 URL 同步、合法范围限制、请求序号防乱序与按当前年份导出都做得好，保持。

### 6.3 异常数据台账只读、修不了根因【代码确认】

- 页面关键词/类型筛选和 OPEN/RESOLVED 切换经核实是正常传给接口的（`statistics/data-quality/page.tsx:102-103`），搜索本身没问题。
- 但行只有发票链接，没有处理动作，也没有 resolve API：`InvoiceDataQualityIssue` 的状态靠脚本写入/回填（`scripts/data-quality/classify-invoice-dq.ts`、`backfill-invoice-dq-dates.ts`）。典型 `PENDING_INVOICE_NO` 点进发票又遇到编辑改号被忽略（4.3），`NO_INVOICE_REQUIRED` 也不能在 UI 确认内部收据。
- **建议**：短期标明“自动检测台账；修复后由检测任务销账”并针对每种 `issueCode` 给可执行指引与正确跳转；中期给每类问题配小修复表单（补真实发票号 / 修正账龄日期 / 确认无票收据原因），服务端事务内更新发票并关闭 issue，写权限校验与审计。

### 6.4 消息订阅偏好与通知列表补充

> **产品契约更正（2026-12-30 实施前复核）**：订阅偏好 UI 是 v0.25.15「通知中心核心功能简化」**刻意下线**的，不是漏做——`tests/e2e/01-admin-full-flow.spec.ts` 明确断言 `getByRole("button", { name: "订阅" })` 数量为 **0**。后端偏好 API 保留，但在未重新拍板前**不要加回订阅 UI**（加回会直接违反现有 E2E 契约）。本节下面的订阅抽屉建议作废。

- **消息偏好 API 完整但无 UI【代码确认】**：`GET/PUT /api/messages/preferences` 和 `server/services/message/preference.ts` 已实现按类型开关、`bus.emit` 前过滤退订用户与审计，但 `/messages` 和头像菜单都没有设置入口。用户在“订阅设置”抽屉里用 Switch 开关各类中文消息类型并一次保存（传完整 preferences 数组）即可，后端几乎零改动。
- 个人消息列表 `search={false}`（`app/(app)/messages/page.tsx:260`），只能按全部/未读/已读翻页，消息多后难查；加轻量类型下拉 + 关键词搜索即可（后端补对应 where）。
- 全局搜索本身的最短 2 字提示、历史、NL 提示已较完善，重点修落地列表接收 URL `keyword`（见 2.4）。

## 7. 消息与公告表单

文件：`app/(app)/messages/_components/announcement-tab.tsx`、`server/services/message/announcement.ts`。

### 7.1 生效区间：结束日零点过期、单边开放区间难表达【代码确认】

- 后端与卡片支持 `effectiveFrom` 或 `effectiveTo` 为 `null`（卡片显示“— ~ 某日 / 某日 ~ 长期”，`announcement-tab.tsx:337-344`；`visibilityWhere` 分别判空，`server/services/message/announcement.ts:26-27`），表单却只给一个 `ProFormDateRangePicker`（`:494-498`），创建无法方便表达“长期有效到某日”，编辑回填半空数组 `[undefined, date]` 在 RangePicker 交互中也容易被下一次选择重置。
- **结束日变成当天 00:00**：不带时间的 RangePicker 选 `2026-12-31` 得到当天 00:00，`onFinish` 直接 `.toISOString()`（`:231-232`）；可见性条件却是 `effectiveTo >= new Date()`。用户选 `12月1日 ~ 12月31日` 本意覆盖 31 日全天，实际 **31 日一开场就过期**，当天白天所有人看不到。
- `announcementUpdateSchema` 去掉了创建时的日期顺序 refine（`lib/validators/announcement.ts:25-33`），`updateAnnouncement` 服务端也没补顺序校验，API 可写倒置区间。
- **改法**：改用起期、止期两个独立可选 DatePicker（更好表达单边开放），提交时把止期设为当天 `23:59:59.999`（或用户选择明确时刻），起期设 `startOf('day')`；schema 用 `superRefine` 校验起≤止并由 service 兜底。编辑弹窗 `onFinish` 目前只有 `try/finally` 无 `catch`（`announcement-tab.tsx:223-255`），网络异常未捕获，补 `catch` 提示并保持弹窗。

### 7.2 按钮权限写死角色导致 OPS 看到不能点的按钮【代码确认】

- 前端 `CAN_MANAGE = new Set(['ADMIN','OPS'])`（`announcement-tab.tsx:84-93`）同时控制“发布公告”（`:278`）和**每张卡**的编辑/删除（`:381-406`）。
- 后端编辑/删除强制**仅发布人本人或 ADMIN**（`server/services/message/announcement.ts:127-130,147-150`）。因此 OPS 甲能看到 OPS 乙公告上的编辑/删除，保存才吃 403；反之若给其它角色授了 `ANNOUNCEMENT.CREATE` 权限，按角色硬编码的按钮也不会按权限点显示。
- **改法**：发布按钮按 `ANNOUNCEMENT:CREATE` 权限点；每张卡的编辑/删除按 `isAdmin || a.publishUserId === currentUserId`（叠加 `UPDATE/DELETE` 权限点）单独判断；查看已读名单保持后端允许的“发布人本人或 ADMIN/OPS”口径。

### 7.3 公告表单其它小改进

- 字段少不用拆步；`targetRoles` 加明确 hint“不选 = 全体角色”，`content` 下给常用公告结构提示或可选模板（如系统维护通知、放假通知，自动填标题前缀+正文骨架），比引入重型富文本编辑器更实用低风险。

## 8. 员工档案、部门与角色权限

### 8.1 员工 5 步档案向导

涉及 `app/(app)/admin/users/[id]/_components/profile-wizard.tsx`、`subtable-editor.tsx`、`server/services/employee/profile.ts`、`lib/validators/user.ts`、`lib/validators/employee-profile.ts`。

#### A. P0：乐观锁基线路径读错，连续分步保存陷入 409 死循环或丢锁【实测】

- PATCH 路由返回 `ok({ data })`（`app/api/users/[id]/with-profile/route.ts:34`），而 `updateUserFullProfile` 返回的是 `FullEmployeeProfileDto`（`{ profile: { updatedAt, ... }, ... }`，`server/services/employee/profile.ts:526`），所以 JSON 路径是 `j.data.data.profile.updatedAt`。
- 前端在覆盖确认和普通保存里却都读 `j.data?.profile?.updatedAt`（`profile-wizard.tsx:218,228`），永远拿到 `undefined`，`baselineRef.current` 从不更新。GET 路由也返回 `ok({ data })`，导致 `useSWR<{data: ...}>` 和手动 fetch 解包层级不一致。
- 【实测：已有档案】刷新拿到初始基线 T0 后连续点“保存本步”：第 1 次 HTTP **200**（服务端 `updatedAt` 推进到 T1）→ 第 2 次仍发 T0，HTTP **409** 弹“档案已被他人修改”→ 点“覆盖保存” HTTP **200**（省略 `expectedUpdatedAt`），但基线仍未更新 → 再改再保存又 HTTP **409**。实测序列精确为 `[200, 409, 200, 409]`，全程没有其他操作者。
- 【实测：新档案首次填写】初始 `initial` 为 null，`baselineRef` 为 `undefined`；首次创建档案后基线仍 `undefined`，后续请求不带 `expectedUpdatedAt`，服务端只在有值时加 `where.updatedAt`（`profile.ts:399-405`）→ **后续分步保存静默失去乐观锁**（实测新档案连续 3 次保存全 200）。
- 附带问题：Step 5 证书上传 `uploadEmployeeProfileId={initial?.profile?.id ?? null}`（`:536`）读只读 props，首次保存新建档案后 `initial` 不刷新，后续证书附件仍按无档案 tmp 上传。
- **改法**：统一 GET/PATCH 响应信封（建议直接 `ok(data)` 并同步改前端类型；最小止血是读对路径并补结构测试）；每次保存（含覆盖）成功后更新 `baselineRef`、最新 profile id 和表单快照；非用户明确确认覆盖绝不省略 `expectedUpdatedAt`。

#### B. P0：清空日期/下拉提示“本步已保存”但原值保留【实测】

- `normalizeValues` 把所有非 salary 的 `null` 一律删除（`profile-wizard.tsx:132-135`），日期循环又删 `undefined` 和 `""`（`:178-181`）；`employeeProfileUpdateSchema` 的 `optionalDate/optionalString` 也不接受 `null`（`lib/validators/employee-profile.ts:4-17`）。
- 【实测】`birthday` 已有 `1990-05-20` → 刷新点清除图标（输入框变空）→ 点“保存本步”：HTTP **200**、弹“本步已保存”，但响应 `birthday` 仍是原值。Select `allowClear` 产生 `undefined/null` 同理清不掉。
- 文本框清空产生 `""` 时又是另一结果：`optionalString` 第一个分支 `z.string().max().optional()` 已接收 `""`，transform 分支走不到 → 实测 `addressDetail` 清空落库为空串 `""`。结果有的清成 `""`、有的写成 `null`、有的清不掉。
- **改法（Prisma 字段全部可空，零迁移）**：
  - 对应列都是 `String?`/`DateTime?`（`prisma/schema.prisma:152-185`）。客户端按本步基线 **diff**，只发本次修改字段；原本非空、用户清掉的字段显式发 `null`。
  - Zod 用 `z.preprocess` 或 `.nullable()` 统一处理（避免 union 第一分支截胡 `""`）；service 日期转换 `v === null ? null : v ? new Date(v) : undefined`（`profile.ts:350-356` 现在 `v ? ... : undefined` 会把 `null` 变 `undefined`）。`buildProfileUpdateData` 只跳 `undefined`（`:93-100`）已能透传 `null`。敏感加密字段清空也显式发 `null` 而非 `""`。

#### C. 子表与附件、规则遗漏【代码确认】

- **证书附件移除不解绑**：`normalizeValues`（`profile-wizard.tsx:155-166`）只在 `uploadList.length > 0` 时更新 `attachmentId`，移除已有扫描件后旧 `attachmentId` 仍在。空列表时显式写 `c.attachmentId = null`（schema 已允许 `null`）。
- **子表全删全插换 ID**：5 张子表按 payload key `deleteMany + createMany`（`server/services/employee/profile.ts:414-493`），改一个日期也重造对应子表全部记录 id 与创建时间。建议按行 `id` 做差量更新/删除/插入，或子表行级保存。
- **规则不一致**：
  - 紧急联系人写“至少 1 位”（`profile-wizard.tsx:395`），schema 却无 `.min(1)`（`lib/validators/user.ts:85-90`），可删空保存；确认是硬约束还是改文案。
  - 证书颁发≤到期 refine 在独立 Create schema 有、Update 丢失（`lib/validators/employee-certificate.ts:20`），向导内联 schema（`user.ts:70-78`）也缺；工作/教育 `endDate >= startDate` 前后端都缺。补共享校验。
  - 技能 `level` 后端默认 `INTERMEDIATE`（`profile.ts:473`），前端新行 Select 空白（`subtable-editor.tsx:152-161`），显式设默认显示值。
  - `SubtableEditor` 关闭复制 `copyIconProps={false}`（`:107`），多本同类证书/经历重复敲；开启复制并允许改编号/日期。未落库的新增行点删除直接移除，不必再弹一次 Popconfirm（`:85-101`）。

#### D. 向导交互减负

- 顶部手画 5 个编号 Tag（`profile-wizard.tsx:284-295`）与自带 Steps 重复，去掉重复 Tag。
- Steps 不支持点击跳步（StepsForm `onChange: undefined`），只想改一张证书也得点 4 次下一步。允许点击步骤跳转并保留跨步已填值；更实用的是从员工详情“证书/岗位/基础”各卡直接打开**只编辑该分组的抽屉表单**（服务端已支持分片 PATCH），5 步向导留给首次补全。

### 8.2 部门管理

- **删除无确认一击即删【代码确认】**：`departments/page.tsx:51-61,119-127` 点“删除”（有成员/子部门时 disabled）直接 `DELETE`，没有 Popconfirm/Modal。加 Popconfirm，并对不可删原因给成员/子部门详情指引。
- **默认树视图无操作入口**：树节点 `selectable={false}`（`:200`），只能看名称/人数，想改部门或加下级得切列表视图。在树节点右侧放图标操作：“新增下级”（抽屉预填 `parentId`）、“编辑”、“启停”，或单击节点打开快捷编辑抽屉，省去整页往返。
- **分配员工的部门树下拉混入停用部门**：`DepartmentTreeSelect` 拉 `includeInactive=true`（`admin/users/_components/department-tree-select.tsx:53`），`buildData`（`:14-19`）没把 `isActive=false` 映射成 `disabled`。能把在职/新员工挂进已停用部门（而部门编辑自己的上级下拉反而不带 `includeInactive`，两处相反）。分配员工时只显示启用部门；当前已绑停用部门时以 disabled“已停用”回显。
- **`sort` 前后端规则不齐**：后端 `int().min(0).max(9999)`（`lib/validators/department.ts:11,23`），前端 `ProFormDigit` 只给 `min={0}`（`departments/new:108-114`、`edit:163-168`），允许小数和超 9999 提交后报错；补 `precision={0}`、`max={9999}`。
- 部门 `code` 自动 `trim` + 统一大写；选上级后若 code 为空/仍是自动值，预填 `${parentCode}-` 让用户补后缀。

### 8.3 角色权限表单

#### A. 角色列表“代码/名称”查询框无效【实测】

- `app/(app)/admin/roles/page.tsx:48-49` 的 `code`、`name` 没设 `search:false`，ProTable 默认生成两个搜索框；`request`（`:134-139`）只读 `params.keyword`（columns 里根本没有 `keyword` 列），后端也只接受单个 `keyword`（`server/services/admin/role.ts:36-44`）。
- 【实测】在“代码”填 `DOES_NOT_EXIST_123` 点查询，请求 URL 是 `/api/roles?page=1&pageSize=20`（无过滤参数），列表仍返回 5 条。
- **改法**：`code/name` 列设 `search:false`，加一个 `dataIndex:'keyword'`、`hideInTable:true` 的“代码 / 名称关键词”搜索框传给后端。

#### B. 自定义角色开关与权限矩阵体验

- **自定义角色创建是后端有意关闭，不是 UI 漏按钮**：`roleCreateSchema` 和 `POST /api/roles` 存在，但 `createRole` 固定抛 403 `自定义角色已停用`（`server/services/admin/role.ts:80-86`），页面 Alert 也如实说明未开放（`roles/page.tsx:121`）。产品先拍板：
  - 不开放：注释清楚或收敛死掉的 schema/POST 契约，避免调用方误调；
  - 开放：走“克隆现有内置角色权限 → 填 code/name → 微调矩阵”的新建表单，不让用户面对全空矩阵从零勾。
- **权限矩阵缺业务预设与依赖提示**：`PermissionMatrix` 对所有 18 个资源一律展示读/增/改/删/导出（`roles/_components/permission-matrix.tsx:8-14`），不管该资源实际是否支持导出/删除；只勾“增/改”不带“读”会造成能进表单却打不开列表。每行加轻量预设（`仅查看` / `业务录入` / `业务+导出`），勾增改删时提示或联动读，标注不支持导出的资源。
- **高风险变更无 diff 确认**：保存前弹变更确认，列出本次新增/移除的资源与动作及受影响在职用户数。ADMIN 护栏只保护 `ROLE` 的 READ+UPDATE（`roles/[id]/edit:239-242`），可以把 ADMIN 其它系统管理权限全清掉仍允许保存；增加“将移除 ADMIN 自身管理权限”的强提醒。
- **裸输入无内联校验与网络 catch**：名称裸 `Input`（`:165-172`）清空成空格保存按钮仍亮，提交 `name.trim()` 变空串被后端拒；`onSave`（`:69-93`）只有 `try/finally` 无 `catch`，断网未处理 rejection 且无提示。用 `<Form>` 包裹名称/说明并接统一错误处理。

## 9. 系统治理：字典、参数、日志、回收站、任务与 AI 管理

这些模块有不少项目里最新、最好的实现，应保留并局部修补，不要推倒重来。

### 9.1 数据字典与字典导入

**保留的优点**：`DictManageTab` 区分“可维护/系统只读/历史归档”并给出只读原因，批量停用有确认，排序模式和普通勾选分离；`DictImportModal` 有模板下载、切换模式或换文件清空旧预览（`DictImportModal.tsx:243-277`）、逐行新增/更新/错误对照、有错误禁止提交（`:175-179`），是导入表单的标杆。

**需要修的问题**：

1. **新增抽屉“取消”按钮不重置表单【代码确认】**
   - Drawer `onClose` 会 `form.resetFields()`（`CreateDictDrawer.tsx:107-110`），但 extra 里的“取消”按钮写 `onClick={onClose}`（`:114`）直接调父组件关闭，没 reset。
   - 关闭时渲染 hidden `<Form form={form}/>` 保住 store（`:95-100`），重开 effect 只 set `category/parentCode/sort`（`:53-61`），**不清 `code` 和 `label`**。
   - 用户输一半点“取消”，下次打开上次 code/label 还在，容易误存或跨类目重复。
   - **改法**：所有关闭入口统一走 `handleClose()`（先 reset 再 onClose），或 Drawer `destroyOnHidden` + Form `preserve={false}`。
2. **空 `catch` 吞网络错误【代码确认】**
   - `CreateDictDrawer.tsx:86-88`、`DictEditDrawer.tsx:52-54` 写 `catch { /* ignore */ }`，本意忽略 antd `errorFields`，结果断网、JSON 解析失败也没任何提示。
   - **改法**：只忽略带 `errorFields` 的校验异常，其它异常 `message.error`。
3. **父级可选停用项，code 前缀与排序校验不齐**
   - 父级拉 `includeInactive=true`（`CreateDictDrawer:40`），options 没禁用停用父级；服务端查父级只 `select:{code:true}` 也不检查 `isActive`（`server/services/admin/dictionary.ts:345-357`），子项可挂到停用父级下变成启用树里的孤儿子项。禁用停用父级选项（或明确提示），服务端同步校验。
   - tooltip 说选父级后 code 要以父级开头（`:159`），前端没 prefix 校验；选父级时若 code 为空/仍是自动值，自动预填 `${parentCode}.`，失焦转大写。
   - `sort` InputNumber（`:175-176`）允许小数而后端 `.int()`（`lib/validators/dictionary.ts:13`），设 `precision={0}` 并加整数规则。
4. **树形字典编辑不能换父级**：`dictUpdateSchema` 只有 `label/sort/isActive`（`dictionary.ts:17-20`）。优先级不高；若树形业务类目常调层级，后续再支持安全移动（防环 + 明确 code 是否跟随改前缀的规则）。

### 9.2 在线参数中心（`ConfigScopePanel` + `ConfigValueInput`）

**保留的优点**：分组脏值统计、修改前后 diff 确认、缩短保留天数警示、保存后只合并已提交 key 并保留并发新编辑（`lib/shared/config-form.ts:30-50`）、`consumeModalThenable` 防 modal Promise 泄漏，都很好。

**局部缺陷**：

- **数字清空立刻变 `0` 且保存按钮仍可点【实测】**：number 分支写 `onChange(v => onChange(v ?? 0))`（`config-value-input.tsx:277`）。【实测】把“发票逾期提醒天数”（服务端范围 `1～365`）清空后输入框变成 `"0"`，“保存本组修改”仍可点击，要提交到服务端才报非法。
- **合法性跟踪只接了 `daysList`**：`groupHasInvalid` 依赖 `invalidKeys`（`config-scope-panel.tsx:223`），但 `ConfigValueInput` 里只有 `DaysListField` 调 `onValidityChange`（`config-value-input.tsx:56-58`）。`decimal`、`nullableDecimal`（`:295-315` 直接收字符串）、`number`（未透出 min/max）和 `modelPrices`（三个价格都是裸 `<Input>` 直接写字符串，`:199-233`）输入 `abc` 或越界值都照样允许点保存。
- **跨字段规则只在后端**：后端 `assertCrossFieldRules` 检查 `budgetMode === 'BLOCK'` 时 `monthlyBudgetUsd` 必须大于 0（`server/services/system/config.ts:104-105`），前端不知道；单独保存 `BLOCK` 模式而月度预算为空只能吃 400。恢复单项默认若触发跨字段冲突，也只在后端才报。
- **离开路由丢草稿无提示**：同页 Tabs 默认保留非激活面板，组间切换一般能保留 draft；但离开该页面路由组件卸载就丢草稿且无确认。
- **改法**：
  - number 清空存 `null` 而非 `0`，InputNumber 从 spec/schema 透出 `min/max/precision`；在 `ConfigScopePanel` 对 draft 统一跑 `spec.schema.safeParse` 计算 `invalidKeys`，让 decimal/modelPrices 都显示字段级红框。
  - 把 `assertCrossFieldRules` 抽成纯函数放进 `lib/shared/`（不依赖 Prisma），前后端共用；选 `BLOCK` 时自动提示/合并本次预算值一起提交。
  - 有跨组未保存修改时在面板顶部显示汇总提示，离开路由前确认。

### 9.3 审计日志、安全审计与日志留存

- **操作日志**：筛选字段丰富，`columnsState` localStorage 只持久化列显隐（`OperationLogsTab.tsx:607-610`），不是筛选条件持久化。支持从抽屉带 `requestId` 回筛（`:615-620`）和安全审计带参跳入（`:195-211`），基础很好。可选改进：支持“复制当前查询链接”（filter 编进 URL）或“常用筛选视图”，排障分享更方便。
- **安全审计**：日期范围改后点“查询”才查，符合预期；锁定账号“立即解锁”有 Popconfirm 和行 loading。小补充：“当前锁定账号”空列表加明确“当前无锁定账号”提示。
- **日志留存 `RetentionTab`**：复用 `ConfigScopePanel` + 预检可归档条数 + 归档按钮禁用条件 + SUCCESS/PARTIAL/未执行区分（`RetentionTab.tsx:170-202,365-388`）已经很稳，修好上面 `ConfigScopePanel` 数字输入即可。

### 9.4 回收与归档（业务回收站 + 消息归档/回收）

- **业务回收站保留现有结构**：预检冲突、`suggestedValue` 预填、连带父级恢复勾选、部分成功/失败结果展示都很实用（`BusinessTrashTab.tsx:336-420`）。
  - 小修：信用代码冲突覆盖输入是裸 `<Input>`（`:169-179`），`canSubmitRestore` 只查非 undefined（`lib/shared/trash-restore-form.ts:98-101`），不查 18 位校验位；加 `isValidCreditCode` 内联校验 + “采用建议值/清空”小按钮。批量上限截断 100 条（`BusinessTrashTab:346`）若用户选了超过 100 条要明示“本次仅处理前 100 条”。
- **消息归档/回收面板（`MessageAdminPanels.tsx`）**：接收人/月份/类型/关键词筛选清晰，彻底删除有不可恢复警告 Popconfirm，维护任务按保留规则文案和预估值展示。保留即可。

### 9.5 系统概览任务与 AI 用量/任务

- **系统概览手动任务**：无参数维护动作全走 `Popconfirm`（`SystemOverviewClient.tsx:863-877`），没有多余输入框；运行记录筛选使用 draft + 点查询应用（`:450-465,904-930`），不会在敲字时频繁刷接口。保持这个轻量模式，将来若给任务加参数再加带预览的 Modal Form。
- **AI 用量看板筛选**：时间预设/自定义、功能、操作人、状态、缓存、反馈齐全，有重置与筛选 Tag 回显和 seq 防旧响应（`AiUsageOverviewTab.tsx:270-380,645-780`）。可把小众筛选“缓存命中/用户反馈”收进“更多筛选”减少拥挤；跨多个下拉连续改条件目前每次变化立即发请求，可接受或加 300ms 防抖合并。
- **AI 策略与任务重试**：复用修好的 `ConfigScopePanel`；任务重试已用 Popconfirm，无需重造表单。

## 10. 统一基础设施建议（不引入新表单库）

### 10.1 共享远程实体选择器 `<EntitySelect>`

现状人员下拉在合同新建/编辑复制了 4 段相似代码；客户/合同选择有的 `pageSize=1000` 远程拉、有的预载 200 条本地过滤；停用人员无中文回显兜底；ProFormSelect 搜索高亮会把 `option.label` 改成 React element，迫使业务方用 Map + `extractOptionLabel` 反查（`contracts/new:84-90,186-197`）。

先针对 **客户、合同、发票、员工** 4 种高频实体做薄封装：

- 固定安全 `pageSize`（默认 50/100，不超后端 schema 上限），支持 `status` 等过滤与后端 `keyword` 远程搜索；
- 受控 `params`（如 `contractId`）变化自动重拉；支持换父值时清理/校验已选子值；
- 注入当前选中项 label 兜底，停用人员显示中文名 + “已停用”，不显示裸 ID；
- 选项 `label` 保持纯字符串，原始业务对象通过 `onRecordSelect(record)` 传给回填逻辑；
- 请求序号/AbortController 防旧响应覆盖新选择，下拉内显示加载失败与重试，不静默空列表。

### 10.2 自动填充统一“用户手改优先”规则

把 `useContractTitleAutofill` 原则抽成纯函数：当前值为空或仍等于上次自动值 → 允许覆盖并更新 `lastAutoValue`；用户已手改成其它值 → 不静默覆盖，必要时给“恢复为系统建议值”入口。用于地区与地址前缀、合同与客户抬头/税率、发票与建议回款金额、默认起止期、续签日期。

### 10.3 提交与错误处理一个入口

共享 `useFormAction`（或扩展 `useActionCall`）统一处理：

- `submitting`、防重复提交、上传中禁提交；
- 非 JSON / 空响应 / HTTP 502 都有可读错误，不抛英文解析异常；
- `errorCode` 中文映射 + `fieldErrors/details` → `form.setFields` + `scrollToField`；非字段错误在表单顶部 `<Alert>` 持久展示，不只弹几秒就消失的 toast；
- 成功后按动作与实体真实状态提示，只在成功时返回 `true` 关窗/跳转；
- Modal 一律受控 `open` + `confirmLoading`，脏值离开确认。

## 11. 分阶段落地路线图

> 约束：只新增迁移文件，不改已应用迁移；新表显式 `GRANT ALL ON TABLE ... TO qt_app`；代码改动按仓库闭环跑 `typecheck + lint + test` 并更新文档/版本/部署（本次只出审计，不执行发版）。

### 第一批 Wave 0：P0 断点热修（1～2 天，零 DB 迁移）

| # | 修复项 | 落点与验收 |
|---|---|---|
| 1 | 回款发票下拉永远空、含驳回票、切合同留旧发票 | `payments/new`：`pageSize=100`、`status=ISSUED`、排除负票；watch 当前 `contractId` 驱动发票 request，换合同清不属于它的 `invoiceId`，不再用 `presetContract` 劫持；关联 `invoiceId` 默认建议剩余未回款额。验收：混合状态合同只显示可回款正额发票，A→B 后无 A 发票残留 |
| 2 | 3 处取消无效、SPA 返回错页、SubmitBar 无 loading | 三处 `onCancel` 改真函数；`useGoBack` 改来源栈/显式 `from`；各外部 SubmitBar 接 `submitting`。验收：工作台软跳详情→返回回工作台；合同/开票取消立即返回；慢请求连点只发 1 次写请求 |
| 3 | 上传中丢文件、失败无提示、合同附件合计超 5、发票附件删除死锁 | 上传未 `done` 禁提交；`proCustomRequest` 接错误提示回调；合同编辑按总附件数限 5 并可表单内移除；`softDeleteAttachment` 同事务清 `Invoice.attachments` 并在编辑过滤已删 ID。验收：拦截 400 能看到原因；删发票附件后立即消失且后续保存正常 |
| 4 | 发票编辑改号假成功 | 立即允许 `DRAFT/REJECTED` 改 `invoiceNo` 并查重回填字段错（或先改只读止血）。验收：PATCH 200 后 GET 号码一致；重复号码字段下报错 |
| 5 | 档案基线 409 循环、新档案丢锁、清空日期假成功、证书附件解绑失败 | 修响应解包并统一 GET/PATCH envelope，每次保存更新 baseline 与 profileId；客户端 diff 发显式 `null`、Zod/service 保留 `null`；证书空附件列表写 `attachmentId:null`。验收：已有档案连存 3 次全 200；清空生日后 DB 为 null；新档案第二次保存带新基线 |
| 6 | 回款确认/退回/退款弹窗清值与失败关窗 | 改受控 Modal + Form，预填流水号、必填校验、loading、成功才关、失败回填字段。验收：重复流水号 409 后弹窗仍开且值保留；空值点确定不发请求并在字段下提示 |
| 7 | 工号/邮箱归一化、密码字节上限、强制改密落地、忘记密码死路 | `userCreateSchema` trim+lowercase；密码 `byteLength<=72`；已登录改密 API/页面 + `(app)/layout.tsx` 守门 + 新建/重置设 `mustChangePassword`（重置加 `sessionVersion` 递增）；忘记密码改“通知管理员协助重置”或真实投递（建议先选通知管理员）。验收：大写工号建号后可正常登录；迁移标记用户不改密进不了业务页 |
| 8 | 角色假搜索、员工角色下拉搜不到、URL `keyword` 下钻失效 | 角色列表改单个 `keyword` 搜索列；角色 options 字符串 label + 自定义 option 渲染；4 个列表响应 URL `keyword` 变化并触发查询；消息 Tab 同步 URL。验收：在客户列表连续两次全局搜索下钻，列表条件与行数真实更新 |
| 9 | 对账导入负数取绝对值、失败清原文、AUTO_MATCHED 无确认、NO_MATCH 弹成功 | 负数按支出跳过不转正；失败/部分失败保留输入且不弹纯成功 toast，统计重复跳过；`AUTO_MATCHED` 列表和 Drawer 加“确认匹配”（先补 API 测试锁定 `confirm-match` 行为）；按 `action` 提示结果。验收：全错粘贴导入后原文仍在；自动匹配记录一键确认成功 |
| 10 | 公告结束日零点过期、跨人误显示编辑删除 | 止期转 `endOf('day')`（或两个独立日期输入）；编辑/删除按发布人或 ADMIN 判断，发布按权限点。验收：选当天结束日期在当天白天仍可见；OPS 看别人公告不出现改/删按钮 |

### 第二批 Wave 1：高频录入提效（3～5 天，零或极小后端改动）

1. **共享基础设施落地**：实现 `<EntitySelect>`（先客户/合同/发票/员工 4 种）、`useFormAction` / `<FormModal>`、`shouldOverwriteAutoValue`；替换合同/开票/回款重复下拉拉取，统一字段级错误回填、非 JSON 错误安全处理、脏值离开确认与长表单会话草稿恢复。
2. **客户表单与查重**：
   - 改单 `region` 路径字段进正常 Form.Item（保留后端四个区域字段契约），级联开 `showSearch`，门牌不被区域覆盖；
   - 税号 `trim().toUpperCase()`、`onBlur` 查重，`keyword` 搜索加税号；给 ADMIN 负责人下拉（负责人筛选也改远程）；
   - 加“保存并新建合同”（合同新建支持 `?customerId=` 预填），客户详情补上下文开单按钮，清理下线条目残留文案。
3. **开票减负**：
   - 新建补“开票备注（选填）”、“填入剩余可开金额”与预载额度信息；修客户请求竞态；取该客户最近一张发票的开户行/账号/抬头偏好作默认（给 `invoiceListQuerySchema` 加 `customerId` 参数）；
   - 财务开票弹窗按 `invoiceType` 内联校验号码、支持选择 `actualIssueDate`、红冲/驳回/作废原因快捷标签；
   - 合同/开票/回款列表补上副标题承诺的 `customerId/contractId` 远程筛选与日期范围并同步 URL。
4. **合同减负**：2～3 列布局、日期默认与 `disabledDate`、编号失焦查重与可采纳参考号、按返回 `status` 提示真实创建结果；安全的“立即检查并生效”（走 `tryAutoPublish` 条件，不直接暴露无预检的强制发布）；AI 预填放到上传入口旁并统一客户派生联动、关闭重置预填状态；续签补日期规则/loading/税率与服务类型可改折叠区。
5. **档案日常维护不必穿 5 步**：从员工详情各分组卡打开单分组抽屉（复用分片 PATCH）；向导开启跳步与复制行、去掉重复 Tag、补日期顺序与证书有效期校验、用 `PreviewableProFormUploadButton` 与头像失败 `onError`、确保后续附件上传用最新 profileId。
6. **组织与角色提效**：新建账号成功合并为一个可复制工号+密码面板，支持“再建一个”；重置密码默认随机生成并复制；角色名称 Form 校验，权限矩阵加行预设、读依赖提示与保存前权限 diff/受影响人数确认；部门树加“新增下级/编辑”、删除确认、分配员工禁选停用部门、`sort` 整数上限。
7. **对账与后台治理**：
   - 对账导入复用 `DictImportModal` 两步预览（模板、真实原行号、新增/重复/支出/错误分类、错误 CSV）；加手工搜索回款调 `manual-match`；差异列表默认 `OPEN` + 分页 + 关联单据跳转 + 处理动作选项；金额不一致匹配前醒目提示/确认；
   - 消息中心加个人消息类型/关键词筛选（~~“订阅设置” Switch 抽屉~~ 已确认系产品刻意下线且被 E2E 锁定，不做）；公告加起止独立日期选择或快捷模板；
   - 字典抽屉统一关闭 reset 与网络 catch、禁用停用父级、自动 code 前缀与整数 sort；
   - 参数面板统一跑 `spec.schema.safeParse` 校验所有输入类型、number 清空不塞 0、前后端共享跨字段规则（BLOCK 需预算）。

### 第三批 Wave 2：结构性方案（需 schema 迁移或产品拍板）

| 议题 | 选项与迁移边界 | 建议 |
|---|---|---|
| 草稿期发票号 | 新迁移 `invoiceNo` `DROP NOT NULL`（PG UNIQUE 允许多 NULL），`issue` 才必填查重；必要时另加只读 `applyNo` 申请编号；软删是否释放号码决定是否改部分唯一索引 | 推荐草稿可空（Wave 0 先修编辑假保存）；同步排查 PDF/导出/回款展示对 `null` 的处理 |
| 合同跨设备半成品草稿 | 需核心列改可空并改 Prisma 类型/报表/校验；若只需单机中断恢复，会话草稿已够 | 先问业务是否真要跨设备存缺客户/金额草稿；不需要就不做大面积 nullable 迁移 |
| 附件单一真源 | 以 `Attachment` 表为展示与 `checkPublishable` 真源，JSON 快照退化为派生缓存或下线 | 方向值得做；Wave 0 已先做发票快照对称清理止血 |
| 档案子表差量更新 | 服务端按行 `id` 做 update/create/delete 事务替代全删全插 | 保住记录 ID 和审计连续性，配合分片保存更自然 |
| 多联系人 `ContactPerson` | 恢复详情多联系人子表并同步主联系人，或明确单主联系人并修正 README/模型预期 | 一线业务确认后定 |
| 自定义角色开放 | 当前 service 有意 403 关闭；若开放走克隆角色 + 权限 diff，同步 schema/route/service | 未拍板前不要直接放开现成 POST |

## 12. 测试矩阵与验收指标

### 12.1 必补自动化回归

1. **Vitest 纯函数/单元测试**：
   - 归一化（工号、邮箱、信用代码、银行卡空格、密码 UTF-8 字节长度）；
   - 档案 diff 对 `undefined`（不动）/`null`（清空）/`""` 的精确语义；
   - 附件合并与删除过滤、剩余额度/剩余未回款建议、结束日 `endOf('day')`；
   - 参数所有 `valueType` 的 `safeParse` 与跨字段 `BLOCK` 规则。
2. **API 集成测试（真实 PG）**：
   - 发票 `DRAFT/REJECTED` 改号与查重、软删发票附件后快照与保存一致、回款切合同传异合同发票被拒及 `-PLANNED` 收尾不残留；
   - 档案乐观锁：连存两步带新基线成功、第三方并发改才 409、覆盖后后续保存不再误 409；清空日期持久化为 `null`；
   - 强制改密：带标记用户访问业务页被拦、改密成功后 JWT/session 标记刷新；重置密码后 `sessionVersion` 递增使旧 token 失效；>72 字节密码被拒；
   - `AUTO_MATCHED` 确认匹配、负数流水不进入回款池、重复导入统计准确。
3. **Playwright E2E（chromium 主流程 + iPad/iPhone 关键冒烟）**：按 `tests/e2e/NN-form-usability-*.spec.ts` 加少量高价值流程：
   - 取消/返回来源正确、上传失败原因可见且上传中不可提交；
   - 全局搜索“查看全部”已在列表页也刷新条件；
   - 档案连续保存两步、清空字段刷新后不回弹；
   - 回款选发票→换合同→再选发票→提交成功，确认失败后弹窗与输入保留；
   - 对账导入全错保留原文、自动匹配一键确认、差异跳转处理；
   - 字典取消后重开无残留、参数非法值保存禁用。

### 12.2 上线后业务指标（观察 2～4 周）

- 新建合同/开票/回款首次提交失败率与平均填写时长；
- 回款 `invoiceId` 留空率（验证此前因下拉坏掉而存预收款的比例是否异常高）及 `-PLANNED` 长期未清理条数；
- 新增 `PENDING_INVOICE_NO` 数据质量问题数（目标趋于 0）；
- 对账 `AMOUNT_MISMATCH` 未做根因处理就被标 `RESOLVED` 的数量；
- 档案保存 409 率（应只剩真并发）、忘记密码通知后处理时长。

## 13. 核实后排除的“疑似问题”（不要按错误猜测去改）

审计过程中先怀疑、后经代码或实测排除的项记录如下，避免后续重复误判：

1. **完结补开/补录 `force` / `forceReason` 会被主 Zod schema 剥离导致 400？不会。**
   - 路由单独用 `forceOverlaySchema.parse(rawBody)` 解析原始 body 并传给 service（`app/api/invoices/route.ts:30-45`、`app/api/payments/route.ts:30-45`）。真实的 bug 是回款补录的流水号前端未条件必填、成功提示把已确认说成了“计划中”（见 4.4）。
2. **对账列表选 `SUGGESTED`（建议匹配）虚拟状态会查不到？不会。**
   - 后端专门映射为 `matchStatus: 'UNMATCHED', matchScore: { gte: 60 }`（`server/services/reconciliation/index.ts:976-985`），筛选正常。
3. **异常数据页 `keyword/issueCode` 筛选没传给接口？传了。**
   - `statistics/data-quality/page.tsx:102-103` 明确写入 URL（AST 初筛因脚本正则写错曾误报，人工核实源码正常）。真正的问题是筛选后没法在 UI 修复处理。
4. **证书到期页 5 个可搜索列都不生效？不会。**
   - 该页 ProTable 明确设了 `search={false}`（`admin/certificates/expiring/page.tsx:77`），界面本就不渲染搜索表单。若要提效可做轻量前端关键词/天数筛选，但不属于坏掉的搜索框。
5. **回款新建把 `onChange` 写在 `ProFormSelect` 顶层导致不触发？实测会触发。**
   - 【实测】手工选择合同后发票下拉从 disabled 正确变为解锁。问题是发票请求 `pageSize=1000` 超上限 400、切换合同时清值/参数逻辑错误，不是 `onChange` 不执行。
6. **员工档案文本框清空会把旧值保留？实测相反。**
   - 文本 `""` 因 Zod union 第一分支截胡会写成空串 `""`（能清成空但落库不是 `null`）；真正保留旧值清不掉的是日期与 Select 清空产生的 `undefined/null`（被前端和后端当“不修改”过滤掉）。
7. **角色自定义新建是漏写 UI？不是，是后端明确策略关闭。**
   - `createRole` 固定 403，页面也写明未开放。需要先产品拍板是否重新开放，不建议偷偷接按钮。
8. **参数页切换 Tabs 会丢未保存 draft？同页切换一般不会。**
   - antd Tabs 默认不销毁非激活面板，draft state 在页内 Tab 切换间保留；只有离开整个路由卸载组件才丢草稿。

## 14. 推荐的第一步最小闭环

如果下一批只做一个小版本快速见效、风险可控，推荐先做 **Wave 0 的 #1、#2、#3、#4、#5、#6、#8（共 7 组纯代码修复，无 schema 迁移）**，外加 Wave 1 的客户单 `region` 字段与错误字段回填工具。这一批能直接消除：

- 回款根本选不了发票、错选驳回票、换合同带旧发票；
- 取消点了没反应、从工作台进详情回不到工作台；
- 发票改号成功提示但实际没变、发票附件删完存不了；
- 员工档案第二次保存必弹“他人修改”死循环、清空日期假保存；
- 回款确认失败关窗丢流水号、上传失败不知道原因、全局搜索下钻关键词不生效。

认证强制改密与自助找回（#7）和对账负数/确认（#9）涉及安全策略与资金状态流转，建议在同一个 session 或紧接的下一个补丁内由熟悉权限/财务口径的同事一起评审测试后上线，不要长期留着。

---

## 15. v0.30.3 实施回执（已落地 / 有意差异 / 后续排期）

本节记录用户审阅探索报告后指示“按照你的想法来实施”的**实际代码落地结果**。本轮严格**零数据库 schema 迁移、零新增 Prisma migration 文件**，全部在隔离测试库 `/qt_biz_ci_test` 与隔离库 dev server 上验证。

### 15.1 已落地清单（全部包含在 v0.30.3）

| 域 | 落地内容 |
|---|---|
| 共享表单基建 | `lib/client/form-error.ts`（Zod `details` / `fieldErrors` / 常见 `errorCode`/业务文案 → 中文字段 label、`setFields` + `scrollToField` + 汇总提示，不重复拼字段名）；`lib/client/use-action-call.ts` 支持非 JSON/HTTP 错误安全提示与 `formatSuccessMessage(action, data)`（返回 `null` 抑制默认 toast，返回值仍为 `Promise<boolean>`）；`passwordFieldRule()`、`uploadListReadyRule()` 纯规则与单测 |
| 上传链路 | 共享 `PreviewableProFormUploadButton` 统一注入：MIME/20MB 预检（失败 `LIST_IGNORE` + 明确 message）、包装 `customRequest` 的 `onError` 弹服务端原因、拦截 `uploading`/`error` 文件项提交；`server/storage/minio.ts` 的 MIME/大小上限改为引用 `lib/validators/upload.ts` 单一真源；头像/证书上传统一接入 |
| 导航与 URL 同步 | `lib/client/route-history.ts` + `<RouteHistoryTracker>`（挂在 `DashboardShell` 的 `Suspense` 内）维护标签页 SPA 路由栈，`useGoBack` 只在应用内确有上一页时 `router.back()`，否则回显式 fallback；合同/开票新建与编辑取消按钮全部改为真实调用 `goBack`；`useKeywordUrlSync` 让客户/合同/发票/回款 4 个列表幂等响应 URL `?keyword=` 下钻变化并触发查询（不造成首屏双请求） |
| 远程实体筛选 | 新增 `RemoteEntitySelect`（`customer` / `contract` / `invoice` / `user`：服务端 `filterOption={false}`、防抖、AbortController 防乱序、已选项 label 兜底、失败重试）；客户列表负责人改为远程人员筛选；合同列表加远程客户筛选；发票列表加远程客户与合同筛选（`invoiceListQuerySchema` 增 `customerId`，导出路由 `omit({page, pageSize})` 与列表条件对齐，`listInvoices` 支持 `customerId`）；回款列表加远程合同与发票筛选 |
| 登录与密码安全 | 新建 `password-change` API（`getServerSession` 直接校验、当前密码 `bcrypt.compare`、5 次/5 分钟失败窗口防穷举、UTF-8 ≤72 字节、`新≠旧`、事务内清锁/清失败计数/`mustChangePassword=false`/`sessionVersion+1`/作废未用 token、清 auth 缓存与写脱敏审计）；新建 `/change-password` 页面（`(app)` 外避免布局死循环，改密成功 `signOut` 清 Cookie 后回 `/login?passwordChanged=1`）；`(app)/layout.tsx` 守门、`requireSession()` 对 `mustChangePassword` 返回 403（业务 API 同样拦住）；登录成功按标记跳 `/change-password`、兼容旧 `?resetRequired=1` 跳转 |
| 建号与重置密码 | `createUser` 归一 `employeeNo`（trim+lower）/`name`（trim）/`email`（trim+lower）并置 `mustChangePassword: true`；`resetPassword` 走事务：写哈希 + `mustChangePassword=true` + 清锁 + `sessionVersion+1` + 作废未用重置 token + 审计，提交后清缓存；`password-reset/confirm` 改用 `passwordSchema`（修 128 字符与 72 字节不一致）、`sessionVersion+1`、作废其余未用 token、清 auth 缓存；所有密码表单统一 ≥8 字符且 ≤72 UTF-8 字节（去掉前端 `maxLength={72}` 误截中文）；`createUser`/`updateUser`/`updateUserWithProfile`/`toggleStatus` 返回值全部剥离 `passwordHash`；CLI `reset-password.ts` 同步安全语义，dev `seed:dev-users` 重置密码时显式恢复 `mustChangePassword:false` 与清锁 |
| 忘记密码弹窗 | 改为诚实的“联系管理员协助重置”指引：输入工号（自动带入登录框已填值）与选填联系方式 → 生成并一键复制重置说明（自动复制失败可直接选中文本框手动复制），**不再调用 `/api/auth/password-reset/request` 制造无人拿得到的 token 记录**；旧 `resetToken` 链接消费页保留可用 |
| 员工/角色管理表单 | 新建/编辑员工角色下拉 label 改纯字符串 `` `${r.name}（${r.code}）` `` + `showSearch`（修 JSX label 配 `optionFilterProp="label"` 搜不到）；新建选 ADMIN 时自动把 `DISABLED` 改回 `ACTIVE` 并禁用“禁用”选项；列表加角色筛选；员工列表与详情的重置弹窗接 `passwordFieldRule` 与字段错误回填；初始密码弹窗改 `modal.info`（App 上下文，去静态告警），展示工号并支持「复制账号与密码」；**保留「知道了」→「现在补全档案」两段弹窗按钮与顺序**；角色列表收敛为单个 `keyword` 搜索列，其余非搜索列全部 `search:false`；新建/编辑账号接 loading 与字段错误回填 |
| 客户表单 | 所在地改为单个可见 `<Form.Item name="region" label="所在地">` + `LocationCascader showSearch`（同时修复 `LocationCascader` 吞掉清空事件的问题：底层清空传 `undefined, undefined` 时归一回传 `[]`，清空后同样保留门牌后缀）（删除外部 state、effect 和 4 个隐藏 Input），校验至少省/市两级并直接显示在级联下方；`mergeRegionIntoAddress` 只替换地址开头旧区域前缀、保留手填门牌；提交拆回后端四字段；税号 `onBlur` trim+大写、Zod `preprocess` 同样归一、提示改“选填（企业开票建议填写）”，列表 `keyword` 支持按税号搜索；字典指引改「系统 → 字典与参数」；去掉已下线流程文案；客户详情加「新建合同」按钮（按 `CONTRACT:CREATE` 权限显示），合同新建支持 `?customerId=` 预填（含客户名回显兜底与 ADMIN 负责人预填） |
| 合同与续签 | 新建接 loading、取消、字段错误回填、按返回 `status` 提示自动生效/草稿已保存，按钮文案改「保存合同」（同步 E2E `25`）；AI 应用客户时 ADMIN 继承客户负责人；编辑页合并附件总数 >5 拦截、已有 ≥5 隐藏追加控件并提示、否则 `max` 为剩余名额；合同信息首组两列；`ContractPrefillModal` 关闭统一 abort 轮询并清空 proposal/勾选/客户选择/错误/阶段，重开无残留；续签弹窗加提交 loading、源数据未加载禁确认、结束 > 开始校验、`serviceType` 与 `taxRate` 可编辑并随提交发出 |
| 开票与附件 | 新建接 loading/取消/字段错误、`occupiedAmount` 取真实合同占用、客户请求序号防快速切换竞态、加「填入剩余可开额度」与「开票备注」；编辑接 loading/取消/字段错误、合并附件 >5 拦截、`invoiceNo` 改只读展示 + Tag（见 §15.2 契约差异）；发票详情财务开票弹窗加「实际开票日期」（默认今天、禁未来日，ISO 提交）与按类型的发票号前端校验（电子票 `^\d{20}$`）；已开票正额发票有 `PAYMENT:CREATE` 权限时显示「登记回款」直达按钮；`getContract` 返回真实 `occupiedAmount` |
| 回款新建与详情 | 新建发票请求 `pageSize=100&status=ISSUED`（修 `pageSize` 超上限 400 导致下拉永远空）并排除负额票；`selectedContractId` 驱动 `params` 与 disabled、去掉 `presetContract` 劫持、切合同清旧票与上次自动金额；选项显示票面与剩余未回、剩余 ≤0 禁用、选发票自动填剩余未回（`lastAutoAmountRef` 追踪手改）；URL 只有 `?invoiceId=` 时反查 `contractId`；`force` 补录 `bankRefNo` 条件必填、成功提示区分「已确认入账」与「已登记（计划中）」、到账日禁未来、去废弃 `addonAfter`、SubmitBar loading 与字段回填。详情页 3 个静态 `Modal.confirm` + refs 合并为受控 `<Modal>` + `<Form>`：预填 `bankRefNo`、银行流水号条件必填、退回/退款原因必填 ≤500、`confirmLoading`、**仅成功才关窗失败保留输入** |
| `-PLANNED` 计划收尾 | 新增 `lib/invoice/amounts.ts#computeRemainingPayableAmount` 与后端批量 `loadPaymentOccupiedByInvoice`：详情与列表返回 `remainingPayableAmount`（票面 − 已确认/已对账 − 手工 PLANNED，下限 0）；新增 `server/services/payment/planned-sync.ts` 在 `paymentAction.confirm` 与对账 `writebackPaymentOnMatch`（原状态为 `PLANNED` 时）同事务重算第一条系统 `-PLANNED` 目标金额，部分减额、归零置 `CANCELLED` 并写审计 |
| 附件删除与快照 | `softDeleteAttachment` 同步清理 `Invoice.attachments` JSON 快照（新增 `removeAttachmentFromInvoiceSnapshot`），消除“删后仍在、保存报已删 ID、再删 404”死锁；补单测与真实 PG 端到端删后保存用例 |
| 员工档案 | 新建纯模块 `lib/employee/profile-form.ts`（兼容双层 `data.data` 响应解析、按切片显式 key 做 `undefined` 不动 / 非空变空发 `null` 差量清空、日期 ISO 化、证件/卡号归一、头像按基线解绑、证书空上传列表显式 `attachmentId:null`、技能默认 `INTERMEDIATE`）；Zod `""→undefined`、`null` 清空语义 + 教育/工作/证书日期顺序 `.refine`；service 7 个档案日期支持 `null` 落库清空；`ProfileWizard` 每次保存（含覆盖）更新 `baselineRef`、字段基线与 `profileId`，头像/证书走共享上传包装并处理 `onError`，去重复 STEPS Tag、技能默认中级、`allowCopy`；紧急联系人提示改为「建议至少填写 1 位」（不强加产品未定的硬必填） |
| 对账中心 | 导入负数拒绝（不 `Math.abs`）、严格小数（拒 `100abc`/0/超 2 位小数）、真实日历日期校验（拒 2/30 自动进位、支持带时间字符串）、粘贴路径也限 5000 行；导入返回新增 `skipped`/`skippedRows`，`failed` 只计真实错误且 `总数 = 新增 + 跳过 + 失败`，错误与跳过都带真实 Excel 行号、解析器消息去重「第 N 行」前缀；前端部分失败/全失败保留弹窗、原文与文件，提供失败行预览、复制全部失败原因与完整 CSV 下载；自动匹配按 `action` 给真实提示；`AUTO_MATCHED` 列表行与 Drawer 都有「确认匹配」；Drawer 接入远程搜索回款调 `manual-match`；取消匹配/忽略二次确认（含 `CONFIRMED_MATCHED` 取消入口一致），`IGNORED` 可恢复；非财务隐藏导入/批量匹配写入口；差异列表默认 `OPEN`、加状态/严重度筛选、分页、关联回款与流水链接、处理说明回显与网络异常 catch；`matchActionSchema` 对 `confirm-match`/`manual-match` 强制要求 `paymentId`（不再抛裸 Error 变 500） |
| 字典、参数、公告、角色搜索 | 字典新增/编辑抽屉统一 `handleClose` reset、父级停用项禁用标注、`sort` `precision={0}`、code 自动大写、catch 只忽略 `errorFields` 且网络/HTTP 错误必提示；参数 number 清空存 `null`（`value` 传 `null` 显示空）+ `status=error` 提示，本组保存按钮统一跑 `spec.schema.safeParse` 与 `daysList` 校验，跨字段规则抽成 `getConfigCrossFieldError` 前后端共用（服务端文案与 `ApiError` 不变）并只在涉及预算键的组拦截；公告止期 `endOf('day')` 提交、起止合并校验（Zod `superRefine` + service 按库中旧值合并兜底）、网络失败保留弹窗、发布按权限点、改/删叠加“发布人或 ADMIN”、已读名单入口按后端允许范围显示；角色列表假搜索一并清理 |

### 15.2 与初版提案有意不同的决策（后续维护不要误改回）

1. **发票编辑页改号采用“只读展示”，不放开 `updateInvoice` 改号。** 初版提案给了两个选项，复核发现 `tests/api/invoice-update-guard.test.ts` 明确锁定 `updateInvoice` 丢弃 `invoiceNo` 是**刻意不可变契约**。最终保留服务端 guard，只修掉前端“可编辑但提交丢弃”的假交互：编辑页只读展示号码与状态 Tag，提示由财务在「确认开票」弹窗填写或更正（财务开票弹窗已支持更正并带查重/20 位电子票校验）。
2. **不恢复“订阅设置 / 订阅偏好”UI。** 复核 `tests/e2e/01-admin-full-flow.spec.ts` 确认“订阅”按钮数量为 0 是 v0.25.15 刻意简化的验收断言。后端 `preferences` API 原样保留，UI 不加回（§6.4 与路线图中相关句子已加注作废说明）。
3. **“忘记密码”采用复制说明给管理员，而非“站内信通知管理员”方案 A。** 站内信方案需要管理员实时看消息中心，且当前账号已经登不进系统；直接生成可复制的申请文本（含工号与选填联系方式）让用户通过已有的企业微信/钉钉/电话发送给管理员，零后端投递依赖、零垃圾 token 记录、用户能立刻看到“已复制/下一步做什么”。旧的 token 申请/确认后端 API 保留兼容并补齐安全收尾（sessionVersion 踢会话、作废同账号其它未用 token）。
4. **紧急联系人保持“建议至少 1 位”而非硬拦截。** 现有员工（含非全日制/外部专家档案）可能确无紧急联系人数据，且原 E2E `14` 存在不填紧急联系人的编辑路径，故只做提示文案、不在 Zod 加产品未拍板的硬规则。

### 15.3 留待后续拍板或单独排期的项（本轮有意未做）

- **DB schema 迁移类（Wave 2）**：
  - `Invoice.invoiceNo` 草稿期可空（`DROP NOT NULL`）或拆独立 `applyNo` 申请编号：需迁移 + 排查 PDF/导出/回款展示对 `null` 的处理。当前新建仍要求填申请登记号（手工录入，唯一），正式号在 `issue` 环节确认。
  - 合同“缺客户/缺金额也能跨设备存草稿”的核心列可空迁移：牵涉报表、权限与 R-04 发布校验，需业务确认是否确需跨设备半成品草稿（单机中断恢复可优先做会话草稿，无需改列）。
  - 附件双写治理：长期把展示与 `checkPublishable` 真源统一到 `Attachment` 表（`deletedAt IS NULL`），JSON 快照退化为派生缓存或退役；本轮已先对称清理发票快照止血。
  - 档案子表按 `id` 差量 update/create/delete 替代全删全插（保护子表记录 ID 与引用连续性）。
- **需产品/设计拍板的功能项**：
  - 自定义角色创建（当前 `createRole` 刻意 403、页面明示未开放）与角色权限矩阵行预设/权限 diff 确认/受影响人数预览。
  - 多联系人 `ContactPerson` 子表（当前单主联系人模型）。
  - 脏值离开确认（`beforeunload` + SPA 路由拦截）与长表单 `sessionStorage` 草稿恢复（涉及误拦截正常跳转的取舍，需统一交互方案后全模块铺开，而非零散加）。
  - 消息中心 Tab 受控同步 URL（`?tab=` 双向 `router.replace`）、个人消息类型/关键词筛选（后端列表 `where` 需配套补类型与关键词）。
  - 对账导入升级为 `DictImportModal` 式**两步预览**（本地先解析分类新增/重复/支出/错误，确认后再写库）与金额不一致匹配前的醒目确认；本轮已先修掉负数取绝对值、统计错账、丢原文与错误截断。
  - AI 预填入口移到附件上传区原位（当前保留页头按钮，已修状态残留与负责人联动）。
  - 新建账号合并单弹窗“再建一个”、重置密码一键随机生成按钮、档案详情按分组单开抽屉免穿 5 步（Wave 1 剩余效率项，均零迁移可做）。

### 15.4 自动化验证记录

验证环境：本地 Docker PostgreSQL 16 隔离库 `qt_biz_ci_test`（绝不写 dev 库 `/qt_biz`），MinIO 本地容器；Playwright 使用系统 Chrome（`--project=chromium`），E2E 父进程与自动拉起的 dev server 均注入 `DATABASE_URL` 指向 `/qt_biz_ci_test` 并核对进程环境与 `pg_stat_activity` 连接数确认隔离。

- `npm run typecheck`：PASS（0 error）；`npm run lint`：PASS（0 error / 0 warning）。
- 隔离库全量 `npm test`：PASS，**243 个测试文件、1926 个用例全部通过（0 failed）**，Vitest `Duration 58.09s`（较基线 234 文件 / 1889 用例净增 9 文件 / 37 用例；新增真实 PG 测试文件 `tests/api/auth-password-flow.test.ts` 与 `tests/api/planned-payment-and-snapshot.test.ts`，扩展 `tests/api/reconciliation.test.ts` 与多组纯函数单测，并核对 `current_database()`）。
- CI 同款生产构建冒烟 `SKIP_ENV_VALIDATION=1 npm run build`：PASS（Turbopack 编译 8.3s，140/140 静态页生成，路由含 `/change-password` 与 `/api/auth/password-change`）。
- Playwright chromium（系统 Chrome，`--project=chromium`）15 个相关 E2E 文件**合并单次运行**：**66 passed、6 skipped、0 failed（2.8 min）**；6 个 skip 全部为 `responsive.spec.ts` 中原有的移动端视口条件 `test.skip`。本机未跑 `ipad-portrait` / `iphone-13` 全量 E2E 项目。
- 定制真实 Chrome 浏览器场景 **9/9 通过**（独立 3100 端口 dev server 连 `/qt_biz_ci_test`，全部清理后退出）：忘记密码生成复制文本且 `password-reset/request` 请求数为 0；强制改密 UI 登录→`/change-password`→`/dashboard` 重定向回改密页→业务 API 403→错误当前密码提示→改密成功回 `/login?passwordChanged=1`→新密码登录进工作台→再访问改密页回工作台；新建员工角色 `SALES` / `管理员` 搜索、ADMIN 禁选禁用、两段弹窗与工号小写归一且无静态 `Modal.info` 告警；角色列表单 keyword 搜索且不带 `code/name` 参数；SPA 直达工作台→全局搜索进客户详情→返回回工作台；客户列表连续两次全局搜索下钻输入框与 API `keyword` 查询均同步；客户级联 `showSearch` 改选宁波市保留门牌后缀、清空地区显示字段错误且 0 POST（此场景在实测中抓出并修复了 `LocationCascader` 吞清空事件的原生缺陷）；回款确认预填 `bankRefNo`、模拟 409 后弹窗与输入保留、清空流水号前端拦截不发请求；参数面板清空数字保持空值且禁保存、`BLOCK` 预算跨字段即时拦截、全程 0 次 `PUT /api/system/config`。
- 数据清理核对：自定义脚本临时用户（`forcepw` / `bform` 前缀）与临时客户残留均为 **0**，开发库 `/qt_biz` 无任何测试客户/账号写入（隔离库仅有的 2 个 `e2e14` 软删用户系 E2E `14.5` 用例按设计自行软删并验证隐藏的 fixture）。
