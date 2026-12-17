# Bulk actions on data tables — Plan

**TDD-sequenced implementation of #1304: core selection UI (Storybook sign-off first), the bulk-action contract and job schemas, the shared batched record writer, the targets, handlers and resumable `bulk_action` processor, the route, web wiring on the three tables, the agent tool, then Help.**

Spec: `docs/BULK_TABLE_ACTIONS.spec.md`. Discovery: `docs/BULK_TABLE_ACTIONS.discovery.md`. Issue: #1304. Groundwork for the editable grid (#1352); reserves the "Export selected" slot for #912.

Nine slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1304-bulk-table-actions`** (PR #1367) — one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly — `feedback_use_npm_test_scripts`):

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run of the touched files; (4) `npm run lint && npm run type-check` in each touched package, and a root `npm run build` after any core change (a core change ripples into web/site fixtures, and core's NodeNext build needs `.js` on relative imports); (5) next slice.

Sequencing rationale:

- **Slice 1** — core selection UI, pure and unwired, so product can sign off in Storybook while the backend lands. Carries the release note (first shipped-source change).
- **Slice 2** — the contract, registry and job schemas in core: every later slice types against them.
- **Slice 3** — migration + `RecordBatchWriteService` + filter extraction: the shared write and selection primitives, refactoring the single-row paths onto them with no behaviour change (#1352's groundwork lands here).
- **Slice 4** — targets and handlers, unit-shaped over slice 3, no job yet.
- **Slice 5** — the processor (checkpoint, resume, advisory lock, audit) and the worker's keep-checkpoint-on-failure.
- **Slice 6** — the route: the first externally reachable surface.
- **Slice 7** — web wiring on records, members and invitations (needs slice 1's sign-off).
- **Slice 8** — the agent tool over the same service.
- **Slice 9** — Help content and the Jobs detail summary polish.

---

## Slice 1 — `DataTable` selection, `BulkActionBar`, `SelectAllMatchingBanner` (Storybook)

Opt-in selection in core's table plus the bar and banner, all pure UI. No page uses them yet.

**Files**

- Edit: `packages/core/src/ui/DataTable.tsx` — `getRowId`, `selection`, `rowSelectLabel`; checkbox column (native + grid), header checkbox with indeterminate, `isControlClick` coverage, rows keyed by `getRowId`.
- New: `packages/core/src/ui/BulkActionBar.tsx`, `packages/core/src/ui/SelectAllMatchingBanner.tsx` (+ ui barrel).
- Edit: `packages/core/src/stories/DataTable.stories.tsx`; New: `BulkActionBar.stories.tsx` — nothing selected, some, whole page, all N matching, actions disabled with a reason (permission, lock), pending.
- New: `release-notes/unreleased/1304-bulk-table-actions.md` (`kind: feature`).

**Steps**

1. **Tests (spec Core UI cases, ≈ 18).** `__tests__/ui/DataTable.test.tsx`: no selection column by default (existing snapshot-free assertions unchanged); row and header toggles; indeterminate; all-matching then uncheck one; checkbox doesn't follow `rowHref`; grid Space toggles; axe. `BulkActionBar.test.tsx` / `SelectAllMatchingBanner.test.tsx`: count in `role="status"`; disabled gate focusable with reason; trailing slot; pending; banner states; axe. Run; fail.
2. **Implement.** Green.
3. Lint, type-check, root build.

**Done when:** the stories render every state and the tests pass; no app code references the new props. **Product signs off the stories before slice 7.**

**Risk:** the row key change from index to `getRowId` must fall back to the index when `getRowId` is absent.

---

## Slice 2 — Contract, registry and `bulk_action` job schemas (core)

**Files**

- New: `packages/core/src/contracts/bulk-action.contract.ts`, `packages/core/src/registries/bulk-actions.ts` (+ barrels).
- Edit: `packages/core/src/models/job.model.ts` — `bulk_action` in `JobTypeEnum`, `BulkActionMetadataSchema`, `BulkActionResultSchema`, `JobTypeMap`, `JOB_TYPE_SCHEMAS`, `JOB_TYPE_LABELS`, `JOB_LOCK_SCOPES`, `JOB_LOCK_KEYS` (`portalId`).
- Edit: `packages/core/src/models/audit-log.model.ts` — `data.bulk_delete`, `data.bulk_update`.
- Edit (API, to stay compilable): `apps/api/src/queues/processors/index.ts` — a `bulk_action` processor stub that throws `UnrecoverableError("not implemented")`, replaced in slice 5; `apps/api/src/db/schema/jobs.table.ts` enum value (migration in slice 3).

**Steps**

1. **Tests (≈ 16).** `__tests__/contracts/bulk-action.contract.test.ts`: strict body; ids 1–500, duplicates; filter only for records; action/target mismatch; each input schema. `__tests__/models/job.model.test.ts`: checkpoint and final result parse; lock scopes per target; `strict-request-bodies` sweep passes. Run; fail.
2. **Implement.** Green.
3. Lint, type-check (core + api), root build.

**Done when:** core exports the contract and registry; `JobType` exhaustiveness compiles everywhere.

**Risk:** the drizzle enum must match before the migration exists — generate it in slice 3 from this schema edit, and keep the stub unreachable (no route enqueues it yet).

---

## Slice 3 — Migration, `RecordBatchWriteService`, `EntityRecordFilterService`

The shared primitives, with the single-row paths moved onto them.

**Files**

- New: `apps/api/drizzle/0155_add-bulk-action-job-type.sql` + `meta/_journal.json` + `meta/0155_snapshot.json` (`npm run db:generate -- --name add-bulk-action-job-type`).
- New: `apps/api/src/services/record-batch-write.service.ts`, `apps/api/src/services/entity-record-filter.service.ts`.
- Edit: `apps/api/src/services/record-write.service.ts` (`patchRecord` → `patchMany` of one), `apps/api/src/routes/entity-record.router.ts` (list WHERE → `buildWhere`; DELETE → `deleteMany`).

**Steps**

1. **Tests (≈ 13).** `__tests__/services/record-batch-write.service.test.ts` and `__integration__/services/record-batch-write.integration.test.ts`: invalid values saved and listed; missing ids; wide table + count cache; delete marks wide rows. `__integration__/services/entity-record-filter.integration.test.ts`. The existing record PATCH/DELETE and list-route integration suites stay green untouched. Run; fail.
2. **Implement.** Green.
3. Lint, type-check; `npm run lint:migrations`.

**Done when:** single-row PATCH, DELETE and the list route run through the new services with their existing tests unchanged; the migration applies on a fresh DB.

**Risk:** filter extraction drift — the list route's tests are the guard; diff its WHERE before and after.

---

## Slice 4 — Targets and handlers

**Files**

- New: `apps/api/src/services/bulk-action/targets.ts`, `apps/api/src/services/bulk-action/handlers.ts`.
- Edit: `apps/api/src/queues/processors/job-actor.util.ts` — `resolveJobPermissionContext(userId, organizationId)`.
- Edit: `apps/api/src/constants/api-codes.constants.ts` — `BULK_ACTION_INVALID_PAYLOAD`, `BULK_ACTION_ROW_UNCHANGED`.

**Steps**

1. **Tests (≈ 14, integration).** `__integration__/services/bulk-action-targets.integration.test.ts`: `authorizeStart` per target (404 cross-org, 403 read-only, 422 synced, permission named); `nextBatch` keyset order, fence, filter and ids; seat ids outside the org skipped. `__integration__/services/bulk-action-handlers.integration.test.ts`: record delete/edit batches (permission re-check skips the batch, missing → not found); member add/remove role (unchanged, last owner, restricted role skips); remove member; revoke non-pending skip; resend. Run; fail.
2. **Implement.** Green.
3. Lint, type-check.

**Done when:** every action's handler applies a batch and reports succeeded / invalid / skipped with codes.

---

## Slice 5 — The `bulk_action` processor

**Files**

- New: `apps/api/src/queues/processors/bulk-action.processor.ts` (replaces the stub); `apps/api/src/services/bulk-action/bulk-action.service.ts` (`start`, enqueue only — no route yet).
- Edit: `apps/api/src/queues/jobs.worker.ts` — keep a processor-stored checkpoint as the result when the processor throws, for `bulk_action` only.
- Edit: `apps/api/src/services/jobs.service.ts` — `updateResult(jobId, result)` if absent.

**Steps**

1. **Tests (≈ 16, integration).** `__integration__/queues/bulk-action.processor.integration.test.ts`: filter delete over 2,500 rows in 3 batches with progress; fence excludes later rows; edit counts invalid; permission lost mid-job skips the rest; resume from a checkpoint gives exact totals; a thrown batch leaves the previous checkpoint and status failed; a second concurrent pass is superseded; cancellation between batches; record audit entry once; seat jobs per-row audit; all-skipped classifies completed; `start` enqueues exclusive (409 on overlap) for records and plain for seats. Existing worker tests for other job types unchanged. Run; fail.
2. **Implement.** Green.
3. Lint, type-check.

**Done when:** a `bulk_action` job created through `BulkActionService.start` runs to an exact result, resumably.

**Risk:** the worker change must not alter any other type's failure result — scope it by job type and keep their tests green.

---

## Slice 6 — `POST /api/bulk-actions`

**Files**

- New: `apps/api/src/routes/bulk-action.router.ts`; Edit: `apps/api/src/routes/protected.router.ts`, `apps/api/src/config/swagger.config.ts` (components), `apps/api/src/__tests__/config/route-authorization.map.ts` (`locks: { enqueues: "bulk_action" }`).

**Steps**

1. **Tests (≈ 16).** `__integration__/routes/bulk-actions.integration.test.ts`: 202 + job per action; strict-body 400; ids cap; filter on seats 400; bad filter's code; cross-org 404; read-only 403; synced 422; running job 409; seat permissions 403 naming them; job metadata redacted for another member. Route-map and OpenAPI guards pass. Run; fail.
2. **Implement.** Green.
3. Lint, type-check.

**Done when:** the route starts every action and every refusal matches the spec.

---

## Slice 7 — Web wiring: records, members, invitations

Starts only after product has signed off slice 1's stories.

**Files**

- New: `apps/web/src/api/bulk-actions.api.ts` (+ `sdk.ts`), `apps/web/src/utils/use-table-selection.util.ts`, `apps/web/src/components/BulkEditRecordsDialog.component.tsx`, `apps/web/src/components/ConfirmBulkActionDialog.component.tsx`.
- Edit: `apps/web/src/views/EntityDetail.view.tsx`, `apps/web/src/components/EntityRecordDataTable.component.tsx` (row ids, selection, bar, banner), `apps/web/src/components/MembersTab.component.tsx`, `MemberList.component.tsx`, `PendingInvitationList.component.tsx`.

**Steps**

1. **Tests (≈ 37).** `__tests__/api/bulk-actions.api.test.ts`; `use-table-selection.util.test.ts` (clears on filter, search, org, start); `BulkEditRecordsDialog.test.tsx` and `ConfirmBulkActionDialog.test.tsx` (Dialog & Form checklist, leave-unchanged fields, typed confirm for a filter delete, axe); `EntityDetail.view.test.tsx` and `MembersTab.test.tsx` (gates by permission and lock, synced entity disabled with reason, start sends ids or filter, toast, invalidation). Web guards (dialog contract, action gate, mutation toast/invalidate, permission-denied invalidation, component axe) pass. Run; fail.
2. **Implement.** Green.
3. Lint, type-check, `lint:web-bundle`.

**Done when:** the three tables run every action end to end against the dev stack.

**Risk:** bundle budget — the dialogs load lazily if the budget is tight.

---

## Slice 8 — Agent tool `bulk_action_start`

**Files**

- New: `apps/api/src/tools/bulk-action-start.tool.ts`.
- Edit: `apps/api/src/services/tools.service.ts`, `packages/core/src/registries/builtin-toolpacks.ts` (capability in `entity_management` + `member_management`, `TOOL_AUTHORIZATION`, mirror), `apps/api/src/__tests__/services/agent-prefix.budgets.ts`, `apps/api/src/prompts/system.prompt.ts`, `entity_record_delete` / `entity_record_update` descriptions (point at the bulk tool past 100).

**Steps**

1. **Tests (≈ 6).** `__tests__/tools/bulk-action-start.tool.test.ts` (serializes the filter object, passes `portalId`, returns the progress block, relays refusals); schema parity, budget, prompt and pack-listing tests. Run; fail.
2. **Implement.** Green.
3. Lint, type-check (core + api), root build.

**Done when:** the agent starts the same job as the route, under the same refusals.

---

## Slice 9 — Help and the Jobs summary

**Files**

- Edit: `packages/core/src/content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts` (+ `help-search` aliases if a phrasing misses), `apps/web/src/views/JobDetail.view.tsx` (typed `bulk_action` summary), `release-notes/unreleased/1304-bulk-table-actions.md` (final wording).

**Steps**

1. **Tests (≈ 4).** Help findability paraphrases; `permission-copy` guards; `JobDetail.view.test.tsx` summary. Run; fail.
2. **Implement.** Green.
3. Lint, type-check, root build, `npm run lint:release-notes`.

**Done when:** Help answers bulk actions and skips, and the Jobs detail shows processed / changed / invalid / skipped by reason.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core selection UI + stories, release note | core tests, root build, **Storybook sign-off** |
| 2 | Contract, registry, job schemas | core tests, api type-check |
| 3 | Migration, batch writer, filter service | api unit + integration, `lint:migrations` |
| 4 | Targets, handlers | api integration |
| 5 | Processor, worker checkpoint | api integration |
| 6 | Route | api integration, route-map guard |
| 7 | Web wiring | web tests + guards, bundle budget |
| 8 | Agent tool | api + core parity/budget tests |
| 9 | Help, Jobs summary | core + web tests, `lint:release-notes` |

## Cross-slice notes

- **Migration ordering:** the enum value is added alone (never named in the same migration); commit the journal and snapshot with it.
- **Core ripples:** any core type change needs a root `npm run build` before pushing; the dev servers run core's dist, so rebuild core before a local smoke.
- **Permission copy** names permissions, never roles, in refusals, skip messages, Help and the tool description.
- **Doc surfaces in this PR:** glossary, FAQ, troubleshooting, tool description + mirror, `system.prompt.ts`, release note; `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` if the selection pattern changes an ACR row's evidence.
- **Invalidation:** the web start call invalidates through `invalidate`; job completion refreshes through `awaitJobCompletion`, as Delete all records does.

## Next step

Implementation starts on this branch with slice 1, tests first, once the discovery, spec and plan are confirmed.
