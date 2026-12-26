import assert from "node:assert/strict";
import test from "node:test";

import { GET as schoolCalendarRoute } from "../../src/app/api/v1/school-calendar/route";
import { getSchoolCalendarStatus } from "../../src/features/school-calendar/school-calendar-service";
import type { PrismaClient } from "../../src/generated/prisma/client";

function withDb<T>(row: { semesterStartDate: Date | null } | null, run: () => Promise<T>) {
  const globals = globalThis as typeof globalThis & { __pcHospitalDb?: PrismaClient };
  const previous = globals.__pcHospitalDb;
  globals.__pcHospitalDb = {
    publicContentSetting: {
      findUnique: async () => row,
    },
  } as unknown as PrismaClient;
  return run().finally(() => {
    globals.__pcHospitalDb = previous;
  });
}

test("校历服务：读取设置的开学日期并按上海自然周计算记录期", async () => {
  const status = await withDb({ semesterStartDate: new Date("2026-09-01T00:00:00.000Z") }, () =>
    getSchoolCalendarStatus(new Date("2026-10-15T04:00:00.000Z")),
  );
  assert.deepEqual(status, {
    startDate: "2026-09-01",
    source: "CONFIGURED",
    recording: true,
  });
});

test("校历服务：无配置行或无开学时间时返回兜底状态", async () => {
  const status = await withDb(null, () =>
    getSchoolCalendarStatus(new Date("2027-03-01T04:00:00.000Z")),
  );
  assert.deepEqual(status, {
    startDate: "2027-02-27",
    source: "FALLBACK",
    recording: false,
  });
});

test("公开校历接口：返回成功信封与 no-store，不包含配置人和统计开关", async () => {
  const response = await withDb(null, () =>
    schoolCalendarRoute(
      new Request("http://localhost/api/v1/school-calendar", {
        headers: { "x-request-id": "req_calendar_route" },
      }),
    ),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const json = (await response.json()) as {
    success: boolean;
    data: Record<string, unknown>;
    meta: { requestId: string };
  };
  assert.equal(json.success, true);
  assert.deepEqual(Object.keys(json.data).sort(), ["recording", "source", "startDate"]);
  assert.equal(json.data.source, "FALLBACK");
  assert.equal(typeof json.data.recording, "boolean");
  assert.equal(json.meta.requestId, "req_calendar_route");
});
