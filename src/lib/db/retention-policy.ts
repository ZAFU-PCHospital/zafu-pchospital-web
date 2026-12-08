/**
 * 数据保留策略（issue #415）——合规 / 产品口径常量集中一处，可用环境变量覆盖。
 *
 * 默认值刻意保守；调参必须先与负责人确认（见 docs/database.md「数据保留与清理」），
 * 不允许散落到调用点。本文件刻意不 import 任何模块：只做纯解析，便于单测与复用。
 */

export const DEFAULT_AUTH_SESSION_GRACE_DAYS = 7;
export const DEFAULT_LOGIN_THROTTLE_RETENTION_DAYS = 7;
export const DEFAULT_AUDIT_LOG_RETENTION_DAYS = 180;
export const DEFAULT_NOTIFICATION_READ_RETENTION_DAYS = 90;
export const DEFAULT_NOTIFICATION_DELETED_RETENTION_DAYS = 30;
export const DEFAULT_BOT_OPERATION_RETENTION_DAYS = 90;

/** 清理单批上限：先按索引取 id、再按 id 分批 DELETE（验收口径：单批 ≤1000）。 */
export const CLEANUP_DEFAULT_BATCH = 1000;
export const CLEANUP_MAX_BATCH = 1000;

const DAY_MS = 24 * 60 * 60 * 1_000;

export type CleanupPolicy = {
  authSessionGraceMs: number;
  loginThrottleRetentionMs: number;
  auditLogRetentionMs: number;
  notificationReadRetentionMs: number;
  notificationDeletedRetentionMs: number;
  botOperationRetentionMs: number;
};

export type CleanupArgs = {
  apply: boolean;
  batchSize: number;
};

export type CleanupCutoffs = {
  authSessionCutoff: Date;
  loginThrottleCutoff: Date;
  auditLogCutoff: Date;
  notificationReadCutoff: Date;
  notificationDeletedCutoff: Date;
  botOperationCutoff: Date;
};

function resolveDays(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 必须是正整数天数，收到「${raw}」`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} 必须是正整数天数，收到「${raw}」`);
  }
  return value;
}

export function resolveCleanupPolicy(
  env: Record<string, string | undefined> = process.env,
): CleanupPolicy {
  return {
    authSessionGraceMs:
      resolveDays(env, "CLEANUP_AUTH_SESSION_GRACE_DAYS", DEFAULT_AUTH_SESSION_GRACE_DAYS) * DAY_MS,
    loginThrottleRetentionMs:
      resolveDays(
        env,
        "CLEANUP_LOGIN_THROTTLE_RETENTION_DAYS",
        DEFAULT_LOGIN_THROTTLE_RETENTION_DAYS,
      ) * DAY_MS,
    auditLogRetentionMs:
      resolveDays(env, "CLEANUP_AUDIT_LOG_RETENTION_DAYS", DEFAULT_AUDIT_LOG_RETENTION_DAYS) *
      DAY_MS,
    notificationReadRetentionMs:
      resolveDays(
        env,
        "CLEANUP_NOTIFICATION_READ_RETENTION_DAYS",
        DEFAULT_NOTIFICATION_READ_RETENTION_DAYS,
      ) * DAY_MS,
    notificationDeletedRetentionMs:
      resolveDays(
        env,
        "CLEANUP_NOTIFICATION_DELETED_RETENTION_DAYS",
        DEFAULT_NOTIFICATION_DELETED_RETENTION_DAYS,
      ) * DAY_MS,
    botOperationRetentionMs:
      resolveDays(
        env,
        "CLEANUP_BOT_OPERATION_RETENTION_DAYS",
        DEFAULT_BOT_OPERATION_RETENTION_DAYS,
      ) * DAY_MS,
  };
}

function parseBatch(raw: string): number {
  const value = Number(raw.slice("--batch=".length));
  if (!Number.isSafeInteger(value) || value < 1 || value > CLEANUP_MAX_BATCH) {
    throw new Error(`--batch 必须是 1..${CLEANUP_MAX_BATCH} 的整数，收到「${raw}」`);
  }
  return value;
}

export function parseCleanupArgs(argv: string[] = process.argv.slice(2)): CleanupArgs {
  let apply = false;
  let sawDryRun = false;
  let batchSize = CLEANUP_DEFAULT_BATCH;
  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") sawDryRun = true;
    else if (arg.startsWith("--batch=")) batchSize = parseBatch(arg);
    else throw new Error(`未知参数「${arg}」（支持 --dry-run / --apply / --batch=N）`);
  }
  if (apply && sawDryRun) throw new Error("--apply 与 --dry-run 不能同时指定");
  return { apply, batchSize };
}

export function buildCleanupCutoffs(policy: CleanupPolicy, now: Date = new Date()): CleanupCutoffs {
  const before = (ms: number) => new Date(now.getTime() - ms);
  return {
    authSessionCutoff: before(policy.authSessionGraceMs),
    loginThrottleCutoff: before(policy.loginThrottleRetentionMs),
    auditLogCutoff: before(policy.auditLogRetentionMs),
    notificationReadCutoff: before(policy.notificationReadRetentionMs),
    notificationDeletedCutoff: before(policy.notificationDeletedRetentionMs),
    botOperationCutoff: before(policy.botOperationRetentionMs),
  };
}
