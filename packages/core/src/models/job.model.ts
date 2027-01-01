import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";
import { ApiErrorSchema } from "../contracts/api.contract.js";
import { QueryHandleEnvelopeSchema } from "../contracts/portal-sql.contract.js";
import { DEFAULT_BULK_BATCH } from "../constants/large-data-ops.constants.js";
import { BatchOutcomeFieldsSchema } from "./batch-outcome.util.js";
import { SyncTruncationSchema } from "./api-connector.model.js";
import {
  BulkActionIdSchema,
  BulkSelectionSchema,
  BulkTargetSchema,
} from "./bulk-action.model.js";
import {
  REPLAY_WARNINGS_MAX,
  ReplayWarningSchema,
} from "../contracts/spreadsheet-parsing.contract.js";

/**
 * Async job model.
 * Represents a long-running background job (e.g., data import,
 * connector sync, report generation) tracked in PostgreSQL and
 * processed via BullMQ.
 *
 * Sync with the Drizzle `jobs` table is enforced at compile time
 * via `apps/api/src/db/schema/type-checks.ts` and at runtime via
 * drizzle-zod derived schemas in `apps/api/src/db/schema/zod.ts`.
 */

// --- Enums ---

export const JobStatusEnum = z.enum([
  "pending",
  "active",
  "completed",
  "failed",
  "stalled",
  "cancelled",
  "awaiting_confirmation",
]);
export type JobStatus = z.infer<typeof JobStatusEnum>;

/** Statuses that indicate a job has reached a final state and will not change further. */
export const TERMINAL_JOB_STATUSES: JobStatus[] = [
  "completed",
  "failed",
  "cancelled",
];

export const JobTypeEnum = z.enum([
  "system_check",
  "revalidation",
  "entity_record_clear",
  "connector_sync",
  "file_upload_parse",
  "layout_plan_commit",
  "bulk_transform",
  "bulk_geocode",
  "sql_query",
  "dissolve_precompute",
  "entity_data_delete",
  "bulk_action",
]);
export type JobType = z.infer<typeof JobTypeEnum>;

// --- Per-Type Metadata & Result Schemas ---

/** system_check — diagnostic job with no input, returns health summary. */
export const SystemCheckMetadataSchema = z.object({});
export type SystemCheckMetadata = z.infer<typeof SystemCheckMetadataSchema>;

export const SystemCheckResultSchema = z.object({
  status: z.string(),
  checks: z.record(z.string(), z.string()),
  durationMs: z.number(),
});
export type SystemCheckResult = z.infer<typeof SystemCheckResultSchema>;

/** revalidation — re-runs normalization pipeline on all records for an entity. */
export const RevalidationMetadataSchema = z.object({
  connectorEntityId: z.string(),
  organizationId: z.string(),
});
export type RevalidationMetadata = z.infer<typeof RevalidationMetadataSchema>;

/** #765: how many refused records a revalidation result names. */
export const REVALIDATION_MAX_GEOMETRY_REJECTIONS = 50;

export const RevalidationResultSchema = z.object({
  total: z.number(),
  valid: z.number(),
  invalid: z.number(),
  errors: z.array(
    z.object({
      recordId: z.string(),
      errors: z.array(z.object({ field: z.string(), error: z.string() })),
    })
  ),
  /**
   * #765: records whose geometry the audit refused (#757), so revalidation
   * left it as the sync stored it. Absent on a clean run. The job still
   * completes (the data is correct); this says what was skipped. `records`
   * names the first `REVALIDATION_MAX_GEOMETRY_REJECTIONS`; `omitted` counts
   * the rest.
   */
  geometryRejected: z
    .object({
      count: z.number().int().positive(),
      omitted: z.number().int().nonnegative(),
      records: z
        .array(z.object({ recordId: z.string(), fields: z.array(z.string()) }))
        .max(REVALIDATION_MAX_GEOMETRY_REJECTIONS),
    })
    .optional(),
});
export type RevalidationResult = z.infer<typeof RevalidationResultSchema>;

/**
 * entity_record_clear (#453) — soft-deletes every record of one connector
 * entity plus its `er__<id>` wide-table mirror, off-request (a 400K-row
 * clear measured 66s; 1.5M-row entities are a real target, so the work
 * cannot live inside an HTTP request).
 *
 * LOCKS: `connectorInstanceId` (via `JOB_LOCK_KEYS`) — a running clear
 * must exclude syncs, imports, and other clears across the whole
 * connector instance, not just the entity being cleared.
 *
 * `userId` rides the metadata so the processor is a pure function of
 * `bullJob.data` (it stamps `deletedBy` on the tombstones).
 */
export const EntityRecordClearMetadataSchema = z.object({
  connectorEntityId: z.string(),
  connectorInstanceId: z.string(),
  organizationId: z.string(),
  userId: z.string(),
});
export type EntityRecordClearMetadata = z.infer<
  typeof EntityRecordClearMetadataSchema
>;

export const EntityRecordClearResultSchema = z.object({
  deleted: z.number().int().nonnegative(),
});
export type EntityRecordClearResult = z.infer<
  typeof EntityRecordClearResultSchema
>;

/**
 * entity_data_delete (#802) — removes the bulk data of connector entities a
 * delete has already tombstoned: soft-deletes their records in batches and
 * drops each `er__<id>` wide table. An entity or connector delete tombstones
 * everything user-visible in its request and hands this job the records,
 * which at 400K+ rows took longer than a request may (the same body
 * `entity_record_clear` moved off-request in #453).
 *
 * LOCKS: nothing. Every entity it touches is soft-deleted before it is
 * enqueued, so no route or tool can target one (each answers 404 first), and
 * lock resolution skips deleted entities, so a scope on them would lock
 * nothing anyway.
 *
 * `connectorInstanceId` is set for a connector delete and null for a single
 * entity's. `userId` stamps `deletedBy` on the tombstones.
 */
export const EntityDataDeleteMetadataSchema = z.object({
  organizationId: z.string(),
  userId: z.string(),
  connectorEntityIds: z.array(z.string()).min(1),
  connectorInstanceId: z.string().nullable(),
});
export type EntityDataDeleteMetadata = z.infer<
  typeof EntityDataDeleteMetadataSchema
