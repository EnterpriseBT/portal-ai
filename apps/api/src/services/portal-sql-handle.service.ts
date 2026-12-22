/**
 * PortalSqlHandleService (#85 Phase 3 slice 0).
 *
 * Producer for the query-handle read path: runs an LLM-issued SELECT and
 * stages the result rows in Redis under a fresh `queryHandle`.
 *
 * The agent's tool result carries the QueryHandleEnvelope from
 * `@portalai/core/contracts` (rowCount, schema, truncated, samplePeek).
 * The rows themselves never enter the agent's context window: the UI reads
 * them through the snapshot endpoint, scoped to the handle's org and user.
 * (#685 removed the per-handle SSE stream: it had no caller, and a batch
 * published while staging could never reach a subscriber who learned the
 * handle id only from the tool result.)
 *
 * Phase 3 slice 0 implementation: runs the SQL once via
 * `PortalSqlService.runSqlQuery` with the row cap lifted, then chunks
 * the result in memory. Cursor-driven streaming is a follow-up; this
 * shape exercises the surrounding pipeline (snapshot + cache eviction)
 * end-to-end.
 */

import { randomUUID } from "crypto";
import { READ_HANDLE_TTL_MS, HANDLE_ROW_CAP } from "@portalai/core/constants";
// The canonical envelope type lives in `@portalai/core/contracts` (#340 added
// `matchedCount`/`matchedCountExact` there); import + re-export it so this
// module and its importers share the single source of truth, not a local copy.
import {
  QUERY_HANDLE_PAGE_MAX_LIMIT,
  type QueryHandleEnvelope,
  type QueryHandleSnapshotResponse,
} from "@portalai/core/contracts";
export type { QueryHandleEnvelope };

import { compareDecimals, parseDecimal } from "@portalai/core/utils";

import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";
import { getRedisClient } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";
import {
  PortalSqlService,
  type PortalSqlParams,
  type SessionOptions,
  type SessionPrincipal,
  sessionExecutionKey,
  userPrincipal,
} from "./portal-sql.service.js";
import {
  applyViewToRows,
  assertSortableColumn,
  viewKey,
  type HandleView,
} from "./portal-sql-view.util.js";
import {
  applyTransformFold,
  type TransformDescriptor,
} from "./transform-fold.js";
import { fenceSql, STALE_REFERENCE } from "./portal-sql-validation.util.js";
import {
  capSamplePeek,
  isNumberResultType,
} from "./portal-sql-response.util.js";
import {
  decodeHandleCursor,
  encodeHandleCursor,
  handleOrderFingerprint,
  keysetAfterSql,
  orderBySql,
  quoteIdent,
  sqlLiteral,
  type HandleOrder,
} from "./portal-sql-order.util.js";
import { HANDLE_EXPIRED_MESSAGE } from "../constants/query-handle.constants.js";

const logger = createLogger({ module: "portal-sql-handle" });

const HANDLE_PREFIX = "portal-sql:handle:";
const BATCH_SIZE = 1_000;
const SAMPLE_PEEK_SIZE = 10;

export interface ProduceOptions {
  /** #1389: null for a pin of a view or an entity, whose session names its
   *  source (`session.source`) instead. */
  stationId: string | null;
  organizationId: string;
  /** #599: the calling user — the cursor tier re-executes `sql` per-user
   *  view-scoped, so the id is persisted in the handle meta (`_userId`). */
  userId: string;
  sql: string;
  /** #640: the pin this handle delivers. A pin's data executes as its
   *  definer (`userId`), and anyone who can read the pin may read the
   *  handle — re-checked per read, so unsharing closes an open handle. */
  portalResultId?: string;
  /** Override the synchronous `statement_timeout` — set by the job tier
   *  (#130 E1) so a long scan runs off-thread at `SQL_QUERY_JOB_TIMEOUT_MS`. */
  statementTimeoutMs?: number;
  /** #1305: stage `sql` wrapped with a reader's search and sort, as a
   *  derived handle of `viewOf` (its parent). */
  view?: NonNullable<PortalSqlParams["view"]>;
  viewOf?: string;
  /** #1248: whose access `sql` runs with when it isn't `userId`'s (a pin
   *  that runs as a group, or as its creator for another reader). */
  principal?: SessionPrincipal;
  /** #1248: viewer-mode aliases the session is built with. */
  session?: SessionOptions;
}

export interface SnapshotResult {
  rows: Array<Record<string, unknown>>;
  total: number;
  offset: number;
  limit: number;
}

/** The Redis meta record: the public envelope plus the station/org the
 *  cursor tier (#129) needs to re-execute `sql`. The underscore-prefixed
 *  fields are internal and never returned to the agent. */
export interface StoredHandleMeta extends QueryHandleEnvelope {
  /** #1389: null when the session reads one source (`_source`). */
  _stationId: string | null;
  _organizationId: string;
  /** #599: the user the handle's `sql` re-executes as (per-user view-scoped).
   *  Absent for row/stream handles that carry no re-executable `sql`. */
  _userId?: string;
  /** #640: set when the handle delivers a pin's data. `_userId` is then the
   *  pin's definer, and reads are authorized by pin read, not by `_userId`. */
  _portalResultId?: string;
  /** #159: a derived "transform handle" — instead of a `sql` to re-run, its
   *  rows are a deterministic fold over `sourceHandle`. The cursor tier
   *  re-folds the source (via `applyTransformFold`) past the snapshot, the
   *  same way a query handle re-runs its `sql`. Absent for plain handles. */
  _transform?: TransformDescriptor;
  /** #1267: the total order the rows were staged in, for continuing past
   *  the saved copy. `null`: the query's order can't be continued. Absent on
   *  handles staged without a query, or before #1267. */
  _order?: HandleOrder | null;
  /** #1267: rows in the saved copy (`rowCount` is a lower bound of the
   *  whole result when truncated, one past the cap). Absent before #1267. */
  _savedCount?: number;
  /** #1305: set on a derived handle: the parent whose result it searches or
   *  sorts. Its id never leaves the server; reads authorize on the parent. */
  _viewOf?: string;
  /** #1305: `"saved"` when the search or sort covered only the parent's
   *  saved copy (a parent with no query to re-run). */
  _viewScope?: "result" | "saved";
  /** #1305: the result's column names as Postgres sent them (a name it has
   *  twice included, and present with no rows), for refusing a sort before
   *  a build is charged. `schema` comes from the first row, so it can't say
   *  either. Absent on handles staged without a query. */
  _columns?: string[];
  /** #1248: the principal `sql` re-executes with, when not `_userId`. */
  _principal?: SessionPrincipal;
  /** #1248: the viewer-mode aliases `sql` re-executes with. */
  _aliases?: SessionOptions["aliases"];
  /** #1389: the one source (and reader's base) `sql` re-executes over, for
   *  a pin of a view or an entity. */
  _source?: SessionOptions["source"];
  /** #1248: whose access and which aliases produced these rows
   *  (`sessionExecutionKey`). A pin read checks it against the execution
   *  the reader resolves to, so a handle never serves another's rows. */
  _executionKey?: string;
}

