import { PUBLIC_CONTENT_SETTINGS_ID } from "@/features/admin/public-content-settings-service";
import { getDb } from "@/lib/db/client";
import {
  dbDateToSemesterDate,
  resolveSchoolCalendar,
  type SchoolCalendarStatus,
} from "@/lib/school-calendar";

/** 读取公开设置中的开学时间并解析当前校历状态；不返回配置人、统计开关等后台信息。 */
export async function getSchoolCalendarStatus(
  now: Date = new Date(),
): Promise<SchoolCalendarStatus> {
  const row = await getDb().publicContentSetting.findUnique({
    where: { id: PUBLIC_CONTENT_SETTINGS_ID },
    select: { semesterStartDate: true },
  });
  const configured = row?.semesterStartDate ? dbDateToSemesterDate(row.semesterStartDate) : null;
  return resolveSchoolCalendar(configured, now);
}
