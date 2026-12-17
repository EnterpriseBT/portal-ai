# Bulk actions on data tables — Spec

Pins the contract for #1304: row selection and a bulk-action bar in core's `DataTable`, a registry of bulk actions over three targets, one `bulk_action` job that applies an action to a selection in batches, the route and agent tool that start it, and the batched record writer the editable grid (#1352) reuses. Decisions come from `docs/BULK_TABLE_ACTIONS.discovery.md`.

## Key decisions (flag for review)

1. **Three targets, seven actions.** `entity_record`: delete, edit. `member`: add role, remove role, remove from organization. `invitation`: revoke, resend. Every other table is unchanged.
2. **Selection** is `{kind:"ids", ids}` (1–500 unique) or, for `entity_record` only, `{kind:"filter", search?, filters?, isValid?}`, the fields the record list query sends. Members and invitations lists are unpaginated, so their "all" is the whole list and travels as ids.
3. **Bulk edit stores what the single-row edit stores.** The record PATCH path doesn't refuse an invalid value: it saves it and marks the record invalid (`RecordWriteService.patchRecord`, `isValid` + `validationErrors`). Bulk edit does the same through the shared writer, and the result counts `recordsInvalid`. The bulk edit form validates in the browser with the edit dialog's rules (`validateRequiredFields`), so a bad value is caught before it's sent. (This replaces discovery's "400 up front": a server-side refusal the single-row path doesn't have would break parity.)
4. **Writable only.** Record actions need entity write (`ParentAccessService.assertOwner(…,"write")`) and a writable connector (`assertWriteCapability`, 422 `CONNECTOR_INSTANCE_WRITE_DISABLED`). Synced entities show the actions disabled with that reason.
5. **One `bulk_action` job**, resumable: it saves a checkpoint (cursor and counts) after every committed batch, a retry resumes from it, and a stall re-delivery can't run two passes (session advisory lock on the job id).
6. **Locks.** A record job takes its entity's scope exclusively at enqueue (`enqueueExclusive`; 409 `ENTITY_LOCKED_BY_JOB` on overlap). Seat jobs lock no scope; each row runs under the seat lock the single-row method already takes.
7. **Skips, not failures.** A row the single-row path would refuse is skipped with that path's code; the job reports `recordsSkipped` and `skippedByReason` (code, message, count, up to 50 sample ids). Skips never undo committed rows.
8. **Confirmation.** Destructive actions confirm with the row count. A delete over a filter selection ("all N matching") asks the user to type the entity's name, as Delete all records does.
9. **Agent parity** through one `bulk_action_start` tool, listed in `entity_management` and `member_management`, that runs the same service as the route.
10. **Every tier**, `costHint: "free"`.

## Scope

### In scope
- Core: `DataTable` selection props, `BulkActionBar`, `SelectAllMatchingBanner`, stories; the bulk-action contract and registry; the `bulk_action` job schemas.
- API: migration for the job type, `RecordBatchWriteService`, the record filter extraction, `BulkActionService`, targets and handlers, the processor, `POST /api/bulk-actions`, audit actions, the agent tool.
- Web: selection wiring and bulk actions on EntityDetail's records table, `MemberList` and `PendingInvitationList`; the edit form, confirm dialogs, SDK, invalidation, toasts.
- Docs: glossary, FAQ, troubleshooting, tool description and mirror, system prompt, release note.