>;

export const EntityDataDeleteResultSchema = z.object({
  recordsDeleted: z.number().int().nonnegative(),
  wideTablesDropped: z.number().int().nonnegative(),
});
export type EntityDataDeleteResult = z.infer<
  typeof EntityDataDeleteResultSchema
>;

/**
 * connector_sync — generic per-instance sync. The shared sync route
 * resolves the connector adapter via the instance's definition slug
 * and dispatches the full pipeline to `adapter.syncInstance`. Used by
 * every sync-capable connector (Google Sheets, Microsoft Excel, REST
 * API) — the metadata + result shape are connector-agnostic.
 */
export const ConnectorSyncMetadataSchema = z.object({
  connectorInstanceId: z.string(),
  organizationId: z.string(),
  userId: z.string(),
});
export type ConnectorSyncMetadata = z.infer<typeof ConnectorSyncMetadataSchema>;

/**
 * #1308: an endpoint whose ID field repeated within one sync. Rows sharing an
 * ID are merged into one record (the last row wins), so fewer are kept than
 * were fetched.
 */
export const RepeatedSourceIdsSchema = z.object({
  connectorEntityId: z.string(),
  /** The endpoint's label at sync time, so a note needs no entity lookup. */
  entityLabel: z.string(),
  /** The endpoint's ID field: the field whose values repeated. */
  idField: z.string(),
  /** Rows that shared an ID with an earlier row in this sync, per extra row. */
  repeated: z.number().int().positive(),
  /** Object rows this endpoint handed to the writer this sync. */
  fetched: z.number().int().positive(),
});
export type RepeatedSourceIds = z.infer<typeof RepeatedSourceIdsSchema>;

export const ConnectorSyncResultSchema = z.object({
  recordCounts: z.object({
    created: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    deleted: z.number().int().nonnegative(),
    /**
     * #1308: rows whose ID repeated an earlier row in this sync, per extra
     * row, so the buckets add up to the rows fetched. Absent on results
     * stored before #1308 and from adapters that don't report it.
     */
    repeated: z.number().int().nonnegative().optional(),
  }),
  /**
   * #316: geometry audit outcome. Omitted when the sync touched no geometry
   * columns. Declared here as of #460 — it has been returned and persisted
   * since #316 without appearing in this schema.
   */
  geometry: z
    .object({
      repaired: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
      rejectedSample: z.array(z.string()),
    })
    .optional(),
  /**
   * #441/#456: the records landed but the run's reap stopped partway
   * (#1470): some records the source no longer has stay until the next
   * run's reap. Status reflects the data written; this reflects the reap.
   * Same drift as `geometry` — returned and persisted since #441, declared
   * as of #460.
   */
  mirrorDegraded: z.literal(true).optional(),
  /**
   * #805: strings (cells, keys or values) whose U+0000 was stripped on ingest,
   * since no Postgres text or jsonb value can store one. Absent when none.
   */
  nulStrippedValues: z.number().int().positive().optional(),
  /**
   * #460: this pass did no work because another live session held the
   * instance's sync lock. Not a failure — nothing went wrong, there was simply
   * nothing for this pass to do.
   */
  superseded: z.literal(true).optional(),
  /**
   * Best-effort id of the job that held the lock. Absent when no
   * distinguishable holder could be identified; never guessed.
   */
  supersededBy: z.string().optional(),
  /**
   * #1009: regions this run read blank (they run past their sheet's last row
   * or column) or skipped (their sheet is gone), in plan order, capped at
   * REPLAY_WARNINGS_MAX. Absent on a clean run. Advisory: nothing halted.
   */
  replayWarnings: z
    .array(ReplayWarningSchema)
    .max(REPLAY_WARNINGS_MAX)
    .optional(),
  /** #1009: how many more warnings there were past the cap. Absent when none. */
  replayWarningsOmitted: z.number().int().positive().optional(),
  /**
   * #1164: endpoints that stopped at a user-set page or record limit with
   * more upstream. A successful outcome; those endpoints skipped their
   * watermark reap. Absent on a run that reached every endpoint's end.
   */
  truncated: z.array(SyncTruncationSchema).min(1).optional(),
  /**
   * #1308: endpoints whose ID field repeated within this sync. Absent when
   * none.
   */
  repeatedSourceIds: z.array(RepeatedSourceIdsSchema).min(1).optional(),
});
export type ConnectorSyncResult = z.infer<typeof ConnectorSyncResultSchema>;

/**
 * file_upload_parse — drives the streaming parse of one or more uploads
 * into the chunked workbook cache. The HTTP route mints `uploadSessionId`
 * + the job, returns 202 immediately, and the worker streams every
 * upload from S3 via the chunked-cache adapters. On completion the
 * worker publishes the same preview payload the synchronous endpoint
 * used to return inline (`FileUploadParseJobResult` in
 * `contracts/file-uploads.contract.ts`); the frontend awaits it via
 * the existing `/api/sse/jobs/:id/events` stream.
 */
export const FileUploadParseMetadataSchema = z.object({
  organizationId: z.string(),
  uploadSessionId: z.string(),
  uploadIds: z.array(z.string()).min(1),
});
export type FileUploadParseMetadata = z.infer<
  typeof FileUploadParseMetadataSchema
>;

/**
 * The processor's typed return value. Mirrors the shape that the legacy
 * synchronous parse route used to return inline; the contracts package
 * carries the preview-sheet schema, so the result schema here is left
 * permissive and validated at the contract boundary.
 */
export const FileUploadParseResultSchema = z.object({
  uploadSessionId: z.string(),
  sheets: z.array(z.unknown()),
  sliced: z.boolean().optional(),
});
export type FileUploadParseResult = z.infer<typeof FileUploadParseResultSchema>;

