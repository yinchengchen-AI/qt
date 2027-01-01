# 前端与 UI 实现规范

> 最近核对：2026-12-31（代码基线 v0.31.1）。本文取代早期的《设计系统落地报告》（原 `design-system-alignment.md`）。项目当前采用 **Ant Design 6 默认视觉 + 少量全局 CSS 语义变量 + 统一页面组件**，不是另起一套自定义色板主题。

## 1. 技术栈、Provider 顺序与主题现状

- 依赖：Next.js `16.2.12`（App Router/RSC）、React `19.2.7`、antd `6.4.3`、`@ant-design/pro-components` `3.1.12-0`、`@ant-design/icons` `^5.6.1`（注意主版本是 5，不是旧设计稿写的 6）、`@ant-design/charts` `2.6.7`、`@ant-design/nextjs-registry` `1.3.0`。图标统一用 **`@ant-design/icons`**，不要为单个页面引入另一套图标库。
- 根布局 `app/layout.tsx` 包裹顺序固定：`<AntdRegistry><ConfigProvider locale={zhCN}><AntdApp><Providers>...`。`ConfigProvider` **当前只传 `locale={zhCN}`，没有自定义 `token.colorPrimary` 覆盖**，主色就是 antd 默认蓝（代码里常见 `#1677ff`）。
- 根 `metadata`：`lang="zh-CN"`；viewport 设 `width=device-width, initialScale=1, viewportFit=cover` 与 `themeColor: "#0A1C33"`，**不设 `maximumScale`** 以保留用户双指缩放可访问性。
- 组件内需要主色/成功色/边框/字体色时优先 `theme.useToken()`（`token.colorPrimary`、`token.colorSuccessActive` 等）或既有 CSS 变量，避免在业务页散落硬编码蓝色/灰色新色值。

## 2. 全局 CSS 与语义 token（`app/globals.css`）

`app/globals.css` 负责 reset 后的基础样式、页面级横向滚动锁（`html, body { overflow-x: hidden }`，宽表格在自身容器内横滑）、细滚动条、安全区工具类和少量动画/token。跨组件优先复用下列 `:root` 变量：

| 变量 | 值 / 用途 |
|---|---|
| `--qt-bg` / `--qt-bg-subtle` / `--qt-bg-split` | `#ffffff` / `#fafafa` / `#f0f0f0`：容器白底、浅灰提示底、分割线/中性块 |
| `--qt-bg-error` / `--qt-bg-error-text` | `#fff2f0` / `#cf1322`：错误/危险提示底与文字（由 `ErrorBox` 使用） |
| `--qt-bg-info` / `--qt-bg-info-text` / `--qt-bg-info-line` | `#e6f4ff` / `#003eb3` / `#91caff`：信息提示盒（由 `InfoBox` 使用） |
| `--qt-text-muted` / `--qt-text-hint` / `--qt-text-faint` / `--qt-text-disabled` | 主说明灰阶（0.65 黑 / `#666` / `#999` / `#bfbfbf`） |
| `--qt-border` / `--qt-border-soft` / `--qt-border-medium` | 边框/分割线（浅透明黑、`#f0f0f0`、`#d9d9d9`） |
| `--qt-success` / `--qt-processing` / `--qt-warning` / `--qt-danger` | `#52c41a` / `#1677ff` / `#faad14` / `#ff4d4f`：非 React 上下文 CSS 状态色；在 React 组件内能用 token 时优先 token |

其他全局约定：

