# Database

> 本文件是 Phase 2 数据库运行、Migration 与发布流程的事实来源。数据语义见
> `docs/contracts/data-contract.md`；历史验收记录通过 Git 历史查阅，入口见 [文档目录](README.md)。

## 1. 固定基线

| 项目               | 固定值                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| 数据库             | GreatSQL `8.0.32-27`（国内镜像 `registry.cn-beijing.aliyuncs.com/greatsql/greatsql:8.0.32-27`） |
| 存储引擎           | InnoDB                                                                                          |
| 字符集 / 排序规则  | `utf8mb4` / `utf8mb4_unicode_ci`                                                                |
| 时区 / 时间精度    | 服务与应用会话均为 UTC；`DATETIME(3)`                                                           |
| ORM                | Prisma `7.10.1` + MariaDB driver adapter `7.10.1`                                               |
| Node.js 数据库驱动 | MariaDB Connector/Node.js `3.5.4`（项目直接依赖与 adapter 使用同一版本）                        |
| 核心 ID            | 应用层 UUID，数据库 `CHAR(36)`                                                                  |

不得擅自更换数据库、ORM、字符集或时区。QQ、手机号、学号不是 User 本体或业务主键；
统一账户主键是 `users.id`。

## 2. 本地启动

Windows 推荐在 WSL 中运行 Docker Engine，使用独立的 `compose.greatsql.wsl.yml`；
配置脚本、首次安装和注意事项见 [Windows 数据库环境配置](database-windows.md)。
`compose.greatsql.yml` 保持既有部署内容，本地 WSL 脚本不使用它。
以下命令保留给使用原文件的环境；Prisma 7.10.1 要求 Node.js `^20.19 || ^22.12 || >=24.0`。

