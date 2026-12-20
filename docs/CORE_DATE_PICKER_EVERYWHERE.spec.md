# Use the core date picker for every date and date-time input — Spec

**Issue:** [EnterpriseBT/portal-ai#1398](https://github.com/EnterpriseBT/portal-ai/issues/1398) · **Discovery:** `docs/CORE_DATE_PICKER_EVERYWHERE.discovery.md`

This spec pins the contract for core's new `DateTimeField`, the props `DateField` gains, the swap of the eight native date inputs in `DynamicRecordField` and `AdvancedFilterBuilder`, where invalid dates are caught (record serialize, filter hosts, the API's filter check), and the guard that keeps native date inputs out.

## Key decisions (flag for review)

1. **Shared draft hook (D1).** `usePickerDraft` holds #1350's draft/received rule once, and both fields wrap it.
2. **Focus and naming (D2).** Both fields take `inputRef`, which resolves to the first section element, so `useDialogAutoFocus` is unchanged. Both take either `label` or `aria-label`.
3. **Fail closed on invalid input (D3).** Record dialogs refuse `INVALID_DATE` through `serializeRecordFields`. The view dialog blocks Save. The toolbar keeps applying its last valid expression. The API refuses a date/datetime filter value that isn't ISO 8601 with a 400, through the existing `validateOperatorTypeCompat`, rather than a Postgres `22007`.
4. **Stored datetimes display (D4).** `DateTimeField` reads a stored offset value (`…:ss.SSS+00:00`) and shows its UTC wall-clock time, the zone the API gives zone-less input (`coercion.util.ts:157-187` parses in `utcDateFactory`'s UTC context). It emits only on an edit, so an untouched field resends the stored string.
5. **Blur means leaving the whole field (Q2).** A field calls `onBlur` only when focus leaves both its sections and its open calendar.
6. **Escape in the toolbar popover (Q1).** If the picker's Escape reaches `Popover`, the toolbar's `onClose` ignores a `defaultPrevented` Escape, as `Modal.handleClose` does.
7. **Guards (D5).** One per package, with empty allowlists and stories excluded.

## Scope

### In scope
`DateTimeField`; the `usePickerDraft` extraction; the `DateField` prop additions; the `DynamicRecordField` and `AdvancedFilterBuilder` swaps; the serialize check; filter-host blocking; the core filter value rule; the two guards; the ACR rows; a troubleshooting entry; a release note.

### Out of scope
Time-only inputs, locale formats, the mobile picker and timezone semantics (all per the issue). Bulk edit keeps its first focus on the "Set" checkbox (Q3). A datetime "between" doesn't default its end time (Q5).

## Surface

### `packages/core/src/ui/use-picker-draft.util.ts` (new)

```ts
export function usePickerDraft<T>(
  value: string,
  toDate: (value: string) => T | null,
  toValue: (date: T | null) => string,
  onChange: (value: string) => void,
  invalidDate: T
): { draft: T | null; handleChange: (date: T | null) => void; /* fieldRef, syncPartial */ };
```

This is a straight lift of `DateField.tsx:69-84` plus `handleChange`. An outside `value` replaces the draft unless `toValue(draft) === value`. `onChange` fires only when `toValue(date) !== value`.

The hook also returns the picker's `fieldRef` and a `syncPartial()` (added in slice 2). MUI keeps an empty field's value `null` while it's only partly typed, so after each key-up and on leaving, `syncPartial` reads the sections: some filled with no date reports `INVALID_DATE`, and all cleared again reports `""`. A non-empty value the field couldn't read also shows empty; passing through it reports nothing, so the stored value is kept (code review). Generic over the date type, since `DateField` uses `Date` and `DateTimeField` uses Day.js (code review).

### Shared field props (`packages/core/src/ui/DateField.tsx`, edited)

```ts
type PickerFieldName =
  | { label: string; "aria-label"?: never }
  | { label?: never; "aria-label": string };

interface PickerFieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  /** Fires only when focus leaves the sections and the open calendar. */
  onBlur?: React.FocusEventHandler;
  required?: boolean; disabled?: boolean; error?: boolean;
  helperText?: React.ReactNode; fullWidth?: boolean; size?: "small" | "medium";
  /** The picker's hidden input; focusing it puts the caret in the first section. */
  inputRef?: React.Ref<HTMLInputElement>;
  [key: `data-${string}`]: string;
}

export type DateFieldProps = PickerFieldBaseProps & PickerFieldName & {
  minDate?: string; maxDate?: string; referenceDate?: string; // YYYY-MM-DD
};
```

- `aria-label` names the section group, with no visible label.
- `error` puts `aria-invalid="true"` on the group, as #1350 already does.
- `disabled` renders the picker disabled, and its calendar button can't open the calendar.
- `INVALID_DATE` stays exported from here.

### `packages/core/src/ui/DateTimeField.tsx` (new, exported from `ui/index.ts`)

```ts
export type DateTimeFieldProps = PickerFieldBaseProps & PickerFieldName & {
  /** Where an empty field's calendar opens: YYYY-MM-DDTHH:mm or YYYY-MM-DD; now otherwise. */
  referenceDate?: string;
};
export const DateTimeField: React.FC<DateTimeFieldProps>;
```

- Built on `DesktopDateTimePicker` with `format="DD MMM YYYY HH:mm [UTC]"`, `ampm={false}` and `timezone="UTC"`, under a per-field `LocalizationProvider` with `AdapterDayjsUtc` (`ui/utc-date-adapter.util.ts`): MUI's Day.js adapter, whose UTC mode changes dates through UTC setters, with a `parse` that reads typed input in UTC. Code review found the date-fns adapter (and `TZDate`) build on the browser's local clock, so a UTC time inside a local daylight-saving gap shifted an hour. Day.js's plugins register on first use, not at load (core's `sideEffects` guard).
- **Value grammar.** `""`, `INVALID_DATE`, or `YYYY-MM-DDTHH:mm`.
- **Read grammar.** It also reads `YYYY-MM-DD[T ]HH:mm(:ss(.s+)?)?(Z|±HH|±HHMM|±HH:MM)?`. A value without an offset is UTC; one with an offset displays its instant in UTC.
- **Emit.** On an edit, the UTC `YYYY-MM-DDTHH:mm`. A partial or impossible input emits `INVALID_DATE` and keeps the typed sections. Clearing emits `""`.

