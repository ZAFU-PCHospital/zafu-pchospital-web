import { disconnectDb } from "../src/lib/db/client";
import { runRetentionCleanup } from "../src/lib/db/retention-cleanup";
import {
  buildCleanupCutoffs,
  parseCleanupArgs,
  resolveCleanupPolicy,
} from "../src/lib/db/retention-policy";

/**
 * 数据保留清理（issue #415）。
 *
 * 用法：
 *   corepack pnpm db:cleanup [--dry-run] [--apply] [--batch=1000]
 *
 * - 缺省是 dry-run：只按删除口径统计候选行数，不写库、不删除；
 * - `--apply` 才真正删除；所有表都是「先按索引取 id、再按 id 分批 DELETE」，
 *   单批 ≤1000，幂等可重试，失败重跑即可；
 * - 覆盖 auth_sessions / login_throttles / audit_logs / notifications /
 *   bot_operations；邮箱安全数据（挑战 / 重置授权 / 计数桶）复用既有
 *   email:cleanup 服务（`src/features/email/email-cleanup-service.ts`），
 *   本脚本不重复其删除 SQL；
 * - 保留期默认值与 `CLEANUP_*` 环境变量覆盖见 `src/lib/db/retention-policy.ts`；
 * - 审计 / 会话删除不可逆：生产首次 `--apply` 前必须先备份，并按
 *   docs/database.md 先跑一周 dry-run 观察候选数稳定。
 */

const TABLE_HEADER = [
  ["auth_sessions（过期超宽限）", "authSessionCutoff"],
  ["login_throttles（长期未更新且不阻断）", "loginThrottleCutoff"],
  ["audit_logs（保留期外）", "auditLogCutoff"],
  ["notifications（已读超期 / 软删超期）", "notificationReadCutoff"],
  ["bot_operations（保留期外）", "botOperationCutoff"],
] as const;

async function main(): Promise<void> {
  const args = parseCleanupArgs();
  const policy = resolveCleanupPolicy();
  const now = new Date();
  const cutoffs = buildCleanupCutoffs(policy, now);

  console.log(`模式：${args.apply ? "apply（真实删除）" : "dry-run（只统计候选）"}`);
  console.log(`单批上限：${args.batchSize}`);
  console.log("删除口径（UTC）：");
  for (const [label, key] of TABLE_HEADER) {
    console.log(`  - ${label}：< ${cutoffs[key].toISOString()}`);
  }
  console.log("  - 邮箱安全数据（挑战 / 授权 / 计数桶）：复用 email:cleanup 的 7 天口径");

  const result = await runRetentionCleanup({
    policy,
    apply: args.apply,
    batchSize: args.batchSize,
    now,
  });

  const verb = args.apply ? "已删除" : "候选";
  console.log(
    [
      `auth_sessions ${verb} ${result.authSessionsDeleted}`,
      `login_throttles ${verb} ${result.loginThrottlesDeleted}`,
      `audit_logs ${verb} ${result.auditLogsDeleted}`,
      `notifications ${verb} ${result.notificationsDeleted}`,
      `bot_operations ${verb} ${result.botOperationsDeleted}`,
      `email_challenges ${verb} ${result.emailChallengesDeleted}`,
      `password_reset_authorizations ${verb} ${result.emailAuthorizationsDeleted}`,
      `email_security_counters ${verb} ${result.emailCountersDeleted}`,
      ...(!args.apply && result.emailHasMore ? ["邮箱候选触及批次上限，实际数量 ≥ 上述值"] : []),
    ].join("\n"),
  );
}

main()
  .catch((error: unknown) => {
    console.error("清理失败：", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
