import assert from "node:assert/strict";
import test from "node:test";

import { repairExportService } from "../../src/features/admin/repair-export-service";
import { memberExportService } from "../../src/features/admin/member-export-service";
import { joinApplicationExportService } from "../../src/features/admin/join-application-export-service";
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
