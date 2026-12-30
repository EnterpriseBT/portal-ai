# Key follows label — Plan

**This plan implements, test-first, one label-to-key derivation in core, one "follow until edited" hook in web, and their adoption in all nine label+key forms. Product signs off the Storybook stories before any container wiring. The plan closes with the CI guard and the switch-over at rebase onto #1480.**

The user confirmed this plan as drafted on 2026-12-30.

Spec: `docs/KEY_FOLLOWS_LABEL.spec.md`. Discovery: `docs/KEY_FOLLOWS_LABEL.discovery.md`. Issue: #1481.

**Depends on:**
- **#1480** must merge first. Slice 6 rebases onto it.
- **#1484** must merge before smoke checks the conflict criterion for forms 1 and 2. Nothing in the code depends on it.

Six slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1481-key-follows-label`**: one feature, one PR.

Run tests from each package (never invoke jest directly: the scripts set the `NODE_OPTIONS` ESM needs). Locally, run only the touched files, `-- --testPathPattern <file>`; CI runs the shards.

```bash
cd packages/core && npm run test:unit -- --testPathPattern key.util
cd apps/web && npm run test:unit -- --testPathPattern <touched test files>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. Rebuild core before web's type-check: web reads core's dist.
5. Move to the next slice.

Sequencing rationale:
- **Slice 1** (core `labelToKey`) is the leaf. Everything after it imports it.
- **Slice 2** (hook) depends only on slice 1. Nothing uses it yet; `/** @keep */` covers the gap until slice 3, then comes off.
- **Slice 3** puts the hook into all nine `…UI` components and adds or extends their stories. The hook is local UI state (spec decision 3), so the stories show the complete behaviour. **Product sign-off on these stories gates slice 4.**
- **Slice 4** wires the containers: ReviewStep's binding-override comparison and `validateEndpoint`'s pattern check. It needs the signed-off UI.
- **Slice 5** adds the guard and the docs once every form complies, so the guard starts with no pending list.
- **Slice 6** follows #1480's merge: it rebases and switches #1480's sheet keys to `labelToKey`.

---

## Slice 1 — `labelToKey` in core

The derivation and its two helpers, plus the release note.

**Files**

- New:
  - `packages/core/src/utils/key.util.ts`: `KEY_PATTERN`, `labelToKey` and `suffixReservedKey`, per the spec Surface.
  - `packages/core/src/__tests__/utils/key.util.test.ts`.
  - `release-notes/unreleased/1481-key-follows-label.md`: `kind: update`, with the wording the user confirmed: "When you create an entity, column, view, unit, period set or field mapping, its key now fills in as you type the name, and stops once you change the key yourself."
- Edit: `packages/core/src/utils/index.ts`: export the new util.

**Steps**

1. **Tests (spec cases 1–4).** Write the example table, the generated-label property check, ASCII parity with `sourceFieldToNormalizedKey`, and the four `suffixReservedKey` cases. Run them; they fail.
2. **Implement** the three exports. `labelToKey` does NFKD, strips marks, does the base normalisation, returns `""` when empty, and otherwise returns `sourceFieldToNormalizedKey(base)`.
   - Use the `.js` extension on the relative export in `index.ts`: core's NodeNext build needs it.
   - Mark the exports `/** @keep used from slice 2/3 */` until web imports them.
   - The tests should go green.
3. Run lint and type-check, and `npm run build` in core.

**Done when:** spec cases 1–4 pass. `packages/spreadsheet-parsing` has no diff, and its `normalized-key.test.ts` is untouched.

**Risk:** `\p{M}` needs the `u` flag; check core's TS target allows it. Otherwise use the `[̀-ͯ]` range plus a test for a non-Latin mark.

---

## Slice 2 — `useLabelKey` and its reducer

**Files**

- New:
  - `apps/web/src/utils/use-label-key.util.ts`: `KEY_FOLLOWS_LABEL_HELPER`, `LabelKeyEvent`, `nextFollowing`, `UseLabelKeyOptions`, `LabelKeyBinding` and `useLabelKey`.
  - `apps/web/src/__tests__/use-label-key.util.test.ts`.

**Steps**

1. **Tests (spec cases 5–6).** Cover the `nextFollowing` table and, with `renderHook`, these behaviours: follow, stop, clear and follow again, reset on `resetToken`, `locked`, custom `derive`, and an edit plus a label change in the same act. Run them; they fail.
2. **Implement.** Hold `following` in a ref mirrored to state, and reset in an effect keyed on `resetToken` and `locked`. The tests should go green.
3. Run lint and type-check. The hook has no caller yet, so give it a temporary `/** @keep adopted in slice 3 */`.

