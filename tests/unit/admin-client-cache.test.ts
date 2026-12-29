import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  adminFetch,
  clearAdminCache,
  onAdminDataChanged,
} from "../../src/features/admin/admin-client";
import {
  checkClientSession,
  invalidateClientSession,
  sessionMutationFetch,
} from "../../src/lib/auth/client-session";
import type { AccountMeView } from "../../src/types/contracts";

const originalFetch = globalThis.fetch;
const principal = (sessionId = "session-a"): AccountMeView => ({
  userId: "admin-a",
  sessionId,
  displayName: "管理员",
  roles: ["ADMIN"],
  permissions: ["member:manage"],
  memberProfileId: null,
  memberStatus: null,
  mustChangePassword: false,
  rememberMe: false,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  accountAccess: { state: "READY", destination: "/admin", exemptionExpiresAt: null },
});
beforeEach(async () => {
  // 每个用例从一次真实格式的身份确认开始，业务请求断言不混入 /me 流量。
  globalThis.fetch = async () => response(principal());
  await sessionMutationFetch("/reset", { method: "POST" });
  await checkClientSession("");
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  clearAdminCache();
  invalidateClientSession();
});
const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }));

test("删除前开始的分页响应不能重新填充已失效缓存", async () => {
  let finishOldPage!: (value: Response) => void;
  let reads = 0;
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "DELETE") return response(null);
    reads++;
    if (reads === 1)
      return new Promise<Response>((resolve) => {
        finishOldPage = resolve;
      });
    return response([{ id: "remaining" }]);
  };
  const pending = adminFetch<{ id: string }[]>("/applications?page=2");
  await setImmediate();
  await adminFetch("/applications/deleted", { method: "DELETE" });
  finishOldPage(response([{ id: "deleted" }]));
  await pending;
  const refreshed = await adminFetch<{ id: string }[]>("/applications?page=2");
  assert.equal(reads, 2);
  assert.ok(refreshed.ok);
  assert.deepEqual(refreshed.data, [{ id: "remaining" }]);
  await adminFetch("/applications?page=2");
  assert.equal(reads, 2, "没有写操作时仍复用有效缓存");
});

test("显式清理缓存也阻止在途旧响应回填", async () => {
  let finish!: (value: Response) => void;
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    if (reads === 1)
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return response("new");
  };
  const pending = adminFetch("/applications");
  await setImmediate();
  clearAdminCache();
  finish(response("old"));
  await pending;
  assert.deepEqual(await adminFetch("/applications"), {
    ok: true,
    data: "new",
    pagination: undefined,
  });
  assert.equal(reads, 2);
});

test("删除进行中完成的旧读取在删除结束后同样失效", async () => {
  let finishDelete!: (value: Response) => void;
  let reads = 0;
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "DELETE") {
      return new Promise<Response>((resolve) => {
        finishDelete = resolve;
      });
    }
    reads++;
    return response(reads === 1 ? "old" : "new");
  };
  const deletion = adminFetch("/applications/deleted", { method: "DELETE" });
  await setImmediate();
  await adminFetch("/applications");
  finishDelete(response(null));
  await deletion;
  const refreshed = await adminFetch("/applications");
  assert.ok(refreshed.ok);
  assert.equal(refreshed.data, "new");
  assert.equal(reads, 2);
});

test("身份变化后缓存和在途响应都不能作为旧身份成功结果返回", async () => {
  let finish!: (value: Response) => void;
  globalThis.fetch = async () => response("cached-a");
  await adminFetch("/cached");
  globalThis.fetch = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = adminFetch("/pending");
  await setImmediate();
  globalThis.fetch = async () => response(principal("session-b"));
  await checkClientSession("");
  finish(response("late-a"));
  const late = await pending;
  assert.equal(late.ok, false);
  if (!late.ok) assert.equal(late.code, "CLIENT_SESSION_CHANGED");
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    return response("fresh-b");
  };
  const fresh = await adminFetch("/cached");
  assert.ok(fresh.ok);
  assert.equal(fresh.data, "fresh-b");
  assert.equal(reads, 1);
});

