# Whole-source window and aggregate columns in a transform — Discovery

**Issue:** [EnterpriseBT/portal-ai#1417](https://github.com/EnterpriseBT/portal-ai/issues/1417)

**Why this exists.** `transform_entity_records` evaluates its SQL projection one keyset page of the source at a time (1,000 rows), which is right for a value that depends only on its own record. A value that depends on other records can't be computed that way: a window function (`EMA(...) OVER`, a running total, a rank, a rolling average) sees only its page and restarts at every boundary, and an aggregate has no group. Since #1370 the transform refuses both (`row_set_function`), so a user can see a running balance or a region's median as a query result but can't write it into a column.

Set-based engines (dbt, Snowflake, BigQuery, Spark) compute such a column over the whole set first, then write it. #1370's benchmark puts `EMA(...) OVER (ORDER BY …)` at 12.7 s over 10M rows and a 100k-group MEDIAN at 6.5 s, so one set-based statement fits inside a job. This is the **compute phase** that runs a transform's row-set expression once over the whole filtered source, followed by the existing batched writer.

## The current shape

### The tool and its pre-flight

| Piece | Location | Note |
|---|---|---|
| `expression.value` description | `apps/api/src/tools/transform-entity-records.tool.ts:85–90` | "no aggregate or OVER (compute those with a query)"; budget `transform_entity_records: 6_900` in `apps/api/src/__tests__/services/agent-prefix.budgets.ts:90` |
| Fragment checks | `transform-entity-records.tool.ts:263–272` | `parsePortalSqlExpression(…, "target")` + `assertNoFramingAliases`; sourceFilter as `"where"` |
| Lock pre-check, key rule | `:286`, `:295–345` | `assertNoneRunning` on targets + source; since #1418 `keyField` is refused when every write targets the source (`BULK_JOB_KEY_FIELD_NOT_ALLOWED`), required when one targets another entity (`_REQUIRED`), and must be a source wide column (`_INVALID`) |
| EXPLAIN, size guard | `:634`, `:659` | `explainExpression` → `BULK_JOB_EXPRESSION_INVALID`; `countSourceRows` vs `MAX_BULK_RECORDS = 1_000_000` (`packages/core/src/constants/large-data-ops.constants.ts:10`) |
| Enqueue | `:698` | `JobLockService.enqueueExclusive`; returns `expectedRecords`, a 5 ms/record ETA, `blockKind: "bulk-job-progress"` |
| The refusal | `apps/api/src/services/portal-sql-parse.util.ts:725, 736` | `ROW_SET_FUNCTION`, `assertOneRowAtATime`, called only from `parsePortalSqlExpression` (:718) |

### The job

| Piece | Location | Note |
|---|---|---|
| Entry, charge | `apps/api/src/queues/processors/bulk-transform.processor.ts:43–143`, `:124` | `CostGateService.commitCharge` on success, `toolCallId = job:<jobId>`, a flat `resolveCallCost` count |
| SQL loop | `runSqlBatchLoop`, `:361` | counts, then keyset pages via `runBatch` → `fanOutBatch` (:536), which since #1418 routes the source's writes to `updateInPlace` (by `entity_record_id`) and every other target to `upsertSuccesses` (by key); a `batch` SSE event per page (:481) |
| Cancellation | `:411` | `bullJob.getState() === "failed"`, checked **between pages only** |
| Page SQL | `apps/api/src/services/bulk-transform.service.ts:112, 402–497` | `sourcePageSql` (`ORDER BY entity_record_id LIMIT n`); `runBatch` dedupes a page by keyField (`DISTINCT ON … entity_record_id DESC`) only when `dedupeByKey` (every write targets another entity); otherwise it returns every row, keyed by `entity_record_id` when there's no keyField |
| Writers | `upsertSuccesses` `:499`, `updateInPlace` `:664` | other targets: `entity_records` insert `ON CONFLICT (connector_entity_id, source_id)`, then the wide-table upsert; the source: an update of the live record by `entity_record_id`, then the wide-row upsert. Both merge the written values into `data` (#1418), one implicit transaction per target per page |
| Retry | `apps/api/src/queues/jobs.queue.ts:29` | `attempts: 3`; no cursor is persisted, so a retry restarts from the first page (safe because writes are upserts) |

### SQL execution

`executeWithPlatformScope` (`apps/api/src/utils/platform-sql-scope.util.ts:68`) opens a fresh pooled transaction per statement, sets the platform `search_path` and builds the `_period_set_periods` view (:23–35, :52). Job reads set **no `statement_timeout`**; `sql_query` uses 30 s, its job tier 120 s (`SQL_QUERY_JOB_TIMEOUT_MS`, `large-data-ops.constants.ts:50`), dissolve 180 s (`dissolve-precompute.processor.ts:55`), all through `openSqlSession`'s `SET LOCAL statement_timeout` (`apps/api/src/services/portal-sql.service.ts:764`). The pool is 10 connections shared with the in-process workers (`apps/api/src/db/client.ts:32–37`), worker concurrency 2 (`jobs.worker.ts:335`); `reserveConnection()` (`client.ts:62`) hands out a dedicated connection, used today for session advisory locks. Dissolve's precedent for scratch data is `CREATE TEMP TABLE … ON COMMIT DROP` inside one transaction (`dissolve-precompute.processor.ts:283–296`); no job keeps a staging table across transactions.

### Progress, cancel, reaping, locks

- `JobProgressDetailSchema` (`packages/core/src/models/job.model.ts:1033`) is `{processed, total|null}`, no phase. The transform never calls `updateProgress`; its progress is the `batch` SSE event only, rendered by `apps/web/src/components/BulkJobProgressBlock.component.tsx:29–161`. `JobDetail.view.tsx:190–195` already renders an indeterminate bar for count-kind progress (`apps/web/src/utils/job-progress.util.ts:20–50`).
- Cancel (`apps/api/src/services/jobs.service.ts:233`) removes the BullMQ job and marks the row `cancelled`; a running statement is never interrupted. Only `bulk_action` guards its terminal write against overwriting `cancelled` (`jobs.worker.ts:68–79`).
- `JobReconciliationService.sweepStrandedJobs` (`apps/api/src/services/job-reconciliation.service.ts:54–129`) transitions a lost job to `failed`, with no cleanup hook.
- `JOB_LOCK_SCOPES.bulk_transform` locks the targets **and the source** (`job.model.ts:998`), so nothing outside the job writes the source while it runs (the JSDoc at :508 now says so, #1418).
- #1418 (merged): a write to the source fills each row's own record by `entity_record_id`, and needs no key; a write to another entity matches by `source_id = keyField` and inserts when nothing matches (reported as a fill today: #1422). A two-phase path that hands staged rows to `fanOutBatch` inherits both.

## The design space

### Decision 1 — Where the computed values wait between the phases

**A. An unlogged staging table per job**, created by one `CREATE UNLOGGED TABLE … AS SELECT` in a private schema, then paged by the writer. **B. A temp table on a reserved connection** held for the whole job. **C. A server-side cursor** in one transaction held open across every write batch. **D. No staging: one `INSERT … SELECT` per target** straight into the wide tables.

| | A. Unlogged table | B. Temp on reserved conn | C. Cursor | D. Direct insert |
|---|---|---|---|---|
| One snapshot for the compute | Yes (one statement) | Yes | Yes | Yes |
| Survives the pooled writer's separate transactions | Yes | Only on that connection | Only in that txn | n/a |
| Holds a connection for the whole job | No | Yes (1 of 10, ×2 workers) | Yes, plus an open txn that blocks vacuum | Yes, for one huge write |
| Cleanup on a crash | Needs a sweep | Automatic | Automatic | n/a |
| Reuses the writer (dedupe, casts, `droppedKeys`, fan-out, progress) | Yes | Yes | Yes | No: a second writer |
| Cancellable / progress mid-write | Per page | Per page | Per page | No |

**Lean: A.** It holds no connection or transaction between the phases, keeps the existing writer and its per-page cancellation, and its only cost, cleanup, is a sweep keyed by job id that the reaper and the processor's `finally` both call. Crash-truncation of an unlogged table is harmless: a retry recomputes.

### Decision 2 — The compute phase's time limit

**A. Reuse `SQL_QUERY_JOB_TIMEOUT_MS` (120 s).** **B. A new `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS`, one value for every tier.** **C. Per tier.**

| | A | B | C |
|---|---|---|---|
| Fits a 1M-row (the cap) EMA or 100k-group MEDIAN | Yes, with headroom | Yes | Yes |
| Fits a slow user expression (stored-set PERIOD_OF per row, nested windows) | Tight | Yes | Varies |
| Tier gating of SQL | No | No | **Yes**, which the "never tier-gate SQL" rule forbids |

**Lean: B, 10 minutes.** The source is capped at 1M records, where the benchmarked functions take seconds; 10 minutes covers a slow expression without letting a runaway hold a worker. A timeout is `UnrecoverableError` (a retry would time out again), and the job's message names the limit.

### Decision 3 — Cancelling a running compute

Today cancellation is noticed between pages, but the compute phase is one statement that may run for minutes. **A. Check before and after the statement only.** **B. Run it on a reserved connection, record its backend pid, and have a 1 s watchdog cancel it (`pg_cancel_backend`) when the job is cancelled.**

**Lean: B.** The acceptance criterion says cancelling during either phase stops the job; A would let a cancelled job compute for up to 10 minutes. The reserved connection is held only for the compute statement.

### Decision 4 — Mixed expressions

A projection can hold a per-row alias next to a windowed one (`c_amount * 2 AS c_double, SUM(c_amount) OVER (ORDER BY c_day) AS c_running`). **A. Split it: per-row aliases on the paged path, row-set aliases two-phase.** **B. Any row-set function makes the whole projection two-phase.**

**Lean: B.** A per-row alias computes correctly in the compute statement too, and one path per job keeps the writer, dedupe and progress identical. Splitting would join two result sets by key for no gain.

### Decision 5 — Progress during the compute phase

The PRD settles the *what*: a named phase, "Computing over N source records", indeterminate. The *how*: **A. A new SSE event only.** **B. An optional `phase: "computing" | "writing"` on `JobProgressDetailSchema`, persisted through `JobEventsService.updateProgress`.**

**Lean: B.** It reaches both the portal block and the Jobs view, survives a reload, and bumps `jobs.updated` during a long compute (so the stranded-job heartbeat sees activity). The writing phase keeps its `batch` events.

## Tradeoff comparison

|  | Unlogged staging | 10-min single limit | Watchdog cancel | Whole projection two-phase | Persisted phase |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New schema object | private schema + per-job tables | constant | — | — | optional field |
| Touches web | No | No | No | No | Yes |

## Recommendation

1. A projection with a row-set function (the same detection as `assertOneRowAtATime`: `OVER`, aggregate syntax, an aggregate's name) runs two-phase; anything else keeps today's single-phase path unchanged.
2. The compute phase runs `CREATE UNLOGGED TABLE <staging schema>."bt_<jobId>" AS SELECT <dedupe key>, <aliases> FROM <source> WHERE <org> AND (<sourceFilter>)` as one statement under the platform scope, behind `assertTransformSql`'s checks, so it reads one snapshot. The staging schema grants nothing to the portal reader role.
3. The writer pages the staged rows by a row number, then calls the existing `fanOutBatch`, which routes the source's writes to `updateInPlace` and other targets to `upsertSuccesses`, so casts, `droppedKeys`, fan-out and `batch` events are unchanged. Each staged row carries its `entity_record_id` (and the keyField value when a write targets another entity).
4. The staging table is dropped in the processor's `finally`, by the reaper when it fails a stranded job, and by a maintenance backstop that drops any `bt_*` whose job is terminal.
5. `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS = 600_000` as the compute statement's `statement_timeout`, for every tier. A timeout fails the job with an `UnrecoverableError` naming the limit, writing nothing.
6. The compute statement runs on a reserved connection; a 1 s watchdog cancels its backend when the job is cancelled. The terminal success write is guarded so it never overwrites `cancelled` (as `bulk_action`'s is).
7. `JobProgressDetailSchema` gains an optional `phase`; the compute phase writes `{phase: "computing", processed: 0, total: N}` and the portal block and Jobs view render "Computing over N source records" as an indeterminate bar.
8. `row_set_function` stays for the `where` fragment (Postgres can't evaluate a window or aggregate in a WHERE anyway) and is lifted for `target`. The tool's `expression.value`, the troubleshooting entry and `EXPRESSION_VOCABULARY.md` say what ships.
9. Charging, permissions and lock scopes are unchanged.
10. The benchmark gains a bulk-transform case (EMA and a group median, 1M and 10M rows) recorded in the spec.

## Open questions

1. **Retry: recompute or resume from staging?** Lean: recompute. No cursor is persisted today either, the writes are upserts, and resuming would need a completeness marker for a table a crash may have truncated.
2. **Dedupe in the compute phase.** A window over the whole source must see every row before any dedupe. Since #1418 the paged path dedupes only when every write targets another entity (last row per keyField by `entity_record_id`); a self-target keeps every row. Lean: compute the window over every filtered row, then apply the same rule to the windowed result (`DISTINCT ON (key) … ORDER BY key, entity_record_id DESC` only when `dedupeByKey`), so a value matches what `sql_query` gives for that row.
3. **Self-target semantics.** The paged path's later pages see the job's own earlier writes; the compute phase sees the source as it was when the job started. Lean: the snapshot is the intended behaviour, and the spec says so.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the source and targets stay locked for both phases (unchanged scopes), so the snapshot and the writes can't race another writer; a stall re-delivery recomputes into a freshly created table (drop-if-exists keyed by job id), and upserts keep the writes idempotent.
- **Accuracy & auditability.** Lean: the staged values are a transient intermediate; the durable record is the target columns and the job's result. The result records `computeMs` and `phase` timings so a slow compute is visible after the fact.
- **Failure modes.** Lean: fail closed. A compute failure or timeout writes nothing and charges nothing; a failure mid-write leaves the pages written so far (as today) and the job `failed`, with the staging table dropped.
- **Scale & unbounded growth.** Lean: bounded by `MAX_BULK_RECORDS` (1M) and the 10-minute limit; a staging table is at most source rows × aliases and lives only for its job. A window sort spills to disk under `work_mem`; no change to `work_mem`.
- **Multi-tenancy.** Lean: staging tables are per job, in a schema the reader role can't read, and only the job's own processor reads them. A 10-minute compute holds one reserved connection and one worker slot (of 2) on one instance; the org's other jobs queue behind it as they do today. A per-org cap on concurrent compute phases is not needed at a 1M-row cap.
- **Contract stability.** Lean: the tool's input is unchanged (an expression the agent already writes); `phase` is an optional field, so existing job consumers ignore it.
- **Data lifecycle.** Lean: staging lives for one job; three cleanup points (processor, reaper, maintenance backstop) and no retention window.

## What this doesn't decide

- **Approximate percentiles and compiled aggregates:** out of scope in the PRD; only if exact MEDIAN outgrows a partner's data.
- **Aggregates that collapse rows into a new entity:** that's creating an entity from a query, not filling a column.
- **Persisting the paged path's cursor for resume:** a separate improvement to every transform, not needed here.
- **Reporting inserted vs updated records** for writes to another entity: #1422, which touches the same writer; whichever lands second carries the counts through the staged path.

## Next step

`docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.spec.md` pins the staging schema and naming, the compute statement's shape and gate, the timeout constant, the watchdog, the `phase` field and the refusal's new scope. The plan should slice it roughly as: (1) the staging schema, compute statement and cleanup in the service; (2) the processor's two-phase path with timeout, watchdog and cancel guard; (3) lifting the refusal for `target`, with the tool description, troubleshooting and vocabulary docs; (4) the `phase` progress field and its web rendering; (5) the benchmark case.
