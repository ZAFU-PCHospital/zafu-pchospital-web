import ExcelJS from "exceljs";

import { EXPORT_ALL_COLUMNS, EXPORT_COLUMNS, renderCells, type ExportColumn } from "./export-csv";
import type { RepairExportRow } from "@/types/contracts";

/** 各列宽度（字符数）。中文列给宽一些，避免打开就是 `####`。 */
export const REPAIR_COLUMN_WIDTHS: Record<(typeof EXPORT_ALL_COLUMNS)[number]["key"], number> = {
  repairDate: 14,
  memberName: 16,
  memberNickname: 16,
  participantNames: 22,
  participantNicknames: 22,
  ownerName: 16,
  ownerPhone: 14,
  categoryName: 18,
  result: 12,
  durationMinutes: 12,
  status: 12,
  createdAt: 20,
  repairRecordId: 38,
  photoUrls: 60,
};

/**
 * 生成真正的 `.xlsx` 字节流（exceljs）。
 *
 * 为什么用库而不是手写 ZIP：`.xlsx` 是 ZIP + SpreadsheetML，手写要自己维护
 * CRC-32 与 ZIP 目录结构；复用项目已有的 `exceljs`，这里只负责把行数据映射成工作表。
 *
 * 两个关键取舍：
 * - **不嵌入图片**：需求明确「图片只输出 URL / Record ID」，否则一份导出会膨胀到几十 MB；
 * - **文本单元格**：记录 ID、学号、QQ 这类值设置 `numFmt = "@"`，避免 Excel
 *   按数值 / 科学计数法处理（长数字会被改写并丢精度）。
 */
export type XlsxLayout<T> = {
  sheetName: string;
  columns: readonly ExportColumn<T>[];
  widths: Record<string, number>;
  /** 必须按文本写入的列，例如记录 ID、QQ 号。 */
  textColumns: readonly string[];
};

/** 多 Sheet 工作簿的一个工作表：布局 + 行数据。行值统一字符串化，与 CSV 列模型同源。 */
export type XlsxSheet = {
  sheetName: string;
  columns: readonly { key: string; header: string }[];
  widths: Record<string, number>;
  textColumns: readonly string[];
  rows: readonly Record<string, string>[];
};

/**
 * 多 Sheet 写入器（活动出勤双 Sheet 用）。单 Sheet 的 `toXlsxWith` 委托到这里，
 * 冻结表头、加粗表头、文本列处理只有一份实现。
 */
export async function toXlsxSheets(sheets: readonly XlsxSheet[]): Promise<Uint8Array<ArrayBuffer>> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "浙江农林大学电脑医院";
  workbook.created = new Date();
  for (const layout of sheets) {
    const sheet = workbook.addWorksheet(layout.sheetName, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    sheet.columns = layout.columns.map((column) => ({
      header: column.header,
      key: column.key,
      width: layout.widths[column.key],
    }));
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.alignment = { vertical: "middle" };
    for (const row of layout.rows) sheet.addRow(renderCells(layout.columns, row));
    for (const column of layout.textColumns) sheet.getColumn(column).numFmt = "@";
  }
  const buffer = await workbook.xlsx.writeBuffer();
  // `Uint8Array.from` 返回 `Uint8Array<ArrayBuffer>`，可直接作为 `Response` 的 body。
  return Uint8Array.from(new Uint8Array(buffer as ArrayBufferLike));
}

export async function toXlsxWith<T extends Record<string, string>>(
  rows: readonly T[],
  layout: XlsxLayout<T>,
): Promise<Uint8Array<ArrayBuffer>> {
  return toXlsxSheets([{ ...layout, rows }]);
}

export async function toXlsx(
  rows: readonly RepairExportRow[],
  sheetName = "维修记录",
): Promise<Uint8Array<ArrayBuffer>> {
  return toXlsxWith(rows, {
    sheetName,
    columns: EXPORT_COLUMNS,
    widths: REPAIR_COLUMN_WIDTHS,
    // 文本列：记录 ID、机主电话与照片 URL 一律按文本写入，
    // 避免被 Excel 重写成数值（丢前导 0 / 变科学计数法）或链接。
    textColumns: ["repairRecordId", "ownerPhone", "photoUrls"],
  });
}
