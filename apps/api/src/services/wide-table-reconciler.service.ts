/**
 * Wide-table reconciler service.
 *
 * The single code path that emits DDL against the dynamic
 * `er__<connector_entity_id>` tables. Driven by `field_mappings` +
 * `column_definitions` (source of truth) and the
 * `wide_table_columns` metadata catalog (record of what's been
 * applied).
 *
 * Public surface:
 *   - `ensureTable(entityId, client?)`         — create the empty
 *                                                 wide table if absent
 *   - `reconcileEntity(entityId, client?)`     — diff + apply for one entity
 *   - `reconcileAll()`                         — boot drift check
 *   - `dropTable(entityId, client?)`           — drop the table + its
 *                                                 catalog rows (delete paths)
 *
 * Reconcile detects and refuses type changes; retired columns are NOT
 * physically dropped (`retired_at` is set, the Postgres column stays
 * on disk).
 */

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import { PG_IDENTIFIER_MAX_BYTES } from "@portalai/core/contracts";

import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import { SystemUtilities } from "../utils/system.util.js";
import { withEntityLock } from "../db/advisory-lock.util.js";
import { db } from "../db/client.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import {
  wideTableColumnsRepo,
  type WideTableColumnsRepository,
} from "../db/repositories/wide-table-columns.repository.js";
import {
  fieldMappingsRepo,
  type FieldMappingsRepository,
} from "../db/repositories/field-mappings.repository.js";
import {
  columnDefinitionsRepo,
  type ColumnDefinitionsRepository,
} from "../db/repositories/column-definitions.repository.js";
import {
  connectorEntitiesRepo,
  type ConnectorEntitiesRepository,
} from "../db/repositories/connector-entities.repository.js";
import {
  wideTableStatementCache,
  type WideTableStatementCache,
} from "./wide-table-statement.cache.js";
import {
  wideTableRepo,
  type WideTableRepository,
} from "../db/repositories/wide-table.repository.js";
import type { ColumnDataType } from "@portalai/core/models";

const logger = createLogger({ module: "wide-table-reconciler" });

// ── Type mapping ─────────────────────────────────────────────────────

/** Map a `column_definitions.type` to the Postgres column type used in `er__<id>`. */
export function pgTypeForColumnDefinitionType(type: ColumnDataType): string {
  switch (type) {
    case "string":
    case "enum":
    case "reference":
      return "text";
    case "number":
      return "numeric";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "datetime":
      return "timestamptz";
    case "reference-array":
      return "text[]";
    case "array":
    case "json":
      return "jsonb";
    case "geometry":
      // #316: typed + SRID-constrained. `Geometry` (not `Polygon`) because one
      // column may hold mixed polygon/point/line features; the SRID constraint
      // is what makes the GiST index and ST_* calls correct. The reconciler
      // also creates a GiST index for these columns (slice 3).
      return "geometry(Geometry, 4326)";
    default: {
      const _exhaustive: never = type;
      void _exhaustive;
      return "text";
    }
  }
}

// ── Sanitiser ────────────────────────────────────────────────────────

/**
 * Convert `normalized_key` into a safe Postgres column name.
 *
 * Rules:
 *   - lowercase
 *   - non-alphanumeric → `_`
 *   - strip any leading `c_` prefixes the caller already added
 *     (idempotence guard — without this, an input of `c_foo`
 *     becomes `c_c_foo` and downstream resolution can't find the
 *     mapping by either spelling)
 *   - prefix `c_` to avoid reserved words and ensure leading letter
 *   - on collision with `taken`, suffix `_2`, `_3`, …
 *   - clip the key so the result (suffix included) fits Postgres's
 *     63-byte identifier limit, which otherwise truncates silently and
 *     lands two long keys on one column (#801). The key is ASCII by now,
 *     so characters are bytes.
 *
 * The function is intentionally tolerant of doubly-prefixed input:
 * call sites validate at input time (rejecting `c_*` normalizedKeys
 * with an actionable error), but this normalization is the last
 * line of defense so the column-name namespace stays single-prefix
 * regardless of how the key got into the system.
 */
export function sanitizeColumnName(
  normalizedKey: string,
  taken: ReadonlySet<string>
): string {
  const stripped = normalizedKey
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(c_)+/, "");
  const fit = (suffix: string) =>
    `c_${stripped.slice(0, PG_IDENTIFIER_MAX_BYTES - 2 - suffix.length)}${suffix}`;
  // A column created before the clip has a catalog name over 63 bytes and a
  // physical name Postgres truncated to 63, so that is what a new name must
  // avoid too.
  const physical = new Set(
    [...taken].map((name) => name.slice(0, PG_IDENTIFIER_MAX_BYTES))
  );
  const free = (name: string) => !taken.has(name) && !physical.has(name);
  const base = fit("");
  if (free(base)) return base;

  for (let i = 2; ; i++) {
    const candidate = fit(`_${i}`);
    if (free(candidate)) return candidate;
  }
}

// ── Diff types ───────────────────────────────────────────────────────

interface DesiredColumn {
  fieldMappingId: string;
  columnDefinitionId: string;
  normalizedKey: string;
  pgType: string;
  organizationId: string;
}

