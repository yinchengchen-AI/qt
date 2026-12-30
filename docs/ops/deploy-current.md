# qt-biz 生产部署 — 当前流程 (v0.16.0+: native systemd)

> 适用版本: v0.16.0 起。架构: 单机 ECS (Aliyun Linux 3), 3.5GB RAM。
>
> **App = native systemd** (`qt-app.service`), PG/MinIO 仍 docker (host 网络, 数据卷持久)。
>
> 历史事故档案 / docker 时期 / 早期部署记录: 见 [docs/ops/deploy-history/](deploy-history/)。
>
> **为什么换 docker → native**: v0.15.x 单次部署 14min+ (dockerd 1.7GB + hermes 0.5GB, build 425MB 可用 → swap)。native 借 Turbopack `.next/cache` 增量复用, 30s–2min 一次。
>
> **v0.30.0 起**：审计日志清理改由 `audit-cleanup.sh` curl 调应用接口，先把超期日志 gzip 归档到 MinIO 校验并建批次后才删库；23 项系统/留存/AI 参数可在页面在线修改免重启；定时任务执行统一落 `JobRun`，可在【系统 → 系统概览】查看。

## 一、命令速查

| 动作 | 命令 |
|---|---|
| **本地 Mac 触发远端部署** (推荐, 用 QT.pem) | `./scripts/prod/remote-deploy.sh` |
| 本地 dry-run (只显示 ssh 配置, 不真跑) | `./scripts/prod/remote-deploy.sh --dry-run` |
| **server 上日常部署** (进 ssh 后) | `cd /opt/qt && sudo -E ./scripts/prod/deploy.sh` |
| 紧急回滚到上一版 | `bash /opt/qt/scripts/prod/rollback.sh` |
| 查看可回滚的候选 commit | `bash /opt/qt/scripts/prod/rollback.sh --list` |
| 回滚到指定版本 | `bash /opt/qt/scripts/prod/rollback.sh --to <sha>` |
| 看部署日志 | `tail -f /var/log/qt-deploy.log` |
| 看应用日志 | `journalctl -u qt-app -f` |
| 看 cron 自检日志 | `tail -f /var/log/qt-cron.log` |

## 二、deploy.sh 自动执行顺序

`deploy.sh` 一条命令到底, 顺序如下(行数以仓库最新脚本为准):

```
1. preflight_check    # .env 完整性 / git 干净 / 磁盘 > 3G / 内存预警 / 容器健康
2. git pull --ff-only
3. preflight_check    # 再跑一次 (pull 后状态可能变)
   + sync-cron.sh     # v0.29.0+: 幂等同步 ops/qt-jobs.cron → /etc/cron.d/qt-jobs (有差异才备份+重启 cron)
4. 验证 qt-app.service 已装并 enable; 没装就 exit 1 (防脚本跑通但 native 没启)
5. source .env + derive POSTGRES_SUPER_PASSWORD/MINIO_ROOT_* (pg/minio 还在 docker)
6. native build:
     - npm ci (仅当 lockfile/patches/prisma/schema 变了)
     - npx prisma generate (总是跑)
     - npx next build (.next/cache 跨部署持久 → Turbopack 增量复用, 秒级到 2min)
7. docker compose up -d postgres minio             (仅 PG/MinIO 基础设施)
8. npx prisma migrate deploy                       (native, 走 MIGRATION_DATABASE_URL)
9. npx tsx scripts/release/publish.ts              (失败不阻断)
10. npx tsx scripts/shared/seed-roles.ts --preserve-permissions
                                                 (只补缺内置角色与 system user; 不覆盖已有角色 DB permissions/name/description; 失败只告警不阻断)
11. systemctl restart qt-app.service              (重启 native 应用)
    + 磁盘清理 (image prune + builder cache 4GB 上限)
    + smoke_test                                    (login/dashboard/api/customers 三个 URL)
    + cron 健康检查                                   (/etc/cron.d/qt-jobs 含 source .env + run-all 自检)
    + 上传体积探针                                     (v0.29.0+: 3MiB PUT 经 Nginx 80 端口须返回 401 而非 413)
```

任何步骤失败会**立刻退出非零**, 留下明确的修复提示。

### v0.29.0 首次升级的 Nginx 上传上限前置步骤

v0.29.0 之前 `client_max_body_size 2m` 全局生效, 会让大于 2MB 的合同 PDF 在上传代理 `/api/files/upload/<id>` 处被 Nginx 直接 413 拦截。仓库 `ops/nginx/qt-biz.conf` 现保持全局 2m、单独给 `location ^~ /api/files/upload/` 设 `client_max_body_size 25m`(应用自身仍校验 `MAX_FILE_SIZE=20MiB`)。

