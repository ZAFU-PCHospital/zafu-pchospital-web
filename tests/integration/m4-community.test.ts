import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { memberService } from "../../src/features/members/member-service";
import { repairService } from "../../src/features/repairs/repair-service";
import { repairReviewService } from "../../src/features/repairs/repair-review-service";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { digestSessionToken } from "../../src/lib/security/secrets";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import type { AuthorizedActor } from "../../src/types/contracts";
import { integrationTestsEnabled } from "./db-guard";
import { sameOriginHeaders } from "./http-harness";

const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;

const adminId = "c4000000-0000-4000-8000-000000000001";
const adminProfileId = "c4000000-0000-4000-8000-000000000002";
const categoryId = "c4000000-0000-4000-8000-000000000003";

async function prepareFixtures(): Promise<void> {
  const db = getDb();
  await db.notification.deleteMany({
    where: { recipient: { realName: { startsWith: "M4 " } } },
  });
  await db.commentMention.deleteMany({
    where: { comment: { record: { memberProfile: { realName: { startsWith: "M4 " } } } } },
  });
  await db.repairComment.updateMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
    data: { parentCommentId: null },
  });
  await db.repairComment.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
  });
  await db.repairTimelineEvent.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
  });
  await db.repairReview.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
  });
  await db.repairPhoto.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
  });
  await db.repairFavorite.deleteMany({
    where: { memberProfile: { realName: { startsWith: "M4 " } } },
  });
  await db.repairRecordParticipant.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M4 " } } } },
  });
  await db.repairRecord.deleteMany({
    where: { memberProfile: { realName: { startsWith: "M4 " } } },
  });
  await db.auditLog.deleteMany({
    where: { action: { startsWith: "repair.comment." } },
  });
  await ensureUser(adminId, "M4 Admin");
  await ensureMemberProfile(adminProfileId, adminId, "M4 Admin");
  await ensureRepairCategory(categoryId, "M4_TEST", "M4 测试分类");
}

before(async () => {
  if (!enabled) return;
  await prepareFixtures();
});

beforeEach(async () => {
  if (!enabled) return;
  await prepareFixtures();
});

after(async () => {
  if (enabled) await disconnectDb();
});

async function ensureUser(id: string, displayName: string): Promise<void> {
  const db = getDb();
  if (await db.user.findUnique({ where: { id } })) return;
  await db.user.create({
    data: { id, status: "ACTIVE", displayName, createdAt: new Date(), updatedAt: new Date() },
  });
}

async function ensureMemberProfile(id: string, userId: string, realName: string): Promise<void> {
  const db = getDb();
  if (await db.memberProfile.findUnique({ where: { id } })) return;
  await db.memberProfile.create({
    data: { id, userId, realName, status: "ACTIVE", joinedAt: new Date(), createdAt: new Date() },
  });
}

async function ensureRepairCategory(id: string, code: string, name: string): Promise<void> {
  const db = getDb();
  if (await db.repairCategory.findFirst({ where: { code } })) return;
  await db.repairCategory.create({
    data: { id, code, name, sortOrder: 1, createdAt: new Date() },
  });
}

const adminActor: AuthorizedActor = {
  actorType: "USER",
  userId: adminId,
  userStatus: "ACTIVE",
  permissions: permissionsForRoles(["ADMIN"]),
  requestId: "req_m4_admin",
};

function memberActor(userId: string, requestId: string): AuthorizedActor {
  return {
    actorType: "USER",
    userId,
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(["MEMBER"]),
    requestId,
  };
}

let memberSeq = 0;
async function createMember(label: string, nickname?: string) {
  memberSeq += 1;
  const tail = `${Date.now()}`.slice(-5);
  const serial = `${tail}${String(memberSeq).padStart(3, "0")}`.slice(-8);
  return memberService.create(
    {
      realName: `M4 ${label}`,
      nickname,
      qq: `7${serial}`,
      phone: `138${serial}`,
      studentId: `M4-${serial}`,
      className: "M4 测试班",
      idempotencyKey: randomUUID(),
    },
    adminActor,
  );
}

