# 生产运维模板目录（`ops/`）

> 本目录保存的是服务器 `/etc` 下配置文件的**仓库模板**，以及 2026-06 旧数据迁移归档。日常部署、回滚、首次装机请看 [../docs/ops/deploy-current.md](../docs/ops/deploy-current.md)，健康检查、日志、备份与故障处理请看 [../docs/ops/operations-runbook.md](../docs/ops/operations-runbook.md)。

## 1. 目录与文件清单

| 文件/目录 | 服务器安装位置 | 用途与是否自动同步 |
|---|---|---|
| `qt-app.service` | `/etc/systemd/system/qt-app.service` | native Next.js 应用 unit（`qt-app.service`）。**`deploy.sh` 只检查 unit 存在并 enable，不会自动复制或更新它**；改了模板需手工 `cp` + `daemon-reload` + restart |
| `qt-jobs.cron` | `/etc/cron.d/qt-jobs` | 定时任务定义（`/etc/cron.d` 格式：分 时 日 月 周 用户 命令）。**部署会自动调用 `scripts/prod/sync-cron.sh` 幂等同步**（有差异先备份到 `/var/backups/qt-cron/` 再安装并尝试重启 cron） |
| `nginx/qt-biz.conf` | `/etc/nginx/conf.d/qt-biz.conf`（或发行版对应 include 目录） | 反向代理模板（上游 `127.0.0.1:3000`、上传 25m 独立 location、SSE 关缓冲、502 静态兜底等）。**`deploy.sh` 从不自动覆盖它**，只在部署尾部跑上传体积探针 |
| `legacy/` | 不作为运行配置安装 | 2026-06 FineUI MySQL → PostgreSQL 一次性迁移归档说明、已跟踪的历史报告，以及本地可能存在但 gitignored 的 dump/CSV。说明见 [legacy/README.md](legacy/README.md) |

## 2. `qt-app.service`：运行方式与注意事项

当前 unit 关键配置（以文件原文为准）：

- `[Unit]`：`After=network-online.target docker.service`，`Wants=network-online.target`（PG/MinIO 在 Docker，先等网络和 docker）。
- `[Service]`：
  - `Type=simple`、`User=root`、`WorkingDirectory=/opt/qt`、`EnvironmentFile=/opt/qt/.env`。
  - `ExecStart=/usr/bin/node node_modules/next/dist/bin/next start -p 3000 -H 127.0.0.1`：**直接调用 Node 二进制**，不经 npm/pnpm；监听仅本机回环 `127.0.0.1:3000`，外部请求由 Nginx 转发。
  - `Restart=on-failure`、`RestartSec=5`、`LimitNOFILE=65535`；stdout/stderr 进 journald，`SyslogIdentifier=qt-app`（查看命令 `journalctl -u qt-app -f`）。
- **关于 `User=root`**：这是单机部署历史选择（减少 `/opt/qt` 文件属主和构建目录权限踩坑）。若安全整改要改成专用 `qt` 用户，必须同时规划 `/opt/qt/.next`、`node_modules`、`backups/` 等目录读写权限与构建用户一致性，改完完整验证构建/重启/上传/备份探针，不要只改一行 `User` 上线。
- **`/usr/bin/node` 路径**：systemd 环境 PATH 精简，不读用户 nvm shell 配置。如果服务器 `which node` 不是 `/usr/bin/node`，在**服务器 `/etc` 下的 unit 文件**里改 `ExecStart` 的 node 绝对路径，不要在 `/opt/qt/ops/qt-app.service` 改完留着不提交导致 `deploy.sh` preflight 报 git 脏。
- **`EnvironmentFile` 与 shell source 的差异**：systemd `EnvironmentFile` 按 key=value 解析，不支持 shell `export` 语法、命令替换或多行值；cron 用的是 bash `set -a && . /opt/qt/.env`，按 shell source 解析。因此 `.env` 保持最简单的 `KEY="value"` 格式，两种解析器都兼容（不要用 `export KEY=...` 行，否则 preflight 的 `grep ^KEY=` 也会漏判）。

