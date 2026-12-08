/**
 * M5 统计与排行的唯一聚合入口（任务书 §7）。
 *
 * 边界（**本文件的核心约束**）：
 * - 所有聚合、分组、排序与分页都在 GreatSQL 中完成；
 *   绝不调用 `listApprovedRepairsForAnalytics()` 把全量记录拉到 Node.js 再 `filter/reduce/sort`；
 * - 「有效维修记录」的定义**只有一处**：`approvedRepairWhere()`。
 *   原生 SQL 里的谓词由 `approvedRepairSql()` 从同一入口机械翻译而来，
 *   本文件不出现任何重复书写的 `APPROVED` / `deleted_at IS NULL` 字面量；
 * - 所有原生 SQL 均为参数化查询；`scope` / `metric` 只用于在白名单分支间二选一，
 *   任何用户输入都不会拼接进 SQL 文本；
 * - 数值一律显式转换，防止 `BIGINT` / `DECIMAL` 以字符串泄漏（见 `analytics-policy`）。
 *
 * 关于 `repair_date` 的类型（实测结论，勿凭直觉改）：
 * 它是 `DATE`（纯日历日，存的已是 `Asia/Shanghai` 自然日），不是时刻。
 *
 * - **原生 SQL**（本文件的榜单与趋势）：参数按完整时刻比较，M3 的
 *   `[startInclusive, endExclusive)` UTC 区间可以直接用，已被实测确认恰好等价于
 *   「上海自然月的首日到末日」；月度分桶因此直接取 `DATE_FORMAT(repair_date, '%Y-%m')`，
 *   **不加 8 小时偏移**。
 * - **Prisma 查询构造器**（`where` 里的 `repairDate`）：过滤值会被按 **UTC 日历日截断**，
 *   而区间两端是「上海某日 00:00」（UTC 上前一天 16:00）→ 整个区间被向前挪一天：
 *   上月末算进本月、本月末被漏掉。走查询构造器的地方必须先用
 *   `toDateOnlyBounds()` 换成日期边界，否则摘要与榜单会给出两个不同的答案。
 */

import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db/client";
import { toDateOnlyBounds, type UtcRange } from "@/lib/academic-term";
import {
  approvedRepairSql,
  approvedRepairWhere,
  listMemberRepairSummary,
} from "@/features/repairs/repair-query-service";
import type { RankingMetric } from "@/types/contracts";
import { RANKABLE_MEMBER_STATUS } from "./analytics-policy";

/**
 * 原生 SQL 的正式谓词片段由 repairs 域的 `approvedRepairSql()` 提供
 * （从 `approvedRepairWhere()` 机械翻译，带键集合断言）。
 * 这里保留导出以兼容既有调用方（成员列表统计、单元测试）。
 */
export { approvedRepairSql };

/** 只有 `ACTIVE` 且未软删除的成员档案进入当前榜单。 */
function rankableMemberSql(alias = "mp"): Prisma.Sql {
  return Prisma.sql`${Prisma.raw(`${alias}.status`)} = ${RANKABLE_MEMBER_STATUS} AND ${Prisma.raw(
    `${alias}.deleted_at`,
  )} IS NULL`;
}

/** 日期范围 → 参数化 SQL 条件；`null` 表示 `ALL_TIME`，不附加日期条件。 */
function rangeSql(range: UtcRange | null, alias = "rr"): Prisma.Sql {
  if (!range) return Prisma.empty;
  const column = Prisma.raw(`${alias}.repair_date`);
  return Prisma.sql`AND ${column} >= ${range.startInclusive} AND ${column} < ${range.endExclusive}`;
}

/* ------------------------------------------------------------------ 个人摘要 */

/**
 * 个人四项正式指标。
 *
 * **直接委托 M2 已冻结的 `listMemberRepairSummary()`**，而不是在这里重写一遍
 * count/aggregate：那四个指标的「时长缺省按 0」等语义已经在 M2/M3 定稿并有测试，
 * 重写一遍只会制造第二个真相来源。
 * M5 的贡献是把它的 `source` 标注为 `M5_ANALYTICS`，因为对外契约已改由
 * Analytics Service 提供。
 */
export async function getMemberSummary(
  memberProfileId: string,
  options: { monthRange: UtcRange; yearRange: UtcRange },
) {
  const summary = await listMemberRepairSummary(memberProfileId, options);
  return { ...summary, source: "M5_ANALYTICS" as const };
}

