#!/usr/bin/env bash
#
# 生产只读健康巡检：应用与数据库、磁盘、备份新鲜度、TLS 证书、关键 systemd 单元。
#
# 由 zafu-healthcheck.timer 每 5 分钟调用（也可手工执行，幂等只读）：
#   sudo /usr/local/bin/zafu-healthcheck
# 检查失败（或从失败恢复）时调用 /usr/local/bin/zafu-alert 告警；告警通道与凭据
# 由 root-only 配置 /etc/zafu-alert.conf 与 ALERT_HOOK 提供，仓库里没有 token。
#
# 配置：/etc/zafu-healthcheck.conf（root 600；全部可省略，省略即用下面的默认值）。
# 安装、测试与回滚见 tools/ops/README.md 与 docs/observability.md。
#
# 退出码：0 全部通过；1 至少一项失败（已尝试告警）；64 配置非法。
#
# 本脚本刻意不写业务库、不改 systemd、不重启服务；手工执行安全。
set -uo pipefail

CONFIG="${ZAFU_HEALTHCHECK_CONFIG:-/etc/zafu-healthcheck.conf}"

HEALTH_URL="http://127.0.0.1:3311/api/v1/health"
HTTP_TIMEOUT_SECONDS=10
DISK_PATHS="/"
DISK_MAX_PCT=85
BACKUP_STATUS_FILE="/var/lib/zafu-backup/status.json"
BACKUP_MAX_AGE_HOURS=26
CERT_FILE="/etc/letsencrypt/live/pczafu.cn/cert.pem"
CERT_MIN_DAYS=14
UNITS="zafu-pchospital-web.service nginx.service zafu-backup.timer docs-sync.timer certbot.timer pchospital-account-notifications.timer"
ALERT_CMD="/usr/local/bin/zafu-alert"

if [ -f "$CONFIG" ]; then
  # shellcheck source=/dev/null
  . "$CONFIG"
fi

log() { printf '[healthcheck] %s\n' "$*"; }
warn() { printf '[healthcheck] WARN: %s\n' "$*" >&2; }

is_uint() { case "$1" in '' | *[!0-9]*) return 1 ;; esac; }
for pair in \
  "HTTP_TIMEOUT_SECONDS=${HTTP_TIMEOUT_SECONDS}" \
  "DISK_MAX_PCT=${DISK_MAX_PCT}" \
  "BACKUP_MAX_AGE_HOURS=${BACKUP_MAX_AGE_HOURS}" \
  "CERT_MIN_DAYS=${CERT_MIN_DAYS}"; do
  is_uint "${pair#*=}" || {
    echo "[healthcheck] 配置项必须是非负整数：${pair%%=*}" >&2
    exit 64
  }
done
[ "$DISK_MAX_PCT" -le 100 ] || {
  echo "[healthcheck] DISK_MAX_PCT 不能大于 100" >&2
  exit 64
}

FAILURES=()
fail() { FAILURES+=("$1"); printf '[healthcheck] FAIL %s\n' "$1" >&2; }
pass() { printf '[healthcheck] OK   %s\n' "$1"; }

HTTP_BODY="$(mktemp "${TMPDIR:-/tmp}/zafu-healthcheck.XXXXXX")" || {
  echo "[healthcheck] 无法创建临时文件" >&2
  exit 1
}
trap 'rm -f "${HTTP_BODY}"' EXIT

check_http() {
  local code
  if ! command -v curl >/dev/null 2>&1; then
    fail "健康接口：缺少 curl"
    return
  fi
  # 接口必须同时是 HTTP 200 且数据库可达；只有 200 不代表 DB 正常。
  code="$(curl -sS --max-time "$HTTP_TIMEOUT_SECONDS" -o "$HTTP_BODY" -w '%{http_code}' \
    "$HEALTH_URL" 2>/dev/null || true)"
  case "$code" in
    '' | 000) fail "健康接口不可达：${HEALTH_URL}" ; return ;;
  esac
  if [ "$code" != "200" ]; then
    fail "健康接口 HTTP ${code}：${HEALTH_URL}"
    return
  fi
  if ! grep -Eq '"database"[[:space:]]*:[[:space:]]*"reachable"' "$HTTP_BODY"; then
    fail "健康接口 HTTP 200 但数据库不可达（缺少 database=reachable）"
    return
  fi
  pass "健康接口 200 / database=reachable"
}

