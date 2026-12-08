# 生产 nginx 片段与应用步骤

本目录保存 **pczafu.cn 生产 nginx 主站配置的参考片段**（issue #407、#416）。生产主配置
`/etc/nginx/sites-available/pczafu.cn` 不在本仓库，修改必须人工按本文执行并留备份。

## 为什么改（2026-12-08 审计实测）

- 主站 `gzip` 只开了 `on`、没有 `gzip_types`，`/handbook/` 的 CSS/JS **完全不压缩**
  （`theme/mermaid-*.min.js` 5.49 MB 裸传，`searchindex-*.js` 452 KB）；
- `/handbook/` 用 `expires -1`，带内容哈希的 CSS/JS 每次回访都要 304 重验证（约 20+ 资源）；
- 主站 `client_max_body_size 12m`，而应用允许单文件 10 MB、单次最多 9 张照片：
  一次提交多张照片会直接 413；
- 上游 `proxy_pass 127.0.0.1:3311` 没有 keepalive，每请求新建 loopback 连接；
- 导出/多图上传在默认 60s 上游超时内可能 504；
- 首页/工具页为 `force-dynamic`，每次请求全量 SSR（本地 8.3ms CPU、135 RPS；生产远程
  并发 10 仅 12 RPS）。负责人已确认「页面最多陈旧 ≤1 秒」可接受 → 用 1 秒级页面合并缓存
  把同一秒的并发请求合并成一次回源。

## 应用步骤

```bash
# 1. 备份（必须）
ts=$(date +%Y%m%d-%H%M%S)
mkdir -p /root/nginx-backup-$ts
cp /etc/nginx/sites-available/pczafu.cn /root/nginx-backup-$ts/pczafu.cn.before
cp /etc/nginx/nginx.conf /root/nginx-backup-$ts/nginx.conf.before

# 2. 按 pczafu-server-snippets.conf 的注释应用：
#    - http 上下文（nex.conf 或 conf.d/）：upstream、页面缓存 path、bypass map、log_format
#    - server 上下文：proxy 头/超时、gzip、client_max_body_size、两个页面缓存 location、
#      /handbook/ 嵌套 location、proxy_pass 改上游名
#    注意：map/upstream/proxy_cache_path/log_format 必须放在 http{}，不能放进 server{}。

# 3. 校验并生效
mkdir -p /var/cache/nginx/pczafu-page
chown www-data:www-data /var/cache/nginx/pczafu-page
nginx -t
systemctl reload nginx

#   合并前检查（生产主配置不在仓库，人工合并时容易踩）：
#   - nginx.conf 的 http{} 必须已有 limit_req_zone zone=auth 与 zone=form（本片段只引用）；
#   - 确认主配置中没有同名的 location @too_many，否则重复定义 nginx -t 会失败；
#   - #416 片段含 proxy_cache_path / map / log_format，必须放 http{}，不能塞进 server{}。

# 4. 验证（见下节）
```

### 页面缓存（issue #416）验证

```bash
# 并发打首页后看 access log 的 cache= 字段（MISS/UPDATING 应 <5%，HIT 占多数）
for i in $(seq 1 50); do curl -s -o /dev/null -H 'Accept-Encoding: gzip' https://pczafu.cn/; done
grep 'cache=' /var/log/nginx/access.log | tail -20

# 带会话 Cookie / RSC 头必须 BYPASS（不能命中缓存）
curl -s -o /dev/null -D - -H 'Cookie: pc_hospital_session=fake' https://pczafu.cn/ | head
curl -s -o /dev/null -D - -H 'RSC: 1' https://pczafu.cn/ | head

# 重启应用后确认站点仍正常
systemctl restart zafu-pchospital-web && sleep 1 && curl -s -o /dev/null -w '%{http_code}\n' https://pczafu.cn/
```

### 部署一致性（必须）

`P8` 切换 `.next` 后，旧 HTML 可能仍在缓存里（最多 1 秒），引用已删除的 chunk 会 404。
在服务器执行一次清缓存脚本（幂等、无需重启）：

```bash
bash tools/deploy/nginx/purge-page-cache.sh
```

## 验收记录

### 2026-12-08 首次应用（#407，已生产生效）

| 项                                  | 改前                | 改后                               |
| ----------------------------------- | ------------------- | ---------------------------------- |
| `/handbook/theme/mermaid-*.min.js`  | 5.49 MB 裸传        | **1.59 MB（gzip）**                |
| `/handbook/theme/pc-hospital-*.css` | 9.9 KB / `no-cache` | **2.5 KB gzip / 1 年缓存**         |
| `/handbook/index.html`              | 无压缩              | gzip，仍 `no-cache`                |
| 20 MB 上传请求                      | >`12m` 直接 413     | 通过 nginx，应用返回 401（未登录） |

### #416 页面合并缓存

- 仓库片段与本 README 已就绪，**尚未在生产应用**；随下一次统一部署一起应用并补实测数据。
- 预期：匿名并发 10 打 `/`，上游 MISS/UPDATING <5%，p95 接近静态页（本地 loopback <30ms），
  数据最多陈旧 1 秒；带 Cookie/RSC 请求全部 bypass。

## 回滚

```bash
cp /root/nginx-backup-<ts>/pczafu.cn.before /etc/nginx/sites-available/pczafu.cn
cp /root/nginx-backup-<ts>/nginx.conf.before /etc/nginx/nginx.conf
nginx -t && systemctl reload nginx
```

注意：`listen 443 ssl http2` 的 deprecation warning 是既有问题，未处理。
