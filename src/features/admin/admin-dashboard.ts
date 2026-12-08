import { countInviteCodes } from "@/features/invitations/invite-code-service";
import { countJoinApplications } from "@/features/recruitment/join-application-service";
import { countMembers } from "@/features/members/member-service";
import { countRepairs } from "@/features/repairs/repair-query-service";
import type { AuthorizedActor } from "@/types/contracts";

/**
 * 管理后台首页的待办聚合计数。
 *
 * 不建第二套谓词：各域只提供「与列表同一 `where` 的 count」，因此计数口径与管理员
 * 点进列表页看到的「共 N 条」永远一致，也不会引入第二套权限规则 —— 每个函数内部
 * 有自己的 `requirePermission`，某一域没权限 / 查询失败时那一项返回 `null`，
 * 前端显示「—」，**绝不**把失败画成 0（0 是「没有待办」，与「查不出来」语义相反）。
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
  // 各 count 只消费筛选字段；page / pageSize 仅用于复用列表的输入类型，不参与计数。
  const page = { page: 1, pageSize: 1 } as const;
  const [
    repairsPending,
    joinSubmitted,
    joinInterviewPending,
    provisionFailed,
    inviteActive,
    memberTotal,
  ] = await Promise.all([
    totalOf(() => countRepairs({ ...page, status: "PENDING" }, actor)),
    totalOf(() => countJoinApplications({ ...page, status: "SUBMITTED" }, actor)),
    totalOf(() => countJoinApplications({ ...page, status: "INTERVIEW_PENDING" }, actor)),
    totalOf(() => countJoinApplications({ ...page, provisionStatus: "FAILED" }, actor)),
    totalOf(() => countInviteCodes({ ...page, status: "ACTIVE" }, actor)),
    totalOf(() => countMembers({ ...page }, actor)),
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
