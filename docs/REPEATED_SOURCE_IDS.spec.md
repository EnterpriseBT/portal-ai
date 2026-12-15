# Repeated source ids in a sync — Spec

Pins how a REST API sync counts rows whose ID repeated within the run, the two additive result fields that carry them, and where the user sees them. Discovery: `docs/REPEATED_SOURCE_IDS.discovery.md`. Issue: [#1308](https://github.com/EnterpriseBT/portal-ai/issues/1308).

## Key decisions (flag for review)

1. **Accounting only.** What's stored doesn't change: the last row for an id wins, as today. A repeat whose data differs is still written. An identical one is skipped, with no `syncedAt` bump, which is harmless because its first occurrence already bumped it.
2. **How a repeat is detected:**
   - Within a write batch: the rows `lastPerSourceId` drops.
   - Across batches: a prior row whose `syncedAt === runStartedAt`.
   - Memory stays flat at any sync size. A retried attempt or a stall re-delivery has a new `runStartedAt`, so an earlier pass's rows are never repeats.
3. **A repeat counts once per extra row, not per id**, so `created + updated + unchanged + repeated` equals the object rows handed to the writer ("fetched"). Non-object records are in neither side.
4. **`repeated` is optional in core and always sent by the REST sync** (0 included). `repeatedSourceIds` is present only for endpoints with a repeat.
5. **The warning shows on any repeat**, in neutral wording, in the sync feedback panel and in Job detail. It isn't stored on the connector.
6. **`recordsImported` keeps its name.** Its copy becomes "fetched" and its meaning is documented.

## Scope

### In scope
- The REST (and GraphQL, which runs through it) sync writer's classification and result.
- Core result schemas.
- The web counts parser, sync feedback panel, limit-note copy, and a Job detail summary for `connector_sync`.
- Help: troubleshooting, FAQ, ID field helper text, release note.

### Out of scope
- Changing what's stored (first-wins, keeping every row).
- The layout-plan commit's deliberate field-wise merge (Sheets, Excel).
- Storing the warning on the connector.
- Suggesting a better ID field.

## Surface

### Core — `packages/core/src/models/job.model.ts`

```ts
export const RepeatedSourceIdsSchema = z.object({
  connectorEntityId: z.string(),
  /** The endpoint's label at sync time. */
  entityLabel: z.string(),
  /** The endpoint's ID field: the field whose values repeated. */
  idField: z.string(),
  /** Rows that shared an ID with an earlier row in this sync (per extra row). */
  repeated: z.number().int().positive(),
  /** Object rows this endpoint handed to the writer this sync. */
  fetched: z.number().int().positive(),
});
export type RepeatedSourceIds = z.infer<typeof RepeatedSourceIdsSchema>;
```

`ConnectorSyncResultSchema` changes:
- `recordCounts` gains `repeated: z.number().int().nonnegative().optional()`.
- A new field: `repeatedSourceIds: z.array(RepeatedSourceIdsSchema).min(1).optional()`, documented as "#1308: endpoints whose ID field repeated within this sync. Absent when none."

Both are exported from the models barrel.

### Core — `packages/core/src/models/api-connector.model.ts`

`SyncTruncationSchema.recordsImported` gets a doc comment: "Records fetched from upstream before the limit stopped the sync. Rows that shared an ID are merged, so fewer may be stored." The field name and shape are unchanged.

### API — `apps/api/src/adapters/adapter.interface.ts`

`SyncInstanceResult.recordCounts` gains `repeated?: number`, and the result gains `repeatedSourceIds?: RepeatedSourceIds[]` (the type comes from core).

### API — `apps/api/src/db/repositories/entity-records.repository.ts`

`findBySourceIdsForSync` selects and returns `syncedAt` too. The return type becomes `Pick<EntityRecordSelect, "id" | "sourceId" | "checksum" | "created" | "createdBy" | "syncedAt" | "updated">`. `updated` tells the writer whether this run rewrote a row or only re-stamped it (code review).

### API — `apps/api/src/adapters/rest-api/rest-api.adapter.ts`

- **`UpsertContext.counts`** (`:825`) and `syncOneEndpoint`'s `counts` bag (`:541`) gain `repeated: number`, starting at 0. `syncOneEndpoint`'s return type (`:511`) gains `repeated: number` and `fetched: number`, both returned on both paths (`:722`, `:757`).
- **`fetched`** is `created + updated + unchanged + repeated`, computed at return.
- **`lastPerSourceId(batch)`** returns `{ rows: PendingRecord[]; dropped: number }`.
  - `flush()` adds `dropped` to `ctx.counts.repeated`.
  - The log line `rest-api.sync.duplicate-source-ids` stays.
  - The doc comment is corrected: a repeat across batches is counted by `flush()`.
- **`flush()` classification**, in order, for each row `p` of the deduplicated batch, with `prior` = the stored row for `p.sourceId`:
  1. `prior && prior.syncedAt === ctx.runStartedAt` → `repeated++`. If `prior.checksum !== p.checksum`, upsert `p` (last wins) and mirror it, and if `(prior.updated ?? 0) < ctx.runStartedAt` (an earlier batch counted it `unchanged` and only re-stamped it) move one count from `unchanged` to `updated`, since the stored record changed. If the checksum matches, skip it.
  2. `prior && prior.checksum === p.checksum` → `unchanged++` (as today).
  3. Otherwise → upsert, then `updated++` if there's a prior, else `created++` (as today).
- **Run aggregation** (`:320-334`) sums `totalRepeated`, and for each endpoint with `repeated > 0` and a non-empty `endpoint.config.idField` pushes `{ connectorEntityId, entityLabel, idField, repeated, fetched }`. The synthetic-id path can't repeat.
- **The result** (`:363`) sets `recordCounts.repeated: totalRepeated` always, and `repeatedSourceIds` when non-empty. The `rest-api.sync.completed` log line includes `repeated`.

### Web — `apps/web/src/utils/use-connector-instance-sync.util.ts`

- `SyncRecordCounts` gains `repeated: number`. `extractRecordCounts` reads it when it's a number, else 0. The four required fields are unchanged.
- New `extractRepeatedSourceIds(result): RepeatedSourceIds[] | null` parses with `z.array(RepeatedSourceIdsSchema).min(1).safeParse` (as `extractTruncations` does), surfaced on `ConnectorInstanceSyncState` as `repeatedSourceIds`.

### Web — new `apps/web/src/components/SyncRepeatedIdsNote.component.tsx`

Pure UI, following the shape of `SyncTruncationNote`:
- `formatRepeatedSourceIds(r: RepeatedSourceIds): string` returns: `` `${label}: ${repeated} of ${fetched} rows fetched shared an ID (${idField}) with another row in this sync, so ${fetched - repeated} records were kept, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform.` ``
  - `label` is `entityLabel.trim() || "An endpoint"`.
  - Numbers are formatted with `toLocaleString("en-US")`.
  - "1 row" and "1 record" are singular.
- `SyncRepeatedIdsNoteUI({ repeatedSourceIds })` renders a `Stack` of `Typography variant="body2"`, one per entry, under a `subtitle2 component="p"` heading "Rows with repeated IDs were merged".

### Web — `ConnectorInstanceSyncFeedback.component.tsx`

- **The count sentence** on both the success and the replay-warning branches appends `, ${repeated} repeated` after "removed" when `repeated > 0`, reading "Sync complete: 8659 added, 0 updated, 0 unchanged, 0 removed, 16341 repeated".
- **With `repeatedSourceIds` present**, the success alert renders `SyncRepeatedIdsNoteUI` under the truncation note. The panel's severity becomes `warning`, as the replay-warning branch does, since the user should read it.
- **The props** gain `repeatedSourceIds: RepeatedSourceIds[] | null`, wired from the container.

### Web — `SyncTruncationNote.component.tsx`

"N records imported" becomes "N records fetched" (singular "record fetched"). Nothing else changes.

### Web — `JobDetail.view.tsx` and a new `apps/web/src/components/SyncResultSummary.component.tsx`

`SyncResultSummaryUI({ truncations, repeatedSourceIds })` is pure UI. It renders `SyncTruncationNoteUI` and `SyncRepeatedIdsNoteUI` for whichever is non-empty, and renders nothing when both are empty.

`JobDetail` handles `connector_sync` with `ConnectorSyncResultSchema.safeParse(result)`:
- **On success**, it renders the summary in an outlined `PageSection` titled "Sync summary", above the "Result" section. The raw JSON stays.
- **On failure**, there's no summary.

### Help and copy

- **`packages/core/src/content/troubleshooting.util.ts`:** a new entry.
  - Symptom: "An API sync keeps fewer records than it fetched".
  - Cause: rows shared a value in the endpoint's ID field, so the sync kept one record per ID, the last row. Rows that are events about one thing (approaches, orders, readings) often do.
  - Fix: set an ID field that's different on every row, or build one in the transform (for example the thing's id plus a date). Changing an endpoint needs permission to edit its entity.
  - Aliases: "repeated id", "duplicate id", "fewer records than expected", "records missing after sync", "rows merged", "id not unique".
  - Related: the FAQ "What happens when I sync an entity?".
