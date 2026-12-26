"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { DashStat, DashStats } from "@/components/ui/dash";
import { MemberAnalytics } from "@/components/member/MemberAnalytics";
import { MemberAvatar } from "@/components/member/MemberAvatar";
import { isDashboardAllClear, pendingServesState } from "@/components/member/dashboard-state";
import { MemberMetrics } from "@/components/member/MemberMetrics";
import { MemberPendingServes } from "@/components/member/MemberPendingServes";
import { MemberRankingPreviewView } from "@/components/member/MemberRankingPreview";
import { MemberRecentRepairs } from "@/components/member/MemberRecentRepairs";
import { MemberSection } from "@/components/member/MemberSection";
import { memberCopy } from "@/config/member";
import { formatShanghaiDate } from "@/lib/shanghai-date";
import { roleLabels } from "@/components/member/MemberIdentityFields";
import type { MemberDashboard as MemberDashboardData } from "@/types/contracts";

/** 欢迎区保持显示；数据区独立处理加载与失败，问候和日期在挂载后计算。 */

export type MemberDashboardProps = {
  /** 服务端已认证的展示名，用于首屏立即渲染欢迎区（避免首屏空壳） */
  initialDisplayName: string;
  roles: readonly string[];
};

export function MemberDashboard({ initialDisplayName, roles }: MemberDashboardProps) {
  const copy = memberCopy.dashboard;
  const [data, setData] = useState<MemberDashboardData | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [now, setNow] = useState<{ greeting: string; date: string; weekday: string } | null>(null);

  useEffect(() => {
    const date = new Date();
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        hour12: false,
        timeZone: "Asia/Shanghai",
      }).format(date),
    );
    const greeting =
      hour < 6
        ? copy.greetings.dawn
        : hour < 11
          ? copy.greetings.morning
          : hour < 14
            ? copy.greetings.noon
            : hour < 18
              ? copy.greetings.afternoon
              : copy.greetings.evening;
    const parts = new Intl.DateTimeFormat("zh-CN", {
      month: "long",
      day: "numeric",
      weekday: "long",
      timeZone: "Asia/Shanghai",
    }).formatToParts(date);
    setNow({
      greeting,
      date: formatShanghaiDate(date.toISOString()),
      weekday: parts.find((part) => part.type === "weekday")?.value ?? "",
    });
    // copy 是构建期常量，不需要进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const response = await fetch("/api/v1/member/dashboard", { cache: "no-store" });
      const json = await response.json();
      if (!json.success) throw new Error(json?.error?.code ?? "DASHBOARD_FAILED");
      setData(json.data as MemberDashboardData);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const profile = data?.profile ?? null;
  const displayName = profile?.displayName ?? initialDisplayName;
  const joinedAt = profile ? formatShanghaiDate(profile.joinedAt) : null;
  const roleText = roleLabels(profile?.roles ?? roles);

  const queueFailed = data?.degraded.includes("workQueue") ?? false;
  const queue = queueFailed ? null : (data?.workQueue ?? null);
  const { items: pendingServes, failed: pendingServesFailed } = pendingServesState(data);
  const allClear = isDashboardAllClear({
    queue,
    pendingServeCount: pendingServes.length,
    pendingServesFailed,
  });

  return (
    <div className="member-workspace__content member-dashboard">
      <header className="wd-head">
        <div className="wd-head__identity">
          <MemberAvatar displayName={displayName} avatarUrl={profile?.avatarUrl} />
          <div className="wd-head__text">
            <h1 className="wd-head__name" id="member-title">
              {now ? `${now.greeting}，${displayName}` : `${copy.welcome}，${displayName}`}
            </h1>
            <p className="wd-head__meta">
              {now ? (
                <span>
                  {now.date} {now.weekday}
                </span>
              ) : null}
              {roleText ? <span>{roleText}</span> : null}
              {joinedAt ? (
                <span>
                  {copy.joinedAtLabel} {joinedAt}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <div className="wd-head__actions">
          <Button href="/member/repairs/new" variant="solid" icon="plus">
            {copy.quickNew}
          </Button>
        </div>
      </header>

      {state === "error" ? (
        <Card variant="notice">
          <p>{memberCopy.common.loadError}</p>
          <Button onClick={() => void load()}>{memberCopy.common.reload}</Button>
        </Card>
      ) : null}

      {state === "loading" ? <DashboardSkeleton /> : null}

      {state === "ready" && data ? (
        <>
          <section className="wd-todo" aria-labelledby="member-action-title">
            <div className="wd-todo__head">
              <div className="wd-todo__heading">
                <h2 className="wd-todo__title" id="member-action-title">
                  {copy.actionTitle}
                </h2>
                <span className="wd-todo__tag">{copy.actionTag}</span>
              </div>
              {allClear ? (
                <p className="wd-todo__clear">
                  <Icon name="check" />
                  <span>{copy.actionAllClear}</span>
                </p>
              ) : null}
            </div>
            {pendingServes.length > 0 ? <MemberPendingServes items={pendingServes} /> : null}
            {pendingServesFailed ? (
              <p className="dash-note">
                {copy.pendingServeLoadFailed}{" "}
                <button className="dash-note__retry" type="button" onClick={() => void load()}>
                  {memberCopy.common.reload}
                </button>
              </p>
            ) : null}
            <DashStats>
              <DashStat
                label={copy.actionPending}
                value={queue?.pendingCount ?? null}
                unit={copy.unitCount}
                href="/member/repairs?status=PENDING"
                active
              />
              <DashStat
                label={copy.actionRejected}
                value={queue?.rejectedCount ?? null}
                unit={copy.unitCount}
                href="/member/repairs?status=REJECTED"
                active
              />
            </DashStats>
            {queueFailed ? (
              <p className="dash-note">
                {memberCopy.common.sectionLoadError}{" "}
                <button className="dash-note__retry" type="button" onClick={() => void load()}>
                  {memberCopy.common.reload}
                </button>
              </p>
            ) : null}
          </section>

          <nav className="wd-quick-strip" aria-label={copy.quickTitle}>
            <span className="wd-quick-strip__label">{copy.quickTitle}</span>
            <div className="wd-quick-strip__links">
              <Link href="/member/repairs">
                <Icon name="fileText" />
                <span>{copy.quickAll}</span>
              </Link>
              <Link href="/member/repair-activities">
                <Icon name="calendar" />
                <span>{copy.quickActivities}</span>
              </Link>
              <Link href="/member/rankings">
                <Icon name="trophy" />
                <span>{copy.quickRankings}</span>
              </Link>
              <Link href="/member/profile">
                <Icon name="user" />
                <span>{copy.quickProfileShort}</span>
              </Link>
            </div>
          </nav>

          <section className="wd-panel wd-panel--metrics" aria-labelledby="member-metrics-title">
            <MemberSection
              id="member-metrics-title"
              title={copy.metricsTitle}
              tag={copy.metricsTag}
              foot={copy.metricsFootnote}
            >
              {data.degraded.includes("repairSummary") ? (
                <SectionError onRetry={() => void load()} />
              ) : (
                <MemberMetrics summary={data.repairSummary} />
              )}
            </MemberSection>
          </section>

          <div className="wd-layout">
            <div className="wd-layout__main">
              <section className="wd-panel wd-panel--recent" aria-labelledby="member-recent-title">
                <MemberSection
                  id="member-recent-title"
                  title={copy.recentTitle}
                  tag={copy.recentTag}
                >
                  {data.degraded.includes("recentRepairs") ? (
                    <SectionError onRetry={() => void load()} />
                  ) : (
                    <MemberRecentRepairs
                      items={data.recentRepairs}
                      moreHref="/member/repairs"
                      moreLabel={copy.recentMore}
                    />
                  )}
                </MemberSection>
              </section>
            </div>

            <aside className="wd-layout__aside">
              <section
                className="wd-panel wd-panel--ranking"
                aria-labelledby="member-ranking-title"
              >
                <MemberSection
                  id="member-ranking-title"
                  title={copy.rankingTitle}
                  tag={copy.rankingTag}
                  action={
                    <Link className="wd-link" href="/member/rankings">
                      <span>{copy.quickRankingsMore}</span>
                      <Icon name="arrowRight" />
                    </Link>
                  }
                >
                  {data.degraded.includes("ranking") ? (
                    <SectionError onRetry={() => void load()} />
                  ) : (
                    <MemberRankingPreviewView preview={data.ranking} />
                  )}
                </MemberSection>
              </section>
            </aside>
          </div>

          <MemberAnalytics />
        </>
      ) : null}
    </div>
  );
}

/** 局部错误占位：仅在**单个区块**加载失败时替换该区块内容。 */
function SectionError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="member-section__error" role="status">
      <p>{memberCopy.common.sectionLoadError}</p>
      <Button onClick={onRetry}>{memberCopy.common.reload}</Button>
    </div>
  );
}

/** 加载骨架：与就绪后的顺序一致（待办 → 快捷条 → 整宽指标 → 双栏 → 图表），欢迎区始终渲染真实内容。 */
function DashboardSkeleton() {
  return (
    <div className="wd-skeleton" role="status" aria-live="polite">
      <span className="sr-only">{memberCopy.common.loading}</span>
      <span className="wd-skeleton__bar wd-skeleton__bar--todo" aria-hidden="true" />
      <span className="wd-skeleton__bar wd-skeleton__bar--quick" aria-hidden="true" />
      <span className="wd-skeleton__bar wd-skeleton__bar--metrics" aria-hidden="true" />
      <div className="wd-skeleton__layout" aria-hidden="true">
        <div className="wd-skeleton__main">
          <span className="wd-skeleton__bar wd-skeleton__bar--recent" />
        </div>
        <span className="wd-skeleton__bar wd-skeleton__bar--ranking" />
      </div>
      <div className="wd-skeleton__analytics" aria-hidden="true">
        <span className="wd-skeleton__bar wd-skeleton__bar--chart" />
        <span className="wd-skeleton__bar wd-skeleton__bar--chart" />
      </div>
    </div>
  );
}
