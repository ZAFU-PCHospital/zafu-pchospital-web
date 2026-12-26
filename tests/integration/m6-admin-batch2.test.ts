import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import {
  PUBLIC_CONTENT_SETTINGS_DEFAULTS,
  PUBLIC_CONTENT_SETTINGS_ID,
  publicContentSettingsService,
} from "../../src/features/admin/public-content-settings-service";
import { auditLogService } from "../../src/features/admin/audit-log-service";
import { getSchoolCalendarStatus } from "../../src/features/school-calendar/school-calendar-service";
import { joinApplicationExportService } from "../../src/features/admin/join-application-export-service";
import { inviteCodeService } from "../../src/features/invitations/invite-code-service";
import { memberService } from "../../src/features/members/member-service";
import { joinApplicationService } from "../../src/features/recruitment/join-application-service";
import { repairCategoryService } from "../../src/features/repairs/repair-category-service";
import { AppError, type ApiErrorCode } from "../../src/lib/api/errors";
import { authService } from "../../src/features/auth/auth-service";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import type { AuthorizedActor } from "../../src/types/contracts";
import { integrationTestsEnabled } from "./db-guard";

/* 集成测试的统一闸门：指向非测试库时**在加载阶段就抛错**（`db-guard.ts` 里写了两次
   实际事故）。未开启时返回 false，各文件照常走 test.skip。 */
const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;

/**
 * M6 批次 2 集成测试（真实 GreatSQL）。
 *
 * 独立 UUID 段 `e7000000-…`、realName 前缀 `"M6-B "`、分类 code 前缀 `M6B_`：
 * 清理一律按这几者限定，**绝不触碰库里已有的真实开发数据**
 * （例如开发者自己 bootstrap 的管理员与它写下的审计记录）。
 *
 * 与 `m6-admin.test.ts` 的前缀刻意区分：那边的清理条件是 `realName startsWith "M6 "`，
 * 含空格，不会命中这里的 `"M6-B …"`。
 */
const ADMIN_USER_ID = "e7000000-0000-4000-8000-000000000001";
const ADMIN_PROFILE_ID = "e7000000-0000-4000-8000-000000000002";
const CATEGORY_ID = "e7000000-0000-4000-8000-000000000003";
const CATEGORY_CODE = "M6B_TEST";

const ADMIN_ACTOR: AuthorizedActor = {
  actorType: "USER",
  userId: ADMIN_USER_ID,
  userStatus: "ACTIVE",
  permissions: permissionsForRoles(["ADMIN"]),
  requestId: "req_m6b_integration_admin",
};

function memberActor(userId: string): AuthorizedActor {
  return {
    actorType: "USER",
    userId,
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(["MEMBER"]),
    requestId: "req_m6b_integration_member",
  };
}

/** 备份：公开统计设置是**全局单行**，测试必须原样还回去（连值一起）。 */
let settingsBackup: Awaited<ReturnType<typeof readSettingsRow>> = null;

async function readSettingsRow() {
  return getDb().publicContentSetting.findUnique({ where: { id: PUBLIC_CONTENT_SETTINGS_ID } });
}

async function testUserIds(): Promise<string[]> {
  const profiles = await getDb().memberProfile.findMany({
    where: { realName: { startsWith: "M6-B " } },
    select: { userId: true },
  });
  return [...new Set([ADMIN_USER_ID, ...profiles.map((row) => row.userId)])];
}

