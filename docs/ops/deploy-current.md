# qt-biz 生产部署与回滚（当前流程）

> 适用形态（v0.16.0 起）：阿里云 Linux 单机 `/opt/qt`；Next.js 由 **native systemd `qt-app.service`** 直接运行（`127.0.0.1:3000`），PostgreSQL 16 与 MinIO 由 **`docker-compose.prod.yml`** 托管（仅绑定 `127.0.0.1`），宿主机 Nginx 反代 80/443，`/etc/cron.d/qt-jobs` 定时触发任务。应用不再构建或回退 Docker 镜像。

> 本文对照当前 `scripts/prod/deploy.sh`、`rollback.sh`、`remote-deploy.sh`、`_lib.sh` 与 `sync-cron.sh` 编写（核对日期 2026-12-31）。**脚本和本文出现的“历史注释”若与代码不一致，以代码实际行为为准**——下文已专门标出几处已知脚本陷阱。历史 docker 时代记录见 [deploy-history/README.md](deploy-history/README.md)，日常巡检/备份/恢复见 [operations-runbook.md](operations-runbook.md)。

## 1. 部署前必知的核心事实

1. **不是零停机发布**：`deploy.sh` 在 `next build` **之前**执行 `systemctl stop qt-app.service` 并强杀残留 `next-server`，目的是释放 3.5GB 机器上的构建内存。从 build 开始到新进程启动完成，业务处于短暂停机窗口（通常几十秒到几分钟，取决于缓存与改动）。
2. **两套数据库连接不能混用**：

   - `DATABASE_URL`：应用运行时连接。生产历史装机用 `qt_app`（`BYPASSRLS` 的 LOGIN 账号），只需要业务表 DML/sequence 权限；不能拿它跑 `ALTER TABLE` / `ALTER TYPE` owner-only DDL。
   - `MIGRATION_DATABASE_URL`：迁移与备份 dump 连接，**用户名为 `qitai`**（DB owner / 超级用户）。`deploy.sh` 从该 URL 用正则解析 `qitai` 的密码给 `docker-compose.prod.yml` 的 `POSTGRES_SUPER_PASSWORD`，用户名保持 `qitai` 可避免脚本推导失败。密码含特殊字符时用 URL 编码（避免字面 `@` 破坏解析）。

3. **包管理混用现状**：生产 `deploy.sh` / `rollback.sh` 用 **`npm ci` + `npx`**（看 `package-lock.json`），但全新库迁移封装 `scripts/shared/migrate-deploy.sh` 内部用 **`pnpm exec`**。全新装机需同时备好 npm 和 pnpm（CI 固定 pnpm `11.3.0`），并保证两份 lockfile 同步。
4. **日常部署不重置线上权限和在线配置**：部署跑 `seed-roles.ts --preserve-permissions`，只补缺内置角色和 `system` 占位用户，不覆盖 DB `Role.permissions/name/description`；也不跑全量 `npm run seed` 或 `seed-dicts`。因此角色页自定义授权、字典 `label/sort/isActive` 修改、`SystemConfig` 覆盖跨部署保留。新增默认权限通过新迁移一次性幂等合入。
5. **数据库 schema 只向前**：`deploy.sh` 与 `rollback.sh` 都不会自动反向迁移数据库。`deploy.sh` 向前应用新迁移；`rollback.sh` **完全不跑迁移**。
6. **单机单进程假设**：`deploy.sh` 用 `pgrep -f next-server` / `pkill -9 -f next-server` 判断和清理进程，内存限速、用户/权限/参数缓存、SSE hub 也在单进程内。同一台机器不要再混跑另一个 `next-server` 项目或并行跑两次部署。

## 2. 命令速查

| 操作 | 在哪里执行 | 命令 |
|---|---|---|
| 日常部署（服务器上） | `/opt/qt`（root） | `cd /opt/qt && sudo -E ./scripts/prod/deploy.sh` |
| 本地 Mac 预览 SSH 配置（不连远端） | 仓库根目录 | `./scripts/prod/remote-deploy.sh --dry-run`（**仍需本机有可读私钥且已配 `DEPLOY_HOST`**） |
| 本地 Mac 触发远端 tmux 部署 | 仓库根目录 | `./scripts/prod/remote-deploy.sh` |
| 远端同步执行（不用 tmux） | 仓库根目录 | `./scripts/prod/remote-deploy.sh --no-tmux`（本地断线会中断部署，仅调试建议） |
| 查看回滚候选 commit/tag | `/opt/qt` | `bash scripts/prod/rollback.sh --list`（只读） |
| 回滚到默认 `HEAD~1` | `/opt/qt`（root） | **先做下文 §5.1 的手工备份分支**，再 `bash /opt/qt/scripts/prod/rollback.sh` |
| 回滚到指定 commit/tag | `/opt/qt`（root） | `bash /opt/qt/scripts/prod/rollback.sh --to <sha-or-tag>`（同样先做手工备份） |
| 回滚时跳过 smoke（紧急） | `/opt/qt`（root） | `bash /opt/qt/scripts/prod/rollback.sh --to <target> --skip-smoke` |
| 手动同步 cron 模板 | `/opt/qt`（root） | `bash scripts/prod/sync-cron.sh` |
| 手动补发当前版本 `AppRelease` | `/opt/qt` | `set -a && . ./.env && set +a && npx tsx scripts/release/publish.ts`（或 `npm run release:publish`） |

常用日志：

```bash
journalctl -u qt-app.service -f
tail -f /var/log/qt-deploy.log
tail -f /var/log/qt-cron.log
tail -f /tmp/qt-deploy.log
```

## 3. `deploy.sh` 实际执行顺序与失败策略

### 3.1 步骤流水（以代码为准）

