import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";

import { getAdminDashboardSummary } from "../../src/features/admin/admin-dashboard";
import { inviteCodeService } from "../../src/features/invitations/invite-code-service";
import { memberDashboardService } from "../../src/features/member-dashboard/member-dashboard-service";
import { memberProfileService } from "../../src/features/member-profile/member-profile-service";
import { memberService } from "../../src/features/members/member-service";
import { joinApplicationService } from "../../src/features/recruitment/join-application-service";
import { repairQueryService } from "../../src/features/repairs/repair-query-service";
import { PrismaClient } from "../../src/generated/prisma/client";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import type { AuthorizedActor } from "../../src/types/contracts";
import { integrationTestsEnabled } from "./db-guard";

/**
 * Issue #409：后台角标「只计数」与成员工作台聚合收敛的实库回归。
 *
 * 两件事必须被真实数据库证实，纯单测覆盖不了：
 * 1. dashboard 六项计数与对应列表接口的 `pagination.total` 同源（同一 `where` 构造器）；
 * 2. 用 Prisma query 事件数出来的 SQL 条数达标（dashboard 6 条；工作台 ≤20；
 *    getSelf / getInternal ≤7）。
 *
 * 同仓库既有约定：指向非 `_test` 库时 `integrationTestsEnabled()` 在加载期直接抛错；
 * 默认 `pnpm test` 下返回 false，本文件整体跳过。
 */
const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;

/** 固定时钟（上海 2026-10-15 12:00）：统计窗口不随运行时刻漂移。 */
const FIXED_NOW = new Date("2026-10-15T04:00:00.000Z");
const PREFIX = "I409 ";

const statements: string[] = [];
const adminUserId = randomUUID();
const adminProfileId = randomUUID();
const memberUserId = randomUUID();
const memberProfileId = randomUUID();
const otherUserId = randomUUID();
const otherProfileId = randomUUID();

let repairPendingId = "";
let repairApprovedId = "";
let notificationId = "";
let favoriteId = "";

/** 建夹具前先清掉本文件自己上一轮（或被中断）留下的数据，全部按 `I409 ` 前缀限定。 */
async function cleanupFixtures(): Promise<void> {
  const db = getDb();
  const userIds = (
    await db.user.findMany({ where: { displayName: { startsWith: PREFIX } }, select: { id: true } })
  ).map((row) => row.id);
  const profileIds = (
    await db.memberProfile.findMany({
      where: { OR: [{ realName: { startsWith: PREFIX } }, { userId: { in: userIds } }] },
      select: { id: true },
    })
  ).map((row) => row.id);
  const recordIds = (
    await db.repairRecord.findMany({
      where: {
        OR: [
          { memberProfileId: { in: profileIds } },
          { content: { startsWith: PREFIX } },
          { createRequestKey: { startsWith: "i409-" } },
        ],
      },
      select: { id: true },
    })
  ).map((row) => row.id);

  await db.repairFavorite.deleteMany({
    where: { OR: [{ memberProfileId: { in: profileIds } }, { repairRecordId: { in: recordIds } }] },
  });
  await db.notification.deleteMany({
    where: {
      OR: [
        { recipientMemberProfileId: { in: profileIds } },
        { actorMemberProfileId: { in: profileIds } },
        { repairRecordId: { in: recordIds } },
      ],
    },
  });
  await db.repairTimelineEvent.deleteMany({ where: { repairRecordId: { in: recordIds } } });
  await db.repairReview.deleteMany({ where: { repairRecordId: { in: recordIds } } });
  await db.repairRecordParticipant.deleteMany({
    where: { OR: [{ memberProfileId: { in: profileIds } }, { repairRecordId: { in: recordIds } }] },
  });
  await db.repairRecord.deleteMany({ where: { id: { in: recordIds } } });
  await db.repairActivityRegistration.deleteMany({
    where: { servedByMemberProfileId: { in: profileIds } },
  });
  await db.inviteCode.deleteMany({
    where: {
      OR: [{ displayPrefix: { startsWith: "I409" } }, { createdByUserId: { in: userIds } }],
    },
  });
  await db.joinApplication.deleteMany({
    where: {
      OR: [{ ticketNo: { startsWith: "I409" } }, { realName: { startsWith: PREFIX } }],
    },
  });
  await db.auditLog.deleteMany({
    where: { targetType: "MemberProfile", targetId: { in: profileIds } },
  });
  await db.userSkill.deleteMany({ where: { memberProfileId: { in: profileIds } } });
  await db.userIdentity.deleteMany({ where: { userId: { in: userIds } } });
  await db.userRole.deleteMany({ where: { userId: { in: userIds } } });
  await db.passwordCredential.deleteMany({ where: { userId: { in: userIds } } });
  await db.memberProfile.deleteMany({ where: { id: { in: profileIds } } });
  await db.user.deleteMany({ where: { displayName: { startsWith: PREFIX } } });
}