/** #1248: the execution fields a re-run of `meta.sql` passes on. */
type HandleExecution = Pick<
  StoredHandleMeta,
  "_principal" | "_aliases" | "_source" | "_executionKey"
>;

function executionOf(meta: StoredHandleMeta): HandleExecution {
  return {
    ...(meta._principal ? { _principal: meta._principal } : {}),
    ...(meta._aliases ? { _aliases: meta._aliases } : {}),
    ...(meta._source ? { _source: meta._source } : {}),
    ...(meta._executionKey ? { _executionKey: meta._executionKey } : {}),
  };
}

/** #1248: the session arguments a re-run of `meta.sql` passes to
 *  `runSqlQuery`: the stored user, principal and aliases. */
function handleSession(meta: StoredHandleMeta): {
  userId: string;
  principal?: SessionPrincipal;
  session?: SessionOptions;
} {
  const session: SessionOptions = {
    ...(meta._aliases ? { aliases: meta._aliases } : {}),
    ...(meta._source ? { source: meta._source } : {}),
  };
  return {
    userId: requireHandleUser(meta),
    ...(meta._principal ? { principal: meta._principal } : {}),
    ...(Object.keys(session).length ? { session } : {}),
  };
}

function metaKey(handleId: string): string {
  return `${HANDLE_PREFIX}${handleId}:meta`;
}
function batchKey(handleId: string, batchIndex: number): string {
  return `${HANDLE_PREFIX}${handleId}:batches:${batchIndex}`;
}
/** #1305: a parent's derived handles, by view key. */
function viewsKey(handleId: string): string {
  return `${HANDLE_PREFIX}${handleId}:views`;
}
/** #1305: a parent's view keys, newest first, for eviction. */
function viewsOrderKey(handleId: string): string {
  return `${HANDLE_PREFIX}${handleId}:views:order`;
}

/** #1305: a parent keeps its most recent derived handles; older ones are
 *  dropped from its mapping and left to expire on their own TTL. */
export const MAX_VIEWS_PER_HANDLE = 20;

/** #1305: builds in flight on this instance, so concurrent requests for one
 *  (parent, view) share a build. */
const viewBuilds = new Map<
  string,
  Promise<{ handleId: string; meta: StoredHandleMeta }>
>();

/**
 * The user a SQL-backed handle re-executes as (#599). A handle with a
 * re-executable `sql` is always staged with `_userId`; its absence is an
 * invariant violation (never fall back to an unscoped re-run).
 */
function requireHandleUser(meta: StoredHandleMeta): string {
  if (!meta._userId) {
    throw new ApiError(
      500,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "SQL handle is missing its user scope — cannot re-execute view-scoped"
    );
  }
  return meta._userId;
}

/**
 * #1038: how long one passed access check covers a reader's further pages of
 * the same handle. A revocation reaches an open handle within this window;
 * without it a large chart ran an EXPLAIN per page on the shared pool.
 */
export const HANDLE_READ_DECISION_TTL_MS = 30_000;
/** Bound on remembered decisions (per API instance); oldest go first. */
const HANDLE_READ_DECISION_MAX = 10_000;
/** `${handleId}:${userId}` → when the passed check stops covering reads. */
const handleReadDecisions = new Map<string, number>();