### 安装/修改 unit 的标准步骤

```bash
cd /opt/qt
sudo cp ops/qt-app.service /etc/systemd/system/qt-app.service
# 若需调整 ExecStart/User，直接 sudoedit /etc/systemd/system/qt-app.service，保持仓库工作区干净
sudo systemctl daemon-reload
sudo systemctl enable qt-app.service
sudo systemctl restart qt-app.service
systemctl status qt-app.service --no-pager -l
journalctl -u qt-app.service -n 50 --no-pager
```

## 3. `qt-jobs.cron`：当前调度与同步

### 3.1 生效的 5 行任务（无独立周报行）

| 计划表达式 | 动作摘要 | 关键依赖 |
|---|---|---|
| `0 * * * *`（每小时整点） | root 执行 `POST http://127.0.0.1:3000/api/jobs/run-all` | bash 先 source `/opt/qt/.env`，请求头 `Authorization: Bearer ${CRON_SECRET}`；输出追加 `/var/log/qt-cron.log` |
| `5 * * * *`（每小时第 5 分） | root 执行 `/opt/qt/scripts/ops/cron-healthcheck.sh` | 无需手动 source（脚本内部自读 `/opt/qt/.env` 获取可选 `FEISHU_WEBHOOK_URL` 等） |
| `0 3 * * *`（每天 03:00） | root 执行 `scripts/prod/backup.sh`（`DOCKER_PG=qt-postgres BACKUP_DIR=/opt/qt/backups BACKUP_MIRROR_MINIO=1`） | source `.env` 取 DB 与 MinIO 连接；需要宿主机 `/usr/local/bin/mc` 可执行（镜像 MinIO） |
| `0 4 1 * *`（每月 1 号 04:00） | root 执行 `scripts/prod/audit-cleanup.sh 5` | 尾参 `5` 仅兼容打印提示；实际保留年限读页面参数 `operationLog.retentionYears` |
| `0 9 * * *`（每天 09:00） | root 执行 `POST .../api/jobs/certificates/expire-check`（头 `x-cron-secret`） | 同样先 source `.env`；该 job 也在 run-all 注册表里按去重跑 |

注意 cron.d 文件要求：

- 必须有 `用户` 列（仓库统一 `root`），文件权限 `root:root 0644`，不能是 0666（否则 crond 可能忽略文件）；文件末尾要有换行。
- 顶部 `SHELL=/bin/bash` 很重要：命令里用了 `set -a && . /opt/qt/.env`，在 `/bin/sh`（dash）下部分 shell 行为不同。
- `cat /etc/cron.d/qt-jobs` 看到 `${CRON_SECRET}` 字面变量是正常的，bash 在运行时 source `.env` 后才展开。不要把 secret 展开成明文写进 cron 文件。

### 3.2 同步与本地验证

```bash
# 服务器：日常 deploy.sh 会自动跑；手工同步用：
cd /opt/qt && sudo bash scripts/prod/sync-cron.sh

# 本地 Mac / 开发机无风险验证：指定 /tmp 目标路径与可写备份目录，不写 /etc、不重启 cron、不要求 root
QT_CRON_BACKUP_DIR=/tmp/qt-cron-backup-test bash scripts/prod/sync-cron.sh /tmp/qt-jobs.test
ls -l /tmp/qt-jobs.test
```

`sync-cron.sh` 护栏与行为：

