import assert from "node:assert/strict";
import test from "node:test";

import { updateProfileInput } from "../../src/features/member-profile/member-profile-http";
import { memberProfilePolicy } from "../../src/features/member-profile/member-profile-policy";
import {
  normalizeClassNameUpdate,
  normalizeStudentIdUpdate,
} from "../../src/features/member-profile/member-profile-types";
import { AppError } from "../../src/lib/api/errors";
import {
  CLASS_NAME_LENGTH_MESSAGE,
  STUDENT_ID_LENGTH_MESSAGE,
} from "../../src/lib/security/normalization";

test("成员自助资料接口接受昵称、学号、班级与版本，拒绝用 null 清空学号/班级", () => {
  assert.deepEqual(
    updateProfileInput({
      version: 3,
      nickname: "小林",
      studentId: "20230001",
      className: "计算机 233",
    }),
    { version: 3, nickname: "小林", studentId: "20230001", className: "计算机 233" },
  );
  for (const field of ["studentId", "className"]) {
    assert.throws(
      () => updateProfileInput({ version: 2, [field]: null }),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === "VALIDATION_FAILED" &&
        Boolean(error.fieldErrors?.[field]),
    );
  }
  // 缺席字段不补默认值，由 Service 视为「不变」。
  assert.deepEqual(updateProfileInput({ version: 1, nickname: null }), {
    version: 1,
    nickname: null,
  });
});

test("成员自助资料接口仍拒绝受控字段与非法类型", () => {
  for (const field of ["realName", "qq", "status", "joinedAt", "roles", "department", "userId"]) {
    assert.throws(
      () => updateProfileInput({ version: 1, [field]: "x" }),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === "VALIDATION_FAILED" &&
        Boolean(error.fieldErrors?.[field]),
    );
  }
  for (const field of ["studentId", "className"]) {
    for (const value of [1, true, {}, []]) {
      assert.throws(
        () => updateProfileInput({ version: 1, [field]: value }),
        (error: unknown) =>
          error instanceof AppError &&
          error.code === "VALIDATION_FAILED" &&
          Boolean(error.fieldErrors?.[field]),
      );
    }
  }
  assert.throws(
    () => updateProfileInput({ nickname: 1, version: 1 }),
    (error: unknown) =>
      error instanceof AppError && error.code === "MEMBER_PROFILE_INVALID_NICKNAME",
  );
});

test("学号与班级规范化只有不变与赋值，空值与超长被拒", () => {
  assert.deepEqual(normalizeStudentIdUpdate(undefined), { kind: "UNCHANGED" });
  assert.deepEqual(normalizeStudentIdUpdate(" 0012345 "), { kind: "SET", value: "0012345" });
  assert.deepEqual(normalizeClassNameUpdate(" 计算机 233 "), {
    kind: "SET",
    value: "计算机 233",
  });

  for (const value of [null, "", "   "]) {
    assert.throws(
      () => normalizeStudentIdUpdate(value),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === "VALIDATION_FAILED" &&
        Boolean(error.fieldErrors?.studentId),
    );
    assert.throws(
      () => normalizeClassNameUpdate(value),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === "VALIDATION_FAILED" &&
        Boolean(error.fieldErrors?.className),
    );
  }

  assert.throws(
    () => normalizeStudentIdUpdate("x".repeat(33)),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === "VALIDATION_FAILED" &&
      error.fieldErrors?.studentId?.[0] === STUDENT_ID_LENGTH_MESSAGE,
  );
  assert.throws(
    () => normalizeClassNameUpdate("x".repeat(81)),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === "VALIDATION_FAILED" &&
      error.fieldErrors?.className?.[0] === CLASS_NAME_LENGTH_MESSAGE,
  );
});

test("自我资料的可编辑字段白名单包含昵称、学号、班级与技能", () => {
  const row = {
    id: "profile-1",
    userId: "user-1",
    realName: "测试成员",
    studentId: null,
    className: null,
    nickname: null,
    avatarUrl: null,
    status: "ACTIVE",
    version: 1,
    joinedAt: new Date("2026-09-01T00:00:00.000Z"),
    user: { displayName: null, status: "ACTIVE", identities: [], roles: [] },
  };
  const profile = memberProfilePolicy.toSelf(row, []);
  assert.deepEqual(profile.editableFields, ["nickname", "studentId", "className", "skills"]);
});
