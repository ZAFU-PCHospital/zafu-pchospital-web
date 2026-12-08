# 生产 systemd 单元与 drop-in 模板

本目录保存 `pczafu.cn` 生产服务器上 systemd 单元的**参考模板**。生产 unit 的实际内容
以服务器 `/etc/systemd/system/` 为准；修改必须人工应用、留备份并验证（见下）。

## 内存上限（issue #412）

生产实测（2026-12-08）：1613MB 主机，`used 1322 / available 290MB`；Next RSS 460MB、
MemoryPeak 553MB、Node heap 上限 831MB；MySQL 容器 343MB；systemd 无 `MemoryMax`。

### 安装

```bash
# 1. 备份
ts=$(date +%Y%m%d-%H%M%S)
mkdir -p /root/systemd-backup-$ts
systemctl cat zafu-pchospital-web > /root/systemd-backup-$ts/app.unit.before

# 2. 安装 drop-in
mkdir -p /etc/systemd/system/zafu-pchospital-web.service.d
cp tools/deploy/systemd/zafu-pchospital-web.service.d/10-memory.conf \
   /etc/systemd/system/zafu-pchospital-web.service.d/10-memory.conf
systemctl daemon-reload

# 3. 重启（秒级停机）
systemctl restart zafu-pchospital-web
```

### 验证

```bash
systemctl show zafu-pchospital-web -p MemoryHigh,MemoryMax,MemorySwapMax,OOMScoreAdjust
systemctl show zafu-pchospital-web -p MemoryCurrent,MemoryPeak
systemctl status zafu-pchospital-web --no-pager | head -5
free -m
curl -s http://127.0.0.1:3311/api/v1/health
```

目标：`MemoryPeak` ≤ 850MB；稳态可用内存 ≥ 400MB（配合 `docs/database.md` 的 MySQL 参数）；
`/api/v1/health` 200；首页/成员页冒烟正常。

### 回滚

```bash
rm /etc/systemd/system/zafu-pchospital-web.service.d/10-memory.conf
systemctl daemon-reload
systemctl restart zafu-pchospital-web
```

## 其他单元

- 账号邮件通知：`pchospital-account-notifications.service/.timer`（安装与频率见
  `docs/account-notifications.md`；生产当前未安装，见 issue #413）。
- 数据保留清理：`zafu-db-cleanup.service/.timer`（issue #415）。每天 04:30 跑一次，
  `Nice=10 IOSchedulingClass=idle`、`MemoryMax=256M`、失败走 `zafu-alert@%n.service`；
  **默认 dry-run 只统计候选**，观察一周后再切 `--apply`。安装、切换与回滚见
  `docs/database.md`「数据保留与清理」。
- 健康巡检 / 备份告警模板：`tools/ops/`（issue #413）。
