/**
 * SQL execution layer for the bulk_transform job processor (#85,
 * Phase 2). Owns the per-batch INSERT-SELECT pattern that copies
 * derived values from the source wide table to the target.
 *
 * Phase 2 implements `expression.kind === "sql"` only. The
 * `expression.kind === "tool"` path is dispatched separately by Phase
 * 4's tool-dispatcher.
 *
 * The processor (bulk-transform.processor.ts) drives the loop;
 * cancel-flag handling and SSE event emission live there. This service
 * is the SQL seam — tests mock it to verify the processor's control
 * flow without standing up a real database.
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import { UnrecoverableError } from "bullmq";

import { BULK_TRANSFORM_COMPUTE_TIMEOUT_MS } from "@portalai/core/constants";

import { db, openDedicatedConnection } from "../db/client.js";
import { wideTableRepo } from "../db/repositories/wide-table.repository.js";
import { connectorEntities } from "../db/schema/index.js";
import {
  readValueExpr,
  wideTableStatementCache,
} from "./wide-table-statement.cache.js";
import { createLogger } from "../utils/logger.util.js";
import { computeApplicationName } from "../utils/bulk-transform-compute.util.js";
import { isNumericKey } from "../utils/numeric-key.util.js";
import {
  PERIOD_VIEW,
  executeWithPlatformScope,
  platformScopeStatements,
} from "../utils/platform-sql-scope.util.js";
import {
  assertConjunction,
  assertFunctionCallsAllowed,
  assertScalarOver,
  fenceSql,
  isColumnComparison,
  isColumnEquality,
  isColumnNull,
  parsePortalSql,
  parsePortalSqlExpression,
  parseTransformProjection,
  tiebreakTransformWindows,
  assertFramingAliasesOnce,
} from "./portal-sql-parse.util.js";

/**
 * #660: agent SQL (the projection and the sourceFilter WHERE fragment) is
 * spliced into queries run on the default connection — outside the view-scoped
 * SQL session — so re-check the exact statement about to run: a single SELECT
 * whose only relation is the source entity's own wide table, with no
 * sub-select and only allowlisted functions. Holds even for a job that
 * bypassed the tool's pre-flight. Throws `PORTAL_SQL_FORBIDDEN` before any
 * query executes.
 */
function assertTransformSql(selectSql: string, sourceTableName: string): void {
  const parsed = parsePortalSql(selectSql);
  assertScalarOver(parsed, sourceTableName);
  assertFunctionCallsAllowed(parsed);
}

/**
 * #671: the source rows a transform job reads, as one WHERE shared by every
 * read and count:
 *
 *   "organization_id" = <org> AND "deleted" IS NULL
 *     [AND (<fenced fragment>)] [AND "entity_record_id" > <cursor>]
 *
 * The fragment is the job's `sourceFilter`; the cursor is the keyset position
 * (server-built from the previous page's last row, never agent input). The
 * exact statement is checked by {@link assertTransformSql}, and its WHERE by
 * {@link assertConjunction}: exactly the org filter, the soft-delete guard,
 * the fragment as ONE conjunct, then the cursor. #1417: a deleted record
 * keeps its wide-table row with `deleted` set; read as source, it would feed
 * every other record's window. So a fragment can only narrow, and can't stand in
 * for or escape around the cursor. The SQL-kind batch read, the tool-kind read
 * and both counts all apply the filter the same way, behind the same gate.
 */
interface SourceScope {
  sourceConnectorEntityId: string;
  organizationId: string;
  whereSqlFragment?: string;
  /** Keyset position: only rows with a greater `entity_record_id`. */
  afterEntityRecordId?: string;
}

const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

function sourceWhere(scope: SourceScope): string {
  let where =
    `WHERE "organization_id" = ${literal(scope.organizationId)} ` +
    `AND "deleted" IS NULL`;
  if (scope.whereSqlFragment) {
    where += ` AND (${fenceSql(scope.whereSqlFragment)})`;
  }
  if (scope.afterEntityRecordId !== undefined) {
    where += ` AND "entity_record_id" > ${literal(scope.afterEntityRecordId)}`;
  }
  return where;
}

function assertSourceSql(selectSql: string, scope: SourceScope): void {
  assertTransformSql(
    selectSql,
    wideTableRepo.tableName(scope.sourceConnectorEntityId)
  );
  const conjuncts = [
    isColumnEquality("organization_id"),
    isColumnNull("deleted"),
    ...(scope.whereSqlFragment ? [() => true] : []),
    ...(scope.afterEntityRecordId !== undefined
      ? [isColumnComparison("entity_record_id", ">")]
      : []),
  ];
  assertConjunction(parsePortalSql(selectSql), conjuncts);
}

/**
 * One keyset page of the (filtered) source, checked standalone, in
 * `entity_record_id` order. Keyset, not OFFSET (#671 code review): a job that
 * writes back into its own source can make processed rows stop matching the
 * filter, and an OFFSET over the shrinking set skipped rows. `runBatch`
 * splices this exact text into its `batch` CTE: a fragment that could escape
 * the CTE's parentheses would already have failed this standalone parse.
 */
function sourcePageSql(scope: SourceScope & { batchSize: number }): string {
  const sourceTable = quoteIdent(
    wideTableRepo.tableName(scope.sourceConnectorEntityId)
  );
  const pageSql =
    `SELECT * FROM ${sourceTable} ${sourceWhere(scope)} ` +
    `ORDER BY "entity_record_id" LIMIT ${scope.batchSize}`;
  assertSourceSql(pageSql, scope);
  return pageSql;
}

const logger = createLogger({ module: "bulk-transform-service" });

/**
 * #1443: JS's `\s` (what the processor's `isBlankKey` tests), as a regex
 * class: POSIX space plus Unicode's other space separators and the BOM.
 */
const BLANK_KEY_CLASS =
  "[:space:]\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";

/**
 * #1443: what a keyed transform dedupes by, as a DISTINCT ON / ORDER BY list.
 * A repeated key keeps its last record, matched exactly as the upsert matches
 * it. A record with no key value (NULL, empty or only whitespace) is its own
 * group: DISTINCT ON treats NULLs as equal, and merging them would report one
 * missing-key failure for many records. The class is at least as wide as the
 * processor's, so no key it calls blank is merged here. The leading flag keeps
 * a record id from ever grouping with a real key.
 */
function dedupeGroupSql(keyText: string, recordIdText: string): string {
  const blank = `(COALESCE(${keyText}, '') !~ '[^${BLANK_KEY_CLASS}]')`;
  return `${blank}, CASE WHEN ${blank} THEN ${recordIdText} ELSE ${keyText} END`;
}

