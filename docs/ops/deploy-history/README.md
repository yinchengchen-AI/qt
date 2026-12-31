# 历史部署记录与早期事故档案（`docs/ops/deploy-history/`）

> **仅作历史档案。** 这里保存 docker 时代到 v0.13.7 的历史部署流水与事故过程，**不适用于现在直接照做**。当前 native systemd 部署、远端触发与回滚只看 [../deploy-current.md](../deploy-current.md)；日常巡检/备份/cron 看 [../operations-runbook.md](../operations-runbook.md)；新库初始化看 [../db-bootstrap.md](../db-bootstrap.md)。

## 文件清单

| 文件 | 覆盖期间 | 内容 |
|---|---|---|
| [v0.1.0-to-v0.13.7-deploy-records.md](v0.1.0-to-v0.13.7-deploy-records.md) | v0.1.0 ～ v0.13.7（2026-06 起） | 历次生产部署过程、环境配置片段与早期事故处理记录（含 DunningNote 漏 `qt_app` GRANT 42501、`pageSize` schema 超限、cron 漏 source `.env` 静默失败、内存 OOM、磁盘被构建缓存写满、docker 镜像部署切 native 前的过程等） |

## 什么时候才需要翻这里

- 想查某个历史坑（如为什么新表要 GRANT 给 `qt_app`、为什么 cron 必须先 source `.env`、为什么建 `MIGRATION_DATABASE_URL` owner 连接）的原始时间线和当时命令。
- 想找早期复盘格式或事故证据。
- **不要**直接执行里面当时的 `docker build`、旧 compose app 服务或旧 Pnpm 脚本命令——当前应用不再打 docker 镜像，`deploy.sh` 也已多次重构。