### Out of scope
- Other tables (field mappings first, as a follow-up ticket); excluded ids in a filter selection; export (#912) beyond the bar's slot; bulk set groups; undo; toolpack tools from the bar; bulk transform; a CLI surface; the editable grid itself (#1352).

## Surface

### Core — `packages/core/src/contracts/bulk-action.contract.ts` (new)

```ts
export const BULK_ACTION_MAX_IDS = 500;

export const BulkTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("entity_record"), connectorEntityId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("member") }).strict(),
  z.object({ kind: z.literal("invitation") }).strict(),
]);

export const BulkSelectionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ids"),
    ids: z.array(z.string().min(1)).min(1).max(BULK_ACTION_MAX_IDS)
      .refine((a) => new Set(a).size === a.length, "Duplicate ids"),
  }).strict(),
  z.object({
    kind: z.literal("filter"),
    search: z.string().max(200).optional(),
    filters: z.string().optional(),          // base64 FilterExpression, as the list query
    isValid: z.boolean().optional(),
  }).strict(),
]);

export const BulkActionStartRequestSchema = z.object({
  actionId: BulkActionIdSchema,
  target: BulkTargetSchema,
  selection: BulkSelectionSchema,
  input: z.unknown(),                         // parsed against the action's inputSchema
}).strict()
  .refine((b) => BULK_ACTIONS[b.actionId].target === b.target.kind, { path: ["actionId"], message: "Action doesn't apply to this target" })
  .refine((b) => b.selection.kind === "ids" || b.target.kind === "entity_record", { path: ["selection"], message: "Only records can be selected by filter" });

export const BulkActionStartResponseSchema = z.object({
  jobId: z.string(),
  expectedRows: z.number().int().nonnegative(),
});
```

### Core — `packages/core/src/registries/bulk-actions.ts` (new)

```ts
export const BulkActionIdSchema = z.enum([
  "entity_record.delete", "entity_record.edit",
  "member.add_role", "member.remove_role", "member.remove",
  "invitation.revoke", "invitation.resend",
]);
export type BulkActionId = z.infer<typeof BulkActionIdSchema>;

export interface BulkActionDefinition<I extends z.ZodTypeAny = z.ZodTypeAny> {
  id: BulkActionId;
  target: BulkTarget["kind"];
  label: string;                 // "Delete", "Edit", "Add role", …
  icon: IconName;
  destructive: boolean;
  /** "typed-for-filter": typed confirmation when the selection is a filter. */
  confirm: "none" | "count" | "typed-for-filter";
  inputSchema: I;                // strict
  /** The permission a refusal names (#711); the web gates on it. */
  permission: "entity.write" | "member.role.assign" | "member.remove" | "member.invite";
}

export const BULK_ACTIONS: { [A in BulkActionId]: BulkActionDefinition } = { … };
```

Inputs: `entity_record.delete` `{}`; `entity_record.edit` `{ data: Record<string, unknown> }` (≥ 1 key; keys are field-mapping keys, values as the record edit dialog sends them); `member.add_role` / `member.remove_role` `{ roleSlug: string }`; `member.remove` `{}`; `invitation.revoke` `{}`; `invitation.resend` `{ sendEmail: boolean }`. Delete and remove confirm `count` (`entity_record.delete`: `typed-for-filter`); revoke confirms `count`; the rest `none`.

### Core — `packages/core/src/models/job.model.ts`

- `JobTypeEnum` gains `"bulk_action"`; `JOB_TYPE_LABELS.bulk_action = "Bulk action"`.
- `BulkActionMetadataSchema = z.object({ actionId, target: BulkTargetSchema, selection: BulkSelectionSchema, input: z.unknown(), organizationId: z.string(), userId: z.string(), portalId: z.string().nullable(), expectedRows: z.number().int().nonnegative(), fenceCreatedAt: z.number().int() })`. `portalId` is set when the agent started it (and feeds `JOB_LOCK_KEYS`, as bulk transform does).
- `BulkActionResultSchema = BatchOutcomeFieldsSchema.extend({ recordsSkipped, recordsInvalid, skippedByReason: z.array(z.object({ code: z.string(), message: z.string(), count: z.number().int().nonnegative(), sampleIds: z.array(z.string()).max(50) })), cursor: z.string().nullable(), complete: z.boolean() })`. `recordsProcessed` = rows visited; `recordsSucceeded` = rows changed; `recordsFailed` = 0 unless the job failed mid-batch (then the failed batch's rows are neither succeeded nor skipped; the counts stay what was committed). The same shape is the checkpoint (`complete: false`).
- `JOB_LOCK_SCOPES.bulk_action = (m) => target.kind === "entity_record" ? entities(target.connectorEntityId) : []`.
- `JobTypeMap`, `JOB_TYPE_SCHEMAS` entries.

### Core — `packages/core/src/ui/DataTable.tsx`

```ts
export interface DataTableSelection {
  selectedIds: ReadonlySet<string>;
  /** Every row matching the list's current filter, not just the loaded page. */
  allMatching: boolean;
  onChange: (next: { selectedIds: ReadonlySet<string>; allMatching: boolean }) => void;
  isRowSelectable?: (row: Record<string, unknown>) => boolean;
}
// DataTableBaseProps gains:
getRowId?: (row: Record<string, unknown>) => string;   // required when `selection` is set; also the row key
selection?: DataTableSelection;
rowSelectLabel?: (row: Record<string, unknown>) => string; // checkbox name: "Select <row>"
```

- A leading checkbox column (native and `variant="grid"`); a header checkbox ("Select all on this page") that is checked, unchecked or indeterminate for the page. While `allMatching`, every row shows checked; unchecking one sets `allMatching: false` with the page's other ids selected.
- The checkbox counts as a control for `rowHref` (`isControlClick`), and in the grid it is a cell the arrow keys reach; Space toggles it.
- Without `selection`, the table renders exactly as today (no column).

### Core — `packages/core/src/ui/BulkActionBar.tsx`, `SelectAllMatchingBanner.tsx` (new)

```ts
export interface BulkActionBarProps {
  count: number;                       // rows selected (the total when allMatching)
  allMatching: boolean;
  onClear: () => void;
  // The actions: any controls, or a render function. The bar knows no actions,
  // so a new one (Export selected, #912) is a button the page renders.
  children?: React.ReactNode | ((bar: BulkActionBarRenderProps) => React.ReactNode);
}
export interface BulkActionBarRenderProps {
  count: number; allMatching: boolean;
  clear: () => void;                   // the bar's onClear
  pending: boolean;                    // an action passed through run is starting
  gate: (gate?: ActionGate) => ActionGate; // held at disable "Starting…" while pending; hide stays hide
  run: (action: () => unknown) => () => void; // pending until the action's promise settles; refuses a second run
}
export interface SelectAllMatchingBannerProps {
  pageCount: number; totalMatching: number; allMatching: boolean;
  onSelectAllMatching: () => void;
}
```

- The bar renders only when `count > 0`; its count ("3 selected", "All 12,408 selected") is a `StatusMessage` (`role="status"`), so changes are announced. Each action is the page's own `GatedButton` (its label, icon, colour, red for a delete, and gate), so a `disable` gate keeps the control focusable with its reason. With nothing selected the bar renders only its live region, so the first selection is announced.
- The banner shows when the whole page is selected and `totalMatching > pageCount`: "All 50 on this page are selected. Select all 12,408 matching" / "All 12,408 matching are selected." (no clear of its own: the bar's Clear selection undoes it).

### API — migration

`npm run db:generate -- --name add-bulk-action-job-type`: `ALTER TYPE "job_type" ADD VALUE 'bulk_action';` (the value is never named elsewhere in the same migration). Journal and snapshot committed with it.

### API — `apps/api/src/services/entity-record-filter.service.ts` (new)

`EntityRecordFilterService.buildWhere(connectorEntityId, q: { search?, filters?, isValid? }, tx?) → Promise<SQL>`: the WHERE the list route builds today (`entity-record.router.ts:267-326`: `isValid`, ILIKE `search` over text columns, `parseFilterPayload` + `buildFilterSqlForEntity`), moved verbatim; the list route calls it. Errors unchanged (the route's existing filter codes).

### API — `apps/api/src/services/record-batch-write.service.ts` (new)

```ts
static async patchMany(tx: DbClient, args: {
  connectorEntityId: string;
  patches: { recordId: string; patch: { data?: Data; normalizedData?: Data } }[];   // ≤ BULK_ACTION_BATCH_SIZE; one record's patches apply in order
  userId: string;
}): Promise<{ updated: string[]; invalid: string[]; missing: string[] }>;

static async deleteMany(tx: DbClient, args: {
  connectorEntityId: string; recordIds: string[]; userId: string;
}): Promise<{ deleted: string[]; missing: string[] }>;
```

- `patchMany` locks the rows (`FOR UPDATE`), merges and normalizes with `RecordWriteService.mergePatch` / `normalize` (one `loadMappings` per call), updates `entity_records` and the wide table; its callers invalidate `EntityRecordCountCache` after their transaction commits (#1232), as for deletes. `invalid` lists records saved with `isValid: false`. `RecordWriteService.patchRecord` becomes `patchMany` over one record, so single-row and bulk share every line.
- `deleteMany` soft-deletes and `wideTable.markDeletedByEntityRecordIds` with one timestamp, as the single-row DELETE does (`entity-record.router.ts:1541-1573`), which then calls it.
- A record not on the entity, or already deleted, is in `missing`.

### API — `apps/api/src/services/bulk-action/` (new)

- `targets.ts` — `BULK_TARGETS: { [K in BulkTarget["kind"]]: BulkTargetResolver }`:
  ```ts
  interface BulkTargetResolver {
    authorizeStart(caller: PermissionContext, target, action: BulkActionDefinition): Promise<void>;
    count(caller, target, selection, fenceCreatedAt): Promise<number>;
    nextBatch(caller, target, selection, fenceCreatedAt, cursor: string | null, size: number):
      Promise<{ ids: string[]; cursor: string | null }>;
  }
  ```
  `entity_record`: `authorizeStart` = `resolveEntityOrThrow` (org-scoped, 404) + `ParentAccessService.assertOwner(…,"write")` + `assertWriteCapability`; a filter selection pages the entity's live records by `(created, id) > cursor ORDER BY created, id LIMIT size` (the `(connector_entity_id, created, id)` index; cursor `created:id`), `created <= fenceCreatedAt`, AND `buildWhere(…)`; an ids selection walks the given ids, sorted (cursor = the last id), so an id that isn't a live record reaches the handler and is skipped as not found. `member` / `invitation`: `authorizeStart` = `PermissionService.check(caller, action.permission)`; ids only, batches of the given ids, sorted; a row outside the caller's org is refused by its own single-row method (404), which the handler reports as a skip.
- `handlers.ts` — `BULK_ACTION_HANDLERS: { [A in BulkActionId]: BulkActionHandler<A> }`:
  ```ts
  type BulkActionHandler<A> = (ctx: { caller: PermissionContext; jobId: string; auditCtx: SeatAuditContext },
    target, ids: string[], input: Input<A>) => Promise<BatchApplied>;
  interface BatchApplied { succeeded: string[]; invalid: string[]; skipped: { id: string; code: string; message: string }[] }
  ```
  Record handlers re-check entity write first (a refusal skips the batch with its code: `PERMISSION_DENIED`, or the 404 when the entity is no longer readable), then run one transaction per batch. The job holds the entity's lock, so it writes directly, not through `withUnlocked` (which would refuse the holder itself), then `patchMany` / `deleteMany` (missing → skipped `ENTITY_RECORD_NOT_FOUND`). A 4xx from the write (a stored geometry that no longer parses) rolls the batch back, and the batch is redone row by row so only the refused rows are skipped, with their code. `BulkActionService.start` normalizes an edit's own values first, so a geometry it can't parse is a 400 before any job. Seat handlers call the single-row `SeatService` method per id (`setMemberRoles` with current slugs ± `roleSlug`; `removeMember`, skipping the caller "You can't remove yourself"; `revoke`; `resend`) and turn a 4xx `ApiError` into a skip with its code; a role already present (add) or absent (remove) is skipped `BULK_ACTION_ROW_UNCHANGED`. `auditCtx` is `{ sourceIp: null, userAgent: "bulk-action" }` (`"portal-agent"` when the agent started it).
- `bulk-action.service.ts` — `BulkActionService.start(caller, body: BulkActionStartRequest, opts: { portalId: string | null }) → BulkActionStartResponse`: parses `input` against the action's `inputSchema` (400 `BULK_ACTION_INVALID_PAYLOAD`), runs `authorizeStart`, decodes a filter early (its 400), sets `fenceCreatedAt = Date.now()`, counts `expectedRows`, then enqueues: record targets through `JobLockService.enqueueExclusive` (`onSameJob: "refuse"`), seat targets through `JobsService.create`.

### API — `apps/api/src/queues/processors/bulk-action.processor.ts` (new)

- Runs under `SyncLockService.withAdvisoryLockWait(BULK_ACTION_LOCK_NAMESPACE, jobId, …)` (the waiting variant `withInstanceLockWait` now delegates to): a second pass of the same job waits for the first, then reads its checkpoint and returns it without work once `complete` (a "superseded" return would end the shared row with a false result while the first pass still writes, the reason `layout_plan_commit` waits too).
- Reads the checkpoint from `jobs.result` (absent → zero counts, `cursor: null`), then loops: check cancellation (the job row's status is `cancelled`), rebuild the actor's `PermissionContext` (`resolveJobPermissionContext(userId, organizationId)`, new in `job-actor.util.ts`, as `tools.service.ts:595-604` builds one), `nextBatch`, the handler, then persist the merged checkpoint (`JobsService.updateResult(jobId, result, client?)`) and `updateProgress(percent)` plus a `batch` event. A record handler saves the checkpoint in its batch's transaction (the `checkpoint` hook on `BulkHandlerContext`), so a batch and its counts commit together. Batch size `BULK_ACTION_BATCH_SIZE = 1_000` for records and `1` for seats, so each seat row and its checkpoint are one step and a retry never repeats a row it changed. A `maxIterations` guard as in bulk transform.
- A failed attempt's transition writes only `error`, so the last checkpoint stays the row's result and "processed N before failing" is exact. The worker's one change: for `bulk_action` the terminal transition is `transitionIfNonTerminal`, so a job cancelled while it runs stays `cancelled` instead of being overwritten by `completed`.
- On completion: `complete: true`; record jobs write one audit entry (`data.bulk_delete` / `data.bulk_update`, metadata `{connectorEntityId, jobId, actionId, outcome, succeeded, skipped, invalid}`), also when cancelled or interrupted after committing rows (`outcome`: completed | cancelled | interrupted); outcome via `classifyBatchOutcome` (all skipped = completed).

### API — route `apps/api/src/routes/bulk-action.router.ts` (new)

`POST /api/bulk-actions` (protected) → `202 { success, payload: BulkActionStartResponse }`. Body: `BulkActionStartRequestSchema`, strict (`invalidPayload(BULK_ACTION_INVALID_PAYLOAD, …)`). Refusals: 400 `BULK_ACTION_INVALID_PAYLOAD`; 400 the filter's existing code; 404 `CONNECTOR_ENTITY_NOT_FOUND`; 403 `PERMISSION_DENIED` (names the permission); 422 `CONNECTOR_INSTANCE_WRITE_DISABLED`; 409 `ENTITY_LOCKED_BY_JOB`. `@openapi` with registered `BulkActionStartRequest` / `BulkActionStartResponse` components. Route map: `authorization` per target as above, `locks: { enqueues: "bulk_action" }`.

### API — codes and audit

- `ApiCode`: `BULK_ACTION_INVALID_PAYLOAD`, `BULK_ACTION_ROW_UNCHANGED`.
- `AuditActionSchema`: `data.bulk_delete`, `data.bulk_update`.

### API — agent tool `apps/api/src/tools/bulk-action-start.tool.ts` (new)

Input: `{ actionId, target, selection, input }` where a filter selection takes `filter: FilterExpressionSchema` (object, from `contracts/filter.contract.ts`) instead of base64 `filters`; the tool serializes it and calls `BulkActionService.start` with the session's `portalId`. Returns `{ jobId, expectedRows, blockKind: "bulk-job-progress", blockContent }`. Capability: `resultKind: "progress"`, `costHint: "free"`, listed in `entity_management` and `member_management` (mirror in `builtin-toolpacks.ts`). Authorization: service-level, like the member tools: capability `{ ...rbacWrite(), resultKind: "progress" }` (`writes: []`), so no `TOOL_AUTHORIZATION` entry and no write gate. Member actions have no entity to gate on, and a write-gated tool would vanish on read-only stations along with the member actions. `BulkActionService.start` checks the action's permission and the connector's write setting, and `enqueueExclusive` refuses a held entity; the tool returns each refusal as a typed result. An action whose pack isn't on the station is refused (`STATION_TOOLPACK_NOT_ENTITLED`): records need `entity_management`, members and invitations `member_management`. The tool also checks a record target is in the station's scope, and parses the body against `BulkActionStartRequestSchema` as the route does. Core's capability rule "progress ⇒ non-empty writes" becomes "progress ⇒ writes or `computeShape: \"mutate\"`" (custom tools still can't declare progress). Description: use it for more than 100 records, a filtered set, or several members or invitations; `entity_record_delete/update` stay for small explicit edits. Budget entry in `agent-prefix.budgets.ts`; `system.prompt.ts` routing line.

### Web

- `api/bulk-actions.api.ts`: `sdk.bulkActions.start()` (`useAuthMutation`, POST; `onPermissionDenied` invalidates the target's root: `entityRecords.root` + `connectorEntities.root`, or `organizations` members/invitations keys).
- `utils/use-table-selection.util.ts`: selection state for a list; clears when `search`, `filters`, `isValid`, the entity or the org changes, and after an action starts.
- `components/BulkEditRecordsDialog.component.tsx`: the edit dialog's fields, each "Leave unchanged" until set; validates with `validateRequiredFields` on the fields set; `Modal` form contract.
- `components/ConfirmBulkActionDialog.component.tsx`: count confirmation; typed entity name for `typed-for-filter`.
- `EntityDetail.view.tsx` (records), `MembersTab` / `MemberList`, `PendingInvitationList`: `selection` + `getRowId`, `BulkActionBar` with each target's actions gated by `useActionGate` (permission → state: a running job's `jobLockReason`, the connector's write capability), `SelectAllMatchingBanner` on records. Starting: toast "Deleting 12,408 records…", then `awaitJobCompletion` raises "Deleted 12,400 records, skipped 8" with a View job action; invalidates the target's keys through the call's `invalidate`.
- `JobDetail.view.tsx`: a typed summary for `bulk_action` (processed, changed, invalid, skipped by reason).

### Docs

Glossary "Bulk action"; FAQ "How do I change many records, members or invitations at once?"; troubleshooting "Some rows were skipped" (permission named, not role) and "Bulk actions are unavailable on a synced entity"; release note `release-notes/unreleased/1304-bulk-table-actions.md` (`kind: feature`).

## Migration

One: `add-bulk-action-job-type` (enum value only). Expand-only, no backfill.

## Seed

No seed change.

## TDD test plan

Run per package: `cd packages/core && npm run test:unit`; `cd apps/api && npm run test:unit` / `npm run test:integration`; `cd apps/web && npm run test:unit`.

### Core
- `__tests__/contracts/bulk-action.contract.test.ts`: strict body; ids 1–500, duplicates refused; filter only for records; action/target mismatch refused; each action's input schema (≈ 12).
- `__tests__/models/job.model.test.ts`: `bulk_action` schemas parse a checkpoint and a final result; lock scopes per target (≈ 4).
- `__tests__/ui/DataTable.test.tsx`: no selection column by default; row and header checkboxes; indeterminate; all-matching then uncheck one; checkbox doesn't follow `rowHref`; grid keyboard Space; axe (≈ 9).
- `__tests__/ui/BulkActionBar.test.tsx`, `SelectAllMatchingBanner.test.tsx`: count announced; plain children as given; the render function's selection and clear; `run` holds every gate at Starting… until it settles, refuses a second run, releases on failure, leaves `hide` hidden; banner states; axe (≈ 11).

### API
- `__tests__/services/record-batch-write.service.test.ts` (unit, mocked repo) and `__integration__/services/record-batch-write.integration.test.ts`: patch saves invalid values marked invalid, missing ids, wide table and count cache, delete marks wide rows, `patchRecord` unchanged behaviour (≈ 10).
- `__integration__/services/entity-record-filter.integration.test.ts`: the list route's existing filter tests still pass through the extracted service (≈ 3 new).
- `__integration__/routes/bulk-actions.integration.test.ts`: 202 + job per action; 400s; cross-org entity 404; read-only 403; synced 422; running job 409; seat permission 403 naming it (≈ 16).
- `__integration__/queues/bulk-action.processor.integration.test.ts`: filter delete over 2,500 rows in 3 batches; fence excludes rows created after enqueue; edit stores invalid and counts it; permission lost mid-job skips the rest; resume from a checkpoint gives exact totals; a thrown batch leaves the previous checkpoint; superseded second pass; member add/remove role with last-owner and restricted-role skips; revoke a non-pending skip; resend; audit entries (≈ 16).
- `__tests__/tools/bulk-action-start.tool.test.ts` and the pack/mirror parity, budget and prompt tests (≈ 6).
- `route-authorization.map.ts` entry; job-type exhaustiveness and processor registry are type-checked.

### Web
- `__tests__/api/bulk-actions.api.test.ts` (≈ 2), `use-table-selection.util.test.ts` (clears on filter/search/org/start, ≈ 5).
- `BulkEditRecordsDialog.test.tsx`, `ConfirmBulkActionDialog.test.tsx`: the Dialog & Form checklist, typed confirm, leave-unchanged fields (≈ 20).
- `EntityDetail.view.test.tsx`, `MembersTab.test.tsx`: bar gated by permission and lock, start sends ids or filter, toast and invalidation, synced entity disabled with reason (≈ 10).
- `JobDetail.view.test.tsx`: bulk summary (≈ 2).

**Totals ≈ 124 cases.**

## Acceptance criteria

- [ ] Records, members and pending invitations can be selected one by one, by page, and (records) all matching; every other table renders without a selection column.
- [ ] Starting any bulk action answers 202 at once with a job; the toast and the Jobs list show it and its progress.
- [ ] A filter delete over a million-row entity completes in bounded batches without a request timeout, an in-memory selection or one long transaction, and the table stays usable.
- [ ] The result reports processed, changed, invalid and skipped with reasons; skips never undo changed rows; a failed job reports exactly what it committed.
- [ ] While a record job runs, writes to its entity return 409 and the controls are disabled with the job named.
- [ ] Each seat row is checked as the single-row action checks it (last owner, restricted roles, not pending), and a refusal is a reported skip.
- [ ] Bulk edit stores values exactly as the record edit does, invalid values marked invalid.
- [ ] Synced entities show the record actions disabled with the write-capability reason.
- [ ] Destructive actions confirm with the count; an all-matching delete asks for the entity's name.
- [ ] After starting, the selection clears and affected queries refresh; changing filter, search or org clears the selection.
- [ ] Selection is keyboard-operable and announced; axe passes on the new components and dialogs.
- [ ] Adding an action is a registry entry, a handler and a table's action list; nothing else changes.
- [ ] The agent starts the same actions through `bulk_action_start` under the same rules and reports skips.
- [ ] Storybook stories (nothing / some / page / all matching / disabled with reason / pending) are signed off before wiring.

## Risks & rollback

- **A long job and the retry budget.** Three attempts with a resume checkpoint; a crash mid-batch rolls that batch back (records) and resumes. Fail-closed on authorization: a refused batch is skipped, never applied.
- **Filter extraction drift.** Moving the list route's WHERE into a service could change list results; the existing list tests run through it unchanged.
- **Count cache churn** at one invalidation per batch: bounded by batch count.
- **Seat fan-out.** Resend sends one email per row through the existing per-org email limit (#1184), which reports `rate_limited` rows as skipped.
- **Rollback:** the route and tool can be removed and the web bar hidden; the enum value stays (expand-only), and no data shape changed.

## Files touched

- New core: `contracts/bulk-action.contract.ts`, `registries/bulk-actions.ts`, `ui/BulkActionBar.tsx`, `ui/SelectAllMatchingBanner.tsx`, their stories and tests.
- Edit core: `ui/DataTable.tsx`, `stories/DataTable.stories.tsx`, `models/job.model.ts`, `models/audit-log.model.ts`, `registries/builtin-toolpacks.ts`, `content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts`, contract/registry barrels.
- New api: `drizzle/0155_add-bulk-action-job-type.sql` (+ journal, snapshot), `services/entity-record-filter.service.ts`, `services/record-batch-write.service.ts`, `services/bulk-action/{targets,handlers,bulk-action.service}.ts`, `queues/processors/bulk-action.processor.ts`, `routes/bulk-action.router.ts`, `tools/bulk-action-start.tool.ts`, tests.
- Edit api: `routes/entity-record.router.ts`, `services/record-write.service.ts`, `queues/processors/index.ts`, `queues/processors/job-actor.util.ts`, `queues/jobs.worker.ts` (guarded terminal transition for `bulk_action`), `services/sync-lock.service.ts` (`withAdvisoryLockWait`, `BULK_ACTION_LOCK_NAMESPACE`), `db/schema/jobs.table.ts`, `constants/api-codes.constants.ts`, `config/swagger.config.ts`, `routes/protected.router.ts`, `services/tools.service.ts`, `prompts/system.prompt.ts`, `__tests__/config/route-authorization.map.ts`, `__tests__/services/agent-prefix.budgets.ts`.
- New web: `api/bulk-actions.api.ts`, `utils/use-table-selection.util.ts`, `utils/use-start-bulk-action.util.ts` (start, follow the job, toast and refresh), `utils/bulk-action-messages.util.ts`, `components/BulkEditRecordsDialog.component.tsx`, `components/ConfirmBulkActionDialog.component.tsx`, `components/BulkMemberRoleDialog.component.tsx` (add/remove role needs a role picker), tests.
- Edit web: `api/sdk.ts`, `views/EntityDetail.view.tsx`, `components/EntityRecordDataTable.component.tsx`, `components/MembersTab.component.tsx`, `components/MemberList.component.tsx`, `components/PendingInvitationList.component.tsx`, `views/JobDetail.view.tsx`.
- `release-notes/unreleased/1304-bulk-table-actions.md`.

## Next step

`docs/BULK_TABLE_ACTIONS.plan.md` sequences this in about eight slices: core selection, bar and banner in Storybook (product sign-off); the contract, registry and job schemas; the migration and `RecordBatchWriteService` with the filter extraction; targets, handlers and the processor; the route; web wiring (records, then members and invitations, with the dialogs); the agent tool; Help and the release note.