test("短期内不同查询共享身份确认，命中缓存不额外请求 /me", async () => {
  invalidateClientSession();
  let sessions = 0,
    reads = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(init?.cache, "no-store");
    if (String(url).startsWith("/api/v1/me")) {
      sessions++;
      return response(principal());
    }
    reads++;
    return response(String(url));
  };
  await Promise.all([adminFetch("/one"), adminFetch("/two")]);
  await adminFetch("/one");
  await adminFetch("/two");
  assert.equal(sessions, 1);
  assert.equal(reads, 2);
});

test("未知身份时绕过缓存，失败的 /me 不使已授权业务请求不可用", async () => {
  invalidateClientSession();
  let reads = 0;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/v1/me")) throw new TypeError("offline");
    reads++;
    return response(reads);
  };
  assert.equal((await adminFetch("/one")).ok, true);
  assert.equal((await adminFetch("/one")).ok, true);
  assert.equal(reads, 2);
  const write = await adminFetch("/one", { method: "PATCH", body: { value: "old-draft" } });
  assert.ok(!write.ok);
  assert.equal(reads, 2, "身份未知时不发送旧页面的写操作");
});

test("鉴权拒绝清除其他路径缓存，且不会把失败信封缓存", async () => {
  let reads = 0;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/v1/me")) return response(principal());
    if (url === "/denied")
      return Response.json({ success: false, error: { code: "FORBIDDEN" } }, { status: 403 });
    reads++;
    return response(reads);
  };
  await adminFetch("/one");
  const denied = await adminFetch("/denied");
  assert.ok(!denied.ok);
  assert.equal(denied.code, "FORBIDDEN");
  await adminFetch("/one");
  assert.equal(reads, 2);
});

test("已取消的调用不能消费命中缓存，也不会发出写请求", async () => {
  globalThis.fetch = async () => response("cached");
  await adminFetch("/one");
  globalThis.fetch = async () => {
    assert.fail("取消后不应请求");
  };
  for (const method of ["GET", "POST"]) {
    const result = await adminFetch("/one", { method, signal: AbortSignal.abort() });
    assert.ok(!result.ok);
    assert.equal(result.code, "REQUEST_ABORTED");
  }
});

test("调用方修改网络结果或缓存命中对象不会污染后续读取", async () => {
  globalThis.fetch = async () => response([{ nested: { name: "original" } }]);
  const first = await adminFetch<{ nested: { name: string } }[]>("/one");
  assert.ok(first.ok);
  first.data[0].nested.name = "mutated";
  const second = await adminFetch<{ nested: { name: string } }[]>("/one");
  assert.ok(second.ok);
  assert.equal(second.data[0].nested.name, "original");
  second.data.push({ nested: { name: "extra" } });
  const third = await adminFetch<unknown[]>("/one");
  assert.ok(third.ok);
  assert.equal(third.data.length, 1);
});

test("同一路径的并发 GET 共享一次在途请求（角标与首页不会双发）", async () => {
  const reads: string[] = [];
  let finish!: (value: Response) => void;
  globalThis.fetch = async (url) => {
    reads.push(String(url));
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  };
  const first = adminFetch<{ value: string }>("/api/v1/admin/dashboard");
  await setImmediate();
  const second = adminFetch<{ value: string }>("/api/v1/admin/dashboard");
  await setImmediate();
  assert.equal(reads.length, 1, "同键并发只发一次请求");
  finish(response({ value: "once" }));
  const [a, b] = await Promise.all([first, second]);
  assert.ok(a.ok);
  assert.ok(b.ok);
  assert.deepEqual(a.data, { value: "once" });
  assert.deepEqual(b.data, { value: "once" });
  // 请求完成后写入缓存：后续调用不再请求。
  assert.deepEqual(await adminFetch("/api/v1/admin/dashboard"), {
    ok: true,
    data: { value: "once" },
    pagination: undefined,
  });
  assert.equal(reads.length, 1);
});

