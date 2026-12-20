# Editing a record keeps a stored value its column can't read — Condensed design (#1408)

**Issue:** [EnterpriseBT/portal-ai#1408](https://github.com/EnterpriseBT/portal-ai/issues/1408) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A record can hold a raw value its typed column can't cast (`"invalid"` in a date column). It's kept in `data`, comes back as `null` in `normalizedData`, and the record is flagged Invalid. The Edit dialog starts from `normalizedData` and on Save sends **every** column, so the untouched field goes out as `null`. The API merges that `null` into the raw `data`, which erases the source value, and revalidation then clears the flag. The fix is in web only: the dialog sends only the fields the user changed. No API or contract change.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Form seed | `apps/web/src/components/EditEntityRecordDialog.component.tsx:51` | `initializeRecordFields(columns, normalizedData)`; an unreadable value is already `null`, so it seeds `""` |
| Submit | `EditEntityRecordDialog.component.tsx:84–111` | serializes every column; the change check compares against `normalizedData` only to decide whether to send at all, then sends the whole `serializedData` |
| Serializer | `apps/web/src/utils/record-field-serialization.util.ts:39` | `""` → `null` for every non-boolean type |
| PATCH merge | `apps/api/src/services/record-write.service.ts:87` (`mergePatch`) | each `normalizedData` key overwrites the raw `data` key it maps to; an absent key keeps the stored raw value |
| Bulk edit | `apps/web/src/components/BulkEditRecordsDialog.component.tsx:148–158` | sends only the ticked fields; **not affected** |
| Caller | `apps/web/src/views/EntityRecordDetail.view.tsx:428` | passes `record.normalizedData` |

## Decision — what Save sends

- **A. Send only the fields the user changed.** Compare each field's serialized value with the serialized value of its **initial form value**, and patch only the ones that differ. An untouched field is absent from the patch, so `mergePatch` keeps its raw value and revalidation keeps the error. This fixes every typed column (dates, numbers, JSON, geometry, …), not just dates.
- **B. Seed the dialog with the raw value** where the normalized one is `null` and the field has a validation error, so core's date fields (#1398) keep it. It needs the raw `data`, the normalizedKey → sourceField mapping and `validationErrors` threaded into the dialog. It only covers types whose fields pass an unreadable value through, and it still sends every field.

**Decision: A.** It is the PATCH's own contract (a partial update), it covers every type, and it needs no new props. Comparing against the serialized initial values rather than `normalizedData` also avoids false "changed" results from formatting that round-trips differently (a number shown as `"1"` that serializes back to `1`). When nothing differs, the dialog closes without a request, as it does today.

## Plan — one slice

**Files**
- Edit: `apps/web/src/components/EditEntityRecordDialog.component.tsx`: hold the initial values (the `useState` initializer's result) and, on submit, serialize them once as the baseline; build the patch from the keys whose `JSON.stringify` differs from the baseline; close without `onSubmit` when it's empty; send `onSubmit({ normalizedData: changed })`.
- Add: `release-notes/unreleased/1408-edit-record-keeps-unreadable-values.md`, `kind: fix` ("Editing one field of a record no longer erases another field's stored value that couldn't be read as its type.").

**Tests** (`npm run test:unit -- --testPathPattern=EditEntityRecordDialog` in `apps/web`, then `type-check`, `lint`)
- Edit: `apps/web/src/__tests__/EditEntityRecordDialog.test.tsx`:
  - a record whose `due` (date) and `amount` (number) are `null` in `normalizedData`; change `notes` only → `onSubmit` receives `{ normalizedData: { notes: "…" } }`, with no `due` or `amount` key;
  - change one field → only that key is sent;
  - clear a field that had a value → that key is sent as `null`;
  - no change → `onSubmit` isn't called and `onClose` is.
- Existing assertions that expect the full `normalizedData` object are updated to the changed keys only.

## Smoke (manual, against your dev stack)

1. As a user with write on an entity that has a `date` and a `datetime` column, create a record through the API with `{"normalizedData":{"name":"x","due":"invalid","seen_at":"2025-13-01T00:00"}}` (or import a file with such cells). The record shows **Invalid**, with errors for `due` and `seen_at`.
2. Open the record → **Edit**, change only `notes`, **Save**. In DevTools → Network, the PATCH body is `{"normalizedData":{"notes":"…"}}`, with no `due` or `seen_at` key.
3. The record still shows **Invalid** with both validation errors, and `GET` on it shows `data.due = "invalid"` and `data.seen_at = "2025-13-01T00:00"`.
4. Edit again, enter a real date for `due` and **Save** → only `due` is sent, its error is gone, and the `seen_at` error remains.
5. Edit a valid record, change nothing, **Save** → the dialog closes and no PATCH is sent.
6. Edit a valid record and clear an optional number field → the PATCH carries that key as `null`, and the field reads empty afterwards.

## Out of scope

- Telling the user in the dialog that a field holds an unreadable stored value (option B's message). The value is now kept and the record's validation errors already say what's wrong; a hint needs the raw value and mapping threaded in, which is a separate UI change.
- Clearing an unreadable value on purpose: the field shows empty, so "clear it" isn't expressible; entering a valid value replaces it.
- API changes: `mergePatch` already treats an absent key as "keep".
