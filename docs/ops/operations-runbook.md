# 生产日常运维与故障处理 Runbook

> 适用环境：生产单机 `/opt/qt`，native `qt-app.service` + Docker `qt-postgres` / `qt-minio` + 宿主机 Nginx + `/etc/cron.d/qt-jobs`。部署与回滚步骤见 [deploy-current.md](deploy-current.md)，全新数据库初始化见 [db-bootstrap.md](db-bootstrap.md)。
>
> 下文未特别标“高危/写入”的命令均为只读巡检或幂等状态查询。执行重启、清理、恢复、迁移 resolve 前先确认当前机器和目标库，不要在不相关会话里复制执行。

## 1. 30 秒状态速查

```bash
systemctl is-active qt-app.service
systemctl status qt-app.service --no-pager -l | head -40
ss -ltnp | grep ':3000 ' || true
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
docker compose -f /opt/qt/docker-compose.prod.yml ps
curl -s -o /dev/null -w '/login -> %{http_code}\n' http://127.0.0.1:3000/login
curl -s -o /dev/null -w 'nginx /login -> %{http_code}\n' http://127.0.0.1/login
curl -s -o /dev/null -w '/dashboard -> %{http_code}\n' http://127.0.0.1/dashboard
curl -s -o /dev/null -w '/api/customers -> %{http_code}\n' http://127.0.0.1/api/customers
df -h /opt/qt
free -m
```

预期：应用监听 `127.0.0.1:3000`；直连 `:3000/login` 和经 Nginx `/login` 返回 200，未登录 `/dashboard` 返回 307，`/api/customers` 返回 401。

最近日志（分享日志前先遮盖密码、token、身份证号等敏感信息）：

```bash
journalctl -u qt-app.service -n 200 --no-pager
journalctl -u qt-app.service --since '30 min ago' --no-pager
tail -n 150 /var/log/qt-cron.log
tail -n 100 /var/log/qt-deploy.log
tail -n 100 /tmp/qt-deploy.log
```

日志文件分工：`/var/log/qt-deploy.log` 由 `_lib.sh` 持久化；`/tmp/qt-deploy.log` 是 `remote-deploy.sh` 远端 tmux 管道 `tee` 的最后一次部署日志，用于读取真实 `EXIT=` 退出码。

### `/healthz` 与 `/api/system/health` 的区别（重要）

- `GET /api/system/health` **需要登录 session 且用户具有 `SYSTEM_OPS.READ`**，返回应用、DB、MinIO、磁盘、备份和 cron 心跳报告；未登录返回 401，不能给匿名 Uptime 探针用。
- 仓库模板 `ops/nginx/qt-biz.conf` 的 `location = /healthz` 目前写的是 `proxy_pass http://qt_biz_upstream/api/healthz;`，而应用**没有** `/api/healthz` 路由，因此访问 `/healthz` 会落到 Next 404。
- 在修正该模板/服务器配置前，外部存活检查请用 `http://<host>/login`（期望 200）或服务器本机 `127.0.0.1:3000/login`。若要把 Nginx `/healthz` 修好：先备份服务器现有配置（不要直接整文件覆盖自定义域名/TLS 配置），把该 location 的 `proxy_pass` 改为 `http://qt_biz_upstream/login;`，再执行 `sudo nginx -t && sudo systemctl reload nginx` 并实测 `curl -i http://127.0.0.1/healthz`。

## 2. 系统概览页与健康告警阈值

有 `SYSTEM_OPS.READ` 的管理员打开【系统 → 系统概览】（`/admin/system`）：

- 查看 DB 连通与延迟/库大小、MinIO `HeadBucket`、磁盘剩余比例、最近备份文件与 `last-backup.json`、cron 心跳（最近 `JobRun` 启动时间）。
- 查看任务注册表与 `JobRun` 历史，打开运行详情；有 `SYSTEM_OPS.UPDATE` 时可手动执行单个任务或全部任务（按钮有前端在途锁，service 还有数据库级单飞）。

`GET /api/system/health` 的告警规则（外部 IO 探针超时 3 秒）：

