import {
  enforceRepairActivityIpRateLimit,
  enforceRepairActivityPhoneRateLimit,
} from "@/features/repair-activities/repair-activity-rate-limit";
import { repairActivityService } from "@/features/repair-activities/repair-activity-service";
import { AppError } from "@/lib/api/errors";
import { apiFailure, apiSuccess } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { logActivityRouteResult } from "@/lib/api/route-log";
import { assertSameOrigin, requestContext } from "@/lib/auth/request";
import { normalizePhone } from "@/lib/security/normalization";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const requestId = getRequestId(request.headers);
  const context = requestContext(request, requestId);
  let activityId = "unknown";
  try {
    assertSameOrigin(request);
    const ip = context.ipAddress ?? "unknown";
    // 查号独占 lookup 桶（120 次/分钟）：名额满后的重试 / 刷新不再挤占报名额度，
    // 真正防枚举的仍是姓名 + 手机号双匹配、手机号 5 次/分钟与 nginx 边缘限流。
    enforceRepairActivityIpRateLimit("lookup", ip);
    const body = (await request.json()) as Record<string, unknown>;
    const phoneRaw = String(body.phone ?? "");
    try {
      const phone = normalizePhone(phoneRaw);
      enforceRepairActivityPhoneRateLimit(phone);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "VALIDATION_FAILED") throw error;
    }
    activityId = (await params).id;
    if (!activityId) throw new AppError("VALIDATION_FAILED", "活动 ID 无效");
    const result = await repairActivityService.lookup(
      activityId,
      { name: String(body.name ?? ""), phone: phoneRaw },
      context,
    );
    logActivityRouteResult("lookup", { requestId, activityId, result: "SUCCESS" });
    return apiSuccess(result, requestId);
  } catch (error) {
    const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
    logActivityRouteResult("lookup", { requestId, activityId, result: code });
    return apiFailure(error, requestId);
  }
}