- **安全区**：`.pt-safe/.pb-safe/.pl-safe/.pr-safe/.mt-safe/.mb-safe/.ml-safe/.mr-safe` 使用 `env(safe-area-inset-*)`，浮动底栏、吸顶栏与手机抽屉要注意 home indicator。
- **动画**：`.app-anim-in`（220ms 淡入微上移）与 `.app-stagger`（子项错峰出现）；`@media (prefers-reduced-motion: reduce)` 会把动画/过渡时间压到 0.001ms。新增长动画必须遵守 reduced-motion，不要加无限闪烁/装饰光斑。
- **键盘焦点**：`:focus-visible` 有 2px `#1677ff` 外描边，不要用 `outline: none` 把它抹掉（鼠标/触屏点击不触发焦点环，键盘 Tab 可见）。
- **触屏菜单与按钮尺寸**：`DashboardShell` 按断点在 `body` 上加 `.qt-touch`，手机菜单项不用 hover 悬停展开。`<768px` 下 `.qt-touch` 的普通按钮最小高 36px、`btn-lg` 最小 40px，`lg` 输入框/Select 最小高 40px。

## 3. 响应式断点（`useResponsive`）

统一用 `lib/client/use-breakpoint.ts` 的 `useResponsive()`（SSR 安全薄包装 antd `Grid.useBreakpoint()`）：

| 返回值 | 含义 | SSR / 水合前初值 |
|---|---|---|
| `bp` | 原始断点对象（水合后为对象，SSR 为 `null`） | `null` |
| `sm` / `md` / `lg` | 屏宽 `>=576` / `>=768` / `>=992` | 全部 `false` |
| `isMobile` | 屏宽 **`<768px`**（手机窄屏；iPad 竖屏 768+ 不算 `isMobile`） | `false`（SSR 与首屏走保守桌面结构，水合后切换避免 hydration mismatch） |
| `isPhone` | 屏宽 **`<576px`**（手机端隐藏副标题/返回文字、简化布局的常用判断） | `false` |

注意：

- 因为水合前 `isMobile=false`，**不要在 SSR 首屏结构依赖 `isMobile` 决定关键表单字段是否存在**（否则水合切换会导致输入丢失）；它适合调整 padding、抽屉方向、列宽、是否显示次要按钮。`Page` 等纯展示容器已按此模式处理。
- 既有 iPad 项目测试视口为 `820×1180`（`isMobile=false`），iPhone 13 视口为 `390×844`（`isMobile=true, isPhone=true`）。做窄平板体验时不要只测 768 整边界，也实测 820。

## 4. 页面骨架与共享组件（优先复用，不要每页重画）

通用组件位于 `components/ui/`，业务删除、表单分段、文件上传位于各自目录：

