# qt-biz 文档地图

本目录区分**持续维护的现行文档**与**只读历史记录**。查“现在系统怎么做”只看第一部分；历史计划、评审、事故和 CHANGELOG 旧版本段落用于追溯，不代表当前实现。

## 1. 持续维护文档（现行基线）

### 根目录与项目规则

| 文档 | 读者与用途 |
|---|---|
| [../README.md](../README.md) | 所有人：项目能力、本地启动、包管理现实、测试隔离库、部署入口 |
| [../AGENTS.md](../AGENTS.md) | 编码代理与贡献者：分层、编码规则、迁移硬规则、测试防线与发版闭环 |
| [../CLAUDE.md](../CLAUDE.md) | Claude Code 轻量入口，统一指向 `AGENTS.md` |
| [../CHANGELOG.md](../CHANGELOG.md) | 已发布版本的详细变更（历史段落不改写） |

### 架构、权限与界面

| 文档 | 内容 |
|---|---|
| [architecture/DESIGN-v3.md](architecture/DESIGN-v3.md) | 当前系统架构、领域模型、权限模型、状态机、核心校验、接口分组与系统治理（保留历史文件名，内容已对齐 v0.31.x） |
| [architecture/RLS.md](architecture/RLS.md) | PostgreSQL RLS 策略现状、`BYPASSRLS`、会话 context helper 与真实隔离边界 |
| [reference/frontend-ui.md](reference/frontend-ui.md) | 当前 UI 组件、设计 token、页面骨架、响应式、无障碍与 antd 6 注意事项 |
| [reference/encoding.md](reference/encoding.md) | Windows/macOS/Linux 终端、编辑器、浏览器与导出文件的编码排障 |

### 用户手册

- [user/USER_MANUAL.md](user/USER_MANUAL.md)：按当前侧边栏分组、头像菜单与角色权限编写的操作手册；不含已下线项目模块或旧版本流水账。运维人员排查服务器请转 `ops/` 文档。

### 运维与迁移

| 文档 | 场景 |
|---|---|
| [ops/deploy-current.md](ops/deploy-current.md) | 日常部署、远端 tmux 触发、回滚、Nginx 前置检查、全新 ECS 首次装机 |
| [ops/db-bootstrap.md](ops/db-bootstrap.md) | 新库初始化、`qt_app` 角色、两个 fresh DB 雷区、drift 恢复、schema 快照 |
| [ops/dictionary-maintenance.md](ops/dictionary-maintenance.md) | 字典各注册表差异、可维护边界、引用保护、导入导出与 23 项在线参数 |
| [ops/operations-runbook.md](ops/operations-runbook.md) | 日常巡检、健康探针、cron/备份/MinIO/systemd 排障、任务与参数异常处理 |

### 代码目录内的说明

- [../scripts/README.md](../scripts/README.md)：npm scripts 与 `scripts/` 各 CLI 参数、dry-run/apply 和危险级别。
- [../ops/README.md](../ops/README.md)：`ops/` 下 systemd、cron、Nginx 模板清单、安装位置与同步方式。
- [../ops/legacy/README.md](../ops/legacy/README.md)：2026-06 FineUI 迁移归档与历史脚本限制。
- [../prisma/migrations/README.md](../prisma/migrations/README.md)：66 个迁移完整索引、已知雷区与新增迁移规则。
- [../.env.example](../.env.example)：环境变量模板与逐项注释（提交前不含真实密钥）。

## 2. 历史档案（不随代码同步改写）

| 入口 | 内容 |
|---|---|
| [history/README.md](history/README.md) | 代码评审、事故复盘、安全审计、测试报告、早期项目总结与旧设计提案索引 |
| [superpowers/README.md](superpowers/README.md) | `superpowers/specs/` 与 `superpowers/plans/` 的历史设计稿/执行计划索引与说明 |
| [ops/deploy-history/README.md](ops/deploy-history/README.md) | v0.1.0～v0.13.7 部署记录与 docker 时代事故档案 |

阅读历史文档时注意：

- 文档顶部的“历史快照/历史档案”横幅标明其时间点；当时路径、包版本、角色权限、表结构可能与今天不同。
- 代码或测试注释中的 `spec §x` / `DESIGN-v3` 引用用于说明规则来源；若与当前代码冲突，**以当前代码、迁移和测试为准**，并同步修正持续维护文档。

## 3. 事实冲突时的判断顺序

1. **当前代码、数据库迁移与可复现测试**：尤其 `prisma/schema.prisma`、`prisma/migrations/`、`server/services/`、`server/jobs/registry.ts`、`lib/shared/system-config-schema.ts`。
2. **本页第 1 部分的持续维护文档**：它们必须随行为变更同步更新。
3. **`CHANGELOG.md` 最近版本说明**：记录某次发布时的契约变化；若之后又有修复，以更新版本与代码为准。
4. **历史方案/评审/事故文档**：只解释“当时为什么这样决定”，不作为现行配置或操作依据。

## 4. 文档维护规则

- **改行为必同步文档**：修改状态机、权限门、路由契约、环境变量、任务计划、部署步骤或参数默认值时，同一变更内更新受影响文档；历史 design/plan 不为追代码而改写正文。
- **不重复维护流水账**：版本变更写 `CHANGELOG.md`（发版前可跑 `npm run changelog:draft` 辅助），不要再把“vX.Y 更新了什么”整章塞进用户手册或架构设计。
- **保持单一真源**：贡献规则放 `AGENTS.md`（`CLAUDE.md` 只做指针）；部署细节放 `deploy-current.md`；命令参数放 `scripts/README.md`；其他文档链接过去，避免复制粘贴后各自过期。
- **路径与链接**：新文件名用小写 kebab-case（既有稳定入口 `DESIGN-v3.md`、`USER_MANUAL.md` 保留）；站内引用用相对路径并带 `.md`，不用本机绝对路径或失效书签。
- **命令与安全**：写入文档的命令、参数和默认值先对照脚本源码核实；危险命令标明 dry-run/备份/环境前提。绝不把真实密码、token、私钥、`.env`、`.deploy-target` 或生产 IP 凭据写进文档。
- **生成物**：`npm run db:snapshot` 生成的 `docs/db-schema-snapshot.sql` 已在 `.gitignore`，不要提交。
