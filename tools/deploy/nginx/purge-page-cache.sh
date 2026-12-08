#!/usr/bin/env bash
# 清空首页/工具页的 nginx 页面合并缓存（issue #416）。
#
# 为什么需要：P8 原子切换 .next 后，旧 HTML 可能仍在 proxy_cache 中（最多 1 秒），
# 且旧 HTML 引用的构建 chunk 已被替换，极端情况下会出现短时间 404/白屏。
# 部署脚本切换完成后在服务器执行一次本脚本即可（幂等、不重启 nginx）。
#
# 用法（在服务器上）：
#   bash tools/deploy/nginx/purge-page-cache.sh
#   PAGE_CACHE_DIR=/var/cache/nginx/pczafu-page bash tools/deploy/nginx/purge-page-cache.sh
#
# 回滚：无需回滚；缓存会在 1 秒内自然失效，本操作只是提前清空。
set -euo pipefail

CACHE_DIR="${PAGE_CACHE_DIR:-/var/cache/nginx/pczafu-page}"

if [ ! -d "$CACHE_DIR" ]; then
  echo "页面缓存目录不存在，跳过：$CACHE_DIR（可能尚未启用 #416）"
  exit 0
fi

# 只删除缓存目录内容，保留目录本身与 nginx 的运行状态；nginx 会自行重建子目录。
find "$CACHE_DIR" -mindepth 1 -delete

echo "已清空页面缓存：$CACHE_DIR"
