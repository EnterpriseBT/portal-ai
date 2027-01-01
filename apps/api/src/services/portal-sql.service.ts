/**
 * Portal SQL orchestration.
 *
 * `PortalSqlService.runSqlQuery` runs the SQL of the LLM's `sql_query`
 * tool: every call runs against Postgres inside a `READ ONLY` transaction
 * with a per-call set of temp views named by the curated views' keys.
 *
 * The pipeline:
 *
 *   1. `validatePortalSql` — deny-list + comment/quote-aware multi-statement
 *      scan. Throws `PORTAL_SQL_FORBIDDEN` on violation.
 *   2. `applyImplicitLimit` — wrap with `LIMIT <rowCap + 1>` when the AST
 *      has no top-level aggregation and no explicit LIMIT.
 *   3. Open a transaction, set it `READ ONLY` + `statement_timeout = 30s`,
 *      materialise the per-call view set, execute the LLM SQL.
 *   4. `applyRowCap` → `applyCellCap` → `buildResponse` build the
 *      truncation envelope.
 *
 * The transaction is explicitly rolled back on every code path so the
 * session-scoped temp views are dropped before the connection returns to
 * the pool. (Postgres temp objects are session-lifetime by default, not
 * transaction-lifetime; a rollback is the only path that cleans them up
 * without an explicit `DROP`.)
 */

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import {
  CURATED_VIEW_FILTER_SQL_PREVIEW_ROWS,
  collectFilterFields,
  collectViewFilterFields,
  decodeCursor,
  encodeCursor,
} from "@portalai/core/contracts";
import type { CuratedViewFilterSqlPreviewResponsePayload } from "@portalai/core/contracts";

import { db } from "../db/client.js";
import {
  buildKeysetPredicate,
  buildOrderByClause,
  keysetOrdering,
} from "../db/repositories/entity-records.repository.js";
import { EntityRecordCountCache } from "./entity-record-count.cache.js";
import { readViewSortValue } from "./portal-sql-view-records.util.js";
import {
  pgTypeForColumnDefinitionType,
  ShapeCheckGuard,
} from "./wide-table-reconciler.service.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";
import { createLogger } from "../utils/logger.util.js";
import {
  parseFilterPayload,
  renderFilterGroupToSql,
  escapeLike,
} from "../utils/filter-sql.util.js";
import { resolveColumns } from "../utils/resolve-columns.util.js";
import {
  forgetForRequest,
  memoizeForRequest,
} from "../utils/request-context.util.js";
import { isPgDataException, unwrapPgError } from "../utils/pg-error.util.js";
import { stationViewsRepo } from "../db/repositories/station-views.repository.js";
import { curatedViewsRepo } from "../db/repositories/curated-views.repository.js";
import { connectorEntitiesRepo } from "../db/repositories/connector-entities.repository.js";
import { curatedViewFieldMappingsRepo } from "../db/repositories/curated-view-field-mappings.repository.js";
import { userRolesRepo } from "../db/repositories/user-roles.repository.js";
import { PermissionService } from "./permission.service.js";
import type { PermissionSet } from "./permission-set.js";
import type { CuratedViewSelect } from "../db/schema/zod.js";
import type { OrgRole } from "@portalai/core/models";
import { SORTABLE_COLUMN_TYPES } from "@portalai/core/models";
import type { ResolvedColumn } from "../adapters/adapter.interface.js";
import {
  projectColumnAs,
  wideTableStatementCache,
  type WideTableStatementCache,
  type WideTableCachedColumn,
} from "./wide-table-statement.cache.js";
import { STATEMENT_TIMEOUT_MS } from "@portalai/core/constants";
import { BUILTIN_UNITS } from "@portalai/core/registries";

import {
  assertRelationsAllowed,
  fenceSql,
  STALE_REFERENCE,
  validatePortalSql,
} from "./portal-sql-validation.util.js";
import {
  executionValueError,
  functionTypeError,
  parsePortalSql,
  periodSetError,
  rowSafeStatement,
  type ViewColumnTypes,
} from "./portal-sql-parse.util.js";
import {
  referencedColumns,
  resolveUnits,
  unitTargets,
} from "./portal-sql-result-units.util.js";
import { applyImplicitLimit } from "./portal-sql-limit.util.js";
import {
  orderBySql,
  resolveHandleOrder,
  type ResultColumn,
  type HandleOrder,
} from "./portal-sql-order.util.js";
import { buildViewSql, type HandleView } from "./portal-sql-view.util.js";
import { PortalSqlReaderRoleService } from "./portal-sql-reader-role.service.js";
import { SpatialPredicateCheckService } from "./spatial-predicate-check.service.js";
import { OrganizationTimeZoneService } from "./organization-time-zone.service.js";
import {
  applyPlatformSqlScope,
  PERIOD_VIEW,
} from "../utils/platform-sql-scope.util.js";
import {
  renderViewFilterSql,
  validateViewFilterSql,
} from "./curated-view-filter-sql.util.js";
import {
  PORTAL_SQL_DEFAULTS,
  applyRowCap,
  applyCellCap,
  buildResponse,
  type PortalSqlResponse,
} from "./portal-sql-response.util.js";

/** #1349: the built-in named units, as a VALUES list `_meta_columns` joins. */
const BUILTIN_UNIT_VALUES_SQL = BUILTIN_UNITS.map(
  (u) => `(${quoteLiteral(u.key)}, ${quoteLiteral(u.suffix)})`
).join(", ");

/** #1349: a column's unit label, by `resolveColumnUnit`'s rule: a currency, a
 *  named unit's suffix, or a rate ("USD / sq ft"); null without a unit. */
const META_UNIT_LABEL_SQL =
  `CASE WHEN cd."unit_currency" IS NOT NULL AND COALESCE(bu."suffix", ou."suffix") IS NOT NULL ` +
  `THEN cd."unit_currency" || ' / ' || COALESCE(bu."suffix", ou."suffix") ` +
  `ELSE COALESCE(cd."unit_currency", bu."suffix", ou."suffix") END`;

/** The transaction a portal query runs in. */
type PortalSqlTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A result column as postgres.js describes it: the source relation's OID
 *  and column number are 0 for a computed column. */
interface DescribedResultColumn {
  name: string;
  type: number;
  table?: number;
  number?: number;
}

/** #1349: a result column's type name, and its source column's unit. */
export interface ResultColumnMeta {
  name: string;
  type: string;
  unit: string | null;
  scale: number | null;
  /** The unit's currency, when it is or includes one. */
  currency: string | null;
}

/** Short names for the types `format_type` spells out. */
const TYPE_ALIASES: Record<string, string> = {
  "timestamp with time zone": "timestamptz",
  "timestamp without time zone": "timestamp",
  "character varying": "varchar",
};

/**
 * #1349: describes a query's result columns in its own session. A column
 * that is a plain reference to an entity view's column (the row description
 * names the view and the column number) takes that column's unit and scale
 * from `_meta_columns`; a computed column (an aggregate, arithmetic) has
 * none, so `SUM(a) + SUM(b)` over two currencies is unitless, never
 * refused. Runs in a savepoint: a failure here leaves the session usable
 * and the columns typed as unknown, without units.
 */
async function describeResultColumns(
  tx: PortalSqlTx,
  fields: DescribedResultColumn[],
  statementSql?: string
): Promise<ResultColumnMeta[]> {
  const fallback = fields.map((f) => ({
    name: f.name,
    type: "unknown",
    unit: null,
    scale: null,
    currency: null,
  }));
  if (fields.length === 0) return [];
  const int = (n: number | undefined) =>
    Number.isInteger(n) && (n as number) >= 0 ? (n as number) : 0;
  const values = fields
    .map(
      (f, i) =>
        `(${i}, ${int(f.type)}::oid, ${int(f.table)}::oid, ${int(f.number)}::int2)`
    )
    .join(", ");
  try {
    const described = (await tx.transaction(async (sp) =>
      sp.execute(
        sql.raw(
          `SELECT r.i, format_type(r.typ, NULL) AS "type", m."scale", m."unit", m."unit_currency"\n` +
            `FROM (VALUES ${values}) r(i, typ, rel, num)\n` +
            `  LEFT JOIN pg_attribute a ON a.attrelid = r.rel AND a.attnum = r.num AND r.num > 0\n` +
            `  LEFT JOIN pg_class c ON c.oid = a.attrelid\n` +
            `  LEFT JOIN "_meta_columns" m\n` +
            `    ON m."entity_key" = c.relname AND m."wide_column_name" = a.attname\n` +
            `ORDER BY r.i`
        )
      )
    )) as Array<{
      i: number;
      type: string | null;
      scale: number | null;
      unit: string | null;
      unit_currency: string | null;
    }>;
    const metas = fields.map((f, i) => {
      const d = described.find((row) => Number(row.i) === i);
      const type = d?.type ?? "unknown";
      return {
        name: f.name,
        type: TYPE_ALIASES[type] ?? type,
        unit: d?.unit ?? null,
        scale: d?.scale ?? null,
        currency: d?.unit_currency ?? null,
      };
    });
    return statementSql
      ? await withFunctionUnits(tx, metas, statementSql)
      : metas;
  } catch {
    return fallback;
  }
}

/**
 * #1370: a number column computed by a library function with a unit rule
 * (`PMT(…, amount)`, `PER_UNIT(rent, area)`) takes the unit the rule gives
 * from the view columns it names (`portal-sql-result-units.util.ts`). Scale
 * stays null: the function's result isn't the column's precision. One
 * `_meta_columns` read, in a savepoint; any failure keeps `metas` as they are.
 */
async function withFunctionUnits(
  tx: PortalSqlTx,
  metas: ResultColumnMeta[],
  statementSql: string
): Promise<ResultColumnMeta[]> {
  const pending = (m: ResultColumnMeta) =>
    m.unit === null && NUMBER_RESULT_TYPES.has(m.type);
  if (!metas.some(pending)) return metas;
  const targets = unitTargets(statementSql, metas.length);
  if (!targets) return metas;
  const refs = referencedColumns(targets);
  if (refs.length === 0) return metas;
  try {
    const values = refs
      .map((r) => `(${quoteLiteral(r.relname)}, ${quoteLiteral(r.column)})`)
      .join(", ");
    const rows = (await tx.transaction(async (sp) =>
      sp.execute(
        sql.raw(
          `SELECT r.rel, r.col, m."unit", m."unit_currency"\n` +
            `FROM (VALUES ${values}) r(rel, col)\n` +
            `  JOIN "_meta_columns" m\n` +
            `    ON m."entity_key" = r.rel AND m."wide_column_name" = r.col`
        )
      )
    )) as Array<{
      rel: string;
      col: string;
      unit: string | null;
      unit_currency: string | null;
    }>;
    const byRef = new Map(
      rows.map((r) => [
        `${r.rel}\u0000${r.col}`,
        { unit: r.unit, currency: r.unit_currency },
      ])
    );
    const units = resolveUnits(targets, (rel, col) =>
      byRef.get(`${rel}\u0000${col}`)
    );
    return metas.map((m, i) =>
      pending(m) && units[i]
        ? { ...m, unit: units[i]!.unit, currency: units[i]!.currency }
        : m
    );
  } catch {
    return metas;
  }
}

/** Result types a unit can label. */
const NUMBER_RESULT_TYPES: ReadonlySet<string> = new Set([
  "numeric",
  "double precision",
  "real",
  "integer",
  "bigint",
  "smallint",
]);

