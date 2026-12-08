import {
  checkedFilters,
  dateFilter,
  textFilter,
  numberFilter,
  enumFilter,
} from "@/lib/table/filter-value";
import { checkedGroup, groupSummary } from "@/lib/table/group-summary";
import { REPAIR_FILTERABLE, TABLE_GROUPS } from "@/features/admin/table-fields";
import { RepairStatus, RepairResult } from "@/types/contracts";
import { Prisma } from "@/generated/prisma/client";
import { AppError } from "@/lib/api/errors";
import { paginationMeta } from "@/lib/api/pagination";
import { shanghaiDayToDateOnly, toDateOnlyBounds, type UtcRange } from "@/lib/academic-term";
import { requirePermission } from "@/lib/auth/permissions";
import { getDb } from "@/lib/db/client";
import { assertCanReadRepair } from "./repair-policy";
import { repairListInclude, repairRepository } from "./repair-repository";
import { repairOrderBy } from "./repair-sort";
import { toRepairDetail, toRepairView } from "./repair-view";
import { isFavorited } from "@/features/community/favorite-service";
import type {
  AuthorizedActor,
  MemberRecentActivity,
  MemberRecentRepair,
  MemberRepairSummary,
  MemberWorkQueue,
  MetricValue,
  RepairListInput,
  RepairMemberOption,
  RepairQueryServiceContract,
} from "@/types/contracts";