/**
 * layout_plan_commit — runs the layout-plan commit pipeline (replay +
 * drift gate + entity_records writes) off the request thread. Both
 * HTTP commit endpoints (`POST /api/layout-plans/commit` for draft
 * commit, `POST /api/connector-instances/:id/layout-plan/:planId/commit`
 * for recommit) enqueue this job and return 202 with `{ jobId, … }`;
 * the frontend awaits the terminal payload via
 * `/api/sse/jobs/:id/events`.
 *
 * Metadata is a discriminated union keyed by `kind`:
 *   - `draft`    — route mints fresh `connectorInstanceId` + `planId`;
 *                  the worker creates the instance row (when not
 *                  `isExistingInstance`) and the plan row inside the
 *                  same write path that produces the records, so a
 *                  failure leaves no orphan rows.
 *   - `recommit` — instance + plan already exist; worker only writes
 *                  records.
 *
 * `plan` is left as `z.unknown()` here to avoid importing
 * `LayoutPlanSchema` from `contracts/` (which would close a model →
 * contract → model cycle); the route validates it against
 * `LayoutPlanSchema` before enqueueing.
 *
 * `workbookSource` references the chunked workbook cache by either
 * upload-session id (file-upload pipeline) or connector-instance id
 * (gsheets / microsoft-excel oauth pipelines). The full workbook is
 * never serialized into job metadata — it lives in Redis via
 * `WorkbookCacheService`.
 */
export const LayoutPlanCommitWorkbookSourceSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("uploadSession"),
      uploadSessionId: z.string().min(1),
    }),
    z.object({
      kind: z.literal("connectorInstance"),
      connectorInstanceId: z.string().min(1),
    }),
  ]
);
export type LayoutPlanCommitWorkbookSource = z.infer<
  typeof LayoutPlanCommitWorkbookSourceSchema
>;

export const LayoutPlanCommitMetadataSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("draft"),
    organizationId: z.string().min(1),
    userId: z.string().min(1),
    connectorInstanceId: z.string().min(1),
    planId: z.string().min(1),
    connectorDefinitionId: z.string().min(1),
    name: z.string().min(1),
    isExistingInstance: z.boolean(),
    plan: z.unknown(),
    workbookSource: LayoutPlanCommitWorkbookSourceSchema,
    /** #1480: the new entities' labels, by key, from the commit request. */
    entityLabels: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    kind: z.literal("recommit"),
    organizationId: z.string().min(1),
    userId: z.string().min(1),
    connectorInstanceId: z.string().min(1),
    planId: z.string().min(1),
    workbookSource: LayoutPlanCommitWorkbookSourceSchema,
    /** #1480: the new entities' labels, by key, from the recommit request. */
    entityLabels: z.record(z.string(), z.string()).optional(),
  }),
]);
export type LayoutPlanCommitMetadata = z.infer<
  typeof LayoutPlanCommitMetadataSchema
>;

/**
 * Terminal payload published by the layout-plan-commit processor.
 * Carries everything either commit endpoint used to return inline so
 * the frontend can finish the workflow once the SSE `update` event
 * lands.
 */
export const LayoutPlanCommitJobResultSchema = z.object({
  connectorInstanceId: z.string().min(1),
  planId: z.string().min(1),
  connectorEntityIds: z.array(z.string().min(1)),
  recordCounts: z.object({
    created: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    invalid: z.number().int().nonnegative(),
  }),
  /**
   * #805: strings (cells, keys or values) whose U+0000 was stripped on ingest,
   * since no Postgres text or jsonb value can store one. Absent when none.
   */
  nulStrippedValues: z.number().int().positive().optional(),
  /**
   * #1470: the records landed, but removing those the plan no longer claims
   * stopped partway; the rest are removed by the next commit or sync.
   * Absent when the removal finished.
   */
  mirrorDegraded: z.literal(true).optional(),
});
export type LayoutPlanCommitJobResult = z.infer<
  typeof LayoutPlanCommitJobResultSchema
>;

/**
 * bulk_transform (#85, #99) — agent-driven bulk write that runs a
 * per-record transformation in batches. Two expression kinds: `sql`
 * (declarative SELECT projection per row) and `tool` (per-record
 * dispatch through a bulkDispatch-able tool).
 *
 * Each job carries `writes: BulkTransformWrite[]` — an explicit mapping
 * from per-record computed values to wide-table columns. A single job
 * can land values into N columns across K target entities. The agent
 * supplies how each value binds via `valueFrom` (five kinds; see below).
 *
 * Locks the union of `writes[].targetConnectorEntityId` (denormalized
 * into `metadata.targetConnectorEntityIds`) while non-terminal (see
 * CLAUDE.md → "Async Job State & Data Locking").
 */

/**
 * `valueFrom` discriminates how each `BulkTransformWrite` resolves its
 * per-record value:
 *
 * - `tool_result` — the entire tool output (whatever its schema yields,
 *   primitive/object/array). For SQL-kind jobs this kind is rejected at
 *   pre-flight (there is no tool result to read).
 * - `tool_path` — a Lodash-style path into the tool output: `a.b[0].c`.
 *   Empty path resolves to the whole result. SQL-kind jobs reject.
 * - `sql_alias` — read the named alias from the SQL projection. Tool-kind
 *   jobs reject (there's no SQL projection).
 * - `source_column` — passthrough the named wide-column from the source
 *   row (always the source row; never a SQL-projected value).
 * - `constant` — the agent supplies a literal value.
 */
export const BulkTransformValueFromSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool_result") }),
  z.object({
    kind: z.literal("tool_path"),
    /** Lodash-style path: `a.b[0].c`. Empty string resolves to the
     *  whole tool result — useful for primitive-typed outputs. */
    path: z.string(),
  }),
  z.object({
    kind: z.literal("sql_alias"),
    /** Alias declared in the SQL-kind `expression.value` projection. */
    alias: z.string(),
  }),
  z.object({
    kind: z.literal("source_column"),
    /** Wide-column name on the SOURCE entity. */
    column: z.string(),
  }),
  z.object({
    kind: z.literal("constant"),
    /** Any JSON-serializable value the agent picks. Pre-flight validates
     *  it casts to the target column's pgType. */
    value: z.unknown(),
  }),
]);
export type BulkTransformValueFrom = z.infer<
  typeof BulkTransformValueFromSchema
>;

