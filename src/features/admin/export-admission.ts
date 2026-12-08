import { createBoundedGate } from "@/features/repairs/repair-photo-admission";
import { requirePermission } from "@/lib/auth/permissions";
import type { AuthorizedActor } from "@/types/contracts";

/** 三类导出共享同一个进程级名额，取数前准入，避免并发构建工作簿。 */
const scope = globalThis as typeof globalThis & {
  __zafuAdminExportGate?: ReturnType<typeof createBoundedGate>;
};
// 与照片闸门一致，跨路由 bundle 与开发期模块重载仍共用一个进程级实例。
export const exportGate = (scope.__zafuAdminExportGate ??= createBoundedGate({
  maxActive: 1,
  maxWaiting: 1,
  waitTimeoutMs: 5_000,
  busyMessage: "当前导出任务较多，请稍后重试",
  timeoutMessage: "等待导出超时，请稍后重试",
}));

export async function withExportSlot<T>(
  actor: AuthorizedActor,
  signal: AbortSignal,
  task: () => Promise<T>,
): Promise<T> {
  requirePermission(actor, "data:export");
  const release = await exportGate.acquire(signal);
  try {
    return await task();
  } finally {
    release();
  }
}
