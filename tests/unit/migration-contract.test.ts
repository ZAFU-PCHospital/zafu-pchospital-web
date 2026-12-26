import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migrationPath = new URL(
  "../../prisma/migrations/20260915120000_p2_m0_foundation/migration.sql",
  import.meta.url,
);
const m1MigrationPath = new URL(
  "../../prisma/migrations/20260916010000_p2_m1_auth_membership/migration.sql",
  import.meta.url,
);
const m2MigrationPath = new URL(
  "../../prisma/migrations/20260916140000_p2_m2_repairs/migration.sql",
  import.meta.url,
);
const m4MigrationPath = new URL(
  "../../prisma/migrations/20260918120000_p2_m4_community/migration.sql",
  import.meta.url,
);
const m6SettingsMigrationPath = new URL(
  "../../prisma/migrations/20260923100000_p2_m6_public_content_settings/migration.sql",
  import.meta.url,
);
const rankingRealNameMigrationPath = new URL(
  "../../prisma/migrations/20261102000000_public_ranking_real_name_default/migration.sql",
  import.meta.url,
);
const customerBlacklistMigrationPath = new URL(
  "../../prisma/migrations/20261102010000_repair_activity_customer_blacklist/migration.sql",
  import.meta.url,
);
const semesterStartDateMigrationPath = new URL(
  "../../prisma/migrations/20261226000000_semester_start_date/migration.sql",
  import.meta.url,
);

test("初始 Migration 固定 GreatSQL 字符集、引擎与邀请码计数约束", async () => {
  const sql = await readFile(migrationPath, "utf8");
  const createTables = sql.match(/CREATE TABLE/g) ?? [];
  const collations = sql.match(/DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci/g) ?? [];
  assert.equal(collations.length, createTables.length);
  assert.match(sql, /SET SESSION default_storage_engine = InnoDB/);
  assert.match(
    sql,
    /CHECK \(`max_uses` >= 1 AND `used_count` >= 0 AND `used_count` <= `max_uses`\)/,
  );
  assert.doesNotMatch(sql, /FOREIGN KEY \(`qq_normalized`\)|FOREIGN KEY \(`phone_normalized`\)/);
});

test("M1 Migration 使用摘要 Session 与持久化登录限流", async () => {
  const sql = await readFile(m1MigrationPath, "utf8");
  assert.match(sql, /CREATE TABLE `auth_sessions`/);
  assert.match(sql, /`token_digest` BINARY\(32\) NOT NULL/);
  assert.match(sql, /CREATE TABLE `login_throttles`/);
  assert.match(sql, /`key_digest` BINARY\(32\) NOT NULL/);
  assert.doesNotMatch(sql, /qq_normalized|ip_address|plain_token/i);
});

test("M2 Migration 建立维修核心、照片元数据、审核与时间线", async () => {
  const sql = await readFile(m2MigrationPath, "utf8");
  for (const table of [
    "repair_categories",
    "repair_records",
    "repair_photos",
    "repair_reviews",
    "repair_timeline_events",
  ])
    assert.match(sql, new RegExp("CREATE TABLE `" + table + "`"));
  assert.match(sql, /`repair_date` DATE NULL/);
  assert.match(sql, /`sha256_digest` BINARY\(32\) NOT NULL/);
  assert.match(sql, /repair_records_create_request_uq/);
  assert.doesNotMatch(sql, /qq|phone|student_id/i);
});

test("M4 Migration 建立评论、提及、收藏与通知且外键指向成员档案", async () => {
  const sql = await readFile(m4MigrationPath, "utf8");
  for (const table of [
    "repair_comments",
    "comment_mentions",
    "repair_favorites",
    "notifications",
  ]) {
    assert.match(sql, new RegExp("CREATE TABLE `" + table + "`"));
  }
  const createTables = sql.match(/CREATE TABLE/g) ?? [];
  const collations = sql.match(/DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci/g) ?? [];
  assert.equal(collations.length, createTables.length);
  assert.match(sql, /ENGINE=InnoDB/);
  assert.match(sql, /repair_favorites_member_record_uq/);
  assert.match(sql, /comment_mentions_comment_member_uq/);
  assert.match(sql, /REFERENCES `member_profiles`/);
  assert.match(sql, /REFERENCES `repair_records`/);
  const ddl = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(ddl, /qq|phone|student_id/i);
});