export const BulkTransformWriteSchema = z.object({
  /** Target entity to write into. The aggregate set is locked while the
   *  job runs; pre-flight rejects unknown columns. */
  targetConnectorEntityId: z.string(),
  /** Wide-column name on the target entity. */
  column: z.string(),
  valueFrom: BulkTransformValueFromSchema,
});
export type BulkTransformWrite = z.infer<typeof BulkTransformWriteSchema>;

export const BulkTransformExpressionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sql"),
    /** SELECT projection with `AS aliases`; each write of `kind:
     *  "sql_alias"` references one of those aliases. */
    value: z.string(),
    writes: z.array(BulkTransformWriteSchema).min(1),
  }),
  z.object({
    kind: z.literal("tool"),
    /** Tool name; must be a registered bulkDispatch-able tool. */
    ref: z.string(),
    args: z.record(z.string(), z.unknown()).optional(),
    writes: z.array(BulkTransformWriteSchema).min(1),
  }),
]);

export const BulkTransformMetadataSchema = z.object({
  /** Source entity to scan; locked during the job (`JOB_LOCK_SCOPES`). */
  sourceConnectorEntityId: z.string(),
  /** Denormalized union of `writes[].targetConnectorEntityId`, sorted.
   *  This is what the lock query matches against (`?|` array overlap). */
  targetConnectorEntityIds: z.array(z.string()).min(1),
  expression: BulkTransformExpressionSchema,
  /** Matches source rows to another target's records by `source_id`;
   *  absent when every write targets the source (#1418). */
  keyField: z.string().optional(),
  /** #1441: targets filled by one of their own columns instead of by
   *  `source_id`: never inserts. `pgType` is the column's wide type, resolved
   *  at pre-flight; the match tables are named by each entry's index. */
  matchBy: z
    .array(
      z.object({
        targetConnectorEntityId: z.string(),
        column: z.string(),
        pgType: z.enum(["text", "numeric"]),
      })
    )
    .min(1)
    .optional(),
  batchSize: z
    .number()
    .int()
    .positive()
    .max(10_000)
    .default(DEFAULT_BULK_BATCH),
  /** Required when the dispatched tool declared `costHint: "expensive"`. */
  acknowledgeCost: z.boolean().optional(),
  /** Optional source-side WHERE fragment (#85 Phase 4 retry-failed-only).
   *  Injected into the cursor's WHERE clause. The fragment is validated
   *  via EXPLAIN at the tool's pre-flight; runtime SQL injection is
   *  bounded by the org-scope guard the processor applies. */
  sourceFilter: z
    .object({
      whereSqlFragment: z.string(),
    })
    .optional(),
});
export type BulkTransformMetadata = z.infer<typeof BulkTransformMetadataSchema>;

export const BulkTransformResultSchema = z.object({
  // Shared batch accounting (#410) — `recordsProcessed`, `recordsFailed`,
  // `recordsSucceeded?`, `partialFailuresOmitted?`. Here `recordsProcessed`
  // counts rows *committed* to a target's wide table (failures excluded),
  // which is NOT what `bulk_geocode` means by it; see the field's own note.
  ...BatchOutcomeFieldsSchema.shape,
  durationMs: z.number().int().nonnegative(),
  partialFailures: z
    .array(
      z.object({
        sourceKey: z.string(),
        /** Present for per-write failures (a single target's UPSERT
         *  threw for one record); absent for tool-dispatch failures
         *  (the tool itself threw for the record). */
        targetConnectorEntityId: z.string().optional(),
        column: z.string().optional(),
        /** #1441: the source record's id, for a failure about its key
         *  (missing, or not a number). Once the user fixes the key, a
         *  retry scopes by this id, since the old key no longer matches. */
        sourceRecordId: z.string().optional(),
        /** Per-record error envelope; reuses the universal shape so
         *  the agent and UI consume the same payload. */
        error: ApiErrorSchema,
      })
    )
    .optional(),
  /** Defence-in-depth: wide-columns that were dropped per target
   *  because they disappeared between pre-flight and execution.
   *  Pre-flight rejects unknown columns, so this should only fire
   *  if a schema mutation races a running job. */
  droppedByTarget: z
    .array(
      z.object({
        targetConnectorEntityId: z.string(),
        droppedColumns: z.array(z.string()),
      })
    )
    .optional(),
  /** Aggregate count of records that experienced at least one dropped
   *  write across any target. */
  droppedRecords: z.number().int().nonnegative().optional(),
  /** #1422: per target, how its records were matched and how many were
   *  filled or added. Names every target, a failed one at zero (#1489);
   *  absent when no target was written. */
  writesByTarget: z
    .array(
      z.object({
        targetConnectorEntityId: z.string(),
        /** The entity's label when the job ended. */
        targetLabel: z.string(),
        /** "record": the source entity, filled by record id. "key": another
         *  entity, matched by `source_id` against `keyField`. "column"
         *  (#1441): another entity, filled by one of its columns; never adds. */
        matchedBy: z.enum(["record", "key", "column"]),
        recordsFilled: z.number().int().nonnegative(),
        recordsAdded: z.number().int().nonnegative(),
        /** #1441, "column" only: the field key of the column matched on. */
        matchColumn: z.string().optional(),
        /** #1441, "column" only: distinct keys that matched no record. */
        keysUnmatched: z.number().int().nonnegative().optional(),
        /** #1441, "column" only: the first ten of those keys, in order. */
        sampleUnmatchedKeys: z.array(z.string()).max(10).optional(),
      })
    )
    .optional(),
  /** #1418: source records whose write was skipped because the record was
   *  deleted after the page read. Absent when none. */
  recordsSkipped: z.number().int().positive().optional(),
  /** #1417: how long a whole-source transform's compute phase took. Absent
   *  on the paged path. */
  computeMs: z.number().int().nonnegative().optional(),
  /** #805: strings whose U+0000 was stripped from tool results before they
   *  were written (a custom webhook's output can carry one). Absent when none. */
  nulStrippedValues: z.number().int().positive().optional(),
  /** Count of `partialFailures` entries that were elided from the
   *  array to keep the result row bounded. The processor caps the
   *  array at a fixed size (see `MAX_PARTIAL_FAILURES`); when a
   *  pathological run produces more, the head is kept and the tail
   *  is summarized as a count here. `recordsFailed` always carries
   *  the true total. (Declared by `BatchOutcomeFieldsSchema` above.) */
});
export type BulkTransformResult = z.infer<typeof BulkTransformResultSchema>;
/** #1422: one target's filled and added counts. */
export type BulkTransformTargetWrites = NonNullable<
  BulkTransformResult["writesByTarget"]
