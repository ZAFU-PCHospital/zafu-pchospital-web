import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const returnMarker = 'data-pc-hospital-return="true"';
const bootstrapMarker = 'data-pc-hospital-theme-bootstrap="true"';
const fontMarker = 'data-pc-hospital-font="true"';
const sidebarMarker = 'data-pc-hospital-sidebar="true"';
const returnLink =
  `<a href="/tools" class="pc-hospital-return" title="返回电脑医院官网" ${returnMarker}>` +
  `<span aria-hidden="true">←</span><span>电脑医院官网</span></a>`;
// mdBook 0.5 在 <620px 打开目录时会把整个菜单栏随页面右移，只留 20vw 的条带；
// 返回按钮排在目录按钮之前，会把本已贴近屏幕边缘的目录按钮再向右推到屏幕外，
// 所以窄屏展开时让位，并提供侧栏内关闭按钮与点空白关闭（backdrop 同时接管条带点击）。
const sidebarStyle =
  `<style ${sidebarMarker}>` +
  ".pc-handbook-sidebar-close,.pc-handbook-sidebar-backdrop{display:none;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;user-select:none}" +
  "@media only screen and (max-width:619.98px){" +
  "#mdbook-sidebar-toggle-anchor:checked~.page-wrapper .pc-hospital-return{display:none}" +
  "#mdbook-sidebar-toggle-anchor:checked~.sidebar .pc-handbook-sidebar-close{display:inline-flex;position:absolute;inset-block-start:8px;inset-inline-end:8px;z-index:3;align-items:center;justify-content:center;width:44px;height:44px;border:1px solid var(--pc-line);border-radius:var(--pc-radius);background:var(--pc-surface-1);color:var(--pc-ink-2);cursor:pointer}" +
  "#mdbook-sidebar-toggle-anchor:checked~.sidebar .pc-handbook-sidebar-close:hover{color:var(--pc-accent);border-color:var(--pc-accent)}" +
  "#mdbook-sidebar-toggle-anchor:checked~.sidebar .pc-handbook-sidebar-close:focus-visible{outline:2px solid var(--pc-accent);outline-offset:2px}" +
  "#mdbook-sidebar-toggle-anchor:checked~.sidebar .pc-handbook-sidebar-close svg{width:16px;height:16px;fill:currentColor}" +
  "#mdbook-sidebar-toggle-anchor:checked~.pc-handbook-sidebar-backdrop{display:block;position:fixed;inset-block:0;inset-inline-start:calc(var(--sidebar-width) + var(--sidebar-resize-indicator-width));inset-inline-end:0;z-index:200;cursor:pointer;touch-action:none;overscroll-behavior:contain}" +
  "#mdbook-sidebar .sidebar-scrollbox{padding-block-start:64px}" +
  "html:not(.js) .sidebar-iframe-outer{inset-block-start:56px}" +
  "}" +
  "</style>";
const sidebarClose =
  `<label for="mdbook-sidebar-toggle-anchor" class="pc-handbook-sidebar-close" role="button" aria-label="关闭目录" tabindex="0" ${sidebarMarker}>` +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512" aria-hidden="true"><path d="M342.6 150.6c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L192 210.7 86.6 105.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3L146.7 256 41.4 361.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0L192 301.3l105.4 105.4c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L237.3 256l105.3-105.4z"/></svg></label>`;
