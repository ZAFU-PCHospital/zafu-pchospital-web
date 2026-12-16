import { adminCopy } from "@/config/admin";
import { appendAuditLog } from "@/lib/audit/audit-service";
import { AppError } from "@/lib/api/errors";
import { assertExportRowLimit, exportRowLimit } from "@/lib/export-policy";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { formatShanghaiDateTime } from "@/lib/shanghai-date";
import { parseExportFields, pickInPresetOrder } from "./export-fields";
import type { ExportColumn } from "./export-csv";
import { toXlsxSheets } from "./export-xlsx";
import {
  ATTENDANCE_EXPORT_MAX_ACTIVITIES,
  AttendanceSheet1Field,
  AttendanceSheet2Field,
  type AttendanceExportInput,
  type AttendanceExportResult,
  type AuthorizedActor,
  type ExportFormat,
  type RepairActivityAttendanceExportServiceContract,
} from "@/types/contracts";

const copy = adminCopy.export.attendance;

export type AttendanceSheet1Row = {
  memberName: string;
  memberNickname: string;
  memberId: string;
  attendanceCount: string;
  activityIds: string;
};

export type AttendanceSheet2Row = {
  activityId: string;
  activityTitle: string;
  activityAt: string;
  attendanceCount: string;
  attendanceMemberIds: string;
  attendanceMemberNames: string;
  attendanceMemberNicknames: string;
};

export const ATTENDANCE_SHEET1_COLUMNS: readonly ExportColumn<AttendanceSheet1Row>[] = [
  { key: "memberName", header: copy.fields1.memberName },
  { key: "memberNickname", header: copy.fields1.memberNickname },
  { key: "memberId", header: copy.fields1.memberId },
  { key: "attendanceCount", header: copy.fields1.attendanceCount },
  { key: "activityIds", header: copy.fields1.activityIds },
];

export const ATTENDANCE_SHEET2_COLUMNS: readonly ExportColumn<AttendanceSheet2Row>[] = [
  { key: "activityId", header: copy.fields2.activityId },
  { key: "activityTitle", header: copy.fields2.activityTitle },
  { key: "activityAt", header: copy.fields2.activityAt },
  { key: "attendanceCount", header: copy.fields2.attendanceCount },
  { key: "attendanceMemberIds", header: copy.fields2.attendanceMemberIds },
  { key: "attendanceMemberNames", header: copy.fields2.attendanceMemberNames },
  { key: "attendanceMemberNicknames", header: copy.fields2.attendanceMemberNicknames },
];

const SHEET1_WIDTHS: Record<string, number> = {
  memberName: 16,
  memberNickname: 16,
  memberId: 38,
  attendanceCount: 12,
  activityIds: 60,
};
const SHEET2_WIDTHS: Record<string, number> = {
  activityId: 38,
  activityTitle: 32,
  activityAt: 20,
  attendanceCount: 12,
  attendanceMemberIds: 60,
  attendanceMemberNames: 40,
  attendanceMemberNicknames: 40,
};

export type AttendanceActivityInput = {
  id: string;
  title: string;
  activityAt: Date;
};
export type AttendanceRecordInput = {
  activityId: string;
  memberProfileId: string;
  memberProfile: { realName: string; nickname: string | null };
};

/**
 * 双 Sheet 聚合（纯函数，单测直接覆盖）。
 *
 * Sheet1 只含有出勤记录的成员，按出勤次数降序、真实姓名升序；
 * Sheet2 含全部已选活动（0 人出勤也列出），按活动时间升序。
 * 出勤活动 ID 列表按活动时间顺序排列，与 Sheet2 的行序一致。
 */
export function aggregateAttendance(
  activities: readonly AttendanceActivityInput[],
  attendances: readonly AttendanceRecordInput[],
): { sheet1Rows: AttendanceSheet1Row[]; sheet2Rows: AttendanceSheet2Row[] } {
  const ordered = [...activities].sort(
    (a, b) => a.activityAt.getTime() - b.activityAt.getTime() || a.id.localeCompare(b.id),
  );
  const byActivity = new Map<string, AttendanceRecordInput[]>();
  const members = new Map<
    string,
    { name: string; nickname: string; count: number; activityIds: string[] }
  >();
  for (const row of attendances) {
    const list = byActivity.get(row.activityId) ?? [];
    list.push(row);
    byActivity.set(row.activityId, list);
    const member = members.get(row.memberProfileId) ?? {
      name: row.memberProfile.realName,
      nickname: row.memberProfile.nickname ?? "-",
      count: 0,
      activityIds: [],
    };
    member.count += 1;
    members.set(row.memberProfileId, member);
  }
  for (const activity of ordered) {
    for (const row of byActivity.get(activity.id) ?? []) {
      members.get(row.memberProfileId)!.activityIds.push(activity.id);
    }
  }
  const sheet1Rows = [...members.entries()]
    .map(([memberId, member]) => ({
      memberName: member.name,
      memberNickname: member.nickname,
      memberId,
      attendanceCount: String(member.count),
      activityIds: member.activityIds.join("、"),
    }))
    .sort(
      (a, b) =>
        Number(b.attendanceCount) - Number(a.attendanceCount) ||
        a.memberName.localeCompare(b.memberName, "zh") ||
        a.memberId.localeCompare(b.memberId),
    );
  const sheet2Rows = ordered.map((activity) => {
    const rows = byActivity.get(activity.id) ?? [];
    return {
      activityId: activity.id,
      activityTitle: activity.title,
      activityAt: formatShanghaiDateTime(activity.activityAt),
      attendanceCount: String(rows.length),
      attendanceMemberIds: rows.map((row) => row.memberProfileId).join("、"),
      attendanceMemberNames: rows.map((row) => row.memberProfile.realName).join("、"),
      attendanceMemberNicknames: rows.map((row) => row.memberProfile.nickname ?? "-").join("、"),
    };
  });
  return { sheet1Rows, sheet2Rows };
}