>[number];

/**
 * Bulk-column geocode job (#315) — geocode every address in one entity column,
 * writing GeoJSON Points into a geometry-role target column on the SAME entity.
 * The entity is locked while the job is non-terminal (mutations 409); the
 * processor bills on success, once per job.
 */
export const BulkGeocodeMetadataSchema = z.object({
  /** The entity whose column is geocoded (source read + geometry write). */
  connectorEntityId: z.string(),
  /** Address column read (the geocode input). */
  sourceColumnKey: z.string(),
  /** Geometry-role column the GeoJSON Points are written to. */
  targetColumnKey: z.string(),
  /** Denormalized lock array (= `[connectorEntityId]`) — the field the lock
   *  query matches by JSONB array-overlap, mirroring `bulk_transform`. */
  targetConnectorEntityIds: z.array(z.string()).min(1),
  /** Portal that dispatched the job — locks the chat input + scopes the ack. */
  portalId: z.string(),
  /** Row count at dispatch, for the progress block's ETA. */
  expectedRecords: z.number().int().nonnegative(),
  /** Required because the tool is `costHint: "expensive"` (server-enforced ack). */
  acknowledgeCost: z.boolean().optional(),
});
export type BulkGeocodeMetadata = z.infer<typeof BulkGeocodeMetadataSchema>;

export const BulkGeocodeResultSchema = z.object({
  // Shared batch accounting (#410) — `recordsProcessed`, `recordsFailed`,
  // `recordsSucceeded?`, `partialFailuresOmitted?`. Here `recordsProcessed`
  // counts rows *attempted* (`geocoded + cached + failed`) and drives the
  // progress widget's "X / expected" count on a post-completion snapshot —
  // which is NOT what `bulk_transform` means by it; see the field's own note.
  // `recordsSucceeded` is `geocoded + cached`.
  ...BatchOutcomeFieldsSchema.shape,
  /** Addresses resolved via a live provider call (the billable count). */
  geocoded: z.number().int().nonnegative(),
  /** Addresses served from the global cache — 0 units. */
  cached: z.number().int().nonnegative(),
  /** Addresses that could not be resolved. */
  failed: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  /** Per-row failures so the affected rows stay identifiable
   *  (`BULK_JOB_PARTIAL_FAILURE`); the head is kept, the tail summarized. */
  partialFailures: z
    .array(z.object({ sourceKey: z.string(), error: ApiErrorSchema }))
    .optional(),
});
export type BulkGeocodeResult = z.infer<typeof BulkGeocodeResultSchema>;

/**
 * sql_query (#130 child E1) — the JOB-tier mode of `sql_query`. The runtime
 * escalates a long/expensive read here:
 * it runs the validated portal SQL off the request thread at
 * `SQL_QUERY_JOB_TIMEOUT_MS` and stages the result as a handle, returning the
 * handle envelope so the awaiting tool hands it back like any `sql_query`
 * result. This rehomes `bulk_aggregate`'s 120s off-thread scan as the read
 * operation's job mode.
 *
 * Locks: NONE — read-only scan (reads don't lock), so no `JOB_LOCK_KEYS` entry.
 */
export const SqlQueryJobMetadataSchema = z.object({
  /** The validated portal SQL to run off-thread. */
  sql: z.string(),
  stationId: z.string(),
  organizationId: z.string(),
  /** #599: the enqueuing user — the off-thread scan is per-user view-scoped. */
  userId: z.string(),
});
export type SqlQueryJobMetadata = z.infer<typeof SqlQueryJobMetadataSchema>;

/** The staged handle envelope (same shape `sql_query` returns synchronously). */
export const SqlQueryJobResultSchema = QueryHandleEnvelopeSchema;
export type SqlQueryJobResult = z.infer<typeof SqlQueryJobResultSchema>;

/**
 * dissolve_precompute — off-request dissolve of a pinned map's polygon
 * choropleth (#472). Runs the pin's durable `pipeline` once, then dissolves the
 * result per (colorBy value, zoom band) and stores the geometry keyed by the
 * pin, so low-zoom tiles serve real polygons without re-running the pipeline.
 *
 * Locks: `portalResultId` (a session-scoped advisory lock, NOT the job-row
 * entity lock) so two refreshes of one pin cannot race. Enqueued at pin create
 * and on every pin refresh; recompute replaces the pin's rows transactionally.
 */
export const DissolvePrecomputeMetadataSchema = z
  .object({
    organizationId: z.string(),
    /** #643: the user whose curated-view scope this dissolve is computed for.
     *  The processor resolves this user's session views so the coverage is
     *  keyed by their `scopeHash` (the eager pass uses the pin/block creator;
     *  a lazy fill uses the viewer who missed). The cache write itself is
     *  attributed to the system actor. */
    userId: z.string(),
    /** Pin owner (#472). Exactly one owner is set (pin XOR message block, #542). */
    portalResultId: z.string().optional(),
    /** Message-block owner (#542): the message + which block within it. */
    messageId: z.string().optional(),
    blockIndex: z.number().int().nonnegative().optional(),
  })
  .refine(
    (m) =>
      (m.portalResultId != null) !==
      (m.messageId != null && m.blockIndex != null),
    { message: "exactly one owner required (portalResultId XOR message block)" }
  );
export type DissolvePrecomputeMetadata = z.infer<
  typeof DissolvePrecomputeMetadataSchema
>;