export class PortalSqlHandleService {
  /**
   * Run a SELECT and stage its rows in Redis under a fresh handle.
   * Returns the envelope once the batches are staged.
   *
   * Errors from the underlying SQL surface via the existing
   * PortalSqlService.runSqlQuery error envelope; this service
   * re-throws as ApiError so callers can branch.
   */
  static async produce(
    opts: ProduceOptions
  ): Promise<{ envelope: QueryHandleEnvelope }> {
    const handleId = `qh-${randomUUID()}`;

    // Run the query through the existing pipeline. The handle path
    // uses a higher row cap (`HANDLE_ROW_CAP`); past it the envelope is
    // `truncated`, with the true total in `matchedCount`.
    //
    // The default `cellCap` (500 bytes/cell) and `payloadCap` (100KB)
    // exist to protect the agent's context window from being flooded
    // by large response bodies — they make sense for the inline path
    // where the JSON envelope IS what the agent sees. The handle path
    // stages rows to Redis instead; the agent only ever sees the
    // small envelope `{queryHandle, rowCount, schema, samplePeek}`,
    // so those caps would only damage the user-visible rendering for
    // no benefit. Lift them here — for the staged rows only: the peek is
    // what the model sees, so it is capped separately (#704).
    const result = await PortalSqlService.runSqlQuery({
      stationId: opts.stationId,
      organizationId: opts.organizationId,
      userId: opts.userId,
      ...(opts.principal ? { principal: opts.principal } : {}),
      ...(opts.session ? { session: opts.session } : {}),
      sql: opts.sql,
      rowCap: HANDLE_ROW_CAP,
      cellCap: Number.MAX_SAFE_INTEGER,
      payloadCap: Number.MAX_SAFE_INTEGER,
      // #340: get the true total in the same txn (isolated — null on timeout).
      computeExactTotal: true,
      // #1267: stage in a total order so pages past the cap can continue.
      stableOrder: true,
      // #1305: a derived handle stages the reader's search and sort instead.
      ...(opts.view ? { view: opts.view } : {}),
      ...(opts.statementTimeoutMs != null
        ? { statementTimeoutMs: opts.statementTimeoutMs }
        : {}),
    });

    // The three response shapes:
    //   1. { rows }                          → normal
    //   2. { rows, truncated, totalCount }   → row cap hit
    //   3. { sample, truncated, totalCount } → payload-too-large collapse
    // Phase 3's handle path lifts the row cap, so shape 2 only fires
    // for queries past HANDLE_ROW_CAP rows. Shape 3 is preserved by
    // PortalSqlService; we surface it as a typed error here since the
    // handle is supposed to remove the payload-cap pressure.
    let rowsRaw: Array<Record<string, unknown>>;
    let totalCount: number;
    if ("sample" in result) {
      // PortalSqlService collapsed the result past the payload cap.
      // Phase 3's handle path is meant to dodge this; if we still trip,
      // the SQL needs to aggregate further.
      throw new ApiError(
        413,
        ApiCode.REQUEST_PAYLOAD_TOO_LARGE,
        "Result exceeded the payload cap before handle staging"
      );
    }
    rowsRaw = result.rows;
    totalCount =
      "totalCount" in result
        ? (result.totalCount ?? rowsRaw.length)
        : rowsRaw.length;

    // #1349: the schema comes from the result's row description, with the
    // unit and scale of a column projected from an entity's number column.
    // Sampling the first row is the fallback when there's no description.
    const firstRow = rowsRaw[0] as Record<string, unknown> | undefined;
    const columnMeta = (
      result as {
        columnMeta?: Array<{
          name: string;
          type: string;
          unit: string | null;
          scale: number | null;
          currency: string | null;
        }>;
      }
    ).columnMeta;
    const schema = columnMeta
      ? columnMeta.map(({ name, type, unit, scale, currency }) => ({
          name,
          type,
          unit,
          scale,
          ...(currency ? { currency } : {}),
        }))
      : firstRow
        ? Object.keys(firstRow).map((name) => ({
            name,
            type: detectPgType(firstRow[name]),
          }))
        : [];

    const samplePeek = capSamplePeek(rowsRaw.slice(0, SAMPLE_PEEK_SIZE));

    // #129: retain the query so the cursor tier can re-execute it past the
    // snapshot. Streamability isn't precomputed here — `streamHandle` branches
    // on `rowCount > HANDLE_ROW_CAP` and the streaming tool supplies its order
    // column at read time (decision B).
    // #340: `matchedCount` is the true total for display — the same-txn
    // COUNT(*) when it succeeded, else the `rowCount` lower bound.
    const exactTotal = (result as { exactTotal?: number | null }).exactTotal;
    // #1305: a derived handle keeps the wrapped query, so a page past its
    // saved copy re-runs the search and sort.
    const viewSql = (result as { viewSql?: string }).viewSql;
    const resultColumns = (result as { resultColumns?: string[] })
      .resultColumns;
    const envelope: QueryHandleEnvelope = {
      queryHandle: handleId,
      rowCount: totalCount,
      matchedCount: exactTotal ?? totalCount,
      matchedCountExact: exactTotal != null,
      schema,
      truncated: rowsRaw.length < totalCount,
      samplePeek,
      sql: viewSql ?? opts.sql,
    };

    return this.stage(
      handleId,
      rowsRaw,
      envelope,
      opts.stationId,
      opts.organizationId,
      opts.userId,
      undefined,
      opts.portalResultId,
      (result as { appliedOrder?: HandleOrder | null }).appliedOrder ?? null,
      {
        ...(opts.viewOf
          ? { _viewOf: opts.viewOf, _viewScope: "result" as const }
          : {}),
        ...(resultColumns ? { _columns: resultColumns } : {}),
        ...(opts.principal ? { _principal: opts.principal } : {}),
        ...(opts.session?.aliases?.length
          ? { _aliases: opts.session.aliases }
          : {}),
        ...(opts.session?.source ? { _source: opts.session.source } : {}),
        _executionKey: sessionExecutionKey(
          opts.principal ?? userPrincipal(opts.userId),
          opts.session
        ),
      }
    );
  }

  /**
   * #1305: stage a parent's saved copy searched and sorted, for a parent with
   * no query to re-run (rows a custom tool staged, or a transform). At most
   * `HANDLE_ROW_CAP` rows are read; the derived handle holds what matched and
   * says the search covered only the saved copy when the parent was cut.
   */
  static async produceViewFromSaved(
    parentId: string,
    parent: StoredHandleMeta,
    view: HandleView
  ): Promise<{ envelope: QueryHandleEnvelope }> {
    if (view.sort) {
      assertSortableColumn(
        parent.schema.map((column) => column.name),
        view.sort.column
      );
    }
    const handleId = `qh-${randomUUID()}`;
    const saved = this.savedCount(parent);
    const rows: Array<Record<string, unknown>> = [];
    for (
      let offset = 0;
      offset < saved;
      offset += QUERY_HANDLE_PAGE_MAX_LIMIT
    ) {
      const page = await this.getSnapshot(parentId, {
        offset,
        limit: QUERY_HANDLE_PAGE_MAX_LIMIT,
      });
      rows.push(...page.rows);
      if (page.rows.length === 0) break;
    }
    const matched = applyViewToRows(rows.slice(0, saved), view);

    const envelope: QueryHandleEnvelope = {
      queryHandle: handleId,
      rowCount: matched.length,
      matchedCount: matched.length,
      matchedCountExact: true,
      schema: parent.schema,
      truncated: false,
      samplePeek: capSamplePeek(matched.slice(0, SAMPLE_PEEK_SIZE)),
      sql: null,
    };
    return this.stage(
      handleId,
      matched,
      envelope,
      parent._stationId,
      parent._organizationId,
      parent._userId,
      undefined,
      parent._portalResultId,
      null,
      {
        ...executionOf(parent),
        _viewOf: parentId,
        _viewScope: parent.truncated ? "saved" : "result",
      }
    );
  }