/** 官网总量按维修记录聚合，不能累加成员贡献（多人参与会重复计数）。 */
export async function getPublicRepairSummary(detailEnabled: boolean, yearRange: UtcRange) {
  const db = getDb();
  const [total, year, duration] = await Promise.all([
    db.repairRecord.count({ where: approvedRepairWhere() }),
    detailEnabled
      ? db.repairRecord.count({
          where: approvedRepairWhere({ repairDate: toDateOnlyBounds(yearRange) }),
        })
      : Promise.resolve(0),
    detailEnabled
      ? db.repairRecord.aggregate({
          where: approvedRepairWhere(),
          _sum: { durationMinutes: true },
        })
      : Promise.resolve(null),
  ]);
  return {
    totalApprovedCount: total,
    ...(detailEnabled
      ? {
          details: {
            yearApprovedCount: year,
            totalApprovedDurationMinutes: duration?._sum.durationMinutes ?? 0,
          },
        }
      : {}),
  };
}

/* -------------------------------------------------------------- 分类分布 */

export type CategoryAggregateRow = {
  categoryId: string | null;
  categoryName: string | null;
  approvedCount: unknown;
  durationMinutes: unknown;
};

/**
 * 按 `categoryId` 在数据库内聚合（按**参与关系**统计：
 * 一条记录对每名参与者各计一次，时长取记录上的同一值）。
 *
 * 分类名称单独查一次，且**不过滤 `deleted_at`**：分类停用后历史记录仍需
 * 显示其历史名称（任务书 §14），统计不得因停用而改名或消失。
 */
