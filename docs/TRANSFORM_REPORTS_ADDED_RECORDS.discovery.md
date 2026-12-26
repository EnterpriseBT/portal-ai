# A transform that writes to another entity reports added records — Discovery

**Issue:** [EnterpriseBT/portal-ai#1422](https://github.com/EnterpriseBT/portal-ai/issues/1422)

**Why this exists.** A bulk transform (`transform_entity_records`) that writes to *another* entity matches the target's records by `source_id`, keyed on a source column. When no record's `source_id` holds the key, it inserts a new record. That includes every file import whose identity is row position (`row-N`). Nothing says so:

- the progress block reads "Completed 3 / 3 records";
- the job report reads "Done — 3 records written";
- the agent, replaying that report, tells the user it wrote "on the matching record".

The target silently gains duplicates. #1418 fixed this for writes onto the transform's own entity, which now fill by record id. Writes to another entity still upsert.

This is the change that makes a cross-entity write say what it did: for each target, how many records it filled and how many it added. It also makes the tool tell the agent, before it dispatches, that unmatched keys add records.

## The current shape

### Writer

| Piece | Location | Note |
|---|---|---|
| Target routing | `apps/api/src/queues/processors/bulk-transform.processor.ts:797` (`fanOutBatch`) | groups writes per target (:818-842). Own entity → `updateInPlace` (:856, #1418); any other → `upsertSuccesses` with the record's `keyField` value as `sourceKey` |
| Callers of `fanOutBatch` | same file :286 (tool dispatch), :505 (paged SQL), :694 (#1417 whole-source staging) | one accumulation point for all three loops |
| Per-batch result | same file :772 (`FanOutResult`) | `failures`, `droppedByTarget`, `skipped`, `unwritten`; no per-target write counts |
| Upsert | `apps/api/src/services/bulk-transform.service.ts:738-890` (`upsertSuccesses`) | dedupes by `sourceKey` (last wins); one CTE: `INSERT … ON CONFLICT ("connector_entity_id","source_id") WHERE "deleted" IS NULL DO UPDATE … RETURNING "id","source_id"`, then the `er__<id>` wide-table upsert; outer result discarded (:888) |
| Its return | same file :194 (`UpsertSuccessesResult`) | `rowsUpserted: successes.length` (unread by any caller), `droppedKeys` |
| Fill in place | same file :903-1009 (`updateInPlace`) | `UPDATE … RETURNING`; never inserts |
| Final result | processor :1036-1050 | `recordsSucceeded = processed − unwritten`: "read and not failed or skipped", not "matched" |

### Contract and surfaces

| Piece | Location | Note |
|---|---|---|
| Result schema | `packages/core/src/models/job.model.ts:537-590` (`BulkTransformResultSchema`) | `recordsProcessed/Failed/Succeeded`, `partialFailures[]` (with an optional target), `droppedByTarget[]` (:563, a per-target array: the precedent for this change), `recordsSkipped` |
| Metadata | same file :507-535 | `keyField` documented as matching by `source_id` (:514-516) |
| Terminal hook | `apps/api/src/queues/jobs.worker.ts:121-157` (`runBulkTransformTerminalHook`) | maps result → `notifyJobTerminal`; new fields need passing through here |
| Job report | `apps/api/src/services/portal.service.ts:1300-1315` | "Done — N records written in Ns." The block carries `jobReport` (:1296) and is replayed to the model as a platform note (:197-206, #1423) |
| Progress block | `apps/web/src/components/BulkJobProgressBlock.component.tsx` | SSE `/api/sse/jobs/:id/events` (:308); terminal snapshot reads `recordsProcessed/Failed/droppedRecords` (:400-403); renders "`processed` / `total` records" (:207) |
| Tool | `apps/api/src/tools/transform-entity-records.tool.ts` | description :187-199 says a write to another entity "needs `keyField`"; only the `keyField` describe (:137-145) says "a record with no match is inserted" |
| Mirror | `packages/core/src/registries/builtin-toolpacks.ts:959-985` | already ahead of the tool file: it carries #1424's window/aggregate sentence, which the tool's `description` doesn't |

### Identity

`source_id` comes from `deriveSourceId` (`packages/spreadsheet-parsing/src/replay/identity.ts:40-56`). A `rowPosition` plan gives `row-{r}`. A `column`/`composite` plan gives cell values, which a keyed write can match. REST syncs use `record[idField]` or a synthetic `api:<jobId>:<n>` (`apps/api/src/adapters/rest-api/rest-api.adapter.ts:166-180`).

The only unique key is `(connector_entity_id, source_id) WHERE deleted IS NULL` (`apps/api/src/db/schema/entity-records.table.ts:64-66`). Wide-table columns have no btree index, only GiST for geometry and trigram GIN for text (`apps/api/src/services/wide-table-reconciler.service.ts:631-656`).

## The design space

### Decision 1: how the writer tells an insert from an update

- **A. `xmax = 0` in the CTE's `RETURNING`.** The outer statement returns the count. It's atomic: the same statement that writes is the one that reports. `xmax = 0` holds exactly for a row this statement inserted, and the keys are already deduped, so a key can't both insert and update.
- **B. Pre-read the matched keys.** A `SELECT source_id … WHERE source_id IN (…)` before the upsert. A concurrent write between the read and the upsert makes the count wrong, and it adds a round trip per batch per target.
- **C. Count rows before and after.** Racy across concurrent jobs on the target, and it can't attribute counts to this job.

| | A | B | C |
|---|---|---|---|
| Correct under concurrency | yes | no | no |
| Extra round trips | 0 | 1 per batch·target | 2 per job·target |
| Relies on PG internals | `xmax` (stable, widely used) | no | no |

**Lean: A.** It's the only exact option, and it costs nothing. A comment pins the `xmax = 0` idiom, and an integration test holds it.

### Decision 2: the result's shape

- **A. Per-target array** `writesByTarget: [{ targetConnectorEntityId, recordsFilled, recordsAdded }]`, shaped like `droppedByTarget`.
- **B. Job-wide totals** `recordsFilled / recordsAdded`. A multi-write job (`writes[]` naming several targets) then can't say which entity gained records.

**Lean: A.** One job can write several targets, and "added to *which* entity" is the user's question.

- **Naming.** The fields say *filled* and *added*, the user's words in the issue, not `updated`/`inserted`. The same words then run from the schema through the block to the report, with nothing to translate.
- **Optional.** The field is optional in the schema, so stored results from before this change still parse.
- **Own entity.** A write to the source's own entity reports `recordsAdded: 0` and its `updateInPlace` row count as filled, so every target reads the same way.

### Decision 3: what the surfaces say

- **Job report** (`notifyJobTerminal`): it keeps the "Done — N records" lead and adds one clause per target: "loan_summary: 2 filled, 1 added". When any target added records, it adds a sentence the model will read on replay: "Added records are new records on that entity, not matches."
  - Target labels are read once at notify time, by id, in the job's org. That costs one query and shows the entity's current name.
  - A target the caller can no longer read still shows its name. Object names aren't sensitive.
- **Progress block:** on a terminal snapshot, one line per target under the counter, in the same words. Live batches don't carry the split. Lean: terminal only; the batch event contract stays unchanged.
- **`bulk_job_terminal` publish:** unchanged. The portal refetches the stored block.

**Lean: as above.** Each count appears in the stored, replayed report text, so the model can't claim it matched what it added (root `CLAUDE.md`: make a tool's output unambiguous rather than add prose).

### Decision 4: the tool contract

- **A. Description only.** The tool description gains: "A write to another entity fills the record whose `source_id` equals the key, and adds a record for each key no record holds; file imports keyed by row position have `source_id`s like `row-2`, so they match nothing."
- **B. A. plus a fill-only mode** (`onNoMatch: "skip"`, or matching by a column value). This is a contract addition:
  - matching by a column value needs a lookup on an unindexed column;
  - it needs a rule for several records sharing a value;
  - it needs a "skipped: no match" report.

**Lean: A here; B is a product decision (open question 1).** This ticket is the bug: the write reports what it did, and the agent is told before dispatch. The fill-only mode is what the repro's *user* actually wanted, and it deserves its own contract.

- **Updates that go with the description change:** the tool's `description`, the `builtin-toolpacks.ts` mirror (and bring the tool file up to the mirror's #1424 sentence), and the prompt-prefix budget in `agent-prefix.budgets.ts`.

## Tradeoff comparison

|  | D1: `xmax` | D2: per-target | D3: report + block | D4: description |
|---|---|---|---|---|
| Core contract change | no | yes (`job.model.ts`) | no | mirror only |
| Packages | api | core, api, web | api, web | api, core |
| Spread to spec | yes | yes | yes | yes |

## Recommendation

1. `upsertSuccesses` returns `recordsAdded` and `recordsFilled`, counted by `(xmax = 0)` on the CTE's `RETURNING` and summed by the outer statement. The unread `rowsUpserted` is removed.
2. `FanOutResult` carries a per-target `Map<targetId, { filled, added }>`. `fanOutBatch` fills it from both `upsertSuccesses` and `updateInPlace` (added = 0), and all three loops fold it into the final result.
3. `BulkTransformResultSchema` gains an optional `writesByTarget: { targetConnectorEntityId, recordsFilled, recordsAdded }[]`.
4. `runBulkTransformTerminalHook` passes `writesByTarget` to `notifyJobTerminal`. The report names each target's filled and added counts and says that added records are new.
5. `BulkJobProgressBlock` renders each target's line from the terminal snapshot.
6. The tool description and its mirror say that a write to another entity adds a record for each unmatched key, and why `row-N` imports match nothing. The prompt-prefix budget is updated.
7. A `kind: fix` release note: "A transform that writes to another entity now says how many records it filled and how many it added."

## Open questions

1. **A fill-only mode (match by a column value, never insert)?** The repro's user wanted to fill `loan_summary` by `loan`, which is impossible today without re-importing with a `column` identity. Lean: file it as its own feature ticket. Matching by value needs a multi-match rule, an index decision and a "no match" report. Until then, this ticket makes the insert visible and tells the agent.
2. **Should the agent be refused or warned when *every* key would add?** For example, a target whose records all have `row-N` ids. Lean: no refusal. A keyed write that adds records is a legitimate append, and the report now says so. A pre-flight would need the same match read that Decision 1 rejected.
3. **What about history?** Existing reports say "records written". Lean: leave them. `writesByTarget` is optional, and stored results aren't rewritten. There's no production data at stake.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: `xmax` counts in the writing statement, so concurrent jobs on one target can't skew each other's counts. Dedupe already happens before the statement.
- **Accuracy & auditability.** Lean: the counts live on the stored job result, the record of truth the report is built from. The `origin 'portal'` and `created_by` columns on added records remain the per-row audit.
- **Failure modes.** Lean: a target whose write fails contributes no counts and stays in `partialFailures`, as today. Missing labels at notify time fall back to the target's id rather than failing the report.
- **Scale & unbounded growth.** Lean: `writesByTarget` is bounded by `writes[]` (one entry per target), not by record count. One extra RETURNING column per batch.
- **Multi-tenancy.** Lean: label reads are scoped to the job's org, as the writer is.
- **Contract stability.** Lean: an optional per-target array leaves room for a future `recordsSkipped`-per-target from a fill-only mode (Open question 1) without reshaping.
- **Data lifecycle.** N/A because nothing new is retained beyond the job result's existing lifetime.

## What this doesn't decide

- **A fill-only or match-by-column-value mode** (Open question 1). It's a new contract with its own design.
- **Live (per-batch) filled/added counts in the progress block.** It's a batch-event contract change for a number the terminal line already gives.
- **De-duplicating records that earlier transforms already added.** That's a user cleanup, through the existing record delete.

## Next step

`docs/TRANSFORM_REPORTS_ADDED_RECORDS.spec.md` pins the schema field, the report wording and the tool description. `.plan.md` slices it test-first:

1. the writer's counts (integration test over a `row-N` target: 2 filled, 1 added);
2. the result and fold through all three loops;
3. the report text;
4. the progress block;
5. the tool description, mirror and budget.
