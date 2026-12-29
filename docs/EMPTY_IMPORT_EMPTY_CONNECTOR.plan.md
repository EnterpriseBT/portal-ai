# Empty import leaves an empty connector — Plan

**TDD-sequenced implementation of #1458. Commit creates an entity for every region it reads, so header-only imports get their entity and emptied regions get reaped. Empty files are refused by name at intake and at parse, and the upload step shows that refusal with its real code. The range field speaks for a 0×0 sheet. A header-only region carries a warning in the region editor. Help copy follows.**

Spec: `docs/EMPTY_IMPORT_EMPTY_CONNECTOR.spec.md`. Discovery: `docs/EMPTY_IMPORT_EMPTY_CONNECTOR.discovery.md`. Issue: #1458. No dependency on unshipped work.

Seven slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1458-empty-import-empty-connector`**: one fix, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, focused on the touched files (never invoke jest directly: the scripts set the `NODE_OPTIONS` ESM needs):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd packages/spreadsheet-parsing && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice: (1) write failing tests; (2) make the smallest change that turns them green; (3) do a focused run; (4) run `npm run lint && npm run type-check` in the touched packages at the boundary; (5) move to the next slice. After slice 1, rebuild core (`npm run build` in `packages/core`) before any api/web test that imports the new util. The api and web read core's `dist`.

Sequencing rationale:

- **Slice 1:** the core message util. It is the leaf that slices 3 and 4 import. It also carries the release note, since it's the first shipped-source change.
- **Slice 2:** the commit target set. It is the heart of the bug, with its sync and recommit consequences, and is independent of the upload work.
- **Slice 3:** the parse refusal plus its final code. It needs slice 1's message.
- **Slice 4:** the web upload-error path: intake refusal, `parseFile` code split, `parseRange`. It needs slice 1, and its acceptance against slice 3's real refusal.
- **Slice 5:** the header-only predicate, notice UI and stories, unwired. This is the Storybook sign-off gate.
- **Slice 6:** wiring the notice into the region panel and review card, after sign-off.
- **Slice 7:** help copy, written last so it describes behaviour that exists.

No migration and no seed change.

---

## Slice 1 — Shared empty-upload message (core)

**Files**

- New: `packages/core/src/utils/empty-upload.util.ts`, exporting `emptyUploadMessage(fileNames)` (spec "Empty-upload message"). Use `.js` relative imports if any.
- Edit: `packages/core/src/utils/index.ts`: re-export it.
- New: `packages/core/src/__tests__/utils/empty-upload.util.test.ts`.
- New: `release-notes/unreleased/1458-empty-imports.md`, `kind: fix`, with the spec's text (238 characters, under the 300 cap): "A file with only a header row now imports as an entity with no records, and an empty file is refused by name. A region drawn over only its header warns that later rows won't be read. A sync of an emptied sheet now removes its old records."

**Steps**

1. **Tests (spec core, 3 cases):** one name, two names, quoting. Run; fail.
2. **Implement** the function. Green.
3. Lint + type-check; `npm run build` in core; `npm run lint:release-notes`.

**Done when:** the 3 cases pass, the release note validates, and nothing imports the util yet. `lint:unused` would flag that until slice 3, so the export carries `/** @keep <reason> */`, and slice 3 drops the tag when its first caller lands.

**Risk:** none.

---

## Slice 2 — Commit reads every region whose sheet is present (api)

**Files**

- Edit: `apps/api/src/services/layout-plan-commit.service.ts`:
  - Add `readTargets(plan, drift)`.
  - Point the #834 check (:249), the #802 early check (:267, plus its comment at :261) and the write loop (:301) at it, with `recordsByTarget.get(targetId) ?? []`.
- Edit (tests): `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts`.
- Edit (tests): `apps/api/src/__tests__/__integration__/routes/connector-instance-layout-plans.router.integration.test.ts`.
- Edit (tests): `apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts`.
- Edit (tests): `apps/api/src/__tests__/__integration__/services/microsoft-excel-sync.integration.test.ts`.
- Edit (tests): `packages/spreadsheet-parsing/src/replay/__tests__/drift.test.ts`.

**Steps**

1. **Tests (spec api-integration, 8 cases).**
   - Header-only draft commit gives an entity with mappings, a wide table and 0 records. Two regions, one header-only, give both entities.
   - A recommit narrowed to the header reaps. A recommit that empties a region still refuses `FIELD_MAPPING_DELETE_IN_VIEW`.
   - A Sheets emptied tab reaps all and reports `deleted`. A missing tab keeps its records and gives the sheet-missing warning.
   - A header-only Sheets connector that gains rows with a terminator set creates records with no identity halt.
   - An Excel emptied sheet reaps.
   - Run; the header-only, emptied and narrowed cases fail. The missing-tab and identity cases pin current behaviour and pass already; say so in the commit body.
2. **Tests (spec spreadsheet-parsing, 1 case):** a `rowPosition` region gaining rows gives `identityChanging: false`. This is a regression pin that passes on current code.
3. **Implement** `readTargets` and the three call-site switches. Green.
4. Lint + type-check (api).

**Done when:** all 9 cases pass. The draft/recommit/adapter reap loops are untouched (`git diff` shows only the commit service and tests).

**Risk:** the widened #802 check can newly refuse a recommit. That is intended (spec Risks), and the second recommit case pins it. Integration tests here need the Postgres test DB. Run only these files.

---

## Slice 3 — Parse refuses an empty file, finally (api)

**Files**

- Edit: `apps/api/src/services/file-upload-session.service.ts`:
  - In `runParseSession` (:456), collect empty files inside the `try`.
  - Throw `ApiError(400, FILE_UPLOAD_PARSE_EMPTY, emptyUploadMessage(names))` before `writer.finalize`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: add a doc comment on `FILE_UPLOAD_PARSE_EMPTY` (:624).
- Edit: `apps/api/src/queues/jobs.worker.ts`: add the code to `FINAL_JOB_ERROR_CODES` (:197) and update its comment.
- Edit (tests): `apps/api/src/__tests__/services/file-upload-session.service.test.ts`.
- Edit (tests): `apps/api/src/__tests__/queues/jobs.worker.retry.test.ts`.
- Drop slice 1's `@keep` tag if one was added.

**Steps**

1. **Tests (spec api-unit, 6 cases).**
   - Zero-byte CSV is refused with the exact message, `writer.fail` is called and the session deleted.
   - Blank-lines CSV is refused.
   - Two files, one empty: refused, naming only it.
   - All-empty XLSX is refused.
   - XLSX with one empty tab parses.
   - The worker fails `FILE_UPLOAD_PARSE_EMPTY` on the first attempt, keeping its message (mirror of the #802 case at :189).
   - Run; fail.
2. **Implement.** Green.
3. Lint + type-check (api).

**Done when:** the 6 cases pass.

**Risk:** the XLSX fixtures aren't byte-deterministic. Build them in-test with ExcelJS and assert on the refusal, never on bytes.

---

## Slice 4 — Web upload errors and the empty-sheet range message (web)

**Files**

- Edit: `apps/web/src/utils/commit-job.util.ts`: `splitJobError(text, fallbackCode = COMMIT_FAILED_CODE)`.
- Edit: `apps/web/src/workflows/FileUploadConnector/FileUploadConnectorWorkflow.component.tsx`: in `parseFile` (:465), map a `JobFailedError` from `awaitJobCompletion` to `new ApiError(message, code)` via `splitJobError(err.message, "FILE_UPLOAD_PARSE_FAILED")`.
- Edit: `apps/web/src/workflows/FileUploadConnector/utils/file-upload-workflow.util.ts`: `addFiles` (:187) partitions out zero-byte files and appends `emptyUploadMessage`.
- Edit: `apps/web/src/modules/RegionEditor/utils/a1-notation.util.ts`: the 0×0 guard in `parseRange` before :88.
- Edit (tests):
  - `apps/web/src/__tests__/commit-job.util.test.ts`
  - `apps/web/src/workflows/FileUploadConnector/__tests__/file-upload-workflow.util.test.ts`
  - `apps/web/src/workflows/FileUploadConnector/__tests__/FileUploadConnectorWorkflow.test.tsx`
  - `apps/web/src/modules/RegionEditor/__tests__/a1-notation.util.test.ts`

**Steps**

1. **Tests (spec web, 6 cases).**
   - `splitJobError` with a custom fallback.
   - Zero-byte file kept out with the message. Oversize + empty: both sentences, oversize first.
   - A parse job failing with `… | code: FILE_UPLOAD_PARSE_EMPTY` renders `<message> (FILE_UPLOAD_PARSE_EMPTY)`.
   - 0×0 sheet gives "This sheet is empty. Pick a sheet with data." A malformed range on 0×0 still gives the format error.
   - Run; fail.
2. **Implement.** Green.
3. Lint + type-check (web).

**Done when:** the 6 cases pass. Existing commit-job tests are unchanged (the default fallback is kept).

**Risk:** web tests partially mock `api.util`. A new import of `ApiError` into the workflow component must come from the real module or the mock must provide it. Check the workflow test's `jest.mock` factory.

---

## Slice 5 — Header-only predicate, notice and stories (web; sign-off gate)

**Files**

- New: `apps/web/src/modules/RegionEditor/utils/header-only-region.util.ts`: `isHeaderOnlyRegion(draft)` (spec "Header-only region warning").
- New: `apps/web/src/modules/RegionEditor/HeaderOnlyRegionNotice.component.tsx`: `HeaderOnlyRegionNoticeUI`, an Alert with the exact copy.
- New (tests): `apps/web/src/modules/RegionEditor/__tests__/header-only-region.util.test.ts`, `__tests__/HeaderOnlyRegionNotice.test.tsx`.
- Edit: `apps/web/src/modules/RegionEditor/stories/RegionConfigurationPanel.stories.tsx` and `stories/ReviewStep.stories.tsx`: a `HeaderOnly` story each. In this slice they render the notice beside the panel/card by composition; slice 6 makes it render from inside.

**Steps**

1. **Tests (spec web, 9 cases):** 7 predicate cases; the notice renders its exact text in a labelled region and passes axe. Run; fail.
2. **Implement** the util and the notice. Green.
3. Lint + type-check (web). Run `npm run storybook` (web :7007) only for the product review. That is the user's step, not the agent's.
4. **Gate:** product signs off on the two stories before slice 6.

**Done when:** the 9 cases pass and sign-off is recorded on the PR. Until slice 6, nothing in the app renders the notice. If `lint:unused` complains, tag the two exports `@keep` until slice 6.

**Risk:** the stories in this slice show the notice outside the panel. If product wants a different placement, adjust the spec's Placement before slice 6.

---

## Slice 6 — Wire the notice into the region editor (web)

**Files**

- Edit: `apps/web/src/modules/RegionEditor/RegionConfigurationPanel.component.tsx`: render `HeaderOnlyRegionNoticeUI` beside the overhang alert (:743) when `isHeaderOnlyRegion(region)`.
- Edit: `apps/web/src/modules/RegionEditor/RegionReviewCard.component.tsx`: render it above the warnings stack (:553).
- Edit: both slice 5 stories, which now render the panel/card alone.
- Edit (tests):
  - `apps/web/src/modules/RegionEditor/__tests__/RegionConfigurationPanel.test.tsx`
  - `__tests__/RegionReviewCard.test.tsx`
  - `__tests__/ReviewStep.test.tsx`

**Steps**

1. **Tests (spec web, 5 cases).**
   - The panel shows the notice. Setting the Extent to grow removes it.
   - The card shows it for a header-only region and not for a two-row region.
   - Commit stays enabled with a header-only region.
   - Run; fail.
2. **Implement.** Green.
3. Lint + type-check (web). Drop any slice 5 `@keep` tags.

**Done when:** the 5 cases pass. The existing panel/card axe tests still pass.

**Risk:** none beyond layout. The notice must not shift the panel's controls (#1009's alert precedent sits in the same column).

---

## Slice 7 — Help copy (core)

**Files**

- Edit: `packages/core/src/content/troubleshooting.util.ts`:
  - Add the new "A file upload says the file has no data" entry after :264.
  - Widen :264's cause and fix (spec "Help and release note"), pointing at Modify Layout Plan.
- Edit (tests): `packages/core/src/__tests__/content/help-findability.test.ts`: "empty file" and "file has no data" rank the new entry.

**Steps**

1. **Tests (2 cases):** findability for the two phrasings. Run; fail.
2. **Implement** the copy. Green. Also run `troubleshooting.util.test.ts` and the permission-copy guards (no role names).
3. Lint + type-check (core); rebuild core.

**Done when:** the help tests pass. The copy names no role and matches the spec's text.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `emptyUploadMessage` + release note | core unit (3), `lint:release-notes` |
| 2 | commit target set; header-only entity; emptied regions reaped | api integration (8) + parsing pin (1) |
| 3 | parse refusal, final on first attempt | api unit (6) |
| 4 | intake refusal, upload error code, empty-sheet range message | web unit (6) |
| 5 | header-only predicate + notice + stories | web unit (9), **product Storybook sign-off** |
| 6 | notice wired into panel and review card | web unit (5) |
| 7 | troubleshooting copy | core unit (2) |

Total ≈ 40 cases (the spec's ≈ 39 plus slice 7's findability pair).

## Cross-slice notes

- **Core dist.** Slices 3, 4 and 7 read core through `dist`. Rebuild core after slices 1 and 7, and before running api/web tests that import it.
- **Doc sync (CLAUDE.md).** Troubleshooting is slice 7, and the release note is slice 1. No tool, glossary, FAQ, getting-started or marketing copy changes. The new Alert follows the #1009 overhang alert's pattern (`role="region"`, labelled), so no ACR row changes.
- **No change to the reap loops** in `layout-plan-draft.service.ts` or the sync adapters. If slice 2 seems to need one, the target set is wrong: stop and revisit the spec.
- **Smoke.** `/smoke` follows the spec's acceptance criteria:
  - header-only upload;
  - header-only Sheets and Excel tab;
  - zero-byte and blank-lines files;
  - the multi-file refusal;
  - the empty-sheet range;
  - the header-only warning in all three workflows and Modify Layout Plan;
  - emptied-sheet sync;
  - deleted-tab sync.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch with slice 1, tests first, one commit per slice. After slice 7, `/maid` cleans up the branch, then `/code-review`.
