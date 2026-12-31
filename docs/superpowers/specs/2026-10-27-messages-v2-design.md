# 消息中心 v2 设计文档

> **历史快照**：本文是撰写当时的设计稿/探索记录，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> 最近同步：2026-12-31（v0.31.0 通知中心展示层与实时状态流重构，保留 v0.25.15 产品收敛契约）
> 目标版本：v0.31.0
> 状态：已实施

本文档取代 v0.5.x 以来消息中心的散点设计，统一描述重做后的数据模型、API、UI、实时通道与 i18n。已有的 v0.5.x ~ v0.21.14 演进路径保留在 `CHANGELOG.md` 与 `docs/architecture/DESIGN-v3.md` 中。

## 0. 设计动机

当前消息中心在功能上「够用」，但暴露以下痛点：

1. **筛选弱**：仅 `unread=true|false`，无类型 / 关键词 / 日期筛选。
2. **批量操作缺失**：无法按类型/筛选条件批量已读或删除。
3. **抽屉 UX 粗糙**：手动分页、无 skeleton、消息数据靠「kick → 重拉」二次浪费。
4. **运营不可见**：管理员无法按类型 / 接收人统计未读分布。
5. **事件总线与渲染耦合**：20+ 业务类型 inline 在 `bus.ts` 的 `switch` 里，新类型改动 4 处。
6. **用户无偏好控制**：所有用户都接收 owner/admin 默认路由，无 opt-out。
7. **归档页简陋**：仅 month + receiverUserId，无类型/搜索。

## 1. 数据模型

### 1.1 既有模型保留

- `Message`、`MessageArchive` 不动；继续走 `entityKey` + `@@unique([entityKey, receiverUserId])` 行级去重。
- 归档任务 `runMessageArchive`（90 天阈值）保留；新增 `MESSAGE_ARCHIVE_AFTER_DAYS` 已生效。

### 1.2 新增 `MessagePreference`

```prisma
model MessagePreference {
  userId    String
  type      MessageType
  enabled   Boolean      @default(true)
  createdAt DateTime     @default(now()) @db.Timestamptz(6)
  updatedAt DateTime     @updatedAt @db.Timestamptz(6)

  user      User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([userId, type])
  @@index([userId])
}
```

- **不存在即视为 `enabled=true`**：`bus.emit` 通过 `getDisabledTypes(userIds)` 过滤 receivers，避免给每个用户写 23 行默认记录。
- **Cascade 删除**：用户删除时偏好同步清理（与 User 级联一致）。
- **GRANT**：末尾追加 `GRANT ALL ON TABLE "MessagePreference" TO qt_app;`（沿用既有约定）。

## 2. 事件类型分组（前端消费）

`MessageType` 业务属性差异大，按域分组便于 UI 渲染和运营统计：

| 类别 (category) | 包含的 MessageType | 业务模块 |
|---|---|---|
| `contract` | CONTRACT_*、RISK_LEVEL_UP、CONTRACT_RENEWAL_REMIND、LINKAGE_* | 合同 |
| `finance` | INVOICE_*、PAYMENT_RECEIVED | 财务（开票/回款） |
| `reconciliation` | RECONCILIATION_* | 对账中心 |
| `certificate` | CERTIFICATE_EXPIRING | 员工证书 |
| `system` | 保留（未来系统类消息） | 系统 |
| `unknown` | CUSTOMER_STATUS_*（已下线） | 历史归档 |

分组定义在 `lib/message/categories.ts`，前后端共用同一份映射。

## 3. API 设计

### 3.1 既有路由（保持兼容 + 增强）

