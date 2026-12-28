/**
 * Record source — consumption-aware delivery of a tool's dataset (#121
 * child C, discovery D3).
 *
 * Generalizes #114's `resolveComputeRecords`: given an input (a `queryHandle`
 * or inline `rows`) and the tool's declared `consumption` contract, deliver
 * the records via the cheapest mechanism the data's N requires, bounded
 * above by the contract.
 *
 * `consumption` is a CEILING, not a mandate (spec key decision 2): for any
 * mode, N within the bound is delivered in-memory with zero overhead — so a
 * `streaming` / `engine-pushdown` tool still runs inline on small data. Only
 * when N exceeds the bound does the mode matter:
 *   - `bounded`         → apply the declared `onOverflow`.
 *   - `streaming` / `engine-pushdown` → stream over a cursor.
 *
 * The unbounded > HANDLE_ROW_CAP tier is the cursor (#129): a `streaming`
 * tool reaches it via `resolveRecordStream` (keyset re-execution over the
 * retained query). This `resolveRecordSource` is the bounded/inline path —
 * inline rows, ≤ cap handle snapshots, and in-memory sampling of inline rows;
 * over-bound delivery that can't be served here (a non-keyable >cap source,
 * or representative handle sampling) surfaces a clear COMPUTE_INPUT_TOO_LARGE.
 */

import { COMPUTE_MAX_ROWS } from "@portalai/core/constants";
import type { Consumption } from "@portalai/core/models";

import { compareDecimals, parseDecimal } from "@portalai/core/utils";

import {
  PortalSqlHandleService,
  resolveTiebreaker,
} from "../services/portal-sql-handle.service.js";
import { isNumberResultType } from "../services/portal-sql-response.util.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import type { ComputeRecord } from "./compute-input.util.js";

export interface RecordSourceInput {
  queryHandle?: string;
  rows?: ComputeRecord[];
}

export interface ResolvedRecords {
  /** The records to compute over (≤ the effective bound). */
  rows: ComputeRecord[];
  /** True source row count before any overflow handling. */
  total: number;
  /** True when `onOverflow: "sample"` reduced the set — surfaced, never silent. */
  sampled: boolean;
}

/** The in-memory materialization bound for a contract. `bounded` carries its
 *  own `maxRows`; every other mode uses COMPUTE_MAX_ROWS as the snapshot tier
 *  ceiling (the cursor tier beyond it is #129). */
function effectiveCap(consumption: Consumption): number {
  return consumption.mode === "bounded" && consumption.maxRows != null
    ? consumption.maxRows
    : COMPUTE_MAX_ROWS;
}

function tooLarge(total: number, cap: number, detail: string): ApiError {
  return new ApiError(
    400,
    ApiCode.COMPUTE_INPUT_TOO_LARGE,
    `Source has ${total} rows; the in-memory limit is ${cap}. ${detail}`
  );
}

/** Deterministic systematic sample of `rows` down to at most `cap` (every
 *  k-th row). Deterministic so results are reproducible and testable. */
function systematicSample(rows: ComputeRecord[], cap: number): ComputeRecord[] {
  const stride = Math.ceil(rows.length / cap);
  const out: ComputeRecord[] = [];
  for (let i = 0; i < rows.length && out.length < cap; i += stride) {
    out.push(rows[i]);
  }
  return out;
}

/**
 * Resolve a tool's dataset against its declared `consumption` contract.
 * Throws `COMPUTE_INPUT_TOO_LARGE` for the `error` overflow policy and for
 * any over-bound delivery that needs the cursor (`resolveRecordStream`, #129).
 */
export async function resolveRecordSource(
  input: RecordSourceInput,
  consumption: Consumption
): Promise<ResolvedRecords> {
  const cap = effectiveCap(consumption);

  // Inline rows — the whole set is already in hand.
  if (input.rows != null) {
    const total = input.rows.length;
    if (total <= cap) return { rows: input.rows, total, sampled: false };
    return overflow(input.rows, total, cap, consumption, /* inMemory */ true);
  }

  // Handle — read the snapshot tier (≤ cap). Past it, this bounded path only
  // serves `error`; streaming a >cap source is `resolveRecordStream`'s cursor
  // (it requires a keyset), and representative sampling stays SQL-side.
  if (input.queryHandle != null) {
    const snapshot = await PortalSqlHandleService.getSnapshot(
      input.queryHandle,
      { offset: 0, limit: cap }
    );
    if (snapshot.total <= cap) {
      return { rows: snapshot.rows, total: snapshot.total, sampled: false };
    }
    return overflow(snapshot.rows, snapshot.total, cap, consumption, false);
  }

  // Unreachable once input has passed `withComputeInput` validation.
  throw new Error(
    "resolveRecordSource requires exactly one of `queryHandle` or `rows`."
  );
}

/** Order-aware comparison for the in-memory tier: numbers (and decimal
 *  strings, #1349) numerically, Dates
 *  by instant, everything else by string order (ISO timestamps sort
 *  chronologically). Nulls sort first. Mirrors the engine's `ASC` intent so
 *  the in-memory paths order the same way the cursor's `ORDER BY` does. */