已有旧容器若挂载到 `/var/lib/mysql`，先按 [旧挂载处理](database-windows.md#6-旧环境的数据挂载处理)
备份与迁移，再执行下面的 `up`；直接重建可能丢失容器可写层中的数据。

```powershell
Copy-Item .env.example .env
docker compose -f compose.greatsql.yml up -d --wait
pnpm db:migrate:deploy
pnpm db:seed
pnpm db:health
```

`compose.greatsql.yml` 与 `compose.greatsql.wsl.yml` 都固定端口 `3307:3306` 并把卷挂载到
镜像实际的数据目录 `/data/GreatSQL`（固定镜像的 `@@datadir`）。**任何 compose 的卷目标都必须等于
`@@datadir`**：挂到其它路径（例如旧文件的 `/var/lib/mysql`）会让卷一直为空、数据只存在容器可写层，
重建容器即丢库（2026-12-08 生产事故）。

- 旧环境仍是 `/var/lib/mysql` 挂载：先按 [旧挂载处理](database-windows.md#6-旧环境的数据挂载处理)
  备份与迁移，再重建；直接 `up -d` 会丢容器层数据。
- 重建数据库容器前后必须检查：
  - 重建前：`docker inspect <container> --format '{{range .Mounts}}{{.Destination}}{{end}}'`
    与 `SELECT @@datadir` 一致；确认最近备份 fresh；
  - 重建后：不要只看 `SELECT 1`/health——核对 `information_schema.tables` 表数与
    `users`/`repair_records` 行数，并用登录页/登录 API 做一次真实读写验证。
    示例凭据只允许本地使用；`.env` 不得提交。查看状态：

```powershell
docker compose -f compose.greatsql.yml ps
docker compose -f compose.greatsql.yml logs greatsql
```

停止容器使用 `docker compose -f compose.greatsql.yml stop`。除非明确要丢弃本地全部数据库
数据，不要删除 volume。

## 3. 环境变量与账户

`.env.example` 只包含可提交的名称、格式和占位值。开发、测试、预发布、生产必须使用独立
数据库、凭据、`AUTH_SECRET` 和 pepper。浏览器端不得暴露这些变量。

- `DATABASE_URL`：Prisma CLI 与服务端连接串。
- `AUTH_SECRET`：Session 令牌 HMAC 密钥，至少 32 个随机字节；轮换会使现有登录失效。
- `INVITE_CODE_PEPPER`：邀请码 HMAC pepper；轮换前必须设计兼容方案。
- `PII_AUDIT_PEPPER`：IP、User-Agent 等审计摘要 pepper。
- `RECRUITMENT_CYCLE`：M0 服务端权威招募批次；生命周期产品化见 Issue #23。

生产环境至少分离应用 DML 账户和 Migration 部署账户。应用账户不授予 DDL、用户管理或
全局权限；Migration 账户只在部署窗口使用。连接串通过部署平台 Secret 注入。

## 4. Migration 工作流

```powershell
pnpm db:generate          # Schema 变化后生成客户端
pnpm db:migrate:dev       # 仅本地开发：创建并应用新 Migration
pnpm db:migrate:deploy    # CI / 预发布 / 生产：只应用已有 Migration
pnpm db:seed              # 幂等写入 MEMBER / ADMIN 基础角色
```

禁止 `prisma db push`、手工生产 DDL 和修改已提交或已执行的 Migration。发布前备份并验证恢复；
Migration 失败时停止部署并保留旧应用版本，修复必须新增前向 Migration，不承诺自动回滚
破坏性 DDL。

M0 的升级基线是空库。后续数据库变更除空库部署外，还必须验证“上一版本 Migration + 代表性
数据 → 最新版本”的升级路径，以及重复执行 `pnpm db:migrate:deploy` 无待处理项。

## 5. 公共契约与影响贯通

高冲突文件包括：

- `prisma/schema.prisma` 与 `prisma/migrations/`
- `src/types/contracts.ts`、`src/lib/api/errors.ts`
- `docs/contracts/`、权限枚举、API 信封和跨模块 Service 接口

这些修改不强制单独评审，但提交前必须用 `rg` 找出所有消费者并在 PR 中记录影响范围。
如影响其他模块，必须在同一变更中同步贯通 Schema、前向 Migration、生成客户端、Service、
Route、调用方、Contract、测试与文档；不能留下字段、Enum、错误码或 API 语义不一致。

## 6. 关键事务不变量

- 邀请码允许同一码复用到 `maxUses`；管理员只管理 `activeFrom`、`expiresAt`、`maxUses`。
- `usedCount` 不接受管理输入，只能在兑换事务锁行后原子累计。
- 邀请码兑换把 User、MemberProfile、UserRole、Redemption、Provision、AuditLog 和计数放在
  同一事务中，任一步失败全部回滚。
- AccountProvision 同时以 `idempotencyKey` 和 `(sourceType, sourceId)` 防止重复发放。
- JoinApplication 以服务端招募批次 + 规范化 QQ / 手机号去重，不先创建 User。
- AuthSession 只存令牌摘要；LoginThrottle 只存 QQ + IP 摘要，登录失败窗口由数据库共享。
- 改密、密码重置和成员禁用必须在事务内撤销相关有效 Session。
- 成员资料更新在 Serializable 事务内「读写版本 + 递增版本 + 写审计」，
  乐观锁失败重试至多 3 次；审计与业务行同事务提交或一同回滚。
- 评论已统一退役，历史删除标记保留；收藏与站内通知功能已下线，表与列在阶段一暂保留、阶段二归档后删除。
- 公开内容与展示策略是**单行配置**（`public_content_settings`，主键固定为 `public-content`），
  写入走 upsert 而不是 insert；表里没有行时按契约默认值（全部关闭 + 仅昵称）处理，
  读不到配置**不等于**可以公开。
- 邮箱验证码挑战与重置授权只存摘要（挑战码绑定 userId / 用途 / 邮箱的上下文 HMAC，
  授权令牌独立 HMAC），明文只在签发返回值出现一次。重发会先把旧的
  `PENDING / ACTIVE` 挑战置为 `INVALIDATED`（含目标地址变化）；发送结果回写只在
  挑战仍为 `PENDING` 且未过期时激活它 —— 迟到的 SMTP 结果不会复活被替代的挑战。
- 邮箱限流 / 预算计数全部持久化在 `email_security_counters`：桶键是不可逆摘要，
  计数在行锁事务内「先持久化再返回失败」；发送前的预占（冷却 / 每日 / 预算）在
  同一事务内按固定键序取锁，任一桶超限整笔回滚、不消耗任何额度。
  验证失败计数用独立提交的事务写入，不随调用方事务回滚。

M3 引入 `skills` 与 `user_skills` 两张表（Migration `20260917100000_p2_m3_member_dashboard`）。
技能标签功能已下线，两张表在部署前导出归档到 `/opt/zafu-pchospital-backups/` 后，由前向
Migration `20261224082000_drop_skill_tables` 删除；历史审计记录保留，不再存在技能相关业务表。
该迁移含 `DROP`，部署时需 `--allow-risky-migration`（部署脚本 P4 仍会先做整库备份）；
DROP 不可逆，代码回退到阶段一 `df749cf` 不依赖这两张表，回退到更早版本需按原 Migration
重建表或还原备份。

M4 引入 `repair_comments`、`comment_mentions`、`repair_favorites`、`notifications`
（Migration `20260918120000_p2_m4_community`）。四张表均为 InnoDB、`utf8mb4_unicode_ci`，
外键指向 `member_profiles` / `repair_records` / `repair_comments`，`ON DELETE RESTRICT`，
不含 QQ、手机号或学号。

收藏、站内通知、案例库与典型/疑难标记已整体下线：成员/管理端界面、API、Service、权限、错误码、
审核通知写入与测试已移除（阶段一）。`repair_favorites` / `notifications` 表与
`repair_records.is_difficult` / `is_typical` 列在阶段一暂保留以支持代码回滚，阶段二部署前归档到
`/opt/zafu-pchospital-backups/` 后由前向 Migration 删除。`repair_comments` / `comment_mentions`
继续保留为历史兼容表。旧草稿退役脚本 `retire:repair-drafts` 已随草稿功能移除。

M6 批次 2 引入 `public_content_settings`
（Migration `20260923100000_p2_m6_public_content_settings`）：InnoDB、`utf8mb4_unicode_ci`，
主键 `id CHAR(32)` 本身就是单行约束；`ranking_display_name` 带 CHECK 约束，只允许
`REAL_NAME` / `NICKNAME` / `HIDDEN`；`updated_by_user_id` 指向 `users`，`ON DELETE RESTRICT`，
用于回答「这份对外策略是谁在什么时候改的」。该表**不含**任何成员联系方式，
也不挂 `member_profiles` / `repair_records` 外键 —— 它是全局策略，不属于任何成员或记录。
issue #330 的迁移 `20261102000000_public_ranking_real_name_default` 把列默认值改为
`REAL_NAME`，并把仍为旧默认 `NICKNAME` 的现有行升级为 `REAL_NAME`（`HIDDEN` 不覆盖）；
后台仍保留实名 / 昵称 / 隐藏开关。
M6 批次 2 的其余能力（原评论管理、邀请码列表、审计查询、报名导出）
全部建立在既有表上，没有新增表或列。

活动模块引入 `repair_activities` / `repair_activity_registrations` /
`repair_activity_attendances` 三张表（Migration `20260925100000_repair_activities`）。
此后两次加列都是**可空前向迁移**，都不用默认值伪造历史数据：

- `20260927120000_repair_activity_registration_consent`：报名表加 `consent_version` /
  `consent_accepted_at`（issue #62）。迁移之前的报名没有签署动作，保持 `NULL`。
- `20260928120000_repair_activity_device_model`：报名表与 `repair_records` 各加一列
  `device_model VARCHAR(60) NULL`（issue #68）。报名时选填，接待落单时复制进维修记录；
  历史报名与手工建单没有这个信息。不建外键、不建索引 —— 它只用于展示。
- `20261008000000_repair_record_owner`：`repair_records` 加 `owner_name VARCHAR(40) NULL` 与
  `owner_phone VARCHAR(11) NULL`（issue #79 第 6 项）。接待落单自动带自报名，手工建单由成员
  填写；历史记录不回填，保持 `NULL`（旧数据没有该信息）。不建外键；可见性收口在视图层
  （`ownerPhone` 仅归属人与 `repair:review` 可读），详见 `docs/contracts/data-contract.md`。
- `20261102010000_repair_activity_customer_blacklist`（issue #335）：新增
  `repair_activity_no_show_events`（一个报名最多一条，快照姓名/手机、`state` 与
  `source`，状态 CHECK 限定 `CANDIDATE / CONFIRMED / EXCUSED`）与
  `repair_activity_customer_blocks`（规范化姓名+手机号唯一，封到本学年结束，
  `AUTO / MANUAL`，可人工解除/豁免）。报名表补 `(phone, status, activity_id)` 索引供
  客户同步查询；不改变报名状态机，不关联成员/用户身份。
- `20261016000000_join_application_student_fields`：`join_applications` 加
  `student_id VARCHAR(32) NULL` 与 `class_name VARCHAR(80) NULL`（issue #147），
  字段名与长度和 `member_profiles` 同名列一致。历史报名保持 `NULL`、不批量回填，
  新版应用层保证必填；不建索引与唯一约束，学号也不进入 `user_identities`。
- `20261016120000_password_credential_temporary`：`password_credentials` 加
  `temporary_expires_at DATETIME(3) NULL`、`temporary_consumed_at DATETIME(3) NULL`
  与 `credential_version INT NOT NULL DEFAULT 0`（issue #113）。历史凭据保持
  `NULL` / `0`、不批量回填：是否临时凭据**只由 `temporary_expires_at` 非空判定**，
  历史初始密码（QQ 后六位）不被误认为有过期时间。`credential_version` 用于
  「验密 → 建 Session / 改密」之间的代次复核，每次重置与改密递增；
  不建索引与唯一约束。
- `20261016140000_email_security_infrastructure`：邮箱验证与重置授权基础设施
  （issue #146，任务 3 基础设施）。`user_identities` 加 `active_email_key VARCHAR(80) NULL`
  与唯一索引：只有 `type = 'EMAIL'` 的行能写该键（手写 CHECK 约束保证），值为
  `email:{userId}` —— 「一名用户至多一个有效邮箱」由数据库兜底，软删除时置空释放槽位；
  「一个规范化邮箱全局只归属一个用户」继续由既有 `(type, identifier_normalized)` 唯一保证；
  历史行保持 `NULL`。同批新增三张表，均为 InnoDB、`utf8mb4_unicode_ci`，外键
  `ON DELETE RESTRICT`：`email_challenges`（验证码只存上下文绑定的 HMAC 摘要，不存明文）、
  `email_security_counters`（限流 / 预算计数，桶键不可逆摘要为主键，行锁串行化）、
  `password_reset_authorizations`（重置授权只存令牌摘要，一次性消费）。
  三张表都不含明文验证码、令牌或原始邮箱 / IP。

完整字段与状态语义见 `docs/contracts/data-contract.md`。

## 7. 检查与测试

成员部门（issue #171）迁移 `20261020000000_member_department` 新增成员非空部门
（默认 `REPAIR`）与报名可空录取部门，两列均以 CHECK 限定 `REPAIR / PUBLICITY / OFFICE`。
存量成员归维修部，历史报名保持 NULL；不新增表或权限。后续
`20261023000000_member_department_index` 为成员部门列补索引（issue #210 列级筛选）。
发布需先部署迁移再启用新版应用。

照片上传幂等（issue #324）迁移 `20261101010000_repair_photo_upload_key`：`repair_photos`
加可空 `upload_key VARCHAR(160)` 与 `(repair_record_id, upload_key)` 唯一索引。同一记录内
同一键只落一行，客户端响应丢失后重试同一张照片会返回原行；单文件请求保存原键，批量请求
按 `<key>:<index>` 保存派生键。历史行与不带键的旧客户端保持 `NULL`（唯一索引允许多个
NULL），删除照片时释放键。不新增表、权限或回填。

批量签到顺序（issue #358）迁移 `20261108000000_repair_activity_check_in_order` 为报名记录
增加可空 `check_in_order INTEGER`；历史行保持 `NULL`，撤回时清空。队列读取先按
`checked_in_at`，同一时间再按 `check_in_order` 升序，空值按 `id` 稳定排列。发布需先执行
版本化迁移。

```powershell
pnpm db:health
pnpm test
pnpm test:db
pnpm lint
pnpm build
```

`pnpm test` 默认运行单元与 Contract 测试并跳过真实数据库用例；`pnpm test:db` 必须先将
`DATABASE_URL` 指向库名以 `_test` 结尾的专用测试 GreatSQL，覆盖 Seed 幂等、招募去重、
账号发放幂等、邀请码并发限次和管理员更新边界。上面的 `pnpm test:db` 不能直接沿用
`.env` 中的开发库；Windows 的切库与恢复命令见 [独立测试库](database-windows.md#4-独立测试库)。
也可在指定测试库后用 `$env:RUN_DB_TESTS='1'; pnpm test` 一次运行全部测试。不要并发运行多轮集成测试。

`pnpm db:health` 应确认数据库可达、**产品确为 GreatSQL**、版本严格属于 `8.0.32-27` 基线、InnoDB、
UTC、`utf8mb4` 和排序规则。脚本同时校验 `@@version` 与 `@@version_comment`：GreatSQL 的
`version_comment` 形如 `GreatSQL (GPL), Release 27, Revision ...`，`version` 形如 `8.0.32-27`
（允许其后的 `-` / `+` 构建元数据后缀）。两项必须同时匹配；版本串不能代替产品注释。
本地若用其它 MySQL 兼容实例替代，该命令会**明确失败**，
不要把这类实例记为「GreatSQL 已验证」。

连接串中的 `allowPublicKeyRetrieval` **默认关闭**。仅当 MySQL 8+/9 使用
`caching_sha2_password` 且**未启用 TLS** 时（典型为本机开发），才需要显式追加
`?allowPublicKeyRetrieval=true`；否则非 TLS 首次认证会报
`SQLState 08S01 "RSA public key is not available client side"`，在应用层表现为
`pool timeout: ... active=0 idle=0`，看着像连接池耗尽、实为握手失败。
该开关会让客户端接受服务端下发的 RSA 公钥，开启后存在中间人替换公钥的风险，
因此**生产必须改用 TLS，而不是打开它**。

## 8. 发布、备份与遗留治理

Phase 2 完整部署必须运行 `pnpm build && pnpm start`，浏览器不能直连 GreatSQL。部署顺序为：
备份与恢复点确认 → `pnpm db:migrate:deploy` → 应用发布 → `/api/v1/health` 与关键接口冒烟。

尚未纳入 M0 的治理项：

- [#22 多实例共享限流](https://github.com/ZAFU-PCHospital/zafu-pchospital-web/issues/22)
- [#23 招募批次生命周期](https://github.com/ZAFU-PCHospital/zafu-pchospital-web/issues/23)
- [#24 数据保留、删除与匿名化](https://github.com/ZAFU-PCHospital/zafu-pchospital-web/issues/24)
- [#25 PII 权限、脱敏与导出审计](https://github.com/ZAFU-PCHospital/zafu-pchospital-web/issues/25)

## 9. 数据保留与清理（issue #415）

### 9.1 保留期（合规口径，默认保守，可配置）

保留期常量集中在 `src/lib/db/retention-policy.ts`，可用 `CLEANUP_*` 环境变量覆盖
（正整数天数；非法取值直接报错，不静默回退）。**这些默认值需要负责人确认**：
删除审计 / 会话是不可逆操作，调整口径前先对齐。

| 表                                       | 删除口径                                    | 默认保留   | 环境变量                                                                                   |
| ---------------------------------------- | ------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------ |
| `auth_sessions`                          | `expires_at` 已过宽限期（过期即失效）       | 7 天       | `CLEANUP_AUTH_SESSION_GRACE_DAYS`                                                          |
| `login_throttles`                        | `updated_at` 超期且不再阻断（条件复检）     | 7 天       | `CLEANUP_LOGIN_THROTTLE_RETENTION_DAYS`                                                    |
| `audit_logs`                             | `created_at` 超过保留期                     | 180 天     | `CLEANUP_AUDIT_LOG_RETENTION_DAYS`                                                         |
| `notifications`                          | 已读超期 / 软删超期（两分支）               | 90 / 30 天 | `CLEANUP_NOTIFICATION_READ_RETENTION_DAYS` / `CLEANUP_NOTIFICATION_DELETED_RETENTION_DAYS` |
| `bot_operations`                         | `created_at` 超过保留期                     | 90 天      | `CLEANUP_BOT_OPERATION_RETENTION_DAYS`                                                     |
| 邮箱安全数据（挑战 / 重置授权 / 计数桶） | 复用既有 email:cleanup 服务，不重复删除口径 | 7 天       | （沿用 `EMAIL_SECURITY_RETENTION_MS`）                                                     |

- 只按时间与状态删除，禁止按模糊条件批量删；`login_throttles` 行可能被新登录失败
  续用（upsert 刷新 `updated_at` / `blocked_until`），删除条件复检同一有效性，
  与邮箱计数桶同口径。
- 不改审计写入语义、不删未到期记录；过期判定在读取时独立生效，清理失败不影响
  任何安全有效期。

### 9.2 清理 CLI

```bash
pnpm db:cleanup                 # dry-run：只统计候选行数，不删除
pnpm db:cleanup --batch=500     # 自定义单批上限（1..1000，默认 1000）
pnpm db:cleanup --apply         # 真实删除（先备份 + 先跑一周 dry-run）
```

所有表都按「先按索引取 id、再按 id 分批 DELETE」执行，单批 ≤1000，循环到没有候选；
幂等、可重试，失败重跑即可。连续跑两轮第二轮应输出 0 行。

### 9.3 systemd timer（低峰自动清理）

仓库模板：`tools/deploy/systemd/zafu-db-cleanup.service/.timer`（每天 04:30，
`Nice=10`、`IOSchedulingClass=idle`、`MemoryMax=256M`，失败走
`OnFailure=zafu-alert@%n.service`）。安装：

```bash
cd /opt/zafu-pchospital-web
install -m 644 tools/deploy/systemd/zafu-db-cleanup.service /etc/systemd/system/
install -m 644 tools/deploy/systemd/zafu-db-cleanup.timer   /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now zafu-db-cleanup.timer
```

**先 dry-run 一周再开删除**（单元默认就是 dry-run）：

1. 观察一周 `journalctl -u zafu-db-cleanup` 的候选数稳定、`du` / 各表行数不再增长；
2. 备份先行：首次切换前确认当天备份可用（部署脚本 P4）；
3. 把 `ExecStart` 从 `--batch=1000` 改为 `--apply --batch=1000`，`daemon-reload`；
4. 回滚：改回 dry-run 或 `systemctl disable --now zafu-db-cleanup.timer`。
   生产 timer 是否启用、何时切换删除由维护者决定，仓库不自动 enable。

### 9.4 保留与列表索引（Migration `20261208045743_retention_indexes`）

前向迁移只加索引，每条 ALTER 只做一件事，全部 `ALGORITHM=INPLACE LOCK=NONE`；
已在独立 `_test` GreatSQL 库验证空库、基线升级、重复 `migrate deploy` 三态。
EXPLAIN 前后对比（代表性数据：audit_logs 6000 / tool_sites 2000 /
repair_activities 1000 / login_throttles 800 / notifications 1200）：

| 索引                                                     | 服务查询                                                  | 前 → 后                                                  |
| -------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------- |
| `audit_logs(created_at, id)`                             | 后台审计列表默认 `created_at DESC, id DESC`（含时间过滤） | `ALL + Using filesort` → `Backward index scan` / `range` |
| `login_throttles(updated_at)`                            | 节流保留清理候选与失效节流清理                            | `ALL + Using where` → `range`                            |
| `notifications(read_at)` / `(deleted_at)`                | 通知已读超期 / 软删超期候选                               | 全表扫 / 整索引扫 → `range`                              |
| `repair_activities(deleted_at, activity_at, created_at)` | 活动管理端列表（时间倒序）                                | `ref + Using filesort` → `ref` 无 filesort               |
| `tool_sites(deleted_at, is_active, sort_order, name)`    | 工具站点列表（过滤 + 排序）                               | `ALL + Using where; Using filesort` → `ref`              |

这些表当前都很小，索引用于「增长后」的列表与保留清理；新索引增加写放大，
收益以 EXPLAIN 为准，不再为其它列追加索引。

## 邮箱协助与临时豁免（任务 4）

`20261016150000_email_binding_support` 追加 email_assistances / email_exemptions；仅新增表与 userId / 有效性索引、User RESTRICT 外键，不触碰历史身份 / 凭据 / 验证时间，不需要回填。字段与事务见 [数据契约](contracts/data-contract.md#邮箱管理状态refs-146--refs-113)。部署沿用版本化 migrate deploy；运行时不需要调度系统。绑定成功原子作废既有豁免；单独管理豁免不改任何 Session、密码或邮箱，且不依赖 SMTP。本阶段不接全员邮箱门禁。

## 评论退役与历史兼容（issue #198）

评论 / 回复 / 提及及后台管理已下线；站内通知与收藏功能也已下线，不再提供通知查询 / 已读 / 删除或收藏读写入口。历史 `notifications` 表在阶段一暂保留，阶段二归档后删除；历史评论行继续保留。

阶段一不修改 Schema / Migration，不清理历史数据。`repair_comments`、`comment_mentions` 及 RESTRICT 关联继续存在；旧评论 API 仍只返回认证 / 同源 / 404 信封。历史评论审计照常可读。生产历史软删除 `DRAFT` 行在阶段二归档后统一清理。

---

## 生产内存预算（1.6GB 主机，issue #412）

> 适用于 pczafu.cn 的单机生产环境：1613MB RAM + 2G swap，Next（`next start`）与
> GreatSQL 容器同机，服务器上不构建。2026-12-08 实测：系统 used 1322MB / available 290MB，
> Next RSS 460MB（MemoryPeak 553MB，Node 默认 heap 上限 831MB），MySQL 容器 343MB。

### 目标

| 组件         | 现状                       | 目标                        |
| ------------ | -------------------------- | --------------------------- |
| MySQL 容器   | 343MB                      | ≤220–260MB                  |
| Next 进程    | 460MB / 峰值 553MB，无上限 | 硬上限 ≤850MB（heap 640MB） |
| 系统可用内存 | 290MB                      | ≥400MB                      |

### MySQL 参数（容器 `command`）

当前生产已设置 `--performance-schema=OFF --max-connections=100 --innodb-buffer-pool-size=256M`。
在现有参数基础上调整（`/opt/zafu-pchospital-db` 的 compose，不在本仓库）：

```text
--innodb-buffer-pool-size=128M     # 库仅 16MB，128M 有 8 倍余量
--innodb-log-buffer-size=16M
--max-connections=64               # 应用连接池只有 10
--thread-cache-size=32
--tmp-table-size=16M
--max-heap-table-size=16M
--sort-buffer-size=1M
--join-buffer-size=1M
--read-buffer-size=1M
--read-rnd-buffer-size=1M
--slow-query-log=1 --long-query-time=0.2
# 保持 --performance-schema=OFF（内存大项，生产不需要在线诊断时不要开启）
```

容器资源限制（compose）：

```yaml
services:
  greatsql:
    mem_limit: 640m
    memswap_limit: 768m
    oom_score_adj: -500 # 保护数据库，让 Node 先被 OOM
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
```

应用：

```bash
# 维护窗口：先确认备份（部署脚本 P4 已有），再 recreate 容器（10–30s 停机）
cd /opt/zafu-pchospital-db
docker compose up -d            # 或实际使用的 compose 文件名
docker stats --no-stream        # 复核 RSS
docker exec zafu-pchospital-db-greatsql-1 mysql -uroot -p"$GREATSQL_ROOT_PASSWORD" \
  -e "SELECT @@innodb_buffer_pool_size, @@max_connections, @@performance_schema;"
```

回滚：恢复原 compose/命令后 `docker compose up -d`；不涉及数据迁移。

### Node 内存上限（systemd drop-in）

安装 `tools/deploy/systemd/zafu-pchospital-web.service.d/10-memory.conf` 到
`/etc/systemd/system/zafu-pchospital-web.service.d/`，`daemon-reload` 后重启。
验证：`systemctl show zafu-pchospital-web -p MemoryCurrent,MemoryPeak,MemoryMax`。

### 验证清单

1. `pnpm db:health` 输出新增的 `memory` / `warnings`，确认参数与目标一致；
2. `free -m` 可用内存 ≥400MB；
3. 并发 10 × 20s 首页/成员页基准吞吐较改前下降 ≤10%；
4. 人为先后执行 Excel 导出、照片上传、备份，观察 `dmesg | grep -i oom` 为空、系统不 swap 到卡死；
5. 回滚演练：删除 drop-in / 恢复 compose 参数，服务恢复且业务无影响。

> 注意：`--max-old-space-size` 只限 V8 old space，`sharp` 解码、Buffer 等 native 内存另算，
> 因此 `MemoryMax` 要比 heap 上限留约 200MB 余量；`OOMScoreAdjust=300` 让内核优先杀 Node 而非 MySQL。
