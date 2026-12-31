# PostgreSQL RLS 与应用层隔离现状

> 最近核对：2026-12-31（代码基线 v0.31.1）。本文说明数据库里**真实存在**的 RLS 策略、为什么它们目前不承担主隔离，以及修改权限代码时应遵守的规则。

## 一句话结论

**当前 qt-biz 的业务隔离主防线是应用层 service（`requirePermission`、角色硬门、`assertRecordWritable`、`ownerEq`/`ownerViaContract` 和附件 ACL），不是 PostgreSQL RLS。** 早期迁移留下的 4 张表 RLS policy 仍在数据库里，但在常见部署连接下会被 `BYPASSRLS` 或超级用户身份旁路；即使强制应用 RLS，旧 policy 也与后来的“业务读开放 + EXPERT 角色”规则不一致。

## 1. 数据库里实际保留了什么

来源：`prisma/migrations/20260614_init/migration.sql` 的 `ROW LEVEL SECURITY` 段，以及后续 DROP/策略迁移。

| 表 | 当前迁移链状态 | policy 名 | policy 核心条件 |
|---|---|---|---|
| `Customer` | 表存在，`ENABLE ROW LEVEL SECURITY` | `customer_sales_isolation` | `app.bypass_rls='on'`，或 `app.user_role='SALES'` 且 `ownerUserId = app.user_id`，或 `app.user_role IN ('ADMIN','FINANCE','OPS')` |
| `Contract` | 表存在，`ENABLE ROW LEVEL SECURITY` | `contract_sales_isolation` | 同上（按合同自身 `ownerUserId`） |
| `Invoice` | 表存在，`ENABLE ROW LEVEL SECURITY` | `invoice_sales_isolation` | `bypass` 或 `ADMIN/FINANCE/OPS`，或 `SALES` 且存在 `contract.ownerUserId = app.user_id` 的父合同 |
| `Payment` | 表存在，`ENABLE ROW LEVEL SECURITY` | `payment_sales_isolation` | 同 Invoice（通过 `contractId` 关联父合同） |
| `Project` | 表已 DROP | 随表 DROP | 不再存在 |
| `Attachment` | 表存在，早期资产策略已清理 | 原 `attachment_asset_open_read` 在 `20260628_drop_company_assets` 中 DROP，后续未再为 Attachment 建通用 policy | 当前附件 ACL 完全由应用层 `canReadAttachment` / `presignUpload` / `softDeleteAttachment` 实现 |
| 其余新表（消息、字典、SystemConfig、JobRun、AI、对账等） | 未 `ENABLE ROW LEVEL SECURITY` | 无 | 依赖表级 `GRANT ... TO qt_app` + service 权限检查 |

这些 `CREATE POLICY` **只写了 `USING`，没有单独写 `WITH CHECK`**。PostgreSQL 在未指定 `WITH CHECK` 时会对写操作回退使用 `USING` 表达式，但前提是查询真的受 RLS 约束（角色非 `BYPASSRLS`，且不是绕过 RLS 的表 owner/超级用户等情形）。

## 2. 为什么 RLS 现在没有兜住所有请求

### 2.1 数据库连接角色会旁路 RLS

- 项目规范与迁移 GRANT 中的角色是 `qt_app`，属性为 `BYPASSRLS`。`BYPASSRLS` **旁路 RLS policy**，但不旁路表级 `SELECT/INSERT/UPDATE/DELETE` GRANT（缺 GRANT 照样 `42501`）。
- CI 和全新库引导文档常执行 `CREATE ROLE qt_app BYPASSRLS NOLOGIN;`：这只用于满足历史迁移里无保护的 `GRANT ... TO qt_app`，`NOLOGIN` 角色本身**不能用密码建立数据库连接**，只能由超级用户 `SET ROLE` 或做权限对象归属。
- 生产历史装机方式（见 `docs/ops/deploy-history/`）则创建 `CREATE USER qt_app WITH PASSWORD ... BYPASSRLS`（`CREATE USER` 默认带 `LOGIN`）作为 `DATABASE_URL` 的运行时连接用户。若你的环境沿用了该模式，运行时 `qt_app` 同样 `BYPASSRLS`。
- 本地 `.env.example` 的 `DATABASE_URL` 使用 `qitai`（本地 Postgres 容器初始超级用户），超级用户同样绕过普通 RLS 策略。