interface DiffResult {
  adds: DesiredColumn[];
  retires: { id: string; columnName: string }[];
  typeChanges: {
    fieldMappingId: string;
    columnName: string;
    actualPgType: string;
    desiredPgType: string;
  }[];
}

// ── Service ─────────────────────────────────────────────────────────

/**
 * GiST index name for a geometry column (#316): shared by the add and convert
 * paths.
 *
 * Always exactly 63 bytes (#804): `er__<uuid>__`, then 16 hex of the column
 * name's md5, then `_gist`. Spelling the column name out let Postgres truncate
 * two columns sharing a long prefix to one name, so the second `CREATE INDEX
 * IF NOT EXISTS` silently did nothing.
 *
 * Hashes the *physical* column name: a column created before #801 can carry a
 * catalog name over 63 bytes, which Postgres stored truncated. Migration 0123
 * computes the same name in SQL from `pg_attribute.attname`
 * (`substr(md5(col), 1, 16)`); keep the two in step.
 */
export function gistIndexName(
  connectorEntityId: string,
  columnName: string
): string {
  const hash = createHash("md5")
    .update(physicalIdentifier(columnName))
    .digest("hex");
  return `er__${connectorEntityId}__${hash.slice(0, 16)}_gist`;
}

/**
 * Trigram GIN index name for a text column (#649): the curated-view records
 * search and string filters (`ILIKE '%term%'`) use it. Same fixed 63-byte
 * scheme as {@link gistIndexName}, suffixed `_trgm`, so the two never collide
 * and a long column name can't be truncated into another column's index.
 */
export function trgmIndexName(
  connectorEntityId: string,
  columnName: string
): string {
  return gistIndexName(connectorEntityId, columnName).replace(
    /_gist$/,
    "_trgm"
  );
}

/**
 * The name Postgres stores for an identifier: its first 63 bytes. Wide-table
 * column names are `[a-z0-9_]`, so bytes and characters agree.
 */
function physicalIdentifier(name: string): string {
  return name.slice(0, PG_IDENTIFIER_MAX_BYTES);
}

/**
 * #1470: true when every X and Y coordinate of the shape `expr` is a finite
 * number (NULL for NULL). A spatial condition can fail on a shape with an
 * infinite or NaN coordinate, so no wide table holds one.
 *
 * The line through every coordinate twice has a segment from each one, so a
 * NaN or infinite coordinate makes the length NaN or infinite, and Postgres
 * orders NaN above every number. Scaling first keeps every finite coordinate
 * small enough that no length overflows. Migration 0175 writes the same
 * expression.
 */
function finiteGeometrySql(expr: string): string {
  const scaled = `ST_Points(ST_Scale(${expr}, 1e-160, 1e-160))`;
  return `ST_Length(ST_MakeLine(ARRAY[${scaled}, ${scaled}])) < 'Infinity'::float8`;
}

/**
 * #1470: true when `expr` is a shape of a kind a wide table holds (NULL for
 * NULL): a point, line or polygon, a multi form of one, or a collection of
 * those, nested or not. Those are the kinds the API's spatial check covers
 * ({@link SUPPORTED_SHAPE_KINDS}); a spatial condition can fail on another.
 * `portalai_supported_shape` is created by migration 0175.
 */
function supportedShapeSql(expr: string): string {
  return `portalai_supported_shape(${expr})`;
}

/** The checks every geometry column carries, by name suffix (#1470). */
const SHAPE_CHECKS: ReadonlyArray<{
  suffix: "_finite" | "_kind";
  expr: (column: string) => string;
}> = [
  { suffix: "_finite", expr: finiteGeometrySql },
  { suffix: "_kind", expr: supportedShapeSql },
];

/**
 * A `CHECK` holding a geometry column's shapes (#1470). Same fixed 63-byte
 * scheme as {@link gistIndexName}: the first 14 hex characters of the same
 * hash, so a long column name can't be truncated into another's.
 */
function shapeCheckName(
  connectorEntityId: string,
  columnName: string,
  suffix: string
): string {
  const hash = createHash("md5")
    .update(physicalIdentifier(columnName))
    .digest("hex");
  return `er__${connectorEntityId}__${hash.slice(0, 14)}${suffix}`;
}

/** Adds one of a geometry column's shape `CHECK`s. `NOT VALID` skips a
 *  scan: the column is new, or the caller then blanks every shape in it
 *  that fails the check. New writes are checked either way. */
function addShapeCheckSql(
  quotedTable: string,
  connectorEntityId: string,
  columnName: string,
  check: (typeof SHAPE_CHECKS)[number]
): string {
  return (
    `ALTER TABLE ${quotedTable} ADD CONSTRAINT ` +
    `${quoteIdent(shapeCheckName(connectorEntityId, columnName, check.suffix))} ` +
    `CHECK (${check.expr(quoteIdent(columnName))}) NOT VALID`
  );
}