- **`packages/core/src/content/faq.util.ts:275`:** add the sentence "Rows that share an ID are merged into one record, and the sync summary says how many."
- **`ApiEndpointForm.component.tsx:511`:** the helper text becomes "A field whose value is different on every row, e.g. id. Leave empty for full replacement on each sync".
- **`release-notes/unreleased/1308-repeated-source-ids.md`**, `kind: fix`: "When rows from an API share an ID, the sync summary now says how many were merged and how to keep each row as its own record."
- **Help findability:** paraphrases for the new entry go in `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts`.

## Migration

None. No schema change: `syncedAt` already exists and is written on every sync touch.

## Seed

None.

## TDD test plan

Run per package with `npm run test:unit` / `npm run test:integration` (never raw jest).

### Core — `packages/core/src/__tests__/models/job.model.test.ts` (≈5)
- A result with `recordCounts.repeated` and `repeatedSourceIds` parses.
- A result without either parses (old rows).
- An empty `repeatedSourceIds`, a zero `repeated` in an entry, and a missing `idField` are each rejected.

### API — `apps/api/src/__tests__/adapters/rest-api/sync-record-writer.test.ts` (≈8)
- Within a batch: 3 rows, 2 sharing an id → `created 2, repeated 1`; the last row's data is written (the existing case gains the `repeated` assertion).
- The NUL-collision case: `repeated 1`, `nulStrippedValues 1`.
- Across batches (batch size forced to 2):
  - A repeat with different data → `repeated 1`, `updated 0`, and the row is upserted with the later data.
  - An identical repeat → `repeated 1`, `unchanged 0`, no upsert and no `bulkUpdateSyncedAt` for it.