| 组件 | 位置与用途 | 关键 props / 行为 |
|---|---|---|
| `Page` | `components/ui/page.tsx` 页面容器 | `compact`（减少上下内边距）、`centered`（垂直居中，适合错误/404）、`className`。桌面最大宽 `1472px` 居中，默认 padding `24px 24px 32px`（compact `16px 24px`）；移动 `<768` 不限制最大宽，默认 `16px 12px 24px` |
| `PageHeader` | 页面标题/返回/面包屑/右侧动作 | `title`、`subtitle`、`back`（`true` / 字符串 / `onClick` 函数）、`actions`、`meta`、`breadcrumb: {label, href?}[]`、`level: 'page'|'section'`。手机端 actions 折到标题下一行，`isPhone` 隐藏长副标题和返回文字只留图标。返回逻辑优先 `useGoBack(fallbackUrl)`（`lib/client/navigation.ts`） |
| `FormSection` / `FormGrid` / `FormCard` / `SubmitBar` | `components/form/FormSection.tsx` | `FormSection({ title, description?, icon?, gap=24 })` 轻量分段（左侧 3px 色条 + H5，无厚边框卡套卡）；`FormGrid({ columns=1|2|3, gap=16 })` 窄屏自动堆叠；`FormCard({ headerHint })` 表单外壳；长表单底部提交区用 `SubmitBar` |
| `StatGrid` | KPI 网格（工作台、统计、详情常用） | `items: StatItem[]`（`label/value/prefix/suffix/description/delta/icon/tooltip/progress`），`columns: 2\|3\|4\|5\|6`（默认 4），`mobileColumns: 1\|2`（默认 1），`loading`。口径复杂时在 `tooltip` 写清楚时间范围/状态过滤/权限范围 |
| `StatusTag` | 状态胶囊 | `<StatusTag status={row.status} domain="contract"\|"invoice"\|"payment"\|"message" />`，颜色与中文 label 统一查 `lib/shared/status.ts#formatStatus`；不要每页自己写一份状态颜色 switch |
| `CurrencyCell` / `PercentCell` / `DateCell` / `DateTimeCell` | 表格单元格格式化 | 空值统一显示 `-`；金额用 tabular numbers（`fontFeatureSettings: '"tnum"'`）与 `formatCurrency`；日期用 `lib/shared/format.ts` |
| `EmptyState` | 加载/错误/空态三合一 | `loading`、`error={{ message, onRetry? }}`、`empty`、可选 `icon/title/description/action`、`height: 'small'(160)\|'default'(240)\|'tall'(320)\|number`。刷新失败但有旧数据时优先在上方放 Alert 保留旧列表，不要把整页换成空白错误屏 |
| `ErrorBox` / `InfoBox` / `HintBox` | `components/ui/callout.tsx` | 语义提示盒：`title?`、`action?`（如“重试”按钮）、`compact?`、`className/style`。`ErrorBox` 自带 `role="alert"`；用于权限说明、区间上下文和接口失败提示，不替代 `EmptyState` |
| `DetailPageSkeleton` / `FormPageSkeleton` | 详情/表单首屏骨架 | 首屏无数据加载时使用骨架，不显示无意义的全 0 KPI |
| `EntityDeleteButton` | `components/business/entity-delete-button.tsx` | 客户/合同等带预检的删除确认按钮，支持级联勾选（合同附件/草稿）与服务端错误回填；不要绕过预检自己发 DELETE |
| `LocationCascader` / `RemoteEntitySelect` / `AmountTaxFields` | `components/form/` | 地区级联、远程分页搜索实体下拉（带防抖和请求序号防乱序）、含税金额+税率联动输入。新表单优先组合这些既有组件 |
| `useDict` / `useDictLabelMap` | `lib/client/dict-client.ts` | 表单启用下拉用 `useDict`，历史 code→中文显示用 `useDictLabelMap`；停用保留选项用 `lib/shared/dict-options.ts` 的 helper，见 [字典维护说明](../ops/dictionary-maintenance.md) |

### 避免卡片套卡片与过度装饰

- 页面区块优先用无边框容器、`FormSection`、ProCard 分组或表格工具栏，不要把页面整个 section 做成浮起卡片再在卡里塞同样圆角边框的小卡。卡片用于单个重复项、模态框和确有边界的工具面板；圆角常规保持 `6px` 左右（与 antd token 一致），不无理由放大圆角。
- 保持工作工具界面安静、可扫描：不要加营销式大 Hero、装饰渐变球、无关插画或满屏一色系渐变。业务页面视觉重点是状态、金额、日期、动作与异常反馈。

## 5. RSC 与 Client Component 边界（踩过的真实坑）

- 默认先写 Server Component（鉴权、重定向、预取或薄壳），只有需要 state/effect/DOM 事件/浏览器 API 时才在子组件文件顶部加 `"use client"`。交互组件放页面就近 `_components/`。
- **真实事故教训（v0.31.0）**：在 Server Component 中写 `const { Paragraph, Text } = Typography` 会解构客户端模块代理拿到 `undefined`，渲染时报 `Element type is invalid` 整页崩溃。RSC 中优先用原生语义标签（`h1/p/div`）或直接根级引用可安全使用的组件；富交互文本一律放到 `"use client"` 文件里处理。
- `app/layout.tsx` 已经包了 `AntdRegistry` 和 `ConfigProvider`，页面不需要再包一层 AntdRegistry；不要在 RSC 文件里直接调用 `App.useApp()`（它只能在 client 组件内用）。

## 6. 数据请求、表单与错误处理