| 告警 code | 级别 | 条件 |
|---|---|---|
| `DB_DOWN` / `MINIO_DOWN` | critical | DB `SELECT 1` 失败，或已配置 MinIO 的 `HeadBucket` 失败（MinIO 未配置则跳过此项） |
| `DISK_PROBE_FAILED` / `DISK_LOW` | warn / critical | `statfs` 探测失败 warn；可用比例 `<10%` warn、`<5%` critical |
| `BACKUP_PROBE_FAILED` | critical | 读备份目录失败（权限/IO 异常） |
| `BACKUP_FAILED` / `BACKUP_STALE` | critical | `last-backup.json` 标记失败，或最近一次成功备份距今超过 **26 小时**（状态 JSON 缺失时回退最新 `.dump` mtime；目录里从未有过 dump 且状态缺失时不报 stale） |
| `CRON_NEVER` / `CRON_STALE` | warn / critical | 没有任何 `JobRun` 记录 warn；最近一次任务启动距现在超过 **75 分钟** critical |

## 3. 定时任务与 cron 排障

### 当前 `/etc/cron.d/qt-jobs` 计划（与仓库 `ops/qt-jobs.cron` 一致）

| 时间 | 动作 | 日志/备注 |
|---|---|---|
| 每小时整点 | `POST http://127.0.0.1:3000/api/jobs/run-all`（`Authorization: Bearer ${CRON_SECRET}`） | 写入 `/var/log/qt-cron.log`；触发 `inRunAll` 的全部 15 个注册任务（含各自最小间隔节流） |
| 每小时第 5 分 | `/opt/qt/scripts/ops/cron-healthcheck.sh` | 追加自检结果到 `/var/log/qt-cron.log`；与整点任务错开 |
| 每天 03:00 | `backup.sh`（`DOCKER_PG=qt-postgres`、`BACKUP_DIR=/opt/qt/backups`、`BACKUP_MIRROR_MINIO=1`） | PG custom dump 到本地并镜像到 MinIO `qt-backups` 桶，默认滚动 30 天 |
| 每月 1 号 04:00 | `audit-cleanup.sh 5` | 尾参 `5` 已忽略；实际年限读在线参数 `operationLog.retentionYears`；调用应用接口先归档再删库 |
| 每天 09:00 | `POST /api/jobs/certificates/expire-check`（`x-cron-secret`） | 证书到期专项入口；`certificate-expiry-check` 也在每小时 run-all 里按去重规则跑 |

所有业务 curl 命令都以 `cd /opt/qt && set -a && . /opt/qt/.env && set +a` 开头。**`cat /etc/cron.d/qt-jobs` 看到的是字面 `${CRON_SECRET}` 是正常的**：crond 用 `/bin/bash` 执行命令行时先 source `.env`，bash 随后才展开变量。不要把真实 secret 展开后明文写进 cron 文件。

经营周报已退役：`/api/jobs/weekly-report` 和 `/api/jobs/weekly-business-report` 返回 410，`sync-cron.sh` 会拒绝仍含 `/api/jobs/weekly-report` 活跃调度行的源文件。

### cron 服务名与同步

- RHEL/CentOS/Aliyun Linux 服务名通常是 `crond`，Debian/Ubuntu 是 `cron`：`systemctl is-active crond || systemctl is-active cron`。
- 仓库模板同步命令（有差异先备份到 `/var/backups/qt-cron/` 再安装并尝试 restart `cron`/`crond`）：

```bash
cd /opt/qt && sudo bash scripts/prod/sync-cron.sh
```

- `deploy.sh` 每次 pull 后会自动跑 `sync-cron.sh`，并在尾部检查 `/etc/cron.d/qt-jobs` 含 `set -a && . /opt/qt/.env`、无残留周报行。

### 手动触发与结果判读

以下会真实执行提醒、自动状态推进、快照与 `JobRun` 写入：

```bash
cd /opt/qt
set -a && . /opt/qt/.env && set +a
curl -fsS -X POST -H "Authorization: Bearer ${CRON_SECRET}" http://127.0.0.1:3000/api/jobs/run-all > /tmp/run-all-manual.json
node -e 'const j=require("/tmp/run-all-manual.json"); console.log("code=",j.code); for(const r of j.data?.results||[]) console.log(r.job, r.error?("ERROR: "+r.error):(r.skipped?"SKIPPED":"OK"), JSON.stringify({created:r.created,scanned:r.scanned,updated:r.updated}))'
/opt/qt/scripts/ops/cron-healthcheck.sh --verbose
```

