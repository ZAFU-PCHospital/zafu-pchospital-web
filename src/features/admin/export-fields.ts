import { AppError } from "@/lib/api/errors";

/**
 * 自选导出字段的统一解析与白名单校验（三类导出共用）。
 *
 * 入参来自查询串：逗号分隔或重复参数都接受；去重后按白名单校验，
 * 未知键与「传了但一个有效列都不剩」一律 `VALIDATION_FAILED`，
 * 不把用户输入透传成列名。返回 `undefined` 表示调用方未传，保持默认列。
 */
export function parseExportFields(
  raw: readonly string[],
  whitelist: readonly string[],
): string[] | undefined {
  if (raw.length === 0) return undefined;
  const tokens = raw
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new AppError("VALIDATION_FAILED", "至少选择 1 个导出字段");
  const allowed = new Set(whitelist);
  const picked: string[] = [];
  for (const token of tokens) {
    if (!allowed.has(token)) throw new AppError("VALIDATION_FAILED", `不支持的导出字段：${token}`);
    if (!picked.includes(token)) picked.push(token);
  }
  return picked;
}

/** 按预设顺序裁剪列：白名单校验后的键集合决定保留哪些列，顺序永远由预设决定。 */
export function pickInPresetOrder<T>(
  preset: readonly T[],
  keyOf: (item: T) => string,
  fields: readonly string[] | undefined,
  fallback: readonly T[],
): readonly T[] {
  if (!fields) return fallback;
  const wanted = new Set(fields);
  return preset.filter((item) => wanted.has(keyOf(item)));
}
