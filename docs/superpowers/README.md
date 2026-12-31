# 历史设计与实施计划归档（`docs/superpowers/`）

> **这里全部是历史快照，不是当前规范或待办任务清单。** 这些文件主要是 2026-06 至 2026-12 间使用规划工作流产出的设计稿（`specs/`）和执行计划（`plans/`），反映的是**写作当天**的需求设想、包版本、表结构和目录布局。
> 查当前系统行为请读 [文档地图](../README.md)、[系统架构与业务设计](../architecture/DESIGN-v3.md)、[用户手册](../user/USER_MANUAL.md) 和 [CHANGELOG](../../CHANGELOG.md)；事故复盘、评审与测试报告在 [../history/README.md](../history/README.md)。

## 1. 为什么不把这些文件移动进 `docs/history/`

- 代码与测试注释中直接写了 `docs/superpowers/specs/...` 路径（例如合同风险评分/工作台代码注释、`risk-score-snapshot-schema.test.ts`、`milestones-removed.test.ts` 的关联 spec 注释），部分外部书签也指向这里。
- `plans/` 与 `specs/` 之间大量使用 `../specs/...`、`../plans/...` 相对链接互相引用。整体保留目录路径可让所有内部链接和代码注释不失效。
- 作为替代，每个计划/设计稿文件顶部 H1 下方都有统一的“**历史快照**”横幅，直接点进去也能一眼看出它不是现行规范。

## 2. 阅读时如何判断它现在还有没有用

1. **先看你查的主题有没有持续维护文档**：有的话以持续维护文档 + 当前代码为准，历史 spec/plan 只用来查“当初为什么这么设计”。
2. **特别注意被后续产品决策明确推翻的方案**，最常见的几处：

   - 早期最小项目管理（PM workflow）、项目 7 态、里程碑、企业资产库 → 模块已在 v0.3.x DROP。
   - 客户状态自动化 / 5 态客户状态机 → 已在 v0.5.0 DROP，`Customer` 无 `status`。
   - 消息中心 v2 早期的“订阅设置、多视图筛选、用户侧回收站/归档”等入口 → 后端部分表/API 保留，但 `/messages` 产品在 v0.25.15 收敛、v0.31.0 再次确认为**全部/未读/已读/公告四页签**，刻意不展示订阅/批量/回收站入口。
   - 2026-08 合同深化里的旧 LLM 风险/周报设想 → 后续 `2026-12-29-deepseek-application-replan` 与 v0.29.x 实现重新规划了 OCR/要素提取/研判/经营解读；经营周报定时推送现已 410 停用。
   - 早期 `R-01～R-16` 连续编号与 `Project` 联动校验 → 现行有效编号稀疏（见架构文档 §6.5），不要拿历史 R-05/R-06 建新项目校验。

3. **任务勾选状态不代表当前测试状态**：plan 里的 `- [x]` 只说明当时那个任务执行过；后续重构可能已改写文件路径与逻辑。

## 3. 文件索引

### 执行计划 `plans/`（21 篇）

