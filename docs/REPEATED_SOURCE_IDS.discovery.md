# Repeated source ids in a sync — Discovery

**Issue:** [EnterpriseBT/portal-ai#1308](https://github.com/EnterpriseBT/portal-ai/issues/1308)

**Why this exists.** A REST API sync keys each row by the endpoint's ID field. When that field isn't unique per row (an asteroid id on a feed of close approaches, a customer id on a feed of orders), rows sharing an id are merged and the last one wins. The merge itself is reasonable: one source id is one record. What's wrong is that nobody is told.

The issue's NASA sync fetched 25,000 rows and stored 8,659. Its result read as normal activity on an empty entity:
- 12,546 "updated" (repeats from an earlier write batch of the same run);
- 85 "unchanged" (identical repeats);
- 3,710 rows in no count at all (repeats within one batch, dropped before counting).

The user saw fewer records than asked for, with skewed data and no cause given. This is the sync accounting that makes repeats visible: a count of their own, an honest "fetched" in the limit note, and a warning that names the ID field and the fix.

## The current shape

### Write path (`apps/api/src/adapters/rest-api/rest-api.adapter.ts`)

| Piece | Location | Note |
|---|---|---|
| `deriveSourceId` | `:184-195` | `String(record[idField])`, or a synthetic `api:<generationKey>:<index>` with no ID field. No uniqueness check |
| `lastPerSourceId` | `:919-931` | One row per id within a batch, the last winning (Postgres refuses one `ON CONFLICT` touching a row twice, SQLSTATE 21000; also #805's ids that collide after NUL stripping). Logs `rest-api.sync.duplicate-source-ids`; the dropped rows reach no count. Its comment says repeats across batches "need nothing", which is the bug's other half |
| `createSyncRecordWriter` / `flush()` | `:933-1071` | Batches of `SYNC_WRITE_BATCH_SIZE` (1,000, `:875`). `flush()` reads priors through `findBySourceIdsForSync`, then: same checksum → `unchanged` and `syncedAt` bumped; else upsert with `syncedAt: runStartedAt` and `updated` (prior) or `created` |
| Run watermark | `:244` | `runStartedAt`, shared by the run's endpoints; every row this run touches carries it as `syncedAt` |
| Aggregation and result | `:320-334`, `:363-367` | Per-endpoint counts summed into `recordCounts {created, updated, unchanged, deleted}`; `truncated`, `nulStrippedValues`, `mirrorDegraded` spread after |
| Rows handed to the writer | `counts.recordIndex` | Every record handed to `add()`, including the skipped non-objects |

`findBySourceIdsForSync` (`apps/api/src/db/repositories/entity-records.repository.ts:654`) selects `id, sourceId, checksum, created, createdBy` and not `syncedAt`. `upsertManyBySourceId` (`:177-210`) classifies nothing; the writer does.

### Result contract

| Piece | Location |
|---|---|
| `SyncInstanceResult.recordCounts` (API) | `apps/api/src/adapters/adapter.interface.ts:41-47` |
| `ConnectorSyncResultSchema` (core) | `packages/core/src/models/job.model.ts:190-249` |
| `SyncTruncationSchema` (`recordsImported`, which counts records admitted from upstream, not stored) | `packages/core/src/models/api-connector.model.ts:398-412`; also backs `connector_instances.last_sync_truncation` |
| `PageBudget.records` (feeds `recordsImported`) | `apps/api/src/adapters/rest-api/pagination/budget.ts:120-143`, `:160` |

### Web surfaces

| Surface | Location |
|---|---|
| "Sync complete: N added, … removed" panel | `apps/web/src/components/ConnectorInstanceSyncFeedback.component.tsx:203-208` |
| Counts parser (exactly four numeric fields) | `apps/web/src/utils/use-connector-instance-sync.util.ts:15`, `:48-66` |
| Limit note ("N records imported") | `apps/web/src/components/SyncTruncationNote.component.tsx:20-33` |
| Connector page (last sync's limit note) | `apps/web/src/views/ConnectorInstance.view.tsx:533-537`, `:727` |
| Job detail (result shown as raw JSON) | `apps/web/src/views/JobDetail.view.tsx:176-180` |
| ID field helper text ("e.g. id — leave empty for full replacement on each sync") | `apps/web/src/workflows/RestApiConnector/ApiEndpointForm.component.tsx:508-511` |

### Other connectors

- Google Sheets and Excel run through the layout-plan commit, which **deliberately** merges repeated source ids field-wise, since regions overlap (`layout-plan-commit.service.ts:862-880`).
- File upload keys by row index, so it never repeats (`record-import.util.ts:167`).
- GraphQL runs through the REST adapter, so it is covered.

### Tests

- `sync-record-writer.test.ts:627-670` covers in-batch duplicates: the last wins, `created === 2`, the NUL-collision case, and one lookup per id.
- Nothing covers a repeat across batches.

## The design space

### Decision 1 — How a repeat is detected

- **A. From the prior row's `syncedAt`.** Within a batch, `batch.length − unique` (what `lastPerSourceId` already computes). Across batches, a prior whose `syncedAt === runStartedAt` was written (or bumped) by this run, so the row is a repeat.
  - Costs one more column in an existing select.
  - Memory stays flat at any sync size.
- **B. An in-memory `Set` of every id this run.** Exact and simple, but it grows with the sync: up to 1,000,000 records (the Max records ceiling) is tens of MB per endpoint on a 512 MB app-dev task.
- **C. A DB count afterwards** (`count(*) where syncedAt = runStartedAt` against rows fetched). Gives a total only, can't be split per endpoint before the reap, and costs another scan.

| | A | B | C |
|---|---|---|---|
| Memory | flat | O(rows) | flat |
| Per-endpoint | yes | yes | awkward |
| Extra DB work | one column | none | a count per endpoint |

**Lean: A.** The marker is already written on every row this run touches, unchanged ones included (they're bumped by `bulkUpdateSyncedAt`), so a cross-batch repeat is recognisable for free. A retried attempt uses a new `runStartedAt`, so rows from a failed earlier attempt count as updated or unchanged, which is right.

### Decision 2 — What happens to a repeat's data

- **A. Keep last-wins** (today's stored result) and only count it.
- **B. First-wins.**
- **C. Refuse the sync** past a share of repeats.

**Lean: A.** The data a user already has stays the same, and the fix is accounting. First-wins would silently change existing syncs, and refusing would break the legitimate case the issue's minimal repro shows (NASA sends each page's last day twice, and merging those is correct).

A cross-batch repeat with a different checksum is still written, since last wins, but counted as `repeated`, not `updated`.

### Decision 3 — Result shape

- **A. A fifth bucket, `recordCounts.repeated`, plus a per-endpoint `repeatedSourceIds: [{ connectorEntityId, entityLabel, idField, repeated, fetched }]`.**
  - The bucket makes `created + updated + unchanged + repeated` equal the object rows handed to the writer.
  - The per-endpoint entries name the ID field for the warning, the way `truncated` names its limit.
- **B. Only the bucket**, with the warning naming no field. A sync with several endpoints couldn't say which one repeats.
- **C. Only the per-endpoint entries.** The four counts still wouldn't add up.

**Lean: A.**
- `repeated` is optional in core's schema, so stored results and the Google Sheets / Excel path stay valid. The REST sync always sends it, 0 included, so its counts add up.
- `repeatedSourceIds` is absent when there are none, like `truncated`.
- The web parser accepts the fifth field and treats it as 0 when it's missing.

### Decision 4 — When to warn, and where

- **When:**
  - **A. On any repeat**, in wording that doesn't claim the ID is wrong.
  - **B. Past a share** (say 1% of rows fetched).
- **Where:**
  - **A. The sync feedback panel only.**
  - **B. The panel, plus the same note in Job detail** for a connector sync.
  - **C. B, plus persisting it on the connector**, like `lastSyncTruncation`.

**Lean: warn on any repeat (A), shown in the panel and Job detail (B).**
- **Why any repeat:** a threshold is arbitrary. The minimal repro's 11.5% is legitimate, and a 0.5% case could be the bug. Neutral copy covers both: "Items: 16,341 of 25,000 rows fetched shared an ID (`id`) with another row in this sync, so 8,659 records were kept, the last row for each ID. If each row should be its own record, set an ID field whose value is different on every row, or build one in the transform."
- **Why the panel and Job detail:** the issue asks for both. Job detail today shows the result as raw JSON, so it gets a small note component above the JSON for connector syncs: the limit notes and the repeat notes. That's the same rendering as the panel.
- **Why not persist it (C):** that needs a column and a migration for something the job already records. Job detail is one click from the connector's last sync.

### Decision 5 — The limit note's "imported"

`recordsImported` counts records admitted from upstream, which can be more than the records stored (the issue's 25,000 against 8,659).

- **A. Change the copy to "fetched"** and document the field.
- **B. Rename the field to `recordsFetched`.** Stored `last_sync_truncation` rows and old job results would need a read-side alias.

**Lean: A.** The name is internal and its meaning is now written down. A rename buys no user-visible change and needs a compatibility path for stored rows.

## Tradeoff comparison

| | D1 `syncedAt` marker | D2 last wins | D3 bucket + entries | D4 any repeat, panel + Job detail | D5 copy only |
|---|---|---|---|---|---|
| Changes stored data | No | No | No | No | No |
| Changes the result contract | No | No | Yes (additive) | No | No |
| Needs a migration | No | No | No | No | No |

## Recommendation

1. Add `syncedAt` to `findBySourceIdsForSync`'s select.
2. In `flush()`, count a prior whose `syncedAt === ctx.runStartedAt` as `repeated`, never `updated`/`unchanged`. A repeat whose checksum differs is still written (last wins); an identical one is skipped, with no `syncedAt` bump.
3. `lastPerSourceId` adds the rows it drops to `repeated`. Correct its comment, and keep the log line.
4. `UpsertCounts` gains `repeated`. Each endpoint reports `{ repeated, fetched }` (fetched = the object rows handed to the writer) with its ID field. The run sums `recordCounts.repeated` and lists `repeatedSourceIds` for endpoints with any.
5. Core: `recordCounts.repeated` is optional, nonnegative int. `RepeatedSourceIdsSchema` is `{ connectorEntityId, entityLabel, idField, repeated, fetched }`, and `ConnectorSyncResultSchema.repeatedSourceIds` is an optional, non-empty array. `SyncInstanceResult` mirrors both.
6. Web:
   - The counts parser accepts `repeated`.
   - "Sync complete" names it when nonzero ("…, 16,341 repeated IDs merged").
   - A `SyncRepeatedIdsNote` (pure UI, next to `SyncTruncationNote`) renders one sentence per endpoint, in the panel and in Job detail for `connector_sync`.
   - The limit note says "fetched".
7. Help and copy:
   - A troubleshooting entry: "An API sync keeps fewer records than it fetched".
   - An FAQ line on merging.
   - The ID field helper text says the value must differ on every row.
   - A release note.

## Open questions

1. **Should the synthetic id path (no ID field) ever count as repeated?** It can't: the id embeds the record index. **Lean:** no special case. A test pins it at 0.
2. **Should a repeat be counted per extra row or per id?** Per extra row: buckets then add up to rows fetched, which is the point. **Lean: per extra row.**
3. **Does "fetched" include non-object records the writer skips?** No: they're neither stored nor repeated, and counting them would break the sum. **Lean:** fetched = object rows. The skipped ones keep their existing debug log.

## Enterprise-scale considerations

- **Concurrency & correctness:** the marker relies on `runStartedAt` being unique per pass.
  - Two passes of one instance can't overlap (#460's session advisory lock).
  - A stall re-delivery is a new pass with a new `runStartedAt`.
  - **Lean:** sound. A test covers a re-run sync, whose rows from the previous run aren't counted as repeats.
- **Accuracy & auditability:** the job result is the record of truth for a run. After this, its buckets add up to the rows fetched, which they don't today. **Lean:** a counts-contract test asserts the sum.
- **Failure modes:** accounting only, with nothing that can fail a sync. A malformed stored `syncedAt` can't happen (`NOT NULL` on a written row). **Lean:** N/A beyond tests.
- **Scale & unbounded growth:** flat memory (D1-A); `repeatedSourceIds` has at most one entry per endpoint. **Lean:** no cap needed beyond the endpoint count.
- **Multi-tenancy:** N/A. Per instance, no cross-org reads.
- **Contract stability:** an additive result field, optional in core, so old results parse. The web tolerates its absence. **Lean:** no versioning needed.
- **Data lifecycle:** N/A. No retention change.

## What this doesn't decide

- **Changing what's stored** (first-wins, keeping every row). That's a different feature: "an endpoint whose rows are events" needs a generated id, which the transform already allows.
- **The layout-plan commit's field-wise merge** for Sheets and Excel. It's deliberate there (overlapping regions) and separately counted.
- **Persisting the warning on the connector.** Job detail carries it; revisit if users miss it.
- **Suggesting a better ID field automatically.** The classifier could, but it's a separate capability.

## Next step

The spec (`docs/REPEATED_SOURCE_IDS.spec.md`) pins the writer's classification, the two result fields, the web parser and note, and the Help copy. The plan should slice it as:
1. Core schemas.
2. The writer's classification and the adapter's result.
3. Web parser, panel and limit-note copy.
4. Job detail note and Help.

Each slice is one tested commit on `fix/1308-repeated-source-ids`.