1. **self-rewrite 防脚本更新撕裂**：把自身 `deploy.sh` 和 `scripts/prod/_lib.sh` 复制到 `/tmp/qt-deploy.XXXXXX/`，设置 `QT_DEPLOY_REEXEC=1` 后 `exec bash` 运行 `/tmp` 稳定副本，避免 `git pull` 更新到正在执行的脚本导致 bash 字节偏移错位。随后 `require_root_or_docker` 检查 root 或可用 docker 权限（后续 systemctl/cron 操作实际建议直接用 root）。
2. **第 1 次 `preflight_check`**（任一硬失败立即退出，详见 §3.2）。
3. **`git pull --ff-only`**（要求当前在可快进分支；detached HEAD 或分叉会直接失败）。
4. **第 2 次 `preflight_check`**（pull 后分支/状态再查一次）。
5. **`sync-cron.sh`**：把仓库 `ops/qt-jobs.cron` 同步到 `/etc/cron.d/qt-jobs`。内容相同零写入；有差异先备份到 `/var/backups/qt-cron/` 再安装 `root:root 0644` 并尝试 `systemctl restart cron || systemctl restart crond`。源文件缺 `set -a && . /opt/qt/.env` 或含活跃周报行会报错退出（在停应用前失败）。
6. **检查 `qt-app.service`**：`systemctl cat` 查不到 unit 文件直接 exit 1（提示先安装 `ops/qt-app.service`）；未 enable 则执行 `systemctl enable`（不立即 start）。
7. **加载 `.env` 并推导 compose 变量**：`set -a; . ./.env; set +a`；导出 `POSTGRES_SUPER_PASSWORD`（从 `MIGRATION_DATABASE_URL` 的 `qitai:` 后密码段解析）与 `MINIO_ROOT_USER/MINIO_ROOT_PASSWORD`（从 `MINIO_ACCESS_KEY/SECRET_KEY`）。
8. **条件 `npm ci`**：通过 `git diff --name-only HEAD@{1} HEAD -- package.json package-lock.json patches/ prisma/` 判断依赖或 Prisma 是否变化：

   - 有变化：临时 `unset NODE_ENV`（防 `.env` 的 `production` 让 npm 省略 devDependencies 导致 `prisma/tsx` 缺失），执行 `npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund --registry=https://registry.npmmirror.com`；随后尝试 `npm install --prefer-offline --no-save patch-package ...` 补 `.bin` 链接并运行 `npm run postinstall`（postinstall 失败只告警）。`npm ci` 本体失败则硬退出。
   - 无变化：复用现有 `node_modules`，跳过重装。**注意它不看 `pnpm-lock.yaml` 是否变化**；且依赖 `HEAD@{1}` reflog 判断，若 reflog 丢失导致 diff 命令失败（脚本 `2>/dev/null` 吞掉），会误判为无需 `npm ci`。刚换过机器/清过 reflog 时先手工 `npm ci` 再部署。

9. **`npx prisma generate`**：总是执行。然后恢复脚本之前保存的 `NODE_ENV`（生产通常 `production`）。
10. **停旧服务释放内存**：`systemctl stop qt-app.service`，等 1 秒；若仍有匹配 `next-server` 的进程则 `pkill -9 -f next-server` 再等 1 秒。**从这里开始进入停机窗口。**
11. **native `next build`**：复用 `.next/cache` 增量编译，直接执行 `npx next build`（不走 `npm run build` 的 prebuild，但第 9 步已 generate），环境带 `SKIP_ENV_VALIDATION=1`、`NEXT_TELEMETRY_DISABLED=1`。构建失败立即退出，**脚本没有失败自动重启旧服务的 trap**（恢复方式见 §3.3）。
12. **启动基础设施**：`docker compose -f docker-compose.prod.yml up -d postgres minio`（只 up 这两个服务，不动数据卷，也不单独 up `minio-init`；应用首次用桶时 `ensureBucket` 会尝试建桶，`backup.sh` 上传前也会 `mc mb --ignore-existing`）。
13. **执行数据库迁移（owner）**：`DATABASE_URL="$MIGRATION_DATABASE_URL" npx prisma migrate deploy 2>&1 | tee /tmp/migrate.log`，检查 `PIPESTATUS[0]`：

    - 成功则继续。
    - 失败且日志含 `20260630_message_type_enum_index`：走脚本内联 enum fallback（补列类型转换/索引 DDL、`migrate resolve --applied`、再 `migrate deploy`）。**限制**：它的手工 `psql` DDL 使用的是 `.env` 里的 `DATABASE_URL`（运行时账号）而非 `MIGRATION_DATABASE_URL`，若运行账号非 owner 会权限失败；且完全不处理 `20260817` 雷区。已有生产库早已越过这两个迁移，所以日常不会触发；**全新生产库严禁靠 `deploy.sh` 首跑迁移，必须先按 §7 用 `migrate-deploy.sh` 引导完再部署**。
    - 其他迁移失败：不 resolve，原样打印日志尾部并 exit 非零（此时旧应用已停，按 §3.3 处理）。

14. **`release:publish`（失败只告警）**：`npx tsx scripts/release/publish.ts` 幂等写当前 `package.json` 版本的 `AppRelease`（读 `.git` commit 区间，发布人默认工号 `admin` 或 `RELEASE_PUBLISHER_EMPLOYEE_NO`，找不到回退首个 ACTIVE ADMIN）。失败打印手动补跑命令，**不阻断部署**。若数据库中该版本已有未软删记录则幂等跳过（即使上次内容不理想也不会覆盖；要重生成须先在 DB 软删旧行再重跑）。
15. **`seed-roles --preserve-permissions`（失败只告警）**：`npx tsx scripts/shared/seed-roles.ts --preserve-permissions` 确保内置角色与 `system` user 存在且不覆盖权限；失败只告警继续。**不要**按旧习惯不带参数手动跑 `seed-roles` 补救，不带参会重置角色权限。
16. **重启 `qt-app.service`**：先向 main 进程发非阻塞 `SIGTERM`，最长轮询 30 秒等 `next-server` 消失；超时未退则 `pkill -9 -f next-server` 并等 1 秒，再 `systemctl start qt-app.service`。随后最多约 10 秒轮询 `http://127.0.0.1:3000/login`；10 秒内未应答只 `log_warn`（后面 `smoke_test` 会硬拦截）。
17. **磁盘清理**：`docker image prune -f`（只清 dangling 镜像）与 `docker builder prune -f --keep-storage 4GB`（builder 缓存上限保留 4GB，不是全清）；失败忽略不阻断。
18. **`smoke_test`（硬失败）**：默认等待 `SMOKE_BOOT_WAIT=3` 秒后直连 `http://127.0.0.1:3000`（可用环境变量 `SMOKE_BASE` 覆盖），检查 `/login` = 200、`/dashboard` = 307、`/api/customers` = 401。任一不符 exit 1 并提示回滚。
19. **cron 配置护栏（硬失败）**：检查 `/etc/cron.d/qt-jobs` 含 `set -a && . /opt/qt/.env`（否则 `CRON_SECRET` 在 cron 环境为空），且无残留 `/api/jobs/weekly-report` 活跃行；不满足 exit 1。
20. **Nginx 上传体积探针**：向 `http://127.0.0.1/api/files/upload/preflight-probe` PUT 3MiB 零字节（未登录）：

    - 返回 **401** = 到达应用鉴权层、未被 Nginx 2m 拦成 413，打印通过。
    - 返回 **413** = Nginx 上传上限没同步，硬失败并提示同步 `location ^~ /api/files/upload/` 后 reload Nginx。
    - 其他状态码 = 只 `log_warn`（例如 Nginx 没监听本机 80 或返回 000/301 时不阻断，但会提示检查代理链路）。

