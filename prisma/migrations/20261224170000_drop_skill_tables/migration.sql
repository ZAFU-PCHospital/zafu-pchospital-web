-- 阶段二：技能标签已下线并完成归档，删除保留用于回滚的两张表。
-- user_skills 引用 skills，先删子表再删父表。
DROP TABLE `user_skills`;
DROP TABLE `skills`;