export interface BulkTransformBatchOptions {
  sourceConnectorEntityId: string;
  targetConnectorEntityId: string;
  organizationId: string;
  /** The SQL projection / scalar expression. Aliases on its SELECT list
   *  must match target wide-column names (`c_<normalized_key>`). */
  expression: string;
  /** Wide-column name (`c_<normalized_key>`) used as the upsert key on
   *  the target's `source_id` column. */
  keyField?: string;
  /** #1418: keep one row per keyField value (last wins), as a write to
   *  another entity by key needs. False when a write targets the source
   *  entity: every source record is then written, by its own id. */
  dedupeByKey: boolean;
  batchSize: number;
  /** #671: keyset position; omit for the first page. */
  afterEntityRecordId?: string;
  jobId: string;
  /** User id stamped into the created entity_records audit columns. */
  userId: string;
  /** #671: the job's sourceFilter fragment; only matching rows are read. */
  whereSqlFragment?: string;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export interface FetchSourceBatchOptions {
  sourceConnectorEntityId: string;
  organizationId: string;
  /** Unused by the read; carried for the caller's own keying (#1418). */
  keyField?: string;
  batchSize: number;
  /** #671: keyset position; omit for the first page. */
  afterEntityRecordId?: string;
  /** Optional source-side WHERE fragment (#85 Phase 4 retry-failed-only). */
  whereSqlFragment?: string;
}

export interface UpsertSuccessesOptions {
  targetConnectorEntityId: string;
  organizationId: string;
  jobId: string;
  successes: Array<{ sourceKey: string; value: Record<string, unknown> }>;
  /** User id stamped into the created entity_records audit columns
   *  (same FK-aware pattern runBatch uses). */
  userId: string;
  /** #641: the portal session that started the job, recorded on each record
   *  this inserts as provenance; null when the job has none. */
  sourcePortalId: string | null;
}

export interface UpsertSuccessesResult {
  /** Tool-output keys that didn't exist on the target's wide table and
   *  were dropped (#85 Phase 4 — defense-in-depth until #98 lands the
   *  proper pre-flight). Empty array on a clean batch. */
  droppedKeys: string[];
}

export interface UpdateInPlaceOptions {
  /** #1418: the job's source entity, the only entity this writes. */
  connectorEntityId: string;
  organizationId: string;
  jobId: string;
  /** One per source record; `recordId` is its entity_record_id. */
  successes: Array<{ recordId: string; value: Record<string, unknown> }>;
  /** The job's actor, stamped as updated_by. */
  userId: string;
}

export interface UpdateInPlaceResult {
  rowsUpdated: number;
  /** Records deleted, or not of this entity and organization, since the
   *  page read: not written and never re-created. */
  rowsSkipped: number;
  /** #1425: which records those were. */
  skippedRecordIds: string[];
  droppedKeys: string[];
}

/** #1441: a target filled by one of its own columns, as the job stores it. */
export interface MatchByEntry {
  targetConnectorEntityId: string;
  /** The target's wide column (`c_*`) its records are matched on. */
  column: string;
  /** The column's wide type, resolved at pre-flight. */
  pgType: "text" | "numeric";
}

export interface BuildMatchTablesOptions {
  jobId: string;
  /** This pass's token (`matchTableName`). */
  pass: string;
  organizationId: string;
  matchBy: MatchByEntry[];
  /** As `computeStaging`'s: the backend pid, then null before it closes. */
  onBackendPid?: (pid: number | null) => void;
  /** True when the job's cancel watchdog cancelled the statement. */
  wasCancelled?: () => boolean;
  /** The statement_timeout; defaults to BULK_TRANSFORM_COMPUTE_TIMEOUT_MS. */
  timeoutMs?: number;
}

export interface FillByColumnOptions {
  targetConnectorEntityId: string;
  organizationId: string;
  jobId: string;
  /** The target's index in the job's `matchBy`, naming its tables. */
  matchIndex: number;
  /** This pass's token (`matchTableName`). */
  pass: string;
  pgType: "text" | "numeric";
  /** One per source record: its key and the values to write. */
  successes: Array<{ sourceKey: string; value: Record<string, unknown> }>;
  /** The job's actor, stamped as updated_by. */
  userId: string;
}

export interface FillByColumnResult {
  /** Records written: every record a key matched. */
  recordsUpdated: number;
  /** Distinct keys in the batch that matched at least one record. */
  keysMatched: number;
  /** Distinct keys in the batch that matched none (before the job-wide
   *  dedupe the unmatched table does). */
  keysUnmatched: number;
  droppedKeys: string[];
}

/** A value as a SQL literal; the wide-table write casts it per column. */
function valueLiteral(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // Objects and arrays serialize as JSON so they can land in jsonb / text
  // columns. The per-column cast handles the final coercion.
  const serialized = typeof v === "string" ? v : JSON.stringify(v);
  return `'${serialized.replace(/'/g, "''")}'`;
}

/**
 * The wide columns a batch of values writes on an entity: the union of the
 * values' keys that exist on its wide table, each with its Postgres type for
 * the cast, and the keys that don't (dropped, logged). Defense-in-depth
 * against a tool's output naming a column that isn't there (#98): one
 * unknown key would otherwise fail the whole batch with 42703.
 */
async function resolveWriteColumns(
  connectorEntityId: string,
  values: Array<Record<string, unknown>>,
  jobId: string
): Promise<{
  cols: string[];
  droppedKeys: string[];
  pgTypeByColumn: Map<string, string>;
  normalizedKeyByColumn: Map<string, string>;
}> {
  const colSet = new Set<string>();
  for (const v of values) for (const k of Object.keys(v)) colSet.add(k);
  const stmt = await wideTableStatementCache.get(connectorEntityId);
  const wideColumns = new Set(stmt.columns.map((c) => c.columnName));
  // Per-column PG type, for the cast in the wide-table write (#99): PG won't
  // coerce a text literal into a numeric / boolean / timestamp column, and
  // postgres.js returns numerics as strings.
  const pgTypeByColumn = new Map<string, string>();
  const normalizedKeyByColumn = new Map<string, string>();
  for (const c of stmt.columns) {
    pgTypeByColumn.set(c.columnName, c.pgType);
    normalizedKeyByColumn.set(c.columnName, c.normalizedKey);
  }
  const cols: string[] = [];
  const droppedKeys: string[] = [];
  for (const k of colSet) {
    if (wideColumns.has(k)) cols.push(k);
    else droppedKeys.push(k);
  }
  if (droppedKeys.length > 0) {
    logger.warn(
      {
        jobId,
        targetConnectorEntityId: connectorEntityId,
        droppedKeys,
        availableTargetColumns: Array.from(wideColumns).sort(),
      },
      "bulk_transform tool returned keys that aren't wide-columns on the target; dropped"
    );
  }
  return { cols, droppedKeys, pgTypeByColumn, normalizedKeyByColumn };
}

/**
 * The written values as a JSONB object keyed by each column's field key, in
 * the form the wide-table read gives them (`readValueExpr`: a numeric as its
 * exact text, a geometry as GeoJSON). Merged into `entity_records.data`, so a
 * revalidation, which rebuilds the wide row from `data`, keeps a value a
 * transform wrote rather than clearing it. `jsonb_build_object` takes at most
 * 100 arguments, so the pairs go 50 to an object.
 */
function dataPatchExpr(
  cols: string[],
  normalizedKeyByColumn: Map<string, string>,
  pgTypeByColumn: Map<string, string>,
  inputAlias: string
): string {
  const pairs = cols.map((c, i) => {
    const pgType = pgTypeByColumn.get(c) ?? "text";
    const key = normalizedKeyByColumn.get(c) ?? c.replace(/^c_/, "");
    return (
      `${valueLiteral(key)}, ` +
      readValueExpr(`${inputAlias}."v_${i}"::${pgType}`, pgType)
    );
  });
  const objects: string[] = [];
  for (let i = 0; i < pairs.length; i += 50) {
    objects.push(`jsonb_build_object(${pairs.slice(i, i + 50).join(", ")})`);
  }
  return objects.length === 1 ? objects[0]! : `(${objects.join(" || ")})`;
}

/** #1417: where a whole-source transform stages its computed rows. Created
 *  by migration 0171; owned by the API's role, granted to no one else. */
export const BULK_TRANSFORM_STAGING_SCHEMA = "bulk_transform_staging";

/** #1417: a job's staging table, `bt_` + its id's hex digits (35 chars). */
export function stagingTableName(jobId: string): string {
  return `bt_${jobId.replace(/-/g, "").toLowerCase()}`;
}

function stagingRelation(jobId: string): string {
  return `${quoteIdent(BULK_TRANSFORM_STAGING_SCHEMA)}.${quoteIdent(
    stagingTableName(jobId)
  )}`;
}

/** #1441: a job pass's token, 8 hex digits. A stalled job BullMQ delivers
 *  again runs a second pass beside the first; each names its own tables, so
 *  neither drops the other's. */
const MATCH_PASS = /^[0-9a-f]{8}$/;

function passSuffix(pass: string): string {
  if (!MATCH_PASS.test(pass)) {
    throw new Error("bulk_transform: a match pass is 8 hex digits");
  }
  return pass;
}

/** #1441: a `matchBy` target's match table for one pass: its live records'
 *  ids and match values, indexed on the value. */
export function matchTableName(
  jobId: string,
  index: number,
  pass: string
): string {
  return `${stagingTableName(jobId)}_m${Math.floor(index)}_${passSuffix(pass)}`;
}

/** #1441: the keys a pass sent to a `matchBy` target that matched no record. */
export function unmatchedTableName(
  jobId: string,
  index: number,
  pass: string
): string {
  return `${stagingTableName(jobId)}_u${Math.floor(index)}_${passSuffix(pass)}`;
}

function stagingIdent(table: string): string {
  return `${quoteIdent(BULK_TRANSFORM_STAGING_SCHEMA)}.${quoteIdent(table)}`;
}

/** #1417: the job was cancelled while its compute statement ran. */
export class BulkTransformCancelledError extends Error {
  constructor() {
    super("The job was cancelled while it computed, so nothing was written.");
    this.name = "BulkTransformCancelledError";
  }
}

export interface ComputeStagingOptions {
  jobId: string;
  sourceConnectorEntityId: string;
  organizationId: string;
  /** The projection, as stored on the job. */
  expression: string;
  keyField?: string;
  /** Keep one row per keyField (greatest entity_record_id), as a write to
   *  another entity by key needs; after the window has seen every row. */
  dedupeByKey: boolean;
  whereSqlFragment?: string;
  /** Called with the compute's backend pid before the statement starts, and
   *  with null before the connection closes, so a cancel can never reach a
   *  backend the compute no longer runs on. */
  onBackendPid?: (pid: number | null) => void;
  /** True when the job's cancel watchdog cancelled the statement. */
  wasCancelled?: () => boolean;
  /** The statement_timeout; defaults to BULK_TRANSFORM_COMPUTE_TIMEOUT_MS. */
  timeoutMs?: number;
}

function describeLimit(ms: number): string {
  return ms >= 60_000
    ? `${Math.round(ms / 60_000)}-minute`
    : `${Math.max(1, Math.round(ms / 1000))}-second`;
}

const isQueryCanceled = (err: unknown): boolean =>
  (err as { code?: string } | null)?.code === "57014";

/**
 * #1417: whether an error means the connection itself is gone: the server
 * ended the session (SQLSTATE class 57P, such as `pg_terminate_backend`'s
 * 57P01, or a connection exception, class 08), or the client saw the socket
 * close. Such a connection gets no ROLLBACK: its transaction ended with the
 * session, and the client would only reconnect to send it.
 */
const isConnectionLost = (err: unknown): boolean => {
  const code = (err as { code?: string } | null)?.code ?? "";
  return (
    code.startsWith("57P") ||
    code.startsWith("08") ||
    code === "CONNECTION_CLOSED" ||
    code === "CONNECTION_DESTROYED" ||
    code === "CONNECTION_ENDED" ||
    code === "ECONNRESET" ||
    code === "EPIPE"
  );
};

export class BulkTransformService {
  /**
   * Pre-flight: run an EXPLAIN against the SELECT that the processor
   * will eventually execute, with a `LIMIT 1` so it touches as little
   * as possible. Surfaces PG syntax / type errors as a typed throw
   * (`BULK_JOB_EXPRESSION_INVALID`) before the job is enqueued.
   *
   * The tool calls this from its pre-flight; integration tests in
   * slice 6 verify the EXPLAIN catches malformed expressions.
   */
  static async explainExpression(
    sourceConnectorEntityId: string,
    organizationId: string,
    expression: string
  ): Promise<void> {
    const sourceTable = quoteIdent(
      wideTableRepo.tableName(sourceConnectorEntityId)
    );
    const orgLit = `'${organizationId.replace(/'/g, "''")}'`;
    // #1417: a projection's rules; a window is allowed here (EXPLAIN plans
    // it), and the job computes it over the whole source.
    parseTransformProjection(expression);
    const selectText =
      `SELECT ${fenceSql(expression)} FROM ${sourceTable} ` +
      `WHERE "organization_id" = ${orgLit} LIMIT 1`;
    assertTransformSql(
      selectText,
      wideTableRepo.tableName(sourceConnectorEntityId)
    );
    // #1370: the platform scope, so the expression resolves functions as
    // sql_query does.
    await executeWithPlatformScope(organizationId, `EXPLAIN ${selectText}`);
  }