21. **`run-all` 触发与 cron 自检（部分硬失败、部分告警）**：

    - 用 `Authorization: Bearer ${CRON_SECRET}` POST `http://127.0.0.1:3000/api/jobs/run-all`：HTTP **200** 通过（只检查 HTTP 状态，**不逐个检查响应体里 `results[].error` 字段**！）；HTTP **401** 判定 `CRON_SECRET` 不匹配硬失败；其他 HTTP 状态只 `log_warn` 继续。
    - 若 `/opt/qt/scripts/ops/cron-healthcheck.sh` 存在，执行 `--once` 写入 `/var/log/qt-cron.log`；返回非 0 **只 `log_warn`**，不阻断部署。

22. 输出 `[OK] deploy done`，退出码 0。

### 3.2 Preflight 具体阈值

| 检查 | 硬失败 / 仅告警 | 处理 |
|---|---|---|
| `./.env` 存在且含 8 个 key：`DATABASE_URL`、`MIGRATION_DATABASE_URL`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY`、`CRON_SECRET`、`NEXTAUTH_SECRET`、`NEXTAUTH_URL`、`APP_ENC_KEY_HEX` | **硬失败**（只 grep key 名，不验值是否占位） | 按 `.env.example` 补齐。生产运行还需要 `APP_PUBLIC_URL`（不在 preflight 8 key 里），且 `NEXTAUTH_SECRET` 不能是 `please-change-me...`、`APP_ENC_KEY_HEX` 不能全 0、`CRON_SECRET` ≥16 位——这些在应用模块加载时 `env.ts` 才强制 |
| `git status --porcelain` 为 0 行 | **硬失败** | 包含未暂存修改、已暂存未提交修改，以及**未被 `.gitignore` 忽略的未跟踪文件**。先在服务器 `git status --short` 查明来源，不要直接 `git checkout --` 丢掉有价值的运维文件；应移走临时文件或加入 `.git/info/exclude`（不污染仓库） |
| 当前目录可用磁盘 ≥ **3GB** | `<3GB` **硬失败** | 清理无用构建缓存（如 `docker builder prune -af --keep-storage 2GB`）、检查旧 dump/日志；清理后确认 `df -BG /opt/qt` |
| Linux `MemAvailable` ≥ **1500MB** | `<1500MB` **只 `log_warn`**（注释里“docker build OOM”是历史文案） | 3.5GB 机器建议配 swap，避免编译峰值 OOM；部署时其他吃内存进程尽量错峰 |
| `qt-postgres`、`qt-minio` 容器运行且 healthy | 非 healthy **只 `log_warn`** | 后续步骤 12 会 `compose up -d` 拉起；首次装机尚未起容器时同样只是告警，只要 `.env` 与 compose 正常即可继续 |

### 3.3 部署失败后的现场处理（重点：服务可能已被停掉）

因为脚本在第 10 步（build 前）停了应用，**第 10 步之后任何硬失败都会让线上保持停止状态**。按失败发生位置处理：

| 失败位置 | 现场状态 | 安全恢复顺序 |
|---|---|---|
| 第 1～7 步（preflight、git pull、cron 同步、unit 检查） | 旧应用仍在跑，代码可能已 pull 到新提交但尚未 build/迁移/重启 | 修好环境或工作区问题后重跑 `deploy.sh`；旧进程内存里仍是启动时版本，通常不受影响 |
| 第 8～9 步（`npm ci`、`prisma generate`） | 旧服务仍在跑，但 `node_modules` 可能部分更新 | 不要在未确认 `node_modules` 完整时盲目重启旧进程；修好依赖安装后用已生成的 `package-lock` 完成 `npm ci` + `prisma generate`，或回退代码后重装依赖再启动 |
| 第 11 步（`next build`）或第 13 步（迁移失败） | **应用已停止**，`.next` 可能处于部分写入状态；迁移失败时 DB 处于 Prisma 记录的失败迁移状态 | 先 `journalctl` 与 `/tmp/migrate.log` 定位。**不要直接假设 `systemctl start` 就能用旧产物**。若未产生不兼容 schema 变更，可用回滚脚本（§5）对上一个已验证 commit 完整重建并启动；若迁移进入 failed 状态，按 [db-bootstrap.md](db-bootstrap.md) 排查修复后 `migrate deploy` 继续，**不要瞎 `migrate resolve`** |
| 第 18～20 步（smoke、cron 配置、Nginx 413 探针） | 新进程已启动或正在跑，但自检硬失败 | 修 Nginx/cron 配置后 reload 并重跑自检，或按 §5 回滚。若是 `CRON_SECRET` 401，优先对齐 `/opt/qt/.env` 与 cron source 的环境，改 `.env` 后 `systemctl restart qt-app`（cron 每条命令运行时 source） |

## 4. 本地 Mac 通过 `remote-deploy.sh` 触发远端

### 4.1 一次性配置

```bash
cp .deploy-target.example .deploy-target
chmod 600 .deploy-target
# 编辑 .deploy-target：DEPLOY_HOST、DEPLOY_USER（默认 root）、DEPLOY_PORT（默认 22）、DEPLOY_PATH（默认 /opt/qt）
```

- `.deploy-target` 已被 `.gitignore` 忽略；模板里不要填真实生产密码/私钥内容（仓库模板若残留示例 IP，以你自己部署目标为准，文档不硬编码生产 IP）。切换环境可用 `DEPLOY_TARGET_FILE=./.deploy-target.staging`（该自定义文件名也要自行确保 gitignore 或不提交）。
- SSH 私钥查找优先级：`DEPLOY_KEY` 环境变量 → `~/.ssh/qt_deploy.pem` → `~/Downloads/QT.pem`。脚本会检查可读并自动 `chmod 600`；找不到直接退出。

### 4.2 模式与真实流程

- **`--dry-run`**：先解析并检查私钥文件存在可读、检查 `DEPLOY_HOST` 已设置，然后只打印本地解析出的 `host/port/user/key/path/tmux/dry-run` 信息并退出 0，**不建立 SSH 连接、不改权限以外的远端任何东西**。因此本机还没放好 `.pem` 私钥时，`--dry-run` 也会报“找不到 SSH 私钥”——这属当前脚本实现，不是参数写错。
- **默认 tmux 模式**（推荐）：

  1. 本地先 SSH 到远端执行 `cd <DEPLOY_PATH> && git pull --ff-only 2>&1 | tail -5`，目的是先把最新 `deploy.sh` / `_lib.sh` 拉到服务器，**不 scp 覆盖文件到工作区**（避免污染 git 工作区触发 preflight）。该行管道没加 `pipefail`，但随后的 `deploy.sh` 自身会严格执行 `git pull --ff-only`，真正失败仍会在 `deploy.sh` 中失败并传回退出码。
  2. 探测远端 `tmux`；没安装则自动降级 `--no-tmux` 并打印 WARN。
  3. 启动唯一名字 `qt-deploy-<本地秒级时间戳>` 的远端 tmux 会话，内部用 `set -o pipefail; sudo -E ./scripts/prod/deploy.sh 2>&1 | tee /tmp/qt-deploy.log; echo EXIT=$? >> /tmp/qt-deploy.log` 执行，保证 `EXIT=` 记录的是 deploy 退出码而不是 `tee` 的 0。
  4. 本地每 3 秒 `ssh ... tmux capture-pane -p` 抓 pane 末尾 50 行加 `[remote]` 前缀输出，最多循环 600 次（约 **30 分钟**，超时 exit **124**）。
  5. tmux 会话消失时，本地从远端 `/tmp/qt-deploy.log` 读取最后一个 `EXIT=<n>` 并以该真实退出码退出；若日志缺 `EXIT=` 标记则告警并 exit 1。

- **本地 Ctrl-C 不等于取消远端部署**：tmux 模式下本地只中断抓取日志循环，远端 tmux 里的 `deploy.sh` 仍会继续跑完。要查看后续结果重新 SSH 上去 `tmux attach -t <会话名>` 或 `tail -f /tmp/qt-deploy.log`。切勿在远端部署未完成时又启动第二个部署。
- **固定日志路径限制**：所有 `remote-deploy.sh` 运行共用远端固定文件 `/tmp/qt-deploy.log`（`tee` 会覆盖写）。**绝不能同时触发两个远端部署**，否则会互相覆盖日志、`EXIT=` 标记和 `.next` 构建目录。
- **`--no-tmux` 模式**：直接在一条 SSH 上同步执行 `sudo -E ./scripts/prod/deploy.sh`，没有 tmux 保活，本地断网/合盖/SSH 断开会让远端进程收到挂断信号而中断；只建议临时调试使用。

## 5. 回滚（含当前 `rollback.sh` 已知缺陷的安全规避）

### 5.1 回滚前必做：手工创建合法备份分支（规避无效分支名 bug）

当前 `rollback.sh` 源码试图执行 `git branch ".rollback-$(git rev-parse --short HEAD)" || true`。我们已用 `git check-ref-format` 验证：**Git 不允许分支路径组件以 `.` 开头**，所以 `git branch` 实际返回非零，被 `|| true` 静默吞掉——日志却照样打印“备份当前位置到 .rollback-xxx”。回滚失败时脚本提示的 `bash scripts/prod/rollback.sh --to .rollback-xxx` 因此很可能也找不到目标。

**每次执行 `rollback.sh` 前，先以 root 在 `/opt/qt` 手工建一个不带前导点的备份分支并确认存在**：

```bash
cd /opt/qt
git status --short --branch
BACKUP_BRANCH="rollback-backup-$(date +%Y%m%d%H%M%S)"
git branch "$BACKUP_BRANCH" HEAD
git branch --list "$BACKUP_BRANCH" --verbose
git rev-parse HEAD
```

把打印出的完整 commit SHA 和 `$BACKUP_BRANCH` 记下来。回滚后如需恢复到回滚前位置，明确指定 `--to "$BACKUP_BRANCH"`（你自己创建的合法分支），不要盲用脚本失败提示里的 `.rollback-<sha>`。

### 5.2 回滚前兼容性检查

- 默认无参数等价于目标 `HEAD~1`；`--to` 支持完整/短 SHA、tag 或合法分支名；`--list` 只打印最近 10 个 commit 和最近 5 个 `chore(release)` 提交。
- **检查回滚区间内的迁移**：运行 `git diff --name-only <target>..HEAD -- prisma/migrations prisma/schema.prisma`。`rollback.sh` 不回滚数据库：
  - 若中间迁移只是新增可空列（带默认）、新表、新索引，旧代码通常忽略新增结构，可以回滚（确认旧代码查询 `SELECT *` 或 Prisma model 不冲突）。
  - 若中间迁移**删了旧代码还依赖的列/表、改了旧代码不认识的枚举值或改了状态语义**，回滚旧代码会直接报错。此时不要盲滚代码，应优先“向前修复”发新补丁版，或按 [operations-runbook.md](operations-runbook.md) 的数据库恢复预案处理。
- **回滚窗口内不要在旧版本后台编辑保存角色权限**：例如回滚到 v0.30.0 之前代码时，旧权限序列化不认识新加的 `SYSTEM_CONFIG`、`SYSTEM_DATA`、`AI_USAGE` 等资源（历史说明还指出旧序列化曾漏 `RECONCILIATION`），在旧版角色页保存可能把 DB 中已有的这些权限丢掉。确需调整前先导出/备份 `Role.permissions`。

### 5.3 `rollback.sh` 实际执行步骤

1. 解析并确认目标 commit 存在，打印目标 SHA 与提交标题；尝试建 `.rollback-*` 分支（如上所述实际会静默失败，以你 §5.1 手工备份为准）。
2. 执行 `git checkout "$RESOLVED"`（传入完整 commit SHA，因此工作区进入 **detached HEAD**，见 §5.4）。
3. 若目标提交的 `scripts/prod/sync-cron.sh` 存在，执行它并容错 `|| log WARN`（脚本失败只告警继续）；目标提交太老没有此文件则跳过，**不会主动恢复或删除服务器现有 cron 行**。回滚后务必人工 `cat /etc/cron.d/qt-jobs` 确认当前调度与目标代码兼容。
4. 条件 `npm ci`：依据 `git diff --name-only HEAD@{1} HEAD -- package.json package-lock.json patches/`（注意：与 deploy 不同，这里**不含 `prisma/`**，也不看 pnpm-lock）。需要时装依赖用 `npm ci --legacy-peer-deps --no-audit --no-fund --registry=https://registry.npmmirror.com`（会跑普通 install scripts，且 `NODE_ENV` 若从外部环境带 `production` 需留意 devDependencies）。
5. 用 `npx prisma generate` 和 `npx next build` 做增量构建（同样设 `SKIP_ENV_VALIDATION=1`）。**回滚脚本没有先停 `qt-app` 释放内存的步骤**，build 时旧进程继续跑，内存峰值比日常 deploy 高；小内存机器建议先手动停应用或确保有足够可用内存/swap。
6. 执行 `systemctl restart qt-app.service`，轮询直连 `http://127.0.0.1:3000/login` 最多约 10 次（未就绪不在这里直接退出，交给 smoke）。
7. 除非传了 `--skip-smoke`，执行与 deploy 相同的三项直连 smoke（`/login=200`、`/dashboard=307`、`/api/customers=401`）。失败打印用 `$BACKUP_BRANCH` 滚回的建议并 exit 1（仍受 §5.1 无效分支名影响，请改用你自己手工备份的分支名）。
8. 成功打印 `[OK] 回滚完成 → <short sha>`。