  /**
   * Stage a **caller-supplied** row set under a fresh handle (#124) — the
   * outbound producer for a webhook that returns a large result. Mirrors
   * `produce` but the rows come from the caller, not a query, so the handle
   * has no `sql` (it can't be re-executed) and is therefore always fully
   * staged: rows past `HANDLE_ROW_CAP` are truncated (the snapshot is all
   * there is — no cursor tier). Reads back exactly like any other handle.
   */
  static async produceFromRows(opts: {
    rows: Array<Record<string, unknown>>;
    schema?: Array<{ name: string; type: string }>;
    stationId: string;
    organizationId: string;
    /** The user whose tool call staged the rows. Bound into the meta so the
     *  handle reads back only for them, like every other produced handle (#694). */
    userId?: string;
  }): Promise<{ envelope: QueryHandleEnvelope }> {
    const handleId = `qh-${randomUUID()}`;
    const truncated = opts.rows.length > HANDLE_ROW_CAP;
    const rowsRaw = truncated ? opts.rows.slice(0, HANDLE_ROW_CAP) : opts.rows;
    // No query to re-execute beyond the snapshot, so the staged set IS the
    // total — rowCount always equals what's persisted (keeps getSnapshot exact).
    const totalCount = rowsRaw.length;

    const firstRow = rowsRaw[0] as Record<string, unknown> | undefined;
    const schema =
      opts.schema ??
      (firstRow
        ? Object.keys(firstRow).map((name) => ({
            name,
            type: detectPgType(firstRow[name]),
          }))
        : []);

    const samplePeek = capSamplePeek(rowsRaw.slice(0, SAMPLE_PEEK_SIZE));

    const envelope: QueryHandleEnvelope = {
      queryHandle: handleId,
      rowCount: totalCount,
      // #340: the caller handed the full set, so its length IS the exact
      // matched total — even when only ≤ cap are staged.
      matchedCount: opts.rows.length,
      matchedCountExact: true,
      schema,
      truncated,
      samplePeek,
      sql: null, // rows supplied externally — no originating query
    };

    return this.stage(
      handleId,
      rowsRaw,
      envelope,
      opts.stationId,
      opts.organizationId,
      // Rows are caller-supplied (webhook) — no re-executable `sql` to
      // re-scope, but the handle still belongs to its invoking user (#694).
      opts.userId
    );
  }

  /**
   * Stage a **transform handle** (#159): a handle whose rows are a
   * deterministic fold over a source handle, not a materialized set. Used by
   * per-row map tools (`technical_indicator`) whose O(N) output can't be
   * returned inline and can't fold to a scalar.
   *
   * Symmetric with `produce`: one ordered pass over the source stages the
   * first ≤ `HANDLE_ROW_CAP` output rows as the snapshot and counts
   * the full output for the envelope. Past the snapshot the cursor tier
   * (`streamHandle`) re-folds the source — so the full series is preserved
   * with **bounded memory** (the fold holds O(period) state; we never
   * accumulate beyond the cap). Live only while the source handle is (shared
   * TTL): a >cap re-fold needs the source still re-executable.
   */
  static async produceFromTransform(opts: {
    transform: TransformDescriptor;
    stationId: string;
    organizationId: string;
    /** #599: the user the re-fold's source `sql` re-executes as. */
    userId: string;
  }): Promise<{ envelope: QueryHandleEnvelope }> {
    const { transform } = opts;
    const sourceStream = this.streamHandle(
      transform.sourceHandle,
      transform.dateColumn
    );
    const folded = applyTransformFold(transform, sourceStream);
    return this.stageFromStream(`qh-${randomUUID()}`, folded, {
      stationId: opts.stationId,
      organizationId: opts.organizationId,
      userId: opts.userId,
      transform,
    });
  }

  /**
   * Generic one-shot compute→handle (#161): stage a handle from an async row
   * stream the caller produces, without holding the whole result in memory
   * before staging — the streaming-in counterpart to `produceFromRows`.
   * `sql: null` and **no** `_transform` descriptor, so it's snapshot-only
   * (capped at `HANDLE_ROW_CAP`, not re-executable). A *re-foldable* output —
   * a pure function of a source handle — should use `produceFromTransform`
   * instead (unbounded via re-fold); `result-sink.ts` picks between them.
   */
  static async produceFromStream(opts: {
    rows: AsyncIterable<Record<string, unknown>[]>;
    schema?: Array<{ name: string; type: string }>;
    stationId: string;
    organizationId: string;
    /** #599: present when the stream originates from a per-user SQL source; a
     *  one-shot stream (`sql: null`) is snapshot-only and needs no re-scoping. */
    userId?: string;
  }): Promise<{ envelope: QueryHandleEnvelope }> {
    return this.stageFromStream(`qh-${randomUUID()}`, opts.rows, {
      stationId: opts.stationId,
      organizationId: opts.organizationId,
      userId: opts.userId,
      schema: opts.schema,
    });
  }

  /**
   * Drain an async row stream, staging the first ≤ `HANDLE_ROW_CAP` rows as
   * the snapshot (+ SSE) and counting the rest without holding them — bounded
   * memory. Shared by `produceFromStream` (one-shot, `sql: null`) and
   * `produceFromTransform` (carries a re-foldable `_transform` so the cursor
   * tier recovers the full set past the snapshot).
   */
  private static async stageFromStream(
    handleId: string,
    rowStream: AsyncIterable<Record<string, unknown>[]>,
    ctx: {
      stationId: string;
      organizationId: string;
      userId?: string;
      schema?: Array<{ name: string; type: string }>;
      transform?: TransformDescriptor;
    }
  ): Promise<{ envelope: QueryHandleEnvelope }> {
    const head: Array<Record<string, unknown>> = [];
    let total = 0;
    for await (const batch of rowStream) {
      for (const row of batch) {
        total += 1;
        if (head.length < HANDLE_ROW_CAP) head.push(row);
      }
    }

    const firstRow = head[0] as Record<string, unknown> | undefined;
    const schema =
      ctx.schema ??
      (firstRow
        ? Object.keys(firstRow).map((name) => ({
            name,
            type: detectPgType(firstRow[name]),
          }))
        : []);

    const envelope: QueryHandleEnvelope = {
      queryHandle: handleId,
      rowCount: total,
      schema,
      // Snapshot is partial when the full stream exceeds the cap; for a
      // transform handle the rest is recoverable via the cursor re-fold (same
      // posture as `produce`), for a one-shot stream the snapshot IS the cap.
      truncated: head.length < total,
      samplePeek: capSamplePeek(head.slice(0, SAMPLE_PEEK_SIZE)),
      sql: null,
    };

    return this.stage(
      handleId,
      head,
      envelope,
      ctx.stationId,
      ctx.organizationId,
      ctx.userId,
      ctx.transform
    );
  }