const logger = createLogger({ module: "portal-sql-service" });

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Wide-table columns that never appear in a session view under their
 * raw name. `entity_record_id` is replaced by the `_record_id` synthetic
 * column; `organization_id` is hidden (the table's check pins it to the
 * entity's org, #1470); `synced_at` and `is_valid` are internal bookkeeping.
 *
 * `source_id` IS projected — cross-entity JOINs from the LLM rely on
 * the phase-2 denormalisation that copies it onto every wide table.
 */
const VIEW_HIDDEN_COLUMNS = new Set<string>([
  "entity_record_id",
  "organization_id",
  "synced_at",
  "is_valid",
]);

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Emit a temp view as DROP + CREATE, not CREATE OR REPLACE. On a pooled
 *  connection a prior committed build (org-wide tile vs per-user agent, or a
 *  different user's narrower column set) can leave a same-named temp view with
 *  a different column set; CREATE OR REPLACE then fails ("cannot change name of
 *  view column" / "cannot drop columns from view"). DROP-first is schema-
 *  agnostic. Both statements are DDL — they run before the txn read-only flag.
 *
 *  `barrier` (#1419): run the view's WHERE before any of the caller's
 *  conditions. Postgres otherwise orders them all by cost, and a caller's
 *  condition that fails (`1/n`, a cast) on a row the WHERE hides tells them
 *  about that row. Set it on every view whose WHERE hides rows. The price is
 *  that conditions Postgres doesn't mark leakproof (`&&`, `ILIKE`, `numeric`
 *  comparisons) can't use an index through the view. */
function pushTempView(
  views: string[],
  quotedName: string,
  selectBody: string,
  { barrier }: { barrier: boolean }
): void {
  views.push(`DROP VIEW IF EXISTS ${quotedName}`);
  views.push(
    `CREATE TEMP VIEW ${quotedName}` +
      (barrier ? " WITH (security_barrier = true)" : "") +
      ` AS\n${selectBody}`
  );
}

/**
 * #1248: whose access a SQL session is built with. A `user` is a signed-in
 * caller (every surface before #1248); a `group` is a pin that runs as a
 * group, evaluated with the group's own access and no person present.
 */
export type SessionPrincipal =
  | { type: "user"; userId: string }
  | { type: "group"; groupId: string };

/** #1248: a user principal, the common case. */
export const userPrincipal = (userId: string): SessionPrincipal => ({
  type: "user",
  userId,
});

/** #1248: a principal as a stable string, for memo, handle and scope keys. */
export const principalKey = (p: SessionPrincipal): string =>
  p.type === "user" ? `user:${p.userId}` : `group:${p.groupId}`;

/**
 * #1389: the view a pin of a view or an entity reads as each viewer: the
 * reader's own base on the source's entity, which the pinned view's filter
 * composes over.
 */
export type SourceBase =
  | { kind: "connector_entity"; connectorEntityId: string }
  | { kind: "curated_view"; curatedViewId: string };

/** #1389: a pin's one non-station source. */
export type SessionSource =
  | { kind: "curated_view"; curatedViewId: string }
  | { kind: "connector_entity"; connectorEntityId: string };

/** #1389: the name a source session serves its one view under. */
export const SOURCE_VIEW_KEY = "source";

/**
 * One view a session serves and the columns the principal reads through it.
 * #1389: `alsoFilteredBy` is a reader's base view whose filter applies too
 * (a pin of a view running as each viewer): both filters are ANDed.
 */
export interface GrantedView {
  view: CuratedViewSelect;
  columns: WideTableCachedColumn[];
  alsoFilteredBy?: CuratedViewSelect;
}

/**
 * #1389: what a session is built over: a station's attached views, or one
 * view or entity (a pin of that source), optionally composed over the
 * reader's own base.
 */
export type SessionScope =
  | { kind: "station"; stationId: string }
  | { kind: "source"; source: SessionSource; base?: SourceBase | null };

/** A station scope, the common case. */
export const stationScope = (stationId: string): SessionScope => ({
  kind: "station",
  stationId,
});

/**
 * #1389: a scope as a stable string for memo keys. A station's is its bare
 * id, so station keys are unchanged; a source's names its kind, id and base.
 */
export const scopeKey = (scope: SessionScope): string => {
  if (scope.kind === "station") return scope.stationId;
  const source =
    scope.source.kind === "curated_view"
      ? `view:${scope.source.curatedViewId}`
      : `entity:${scope.source.connectorEntityId}`;
  if (!scope.base) return source;
  const base =
    scope.base.kind === "curated_view"
      ? `view:${scope.base.curatedViewId}`
      : `entity:${scope.base.connectorEntityId}`;
  return `${source}+base:${base}`;
};

/** #1248: per-session choices beyond the principal. */
export interface SessionOptions {
  /**
   * Viewer mode: serve a view the principal reads under a key the pin's SQL
   * names. An alias replaces the station view with that key and never adds
   * one: an unreadable alias drops the key from the session.
   */
  aliases?: ReadonlyArray<{ key: string; curatedViewId: string }>;
  /**
   * #1389: a pin of a view or an entity reads that one source in place of a
   * station's views. Set with a null `stationId`; it rides the session so
   * the pin read, the SQL run and the handle re-run all build the same one.
   */
  source?: { source: SessionSource; base?: SourceBase | null };
}

/**
 * #1389: the scope a SQL call runs over: its station, or the source its
 * session names. Exactly one: both or neither is a server error.
 */
export const scopeOfCall = (
  stationId: string | null | undefined,
  session?: SessionOptions
): SessionScope => {
  if (session?.source && !stationId) {
    return {
      kind: "source",
      source: session.source.source,
      base: session.source.base ?? null,
    };
  }
  if (stationId && !session?.source) return stationScope(stationId);
  throw new ApiError(
    500,
    ApiCode.PORTAL_SQL_FORBIDDEN,
    "a SQL session needs exactly one of a station or a source"
  );
};

/** The alias part of a session key: empty with no aliases, order-free. */
const aliasHash = (opts?: SessionOptions): string => {
  const aliases = opts?.aliases ?? [];
  if (!aliases.length) return "";
  const canonical = aliases
    .map((a) => `${a.key}=${a.curatedViewId}`)
    .sort()
    .join(",");
  return `:a${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`;
};

/**
 * #1248: whose access and which aliases a session runs with, as one stable
 * string. Two executions with the same key build the same session, so a
 * handle, a tile scope or a cache entry keyed by it can't serve one
 * execution's rows to another.
 */
export const sessionExecutionKey = (
  principal: SessionPrincipal,
  opts?: SessionOptions
): string => `${principalKey(principal)}${aliasHash(opts)}${baseKeyPart(opts)}`;

/** #1389: a reader's base on a pin of a view or an entity running as each
 *  viewer. Two readers with different bases never share an execution. */
function baseKeyPart(opts?: SessionOptions): string {
  const base = opts?.source?.base;
  if (!base) return "";
  return base.kind === "curated_view"
    ? `:b:view:${base.curatedViewId}`
    : `:b:entity:${base.connectorEntityId}`;
}

/** #1248: whose access a SQL call runs with when it isn't the caller's own,
 *  carried by the helpers between a pin read and `runSqlQuery`. */
export interface SqlExecutionScope {
  principal?: SessionPrincipal;
  session?: SessionOptions;
}

export interface SessionViewBuild {
  /** CREATE TEMP VIEW DDL strings, one per granted view. */
  views: ReadonlyArray<string>;
  /**
   * View key → temp view name. Today these are equal — the curated view's
   * `key` IS the temp view name. The indirection lets future revisions add
   * a prefix without rewriting callers.
   */
  viewMap: ReadonlyMap<string, string>;
  /** #644: the curated views with a SQL filter, each created under its own
   *  savepoint by {@link openSqlSession}. */
  guardedViews?: ReadonlyArray<GuardedSessionView>;
  /** #1470: the columns of every curated view in the session, so a
   *  statement over any of them can be read by {@link barriersSafeToLift}. */
  viewColumns?: ReadonlyMap<string, ViewColumnTypes>;
  /** #1470: each curated view's entity, whose wide table it reads. */
  viewEntities?: ReadonlyMap<string, string>;
  /** #1419: the curated views that have a `security_barrier` for their row
   *  filter. */
  barrierViews?: ReadonlySet<string>;
}

/**
 * #1419, #1470: the barriered views `cleanedSql` reads, when nothing in it
 * can fail on a row a view hides. Their barriers can then be lifted
 * ({@link OpenSqlSessionOptions.liftBarriersOf}), so the statement's own
 * conditions, and a map tile's `geom && box`, can use the views' indexes.
 * Empty otherwise, and for SQL that doesn't parse.
 *
 * A statement with a spatial condition (a join of two views on one, or a
 * WHERE against a point or envelope built from numbers) qualifies only once
 * {@link SpatialPredicateCheckService} has passed, and only while every wide
 * table it reads holds its geometry columns to the shape checks
 * ({@link ShapeCheckGuard}): the condition then returns on every shape those
 * tables can hold.
 *
 * With `geometryColumn`, that output column must be a real geometry column:
 * the server's condition on it would otherwise parse each value as a shape,
 * and fail on one that isn't.
 */
export async function barriersSafeToLift(
  build: SessionViewBuild,
  cleanedSql: string,
  client: DbClient,
  opts: { geometryColumn?: string } = {}
): Promise<string[]> {
  const barriered = build.barrierViews;
  if (!barriered?.size || !build.viewColumns) return [];
  let safe: ReturnType<typeof rowSafeStatement>;
  try {
    safe = rowSafeStatement(
      parsePortalSql(cleanedSql).statement,
      build.viewColumns
    );
  } catch {
    return [];
  }
  if (!safe) return [];
  if (
    opts.geometryColumn !== undefined &&
    !safe.columns.get(opts.geometryColumn)?.startsWith("geometry")
  ) {
    return [];
  }
  if (safe.spatial) {
    if (!SpatialPredicateCheckService.joinsAllowed()) return [];
    const entities = safe.views.map((view) => build.viewEntities?.get(view));
    if (entities.some((id) => id === undefined)) return [];
    if (!(await ShapeCheckGuard.tablesHeld(entities as string[], client))) {
      return [];
    }
  }
  return [...new Set(safe.views)].filter((view) => barriered.has(view));
}

/**
 * #644: a curated view with a SQL row filter, as the session creates it. A
 * server-built source view (`__src_<n>`: the wide table's columns, with no
 * user text) and the curated view over it,
 * declared `security_invoker` so its body — the author's fragment included —
 * runs with the reader role's privileges. The reader gets column-level SELECT
 * on the source view's columns (`sourceGrants`) and nothing else, so even a
 * fragment the validator missed can't read another relation or call a
 * privileged function.
 */
export interface GuardedSessionView {
  viewId: string;
  viewKey: string;
  /** DROP + CREATE for both views, run under one savepoint. */
  statements: ReadonlyArray<string>;
  /** Run instead when `statements` fail: the curated view with no rows, so a
   *  broken filter fails closed (never widened) and alone. */
  fallback: ReadonlyArray<string>;
  /** The source view first, then the base view when there is one (#1419). */
  sourceGrants: ReadonlyArray<{
    relation: string;
    columns: ReadonlyArray<string>;
  }>;
  /** Why the stored filter couldn't be rendered at all, if it couldn't: the
   *  view is then created from `fallback` and reported degraded. */
  broken?: string;
}

/** #644: the ids spliced into session DDL must be UUIDs. */
function assertSessionIds(
  viewId: string,
  organizationId: string,
  connectorEntityId: string
): void {
  if (!UUID_RE.test(organizationId) || !UUID_RE.test(connectorEntityId)) {
    throw new ApiError(
      500,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `invalid id for curated view ${viewId}`
    );
  }
}

/** #644: what a session view of a curated view projects. `fromSource`: the
 *  `_created` / `_er_id` columns come from a source view rather than a join. */
function viewProjections(
  connectorEntityId: string,
  projectedColumns: ReadonlyArray<string>,
  exposeCreated: boolean,
  fromSource: boolean
): string {
  return [
    `w."entity_record_id" AS "_record_id"`,
    `${quoteLiteral(connectorEntityId)}::text AS "_connector_entity_id"`,
    `w."source_id" AS "source_id"`,
    ...projectedColumns.map((c) => `w.${quoteIdent(c)} AS ${quoteIdent(c)}`),
    ...(exposeCreated
      ? fromSource
        ? [`w."_created"`, `w."_er_id"`]
        : [`r."created" AS "_created"`, `r."id" AS "_er_id"`]
      : []),
  ].join(", ");
}

/** #644: the `entity_records` join behind `_created` / `_er_id`. Its
 *  `r.deleted IS NULL` lets the planner use the partial `(connector_entity_id,
 *  created, id) WHERE deleted IS NULL` index for the keyset sort on creation
 *  time. */
function createdJoinSql(connectorEntityId: string): string {
  return (
    `\n  JOIN "entity_records" r ON r."id" = w."entity_record_id"` +
    ` AND r."connector_entity_id" = ${quoteLiteral(connectorEntityId)}` +
    ` AND r."deleted" IS NULL`
  );
}

/**
 * #644: DROP + CREATE for a session view read straight off the wide table
 * (owner's privileges), with the given WHERE if any. `where` must be
 * server-built: a rendered FilterGroup, or `FALSE`. A SQL fragment never goes
 * here; it goes through {@link buildGuardedViewStatements}. The table holds
 * its entity's organization's live rows only (#1470), so there is no guard.
 */
export function buildTableViewStatements(args: {
  viewId: string;
  viewKey: string;
  connectorEntityId: string;
  organizationId: string;
  projectedColumns: ReadonlyArray<string>;
  exposeCreated?: boolean;
  where?: string;
}): string[] {
  assertSessionIds(args.viewId, args.organizationId, args.connectorEntityId);
  const view = quoteIdent(args.viewKey);
  const exposeCreated = args.exposeCreated ?? false;
  return [
    `DROP VIEW IF EXISTS ${view}`,
    `CREATE TEMP VIEW ${view} AS\n` +
      `  SELECT ${viewProjections(args.connectorEntityId, args.projectedColumns, exposeCreated, false)}\n` +
      `  FROM ${quoteIdent(`er__${args.connectorEntityId}`)} w` +
      (exposeCreated ? createdJoinSql(args.connectorEntityId) : "") +
      (args.where ? `\n  WHERE ${args.where}` : ""),
  ];
}

/**
 * #644: the statements for one {@link GuardedSessionView}. Pure: identifiers
 * are quoted here and ids are checked, so `renderedWhere` (the output of
 * `renderViewFilterSql`, every column a `w."c_…"` on the source view) is the
 * only spliced text.
 */
export function buildGuardedViewStatements(args: {
  viewId: string;
  viewKey: string;
  sourceName: string;
  connectorEntityId: string;
  organizationId: string;
  /** Physical columns the curated view projects. */
  projectedColumns: ReadonlyArray<string>;
  /** Physical columns the filter reads (need not be projected). */
  filterColumns: ReadonlyArray<string>;
  renderedWhere: string;
  /** Also expose the record's `_created` and `_er_id` (the keyset sort on
   *  creation time), joined from `entity_records` in the source view. */
  exposeCreated?: boolean;
  /** #1419: see `pushTempView`. Default true; false only for a session that
   *  runs no caller SQL. */
  barrier?: boolean;
  /** #1419: a second filter that must run before `renderedWhere` (a reader's
   *  own view under a pinned one). It gets its own view and barrier, since
   *  Postgres orders the conditions inside one WHERE by cost. */
  base?: { name: string; renderedWhere: string };
}): GuardedSessionView {
  assertSessionIds(args.viewId, args.organizationId, args.connectorEntityId);
  const exposeCreated = args.exposeCreated ?? false;
  const view = quoteIdent(args.viewKey);
  const source = quoteIdent(args.sourceName);
  const base = args.base && quoteIdent(args.base.name);
  const dataColumns = [
    "entity_record_id",
    "source_id",
    ...new Set([...args.projectedColumns, ...args.filterColumns]),
  ];
  const grantedColumns = exposeCreated
    ? [...dataColumns, "_created", "_er_id"]
    : dataColumns;
  return {
    viewId: args.viewId,
    viewKey: args.viewKey,
    statements: [
      `DROP VIEW IF EXISTS ${view}`,
      ...(base ? [`DROP VIEW IF EXISTS ${base}`] : []),
      `DROP VIEW IF EXISTS ${source}`,
      // The source hides no row (#1470): the table holds its entity's
      // organization's live rows only, and a record's delete deletes its
      // row in the same transaction, so the join to the record table for
      // creation time leaves out nothing either. The filters over it are
      // the barriers.
      `CREATE TEMP VIEW ${source} AS\n` +
        `  SELECT ${[
          ...dataColumns.map((c) => `w.${quoteIdent(c)}`),
          ...(exposeCreated
            ? [`r."created" AS "_created"`, `r."id" AS "_er_id"`]
            : []),
        ].join(", ")}\n` +
        `  FROM ${quoteIdent(`er__${args.connectorEntityId}`)} w` +
        (exposeCreated ? createdJoinSql(args.connectorEntityId) : ""),
      ...(base
        ? [
            `CREATE TEMP VIEW ${base} WITH (security_invoker = true, security_barrier = true) AS\n` +
              `  SELECT ${grantedColumns.map((c) => `w.${quoteIdent(c)}`).join(", ")}\n` +
              `  FROM ${source} w\n` +
              `  WHERE (\n${args.base!.renderedWhere}\n)`,
          ]
        : []),
      `CREATE TEMP VIEW ${view} WITH (security_invoker = true` +
        (args.barrier === false ? "" : ", security_barrier = true") +
        `) AS\n` +
        `  SELECT ${viewProjections(args.connectorEntityId, args.projectedColumns, exposeCreated, true)}\n` +
        `  FROM ${base ?? source} w\n` +
        `  WHERE (\n${args.renderedWhere}\n)`,
    ],
    fallback: buildTableViewStatements({ ...args, where: "FALSE" }),
    sourceGrants: [args.sourceName, ...(args.base ? [args.base.name] : [])].map(
      (relation) => ({ relation, columns: grantedColumns })
    ),
  };
}

/**
 * #643: a stable content hash of a caller's resolved session-view scope. The
 * temp-view DDL (`build.views`) encodes both the row filter (WHERE) and the
 * column projection, so two callers with identical entitlements hash equal and
 * any filter/grant change re-hashes — the key the per-scope map dissolve is
 * addressed by. An empty build (no grants) yields a stable fail-closed hash.
 *
 * The DDL strings are **sorted before hashing** so the hash is invariant to the
 * order the view set comes back in. That order flows from `findByStationId`,
 * which has no `ORDER BY` (CLAUDE.md #433), so an unsorted hash could differ
 * between the precompute process and the serve process for the *same*
 * entitlement — a permanent dissolve-miss (raw fallback forever + cache thrash).
 * The emitted `build.views` used to materialise the temp views is untouched:
 * each `CREATE TEMP VIEW` is independent, so their creation order is irrelevant.
 */
export function resolveScopeHash(build: SessionViewBuild): string {
  const ddl = [
    ...build.views,
    ...(build.guardedViews ?? []).flatMap((g) => g.statements),
  ];
  return createHash("sha256")
    .update(ddl.sort().join("\n"))
    .digest("hex")
    .slice(0, 32);
}

type SessionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface OpenSqlSessionOptions {
  statementTimeoutMs: number;
  /** Default true. Dissolve turns it off because it writes after `RESET ROLE`. */
  readOnly?: boolean;
  /** Server-issued statements to run as the API's role after the view DDL
   *  and before the switch to the reader role (dissolve's staging table). */
  beforeRole?: (tx: SessionTx) => Promise<void>;
  /** #644: let a SQL-filtered view's creation error propagate instead of
   *  serving that view empty. The authoring dry-run needs Postgres's reason. */
  failOnGuardedError?: boolean;
  /** #1407: the organization's IANA zone (already validated), from
   *  `OrganizationTimeZoneService.resolve`. `now()`, `::date` and
   *  `date_trunc` follow it, so every session over an org's data (the
   *  agent's, a view's page, a map's tiles) has the org's "today". Required,
   *  so no session forgets it; `null` keeps the server's UTC. */
  timeZone: string | null;
  /** #1370: the organization whose data the session reads. Required, so the
   *  platform scope (`applyPlatformSqlScope`) is always the caller's org. */
  organizationId: string;
  /** #1419, #1470: run without these views' `security_barrier`. Only views
   *  {@link barriersSafeToLift} returned for the SQL about to run. */
  liftBarriersOf?: ReadonlyArray<string>;
}

/**
 * Open an agent-SQL session on `tx` (#660). The one place that sets up a
 * session, so no caller can build the views and skip the role:
 *
 * 1. `DISCARD TEMP`: no temp view a previous build left on this pooled
 *    connection survives into this session.
 * 2. `statement_timeout`, and the organization's `TIME ZONE` (#1407).
 * 3. The platform scope (#1370, {@link applyPlatformSqlScope}), before any
 *    view DDL, so a view's SQL binds the platform functions.
 * 4. The caller's temp-view DDL (`build.views`), less the barriers
 *    `liftBarriersOf` names (#1419, #1470).
 * 5. `beforeRole`, if given.
 * 6. SELECT on each session view for the reader role, then `SET LOCAL ROLE`
 *    to it. From here Postgres allows reading only those views.
 * 7. `transaction_read_only`, unless `readOnly: false`.
 *
 * Call `PortalSqlReaderRoleService.assertUsable()` before opening the
 * transaction: the probe uses its own pooled connection, and acquiring one
 * while holding this transaction's can deadlock the pool (#314).
 */
export async function openSqlSession(
  tx: SessionTx,
  build: SessionViewBuild,
  opts: OpenSqlSessionOptions
): Promise<OpenedSqlSession> {
  await tx.execute(sql.raw("DISCARD TEMP"));
  await tx.execute(
    sql.raw(
      `SET LOCAL statement_timeout = '${Math.trunc(opts.statementTimeoutMs)}ms'`
    )
  );
  if (opts.timeZone) {
    await tx.execute(
      sql.raw(`SET LOCAL TIME ZONE ${quoteLiteral(opts.timeZone)}`)
    );
  }
  await applyPlatformSqlScope(tx, opts.organizationId);
  for (const ddl of build.views) {
    await tx.execute(sql.raw(ddl));
  }
  const { degradedViewKeys, sourceGrants } = await createGuardedViews(
    tx,
    build.guardedViews ?? [],
    opts.failOnGuardedError ?? false
  );
  for (const view of opts.liftBarriersOf ?? []) {
    if (degradedViewKeys.has(view)) continue;
    await tx.execute(
      sql.raw(`ALTER VIEW pg_temp.${quoteIdent(view)} RESET (security_barrier)`)
    );
  }
  if (opts.beforeRole) await opts.beforeRole(tx);
  // #1370: the period functions run as the reader and read the org's
  // period view, so it gets the same SELECT as the session's own views.
  await PortalSqlReaderRoleService.enter(
    tx,
    [...build.viewMap.values(), PERIOD_VIEW],
    sourceGrants
  );
  if (opts.readOnly !== false) {
    await tx.execute(sql.raw("SET LOCAL transaction_read_only = on"));
  }
  return { degradedViewKeys };
}

export interface OpenedSqlSession {
  /** #644: SQL-filtered views that failed to create and serve no rows. */
  degradedViewKeys: ReadonlySet<string>;
}

/**
 * #644: create each SQL-filtered view under its own savepoint. One that fails
 * (a stored fragment whose column types no longer fit, say) rolls back to the
 * savepoint and is created empty instead, so it fails closed and alone: the
 * session's other views are untouched. A cancellation is not a broken view and
 * propagates.
 */
async function createGuardedViews(
  tx: SessionTx,
  guarded: ReadonlyArray<GuardedSessionView>,
  failOnError: boolean
): Promise<{
  degradedViewKeys: Set<string>;
  sourceGrants: GuardedSessionView["sourceGrants"][number][];
}> {
  const degradedViewKeys = new Set<string>();
  const sourceGrants: GuardedSessionView["sourceGrants"][number][] = [];
  for (const [i, view] of guarded.entries()) {
    if (view.broken) {
      // A filter that can't render is as broken as one that can't create.
      if (failOnError) {
        throw new ApiError(
          400,
          ApiCode.CURATED_VIEW_INVALID_FILTER_SQL,
          view.broken
        );
      }
      for (const statement of view.fallback) {
        await tx.execute(sql.raw(statement));
      }
      degradedViewKeys.add(view.viewKey);
      logger.warn(
        { viewId: view.viewId, reason: view.broken },
        "curated view filter_sql failed to render; serving it empty"
      );
      continue;
    }
    const savepoint = `guarded_view_${i}`;
    await tx.execute(sql.raw(`SAVEPOINT ${savepoint}`));
    try {
      for (const statement of view.statements) {
        await tx.execute(sql.raw(statement));
      }
      await tx.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
      sourceGrants.push(...view.sourceGrants);
    } catch (err) {
      const { code, message } = unwrapPgError(err);
      if (failOnError || code === QUERY_CANCELED) throw err;
      await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`));
      for (const statement of view.fallback) {
        await tx.execute(sql.raw(statement));
      }
      degradedViewKeys.add(view.viewKey);
      logger.warn(
        { viewId: view.viewId, code, reason: message },
        "curated view filter_sql failed to apply; serving it empty"
      );
    }
  }
  return { degradedViewKeys, sourceGrants };
}

/** Postgres `query_canceled` (statement timeout, client cancel). */
const QUERY_CANCELED = "57014";

/**
 * #644: a draft filter's Postgres error as the author's to fix: a syntax /
 * semantic (42xxx) or data (22xxx) error is `400
 * CURATED_VIEW_INVALID_FILTER_SQL` with Postgres's reason. Anything else (an
 * outage, a cancel, an ApiError already) is not a verdict on the SQL and
 * passes through.
 */
function filterSqlVerdict(err: unknown): unknown {
  if (err instanceof ApiError) return err;
  const { code, message } = unwrapPgError(err);
  if (code && /^(42|22)/.test(code)) {
    return new ApiError(
      400,
      ApiCode.CURATED_VIEW_INVALID_FILTER_SQL,
      message ?? "The filter doesn't run against this entity's columns"
    );
  }
  return err;
}

/** #644: an unsaved view over an entity, for the authoring reads (dry-run,
 *  preview, JSON-key sample). Only the fields the session build reads. */
function draftView(
  connectorEntityId: string,
  filterSql: string | null
): CuratedViewSelect {
  return {
    id: "00000000-0000-0000-0000-000000000000",
    connectorEntityId,
    key: SINGLE_VIEW,
    filter: null,
    filterSql,
  } as CuratedViewSelect;
}

/** #644: the name of the one view a single-view session reads. */
const SINGLE_VIEW = "__view";

/** Carries a view session's result out of its rolled-back transaction. */
class ViewSessionResult {
  constructor(readonly value: unknown) {}
}

export interface PortalSqlParams {
  sql: string;
  /** #1389: null when `session.source` names the one source to read. */
  stationId: string | null;
  organizationId: string;
  /**
   * The calling user — the session is built per-user via
   * `resolveViewsForSession` (#599), so the LLM SQL only ever sees the
   * curated views this user is granted. Required on every user-facing call
   * (agent `sql_query`, async SQL handle, analytics). The map-tile /
   * dissolve-precompute path (#643) also resolves per-user through
   * `resolveViewsForSession`, but builds tiles directly rather than via
   * `runSqlQuery`.
   */
  userId: string;
  /**
   * #1248: whose access the session is built with, when it isn't the
   * caller's: a pin that runs as its creator or a group. Defaults to
   * `{ type: "user", userId }`. `userId` stays the caller (logs, cost).
   */
  principal?: SessionPrincipal;
  /** #1248: viewer-mode aliases for the session. */
  session?: SessionOptions;
  /** Override the default 500-row cap (for internal callers). */
  rowCap?: number;
  /** Override the default 500-byte cell cap. */
  cellCap?: number;
  /** Override the default 100 KB payload cap. */
  payloadCap?: number;
  /** Override the synchronous `statement_timeout` (ms). Used by the job tier
   *  (#130 E1) to run a long scan off-thread at a higher budget. Defaults to
   *  `STATEMENT_TIMEOUT_MS` (30s). */
  statementTimeoutMs?: number;
  /** Also run a `COUNT(*)` over the (unwrapped) query in the same txn and
   *  return `exactTotal` (#340). Isolated: a count error/timeout yields
   *  `exactTotal: null`, never failing the staging query. Off by default. */
  computeExactTotal?: boolean;
  /** #1267: stage in a total order, the query's own ORDER BY (read as output
   *  columns) then its unique `_record_id`/`id`, and report it as
   *  `appliedOrder` (`null` when the query's order can't be read that way,
   *  and the query then runs as written). For handle staging. */
  stableOrder?: boolean;
  /** #1305: wrap the query with a reader's search and sort before staging
   *  (`buildViewSql`), built from the zero-row describe's real columns. The
   *  describe always runs; `appliedOrder` is the view's order, and
   *  `computeExactTotal` counts the view. For a derived handle. */
  view?: {
    view: HandleView;
    parentOrder: HandleOrder | null;
    parentContinuable: boolean;
  };
}

interface PortalSqlServiceDeps {
  statementCache: WideTableStatementCache;
}

/**
 * Sentinel for forcing the read-only tx to roll back after a successful
 * run. Drizzle's `db.transaction` commits on a clean callback return and
 * rolls back on throw; we always want rollback (so the temp views are
 * dropped at end of call), but also want to surface the response. The
 * sentinel carries the response back out through the catch block.
 */
class PortalSqlTxResult<T> extends Error {
  constructor(public readonly value: T) {
    super("__portal_sql_tx_result__");
  }
}

/**
 * #1389: an entity served as a source, shaped as an unfiltered view of it.
 * It has no projection rows, so it reads every live column; its id is the
 * entity's, which no `curated_view_field_mappings` row names.
 */
function entitySourceView(entity: {
  id: string;
  organizationId: string;
  label: string;
  created: number;
  createdBy: string;
}): CuratedViewSelect {
  return {
    id: entity.id,
    organizationId: entity.organizationId,
    connectorEntityId: entity.id,
    key: SOURCE_VIEW_KEY,
    label: entity.label,
    description: null,
    filter: null,
    filterSql: null,
    filterSqlKeys: [],
    sourcePortalId: null,
    created: entity.created,
    createdBy: entity.createdBy,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

export class PortalSqlServiceImpl {
  constructor(
    private readonly deps: PortalSqlServiceDeps = {
      statementCache: wideTableStatementCache,
    }
  ) {}

  /**
   * The caller's granted, readable curated views for a station — the single
   * source of "what data this user can see," shared by the SQL session
   * ({@link resolveViewsForSession}) and the introspection surfaces
   * (`buildStationContext` roster + the `station_context` tool) so the three
   * never drift. Returns the loaded {@link PermissionSet} (callers reuse it)
   * and, per granted view, the wide columns the caller may actually read —
   * effective projection minus hidden columns (#829: the view conveys it).
   */
  async resolveGrantedViewColumns(
    scope: SessionScope,
    organizationId: string,
    principal: SessionPrincipal,
    client: DbClient = db,
    opts?: SessionOptions
  ): Promise<{
    set: PermissionSet;
    views: GrantedView[];
  }> {
    if (!UUID_RE.test(organizationId)) {
      throw new ApiError(
        500,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `invalid organizationId for portal sql session: ${organizationId}`
      );
    }

    // Resolve the principal's authorization once (roles → policies + grants
    // for a user; the group's own policies + grants for a group, #1248).
    const set = await PermissionService.loadSetForPrincipal(
      principal.type === "user"
        ? { type: "user", id: principal.userId }
        : { type: "group", id: principal.groupId },
      organizationId,
      client
    );

    if (scope.kind === "source") {
      return {
        set,
        views: await this.resolveSourceView(scope, organizationId, set, client),
      };
    }
    const { stationId } = scope;

    // Attached views ∩ readable views.
    const attachments = await stationViewsRepo.findByStationId(
      stationId,
      client
    );
    const attachedViewIds = [
      ...new Set(attachments.map((a) => a.curatedViewId)),
    ];
    const attachedViews = (
      await Promise.all(
        attachedViewIds.map((id) => curatedViewsRepo.findById(id, client))
      )
    ).filter((v): v is NonNullable<typeof v> => v != null);
    // #829: a view's read authority is the view grant itself.
    const readable = (v: CuratedViewSelect) =>
      set.can("resource.read", {
        type: "curated_view",
        id: v.id,
        createdBy: v.createdBy,
      });
    // #1248: an alias replaces the station view with its key (never adds
    // one); it's served under that key only when this org's view is readable.
    // Station attachment isn't required of the stand-in.
    const aliases = opts?.aliases ?? [];
    const aliasedKeys = new Set(aliases.map((a) => a.key));
    const standIns: CuratedViewSelect[] = [];
    for (const alias of aliases) {
      const view = await curatedViewsRepo.findById(alias.curatedViewId, client);
      if (!view || view.organizationId !== organizationId || !readable(view)) {
        continue;
      }
      standIns.push({ ...view, key: alias.key });
    }
    const grantedViews = [
      ...standIns,
      ...attachedViews.filter((v) => !aliasedKeys.has(v.key) && readable(v)),
    ];

    const usedKeys = new Set<string>();
    const result: Array<{
      view: CuratedViewSelect;
      columns: WideTableCachedColumn[];
    }> = [];
    for (const view of grantedViews) {
      if (!UUID_RE.test(view.connectorEntityId)) {
        throw new ApiError(
          500,
          ApiCode.PORTAL_SQL_FORBIDDEN,
          `invalid connectorEntityId for curated view: ${view.connectorEntityId}`
        );
      }
      if (usedKeys.has(view.key)) {
        logger.warn(
          { stationId, viewKey: view.key, viewId: view.id },
          "duplicate curated-view key in station — skipping view"
        );
        continue;
      }

      const columns = await this.resolveOneViewColumns(
        view,
        organizationId,
        client
      );
      if (!columns) continue;
      usedKeys.add(view.key);
      result.push({ view, columns });
    }

    return { set, views: result };
  }

  /**
   * #1389: the one view a source session serves, under
   * {@link SOURCE_VIEW_KEY}, for whoever the principal is:
   *
   * - a **view** the principal reads: its projection and its filter;
   * - an **entity** the principal reads: every live column, no filter (read
   *   on the entity reads every record, #829).
   *
   * Fails closed: a source that's missing, deleted, in another org or
   * unreadable, or that projects no column, serves nothing (`[]`); the pin
   * read turns that into its refusal. Only org-scoped live rows are read.
   */
  private async resolveSourceView(
    scope: Extract<SessionScope, { kind: "source" }>,
    organizationId: string,
    set: PermissionSet,
    client: DbClient
  ): Promise<GrantedView[]> {
    const readsView = (v: CuratedViewSelect) =>
      set.can("resource.read", {
        type: "curated_view",
        id: v.id,
        createdBy: v.createdBy,
      });
    const readsEntity = (e: { id: string; createdBy: string }) =>
      set.can("resource.read", {
        type: "entity",
        id: e.id,
        createdBy: e.createdBy,
      });
    const base = scope.base ?? null;

    // The pinned source, org-scoped and live. Without a base the principal
    // must read it; with one (each viewer) it's the pin's condition, read
    // through the reader's own base below.
    let view: CuratedViewSelect;
    if (scope.source.kind === "curated_view") {
      const found = await curatedViewsRepo.findById(
        scope.source.curatedViewId,
        client
      );
      if (!found || found.organizationId !== organizationId) return [];
      if (!base && !readsView(found)) return [];
      view = found;
    } else {
      const entity = await connectorEntitiesRepo.findById(
        scope.source.connectorEntityId,
        client
      );
      if (!entity || entity.organizationId !== organizationId) return [];
      if (!base && !readsEntity(entity)) return [];
      view = entitySourceView(entity);
    }
    if (!UUID_RE.test(view.connectorEntityId)) {
      throw new ApiError(
        500,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `invalid connectorEntityId for source: ${view.connectorEntityId}`
      );
    }
    const sourceColumns = await this.resolveOneViewColumns(
      view,
      organizationId,
      client
    );
    if (!sourceColumns) return [];
    const served = { ...view, key: SOURCE_VIEW_KEY };

    if (!base) {
      return sourceColumns.length
        ? [{ view: served, columns: sourceColumns }]
        : [];
    }

    if (base.kind === "connector_entity") {
      // The reader reads the whole entity: the source's own projection and
      // filter, nothing hidden from them.
      if (base.connectorEntityId !== view.connectorEntityId) return [];
      const entity = await connectorEntitiesRepo.findById(
        base.connectorEntityId,
        client
      );
      if (
        !entity ||
        entity.organizationId !== organizationId ||
        !readsEntity(entity)
      ) {
        return [];
      }
      return sourceColumns.length
        ? [{ view: served, columns: sourceColumns }]
        : [];
    }

    // A view B of the same entity: the columns both project, B's filter AND
    // the source's. B must project every column the source's filter names,
    // or the filter would test values the reader can't read: it fails closed.
    const b = await curatedViewsRepo.findById(base.curatedViewId, client);
    if (
      !b ||
      b.organizationId !== organizationId ||
      b.connectorEntityId !== view.connectorEntityId ||
      !readsView(b)
    ) {
      return [];
    }
    // The pinned view as its own base: its projection and its filter.
    if (b.id === view.id) {
      return sourceColumns.length
        ? [{ view: served, columns: sourceColumns }]
        : [];
    }
    const baseColumns = await this.resolveOneViewColumns(
      b,
      organizationId,
      client
    );
    if (!baseColumns) return [];
    const baseKeys = new Set(baseColumns.map((c) => c.normalizedKey));
    for (const key of collectViewFilterFields(view)) {
      if (!baseKeys.has(key)) return [];
    }
    const columns = sourceColumns.filter((c) => baseKeys.has(c.normalizedKey));
    if (columns.length === 0) return [];
    return [{ view: served, columns, alsoFilteredBy: b }];
  }

  /**
   * #1248: the columns ONE view projects, with no read check: the caller
   * has decided the view is readable (a viewer-mode candidate). None when
   * the view or its entity isn't in `organizationId`.
   */
  async projectedColumns(
    view: CuratedViewSelect,
    organizationId: string,
    client: DbClient = db
  ): Promise<WideTableCachedColumn[]> {
    return (
      (await this.resolveOneViewColumns(view, organizationId, client)) ?? []
    );
  }

  /** #1248: an entity's live column names on its wide table, hidden
   *  metadata excluded. */
  async entityColumnNames(
    connectorEntityId: string,
    client: DbClient = db
  ): Promise<string[]> {
    const stmt = await this.deps.statementCache.get(connectorEntityId, client);
    return stmt.columns
      .map((c) => c.columnName)
      .filter((name) => !VIEW_HIDDEN_COLUMNS.has(name));
  }

  /**
   * The columns a caller reads through ONE curated view: its effective
   * projection (explicit field-mapping selection, or — when it has none — all
   * of the entity's live columns), minus hidden metadata. #829: the view
   * conveys its projection; reading the view is reading those columns. The
   * single source for the session build ({@link resolveGrantedViewColumns})
   * and the standalone detail/records endpoints ({@link resolveViewColumnsById}),
   * so the two can never drift.
   */
  private async resolveOneViewColumns(
    view: CuratedViewSelect,
    organizationId: string,
    client: DbClient
  ): Promise<WideTableCachedColumn[] | null> {
    // #1470: a wide table holds its entity's organization's rows with no
    // org condition on the read, so a view that isn't in the caller's
    // organization, or whose entity isn't, is absent.
    const owner =
      view.organizationId === organizationId
        ? ((await (client as typeof db).execute(
            sql`SELECT 1 FROM "connector_entities"
                WHERE "id" = ${view.connectorEntityId}
                  AND "organization_id" = ${organizationId}`
          )) as unknown as unknown[])
        : [];
    if (owner.length === 0) {
      logger.error(
        {
          event: "portal-sql.view-entity-org-mismatch",
          viewId: view.id,
          organizationId,
          viewOrganizationId: view.organizationId,
        },
        "Curated view or its entity is not in the caller's organization; serving it as absent"
      );
      return null;
    }
    const stmt = await this.deps.statementCache.get(
      view.connectorEntityId,
      client
    );
    const projectionRows =
      await curatedViewFieldMappingsRepo.findByCuratedViewId(view.id, client);
    const effectiveFmIds = projectionRows.length
      ? new Set(projectionRows.map((p) => p.fieldMappingId))
      : new Set(stmt.columns.map((c) => c.fieldMappingId));
    return stmt.columns.filter(
      (c) =>
        !VIEW_HIDDEN_COLUMNS.has(c.columnName) &&
        effectiveFmIds.has(c.fieldMappingId)
    );
  }

  /**
   * Single-view resolution for the detail/records endpoints — no station
   * scope. The view must be org-scoped and readable by the caller (`read
   * curated_view`). Returns `null`
   * when the caller cannot read it (→ 404: unreadable == absent).
   */
  async resolveViewColumnsById(
    viewId: string,
    organizationId: string,
    userId: string,
    client: DbClient = db
  ): Promise<{
    set: PermissionSet;
    view: CuratedViewSelect;
    columns: WideTableCachedColumn[];
  } | null> {
    if (!UUID_RE.test(organizationId)) {
      throw new ApiError(
        500,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `invalid organizationId for curated view records: ${organizationId}`
      );
    }
    const view = await curatedViewsRepo.findById(viewId, client);
    if (!view || view.organizationId !== organizationId) return null;

    const roles = (await userRolesRepo.findEffectiveRoleNames(
      userId,
      organizationId,
      client
    )) as OrgRole[];
    const set = await PermissionService.loadSet(
      { userId, organizationId, roles },
      client
    );
    const readable = set.can("resource.read", {
      type: "curated_view",
      id: view.id,
      createdBy: view.createdBy,
    });
    if (!readable) return null;
    if (!UUID_RE.test(view.connectorEntityId)) {
      throw new ApiError(
        500,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `invalid connectorEntityId for curated view: ${view.connectorEntityId}`
      );
    }
    const columns = await this.resolveOneViewColumns(
      view,
      organizationId,
      client
    );
    if (!columns) return null;
    return { set, view, columns };
  }

  /**
   * A view's stored `FilterGroup` rendered to a safe, escaped inline WHERE
   * fragment (`renderFilterGroupToSql`), or `null` when the view has no
   * filter. The single render shared by every view-scoped reader — the SQL
   * session ({@link buildViewsForSession}), the detail records table
   * ({@link queryCuratedViewRecords}) and {@link queryViewRowsByColumn} — so
   * the three can't drift. A render failure throws `onError(message)`; each
   * caller keeps its own error code (fail closed — a stored filter must
   * always render). `columnTypes` may be passed when the caller already
   * resolved them.
   */
  private async renderViewFilterWhere(
    view: CuratedViewSelect,
    client: DbClient,
    onError: (message: string) => ApiError,
    columnTypes?: Parameters<typeof renderFilterGroupToSql>[2]
  ): Promise<string | null> {
    // #644: a SQL filter runs only inside the reader-role session, never on
    // the API role, and must never read as "no filter" (that would widen it).
    if (view.filterSql) {
      throw onError(
        "a SQL-filtered view is served only through the reader session"
      );
    }
    if (!view.filter) return null;
    const stmt = await this.deps.statementCache.get(
      view.connectorEntityId,
      client
    );
    const types =
      columnTypes ??
      Object.fromEntries(
        (await resolveColumns(view.connectorEntityId)).map((c) => [
          c.normalizedKey,
          c.type,
        ])
      );
    const rendered = renderFilterGroupToSql(view.filter, stmt, types);
    if (typeof rendered !== "string") throw onError(rendered.message);
    return rendered;
  }

  /**
   * The rows of ONE already-resolved granted view whose `match` column equals
   * a value (#658 — the `resolve_identity` read). Selects only `_record_id`,
   * `source_id` and the view's readable columns, under the view's own
   * filter, ordered by record id and capped at
   * `limit` (`truncated` when more exist).
   *
   * Returns `null` when the match column is **not** among the view's readable
   * columns: filtering on a column the caller cannot read would be an oracle
   * for its values, so that view simply cannot answer the lookup. Identifiers
   * come from the statement cache and the value goes through `quoteLiteral`
   * (the same discipline as {@link queryCuratedViewRecords}).
   */
  async queryViewRowsByColumn(
    resolved: { view: CuratedViewSelect; columns: WideTableCachedColumn[] },
    organizationId: string,
    match: { normalizedKey: string; value: string },
    opts: { limit: number },
    client: DbClient = db
  ): Promise<{
    records: Record<string, unknown>[];
    truncated: boolean;
  } | null> {
    const { view, columns } = resolved;
    const matchCol = columns.find(
      (c) => c.normalizedKey === match.normalizedKey
    );
    if (!matchCol) return null;
    if (
      !UUID_RE.test(organizationId) ||
      !UUID_RE.test(view.connectorEntityId)
    ) {
      throw new ApiError(
        500,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `invalid id for view row lookup: ${view.id}`
      );
    }

    // #644: read as the reader role from the caller's session view of this
    // curated view, which carries the row filter and the projection.
    const selectList = [
      `w."_record_id" AS "_record_id"`,
      `w."source_id" AS "source_id"`,
      ...columns.map((c) =>
        projectColumnAs(`w.${quoteIdent(c.columnName)}`, c.columnName, c.pgType)
      ),
    ].join(", ");
    const limit = Math.max(0, Math.floor(opts.limit));
    const query =
      `SELECT ${selectList} FROM ${quoteIdent(SINGLE_VIEW)} w ` +
      `WHERE w.${quoteIdent(matchCol.columnName)} = ${quoteLiteral(match.value)} ` +
      `ORDER BY w."_record_id" LIMIT ${limit + 1}`;
    const build = await this.buildSingleViewSession(
      view,
      columns,
      organizationId,
      { exposeCreated: false },
      client
    );
    const rows = await this.runInViewSession(
      organizationId,
      build,
      client,
      async (tx) =>
        (await tx.execute(sql.raw(query))) as unknown as Record<
          string,
          unknown
        >[]
    );
    return {
      records: rows.slice(0, limit),
      truncated: rows.length > limit,
    };
  }

  /**
   * The rows of ONE curated view for the detail records table (#599): the
   * view's projection (∩ field grants) + its `filter`, offset-paginated.
   * Returns `null` when the caller
   * cannot read the view (→ 404). Column names come from the statement cache
   * (safe idents) and every filter literal is escaped by `renderFilterGroup-
   * ToSql`, so the raw SQL carries no un-escaped input.
   */
  async queryCuratedViewRecords(
    viewId: string,
    organizationId: string,
    userId: string,
    opts: {
      limit: number;
      offset: number;
      /** `created` (the record's creation time, the default, as on the
       *  entity records table) or a projected column's normalizedKey (#678).
       *  Anything else falls back to the stable record-id order: sort can never
       *  reach an un-projected column. An unsortable type (json, arrays) is
       *  refused. */
      sortBy?: string;
      sortOrder?: "asc" | "desc";
      /** Case-insensitive substring match across the projected columns. */
      search?: string;
      /** #678: base64 FilterExpression over the readable projected columns. */
      filters?: string;
      /** #649: opaque keyset cursor. Takes precedence over `offset` when it
       *  decodes and was minted under the effective sort and walk. */
      cursor?: string;
      /** #649: walk the mirror ordering (the keyset last page). */
      reverse?: boolean;
    },
    client: DbClient = db
  ): Promise<{
    records: Record<string, unknown>[];
    total: number;
    columns: ResolvedColumn[];
    /** #649: cursor for the following page, or null at the end. */
    nextCursor: string | null;
  } | null> {
    const resolved = await this.resolveViewColumnsById(
      viewId,
      organizationId,
      userId,
      client
    );
    if (!resolved) return null;
    const { view, columns } = resolved;

    // Resolve the entity's columns once: reused for the returned column
    // metadata (below) and the filter render's column-type map (further down).
    const resolvedCols = await resolveColumns(view.connectorEntityId);
    // #678: the caller's readable projected columns as ResolvedColumns, in the
    // entity's field-mapping order (the order the entity records table uses).
    // This is the only column set used below: the response, the row keys and
    // the sort all come from it.
    const wideColumnByKey = new Map(columns.map((c) => [c.normalizedKey, c]));
    const readable = resolvedCols.flatMap((c) => {
      const wide = wideColumnByKey.get(c.normalizedKey);
      return wide
        ? [{ ...c, columnName: wide.columnName, pgType: wide.pgType }]
        : [];
    });

    // #644: the rows are read as the reader role from the caller's own session
    // view of this curated view (`__view`), which carries the view's row
    // filter and its projection. Everything
    // below only narrows or orders what that view returns.
    // #678: rows are keyed by normalizedKey (the table's header). The framing
    // keys start with `_`, which a normalizedKey (^[a-z][a-z0-9_]*$) can't, so
    // they never collide with a column.
    const selectList = [
      `w."_record_id" AS "_record_id"`,
      `w."source_id" AS "_source_id"`,
      ...readable.map((c) =>
        projectColumnAs(
          `w.${quoteIdent(c.columnName)}`,
          c.normalizedKey,
          c.pgType
        )
      ),
    ].join(", ");

    const whereParts: string[] = [];
    // #678: the reader's ad-hoc filter, applied over the view's rows so it can
    // only narrow. It's validated against ONLY the readable projected
    // columns: `buildFilterSqlForEntity` resolves any column of the entity, so
    // this validation set is what keeps a filter off hidden columns (no value
    // oracle, the same rule as queryViewRowsByColumn). Fail-closed: anything
    // invalid is a 400 before a query runs.
    if (opts.filters) {
      const invalid = (message: string) =>
        new ApiError(400, ApiCode.CURATED_VIEW_INVALID_FILTER, message);
      const parsedFilter = parseFilterPayload(opts.filters, readable);
      if ("message" in parsedFilter) throw invalid(parsedFilter.message);
      const stmt = await this.deps.statementCache.get(
        view.connectorEntityId,
        client
      );
      const rendered = renderFilterGroupToSql(
        parsedFilter.expression,
        stmt,
        parsedFilter.columnTypes
      );
      if (typeof rendered !== "string") throw invalid(rendered.message);
      whereParts.push(`(${rendered})`);
    }
    // Search: case-insensitive **literal** substring across the caller's
    // readable projected **text** columns (string/enum/reference, #649). Only
    // those carry a trigram index, and one unindexed branch in the OR would
    // scan the whole table anyway; number and date cells are reached through
    // typed filters instead. No `::text` cast, so the index matches the bare
    // column. With no text column a search matches nothing rather than being
    // silently ignored. The LIKE metacharacters (\ % _) are escaped so the
    // term matches literally (with an explicit `ESCAPE '\'`, as `ilikeContains`), then
    // wrapped in %…%; quoteLiteral handles the SQL-quote escaping —
    // injection-safe.
    const search = opts.search?.trim();
    if (search) {
      const textColumns = readable.filter(
        (c) => pgTypeForColumnDefinitionType(c.type) === "text"
      );
      const escaped = escapeLike(search);
      const term = quoteLiteral(`%${escaped}%`);
      const clauses = textColumns.map(
        (c) => `w.${quoteIdent(c.columnName)} ILIKE ${term} ESCAPE '\\'`
      );
      whereParts.push(
        clauses.length > 0 ? `(${clauses.join(" OR ")})` : "FALSE"
      );
    }
    const whereSql = whereParts.length > 0 ? whereParts.join(" AND ") : "TRUE";
    const limit = Math.max(1, Math.min(opts.limit, 500));
    const offset = Math.max(0, opts.offset);

    // ORDER BY `created` or the requested projected column (by normalizedKey,
    // #678), always ending in a unique tiebreaker (#433: a paginated order
    // must be total). `created` is the record's creation time; it lives on
    // `entity_records`, not the wide table, so for that sort the session view
    // joins it (scoped to the entity, so the (connector_entity_id, created,
    // id) index applies) and exposes `_created` and `_er_id`, the tiebreaker. As on the entity records
    // endpoint, the system field wins over a column that happens to share the
    // name. A `sortBy` that names neither falls back to record-id order; one
    // naming an unsortable type is refused.
    const sortOrder = opts.sortOrder === "desc" ? "desc" : "asc";
    const byCreated = opts.sortBy === "created";
    const sortCol = byCreated
      ? undefined
      : readable.find((c) => c.normalizedKey === opts.sortBy);
    if (sortCol && !SORTABLE_COLUMN_TYPES.has(sortCol.type)) {
      throw new ApiError(
        400,
        ApiCode.CURATED_VIEW_INVALID_SORT,
        `Column "${sortCol.normalizedKey}" can't be sorted`
      );
    }
    // `key` is the sort a cursor is minted under: the request's, or
    // `_record_id` for the fallback (a normalizedKey can't start with `_`).
    // `exprSql` is a safe identifier reference (quoteIdent).
    const sortSpec: { key: string; exprSql: string; nullable: boolean } =
      byCreated
        ? { key: "created", exprSql: `w."_created"`, nullable: false }
        : sortCol
          ? {
              key: sortCol.normalizedKey,
              exprSql: `w.${quoteIdent(sortCol.columnName)}`,
              // Every wide-table data column is nullable.
              nullable: true,
            }
          : {
              key: "_record_id",
              exprSql: `w."_record_id"`,
              nullable: false,
            };
    const sortExpr = sql.raw(sortSpec.exprSql);
    // The fallback sorts by the tiebreaker itself, so it must be the same
    // object (buildOrderByClause compares by identity and doesn't repeat it).
    const tiebreaker =
      sortSpec.key === "_record_id"
        ? sortExpr
        : sql.raw(byCreated ? `w."_er_id"` : `w."_record_id"`);
    const sort = { ...sortSpec, expr: sortExpr, tiebreaker };

    // #649: keyset paging, as on the entity records endpoint. A cursor counts
    // only under the ordering it was minted in; anything else (another sort,
    // the other walk, a garbage token) serves the first page, never an error.
    // A reverse walk (the last page) orders by the exact mirror.
    const reverse = opts.reverse ?? false;
    const ordering = keysetOrdering(sortOrder, reverse);
    const decoded = opts.cursor ? decodeCursor(opts.cursor) : null;
    const decodedAnchor =
      decoded &&
      decoded.sortBy === sort.key &&
      decoded.sortOrder === sortOrder &&
      (decoded.reverse ?? false) === reverse
        ? decoded
        : null;
    // The anchor's value and id travel as bound parameters, never inlined.
    const seekFor = (anchor: typeof decodedAnchor) =>
      anchor
        ? sql` AND ${buildKeysetPredicate({
            column: sort.expr,
            value: anchor.value,
            id: anchor.id,
            nullable: sort.nullable,
            tiebreaker: sort.tiebreaker,
            ...ordering,
          })}`
        : sql``;
    const orderBy = buildOrderByClause({
      column: sort.expr,
      nullable: sort.nullable,
      tiebreaker: sort.tiebreaker,
      ...ordering,
    });
    // The session view's `entity_records` join carries `r.deleted IS NULL`:
    // it is what lets the planner use the partial `(connector_entity_id,
    // created, id) WHERE deleted IS NULL` index. Without it every `created`
    // page seq-scanned both tables (measured on 400K rows: 155ms vs 0.08ms for
    // page one, the deep seek and the last page alike).

    // One row past the page tells "a full page" from "a full page with more
    // behind it". `_sort_value` is what the next cursor is minted from; the
    // `_` prefix can't collide with a normalizedKey, and it's stripped below.
    const rowsQueryFor = (anchor: typeof decodedAnchor) =>
      sql`${sql.raw(
        `SELECT ${selectList}, ${sort.exprSql} AS "_sort_value"\n` +
          `  FROM ${quoteIdent(SINGLE_VIEW)} w\n` +
          `  WHERE ${whereSql}`
      )}${seekFor(anchor)}${orderBy}${sql.raw(
        ` LIMIT ${limit + 1}` + (anchor ? "" : ` OFFSET ${offset}`)
      )}`;
    const countSql =
      `SELECT COUNT(*)::int AS n FROM ${quoteIdent(SINGLE_VIEW)} w ` +
      `WHERE ${whereSql}`;

    // #649: the total comes through the entity's count cache. The scope holds
    // the view, its version and the caller's readable columns: search runs
    // over those, so two callers with different field grants can match
    // different counts and must never share one. Record writes bump the
    // entity's version; a view edit changes `updated`.
    const countFingerprint = EntityRecordCountCache.fingerprint({
      search: search ?? "",
      filters: opts.filters,
      viewScope: [
        view.id,
        view.updated ?? view.created,
        readable
          .map((c) => c.normalizedKey)
          .sort()
          .join(","),
      ].join(":"),
    });
    const cachedTotal = await EntityRecordCountCache.get(
      view.connectorEntityId,
      countFingerprint
    );

    const build = await this.buildSingleViewSession(
      view,
      columns,
      organizationId,
      { exposeCreated: byCreated },
      client
    );
    const { rowsRes, total } = await this.runInViewSession(
      organizationId,
      build,
      client,
      async (tx) => {
        // A cursor is client-supplied: a forged one can carry a value the
        // sort column's type rejects (`"abc"` for a number). That cursor
        // doesn't fit this ordering, so it serves the first page like any
        // other misfit rather than failing the request. The savepoint keeps
        // the session usable after the refused statement.
        let rows: unknown;
        if (decodedAnchor) {
          await tx.execute(sql.raw("SAVEPOINT view_cursor"));
          try {
            rows = await tx.execute(rowsQueryFor(decodedAnchor));
            await tx.execute(sql.raw("RELEASE SAVEPOINT view_cursor"));
          } catch (error) {
            if (!isPgDataException(error)) throw error;
            await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT view_cursor"));
            logger.warn(
              { viewId, sortBy: sort.key, ...unwrapPgError(error) },
              "Curated view cursor value rejected by its sort column; serving the first page"
            );
            rows = await tx.execute(rowsQueryFor(null));
          }
        } else {
          rows = await tx.execute(rowsQueryFor(null));
        }
        let n = cachedTotal;
        if (n === null) {
          const res = await tx.execute(sql.raw(countSql));
          n = Number((res as unknown as Array<{ n: number }>)[0]?.n ?? 0);
          await EntityRecordCountCache.set(
            view.connectorEntityId,
            countFingerprint,
            n
          );
        }
        return { rowsRes: rows, total: n };
      }
    );
    const probed = rowsRes as unknown as Record<string, unknown>[];
    const hasMore = probed.length > limit;
    const pageRows = hasMore ? probed.slice(0, limit) : probed;
    const last = hasMore ? pageRows[pageRows.length - 1] : undefined;
    const anchorValue = last ? readViewSortValue(last._sort_value) : null;
    const nextCursor =
      last && anchorValue
        ? encodeCursor({
            sortBy: sort.key,
            sortOrder,
            ...(reverse ? { reverse: true } : {}),
            value: anchorValue.value,
            id: String(last._record_id),
          })
        : null;
    return {
      records: pageRows.map(({ _sort_value: _sortValue, ...row }) => row),
      total,
      nextCursor,
      columns: readable.map(
        ({ columnName: _columnName, pgType: _pgType, ...c }) => c
      ),
    };
  }

  /**
   * Build the per-call temp-view set for a **user session** (#599) — the
   * per-user, curated-view-scoped view builder used by every SQL surface.
   *
   * The view set is the station's attached curated views (`station_views`)
   * intersected with the caller's `read curated_view:<id>` grants; each
   * emitted temp view is named by the view's `key`, projects the view's
   * effective projection (#829: reading the view conveys it), and ANDs the
   * view's stored `whereClause`. The `_meta_*`
   * introspection views rebuild **per granted view**, so a member never
   * learns the name of a view/column they cannot query.
   *
   * Fail-closed: no readable views ⇒ empty data views (only the `_meta_*`
   * shells). This is what every user-facing SQL surface uses, and (#643) the
   * map-tile / dissolve-precompute pipeline now resolves per-user through it
   * too — so tile geometry is scoped to the viewer's own curated views.
   */
  async resolveViewsForSession(
    scope: SessionScope,
    organizationId: string,
    principal: SessionPrincipal,
    client: DbClient = db,
    opts?: SessionOptions
  ): Promise<SessionViewBuild> {
    // #647: dedupe the explain→run double-resolution within one request. The
    // build is pure data and a caller's grants don't change mid-request, so a
    // request-scoped memo is correctness-neutral (no store — a job worker or
    // test — resolves normally). The one in-request change, an agent attaching
    // or detaching a view on its own station (#1036), calls
    // forgetSessionViews. Only the default-connection path is memoized:
    // a caller passing a specific client (e.g. a transaction) needs that
    // client's visibility, and the key can't capture it, so it resolves fresh.
    if (client !== db) {
      return this.buildViewsForSession(
        scope,
        organizationId,
        principal,
        client,
        opts
      );
    }
    return memoizeForRequest(
      this.sessionViewsKey(scope, organizationId, principal, opts),
      () =>
        this.buildViewsForSession(
          scope,
          organizationId,
          principal,
          client,
          opts
        )
    );
  }

  /** #1036: the {@link resolveViewsForSession} memo key — its only definition.
   *  #1248: keyed by principal and alias set, so a request never serves one
   *  principal's or one viewer's session to another. */
  sessionViewsKey(
    scope: SessionScope,
    organizationId: string,
    principal: SessionPrincipal,
    opts?: SessionOptions
  ): string {
    return `views:${scopeKey(scope)}:${organizationId}:${sessionExecutionKey(principal, opts)}`;
  }

  /**
   * #1036: the caller's view set on `stationId` changed during this request
   * (an agent attached or detached a view on its own station), so the next
   * `sql_query` in the same turn re-resolves it. Safe by construction: a
   * re-resolve goes through {@link resolveGrantedViewColumns} again, so it can
   * never widen what the caller sees.
   */
  forgetSessionViews(
    stationId: string,
    organizationId: string,
    principal: SessionPrincipal
  ): void {
    forgetForRequest(
      this.sessionViewsKey(stationScope(stationId), organizationId, principal)
    );
  }

  private async buildViewsForSession(
    scope: SessionScope,
    organizationId: string,
    principal: SessionPrincipal,
    client: DbClient = db,
    opts?: SessionOptions
  ): Promise<SessionViewBuild> {
    const { set, views: grantedViewColumns } =
      await this.resolveGrantedViewColumns(
        scope,
        organizationId,
        principal,
        client,
        opts
      );

    const views: string[] = [];
    const guardedViews: GuardedSessionView[] = [];
    const viewMap = new Map<string, string>();
    const grantedViewIds: string[] = [];
    const viewColumns = new Map<string, ViewColumnTypes>();
    const viewEntities = new Map<string, string>();
    const barrierViews = new Set<string>();
    // Every session view has these three before its data columns.
    const columnTypes = (columns: WideTableCachedColumn[]): ViewColumnTypes =>
      new Map([
        ["_record_id", "text"],
        ["_connector_entity_id", "text"],
        ["source_id", "text"],
        ...columns.map((c) => [c.columnName, c.pgType] as const),
      ]);
    // (viewKey, fieldMappingId) pairs feeding `_meta_columns`.
    const metaPairs: { viewKey: string; fieldMappingId: string }[] = [];
    // #644: a source view's name must not be any curated view's key in this
    // session, or it would replace that view (with unfiltered rows).
    const takenNames = new Set(grantedViewColumns.map(({ view }) => view.key));
    let sourceIndex = 0;
    const nextSourceName = () => {
      while (takenNames.has(`__src_${sourceIndex}`)) sourceIndex += 1;
      const name = `__src_${sourceIndex}`;
      takenNames.add(name);
      return name;
    };

    for (const { view, columns, alsoFilteredBy } of grantedViewColumns) {
      // #1389: a reader's base view composed with a pinned view: both
      // filters go through one guarded pair when either is SQL.
      if (
        alsoFilteredBy &&
        (view.filterSql !== null || alsoFilteredBy.filterSql !== null)
      ) {
        guardedViews.push(
          await this.buildComposedGuardedView(
            view,
            alsoFilteredBy,
            columns,
            organizationId,
            nextSourceName(),
            nextSourceName(),
            client
          )
        );
        for (const c of columns) {
          metaPairs.push({
            viewKey: view.key,
            fieldMappingId: c.fieldMappingId,
          });
        }
        viewColumns.set(view.key, columnTypes(columns));
        viewEntities.set(view.key, view.connectorEntityId);
        barrierViews.add(view.key);
        viewMap.set(view.key, view.key);
        grantedViewIds.push(view.id);
        continue;
      }
      if (view.filterSql) {
        guardedViews.push(
          await this.buildGuardedView(
            view,
            columns,
            organizationId,
            nextSourceName(),
            client
          )
        );
        for (const c of columns) {
          metaPairs.push({
            viewKey: view.key,
            fieldMappingId: c.fieldMappingId,
          });
        }
        viewColumns.set(view.key, columnTypes(columns));
        viewEntities.set(view.key, view.connectorEntityId);
        barrierViews.add(view.key);
        viewMap.set(view.key, view.key);
        grantedViewIds.push(view.id);
        continue;
      }
      const projections: string[] = [
        `w."entity_record_id" AS "_record_id"`,
        `'${view.connectorEntityId}'::text AS "_connector_entity_id"`,
        `w."source_id" AS "source_id"`,
      ];
      for (const c of columns) {
        projections.push(
          `w.${quoteIdent(c.columnName)} AS ${quoteIdent(c.columnName)}`
        );
        metaPairs.push({ viewKey: view.key, fieldMappingId: c.fieldMappingId });
      }

      const tableName = `er__${view.connectorEntityId}`;
      const whereParts: string[] = [];
      // #599: a stored `FilterGroup` is rendered to a safe, escaped inline
      // WHERE (`renderFilterGroupToSql`), each filter ANDed inside parens.
      // A render failure fails closed — a stored filter must always render.
      const filterWhere = await this.renderViewFilterWhere(
        view,
        client,
        (message) =>
          new ApiError(
            500,
            ApiCode.PORTAL_SQL_FORBIDDEN,
            `curated view ${view.id} filter failed to render: ${message}`
          )
      );
      if (filterWhere) whereParts.push(`(${filterWhere})`);
      if (alsoFilteredBy) {
        const baseWhere = await this.renderViewFilterWhere(
          alsoFilteredBy,
          client,
          (message) =>
            new ApiError(
              500,
              ApiCode.PORTAL_SQL_FORBIDDEN,
              `curated view ${alsoFilteredBy.id} filter failed to render: ${message}`
            )
        );
        if (baseWhere) whereParts.push(`(${baseWhere})`);
      }

      // The table holds its entity's organization's live rows only (#1470),
      // so a view with no filter hides nothing and needs no barrier. A
      // filter hides rows, and its barrier keeps a caller's condition off
      // them (#1419); a statement that can't fail on a row lifts it again.
      const hidesRows = whereParts.length > 0;
      pushTempView(
        views,
        quoteIdent(view.key),
        `  SELECT ${projections.join(", ")}\n` +
          `  FROM ${quoteIdent(tableName)} w` +
          (hidesRows ? `\n  WHERE ${whereParts.join("\n    AND ")}` : ""),
        { barrier: hidesRows }
      );
      viewColumns.set(view.key, columnTypes(columns));
      viewEntities.set(view.key, view.connectorEntityId);
      if (hidesRows) barrierViews.add(view.key);
      viewMap.set(view.key, view.key);
      grantedViewIds.push(view.id);
    }

    // ── Per-view introspection meta views ─────────────────────────────
    const orgLiteral = quoteLiteral(organizationId);
    const grantedIdsLiteral = grantedViewIds.length
      ? grantedViewIds
          .map((id) => {
            if (!UUID_RE.test(id)) {
              throw new ApiError(
                500,
                ApiCode.PORTAL_SQL_FORBIDDEN,
                `invalid curatedViewId for portal sql session: ${id}`
              );
            }
            return quoteLiteral(id);
          })
          .join(", ")
      : "'00000000-0000-0000-0000-000000000000'";

    pushTempView(
      views,
      `"_meta_entities"`,
      `  SELECT "id", "key", "label"\n` +
        `  FROM "curated_views"\n` +
        `  WHERE "organization_id" = ${orgLiteral}\n` +
        `    AND "id" IN (${grantedIdsLiteral})\n` +
        `    AND "deleted" IS NULL`,
      // The table holds every organization's views.
      { barrier: true }
    );
    viewMap.set("_meta_entities", "_meta_entities");

    // `_meta_columns` is driven by the in-memory (viewKey, fieldMappingId)
    // pairs the caller can actually read. A sentinel pair (matching no field
    // mapping) keeps the VALUES list non-empty and yields zero rows when the
    // caller has no readable columns.
    const metaValues = (
      metaPairs.length
        ? metaPairs
        : [
            {
              viewKey: "__none__",
              fieldMappingId: "00000000-0000-0000-0000-000000000000",
            },
          ]
    )
      .map(
        (p) => `(${quoteLiteral(p.viewKey)}, ${quoteLiteral(p.fieldMappingId)})`
      )
      .join(", ");

    pushTempView(
      views,
      `"_meta_columns"`,
      `  WITH "granted"("entity_key", "field_mapping_id") AS (\n` +
        `    VALUES ${metaValues}\n` +
        `  )\n` +
        `  SELECT\n` +
        `    g."entity_key" AS "entity_key",\n` +
        `    ce."id" AS "connector_entity_id",\n` +
        `    cd."id" AS "column_definition_id",\n` +
        `    cd."key" AS "column_key",\n` +
        `    fm."normalized_key" AS "normalized_key",\n` +
        `    wtc."column_name" AS "wide_column_name",\n` +
        `    cd."label" AS "label",\n` +
        `    cd."type"::text AS "type",\n` +
        `    cd."description" AS "description",\n` +
        // #1349: a number column's decimal places (null: kept as stored) and
        // its unit label ("USD", "sq ft", "USD / sq ft"), as the app shows
        // it. Units are labels: nothing here converts a value.
        `    cd."scale" AS "scale",\n` +
        `    ${META_UNIT_LABEL_SQL} AS "unit",\n` +
        `    cd."unit_currency" AS "unit_currency",\n` +
        `    fm."ref_entity_key" AS "ref_entity_key",\n` +
        `    fm."ref_normalized_key" AS "ref_normalized_key"\n` +
        `  FROM "granted" g\n` +
        `    JOIN "field_mappings" fm ON fm."id" = g."field_mapping_id"\n` +
        `    JOIN "column_definitions" cd ON cd."id" = fm."column_definition_id"\n` +
        `    JOIN "connector_entities" ce ON ce."id" = fm."connector_entity_id"\n` +
        `    JOIN "wide_table_columns" wtc ON wtc."field_mapping_id" = fm."id"\n` +
        `    LEFT JOIN (VALUES ${BUILTIN_UNIT_VALUES_SQL}) bu("key", "suffix")\n` +
        `      ON bu."key" = cd."unit_builtin"\n` +
        `    LEFT JOIN "units" ou ON ou."id" = cd."unit_org_unit_id"\n` +
        `  WHERE cd."organization_id" = ${orgLiteral}\n` +
        `    AND cd."deleted" IS NULL\n` +
        `    AND fm."deleted" IS NULL\n` +
        `    AND ce."deleted" IS NULL\n` +
        `    AND wtc."deleted" IS NULL\n` +
        `    AND wtc."retired_at" IS NULL`,
      { barrier: true }
    );
    viewMap.set("_meta_columns", "_meta_columns");

    // `_meta_column_catalog` — the org's full column-definition catalog. It
    // is admin-facing (used when creating entities), so it is emitted only
    // for callers who can read column definitions class-wide (owner/admin via
    // `*`); a member session omits it so the catalog never leaks. #832: a
    // class-level check, so a member's conditional `created_by_system` read
    // doesn't widen it to the whole catalog.
    if (set.can("resource.read", { type: "column_definition" })) {
      pushTempView(
        views,
        `"_meta_column_catalog"`,
        `  SELECT\n` +
          `    "id" AS "column_definition_id",\n` +
          `    "key" AS "column_key",\n` +
          `    "label" AS "label",\n` +
          `    "type"::text AS "type",\n` +
          `    "description" AS "description"\n` +
          `  FROM "column_definitions"\n` +
          `  WHERE "organization_id" = ${orgLiteral}\n` +
          `    AND "deleted" IS NULL`,
        { barrier: true }
      );
      viewMap.set("_meta_column_catalog", "_meta_column_catalog");
    }

    return {
      views,
      viewMap,
      guardedViews,
      viewColumns,
      viewEntities,
      barrierViews,
    };
  }

  /**
   * #644: check a SQL filter an author is about to save, against the entity's
   * current columns. It is validated (`400 CURATED_VIEW_INVALID_FILTER_SQL`,
   * with the refused construct's position), then created as a session view
   * and read (LIMIT 0) as the reader role, so a type error, a non-boolean
   * result or a wrong function signature is refused now with Postgres's own
   * reason rather than breaking the view later. Returns the referenced keys.
   * Runs on `client` (a savepoint when it is a transaction), so a write that
   * holds the view-dependency lock checks under it.
   */
  async dryRunViewFilterSql(
    draft: { connectorEntityId: string; filterSql: string },
    organizationId: string,
    client: DbClient = db
  ): Promise<{ keys: string[] }> {
    const stmt = await this.deps.statementCache.get(
      draft.connectorEntityId,
      client
    );
    const { keys } = validateViewFilterSql(
      draft.filterSql,
      new Set(stmt.columns.map((c) => c.normalizedKey))
    );
    const build = await this.buildSingleViewSession(
      draftView(draft.connectorEntityId, draft.filterSql),
      [],
      organizationId,
      { exposeCreated: false },
      client
    );
    try {
      await this.runInViewSession(
        organizationId,
        build,
        client,
        (tx) =>
          tx.execute(
            sql.raw(`SELECT * FROM ${quoteIdent(SINGLE_VIEW)} LIMIT 0`)
          ),
        { failOnGuardedError: true }
      );
    } catch (err) {
      throw filterSqlVerdict(err);
    }
    return { keys };
  }

  /**
   * #644: the first rows a draft SQL filter selects, for the author to check
   * before saving: up to {@link CURATED_VIEW_FILTER_SQL_PREVIEW_ROWS} rows
   * (keyed by normalizedKey, plus `_record_id`) and whether more match. No
   * total is counted: an unbounded count behind a typing author is a pool
   * hazard (#698). Read as the reader role, under the statement timeout,
   * like the saved view would be. `fieldMappingIds` narrows the columns.
   */
  async previewViewFilterSql(
    draft: {
      connectorEntityId: string;
      filterSql: string;
      fieldMappingIds?: string[];
    },
    organizationId: string,
    client: DbClient = db
  ): Promise<CuratedViewFilterSqlPreviewResponsePayload> {
    const stmt = await this.deps.statementCache.get(
      draft.connectorEntityId,
      client
    );
    validateViewFilterSql(
      draft.filterSql,
      new Set(stmt.columns.map((c) => c.normalizedKey))
    );
    const projection = draft.fieldMappingIds?.length
      ? stmt.columns.filter((c) =>
          draft.fieldMappingIds!.includes(c.fieldMappingId)
        )
      : [...stmt.columns];
    const build = await this.buildSingleViewSession(
      draftView(draft.connectorEntityId, draft.filterSql),
      projection,
      organizationId,
      { exposeCreated: false },
      client
    );
    const selectList = [
      `w."_record_id" AS "_record_id"`,
      ...projection.map((c) =>
        projectColumnAs(
          `w.${quoteIdent(c.columnName)}`,
          c.normalizedKey,
          c.pgType
        )
      ),
    ].join(", ");
    let rows: Record<string, unknown>[];
    try {
      rows = await this.runInViewSession(
        organizationId,
        build,
        client,
        async (tx) =>
          (await tx.execute(
            sql.raw(
              `SELECT ${selectList} FROM ${quoteIdent(SINGLE_VIEW)} w ` +
                `ORDER BY w."_record_id" LIMIT ${CURATED_VIEW_FILTER_SQL_PREVIEW_ROWS + 1}`
            )
          )) as unknown as Record<string, unknown>[],
        { failOnGuardedError: true }
      );
    } catch (err) {
      throw filterSqlVerdict(err);
    }
    const keys = new Set(projection.map((c) => c.normalizedKey));
    const columns = (await resolveColumns(draft.connectorEntityId)).filter(
      (c) => keys.has(c.normalizedKey)
    );
    return {
      columns,
      records: rows.slice(0, CURATED_VIEW_FILTER_SQL_PREVIEW_ROWS),
      hasMore: rows.length > CURATED_VIEW_FILTER_SQL_PREVIEW_ROWS,
    };
  }

  /**
   * #644: the top-level key names of an entity's JSON columns, from up to
   * `sampleRows` rows, for the filter suggester to name JSON paths with.
   * Structure only: no value leaves this method. Read as the reader role.
   */
  async sampleJsonKeys(
    connectorEntityId: string,
    organizationId: string,
    normalizedKeys: string[],
    opts: { sampleRows?: number; keysPerColumn?: number } = {},
    client: DbClient = db
  ): Promise<Map<string, string[]>> {
    const sampleRows = Math.trunc(opts.sampleRows ?? 20);
    const keysPerColumn = opts.keysPerColumn ?? 50;
    const stmt = await this.deps.statementCache.get(connectorEntityId, client);
    const columns = stmt.columns.filter((c) =>
      normalizedKeys.includes(c.normalizedKey)
    );
    const out = new Map<string, string[]>();
    if (columns.length === 0) return out;
    const build = await this.buildSingleViewSession(
      draftView(connectorEntityId, null),
      columns,
      organizationId,
      { exposeCreated: false },
      client
    );
    const pairs = columns
      .map(
        (c) =>
          `(${quoteLiteral(c.normalizedKey)}, w.${quoteIdent(c.columnName)}::jsonb)`
      )
      .join(", ");
    const rows = await this.runInViewSession(
      organizationId,
      build,
      client,
      async (tx) =>
        (await tx.execute(
          sql.raw(
            `SELECT DISTINCT s.k AS column_key, j AS json_key\n` +
              `  FROM (SELECT * FROM ${quoteIdent(SINGLE_VIEW)} LIMIT ${sampleRows}) w\n` +
              `  CROSS JOIN LATERAL (VALUES ${pairs}) s(k, v)\n` +
              `  CROSS JOIN LATERAL jsonb_object_keys(\n` +
              `    CASE WHEN jsonb_typeof(s.v) = 'object' THEN s.v ELSE '{}'::jsonb END\n` +
              `  ) j\n` +
              `  ORDER BY 1, 2`
          )
        )) as unknown as Array<{ column_key: string; json_key: string }>
    );
    for (const { column_key, json_key } of rows) {
      const keys = out.get(column_key) ?? [];
      if (keys.length < keysPerColumn) keys.push(json_key);
      out.set(column_key, keys);
    }
    return out;
  }

  /**
   * #644: a one-view session for reading ONE curated view as the caller (the
   * records table, the identity lookup, the filter preview). The view is
   * named {@link SINGLE_VIEW} and projects the caller's readable `columns`;
   * a SQL-filtered view is the security_invoker pair, a FilterGroup view a
   * plain temp view with its rendered filter. `exposeCreated` adds the
   * record's `_created` / `_er_id` for the keyset sort on creation time.
   *
   * #1419: neither has a `security_barrier`, so search and paging keep their
   * indexes. That is safe only because the server writes every condition run
   * over {@link SINGLE_VIEW}, and none of them can fail on a row. Never run a
   * caller's SQL over this session.
   */
  private async buildSingleViewSession(
    view: CuratedViewSelect,
    columns: WideTableCachedColumn[],
    organizationId: string,
    opts: { exposeCreated: boolean },
    client: DbClient
  ): Promise<SessionViewBuild> {
    // #1470: a wide table holds its entity's organization's rows with no org
    // condition on the read, so an entity outside the caller's organization
    // is absent, for a draft as for a saved view.
    const owner = (await (client as typeof db).execute(
      sql`SELECT 1 FROM "connector_entities"
          WHERE "id" = ${view.connectorEntityId}
            AND "organization_id" = ${organizationId}`
    )) as unknown as unknown[];
    if (owner.length === 0) {
      logger.error(
        {
          event: "portal-sql.view-entity-org-mismatch",
          connectorEntityId: view.connectorEntityId,
          organizationId,
        },
        "Entity is not in the caller's organization; serving it as absent"
      );
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
        "Connector entity not found"
      );
    }
    const viewMap = new Map([[SINGLE_VIEW, SINGLE_VIEW]]);
    if (view.filterSql) {
      const guarded = await this.buildGuardedView(
        { ...view, key: SINGLE_VIEW },
        columns,
        organizationId,
        `__src${SINGLE_VIEW}`,
        client,
        { exposeCreated: opts.exposeCreated, barrier: false }
      );
      return { views: [], viewMap, guardedViews: [guarded] };
    }
    // A FilterGroup is rendered from validated, escaped parts (#599), so it
    // can sit in an ordinary view body.
    const filterWhere = await this.renderViewFilterWhere(
      view,
      client,
      (message) =>
        new ApiError(500, ApiCode.CURATED_VIEW_INVALID_FILTER, message)
    );
    const views = buildTableViewStatements({
      viewId: view.id,
      viewKey: SINGLE_VIEW,
      connectorEntityId: view.connectorEntityId,
      organizationId,
      projectedColumns: columns.map((c) => c.columnName),
      exposeCreated: opts.exposeCreated,
      ...(filterWhere ? { where: `(${filterWhere})` } : {}),
    });
    return { views, viewMap };
  }

  /**
   * #644: run `fn` in a reader-role session over `build`, then roll the
   * transaction back (temp views and grants never outlive the read). A
   * {@link SINGLE_VIEW} that failed to create is `409
   * CURATED_VIEW_FILTER_SQL_BROKEN`, never an empty page passed off as data.
   */
  private async runInViewSession<T>(
    organizationId: string,
    build: SessionViewBuild,
    client: DbClient,
    fn: (tx: SessionTx) => Promise<T>,
    opts: { failOnGuardedError?: boolean } = {}
  ): Promise<T> {
    await PortalSqlReaderRoleService.assertUsable();
    // #1407: resolved before the transaction holds a connection (#314).
    const { timeZone } =
      await OrganizationTimeZoneService.resolve(organizationId);
    try {
      await (client as typeof db).transaction(async (tx) => {
        const opened = await openSqlSession(tx, build, {
          statementTimeoutMs: STATEMENT_TIMEOUT_MS,
          failOnGuardedError: opts.failOnGuardedError,
          timeZone,
          organizationId,
        });
        if (opened.degradedViewKeys.has(SINGLE_VIEW)) {
          throw new ApiError(
            409,
            ApiCode.CURATED_VIEW_FILTER_SQL_BROKEN,
            "This view's filter no longer runs against its columns. Edit the filter to repair the view."
          );
        }
        let result: T;
        try {
          result = await fn(tx);
        } catch (err) {
          // A saved SQL filter can fail on the rows themselves (a cast a
          // value doesn't fit). That's the view's fault, not the reader's:
          // a 409 naming no value, since Postgres's text can quote a cell
          // the reader can't see. Authoring reads keep the reason (400).
          const { code } = unwrapPgError(err);
          if (
            !opts.failOnGuardedError &&
            (build.guardedViews?.length ?? 0) > 0 &&
            code?.startsWith("22")
          ) {
            throw new ApiError(
              409,
              ApiCode.CURATED_VIEW_FILTER_SQL_BROKEN,
              "This view's filter fails on some of its rows. Edit the filter to repair the view."
            );
          }
          throw err;
        }
        throw new ViewSessionResult(result);
      });
    } catch (err) {
      if (err instanceof ViewSessionResult) return err.value as T;
      throw err;
    }
    throw new Error("view session returned without a result");
  }

  /**
   * #644: the session pair for a SQL-filtered view. The stored fragment is
   * re-validated and spliced onto the entity's current columns here; if it no
   * longer renders, the view is created empty (fail closed) rather than
   * failing the whole session.
   */
  private async buildGuardedView(
    view: CuratedViewSelect,
    columns: WideTableCachedColumn[],
    organizationId: string,
    sourceName: string,
    client: DbClient,
    opts: { exposeCreated?: boolean; barrier?: boolean } = {}
  ): Promise<GuardedSessionView> {
    const stmt = await this.deps.statementCache.get(
      view.connectorEntityId,
      client
    );
    const columnNameByKey = new Map(
      stmt.columns.map((c) => [c.normalizedKey, c.columnName])
    );
    const args = {
      viewId: view.id,
      viewKey: view.key,
      sourceName,
      connectorEntityId: view.connectorEntityId,
      organizationId,
      projectedColumns: columns.map((c) => c.columnName),
      ...opts,
    };
    try {
      const { keys } = validateViewFilterSql(
        view.filterSql!,
        new Set(columnNameByKey.keys())
      );
      return buildGuardedViewStatements({
        ...args,
        filterColumns: keys.map((k) => columnNameByKey.get(k)!),
        renderedWhere: renderViewFilterSql(view.filterSql!, columnNameByKey),
      });
    } catch (err) {
      // Created empty (fail closed, never widened) and reported degraded by
      // openSqlSession, which also refuses it outright for a dry-run.
      return {
        ...buildGuardedViewStatements({
          ...args,
          filterColumns: [],
          renderedWhere: "FALSE",
        }),
        broken: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * #1389: the guarded pair for a pinned view composed over a reader's base
   * view, when either filter is SQL. Each filter renders to `w."c_…"` over
   * the source view, which carries both filters' columns; the reader-facing
   * view projects only `columns` (the two views' shared ones). The base's
   * filter runs first, behind its own barrier (#1419), when the pinned
   * view's filter could fail on a row the base hides. A filter that
   * no longer renders creates the view empty (fail closed, never widened).
   */
  private async buildComposedGuardedView(
    view: CuratedViewSelect,
    base: CuratedViewSelect,
    columns: WideTableCachedColumn[],
    organizationId: string,
    sourceName: string,
    baseName: string,
    client: DbClient
  ): Promise<GuardedSessionView> {
    const stmt = await this.deps.statementCache.get(
      view.connectorEntityId,
      client
    );
    const columnNameByKey = new Map(
      stmt.columns.map((c) => [c.normalizedKey, c.columnName])
    );
    const args = {
      viewId: view.id,
      viewKey: view.key,
      sourceName,
      connectorEntityId: view.connectorEntityId,
      organizationId,
      projectedColumns: columns.map((c) => c.columnName),
    };
    const types = Object.fromEntries(
      (await resolveColumns(view.connectorEntityId)).map((c) => [
        c.normalizedKey,
        c.type,
      ])
    );
    const render = (v: CuratedViewSelect) => {
      if (v.filterSql) {
        const { keys } = validateViewFilterSql(
          v.filterSql,
          new Set(columnNameByKey.keys())
        );
        return {
          where: renderViewFilterSql(v.filterSql, columnNameByKey),
          keys,
        };
      }
      if (!v.filter) {
        return { where: "TRUE", keys: [] as string[] };
      }
      const rendered = renderFilterGroupToSql(v.filter, stmt, types);
      if (typeof rendered !== "string") throw new Error(rendered.message);
      return {
        where: rendered,
        keys: [...collectFilterFields(v.filter)],
      };
    };
    try {
      const pinned = render(view);
      const own = render(base);
      // Only a SQL filter can fail on a row, and only a base with a filter
      // hides any. Otherwise a second barrier would just cost the pinned
      // view's filter its indexes.
      const needsBarrier =
        view.filterSql !== null &&
        (base.filterSql !== null || base.filter !== null);
      const filterColumns = [pinned, own].flatMap((p) =>
        p.keys.map((k) => {
          const name = columnNameByKey.get(k);
          if (!name) throw new Error(`unknown column: ${k}`);
          return name;
        })
      );
      return buildGuardedViewStatements({
        ...args,
        filterColumns,
        ...(needsBarrier
          ? {
              renderedWhere: pinned.where,
              base: { name: baseName, renderedWhere: own.where },
            }
          : { renderedWhere: `(${pinned.where})\n  AND (${own.where})` }),
      });
    } catch (err) {
      return {
        ...buildGuardedViewStatements({
          ...args,
          filterColumns: [],
          renderedWhere: "FALSE",
        }),
        broken: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Execute an LLM-supplied SELECT against the station's per-call
   * temp-view set. See the file header for the full pipeline.
   */
  async runSqlQuery(params: PortalSqlParams): Promise<
    PortalSqlResponse & {
      exactTotal?: number | null;
      appliedOrder?: HandleOrder | null;
      viewSql?: string;
      resultColumns?: string[];
      columnMeta?: ResultColumnMeta[];
    }
  > {
    const caps = {
      rowCap: params.rowCap ?? PORTAL_SQL_DEFAULTS.rowCap,
      cellCap: params.cellCap ?? PORTAL_SQL_DEFAULTS.cellCap,
      payloadCap: params.payloadCap ?? PORTAL_SQL_DEFAULTS.payloadCap,
    };
    const statementTimeoutMs =
      params.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS;

    // 1. Static validation — throws PORTAL_SQL_FORBIDDEN on violation.
    const { cleaned, needsImplicitLimit, relations } = validatePortalSql(
      params.sql
    );

    // 2. Optional implicit LIMIT wrap.
    const { sql: wrappedSql, appliedLimit } = needsImplicitLimit
      ? applyImplicitLimit(cleaned, caps.rowCap)
      : { sql: cleaned, appliedLimit: null as number | null };

    // 3. Open a transaction, set the statement_timeout safety stop,
    //    materialise the view set, *then* flip the connection into
    //    `READ ONLY` mode before executing the LLM SQL.
    //
    // Postgres rejects `CREATE TEMP VIEW` while
    // `transaction_read_only = on`, so the read-only flag has to come
    // *after* the view DDL — `SET LOCAL transaction_read_only = on`
    // applies for the remainder of the transaction regardless of when
    // it is issued, so the LLM SQL still runs under the read-only
    // guard.
    // Build the session-view DDL BEFORE opening the transaction — its own
    // pooled reads (capabilities, entity + column metadata) must not run while
    // this txn holds a connection, or concurrent callers deadlock the pool
    // (each holds one connection and blocks acquiring a second). See the tile
    // renderer for the acute fan-out case. (#314)
    const build = await this.resolveViewsForSession(
      scopeOfCall(params.stationId, params.session),
      params.organizationId,
      params.principal ?? userPrincipal(params.userId),
      db,
      params.session
    );
    // #660: the statement may reference only this session's views (the
    // caller's granted curated views + the _meta_* views it emitted). Checked
    // before the txn — nothing reaches Postgres otherwise.
    assertRelationsAllowed(relations, build);
    // #660: refuse (503) rather than run as the API's role.
    await PortalSqlReaderRoleService.assertUsable();
    // #1407: the org's clock, read before the txn holds a connection (#314).
    const { timeZone } = await OrganizationTimeZoneService.resolve(
      params.organizationId
    );

    try {
      await db.transaction(async (tx) => {
        // #660: views, then the reader role, then read-only. From here the
        // gate-passed LLM SQL can read only this session's views.
        await openSqlSession(tx, build, {
          statementTimeoutMs,
          timeZone,
          organizationId: params.organizationId,
          // #1470: a reader's search runs on the result's rows, so a re-read
          // through a view keeps every barrier.
          liftBarriersOf: params.view
            ? []
            : await barriersSafeToLift(build, cleaned, tx),
        });

        let rows: Record<string, unknown>[];
        // #1267: read the result's columns (a zero-row run), then stage in
        // its total order. The describe runs under the same session and
        // reader role, so it can read nothing the query itself couldn't.
        let executedSql = wrappedSql;
        let appliedOrder: HandleOrder | null = null;
        // #1305: the query the count runs over: the view when there is one.
        let countedSql = cleaned;
        let viewSql: string | undefined;
        if (params.view) {
          let columns: ResultColumn[];
          try {
            const described = (await tx.execute(
              sql.raw(`SELECT * FROM (${fenceSql(cleaned)}) _d LIMIT 0`)
            )) as unknown as { columns?: ResultColumn[] };
            columns = (described.columns ?? []).map((c) => ({
              name: c.name,
              type: c.type,
            }));
          } catch (err) {
            throw translateExecutionError(err);
          }
          // The wrapper is built from quoted literals and names checked
          // against these columns, and runs in this session, under its views,
          // reader role and read-only transaction (see portal-sql-view.util).
          const built = buildViewSql({
            sql: cleaned,
            columns,
            view: params.view.view,
            parentOrder: params.view.parentOrder,
            parentContinuable: params.view.parentContinuable,
          });
          appliedOrder = built.order;
          countedSql = built.sql;
          viewSql = built.sql;
          executedSql = `${built.sql} LIMIT ${caps.rowCap + 1}`;
        } else if (params.stableOrder && needsImplicitLimit) {
          let columns: ResultColumn[];
          try {
            const described = (await tx.execute(
              sql.raw(`SELECT * FROM (${fenceSql(cleaned)}) _d LIMIT 0`)
            )) as unknown as { columns?: ResultColumn[] };
            columns = (described.columns ?? []).map((c) => ({
              name: c.name,
              type: c.type,
            }));
          } catch (err) {
            throw translateExecutionError(err);
          }
          appliedOrder = resolveHandleOrder(cleaned, columns);
          if (appliedOrder) {
            executedSql =
              `SELECT * FROM (${fenceSql(cleaned)}) _s` +
              ` ORDER BY ${orderBySql(appliedOrder)} LIMIT ${caps.rowCap + 1}`;
          }
        }
        // #1305: the result's column names as Postgres sent them, a name
        // the result has twice included and present with no rows, so a
        // handle can refuse a sort before a build is charged.
        let resultColumns: string[] | undefined;
        let fields: DescribedResultColumn[] | undefined;
        try {
          const result = await tx.execute(sql.raw(executedSql));
          rows = result as unknown as Record<string, unknown>[];
          fields = (result as unknown as { columns?: DescribedResultColumn[] })
            .columns;
          if (fields) resultColumns = fields.map((c) => c.name);
        } catch (err) {
          throw translateExecutionError(err);
        }
        // #1349: each result column's type, and the unit and scale of one
        // projected straight from an entity view column.
        // #1370: and a library function's result its rule's unit, read
        // from the statement's own targets. A curated view's wrapper
        // projects its own columns, so it isn't lined up with them.
        const columnMeta = fields
          ? await describeResultColumns(
              tx,
              fields,
              params.view ? undefined : cleaned
            )
          : undefined;

        // #340: exact total via a same-txn COUNT(*) over the UNWRAPPED query
        // (no LIMIT). The staged rows are already fetched above, so a count
        // timeout/error is isolated to `exactTotal: null` and never loses the
        // handle. This must be the LAST DB statement before the rollback
        // sentinel — after an aborted-txn error no further statement runs.
        let exactTotal: number | null = null;
        if (params.computeExactTotal) {
          try {
            const counted = (await tx.execute(
              sql.raw(
                `SELECT count(*)::bigint AS n FROM (${fenceSql(countedSql)}) _c`
              )
            )) as unknown as Array<{ n: string | number }>;
            const n = Number(counted[0]?.n);
            exactTotal = Number.isFinite(n) ? n : null;
          } catch {
            exactTotal = null;
          }
        }

        // 4. Envelope.
        const {
          rows: capped,
          totalCount,
          capped: rowCapped,
        } = applyRowCap(rows, caps.rowCap);
        const cellCapped = applyCellCap(capped, caps.cellCap);
        const envelope = buildResponse(
          cellCapped,
          totalCount,
          rowCapped,
          appliedLimit,
          caps.rowCap,
          caps.payloadCap,
          PORTAL_SQL_DEFAULTS.truncatedSampleSize
        );

        // Force rollback so the session-scoped temp views are dropped
        // before the connection returns to the pool. The sentinel
        // carries the response (+ #340 exactTotal) out through the catch.
        throw new PortalSqlTxResult<
          PortalSqlResponse & {
            exactTotal?: number | null;
            appliedOrder?: HandleOrder | null;
            viewSql?: string;
            resultColumns?: string[];
            columnMeta?: ResultColumnMeta[];
          }
        >({
          ...envelope,
          ...(params.computeExactTotal ? { exactTotal } : {}),
          ...(params.stableOrder || params.view ? { appliedOrder } : {}),
          ...(viewSql !== undefined ? { viewSql } : {}),
          ...((params.stableOrder || params.view) && resultColumns
            ? { resultColumns }
            : {}),
          ...(columnMeta ? { columnMeta } : {}),
        });
      });
    } catch (err) {
      if (err instanceof PortalSqlTxResult) {
        return err.value as PortalSqlResponse & {
          exactTotal?: number | null;
          appliedOrder?: HandleOrder | null;
          viewSql?: string;
          resultColumns?: string[];
          columnMeta?: ResultColumnMeta[];
        };
      }
      throw err;
    }

    // Drizzle's transaction wrapper either commits (we never reach here
    // — the sentinel above always throws) or re-throws the inner error
    // (handled above). This branch should be unreachable.
    /* istanbul ignore next */
    throw new Error("portal sql transaction returned without a result");
  }

  /**
   * Predictive cost probe for the job-tier escalation trigger (#130 E1b,
   * spec D8a). Runs `EXPLAIN (FORMAT JSON)` over the validated, implicit-
   * LIMIT-wrapped query — **non-executing**, so it returns PG's estimated
   * total plan cost + output rows without scanning the table.
   *
   * Built on the same READ ONLY + per-call temp-view pipeline as
   * `runSqlQuery` (the LLM SQL references the station's entity-key views,
   * which only exist inside that transaction), then rolls the transaction
   * back via the shared sentinel so the temp views are dropped.
   *
   * The caller (`sql_query`) compares `totalCost` against
   * `environment.SQL_QUERY_JOB_COST_THRESHOLD` to decide whether to
   * escalate up front. EXPLAIN failures are the caller's to handle (it
   * degrades to the synchronous path + 30s backstop on a null/throw),
   * so this throws on invalid SQL rather than swallowing.
   */
  async explainSqlQuery(params: {
    sql: string;
    stationId: string | null;
    organizationId: string;
    userId: string;
    /** #1248: see {@link PortalSqlParams.principal}. */
    principal?: SessionPrincipal;
    session?: SessionOptions;
  }): Promise<{ totalCost: number; estimatedRows: number }> {
    // Mirror runSqlQuery's validation + implicit-LIMIT wrap so the probed
    // plan matches what the synchronous path would actually run.
    const { cleaned, needsImplicitLimit, relations } = validatePortalSql(
      params.sql
    );
    const { sql: wrappedSql } = needsImplicitLimit
      ? applyImplicitLimit(cleaned, PORTAL_SQL_DEFAULTS.rowCap)
      : { sql: cleaned };

    // Build the session-view DDL before the txn — same pool-deadlock avoidance
    // as runSqlQuery / the tile renderer. (#314)
    const build = await this.resolveViewsForSession(
      scopeOfCall(params.stationId, params.session),
      params.organizationId,
      params.principal ?? userPrincipal(params.userId),
      db,
      params.session
    );
    // #660: the statement may reference only this session's views (the
    // caller's granted curated views + the _meta_* views it emitted). Checked
    // before the txn — nothing reaches Postgres otherwise.
    assertRelationsAllowed(relations, build);
    await PortalSqlReaderRoleService.assertUsable();
    // #1407: the same clock as runSqlQuery, so the plan matches the run.
    const { timeZone } = await OrganizationTimeZoneService.resolve(
      params.organizationId
    );

    try {
      await db.transaction(async (tx) => {
        await openSqlSession(tx, build, {
          statementTimeoutMs: STATEMENT_TIMEOUT_MS,
          timeZone,
          organizationId: params.organizationId,
          // #1470: the views the run lifts, so the plan is the run's.
          liftBarriersOf: await barriersSafeToLift(build, cleaned, tx),
        });

        const res = await tx.execute(
          sql.raw(`EXPLAIN (FORMAT JSON) ${wrappedSql}`)
        );
        const estimate = parseExplainEstimate(res);

        // Roll back so the session-scoped temp views are dropped; the
        // sentinel carries the estimate out through the catch below.
        throw new PortalSqlTxResult<{
          totalCost: number;
          estimatedRows: number;
        }>(estimate);
      });
    } catch (err) {
      if (err instanceof PortalSqlTxResult) {
        return err.value as { totalCost: number; estimatedRows: number };
      }
      throw translateExecutionError(err);
    }

    /* istanbul ignore next */
    throw new Error("portal sql EXPLAIN transaction returned without a result");
  }
}

/**
 * Pull `Total Cost` + `Plan Rows` from an `EXPLAIN (FORMAT JSON)` result.
 * PG returns a single row whose `QUERY PLAN` column holds a one-element
 * array of `{ Plan: { ... } }`. postgres-js may hand the JSON back either
 * already-parsed (array/object) or as a string, so handle both. Missing
 * fields fall back to 0 (the caller treats a 0 cost as "do not escalate").
 */
function parseExplainEstimate(result: unknown): {
  totalCost: number;
  estimatedRows: number;
} {
  const rows = Array.isArray(result)
    ? (result as Array<Record<string, unknown>>)
    : [];
  const planColumn = rows[0]?.["QUERY PLAN"];
  const parsed =
    typeof planColumn === "string"
      ? (JSON.parse(planColumn) as unknown)
      : planColumn;
  const planNode = Array.isArray(parsed)
    ? (parsed[0] as { Plan?: Record<string, unknown> } | undefined)
    : undefined;
  const plan = planNode?.Plan ?? {};
  return {
    totalCost: Number(plan["Total Cost"] ?? 0),
    estimatedRows: Number(plan["Plan Rows"] ?? 0),
  };
}

/**
 * Re-route a Postgres execution error to a portal-friendly ApiError.
 * Specifically:
 *
 *   - `42P01 undefined_table` → `PORTAL_SQL_FORBIDDEN` with an
 *     "unknown entity: <name>" hint (a view not granted, or hallucinated).
 *   - `57014 query_canceled`  → `PORTAL_SQL_TIMEOUT`.
 *   - `25006 read_only_sql_transaction` → `PORTAL_SQL_FORBIDDEN` (the
 *     LLM bypassed the deny-list somehow; the tx-level read-only flag
 *     caught it). Shouldn't happen in practice.
 *
 *   - `42703` (#727) → `PORTAL_SQL_FORBIDDEN` with an "unknown column: <name>"
 *     message. A column the view doesn't expose to the caller (dropped from
 *     its projection, or hidden by their grants) is indistinguishable from
 *     one that doesn't exist, the sibling of 42P01.
 *
 * 42P01 and 42703 carry `details.reason: "stale_reference"`, so a caller can
 * tell "this query names something the caller's views don't expose" from any
 * other refusal without matching on the wording (widget refresh does).
 *
 * Any other Postgres error propagates as-is so the existing API error
 * pipeline handles it.
 */
function translateExecutionError(err: unknown): unknown {
  // Drizzle wraps the postgres-js error in `DrizzleQueryError` whose `cause` is
  // the original pg error; the code/message we want live on the cause. Shared
  // with the map-tile service so the unwrap can't drift (#449).
  const { code, message: rawMessage } = unwrapPgError(err);
  const message = rawMessage ?? "";

  if (code === "42P01") {
    const match = /relation "([^"]+)" does not exist/i.exec(message);
    const missing = match?.[1] ?? "(unknown relation)";
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `unknown entity: ${missing}`,
      { reason: STALE_REFERENCE }
    );
  }
  if (code === "42703") {
    // #727: a column the view doesn't expose to this caller (dropped from the
    // projection, or hidden by their grants) is indistinguishable from one
    // that doesn't exist, the sibling of 42P01's "unknown entity".
    const match =
      /column "([^"]+)" does not exist/i.exec(message) ??
      /column (.+?) does not exist/i.exec(message);
    const missing = match?.[1] ?? "(unknown column)";
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `unknown column: ${missing}`,
      { reason: STALE_REFERENCE }
    );
  }
  // #1370: a call Postgres can't match to argument types.
  const typeError = functionTypeError(code, message);
  if (typeError) return typeError;
  const periodError = periodSetError(code, message);
  if (periodError) return periodError;
  // #1370: a value Postgres rejected, or OVER on a plain function.
  const valueError = executionValueError(code, message);
  if (valueError) return valueError;
  if (code === "57014") {
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_TIMEOUT,
      "query timed out (30s)"
    );
  }
  if (code === "25006") {
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "write attempt blocked by read-only transaction"
    );
  }
  return err;
}

export const PortalSqlService = new PortalSqlServiceImpl();
