# qt-biz · 杭州企泰安全科技 业务管理系统

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16.2.12-black)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.2.7-61dafb)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0.3-3178c6)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/Prisma-7.9.1-2d3748)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791)](https://www.postgresql.org/)
[![Last Release](https://img.shields.io/badge/release-v0.31.1-blue)](CHANGELOG.md)
[![CI](https://github.com/yinchengchen-AI/qt/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yinchengchen-AI/qt/actions/workflows/ci.yml)

> **客户 / 合同 / 开票 / 回款** 一体化管理,附件走 MinIO presigned 直传,服务端 Server Actions + RBAC + 行级隔离。
>
> **当前版本: v0.31.1**(2026-12-31)。文档地图见 [docs/README.md](docs/README.md),架构与设计见 [docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md),用户手册见 [docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md)。

<!-- 最近更新于 2026-12-31 — 统计分析总览重构：区间/时点/同群分层、多维 Top+其余对账一致、同源钻取与五表同源 Excel 导出 -->

---

## 项目概述

**qt-biz** 是杭州企泰安全科技的内部业务管理平台,覆盖从客户引入到回款确认的全业务链路。

### 核心业务

| 模块 | 功能概要 |
|---|---|
| **客户管理** | 客户 CRUD、联系人管理、区域字典、证书到期提醒、软删与恢复 |
| **合同管理** | 合同 CRUD、状态机 (DRAFT → ACTIVE → CLOSED)、电子发票号、红冲、附件管理、自动状态推进 (cron) |
| **开票管理** | 发票 CRUD、R-11 回款保护、开票金额上限校验、红冲、与回款的关联关系 |
| **回款管理** | 回款登记、确认 / 对账、与发票的双向关联、R-08 合同级开票限额 |
| **统计分析** | 总览 / 年度总结 / 账龄 / 业绩 / Top 排行、PDF 与 xlsx 导出 |
| **通知中心与公告** | 通知中心 (全部 / 未读 / 已读 / 公告)、URL 深链与乐观已读同步、SSE 实时推送、抽屉游标加载更多、公告已读回执与归属管理、操作日志 |

### 技术亮点

- **RBAC 行级隔离** — 应用层 `ownershipWhere` + PostgreSQL RLS 双重兜底,SALES 自动只看自己负责的客户
- **状态机驱动** — 合同 / 发票 / 回款 的合法迁移路径用 switch 强制,不可逆状态受保护
- **16 条业务校验** — R-01 到 R-16 编号化,错误码体系统一,前端 Zod 校验与后端 service 校验双保险
- **MinIO presigned 直传** — 附件不走应用服务器,前端直传 MinIO,服务端只生成签名 URL
- **全链路测试** — Vitest 146 个测试文件 / 1201 用例 + Playwright E2E(chromium / iPad / iPhone),CI 自动验证

> 详细架构见 [docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md),用户操作手册见 [docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md)。

## 目录

- [项目概述](#项目概述)
- [快速开始](#快速开始)
- [核心功能说明](#核心功能说明)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [脚本速查](#脚本速查)
- [环境配置](#环境配置)
- [部署须知](#部署须知)
- [质量基线](#质量基线)
- [最近更新](#最近更新)
- [常见问题排查](#常见问题排查)
- [安全提醒](#安全提醒)
- [相关文档](#相关文档)
- [许可](#许可)

## 快速开始

需要 Node `>=20.9.0` 与 Docker(本地起 PostgreSQL 16 + MinIO)。

### 一键启动(推荐)

```bash
npm run dev:setup
```

依次拉起 Postgres + MinIO → 安装依赖 → 推库 → 注入系统字典 → 启动 dev server。前台进程,`Ctrl-C` 退出。

### 手动分步

```bash
# 1) 起基础设施 (本机 Docker Compose v5.1.0 需用 docker-compose 二进制,不支持 `docker compose -f`)
docker-compose -f docker-compose.postgres.yml up -d
docker-compose -f docker-compose.minio.yml   up -d

# 2) 环境变量
cp .env.example .env   # 默认 minioadmin/minioadmin;生产前必轮换

# 3) 依赖 + 数据库迁移
npm install
npx prisma migrate dev

# 4) 系统管理数据(5 角色 / system actor / 5 部门 / 17 类字典)
npm run seed

# 5) 第一个业务管理员
npm run create-admin -- \
  --employeeNo admin \
  --name "系统管理员" \
  --email  admin@example.com \
  --password 'Your-Strong-Pwd-2026'

# 6) 起服务
npm run dev    # http://localhost:3000
```

### Dev 测试账号

登录页右下角「测试账号」卡列出 4 个角色账号;`npm run seed:dev-users` 还会建 `expert` 共 5 个,密码统一从 `DEV_QUICK_FILL_PASSWORD`(默认 `dev-only-fill`)读取,**仅供 dev / 测试用**。

```bash
npm run seed:dev-users
```

## 核心功能说明

### 客户管理

- **CRUD** — `app/(app)/customers/` 提供 ProTable 列表、ProForm 表单、批量导入导出
- **联系人** — 一个客户可绑定多个联系人,列表内嵌展示
- **区域字典** — 省市区三级联动,由 `Dictionary` 表驱动
- **证书到期** — `certificate-expiry-check` cron 任务(30/15/7 天)发送站内信提醒
- **软删** — 客户记录 `deletedAt` 标记删除,`/admin/trash` 支持批量恢复

**代码示例** — 创建客户:
```ts
// POST /api/customers
const data = customerCreateSchema.parse(await req.json());
const customer = await createCustomer({ ...data, ownerUserId: user.id }, user);
```

### 合同管理

- **状态机** — DRAFT → ACTIVE → CLOSED,合法迁移路径见 [DESIGN-v3](docs/architecture/DESIGN-v3.md):
  ```
  DRAFT ────(auto: 字段完整 + 附件)──▶ ACTIVE ────(auto: 到期 + 开票回款双 100% 足额)──▶ CLOSED
    │                                       │
    └───(admin 强制发布)                    └───(admin 强制完结: completed/terminated/expired)
  ```
- **R-08 开票限额** — 合同累计开票金额 ≤ 合同总额
- **附件** — 合同级附件,走 MinIO presigned 直传
- **自动状态机** — `contract-auto-publish` / `contract-auto-complete` / `contract-stale-notify` 三个 cron 任务每小时自动推进; 原"宽限期强关"(过期未结清自动 CLOSED) 已移除, 逾期合同保持 ACTIVE 并由 stale-notify 发送跟进回款提醒

**代码示例** — 合同状态判断:
```ts
import { getBillingStatus } from '@/lib/contract/billing';
const status = getBillingStatus(invoicedAmount, totalAmount);
// → "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED"
```

### 开票管理

- **R-11 回款保护** — 单发票累计回款金额 ≤ 发票金额(容差 ¥0.01)
- **金额容差** — 使用 `MONEY_TOLERANCE = new Prisma.Decimal("0.01")` 统一处理浮点精度
- **红冲** — 发票金额变更时需检查关联回款
- **与回款关联** — 双向关系,回款页面可关联多张发票

**代码示例** — R-11 校验:
```ts
import { MONEY_TOLERANCE } from '@/lib/shared/money-tolerance';
const TOL = MONEY_TOLERANCE;
// 发票降额且已回款超过新金额时阻止
if (sumAmt > newAmount + TOL.toNumber()) {
  throw new ApiError(ERROR_CODES.R11_OVER_PAYMENT, errorMsg, 400);
}
```

### 回款管理

- **确认 / 对账** — 回款状态: PLANNED → CONFIRMED → RECONCILED
- **与发票关联** — 一张回款可关联多张发票,一张发票可有多笔回款
- **R-08 合同级开票限额** — 合同累计开票金额不能超过合同总额

### 统计分析

- **业务总览工作台** — 区间流量（新签/开票净额/回款 + 同期对比 + 趋势）与时点存量（未收发票三类互斥拆分、生效合同履约、风险行动）分离；支持自定义区间、KPI/账龄/风险同源明细钻取抽屉与「按新签/按回款」双 Top 榜
- **统计分析总览** — 区间流量（新签/开票净额/回款 + 同期对比）与时点未收分离；新签合同同群转化漏斗、区域/客户多维贡献（Top + 其余行合计与总盘严格对账一致）、客户类型/规模画像与逾期四桶速览；子模块快捷导航、同源明细抽屉与 5-sheet 原生数字 Excel 导出
- **年度总结** — 公司 / 个人年度同比、月度趋势、团队 / 客户 / 区域 / 服务类型、续签与期末逾期应收,提供三类明细对账导出和白名单 AI 解读
- **账龄分析** — 按账龄区间统计待回款金额
- **业绩排行** — 按员工统计业绩,支持 xlsx 导出
- **Top 排行** — Top 客户 / Top 合同按金额排序
- **AI 经营解读** — 工作台（默认折叠）与统计总览按需生成摘要 / 发现 / 建议,事实占位符防数字张冠李戴,展示引用指标并支持用户反馈;非年度事实改用真实时点应收指标,规则降级明确标识
- **合同 AI 预填与研判** — 基于合同 PDF 原件 OCR 做表单预填(带页码引文与逐项确认)及条款/履约一致性核查、沟通草稿;定时周报已停发,高频提醒改为冷却去重

**代码示例** — 导出 xlsx:
```ts
// 统计页面导出
import { attachmentHeader, exportToXlsx } from '@/server/services/export/excel';
const buffer = await exportToXlsx(rows, columns);
res.setHeader('Content-Disposition', attachmentHeader('统计.xlsx'));
res.send(buffer);
```

### 通知中心与公告

- **通知中心** — `/messages` 单入口 + 四个页签（全部 / 未读 / 已读 / 公告）；默认「全部」保持 `/messages`，其余支持 `?tab=unread|read|announcements` 深链与浏览器前进后退，旧 `archive/recycle` 参数回退全部
- **实时与已读一致性** — 全局单次 SSE 订阅统一协调未读红点与已挂载列表；消息项在页面与抽屉间复用，支持乐观标已读不阻塞跳转、跨组件并发请求去重、加载骨架 / 错误重试保留旧数据
- **顶部通知抽屉** — 游标分页「加载更多」（关闭时停止拉取）、刷新 / 全部已读、相对时间与内容摘要；桌面右侧抽屉、移动端底部抽屉，无横向滚动
- **公告阅读与管理** — 公告 Tab 内按实时 `ANNOUNCEMENT` 权限点控制发布，发布人本人 / ADMIN 可改删，发布人本人 / ADMIN / OPS 可查已读名单；搜索防抖 + 标准分页、单边生效期回填与字段级错误提示；公告未读与铃铛业务消息未读分开统计
- **操作日志** — `{ actorId, action, before, after, at }`,admin 页面可查询
- **员工档案** — 教育 / 证书 / 工作经历 / 家庭成员 5 步向导编辑

### 权限体系

- **5 角色** — 管理员 / 业务人员 / 财务人员 / 行政人员 / 技术专家
- **行级安全** — 应用层 `ownershipWhere` + PostgreSQL RLS 双重兜底
  ```
  应用层主防线: service.ownershipWhere(user)  // 性能好、可控、可测
        ↓
  DB 层兜底: PG RLS policy  // 即使 service 漏写,DB 也会拦截
  ```

## 技术栈

| 层 | 选型 | 版本 |
|---|---|---|
| 框架 | Next.js(App Router + RSC + Server Actions) | `16.2.12` |
| 运行时 | React | `19.2.7` |
| 语言 | TypeScript(`strict` + `noUncheckedIndexedAccess`) | `6.0.3` |
| UI | Ant Design + @ant-design/pro-components | `6.4.3` / `3.1.12-0` |
| 图表 | @ant-design/charts | `2.6.7` |
| 状态 / 数据 | zustand · swr | `5.0.14` · `2.4.1` |
| 校验 | zod | `4.4.3` |
| ORM | Prisma + @prisma/adapter-pg | `7.9.1` / `7.8.0` |
| 数据库 | PostgreSQL | `16` |
| 对象存储 | MinIO + @aws-sdk/client-s3 v3 | latest |
| 认证 | NextAuth(Credentials + JWT)+ @auth/prisma-adapter | `4.24.15` / `2.11.3` |
| 加密 | bcrypt | `6.0.0` |
| 测试 | Vitest · @playwright/test | `4.1.8` / `1.60.0` |
| 代码质量 | ESLint(flat config, 0 warnings) | `9.39.5` |

完整版本矩阵与兼容性见 [docs/architecture/DESIGN-v3.md §1](docs/architecture/DESIGN-v3.md)。

## 项目结构

```
qt-biz/
├─ app/                       Next.js App Router(页面 + Route Handlers)
│  ├─ (app)/                  已登录布局(Sider + Header + Content)
│  │  ├─ dashboard/           工作台(区间流量/时点存量分离 + 同源钻取 + 风险行动)
│  │  ├─ customers/           客户管理(联系人 + 区域 + 证书)
│  │  ├─ contracts/           合同管理(状态机 + 附件 + 审计)
│  │  ├─ invoices/            开票管理(电子发票号 + 红冲)
│  │  ├─ payments/            回款管理(确认 + 对账)
│  │  ├─ statistics/          统计分析(总览/账龄/业绩/Top + xlsx)
│  │  ├─ admin/               系统管理(用户/角色/部门/字典/审计)
│  │  ├─ messages/            消息中心
│  │  └─ announcements/       公告
│  ├─ api/                    Route Handlers
│  └─ login/                  登录页(限速 + 失败锁定)
├─ components/                共享 UI(layout / form / file / ui / operation-log / 领域组件)
├─ lib/                       client / shared / types / validators + 跨端领域纯函数
├─ server/                    auth / config / db / http + services / events / jobs / storage / audit
├─ prisma/                    schema.prisma + seed + migrations/
├─ tests/                     Vitest(unit / api)+ Playwright(e2e)+ fixtures
├─ docs/                      设计 / 评审 / 手册 / 部署(地图见 docs/README.md)
├─ ops/                       运维配置(nginx / systemd / cron)
├─ scripts/                   data-quality / dev / migrate / ops / prod / release / shared
├─ public/                    静态资源(502 兜底页 / 品牌 logo)
├─ docker-compose.postgres.yml
└─ docker-compose.minio.yml
```

## 脚本速查

按用途分组,完整列表见 [package.json](package.json)。

### 开发

| 命令 | 用途 |
|---|---|
| `npm run dev` | 开发服务器(默认 `http://localhost:3000`) |
| `npm run dev:setup` | 一键起 PG + MinIO + 装依赖 + 推库 + seed |
| `npm run dev:up` / `dev:down` | 仅 Docker 生命周期 |
| `npm run build` | 生产构建 |
| `npm run start` | 启动生产服务 |
| `npm run typecheck` | TS 类型检查(`tsc --noEmit`) |
| `npm run lint` / `lint:fix` | ESLint(`0 warnings`) |
| `npm run loadtest` | 压测(默认 50 并发 × 5s) |

### 数据库与迁移

| 命令 | 用途 |
|---|---|
| `npm run prisma:migrate` | 创建 / 应用 migration(dev) |
| `npm run prisma:deploy` | 生产应用 migration |
| `npm run prisma:generate` | 重生成 client |
| `npm run prisma:studio` | Prisma Studio |
| `npm run prisma:status` | 查看迁移状态 |
| `npm run migrate:contract-status-dict` | 合同状态字典迁移 |
| `npm run migrate:customer-district` | 客户区域字典迁移(含 `:dry` 预览) |
| `npm run migrate:legacy` | 历史数据迁移(含 `:attachments` / `:dry` / `:fixup` / `:verify`) |
| `npm run db:snapshot` | DB 快照 |

### 种子与账号

| 命令 | 用途 |
|---|---|
| `npm run seed` | 系统管理数据(幂等):5 角色 + system actor + 5 部门 + 17 类字典 |
| `npm run seed-roles` | upsert 5 内置角色与 system user：默认手动执行重置回代码矩阵；加 `-- --preserve-permissions` 只补缺并保留已有角色权限/名称/描述（日常 `deploy.sh` 用此模式） |
| `npm run seed-dicts` | 只插 17 类字典 |
| `npm run sync-dict` | 同步字典 |
| `npm run create-admin` | CLI 创建业务管理员 |
| `npm run reset-password` | 重置密码 |
| `npm run seed:dev-users` | dev 专用,幂等 upsert 5 个测试账号 |
| `npm run seed:dev-customers` | dev 专用,插入 100 个 dev 客户 |

### 测试

| 命令 | 用途 |
|---|---|
| `npm test` | Vitest(unit + API) |
| `npm run test:e2e` | Playwright 三 project 顺序独立进程运行，各自自动启停隔离 dev server |

### 发布与部署

| 命令 | 用途 |
|---|---|
| `npm run release:publish` | 从 git commits 生成更新日志(由 `deploy.sh` 自动调用) |

## 环境配置

### 环境变量

复制 [.env.example](.env.example) 为 `.env`,生产前**逐条**轮换 dev 默认值。环境变量由 `server/config/env.ts` 统一校验并在配置无效时快速失败。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | 是 | PostgreSQL 连接串,含 schema |
| `NEXTAUTH_SECRET` | 是 | ≥ 32 字符;生产用密码管理器生成 |
| `APP_ENC_KEY_HEX` | 是(dev 占位 0) | 64 字符 hex, AES-256-GCM 加密敏感字段 |
| `NEXTAUTH_URL` | 否(dev `http://localhost:3000`) | 公网访问地址 |
| `APP_PUBLIC_URL` | 否 | 同 `NEXTAUTH_URL`,用于内嵌链接生成 |
| `CRON_SECRET` | 否 | 仅 Vercel Cron 需要,自动注入 `Authorization: Bearer` |
| `APP_LOCALE` | 否 | 默认 `zh-CN` |
| `FORCE_HTTPS` | 否 | 生产设 `true`,启用 Secure Cookie |
| `SKIP_ENV_VALIDATION` | 否 | 仅构建期(CI 生产构建冒烟用) |
| `MINIO_*` | 否 | 端点 / 端口 / 凭证 / bucket / 公开 base URL,见 `.env.example` |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 否 | DeepSeek 官方 API 配置;不配 Key 时经营解读降级规则摘要、新合同 AI 接口 503。`DEEPSEEK_MODEL` 默认 `deepseek-flash` 用于经营解读 |
| `DEEPSEEK_EXTRACT_MODEL` / `DEEPSEEK_REVIEW_MODEL` | 否 | 要素提取模型默认 `deepseek-flash`(非思考);合同研判模型默认 `deepseek-v4-pro`(low 思考,纯文本输入本地 OCR) |
| `DEEPSEEK_ENABLED` 及场景开关 / `AI_DAILY_COST_LIMIT_USD` | 否 | `DEEPSEEK_ENABLED` / `DEEPSEEK_PREFILL_ENABLED` / `DEEPSEEK_REVIEW_ENABLED` / `DEEPSEEK_BUSINESS_REPORT_ENABLED` 用 `"true"/"false"` 控制;每日保守成本上限默认 `5` USD |
| `DEV_QUICK_FILL_PASSWORD` | 否 | `seed:dev-users` 测试账号密码,**生产不要设置** |

### 环境对比

| 环境 | 用途 | PG | MinIO | 部署方式 |
|---|---|---|---|---|
| **本地开发** | 开发调试 | docker-compose | docker-compose | `npm run dev` |
| **CI 构建** | typecheck / lint / vitest / build | 不依赖 | 不依赖 | GitHub Actions |
| **生产** | 线上运行 | docker-compose (host 网络) | docker-compose (host 网络) | native systemd (`qt-app.service`) |

> **重要**: 生产环境 PG 的 `DATABASE_URL`、MinIO 凭证、`NEXTAUTH_SECRET` 必须与本地 dev 完全不同。dev 默认值(`minioadmin/minioadmin`、`postgres/postgres`)严禁用于生产。

## 部署须知

### 全新生产部署顺序

```bash
npx prisma migrate deploy           # 应用全部 migration(已合并到 main 不可删)
npm run seed                       # 系统管理数据(幂等): 5 角色 + system actor + 5 部门 + 17 类字典
npm run create-admin -- --employeeNo <工号> --name <真名> --email <公司邮箱> --password '<强密码>'
```

> `npm run seed` 只写系统管理数据,不依赖 ADMIN 账号,也不再 seed 业务数据(客户/合同/发票/回款走真实数据)。
> 工作流模板随 v0.3.0 工作流模块下线已移除,seed 不再写入。

**生产密码**:`create-admin` 强制 ≥ 8 字符,生产请用密码管理器生成的随机串。

### 阿里云 ECS 单主机部署

- 当前流程:**[docs/ops/deploy-current.md](docs/ops/deploy-current.md)**(日常部署只看这一份)
- 历史复盘:`docs/ops/deploy-history/`
- 一键回滚:`bash scripts/prod/rollback.sh`(默认切到上一版,`--list` 看历史)
- 远端触发:`./scripts/prod/remote-deploy.sh`(本地 Mac 通过 `~/Downloads/QT.pem` 触发)

日常更新(服务器 `/opt/qt`):

```bash
sudo -E ./scripts/prod/deploy.sh      # preflight → git pull → native build → compose up pg/minio → migrate deploy → release:publish → systemctl restart → smoke
```

v0.16.0 起应用为 **native systemd**(`qt-app.service`),不再 docker build;native build 复用 Turbopack `.next/cache` 增量,日常部署 30s–2min(v0.15.x docker 时期约 14min)。日志写到 `/var/log/qt-deploy.log`,应用日志用 `journalctl -u qt-app -f`。

### 备份与定时任务

- **本地 cron**:`bash scripts/prod/backup.sh` + crontab `0 2 * * *`
- **Vercel Cron**:`vercel.json` 已配 `POST /api/jobs/run-all` 每日 01:00 UTC,自动用 `CRON_SECRET` 鉴权
- **cron 健康检查**:`docs/ops/deploy-current.md` 中 `cron-healthcheck` 段

### 502 友好页

nginx 反代下上游异常时,由 `public/502.html` 静态页与 `app/502/page.tsx` 动态页两层兜底。完整配置见 [ops/nginx/qt-biz.conf](ops/nginx/qt-biz.conf)。

## 质量基线

基线刷新于 **v0.28.3(2026-12-17)**。

| 项 | 状态 |
|---|---|
| `npm run typecheck` | PASS，0 errors |
| `npm run lint` | PASS，0 errors / 0 warnings |
| `npm test` | 146 个测试文件 / 1201 用例全部 PASS，0 failed / 0 skipped |
| `npm run build` | PASS |
| `npm run test:e2e` | 327 个场景中 264 PASS / 63 intentional skipped / 0 failed / 0 did not run；Chromium 100 + 9 skipped、iPad 80 + 29 skipped、iPhone 84 + 25 skipped |
| Prisma schema / migrations | `schema.prisma` 与历史 migrations 未改；仅新增 `20261216_certificate_expiry_notice`，含 `qt_app` GRANT |
| `npx --yes knip@6.56.0 --no-progress` | Unused files 仅 4 个允许入口：`public/sw.js` 与三份 `scripts/data-quality/*.ts`；其余为既存 unused 报告 |

> 本轮均使用 Node 22 与隔离库 `qt_biz_baseline_c` 实测。E2E 保留三项目及专用认证覆盖；skipped 项来自显式 browser/viewport 条件，不计为通过。

## 最近更新

近期版本(另附更早的重要版本 v0.25.0),完整历史见 [CHANGELOG.md](CHANGELOG.md)。

### v0.31.1(2026-12-31)消息归档 qt_app GRANT 权限回填热修

上线后巡检发现 `MessageArchive` 历史建表迁移漏授运行账号 `qt_app` 表级权限，导致每小时消息归档与后台消息归档查询报 `42501 permission denied`（数据因事务回滚无丢失）。新增幂等 `GRANT ALL ON TABLE "MessageArchive" TO qt_app` 迁移补齐权限，不修改任何已提交历史迁移、不改表结构或业务数据。验证详情见 [CHANGELOG.md](CHANGELOG.md)。

### v0.31.0(2026-12-31)通知中心重构：统一实时与已读状态流、自适应消息流与公告阅读闭环

重构 `/messages` 与顶部通知抽屉：页面和抽屉共用自适应消息项（移动端不再横滑表格），支持四页签 URL 深链与前进后退、乐观标已读即时同步红点（不阻塞业务跳转）、跨组件并发已读去重和全局单次 SSE 协调；抽屉改游标加载更多。公告 Tab 去嵌套卡片与标准分页、单边生效期回填与字段级错误提示，并修复公告详情 RSC 崩溃、回执并发 422、SSE hub 跨 HMR 状态撕裂和游标首页无 `nextCursor` 四处真实缺陷。保留 v0.25.15 四页签产品收敛契约；DB schema / migrations、auth、storage 无变化。验证详情见 [CHANGELOG.md](CHANGELOG.md)。

### v0.30.5(2026-12-31)统计分析总览重构与五表同源导出

重构「统计分析 → 总览」（`/statistics/overview`，即工作台「统计报表」按钮与 `/statistics` 的默认落点；年度总结、账龄分析、业绩排行、异常数据四个专项子页保持原有专项设计并由顶部快捷入口互联）：统一默认本月区间，修复旧版「无参数时 KPI 全期、趋势近 365 天、新增客户误显示为全部客户」的不一致与非法日期 500 问题；KPI 区分区间流量（含同期对比）与时点未收发票余额；新增新签合同同群转化漏斗（避免区间流量相除误导）、区域/客户双维 Top+其余精确对账排行（点击即开同源明细抽屉）、类型/规模客户画像与逾期四桶速览。`GET /api/statistics/overview` 与 `export?type=overview` 共用同一采集与聚合，导出升级为 5 个 sheet 且合计与页面严格一致（移除误导「未回款额」行、原生数字单元格、截断时以其余行保合计）。钻取支持客户/区域过滤并新增 `/api/statistics/drilldown`。**DB schema / migrations、auth、storage 无变化**。详见 [CHANGELOG.md](CHANGELOG.md)。

### v0.30.4(2026-12-31)业务总览重构与应收/账龄口径治理

重建工作台「业务总览」：严格区分区间流量（新签合同、已开票净额、已回款及同期同进度对比、主趋势图）与时点存量（未收发票余额 = 逾期 + 未到期 + 异常隔离、生效合同累计履约、风险与行动中心），消除「区间开票减区间回款冒充未回款」「草稿/计划单混入同屏合计」「未到期误入 90+」「按镇街客户数漏计未填客户」等误导。支持自定义区间（手机端双单日期选择器）、KPI/行动/四桶/履约同源明细钻取抽屉（抽屉未分页合计与卡片严格一致）、按新签/按回款双 Top 榜，AI 经营解读默认折叠并跟随屏幕已展示区间；跨期加载/失败明确标注屏幕仍显示的旧区间。共享实时账龄同步补上基准日 ≤ asOf 与回款 `receivedAt <= asOf` 条件，新增 `position` 字段。修正文档「OPS 无金额」过时描述（按现行权限可见金额），非年度 AI 事实目录改用真实时点应收指标。**DB schema / migrations、auth、storage 无变化**。详见 [CHANGELOG.md](CHANGELOG.md)。

### v0.30.3(2026-12-30)全模块表单可用性治理：强制改密闭环与高频录入断点修复

修复全模块表单审计发现的核心断点并落地一批零迁移提效：打通强制改密（`/change-password` + 业务页面/API 双重拦截）与密码 72 UTF-8 字节统一规则，新建/重置密码兑现首次改密与旧会话失效，忘记密码改为直接联系管理员重置（不再签发无人可见的链接），用户接口全部剥离 `passwordHash`；修复回款发票下拉 400 为空、切合同留旧票、系统 `-PLANNED` 计划双轨残留、回款确认失败丢输入、发票附件删除死锁、员工档案连续保存误 409 与清空假保存、合同/开票取消失效与 SPA 返回错页、上传中静默丢文件；落地字段级错误回填、远程实体筛选、角色中英文搜索、全局搜索下钻同步与对账负数拒收/重复跳过/部分失败保留现场。发票编辑号按不可变契约改只读，订阅 UI 不恢复。**DB schema 无变化**。详见 [CHANGELOG.md](CHANGELOG.md)。

### v0.30.2(2026-12-30)修复测试库安全防线对 GitHub CI 临时库的兼容

新补的真实库写测试防线原先写死只认 `/qt_biz_ci_test`，导致在库名为 `/qt_biz` 的 GitHub Actions 一次性 service 库上拒绝执行。现统一为共享防线：本地仍严格只允许 `/qt_biz_ci_test`，仅对 `GITHUB_ACTIONS=true` 且 loopback 主机的临时库放行，并补 5 条边界单测。无 DB schema 变化，完整功能说明见下方 `v0.30.0`。

### v0.30.1(2026-12-30)修复 CI 附件上传测试暴露的存储桶校验顺序问题

修复 `v0.30.0` 全量 CI（无 MinIO 环境变量）暴露的 `presignUpload` 顺序问题：将合同参数与写权限校验前置到 `getBucket()` 之前，未配置 MinIO 时非法/越权上传也返回准确的 4xx 错误；附件测试为缺失的 `MINIO_BUCKET` 补测试桶名回退，原有用例不再静默早退且断言不放宽。无 DB schema 变化，完整【系统】菜单重构内容见下方 `v0.30.0`。

### v0.30.0(2026-12-30)【系统】菜单重构：参数在线治理、任务调度可视与数据生命周期闭环

本版将左侧「系统」重组为「系统概览 / 字典与参数 / 审计日志 / 回收与归档 / AI 用量与任务」5 个子菜单（`/admin` 按权限顺序落到首个可读子页，员工列表/角色权限/部门管理归入「员工管理」），「更新日志」移至右上角头像下拉 `/releases` 并支持展开自动标读、全部已读与阅读统计。23 项白名单参数（业务参数 10 项、留存治理 1 项、AI 策略 12 项）支持在线保存与恢复默认，按 DB > env > 默认三级回退并落审计，免重启生效（进程缓存 TTL 15s）。字典收敛为 5 类可维护 + 10 类系统只读 + 2 类历史归档，提供业务引用计数、停用中文保留与 Excel 预检导入/导出；回收与归档合并客户/合同/附件/公告 4 类业务回收与消息归档/回收，支持恢复冲突预检、父客户连带、同批附件与草稿恢复及信用代码释放，合同删除预检仅可确认级联未删附件、DRAFT 发票与 PLANNED 回款，其余状态一律硬阻碍。审计日志整合操作日志/安全审计/留存治理，支持登录锁定账号解锁与保留年限 3～10 年在线调整，超期日志先 gzip 上传 MinIO `audit-archive/` 经 HeadObject 校验并建 `ArchiveBatch` 后再按确切 id 分块删库（归档失败绝不删库）；定时任务统一落 `JobRun` 并接入健康探针、单飞保护与手动执行。AI 用量在明细超期清理前先按东八区已结束整天幂等聚合到 `AiUsageDailyStat` 再删并与现存明细无重叠合并，月度预算默认 `WARN`（页面横幅 + 同阈值当月一条 `AI_BUDGET_WARNING` 审计，不发站内信、不改 `MessageType`）可切 `BLOCK`（缓存命中免费放行，真实出站拦截恰好记 1 条失败日志且不重试），队列支持失败重试与唤醒；权限 A1 统一改用 `SYSTEM_OPS`/`SYSTEM_CONFIG`/`SYSTEM_DATA`/`AI_USAGE`（内置非 ADMIN 默认无新权限，非 ADMIN 历史持旧权限角色按迁移兼容映射，保留合同软删 ADMIN 守门），唯一新增迁移 `202612290001_system_menu_redesign` 四表均显式 `GRANT ALL ... TO qt_app`，不改写任何历史迁移或 `MessageType` 枚举。

### v0.29.0(2026-12-29)DeepSeek 应用重规划：合同原件智能与低效推送治理

基于生产真实使用与消息数据重排 DeepSeek 定位：上线两个月旧 AI 仅 2 人使用、3 次失败全是数字白名单误杀，周报 85 条全未读，而 91.4% 合同有 PDF 原件。本版新增合同 PDF 本地 OCR 缓存 + 新建/编辑「从附件识别预填」（页码引文硬校验、客户精确匹配、预览勾选确认后才写表单、走原保存接口）与合同详情「合同研判」（条款要点、服务端确定性一致性核查、可复制的占位符核验沟通草稿、按权限动作链接、质量反馈），替换旧薄摘要（旧接口 410）。经营解读改为事实占位符模板并展示引用指标。定时经营周报停发（历史保留）；续签与两类联动提醒改为 14 天冷却 + 变化触发（续签只发负责人）；自然语言搜索修复“去年Q3/50万/状态错配”等确定性错误。新增 2 个 DB 迁移（`ContractOcrResult`/`AiTask` 两表及用量列扩展，含 `qt_app` GRANT），Nginx 上传代理路径单独放宽到 25m，deploy 自动幂等同步 cron。

### v0.28.4(2026-12-28)DeepSeek 切换最新模型 deepseek-flash

经营解读、合同风险 AI 分析与每周经营周报统一改用 DeepSeek 官方现行模型 `deepseek-flash`（当前为 DeepSeek-V4.1-Flash-1214），替换已停止维护的旧别名 `deepseek-chat`。请求显式关闭 V4 默认思考模式以维持低延迟 JSON 输出；返回与用量日志记录上游真实模型名；成本估算单价同步更新为现行刊例。无 DB 变更；生产需同步更新 `.env` 的 `DEEPSEEK_MODEL` 并重启服务生效。

### v0.28.3(2026-12-17)源码目录分层与验证基线收尾

源码、服务、组件、测试与当前文档按路由和业务领域完成分层，删除旧通知 barrel、退役恢复脚本及 Docker 应用部署入口，保留既有业务行为与 native systemd 部署。数据库测试串行化并补齐 `CertificateExpiryNotice` migration；`schema.prisma` 与历史 migrations 不变。认证用户缓存改为同进程共享，发票详情在 session 就绪后才计算权限；E2E 基线修复覆盖真实认证、测试会话、SSE 等待和测试数据隔离。本地经营报告和脱敏恢复 runbook 保留在 ignored 的 `backups/` 归档中。

### v0.28.2(2026-12-16)操作日志 Excel 导出重做

操作日志改为服务端同步导出 Excel，保留当前筛选与排序，默认上限 5000 行；新增请求审计信息、变更字段列表及变更前后 JSON。ADMIN 增加操作日志导出权限，包含仅更新角色权限 JSON 的数据库迁移，无表结构变化。

### v0.28.1(2026-12-07)部门启用筛选修复

修复员工管理与部门管理共用 SWR 缓存键但数据结构不一致导致的切换 500，并修正 `includeInactive=false` 的解析，使“仅启用”正确排除停用部门。无 DB schema 变化。

### v0.28.0(2026-12-07)年度业绩总结

新增公司 / 个人年度总结:同比、月度趋势、团队 / 客户 / 区域 / 服务类型、续签和期末逾期应收集中呈现;PDF 提供 TopN 调节行,Excel 提供合同 / 开票 / 回款明细及全量总计。年度 AI 仅使用白名单聚合指标,strict-owner 与动态导出权限保持行级隔离。无 DB schema 变化。

### v0.27.1(2026-11-25)CI 供应链策略修复

`@types/node` 调整为 22.20.5,在保留 Vite 8 兼容性的同时满足 pnpm minimumReleaseAge 策略;不放宽供应链检查。frozen-lockfile 安装和 1168 个测试用例全部通过。

### v0.27.0(2026-11-25)AI 经营解读

工作台与统计总览新增按需经营解读:复用现有统计口径生成摘要、关键发现与跟进建议,不在页面加载时自动调用模型。新增用户 / 角色缓存隔离、出域字段最小化、AI 输出数字白名单和无 Key / 异常规则降级;经营周报复用同一服务并标记来源。同步修复 npm 类型依赖和并行测试 / E2E 稳定性。无 DB schema 变化。

### v0.26.0(2026-11-20)账龄与 Dashboard 契约清理

删除催收记录、法务状态和智能催款建议的 UI / API / 权限入口，账龄 Excel 同步删除两列历史催收字段；`DunningNote` 模型、历史 migrations 与数据保留，无 DB schema 变化。自动逾期提醒、合同详情预警与风险建议改用“跟进回款 / 回款跟进”。Dashboard 修复 SALES / EXPERT 镇街行级隔离、首次错误重试及刷新失败保留旧数据，并统一 DTO、四桶账龄与组件边界。验证详情和已知无关测试失败见 [CHANGELOG.md](CHANGELOG.md)。

### v0.25.15(2026-10-27)通知中心核心功能简化

用户通知中心收敛为「全部 / 未读 / 已读 / 公告」，保留查看、已读、SSE 和公告管理；移除高级筛选、批量操作、订阅设置、清空已读及归档/回收站用户入口。通知抽屉同步精简，后端 API、自动任务和管理员工具保持兼容，无 DB 变更。

### v0.25.14(2026-10-25)next 回退 16.2.12(生产构建 OOM)

v0.25.13 的 next 16.3.5 在生产机(3.5GB 内存)next build 持续 OOM,回退 next 至 16.2.12;vitest 4.1.11+vite 8 / mysql2 3.24 / sharp 0.35.4 / overrides 刷新等其余升级保留。生产机另加 swappiness=60 + zram 3G 压缩 swap。无 DB 迁移。
### v0.25.13(2026-10-25)依赖升级:next 16.3.5 / vitest 4.1.11 / vite 8

例行依赖升级(next / vitest+vite / mysql2 / sharp / overrides 刷新),无业务功能变化,无 DB 迁移。package-lock 与 pnpm-lock 同步刷新。
### v0.25.12(2026-10-21)公告已读回执 + AI 用量缓存 + 经营周报

三个新功能:公告已读回执(详情页自动上报,发布人/ADMIN/OPS 看已读名单与未读数,列表未读红点);AI 用量统计与结果缓存(统一 ai-client,sha256 缓存 24h TTL + 逐次调用 token/成本日志,新增 `/admin/ai-usage` 用量页);经营周报定时推送(每周一 09:00 给 ADMIN/FINANCE 发上周业绩+账龄+排行站内信附 xlsx,周幂等可退订可手动补跑)。含 3 个 DB 迁移(新表均含 GRANT qt_app)。

### v0.25.5(2026-09-05)系统-回收站页面重做

`/admin/trash` 按「简洁实用」重做:文案全走 i18n,新增类型筛选/关键词搜索/刷新工具栏,行选择 + 批量恢复。纯前端 UI 重构,后端 `/api/admin/trash` 与权限不变。

### v0.25.4(2026-09-05)面包屑与实际页面匹配修复

全量比对 46 个 `(app)` 页面路由与 header 面包屑映射,修复 `/admin/messages`、`/contracts/workbench`、`/admin/certificates/expiring`、`/admin/users/[id]/edit-profile` 4 处不匹配。

### v0.25.3(2026-09-05)系统-消息归档页面重做

`/admin/messages` 类型列/筛选改中文标签 + 语义色,归档月份筛选换 antd DatePicker,工具栏对齐通知中心风格。纯前端 UI 重构。

### v0.25.2(2026-09-05)消息类型中文标签补全

`lib/shared/status.ts` MESSAGE 映射补齐全部 23 个类型(8 个应用层类型 + 3 个已下线客户状态类型)的中文标签与语义色,归档/回收站历史数据不再回退显示英文枚举。

### v0.25.1(2026-09-05)messages 页面简洁实用重构

通知中心消息列表简化:分类筛选收敛为工具栏紧凑 Select,双栏改单列,未读改行内红点 + 标题加粗,移动端复用同一分类 Select。纯前端 UI 重构。

### v0.25.0(2026-09-05)通知中心:消息与公告模块重构(重要)

散在「消息与公告」分组下的消息中心、公告、更新日志三个入口重构为统一**通知中心**:`/messages` 单入口 + Tabs(消息/公告/回收站),公告管理能力并入公告 Tab;更新日志 `/releases` 移入「系统」分组(全员可见);旧路径 `/announcements` 保留重定向。

## 常见问题排查

### 本地开发

| 问题 | 原因 | 解决 |
|---|---|---|
| `npm run dev:setup` 报 PG 连接失败 | PostgreSQL 未启动 | `docker-compose -f docker-compose.postgres.yml up -d` |
| `npm test` 出现 Prisma 查询错误(423 skip/10 fail) | 本地数据库未运行 | 启动 PG 后重新跑 `npm test` 应全绿 |
| `docker compose -f` 报 "unknown shorthand flag" | 本机 Docker Compose v5.1.0 不支持该语法 | 改用 `docker-compose -f` 二进制 |
| `prisma migrate dev` 报 drift 冲突 | 本地 DB 已手动改过 schema | 参考 [docs/ops/db-bootstrap.md](docs/ops/db-bootstrap.md) |
| 新库跑迁移撞 42710 错误 | `20260630_message_type_enum_index` 的裸 `CREATE TYPE` 撞 `20260627` 预建 enum | `bash scripts/shared/migrate-deploy.sh` 自动处理 |
| `npm run build` 报 `docker-data/postgres` 权限 | 目录所有权不对 | `chown -R <user>:<group> docker-data/postgres` |
| `npm run typecheck` 报 `PrismaClientInitializationError` | client 未生成 | `npx prisma generate` |
| 首次部署报 `qt-app.service` 未安装 | 未复制 systemd unit | `sudo cp ops/qt-app.service /etc/systemd/system/ && sudo systemctl daemon-reload` |

### 生产部署

| 问题 | 原因 | 解决 |
|---|---|---|
| deploy.sh preflight 失败: 磁盘不足 | build cache 累计过大 | `docker builder prune -af --keep-storage 2GB` |
| deploy.sh preflight 失败: 内存不足 | 3.5GB 机器被其它容器占用 | 停 `mysql-fineui` 等无关容器 |
| 部署后 cron 静默失败 | cron 进程未启动或 `.env` 未 source | 检查 `/var/log/qt-cron.log`; deploy.sh 已加 cron 健康自检 |
| Native build OOM | 3.5GB 机器编译内存不够 | 增加 swap 或停其它容器; 或升级 4GB+ |
| 502 错误 | nginx 反代上游异常 | 检查 `journalctl -u qt-app -n 50`; `public/502.html` 为兜底页 |
| PG/MinIO 容器 unhealthy | 数据卷损坏或端口冲突 | `docker-compose -f docker-compose.postgres.yml restart` |

### 数据库

| 问题 | 原因 | 解决 |
|---|---|---|
| 新环境 migrate deploy 报错 | 未建 `qt_app` 角色 | 先执行 `CREATE ROLE qt_app BYPASSRLS NOLOGIN;` |
| 迁移漂移 (drift) | DB 与 migration 历史不同步 | 参考 [docs/ops/db-bootstrap.md](docs/ops/db-bootstrap.md) — 从 git 历史恢复迁移文件 |
| **注意** | 已合并到 main 的迁移文件**禁止删除、重命名或重写 SQL** | 破坏任一边都会让部署环境报 "migration not found" |

### 认证与权限

| 问题 | 原因 | 解决 |
|---|---|---|
| 登录页 401 / 500 | `NEXTAUTH_SECRET` 未设置或太短 | 设 ≥ 32 字符; 用密码管理器生成 |
| 登录后白屏 / 样式闪烁 | `AntdRegistry` 未包在最外层 | 检查 `app/layout.tsx` |
| SALES 看不到数据 | 应用层 `ownershipWhere` 未正确注入 | 检查 service 是否调用 `ownershipWhere(user)` |

> 更多历史事故复盘见 [docs/history/postmortem/](docs/history/postmortem/)。

## 安全提醒

- **不要**提交 `.env` / `docker-data/` / `backups/`(`.gitignore` 已守)
- 上传 / 下载走 Next.js 代理,MinIO 留在 `:9000` 内网,**不公网暴露**
- `npm run seed` 全量系统种子在干净环境手动跑,**不**随例行更新跑;日常 `deploy.sh` 不跑全量 `seed`/`seed-dicts`,只运行 `seed-roles --preserve-permissions` 补缺内置角色/system user,**不覆盖** DB 已有角色权限/名称/描述
- dev 默认账号(`minioadmin/minioadmin`、`postgres/postgres`)**仅本地用**,生产前必轮换
- `DEV_QUICK_FILL_PASSWORD` 仅供 `seed:dev-users`,**不要**在生产 `.env` 设置

## 相关文档

详细分类与阅读顺序见 **[docs/README.md](docs/README.md)**(文档地图)。下面是常用入口:

| 文档 | 用途 |
|---|---|
| [docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md) | 完整设计(v3,版本矩阵钉版) |
| [docs/architecture/RLS.md](docs/architecture/RLS.md) | 行级安全策略 |
| [docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md) | 用户手册 |
| [CHANGELOG.md](CHANGELOG.md) | 完整版本历史 |
| [docs/reference/project-summary.md](docs/reference/project-summary.md) | 项目总结 |
| [docs/ops/deploy-current.md](docs/ops/deploy-current.md) | 当前部署流程 |
| [docs/ops/db-bootstrap.md](docs/ops/db-bootstrap.md) | 数据库初始化 / 迁移漂移恢复 |
| [ops/README.md](ops/README.md) | 运维脚本说明 |
| [scripts/README.md](scripts/README.md) | 脚本说明 |

事故复盘与代码审查归档:

- [docs/history/postmortem/](docs/history/postmortem/)
- [docs/history/code-review/](docs/history/code-review/)
- [docs/history/security/](docs/history/security/)
- [docs/history/test-reports/](docs/history/test-reports/)

## 许可

本项目以 [MIT 许可证](LICENSE)发布。Copyright © 2026 yinchengchen-AI。

欢迎贡献 — 提 issue / PR 之前请先阅读 [docs/history/code-review/code-review-announcement.md](docs/history/code-review/code-review-announcement.md) 中的代码审查公告与 [AGENTS.md](AGENTS.md) 中的贡献指南。

---

## 更新说明

> **更新时间: 2026-09-09**

本次对 README.md 进行全面重构与更新，主要变更如下：

### 新增章节

| 章节 | 说明 | 行号 |
|---|---|---|
| **项目概述** | 新增项目定位、核心业务模块表格、技术亮点总结 | §1-2 |
| **核心功能说明** | 新增 7 大模块详细说明，含代码示例 | §3 |
| **环境配置** | 从部署须知中独立，新增环境对比表 | §7 |
| **常见问题排查 (FAQ)** | 新增 4 大类问题排查表（本地开发/生产部署/数据库/认证权限） | §10 |

### 优化章节

| 章节 | 变更说明 |
|---|---|
| **目录** | 新增"项目概述""核心功能说明""环境配置""常见问题排查"四个锚点 |
| **快速开始** | 修正 docker compose 命令（本机 v5.1.0 需 `docker-compose -f`） |
| **技术栈** | 保持与 package.json 同步 |
| **部署须知** | 保留原有内容，与"环境配置"分离 |
| **质量基线** | 保持 v0.25.6 基线数据 |
| **最近更新** | 保持 v0.25.0-v0.25.5 版本历史 |

### 文档一致性

| 检查项 | 结果 |
|---|---|
| package.json 版本 | ✓ 同步 v0.25.6 |
| docker-compose 命令 | ✓ 修正为本机可用语法 |
| 环境变量表 | ✓ 与 .env.example 一致 |
| 脚本速查 | ✓ 与 package.json scripts 一致 |
| 内部链接 | ✓ 全部验证有效 |

### 修改文件清单

| 文件 | 变更类型 | 说明 |
|---|---|---|
| `README.md` | 重构 | 新增项目概述、核心功能说明、FAQ，修正 docker 命令，统一 Markdown 格式 |