**不要只看 HTTP 200 就认为全部任务成功**：`runAllJobsViaRegistry` 会捕获每个任务异常并在该任务结果里返回 `error`，整体接口仍返回 HTTP 200。必须同时检查：

1. 顶层 JSON `code === 0`；
2. `data.results[]` 各项是否有 `error`（以及 `skipped` 是否为预期的最小间隔节流）；
3. DB `JobRun` 或系统概览页对应任务的最新 `status` 是否为 `SUCCESS`（`PARTIAL` / `FAILED` / `TIMEOUT` 都要处理）。

### `cron-healthcheck.sh` 检查内容与退出码

脚本实际检查 5 项：crond/cron active、`/var/log/qt-cron.log` 最后一条 `"at":"..."` JSON 记录距现在不超过 2 小时、3000 端口监听（`ss`/`netstat`）、`GET ${APP_URL:-http://127.0.0.1:3000}/login` 返回 200 或 307、`docker exec qt-postgres pg_isready -U qt_app -d qt_biz`。失败时写 `/var/log/qt-cron.log`；若 `.env` 配了 `FEISHU_WEBHOOK_URL`，还会推送飞书卡片（推送失败不阻断）。

- 退出码：**0** = 无 fail（warn 也算 0），**1** = 至少一项 fail。脚本头部注释提到 2，但当前实现底部只显式返回 0 或 1。
- 参数解析只看第一个位置参数 `$1`（`--verbose` 打开逐项打印；脚本本身跑一次就结束、无循环，`--once` 变量赋值后未再使用）。因此看详细输出只传 `--verbose` 即可，不要传 `--verbose --once` 以为第二个参数还会被处理。
- 自检脚本自己写进 `/var/log/qt-cron.log` 的汇总行不含 `"at":"..."`，因此不会掩盖 `run-all` 没跑的问题。

### 任务失败常见原因

| 现象 | 常见根因与处理 |
|---|---|
| `message-archive` 报 `42501 permission denied for table MessageArchive` | 历史建表迁移漏 GRANT，已由 `202612311210_message_archive_grant_qt_app` 幂等回填；确认新迁移已应用，并以实际运行时角色核查 `has_table_privilege`（见 §7） |
| `message-archive` 事务失败但主表行数没少 | 归档在 `$transaction` 内先写归档表后删 `Message`，失败整体回滚，不会半截丢消息；修好权限后手动触发或等下小时 |
| `contract-auto-publish` 扫描多但 `created=0` | 草稿缺字段或缺附件，任务静默 skip；在合同详情用“检查是否可发布”看 `missing[]` |
| `contract-auto-complete` 不收尾逾期合同 | 自动完结必须 `endDate < now` **且**开票净额与确认回款双 ≥ 总额−0.01；已逾期未收齐不会自动关，走 `contract-stale-notify` |
| 某任务一直 skipped | 受 `minIntervalHours` 节流（AI 维护、审计归档 24h）或同 code 已有 `RUNNING` 行（数据库部分唯一索引单飞）；先看最近 `finishedAt`，超时 `RUNNING` 会在下次执行前回收为 `TIMEOUT` |
| 手动调 `/api/jobs/...` 返回 401/403/429 | secret 错误或 session 无 `SYSTEM_OPS.UPDATE` 会被拒；`proxy.ts` 对 `/api/jobs/run-all` 另有每 IP 10 次/分钟桶，短时频繁重试会拿 429 |

## 4. 数据库备份与恢复

### 4.1 备份机制与手动备份

`scripts/prod/backup.sh` 行为：

