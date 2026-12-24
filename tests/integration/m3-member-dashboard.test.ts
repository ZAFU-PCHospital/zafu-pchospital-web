import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { memberDashboardService } from "../../src/features/member-dashboard/member-dashboard-service";
import { memberProfileService } from "../../src/features/member-profile/member-profile-service";
import { memberService } from "../../src/features/members/member-service";
import { repairService } from "../../src/features/repairs/repair-service";
import { repairPhotoService } from "../../src/features/repairs/repair-photo-service";
import { repairReviewService } from "../../src/features/repairs/repair-review-service";
import { skillRepository } from "../../src/features/skills/skill-repository";
import { skillService } from "../../src/features/skills/skill-service";
import { AppError } from "../../src/lib/api/errors";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { digestSessionToken } from "../../src/lib/security/secrets";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import type { AuthorizedActor } from "../../src/types/contracts";
import { MEMBER_SKILL_LIMIT } from "../../src/types/contracts";
import { TINY_PNG_BYTES } from "../support/image-fixtures";
import { integrationTestsEnabled } from "./db-guard";
import { sameOriginHeaders } from "./http-harness";

/* 集成测试的统一闸门：指向非测试库时**在加载阶段就抛错**（`db-guard.ts` 里写了两次
   实际事故）。未开启时返回 false，各文件照常走 test.skip。 */
const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;

/**
 * 固定时钟（上海 2026-10-15 12:00）：用例里的「今天」不再随运行时刻变化，
 * 避免跨月 / 学年边界（尤其 8/31→9/1）时统计窗口与断言错位。
 */
const FIXED_NOW = new Date("2026-10-15T04:00:00.000Z");
const FIXED_TODAY = "2026-10-15";
/**
 * 本文件使用**独立的** admin UUID，不复用 M2 测试的 `10000000-…-0001`。
 * 原因：`tsx --test tests/integration/**` 把两个文件放在同一进程顺序执行，
 * 共享同一个数据库；M2 文件的 `after` 会 `disconnectDb()` 并在下次 `before`
 * 里清空 users 表，复用同一 id 会让本文件的 FK（rolesGranted.granted_by）悬空。
 * 独立 id + 独立档案可彻底解耦两个文件的 fixture 生命周期。
 */
const adminId = "b3000000-0000-4000-8000-000000000001";
const adminProfileId = "b3000000-0000-4000-8000-000000000002";

let uploadTestRoot = "";

/**
 * 修复 M3 自身 fixture，并清掉上一轮遗留的 M3 数据。
 *
 * ⚠️ 本文件与 M2 集成测试（`m0-database.test.ts`）**共享同一个数据库、同一个进程**，
 * 而 M2 的 `before()` 会全表 `deleteMany()`（含 users / member_profiles）。
 * `tsx --test` 对两个文件的执行顺序不做保证，因此这里**不能只依赖 `before()` 的一次性准备**：
 * 必须在**每个测试前**重新对齐 fixture，否则先跑 M2 时会把它清掉、
 * 先跑 M3 时又会因残留 user_skills 让 M2 的 memberProfile.deleteMany() 报外键错。
 *
 * 清理动作全部按 `realName` 前缀 "M3 " 限定，只动本文件自己的数据；
 * seed 技能与共享角色一律复用、不重建。
 */
async function prepareFixtures(): Promise<void> {
  const db = getDb();

  // 1) 清掉上一轮遗留（顺序：子表 → 父表，避免外键冲突）。
  //    这些 deleteMany 本身是幂等的，即使上一轮被中断也不会有残留阻塞。
  await db.notification.deleteMany({
    where: { recipient: { realName: { startsWith: "M3 " } } },
  });
  await db.commentMention.deleteMany({
    where: { comment: { record: { memberProfile: { realName: { startsWith: "M3 " } } } } },
  });
  // `parent_comment_id` 是自引用外键：必须先删回复，再删根评论，
  // 否则一条 DELETE 会被尚未删除的回复挡住（见 m0 清理处的同款说明）。
  const m3Comments = { record: { memberProfile: { realName: { startsWith: "M3 " } } } };
  await db.repairComment.deleteMany({
    where: { ...m3Comments, parentCommentId: { not: null } },
  });
  await db.repairComment.deleteMany({
    where: { ...m3Comments, parentCommentId: null },
  });
  await db.repairFavorite.deleteMany({
    where: { memberProfile: { realName: { startsWith: "M3 " } } },
  });
  await db.repairTimelineEvent.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M3 " } } } },
  });
  await db.repairReview.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M3 " } } } },
  });
  await db.repairPhoto.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M3 " } } } },
  });
  // 参与行先于记录删除：本文件的记录走 `repairService` 创建，带参与行。
  await db.repairRecordParticipant.deleteMany({
    where: { record: { memberProfile: { realName: { startsWith: "M3 " } } } },
  });
  await db.repairRecord.deleteMany({
    where: { memberProfile: { realName: { startsWith: "M3 " } } },
  });
  await db.userSkill.deleteMany({ where: { memberProfile: { realName: { startsWith: "M3 " } } } });
  await db.auditLog.deleteMany({ where: { targetType: "MemberProfile" } });

  // 2) 重建本文件依赖的 fixture（先查后建，upsert 在本机会误走 create 分支）。
  await ensureUser(adminId, "M3 Admin");
  await ensureMemberProfile(adminProfileId, adminId, "M3 Admin");
  await ensureRepairCategory("91000000-0000-4000-8000-000000000003", "M3_TEST", "M3 测试分类");
}

before(async () => {
  if (!enabled) return;
  // 维修照片存储落到独立临时目录，避免污染仓库内的 ./storage/uploads。
  uploadTestRoot = await mkdtemp(join(tmpdir(), "pc-hospital-m3-"));
  process.env.UPLOAD_PATH = uploadTestRoot;
  await prepareFixtures();
});