| 文件 | 当时 H1 标题 | 当前阅读提示 |
|---|---|---|
| [2026-06-24-qt-biz-service-refactor.md](plans/2026-06-24-qt-biz-service-refactor.md) | qt-biz 五模块 service 层主题重构 Implementation Plan | 早期 service 分层重构计划（已执行，后续源码目录又在 2026-12 重组）；不要按其中旧文件路径找当前代码。 |
| [2026-06-25-employee-profile-redesign.md](plans/2026-06-25-employee-profile-redesign.md) | 员工档案功能彻底重做 Implementation Plan | 5 子表 + 5 步档案向导与证书提醒方案（已落地，后续又修复并发/字段清空/权限细节）；现行操作见用户手册 §11.3。 |
| [2026-06-29-customer-status-deprecation.md](plans/2026-06-29-customer-status-deprecation.md) | 客户状态机下线 (Customer Status Machine Deprecation) Implementation Plan | 客户状态机下线方案（v0.5.0 已实施）；当前 `Customer` 无 status，跟进 API 410。 |
| [2026-07-13-docs-cleanup-plan.md](plans/2026-07-13-docs-cleanup-plan.md) | 项目文档整理与无用文件清理实施计划 | 2026-07-13 首次文档清理方案/执行记录（当时已完成）；后续目录又有调整，文件移动对照见 [history/README](../history/README.md)。 |
| [2026-07-13-qt-biz-full-code-review.md](plans/2026-07-13-qt-biz-full-code-review.md) | qt-biz 全项目代码审查与修复计划 | 当时的全量代码审查执行计划，不是当前安全或质量审计结论。 |
| [2026-08-02-permissions-dictionary-redesign.md](plans/2026-08-02-permissions-dictionary-redesign.md) | 角色权限重排 + 数据字典优化 实现计划 | v0.18 前后权限/字典重设计；后续演进为 DB `Role.permissions` 真源、业务读开放与 v0.30 新资源矩阵，现行见架构 §4 与字典维护文档。 |
| [2026-08-10-global-search.md](plans/2026-08-10-global-search.md) | 全局搜索实现计划 | 全局搜索方案（已落地并修复 NL 状态域等问题）；现行 2～50 字、四组 Top5 与本地 NL 规则见架构 §8.4。 |
| [2026-08-18-phase1-contract-workbench.md](plans/2026-08-18-phase1-contract-workbench.md) | Phase 1：个人合同工作台实现计划 | 合同工作台与概览阶段计划（已落地并迭代）；现行说明见用户手册 §4、§5。 |
| [2026-08-18-phase15-phase3-renewal-linkage.md](plans/2026-08-18-phase15-phase3-renewal-linkage.md) | Phase 1.5 续签跟进 + Phase 3 联动自动化补盲 — 实现计划 | 续签链路与联动阶段计划（`renewedFromId` 等已落地）；现行续签创建规则（新合同草稿且不复制附件）见用户手册 §4.2。 |
| [2026-08-18-phase2-contract-risk-engine.md](plans/2026-08-18-phase2-contract-risk-engine.md) | Phase 2 合同风险预警引擎 — 实现计划 | 五维风险评分与快照引擎计划（已落地）；现行权重/阈值见架构 §9.4。 |
| [2026-08-18-phase4a-risk-report.md](plans/2026-08-18-phase4a-risk-report.md) | Phase 4a 规则引擎风险报告 — 实现计划 | 风险报告展示阶段方案（风险报告与抽屉已落地）。 |
| [2026-08-19-phase4b-ai-analysis.md](plans/2026-08-19-phase4b-ai-analysis.md) | Phase 4b LLM 增强（DeepSeek）— 实现计划 | **部分方案已被取代**：当时合同 AI 分析方案后续被 2026-12-29 DeepSeek 重规划及 v0.29 OCR/预填/研判/经营解读实现替代；不要按其中旧模型或调用方式开发。 |
| [2026-08-19-phase5-mobile-pwa.md](plans/2026-08-19-phase5-mobile-pwa.md) | Phase 5 移动端适配 + PWA — 实现计划 | 移动适配与 PWA 壳缓存方案（manifest、底部导航与 `public/sw.js` 已落地；SW 不拦截 API、不做离线写）。 |
| [2026-12-16-source-tree-reorganization.md](plans/2026-12-16-source-tree-reorganization.md) | qt-biz 源码目录重构与过期文件清理 Implementation Plan | 2026-12 源码目录重组方案/执行稿（`app/lib/server` 现代分层源于此；后续新增文件以仓库现状为准）。 |
| [2026-12-29-system-redesign-00-index.md](plans/2026-12-29-system-redesign-00-index.md) | 【系统】菜单重构实施计划总索引（System Menu Redesign Plans Index） | 系统治理重构总索引计划（主体在 v0.30.0 及后续小版本落地）；现行契约以架构 §10、字典维护与用户手册 §12 为准。 |
| [2026-12-29-system-redesign-01-foundation.md](plans/2026-12-29-system-redesign-01-foundation.md) | 系统菜单重构 Batch 1（权限与数据/任务/参数底座） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |
| [2026-12-29-system-redesign-02-menu-releases.md](plans/2026-12-29-system-redesign-02-menu-releases.md) | 系统菜单重构 Batch 2（菜单骨架与更新日志迁移） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |
| [2026-12-29-system-redesign-03-dictionary-params.md](plans/2026-12-29-system-redesign-03-dictionary-params.md) | 系统菜单重构 Batch 3（数据字典与业务参数） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |
| [2026-12-29-system-redesign-04-trash-archive.md](plans/2026-12-29-system-redesign-04-trash-archive.md) | 系统菜单重构 Batch 4（回收与归档） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |
| [2026-12-29-system-redesign-05-audit-retention.md](plans/2026-12-29-system-redesign-05-audit-retention.md) | 系统菜单重构 Batch 5（审计日志与留存治理） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |
| [2026-12-29-system-redesign-06-ai-overview-release.md](plans/2026-12-29-system-redesign-06-ai-overview-release.md) | 系统菜单重构 Batch 6（系统概览、AI 用量与任务、收束发版） Implementation Plan | 系统菜单/治理重构分批执行计划（v0.30.0 主体落地，后续有权限合并保留与参数修正）；勾选状态只代表当时执行进度。 |

