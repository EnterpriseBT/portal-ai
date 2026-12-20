# Use the core date picker for every date and date-time input — Discovery

**Issue:** [EnterpriseBT/portal-ai#1398](https://github.com/EnterpriseBT/portal-ai/issues/1398)

**Why this exists.** #1350 added core's `DateField`. It's an MUI X desktop date picker that shows "01 Feb 2025" in every locale, is typed section by section or picked from a calendar, and holds its value as a `YYYY-MM-DD` string. Only the period set editor uses it. Every other date input in the app is still a native `type="date"` or `type="datetime-local"`: eight inputs across two shared web components, which look and behave differently by browser and locale. Dates are entered one way in Settings → Calendar and another way in records and filters.

This is the ticket that gives every date and date-time input the same field, adds `DateTimeField` beside `DateField`, and adds a guard so no native date input comes back.

## The current shape

### Core `DateField` (`packages/core/src/ui/DateField.tsx`)

| Aspect | Today | Gap for this ticket |
|---|---|---|
| Value contract | `YYYY-MM-DD`, `""` for empty, `INVALID_DATE = "invalid"` for incomplete or impossible input (`:9`, `:19-24`) | none |
| Partial input | a local `draft` keeps an Invalid Date mid-typing. An outside value replaces the draft unless it is the draft's own report (`:69-84`) | the logic is duplicated if `DateTimeField` copies it |
| Adapter | `AdapterDateFns` (`date-fns` `^4.1.0`). A `LocalizationProvider` is mounted inside each field (`:87`), the only one in web or core | none |
| Props (`:26-44`) | a required visible `label`, plus `required`/`disabled`/`error`/`helperText`/`onBlur`/bounds/`referenceDate`, passed through `slotProps.textField` | **no `inputRef`** and **no `aria-label` route** (the filter builder has no visible labels) |
| Escape | no handler of its own. `Modal.handleClose` ignores a `defaultPrevented` Escape (`packages/core/src/ui/Modal.tsx:120-131`) | the filter builder's toolbar host is a `Popover`, not a `Modal` |
| Tests and story | `packages/core/src/__tests__/ui/DateField.test.tsx` (sections, typing, calendar, `referenceDate`, clear, outside value, invalid with axe); `packages/core/src/stories/DateField.stories.tsx` | the template for `DateTimeField` |

`@mui/x-date-pickers` is `^9.20.0` in `packages/core/package.json:142`. `DesktopDateTimePicker` ships with it but isn't imported anywhere yet.

### The only caller today: `PeriodSetEditorDialog`

`apps/web/src/components/PeriodSetEditorDialog.component.tsx` uses `DateField` at `:493`, `:509`, `:559` and `:566`. `dateProps` (`:233-241`) wires `blurUnlessDialogControl`, touched-gated `error`/`helperText`, the bounds and `referenceDate`. Submit marks every field touched and then runs `focusFirstInvalidField` (`:209-218`). The message "Enter a date" comes from `dateFieldMessage` (`apps/web/src/utils/period-set-form.util.ts:374-383`). `PeriodSetEditorDialog.test.tsx:176-216` holds "Escape closes only the calendar" and the invalid-field contract. All of this is the precedent to reuse.

### The swap sites

| Site | Location | Wiring today |
|---|---|---|
| `DynamicRecordField` date | `apps/web/src/components/DynamicRecordField.component.tsx:127-147` | TextField with `value ?? ""`, `blurUnlessDialogControl`, `inputRef`, `required`, `error`/`helperText` (`:50-51`) and `htmlInput aria-invalid` |
| `DynamicRecordField` datetime | `…DynamicRecordField.component.tsx:149-169` | same, with `datetime-local` |
| Filter date, single or between | `apps/web/src/components/AdvancedFilterBuilder.component.tsx:457-510` | `aria-label` "Value", or "Minimum"/"Maximum", with no visible label; between is stored as `[min, max]` |
| Filter datetime, single or between | `…AdvancedFilterBuilder.component.tsx:512-565` | same, with `datetime-local` |

**Record dialogs.** `CreateEntityRecordDialog` (submit `:58-79`, `inputRef` on the first field `:122`), `EditEntityRecordDialog` (`:74-95`, `:158`) and `BulkEditRecordsDialog` (`:191-204`, no `inputRef`) merge `validateRequiredFields` with `serializeRecordFields` (`apps/web/src/utils/record-field-serialization.util.ts:38-56`, `:164-184`). Date and datetime serialize `""` to `null`, and nothing checks for an invalid date today. `useDialogAutoFocus` (`apps/web/src/utils/use-dialog-autofocus.util.ts:8-22`) calls `ref.current.focus()`.

**Filter hosts.** `PaginationToolbar` (`:1276`) renders the builder lazily in a `Popover` whose paper is `role="dialog"`, and applies every `onChange` live. `CuratedViewEditorDialog` (`:278`) holds the expression until Save. The builder validates nothing, so an `"invalid"` value would flow into the filter as-is.

**Stored datetimes.** The API coerces a datetime to `yyyy-MM-dd'T'HH:mm:ss.SSSXXX` in UTC (`apps/api/src/utils/coercion.util.ts:203-216`), stored as `timestamptz` (`apps/api/src/services/wide-table-reconciler.service.ts:80`). `initializeRecordFields` passes the stored string through unchanged (`record-field-serialization.util.ts:224`). A native `datetime-local` can't display a value with seconds and an offset, so **edit mode shows an existing datetime as empty today**, and an untouched field resends the stored string.

### Focus and blur helpers

`focusFirstInvalidField` (`apps/web/src/utils/form-validation.util.ts:13-28`) already focuses the first `[tabindex="0"]` inside a non-focusable `[aria-invalid="true"]` (#1350). `blurUnlessDialogControl` (`apps/web/src/utils/dialog-blur.util.ts:13-26`) only reads `relatedTarget`. Moving between a picker's sections or into its calendar fires a blur whose `relatedTarget` is outside `[data-dialog-controls]`, so the field may be marked touched mid-entry. The period set editor accepts that today.

### Guard precedent and conformance report

`apps/web/src/__tests__/markdown-renderer.guard.test.ts` is the simplest regex guard: it runs `sourceFiles` and `blankLiterals` from `guard-source.util.ts`. Core has its own guards (`packages/core/src/__tests__/provider-logos.guard.test.ts`). In `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, rows 2.1.1 (`:58`) and 4.1.2 (`:80`) already describe the #1350 date field. Rows 1.3.1, 2.1.2, 3.3.1 and 3.3.2 don't mention it.

## The design space

### Decision 1: how `DateTimeField` relates to `DateField`

- **A. Copy.** A new `DateTimeField.tsx` that duplicates the draft logic and parsing with a different format. Fastest, but the two copies can drift (the #1350 draft rule was subtle).
- **B. A shared internal hook.** Extract the draft/received logic into `usePickerDraft(value, toDate, toValue)` in core. Both fields become thin wrappers that differ only in parse, format and picker.
- **C. One component with a `withTime` flag.** It merges two value contracts into one prop type, and the parse, format and picker all branch on the flag.

| | A | B | C |
|---|---|---|---|
| Drift risk | high | low | low |
| Prop clarity | clear | clear | muddled (two value shapes) |
| Component File Policy | fine | fine (the hook is a util, not a component) | fine |

**Lean: B.** The draft rule is the part worth having once, and two named components keep each value contract readable.

### Decision 2: the props the swap sites need

`DynamicRecordField` needs `inputRef` for auto-focus. The filter builder needs a field named without a visible label.

- **Focus:** MUI X v9 renders sections as spans, so the `inputRef` slot points at a hidden input that `useDialogAutoFocus` can't usefully focus. Option (i): forward `inputRef` and teach `useDialogAutoFocus` to fall back to the first `[tabindex="0"]`, as `focusFirstInvalidField` does. Option (ii): the field exposes a ref whose `focus()` focuses its first section (through `useImperativeHandle`).
- **Name:** make the props a union, `{ label: string } | { "aria-label": string }`, the way `ModalProps` requires a title or an aria-label. Or give the filter builder visible "From"/"To" labels.

**Lean: (ii) and the union.** A `focus()` that lands on a section keeps `useDialogAutoFocus` unchanged and works for any caller. The union keeps the filter row's compact layout and its existing accessible names ("Minimum", "Maximum", "Value").

### Decision 3: where an invalid date is caught

- **Record dialogs:** add a date/datetime branch to `serializeRecordFields`. `INVALID_DATE` becomes a field error ("Enter a date", or "Enter a date and time"), which the dialogs already merge and focus. The empty value stays `null`.
- **Filter builder.** Option A: the builder emits the invalid value, and a shared `filterExpressionErrors(expr)` util lets each host decide. `CuratedViewEditorDialog` blocks Save with the error shown, and `PaginationToolbar` keeps its last applied filter while the expression is invalid. Option B: the builder holds invalid values locally and never emits them. Under B the view dialog would save the last valid value without saying so, which the acceptance criteria forbid ("never silently dropped").

**Lean: the serialize branch plus filter option A.** The builder shows the field error inline (touched on blur), and each host blocks its own commit.

### Decision 4: datetime value parsing

`DateTimeField` must emit `YYYY-MM-DDTHH:mm`. Option (a): parse only that shape. Stored values (`…:ss.SSS+00:00`) then show empty in edit mode, as today. Option (b): also read a stored ISO value, show its UTC wall-clock time (the zone the API assumes for zone-less input; to be confirmed in the spec against `parseDate`), and **emit nothing until the user edits**, so an untouched field resends the stored string unchanged.

**Lean: (b).** It fixes the empty-in-edit-mode gap without changing any request for an untouched field, and keeps the out-of-scope timezone contract intact.

### Decision 5: guard placement

One guard in web that also scans `packages/core/src`, or a guard in each package. **Lean: one per package**, each with an empty allowlist and stories excluded (`type: "date"` there is column metadata). Each package's Unit Tests then guard its own source, and neither test reads the other's tree.

## Tradeoff comparison

|  | D1 shared hook | D2 focus handle + name union | D3 serialize + host-blocks | D4 read stored ISO | D5 guard per package |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| Touches `DateField`'s public props | No | Yes (additive) | No | No | No |
| Changes a request shape | No | No | No | No (untouched resends as-is) | No |

## Recommendation

1. Extract `usePickerDraft` from `DateField` into core. Build `DateTimeField` on `DesktopDateTimePicker` with format `dd MMM yyyy HH:mm` and value `YYYY-MM-DDTHH:mm`, `""` or `INVALID_DATE`, with `referenceDate`, a story and an axe test. Export it from `@portalai/core/ui`.
2. `DateField` and `DateTimeField` take a ref whose `focus()` lands on the first section, and accept either `label` or `aria-label`.
3. `DynamicRecordField` renders the two fields for `date`/`datetime`, keeping `required`, `error`/`helperText` (which give the group its `aria-invalid`), `blurUnlessDialogControl`, `disabled` and the focus ref.
4. `serializeRecordFields` turns `INVALID_DATE` into "Enter a date" (date) or "Enter a date and time" (datetime). Empty stays `null`.
5. The builder renders the two fields in the four date/datetime spots. A `filterExpressionErrors` util drives inline errors and lets each host block its commit: the view dialog's Save, and the toolbar's live apply.
6. `DateTimeField` reads a stored offset datetime for display and emits only on edit.
7. Add `native-date-input.guard.test.ts` in web and in core, with empty allowlists.
8. Update ACR rows 2.1.1, 3.3.1, 3.3.2 and 4.1.2 and the evaluated-build entry for records and filters. Add a release note (`kind: update`).

## Open questions

1. Does Escape inside an open calendar in the toolbar's `Popover` close the popover too? `Popover` doesn't have `Modal`'s `defaultPrevented` check. Lean: test it first. If it closes, the popover's `onClose` ignores a `defaultPrevented` Escape, mirroring `Modal`.
2. `blurUnlessDialogControl` treats a move between sections or into the calendar as a blur, so "Enter a date" can flash mid-entry. Lean: the field reports `onBlur` only when focus leaves the whole field and its calendar (a `relatedTarget` containment check in the field). That also benefits the period set editor.
3. Bulk edit has no `inputRef` on the field (focus starts on the "Set" checkbox). Lean: leave as is, since only the field changes.
4. Does an `"invalid"` value in a saved view expression need an API-side refusal as well? Lean: yes, cheaply. The filter contract's date value should already fail a date parse with a 400, and the spec confirms it in `filter-sql.util.ts` rather than adding a new rule.
5. Should a `datetime` filter's "between" default its max time to 23:59? Lean: no. Values are sent exactly as entered, as today.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A because this is client-side input only, and request shapes are unchanged.
- **Accuracy & auditability:** Lean: blocking invalid dates at submit removes the silent-empty write a native input produces today (incomplete input reads as `""` and becomes `null`). That makes records more accurate, not less.
- **Failure modes:** Lean: fail closed. An invalid date blocks the save or apply with a named error, and never degrades to empty.
- **Scale & unbounded growth:** N/A because each field is a single input. The per-field `LocalizationProvider` is cheap, and the builder's lazy chunk already isolates its cost (see the bundle budget below).
- **Multi-tenancy:** N/A because there is no data access change.
- **Contract stability:** Lean: no API or value contract changes. `DateTimeField`'s string contract matches `datetime-local`, so a future zone-aware variant is a new prop rather than a re-plumb.
- **Data lifecycle:** N/A because nothing is stored or windowed.
- **Bundle budget:** `lint:web-bundle` gates the PR. MUI X pickers already ship for the period set editor, but the main chunk may now pull them in through `DynamicRecordField`. Lean: measure it in the first slice and, if needed, lazy-load the fields as the builder already is.

## What this doesn't decide

- Time-only inputs: none exist.
- Locale-dependent formats: fixed "01 Feb 2025" by design.
- The mobile picker: desktop everywhere, as in #1350.
- Timezone semantics of datetime values: the contract stays what `datetime-local` produces. Decision 4 changes only how a stored value is displayed.

## Next step

`/spec 1398` turns the recommendation into the contract: `DateTimeField`'s props and value grammar, the focus handle, the error messages, `filterExpressionErrors`, the guard rules and the ACR rows. `/plan 1398` then slices it roughly as follows: (1) `usePickerDraft` plus the `DateField` prop additions; (2) `DateTimeField`; (3) the record fields and serialize branch; (4) the filter builder and host blocking; (5) the guards, the ACR and the release note. UI slices carry a Storybook sign-off.