async function createApprovedRepair(owner: AuthorizedActor) {
  const category = await getDb().repairCategory.findUniqueOrThrow({ where: { code: "M4_TEST" } });
  const submitted = await repairService.createSubmitted(
    {
      idempotencyKey: randomUUID(),
      repairDate: new Date().toISOString().slice(0, 10),
      durationMinutes: 30,
      categoryId: category.id,
      deviceModel: "M4 测试机型",
      ownerName: "M4 集成机主",
      ownerPhone: "13800138004",
      remark: "M4 集成测试维修记录备注",
      result: "COMPLETED",
    },
    owner,
  );
  return repairReviewService.review(
    submitted.id,
    { decision: "APPROVED", idempotencyKey: randomUUID() },
    adminActor,
  );
}

async function createSessionToken(userId: string): Promise<string> {
  const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  const now = new Date();
  await getDb().passwordCredential.updateMany({
    where: { userId },
    data: { mustChangePassword: false, passwordChangedAt: now },
  });
  await getDb().authSession.create({
    data: {
      id: randomUUID(),
      userId,
      tokenDigest: digestSessionToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    },
  });
  return token;
}

dbTest("#198 五个旧评论方法统一退役：正常请求 404、正文不解析、历史内容不变", async () => {
  const created = await createMember("退役接口");
  const actor = memberActor(created.member.userId, "req_198_retired");
  const token = await createSessionToken(created.member.userId);
  const record = await createApprovedRepair(actor);
  const historical = await getDb().repairComment.create({
    data: {
      id: randomUUID(),
      repairRecordId: record.id,
      authorMemberProfileId: created.member.id,
      body: "必须保留的历史内容",
      createdAt: new Date(),
    },
  });
  const comments = await import("../../src/app/api/v1/repairs/[id]/comments/route");
  const single = await import("../../src/app/api/v1/repairs/[id]/comments/[commentId]/route");
  const admin = await import("../../src/app/api/v1/admin/comments/route");
  const adminSingle = await import("../../src/app/api/v1/admin/comments/[id]/route");
  for (const [method, handler, path] of [
    ["GET", comments.GET, "/repairs/nonexistent/comments"],
    ["POST", comments.POST, "/repairs/nonexistent/comments"],
    ["DELETE", single.DELETE, `/repairs/${record.id}/comments/${historical.id}`],
    ["GET", admin.GET, "/admin/comments?invalid=pagination"],
    ["DELETE", adminSingle.DELETE, `/admin/comments/${historical.id}`],
  ] as const) {
    const response = await handler(
      new Request(`http://localhost/api/v1${path}`, {
        method,
        headers: {
          ...sameOriginHeaders(),
          cookie: `pc_hospital_session=${token}`,
          "x-request-id": "req_198_retired",
        },
        ...(method === "POST" ? { body: "not-json" } : {}),
      }),
    );
    const body = await response.json();
    assert.equal(response.status, 404);
    assert.equal(body.error.code, "RESOURCE_NOT_FOUND");
    assert.equal(body.meta.requestId, "req_198_retired");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  const anonymous = await comments.GET(new Request("http://localhost/api/v1/repairs/any/comments"));
  assert.equal(anonymous.status, 401);
  const crossOrigin = await comments.POST(
    new Request("http://localhost/api/v1/repairs/any/comments", {
      method: "POST",
      headers: { origin: "https://untrusted.test", cookie: `pc_hospital_session=${token}` },
      body: "not-json",
    }),
  );
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(
    await getDb().repairComment.findUniqueOrThrow({ where: { id: historical.id } }),
    historical,
  );
  assert.equal(
    await getDb().auditLog.count({ where: { action: { startsWith: "repair.comment." } } }),
    0,
  );
});
