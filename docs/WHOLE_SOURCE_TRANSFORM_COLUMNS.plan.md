# Whole-source window and aggregate columns in a transform — Plan

**TDD-sequenced implementation of the two-phase transform:**
- the projection parse that tells a windowed projection from a one-row one;
- the staging compute, paging and drop;
- the processor's two-phase path, with its time limit, cancel watchdog and guarded terminal write;
- staging cleanup by the reaper and an hourly sweep;
- lifting the refusal in the tool, with its docs;
- the computing phase in the web;
- the benchmark.

Spec: `docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.spec.md`. Discovery: `docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.discovery.md`. Issue: #1417. Builds on #1370 (the platform function library and its `row_set_function` refusal) and #1418 (the source fills its own records through `updateInPlace`, and dedupe applies only to writes to another entity), both on `main`.

Seven slices, each behind a green test suite and each leaving the repo compilable. They land as commits on `feat/1417-whole-source-transform-columns` (PR #1424).

Run only the touched tests, through the package scripts:

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` in the touched packages at the boundary. A slice that touches core also runs the root `npm run build`, because core changes ripple into web/site fixtures and need NodeNext `.js` imports.

Sequencing rationale:
- **Slice 1:** pure parsing and the scope statements. Nothing calls them yet, except that `applyPlatformSqlScope` now goes through the statements.
- **Slice 2:** the staging primitives in the service, against real Postgres. No caller yet.
- **Slice 3:** the processor's two-phase path, wiring 1 and 2. Also the core `phase`/`computeMs` fields and the guarded terminal write it needs. Until slice 5 the tool still refuses windows, so only a job inserted directly (as the tests do) takes the path.
- **Slice 4:** staging cleanup outside the processor (reaper, sweep). It depends on slice 2's `dropStaging`.
- **Slice 5:** lifting the refusal in the tool. This is the user-visible switch, so it comes after everything it relies on, with its copy.
- **Slice 6:** web rendering of the computing phase. It reads slice 3's `phase`, and is visible once slice 5 lets jobs through.
- **Slice 7:** the benchmark case, with results recorded in the spec.

---

## Slice 1: `parseTransformProjection` and the scope statements

Pure functions; no behaviour change for any caller.

**Files**
- Edit: `apps/api/src/services/portal-sql-parse.util.ts`: `AGGREGATE_WITHOUT_OVER`, `ParsedTransformProjection`, `parseTransformProjection`. This shares the scalar and allowlist checks with `parsePortalSqlExpression`; `assertOneRowAtATime` stays on that function.
- Edit: `apps/api/src/utils/platform-sql-scope.util.ts`: `platformScopeStatements(organizationId)`. `applyPlatformSqlScope` executes them in order.
- Tests: `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts`; `apps/api/src/__tests__/utils/platform-sql-scope.util.test.ts` (new, or the existing one if there is one).
- New: `release-notes/unreleased/1417-whole-source-transform-columns.md` (`kind: feature`): "The assistant can fill a column with a running total, a moving average, a rank or a group statistic computed over all of an entity's records." It lands here because this is the first slice that changes shipped source.

**Steps**
1. **Tests (spec, api unit, parse cases ≈10).**
   - windowed `ema`, `SUM … OVER`, `RANK() OVER` and platform `median … OVER (PARTITION BY)` give `wholeSource: true`;
   - a one-row projection gives false; mixed gives true;
   - a bare `SUM(x)`, `median(x)` or `count(*)` gives `PORTAL_SQL_FORBIDDEN` with `reason: AGGREGATE_WITHOUT_OVER` and `function`;
   - a sub-select or relation is still refused; a non-allowlisted function is still refused;
   - `parsePortalSqlExpression(…, "target")` and `"where"` still refuse a windowed call (`row_set_function`).

   Plus 1 case that `platformScopeStatements` returns the `SET LOCAL search_path`, the `DROP VIEW IF EXISTS` and the period view, in order. Run; they fail.
2. **Implement.** Extract the shared checks into a private helper so both parsers run the same rules.
3. Lint + type-check.

**Done when:** the parse and scope cases pass, and `portal-sql-parse.util.test.ts`'s existing cases are unchanged and green.

**Risk:** `isAggregate`'s name check fires on a windowed call too. The new rule must test `windowed` first, so `SUM(x) OVER ()` counts as windowed rather than as a bare aggregate.

---

## Slice 2: Staging schema, compute, paging and drop

**Files**
- New: `apps/api/drizzle/0171_bulk-transform-staging-schema.sql`, with `meta/_journal.json` and `meta/0171_snapshot.json` (`npm run db:generate -- --name bulk-transform-staging-schema --custom`, then hand-written). It creates the schema and revokes from `PUBLIC`.
- Edit: `packages/core/src/constants/large-data-ops.constants.ts`: `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS`, `BULK_TRANSFORM_CANCEL_POLL_MS`.
- Edit: `apps/api/src/services/bulk-transform.service.ts`:
  - `BULK_TRANSFORM_STAGING_SCHEMA`, `stagingTableName`, `ComputeStagingOptions`;
  - `computeStaging`, `readStagedPage`, `dropStaging`, `BulkTransformCancelledError`;
  - `explainExpression` switched to `parseTransformProjection`.
  - `computeStaging` takes an internal `timeoutMs` option (default: the constant) and a `wasCancelled: () => boolean` hook, so the processor's watchdog decides how a `57014` is classified.
- New: `apps/api/src/__tests__/__integration__/services/bulk-transform-whole-source.integration.test.ts` (service-level cases now; processor cases join in slice 3).

**Steps**
1. **Integration tests (spec, api integration, the service subset ≈7):**
   - `computeStaging` + `readStagedPage` over a 7-record source with batch size 3: staged values of a running total equal `SELECT SUM(…) OVER (ORDER BY …)` from the wide table, for every record;
   - a `PARTITION BY` platform median;
   - the source filter narrows the window's input;
   - dedupe on keeps the greatest `entity_record_id` per key, and dedupe off keeps every row;
   - `dropStaging` removes the table and is a no-op on a missing one;
   - a failed compute (an invalid cast at run time) leaves no table;
   - the timeout: a second connection holds `LOCK TABLE <source> IN ACCESS EXCLUSIVE MODE`, and `computeStaging({ timeoutMs: 500 })` throws an `UnrecoverableError` whose message names the limit, leaving no table;
   - the reader role gets `permission denied for schema bulk_transform_staging`.

   Run; they fail.
2. **Implement** per the spec. The reserved connection is released in `finally`. The SELECT goes through `assertTransformSql` and `assertFramingAliasesOnce` before it is wrapped in `CREATE UNLOGGED TABLE … AS`.
3. Apply the migration to the test DB (the integration setup migrates). Lint + type-check, and the root build (core constant).

**Done when:** the service cases pass; nothing calls `computeStaging` yet; `explainExpression` accepts a windowed projection.

**Risk:**
- Migration ordering: `0171` must be the next index on `main` when the branch merges. Rebase and renumber if another migration lands first.
- Commit the journal and snapshot with the `.sql`.

---

## Slice 3: The processor's two-phase path

**Files**
- Edit: `packages/core/src/models/job.model.ts`: `phase` on `JobProgressDetailSchema`, `computeMs` on `BulkTransformResultSchema`.
- Edit: `apps/api/src/adapters/adapter.interface.ts` (`SyncProgressUpdate.phase`) and `apps/api/src/services/job-events.service.ts` (`updateProgress` persists and publishes `phase`).
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`:
  - path selection;
  - `runWholeSourceLoop`, with the watchdog (interval reading `jobs.status`, then `pg_cancel_backend`);
  - `dropStaging` in `finally`;
  - `computeMs` on the result;
  - a cancel returns without charging.
- Edit: `apps/api/src/queues/jobs.worker.ts`: `terminalTransition` is guarded for `bulk_transform` too.
- Tests:
  - `packages/core/src/__tests__/models/job.model.test.ts`;
  - `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`;
  - `apps/api/src/__tests__/queues/jobs.worker.test.ts`;
  - the whole-source integration file (processor cases);
  - the job-events service test, if `updateProgress` has one.

**Steps**
1. **Tests.**
   - Core (3): `phase` is optional and accepts only its two values; `computeMs` is a non-negative int.
   - Processor, unit with a mocked service (≈7):
     - a windowed projection takes the whole-source path, and a one-row one calls `runBatch`;
     - progress goes `computing`, then `writing`;
     - `dropStaging` runs on success, on a thrown write and on a cancel;
     - a cancel neither charges nor writes;
     - `computeMs` is on the result;
     - a timeout propagates as `UnrecoverableError`.
   - Worker (2): a `bulk_transform` completion after the row went `cancelled` keeps `cancelled`, and so does a terminal failure.
   - Integration (≈5), through `bulkTransformProcessor`:
     - a running total written onto its own source across a batch size smaller than the source equals `sql_query`'s values, with no records added;
     - a write to another entity by key, deduped;
     - the self-target snapshot: values come from start-of-job state, not from rows written earlier in the job;
     - the staging table is gone afterwards;
     - the watchdog: a lock held from a second connection blocks the compute; the job row is set `cancelled`; the processor returns within about 2 s; no target row changed; the cost gate's `commitCharge` was not called.

   Run; they fail.
2. **Implement.** The watchdog's interval and the reserved connection are always cleared and released. `fired` feeds `computeStaging`'s `wasCancelled`.
3. Lint + type-check, and the root build (core model).

**Done when:**
- a job inserted with a windowed projection fills correct values end to end;
- a cancel is honoured mid-compute;
- the paged path's existing processor and integration suites are green unchanged (`bulk-transform-self-target`, `-sql-gate`, `-multi-write`, `-provenance`, `-smoke-a/c`).

**Risk:**
- Guarding `bulk_transform`'s terminal write changes one existing behaviour: a zombie completion after a reap no longer overwrites `failed`. The `JobReconciliationService` JSDoc describes the old behaviour; update that sentence in this slice.
- Watch for any existing test that relied on the overwrite.

---

## Slice 4: Reaper drop and maintenance sweep

**Files**
- Edit: `apps/api/src/services/job-reconciliation.service.ts`: after a successful reap of a `bulk_transform` row, `dropStaging(job.id)`.
- New: `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts`: `BULK_TRANSFORM_STAGING_SWEEP_JOB`.
- Edit: `apps/api/src/queues/maintenance.queue.ts` (scheduler `15 * * * *`) and `apps/api/src/queues/maintenance.worker.ts` (route).
- Tests:
  - `apps/api/src/__tests__/services/job-reconciliation.service.test.ts`;
  - `apps/api/src/__tests__/queues/processors/bulk-transform-staging-sweep.processor.test.ts` (new; integration if it reads the catalog, in `__integration__/queues/`);
  - `apps/api/src/__tests__/queues/maintenance.worker.test.ts`.

**Steps**
1. **Tests (spec, api unit, 6):**
   - the reaper drops staging for a reaped `bulk_transform`, not for other types, and not when the reap lost the race;
   - the sweep drops a `bt_*` whose job is terminal or missing, and keeps one whose job is non-terminal;
   - the worker routes the new job name.

   Run; they fail.
2. **Implement.** The sweep lists tables in `pg_tables WHERE schemaname = 'bulk_transform_staging' AND tablename LIKE 'bt\_%'` and maps each name back to a job id.
3. Lint + type-check.

**Done when:** an orphaned staging table can't outlive its job by more than an hour.

**Risk:** none beyond the name round-trip. Test a job id with uppercase hex and with dashes.

---

## Slice 5: Lift the refusal in the tool, with its docs

**Files**
- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`:
  - the projection checks use `parseTransformProjection`;
  - `blockContent.wholeSource` and the computing message;
  - the `expression.value` description.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts` (the mirror), and `apps/api/src/__tests__/services/agent-prefix.budgets.ts` only if the guard requires it (the reason goes in the commit).
- Edit: `packages/core/src/content/troubleshooting.util.ts`: rewrite "The assistant won't fill a column with a running total…". The cause becomes a bare aggregate without `OVER`, and the fix says to ask for it per group or over all records. Keep the aliases.
- Edit: `docs/EXPRESSION_VOCABULARY.md`: a transform's projection may use window functions, computed over the whole filtered source.
- Edit: `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts` if the findability test needs a phrasing.
- Tests: `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`, and the help-findability and agent-prefix guards.

**Steps**
1. **Tests (spec, tool cases ≈5, core 1):**
   - a windowed projection is accepted, enqueued, and returns `wholeSource: true` with the new message;
   - a bare aggregate is refused with `AGGREGATE_WITHOUT_OVER`;
   - a windowed `sourceFilter` is still refused with `row_set_function`;
   - a one-row projection's result has no `wholeSource`;
   - the description budget guard passes;
   - the troubleshooting entry is found by "running total column".

   Run; they fail.
2. **Implement.** Check every surface in CLAUDE.md's "a tool (capability/input/semantics)" row: the `.tool.ts`, the mirror and `system.prompt.ts`. The prompt should need no change, since the rule lives in the tool's description.
3. Lint + type-check, and the root build (core).

**Done when:** the agent can start a windowed transform from a portal, and every copy surface says what ships.

**Risk:** the agent may write a bare aggregate first. The refusal's message must be specific enough that one retry with `OVER` succeeds; the smoke walk checks this.

---

## Slice 6: The computing phase in the web

**Files**
- Edit: `apps/web/src/components/BulkJobProgressBlock.component.tsx`:
  - `BulkJobProgressContent.wholeSource`;
  - `phase` in state, from content, `update` events and the snapshot;
  - the UI's indeterminate bar and "Computing over N source records" while computing, with no ETA and Cancel kept.
- Edit: `apps/web/src/utils/job-progress.util.ts`: the computing label as `kind: "count"`.
- Tests: `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`, `apps/web/src/__tests__/job-progress.util.test.ts`.

**Steps**
1. **Tests (spec, web 8):**
   - the UI renders computing from `wholeSource`, and from an `update` event with `phase: "computing"` (container test with a mocked SSE), and from a snapshot carrying it;
   - the first `batch` event switches to "x / N records";
   - Cancel is enabled while computing;
   - axe passes on the computing state;
   - `formatJobProgress` gives the computing label and is indeterminate.

   Run; they fail.
2. **Implement** in the pure UI with the state passed in. The container only adds the `update` listener. Styling comes through existing components and theme (no new `sx` literals beyond the block's existing layout).
3. Lint + type-check (web).

**Done when:** the portal block and the Jobs view both show the computing phase, and a one-row job renders exactly as before.

**Risk:** the block listens for `job:completed`, while the router sends terminal transitions as `update`. That gap predates this ticket; don't widen scope. Only add the `update` listener for progress.

---

## Slice 7: Benchmark case

**Files**
- Edit: `apps/api/src/scripts/bench-platform-aggregates.ts`: a `--transform` case that builds the unlogged source, then times `computeStaging`'s compute statement (EMA over `ORDER BY ord`, and a 100k-group median `OVER (PARTITION BY g)`) at 1M and 10M rows.
- Edit: `docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.spec.md`: a short "Measured" table under Risks.

**Steps**
1. No suite test (the script asserts no time, like #1370's). Run it against `portal_ai_test` with `npm run bench:platform-aggregates -- --transform`.
2. Record the timings and confirm both cases sit well inside the 10-minute limit at the 1M cap. If either doesn't, stop and raise it before merge.

**Done when:** the spec records the measurements.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `parseTransformProjection`, scope statements, release note | parse + scope unit cases |
| 2 | migration 0171, `computeStaging`/`readStagedPage`/`dropStaging` | service integration cases, incl. timeout and reader-role refusal |
| 3 | core `phase`/`computeMs`, two-phase processor, watchdog, guarded terminal write | processor unit + integration (values, snapshot, cancel); paged suites unchanged |
| 4 | reaper drop, hourly sweep | reconciliation + sweep + worker routing |
| 5 | tool lifts the refusal; description, mirror, troubleshooting, vocabulary | tool cases, budget and findability guards |
| 6 | web computing phase | block + util cases, axe |
| 7 | benchmark | timings recorded in the spec |

## Cross-slice notes

- **Migration:** one, `0171`, schema only. The `.sql`, `_journal.json` and snapshot are committed together. `lint:migrations` passes (no destructive DDL).
- **Core changes (slices 2, 3 and 5)** need the root `npm run build` before push, with `.js` extensions on core's relative imports.
- **The paged path must not move.** Slices 2 and 3 run the existing bulk-transform suites (`bulk-transform-*.integration.test.ts`, `bulk-transform.processor.test.ts`, `bulk-transform-tool.dispatcher.test.ts`) at their boundary, beyond the new files.
- **Docs in the same PR** (CLAUDE.md "Keeping Documentation in Sync"):
  - the tool description and mirror (slice 5);
  - troubleshooting (slice 5);
  - `EXPRESSION_VOCABULARY.md` (slice 5);
  - the release note (slice 1);
  - the `JobReconciliationService` JSDoc (slice 3).

  No glossary or FAQ term changes. No egress change. No new route, so the ACR is untouched; the progress block's new state is covered by its axe test.
- **#1422** may land first, adding inserted/updated counts to `upsertSuccesses`' return. The staged path calls the same `fanOutBatch`, so the counts flow through; whoever lands second rebases.

## Next step

Implementation begins on this branch with slice 1, tests first, once this plan is confirmed.
