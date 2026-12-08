# Architecture

> 目标：新成员看 5～10 分钟，就知道代码应该放在哪里。
> 本文件只讲「放哪里」和「为什么这么放」，不讲业务细节。

---

## 1. 技术栈

| 项目       | 选择                                 | 说明                                                |
| ---------- | ------------------------------------ | --------------------------------------------------- |
| 框架       | **Next.js 15.5.28**（App Router）    | 页面、Route Handler 与生产服务端                    |
| 语言       | **TypeScript**（strict）             | 全量类型检查，不允许 `any` 兜底                     |
| 样式       | **Tailwind CSS v4**                  | 工具类 + `globals.css` 中的组件层                   |
| 数据库     | **GreatSQL 8.0.32-27**               | InnoDB、`utf8mb4_unicode_ci`、UTC                   |
| 数据访问   | **Prisma 7.10.1** + MariaDB adapter  | 版本化 Migration；应用层连接池                      |
| 包管理     | **pnpm 12.4.1**                      | 锁文件为 `pnpm-lock.yaml`                           |
| 测试与规范 | Node test runner + ESLint + Prettier | `pnpm test` / `pnpm lint` / `pnpm format`           |
| 部署形态   | 静态公开页 + Node.js 服务端          | Phase 2 完整形态必须运行 `next build && next start` |

**不允许更换以上任何一项。** 详见 `AGENTS.md`。

未引入的依赖（刻意的）：状态管理库、组件库（shadcn/ui 等）、CSS-in-JS、动画库、`clsx` / `tailwind-merge`。
当前阶段的界面复杂度不需要它们；确需引入时先在 PR 中说明理由。

---

## 2. 目录结构