### `apps/web/src/components/DynamicRecordField.component.tsx` (edited)

- The `date` case renders `<DateField label={column.label} …/>` and the `datetime` case renders `<DateTimeField …/>`.
- Both keep `value={String(value ?? "")}`, `onChange={(v) => onChange(column.normalizedKey, v)}`, `onBlur={blurUnlessDialogControl(() => onBlur?.())}`, `disabled`, `inputRef`, `required={column.required}`, `error={showError}`, `helperText={errorText}`, `size="small"` and `fullWidth`.
- `inputRef` keeps its `React.Ref<HTMLInputElement>` type, since the picker's hidden input forwards focus to the first section (found in slice 1).

### `apps/web/src/utils/record-field-serialization.util.ts` (edited)

`serializeRecordFields` splits `date`/`datetime` out of the string group:
- `""` → `null`, unchanged.
- `INVALID_DATE` → `errors[key] = "Enter a date"` (date) or `"Enter a date and time"` (datetime), with nothing set in `data`.
- Any other string passes through unchanged, so an untouched stored datetime resends as-is.

### Core filter value rule (`packages/core/src/contracts/filter.contract.ts`, edited)

```ts
/** null when the value fits; a message otherwise, "" and null included. */
export function filterDateValueError(
  colType: ColumnDataType, value: FilterCondition["value"], operator?: FilterOperator
): string | null;
```

