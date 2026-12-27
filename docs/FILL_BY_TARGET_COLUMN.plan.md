# Fill another entity's records by a column value — Plan

**TDD-sequenced implementation of `matchBy`: the per-job match tables and the fill-only writer, the processor wiring and result fields, the tool input and pre-flight, then the report and docs.**

Spec: `docs/FILL_BY_TARGET_COLUMN.spec.md`. Discovery: `docs/FILL_BY_TARGET_COLUMN.discovery.md`. Issue: #1441. Builds on shipped #1422 (`writesByTarget`, `targetWriteCounts`), #1417 (the `bulk_transform_staging` schema and sweep) and #1443 (blank keys fail as `BULK_TRANSFORM_KEY_MISSING`).

Four slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1441-fill-by-target-column` / PR #1453**, one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly; `--testPathPattern` for the touched files):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` in each touched package at the boundary; (5) next slice.

Sequencing rationale: the tool accepts `matchBy` only in slice 3, after the processor can act on it, so there's never a commit where the tool takes `matchBy` and the job ignores it (which would upsert, the very bug this ticket fixes).

- **Slice 1:** staging tables, `fillByColumn` and the sweep: service-level, called by nothing yet.
- **Slice 2:** the core schemas and the processor: a job whose metadata carries `matchBy` fills by column and reports it. Reachable only by a hand-built job until slice 3.
- **Slice 3:** the tool input, pre-flight, mirror and description: the agent can ask for it.
- **Slice 4:** the report in the portal text and the progress block, plus Help.

No migration or seed (spec → Migration).

---

## Slice 1 — Match tables, `fillByColumn`, sweep

The per-job staging and the writer, tested against a real database. Nothing calls them yet.

**Files**

- Edit: `apps/api/src/services/bulk-transform.service.ts`: `matchTableName`, `unmatchedTableName`, `buildMatchTables`, `unmatchedSummary`, `dropMatchTables`, `FillByColumnOptions` / `FillByColumnResult`, `fillByColumn` (spec → Staging, Writer).
- Edit: `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts`: `STAGING_TABLE` widened to `^bt_([0-9a-f]{32})(?:_[mu]\d+)?$`.
- New: `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/queues/bulk-transform-staging-sweep.integration.test.ts`.
- New: `release-notes/unreleased/1441-fill-by-target-column.md`: `kind: feature`, e.g. "The assistant can now fill another entity's existing records by matching one of its columns, without adding records, and tells you which values matched none." (first slice to change `apps/api/src`).

**Steps**

1. **Tests (spec → Writer and staging, ≈ 11; Sweep, 2).** On a target with source ids `row-2`/`row-3`/`row-4` and `loan` L1/L2/L1: two records sharing a key both fill; an unmatched key writes nothing and is staged once across two batches; nothing is inserted and `source_id`/`created_by`/`origin` don't change; deleted rows, other orgs' rows and blank values aren't in the match table; `1` matches `1.0` on a numeric column; both `entity_records.data` and the wide row carry the value; the summary sample is sorted and capped at 10; `dropMatchTables` removes both; the sweep drops a terminal job's `_m0`/`_u0` and keeps a running job's. Run; fail.
2. **Implement** the staging helpers on a dedicated connection with the compute timeout (as `computeStaging`), and `fillByColumn` as one statement modeled on `updateInPlace`, reusing `resolveWriteColumns` and `dataPatchExpr`. Green.
3. Lint + type-check (api).

**Done when:** the new integration file and the sweep cases pass; no processor or tool references the new methods.

**Risk:** the `UPDATE … FROM matched` must dedupe keys first, or one target row joined to two input rows takes either value. A test sends a key twice in one batch and asserts the last value.

---

## Slice 2 — Core schemas and processor wiring

A job with `matchBy` in its metadata builds the tables, fills by column on every path, and reports `matchedBy: "column"`.

**Files**