### 5.4 回滚后必须处理 detached HEAD

回滚成功后 `/opt/qt` 处于 **detached HEAD**（不在 `main` 分支上）：

```bash
cd /opt/qt && git status -sb
# 输出类似：## HEAD (no branch) 或 HEAD detached at <sha>
```

- 在 detached HEAD 上跑日常 `./scripts/prod/remote-deploy.sh` 或 `./scripts/prod/deploy.sh`，会在 `git pull --ff-only` 处失败（不在跟踪分支上）。
- 回滚只是临时止血观察时：保留现场并监控业务，确认后续修复版本已合入 main。
- 要回到主线并部署修复版本（确认新旧 DB 迁移兼容后）：

```bash
cd /opt/qt
git checkout main
git pull --ff-only
# 确认工作区干净、位于 main 后再正常部署：
sudo -E ./scripts/prod/deploy.sh
```

如果只是想再运行某一个具体修复 commit/tag 而不回 `main` 最新，可用 `--to <固定tag或sha>` 做受控部署前检查；长期运行建议回到可快进的 `main` 分支，避免生产 git 历史与远端脱节。

## 6. Nginx 配置与上传/SSE 前置条件

仓库模板在 `ops/nginx/qt-biz.conf`，常见安装目标是 `/etc/nginx/conf.d/qt-biz.conf`（以本机 Nginx include 目录为准）。**`deploy.sh` 不会自动覆盖服务器 Nginx 配置**，避免抹掉手工配置的域名、TLS 证书和其他 location。

