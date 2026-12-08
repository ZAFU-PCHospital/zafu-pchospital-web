import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { paginationMeta } from "@/lib/api/pagination";
import { AppError } from "@/lib/api/errors";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { repairRepository } from "@/features/repairs/repair-repository";
import { toNotificationView } from "./community-view";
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

export async function summarizeNotifications(memberProfileId: string, actor: AuthorizedActor) {
  const where = {
    ...visibleNotificationWhere,
    recipientMemberProfileId: memberProfileId,
    deletedAt: null,
  };
  // 原生 SQL 从同一个可见范围常量派生 type 白名单，避免将来新增可见条件时漏同步。
  const visibleTypes = visibleNotificationWhere.type.in;
  const [unreadCount, latest] = await Promise.all([
    getDb().notification.count({ where: { ...where, status: "UNREAD" } }),
    // 最新通知一次 JOIN 取回（发件人、正文摘要、记录可见性所需字段）。
    // 关系加载默认会把 actor / actor.user / record / record.memberProfile 拆成四条查询，
    // 工作台摘要只需要展示级字段，单条 JOIN 已足够。
    getDb()
      .$queryRaw<
        Array<{
          id: string;
          type: string;
          status: string;
          repairRecordId: string | null;
          commentId: string | null;
          createdAt: Date | string;
          readAt: Date | string | null;
          actorId: string | null;
          actorNickname: string | null;
          actorRealName: string | null;
          actorDisplayName: string | null;
          recordId: string | null;
          recordContent: string | null;
          recordRemark: string | null;
          recordStatus: string | null;
          recordDeletedAt: Date | string | null;
          recordMemberUserId: string | null;
        }>
      >(
        Prisma.sql`
      SELECT n.id, n.type, n.status,
             n.repair_record_id AS repairRecordId, n.comment_id AS commentId,
             n.created_at AS createdAt, n.read_at AS readAt,
             a.id AS actorId, a.nickname AS actorNickname, a.real_name AS actorRealName,
             au.display_name AS actorDisplayName,
             r.id AS recordId, r.content AS recordContent, r.remark AS recordRemark,
             r.status AS recordStatus, r.deleted_at AS recordDeletedAt,
             rm.user_id AS recordMemberUserId
      FROM notifications n
      LEFT JOIN member_profiles a ON a.id = n.actor_member_profile_id
      LEFT JOIN users au ON au.id = a.user_id
      LEFT JOIN repair_records r ON r.id = n.repair_record_id
      LEFT JOIN member_profiles rm ON rm.id = r.member_profile_id
      WHERE n.recipient_member_profile_id = ${memberProfileId}
        AND n.deleted_at IS NULL
        AND n.type IN (${Prisma.join(visibleTypes)})
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ${MEMBER_DASHBOARD_NOTIFICATION_LIMIT}
    `,
      )
      .then((rows) =>
        rows.map((row) =>
          toNotificationView(
            {
              id: row.id,
              type: row.type,
              status: row.status,
              repairRecordId: row.repairRecordId,
              commentId: row.commentId,
              createdAt: new Date(row.createdAt),
              readAt: row.readAt ? new Date(row.readAt) : null,
              actor: row.actorId
                ? {
                    id: row.actorId,
                    nickname: row.actorNickname,
                    realName: row.actorRealName ?? "",
                    user: { displayName: row.actorDisplayName },
                  }
                : null,
              record: row.recordId
                ? {
                    content: row.recordContent,
                    remark: row.recordRemark,
                    status: row.recordStatus ?? "",
                    deletedAt: row.recordDeletedAt ? new Date(row.recordDeletedAt) : null,
                    memberProfile: { userId: row.recordMemberUserId ?? "" },
                  }
                : null,
            },
            actor,
          ),
        ),
      ),
  ]);
  return { unreadCount, latest };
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
