import { memberCopy } from "@/config/member";

/** 个人资料页骨架：与紧凑版成员资料 / 基本资料 / 指标 / 最近记录结构一致。 */
export function MemberProfileSkeleton() {
  return (
    <div
      className="member-workspace__content member-profile-content member-skeleton"
      role="status"
      aria-live="polite"
    >
      <span className="sr-only">{memberCopy.common.loading}</span>
      <div className="member-profile-overview" aria-hidden="true">
        <header className="member-hero">
          <div className="member-hero__identity">
            <span className="member-skeleton__avatar" />
            <div className="member-hero__text">
              <span className="member-skeleton__bar member-skeleton__bar--lg" />
              <span className="member-skeleton__bar member-skeleton__bar--sm" />
            </div>
          </div>
          <div className="member-hero__actions">
            <span className="member-skeleton__button" />
          </div>
        </header>
        <div className="member-section">
          <span className="member-skeleton__bar member-skeleton__bar--sm" />
          <div className="member-skeleton__stack">
            {Array.from({ length: 5 }, (_, index) => (
              <span key={index} className="member-skeleton__bar" />
            ))}
          </div>
        </div>
      </div>
      <div className="member-section" aria-hidden="true">
        <span className="member-skeleton__bar member-skeleton__bar--sm" />
        <span className="member-skeleton__bar member-skeleton__bar--block" />
      </div>
      <div className="member-section" aria-hidden="true">
        <span className="member-skeleton__bar member-skeleton__bar--sm" />
        <div className="member-metrics">
          {Array.from({ length: 4 }, (_, index) => (
            <div className="member-metric" key={index}>
              <span className="member-skeleton__bar member-skeleton__bar--sm" />
              <span className="member-skeleton__bar member-skeleton__bar--lg" />
            </div>
          ))}
        </div>
      </div>
      <div className="member-section" aria-hidden="true">
        <span className="member-skeleton__bar member-skeleton__bar--sm" />
        <div className="member-skeleton__stack">
          {Array.from({ length: 3 }, (_, index) => (
            <span key={index} className="member-skeleton__bar member-skeleton__bar--block" />
          ))}
        </div>
      </div>
    </div>
  );
}