`deploy.sh` 不会自动覆盖服务器 `/etc/nginx/conf.d/qt-biz.conf`(防冲掉自定义域名/TLS), 但在部署尾部会强制探针检查。首次升级到 v0.29.0 前, 在服务器执行一次:

```bash
sudo mkdir -p /var/backups/qt-nginx
sudo cp -p /etc/nginx/conf.d/qt-biz.conf /var/backups/qt-nginx/qt-biz.conf.$(date +%Y%m%d%H%M%S)
# 将 ops/nginx/qt-biz.conf 中 location ^~ /api/files/upload/ 整段合并进 server 块(或按 v0.29.0 部署清单执行)
sudo nginx -t && sudo systemctl reload nginx
```

若升级后需回滚到 v0.29.0 之前代码: DB 新表/新列均为增量可共存, 旧代码忽略新列; `rollback.sh` 会按目标提交执行 `sync-cron.sh`(回到旧版时同步恢复旧版周报调度, 与旧代码匹配); Nginx 上传 25m 上限保留亦无害。

### v0.30.0 升级、在线参数与回滚注意事项

1. **数据库迁移与角色权限跨部署持久化**：本次仅新增 `202612290001_system_menu_redesign` 一个迁移（历史迁移与 `MessageType` PG enum 均未改动）。新建 `SystemConfig`、`JobRun`、`AiUsageDailyStat`、`ArchiveBatch` 四张表并逐表 `GRANT ALL ON TABLE ... TO qt_app`；`qt_app` 是应用运行时 BYPASSRLS 用户但**不旁路表级 GRANT**，切勿绕过 `deploy.sh` / `migrate-deploy.sh` 漏跑迁移。迁移把 `Customer_unifiedSocialCreditCode_key` 重建为仅约束 `unifiedSocialCreditCode IS NOT NULL AND deletedAt IS NULL` 的部分唯一索引（存量未软删行原本受全表唯一约束保护，建索引不会因已软删重复值失败），并对 `Role.permissions` 做**一次性**幂等兼容合并：ADMIN 补 4 个新资源；非 ADMIN 中原持 `DICTIONARY` `CREATE/UPDATE` 的补 `SYSTEM_CONFIG` CRUD（不含 `EXPORT`）、原持 `OPERATION_LOG.READ` 的补 `AI_USAGE.READ`；内置非 ADMIN 角色默认无 4 个新资源。日常 `deploy.sh` 在 `release:publish` 后、重启前执行 `npx tsx scripts/shared/seed-roles.ts --preserve-permissions`（保持 `set +e`/`SEED_EXIT` 容错，失败只告警不阻断）：已存在内置角色的 `update` 只写 `{ isSystem: true }`，**绝不覆盖** DB 的 `permissions`/`name`/`description`，只补缺缺失角色并照旧 upsert `system` 占位用户。因此迁移的权限合并结果以及管理员在【角色权限】页给内置角色（含非 ADMIN 授 `AI_USAGE`/`SYSTEM_*`）后续做的自定义授权，在后续日常部署后都会保留；后续代码矩阵新增的默认权限继续通过新的幂等迁移合入。**不要**手工用不带参数的 `npm run seed-roles` 来补跑部署角色步骤——不带参数会把 5 个内置角色 `permissions`/`name`/`description` 重置回静态 `ROLE_PERMISSIONS`（`deploy.sh` 失败告警给出的手动补跑命令已带 `--preserve-permissions`）；显式全量 `npm run seed` 也会重置内置角色。日常部署**不跑全量 `npm run seed` 或 `seed-dicts`**，所以在线修改的字典 `label`/`sort`/启停与 `SystemConfig` 参数覆盖均跨部署保留。
2. **在线参数与密钥**：参数覆盖存 `SystemConfig`，优先级 **DB > env > 默认**（非法值落下一级），「恢复默认」删除 DB 覆盖行后回退 env 或默认值；保存/重置写 `OperationLog` 审计。进程内缓存 TTL 15s（写入/重置提交后立即刷新本进程），保存后**无需重启 `qt-app.service`**。月度预算默认 `WARN`（仅页面横幅 + `OperationLog` `AI_BUDGET_WARNING` 同阈值当月去重，不发站内信），可切 `BLOCK`（须先设大于 0 的月预算；缓存命中仍放行，真实出站拦截记 1 条失败日志且不重试）；日成本上限 `ai.dailyCostLimitUsd`（默认 `$5`，回退 `AI_DAILY_COST_LIMIT_USD`）始终是独立硬护栏。`DEEPSEEK_API_KEY`、`CRON_SECRET` 等密钥仍只放 `/opt/qt/.env`；本版无必须新增的 `.env` 键。
3. **审计清理脚本与 cron（无需手工替换 cron 行）**：服务器 `/etc/cron.d/qt-jobs` 中每月 1 号 04:00 行的命令 `... /opt/qt/scripts/prod/audit-cleanup.sh 5` **字符串未变**，因此旧 cron 文件即便尚未因注释差异触发替换也能正确工作。仓库新版 `scripts/prod/audit-cleanup.sh` 随 `git pull` 生效：要求 `.env` 已 source 出 `CRON_SECRET`，改用 `curl` 调 `POST /api/jobs/audit-log-archive`（`x-cron-secret` 头 + body `{"force":true}`），由应用读取【审计日志 → 留存治理】的 `operationLog.retentionYears`（默认 5 年，可调 3～10 年）；命令行尾参 `5` 只作兼容并打印忽略提示。脚本会校验 HTTP 与业务 `code` 及任务结果，失败非零退出并留在 `/var/log/qt-cron.log`。部署第 3 步 `sync-cron.sh` 仍会把仓库 `ops/qt-jobs.cron` 与 `/etc/cron.d/qt-jobs` 比对，有差异（含本次注释更新）时先备份到 `/var/backups/qt-cron` 再安装并重启 cron。
4. **归档安全边界与 `JobRun` 观测**：超期操作日志必须先 gzip 上传 MinIO `audit-archive/yyyy/mm/`，经 `HeadObject` 校验字节数并落 `ArchiveBatch` 后才按确切 id 分 5,000 条一块删库；上传、校验或建批失败不会删任何日志。`audit-cleanup.sh` 与随每小时 `run-all` 的 24h 节流调度（非 force）都会走任务注册表落 `JobRun`（24h 节流未到期而被跳过的调度不新建 `JobRun`）。升级部署后可在【系统 → 系统概览】核对数据库/MinIO/磁盘/备份/cron 心跳健康卡、`定时任务` 与 `运行记录` Tab；在【审计日志 → 留存治理】查看预计可归档条数和归档批次，下载归档包需 `OPERATION_LOG.EXPORT`，手动执行归档需 `OPERATION_LOG.UPDATE`。
5. **回滚兼容**：回滚到 v0.30.0 之前的代码时，`rollback.sh` 不跑 `prisma migrate deploy`，新增 4 表与索引保留在库中供旧代码忽略，DB 在线参数覆盖行也不会自动清除（旧代码不读这些键）。注意：若回滚后在**旧版后台编辑并保存角色权限**，旧权限矩阵不认识新增的 4 个资源且旧序列化漏了 `RECONCILIATION`，保存时可能丢掉这些已入库授权；回滚窗口内避免编辑角色权限，必须编辑时先记录原 `Role.permissions` 快照、事后核对补回。