export const DissolvePrecomputeResultSchema = z.object({
  /** The colorBy column dissolved, or null when there was nothing to dissolve. */
  columnName: z.string().nullable(),
  valuesDissolved: z.number().int().nonnegative(),
  rowsWritten: z.number().int().nonnegative(),
  /** Why no dissolve ran (absent ⇒ it ran). `non-polygon`: the pin has no
   *  polygon layer. `superseded`: another pass held the advisory lock. (#532
   *  retired `over-cardinality`/`no-colorby` — the area-ranked store has no
   *  cardinality limit and treats a no-colorBy layer as a first-class flavor.) */
  skipped: z.enum(["non-polygon", "superseded"]).optional(),
  /** A band failed but others were written — non-fatal (mirror of the sync
   *  result's `mirrorDegraded`). */
  degraded: z.literal(true).optional(),
});
export type DissolvePrecomputeResult = z.infer<
  typeof DissolvePrecomputeResultSchema
>;

/**
 * bulk_action (#1304) — one registered bulk action applied to a selection in
 * keyset batches, each re-authorized and committed on its own. A row its
 * single-row action would refuse is skipped with that action's code.
 *
 * LOCKS: an `entity_record` target locks its entity (enqueued exclusively);
 * member and invitation targets lock nothing (each row takes the seat lock
 * its single-row method takes).
 *
 * `fenceCreatedAt` bounds a filter selection to records created before the
 * job was enqueued. `portalId` is set when the agent started it.
 */
export const BulkActionMetadataSchema = z.object({
  actionId: BulkActionIdSchema,
  target: BulkTargetSchema,
  selection: BulkSelectionSchema,
  input: z.unknown(),
  organizationId: z.string(),
  userId: z.string(),
  portalId: z.string().nullable(),
  expectedRows: z.number().int().nonnegative(),
  fenceCreatedAt: z.number().int(),
});
export type BulkActionMetadata = z.infer<typeof BulkActionMetadataSchema>;

/**
 * The job's result, and its checkpoint while it runs (`complete: false`),
 * saved after every committed batch so a retry resumes exactly.
 *
 * `recordsProcessed` counts rows visited, `recordsSucceeded` rows changed,
 * `recordsSkipped` rows the single-row action would refuse, `recordsInvalid`
 * edited records saved invalid (as a single edit saves them). `recordsFailed`
 * stays 0: a batch that throws rolls back, and the job fails with the counts
 * of what was committed before it.
 */
export const BulkActionResultSchema = BatchOutcomeFieldsSchema.extend({
  recordsSkipped: z.number().int().nonnegative(),
  recordsInvalid: z.number().int().nonnegative(),
  skippedByReason: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
      count: z.number().int().nonnegative(),
      sampleIds: z.array(z.string()).max(50),
    })
  ),
  cursor: z.string().nullable(),
  complete: z.boolean(),
});
export type BulkActionResult = z.infer<typeof BulkActionResultSchema>;

// --- Type Map ---

/**
 * Maps each job type to its strongly-typed metadata and result shapes.
 *
 * When adding a new job type:
 * 1. Add the type string to `JobTypeEnum`
 * 2. Define `<Type>MetadataSchema` and `<Type>ResultSchema` above
 * 3. Add an entry here — TypeScript will error if `JOB_TYPE_SCHEMAS` is incomplete
 */
export interface JobTypeMap {
  system_check: { metadata: SystemCheckMetadata; result: SystemCheckResult };
  revalidation: { metadata: RevalidationMetadata; result: RevalidationResult };
  entity_record_clear: {
    metadata: EntityRecordClearMetadata;
    result: EntityRecordClearResult;
  };
  entity_data_delete: {
    metadata: EntityDataDeleteMetadata;
    result: EntityDataDeleteResult;
  };
  connector_sync: {
    metadata: ConnectorSyncMetadata;
    result: ConnectorSyncResult;
  };
  file_upload_parse: {
    metadata: FileUploadParseMetadata;
    result: FileUploadParseResult;
  };
  layout_plan_commit: {
    metadata: LayoutPlanCommitMetadata;
    result: LayoutPlanCommitJobResult;
  };
  bulk_transform: {
    metadata: BulkTransformMetadata;
    result: BulkTransformResult;
  };
  bulk_geocode: {
    metadata: BulkGeocodeMetadata;
    result: BulkGeocodeResult;
  };
  sql_query: {
    metadata: SqlQueryJobMetadata;
    result: SqlQueryJobResult;
  };
  dissolve_precompute: {
    metadata: DissolvePrecomputeMetadata;
    result: DissolvePrecomputeResult;
  };
  bulk_action: {
    metadata: BulkActionMetadata;
    result: BulkActionResult;
  };
}

/**
 * Runtime Zod schema registry — keyed by job type.
 * Used for validating metadata at the API boundary and processor results.
 */
export const JOB_TYPE_SCHEMAS: {
  [K in JobType]: {
    metadata: z.ZodType<JobTypeMap[K]["metadata"]>;
    result: z.ZodType<JobTypeMap[K]["result"]>;
  };
} = {
  system_check: {
    metadata: SystemCheckMetadataSchema,
    result: SystemCheckResultSchema,
  },
  revalidation: {
    metadata: RevalidationMetadataSchema,
    result: RevalidationResultSchema,
  },
  entity_record_clear: {
    metadata: EntityRecordClearMetadataSchema,
    result: EntityRecordClearResultSchema,
  },
  entity_data_delete: {
    metadata: EntityDataDeleteMetadataSchema,
    result: EntityDataDeleteResultSchema,
  },
  connector_sync: {
    metadata: ConnectorSyncMetadataSchema,
    result: ConnectorSyncResultSchema,
  },
  file_upload_parse: {
    metadata: FileUploadParseMetadataSchema,
    result: FileUploadParseResultSchema,
  },
  layout_plan_commit: {
    metadata: LayoutPlanCommitMetadataSchema,
    result: LayoutPlanCommitJobResultSchema,
  },
  bulk_transform: {
    metadata: BulkTransformMetadataSchema,
    result: BulkTransformResultSchema,
  },
  bulk_geocode: {
    metadata: BulkGeocodeMetadataSchema,
    result: BulkGeocodeResultSchema,
  },
  sql_query: {
    metadata: SqlQueryJobMetadataSchema,
    result: SqlQueryJobResultSchema,
  },
  dissolve_precompute: {
    metadata: DissolvePrecomputeMetadataSchema,
    result: DissolvePrecomputeResultSchema,
  },
  bulk_action: {
    metadata: BulkActionMetadataSchema,
    result: BulkActionResultSchema,
  },
};

