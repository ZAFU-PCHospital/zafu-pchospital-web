import { countMemberRepairStatsMembers } from "@/features/admin/member-stats-export-service";
import { apiFailure, apiSuccess } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { authenticateRequest } from "@/lib/auth/request";

export const runtime = "nodejs";

/**
 * 成员维修统计导出的成员范围人数：`GET /api/v1/admin/members/repair-stats`。
 *
 * 与导出 SQL 同一谓词（全部未删除档案），权限沿用 `data:export`。
 */
export async function GET(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    const { actor } = await authenticateRequest(request, requestId);
    const total = await countMemberRepairStatsMembers(actor);
    return apiSuccess({ total }, requestId, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
