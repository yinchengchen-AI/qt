# 旧 FineUI MySQL → qt-biz 迁移归档（2026-06 历史快照）

> **历史档案，不是现行操作手册。** 本目录记录 2026-06-15 前后把旧 FineUI 系统（MySQL `fineuicorecontext`）迁入 PostgreSQL `qt_biz` 的一次性过程与当时的对账结果。文中提到的 Project 表、26 条旧区域、初始密码等**后来很多已下线或已变更**，不要当作当前系统状态或当前登录凭据。

## 1. Git 跟踪状态：哪些文件 clone 下来就有，哪些只在原迁移机器上

仓库 `.gitignore` 对 `ops/legacy/` 做了精细忽略：

- **已提交跟踪**：本 README，以及 `reports/` 下的历史 JSON 报告（如 `migrate-report.json`、`verify-report.json`、`fixup-report.json`、`cleanup-auto-transition-*.json`）。新克隆仓库能看到它们。
- **被 gitignore 忽略，不保证在 clone 中存在**：`ops/legacy/**/*.sql`（MySQL 备份 dump）、`ops/legacy/csv/`（导出的表 CSV）、`ops/legacy/*-inspect.json`（容器元数据 JSON）。在原迁移操作机本地目录里能看到若干 `.sql`、一个 `csv/` 目录和 `mysql-fineui-inspect.json`，**但新 clone 没有它们是正常设计**，不要 `git add -f` 把含历史个人/业务数据的 dump/CSV 提交进仓库。

当时迁移使用的源库与目标库：

- 旧源：MySQL 8.0.46，容器/服务名 `mysql-fineui`，库 `fineuicorecontext`（当时映射端口 3307）。
- 新目标：PostgreSQL 16 + Prisma（库 `qt_biz`）。当时的 Prisma schema 还包含现已删除的 `Project` 等表。

## 2. 当时的本地产物清单（仅历史记录）

下表是 2026-06 归档时本机 `ops/legacy/` 下的文件规模快照（新 clone 因 gitignore 不含 SQL/CSV）：

| 本地文件 | 当时大小 | 说明 |
|---|---:|---|
| `fineuicorecontext_20260615_153750.sql` | 5.3 MB | mysqldump 整库（本机另存有带 schema 变体备份文件） |
| `csv/companies.csv` | 166 KB | 2091 家公司 |
| `csv/services.csv` | 1.3 MB | 4656 条旧服务/合同 |
| `csv/invoices.csv` | 345 KB | 4926 张开票 |
| `csv/collections.csv` | 262 KB | 5171 笔回款/收款记录 |
| `csv/users.csv` | 5.8 KB | 52 个用户 |
| `csv/depts.csv` | 124 B | 3 个部门 |
| `csv/areas.csv` | 880 B | 26 个旧区域（对应当时 `REGION` 字典） |
| `csv/serviceprojects.csv` | 929 B | 22 个旧服务项目类型 |
| `csv/servicerecords.csv` | 21 KB | 473 条服务记录 |
| `mysql-fineui-inspect.json` | 9 KB | 旧 MySQL 容器 inspect 元数据 |

如果新机器需要这些原始 dump/CSV 做审计追溯，只能从受控备份介质安全获取并放在本地忽略路径中，不要重新生成进仓库；其中包含客户联系方式、账号信息等业务敏感数据，不要在聊天、工单公开附件或外部存储中传播。

## 3. 2026-06 迁移结果快照（不代表今天的库内行数或模型）

当时的执行阶段统计（写入时 schema 与现在不同）：

