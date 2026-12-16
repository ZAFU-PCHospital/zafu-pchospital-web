import { withExportSlot } from "@/features/admin/export-admission";
import { repairActivityAttendanceExportService } from "@/features/admin/repair-activity-attendance-export-service";
import { stringArray } from "@/features/repairs/repair-http";
import { AppError } from "@/lib/api/errors";
import { apiFailure } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { assertSameOrigin, authenticateRequest } from "@/lib/auth/request";
import { ExportFormat } from "@/types/contracts";
import type { ExportFormat as Format } from "@/types/contracts";

export const runtime = "nodejs";

/**
 * 活动出勤统计导出：`POST /api/v1/admin/repair-activities/attendance-export`。
 *
 * 请求体 `{ activityIds, sheet1Fields?, sheet2Fields?, format? }`，仅 XLSX（双 Sheet）；
 * 单次最多选择 200 场活动，`sheet1Fields` / `sheet2Fields` 按 Sheet 分组自选字段，
 * 缺省各 Sheet 全部列。`X-Export-Row-Count` 为两个 Sheet 行数之和，另附各 Sheet
 * 行数头供界面反馈。
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    assertSameOrigin(request);
    const { actor } = await authenticateRequest(request, requestId);
    const body = (await request.json()) as Record<string, unknown>;
    const raw = (typeof body.format === "string" ? body.format : "XLSX").toUpperCase();
    if (!(ExportFormat as readonly string[]).includes(raw))
      throw new AppError("EXPORT_FORMAT_INVALID", "导出格式只支持 csv 或 xlsx");
    const result = await withExportSlot(actor, request.signal, () =>
      repairActivityAttendanceExportService.export(
        {
          activityIds: stringArray(body, "activityIds"),
          sheet1Fields: optionalFieldList(body, "sheet1Fields"),
          sheet2Fields: optionalFieldList(body, "sheet2Fields"),
        },
        raw as Format,
        actor,
      ),
    );
    return new Response(result.body, {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Content-Disposition": `attachment; filename="${result.fileName}"; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
        "Content-Length": String(result.body.byteLength),
        "Cache-Control": "private, no-store",
        "X-Export-Row-Count": String(result.rowCount),
        "X-Export-Sheet1-Row-Count": String(result.sheet1RowCount),
        "X-Export-Sheet2-Row-Count": String(result.sheet2RowCount),
      },
    });
  } catch (error) {
    return apiFailure(error, requestId);
  }
}

function optionalFieldList(body: Record<string, unknown>, key: string): string[] | undefined {
  if (body[key] === undefined) return undefined;
  const values = stringArray(body, key);
  if (values.length === 0) throw new AppError("VALIDATION_FAILED", "至少选择 1 个导出字段");
  return values;
}
