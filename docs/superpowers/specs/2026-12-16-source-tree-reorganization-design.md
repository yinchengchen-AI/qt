# qt-biz 源码目录重构与过期文件清理设计

> **历史快照**：本文是撰写当时的设计稿/探索记录，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> 日期：2026-12-16
> 状态：复核修订完成，待用户最终确认
> 基线版本：v0.28.2 (`db63833`)

## 1. 背景与目标

当前仓库的路由、组件、共享逻辑和服务端逻辑存在以下结构问题：

- `app/(app)/` 的页面依赖与 `components/` 中仅供单页使用的组件分离，功能边界不直观。
- `components/` 同时包含通用 UI、应用布局、表单、附件和具体业务组件。
- `lib/` 根目录平铺 71 个模块，浏览器 hooks、通用纯函数、领域逻辑和 Next.js 服务端辅助函数混放。
- `server/services/` 已拆出 contract、customer、invoice，但 payment、statistics、employee、message 等仍平铺。
- 根目录 `types/` 与 `lib/types/` 并存，测试文件分散在 `tests/` 根目录、`tests/lib/`、`tests/jobs/` 和 `tests/unit/`。
- 已退役的数据库修复、native 切换和 Docker 应用部署入口仍可执行，文档中的部分命令和路径已经失效。

本次目标是让目录能直接表达运行环境和业务边界，删除已确认失效的入口，同时保持现有页面 URL、API 和业务行为不变。经用户授权的基线修复仅新增一个 migration，为已在 `schema.prisma` 建模的 `CertificateExpiryNotice` 建表并授予 `qt_app` 权限。

## 2. 已确认的范围与保留策略

采用“领域分层渐进重构”，而非一次性引入 `modules/<domain>/` 或只做 client/server 分层。

保留策略：

- 删除已经失效或仅适用于已完成一次性切换的入口。
- 保留仍能服务当前数据模型的幂等数据质量工具。
- 历史事故报告继续保留，但明确其历史属性，不再作为当前操作手册。
- 4 个现有未跟踪项全部保留内容但退出源码区：`.workbuddy/` 作为本地工具状态加入 `.gitignore`；90+ 经营报告移到已被忽略的 `backups/reports/`；已执行的脱敏恢复设计和计划移到已被忽略的 `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/`。
- 本地归档只改变存放位置，不把真实客户、负责人、金额或一次性生产环境操作细节纳入 Git。
- 保持 `prisma/schema.prisma`、全部既有 migration 和生产数据不变；唯一允许的 Prisma 新增项是 `prisma/migrations/20261216_certificate_expiry_notice/migration.sql`，用于创建已建模的 `CertificateExpiryNotice` 表并包含 `GRANT ALL ON TABLE "CertificateExpiryNotice" TO qt_app;`。

静态分析仅用于候选发现。动态入口、CLI、public 静态资源和测试引用必须人工核实后才能决定删除。

## 3. 目标目录与依赖边界

```text
app/
├─ (app)/<feature>/_components/   # 仅供单一页面或功能使用的组件
└─ api/                           # Route Handlers，外部路径不变

components/
├─ layout/                        # 应用壳、导航、全局搜索等
├─ form/                          # 跨领域表单控件
├─ file/                          # 通用附件组件
└─ ui/                            # 页面头、状态、空态等通用 UI

lib/
├─ client/                        # hooks、浏览器 API、客户端请求
├─ shared/                        # 无服务端依赖的格式化、金额、日期等
├─ contract|invoice|message|...   # 可跨端复用的领域纯函数
├─ validators/                    # Zod 输入校验
└─ types/                         # 共享类型，收纳根目录 types/

server/
├─ auth/                          # 会话与认证
├─ db/                            # Prisma、RLS、序列号
├─ http/                          # API 响应、请求上下文
└─ services/<domain>/             # 按业务领域聚合服务

tests/
├─ unit/                          # 单元测试
├─ api/                           # API 与集成测试
├─ e2e/                           # Playwright
└─ fixtures/
```

依赖规则：

1. 页面可以使用组件、共享库和服务端接口。
2. `components/` 不得引用 `server/`。
3. `lib/client/` 只承载浏览器或 React 客户端逻辑，不引用服务端模块。
4. `lib/shared/`、`lib/validators/`、`lib/types/` 和领域纯函数不得引用 `app/`、`components/` 或 `server/`。
5. 服务端代码不得引用 UI。
6. 若客户端只需要服务端模块中的类型，将该类型提取到 `lib/types/`，避免以类型导入名义建立 client → server 依赖。
7. 现有 barrel 只有在确实聚合领域公开入口时保留，删除无消费者的转发层。