**Done when:** spec cases 5–6 pass.

**Risk:** a reset effect that runs after the first render can wipe an `initialLabel`-derived key (NewEntityDialog). Seed the key from `derive(initialLabel)` in the form's own `useState` initialiser, as the dialog does today.

---

## Slice 3 — All nine forms' UI, with their stories, for product sign-off

Each `…UI` component adopts the hook, puts the label first and focused, and shows the shared helper text. Each form gets stories that show the behaviour. The old derivations go.

**Files**

- Edit, per spec Surface rows 1–9 (UI side only):
  - `components/CreateConnectorEntityDialog.component.tsx`: split into `…UI` plus container. The container keeps the SDK search and the mutation, and the export's props don't change.
  - `components/CreateColumnDefinitionDialog.component.tsx`
  - `components/CuratedViewEditorDialog.component.tsx`
  - `components/UnitDialog.component.tsx`
  - `workflows/RestApiConnector/ApiEndpointForm.component.tsx`
  - `modules/RegionEditor/NewEntityDialog.component.tsx`: drops `slugify`, `keyDirty` and the local `KEY_PATTERN`.
  - `components/PeriodSetEditorDialog.component.tsx` and `utils/period-set-form.util.ts`: `periodSetKeyFromName` replaces `keyFromName`.
  - `components/CreateFieldMappingDialog.component.tsx`: drops `toSnakeCase` and `normalizedKeyManuallyEdited`.
  - `modules/RegionEditor/BindingEditorPopover.component.tsx`: name and key emitted together through `onChange`, and the hint follows the draft name.
- Stories, each with **Following** (with a `play` function that types "2024 Café Sales"), **Key edited**, **Key taken** and, where the form has an edit mode, **Edit**:
  - New: `stories/CreateConnectorEntityDialog.component.stories.tsx`, `stories/CreateColumnDefinitionDialog.component.stories.tsx`, `stories/CreateFieldMappingDialog.component.stories.tsx`, `modules/RegionEditor/stories/NewEntityDialog.stories.tsx`.
  - Extend: `stories/CuratedViewEditorDialog.component.stories.tsx`, `stories/UnitDialog.component.stories.tsx`, `workflows/RestApiConnector/stories/ApiEndpointForm.stories.tsx`, `stories/PeriodSetEditorDialog.component.stories.tsx`, `modules/RegionEditor/stories/BindingEditorPopover.stories.tsx`.
- Tests: the forms' existing test files (spec cases 7–9), and `CreateConnectorEntityDialog.test.tsx` retargeted to the UI component.

**Steps**

1. **Tests (spec cases 7–9).**
   - Per form: label first and focused, the key follows on each keystroke, the key is kept after an edit, and a reopened form follows again. Add the edit-mode case where the form has one.
   - The per-object cases: the period-set preset and `fiscal_year_set`, `source_id_view`, the field mapping's Source Field, and the binding's Axis name and hint.
   - Rewrite the `period-set-form.util.test.ts` cases for `periodSetKeyFromName`.
   - Run them; they fail.
2. **Implement** one form at a time, keeping the suite green as each lands. Then remove the `@keep` tags from slices 1–2.
3. Run lint and type-check, `npm run lint:unused` (the old helpers must have gone), and `npm run storybook` to check that every story renders. That check is local only; don't leave a server running.
4. **Gate:** post the story list on the PR for product. **Slice 4 doesn't start until product signs off.** Each change product asks for is fixed in this slice, with its tests.

**Sign-off (2026-12-30).** Product signed off all nine forms' stories. The user confirmed three departures from the steps above:
- **Field mapping's first focus stays on the Connector Entity picker.** It is the form's first field, and the Source Field (its label) follows it. The "label first and focused" case doesn't apply to this form.
- **The REST form validates against the latest draft.** The `ApiEndpointForm` container keeps the draft in a ref, because the label and its following key arrive as two `onChange` calls in one event, and validating each against the rendered draft would be one keystroke stale.
- **The existing entity-dialog tests stay on the container.** `CreateConnectorEntityDialog.test.tsx` keeps rendering `CreateConnectorEntityDialog`, and the new key-follows cases render `CreateConnectorEntityDialogUI`.