export const repairQueryService: RepairQueryServiceContract = {
  async list(input, actor) {
    requirePermission(actor, "repair:read");
    if (input.groupBy) requirePermission(actor, "repair:review");
    // 只有成员视角才需要「我自己是谁」——`listWhere` 会按 `repair:review` 决定可见范围。
    // 纯管理员账号（有 ADMIN 角色但没有成员档案）必须能进管理端列表，
    // 否则 `GET /api/v1/admin/repairs` 会对它永久返回 403 MEMBER_REQUIRED。
    if (!actor.permissions.includes("repair:review")) {
      await repairRepository.activeMemberForUser(actor.userId);
    }
    const where = listWhere(input, actor);
    const group = checkedGroup(input.groupBy, TABLE_GROUPS.repairs);
    const [total, rows, summary] = await Promise.all([
      getDb().repairRecord.count({ where }),
      getDb().repairRecord.findMany({
        where,
        // 列表 DTO 不返回审核记录 / 时间线，只读取列表需要的关联。
        include: repairListInclude,
        // 用户点过表头就按用户的选择排（白名单与映射见 `repair-sort.ts`），否则按
        // 维修日期倒序；两条路径都由 `repairOrderBy` 补 `id` 兜底 ——
        // 主排序键重复时没有确定名次，`skip` / `take` 的分页就会重复或漏行。
        orderBy: repairOrderBy(input.sort),
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      group
        ? getDb()
            .repairRecord.groupBy({
              by: [group as "status" | "result"],
              where,
              _count: { _all: true },
            })
            .then((rows) =>
              groupSummary(
                group,
                rows.map((row) => ({
                  value: group === "status" ? row.status : row.result,
                  count: row._count._all,
                })),
              ),
            )
        : undefined,
    ]);
    // ❗ 管理端列表（`/admin/repairs` 走同一入口）必须对 `repair:review` 下发完整机主电话：
    // 管理弹窗编辑表单以列表行数据为 `defaultValue`，列表不下发就会在保存其它字段时把号码清空。
    return {
      items: rows.map((row) =>
        toRepairView(row, { canViewOwnerPhone: actor.permissions.includes("repair:review") }),
      ),
      summary,
      pagination: paginationMeta(input, total),
    };
  },
  async count(input, actor) {
    // 与 list 完全相同的权限与可见范围判定，只把 `findMany` 换成一次 COUNT。
    requirePermission(actor, "repair:read");
    if (input.groupBy) requirePermission(actor, "repair:review");
    if (!actor.permissions.includes("repair:review")) {
      await repairRepository.activeMemberForUser(actor.userId);
    }
    return getDb().repairRecord.count({ where: listWhere(input, actor) });
  },
  async getById(recordId, actor) {
    const record = await repairRepository.getById(recordId);
    assertCanReadRepair(actor, record);
    let favorited = false;
    if (actor.userId) {
      const member = await getDb().memberProfile.findFirst({
        where: { userId: actor.userId, status: "ACTIVE", deletedAt: null },
        select: { id: true },
      });
      if (member) favorited = await isFavorited(member.id, recordId);
    }
    return toRepairDetail(record, actor, { isFavorited: favorited });
  },
};

/**
 * 正式维修记录的唯一查询谓词。
 *
 * M2 分析入口与 M3 成员摘要都必须从这里组合附加条件，禁止各自重复
 * `APPROVED AND deletedAt IS NULL`，避免 M5 接入前出现统计口径漂移。
 */
export function approvedRepairWhere(
  scope: Omit<Prisma.RepairRecordWhereInput, "status" | "deletedAt"> = {},
): Prisma.RepairRecordWhereInput {
  return { ...scope, status: "APPROVED", deletedAt: null };
}

/**
 * `approvedRepairWhere()` 在无附加条件时必须**恰好**产出这些键。
 *
 * 断言「键集合完全一致」而不是逐个检查已知字段：否则将来有人给正式谓词新增
 * 第三个条件（例如排除某类记录），原生 SQL 会**静默忽略**它 —— 界面上的数字与
 * 数据库里的口径就悄悄分叉了，而且没有任何报错。
 * 这里宁可让翻译层当场抛错，迫使改动方同时更新 SQL。
 */
const EXPECTED_PREDICATE_KEYS = ["deletedAt", "status"] as const;

/**
 * 把唯一正式谓词翻译成参数化 SQL 片段（`approvedRepairWhere()` 的原生 SQL 出口）。
 *
 * MySQL 的窗口函数、`DATE_FORMAT` 与条件聚合无法用 Prisma 查询构造器表达，
 * 必须走 `$queryRaw`；但**取值仍来自 `approvedRepairWhere()` 这一唯一入口**，
 * 本函数自身不重复书写 `APPROVED` / `deleted_at IS NULL` 字面量。
 * 同时它是一道断言：谓词的键集合或取值语义一旦与假设不符就立刻抛错。
 */
export function approvedRepairSql(alias = "rr"): Prisma.Sql {
  const predicate = approvedRepairWhere();

  const keys = Object.keys(predicate).sort();
  if (keys.join(",") !== [...EXPECTED_PREDICATE_KEYS].join(",")) {
    throw new AppError(
      "INTERNAL_ERROR",
      `正式谓词的条件集合已变化（${keys.join(", ")}），原生 SQL 尚未同步`,
    );
  }
  if (typeof predicate.status !== "string") {
    throw new AppError("INTERNAL_ERROR", "正式谓词的状态条件不是字面量");
  }
  if (predicate.deletedAt !== null) {
    throw new AppError("INTERNAL_ERROR", "正式谓词的删除条件不是 IS NULL");
  }
  // status 走参数绑定；别名与本文件其余 SQL 一样是受控字面量。
  return Prisma.sql`${Prisma.raw(`${alias}.status`)} = ${predicate.status} AND ${Prisma.raw(
    `${alias}.deleted_at`,
  )} IS NULL`;
}

/** 原生聚合结果里的 COUNT / SUM 可能是 BIGINT 或 DECIMAL，统一转成 number。 */
function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function listApprovedRepairsForAnalytics(input: { from?: Date; to?: Date } = {}) {
  return getDb().repairRecord.findMany({
    where: approvedRepairWhere({ repairDate: { gte: input.from, lte: input.to } }),
    select: {
      id: true,
      memberProfileId: true,
      repairDate: true,
      durationMinutes: true,
      categoryId: true,
      isDifficult: true,
      isTypical: true,
    },
    orderBy: [{ repairDate: "desc" }, { id: "desc" }],
  });
}

export async function listRepairMemberOptions(
  actor: AuthorizedActor,
): Promise<RepairMemberOption[]> {
  requirePermission(actor, "repair:read");
  await repairRepository.activeMemberForUser(actor.userId);
  const rows = await getDb().memberProfile.findMany({
    where: { status: "ACTIVE", deletedAt: null },
    select: { id: true, realName: true, nickname: true, user: { select: { displayName: true } } },
    orderBy: [{ realName: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.nickname || row.realName || row.user.displayName || "成员",
    realName: row.realName,
    nickname: row.nickname,
  }));
}

// ---------------------------------------------------------------------------
// M3 成员维修摘要（任务书 §7）
//
// 这里**不重写**「有效维修记录」的定义：统一复用上面已冻结的
// `APPROVED AND deletedAt IS NULL` 语义，只在其上追加 `memberProfileId` 归属过滤。
// ---------------------------------------------------------------------------

/**
 * 成员维修摘要。`yearRange` 缺省只出现在直接调用（页面路径都会传入固定的学年区间），
 * 此时 `yearApprovedCount` 返回 `{ value: null, status: "UNAVAILABLE" }`，**绝不回退为 0**。
 *
 * 四个指标合并为**一条条件聚合**：同一个正式谓词 + 同一个参与关系子查询，
 * 用 `SUM(CASE WHEN ...)` 分别统计本月 / 本学年，避免四次扫描同一批记录。
 * 日期区间先经 `toDateOnlyBounds()` 换成 `DATE` 列边界，与 Prisma 查询构造器口径一致。
 */
export async function listMemberRepairSummary(
  memberProfileId: string,
  options: { monthRange?: UtcRange; yearRange?: UtcRange } = {},
): Promise<MemberRepairSummary> {
  const generatedAt = new Date().toISOString();
  const month = options.monthRange ? toDateOnlyBounds(options.monthRange) : null;
  const year = options.yearRange ? toDateOnlyBounds(options.yearRange) : null;
  const monthCount = month
    ? Prisma.sql`COALESCE(SUM(CASE WHEN rr.repair_date >= ${month.gte} AND rr.repair_date < ${month.lt} THEN 1 ELSE 0 END), 0)`
    : Prisma.sql`0`;
  const yearCount = year
    ? Prisma.sql`COALESCE(SUM(CASE WHEN rr.repair_date >= ${year.gte} AND rr.repair_date < ${year.lt} THEN 1 ELSE 0 END), 0)`
    : Prisma.sql`NULL`;

  const [row] = await getDb().$queryRaw<MemberSummaryRow[]>(Prisma.sql`
    SELECT COUNT(*) AS total,
           ${monthCount} AS monthApprovedCount,
           ${yearCount} AS yearApprovedCount,
           COALESCE(SUM(rr.duration_minutes), 0) AS totalDuration
    FROM repair_records rr
    WHERE ${approvedRepairSql("rr")}
      AND EXISTS (
        SELECT 1 FROM repair_record_participants p
        WHERE p.repair_record_id = rr.id AND p.member_profile_id = ${memberProfileId}
      )
  `);

  const yearApprovedCount = row?.yearApprovedCount;
  return {
    totalApprovedCount: available(toNumber(row?.total)),
    yearApprovedCount:
      yearApprovedCount === null || yearApprovedCount === undefined
        ? { value: null, status: "UNAVAILABLE" }
        : available(toNumber(yearApprovedCount)),
    monthApprovedCount: available(toNumber(row?.monthApprovedCount)),
    // 时长为空表示该成员尚无已通过记录；有记录但时长为空则合计为 0 分钟（真实值）。
    totalApprovedDurationMinutes: available(toNumber(row?.totalDuration)),
    source: "M2_APPROVED_REPAIRS",
    generatedAt,
  };
}

type MemberSummaryRow = {
  total: unknown;
  monthApprovedCount: unknown;
  yearApprovedCount: unknown;
  totalDuration: unknown;
};

/**
 * 成员最近**已通过**维修记录（个人主页与内部主页使用）。
 * 只返回最小字段集，不带照片二进制、审核备注或内部时间线。
 * 分类名用一次 JOIN 取回，避免 `include` 被拆成第二条 SQL。
 */
export async function listMemberRecentRepairs(
  memberProfileId: string,
  limit: number,
): Promise<MemberRecentRepair[]> {
  const rows = await getDb().$queryRaw<MemberRecentRepairRow[]>(Prisma.sql`
    SELECT rr.id,
           DATE_FORMAT(rr.repair_date, '%Y-%m-%d') AS repairDate,
           rr.duration_minutes AS durationMinutes,
           rr.result, rr.content, rr.remark,
           rr.updated_at AS updatedAt,
           c.name AS categoryName
    FROM repair_records rr
    LEFT JOIN repair_categories c ON c.id = rr.category_id
    WHERE ${approvedRepairSql("rr")}
      AND EXISTS (
        SELECT 1 FROM repair_record_participants p
        WHERE p.repair_record_id = rr.id AND p.member_profile_id = ${memberProfileId}
      )
    ORDER BY rr.repair_date DESC, rr.updated_at DESC, rr.id DESC
    LIMIT ${limit}
  `);
  return rows.map((row) => ({
    id: row.id,
    repairDate: row.repairDate ?? null,
    durationMinutes: row.durationMinutes,
    categoryName: row.categoryName ?? null,
    result: row.result,
    contentExcerpt: excerpt(row.remark, row.content),
    updatedAt: new Date(row.updatedAt).toISOString(),
  }));
}

type MemberRecentRepairRow = {
  id: string;
  repairDate: string | null;
  durationMinutes: number | null;
  result: string | null;
  content: string | null;
  remark: string | null;
  updatedAt: string | Date;
  categoryName: string | null;
};

/**
 * 成员工作队列与最近操作。可包含未通过记录，因此与 `listMemberRecentRepairs` 区分开，
 * 返回条目带显式 `status`，禁止冒充「已通过维修」。
 *
 * 口径：仍按**创建人**（`memberProfileId`）—— 草稿/待审/退回都是
 * 「我要去处理的事」，只有创建人能编辑与提交；参与者不该在自己队列里看到别人的作业。
 */
export async function listMemberWorkQueue(memberProfileId: string): Promise<MemberWorkQueue> {
  // 三个计数合并为一条条件聚合：同一批「本人未删除记录」只扫描一次。
  const [row] = await getDb().$queryRaw<MemberWorkQueueRow[]>(Prisma.sql`
    SELECT COALESCE(SUM(status = ${"DRAFT"}), 0) AS draftCount,
           COALESCE(SUM(status = ${"PENDING"}), 0) AS pendingCount,
           COALESCE(SUM(status = ${"REJECTED"}), 0) AS rejectedCount
    FROM repair_records
    WHERE deleted_at IS NULL AND member_profile_id = ${memberProfileId}
  `);
  return {
    draftCount: toNumber(row?.draftCount),
    pendingCount: toNumber(row?.pendingCount),
    rejectedCount: toNumber(row?.rejectedCount),
  };
}

type MemberWorkQueueRow = {
  draftCount: unknown;
  pendingCount: unknown;
  rejectedCount: unknown;
};

/** 最近操作（口径：仍按创建人）——「我在弄的记录」的最新动态。 */
export async function listMemberRecentActivity(
  memberProfileId: string,
  limit: number,
): Promise<MemberRecentActivity[]> {
  const rows = await getDb().repairRecord.findMany({
    where: { deletedAt: null, memberProfileId },
    select: {
      id: true,
      status: true,
      repairDate: true,
      content: true,
      remark: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  return rows.map((row) => ({
    id: row.id,
    status: row.status as MemberRecentActivity["status"],
    repairDate: row.repairDate ? row.repairDate.toISOString().slice(0, 10) : null,
    contentExcerpt: excerpt(row.remark, row.content),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

function available(value: number): MetricValue {
  return { value, status: "AVAILABLE" };
}

/**
 * 摘要取值链：备注优先，老记录的 `content` 回退；
 * 两者皆空时占位「未填写备注」。压平换行、截断到 60 个码点，不泄露完整长文本。
 */
function excerpt(remark: string | null, content: string | null): string {
  const flat = (remark?.trim() || content || "").replace(/\s+/g, " ").trim();
  if (!flat) return "未填写备注";
  const chars = [...flat];
  return chars.length > 60 ? `${chars.slice(0, 60).join("")}…` : flat;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` → `DATE` 列可比较的 UTC 零点；日期不存在（如 2 月 30 日）时抛 400。 */
function requireDateOnly(value: string, label: string): Date {
  const parsed = shanghaiDayToDateOnly(value);
  if (!parsed) throw new AppError("VALIDATION_FAILED", `${label}无效`);
  return parsed;
}

/** 次日零点 = 「结束日包含全天」的排他上界。 */
function nextDay(day: Date): Date {
  return new Date(day.getTime() + DAY_MS);
}

/**
 * 维修列表的筛选谓词（含按 `repair:review` 分派的可见范围）。
 *
 * 导出复用它，保证「筛选后导出」与「界面看到的列表」是同一个结果集 ——
 * 各写一套筛选条件是导出功能最容易出的错。
 */
export function listWhere(
  input: RepairListInput,
  actor: { userId?: string; permissions: readonly string[] },
): Prisma.RepairRecordWhereInput {
  if (input.repairDateFrom && !/^\d{4}-\d{2}-\d{2}$/.test(input.repairDateFrom))
    throw new AppError("VALIDATION_FAILED", "起始日期无效");
  if (input.repairDateTo && !/^\d{4}-\d{2}-\d{2}$/.test(input.repairDateTo))
    throw new AppError("VALIDATION_FAILED", "结束日期无效");
  const visibility: Prisma.RepairRecordWhereInput = actor.permissions.includes("repair:review")
    ? {}
    : { OR: [{ memberProfile: { userId: actor.userId } }, { status: "APPROVED" }] };
  // 管理端默认不显示草稿：未显式选择状态时，「全部」= 非草稿；
  // 显式 status=DRAFT 仍可查看 / 导出草稿。成员视角不变（成员必须看到自己的草稿）。
  const status =
    !input.status &&
    !input.filters?.some(
      (rule) => rule.field === "status" && rule.op === "eq" && rule.value === "DRAFT",
    ) &&
    actor.permissions.includes("repair:review")
      ? ({ not: "DRAFT" } as const)
      : input.status;
  const query = input.query?.trim();
  // 案例库准入：并集条件必须经 AND 数组注入 —— 返回值已有顶层 `OR`
  // 承载关键词搜索，Prisma 同一对象内两个同名键后者覆盖前者，另开顶层 `OR`
  // 会把关键词搜索静默顶掉。单条记录维度过滤，双标记录天然只命中一次。
  const conditions: Prisma.RepairRecordWhereInput[] = [
    visibility,
    ...checkedFilters(input.filters, REPAIR_FILTERABLE).map(
      (rule): Prisma.RepairRecordWhereInput => {
        if (rule.field === "repairDate")
          return {
            repairDate:
              rule.op === "gte"
                ? { gte: requireDateOnly(rule.value, "维修日期") }
                : { lt: nextDay(requireDateOnly(rule.value, "维修日期")) },
          };
        if (rule.field === "memberName")
          return {
            participants: {
              some: {
                memberProfile: {
                  OR: [{ realName: textFilter(rule) }, { nickname: textFilter(rule) }],
                },
              },
            },
          };
        if (rule.field === "isDifficult" || rule.field === "isTypical") {
          if (rule.value !== "true" && rule.value !== "false")
            throw new AppError("VALIDATION_FAILED", "标记筛选无效");
          const value = rule.value === "true";
          return { [rule.field]: rule.op === "neq" ? !value : value };
        }
        if (rule.field === "categoryName") return { category: { name: textFilter(rule) } };
        return {
          [rule.field]:
            rule.field === "createdAt"
              ? dateFilter(rule)
              : rule.field === "status"
                ? enumFilter(rule, RepairStatus)
                : rule.field === "result"
                  ? enumFilter(rule, RepairResult)
                  : rule.field === "durationMinutes"
                    ? numberFilter(rule)
                    : textFilter(rule),
        };
      },
    ),
  ];
  if (input.flagged === "ANY") {
    conditions.push({ OR: [{ isTypical: true }, { isDifficult: true }] });
  }
  return {
    deletedAt: null,
    AND: conditions,
    // 「维修成员」筛选：按**参与过**匹配，不是只看创建人 ——
    // 管理端要能查出「某人参与过的全部记录」；创建人恒有参与行，旧口径被完全覆盖。
    participants: input.memberId ? { some: { memberProfileId: input.memberId } } : undefined,
    categoryId: input.categoryId,
    status,
    result: input.result,
    repairDate: {
      // DATE 列按 UTC 日历日比较，须使用日期边界。
      gte: input.repairDateFrom ? requireDateOnly(input.repairDateFrom, "起始日期") : undefined,
      lt: input.repairDateTo ? nextDay(requireDateOnly(input.repairDateTo, "结束日期")) : undefined,
    },
    isDifficult: input.isDifficult,
    isTypical: input.isTypical,
    OR: query
      ? [
          { content: { contains: query } },
          { remark: { contains: query } },
          // 机主姓名可搜；机主电话不参与搜索（隐私口径见任务书 3.3）。
          { ownerName: { contains: query } },
          // 成员名按**任一参与者**匹配；创建人恒有参与行，行为与旧口径兼容。
          {
            participants: {
              some: {
                memberProfile: {
                  OR: [{ realName: { contains: query } }, { nickname: { contains: query } }],
                },
              },
            },
          },
        ]
      : undefined,
  };
}
