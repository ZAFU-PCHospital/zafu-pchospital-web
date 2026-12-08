# 生产 nginx 片段与应用步骤

本目录保存 **pczafu.cn 生产 nginx 主站配置的参考片段**（issue #407）。生产主配置
`/etc/nginx/sites-available/pczafu.cn` 不在本仓库，修改必须人工按本文执行并留备份。

## 为什么要改

2026-12-08 审计实测：

- 主站 `gzip` 只开了 `on`、没有 `gzip_types`，`/handbook/` 的 CSS/JS **完全不压缩**
  （`theme/mermaid-*.min.js` 5.49 MB 裸传，`searchindex-*.js` 452 KB）；
- `/handbook/` 用 `expires -1`，带内容哈希的 CSS/JS 每次回访都要 304 重验证（约 20+ 资源）；
- 主站 `client_max_body_size 12m`，而应用允许单文件 10 MB、单次最多 9 张照片：
  一次提交多张照片会直接 413；
- 上游 `proxy_pass 127.0.0.1:3311` 没有 keepalive，每请求新建 loopback 连接；
- 导出/多图上传在默认 60s 上游超时内可能 504。

## 应用步骤

```bash
# 1. 备份（必须）
ts=$(date +%Y%m%d-%H%M%S)
mkdir -p /root/nginx-backup-$ts
cp /etc/nginx/sites-available/pczafu.cn /root/nginx-backup-$ts/pczafu.cn.before

# 2. 按 pczafu-server-snippets.conf 的注释，把对应指令并入 HTTPS server {}：
#    upstream（server 外）、gzip、client_max_body_size、proxy 头/超时、/handbook/ 嵌套 location、
#    proxy_pass 改上游名。

# 3. 校验并生效
nginx -t
systemctl reload nginx

# 4. 验证（应看到 content-encoding: gzip / 长缓存 / 主站头不变）
curl -sI -H 'Accept-Encoding: gzip' https://pczafu.cn/handbook/theme/mermaid-*.min.js
curl -sI https://pczafu.cn/handbook/theme/pc-hospital-*.css
curl -sI https://pczafu.cn/
```

## 回滚

```bash
cp /root/nginx-backup-<ts>/pczafu.cn.before /etc/nginx/sites-available/pczafu.cn
nginx -t && systemctl reload nginx
```

## 验收记录（2026-12-08 首次应用）

| 项                                  | 改前                | 改后                               |
| ----------------------------------- | ------------------- | ---------------------------------- |
| `/handbook/theme/mermaid-*.min.js`  | 5.49 MB 裸传        | 1.59 MB（gzip）                    |
| `/handbook/theme/pc-hospital-*.css` | 9.9 KB / `no-cache` | 2.5 KB gzip / `max-age=31536000`   |
| `/handbook/index.html`              | 无压缩              | gzip，仍 `no-cache`                |
| 20 MB 上传请求                      | >12m 直接 413       | 通过 nginx，应用返回 401（未登录） |

注意：`listen 443 ssl http2` 的 deprecation warning 是本次改动前就有的，未处理。