**Done when:**
- spec cases 7–9 pass;
- `slugify`, the web copy of `toSnakeCase` and `keyFromName` no longer exist;
- `git grep -n "keyDirty\|keyEdited\|normalizedKeyManuallyEdited" apps/web/src` is empty;
- product's sign-off is recorded on the PR.

**Risk:**
- This is the largest slice. It lands as **three commits** (forms 1–4, 5–7, 8–9), all before the sign-off gate (confirmed by the user, 2026-12-30).
- The `NewEntityDialog` changes are the most likely conflict with #1480 at slice 6.

---

## Slice 4 — Container wiring

**Files**

- Edit:
  - `modules/RegionEditor/ReviewStep.component.tsx`: the apply comparison for synthetic locators uses `sourceFieldToNormalizedKey(draft.sourceField)`.
  - `workflows/RestApiConnector/utils/rest-api-validation.util.ts`: `validateEndpoint` checks `KEY_PATTERN`.
- Tests: `modules/RegionEditor/__tests__/ReviewStep.test.tsx` and the `rest-api-validation` test file (spec cases 10–11).

**Steps**

1. **First, confirm the server side.** Read `resolveNormalizedKey`'s input for a committed pivot binding and a committed cell-value binding, through the commit service and `reconcile.ts`. If the binding's `sourceField` isn't the axis or field name, stop. Keep today's override behaviour for synthetic bindings, and record the finding in the PR (spec Risks).
2. **Tests (spec cases 10–11).** A following key on a synthetic binding patches `normalizedKey: undefined`; an edited key patches the override. `validateEndpoint` refuses `2024_sales` and accepts `f_2024_sales`. Run them; they fail.
3. **Implement.** The tests should go green.
4. Run lint and type-check.

**Finding (step 1, 2026-12-30).** The server derives a synthetic binding's key from its name, as assumed. The commit service builds a pivot binding with `sourceField: segment.axisName` and no `normalizedKey`, and a cell-value or intersection binding with `sourceField: field.name`. `resolveNormalizedKey` then returns `sourceFieldToNormalizedKey(sourceField)`. But a synthetic binding has **no override to persist**: the pivot segment and `CellValueField` schemas carry no `normalizedKey`, and ReviewStep's apply has only ever patched `columnDefinitionId` and `sourceField` for a synthetic locator. So the apply comparison needs no change: a following key persists only the name, and the server derives the same key the popover showed. The second half of spec case 11 (an edited key patches the override) can't hold without a schema change. ReviewStep keeps today's behaviour, where an edited key on a synthetic binding isn't saved. Spec case 11 is covered by its following half, and the dropped edit is reported on the PR.

