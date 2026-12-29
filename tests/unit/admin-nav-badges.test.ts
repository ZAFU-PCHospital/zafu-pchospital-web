import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";

import type { ShellTab } from "../../src/components/layout/ShellTabBar";
import { adminCopy } from "../../src/config/admin";
import { adminFetch, clearAdminCache } from "../../src/features/admin/admin-client";
import { invalidateClientSession } from "../../src/lib/auth/client-session";
import type { AccountMeView } from "../../src/types/contracts";
import { element, mountClient, React } from "../support/react-client";

const require = createRequire(import.meta.url);
const { PathnameContext } = require("next/dist/shared/lib/hooks-client-context.shared-runtime") as {
  PathnameContext: unknown;
};
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as {
  AppRouterContext: unknown;
};

const principal: AccountMeView = {
  userId: "admin-a",
  sessionId: "session-a",
  displayName: "管理员",
  roles: ["ADMIN"],
  permissions: ["member:manage", "repair:review"],
  memberProfileId: null,
  memberStatus: null,
  mustChangePassword: false,
  rememberMe: false,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  accountAccess: { state: "READY", destination: "/admin", exemptionExpiresAt: null },
};

type Summary = {
  repairsPending: number;
  recruitmentFollowup: number;
  provisionFailed: number;
  inviteActive: number;
  memberTotal: number;
  generatedAt: string;
};

async function flush() {
  for (let i = 0; i < 10; i += 1) await setImmediate();
}

async function mountNav(t: TestContext, options: { holdDashboardCalls?: readonly number[] } = {}) {
  let pendingRepairs = 2;
  let dashboardReads = 0;
  const heldDashboard = new Map<number, (response: Response) => void>();
  const summaryOf = (overrides: Partial<Summary> = {}): Summary => ({
    repairsPending: pendingRepairs,
    recruitmentFollowup: 3,
    provisionFailed: 0,
    inviteActive: 0,
    memberTotal: 0,
    generatedAt: "2026-12-29T00:00:00.000Z",
    ...overrides,
  });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/api/v1/me") {
      return Response.json({ success: true, data: principal });
    }
    if (url.pathname === "/api/v1/admin/dashboard") {
      const call = ++dashboardReads;
      if (options.holdDashboardCalls?.includes(call)) {
        return new Promise<Response>((resolve) => {
          heldDashboard.set(call, resolve);
        });
      }
      return Response.json({ success: true, data: summaryOf() });
    }
    if (url.pathname === "/api/v1/admin/repairs/r1/reviews" && method === "POST") {
      pendingRepairs = Math.max(0, pendingRepairs - 1);
      return Response.json({ success: true, data: { id: "r1", status: "APPROVED" } });
    }
    if (url.pathname === "/api/v1/admin/repairs/r1" && method === "DELETE") {
      return Response.json({ success: true, data: null });
    }
    throw new Error(`unexpected ${method} ${url.pathname}`);
  });
  t.mock.method(React, "useContext", (context: unknown) => {
    if (context === PathnameContext) return "/admin/repairs";
    if (context === AppRouterContext) {
      return {
        back() {},
        forward() {},
        refresh() {},
        push() {},
        replace() {},
        prefetch() {},
      };
    }
    return {
      back() {},
      forward() {},
      refresh() {},
      push() {},
      replace() {},
      prefetch() {},
    };
  });
  clearAdminCache();
  invalidateClientSession();
  const { AdminNav } = await import("../../src/components/admin/AdminNav");
  const mounted = mountClient(t, () => AdminNav({ displayName: "管理员" }));
  t.after(() => {
    mounted.unmount();
    clearAdminCache();
    invalidateClientSession();
  });
  const view = () => mounted.view();
  view();
  await flush();
  view();
  const tabbar = () =>
    element(view(), (e) => e.props.ariaLabel === adminCopy.tabbarLabel).props as unknown as {
      tabs: readonly ShellTab[];
    };
  const badge = (href: string) => tabbar().tabs.find((tab) => tab.href === href)?.badge;
  return {
    view,
    badge,
    dashboardReads: () => dashboardReads,
    pendingRepairs: () => pendingRepairs,
    mounted,
    resolveDashboard: async (call: number, overrides: Partial<Summary> = {}) => {
      const resolve = heldDashboard.get(call);
      assert.ok(resolve, `dashboard 第 ${call} 次请求未被挂起`);
      resolve(Response.json({ success: true, data: summaryOf(overrides) }));
      await flush();
    },
  };
}