```text
.
├── AGENTS.md                  # 给 AI Agent 的项目规则（必读）
├── README.md                  # 项目说明与上手步骤
├── docs/                      # 协作文档
│   ├── README.md              # 现行文档导航与历史记录查阅
│   ├── assets/                # README 使用的浅 / 深色首页预览
│   ├── design-system.md       # 视觉唯一来源
│   ├── architecture.md        # 本文件
│   ├── database.md            # GreatSQL / Migration / Seed / 运维基线
│   ├── contracts/             # 数据与 API 公共契约
│   └── git-workflow.md        # 分支与 PR 流程
│
├── prisma/
│   ├── schema.prisma          # 公共数据库 Schema
│   ├── migrations/            # 只追加的版本化前向 Migration
│   └── seed.ts                # 幂等基础角色 Seed
├── compose.greatsql.yml       # 固定 GreatSQL 版本的本地环境
│
├── src/
│   ├── app/                   # 路由与页面（Next.js App Router）
│   │   ├── api/v1/            # 薄 Route Handler：解析、授权、调用 Service、包装响应
│   │   ├── layout.tsx         # 根布局：Header / Footer / SiteEffects
│   │   ├── globals.css        # 设计令牌 + 基础层 + 组件层（设计系统的工程落地）
│   │   ├── page.tsx           # /
│   │   ├── about/page.tsx     # /about
│   │   ├── join/page.tsx      # /join
│   │   ├── tools/page.tsx      # /tools
│   │   ├── member/            # 登录后成员页（工作台 / 案例库 / 维修 / 活动 / 通知 / 个人主页）
│   │   ├── admin/             # 管理后台页面（含 loading.tsx 骨架）
│   │   ├── not-found.tsx      # 404
│   │   ├── error.tsx          # 路由级错误边界（正文替换，骨架保留）
│   │   ├── global-error.tsx   # 根布局级兜底（自带 html/body 与全局样式）
│   │   ├── robots.ts          # robots.txt（构建期生成，屏蔽后台/成员/接口）
│   │   ├── sitemap.ts         # sitemap.xml（构建期生成，静态公开页 + 文档条目）
│   │   └── icon.svg           # 站点图标
│   ├── middleware.ts          # 唯一职责：用 `NextRequest.nextUrl` 覆写内部 pathname 头；
│   │                          #   Edge 内不查 Prisma、不发信、不做门禁判定
│   │
│   ├── components/
│   │   ├── layout/            # 全站级骨架组件（Header / Footer / Container /
│   │   │                      #   PageHead / SiteEffects / ThemeSwitcher）
│   │   ├── ui/                # 通用 UI 原语
│   │   ├── home/              # 仅首页使用的区块
│   │   ├── docs/              # 文档相关区块（首页与 /tools 共用）
│   │   ├── join/              # /join 的登记表区块（客户端组件）
│   │   ├── member/            # 成员工作台区块
│   │   ├── repairs/           # 维修列表 / 详情 / 表单
│   │   ├── repair-activities/ # 活动列表 / 详情 / 接待台看板
│   │   ├── cases/             # 成员案例库（/member/cases，只读翻阅已通过记录）
│   │   └── community/         # 审核通知、收藏、案例标记
│   │
│   ├── config/                # 站点配置与页面文案数据
│   │   ├── site.ts            # 站点信息、外链、联系方式、文档仓库、二维码
│   │   ├── navigation.ts      # 导航菜单（新增页面只改这里）
│   │   ├── theme.ts           # 主题注册表与「模式 → 主题」映射
│   │   ├── errors.ts          # 错误页文案（error.tsx / global-error.tsx）
│   │   ├── home.ts            # 首页文案与服务/流程数据
│   │   ├── about.ts           # /about 文案
│   │   ├── join.ts            # /join 文案
│   │   ├── member.ts          # 工作台与个人主页文案
│   │   ├── repairs.ts         # 维修记录文案
│   │   ├── repair-activities.ts # 活动文案、状态/故障类型标签、免责声明版本
│   │   ├── cases.ts           # 案例库文案（筛选、空态、卡片字段）
│   │   └── community.ts       # 审核通知 / 收藏文案
│   │
│   ├── lib/                   # 无 UI 的纯逻辑
│   │   ├── db/                # Prisma client、事务和隔离级别
│   │   ├── api/               # 信封、错误、requestId、分页、限流接口
│   │   ├── auth/              # 权限定义、授权骨架与统一账号门禁判定
│   │   ├── audit/             # 审计写入与脱敏
│   │   └── security/          # 摘要、规范化、凭据工具
│   ├── features/              # 按领域组织 Service / Repository
│   │   ├── recruitment/       # JoinApplication
│   │   ├── invitations/       # InviteCode 与原子兑换
│   │   ├── accounts/          # AccountProvision
│   │   ├── auth/              # 登录、数据库 Session、改密与限流
│   │   ├── email/             # 邮箱挑战 / 限流预算 / 找回授权 / 主动管理 / 门禁状态读取
│   │   │                      #   （issue #146；门禁判定本身在 `lib/auth/account-access.ts`）
│   │   ├── members/           # 成员直建、启停与密码重置
│   │   ├── repairs/           # 维修草稿、审核、查询
│   │   ├── member-dashboard/  # 工作台聚合
│   │   ├── member-profile/    # 个人主页
│   │   ├── skills/            # 技能标签（读取 + 成员自建，issue #68）
│   │   ├── repair-activities/ # 活动、公开报名、接待台（签到 / 落单 / 撤回）
│   │   └── community/         # 收藏、审核通知（评论已退役）
│   ├── types/                 # 公共 Enum / API / Service Contract 唯一事实来源
│   │
│   └── data/
│       └── doc-manifest.json  # 文档仓库清单（由文档仓库构建脚本生成）
│
├── public/
│   ├── fonts/archivo-latin-wdth-subset.woff2   # 品牌可变字体
│   └── handbook/              # 【生成物】站内技术文档，由 pnpm docs:build 产出，已 gitignore
│
├── tools/                     # 构建工具与本地验证脚本（不参与运行时）
│   ├── build-docs.mjs         # 站内文档构建：mdBook 产物 → public/handbook/ + 生成清单
│   ├── docs-source.mjs       # 构建与调色板校验共用的文档源码路径解析
│   ├── check-theme-palette.mjs# 校验官网与文档站的调色板没有漂移
│   ├── inspect.mjs            # 页面诊断与截图（CDP）
│   └── console-probe.mjs      # 收集 console 报错与运行时异常（CDP）
├── tests/                     # 单元、Contract 与真实 GreatSQL 集成测试
│
└── .docs-source/              # 【本地产物】文档仓库检出，docs:build 缺省时自动浅克隆，已 gitignore
```

