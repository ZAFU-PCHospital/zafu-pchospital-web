/**
 * 校历时间口径：开学时间解析、第 3–12 周记录期与招募批次。
 *
 * 规则：
 * - 周次按自然周（周一 00:00 至下周一 00:00，Asia/Shanghai）；
 * - 包含开学日期的自然周为第 1 周，第 3 周周一 00:00 至第 13 周周一 00:00 为记录期；
 * - 手动配置的开学时间仅在属于当前学期时有效，否则自动回退兜底并保持提醒；
 * - 兜底：8–12 月取当年 9 月 1 日，1 月取上一年 9 月 1 日，2–7 月取当年元宵节后一周；
 * - 招募批次：8 月 1 日起为当年秋季批次，次年 1 月仍属该秋季批次，2 月 1 日起为当年春季批次。
 */

import { CHINA_UTC_OFFSET_HOURS } from "@/lib/academic-term";
import type { SchoolCalendarStatus } from "@/types/contracts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = CHINA_UTC_OFFSET_HOURS * 60 * 60 * 1000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const SEMESTER_RECORDING_FIRST_WEEK = 3;
export const SEMESTER_RECORDING_LAST_WEEK = 12;

export const SemesterStartSource = ["CONFIGURED", "FALLBACK"] as const;
export type SemesterStartSource = (typeof SemesterStartSource)[number];

export type { SchoolCalendarStatus };

type ShanghaiDateParts = { year: number; month: number; day: number };

function shanghaiDateParts(instant: Date): ShanghaiDateParts {
  const shanghai = new Date(instant.getTime() + SHANGHAI_OFFSET_MS);
  return {
    year: shanghai.getUTCFullYear(),
    month: shanghai.getUTCMonth() + 1,
    day: shanghai.getUTCDate(),
  };
}

function formatDateParts({ year, month, day }: ShanghaiDateParts): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseDateString(raw: string): ShanghaiDateParts | null {
  const match = DATE_PATTERN.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** 严格的 `YYYY-MM-DD` 日历日期校验（拒绝 2026-02-30 等不存在的日期）。 */
export function isValidSemesterDate(raw: string): boolean {
  return parseDateString(raw) !== null;
}

function addDays(date: string, days: number): string {
  const parts = parseDateString(date);
  if (!parts) throw new Error(`invalid date: ${date}`);
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

function mondayOfWeek(date: string): string {
  const parts = parseDateString(date);
  if (!parts) throw new Error(`invalid date: ${date}`);
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  const offset = (weekday + 6) % 7;
  return addDays(date, -offset);
}

/** Prisma `@db.Date` 返回的 UTC 零点 → `YYYY-MM-DD`。 */
export function dbDateToSemesterDate(value: Date): string {
  return `${String(value.getUTCFullYear()).padStart(4, "0")}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

/** `YYYY-MM-DD` → 写入 Prisma `@db.Date` 的 UTC 零点 Date。 */
export function semesterDateToDbDate(value: string): Date {
  if (!isValidSemesterDate(value)) throw new Error(`invalid semester date: ${value}`);
  const parts = parseDateString(value)!;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

const lanternCache = new Map<number, string>();
const chineseCalendarFormatter = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
});

/** 某公历年的元宵节（正月十五）日期；使用运行时 ICU 中国农历换算，结果按年缓存。 */
export function lanternFestivalDate(year: number): string {
  const cached = lanternCache.get(year);
  if (cached) return cached;
  const start = Date.UTC(year, 0, 15, 4, 0, 0); // 上海时间 12:00，避开时区跨日
  const end = Date.UTC(year, 2, 15, 4, 0, 0);
  for (let cursor = start; cursor <= end; cursor += DAY_MS) {
    const instant = new Date(cursor);
    const parts = chineseCalendarFormatter.formatToParts(instant);
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (month === "正月" && day === "15") {
      const shanghai = shanghaiDateParts(instant);
      const result = formatDateParts(shanghai);
      lanternCache.set(year, result);
      return result;
    }
  }
  throw new Error(`无法计算 ${year} 年元宵节日期`);
}

function currentSemester(now: Date): { kind: "fall" | "spring"; year: number } {
  const { year, month } = shanghaiDateParts(now);
  if (month >= 8) return { kind: "fall", year };
  if (month === 1) return { kind: "fall", year: year - 1 };
  return { kind: "spring", year };
}

function fallbackSemesterStartDate(now: Date): string {
  const semester = currentSemester(now);
  if (semester.kind === "fall") return `${semester.year}-09-01`;
  return addDays(lanternFestivalDate(semester.year), 7);
}

function isCurrentSemesterStart(date: string, now: Date): boolean {
  const parts = parseDateString(date);
  if (!parts) return false;
  const semester = currentSemester(now);
  if (semester.year !== parts.year) return false;
  if (semester.kind === "fall") return parts.month >= 8 && parts.month <= 11;
  return parts.month >= 1 && parts.month <= 5;
}

/** 解析当前学期开学日期；已配置值无效或明显属于上一学期时回退兜底。 */
export function resolveSemesterStart(
  configuredStartDate: string | null | undefined,
  now: Date = new Date(),
): { startDate: string; source: SemesterStartSource } {
  if (
    configuredStartDate &&
    isValidSemesterDate(configuredStartDate) &&
    isCurrentSemesterStart(configuredStartDate, now)
  ) {
    return { startDate: configuredStartDate, source: "CONFIGURED" };
  }
  return { startDate: fallbackSemesterStartDate(now), source: "FALLBACK" };
}

/** 当前校历状态：开学日期、来源与是否处于第 3–12 周记录期。 */
export function resolveSchoolCalendar(
  configuredStartDate: string | null | undefined,
  now: Date = new Date(),
): SchoolCalendarStatus {
  const resolved = resolveSemesterStart(configuredStartDate, now);
  const week1Monday = mondayOfWeek(resolved.startDate);
  const recordingStart = addDays(week1Monday, (SEMESTER_RECORDING_FIRST_WEEK - 1) * 7);
  const recordingEndExclusive = addDays(week1Monday, SEMESTER_RECORDING_LAST_WEEK * 7);
  const today = formatDateParts(shanghaiDateParts(now));
  return {
    ...resolved,
    recording: today >= recordingStart && today < recordingEndExclusive,
  };
}

/** 招募批次：8/1–次年 1/31 为秋季 `${年}-autumn`，2/1–7/31 为春季 `${年}-spring`。 */
export function resolveRecruitmentCycle(now: Date = new Date()): string {
  const { year, month } = shanghaiDateParts(now);
  if (month >= 8) return `${year}-autumn`;
  if (month === 1) return `${year - 1}-autumn`;
  return `${year}-spring`;
}
