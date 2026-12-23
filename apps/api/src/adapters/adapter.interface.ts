import type {
  ConnectorInstance,
  ColumnDataType,
  GeoRole,
  RepeatedSourceIds,
  SyncTruncation,
} from "@portalai/core/models";
import type {
  PublicAccountInfo,
  ReplayWarning,
  ResolvedColumn,
  TestConnectionRequestBody,
} from "@portalai/core/contracts";

// ── Query / Result types ────────────────────────────────────────────

export interface EntityDataQuery {
  entityKey: string;
  columns?: string[];
  limit: number;
  offset: number;
  sort?: { column: string; direction: "asc" | "desc" };
  filters?: Record<
    string,
    { op: "eq" | "neq" | "contains" | "gt" | "lt"; value: unknown }
  >;
}

export type { ResolvedColumn };

export interface EntityDataResult {
  rows: Record<string, unknown>[];
  total: number;
  columns: ResolvedColumn[];
  source: "cache" | "live";
}

/**
 * Per-instance sync result. Phase D's `syncInstance` returns this; the
 * frontend toast displays "X added, Y updated, Z unchanged, W removed".
 */
export interface SyncInstanceResult {
  recordCounts: {
    created: number;
    updated: number;
    unchanged: number;
    deleted: number;
    /** #1308: rows whose source id repeated an earlier row of the sync. */
    repeated?: number;
  };
  /**
   * #316: geometry audit outcome across the sync. `repaired` counts rows whose
   * invalid geometry ST_MakeValid fixed on write; `rejected` counts rows
   * dropped fail-closed because their geometry was unparseable (never written
   * NULL). `rejectedSample` is a bounded list of the offending `sourceId`s.
   * Omitted when the sync touched no geometry columns.
   */
  geometry?: {
    repaired: number;
    rejected: number;
    rejectedSample: string[];
  };
  /**
   * #441/#456: true when the run's data landed but the `er__<id>` mirror could
   * not be kept in step — the reap cascade failed and was degraded rather than
   * throwing. The status then reflects the DATA (completed, because every
   * record was written) while this field reflects the MIRROR, which is stale
   * until the next reconcile.
   *
   * Omitted on a clean run. Present so the staleness is visible on the job
   * result rather than only in a log line: a wide table holding rows that
   * point at deleted records is the unbounded growth #327 exists to prevent.
   */
  mirrorDegraded?: true;
  /** #805: strings whose U+0000 was stripped on ingest (Postgres can't store
   *  one). Omitted when none. */
  nulStrippedValues?: number;
  /** #1009: regions the replay read blank (past their sheet) or skipped (sheet
   *  gone), capped; an adapter observation, like `mirrorDegraded`, since only
   *  the run's replay can see them. Omitted on a clean run. */
  replayWarnings?: ReplayWarning[];
  /** #1009: warnings past the cap. Omitted when none. */
  replayWarningsOmitted?: number;
  /** #1164: endpoints that stopped at a user page/record limit with more
   *  upstream. Those endpoints skipped their watermark reap. Omitted when
   *  every endpoint reached its end. */
  truncated?: SyncTruncation[];
  /** #1308: endpoints whose ID field repeated within the sync. Omitted
   *  when none. */
  repeatedSourceIds?: RepeatedSourceIds[];
  // #460 deliberately does NOT add a `superseded` field here. A pass that
  // cannot take the instance's sync lock never reaches an adapter at all —
  // the lock is held in `connector-sync.processor.ts`, the single call site
  // for all three sync adapters — so the outcome belongs to the job result
  // (`ConnectorSyncResultSchema`), not to the adapter contract. The asymmetry
  // with `mirrorDegraded` above is intentional: that one IS an adapter
  // observation, because only the adapter can see its mirror fail.
}

/**
 * Result shape for `ConnectorAdapter.assertSyncEligibility`.
 *
 * `reasonCode` is the `ApiCode` string the shared sync route surfaces to
 * the client on refusal. Adapters define and own the codes for
 * connector-specific failure modes (e.g. gsheets's `LAYOUT_PLAN_NOT_FOUND`);
 * the route maps the code into a 4xx response body verbatim.
 *
 * `identityWarnings` is an additive advisory channel: regions whose plan
 * uses `rowPosition` identity sync correctly but produce reap-and-recreate
 * deltas on every structural change, so the UI surfaces a non-blocking
 * warning rather than refusing the sync. Adapters that don't emit it can
 * leave the field undefined.
 */
export interface SyncEligibility {
  ok: boolean;
  reasonCode?: string;
  reason?: string;
  details?: Record<string, unknown>;
  identityWarnings?: { regionId: string }[];
}

export interface DiscoveredEntity {
  key: string;
  label: string;
}

export interface DiscoveredColumn {
  key: string;
  label: string;
  type: ColumnDataType;
  required: boolean;
  /**
   * #316: coordinate-pair role inferred for a numeric lat/lng column, or null.
   * Geometry columns carry `type: "geometry"` and a null role (geometry is a
   * type, not a role).
   */
  geoRole?: GeoRole | null;
}

/**
 * Parameters for `ConnectorAdapter.testConnection`: the route's body,
 * parsed against the strict `TestConnectionRequestBodySchema` (#775).
 * An adapter that needs another key adds it to that schema.
 */
export type TestConnectionParams = TestConnectionRequestBody;

/**
 * Outcome of `ConnectorAdapter.testConnection`. The route returns this
 * payload as the 200 body regardless of `ok` — `ok: false` represents a
 * successful invocation of the check that itself reported failure.
 */
