-- 阶段二：典型案例 / 疑难案例标记已下线，生产标记值为 0；索引与两列合并为单条 ALTER，
-- 避免多条 DDL 非事务中断后留下半完成状态。本迁移含 DROP，部署需 --allow-risky-migration；
-- 删列后阶段一及更早产物不能与当前数据库混用，回滚需还原 P4/部署前整库备份。
ALTER TABLE `repair_records`
  DROP INDEX `repair_records_difficult_status_idx`,
  DROP INDEX `repair_records_typical_status_idx`,
  DROP COLUMN `is_difficult`,
  DROP COLUMN `is_typical`;