### 2.2 事务 context 只在少数路径设置

`server/db/rls.ts` 提供：

| 函数 | 行为 |
|---|---|
| `applyRlsContext(tx, user)` | 在事务内用参数化 `SELECT set_config(name, value, true)` 设置 `app.user_id`、`app.user_role`，并设 `app.bypass_rls='off'`（第三参 `true` = `SET LOCAL`，只在当前事务有效，防连接池串会话） |
| `bypassRlsContext(tx)` | 在事务内设 `app.bypass_rls='on'`，清空 `app.user_id` / `app.user_role` |
| `rlsTransaction(prisma, user, fn)` | 开启 `prisma.$transaction`，先 `applyRlsContext` 再执行回调 |

当前代码搜索 `rlsTransaction` 的业务调用点只有 `createCustomer`（`server/services/customer/crud.ts`）使用了它；列表、详情、更新、统计和大部分写事务直接跑普通 Prisma 查询，没有在每个事务前设置 `app.user_id/app.user_role`。若连接角色不旁路 RLS 且 GUC 未设置，4 张表的 policy 条件全部落空会返回空集/拒绝写入，而不是自动按 session 用户过滤。

### 2.3 policy 口径落后于产品权限演进

1. **只写了 `SALES`，没写 `EXPERT`**：`EXPERT` 是后加的内置角色。若关闭 `BYPASSRLS` 并设置 `app.user_role='EXPERT'`，旧 policy 的 OR 分支一个都不命中，`EXPERT` 在这 4 张表上将看不到任何行（写入的隐式 `WITH CHECK` 也会失败）。
2. **业务浏览已改为 read-open**：自 v0.18.x 权限调整起，客户/合同/发票/回款列表与详情、全局搜索对有 `READ` 权限的角色开放跨 owner 浏览。旧 RLS policy 仍把 `SALES` 限制为本人 owner——如果直接去掉 `BYPASSRLS` 并普及 `rlsTransaction`，会把现行“可浏览全公司客户/合同”的产品行为重新改成“只看本人”，破坏大量页面、详情链接和 E2E 契约。
3. **应用层写归属按角色硬门区分**：`ownership.ts` 中 `isRowRestricted` 包含 `SALES` 和 `EXPERT`，但“写他人记录返回 403（先无条件查到记录再 `assertRecordWritable`）”与 RLS 直接过滤出 404 的语义不同。

## 3. 当前真实的数据可见性边界

排查越权或设计新查询时按这张表想，不要先问“RLS 会不会拦”：

| 场景 | 谁决定能不能看/改 |
|---|---|
| 客户/合同/发票/回款列表、详情、全局搜索 | 对应资源 `READ` + `deletedAt: null`；不按 owner 过滤。导出路由额外校验 `EXPORT` 并调用 list service |
| 客户更新 | `CUSTOMER.UPDATE`；`SALES/EXPERT` 须 `ownerUserId === actor.id`；转移 `ownerUserId` 给他人仅 ADMIN |
| 合同编辑 | `CONTRACT.UPDATE`；非 ADMIN 限 `DRAFT`；`SALES/EXPERT` 须本人 owner；改负责人/签订人为他人仅 ADMIN |
| 发票写操作 | `INVOICE.CREATE/UPDATE` + `SALES/EXPERT` 合同归属守门；开票/驳回/作废/红冲另限 FINANCE/ADMIN |
| 回款写操作 | 创建 `PAYMENT.CREATE` + 合同归属守门；确认/对账/退款/退回仅 FINANCE/ADMIN；取消限创建人或 FINANCE/ADMIN（并受查询归属约束） |
| 统计、账龄、异常数据、工作台、风险待办 | `STATISTICS.READ` 或 `CONTRACT.READ` 等入口权限，加 `ownerEq`/`ownerViaContract`（`SALES/EXPERT` 收窄）或工作台固定 `user.id` |
| 员工档案 | `USER.READ` + 本人/ADMIN/OPS；OPS 看他人隐藏 `salary`；编辑还需 `USER.UPDATE` 且向导页前端只放 ADMIN |
| 附件上传/读取/删除 | `server/storage/presign.ts` 的 `assertCanAttachToTarget` / `assertCanManageDeliverables` / `canReadAttachment` / `softDeleteAttachment` 独立 ACL；档案类附件不走普通业务 read-open |

