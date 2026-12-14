/**
 * A search and sort over a query handle's whole result (#1305).
 *
 * A paged table searches and sorts on the server: the parent handle's query is
 * re-run wrapped as `SELECT * FROM (<sql>) "_v" WHERE <search> ORDER BY
 * <sort>`, and the result is staged as a derived handle that pages like any
 * other (#1267). A handle with no query to re-run is searched and sorted over
 * its saved copy instead (`applyViewToRows`).
 *
 * The wrapper is built inside the query's own session, after the zero-row
 * describe, so it knows the result's real column names and types. A search
 * term enters SQL only as one quoted literal, LIKE-escaped; a sort column
 * only by name, after it is checked against the result and quoted. So
 * nothing a reader types can leave its literal or name a column the result
 * doesn't have.
 */

import { createHash } from "node:crypto";

import type { QueryHandleSnapshotQuery } from "@portalai/core/contracts";

import { ApiCode } from "../constants/api-codes.constants.js";
import { escapeLike } from "../utils/filter-sql.util.js";
import { ApiError } from "./http.service.js";
import {
  isScalarKeyType,
  orderBySql,
  quoteIdent,
  sqlLiteral,
  type HandleOrder,
  type ResultColumn,
} from "./portal-sql-order.util.js";
import { fenceSql } from "./portal-sql-validation.util.js";

export interface HandleViewSort {
  column: string;
  direction: "asc" | "desc";
}

/** A reader's search and sort over a handle's whole result. */
export interface HandleView {
  search?: string;
  sort?: HandleViewSort;
}

/** The view a read asks for, or null when it asks for neither. */
export function viewFromQuery(
  q: Partial<Pick<QueryHandleSnapshotQuery, "search" | "sortBy" | "sortDir">>
): HandleView | null {
  const view: HandleView = {};
  if (q.search) view.search = q.search;
  if (q.sortBy) {
    view.sort = { column: q.sortBy, direction: q.sortDir ?? "asc" };
  }
  return view.search || view.sort ? view : null;
}

/** A short, stable key for a view: the same search and sort, the same key. */
export function viewKey(view: HandleView): string {
  const canonical = JSON.stringify([
    view.search ?? null,
    view.sort?.column ?? null,
    view.sort?.direction ?? null,
  ]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** Names that appear more than once in a result (a join's `a.id, b.id`):
 *  the wrapper can't refer to them without Postgres calling them ambiguous. */
function duplicatedNames(columns: ResultColumn[]): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const c of columns) (seen.has(c.name) ? dup : seen).add(c.name);
  return dup;
}

/** #1305: a sort must name exactly one column of the result, or it is
 *  400 `PORTAL_SQL_INVALID_QUERY` with its reason. The read route checks the
 *  parent's schema with it before charging a build, so a refused sort costs
 *  nothing; the build checks the re-run's columns again. */
export function assertSortableColumn(names: string[], column: string): void {
  const count = names.filter((name) => name === column).length;
  if (count === 0) {
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_INVALID_QUERY,
      `Can't sort by ${column}: it isn't a column of this result.`
    );
  }
  if (count > 1) {
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_INVALID_QUERY,
      `Can't sort by ${column}: the result has more than one column by that name.`
    );
  }
}

/** A column a search reads: a reader's field (not `_record_id` and the like),
 *  of a type whose text is what the reader sees, named once. */
function isSearchable(column: ResultColumn, dup: Set<string>): boolean {
  return (
    !column.name.startsWith("_") &&
    !dup.has(column.name) &&
    isScalarKeyType(column.type)
  );
}

/**
 * Rows containing `term` in some searchable column, case-insensitively:
 * `"c"::text ILIKE '%term%'` per column, OR'd. `FALSE` when no column can be
 * searched. The term is LIKE-escaped with backslashes, LIKE's default escape
 * character; an explicit `ESCAPE` clause would parse as a call to
 * `pg_catalog.like_escape`, which the SQL validator refuses when a page past
 * the saved copy re-runs this query.
 */
export function searchPredicateSql(
  term: string,
  columns: ResultColumn[]
): string {
  const literal = sqlLiteral(`%${escapeLike(term)}%`);
  const dup = duplicatedNames(columns);
  const terms = columns
    .filter((c) => isSearchable(c, dup))
    .map((c) => `${quoteIdent(c.name)}::text ILIKE ${literal}`);
  return terms.length === 0 ? "FALSE" : `(${terms.join(" OR ")})`;
}

