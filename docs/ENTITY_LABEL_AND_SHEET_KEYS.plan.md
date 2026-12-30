# Entity label and sheet entity keys — Plan

**What this plan implements, test-first:** insert-only entity labels; the typed label carried through the draft commit; a clash refusal that names the connector, before enqueue and in the transaction; the `keys-in-use` lookup; and valid, organization-unique sheet entity keys in the three spreadsheet workflows.

**Confirmed by the user (2026-12-30):** the spec and plan as drafted, the 400 → 409 change, the workbook load waiting on the key lookup, and picker values becoming derived keys. One change: the Storybook stories are their own slice (5), gated on product's sign-off, before the web wiring.

Spec: `docs/ENTITY_LABEL_AND_SHEET_KEYS.spec.md`. Discovery: `docs/ENTITY_LABEL_AND_SHEET_KEYS.discovery.md`. Issue: #1480. Sibling: #1481 rebases onto this and swaps `entityKeyFrom`'s one call to `labelToKey`.

Seven slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1480-entity-label-and-sheet-keys`**: one fix, one PR.

Run tests from each package, only the touched files (never invoke jest directly: the scripts set the `NODE_OPTIONS` ESM needs):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Do a focused run.
4. Run `npm run lint && npm run type-check` at the boundary, plus `npm run build && npm run lint:unused` when an export is added.
5. Move to the next slice.

**Regression proof.** This is a bug fix, so `/smoke` runs `npm run regression-proof`: the branch's new and changed tests against the merge-base source. The spec's **(R)** cases (A1, A2, A6, A7, A9, W1, W2) are written so that on the old source they fail on an **assertion**, through interfaces that exist before the fix:
- `upsertByKey`;
- `PATCH /api/connector-entities/:id`;
- `runRecommit`;
- `POST /api/layout-plans/commit`;
- the one-argument `entityOptionsFromWorkbook(workbook)`.

Cases that need a new interface (`findKeysInUse`, `keys-in-use`, the new hook, the two-argument options) are ordinary tests, not part of the proof.

Sequencing rationale:
- **Slice 1:** insert-only labels. It is the smallest fix and the root of the rename loss on recommit and sync. It also carries the release note.
- **Slice 2:** the clash refusal names the connector and becomes a 409. Repository only.
- **Slice 3:** `entityLabels` end to end through the API. It needs slice 1, or a recommit would undo the stored label.
- **Slice 4:** the pre-enqueue check and `keys-in-use`. They need slice 2's message and status.
- **Slice 5:** the three Storybook stories, as their own slice before any web wiring. They render the UI components from props, so they depend on nothing. **Slices 6 and 7 wait for product's sign-off.**
- **Slice 6:** the web's shared availability hook over `keys-in-use`. It fixes the dead pre-check and needs slice 4's route.
- **Slice 7:** web key derivation, sending labels and the troubleshooting entry. It needs slices 3, 4 and 6.

No migration and no seed change.

---

## Slice 1 — Labels are insert-only

`upsertByKey` stops writing `label` on its update branch. On its own this stops recommits and syncs from resetting a renamed entity.

**Files**

- Edit: `apps/api/src/db/repositories/connector-entities.repository.ts`: the update branch sets only `updated` and `updatedBy`.
- Edit (tests):
  - `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts`: A1. The existing "updates the existing row" case (~`:320`) is rewritten to assert that the label is kept.
  - `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts`: A7, a PATCH rename, then `runRecommit` (next to `:1877`).
- New: `release-notes/unreleased/1480-entity-label-and-sheet-keys.md` (`kind: fix`, the spec's sentence).

**Steps**

1. **Tests (A1 (R), A7 (R)).** Seed an entity, upsert the same key from the same connector with another label, and expect the old label. For A7, commit, PATCH the label to "Renamed", run `runRecommit`, and expect the label "Renamed" and the same key. Run them; they fail on the label assertion.
2. **Implement** by dropping `label` from the update's `.set`. Green.
3. Lint, type-check and `npm run lint:release-notes`.

**Done when:** A1 and A7 pass, and the rest of the repository suite is green.

**Risk:** a test elsewhere may rely on re-upsert relabelling. Run the demo-seed tests (`--testPathPattern demo-seed`) too.

---

## Slice 2 — The clash names the connector, as a 409

**Files**

- Edit: `apps/api/src/db/repositories/connector-entities.repository.ts`.
  - The other-connector branch reads the connector instance's `name`.
  - It throws `ApiError(409, …)` with the message from a module-private `keyInUseMessage(key, name)`.
  - The details gain `conflictingConnectorName` and keep `conflictingConnectorInstanceId`.
- Edit (tests): the repository integration test (A2, rewriting the existing key-in-use case at `:338-351`).

**Steps**

1. **Tests (A2 (R)).** The other connector is named "Sales 2024". Expect status 409, a message containing `"Sales 2024"` and not the id, and `details.conflictingConnectorInstanceId` kept. Run; it fails on the status and message.
2. **Implement.** Green.
3. Lint and type-check. Grep the web and API for any reader of the old 400 for this code; none was found in discovery, and the check confirms it.

**Done when:** A2 passes.

**Risk:** none beyond the status change. The web shows `err.message` as is (`toServerErrorFromUnknown`).

---

## Slice 3 — `entityLabels` through the draft commit

**Files**

- Edit:
  - `packages/core/src/contracts/connector-instance-layout-plans.contract.ts`: the `entityLabels` field, and the `superRefine` issue for a key no region targets.
  - `packages/core/src/models/job.model.ts`: `entityLabels` on the `draft` metadata.
  - `apps/api/src/services/layout-plan-draft.service.ts`: copy the labels into the metadata in `prepareDraftCommit`, and pass them in `runCommitDraft`.
  - `apps/api/src/services/layout-plan-commit.service.ts`: `commit`'s `body.entityLabels`; the upsert uses `entityLabels?.[targetId] ?? targetId`.
  - `apps/api/src/routes/layout-plans.router.ts`: the `@openapi` block for `entityLabels`.
- New: `packages/core/src/__tests__/contracts/connector-instance-layout-plans.contract.test.ts` (C1–C4).
- Edit (tests): `layout-plans.router.integration.test.ts` (A6, A8). Also `apps/api/src/__tests__/config/swagger.config.test.ts` if it pins the body's fields.

**Steps**

1. **Tests (C1–C4; A6 (R), A8).**
   - A6 posts the draft commit with `entityLabels: { <target>: "Header only contacts" }`. It expects a 202, then runs the job and expects the stored label. On the old source the strict schema returns 400, so the 202 assertion fails.
   - A8 sends no labels and expects label = key.
2. **Implement** contract → metadata → prepare/run → commit. Green.
3. Lint, type-check, then `npm run build` (core changed), per the memory note on core model changes.

**Done when:** C1–C4, A6 and A8 pass, and the existing draft and recommit integration cases stay green.

**Risk:** draft jobs already queued at deploy have no `entityLabels`. The field is optional, so they fall back to the key, as they would today.

---

## Slice 4 — Refuse a clash before enqueue; `keys-in-use`

**Files**

- Edit: `apps/api/src/db/repositories/connector-entities.repository.ts`.
  - New `findKeysInUse(organizationId, keys, { includeNumbered }, client)`, with the keys as a `sql.join` VALUES list.
  - Export `keyInUseMessage`.
- Edit: `apps/api/src/services/layout-plan-commit.service.ts`: `assertTargetKeysAvailable(plan, organizationId, ownConnectorInstanceId)`.
- Edit: `apps/api/src/routes/layout-plans.router.ts`: call it before `prepareDraftCommit`, and add the 409 to `@openapi`.
- Edit: `packages/core/src/contracts/connector-entity.contract.ts`: `CONNECTOR_ENTITY_KEYS_IN_USE_MAX`, plus the request and response schemas and types.
- Edit: `apps/api/src/routes/connector-entity.router.ts`: `POST /keys-in-use` before `/:id`, with the `assertCanCreate` check, `invalidPayload` and `@openapi`.
- Edit (tests):
  - the repository integration test (A3–A5);
  - `layout-plans.router.integration.test.ts` (A9, A10);
  - `connector-entity.router.integration.test.ts` (A11–A14);
  - `packages/core/src/__tests__/contracts/connector-entity.contract.test.ts` (C5);
  - a unit test for `assertTargetKeysAvailable` (A15), beside `layout-plan-commit.read-targets.test.ts`.

**Steps**

1. **Tests (A9 (R); A3–A5, A10–A15, C5).** A9 seeds connector "Sales 2024" owning `sheet1`, then posts a draft commit targeting `sheet1`. It expects a synchronous 409 naming "Sales 2024", and the counts of `connector_instances` and plan rows unchanged. On the old source the route returns 202, so the assertion fails.
2. **Implement** repository → service → route → contract → new route. Green.
3. Lint, type-check, `npm run build`, `npm run lint:unused`. The new contract exports are used by the API route in this slice.

**Done when:** all the listed cases pass, and the swagger test is green with the new route.

**Risk:** A10. An existing-instance draft must not be refused for its own keys, so the check compares `connectorInstanceId` with the body's.

---

## Slice 5 — Storybook stories for product sign-off

The three visible changes, as stories that render the pure UI components from props: no SDK, no wiring. This slice lands before any web wiring, and **slices 6 and 7 start only after product signs off**. Changes asked for at sign-off land in this slice's stories, and the spec is kicked back if they change the contract.

**Files**

- Edit: `apps/web/src/workflows/FileUploadConnector/stories/FileUploadReviewStep.stories.tsx`: a `KeyInUseByOtherConnector` story. `serverError` carries the 409 message, `The key "sheet1" is already used by the connector "Sales 2024". Pick another entity for this region, or create a new one.`, with its code.
- New: `apps/web/src/modules/RegionEditor/stories/NewEntityDialog.stories.tsx`: a `Default` story and a `KeyInUseByOtherConnector` story. The second has a `validateKey` that resolves `{ ok: false, ownedBy: "Sales 2024" }`, with a `play` that types a key and submits so the error shows.
- Edit: `apps/web/src/workflows/FileUploadConnector/stories/FileUploadRegionDrawingStep.stories.tsx`: a `SheetEntityOptions` story. Its `entityOptions` are tabs "Sheet1" (key `q3_forecast_sheet1`, as when `sheet1` is taken) and "Q3-Sales" (key `q3_sales`), with labels as the tab names.
- Edit (tests):
  - `apps/web/src/workflows/FileUploadConnector/__tests__/FileUploadReviewStep.test.tsx`: the alert shows the message naming "Sales 2024", and no id.
  - `apps/web/src/modules/RegionEditor/__tests__/NewEntityDialog.test.tsx`: the `ownedBy` case renders "Key is already used by Sales 2024 in this org." (extends `:106-200` if not already pinned).

**Steps**

1. **Tests.** Write the two UI cases. Both are UI-only and already hold on the old source, so they are not part of the regression proof; they pin the copy product signs off. Run them; if both pass at once, that is expected here.
2. **Implement** the three stories.
3. Lint and type-check. Run `npm run storybook` (web :7007) and hand the three stories to product.

**Done when:** the three stories render, and product has signed off. The sign-off is recorded on the PR before slice 6 starts.

**Signed off by product on 2026-12-30:** all three stories, unchanged:
- `workflows-fileuploadconnector-fileuploadreviewstepui--key-in-use-by-other-connector`
- `modules-regioneditor-newentitydialogui--key-in-use-by-other-connector`
- `workflows-fileuploadconnector-fileuploadregiondrawingstepui--sheet-entity-options`

Slices 6 and 7 proceed.

**Risk:** the picker story shows keys from the spec's derivation, written by hand. If slice 7's derivation differs, update the story in slice 7.

---

## Slice 6 — Web: shared key availability, the pre-check that works

**Files**

- Edit: `apps/web/src/api/connector-entities.api.ts`: `keysInUse()` (`useAuthMutation`, POST).
- New:
  - `apps/web/src/workflows/_shared/spreadsheet/use-entity-key-availability.util.ts`: `useEntityKeyAvailability()` → `{ loadTakenKeys, validateEntityKey }`;
  - `apps/web/src/workflows/_shared/spreadsheet/__tests__/use-entity-key-availability.util.test.ts` (W9, W10), with the SDK mocked the way neighbouring hook tests do (`renderHook`).
- Edit: the three workflow containers replace their inline `validateEntityKey` (`FileUpload :707-722`, `GoogleSheets :326-338`, `Excel :337-349`) with the hook's.

**Steps**

1. **Tests (W9, W10).** The hook is a new interface, so these cases are not part of the regression proof. The broken pre-check's user-visible symptom is walked at /smoke.
2. **Implement.** Green. Remove the now-unused `connectorEntitySearch` use only if nothing else in the container reads it (the reference editor does, so keep it).
3. Lint, type-check, then `npm run lint:unused`. `loadTakenKeys` is a member of the hook's return value, not a module export, so knip doesn't flag it before slice 7 uses it.

**Done when:** W9 and W10 pass, and typing a taken key in "+ Create new entity" shows "Key is already used by *name* in this org." (checked at smoke).

**Risk:** the web's partial module mocks break on a new export (memory note). If a workflow test mocks `connector-entities.api` partially, add `keysInUse` to its mock.

---

## Slice 7 — Web: unique sheet keys, send labels, troubleshooting

**Files**

- Edit: `apps/web/src/workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts`.
  - Add a private `entityKeyFrom(name)`, wrapping `sourceFieldToNormalizedKey`.
  - `entityOptionsFromWorkbook(workbook, opts?)` gets the derivation and the stepping.
  - Add `sheetEntityKeyCandidates` and `entityLabelsForRegions`.
  - Update `mergeStagedEntityOptions`'s doc comment.
- Edit: the three workflow containers.
  - Await `loadTakenKeys(sheetEntityKeyCandidates(workbook, name))` when the workbook loads, before options are exposed.
  - Pass `{ workbookName, takenKeys }`.
  - Add `entityLabels: entityLabelsForRegions(regions, entityOptions)` to the commit body.
- Edit: `packages/core/src/content/troubleshooting.util.ts`: the key-in-use entry. Run `help-findability.test.ts`; add an `aliases` entry if "already used by another connector" misses.
- Edit (tests): `layout-plan-mapping.util.test.ts`.
  - W1–W8.
  - Update the existing `entityOptionsFromWorkbook` and `mergeStagedEntityOptions` expectations (`:877-906`) from sheet-id values to derived keys. Diff the test names before committing (memory note on scripted test edits).
  - Fix any workflow or fixture test that asserted a sheet id as a target, including `file-upload-fixtures.util.test.ts`.

**Steps**

1. **Tests (W1 (R), W2 (R); W3–W8).** W1 and W2 call the existing one-argument `entityOptionsFromWorkbook(wb)`:
   - a tab "Q3-Sales" (sheet id `sheet_0_q3-sales`) must give a value matching `^[a-z][a-z0-9_]*$`, at most 58 characters, with label "Q3-Sales";
   - tabs "2024" and "!!!" must give `f_2024` and `field`.

   On the old source the value is the sheet id, so the assertions fail.
2. **Implement** the utils, then wire the containers. Green.
3. Lint, type-check, `npm run build`, `npm run lint:unused`, `npm run lint:web-bundle`.
4. If the derived keys differ from the slice-5 picker story's hand-written ones, update the story.

**Done when:** W1–W8 pass, and the three workflow and review suites are green.

**Risk:**
- Picker values change from sheet ids to keys. Watch for any code matching `targetEntityDefinitionId` against `sheet.id`; discovery found none, and the workflow tests confirm it.
- The workbook-load step now waits on one extra request. A failure falls back to "nothing taken", and the server still refuses a real clash.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | insert-only labels + release note | A1 (R), A7 (R) |
| 2 | 409 naming the connector | A2 (R) |
| 3 | `entityLabels` contract → job → commit | C1–C4, A6 (R), A8 |
| 4 | pre-enqueue check, `findKeysInUse`, `keys-in-use` | A3–A5, A9 (R), A10–A15, C5 |
| 5 | three Storybook stories | product sign-off (gates 6–7) |
| 6 | web availability hook, working pre-check | W9, W10 |
| 7 | sheet keys, labels sent, troubleshooting | W1 (R), W2 (R), W3–W8 |

## Cross-slice notes

- **Release note** lands in slice 1, the first slice to change shipped source, so `lint:release-notes` never fails the branch. Its sentence covers both halves, and the later slices make it true.
- **Core changes need a build** before API or web tests read `dist` (`@portalai/spreadsheet-parsing` from dist in the API). Core maps to `src` in the api and web jest configs, but run `npm run build` at slices 3, 4 and 6 anyway.
- **Unused exports.** Keep `keyInUseMessage` module-private until slice 4, and add the SDK `keysInUse` in slice 6, where it is first used.
- **#1481 rebase point.** `entityKeyFrom` in `layout-plan-mapping.util.ts` is the only derivation call #1481 swaps. `NewEntityDialog.component.tsx` is untouched by this branch apart from its new story.
- **Docs in sync:** `troubleshooting.util.ts` (slice 7) and the `@openapi` blocks (slices 3 and 4). No glossary, FAQ, tool or prompt surface changes. Security review is required: there is a new org-wide read endpoint.
- **Regression proof:** the (R) cases sit in slices 1, 2, 3, 4 and 7. `npm run regression-proof` reverts all non-test source, so a case's failure on the old source holds whatever slice it landed in.

## Next step

Once discovery, spec and plan are confirmed, implementation starts with slice 1, tests first, one commit per slice. After slice 7, `/maid`, then `/code-review`, `/security-review`, `/smoke` (with the regression proof) and `/adversarial-review`.
