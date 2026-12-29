#!/usr/bin/env bash
# 幂等把仓库 ops/qt-jobs.cron 同步到 /etc/cron.d/qt-jobs。
# 内容未变化时零写入; 有变化先备份再安装并重启 cron。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SOURCE_FILE="${REPO_ROOT}/ops/qt-jobs.cron"
TARGET_FILE="${1:-/etc/cron.d/qt-jobs}"
BACKUP_DIR="${QT_CRON_BACKUP_DIR:-/var/backups/qt-cron}"

[ -f "$SOURCE_FILE" ] || { echo "[sync-cron] 找不到源文件: $SOURCE_FILE" >&2; exit 1; }

# 基本格式护栏: 必须 source .env, 且不得残留已退役周报调度
grep -q "set -a && . /opt/qt/.env" "$SOURCE_FILE" || { echo "[sync-cron] 源 cron 缺少 source .env" >&2; exit 1; }
if grep -E '^[0-9*][^#]*/api/jobs/weekly-report' "$SOURCE_FILE" >/dev/null; then
  echo "[sync-cron] 源 cron 仍包含已退役周报调度" >&2
  exit 1
fi

if [ -f "$TARGET_FILE" ] && cmp -s "$SOURCE_FILE" "$TARGET_FILE"; then
  echo "[sync-cron] 未变化: $TARGET_FILE"
  exit 0
fi

case "$TARGET_FILE" in
  /etc/*)
    if [ "${EUID:-$(id -u)}" -ne 0 ]; then
      echo "[sync-cron] 需要 root 权限写入 $TARGET_FILE" >&2
      exit 1
    fi
    ;;
esac
if [ "${QT_CRON_REQUIRE_ROOT:-}" = "1" ] && [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "[sync-cron] 需要 root 权限写入 $TARGET_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
if [ -f "$TARGET_FILE" ]; then
  cp -p "$TARGET_FILE" "${BACKUP_DIR}/qt-jobs.$(date +%Y%m%d%H%M%S)" || true
fi
case "$TARGET_FILE" in
  /etc/*) install -o root -g root -m 644 "$SOURCE_FILE" "$TARGET_FILE" ;;
  *) install -m 644 "$SOURCE_FILE" "$TARGET_FILE" ;;
esac
echo "[sync-cron] 已更新 $TARGET_FILE (备份目录 $BACKUP_DIR)"

if [ "$TARGET_FILE" = "/etc/cron.d/qt-jobs" ] || [ "${QT_CRON_RESTART:-}" = "1" ]; then
  systemctl restart cron 2>/dev/null || systemctl restart crond 2>/dev/null || true
fi
