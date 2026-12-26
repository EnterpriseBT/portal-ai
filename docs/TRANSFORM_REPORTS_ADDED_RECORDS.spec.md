# A transform that writes to another entity reports added records — Spec

This spec pins the contract that lets a bulk transform report, per target, how many records it filled and how many it added. It covers the writer's counts, the job result field, the job report and progress block wording, and the tool description. It builds on [`TRANSFORM_REPORTS_ADDED_RECORDS.discovery.md`](TRANSFORM_REPORTS_ADDED_RECORDS.discovery.md) and [#1422](https://github.com/EnterpriseBT/portal-ai/issues/1422). The fill-only mode is filed separately as #1441.

## Key decisions (flag for review)

1. **Counts come from the records, read when the job ends** (amended after code review; see "Amendment" below). This replaces the per-batch `xmax = 0` count from discovery D1.
2. **The result is per target**, as `writesByTarget[]`, and optional so stored results still parse (D2).
3. **Each entry carries `targetLabel` and `matchedBy`. Both are new since discovery.**
   - **`targetLabel`:** the processor reads the labels once, after the last batch, scoped to the job's org. The report and the progress block both read the label from the stored result, so neither needs its own lookup, and the block has no other way to name a target. The label is read when the job ends, the same moment the discovery's read at notify time would have run.
   - **`matchedBy`:** `"record"` for the source entity, which is filled by record id, and `"key"` for another entity, which is matched by `source_id`. Both surfaces show the per-target lines only when some entry is `"key"`. That gives them one shared rule, and the fill-only mode in #1441 adds `"value"` without reshaping anything.
4. **No refusal or pre-flight when keys would add records** (discovery OQ2). The report and the tool description carry the warning.
5. **The progress block also reads the result from a terminal `update` event**, not only from the recovery snapshot. Today the live terminal arrives as an `update` carrying `result`, and the block ignores its status. This is new since discovery.

## Amendment (code review, 2026-12-26)

Code review found three gaps in the contract above. These rules supersede the sections they name.

