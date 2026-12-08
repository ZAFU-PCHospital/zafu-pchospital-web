import { AppError } from "@/lib/api/errors";
import { uploadLimits } from "./repair-photo-storage";

/** 在 multipart 缓冲前检查声明体积；无 Content-Length 的请求由反向代理限制请求体。 */
export function assertPhotoRequestSize(request: Request): void {
  const raw = request.headers.get("content-length");
  if (raw === null) return;
  if (!/^\d+$/.test(raw)) throw new AppError("VALIDATION_FAILED", "请求体长度无效");
  const { maxBytes, maxFiles } = uploadLimits();
  const maxBodyBytes = maxBytes * maxFiles + 1024 * 1024;
  if (BigInt(raw) > BigInt(maxBodyBytes))
    throw new AppError("REPAIR_PHOTO_TOO_LARGE", "本次上传总体积过大，请减少照片后重试");
}
