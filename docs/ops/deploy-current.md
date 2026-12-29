# qt-biz 生产部署 — 当前流程 (v0.16.0+: native systemd)

> 适用版本: v0.16.0 起。架构: 单机 ECS (Aliyun Linux 3), 3.5GB RAM。
>
> **App = native systemd** (`qt-app.service`), PG/MinIO 仍 docker (host 网络, 数据卷持久)。
>
> 历史事故档案 / docker 时期 / 早期部署记录: 见 [docs/ops/deploy-history/](deploy-history/)。
>
> **为什么换 docker → native**: v0.15.x 单次部署 14min+ (dockerd 1.7GB + hermes 0.5GB, build 425MB 可用 → swap)。native 借 Turbopack `.next/cache` 增量复用, 30s–2min 一次。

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
10. systemctl restart qt-app.service              (重启 native 应用)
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
| `/etc/cron.d/qt-jobs` | 由 `sync-cron.sh` 与仓库 `ops/qt-jobs.cron` 同步 (run-all/healthcheck/backup/audit/cert-check; 周报已于 v0.29.0 移除) |
| `/etc/nginx/conf.d/qt-biz.conf` | 上游 127.0.0.1:3000 反代 + 502 fallback; 上传代理单独 25m, 其余 2m |
| `/var/log/qt-deploy.log` | 部署日志 (deployed 路径, 跟 stdout 一致) |
| `/var/log/qt-cron.log` | cron 日志 (run-all/backup/healthcheck) |
| `/opt/qt/backups/` | 本地 PG dump 30 天滚动 + MinIO 镜像 |
| `/opt/qt/docker-data/postgres` | PG 16 数据卷 |

## 七、首次装机 (全新 ECS)

见 [docs/ops/deploy-history/v0.1.0-first-deploy.md](deploy-history/v0.1.0-first-deploy.md) (历史档案, 装机流程 v0.1.0 写过一次, 之后没变)。

涉及: Aliyun Linux 3 / Node 20+ / docker + compose 插件 / git / nginx / 时区 Asia/Shanghai。

## 八、未做但建议跟进

- **CI 自动化**: 目前是手动触发 (本地 Mac 跑 `remote-deploy.sh`), 没接 GitHub Actions (切 native 后 build 更快, 试水 CI 更便宜)
- **Feishu 部署通知**: deploy 开始/成功/失败时推 `FEISHU_WEBHOOK_URL` (现成的 webhook 已有, 部署侧没接)
- **蓝绿部署**: 当前是 `systemctl restart` 单实例切; 想 0 downtime 加新实例 + nginx upstream switch (native 模式下 `.next` 目录可同时存在, 难度低)
- **MySQL/其它项目挤占编译内存**: 长期方案是把 `mysql-fineui` 等其它项目挪出本机或升配 4GB+; native 模式下压力减小但仍是潜在瓶颈