function cmpByKey(a: unknown, b: unknown, numeric: boolean): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  // #1349: a number column's value is a decimal string; order it by value.
  // Only a column the result types as a number: text that looks like one
  // ("10", "9") orders as text, as the cursor's ORDER BY does.
  if (numeric) {
    const ad =
      typeof a === "number" || typeof a === "string" ? parseDecimal(a) : null;
    const bd =
      typeof b === "number" || typeof b === "string" ? parseDecimal(b) : null;
    if (ad !== null && bd !== null) return compareDecimals(ad, bd);
  }
  const as = String(a);
  const bs = String(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

/** Stably order an in-memory batch by `orderBy` ascending. No `orderBy` →
 *  returned as-is (identity preserved). */
function orderInMemory(
  rows: ComputeRecord[],
  orderBy?: string,
  numeric = false
): ComputeRecord[] {
  if (orderBy == null) return rows;
  return [...rows].sort((x, y) => cmpByKey(x[orderBy], y[orderBy], numeric));
}

/**
 * Forward-only stream of a tool's dataset for the `streaming` consumption
 * mode (#129), **ordered by `opts.orderBy` on every path** — the single-pass
 * folds (`forecast`, …) require their input in semantic order, so the
 * contract is "ordered, one batch at a time," not just "one batch at a time."
 *
 * The tool declares its order via `opts.orderBy`:
 *   - Handle + a unique `id` tiebreaker → the cursor delivers the full set
 *     (any N) in `(orderBy, id)` order via keyset re-execution (`streamHandle`).
 *   - Otherwise → the bounded tier materializes ≤cap and we sort it in-memory
 *     by `orderBy` here (a >cap fallback surfaces the contract's `onOverflow`,
 *     e.g. `COMPUTE_INPUT_TOO_LARGE` — never a silent truncation).
 *   - Inline `rows` (small by the ceiling) yield as one in-memory-ordered batch.
 *
 * (For a true date column the cursor's SQL `ORDER BY` is authoritative; the
 * in-memory comparator assumes sortable values — ISO timestamps qualify.)
 */
export async function* resolveRecordStream(
  input: RecordSourceInput,
  consumption: Consumption,
  opts: { orderBy?: string } = {}
): AsyncGenerator<ComputeRecord[]> {
  if (input.rows != null) {
    yield orderInMemory(input.rows, opts.orderBy);
    return;
  }
  if (input.queryHandle == null) {
    throw new Error(
      "resolveRecordStream requires exactly one of `queryHandle` or `rows`."
    );
  }

  const meta = await PortalSqlHandleService.getMeta(input.queryHandle);
  const hasTiebreaker = resolveTiebreaker(meta.schema) !== null;
  const hasOrder =
    opts.orderBy != null && meta.schema.some((c) => c.name === opts.orderBy);

  if (hasTiebreaker && hasOrder) {
    yield* PortalSqlHandleService.streamHandle(
      input.queryHandle,
      opts.orderBy!
    );
    return;
  }

  // No resolvable keyset (no declared order, or no `id` tiebreaker): the
  // bounded tier owns it — materialize ≤cap and order in-memory; >cap →
  // onOverflow.
  const { rows } = await resolveRecordSource(input, consumption);
  yield orderInMemory(
    rows,
    opts.orderBy,
    isNumberResultType(meta.schema.find((c) => c.name === opts.orderBy)?.type)
  );
}

/** Apply the contract's overflow behavior once N exceeds the bound. */
function overflow(
  rows: ComputeRecord[],
  total: number,
  cap: number,
  consumption: Consumption,
  inMemory: boolean
): ResolvedRecords {
  const policy =
    consumption.mode === "bounded" ? consumption.onOverflow : "stream";

  switch (policy) {
    case "error":
      throw tooLarge(
        total,
        cap,
        "Pre-aggregate or sample in SQL (`… LIMIT n`, a `GROUP BY` rollup) first."
      );
    case "sample":
      // In-memory sampling is faithful only when we hold the whole set
      // (inline rows). Over a larger-than-cap handle, only the first `cap`
      // rows were read; the forward-only cursor can't cheaply draw a
      // representative sample, so sample SQL-side instead.
      if (!inMemory) {
        throw tooLarge(
          total,
          cap,
          "Sample a >N query handle in SQL (`TABLESAMPLE`, `ORDER BY random() LIMIT n`, or a `GROUP BY` rollup) — the forward cursor can't sample representatively."
        );
      }
      return { rows: systematicSample(rows, cap), total, sampled: true };
    case "stream":
    case "decompose":
    default:
      // A `streaming` tool reaches the bounded fallback only when no keyset
      // resolved (the query didn't project a unique `id`, or the tool didn't
      // declare an order). To stream a >N source it needs both.
      throw tooLarge(
        total,
        cap,
        "To stream a source past N rows, the query must project a unique `id` and the tool must declare its order column; otherwise pre-aggregate or `LIMIT` in SQL."
      );
  }
}
