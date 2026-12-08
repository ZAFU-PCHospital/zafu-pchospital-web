import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { AppError } from "../../src/lib/api/errors";
import { resetRateLimitsForTests } from "../../src/lib/api/rate-limit";
import {
  enforceRepairActivityIpRateLimit,
  enforceRepairActivityPhoneRateLimit,
  repairActivityIpRateLimitKey,
  repairActivityIpRateLimits,
  repairActivityPhoneRateLimit,
  repairActivityPhoneRateLimitKey,
} from "../../src/features/repair-activities/repair-activity-rate-limit";

beforeEach(() => resetRateLimitsForTests());

function assertRateLimited(action: () => void): void {
  assert.throws(
    action,
    (error: unknown) => error instanceof AppError && error.code === "RATE_LIMITED",
  );
}

test("IP 限流键按端点分命名空间，报名 / 查号 / 取消 / 改类型互不串桶", () => {
  const ip = "203.0.113.7";
  const keys = (["register", "lookup", "cancel", "update"] as const).map((endpoint) =>
    repairActivityIpRateLimitKey(endpoint, ip),
  );
  assert.deepEqual(keys, [
    "activity-register:203.0.113.7",
    "activity-lookup:203.0.113.7",
    "activity-cancel:203.0.113.7",
    "activity-update:203.0.113.7",
  ]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(
    repairActivityIpRateLimitKey("register", ip),
    repairActivityIpRateLimitKey("register", ip),
  );
});

test("手机号桶保持 5 次/分钟，且与任何 IP 桶命名空间不同", () => {
  assert.equal(repairActivityPhoneRateLimitKey("13800138000"), "activity-signup-phone:13800138000");
  assert.deepEqual(repairActivityPhoneRateLimit, { limit: 5, windowMs: 60_000 });
  assert.notEqual(
    repairActivityPhoneRateLimitKey("13800138000"),
    repairActivityIpRateLimitKey("register", "13800138000"),
  );
});

test("阈值按端点放宽：报名 60 次/分钟，查询 / 取消 / 改类型 120 次/分钟", () => {
  assert.deepEqual(repairActivityIpRateLimits.register, { limit: 60, windowMs: 60_000 });
  for (const endpoint of ["lookup", "cancel", "update"] as const) {
    assert.deepEqual(repairActivityIpRateLimits[endpoint], { limit: 120, windowMs: 60_000 });
  }
});

test("报名桶耗尽后查号 / 取消 / 改类型仍有独立额度（校园 NAT 不再互相挤占）", () => {
  const ip = "198.51.100.24";
  for (let index = 0; index < repairActivityIpRateLimits.register.limit; index += 1) {
    enforceRepairActivityIpRateLimit("register", ip);
  }
  assertRateLimited(() => enforceRepairActivityIpRateLimit("register", ip));
  for (const endpoint of ["lookup", "cancel", "update"] as const) {
    for (let index = 0; index < 10; index += 1) {
      enforceRepairActivityIpRateLimit(endpoint, ip);
    }
  }
});

test("同一 IP 的不同手机号各自受 5 次/分钟约束，不占用报名 IP 桶", () => {
  const ip = "198.51.100.25";
  const phone = "13900001111";
  for (let index = 0; index < repairActivityPhoneRateLimit.limit; index += 1) {
    enforceRepairActivityPhoneRateLimit(phone);
  }
  assertRateLimited(() => enforceRepairActivityPhoneRateLimit(phone));
  // 手机号桶触顶不影响同一 IP 的报名额度。
  enforceRepairActivityIpRateLimit("register", ip);
  enforceRepairActivityPhoneRateLimit("13900002222");
});