---

## 3. 各层职责

成员与管理导航共用 `components/layout/ShellHomeLink.tsx` 提供常驻“返回官网”入口，
文案取自 `config/navigation.ts`。桌面入口位于侧栏非滚动账号区，窄屏入口在顶栏直接可见；
同标签跳转 `/`，不改变 Session，也不替代后台品牌及底部标签的工作台目标。

### 3.1 `src/app/` —— 路由与页面

- 页面只做三件事：定义路由、导出 `metadata`、把区块组件按顺序拼起来。
- 页面文件里**不应该**出现大段 JSX 结构、内联样式或业务文案。
- 页面文案来自 `src/config/`，视觉来自 `components/`。
- 全局样式只在 `app/globals.css` 一处，页面不要新建 CSS 文件。
- `app/api/v1/**/route.ts` 只做 HTTP 解析、requestId、授权、调用 Feature Service 和响应包装；
  不在 Route Handler 中直接写 Prisma 查询或跨领域事务。

> 判断标准：如果 `page.tsx` 超过约 120 行，说明有区块该抽成组件了。

### 3.2 `src/components/layout/` —— 全站骨架

放**每个页面都出现**的东西：`Header`、`Footer`、`Container`、`PageHead`、`SiteEffects`。

规则：

- 全站唯一，**不允许在页面里重复实现** Header / Footer。
- 需要新增导航项 → 改 `src/config/navigation.ts`，不要改组件。
- 这些组件的 API 变更属于**破坏性变更**，必须单独 PR 并说明影响范围。

### 3.3 `src/components/ui/` —— 通用 UI 原语

放**跨页面复用、视觉稳定**的基础件：`Button`、`Card`、`Section`、`SectionHead`、`SectionTitle`、`Reveal`、`Readout`、`Icon`、`ServiceList`、`ChannelList`。

规则：

- 只抽真正重复的模式。**不要为了「组件化」把每一行 JSX 都拆成组件。**
- 新增原语前先确认 `components/ui/` 里没有可以复用的。
- 样式写在 `globals.css` 的组件层，组件只负责结构、变体与语义。

### 3.4 `src/components/<页面名>/` —— 页面专属区块

只被某一个页面使用的区块放这里。例如 `home/Hero.tsx` 只服务首页。

规则：

- 归属明确：新页面 → 新建同名目录。
- 如果某个区块被两个页面用到，**提升到 `components/ui/`**，不要跨页面目录互相引用。

### 3.5 `src/config/` —— 全局配置与文案

- 站点信息、外链、联系方式、导航 → `site.ts` / `navigation.ts`
- 页面文案与列表数据 → `home.ts` / `about.ts` / `join.ts`

规则：

- **禁止**把文案与列表数据硬编码散落在组件中。
- 需要社团确认的内容（值班地点、招新时间等）写成显式字段并在页面上标注「待补充」，不要编造。
- 新增页面时同步新建对应配置文件。

### 3.6 `src/lib/` —— 跨领域基础设施

这里放不依赖 React 的共享能力：`db/` 管理 Prisma client 与事务，`api/` 管理响应信封、
错误码、requestId、分页和限流接口，`auth/` 管理授权骨架，`audit/` 管理审计与脱敏，
`security/` 管理摘要、身份规范化和凭据工具。现有 `utils.ts`、`theme.ts`、`docs.ts` 继续保留。