export async function aggregateCategoryDistribution(
  memberProfileId: string,
  range: UtcRange | null,
): Promise<CategoryAggregateRow[]> {
  const db = getDb();
  // 参与行对 (record, member) 唯一，COUNT(*) 即「该成员参与的记录数」，不会重复计数。
  const grouped = await db.$queryRaw<CategoryAggregateRow[]>`
    SELECT rr.category_id AS categoryId,
           COUNT(*) AS approvedCount,
           COALESCE(SUM(rr.duration_minutes), 0) AS durationMinutes
    FROM repair_record_participants p
    JOIN repair_records rr ON rr.id = p.repair_record_id
    WHERE p.member_profile_id = ${memberProfileId}
      AND ${approvedRepairSql("rr")}
      ${rangeSql(range, "rr")}
    GROUP BY rr.category_id
  `;

  const categoryIds = grouped
    .map((row) => row.categoryId)
    .filter((id): id is string => id !== null);
  const names = categoryIds.length
    ? await db.repairCategory.findMany({
        where: { id: { in: categoryIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = new Map(names.map((row) => [row.id, row.name]));

  return grouped.map((row) => ({
    categoryId: row.categoryId,
    categoryName: row.categoryId ? (nameById.get(row.categoryId) ?? null) : null,
    approvedCount: row.approvedCount,
    durationMinutes: row.durationMinutes,
  }));
}

/* -------------------------------------------------------------- 月度趋势 */

export type MonthlyAggregateRow = {
  month: string;
  approvedCount: unknown;
  durationMinutes: unknown;
};

/**
 * 指定区间内按上海自然月聚合（按**参与关系**：一条记录对每名参与者各计一次）。
 *
 * `repair_date` 本身已是上海日历日，故**直接取 `%Y-%m`**，不做时区平移。
 */
export async function aggregateMonthlyTrend(
  memberProfileId: string,
  range: UtcRange,
): Promise<MonthlyAggregateRow[]> {
  return getDb().$queryRaw<MonthlyAggregateRow[]>`
    SELECT DATE_FORMAT(rr.repair_date, '%Y-%m') AS month,
           COUNT(*) AS approvedCount,
           COALESCE(SUM(rr.duration_minutes), 0) AS durationMinutes
    FROM repair_record_participants p
    JOIN repair_records rr ON rr.id = p.repair_record_id
    WHERE p.member_profile_id = ${memberProfileId}
      AND ${approvedRepairSql("rr")}
      ${rangeSql(range, "rr")}
    GROUP BY month
    ORDER BY month ASC
  `;
}

/* -------------------------------------------------------------- 排行榜 */

export type RankingAggregateRow = {
  memberProfileId: string;
  approvedCount: unknown;
  durationMinutes: unknown;
  rankingPosition: unknown;
};

export type RankingMemberRow = {
  id: string;
  nickname: string | null;
  realName: string | null;
  avatarUrl: string | null;
  displayName: string | null;
};

/** 主指标表达式与展示用次级排序键。**只按白名单分支选取，不接受用户输入拼接。** */
function metricSql(metric: RankingMetric): {
  primary: Prisma.Sql;
  pageTieBreak: Prisma.Sql;
} {
  switch (metric) {
    case "REPAIR_COUNT":
      return {
        primary: Prisma.sql`COUNT(*)`,
        pageTieBreak: Prisma.sql`t.durationMinutes DESC, t.memberProfileId ASC`,
      };
    case "DURATION_MINUTES":
      return {
        primary: Prisma.sql`COALESCE(SUM(rr.duration_minutes), 0)`,
        pageTieBreak: Prisma.sql`t.approvedCount DESC, t.memberProfileId ASC`,
      };
  }
}

/**
 * 聚合子查询：每个成员一行，含竞赛名次（`RANK()` 主指标相同则同名次、后续跳号）。
 *
 *  按**参与关系**聚合：`repair_record_participants` 对 (record, member) 唯一，
 * 一条记录对每名参与者各计一次（次数 +1、时长取记录上的同一值），不会因多参与重复放大。
 *
 * ⚠️ **不要在这里按成员过滤**：`RANK()` 必须建立在**全体有效成员**的集合之上。
 * 一旦把 `member_profile_id = ?` 下推进子查询，窗口函数就只剩一行可排，
 * 名次会恒定返回 1 —— 这正是「我的排名」曾经出错的根因。
 */
function rankedBaseSql(metric: RankingMetric, range: UtcRange | null): Prisma.Sql {
  const { primary } = metricSql(metric);
  return Prisma.sql`
    SELECT p.member_profile_id AS memberProfileId,
           COUNT(*) AS approvedCount,
           COALESCE(SUM(rr.duration_minutes), 0) AS durationMinutes,
           RANK() OVER (ORDER BY ${primary} DESC) AS rankingPosition
    FROM repair_records rr
    JOIN repair_record_participants p ON p.repair_record_id = rr.id
    JOIN member_profiles mp ON mp.id = p.member_profile_id
    WHERE ${approvedRepairSql("rr")}
      AND ${rankableMemberSql("mp")}
      ${rangeSql(range, "rr")}
    GROUP BY p.member_profile_id
  `;
}

/**
 * 榜单分页。
 *
 * 名次由窗口函数在数据库内算出，分页用 `LIMIT/OFFSET` 下推到数据库；
 * 外层再按「名次 → 次级指标 → memberProfileId」排序，保证同数据下顺序稳定。
 */
export async function listRankingPage(
  metric: RankingMetric,
  range: UtcRange | null,
  skip: number,
  take: number,
): Promise<RankingAggregateRow[]> {
  const { pageTieBreak } = metricSql(metric);
  return getDb().$queryRaw<RankingAggregateRow[]>`
    SELECT t.memberProfileId, t.approvedCount, t.durationMinutes, t.rankingPosition
    FROM (${rankedBaseSql(metric, range)}) t
    ORDER BY t.rankingPosition ASC, ${pageTieBreak}
    LIMIT ${take} OFFSET ${skip}
  `;
}

/** 入榜成员总数（零记录成员不入榜，因此就是分组后的组数）。 */
export async function countRankedMembers(range: UtcRange | null): Promise<number> {
  const rows = await getDb().$queryRaw<Array<{ total: unknown }>>`
    SELECT COUNT(*) AS total FROM (${rankedBaseSql("REPAIR_COUNT", range)}) t
  `;
  const total = rows[0]?.total;
  return typeof total === "bigint" ? Number(total) : Number(total ?? 0);
}

/**
 * 当前成员在指定范围内的聚合值与名次。
 * 返回 `null` 表示该成员在本范围**零条有效记录** ⇒ 不进榜。
 *
 * 名次取自与分页查询**完全相同**的排名子查询（在外层按成员过滤），
 * 因此「我的排名」与榜单里那一行永远一致，且不受分页影响。
 */
export async function getMemberRankingRow(
  metric: RankingMetric,
  range: UtcRange | null,
  memberProfileId: string,
): Promise<RankingAggregateRow | null> {
  const rows = await getDb().$queryRaw<RankingAggregateRow[]>`
    SELECT t.memberProfileId, t.approvedCount, t.durationMinutes, t.rankingPosition
    FROM (${rankedBaseSql(metric, range)}) t
    WHERE t.memberProfileId = ${memberProfileId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

/** 批次取回展示所需的最小成员字段（**不含 QQ / 手机号 / 学号 / 班级 / userId**）。 */
export async function listRankingMemberInfo(
  memberProfileIds: readonly string[],
): Promise<RankingMemberRow[]> {
  if (memberProfileIds.length === 0) return [];
  const rows = await getDb().memberProfile.findMany({
    where: { id: { in: [...memberProfileIds] } },
    select: {
      id: true,
      nickname: true,
      realName: true,
      avatarUrl: true,
      user: { select: { displayName: true } },
    },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    nickname: row.nickname,
    realName: row.realName,
    avatarUrl: row.avatarUrl,
    displayName: row.user?.displayName ?? null,
  }));
}
