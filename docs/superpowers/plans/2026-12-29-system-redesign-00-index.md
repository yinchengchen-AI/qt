# 【系统】菜单重构实施计划总索引（System Menu Redesign Plans Index）

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

本索引组织 `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md` 的全部实施计划。

**Goal:** 将【系统】菜单重构为 5 个管理员功能模块（系统概览、字典与参数、审计日志、回收与归档、AI 用量与任务），更新日志移至头像下拉，并补齐参数在线治理、任务调度记录、数据生命周期与 AI 预算能力，最终统一发 `v0.30.0` 上线。

## 计划拆分与执行顺序（严格按 01 → 06 顺序执行）

由于 6 个批次共享数据迁移、参数引擎、任务执行器、权限资源和通用表单组件，且已确认采用 **S1（一次发版）** 节奏，拆为 6 份按计划依赖顺序衔接的子计划；每份内部任务可独立 TDD、测试和 commit，全部完成后在 06 统一发版部署：

| 顺序 | 计划文件 | 核心交付物 | 独立验证 |
| --- | --- | --- | --- |
| 01 | `2026-12-29-system-redesign-01-foundation.md` | 4 个新 `RESOURCE` + 权限矩阵丢 `RECONCILIATION` 修复；4 张新表迁移（`GRANT qt_app`）与 `Role.permissions` / 信用代码部分唯一索引 / `LOGIN_FAIL` 订正；`SystemConfig` 参数引擎（23 项白名单）；`JobRun` 执行器与任务注册表；`job-auth` 双通道与 `/api/jobs/*` 统一；任务管理 API | `typecheck` + `lint` + `vitest`；本地 `prisma migrate deploy` 与 `qt_app` 权限验证 |
| 02 | `2026-12-29-system-redesign-02-menu-releases.md` | 侧栏新 5 菜单与面包屑；头像下拉更新日志带 SWR 未读角标；`/admin` 按权限跳转；`/admin/system` 权限壳页；更新日志自动已读闭环、`全部已读`、筛选与只读阅读统计 | 菜单纯函数与重定向单测、`tsc`、Vitest |
| 03 | `2026-12-29-system-redesign-03-dictionary-params.md` | 字典注册表 5/10/2 三组；`requireDictManage` 兼容权限；全量 labelMap 与停用 label 全局显示修复；引用计数与明细；事务批量启停；Excel 导入导出模板；变更记录；共享 `ConfigValueInput` / `ConfigScopePanel`；`scope=system` 参数全部接入消费点免重启 | 字典导入解析/权限/引用单测、参数消费测试、`tsc` |
| 04 | `2026-12-29-system-redesign-04-trash-archive.md` | 信用代码未删查重；软删 reason/cascade 钩子；合同级联软删与预检弹窗；附件软删补审计；4 实体回收站精确分页与删除人/原因；安全恢复预检、事务恢复与连带子项恢复；消息权限收口 `SYSTEM_DATA` 与留存规则预览；前端三 Tab 与 `/admin/messages` 重定向 | 含真实 PG 集成测试 `tests/api/trash-redesign.test.ts` 在内的 Vitest、`tsc` |
| 05 | `2026-12-29-system-redesign-05-audit-retention.md` | 登录失败写 `FAILURE`；`buildOperationLogWhere` `AND` 结构（含 `requestId`/`preset`/`dictCategory`）与可读名合并修复；安全审计统计排行与一键解锁；日志先归档 MinIO 校验后按 id 删库与代理下载；`audit-log-archive` 注册与 `audit-cleanup.sh` 改造；审计三 Tab 前端 | MinIO 失败绝不删库测试、下载权限测试、全量 Vitest |
| 06 | `2026-12-29-system-redesign-06-ai-overview-release.md` | 健康探针与 `backup.sh` 状态文件；AI 日聚合同事务幂等清理；单价/开关/限额/日上限参数化；日+月预算引擎与 `assertAiReady` 统一收口；看板合并趋势分摊接口与队列管理 API；系统概览与 AI 三 Tab 前端；三端 E2E；文档/CHANGELOG、`npm version minor`、push、`remote-deploy.sh` 部署与线上验证 | 全量 `typecheck`/`lint`/`test`、`SKIP_ENV_VALIDATION=1 npm run build`、三端 E2E、线上 smoke |

## 执行前准备（Worktree / 分支与环境约定）

- 建议新建专用分支（或按 `superpowers:using-git-worktrees` 技能创建隔离 worktree）集中实施，例如分支 `feat/system-menu-redesign`，实施期间 commit 均在本地该分支累积，收束时在 Batch 6 Task 11 合并/推送到 `main` 前按用户选择的执行策略合入 `main`（禁止 force push）。计划文件中各 Task 的 commit message 均已给出。
- **迁移与本地开发库**：本地 docker 容器 `qitai-postgres`（5432）与 `qitai-minio`（9000/9001）需在运行状态；数据库迁移一律用 `npx prisma migrate deploy` 或 `bash scripts/shared/migrate-deploy.sh`，**禁止 `prisma migrate dev`**；绝不修改 `prisma/migrations/` 下任何历史已提交迁移。
- **中间态测试原则**：各批次按顺序推进时，不预先修改依赖后一批产物的文件（例如 `/admin/messages/page.tsx` 到 Batch 4 才替换为重定向，避免提前丢失迁移源码；`buildOperationLogWhere` 在 Batch 3 先以不破坏原结构的方式加 `dictCategory`，Batch 5 再升级为 `AND` 数组结构并覆盖兼容测试）。Batch 2 建立的 `/admin/system` 壳页在 Batch 6 Task 7 被完整组件替换。
- **权限安全红线**：本次【系统】范围内严禁保留或新增 `roleCode === "ADMIN"` 硬编码拦截（业务本身的 `softDeleteContract` 管理员限制与用户本人消息权限除外）；密钥绝不入 `SystemConfig` 或前端。
- **跨计划公共接口一致性**：后续批次直接消费 Batch 1 的 `ensureConfigFresh` / `getConfig` / `writeConfigOverrides` / `resetConfigOverrides` / `listConfigsByScope` / `executeJob` / `JOB_DEFINITIONS` / `getJobDefinition`，Batch 3 的 `ConfigScopePanel`（含 `scope`、`groupFilter`、`readOnly`、`onSaved` 可选 props）和 `ConfigValueInput`。`ConfigScopePanel` 在 Batch 3 Task 6 定义了 `readOnly` prop，Batch 5 Task 5 定义了 `onSaved` 可选 prop——两者都在 Batch 3/5 各自阶段加入 props 类型，Batch 6 使用时两者均已存在。