## 4. 如何安全验证 RLS policy 本身

下面 SQL 只验证**数据库 policy 表达式**，不代表应用 service 已经接入。要求用 `SET LOCAL ROLE` 切到一个**非 `BYPASSRLS`、非超级用户**的测试角色；`qt_app` 是 `BYPASSRLS`，直接用它查会绕过 policy，得到全量结果造成误判。

```sql
BEGIN;
SET LOCAL ROLE <non_bypass_test_role>;
SELECT set_config('app.user_role', 'SALES', true);
SELECT set_config('app.user_id', '<sales-user-cuid>', true);
SELECT set_config('app.bypass_rls', 'off', true);
SELECT current_user, count(*) AS visible_customers FROM "Customer";
ROLLBACK;
```

验证顺序建议：

1. `SALES` + 正确 `app.user_id`：只能看到 owner 等于该 id 的客户行（注意 policy 本身**没写 `deletedAt IS NULL`**，软删过滤是应用层职责；软删行若 owner 匹配同样会被 policy 放行）。
2. `SALES` + 另一个人的 `user_id`：只应看到属于该 `user_id` 的 owner 行。
3. `ADMIN`：policy 放行所有行，包括已软删行（再次说明软删过滤在应用层）。
4. `EXPERT`：按当前旧 policy 会得到 **0 行**，这是已知 policy 过期表现，不是连接故障。
5. 忘记 `SET LOCAL ROLE` 而用 owner / `BYPASSRLS` 角色执行：所有结果都是“旁路后全量”，不能作为 policy 生效证据。

应用层隔离测试不要依赖上面的 SQL，应跑 service 集成测试（`server/auth/ownership.ts`、写接口越权测试、统计范围测试）和 Playwright 角色流程。

## 5. 如果未来要重新把 RLS 做成有效防线

不要只执行 `ALTER ROLE qt_app NOBYPASSRLS` 或删 `BYPASSRLS` 上线——按当前代码会直接造成大面积空列表、`EXPERT` 全空、跨 owner 详情 404 和后台任务失败。完整改造至少需要：

1. **先定产品契约**：明确哪些表/接口继续 read-open，哪些按 owner 隔离；同步重写 policy 使其与 `DESIGN-v3.md §4.3` 一致，覆盖 `EXPERT`、软删过滤和详情/统计的不同口径。
2. **区分运行时与 DDL 角色**：迁移继续用 `MIGRATION_DATABASE_URL` 的 owner（表 owner 在 PostgreSQL 默认也绕过 RLS，除非 `FORCE ROW LEVEL SECURITY`）；运行时连接使用非 `BYPASSRLS` 的 LOGIN 角色，确保所有表和序列 `GRANT`、schema `USAGE` 齐全。
3. **事务覆盖完整**：所有消费 session 用户的 service 读写必须统一在 `rlsTransaction` 内，或由请求上下文强制注入同一个 `tx` 与 `set_config`；不能靠开发者“记得包一下”。检查所有 raw SQL、`Promise.all` 并发查询是否共享同一个 `tx`（`Promise.all` 中各自开新事务会导致 `SET LOCAL` 不在查询所在事务里）。
4. **后台任务显式上下文**：cron/job/seed 使用独立的内部连接角色，或在明确授权的任务事务中使用受审计的 `bypassRlsContext`；不要让 cron 在带前一位用户 GUC 的连接上复用执行。
5. **连接池与 GUC 泄漏测试**：证明 `SET LOCAL` 在事务结束后不残留（PgBouncer transaction pooling 或 pg 连接池复用场景重点测），并发请求 A/B 不会互相看到对方 `app.user_id`。
6. **全量隔离库回归**：在 `/qt_biz_ci_test` 用非 BYPASS 运行账号跑完整迁移、seed、Vitest 和三项目 Playwright，确认“期望 403/404/空集”与 read-open 契约没有被误改。

> 旧版 RLS 文档提到的 `qt_app_write`、`qt_app_read`、`qt_internal` 三个角色是早期建议命名，**仓库当前迁移、脚本和 CI 都没有创建或接入它们**。生产排查以实际 `\du`、`.env` 的 `DATABASE_URL` 用户和 `pg_roles` 属性为准。
