import { AppError } from "@/lib/api/errors";
import {
  CLASS_NAME_LENGTH_MESSAGE,
  CLASS_NAME_MAX_LENGTH,
  STUDENT_ID_LENGTH_MESSAGE,
  STUDENT_ID_MAX_LENGTH,
  trimRequiredTextField,
} from "@/lib/security/normalization";
import { MEMBER_NICKNAME_MAX_LENGTH } from "@/types/contracts";

/**
 * 昵称规范化与校验（M3 任务书 §10.2）。
 *
 * 规则：
 * - 去首尾空白后为 1–64 字符；
 * - 允许显式 `null`（或空串）清空；
 * - 不接受仅为空白的字符串（视为清空输入而非合法昵称）；
 * - 拒绝控制字符与零宽字符，避免存储层出现不可见内容。
 */

const CONTROL_OR_INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\uFEFF]/;

export type FieldNormalization =
  | { kind: "UNCHANGED" }
  | { kind: "CLEAR" }
  | { kind: "SET"; value: string };

/**
 * 把外部输入规范化为「不变 / 清空 / 赋值」三种意图。
 * 抛出 `MEMBER_PROFILE_INVALID_NICKNAME` 时带 `fieldErrors.nickname`，供统一信封使用。
 */
export function normalizeNickname(input: unknown): FieldNormalization {
  if (input === undefined) return { kind: "UNCHANGED" };
  if (input === null) return { kind: "CLEAR" };
  if (typeof input !== "string") {
    throw invalidNickname("昵称必须是字符串或 null");
  }
  const trimmed = input.trim();
  if (trimmed === "") return { kind: "CLEAR" };
  if (CONTROL_OR_INVISIBLE.test(trimmed)) {
    throw invalidNickname("昵称不能包含控制字符或不可见字符");
  }
  // 按 Unicode 码点计数，避免 emoji / 汉字被按 UTF-16 单元误判超长。
  const length = [...trimmed].length;
  if (length > MEMBER_NICKNAME_MAX_LENGTH) {
    throw invalidNickname(`昵称长度不能超过 ${MEMBER_NICKNAME_MAX_LENGTH} 个字符`);
  }
  return { kind: "SET", value: trimmed };
}

function invalidNickname(message: string): AppError {
  return new AppError("MEMBER_PROFILE_INVALID_NICKNAME", message, {
    fieldErrors: { nickname: [message] },
  });
}

/**
 * 学号 / 班级的自助更新规范化：与昵称一样区分「不变 / 赋值」，但不允许清空。
 *
 * 成员档案里的学号与班级可为历史空白（未填写），历史空白成员未提交该字段时保持原值；
 * 一旦提交就必须复用 issue #147 的 `trimRequiredTextField`（trim 后 1–32 / 1–80 字符、保留前导零）。
 */
export type RequiredFieldNormalization = { kind: "UNCHANGED" } | { kind: "SET"; value: string };

export function normalizeStudentIdUpdate(input: unknown): RequiredFieldNormalization {
  return normalizeRequiredOptionalField(input, {
    field: "studentId",
    label: "学号",
    maxLength: STUDENT_ID_MAX_LENGTH,
    lengthMessage: STUDENT_ID_LENGTH_MESSAGE,
  });
}

export function normalizeClassNameUpdate(input: unknown): RequiredFieldNormalization {
  return normalizeRequiredOptionalField(input, {
    field: "className",
    label: "班级",
    maxLength: CLASS_NAME_MAX_LENGTH,
    lengthMessage: CLASS_NAME_LENGTH_MESSAGE,
  });
}

function normalizeRequiredOptionalField(
  input: unknown,
  config: {
    field: "studentId" | "className";
    label: string;
    maxLength: number;
    lengthMessage: string;
  },
): RequiredFieldNormalization {
  if (input === undefined) return { kind: "UNCHANGED" };
  if (typeof input !== "string") {
    const message = `${config.label}必须是字符串`;
    throw new AppError("VALIDATION_FAILED", message, {
      fieldErrors: { [config.field]: [message] },
    });
  }
  const normalized = trimRequiredTextField(input, config.maxLength);
  if (normalized === null) {
    throw new AppError("VALIDATION_FAILED", config.lengthMessage, {
      fieldErrors: { [config.field]: [config.lengthMessage] },
    });
  }
  return { kind: "SET", value: normalized };
}