  /**
   * Persist a handle's rows + meta in Redis and broadcast the batch stream.
   * Shared by `produce` (query rows) and `produceFromRows` (#124, supplied
   * rows). The stored meta carries the station/org alongside the public
   * envelope (#129): the cursor tier re-executes `sql` via PortalSqlService,
   * which needs them to rebuild the entity views. They are internal (omitted
   * from the agent-facing envelope), under the same handle scope + 24h TTL.
   */
  private static async stage(
    handleId: string,
    rowsRaw: Array<Record<string, unknown>>,
    envelope: QueryHandleEnvelope,
    stationId: string | null,
    organizationId: string,
    userId?: string,
    transform?: TransformDescriptor,
    portalResultId?: string,
    order?: HandleOrder | null,
    derived?: Pick<StoredHandleMeta, "_viewOf" | "_viewScope" | "_columns"> &
      HandleExecution
  ): Promise<{ envelope: QueryHandleEnvelope }> {
    const redis = getRedisClient();
    const ttlSeconds = Math.ceil(READ_HANDLE_TTL_MS / 1000);
    const storedMeta: StoredHandleMeta = {
      ...envelope,
      _stationId: stationId,
      _organizationId: organizationId,
      ...(userId ? { _userId: userId } : {}),
      ...(transform ? { _transform: transform } : {}),
      ...(portalResultId ? { _portalResultId: portalResultId } : {}),
      ...(order !== undefined ? { _order: order } : {}),
      ...(derived ?? {}),
      _savedCount: rowsRaw.length,
    };
    await redis.set(
      metaKey(handleId),
      JSON.stringify(storedMeta),
      "EX",
      ttlSeconds
    );

    for (let i = 0; i < rowsRaw.length; i += BATCH_SIZE) {
      const batchIndex = Math.floor(i / BATCH_SIZE);
      const batch = rowsRaw.slice(i, i + BATCH_SIZE) as Array<
        Record<string, unknown>
      >;
      await redis.set(
        batchKey(handleId, batchIndex),
        JSON.stringify(batch),
        "EX",
        ttlSeconds
      );
    }

    logger.info(
      {
        handleId,
        stationId,
        rowCount: envelope.rowCount,
        batches: Math.ceil(rowsRaw.length / BATCH_SIZE),
      },
      "portal-sql handle produced"
    );

    return { envelope };
  }

  /**
   * Read a paged window of cached rows from Redis. Returns
   * READ_HANDLE_EXPIRED via ApiError when the handle's meta key is
   * missing (TTL expired or never produced).
   */
  static async getSnapshot(
    handleId: string,
    range: { offset?: number; limit?: number }
  ): Promise<SnapshotResult> {
    const redis = getRedisClient();
    const metaRaw = await redis.get(metaKey(handleId));
    if (!metaRaw) {
      throw new ApiError(
        404,
        ApiCode.READ_HANDLE_EXPIRED,
        HANDLE_EXPIRED_MESSAGE
      );
    }
    const envelope = JSON.parse(metaRaw) as QueryHandleEnvelope;
    const offset = range.offset ?? 0;
    const limit = Math.min(range.limit ?? BATCH_SIZE, 5_000);

    const out: Array<Record<string, unknown>> = [];
    const startBatch = Math.floor(offset / BATCH_SIZE);
    for (
      let batchIndex = startBatch;
      out.length < limit && batchIndex * BATCH_SIZE < envelope.rowCount;
      batchIndex++
    ) {
      const batchRaw = await redis.get(batchKey(handleId, batchIndex));
      if (!batchRaw) break;
      const batch = JSON.parse(batchRaw) as Array<Record<string, unknown>>;
      const startInBatch =
        batchIndex === startBatch ? offset - startBatch * BATCH_SIZE : 0;
      for (let i = startInBatch; i < batch.length && out.length < limit; i++) {
        out.push(batch[i]);
      }
    }

    return { rows: out, total: envelope.rowCount, offset, limit };
  }

  /** Rows in a handle's saved copy. */
  static savedCount(meta: StoredHandleMeta): number {
    if (meta._savedCount !== undefined) return meta._savedCount;
    return meta.truncated
      ? Math.min(meta.rowCount, HANDLE_ROW_CAP)
      : meta.rowCount;
  }

  /** Whether rows past the saved copy can be paged (#1267): the result was
   *  cut at the cap, its query can re-run, and it was staged in a total
   *  order. */
  static isContinuable(meta: StoredHandleMeta): boolean {
    return (
      meta.truncated &&
      meta.sql !== null &&
      meta._transform === undefined &&
      meta._order != null
    );
  }

  /** Whether serving this page re-runs the handle's query (#1267): a cursor
   *  page, or an offset page that runs past the saved copy. The route rate
   *  limits exactly these. */
  static pageRerunsQuery(
    meta: StoredHandleMeta,
    req: { offset?: number; cursor?: string; limit: number }
  ): boolean {
    if (req.cursor !== undefined) return true;
    return (
      this.isContinuable(meta) &&
      (req.offset ?? 0) + req.limit > this.savedCount(meta)
    );
  }

  /**
   * One page of a handle (#1267). Within the saved copy a page is read by
   * `offset`; past it, rows are continued from the result by keyset, as the
   * handle's user (the reader, or a pin's definer), in the order it was
   * staged. A page that reaches the saved copy's end carries `nextCursor`
   * when more rows follow. The caller authorizes the read first.
   */
  static async getPage(
    handleId: string,
    meta: StoredHandleMeta,
    req: { offset?: number; cursor?: string; limit: number }
  ): Promise<QueryHandleSnapshotResponse> {
    const saved = this.savedCount(meta);
    const continuable = this.isContinuable(meta);
    const order = continuable ? (meta._order as HandleOrder) : null;
    const fingerprint =
      order && meta.sql !== null
        ? handleOrderFingerprint(meta.sql, order)
        : null;
    const limit = req.limit;

    let offset: number;
    let rows: Array<Record<string, unknown>>;
    let more: boolean;

    if (req.cursor !== undefined) {
      if (!order || !fingerprint) {
        throw new ApiError(
          400,
          ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID,
          "This result can't be paged past its saved rows."
        );
      }
      const cursor = decodeHandleCursor(
        req.cursor,
        order,
        fingerprint,
        Math.max(saved - 1, 0)
      );
      offset = cursor.position + 1;
      ({ rows, more } = await this.continueAfter(
        meta,
        order,
        cursor.after,
        limit
      ));
    } else {
      offset = req.offset ?? 0;
      if (offset > saved) {
        throw new ApiError(
          400,
          ApiCode.PORTAL_SQL_INVALID_QUERY,
          "offset is past the saved rows; page on with nextCursor"
        );
      }
      const snapshot = await this.getSnapshot(handleId, {
        offset,
        limit: Math.min(limit, Math.max(saved - offset, 0)),
      });
      rows = snapshot.rows.slice(0, Math.max(saved - offset, 0));
      more = false;
      const need = limit - rows.length;
      if (order && offset + rows.length === saved) {
        // The page reaches the saved copy's end; a truncated result has more.
        more = true;
        if (need > 0) {
          const seed =
            rows.length > 0
              ? rows[rows.length - 1]
              : saved > 0
                ? (
                    await this.getSnapshot(handleId, {
                      offset: saved - 1,
                      limit: 1,
                    })
                  ).rows[0]
                : undefined;
          if (seed) {
            const next = await this.continueAfter(
              meta,
              order,
              keyValues(seed, order),
              need
            );
            rows = [...rows, ...next.rows];
            more = next.more;
          }
        }
      }
    }

    const last = rows[rows.length - 1];
    const nextCursor =
      order && fingerprint && more && last && offset + rows.length >= saved
        ? encodeHandleCursor({
            fingerprint,
            position: offset + rows.length - 1,
            after: keyValues(last, order),
          })
        : null;

    return {
      rows,
      total: saved,
      offset,
      limit,
      range:
        rows.length > 0 ? { from: offset + 1, to: offset + rows.length } : null,
      truncated: meta.truncated,
      ...(meta.matchedCount !== undefined
        ? { matchedCount: meta.matchedCount }
        : {}),
      ...(meta.matchedCountExact !== undefined
        ? { matchedCountExact: meta.matchedCountExact }
        : {}),
      continuable,
      nextCursor,
      ...(meta._viewScope === "saved" ? { scope: "saved" as const } : {}),
    };
  }

