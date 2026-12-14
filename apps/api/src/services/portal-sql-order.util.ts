/**
 * A staged handle's total order and the keyset continuation past its saved
 * copy (#1267).
 *
 * A handle saves the first `HANDLE_ROW_CAP` rows of a query in a *total*
 * order: the query's own top-level ORDER BY, read as output columns, then a
 * unique tiebreaker. Rows past the saved copy are paged by re-running the
 * query with `WHERE <after the last row> ORDER BY <that order>`, so every row
 * is reached exactly once. A query whose order can't be read that way (an
 * expression, a top-level LIMIT, …) has no continuation; its saved copy is all
 * there is.
 *
 * Values re-enter SQL only as quoted literals (`keysetLiteral`), so a
 * value takes its column's type and can't leave the string. The cursor that
 * carries them is opaque but unsigned: it can only move the starting point
 * within a result the reader may already read, and it is bound to its handle's
 * query and order by a fingerprint.
 */

import { createHash } from "node:crypto";

import { z } from "zod";

import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";
import { parsePortalSql } from "./portal-sql-parse.util.js";

type Node = Record<string, unknown>;

export interface HandleOrderKey {
  column: string;
  direction: "asc" | "desc";
  nulls: "first" | "last";
}

export interface HandleOrder {
  keys: HandleOrderKey[];
  /** The unique tiebreaker column, always last, ascending. */
  tiebreaker: "_record_id" | "id";
}

/** A value a cursor carries: a key of the last row it served. */
export type CursorValue = string | number | boolean | null;

// ── SQL quoting ─────────────────────────────────────────────────────

/** Embed a value as a Postgres SQL literal (#129). Strings are
 *  single-quote-escaped; dates become ISO strings. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("non-finite cursor value");
    return String(v);
  }
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) return `'${v.toISOString()}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** Quote a SQL identifier. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** A keyset value as a quoted literal of unknown type, so Postgres reads it
 *  as the compared column's own type: a `real`, `bigint`, `numeric` or
 *  timestamp compares exactly as it sorted, never through a float. */
function keysetLiteral(v: CursorValue): string {
  return `'${String(v).replace(/'/g, "''")}'`;
}

// ── Reading the query's order ───────────────────────────────────────

function str(node: unknown): string | undefined {
  const s = (node as { String?: { sval?: string } })?.String?.sval;
  return typeof s === "string" ? s : undefined;
}

/**
 * The query's top-level ORDER BY as output-column keys.
 * - `[]`: no ORDER BY;
 * - `null`: an item isn't a plain output column or position, an ordered name
 *   is ambiguous in the result, or the query has a top-level LIMIT, OFFSET or
 *   aggregate (no continuation is possible).
 */
export function resolveOrderKeys(
  sql: string,
  columns: string[]
): HandleOrderKey[] | null {
  const parsed = parsePortalSql(sql);
  if (!parsed.needsImplicitLimit) return null;
  const select = parsed.statement.SelectStmt as Node | undefined;
  if (!select) return null;
  if (select.limitCount || select.limitOffset) return null;

  const sortClause = (select.sortClause as Node[] | undefined) ?? [];
  const keys: HandleOrderKey[] = [];
  for (const item of sortClause) {
    const sortBy = item.SortBy as Node | undefined;
    if (!sortBy) return null;
    if (sortBy.useOp) return null;
    const column = sortColumn(sortBy.node as Node | undefined, columns);
    if (column === null) return null;
    if (columns.filter((c) => c === column).length !== 1) return null;

    const dir = sortBy.sortby_dir;
    const direction: HandleOrderKey["direction"] =
      dir === "SORTBY_DESC" ? "desc" : "asc";
    if (
      dir !== "SORTBY_DESC" &&
      dir !== "SORTBY_ASC" &&
      dir !== "SORTBY_DEFAULT"
    )
      return null;
    const nullsSpec = sortBy.sortby_nulls;
    const nulls: HandleOrderKey["nulls"] =
      nullsSpec === "SORTBY_NULLS_FIRST"
        ? "first"
        : nullsSpec === "SORTBY_NULLS_LAST"
          ? "last"
          : direction === "asc"
            ? "last"
            : "first";
    keys.push({ column, direction, nulls });
  }
  return keys;
}

function sortColumn(node: Node | undefined, columns: string[]): string | null {
  if (!node) return null;
  const ref = node.ColumnRef as { fields?: unknown[] } | undefined;
  if (ref) {
    const fields = ref.fields ?? [];
    if (fields.length !== 1) return null;
    const name = str(fields[0]);
    return name !== undefined && columns.includes(name) ? name : null;
  }
  const constant = node.A_Const as { ival?: { ival?: number } } | undefined;
  if (constant?.ival) {
    const position = constant.ival.ival;
    if (typeof position !== "number" || position < 1) return null;
    return columns[position - 1] ?? null;
  }
  return null;
}