- **优先现有客户端封装**：列表用 `lib/client/use-list-request.ts`（注意 `KNOWN_KEYS` 反射与 URL query 同步约定），按钮/动作调用用 `lib/client/use-action-call.ts` 和 `lib/client/fetch-api.ts`，跨组件共享远端状态用 SWR（精确 key、共享进行中 Promise 防并发重复请求）。
- 不要写裸 `fetch` 后不检查业务 envelope `j.code`（HTTP 200 也可能包裹业务码，或 `fetch` 对 4xx/5xx 本身不 throw）。动作失败保留用户表单输入，展示服务端 `message`。
- **字段级错误回填**：接口返回 Zod `details: [{ path, message }]` 或业务字段错误时，用 `lib/client/form-error.ts` 的 `applyApiFormError` 映射回具体 `Form.Item`；映射关系特殊时在本地 normalize（参考公告 `effectiveFrom/effectiveTo` 映射到 `effectiveRange`），不要只在页面顶部弹一句看不懂的错误。
- **ProTable 数据源单一**：列表页正常用 `request` 返回 `{ data, total, success: true }`；若组件已经用 SWR/`dataSource` 驱动，就不要再同时传会互相覆盖的 `request` 分页结果（v0.31 消息页旧实现正是因为混用 `dataSource + request` 导致三套状态打架后改为统一 SWR 列表）。
- **表单校验**：前后端共享 `lib/validators/` Zod schema 的规则口径，但 UI 可以在提交前做更早友好的必填/日期顺序/上传完成态拦截（`lib/client/form-error.ts`、`lib/validators/upload.ts` 的 `uploadListReadyRule`）。后端 service 校验永远是最终防线。
- **金额与时间**：金额展示和比较用 `Decimal`/`lib/shared/money.ts` 与 `MONEY_TOLERANCE=0.01`；日期区间按东八区业务日理解，序列化传 ISO 或约定的 `YYYY-MM-DD`，不要靠浏览器本地时区字符串硬拼 UTC。

## 7. 上传、预览与导出组件约定

- 附件上传统一走 `lib/client/upload-client.ts`（返回 `/api/files/upload/<id>` 同源代理 URL）或项目封装的 `components/file/pro-form-upload-button.tsx` / `components/file/file-preview-modal.tsx`。组件内部 `beforeUpload` 用 `validateUploadFileMeta` 提前检查 MIME 与 20MiB 大小，表单提交用 `uploadListReadyRule` 拦截上传中/失败附件。
- 不要在浏览器直接 fetch MinIO `:9000` 地址；MinIO 只在内网，浏览器只访问同源 `/api/files/**`（保证 session cookie 与 CSP `connect-src 'self'` 生效）。
- PDF 预览在 blob/iframe 中使用（`next.config.mjs` CSP 已允许 `frame-src 'self' blob:`）；打印导出走 `lib/client/print-client.ts` 的 `openPrintWindow` 打开打印 HTML，由用户浏览器另存 PDF。

## 8. 无障碍（a11y）、键盘与中文文案细节

- **导航用真 `<Link>`**：可跳转的消息、表格编号、详情链接用 Next `<Link href>` 渲染成真实 `<a>`，支持键盘 Tab/Enter、浏览器右键新标签、预取；不要给普通 `<div>` 加 `onClick` 冒充链接（若必须可点非链接元素，补 `role="button" tabIndex={0}` 与 Enter/Space 处理）。
- **图标按钮必须有可读名称与 Tooltip**：纯图标按钮同时提供 `aria-label` 和 `Tooltip`（Tooltip title 描述动作），例如刷新、全部已读、标记已读、关闭、删除。带文字+图标的按钮在需要稳定可访问名时也显式传 `aria-label`。
- **中文按钮自动插空格问题**：antd 对两个汉字的按钮可能插入空格形成可访问名 `"发 布"` / `"取 消"`，E2E 和读屏定位会不稳定。新组件或测试关心精确可访问名时显式加 `aria-label="发布"`（参考通知中心 v0.31 处理）。
- **图标与文字排版**：不要用 `<button>` 包大段不可读文字，或把文字硬塞进过窄固定宽按钮。按钮组用 `<Space wrap>` 允许换行；长标题/客户名/URL 使用 `ellipsis` + Tooltip 或 `overflowWrap/wordBreak`（参考消息与公告面板），禁止遮挡相邻按钮。
- **弹窗与抽屉**：表单弹窗打开时聚焦合理首项，关闭清理临时状态；危险删除/红冲/退款确认按钮用 `danger` 并清楚说明后果。Drawer 在 antd 6 新代码优先用 `size`（如数字宽度或 `"large"`）替代已提示弃用的 `width/height` 写法（历史页面未统一改造的按局部风格兼容，别一次顺手全改无关文件）。
- **数字与表格**：金额右对齐、千分位、单位清晰；表格固定宽度或 `scroll={{ x: 'max-content' }}` 只在表内横滑；移动端不要强塞桌面多列宽表而不设容器滚动。

