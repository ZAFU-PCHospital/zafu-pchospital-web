import { apiFailure, apiSuccess } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { getSchoolCalendarStatus } from "@/features/school-calendar/school-calendar-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公开只读校历状态：开学日期、来源与当前是否处于第 3–12 周记录期。 */
export async function GET(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    const status = await getSchoolCalendarStatus(new Date());
    return apiSuccess(status, requestId, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
