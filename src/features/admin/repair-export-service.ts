import { assertExportRowLimit, exportRowLimit } from "@/lib/export-policy";
import { auditTableQuery } from "@/lib/table/audit-query";
import { repairOrderBy } from "@/features/repairs/repair-sort";
import { repairResultLabels, repairStatusLabels } from "@/config/repairs";
import { listWhere } from "@/features/repairs/repair-query-service";
import { appendAuditLog } from "@/lib/audit/audit-service";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { repairExportColumns, toCsvWith } from "./export-csv";
import { parseExportFields } from "./export-fields";
import { REPAIR_COLUMN_WIDTHS, toXlsxWith } from "./export-xlsx";
import {
  RepairExportField,
  type AuthorizedActor,
  type ExportFormat,
  type RepairExportInput,
  type RepairExportResult,
  type RepairExportRow,
  type RepairExportServiceContract,
  type RepairResult,
  type RepairStatus,
} from "@/types/contracts";

/**
 * M6 数据导出（需求 §34 / phase2 §67）。
 *
 * 三条硬规则：
 * 1. **筛选条件与列表完全同源** —— 复用 `listWhere`，保证「筛选后导出」就是所见即所得；
 * 2. **超限拒绝而不是截断** —— `EXPORT_ROW_LIMIT_EXCEEDED` 让管理员去缩小范围，
 *    静默截断会让人误以为拿到了全量数据；
 * 3. **导出必写审计** —— 导出等于把成员姓名等数据带出系统，需求 §45 要求留痕。
 */
export const repairExportService: RepairExportServiceContract = {
  async export(
    input: RepairExportInput,
    format: ExportFormat,
    actor: AuthorizedActor,
  ): Promise<RepairExportResult> {
    requirePermission(actor, "data:export");
    const fields = parseExportFields(input.fields ?? [], RepairExportField);
    const columns = repairExportColumns(fields);
    const rows = await loadRows(input, actor, format);
    const body =
      format === "CSV"
        ? toCsvWith(columns, rows)
        : await toXlsxWith(rows, {
            sheetName: "维修记录",
            columns,
            widths: REPAIR_COLUMN_WIDTHS,
            textColumns: ["repairRecordId", "ownerPhone", "photoUrls"].filter((key) =>
              columns.some((column) => column.key === key),
            ),
          });
    const fileName = buildFileName(format);
    await inSerializableTransaction(async (tx) => {
      await appendAuditLog(tx, {
        actor,
        actorType: "USER",
        actorUserId: actor.userId,
        action: "repair.exported",
        // 导出没有单一目标实体：用操作者作为 targetId，具体筛选条件放在 after 里，
        // 这样既能按「谁导出了什么」检索，也不会伪造一个不存在的 RepairRecord id。
        targetType: "RepairExport",
        targetId: actor.userId ?? "00000000-0000-0000-0000-000000000000",
        result: "SUCCESS",
        after: {
          format,
          rowCount: rows.length,
          filter: auditTableQuery(input),
          fields: columns.map((column) => column.key),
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
 * 读取导出数据。
 *
 * 与列表共用 `listWhere`，但**不受列表分页上限约束**（分页上限 100 行，导出显然更多），
 * 因此这里单独取数并按格式对应的上限拒绝超量数据。字段裁剪到导出真正需要的列，
 * 不带 reviews / timeline（那些会让导出查询放大十几倍）。
 */
async function loadRows(
  input: RepairExportInput,
  actor: AuthorizedActor,
  format: ExportFormat,
): Promise<RepairExportRow[]> {
  const maxRows = exportRowLimit(format);
  const where = listWhere({ ...input, page: 1, pageSize: maxRows }, actor);
  const records = await getDb().repairRecord.findMany({
    where,
    select: {
      id: true,
      repairDate: true,
      durationMinutes: true,
      result: true,
      status: true,
      createdAt: true,
      ownerName: true,
      ownerPhone: true,
      memberProfile: { select: { realName: true, nickname: true } },
      // 参与成员：与列表同源，导出「谁做过这条」的完整名单。
      participants: {
        select: { memberProfile: { select: { realName: true, nickname: true } } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      },
      category: { select: { name: true } },
      photos: { where: { deletedAt: null }, select: { id: true }, orderBy: { sortOrder: "asc" } },
    },
    orderBy: repairOrderBy(input.sort),
    // 多取一行用于判断是否超限，避免额外的 count 查询。
    take: maxRows + 1,
  });
  assertExportRowLimit(records.length, format);
  return records.map((record) => ({
    repairDate: record.repairDate?.toISOString().slice(0, 10) ?? "",
    // #442：姓名列一律真实姓名，不再用昵称兜底；昵称独立为可选列。
    memberName: record.memberProfile.realName,
    memberNickname: record.memberProfile.nickname ?? "-",
    participantNames: record.participants
      .map((row) => row.memberProfile.realName)
      .filter(Boolean)
      .join("、"),
    participantNicknames: record.participants
      .map((row) => row.memberProfile.nickname ?? "-")
      .join("、"),
    // 机主信息按数据导出口径原样输出（`data:export` 权限 + 导出审计留痕，不做掩码）。
    ownerName: record.ownerName ?? "",
    ownerPhone: record.ownerPhone ?? "",
    categoryName: record.category?.name ?? "未分类",
    result: record.result ? repairResultLabels[record.result as RepairResult] : "",
    durationMinutes: record.durationMinutes === null ? "" : String(record.durationMinutes),
    status: repairStatusLabels[record.status as RepairStatus],
    createdAt: formatShanghaiDateTime(record.createdAt),
    repairRecordId: record.id,
    // 需求：图片只输出 URL / 记录 ID，不嵌入表格。
    photoUrls: record.photos.map((photo) => `/api/v1/repair-photos/${photo.id}/content`).join(" "),
  }));
}

function buildFileName(format: ExportFormat): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return `repair-records-${stamp}.${format === "CSV" ? "csv" : "xlsx"}`;
}

/** `Asia/Shanghai` 的 `YYYY-MM-DD HH:mm`。导出给人看，因此用本地作息时区而非 UTC。 */
function formatShanghaiDateTime(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(value)
    .replace(",", "");
}