### 设计稿 `specs/`（不含 `_archive/`）（15 篇）

| 文件 | 当时 H1 标题 | 当前阅读提示 |
|---|---|---|
| [2026-06-24-qt-biz-service-refactor-design.md](specs/2026-06-24-qt-biz-service-refactor-design.md) | qt-biz 五模块 service 层主题重构设计 | 早期 service 分层重构计划（已执行，后续源码目录又在 2026-12 重组）；不要按其中旧文件路径找当前代码。 |
| [2026-06-25-employee-profile-redesign-design.md](specs/2026-06-25-employee-profile-redesign-design.md) | 员工档案功能彻底重做设计 | 5 子表 + 5 步档案向导与证书提醒方案（已落地，后续又修复并发/字段清空/权限细节）；现行操作见用户手册 §11.3。 |
| [2026-06-29-customer-status-deprecation.md](specs/2026-06-29-customer-status-deprecation.md) | 客户状态机下线 (Customer Status Machine Deprecation) | 客户状态机下线方案（v0.5.0 已实施）；当前 `Customer` 无 status，跟进 API 410。 |
| [2026-07-04-employee-performance-pdf-design.md](specs/2026-07-04-employee-performance-pdf-design.md) | 员工业绩 PDF 导出重设计 | 员工业绩 PDF/打印导出设计（业绩排行已提供打印导出）；现行见用户手册 §9.4。 |
| [2026-07-13-docs-cleanup-design.md](specs/2026-07-13-docs-cleanup-design.md) | 项目文档整理与无用文件清理方案 | 2026-07-13 首次文档清理方案/执行记录（当时已完成）；后续目录又有调整，文件移动对照见 [history/README](../history/README.md)。 |
| [2026-07-29-changelog-auto-publish-design.md](specs/2026-07-29-changelog-auto-publish-design.md) | 更新日志(AppRelease)自动发布 — 设计 | 更新日志自动发布方案（已落地并演进）；当前唯一写路径 `publish.ts`、只读 API 与幂等规则见 `scripts/README.md`。 |
| [2026-08-02-permissions-dictionary-redesign-design.md](specs/2026-08-02-permissions-dictionary-redesign-design.md) | 角色权限重排 + 数据字典优化 设计文档 | v0.18 前后权限/字典重设计；后续演进为 DB `Role.permissions` 真源、业务读开放与 v0.30 新资源矩阵，现行见架构 §4 与字典维护文档。 |
| [2026-08-10-global-search-design.md](specs/2026-08-10-global-search-design.md) | 全局搜索设计文档 | 全局搜索方案（已落地并修复 NL 状态域等问题）；现行 2～50 字、四组 Top5 与本地 NL 规则见架构 §8.4。 |
| [2026-08-18-contract-deepening-roadmap-design.md](specs/2026-08-18-contract-deepening-roadmap-design.md) | 合同管理深化路线图设计 | 合同深化总路线（P1～P5 分期设计）；部分阶段落地后又被风险与 AI 重规划调整，勿当成当前未完成路线图。 |
| [2026-10-27-messages-archive-recycle-design.md](specs/2026-10-27-messages-archive-recycle-design.md) | 消息归档与回收站 v0.24.0 设计文档 | 消息归档与回收后端机制（`MessageArchive`、软删任务与管理端面板在用）；普通用户 `/messages` 刻意不提供归档/回收 Tab。 |
| [2026-10-27-messages-v2-design.md](specs/2026-10-27-messages-v2-design.md) | 消息中心 v2 设计文档 | 消息中心 v2 方案；`MessagePreference` 等后端保留，但 `/messages` 用户 UI 在 v0.25.15 收敛、v0.31.0 再次确认为四页签并隐藏订阅/高级筛选/批量入口。 |
| [2026-12-16-source-tree-reorganization-design.md](specs/2026-12-16-source-tree-reorganization-design.md) | qt-biz 源码目录重构与过期文件清理设计 | 2026-12 源码目录重组方案/执行稿（`app/lib/server` 现代分层源于此；后续新增文件以仓库现状为准）。 |
| [2026-12-29-deepseek-application-replan-design.md](specs/2026-12-29-deepseek-application-replan-design.md) | DeepSeek 应用重规划设计（v0.29.0 实施基线与后续门槛） | DeepSeek 应用重规划（现行 OCR/提取/研判/报告 profile 与预算治理的基础设计）；模型 ID 与 23 项在线参数以 `env.ts`、`profile.ts`、`CONFIG_SPECS` 为准。 |
| [2026-12-29-system-menu-redesign-design.md](specs/2026-12-29-system-menu-redesign-design.md) | 系统菜单重构设计方案（System Menu Redesign） | 系统菜单重构设计稿（v0.30.0 落地并后续热修/权限调整）；现行规则以代码、架构 §4/§10 和字典维护文档为准。 |
| [2026-12-30-form-usability-exploration.md](specs/2026-12-30-form-usability-exploration.md) | 全模块表单填写体验探索与改进路线图 | 表单可用性探索与实施回执（对应 v0.30.2～v0.30.3 前后的表单修正过程档案）。 |

