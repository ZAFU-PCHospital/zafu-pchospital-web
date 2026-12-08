# 生产健康巡检与失败告警

本目录提供 **仓库侧** 的健康巡检与告警文件；安装、验证与回滚需要在生产服务器上由维护者执行。
脚本只读，不写业务库、不改 systemd、不重启服务、不发部署，也不把任何 token 放进仓库。

| 文件                                  | 作用                                                             |
| ------------------------------------- | ---------------------------------------------------------------- |
| `healthcheck.sh`                      | 只读巡检：HTTP/DB、磁盘、备份新鲜度、证书、关键 systemd 单元     |
| `zafu-alert.sh`                       | 告警分发：按来源去重/限频，failure → success 补恢复通知          |
| `zafu-alert@.service`                 | 模板单元：`OnFailure=zafu-alert@%n.service` 的落点               |
| `zafu-healthcheck.service` / `.timer` | 每 5 分钟执行一次巡检（oneshot + timer）                         |
| `zafu-healthcheck.conf.example`       | 巡检阈值/路径配置模板 → `/etc/zafu-healthcheck.conf`（root 600） |
| `zafu-alert.conf.example`             | 告警通道入口配置模板 → `/etc/zafu-alert.conf`（root 600）        |

更完整的巡检项、告警路径与恢复步骤见 [可观测性文档](../../docs/observability.md)。

## 1. 架构与告警链路

```text
zafu-healthcheck.timer（5min）
  └─ zafu-healthcheck.service ──> /usr/local/bin/zafu-healthcheck
                                     │ 失败/恢复 → zafu-alert healthcheck <status> <摘要>
systemd 单元失败（OnFailure=zafu-alert@%n.service）
  └─ /usr/local/bin/zafu-alert <unit> failure <摘要>
        └─ /etc/zafu-alert.conf 的 ALERT_HOOK（root-only 发送脚本，复用现有 QQ/运维通知通道）
```

- 同一来源、同一摘要的失败在 `ALERT_DEDUP_SECONDS`（默认 1 小时）内只外发一次；
  失败集合变化（摘要不同）立即发送；`failure → success` 时补一条恢复通知。
- 告警只包含主机名、检查项、百分比/时长、单元名这类脱敏摘要，不包含 `.env`、
  连接串、手机号、姓名、请求正文或备份文件内容。
- 告警通道凭据属于 `ALERT_HOOK` 自己的 root-only 文件；本仓库只约定
  **`<hook> failure|success <摘要>`** 两参数契约（与 `tools/backup/backup.sh` 相同）。

## 2. 安装（服务器上以 root 执行）

先部署本次版本的仓库文件到 `/opt/zafu-pchospital-web`（或直接把下面文件拷上去），再执行：

```bash
cd /opt/zafu-pchospital-web

# 脚本
install -m 755 tools/ops/zafu-alert.sh      /usr/local/bin/zafu-alert
install -m 755 tools/ops/healthcheck.sh     /usr/local/bin/zafu-healthcheck

# 配置：先安装模板，再填写 ALERT_HOOK；token 不在这两个文件里
install -m 600 tools/ops/zafu-alert.conf.example       /etc/zafu-alert.conf
install -m 600 tools/ops/zafu-healthcheck.conf.example /etc/zafu-healthcheck.conf
install -d -m 700 /var/lib/zafu-alert

# systemd 单元
install -m 644 tools/ops/zafu-alert@.service         /etc/systemd/system/zafu-alert@.service
install -m 644 tools/ops/zafu-healthcheck.service    /etc/systemd/system/zafu-healthcheck.service
install -m 644 tools/ops/zafu-healthcheck.timer      /etc/systemd/system/zafu-healthcheck.timer
systemctl daemon-reload
```

### 2.1 配置告警 hook（唯一需要凭据的一步）

由 bot 管理 agent 在服务器上安装 root-only 的发送脚本（目录 700、文件 600/700），
再把 `/etc/zafu-alert.conf` 的 `ALERT_HOOK` 指向它。联调阶段可先用 journald 占位 hook：

```bash
sudo tee /usr/local/bin/zafu-alert-hook >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
# 仅联调用：把告警写进 journal，不通知任何人。验证链路后替换为真实 QQ/运维 hook。
logger -t zafu-alert-hook -- "$1: $2"
EOF
sudo chmod 700 /usr/local/bin/zafu-alert-hook
```

真实 hook 必须遵守：

1. 接收 `failure|success` 与脱敏摘要两个参数，超时不超过 12 秒，失败返回非 0；
2. token 只从 root-only 文件读取，不写命令行参数、不 echo、不进日志；
3. 对相同失败做去重或限频（本仓库的 `zafu-alert` 已按来源去重，hook 内无需重复刷屏）；
4. 安装后先跑 `sudo /usr/local/bin/zafu-alert selftest failure '告警联调'`，
   确认收到消息，再启用 timer。

**为什么不在仓库里直接调用 `tools/deploy/notify_deploy.py`**：它的固定接收端只接受
「部署结果」契约（固定 repository、status、smoke、commit），把健康告警塞进去会在部署记录里
显示成失败/未知，污染发布审计。本方案复用**同一条 QQ / whale bot 运维通道**，但由 bot 管理
agent 提供独立的 root-only hook；仓库只约定两参数契约，不持有任何 token。部署结果通知与
健康告警是两条通道，见 [部署通知说明](../deploy/NOTIFICATIONS.md)。

### 2.2 给既有 unit 接入 OnFailure

本次已在仓库模板中接好：

