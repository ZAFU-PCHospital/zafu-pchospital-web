-- 数据保留与后台列表的最小必要索引（issue #415）。
--
-- 依据：本地 GreatSQL 8.0.32-27 `_test` 库 EXPLAIN 前后对比（代表性数据：
-- audit_logs 6000 / tool_sites 2000 / repair_activities 1000 / login_throttles 800 /
-- notifications 1200）：
--   - 后台审计列表默认排序 `created_at DESC, id DESC`：ALL + Using filesort → 反向索引扫描；
--   - 登录节流清理候选（updated_at 越界）与应用内失效清理：ALL + Using where → range；
--   - 通知「已读超期 / 软删超期」保留清理候选：全表扫 / 整索引扫 → range；
--   - 活动管理端列表（deleted_at 过滤 + activity_at, created_at, id 排序）：
--     ref + Using filesort → 反向索引扫描；
--   - 工具站点列表（deleted_at/is_active 过滤 + sort_order, name, id 排序）：
--     ALL + Using where; Using filesort → ref 无 filesort。
--
-- 每条 ALTER 只做一件事；全部 ALGORITHM=INPLACE LOCK=NONE，可在停机窗口在线执行。
-- 这些表当前都很小，索引用于「增长后」的列表与保留清理，不为审计写入语义或列含义做任何改动。

-- 审计后台列表默认排序（created_at DESC, id DESC）与时间范围过滤。
CREATE INDEX `audit_logs_created_id_idx` ON `audit_logs`(`created_at`, `id`) ALGORITHM=INPLACE LOCK=NONE;

-- 登录节流保留清理（过期且长期未更新）与应用内失效节流清理。
CREATE INDEX `login_throttles_updated_idx` ON `login_throttles`(`updated_at`) ALGORITHM=INPLACE LOCK=NONE;

-- 通知保留清理：已读超期分支。
CREATE INDEX `notifications_read_idx` ON `notifications`(`read_at`) ALGORITHM=INPLACE LOCK=NONE;

-- 通知保留清理：软删超期分支。
CREATE INDEX `notifications_deleted_idx` ON `notifications`(`deleted_at`) ALGORITHM=INPLACE LOCK=NONE;

-- 活动管理端列表：deleted_at 过滤后的 (activity_at, created_at, id) 倒序。
CREATE INDEX `repair_activities_deleted_activity_created_idx` ON `repair_activities`(`deleted_at`, `activity_at`, `created_at`) ALGORITHM=INPLACE LOCK=NONE;

-- 工具站点公开/后台列表：deleted_at/is_active 过滤后的 (sort_order, name, id) 排序。
CREATE INDEX `tool_sites_deleted_active_sort_name_idx` ON `tool_sites`(`deleted_at`, `is_active`, `sort_order`, `name`) ALGORITHM=INPLACE LOCK=NONE;
