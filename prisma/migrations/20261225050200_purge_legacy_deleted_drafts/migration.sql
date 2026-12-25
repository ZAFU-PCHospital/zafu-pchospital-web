-- 阶段二：清理历史已软删除的 DRAFT 记录及其参与行 / 时间线；生产范围为
-- 38 条记录、38 条参与行、80 条时间线，部署前已归档到
-- /opt/zafu-pchospital-backups/legacy-deleted-drafts-*.sql.gz。
-- 仅清理 status='DRAFT' AND deleted_at IS NOT NULL，不影响活跃记录；
-- 已核对 photos / comments / favorites / notifications / reviews / activity_registrations 全部为 0（含软删行）。
-- 必须在 20261225050000 之后执行（避免 RESTRICT 外键阻塞）；语句幂等，部分失败按 prisma migrate resolve 处理后重跑。
DELETE FROM `repair_timeline_events`
WHERE `repair_record_id` IN (
  SELECT `id` FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL
);
DELETE FROM `repair_record_participants`
WHERE `repair_record_id` IN (
  SELECT `id` FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL
);
DELETE FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL;