| 配置项 | 模板值与作用 |
|---|---|
| 上游 | `upstream qt_biz_upstream { server 127.0.0.1:3000; keepalive 32; }`（多项目共用 `conf.d` 时确认 upstream 名与 `server_name` 不冲突） |
| 全局请求体上限 | `client_max_body_size 2m;`（普通 JSON 接口） |
| 上传代理专用 location | `location ^~ /api/files/upload/` 单独设 `client_max_body_size 25m;`，带 `proxy_pass http://qt_biz_upstream` 与 `Host`/`X-Real-IP`/`X-Forwarded-*` 头。附件走 Next 代理，**缺这一段，>2MB 的合同 PDF 会被 Nginx 直接 413 拦截**。应用自身仍限 20MiB |
| SSE 专用 location | `location = /api/messages/stream` 设 `proxy_buffering off; proxy_cache off; proxy_read_timeout 1h; proxy_send_timeout 1h;` 以及 `X-Accel-Buffering no` 与 `Cache-Control` 头。缺它推送会被缓冲或 60 秒超时掐断 |
| 通用代理头与超时 | `proxy_http_version 1.1`、`Connection ""`、转发 `Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto`；默认读超时 60s |
| 静态与错误页 | `/_next/static/` 长缓存；502/504 由 Nginx 直接返回 `/opt/qt/public/502.html`（应用挂掉时不依赖 Next），500/503 走 Next `/502` 页。若模板 `location /static/` alias 在你的 Nginx 版本下有冲突，按实际路径核对 |

安全合并步骤（在服务器执行，保留现有 `server_name`、TLS 证书和自定义规则，不要直接整文件覆盖）：

```bash
sudo mkdir -p /var/backups/qt-nginx
sudo cp -p /etc/nginx/conf.d/qt-biz.conf /var/backups/qt-nginx/qt-biz.conf.$(date +%Y%m%d%H%M%S)
sudoedit /etc/nginx/conf.d/qt-biz.conf
sudo nginx -t
sudo systemctl reload nginx
head -c 3145728 /dev/zero | curl -s -o /dev/null -w 'upload probe HTTP %{http_code}\n' -X PUT --data-binary @- http://127.0.0.1/api/files/upload/preflight-probe
```

编辑时从仓库 `ops/nginx/qt-biz.conf` 把缺失的 `location ^~ /api/files/upload/` 和 `location = /api/messages/stream` 两段合并进 `server` 块。最后一条探针期望输出 `HTTP 401`（未登录到达应用），不是 413。

> **已知模板小缺陷**：模板里的 `location = /healthz` 代理到 `/api/healthz`，但应用没有该路由（只有需 `SYSTEM_OPS.READ` 登录权限的 `/api/system/health`）。不要拿 `/healthz` 当外部监控 URL；按 [operations-runbook.md](operations-runbook.md) 改用 `/login`（200）或修正该 location 的 `proxy_pass` 目标。

HTTPS 站点在生产 `.env` 中设置正确的外部 `NEXTAUTH_URL`、`APP_PUBLIC_URL` 与 **`FORCE_HTTPS=true`**（Secure Cookie）。若外部 HTTPS 但没开该值，可能出现登录回调后 cookie 不生效、反复回登录页。

## 7. 全新 ECS / 全新生产库首次装机（完整引导）

