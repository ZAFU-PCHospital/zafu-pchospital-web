import { AppError } from "@/lib/api/errors";
import { getDb } from "@/lib/db/client";
import type { Prisma } from "@/generated/prisma/client";
import type { ProfileSourceRow } from "./member-profile-policy";

/**
 * 成员资料数据访问（M3 任务书 §9）。
 *
 * 只负责查询与默认软删除过滤；权限、校验、事务、乐观锁由 Service 负责。
 * 页面与 Route 不得绕过本层直接访问 Prisma。
 */

/** 资料读取所需的最小字段集。QQ 只在 self/internal 详情使用，不进入列表。 */
const profileSelect = {
  id: true,
  userId: true,
  realName: true,
  studentId: true,
  className: true,
  nickname: true,
  avatarUrl: true,
  status: true,
  version: true,
  joinedAt: true,
  deletedAt: true,
  user: {
    select: {
      id: true,
      status: true,
      displayName: true,
      deletedAt: true,
      identities: { select: { type: true, identifierNormalized: true } },
      roles: { select: { role: { select: { code: true } } } },
    },
  },
} as const;

/**
 * 资料页视角的字段集：账号关系（QQ / 角色）不再走关系加载。
 *
 * 关系加载默认按关系拆成多条查询；资料页只消费「一个 QQ + 角色码」，
 * 用一条聚合查询取回即可，字段与 `ProfileSourceRow` 完全对应。
 */
const profileViewSelect = {
  id: true,
  userId: true,
  realName: true,
  studentId: true,
  className: true,
  nickname: true,
  avatarUrl: true,
  status: true,
  version: true,
  joinedAt: true,
  deletedAt: true,
  user: {
    select: { id: true, status: true, displayName: true },
  },
} as const;

type ProfileViewBaseRow = Prisma.MemberProfileGetPayload<{ select: typeof profileViewSelect }>;

/**
 * QQ 与角色码一次取回。
 *
 * QQ 只取**未软删除**的身份（软删即视为解绑）；角色码与旧关系加载一致，
 * 包含历史授权行（`Policy` 只认 MEMBER / ADMIN 两个 code）。
 */
async function loadProfileRelations(
  userId: string,
): Promise<{ qq: string | null; roleCodes: string[] }> {
  const [row] = await getDb().$queryRaw<Array<{ qq: string | null; roleCodes: string | null }>>`
    SELECT
      (SELECT i.identifier_normalized FROM user_identities i
        WHERE i.user_id = ${userId} AND i.type = 'QQ' AND i.deleted_at IS NULL
        ORDER BY i.created_at ASC, i.id ASC
        LIMIT 1) AS qq,
      (SELECT GROUP_CONCAT(r.code ORDER BY r.code) FROM user_roles ur
        JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ${userId}) AS roleCodes
  `;
  return {
    qq: row?.qq ?? null,
    roleCodes: row?.roleCodes ? row.roleCodes.split(",") : [],
  };
}

function toProfileSourceRow(
  row: ProfileViewBaseRow,
  relations: { qq: string | null; roleCodes: string[] },
): ProfileSourceRow {
  return {
    id: row.id,
    userId: row.userId,
    realName: row.realName,
    studentId: row.studentId,
    className: row.className,
    nickname: row.nickname,
    avatarUrl: row.avatarUrl,
    status: row.status,
    version: row.version,
    joinedAt: row.joinedAt,
    user: {
      displayName: row.user.displayName,
      status: row.user.status,
      identities: relations.qq ? [{ type: "QQ" as const, identifierNormalized: relations.qq }] : [],
      roles: relations.roleCodes.map((code) => ({ role: { code } })),
    },
  };
}

export type MemberProfileRow = NonNullable<
  Awaited<ReturnType<typeof memberProfileRepository.findByUserId>>
>;

export const memberProfileRepository = {
  /** 按账号读取本人档案（未软删除）。找不到返回 null，由 Service 决定错误语义。 */
  async findByUserId(userId: string) {
    return getDb().memberProfile.findFirst({
      where: { userId, deletedAt: null },
      select: profileSelect,
    });
  },

  /** 按档案 id 读取（未软删除）。不存在、软删除、已禁用统一返回 null → 调用方映射 404。 */
  async findById(memberProfileId: string) {
    return getDb().memberProfile.findFirst({
      where: { id: memberProfileId, deletedAt: null },
      select: profileSelect,
    });
  },

  /**
   * 资料页视角（self / internal）：按账号读取，QQ 与角色码用一条聚合查询取回。
   * 返回形状与 `findByUserId` 相同，供 Policy 直接裁剪。
   */
  async findProfileViewByUserId(userId: string) {
    const row = await getDb().memberProfile.findFirst({
      where: { userId, deletedAt: null },
      select: profileViewSelect,
    });
    if (!row) return null;
    return toProfileSourceRow(row, await loadProfileRelations(row.user.id));
  },

  /** 资料页视角：按档案 id 读取（未软删除）。 */
  async findProfileViewById(memberProfileId: string) {
    const row = await getDb().memberProfile.findFirst({
      where: { id: memberProfileId, deletedAt: null },
      select: profileViewSelect,
    });
    if (!row) return null;
    return toProfileSourceRow(row, await loadProfileRelations(row.user.id));
  },

  /**
   * 资料页视角的「自己」：档案必须存在且为 ACTIVE（与 `activeForUser` 同一错误语义）。
   * 只供个人主页与工作台摘要使用；其它自助操作仍走 `activeForUser`。
   */
  async activeProfileViewForUser(userId: string | undefined) {
    if (!userId) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    const row = await memberProfileRepository.findProfileViewByUserId(userId);
    if (!row || row.status !== "ACTIVE") {
      throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    }
    return row;
  },

  /**
   * 当前成员的有效档案。要求档案 `status = ACTIVE` 且账号未删除。
   * 用于所有需要「自己」身份的自助操作。
   */
  async activeForUser(userId: string | undefined) {
    if (!userId) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    const row = await this.findByUserId(userId);
    if (!row || row.status !== "ACTIVE") {
      throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    }
    return row;
  },
};
