import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import ExcelJS from "exceljs";

import { GET as statsCountRoute } from "../../src/app/api/v1/admin/members/repair-stats/route";
import { GET as statsExportRoute } from "../../src/app/api/v1/admin/members/repair-stats/export/route";
import { POST as attendanceExportRoute } from "../../src/app/api/v1/admin/repair-activities/attendance-export/route";
import { memberRepairStatsExportService } from "../../src/features/admin/member-stats-export-service";
import { repairActivityAttendanceExportService } from "../../src/features/admin/repair-activity-attendance-export-service";
import { repairExportService } from "../../src/features/admin/repair-export-service";
import { repairActivityService } from "../../src/features/repair-activities/repair-activity-service";
import { AppError } from "../../src/lib/api/errors";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import { ATTENDANCE_EXPORT_MAX_ACTIVITIES, type AuthorizedActor } from "../../src/types/contracts";
import { integrationTestsEnabled } from "./db-guard";
import { sameOriginHeaders, sessionCookie } from "./http-harness";

const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;

/**
 * 导出重构（issue #441 / #442 / #443）的真实库验证。
 *
 * 夹具一律走独立 UUID 段 `e4410000-…` 与前缀 "EXP441 "，清理按这两者限定；
 * 业务断言只挑自己的成员 / 活动行，避免受测试库里其他夹具影响。
 */
const PREFIX = "e4410000-0000-4000-8000-";
const id = (n: number) => `${PREFIX}${String(n).padStart(12, "0")}`;

const ADMIN_USER_ID = id(1);
const MEMBER_USER_1 = id(2);
const MEMBER_USER_2 = id(3);
const MEMBER_USER_3 = id(4);
const PROFILE_1 = id(11);
const PROFILE_2 = id(12);
const PROFILE_3 = id(13);
const RECORD_MAR_APPROVED = id(20);
const RECORD_MAR_REJECTED = id(21);
const RECORD_FEB_APPROVED = id(22);
const ACT_MAR = id(30);
const ACT_FEB = id(31);
const ACT_ZERO = id(32);
const ACT_DELETED = id(33);

const FIXTURE_USER_IDS = [ADMIN_USER_ID, MEMBER_USER_1, MEMBER_USER_2, MEMBER_USER_3];
const FIXTURE_PROFILE_IDS = [PROFILE_1, PROFILE_2, PROFILE_3];
const FIXTURE_RECORD_IDS = [RECORD_MAR_APPROVED, RECORD_MAR_REJECTED, RECORD_FEB_APPROVED];
const FIXTURE_ACTIVITY_IDS = [ACT_MAR, ACT_FEB, ACT_ZERO, ACT_DELETED];

function adminActor(requestId: string): AuthorizedActor {
  return {
    actorType: "USER",
    userId: ADMIN_USER_ID,
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(["ADMIN"]),
    requestId,
  };
}

async function cleanupFixtures(): Promise<void> {
  const db = getDb();
  await db.auditLog.deleteMany({
    where: {
      OR: [
        { actorUserId: { in: FIXTURE_USER_IDS } },
        { targetId: { in: [...FIXTURE_USER_IDS, ...FIXTURE_PROFILE_IDS] } },
      ],
    },
  });
  await db.repairRecordParticipant.deleteMany({
    where: {
      OR: [
        { repairRecordId: { in: FIXTURE_RECORD_IDS } },
        { memberProfileId: { in: FIXTURE_PROFILE_IDS } },
      ],
    },
  });
  await db.repairRecord.deleteMany({ where: { id: { in: FIXTURE_RECORD_IDS } } });
  await db.repairActivityAttendance.deleteMany({
    where: {
      OR: [
        { activityId: { in: FIXTURE_ACTIVITY_IDS } },
        { memberProfileId: { in: FIXTURE_PROFILE_IDS } },
      ],
    },
  });
  await db.repairActivity.deleteMany({ where: { id: { in: FIXTURE_ACTIVITY_IDS } } });
  await db.memberProfile.deleteMany({ where: { id: { in: FIXTURE_PROFILE_IDS } } });
  await db.authSession.deleteMany({ where: { userId: { in: FIXTURE_USER_IDS } } });
  await db.userRole.deleteMany({ where: { userId: { in: FIXTURE_USER_IDS } } });
  await db.passwordCredential.deleteMany({ where: { userId: { in: FIXTURE_USER_IDS } } });
  await db.userIdentity.deleteMany({ where: { userId: { in: FIXTURE_USER_IDS } } });
  await db.user.deleteMany({ where: { id: { in: FIXTURE_USER_IDS } } });
}

