# Field-mapping delete names the running job — Condensed design (#1427)

**Issue:** [EnterpriseBT/portal-ai#1427](https://github.com/EnterpriseBT/portal-ai/issues/1427) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `DELETE /api/field-mappings/:id` runs `FieldMappingValidationService.validateDelete` before it checks the job lock. On an entity a job is writing, which almost always has records, the user gets `409 FIELD_MAPPING_DELETE_HAS_RECORDS` ("…has 1500 records. Delete the records first."), the wrong cause and an action that would be refused too. The running job, the real blocker, is never named. The fix reports the lock first, as the column-definition delete already does. Package: `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Delete route | `apps/api/src/routes/field-mapping.router.ts:1126` | permission + capability checks, then `validateDelete` (`:1167`), then `withUnlocked` (`:1174`) |
| `validateDelete` | `apps/api/src/services/field-mapping-validation.service.ts:164` | 404, then the record-count 409, then the curated-view check (#802) |
| `lockEntityIds` | `apps/api/src/services/field-mapping-validation.service.ts` | the mapping's entity plus its counterpart's (#769) |
| `assertNoneRunning` | `apps/api/src/services/job-lock.service.ts:323` | non-atomic pre-flight with the same `ENTITY_LOCKED_BY_JOB` 409 as `withUnlocked` |
| Precedent | `apps/api/src/routes/column-definition.router.ts:1227` | `assertNoneRunning` before `validateDelete`: "a running job is the reason to report first" |
| Agent tool | `apps/api/src/services/lock-gate.service.ts` (`wrapWithLockGate`), `field_mapping_delete`'s `lock` in `packages/core/src/registries/builtin-toolpacks.ts:2341` | the gate checks the lock before the tool runs, so the tool already names the job |
| Existing lock tests | `apps/api/src/__tests__/__integration__/routes/revalidation.integration.test.ts:565`, `:888` | pass only because their entity has no records |

## Decision — where the lock check goes

- **A. Move the record-count check inside `withUnlocked`.** It would then run on the lock's transaction, but `validateDelete` is shared with the tool and also holds the 404 and view checks; splitting it widens the change for no gain.
- **B. `assertNoneRunning` before `validateDelete` (chosen).** The same pre-flight the column-definition delete uses, over the same targets `withUnlocked` takes (`lockEntityIds`, kind `fieldMapping`). It stays after the permission and capability checks, so a caller who can't write the entity never learns a job is running. `withUnlocked` still re-checks atomically at the write.
- **The tool needs no change.** The lock gate runs before it; a test pins that a locked delete with records returns `ENTITY_LOCKED_BY_JOB`.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/routes/field-mapping.router.ts`: compute `lockEntityIds` and its targets once, call `JobLockService.assertNoneRunning(targets, { organizationId })` before `validateDelete`, pass the same targets to `withUnlocked`.
- New `release-notes/unreleased/1427-field-mapping-delete-lock-order.md` (`kind: fix`).

**Tests**
- `apps/api/src/__tests__/__integration__/routes/revalidation.integration.test.ts`, in "Job locks on record and field-mapping writes (#769)":
  - a running job on an entity **with records**: the delete returns `409 ENTITY_LOCKED_BY_JOB` naming the job, not `FIELD_MAPPING_DELETE_HAS_RECORDS`, and the mapping isn't deleted (fails today);
  - a job on the counterpart's entity: the same `ENTITY_LOCKED_BY_JOB`;
  - no job, records present: still `FIELD_MAPPING_DELETE_HAS_RECORDS`.
- The tool's lock-gate path: a locked `field_mapping_delete` on an entity with records returns `ENTITY_LOCKED_BY_JOB` (in the lock-gate tests).
- `npm run test:integration -- --testPathPattern 'revalidation|lock-gate|field-mapping.router'`, `npm run test:unit -- --testPathPattern 'lock-gate|field-mapping'`.

## Smoke (manual, against your dev stack)

1. Start a transform on the ledger (1,500 records). While it runs, `DELETE /api/field-mappings/<a ledger mapping id>`: `409 ENTITY_LOCKED_BY_JOB`, the message names the running transform, and the mapping is still there.
2. While a transform runs, ask the agent to delete one of the ledger's field mappings: the tool result is `ENTITY_LOCKED_BY_JOB`, and the agent says a job is running.
3. With no job running, the same delete returns `409 FIELD_MAPPING_DELETE_HAS_RECORDS`, as before.

## Out of scope

- `DELETE /api/connector-entities/:id` has the same order (`validateDelete`'s external-reference 422 before `withUnlocked`). It's a different refusal on a different object; file it separately if it matters.
- Changing the record-count rule itself.