test("写操作成功后通知订阅者，失败写与 GET 不通知且异常互不影响", async (t) => {
  globalThis.fetch = async (_url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST") return response({ saved: true });
    if (method === "PATCH")
      return Response.json(
        { success: false, error: { code: "VALIDATION_FAILED", message: "写失败" } },
        { status: 400 },
      );
    return response("read");
  };
  let notified = 0;
  let healthy = 0;
  const offBroken = onAdminDataChanged(() => {
    notified++;
    throw new Error("listener failed");
  });
  const offHealthy = onAdminDataChanged(() => {
    healthy++;
  });
  t.after(() => {
    offBroken();
    offHealthy();
  });

  await adminFetch("/read");
  assert.deepEqual([notified, healthy], [0, 0], "GET 不触写成功通知");

  const saved = await adminFetch("/write", { method: "POST", body: { value: 1 } });
  assert.ok(saved.ok);
  assert.deepEqual([notified, healthy], [1, 1], "写成功通知所有订阅者，单个异常不影响其他订阅者");

  const rejected = await adminFetch("/write", { method: "PATCH", body: { value: 2 } });
  assert.ok(!rejected.ok);
  assert.deepEqual([notified, healthy], [1, 1], "失败写操作不触发通知");

  offBroken();
  await adminFetch("/write", { method: "POST", body: { value: 3 } });
  assert.deepEqual([notified, healthy], [1, 2], "取消订阅后不再通知");
});

test("写成功通知触发时缓存已清空，订阅方可立即取到写后数据", async (t) => {
  let reads = 0;
  globalThis.fetch = async (_url, init) => {
    if ((init?.method ?? "GET").toUpperCase() === "POST") return response(null);
    reads++;
    return response({ repairsPending: reads === 1 ? 2 : 1 });
  };
  const cached = await adminFetch<{ repairsPending: number }>("/api/v1/admin/dashboard");
  assert.ok(cached.ok);
  assert.deepEqual(cached.data, { repairsPending: 2 });

  let refresh: Promise<unknown> | undefined;
  const off = onAdminDataChanged(() => {
    refresh = adminFetch("/api/v1/admin/dashboard");
  });
  t.after(off);
  await adminFetch("/api/v1/admin/repairs/r1/reviews", { method: "POST", body: {} });
  assert.ok(refresh, "写成功应立即触发订阅方刷新");
  const next = (await refresh) as { ok: boolean; data?: { repairsPending: number } };
  assert.equal(next.ok, true);
  assert.deepEqual(next.data, { repairsPending: 1 });
  assert.equal(reads, 2, "通知前已清缓存，刷新请求不会命中写前结果");
});

test("网络错误、取消与鉴权拒绝的写操作不通知订阅者", async (t) => {
  globalThis.fetch = async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && String(url) === "/offline") throw new TypeError("offline");
    if (method === "POST" && String(url) === "/denied") {
      return Response.json(
        { success: false, error: { code: "FORBIDDEN", message: "当前账号没有权限" } },
        { status: 403 },
      );
    }
    return response("read");
  };
  let notified = 0;
  const off = onAdminDataChanged(() => {
    notified++;
  });
  t.after(off);

  const offline = await adminFetch("/offline", { method: "POST", body: {} });
  assert.ok(!offline.ok);
  assert.equal(offline.code, "NETWORK_ERROR");

  const aborted = await adminFetch("/never", {
    method: "POST",
    body: {},
    signal: AbortSignal.abort(),
  });
  assert.ok(!aborted.ok);
  assert.equal(aborted.code, "REQUEST_ABORTED");

  const denied = await adminFetch("/denied", { method: "POST", body: {} });
  assert.ok(!denied.ok);
  assert.equal(denied.code, "FORBIDDEN");
  assert.equal(notified, 0);
});
