import { sql } from "drizzle-orm";

import { entityLockKey } from "../../db/advisory-lock.util.js";
import { db, openLockConnection } from "../../db/client.js";
import {
  untilPurgedClearUpWindowMs,
  wideTableRepo,
} from "../../db/repositories/wide-table.repository.js";
import { environment } from "../../environment.js";
import { trgmIndexName } from "../../services/wide-table-reconciler.service.js";
import { createLogger } from "../../utils/logger.util.js";

const logger = createLogger({ module: "wide-table-search-index-sweep" });

/** The run summary — the BullMQ return value, kept on the completed job. */
export interface WideTableSearchIndexSweepSummary {
  tablesScanned: number;
  /** Missing indexes created. */
  built: number;
  /** INVALID indexes (a failed concurrent build) dropped and created again. */
  rebuilt: number;
  /** Indexes on retired columns dropped. */
  dropped: number;
  /** Table or column gone mid-sweep (an entity delete, a reconcile),
   *  counted once per index; for a clear-up, its table gone. */
  skipped: number;
  /** Columns left for the next run because a reconcile or a write held the
   *  entity's lock. */
  busy: number;
  /** Builds left for the next run because the budget was spent. */
  deferred: number;
  /** Anything else that failed; logged at warn, retried next run. */
  failed: number;
  /** #1470: entities whose rows of deleted records a previous release left
   *  were cleared. */
  cleared: number;
  durationMs: number;
}

/** Postgres errors meaning the table or column vanished under the sweep. */
const VANISHED_CODES = new Set(["42P01", "42703"]);
/** Postgres `undefined_table`. */
const UNDEFINED_TABLE = "42P01";

function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

/**
 * #1470: until the retention purge has removed every record deleted since
 * the release, remove each live entity's rows of deleted records a task on
 * the previous release left, so an entity nothing syncs, edits or reconciles
 * is cleared within the hour too. Past that, one read of the release time.
 * An entity whose lock is held is left for the next run, an entity whose
 * table is gone by its clear-up is skipped, and a failure is logged and
 * counted, never stopping the sweep.
 */
async function clearRowsLeftByPreviousRelease(
  summary: WideTableSearchIndexSweepSummary,
  entityIds: string[] | undefined
): Promise<void> {
  const windowMs = untilPurgedClearUpWindowMs();
  let entities: Array<{ id: string }>;
  try {
    if ((await wideTableRepo.clearUpReleaseTime(windowMs)) === null) return;
    const scope = entityIds
      ? sql`AND ce.id IN (${sql.join(
          entityIds.map((id) => sql`${id}`),
          sql`, `
        )})`
      : sql``;
    entities = (await db.execute(sql`
      SELECT ce.id
      FROM connector_entities ce
      WHERE ce.deleted IS NULL
        AND to_regclass(quote_ident('er__' || ce.id)) IS NOT NULL ${scope}
      ORDER BY ce.id
    `)) as unknown as Array<{ id: string }>;
  } catch (error) {
    summary.failed += 1;
    logger.warn(
      { event: "wide-table.clear-up-failed", error },
      "Clearing rows of deleted records failed; the next sweep retries"
    );
    return;
  }
  for (const { id } of entities) {
    try {
      const outcome = await wideTableRepo.clearRowsOfDeletedRecords(id, db, {
        windowMs,
        lock: "skip",
      });
      if (outcome === "cleared") summary.cleared += 1;
      else if (outcome === "no-table") summary.skipped += 1;
    } catch (error) {
      // Only a missing table means the entity went away under the clear-up;
      // a missing column is a fault, counted and logged.
      if (pgCode(error) === UNDEFINED_TABLE) {
        summary.skipped += 1;
        continue;
      }
      summary.failed += 1;
      logger.warn(
        {
          event: "wide-table.clear-up-failed",
          connectorEntityId: id,
          code: pgCode(error),
          error,
        },
        "Clearing rows of deleted records failed; the next sweep retries"
      );
    }
  }
}

/**
 * Converges wide-table trigram indexes (#649): one valid `_trgm` GIN index per
 * live text column, and none on a retired one.
 *
 * The reconciler builds a text column's index when it adds the column, inside
 * its transaction, while the table is empty. This sweep covers everything
 * that can't be done there: columns that predate #649 on populated tables,
 * an index a failed build left INVALID, and indexes on columns since retired
 * (the reconciler only marks `retired_at`; it never drops a column).
 *
 * Every build and drop is `CONCURRENTLY`, so a sync writing the table is never
 * blocked, which also means no statement here can run inside a transaction.
 * Statements run one at a time on one connection of the sweep's own, outside
 * the shared pool (#1429).
 *
 * Each statement runs under the entity's advisory lock (`withEntityLock`'s
 * key, taken session-scoped with `pg_try_advisory_lock`), and an entity whose
 * lock is held is left for the next run (`busy`). A concurrent build holds a
 * lock the reconciler's `ALTER TABLE` conflicts with. Without the advisory
 * lock a reconcile would queue behind a minutes-long build on a large table,
 * and every read of the table would queue behind the reconcile. With it, the
 * reconcile waits on the advisory lock before it touches the table, so reads
 * carry on. A build also waits for every older transaction, so starting one
 * while a reconcile's transaction is open would only stall both. `maxBuilds` caps builds plus rebuilds per run, so a large
 * backlog spreads over several hourly runs instead of holding the maintenance
 * worker's single slot. Idempotent: a second run over a converged table does
 * nothing.
 *
 * Each run first clears rows a previous release left
 * (`clearRowsLeftByPreviousRelease`, #1470).
 */