## 4. 文件迁移设计

### 4.1 页面组件与共享组件

- 将只被单一页面使用的 dashboard、contract workbench、statistics、announcement、employee-profile 等组件移到对应路由的 `_components/`。
- 多页面共享但仍属于特定领域的组件，放在该领域最靠近共同父路由的 `_components/`。
- 将跨领域组件归入 `components/layout/`、`components/form/`、`components/file/` 或 `components/ui/`。
- 被多个领域复用的现有组件可留在语义清晰的现有目录，避免为了目录形式增加无意义搬迁。
- 保留组件导出名称和 props，重命名仅限文件路径迁移所需。

### 4.2 lib 与 server

- 浏览器 hooks、客户端请求和浏览器 API 封装进入 `lib/client/`。
- 格式化、金额、日期、状态展示等无运行时依赖的通用逻辑进入 `lib/shared/`。
- 合同、发票、消息等跨端领域纯函数按领域建立 `lib/<domain>/`。
- `types/enums.ts` 与 `types/errors.ts` 迁入 `lib/types/`，消除双类型目录。
- Next.js 会话与认证辅助进入 `server/auth/`；Prisma、RLS、序列号进入 `server/db/`；API 响应与请求上下文进入 `server/http/`。
- 纯权限计算、共享 SessionUser 等被客户端使用的类型或纯函数放在共享层，不放入 server-only 模块。
- `server/services/` 在现有 contract、customer、invoice 基础上，按实际文件归属补齐 payment、reconciliation、statistics、employee、message、admin、search、ai 等领域目录。
- 现有 `contract/index.ts`、`customer/index.ts`、`invoice/index.ts` 保留为领域入口；内部文件迁移时同步修改其导出，外部消费者继续从领域入口导入。

### 4.3 测试

- 将 `tests/lib/`、`tests/jobs/` 和 `tests/` 根目录下的 Vitest 测试归入 `tests/unit/` 或 `tests/api/`。
- 按被测对象放置到 `tests/unit/lib/`、`tests/unit/server/`、`tests/unit/components/`、`tests/unit/jobs/`、`tests/unit/validators/`。
- `tests/api/` 保持 API/集成测试语义，`tests/e2e/` 和 `tests/fixtures/` 保持独立。
- 更新直接读取源码路径的测试，避免只改 import 而遗漏字符串路径。
- 保持 `vitest.config.ts` 的 `tests/**/*.test.ts` 发现和 Playwright 的 `tests/e2e/` 入口。

## 5. 删除清单

| 文件或配置块 | 已确认原因 |
|---|---|
| `server/notifications/index.ts` | 无消费者的纯转发 barrel，现有代码直接引用 `hub.ts` |
| `scripts/migrate/contract-fake-close-recurrent-lock.ts` | 依赖已移除的逾期强关与 lock 豁免机制，误跑会写入无效标记 |
| `scripts/migrate/contract-fake-close-recovery.ts` | 针对 2026-06 单次事故的硬编码修复，当前应走合同重开服务 |
| `scripts/migrate/contract-fake-close-recovery.sql` | 与上述一次性修复配套，引用已删除的 CSV 和旧文档路径 |
| `scripts/prod/switch-to-native.sh` | 一次性 native 切换已结束，项目规范明确禁止重跑 |
| `Dockerfile` | 已废弃的 qt-app 容器构建入口 |
| `.dockerignore` | 仅服务于已删除的 Docker 应用构建，不再存在使用方 |
| `docker-compose.prod.yml` 的 `app:` 块 | 当前生产只使用 Postgres 与 MinIO，移除废弃应用服务 |
| `.debug-journal.md` | 2026-09 调试会话遗留的本地文件 |

将 `.debug-journal.md` 和 `.workbuddy/` 加入 `.gitignore`，防止调试产物和本地工具状态再次混入源码状态。

以下内容经引用核实后保留：

