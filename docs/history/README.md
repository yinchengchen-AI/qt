# 历史档案索引（`docs/history/`）

> 本目录只放**特定时间点的一次性记录**：代码评审、事故复盘、安全审计、测试报告、早期项目总结与已被取代的设计提案。它们帮助理解“当时发生了什么、为什么这么改”，**不代表当前系统规范、当前测试结果或待办事项**。
> 查当前系统怎么做，请回 [文档地图](../README.md)、[系统架构与业务设计](../architecture/DESIGN-v3.md) 或 [用户手册](../user/USER_MANUAL.md)。其他两类历史资料分别放在原位置：[历史设计与实施计划（superpowers）](../superpowers/README.md) 和 [历史部署记录（ops/deploy-history）](../ops/deploy-history/README.md)。

## 1. 代码评审（`code-review/`）

| 文件 | 当时时间/背景 | 阅读提示 |
|---|---|---|
| [code-review/code-review-announcement.md](code-review/code-review-announcement.md) | 2026-06 代码审查流程公告 | 当时的审查规则与流程通知，非现行 CI/分支保护配置 |
| [code-review/code-review.md](code-review/code-review.md) | 2026-06-09 P1 阶段代码审查报告 | 当时代码规模约 3.9k 行、18 表；报告里“OperationLog 未使用”等 P0 是**当时**发现项，后已陆续实现，不要当成当前缺口清单 |
| [code-review/phase-review.md](code-review/phase-review.md) | 早期 P2 + P3 阶段验收合并报告 | 由 2026-07 文档整理时合并两份阶段评审而来，阶段验收口径属当时基线 |

## 2. 事故复盘（`postmortem/`）

| 文件 | 主题 | 与当前机制的关系 |
|---|---|---|
| [postmortem/cron-silent-failure-postmortem.md](postmortem/cron-silent-failure-postmortem.md) | cron 长期静默失败复盘 | 催生 `/etc/cron.d/qt-jobs` 强制 `source .env`、日志落盘与 `cron-healthcheck.sh` 自检；当前自检命令用法以 [运维 Runbook](../ops/operations-runbook.md) 为准 |
| [postmortem/contract-fake-close-recovery.md](postmortem/contract-fake-close-recovery.md) | 合同“假完结”批量事故与恢复记录 | 历史宽限期自动强关早已移除，现行自动完结必须到期 + 双足额；文中一次性恢复脚本已退役，当前单合同恢复 API 见 [架构文档 §6.1](../architecture/DESIGN-v3.md)（页面无“重新打开”按钮） |

## 3. 安全审查与权限审计（`security/`）

| 文件 | 当时时间/背景 | 阅读提示 |
|---|---|---|
| [security/login-security-review-2026-07-11.md](security/login-security-review-2026-07-11.md) | 2026-07-11 登录安全加固审查 | 当时发现的登录限速、锁定、重置 token、Cookie 与密码问题及修复证据；正文中部分旧源码链接已修正指向当前文件位置，但“当时行号/状态”仍为历史快照。现行登录/锁定参数见 [架构文档 §4.1](../architecture/DESIGN-v3.md) |
| [security/permissions-audit-2026-08-02.md](security/permissions-audit-2026-08-02.md) | 2026-08-02 权限矩阵审计（配套 v0.18.0 权限重排） | 当时提出 `ROLE_PERMISSIONS` 为默认矩阵；后来 v0.18.3+ 改为 DB `Role.permissions` 真源 + read-open 浏览，文中“代码矩阵唯一真源/某些路径”等表述以现行架构 §4 为准 |

## 4. 测试报告（`test-reports/`）

| 文件 | 内容 | 使用边界 |
|---|---|---|
| [test-reports/playwright-e2e-report.md](test-reports/playwright-e2e-report.md) | 2026-06-09 早期前后端联调 Playwright 报告（当时 28 个场景） | 历史一次性报告，不代表当前 Vitest/Playwright 用例总数或通过情况。当前测试命令与安全隔离库要求见 [README](../../README.md) |