  /** Up to `limit` rows after `after` in the handle's order, re-running its
   *  query as the handle's user; `more` when another row follows. */
  private static async continueAfter(
    meta: StoredHandleMeta,
    order: HandleOrder,
    after: unknown[],
    limit: number
  ): Promise<{ rows: Array<Record<string, unknown>>; more: boolean }> {
    const sql =
      `SELECT * FROM (${fenceSql(meta.sql as string)}) "_cur"` +
      ` WHERE ${keysetAfterSql(order, after as Array<string | number | boolean | null>)}` +
      ` ORDER BY ${orderBySql(order)} LIMIT ${limit + 1}`;
    const result = await PortalSqlService.runSqlQuery({
      sql,
      stationId: meta._stationId,
      organizationId: meta._organizationId,
      ...handleSession(meta),
      rowCap: limit + 1,
      cellCap: Number.MAX_SAFE_INTEGER,
      payloadCap: Number.MAX_SAFE_INTEGER,
    });
    if ("sample" in result) {
      throw new ApiError(
        413,
        ApiCode.REQUEST_PAYLOAD_TOO_LARGE,
        "This page is too large; ask for fewer rows"
      );
    }
    const rows = result.rows;
    return { rows: rows.slice(0, limit), more: rows.length > limit };
  }

  /**
   * Run a single set-wise aggregate over the handle's retained query — the
   * engine-pushdown substrate (#130 E2c). Re-executes the originating `sql`
   * wrapped as `SELECT <projection> FROM (<sql>) "_src"` (the same
   * re-execution path `streamHandle` uses, under READ ONLY + the org-scoped
   * session views) and returns the single aggregate row. The caller supplies
   * `projection` — its sufficient statistics, e.g.
   * `avg("r") AS mu, stddev_samp("r") AS sigma, count(*) AS n`.
   *
   * Returns `null` when the handle has no query to re-execute (a
   * `produceFromRows` handle, `sql === null`); the caller then falls back to
   * the in-memory bounded path. Throws `READ_HANDLE_EXPIRED` if the handle
   * is gone. SQL errors (bad column, etc.) surface from `runSqlQuery`.
   */
  static async aggregateOverHandle(
    handleId: string,
    projection: string,
    opts: { where?: string } = {}
  ): Promise<Record<string, unknown> | null> {
    const meta = await this.getMeta(handleId);
    if (meta.sql === null) return null;

    const whereClause = opts.where ? ` WHERE ${opts.where}` : "";
    const wrapped = `SELECT ${projection} FROM (${fenceSql(meta.sql)}) "_src"${whereClause}`;
    const result = await PortalSqlService.runSqlQuery({
      sql: wrapped,
      stationId: meta._stationId,
      organizationId: meta._organizationId,
      ...handleSession(meta),
      rowCap: 1,
      cellCap: Number.MAX_SAFE_INTEGER,
      payloadCap: Number.MAX_SAFE_INTEGER,
    });
    if ("sample" in result) return {};
    return (result.rows[0] as Record<string, unknown> | undefined) ?? {};
  }

  /**
   * #1305: the handle that serves `view` over `parentId`: the parent itself
   * for no view, else a derived handle, reused while its mapping and meta
   * last, or built. A parent with a query re-runs it wrapped, as its own user
   * (the reader, or a pin's definer); one without searches its saved copy.
   * `beforeBuild` runs once before a build (the route charges the bucket).
   * The caller authorizes the parent first; the derived id never leaves the
   * server.
   */
  static async resolveView(
    parentId: string,
    parent: StoredHandleMeta,
    view: HandleView | null,
    hooks: { beforeBuild?: () => Promise<void> } = {}
  ): Promise<{ handleId: string; meta: StoredHandleMeta }> {
    if (!view) return { handleId: parentId, meta: parent };
    const key = viewKey(view);
    const redis = getRedisClient();
    const mapped = await redis.hget(viewsKey(parentId), key);
    if (mapped) {
      const raw = await redis.get(metaKey(mapped));
      if (raw) {
        return { handleId: mapped, meta: JSON.parse(raw) as StoredHandleMeta };
      }
    }

    // A sort the parent's result refuses is refused here, before the build
    // is charged: a refused request costs nothing. `_columns` is the
    // result's real column list; a handle staged before it falls back to the
    // first row's keys when it has any.
    const names =
      parent._columns ??
      (parent.schema.length > 0
        ? parent.schema.map((column) => column.name)
        : null);
    if (view.sort && names) {
      assertSortableColumn(names, view.sort.column);
    }

    const flightKey = `${parentId}:${key}`;
    const inFlight = viewBuilds.get(flightKey);
    if (inFlight) return inFlight;
    const build = (async () => {
      await hooks.beforeBuild?.();
      const { envelope } =
        parent.sql !== null && parent._transform === undefined
          ? await this.produce({
              stationId: parent._stationId,
              organizationId: parent._organizationId,
              // #1248/#1389: the parent's user, principal, aliases and source.
              ...handleSession(parent),
              sql: parent.sql,
              ...(parent._portalResultId
                ? { portalResultId: parent._portalResultId }
                : {}),
              view: {
                view,
                parentOrder: parent._order ?? null,
                parentContinuable: this.isContinuable(parent),
              },
              viewOf: parentId,
            })
          : await this.produceViewFromSaved(parentId, parent, view);
      const handleId = envelope.queryHandle;
      await this.recordView(parentId, key, handleId);
      return { handleId, meta: await this.getMeta(handleId) };
    })();
    viewBuilds.set(flightKey, build);
    try {
      return await build;
    } finally {
      viewBuilds.delete(flightKey);
    }
  }

