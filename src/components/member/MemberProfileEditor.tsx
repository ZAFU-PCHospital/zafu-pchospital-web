"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { MEMBER_PROFILE_UPDATED_EVENT, memberCopy } from "@/config/member";
import { CLASS_NAME_MAX_LENGTH, STUDENT_ID_MAX_LENGTH } from "@/lib/security/normalization";
import { MEMBER_NICKNAME_MAX_LENGTH, type MemberSelfProfile } from "@/types/contracts";

/**
 * MemberProfileEditor —— 昵称 / 学号 / 班级编辑
 *
 * 字段走 `PATCH /member/profile`，用 `profile.version` 做乐观锁更新。
 *
 * 关键点：
 * 1. 每次成功保存都必须用响应里的新 `version` 覆盖本地值，否则第二次保存必然 409。
 * 2. 409（版本冲突）与普通失败要给**不同**提示：冲突时引导刷新，而不是让用户重试。
 * 3. 前端只做「长度 + 空白」这样的廉价校验，真实规则以服务端为准；
 *    服务端的 `fieldErrors` 一律原样展示。
 */

export type MemberProfileEditorProps = {
  profile: MemberSelfProfile;
  /** 保存成功后把最新资料回传给父级，保持只读视图同步 */
  onProfileChange: (profile: MemberSelfProfile) => void;
};

type ProfileField = "nickname" | "studentId" | "className";
type Status = {
  kind: "idle" | "saving" | "saved" | "error" | "conflict";
  message?: string;
  /** 出错的字段（服务端 fieldErrors 或前端校验），用于字段级 aria-invalid / 错误关联 */
  field?: ProfileField;
};