const sidebarBackdrop = `<label for="mdbook-sidebar-toggle-anchor" class="pc-handbook-sidebar-backdrop" aria-hidden="true" ${sidebarMarker}></label>`;
// 补键盘路径：目录按钮与关闭按钮支持 Enter/空格，Esc 收起并把焦点还给目录按钮。
const sidebarScript =
  `<script ${sidebarMarker}>(function(){` +
  `var panel=document.getElementById("mdbook-sidebar-toggle-anchor");` +
  `var toggle=document.getElementById("mdbook-sidebar-toggle");` +
  `if(!panel)return;` +
  `if(toggle){if(!toggle.hasAttribute("tabindex"))toggle.setAttribute("tabindex","0");if(!toggle.hasAttribute("role"))toggle.setAttribute("role","button")}` +
  `function isPhone(){return window.matchMedia&&window.matchMedia("(max-width:619.98px)").matches}` +
  `function focusToggle(){if(toggle)toggle.focus({preventScroll:true})}` +
  `function close(){if(!panel.checked||!isPhone())return;panel.click();focusToggle()}` +
  `document.addEventListener("keydown",function(e){` +
  `var t=e.target;` +
  `if(e.key==="Escape"){close();return}` +
  `if(e.key!=="Enter"&&e.key!==" ")return;` +
  `if(!t||!t.closest)return;` +
  `if(t.closest(".pc-handbook-sidebar-close")){e.preventDefault();close();return}` +
  `if(toggle&&t.closest("#mdbook-sidebar-toggle")){e.preventDefault();toggle.click()}` +
  `});` +
  `document.addEventListener("click",function(e){` +
  `var t=e.target;` +
  `if(!t||!t.closest||!panel.checked||!isPhone())return;` +
  `if(t.closest(".pc-handbook-sidebar-close")||t.closest(".pc-handbook-sidebar-backdrop"))focusToggle()` +
  `});` +
  `})();</script>`;
const siteFont = `<style ${fontMarker}>@font-face{font-family:Archivo;src:url("/fonts/archivo-latin-wdth-subset.woff2") format("woff2-variations");font-weight:100 900;font-stretch:62% 125%;font-style:normal;font-display:swap}</style>`;
// 与官网保持同一解析顺序：显式偏好 → 系统偏好 → 正常模式。
const themeBootstrap = `<script ${bootstrapMarker}>(function(){try{var k="zafu-pchospital:theme-mode",m=localStorage.getItem(k);if(m!=="dark"&&m!=="normal"){m=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"normal"}localStorage.setItem("mdbook-theme",m==="dark"?"coal":"light")}catch(e){}})();</script>`;

function walkFiles(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`文档产物不允许符号链接：${filename}`);
    return entry.isDirectory() ? walkFiles(filename) : [filename];
  });
}

/** 按各 HTML 所在位置解析资源，禁止越出文档目录。 */
function localAsset(root, htmlPath, reference) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(reference)) {
    throw new Error(`文档资源必须使用相对路径：${reference}`);
  }
  const asset = path.resolve(
    path.dirname(htmlPath),
    decodeURIComponent(reference.split(/[?#]/)[0]),
  );
  const relative = path.relative(root, asset);
  if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error(`文档资源越界：${reference}`);
  }
  if (!existsSync(asset)) throw new Error(`文档引用的资源不存在：${relative}`);
  return relative.replaceAll(path.sep, "/");
}

/** 读出单个 HTML 引用的本地资源（含搜索索引），并校验不越出文档目录。 */
function pageAssets(root, htmlPath) {
  const html = readFileSync(htmlPath, "utf8");
  // 只读 script 与 stylesheet 标签，避免把正文中的示例代码当成资源。
  const refs = [
    ...html.matchAll(
      /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)\s*=\s*["']([^"']+\.(?:css|js)(?:[?#][^"']*)?)["']/gi,
    ),
  ];
  const assets = refs.map((match) => localAsset(root, htmlPath, match[1]));
  // 搜索索引由内联配置交给 searcher.js 动态加载，不在 script src 中。
  const searchIndex = html.match(/window\.path_to_searchindex_js\s*=\s*["']([^"']+)["']/)?.[1];
  if (searchIndex) assets.push(localAsset(root, htmlPath, searchIndex));
  return assets;
}