- Edit: `packages/core/src/models/job.model.ts`: `BulkTransformMetadataSchema.matchBy` (with `pgType`); `writesByTarget.matchedBy` adds `"column"`, plus optional `matchColumn`, `keysUnmatched`, `sampleUnmatchedKeys` (max 10).
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `BULK_TRANSFORM_KEY_INVALID` + recommendation.
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`: `TargetMatch` adds `"column"`; each of the three loops builds the match tables before its first batch and drops them in `finally`; `fanOutBatch` routes planned targets to `fillByColumn`, with blank keys → `BULK_TRANSFORM_KEY_MISSING` and non-numeric keys on a numeric column → `BULK_TRANSFORM_KEY_INVALID`; unmatched keys are neither failed nor unwritten; `WritesAccumulator.toResult` adds the column fields from `unmatchedSummary`.
- Edit: `packages/core/src/__tests__/models/job.model.test.ts`, `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`.

**Steps**

1. **Tests (spec → Core model, ≈ 3; Processor, ≈ 10).** Metadata with and without `matchBy`; `writesByTarget` accepts `"column"` with the new fields and refuses 11 samples. Processor: a planned target goes to `fillByColumn`, not `upsertSuccesses`, on the tool, SQL-paged and whole-source paths; tables are built before the first batch and dropped on success, failure and cancel; a build failure fails the job with no write; `BULK_TRANSFORM_KEY_INVALID`; unmatched keys aren't failures or unwritten; `writesByTarget` carries the column fields; a summary read failure leaves them out. Run; fail.
2. **Implement.** Green.
3. Lint + type-check (core, api). Rebuild core before the api type-check (`npm run build -w @portalai/core`), since the api reads core's dist.

**Done when:** core and processor cases pass; the tool still refuses `matchBy` as an unknown key (no tool change yet).

**Risk:** the whole-source loop already drops its staging table in its own `finally`; the match tables must drop there too, and on the cancel path, which `dropMatchTables` being idempotent covers.

---

## Slice 3 — Tool input, pre-flight, mirror and description

The agent can pass `matchBy`; bad input is refused before a job starts.

**Files**

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`: `InputSchema.matchBy`; the six pre-flight checks after step 2b; `matchBy` (with each entry's `pgType` from `targetColumnMaps`) in the enqueued metadata; the description sentence and `keyField`'s added clause (spec → Tool description).
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `BULK_JOB_MATCH_TARGET_INVALID`, `BULK_JOB_MATCH_COLUMN_INVALID`, `BULK_JOB_MATCH_COLUMN_TYPE`, `BULK_JOB_MATCH_COLUMN_WRITTEN` + recommendations.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`: the `matchBy` field and the same description sentence in the mirror.
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`: `transform_entity_records` raised by the measured growth (the commit says why).
- Edit: `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`.

**Steps**

1. **Tests (spec → Tool pre-flight, ≈ 8; existing parity and budget tests).** One case per refusal row; a valid `matchBy` enqueues metadata with `pgType`; a mixed job (one `matchBy` target, one upsert target) passes. Run; fail.
2. **Implement**, then measure the prompt growth and set the budget. Green, including `builtin-toolpack-schema-parity.test.ts` and `tools.service.test.ts`.
3. Lint + type-check (core, api).

**Done when:** pre-flight cases, parity and the prefix budget pass; a `matchBy` call starts a job that fills by column end to end.

**Risk:** the budget guard fails until the number is raised; raise it by the measured size plus 10%, rounded up to 50, as the budget file's rule says.

---

## Slice 4 — Report and Help

The user sees "2 filled, 1 key matched no record" in the portal and the progress block; Help points to the new mode.

**Files**

- Edit: `apps/api/src/services/portal.service.ts`: `targetWritesReport` prints for `"column"` targets, with the singular/plural and the "Unmatched keys include: …" sentence.
- Edit: `apps/web/src/components/BulkJobProgressBlock.component.tsx`: the same line per `"column"` target.
- Edit: `packages/core/src/content/troubleshooting.util.ts`: the #1422 entry's fix names asking the assistant to fill by that column.
- Edit: `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts`, `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`.

**Steps**

1. **Tests (spec → Report, ≈ 5).** "N filled, 1 key matched no record"; "keys" when more than one; the sample sentence; the web line per column target; key and record targets read as before. Run; fail.
2. **Implement.** Green. Run core's Help suites (`troubleshooting`, `help`, `permission-copy`) after the copy edit.
3. Lint + type-check (api, web, core).

**Done when:** report cases and the Help suites pass.

**Risk:** web's number guard: format counts the way the existing line does (`toLocaleString`, already allowed there).

---

## Sequence summary

1. Match tables + `fillByColumn` + sweep → integration suite green; nothing calls them.
2. Core schemas + processor → processor and model suites green; jobs with `matchBy` metadata fill by column.
3. Tool input + pre-flight + mirror + budget → tool, parity and budget suites green; agent-reachable.
4. Report + Help → portal, web and Help suites green.

## Cross-slice notes

- **Core dist.** Slices 2–4 change core; rebuild it before running api or web suites, and before any smoke (the dev stack builds core only at start).
- **Docs in the same PR:** tool description and mirror (slice 3), Help (slice 4), release note (slice 1). `docs/EXPRESSION_VOCABULARY.md` and `CUSTOM_TOOLPACK_INTEGRATION.md` don't describe keyed writes, so they're unaffected; check once at the end.
- **Smoke data:** the local `e2e-fixture` org already has `ledger` (row-position ids, `loan` L2–L4) and `adv_keys` (blank refs) from #1443's smoke; add a `loan` column to `adv_keys` for the walk.
- **Review chain:** code-review and security are both required (a data-write path); smoke and adversarial docs follow implementation.

## Next step

Implementation begins on this branch with slice 1, tests first, one commit per slice, once discovery, spec and plan are confirmed.
