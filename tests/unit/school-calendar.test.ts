import assert from "node:assert/strict";
import test from "node:test";

import {
  dbDateToSemesterDate,
  isValidSemesterDate,
  lanternFestivalDate,
  resolveRecruitmentCycle,
  resolveSchoolCalendar,
  resolveSemesterStart,
  semesterDateToDbDate,
} from "../../src/lib/school-calendar";

test("元宵节日期换算与常见年份一致", () => {
  assert.equal(lanternFestivalDate(2026), "2026-03-03");
  assert.equal(lanternFestivalDate(2027), "2027-02-20");
  assert.equal(lanternFestivalDate(2028), "2028-02-09");
});

test("开学时间兜底：秋季 9/1、1 月沿用上一年 9/1、春季元宵后一周", () => {
  assert.deepEqual(resolveSemesterStart(null, new Date("2026-08-15T04:00:00.000Z")), {
    startDate: "2026-09-01",
    source: "FALLBACK",
  });
  assert.deepEqual(resolveSemesterStart(null, new Date("2026-10-15T04:00:00.000Z")), {
    startDate: "2026-09-01",
    source: "FALLBACK",
  });
  assert.deepEqual(resolveSemesterStart(null, new Date("2027-01-15T04:00:00.000Z")), {
    startDate: "2026-09-01",
    source: "FALLBACK",
  });
  assert.deepEqual(resolveSemesterStart(null, new Date("2027-03-15T04:00:00.000Z")), {
    startDate: "2027-02-27",
    source: "FALLBACK",
  });
});

test("配置有效时优先；过期或不属于当前学期的配置自动回退", () => {
  assert.deepEqual(resolveSemesterStart("2026-09-15", new Date("2026-10-20T04:00:00.000Z")), {
    startDate: "2026-09-15",
    source: "CONFIGURED",
  });
  assert.deepEqual(resolveSemesterStart("2027-02-25", new Date("2027-03-15T04:00:00.000Z")), {
    startDate: "2027-02-25",
    source: "CONFIGURED",
  });
  // 春季仍残留上一期秋季日期 → 回退兜底并应继续提醒。
  assert.deepEqual(resolveSemesterStart("2026-09-01", new Date("2027-03-15T04:00:00.000Z")), {
    startDate: "2027-02-27",
    source: "FALLBACK",
  });
  // 无效日期同样走兜底。
  assert.deepEqual(resolveSemesterStart("2026-02-30", new Date("2026-10-20T04:00:00.000Z")), {
    startDate: "2026-09-01",
    source: "FALLBACK",
  });
});

test("配置开学日期属于当前学期月份才有效，跨学期旧值自动回退", () => {
  // 秋季 8–12 月、春季 2–7 月属于当前学期窗口；1 月属于上一年秋季。
  assert.equal(
    resolveSemesterStart("2026-12-01", new Date("2026-12-15T04:00:00.000Z")).source,
    "CONFIGURED",
  );
  assert.equal(
    resolveSemesterStart("2026-12-01", new Date("2027-01-15T04:00:00.000Z")).source,
    "CONFIGURED",
  );
  assert.equal(
    resolveSemesterStart("2027-07-01", new Date("2027-07-15T04:00:00.000Z")).source,
    "CONFIGURED",
  );
  assert.equal(
    resolveSemesterStart("2027-02-10", new Date("2027-01-15T04:00:00.000Z")).source,
    "FALLBACK",
  );
});

test("自然周记录期：第 3 周周一 00:00 开始，第 13 周周一 00:00 结束", () => {
  // 2026-09-01（周二）开学：第 1 周为 8/31–9/6，第 3 周从 9/14 开始，第 13 周从 11/23 开始。
  const before = resolveSchoolCalendar(
    "2026-09-01",
    new Date("2026-09-13T15:59:59.999Z"), // 上海 9/13 23:59:59（第 2 周周日）
  );
  assert.equal(before.recording, false);
  assert.equal(before.source, "CONFIGURED");

  const start = resolveSchoolCalendar("2026-09-01", new Date("2026-09-13T16:00:00.000Z"));
  assert.equal(start.recording, true);

  const lastMoment = resolveSchoolCalendar("2026-09-01", new Date("2026-11-22T15:59:59.999Z"));
  assert.equal(lastMoment.recording, true);

  const ended = resolveSchoolCalendar("2026-09-01", new Date("2026-11-22T16:00:00.000Z"));
  assert.equal(ended.recording, false);
});

test("自然周对周日开学的边界：开学日所在自然周算第 1 周", () => {
  // 2026-09-06 是周日，所在周为 8/31–9/6；第 3 周从 9/14 开始。
  assert.equal(
    resolveSchoolCalendar("2026-09-06", new Date("2026-09-13T16:00:00.000Z")).recording,
    true,
  );
  assert.equal(
    resolveSchoolCalendar("2026-09-06", new Date("2026-09-13T15:59:59.999Z")).recording,
    false,
  );
});

test("招募批次：8/1 切秋季、2/1 切春季（上海时间）", () => {
  assert.equal(resolveRecruitmentCycle(new Date("2026-07-31T15:59:59.999Z")), "2026-spring");
  assert.equal(resolveRecruitmentCycle(new Date("2026-07-31T16:00:00.000Z")), "2026-autumn");
  assert.equal(resolveRecruitmentCycle(new Date("2027-01-31T15:59:59.999Z")), "2026-autumn");
  assert.equal(resolveRecruitmentCycle(new Date("2027-01-31T16:00:00.000Z")), "2027-spring");
});

test("日期校验与 Prisma @db.Date 转换保持纯日历日", () => {
  assert.equal(isValidSemesterDate("2026-09-01"), true);
  assert.equal(isValidSemesterDate("2026-02-30"), false);
  assert.equal(isValidSemesterDate("2026-9-1"), false);
  assert.equal(dbDateToSemesterDate(semesterDateToDbDate("2026-09-01")), "2026-09-01");
  assert.equal(semesterDateToDbDate("2026-09-01").toISOString(), "2026-09-01T00:00:00.000Z");
});
