import { getDb } from "@/lib/db/client";
import { purgeExpiredEmailSecurityRecords } from "@/features/email/email-cleanup-service";
import {
  buildCleanupCutoffs,
  CLEANUP_DEFAULT_BATCH,
  CLEANUP_MAX_BATCH,
  type CleanupPolicy,
} from "@/lib/db/retention-policy";

/**
 * 数据保留清理（issue #415）。
 *
 * - **先按索引取 id、再按 id 分批 DELETE**：候选选择全部命中保留期索引
 *   （见 `prisma/migrations/20261208045743_retention_indexes`），单批 ≤1000，
 *   循环到没有候选为止；幂等、可重试，失败重跑即可；
 * - **只按时间与状态删除**：auth_sessions 只删过期超宽限的、login_throttles 只删
 *   过期且长期未更新且不再阻断的（删除条件复检，避免删掉并发续用的节流桶）、
 *   audit_logs 只删保留期外、notifications 只删已读 / 软删超期、bot_operations
 *   只删保留期外；邮箱安全数据复用 `purgeExpiredEmailSecurityRecords`，
 *   不在这里重复写删除 SQL；
 * - **dry-run 不写库**：同一候选口径只 count；apply 时才删；
 * - 审计 / 会话删除不可逆：生产首次 `--apply` 前必须先备份并先跑一周 dry-run
 *   （见 docs/database.md「数据保留与清理」）。
 */

export type RetentionCleanupResult = {
  authSessionsDeleted: number;
  loginThrottlesDeleted: number;
  auditLogsDeleted: number;
  notificationsDeleted: number;
  botOperationsDeleted: number;
  emailChallengesDeleted: number;
  emailAuthorizationsDeleted: number;
  emailCountersDeleted: number;
  /** 邮箱候选触及批次上限（dry-run 只取首批，见 email-cleanup-service）。 */
  emailHasMore: boolean;
};

type IdBatchOptions<Id> = {
  apply: boolean;
  countCandidates: () => Promise<number>;
  selectIdBatch: () => Promise<Id[]>;
  removeByIds: (ids: Id[]) => Promise<number>;
};

async function purgeByIds<Id>(options: IdBatchOptions<Id>): Promise<number> {
  if (!options.apply) return options.countCandidates();
  let total = 0;
  for (;;) {
    const ids = await options.selectIdBatch();
    if (ids.length === 0) break;
    const deleted = await options.removeByIds(ids);
    total += deleted;
    // 候选全部被并发删除 / 复检拒绝时避免空转。
    if (deleted === 0) break;
  }
  return total;
}