- **Counting (supersedes the `upsertSuccesses` counts and the processor's per-batch sums).** Per-batch `xmax` counts read a key repeated across batches as added, then filled. They also read a retried attempt's earlier inserts as filled, and bulk transforms get 3 attempts.
  - `upsertSuccesses` returns `{ droppedKeys }` only. `rowsUpserted` stays removed.
  - New `BulkTransformService.targetWriteCounts(organizationId, jobId, ids): Promise<Map<id, { filled, added }>>` is one query over `entity_records` in the org, live rows only:
    - **added:** created at or after the job row's `created`;
    - **filled:** created before it and updated at or after it.
  - It is exact because the job locks its targets while it runs (`JOB_LOCK_SCOPES`), so no other writer touches them.
  - `fanOutBatch` records only which targets it wrote and their `matchedBy`. `WritesAccumulator.toResult` calls `targetWriteCounts` and `targetLabels` once.
  - If the counts can't be read, `writesByTarget` is left out. If the labels can't be read, each target is named by its id.
- **Cancelled and failed jobs (supersedes "No extra text when … cancelled or failed").** A cancelled or failed job keeps the batches it wrote. Its report appends the same clauses and added sentence after its own first sentence, and the progress block lists the targets on any terminal status.
- **Labels are quoted in a code span (supersedes the clause format).** The clause is the label JSON-quoted inside an inline code span, then `: N filled, M added`, because a label is user-authored and the report is replayed as the platform's note (#1423). The code span's fence is one backtick longer than the longest backtick run in the quoted label. The chat renders the report as markdown, which would drop the quote escapes and could turn a label into a link; the code span shows the text exactly as the model reads it (found in the smoke walk). The block shows the label unquoted.
- **A cancel's counts reach the open page (found in the smoke walk).** A cancel marks the job `cancelled` at once, with no result; the job stores what it wrote when it stops. So that the block lists the counts live:
  - `JobEventsService.transitionUnlessCancelled` publishes a `cancelled` update carrying the result it stores on a cancelled row (best-effort; the row is authoritative).
  - `GET /api/sse/jobs/:id/events` holds the stream for a `bulk_transform` the caller may see the result of, when it's cancelled, started (`startedAt` set) and has no result yet. That event or snapshot carries `resultPending: true` (new optional field on `JobSnapshotEventSchema` and `JobUpdateEventSchema`). The stream ends on the update that brings the result, or after `jobStreamTiming.cancelledResultWaitMs` (60s) with a final `cancelled` update without it. A cancel's event is re-read against the row first, so a result already stored is sent at once, and a job that never started closes at once.
  - The block keeps its stream open while an event says `resultPending` (`jobEventEndsStream`).
  - The portal refetches its messages on `bulk_job_terminal`, so the job's report shows when the job outlasts the turn that started it.

## Scope

### In scope
- Writer counts: `upsertSuccesses` returns filled and added counts, and `updateInPlace`'s `rowsUpdated` counts as filled.
- The processor adds up the counts across all three loops (tool, paged SQL, whole-source) into `writesByTarget`.
- `BulkTransformResultSchema.writesByTarget`.
- The terminal hook, the job report text, and the progress block's per-target lines.
- The tool description, the `keyField` describe, the mirror (including the #1424 window sentence the tool file lacks), and the prompt-prefix budget.
- A troubleshooting entry, and a `kind: fix` release note.

### Out of scope
- A fill-only or match-by-value mode (#1441).
- Live per-batch filled/added counts. The `job:batch` contract is unchanged.
- Rewriting stored results or old reports.
- Removing records that earlier transforms already added.

## Surface

### `BulkTransformService.upsertSuccesses` (`apps/api/src/services/bulk-transform.service.ts`)

```ts
export interface UpsertSuccessesResult {
  /** #1422: target records this statement inserted: no live record held the key. */
  recordsAdded: number;
  /** #1422: existing target records it updated. Counted per key after dedupe. */
  recordsFilled: number;
  droppedKeys: string[];
}
```

- `rowsUpserted` is removed. No caller reads it.
- **Early returns:** with no successes, or `cols.length === 0`, it returns `{ recordsAdded: 0, recordsFilled: 0, droppedKeys }`.
- **The statement:**
  - `upserted_records` adds `(xmax = 0) AS "inserted"` to its `RETURNING`.
  - The wide-table insert becomes a data-modifying CTE, `wide_rows AS (INSERT … RETURNING "entity_record_id")`.
  - The statement ends with `SELECT count(*) FILTER (WHERE "inserted")::int AS "added", count(*) FILTER (WHERE NOT "inserted")::int AS "filled" FROM upserted_records`.
  - A comment pins the idiom: `xmax` is 0 only on a row version this statement inserted. Keys are deduped first, so no key both inserts and updates.

### `BulkTransformService.targetLabels` (new, same file)

```ts
static async targetLabels(organizationId: string, ids: string[]): Promise<Map<string, string>>
```

- One query over `connector_entities`, filtered by `id IN ids` and `organization_id`.
- Deleted entities are included, since a target deleted mid-job still names what was written.
- An id with no row is left out, and the caller falls back to the id.

### Processor (`apps/api/src/queues/processors/bulk-transform.processor.ts`)

- **`fanOutBatch` result:** `FanOutResult` gains `writes: Map<string, { matchedBy: "record" | "key"; filled: number; added: number }>`.
  - `fanOutBatch` sets it after each target's call succeeds.
  - `updateInPlace` gives `{ matchedBy: "record", filled: rowsUpdated, added: 0 }`.
  - `upsertSuccesses` gives `{ matchedBy: "key", filled: recordsFilled, added: recordsAdded }`.
  - A target whose call throws contributes nothing.
- **`WritesAccumulator`** (new, beside `DroppedAccumulator`):
  - `absorb(batch)` sums the counts per target.
  - `async toResult(organizationId)` returns `{ writesByTarget? }`. It calls `targetLabels` once and sorts the entries by `targetConnectorEntityId`. The field is absent when no target was written.
- **The three loops** (:286, :505, :694) each `absorb(fanOut.writes)`.
- **`finalize`** takes the resolved `writesByTarget` (or `undefined`) and spreads it into the result. Each loop awaits `writesAcc.toResult(...)` before `finalize`, which stays synchronous.

### `BulkTransformResultSchema` (`packages/core/src/models/job.model.ts`)

```ts
/** #1422: per target, how its records were matched and how many were
 *  filled or added. Absent when no target was written. */
writesByTarget: z.array(z.object({
  targetConnectorEntityId: z.string(),
  targetLabel: z.string(),
  /** "record": the source entity, filled by record id. "key": another
   *  entity, matched by `source_id` against `keyField`. */
  matchedBy: z.enum(["record", "key"]),
  recordsFilled: z.number().int().nonnegative(),
  recordsAdded: z.number().int().nonnegative(),
})).optional(),
```

Exported type: `BulkTransformTargetWrites = NonNullable<BulkTransformResult["writesByTarget"]>[number]`.

### Terminal hook and report (`apps/api/src/queues/jobs.worker.ts`, `apps/api/src/services/portal.service.ts`)

- **Hook:** `runBulkTransformTerminalHook` passes `writesByTarget: result?.writesByTarget`. `notifyJobTerminal`'s `terminal` parameter gains `writesByTarget?: BulkTransformTargetWrites[]`.
- **Report text:** on `completed`, when any entry has `matchedBy: "key"`, the existing "Done — …" sentence is followed by:
  - one clause per entry, in result order, joined with `"; "` and ending in a full stop: `` `${targetLabel}: ${recordsFilled} filled, ${recordsAdded} added` ``;
  - if any entry has `recordsAdded > 0`, the sentence `"Added records are new records on that entity; they matched no existing record."`
- **Example:** `Done — 3 records written in 2s. loan_summary: 2 filled, 1 added. Added records are new records on that entity; they matched no existing record.`
- **No extra text when:** no entry has `matchedBy: "key"`, `writesByTarget` is absent, or the status is cancelled or failed. Those keep today's text exactly.

### Progress block (`apps/web/src/components/BulkJobProgressBlock.component.tsx`)

- **State:** `State` gains `writesByTarget: BulkTransformTargetWrites[]`, starting as `[]`.
- **Reducer:** the `terminal` action gains `writesByTarget?`, and the reducer keeps the previous value when it's absent.
- **Container:**
  - the `snapshot` listener passes `result?.writesByTarget`;
  - the `update` listener dispatches `terminal` with the result's counts when `payload.status` is terminal, so a live job shows its lines without a reload.
- **`…UI`:** when `state.status === "completed"` and some entry has `matchedBy: "key"`, a list under the counter has one line per entry, reading `loan_summary: 2 filled, 1 added`. It's a `<ul>` of `Typography variant="caption"`; nothing relies on colour alone. Otherwise nothing new renders.

### Tool contract

- **`description`** (`transform-entity-records.tool.ts`):
  - The sentence "a write to another entity needs `keyField`." becomes: "A write to another entity needs `keyField`: it fills the record whose `source_id` equals the key, and adds a record for each key no record holds. A file import keyed by row position has `source_id`s like `row-2`, which no value from your data matches, so check a few of the target's `source_id`s before writing to it by key."
  - It also gains the mirror's #1424 window clause, so the two match.
- **`keyField` describe:** "(a record with no match is inserted)" becomes "(a key no record holds adds a record)".
- **Mirror** (`packages/core/src/registries/builtin-toolpacks.ts`): the same wording in both places.
- **Budget** (`apps/api/src/__tests__/services/agent-prefix.budgets.ts`): `transform_entity_records` becomes the new measured size plus 10%, rounded up to 50, with `// #1422: the keyed-write sentence` beside it.

### Help (`packages/core/src/content/troubleshooting.util.ts`)

One entry:
- **Symptom:** "A transform added records to another entity instead of filling the ones it has".
- **Cause:** the key matched no record's source id, which is always the case for a file import keyed by row position.
- **Fix:** delete the added records, which the transform's report counts; to fill by a column, re-import the target keyed by that column.
- **Aliases** cover "duplicate records after transform".

## Migration
## Seed

None. The change touches no schema and no seed.

## TDD test plan

Run per package: `npm run test:unit -- --testPathPattern <file>`, or `npm run test:integration -- --testPathPattern <file>` (api). Never call jest directly.

### core: `packages/core/src/__tests__/models/job.model.test.ts`
- A result with `writesByTarget` parses.
- A stored result without it parses.
- A negative count, or an unknown `matchedBy`, fails.
- **3 cases.**

### api integration: `apps/api/src/__tests__/__integration__/services/bulk-transform-writes-by-target.integration.test.ts` (new)
- A target with `row-1…row-3` and keys `row-1`, `row-2`, `L-9` gives 2 filled, 1 added.
- Every key matching gives 3 filled, 0 added.
- A duplicate key in the batch counts once.
- A soft-deleted match counts as added, because the unique index skips deleted rows.
- `targetLabels` returns the org's labels and leaves out another org's id.
- **5 cases.**

### api unit: `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`
- Two batches sum per target.
- A self-target entry is `record` with 0 added.
- A failing target has no entry, and a sibling target keeps its counts.
- A missing label falls back to the id.
- The paged SQL and whole-source loops both carry `writesByTarget`.
- A run that writes nothing has no field.
- **6 cases.**

### api unit: `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts`
- A key entry with an added count gives the clause and the added sentence.
- Filled only gives the clause and no sentence.
- Two targets are joined with `"; "`.
- Record-only, or an absent field, keeps today's text exactly.
- Cancelled ignores the field.
- **5 cases.**

### api unit: `apps/api/src/__tests__/queues/jobs.worker.test.ts`
- The hook passes `writesByTarget` through.
- **1 case.**

### api unit: tool and budget
- `tools.service.test.ts`'s prefix budget passes at the new size.
- A description test asserts the keyed-write sentence and the `row-2` clause.
- **1 new case.**

### web: `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`
- The reducer keeps `writesByTarget` from a terminal action, and an absent field keeps the previous value.
- The UI renders one line per target when one is `key`.
- The UI renders no list for record-only or running.
- A terminal `update` event with a result dispatches the lines.
- axe passes with the list.
- **5 cases.**

### core content: `help-findability.test.ts`
- The "duplicate records after transform" query finds the new entry.
- **1 case.**

**Totals ≈ 27 cases.**

## Acceptance criteria

- [ ] A transform from `loans` writing to a `row-N` `loan_summary`, keyed by `loan`, reports "loan_summary: 0 filled, 3 added" and the added sentence in the job report.
- [ ] The progress block shows the same line once the job completes, both live and after a reload.
- [ ] A write whose keys all match reports "N filled, 0 added", and no added sentence.
- [ ] A transform that writes only its own entity reports exactly today's text.
- [ ] Two concurrent jobs adding to one target each report their own counts.
- [ ] Results stored before this change still render, with no per-target lines.
- [ ] The tool description says that unmatched keys add records, and why row-position imports match nothing; the mirror carries the same words.
- [ ] Help's troubleshooting finds the entry for "duplicate records after transform".

## Risks & rollback

- **Counts rely on the target lock.** If a future write path skipped the job lock, its records would be counted. The lock coverage guards (`route-authorization.map.ts`, `TOOL_AUTHORIZATION.lock`) hold every write path to it. Counts are reporting only, so a wrong count misreports and never mis-writes.
- **Label query fails.** It runs after the writes, so failing the job would misreport a completed write. `toResult` catches the error, logs it, and falls back to ids (fail-open, reporting only).
- **Report text drift.** The tests pin the exact strings. The model replays the report as a platform note (#1423), so the added sentence is what keeps the agent from claiming matches.
- **Rollback:** revert the PR. The stored `writesByTarget` is optional and ignored by older code.

## Files touched

- edit `packages/core/src/models/job.model.ts`, `packages/core/src/registries/builtin-toolpacks.ts`, `packages/core/src/content/troubleshooting.util.ts`
- edit `apps/api/src/services/bulk-transform.service.ts`, `apps/api/src/queues/processors/bulk-transform.processor.ts`, `apps/api/src/queues/jobs.worker.ts`, `apps/api/src/services/portal.service.ts`, `apps/api/src/tools/transform-entity-records.tool.ts`, `apps/api/src/__tests__/services/agent-prefix.budgets.ts`
- edit `apps/web/src/components/BulkJobProgressBlock.component.tsx`
- new `apps/api/src/__tests__/__integration__/services/bulk-transform-writes-by-target.integration.test.ts`; edits to the test files listed above
- new `release-notes/unreleased/1422-transform-reports-added-records.md` (`kind: fix`)

## Next step

`docs/TRANSFORM_REPORTS_ADDED_RECORDS.plan.md` slices this test-first, on this branch:

1. the core schema;
2. the writer's counts and `targetLabels` (integration);
3. the processor fold through all three loops;
4. the hook and report text;
5. the progress block;
6. the tool description, mirror, budget, troubleshooting entry and release note.