日常更新**不要跑本节 seed**。只有从未初始化过的机器 + **全新空 PostgreSQL 库**按本节做；若是在已有生产库上重装机器，跳过“建角色/首次全量 seed”，先验证数据与权限再按日常流程部署。

### 7.1 操作系统与软件准备

- 必装软件：git、Docker Engine + `docker compose` 插件、Nginx、cron 服务（`crond` 或 `cron`）、`tmux`、openssl、Node.js（建议 **Node 22 LTS**，最低 ≥20.9.0）、npm、**pnpm 11.3.0**（全新库迁移封装脚本使用）。
- 安装 pnpm：`corepack enable && corepack prepare pnpm@11.3.0 --activate`，或 `npm install -g pnpm@11.3.0`，装后运行 `pnpm -v` 确认版本。
- **systemd 的 node 路径**：`ops/qt-app.service` 写死 `ExecStart=/usr/bin/node node_modules/next/dist/bin/next start ...`。若 Node 装在 `/usr/local/bin/node` 或 nvm 目录，服务器上的 `/etc/systemd/system/qt-app.service` 要改成 `which node` 的实际绝对路径。为避免 preflight 报 git 脏，**改 `/etc` 下的 unit 文件，不要改 `/opt/qt/ops/qt-app.service` 后不提交**。
- 安装 MinIO Client `mc` 到 **`/usr/local/bin/mc`** 并 `chmod 755`（按机器 x86_64/arm64 架构从 MinIO 官方获取）。`backup.sh` 默认 `${MC:-/usr/local/bin/mc}`，cron 未另设 `MC` 时必须在标准路径可执行。
- 防火墙/云安全组只开放业务需要的端口（SSH 22 建议限运维 IP，HTTP 80 / HTTPS 443）；**不要对公网开放 5432、9000、9001、3000**。compose 已把 PG 与 MinIO 绑在 `127.0.0.1`，应用 unit 也绑 `127.0.0.1`。
- 设置时区 `timedatectl set-timezone Asia/Shanghai`；3.5GB 左右内存的机器建议配置 2～4GB swap，并保持磁盘可用空间远高于 3GB 下限。

### 7.2 拉代码、依赖与 `.env`

在服务器上把仓库克隆到 `/opt/qt`（先建目录或克隆后 `cd`）并确认分支跟踪正常、git 工作区干净：

```bash
git clone <仓库地址> /opt/qt
cd /opt/qt
git checkout main
git remote -v
git status -sb
```

首次全新库迁移需要 `pnpm exec prisma` 可用，先按 lockfile 安装依赖（跑完迁移后、首次 `deploy.sh` 前还会统一成生产 npm `node_modules` 布局，见 §7.4）：

```bash
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
```

编辑 `/opt/qt/.env`，**所有必需键写成未注释的 `KEY=value` 独立行**（preflight 用 `grep ^KEY=` 检查，注释行算缺失）。密码建议用 `openssl rand -hex 24` 生成纯十六进制（无 URL 保留字符、无 SQL 引号冲突）：

| 变量 | 生产值要求 |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `postgresql://qt_app:<运行账号密码>@127.0.0.1:5432/qt_biz?schema=public`（运行账号必须有 `LOGIN` 权限，见 §7.3） |
| `MIGRATION_DATABASE_URL` | `postgresql://qitai:<qitai超级用户密码>@127.0.0.1:5432/qt_biz?schema=public`（owner/超级用户连接；`deploy.sh` 推导 `POSTGRES_SUPER_PASSWORD` 的正则固定匹配用户名 `qitai`） |
| `NEXTAUTH_SECRET` | 强随机值（`openssl rand -base64 48`），≥32 字符且不能以 `please-change-me` 开头 |
| `NEXTAUTH_URL` / `APP_PUBLIC_URL` | 外部正式访问地址，如 `https://<你的域名>`（`APP_PUBLIC_URL` 生产强制非空） |
| `APP_ENC_KEY_HEX` | `openssl rand -hex 32` 生成的 64 位 hex。**有加密档案数据后不可随意更换**，否则历史密文无法解密 |
| `CRON_SECRET` | 强随机值，长度 ≥16 字符（建议 32+） |
| `MINIO_ENDPOINT` / `MINIO_PORT` / `MINIO_USE_SSL` | `MINIO_ENDPOINT=127.0.0.1`（**只写主机名，不带 `http://` 前缀**，应用 `minio.ts` 会自己拼 scheme）、`MINIO_PORT=9000`、`MINIO_USE_SSL=false` |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` / `MINIO_BUCKET` | MinIO root 密钥（生产改为非默认强密钥）与 `qt-biz-attachments`。compose 把 `MINIO_ACCESS_KEY/SECRET_KEY` 作为 MinIO 容器 root 账号密码 |
| `MINIO_PUBLIC_BASE_URL` | 可选，只用于 CORS 允许 Origin 计算；附件走同源 Next 代理，不需要公网暴露 MinIO |
| `FORCE_HTTPS` | HTTPS 站点设 `true`；仅 HTTP 调试不要设 `true` |
| `EXPORT_MAX_ROWS` | 可选，默认 5000，最大 10000 |
| DeepSeek 相关 | 需要 AI 时填 `DEEPSEEK_API_KEY`（及可选 `DEEPSEEK_BASE_URL`、模型 ID 覆盖）；不配则经营解读走规则摘要，预填/研判接口不可用 |

### 7.3 启动 PG / MinIO 容器并创建 `qt_app` 角色

先启动容器与一次性建桶任务（`minio-init` 会创建私有附件桶和 `qt-backups` 备份桶），并确认健康：

```bash
cd /opt/qt
set -a && . ./.env && set +a
export POSTGRES_SUPER_PASSWORD=$(echo "$MIGRATION_DATABASE_URL" | sed -E "s|.*://qitai:([^@]+)@.*|\1|")
export MINIO_ROOT_USER="$MINIO_ACCESS_KEY"
export MINIO_ROOT_PASSWORD="$MINIO_SECRET_KEY"
docker compose -f docker-compose.prod.yml up -d postgres minio
docker compose -f docker-compose.prod.yml up minio-init
docker ps --format 'table {{.Names}}\t{{.Status}}'
```

确认 `qt-postgres` 与 `qt-minio` 为 `healthy` 后，**在跑迁移之前**用 `qitai` 连接 PG 的 `postgres` 库执行下面 SQL（`docker exec -it qt-postgres psql -U qitai -d postgres`），创建可登录的运行时 `qt_app`：

```sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    CREATE USER qt_app WITH PASSWORD '<强密码>' BYPASSRLS LOGIN;
  ELSE
    ALTER ROLE qt_app WITH LOGIN PASSWORD '<强密码>' BYPASSRLS;
  END IF;