## 三、本地触发远端 (v0.13.8+ 推荐)

**前置**: 把私钥放到约定路径, 加 600 权限。

```bash
# 默认读 ~/Downloads/QT.pem, 也支持 ~/.ssh/qt_deploy.pem
chmod 600 ~/Downloads/QT.pem    # 或 cp 到 ~/.ssh/qt_deploy.pem
```

**首次配置远端目标** (一次性):

```bash
cp .deploy-target.example .deploy-target       # 改里面的 DEPLOY_HOST/USER/PORT/PATH
```

`.deploy-target` 已被 `.gitignore` 忽略, 真实 host/IP 不进 git。

**触发部署**:

```bash
./scripts/prod/remote-deploy.sh                # 真触发
./scripts/prod/remote-deploy.sh --dry-run      # 只显示 ssh 命令
DEPLOY_HOST=116.62.160.24 ./scripts/prod/remote-deploy.sh --dry-run  # 覆盖环境变量
```

**机制**:
1. ssh 进 server, 拷贝 `deploy.sh` + `_lib.sh` 到 `/tmp/qt-deploy-pkg/`
2. 远端启动一个 tmux 会话跑 deploy.sh (避免本地断线中断 deploy)
3. 本地循环 `tmux capture-pane` 拿日志, 加 `[remote]` 前缀 stream 出来
4. 退出码通过 `EXIT=$?` 标记传回本地

想手动接管远端会话: `ssh ... -t tmux attach -t qt-deploy-<timestamp>`。

## 四、回滚

回滚通过 `scripts/prod/rollback.sh` 完成:

```bash
# Native 回滚 (.next/cache 增量, 秒级到 1-2min)
bash /opt/qt/scripts/prod/rollback.sh                          # 默认到 HEAD~1
bash /opt/qt/scripts/prod/rollback.sh --to <sha>                # 任意 commit / tag
bash /opt/qt/scripts/prod/rollback.sh --list                    # 看最近 10 个候选
bash /opt/qt/scripts/prod/rollback.sh --to <sha> --skip-smoke  # 紧急回滚 (跳过 smoke)
```

