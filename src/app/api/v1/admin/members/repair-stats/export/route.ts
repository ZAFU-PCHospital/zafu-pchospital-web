import { withExportSlot } from "@/features/admin/export-admission";
import { memberRepairStatsExportService } from "@/features/admin/member-stats-export-service";
import { AppError } from "@/lib/api/errors";
import { apiFailure } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { authenticateRequest } from "@/lib/auth/request";
import { ExportFormat } from "@/types/contracts";
import type { ExportFormat as Format } from "@/types/contracts";

export const runtime = "nodejs";

/**
 * 成员维修统计导出：`GET /api/v1/admin/members/repair-stats/export`。
 *
 * 参数：`format=csv|xlsx`、`repairDateFrom` / `repairDateTo`（上海自然日）、
 * `fields`（维度 + 指标白名单，逗号分隔或重复参数，缺省全部 9 列）。
 * 聚合谓词与排行榜同源（成员范围含全部未删除档案）；权限沿用 `data:export`，
 * 并经过导出并发名额闸门。
 */
export async function GET(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    const { actor } = await authenticateRequest(request, requestId);
    const params = new URL(request.url).searchParams;
    const raw = (params.get("format") ?? "CSV").toUpperCase();
    if (!(ExportFormat as readonly string[]).includes(raw))
      throw new AppError("EXPORT_FORMAT_INVALID", "导出格式只支持 csv 或 xlsx");
    const result = await withExportSlot(actor, request.signal, () =>
      memberRepairStatsExportService.export(
        {
          repairDateFrom: params.get("repairDateFrom") ?? undefined,
          repairDateTo: params.get("repairDateTo") ?? undefined,
          fields: params.getAll("fields"),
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
      },
    });
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