- A prior from an earlier sync (`syncedAt < runStartedAt`) still counts as `updated` / `unchanged`.
- A row that was `unchanged` earlier in this run (its `syncedAt` bumped), then repeated in a later batch → `repeated`.
- The same, but the repeat changes the data → `updated 1, unchanged 0, repeated 1`; a further change once rewritten moves nothing. A stored row with no `updated` stamp counts as one this run didn't write.
- **Counts contract:** for a mixed stream, `created + updated + unchanged + repeated` equals the object rows added.
- A synthetic id (no ID field) never repeats.

### API — `apps/api/src/__tests__/adapters/rest-api/rest-api.adapter.test.ts` (≈4)
- A sync whose pages repeat ids returns `recordCounts.repeated` and `repeatedSourceIds: [{ connectorEntityId, entityLabel, idField: "id", repeated, fetched }]`.
- A clean sync returns `repeated: 0` and no `repeatedSourceIds`.
- Two endpoints, one repeating → one entry.
- A truncated (`maxRecords`) sync with repeats reports both `truncated` and `repeatedSourceIds`.

### API — `apps/api/src/__tests__/__integration__/connectors/rest-api.paginated.integration.test.ts` (≈2)
- **Against real Postgres:** 3 pages of 2 rows where page 3 repeats page 1's ids with new data → `created 4, repeated 2`, 4 stored rows carrying page 3's data. Fetched (6) equals the sum.
- **A second sync of the same data** → `unchanged 4, repeated 2`, with no repeats carried over from the first run.

### API — `entity-records.repository` integration (≈1)
- `findBySourceIdsForSync` returns `syncedAt`, in its existing integration test file.

### Web — `apps/web/src/__tests__/use-connector-instance-sync.util.test.tsx` (≈3)
- `repeated` is read when present and defaults to 0 when absent.
- `repeatedSourceIds` is parsed when valid and null when malformed or absent.

### Web — `apps/web/src/__tests__/SyncRepeatedIdsNote.test.tsx` (new, ≈5)
- The sentence for one entry, with plural and singular forms.
- A blank label falls back to "An endpoint".
- Numbers are grouped ("16,341").
- Renders one line per entry; axe passes.