export function MemberProfileEditor({ profile, onProfileChange }: MemberProfileEditorProps) {
  const copy = memberCopy.profile;
  const [nickname, setNickname] = useState(profile.nickname ?? "");
  const [studentId, setStudentId] = useState(profile.studentId ?? "");
  const [className, setClassName] = useState(profile.className ?? "");
  const [version, setVersion] = useState(profile.version);

  // 父级刷新资料后同步本地草稿（例如用户点了「取消」重新载入）
  useEffect(() => {
    setNickname(profile.nickname ?? "");
    setStudentId(profile.studentId ?? "");
    setClassName(profile.className ?? "");
    setVersion(profile.version);
  }, [profile]);

  const [profileStatus, setProfileStatus] = useState<Status>({ kind: "idle" });

  const nicknameDirty = nickname !== (profile.nickname ?? "");
  const studentIdDirty = studentId !== (profile.studentId ?? "");
  const classNameDirty = className !== (profile.className ?? "");
  const profileDirty = nicknameDirty || studentIdDirty || classNameDirty;

  const saveProfile = useCallback(async () => {
    const trimmedNickname = nickname.trim();
    if (trimmedNickname.length > MEMBER_NICKNAME_MAX_LENGTH) {
      setProfileStatus({ kind: "error", message: copy.invalidNickname, field: "nickname" });
      return;
    }
    if (studentIdDirty && studentId.trim() === "") {
      setProfileStatus({ kind: "error", message: copy.studentIdRequired, field: "studentId" });
      return;
    }
    if (classNameDirty && className.trim() === "") {
      setProfileStatus({ kind: "error", message: copy.classNameRequired, field: "className" });
      return;
    }

    const payload: {
      nickname?: string | null;
      studentId?: string;
      className?: string;
      version: number;
    } = { version };
    if (nicknameDirty) payload.nickname = trimmedNickname === "" ? null : trimmedNickname;
    if (studentIdDirty) payload.studentId = studentId.trim();
    if (classNameDirty) payload.className = className.trim();

    setProfileStatus({ kind: "saving" });
    try {
      const response = await fetch("/api/v1/member/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(payload),
      });
      const json = await response.json();

      if (!json.success) {
        setProfileStatus(describeFailure(json, copy.conflict, copy.saveFailed));
        return;
      }

      const next = json.data.profile as MemberSelfProfile;
      setVersion(json.data.version);
      onProfileChange(next);
      setProfileStatus({ kind: "saved", message: copy.saved });
      window.dispatchEvent(new Event(MEMBER_PROFILE_UPDATED_EVENT));
    } catch {
      setProfileStatus({ kind: "error", message: copy.saveFailed });
    }
  }, [
    className,
    classNameDirty,
    copy.classNameRequired,
    copy.conflict,
    copy.invalidNickname,
    copy.saveFailed,
    copy.saved,
    copy.studentIdRequired,
    nickname,
    nicknameDirty,
    onProfileChange,
    studentId,
    studentIdDirty,
    version,
  ]);

  const studentIdHint = copy.studentIdHint.replace("{max}", String(STUDENT_ID_MAX_LENGTH));
  const classNameHint = copy.classNameHint.replace("{max}", String(CLASS_NAME_MAX_LENGTH));
  const nicknameHint = copy.nicknameHint.replace("{max}", String(MEMBER_NICKNAME_MAX_LENGTH));
  const invalidField = profileStatus.kind === "error" ? profileStatus.field : undefined;
  const studentIdInvalid = invalidField === "studentId";
  const classNameInvalid = invalidField === "className";
  const nicknameInvalid = invalidField === "nickname";

  return (
    <div className="member-section">
      <header className="member-section__head">
        <h2 className="member-section__title" id="member-basic-title">
          {copy.basicInfoTitle}
        </h2>
        <span className="member-section__tag">{copy.basicInfoTag}</span>
      </header>
      <form
        className="member-form"
        aria-labelledby="member-basic-title"
        onSubmit={(event) => {
          event.preventDefault();
          void saveProfile();
        }}
      >
        <label className="field">
          <span className="field__label">{copy.fieldStudentId}</span>
          <input
            className="field__input"
            id="member-student-id"
            value={studentId}
            aria-required="true"
            aria-invalid={studentIdInvalid || undefined}
            aria-describedby={`member-student-id-hint${studentIdInvalid ? " member-profile-status" : ""}`}
            maxLength={STUDENT_ID_MAX_LENGTH}
            placeholder={copy.studentIdPlaceholder}
            onChange={(event) => {
              setStudentId(event.target.value);
              setProfileStatus({ kind: "idle" });
            }}
          />
          <span className="member-section__note" id="member-student-id-hint">
            {studentIdHint}
          </span>
        </label>
        <label className="field">
          <span className="field__label">{copy.fieldClassName}</span>
          <input
            className="field__input"
            id="member-class-name"
            value={className}
            aria-required="true"
            aria-invalid={classNameInvalid || undefined}
            aria-describedby={`member-class-name-hint${classNameInvalid ? " member-profile-status" : ""}`}
            maxLength={CLASS_NAME_MAX_LENGTH}
            placeholder={copy.classNamePlaceholder}
            onChange={(event) => {
              setClassName(event.target.value);
              setProfileStatus({ kind: "idle" });
            }}
          />
          <span className="member-section__note" id="member-class-name-hint">
            {classNameHint}
          </span>
        </label>
        <label className="field">
          <span className="field__label">{copy.nicknameLabel}</span>
          <input
            className="field__input"
            id="member-nickname"
            value={nickname}
            aria-invalid={nicknameInvalid || undefined}
            aria-describedby={`member-nickname-hint${nicknameInvalid ? " member-profile-status" : ""}`}
            maxLength={MEMBER_NICKNAME_MAX_LENGTH}
            placeholder={copy.nicknamePlaceholder}
            onChange={(event) => {
              setNickname(event.target.value);
              setProfileStatus({ kind: "idle" });
            }}
          />
          <span className="member-section__note" id="member-nickname-hint">
            {nicknameHint}
          </span>
        </label>
        <div className="member-form__actions">
          <Button
            type="submit"
            variant="solid"
            disabled={profileStatus.kind === "saving" || !profileDirty}
          >
            {profileStatus.kind === "saving" ? memberCopy.common.saving : memberCopy.common.save}
          </Button>
          {profileDirty ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setNickname(profile.nickname ?? "");
                setStudentId(profile.studentId ?? "");
                setClassName(profile.className ?? "");
                setProfileStatus({ kind: "idle" });
              }}
            >
              {memberCopy.common.cancel}
            </Button>
          ) : null}
        </div>
        <StatusLine status={profileStatus} id="member-profile-status" />
      </form>
    </div>
  );
}

/** 把失败响应翻译成展示状态：版本冲突单列，其余按普通失败处理。 */
function describeFailure(
  json: { error?: { code?: string; message?: string; fieldErrors?: unknown } },
  conflictLabel: string,
  fallbackLabel: string,
): Status {
  // 服务端乐观锁冲突的唯一错误码，见 `src/lib/api/errors.ts`。
  if (json.error?.code === "MEMBER_PROFILE_VERSION_CONFLICT") {
    return { kind: "conflict", message: conflictLabel };
  }
  // 服务端逐字段错误优先（例如昵称含控制字符），否则用服务端 message，最后才兜底。
  const fieldErrors = json.error?.fieldErrors as Record<string, string[]> | undefined;
  const firstEntry = fieldErrors
    ? Object.entries(fieldErrors).find(([, messages]) => messages?.length)
    : undefined;
  const rawField = firstEntry?.[0];
  const field: ProfileField | undefined =
    rawField === "nickname" || rawField === "studentId" || rawField === "className"
      ? rawField
      : undefined;
  return {
    kind: "error",
    message: firstEntry?.[1]?.[0] ?? json.error?.message ?? fallbackLabel,
    field,
  };
}

function StatusLine({ status, id }: { status: Status; id?: string }) {
  if (status.kind === "idle" || !status.message) return null;
  return (
    <p
      id={id}
      className={`member-form__status ${status.kind === "error" || status.kind === "conflict" ? "member-form__status--error" : ""}`}
      role={status.kind === "error" || status.kind === "conflict" ? "alert" : "status"}
      aria-live="polite"
    >
      {status.message}
    </p>
  );
}
