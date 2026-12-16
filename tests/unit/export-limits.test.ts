import assert from "node:assert/strict";
import test from "node:test";

import { repairExportService } from "../../src/features/admin/repair-export-service";
import { memberExportService } from "../../src/features/admin/member-export-service";
import { joinApplicationExportService } from "../../src/features/admin/join-application-export-service";
import { memberRepairStatsExportService } from "../../src/features/admin/member-stats-export-service";
import { repairActivityAttendanceExportService } from "../../src/features/admin/repair-activity-attendance-export-service";
import { assertExportRowLimit, exportRowLimit } from "../../src/lib/export-policy";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import type { getDb } from "../../src/lib/db/client";
import { EXPORT_MAX_ROWS, type AuthorizedActor } from "../../src/types/contracts";

test("CSV 保留 20000 行，Excel 5000 行；恰好上限允许，超出拒绝并提示 CSV", () => {
  for (const format of ["CSV", "XLSX"] as const) {
    const cap = exportRowLimit(format);
    assert.equal(cap, format === "CSV" ? 20000 : 5000);
    assert.doesNotThrow(() => assertExportRowLimit(cap, format));
    assert.throws(() => assertExportRowLimit(cap + 1, format), {
      code: "EXPORT_ROW_LIMIT_EXCEEDED",
      status: 409,
    });
  }
  assert.throws(() => assertExportRowLimit(5001, "XLSX"), /CSV/);
  // 仅支持 XLSX 的导出（活动出勤）不能引导用户改用 CSV。
  assert.throws(
    () => assertExportRowLimit(5001, "XLSX", { csvFallback: false }),
    (error: unknown) =>
      error instanceof Error && !/CSV/.test(error.message) && /缩小筛选范围/.test(error.message),
  );
  assert.doesNotThrow(() => assertExportRowLimit(5001, "CSV"));
});

test("三类导出在取数阶段使用格式上限，多取一行即拒绝，不构建附件或写成功审计", async () => {
  const runtime = globalThis as typeof globalThis & { __pcHospitalDb?: ReturnType<typeof getDb> };
  const previous = runtime.__pcHospitalDb;
  const actor: AuthorizedActor = {
    actorType: "USER",
    userId: "41000000-0000-4000-8000-000000000001",
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(["ADMIN"]),
    requestId: "req_410_limit",
  };
  try {
    for (const format of ["XLSX", "CSV"] as const) {
      let queries = 0;
      const cap = EXPORT_MAX_ROWS[format];
      const findMany = async ({ take }: { take: number }) => {
        queries++;
        assert.equal(take, cap + 1);
        return Array.from({ length: take }, () => ({ id: "test" }));
      };
      runtime.__pcHospitalDb = {
        repairRecord: { findMany },
        memberProfile: { findMany },
        $queryRaw: async (sql: { values: unknown[] }) => {
          queries++;
          assert.ok(sql.values.includes(cap + 1));
          return Array.from({ length: cap + 1 }, () => ({ id: "test" }));
        },
        $transaction: async () => assert.fail("超限不得写成功审计"),
      } as unknown as ReturnType<typeof getDb>;
      for (const service of [
        repairExportService,
        memberExportService,
        joinApplicationExportService,
      ]) {
        await assert.rejects(() => service.export({}, format, actor), {
          code: "EXPORT_ROW_LIMIT_EXCEEDED",
          status: 409,
        });
      }
      assert.equal(queries, 3);
    }
  } finally {
    runtime.__pcHospitalDb = previous;
  }
});

test("成员统计与活动出勤超限在取数阶段拒绝，不构建附件或写成功审计", async () => {
  const runtime = globalThis as typeof globalThis & { __pcHospitalDb?: ReturnType<typeof getDb> };
  const previous = runtime.__pcHospitalDb;
  const actor: AuthorizedActor = {
    actorType: "USER",
    userId: "41000000-0000-4000-8000-000000000002",
    userStatus: "ACTIVE",
    permissions: permissionsForRoles(["ADMIN"]),
    requestId: "req_410_limit_new",
  };
  const transaction = async () => assert.fail("超限不得写成功审计");
  try {
    // 成员统计：SQL 多取一行（maxRows + 1）即拒绝。
    let statsTake: unknown;
    runtime.__pcHospitalDb = {
      // 作为标签模板调用：第一个参数是模板片段数组，其余是插值。
      $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        statsTake = values.find((value) => typeof value === "number");
        return Array.from({ length: EXPORT_MAX_ROWS.XLSX + 1 }, () => ({}));
      },
      $transaction: transaction,
    } as unknown as ReturnType<typeof getDb>;
    await assert.rejects(() => memberRepairStatsExportService.export({}, "XLSX", actor), {
      code: "EXPORT_ROW_LIMIT_EXCEEDED",
      status: 409,
    });
    assert.equal(statsTake, EXPORT_MAX_ROWS.XLSX + 1);

    // 活动出勤：Sheet1 按成员去重后超过 5000 行即拒绝。
    const manyAttendances = Array.from({ length: EXPORT_MAX_ROWS.XLSX + 1 }, (_, index) => ({
      activityId: "a-1",
      memberProfileId: `m-${index}`,
      memberProfile: { realName: `成员${index}`, nickname: null },
    }));
    runtime.__pcHospitalDb = {
      repairActivity: {
        findMany: async () => [{ id: "a-1", title: "超限活动", activityAt: new Date() }],
      },
      repairActivityAttendance: {
        // 预检按成员去重计 Sheet1 行数：5001 名成员即拒绝，无需拉出勤明细。
        groupBy: async () => manyAttendances,
        findMany: async () => manyAttendances,
      },
      $transaction: transaction,
    } as unknown as ReturnType<typeof getDb>;
    await assert.rejects(
      () => repairActivityAttendanceExportService.export({ activityIds: ["a-1"] }, "XLSX", actor),
      (error: unknown) =>
        error instanceof Error && /缩小筛选范围/.test(error.message) && !/CSV/.test(error.message),
    );
  } finally {
    runtime.__pcHospitalDb = previous;
  }
});