| Method | Path | 改动 |
|---|---|---|
| `GET` | `/api/messages` | 改为 cursor-based；新增 `types`、`categories`、`q`、`from`、`to`；返回 `nextCursor` |
| `GET` | `/api/messages/unread-count` | **保持**（dashboard shell 仍用） |
| `GET` | `/api/messages/unread-summary` | **新增**：按 category 分组返回 `{ category: count }[]` |
| `PATCH` | `/api/messages/[id]` | 保持 |
| `DELETE` | `/api/messages/[id]` | 保持 |
| `POST` | `/api/messages/mark-all-read` | body 增加 `{ types?, categories?, q?, from?, to? }` 限定范围 |
| `POST` | `/api/messages/read/clear` | 同上，限定范围 |
| `POST` | `/api/messages/batch` | **新增**：body `{ ids: string[], action: 'markRead' \| 'delete' }` |
| `GET` | `/api/messages/preferences` | **新增** |
| `PUT` | `/api/messages/preferences` | **新增** body `{ preferences: { type, enabled }[] }` |
| `GET` | `/api/messages/stream` | 升级：`kick` 之外支持 `message:new` 事件携带完整 row |
| `GET` | `/api/admin/messages-archive` | 增强 `types` / `q` / `receiverUserId` 三种过滤 |

### 3.2 Cursor 协议

```
GET /api/messages?cursor=&pageSize=20
GET /api/messages?cursor=<nextCursor>&pageSize=20
```

- **显式游标模式**：URL 包含 `cursor` 参数即进入游标模式（路由传递 `cursorMode: url.searchParams.has("cursor")`）。第一页传 `?cursor=`（空串，`z.string().max(200)` 允许空串），返回 `nextCursor`；后续页传上一次返回的非空 `nextCursor`，直到 `nextCursor === null`。
- **兼容页码模式**：不带 `cursor` 参数时仍按 `page`/`pageSize` 走 offset 分页并返回 `total`（`cursorMode: false`），不会把第 1 页误当成无 `nextCursor` 的游标尾页。
- 服务端按 `createdAt desc + id desc` 排序，cursor = base64(`{createdAt, id}`)，前端只关心「下一页有没有」，不解析 cursor 内容。

### 3.3 实时通道协议

`text/event-stream`，事件名：

- `ready` — 连接建立（已有）
- `kick` — 让前端重拉（已有，保留兜底）
- `message:new` — 新消息到达，data = `{ id, type, title, content, link, createdAt, receiverUserId }`
- `:keepalive` — 25s 心跳

`message:new` 与 `kick` 行为差异：
- 旧：kick → 前端 mutate SWR 重拉 unread-count；列表页要重拉整个表格。
- 新：message:new → 前端直接 prepend 到列表顶部、unread badge +1，**不再走 fetch**。`kick` 仍作为兜底保留（多 tab / 网络抖动）。

## 4. 服务层拆分

```
server/services/message.ts                # 列表/已读/删除/清空 (重构)
server/services/message-preference.ts     # 订阅偏好 (新增)
server/services/message-archive.ts        # 归档查询 (从 message.ts 抽出)
server/services/message-batch.ts          # 批量操作 (新增)
server/events/bus.ts                      # 事件总线 (不变,emit 时过滤退订)
server/events/builder-registry.ts         # 类型 → 渲染函数 映射 (新增,把 20+ case 拆出去)
server/notifications/hub.ts               # SSE hub (支持 message:new)
```

## 5. UI 设计

### 5.1 `/messages` 页面（v0.31.0 重构）

当前用户界面只保留 **全部 / 未读 / 已读 / 公告** 四个页签：

