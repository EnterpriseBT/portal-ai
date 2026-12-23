# A transform onto its own entity fills its records — Plan

**TDD-sequenced fix: the in-place writer, record ids carried from the page read to the writer, the conditional `keyField` rule, and the copy that described the old behaviour.**

Spec: `docs/TRANSFORM_ONTO_OWN_ENTITY.spec.md`. Discovery: `docs/TRANSFORM_ONTO_OWN_ENTITY.discovery.md`. Issue: #1418 (Bug). #1417 (whole-source window columns) waits on this and reuses its rule.

Four slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1418-transform-onto-own-entity` / PR #1420** — one fix, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run only the touched tests, through the package scripts (never jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
cd packages/core && npm run test:unit -- --testPathPattern <pattern>
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` in each touched package at the boundary; (5) next slice.

Sequencing rationale — the writer first, then its callers, then the contract that lets an agent reach it without a key:

- **Slice 1** — `updateInPlace`, called by nothing yet. Pure DB behaviour, testable on its own.
- **Slice 2** — route a write to the source through it, with record ids from both the SQL and tool kinds. A job with a key (the issue's exact call) is already fixed here.
- **Slice 3** — the key rule: `keyField` optional in tool, metadata and mirror; the two refusals; descriptions and the prompt budget. Needs slice 2, or a keyless job would have nothing to key on.
- **Slice 4** — the remaining copy: the projection error message and the troubleshooting entry.

No migration.

---

## Slice 1 — The in-place writer

`BulkTransformService.updateInPlace`, sharing column resolution and casts with `upsertSuccesses`.

**Files**

- Edit: `apps/api/src/services/bulk-transform.service.ts` — `UpdateInPlaceOptions`, `UpdateInPlaceResult`, `updateInPlace`; extract the column-resolution / `droppedKeys` / `::pgType` helper `upsertSuccesses` uses, so both call it.
- New: `apps/api/src/__tests__/__integration__/services/bulk-transform-self-target.integration.test.ts` — the fixture (an entity with `source_id` `row-N`, a duplicated `c_loan`, a target column) and the writer cases.
- New: `release-notes/unreleased/1418-transform-onto-own-entity.md` — `kind: fix`, the spec's sentence (first slice changing `apps/api/src`).

**Steps**

1. **Tests (spec cases 11, 12, 14, 15, 18), calling `updateInPlace` directly.** Provenance and `data` unchanged and `updated_by` set; unwritten wide columns kept; a soft-deleted record skipped and counted in `rowsSkipped`, not re-created; an id from another entity or org not written; a record with no wide row gets one. Run; fail.
2. **Implement** the one-statement `UPDATE … RETURNING` + wide-row upsert from the spec. `upsertSuccesses` keeps its behaviour through the extracted helper. Green; re-run `bulk-transform-provenance` and `bulk-transform-multi-write` (the helper's existing callers).
3. Lint + type-check (api).

**Done when:** the five writer cases pass and the existing upsert suites are unchanged.

**Risk:** the extracted helper changes `upsertSuccesses`' SQL text; the existing integration suites are the check.

---

## Slice 2 — Record ids reach the writer; source writes go in place

**Files**

- Edit: `apps/api/src/services/bulk-transform.service.ts` — `runBatch`: `keyField?`, `dedupeByKey`; `__src_key` falls back to `entity_record_id::text`. `fetchSourceBatch`: `keyField?`.
- Edit: `apps/api/src/queues/processors/bulk-transform-tool.dispatcher.ts` — `keyField?`; `sourceKey` falls back to `entity_record_id`; `recordId` on successes and failures.
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts` — `FanOutRecord.recordId`; `dedupeByKey`; `fanOutBatch(sourceConnectorEntityId, …)` routes the source's bucket to `updateInPlace`; the tool loop keys source rows by `recordId`; `recordsSkipped`.
- Edit: `packages/core/src/models/job.model.ts` — `BulkTransformResultSchema.recordsSkipped`.
- Tests: `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`, `bulk-transform-tool.dispatcher.test.ts`; the self-target integration file.

**Steps**

1. **Tests (spec cases 6–9, 10, 13, 16, 17).** Unit: routing by target, `dedupeByKey`, `recordsSkipped` summed and absent at 0, the dispatcher's fallback and `recordId`. Integration through the processor: the issue's repro with `keyField: "c_loan"` (the agent's actual call) fills L1/L2 with no new records; duplicate `c_loan` values each filled; a mixed job fills in place and upserts the other target by key; a tool-kind self-target job fills in place. Run; fail.
2. **Implement** the page-read, dispatcher and processor changes. Green; re-run `bulk-transform-sql-gate` (the keyset self-target paging case).
3. Lint + type-check (api, core).

**Done when:** a self-target job, keyed or not at the service level, fills in place for both kinds, and cross-entity jobs are unchanged.

**Risk:** `recordsProcessed` vs `recordsSucceeded` accounting for skipped rows (spec: processed, not succeeded); the unit cases pin it.

---

## Slice 3 — The key rule

**Files**

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts` — `keyField` optional with the spec's description; the pre-flight table; the `expression.value` and tool description sentences.
- Edit: `apps/api/src/constants/api-codes.constants.ts` — `BULK_JOB_KEY_FIELD_REQUIRED`, `BULK_JOB_KEY_FIELD_NOT_ALLOWED` and their recommendations.
- Edit: `packages/core/src/models/job.model.ts` — `keyField` optional; the source's lock JSDoc.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts` — the mirror's `keyField` (not required) and descriptions.
- Edit (if needed): `apps/api/src/__tests__/services/agent-prefix.budgets.ts` — re-measured, reason in the commit.
- Tests: `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`; the core model test for bulk transform metadata.

**Steps**

1. **Tests (spec cases 1–5, 19).** The four rows of the key table plus the unchanged `BULK_JOB_KEY_FIELD_INVALID`; metadata parses with and without `keyField`. Run; fail.
2. **Implement** the schema, rule, codes, metadata and mirror. Green; then run `builtin-toolpack-schema-parity`, `builtin-toolpacks` (core) and the `tools.service` prompt-budget test.
3. Rebuild core (`npm run build` in `packages/core`) so the api sees the optional field; lint + type-check (api, core).

**Done when:** a self-target call needs no key, a meaningless key is refused, and the parity and budget guards are green.

**Risk:** the budget guard. The description adds a sentence and the key text grows; if it passes the 10% headroom, raise it and say why.

---

## Slice 4 — The remaining copy

**Files**

- Edit: `apps/api/src/utils/sql-projection.util.ts` — the missing-alias message (spec wording).
- Edit: `packages/core/src/content/troubleshooting.util.ts` — the "A transform added new records instead of filling a column on my records" entry with its aliases.
- Tests: `packages/core/src/__tests__/content/help-findability.test.ts` (+ its paraphrase fixture if that's where queries live); the `sql-projection` unit test if it pins the message.

**Steps**

1. **Tests (spec case 20, and the message).** "transform created duplicate records" finds the entry; the projection error no longer says the key is written to `source_id`. Run; fail.
2. **Implement** both. Green; run the permission-copy guards (api, web) over the new content.
3. Lint + type-check (api, core).

**Done when:** no shipped text says the key is written to `source_id` automatically (`grep -rn "source_id automatically" apps packages` is empty).

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `updateInPlace` + release note | cases 11, 12, 14, 15, 18; upsert suites unchanged |
| 2 | record ids, routing, `recordsSkipped` | cases 6–10, 13, 16, 17; sql-gate suite |
| 3 | conditional `keyField`, codes, mirror, descriptions | cases 1–5, 19; parity + budget guards |
| 4 | projection message, troubleshooting entry | case 20; no "source_id automatically" left |

## Cross-slice notes

- **Core rebuilds:** slices 2 and 3 change `job.model.ts`; rebuild core before the api's type-check and tests, or they read the stale `dist`.
- **Doc sync (root CLAUDE.md):** the tool's description and the mirror move together in slice 3; troubleshooting in slice 4. `system.prompt.ts` has no key guidance and stays unchanged (a rule about calling a tool lives in its description). `EXPRESSION_VOCABULARY.md` doesn't mention keys.
- **The repro is fixed at slice 2** with the agent's keyed call; slice 3 makes the keyless call the documented one.
- **Smoke** walks the issue's repro in a portal after slice 4 (`/smoke 1418`).

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, once the plan is confirmed.