export type TestConnectionResult =
  | { ok: true; sample: unknown[] }
  | {
      ok: false;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

// ── Adapter interface ───────────────────────────────────────────────

/**
 * Options bag for `syncInstance`. A bag rather than positional params so
 * a future addition doesn't re-churn every adapter + test call site.
 */
/**
 * One progress report (#458). Exactly one of the two modes per call:
 *
 * - `{ percent }` — a phase milestone the adapter ASSERTS (0 at start, 100
 *   at completion, or the sheets/excel-style fixed milestones). Never a
 *   guess — the asymptotic page curve this replaced is the cautionary tale.
 * - `{ processed, total? }` — cumulative records processed across the whole
 *   run; `total` only when a count pre-flight succeeded for EVERY endpoint.
 *   With no `total`, surfaces render a count and an indeterminate bar — a
 *   missing number is the honest rendering of an unknown denominator.
 */
export interface SyncProgressUpdate {
  percent?: number;
  processed?: number;
  total?: number;
  /** #1417: a whole-source transform's phase, persisted with the detail. */
  phase?: "computing" | "writing";
}

export interface SyncInstanceOptions {
  /**
   * The BullMQ processor's `bullJob.updateProgress` callback — fans out
   * to SSE consumers (and, via the worker, into `jobs.progress` +
   * `jobs.progress_detail`). Takes a structured `SyncProgressUpdate` (#458).
   */
  progress?: (update: SyncProgressUpdate) => void;
  /**
   * The app-level job id (#439). Stable across BullMQ *attempts* of one
   * sync, which is what lets an adapter keep synthetic record identity
   * stable across a retry instead of minting a fresh generation and
   * inserting a duplicate copy of the dataset.
   *
   * Absent for direct / unit invocations; an adapter that needs a
   * generation key falls back to its own per-run value, preserving
   * pre-#439 behaviour outside the queue.
   */
  jobId?: string;
}

export interface ConnectorAdapter {
  queryRows(
    instance: ConnectorInstance,
    query: EntityDataQuery
  ): Promise<EntityDataResult>;

  discoverEntities(instance: ConnectorInstance): Promise<DiscoveredEntity[]>;

  discoverColumns(
    instance: ConnectorInstance,
    entityKey: string
  ): Promise<DiscoveredColumn[]>;

  /**
   * Project the decrypted credentials blob into the public `accountInfo`
   * shape rendered on the connector card chip + detail view. Adapters
   * implement this to surface non-secret fields (e.g. the authenticated
   * account's email, or — for non-OAuth adapters — the configured base
   * URL); omit the method entirely to opt out (the serializer defaults
   * to `EMPTY_ACCOUNT_INFO`).
   *
   * `instance` is the full connector_instance row (with decrypted
   * credentials, same shape the serializer received). Adapters that
   * only need the credentials may ignore it; the REST API adapter
   * reads `instance.config.baseUrl` since its non-OAuth auth modes
   * carry no account identity.
   */
  toPublicAccountInfo?(
    credentials: Record<string, unknown> | null,
    instance?: ConnectorInstance
  ): PublicAccountInfo;

  /**
   * Per-instance sync. Optional — connectors that don't support sync
   * (file-upload, sandbox) omit it. The shared sync route resolves
   * the adapter via the connector definition slug and delegates the
   * full pipeline to this method.
   *
   * Per Phase D: load the persisted plan, fetch the source data,
   * replay against the plan, upsert records with a shared
   * `runStartedAt` watermark, soft-delete stale rows, update
   * `lastSyncAt` + clear `lastErrorMessage`. Returns the tally for
   * the SSE consumer's success toast.
   *
   * See `SyncInstanceOptions` for `progress` + `jobId`. The bag is
   * optional so unit tests can call `syncInstance` directly.
   */
  syncInstance?(
    instance: ConnectorInstance,
    userId: string,
    opts?: SyncInstanceOptions
  ): Promise<SyncInstanceResult>;

  /**
   * Optional connector-specific sync-eligibility gate. Called by the
   * shared sync route + serializer before enqueueing the job (and on
   * GET-by-id to render the disabled-state affordance) so we refuse
   * syncs that we know upfront will fail. Adapters that always accept
   * sync requests (no preconditions beyond `syncInstance` existing)
   * omit the method entirely — the route assumes eligibility.
   *
   * Examples: gsheets refuses when no layout plan is committed or the
   * plan uses positional row identity; a future SQL adapter could
   * refuse when credentials lack SELECT permission on the configured
   * tables.
   *
   * Returns `{ ok: true }` on success or
   * `{ ok: false, reasonCode, reason, details? }` which the route
   * maps to a 4xx ApiError (typically 409).
   */
  assertSyncEligibility?(instance: ConnectorInstance): Promise<SyncEligibility>;

  /**
   * Optional adapter-specific connectivity check. Called by the shared
   * `POST /api/connector-instances/:id/test-connection` route to let
   * users validate a config before persisting it. Pure read — never
   * enqueues a job or mutates state. Adapters that don't implement it
   * cause the route to 404 with `TEST_CONNECTION_NOT_SUPPORTED`.
   *
   * The REST API adapter exercises auth + endpoint reachability +
   * recordsPath shape in one round-trip and returns the first 5
   * records as a preview. Other adapters can implement different
   * semantics so long as they conform to `TestConnectionResult`.
   */
  testConnection?(
    instance: ConnectorInstance,
    params: TestConnectionParams
  ): Promise<TestConnectionResult>;
}
