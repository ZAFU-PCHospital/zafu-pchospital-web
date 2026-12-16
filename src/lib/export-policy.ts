import { AppError } from "@/lib/api/errors";
import { EXPORT_MAX_ROWS, type ExportFormat } from "@/types/contracts";

export function exportRowLimit(format: ExportFormat): number {
  if (format !== "CSV" && format !== "XLSX")
    throw new AppError("EXPORT_FORMAT_INVALID", "导出格式只支持 csv 或 xlsx");
  return EXPORT_MAX_ROWS[format];
}

export function assertExportRowLimit(
  count: number,
  format: ExportFormat,
  options: { csvFallback?: boolean } = {},
): void {
  const limit = exportRowLimit(format);
  if (count <= limit) return;
  const csvFallback = options.csvFallback ?? true;
  throw new AppError(
    "EXPORT_ROW_LIMIT_EXCEEDED",
    format === "XLSX"
      ? csvFallback
        ? `Excel 最多导出 ${limit} 条，请缩小筛选范围或改用 CSV（最多 ${EXPORT_MAX_ROWS.CSV} 条）`
        : `Excel 最多导出 ${limit} 条，请缩小筛选范围后重试`
      : `CSV 最多导出 ${limit} 条，请缩小筛选范围后重试`,
  );
}