/**
 * The parent's query wrapped with the view's search and sort, and the total
 * order its rows come in when they can be continued past the saved copy.
 *
 * - A sort replaces the query's own order: the column (which must be in the
 *   result once, else a 400) with Postgres's default NULLS, then `_record_id`
 *   when the result has it. A column of a type that isn't a plain value
 *   (json, arrays, geometry) sorts by its text, which every type has. It
 *   continues only when the parent could (its `_record_id` is unique) and a
 *   cursor can carry the column's type.
 * - A search without a sort keeps the parent's order.
 */
export function buildViewSql(input: {
  sql: string;
  columns: ResultColumn[];
  view: HandleView;
  parentOrder: HandleOrder | null;
  parentContinuable: boolean;
}): { sql: string; order: HandleOrder | null } {
  const { sql, columns, view, parentOrder, parentContinuable } = input;

  let orderSql: string | null = null;
  let order: HandleOrder | null = null;
  if (view.sort) {
    const { column, direction } = view.sort;
    assertSortableColumn(
      columns.map((c) => c.name),
      column
    );
    const found = columns.find((c) => c.name === column)!;
    const key = {
      column,
      direction,
      nulls: direction === "asc" ? ("last" as const) : ("first" as const),
    };
    const scalar = isScalarKeyType(found.type);
    const hasRecordId =
      columns.filter((c) => c.name === "_record_id").length === 1;
    const candidate: HandleOrder = { keys: [key], tiebreaker: "_record_id" };
    const keySql = `${quoteIdent(column)}${scalar ? "" : "::text"} ${direction.toUpperCase()} NULLS ${key.nulls.toUpperCase()}`;
    orderSql = hasRecordId
      ? `${keySql}, ${quoteIdent("_record_id")} ASC`
      : keySql;
    order = hasRecordId && parentContinuable && scalar ? candidate : null;
  } else if (parentOrder) {
    orderSql = orderBySql(parentOrder);
    order = parentOrder;
  }

  const where = view.search
    ? ` WHERE ${searchPredicateSql(view.search, columns)}`
    : "";
  const orderBy = orderSql ? ` ORDER BY ${orderSql}` : "";
  return {
    sql: `SELECT * FROM (${fenceSql(sql)}) "_v"${where}${orderBy}`,
    order,
  };
}

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;

/** Postgres's numeric, bigint and time values arrive as strings: order them
 *  by value, as the query path does. */
function compareText(a: string, b: string): number {
  if (INTEGER.test(a) && INTEGER.test(b)) {
    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (DECIMAL.test(a) && DECIMAL.test(b)) {
    return Number(a) - Number(b) || a.localeCompare(b);
  }
  if (ISO_TIME.test(a) && ISO_TIME.test(b)) {
    const x = Date.parse(a);
    const y = Date.parse(b);
    if (!Number.isNaN(x) && !Number.isNaN(y) && x !== y) return x - y;
  }
  return a.localeCompare(b, undefined, { numeric: true });
}

/** The table's own value order: numbers and booleans by value, numeric and
 *  time text by value, objects by their JSON text, anything else as text,
 *  numeric-aware. */
function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  return compareText(asText(a), asText(b));
}

function asText(value: unknown): string {
  return typeof value === "object" && value !== null
    ? JSON.stringify(value)
    : String(value);
}

/** A value a search reads: a plain one, as the query path searches only
 *  plain columns (an object's text would be "[object Object]"). */
function searchableText(value: unknown): string | null {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
      return String(value);
    default:
      return null;
  }
}

/**
 * A view over rows in hand (a handle with no query to re-run): the rows that
 * contain the search in some visible column, ignoring case, sorted stably
 * with nulls last ascending and first descending, as Postgres would.
 */
export function applyViewToRows(
  rows: Record<string, unknown>[],
  view: HandleView
): Record<string, unknown>[] {
  let out = rows;
  if (view.search) {
    const term = view.search.toLowerCase();
    out = out.filter((row) =>
      Object.entries(row).some(
        ([key, value]) =>
          !key.startsWith("_") &&
          (searchableText(value)?.toLowerCase().includes(term) ?? false)
      )
    );
  }
  if (view.sort) {
    const { column, direction } = view.sort;
    const sign = direction === "asc" ? 1 : -1;
    out = out
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const va = a.row[column];
        const vb = b.row[column];
        const aNull = va == null;
        const bNull = vb == null;
        if (aNull || bNull) {
          if (aNull && bNull) return a.index - b.index;
          // Nulls last ascending, first descending.
          return (aNull ? 1 : -1) * sign;
        }
        return sign * compareValues(va, vb) || a.index - b.index;
      })
      .map(({ row }) => row);
  } else if (out === rows) {
    out = [...rows];
  }
  return out;
}
