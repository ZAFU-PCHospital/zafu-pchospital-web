import type { MemberRankingPreview } from "@/types/contracts";

/**
 * 工作台独立降级聚合结果的纯逻辑。
 *
 * 抽成独立模块便于 `tsx --test` 直接断言，也把「失败不是空结果」的语义集中在一处：
 * `Settled` 区分 ready / failed，失败时由页面渲染错误态而不是伪造 0。
 */

/** 一个可独立降级的聚合查询结果。 */
export type Settled<T> = { status: "ready"; data: T } | { status: "failed"; code: string };

export async function settleCommunity<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { status: "ready", data: await promise };
  } catch (reason) {
    const code =
      reason && typeof reason === "object" && "code" in reason && typeof reason.code === "string"
        ? reason.code
        : "OVERVIEW_SECTION_FAILED";
    return { status: "failed", code };
  }
}

/**
 * 排行预览的失败占位：`available: false`。
 * 空榜在业务上是合法结果，不能拿它冒充一次数据库故障。
 */
export const UNAVAILABLE_RANKING_PREVIEW: MemberRankingPreview = {
  available: false,
  scope: "ACADEMIC_YEAR",
  metric: "REPAIR_COUNT",
  leaders: [],
  currentMember: null,
  generatedAt: new Date(0).toISOString(),
};

export function toRankingPreview(settled: Settled<MemberRankingPreview>): MemberRankingPreview {
  return settled.status === "ready" ? settled.data : UNAVAILABLE_RANKING_PREVIEW;
}