`client/request.ts` 为已接入的浏览器请求提供 15 秒超时、外部取消与错误映射，超时覆盖
响应体读取；`client/latest-request.ts` 隔离组件实例内的请求代次。接待台写操作共用同步锁，
超时或网络 / 响应解析失败后释放锁，并重新读取实时队列和接待历史，不自动重放写请求。
看板读取沿用单飞、失效和退避，恢复轮询复用对账快照。维修列表与公开活动列表取消旧读取、
拒绝迟到结果；后台 `useAdminList` 在刷新期间把追加需求合并排队，完成后按最新页数追加，
切换查询或卸载时清除旧队列。刷新保留已渲染内容，客户端错误码不改变服务端 API 契约。

统一账号门禁（issue #146 任务 6）在 `auth/` 里分四块，依赖方向固定为
`守卫 → 判定 → 状态读取`：

| 模块                   | 职责                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `account-steps.ts`     | 两个步骤页常量 + 「当前页是不是这一步」的纯对应关系（服务端与客户端共用）                                                            |
| `account-access.ts`    | 唯一判定：`decideAccountAccess`（纯函数）与 `resolveAccountAccess`（按当次库状态），外加安全回跳白名单 `safeAccountReturnPath`       |
| `request.ts`           | 业务 API 入口 `authenticateRequest(request, requestId, purpose)`；`purpose` 是**服务端写死**的用途表，请求里没有任何标志可以跳过检查 |
| `page-access.ts`       | 页面 / RSC 侧执行同一判定并 `redirect`；`member-page.ts` / `admin-page.ts` 调用它                                                    |
| `internal-pathname.ts` | 内部 pathname 头名字（Edge 中间件只 import 这个常量）                                                                                |

状态读取放在 `features/email/email-access-state.ts`：只读 `user_identities` 与
`email_exemptions`，不解析 SMTP 配置、不发信、不引用认证 Service —— 否则会形成
`request → 邮箱 Service → request` 的依赖环，也会让门禁被邮件故障左右。判定链上「用于安全
决策的时间」一律在阻塞读取完成之后取得（与返修 F3 同一口径）。`account-access.ts` 不写
`import "server-only"`：它被 tsx 直接跑的测试导入，而该包只在 Next 打包时可见。

规则：这里不放 React 组件，不放 Feature 专属状态机；敏感值不得写入日志或错误响应。

### 3.7 `src/features/` —— 领域能力与事务边界

- Feature Service 承载业务不变量、权限二次校验、幂等和跨表事务。
- Repository 封装领域数据访问，默认查询必须处理 `deletedAt: null`。
- 页面和 Route Handler 不得绕过 Service 直接访问 Prisma。
- 跨领域事务必须显式设计；邀请码兑换和账号发放的原子性约束见数据契约。

后台客户端的 `admin-client.ts` 复用 `lib/auth/client-session.ts` 的会话确认，GET 缓存仅在
已确认且就绪的管理员会话内有效，以用户、Session 和权限 / 门禁状态区分作用域。
缓存最多 100 项、绝对 TTL 15 秒，按 LRU 淘汰，并用单个定时器回收空闲期间的过期对象；
返回副本，避免调用方修改结果污染缓存。写操作前后清空，身份失效还会拒绝在途旧结果。

`client-session.ts` 按需复用最多 15 秒的 `/me` 确认，不增加常驻轮询；与 `SessionMonitor`
的同候选并发检查共用请求，有效期不越过会话或有效豁免期限。无法确认身份时绕过业务缓存，
读取仍由真实业务请求的服务端鉴权决定是否返回数据；写操作等待确认身份后才能发送。
登录、退出、注册、改密、邮箱确认与找回确认通过 `sessionMutationFetch` 在请求前后失效；
新增会话轮换入口也必须接入。
跨标签页通过 `pc-hospital.session-change` 存储标记和 `pc-hospital.session` 消息通道通知，
仅传随机失效标记，不保存身份、凭据或业务数据。前台恢复和浏览器往返缓存恢复会复查；
普通前台复查只失效缓存新鲜度，确认身份 / 权限变化后才拒绝旧会话的在途结果并整页重判，
清除旧页面状态。`/me` 不回写 Cookie，避免迟到检查覆盖登录 / 改密轮换的令牌。
这些措施仅隔离客户端结果，不代替服务端授权。

