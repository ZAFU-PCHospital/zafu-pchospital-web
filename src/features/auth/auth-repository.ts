import { getDb } from "@/lib/db/client";

type PrincipalRow = {
  id: string;
  displayName: string;
  status: string;
  deletedAt: Date | null;
  memberProfileId: string | null;
  memberStatus: string | null;
  memberDeletedAt: Date | null;
  memberNickname: string | null;
  mustChangePassword: number | boolean | null;
  roleCode: string | null;
};

/**
 * 只读取认证字段；显式 JOIN 避免关系 include 被拆成多条 SQL。
 * 成员档案只取昵称用于统一展示名（不读实名、密码哈希等敏感字段）。
 */
export async function readPrincipalUser(userId: string) {
  const rows = await getDb().$queryRaw<PrincipalRow[]>`
    SELECT u.id, u.display_name AS displayName, u.status, u.deleted_at AS deletedAt,
           m.id AS memberProfileId, m.status AS memberStatus, m.deleted_at AS memberDeletedAt,
           m.nickname AS memberNickname,
           p.must_change_password AS mustChangePassword, r.code AS roleCode
    FROM users u
    LEFT JOIN member_profiles m ON m.user_id = u.id
    LEFT JOIN password_credentials p ON p.user_id = u.id
    LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.revoked_at IS NULL
    LEFT JOIN roles r ON r.id = ur.role_id
    WHERE u.id = ${userId}
  `;
  const user = rows[0];
  if (!user) return null;
  return {
    id: user.id,
    displayName: user.displayName,
    status: user.status,
    deletedAt: user.deletedAt,
    memberProfile: user.memberProfileId
      ? {
          id: user.memberProfileId,
          status: user.memberStatus,
          deletedAt: user.memberDeletedAt,
          nickname: user.memberNickname,
        }
      : null,
    // 缺少凭据仍要求改密，与原有主体判定一致。
    mustChangePassword: user.mustChangePassword === null || Boolean(user.mustChangePassword),
    roles: rows.flatMap((row) => (row.roleCode === null ? [] : [row.roleCode])),
  };
}

/** 最后访问时间无需回读整行，也不修改会话期限。 */
export function touchSession(sessionId: string, at: Date) {
  return getDb().$executeRaw`
    UPDATE auth_sessions SET last_seen_at = ${at} WHERE id = ${sessionId}
  `;
}