- **组件与状态分层**：`page.tsx` 为 Server Component + `<Suspense>` 薄壳；`_components/messages-center.tsx` 负责 URL 页签、分页与面板状态；共享展示组件 `components/message/message-item.tsx` 同时服务页面与抽屉（不再用 `ProTable` 同时传 `dataSource` 与 `request`，也不再有移动端横向滚动表格）。
- **URL 页签同步**：默认「全部」为 `/messages`（不强行补 `?tab=all`，保持底部导航精确 URL 契约），其余为 `/messages?tab=unread|read|announcements`；`router.push` 支持前进/后退与刷新保持页签；`archive|recycle|未知值` 回退「全部」。
- **受控页签与 popstate 兜底**：页签以本地受控 state 驱动（点击立即响应），随 `searchParams` 变化同步，并监听原生 `popstate` 直接读 `window.location.search` 对齐（兼容 WebKit `pushState` 历史页后退时地址栏与 router `searchParams` 更新时序差异）。
- **请求与乐观缓存**：`lib/client/message-api.ts` 统一处理 HTTP/JSON/业务 `code` 错误（`ApiRequestError` 携带 `status/errorCode/details`）与请求参数三态；`lib/client/use-message-list.ts` 用精确 SWR key 读取缓存（切换筛选不串显上一页签旧行），订阅 `lib/message/cache.ts` 事件总线做本地缓存归并。
- **已读一致性**：`useMessageActions` 乐观更新未读红点与所有挂载列表缓存，跨组件共享进行中请求（同一消息并发点击只发一次 PATCH、只扣一次未读）。打开业务链接立即乐观标已读且不阻塞 Next `<Link>` 跳转（真实 `<a>` 保留新标签/键盘能力），失败自动 `refreshUnread` + 重拉对账；未读视图单条已读移除该行并扣减 `total`，「全部已读」清空未读视图并广播重拉以补齐已读视图。
- **首次失败与刷新失败区分**：无数据时显示骨架屏或带「重试」的错误态；已有数据刷新失败时保留旧列表并显示警告 Alert，不伪装成空列表。
- **全局单次 SSE 协调**：`DashboardShell` 调用一次 `useMessageRealtime`（替代页面与抽屉各自订阅造成双倍重拉）。`use-message-stream` 入口用 `MessageStreamDeduper`（60s TTL、容量上限 500）去重 `message:new`，并防御性归一化 `readAt/content/link`。`message:new` 乐观 `+1` 后合并一批做一次尾部未读/列表对账；`kick`（事务内 emit 与 5s 调度器均走此通道）刷新未读并对可见页做带去重窗口的列表重拉，页面隐藏时不重拉列表。抽屉关闭时 SWR key 为 `null` 不发请求，抽屉重开拉取首页。
- **Hub 跨 HMR 运行时修复**：原实现 `scheduler.ts` 把 interval 放 `globalThis` 跨热更新保留，而 `hub.ts` 的 `subscribers` Map 与 `pendingKickUsers` Set 只是模块级变量——HMR 重求值后新订阅进新 Map，旧定时器仍向旧 Map 的僵尸连接推 kick（客户端只收到 `ready` 再收不到 `kick`）。改为 `globalThis.__qt_notification_hub_runtime` 统一持有两张表与最新 `broadcastKickAllNow` 指针，导出的 `broadcastKickAll()` 经共享指针转发到最新实现，旧定时器也能推给最新活跃连接；`notifications-hmr.test.ts` 用 `vi.resetModules()` 模拟热更新回归锁定。
- **URL 参数之外**：公告页签保留阅读与按权限点的管理能力；`AnnouncementTab` 使用 SWR + 标准 `Pagination`，表单按 `editingItem` 初始化（移除 Modal 内嵌 `FormCard` 与两列半宽孤行），支持单边生效日期回填与 `effectiveFrom/effectiveTo → effectiveRange` 后端错误字段映射；已读名单显示进度与分页列表并处理加载错误。公告详情返回链接直达 `/messages?tab=announcements`。
- **公告未读与铃铛未读口径**：公告按 `AnnouncementRead` 在详情页打开时回执，红点显示在公告标题旁；顶栏铃铛与消息未读页签只统计 `Message.readAt = null`。发布公告不会自动向每个接收人插入 `Message` 行，两者分开统计。
- **公告详情与回执幂等修复**：详情 RSC 原先 `const { Paragraph, Text } = Typography` 解构 antd 客户端引用代理得到 `undefined`，客户端渲染整页崩溃（`Element type is invalid`）导致详情与已读回执不可用；改为原生语义 HTML + 根级直引 `Tag/Button`，标题直接用公告标题并直连返回公告 Tab。回执服务由 `update: {}` 的 `upsert`（实测 StrictMode 双请求并发撞唯一索引返回 422）改为 `createMany({ skipDuplicates: true })` + `findUniqueOrThrow`（原子 `ON CONFLICT DO NOTHING` 保留首次 `readAt`），前端 `AnnouncementReadReporter` 加会话内已上报集合并在失败时释放重试。带图标按钮统一补显式 `aria-label`（避免 antd 图标 `aria-label="plus"` 混入按钮可访问名）与两汉字按钮自动插空格导致的名称不一致；`Drawer` 弃用的 `width/height` 改用 `size`。
- 不再展示分类/关键词/日期筛选、批量操作、订阅设置、清空已读、归档/回收站和重复置顶公告卡片。
- 上述低频 API 仍为兼容保留，不因 UI 移除而删除。

