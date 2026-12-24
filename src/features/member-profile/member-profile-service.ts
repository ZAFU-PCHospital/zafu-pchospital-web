import { appendAuditLog } from "@/lib/audit/audit-service";
import { AppError } from "@/lib/api/errors";
import { requirePermission } from "@/lib/auth/permissions";
import { inSerializableTransaction } from "@/lib/db/transaction";
import {
  memberProfilePolicy,
  resolveDisplayName,
} from "@/features/member-profile/member-profile-policy";
import {
  normalizeClassNameUpdate,
  normalizeNickname,
  normalizeStudentIdUpdate,
} from "@/features/member-profile/member-profile-types";
import { memberProfileRepository } from "@/features/member-profile/member-profile-repository";
import { resolveMemberRanges } from "@/features/member-dashboard/member-overview-provider";
import { listMemberRecentRepairs } from "@/features/repairs/repair-query-service";
import { getMemberSummary } from "@/features/analytics/analytics-repository";
import type {
  AuthorizedActor,
  MemberInternalProfileView,
  MemberSelfProfileView,
  UpdateMemberProfileInput,
  UpdateMemberProfileResult,
} from "@/types/contracts";
import { MEMBER_RECENT_REPAIR_LIMIT } from "@/types/contracts";

/**
 * 成员资料服务（M3 任务书 §9、§10.2、§14）。
 *
 * 职责：
 * - 权限：self / internal 两套读权限，写入要求 `update_self`；
 * - 校验：昵称、学号、班级规范化；
 * - 事务：基本资料更新在事务内完成版本递增与审计；
 * - 乐观锁：`id + version + deletedAt IS NULL`，失败返回 `MEMBER_PROFILE_VERSION_CONFLICT` (409)。
 */

/** 404 统一语义：不存在、软删除、非有效成员、无权访问一律不区分，避免成员枚举。 */
function profileNotFound(): AppError {
  return new AppError("MEMBER_PROFILE_NOT_FOUND", "成员资料不存在或不可访问");
}

export const memberProfileService = {
  /** `GET /api/v1/member/profile` —— 本人完整资料 + 已通过摘要 + 最近已通过记录。 */
  async getSelf(actor: AuthorizedActor, now: Date = new Date()): Promise<MemberSelfProfileView> {
    requirePermission(actor, "member.profile.read_self");
    const row = await memberProfileRepository.findActiveByUserId(actor.userId);
    // 「本月 / 本学年」是日期相对口径，必须显式传入区间；
    // 缺省调用会让 monthApprovedCount 恒为 0、yearApprovedCount 恒为 UNAVAILABLE。
    // 这里复用工作台的 `resolveMemberRanges`，保证个人主页与工作台口径完全一致。
    const { monthRange, yearRange } = resolveMemberRanges(now);
    const [repairSummary, recentRepairs] = await Promise.all([
      // M5 起正式摘要统一由 Analytics 入口产出（source = M5_ANALYTICS）；
      // 内部仍复用 M2 的正式谓词与同一套聚合，不产生第二个统计口径。
      getMemberSummary(row.id, { monthRange, yearRange }),
      listMemberRecentRepairs(row.id, MEMBER_RECENT_REPAIR_LIMIT),
    ]);
    return {
      profile: memberProfilePolicy.toSelf(row),
      repairSummary,
      recentRepairs,
    };
  },

  /** `GET /api/v1/members/:memberProfileId/profile` —— 他人内部主页（裁剪后）。 */
  async getInternal(
    memberProfileId: string,
    actor: AuthorizedActor,
    now: Date = new Date(),
  ): Promise<MemberInternalProfileView> {
    requirePermission(actor, "member.profile.read_internal");
    const row = await memberProfileRepository.findById(memberProfileId);
    // 目标必须存在、未软删除，且账号与档案均处于有效状态；否则统一 404。
    if (!row || row.status !== "ACTIVE" || row.user.status !== "ACTIVE") {
      throw profileNotFound();
    }
    const { monthRange, yearRange } = resolveMemberRanges(now);
    const [repairSummary, recentRepairs] = await Promise.all([
      // 同 getSelf：内部主页也走 M5 Analytics 入口，避免出现两套摘要来源。
      getMemberSummary(row.id, { monthRange, yearRange }),
      listMemberRecentRepairs(row.id, MEMBER_RECENT_REPAIR_LIMIT),
    ]);
    return {
      profile: memberProfilePolicy.toInternal(row),
      repairSummary,
      recentRepairs,
    };
  },

  /** `PATCH /api/v1/member/profile` —— 昵称、学号、班级可自助修改，走乐观锁。 */
  async updateProfile(
    input: UpdateMemberProfileInput,
    actor: AuthorizedActor,
  ): Promise<UpdateMemberProfileResult> {
    requirePermission(actor, "member.profile.update_self");
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new AppError("VALIDATION_FAILED", "version 必须是正整数", {
        fieldErrors: { version: ["version 必须是正整数"] },
      });
    }
    const nickname = normalizeNickname(input.nickname);
    const studentId = normalizeStudentIdUpdate(input.studentId);
    const className = normalizeClassNameUpdate(input.className);
    if (
      nickname.kind === "UNCHANGED" &&
      studentId.kind === "UNCHANGED" &&
      className.kind === "UNCHANGED"
    ) {
      throw new AppError("VALIDATION_FAILED", "没有需要更新的字段");
    }

    const current = await memberProfileRepository.findActiveByUserId(actor.userId);
    const nextNickname =
      nickname.kind === "UNCHANGED" ? undefined : nickname.kind === "CLEAR" ? null : nickname.value;
    const nextStudentId = studentId.kind === "UNCHANGED" ? undefined : studentId.value;
    const nextClassName = className.kind === "UNCHANGED" ? undefined : className.value;

    // 仅记录本次实际提交的字段，避免未改动字段污染审计摘要。
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    if (nextNickname !== undefined) {
      before.nickname = current.nickname;
      after.nickname = nextNickname;
    }
    if (nextStudentId !== undefined) {
      before.studentId = current.studentId;
      after.studentId = nextStudentId;
    }
    if (nextClassName !== undefined) {
      before.className = current.className;
      after.className = nextClassName;
    }

    await inSerializableTransaction(async (tx) => {
      // 乐观锁：条件含 id + version + deletedAt，任一项不匹配即视为冲突。
      const updated = await tx.memberProfile.updateMany({
        where: { id: current.id, version: input.version, deletedAt: null },
        data: {
          nickname: nextNickname,
          studentId: nextStudentId,
          className: nextClassName,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new AppError("MEMBER_PROFILE_VERSION_CONFLICT", "资料已被更新，请刷新后重试");
      }
      await appendAuditLog(tx, {
        actor,
        actorType: "USER",
        actorUserId: actor.userId,
        action: "MEMBER_PROFILE_UPDATED",
        targetType: "MemberProfile",
        targetId: current.id,
        result: "SUCCESS",
        // 只记录本次提交字段的规范化前后值；实名 / QQ 等受控字段不可写。
        before,
        after,
      });
    });

    const refreshed = await memberProfileRepository.findById(current.id);
    if (!refreshed) throw profileNotFound();
    return { profile: memberProfilePolicy.toSelf(refreshed), version: refreshed.version };
  },
};

export { resolveDisplayName };
