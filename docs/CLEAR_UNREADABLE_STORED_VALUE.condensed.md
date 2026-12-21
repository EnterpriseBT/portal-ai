# Clear a stored value its column can't read — Condensed design (#1410)

**Issue:** [EnterpriseBT/portal-ai#1410](https://github.com/EnterpriseBT/portal-ai/issues/1410) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A record can hold a raw value its typed column can't cast (`"invalid"` in a date column). Since #1408 the Edit dialog keeps that value through an unrelated edit, but the field shows empty, so the user can't tell why the record is Invalid and can't clear the value there: an empty field means "no change". The dialog learns which fields are unreadable from the record's `validationErrors`, says so under each, and offers **Clear stored value** on optional ones. Mostly `apps/web`, plus a one-constant move into `packages/core` (Decision 1) and a troubleshooting entry. No API behaviour or contract change.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Dialog form + submit diff | `apps/web/src/components/EditEntityRecordDialog.component.tsx:54–125` | seeds from `normalizedData`; sends keys whose serialized value differs from the serialized initial value (#1408) |
| Dialog caller | `apps/web/src/views/EntityRecordDetail.view.tsx:428` | passes `record.normalizedData` only; `record.validationErrors` is already on the record (shown by `EntityRecordMetadata.component.tsx:68`) |
| Field renderer | `apps/web/src/components/DynamicRecordField.component.tsx:88–293` | one control per type; `helperText` = error when touched (geometry has a fixed helper); the boolean checkbox has no helper text at all |
| Error shape | `packages/core/src/models/entity-record.model.ts:30` | `validationErrors: { field, error }[] \| null`; `field` is the `normalizedKey` |
| Where null + error arise | `apps/api/src/services/normalization.service.ts:124–147` | a failed cast → `null` + a coercion error (`utils/coercion.util.ts`: "Expected a valid date", "Invalid JSON", …, never quoting the value); a **required** field that's empty → `null` + `"Required field is missing"` (`utils/field-validation.util.ts:3`). Enum/pattern errors keep the value, so they're non-null |
| PATCH merge | `apps/api/src/services/record-write.service.ts` `mergePatch` | an explicit `null` overwrites the raw value; revalidation then drops the error |

## Decision 1 — what counts as unreadable

`null` in `normalizedData` + a `validationErrors` entry for the key is the issue's rule, but a required field that is simply empty matches it too, and calling that "couldn't be read" would be wrong. Options: match the API's literal in web (a silent cross-package string contract); show the record's own error text instead of a per-type hint (drops the issue's wording); or **single-source the literal**. **Decision:** move `"Required field is missing"` into `@portalai/core` as `RECORD_REQUIRED_FIELD_MISSING_ERROR` (`contracts/entity-record.contract.ts`), import it in `field-validation.util.ts` and in web. A field is unreadable when its normalized value is `null` and it has an error other than that one. The string sent over the wire doesn't change.

## Decision 2 — what Save sends for an unreadable field

The #1408 diff compares against the seeded value, which for an unreadable field is a stand-in (`""`, or `false` for a checkbox), so a checkbox the user ticks then unticks reads as "no change" and the value can't be set to `false`. **Decision:** the form tracks which keys the user edited (`dirty`) and which unreadable keys are marked to clear (`cleared`). An unreadable key is sent as `null` when `cleared` and still empty, as its value when `dirty` with a non-empty serialized value, and otherwise left out (the #1408 behaviour). Clear resets the field to its seed (dropping anything typed or clicked) so it shows what Save sends; editing the field afterwards takes the Clear back, and emptying it again keeps the stored value. A column with a default takes that default in place of a cleared value (the API fills an empty value from it), so the cleared hint names it. Readable keys keep the #1408 diff unchanged.

## Decision 3 — where the hint and the action render

The hint must sit in the field's `aria-describedby`, so it goes through the control's `helperText`: `DynamicRecordField` gains an optional `hint?: string`, shown when no error is showing (in place of geometry's fixed helper), and the checkbox gets a `FormHelperText` wired by id. The **Clear stored value** button is a new pure-UI file, `ClearStoredValueButton.component.tsx` (a text `GatedButton` in the error colour with an × icon, since it removes data; once pressed it reads "Keep stored value" without the icon; the field is in its accessible name: "Clear stored value of Due"). The dialog passes it as `DynamicRecordField`'s `hintAction`, which sits at the end of the hint row when there's room and wraps under the hint when there isn't, and stays there beside a field error. Because it sits in the helper text, a text or date field's description ends with the button's name; the checkbox points its description at the hint alone. Hint copy lives in `record-field-serialization.util.ts` (the inventory's home for field messages): `unreadableFieldHint(column, cleared)` → e.g. "The stored value couldn't be read as a date. Enter a date, or clear it." (required: "…Enter a date."), and once cleared "The stored value will be cleared when you save." Nouns: date, date and time, number, true or false, JSON, a JSON array, a GeoJSON geometry; fallback "this field's type".

## Plan — one slice

**Files**
- Edit `packages/core/src/contracts/entity-record.contract.ts` (export the constant); `apps/api/src/utils/field-validation.util.ts` (use it).
- Edit `apps/web/src/utils/record-field-serialization.util.ts`: `unreadableFieldKeys(columns, normalizedData, validationErrors)` → `Set<string>`, `unreadableFieldHint(column, cleared)`.
- Edit `DynamicRecordField.component.tsx` (`hint` prop; checkbox helper text). New `ClearStoredValueButton.component.tsx`.
- Edit `EditEntityRecordDialog.component.tsx`: `validationErrors?: EntityRecord["validationErrors"]` prop; `dirty`/`cleared` state; submit rule from Decision 2. Edit `EntityRecordDetail.view.tsx:428` to pass `record.validationErrors`.
- New `apps/web/src/stories/EditEntityRecordDialog.component.stories.tsx`: unreadable date, unreadable number, each before and after Clear, plus a required unreadable field — **product signs off before the wiring lands**.
- Edit `packages/core/src/content/troubleshooting.util.ts`: "A field is empty in Edit but the record says it's invalid" (cause, fix: enter a value or Clear stored value), with aliases. Add `release-notes/unreleased/1410-clear-unreadable-stored-value.md`, `kind: feature`.

**Tests** (`npm run test:unit -- --testPathPattern=<file>` per package, then `type-check`, `lint`)
- `apps/web/src/__tests__/record-field-serialization.test.ts`: unreadable = null + non-required error; a required-missing error, a non-null value or no error → not unreadable; a hint per type, required and cleared wording.
- `apps/web/src/__tests__/DynamicRecordField.test.tsx`: the hint is the field's accessible description for text, date, code and checkbox fields; an error replaces it.
- `apps/web/src/__tests__/EditEntityRecordDialog.test.tsx`: unrelated edit leaves `due` out; Clear → `{ due: null }`; Clear then Keep → left out; Clear then type → typed value; required unreadable → hint, no button, empty save blocked; tick-untick on an unreadable boolean → `false`; no hint without an error; axe clean with hints shown.
- `apps/web/src/__tests__/EntityRecordDetailView.test.tsx`: the view passes the record's errors (hint appears in the opened dialog).
- `apps/api/src/__tests__/utils/field-validation.util.test.ts`, `packages/core/src/__tests__/content/troubleshooting.util.test.ts` + `help-search.util.test.ts` stay green.

## Smoke (manual, against your dev stack)

1. As a user with write on an entity with optional `due` (date), `amount` (number), `flag` (boolean), `meta` (json) and a required `starts` (date) column, create a record via the API with `{"normalizedData":{"name":"x","due":"invalid","amount":"N/A","flag":"maybe","meta":"{bad","starts":"nope"}}`. It shows **Invalid** with five errors.
2. **Edit** → under Due, Amount, Flag and Meta a hint names the type ("…couldn't be read as a date. Enter a date, or clear it.") with a **Clear stored value** button; Starts shows "…Enter a date." and no button. Name shows no hint. With a screen reader (or DevTools → Accessibility), each hint is the field's description and the button is named.
3. Change only `name` and enter a valid Starts → **Save**. The PATCH body has `name` and `starts` only; four errors remain.
4. **Edit** → **Clear stored value** under Due: the hint reads "…will be cleared when you save" and the button reads **Keep stored value**. Press it again → the original hint returns. Clear Due and Amount → **Save** → body `{"normalizedData":{"due":null,"amount":null}}`; `GET` shows `data.due`/`data.amount` null and only Flag and Meta errors left.
5. **Edit** → tick then untick Flag, type `{}` into Meta → **Save** → body `{"flag":false,"meta":{}}`; the record is **Valid**.
6. On a valid record, **Edit** shows no hints or Clear buttons.

## Out of scope

- Quoting the stored text (needs raw `data` + the mapping; the error already says what's wrong). Bulk edit (already clears a ticked empty field). API behaviour.
- `EditForm`, the dialog's existing inline helper (pre-existing Component File Policy gap); untouched beyond the new state unless review asks.