END $$;
GRANT ALL PRIVILEGES ON DATABASE qt_biz TO qt_app;
GRANT USAGE ON SCHEMA public TO qt_app;
ALTER DEFAULT PRIVILEGES FOR ROLE qitai IN SCHEMA public GRANT ALL ON TABLES TO qt_app;
ALTER DEFAULT PRIVILEGES FOR ROLE qitai IN SCHEMA public GRANT ALL ON SEQUENCES TO qt_app;
```

把 `<强密码>` 换成你 `.env` `DATABASE_URL` 里 `qt_app` 的实际密码。`BYPASSRLS` 是项目既定运行角色属性，但它**不旁路表级 GRANT**，所以上面的默认权限与迁移里的显式 GRANT 都不可省。

如果之前照 CI 文档建过 `NOLOGIN` 的 `qt_app`，上面的 `ELSE ALTER ROLE ... LOGIN` 分支会把它升级为可登录并设置密码；生产一旦 `DATABASE_URL` 用 `qt_app` 连接就必须有 `LOGIN`。

### 7.4 全新库跑迁移并统一生产依赖布局

全新库完整重放必遇两个历史迁移时序问题（`20260630` 重复建 enum，`20260817` 先于 `20260820` 建表），**裸 `npx prisma migrate deploy` 会中途失败**。用受控包装脚本并显式传 owner 连接：

```bash
cd /opt/qt
set -a && . ./.env && set +a
DATABASE_URL="$MIGRATION_DATABASE_URL" bash scripts/shared/migrate-deploy.sh
DATABASE_URL="$MIGRATION_DATABASE_URL" npx prisma migrate status
```

包装脚本只对精确匹配的 `20260630_message_type_enum_index` 和 `20260817_reconciliation_fixes`（校验 `BankTransaction` 缺表错误）自动补偿 resolve，**其他迁移失败直接非零退出、绝不瞎 resolve**。中途因其他原因失败时先修真实原因再重跑同一命令。细节见 [db-bootstrap.md](db-bootstrap.md)。

随后以 owner 在 `qt_biz` 库执行权限核查（`docker exec -it qt-postgres psql -U qitai -d qt_biz`）：

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  AND NOT has_table_privilege('qt_app', format('public.%I', table_name), 'SELECT')
ORDER BY table_name;
```

正常业务表应返回 0 行（若故意不对 `qt_app` 开放的内部表除外，但目前应用按表访问都需权限）。有缺漏先补幂等 GRANT 恢复权限，并把回填固化为**新迁移**，绝不改旧 SQL。

由于上面为了跑包装脚本执行过 `pnpm install`，在首次 `deploy.sh` 前把 `node_modules` 规范化为生产脚本使用的 npm 布局（全新 clone 的 `HEAD@{1}` diff 可能为空导致 `deploy.sh` 自己跳过 `npm ci`）：

```bash
cd /opt/qt
set -a && . ./.env && set +a
unset NODE_ENV
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund --registry=https://registry.npmmirror.com
npm install --prefer-offline --no-save patch-package --legacy-peer-deps --no-audit --no-fund --registry=https://registry.npmmirror.com || true
npm run postinstall --silent || true
export NODE_ENV=production
```

确认 `npx prisma --version` 与 `./node_modules/.bin/next --version` 可执行后再继续。

### 7.5 一次性初始化系统数据与首个管理员

仅在**空库首次初始化**执行一次：

```bash
cd /opt/qt
npm run prisma:generate
npm run seed
npm run create-admin -- --employeeNo admin --name "系统管理员" --email admin@<你的域名>
# 不传 --password 时依次读 CREATE_ADMIN_PASSWORD 或 TTY 交互输入（注意：交互输入会在终端回显）
```

- `npm run seed` 写 5 内置角色默认权限、`system` 占位用户、5 个种子部门和 `DICT_DEFS` 字典。首次空库执行默认权限正是所需初始值；**`system` 是 `isSystem=true` 的后台审计占位账号，不能作为人类管理员登录**。
- `create-admin` CLI 创建的管理员使用你提供/输入的密码（≥8 字符、bcrypt cost 12），schema 默认 `mustChangePassword=false`，可直接登录；登录后建议立即到 `/change-password` 换成个人保管的强密码。这与“页面新建员工随机 10 位密码 + 强制首登改密”不同。
- **CLI 安全细节**：`create-admin` **不做工号小写归一化**，而登录端会把输入转小写后精确查询——`--employeeNo` 和 `--email` **务必直接传全小写、无首尾空格**（如 `admin`、`admin@example.com`），否则大写工号会创建成功却登录查不到。密码三种传参方式各有暴露面（`--password` 可能进 shell history/进程参数、env 留在环境、TTY `readline.question` 明文回显），不要在录屏/共享屏幕时输入；该 CLI 直接 `prisma.user.create` 写库，**不写 `OperationLog` 审计**。若同工号/邮箱已被软删账号占用，它不会自动复活，直接 `create` 会撞数据库唯一约束失败。
- **生产绝不执行** `npm run seed:dev-users`（会建统一开发密码的 `admin/sales/finance/ops/expert` 测试账号）或 `seed:dev-customers`（100 条开发客户）。

### 7.6 安装 systemd、cron、Nginx

安装并 enable unit（如需调整 `ExecStart` 路径，只改 `/etc` 下的文件，保持 `/opt/qt` 工作区干净）：

```bash
ls -l /usr/bin/node && /usr/bin/node -v
sudo cp ops/qt-app.service /etc/systemd/system/qt-app.service
# 若 node 不在 /usr/bin/node，编辑 /etc/systemd/system/qt-app.service 的 ExecStart 绝对路径
sudoedit /etc/systemd/system/qt-app.service
sudo systemctl daemon-reload
sudo systemctl enable qt-app.service
```

安装 cron、确保服务启动并配置日志轮转：

```bash
cd /opt/qt
sudo bash scripts/prod/sync-cron.sh
(sudo systemctl enable --now crond 2>/dev/null || sudo systemctl enable --now cron)
echo '/var/log/qt-cron.log { daily rotate 14 compress missingok notifempty copytruncate }' | sudo tee /etc/logrotate.d/qt-cron
sudo cat /etc/cron.d/qt-jobs
```