async function prepareFixtures(): Promise<void> {
  await cleanupFixtures();
  const db = getDb();
  const now = new Date();
  for (const [userId, displayName] of [
    [ADMIN_USER_ID, "EXP441 管理员"],
    [MEMBER_USER_1, "EXP441 成员甲"],
    [MEMBER_USER_2, "EXP441 成员乙"],
    [MEMBER_USER_3, "EXP441 已删除成员"],
  ] as const) {
    await db.user.create({
      data: { id: userId, status: "ACTIVE", displayName, createdAt: now, updatedAt: now },
    });
  }
  for (const [profileId, userId, realName, nickname, studentId, className] of [
    [PROFILE_1, MEMBER_USER_1, "EXP441 成员甲", "甲昵称", "20290001", "计科291"],
    [PROFILE_2, MEMBER_USER_2, "EXP441 成员乙", "乙昵称", "20290002", "计科292"],
  ] as const) {
    await db.memberProfile.create({
      data: {
        id: profileId,
        userId,
        realName,
        nickname,
        studentId,
        className,
        department: "REPAIR",
        status: "ACTIVE",
        joinedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  await db.memberProfile.create({
    data: {
      id: PROFILE_3,
      userId: MEMBER_USER_3,
      realName: "EXP441 已删除成员",
      nickname: "删昵称",
      studentId: "20290003",
      className: "计科293",
      department: "REPAIR",
      status: "ACTIVE",
      deletedAt: now,
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  });
  for (const [recordId, profileId, repairDate, durationMinutes, status, key] of [
    [RECORD_MAR_APPROVED, PROFILE_1, "2029-03-15", 45, "APPROVED", "EXP441-record-1"],
    [RECORD_MAR_REJECTED, PROFILE_2, "2029-03-20", 60, "REJECTED", "EXP441-record-2"],
    [RECORD_FEB_APPROVED, PROFILE_1, "2029-02-10", 30, "APPROVED", "EXP441-record-3"],
  ] as const) {
    await db.repairRecord.create({
      data: {
        id: recordId,
        memberProfileId: profileId,
        repairDate: new Date(`${repairDate}T00:00:00.000Z`),
        durationMinutes,
        status,
        result: status === "APPROVED" ? "COMPLETED" : null,
        createRequestKey: key,
        submittedAt: now,
        reviewedAt: status === "APPROVED" || status === "REJECTED" ? now : null,
        createdAt: now,
        updatedAt: now,
      },
    });
    await db.repairRecordParticipant.create({
      data: {
        id: id(100 + Number(recordId.slice(-2))),
        repairRecordId: recordId,
        memberProfileId: profileId,
        sortOrder: 0,
        createdAt: now,
      },
    });
  }
  for (const [activityId, title, activityAt, deletedAt] of [
    [ACT_MAR, "EXP441 三月活动", "2029-03-15T01:00:00.000Z", null],
    [ACT_FEB, "EXP441 二月活动", "2029-02-10T10:30:00.000Z", null],
    [ACT_ZERO, "EXP441 零出勤活动", "2029-03-22T02:00:00.000Z", null],
    [ACT_DELETED, "EXP441 已删除活动", "2029-03-16T02:00:00.000Z", "2029-03-17T00:00:00.000Z"],
  ] as const) {
    await db.repairActivity.create({
      data: {
        id: activityId,
        title,
        activityAt: new Date(activityAt),
        capacity: 10,
        signupOpensAt: new Date("2029-01-01T00:00:00.000Z"),
        signupClosesAt: new Date("2029-02-01T00:00:00.000Z"),
        createdBy: ADMIN_USER_ID,
        deletedAt: deletedAt ? new Date(deletedAt) : null,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  for (const [attendanceId, activityId, profileId, checkedInAt] of [
    [id(200), ACT_MAR, PROFILE_1, "2029-03-15T01:05:00.000Z"],
    [id(201), ACT_FEB, PROFILE_1, "2029-02-10T10:31:00.000Z"],
    [id(202), ACT_FEB, PROFILE_2, "2029-02-10T10:32:00.000Z"],
    [id(203), ACT_DELETED, PROFILE_1, "2029-03-16T02:05:00.000Z"],
    [id(204), ACT_MAR, PROFILE_3, "2029-03-15T01:06:00.000Z"],
  ] as const) {
    await db.repairActivityAttendance.create({
      data: {
        id: attendanceId,
        activityId,
        memberProfileId: profileId,
        checkedInAt: new Date(checkedInAt),
      },
    });
  }
}

let adminCookie = "";

before(async () => {
  if (!enabled) return;
  await prepareFixtures();
  adminCookie = await sessionCookie(ADMIN_USER_ID, "ADMIN");
});

after(async () => {
  if (!enabled) return;
  try {
    await cleanupFixtures();
  } finally {
    await disconnectDb();
  }
});

function decodeCsv(bytes: Uint8Array): string[] {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).replace(/^\uFEFF/, "");
  return text.trimEnd().split("\r\n");
}

dbTest("成员维修统计导出：零值成员补 0、排序、日期口径（维修与出勤）、审计与字段裁剪", async () => {
  const all = await memberRepairStatsExportService.export(
    {},
    "CSV",
    adminActor("req_exp441_stats_all"),
  );
  assert.equal(all.format, "CSV");
  assert.match(all.fileName, /^member-repair-stats-.*\.csv$/);
  assert.equal(all.contentType.startsWith("text/csv"), true);
  const lines = decodeCsv(all.body);
  assert.equal(
    lines[0],
    "真实姓名,昵称,学号,班级,部门,成员 ID,参与维修次数,维修时长合计（分钟）,活动出勤次数",
  );
  assert.equal(all.rowCount, lines.length - 1);
  const line1 = lines.find((line) => line.includes(PROFILE_1));
  const line2 = lines.find((line) => line.includes(PROFILE_2));
  assert.ok(line1 && line2, "导出应包含两名夹具成员");
  // 甲：两条 APPROVED（3 月 + 2 月）共 75 分钟；出勤 2 场（已删除活动不计）。
  assert.deepEqual(line1.split(","), [
    "EXP441 成员甲",
    "甲昵称",
    "20290001",
    "计科291",
    "维修部",
    PROFILE_1,
    "2",
    "75",
    "2",
  ]);
  // 乙：唯一记录被驳回 → 维修计 0；只出勤 2 月活动 1 场。
  assert.deepEqual(line2.split(","), [
    "EXP441 成员乙",
    "乙昵称",
    "20290002",
    "计科292",
    "维修部",
    PROFILE_2,
    "0",
    "0",
    "1",
  ]);
  assert.ok(lines.indexOf(line1) < lines.indexOf(line2), "按参与维修次数降序");

  const march = await memberRepairStatsExportService.export(
    {
      repairDateFrom: "2029-03-01",
      repairDateTo: "2029-03-31",
      fields: ["attendanceCount", "realName", "studentId"],
    },
    "CSV",
    adminActor("req_exp441_stats_march"),
  );
  const marchLines = decodeCsv(march.body);
  assert.equal(marchLines[0], "真实姓名,学号,活动出勤次数");
  const march1 = marchLines.find((line) => line.includes("EXP441 成员甲"));
  const march2 = marchLines.find((line) => line.includes("EXP441 成员乙"));
  assert.ok(march1 && march2);
  assert.deepEqual(march1.split(","), ["EXP441 成员甲", "20290001", "1"]);
  assert.deepEqual(march2.split(","), ["EXP441 成员乙", "20290002", "0"]);

  const audit = await getDb().auditLog.findFirstOrThrow({
    where: { action: "member.repair_stats_exported", requestId: "req_exp441_stats_march" },
  });
  assert.equal(audit.targetType, "MemberRepairStatsExport");
  const summary = audit.afterSummary as {
    rowCount: number;
    fields: string[];
    repairDateFrom: string;
    repairDateTo: string;
  };
  assert.equal(summary.rowCount, march.rowCount);
  assert.deepEqual(summary.fields, ["realName", "studentId", "attendanceCount"]);
  assert.equal(summary.repairDateFrom, "2029-03-01");
  assert.equal(summary.repairDateTo, "2029-03-31");

  await assert.rejects(
    () =>
      memberRepairStatsExportService.export(
        { fields: ["realName", "unknown"] },
        "CSV",
        adminActor("req_exp441_stats_bad_field"),
      ),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
});

dbTest("维修明细导出：自选字段裁剪、默认 12 列与真实姓名/昵称口径", async () => {
  const picked = await repairExportService.export(
    {
      memberId: PROFILE_1,
      status: "APPROVED",
      fields: ["memberName", "memberNickname", "participantNames", "participantNicknames"],
    },
    "CSV",
    adminActor("req_exp441_repair_fields"),
  );
  assert.equal(picked.rowCount, 2);
  const lines = decodeCsv(picked.body);
  assert.equal(lines[0], "维修成员,维修成员昵称,参与成员,参与成员昵称");
  assert.ok(lines.slice(1).every((line) => line === "EXP441 成员甲,甲昵称,EXP441 成员甲,甲昵称"));
  const audit = await getDb().auditLog.findFirstOrThrow({
    where: { action: "repair.exported", requestId: "req_exp441_repair_fields" },
  });
  assert.deepEqual((audit.afterSummary as { fields: string[] }).fields, [
    "memberName",
    "memberNickname",
    "participantNames",
    "participantNicknames",
  ]);

  const fallback = await repairExportService.export(
    { memberId: PROFILE_1, status: "APPROVED" },
    "CSV",
    adminActor("req_exp441_repair_default"),
  );
  const header = decodeCsv(fallback.body)[0]!;
  assert.equal(header.split(",").length, 12);
  assert.equal(header.includes("昵称"), false);
});

dbTest("活动出勤导出：双 Sheet、0 人活动保留、成员去重计数、字段裁剪与审计", async () => {
  const result = await repairActivityAttendanceExportService.export(
    { activityIds: [ACT_MAR, ACT_FEB, ACT_ZERO] },
    "XLSX",
    adminActor("req_exp441_att_full"),
  );
  assert.match(result.fileName, /^repair-activity-attendance-.*\.xlsx$/);
  assert.equal(result.sheet1RowCount, 2);
  assert.equal(result.sheet2RowCount, 3);
  assert.equal(result.rowCount, 5);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.body.buffer);
  assert.deepEqual(
    workbook.worksheets.map((sheet) => sheet.name),
    ["按成员", "按活动"],
  );

  const sheet1 = workbook.getWorksheet("按成员")!;
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((column) => sheet1.getRow(1).getCell(column).value),
    ["真实姓名", "昵称", "成员 ID", "出勤次数", "出勤活动 ID 列表"],
  );
  assert.equal(sheet1.rowCount, 3);
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((column) => sheet1.getRow(2).getCell(column).value),
    ["EXP441 成员甲", "甲昵称", PROFILE_1, "2", `${ACT_FEB}、${ACT_MAR}`],
  );
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((column) => sheet1.getRow(3).getCell(column).value),
    ["EXP441 成员乙", "乙昵称", PROFILE_2, "1", ACT_FEB],
  );

  const sheet2 = workbook.getWorksheet("按活动")!;
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((column) => sheet2.getRow(1).getCell(column).value),
    [
      "活动 ID",
      "活动名称",
      "活动时间",
      "出勤人数",
      "出勤成员 ID 列表",
      "出勤成员姓名列表",
      "出勤成员昵称列表",
    ],
  );
  assert.equal(sheet2.rowCount, 4);
  assert.equal(sheet2.getRow(2).getCell(1).value, ACT_FEB);
  assert.equal(sheet2.getRow(2).getCell(4).value, "2");
  assert.equal(sheet2.getRow(2).getCell(5).value, `${PROFILE_1}、${PROFILE_2}`);
  assert.equal(sheet2.getRow(2).getCell(6).value, "EXP441 成员甲、EXP441 成员乙");
  assert.equal(sheet2.getRow(2).getCell(7).value, "甲昵称、乙昵称");
  assert.equal(sheet2.getRow(3).getCell(1).value, ACT_MAR);
  // 已软删除成员档案的出勤不计入任何 Sheet（夹具 PROFILE_3 也出勤了 ACT_MAR）。
  assert.equal(sheet2.getRow(3).getCell(4).value, "1");
  assert.equal(sheet2.getRow(3).getCell(5).value, PROFILE_1);
  assert.equal(sheet2.getRow(3).getCell(6).value, "EXP441 成员甲");
  assert.equal(sheet2.getRow(3).getCell(7).value, "甲昵称");
  assert.equal(sheet2.getRow(4).getCell(1).value, ACT_ZERO);
  assert.equal(sheet2.getRow(4).getCell(4).value, "0");
  assert.equal(sheet2.getRow(4).getCell(6).value, "");

  const adminList = await repairActivityService.listAdmin(adminActor("req_exp441_att_admin_list"));
  assert.equal(adminList.find((item) => item.id === ACT_MAR)?.attendedCount, 1);

  const audit = await getDb().auditLog.findFirstOrThrow({
    where: { action: "repair_activity.attendance_exported", requestId: "req_exp441_att_full" },
  });
  assert.equal(audit.targetType, "RepairActivityAttendanceExport");
  assert.equal((audit.afterSummary as { sheet1RowCount: number }).sheet1RowCount, 2);

  const trimmed = await repairActivityAttendanceExportService.export(
    {
      activityIds: [ACT_ZERO],
      sheet1Fields: ["activityIds", "memberName"],
      sheet2Fields: ["attendanceCount", "activityTitle"],
    },
    "XLSX",
    adminActor("req_exp441_att_trimmed"),
  );
  assert.equal(trimmed.sheet1RowCount, 0);
  assert.equal(trimmed.sheet2RowCount, 1);
  assert.equal(trimmed.rowCount, 1);
  const trimmedBook = new ExcelJS.Workbook();
  await trimmedBook.xlsx.load(trimmed.body.buffer);
  const trimmedSheet1 = trimmedBook.getWorksheet("按成员")!;
  assert.deepEqual(
    [1, 2].map((column) => trimmedSheet1.getRow(1).getCell(column).value),
    ["真实姓名", "出勤活动 ID 列表"],
  );
  assert.equal(trimmedSheet1.rowCount, 1);
  const trimmedSheet2 = trimmedBook.getWorksheet("按活动")!;
  assert.deepEqual(
    [1, 2].map((column) => trimmedSheet2.getRow(1).getCell(column).value),
    ["活动名称", "出勤人数"],
  );
  assert.equal(trimmedSheet2.getRow(2).getCell(1).value, "EXP441 零出勤活动");
  assert.equal(trimmedSheet2.getRow(2).getCell(2).value, "0");

  await assert.rejects(
    () =>
      repairActivityAttendanceExportService.export(
        { activityIds: [ACT_DELETED] },
        "XLSX",
        adminActor("req_exp441_att_deleted"),
      ),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
});

dbTest("新导出 HTTP：行数头、附件头与审计；非法字段/格式/空选返回稳定错误码", async () => {
  const countResponse = await statsCountRoute(
    new Request("http://localhost/api/v1/admin/members/repair-stats", {
      headers: { cookie: adminCookie, "X-Request-Id": "req_exp441_route_stats_count" },
    }),
  );
  assert.equal(countResponse.status, 200);
  assert.equal(countResponse.headers.get("Cache-Control"), "private, no-store");
  const countBody = (await countResponse.json()) as { data: { total: number } };
  assert.ok(countBody.data.total >= 2, "人数包含夹具成员");
  assert.equal(
    countBody.data.total,
    await getDb().memberProfile.count({ where: { deletedAt: null } }),
  );

  const statsResponse = await statsExportRoute(
    new Request(
      `http://localhost/api/v1/admin/members/repair-stats/export?format=csv&repairDateFrom=2029-03-01&repairDateTo=2029-03-31&fields=realName&fields=repairCount`,
      { headers: { cookie: adminCookie, "X-Request-Id": "req_exp441_route_stats" } },
    ),
  );
  assert.equal(statsResponse.status, 200);
  assert.equal(statsResponse.headers.get("Cache-Control"), "private, no-store");
  assert.match(
    statsResponse.headers.get("Content-Disposition")!,
    /attachment; filename="member-repair-stats-/,
  );
  const statsBody = await statsResponse.text();
  const statsLines = statsBody
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split("\r\n");
  assert.equal(statsResponse.headers.get("X-Export-Row-Count"), String(statsLines.length - 1));
  assert.equal(statsLines[0], "真实姓名,参与维修次数");
  const statsAudit = await getDb().auditLog.findFirstOrThrow({
    where: { action: "member.repair_stats_exported", requestId: "req_exp441_route_stats" },
  });
  assert.equal(statsAudit.result, "SUCCESS");

  const attendancePost = (body: unknown, requestId: string) =>
    attendanceExportRoute(
      new Request("http://localhost/api/v1/admin/repair-activities/attendance-export", {
        method: "POST",
        headers: {
          cookie: adminCookie,
          "X-Request-Id": requestId,
          "Content-Type": "application/json",
          ...sameOriginHeaders(),
        },
        body: JSON.stringify(body),
      }),
    );

  const attendanceResponse = await attendancePost(
    {
      activityIds: [ACT_ZERO],
      sheet1Fields: ["memberName"],
      sheet2Fields: ["activityTitle"],
    },
    "req_exp441_route_att",
  );
  assert.equal(attendanceResponse.status, 200);
  assert.equal(attendanceResponse.headers.get("X-Export-Row-Count"), "1");
  assert.equal(attendanceResponse.headers.get("X-Export-Sheet1-Row-Count"), "0");
  assert.equal(attendanceResponse.headers.get("X-Export-Sheet2-Row-Count"), "1");
  assert.match(
    attendanceResponse.headers.get("Content-Type")!,
    /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/,
  );
  const attendanceAudit = await getDb().auditLog.findFirstOrThrow({
    where: { action: "repair_activity.attendance_exported", requestId: "req_exp441_route_att" },
  });
  assert.equal(attendanceAudit.result, "SUCCESS");

  const invalidFormat = await attendancePost(
    { activityIds: [ACT_ZERO], format: "csv" },
    "req_exp441_route_att_csv",
  );
  assert.equal(invalidFormat.status, 400);
  assert.equal((await invalidFormat.json()).error.code, "EXPORT_FORMAT_INVALID");
  assert.equal(invalidFormat.headers.has("Content-Disposition"), false);

  const emptySelection = await attendancePost({ activityIds: [] }, "req_exp441_route_att_empty");
  assert.equal(emptySelection.status, 400);
  assert.equal((await emptySelection.json()).error.code, "VALIDATION_FAILED");

  const tooManyActivities = await attendancePost(
    {
      activityIds: Array.from(
        { length: ATTENDANCE_EXPORT_MAX_ACTIVITIES + 1 },
        (_, index) => `${PREFIX}${String(index + 1).padStart(12, "0")}`,
      ),
    },
    "req_exp441_route_att_too_many",
  );
  assert.equal(tooManyActivities.status, 400);
  assert.equal((await tooManyActivities.json()).error.code, "VALIDATION_FAILED");

  const emptyFields = await statsExportRoute(
    new Request("http://localhost/api/v1/admin/members/repair-stats/export?format=csv&fields=", {
      headers: { cookie: adminCookie, "X-Request-Id": "req_exp441_route_stats_empty_fields" },
    }),
  );
  assert.equal(emptyFields.status, 400);
  assert.equal((await emptyFields.json()).error.code, "VALIDATION_FAILED");
});
