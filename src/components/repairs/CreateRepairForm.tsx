"use client";

import { RepairEditor } from "./RepairEditor";

/**
 * 新建维修记录：点进来就是表单，进页面不建档。
 * 非图片内容暂存在 sessionStorage，刷新 / 站内跳走可恢复，提交成功后清除暂存。
 *
 * 新建流程为同页两步：填写（含选填照片）→ 核对确认 → 提交即建单，再批量上传照片。
 * 带 `activityId + registrationId` 时是活动接待的「继续填写」，提交时创建维修单并关联接待。
 */
export function CreateRepairForm({
  serveContext,
  photoLimits,
}: {
  serveContext?: { activityId: string; registrationId: string };
  photoLimits: { maxBytes: number; maxFiles: number };
}) {
  return (
    <RepairEditor
      serveContext={serveContext}
      returnActivityId={serveContext?.activityId}
      photoLimits={photoLimits}
    />
  );
}
