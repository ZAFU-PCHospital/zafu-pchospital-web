import "dotenv/config";

import { disconnectDb, getDb } from "../src/lib/db/client";
import { checkDatabaseBaseline, type DatabaseSessionInfo } from "../src/lib/db/health-check";

/**
 * 数据库健康检查（`pnpm db:health`）。
 *
 * 校验项（全部必须是**产品级**事实，不能只看「连得上」）：
 * 1. 数据库产品确实是 GreatSQL —— 通过 `version` + `version_comment` 双字段识别；
 * 2. 产品版本符合 `docs/database.md` 的固定基线（8.0.32-27）；
 * 3. 会话时区 UTC、默认字符集 utf8mb4、排序规则 utf8mb4_unicode_ci；
 * 4. 业务表引擎全部 InnoDB。
 *
 * 判定逻辑在 `src/lib/db/health-check.ts`，那里有单测覆盖；本文件只负责取数与输出。
 */

async function main(): Promise<void> {
  try {
    const rows = await getDb().$queryRaw<Array<DatabaseSessionInfo>>`
      SELECT DATABASE() AS databaseName,
             @@session.time_zone AS timeZone,
             @@character_set_database AS characterSet,
             @@collation_database AS collation,
             @@version AS version,
             @@version_comment AS versionComment
    `;
    const info = rows[0];
    if (!info) throw new Error("无法读取数据库会话信息");

    const verdict = checkDatabaseBaseline(info);
    if (!verdict.ok) throw new Error(verdict.reason);

    // 业务表引擎必须全部 InnoDB（迁移脚本已固定，这里防回归）。
    const nonInnoDb = await getDb().$queryRaw<Array<{ tableName: string; engine: string }>>`
      SELECT table_name AS tableName, engine
      FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' AND engine <> 'InnoDB'
    `;
    if (nonInnoDb.length > 0) {
      throw new Error(`发现非 InnoDB 业务表：${JSON.stringify(nonInnoDb)}`);
    }

    // 业务表数量（2026-12-08 丢库事故后加固）：空库也可能 SELECT 1 成功，
    // 因此把表数纳入输出并对明显偏少给 warning；27 是备份脚本闸门使用的最小表数基线。
    const tableRows = await getDb().$queryRaw<Array<{ tableCount: number | bigint }>>`
      SELECT COUNT(*) AS tableCount
      FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
    `;
    const tableCount = Number(tableRows[0]?.tableCount ?? 0);

    // 生产内存参数（issue #412）：只展示并提示明显越界，不作为失败条件——
    // 本地开发/测试使用默认参数是正常的，判定仍在部署文档与压测里。
    const tuning = await getDb().$queryRaw<
      Array<{
        performanceSchema: number | bigint;
        maxConnections: number | bigint;
        bufferPoolBytes: number | bigint;
        logBufferBytes: number | bigint;
        threadCacheSize: number | bigint;
      }>
    >`
      SELECT @@performance_schema      AS performanceSchema,
             @@max_connections         AS maxConnections,
             @@innodb_buffer_pool_size AS bufferPoolBytes,
             @@innodb_log_buffer_size  AS logBufferBytes,
             @@thread_cache_size       AS threadCacheSize
    `;
    const tuningRow = tuning[0];
    if (!tuningRow) throw new Error("无法读取数据库内存参数");
    const memory = {
      performanceSchema: Boolean(Number(tuningRow.performanceSchema)),
      maxConnections: Number(tuningRow.maxConnections),
      innodbBufferPoolMb: Math.round(Number(tuningRow.bufferPoolBytes) / 1024 / 1024),
      innodbLogBufferMb: Math.round(Number(tuningRow.logBufferBytes) / 1024 / 1024),
      threadCacheSize: Number(tuningRow.threadCacheSize),
    };
    const warnings: string[] = [];
    if (memory.maxConnections > 200) {
      warnings.push(
        `max_connections=${memory.maxConnections} 对 1.6GB 单机偏大；生产建议 ≤64（见 docs/database.md）`,
      );
    }
    if (memory.innodbBufferPoolMb > 512) {
      warnings.push(
        `innodb_buffer_pool_size=${memory.innodbBufferPoolMb}MB 对 1.6GB 单机偏大；生产建议 ≤128MB（见 docs/database.md）`,
      );
    }
    if (tableCount < 27) {
      warnings.push(
        `业务表只有 ${tableCount} 张（基线 ≥27）；空库/SELECT 1 成功不代表数据在，检查卷挂载与迁移（见 docs/database.md）`,
      );
    }

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        product: "GreatSQL",
        version: info.version,
        versionComment: info.versionComment,
        databaseName: info.databaseName,
        timeZone: info.timeZone,
        characterSet: info.characterSet,
        collation: info.collation,
        tableCount,
        memory,
        warnings,
      })}\n`,
    );
  } finally {
    await disconnectDb();
  }
}

void main();
