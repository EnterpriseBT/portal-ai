# A running transform's progress stays at 0 — Condensed design (#1444)

**Issue:** [EnterpriseBT/portal-ai#1444](https://github.com/EnterpriseBT/portal-ai/issues/1444) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A bulk transform's block reads `0 / N records` while batches are written, until a batch lands after its stream opened or the job ends. Reproduced 2026-12-26: a 1,500-record transform on ledger (batch size 50) stalled at its 9th batch by a row lock. The stream opened at 4.3s, after the turn's `done`. Its snapshot carried no count, and the job row read `progress 0`, `progress_detail null`, though 400 records were written. The first live `job:batch`, 70s later, read 450. Live events work; **what happens before the stream opens is lost.** Packages: api, web.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Per-record tool loop | `apps/api/src/queues/processors/bulk-transform.processor.ts:174` (`runToolDispatchLoop`), batch event `:357` | Publishes `batch` only; never stores progress |
| SQL batch loop | same file `:427` (`runSqlBatchLoop`), batch event `:550` | Same |
| Whole-source loop | same file `:583`, `updateProgress` `:625`, `:729` | Stores `processed` / `total` / `phase` per batch, then publishes `batch` |
| `updateProgress` | `apps/api/src/services/job-events.service.ts:291` | Writes `progress` (capped at 99) and `progressDetail`, publishes an `update` |
| Custom events | `JobEventsService.publishCustomEvent`; delivered as `job:<type>` in `apps/api/src/routes/job-events.router.ts` (`deliver`) | Not persisted, so a later snapshot can't replay them |
| Block's stream | `apps/web/src/components/BulkJobProgressBlock.component.tsx` (container `useEffect`) | Opens when the block mounts, i.e. after the portal turn's `done` |
| Snapshot / `update` listeners | same file | Read `progressDetail.phase` and `.total`, never `.processed` |

## Decision — where the count survives a late subscriber

- **A. Store progress per batch in every loop** (as the whole-source loop does) **and read `progressDetail.processed` in the block's `snapshot` and `update` listeners.** A stream opened at any point, or a reload, starts from the stored count. The Jobs list and job detail gain the count too.
- **B. Mount the block's stream when the tool result arrives, not at `done`.** Narrows the window but doesn't close it: batches can land before any subscriber, and a reload still starts at 0.
- **C. Replay custom events from Redis on subscribe.** New persistence for something the job row already models.

**Chosen: A.** It uses the job's existing record of truth (`progress`, `progressDetail`), which the whole-source loop already writes. It costs one `jobs` row update per batch, the same as whole-source runs pay today. The block takes the larger of its current and the incoming count, so a stale snapshot or an out-of-order `update` never moves it backwards. B isn't needed once A holds.

## Plan — 2 slices

**Slice 1 (api): store progress in both loops.**
- **Files:** `bulk-transform.processor.ts`: in `runToolDispatchLoop` and `runSqlBatchLoop`, call `JobEventsService.updateProgress(jobId, { processed: recordsProcessed, total: totalRecords })` before each `batch` publish.
- **Tests:** `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`: per batch, `updateProgress` gets monotonic `processed` with the job's `total`, for the tool path and the SQL path. `cd apps/api && npm run test:unit -- --testPathPattern bulk-transform.processor`.

**Slice 2 (web): seed the count from the snapshot and `update`.**
- **Files:** `BulkJobProgressBlock.component.tsx`: the `phase` action (or a new `progress` action) carries `progressDetail.processed`; the reducer keeps `max(current, incoming)`. Both listeners pass it, with or without a phase.
- **Tests:** `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`: the reducer takes a snapshot's `processed`, never lowers a count, and a `job:batch` after it still advances. `cd apps/web && npm run test:unit -- --testPathPattern BulkJobProgressBlock`.

Release note: `release-notes/unreleased/1444-transform-progress.md`, `kind: fix` ("A running transform's progress now shows records already written, instead of 0 until it finishes.").

## Smoke (manual, against your dev stack)

1. In a portal on Playground: "Use transform_entity_records on ledger to set its probe column to 1 on every record, with batchSize 50." Hold its 9th batch first: in psql, lock the 401st ledger record by id (`begin; select id from entity_records where id='<id>' for update; select pg_sleep(60); commit;`).
2. While the job is held: the block reads `400 / 1,500 records`, not 0. The job row (`jobs.progress_detail`) reads `{"processed": 400, "total": 1500}`.
3. Reload the portal while it's still held: the block still reads 400.
4. After the lock releases: the count climbs to `1,500 / 1,500` and the block reads Completed. The count never drops.
5. Jobs page → the job: progress shows during the hold.
6. A whole-source transform (e.g. "number ledger's records by amount, rank as probe") still shows computing, then writing, with its count (#1417 unaffected).

## Out of scope

- Mounting the stream earlier (option B): not needed once the count is stored.
- An ETA for a stream opened mid-run: it's built from batch timings the block observes, so it appears from the next batch, as today.
- Other job types' progress: checked only for bulk transform.
- Sizing: the issue said re-size to `full` if the cause was server-side. It is, but the fix is one existing call in two loops plus one reducer field, with no contract change, so it stays condensed.
