import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  buildCleanupCutoffs,
  CLEANUP_DEFAULT_BATCH,
  CLEANUP_MAX_BATCH,
  DEFAULT_AUDIT_LOG_RETENTION_DAYS,
  DEFAULT_AUTH_SESSION_GRACE_DAYS,
  DEFAULT_BOT_OPERATION_RETENTION_DAYS,
  DEFAULT_LOGIN_THROTTLE_RETENTION_DAYS,
  DEFAULT_NOTIFICATION_DELETED_RETENTION_DAYS,
  DEFAULT_NOTIFICATION_READ_RETENTION_DAYS,
  parseCleanupArgs,
  resolveCleanupPolicy,
} from "../../src/lib/db/retention-policy";

const DAY_MS = 24 * 60 * 60 * 1_000;

test("保留期默认值：全部取保守缺省", () => {
  const policy = resolveCleanupPolicy({});
  assert.equal(policy.authSessionGraceMs, DEFAULT_AUTH_SESSION_GRACE_DAYS * DAY_MS);
  assert.equal(policy.loginThrottleRetentionMs, DEFAULT_LOGIN_THROTTLE_RETENTION_DAYS * DAY_MS);
  assert.equal(policy.auditLogRetentionMs, DEFAULT_AUDIT_LOG_RETENTION_DAYS * DAY_MS);
  assert.equal(
    policy.notificationReadRetentionMs,
    DEFAULT_NOTIFICATION_READ_RETENTION_DAYS * DAY_MS,
  );
  assert.equal(
    policy.notificationDeletedRetentionMs,
    DEFAULT_NOTIFICATION_DELETED_RETENTION_DAYS * DAY_MS,
  );
  assert.equal(policy.botOperationRetentionMs, DEFAULT_BOT_OPERATION_RETENTION_DAYS * DAY_MS);
});

test("保留期可用 CLEANUP_* 环境变量逐项覆盖", () => {
  const policy = resolveCleanupPolicy({
    CLEANUP_AUTH_SESSION_GRACE_DAYS: "14",
    CLEANUP_LOGIN_THROTTLE_RETENTION_DAYS: "21",
    CLEANUP_AUDIT_LOG_RETENTION_DAYS: "365",
    CLEANUP_NOTIFICATION_READ_RETENTION_DAYS: "180",
    CLEANUP_NOTIFICATION_DELETED_RETENTION_DAYS: "60",
    CLEANUP_BOT_OPERATION_RETENTION_DAYS: "120",
  });
  assert.equal(policy.authSessionGraceMs, 14 * DAY_MS);
  assert.equal(policy.loginThrottleRetentionMs, 21 * DAY_MS);
  assert.equal(policy.auditLogRetentionMs, 365 * DAY_MS);
  assert.equal(policy.notificationReadRetentionMs, 180 * DAY_MS);
  assert.equal(policy.notificationDeletedRetentionMs, 60 * DAY_MS);
  assert.equal(policy.botOperationRetentionMs, 120 * DAY_MS);
});

test("保留期环境变量非法取值直接报错，不静默回退", () => {
  for (const raw of ["0", "-5", "abc", "1.5", "365.0"]) {
    assert.throws(
      () => resolveCleanupPolicy({ CLEANUP_AUDIT_LOG_RETENTION_DAYS: raw }),
      /CLEANUP_AUDIT_LOG_RETENTION_DAYS 必须是正整数天数/,
    );
  }
  // 空值按缺省处理。
  assert.equal(
    resolveCleanupPolicy({ CLEANUP_AUDIT_LOG_RETENTION_DAYS: "" }).auditLogRetentionMs,
    DEFAULT_AUDIT_LOG_RETENTION_DAYS * DAY_MS,
  );
});

test("参数解析：缺省 dry-run，--apply / --batch 边界", () => {
  assert.deepEqual(parseCleanupArgs([]), { apply: false, batchSize: CLEANUP_DEFAULT_BATCH });
  assert.deepEqual(parseCleanupArgs(["--dry-run"]), {
    apply: false,
    batchSize: CLEANUP_DEFAULT_BATCH,
  });
  assert.deepEqual(parseCleanupArgs(["--apply"]), { apply: true, batchSize: 1000 });
  assert.deepEqual(parseCleanupArgs(["--apply", "--batch=250"]), {
    apply: true,
    batchSize: 250,
  });
  assert.deepEqual(parseCleanupArgs(["--batch=1"]), { apply: false, batchSize: 1 });
  assert.deepEqual(parseCleanupArgs([`--batch=${CLEANUP_MAX_BATCH}`]), {
    apply: false,
    batchSize: CLEANUP_MAX_BATCH,
  });
});

test("参数解析：非法批次与冲突参数直接报错", () => {
  for (const raw of ["--batch=0", `--batch=${CLEANUP_MAX_BATCH + 1}`, "--batch=abc", "--batch"]) {
    assert.throws(() => parseCleanupArgs([raw]), /--batch 必须是 1\.\.1000 的整数|未知参数/);
  }
  assert.throws(() => parseCleanupArgs(["--apply", "--dry-run"]), /不能同时指定/);
  assert.throws(() => parseCleanupArgs(["--delete"]), /未知参数/);
});

test("删除口径边界：cutoff 恰为 now - 保留期", () => {
  const now = new Date("2026-12-08T04:30:00.000Z");
  const cutoffs = buildCleanupCutoffs(resolveCleanupPolicy({}), now);
  assert.equal(cutoffs.auditLogCutoff.toISOString(), "2026-06-11T04:30:00.000Z");
  assert.equal(cutoffs.authSessionCutoff.toISOString(), "2026-12-01T04:30:00.000Z");
  assert.equal(cutoffs.botOperationCutoff.toISOString(), "2026-09-09T04:30:00.000Z");
  assert.equal(cutoffs.notificationReadCutoff.toISOString(), "2026-09-09T04:30:00.000Z");
  assert.equal(cutoffs.notificationDeletedCutoff.toISOString(), "2026-11-08T04:30:00.000Z");
  assert.equal(cutoffs.loginThrottleCutoff.toISOString(), "2026-12-01T04:30:00.000Z");
});

test("保留索引迁移：每条 ALTER 只建一个索引且 INPLACE/LOCK=NONE", async () => {
  const sql = await readFile(
    new URL(
      "../../prisma/migrations/20261208045743_retention_indexes/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const statements = sql.split("\n").filter((line) => line.trim().startsWith("CREATE INDEX"));
  assert.equal(statements.length, 6);
  for (const statement of statements) {
    assert.match(statement, /ALGORITHM=INPLACE LOCK=NONE/);
    assert.doesNotMatch(statement, /,\s*LOCK=NONE/);
  }
  for (const indexName of [
    "audit_logs_created_id_idx",
    "login_throttles_updated_idx",
    "notifications_read_idx",
    "notifications_deleted_idx",
    "repair_activities_deleted_activity_created_idx",
    "tool_sites_deleted_active_sort_name_idx",
  ]) {
    assert.match(sql, new RegExp(`CREATE INDEX \`${indexName}\``));
  }
  const ddl = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(ddl, /DROP TABLE|DROP INDEX|DROP COLUMN|TRUNCATE|DELETE FROM|ALTER TABLE/i);
});
