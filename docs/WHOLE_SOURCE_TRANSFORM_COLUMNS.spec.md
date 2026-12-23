# Whole-source window and aggregate columns in a transform — Spec

**Issue:** [EnterpriseBT/portal-ai#1417](https://github.com/EnterpriseBT/portal-ai/issues/1417) · **Discovery:** `docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.discovery.md` · **PR:** #1424

A `transform_entity_records` SQL projection that uses a window function (`EMA(…) OVER (ORDER BY …)`, `SUM(…) OVER (PARTITION BY …)`, `RANK() OVER …`) runs in two phases. First it is evaluated **once over the whole filtered source** into a per-job unlogged staging table. Then the existing batched writer pages through the staged rows. A projection with no window function keeps today's single-phase path, byte for byte.

## Key decisions (flag for review)

1. **Staging (D1):** an unlogged table per job, `bulk_transform_staging."bt_<jobId hex>"`, in a schema created by migration. It is dropped in three places: the processor's `finally`, the stranded-job reaper, and an hourly maintenance sweep.
2. **Time limit (D2):** `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS = 600_000`, the compute statement's `statement_timeout`, the same for every tier. A timeout fails the job with an `UnrecoverableError` naming the limit; nothing is written and nothing is charged.
3. **Cancel (D3):** the compute statement runs on a reserved connection. A 1 s watchdog reads the job row and cancels the backend with `pg_cancel_backend` once the row is `cancelled`. The terminal transition for `bulk_transform` becomes the guarded `transitionIfNonTerminal`, so a cancel is never overwritten.
4. **Mixed projections (D4):** one windowed call makes the **whole** projection two-phase.
5. **Progress (D5):** `JobProgressDetailSchema` gains an optional `phase: "computing" | "writing"`. The compute phase persists `{phase: "computing", processed: 0, total: N}`. The portal block and the Jobs view render "Computing over N source records" as an indeterminate bar.
6. **What's allowed (refines discovery rec 8):** for a projection (`target`), only **windowed** calls are lifted. A bare aggregate with no `OVER` (`SUM(c_amount) AS total`) is still refused, now with `details.reason: "aggregate_without_over"` and a message saying to add `OVER (PARTITION BY …)` or `OVER ()`. Postgres would reject it anyway ("must appear in the GROUP BY clause"), only less clearly. The `where` fragment still refuses every row-set function (`row_set_function`).
7. **Retry (Q1):** a retry recomputes into a fresh table (`DROP TABLE IF EXISTS` first). Nothing resumes from staging.
8. **Dedupe (Q2):** the window is computed over every filtered row. Only then, when `dedupeByKey` (every write targets another entity), the staged table keeps the last row per key: the greatest `entity_record_id`, the same rule `runBatch` applies per page. So each value matches what `sql_query` gives for the row that survives.
9. **Snapshot (Q3):** the compute phase reads the source as it was when the statement started, including for a transform onto its own entity. The paged path, by contrast, sees its own earlier writes. The tool description says a windowed value is computed from the source as the job found it.
10. **Unchanged:** charging (flat, on success), permissions, `JOB_LOCK_SCOPES` (targets + source), the tool's input schema, the tool-kind path, the writers (`updateInPlace` / `upsertSuccesses`, #1418).

## Scope

### In scope
- Projection parsing that separates windowed (two-phase) from one-row projections; a clearer refusal for a bare aggregate.
- The staging schema (migration), compute statement, staged paging, dedupe and drop in `BulkTransformService`.
- The processor's two-phase path: timeout, watchdog, `finally` drop, `computeMs` on the result, the `phase` progress.
- The guarded terminal transition for `bulk_transform`; the reaper's staging drop; the maintenance sweep.
- Web: the progress block's computing state (from `update` / `snapshot` progress); the Jobs view's label.
- Docs and copy: the tool's `expression.value` and its core mirror, troubleshooting (the "won't fill a column with a running total" entry is rewritten), `EXPRESSION_VOCABULARY.md`, release note.
- A bulk-transform case in `bench:platform-aggregates`, with results recorded in this spec.

### Out of scope
- Approximate percentiles and compiled aggregates; aggregates that collapse rows into a new entity.
- Persisting the paged path's cursor for resume.
- Inserted-vs-updated counts on writes to another entity (#1422). Whichever ticket lands second carries them through the staged path.
- Windowed **tool-kind** transforms. A tool runs once per row.

## Surface

### `apps/api/src/services/portal-sql-parse.util.ts`

```ts
/** #1417: `details.reason` for an aggregate with no OVER in a projection. */
export const AGGREGATE_WITHOUT_OVER = "aggregate_without_over";

export interface ParsedTransformProjection {
  parsed: ParsedPortalSql;
  /** True when any call is windowed: the projection runs over the whole source. */
  wholeSource: boolean;
}

/**
 * #1417: a transform projection. It runs the same scalar and allowlist checks
 * as `parsePortalSqlExpression(…, "target")`, but a windowed call is allowed and
 * marks the projection whole-source. A call with aggregate syntax or an
 * aggregate's name and no OVER throws PORTAL_SQL_FORBIDDEN
 * { reason: AGGREGATE_WITHOUT_OVER, function }:
 * "<fn>() computes over many rows. Add OVER (PARTITION BY …) to compute it per
 * group of records, or OVER () over every source record."
 */
export function parseTransformProjection(fragment: string): ParsedTransformProjection;
```

`parsePortalSqlExpression(fragment, "target" | "where")` is unchanged. It still calls `assertOneRowAtATime`, so `runBatch`'s run-time re-check still refuses a windowed projection on the paged path. A whole-source job never reaches `runBatch`.

### `apps/api/src/utils/platform-sql-scope.util.ts`

```ts
/** #1417: the scope's statements, for a caller holding a reserved postgres.js
 *  connection rather than a drizzle transaction. Same text, same order. */
export function platformScopeStatements(organizationId: string): string[];
```

`applyPlatformSqlScope` runs these statements, so its behaviour is unchanged.

### `packages/core/src/constants/large-data-ops.constants.ts`

```ts
/** #1417: statement_timeout for a whole-source transform's compute phase,
 *  every tier. */
export const BULK_TRANSFORM_COMPUTE_TIMEOUT_MS = 600_000;
/** #1417: how often the compute watchdog reads the job row for a cancel. */
export const BULK_TRANSFORM_CANCEL_POLL_MS = 1_000;
```

### `apps/api/src/services/bulk-transform.service.ts`

```ts
export const BULK_TRANSFORM_STAGING_SCHEMA = "bulk_transform_staging";
/** `bt_` + the job id's 32 hex digits (dashes removed): 35 chars. */
export function stagingTableName(jobId: string): string;

export interface ComputeStagingOptions {
  jobId: string;
  sourceConnectorEntityId: string;
  organizationId: string;
  expression: string;          // the projection, as stored on the job
  keyField?: string;
  dedupeByKey: boolean;
  whereSqlFragment?: string;
  /** Called with the backend pid before the statement starts (watchdog hook). */
  onBackendPid?: (pid: number) => void;
}

static async computeStaging(opts: ComputeStagingOptions): Promise<{ stagedRows: number; computeMs: number }>;
static async readStagedPage(opts: { jobId: string; afterEntityRecordId?: string; batchSize: number }):
  Promise<{ rows: Array<Record<string, unknown>>; lastEntityRecordId?: string }>;
static async dropStaging(jobId: string): Promise<void>;   // DROP TABLE IF EXISTS, never throws (logs)
```

`computeStaging`, on one reserved connection (`reserveConnection()`, always released in `finally`):

1. `SELECT pg_backend_pid()`, then call `onBackendPid`.
2. `BEGIN`, `SET LOCAL statement_timeout = <BULK_TRANSFORM_COMPUTE_TIMEOUT_MS>`, then `platformScopeStatements(org)`.
3. `DROP TABLE IF EXISTS <staging>` (retry recomputes).
4. The compute SELECT, built like `runBatch`'s and gated the same way (`parseTransformProjection`, `assertTransformSql`, `assertFramingAliasesOnce`):
   ```sql
   SELECT <key>::text AS "__src_key", row_to_json(src.*) AS "__source_row",
          src."entity_record_id" AS "__cursor", <fenced projection>
   FROM <source wide table> src <sourceWhere(scope)>
   ```
   `<key>` is `keyField`, or `"entity_record_id"` when there is none. `sourceWhere` is the shared org filter plus the job's `sourceFilter`. It is wrapped as `CREATE UNLOGGED TABLE <staging> AS <select>`, one statement over one snapshot.
5. When `dedupeByKey`, run `DELETE FROM <staging> s USING <staging> t WHERE s."__src_key" = t."__src_key" AND s."__cursor" < t."__cursor"`. This is server-built SQL with no agent text.
6. `ALTER TABLE <staging> ADD PRIMARY KEY ("__cursor")`, drop the period view, `COMMIT`, then count the rows.

A failure rolls back, so no table is left behind. A `57014` while the watchdog has fired is rethrown as `BulkTransformCancelledError`. Any other `57014` becomes an `UnrecoverableError`: "The computation ran longer than its 10-minute limit, so nothing was written. Narrow the source with a filter, or simplify the expression."

`readStagedPage` reads `SELECT * FROM <staging> WHERE "__cursor" > $after ORDER BY "__cursor" LIMIT n`. It returns rows with the same framing keys `runBatch` returns (`__src_key`, `__source_row`, `__cursor`, aliases), so `fanOutBatch` is unchanged.

`explainExpression` switches to `parseTransformProjection`. `EXPLAIN SELECT … OVER (…) … LIMIT 1` plans a window fine.

### `apps/api/src/queues/processors/bulk-transform.processor.ts`

- The SQL branch picks its path with `parseTransformProjection(expression.value).wholeSource`.
- New `runWholeSourceLoop(bullJob, opts)`, with the same `opts` as `runSqlBatchLoop`:
  1. `countSourceRows`. Zero rows returns as today.
  2. `JobEventsService.updateProgress(jobId, { processed: 0, total: N, phase: "computing" })`.
  3. Start the watchdog (`setInterval(BULK_TRANSFORM_CANCEL_POLL_MS)`). It reads `jobs.status`, and on `cancelled` runs `pg_cancel_backend(pid)` on a pooled connection and sets `fired`. It is always cleared.
  4. Run `computeStaging`.
  5. Page through `readStagedPage`, then `fanOutBatch`, then the `batch` SSE event, with the same cancel check and accumulators as `runSqlBatchLoop`. Writing-phase progress goes through `updateProgress({ processed, total: stagedRows, phase: "writing" })` once per page.
  6. `finalize({ …, computeMs })`.
- `try/finally` always calls `dropStaging(jobId)`.
- `BulkTransformCancelledError` returns the partial result (nothing written) without charging. The guarded transition keeps `cancelled`.

### `apps/api/src/queues/jobs.worker.ts`

`terminalTransition` returns the guarded `transitionIfNonTerminal` for `bulk_transform` as well as `bulk_action`. It already applies to both the success write and the terminal failure write.

### `apps/api/src/services/job-reconciliation.service.ts`

After a successful reap of a `bulk_transform` row, call `BulkTransformService.dropStaging(job.id)`. Best-effort, logged.

### Maintenance sweep

- New `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts` (`BULK_TRANSFORM_STAGING_SWEEP_JOB`, hourly at `15 * * * *`, registered in `maintenance.queue.ts` / `maintenance.worker.ts`).
- It lists `bt_%` tables in the staging schema and drops each one whose job row is terminal or missing. It returns `{ scanned, dropped }`.

### `packages/core/src/models/job.model.ts`

```ts
export const JobProgressDetailSchema = z.object({
  processed: z.number().int().nonnegative(),
  total: z.number().int().positive().nullable(),
  /** #1417: a whole-source transform's phase. Absent for every other job. */
  phase: z.enum(["computing", "writing"]).optional(),
});
// BulkTransformResultSchema gains:
/** #1417: the compute phase's duration; absent on the paged path. */
computeMs: z.number().int().nonnegative().optional(),
```

`SyncProgressUpdate` (`apps/api/src/adapters/adapter.interface.ts`) gains `phase?: "computing" | "writing"`. `updateProgress` persists it in `progressDetail` and includes it in the published `update` event.

### Tool: `apps/api/src/tools/transform-entity-records.tool.ts` + mirror

- The projection checks (`:263–272`) use `parseTransformProjection`. The `where` check is unchanged.
- The result's `blockContent` gains `wholeSource: true` on the two-phase path, and `message` reads "Computing over N records, then writing them."
- `expression.value` replaces "over one row: no aggregate or OVER (compute those with a query)" with: "A window (`… OVER (PARTITION BY …)`, `OVER (ORDER BY …)`) is computed over every source record the filter selects, as the job found them; an aggregate needs `OVER`."
- The core mirror in `builtin-toolpacks.ts` follows. The budget stays at 6,900 unless the guard says otherwise; any raise is stated in the commit.

### Web

- `BulkJobProgressContent` gains `wholeSource?: boolean`.
- `BulkJobProgressBlock` state gains `phase: "computing" | "writing" | null`. It starts as `"computing"` when `content.wholeSource`, and is set from `update` events' and the `snapshot`'s `progressDetail.phase`.
- While computing, the UI shows an indeterminate `LinearProgress` and "Computing over N source records". It shows no ETA; Cancel stays available.
- `formatJobProgress` returns `{ kind: "count", label: "Computing over N source records" }` for `phase: "computing"`, so `JobDetail` renders it indeterminate.

## Migration

`npm run db:generate -- --name bulk-transform-staging-schema` produces `0171_bulk-transform-staging-schema.sql` (hand-written, journal and snapshot committed):

```sql
CREATE SCHEMA IF NOT EXISTS bulk_transform_staging;
REVOKE ALL ON SCHEMA bulk_transform_staging FROM PUBLIC;
```

The API role owns it. The portal reader role gets no grant, so agent SQL (which runs as the reader through session views) can't name it. The migration is expand-only, with no drizzle table (the staging tables are per job). It needs no backfill and no seed.

## TDD test plan

Run each package's tests with `npm run test:unit` or `npm run test:integration` from that package, and `--testPathPattern` for the touched files only.

### api, unit
- `portal-sql-parse.util.test.ts`: `parseTransformProjection`:
  - windowed EMA, SUM, RANK and a platform median `OVER (PARTITION BY)` → `wholeSource: true`;
  - a one-row projection → false;
  - mixed → true;
  - bare `SUM(x)`, `median(x)` and `count(*)` → `AGGREGATE_WITHOUT_OVER`;
  - the allowlist and the no-relation rules still hold;
  - `parsePortalSqlExpression(…, "target"/"where")` still refuses a windowed call. (≈10)
- `transform-entity-records.tool.test.ts`:
  - a windowed projection is accepted, with `blockContent.wholeSource` and the new message;
  - a bare aggregate is refused with the new reason;
  - a windowed `sourceFilter` is still `row_set_function`;
  - the description budget holds. (≈5)
- `bulk-transform.processor.test.ts` (mocked service):
  - path selection;
  - `computing`, then `writing` progress;
  - `dropStaging` runs on success, on throw and on cancel;
  - a cancel neither writes nor charges;
  - `computeMs` is on the result;
  - a timeout is an `UnrecoverableError`. (≈7)
- `jobs.worker.test.ts`: a `bulk_transform` success after a cancel keeps `cancelled`. (2)
- `job-reconciliation.service.test.ts`: reaping a `bulk_transform` drops its staging; other types don't. (2)
- `bulk-transform-staging-sweep.processor.test.ts` (new): drops tables whose job is terminal or missing, keeps those whose job is live. (3)
- `maintenance.worker.test.ts`: the new job name routes. (1)

### api, integration
`bulk-transform-whole-source.integration.test.ts` (new, real Postgres):
- a running total and an EMA written onto the source equal `sql_query`'s values for every record, across a batch size smaller than the source (no restart at page boundaries);
- a `PARTITION BY` group median;
- mixed aliases;
- a source filter narrows the window's input;
- a write to another entity with dedupe keeps the last row per key;
- a self-target sees the start-of-job snapshot;
- no records are added on a self-target;
- the staging table is gone after success and after a failure;
- the timeout (`computeStaging`'s internal `timeoutMs`, with the source held by `LOCK TABLE … IN ACCESS EXCLUSIVE MODE` from a second connection) writes nothing;
- the watchdog cancel stops the same blocked statement within about 2 s and writes nothing;
- the reader role can't select from the staging schema. (≈12)

### core
- `job.model.test.ts`: `phase` optional and validated; `computeMs`. (3)
- `help-findability` fixtures: the rewritten troubleshooting entry is still found by its aliases. (1)

### web
- `BulkJobProgressBlock.test.tsx`:
  - computing state from `content.wholeSource`, from an `update` event, and from the snapshot;
  - the switch to writing on the first `batch` event;
  - Cancel is available while computing;
  - axe passes on the computing state. (6)
- `job-progress.util.test.ts`: the computing label is indeterminate. (2)

**Totals ≈ 54 cases.** The migration gets no test of its own beyond the integration suite, which runs every migration. Its reader-role check covers the grant.

## Acceptance criteria

- [ ] "Add a running balance of amount on ledger ordered by day" fills every record of the source in place. The values equal a `sql_query` of the same window, across more records than one batch, with no restart at a page boundary.
- [ ] An EMA, a rank, a rolling average and a per-group median (`OVER (PARTITION BY …)`) each fill a column.
- [ ] A bare aggregate is refused with a message telling the agent to add `OVER`. A windowed `sourceFilter` is still refused.
- [ ] While computing, the portal block and the Jobs view say "Computing over N source records" with an indeterminate bar. Writing then shows "x / N records".
- [ ] Cancelling during either phase stops the job within about 2 s of the click. The job ends `cancelled`, nothing more is written, and nothing is charged.
- [ ] A compute that passes 10 minutes fails with a message naming the limit, writes nothing and charges nothing.
- [ ] No `bt_*` table outlives its job: it is dropped on success, failure, cancel and reap, and by the hourly sweep.
- [ ] A one-row projection behaves exactly as before: same path, same results, no `phase`.
- [ ] Help, the tool description and `EXPRESSION_VOCABULARY.md` say that window columns can be filled.

## Risks & rollback

- **A long compute holds a worker slot (of 2) and a reserved connection (of 10).** This is bounded by the 1M-record cap and the 10-minute limit; the dissolve and sync jobs hold the same. Detection: `computeMs` on results, and the benchmark.
- **The fail mode is closed.** A compute failure, timeout or cancel writes nothing and charges nothing. A failure mid-write leaves the pages already written (as today) and the job `failed`, with staging dropped.
- **Orphan staging after a crash.** The reaper and the hourly sweep cover it. An unlogged table is truncated on crash recovery anyway.
- **Snapshot semantics differ from the paged path** for a self-target. This is documented in the tool description and the Help entry.
- **Rollback:** revert the PR. The empty staging schema is harmless and stays (expand-only); a queued two-phase job would then fail at `runBatch`'s re-check with `row_set_function`, writing nothing.

### Measured

`npm run bench:platform-aggregates -- --transform` against `portal_ai_test` (PostgreSQL 17.10, aarch64 devcontainer, `work_mem` 4MB, 2 parallel workers). Each figure is the whole compute statement as `computeStaging` runs it: the unlogged `CREATE TABLE AS` with each row's key, row JSON, cursor and projection, then its primary key.

| projection | 1M rows, 1 group | 1M rows, 100k groups | 10M rows, 100k groups |
|---|---|---|---|
| `sum(v) OVER (ORDER BY ord, g)` | 2.07 s | 1.54 s | 18.08 s |
| `platform.ema(v, 0.2) OVER (ORDER BY ord, g)` | 3.61 s | 3.61 s | 38.81 s |
| `platform.median(v) OVER (PARTITION BY g)` | — | 5.03 s | 18.80 s |
| `v / NULLIF(sum(v) OVER (PARTITION BY g), 0)` | — | 1.41 s | 17.13 s |

At the 1M-record cap the slowest case takes 5 s, about 1% of the 10-minute limit. Even at 10M rows, ten times the cap, every case finishes in under 40 s. The running EMA costs about twice a running sum. Its transition state grows incrementally over the default frame, so it is not quadratic.

## Files touched

- Edit: `apps/api/src/services/portal-sql-parse.util.ts`, `apps/api/src/utils/platform-sql-scope.util.ts`, `apps/api/src/services/bulk-transform.service.ts`, `apps/api/src/queues/processors/bulk-transform.processor.ts`, `apps/api/src/queues/jobs.worker.ts`, `apps/api/src/services/job-reconciliation.service.ts`, `apps/api/src/services/job-events.service.ts`, `apps/api/src/adapters/adapter.interface.ts`, `apps/api/src/queues/maintenance.queue.ts`, `apps/api/src/queues/maintenance.worker.ts`, `apps/api/src/tools/transform-entity-records.tool.ts`, `apps/api/src/scripts/bench-platform-aggregates.ts`.
- New: `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts`, `apps/api/drizzle/0171_bulk-transform-staging-schema.sql` (+ `meta/_journal.json`, `meta/0171_snapshot.json`).
- Edit (core): `packages/core/src/models/job.model.ts`, `packages/core/src/constants/large-data-ops.constants.ts`, `packages/core/src/registries/builtin-toolpacks.ts`, `packages/core/src/content/troubleshooting.util.ts`.
- Edit (web): `apps/web/src/components/BulkJobProgressBlock.component.tsx`, `apps/web/src/utils/job-progress.util.ts`.
- Docs: `docs/EXPRESSION_VOCABULARY.md`, `release-notes/unreleased/1417-whole-source-transform-columns.md` (`kind: feature`).
- Tests: as listed above.

## Next step

`docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.plan.md` slices this into about six commits:

1. `parseTransformProjection` and the scope statements (pure).
2. Migration, `computeStaging` / `readStagedPage` / `dropStaging` (integration).
3. The processor's two-phase path, with timeout, watchdog, the guarded transition and `computeMs`.
4. Reaper drop and maintenance sweep.
5. Lifting the refusal in the tool, with the description, mirror, troubleshooting, vocabulary and release note.
6. The `phase` progress field and its web rendering.

Then the benchmark case, recorded here.