// M2 文件的 before() 可能在本文件之后执行并清空全表，
// 因此每个测试前重新对齐一次，保证 fixture 一定在位。
beforeEach(async () => {
  if (!enabled) return;
  await prepareFixtures();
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

after(async () => {
  if (enabled) {
    await disconnectDb();
    if (uploadTestRoot) await rm(uploadTestRoot, { recursive: true, force: true });
  }
});

const adminActor: AuthorizedActor = {
  actorType: "USER",
  userId: adminId,
  userStatus: "ACTIVE",
  permissions: permissionsForRoles(["ADMIN"]),
  requestId: "req_m3_admin",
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

/** 直建一个有效成员，返回 userId 与 memberProfileId。 */
let memberSeq = 0;
async function createMember(label: string) {
  // QQ 需 5–11 位数字；手机号需 1[3-9] + **8** 位（共 11 位）。
  // 用自增序号保证同一进程内唯一，避免 Date.now() 同毫秒复用导致唯一约束冲突。
  memberSeq += 1;
  const tail = `${Date.now()}`.slice(-5);
  const serial = `${tail}${String(memberSeq).padStart(3, "0")}`.slice(-8);
  return memberService.create(
    {
      realName: `M3 ${label}`,
      qq: `8${serial}`,
      phone: `139${serial}`,
      studentId: `M3-${serial}`,
      className: "M3 测试班",
      idempotencyKey: randomUUID(),
    },
    adminActor,
  );
}

/** 走完整 M2 闭环，产出一条已通过维修记录。 */
async function createApprovedRepair(
  owner: AuthorizedActor,
  options: { repairDate: string; durationMinutes: number },
) {
  const key = randomUUID();
  const draft = await repairService.createDraft({ idempotencyKey: key }, owner);
  const category = await getDb().repairCategory.findUniqueOrThrow({ where: { code: "M3_TEST" } });
  const updated = await repairService.update(
    draft.id,
    {
      version: draft.version,
      repairDate: options.repairDate,
      durationMinutes: options.durationMinutes,
      categoryId: category.id,
      deviceModel: "M3 测试机型",
      ownerName: "M3 集成机主",
      ownerPhone: "13800138002",
      content: "M3 集成测试维修记录正文内容，用于覆盖统计与摘要。",
      result: "COMPLETED",
    },
    owner,
  );
  // 照片是选填附件：这里仍上传一张，顺带覆盖照片路径。
  const png = TINY_PNG_BYTES;
  await repairPhotoService.upload(
    draft.id,
    [new File([png], "m3-case.png", { type: "image/png" })],
    owner,
  );
  const submitted = await repairService.submit(
    draft.id,
    { version: updated.version, idempotencyKey: randomUUID() },
    owner,
  );
  assert.equal(submitted.status, "PENDING");
  return repairReviewService.review(
    draft.id,
    { decision: "APPROVED", idempotencyKey: randomUUID() },
    adminActor,
  );
}

/** 直接建一场活动及“已接待未建单”的登记行，用于工作台待补单断言。 */
async function createPendingServe(
  memberProfileId: string,
  label: string,
  phoneSuffix: string,
  servedAt: Date = FIXED_NOW,
) {
  const now = FIXED_NOW;
  const activity = await getDb().repairActivity.create({
    data: {
      id: randomUUID(),
      title: `M3 待补单-${label}`,
      activityAt: now,
      capacity: 10,
      signupOpensAt: new Date(now.getTime() - 60 * 60 * 1000),
      signupClosesAt: new Date(now.getTime() + 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    },
  });
  const registration = await getDb().repairActivityRegistration.create({
    data: {
      id: randomUUID(),
      activityId: activity.id,
      name: "M3 待补单客户",
      phone: `1390000${phoneSuffix}`,
      phoneLast4: phoneSuffix,
      issueType: "OTHER",
      status: "SERVED",
      servedAt,
      servedByMemberProfileId: memberProfileId,
      createdAt: now,
      updatedAt: now,
    },
  });
  return { activity, registration };
}

// ---------------------------------------------------------------------------
// Seed 与技能读取
// ---------------------------------------------------------------------------

dbTest("M3 技能 Seed 提供八个稳定 code 且可重复执行", async () => {
  const skills = await skillService.listActive();
  const codes = skills.map((skill) => skill.code);
  for (const code of [
    "WINDOWS",
    "HARDWARE",
    "NETWORK",
    "LINUX",
    "LAPTOP_DISASSEMBLY",
    "SYSTEM_INSTALLATION",
    "DRIVER",
    "STORAGE",
  ]) {
    assert.equal(codes.includes(code), true, `缺少技能 code：${code}`);
  }
  // 再次读取应保持稳定（Seed 幂等，不产生重复 code）
  const again = await skillService.listActive();
  assert.equal(new Set(again.map((s) => s.code)).size, again.length);
});

// ---------------------------------------------------------------------------
// 昵称更新（乐观锁）
// ---------------------------------------------------------------------------

dbTest("M3 昵称更新遵循乐观锁且审计落库", async () => {
  const created = await createMember("昵称");
  const actor = memberActor(created.member.userId, "req_m3_nickname");
  const before = await memberProfileService.getSelf(actor);
  assert.equal(before.profile.version, 1);

  const updated = await memberProfileService.updateProfile(
    { nickname: "  小林  ", version: before.profile.version },
    actor,
  );
  // 首尾空白被规范化后落库
  assert.equal(updated.profile.nickname, "小林");
  assert.equal(updated.version, before.profile.version + 1);

  // 旧版本再次提交 → 409
  await assert.rejects(
    () =>
      memberProfileService.updateProfile(
        { nickname: "过期", version: before.profile.version },
        actor,
      ),
    (error) => error instanceof AppError && error.code === "MEMBER_PROFILE_VERSION_CONFLICT",
  );

  // 显式 null 清空
  const cleared = await memberProfileService.updateProfile(
    { nickname: null, version: updated.version },
    actor,
  );
  assert.equal(cleared.profile.nickname, null);

  const audits = await getDb().auditLog.findMany({
    where: { action: "MEMBER_PROFILE_UPDATED", targetId: created.member.id },
  });
  assert.equal(audits.length, 2);
});

dbTest("M3 昵称非法输入被拒绝且不落库", async () => {
  const created = await createMember("非法昵称");
  const actor = memberActor(created.member.userId, "req_m3_bad_nickname");
  const current = await memberProfileService.getSelf(actor);
  for (const bad of ["x".repeat(65), "包含\u0000控制字符"]) {
    await assert.rejects(
      () =>
        memberProfileService.updateProfile(
          { nickname: bad, version: current.profile.version },
          actor,
        ),
      (error) => error instanceof AppError && error.code === "MEMBER_PROFILE_INVALID_NICKNAME",
    );
  }
  const after = await memberProfileService.getSelf(actor);
  assert.equal(after.profile.version, current.profile.version);
});

dbTest("M3 学号与班级可自助更新且不可清空，随版本写审计", async () => {
  const created = await createMember("学号班级");
  // 模拟历史空白成员：学号 / 班级为空，仍可自助补填
  await getDb().memberProfile.update({
    where: { id: created.member.id },
    data: { studentId: null, className: null },
  });
  const actor = memberActor(created.member.userId, "req_m3_identity_fields");
  const before = await memberProfileService.getSelf(actor);
  assert.equal(before.profile.studentId, null);
  assert.equal(before.profile.className, null);
  assert.deepEqual(
    [...before.profile.editableFields],
    ["nickname", "studentId", "className", "skills"],
  );

  const updated = await memberProfileService.updateProfile(
    {
      nickname: "  小林  ",
      studentId: "  0012345  ",
      className: " 计算机 233 ",
      version: before.profile.version,
    },
    actor,
  );
  assert.equal(updated.profile.nickname, "小林");
  assert.equal(updated.profile.studentId, "0012345");
  assert.equal(updated.profile.className, "计算机 233");
  assert.equal(updated.version, before.profile.version + 1);

  // 已填写的学号 / 班级不可清空：空串、纯空白一律 400 且不递增版本
  for (const input of [
    { studentId: "", version: updated.version },
    { studentId: "   ", version: updated.version },
    { className: "", version: updated.version },
    { className: "   ", version: updated.version },
  ]) {
    await assert.rejects(
      () => memberProfileService.updateProfile(input, actor),
      (error) => error instanceof AppError && error.code === "VALIDATION_FAILED",
    );
  }
  const afterRejects = await memberProfileService.getSelf(actor);
  assert.equal(afterRejects.profile.studentId, "0012345");
  assert.equal(afterRejects.profile.className, "计算机 233");
  assert.equal(afterRejects.profile.version, updated.version);

  // 只改昵称仍可保存，未提交的学号 / 班级保持不变
  const renamed = await memberProfileService.updateProfile(
    { nickname: "小新", version: updated.version },
    actor,
  );
  assert.equal(renamed.profile.nickname, "小新");
  assert.equal(renamed.profile.studentId, "0012345");
  assert.equal(renamed.profile.className, "计算机 233");
  assert.equal(renamed.version, updated.version + 1);

  // 审计只记录本次提交字段的前后值，不夹带未提交字段
  const audits = await getDb().auditLog.findMany({
    where: { action: "MEMBER_PROFILE_UPDATED", targetId: created.member.id },
  });
  assert.equal(audits.length, 2);
  const firstAudit = audits.find(
    (audit) => (audit.afterSummary as Record<string, unknown> | null)?.nickname === "小林",
  );
  assert.ok(firstAudit, "缺少首次更新的审计记录");
  assert.deepEqual(firstAudit.beforeSummary, {
    nickname: null,
    studentId: null,
    className: null,
  });
  assert.deepEqual(firstAudit.afterSummary, {
    nickname: "小林",
    studentId: "0012345",
    className: "计算机 233",
  });
  const secondAudit = audits.find((audit) => audit !== firstAudit);
  assert.deepEqual(secondAudit?.beforeSummary, { nickname: "小林" });
  assert.deepEqual(secondAudit?.afterSummary, { nickname: "小新" });
});

dbTest("M3 历史空白学号 / 班级成员只改昵称保持空白", async () => {
  const created = await createMember("历史空白");
  await getDb().memberProfile.update({
    where: { id: created.member.id },
    data: { studentId: null, className: null },
  });
  const actor = memberActor(created.member.userId, "req_m3_legacy_blank");
  const before = await memberProfileService.getSelf(actor);
  const updated = await memberProfileService.updateProfile(
    { nickname: "只改昵称", version: before.profile.version },
    actor,
  );
  assert.equal(updated.profile.nickname, "只改昵称");
  assert.equal(updated.profile.studentId, null);
  assert.equal(updated.profile.className, null);
  assert.equal(updated.version, before.profile.version + 1);
});

dbTest("M3 学号班级非法输入与空更新被拒且版本不变", async () => {
  const created = await createMember("学号非法");
  const actor = memberActor(created.member.userId, "req_m3_identity_bad");
  const current = await memberProfileService.getSelf(actor);

  for (const input of [
    { studentId: "x".repeat(33), version: current.profile.version },
    { className: "x".repeat(81), version: current.profile.version },
    { studentId: "", version: current.profile.version },
    { className: "   ", version: current.profile.version },
    { version: current.profile.version },
  ]) {
    await assert.rejects(
      () => memberProfileService.updateProfile(input, actor),
      (error) => error instanceof AppError && error.code === "VALIDATION_FAILED",
    );
  }
  const after = await memberProfileService.getSelf(actor);
  assert.equal(after.profile.version, current.profile.version);
});

// ---------------------------------------------------------------------------
// 技能集合：唯一约束、软删除与恢复
// ---------------------------------------------------------------------------

dbTest("M3 技能保存幂等且取消走软删除、再次选择恢复同一行", async () => {
  const created = await createMember("技能");
  const actor = memberActor(created.member.userId, "req_m3_skills");
  const skills = await skillService.listActive();
  const first = skills[0]!;
  const second = skills[1]!;
  const current = await memberProfileService.getSelf(actor);

  const saved = await memberProfileService.updateSkills(
    { skillIds: [first.id, second.id, first.id], profileVersion: current.profile.version },
    actor,
  );
  // 去重后 2 项
  assert.equal(saved.skills.length, 2);
  assert.equal(saved.version, current.profile.version + 1);

  const rowsAfterCreate = await getDb().userSkill.findMany({
    where: { memberProfileId: created.member.id },
  });
  assert.equal(rowsAfterCreate.length, 2);

  // 移除第二项 → 软删除而非物理删除
  const removed = await memberProfileService.updateSkills(
    { skillIds: [first.id], profileVersion: saved.version },
    actor,
  );
  assert.equal(removed.skills.length, 1);
  const rowsAfterRemove = await getDb().userSkill.findMany({
    where: { memberProfileId: created.member.id },
  });
  assert.equal(rowsAfterRemove.length, 2, "取消关联不得物理删除历史行");
  assert.equal(rowsAfterRemove.filter((row) => row.deletedAt !== null).length, 1);

  // 再次选择 → 复用同一行（id 不变），只清空 deletedAt
  const restored = await memberProfileService.updateSkills(
    { skillIds: [first.id, second.id], profileVersion: removed.version },
    actor,
  );
  assert.equal(restored.skills.length, 2);
  const rowsAfterRestore = await getDb().userSkill.findMany({
    where: { memberProfileId: created.member.id },
  });
  assert.equal(rowsAfterRestore.length, 2, "恢复不得新建关联行");
  assert.equal(rowsAfterRestore.filter((row) => row.deletedAt === null).length, 2);
  assert.deepEqual(
    rowsAfterRestore.map((row) => row.id).sort(),
    rowsAfterCreate.map((row) => row.id).sort(),
  );

  // 重复 PUT 同一集合且版本最新 → 不产生重复关联
  const repeated = await memberProfileService.updateSkills(
    { skillIds: [first.id, second.id], profileVersion: restored.version },
    actor,
  );
  assert.equal(repeated.skills.length, 2);
  assert.equal(await getDb().userSkill.count({ where: { memberProfileId: created.member.id } }), 2);
});

dbTest("M3 技能数量上限与未知技能被拒绝", async () => {
  const created = await createMember("技能边界");
  const actor = memberActor(created.member.userId, "req_m3_skill_limits");
  const current = await memberProfileService.getSelf(actor);

  const tooMany = Array.from({ length: MEMBER_SKILL_LIMIT + 1 }, (_, index) => `skill-${index}`);
  await assert.rejects(
    () =>
      memberProfileService.updateSkills(
        { skillIds: tooMany, profileVersion: current.profile.version },
        actor,
      ),
    (error) => error instanceof AppError && error.code === "SKILL_LIMIT_EXCEEDED",
  );

  await assert.rejects(
    () =>
      memberProfileService.updateSkills(
        { skillIds: [randomUUID()], profileVersion: current.profile.version },
        actor,
      ),
    (error) => error instanceof AppError && error.code === "SKILL_NOT_FOUND",
  );
});

dbTest("M3 已停用技能不能新增关联，但既有保留不被静默删除", async () => {
  const db = getDb();
  const created = await createMember("停用技能");
  const actor = memberActor(created.member.userId, "req_m3_skill_inactive");
  const skills = await skillService.listActive();
  const keep = skills[0]!;
  const toDisable = skills[1]!;
  const current = await memberProfileService.getSelf(actor);

  // 先正常关联两个
  const saved = await memberProfileService.updateSkills(
    { skillIds: [keep.id, toDisable.id], profileVersion: current.profile.version },
    actor,
  );

  // 直接停用其中一个技能（模拟 M6 管理操作），并顺带清掉 M3 的配置缓存无关
  await db.skill.update({ where: { id: toDisable.id }, data: { isActive: false } });
  try {
    // 1) 保存其他技能时，已停用的既有保留项不得被静默删除
    const renamed = await memberProfileService.updateSkills(
      { skillIds: [keep.id, toDisable.id], profileVersion: saved.version },
      actor,
    );
    assert.equal(renamed.skills.length, 2, "已停用但已关联的技能应被保留");

    // 2) 但把它当作**新增**选择时（先移除再重新加入）必须失败
    const dropped = await memberProfileService.updateSkills(
      { skillIds: [keep.id], profileVersion: renamed.version },
      actor,
    );
    await assert.rejects(
      () =>
        memberProfileService.updateSkills(
          { skillIds: [keep.id, toDisable.id], profileVersion: dropped.version },
          actor,
        ),
      (error) => error instanceof AppError && error.code === "SKILL_INACTIVE",
    );
  } finally {
    await db.skill.update({ where: { id: toDisable.id }, data: { isActive: true } });
    await db.skill.update({ where: { id: toDisable.id }, data: { isActive: true } });
  }
});

// ---------------------------------------------------------------------------
// 并发
// ---------------------------------------------------------------------------

dbTest("M3 并发旧版本保存只有一次成功", async () => {
  const created = await createMember("并发");
  const actor = memberActor(created.member.userId, "req_m3_concurrent");
  const current = await memberProfileService.getSelf(actor);
  const skills = await skillService.listActive();

  const results = await Promise.allSettled([
    memberProfileService.updateSkills(
      { skillIds: [skills[0]!.id], profileVersion: current.profile.version },
      actor,
    ),
    memberProfileService.updateSkills(
      { skillIds: [skills[1]!.id], profileVersion: current.profile.version },
      actor,
    ),
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1, "并发同版本提交只允许一个成功");
  assert.equal(rejected.length, 1);
  const reason = (rejected[0] as PromiseRejectedResult).reason;
  assert.equal(reason instanceof AppError && reason.code, "MEMBER_PROFILE_VERSION_CONFLICT");
});

// ---------------------------------------------------------------------------
// 工作台与摘要
// ---------------------------------------------------------------------------

dbTest("M3 工作台只统计本人已通过记录且不计入草稿待审退回", async () => {
  const ownerCreated = await createMember("工作台甲");
  const otherCreated = await createMember("工作台乙");
  const owner = memberActor(ownerCreated.member.userId, "req_m3_dash_owner");
  const other = memberActor(otherCreated.member.userId, "req_m3_dash_other");

  // 本人：2 条已通过（90 + 30 分钟），1 条草稿、1 条待审核
  const today = FIXED_TODAY;
  await createApprovedRepair(owner, { repairDate: today, durationMinutes: 90 });
  await createApprovedRepair(owner, { repairDate: today, durationMinutes: 30 });
  // 第一条草稿带上正文内容：空白草稿会被「进页面即建档」的复用逻辑拦下，
  // 这里需要「1 条草稿 + 1 条空白草稿（随后转待审）」两条并存的场景。
  await repairService.createDraft(
    { idempotencyKey: randomUUID(), content: "工作台草稿正文，等待补充照片后提交。" },
    owner,
  );
  const pending = await repairService.createDraft({ idempotencyKey: randomUUID() }, owner);
  const category = await getDb().repairCategory.findUniqueOrThrow({ where: { code: "M3_TEST" } });
  const pendingUpdated = await repairService.update(
    pending.id,
    {
      version: pending.version,
      repairDate: today,
      durationMinutes: 15,
      categoryId: category.id,
      deviceModel: "M3 待审机型",
      ownerName: "M3 待审机主",
      ownerPhone: "13800138003",
      content: "待审核维修记录正文内容，长度满足提交校验下限。",
      result: "COMPLETED",
    },
    owner,
  );
  const pendingPng = TINY_PNG_BYTES;
  await repairPhotoService.upload(
    pending.id,
    [new File([pendingPng], "m3-pending.png", { type: "image/png" })],
    owner,
  );
  await repairService.submit(
    pending.id,
    { version: pendingUpdated.version, idempotencyKey: randomUUID() },
    owner,
  );

  // 他人：1 条已通过，不得计入本人摘要
  await createApprovedRepair(other, { repairDate: today, durationMinutes: 500 });

  const dashboard = await memberDashboardService.getDashboard(owner, FIXED_NOW);
  assert.equal(dashboard.repairSummary.totalApprovedCount.value, 2);
  assert.equal(dashboard.repairSummary.totalApprovedCount.status, "AVAILABLE");
  assert.equal(dashboard.repairSummary.totalApprovedDurationMinutes.value, 120);
  assert.equal(dashboard.repairSummary.monthApprovedCount.value, 2);
  // 学年口径固定可算：两条已通过都发生在今天 → 学年计数与本月一致。
  assert.equal(dashboard.repairSummary.yearApprovedCount.status, "AVAILABLE");
  assert.equal(dashboard.repairSummary.yearApprovedCount.value, 2);
  // M5 起正式统计统一由 Analytics 入口产出，来源标注随之改为 M5_ANALYTICS。
  assert.equal(dashboard.repairSummary.source, "M5_ANALYTICS");
  // 工作队列只数本人非删除记录
  assert.deepEqual(dashboard.workQueue, { draftCount: 1, pendingCount: 1, rejectedCount: 0 });
  // 最近已通过记录不含草稿/待审
  assert.equal(dashboard.recentRepairs.length, 2);
  const recentIds = new Set(dashboard.recentRepairs.map((row) => row.id));
  assert.equal(recentIds.has(pending.id), false, "待审记录不得出现在已通过列表");
  // M4 摘要已接入：审核通过会给本人发未读通知；收藏仍为空。排行仍为 M5 占位。
  assert.equal(dashboard.notifications.available, true);
  assert.equal(dashboard.notifications.unreadCount, 2);
  assert.equal(dashboard.notifications.latest.length, 2);
  assert.equal(dashboard.favorites.available, true);
  assert.equal(dashboard.favorites.count, 0);
  // M5 起排行占位被替换为真实的本学年维修数量榜预览（口径固定，不存在「未配置」）。
  assert.equal(dashboard.ranking.available, true);
  assert.equal(dashboard.ranking.scope, "ACADEMIC_YEAR");
  assert.equal(dashboard.ranking.metric, "REPAIR_COUNT");
  assert.equal(dashboard.degraded.includes("ranking"), false);
  // 工作台摘要不含 QQ
  assert.doesNotMatch(JSON.stringify(dashboard.profile), /"qq"/);
});

dbTest("M3 学年口径覆盖今天：摘要与月份计数一致", async () => {
  const created = await createMember("学年");
  const actor = memberActor(created.member.userId, "req_m3_year");
  const today = FIXED_TODAY;

  await createApprovedRepair(actor, { repairDate: today, durationMinutes: 45 });
  const dashboard = await memberDashboardService.getDashboard(actor, FIXED_NOW);
  assert.equal(dashboard.repairSummary.yearApprovedCount.status, "AVAILABLE");
  assert.equal(dashboard.repairSummary.yearApprovedCount.value, 1);
  assert.equal(dashboard.repairSummary.monthApprovedCount.value, 1);
});
dbTest("M3 他人内部主页不返回未通过记录且裁剪受控字段", async () => {
  const target = await createMember("被查看");
  const viewer = await createMember("查看者");
  const targetActor = memberActor(target.member.userId, "req_m3_target");
  const viewerActor = memberActor(viewer.member.userId, "req_m3_viewer");
  const today = FIXED_TODAY;

  await createApprovedRepair(targetActor, { repairDate: today, durationMinutes: 60 });
  // 目标成员的草稿与待审记录不得出现在他人视图中
  await repairService.createDraft({ idempotencyKey: randomUUID() }, targetActor);

  const internal = await memberProfileService.getInternal(target.member.id, viewerActor);
  assert.equal(internal.recentRepairs.length, 1);
  // 裁剪：不含 userId / 学号 / 班级
  const serialized = JSON.stringify(internal.profile);
  assert.doesNotMatch(serialized, /userId|studentId|className/);
  // 内部视角保留 QQ（成员间可见），但不得暴露账号级 identity 明细。
  assert.doesNotMatch(serialized, /identifierNormalized|identities/);
  // 也不得暴露工作队列、草稿/待审计数或审计明细
  const serializedAll = JSON.stringify(internal);
  assert.doesNotMatch(serializedAll, /workQueue|draftCount|pendingCount|rejectedCount/);
  assert.doesNotMatch(serializedAll, /audit|requestId/);
  // 最近记录只含已通过项：契约里 MemberRecentRepair **不带 status 字段**
  // （带 status 的是工作台的 recentActivity），因此绝不可能泄露未通过状态。
  assert.equal("status" in internal.recentRepairs[0]!, false);
  // 草稿记录确实存在，却未出现在他人可见的最近记录里 —— 证明过滤生效而非恰好为空。
  const draftCount = await getDb().repairRecord.count({
    where: { memberProfileId: target.member.id, status: "DRAFT", deletedAt: null },
  });
  assert.equal(draftCount, 1);
  assert.equal(internal.recentRepairs.length, 1);
});

dbTest("M3 他人主页对不存在、软删除与非有效成员统一返回 404", async () => {
  const viewer = await createMember("枚举者");
  const viewerActor = memberActor(viewer.member.userId, "req_m3_enum");

  // 不存在
  await assert.rejects(
    () => memberProfileService.getInternal(randomUUID(), viewerActor),
    (error) => error instanceof AppError && error.code === "MEMBER_PROFILE_NOT_FOUND",
  );

  // 软删除
  const removed = await createMember("将被软删");
  const db = getDb();
  await db.memberProfile.update({
    where: { id: removed.member.id },
    data: { deletedAt: new Date() },
  });
  await assert.rejects(
    () => memberProfileService.getInternal(removed.member.id, viewerActor),
    (error) => error instanceof AppError && error.code === "MEMBER_PROFILE_NOT_FOUND",
  );

  // 非有效状态
  const inactive = await createMember("将停用");
  await db.memberProfile.update({
    where: { id: inactive.member.id },
    data: { status: "DISABLED" },
  });
  await assert.rejects(
    () => memberProfileService.getInternal(inactive.member.id, viewerActor),
    (error) => error instanceof AppError && error.code === "MEMBER_PROFILE_NOT_FOUND",
  );
});

dbTest("M3 技能列表与工作台响应均不含 QQ", async () => {
  const skills = await skillService.listActive();
  assert.doesNotMatch(JSON.stringify(skills), /qq|externalId|identity/i);

  const created = await createMember("隐私");
  const actor = memberActor(created.member.userId, "req_m3_privacy");
  // self 视图保留 QQ（受保护详情），但 summary 视图不保留
  const self = await memberProfileService.getSelf(actor);
  assert.equal(typeof self.profile.qq, "string");
  const dashboard = await memberDashboardService.getDashboard(actor);
  assert.doesNotMatch(JSON.stringify(dashboard), /"qq"/);
});

// ---------------------------------------------------------------------------
// 软删除过滤
// ---------------------------------------------------------------------------

dbTest("M3 技能仓库默认排除软删除技能", async () => {
  const db = getDb();
  const created = await createMember("技能软删");
  const actor = memberActor(created.member.userId, "req_m3_skill_softdelete");
  const skills = await skillService.listActive();
  const target = skills[0]!;
  const current = await memberProfileService.getSelf(actor);
  await memberProfileService.updateSkills(
    { skillIds: [target.id], profileVersion: current.profile.version },
    actor,
  );

  await db.skill.update({ where: { id: target.id }, data: { deletedAt: new Date() } });
  try {
    const memberSkills = await skillRepository.listMemberSkills(created.member.id);
    assert.equal(memberSkills.length, 0, "软删除技能不得出现在成员技能列表");
    const active = await skillService.listActive();
    assert.equal(
      active.some((skill) => skill.id === target.id),
      false,
    );
  } finally {
    await db.skill.update({ where: { id: target.id }, data: { deletedAt: null } });
  }
});

// ---------------------------------------------------------------------------
// HTTP 契约：统一信封、私有缓存与字段固定
// ---------------------------------------------------------------------------

/**
 * 直接调用路由处理函数，而不是起一个 next server。
 *
 * 本仓库没有 HTTP 测试基础设施，而 M3 的契约风险集中在「信封 + 缓存头 + 字段集」，
 * 这三者都由 `apiSuccess` / 路由模块决定，因此直接 import 路由并传入 `Request`
 * 就能覆盖真实行为，且不引入新的依赖或端口。
 */
async function createSessionToken(userId: string): Promise<string> {
  const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  const now = new Date();
  // `memberService.create` 会按开户流程把新账号标为「必须改密」，
  // 而 `authenticateRequest` 对这种账号一律抛 PASSWORD_CHANGE_REQUIRED (403)。
  // 这里模拟「已完成首次改密」的正常成员，才能测到真正的业务分支。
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

async function callRoute(
  handler: (request: Request, context?: never) => Promise<Response>,
  url: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: Record<string, unknown>; cacheControl: string | null }> {
  const parsed = new URL(url);
  const request = new Request(url, {
    method: init.method ?? "GET",
    headers: {
      // 写接口会走 assertSameOrigin()，它只认 APP_BASE_URL 白名单，见 sameOriginHeaders()。
      ...sameOriginHeaders(),
      "x-forwarded-host": parsed.host,
      host: parsed.host,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const response = await handler(request);
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, json, cacheControl: response.headers.get("cache-control") };
}

dbTest("M3 受保护接口无 Cookie 时返回 401 且不泄漏任何字段", async () => {
  const { GET } = await import("../../src/app/api/v1/member/dashboard/route");
  const result = await callRoute(GET, "http://localhost/api/v1/member/dashboard");

  assert.equal(result.status, 401);
  assert.equal(result.json.success, false);
  const error = result.json.error as { code: string };
  assert.equal(error.code, "UNAUTHENTICATED");
  // 失败响应也必须带 requestId，便于按请求追踪。
  assert.equal(typeof (result.json.meta as { requestId: string }).requestId, "string");
  // 未认证响应绝不能携带业务字段。
  assert.equal("data" in result.json, false);
});

dbTest("M3 成员接口响应信封固定为 success/data/meta 且带私有缓存头", async () => {
  const created = await createMember("信封");
  const token = await createSessionToken(created.member.userId);

  const { GET: dashboardGET } = await import("../../src/app/api/v1/member/dashboard/route");
  const result = await callRoute(dashboardGET, "http://localhost/api/v1/member/dashboard", {
    headers: { cookie: `pc_hospital_session=${token}` },
  });

  assert.equal(result.status, 200);
  assert.equal(result.json.success, true);
  // 成员数据一律私有，禁止共享缓存（任务书 §10.5）。
  assert.equal(result.cacheControl, "private, no-store");

  const data = result.json.data as Record<string, unknown>;
  // 字段集必须与冻结契约逐字一致，多一个字段都可能泄漏内部信息。
  // `degraded` 是 M3 修订后新增的显式契约字段：列出加载失败的区块，
  // 用于页面做「局部错误」而不是整页失败（任务书 §12.1）。
  assert.deepEqual(Object.keys(data).sort(), [
    "degraded",
    "favorites",
    "notifications",
    "pendingServes",
    "profile",
    "ranking",
    "recentActivity",
    "recentRepairs",
    "repairSummary",
    "workQueue",
  ]);
  // 全部成功时降级清单为空 —— 不能拿它当「有区块失败」的常驻标记。
  assert.deepEqual(data.degraded, []);
  // 摘要视图不得出现 QQ / userId。
  assert.doesNotMatch(JSON.stringify(data), /"qq"|"userId"|"studentId"|"className"/);
  const notifications = data.notifications as {
    available: boolean;
    unreadCount: number;
    latest: unknown[];
  };
  const favorites = data.favorites as { available: boolean; count: number; latest: unknown[] };
  assert.equal(notifications.available, true);
  assert.equal(typeof notifications.unreadCount, "number");
  assert.equal(Array.isArray(notifications.latest), true);
  assert.equal(favorites.available, true);
  assert.equal(typeof favorites.count, "number");
  assert.equal(Array.isArray(favorites.latest), true);
  // M5 排行接入后契约稳定：字段集仍为最小集合，且不含任何身份字段。
  const ranking = data.ranking as {
    available: boolean;
    status: string | null;
    scope: string;
    metric: string;
    leaders: unknown[];
    currentMember: unknown;
  };
  assert.equal(ranking.available, true);
  assert.equal(ranking.scope, "ACADEMIC_YEAR");
  assert.equal(ranking.metric, "REPAIR_COUNT");
  assert.equal(Array.isArray(ranking.leaders), true);
  assert.deepEqual(Object.keys(ranking).sort(), [
    "available",
    "currentMember",
    "generatedAt",
    "leaders",
    "metric",
    "scope",
  ]);
});

dbTest("M3 工作台只返回本人待补单，并带继续填写字段", async () => {
  const owner = await createMember("待补单本人");
  const other = await createMember("待补单他人");
  const own = await createPendingServe(owner.member.id, "本人", "0001");
  const later = await createPendingServe(
    owner.member.id,
    "较新",
    "0004",
    new Date(FIXED_NOW.getTime() + 60 * 1000),
  );
  const otherPending = await createPendingServe(other.member.id, "他人", "0002");
  const removed = await createPendingServe(owner.member.id, "已删除", "0003");
  await getDb().repairActivityRegistration.update({
    where: { id: removed.registration.id },
    data: { deletedAt: FIXED_NOW },
  });
  const removedActivity = await createPendingServe(owner.member.id, "活动已删除", "0005");
  await getDb().repairActivity.update({
    where: { id: removedActivity.activity.id },
    data: { deletedAt: FIXED_NOW },
  });
  const recorded = await createPendingServe(owner.member.id, "已建单", "0006");
  const draft = await repairService.createDraft(
    { idempotencyKey: randomUUID() },
    memberActor(owner.member.userId, "req_m3_pending_record"),
  );
  await getDb().repairActivityRegistration.update({
    where: { id: recorded.registration.id },
    data: { repairRecordId: draft.id },
  });

  try {
    const dashboard = await memberDashboardService.getDashboard(
      memberActor(owner.member.userId, "req_m3_pending_serve"),
      FIXED_NOW,
    );
    assert.deepEqual(
      dashboard.pendingServes.map((pending) => pending.registrationId),
      [later.registration.id, own.registration.id],
      "待补单按接待时间倒序，并排除已删除、活动已删除与已建单记录",
    );
    const item = dashboard.pendingServes[1];
    assert.equal(item.name, "M3 待补单客户");
    assert.equal(item.activityId, own.activity.id);
    assert.equal(item.activityTitle, own.activity.title);
    assert.equal(item.activityAt, FIXED_NOW.toISOString());
    assert.equal(
      dashboard.pendingServes.some(
        (pending) => pending.registrationId === otherPending.registration.id,
      ),
      false,
      "不能返回其他成员的待补单",
    );
    assert.equal(
      dashboard.pendingServes.some((pending) => pending.registrationId === removed.registration.id),
      false,
      "已删除的待补单不能返回",
    );
    assert.equal(
      dashboard.pendingServes.some(
        (pending) => pending.registrationId === removedActivity.registration.id,
      ),
      false,
      "活动已软删除的待补单不能返回",
    );
    assert.equal(
      dashboard.pendingServes.some(
        (pending) => pending.registrationId === recorded.registration.id,
      ),
      false,
      "已建单的待补单不能返回",
    );
    assert.equal(dashboard.degraded.includes("pendingServes"), false);
  } finally {
    const activityIds = [
      own.activity.id,
      later.activity.id,
      otherPending.activity.id,
      removed.activity.id,
      removedActivity.activity.id,
      recorded.activity.id,
    ];
    await getDb().repairActivityRegistration.deleteMany({
      where: { activityId: { in: activityIds } },
    });
    // 时间线与参与人先于草稿删除（外键 Restrict），避免把 M3 前缀的 DRAFT 留在测试库。
    await getDb().repairTimelineEvent.deleteMany({ where: { repairRecordId: draft.id } });
    await getDb().repairRecordParticipant.deleteMany({ where: { repairRecordId: draft.id } });
    await getDb().repairRecord.deleteMany({ where: { id: draft.id } });
    await getDb().repairActivity.deleteMany({ where: { id: { in: activityIds } } });
  }
});

dbTest("M3 越权字段被拒而不是被静默忽略", async () => {
  const created = await createMember("越权");
  const token = await createSessionToken(created.member.userId);

  const actor = memberActor(created.member.userId, "req_m3_extra_field");
  const current = await memberProfileService.getSelf(actor);

  const { PATCH } = await import("../../src/app/api/v1/member/profile/route");
  const result = await callRoute(PATCH, "http://localhost/api/v1/member/profile", {
    method: "PATCH",
    headers: { cookie: `pc_hospital_session=${token}` },
    body: { nickname: "越权测试", version: current.profile.version, realName: "不应被接受" },
  });

  assert.equal(result.status, 400);
  assert.equal(result.json.success, false);
  // 关键：实名必须保持原值，越权字段不能悄悄生效。
  const after = await memberProfileService.getSelf(actor);
  assert.equal(after.profile.realName, "M3 越权");
});

dbTest("M3 学号与班级经 HTTP 自助更新，QQ 仍是受控字段", async () => {
  const created = await createMember("HTTP 学号");
  const token = await createSessionToken(created.member.userId);
  const actor = memberActor(created.member.userId, "req_m3_http_identity");
  const current = await memberProfileService.getSelf(actor);

  const { PATCH } = await import("../../src/app/api/v1/member/profile/route");
  const accepted = await callRoute(PATCH, "http://localhost/api/v1/member/profile", {
    method: "PATCH",
    headers: { cookie: `pc_hospital_session=${token}` },
    body: { studentId: "20231234", className: "电子 231", version: current.profile.version },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const data = accepted.json.data as {
    version: number;
    profile: { studentId: string | null; className: string | null; qq: string | null };
  };
  assert.equal(data.profile.studentId, "20231234");
  assert.equal(data.profile.className, "电子 231");
  assert.equal(data.version, current.profile.version + 1);

  const rejected = await callRoute(PATCH, "http://localhost/api/v1/member/profile", {
    method: "PATCH",
    headers: { cookie: `pc_hospital_session=${token}` },
    body: { studentId: "20239999", qq: "123456", version: data.version },
  });
  assert.equal(rejected.status, 400);
  // 学号 / 班级不可清空：null、空串、纯空白都返回 400
  for (const body of [
    { studentId: null, version: data.version },
    { studentId: "   ", version: data.version },
    { className: "", version: data.version },
    { className: "  ", version: data.version },
  ]) {
    const rejectedClear = await callRoute(PATCH, "http://localhost/api/v1/member/profile", {
      method: "PATCH",
      headers: { cookie: `pc_hospital_session=${token}` },
      body,
    });
    assert.equal(rejectedClear.status, 400, JSON.stringify(body));
  }
  const invalidType = await callRoute(PATCH, "http://localhost/api/v1/member/profile", {
    method: "PATCH",
    headers: { cookie: `pc_hospital_session=${token}` },
    body: { studentId: 20231234, version: data.version },
  });
  assert.equal(invalidType.status, 400);
  const invalidError = invalidType.json.error as { fieldErrors?: Record<string, string[]> };
  assert.ok(invalidError.fieldErrors?.studentId?.length);
  const after = await memberProfileService.getSelf(actor);
  assert.equal(after.profile.studentId, "20231234");
  assert.equal(after.profile.className, "电子 231");
  assert.equal(after.profile.qq, current.profile.qq);
  assert.equal(after.profile.version, data.version);
});

// ---------------------------------------------------------------------------
// Code review 回归：本次修复的四处缺陷
//
// 这些用例是对抗性的：如果拿掉修复，它们必须失败。
// ---------------------------------------------------------------------------

dbTest("回归：个人主页摘要与工作台使用同一日期口径（本月/本学年不再恒为空）", async () => {
  const created = await createMember("主页口径");
  const actor = memberActor(created.member.userId, "req_m3_profile_range");
  const today = FIXED_TODAY;

  await createApprovedRepair(actor, { repairDate: today, durationMinutes: 50 });

  const self = await memberProfileService.getSelf(actor, FIXED_NOW);
  const dashboard = await memberDashboardService.getDashboard(actor, FIXED_NOW);

  // 修复前：listMemberRepairSummary 未传区间 → month 恒为 0、学年计数恒为 UNAVAILABLE。
  assert.equal(self.repairSummary.monthApprovedCount.value, 1, "个人主页本月计数必须真实");
  assert.equal(self.repairSummary.yearApprovedCount.status, "AVAILABLE");
  assert.equal(self.repairSummary.yearApprovedCount.value, 1, "个人主页学年计数必须真实");

  // 两个入口的日期口径必须完全一致（同一次调用窗口内）。
  assert.deepEqual(
    self.repairSummary.monthApprovedCount,
    dashboard.repairSummary.monthApprovedCount,
  );
  assert.deepEqual(self.repairSummary.yearApprovedCount, dashboard.repairSummary.yearApprovedCount);

  // 他人内部主页走同一条修复路径，同样不得退回 0 / UNAVAILABLE。
  const viewer = await createMember("主页口径查看者");
  const viewerActor = memberActor(viewer.member.userId, "req_m3_profile_range_viewer");
  const internal = await memberProfileService.getInternal(
    created.member.id,
    viewerActor,
    FIXED_NOW,
  );
  assert.equal(internal.repairSummary.monthApprovedCount.value, 1);
  assert.equal(internal.repairSummary.yearApprovedCount.value, 1);
});

dbTest("回归：技能审计 before 记录的是移除前的真实集合，而不是空数组", async () => {
  const created = await createMember("审计集合");
  const actor = memberActor(created.member.userId, "req_m3_audit_before");
  const active = await skillService.listActive();
  const [a, b, c] = active;
  assert.ok(a && b && c, "Seed 技能不足以覆盖该用例");

  const { PUT } = await import("../../src/app/api/v1/member/profile/skills/route");
  const token = await createSessionToken(created.member.userId);

  async function putSkills(skillIds: string[]): Promise<void> {
    const current = await memberProfileService.getSelf(actor);
    const result = await callRoute(PUT, "http://localhost/api/v1/member/profile/skills", {
      method: "PUT",
      headers: { cookie: `pc_hospital_session=${token}` },
      body: { skillIds, profileVersion: current.profile.version },
    });
    assert.equal(result.status, 200, JSON.stringify(result.json));
  }

  // 第一次：关联 a + b
  await putSkills([a.id, b.id]);
  // 第二次：只留 a，移除 b 并新增 c
  await putSkills([a.id, c.id]);

  const audits = await getDb().auditLog.findMany({
    where: { action: "MEMBER_SKILLS_UPDATED", targetId: created.member.id },
    orderBy: { createdAt: "asc" },
  });
  assert.equal(audits.length, 2);

  const second = audits[1];
  const before = (second.beforeSummary as { skillCodes?: string[] } | null)?.skillCodes ?? [];
  const after = (second.afterSummary as { skillCodes?: string[] } | null)?.skillCodes ?? [];

  // 修复前 beforeCodes 从只含 desired 的 skillRows 过滤 → 恒为 []。
  assert.equal(before.length, 2, `before 必须包含变更前的两个技能，实际 ${JSON.stringify(before)}`);
  assert.deepEqual([...before].sort(), [a.code, b.code].sort());
  assert.deepEqual([...after].sort(), [a.code, c.code].sort());
  // b 属于「被移除」的旧技能，必须出现在 before 而不在 after。
  assert.equal(before.includes(b.code), true);
  assert.equal(after.includes(b.code), false);

  // 幂等重放：集合未变时 before 与 after 相同，且不产生多余审计。
  await putSkills([a.id, c.id]);
  const replayAudits = await getDb().auditLog.findMany({
    where: { action: "MEMBER_SKILLS_UPDATED", targetId: created.member.id },
    orderBy: { createdAt: "asc" },
  });
  const last = replayAudits[replayAudits.length - 1];
  const replayBefore = (last.beforeSummary as { skillCodes?: string[] } | null)?.skillCodes ?? [];
  assert.deepEqual([...replayBefore].sort(), [a.code, c.code].sort());
});

dbTest("issue #68：成员自建标签——同名复用同一行，已被停用的同名标签明确拒绝", async () => {
  const created = await createMember("自建标签");
  const token = await createSessionToken(created.member.userId);
  const { POST } = await import("../../src/app/api/v1/skills/route");
  const name = `M3 自建标签 ${randomUUID().slice(0, 8)}`;
  let skillId = "";

  async function create(): Promise<{ status: number; json: Record<string, unknown> }> {
    return callRoute(POST, "http://localhost/api/v1/skills", {
      method: "POST",
      headers: { cookie: `pc_hospital_session=${token}` },
      body: { name },
    });
  }

  try {
    const first = await create();
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const skill = first.json.data as { id: string; code: string; name: string; isActive: boolean };
    skillId = skill.id;
    assert.equal(skill.name, name);
    // 中文名称走 `stableCodeFromName` 的哈希分支：标识由服务端生成，成员不填。
    assert.match(skill.code, /^SK_[0-9A-F]{8}$/);
    assert.equal(skill.isActive, true);
    // 新标签必须立刻出现在成员可选项里（这正是「自建」的用处）。
    const active = await skillService.listActive();
    assert.ok(
      active.some((row) => row.id === skill.id),
      "自建标签必须出现在 listActive()",
    );

    // 同名再次提交：复用同一行，既不新增行也不重复写审计（成员重复点击不该攒出同名标签）。
    const again = await create();
    assert.equal(again.status, 201, JSON.stringify(again.json));
    assert.equal((again.json.data as { id: string }).id, skill.id);
    assert.equal(await getDb().skill.count({ where: { name } }), 1);
    assert.equal(
      await getDb().auditLog.count({ where: { action: "skill.created", targetId: skill.id } }),
      1,
    );

    // 停用后同名必须拒绝：成员不能靠重新输入同一个名字把管理员停用的标签复活。
    await getDb().skill.update({ where: { id: skill.id }, data: { isActive: false } });
    const rejected = await create();
    assert.equal(rejected.status, 409, JSON.stringify(rejected.json));
    assert.equal((rejected.json.error as { code: string }).code, "SKILL_INACTIVE");
  } finally {
    // 自建标签不在 `prepareFixtures()` 的前缀清理范围内（它只按 realName 前缀删成员数据），
    // 必须在这里自己收尾：否则第二轮会直接命中「已停用同名」分支，用例变成假失败。
    if (skillId) {
      await getDb().auditLog.deleteMany({ where: { targetType: "Skill", targetId: skillId } });
    }
    await getDb().skill.deleteMany({ where: { name } });
  }
});

dbTest("回归：单路查询失败只降级该区块，其余区块照常返回真实数据", async () => {
  const created = await createMember("局部降级");
  const actor = memberActor(created.member.userId, "req_m3_degrade");
  const today = FIXED_TODAY;
  await createApprovedRepair(actor, { repairDate: today, durationMinutes: 20 });

  // `collectSections` 是 provider 收敛 `allSettled` 结果的纯函数出口，
  // 直接喂入「一路 rejected、三路 fulfilled」即可验证降级语义，
  // 不需要 monkey-patch ESM 模块（那在 ESM 下不可行）。
  const { collectSections, resolveMemberRanges } =
    await import("../../src/features/member-dashboard/member-overview-provider");

  const summary = {
    totalApprovedCount: { value: 1, status: "AVAILABLE" as const },
    yearApprovedCount: { value: 1, status: "AVAILABLE" as const },
    monthApprovedCount: { value: 1, status: "AVAILABLE" as const },
    totalApprovedDurationMinutes: { value: 20, status: "AVAILABLE" as const },
    source: "M2_APPROVED_REPAIRS" as const,
    generatedAt: new Date().toISOString(),
  };
  const repairs: never[] = [];
  const activity: never[] = [];

  const sections = collectSections([
    { status: "fulfilled", value: summary },
    { status: "fulfilled", value: repairs },
    { status: "fulfilled", value: activity },
    { status: "rejected", reason: Object.assign(new Error("boom"), { code: "DB_UNAVAILABLE" }) },
  ]);

  // 关键：一路失败不得让另外三路一起变成错误（这正是 `Promise.all` 的行为）。
  assert.equal(sections.allFailed, false);
  assert.equal(sections.repairSummary.status, "ready");
  assert.equal(sections.recentRepairs.status, "ready");
  assert.equal(sections.recentActivity.status, "ready");
  assert.equal(sections.workQueue.status, "failed");
  // 失败区块不携带数据，且错误码被收敛为稳定字符串。
  assert.deepEqual(sections.workQueue, { status: "failed", code: "DB_UNAVAILABLE" });
  if (sections.repairSummary.status === "ready") {
    assert.deepEqual(sections.repairSummary.data, summary);
  }

  // 全失败时才置 allFailed，供页面整块报错。
  const allBad = collectSections([
    { status: "rejected", reason: new Error("x") },
    { status: "rejected", reason: new Error("x") },
    { status: "rejected", reason: new Error("x") },
    { status: "rejected", reason: new Error("x") },
  ]);
  assert.equal(allBad.allFailed, true);
  // 非 AppError 的异常也要收敛成稳定码，不能把原始 message 透给前端。
  assert.deepEqual(allBad.repairSummary, { status: "failed", code: "OVERVIEW_SECTION_FAILED" });

  // 真实调用路径：全部成功时 degraded 为空。
  const { loadMemberOverview } =
    await import("../../src/features/member-dashboard/member-overview-provider");
  const overview = await loadMemberOverview({
    memberProfileId: created.member.id,
    now: FIXED_NOW,
    recentLimit: 5,
  });
  assert.equal(overview.allFailed, false);
  assert.equal(overview.repairSummary.status, "ready");
  assert.equal(overview.workQueue.status, "ready");
  assert.equal(overview.recentRepairs.status, "ready");
  assert.equal(overview.recentActivity.status, "ready");
  // 日期口径解析在工作台与个人主页之间必须一致。
  const ranges = resolveMemberRanges(FIXED_NOW);
  assert.ok(ranges.monthRange.endExclusive > ranges.monthRange.startInclusive);
  assert.ok(ranges.yearRange.endExclusive > ranges.yearRange.startInclusive);

  const dashboard = await memberDashboardService.getDashboard(actor, FIXED_NOW);
  assert.deepEqual(dashboard.degraded, []);
  assert.equal(dashboard.repairSummary.monthApprovedCount.value, 1);
});
