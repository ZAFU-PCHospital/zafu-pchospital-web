import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/api/errors";
import { Prisma } from "@/generated/prisma/client";

/**
 * 列表与详情共用的 Record 关联。
 *
 * 只包含 `toRepairView()` 真正读取的关系；审核记录与时间线仅在详情追加，
 * 避免列表为不返回的字段付出多表 join 与关联用户读取成本。
 */
const repairRecordBaseInclude = {
  memberProfile: {
    select: {
      id: true,
      userId: true,
      nickname: true,
      realName: true,
      user: { select: { displayName: true } },
    },
  },
  category: true,
  photos: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  /** 参与维修人员：创建人恒排第一；只取展示名所需的最小字段。 */
  participants: {
    include: {
      memberProfile: {
        select: {
          id: true,
          nickname: true,
          realName: true,
          user: { select: { displayName: true } },
        },
      },
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.RepairRecordInclude;

/** 维修列表：只读取列表 DTO 需要的关联。 */
export const repairListInclude = repairRecordBaseInclude;

/** 维修详情：在列表关联之外，再读取审核记录与时间线。 */
export const repairDetailInclude = {
  ...repairRecordBaseInclude,
  reviews: { include: { reviewer: true }, orderBy: { createdAt: "asc" } },
  timeline: { include: { actor: true }, orderBy: { createdAt: "asc" } },
} satisfies Prisma.RepairRecordInclude;

export const repairRepository = {
  async activeMemberForUser(userId: string | undefined) {
    if (!userId) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    const member = await getDb().memberProfile.findFirst({
      where: { userId, status: "ACTIVE", deletedAt: null },
    });
    if (!member) throw new AppError("MEMBER_REQUIRED", "需要有效成员身份");
    return member;
  },
  /**
   * `activeMemberForUser` 的**可空**版本。
   *
   * 用于「有成员档案时是本人视角、没有成员档案但有管理权限时是管理视角」的分派场景：
   * 纯管理员账号（只有 ADMIN 角色、没有成员档案）是合法存在的（M1 的账号发放、
   * M6 的账号创建都会产生），此时抛 `MEMBER_REQUIRED` 会把管理能力一起挡掉。
   * 与 `repair-query-service.list` 的按权限分派同一处理方式。
   */
  async findActiveMemberForUser(userId: string | undefined) {
    if (!userId) return null;
    return getDb().memberProfile.findFirst({
      where: { userId, status: "ACTIVE", deletedAt: null },
    });
  },
  async getById(id: string) {
    const record = await getDb().repairRecord.findUnique({
      where: { id },
      include: repairDetailInclude,
    });
    if (!record || record.deletedAt) throw new AppError("REPAIR_NOT_FOUND", "维修记录不存在");
    return record;
  },
};