/**
 * 活动出勤统计导出（issue #441）：仅 XLSX 双 Sheet。
 *
 * 活动不限状态、未删除即可选，单次最多 200 场；出勤口径为
 * `repair_activity_attendances`（成员签到），已软删除的成员档案不计入。
 * 两个 Sheet 各自按 XLSX 上限校验，超限拒绝而不是截断。
 */
export const repairActivityAttendanceExportService: RepairActivityAttendanceExportServiceContract =
  {
    async export(
      input: AttendanceExportInput,
      format: ExportFormat,
      actor: AuthorizedActor,
    ): Promise<AttendanceExportResult> {
      requirePermission(actor, "data:export");
      if (format !== "XLSX")
        throw new AppError("EXPORT_FORMAT_INVALID", "活动出勤统计仅支持 Excel（.xlsx）");
      const ids = [...new Set(input.activityIds.map((id) => id.trim()).filter(Boolean))];
      if (ids.length === 0) throw new AppError("VALIDATION_FAILED", "至少选择 1 场活动");
      if (ids.length > ATTENDANCE_EXPORT_MAX_ACTIVITIES)
        throw new AppError(
          "VALIDATION_FAILED",
          `单次最多选择 ${ATTENDANCE_EXPORT_MAX_ACTIVITIES} 场活动，请缩小选择范围`,
        );
      // 两个 Sheet 的超限都在拉出勤明细前预检，避免超量数据先整体进内存再拒绝。
      const sheet1Fields = parseExportFields(input.sheet1Fields ?? [], AttendanceSheet1Field);
      const sheet2Fields = parseExportFields(input.sheet2Fields ?? [], AttendanceSheet2Field);
      const activities = await getDb().repairActivity.findMany({
        where: { id: { in: ids }, deletedAt: null },
        orderBy: [{ activityAt: "asc" }, { id: "asc" }],
        select: { id: true, title: true, activityAt: true },
      });
      if (activities.length !== ids.length)
        throw new AppError("VALIDATION_FAILED", "所选活动不存在或已删除");
      const maxRows = exportRowLimit("XLSX");
      const activeMember = { memberProfile: { deletedAt: null } };
      const distinctMembers = await getDb().repairActivityAttendance.groupBy({
        by: ["memberProfileId"],
        where: { activityId: { in: ids }, ...activeMember },
        orderBy: { memberProfileId: "asc" },
        take: maxRows + 1,
      });
      assertExportRowLimit(distinctMembers.length, "XLSX", { csvFallback: false });
      const attendances = await getDb().repairActivityAttendance.findMany({
        where: { activityId: { in: ids }, ...activeMember },
        select: {
          activityId: true,
          memberProfileId: true,
          memberProfile: { select: { realName: true, nickname: true } },
        },
        orderBy: [{ checkedInAt: "asc" }, { id: "asc" }],
      });
      const { sheet1Rows, sheet2Rows } = aggregateAttendance(activities, attendances);
      assertExportRowLimit(sheet1Rows.length, "XLSX", { csvFallback: false });
      assertExportRowLimit(sheet2Rows.length, "XLSX", { csvFallback: false });
      const columns1 = pickInPresetOrder(
        ATTENDANCE_SHEET1_COLUMNS,
        (column) => column.key,
        sheet1Fields,
        ATTENDANCE_SHEET1_COLUMNS,
      );
      const columns2 = pickInPresetOrder(
        ATTENDANCE_SHEET2_COLUMNS,
        (column) => column.key,
        sheet2Fields,
        ATTENDANCE_SHEET2_COLUMNS,
      );
      const body = await toXlsxSheets([
        {
          sheetName: "按成员",
          columns: columns1,
          widths: SHEET1_WIDTHS,
          textColumns: ["memberId", "activityIds"].filter((key) =>
            columns1.some((column) => column.key === key),
          ),
          rows: sheet1Rows,
        },
        {
          sheetName: "按活动",
          columns: columns2,
          widths: SHEET2_WIDTHS,
          textColumns: ["activityId", "attendanceMemberIds"].filter((key) =>
            columns2.some((column) => column.key === key),
          ),
          rows: sheet2Rows,
        },
      ]);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const fileName = `repair-activity-attendance-${stamp}.xlsx`;
      await inSerializableTransaction(async (tx) => {
        await appendAuditLog(tx, {
          actor,
          actorType: "USER",
          actorUserId: actor.userId,
          action: "repair_activity.attendance_exported",
          targetType: "RepairActivityAttendanceExport",
          targetId: actor.userId ?? "00000000-0000-4000-8000-000000000000",
          result: "SUCCESS",
          after: {
            format,
            activityIds: ids,
            sheet1Fields: columns1.map((column) => column.key),
            sheet2Fields: columns2.map((column) => column.key),
            sheet1RowCount: sheet1Rows.length,
            sheet2RowCount: sheet2Rows.length,
          },
        });
      });
      return {
        format,
        fileName,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        body,
        rowCount: sheet1Rows.length + sheet2Rows.length,
        sheet1RowCount: sheet1Rows.length,
        sheet2RowCount: sheet2Rows.length,
      };
    },
  };