async function prepareFixtures(): Promise<void> {
  const db = getDb();
  const userIds = await testUserIds();
  const profiles = await db.memberProfile.findMany({
    where: { OR: [{ realName: { startsWith: "M6-B " } }, { id: ADMIN_PROFILE_ID }] },
    select: { id: true },
  });
  const profileIds = profiles.map((row) => row.id).concat(ADMIN_PROFILE_ID);
  const records = { memberProfileId: { in: profileIds } };

  // 审计日志对 User 是 Restrict 外键，必须先于用户删除。
  await db.auditLog.deleteMany({
    where: {
      OR: [{ actorUserId: { in: userIds } }, { targetId: { in: [...userIds, ...profileIds] } }],
    },
  });
  await db.repairComment.updateMany({
    where: { record: records },
    data: { parentCommentId: null },
  });
  await db.commentMention.deleteMany({ where: { comment: { record: records } } });
  await db.repairComment.deleteMany({ where: { record: records } });
  await db.repairTimelineEvent.deleteMany({ where: { record: records } });
  await db.repairReview.deleteMany({ where: { record: records } });
  await db.repairPhoto.deleteMany({ where: { record: records } });
  // 参与行先于记录删除：本文件的记录走 `repairService` 创建，带参与行。
  await db.repairRecordParticipant.deleteMany({ where: { record: records } });
  await db.repairRecord.deleteMany({ where: records });
  await db.accountProvision.deleteMany({
    where: { OR: [{ userId: { in: userIds } }, { memberProfileId: { in: profileIds } }] },
  });
  await db.inviteCodeRedemption.deleteMany({ where: { userId: { in: userIds } } });
  // 只删本次测试创建者写下的邀请码（`displayPrefix` 无法反查，创建者可以）。
  await db.inviteCode.deleteMany({ where: { createdByUserId: ADMIN_USER_ID } });
  await db.joinApplicationReview.deleteMany({
    where: { application: { realName: { startsWith: "M6-B " } } },
  });
  await db.joinApplication.deleteMany({ where: { realName: { startsWith: "M6-B " } } });
  // 分类的 `created_by` 是指向 User 的 Restrict 外键，
  // 必须在 `user.deleteMany()` **之前**清掉，否则报
  // `Foreign key constraint violated on the fields: (created_by)`。
  await db.repairCategory.deleteMany({
    where: { OR: [{ code: CATEGORY_CODE }, { createdBy: { in: userIds } }] },
  });
  await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
  await db.passwordCredential.deleteMany({ where: { userId: { in: userIds } } });
  await db.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await db.userIdentity.deleteMany({ where: { userId: { in: userIds } } });
  await db.memberProfile.deleteMany({ where: { id: { in: profileIds } } });
  // 公开统计设置是**全局单行**，不随测试清空重建；它记着「谁最后改的」，
  // 那个外键（Restrict）会挡住本测试账号的删除。只解引用本测试拥有的用户。
  await db.publicContentSetting.updateMany({
    where: { updatedByUserId: { in: userIds } },
    data: { updatedByUserId: null },
  });
  await db.user.deleteMany({ where: { id: { in: userIds } } });

  const now = new Date();
  await db.user.create({
    data: {
      id: ADMIN_USER_ID,
      status: "ACTIVE",
      displayName: "M6B Admin",
      createdAt: now,
      updatedAt: now,
    },
  });
  // 管理员**刻意不建成员档案**：批次 2 要打通的场景。
  await db.repairCategory.create({
    data: {
      id: CATEGORY_ID,
      code: CATEGORY_CODE,
      name: "M6B 测试分类",
      sortOrder: 1,
      createdAt: now,
    },
  });
}

before(async () => {
  if (!enabled) return;
  process.env.UPLOAD_PATH = `${process.env.UPLOAD_PATH ?? "./storage/uploads"}`;
  settingsBackup = await readSettingsRow();
  await prepareFixtures();
});
beforeEach(async () => {
  if (!enabled) return;
  await prepareFixtures();
});
after(async () => {
  if (!enabled) return;
  const db = getDb();
  // 单行配置表原样还原：测试可以通过它，但不能把开发环境的策略改掉。
  await db.publicContentSetting.deleteMany({ where: { id: PUBLIC_CONTENT_SETTINGS_ID } });
  if (settingsBackup) {
    // 逐字段回填而不展开整行：`updatedAt` 在 schema 里是 `@updatedAt`，由客户端托管，
    // 不能原样回填（展开会把用不到的 `updatedAt` 带进一个多余的变量）。
    await db.publicContentSetting.create({
      data: {
        id: settingsBackup.id,
        publicRepairStatsEnabled: settingsBackup.publicRepairStatsEnabled,
        publicRepairStatsDetailEnabled: settingsBackup.publicRepairStatsDetailEnabled,
        publicRankingsEnabled: settingsBackup.publicRankingsEnabled,
        rankingDisplayName: settingsBackup.rankingDisplayName,
        semesterStartDate: settingsBackup.semesterStartDate,
        updatedByUserId: settingsBackup.updatedByUserId,
        createdAt: settingsBackup.createdAt,
        updatedAt: new Date(),
      },
    });
  }
  await disconnectDb();
});

