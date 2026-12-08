import { inviteCodeService } from "@/features/invitations/invite-code-service";
import { joinApplicationService } from "@/features/recruitment/join-application-service";
import { memberService } from "@/features/members/member-service";
import { repairQueryService } from "@/features/repairs/repair-query-service";
import type { AuthorizedActor } from "@/types/contracts";

/**
 * 管理后台首页的待办聚合计数。
 *
 * 不新建查询、也不读列表行：每个域只调用自己的 `count()`，该方法与该域列表的
 * `pagination.total` 共用同一个 `where` 构造器，因此计数口径与管理员点进列表页
 * 看到的「共 N 条」永远一致，也不会引入第二套权限规则 —— 每个 count 内部都有自己的
 * `requirePermission`，某一域没权限 / 查询失败时那一项返回 `null`，前端显示「—」，
 * **绝不**把失败画成 0（0 是「没有待办」，与「查不出来」语义相反）。
 *
 * 六项计数各自一条 `COUNT(*)`：维修待审、报名已提交、报名待面试、账号发放失败、
 * 可用邀请码、成员总数；彼此并行，互不阻塞。
 */
export type AdminDashboardSummary = {
  /** 待审核维修记录数（`status=PENDING`） */
  repairsPending: number | null;
  /** 待跟进报名数（已提交 + 待面试）；两路任一失败则为 null */
  recruitmentFollowup: number | null;
  /** 账号发放失败数（`provisionStatus=FAILED`） */
  provisionFailed: number | null;
  /** 当前可用邀请码数（生效状态 = ACTIVE） */
  inviteActive: number | null;
  /** 成员档案总数（不分状态） */
  memberTotal: number | null;
  generatedAt: string;
};

async function totalOf(query: () => Promise<number>): Promise<number | null> {
  try {
    return await query();
  } catch {
    return null;
  }
}

export async function getAdminDashboardSummary(
  actor: AuthorizedActor,
): Promise<AdminDashboardSummary> {
  const [
    repairsPending,
    joinSubmitted,
    joinInterviewPending,
    provisionFailed,
    inviteActive,
    memberTotal,
  ] = await Promise.all([
    totalOf(() => repairQueryService.count({ page: 1, pageSize: 1, status: "PENDING" }, actor)),
    totalOf(() =>
      joinApplicationService.count({ page: 1, pageSize: 1, status: "SUBMITTED" }, actor),
    ),
    totalOf(() =>
      joinApplicationService.count({ page: 1, pageSize: 1, status: "INTERVIEW_PENDING" }, actor),
    ),
    totalOf(() =>
      joinApplicationService.count({ page: 1, pageSize: 1, provisionStatus: "FAILED" }, actor),
    ),
    totalOf(() => inviteCodeService.count({ page: 1, pageSize: 1, status: "ACTIVE" }, actor)),
    totalOf(() => memberService.count({ page: 1, pageSize: 1 }, actor)),
  ]);

  return {
    repairsPending,
    recruitmentFollowup:
      joinSubmitted === null || joinInterviewPending === null
        ? null
        : joinSubmitted + joinInterviewPending,
    provisionFailed,
    inviteActive,
    memberTotal,
    generatedAt: new Date().toISOString(),
  };
}
