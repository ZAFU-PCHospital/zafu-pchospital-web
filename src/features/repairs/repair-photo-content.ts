import { createHash } from "node:crypto";

export type RepairPhotoContentVariant = "display" | "thumb";

/**
 * 照片 content 的强 ETag：`sha256(hex(sha256Digest):variant:storageKey)`。
 *
 * 只依赖数据库里已有的摘要、变体与文件键，**不读文件** —— 条件请求命中时可以直接 304。
 * 内容变化时（重新生成变体 / 回填后文件键变化）ETag 随之变化。
 */
export function repairPhotoContentEtag(input: {
  sha256Digest: Uint8Array;
  variant: RepairPhotoContentVariant;
  storageKey: string;
}): string {
  const digestHex = Buffer.from(input.sha256Digest).toString("hex");
  return `"${createHash("sha256")
    .update(`${digestHex}:${input.variant}:${input.storageKey}`)
    .digest("hex")}"`;
}

/**
 * 变体候选文件键（按优先级，只由数据库元数据决定）。
 *
 * 历史照片没有 `thumbnailKey`、新照片缩略图文件缺失时都回退到展示图，与 `open()` 同口径；
 * 第一项同时用于计算条件请求的 ETag。
 */
export function repairPhotoVariantStorageKeys(
  photo: { storageKey: string; thumbnailKey: string | null },
  variant: RepairPhotoContentVariant,
): string[] {
  if (variant === "display") return [photo.storageKey];
  return photo.thumbnailKey ? [photo.thumbnailKey, photo.storageKey] : [photo.storageKey];
}

/**
 * 私有缓存：照片只对有权限的会话可见，允许浏览器短期复用。
 * display 5 分钟、thumb 1 小时；权限撤销后最多在这个窗口内还能看到已缓存的图。
 */
export const repairPhotoContentCacheControl: Record<RepairPhotoContentVariant, string> = {
  display: "private, max-age=300",
  thumb: "private, max-age=3600",
};

export function repairPhotoContentHeaders(
  variant: RepairPhotoContentVariant,
  etag: string,
): Record<string, string> {
  return {
    ETag: etag,
    "Cache-Control": repairPhotoContentCacheControl[variant],
    "X-Content-Type-Options": "nosniff",
  };
}

/** `If-None-Match` 命中：逗号分隔、允许弱校验前缀；`*` 视为命中。 */
export function isIfNoneMatchHit(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((raw) => {
    const value = raw.trim();
    return value === "*" || value === etag || value === `W/${etag}`;
  });
}
