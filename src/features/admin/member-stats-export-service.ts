import { Prisma } from "@/generated/prisma/client";
import { adminCopy } from "@/config/admin";
import { memberDepartmentLabels } from "@/config/member-department";
import { approvedRepairSql } from "@/features/repairs/repair-query-service";
import { appendAuditLog } from "@/lib/audit/audit-service";
import { AppError } from "@/lib/api/errors";
import { assertExportRowLimit, exportRowLimit } from "@/lib/export-policy";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { shanghaiDateToUtc, shanghaiDayToDateOnly } from "@/lib/academic-term";
import { parseExportFields, pickInPresetOrder } from "./export-fields";
import { toCsvWith, type ExportColumn } from "./export-csv";
import { toXlsxWith } from "./export-xlsx";
import {
  MemberRepairStatsDimension,
  MemberRepairStatsMetric,
  type AuthorizedActor,
  type ExportFormat,
  type MemberDepartment,
  type MemberRepairStatsExportInput,
  type MemberRepairStatsExportRow,
  type MemberRepairStatsExportServiceContract,
  type RepairExportResult,
} from "@/types/contracts";

const copy = adminCopy.export.stats;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 维度在前、指标在后；顺序即表头顺序，自选字段按此裁剪。 */
export const MEMBER_STATS_COLUMNS: readonly ExportColumn<MemberRepairStatsExportRow>[] = [
  { key: "realName", header: copy.dims.realName },
  { key: "nickname", header: copy.dims.nickname },
  { key: "studentId", header: copy.dims.studentId },
  { key: "className", header: copy.dims.className },
  { key: "department", header: copy.dims.department },
  { key: "memberId", header: copy.dims.memberId },
  { key: "repairCount", header: copy.metrics.repairCount },
  { key: "repairMinutes", header: copy.metrics.repairMinutes },
  { key: "attendanceCount", header: copy.metrics.attendanceCount },
];

const STATS_WIDTHS: Record<string, number> = {
  realName: 16,
  nickname: 16,
  studentId: 18,
  className: 24,
  department: 12,
  memberId: 38,
  repairCount: 14,
  repairMinutes: 20,
  attendanceCount: 14,
};

export const MEMBER_STATS_FIELD_WHITELIST: readonly string[] = [
  ...MemberRepairStatsDimension,
  ...MemberRepairStatsMetric,
];

export function memberStatsColumns(
  fields: readonly string[] | undefined,
): readonly ExportColumn<MemberRepairStatsExportRow>[] {
  return pickInPresetOrder(
    MEMBER_STATS_COLUMNS,
    (column) => column.key,
    fields,
    MEMBER_STATS_COLUMNS,
  );
}

/** 日期区间校验结果：DATE 列边界与 DATETIME 列时刻各一份（见 academic-term 的说明）。 */
export type StatsRange = {
  repairFrom: Date | null;
  repairToExclusive: Date | null;
  activityFrom: Date | null;
  activityToExclusive: Date | null;
};

export function parseStatsRange(input: MemberRepairStatsExportInput): StatsRange {
  const from = input.repairDateFrom?.trim() || undefined;
  const to = input.repairDateTo?.trim() || undefined;
  const fromDay = from ? shanghaiDayToDateOnly(from) : null;
  const toDay = to ? shanghaiDayToDateOnly(to) : null;
  if ((from && !fromDay) || (to && !toDay))
    throw new AppError("VALIDATION_FAILED", "日期格式应为 YYYY-MM-DD");
  if (fromDay && toDay && fromDay.getTime() > toDay.getTime())
    throw new AppError("VALIDATION_FAILED", "起始日期不得晚于结束日期");
  const fromInstant = from ? shanghaiDateToUtc(from) : null;
  const toInstant = to ? shanghaiDateToUtc(to) : null;
  return {
    repairFrom: fromDay,
    repairToExclusive: toDay ? new Date(toDay.getTime() + DAY_MS) : null,
    activityFrom: fromInstant,
    activityToExclusive: toInstant ? new Date(toInstant.getTime() + DAY_MS) : null,
  };
}

type RawStatsRow = {
  memberId: string;
  realName: string;
  nickname: string | null;
  studentId: string | null;
  className: string | null;
  department: string;
  repairCount: unknown;
  repairMinutes: unknown;
  attendanceCount: unknown;
};

/**
 * 成员维修统计导出（issue #443 / 自选统计指标）。
 *
 * 聚合谓词与排行榜同源：参与关系按 `repair_record_participants`
 * （含创建人），有效记录谓词复用 `approvedRepairSql`；活动出勤按未删除活动
 * 且 `activityAt` 落在所选上海自然日区间。成员范围比排行榜宽（全部未删除档案，
 * 含非 ACTIVE），无记录计 0。聚合、排序与超限多取一行都在
 * GreatSQL 内完成，Node 只做字符串化与列裁剪。
 */