### 更早期已废弃原稿 `specs/_archive/`（3 篇）

| 文件 | 当时 H1 标题 | 当前阅读提示 |
|---|---|---|
| [2026-06-22-minimal-pm-workflow-design.md](specs/_archive/2026-06-22-minimal-pm-workflow-design.md) | 项目管理 + 工作流引擎 — 最简化 (乙档) 设计文档 | **完全过时**：早期最小项目管理/工作流方案；Project 与工作流表已在 v0.3.0 DROP。 |
| [2026-06-22-minimal-pm-workflow-plan.md](specs/_archive/2026-06-22-minimal-pm-workflow-plan.md) | 项目管理 + 工作流引擎最简化 (乙档) Implementation Plan | **完全过时**：早期最小项目管理/工作流方案；Project 与工作流表已在 v0.3.0 DROP。 |
| [2026-06-28-customer-status-automation.md](specs/_archive/2026-06-28-customer-status-automation.md) | 客户状态机自动化 (Customer Status Machine Automation) | **已废弃**：v0.4 客户状态自动化设计，次日 v0.5.0 即下线 `Customer.status`；仅保留追溯。 |

## 4. 未来再写方案/计划的约定

- 仓库不强制每个小改动都写 superpowers spec/plan。只有跨多模块、高风险或需要事先拍板的方案才写，避免 `docs/` 再次堆积上千行未归档执行稿。
- 若继续使用该工作流目录，文件名带日期 `YYYY-MM-DD-<kebab-topic>.md`（放 `specs/` 或 `plans/`），并在 H1 下方写明**当前状态**（草稿 / 已实施，对应版本 tag / 已废弃，原因与替代文档链接 / 部分实施，未做范围）。
- 实施完成后把**仍有效的设计约束**提炼进持续维护文档（`docs/architecture/`、`docs/ops/` 等），spec/plan 原稿保留历史快照不再逐版本追改；在本 README 的提示列补充“已实施于 vX.Y / 已被哪份文档取代”。