1. 用 `MIGRATION_DATABASE_URL`（未设则回退 `DATABASE_URL`）解析出 DB 用户与密码，在 `qt-postgres` 容器内执行 `pg_dump --format=custom --no-owner --no-acl --schema=public` 写到本地 `<BACKUP_DIR>/<DB_NAME>_YYYYMMDD_HHMMSS.dump`。
2. `docker cp` 进容器后用 `pg_restore --list` 做目录完整性检查；**注意：这一步失败只打印 WARN，脚本仍会继续镜像并可能最终输出 `[OK] backup done`**，所以关键恢复前请独立再验一次。
3. `BACKUP_MIRROR_MINIO=1`（或 `auto` 检测到 `mc` 与密钥）时用 `mc cp` 上传到 `MINIO_BACKUP_BUCKET`（默认 `qt-backups`）并标记 `minioMirrored=true`。
4. 删除本地和 `qt-backups` 中超过 `DAYS_TO_KEEP`（默认 **30** 天）的旧 `.dump`。
5. 退出 trap 原子写 `<BACKUP_DIR>/last-backup.json`（字段含 `ok/finishedAt/durationMs/fileName/sizeBytes/minioMirrored/exitCode`），供健康页读取。

手动触发一次备份（写备份文件，正常运维操作）：

```bash
cd /opt/qt
set -a && . /opt/qt/.env && set +a
DOCKER_PG=qt-postgres BACKUP_DIR=/opt/qt/backups BACKUP_MIRROR_MINIO=1 bash /opt/qt/scripts/prod/backup.sh
cat /opt/qt/backups/last-backup.json
```

宿主机建议同时配置 logrotate（`copytruncate` 兼容一直打开日志文件句柄的重定向方式）：

```bash
echo '/var/log/qt-cron.log { daily rotate 14 compress missingok notifempty copytruncate }' | sudo tee /etc/logrotate.d/qt-cron
```

### 4.2 三种存储位置不要混淆

| 内容 | 位置 | 说明 |
|---|---|---|
| PG 全库备份 | `/opt/qt/backups/*.dump` 与 MinIO **`qt-backups`** 桶 | custom 格式；**不含 owner 和 GRANT ACL**（`--no-owner --no-acl`） |
| 业务附件原件与审计日志归档 gzip | MinIO **`MINIO_BUCKET`**（默认 `qt-biz-attachments`）桶 | 业务附件在 `contracts/`、`invoices/`、`employee-profiles/`、`tmp/` 前缀；审计归档在 `audit-archive/yyyy/mm/*.jsonl.gz`，元数据在 DB `ArchiveBatch` |
| 在线操作审计 | PostgreSQL `OperationLog` | 超期且归档校验成功的行才从该表删除；归档包可从审计日志页鉴权下载 |

备份脚本只 dump PG，不打包 MinIO 业务附件桶；业务附件的容灾依赖 MinIO 磁盘/快照或额外对象存储同步策略，不能用 PG dump 代替附件备份。

### 4.3 恢复演练（安全路径：恢复到全新隔离库）

**默认只恢复到新建隔离数据库验证，不直接覆盖生产 `/qt_biz`。** 覆盖现有生产库属于破坏性操作，必须先取得负责人明确确认、停应用并额外留一份当前即时备份。

第 1 步：选备份文件并独立验证目录可读（修改 `DUMP` 为实际文件）。

```bash
DUMP=/opt/qt/backups/qt_biz_YYYYMMDD_HHMMSS.dump
docker cp "$DUMP" qt-postgres:/tmp/restore-verify.dump
docker exec qt-postgres pg_restore --list /tmp/restore-verify.dump >/dev/null && echo "TOC OK"
docker exec qt-postgres rm -f /tmp/restore-verify.dump
```

第 2 步：在同一 PG 实例建一个全新空库并以 owner `qitai` 恢复（`--no-owner --no-acl` 的 dump 不会自己建角色）。

```bash
docker exec qt-postgres psql -U qitai -d postgres -v ON_ERROR_STOP=1 -c 'CREATE DATABASE qt_biz_restore_check OWNER qitai;'
docker cp "$DUMP" qt-postgres:/tmp/restore-check.dump
docker exec qt-postgres pg_restore -U qitai -d qt_biz_restore_check --no-owner --no-acl --exit-on-error /tmp/restore-check.dump
docker exec qt-postgres rm -f /tmp/restore-check.dump
```

第 3 步：**补回应用角色权限**（dump 不含 GRANT，漏了这一步应用会全线 42501）。