确认 cron 文件无周报行、需 secret 的行都带 `set -a && . /opt/qt/.env && set +a`。同时确认 `/usr/local/bin/mc` 可执行，供每天 03:00 备份镜像使用。

配置 Nginx：按 §6 合并上传 25m 与 SSE location，写好你的域名与 TLS，`sudo nginx -t && sudo systemctl reload nginx`，云安全组放行 80/443。最后执行 `cd /opt/qt && git status --short` 确认**完全无输出**（`.env`、`docker-data/` 等已 gitignore 的文件不会出现在短状态里）。

### 7.7 首次部署与上线验收

确保要上线的代码已 push 到 `origin/main`（首次克隆本地无未 push 提交），然后执行：

```bash
cd /opt/qt
sudo -E ./scripts/prod/deploy.sh
```

上线后逐项验收：

1. **服务与冒烟**：`systemctl is-active qt-app` 为 `active`；直连与经 Nginx 域名访问 `/login` 均 200；用 `create-admin` 创建的管理员登录成功。
2. **账号与权限**：线上没有 `seed:dev-users` 创建的开发测试账号；到【角色权限】核对 5 个内置角色权限符合预期。
3. **任务与 cron**：【系统 → 系统概览】健康卡无 DB/MinIO critical 告警；到“运行记录”检查部署尾部触发的 `run-all` 结果，关注是否有 `42501` 权限错误、`42501` owner DDL 错误或持续 `FAILED`。整点后第 5 分检查 `/var/log/qt-cron.log` 有 `cron-healthcheck` 结果且无 fail。
4. **备份**：按 [operations-runbook.md §4](operations-runbook.md) 手动执行一次备份并独立验证 `pg_restore --list`，确认 `last-backup.json` 的 `ok=true`、`minioMirrored=true`，MinIO `qt-backups` 桶能看到 `.dump` 文件。
5. **上传与预览**：上传一份 3～5MB 测试 PDF 并预览/下载，确认 Nginx 不返回 413，退出登录后用未授权请求访问下载 URL 不能获取文件（401/403）；清理测试附件。
6. **HTTPS Cookie**：启用 HTTPS 时检查浏览器 session cookie 带 `Secure` 属性，退出重登正常。
7. **更新记录**：在【头像 → 更新日志】确认能看到当前版本条目；若部署日志提示 `release:publish` 告警失败，手动补跑（幂等）即可。

## 8. 服务器常驻文件与跨版本升级边界

| 路径 | 维护方式 | 说明 |
|---|---|---|
| `/opt/qt` Git 工作区 | `deploy.sh` 用 `git pull --ff-only`；回滚用 `git checkout <sha>` | 日常部署时必须干净且在跟踪分支。服务器本地配置直接改 `/etc` 目标文件，不要在 `/opt/qt/ops/` 改完留着不提交 |
| `/opt/qt/.env` | 手工维护，`chmod 600`，gitignored | systemd `EnvironmentFile` 与应用、cron `source` 共用。改动后 `systemctl restart qt-app` 进入应用进程（cron 下次执行时重读） |
| `/etc/systemd/system/qt-app.service` | 手工从 `ops/qt-app.service` 同步并按服务器路径调整 | 改 unit 后必须 `sudo systemctl daemon-reload`；改 ExecStart/User/EnvironmentFile 后 restart 验证 |
| `/etc/cron.d/qt-jobs` | `deploy.sh` 自动调 `sync-cron.sh` 同步 | 原 cron 有差异备份到 `/var/backups/qt-cron/`；权限 0644 `root:root` |
| `/etc/nginx/conf.d/qt-biz.conf` | 手工合并维护，`deploy.sh` 不覆盖 | 改后 `nginx -t && systemctl reload nginx`；部署尾部只做 3MiB 探针 |
| `/var/log/qt-deploy.log`、`/tmp/qt-deploy.log`、`/var/log/qt-cron.log` | 部署与任务脚本输出 | `_lib.sh` 写 `/var/log/qt-deploy.log`；远端包装脚本 `tee` 写 `/tmp/qt-deploy.log`；cron 输出写 `/var/log/qt-cron.log`（需 logrotate） |
| `/opt/qt/backups/` | 每日 03:00 cron 写 `.dump` 与 `last-backup.json`，默认 30 天滚动 | PG 备份（不含 MinIO 附件桶对象），另镜像到 MinIO `qt-backups` 桶 |
| `/opt/qt/docker-data/postgres`、`/opt/qt/docker-data/minio` | Docker 挂载持久目录 | **删目录等于删库/删对象**，磁盘清理命令不得触碰这里 |
| MinIO 业务桶 `audit-archive/` 前缀 | 审计归档任务写 `.jsonl.gz`，DB `ArchiveBatch` 记元数据 | 位于 `MINIO_BUCKET`（默认 `qt-biz-attachments`），与 `qt-backups` 整库备份桶分开 |

**升级/回滚长期有效的规则**：

- 新表迁移必须授权 `qt_app`，漏了会运行时报 42501（`DunningNote`、`MessageArchive` 都是真实案例）。遇到缺表权限先补权限，不要给应用换成 owner 超级用户连接来“掩盖”。
- 在线参数（`SystemConfig`）与角色 DB 权限跨部署持久化。不要手工跑无参 `npm run seed-roles`、全量 `npm run seed` 或 `seed-dicts` 来“修部署”：前两者会重置内置角色权限，`seed-dicts` 会把 `DICT_DEFS` 收录条目的 `label/sort` 覆盖回种子值（保留 `isActive`、不删额外编码）。
- 模型 ID（`DEEPSEEK_MODEL` 等）、`DEEPSEEK_API_KEY`、`CRON_SECRET`、`FORCE_HTTPS`、`APP_ENC_KEY_HEX` 仍只放 `.env`，在线参数页改不了密钥。更换 `APP_ENC_KEY_HEX` 会导致历史加密字段解密失败，轮换密钥必须配套重加密方案。
- CI 自动跑测试与构建冒烟，**不会在 push 后自动部署生产**。当前也没有蓝绿双实例或 0 停机切换（`deploy.sh` 构建前主动停服）。多实例扩展前先读 [系统架构与业务设计](../architecture/DESIGN-v3.md) 关于单机进程状态与 SSE hub 的说明。