- `tools/backup/zafu-backup.service` → `OnFailure=zafu-alert@%n.service`
- `tools/docs-sync/docs-sync.service` → `OnFailure=zafu-alert@%n.service`
- `tools/deploy/systemd/pchospital-account-notifications.service` → `OnFailure=zafu-alert@%n.service`

把新版 unit 拷贝到 `/etc/systemd/system/` 并 `systemctl daemon-reload` 后生效。
**应用服务 `zafu-pchospital-web.service` 的 unit 不在本仓库**（由服务器维护），需手工加 drop-in：

```bash
sudo systemctl edit zafu-pchospital-web.service
# 写入：
# [Unit]
# OnFailure=zafu-alert@%n.service
sudo systemctl daemon-reload
systemctl cat zafu-pchospital-web.service | grep OnFailure
```

顺序建议先装 `zafu-alert@.service`，再给各 unit 加 OnFailure；OnFailure 目标缺失时
systemd 只会在主 unit 日志里报找不到，不会改变主 unit 的失败状态。

**备份告警二选一**：`zafu-backup.service` 已有 OnFailure 后，`/etc/zafu-backup.conf` 的
`ALERT_HOOK` 留空即可；若要附带失败原因/恢复通知，可改为指向 `zafu-alert`（脚本以两参数
调用它，`zafu-alert` 会记为 `backup` 来源），但不要让两条路径同时发送同一故障。

## 3. 验证（服务器上）

```bash
# 1) 手工跑一次巡检：全部通过应退出 0，并打印每项 OK
sudo /usr/local/bin/zafu-healthcheck; echo "exit=$?"

# 2) 告警链路：会外发一条 selftest 失败 + 一条恢复
sudo /usr/local/bin/zafu-alert selftest failure "告警联调"
sudo /usr/local/bin/zafu-alert selftest success "告警恢复联调"

# 3) 失败注入（只改临时配置，不动线上文件）
sudo cp -a /var/lib/zafu-backup/status.json /tmp/status.json.bak
sudo sed -i 's/"status":"success"/"status":"failure"/' /var/lib/zafu-backup/status.json
sudo /usr/local/bin/zafu-healthcheck; echo "exit=$?"   # 应退出 1 并告警
sudo cp -a /tmp/status.json.bak /var/lib/zafu-backup/status.json && rm /tmp/status.json.bak
sudo /usr/local/bin/zafu-healthcheck; echo "exit=$?"   # 恢复后应退出 0 并补恢复通知

# 4) timer 生效
sudo systemctl enable --now zafu-healthcheck.timer
systemctl list-timers zafu-healthcheck.timer
journalctl -u zafu-healthcheck -n 50 --no-pager
```

也可在 `systemctl` 之外用临时配置演练：`ZAFU_HEALTHCHECK_CONFIG=/tmp/healthcheck.conf`
可覆盖阈值/路径，`ZAFU_ALERT_CONFIG=/tmp/alert.conf` 可覆盖告警入口，不需要改 `/etc`。

## 4. 未通过时的恢复

| 失败项                  | 先做什么                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 健康接口不可达 / DB     | `systemctl status zafu-pchospital-web` → `journalctl -u zafu-pchospital-web -n 100`；DB 看 `docker ps` 与 `/opt/zafu-pchospital-db/.env` 连接参数 |
| 磁盘 ≥85%               | 先看 `df -h` 与 `/opt/zafu-pchospital-backups/`；按 `tools/backup/README.md` 清理最旧备份，不要手工删数据库或 uploads                             |
| 备份状态非 success/超时 | `journalctl -u zafu-backup -n 100`；确认 timer 是否在跑；修复后手工 `sudo /usr/local/bin/zafu-backup`                                             |
| 证书 <14 天             | `sudo certbot renew --dry-run`，再 `sudo certbot renew`；确认 `certbot.timer` active                                                              |
| 单元非 active           | `systemctl status <unit>`；未安装的 `pchospital-account-notifications.timer` 见 [账号通知文档](../../docs/account-notifications.md)               |

巡检恢复后会自动发一条恢复通知；若一直收不到，先看 `journalctl -u zafu-alert@<unit>` 或
`journalctl -u zafu-healthcheck`，再确认 `ALERT_HOOK` 是否可执行。

## 5. 回滚

```bash
sudo systemctl disable --now zafu-healthcheck.timer
sudo rm -f /etc/systemd/system/zafu-healthcheck.timer \
           /etc/systemd/system/zafu-healthcheck.service \
           /etc/systemd/system/zafu-alert@.service
sudo rm -f /usr/local/bin/zafu-healthcheck /usr/local/bin/zafu-alert
sudo systemctl daemon-reload

# 各 unit 的 OnFailure：重新安装旧版 unit，或用 systemctl edit 删除对应行
sudo systemctl edit zafu-pchospital-web.service   # 删除 [Unit] OnFailure=...
sudo systemctl daemon-reload

# 可选：清除配置与去重状态
sudo rm -f /etc/zafu-healthcheck.conf /etc/zafu-alert.conf
sudo rm -rf /var/lib/zafu-alert
```

回滚只撤掉巡检/告警，不影响应用、备份、docs-sync 与账号通知本身的运行；不过这些 unit
会重新变成「失败无告警」的状态。`/var/lib/zafu-backup/status.json` 与备份文件不要删。

> **安装顺序**：先安装并启用账号通知 timer（或先从 healthcheck 的 `UNITS` 移除它），
> 再启用 `zafu-healthcheck.timer`；否则巡检会把「未安装的通知 timer」当成持续故障，
> 每 5 分钟告警一次（虽有去重，仍会刷屏）。