  /**
   * Pre-flight cast check for #99's `constant`-kind writes. Returns
   * `true` if PG can cast the value to the target column's pgType,
   * `false` otherwise. Uses a parameterized `SELECT $1::<pgType>`
   * round-trip — cheap (no rows, no plan).
   *
   * `pgType` comes from `wideTableStatementCache` (`columns[].pgType`),
   * which sources it from `wide_table_columns` — safe to `sql.raw`.
   * `value` is bound as a parameter so the agent's literal can't
   * inject SQL.
   */
  static async canCastConstant(
    value: unknown,
    pgType: string
  ): Promise<boolean> {
    try {
      await db.execute(
        sql`SELECT ${value as never}::${sql.raw(pgType)} AS _check`
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Count the source rows a job will process: the org's rows in the source
   * wide table, narrowed by the job's `sourceFilter` fragment when it has one
   * (#671). Drives the processor's `totalRecords` and the tool's
   * `expectedRecords` (its message, ETA and max-records guard).
   */
  static async countSourceRows(
    sourceConnectorEntityId: string,
    organizationId: string,
    whereSqlFragment?: string
  ): Promise<number> {
    const tableName = quoteIdent(
      wideTableRepo.tableName(sourceConnectorEntityId)
    );
    const scope = { sourceConnectorEntityId, organizationId, whereSqlFragment };
    const countSql =
      `SELECT COUNT(*)::bigint AS count FROM ${tableName} ` +
      sourceWhere(scope);
    assertSourceSql(countSql, scope);
    const result = await executeWithPlatformScope(organizationId, countSql);
    const rows = result as unknown as Array<{ count: string | number }>;
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * Read one batch's source rows + projected aliases (#99 slice 4).
   *
   * Slice 4 (#99) split the prior INSERT-SELECT into two stages:
   * `runBatch` now SELECTs the source batch with the agent's
   * projection applied, returning one row per source record. The
   * processor's per-target fan-out (via
   * `BulkTransformService.upsertSuccesses`) is what actually writes to
   * the wide table(s) — that's how the same job can land values into
   * N target columns spanning K target entities.
   *
   * Each returned row has:
   *   - `__src_key`: the source row's keyField value as text (the
   *     upsert key on every target's wide table).
   *   - `__source_row`: a JSON object containing every source column,
   *     so `valueFrom.kind === "source_column"` writes can look up
   *     values without a second query.
   *   - …the projection's `AS aliases` as top-level fields, consumed
   *     by `valueFrom.kind === "sql_alias"` writes.
   *
   * `batch_deduped` is the last-wins dedupe of `batch` by keyField
   * (NEO-style sources can repeat one asteroid across close-approach
   * rows; dedupe avoids PG 21000 in the downstream UPSERT), when
   * `dedupeByKey`; otherwise every row of the page (#1418).
   */
  static async runBatch(opts: BulkTransformBatchOptions): Promise<{
    rowsCommitted: number;
    rows: Array<Record<string, unknown>>;
    /** #671: the keyset cursor for the next page (undefined when empty). */
    lastEntityRecordId?: string;
  }> {
    // #1418: without a key (every write targets the source) a row's key is
    // its own record id; without dedupe every row of the page is returned.
    const keyExpr =
      opts.keyField !== undefined
        ? quoteIdent(opts.keyField)
        : `"entity_record_id"`;
    if (opts.dedupeByKey && opts.keyField === undefined) {
      throw new Error("bulk_transform runBatch: dedupeByKey needs a keyField");
    }

    // The agent's projection — passed through to the SELECT verbatim.
    // The pre-flight EXPLAIN already validated each segment as a legal
    // PG expression with a usable alias; here we just splice.
    const projection = opts.expression.trim();
    // #1370: the tool's one-row-at-a-time rule, again at run time, so a job
    // queued before it (or by another path) can't run a window or aggregate
    // page by page and write values that restart at every page.
    if (projection.length > 0) parsePortalSqlExpression(projection, "target");
    const projectionClause =
      projection.length > 0 ? `, ${fenceSql(projection)}` : "";

    // #671: the batch is the filtered source page, checked standalone first.
    const batchSql = sourcePageSql(opts);
    const runBatchGroup = dedupeGroupSql(
      `${keyExpr}::text`,
      `"entity_record_id"::text`
    );
    const selectSql =
      `WITH batch AS (${batchSql}), ` +
      `batch_deduped AS (` +
      (opts.dedupeByKey
        ? `  SELECT DISTINCT ON (${runBatchGroup}) * FROM batch ` +
          `  ORDER BY ${runBatchGroup}, "entity_record_id" DESC`
        : `  SELECT * FROM batch`) +
      `) ` +
      `SELECT ${keyExpr}::text AS "__src_key", ` +
      `row_to_json(batch_deduped.*) AS "__source_row", ` +
      // #671: the keyset cursor, as its own server column.
      `batch_deduped."entity_record_id"::text AS "__cursor"` +
      projectionClause +
      // #671: in keyset order, so the last row carries the next cursor. The
      // dedupe keeps each key's greatest entity_record_id, so the batch's
      // greatest one always survives it.
      ` FROM batch_deduped ORDER BY "entity_record_id"`;

    assertTransformSql(
      selectSql,
      wideTableRepo.tableName(opts.sourceConnectorEntityId)
    );
    // #671: each framing column exactly once, so the projection can't shadow one.
    assertFramingAliasesOnce(parsePortalSql(selectSql));
    const result = await executeWithPlatformScope(
      opts.organizationId,
      selectSql
    );
    const rows = Array.isArray(result)
      ? (result as unknown as Array<Record<string, unknown>>)
      : [];
    const last = rows[rows.length - 1]?.["__cursor"];
    return {
      rowsCommitted: rows.length,
      rows,
      lastEntityRecordId: typeof last === "string" ? last : undefined,
    };
  }

  /**
   * #1417: a whole-source transform's compute phase. Evaluates the projection
   * once over every filtered source row, in one statement (one snapshot), into
   * the job's unlogged staging table, so a window sees the whole source rather
   * than a page. Runs on a dedicated connection, under the platform scope and
   * a statement timeout, with the same gate as `runBatch`: the inner SELECT is
   * checked standalone, and only server-built text wraps it. A retry
   * recomputes into a fresh table; a failure leaves none.
   */
  static async computeStaging(
    opts: ComputeStagingOptions
  ): Promise<{ stagedRows: number; computeMs: number }> {
    const startedAt = Date.now();
    if (opts.dedupeByKey && opts.keyField === undefined) {
      throw new Error(
        "bulk_transform computeStaging: dedupeByKey needs a keyField"
      );
    }
    // A window over tied ORDER BY values breaks the tie on the record id,
    // so the values don't depend on the plan; the rewrite is checked again.
    const projection = tiebreakTransformWindows(opts.expression.trim());
    const keyExpr =
      opts.keyField !== undefined
        ? quoteIdent(opts.keyField)
        : `"entity_record_id"`;

    const sourceTable = quoteIdent(
      wideTableRepo.tableName(opts.sourceConnectorEntityId)
    );
    const sourceSql = `SELECT * FROM ${sourceTable} ${sourceWhere(opts)}`;
    assertSourceSql(sourceSql, opts);
    const selectSql =
      `WITH batch AS (${sourceSql}) ` +
      `SELECT ${keyExpr}::text AS "__src_key", ` +
      `row_to_json(batch.*) AS "__source_row", ` +
      `batch."entity_record_id"::text AS "__cursor", ` +
      `${fenceSql(projection)} FROM batch`;
    assertTransformSql(
      selectSql,
      wideTableRepo.tableName(opts.sourceConnectorEntityId)
    );
    assertFramingAliasesOnce(parsePortalSql(selectSql));
    // The window has seen every row; only then keep the last row per key.
    const stagedGroup = dedupeGroupSql(`"__src_key"`, `"__cursor"`);
    const stagedSql = opts.dedupeByKey
      ? `SELECT DISTINCT ON (${stagedGroup}) * FROM (${selectSql}) computed ` +
        `ORDER BY ${stagedGroup}, "__cursor" DESC`
      : selectSql;

    const staging = stagingRelation(opts.jobId);
    const timeoutMs = opts.timeoutMs ?? BULK_TRANSFORM_COMPUTE_TIMEOUT_MS;
    // Its own connection, not a pooled one: a terminated session leaves
    // state on its connection that would fail the pool's next query.
    const conn = openDedicatedConnection();
    try {
      const [{ pid }] = await conn.unsafe<Array<{ pid: number }>>(
        "SELECT pg_backend_pid() AS pid"
      );
      opts.onBackendPid?.(pid);
      await conn.unsafe("BEGIN");
      try {
        await conn.unsafe(
          `SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`
        );
        // The cancel watchdog signals this backend only while it carries
        // the job's tag, which the transaction's end reverts.
        await conn.unsafe(
          `SET LOCAL application_name = '${computeApplicationName(opts.jobId)}'`
        );
        for (const statement of platformScopeStatements(opts.organizationId)) {
          await conn.unsafe(statement);
        }
        await conn.unsafe(`DROP TABLE IF EXISTS ${staging}`);
        await conn.unsafe(`CREATE UNLOGGED TABLE ${staging} AS ${stagedSql}`);
        await conn.unsafe(
          `ALTER TABLE ${staging} ADD PRIMARY KEY ("__cursor")`
        );
        const [{ n }] = await conn.unsafe<Array<{ n: number }>>(
          `SELECT count(*)::int AS n FROM ${staging}`
        );
        await conn.unsafe(`DROP VIEW pg_temp.${PERIOD_VIEW}`);
        await conn.unsafe("COMMIT");
        return { stagedRows: n, computeMs: Date.now() - startedAt };
      } catch (err) {
        if (!isConnectionLost(err)) {
          await conn.unsafe("ROLLBACK").catch(() => undefined);
        }
        if (isQueryCanceled(err)) {
          if (opts.wasCancelled?.()) throw new BulkTransformCancelledError();
          if (/statement timeout/i.test((err as Error).message)) {
            throw new UnrecoverableError(
              `The computation ran longer than its ${describeLimit(timeoutMs)} limit, so nothing was written. Narrow the source with a filter, or simplify the expression.`
            );
          }
        }
        throw err;
      }
    } finally {
      opts.onBackendPid?.(null);
      await conn.end({ timeout: 5 }).catch(() => undefined);
    }
  }

  /**
   * #1417: one keyset page of a job's staged rows, in `__cursor`
   * (entity_record_id) order, with the framing columns `runBatch` returns,
   * so the fan-out takes either. Server-built SQL over the job's own table.
   */
  static async readStagedPage(opts: {
    jobId: string;
    afterEntityRecordId?: string;
    batchSize: number;
  }): Promise<{
    rows: Array<Record<string, unknown>>;
    lastEntityRecordId?: string;
  }> {
    const after =
      opts.afterEntityRecordId !== undefined
        ? `WHERE "__cursor" > ${literal(opts.afterEntityRecordId)} `
        : "";
    const result = await db.execute(
      sql.raw(
        `SELECT * FROM ${stagingRelation(opts.jobId)} ${after}` +
          `ORDER BY "__cursor" LIMIT ${Math.floor(opts.batchSize)}`
      )
    );
    const rows = Array.isArray(result)
      ? (result as unknown as Array<Record<string, unknown>>)
      : [];
    const last = rows[rows.length - 1]?.["__cursor"];
    return {
      rows,
      lastEntityRecordId: typeof last === "string" ? last : undefined,
    };
  }

  /** #1417: drop a job's staging table. Never throws: cleanup is best-effort,
   *  and the hourly sweep catches what this misses. */
  static async dropStaging(jobId: string): Promise<void> {
    try {
      await db.execute(
        sql.raw(`DROP TABLE IF EXISTS ${stagingRelation(jobId)}`)
      );
    } catch (err) {
      logger.warn({ jobId, err }, "Could not drop a bulk transform's staging");
    }
  }

  /**
   * Read a paged window of source rows (#85 Phase 4). The
   * tool-dispatch processor calls this per batch to seed the
   * dispatcher's input; for each row, the dispatcher passes the row
   * + the keyField value to the tool's execute.
   */
  static async fetchSourceBatch(
    opts: FetchSourceBatchOptions
  ): Promise<Array<Record<string, unknown>>> {
    // #671: the same filtered, checked source page `runBatch` uses.
    const selectSql = sourcePageSql(opts);
    const result = await executeWithPlatformScope(
      opts.organizationId,
      selectSql
    );
    return Array.isArray(result)
      ? (result as unknown as Array<Record<string, unknown>>)
      : [];
  }

  /**
   * UPSERT dispatcher successes into the target wide table (#85
   * Phase 4). Each success contributes one target row keyed by
   * `source_id`. The success's `value` provides the per-row c_*
   * column payload.
   *
   * This SQL — like `runBatch` — is a Phase 4 scaffold; the smoke
   * test in slice 4 exercises it against a real wide table.
   */
  static async upsertSuccesses(
    opts: UpsertSuccessesOptions
  ): Promise<UpsertSuccessesResult> {
    if (opts.successes.length === 0) {
      return { droppedKeys: [] };
    }
    const targetTable = quoteIdent(
      wideTableRepo.tableName(opts.targetConnectorEntityId)
    );
    const orgLit = `'${opts.organizationId.replace(/'/g, "''")}'`;
    const now = Date.now();

    // Dedupe successes by sourceKey, keeping the LAST occurrence.
    // PG's `ON CONFLICT DO UPDATE` rejects two rows with the same
    // conflict-target in one statement (error 21000). When the source
    // has duplicate keyField values — e.g., the NASA NEO entity where
    // a single asteroid can appear in multiple close-approach rows
    // sharing one `c_id` — the dispatcher produces multiple successes
    // for the same sourceKey. We collapse those before INSERT,
    // last-wins, and log the count so the agent knows.
    const dedupedMap = new Map<
      string,
      { sourceKey: string; value: Record<string, unknown> }
    >();
    for (const s of opts.successes) {
      dedupedMap.set(s.sourceKey, s);
    }
    const successes = Array.from(dedupedMap.values());
    const duplicatesCollapsed = opts.successes.length - successes.length;
    if (duplicatesCollapsed > 0) {
      logger.warn(
        {
          jobId: opts.jobId,
          duplicatesCollapsed,
          inputSuccesses: opts.successes.length,
          afterDedupe: successes.length,
        },
        "bulk_transform upsertSuccesses: duplicate keyField values in batch — collapsed, last-wins"
      );
    }

    // The c_* columns the (deduped) batch writes. Tools that return varying
    // shapes get NULLs for missing columns (documented in spec § Risks).
    const { cols, droppedKeys, pgTypeByColumn, normalizedKeyByColumn } =
      await resolveWriteColumns(
        opts.targetConnectorEntityId,
        successes.map((s) => s.value),
        opts.jobId
      );

    // Edge case: every key was unknown. Skip the INSERT entirely —
    // nothing to write. The job still reports success at the dispatch
    // layer; the droppedKeys field surfaces the discrepancy.
    if (cols.length === 0) {
      return { droppedKeys };
    }

    // Wide-table `entity_record_id` is a FK to `entity_records.id`,
    // so we can't just `gen_random_uuid()` for it. Mirror runBatch's
    // CTE pattern: upsert entity_records first (partial unique index
    // on (connector_entity_id, source_id) WHERE deleted IS NULL),
    // then upsert the wide table referencing the returned ids.
    const targetEntityIdLit = `'${opts.targetConnectorEntityId.replace(/'/g, "''")}'`;
    const userIdLit = `'${opts.userId.replace(/'/g, "''")}'`;
    const sourcePortalIdLit =
      opts.sourcePortalId === null
        ? "NULL"
        : `'${opts.sourcePortalId.replace(/'/g, "''")}'`;

    // VALUES list for the input rows CTE: one row per success.
    const colAliases = ["src_id", ...cols.map((_, i) => `v_${i}`)];
    const valuesTuples = successes
      .map(
        (s) =>
          `(${valueLiteral(s.sourceKey)}, ${cols
            .map((c) => valueLiteral(s.value[c]))
            .join(", ")})`
      )
      .join(", ");

    const wideColList = [
      `"entity_record_id"`,
      `"organization_id"`,
      `"synced_at"`,
      `"is_valid"`,
      `"source_id"`,
      ...cols.map((c) => quoteIdent(c)),
    ].join(", ");

    const wideValueList = [
      `ur."id"`,
      `${orgLit}`,
      `${now}`,
      `true`,
      `ur."source_id"`,
      // Explicit per-column cast — `v_${i}` lives in the input_rows
      // VALUES CTE as a text literal; PG won't implicitly cast text
      // to numeric/bigint/boolean/timestamp/etc. on INSERT. Falls
      // back to `text` (no-op) when a column's pgType is unknown.
      ...cols.map((c, i) => `ir."v_${i}"::${pgTypeByColumn.get(c) ?? "text"}`),
    ].join(", ");

    const setClause = cols
      .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
      .concat([`"synced_at" = EXCLUDED."synced_at"`])
      .join(", ");

    const dataPatch = dataPatchExpr(
      cols,
      normalizedKeyByColumn,
      pgTypeByColumn,
      "ir"
    );
    const sqlText =
      `WITH input_rows(${colAliases.map((a) => `"${a}"`).join(", ")}) AS (` +
      `  VALUES ${valuesTuples}` +
      `), ` +
      `upserted_records AS (` +
      `  INSERT INTO "entity_records" (` +
      `    "id", "organization_id", "connector_entity_id", "data", "source_id", ` +
      `    "checksum", "synced_at", "origin", "source_portal_id", "is_valid", ` +
      `    "created", "created_by"` +
      `  ) ` +
      `  SELECT ` +
      `    gen_random_uuid(), ` +
      `    ${orgLit}, ` +
      `    ${targetEntityIdLit}, ` +
      `    ${dataPatch}, ` +
      `    "src_id"::text, ` +
      `    md5("src_id"::text || '|' || ${now}::text), ` +
      `    ${now}, ` +
      `    'portal'::entity_record_origin, ` +
      `    ${sourcePortalIdLit}, ` +
      `    true, ` +
      `    ${now}, ` +
      `    ${userIdLit} ` +
      `  FROM input_rows ir ` +
      `  ON CONFLICT ("connector_entity_id", "source_id") WHERE "deleted" IS NULL DO UPDATE SET ` +
      `    "data" = COALESCE("entity_records"."data", '{}'::jsonb) || EXCLUDED."data", ` +
      `    "synced_at" = EXCLUDED."synced_at", ` +
      `    "updated" = EXCLUDED."created", ` +
      `    "updated_by" = EXCLUDED."created_by" ` +
      `  RETURNING "id", "source_id"` +
      `) ` +
      `INSERT INTO ${targetTable} (${wideColList}) ` +
      `SELECT ${wideValueList} ` +
      `FROM upserted_records ur ` +
      `JOIN input_rows ir ON ir."src_id"::text = ur."source_id" ` +
      `ON CONFLICT ("entity_record_id") DO UPDATE SET ${setClause}`;

    await wideTableRepo.markRowsOfDeletedRecordsForKeys(
      opts.targetConnectorEntityId,
      successes.map((s) => s.sourceKey)
    );
    await db.execute(sql.raw(sqlText));
    return { droppedKeys };
  }

  /**
   * #1422: per target, the records a bulk transform added and the existing
   * ones it filled, counted when the job ends from the records themselves:
   * added were created since the job row was, filled existed before it and
   * were updated since. The job locks its targets while it runs (`JOB_LOCK_
   * SCOPES`), so no other writer touches them in that window. Counting the
   * records rather than each batch's writes keeps a key repeated across
   * batches, and an attempt's retry, from reading a record the job added as
   * one it filled. A target with no such record is absent.
   */
  static async targetWriteCounts(
    organizationId: string,
    jobId: string,
    ids: string[]
  ): Promise<Map<string, { filled: number; added: number }>> {
    if (ids.length === 0) return new Map();
    const rows = (await db.execute(sql`
      WITH job AS (SELECT "created" FROM "jobs" WHERE "id" = ${jobId})
      SELECT er."connector_entity_id" AS "id",
        count(*) FILTER (WHERE er."created" >= job."created")::int AS "added",
        count(*) FILTER (
          WHERE er."created" < job."created" AND er."updated" >= job."created"
        )::int AS "filled"
      FROM "entity_records" er, job
      WHERE er."organization_id" = ${organizationId}
        AND er."connector_entity_id" IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `
        )})
        AND er."deleted" IS NULL
        AND (er."created" >= job."created" OR er."updated" >= job."created")
      GROUP BY er."connector_entity_id"
    `)) as unknown as Array<{ id: string; added: number; filled: number }>;
    return new Map(
      rows.map((r) => [
        String(r.id),
        { filled: Number(r.filled), added: Number(r.added) },
      ])
    );
  }

  /**
   * #1422: the labels of a job's target entities, read in its organization.
   * A deleted entity still names what was written to it; an id with no row
   * in the organization is left out, and the caller falls back to the id.
   */
  static async targetLabels(
    organizationId: string,
    ids: string[]
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ id: connectorEntities.id, label: connectorEntities.label })
      .from(connectorEntities)
      .where(
        and(
          inArray(connectorEntities.id, ids),
          eq(connectorEntities.organizationId, organizationId)
        )
      );
    return new Map(rows.map((r) => [r.id, r.label]));
  }

  /**
   * #1418: write values onto the job's source entity, each to the record it
   * was computed from, by entity_record_id. A record is written only while it
   * is live and belongs to this entity and organization; anything else is
   * skipped and counted, never inserted. The record's identity and provenance
   * (`source_id`, `origin`, `created_by`, `source_portal_id`, validation)
   * are untouched; `updated`, `updated_by` and `synced_at` are set, and the
   * written values are merged into `data` under their field keys, so a
   * revalidation keeps them (`dataPatchExpr`). The wide row is upserted, so a record missing one gets it, and an
   * existing row keeps every column it isn't given.
   */
  static async updateInPlace(
    opts: UpdateInPlaceOptions
  ): Promise<UpdateInPlaceResult> {
    if (opts.successes.length === 0) {
      return {
        rowsUpdated: 0,
        rowsSkipped: 0,
        skippedRecordIds: [],
        droppedKeys: [],
      };
    }
    const ids = new Set(opts.successes.map((s) => s.recordId));
    if (ids.size !== opts.successes.length) {
      throw new Error(
        "bulk_transform updateInPlace: a record was given more than once in one batch"
      );
    }
    const { cols, droppedKeys, pgTypeByColumn, normalizedKeyByColumn } =
      await resolveWriteColumns(
        opts.connectorEntityId,
        opts.successes.map((s) => s.value),
        opts.jobId
      );
    if (cols.length === 0) {
      return {
        rowsUpdated: 0,
        rowsSkipped: 0,
        skippedRecordIds: [],
        droppedKeys,
      };
    }

    const table = quoteIdent(wideTableRepo.tableName(opts.connectorEntityId));
    const orgLit = valueLiteral(opts.organizationId);
    const entityLit = valueLiteral(opts.connectorEntityId);
    const userLit = valueLiteral(opts.userId);
    const now = Date.now();
    const colAliases = ["rid", ...cols.map((_, i) => `v_${i}`)];
    const valuesTuples = opts.successes
      .map(
        (s) =>
          `(${valueLiteral(s.recordId)}, ${cols
            .map((c) => valueLiteral(s.value[c]))
            .join(", ")})`
      )
      .join(", ");
    const wideColList = [
      `"entity_record_id"`,
      `"organization_id"`,
      `"synced_at"`,
      `"is_valid"`,
      `"source_id"`,
      ...cols.map((c) => quoteIdent(c)),
    ].join(", ");
    const wideValueList = [
      `ur."id"`,
      orgLit,
      `${now}`,
      `ur."is_valid"`,
      `ur."source_id"`,
      ...cols.map((c, i) => `ir."v_${i}"::${pgTypeByColumn.get(c) ?? "text"}`),
    ].join(", ");
    const setClause = cols
      .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
      .concat([`"synced_at" = EXCLUDED."synced_at"`])
      .join(", ");

    const dataPatch = dataPatchExpr(
      cols,
      normalizedKeyByColumn,
      pgTypeByColumn,
      "ir"
    );
    const sqlText =
      `WITH input_rows(${colAliases.map((a) => `"${a}"`).join(", ")}) AS (` +
      `  VALUES ${valuesTuples}` +
      `), ` +
      `updated_records AS (` +
      `  UPDATE "entity_records" er SET ` +
      `    "data" = COALESCE(er."data", '{}'::jsonb) || ${dataPatch}, ` +
      `    "synced_at" = ${now}, "updated" = ${now}, "updated_by" = ${userLit} ` +
      `  FROM input_rows ir ` +
      `  WHERE er."id" = ir."rid" ` +
      `    AND er."organization_id" = ${orgLit} ` +
      `    AND er."connector_entity_id" = ${entityLit} ` +
      `    AND er."deleted" IS NULL ` +
      `  RETURNING er."id", er."source_id", er."is_valid"` +
      `) ` +
      `INSERT INTO ${table} (${wideColList}) ` +
      `SELECT ${wideValueList} ` +
      `FROM updated_records ur ` +
      `JOIN input_rows ir ON ir."rid" = ur."id" ` +
      `ON CONFLICT ("entity_record_id") DO UPDATE SET ${setClause} ` +
      `RETURNING "entity_record_id"`;

    const written = (await db.execute(sql.raw(sqlText))) as unknown as Array<{
      entity_record_id: string;
    }>;
    const writtenIds = new Set(written.map((r) => String(r.entity_record_id)));
    const skippedRecordIds = [...ids].filter((id) => !writtenIds.has(id));
    return {
      rowsUpdated: written.length,
      rowsSkipped: skippedRecordIds.length,
      skippedRecordIds,
      droppedKeys,
    };
  }

  /**
   * #1441: for each `matchBy` target, a snapshot of its live records in the
   * job's organization, `(entity_record_id, k)` with a btree on `k`, and an
   * empty table for the keys that match none. A blank text value or a NULL is
   * left out, so it never matches. The job locks its targets and can't write
   * a match column, so the snapshot holds for the whole job. Runs on a
   * dedicated connection under a statement timeout, in one transaction: a
   * failure leaves no table, and a retry rebuilds them. The column was
   * checked against the target's wide columns at pre-flight.
   */
  static async buildMatchTables(opts: BuildMatchTablesOptions): Promise<void> {
    if (opts.matchBy.length === 0) return;
    const timeoutMs = opts.timeoutMs ?? BULK_TRANSFORM_COMPUTE_TIMEOUT_MS;
    const orgLit = valueLiteral(opts.organizationId);
    const conn = openDedicatedConnection();
    try {
      const [{ pid }] = await conn.unsafe<Array<{ pid: number }>>(
        "SELECT pg_backend_pid() AS pid"
      );
      opts.onBackendPid?.(pid);
      await conn.unsafe("BEGIN");
      try {
        await conn.unsafe(
          `SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`
        );
        await conn.unsafe(
          `SET LOCAL application_name = '${computeApplicationName(opts.jobId)}'`
        );
        for (const [i, entry] of opts.matchBy.entries()) {
          const match = stagingIdent(matchTableName(opts.jobId, i, opts.pass));
          const unmatched = stagingIdent(
            unmatchedTableName(opts.jobId, i, opts.pass)
          );
          const col = quoteIdent(entry.column);
          const present =
            entry.pgType === "text"
              ? `${col} ~ '[^${BLANK_KEY_CLASS}]'`
              : `${col} IS NOT NULL`;
          await conn.unsafe(`DROP TABLE IF EXISTS ${match}, ${unmatched}`);
          await conn.unsafe(
            `CREATE UNLOGGED TABLE ${match} AS ` +
              `SELECT "entity_record_id", ${col} AS "k" ` +
              `FROM ${quoteIdent(wideTableRepo.tableName(entry.targetConnectorEntityId))} ` +
              `WHERE "organization_id" = ${orgLit} AND "deleted" IS NULL AND ${present}`
          );
          await conn.unsafe(`CREATE INDEX ON ${match} ("k")`);
          await conn.unsafe(
            `CREATE UNLOGGED TABLE ${unmatched} ("k" text PRIMARY KEY)`
          );
        }
        await conn.unsafe("COMMIT");
      } catch (err) {
        if (!isConnectionLost(err)) {
          await conn.unsafe("ROLLBACK").catch(() => undefined);
        }
        if (isQueryCanceled(err)) {
          if (opts.wasCancelled?.()) throw new BulkTransformCancelledError();
          if (/statement timeout/i.test((err as Error).message)) {
            throw new UnrecoverableError(
              `Reading the records to match ran longer than its ${describeLimit(timeoutMs)} limit, so nothing was written.`
            );
          }
        }
        throw err;
      }
    } finally {
      opts.onBackendPid?.(null);
      await conn.end({ timeout: 5 }).catch(() => undefined);
    }
  }

  /**
   * #1441: fill a target's records whose match column equals a batch's keys,
   * from its match table. Every record a key matches is written; a key that
   * matches none writes nothing and is kept, once per job, in the unmatched
   * table. Never inserts a record, and keeps each record's identity and
   * provenance, as `updateInPlace` does. A key repeated in the batch keeps its
   * last value. Text compares exactly; a number column compares as numbers,
   * so its keys must pass `isNumericKey` (the caller fails the rest).
   */
  static async fillByColumn(
    opts: FillByColumnOptions
  ): Promise<FillByColumnResult> {
    const byKey = new Map<string, Record<string, unknown>>();
    for (const s of opts.successes) byKey.set(s.sourceKey, s.value);
    if (byKey.size === 0) {
      return {
        recordsUpdated: 0,
        keysMatched: 0,
        keysUnmatched: 0,
        droppedKeys: [],
      };
    }
    if (opts.pgType === "numeric") {
      const bad = [...byKey.keys()].find((k) => !isNumericKey(k));
      if (bad !== undefined) {
        throw new Error(
          "bulk_transform fillByColumn: a key for a number column isn't a number"
        );
      }
    }
    const { cols, droppedKeys, pgTypeByColumn, normalizedKeyByColumn } =
      await resolveWriteColumns(
        opts.targetConnectorEntityId,
        [...byKey.values()],
        opts.jobId
      );

    const match = stagingIdent(
      matchTableName(opts.jobId, opts.matchIndex, opts.pass)
    );
    const unmatched = stagingIdent(
      unmatchedTableName(opts.jobId, opts.matchIndex, opts.pass)
    );
    const keyCmp = opts.pgType === "numeric" ? `ir."k"::numeric` : `ir."k"`;
    const colAliases = ["o", "k", ...cols.map((_, i) => `v_${i}`)];
    const valuesTuples = [...byKey.entries()]
      .map(
        ([k, v], o) =>
          `(${[String(o), valueLiteral(k), ...cols.map((c) => valueLiteral(v[c]))].join(", ")})`
      )
      .join(", ");
    // A number column's keys are compared, and kept as unmatched, by value:
    // "7" and "7.0" are one key.
    const unmatchedKey =
      opts.pgType === "numeric"
        ? `trim_scale(ir."k"::numeric)::text`
        : `ir."k"`;
    const head =
      `WITH input_rows(${colAliases.map((a) => `"${a}"`).join(", ")}) AS (` +
      `  VALUES ${valuesTuples}` +
      `), ` +
      `joined AS (` +
      `  SELECT m."entity_record_id" AS "rid", ir.* FROM ${match} m ` +
      `  JOIN input_rows ir ON m."k" = ${keyCmp}` +
      `), ` +
      // One row per record: two keys equal as numbers match the same record,
      // and the last one sent wins, as a repeated key does.
      `matched AS (` +
      `  SELECT DISTINCT ON ("rid") * FROM joined ORDER BY "rid", "o" DESC` +
      `), ` +
      `unmatched_keys AS (` +
      `  INSERT INTO ${unmatched} ("k") ` +
      `  SELECT DISTINCT ${unmatchedKey} FROM input_rows ir ` +
      `  WHERE NOT EXISTS (SELECT 1 FROM joined j WHERE j."k" = ir."k") ` +
      `  ON CONFLICT DO NOTHING` +
      `)`;
    const counts = `SELECT (SELECT count(DISTINCT "k") FROM joined)::int AS "keys_matched"`;

    if (cols.length === 0) {
      // Nothing to write, but the keys still matched or didn't.
      const [row] = (await db.execute(
        sql.raw(`${head} ${counts}`)
      )) as unknown as Array<{ keys_matched: number }>;
      const keysMatched = Number(row?.keys_matched ?? 0);
      return {
        recordsUpdated: 0,
        keysMatched,
        keysUnmatched: byKey.size - keysMatched,
        droppedKeys,
      };
    }

    const table = quoteIdent(
      wideTableRepo.tableName(opts.targetConnectorEntityId)
    );
    const orgLit = valueLiteral(opts.organizationId);
    const entityLit = valueLiteral(opts.targetConnectorEntityId);
    const userLit = valueLiteral(opts.userId);
    const now = Date.now();
    const dataPatch = dataPatchExpr(
      cols,
      normalizedKeyByColumn,
      pgTypeByColumn,
      "mt"
    );
    const wideColList = [
      `"entity_record_id"`,
      `"organization_id"`,
      `"synced_at"`,
      `"is_valid"`,
      `"source_id"`,
      ...cols.map((c) => quoteIdent(c)),
    ].join(", ");
    const wideValueList = [
      `ur."id"`,
      orgLit,
      `${now}`,
      `ur."is_valid"`,
      `ur."source_id"`,
      ...cols.map((c, i) => `mt."v_${i}"::${pgTypeByColumn.get(c) ?? "text"}`),
    ].join(", ");
    const setClause = cols
      .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
      .concat([`"synced_at" = EXCLUDED."synced_at"`])
      .join(", ");
    const sqlText =
      `${head}, ` +
      `updated_records AS (` +
      `  UPDATE "entity_records" er SET ` +
      `    "data" = COALESCE(er."data", '{}'::jsonb) || ${dataPatch}, ` +
      `    "synced_at" = ${now}, "updated" = ${now}, "updated_by" = ${userLit} ` +
      `  FROM matched mt ` +
      `  WHERE er."id" = mt."rid" ` +
      `    AND er."organization_id" = ${orgLit} ` +
      `    AND er."connector_entity_id" = ${entityLit} ` +
      `    AND er."deleted" IS NULL ` +
      `  RETURNING er."id", er."source_id", er."is_valid"` +
      `), ` +
      `wide_rows AS (` +
      `  INSERT INTO ${table} (${wideColList}) ` +
      `  SELECT ${wideValueList} ` +
      `  FROM updated_records ur JOIN matched mt ON mt."rid" = ur."id" ` +
      `  ON CONFLICT ("entity_record_id") DO UPDATE SET ${setClause}` +
      `) ` +
      `${counts}, (SELECT count(*) FROM updated_records)::int AS "records_updated"`;

    const [row] = (await db.execute(sql.raw(sqlText))) as unknown as Array<{
      keys_matched: number;
      records_updated: number;
    }>;
    const keysMatched = Number(row?.keys_matched ?? 0);
    return {
      recordsUpdated: Number(row?.records_updated ?? 0),
      keysMatched,
      keysUnmatched: byKey.size - keysMatched,
      droppedKeys,
    };
  }

  /** #1441: how many distinct keys a `matchBy` target's job sent that
   *  matched no record, and the first ten in order. */
  static async unmatchedSummary(
    jobId: string,
    index: number,
    pass: string
  ): Promise<{ count: number; sample: string[] }> {
    const unmatched = stagingIdent(unmatchedTableName(jobId, index, pass));
    const [count] = (await db.execute(
      sql.raw(`SELECT count(*)::int AS "n" FROM ${unmatched}`)
    )) as unknown as Array<{ n: number }>;
    const sample = (await db.execute(
      sql.raw(`SELECT "k" FROM ${unmatched} ORDER BY "k" LIMIT 10`)
    )) as unknown as Array<{ k: string }>;
    return { count: Number(count?.n ?? 0), sample: sample.map((r) => r.k) };
  }

  /** #1441: drop one pass's match and unmatched tables, never another
   *  pass's. Never throws, as `dropStaging`; the hourly sweep catches what
   *  this misses. */
  static async dropMatchTables(jobId: string, pass: string): Promise<void> {
    try {
      const tables = (await db.execute(sql`
        SELECT tablename::text AS "name" FROM pg_catalog.pg_tables
        WHERE schemaname = ${BULK_TRANSFORM_STAGING_SCHEMA}
          AND tablename ~ ${`^${stagingTableName(jobId)}_[mu][0-9]+_${passSuffix(pass)}$`}
      `)) as unknown as Array<{ name: string }>;
      if (tables.length === 0) return;
      await db.execute(
        sql.raw(
          `DROP TABLE IF EXISTS ${tables.map((t) => stagingIdent(t.name)).join(", ")}`
        )
      );
    } catch (err) {
      logger.warn(
        { jobId, err },
        "Could not drop a bulk transform's match tables"
      );
    }
  }
}
