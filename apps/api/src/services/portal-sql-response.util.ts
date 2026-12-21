/**
 * Server-side context-bloat mitigations for portal SQL responses.
 *
 * The LLM cannot opt out of these. Every `sql_query` response goes
 * through row-cap → cell-cap → payload-cap → metadata envelope in
 * that order:
 *
 *   - **Row cap**: keep at most `rowCap` rows (default 500). If more
 *     were available, attach `{ truncated: true, totalCount, hint }`.
 *   - **Cell cap**: replace any cell whose string representation
 *     exceeds `cellCap` bytes (default 500) with a truncation marker.
 *   - **Payload cap**: serialise the envelope; if over `payloadCap`
 *     bytes (default 100 KB), collapse to
 *     `{ truncated: true, sample, columnSizes, hint }`.
 *
 * Pure functions — no I/O. Unit-testable.
 */

import type {
  ResultNumberColumn,
  ResultNumberColumns,
} from "@portalai/core/contracts";

import type { ResultColumnMeta } from "./portal-sql.service.js";

export const PORTAL_SQL_DEFAULTS = {
  rowCap: 500,
  cellCap: 500,
  payloadCap: 100_000,
  truncatedSampleSize: 10,
} as const;

export type PortalSqlResponse =
  | {
      rows: Record<string, unknown>[];
      appliedLimit?: number | null;
    }
  | {
      rows: Record<string, unknown>[];
      truncated: true;
      totalCount: number;
      hint: string;
      appliedLimit?: number | null;
    }
  | {
      truncated: true;
      sample: Record<string, unknown>[];
      totalCount: number;
      columnSizes: Record<string, number>;
      hint: string;
    };

export interface RowCapResult {
  rows: Record<string, unknown>[];
  totalCount: number;
  capped: boolean;
}

export function applyRowCap(
  rows: Record<string, unknown>[],
  cap: number
): RowCapResult {
  if (rows.length <= cap) {
    return { rows, totalCount: rows.length, capped: false };
  }
  return {
    rows: rows.slice(0, cap),
    totalCount: rows.length,
    capped: true,
  };
}

export function applyCellCap(
  rows: Record<string, unknown>[],
  cap: number
): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      out[key] = capCell(value, cap);
    }
    return out;
  });
}

/**
 * Bound a query-handle envelope's `samplePeek` (#704). The handle path lifts
 * `cellCap`/`payloadCap` for the staged rows (the UI renders those), but the
 * peek is model-facing: one raw geometry cell is megabytes of EWKB hex. Cap
 * each cell exactly as the inline path does, then drop tail rows until the
 * serialised peek fits `payloadCap` (a wide table can exceed it after the
 * cell cap alone).
 */
export function capSamplePeek(
  rows: Record<string, unknown>[],
  caps: { cellCap?: number; payloadCap?: number } = {}
): Record<string, unknown>[] {
  const peek = applyCellCap(rows, caps.cellCap ?? PORTAL_SQL_DEFAULTS.cellCap);
  const payloadCap = caps.payloadCap ?? PORTAL_SQL_DEFAULTS.payloadCap;
  while (
    peek.length > 0 &&
    Buffer.byteLength(JSON.stringify(peek), "utf8") > payloadCap
  ) {
    peek.pop();
  }
  return peek;
}

function capCell(value: unknown, cap: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value;
  // Strings, arrays, objects — serialise to string and check length.
  const str = typeof value === "string" ? value : JSON.stringify(value);
  if (str.length <= cap) return value;
  return `…<truncated, original ${str.length}b>`;
}

/**
 * Compose the response envelope from the row-capped + cell-capped
 * data. Collapses to the payload-cap envelope if the serialised
 * envelope still exceeds `payloadCap` bytes.
 */
export function buildResponse(
  rowsAfterCellCap: Record<string, unknown>[],
  totalCount: number,
  capped: boolean,
  appliedLimit: number | null,
  rowCap: number,
  payloadCap: number,
  sampleSize: number
): PortalSqlResponse {
  const envelope: PortalSqlResponse = capped
    ? {
        rows: rowsAfterCellCap,
        truncated: true as const,
        totalCount,
        hint: `result truncated to ${rowCap} rows. Add a LIMIT, narrow the WHERE, or aggregate.`,
        appliedLimit,
      }
    : { rows: rowsAfterCellCap, appliedLimit };

  const serialised = JSON.stringify(envelope);
  if (Buffer.byteLength(serialised, "utf8") <= payloadCap) {
    return envelope;
  }

  // Payload still over the cap after row + cell caps — collapse to a
  // minimal sample so the LLM gets something usable without blowing
  // its context window.
  const columnSizes = computeColumnSizes(rowsAfterCellCap);
  return {
    truncated: true as const,
    sample: rowsAfterCellCap.slice(0, sampleSize),
    totalCount,
    columnSizes,
    hint: `response exceeded ${payloadCap} bytes after row+cell caps. Project fewer columns or aggregate.`,
  };
}

function computeColumnSizes(
  rows: Record<string, unknown>[]
): Record<string, number> {
  if (rows.length === 0) return {};
  const sums: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      const size =
        value === null || value === undefined
          ? 0
          : typeof value === "string"
            ? Buffer.byteLength(value, "utf8")
            : Buffer.byteLength(JSON.stringify(value), "utf8");
      sums[key] = (sums[key] ?? 0) + size;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  const out: Record<string, number> = {};
  for (const key of Object.keys(sums)) {
    out[key] = Math.round((sums[key] ?? 0) / (counts[key] ?? 1));
  }
  return out;
}

/** The result column types that hold numbers. */
const NUMBER_RESULT_TYPES = new Set([
  "numeric",
  "integer",
  "bigint",
  "smallint",
  "real",
  "double precision",
]);

/** #1349: whether a result column's Postgres type is a number, so its values
 *  (decimal strings for `numeric`) order and compare by value. */
export function isNumberResultType(type: string | undefined): boolean {
  return type !== undefined && NUMBER_RESULT_TYPES.has(type);
}

/**
 * #1349: a result's number columns, keyed by name, each with the unit and
 * scale of the entity column it was read from (null for a computed one).
 * Undefined when the result has none, so it costs nothing then.
 */
export function numberColumnsOf(
  columnMeta: ResultColumnMeta[] | undefined
): ResultNumberColumns | undefined {
  const entries = (columnMeta ?? [])
    .filter((c) => NUMBER_RESULT_TYPES.has(c.type) || c.unit !== null)
    .map((c): [string, ResultNumberColumn] => [
      c.name,
      {
        unit: c.unit,
        scale: c.scale,
        ...(c.currency ? { currency: c.currency } : {}),
      },
    ]);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
