import { randomUUID } from "node:crypto";

import { paginationMeta } from "@/lib/api/pagination";
import { AppError } from "@/lib/api/errors";
import { appendAuditLog } from "@/lib/audit/audit-service";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { inSerializableTransaction } from "@/lib/db/transaction";
import { assertCanReadRepair } from "@/features/repairs/repair-policy";
import { repairRepository } from "@/features/repairs/repair-repository";
import { toFavoriteView } from "./community-view";
import type { FavoriteRow } from "./community-view";
import { Prisma } from "@/generated/prisma/client";
import type {
  FavoriteListResult,
  FavoriteView,
  RepairFavoriteServiceContract,
} from "@/types/contracts";
import { MEMBER_DASHBOARD_FAVORITE_LIMIT } from "@/types/contracts";

const favoriteInclude = {
  record: {
    include: {
      category: { select: { name: true } },
      memberProfile: { include: { user: { select: { displayName: true } } } },
    },
  },
} as const;

function notFound(): never {
  throw new AppError("FAVORITE_NOT_FOUND", "收藏不存在");
}

export const repairFavoriteService: RepairFavoriteServiceContract = {
  async list(input, actor): Promise<FavoriteListResult> {
    requirePermission(actor, "favorite:manage");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const where = { memberProfileId: self.id, deletedAt: null };
    const [total, rows] = await Promise.all([
      getDb().repairFavorite.count({ where }),
      getDb().repairFavorite.findMany({
        where,
        include: favoriteInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ]);
    return { items: rows.map(toFavoriteView), pagination: paginationMeta(input, total) };
  },

  async add(repairRecordId, actor): Promise<FavoriteView> {
    requirePermission(actor, "favorite:manage");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const record = await repairRepository.getById(repairRecordId);
    assertCanReadRepair(actor, record);
    const now = new Date();
    const row = await inSerializableTransaction(async (tx) => {
      const existing = await tx.repairFavorite.findUnique({
        where: {
          memberProfileId_repairRecordId: {
            memberProfileId: self.id,
            repairRecordId,
          },
        },
      });
      if (existing && !existing.deletedAt) {
        return tx.repairFavorite.findUniqueOrThrow({
          where: { id: existing.id },
          include: favoriteInclude,
        });
      }
      const saved = existing
        ? await tx.repairFavorite.update({
            where: { id: existing.id },
            data: { deletedAt: null, createdAt: now, updatedAt: now },
            include: favoriteInclude,
          })
        : await tx.repairFavorite.create({
            data: {
              id: randomUUID(),
              memberProfileId: self.id,
              repairRecordId,
              createdAt: now,
            },
            include: favoriteInclude,
          });
      await appendAuditLog(tx, {
        actor,
        actorType: "USER",
        actorUserId: actor.userId,
        action: "repair.favorite.added",
        targetType: "RepairFavorite",
        targetId: saved.id,
        result: "SUCCESS",
        after: { repairRecordId, restored: Boolean(existing) },
      });
      return saved;
    });
    return toFavoriteView(row);
  },

  async remove(repairRecordId, actor): Promise<void> {
    requirePermission(actor, "favorite:manage");
    const self = await repairRepository.activeMemberForUser(actor.userId);
    const now = new Date();
    await inSerializableTransaction(async (tx) => {
      const existing = await tx.repairFavorite.findUnique({
        where: {
          memberProfileId_repairRecordId: {
            memberProfileId: self.id,
            repairRecordId,
          },
        },
      });
      if (!existing || existing.deletedAt) notFound();
      await tx.repairFavorite.update({
        where: { id: existing.id },
        data: { deletedAt: now },
      });
      await appendAuditLog(tx, {
        actor,
        actorType: "USER",
        actorUserId: actor.userId,
        action: "repair.favorite.removed",
        targetType: "RepairFavorite",
        targetId: existing.id,
        result: "SUCCESS",
        after: { repairRecordId, deleted: true },
      });
    });
  },
};

export async function summarizeFavorites(memberProfileId: string) {
  const where = { memberProfileId, deletedAt: null };
  const [count, latest] = await Promise.all([
    getDb().repairFavorite.count({ where }),
    loadLatestFavoriteRows(memberProfileId),
  ]);
  return { count, latest: latest.map(toFavoriteView) };
}

type SummaryFavoriteJoinRow = {
  id: string;
  createdAt: Date | string;
  repairRecordId: string;
  repairDate: string | null;
  content: string | null;
  remark: string | null;
  isDifficult: number | boolean;
  isTypical: number | boolean;
  categoryName: string | null;
  memberId: string;
  memberNickname: string | null;
  memberRealName: string;
  memberDisplayName: string | null;
};

/**
 * 最新收藏用显式 JOIN 一次取回（收藏 + 记录 + 分类 + 机主）。
 * 嵌套 `include` 会被 Prisma 拆成多条 SQL，而工作台只展示极少行。
 */
async function loadLatestFavoriteRows(memberProfileId: string): Promise<FavoriteRow[]> {
  const rows = await getDb().$queryRaw<SummaryFavoriteJoinRow[]>(Prisma.sql`
    SELECT f.id, f.created_at AS createdAt, f.repair_record_id AS repairRecordId,
           DATE_FORMAT(rr.repair_date, '%Y-%m-%d') AS repairDate,
           rr.content, rr.remark, rr.is_difficult AS isDifficult, rr.is_typical AS isTypical,
           c.name AS categoryName,
           mp.id AS memberId, mp.nickname AS memberNickname,
           mp.real_name AS memberRealName, u.display_name AS memberDisplayName
    FROM repair_favorites f
    JOIN repair_records rr ON rr.id = f.repair_record_id
    LEFT JOIN repair_categories c ON c.id = rr.category_id
    JOIN member_profiles mp ON mp.id = rr.member_profile_id
    JOIN users u ON u.id = mp.user_id
    WHERE f.member_profile_id = ${memberProfileId} AND f.deleted_at IS NULL
    ORDER BY f.created_at DESC, f.id DESC
    LIMIT ${MEMBER_DASHBOARD_FAVORITE_LIMIT}
  `);
  return rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.createdAt),
    repairRecordId: row.repairRecordId,
    record: {
      // toFavoriteView 只需要 Date；转成 UTC 零点避免时区写回偏移。
      repairDate: row.repairDate ? new Date(`${row.repairDate}T00:00:00.000Z`) : null,
      content: row.content,
      remark: row.remark,
      isDifficult: Boolean(row.isDifficult),
      isTypical: Boolean(row.isTypical),
      category: row.categoryName === null ? null : { name: row.categoryName },
      memberProfile: {
        id: row.memberId,
        nickname: row.memberNickname,
        realName: row.memberRealName,
        user: { displayName: row.memberDisplayName },
      },
    },
  }));
}

export async function isFavorited(
  memberProfileId: string,
  repairRecordId: string,
): Promise<boolean> {
  const row = await getDb().repairFavorite.findFirst({
    where: { memberProfileId, repairRecordId, deletedAt: null },
    select: { id: true },
  });
  return Boolean(row);
}
