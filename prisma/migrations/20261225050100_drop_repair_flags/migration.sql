-- 阶段二：典型案例 / 疑难案例标记已下线，归档后删除索引与两列。
DROP INDEX `repair_records_difficult_status_idx` ON `repair_records`;
DROP INDEX `repair_records_typical_status_idx` ON `repair_records`;
ALTER TABLE `repair_records` DROP COLUMN `is_difficult`, DROP COLUMN `is_typical`;