### 3.8 `src/types/` 与 `docs/contracts/` —— 公共契约

`src/types/contracts.ts` 是公共 Enum 与 TypeScript Contract 的代码事实来源；
`docs/contracts/` 记录给开发者和接口消费者阅读的稳定语义。两者修改必须保持一致。

修改公共契约前先用 `rg` 找出全部消费者。若影响其他模块，必须在同一变更中同步贯通
Schema、前向 Migration、生成客户端、Service、Route、调用方、测试与文档。

### 3.9 `prisma/` —— 数据库版本

- `schema.prisma`：当前完整数据库形状。
- `migrations/`：发布历史，只追加；已经提交或执行的 Migration 不得改写。
- `seed.ts`：幂等基础数据，不写入真实用户或生产凭据。

具体流程见 `docs/database.md`。禁止 `prisma db push` 和绕过 Migration 的手工 DDL。

### 3.10 `src/data/` —— 结构化数据

- `doc-manifest.json`：文档仓库清单，**由文档仓库的构建脚本生成，不要手改**。
- 更新方式：运行 `pnpm docs:build`，从同一份文档源码生成 mdBook 正文并覆盖清单。

### 3.11 `public/` —— 静态资源

- `fonts/`：品牌字体
- `handbook/`：**生成物**，站内技术文档（mdBook 产物），由 `pnpm docs:build` 写入，
  已 gitignore。不要手改里面的任何文件，也不要提交它。
- 其余图片、图标按需新增

规则：

- 图标优先使用 `components/ui/Icon.tsx` 的内联 SVG（24 格 / stroke 2 / round 端点），不要引入图标库。
- 不要往 `public/` 放源码里可以 import 的资源。

### 3.12 `tools/` —— 构建工具与本地验证

放**不参与运行时**的脚本：文档构建、调色板校验、基于 CDP 的本地诊断。

#### 站内技术文档（mdBook）

技术文档的正文维护在独立仓库 `ZAFU-PCHospital-Doc`，在**官网构建期**生成到同域
`public/handbook/`，`/tools` 页只指向站内路径，不再外链 GitHub。

```text
ZAFU-PCHospital-Doc ──► .docs-source/ ──► mdbook build ──► public/handbook/
        （自动浅克隆）      （本地产物）      + 文档仓库主题     （生成物，已 gitignore）
```

- `build-docs.mjs`：唯一入口。缺 `.docs-source/` 时**自动浅克隆**；产出 mdBook 正文
  与 `src/data/doc-manifest.json`。
- 文档仓库 `theme/`：官网同款的 mdBook 主题，由文档的 `book.toml` 配置浅色与默认深色主题。
  官网构建直接使用该配置与资源，只额外注入返回官网入口、Archivo 字体和共享模式引导。
- `docs-source.mjs`：统一选择源码：`DOCS_SOURCE_DIR` → `.docs-source/` → 同级文档仓库。
  都不存在时，构建自动克隆到 `.docs-source/`；调色板校验会提示先检出文档。
- 环境变量：`DOCS_SOURCE_DIR`（指向已有的文档检出）、`MDBOOK_BIN`（mdbook 可执行文件）、
  `DOCS_OFFLINE=1`（禁止联网克隆）、`DOCS_SHA`（覆盖清单里记录的版本号）。

`pnpm build` **已包含** `docs:build`，所以标准构建一定产出完整站点；
只想快速编译官网源码时用 `pnpm build:site`。

#### 调色板一致性

`tools/check-theme-palette.mjs` 校验官网与文档站两份调色板逐值一致，
并校验主题存储键在 `src/lib/theme.ts` 与 `build-docs.mjs` 里相同。
它挂在 `pnpm lint` 后面（也可单独跑 `pnpm check:palette`）——
**改 `globals.css` 的主题层时必须同步改 `ZAFU-PCHospital-Doc/theme/pc-hospital.css` 对应主题块**，
否则 lint 直接失败。

