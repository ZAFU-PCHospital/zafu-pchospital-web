-- 阶段二：收藏与站内通知功能已下线，部署前归档到
-- /opt/zafu-pchospital-backups/community-tables-*.sql.gz（生产通知 205 条、收藏 1 条）。
-- 本迁移含 DROP，部署需 --allow-risky-migration（P4 仍会先做整库备份）；DROP TABLE IF EXISTS 可重试。
-- 必须排在 20261225050200 之前：两表对 repair_records / member_profiles 的 RESTRICT 外键会阻塞相关删除。
DROP TABLE IF EXISTS `repair_favorites`;
DROP TABLE IF EXISTS `notifications`;
