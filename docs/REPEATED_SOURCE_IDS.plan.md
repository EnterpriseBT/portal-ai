# Repeated source ids in a sync — Plan

**Counts the rows whose ID repeated within a REST API sync in their own bucket, carries them on the job result, and warns about them in the sync summary and Job detail. TDD-sequenced.**

Spec: `docs/REPEATED_SOURCE_IDS.spec.md`. Discovery: `docs/REPEATED_SOURCE_IDS.discovery.md`. Issue: #1308. Builds on #1164's truncation entry and #440's batched writer.

There are 4 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1308-repeated-source-ids`**, in one PR.

Run tests from each package (never raw jest):

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests (`--testPathPattern`).
4. Run `npm run lint && npm run type-check` at the boundary, and the root `npm run build` after the core slice.
5. Move to the next slice.

Sequencing rationale:
- **Slice 1** comes first because it's the contract every later slice imports: the core schemas and types.
- **Slice 2** is where the bug actually gets fixed, and it needs only slice 1's type.
- **Slice 3** makes the result visible where users see a sync finish, and needs slices 1 and 2's result shape.
- **Slice 4** reuses slice 3's note in Job detail and adds the Help copy, so it comes last.

---

## Slice 1 — Core result schemas

Adds `RepeatedSourceIdsSchema`, the optional `recordCounts.repeated`, and `repeatedSourceIds` to `ConnectorSyncResultSchema`. Also documents `recordsImported` as "fetched".

**Files**

- Edit: `packages/core/src/models/job.model.ts` (the schema, its type, the barrel export).
- Edit: `packages/core/src/models/api-connector.model.ts` (the `recordsImported` doc comment).
- Edit: `packages/core/src/__tests__/models/job.model.test.ts`.
- New: `release-notes/unreleased/1308-repeated-source-ids.md` (`kind: fix`, the spec's sentence). It goes here because this is the first slice to change shipped source.

**Steps**

1. **Tests (spec: Core, ≈5).** Write cases for:
   - a result carrying both fields parses;
   - a result without them parses;
   - an empty array, a zero `repeated` and a missing `idField` are each rejected.

   Run them and see them fail.
2. **Implement** the schema and type exactly as the spec's Surface pins them. Green.
3. Run lint and type-check in core, then the root `npm run build`, since a core model change ripples into web and site typed fixtures.

**Done when:** the core model tests pass, the root build is green, and nothing consumes the new fields yet.

**Risk:** none. The change is additive and optional.

---

## Slice 2 — The writer counts repeats; the sync reports them

`flush()` classifies repeats within a batch and across batches. Each endpoint returns `repeated` and `fetched`, and the run sums `recordCounts.repeated` and lists `repeatedSourceIds`.

**Files**

- Edit: `apps/api/src/db/repositories/entity-records.repository.ts` (`findBySourceIdsForSync` selects `syncedAt`).
- Edit: `apps/api/src/adapters/rest-api/rest-api.adapter.ts`:
  - `lastPerSourceId` returns `{ rows, dropped }`, and its comment is corrected;
  - `UpsertContext.counts` and the counts bag gain `repeated`;
  - the `flush()` classification order follows the spec;
  - `syncOneEndpoint` returns `repeated` and `fetched`;
  - run aggregation, the result, and the completed log line.
- Edit: `apps/api/src/adapters/adapter.interface.ts`.
- Edit (tests):
  - `apps/api/src/__tests__/adapters/rest-api/sync-record-writer.test.ts`;
  - `apps/api/src/__tests__/adapters/rest-api/rest-api.adapter.test.ts`;
  - `apps/api/src/__tests__/__integration__/connectors/rest-api.paginated.integration.test.ts`;
  - the entity-records repository integration test (it asserts `syncedAt` is returned).

**Steps**

1. **Tests (spec: API writer ≈8, adapter ≈4, integration ≈3).**
   - **Writer** (`flush()` on its own):
     - a repeat within a batch, and the NUL-collision case gaining `repeated`;
     - a repeat across batches, both with different data and identical (no upsert, no `bulkUpdateSyncedAt`);
     - a prior from an earlier sync still counts as `updated` or `unchanged`;
     - a row first seen `unchanged` this run, then repeated;
     - the counts contract: `created + updated + unchanged + repeated` equals the rows added;
     - a synthetic id never repeats.

     The writer tests mock `findBySourceIdsForSync`, so their prior rows gain `syncedAt`. The cross-batch cases make the mock return the row this run wrote, with `syncedAt` equal to `runStartedAt`.
   - **Adapter** (the sync's result):
     - a sync whose ids repeat returns both fields;
     - a clean sync returns `repeated: 0` and no entries;
     - two endpoints, one of them repeating;
     - a truncated sync with repeats carries both `truncated` and `repeatedSourceIds`.
   - **Integration** (real Postgres):
     - 3 pages where page 3 repeats page 1's ids → `created 4, repeated 2`, 4 rows stored with page 3's data;
     - a second sync of the same data → `unchanged 4, repeated 2`;
     - the repository returns `syncedAt`.

   Run them and see them fail.
2. **Implement** in the spec's order: the repository select, then `lastPerSourceId`, then the `flush()` classification, then the endpoint return, then aggregation and the result. Green.
3. Run lint and type-check in the API.

**Done when:** all API cases pass, the counts contract holds, and existing writer and adapter tests pass unchanged apart from the added `repeated` assertions.

**Risk:**
- **Existing tests assert exact `recordCounts` objects** with `toEqual`. Adding `repeated: 0` turns them red. Update each one to include `repeated: 0`, and compare test names before and after so no test is dropped.
- **The cross-batch case needs `SYNC_WRITE_BATCH_SIZE` small.** If the constant isn't injectable, the writer tests drive more than 1,000 rows through `add()`, and the integration case uses enough rows to cross a batch. Pick whichever the existing tests already do.

---

## Slice 3 — Web: parse, the sync feedback panel, the notes

The panel names repeats and renders the new note as a warning, and the limit note says "fetched".

**Files**

- Edit: `apps/web/src/utils/use-connector-instance-sync.util.ts`:
  - `SyncRecordCounts.repeated`;
  - `extractRepeatedSourceIds`;
  - the state field.
- New: `apps/web/src/components/SyncRepeatedIdsNote.component.tsx` (`formatRepeatedSourceIds`, `SyncRepeatedIdsNoteUI`), plus its stories.
- Edit: `apps/web/src/components/ConnectorInstanceSyncFeedback.component.tsx` (the count sentence, the note, warning severity, the new prop; the container wires the prop), plus its stories.
- Edit: `apps/web/src/components/SyncTruncationNote.component.tsx` ("fetched").
- Edit (tests):
  - `apps/web/src/__tests__/use-connector-instance-sync.util.test.tsx`;
  - new `apps/web/src/__tests__/SyncRepeatedIdsNote.test.tsx`;
  - `ConnectorInstanceSyncFeedback.test.tsx`;
  - `SyncTruncationNote.test.tsx`.

**Steps**

1. **Tests (spec: web parser ≈3, note ≈5, feedback ≈4, limit note ≈2).** Each component test asserts `expectNoAxeViolations`. Run them and see them fail.
2. **Implement** in order: the parser, then the note component, then the panel, then the limit-note copy. Green.
3. Run lint and type-check in web.

**Done when:**
- the web cases pass;
- a sync result with repeats renders the warning panel in Storybook;
- a clean result reads exactly as before.

**Risk:**
- Another file may assert the exact "Sync complete: …" sentence. Grep for it and update it, since a clean sync's sentence doesn't change.
- `component-axe.guard` requires the new component's own test file, which this slice adds.

---

## Slice 4 — Job detail summary and Help

Job detail shows a "Sync summary" for a connector sync. Help explains the merge and the fix.

**Files**

- New: `apps/web/src/components/SyncResultSummary.component.tsx` (`SyncResultSummaryUI`), its test (with axe) and stories.
- Edit: `apps/web/src/views/JobDetail.view.tsx` and `apps/web/src/__tests__/JobDetailView.test.tsx`.
- Edit: `apps/web/src/workflows/RestApiConnector/ApiEndpointForm.component.tsx` (the ID field helper text), plus any test that asserts the old text.
- Edit: `packages/core/src/content/troubleshooting.util.ts` (the new entry), `packages/core/src/content/faq.util.ts` (the merge sentence), and `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts`.

**Steps**

1. **Tests (spec: summary ≈3, Job detail ≈3, findability ≈1 fixture block).**
   - Job detail:
     - "Sync summary" appears for a `connector_sync` with repeats;
     - it's absent for a clean one and for another job type;
     - the Result JSON stays.
   - The five paraphrases find the new entry.

   Run them and see them fail.
2. **Implement** the summary component, the Job detail wiring, the Help entry and FAQ sentence, and the helper text. Green.
3. Run lint and type-check in web and core, and the root `npm run build` (the core content changed).

**Done when:**
- every spec test case passes;
- the Help search finds the entry;
- `npm run lint:release-notes` passes.

**Risk:** the help-findability ranking. A paraphrase that misses gets an alias, never a looser test.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core schemas + release note | core tests, root build |
| 2 | Writer classification, adapter result, repository column | API unit + integration, counts contract |
| 3 | Web parser, panel, repeated-ID note, "fetched" | web tests with axe |
| 4 | Job detail summary, Help, helper text | web + core tests, findability, root build |

## Cross-slice notes

- **Release note:** slice 1 adds it (the first shipped-source change), so `lint:release-notes` passes from the first commit.
- **Documentation sync:**
  - troubleshooting (a new user-visible outcome) and FAQ (what a sync does), in slice 4;
  - the ID field's helper text (a workflow input's meaning), in slice 4;
  - the limit note's copy, in slice 3.
  - No tool, agent prompt, egress or accessibility conformance (ACR) surface changes.
- **Rebuild core** after slices 1 and 4 before any local smoke (the dev servers run core's built output).
- **Test-name diff:** slices 2 and 3 edit existing assertions in bulk. List the test names before and after each edit so none is silently dropped.

## Next step

Implementation begins on `fix/1308-repeated-source-ids` with slice 1, tests first and one commit per slice, once this plan is confirmed.
