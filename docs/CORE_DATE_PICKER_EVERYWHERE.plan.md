# Use the core date picker for every date and date-time input — Plan

**TDD-sequenced implementation of #1398. The core pieces come first: the shared draft hook and `DateField` props, then `DateTimeField`, then the filter value rule. The web swaps follow: record fields, then the filter builder and its hosts. The guards and docs come last.**

Spec: `docs/CORE_DATE_PICKER_EVERYWHERE.spec.md`. Discovery: `docs/CORE_DATE_PICKER_EVERYWHERE.discovery.md`. Issue: #1398. Builds on the shipped #1350 (`DateField`, the composite-field branch of `focusFirstInvalidField`).

Eight slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1398-core-date-picker-everywhere`**, one feature in one PR.

Run tests from each package, scoped to the touched files (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern '<files>'
cd apps/web && npm run test:unit -- --testPathPattern '<files>'
cd apps/api && npm run test:unit -- --testPathPattern filter-sql
```

Web and API jest map `@portalai/core` to its source, so no core rebuild is needed for tests. **Run `npm run build` in core before the root build, `lint:web-bundle` or any manual smoke** (the dev servers and the bundle read core's `dist`).

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Do a focused run.
4. Run `npm run lint && npm run type-check` in each touched package (plus `npm run lint:release-notes` once the note exists).
5. Move to the next slice.

Sequencing rationale:

- **Slice 1:** the draft hook and the new `DateField` props are leaf core work that every later slice uses. They're also the first shipped-source change, so the release note lands here.
- **Slice 2:** `DateTimeField` reuses slice 1's hook and props. Its story is the **Storybook sign-off** point before the web wiring.
- **Slice 3:** the core filter rule and the API refusal are independent of the UI. They sit before slice 5 so the builder's messages and the API agree.
- **Slice 4:** the record fields need slices 1 and 2. It is the first web consumer of MUI X outside a lazy chunk, so the **bundle check** happens here.
- **Slices 5–7:** the filter builder (needs slices 1–3), then each host in turn: the view dialog blocks Save, then the toolbar applies only valid filters. The toolbar's draft/applied split is the riskiest change, so it gets its own commit.
- **Slice 8:** the guards can only go green once slices 4 and 5 have removed every native input. The docs describe the finished behaviour.

No migration and no seed.

---

## Slice 1 — `usePickerDraft` and the `DateField` props

This slice lifts the draft rule into a hook. It then gives `DateField` an `aria-label` name, `inputRef` to the first section, blur-on-leave and a disabled calendar.

**Files**

- New: `packages/core/src/ui/use-picker-draft.util.ts`, which holds the spec's `usePickerDraft`. Relative imports carry `.js`.
- Edit: `packages/core/src/ui/DateField.tsx`, for the `PickerFieldBaseProps`/`PickerFieldName` types, `usePickerDraft`, `inputRef`, the `onBlur` containment check and `aria-label`.
- New: `packages/core/src/__tests__/ui/use-picker-draft.util.test.ts`.
- Edit: `packages/core/src/__tests__/ui/DateField.test.tsx`, `packages/core/src/stories/DateField.stories.tsx` (an `AriaLabelled` story).
- New: `release-notes/unreleased/1398-core-date-picker.md` (`kind: update`, the spec's sentence).

**Steps**

1. **Tests (spec → Core: `use-picker-draft` 5, `DateField` +5).**
   - The hook: an outside value replaces the draft and its own report doesn't; an invalid draft is kept; an equal value fires no `onChange`; clear emits `""`.
   - The field: `aria-label` names the group; `inputRef.current.focus()` lands in the day section; `onBlur` is silent between sections and into the calendar but fires on leaving; `disabled` can't open the calendar.
   - Run them and see them fail.
2. **Implement** the hook, then refactor `DateField` onto it. The existing `DateField` tests must stay green unchanged. Add the props. Blur check: ignore a `relatedTarget` inside the field root or inside the picker's popper element (a ref through `slotProps.popper`). Green.
3. Lint and type-check core. Check that `PeriodSetEditorDialog` still compiles (`type-check` in web) and that its tests pass, since it's the existing caller.

**Done when:** the new hook and field cases pass, and the #1350 `DateField` and `PeriodSetEditorDialog` suites are unchanged and green.

**Risk:**
- MUI X re-renders its sections, so the `inputRef` element can go stale. Resolve it from the field root at `focus()` time (a ref-callback wrapper whose `focus` queries `[role="spinbutton"]`) rather than caching a node.
- The `label` / `aria-label` union may need `as const` at call sites. Keep `PeriodSetEditorDialog`'s calls unchanged.

---

## Slice 2 — `DateTimeField`

This slice adds the new core field on `DesktopDateTimePicker` with the spec's value grammar, read grammar and emit rules.

**Files**

- New: `packages/core/src/ui/DateTimeField.tsx`; `packages/core/src/stories/DateTimeField.stories.tsx` (Default, Empty, WithHelperText, Error, StoredOffsetValue, Disabled, AriaLabelled); `packages/core/src/__tests__/ui/DateTimeField.test.tsx`.
- Edit: `packages/core/src/ui/index.ts`, to export it.

**Steps**

1. **Tests (spec → Core: `DateTimeField` 11)**: sections with axe; typed emit; partial → `INVALID_DATE` with its sections kept; calendar plus time with axe on the open picker; `referenceDate`; clear; an offset value shows as UTC and emits nothing; an outside value; `error` sets `aria-invalid` with axe; `disabled`; `inputRef`. Run them and see them fail.
2. **Implement.** Write `toDate`, which reads the plain or offset grammar and builds a local `Date` from the UTC components for an offset value. Write `toValue` (`yyyy-MM-dd'T'HH:mm`). Use `format="dd MMM yyyy HH:mm"` and `ampm={false}`, and reuse slice 1's blur and `inputRef` helpers. Green.
3. Lint and type-check core, then `npm run build` in core.

**Done when:** the 11 cases pass, the story renders in core Storybook (`:7006`), and **product has signed off the `DateField`/`DateTimeField` stories before slices 4–7 wire them in**.

**Risk:**
- The test environment's timezone affects the offset-display case. Assert on components built in UTC, not on a local-zone string.
- If slice 1's blur and `inputRef` helpers want sharing, extract them into `use-picker-draft.util.ts` (a util, not a component).

---

## Slice 3 — the core filter value rule and the API refusal

**Files**

- Edit: `packages/core/src/contracts/filter.contract.ts`, adding `filterDateValueError` and calling it from `validateOperatorTypeCompat` for leaves whose operator needs a value.
- Edit: `packages/core/src/__tests__/contracts/filter.contract.test.ts`.
- Edit: `apps/api/src/__tests__/utils/filter-sql.util.test.ts`.

**Steps**

1. **Tests (spec → Core: filter +6; API +2)**:
   - Core: a real date and datetime pass; `"invalid"` is refused for both types; `2025-02-30` is refused; a between array with one bad end is refused; `""`/`null` are untouched.
   - API: `parseFilterPayload` returns the message for `"invalid"` on a date column, and a valid datetime still builds.
   - Run them and see them fail.
2. **Implement** with a calendar-real check (not just the regex), matching the API's `ISO_8601` grammar for datetime. Green.
3. Lint and type-check core and API. Run the existing `filter.contract`, `filter-sql.util`, `advanced-filter-e2e` and `curated-view` unit suites to catch any fixture whose date value wasn't ISO.

**Done when:** both suites pass, and no existing filter test fixture breaks (or each one that breaks was holding a non-ISO date that the API would have failed in Postgres anyway, and is corrected).

**Risk:**
- Agent-built filters (`portal-sql.service.ts:1344`) pass through the same check. A tool that sends `"2025-02"` would now get a 400. Search the API tests for date filter values and check the tool descriptions' examples.

---

## Slice 4 — record fields and the serialize check

**Files**

- Edit: `apps/web/src/components/DynamicRecordField.component.tsx`, rendering `DateField`/`DateTimeField` with `inputRef` widened to `React.Ref<HTMLElement>`.
- Edit: `apps/web/src/utils/record-field-serialization.util.ts`, adding the date/datetime branch in `serializeRecordFields`.
- Edit tests: `apps/web/src/__tests__/DynamicRecordField.test.tsx` (rewrite `:83-105`), `record-field-serialization.test.ts`, `CreateEntityRecordDialog.test.tsx`, `EditEntityRecordDialog.test.tsx`, `BulkEditRecordsDialog.test.tsx`.
- Edit: the dialogs' `useDialogAutoFocus` generic only if type-check requires it (`HTMLElement`).

**Steps**

1. **Tests (spec → Web: `DynamicRecordField` +4 and the rewrite, serialization +4, create/edit +2 each, bulk +1).**
   - The pickers render with the required marker and `aria-invalid` on the group.
   - `inputRef` focuses a section.
   - `INVALID_DATE` gives "Enter a date" / "Enter a date and time", and `""` gives `null`.
   - A stored offset datetime passes through unchanged and displays in the edit dialog.
   - An invalid date blocks submit and focuses its section.
   - Escape in an open calendar keeps the dialog open.
   - Axe passes with a calendar open.
   - Run them and see them fail.
2. **Implement.** Green.
3. Lint and type-check web. Then `npm run build` (core, then root) and **`npm run lint:web-bundle`**. If the main chunk goes over budget, `React.lazy` the two fields inside `DynamicRecordField` with a sized `Suspense` fallback, and re-check. Run `dialog-contract.guard` and `component-axe.guard`.

**Done when:** every listed case passes, the dialog-contract and axe guards are green, and the bundle budget passes.

**Risk:**
- Bundle growth (see the spec's risks).
- A lazy field delays `useDialogAutoFocus`'s 50 ms focus, so a lazy fallback must keep the first field's focus working. A test covers it.

---

## Slice 5 — the filter builder

This slice swaps the builder's four date and datetime spots and adds the invalid-value check. It doesn't yet block anything in a host.

**Files**

- Edit: `apps/web/src/components/AdvancedFilterBuilder.component.tsx`, with the four swaps, the `showErrors` prop and per-condition touched state.
- Edit: `apps/web/src/utils/advanced-filter-builder.util.ts`, adding `hasInvalidFilterValues`.
- Edit tests: `AdvancedFilterBuilder.component.test.tsx` (rewrite `:360-376` and `:438-466`), `advanced-filter-builder.util.test.ts`. Edit the story: `apps/web/src/stories/AdvancedFilterBuilder.component.stories.tsx` (add date and datetime conditions).

**Steps**

1. **Tests (spec → Web: builder +5 and the rewrites, util +3)**:
   - the names "Value", "Minimum" and "Maximum" in the four spots;
   - a between edit stores `[min, max]`;
   - a datetime single value;
   - the error shows after blur and under `showErrors`;
   - axe with a calendar open;
   - `hasInvalidFilterValues` on a leaf, a between element and a nested group.
   - Run them and see them fail.
2. **Implement.** The check reads only the `INVALID_DATE` sentinel, so no column types are needed. Green.
3. Lint and type-check web.

**Done when:** the builder and util cases pass, and the existing builder suite is green apart from the rewritten native-input assertions.

**Risk:**
- `AdvancedFilterBuilder` already holds inline sub-components, a pre-existing gap in the Component File Policy. Add none, and pass the new error and touched state through the existing `ConditionEditor` props.
- Until slice 7, the toolbar still applies an `INVALID_DATE` edit, which slice 3's rule answers with a 400. Tests stay green, but don't smoke the toolbar between slices 5 and 7.

---

## Slice 6 — the view dialog blocks Save

**Files**

- Edit: `apps/web/src/components/CuratedViewEditorDialog.component.tsx`, adding `showFilterErrors`, the `hasInvalidFilterValues` check at the top of `handleSubmit` in builder mode, and `requestAnimationFrame(focusFirstInvalidField)`. `CuratedViewEditorUI` passes `showErrors` to the builder.
- Edit test: `apps/web/src/__tests__/CuratedViewEditorDialog.test.tsx`.

**Steps**

1. **Tests (spec → Web: view dialog +2, plus Escape)**:
   - an invalid filter date blocks Save, shows the error, focuses the field and sends no request;
   - a valid date saves the same body as before;
   - Escape in an open calendar keeps the dialog open.
   - Run them and see them fail.
2. **Implement.** Green.
3. Lint and type-check web. Run `dialog-contract.guard` and `component-axe.guard`.

**Done when:** the cases pass and the existing view-dialog suite is unchanged and green.

**Risk:** SQL mode skips the check. The test drives builder mode only, and an existing SQL-mode test confirms it's untouched.

---

## Slice 7 — the toolbar applies only valid filters

**Files**

- Edit: `apps/web/src/components/PaginationToolbar.component.tsx`:
  - The hook keeps the builder's draft expression apart from the applied one. The query params (`:557`) and `persist` read the applied expression, which `setAdvancedFilters` updates only when `!hasInvalidFilterValues(expr)`.
  - Restored persisted state seeds both, and Clear (`:641`) resets both.
  - The filter popovers ignore `onClose(event, "escapeKeyDown")` when `event.defaultPrevented`.
- Edit test: `apps/web/src/__tests__/PaginationToolbar.test.tsx`.

**Steps**

1. **Tests (spec → Web: toolbar +2, plus the seeding and Clear cases)**:
   - an invalid edit leaves the query params on the last applied filter;
   - the next valid edit applies;
   - restored state seeds both expressions;
   - Clear resets both;
   - Escape in an open calendar leaves the popover open.
   - Run them and see them fail.
2. **Implement.** Green.
3. Lint and type-check web. Run every suite that consumes the toolbar's advanced filters (search for `setAdvancedFilters` / `advancedFilters` across web views and tests).

**Done when:** the cases pass and every toolbar consumer's suite is unchanged and green.

**Risk:** this is the largest behavioural change. A consumer that reads `advancedFilters` from the hook's state to show a badge or count should read the draft, while the request reads the applied expression. Review each read site.

---

## Slice 8 — guards, conformance report and Help

**Files**

- New: `apps/web/src/__tests__/native-date-input.guard.test.ts` (using `sourceFiles`/`blankLiterals` from `guard-source.util.ts`) and `packages/core/src/__tests__/native-date-input.guard.test.ts`.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (rows 2.1.1, 3.3.1, 3.3.2, 4.1.2 and the evaluated-build entry, with the date).
- Edit: `packages/core/src/content/troubleshooting.util.ts`, adding the "A date field says Enter a date" entry and a help-search alias if `help-findability.test.ts` wants one.

**Steps**

1. **Tests (spec → guards 2 + 2).** Each guard finds no native date inputs, and its pattern catches planted samples (`type="date"`, `type="datetime-local"`, `type: "datetime-local"`, `type={"time"}`) while ignoring `type: "date"`. Run them. They pass on this tree, so check the planted-sample case catches each form.
2. **Implement** the troubleshooting entry and run `help-findability` and the troubleshooting tests. Update the ACR.
3. Run lint and type-check in core and web, then `lint:release-notes`, `lint:doc-pointers` and the permission-copy guards (`npm run test:unit -- --testPathPattern guard` in web and core).

**Done when:** both guards pass with empty allowlists, the Help suites pass, and the ACR rows describe the shipped behaviour.

**Risk:** the guard regex could match a string literal in a test-like source file. Use `blankLiterals` for comments only, or anchor the pattern on JSX/attribute context, and keep the planted-sample test honest.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `usePickerDraft`, `DateField` props, release note | core tests; #1350 suites unchanged |
| 2 | `DateTimeField` and its story | core tests; **Storybook sign-off** |
| 3 | `filterDateValueError` and the API 400 | core and API filter suites |
| 4 | record fields and the serialize check | web record suites; dialog/axe guards; **`lint:web-bundle`** |
| 5 | filter builder and `hasInvalidFilterValues` | builder and util suites |
| 6 | the view dialog blocks Save | view-dialog suite; dialog/axe guards |
| 7 | the toolbar applies only valid filters | toolbar and consumer suites |
| 8 | guards, ACR, troubleshooting | guards; Help suites; doc lints |

## Cross-slice notes

- **Core builds on NodeNext.** Every new relative import in core ends in `.js`. Type-check and jest don't catch a missing one, but `npm run build` does, so build core at the end of slices 1, 2 and 3.
- **Root build before pushing** any slice that changes a core export (1, 2, 3): web and site fixtures compile against it.
- **Doc sync in this PR:** the ACR, troubleshooting and the release note (slices 1 and 8). The glossary, FAQ, getting-started and workflow helper text don't mention date entry, so they need no change. Re-check `docs/A11Y_AUDIT.md` only if the ACR's evidence for a row is a walk.
- **Review chain after slice 8:** `/code-review`, `/security-review` (touches the API filter validation, so not waivable for data access), `/smoke`, then `/adversarial-review`.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, once this plan is confirmed.