/**
 * The total order a handle stages in: the query's own keys then the result's
 * unique tiebreaker (`_record_id`, else `id`, each only when it appears once).
 * `null` when either can't be had, and the query then runs as written.
 */
export function resolveHandleOrder(
  sql: string,
  columns: string[]
): HandleOrder | null {
  const once = (name: string) => columns.filter((c) => c === name).length === 1;
  const tiebreaker = once("_record_id")
    ? "_record_id"
    : once("id")
      ? "id"
      : null;
  if (tiebreaker === null) return null;
  const keys = resolveOrderKeys(sql, columns);
  if (keys === null) return null;
  return { keys, tiebreaker };
}

// ── SQL for the order and the continuation ──────────────────────────

/** The ORDER BY list that totally orders a handle's rows. */
export function orderBySql(order: HandleOrder): string {
  return [
    ...order.keys.map(
      (k) =>
        `${quoteIdent(k.column)} ${k.direction.toUpperCase()} NULLS ${k.nulls.toUpperCase()}`
    ),
    `${quoteIdent(order.tiebreaker)} ASC`,
  ].join(", ");
}

/** Rows strictly after `v` on one key, or null when none can be. */
function strictlyAfter(key: HandleOrderKey, v: CursorValue): string | null {
  const col = quoteIdent(key.column);
  if (v === null) return key.nulls === "first" ? `${col} IS NOT NULL` : null;
  const cmp = `${col} ${key.direction === "asc" ? ">" : "<"} ${keysetLiteral(v)}`;
  return key.nulls === "last" ? `(${cmp} OR ${col} IS NULL)` : cmp;
}

function equalTo(column: string, v: CursorValue): string {
  const col = quoteIdent(column);
  return v === null ? `${col} IS NULL` : `${col} = ${keysetLiteral(v)}`;
}

/**
 * The condition for rows after the one whose keys (then tiebreaker) are
 * `values`, in `order`: the OR over each key i of (every earlier key equal AND
 * key i strictly after).
 */
export function keysetAfterSql(
  order: HandleOrder,
  values: CursorValue[]
): string {
  const keys: HandleOrderKey[] = [
    ...order.keys,
    // The tiebreaker is never null, so it needs no IS NULL arm.
    { column: order.tiebreaker, direction: "asc", nulls: "first" },
  ];
  if (values.length !== keys.length) {
    throw new Error("keyset values don't match the order");
  }
  const disjuncts: string[] = [];
  keys.forEach((key, i) => {
    const after = strictlyAfter(key, values[i] ?? null);
    if (after === null) return;
    const parts = [
      ...keys.slice(0, i).map((k, j) => equalTo(k.column, values[j] ?? null)),
      after,
    ];
    disjuncts.push(parts.length === 1 ? after : `(${parts.join(" AND ")})`);
  });
  return disjuncts.length === 0 ? "FALSE" : `(${disjuncts.join(" OR ")})`;
}

// ── The cursor ──────────────────────────────────────────────────────

const CURSOR_MAX_LENGTH = 4_096;

const CursorSchema = z.object({
  v: z.literal(1),
  f: z.string(),
  p: z.number().int().nonnegative(),
  after: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

/** Binds a cursor to the handle's query and order. */
export function handleOrderFingerprint(
  sql: string,
  order: HandleOrder
): string {
  return createHash("sha256")
    .update(sql)
    .update("\u0000")
    .update(JSON.stringify(order))
    .digest("hex")
    .slice(0, 16);
}

/** A value from a row, as a cursor carries it, or an error for one it can't. */
function toCursorValue(v: unknown): CursorValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("non-finite cursor value");
    return v;
  }
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return v.toString();
  throw new Error("a cursor can't carry this value");
}

export function encodeHandleCursor(input: {
  fingerprint: string;
  /** The 0-based position of the row the cursor follows. */
  position: number;
  after: unknown[];
}): string {
  const body = {
    v: 1 as const,
    f: input.fingerprint,
    p: input.position,
    after: input.after.map(toCursorValue),
  };
  return Buffer.from(JSON.stringify(body)).toString("base64url");
}

function invalidCursor(reason: string): ApiError {
  return new ApiError(
    400,
    ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID,
    `This page link is no longer valid (${reason}). Go back to the first page.`
  );
}

/** Decode a cursor for this handle's order, or refuse it with 400
 *  `PORTAL_SQL_HANDLE_CURSOR_INVALID`. */
export function decodeHandleCursor(
  raw: string,
  order: HandleOrder,
  fingerprint: string
): { position: number; after: CursorValue[] } {
  if (raw.length > CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw invalidCursor("malformed");
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor("malformed");
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success) throw invalidCursor("malformed");
  if (parsed.data.f !== fingerprint) throw invalidCursor("another result");
  if (parsed.data.after.length !== order.keys.length + 1) {
    throw invalidCursor("another result");
  }
  return { position: parsed.data.p, after: parsed.data.after };
}