#### 本地诊断

`inspect.mjs` / `console-probe.mjs` 基于 Chrome DevTools Protocol，用法见 `AGENTS.md` 第 8 节。

---

## 4. 数据流

```text
Browser
  ├── public page ──► app/*/page.tsx ──► components/** ──► HTML
  └── /api/v1 ─────► Route Handler ──► Feature Service ──► Repository ──► Prisma ──► GreatSQL
                            │                 │
                            ├── API envelope  ├── authorization / audit
                            └── requestId     └── transaction / idempotency
```

- 配置与数据**只向下流动**：页面读取配置，组件通过 props 接收数据。
- 受保护请求有两条同源的判定链，**服务端每次都按当前库状态重判**（issue #146 任务 6）：
  `page.tsx / layout.tsx → auth/member-page|admin-page → auth/page-access → auth/account-access`
  与 `Route Handler → auth/request.authenticateRequest(purpose) → auth/account-access`；
  两者只读状态、不缓存登录快照，前端标志与请求参数都不参与判定。
  layout 在客户端导航之间不重新求值，因此 `/admin/**` 的**每个 page 也各自**调用
  `requireAdminPage()`（React `cache()` 让同一请求只求值一次，返修 F2）；
  允许停留的步骤页由 `auth/account-steps.ts` 的 `isAccountStepPage()` 一处定义，
  服务端守卫与客户端 `SessionMonitor` 共用（只差邮箱的账号可以停在改密页）。
- 组件**不直接 import** `src/config/` 里的页面文案（`DocList` 这类纯展示组件除外）。
- 公开内容页仍优先静态生成；Phase 2 API 和数据库访问只在 Node.js 服务端执行。
- 浏览器不得持有 `DATABASE_URL`、pepper 或数据库权限，也不得直连 GreatSQL。
- 招募批次由服务端配置决定；QQ / 手机号只作为身份或联系方式，不作为 User 主键。

---

## 5. 样式分层

`src/app/globals.css` 是唯一的样式入口，分四段：

| 段                  | 内容                                          | 谁可以改     |
| ------------------- | --------------------------------------------- | ------------ |
| `:root`             | 主题无关令牌 + 默认主题的语义色（无脚本兜底） | 需要设计确认 |
| 主题层              | `html[data-theme="<id>"]`，一个主题一段       | 需要设计确认 |
| `@theme inline`     | 令牌到 Tailwind 命名空间的映射                | 需要设计确认 |
| `@layer base`       | 重置与全局元素样式                            | 谨慎         |
| `@layer components` | 稳定可复用的视觉模式                          | 常规开发     |

组件里优先使用 **Tailwind 工具类**；复杂且稳定的模式使用**组件类**。
不要写行内 `style`（`--i` 这类 CSS 变量除外）。

### 5.1 主题系统（Theme）

页面结构不参与主题，主题只作用在语义令牌这一层。完整视觉约定见
`docs/design-system.md` 第 9 节，这里只记录「代码放在哪、状态存在哪」。

| 关注点         | 位置                                                                  |
| -------------- | --------------------------------------------------------------------- |
| Theme Registry | `src/config/theme.ts` → `themeRegistry`（主题身份与元数据）           |
| Theme Config   | `src/config/theme.ts` → `siteThemeConfig`（模式 → 主题的映射）        |
| Theme Resolver | `src/config/theme.ts` → `resolveTheme(mode)`                          |
| 主题取值       | `src/app/globals.css` 主题层，选择器 `html[data-theme="<id>"]`        |
| 持久化         | `localStorage`，键 `zafu-pchospital:theme-mode`（`src/lib/theme.ts`） |
| 运行时         | `src/lib/theme.ts`：读写 DOM、订阅、生成引导脚本                      |
| 用户入口       | `src/components/layout/ThemeSwitcher.tsx`，挂在 Header 的索引栏与浮层 |
| HTML 表达      | `<html data-mode="normal\|dark" data-theme="<ThemeId>">`              |