export function validateHandbook(directory, requireCustomization = false) {
  const root = path.resolve(directory);
  const files = walkFiles(root);
  const indexPath = path.join(root, "index.html");
  if (!existsSync(indexPath)) throw new Error("文档产物缺少 index.html");
  const assets = new Set();
  let themeCss;
  for (const htmlPath of files.filter((file) => file.endsWith(".html"))) {
    const html = readFileSync(htmlPath, "utf8");
    const pageAssetsList = pageAssets(root, htmlPath);
    pageAssetsList.forEach((file) => assets.add(file));

    // mdBook 的无脚本侧栏 iframe 没有主页面导航与主题脚本。
    if (htmlPath === path.join(root, "toc.html")) continue;
    const css = pageAssetsList.find((file) => /(?:^|\/)pc-hospital(?:[.-]).*\.css$/.test(file));
    if (!css || !pageAssetsList.some((file) => /(?:^|\/)pc-hospital(?:[.-]).*\.js$/.test(file))) {
      throw new Error(`文档 HTML 未引用自定义主题 CSS/JS：${path.relative(root, htmlPath)}`);
    }
    if (
      requireCustomization &&
      ![returnMarker, bootstrapMarker, fontMarker, sidebarMarker].every((marker) =>
        html.includes(marker),
      )
    ) {
      throw new Error(`文档 HTML 缺少官网定制：${path.relative(root, htmlPath)}`);
    }
    if (htmlPath === indexPath) themeCss = css;
  }
  const indexes = files.filter((file) => /^searchindex(?:[.-]).*\.js$/.test(path.basename(file)));
  if (!indexes.length) throw new Error("文档产物缺少 searchindex");
  indexes.forEach((file) => assets.add(path.relative(root, file).replaceAll(path.sep, "/")));
  return { root, themeCss: path.join(root, themeCss), assets: [...assets] };
}

/** 本地构建与 gh-pages 同步必须走同一份定制，重复执行不重复注入。 */
export function customizeHandbook(directory) {
  validateHandbook(directory);
  for (const filename of walkFiles(directory).filter((file) => file.endsWith(".html"))) {
    if (path.resolve(filename) === path.resolve(directory, "toc.html")) continue;
    let html = readFileSync(filename, "utf8");
    const needsSidebar = !html.includes(sidebarMarker);
    const head = [
      !html.includes(bootstrapMarker) ? themeBootstrap : "",
      !html.includes(fontMarker) ? siteFont : "",
      needsSidebar ? sidebarStyle : "",
    ].join("");
    if (head) {
      if (!html.includes("<!-- Custom HTML head -->"))
        throw new Error(`缺少 mdBook head 插入点：${filename}`);
      html = html.replace("<!-- Custom HTML head -->", `<!-- Custom HTML head -->${head}`);
    }
    if (!html.includes(returnMarker)) {
      if (!html.includes('<div class="left-buttons">'))
        throw new Error(`缺少 mdBook 导航插入点：${filename}`);
      html = html.replace('<div class="left-buttons">', `<div class="left-buttons">${returnLink}`);
    }
    if (needsSidebar) {
      if (!/<nav id="mdbook-sidebar"[^>]*>/.test(html))
        throw new Error(`缺少 mdBook 0.5 侧栏结构（#mdbook-sidebar）：${filename}`);
      if (!/<input type="checkbox" id="mdbook-sidebar-toggle-anchor"[^>]*>/.test(html))
        throw new Error(`缺少 mdBook 0.5 侧栏开关（#mdbook-sidebar-toggle-anchor）：${filename}`);
      if (!html.includes("</body>")) throw new Error(`缺少 mdBook 页面结尾：${filename}`);
      html = html.replace(/<nav id="mdbook-sidebar"[^>]*>/, (match) => `${match}${sidebarClose}`);
      html = html.replace(
        /<input type="checkbox" id="mdbook-sidebar-toggle-anchor"[^>]*>/,
        (match) => `${match}${sidebarBackdrop}`,
      );
      html = html.replace("</body>", `${sidebarScript}</body>`);
    }
    writeFileSync(filename, html);
  }
  return validateHandbook(directory, true);
}