| 阶段 | 当时写入行数 | 当时备注 |
|---|---:|---|
| A0 Dictionary（SERVICE_TYPE） | 22 | 生成 `LEGACY-{ID}` / `LEGACY-{父}.{ID}` 编码；部分旧服务类型编码后来仍在合同/服务类型字典中使用 |
| A Dictionary（REGION） | 26 | `R{ID}` / `R{父}.{ID}` 编码；**这是旧 26 区域，不是现在表单用的 `china-divisions.ts` 全国区划** |
| B Department | 3 | 旧研发/开发/测试部门挂当时业务部（biz）下；当前 `prisma/seed.ts` 种子部门结构已不同 |
| C User | 52 | 当时生成 `legacy.{ID}@qt.local` 邮箱与初始密码。**当时写的初始口令已属历史信息，绝不能假定仍有效或在别处复用**；如需确认现有用户状态以当前 DB 为准 |
| D Customer | 2091 | 重名加 `(LEGACY-{ID})` 后缀 |
| D ContactPerson | 1838 | 当时部分 phone 空记录跳过；**当前 UI 已不维护 `ContactPerson` 子表**，改读写客户主表联系人字段 |
| E Contract | 4656 | 部分保留原号、重号加 DUP 后缀、其余按当时规则生成新号；后续迁移又加 `isLegacyZeroAmount` 标记历史 0.01 占位合同（默认列表/统计排除） |
| E Project | 4656 | 当时按 1:1 建 Project；**Project 与工作流表已于 2026-06-23（迁移 `20260623_drop_project_and_workflow`）全部 DROP，这张表已不存在** |
| F Invoice | 4926 | 部分 invoiceNo 重复加 DUP 后缀；后续加了发票状态机与红冲/作废规则 |
| G Payment | 5170 | 1 条 `amount<=0` 跳过，部分自动匹配 `invoiceId`；后续对账/确认状态与流水号规则已多次演进 |

### 当时的金额对账结果（历史时点）

| 项目 | 旧库值 | 迁移后新库值 | 差异 | 当时说明 |
|---|---:|---:|---:|---|
| Contracts `totalAmount` | 54,402,343.66 | 54,402,345.12 | +1.46 | 146 份 0 元旧合同当时按 0.01 占位写入（后来以 `isLegacyZeroAmount=true` 单独标记并在默认列表/统计排除） |
| Invoices `amount` | 46,883,206.98 | 46,883,206.98 | 0.00 | 完全一致 |
| Payments `amount` | （当时未对账） | 44,519,220.98 | – | 过滤 1 笔异常金额 |

这些数字是 2026-06-15 刚迁移完的快照，**后续新增、红冲、退款、补录和软删都会改变实时合计**。核对当前账务请用现行统计/导出功能或只读 SQL，不要拿这里的快照当当前总账。

## 4. `reports/` 里的历史报告文件

- `migrate-report.json`：当时主迁移各阶段耗时、写入行数与错误汇总。
- `verify-report.json`：当时行数、抽样与金额核对结果（含已经删除的 Project 计数）。
- `fixup-report.json`：历史迁移后修正脚本结果。
- `cleanup-auto-transition-*.json`：早期一次性清理/状态自动迁移报告。

**注意**：这些 JSON 有的已被 git 跟踪。当前 `scripts/migrate/` 下部分历史脚本如果再次运行（甚至 `--dry-run`），会覆盖写 `migrate-report.json` / `verify-report.json` 等跟踪文件或在 `reports/` 新建未忽略 JSON，从而把 git 工作区弄脏、触发下一次 `deploy.sh` preflight 失败。不要把运行后的新报告覆盖提交来“更新历史记录”。

## 5. 为什么当前禁止重跑这些迁移脚本

详见 [scripts/README.md §5](../../scripts/README.md) 与 [数据库引导与迁移恢复](../../docs/ops/db-bootstrap.md)：

- `legacy-fineui.mjs`、`verify.mjs` 调用了 Prisma `pg.project.*`，而 Project 模型已从当前 schema 删除，跑到对应代码会直接报错（写库途中失败还可能留下半迁移状态）。
- `legacy-fixup.mjs` 没有 dry-run 开关，会连写死的旧 MySQL 参数重配 `Payment.invoiceId`、改客户地区并往已下线 UI 不再使用的 `ContactPerson` 写数据。
- 这些老脚本直接 `new PrismaClient` 写库，绕过现行 Zod、service 权限、状态机与统一审计，针对的是 2026-06 的旧 schema。
- 当前确实需要做数据修复时，应针对**现行模型**写新的、最小范围、先 dry-run 并有备份的受控迁移/脚本（参考 `scripts/data-quality/` 的 `--dry-run`/`--apply` 模式），不要拿老迁移脚本硬跑。

## 6. 历史保留策略与处置提醒

2026-06 归档时曾约定“备份至少保留 90 天、旧 mysql 容器保留 30 天只读后 90 天清理”。那是当时的运维计划文字，**不是仓库里仍在运行的自动删除任务**。现在这些本地 dump、CSV、旧容器是否还存在取决于具体主机。
任何删除历史 dump、CSV 或旧 MySQL 容器/数据卷的操作都属于破坏性数据清理：必须先确认已完成长期合规归档、恢复演练验证不受影响，并取得负责人明确同意；不要仅凭这份早期文档里的天数直接 `rm` 或 `docker rm`。