// --- Portal chat lock (#121 child F, gate 4) ---

/**
 * Which `metadata` key a job type uses to lock a portal's chat input while
 * it runs (a bulk job reports into the portal that started it). Entity and
 * connector locks are `JOB_LOCK_SCOPES` (#769), not this.
 */
export interface JobLockKeys {
  portalId?: string;
}

export const JOB_LOCK_KEYS: Partial<Record<JobType, JobLockKeys>> = {
  bulk_transform: { portalId: "portalId" },
  bulk_geocode: { portalId: "portalId" },
  bulk_action: { portalId: "portalId" },
};

/** Job types that declare a lock under the given `JobLockKeys` field, with
 *  the metadata key each uses. Drives the lock queries' type filter + key. */
export function jobTypesLocking(
  field: keyof JobLockKeys
): Array<{ type: JobType; metadataKey: string }> {
  return (Object.entries(JOB_LOCK_KEYS) as Array<[JobType, JobLockKeys]>)
    .filter(([, keys]) => keys[field] != null)
    .map(([type, keys]) => ({ type, metadataKey: keys[field] as string }));
}

// --- Labels ---

/**
 * The name a user sees for each job type: in lock refusals ("Sync is running
 * on this connector"), lock alerts and disabled-action tooltips (#769).
 * Exhaustive, so a new job type fails type-check until it has a name.
 */
export const JOB_TYPE_LABELS: Record<JobType, string> = {
  system_check: "System check",
  revalidation: "Revalidation",
  entity_record_clear: "Delete records",
  entity_data_delete: "Delete entity data",
  connector_sync: "Sync",
  file_upload_parse: "File parse",
  layout_plan_commit: "Import",
  bulk_transform: "Bulk transform",
  bulk_geocode: "Geocoding",
  sql_query: "Query",
  dissolve_precompute: "Map precompute",
  bulk_action: "Bulk action",
};

// --- Queue classes and per-org caps (#1459) ---

/**
 * Which queue and worker a job type runs on. `bulk` work (agent-driven bulk
 * writes) runs on its own worker, so it can never fill the slots syncs,
 * imports and system jobs need; `pipeline` keeps the worker whose concurrency
 * bounds the XLSX/CSV parsers' memory. `sql_query` runs on `pipeline`: an
 * agent turn awaits it, and on the bulk worker one organization's long bulk
 * job would hold every organization's queries. Exhaustive, so a new job type
 * fails type-check until it's classed.
 */
type JobQueueClass = "bulk" | "pipeline";

export const JOB_QUEUE_CLASS: Record<JobType, JobQueueClass> = {
  bulk_transform: "bulk",
  bulk_geocode: "bulk",
  bulk_action: "bulk",
  sql_query: "pipeline",
  connector_sync: "pipeline",
  file_upload_parse: "pipeline",
  layout_plan_commit: "pipeline",
  entity_record_clear: "pipeline",
  revalidation: "pipeline",
  dissolve_precompute: "pipeline",
  entity_data_delete: "pipeline",
  system_check: "pipeline",
};

/**
 * The count a job type is capped under: an organization may have at most
 * its cap of `active` jobs per key, fleet-wide. A type's class, except
 * `sql_query`, which has its own key so an agent turn awaiting a query never
 * waits behind the organization's running sync or import.
 */
export type JobCapKey = "bulk" | "query" | "pipeline";

export const JOB_CAP_KEY: Record<JobType, JobCapKey> = {
  ...JOB_QUEUE_CLASS,
  sql_query: "query",
};

/**
 * Why a `pending` job hasn't started, when the worker knows: `org_limit` =
 * its organization already has its cap of running jobs under the same key.
 * A job no worker has picked up yet has no reason stored.
 */
export const JobWaitingReasonEnum = z.enum(["org_limit"]);

/**
 * Why a `pending` job hasn't started, or null for any other status (#1459):
 * `org_limit` while its organization runs its limit of jobs of its kind,
 * `capacity` while no worker has picked it up, `retrying` when it ran
 * before and waits for its next attempt. Read by the lock alerts, the Jobs
 * pages and the API's lock refusal alike, so they agree.
 */
export type JobWaitState = "org_limit" | "capacity" | "retrying";

interface JobWaitFields {
  status: string;
  startedAt: number | null;
  waitingReason?: string | null;
}

export function jobWaitState(job: JobWaitFields): JobWaitState | null {
  if (job.status !== "pending") return null;
  if (job.waitingReason === "org_limit") return "org_limit";
  return job.startedAt == null ? "capacity" : "retrying";
}

/** Whether a job is waiting to start: held back by its organization's
 *  limit, so it starts by itself when its turn comes (#1459). A job no worker
 *  has picked up isn't known to be waiting its turn: it may be stranded, so
 *  it reads as running, and the lock alert's stuck hint applies to it. */
export function isJobWaitingToStart(job: JobWaitFields): boolean {
  return jobWaitState(job) === "org_limit";
}

// --- Lock scopes (#769) ---

/**
 * What a running job makes read-only (CLAUDE.md §"Async Job State & Data
 * Locking"). A job locks scopes: one connector entity, or a whole connector
 * instance (all its entities). Every object that resolves into a locked scope
 * refuses writes: an entity's records, field mappings and the entity itself;
 * an instance and everything under it; a column definition through every
 * entity that maps it. Read-dependencies count: a bulk transform locks its
 * source as well as its targets, since an edit mid-run would make its output
 * inconsistent.
 *
 * Scopes are computed once, when the job row is created, and stored in
 * `jobs.lock_scopes` as `lockScopeKey` strings.
 */
export type LockScopeKind = "connectorEntity" | "connectorInstance";
export interface LockScope {
  kind: LockScopeKind;
  id: string;
}

/**
 * The kinds of object a write names for the lock check (#769): records and
 * field mappings by their entity; entities, connectors and column
 * definitions by their own id. The API's `LockTarget` is built on these.
 */
