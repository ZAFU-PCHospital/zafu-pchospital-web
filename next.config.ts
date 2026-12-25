import { execSync } from "node:child_process";

import type { NextConfig } from "next";

/**
 * 构建期版本（issue #189）：部署脚本在目标 commit 的独立 worktree 里构建，
 * 因此这里的 HEAD 就是产物对应的提交；CI 与本地开发同样有 `.git`。
 * 允许用 `BUILD_COMMIT_SHA` 覆盖（无 `.git` 的打包构建）；都取不到时留空，
 * 部署脚本 `tools/deploy/deploy-prod.sh` 的 P3 段记录了显式指定方式。
 * 后台显示「未知」而不是一个猜的版本。
 */
function readBuildCommit(): string {
  const fromEnv = process.env.BUILD_COMMIT_SHA?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
    }).trim();
  } catch {
    return "";
  }
}

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_BUILD_COMMIT: readBuildCommit() },
  reactStrictMode: true,
  /** sharp 是原生模块，只在 Node 运行时加载，不参与打包。 */
  serverExternalPackages: ["sharp"],
  /* 默认会发 `X-Powered-By: Next.js`，等于对外报技术栈（安全审计 F6）。
     nginx 侧也可以用 `proxy_hide_header` 抹掉，这里从源头关掉更省事。 */
  poweredByHeader: false,
  async redirects() {
    return [
      {
        source: "/docs",
        destination: "/tools",
        permanent: true,
      },
      {
        source: "/handbook",
        destination: "/handbook/index.html",
        permanent: false,
      },
      {
        source: "/member/notifications",
        destination: "/member",
        permanent: false,
      },
      {
        source: "/member/favorites",
        destination: "/member",
        permanent: false,
      },
      {
        source: "/member/cases",
        destination: "/member/repairs",
        permanent: false,
      },
    ];
  },
  async headers() {
    /* `public/` 下的静态文件不经过 `/_next/static` 的内容哈希，Next 默认发
       `Cache-Control: public, max-age=0` —— 回访每次都要回源校验（304 往返）。
       这里对不常改、改了也应当换名的资源显式声明 immutable。
       注意：**换图 / 换字体时要换文件名** —— immutable 之后浏览器不会再来取同名的
       新内容，部署后旧客端会长期使用缓存里的旧文件。 */
    const immutable = { key: "Cache-Control", value: "public, max-age=31536000, immutable" };
    return [
      {
        /* 字体：首页正文要等约 56 KB 的 Archivo 到位（慢网络下 1.2s），
           `/_next/static/**` 早就是 immutable 了，字体没理由例外。 */
        source: "/fonts/:path*",
        headers: [immutable],
      },
      {
        /* 图集已按内容重新编码（WebP + srcset），浏览者反复访问同一批图。 */
        source: "/gallery/:path*",
        headers: [immutable],
      },
      {
        /* 首页 logo / favicon：文件名不带内容哈希，换素材要换名
           （例如 logo-160 → logo-176），否则旧缓存不会更新。 */
        source: "/icon-:file",
        headers: [immutable],
      },
      {
        /* 首页 hero logo（见 globals.css `.hero__logo`）。同样是换图必须换名。 */
        source: "/logo-:file",
        headers: [immutable],
      },
      {
        /* 旧版 512px 图标，仅 README 使用；保留现有路径并统一缓存策略。 */
        source: "/icon.png",
        headers: [immutable],
      },
      {
        /* QQ 群 / 入群二维码。二维码内容变化时必须换文件名。 */
        source: "/qq-:file",
        headers: [immutable],
      },
    ];
  },
};

export default nextConfig;
