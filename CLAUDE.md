# CLAUDE.md

Claude Code 在本仓库工作时，**先完整阅读 [AGENTS.md](AGENTS.md)**。项目规则只在 `AGENTS.md` 维护一份，本文件仅作入口与速记，避免双份说明漂移。

- 当前版本与启动方式：[README.md](README.md)
- 架构与权限现状：[docs/architecture/DESIGN-v3.md](docs/architecture/DESIGN-v3.md)、[docs/architecture/RLS.md](docs/architecture/RLS.md)
- 用户可见操作：[docs/user/USER_MANUAL.md](docs/user/USER_MANUAL.md)
- 部署与运维：[docs/ops/deploy-current.md](docs/ops/deploy-current.md)、[docs/ops/operations-runbook.md](docs/ops/operations-runbook.md)

## 最容易踩错的 8 件事

1. **`dev:setup` 和 `migrate-deploy.sh` 内部调用 `pnpm`**；生产 `deploy.sh` 用 `npm ci` 和 `npx`。两份 lockfile 都要同步，禁止 `prisma migrate dev`。
2. **全量 `npm test` 含真实写库测试**，命令环境必须显式把 `DATABASE_URL` 指向 `/qt_biz_ci_test`；`npm run build` 有 `ignoreBuildErrors: true`，必须单独跑 `npm run typecheck`。
3. **权限是 DB `Role.permissions` + service 硬门两层**；业务浏览读路径已放开跨 owner，写操作/统计/工作台仍有 `ownerEq`/`assertRecordWritable` 等限制。`qt_app` 是 `BYPASSRLS`，RLS 不是现行隔离主防线。
4. **附件不直传 MinIO**：上传/下载都走 Next.js 同源代理（`/api/files/upload/[id]`、`/api/files/raw/[id]`），MinIO 只在服务器内网可达。
5. **已下线模块别再写进新功能**：Project/Workflow、CompanyAsset、客户状态、客户跟进读写（410）、邮件/企微推送、经营周报定时推送。`Payment` 只有一个可空 `invoiceId`（无 `PaymentAllocation`）。
6. **谨慎执行 seed**：`npm run seed` 和无参 `npm run seed-roles` 会重置内置角色权限；部署补跑只准 `seed-roles -- --preserve-permissions`。
7. **新表迁移必须给 `qt_app` 幂等 `GRANT`**（BYPASSRLS 不旁路表权限）；已合并迁移不可改，fresh DB 只能用受控 `migrate-deploy.sh` 处理 `20260630` 与 `20260817` 两个雷区。
8. **代码改动闭环**：测试通过 → 更新 CHANGELOG/README/相关 docs → `npm version` → 按用户授权非强制 push 与部署。纯文档改动可不 bump、不部署。
