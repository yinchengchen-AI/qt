#!/usr/bin/env bash
# prisma migrate deploy 封装:处理 fresh DB 完整重放时的已知历史雷区。
#
# 背景(详见 prisma/migrations/README.md #29 与迁移文件内注释):
#   20260627_message_type_enum_bootstrap 为解决时序死锁预建了 12 值的 MessageType enum(superset),
#   导致 20260630_message_type_enum_index 的裸 CREATE TYPE "MessageType" 在 fresh DB 上
#   必报 42710 duplicate_object。历史 dev/prod DB 是手工按依赖顺序应用的,不会撞;
#   只有 fresh DB(CI、新机器)完整重放才会。
#
# 第二个雷区(20260817_reconciliation_fixes):
#   该迁移含 `ALTER TABLE "BankTransaction" ADD COLUMN paymentPrevStatus`,但文件名排序
#   先于建表迁移 20260820_bank_reconciliation。历史 DB 早已建表,正常应用无碍;
#   fresh DB 重放到 20260817 时表还不存在,必报 42P01 relation does not exist。
#   处理:先手动补 4 条幂等 ALTER TYPE enum DDL(不依赖表),resolve --applied 标记,
#   续跑全部迁移建表后,再幂等补列 (IF NOT EXISTS)。
#
# 由此派生的 fresh DB 时序缺口(202612311304):
#   20260817 被 resolve --applied 跳过后, paymentPrevStatus 列要等循环成功结束才补;
#   但同一轮 prisma migrate deploy 会从 20260820 建表一路执行到 1304, 1304 的 CTE UPDATE
#   引用 "paymentPrevStatus", 会在补列前报 42703 并使事务中止(Prisma 有时只回显
#   "current transaction is aborted")。
#   处理: 不修改已提交迁移 SQL。仅在数据库真实状态同时满足以下两点时触发恢复:
#     1) _prisma_migrations 中 202612311304 处于 failed 未完成且未 rolled-back 状态;
#     2) public."BankTransaction" 表已存在, 但 "paymentPrevStatus" 列确实不存在。
#   此时幂等补列并执行 resolve --rolled-back (标记已回滚而非伪装已应用), 让 prisma
#   migrate deploy 正常重放 1304 全文并记录真实 checksum。列已存在仍失败则原样报错退出。
#
# 安全边界:只有 deploy 报错命中上述精确特征/数据库状态时，才走对应 resolve
# (判定依据是 deploy 的 P3018 输出 "Migration name: <name>";
#  migrate status 不会点名失败迁移,不能用它判)。
# 其它迁移失败属于真实错误,原样输出并报错退出,绝不做 resolve(AGENTS.md:不要凭空标记)。
#
# 使用方:scripts/dev/dev-up.sh(dev:setup)、.github/workflows/ci.yml、新机器手工 bootstrap。
# 前置:已安装依赖(pnpm exec prisma 可用)+ DATABASE_URL 可达。
set -euo pipefail

run_deploy() {
  pnpm exec prisma migrate deploy 2>&1
}

resolve_20260817() {
  echo "[migrate-deploy] fresh DB 已知雷区:20260817 先于 20260820 建表,先补幂等 enum DDL 再 resolve"
  # enum DDL 不依赖 BankTransaction 表, 与迁移文件内容一致且幂等
  pnpm exec prisma db execute --stdin <<'SQL'
ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'RECONCILIATION_AUTO_MATCHED';
ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'RECONCILIATION_SUGGESTION';
ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'RECONCILIATION_DISCREPANCY';
ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'RECONCILIATION_WEEKLY_REPORT';
SQL
  pnpm exec prisma migrate resolve --applied 20260817_reconciliation_fixes
}

is_20260817_landmine() {
  grep -q 'Migration name: 20260817_reconciliation_fixes' <<< "$1" \
    && grep -q 'relation "BankTransaction" does not exist' <<< "$1"
}

