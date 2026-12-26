-- 后台设置页新增“开学时间”字段：用于当前学期校历与招募批次口径。
-- 前向 Migration：仅新增可空日期列，不改写已有行；未设置时服务端使用校历兜底。
ALTER TABLE `public_content_settings` ADD COLUMN `semester_start_date` DATE NULL;
