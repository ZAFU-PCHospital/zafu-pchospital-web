import assert from "node:assert/strict";
import { test } from "node:test";

import ExcelJS from "exceljs";

import {
  EXPORT_ALL_COLUMNS,
  EXPORT_COLUMNS,
  repairExportColumns,
  toCsvWith,
} from "../../src/features/admin/export-csv";
import { parseExportFields } from "../../src/features/admin/export-fields";
import { toXlsxSheets } from "../../src/features/admin/export-xlsx";
import {
  MEMBER_STATS_COLUMNS,
  memberStatsColumns,
  parseStatsRange,
} from "../../src/features/admin/member-stats-export-service";
import {
  ATTENDANCE_SHEET1_COLUMNS,
  ATTENDANCE_SHEET2_COLUMNS,
  aggregateAttendance,
} from "../../src/features/admin/repair-activity-attendance-export-service";
import { repairExportService } from "../../src/features/admin/repair-export-service";
import { memberRepairStatsExportService } from "../../src/features/admin/member-stats-export-service";
import { repairActivityAttendanceExportService } from "../../src/features/admin/repair-activity-attendance-export-service";
import { AppError } from "../../src/lib/api/errors";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import {
  ATTENDANCE_EXPORT_MAX_ACTIVITIES,
  RepairExportField,
  type AuthorizedActor,
  type RepairExportRow,
} from "../../src/types/contracts";

/**
 * 导出重构（docs/contracts/data-contract.md「数据导出重构」）单测：
 * 字段白名单与默认列、按字段裁剪 CSV / XLSX、成员统计维度/指标映射与日期口径、
 * 活动出勤双 Sheet 聚合与字段选择、新服务的权限 / 格式 / 空选拦截。
 * 涉及取数的路径在集成测试覆盖；这里只锁纯函数与取数前的校验。
 */

function actor(roles: readonly ("MEMBER" | "ADMIN")[]): AuthorizedActor {
  return {
    actorType: "USER",
    userId: "e6000000-0000-4000-8000-000000000001",
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(roles),
    requestId: "req_export_refactor",
  };
}

function row(overrides: Partial<RepairExportRow> = {}): RepairExportRow {
  return {
    repairDate: "2026-11-21",
    memberName: "陈嘉禾",
    memberNickname: "阿禾",
    participantNames: "陈嘉禾、林望舒",
    participantNicknames: "阿禾、望舒",
    ownerName: "韩梅梅",
    ownerPhone: "13800138000",
    categoryName: "硬件故障",
    result: "已完成",
    durationMinutes: "45",
    status: "已通过",
    createdAt: "2026-11-21 19:00",
    repairRecordId: "e6000000-0000-4000-8000-0000000000aa",
    photoUrls: "",
    ...overrides,
  };
}