/** Every shape `CHECK` of a new geometry column, which holds no shape. */
function addShapeChecksSql(
  quotedTable: string,
  connectorEntityId: string,
  columnName: string
): string[] {
  return SHAPE_CHECKS.map((check) =>
    addShapeCheckSql(quotedTable, connectorEntityId, columnName, check)
  );
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Bounds on a shape-check read (#1470): it reads only the catalog, so
 *  these are a backstop, never a wait for a table's lock. */
const SHAPE_GUARD_STATEMENT_TIMEOUT_MS = 2_000;
const SHAPE_GUARD_LOCK_TIMEOUT_MS = 500;

/** Thrown to roll back {@link ShapeCheckGuard}'s savepoint. */
class RollbackGuard extends Error {}

/**
 * The expression Postgres stores for each shape check, by its rendered rule
 * (#1470). A rule is a pure function of the column name, so each is
 * derived once per process, on a scratch table holding just that column.
 */
const expectedShapeDefinitions = new Map<string, string>();

/**
 * A check's stored expression tree (`pg_constraint.conbin`), with what
 * depends on where it was written left out: positions in the statement
 * text and the column's number in its table. Read from the catalog
 * directly, it takes no lock on the table, unlike its deparsed text.
 */
const checkTree = (tree: string) =>
  tree.replace(
    /:(location|varno|varnosyn|varattno|varattnosyn) -?\d+/g,
    ":$1 _"
  );

/**
 * Whether wide tables hold their geometry columns to the shape checks
 * (#1470), so a spatial condition over them can run without the views'
 * barriers. A table qualifies when every geometry column carries each of
 * {@link SHAPE_CHECKS}, under its name, on that column alone, with the
 * expression Postgres stores for that rule. Read from the catalog in the
 * caller's transaction, under a savepoint with its own statement and lock
 * timeouts, on every statement: nothing cached can go stale. A table that
 * isn't there, or a read that fails, keeps the barriers.
 */
export class ShapeCheckGuard {
  private static unreadableReported = false;

  /** Every table of `connectorEntityIds` holds its geometry columns. */
  static async tablesHeld(
    connectorEntityIds: Iterable<string>,
    client: DbClient
  ): Promise<boolean> {
    const ids = [...new Set(connectorEntityIds)];
    if (ids.length === 0) return true;
    let held = false;
    try {
      await (client as typeof db).transaction(async (tx) => {
        await tx.execute(
          sql.raw(
            `SET LOCAL statement_timeout = ${SHAPE_GUARD_STATEMENT_TIMEOUT_MS}`
          )
        );
        await tx.execute(
          sql.raw(`SET LOCAL lock_timeout = ${SHAPE_GUARD_LOCK_TIMEOUT_MS}`)
        );
        const rows = (await tx.execute(sql`
          SELECT t.id, c.oid IS NOT NULL AS present, a.attname AS column,
                 k.conname AS name, k.conbin::text AS def
          FROM (VALUES ${sql.join(
            ids.map((id) => sql`(${id}, ${`er__${id}`})`),
            sql`, `
          )}) t(id, relname)
          LEFT JOIN pg_class c
            ON c.relname = t.relname AND c.relkind = 'r'
           AND c.relnamespace = current_schema()::regnamespace
          LEFT JOIN pg_attribute a
            ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           AND a.atttypid = 'geometry'::regtype
          LEFT JOIN pg_constraint k
            ON k.conrelid = c.oid AND k.contype = 'c'
           AND k.conkey = ARRAY[a.attnum]::int2[]
        `)) as unknown as Array<{
          id: string;
          present: boolean;
          column: string | null;
          name: string | null;
          def: string | null;
        }>;
        if (rows.some((r) => !r.present)) throw new RollbackGuard();
        const columns = new Map<string, Set<string>>();
        for (const r of rows) {
          if (r.column === null) continue;
          const set = columns.get(r.id) ?? new Set<string>();
          set.add(r.column);
          columns.set(r.id, set);
        }
        await this.deriveExpected(
          [...new Set([...columns.values()].flatMap((c) => [...c]))],
          tx
        );
        held = [...columns].every(([id, cols]) =>
          [...cols].every((column) =>
            SHAPE_CHECKS.every((check) => {
              const name = shapeCheckName(id, column, check.suffix);
              const want = expectedShapeDefinitions.get(
                check.expr(quoteIdent(column))
              );
              const have = rows.find(
                (r) => r.id === id && r.column === column && r.name === name
              )?.def;
              return (
                want !== undefined && have != null && checkTree(have) === want
              );
            })
          )
        );
        throw new RollbackGuard();
      });
    } catch (err) {
      if (!(err instanceof RollbackGuard)) {
        if (!this.unreadableReported) {
          this.unreadableReported = true;
          logger.warn(
            { event: "wide-table.shape-guard-unreadable", err },
            "Couldn't read wide tables' shape checks; spatial statements keep their views' barriers until a read succeeds"
          );
        }
        return false;
      }
    }
    this.unreadableReported = false;
    return held;
  }

  /** Fills {@link expectedShapeDefinitions} for `columns`, on a scratch
   *  table in the caller's savepoint (rolled back with it). */
  private static async deriveExpected(
    columns: string[],
    client: DbClient
  ): Promise<void> {
    const tx = client as typeof db;
    const missing = columns.filter((column) =>
      SHAPE_CHECKS.some(
        (check) => !expectedShapeDefinitions.has(check.expr(quoteIdent(column)))
      )
    );
    if (missing.length === 0) return;
    const scratch = quoteIdent("portalai_shape_scratch");
    await tx.execute(
      sql.raw(
        `CREATE TEMP TABLE ${scratch} (${missing
          .map((column) => `${quoteIdent(column)} geometry(Geometry, 4326)`)
          .join(", ")})`
      )
    );
    const rules = missing.flatMap((column) =>
      SHAPE_CHECKS.map((check) => check.expr(quoteIdent(column)))
    );
    for (const [n, rule] of rules.entries()) {
      await tx.execute(
        sql.raw(
          `ALTER TABLE ${scratch} ADD CONSTRAINT "c${n}" CHECK (${rule}) NOT VALID`
        )
      );
    }
    const defs = (await tx.execute(
      sql.raw(
        `SELECT conname AS name, conbin::text AS def ` +
          `FROM pg_constraint WHERE conrelid = 'pg_temp.portalai_shape_scratch'::regclass`
      )
    )) as unknown as Array<{ name: string; def: string }>;
    for (const { name, def } of defs) {
      const rule = rules[Number(name.slice(1))];
      if (rule !== undefined)
        expectedShapeDefinitions.set(rule, checkTree(def));
    }
  }
}

/**
 * #1470: a record's delete deletes its wide row, but an API task still on the
 * previous release may not, for a record it deletes after this release's
 * migration ran (the migration removed every earlier one's row). The
 * migration records that time on the function it creates; the margin covers
 * a difference between a task's clock and the database's.
 */
const RELEASE_MARK_MARGIN_MS = 60 * 60 * 1000;

let releaseMarkMissingReported = false;

/** When this release's migration ran, or undefined when it isn't recorded. */
async function releaseAppliedAt(client: DbClient): Promise<number | undefined> {
  const [row] = (await (client as typeof db).execute(sql`
    SELECT obj_description(
      to_regprocedure('portalai_supported_shape(geometry)'), 'pg_proc'
    ) AS "note"
  `)) as unknown as Array<{ note: string | null }>;
  const match = /^Applied at (\d+)$/.exec(row?.note ?? "");
  if (match) return Number(match[1]);
  if (!releaseMarkMissingReported) {
    releaseMarkMissingReported = true;
    logger.warn(
      { event: "wide-table.release-mark-missing" },
      "The release time isn't recorded; rows of every deleted record are removed instead"
    );
  }
  return undefined;
}

export class WideTableReconcilerService {
  constructor(
    private readonly columnsRepo: WideTableColumnsRepository = wideTableColumnsRepo,
    private readonly fieldMappingsRepo_: FieldMappingsRepository = fieldMappingsRepo,
    private readonly columnDefinitionsRepo_: ColumnDefinitionsRepository = columnDefinitionsRepo,
    private readonly connectorEntitiesRepo_: ConnectorEntitiesRepository = connectorEntitiesRepo,
    private readonly wideTableRepo_: WideTableRepository = wideTableRepo,
    private readonly statementCache: WideTableStatementCache = wideTableStatementCache
  ) {}

  /**
   * Create the empty `er__<entityId>` table if it does not exist, bring an
   * older one to the current shape, and remove rows of records deleted since
   * this release (#1470). Idempotent.
   */
  async ensureTable(
    connectorEntityId: string,
    client: DbClient = db
  ): Promise<void> {
    await withEntityLock(client, connectorEntityId, async (tx) => {
      const tableName = quoteIdent(
        this.wideTableRepo_.tableName(connectorEntityId)
      );
      await (tx as typeof db).execute(
        sql.raw(
          `CREATE TABLE IF NOT EXISTS ${tableName} (` +
            `"entity_record_id" text PRIMARY KEY ` +
            `REFERENCES "entity_records"("id") ON DELETE CASCADE, ` +
            `"organization_id" text NOT NULL, ` +
            `"synced_at" bigint NOT NULL, ` +
            `"is_valid" boolean NOT NULL, ` +
            `"source_id" text NOT NULL` +
            `)`
        )
      );
      await (tx as typeof db).execute(
        sql.raw(
          `CREATE INDEX IF NOT EXISTS ${quoteIdent(
            `er__${connectorEntityId}__org_idx`
          )} ON ${tableName} ("organization_id")`
        )
      );
      // One row per key. A deleted record's wide row is deleted with it
      // (#1470), so every row is live and the index covers them all.
      const sourceIdIndex = quoteIdent(
        `er__${connectorEntityId}__source_id_unique`
      );
      await this.healLegacyTombstones(tableName, tx);
      // Under the entity lock, so a record being brought back in another
      // transaction is seen live once that transaction commits.
      const appliedAt = await releaseAppliedAt(tx);
      await this.wideTableRepo_.deleteByConnectorEntity(
        connectorEntityId,
        tx,
        appliedAt === undefined
          ? {}
          : { deletedSince: appliedAt - RELEASE_MARK_MARGIN_MS }
      );
      await (tx as typeof db).execute(
        sql.raw(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${sourceIdIndex} ` +
            `ON ${tableName} ("source_id")`
        )
      );
      await this.ensureOrgCheck(connectorEntityId, tableName, tx);
      await this.ensureShapeChecks(connectorEntityId, tableName, tx);
    });
  }

  /** #1470: the shape checks on a column (both, or those with `suffix`),
   *  found by the column rather than by name, so a renamed column's checks
   *  are still found. */
  private async shapeChecksOnColumn(
    quotedTable: string,
    physicalColumn: string,
    tx: DbClient,
    suffix?: string
  ): Promise<string[]> {
    const rows = (await (tx as typeof db).execute(sql`
      SELECT c.conname AS name
      FROM pg_constraint c
      JOIN pg_attribute a
        ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.conrelid = to_regclass(${quotedTable})
        AND c.contype = 'c'
        AND (c.conname LIKE ${"%\\_finite"} OR c.conname LIKE ${"%\\_kind"})
        AND a.attname = ${physicalColumn}
    `)) as unknown as Array<{ name: string }>;
    return rows
      .map((r) => r.name)
      .filter((name) => !suffix || name.endsWith(suffix));
  }

  /**
   * #1470: every geometry column holds finite shapes of the supported kinds
   * only. A column missing one of its `CHECK`s (on a table an older task
   * created) first has any shape that would fail it set to NULL.
   */
  private async ensureShapeChecks(
    connectorEntityId: string,
    quotedTable: string,
    tx: DbClient
  ): Promise<void> {
    const columns = (await (tx as typeof db).execute(sql`
      SELECT a.attname AS name
      FROM pg_attribute a
      WHERE a.attrelid = to_regclass(${quotedTable})
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.atttypid = 'geometry'::regtype
      ORDER BY a.attnum
    `)) as unknown as Array<{ name: string }>;
    for (const { name } of columns) {
      for (const check of SHAPE_CHECKS) {
        const existing = await this.shapeChecksOnColumn(
          quotedTable,
          name,
          tx,
          check.suffix
        );
        if (existing.length) continue;
        await this.addShapeCheckAndBlank(
          tx,
          quotedTable,
          connectorEntityId,
          name,
          check
        );
      }
    }
  }

  /**
   * #1470: adds one of a geometry column's shape `CHECK`s, then sets any
   * shape already in the column that fails it to NULL. The `CHECK` comes
   * first, so a write landing in between is checked too; the UPDATE writes
   * only NULLs, which pass it.
   */
  private async addShapeCheckAndBlank(
    tx: DbClient,
    quotedTable: string,
    connectorEntityId: string,
    columnName: string,
    check: (typeof SHAPE_CHECKS)[number]
  ): Promise<void> {
    const column = quoteIdent(columnName);
    await (tx as typeof db).execute(
      sql.raw(
        addShapeCheckSql(quotedTable, connectorEntityId, columnName, check)
      )
    );
    await (tx as typeof db).execute(
      sql.raw(
        `UPDATE ${quotedTable} SET ${column} = NULL ` +
          `WHERE NOT (${check.expr(column)})`
      )
    );
  }

  /**
   * #1470: the table holds its entity's organization's rows only, as a
   * `CHECK` on `organization_id`, so a read of the table needs no org
   * condition. The org comes from the entity row, deleted or not; an entity
   * that doesn't exist has no table to guard, so that refuses.
   */
  private async ensureOrgCheck(
    connectorEntityId: string,
    quotedTable: string,
    tx: DbClient
  ): Promise<void> {
    const name = `er__${connectorEntityId}__org_check`;
    const existing = (await (tx as typeof db).execute(sql`
      SELECT 1 FROM pg_constraint
      WHERE conrelid = to_regclass(${quotedTable}) AND conname = ${name}
    `)) as unknown as unknown[];
    if (existing.length > 0) return;
    const entity = (await (tx as typeof db).execute(sql`
      SELECT "organization_id" FROM "connector_entities"
      WHERE "id" = ${connectorEntityId}
    `)) as unknown as Array<{ organization_id: string }>;
    const organizationId = entity[0]?.organization_id;
    if (!organizationId) {
      throw new Error(
        `WideTableReconcilerService.ensureTable: no connector entity ${connectorEntityId}`
      );
    }
    await (tx as typeof db).execute(
      sql.raw(
        `ALTER TABLE ${quotedTable} ADD CONSTRAINT ${quoteIdent(name)} ` +
          `CHECK ("organization_id" = '${organizationId.replace(/'/g, "''")}')`
      )
    );
  }

  /**
   * Bring a table an older API task created (mid-rollout, #1470) to the
   * current shape: it still has the `deleted` column and rows marked
   * deleted. Those rows go, then the column, which takes its live-rows key
   * index with it. A table without the column is untouched.
   */
  private async healLegacyTombstones(
    quotedTable: string,
    tx: DbClient
  ): Promise<void> {
    const rows = (await (tx as typeof db).execute(sql`
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass(${quotedTable})
        AND attname = 'deleted' AND NOT attisdropped
    `)) as unknown as unknown[];
    if (rows.length === 0) return;
    await (tx as typeof db).execute(
      sql.raw(`DELETE FROM ${quotedTable} WHERE "deleted" IS NOT NULL`)
    );
    await (tx as typeof db).execute(
      sql.raw(`ALTER TABLE ${quotedTable} DROP COLUMN "deleted"`)
    );
  }

  /**
   * Reconcile one entity: ensure the table exists, diff desired vs.
   * actual columns, apply adds and retires. Refuses on type changes.
   */
  async reconcileEntity(
    connectorEntityId: string,
    client: DbClient = db
  ): Promise<void> {
    await this.ensureTable(connectorEntityId, client);

    const desired = await this.computeDesired(connectorEntityId, client);
    const actual = await this.columnsRepo.findByConnectorEntityId(
      connectorEntityId,
      { includeRetired: true },
      client
    );

    const diff = this.computeDiff(desired, actual);

    if (diff.typeChanges.length > 0) {
      const summary = diff.typeChanges
        .map(
          (t) =>
            `field_mapping=${t.fieldMappingId} column=${t.columnName} ` +
            `actual=${t.actualPgType} desired=${t.desiredPgType}`
        )
        .join("; ");
      logger.error(
        { connectorEntityId, typeChanges: diff.typeChanges },
        "Refusing reconciler type change"
      );
      throw new ApiError(
        422,
        ApiCode.WIDE_TABLE_TYPE_CHANGE_UNSUPPORTED,
        `Wide-table type change not supported in phase 1 — entity=${connectorEntityId}: ${summary}`
      );
    }

    if (diff.adds.length === 0 && diff.retires.length === 0) {
      return;
    }

    await withEntityLock(client, connectorEntityId, async (tx) => {
      await this.applyAdds(connectorEntityId, diff.adds, actual, tx);
      await this.applyRetires(diff.retires, tx);
      this.statementCache.invalidate(connectorEntityId);
    });
  }

  /**
   * Boot drift check: reconcile every live connector entity. Throws on
   * the first failure; the caller (app bootstrap) refuses to start.
   */
  async reconcileAll(): Promise<{ reconciled: number; skipped: number }> {
    const entities = await this.connectorEntitiesRepo_.findMany(undefined, {});

    let reconciled = 0;
    let skipped = 0;
    for (const entity of entities) {
      if ((entity as { deleted: number | null }).deleted !== null) {
        skipped++;
        continue;
      }
      await this.reconcileEntity((entity as { id: string }).id, db);
      reconciled++;
    }
    return { reconciled, skipped };
  }

  /**
   * Hard-drop the `er__<entityId>` table and its metadata rows.
   *
   * Callers: organization delete, org reset, and connector-instance delete
   * (#423). The wide table is created by this reconciler rather than by a
   * migration, so leaving it behind orphans it the moment its entity row
   * goes — and soft-deleting the transactional rows cannot reclaim it,
   * because the `ON DELETE CASCADE` only fires on a hard delete.
   */
  async dropTable(
    connectorEntityId: string,
    client: DbClient = db
  ): Promise<void> {
    const tableName = quoteIdent(
      this.wideTableRepo_.tableName(connectorEntityId)
    );
    await (client as typeof db).execute(
      sql.raw(`DROP TABLE IF EXISTS ${tableName} CASCADE`)
    );
    // Clear metadata catalog for that entity (hard delete).
    const rows = await this.columnsRepo.findByConnectorEntityId(
      connectorEntityId,
      { includeRetired: true },
      client
    );
    for (const r of rows) {
      await this.columnsRepo.hardDelete(r.id, client);
    }
    this.statementCache.invalidate(connectorEntityId);
  }

  /**
   * Drop the single-column GiST indexes on `columnName`, found in the catalog
   * rather than by computed name (#804): an index created before 0123 carries
   * a truncated name that may belong to a sibling column's index, and one left
   * on the column would fail the `ALTER … TYPE jsonb` (jsonb has no default
   * GiST opclass). A multi-column index also serves other columns, so it is
   * never touched. `quotedTable` resolves through `to_regclass` the same way
   * the `ALTER` that follows does.
   */
  private async dropGistIndexesOnColumn(
    quotedTable: string,
    columnName: string,
    tx: DbClient
  ): Promise<void> {
    const rows = (await (tx as typeof db).execute(sql`
      SELECT quote_ident(n.nspname) || '.' || quote_ident(i.relname)
        AS index_name
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_namespace n ON n.oid = i.relnamespace
      JOIN pg_am am ON am.oid = i.relam AND am.amname = 'gist'
      JOIN pg_attribute a
        ON a.attrelid = x.indrelid AND a.attnum = x.indkey[0]
      WHERE x.indrelid = to_regclass(${quotedTable})
        AND x.indnatts = 1
        AND a.attname = ${physicalIdentifier(columnName)}
    `)) as unknown as Array<{ index_name: string }>;
    for (const { index_name } of rows) {
      await (tx as typeof db).execute(
        sql.raw(`DROP INDEX IF EXISTS ${index_name}`)
      );
    }
  }

  /**
   * Pre-flight a `json → geometry` conversion (#316): return the `source_id`s
   * whose stored jsonb value is NOT parseable as GeoJSON. Postgres would abort
   * the whole `ALTER … USING` on the first such row with an opaque error, so
   * the route calls this first and refuses the conversion (422) when it's
   * non-empty — no ALTER runs. Evaluated entirely in SQL via the non-throwing
   * `portal_try_geom_from_geojson` helper (migration 0078).
   */
  async preflightJsonToGeometry(
    connectorEntityId: string,
    columnName: string,
    client: DbClient = db
  ): Promise<string[]> {
    const table = quoteIdent(this.wideTableRepo_.tableName(connectorEntityId));
    const col = quoteIdent(columnName);
    const rows = (await (client as typeof db).execute(
      sql.raw(
        `SELECT source_id FROM ${table} ` +
          `WHERE ${col} IS NOT NULL ` +
          `AND portal_try_geom_from_geojson(${col}::text) IS NULL`
      )
    )) as unknown as Array<{ source_id: string }>;
    return rows.map((r) => r.source_id);
  }

  /**
   * Convert a wide column between `jsonb` and `geometry(Geometry, 4326)` (#316),
   * rewriting stored data and managing the GiST index + `wide_table_columns.pgType`.
   * For `json → geometry` the caller MUST have run `preflightJsonToGeometry`
   * clean first — this method's `ST_GeomFromGeoJSON` throws on a bad row.
   * Runs inside the entity lock; the `ALTER … TYPE` rewrites the table.
   */
  async convertGeometryColumnType(
    connectorEntityId: string,
    wideColumn: { id: string; columnName: string },
    toGeometry: boolean,
    actor: string,
    client: DbClient = db
  ): Promise<void> {
    await withEntityLock(client, connectorEntityId, async (tx) => {
      const table = quoteIdent(
        this.wideTableRepo_.tableName(connectorEntityId)
      );
      const col = quoteIdent(wideColumn.columnName);
      let newPgType: string;
      if (toGeometry) {
        const gist = quoteIdent(
          gistIndexName(connectorEntityId, wideColumn.columnName)
        );
        await (tx as typeof db).execute(
          sql.raw(
            `ALTER TABLE ${table} ALTER COLUMN ${col} ` +
              `TYPE geometry(Geometry, 4326) ` +
              `USING ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${col}::text), 4326))`
          )
        );
        await (tx as typeof db).execute(
          sql.raw(
            `CREATE INDEX IF NOT EXISTS ${gist} ON ${table} USING GIST (${col})`
          )
        );
        // #1470: a jsonb number can be past the range of a coordinate, so
        // the rewrite can parse a shape that fails a check: blank it.
        for (const check of SHAPE_CHECKS) {
          await this.addShapeCheckAndBlank(
            tx,
            table,
            connectorEntityId,
            wideColumn.columnName,
            check
          );
        }
        newPgType = "geometry(Geometry, 4326)";
      } else {
        // geometry → json: drop the GiST index and the shape checks (their
        // expressions take a shape), then rewrite to GeoJSON.
        await this.dropGistIndexesOnColumn(table, wideColumn.columnName, tx);
        for (const name of await this.shapeChecksOnColumn(
          table,
          physicalIdentifier(wideColumn.columnName),
          tx
        )) {
          await (tx as typeof db).execute(
            sql.raw(`ALTER TABLE ${table} DROP CONSTRAINT ${quoteIdent(name)}`)
          );
        }
        await (tx as typeof db).execute(
          sql.raw(
            `ALTER TABLE ${table} ALTER COLUMN ${col} ` +
              `TYPE jsonb USING ST_AsGeoJSON(${col})::jsonb`
          )
        );
        newPgType = "jsonb";
      }
      await this.columnsRepo.update(
        wideColumn.id,
        { pgType: newPgType, updated: Date.now(), updatedBy: actor } as never,
        tx
      );
      this.statementCache.invalidate(connectorEntityId);
    });
  }

  // ── Internals ───────────────────────────────────────────────────

  private async computeDesired(
    connectorEntityId: string,
    client: DbClient
  ): Promise<DesiredColumn[]> {
    const mappings = await this.fieldMappingsRepo_.findByConnectorEntityId(
      connectorEntityId,
      client
    );
    if (mappings.length === 0) return [];

    const colDefIds = [...new Set(mappings.map((m) => m.columnDefinitionId))];
    const colDefs = await Promise.all(
      colDefIds.map((id) => this.columnDefinitionsRepo_.findById(id, client))
    );
    const colDefMap = new Map(
      colDefs
        .filter((cd): cd is NonNullable<typeof cd> => cd != null)
        .map((cd) => [cd.id, cd])
    );

    return mappings
      .map((m): DesiredColumn | null => {
        const cd = colDefMap.get(m.columnDefinitionId);
        if (!cd) return null;
        return {
          fieldMappingId: m.id,
          columnDefinitionId: m.columnDefinitionId,
          normalizedKey: m.normalizedKey,
          pgType: pgTypeForColumnDefinitionType(cd.type as ColumnDataType),
          organizationId: m.organizationId,
        };
      })
      .filter((d): d is DesiredColumn => d !== null);
  }

  private computeDiff(
    desired: DesiredColumn[],
    actual: Array<{
      id: string;
      fieldMappingId: string;
      columnName: string;
      pgType: string;
      retiredAt: number | null;
    }>
  ): DiffResult {
    const actualByMapping = new Map(actual.map((a) => [a.fieldMappingId, a]));
    const desiredByMapping = new Map(desired.map((d) => [d.fieldMappingId, d]));

    const adds: DesiredColumn[] = [];
    const retires: { id: string; columnName: string }[] = [];
    const typeChanges: DiffResult["typeChanges"] = [];

    // Adds: in desired and either missing from actual OR previously retired.
    for (const d of desired) {
      const a = actualByMapping.get(d.fieldMappingId);
      if (!a) {
        adds.push(d);
        continue;
      }
      if (a.retiredAt !== null) {
        // Retired then re-introduced: refused as a type change when the
        // types differ; otherwise the column stays retired.
        if (a.pgType !== d.pgType) {
          typeChanges.push({
            fieldMappingId: d.fieldMappingId,
            columnName: a.columnName,
            actualPgType: a.pgType,
            desiredPgType: d.pgType,
          });
        }
        continue;
      }
      if (a.pgType !== d.pgType) {
        typeChanges.push({
          fieldMappingId: d.fieldMappingId,
          columnName: a.columnName,
          actualPgType: a.pgType,
          desiredPgType: d.pgType,
        });
      }
    }

    // Retires: in actual (and not retired) and missing from desired.
    for (const a of actual) {
      if (a.retiredAt !== null) continue;
      if (!desiredByMapping.has(a.fieldMappingId)) {
        retires.push({ id: a.id, columnName: a.columnName });
      }
    }

    return { adds, retires, typeChanges };
  }

  private async applyAdds(
    connectorEntityId: string,
    adds: DesiredColumn[],
    actual: Array<{ columnName: string }>,
    tx: DbClient
  ): Promise<void> {
    if (adds.length === 0) return;

    const tableName = quoteIdent(
      this.wideTableRepo_.tableName(connectorEntityId)
    );
    const taken = new Set(actual.map((a) => a.columnName));
    const now = Date.now();
    const actor = SystemUtilities.id.system;

    for (const add of adds) {
      const columnName = sanitizeColumnName(add.normalizedKey, taken);
      taken.add(columnName);

      // ALTER TABLE ADD COLUMN — metadata-only when the column is nullable.
      await (tx as typeof db).execute(
        sql.raw(
          `ALTER TABLE ${tableName} ADD COLUMN ${quoteIdent(columnName)} ${add.pgType}`
        )
      );

      // #316: geometry columns get a GiST index so ST_* predicates use an
      // index scan. Plain CREATE INDEX (not CONCURRENTLY) because applyAdds
      // runs inside the entity-lock transaction and CONCURRENTLY cannot —
      // safe here because a column is added while its table is empty or small
      // (at first sync, before rows land). IF NOT EXISTS keeps reconcile
      // idempotent.
      if (add.pgType.startsWith("geometry")) {
        await (tx as typeof db).execute(
          sql.raw(
            `CREATE INDEX IF NOT EXISTS ${quoteIdent(
              gistIndexName(connectorEntityId, columnName)
            )} ON ${tableName} USING GIST (${quoteIdent(columnName)})`
          )
        );
        // #1470: the new column is all NULL, so nothing needs blanking.
        for (const statement of addShapeChecksSql(
          tableName,
          connectorEntityId,
          columnName
        )) {
          await (tx as typeof db).execute(sql.raw(statement));
        }
      }
      // #649: text columns get a trigram GIN index, so substring search and
      // string filters don't sequentially scan the table. In-transaction for
      // the same reason as the GiST index above: the column is new and empty.
      // Columns that predate this, or that become text on a populated table,
      // are built CONCURRENTLY by the wide-table-search-index sweep.
      if (add.pgType === "text") {
        await (tx as typeof db).execute(
          sql.raw(
            `CREATE INDEX IF NOT EXISTS ${quoteIdent(
              trgmIndexName(connectorEntityId, columnName)
            )} ON ${tableName} USING GIN (${quoteIdent(columnName)} gin_trgm_ops)`
          )
        );
      }
      await this.columnsRepo.create(
        {
          id: SystemUtilities.id.v4.generate(),
          organizationId: add.organizationId,
          connectorEntityId,
          fieldMappingId: add.fieldMappingId,
          columnDefinitionId: add.columnDefinitionId,
          columnName,
          pgType: add.pgType,
          retiredAt: null,
          created: now,
          createdBy: actor,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never,
        tx
      );
    }
  }

  private async applyRetires(
    retires: { id: string; columnName: string }[],
    tx: DbClient
  ): Promise<void> {
    if (retires.length === 0) return;
    const now = Date.now();
    const actor = SystemUtilities.id.system;
    for (const r of retires) {
      await this.columnsRepo.markRetired(r.id, now, actor, tx);
    }
  }
}

/** Process-wide singleton. */
export const wideTableReconcilerService = new WideTableReconcilerService();