export const memberRepairStatsExportService: MemberRepairStatsExportServiceContract = {
  async export(
    input: MemberRepairStatsExportInput,
    format: ExportFormat,
    actor: AuthorizedActor,
  ): Promise<RepairExportResult> {
    requirePermission(actor, "data:export");
    const fields = parseExportFields(input.fields ?? [], MEMBER_STATS_FIELD_WHITELIST);
    const columns = memberStatsColumns(fields);
    const range = parseStatsRange(input);
    const maxRows = exportRowLimit(format);
    const raw = await loadStats(range, maxRows + 1);
    assertExportRowLimit(raw.length, format);
    const rows: MemberRepairStatsExportRow[] = raw.map((row) => ({
      realName: row.realName,
      nickname: row.nickname ?? "-",
      studentId: row.studentId ?? "",
      className: row.className ?? "",
      department: memberDepartmentLabels[row.department as MemberDepartment] ?? row.department,
      memberId: row.memberId,
      repairCount: String(Number(row.repairCount)),
      repairMinutes: String(Number(row.repairMinutes)),
      attendanceCount: String(Number(row.attendanceCount)),
    }));
    const body =
      format === "CSV"
        ? toCsvWith(columns, rows)
        : await toXlsxWith(rows, {
            sheetName: "成员维修统计",
            columns,
            widths: STATS_WIDTHS,
            textColumns: ["memberId", "studentId"].filter((key) =>
              columns.some((column) => column.key === key),
            ),
          });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const fileName = `member-repair-stats-${stamp}.${format === "CSV" ? "csv" : "xlsx"}`;
    await inSerializableTransaction(async (tx) => {
      await appendAuditLog(tx, {
        actor,
        actorType: "USER",
        actorUserId: actor.userId,
        action: "member.repair_stats_exported",
        targetType: "MemberRepairStatsExport",
        targetId: actor.userId ?? "00000000-0000-4000-8000-000000000000",
        result: "SUCCESS",
        after: {
          format,
          rowCount: rows.length,
          fields: columns.map((column) => column.key),
          repairDateFrom: input.repairDateFrom ?? null,
          repairDateTo: input.repairDateTo ?? null,
        },
      });
    });
    return {
      format,
      fileName,
      contentType:
        format === "CSV"
          ? "text/csv; charset=utf-8"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      body,
      rowCount: rows.length,
    };
  },
};

/**
 * 成员维修统计导出的成员范围人数：与导出 SQL 同一谓词（全部未删除档案），
 * 供界面展示「将导出 N 名成员」，避免借用成员列表接口导致口径漂移。
 */
export async function countMemberRepairStatsMembers(actor: AuthorizedActor): Promise<number> {
  requirePermission(actor, "data:export");
  return getDb().memberProfile.count({ where: { deletedAt: null } });
}

async function loadStats(range: StatsRange, take: number): Promise<RawStatsRow[]> {
  const repairFromSql = range.repairFrom
    ? Prisma.sql`AND rr.repair_date >= ${range.repairFrom}`
    : Prisma.empty;
  const repairToSql = range.repairToExclusive
    ? Prisma.sql`AND rr.repair_date < ${range.repairToExclusive}`
    : Prisma.empty;
  const activityFromSql = range.activityFrom
    ? Prisma.sql`AND act.activity_at >= ${range.activityFrom}`
    : Prisma.empty;
  const activityToSql = range.activityToExclusive
    ? Prisma.sql`AND act.activity_at < ${range.activityToExclusive}`
    : Prisma.empty;
  return getDb().$queryRaw<RawStatsRow[]>`
    SELECT mp.id AS memberId,
           mp.real_name AS realName,
           mp.nickname AS nickname,
           mp.student_id AS studentId,
           mp.class_name AS className,
           mp.department AS department,
           COALESCE(rs.cnt, 0) AS repairCount,
           COALESCE(rs.minutes, 0) AS repairMinutes,
           COALESCE(att.cnt, 0) AS attendanceCount
    FROM member_profiles mp
    LEFT JOIN (
      SELECT p.member_profile_id AS mid,
             COUNT(*) AS cnt,
             COALESCE(SUM(rr.duration_minutes), 0) AS minutes
      FROM repair_record_participants p
      JOIN repair_records rr ON rr.id = p.repair_record_id
      WHERE ${approvedRepairSql("rr")} ${repairFromSql} ${repairToSql}
      GROUP BY p.member_profile_id
    ) rs ON rs.mid = mp.id
    LEFT JOIN (
      SELECT a.member_profile_id AS mid, COUNT(*) AS cnt
      FROM repair_activity_attendances a
      JOIN repair_activities act ON act.id = a.activity_id
      WHERE act.deleted_at IS NULL ${activityFromSql} ${activityToSql}
      GROUP BY a.member_profile_id
    ) att ON att.mid = mp.id
    WHERE mp.deleted_at IS NULL
    ORDER BY repairCount DESC, mp.real_name ASC
    LIMIT ${take}
  `;
}