## 9. 固定布局尺寸与视觉稳定性

- 工具栏、分段选择器、图标按钮、分页器、徽章、抽屉头部按钮要有稳定最小尺寸，加载态切换文案（如“加载中…”、数字徽标变化）不能撑得工具栏乱跳。参考 `mobile-bottom-nav.tsx` 的固定底栏 + `env(safe-area-inset-bottom)` 占位与 `DashboardShell` 给内容底部预留安全区。
- 骨架屏与正式内容保持相近高度，减少布局跳动；图表容器给明确高度（`chartHeight` 或固定 minHeight），空数据用 `EmptyState` 填满同高度，避免图表从无到有把下方表格推下去。
- 表格列宽按内容类型给稳定值（编号 150～180、金额 130～150、状态 100～130、日期 120～180），金额使用 `CurrencyCell` 保证小数点对齐。
- **全屏沉浸式覆盖层要用 Portal**：`DashboardShell` 的 `<Content className="app-anim-in">` 动画 `fill-mode: both` 会永久保留 `transform`，使内部 `position: fixed` 以 `Content` 而非浏览器视口为包含块（顶部偏移一个 Header 高度、侧栏压不住）。需要覆盖整个后台的全屏播放器（如 `app/(app)/annual-review/[year]`）应 `createPortal(..., document.body)` 并配 `100dvh` + 安全区；弹层内的 antd `Modal`/`Tooltip` 若舞台 `z-index` 高于默认 1000，须显式给 `zIndex` 高于舞台。E2E 在 `next dev` 下还需注意 Next 16 左下角 DevTools `<nextjs-portal>` 会盖住左下角自定义控制键（测试内样式隐藏即可，生产无此节点）。

## 10. 提交前端改动的自检清单

1. **类型与 lint**：`npm run typecheck`、`npm run lint` 通过（`next build` 配了 `ignoreBuildErrors`，不能替代）。
2. **三视口实测**（Playwright `chromium` / `ipad-portrait` / `iphone-13`）：桌面 1440×900、iPad 820×1180、iPhone 390×844 检查无页面级横向滚动、标题/按钮/弹窗无重叠、长中文不截断关键动作、抽屉和键盘导航可用。涉及新页面或布局调整时跑相关 E2E 并用截图目检。
3. **四态齐全**：首屏 loading、错误带重试（有旧数据时保留旧数据 + Alert）、空数据引导、正常数据态都有明确表现。
4. **权限双控**：按钮/菜单按 session 权限与归属显隐，但后端 service 权限和角色硬门独立存在；无权限直链访问页面时页面有明确“无权限”提示或后端 403 展示，不是白屏。
5. **无障碍抽查**：键盘能 Tab 到图标按钮并看到焦点环，`aria-label` 无缺失，两个汉字按钮可访问名稳定，对比度足够，表单 label 和 `htmlFor`/ProForm `name` 正确关联。
6. **控制台干净**：不出现 `Element type is invalid`、未挂载 `form` 实例、React key 重复或 antd 6 弃用警告（历史既有第三方警告需记录来源并与本次新增区分，新写代码不引入已知弃用 props）。