export const LockTargetKindSchema = z.enum([
  "record",
  "fieldMapping",
  "connectorEntity",
  "connectorInstance",
  "columnDefinition",
]);
export type LockTargetKind = z.infer<typeof LockTargetKindSchema>;

/** `entity:<id>` / `instance:<id>`: the stored and advisory-locked form. */
export function lockScopeKey(scope: LockScope): string {
  return `${scope.kind === "connectorEntity" ? "entity" : "instance"}:${scope.id}`;
}

type Metadata = Record<string, unknown>;
const str = (m: Metadata, key: string): string[] =>
  typeof m[key] === "string" && (m[key] as string).length > 0
    ? [m[key] as string]
    : [];
const strs = (m: Metadata, key: string): string[] =>
  Array.isArray(m[key])
    ? (m[key] as unknown[]).filter(
        (v): v is string => typeof v === "string" && v.length > 0
      )
    : [];
const instance = (ids: string[]): LockScope[] =>
  ids.map((id) => ({ kind: "connectorInstance", id }));
const entities = (ids: string[]): LockScope[] =>
  [...new Set(ids)].map((id) => ({ kind: "connectorEntity", id }));

/**
 * Exhaustive over `JobType`, so a new job type fails type-check until it says
 * what it locks (`[]` when it writes no entity data).
 */
export const JOB_LOCK_SCOPES: {
  [T in JobType]: (metadata: Metadata) => LockScope[];
} = {
  connector_sync: (m) => instance(str(m, "connectorInstanceId")),
  layout_plan_commit: (m) => instance(str(m, "connectorInstanceId")),
  entity_record_clear: (m) => instance(str(m, "connectorInstanceId")),
  revalidation: (m) => entities(str(m, "connectorEntityId")),
  bulk_geocode: (m) => entities(str(m, "connectorEntityId")),
  bulk_transform: (m) =>
    entities([
      ...strs(m, "targetConnectorEntityIds"),
      ...str(m, "sourceConnectorEntityId"),
    ]),
  file_upload_parse: () => [],
  sql_query: () => [],
  dissolve_precompute: () => [],
  system_check: () => [],
  // #802: its entities are soft-deleted before it's enqueued; nothing can
  // target them, and lock resolution skips deleted entities.
  entity_data_delete: () => [],
  bulk_action: (m) => {
    const t = m.target as { kind?: unknown; connectorEntityId?: unknown };
    return t?.kind === "entity_record" &&
      typeof t.connectorEntityId === "string"
      ? entities([t.connectorEntityId])
      : [];
  },
};

export function jobLockScopes(type: JobType, metadata: unknown): LockScope[] {
  const m =
    typeof metadata === "object" && metadata !== null
      ? (metadata as Metadata)
      : {};
  return JOB_LOCK_SCOPES[type](m);
}

// --- Schema ---

/**
 * Structured progress persisted per job (#458). `processed` is the cumulative
 * count of records the job has handled; `total` is the known denominator, or
 * `null` when it is genuinely unknown — surfaces must then render a count,
 * never a synthetic percent. The scalar `progress` integer remains the
 * coarse percent channel; when a total is known the transport derives it
 * from this detail (capped at 99 until an asserted terminal percent).
 */
export const JobProgressDetailSchema = z.object({
  processed: z.number().int().nonnegative(),
  total: z.number().int().positive().nullable(),
  /** #1417: a whole-source transform's phase. `computing`: one statement
   *  evaluates the projection over every source record, so nothing is
   *  processed yet and surfaces render an indeterminate bar; `writing`: the
   *  staged rows are written page by page. Absent for every other job. */
  phase: z.enum(["computing", "writing"]).optional(),
});
export type JobProgressDetail = z.infer<typeof JobProgressDetailSchema>;

export const JobSchema = CoreSchema.extend({
  organizationId: z.string(),
  type: JobTypeEnum,
  status: JobStatusEnum,
  progress: z.number(),
  // Structured progress (#458). No Zod default — mirrors `lostExecutions`:
  // the DB column is nullable, every selected row carries a concrete value,
  // and the one creation site (JobsService.create) sets it explicitly.
  progressDetail: JobProgressDetailSchema.nullable(),
  metadata: z.record(z.string(), z.unknown()),
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  // #1458: the structured details of the error that failed the job (e.g. the
  // files a parse refused). No Zod default, like `progressDetail`: the column
  // is nullable and the creation site sets it.
  errorDetails: z.record(z.string(), z.unknown()).nullable(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
  bullJobId: z.string().nullable(),
  attempts: z.number(),
  maxAttempts: z.number(),
  // Count of executions lost to process death and re-delivered by BullMQ
  // (#464). No Zod default — mirrors `attempts`: the DB column's default fills
  // inserts, and every selected row carries a concrete value.
  lostExecutions: z.number(),
  // The `lockScopeKey`s this job locks while non-terminal (#769), from
  // `jobLockScopes` at creation. No Zod default, like `lostExecutions`: the
  // creation site sets it, and the DB column defaults to '{}'.
  lockScopes: z.array(z.string()),
  // Why a `pending` job is waiting to start (#1459), written by the worker
  // when it defers the job and cleared when the job starts. No Zod default,
  // like `lostExecutions`: the creation site sets it explicitly.
  waitingReason: JobWaitingReasonEnum.nullable(),
});

export type Job = z.infer<typeof JobSchema>;

// --- Model Class ---

export class JobModel extends CoreModel<Job> {
  static readonly TERMINAL_STATUSES: readonly JobStatus[] =
    TERMINAL_JOB_STATUSES;

  static isTerminalStatus(status: JobStatus): boolean {
    return TERMINAL_JOB_STATUSES.includes(status);
  }

  get schema() {
    return JobSchema;
  }

  parse(): Job {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<Job> {
    return this.schema.safeParse(this._model);
  }
}

// --- Factory ---

export class JobModelFactory extends ModelFactory<Job, JobModel> {
  create(createdBy: string): JobModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    const jobModel = new JobModel(baseModel.toJSON());
    return jobModel;
  }
}
