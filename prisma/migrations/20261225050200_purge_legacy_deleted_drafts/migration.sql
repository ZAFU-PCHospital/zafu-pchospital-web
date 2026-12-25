-- 阶段二：清理历史已软删除的 DRAFT 记录及其子行（部署前已归档）。
DELETE FROM `repair_timeline_events`
WHERE `repair_record_id` IN (
  SELECT `id` FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL
);
DELETE FROM `repair_record_participants`
WHERE `repair_record_id` IN (
  SELECT `id` FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL
);
DELETE FROM `repair_records` WHERE `status` = 'DRAFT' AND `deleted_at` IS NOT NULL;