export async function runRetentionCleanup(input: {
  policy: CleanupPolicy;
  apply: boolean;
  batchSize?: number;
  now?: Date;
}): Promise<RetentionCleanupResult> {
  const now = input.now ?? new Date();
  const batchSize = Math.min(
    Math.max(input.batchSize ?? CLEANUP_DEFAULT_BATCH, 1),
    CLEANUP_MAX_BATCH,
  );
  const cutoffs = buildCleanupCutoffs(input.policy, now);
  const db = getDb();
  const apply = input.apply;

  // 会话：expires_at 已过宽限期（过期即失效，宽限只为事后排查）。
  const authSessionsDeleted = await purgeByIds({
    apply,
    countCandidates: () =>
      db.authSession.count({ where: { expiresAt: { lt: cutoffs.authSessionCutoff } } }),
    selectIdBatch: async () =>
      (
        await db.authSession.findMany({
          where: { expiresAt: { lt: cutoffs.authSessionCutoff } },
          select: { id: true },
          take: batchSize,
        })
      ).map((row) => row.id),
    removeByIds: (ids) =>
      db.authSession.deleteMany({ where: { id: { in: ids } } }).then((r) => r.count),
  });

  // 登录节流：长期未更新且不再阻断。行可能被新失败续用（upsert 刷新 updated_at /
  // blocked_until），删除条件必须复检，与邮箱计数桶同一口径。
  const throttleWhere = {
    updatedAt: { lt: cutoffs.loginThrottleCutoff },
    OR: [{ blockedUntil: null }, { blockedUntil: { lt: now } }],
  };
  const loginThrottlesDeleted = await purgeByIds({
    apply,
    countCandidates: () => db.loginThrottle.count({ where: throttleWhere }),
    selectIdBatch: async () =>
      (
        await db.loginThrottle.findMany({
          where: throttleWhere,
          select: { keyDigest: true },
          take: batchSize,
        })
      ).map((row) => row.keyDigest),
    removeByIds: (ids) =>
      db.loginThrottle
        .deleteMany({ where: { keyDigest: { in: ids }, ...throttleWhere } })
        .then((r) => r.count),
  });

  // 审计：只按保留期删除，无状态/内容条件。审计行不可变，按 id 删除即可。
  const auditLogsDeleted = await purgeByIds({
    apply,
    countCandidates: () =>
      db.auditLog.count({ where: { createdAt: { lt: cutoffs.auditLogCutoff } } }),
    selectIdBatch: async () =>
      (
        await db.auditLog.findMany({
          where: { createdAt: { lt: cutoffs.auditLogCutoff } },
          select: { id: true },
          take: batchSize,
        })
      ).map((row) => row.id),
    removeByIds: (ids) =>
      db.auditLog.deleteMany({ where: { id: { in: ids } } }).then((r) => r.count),
  });

  // 通知：已读超期 / 软删超期两个分支，候选合并去重后按 id 删除。
  const notificationWhere = {
    OR: [
      { readAt: { lt: cutoffs.notificationReadCutoff } },
      { deletedAt: { lt: cutoffs.notificationDeletedCutoff } },
    ],
  };
  const notificationsDeleted = await purgeByIds({
    apply,
    countCandidates: () => db.notification.count({ where: notificationWhere }),
    selectIdBatch: async () => {
      const [read, deleted] = await Promise.all([
        db.notification.findMany({
          where: { readAt: { lt: cutoffs.notificationReadCutoff } },
          select: { id: true },
          take: batchSize,
        }),
        db.notification.findMany({
          where: { deletedAt: { lt: cutoffs.notificationDeletedCutoff } },
          select: { id: true },
          take: batchSize,
        }),
      ]);
      // 两分支候选合并去重后仍封顶单批上限；被挤压的分支在后续轮次消化。
      return [...new Set([...read, ...deleted].map((row) => row.id))].slice(0, batchSize);
    },
    removeByIds: (ids) =>
      db.notification.deleteMany({ where: { id: { in: ids } } }).then((r) => r.count),
  });

  // 管理机器人操作记录：只按创建时间删除；行不可变。
  const botOperationsDeleted = await purgeByIds({
    apply,
    countCandidates: () =>
      db.botOperation.count({ where: { createdAt: { lt: cutoffs.botOperationCutoff } } }),
    selectIdBatch: async () =>
      (
        await db.botOperation.findMany({
          where: { createdAt: { lt: cutoffs.botOperationCutoff } },
          select: { principalId: true, operationId: true },
          take: batchSize,
        })
      ).map((row) => ({ principalId: row.principalId, operationId: row.operationId })),
    removeByIds: (ids) =>
      db.botOperation
        .deleteMany({
          where: {
            OR: ids.map((pair) => ({
              principalId: pair.principalId,
              operationId: pair.operationId,
            })),
          },
        })
        .then((r) => r.count),
  });

  // 邮箱安全数据：复用既有 email:cleanup 服务（挑战 / 授权 / 计数桶，7 天口径）。
  // dry-run 只取首批候选并返回 hasMore，不在这里重复邮箱的删除口径。
  let emailChallengesDeleted = 0;
  let emailAuthorizationsDeleted = 0;
  let emailCountersDeleted = 0;
  let emailHasMore = false;
  if (apply) {
    for (;;) {
      const result = await purgeExpiredEmailSecurityRecords({ batchSize, now });
      emailChallengesDeleted += result.challengesDeleted;
      emailAuthorizationsDeleted += result.authorizationsDeleted;
      emailCountersDeleted += result.countersDeleted;
      if (!result.hasMore) break;
    }
  } else {
    const result = await purgeExpiredEmailSecurityRecords({ batchSize, now, dryRun: true });
    emailChallengesDeleted = result.challengesDeleted;
    emailAuthorizationsDeleted = result.authorizationsDeleted;
    emailCountersDeleted = result.countersDeleted;
    emailHasMore = result.hasMore;
  }

  return {
    authSessionsDeleted,
    loginThrottlesDeleted,
    auditLogsDeleted,
    notificationsDeleted,
    botOperationsDeleted,
    emailChallengesDeleted,
    emailAuthorizationsDeleted,
    emailCountersDeleted,
    emailHasMore,
  };
}