async function prepareFixtures(): Promise<void> {
  await cleanupFixtures();
  const db = getDb();
  const now = new Date();

  for (const [userId, profileId, label, roleCode] of [
    [adminUserId, adminProfileId, "Admin", "ADMIN"],
    [memberUserId, memberProfileId, "成员", "MEMBER"],
    [otherUserId, otherProfileId, "其他成员", "MEMBER"],
  ] as const) {
    await db.user.create({
      data: {
        id: userId,
        displayName: `${PREFIX}${label}`,
        status: "ACTIVE",
        createdAt: now,
        updatedAt: now,
      },
    });
    await db.memberProfile.create({
      data: {
        id: profileId,
        userId,
        realName: `${PREFIX}${label}`,
        status: "ACTIVE",
        joinedAt: now,
        createdAt: now,
      },
    });
    const role = await db.role.findUniqueOrThrow({ where: { code: roleCode } });
    await db.userRole.create({
      data: {
        id: randomUUID(),
        userId,
        roleId: role.id,
        sourceType: "ADMIN_CREATED",
        grantedAt: now,
        activeKey: `${userId}:${role.id}`,
      },
    });
    await db.userIdentity.create({
      data: {
        id: randomUUID(),
        userId,
        type: "QQ",
        identifierNormalized: randomUUID().replace(/-/g, "").slice(0, 11),
        verifiedAt: now,
        createdAt: now,
      },
    });
  }

  // 维修记录：一条 PENDING（待审计数 / 工作队列），一条 APPROVED（摘要、收藏、通知）。
  repairPendingId = randomUUID();
  await db.repairRecord.create({
    data: {
      id: repairPendingId,
      memberProfileId,
      status: "PENDING",
      content: `${PREFIX}待审记录`,
      createRequestKey: `i409-${repairPendingId}`,
      createdAt: now,
      updatedAt: now,
    },
  });
  repairApprovedId = randomUUID();
  await db.repairRecord.create({
    data: {
      id: repairApprovedId,
      memberProfileId,
      status: "APPROVED",
      repairDate: FIXED_NOW,
      durationMinutes: 30,
      result: "COMPLETED",
      content: `${PREFIX}已通过维修记录`,
      createRequestKey: `i409-${repairApprovedId}`,
      submittedAt: now,
      reviewedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  });
  await db.repairRecordParticipant.create({
    data: {
      id: randomUUID(),
      repairRecordId: repairApprovedId,
      memberProfileId,
      sortOrder: 0,
      createdAt: now,
    },
  });

  // 报名：SUBMITTED / INTERVIEW_PENDING / 发放失败各一条。
  for (const [index, status, provisionStatus] of [
    [1, "SUBMITTED", "PENDING"],
    [2, "INTERVIEW_PENDING", "PENDING"],
    [3, "INTERVIEW_PASSED", "FAILED"],
  ] as const) {
    await db.joinApplication.create({
      data: {
        id: randomUUID(),
        ticketNo: `I409-${index}-${randomUUID().slice(0, 8)}`,
        recruitmentCycle: "2026-autumn",
        realName: `${PREFIX}报名${index}`,
        qqNormalized: `409${index}000000`,
        phoneNormalized: `1394090000${index}`,
        status,
        provisionStatus,
        privacyConsentAt: now,
        submittedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    });
  }

  // 可用邀请码一条。
  await db.inviteCode.create({
    data: {
      id: randomUUID(),
      codeDigest: Buffer.alloc(32, 0x49),
      displayPrefix: "I409TEST",
      status: "ACTIVE",
      maxUses: 5,
      usedCount: 0,
      createdByUserId: adminUserId,
      createdAt: now,
      updatedAt: now,
    },
  });

  // 未读通知 + 收藏：让工作台的通知 / 收藏摘要走真实返回行（而不是空结果）。
  notificationId = randomUUID();
  await db.notification.create({
    data: {
      id: notificationId,
      recipientMemberProfileId: memberProfileId,
      type: "REPAIR_APPROVED",
      status: "UNREAD",
      repairRecordId: repairApprovedId,
      actorMemberProfileId: adminProfileId,
      createdAt: now,
      updatedAt: now,
    },
  });
  favoriteId = randomUUID();
  await db.repairFavorite.create({
    data: {
      id: favoriteId,
      memberProfileId,
      repairRecordId: repairApprovedId,
      createdAt: now,
      updatedAt: now,
    },
  });
}

/** 用带 query 事件的独立客户端替换全局 Prisma，按真实 SQL 计数。 */
async function installCountingDb(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL!);
  const db = new PrismaClient({
    adapter: new PrismaMariaDb({
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.slice(1),
      allowPublicKeyRetrieval: url.searchParams.get("allowPublicKeyRetrieval") === "true",
      timezone: "Z",
    }),
    log: [{ level: "query", emit: "event" }],
  });
  db.$on("query", (event: { query: string }) => statements.push(event.query));
  (globalThis as typeof globalThis & { __pcHospitalDb?: PrismaClient }).__pcHospitalDb = db;
}

before(async () => {
  if (!enabled) return;
  await installCountingDb();
});

beforeEach(async () => {
  if (!enabled) return;
  await prepareFixtures();
});

after(async () => {
  if (!enabled) return;
  await cleanupFixtures();
  await disconnectDb();
});

function actor(
  userId: string,
  roles: Array<"ADMIN" | "MEMBER">,
  requestId: string,
): AuthorizedActor {
  return {
    actorType: "USER",
    userId,
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(roles),
    requestId,
  };
}

dbTest("dashboard 六项计数与对应列表接口 pagination.total 同源", async () => {
  const admin = actor(adminUserId, ["ADMIN"], "req_i409_parity");
  const page = { page: 1, pageSize: 20 } as const;
  const summary = await getAdminDashboardSummary(admin);

  const repairs = await repairQueryService.list({ ...page, status: "PENDING" }, admin);
  assert.equal(summary.repairsPending, repairs.pagination.total);

  const submitted = await joinApplicationService.list({ ...page, status: "SUBMITTED" }, admin);
  const interview = await joinApplicationService.list(
    { ...page, status: "INTERVIEW_PENDING" },
    admin,
  );
  assert.equal(
    summary.recruitmentFollowup,
    submitted.pagination.total + interview.pagination.total,
  );

  const provisionFailed = await joinApplicationService.list(
    { ...page, provisionStatus: "FAILED" },
    admin,
  );
  assert.equal(summary.provisionFailed, provisionFailed.pagination.total);

  const invites = await inviteCodeService.list({ ...page, status: "ACTIVE" }, admin);
  assert.equal(summary.inviteActive, invites.pagination.total);

  // 「筛选为空的默认态」：成员列表不带任何筛选条件，与角标口径比较。
  const members = await memberService.list({ ...page }, admin);
  assert.equal(summary.memberTotal, members.pagination.total);

  // 夹具必须真的被这些计数覆盖，避免 0 == 0 的平凡相等掩盖谓词写错。
  assert.ok((summary.repairsPending ?? 0) >= 1, "待审维修计数未覆盖夹具");
  assert.ok((summary.recruitmentFollowup ?? 0) >= 2, "待跟进报名计数未覆盖夹具");
  assert.ok((summary.provisionFailed ?? 0) >= 1, "发放失败计数未覆盖夹具");
  assert.ok((summary.inviteActive ?? 0) >= 1, "可用邀请码计数未覆盖夹具");
});

dbTest("dashboard 只发 6 条 COUNT，不再读列表行", async () => {
  statements.length = 0;
  await getAdminDashboardSummary(actor(adminUserId, ["ADMIN"], "req_i409_count"));
  assert.equal(statements.length, 6);
  for (const sql of statements) {
    assert.match(sql, /^\s*SELECT COUNT\(\*\)/i, `非 COUNT 语句：${sql.slice(0, 120)}`);
  }
});

dbTest("单域无权限时该项为 null，其余域照常返回（失败降级不变）", async () => {
  const summary = await getAdminDashboardSummary(
    actor(memberUserId, ["MEMBER"], "req_i409_degrade"),
  );
  assert.equal(summary.recruitmentFollowup, null);
  assert.equal(summary.provisionFailed, null);
  assert.equal(summary.inviteActive, null);
  assert.equal(summary.memberTotal, null);
  assert.equal(typeof summary.repairsPending, "number");
});

dbTest("成员工作台数据接口 SQL ≤20，getSelf / getInternal ≤7", async () => {
  const member = actor(memberUserId, ["MEMBER"], "req_i409_member");

  statements.length = 0;
  const dashboard = await memberDashboardService.getDashboard(member, FIXED_NOW);
  const dashboardSql = statements.length;
  assert.ok(dashboardSql <= 20, `成员工作台数据接口发起了 ${dashboardSql} 条 SQL`);

  // 数据正确性：确认合并后的条件聚合与原口径一致（不是用少查询换错数据）。
  assert.equal(dashboard.repairSummary.totalApprovedCount.value, 1);
  assert.equal(dashboard.repairSummary.monthApprovedCount.value, 1);
  assert.equal(dashboard.repairSummary.yearApprovedCount.value, 1);
  assert.equal(dashboard.repairSummary.totalApprovedDurationMinutes.value, 30);
  assert.deepEqual(dashboard.workQueue, { draftCount: 0, pendingCount: 1, rejectedCount: 0 });
  assert.equal(dashboard.recentRepairs.length, 1);
  assert.equal(dashboard.recentRepairs[0]?.id, repairApprovedId);
  // 最近操作包含草稿 / 待审等未通过记录（口径为创建人），这里应有待审 + 已通过两条。
  assert.equal(dashboard.recentActivity.length, 2);
  assert.deepEqual(dashboard.degraded, []);

  // 通知 / 收藏摘要：失败降级不变，且最小列仍能还原展示字段。
  assert.equal(dashboard.notifications.available, true);
  assert.equal(dashboard.notifications.unreadCount, 1);
  assert.equal(dashboard.notifications.latest[0]?.repairExcerpt?.includes(PREFIX.trim()), true);
  assert.equal(dashboard.notifications.latest[0]?.actor?.name, `${PREFIX}Admin`);
  assert.equal(dashboard.favorites.available, true);
  assert.equal(dashboard.favorites.count, 1);
  assert.equal(dashboard.favorites.latest[0]?.repairRecordId, repairApprovedId);
  assert.equal(dashboard.favorites.latest[0]?.memberName, `${PREFIX}成员`);
  assert.equal(dashboard.favorites.latest[0]?.repairDate, "2026-10-15");

  // 排行预览仍可用；预览不需要入榜总人数（不调用 countRankedMembers）。
  assert.equal(dashboard.ranking.available, true);
  assert.ok(dashboard.ranking.leaders.some((entry) => entry.memberProfileId === memberProfileId));

  statements.length = 0;
  const self = await memberProfileService.getSelf(member, FIXED_NOW);
  const selfSql = statements.length;
  assert.ok(selfSql <= 7, `getSelf 发起了 ${selfSql} 条 SQL`);
  assert.equal(self.repairSummary.totalApprovedCount.value, 1);
  assert.equal(self.profile.memberProfileId, memberProfileId);

  statements.length = 0;
  const internal = await memberProfileService.getInternal(
    otherProfileId,
    actor(memberUserId, ["MEMBER"], "req_i409_internal"),
    FIXED_NOW,
  );
  const internalSql = statements.length;
  assert.ok(internalSql <= 7, `getInternal 发起了 ${internalSql} 条 SQL`);
  assert.equal(internal.repairSummary.totalApprovedCount.value, 0);

  // 把实测条数打到测试输出，PR 里引用。
  console.log(
    `I409 SQL: dashboard=${dashboardSql}, getSelf=${selfSql}, getInternal=${internalSql}`,
  );
});