## 5. 早期项目总结与已归档提案（2026-12 文档重整移入）

| 新位置 | 原位置 | 为什么归档 |
|---|---|---|
| [project-summary-2026-06.md](project-summary-2026-06.md) | `docs/reference/project-summary.md`（更早为 `docs/PROJECT_SUMMARY.md`） | 内容是 2026-06 阶段总结 + v0.3.x / v0.5.x 增量附录与当时的“未来优化方向/已知缺口”，大量建议后来已完成或方案已变；保留作项目演进记录，不再放在 `reference/` 冒充当前摘要 |
| [designs/dictionary-redesign-proposal.md](designs/dictionary-redesign-proposal.md) | `docs/specs/dict-redesign.md` | 早期数据字典前端重设提案（含“待拍板”决策项与旧类目划分），已被后续多轮重构和 v0.30.0 正式字典注册表取代。现行 5 可维护 + 10 系统只读 + 2 归档边界见 [字典与参数维护说明](../ops/dictionary-maintenance.md) |

## 6. 旧文件名 / 旧路径查找对照

如果你从旧文档、代码注释或书签跳到一个不存在的路径，按下面找：

| 旧路径 | 现在去哪看 |
|---|---|
| `docs/DESIGN-v3.md` | [../architecture/DESIGN-v3.md](../architecture/DESIGN-v3.md)（文件名保留，内容已重写为当前基线） |
| `docs/RLS.md` | [../architecture/RLS.md](../architecture/RLS.md) |
| `docs/USER_MANUAL.md` | [../user/USER_MANUAL.md](../user/USER_MANUAL.md)（已重写，去掉项目/旧状态机等章节） |
| `docs/PROJECT_SUMMARY.md` / `docs/reference/project-summary.md` | [project-summary-2026-06.md](project-summary-2026-06.md)（历史快照） |
| `docs/reference/design-system-alignment.md` | 已改名为 [../reference/frontend-ui.md](../reference/frontend-ui.md) 并重写为当前前端规范；旧落地报告原文可用 `git log --all -- docs/reference/design-system-alignment.md` 查历史版本 |
| `docs/specs/dict-redesign.md` | [designs/dictionary-redesign-proposal.md](designs/dictionary-redesign-proposal.md)（历史提案）；现行规则看 [../ops/dictionary-maintenance.md](../ops/dictionary-maintenance.md) |
| `docs/db-bootstrap.md` | [../ops/db-bootstrap.md](../ops/db-bootstrap.md) |
| `docs/CODE_REVIEW*.md`、`docs/P2_REVIEW.md`、`docs/P3_REVIEW.md` | 本目录 `code-review/` 下三个合并/重命名后的文件 |
| `docs/login-security-review-2026-07-11.md`、`docs/contract-fake-close-recovery.md`、`docs/cron-silent-failure-postmortem.md` | 本目录 `security/` 与 `postmortem/` 下对应文件 |

更早期的 2026-07-13 整理执行过程（含当时逐项任务清单与移动表）原样保存在历史计划 [../superpowers/plans/2026-07-13-docs-cleanup-plan.md](../superpowers/plans/2026-07-13-docs-cleanup-plan.md)，仅作档案，不需要再按其中的 checkbox 执行（那次任务早已完成，当时的工具目录审计/删除清单也不代表现状）。

## 7. 历史档案维护原则

- **不改写历史结论**：复盘、审计和阶段评审保留当时数字、评分和判断（即便后来证明理解有偏差，也通过新增更正说明或当前文档澄清，而不是偷偷改得像从来没错过）。
- **只做两类维护**：① 给文件顶部加“历史档案”标识与回现行文档的链接；② 修复因目录重组导致的相对链接失效（源码文件路径移动时更新链接目标，不改当时正文描述）。
- 新产生的一次性事故复盘、专项审计或阶段性报告，直接放进 `docs/history/<分类>/` 并带日期或版本标识，同时在本索引登记一行；不要混进 `docs/architecture/` 或 `docs/reference/`。