export const wideTableSearchIndexSweepProcessor = async (opts?: {
  /** Default `WIDE_TABLE_SEARCH_INDEX_SWEEP_MAX_BUILDS`. 0 builds nothing
   *  (drops of retired-column indexes still run). */
  maxBuilds?: number;
  /** Test seam: restrict the sweep to these entities. */
  entityIds?: string[];
}): Promise<WideTableSearchIndexSweepSummary> => {
  const started = Date.now();
  const maxBuilds =
    opts?.maxBuilds ?? environment.WIDE_TABLE_SEARCH_INDEX_SWEEP_MAX_BUILDS;
  const summary: WideTableSearchIndexSweepSummary = {
    tablesScanned: 0,
    built: 0,
    rebuilt: 0,
    dropped: 0,
    skipped: 0,
    deferred: 0,
    failed: 0,
    durationMs: 0,
    busy: 0,
    cleared: 0,
  };

  await clearRowsLeftByPreviousRelease(summary, opts?.entityIds);

  // Desired state: every registered text column of a live entity whose table
  // exists. The entity filter mirrors the reconciler's (a deleted entity's
  // table is on its way out through entity_data_delete).
  const scope = opts?.entityIds
    ? sql`AND wtc.connector_entity_id IN (${sql.join(
        opts.entityIds.map((id) => sql`${id}`),
        sql`, `
      )})`
    : sql``;
  const columns = (await db.execute(sql`
    SELECT wtc.connector_entity_id AS entity_id,
           wtc.column_name,
           wtc.retired_at IS NOT NULL AS retired,
           to_regclass(quote_ident('er__' || wtc.connector_entity_id))
             IS NOT NULL AS table_exists
    FROM wide_table_columns wtc
    JOIN connector_entities ce
      ON ce.id = wtc.connector_entity_id AND ce.deleted IS NULL
    WHERE wtc.pg_type = 'text' AND wtc.deleted IS NULL ${scope}
    ORDER BY wtc.connector_entity_id, wtc.column_name
  `)) as unknown as Array<{
    entity_id: string;
    column_name: string;
    retired: boolean;
    table_exists: boolean;
  }>;

  // Actual state: every trigram index on a wide table, by name.
  const existing = new Map(
    (
      (await db.execute(sql`
        SELECT c.relname AS name, x.indisvalid AS valid
        FROM pg_index x
        JOIN pg_class c ON c.oid = x.indexrelid
        WHERE c.relname LIKE 'er\\_\\_%\\_trgm'
      `)) as unknown as Array<{ name: string; valid: boolean }>
    ).map((r) => [r.name, r.valid])
  );

  summary.tablesScanned = new Set(columns.map((c) => c.entity_id)).size;
  let builds = 0;

  // #1429: a connection of its own, ended below, never one reserved from
  // the pool: a backend terminated mid-build would otherwise crash the API
  // on its unlock, or carry its 57P01 into the pool for a later request.
  const conn = openLockConnection();
  /** Runs `statement` holding the entity's lock; false when it's held. */
  const underEntityLock = async (
    entityId: string,
    statement: string
  ): Promise<boolean> => {
    const key = entityLockKey(entityId).toString();
    const rows = (await conn.unsafe(
      `SELECT pg_try_advisory_lock($1::bigint) AS locked`,
      [key]
    )) as unknown as Array<{ locked: boolean }>;
    if (rows[0]?.locked !== true) return false;
    try {
      await conn.unsafe(statement);
      return true;
    } finally {
      // Its own error never replaces the statement's (#1429): after a
      // terminated backend it fails on reconnect, and the dead session's
      // lock is already gone. Otherwise the lock ends with the session.
      await conn
        .unsafe(`SELECT pg_advisory_unlock($1::bigint)`, [key])
        .catch(() => undefined);
    }
  };

  try {
    for (const col of columns) {
      const table = `"er__${col.entity_id}"`;
      const name = trgmIndexName(col.entity_id, col.column_name);
      const quotedName = `"${name}"`;
      const state = existing.get(name);

      try {
        if (col.retired) {
          if (state === undefined) continue;
          const dropped = await underEntityLock(
            col.entity_id,
            `DROP INDEX CONCURRENTLY IF EXISTS ${quotedName}`
          );
          if (dropped) summary.dropped += 1;
          else summary.busy += 1;
          continue;
        }
        if (!col.table_exists) {
          summary.skipped += 1;
          continue;
        }
        if (state === true) continue;

        if (builds >= maxBuilds) {
          summary.deferred += 1;
          continue;
        }
        // Counted before the attempt so a failing build still spends budget;
        // handed back when the entity was busy and nothing ran.
        builds += 1;
        if (state === false) {
          const dropped = await underEntityLock(
            col.entity_id,
            `DROP INDEX CONCURRENTLY IF EXISTS ${quotedName}`
          );
          if (!dropped) {
            builds -= 1;
            summary.busy += 1;
            continue;
          }
        }
        const built = await underEntityLock(
          col.entity_id,
          `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${quotedName} ON ${table} ` +
            `USING GIN ("${col.column_name}" gin_trgm_ops)`
        );
        if (!built) {
          builds -= 1;
          summary.busy += 1;
          continue;
        }
        if (state === false) summary.rebuilt += 1;
        else summary.built += 1;
      } catch (error) {
        if (VANISHED_CODES.has(pgCode(error) ?? "")) {
          summary.skipped += 1;
          continue;
        }
        summary.failed += 1;
        logger.warn(
          {
            index: name,
            code: pgCode(error),
            error,
          },
          "Search index build failed; the next sweep retries it"
        );
      }
    }
  } finally {
    await conn.end({ timeout: 5 }).catch(() => undefined);
  }

  summary.durationMs = Date.now() - started;
  logger.info(summary, "Wide-table search-index sweep finished");
  return summary;
};