- Both types accept a real date with an optional `[T ]HH:mm(:ss(.s+)?)?(Z|±HH(:?MM)?)?`: no stricter than the Postgres cast the query layer runs, which drops a time on a `date` column (code review: a saved view's `2025-01-01T00:00:00Z` would otherwise stop saving).
- An array is checked element by element, and so is a `between` value written as one `"lo,hi"` string, split as `parseBetweenValue` splits it. Other types return `null`.
- An empty, null or non-string value, or a `between` with fewer than two ends, is refused: it reached the query layer as `''` and failed the cast with a 500 (smoke). Years 0000–0099 are real years, as Postgres reads them; the check doesn't go through `Date.UTC`, which maps them to 19xx (smoke). A list under any operator but `between` is refused: the query layer would cast `"lo,hi"` as one date (adversarial).
- `validateOperatorTypeCompat` calls it for every leaf whose operator needs a value, pushing `Value for field "<field>" is not a valid date` (or `… date and time`).
- This reaches `ENTITY_RECORD_INVALID_FILTER` (400) through `parseFilterPayload`, and curated-view save through `curated-view.service.ts:125`.

### `AdvancedFilterBuilder` (edited) and `advanced-filter-builder.util.ts`

- The four date/datetime spots render `DateField`/`DateTimeField` with `aria-label` "Value", "Minimum" or "Maximum" and `size="small"`. The between-range layout and the `[min, max]` storage are unchanged.
- A new prop `showErrors?: boolean`. A condition whose value holds `INVALID_DATE` shows "Enter a date" (or "Enter a date and time") after its field blurs (local touched state) or once `showErrors` is true. An empty one shows it only once `showErrors` is true, so picking a date column doesn't flash an error (smoke). Changing the operator to one that takes a different shape of value (one, a range, a list: `valueShape`) resets the value to what the new field shows (`emptyValueFor`), so a between's two dates aren't kept under `>` (adversarial).
- New util: `export function hasInvalidFilterValues(expr: FilterExpression, columns: Pick<ResolvedColumn, "normalizedKey" | "type">[]): boolean`. It is true when a leaf on a `date` or `datetime` column whose operator needs a value, or one of its between elements, is incomplete: `INVALID_DATE`, `""` or missing (`isIncompleteDate`; empty added in smoke). A list under an operator that takes one date, or a between without two ends (an array, or a `"lo,hi"` string), counts too (adversarial). On any other column "invalid" or "" is ordinary text (code review).

### Filter hosts

- **`CuratedViewEditorDialog`.** `handleSubmit` in builder mode checks `hasInvalidFilterValues(filter)` first. If it holds, it sets `showFilterErrors`, runs `requestAnimationFrame(focusFirstInvalidField)` and returns without a request. `CuratedViewEditorUI` passes `showErrors` through.
- **`PaginationToolbar`.** The builder still receives every change. The applied expression behind the query params (`:557`) and `persist` update only when `!hasInvalidFilterValues(expr)`, so an invalid edit keeps the last applied filter. Its advanced-filter chips name the applied expression (a new `appliedAdvancedFilters` prop, defaulting to `advancedFilters`), not the builder's draft (adversarial). The filter `Popover` (`:967`) and the advanced-filter popover ignore `onClose(event, "escapeKeyDown")` when `event.defaultPrevented`.

### Guards (new)

- `apps/web/src/__tests__/native-date-input.guard.test.ts` and `packages/core/src/__tests__/native-date-input.guard.test.ts`.
- They scan source files (excluding `__tests__`, `*.test.*` and `*.stories.*`) for `type=["'{]*(date|datetime-local|time|month|week)["'}]` and `type:\s*["'](datetime-local|time|month|week)["']`.
- `ALLOWED` is empty. Bare `type: "date"` isn't matched, since it is column-type metadata across web.

### Docs

- **`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`.** Rows 2.1.1, 3.3.1, 3.3.2 and 4.1.2 describe date and date-time fields across records and filters, and the evaluated-build entry gains them.
- **`packages/core/src/content/troubleshooting.util.ts`.** One entry. Symptom: "A date field says Enter a date". Cause: the date is incomplete or doesn't exist. Fix: finish the day, month and year, or pick from the calendar.
- **`release-notes/unreleased/1398-core-date-picker.md`.** `kind: update`: dates and times in records and filters are typed or picked from a calendar the same way everywhere, and an existing date-time now shows when you edit a record.

## Migration

## Seed

None. No schema change.

## TDD test plan

Run `npm run test:unit` from `packages/core` and `apps/web` (and `apps/api` for its filter test), scoped with `-- --testPathPattern`.

### Core
- `__tests__/ui/use-picker-draft.util.test.ts` (5): outside value replaces the draft; own report doesn't; invalid keeps the draft; no `onChange` on an equal value; clear emits `""`.
- `__tests__/ui/DateTimeField.test.tsx` (11):
  - sections render with axe;
  - typing emits `YYYY-MM-DDTHH:mm`;
  - a partial entry emits `INVALID_DATE` and keeps its sections;
  - a calendar pick plus time emits, with axe on the open picker;
  - `referenceDate` opens the calendar there;
  - clear emits `""`;
  - an offset value displays as UTC and emits nothing;
  - an outside value replaces the draft;
  - `error` sets `aria-invalid`, with axe;
  - `disabled` can't open the calendar;
  - `inputRef` resolves to the first section.
- `__tests__/ui/DateField.test.tsx` (+5): `aria-label` names the group; `inputRef` focuses the day section; `onBlur` doesn't fire moving between sections or into the calendar but fires on leaving; `disabled` can't open the calendar.
- `__tests__/contracts/filter.contract.test.ts` (+6): a real date and datetime pass; `"invalid"` is refused for each type; `2025-02-30` is refused; a between array with one bad end is refused; `""` and `null` are untouched.
- `__tests__/native-date-input.guard.test.ts` (2): no native date inputs in core; the pattern catches a planted sample.

### Web
- `DynamicRecordField.test.tsx` (rewrite :83-105, +4): date and datetime render the pickers; the required marker; the error and helper with `aria-invalid` on the group; `inputRef` focus; axe with an open calendar.
- `record-field-serialization.test.ts` (+4): `INVALID_DATE` gives each message; `""` gives `null`; a stored offset datetime passes unchanged.
- `CreateEntityRecordDialog` / `EditEntityRecordDialog` tests (+2 each): an invalid date blocks submit and focuses its first section; Escape in an open calendar keeps the dialog open.
- `BulkEditRecordsDialog.test.tsx` (+1): an invalid date blocks submit.
- `AdvancedFilterBuilder.component.test.tsx` (rewrite :360-376 and :438-466, +5): pickers in the four spots with their names; a between edit stores `[min, max]`; an invalid value shows the error after blur and under `showErrors`; datetime single value; axe with an open calendar.
- `advanced-filter-builder.util.test.ts` (+3): `hasInvalidFilterValues` on a leaf, a between element and a nested group.
- `CuratedViewEditorDialog.test.tsx` (+2): an invalid filter date blocks Save, shows the error and sends no request; a valid one saves the same body as before.
- `PaginationToolbar` test (+2): an invalid edit leaves the query params on the last applied filter; Escape in an open calendar leaves the popover open.
- `native-date-input.guard.test.ts` (2).

### API
- `filter-sql.util` unit test (+2): `parseFilterPayload` refuses `"invalid"` on a date column with its message; a valid datetime still builds.

**Totals ≈ 70 cases** (about 29 core, 35 web, 2 API, plus the rewrites).

## Acceptance criteria

- [ ] Every date and date-time input in web shows "01 Feb 2025" and "14:30", has a calendar, and is entered by keyboard or pointer.
- [ ] There are no native date or datetime inputs in `apps/web/src` or `packages/core/src`, and either guard fails on a new one.
- [ ] Escape in an open calendar closes only the calendar: in the record dialogs, the view dialog and the toolbar popover.
- [ ] For the same dates, saved records and applied filters send the same requests as before. An untouched stored datetime resends unchanged.
- [ ] An incomplete or impossible date shows "Enter a date" or "Enter a date and time" after blur or submit. It blocks record submit and view Save, and `focusFirstInvalidField` focuses it. The toolbar keeps its last applied filter.
- [ ] A cleared optional field sends `null`, as today. A disabled field can't open its calendar.
- [ ] The API answers a non-ISO date/datetime filter value with 400 `ENTITY_RECORD_INVALID_FILTER`, not 500.
- [ ] The record dialogs and filter builder pass their dialog-contract and axe checks, with a calendar open too.
- [ ] An existing datetime shows in the edit dialog.

## Risks & rollback

- **Bundle budget.** `DynamicRecordField` may pull MUI X into the main chunk. It is detected by `lint:web-bundle` in slice 1. Mitigation: lazy-load the two fields behind `React.lazy` in `DynamicRecordField`, as the builder is.
- **Stored views with malformed date values** now 400 at read time, where they used to fail inside Postgres. That is fail-closed and the same outcome with a clearer error. A user fixes the filter in the view dialog.
- **Sections and `inputRef`.** MUI X re-renders sections, so the ref may go stale. Tests pin the focus behaviour.
- **Rollback.** Revert the PR. There is no data or contract migration.

## Files touched

- **Core, new:** `ui/use-picker-draft.util.ts`, `ui/DateTimeField.tsx`, `stories/DateTimeField.stories.tsx`, `__tests__/ui/DateTimeField.test.tsx`, `__tests__/ui/use-picker-draft.util.test.ts`, `__tests__/native-date-input.guard.test.ts`.
- **Core, edit:** `ui/DateField.tsx`, `ui/index.ts`, `contracts/filter.contract.ts`, `content/troubleshooting.util.ts`, plus their tests and `stories/DateField.stories.tsx` (an aria-label story).
- **Web, edit:** `components/DynamicRecordField.component.tsx`, `components/AdvancedFilterBuilder.component.tsx`, `components/CuratedViewEditorDialog.component.tsx`, `components/PaginationToolbar.component.tsx`, `utils/record-field-serialization.util.ts`, `utils/advanced-filter-builder.util.ts`, their tests, and the builder and record-field stories.
- **Web, new:** `__tests__/native-date-input.guard.test.ts`.
- **API, edit:** the filter-sql unit test only. The rule lives in core.
- **Docs:** `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, `release-notes/unreleased/1398-core-date-picker.md`.

## Next step

`/plan 1398` writes `docs/CORE_DATE_PICKER_EVERYWHERE.plan.md` as about six TDD slices on this branch:
1. `usePickerDraft` and the `DateField` props (focus, aria-label, blur), with a bundle check.
2. `DateTimeField` and its story, for Storybook sign-off.
3. The core filter value rule and the API test.
4. The record fields and the serialize check.
5. The filter builder and host blocking.
6. The guards, the ACR, troubleshooting and the release note.

## Amendment — bulk edit warning (adversarial)

The adversarial walk found that a bulk edit with a ticked field left empty cleared that field on every selected record without a word. On review, every bulk edit warns:

- `BulkEditRecordsDialog` shows a standing warning (`Alert severity="warning" role="status"`): "Updating replaces the ticked fields on all N records. This can't be undone." ("the record" for one).
- A ticked, non-required field whose value is empty adds "<Fields> is/are empty, so it/they will be cleared on all N records." A required one is refused by validation instead, so it's left out.
- `bulkEditWarning(chosen, values, count)` builds both lines; the FAQ's bulk-action answer and this PR's release note say the same.
