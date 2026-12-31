/**
 * Advanced filter SQL generation against typed wide-table columns.
 *
 * Operator builders reference typed `er__<id>` columns via a
 * `columnRef(normalizedKey)` resolver supplied by the caller — no
 * JSONB casts, no regex guards.
 *
 * Two entry points:
 *
 *   - `parseFilterPayload(encoded, columnDefs)` — decode + validate the
 *     base64 expression. Returns `{ expression, columnTypes }` or a
 *     `FilterValidationError`.
 *   - `buildFilterSqlForEntity(expression, stmt, columnTypes)` — emit
 *     the typed-column WHERE fragment.
 *
 * All user-provided values are bound as parameters — never interpolated.
 */

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import {
  validateFilterLimits,
  validateOperatorTypeCompat,
  FilterExpressionSchema,
} from "@portalai/core/contracts";
import type {
  FilterGroup,
  FilterCondition,
  FilterOperator,
  ResolvedColumn,
} from "@portalai/core/contracts";
import type { ColumnDataType } from "@portalai/core/models";

import type { CachedStatements } from "../services/wide-table-statement.cache.js";
import { findNul } from "./nul-character.util.js";

// ── Public API ──────────────────────────────────────────────────────

export interface FilterSQLResult {
  where: SQL;
}

export interface FilterValidationError {
  message: string;
}

export function isFilterError(
  result: FilterSQLResult | FilterValidationError
): result is FilterValidationError {
  return "message" in result;
}

/**
 * Decode + validate a base64-encoded filter expression against the
 * supplied column definitions. Returns the parsed expression + a
 * normalizedKey → type map, or a structured `FilterValidationError`.
 */
export function parseFilterPayload(
  encodedFilters: string,
  columnDefs: ResolvedColumn[]
):
  | {
      expression: FilterGroup;
      columnTypes: Record<string, ColumnDataType>;
    }
  | FilterValidationError {
  let parsed: unknown;
  try {
    const jsonStr = Buffer.from(encodedFilters, "base64").toString("utf-8");
    parsed = JSON.parse(jsonStr);
  } catch {
    return { message: "Invalid filter encoding: expected base64-encoded JSON" };
  }

  // #805: the expression rides the query base64-encoded, so the boundary's
  // `%00` check can't see a NUL in it, and Postgres can't bind one.
  const nul = findNul(parsed);
  if (nul) {
    return {
      message: `Invalid filter: ${nul.path ? `\`${nul.path}\`` : "the expression"} contains a NUL character (U+0000), which can't be stored`,
    };
  }

  const schemaResult = FilterExpressionSchema.safeParse(parsed);
  if (!schemaResult.success) {
    return {
      message: `Invalid filter structure: ${schemaResult.error.issues[0]?.message ?? "unknown error"}`,
    };
  }
  const expression = schemaResult.data;

  const limitsError = validateFilterLimits(expression);
  if (limitsError) return { message: limitsError };

  const columnTypes: Record<string, ColumnDataType> = {};
  for (const col of columnDefs) {
    columnTypes[col.normalizedKey] = col.type;
  }
  const compatErrors = validateOperatorTypeCompat(expression, columnTypes);
  if (compatErrors.length > 0) return { message: compatErrors[0] };

  return { expression, columnTypes };
}

/**
 * Build a parameterised WHERE fragment against typed wide-table
 * columns. Resolves each `condition.field` to a `"w"."c_*"` reference
 * via the statement cache. Returns `FilterValidationError`
 * (`message: "unknown column: <key>"`) for fields the cache doesn't know.
 */
export function buildFilterSqlForEntity(
  expression: FilterGroup,
  stmt: CachedStatements,
  columnTypes: Record<string, ColumnDataType>
): FilterSQLResult | FilterValidationError {
  try {
    const where = buildTypedGroupSQL(expression, stmt, columnTypes);
    return { where };
  } catch (err) {
    if (err instanceof FilterError) return { message: err.message };
    throw err;
  }
}

/**
 * Render a validated `FilterGroup` to an **inline** SQL WHERE fragment for a
 * `CREATE TEMP VIEW` definition (#599 curated-view row filter) — a view
 * definition cannot bind parameters, so the parameterised SQL from
 * `buildFilterSqlForEntity` is serialised with every value literal escaped.
 *
 * Injection-safe by construction: the input is a structured, schema-validated
 * `FilterGroup` (not raw SQL); column refs resolve only to the entity's cached
 * `c_*` columns (never user text); and every bound value passes through
 * `formatLiteral` (single-quote-escaped). Returns a `FilterValidationError`
 * (e.g. unknown column) unchanged.
 *
 * Its output must never be able to fail on a row's value (#1419, #1470):
 * a view with a form filter is read with no barrier, so its conditions can
 * run on any row of the wide table. An operator that can raise on a value
 * (a cast, a division, a function that refuses an argument) can't be added
 * here without giving such views a barrier.
 */