**Decision (user, 2026-12-30).** A binding with nowhere to store a key override (a pivot axis, a cell-value field, an intersection's cell-value field) shows its key **read-only**: the key `sourceFieldToNormalizedKey` derives from the name, with the helper text "Comes from the name, and changes when the name does." It no longer uses `useLabelKey`, since there is no edit to follow until. A column binding, which stores a `normalizedKey` override, keeps today's editable key and its "Defaults to …" hint. This lands as its own commit after slice 5, and it changes:
- **Spec case 11:** applying a pivot axis or cell-value binding patches only the name (`sourceField`), and its key field is read-only and shows the derived key as the name changes. A column binding's key stays editable. The "edited key patches the override" half is gone: a synthetic key can't be edited.
- **The binding stories:** `pivot-key-follows-name` stays. `pivot-key-edited` and `pivot-key-taken` become `cell-value-key-follows-name` and `pivot-key-read-only`. `pivot-saved-override` becomes `column-saved-override`, the one binding type that stores an override. Product re-signs off these.
- **The guard:** `BindingEditorPopover` is exempt from K1, with the reason above.

**Re-sign-off (2026-12-30).** Product re-signed off the four binding stories: `pivot-key-follows-name`, `cell-value-key-follows-name`, `pivot-key-read-only` and `column-saved-override`. The popover shows no error when two derived keys clash: that clash surfaces only at commit (`LAYOUT_PLAN_DUPLICATE_NORMALIZED_KEY`). An in-editor check for it is a follow-up, #1486.

**Done when:** spec cases 10–11 pass, and the container view tests (`ColumnDefinitionListView`, `ColumnDefinitionDetailView`, `CuratedViewsView`, the Entities and ConnectorInstance views, the RestApi workflow) stay green.

**Risk:** see step 1.

---

## Slice 5 — The guard and the docs

**Files**

- New: `apps/web/src/__tests__/label-key-form.guard.test.ts`.
- Edit: `apps/web/CLAUDE.md`: the Form & Dialog Pattern bullet, a Utility Reference row, and a Test Checklist line.

**Steps**

1. **Tests (spec case 13).**
   - Write the `it.each` must-catch and must-ignore samples first. They fail until the matcher exists.
   - Add the tree check with `EXEMPT` seeded from the spec, and the stale-exemption check.
2. **Implement** the AST matcher. Calibrate it against the tree.
   - Every rule hit must be either a form adopted in slice 3 or a reasoned exemption, such as an "API key" field or a computed name label.
   - Nothing may be "pending".
   - Plant one temporary violation (for example a scratch form with `label="Key"` and no hook) and confirm the guard fails, then delete it.
3. Run lint and type-check.
4. **Doc-sync check** (CLAUDE.md "Keeping Documentation in Sync"):
   - Workflow helper text: this slice changes the key fields' copy, so check the connector workflows' placeholders against it.
   - Glossary, FAQ and troubleshooting: no new term and no new error. Confirm that with a grep for "key" in `packages/core/src/content/` and record the result in the PR.
   - ACR: the forms' focus order changes, so check `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`'s rows that cite these dialogs.

**Done when:** spec case 13 passes with an empty pending list, and the CLAUDE.md wording is in.

**Risk:** a false-positive "key" label elsewhere in the tree. It gets an `EXEMPT` entry with a reason, never a looser rule.

---

## Slice 6 — Rebase onto #1480 and switch its sheet keys

This slice starts only after #1480 has merged to `main`.

**Files**

- Edit: #1480's sheet-entity key builder (in or near `workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts`, `entityOptionsFromWorkbook`). Its one `sourceFieldToNormalizedKey` call becomes `labelToKey`, and it keeps its own fallback for an empty result.
- Tests: #1480's builder test file, plus one accented-tab case.

**Steps**

1. Run `git fetch origin main && git rebase origin/main`.
   - Resolve the `NewEntityDialog` conflict by keeping #1480's label and commit changes and this branch's hook.
   - Re-run slices 3 and 5's tests.
2. **Test:** a tab named "Café" gives a key containing `cafe`, and an all-punctuation name still uses #1480's fallback. Run it; it fails.
3. **Implement** the one-line switch. The test should go green, and #1480's tests should stay green.
4. Run lint, type-check and `lint:unused`. The guard's K3 should still pass.

**Done when:** #1480's sheet keys come from `labelToKey`, and every slice's tests are green on the rebased branch.

**Risk:**
- If #1480 adopted `labelToKey`-equivalent code itself, this becomes a no-op plus the test.
- If #1484 has merged too, smoke can check the conflict criterion for forms 1 and 2.

---

## Sequence summary

| Slice | What lands | Gate |
|---|---|---|
| 1 | Core `labelToKey`, `KEY_PATTERN`, `suffixReservedKey`; release note | Spec cases 1–4 |
| 2 | `useLabelKey` and `nextFollowing` | Spec cases 5–6 |
| 3 | All nine `…UI` forms adopt the hook; label first; stories for all nine; old helpers deleted | Spec cases 7–9; **product signs off the stories** |
| 4 | ReviewStep override comparison; `validateEndpoint` pattern | Spec cases 10–11; server-side check |
| 5 | Guard K1–K3; apps/web/CLAUDE.md; doc-sync check | Spec case 13, with no pending list |
| 6 | Rebase onto #1480; its sheet keys use `labelToKey` | #1480 merged; its tests and this branch's green |

## Cross-slice notes

- **Core dist.** Web's tests and type-check read core's built dist. Run `npm run build` in `packages/core` after slice 1, and again after any core change.
- **`@keep` tags.** They are temporary, added in slices 1–2 and removed in slice 3. `lint:unused` must pass at every boundary.
- **Release note.** It lands in slice 1 (`kind: update`), because that is the first slice that changes shipped source. Reword it in slice 3 if product's sign-off changes the behaviour.
- **#1484.** Smoke for forms 1 and 2's "key already taken" criterion waits for #1484. If #1484 hasn't merged when smoke runs, the smoke doc marks those two steps blocked on #1484, not as a mismatch.
- **This is a feature, not a bug fix.** `/smoke` writes no regression proof.

## Next step

Implementation begins on `feat/1481-key-follows-label` with slice 1, but only after the user has reviewed and confirmed the spec and this plan. Slice 4 waits for product's Storybook sign-off, and slice 6 waits for #1480 to merge. After slice 6: `/maid`, then `/code-review`.
