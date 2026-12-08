import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { paginationMeta } from "@/lib/api/pagination";
import { AppError } from "@/lib/api/errors";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { repairRepository } from "@/features/repairs/repair-repository";
import { toNotificationView } from "./community-view";
import type { NotificationRow } from "./community-view";
import type {
  AuthorizedActor,
  NotificationListResult,
  NotificationServiceContract,
  NotificationView,
} from "@/types/contracts";
import { MEMBER_DASHBOARD_NOTIFICATION_LIMIT, NotificationType } from "@/types/contracts";

/** 历史评论 / 提及通知保留在库中，所有对外查询与操作共用这份可见范围。 */
const visibleNotificationWhere = { type: { in: [...NotificationType] } };

const notificationInclude = {
  actor: { include: { user: { select: { displayName: true } } } },
  record: {
    select: {
      content: true,
      remark: true,
      status: true,
      deletedAt: true,
      memberProfile: { select: { userId: true } },
    },
  },
} as const;

function notFound(): never {
  throw new AppError("NOTIFICATION_NOT_FOUND", "通知不存在");
}

export const notificationService: NotificationServiceContract = {
  async list(input, actor): Promise<NotificationListResult> {
    requirePermission(actor, "notification:read");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const where = {
      ...visibleNotificationWhere,
      recipientMemberProfileId: self.id,
      deletedAt: null,
      status: input.status,
    };
    const [total, unreadCount, rows] = await Promise.all([
      getDb().notification.count({ where }),
      getDb().notification.count({
        where: {
          ...visibleNotificationWhere,
          recipientMemberProfileId: self.id,
          deletedAt: null,
          status: "UNREAD",
        },
      }),
      getDb().notification.findMany({
        where,
        include: notificationInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ]);
    return {
      items: rows.map((row) => toNotificationView(row, actor)),
      unreadCount,
      pagination: paginationMeta(input, total),
    };
  },

  async markRead(notificationId, actor): Promise<NotificationView> {
    requirePermission(actor, "notification:read");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const now = new Date();
    const row = await inSerializableTransaction(async (tx) => {
      const current = await tx.notification.findFirst({
        where: {
          ...visibleNotificationWhere,
          id: notificationId,
          recipientMemberProfileId: self.id,
          deletedAt: null,
        },
      });
      if (!current) notFound();
      if (current.status === "READ") {
        return tx.notification.findUniqueOrThrow({
          where: { id: current.id },
          include: notificationInclude,
        });
      }
      return tx.notification.update({
        where: { id: current.id },
        data: { status: "READ", readAt: now },
        include: notificationInclude,
      });
    });
    return toNotificationView(row, actor);
  },

  async markAllRead(actor) {
    requirePermission(actor, "notification:read");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const now = new Date();
    const updated = await getDb().notification.updateMany({
      where: {
        ...visibleNotificationWhere,
        recipientMemberProfileId: self.id,
        deletedAt: null,
        status: "UNREAD",
      },
      data: { status: "READ", readAt: now },
    });
    return { updatedCount: updated.count };
  },

  async softDelete(notificationId, actor): Promise<void> {
    requirePermission(actor, "notification:read");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const now = new Date();
    const updated = await getDb().notification.updateMany({
      where: {
        ...visibleNotificationWhere,
        id: notificationId,
        recipientMemberProfileId: self.id,
        deletedAt: null,
      },
      data: { deletedAt: now },
    });
    if (updated.count !== 1) notFound();
  },
};

/** 工作台摘要只需要未读数与最新几条；可见范围过滤与列表共用同一个常量。 */
export async function summarizeNotifications(memberProfileId: string, actor: AuthorizedActor) {
  const where = {
    ...visibleNotificationWhere,
    recipientMemberProfileId: memberProfileId,
    deletedAt: null,
  };
  const [unreadCount, latest] = await Promise.all([
    getDb().notification.count({ where: { ...where, status: "UNREAD" } }),
    loadLatestNotificationRows(memberProfileId),
  ]);
  return { unreadCount, latest: latest.map((row) => toNotificationView(row, actor)) };
}

type SummaryNotificationJoinRow = {
  id: string;
  type: string;
  status: string;
  repairRecordId: string | null;
  createdAt: Date | string;
  readAt: Date | string | null;
  actorId: string | null;
  actorNickname: string | null;
  actorRealName: string | null;
  actorDisplayName: string | null;
  recordContent: string | null;
  recordRemark: string | null;
  recordStatus: string | null;
  recordDeletedAt: Date | string | null;
  recordMemberUserId: string | null;
};

/**
 * 最新通知用显式 JOIN 一次取回（通知 + 操作人 + 记录 + 记录归属账号）。
 * 嵌套 `include` 会被 Prisma 拆成多条 SQL，而工作台只展示极少行。
 */
async function loadLatestNotificationRows(memberProfileId: string): Promise<NotificationRow[]> {
  const visibleTypes = Prisma.join(
    visibleNotificationWhere.type.in.map((type) => Prisma.sql`${type}`),
  );
  const rows = await getDb().$queryRaw<SummaryNotificationJoinRow[]>(Prisma.sql`
    SELECT n.id, n.type, n.status, n.repair_record_id AS repairRecordId,
           n.created_at AS createdAt, n.read_at AS readAt,
           actor.id AS actorId, actor.nickname AS actorNickname,
           actor.real_name AS actorRealName, actor_user.display_name AS actorDisplayName,
           rr.content AS recordContent, rr.remark AS recordRemark,
           rr.status AS recordStatus, rr.deleted_at AS recordDeletedAt,
           record_owner.user_id AS recordMemberUserId
    FROM notifications n
    LEFT JOIN member_profiles actor ON actor.id = n.actor_member_profile_id
    LEFT JOIN users actor_user ON actor_user.id = actor.user_id
    LEFT JOIN repair_records rr ON rr.id = n.repair_record_id
    LEFT JOIN member_profiles record_owner ON record_owner.id = rr.member_profile_id
    WHERE n.recipient_member_profile_id = ${memberProfileId}
      AND n.deleted_at IS NULL
      AND n.type IN (${visibleTypes})
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT ${MEMBER_DASHBOARD_NOTIFICATION_LIMIT}
  `);
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    repairRecordId: row.repairRecordId,
    commentId: null,
    createdAt: new Date(row.createdAt),
    readAt: row.readAt === null ? null : new Date(row.readAt),
    actor:
      row.actorId === null
        ? null
        : {
            id: row.actorId,
            nickname: row.actorNickname,
            realName: row.actorRealName ?? "",
            user: { displayName: row.actorDisplayName },
          },
    record:
      row.recordStatus === null || row.recordMemberUserId === null
        ? null
        : {
            content: row.recordContent,
            remark: row.recordRemark,
            status: row.recordStatus,
            deletedAt: row.recordDeletedAt === null ? null : new Date(row.recordDeletedAt),
            memberProfile: { userId: row.recordMemberUserId },
          },
  }));
}

/** 审核事务内通知全部参与者；去重并跳过审核人本人，兼容无成员档案管理员。 */
export async function createReviewNotification(
  tx: Prisma.TransactionClient,
  input: {
    recordId: string;
    recipientMemberProfileIds: readonly string[];
    actorMemberProfileId: string | null;
    decision: "APPROVED" | "REJECTED";
    now: Date;
  },
): Promise<void> {
  const recipients = [
    ...new Set(input.recipientMemberProfileIds.filter((id) => id !== input.actorMemberProfileId)),
  ];
  if (recipients.length === 0) return;
  await tx.notification.createMany({
    data: recipients.map((recipientMemberProfileId) => ({
      id: randomUUID(),
      recipientMemberProfileId,
      type: input.decision === "APPROVED" ? "REPAIR_APPROVED" : "REPAIR_REJECTED",
      status: "UNREAD",
      repairRecordId: input.recordId,
      actorMemberProfileId: input.actorMemberProfileId,
      createdAt: input.now,
    })),
  });
}
