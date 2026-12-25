# A transform over zero records starts no job — Condensed design (#1428)

**Issue:** [EnterpriseBT/portal-ai#1428](https://github.com/EnterpriseBT/portal-ai/issues/1428) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `transform_entity_records` counts the source rows its filter selects, then enqueues a job whatever the count. With none it answers "Computing over 0 records, then writing them." (whole-source) or "Importing 0 records. ETA 5s." (paged), mounts a progress block, takes the entity lock and runs a job that processes nothing. The message suggests work the user may wait on. The fix answers that nothing matches and starts no job. Package: `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Count | `apps/api/src/tools/transform-entity-records.tool.ts:670` | `BulkTransformService.countSourceRows(source, org, sourceFilter?.whereSqlFragment)` (#671) |
| Max-records guard | `apps/api/src/tools/transform-entity-records.tool.ts:691` | the only check on the count |
| Enqueue | `apps/api/src/tools/transform-entity-records.tool.ts:709` | `JobLockService.enqueueExclusive`, always |
| Result | `apps/api/src/tools/transform-entity-records.tool.ts:753` | `jobId`, the message, `blockKind: "bulk-job-progress"` |
| Progress block | `apps/api/src/services/portal.service.ts:716` (`resolveDisplayBlock`) | mounted only when the result carries `blockKind`; otherwise a plain tool result |
| Charge | `apps/api/src/services/cost-gate.service.ts:325` (`deferChargeToJob`) | a progress tool is charged by its job on success, so no job is no charge |

## Decision — what zero records returns

- **A. Keep the job, fix the copy.** The lock, the progress block and the job row still happen for nothing.
- **B. Return before enqueueing (chosen).** After the count, when it is 0, return `{ expectedRecords: 0, message }` with no `jobId` and no `blockKind`: no job, no lock, no progress block, no charge. The message says nothing to transform and no job was started: "No records in the source match the filter, so there's nothing to transform. No job was started." (with a filter) or "The source has no records, so there's nothing to transform. No job was started." (without). It runs after every validation step (expression, writes, permissions, cost acknowledgement), so an invalid call is still refused for its real reason.
- **The tool's description is unchanged.** The result says what happened, and the description is 44 characters under its prompt budget.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/tools/transform-entity-records.tool.ts`: the early return after the count, before the max-records guard and the enqueue.
- New `release-notes/unreleased/1428-transform-zero-records.md` (`kind: fix`).

**Tests** — `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`:
- count 0 with a `sourceFilter`: the filter message, `expectedRecords: 0`, no `jobId` or `blockKind`, `enqueueExclusive` not called (fails today);
- count 0 without a filter: the no-records message;
- count 0 on a whole-source (windowed) projection: the same, no "Computing over" message;
- an invalid expression on an empty source is still refused for the expression.
- `npm run test:unit -- --testPathPattern 'transform-entity-records'`.

## Smoke (manual, against your dev stack)

1. Ask: *"Add a column north_running to ledger: the running total of amount for region = nowhere."* The tool result has `expectedRecords: 0` and no `jobId`; the agent says no records match and nothing was started. No progress block appears, and no new `bulk_transform` row is in `jobs`.
2. The same with a one-row projection (*"Set run4 to amount * 2 on ledger records where region = nowhere, using a transform"*): the same answer, not "Importing 0 records".
3. A transform that matches records still starts its job with the progress block, as before.

## Out of scope

- Zero-row handling in `bulk_action_start` and the geocode job tools; file it if it shows up.
- A source whose records are deleted between the count and the job: the job still runs and processes none, as today.
