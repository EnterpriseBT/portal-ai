# Empty import leaves an empty connector — Spec

**Issue:** [EnterpriseBT/portal-ai#1458](https://github.com/EnterpriseBT/portal-ai/issues/1458) · Bug · `full` · **Discovery:** `docs/EMPTY_IMPORT_EMPTY_CONNECTOR.discovery.md` (decisions confirmed 2026-12-29)

Pins four changes. (1) Commit creates an entity for every region it read, records or not, so a header-only import yields an entity with fields and no records, and a sync or recommit that finds a region emptied reaps its old records. (2) An empty file is refused by name, at intake in the browser and authoritatively in the parse job. (3) The range field on a 0×0 sheet says the sheet is empty. (4) A region drawn over its header alone, with fixed bounds, carries a warning wherever the region editor shows it. The warning says the region won't read rows added later until the layout plan is changed.

## Key decisions (flag for review)

1. **D1 — header-only creates the entity, no records.** There is no new refusal. A warning, not a refusal, covers the region (decision 8).
2. **D2 — "read" means the region's sheet is in the workbook.** A region with a `sheet-missing` drift (#1009) is skipped as today: no entity upsert, no reap, records kept. A present sheet with no rows in the region, including a region wholly past the sheet's end, is read, so its old records are reaped.
3. **Q2 — an emptied sheet on sync reaps every record of that entity.** They are soft-deleted (`deletedBy` set) and counted in the sync's `recordCounts.deleted`.
4. **D3/Q4 — empty file refused at intake (zero bytes) and at parse (no sheet with rows and columns).** A session holding any empty file is refused whole, naming each empty file. Empty tabs inside a non-empty XLSX are kept.
5. **The parse refusal is final on its first attempt** (`FILE_UPLOAD_PARSE_EMPTY` joins `FINAL_JOB_ERROR_CODES`), so the user doesn't wait through three retries.
6. **Q5 — no key-column prompt.** Resolved below: a header-only region's `rowPosition` key raises no key-change halt on its first real sync (see "Header-only connector on its first real sync").
7. **The upload step shows the parse refusal as `<message> (FILE_UPLOAD_PARSE_EMPTY)`.** Today a failed parse job shows its raw job text plus `(UNKNOWN_ERROR)`. This spec splits the trailing code the same way the commit path already does (see "Upload step error text"). User confirmed 2026-12-29.
8. **Header-only region warning (user decision 2026-12-29).** The records-terminator default stays "fixed bounds". Instead, a region whose bounds hold only its header line and that has no `recordAxisTerminator` shows a warning in the drawing step's region panel and in the review step's region card. The region editor is shared by the three spreadsheet workflows and Modify Layout Plan, so it shows in all of them. It is derived live from the draft on the client (like the #1009 overhang notice), not emitted by interpret, so it clears the moment the user draws the region larger or sets its Extent to grow. A stored interpret warning would be carried over stale by `draftsToRegions` (`workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts:816`). It never blocks commit.
9. **The shared refusal text lives in a new core file** `empty-upload.util.ts` (user confirmed 2026-12-29).

## Scope

### In scope

1. `LayoutPlanCommitService.commit`: build the target set from the plan and the drift report, not from the records.
2. `FileUploadSessionService.runParseSession`: refuse a session with an empty file.
3. `FINAL_JOB_ERROR_CODES` gains `FILE_UPLOAD_PARSE_EMPTY`.
4. Shared message `emptyUploadMessage(fileNames)` in core, used by API and web.
5. Web intake (`addFiles`) refuses zero-byte files by name.
6. Web `parseFile` turns a failed parse job into an `ApiError` carrying the job's own code.
7. `parseRange` answers for a 0×0 sheet.
8. A header-only region warning in the region panel and the review card, with Storybook stories.
9. Help copy (troubleshooting) and a release note.

### Out of scope

- A review-step record-count preview, and hiding empty tabs in the sheet picker.
- Prompting for a key column on a header-only region (Q5), and changing the records-terminator default. The header-only warning tells the user to edit the plan instead.
- **File uploads can't act on the warning after commit.** Modify Layout Plan is offered only for connectors with a live source (`EDIT_PLAN_SLUGS`, `views/ConnectorInstance.view.tsx:437`). Future work on re-syncing a file upload will make its plan editable there too. Until then the warning on a file upload is advice at review time: Back to regions, then draw the region larger before committing.
- REST API connectors (no layout plan).
- Any change to the sync adapters' or the draft service's reap loops. They already reap every id in `connectorEntityIds`, so widening that list is the whole change.

## Surface

### Commit target set — `apps/api/src/services/layout-plan-commit.service.ts`

New private static helper, beside `bindingsByTarget` (:442):

```ts
/**
 * #1458: the targets this commit reads: every plan region whose sheet replay
 * found. A region with a `sheet-missing` drift (#1009) is skipped, so its
 * entity and records are left alone. Records or not, every other target is
 * upserted, reconciled and reaped.
 */
static readTargets(plan: LayoutPlan, drift: DriftReport): Set<string>
```

- Missing regions are the `drift.regionDrifts` entries whose `kinds` includes `"sheet-missing"`, matched to `plan.regions` by `regionId === region.id`. The result is `region.targetEntityDefinitionId` for each remaining region, in plan order (a `Set` keeps insertion order).
- In `commit`, after grouping (:233), compute `const targets = LayoutPlanCommitService.readTargets(plan, drift)`, then:
  - The #834 column-definition check (:249) iterates `targets`, not `recordsByTarget.keys()`.
  - The #802 early check (:267) passes `{ targets, catalogById }`. Update the comment at :261 to match.
  - The write loop (:301) becomes `for (const targetId of targets)` with `const groupRecords = recordsByTarget.get(targetId) ?? []`. The body is unchanged: `writeRecords` already returns zero counts for `[]` (:912).
- `connectorEntityIds` therefore lists every read target's entity. `LayoutPlanCommitResult` (`packages/core/src/contracts/connector-instance-layout-plans.contract.ts:141`) keeps its shape.
- Records whose `targetEntityDefinitionId` isn't in `targets` can't occur, because replay emits records only for regions on present sheets. No guard is added.

The reap loops are unchanged and now see the widened list: `layout-plan-draft.service.ts:329` (draft) and :588 (recommit) through `reapStaleRecords` (:611), `google-sheets.adapter.ts:155`, `microsoft-excel.adapter.ts:158`.

### Header-only connector on its first real sync (resolved)

A header-only region gets `identityStrategy: { kind: "rowPosition" }` from interpret, because column-key detection needs two non-empty values (`packages/spreadsheet-parsing/src/interpret/stages/detect-identity.ts:142`, fallback :329). Traced against the code:

- **No key-change halt.** Replay's identity drift checks run only when `region.identityStrategy.kind === "column"` (`replay/drift.ts:243`). A `rowPosition` region never produces `identity-column-has-blanks`, `duplicate-identity-values` or `identityChanging`, so `assertIdentityStable` (`layout-plan-commit.service.ts:810`) can't fire `LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED` on it.
- **The existing advisory still shows.** `assertSyncEligibleIdentity` (`apps/api/src/services/sync-eligibility.util.ts:25`) lists `rowPosition` regions as `identityWarnings`. The sync button then carries the non-blocking tooltip "Re-sync recreates all records in the affected region(s)." (`apps/web/src/components/ConnectorInstanceSyncButton.component.tsx:11`). This is pre-existing and unchanged.
- **Rows are read only if the region reaches them.** Bounds come from the plan, extended only by an opt-in `recordAxisTerminator` (`replay/resolve-bounds.ts:126`; toggled at `RegionConfigurationPanel.component.tsx:612`). A region drawn over the header alone with no terminator stays empty on every sync, and nothing says so. This is unchanged, and is flagged under Risks.

The spec adds a regression test for the first point (see the test plan) so a later change to the drift rules can't make it halt.

### Empty-upload message — `packages/core/src/utils/empty-upload.util.ts` (new)

```ts
/** #1458: the refusal for uploads with no data, naming each file. */
export function emptyUploadMessage(fileNames: string[]): string
```

- One name: `"<a>" has no data. Add rows to it, or upload a different file.`
- Several: `"<a>", "<b>" have no data. Add rows to them, or upload different files.`
- Names are quoted with `"` and joined by `", "`, in the order given. Re-exported from `packages/core/src/utils/index.ts`. Imports use `.js` per core's NodeNext build.

### Parse refusal — `apps/api/src/services/file-upload-session.service.ts`

In `runParseSession` (:456), inside the existing `try` (so `writer.fail` and `deleteSession` at :552 run), after each `parseUploadIntoCache` call:

```ts
const hasData = sheets.some((s) => s.rowCount > 0 && s.colCount > 0);
if (!hasData) emptyFiles.push(upload.filename);
```

After the loop, before `writer.finalize("ready")`:

```ts
if (emptyFiles.length > 0) {
  throw new ApiError(400, ApiCode.FILE_UPLOAD_PARSE_EMPTY, emptyUploadMessage(emptyFiles));
}
```

- CSV/TSV: `csvToCache` skips empty lines (`workbook-adapters/csv.adapter.ts:62`) and returns `{ rowCount: 0, colCount: 0 }` for an empty stream (:149), so zero bytes and blank-lines-only both count as empty. A row of bare delimiters (`,,`) has columns and is not empty; interpret's existing checks handle it.
- XLSX: a file counts as empty when every sheet (or zero sheets) has `rowCount === 0 || colCount === 0`.
- `ApiCode.FILE_UPLOAD_PARSE_EMPTY` already exists (`apps/api/src/constants/api-codes.constants.ts:624`). Give it a `/** #1458 … */` doc comment.

### Final on first attempt — `apps/api/src/queues/jobs.worker.ts:197`

`FINAL_JOB_ERROR_CODES` becomes `new Set([ApiCode.FIELD_MAPPING_DELETE_IN_VIEW, ApiCode.FILE_UPLOAD_PARSE_EMPTY])`. Extend the doc comment above it to name the empty upload.

### Upload step error text (resolved)

Today's path for any failed parse job:

1. The worker records `jobErrorText(err)` (`apps/api/src/queues/jobs.worker.ts:343`). For an `ApiError` (no cause, string `code`) that is `message | code: <CODE>` (`apps/api/src/utils/job-error-text.util.ts:102`).
2. `awaitJobCompletion` rejects with `JobFailedError(data.error)` (`apps/web/src/utils/job-stream.util.ts:363`).
3. `parseFile` (`FileUploadConnectorWorkflow.component.tsx:465`) lets it propagate. `runStartParse`'s catch (`file-upload-workflow.util.ts:306`) maps it through `toServerErrorFromUnknown` (`_shared/spreadsheet/use-spreadsheet-workflow.util.ts:156`) to `{ message: err.message, code: "UNKNOWN_ERROR" }`.
4. `FormAlert` (`apps/web/src/components/FormAlert.component.tsx`) renders `message (code)`.

So, unchanged, the user would see:
`"empty.csv" has no data. Add rows to it, or upload a different file. | code: FILE_UPLOAD_PARSE_EMPTY (UNKNOWN_ERROR)`.

**Change:** in `parseFile`, wrap the `awaitJobCompletion` call. On a `JobFailedError`, rethrow `new ApiError(message, code)` from `splitJobError(err.message, "FILE_UPLOAD_PARSE_FAILED")`. `splitJobError` (`apps/web/src/utils/commit-job.util.ts:34`) gains an optional second parameter `fallbackCode = COMMIT_FAILED_CODE`, so its current callers are unchanged. The upload step then shows exactly:

`"empty.csv" has no data. Add rows to it, or upload a different file. (FILE_UPLOAD_PARSE_EMPTY)`

Every other parse failure also loses its doubled code, which is a side benefit.

### Intake refusal — `apps/web/src/workflows/FileUploadConnector/utils/file-upload-workflow.util.ts:187`

`addFiles` partitions three ways: `oversize` (`size > MAX`), `empty` (`size === 0`), and accepted (the rest). `uploadErrors.files` joins the oversize sentence (unchanged) and `emptyUploadMessage(empty.map(f => f.name))` with a space, oversize first. Empty files never enter `files`.

### Range field — `apps/web/src/modules/RegionEditor/utils/a1-notation.util.ts:64`

After the format checks and before computing `lastRow`/`lastCol` (:88): `if (sheet.rowCount === 0 || sheet.colCount === 0) return { ok: false, error: "This sheet is empty. Pick a sheet with data." }`. A malformed range on an empty sheet still gets the format error first.

### Header-only region warning — `apps/web/src/modules/RegionEditor`

**Predicate:** new `utils/header-only-region.util.ts`:

```ts
/**
 * #1458: true when a 1D region's bounds hold only its header line and the
 * records axis has fixed bounds, so the region reads no records now and none
 * added later. Crosstabs, headerless and pivoted regions answer false: their
 * records don't sit beyond a single header line.
 */
export function isHeaderOnlyRegion(draft: RegionDraft): boolean
```

- True when `orientationFromDraft(draft)` (`utils/region-orientation.util.ts:49`) is `"rows-as-records"` with `headerAxes` `["row"]` and `bounds.endRow === bounds.startRow`. Also true when it is `"columns-as-records"` with `headerAxes` `["column"]` and `bounds.endCol === bounds.startCol`. In both cases `draft.recordAxisTerminator` must be unset.
- False for any draft with `isDraftPivoted` or `isDraftCrosstab`, or with no `headerAxes`.
- Geometric only. It reads no cells, so a region drawn over a header plus blank rows is not header-only: rows later typed into those blank rows are read.

**Notice:** new pure UI component `HeaderOnlyRegionNotice.component.tsx` exporting `HeaderOnlyRegionNoticeUI` (no props). It renders an MUI `<Alert severity="warning" role="region" aria-label="Header only">`, matching the #1009 overhang alert (`RegionConfigurationPanel.component.tsx:743`), with exactly this text:

> This region holds only its header, so it has no records. Rows added to the source later won't be read unless you draw the region larger or set its Extent to grow. Change it in the layout plan before syncing.

Severity and colours come from the theme's Alert, so no ad hoc `sx`.

**Placement:**
- `RegionConfigurationPanel.component.tsx`: rendered beside the overhang alert (:743) when `region && isHeaderOnlyRegion(region)`. This covers the drawing step of all three workflows and Modify Layout Plan.
- `RegionReviewCard.component.tsx`: rendered above the warnings stack (:553) when `isHeaderOnlyRegion(region)`. This covers the review step everywhere. The ReviewStep's blocker aggregation (`ReviewStep.component.tsx:475`) is untouched, so Commit stays enabled.

**Stories (product sign-off):** a `HeaderOnly` story in `stories/RegionConfigurationPanel.stories.tsx` and in a review-card story under `stories/ReviewStep.stories.tsx`, each rendering a header-only region in the brand and brand-dark themes. Product signs off on these two screens before the notice is wired.

### Help and release note

- `packages/core/src/content/troubleshooting.util.ts`: a new entry after "An import finished but no records appeared" (:264):
  - symptom: "A file upload says the file has no data"
  - cause: "The file is empty, or holds only blank lines, so there is nothing to import. A workbook counts as empty when none of its sheets has any cells."
  - fix: "Add rows to the file and upload it again, or upload a different file. A file with only its header row is accepted: the entity is created with its fields and no records."
  - aliases: `["file has no data", "empty file", "blank file", "upload refused"]`
- Same file, entry at :264: the cause gains "or the file held only its header row, so the entity was created with its fields and no records". The fix gains: "A region drawn over the header row alone won't read rows added later: open Modify Layout Plan, then draw the region larger or set its Extent to grow, before syncing. If the source has since been emptied, a sync removes its records."
- `release-notes/unreleased/1458-empty-imports.md`, `kind: fix`: "Importing a file with only a header row now creates its entity with no records, and an empty file is refused with a message naming it. A region drawn over only its header now warns that rows added later won't be read until the region is made larger. A sync that finds a sheet emptied now removes its old records."

## Migration / Seed

None: no schema change.

## TDD test plan

Run per package with `npm run test:unit` / `npm run test:integration` (`-- --testPathPattern <file>`), never raw jest.

### `packages/spreadsheet-parsing`
- `src/replay/__tests__/drift.test.ts`: a `rowPosition` region over a header row, replayed against a sheet with rows added below the header (bounds extended by a terminator) reports `identityChanging: false`, with no identity kinds. 1 case.

### `packages/core`
- `src/__tests__/utils/empty-upload.util.test.ts` (new): one name; two names; quoting. 3 cases.

### `apps/api` — unit
- `__tests__/services/file-upload-session.service.test.ts`: zero-byte CSV → `FILE_UPLOAD_PARSE_EMPTY` with the exact message, and `writer.fail` + session deleted; blank-lines-only CSV → refused; two files, one empty → refused, naming only it; XLSX whose sheets are all empty → refused; XLSX with one empty tab and one with data → parses, empty tab kept. 5 cases.
- `__tests__/queues/jobs.worker.retry.test.ts`: `FILE_UPLOAD_PARSE_EMPTY` fails on the first attempt, keeping its message (mirror of the #802 case at :189). 1 case.

### `apps/api` — integration
- `__integration__/routes/layout-plans.router.integration.test.ts`: header-only draft commit → one entity, its field mappings and wide table exist, 0 records, `connectorEntityIds` has its id, instance `active`; two-region plan where one region is header-only → both entities. 2 cases.
- `__integration__/routes/connector-instance-layout-plans.router.integration.test.ts`: recommit narrowing a region to its header row → old records soft-deleted; recommit dropping a mapping a view uses on a now-empty region → `FIELD_MAPPING_DELETE_IN_VIEW` before any write. 2 cases.
- `__integration__/services/google-sheets-sync.integration.test.ts`: sheet emptied at source → every record reaped, `recordCounts.deleted` = prior count; tab missing → records kept and the sheet-missing replay warning returned; header-only connector whose sheet gains rows (terminator set) → records created, no identity halt. 3 cases.
- `__integration__/services/microsoft-excel-sync.integration.test.ts`: sheet emptied → reaped. 1 case.

### `apps/web`
- `src/modules/RegionEditor/__tests__/a1-notation.util.test.ts`: 0×0 sheet → "This sheet is empty…"; 0×0 with a malformed range → format error. 2 cases.
- `src/workflows/FileUploadConnector/__tests__/file-upload-workflow.util.test.ts`: zero-byte file kept out with the message; oversize + empty together → both sentences, oversize first. 2 cases.
- `src/__tests__/commit-job.util.test.ts`: `splitJobError` with a custom fallback code. 1 case.
- `src/modules/RegionEditor/__tests__/header-only-region.util.test.ts` (new): row-header region one row high → true; same with a terminator → false; two rows high → false; column-header region one column wide → true; crosstab, headerless, pivoted → false. 7 cases.
- `src/modules/RegionEditor/__tests__/HeaderOnlyRegionNotice.test.tsx` (new): renders the exact text in a labelled region; passes the axe check. 2 cases.
- `src/modules/RegionEditor/__tests__/RegionConfigurationPanel.test.tsx`: header-only region shows the notice; after the Extent is set to grow (the terminator toggled) the notice is gone. 2 cases.
- `src/modules/RegionEditor/__tests__/RegionReviewCard.test.tsx`: header-only region shows the notice; a two-row region doesn't. 2 cases.
- `src/modules/RegionEditor/__tests__/ReviewStep.test.tsx`: Commit stays enabled with a header-only region. 1 case.
- `src/workflows/FileUploadConnector/__tests__/FileUploadConnectorWorkflow.test.tsx`: a parse job failing with `… | code: FILE_UPLOAD_PARSE_EMPTY` renders the alert `<message> (FILE_UPLOAD_PARSE_EMPTY)`. 1 case.

**Totals ≈ 39 cases.**

## Acceptance criteria

- [ ] Uploading a header-only CSV, drawing its region and committing opens a connector listing the entity with its fields and 0 records.
- [ ] The same holds for a header-only Google Sheets tab and Excel sheet.
- [ ] Choosing a zero-byte file shows `"<name>" has no data. Add rows to it, or upload a different file.` on the upload step, and the file is not listed.
- [ ] A blank-lines-only CSV, or an XLSX of only empty sheets, is refused after upload with the same sentence and `(FILE_UPLOAD_PARSE_EMPTY)`, on the first attempt.
- [ ] A multi-file upload with one empty file is refused, naming only that file.
- [ ] Drawing a region over a header row alone shows the header-only warning in the region panel and on the review card, in every spreadsheet workflow and in Modify Layout Plan. Drawing it larger or setting its Extent to grow removes the warning, and Commit is never blocked by it.
- [ ] Storybook shows the warning on the region panel and the review card, signed off by product.
- [ ] Typing a range on an empty sheet says "This sheet is empty. Pick a sheet with data."
- [ ] A sync after the source sheet is emptied removes every record of that entity and reports the count deleted. A sync after the tab is deleted keeps the records and shows the missing-sheet warning.
- [ ] A recommit that narrows a region to its header row removes the region's old records.
- [ ] Help → Troubleshooting has the new entry, found by searching "empty file".

## Risks & rollback

- **Fail-open to delete (Q2, accepted).** A source returning a transiently empty tab now empties the entity on sync. Bounded by soft delete and recoverable, and the same exposure exists today for a truncated tab. Detection: the sync's `deleted` count.
- **Recommit may newly refuse.** A recommit that empties a region now runs the #802 view check for it, so it can refuse with `FIELD_MAPPING_DELETE_IN_VIEW` where it used to skip silently. This is correct, and the message already names the fix.
- **Template regions that never grow.** A header-only region with fixed bounds never reads later rows (see "Header-only connector on its first real sync"). Mitigated by the header-only warning and the troubleshooting fix text, both of which send the user to edit the layout plan. A user who commits past the warning still gets an empty entity on every sync, which is the accepted outcome.
- **Warning coverage.** The predicate is geometric. A region drawn over a header plus a few blank rows gets no warning, yet reads only those rows later. Accepted: its bounds were the user's own choice of extent.
- **Rollback:** revert the PR. No data migration, and reaped rows stay soft-deleted.

## Files touched

- edit `apps/api/src/services/layout-plan-commit.service.ts`
- edit `apps/api/src/services/file-upload-session.service.ts`
- edit `apps/api/src/queues/jobs.worker.ts`
- edit `apps/api/src/constants/api-codes.constants.ts` (doc comment)
- new `packages/core/src/utils/empty-upload.util.ts`; edit `packages/core/src/utils/index.ts`
- edit `packages/core/src/content/troubleshooting.util.ts`
- edit `apps/web/src/workflows/FileUploadConnector/utils/file-upload-workflow.util.ts`
- edit `apps/web/src/workflows/FileUploadConnector/FileUploadConnectorWorkflow.component.tsx`
- edit `apps/web/src/utils/commit-job.util.ts`
- edit `apps/web/src/modules/RegionEditor/utils/a1-notation.util.ts`
- new `apps/web/src/modules/RegionEditor/utils/header-only-region.util.ts`
- new `apps/web/src/modules/RegionEditor/HeaderOnlyRegionNotice.component.tsx`
- edit `apps/web/src/modules/RegionEditor/RegionConfigurationPanel.component.tsx`, `RegionReviewCard.component.tsx`
- edit `apps/web/src/modules/RegionEditor/stories/RegionConfigurationPanel.stories.tsx`, `ReviewStep.stories.tsx`
- new `release-notes/unreleased/1458-empty-imports.md`
- tests as listed above

## Next step

`docs/EMPTY_IMPORT_EMPTY_CONNECTOR.plan.md` slices this into about seven TDD commits on this branch: (1) the core message util; (2) the commit target set with its integration tests, including recommit; (3) the sync reap and header-only drift regression tests for Sheets and Excel, which should pass on slice 2's code; (4) the parse refusal and final-code entry; (5) web intake, `parseFile` error split and `parseRange`; (6) the header-only warning and its stories; (7) help copy and the release note.
