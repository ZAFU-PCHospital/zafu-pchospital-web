import assert from "node:assert/strict";
import test from "node:test";

import { requestAdminDashboard } from "../../src/features/admin/admin-dashboard-request";

/**
 * `/admin` 首屏 `AdminNav` 与 `AdminHome` 会同时请求待办接口。
 * 这里锁定单飞语义：并发只打一次、完成后不缓存（下次仍是实时数据）、
 * 失败返回 null 且下一次可以重试。
 */

type FetchStub = {
  calls: number;
  restore: () => void;
};

function stubFetch(handler: () => Promise<Response>): FetchStub {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return handler();
  }) as typeof fetch;
  return {
    get calls() {
      return calls;
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function okBody(value: unknown): Response {
  return new Response(JSON.stringify({ success: true, data: value }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

test("并发请求只发一次，两个调用方拿到同一份数据", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stub = stubFetch(async () => {
    await gate;
    return okBody({ repairsPending: 3 });
  });
  try {
    const first = requestAdminDashboard();
    const second = requestAdminDashboard();
    assert.equal(stub.calls, 1);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a?.repairsPending, 3);
    assert.equal(b, a);
    assert.equal(stub.calls, 1);
  } finally {
    stub.restore();
  }
});

test("完成后不缓存：下一次请求重新取实时数据", async () => {
  let value = 1;
  const stub = stubFetch(async () => okBody({ repairsPending: value }));
  try {
    const first = await requestAdminDashboard();
    assert.equal(first?.repairsPending, 1);
    value = 2;
    const second = await requestAdminDashboard();
    assert.equal(second?.repairsPending, 2);
    assert.equal(stub.calls, 2);
  } finally {
    stub.restore();
  }
});

test("失败返回 null，且允许下一次重试", async () => {
  const stub = stubFetch(async () => {
    throw new Error("network down");
  });
  try {
    assert.equal(await requestAdminDashboard(), null);
    assert.equal(stub.calls, 1);
  } finally {
    stub.restore();
  }

  const retryStub = stubFetch(async () => okBody({ repairsPending: 0 }));
  try {
    const retried = await requestAdminDashboard();
    assert.equal(retried?.repairsPending, 0);
    assert.equal(retryStub.calls, 1);
  } finally {
    retryStub.restore();
  }
});
