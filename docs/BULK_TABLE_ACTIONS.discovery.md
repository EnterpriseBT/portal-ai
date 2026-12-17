# Bulk actions on data tables — Discovery

**Issue:** [EnterpriseBT/portal-ai#1304](https://github.com/EnterpriseBT/portal-ai/issues/1304)

**Why this exists.** No table in the app can select rows. A user who wants to delete records, revoke invitations or change several members' roles does it one row at a time, while the agent can already delete or update 100 records per call. Export (#912) also needs a selection to offer "Export selected". The issue sets two constraints from the start: a selection can be "all N matching" on an entity with millions of rows, so nothing may assume it fits in a request, in memory or in one transaction; and bulk actions aren't only CRUD, so the table needs one contract that delete, update and a table's own row actions (revoke, change role) all plug into. Scope is the **existing** row actions made bulk, no new capabilities.

This is the selection pattern in core's `DataTable`, a registry of bulk actions, and one batched, resumable job that applies any registered action to a selection (ids or a filter), row by row under the single-row rules.

## The current shape

### Core table and its gated pieces

| Piece | Location | Note |
|---|---|---|
| `DataTable` props | `packages/core/src/ui/DataTable.tsx:88-131` | Controlled sort, one page of rows from the caller; `variant="grid"` (`:446-458`, `use-grid-navigation.ts`) |
| Row keys | `DataTable.tsx:577` | `key={idx}`: no row-id prop, so selection needs `getRowId` |
| `rowHref` click-through | `DataTable.tsx:579-632` | A click follows the row link unless `isControlClick`; a selection checkbox must count as a control |
| Only checkboxes today | `DataTable.tsx:269` | Inside `ColumnConfigMenu` |
| Gated controls | `ActionGate.ts:16-33`, `GatedButton.tsx:28`, `ActionsMenu.tsx:45`, `ActionsSuite.tsx` | `allow / hide / disable{reason} / upsell`; `pendingGate` |
| Pagination | `apps/web/src/components/PaginationToolbar.component.tsx:242` (`usePagination`), `:520-560` (`queryParams`) | Offset or keyset; `search`, simple filters and `filters = serializeFilterExpression(…)` (`:558`) |
| Stories | `packages/core/src/stories/DataTable.stories.tsx` | No selection, grid or `rowHref` story |

### The audit: who renders `DataTable`, and what each row can do today

| Table | Rows | Existing row actions (SDK) | Paging | Bulk value |
|---|---|---|---|---|
| `EntityRecordDataTable` in `EntityDetail.view.tsx:464` | entity records | none in the table; the record page has Edit/Delete (`EntityRecordDetail.view.tsx:491-525` → `entityRecords.update/delete`); page-level Delete all (`entityRecords.clear`, a job) | server keyset, search + advanced filters (`EntityDetail.view.tsx:245-256`) | **High** — the only table that can reach millions of rows, and the agent's 100-row tools have no UI match |
| `MemberList` (`MemberList.component.tsx:244`, grid) in `MembersTab:177` | members | Remove (`members.remove`, `RemoveMemberDialog`), set roles (`members.setRoles`), set groups (`members.setGroups`) | unpaginated `members.list()` | **High** — onboarding a team means one role change per member |
| `PendingInvitationList` (`:134`) in `MembersTab:196` | invitations | Resend (`invitations.resend`), Revoke (`invitations.revoke`, no confirm) | unpaginated | **High** — clearing stale invitations is a per-row chore |
| Field mappings in `ColumnDefinitionDetail.view.tsx:674` | field mappings | Edit, Delete (`fieldMappings.update/delete`), gated and job-locked (`:120-134`) | server offset | Medium — rarely many at once; deletes 409 on a view pin (`FIELD_MAPPING_DELETE_IN_VIEW`) |
| `Toolpacks.view.tsx:372` | toolpacks | Refresh, Edit, Delete | client-side slice | Low — a handful per org |
| `EntityGroupDetail.view.tsx:290` | group members | Remove, set primary | inline | Low |
| `CuratedViewDetail.view.tsx:126` | view rows | none (page-level Edit/Delete of the view) | server keyset | None — a view conveys read only |
| `AuditLogActivity` (`:142`), `UsageLedgerDialog` (`:103`), `PolicyStatementList` (`:28`), `ConnectorEntity` field mappings (`:101`) | read-only | none | — | None |
| RestApiConnector `InferredColumnsTable` (`:243`) | wizard draft | inline edits on local state | inline | None — not persisted rows |
| `TableWidget`, `VisualDataTable`, `ContentBlockRenderer` | query results | none; render `DataTableBlock`, not `DataTable` | `DataTableBlock` paging | None (export may use them later, #912) |

Two smaller notes: `MemberList` and `PendingInvitationList` row buttons use a raw `disabled` rather than gates (`MemberList.component.tsx:205-219`), and EntityDetail's rows don't carry their record id (it lives in a side map, `EntityDetail.view.tsx:433-449`).

### Jobs, locks and the bulk precedent

| Piece | Location | Note |
|---|---|---|
| Job types | `packages/core/src/models/job.model.ts:44-56`, `:715`, `:760`, `:845`, `:919` | Enum, `JobTypeMap`, `JOB_TYPE_SCHEMAS`, labels, `JOB_LOCK_SCOPES` (computed from metadata at create) |
| DB enum | `apps/api/src/db/schema/jobs.table.ts:23` | pgEnum: a new type is a migration (`ADD VALUE`, never named in the same migration) |
| Processor registry | `apps/api/src/queues/processors/index.ts:26` | Exhaustive `Record<JobType, …>` |
| Worker | `apps/api/src/queues/jobs.worker.ts:150`, `:245-258`, `:337-347` | Retry-aware status, `{processed,total}` progress, result saved on failure too |
| Retries | `jobs.queue.ts:28`, `jobs.service.ts:37` | 3 attempts by default: a bulk job must be safe to run again |
| Locks | `apps/api/src/services/job-lock.service.ts:89`, `:350`, `:384` | Scopes are an entity or a connector instance; `enqueueExclusive` refuses an overlap with 409 |
| Outcome fields | `packages/core/src/models/batch-outcome.util.ts:17`, `:76` | `recordsSucceeded/Failed`; no `skipped` yet |
| Job actor | `apps/api/src/queues/processors/job-actor.util.ts:14` | A userId only; a full `PermissionContext` is rebuilt as `tools.service.ts:595-604` does |
| Bulk transform | `apps/api/src/queues/processors/bulk-transform.processor.ts:215-282`, `bulk-transform.service.ts:51-113` | The keyset-batch precedent: cursor on `entity_record_id`, cancellation check per batch, capped failure list |
| Bulk geocode | `bulk-geocode.processor.ts:228-238` | Loads every row up front — the pattern to avoid |

### Selection and the single-row paths

- **Filters.** The record list route builds its WHERE inline (`apps/api/src/routes/entity-record.router.ts:267-326`): `isValid`, `search` (ILIKE over text columns) and `filters` (`parseFilterPayload`, `utils/filter-sql.util.ts:64`, then `buildFilterSqlForEntity`, `:117`). Nothing else reuses it. Batches can come from `findHydratedMany` with a keyset (`entity-records.repository.ts:769`, `:1030`, `:1129`).
- **Records.** PATCH (`entity-record.router.ts:1329`) and DELETE (`:1504`) run `ParentAccessService.assertOwner(…, "write")` (`parent-access.service.ts:103`), `assertWriteCapability`, then the write inside `withUnlocked({kind:"record"})`. Records are parts of their entity (#829), so one check covers a batch.
- **Seats.** `SeatService.revoke` (`seat.service.ts:445`), `resend`, `setMemberRoles` (`:821`: min one role, hidden custom roles kept, `MEMBER_ROLE_ASSIGNMENT_RESTRICTED`, `LAST_OWNER_ROLE_REMOVAL`, under `withSeatLock`) and `removeMember` (`:673`) each check their permission and audit one entry per row.
- **Agent tools.** `entity_record_delete` / `entity_record_update` take 1–100 explicit items, all or nothing; their permission gate refuses the whole call on the first refusal (`permission-gate.service.ts:38`, `:274`).
- **Audit.** Seat actions audit per row already; record writes audit nothing today (`connector-entity.router.ts:1146-1152`'s per-operation `data.delete` is the nearest precedent).

## The design space

### Decision 1 — Which tables get wired

**A. The three high-value tables:** entity records, members, pending invitations. **B. Add field mappings.** **C. Everything with a row action.**

| | A | B | C |
|---|---|---|---|
| Covers the issue's named actions | Yes | Yes | Yes |
| New edge cases | records + seats | + view-pin 409s, column-definition job locks | + toolpacks' remote refresh, group primaries |
| Real user demand | High | Medium | Low |

**Lean: A.** They hold the volume and the issue's named actions; field mappings are the first follow-up, flagged in "What this doesn't decide".

### Decision 2 — What each table's actions are

| Table | Bulk actions | Single-row counterpart |
|---|---|---|
| Entity records | **Delete**; **Edit** (set one or more fields, each to one value) | record DELETE; record PATCH |
| Members | **Add role**, **Remove role**, **Remove from organization** | `setMemberRoles` with the member's roles ± one; `removeMember` |
| Pending invitations | **Revoke**, **Resend** | `SeatService.revoke`, `resend` |

"Update" on records is a **bulk edit**: the record's own update is a field patch, so the bulk form is the edit dialog with each field left unchanged unless the user sets it, and the chosen values go into one patch applied to every selected row. One field or several costs the same, one write per row. The patch shape (`{field: value}` per record) is the one the editable grid's batch save sends (Decision 8). Only fields the record edit dialog lets the user change are offered (Decision 8). On members it's add/remove one role rather than replacing every member's set, which a bulk form would make destructive by accident. Set groups stays per row (add/remove group is a cheap follow-up, not named by the issue).

**Lean: as tabled.**

### Decision 3 — The contract: one registry or targets + actions

**A. Flat action registry**, each action resolving its own rows. **B. Targets + actions:** a small closed set of **targets** (`entity_record`, `member`, `invitation`) owns how a selection resolves into keyset batches, its lock scopes and how a filter is read; **actions** attach to a target and own their input schema, permission, confirmation and per-batch apply.

| | A | B |
|---|---|---|
| Adding a delete-like action | repeats selection + batching | one entry |
| Export (#912) | another bespoke resolver | an action (or reader) on the same targets |
| Where the "one request, never in memory" rule lives | in every action | once, in the target |

**Lean: B.** The definition (id, label, icon, destructive, target, capability, input schema) lives in core so web and the agent read one list; the handler (`applyBatch`) lives in an exhaustive API map keyed by action id, so a missing handler fails type-check. A table registers which action ids it offers; nothing else changes.

### Decision 4 — How a selection travels

**A. Ids only** (cap ~ a page). **B. Ids or a filter:** `{kind:"ids", ids}` (≤ 500) or `{kind:"filter", search, filters, isValid}`, the same fields the list query sends, scoped by the target (an entity id for records). **C. Filter plus excluded ids.**

| | A | B | C |
|---|---|---|---|
| "All N matching" | No | Yes | Yes |
| Uncheck one after "all matching" | n/a | drops back to the page's ids | Yes |
| Request size | bounded | bounded | bounded if excludes are capped |

**Lean: B.** C is a later refinement; B keeps the server's selection exactly what the list shows. The job fences a filter selection to rows created before it was enqueued, so rows that arrive mid-run aren't swept in.

### Decision 5 — The job

One `bulk_action` JobType; metadata `{actionId, target, selection, input, userId}`; lock scopes from metadata (`entity_record` → the entity's scope; seats → `[]`, serialized by the existing seat lock). The processor walks the target's keyset cursor in batches (records: 1,000 per batch on `entity_record_id`, like bulk transform), and per batch: re-checks permission with a freshly built `PermissionContext`, applies the action in its own transaction, then saves `{cursor, processed, skipped, skippedByReason}` on the job. A retry resumes from the saved cursor, so its counts stay exact and a failure partway reports the rows committed before it. Seats reuse the `SeatService` methods per row (same checks, same per-row audit); records use batched writes sharing the single-row validation (`RecordWriteService`), because per-row PATCH can't reach millions.

**Lean: as described.** Cancellation is checked per batch, as bulk transform does.

### Decision 6 — Skips

A row is **skipped**, never failed, when its single-row path would refuse it: permission (`PERMISSION_DENIED`), a row rule (`LAST_OWNER_ROLE_REMOVAL`, `MEMBER_ROLE_ASSIGNMENT_RESTRICTED`, not pending), or gone. Results carry `skipped` and `skippedByReason: {code, count, sampleIds≤50}[]`. A conflicting **job** lock on records is refused at enqueue (409) instead, because scopes are per entity: the bulk job holds its entity exclusively, so no other job can lock its rows mid-run.

**Lean: as described.**

### Decision 7 — Agent parity

**A. Extend `entity_record_delete/update`** with a filter mode. **B. One new `bulk_action_start` tool** taking `{actionId, target, selection, input}`, the same body as the API route, returning `resultKind: "progress"`; listed in both the records and RBAC packs (as `share_grantee_search` is listed twice). **C. One tool per target.**

| | A | B | C |
|---|---|---|---|
| Seats covered | No | Yes | Yes |
| Same code path as the UI | partly | Yes | Yes |
| Tool count / prompt budget | 0 | +1 | +3 |

**Lean: B.** The 100-item tools stay for small explicit edits. Authorization is the enqueue service's (target-level check up front, per-row in the job), so the tool can't diverge from the route.

### Decision 8 — Relation to the editable grid (Phase 1 1.8, #1352)

#1352 (an editable grid on the records view: cell edits, paste from a spreadsheet, batch saves, synced fields read-only until overrides in 1.9) depends on this ticket. The two overlap but don't replace each other: the grid writes **different** values per row over what's loaded (it targets ~10,000 rows); bulk edit writes the **same** values over a selection that can be "all N matching", which the grid can't reach. What this ticket builds so the grid reuses it rather than duplicates it:

1. **One selection.** Row identity (`getRowId`) and selection live in core's `DataTable`, in both the native and `variant="grid"` forms, so the grid's row selection and "delete rows" are this selection and this bulk delete.
2. **One batched record writer.** A service that applies per-record field patches to a batch of records in one transaction under `withUnlocked`, coercing and validating each value by its column type (the rules `record-field-serialization.util.ts` and `RecordWriteService` hold today) and reporting per-record, per-field errors. The bulk job calls it batch by batch; the grid's save calls it directly.
3. **The synced-field rule.** Bulk edit and bulk delete offer only what the record edit dialog lets the user change: a field the next sync would overwrite isn't offered, and a synced entity's records get no bulk actions until overrides (1.9) give them somewhere to land. Otherwise the next sync silently undoes a bulk edit.
4. **One write path for history.** Bulk edits and grid saves go through the writer above, so record history (1.7, "with who made them") hooks one place.

Not taken from 1.8: paste, undo, cell editing or adding rows. The records table gains no edit mode here.

**Lean: as listed.**

## Tradeoff comparison

|  | D1 three tables | D3 targets + actions | D4 ids or filter | D5 resumable batched job | D7 one tool | D8 shared writer |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| New pattern | No | Yes | Yes | Yes (resume cursor) | No | Yes (batch record writer) |
| Contract change | No | Yes (core) | Yes (API body) | Yes (JobType + migration) | Yes (tool) | No (internal service) |

## Recommendation

1. Wire entity records, members and pending invitations; leave every other table unchanged.
2. Record actions: delete, edit (one or more fields, each to one value). Member actions: add role, remove role, remove from organization. Invitation actions: revoke, resend.
3. Core gains opt-in `DataTable` selection (`selection` + `getRowId` props, a page header checkbox with indeterminate state, rows' checkboxes counted as controls), a `BulkActionBar` (count, gated actions, a trailing slot for "Export selected") and a "select all N matching" banner, all pure UI and reviewed in Storybook first.
4. Core holds the bulk-action registry (definitions by target); the API holds an exhaustive handler map; a table lists the action ids it offers.
5. `POST /api/bulk-actions` takes `{actionId, target, selection, input}`, checks the target-level permission, and enqueues one `bulk_action` job (records via `enqueueExclusive` on the entity's scope).
6. The job resolves the selection server-side in keyset batches, re-authorizes per batch, commits per batch, saves a resume cursor and counts, and reports processed / skipped with reasons.
7. A new `bulk_action_start` agent tool sends the same body; its description, mirror and `system.prompt.ts` routing say when to use it over the 100-item tools.
8. Record bulk jobs write one audit entry per job; seat actions keep their per-row entries.
9. Record writes go through one batched record writer (per-record patches, column-type validation, per-field errors) that the bulk job uses now and the editable grid (#1352) reuses; bulk record actions offer only fields and entities the record edit dialog can change.

## Open questions

1. **Ids cap.** How many explicitly selected ids may cross pages before the user must pick "all matching"? Lean: 500; members and invitations lists are unpaginated, so their "page" is the whole list.
2. **Confirming "all matching" deletes.** Plain count confirmation, or typed confirmation as `ClearEntityRecordsDialog` does? Lean: typed confirmation for an "all matching" delete, plain confirmation for explicit ids.
3. **Resend in bulk.** It sends an email per row. Lean: include it; resend already rate-limits per invitation, and the job's per-row path inherits that.
4. **Edit values that fail validation.** A value that fails its field's validation: skip the row or refuse up front? Lean: validate each chosen value once against its field before enqueueing (the same values go to every row), so it's a 400 naming the field, not a million skips.
5. **Where the completion toast comes from when the user has left the page.** Lean: the Jobs list carries the result; the toast follows the existing `awaitJobCompletion` pattern while the page is open, as Delete all records does today.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: record jobs take the entity's scope exclusively at enqueue (one bulk job per entity at a time, writes 409 while it runs); seat rows go through `withSeatLock`; a resume cursor makes BullMQ retries and stall re-deliveries exact rather than double-counting. A stall re-delivery running two passes concurrently is covered by the session advisory lock pattern (#460) keyed on the job id.
- **Accuracy & auditability.** Lean: counts are persisted after each committed batch, so a failure reports exactly what changed; skip reasons carry codes and sample ids; seat actions audit per row, record jobs per job with counts.
- **Failure modes.** Lean: fail closed on authorization (a refused batch is skipped, never applied); a dependency failure fails the job with the committed count, and nothing done is rolled back.
- **Scale & unbounded growth.** Lean: bounded batches, one transaction each, keyset cursor, no in-memory selection; the request body is bounded (≤ 500 ids or one filter); the skip sample is capped.
- **Multi-tenancy.** Lean: the target loads org-scoped; a filter selection is always scoped to an entity or the org's seats; the job acts as its creator in the creator's org.
- **Contract stability.** Lean: targets + actions let #912 add export without touching the table, bar, selection or route; tiers aren't consulted (every tier, `free` cost hint).
- **Data lifecycle.** N/A because bulk delete follows each object's existing delete semantics (records soft-delete into the existing retention purge).

## What this doesn't decide

- **Field-mapping, toolpack and group-member bulk actions:** the audit ranks them below the three wired tables; field mappings are the natural next ticket.
- **Excluding rows from an "all matching" selection:** a refinement of Decision 4 once the base ships.
- **Export itself (#912):** only the bar's slot.
- **The editable grid itself (#1352):** paste, undo and cell editing; this ticket only builds the selection and the batched writer it reuses.
- **Bulk set groups on members:** not named by the issue; cheap to add as an action later.
- **Undo, toolpack tools from the bar, bulk transform, a CLI surface:** out of scope per the issue.

## Next step

`docs/BULK_TABLE_ACTIONS.spec.md` pins the registry types, the route body and errors, the `bulk_action` job metadata/result schemas and migration, the selection props, and the agent tool; `docs/BULK_TABLE_ACTIONS.plan.md` slices it roughly as: core selection + bar in Storybook (sign-off), registry + job type + migration, the batched record writer, the record target and its actions, the seat targets and actions, the route + web wiring per table, the agent tool, then Help and the release note.
