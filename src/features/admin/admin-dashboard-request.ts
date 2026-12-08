import type { AdminDashboardSummary } from "./admin-dashboard";

/**
 * 后台首页 / 侧导航共用的待办请求。
 *
 * `/admin` 首屏 `AdminNav` 与 `AdminHome` 会同时挂载，各自请求同一接口会把
 * dashboard 的 6 条计数整体打两遍。这里用模块级单飞：**只合并并发中的请求、
 * 不缓存结果** —— 两个组件拿到同一个 Promise，请求完成后立即清空，后续导航或
 * 重试仍是实时数据（待办角标不引入 15 秒陈旧窗口）。
 *
 * 之所以不用 `AdminGetCache`：15s 缓存会让「刚审核完的角标」在刷新后短暂回退，
 * 是否接受需要负责人确认。如果之后确认可接受，可改为复用 `adminFetch`（会同时
 * 引入信封解析与会话隔离逻辑，不是无脑替换）。当前实现请求完成后即清空，
 * 不按会话保留任何数据；串行挂载（先 Nav 后 Home）仍会各自取一次实时数据。
 */
let inflight: Promise<AdminDashboardSummary | null> | null = null;

export function requestAdminDashboard(): Promise<AdminDashboardSummary | null> {
  if (!inflight) {
    inflight = fetch("/api/v1/admin/dashboard", { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json();
        return json?.success ? (json.data as AdminDashboardSummary) : null;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}
