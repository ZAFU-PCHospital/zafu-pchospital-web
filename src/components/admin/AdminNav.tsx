"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { AccountMenu } from "@/components/layout/AccountMenu";
import { ShellHomeLink } from "@/components/layout/ShellHomeLink";
import { ShellTabBar, type ShellTab } from "@/components/layout/ShellTabBar";
import { Icon } from "@/components/ui/Icon";
import { adminCopy, adminNavGroups } from "@/config/admin";
import { adminFetch, onAdminDataChanged } from "@/features/admin/admin-client";
import type { AdminDashboardSummary } from "@/features/admin/admin-dashboard";

/** 后台持久导航；待办角标加载失败时隐藏，写操作成功后刷新，导航按意图预取。 */

export type AdminNavProps = {
  /** 服务端已认证的展示名，交给账号菜单做首屏乐观渲染 */
  displayName?: string | null;
};

/** 底部标签栏占位的 href；「更多」抽屉列出其余入口。 */
const TAB_HREFS = ["/admin", "/admin/repairs", "/admin/join-applications", "/admin/members"];

export function AdminNav({ displayName = null }: AdminNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [summary, setSummary] = useState<AdminDashboardSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    let requestSeq = 0;
    const refresh = async () => {
      const seq = ++requestSeq;
      // 与 AdminHome 共用 `adminFetch` 的 15 秒短期缓存与在途去重；写操作成功会先清缓存
      // 再通知，因此这里拿到的是写后的最新待办数。
      const result = await adminFetch<AdminDashboardSummary>("/api/v1/admin/dashboard");
      if (!cancelled && seq === requestSeq && result.ok) setSummary(result.data);
    };
    void refresh();
    const unsubscribe = onAdminDataChanged(() => {
      void refresh();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const badges: Record<string, number | null> = {
    "/admin/repairs": summary?.repairsPending ?? null,
    "/admin/join-applications": summary?.recruitmentFollowup ?? null,
  };

  const tabs: readonly ShellTab[] = [
    { href: "/admin", label: "首页", icon: "home", exact: true },
    { href: "/admin/repairs", label: "审核", icon: "check", badge: badges["/admin/repairs"] },
    {
      href: "/admin/join-applications",
      label: "招募",
      icon: "clipboard",
      badge: badges["/admin/join-applications"],
    },
    { href: "/admin/members", label: "成员", icon: "users" },
  ];

  const moreGroups = adminNavGroups
    .map((group) => ({
      id: group.id,
      title: group.title,
      items: group.items.filter((item) => !TAB_HREFS.includes(item.href)),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <>
      <nav className="admin-nav" aria-label={adminCopy.navLabel}>
        <Link className="admin-nav__brand" href="/admin" prefetch={false}>
          <span className="admin-nav__brand-en">{adminCopy.titleEn}</span>
          <span className="admin-nav__brand-cn">{adminCopy.title}</span>
        </Link>

        <div className="admin-nav__groups">
          {adminNavGroups.map((group) => (
            <div key={group.id} className="admin-nav__group">
              <p className="admin-nav__group-title">{group.title}</p>
              <ul className="admin-nav__list">
                {group.items.map((item) => {
                  const current = pathname === item.href || pathname.startsWith(`${item.href}/`);
                  const raw = badges[item.href];
                  const badge = typeof raw === "number" && raw > 0 ? raw : null;
                  return (
                    <li key={item.href}>
                      <Link
                        className="admin-nav__link"
                        href={item.href}
                        prefetch={false}
                        onMouseEnter={() => router.prefetch(item.href)}
                        onFocus={() => router.prefetch(item.href)}
                        aria-current={current ? "page" : undefined}
                      >
                        <span className="nav-icon">
                          <Icon name={item.icon ?? "fileText"} />
                        </span>
                        <span className="admin-nav__label">{item.label}</span>
                        {badge !== null ? (
                          <span className="nav-badge">{badge > 99 ? "99+" : badge}</span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>

        <div className="admin-nav__foot shell-nav-actions">
          <ShellHomeLink />
          <AccountMenu variant="nav" initialDisplayName={displayName ?? null} />
        </div>
      </nav>

      <ShellTabBar
        tabs={tabs}
        ariaLabel={adminCopy.tabbarLabel}
        more={{
          label: adminCopy.moreLabel,
          menuLabel: adminCopy.moreMenuLabel,
          closeLabel: adminCopy.moreCloseLabel,
          groups: moreGroups,
        }}
      />
    </>
  );
}