needs_1304_prev_status_recovery() {
  node <<'NODE'
const { createRequire } = require('node:module');
const { Client } = createRequire(process.cwd() + '/package.json')('pg');
(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) process.exit(1);
  const c = new Client({ connectionString: url });
  await c.connect();
  let code = 1;
  try {
    const reg = await c.query(`SELECT to_regclass('public._prisma_migrations') AS mig, to_regclass('public."BankTransaction"') AS bt`);
    const row = reg.rows[0] || {};
    if (row.mig && row.bt) {
      const failed = await c.query(
        'SELECT 1 FROM "_prisma_migrations" WHERE migration_name = $1 AND finished_at IS NULL AND rolled_back_at IS NULL LIMIT 1',
        ['202612311304_reconciliation_hardening']
      );
      if (failed.rowCount > 0) {
        const col = await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'BankTransaction' AND column_name = 'paymentPrevStatus' LIMIT 1`);
        code = col.rowCount === 0 ? 0 : 1;
      }
    }
  } finally {
    await c.end();
  }
  process.exit(code);
})().catch((e) => {
  console.error('[migrate-deploy] 1304 fresh 时序恢复前置查询异常（按不恢复处理）:', e && e.message ? e.message : e);
  process.exit(1);
});
NODE
}

# 1302 前预兼容：已应用 1302 库自动纯 no-op；不改 1302 SQL 与 checksum
pnpm exec prisma db execute --file scripts/shared/pre-migrate-invoice-app.sql

# 已知 fresh 时序问题可能先后触发 (20260630 -> 20260817 -> 1304 补偿列时序), 循环处理直到 deploy 通过或撞到未知失败
attempt=0
while true; do
  attempt=$((attempt + 1))
  if [ "$attempt" -gt 6 ]; then
    echo "[migrate-deploy] resolve 循环超过 6 次, 异常退出" >&2
    exit 1
  fi
  if deploy_out="$(run_deploy)"; then
    echo "$deploy_out"
    break
  fi
  echo "$deploy_out"

  if grep -q 'Migration name: 20260630_message_type_enum_index' <<< "$deploy_out"; then
    echo "[migrate-deploy] fresh DB 已知雷区:20260630 CREATE TYPE 撞 20260627 预建 enum,走 resolve 路径"
    pnpm exec prisma migrate resolve --applied 20260630_message_type_enum_index
    # 补 20260630 被跳过的剩余 DDL(与 prisma/migrations/README.md #29 一致)
    pnpm exec prisma db execute --stdin <<'SQL'
ALTER TABLE "Message" ALTER COLUMN "type" TYPE "MessageType" USING "type"::"MessageType";
DROP INDEX IF EXISTS "Message_type_idx";
CREATE INDEX "Message_type_receiverUserId_createdAt_idx" ON "Message"("type", "receiverUserId", "createdAt");
SQL
  elif is_20260817_landmine "$deploy_out"; then
    resolve_20260817
  elif needs_1304_prev_status_recovery; then
    echo "[migrate-deploy] fresh DB 已知时序缺口:1304 执行时 20260817 的 paymentPrevStatus 补偿列尚未补入;已确认 1304 failed 且缺该列,幂等补列并标记 1304 rolled-back 后正常重放"
    pnpm exec prisma db execute --stdin <<'SQL'
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevStatus" TEXT;
SQL
    pnpm exec prisma migrate resolve --rolled-back 202612311304_reconciliation_hardening
  else
    echo "[migrate-deploy] migrate deploy 失败,且失败迁移不是已知雷区,不自动 resolve" >&2
    exit 1
  fi
done

# 20260817 雷区的补偿列 (此时 20260820 已建表;IF NOT EXISTS 幂等,非雷区路径也无副作用)
pnpm exec prisma db execute --stdin <<'SQL'
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevStatus" TEXT;
SQL

echo "[migrate-deploy] 全部迁移已应用 (含已知雷区补偿)"
