# A transform that writes to another entity reports added records — Plan

**This plan implements per-target filled and added counts for bulk transforms. The counts start at the writer, fold through the processor into the job result, and are then shown in the job report, the progress block and the tool contract. Every step is test-first.**

Spec: `docs/TRANSFORM_REPORTS_ADDED_RECORDS.spec.md`. Discovery: `docs/TRANSFORM_REPORTS_ADDED_RECORDS.discovery.md`. Issue: #1422. It builds on #1418, the fill in place, and #1425, the success count. The fill-only mode is #1441 and isn't part of this.

There are 6 slices. Each one sits behind a green test suite, leaves the repo compilable, and lands as one commit on `fix/1422-transform-reports-added-records`.

Run tests from each package, only for the files you touched, and never call jest directly:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice runs the same loop:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the tests you touched.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Move to the next slice.

Core changes ripple into typed fixtures in web and site, so run a full root `npm run build` before pushing a slice that touches core.

**Sequencing rationale:**
1. The schema comes first: the processor, hook and block all use its type.
2. The writer's counts are the one SQL change, held by integration tests before anything reads them.
3. The fold depends on 1 and 2.
4. The report depends on 3's result.
5. The block depends only on 1, but sits after 4 so a single commit holds the whole visible-wording change on the API side.
6. The tool contract and docs come last; they change prose, not behaviour.

---

## Slice 1 — `writesByTarget` on the result schema

This slice adds the optional field and its exported type. Nothing writes the field yet.

**Files**

- Edit: `packages/core/src/models/job.model.ts`. Add `writesByTarget` to `BulkTransformResultSchema` and export `BulkTransformTargetWrites`.
- Edit: `packages/core/src/__tests__/models/job.model.test.ts`.
- New: `release-notes/unreleased/1422-transform-reports-added-records.md` (`kind: fix`). Its text: "A transform that writes to another entity now says, for each entity, how many records it filled and how many it added as new records."

**Steps**

1. **Tests (spec, core: 3 cases).**
   - A result with the field parses.
   - A result without it parses.
   - A negative count fails, and so does an unknown `matchedBy`.

   Run them; they fail.
2. **Implement** the field exactly as the spec's Surface gives it. The tests go green.
3. Lint and type-check, then run the root `npm run build`.

**Done when:** the three cases pass and no other package's type-check moves.

**Risk:** none. The field is optional.

---

## Slice 2 — the writer counts filled and added, and resolves target labels

**Files**

- Edit: `apps/api/src/services/bulk-transform.service.ts`.
  - `UpsertSuccessesResult` changes: `rowsUpserted` is removed, and `recordsAdded` and `recordsFilled` are added.
  - The statement gets `(xmax = 0) AS "inserted"`, the `wide_rows` data-modifying CTE, and the outer count `SELECT`.
  - Add `targetLabels(organizationId, ids)`.
- New: `apps/api/src/__tests__/__integration__/services/bulk-transform-writes-by-target.integration.test.ts`.
- Edit: the tests that read or mock `rowsUpserted`. Today they are `bulk-transform.processor.test.ts` (a mock) and the `bulk-transform-smoke-a`, `-smoke-c` and `-multi-write` integration tests (assertions). Each moves to `recordsAdded` / `recordsFilled`, asserting the real split where the fixture makes it known.

**Steps**

1. **Tests (spec, api integration: 5 cases).**
   - The target holds `row-1` to `row-3`, and the keys are `row-1`, `row-2` and `L-9`: 2 filled, 1 added. The wide row holds the written value for all three.
   - Every key matches: 3 filled, 0 added.
   - A duplicate key in the batch counts once.
   - A soft-deleted match counts as added.
   - `targetLabels` returns the org's labels and leaves out another org's id.

   Run them; they fail.
2. **Implement** the CTE change and `targetLabels`. Add a comment pinning the `xmax = 0` idiom. The tests go green.
3. Run `bulk-transform-provenance`, `bulk-transform-multi-write` and `bulk-transform-smoke-a/-c` (integration), which exercise the same statement. Then lint and type-check.

**Done when:** the 5 new cases pass, and the existing bulk-transform integration files pass with only the `rowsUpserted` assertions changed.

**Risk:** the wide insert moves into a CTE. Postgres runs data-modifying CTEs whether or not the outer query references them. The existing wide-row assertions in the provenance and smoke tests hold this.

---

## Slice 3 — the processor folds the counts into `writesByTarget`

**Files**

- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`.
  - `FanOutResult.writes` is set per target after a successful call.
  - Add `WritesAccumulator`, with `absorb` and `async toResult(organizationId)`. `toResult` catches a label-read failure and falls back to ids.
  - The three loops (:286, :505, :694) each absorb their batch and await `toResult` before `finalize`.
  - `finalize` accepts `writesByTarget`.
- Edit: `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`.

**Steps**

1. **Tests (spec, api unit processor: 6 cases).**
   - Two batches sum per target.
   - A self-target entry is `record` with 0 added.
   - When one target throws, it has no entry and its sibling keeps its counts.
   - A missing label, and a throwing label read, both fall back to the id.
   - The paged SQL and whole-source loops both carry the field.
   - A run that writes nothing has no field.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check.

**Done when:** the 6 cases pass, and the job result in the existing processor tests is unchanged apart from the new field.

**Risk:** the whole-source loop builds its result inside a spread (`...finalize({...})` at :744). Await `toResult` before that object literal.

---

## Slice 4 — the hook and the job report name each target's counts

**Files**

- Edit: `apps/api/src/queues/jobs.worker.ts`. `runBulkTransformTerminalHook` passes `writesByTarget`.
- Edit: `apps/api/src/services/portal.service.ts`.
  - `notifyJobTerminal`'s `terminal.writesByTarget?` is added.
  - The completed-report clauses and the added sentence are added, exactly as the spec words them.
- Edit: `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` and `apps/api/src/__tests__/queues/jobs.worker.test.ts`.

**Steps**

1. **Tests (spec: notify 5 cases, worker 1).**
   - Notify: a key entry with an added count gives the clause and the sentence.
   - Notify: filled only gives the clause and no sentence.
   - Notify: two targets are joined with `"; "`.
   - Notify: record-only, or an absent field, keeps today's exact text.
   - Notify: cancelled ignores the field.
   - Worker: the hook passes the field through.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check.

**Done when:** all 6 cases pass. The #1423 replay test (`mark-job-report-messages.integration`) still passes, since the report is still one text block that carries `jobReport`.

**Risk:** the report text is what the model replays. The exact strings come from the spec; change the spec first, never just the test.

---

## Slice 5 — the progress block shows a line per target

**Files**

- Edit: `apps/web/src/components/BulkJobProgressBlock.component.tsx`.
  - `State.writesByTarget` is added, and the reducer's `terminal` action carries it.
  - In the container: the `snapshot` listener passes the field, and the `update` listener dispatches `terminal` on a terminal status.
  - In the `…UI`: the per-target `<ul>`.
- Edit: `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`. The block has no stories file, and this slice doesn't add one.

**Steps**

1. **Tests (spec, web: 5 cases).**
   - The reducer keeps the field, and an absent field keeps the previous value.
   - The UI renders one line per target when one is `key`.
   - The UI renders no list for record-only or running.
   - A terminal `update` event with a result dispatches the lines.
   - axe passes.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check, then run `lint:web-bundle`.

**Done when:** the 5 cases pass and the block's existing tests are unchanged.

**Risk:** a terminal `update` now dispatches `terminal`. The reducer only overwrites counters a payload carries, so repeating the terminal dispatch from the snapshot is harmless. The existing "snapshot backfills counts" test holds this.

---

## Slice 6 — the tool contract, the mirror, the budget and Help

**Files**

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`. Change the `description` (the keyed-write sentence, plus the #1424 window clause) and the `keyField` describe.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`. The mirror gets the same words in both places.
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`. Set the new budget with the comment `// #1422: the keyed-write sentence`.
- Edit: `packages/core/src/content/troubleshooting.util.ts`. Add the new entry with its aliases.
- Edit: tests: a description assertion (in the tool's test file, or `tools.service.test.ts`) and `packages/core/src/__tests__/content/help-findability.test.ts`.

**Steps**

1. **Tests (spec, tool 1 and core content 1).**
   - The description contains the keyed-write sentence and the `row-2` clause.
   - "duplicate records after transform" finds the troubleshooting entry.

   Run them; they fail.
2. **Implement** the wording and the entry.
   - Run the prefix-budget test, and set the budget to the measured size plus 10%, rounded up to 50.
   - Run `builtin-toolpack-schema-parity.test.ts` and the `permission-copy` guards, which scan core content.
3. Lint and type-check, then run the root `npm run build`.

**Done when:** both cases pass, along with the budget, parity and copy guards.

**Risk:** the budget can't be measured until the wording is final, so set it last in the slice.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `writesByTarget` schema and the release note | core model tests, root build |
| 2 | `xmax` counts and `targetLabels` | new integration file; existing bulk-transform integration tests |
| 3 | processor fold over all three loops | processor unit tests |
| 4 | hook and report wording | notify and worker tests; #1423 replay test |
| 5 | progress block lines, live and on reload | block tests, axe, bundle budget |
| 6 | tool description, mirror, budget, Help | description, findability, budget and parity guards |

## Cross-slice notes

- **`rowsUpserted` removal (slice 2):** grep every reference first. A mock that still returns it would type-check if it's typed loosely, and that would hide the missing counts until slice 3's tests.
- **Docs in sync:** the spec's documentation surfaces are all covered here: the tool description and mirror (slice 6), Help troubleshooting (slice 6) and the release note (slice 1). The prompt in `system.prompt.ts` doesn't change, because the rule about how to call the tool lives in the tool's description.
- **Smoke:** after slice 6, run `/smoke 1422` to turn the spec's acceptance criteria into `docs/TRANSFORM_REPORTS_ADDED_RECORDS.smoke.md`. The walk needs a target whose `source_id`s are `row-N`; the 1421 walk's `ledger` file import is one.
- **Branch base:** the branch was cut before #1421 merged. Neither touches the same files, so a merge from `main` before the walk is enough.

## Next step

Once the discovery, spec and plan are confirmed, implementation starts on this branch with slice 1, tests first, one commit per slice.
