import { memberCopy } from "@/config/member";

/** 自己资料页骨架：与「头像摘要 + 基本资料 / 成员身份」双卡结构一致。 */
export function MemberProfileSelfSkeleton() {
  return (
    <div
      className="member-workspace__content member-profile-content member-skeleton"
      role="status"
      aria-live="polite"
    >
      <span className="sr-only">{memberCopy.common.loading}</span>
      <header className="member-profile-head" aria-hidden="true">
        <div className="member-profile-head__identity">
          <span className="member-skeleton__avatar member-skeleton__avatar--lg" />
          <div className="member-profile-head__text">
            <span className="member-skeleton__bar member-skeleton__bar--sm" />
            <span className="member-skeleton__bar member-skeleton__bar--lg" />
            <span className="member-skeleton__bar member-skeleton__bar--sm" />
          </div>
        </div>
        <div className="member-profile-head__actions">
          <span className="member-skeleton__button" />
        </div>
      </header>
      <div className="member-profile-grid" aria-hidden="true">
        <div className="member-profile-card">
          <span className="member-skeleton__bar member-skeleton__bar--sm" />
          <div className="member-skeleton__stack">
            {Array.from({ length: 3 }, (_, index) => (
              <span key={index} className="member-skeleton__bar member-skeleton__bar--block" />
            ))}
          </div>
        </div>
        <div className="member-profile-card">
          <span className="member-skeleton__bar member-skeleton__bar--sm" />
          <div className="member-skeleton__stack">
            {Array.from({ length: 3 }, (_, index) => (
              <span key={index} className="member-skeleton__bar" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