check_disk() {
  local path pct
  for path in $DISK_PATHS; do
    if ! pct="$(df -P "$path" 2>/dev/null | awk 'NR==2 {gsub(/%/, "", $5); print $5}')"; then
      fail "磁盘：无法读取 ${path} 使用率"
      continue
    fi
    case "$pct" in
      '' | *[!0-9]*)
        fail "磁盘：${path} 使用率输出异常"
        continue
        ;;
    esac
    if [ "$pct" -ge "$DISK_MAX_PCT" ]; then
      fail "磁盘 ${path} 使用率 ${pct}% ≥ ${DISK_MAX_PCT}%"
    else
      pass "磁盘 ${path} 使用率 ${pct}% < ${DISK_MAX_PCT}%"
    fi
  done
}

check_backup() {
  local status finished_at finished_epoch age_seconds max_seconds
  if [ ! -r "$BACKUP_STATUS_FILE" ]; then
    fail "备份：状态文件不可读 ${BACKUP_STATUS_FILE}"
    return
  fi
  status="$(sed -n 's/.*"status"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$BACKUP_STATUS_FILE" |
    head -1)"
  finished_at="$(sed -n 's/.*"finished_at"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$BACKUP_STATUS_FILE" |
    head -1)"
  if [ "$status" != "success" ]; then
    fail "备份：最近状态为 ${status:-未知}（需要 success）"
    return
  fi
  finished_epoch="$(date -u -d "$finished_at" +%s 2>/dev/null || true)"
  case "$finished_epoch" in
    '' | *[!0-9]*)
      fail "备份：finished_at 无法解析：${finished_at:-空}"
      return
      ;;
  esac
  age_seconds=$(($(date +%s) - finished_epoch))
  max_seconds=$((BACKUP_MAX_AGE_HOURS * 3600))
  if [ "$age_seconds" -lt 0 ]; then
    fail "备份：finished_at 在未来（${finished_at}）"
  elif [ "$age_seconds" -ge "$max_seconds" ]; then
    fail "备份：最近成功在 $((age_seconds / 3600))h 前，超过 ${BACKUP_MAX_AGE_HOURS}h"
  else
    pass "备份：success / $((age_seconds / 3600))h 前 < ${BACKUP_MAX_AGE_HOURS}h"
  fi
}

check_cert() {
  local not_after not_after_epoch days_left min_seconds
  if ! command -v openssl >/dev/null 2>&1; then
    fail "证书：缺少 openssl"
    return
  fi
  if [ ! -r "$CERT_FILE" ]; then
    fail "证书：文件不可读 ${CERT_FILE}"
    return
  fi
  min_seconds=$((CERT_MIN_DAYS * 86400))
  if ! openssl x509 -checkend "$min_seconds" -noout -in "$CERT_FILE" >/dev/null 2>&1; then
    fail "证书：${CERT_FILE} 剩余不足 ${CERT_MIN_DAYS} 天或已失效"
    return
  fi
  not_after="$(openssl x509 -noout -enddate -in "$CERT_FILE" 2>/dev/null | sed -n 's/^notAfter=//p')"
  not_after_epoch="$(date -u -d "$not_after" +%s 2>/dev/null || true)"
  case "$not_after_epoch" in
    '' | *[!0-9]*) pass "证书：剩余 > ${CERT_MIN_DAYS} 天（到期时间 ${not_after:-未知}）" ;;
    *)
      days_left=$(((not_after_epoch - $(date +%s)) / 86400))
      pass "证书：剩余 ${days_left} 天 > ${CERT_MIN_DAYS} 天（到期 ${not_after}）"
      ;;
  esac
}

check_units() {
  local unit state
  if ! command -v systemctl >/dev/null 2>&1; then
    fail "systemd 单元：缺少 systemctl"
    return
  fi
  for unit in $UNITS; do
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      pass "单元 ${unit} active"
    else
      state="$(systemctl is-active "$unit" 2>/dev/null || true)"
      fail "单元 ${unit} 非 active（${state:-unknown}）"
    fi
  done
}

run_alert() {
  local status="$1" summary="$2"
  [ -n "${ALERT_CMD:-}" ] || {
    warn "未配置 ALERT_CMD（${CONFIG}），检查失败无法外发告警"
    return 0
  }
  if [ ! -x "$ALERT_CMD" ]; then
    warn "ALERT_CMD 不可执行：${ALERT_CMD}（检查失败无法外发告警）"
    return 0
  fi
  "$ALERT_CMD" healthcheck "$status" "$summary" ||
    warn "告警分发失败（检查结果不受影响）"
}

check_http
check_disk
check_backup
check_cert
check_units

CHECK_HOST="$(hostname 2>/dev/null || echo unknown)"
if [ "${#FAILURES[@]}" -gt 0 ]; then
  summary="${CHECK_HOST} 健康检查失败：$(IFS='；'; echo "${FAILURES[*]}")"
  warn "巡检未通过（${#FAILURES[@]} 项），尝试告警"
  run_alert failure "$summary"
  exit 1
fi

log "全部检查通过"
run_alert success "${CHECK_HOST} 健康巡检通过"
exit 0