```sql
-- 在恢复出的 qt_biz_restore_check 库内，以 owner qitai 执行；前提 qt_app 角色在实例中存在
GRANT USAGE ON SCHEMA public TO qt_app;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO qt_app;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO qt_app;
```

若恢复到全新集群，先创建 `qt_app`（生产运行连接若为 `qt_app` 还需带 `LOGIN` 与密码，见 [db-bootstrap.md](db-bootstrap.md)）。也可设置 `ALTER DEFAULT PRIVILEGES FOR ROLE qitai IN SCHEMA public GRANT ALL ON TABLES TO qt_app;`（序列同理）帮助后续 owner 新建表，但不能替代上线前的显式权限核验。若运行时 `DATABASE_URL` 使用其他用户，给实际运行用户授权。

第 4 步：核对 `_prisma_migrations`、核心业务表行数、`Attachment` 元数据以及 `has_table_privilege`，并用独立测试环境连接恢复库验证登录与业务查询（不要把测试指向原生产库）。验证完成后清理演练库（**确认库名是你刚建的恢复库再执行**）：

```bash
docker exec qt-postgres psql -U qitai -d postgres -v ON_ERROR_STOP=1 -c 'DROP DATABASE qt_biz_restore_check;'
```

若演练后要做生产切换：优先采用“恢复到新库 → 验证完整 → 维护窗口停 `qt-app.service` → 备份原连接配置并切换 `.env` 的数据库 URL → 启动与冒烟”的路径，而不是在生产库上直接 `pg_restore --clean`（依赖、enum、部分索引差异容易导致半途失败留下半恢复状态）。DB 恢复后业务附件若缺失，必须同时从 MinIO 侧恢复对应对象，否则 `Attachment` 行存在但下载会失败。

## 5. 审计归档、AI 与在线参数运维

### 审计留存清理

- 页面：【系统 → 审计日志 → 留存治理】查看保留年限、可归档条数、`ArchiveBatch` 批次并下载 `.jsonl.gz`（下载需 `OPERATION_LOG.EXPORT`；手动执行归档需 `OPERATION_LOG.UPDATE`）。
- 手动立即归档（**会删除超期 DB 日志，但前置条件是先成功上传 MinIO 并校验大小、建 `ArchiveBatch`**）：

```bash
cd /opt/qt
set -a && . /opt/qt/.env && set +a
/opt/qt/scripts/prod/audit-cleanup.sh
```

- 若脚本报错退出，先检查 MinIO 是否可达、业务桶是否存在/可写、`CRON_SECRET` 是否正确。在上传/校验/建批阶段失败不会删库日志。归档建批成功后按 5,000 条分块删除，若中途进程中断，已删部分已在 MinIO 与 `ArchiveBatch` 中有记录，剩余超期行会在下次运行继续处理。

### AI 排障速查

| 现象 | 排查顺序 |
|---|---|
| 经营解读显示规则摘要 | 检查是否配了 `DEEPSEEK_API_KEY`、`DEEPSEEK_BUSINESS_REPORT_ENABLED` 是否被设为 `"false"`、在线 `ai.enabled` 是否关闭；规则降级是设计内兜底，看卡片标识即可区分 |
| 预填/研判提示未启用或 503 | 查在线 `ai.enabled`、`ai.prefillEnabled`、`ai.reviewEnabled`（OCR/提取在任一相关开关开启时允许），以及 `DEEPSEEK_API_KEY`；未配 key 时预填/研判不会走规则降级 |
| 报 `AI_BUDGET_EXCEEDED` 或预算上限错误 | 查东八区当天 `ai.dailyCostLimitUsd`（默认 $5，独立日成本护栏）以及月预算 `budgetMode=BLOCK` 时当月成本是否已达 `ai.monthlyBudgetUsd`。月 BLOCK 只拦真实上游出站、缓存命中仍免费放行；日护栏规则以 `server/services/ai/budget.ts` 与 `client.ts` 当前实现为准 |
| 预填/研判一直排队或失败 | `/admin/ai-usage` → 任务队列查看 `PENDING/RUNNING/FAILED` 与疑似悬挂 `STALLED`（`RUNNING` 且 lease 超期）；只有 `FAILED` 可重试（重置 attemptCount），或用唤醒队列触发 drain。检查任务错误信息与 `journalctl -u qt-app` |
| OCR 422 | 附件类型只支持 PDF/doc/docx/JPG/PNG，且大小 ≤20MiB；检查是否加密 PDF、扫描质量或页数/文本量超流水线限制。通用附件能上传成功不代表它的格式一定支持 OCR |