  /** Map a view to its derived handle on the parent, keeping the newest
   *  `MAX_VIEWS_PER_HANDLE`, for as long as the parent lives. */
  private static async recordView(
    parentId: string,
    key: string,
    handleId: string
  ): Promise<void> {
    const redis = getRedisClient();
    const views = viewsKey(parentId);
    const order = viewsOrderKey(parentId);
    await redis.hset(views, key, handleId);
    await redis.lrem(order, 0, key);
    await redis.lpush(order, key);
    const evicted = await redis.lrange(order, MAX_VIEWS_PER_HANDLE, -1);
    if (evicted.length > 0) {
      await redis.ltrim(order, 0, MAX_VIEWS_PER_HANDLE - 1);
      await redis.hdel(views, ...evicted);
    }
    const ttl = await redis.pttl(metaKey(parentId));
    const ms = ttl > 0 ? ttl : READ_HANDLE_TTL_MS;
    await redis.pexpire(views, ms);
    await redis.pexpire(order, ms);
  }

  /** Read the stored meta (envelope + station/org), or throw
   *  READ_HANDLE_EXPIRED. Exposed so the streaming consumer can decide
   *  cursor-vs-bounded before iterating. */
  static async getMeta(handleId: string): Promise<StoredHandleMeta> {
    const redis = getRedisClient();
    const raw = await redis.get(metaKey(handleId));
    if (!raw) {
      throw new ApiError(
        404,
        ApiCode.READ_HANDLE_EXPIRED,
        HANDLE_EXPIRED_MESSAGE
      );
    }
    return JSON.parse(raw) as StoredHandleMeta;
  }

  /**
   * #1038: a handle serves its rows only while the caller can still read what
   * its query reads. Runs the query's `EXPLAIN` as the caller, so a revoked
   * view grant, or a view detached from the station, refuses the read with
   * the same 404 as an expired handle. Without this, a handle stayed readable
   * for its whole TTL after access ended.
   *
   * A transform handle is checked through the query at the root of its
   * source chain (a source that has expired is also a 404). A staged-rows
   * handle has no query to check and keeps its owner check alone.
   */
  static async authorizeCallerRead(
    meta: StoredHandleMeta,
    caller: { organizationId: string; userId: string },
    deps: {
      explainSqlQuery?: typeof PortalSqlService.explainSqlQuery;
      now?: () => number;
    } = {}
  ): Promise<void> {
    const now = (deps.now ?? Date.now)();
    // Only a pass is remembered, per reader: a refusal is re-checked, so
    // restored access works on the next read.
    const key = `${meta.queryHandle}:${caller.userId}`;
    const coveredUntil = handleReadDecisions.get(key);
    if (coveredUntil != null && coveredUntil > now) return;

    const sql = await this.rootSql(meta);
    if (sql == null) return;
    const explain =
      deps.explainSqlQuery ??
      PortalSqlService.explainSqlQuery.bind(PortalSqlService);
    try {
      await explain({
        sql,
        stationId: meta._stationId,
        organizationId: caller.organizationId,
        userId: caller.userId,
      });
      handleReadDecisions.delete(key);
      handleReadDecisions.set(key, now + HANDLE_READ_DECISION_TTL_MS);
      if (handleReadDecisions.size > HANDLE_READ_DECISION_MAX) {
        const oldest = handleReadDecisions.keys().next().value;
        if (oldest !== undefined) handleReadDecisions.delete(oldest);
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === ApiCode.PORTAL_SQL_FORBIDDEN &&
        err.details?.reason === STALE_REFERENCE
      ) {
        throw new ApiError(
          404,
          ApiCode.READ_HANDLE_EXPIRED,
          HANDLE_EXPIRED_MESSAGE
        );
      }
      throw err;
    }
  }

  /**
   * #1038 (adversarial A): what an agent tool may read of a handle it is
   * handed by id. The same rules as `GET /api/portal-sql/handle/:id`, without
   * the pin branch (a pin's handle is its readers', never an agent's input):
   * the handle is in the caller's org, it is theirs when it records a user,
   * and they can still read what its query reads. Anything else answers the
   * expired-handle 404, so the check reveals nothing.
   */
  static async authorizeToolRead(
    handleId: string,
    caller: { organizationId: string; userId: string },
    deps: Parameters<typeof PortalSqlHandleService.authorizeCallerRead>[2] = {}
  ): Promise<void> {
    const expired = () =>
      new ApiError(404, ApiCode.READ_HANDLE_EXPIRED, HANDLE_EXPIRED_MESSAGE);
    const meta = await this.getMeta(handleId);
    if (meta._organizationId !== caller.organizationId) throw expired();
    if (meta._portalResultId) throw expired();
    if (meta._userId !== undefined && meta._userId !== caller.userId) {
      throw expired();
    }
    await this.authorizeCallerRead(meta, caller, deps);
  }

  /** The query a handle's rows come from: its own, or its transform
   *  source's, followed to the root. Null for a staged-rows handle. */
  private static async rootSql(meta: StoredHandleMeta): Promise<string | null> {
    let current = meta;
    // A transform chain is one or two deep in practice; the bound only
    // guards against a malformed meta naming itself.
    for (let depth = 0; depth < 8; depth++) {
      if (current.sql) return current.sql;
      if (!current._transform) return null;
      current = await this.getMeta(current._transform.sourceHandle);
    }
    return null;
  }