test("M6 批次 2 Migration 建立公开内容设置单行表并约束展示策略取值", async () => {
  const sql = await readFile(m6SettingsMigrationPath, "utf8");
  assert.match(sql, /CREATE TABLE `public_content_settings`/);
  assert.match(sql, /PRIMARY KEY \(`id`\)/);
  assert.match(sql, /CHECK \(`ranking_display_name` IN \('REAL_NAME', 'NICKNAME', 'HIDDEN'\)\)/);
  assert.match(sql, /DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB/);
  assert.match(sql, /REFERENCES `users`\(`id`\)/);
  // 单行表：只允许一个主键，不允许出现额外的唯一键或业务外键（策略不挂在成员身上）。
  assert.doesNotMatch(sql, /UNIQUE INDEX/);
  assert.doesNotMatch(sql, /REFERENCES `member_profiles`|REFERENCES `repair_records`/);
  const ddl = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(ddl, /qq|phone|student_id/i);
});

test("校历 Migration 仅补充可空的开学日期列", async () => {
  const sql = await readFile(semesterStartDateMigrationPath, "utf8");
  assert.match(
    sql,
    /ALTER TABLE `public_content_settings` ADD COLUMN `semester_start_date` DATE NULL/,
  );
  const ddl = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(ddl, /\b(?:DROP|MODIFY|CHANGE|TRUNCATE|UPDATE)\b/i);
});

test("issue #330 Migration 把排行榜默认展示名改为真实姓名并保留旧行升级", async () => {
  const sql = await readFile(rankingRealNameMigrationPath, "utf8");
  assert.match(sql, /ALTER COLUMN `ranking_display_name` SET DEFAULT 'REAL_NAME'/);
  assert.match(
    sql,
    /UPDATE `public_content_settings`[\s\S]*SET `ranking_display_name` = 'REAL_NAME'[\s\S]*WHERE `ranking_display_name` = 'NICKNAME'/,
  );
  const ddl = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(ddl, /HIDDEN/);
});

test("issue #335 Migration 建立 no-show 事件与客户封锁表，并加报名查询索引", async () => {
  const sql = await readFile(customerBlacklistMigrationPath, "utf8");
  for (const table of ["repair_activity_no_show_events", "repair_activity_customer_blocks"])
    assert.match(sql, new RegExp("CREATE TABLE `" + table + "`"));
  assert.match(sql, /repair_activity_no_show_events_registration_uq/);
  assert.match(sql, /repair_activity_customer_blocks_customer_uq/);
  assert.match(sql, /CHECK \(`state` IN \('CANDIDATE', 'CONFIRMED', 'EXCUSED'\)\)/);
  assert.match(sql, /repair_activity_regs_phone_status_idx/);
  assert.match(sql, /DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB/g);
});

test("阶段二 Migration 删除已下线的社区表、维修标记列并清理历史软删除草稿", async () => {
  const tables = await readFile(
    new URL(
      "../../prisma/migrations/20261225050000_drop_community_tables/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(tables, /DROP TABLE IF EXISTS `repair_favorites`/);
  assert.match(tables, /DROP TABLE IF EXISTS `notifications`/);
  const flags = await readFile(
    new URL(
      "../../prisma/migrations/20261225050100_drop_repair_flags/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(flags, /ALTER TABLE `repair_records`/);
  assert.match(flags, /DROP INDEX `repair_records_difficult_status_idx`/);
  assert.match(flags, /DROP INDEX `repair_records_typical_status_idx`/);
  assert.match(flags, /DROP COLUMN `is_difficult`/);
  assert.match(flags, /DROP COLUMN `is_typical`/);
  assert.match(flags, /--allow-risky-migration/);
  const purge = await readFile(
    new URL(
      "../../prisma/migrations/20261225050200_purge_legacy_deleted_drafts/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(purge, /DELETE FROM `repair_timeline_events`/);
  assert.match(purge, /DELETE FROM `repair_record_participants`/);
  assert.match(
    purge,
    /DELETE FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL/,
  );
  assert.equal((purge.match(/DELETE FROM/g) ?? []).length, 3);
  for (const match of purge.matchAll(/DELETE FROM `repair_records`([^;]*);/g)) {
    assert.match(match[1]!, /`status` = 'DRAFT' AND `deleted_at` IS NOT NULL/);
  }
  const schema = await readFile(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
  for (const removed of [
    "model Notification",
    "model RepairFavorite",
    "isDifficult",
    "isTypical",
    "repair_records_difficult_status_idx",
    "repair_records_typical_status_idx",
  ]) {
    assert.equal(schema.includes(removed), false, `schema 不应再包含 ${removed}`);
  }
});
