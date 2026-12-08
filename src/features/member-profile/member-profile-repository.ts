import { Prisma } from "@/generated/prisma/client";
import { AppError } from "@/lib/api/errors";
import { getDb } from "@/lib/db/client";

/**
 * 成员资料数据访问（M3 任务书 §9）。
 *
 * 只负责查询与默认软删除过滤；权限、校验、事务、乐观锁由 Service 负责。
 * 页面与 Route 不得绕过本层直接访问 Prisma。
 *
 * 档案行用**一条显式 JOIN** 读取：`include` / 嵌套 `select` 会被 Prisma 拆成
 * 档案 + 账号 + 身份 + 角色四条 SQL，而成员工作台与个人主页都是登录态高频入口。
 * 身份与角色是一对多关系，JOIN 后按成员 id 聚合回原形状（最多几行，不需要二次查询）。
 */

type ProfileJoinRow = {
  id: string;
  userId: string;
  realName: string;
  studentId: string | null;
  className: string | null;
  nickname: string | null;
  avatarUrl: string | null;
  status: string;
  version: number;
  joinedAt: Date;
  userDisplayName: string | null;
  userStatus: string;
  userDeletedAt: Date | null;
  identityType: string | null;
  identityIdentifier: string | null;
  roleCode: string | null;
};

export type MemberProfileRow = {
  id: string;
  userId: string;
  realName: string;
  studentId: string | null;
  className: string | null;
  nickname: string | null;
  avatarUrl: string | null;
  status: string;
  version: number;
  joinedAt: Date;
  deletedAt: Date | null;
  user: {
    displayName: string | null;
    status: string;
    deletedAt: Date | null;
    identities: { type: string; identifierNormalized: string }[];
    roles: { role: { code: string } }[];
  };
};

/** JOIN 行 → 档案行；身份与角色去重并保持首次出现顺序。 */
function toProfileRow(rows: ProfileJoinRow[]): MemberProfileRow | null {
  const first = rows[0];
  if (!first) return null;
  const identities = new Map<string, { type: string; identifierNormalized: string }>();
  const roles = new Map<string, { role: { code: string } }>();
  for (const row of rows) {
    if (row.identityType !== null && row.identityIdentifier !== null) {
      identities.set(`${row.identityType}\0${row.identityIdentifier}`, {
        type: row.identityType,
        identifierNormalized: row.identityIdentifier,
      });
    }
    if (row.roleCode !== null) roles.set(row.roleCode, { role: { code: row.roleCode } });
  }
  return {
    id: first.id,
    userId: first.userId,
    realName: first.realName,
    studentId: first.studentId,
    className: first.className,
    nickname: first.nickname,
    avatarUrl: first.avatarUrl,
    status: first.status,
    version: first.version,
    joinedAt: first.joinedAt,
    deletedAt: null,
    user: {
      displayName: first.userDisplayName,
      status: first.userStatus,
      deletedAt: first.userDeletedAt,
      identities: [...identities.values()],
      roles: [...roles.values()],
    },
  };
}

function queryProfile(where: Prisma.Sql): Promise<ProfileJoinRow[]> {
  return getDb().$queryRaw<ProfileJoinRow[]>(Prisma.sql`
    SELECT mp.id, mp.user_id AS userId, mp.real_name AS realName, mp.student_id AS studentId,
           mp.class_name AS className, mp.nickname, mp.avatar_url AS avatarUrl, mp.status,
           mp.version, mp.joined_at AS joinedAt,
           u.display_name AS userDisplayName, u.status AS userStatus, u.deleted_at AS userDeletedAt,
           ui.type AS identityType, ui.identifier_normalized AS identityIdentifier,
           r.code AS roleCode
    FROM member_profiles mp
    JOIN users u ON u.id = mp.user_id
    LEFT JOIN user_identities ui ON ui.user_id = mp.user_id
    LEFT JOIN user_roles ur ON ur.user_id = mp.user_id
    LEFT JOIN roles r ON r.id = ur.role_id
    WHERE mp.deleted_at IS NULL AND ${where}
  `);
}

export const memberProfileRepository = {
  /** 按账号读取本人档案（未软删除）。找不到返回 null，由 Service 决定错误语义。 */
  async findByUserId(userId: string) {
    const rows = await queryProfile(Prisma.sql`mp.user_id = ${userId}`);
    return toProfileRow(rows);
  },

  /** 按档案 id 读取（未软删除）。不存在、软删除、已禁用统一返回 null → 调用方映射 404。 */
  async findById(memberProfileId: string) {
    const rows = await queryProfile(Prisma.sql`mp.id = ${memberProfileId}`);
    return toProfileRow(rows);
  },

  /**
   * 当前成员的有效档案（完整字段）。要求档案 `status = ACTIVE`。
   * 写入路径需要读取变更前字段时使用；只需要 id 的读取路径用 `activeForUser`。
   */
  async findActiveByUserId(userId: string | undefined) {
    if (!userId) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    const row = await this.findByUserId(userId);
    if (!row || row.status !== "ACTIVE") {
      throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    }
    return row;
  },

  /**
   * 当前成员的有效档案 id。要求档案 `status = ACTIVE` 且账号未删除。
   * 只取 id，供所有只需要成员标识的自助操作使用。
   */
  async activeForUser(userId: string | undefined) {
    if (!userId) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    const row = await getDb().memberProfile.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true, status: true },
    });
    if (!row || row.status !== "ACTIVE") {
      throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    }
    return { id: row.id };
  },
};
