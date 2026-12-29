# Empty import leaves an empty connector — Discovery

**Issue:** [EnterpriseBT/portal-ai#1458](https://github.com/EnterpriseBT/portal-ai/issues/1458) · Bug · `full`

**Why this exists.** Two inputs with no data fall through the spreadsheet import without a word. A **header-only** file (`name,age`) interprets into one entity with its fields, the review step shows it, and the commit then creates nothing: the job completes with `connectorEntityIds: []`, the connector flips to Active, and it lists no entities. An **empty** file (zero bytes) parses into a 0×0 sheet, the region step opens blank, and the range field answers `Outside the sheet (A1:@0)`, leaving Back as the only way out.

The survey shows the header-only case has a quieter twin. The same root cause means a **sync** or **recommit** whose region now holds no data rows never reaps the records it used to hold, because reaping only runs over the entities the commit touched. This is the fix that makes "a region with no rows" a first-class outcome of commit, sync and recommit, and refuses an empty file by name at upload.

## The current shape

### Commit: entities exist only where records do

| Piece | Location | Note |
|---|---|---|
| Records grouped by target | `apps/api/src/services/layout-plan-commit.service.ts:233` | `recordsByTarget` is built from replay's records, so a target with none has no key |
| Column-definition pre-check (#834) | `layout-plan-commit.service.ts:249` | iterates `recordsByTarget.keys()` |
| View-mapping pre-check (#802) | `layout-plan-commit.service.ts:267` | `targets: new Set(recordsByTarget.keys())`; the comment at :261 says "only the targets that produced records are reconciled" |
| Per-target write loop | `layout-plan-commit.service.ts:301` | `upsertByKey` the entity, re-check views, `reconcileFieldMappings`, `wideTableReconcilerService.reconcileEntity`, `writeRecords`; only here is an entity created |
| `writeRecords` with no records | `layout-plan-commit.service.ts:912` | already returns zero counts for an empty list, so the loop body is safe with `[]` |
| Bindings per target | `layout-plan-commit.service.ts:243` (`bindingsByTarget(plan)`) | derived from the **plan**, so the fields of a header-only target are known without records |

### Who consumes `connectorEntityIds`

| Caller | Location | Effect of a missing target |
|---|---|---|
| Draft commit | `apps/api/src/services/layout-plan-draft.service.ts:283` | reaps via `reapStaleRecords` (:611), then flips the instance to `active` (:341) regardless of entity count |
| Recommit | `layout-plan-draft.service.ts:554` | same reap: a region narrowed to its header keeps every old record |
| Google Sheets sync | `apps/api/src/adapters/google-sheets/google-sheets.adapter.ts:155` | reap loop over `commitResult.connectorEntityIds`; a sheet cleared at source keeps every old record |
| Excel sync | `apps/api/src/adapters/microsoft-excel/microsoft-excel.adapter.ts:158` | identical loop |

All three connector kinds reach the same `LayoutPlanCommitService.commit`: file upload through an `uploadSession` workbook source, Google Sheets and Excel through `connectorInstance` (`layout-plan-draft.service.ts:677`). One fix covers all three.

### Replay of a header-only region

- `replay()` (`packages/spreadsheet-parsing/src/replay/index.ts:27`) emits records per region and a `regionDrifts` entry per region. A region whose sheet is gone is skipped with a `sheet-missing` drift (`replay/drift.ts:401`, #1009); a region on a present sheet always runs `extractRecords`.
- `resolveRegionBounds` (`replay/resolve-bounds.ts:126`) clips to the sheet and lets a `recordAxisTerminator` extend the records axis, so a header-only region with a terminator picks up rows a later sync finds.
- Interpret's identity detection needs at least two non-empty values for a column key (`interpret/stages/detect-identity.ts:142`), so a header-only region falls back to `rowPosition` (`detect-identity.ts:329`).
- Interpret already refuses a region on a 0×0 sheet: "is on an empty sheet. Pick a sheet with data." (`interpret/stages/detect-regions.ts:87`).

### Upload and parse

| Piece | Location | Note |
|---|---|---|
| Client file intake | `apps/web/src/workflows/FileUploadConnector/utils/file-upload-workflow.util.ts:187` | `addFiles` refuses oversize files by name into `uploadErrors.files`; no empty check |
| Presign | `apps/api/src/services/file-upload-session.service.ts:211` | checks extension and size cap; `sizeBytes` is advisory and `nonnegative()` (`packages/core/src/contracts/file-uploads.contract.ts:24`) |
| Parse one upload | `file-upload-session.service.ts:127` | CSV/TSV via `csvToCache` → `rowCount`/`colCount` (:160); XLSX via `xlsxToCache` (:180) |
| Parse session (worker) | `file-upload-session.service.ts:456` | concatenates sheets, `writer.finalize("ready")`, no emptiness check; a throw already calls `writer.fail` and deletes the session (:552) |
| Unused code | `apps/api/src/constants/api-codes.constants.ts:624` | `FILE_UPLOAD_PARSE_EMPTY` is declared and referenced nowhere |
| Retry policy | `apps/api/src/queues/jobs.queue.ts:29`, `apps/api/src/queues/jobs.worker.ts:197` | jobs retry 3×; `FINAL_JOB_ERROR_CODES` turns a listed `ApiError` into `UnrecoverableError` so it fails on the first attempt |
| Parse failure in the UI | `file-upload-workflow.util.ts:306` | the job's error becomes `serverError`, shown as a `FormAlert` on the upload step (`UploadStep.component.tsx:210`) |

### Region editor on a 0×0 sheet

- `parseRange` (`apps/web/src/modules/RegionEditor/utils/a1-notation.util.ts:64`) computes `lastRow = rowCount - 1` (:88), so a 0×0 sheet formats `A1:@0` (:105). Its one caller is `RegionRangeInput.component.tsx:29`.
- Precedent: `RegionConfigurationPanel.component.tsx:747` already says "This sheet is now empty, so there's nothing to fit the region to" when an existing region's sheet is 0×0 (#1009).
- Google Sheets and Excel tabs can be empty too, and they use the same module, so the range message is not upload-only.

### Help copy today

`packages/core/src/content/troubleshooting.util.ts:264`: "An import finished but no records appeared" — cause names "a region points at an empty range". No entry covers a refused empty file.

## The design space

### Decision 1 — A header-only region at commit

**A. Create the entity with its fields and no records.** Commit iterates the plan's targets, not the records' targets. Each gets the entity upsert, field-mapping and wide-table reconcile, and `writeRecords([])`.

**B. Refuse the commit.** New `LAYOUT_PLAN_REGION_HAS_NO_RECORDS` (409) before any write, naming the region; the review step blocks Commit.

**C. Create it, and warn.** A, plus a review-step or job-result notice that the entity starts empty.

| | A (create, empty) | B (refuse) | C (create + warn) |
|---|---|---|---|
| Matches what the review step showed | Yes | No: review promised an entity | Yes |
| Template-first use (Sheets/Excel filled later, synced) | Works; the next sync fills it | Blocks the connector until data exists | Works |
| Sync of a sheet cleared at source | Must behave like A anyway (reap) | Needs a sync exemption: two rules | Same as A |
| New user-visible refusal (troubleshooting entry) | No | Yes | No |
| Extra surface | None | Code, review gate, help | A notice component + copy |

**Decision: A** (user confirmed 2026-12-29). It matches the review, makes commit, recommit and sync agree on one rule ("every region read is an entity"), and fixes the reap gap below for free; an empty entity is self-explanatory on the connector page (0 records), so C's notice adds surface without new information.

### Decision 2 — Which targets count as "read"

**A. Every plan target.** **B. Every target whose region's sheet is present in the workbook** (skip `sheet-missing` drifts). **C. Only targets with records** (today).

| | A (all targets) | B (sheet present) | C (today) |
|---|---|---|---|
| Header-only file creates the entity | Yes | Yes | No |
| Sheet cleared at source → records reaped | Yes | Yes | No (stale rows stay) |
| Sheet deleted/renamed at source → records | Reaped: data loss on a rename | Kept; #1009 drift already tells the user | Kept |
| Region past the sheet's end (rows deleted) | Reaped | Reaped | Kept |

**Decision: B** (user confirmed 2026-12-29). A deleted or renamed tab is a plan problem the #1009 warning already surfaces, so keeping its records is the safe default; a present sheet with no rows is data, and sync semantics say absent rows are reaped. Commit derives the skip set from `drift.regionDrifts` (`kinds` includes `sheet-missing`) mapped to each region's target.

### Decision 3 — Where an empty file is refused

**A. Client only** (`addFiles`, `file.size === 0`). **B. Server parse only** (`runParseSession`: a file whose every sheet has `rowCount === 0 || colCount === 0`). **C. Both.** **D. Presign** on `sizeBytes === 0`.

| | A | B | C | D |
|---|---|---|---|---|
| Catches zero bytes | Yes | Yes | Yes | Yes (advisory size) |
| Catches blank-lines-only CSV, XLSX of empty tabs | No | Yes | Yes | No |
| Immediate, before upload | Yes | No (after parse) | Zero-byte yes | Yes |
| Authoritative (client bypass, Sheets/Excel unaffected) | No | Yes | Yes | Partly |

**Decision: C** (user confirmed 2026-12-29). The client check gives the instant, by-name message for the common case, reusing the oversize pattern; the parse check is the rule of record, throws `FILE_UPLOAD_PARSE_EMPTY` (finally used; added to `FINAL_JOB_ERROR_CODES` so it doesn't retry three times), and names the file: `"<file>" has no data. Add rows to it, or upload a different file.` Refuse the session when **any** file is wholly empty, naming each; empty tabs inside a non-empty XLSX stay (they're legitimate workbook structure).

### Decision 4 — The range field on an empty sheet

**A.** `parseRange` returns `This sheet is empty. Pick a sheet with data.` when `rowCount === 0 || colCount === 0`, matching interpret's wording (`detect-regions.ts:89`). **B.** Also disable the range field and canvas drawing on an empty sheet.

**Decision: A** (user confirmed 2026-12-29). One message at the one parse point covers Sheets/Excel empty tabs too; with Decision 3 an upload never reaches a wholly empty workbook, so disabling the controls (B) adds a state to test for a case only a stray empty tab now hits.

## Tradeoff comparison

|  | D1: create empty entity | D2: sheet-present targets | D3: client + parse refusal | D4: message only |
|---|---|---|---|---|
| API change | Commit loop + 2 pre-checks | Drift → skip set | Parse check, final code | — |
| Web change | — | — | `addFiles` | `parseRange` |
| Behaviour change for existing connectors | Sync/recommit now reap emptied regions | Missing tabs keep records (as today) | — | — |
| Spread to spec | Yes | Yes | Yes | Yes |

## Recommendation

1. `LayoutPlanCommitService.commit` iterates every plan target whose region's sheet replay read (no `sheet-missing` drift), creating or reusing its entity, reconciling field mappings and the wide table, and writing whatever records it has, including none.
2. The #834 column-definition check and the #802 view-mapping check run over that same target set, so a recommit that empties a region still refuses to drop a mapping a view uses.
3. `connectorEntityIds` lists every entity so touched; draft commit, recommit and both sync adapters then reap records not seen in the run, with no change to their code.
4. The web upload step refuses a zero-byte file on intake, by name, alongside the oversize refusal.
5. `runParseSession` refuses a session holding a file with no non-empty sheet, with `ApiError(400, FILE_UPLOAD_PARSE_EMPTY, …)` naming the file; the code joins `FINAL_JOB_ERROR_CODES`.
6. `parseRange` answers "This sheet is empty. Pick a sheet with data." for a 0×0 sheet.
7. Docs: add a troubleshooting entry for the refused empty file; widen "An import finished but no records appeared" to name a header-only file (the entity appears with its fields and no records); a `kind: fix` release note.

## Open questions

All five were decided by the user on 2026-12-29, as leaned.

1. **Header-only: create or refuse?** The issue leaves it to you. Decided: create (Decision 1 A).
2. **Should a sync that finds a sheet emptied reap all its records?** It follows from today's sync semantics (absent rows are reaped) and is the consistent fix, but a source that transiently returns an empty tab would now empty the entity, where today it keeps stale rows. Decided: reap; the same exposure already exists for a source returning a truncated tab, and the records are soft-deleted.
3. **A deleted or renamed tab:** keep its records (Decision 2 B) or reap? Decided: keep; the #1009 sheet-missing warning already asks the user to fix the plan.
4. **Multi-file upload with one empty file:** refuse the whole session naming it, or drop it and continue? Decided: refuse; dropping a file silently is the kind of quiet outcome this ticket removes.
5. **Header-only identity:** interpret falls back to `rowPosition` because there are no values to test. Should the review step nudge the user to pick a key column before committing a template? Decided: no, out of scope; the identity panel already lets them, and the plan can be edited before the first sync.

## Enterprise-scale considerations

- **Concurrency & correctness** — Lean: unchanged shape; each target still commits in its own transaction under the entity lock, and the #802 re-check under lock now also covers empty targets.
- **Accuracy & auditability** — Lean: reaped rows are soft-deleted with `deletedBy`, so an emptied-sheet sync is recoverable and attributable; the sync's `recordCounts.deleted` reports it.
- **Failure modes** — Lean: fail-closed on input (empty file refused, final on first attempt); the reap widening is the one fail-open-to-delete path, bounded by soft delete and by Decision 2 B keeping records for missing tabs.
- **Scale & unbounded growth** — N/A because an empty target adds one entity upsert and two reconciles per region, bounded by the plan's region count.
- **Multi-tenancy** — N/A because no query changes scope; every write stays keyed by the instance's org as today.
- **Contract stability** — Lean: `LayoutPlanCommitResult` and the job result keep their shape; only the meaning of `connectorEntityIds` widens to "entities read". `FILE_UPLOAD_PARSE_EMPTY` is an existing code.
- **Data lifecycle** — N/A because no retention or window changes.

## What this doesn't decide

- A review-step preview of per-region record counts: useful, but a feature, not this bug.
- Hiding or flagging empty tabs inside a non-empty workbook in the sheet picker: the range message covers the dead end.
- Changing identity detection for header-only regions (open question 5).
- REST API connectors: they don't use layout plans or this commit path.

## Next step

`docs/EMPTY_IMPORT_EMPTY_CONNECTOR.spec.md` pins the target-set rule, the refusal message and code, and the help copy; `docs/EMPTY_IMPORT_EMPTY_CONNECTOR.plan.md` slices roughly as (1) commit target set + pre-checks, with integration tests in `layout-plans.router.integration.test.ts` and the sync adapter tests (header-only commit, emptied-sheet sync reaps, missing tab keeps), (2) parse refusal + final code in `file-upload-session.service.test.ts`, (3) web intake refusal and `parseRange` message with `a1-notation.util.test.ts`, (4) troubleshooting, release note.
