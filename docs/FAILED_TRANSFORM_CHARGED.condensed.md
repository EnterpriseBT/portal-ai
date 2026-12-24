# A transform whose every write fails completes and is charged — Condensed design (#1425)

**Issue:** [EnterpriseBT/portal-ai#1425](https://github.com/EnterpriseBT/portal-ai/issues/1425) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A `transform_entity_records` job whose every write is refused (a value its target column can't store) ends `completed` and is charged. Its result reads `recordsProcessed 1500 · recordsFailed 1500 · recordsSucceeded 1500`. The user sees a finished job, and a charge, for a column that is still empty. Two faults stack: the success count counts failed records, and the charge is committed before the worker classifies the outcome. `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `finalize` | `apps/api/src/queues/processors/bulk-transform.processor.ts:1013` | `recordsSucceeded: recordsProcessed - skipped`. The comment says `recordsProcessed` counts only committed rows, but every loop adds rows whose writes then failed. |
| Paged SQL loop | `bulk-transform.processor.ts:515` | `recordsProcessed += rowsCommitted`, then `fanOut.failures` (per target, per source key) go to `partialFailures`. |
| Tool loop | `bulk-transform.processor.ts:302` | `recordsProcessed += successes + dispatch failures`; dispatch failures and fan-out failures both land in `partialFailures`. |
| Whole-source loop | `bulk-transform.processor.ts:698` | `recordsProcessed += rows.length`; fan-out failures as above. |
| Charge | `bulk-transform.processor.ts:139` | `if (!charge) return result;` then `CostGateService.commitCharge`, inside the processor. |
| Classifier | `packages/core/src/models/batch-outcome.util.ts:76`, called at `apps/api/src/queues/jobs.worker.ts:294` | `failed` only when `recordsSucceeded === 0 && recordsFailed > 0`. It runs after the processor returns, so after the charge. |

Bulk geocode charges per address resolved (`bulk-geocode.processor.ts:152`), so a run that resolves nothing charges 0. Only the transform charges a flat amount whatever it wrote.

## Decision — what counts as a success, and when to charge

- **Success count.** A source record succeeded when it was written to every target: `recordsSucceeded = recordsProcessed − unwritten`, floored at 0. Each batch counts its unwritten records by **record id**: those whose write to some target failed, those the in-place fill skipped (`updateInPlace` now returns `skippedRecordIds`), and those whose tool dispatch failed. A record in several of those counts once, and a record that failed on one target and wrote another counts as failed. Record ids, not `sourceKey`s: a key can be shared by many records (code review). Per batch, since a record appears in one page only, so no job-wide set is held.
- **Charge.** The processor charges only when `classifyBatchOutcome(result)` is not `failed`, the same rule the worker uses for the status, so "failed" and "free" can't disagree. A partial success still completes and is charged: work was done (the bill-on-success rule).
- Rejected: moving the charge into the worker. It would split charging across two places for one job type, and the worker has no cost context.

`recordsFailed` stays the number of failure entries (per target): changing its meaning is out of scope, and the classifier only reads whether it is above 0.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/queues/processors/bulk-transform.processor.ts`: each batch counts its unwritten records by id and `finalize` subtracts them; the handler skips `commitCharge` when the result classifies as `failed`.
- Edit `apps/api/src/services/bulk-transform.service.ts`: `updateInPlace` returns the ids it skipped.
- Edit `apps/api/src/services/portal.service.ts` and `apps/api/src/queues/jobs.worker.ts`: the chat's "Done" message reads `recordsSucceeded` ("Done — 1 of 2 records written"), since processed minus `recordsFailed` (one entry per failing target) isn't a record count.
- Edit `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`, in the #410 and #183 describes.
- New `release-notes/unreleased/1425-failed-transform-charged.md` (`kind: fix`).

**Tests** (`npm run test:unit -- --testPathPattern bulk-transform.processor`)
- every write fails (SQL, tool and whole-source paths): `recordsSucceeded 0`, the result classifies `failed`, `commitCharge` not called;
- half the records fail: `recordsSucceeded` is the other half, classifies `completed`, charged once;
- a record failing on one of two targets counts once, as failed;
- a record that fails dispatch and has no fan-out counts once;
- more failures than the 100-entry cap still count every failed record.

## Smoke (manual, against your dev stack)

1. On the e2e ledger, ask: *"Add a boolean column flag2 to ledger, then fill it with the running total of amount ordered by day."* (the agent may need to be told to fill the boolean column anyway).
2. The job ends **failed**; its result shows `recordsSucceeded 0`, `recordsFailed 1500`, and the error names the failures. The portal's progress block shows it failed.
3. `SELECT count(*) FROM tool_usage_ledger WHERE tool_call_id = 'job:<job id>'` is **0**.
4. Fill a number column the same way: the job completes, `recordsSucceeded 1500`, and one ledger row lands.
5. Partial. A target's write is one statement per page (1,000 records), so one refused value fails its whole page: the failures must line up with pages. Find the last record of the first page, `SELECT entity_record_id FROM "er__<ledger id>" WHERE organization_id = '<org>' AND deleted IS NULL ORDER BY entity_record_id OFFSET 999 LIMIT 1`, then ask: *"Fill flag2 on ledger with exactly this expression, even though the types differ: `CASE WHEN entity_record_id <= '<that id>' THEN "c_amount" END AS flag2`"*. Page 1's 1,000 writes fail and page 2's 500 blanks write: the job **completes** with `recordsSucceeded 500` and `recordsFailed 1000`, one ledger row lands, and the chat says "Done — 500 of 1500 records written".
6. A prompt that fails some records on every page (*"Fill flag2 with amount for east records and blank for west"*) fails every page, so the job ends **failed** and isn't charged.

## Out of scope

- `recordsFailed` counting failure entries rather than records.
- Charging in proportion to what was written (a pricing change, not this bug).
