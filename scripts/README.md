# 脚本目录

按用途划分子目录。日常入口优先使用 `package.json` 中的 npm scripts；部署和运维 shell 脚本按下列路径直接调用。

```text
scripts/
├── data-quality/  当前数据模型的数据质量检查与回填 CLI
├── dev/           本地开发环境、压测、编码检查与开发种子数据
├── migrate/       历史数据迁移及合同状态、客户区域字典迁移
├── ops/           cron 健康检查
├── prod/          生产部署、回滚、备份与审计日志清理
├── release/       更新日志草稿与 AppRelease 自动发布
└── shared/        迁移入口、账号、角色、字典与数据库快照工具
```

## 常用命令

| 用途 | 命令 |
|------|------|
| 启动本地基础设施、迁移、seed 与 dev server | `npm run dev:setup` |
| 停止 dev server 与本地容器 | `npm run dev:down` |
| 压测本地客户 API | `npm run loadtest` |
| 生成开发测试账号 | `npm run seed:dev-users` |
| 生成开发客户数据 | `npm run seed:dev-customers` |
| 更新生产代码 | `cd /opt/qt && sudo -E ./scripts/prod/deploy.sh` |
| 从本地 Mac 触发远端部署 | `./scripts/prod/remote-deploy.sh` |
| 回滚生产版本 | `bash scripts/prod/rollback.sh --to <sha>` |
| 手动备份（生产） | `sudo DOCKER_PG=qt-postgres BACKUP_DIR=/opt/qt/backups BACKUP_MIRROR_MINIO=1 /opt/qt/scripts/prod/backup.sh` |
| 清理审计日志（生产） | `DOCKER_PG=qt-postgres /opt/qt/scripts/prod/audit-cleanup.sh 5` |
| cron 健康检查 | `bash scripts/ops/cron-healthcheck.sh --verbose` |
| 重置用户密码 | `npm run reset-password -- --employeeNo <id> --password <newPwd>` |
| 创建管理员 | `npm run create-admin -- --employeeNo admin --name <姓名> --email <邮箱>` |
| 重新生成行政区划数据 | `npm run divisions` |
| 生成 CHANGELOG 草稿 | `npm run changelog:draft` |
| 发布当前版本更新日志 | `npm run release:publish` |

## 数据质量与迁移

`data-quality/` 保留三个显式 CLI 入口，均使用 `npx tsx scripts/data-quality/<script>.ts` 调用：

- `backfill-invoice-dq-dates.ts`：回填发票数据质量日期。
- `classify-invoice-dq.ts`：分类发票数据质量问题。
- `confirm-force-backfill-payments.ts`：确认强制补录回款的数据质量标记。

`migrate/` 的 npm 入口：

| 用途 | 命令 |
|------|------|
| 合同状态字典迁移 | `npm run migrate:contract-status-dict` |
| 客户区域字典回填 | `npm run migrate:customer-district` |
| 客户区域回填预览 | `npm run migrate:customer-district:dry` |
| 历史数据迁移 | `npm run migrate:legacy` |
| 历史迁移 dry-run / 校验 / 修复 | `npm run migrate:legacy:dry` / `npm run migrate:legacy:verify` / `npm run migrate:legacy:fixup` |
| 历史附件迁移及预览 | `npm run migrate:legacy:attachments` / `npm run migrate:legacy:attachments:dry` |

已退役的一次性合同恢复脚本不在仓库中；当前单合同恢复使用合同详情的“重新打开”流程。

## Prisma 与共享工具

| 用途 | 命令 |
|------|------|
| 本地创建 / 应用 migration | `npm run prisma:migrate` |
| 查看迁移状态 | `npm run prisma:status` |
| 应用既有 migrations | `npm run prisma:deploy` |
| 新环境统一直接部署迁移 | `bash scripts/shared/migrate-deploy.sh` |
| 数据库结构快照 | `npm run db:snapshot` |
| 同步角色 / 字典 | `npm run seed-roles` / `npm run seed-dicts` / `npm run sync-dict` |

已合并 migration 不可修改。新环境使用 `scripts/shared/migrate-deploy.sh` 或 `npm run prisma:deploy`；生产部署只应用既有迁移，不生成新文件。新表 migration 必须包含对应的 `GRANT ALL ON TABLE ... TO qt_app`。

`shared/generate-divisions.cjs` 的产出物 `lib/shared/china-divisions.ts` 已纳入仓库，仅在行政区划数据调整时运行 `npm run divisions` 并提交新文件。

## 发布、部署与运维

- `release/changelog-draft.ts` 从上一 release tag 到 HEAD 生成草稿；`release/publish.ts` 幂等写入 `AppRelease`，并由 `prod/deploy.sh` 自动调用。
- `prod/deploy.sh` 执行 preflight、拉取代码、native build、PG/MinIO 检查、migration deploy、release publish、systemd restart、smoke 与 cron 健康检查。
- `prod/backup.sh` 可被 dev / prod 复用，行为由 `DOCKER_PG`、`BACKUP_DIR`、`BACKUP_MIRROR_MINIO` 等环境变量控制。
- `ops/cron-healthcheck.sh` 检查 cron、应用端口、PostgreSQL 与最近任务日志；部署完成后由 `deploy.sh` 自动检查。

CI 使用真实 PostgreSQL 16 执行迁移、seed、lint、typecheck 和 Vitest，并运行生产构建冒烟。
