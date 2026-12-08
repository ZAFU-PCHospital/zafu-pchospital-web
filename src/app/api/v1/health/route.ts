import { getDb } from "@/lib/db/client";
import { apiFailure, apiSuccess } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { buildCommitInfo } from "@/lib/build-info";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    await getDb().$queryRaw`SELECT 1`;
    return apiSuccess(
      {
        status: "ok",
        database: "reachable",
        commit: buildCommitInfo.commit.length === 40 ? buildCommitInfo.commit : null,
      },
      requestId,
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