/* --------------------------------------------------------------- 权限边界 */

dbTest("批次 2 的管理端 Service 对普通成员一律 FORBIDDEN", async () => {
  const owner = await createMember("权限");
  const member = owner.actor;
  const cases: Array<[string, () => Promise<unknown>]> = [
    ["member.move", () => memberService.move(["any"], null, member)],
    ["invite.list", () => inviteCodeService.list({ page: 1, pageSize: 20 }, member)],
    ["audit.list", () => auditLogService.list({ page: 1, pageSize: 20 }, member)],
    ["audit.listActions", () => auditLogService.listActions(member)],
    ["settings.get", () => publicContentSettingsService.get(member)],
    [
      "settings.update",
      () => publicContentSettingsService.update({ ...PUBLIC_CONTENT_SETTINGS_DEFAULTS }, member),
    ],
    ["application.export", () => joinApplicationExportService.export({}, "CSV", member)],
  ];
  for (const [label, run] of cases) {
    await assert.rejects(run, (error) => hasCode(error, "FORBIDDEN"), `${label} 未拒绝普通成员`);
  }
});

/* ------------------------------------------------------------------- 分类 */

dbTest("故障分类：拖动排序一次移动并保持序号稠密", async () => {
  const rows = await repairCategoryService.listAll(ADMIN_ACTOR);
  assert.ok(rows.length >= 2, "拖动排序需要至少 2 个分类");
  const [first, second] = rows;

  await repairCategoryService.move(second.id, first.id, ADMIN_ACTOR);
  const moved = await repairCategoryService.listAll(ADMIN_ACTOR);
  assert.equal(moved[0].id, second.id, "拖动后第二项应当排到第一位");
  assert.deepEqual(
    moved.map((row) => row.sortOrder),
    moved.map((_, index) => index),
  );

  await assert.rejects(
    () => repairCategoryService.move("e7000000-0000-4000-8000-0000000000fe", null, ADMIN_ACTOR),
    (error) => hasCode(error, "RESOURCE_NOT_FOUND"),
  );
});