## 6. 日常配置与前端缓存问题

- **改在线参数不生效**：确认改的是 `SystemConfig` 白名单项且保存接口返回成功（失败会整批回滚）。本进程保存后立即刷新缓存；跨进程最迟受 15 秒缓存 TTL 影响。密钥、模型名（`DEEPSEEK_MODEL` / `DEEPSEEK_EXTRACT_MODEL` / `DEEPSEEK_REVIEW_MODEL`）和 `DEEPSEEK_BUSINESS_REPORT_ENABLED` 不在线修改，仍需改 `.env` 后重启 `qt-app.service`。
- **改字典下拉没变**：管理页写操作会主动刷新当前标签页的字典缓存，但**跨浏览器标签页没有 BroadcastChannel 广播**，且 `useDict` 命中模块级 `Map` 后 SPA 路由切换不重拉。让使用者在另一个标签页**整页刷新（F5）**，不要只点菜单切换。后台直接 SQL 改字典不会触发任何前端缓存刷新，禁止这样维护。
- **角色权限改了别人没立即生效**：权限缓存 TTL 2 秒，`updateRole` 会 bump 相关用户 `roleVersion` 并清本进程缓存，正常下一两个请求生效；但菜单是客户端按 `session.user.permissions` 渲染，已打开页面若菜单没刷新，让用户刷新页面或重新进入。注意 service 的角色硬门（如对账写操作只准 FINANCE/ADMIN）不会因为多勾了资源 action 而放开。

## 7. 高频故障对照表