**首次访问的默认值**：本地无保存偏好时跟随系统 `prefers-color-scheme`，
否则落到 `DEFAULT_THEME_MODE`。一旦用户点过切换，就以本地保存的选择为准。

**防闪烁**：`app/layout.tsx` 在 `<body>` 起始处注入一段同步内联脚本，
在首次绘制前把 `data-mode` / `data-theme` / `theme-color` 写好。
脚本内容由 `buildThemeBootstrapScript()` 从主题注册表生成，
**不要在 `layout.tsx` 里硬编码主题名或色值**。

**为什么不用 CSS 媒体查询兜底无脚本场景**：那会把深色主题的色值写两遍
（媒体查询一份、属性选择器一份），造成两个事实来源。当前取舍是：
无脚本时回落到默认主题，并在文档里写明。

**未来管理员后台**只负责改变 `siteThemeConfig` 里
「normal → 哪个 ThemeId / dark → 哪个 ThemeId」的映射，
数据来源由静态配置换成数据库读取即可。页面与组件一行都不用改。

> 本阶段**不实现**后台主题管理：无数据库表、无外观设置页、无主题 CRUD、无用户自定义主题。

---

## 6. 业务扩展边界

账号权限、维修记录、成员工作台、活动、通知、统计与管理后台复用现有领域实现；
新增业务以负责人确认的需求为范围，以现行数据 / HTTP 契约为边界，不按早期里程碑计划重新建设。

扩展时的约定：

- 页面仍按 `app/<route>/page.tsx` + `components/<route>/` + `config/<route>.ts` 组织。
- 新领域放 `src/features/<domain>/`，跨领域能力放 `src/lib/`，公共 Type 放 `src/types/`。
- Route Handler 保持薄层；所有写操作的校验、权限、幂等、事务和审计在 Service 中闭环。
- 修改 Schema、Migration 或公共 Contract 不强制单独评审，但必须先分析全部消费者；若有
  跨模块影响，必须在同一变更中同步实现、调用方、Migration、Contract、测试和文档。
- 不得为未来模块提前添加未经需求确认的字段、状态或页面。

---

## 7. 设计系统的来源

**`docs/design-system.md` 是视觉的唯一来源**（颜色 / 字号 / 间距 / 圆角 / 动效 / 对比度实测），
工程落地在 `src/app/globals.css` 的令牌层与组件层。

早期用于比对的设计基准 Demo（`zafu-pchospital-site/`）已在架构整理中移除：它的设计取值
已逐值固化进上述两处，而它自身不参与构建、不被任何脚本引用。需要新增或修改视觉规则时，
改 `docs/design-system.md` 与 `globals.css`，不要再引入第二份基准。

---

## 8. 常用命令

```bash
pnpm install             # 安装依赖并生成 Prisma Client
pnpm dev                 # 启动开发服务器
pnpm build               # 生产构建（包含 mdBook）
pnpm lint                # ESLint + 主题调色板检查
pnpm test                # 单元与 Contract 测试
pnpm test:db             # 真实 GreatSQL 集成测试
pnpm db:migrate:deploy   # 部署所有待执行 Migration
pnpm db:seed             # 幂等基础角色 Seed
pnpm db:health           # GreatSQL / UTC / 字符集健康检查
```

数据库的启动、权限、迁移、备份和故障处理见 `docs/database.md`。

## 评论退役（issue #198）

所有维修评论、回复、@提及及后台评论管理统一下线。审核消息由 `community/notification-service.ts` 在原审核事务内创建；通知查询与操作只开放通过 / 退回类型。`community` 中的收藏、视图与解析继续复用；`repair_comments` / `comment_mentions` 及历史通知关系保留，接待草稿撤销沿用 #195 的外键清理。旧评论 API 只保留认证 / 同源 / 404 信封，不提供评论读取或写入。