dbTest("成员列表：拖动排序写库、序号稠密、落点没变则幂等且不留审计", async () => {
  /* 成员顺序是**全局**的（列表、筛选、分页都用同一份顺序），所以这里断言的是
     「相对位置」与「整份序号稠密」，不去假设测试库里到底有多少人。 */
  const [a, b, c] = [
    await createMember("顺序甲"),
    await createMember("顺序乙"),
    await createMember("顺序丙"),
  ];
  const order = async () => {
    const page = await memberService.list({ page: 1, pageSize: 200 }, ADMIN_ACTOR);
    return page.items.map((row) => row.id);
  };

  // 1) 拖到落点项之前（可能跨越好几行）
  await memberService.move([a.member.id], b.member.id, ADMIN_ACTOR);
  const afterFirst = await order();
  assert.equal(
    afterFirst.indexOf(a.member.id),
    afterFirst.indexOf(b.member.id) - 1,
    "拖动后应当紧跟在落点成员之前",
  );

  // 2) 序号必须稠密（0..n-1）：新建成员默认 sortOrder 是 0，与已有行重复，
  //    只交换两行序号的话下一次拖动就会「看起来没反应」。
  const dense = await getDb().memberProfile.findMany({
    where: { deletedAt: null },
    select: { sortOrder: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  assert.deepEqual(
    dense.map((row) => row.sortOrder),
    dense.map((_, index) => index),
    "拖动排序必须把整份序号写成 0..n-1",
  );

  // 3) 拖到末尾：`beforeId` 为 null
  await memberService.move([a.member.id], null, ADMIN_ACTOR);
  assert.equal((await order()).at(-1), a.member.id, "beforeId 为 null 表示拖到末尾");

  // 4) 落点与原位相同 → 幂等成功，且不写审计（拖着经过同一格松手不该留痕）
  const auditBefore = await auditLogService.list(
    { page: 1, pageSize: 50, action: "member.moved" },
    ADMIN_ACTOR,
  );
  const beforeIdempotent = await order();
  await memberService.move([a.member.id], null, ADMIN_ACTOR);
  assert.deepEqual(await order(), beforeIdempotent, "幂等拖动不该改变顺序");
  const auditAfter = await auditLogService.list(
    { page: 1, pageSize: 50, action: "member.moved" },
    ADMIN_ACTOR,
  );
  assert.equal(auditAfter.items.length, auditBefore.items.length, "幂等拖动不应新增审计");

  // 5) 再从末尾往回拖，落在另一位成员之前
  await memberService.move([a.member.id], c.member.id, ADMIN_ACTOR);
  const afterThird = await order();
  assert.equal(
    afterThird.indexOf(a.member.id),
    afterThird.indexOf(c.member.id) - 1,
    "从末尾往回拖也要精确落在落点成员之前",
  );

  // 5b) 勾选多行后一起拖：整块移动，块内先后不变
  const before = await order();
  const blockIds = before.slice(2, 5); // 取连续三行当选中集合
  const anchorId = before[7];
  await memberService.move(blockIds, anchorId, ADMIN_ACTOR);
  const afterBlock = await order();
  assert.deepEqual(
    afterBlock.slice(afterBlock.indexOf(anchorId) - 3, afterBlock.indexOf(anchorId)),
    blockIds,
    "三行应当按原有先后整体插到落点之前",
  );
  // 同一落点再来一次：幂等，不写审计
  const auditBeforeBlock = await auditLogService.list(
    { page: 1, pageSize: 50, action: "member.moved" },
    ADMIN_ACTOR,
  );
  const movedAgain = await memberService.move(blockIds, anchorId, ADMIN_ACTOR);
  assert.equal(movedAgain, false, "落点没变时应返回 false（界面据此不提示）");
  assert.deepEqual(await order(), afterBlock, "幂等拖动不该改变顺序");
  assert.equal(
    (await auditLogService.list({ page: 1, pageSize: 50, action: "member.moved" }, ADMIN_ACTOR))
      .items.length,
    auditBeforeBlock.items.length,
    "幂等拖动不应新增审计",
  );

  // 6) 落点 id 不在列表里 / 被拖的成员不存在 → 404（与分类同一个错误码）
  await assert.rejects(
    () => memberService.move([a.member.id], "e7000000-0000-4000-8000-0000000000fd", ADMIN_ACTOR),
    (error) => hasCode(error, "RESOURCE_NOT_FOUND"),
  );
  await assert.rejects(
    () => memberService.move(["e7000000-0000-4000-8000-0000000000fc"], null, ADMIN_ACTOR),
    (error) => hasCode(error, "RESOURCE_NOT_FOUND"),
  );
});

dbTest("密码长度边界：6 位可以通过，5 位被拒（策略前后端同一份）", async () => {
  /* 密码长度与统一策略保持一致。 */
  const code = await inviteCodeService.create({ maxUses: 1, boundQq: "812345699" }, ADMIN_ACTOR);

  await assert.rejects(
    () =>
      inviteCodeService.redeem(
        {
          code: code.plainCode,
          idempotencyKey: randomUUID(),
          realName: "M6-B 短口令",
          qq: "812345699",
          phone: "13900000699",
          studentId: "20230101",
          className: "计算机 231",
          password: "12345",
        },
        { requestId: "req_m6b_short_password" },
      ),
    (error) => hasCode(error, "VALIDATION_FAILED"),
    "5 位口令应当被服务端拒绝",
  );

  const accepted = await inviteCodeService.redeem(
    {
      code: code.plainCode,
      idempotencyKey: randomUUID(),
      realName: "M6-B 短口令",
      qq: "812345699",
      phone: "13900000699",
      studentId: "20230101",
      className: "计算机 231",
      password: "123456",
    },
    { requestId: "req_m6b_short_password_ok" },
  );
  assert.ok(accepted.memberProfileId.length > 0, "6 位口令应当兑换成功");

  // 6 位口令真的能登录（哈希与校验两侧都不再自带更严的下限）
  const login = await authService.login(
    { qq: "812345699", password: "123456" },
    { requestId: "req_m6b_short_password_login", ipAddress: "127.0.0.99" },
  );
  assert.ok(login.token.length > 0, "短口令账号应当能登录");
});

/* --------------------------------------------------------------- 邀请码 */

dbTest("邀请码列表：分页、生效状态筛选（含派生的已用尽）", async () => {
  const now = Date.now();
  const active = await inviteCodeService.create({ maxUses: 5, boundQq: "812345678" }, ADMIN_ACTOR);
  const notStarted = await inviteCodeService.create(
    {
      maxUses: 5,
      activeFrom: new Date(now + 86_400_000).toISOString(),
      boundQq: "812345679",
    },
    ADMIN_ACTOR,
  );
  const expired = await inviteCodeService.create(
    {
      maxUses: 5,
      activeFrom: new Date(now - 172_800_000).toISOString(),
      expiresAt: new Date(now - 3_600_000).toISOString(),
      boundQq: "812345680",
    },
    ADMIN_ACTOR,
  );
  const exhausted = await inviteCodeService.create(
    { maxUses: 1, boundQq: "812345681" },
    ADMIN_ACTOR,
  );
  await inviteCodeService.redeem(
    {
      code: exhausted.plainCode,
      idempotencyKey: randomUUID(),
      realName: "M6-B 兑换",
      qq: "812345681",
      phone: "13900000681",
      studentId: "20230102",
      className: "计算机 232",
      password: "m6b-integration-password",
    },
    { requestId: "req_m6b_redeem" },
  );

  // 绑定 QQ 是**精确匹配**检索（与报名列表同一约定），因此每条码用各自的完整 QQ 定位，
  // 断言「该状态查得到它」+「其它状态查不到它」两件事。
  const find = async (status: Parameters<typeof inviteCodeService.list>[0]["status"], qq: string) =>
    (
      await inviteCodeService.list({ page: 1, pageSize: 50, status, query: qq }, ADMIN_ACTOR)
    ).items.map((row) => row.id);

  assert.deepEqual(await find("ACTIVE", "812345678"), [active.id]);
  assert.deepEqual(await find("NOT_STARTED", "812345679"), [notStarted.id]);
  assert.deepEqual(await find("EXPIRED", "812345680"), [expired.id]);
  assert.deepEqual(await find("EXHAUSTED", "812345681"), [exhausted.id]);
  // 跨状态必须是互斥的：未生效的码不属于 ACTIVE，用尽的码不属于 ACTIVE。
  assert.deepEqual(await find("ACTIVE", "812345679"), []);
  assert.deepEqual(await find("ACTIVE", "812345681"), []);
  assert.deepEqual(await find("EXPIRED", "812345678"), []);
  assert.deepEqual(await find("REVOKED", "812345678"), []);

  // 撤销后从 ACTIVE 移到 REVOKED。
  await inviteCodeService.revoke(active.id, ADMIN_ACTOR);
  assert.deepEqual(await find("ACTIVE", "812345678"), []);
  assert.deepEqual(await find("REVOKED", "812345678"), [active.id]);

  // 绑定信息脱敏。
  const revoked = (await find("REVOKED", "812345678")).length === 1;
  assert.ok(revoked);
  const listed = (
    await inviteCodeService.list({ page: 1, pageSize: 50, query: "812345678" }, ADMIN_ACTOR)
  ).items[0];
  assert.equal(listed.boundQqMasked, "81*****78");
  assert.ok(listed.createdAt);
  assert.ok(listed.revokedAt);

  // 分页元数据：不依赖「库里只有本测试的码」这个前提。
  const page = await inviteCodeService.list({ page: 1, pageSize: 2 }, ADMIN_ACTOR);
  assert.equal(page.items.length, 2);
  assert.ok(page.pagination.total >= 4);
  assert.equal(page.pagination.page, 1);
  assert.equal(page.pagination.pageSize, 2);
  assert.equal(page.pagination.totalPages, Math.ceil(page.pagination.total / 2));
});

/* ------------------------------------------------------------------- 审计 */

dbTest("审计查询：按动作筛选、动作清单、日期边界按上海自然日", async () => {
  await inviteCodeService.create({ maxUses: 1, boundQq: "812345600" }, ADMIN_ACTOR);

  const byAction = await auditLogService.list(
    { page: 1, pageSize: 20, action: "invite.code.created" },
    ADMIN_ACTOR,
  );
  assert.ok(byAction.items.length >= 1);
  assert.ok(byAction.items.every((row) => row.action === "invite.code.created"));
  assert.ok(byAction.items.every((row) => row.result === "SUCCESS"));
  const mine = byAction.items.find((row) => row.actorUserId === ADMIN_USER_ID);
  assert.ok(mine);
  // 没有成员档案的管理员回退到账号展示名，而不是空字符串。
  assert.equal(mine.actorName, "M6B Admin");

  const options = await auditLogService.listActions(ADMIN_ACTOR);
  assert.ok(options.every((row) => row.count > 0));
  assert.deepEqual(
    options.map((row) => row.count),
    [...options.map((row) => row.count)].sort((a, b) => b - a),
  );

  // 今天（上海自然日）必须能查到刚写下的记录：结束日包含全天。
  const today = shanghaiToday();
  const inRange = await auditLogService.list(
    { page: 1, pageSize: 20, action: "invite.code.created", createdFrom: today, createdTo: today },
    ADMIN_ACTOR,
  );
  assert.ok(inRange.items.length >= 1, "同一天起止必须命中当天记录");

  const before = shanghaiToday(-1);
  const noneInRange = await auditLogService.list(
    {
      page: 1,
      pageSize: 20,
      action: "invite.code.created",
      createdFrom: before,
      createdTo: before,
    },
    ADMIN_ACTOR,
  );
  assert.equal(noneInRange.items.length, 0);

  await assert.rejects(
    () =>
      auditLogService.list(
        { page: 1, pageSize: 20, createdFrom: "2026-09-22", createdTo: "2026-09-21" },
        ADMIN_ACTOR,
      ),
    (error) => hasCode(error, "VALIDATION_FAILED"),
  );
});

function shanghaiToday(offsetDays = 0): string {
  return new Date(Date.now() + 8 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/* --------------------------------------------------------------- 公开设置 */

dbTest("公开统计设置：默认全关且展示实名、单行 upsert、辅助数据跟随主开关、审计", async () => {
  await getDb().publicContentSetting.deleteMany({ where: { id: PUBLIC_CONTENT_SETTINGS_ID } });
  const initial = await publicContentSettingsService.get(ADMIN_ACTOR);
  assert.deepEqual(
    {
      publicRepairStatsEnabled: initial.publicRepairStatsEnabled,
      publicRepairStatsDetailEnabled: initial.publicRepairStatsDetailEnabled,
      publicRankingsEnabled: initial.publicRankingsEnabled,
      rankingDisplayName: initial.rankingDisplayName,
      semesterStartDate: initial.semesterStartDate,
    },
    PUBLIC_CONTENT_SETTINGS_DEFAULTS,
  );
  assert.equal(initial.semesterStartDate, null);
  assert.equal(initial.updatedAt, null);
  assert.equal(initial.updatedBy, null);

  const saved = await publicContentSettingsService.update(
    {
      publicRepairStatsEnabled: true,
      publicRepairStatsDetailEnabled: true,
      publicRankingsEnabled: true,
      rankingDisplayName: "REAL_NAME",
      semesterStartDate: "2026-09-01",
    },
    ADMIN_ACTOR,
  );
  assert.equal(saved.publicRepairStatsDetailEnabled, true);
  assert.equal(saved.rankingDisplayName, "REAL_NAME");
  assert.equal(saved.semesterStartDate, "2026-09-01");
  assert.ok(saved.updatedAt);
  assert.equal(saved.updatedBy?.userId, ADMIN_USER_ID);
  assert.equal(saved.updatedBy?.name, "M6B Admin");
  assert.deepEqual(await getSchoolCalendarStatus(new Date("2026-10-15T04:00:00.000Z")), {
    startDate: "2026-09-01",
    source: "CONFIGURED",
    recording: true,
  });

  // 关掉主开关时辅助数据必须一起归零，而不是留下一个「开着但不会生效」的项。
  const off = await publicContentSettingsService.update(
    {
      publicRepairStatsEnabled: false,
      publicRepairStatsDetailEnabled: true,
      publicRankingsEnabled: false,
      rankingDisplayName: "HIDDEN",
      semesterStartDate: null,
    },
    ADMIN_ACTOR,
  );
  assert.equal(off.publicRepairStatsDetailEnabled, false);

  // 单行约束：反复写入不会长出第二行。
  assert.equal(await getDb().publicContentSetting.count(), 1);

  await assert.rejects(
    () =>
      publicContentSettingsService.update(
        {
          publicRepairStatsEnabled: true,
          publicRepairStatsDetailEnabled: false,
          publicRankingsEnabled: false,
          rankingDisplayName: "QQ" as never,
          semesterStartDate: null,
        },
        ADMIN_ACTOR,
      ),
    (error) => hasCode(error, "PUBLIC_SETTINGS_INVALID"),
  );

  await assert.rejects(
    () =>
      publicContentSettingsService.update(
        {
          publicRepairStatsEnabled: true,
          publicRepairStatsDetailEnabled: false,
          publicRankingsEnabled: false,
          rankingDisplayName: "REAL_NAME",
          semesterStartDate: "2026-02-30",
        },
        ADMIN_ACTOR,
      ),
    (error) => hasCode(error, "PUBLIC_SETTINGS_INVALID"),
  );

  const audit = await auditLogService.list(
    { page: 1, pageSize: 20, action: "settings.public_content.updated" },
    ADMIN_ACTOR,
  );
  assert.ok(audit.items.length >= 2);
});

/* --------------------------------------------------------------- 报名导出 */

dbTest("报名导出：CSV 内容与审计，筛选与列表同源", async () => {
  const application = await joinApplicationService.submit(
    {
      recruitmentCycle: "M6B-2026",
      realName: "M6-B 报名者",
      qq: "812345690",
      phone: "13900000690",
      email: "applicant@example.com",
      studentId: "20230103",
      className: "计算机 233",
      selfIntroduction: "M6B 集成测试自我介绍",
      preferredDirection: "硬件",
      privacyConsent: true,
    },
    { requestId: "req_m6b_join" },
  );

  const result = await joinApplicationExportService.export(
    { query: application.ticketNo },
    "CSV",
    ADMIN_ACTOR,
  );
  assert.equal(result.rowCount, 1);
  // BOM 的权威断言看字节：`new TextDecoder()` 默认会把 BOM 吃掉。
  assert.deepEqual([...result.body.slice(0, 3)], [0xef, 0xbb, 0xbf], "CSV 必须带 UTF-8 BOM");
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(result.body);
  assert.ok(text.includes("报名编号"));
  assert.ok(text.includes(application.ticketNo));
  assert.ok(text.includes("M6-B 报名者"));
  // 报名导出**故意**带明文联系方式（需求 §4.4），与维修导出的口径不同。
  assert.ok(text.includes("812345690"));
  assert.ok(text.includes("13900000690"));

  const xlsx = await joinApplicationExportService.export(
    { query: application.ticketNo },
    "XLSX",
    ADMIN_ACTOR,
  );
  // `.xlsx` 是 ZIP，前两字节固定为 PK。
  assert.equal(xlsx.body[0], 0x50);
  assert.equal(xlsx.body[1], 0x4b);

  const audit = await auditLogService.list(
    { page: 1, pageSize: 20, action: "join.applications.exported" },
    ADMIN_ACTOR,
  );
  // 两次导出都要留痕，且与维修导出分开检索。
  assert.equal(audit.items.length, 2);

  const none = await joinApplicationExportService.export(
    { query: "M6B-NOT-EXIST" },
    "CSV",
    ADMIN_ACTOR,
  );
  assert.equal(none.rowCount, 0);
});

/* ------------------------------------------------------------------ 夹具 */

let seq = 0;

async function createMember(label: string) {
  // 同一毫秒内连续建号会撞上 QQ / 手机号唯一键，因此用 `Date.now()` 尾部加自增序号。
  seq += 1;
  const serial = `${Date.now()}`.slice(-5) + String(seq).padStart(3, "0");
  const result = await memberService.create(
    {
      realName: `M6-B ${label}`,
      qq: `8${serial}`.slice(0, 11),
      phone: `139${serial}`.slice(0, 11),
      studentId: `M6B-${serial}`,
      className: "M6-B 测试班",
      idempotencyKey: randomUUID(),
    },
    ADMIN_ACTOR,
  );
  return { ...result, actor: memberActor(result.member.userId) };
}

function hasCode(error: unknown, code: ApiErrorCode): boolean {
  return error instanceof AppError && error.code === code;
}