| 现象 / 报错 | 定位与处理 |
|---|---|
| 浏览器登录后又回登录页、`session-revoked` | 1) 该账号是否在另一台设备/标签页重新登录（单点登录 `sessionVersion` +1 会踢旧设备）；2) HTTPS 站点是否忘了 `FORCE_HTTPS=true`；3) 服务器时间是否漂移 |
| 历史版本页面报 500 `错误编号: 1278669662`（日志 `JWT Claims Set MUST be an object` + `mustChangePassword` of undefined） | v0.32.0 及之前版本在会话被顶号/禁用/删除后的 NextAuth `jwt.encode`/`session` 回调链路缺陷，`v0.32.1` 已修复。升级部署后让用户刷新页面即可自动跳回 `/login?reason=session-revoked`（无需手工清 Cookie）；若临时不能升级，让用户手动清除站点 Cookie 或开无痕窗口重新登录可绕过死循环 |
| 登录接口 429 | `proxy.ts` 对 credentials signin 有 5 次/分钟桶，route 层有 5 分钟 20 次失败 IP 限速，账号另有 DB 失败锁定。停止连续重试；管理员可在审计日志 → 安全审计解锁账号（同时清账号锁定与最近 IP 桶） |
| 登录后所有业务 API 返回 403“请先修改登录密码” | 账号 `mustChangePassword=true`（新建员工或管理员重置密码后的预期行为），到 `/change-password` 完成改密 |
| 密码重置链接无效/过期 | token 30 分钟过期且一次性；且当前登录页不发放 token。正常路径请管理员在【员工列表】重置密码，再用临时密码登录改密 |
| `permission denied for table <X>`（SQLSTATE `42501`） | 运行时账号缺表级 GRANT，`BYPASSRLS` 不解决表权限。用 `has_table_privilege('<runtime_user>', 'public."<X>"', 'SELECT')` 核查；修复用**新迁移**幂等 GRANT，并对当前库用 owner 立即执行同样的带 `pg_roles` 保护 GRANT 恢复服务，不要改旧迁移文件 |
| `must be owner of type` / `must be owner of table`（42501） | 迁移误用运行时账号跑了。`prisma.config.ts` 读 `DATABASE_URL`；手工迁移必须显式 `DATABASE_URL="$MIGRATION_DATABASE_URL"`（owner）再执行 |
| fresh DB 报 `role "qt_app" does not exist`（42704） | `20260704/20260711` 裸 GRANT 前置角色缺失。先用 owner 执行幂等 DO 块创建 `qt_app` 角色，再走 `scripts/shared/migrate-deploy.sh`（见 [db-bootstrap.md](db-bootstrap.md)） |
| fresh DB 卡在 `20260817_reconciliation_fixes`（`relation "BankTransaction" does not exist`） | 说明误跑了裸 `prisma migrate deploy`（包括 `deploy.sh` 内联步骤，它只兜底 `20260630`）。全新库首次迁移应改用受控 `scripts/shared/migrate-deploy.sh`；不要手工把其他失败 migration 标成 applied |
| 上传附件返回 Nginx 413 | 服务器 Nginx 全局 `client_max_body_size 2m` 生效，但 `/api/files/upload/` location 缺失或未 reload。合并 `ops/nginx/qt-biz.conf` 中该 location（`25m`）后 `sudo nginx -t && sudo systemctl reload nginx`；用未登录 3MiB 探针验证返回 401 而非 413。应用自身 >20MiB 也返回 413，属正常业务限制 |
| 下载旧附件 404 或预览提示历史链接失效 | 先确认 `Attachment.deletedAt` 是否为空、对象是否在 MinIO 桶中存在；早期 `placeholder.local` 或旧相对路径 JSON 记录可能只有历史快照没有真实 MinIO 对象。不要靠伪造 URL 修数据 |
| SSE 红点不实时刷新 | 检查 Nginx `location = /api/messages/stream` 是否 `proxy_buffering off` 与 1h 超时、浏览器网络面板 `/api/messages/stream` 是否持续 200；SSE 异常断开后前端有回查兜底，可先看 `/api/messages/unread-count` 是否正常 |
| 部署 preflight 失败：工作区脏 / 磁盘 <3G / `.env` 缺 key | 脏工作区先在服务器 `git status` 查来源（不要直接 `git checkout --` 丢运维临时改动）；磁盘 <3GB 先清理 dangling 镜像/构建缓存并查大日志/备份；preflight 检查 8 个 key：`DATABASE_URL`、`MIGRATION_DATABASE_URL`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY`、`CRON_SECRET`、`NEXTAUTH_SECRET`、`NEXTAUTH_URL`、`APP_ENC_KEY_HEX`（生产启动还强制 `APP_PUBLIC_URL` 与非占位密钥） |
| 部署中途失败且网站打不开 | `deploy.sh` 在 `next build` **之前**就 `systemctl stop qt-app.service` 释放内存。因此构建或后续步骤失败时旧进程已被停掉。先看 `journalctl -u qt-app -n 100`；若旧 `.next` 未被破坏且 DB 未执行不兼容迁移，可临时 `sudo systemctl start qt-app.service` 恢复，否则按 [deploy-current.md](deploy-current.md) 执行 `rollback.sh` |
| 回滚后新功能报表/权限报错 | `rollback.sh` 不反向迁移 DB。常见原因是旧代码不认识新权限资源（如在旧版角色页保存权限丢掉新资源）或前后端契约差异；回滚窗口内避免在旧版后台改角色权限，必要时从备份核对 `Role.permissions` |

## 8. 权限自检 SQL（只读）

以 owner 在业务库执行，排查“运行用户能否读某张表”（把 `<runtime_user>` 换成 `DATABASE_URL` 里实际的用户名，不要盲抄 `qt_app`）：

```sql
SELECT current_user,
       (SELECT rolname FROM pg_roles WHERE rolname = '<runtime_user>') AS role_exists,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = '<runtime_user>') AS bypass_rls,
       (SELECT rolcanlogin FROM pg_roles WHERE rolname = '<runtime_user>') AS can_login;
SELECT table_name,
       has_table_privilege('<runtime_user>', format('public.%I', table_name), 'SELECT') AS can_select,
       has_table_privilege('<runtime_user>', format('public.%I', table_name), 'INSERT') AS can_insert
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;
```

确认实际连接用户可直接看当前会话：`SELECT current_user, session_user;`（用 `psql` 连 `DATABASE_URL` 时注意 `psql` 不接受 Prisma 的 `?schema=public` 参数，需去掉 query 部分）。