test("fields 解析：缺省 undefined、逗号与重复参数合并去重、未知键与空值拒绝", () => {
  assert.equal(parseExportFields([], RepairExportField), undefined);
  for (const empty of [[""], ["", "  "], [","]]) {
    assert.throws(
      () => parseExportFields(empty, RepairExportField),
      (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
      JSON.stringify(empty),
    );
  }
  assert.deepEqual(parseExportFields(["memberName,repairDate", "memberName"], RepairExportField), [
    "memberName",
    "repairDate",
  ]);
  assert.throws(
    () => parseExportFields(["ownerPhone", "qq"], RepairExportField),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
});

test("明细列裁剪：缺省 12 列；自选按预设顺序，昵称列紧随姓名列", () => {
  assert.equal(repairExportColumns(undefined).length, 12);
  assert.deepEqual(repairExportColumns(undefined), EXPORT_COLUMNS);
  const picked = repairExportColumns(["photoUrls", "memberNickname", "memberName", "repairDate"]);
  assert.deepEqual(
    picked.map((column) => column.key),
    ["repairDate", "memberName", "memberNickname", "photoUrls"],
  );
  assert.equal(EXPORT_ALL_COLUMNS.length, 14);
});

test("CSV 按自选列裁剪表头与单元格", () => {
  const columns = repairExportColumns(["memberName"]);
  const bytes = toCsvWith(columns, [row()]);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  const lines = text.replace("\uFEFF", "").trimEnd().split("\r\n");
  assert.equal(lines[0], "维修成员");
  assert.equal(lines[1], "陈嘉禾");
});

test("XLSX 多 Sheet 写入：表头、行序与文本列保持", async () => {
  const bytes = await toXlsxSheets([
    {
      sheetName: "按成员",
      columns: ATTENDANCE_SHEET1_COLUMNS,
      widths: { memberName: 16, memberId: 38 },
      textColumns: ["memberId"],
      rows: [
        {
          memberName: "陈嘉禾",
          memberNickname: "阿禾",
          memberId: "m-1",
          attendanceCount: "2",
          activityIds: "a-1、a-2",
        },
      ],
    },
    {
      sheetName: "按活动",
      columns: ATTENDANCE_SHEET2_COLUMNS.slice(0, 3),
      widths: { activityId: 38 },
      textColumns: ["activityId"],
      rows: [
        {
          activityId: "a-1",
          activityTitle: "校园义务维修日",
          activityAt: "2026/11/21 09:00",
          attendanceCount: "1",
          attendanceMemberIds: "m-1",
          attendanceMemberNames: "陈嘉禾",
          attendanceMemberNicknames: "阿禾",
        },
      ],
    },
  ]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  assert.deepEqual(
    workbook.worksheets.map((sheet) => sheet.name),
    ["按成员", "按活动"],
  );
  const sheet1 = workbook.getWorksheet("按成员")!;
  assert.equal(sheet1.getRow(1).getCell(1).value, "真实姓名");
  assert.equal(sheet1.getRow(2).getCell(1).value, "陈嘉禾");
  // 读回的工作簿不保留写入时的列 key，按列序号断言文本格式（memberId 为第 3 列）。
  assert.equal(sheet1.getColumn(3).numFmt, "@");
  const sheet2 = workbook.getWorksheet("按活动")!;
  assert.equal(sheet2.columnCount, 3);
  assert.equal(sheet2.getRow(2).getCell(2).value, "校园义务维修日");
});

test("成员统计列：缺省 9 列；自选保持维度在前、指标在后", () => {
  assert.equal(memberStatsColumns(undefined).length, 9);
  assert.deepEqual(memberStatsColumns(undefined), MEMBER_STATS_COLUMNS);
  const picked = memberStatsColumns(["repairCount", "realName"]);
  assert.deepEqual(
    picked.map((column) => column.key),
    ["realName", "repairCount"],
  );
});

test("成员统计日期口径：非法格式与起止倒置拒绝；DATE 与 DATETIME 边界各一份", () => {
  assert.throws(
    () => parseStatsRange({ repairDateFrom: "2026-13-01" }),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  assert.throws(
    () => parseStatsRange({ repairDateFrom: "2026-12-02", repairDateTo: "2026-12-01" }),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  const range = parseStatsRange({ repairDateFrom: "2026-12-01", repairDateTo: "2026-12-16" });
  // DATE 列：UTC 零点日历日，上界为结束日次日（包含结束日全天）。
  assert.equal(range.repairFrom?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(range.repairToExclusive?.toISOString(), "2026-12-17T00:00:00.000Z");
  // DATETIME 列：上海自然日 00:00 对应 UTC 前一日 16:00。
  assert.equal(range.activityFrom?.toISOString(), "2026-11-30T16:00:00.000Z");
  assert.equal(range.activityToExclusive?.toISOString(), "2026-12-16T16:00:00.000Z");
  const open = parseStatsRange({});
  assert.equal(open.repairFrom, null);
  assert.equal(open.activityToExclusive, null);
});

test("活动出勤聚合：Sheet1 只含有出勤成员并按次数降序姓名升序；Sheet2 含 0 人活动", () => {
  const activities = [
    { id: "a-1", title: "校园义务维修日", activityAt: new Date("2026-11-21T01:00:00Z") },
    { id: "a-2", title: "社区家电义诊", activityAt: new Date("2026-11-08T05:30:00Z") },
    { id: "a-3", title: "旧机翻新工作坊", activityAt: new Date("2026-09-26T06:00:00Z") },
  ];
  const attendances = [
    {
      activityId: "a-1",
      memberProfileId: "m-2",
      memberProfile: { realName: "林望舒", nickname: "望舒" },
    },
    {
      activityId: "a-1",
      memberProfileId: "m-1",
      memberProfile: { realName: "陈嘉禾", nickname: "阿禾" },
    },
    {
      activityId: "a-2",
      memberProfileId: "m-1",
      memberProfile: { realName: "陈嘉禾", nickname: "阿禾" },
    },
    {
      activityId: "a-2",
      memberProfileId: "m-3",
      memberProfile: { realName: "苏砚秋", nickname: null },
    },
  ];
  const { sheet1Rows, sheet2Rows } = aggregateAttendance(activities, attendances);
  assert.deepEqual(
    sheet1Rows.map((item) => item.memberName),
    ["陈嘉禾", "林望舒", "苏砚秋"],
  );
  assert.equal(sheet1Rows[0]!.attendanceCount, "2");
  // 出勤活动 ID 按活动时间升序（a-2 早于 a-1），与 Sheet2 行序一致。
  assert.equal(sheet1Rows[0]!.activityIds, "a-2、a-1");
  assert.deepEqual(
    sheet2Rows.map((item) => item.activityId),
    ["a-3", "a-2", "a-1"],
  );
  assert.equal(sheet2Rows[0]!.attendanceCount, "0");
  assert.equal(sheet2Rows[0]!.attendanceMemberNames, "");
  assert.equal(sheet2Rows[1]!.attendanceMemberNicknames, "阿禾、-");
  // 空昵称在 Sheet1 单元格同样以 "-" 占位。
  assert.equal(sheet1Rows[2]!.memberNickname, "-");
});

test("新服务取数前拦截：权限、格式、空选与非法字段都不触库", async () => {
  await assert.rejects(
    () => repairExportService.export({ fields: ["qq"] }, "CSV", actor(["ADMIN"])),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  await assert.rejects(
    () => memberRepairStatsExportService.export({}, "CSV", actor(["MEMBER"])),
    (error: unknown) => error instanceof AppError && error.status === 403,
  );
  await assert.rejects(
    () => memberRepairStatsExportService.export({ repairDateFrom: "bad" }, "CSV", actor(["ADMIN"])),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  await assert.rejects(
    () =>
      repairActivityAttendanceExportService.export(
        { activityIds: ["a-1"] },
        "CSV",
        actor(["ADMIN"]),
      ),
    (error: unknown) => error instanceof AppError && error.code === "EXPORT_FORMAT_INVALID",
  );
  await assert.rejects(
    () =>
      repairActivityAttendanceExportService.export({ activityIds: [] }, "XLSX", actor(["ADMIN"])),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  await assert.rejects(
    () =>
      repairActivityAttendanceExportService.export(
        { activityIds: ["a-1"], sheet1Fields: ["ownerPhone"] },
        "XLSX",
        actor(["ADMIN"]),
      ),
    (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED",
  );
  await assert.rejects(
    () =>
      repairActivityAttendanceExportService.export(
        {
          activityIds: Array.from(
            { length: ATTENDANCE_EXPORT_MAX_ACTIVITIES + 1 },
            (_, index) => `activity-${index}`,
          ),
        },
        "XLSX",
        actor(["ADMIN"]),
      ),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === "VALIDATION_FAILED" &&
      error.message.includes(String(ATTENDANCE_EXPORT_MAX_ACTIVITIES)),
  );
});