### Web — `ConnectorInstanceSyncFeedback.test.tsx` (≈4)
- "…, 16341 repeated" appears only when `repeated > 0`.
- The note renders with `repeatedSourceIds`, and the alert is a warning then.
- There's no note or "repeated" on a clean sync.
- Axe passes with the note.

### Web — `SyncTruncationNote.test.tsx` (≈2, updated)
- "records fetched" and "record fetched" replace "imported".

### Web — `SyncResultSummary.test.tsx` (new, ≈3) and `JobDetailView.test.tsx` (≈3)
- The summary renders each note, and nothing when both are empty; axe passes.
- Job detail shows "Sync summary" for a `connector_sync` with repeats, none for a clean one or another job type, and keeps the Result JSON.

### Core — Help findability (≈1 fixture block)
- The paraphrases "sync kept fewer records than fetched", "duplicate ids in api", "rows merged during sync", "why are records missing after sync" and "id field not unique" each find the new entry (`help-findability.test.ts`).

**Totals ≈ 41 cases** (core 6, api 15, web 20).

## Acceptance criteria

- [ ] A sync whose rows repeat ids reports `recordCounts.repeated`, and `created + updated + unchanged + repeated` equals the rows fetched, for repeats within a batch and across batches.
- [ ] A sync into an empty entity reports no `updated` or `unchanged` caused by its own repeats.
- [ ] What's stored is unchanged from today: one record per ID, the last row's data.
- [ ] A clean sync reports `repeated: 0` and no `repeatedSourceIds`; its summary reads exactly as today.
- [ ] The sync feedback panel names the repeats, the endpoint, its ID field and the fix, as a warning.
- [ ] Job detail for a connector sync with repeats shows a "Sync summary" with the same note; its raw Result stays.
- [ ] The limit note says "fetched".
- [ ] Help → Troubleshooting finds the new entry for "duplicate ids" and "rows merged"; the ID field's helper text asks for a value that's different on every row.
- [ ] Results stored before this change still parse and render.

## Risks & rollback

- **A wrong `syncedAt` comparison** would miscount (for example a number against a bigint string). The column is `bigint` mapped to `number` (as `runStartedAt` is); the integration test against real Postgres pins it.
- **Skipping an identical cross-batch repeat** drops a redundant `syncedAt` bump. The first occurrence already set it to `runStartedAt`, so the reap is unaffected. The integration test's second sync reaps nothing.
- **Counts change meaning for existing users:** "updated" on a feed with repeats drops and "repeated" appears. This is the fix, and it's named in the release note.
- **Rollback:** revert the PR. The result fields are additive and optional, so results written meanwhile still parse.

## Files touched

- Edit: `packages/core/src/models/job.model.ts`, `packages/core/src/models/api-connector.model.ts` (doc comment), `packages/core/src/content/troubleshooting.util.ts`, `packages/core/src/content/faq.util.ts`, `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts`, `packages/core/src/__tests__/models/job.model.test.ts`.
- Edit: `apps/api/src/adapters/adapter.interface.ts`, `apps/api/src/adapters/rest-api/rest-api.adapter.ts`, `apps/api/src/db/repositories/entity-records.repository.ts`, and tests: `sync-record-writer.test.ts`, `rest-api.adapter.test.ts`, `rest-api.paginated.integration.test.ts`, the entity-records repository integration test.
- New: `apps/web/src/components/SyncRepeatedIdsNote.component.tsx`, `apps/web/src/components/SyncResultSummary.component.tsx`, their tests and stories.
- Edit: `apps/web/src/utils/use-connector-instance-sync.util.ts`, `apps/web/src/components/ConnectorInstanceSyncFeedback.component.tsx` (+ stories), `apps/web/src/components/SyncTruncationNote.component.tsx`, `apps/web/src/views/JobDetail.view.tsx`, `apps/web/src/workflows/RestApiConnector/ApiEndpointForm.component.tsx`, and their tests.
- New: `release-notes/unreleased/1308-repeated-source-ids.md`.

## Next step

`docs/REPEATED_SOURCE_IDS.plan.md` sequences this as four TDD slices on `fix/1308-repeated-source-ids`:
1. Core schemas.
2. The writer's classification, the adapter's result, and the repository column, with the release note.
3. Web parser, panel, notes and limit-note copy.
4. Job detail summary and Help.