- 源文件必须含 `set -a && . /opt/qt/.env`，且不得含匹配 `^[0-9*][^#]*/api/jobs/weekly-report` 的已退役周报行（注释行不算），否则拒绝安装退出非零。
- 目标已存在且 `cmp -s` 完全一致 → 打印“未变化”退出 0（零写入、不备份、不重启 cron）。
- **非 root 本地测试必须覆盖 `QT_CRON_BACKUP_DIR`**：脚本在检查目标是否存在之前就会无条件 `mkdir -p "${QT_CRON_BACKUP_DIR:-/var/backups/qt-cron}"`。普通用户直接跑 `sync-cron.sh /tmp/qt-jobs.test` 也会因无权创建 `/var/backups/qt-cron` 失败（上面推荐命令已实测首次安装、幂等不变、差异备份更新三种分支通过）。
- 有差异时：备份旧目标到 `${QT_CRON_BACKUP_DIR:-/var/backups/qt-cron}/qt-jobs.<时间戳>`（备份失败 `|| true` 不中断），写 `/etc/*` 时校验 `EUID=0` 并用 `install -o root -g root -m 644`（其他路径普通 `install -m 644`）。只有目标是 `/etc/cron.d/qt-jobs` 或显式设了 `QT_CRON_RESTART=1` 时才尝试 `systemctl restart cron` / `crond`（`|| true` 容错）。
- 额外开关：`QT_CRON_REQUIRE_ROOT=1` 可强制任何路径都要求 root；`QT_CRON_RESTART=1` 可强制自定义路径测试后也走 cron 重启分支（生产调试慎用）。

## 4. Nginx 模板要点与已知小缺陷

`ops/nginx/qt-biz.conf` 包含：

- 全局 `client_max_body_size 2m`，`location ^~ /api/files/upload/` 单独 `client_max_body_size 25m`（对应应用单文件 20MiB 上限；`deploy.sh` 尾部会 PUT 3MiB 未登录探针，期望返回 401 而不是 413）。
- `location = /api/messages/stream` 关闭 buffering/cache、超时 1h 和 `X-Accel-Buffering: no`（消息 SSE 实时推送必需）。
- 代理头 `Host / X-Real-IP / X-Forwarded-For / X-Forwarded-Proto` 与 `Connection ""`（影响登录 IP 限速取真实 IP 以及 Cookie/重定向 URL）。
- 错误页：502/504 由 Nginx 直接 `try_files /502.html`（`root /opt/qt/public`），500/501/503 反代到 Next `/502` 路由；`/_next/static/` 缓存 1 年，`/static/` alias 到 `/opt/qt/public/`。
- **已知模板缺陷**：`location = /healthz` 写的是 `proxy_pass http://qt_biz_upstream/api/healthz;`，但应用没有 `/api/healthz` 路由，所以 `/healthz` 会返回 Next 404。使用监控探针前先修正服务器配置（可改为 `http://qt_biz_upstream/login;`）或直接用 `/login` 判活；详见 [运维 Runbook §1](../docs/ops/operations-runbook.md)。
- **合并而不是盲覆盖**：服务器文件通常有真实域名、HTTPS 证书或额外配置。改模板后先备份 `/etc/nginx/...`，把缺失 location 合并进现有 `server` 块，执行 `sudo nginx -t && sudo systemctl reload nginx`。

## 5. 日志轮转与安全清单

建议服务器配置 `/etc/logrotate.d/qt-cron`（cron 用 `>>` 重定向持有文件句柄，`copytruncate` 避免改 inode 后日志写到已删除文件）：

```bash
echo '/var/log/qt-cron.log { daily rotate 14 compress missingok notifempty copytruncate }' | sudo tee /etc/logrotate.d/qt-cron
```

安全红线：

- `.env` 只放 `/opt/qt/.env`（`chmod 600`），不要复制进 `ops/` 或 `/etc` 模板里提交。最小必要键含 `DATABASE_URL`、`MIGRATION_DATABASE_URL`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY`、`CRON_SECRET`、`NEXTAUTH_SECRET`、`NEXTAUTH_URL`、`APP_ENC_KEY_HEX`，生产运行还必须 `APP_PUBLIC_URL`（HTTPS 站点配 `FORCE_HTTPS=true`）。
- MinIO（`:9000/:9001`）、PostgreSQL（`:5432`）与应用（`:3000`）均只监听 `127.0.0.1`，云安全组不要对公网开放。附件一律经 Next 鉴权代理访问。
- 修改仓库 `ops/` 模板后按正常 git 流程提交推送；生产服务器拉代码后，systemd 与 Nginx 模板仍需按上述说明手工同步（cron 由 deploy 自动同步）。