### 5.2 Dashboard 抽屉

- 独立组件 `components/layout/notification-drawer.tsx`：`useSWRInfinite` 按 `nextCursor` 游标加载（每页 20，`mergeMessagePages` 二次按 id 去重防页边界重叠），`persistSize` 保留已展开页数且 `revalidateAll: false` 避免每次 kick 全量重拉所有已加载页。
- 单一消息列表与 `/messages` 共用 `MessageItem`（compact 变体），展示未读圆点、类型、相对时间、标题与摘要；保留加载骨架、首次错误重试、刷新失败保留旧数据、加载更多。
- 顶部保留刷新与「全部标记已读」（无未读禁用，手机端为带 `aria-label` 的图标按钮），底部固定栏显示未读数与「查看全部消息 →」链接；不展示置顶公告摘要、清空已读、归档和回收站入口。
- 点击标题/箭头：乐观标已读后立即关闭抽屉并交给原生 Link 跳转（不先 `await PATCH` 卡住导航）；`Cmd/Ctrl/Shift/Alt` 点击在新标签打开时不关抽屉。未读无链接消息也有显式可聚焦的「标记已读」按钮。路径变化自动关闭抽屉；桌面右侧 440px，移动端底部 `85vh` 全宽。

### 5.3 偏好设置

- 用户侧订阅设置入口已移除，`GET/PUT /api/messages/preferences` 与 `MessagePreference` 数据模型继续保留。
- `bus.emit` 仍尊重既有退订记录；历史消息保留，后端行为不随本次 UI 简化改变。

## 6. i18n 策略

- 文案 key 命名：`messages.<area>.<thing>`，例如 `messages.tab.unread`、`messages.action.markRead`。
- `bus.ts` 渲染的 title/content **仍存为渲染后字符串**（避免每次读 Message 都跑 i18n）：这是历史现状，重做不动这块。
- 所有 UI 控件（按钮、占位、确认弹窗）走 `useT()`。

## 7. 权限与审计

- `MESSAGE.READ` 既有权限矩阵保留（所有非只读角色都应有）。
- `MESSAGE.UPDATE` 包含：标记已读、批量已读、清空已读、改订阅偏好。
- `MESSAGE.DELETE` 包含：单条删除、批量删除。
- 审计事件：
  - `MESSAGE_MARK_READ`（单条）
  - `MESSAGE_MARK_ALL_READ`（既有）
  - `MESSAGE_CLEAR_READ`（既有）
  - `MESSAGE_DELETE`（既有）
  - `MESSAGE_BATCH_READ`（新增）
  - `MESSAGE_BATCH_DELETE`（新增）
  - `MESSAGE_PREFERENCE_UPDATE`（新增，entityId=userId，after = 新偏好 map）

## 8. 迁移与部署

- 新增 `MessagePreference` 表迁移 `20260903_message_preference`，末尾追加 `GRANT ALL ON TABLE "MessagePreference" TO qt_app;`。
- 不改 `MessageType` enum（保持 0 迁移负担）。
- 部署顺序：常规 prisma migrate deploy + release:publish。

## 9. 兼容性

- `GET /api/messages` 老的 `unread=true|false` + 翻页参数继续可用；客户端只解析 `list/total`，新增字段 `nextCursor` 不影响。
- `POST /api/messages/mark-all-read` body 为空时与旧行为一致（全部已读），新字段为可选。
- `POST /api/messages/read/clear` 同样兼容。

## 10. 不在本期范围

- 消息模板 i18n 化（继续硬编码中文）
- Redis pub/sub 跨实例推送
- 已读漏斗埋点
- 通知中心移动端原生推送（iOS/Android）
- 邮件 / 企微通道（已下线，保持）