export function renderFilterGroupToSql(
  expression: FilterGroup,
  stmt: CachedStatements,
  columnTypes: Record<string, ColumnDataType>
): string | FilterValidationError {
  const built = buildFilterSqlForEntity(expression, stmt, columnTypes);
  if (isFilterError(built)) return built;
  const { sql: text, params } = new PgDialect().sqlToQuery(built.where);
  // Column refs are inlined by drizzle as `"w"."c_*"` (from the statement
  // cache, not params); only value params are `$N`, and each is replaced by a
  // safely-formatted literal. `\$(\d+)` keeps `$10` distinct from `$1`.
  return text.replace(/\$(\d+)/g, (_full, n: string) =>
    formatLiteral(params[Number(n) - 1])
  );
}

/**
 * Format a bound parameter as a safe inline SQL literal — the injection-safety
 * point for the inlined view filter. Strings are single-quote-escaped
 * (`'` → `''`); finite numbers and booleans render bare; everything else → NULL.
 */
function formatLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Build a sort expression against a typed wide-table column. Returns
 * `null` if the normalizedKey is unknown to the cache (caller falls
 * back to the default `created` order).
 */
export function buildSortExpression(
  stmt: CachedStatements,
  normalizedKey: string
): SQL | null {
  const refBuilder = stmt.columnRefByNormalizedKey.get(normalizedKey);
  if (!refBuilder) return null;
  return sql.raw(refBuilder("w"));
}

// ── Internals ───────────────────────────────────────────────────────

class FilterError extends Error {}

function buildTypedGroupSQL(
  group: FilterGroup,
  stmt: CachedStatements,
  columnTypes: Record<string, ColumnDataType>
): SQL {
  const parts = group.conditions.map((item) => {
    if ("combinator" in item) {
      return buildTypedGroupSQL(item, stmt, columnTypes);
    }
    return buildTypedConditionSQL(item, stmt, columnTypes[item.field]);
  });

  if (parts.length === 1) return parts[0];

  if (group.combinator === "and") {
    return sql.join(
      parts.map((p) => sql`(${p})`),
      sql` AND `
    );
  }
  return sql`(${sql.join(
    parts.map((p) => sql`(${p})`),
    sql` OR `
  )})`;
}

function buildTypedConditionSQL(
  condition: FilterCondition,
  stmt: CachedStatements,
  dataType: ColumnDataType
): SQL {
  const { field, operator, value } = condition;
  const refBuilder = stmt.columnRefByNormalizedKey.get(field);
  if (!refBuilder) {
    throw new FilterError(`unknown column: ${field}`);
  }
  const colRef = sql.raw(refBuilder("w"));

  if (operator === "is_empty") {
    return sql`(${colRef} IS NULL)`;
  }
  if (operator === "is_not_empty") {
    return sql`(${colRef} IS NOT NULL)`;
  }

  switch (dataType) {
    case "number":
      return buildTypedNumericCondition(colRef, operator, value);
    case "boolean":
      return buildTypedBooleanCondition(colRef, operator, value);
    case "date":
    case "datetime":
      return buildTypedDateCondition(colRef, operator, value);
    case "enum":
    case "reference":
      return buildTypedEnumCondition(colRef, operator, value);
    case "array":
    case "reference-array":
      return buildTypedArrayCondition(colRef, operator, value);
    case "string":
      // #649: a string column is `text`, so the cast is a no-op; leaving it
      // off keeps the predicate on the bare column the trigram index covers.
      return buildTypedStringCondition(colRef, operator, value, false);
    case "json":
    default:
      return buildTypedStringCondition(colRef, operator, value, true);
  }
}

function buildTypedStringCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown,
  castToText: boolean
): SQL {
  const val = String(value ?? "");
  const text = castToText ? sql`${colRef}::text` : colRef;
  switch (operator) {
    case "eq":
      return sql`${colRef} = ${val}`;
    case "neq":
      return sql`(${colRef} IS NULL OR ${colRef} <> ${val})`;
    case "contains":
      return ilikeContains(text, val);
    case "not_contains":
      return sql`(${colRef} IS NULL OR NOT ${ilikeContains(text, val)})`;
    case "starts_with":
      return sql`${text} ILIKE ${escapeLike(val) + "%"} ESCAPE '\\'`;
    case "ends_with":
      return sql`${text} ILIKE ${"%" + escapeLike(val)} ESCAPE '\\'`;
    default:
      return sql`TRUE`;
  }
}

function buildTypedNumericCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown
): SQL {
  const numVal = Number(value);
  switch (operator) {
    case "eq":
      return sql`${colRef} = ${numVal}`;
    case "neq":
      return sql`(${colRef} IS NULL OR ${colRef} <> ${numVal})`;
    case "gt":
      return sql`${colRef} > ${numVal}`;
    case "gte":
      return sql`${colRef} >= ${numVal}`;
    case "lt":
      return sql`${colRef} < ${numVal}`;
    case "lte":
      return sql`${colRef} <= ${numVal}`;
    case "between": {
      const [lo, hi] = parseBetweenValue(value);
      return sql`${colRef} >= ${Number(lo)} AND ${colRef} <= ${Number(hi)}`;
    }
    default:
      return sql`TRUE`;
  }
}

function buildTypedBooleanCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown
): SQL {
  const boolVal = String(value) === "true";
  switch (operator) {
    case "eq":
      return sql`${colRef} = ${boolVal}`;
    case "neq":
      return sql`(${colRef} IS NULL OR ${colRef} <> ${boolVal})`;
    default:
      return sql`TRUE`;
  }
}

function buildTypedDateCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown
): SQL {
  const dateStr = String(value ?? "");
  switch (operator) {
    case "eq":
      return sql`${colRef} = ${dateStr}`;
    case "neq":
      return sql`(${colRef} IS NULL OR ${colRef} <> ${dateStr})`;
    case "gt":
      return sql`${colRef} > ${dateStr}`;
    case "gte":
      return sql`${colRef} >= ${dateStr}`;
    case "lt":
      return sql`${colRef} < ${dateStr}`;
    case "lte":
      return sql`${colRef} <= ${dateStr}`;
    case "between": {
      const [lo, hi] = parseBetweenValue(value);
      return sql`${colRef} >= ${String(lo)} AND ${colRef} <= ${String(hi)}`;
    }
    default:
      return sql`TRUE`;
  }
}

function buildTypedEnumCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown
): SQL {
  switch (operator) {
    case "eq":
      return sql`${colRef} = ${String(value)}`;
    case "neq":
      return sql`(${colRef} IS NULL OR ${colRef} <> ${String(value)})`;
    case "in": {
      const arr = Array.isArray(value) ? value.map(String) : [String(value)];
      return sql`${colRef} IN (${sql.join(
        arr.map((v) => sql`${v}`),
        sql`, `
      )})`;
    }
    case "not_in": {
      const arr = Array.isArray(value) ? value.map(String) : [String(value)];
      return sql`(${colRef} IS NULL OR ${colRef} NOT IN (${sql.join(
        arr.map((v) => sql`${v}`),
        sql`, `
      )}))`;
    }
    default:
      return sql`TRUE`;
  }
}

/**
 * Escapes LIKE's wildcards (`%`, `_`) and its escape character, so a
 * contains / starts_with / ends_with value, or an entity records search term
 * (#821), matches literally (#678). Paired with an explicit `ESCAPE '\'`.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * A list search's "contains" match: case-insensitive, with `term` matched
 * literally (#1039). Every list `search` goes through this rather than
 * `ilike(col, `%${term}%`)`, which made `%` and `_` wildcards, so a search
 * for `%` returned every row. `like-search.guard.test.ts` enforces it.
 */
export function ilikeContains(column: SQLWrapper, term: string): SQL {
  return sql`${column} ILIKE ${"%" + escapeLike(term) + "%"} ESCAPE '\\'`;
}

/**
 * A "starts with" match: case-insensitive, `term` matched literally. The
 * command palette's prefix ranking and `#tag` match (#1076) use it.
 */
export function ilikeStartsWith(column: SQLWrapper, term: string): SQL {
  return sql`${column} ILIKE ${escapeLike(term) + "%"} ESCAPE '\\'`;
}

function buildTypedArrayCondition(
  colRef: SQL,
  operator: FilterOperator,
  value: unknown
): SQL {
  const val = String(value ?? "");
  switch (operator) {
    case "contains":
      return sql`${colRef} @> ARRAY[${val}]::text[]`;
    case "not_contains":
      return sql`(${colRef} IS NULL OR NOT (${colRef} @> ARRAY[${val}]::text[]))`;
    default:
      return sql`TRUE`;
  }
}

/**
 * Parses a `between` value. Expects either a two-element array or
 * a comma-separated string. Returns [low, high].
 */
function parseBetweenValue(value: unknown): [string, string] {
  if (Array.isArray(value) && value.length >= 2) {
    return [String(value[0]), String(value[1])];
  }
  const parts = String(value).split(",");
  return [parts[0]?.trim() ?? "", parts[1]?.trim() ?? ""];
}
