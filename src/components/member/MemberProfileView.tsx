"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { LoadFailure } from "@/components/ui/LoadFailure";
import { MemberAvatar } from "@/components/member/MemberAvatar";
import {
  MemberIdentityFields,
  joinedAtLabel,
  roleLabels,
  type IdentityField,
} from "@/components/member/MemberIdentityFields";
import { MemberProfileEditor } from "@/components/member/MemberProfileEditor";
import { MemberSection } from "@/components/member/MemberSection";
import { MemberProfileSelfSkeleton } from "@/components/member/MemberProfileSelfSkeleton";
import { memberCopy } from "@/config/member";
import type { MemberSelfProfile, MemberSelfProfileView } from "@/types/contracts";

/**
 * MemberProfileView —— 个人资料页（自己）
 *
 * 数据来源：`GET /api/v1/member/profile` —— 完整的自我可见资料（含 QQ / 学号 / 班级）
 *
 * 页面只负责身份展示与资料维护：维修统计与最近记录统一回到工作台，避免重复。
 * 可编辑的昵称、学号、班级放在主栏的「基本资料」，管理员维护的身份字段放在侧栏，
 * 让「我能改什么」和「我只能看什么」在布局上就有清楚的层级。
 */

export type MemberProfileViewProps = {
  initialDisplayName: string;
};

export function MemberProfileView({ initialDisplayName }: MemberProfileViewProps) {
  const copy = memberCopy.profile;
  const [view, setView] = useState<MemberSelfProfileView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  const load = useCallback(async () => {
    setState("loading");
    try {
      const response = await fetch("/api/v1/member/profile", { cache: "no-store" });
      const json = await response.json();
      if (!json.success) throw new Error(json?.error?.code ?? "PROFILE_FAILED");
      setView(json.data as MemberSelfProfileView);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function applyProfile(next: MemberSelfProfile) {
    setView((current) => (current ? { ...current, profile: next } : current));
  }

  if (state === "error") {
    return (
      <LoadFailure
        message={memberCopy.common.loadError}
        retryLabel={memberCopy.common.reload}
        onRetry={() => load()}
        backHref="/member"
        backLabel={memberCopy.common.backToDashboard}
      />
    );
  }

  if (state === "loading" || !view) {
    return <MemberProfileSelfSkeleton />;
  }

  const { profile } = view;
  const roleText = roleLabels(profile.roles);
  const joinedAt = joinedAtLabel(profile.joinedAt);
  const identityFields: IdentityField[] = [
    { label: copy.fieldRealName, value: profile.realName, muted: !profile.realName },
    {
      label: copy.fieldQq,
      value: profile.qq,
      muted: !profile.qq,
      // QQ 只在这里与内部主页出现；明确标注可见范围，避免用户误以为完全私密。
      visibilityTag: memberCopy.common.internalOnly,
    },
    {
      label: copy.fieldStatus,
      value: memberCopy.common.statusLabels[profile.status] ?? profile.status,
    },
  ];

  return (
    <div className="member-workspace__content member-profile-content">
      <header className="member-profile-head">
        <div className="member-profile-head__identity">
          <MemberAvatar
            displayName={profile.displayName || initialDisplayName}
            avatarUrl={profile.avatarUrl}
            size="lg"
          />
          <div className="member-profile-head__text">
            <p className="member-profile-head__eyebrow">{copy.title}</p>
            <h1 className="member-profile-head__name" id="member-profile-title">
              {profile.displayName || initialDisplayName}
            </h1>
            {roleText || joinedAt ? (
              <p className="member-profile-head__meta">
                {roleText ? <span>{roleText}</span> : null}
                {joinedAt ? (
                  <span>
                    {copy.fieldJoinedAt} {joinedAt}
                  </span>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>
        <div className="member-profile-head__actions">
          <Button href="/member" icon="chevronLeft">
            {memberCopy.common.backToDashboard}
          </Button>
        </div>
      </header>

      <div className="member-profile-grid">
        <div className="member-profile-card member-profile-card--basic">
          <MemberProfileEditor profile={profile} onProfileChange={applyProfile} />
        </div>

        <div className="member-profile-card member-profile-card--identity">
          <MemberSection
            id="member-identity-title"
            title={copy.identityTitle}
            tag={copy.identityTag}
            note={copy.readonlyNote}
            className="member-profile-identity"
          >
            <MemberIdentityFields fields={identityFields} />
          </MemberSection>
        </div>
      </div>
    </div>
  );
}