**Native 机制**: `git checkout <target>` + 条件 npm ci + `prisma generate` + 增量 `next build` + `systemctl restart qt-app`。  
不跑 `prisma migrate deploy` (DB schema 永远 forward; code 可以向后)。  
回滚前自动创建 `.rollback-<old-sha>` 备份分支, 出问题可 `bash scripts/prod/rollback.sh --to .rollback-<sha>` 滚回去。

## 五、preflight 提前拦截的事故

| 检查项 | 阈值 | 失败时给的修法 |
|---|---|---|
| `.env` 存在 + 8 个关键 key | 全齐 | `cp .env.example .env` 后补全 |
| `git status` 干净 | 0 个改动 | `git stash` / `git commit` |
| 磁盘剩余 | ≥ 3 GB | `docker builder prune -af --keep-storage 2GB` |
| 可用内存 | ≥ 1500 MB (warn) | 停 `mysql-fineui` 等其它项目容器 |
| 容器健康 | `qt-postgres` + `qt-minio` healthy | deploy 会自动 `compose up -d` 拉起 |
| `qt-app.service` 已装 + 可 enable | 必须 | `sudo cp ops/qt-app.service /etc/systemd/system/ && sudo systemctl daemon-reload` |

历史教训:
- v0.13.6 (2026-07-29): build cache 累计 15.8GB 把 49G 盘写满 → 引入磁盘检查
- v0.9.7/v0.10.3/v0.13.4: 3.5GB 机器 Turbopack OOM → 引入内存检查 + OOM 重试
- 2025-09~2026-06: cron 静默失败 9 个月 → 部署后 cron 健康自检

## 六、远端机器上的常驻文件

| 路径 | 用途 |
|---|---|
| `/opt/qt/.env` | 数据库/MinIO/NextAuth secret (gitignore, 手工维护) |
| `/opt/qt/docker-compose.prod.yml` | 仅 PG + MinIO 基础设施编排 |
| `/etc/systemd/system/qt-app.service` | 主路径 (来自 ops/qt-app.service), 启 native next start |
| `/etc/cron.d/qt-jobs` | 由 `sync-cron.sh` 与仓库 `ops/qt-jobs.cron` 同步 (run-all/healthcheck/backup/audit/cert-check; 周报已于 v0.29.0 移除；audit 行命令未变，年限以页面配置为准) |
| `/etc/nginx/conf.d/qt-biz.conf` | 上游 127.0.0.1:3000 反代 + 502 fallback; 上传代理单独 25m, 其余 2m |
| `/var/log/qt-deploy.log` | 部署日志 (deployed 路径, 跟 stdout 一致) |
| `/var/log/qt-cron.log` | cron 标准输出/错误日志 (run-all/backup/healthcheck/`audit-cleanup.sh` curl 结果；单次任务结构化执行记录查 DB `JobRun` / 系统概览) |
| `/opt/qt/backups/` | 本地 PG dump 30 天滚动 + MinIO 镜像；含 `backup.sh` EXIT trap 写的 `last-backup.json` 状态文件（供系统概览备份探针读取，写失败不影响备份原退出码） |
| MinIO 默认桶 `audit-archive/yyyy/mm/` 前缀 | 操作日志超期归档的 `.jsonl.gz` 对象；元数据与 sha256 记录在 DB `ArchiveBatch` 表，下载走应用鉴权接口而非直接暴露 MinIO |
| `/opt/qt/docker-data/postgres` | PG 16 数据卷 |

## 七、首次装机 (全新 ECS)

见 [docs/ops/deploy-history/v0.1.0-first-deploy.md](deploy-history/v0.1.0-first-deploy.md) (历史档案, 装机流程 v0.1.0 写过一次, 之后没变)。

涉及: Aliyun Linux 3 / Node 20+ / docker + compose 插件 / git / nginx / 时区 Asia/Shanghai。

## 八、未做但建议跟进

- **CI 自动化**: 目前是手动触发 (本地 Mac 跑 `remote-deploy.sh`), 没接 GitHub Actions (切 native 后 build 更快, 试水 CI 更便宜)
- **Feishu 部署通知**: deploy 开始/成功/失败时推 `FEISHU_WEBHOOK_URL` (现成的 webhook 已有, 部署侧没接)
- **蓝绿部署**: 当前是 `systemctl restart` 单实例切; 想 0 downtime 加新实例 + nginx upstream switch (native 模式下 `.next` 目录可同时存在, 难度低)
- **MySQL/其它项目挤占编译内存**: 长期方案是把 `mysql-fineui` 等其它项目挪出本机或升配 4GB+; native 模式下压力减小但仍是潜在瓶颈
