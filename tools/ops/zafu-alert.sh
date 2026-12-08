#!/usr/bin/env bash
#
# 统一告警分发：同源去重/限频后调用 root-only 配置里的 ALERT_HOOK。
#
# 为什么需要它：systemd 的 OnFailure= 只能触发，不会去重；健康巡检每 5 分钟跑一次，
# 持续故障若每次都发消息会把 QQ 群刷屏。这里按「来源 + 摘要」做窗口去重，并在
# failure → success 时补一条恢复通知。
#
# 用法（安装为 /usr/local/bin/zafu-alert）：
#   zafu-alert <来源> <failure|success> <摘要>   # 来源如 healthcheck、docs-sync.service
#   zafu-alert <failure|success> <摘要>           # 兼容 tools/backup/backup.sh 的两参数 hook 契约
#
# 配置：/etc/zafu-alert.conf（root 600，见同目录 zafu-alert.conf.example）
#   ALERT_HOOK=/usr/local/bin/zafu-alert-hook   # 真正负责发消息的 root-only 脚本
#   ALERT_DEDUP_SECONDS=3600                     # 同一失败摘要的去重窗口
#   ALERT_STATE_DIR=/var/lib/zafu-alert          # 去重状态（root 700）
# 告警通道的 token / webhook 只放在 ALERT_HOOK 自己的 root-only 文件里，不进仓库、日志或群聊。
#
# 退出码：0 已发送或按规则跳过；2 告警通道失败（保留旧状态，下一轮会重试）；
#         3 未配置 ALERT_HOOK（只写 journal，安装步骤未完成）。
#
# 手工联调（不会改业务数据）：
#   sudo zafu-alert selftest failure "告警联调"
#   sudo zafu-alert selftest success "告警恢复联调"
#
set -uo pipefail

usage() {
  cat <<'EOF'
用法：zafu-alert <来源> <failure|success> <摘要>
      zafu-alert <failure|success> <摘要>
来源只允许字母、数字和 . _ - @；摘要不得包含凭据或客户数据。
EOF
}

if [ "$#" -eq 2 ]; then
  source_name="backup"
  status="$1"
  summary="$2"
elif [ "$#" -eq 3 ]; then
  source_name="$1"
  status="$2"
  summary="$3"
else
  usage >&2
  exit 64
fi

case "$status" in
  failure | success) ;;
  *)
    echo "[zafu-alert] 未知状态：${status}" >&2
    exit 64
    ;;
esac
[[ "$source_name" =~ ^[A-Za-z0-9@._-]{1,128}$ ]] || {
  echo "[zafu-alert] 来源名不合法：${source_name}" >&2
  exit 64
}
[ -n "$summary" ] || {
  echo "[zafu-alert] 摘要不能为空" >&2
  exit 64
}

CONFIG="${ZAFU_ALERT_CONFIG:-/etc/zafu-alert.conf}"
ALERT_HOOK=""
ALERT_DEDUP_SECONDS=3600
ALERT_STATE_DIR=/var/lib/zafu-alert
if [ -f "$CONFIG" ]; then
  # shellcheck source=/dev/null
  . "$CONFIG"
else
  echo "[zafu-alert] 缺少配置 ${CONFIG}，告警不会外发" >&2
fi
ALERT_DEDUP_SECONDS="${ALERT_DEDUP_SECONDS:-3600}"
ALERT_STATE_DIR="${ALERT_STATE_DIR:-/var/lib/zafu-alert}"

case "$ALERT_DEDUP_SECONDS" in
  '' | *[!0-9]*) echo "[zafu-alert] ALERT_DEDUP_SECONDS 必须是非负整数" >&2; exit 78 ;;
esac

log() { printf '[zafu-alert] %s\n' "$*" >&2; }

# 摘要只用于去重与外部展示；限制长度，避免携带意外的大段日志。
# 去重键对摘要中的数字做归一化：健康巡检摘要含「备份 Nh 前」「磁盘 X%」「HTTP 状态码」
# 这类每小时/每次波动的值，直接用原文做 sha256 会让持续故障每轮都被当成新告警。
# 归一化只作用于去重键，外发文本仍保留原始数值，便于定位。
dedup_summary="$(printf '%s' "$summary" | sed -E 's/[0-9]+/#/g')"
digest="$(printf '%s' "$dedup_summary" | sha256sum | cut -c1-16)"
short_summary="$(printf '%s' "$summary" | tr '\n\r\t' '   ' | cut -c1-200)"

now="$(date +%s)"
state_file="${ALERT_STATE_DIR}/${source_name}.state"
prev_status=""
prev_digest=""
prev_epoch=0
if [ -r "$state_file" ]; then
  IFS=$'\t' read -r prev_status prev_digest prev_epoch <"$state_file" || true
fi
case "$prev_epoch" in '' | *[!0-9]*) prev_epoch=0 ;; esac

send=1
if [ "$status" = "failure" ]; then
  if [ "$prev_status" = "failure" ] && [ "$prev_digest" = "$digest" ] &&
    [ $((now - prev_epoch)) -lt "$ALERT_DEDUP_SECONDS" ]; then
    log "同一失败在 ${ALERT_DEDUP_SECONDS}s 去重窗口内，跳过外发（${source_name}）"
    send=0
  fi
elif [ "$prev_status" != "failure" ]; then
  log "没有待恢复的失败，跳过恢复通知（${source_name}）"
  send=0
fi

write_state() {
  local tmp
  mkdir -p "$ALERT_STATE_DIR" || return 1
  chmod 700 "$ALERT_STATE_DIR" 2>/dev/null || true
  tmp="${state_file}.tmp"
  printf '%s\t%s\t%s\n' "$status" "$digest" "$now" >"$tmp" || return 1
  mv "$tmp" "$state_file"
}

if [ "$send" = "0" ]; then
  exit 0
fi

if [ -z "${ALERT_HOOK:-}" ]; then
  # 不写状态：hook 安装好后第一次失败应立即外发，而不是被去重窗口挡住。
  log "未配置 ALERT_HOOK（${CONFIG}），仅记录：${status} ${short_summary}"
  exit 3
fi
if [ ! -x "$ALERT_HOOK" ]; then
  log "ALERT_HOOK 不可执行：${ALERT_HOOK}"
  exit 2
fi

# 外部 hook 契约与 tools/backup 一致：两个参数 success|failure 与脱敏摘要。
# 发送失败时不写状态，下一轮仍会尝试，避免漏报。
if ! "$ALERT_HOOK" "$status" "$short_summary"; then
  log "ALERT_HOOK 发送失败（${source_name}）"
  exit 2
fi
write_state || log "告警已发出，但无法写入去重状态：${state_file}"
log "已发送 ${status} 告警（${source_name}）"
exit 0