function handbookUrl(baseUrl) {
  const url = new URL(baseUrl);
  if (
    !/^https?:$/.test(url.protocol) ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/handbook/")
  ) {
    throw new Error("DOCS_SYNC_BASE_URL 必须是以 /handbook/ 结尾的 HTTP(S) 地址");
  }
  return url;
}

async function verifyFile(root, relative, baseUrl) {
  const encoded = relative.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(new URL(encoded, baseUrl), {
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`文档 HTTP 校验失败：${relative} → ${response.status}`);
  const type = response.headers.get("content-type")?.split(";")[0].trim();
  const expected = relative.endsWith(".css")
    ? ["text/css"]
    : relative.endsWith(".js")
      ? ["application/javascript", "text/javascript"]
      : relative.endsWith(".html")
        ? ["text/html"]
        : null;
  if (expected && !expected.includes(type))
    throw new Error(`文档 HTTP 类型错误：${relative} → ${type}`);
  const actual = Buffer.from(await response.arrayBuffer());
  if (!actual.equals(readFileSync(path.join(root, relative)))) {
    throw new Error(`文档 HTTP 内容与磁盘不一致：${relative}`);
  }
}

export async function verifyHandbookHttp(directory, baseUrl) {
  const url = handbookUrl(baseUrl);
  const { root, assets } = validateHandbook(directory, true);
  const files = ["index.html", ...assets];
  for (let offset = 0; offset < files.length; offset += 4) {
    const results = await Promise.allSettled(
      files.slice(offset, offset + 4).map((file) => verifyFile(root, file, url)),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/**
 * 无变化分支的轻量校验：只请求 index.html 与首页引用的官网主题 CSS/JS。
 *
 * 为什么不能每次都跑完整 verify：完整校验会把全部页面与 searchindex（约 6.3 MB）
 * 走一遍公开 HTTP，一天几百 MB；而无变化时真正需要发现的是「目录被换旧版」
 * 与「官网定制丢失」。这两类问题在 index + 主题 CSS/JS 上即可暴露。
 * 发布前的 probe/verify 仍走完整校验，这里只用于 SHA 未变的健康检查。
 */
export async function verifyHandbookCoreHttp(directory, baseUrl) {
  const url = handbookUrl(baseUrl);
  const { root } = validateHandbook(directory, true);
  const themeAssets = pageAssets(root, path.join(root, "index.html")).filter((file) =>
    /(?:^|\/)pc-hospital(?:[.-]).*\.(?:css|js)$/.test(file),
  );
  // validateHandbook 已保证首页引用自定义主题 CSS/JS；这里兜底，防止未来重构漏掉。
  if (!themeAssets.length) throw new Error("文档首页未引用官网主题 CSS/JS");
  for (const file of ["index.html", ...themeAssets]) await verifyFile(root, file, url);
}

/** 发布前证明新文件能立即被 HTTP 读取；Next.js 生产静态清单会在这里被挡住。 */
export async function probeHandbookHttp(directory, baseUrl) {
  const url = handbookUrl(baseUrl);
  const filename = `docs-sync-probe-${randomUUID()}.txt`;
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, filename);
  writeFileSync(target, filename, { flag: "wx" });
  try {
    await verifyFile(directory, filename, url);
  } finally {
    rmSync(target, { force: true });
  }
}

async function runCli() {
  const [, , command, directory, baseUrl] = process.argv;
  try {
    if (!directory)
      throw new Error(
        "用法：node tools/handbook.mjs prepare|verify|verify-core|probe <目录> [URL]",
      );
    if (command === "prepare") console.log(customizeHandbook(directory).themeCss);
    else if (command === "verify") await verifyHandbookHttp(directory, baseUrl);
    else if (command === "verify-core") await verifyHandbookCoreHttp(directory, baseUrl);
    else if (command === "probe") await probeHandbookHttp(directory, baseUrl);
    else throw new Error(`未知命令：${command}`);
  } catch (error) {
    console.error(`[handbook] ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runCli();
}
