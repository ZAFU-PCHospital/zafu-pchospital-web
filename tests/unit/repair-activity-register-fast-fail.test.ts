import assert from "node:assert/strict";
import test, { after } from "node:test";

import { repairActivityService } from "../../src/features/repair-activities/repair-activity-service";
import { AppError } from "../../src/lib/api/errors";
import type { PublicRequestContext } from "../../src/types/contracts";

const ACTIVITY_ID = "activity-fast-fail";
const HOUR = 60 * 60 * 1000;
const context: PublicRequestContext = { requestId: "req_fast_fail" };
const input = {
  name: "张三",
  phone: "13800138000",
  issueType: "CLEAN_ONLY",
  consentAccepted: true,
};

// getDb() 在非 production 下复用 globalThis 上的客户端，测试用假实现替代，避免连真实数据库。
const globalDb = globalThis as typeof globalThis & { __pcHospitalDb?: unknown };
const previousDb = globalDb.__pcHospitalDb;
after(() => {
  if (previousDb === undefined) delete globalDb.__pcHospitalDb;
  else globalDb.__pcHospitalDb = previousDb;
});

function activity(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: ACTIVITY_ID,
    deletedAt: null,
    activityAt: new Date(now + 24 * HOUR),
    endsAt: null,
    signupOpensAt: new Date(now - HOUR),
    signupClosesAt: new Date(now + HOUR),
    capacity: 10,
    ...overrides,
  };
}

function fakeDb(options: {
  activity?: ReturnType<typeof activity> | null;
  effectiveCount?: number;
  deviceRegistration?: boolean;
  duplicate?: boolean;
  block?: { blockedUntil: Date; liftedAt: Date | null } | null;
}) {
  const state = { transactionCalls: 0 };
  globalDb.__pcHospitalDb = {
    repairActivity: {
      findFirst: async () => (options.activity === undefined ? activity() : options.activity),
    },
    repairActivityRegistration: {
      count: async () => options.effectiveCount ?? 0,
      findFirst: async ({ where }: { where: { id?: string } }) => {
        if (where.id) return options.deviceRegistration ? { id: where.id } : null;
        return options.duplicate ? { id: "duplicate" } : null;
      },
    },
    repairActivityCustomerBlock: { findUnique: async () => options.block ?? null },
    // 事务一旦开启就记录并抛错：用来断言常见失败路径没有进入行锁事务。
    $transaction: async () => {
      state.transactionCalls += 1;
      throw new Error("unexpected-transaction");
    },
  };
  return state;
}

function assertFastFail(
  code: string,
  options: Parameters<typeof fakeDb>[0],
  device: { registrationId: string } | null = null,
) {
  const state = fakeDb(options);
  return assert
    .rejects(
      () => repairActivityService.register(ACTIVITY_ID, input, context, device),
      (error: unknown) => error instanceof AppError && error.code === code,
    )
    .then(() => assert.equal(state.transactionCalls, 0, `${code} 不应进入行锁事务`));
}

test("活动不存在 / 已结束在只读预检直接失败，不进入行锁事务", async () => {
  await assertFastFail("ACTIVITY_NOT_FOUND", { activity: null });
  await assertFastFail("ACTIVITY_ENDED", {
    activity: activity({ activityAt: new Date(Date.now() - 48 * HOUR) }),
  });
});

test("报名未开始 / 已截止在只读预检直接失败，不进入行锁事务", async () => {
  await assertFastFail("ACTIVITY_NOT_OPEN", {
    activity: activity({ signupOpensAt: new Date(Date.now() + HOUR) }),
  });
  await assertFastFail("ACTIVITY_NOT_OPEN", {
    activity: activity({ signupClosesAt: new Date(Date.now() - HOUR) }),
  });
});

test("名额已满 / 手机号重复 / 已阻断在只读预检直接失败，不进入行锁事务", async () => {
  await assertFastFail("ACTIVITY_FULL", { effectiveCount: 10 });
  await assertFastFail("ACTIVITY_REGISTRATION_DUPLICATE", { duplicate: true });
  await assertFastFail("ACTIVITY_CUSTOMER_BLOCKED", {
    block: { blockedUntil: new Date(Date.now() + 24 * HOUR), liftedAt: null },
  });
});

test("本设备已提交在只读预检直接失败，不进入行锁事务", async () => {
  await assertFastFail(
    "ACTIVITY_DEVICE_ALREADY_REGISTERED",
    { deviceRegistration: true },
    {
      registrationId: "registration-1",
    },
  );
});

test("预检通过才进入行锁事务（事务内仍会复核并发条件）", async () => {
  const state = fakeDb({ effectiveCount: 3 });
  await assert.rejects(
    () => repairActivityService.register(ACTIVITY_ID, input, context),
    (error: unknown) => error instanceof Error && error.message === "unexpected-transaction",
  );
  assert.equal(state.transactionCalls, 1);
});