- `public/sw.js`：`PwaRegister` 和 `tests/e2e/20-mobile-pwa.spec.ts` 使用。
- `lib/copy.ts`：新增用户页面使用；迁移时归入客户端工具。
- `scripts/data-quality/backfill-invoice-dq-dates.ts`、`classify-invoice-dq.ts`、`confirm-force-backfill-payments.ts`：仍对应当前数据模型，作为显式 CLI 入口保留。
- `docs/history/postmortem/contract-fake-close-recovery.md`：保留事故复盘价值，增加脚本退役说明。

## 6. 文档整理

- `docs/DESIGN-messages-v2.md` → `docs/superpowers/specs/2026-10-27-messages-v2-design.md`。
- `docs/DESIGN-messages-archive-recycle.md` → `docs/superpowers/specs/2026-10-27-messages-archive-recycle-design.md`。
- `docs/encoding.md` → `docs/reference/encoding.md`。
- `docs/90plus-ar-aging-report-20261126.md` → `backups/reports/2026-11-26-90plus-ar-aging.md`，仅保留在本地。
- `docs/superpowers/plans/2026-11-26-prod-to-local-sanitized-restore.md` → `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/plan.md`，仅保留在本地。
- `docs/superpowers/specs/2026-11-26-prod-to-local-sanitized-restore-design.md` → `backups/runbooks/2026-11-26-prod-to-local-sanitized-restore/design.md`，仅保留在本地。
- 更新上述已跟踪文档的内部链接、`CHANGELOG.md` 中仍可修正的入口链接及 `docs/README.md`。
- 更新 `README.md`、`AGENTS.md`、`CLAUDE.md` 的项目结构、脚本目录和 native 部署说明。
- 重写 `scripts/README.md` 的目录清单，统一使用 npm，并覆盖 data-quality、ops、release 等现有目录。
- 用户手册删除已退役修复命令，当前合同恢复操作指向正式重开流程。
- 事故复盘正文保留历史事实，在文首和可执行命令所在章节标明脚本已退役，避免被当作当前 runbook。
- 当前部署文档删除首次 native 切换、Docker 应用应急和已删除文件的操作说明；历史部署记录继续保留。
- 更新源码与配置注释中指向已删除脚本、Docker 构建或旧文件路径的有效说明；CHANGELOG 的历史版本叙述保持其时代语义。

## 7. 实施顺序与错误处理

1. 记录 typecheck、lint、Vitest 基线，生成逐文件迁移映射。
2. 将 3 份未跟踪文档移动到本地 `backups/` 归档并更新 `.gitignore`，确认 Git 状态不再显示这 4 项。
3. 删除失效入口并处理 Docker 配置，同步对应说明。
4. 按 types → shared/client lib → server 基础模块 → domain services 的顺序迁移，每批立即更新 import。
5. 迁移路由组件和共享组件，再统一测试目录。
6. 搜索旧路径和字符串路径，更新文档，执行完整验证。

每批只包含移动、删除、import 更新和必要文档调整，不夹带业务逻辑重构。出现类型、lint 或测试回归时停止后续批次并修复当前迁移；无法定位时仅回退当前批次。不得通过放宽 TypeScript、ESLint 或测试断言掩盖迁移错误。

## 8. 验证与发布

验收命令：

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

补充检查：

- 使用 Knip 复查无引用候选，逐项说明保留的 CLI 与 public 入口。
- 搜索旧 import、旧文档路径和已删除脚本的有效引用。
- 执行 `git diff --check`，检查最终 `git status`，清除本次验证产生且无需提交的产物。
- 验证登录、工作台、客户、合同、开票、回款和管理页面在三端 Playwright 项目中的关键流程。
- 确认 `prisma/schema.prisma` 与全部历史 migration 未变，migration 变更仅为新增的 `20261216_certificate_expiry_notice/migration.sql`；核对其只创建已建模的 `CertificateExpiryNotice` 表、索引及所需 `qt_app` GRANT。

验证通过后更新 `CHANGELOG.md` 和 README 最近更新，使用 `npm version patch` 创建补丁版本，按仓库规范提交、推送并运行部署与 smoke 验证。

## 9. 验收标准

- 目标目录和依赖边界得到落实，现有页面 URL 与 API 不变。
- 删除清单全部执行，保留项均有明确入口或历史依据。
- 源码、测试和文档中不存在仍指向新路径体系的旧有效引用。
- 所有规定的静态检查、单元/API 测试、构建和三端 E2E 通过。
- 版本、变更日志、提交、部署与 smoke 验证完成。
