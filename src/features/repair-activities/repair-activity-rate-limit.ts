import { enforceRateLimit } from "@/lib/api/rate-limit";

/**
 * 公开维修活动接口的 IP 限流命名空间。
 *
 * 报名 / 查号 / 取消 / 改类型各自独立成桶：共用同一个键时，高峰期的查询与取消会吃掉
 * 报名额度，正常用户还没提交就被 429。
 */
export type RepairActivityIpRateLimitEndpoint = "register" | "lookup" | "cancel" | "update";

/**
 * 各端点的 IP 阈值（每 60 秒）。
 *
 * 校园 Wi-Fi 与运营商 NAT 会让大量学生共用出口 IP，IP 桶只是防刷兜底，真正的约束是
 * 手机号 5 次/分钟、同场手机号唯一、设备凭证与 nginx 边缘限流（general `300r/s`）。
 * 因此报名按 60 次/分钟放宽（校园 NAT 后同时提交不误伤），查询 / 取消 / 改类型不占名额、
 * 又都有手机号桶与凭证校验兜底，按 120 次/分钟放宽。
 */
export const repairActivityIpRateLimits: Record<
  RepairActivityIpRateLimitEndpoint,
  { limit: number; windowMs: number }
> = {
  register: { limit: 60, windowMs: 60_000 },
  lookup: { limit: 120, windowMs: 60_000 },
  cancel: { limit: 120, windowMs: 60_000 },
  update: { limit: 120, windowMs: 60_000 },
};

/** 手机号桶保持 5 次/分钟：同一号码连续提交基本只会是重试或刷号。 */
export const repairActivityPhoneRateLimit = { limit: 5, windowMs: 60_000 } as const;

/** 按端点命名空间 + IP 构造键；不同端点、不同 IP 永不串桶。 */
export function repairActivityIpRateLimitKey(
  endpoint: RepairActivityIpRateLimitEndpoint,
  ip: string,
): string {
  return `activity-${endpoint}:${ip}`;
}

/** 报名 / 查号 / 取消 / 改类型共用手机号桶；与 IP 桶命名空间不同。 */
export function repairActivityPhoneRateLimitKey(phone: string): string {
  return `activity-signup-phone:${phone}`;
}

/** 路由统一入口：阈值与命名空间集中在本文件，避免各路由各写一份数值。 */
export function enforceRepairActivityIpRateLimit(
  endpoint: RepairActivityIpRateLimitEndpoint,
  ip: string,
): void {
  const { limit, windowMs } = repairActivityIpRateLimits[endpoint];
  enforceRateLimit(repairActivityIpRateLimitKey(endpoint, ip), limit, windowMs);
}

export function enforceRepairActivityPhoneRateLimit(phone: string): void {
  enforceRateLimit(
    repairActivityPhoneRateLimitKey(phone),
    repairActivityPhoneRateLimit.limit,
    repairActivityPhoneRateLimit.windowMs,
  );
}