  /**
   * Forward-only stream of the handle's full result in `(orderBy, id)`
   * order — the #129 cursor tier. The streaming tool declares `orderBy`
   * (its semantic order, e.g. a date column); `id` is the unique tiebreaker
   * (the `er__` row id). Two paths, both delivering the same order:
   *  - **≤ HANDLE_ROW_CAP**: read the Redis snapshot, sort by `(orderBy, id)`
   *    in memory, yield in batches. No re-execution.
   *  - **> HANDLE_ROW_CAP**: keyset re-execute the retained `sql` —
   *    `SELECT * FROM (<sql>) _cur WHERE (orderBy, id) > (:lastO, :lastI)
   *     ORDER BY orderBy, id LIMIT n` — advancing the cursor per page until a
   *    short page. Keyset stability over re-execution (incl. concurrent
   *    inserts) is proven by `keyset-cursor-stability.integration.test.ts`.
   *
   * Requires the result to project `orderBy` and `id`; the caller
   * (`resolveRecordStream`) checks resolvability and falls back to the
   * bounded tier otherwise — this throws if called without them.
   */
  static async *streamHandle(
    handleId: string,
    orderBy: string
  ): AsyncGenerator<Array<Record<string, unknown>>> {
    const meta = await this.getMeta(handleId);
    const idCol = resolveTiebreaker(meta.schema);
    const hasOrder = meta.schema.some((c) => c.name === orderBy);
    if (!idCol || !hasOrder) {
      throw new ApiError(
        400,
        ApiCode.COMPUTE_INPUT_TOO_LARGE,
        `Streaming requires the result to project '${orderBy}' and a unique key ` +
          `(\`_record_id\` or \`id\`); project them or pre-aggregate.`
      );
    }

    if (meta.rowCount <= HANDLE_ROW_CAP) {
      // Bounded: read the snapshot, sort to (orderBy, id), yield in batches.
      const all: Array<Record<string, unknown>> = [];
      for (let off = 0; off < meta.rowCount; off += 5_000) {
        const snap = await this.getSnapshot(handleId, {
          offset: off,
          limit: 5_000,
        });
        if (snap.rows.length === 0) break;
        all.push(...snap.rows);
      }
      const numeric = (name: string) =>
        isNumberResultType(meta.schema.find((c) => c.name === name)?.type);
      const orderNumeric = numeric(orderBy);
      const idNumeric = numeric(idCol);
      all.sort((a, b) =>
        compareByKey(a, b, orderBy, idCol, orderNumeric, idNumeric)
      );
      for (let i = 0; i < all.length; i += BATCH_SIZE) {
        yield all.slice(i, i + BATCH_SIZE);
      }
      return;
    }

    // Unbounded transform handle (#159): re-fold the source. The output is
    // ordered by the transform's date column by construction, so it needs no
    // keyset/tiebreaker of its own — the source's cursor drives the order.
    if (meta._transform) {
      const source = this.streamHandle(
        meta._transform.sourceHandle,
        meta._transform.dateColumn
      );
      yield* applyTransformFold(meta._transform, source);
      return;
    }

    // Unbounded: keyset re-execution in (orderBy, id) order. Requires the
    // originating query — an externally-supplied-rows handle (`produceFromRows`,
    // sql null) is always ≤ cap so never reaches here; guard the invariant.
    if (meta.sql === null) {
      throw new ApiError(
        400,
        ApiCode.READ_HANDLE_EXPIRED,
        "Handle has no query to re-execute past the snapshot"
      );
    }
    let last: { o: unknown; i: unknown } | null = null;
    for (;;) {
      const where = last
        ? `WHERE (${quoteIdent(orderBy)}, ${quoteIdent(idCol)}) > ` +
          `(${sqlLiteral(last.o)}, ${sqlLiteral(last.i)})`
        : "";
      const wrapped =
        `SELECT * FROM (${fenceSql(meta.sql)}) "_cur" ${where} ` +
        `ORDER BY ${quoteIdent(orderBy)} ASC, ${quoteIdent(idCol)} ASC ` +
        `LIMIT ${BATCH_SIZE}`;
      const result = await PortalSqlService.runSqlQuery({
        sql: wrapped,
        stationId: meta._stationId,
        organizationId: meta._organizationId,
        ...handleSession(meta),
        rowCap: BATCH_SIZE,
        cellCap: Number.MAX_SAFE_INTEGER,
        payloadCap: Number.MAX_SAFE_INTEGER,
      });
      const rows = "sample" in result ? [] : result.rows;
      if (rows.length === 0) break;
      yield rows;
      const lastRow = rows[rows.length - 1];
      last = { o: lastRow[orderBy], i: lastRow[idCol] };
      if (rows.length < BATCH_SIZE) break;
    }
  }
}

// ── Cursor keyset helpers (#129) ────────────────────────────────────

/** A row's values for the handle's order keys, then its tiebreaker. Dates
 *  become ISO strings; a value a cursor can't carry fails in the encoder. */
function keyValues(
  row: Record<string, unknown>,
  order: HandleOrder
): Array<string | number | boolean | null> {
  return [...order.keys.map((k) => k.column), order.tiebreaker].map((c) => {
    const v = row[c];
    if (v === undefined || v === null) return null;
    if (v instanceof Date) return v.toISOString();
    return v as string | number | boolean;
  });
}

/** The unique keyset tiebreaker in a result: the entity view's synthetic
 *  `_record_id` (the common case), else a projected `id`. `null` when neither
 *  is present — then the cursor is unavailable and the bounded tier owns it. */
export function resolveTiebreaker(
  schema: Array<{ name: string; type: string }>
): string | null {
  const names = new Set(schema.map((c) => c.name));
  if (names.has("_record_id")) return "_record_id";
  if (names.has("id")) return "id";
  return null;
}

/** `numeric`: the column is a number column (#1349). Postgres numerics
 *  arrive as decimal strings, so they order by value, as `ORDER BY` does; any
 *  other column orders as its values compare, never by a number it looks
 *  like, so "10" stays before "9" in text as it does in the cursor. */
function cmpValue(a: unknown, b: unknown, numeric: boolean): number {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (numeric) {
    const ad =
      typeof a === "number" || typeof a === "string" ? parseDecimal(a) : null;
    const bd =
      typeof b === "number" || typeof b === "string" ? parseDecimal(b) : null;
    if (ad !== null && bd !== null) return compareDecimals(ad, bd);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Total order by (orderBy, id) for the in-memory ≤cap sort. */
function compareByKey(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  orderBy: string,
  idCol: string,
  orderNumeric: boolean,
  idNumeric: boolean
): number {
  return (
    cmpValue(a[orderBy], b[orderBy], orderNumeric) ||
    cmpValue(a[idCol], b[idCol], idNumeric)
  );
}

/**
 * Best-effort PG type detection from a sample value. The agent uses
 * `schema[].type` as a hint, not a strong contract — PG sends raw
 * values without column type info via postgres-js's row format.
 */
function detectPgType(value: unknown): string {
  if (value == null) return "unknown";
  if (typeof value === "number")
    return Number.isInteger(value) ? "integer" : "numeric";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "text";
  if (value instanceof Date) return "timestamptz";
  return "jsonb";
}
