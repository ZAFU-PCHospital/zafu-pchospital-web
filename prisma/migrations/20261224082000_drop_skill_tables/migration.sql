-- 阶段二：技能标签已下线，删除保留用于回滚的两张表。
-- 运维：部署前将 skills / user_skills 导出归档到 /opt/zafu-pchospital-backups/；
-- 本迁移含 DROP，部署需 --allow-risky-migration（P4 另有整库备份兜底）。
-- user_skills 引用 skills，先删子表再删父表；MySQL DDL 非事务，若中途失败需按
-- `prisma migrate resolve` 处理后重跑。
DROP TABLE IF EXISTS `user_skills`;
DROP TABLE IF EXISTS `skills`;
