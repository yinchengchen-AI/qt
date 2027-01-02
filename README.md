# qt-biz · 杭州企泰安全科技业务管理系统

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16.2.12-black)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.2.7-61dafb)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0.3-3178c6)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/Prisma-7.9.1-2d3748)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791)](https://www.postgresql.org/)
[![Release](https://img.shields.io/badge/release-v0.32.1-blue)](CHANGELOG.md)
[![CI](https://github.com/yinchengchen-AI/qt/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yinchengchen-AI/qt/actions/workflows/ci.yml)

面向杭州企泰安全科技的内部业务管理平台，覆盖客户、合同、开票、回款、银行对账、统计分析、通知公告与系统治理。

- **当前代码版本**：`v0.32.1`（与 `package.json` 一致）。2027-01-02 热修复会话失效（单点互踢/账号禁用/删除/改密作废旧会话）引发的 500 死循环（错误编号 `1278669662`）：现在会话失效会干净返回未登录、由 `/api/auth/session` 清除失效 Cookie，并回跳 `/login?reason=session-revoked` 提示重新登录。上一版 `v0.32.0`（2027-01-01）完成核心业务与财务分阶段落地及年度经营回顾上线：2026 年度经营回顾全屏故事动画与登录提醒；发票申请单号/正式号分离与专票资料门、同合同多票分摊与统一有效已收、银行流水方向/去重/批次与导入模板、对账状态机加固、催收与数据质量治理、`confirmedAt` 与冻结账龄快照、合同发布/重开闭环与资金并发治理。详细变更与升级注意事项见 [CHANGELOG](CHANGELOG.md)。
- **文档入口**：[文档地图](docs/README.md) · [系统架构与业务设计](docs/architecture/DESIGN-v3.md) · [用户手册](docs/user/USER_MANUAL.md) · [部署说明](docs/ops/deploy-current.md) · [更新日志](CHANGELOG.md)
- **贡献规则**：[AGENTS.md](AGENTS.md)（Claude Code 入口 [CLAUDE.md](CLAUDE.md) 指向同一套规则）

## 核心功能

| 模块 | 当前能力 |
|---|---|
| 工作台与全局搜索 | 区间合同/开票净额/回款流量与同期对比、时点应收三类拆分、履约与风险行动、明细钻取；跨客户/合同/发票/回款关键词与自然语言条件搜索 |
| 客户管理 | 客户 CRUD、负责人转移（ADMIN，编辑页可选 ACTIVE 员工并审计）、6 项开票资料维护与空白归 NULL/敏感字段审计脱敏、统一社会信用代码校验与未删行唯一、地区/行业/来源筛选、客户 360° 概览、Excel/PDF 导出、软删与回收站恢复 |
| 合同管理 | 3 态状态机（`DRAFT` / `ACTIVE` / `CLOSED`）、手动发布完整性检查与 ADMIN 强制发布（必填原因）/重开闭环、东八区止期次日自动完结、分期计划合计校验与详情只读展示、合同工作台与续签、五维风险评分、交付物与附件、AI 原件预填与研判、PDF 导出 |
| 开票与回款 | 申请单号（`QT-INV-YYYY-####`）与正式发票号分离（部分唯一含软删占号）、专票资料门、发票 6 态流转、票面编辑全员限草稿/已驳回（含 ADMIN）并双审计、作废/红冲不改写已确认实收、回款 5 态流转与首次确认时点 `confirmedAt`、同合同多票分摊与统一有效已收（R-11 逐票上限、R-12 合同现金口径分离）、自动计划重激活、append-only 催收跟进记录 |
| 对账中心 | 标准导入模板下载、Excel/CSV/粘贴导入（UTF-8 BOM/GBK 解码、真实物理行号、借贷/方向列与负数支出 `OUT` 正金额、账号+方向+币种六元组去重、导入批次台账与完整明细下载）、候选评分与自动/建议匹配、确认/手工匹配（并发占用唯一与状态机原子条件更新）、取消匹配按完整快照恢复与分摊联动、忽略与差异处理（写操作限 FINANCE/ADMIN） |
| 统计分析 | 总览、年度总结、年度经营回顾全屏故事动画（`/annual-review/[year]`，每年东八区 1 月自动提醒、全公司汇总与分级实名榜）、账龄分析（到期日/开票日双基准、历史快照冻结与今日刷新、趋势批量计算、统一有效已收与 `confirmedAt` cutoff、未开票合同五方统一净额/生效日口径、`asOf` 时点参数、账龄明细完整分页导出）、业绩排行（员工/签约人/区域）、异常数据在线重分类治理；Excel 与打印 PDF 导出 |
| 通知与发布记录 | `/messages` 四页签（全部/未读/已读/公告）、SSE 实时推送、抽屉游标加载、公告已读回执与归属管理；头像菜单查看 `AppRelease` 更新日志 |
| 系统治理 | 员工与 5 步档案向导、固定 5 角色的 DB 动态权限、部门树、字典与 23 项在线参数、系统概览与任务执行、审计/安全审计/留存归档、回收与消息归档、AI 用量与队列 |

已下线且不再作为现行功能提供：项目管理与工作流、企业资产库、客户状态机、客户跟进读写（`FollowUp` API 返回 410）、邮件/企业微信外部通知、经营周报定时推送。数据库中仍保留部分历史表或枚举值用于追溯，详见[架构说明](docs/architecture/DESIGN-v3.md)。

## 技术栈与分层

- **应用**：Next.js `16.2.12`（App Router、RSC、Route Handlers）+ React `19.2.7` + TypeScript `6.0.3`。业务主要通过 `app/api/**/route.ts` 提供 HTTP API，服务端业务逻辑集中在 `server/services/`。
- **数据**：Prisma `7.9.1` + `@prisma/adapter-pg` + PostgreSQL 16；金额用 `Decimal(18,2)`，状态计算用 `Prisma.Decimal`；除 `MessageType` 外多数业务枚举在 schema 中是 `String`，由 TS 联合类型和 Zod 约束，DB 层另有迁移建立的约束或原生 enum。
- **权限与安全**：NextAuth v4 Credentials + JWT；DB `Role.permissions` 是运行时权限真源，`lib/shared/permissions.ts` 是默认矩阵与兜底；敏感档案字段 AES-256-GCM 加密，审计 diff 自动脱敏。
- **UI 与前端数据**：antd `6.4.3` + pro-components `3.1.12-0` + `@ant-design/charts`；SWR、zustand；客户端优先使用 `lib/client/use-list-request.ts`、`use-action-call.ts` 等既有封装。
- **存储**：MinIO（S3 兼容、私有桶）。浏览器通过同源 Next.js 代理 `/api/files/upload/[id]` 与 `/api/files/raw/[id]` 上传/下载，**不直连公网 MinIO**。
- **测试**：Vitest（单测 + 真实 PG 集成测试）+ Playwright（桌面 Chromium/Chrome、iPad、iPhone 三项目串行）。

## 本地快速开始

### 前置条件

- Node `>=20.9.0`（CI 使用 Node 22；CI 固定 pnpm `11.3.0`）。
- **pnpm `11.3.0`**：`npm run dev:setup`、数据库迁移封装脚本和 CI 内部都会调用 `pnpm`，仅装 npm 不够。
- Docker 与 `docker compose` 插件（`scripts/dev/dev-up.sh` 使用 `docker compose -f ...`，不是 `docker-compose` 二进制）。

### 一键启动

```bash
cp .env.example .env   # 已有 .env 则跳过；脚本也会在缺失时自动复制

# 全新本地 PG 数据卷需先起库并创建迁移所需的 qt_app 角色（dev-up 本身不建角色）
docker compose -f docker-compose.postgres.yml up -d
docker exec -i qitai-postgres psql -U qitai -d postgres -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    EXECUTE 'CREATE ROLE qt_app BYPASSRLS NOLOGIN';
  END IF;
END $$;
SQL

npm run dev:setup
```

`npm run dev:setup`（`scripts/dev/dev-up.sh`）实际执行：

1. 无 `.env` 时复制 `.env.example`，拉起 `qitai-postgres` 与 `qitai-minio` 并等待健康检查（会自动建私有桶 `qt-biz-attachments`）。
2. 仅当 `node_modules` 不存在时运行 `pnpm install`。
3. 用 `scripts/shared/migrate-deploy.sh` 应用全部迁移（只自动处理已精确匹配的已知 fresh 时序缺口：`20260630` enum 撞型、`20260817` 先 resolve 建表后补 `paymentPrevStatus` 及其引发的 `1304` 前置缺列回滚重放，其他错误直接失败，详见 `docs/ops/db-bootstrap.md`）。
4. 依次执行 `prisma generate`、`seed`、`seed:dev-users`、`seed:dev-customers`（100 条 `DEV-YHLP-*` 开发客户，按编号幂等跳过已有记录）。
5. 前台启动 `pnpm dev`：<http://localhost:3000>；`Ctrl-C` 停 dev server，执行 `npm run dev:down` 停容器（保留 `./docker-data/`）。

> 本地默认 `DATABASE_URL` 使用 `qitai`（本地容器超级用户）。生产环境应把运行时 `DATABASE_URL` 与 owner 迁移连接 `MIGRATION_DATABASE_URL` 分开配置，见[数据库引导](docs/ops/db-bootstrap.md)。

### 手动启动

```bash
docker compose -f docker-compose.postgres.yml up -d
docker compose -f docker-compose.minio.yml up -d
cp .env.example .env
pnpm install

# 全新库先执行上面的 DO 块确保 qt_app 角色存在；不要使用 prisma migrate dev
bash scripts/shared/migrate-deploy.sh

npm run prisma:generate
npm run seed
npm run seed:dev-users
npm run create-admin -- --employeeNo admin --name "系统管理员" --email admin@example.com
# 不传 --password 时依次读取 CREATE_ADMIN_PASSWORD 或交互式输入

npm run dev
```

### 开发测试账号

`npm run seed:dev-users` 幂等写入 5 个账号：`admin`、`sales`、`finance`、`ops`、`expert`，密码取 `DEV_QUICK_FILL_PASSWORD`（默认 `dev-only-fill`）。登录页快速填充卡只展示前 4 个；`expert` 用于权限测试。仅供本地/测试环境使用。

## 包管理与常用脚本

仓库同时跟踪 `package-lock.json` 与 `pnpm-lock.yaml`，但脚本使用场景不同：

| 场景 | 实际使用的包管理器 |
|---|---|
| 本地一键脚本 `dev:setup`、迁移封装 `migrate-deploy.sh` | **pnpm**（脚本内硬编码 `pnpm` / `pnpm exec`） |
| GitHub Actions CI（`.github/workflows/ci.yml`） | **pnpm `11.3.0` + `--frozen-lockfile`** |
| 生产 `deploy.sh` / `rollback.sh` | **npm `npm ci` + `npx`**；`deploy.sh` 仅在 `package.json`、`package-lock.json`、`patches/` 或 `prisma/` 变化时重装依赖 |

当前两份 lockfile 顶层依赖声明已核对一致。修改依赖时必须同时更新两份 lockfile，不能只更新其中一份；生产 `deploy.sh` 也不会因仅 `pnpm-lock.yaml` 变化而触发 `npm ci`。

| 用途 | 命令 | 说明 |
|---|---|---|
| 日常开发 | `npm run dev` / `npm run dev:down` | 启动 Next dev / 停 dev 与本地 PG、MinIO 容器 |
| 类型与 lint | `npm run typecheck` / `npm run lint` | `next.config.mjs` 设置了 `ignoreBuildErrors: true`，生产构建不代替 typecheck |
| 生产构建 | `npm run build` / `npm run start` | `prebuild` 自动 `prisma generate`；本地无真实 env 时可设 `SKIP_ENV_VALIDATION=1` |
| 单元/集成测试 | `npm test` | Vitest 串行执行文件；**必须先设置隔离测试库 `DATABASE_URL`**，见下节 |
| E2E | `npm run test:e2e` | 依次运行 3 个 Playwright 项目；`:3000` 已有服务时复用（`reuseExistingServer: true`），否则自动启动并收尾 |
| 数据库 | `npm run prisma:generate` / `prisma:deploy` / `prisma:status` / `prisma:studio` | 新项目完整重放用 `scripts/shared/migrate-deploy.sh`；`npm run prisma:migrate`（`migrate dev`）保留在脚本里但**本项目禁用** |
| 系统数据 | `npm run seed` / `seed-roles` / `seed-dicts` / `seed:dev-users` | 全量 `seed` 与不带参数的 `seed-roles` 会重置内置角色权限；`seed-dicts` 会覆盖种子条目的 `label/sort` |
| 账号维护 | `npm run create-admin` / `reset-password` | 参数见 `scripts/README.md` |
| schema 快照 | `npm run db:snapshot` | 生成 gitignored 的 `docs/db-schema-snapshot.sql` |
| 发布辅助 | `npm run changelog:draft` / `release:publish` | 前者只打印草稿；后者幂等写 `AppRelease`，日常部署会自动调用 |

更多 CLI、dry-run 参数与一次性数据脚本见 [scripts/README.md](scripts/README.md)。

## 测试与质量门禁

### Vitest 必须连隔离库

`vitest.config.ts` 设置 `fileParallelism: false`，且包含真实 PostgreSQL 写入测试。自本版本起，`vitest.config.ts` 的全局 `globalSetup`（`tests/helpers/vitest-global-setup.ts`）会在**所有测试运行前**强制执行 `test-db-guard.ts`：只允许 `/qt_biz_ci_test` 或 `GITHUB_ACTIONS=true` 的本机临时库，指向 `.env` 日常 `/qt_biz` 会直接拒绝启动。**仍必须在命令环境中显式覆盖 `DATABASE_URL`**，不要依赖 `.env`：

```bash
export TEST_DATABASE_URL='postgresql://qitai:qitai_pass@localhost:5432/qt_biz_ci_test?schema=public'

# 首次准备隔离库（先确认库已 CREATE DATABASE，实例内已建 qt_app 角色）
DATABASE_URL="$TEST_DATABASE_URL" bash scripts/shared/migrate-deploy.sh
DATABASE_URL="$TEST_DATABASE_URL" npm run seed
DATABASE_URL="$TEST_DATABASE_URL" npm run seed:dev-users

npm run typecheck
npm run lint
DATABASE_URL="$TEST_DATABASE_URL" npm test
```

数据库不可达时部分旧测试会跳过；以真实 PG 16 上实际执行而非全量 skip 为准。CI 在全新 PG 16 上建 `qt_app`、执行 `migrate-deploy.sh`、seed、lint、typecheck、Vitest，并跑 `SKIP_ENV_VALIDATION=1 npm run build`。

### Playwright

- `chromium` 使用本机 Chrome channel（`channel: "chrome"`），需安装 Chrome；`ipad-portrait` 与 `iphone-13` 使用设备默认 WebKit 引擎。
- 配置串行 `workers: 1`，基址 `http://localhost:3000`，未登录业务接口通常期望 401/307。
- E2E 会写数据库，只连接测试库；规范文件名 `NN-<flow>.spec.ts`（历史少量文件名未带编号，不要求重命名）。

## 目录结构

```text
app/(app)/            登录后页面；页面私有组件就近放 _components/
app/api/              Route Handlers（薄层：session/权限/Zod → service → ok/err）
app/login/            登录与密码重置界面；app/change-password/ 为强制改密页
components/           共享 UI（layout / ui / form / file / message / statistics 等）
lib/client/           浏览器请求、上传、列表与 hook 封装
lib/shared/           跨端常量、权限默认矩阵、格式化、系统参数白名单
lib/validators/       Zod 输入与查询校验；lib/types/ 类型与错误码
server/services/      领域业务逻辑与事务边界（customer/contract/invoice/payment/...）
server/auth/          NextAuth、session、权限、行级归属、登录限速、密码重置
server/jobs/          15 个注册任务与 run-all；server/storage/ MinIO 与代理签名逻辑
server/db/            PrismaClient、Sequence 与事务级 RLS context helper
prisma/               schema.prisma、seed.ts、不可变 migrations/
tests/                unit / api / e2e / fixtures / helpers
scripts/              dev / prod / release / shared / migrate / data-quality / ops
ops/                  systemd、cron、Nginx 模板与旧迁移归档说明
docs/                 当前文档、历史档案与实施快照（地图见 docs/README.md）
```

## 环境变量与生产部署

`server/config/env.ts` 启动校验服务端变量；生产环境额外强制 `APP_PUBLIC_URL`、`CRON_SECRET`、`NEXTAUTH_URL`，并拒绝示例占位 `NEXTAUTH_SECRET` 和全 0 `APP_ENC_KEY_HEX`。

- **必配/常用**：`DATABASE_URL`、`MIGRATION_DATABASE_URL`（生产部署与备份使用，owner 账号）、`NEXTAUTH_SECRET`（≥32 字符）、`NEXTAUTH_URL`、`APP_ENC_KEY_HEX`（64 位 hex）、`APP_PUBLIC_URL`、`CRON_SECRET`（≥16 字符）、`MINIO_*`。
- **HTTPS Cookie**：生产 `FORCE_HTTPS=true` 才启用 Secure Cookie；HTTPS 反代必须设置，否则浏览器可能不回传会话 Cookie。
- **DeepSeek**：可选。`DEEPSEEK_API_KEY` 不配时，经营解读降级为规则摘要，合同预填/研判接口不可用；在线开关、费率、预算与限额在 `SystemConfig` 白名单中维护。
- **不要外泄**：`.env`、`.deploy-target`、密钥和备份文件均已 gitignore，禁止提交。生产 MinIO 端口只绑 `127.0.0.1`，不要开放安全组公网访问。

生产运行形态（v0.16+）：阿里云 Linux 单机 `/opt/qt`，应用由 native systemd `qt-app.service` 运行（`127.0.0.1:3000`），PG 16 与 MinIO 在 Docker（`docker-compose.prod.yml`），宿主机 Nginx 反代 80 端口，`/etc/cron.d/qt-jobs` 每小时调用 `run-all`。

```bash
# 日常部署（服务器 /opt/qt）：拉代码、native build、迁移、保留权限 seed、重启、自检
cd /opt/qt && sudo -E ./scripts/prod/deploy.sh

# 本地 Mac 通过 tmux 触发远端（配置 .deploy-target 与 SSH 私钥）
./scripts/prod/remote-deploy.sh --dry-run
./scripts/prod/remote-deploy.sh

# 回滚（不自动回退 DB 迁移）
bash /opt/qt/scripts/prod/rollback.sh --list
bash /opt/qt/scripts/prod/rollback.sh --to <sha-or-tag>
```

完整步骤、首次装机、迁移兜底边界与回滚注意事项见 [docs/ops/deploy-current.md](docs/ops/deploy-current.md)，日常健康/备份/cron 排障见 [docs/ops/operations-runbook.md](docs/ops/operations-runbook.md)。

## 文档导航

| 文档 | 用途 |
|---|---|
| [docs/README.md](docs/README.md) | 文档地图、维护规则与历史档案入口 |
| [docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md) | 当前系统架构、权限、数据模型、状态机、接口与治理设计 |
| [docs/architecture/RLS.md](docs/architecture/RLS.md) | RLS 实际启用范围、`BYPASSRLS` 边界与应用层归属规则 |
| [docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md) | 按当前菜单与权限编写的业务操作手册 |
| [docs/ops/deploy-current.md](docs/ops/deploy-current.md) | 生产部署、远端触发、回滚与首次装机 |
| [docs/ops/db-bootstrap.md](docs/ops/db-bootstrap.md) | 全新库迁移引导、两个 SQL 雷区与 drift 恢复 |
| [docs/ops/dictionary-maintenance.md](docs/ops/dictionary-maintenance.md) | 字典分组边界、导入导出与 23 项在线参数 |
| [docs/ops/operations-runbook.md](docs/ops/operations-runbook.md) | 健康检查、日志、备份、任务与常见故障处理 |
| [docs/reference/frontend-ui.md](docs/reference/frontend-ui.md) | 前端组件、样式 token、响应式与无障碍约定 |
| [docs/reference/encoding.md](docs/reference/encoding.md) | 中文终端/文件/导出乱码排障 |
| [CHANGELOG.md](CHANGELOG.md) | 历史版本变更记录 |

## 安全与许可

附件经应用代理鉴权传输，切勿将 MinIO `:9000/:9001` 暴露公网；审计日志清理坚持“先归档校验到 MinIO，再删除数据库记录”；生产环境执行任何带 `--apply`、清理、迁移 resolve 或回滚操作前先确认目标数据库和备份状态。

本项目使用 [MIT License](LICENSE)。
