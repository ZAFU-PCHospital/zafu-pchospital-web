import {
  isIfNoneMatchHit,
  repairPhotoContentHeaders,
} from "@/features/repairs/repair-photo-content";
import { repairPhotoService } from "@/features/repairs/repair-photo-service";
import { AppError } from "@/lib/api/errors";
import { apiFailure } from "@/lib/api/response";
import { getRequestId } from "@/lib/api/request-id";
import { authenticateRequest } from "@/lib/auth/request";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: { params: Promise<{ photoId: string }> }) {
  const requestId = getRequestId(request.headers);
  try {
    const { actor } = await authenticateRequest(request, requestId);
    const variantParam = new URL(request.url).searchParams.get("variant");
    if (variantParam !== null && variantParam !== "display" && variantParam !== "thumb") {
      throw new AppError("VALIDATION_FAILED", "照片变体参数无效");
    }
    const variant = variantParam === "thumb" ? "thumb" : "display";
    // 先鉴权，再用数据库元数据算 ETag：命中 If-None-Match 直接 304，不读整张图。
    const content = await repairPhotoService.describe((await params).photoId, actor, variant);
    if (isIfNoneMatchHit(request.headers.get("if-none-match"), content.etag)) {
      return new Response(null, {
        status: 304,
        headers: repairPhotoContentHeaders(variant, content.etag),
      });
    }
    const { bytes, mimeType, etag } = await repairPhotoService.read(content, actor);
    const headers = {
      ...repairPhotoContentHeaders(variant, etag),
      "Content-Type": mimeType,
      "Content-Length": String(bytes.byteLength),
    };
    const body = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    return new Response(body, { headers });
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
