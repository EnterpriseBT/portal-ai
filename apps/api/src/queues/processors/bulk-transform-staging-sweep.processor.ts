import { inArray, sql } from "drizzle-orm";

import { TERMINAL_JOB_STATUSES } from "@portalai/core/models";

import { db } from "../../db/client.js";
import { jobs } from "../../db/schema/index.js";
import { BULK_TRANSFORM_STAGING_SCHEMA } from "../../services/bulk-transform.service.js";
import { createLogger } from "../../utils/logger.util.js";

const logger = createLogger({ module: "bulk-transform-staging-sweep" });

/** The run summary: the BullMQ return value, kept on the completed job. */
export interface BulkTransformStagingSweepSummary {
  /** `bt_*` tables found in the staging schema. */
  scanned: number;
  /** Dropped because their job is terminal or gone. */
  dropped: number;
  /** A drop that failed; logged at warn, retried next run. */
  failed: number;
}

/** A staging table's name: `bt_` and the job id's 32 hex digits, then for a
 *  match or unmatched table (#1441) `_m<i>` or `_u<i>` and its pass. */
const STAGING_TABLE = /^bt_([0-9a-f]{32})(?:_[mu]\d+_[0-9a-f]{8})?$/;

/** The job id a staging table was named from (`stagingTableName`'s inverse
 *  for a UUID id); null for a name no job could have produced. */
function jobIdOf(table: string): string | null {
  const hex = STAGING_TABLE.exec(table)?.[1];
  if (!hex) return null;
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

/**
 * #1417: drops whole-source transform staging tables their job no longer
 * needs. The processor drops its own table however it ends, and the stranded
 * reaper drops a reaped job's; this covers what both miss, a process killed
 * mid-job whose row a cancel or a retry's failure then made terminal.
 *
 * A table whose job row is non-terminal is kept: that job may be computing or
 * writing from it. A table whose row is missing, or whose name isn't a job's,
 * has no reader and is dropped.
 */
export async function bulkTransformStagingSweepProcessor(): Promise<BulkTransformStagingSweepSummary> {
  const tables = (
    (await db.execute(
      sql`SELECT tablename::text AS name FROM pg_catalog.pg_tables
          WHERE schemaname = ${BULK_TRANSFORM_STAGING_SCHEMA}
            AND tablename LIKE 'bt\\_%'`
    )) as unknown as Array<{ name: string }>
  ).map((r) => r.name);

  const summary: BulkTransformStagingSweepSummary = {
    scanned: tables.length,
    dropped: 0,
    failed: 0,
  };
  if (tables.length === 0) return summary;

  const ids = tables.map(jobIdOf).filter((id): id is string => id !== null);
  const live = new Set(
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: jobs.id, status: jobs.status })
            .from(jobs)
            .where(inArray(jobs.id, ids))
        )
          .filter((j) => !TERMINAL_JOB_STATUSES.includes(j.status))
          .map((j) => j.id)
  );

  for (const table of tables) {
    const jobId = jobIdOf(table);
    if (jobId && live.has(jobId)) continue;
    // The name came from the catalog and matched `bt_<hex>` or is quoted
    // with its embedded quotes doubled, so it can't break out of the
    // identifier.
    const ident = `"${table.replace(/"/g, '""')}"`;
    try {
      await db.execute(
        sql.raw(
          `DROP TABLE IF EXISTS "${BULK_TRANSFORM_STAGING_SCHEMA}".${ident}`
        )
      );
      summary.dropped += 1;
    } catch (err) {
      summary.failed += 1;
      logger.warn({ table, err }, "Could not drop a staging table");
    }
  }

  logger.info({ ...summary }, "Bulk-transform staging sweep finished");
  return summary;
}