test("待办角标初始取数，审核写成功后立即刷新并更新审核/招募角标", async (t) => {
  const nav = await mountNav(t);
  assert.equal(nav.dashboardReads(), 1);
  assert.equal(nav.badge("/admin/repairs"), 2);
  assert.equal(nav.badge("/admin/join-applications"), 3);

  const saved = await adminFetch("/api/v1/admin/repairs/r1/reviews", {
    method: "POST",
    body: { decision: "APPROVED" },
  });
  assert.ok(saved.ok);
  await flush();
  nav.view();

  assert.equal(nav.dashboardReads(), 2, "一次写成功只触发一次 dashboard 刷新");
  assert.equal(nav.pendingRepairs(), 1);
  assert.equal(nav.badge("/admin/repairs"), 1);
  assert.equal(nav.badge("/admin/join-applications"), 3);

  const deleted = await adminFetch("/api/v1/admin/repairs/r1", {
    method: "DELETE",
    body: { reason: "重复记录" },
  });
  assert.ok(deleted.ok);
  await flush();
  nav.view();
  assert.equal(nav.dashboardReads(), 3, "删除等写操作成功同样触发刷新");
  assert.equal(nav.badge("/admin/repairs"), 1);
});

test("卸载后取消订阅，后续写操作不再触发 dashboard 请求", async (t) => {
  const nav = await mountNav(t);
  assert.equal(nav.dashboardReads(), 1);

  nav.mounted.unmount();
  const saved = await adminFetch("/api/v1/admin/repairs/r1/reviews", {
    method: "POST",
    body: { decision: "APPROVED" },
  });
  assert.ok(saved.ok);
  await flush();
  assert.equal(nav.dashboardReads(), 1, "卸载后不应再刷新角标");
});

test("连续写操作导致刷新响应乱序时，旧响应不覆盖新计数", async (t) => {
  const nav = await mountNav(t, { holdDashboardCalls: [2] });
  assert.equal(nav.badge("/admin/repairs"), 2);

  const first = await adminFetch("/api/v1/admin/repairs/r1/reviews", {
    method: "POST",
    body: { decision: "APPROVED" },
  });
  assert.ok(first.ok);
  await flush();
  nav.view();
  assert.equal(nav.dashboardReads(), 2);
  assert.equal(nav.badge("/admin/repairs"), 2, "第二次刷新被挂起时保留旧值");

  const second = await adminFetch("/api/v1/admin/repairs/r1/reviews", {
    method: "POST",
    body: { decision: "APPROVED" },
  });
  assert.ok(second.ok);
  await flush();
  nav.view();
  assert.equal(nav.dashboardReads(), 3);
  assert.equal(nav.badge("/admin/repairs"), 0);

  await nav.resolveDashboard(2, { repairsPending: 1 });
  nav.view();
  assert.equal(nav.badge("/admin/repairs"), 0, "迟到的旧刷新响应不能覆盖新计数");
});

test("卸载后迟到的刷新响应不再写回角标", async (t) => {
  const nav = await mountNav(t, { holdDashboardCalls: [2] });
  const saved = await adminFetch("/api/v1/admin/repairs/r1/reviews", {
    method: "POST",
    body: { decision: "APPROVED" },
  });
  assert.ok(saved.ok);
  await flush();
  assert.equal(nav.dashboardReads(), 2);

  nav.mounted.unmount();
  await nav.resolveDashboard(2, { repairsPending: 1 });
  nav.view();
  assert.equal(nav.badge("/admin/repairs"), 2, "卸载后 cancelled 应忽略迟到结果");
});
