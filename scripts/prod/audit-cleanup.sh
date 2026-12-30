#!/usr/bin/env bash
# 审计日志归档清理（包装脚本）：调用应用内受管任务，先压缩上传 MinIO 再删库。
# crontab 每月 1 号调用方式保持不变；参数 $1（历史年限）仅作提示，年限以系统页面配置为准。
set -euo pipefail

if [[ -z "${CRON_SECRET:-}" ]]; then
  echo "[audit-cleanup] ERROR: CRON_SECRET 未设置，拒绝执行" >&2
  exit 1
fi

APP_URL="${APP_URL:-http://127.0.0.1:3000}"
if [[ $# -ge 1 ]]; then
  echo "[audit-cleanup] 提示：命令行年限参数 $1 已忽略，保留年限以系统『审计日志 → 留存治理』配置为准"
fi

RESP=$(curl -fsS -m 600 -X POST -H "x-cron-secret: ${CRON_SECRET}" -H "Content-Type: application/json" \
  -d '{"force":true}' "${APP_URL}/api/jobs/audit-log-archive")
echo "$RESP"

printf '%s' "$RESP" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const j = JSON.parse(s);
  if (j.code !== 0) {
    console.error("[audit-cleanup] API 返回非 0 code:", j.message || j.code);
    process.exit(1);
  }
  const d = j.data || {};
  if (d.skipped) {
    console.log("[audit-cleanup] 本次跳过（已有归档任务在运行）");
    process.exit(0);
  }
  const r = Array.isArray(d.results) ? d.results[0] : null;
  if (r && r.error) {
    console.error("[audit-cleanup] 任务失败:", r.error);
    process.exit(1);
  }
});
'
