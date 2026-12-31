# Key follows label — Spec

**Issue:** [EnterpriseBT/portal-ai#1481](https://github.com/EnterpriseBT/portal-ai/issues/1481) · Feature · full · **Discovery:** `docs/KEY_FOLLOWS_LABEL.discovery.md`

This spec pins three things:
- the label-to-key derivation in core (`labelToKey`);
- the web hook that makes a key follow its label until the user edits it (`useLabelKey`);
- the changes in each of the nine forms the discovery audit marked "to fix", plus the CI guard and the CLAUDE.md rule that keep later forms in line.

Nothing changes on the API or in the database.

## Key decisions (flag for review)

These are the discovery decisions, confirmed by the user on 2026-12-30.

The user also confirmed this spec as drafted on 2026-12-30, including:
- the smaller hook shape in decision 3: it tracks only whether the key is following (`following`, `keyForLabel`, `keyEdited`), and each form keeps its own label and key state;
- the release-note wording in Files touched.

1. **One derivation, `labelToKey`, in `packages/core/src/utils/key.util.ts`.**
   - It transliterates accents, then applies the plan rules: `f_` before a leading digit, clip to 58, trim trailing `_`.
   - It returns `""` when nothing usable remains.
   - `sourceFieldToNormalizedKey` doesn't change by a byte, so replayed spreadsheet plans keep their keys.
2. **One behaviour, the `useLabelKey` hook.**
   - It follows on every label change, including one made in code (period-set presets), and stops when the user edits the key.
   - Clearing the key makes it follow again at the next label change.
   - Reopening the form starts fresh, and edit mode never derives.
3. **The hook lives in each form's `…UI` component.** The following flag is local interaction state, and the UI component sends the derived key through its existing key setter. No container gains state. Stories therefore show the full behaviour, and product can sign it off before any container changes (D6).
4. **Per-object differences are a `derive` function and nothing else.**
   - Period sets use `labelToKey` plus `_set` on a reserved key.
   - Views use `labelToKey` plus `_view` on a reserved key.
   - Field mappings follow the Source Field input.
   - Bindings follow the draft name through `sourceFieldToNormalizedKey`; "following" means "no override".
   - Units have no wrapper.
5. **The label comes first and takes the first focus in every form.** UnitDialog's order becomes Name, Key, Suffix.
6. **The guard `label-key-form.guard.test.ts` enforces three rules.** K1: a form with a key field calls `useLabelKey`. K2: the label field comes before the key field. K3: no web source has its own label-to-key function. Every exemption gives a reason.
7. **The conflict criterion for forms 1 and 2 depends on [#1484](https://github.com/EnterpriseBT/portal-ai/issues/1484).** Creating an entity or column definition with a taken key returns a 500 today. A 409 still shows in the banner, not on the field. Neither form gets a field-level ownership pre-check.
8. **#1481 lands after #1480.** At rebase, #1480's sheet keys switch from `sourceFieldToNormalizedKey` to `labelToKey`.

## Scope

### In scope

1. `labelToKey`, `KEY_PATTERN` and `suffixReservedKey` in core.
2. `useLabelKey`, its pure reducer `nextFollowing`, and the shared helper text.
3. Forms 1–9 from the audit adopt the hook, with the label first. The three old derivations are deleted: `slugify`, the web copy of `toSnakeCase`, and `keyFromName`.
4. `CreateConnectorEntityDialog` is split into a `…UI` component and its container, so it can have a story.
5. ApiEndpointForm's `validateEndpoint` checks `KEY_PATTERN`.
6. ReviewStep treats a synthetic binding's following key as "no override".
7. Stories for all nine forms.
8. The guard, the apps/web/CLAUDE.md rule, and the release note.
9. After #1480 merges, its sheet keys switch to `labelToKey`.

### Out of scope

- The key format, the key length, and whether a key can change after creation.
- The API, agent-tool contracts and existing keys.
- The 500 on a taken entity or column-definition key (#1484).
- Mapping a 409 onto the Key field.
- `CuratedViewKeySchema` itself.
- `KeyValueTable`.
- Sheet-key uniqueness (#1480).

## Surface

### `packages/core/src/utils/key.util.ts` (new; exported from `packages/core/src/utils/index.ts`)

```ts
/** The key rule every platform key follows (the inline literals in contracts are unchanged). */
export const KEY_PATTERN: RegExp; // /^[a-z][a-z0-9_]*$/

/** A label (or name) → a key that satisfies KEY_PATTERN and KEY_MAX_LENGTH, or "" when none can be made. */
export function labelToKey(text: string): string;

/** `key` unchanged, or `key + suffix` (with the base clipped so the result fits KEY_MAX_LENGTH) when `isReserved(key)`. "" stays "". */
export function suffixReservedKey(key: string, isReserved: (key: string) => boolean, suffix: string): string;
```

`labelToKey` works in two steps:
1. `text.normalize("NFKD")`, then remove `\p{M}`, lowercase, turn each run of characters outside `[a-z0-9]` into `_`, and trim `_` from both ends.
2. If that leaves nothing, return `""`. Otherwise return `sourceFieldToNormalizedKey(base)`, imported from `@portalai/spreadsheet-parsing`, which core already depends on. That call adds `f_` before a leading digit, clips to `KEY_MAX_LENGTH`, and trims a trailing `_`.

| Input | Output |
|---|---|
| `Customer Orders` | `customer_orders` |
| `2024 Sales` | `f_2024_sales` |
| `Café Sales` | `cafe_sales` |
| `  --Hello,  World!!  ` | `hello_world` |
| `Ünïcödé` | `unicode` |
| `売上` · `!!!` · `` · `   ` | `` |
| 80 × `a` | 58 × `a` |
| 57 × `a` + ` b` | 57 × `a` (the trailing `_` is trimmed after the cut) |
| `ß Straße` | `stra_e` (ß has no NFKD decomposition; accepted) |

### `apps/web/src/utils/use-label-key.util.ts` (new)

```ts
export const KEY_FOLLOWS_LABEL_HELPER = "Filled in as you type; edit to choose your own.";

export type LabelKeyEvent =
  | { type: "keyEdited"; key: string }   // "" → follow again; anything else → stop
  | { type: "reset"; locked: boolean };  // follow = !locked

export function nextFollowing(following: boolean, event: LabelKeyEvent): boolean;

export interface UseLabelKeyOptions {
  /** A change (e.g. `open` turning true, or a new edit target) resets to following. */
  resetToken: unknown;
  /** Edit mode: never derives. */
  locked?: boolean;
  /** Default `labelToKey`. */
  derive?: (label: string) => string;
}

export interface LabelKeyBinding {
  following: boolean;
  /** The key to set after a label change: `derive(label)` while following, else `undefined`. */
  keyForLabel: (label: string) => string | undefined;
  /** Record a user edit to the key field. */
  keyEdited: (key: string) => void;
}

export function useLabelKey(options: UseLabelKeyOptions): LabelKeyBinding;
```

- `following` is held in a ref, so a `keyEdited` call followed by `keyForLabel` in the same event sees the new value. It is mirrored into state for rendering.
- A form calls the hook like this:
  - On a label change: `setLabel(v); const k = binding.keyForLabel(v); if (k !== undefined) setKey(k)`.
  - On a key change: `binding.keyEdited(v); setKey(v)`.
  - While `following`, the key field's helper text is `KEY_FOLLOWS_LABEL_HELPER`. Once following stops, the form's own example hint shows, and an error always takes precedence.

### Per-form changes

Paths are under `apps/web/src`. "Reset" means the hook's `resetToken`.

| # | File | Basis → key | Reset / locked | Other changes |
|---|---|---|---|---|
| 1 | `components/CreateConnectorEntityDialog.component.tsx` | label → key | `open` | Split into `CreateConnectorEntityDialogUI` (form state, hook) and `CreateConnectorEntityDialog` (the `sdk.connectorInstances.search` wiring, mutation). The props of the existing export don't change. |
| 2 | `components/CreateColumnDefinitionDialog.component.tsx` | label → key | `open` | Label moves before Key, and `autoFocus` moves from Key to Label. |
| 3 | `components/CuratedViewEditorDialog.component.tsx` (`CuratedViewEditorUI`) | label → key | `open`; locked unless `mode === "create"` | `derive = (l) => suffixReservedKey(labelToKey(l), (k) => !CuratedViewKeySchema.safeParse(k).success, "_view")`: `_view` is added when the schema refuses the key as reserved |
| 4 | `components/UnitDialog.component.tsx` (`UnitDialogUI`) | name → key | `open`; locked when `editing` | Order becomes Name, Key, Suffix. |
| 5 | `workflows/RestApiConnector/ApiEndpointForm.component.tsx` (`ApiEndpointFormUI`) | `label` → `key`, through `onChange` | `open`; locked when `isEditing` | Label moves before Key, and autofocus moves to Label. `utils/rest-api-validation.util.ts` `validateEndpoint` adds the error "Use lowercase letters, numbers and underscores, starting with a letter" when `!KEY_PATTERN.test(key)`. |
| 6 | `modules/RegionEditor/NewEntityDialog.component.tsx` (`NewEntityDialogUI`) | label → key | `open` + `initialLabel` | `slugify`, `keyDirty` and the local `KEY_PATTERN` are removed (core's is used). The field-level ownership check (`validateKey`) stays. |
| 7 | `components/PeriodSetEditorDialog.component.tsx` (`PeriodSetEditorDialogUI`) | name → key, including `choosePreset` | `open`; locked when `editing` | `keyEdited` state is removed. `utils/period-set-form.util.ts`: `keyFromName` is replaced by `periodSetKeyFromName = (n) => suffixReservedKey(labelToKey(n), isReservedKey, "_set")`. "2024 Plan" now gives `f_2024_plan`. |
| 8 | `components/CreateFieldMappingDialog.component.tsx` | Source Field → Normalized Key | `open` | `toSnakeCase` and `normalizedKeyManuallyEdited` are removed. |
| 9 | `modules/RegionEditor/BindingEditorPopover.component.tsx` (`BindingEditorPopoverUI`), synthetic locators only | draft `sourceField` (Axis or Field name) → `normalizedKey`, with `derive = sourceFieldToNormalizedKey` | `open` + `binding.sourceLocator` | Through `onChange({ sourceField, normalizedKey })`. The "Defaults to …" hint is derived from the draft name. In `ReviewStep.component.tsx` apply, a synthetic locator's "no override" comparison uses `sourceFieldToNormalizedKey(draft.sourceField)` in place of `sourceLocatorToNormalizedKey(sourceLocator)`, so a following key persists no override. Static column bindings (no name input) are unchanged. |

Edit dialogs stay as they are: `EditConnectorEntityDialog`, `EditColumnDefinitionDialog` and `EditFieldMappingDialog`.

### `apps/web/src/__tests__/label-key-form.guard.test.ts` (new)

The guard parses each `.tsx` file returned by `guard-source.util.ts` `sourceFiles(srcDir)` with the `typescript` compiler, as `dialog-contract.guard.test.ts` does. It recognises two kinds of field label:
- A **key-field label** is a string literal whose trimmed text matches `/^(?:[A-Za-z]+ )?key$/i` ("Key", "Entity key", "Normalized Key"). It counts when it is the value of a JSX `label` attribute or an argument to a call.
- A **label-field label** is a string literal in the same positions whose text matches `/^(?:[A-Za-z]+ )?(?:label|name)$/i` or equals "Source Field".

The rules:
- **K1:** a file with a key-field label calls `useLabelKey`.
- **K2:** in such a file, the first label-field label appears before the first key-field label. This applies only when the file has a label-field label; a file whose name label is computed is listed in `EXEMPT` with that reason.
- **K3:** no `.ts`/`.tsx` file under `apps/web/src` contains `.replace(/[^a-z0-9]+/g`, except files in `EXEMPT` with a reason.

Exemptions:
- `EXEMPT: Record<path, { rules: ("K1"|"K2"|"K3")[]; reason: string }>`, seeded with:
  - `EditConnectorEntityDialog`, `EditColumnDefinitionDialog` and `EditFieldMappingDialog` ("edit form: an existing key never follows")
  - `InferredColumnsTable` ("key-only rows, no label")
  - `KeyValueTable` ("header/param rows are not platform objects")
  - each "API key" secret field the matcher finds ("a secret, not an object key")
- A stale-exemption test fails when an exempt file no longer trips the rule it is exempt from.

The file count must be over 200. `it.each` must-catch samples cover `label="Key"` with no hook, `field("key", "Entity key")` with no hook, and Key before Label. Must-ignore samples cover a hook-using form and a `label="Name"`-only form.

### `apps/web/CLAUDE.md`

The discovery's D7 bullet goes into Form & Dialog Pattern after the #801 bullet. Also add a Utility Reference row (`useLabelKey`, `labelToKey`) and a line in the Dialog & Form Test Checklist: "a label+key create form: key follows the label, stops after a key edit, follows again after clearing, resets on reopen".

### After #1480 merges

#1480's sheet-entity key builder switches its derivation call from `sourceFieldToNormalizedKey` to `labelToKey`. It keeps its own fallback for an empty result, because `labelToKey` returns `""` where the old function returned `"field"`. #1480's tests for that builder stay green, and one case is added: an accented tab name.

## Migration

None: no schema change.

## Seed

None.

## TDD test plan

Run from each package with `npm run test:unit` (never raw jest).

### Core: `packages/core/src/__tests__/utils/key.util.test.ts` (new)
1. The table above, one case per row (9).
2. A property check over ~200 generated labels (ASCII, accents, digits, punctuation, 0–120 characters): the output is `""` or matches `KEY_PATTERN` and is at most `KEY_MAX_LENGTH`.
3. Parity: for any ASCII input, `labelToKey(x)` equals `sourceFieldToNormalizedKey(x)` except where that returns `"field"`.
4. `suffixReservedKey`: not reserved → unchanged; reserved → suffixed; a reserved 58-character base is clipped to fit; `""` → `""` (4).

### Web hook: `apps/web/src/__tests__/use-label-key.util.test.ts` (new)
5. `nextFollowing`: a non-empty edit stops following; `""` follows again; reset with locked gives false, unlocked gives true (4).
6. `useLabelKey` (renderHook):
   - follows; stops after an edit; follows again after clearing, at the next label change;
   - a `resetToken` change resets; `locked` never derives; a custom `derive` is used;
   - an edit and a label change in the same act see the new flag (7).

### Web forms: render the `…UI` component, driving it through props
7. For each form 1–9 in its existing test file (or `CreateConnectorEntityDialog.test.tsx` against the new UI), four cases:
   - the label comes before the key in DOM order and has the first focus;
   - each label keystroke updates the key, with no blur;
   - after a key edit, label changes leave the key alone;
   - reopening follows again.
   Forms with an edit mode add one more: the key doesn't follow on edit. Totals ~42.
8. Per-object cases:
   - Period set: a preset fills both fields; "Fiscal Year" gives `fiscal_year_set`.
   - View: "Source ID" gives `source_id_view`.
   - Field mapping: the key follows the Source Field.
   - Binding: the key follows the Axis name and the hint follows the draft (5).
9. `period-set-form.util.test.ts`: `periodSetKeyFromName` cases replace the `keyFromName` cases (3).
10. `rest-api-validation.util.test.ts` (or its existing file): `validateEndpoint` refuses `2024_sales` and accepts `f_2024_sales` (2).
11. `ReviewStep.test.tsx`: applying a synthetic binding whose key still follows patches `normalizedKey: undefined`; an edited key patches the override (2).
12. A taken-key error still shows in the banner, and editing the key in place clears it. This is covered for UnitDialog and PeriodSet through their existing 409 tests, kept green (0 new).

### Guard: `apps/web/src/__tests__/label-key-form.guard.test.ts`
13. The tree check for K1–K3, the stale-exemption check, and five `it.each` samples (8).

**Totals ≈ 88 cases.** There is no integration-suite change, because the API is untouched.

## Acceptance criteria

- [ ] In forms 1–9 (create), each change to the label (or name, or source field) updates the key at once, with no blur.
- [ ] The key stays editable. After the user edits it, label changes leave it alone. After the user clears it, the next label change fills it again.
- [ ] Reopening a create form starts fresh, with the key following again.
- [ ] A generated key matches `^[a-z][a-z0-9_]*$` and has at most 58 characters, including for labels with punctuation, accents, a leading digit or a long text. A label with no usable characters leaves the key empty, and the required error shows.
- [ ] The same label gives the same key in every form. The exceptions are the period-set and view reserved suffixes, and binding defaults for non-ASCII names (`caf`, where the forms give `cafe`).
- [ ] Editing an existing object never changes its key.
- [ ] A taken key shows the existing conflict error, and the user can correct it in place. **For forms 1 and 2 this holds once #1484 has merged.**
- [ ] The label field comes before the key field and takes the first focus in every form.
- [ ] `label-key-form.guard.test.ts` fails a new form that shows a key field without `useLabelKey`, puts the key first, or hand-rolls a derivation.
- [ ] Product signs off stories for all nine forms in Storybook.
- [ ] A replayed spreadsheet plan derives exactly the keys it did before (`sourceFieldToNormalizedKey` is unchanged, and its tests are untouched).

## Risks & rollback

- **The binding override comparison (form 9).** If the server's commit-time `sourceField` for a pivot or cell-value binding isn't the axis or field name, a following key saved as "no override" would derive differently at commit. Slice 4 checks `resolveNormalizedKey`'s input against a committed plan before switching the comparison. If they differ, the binding keeps persisting the shown key as an override, which is today's behaviour.
- **Guard false positives** ("API key" fields, computed labels): these are calibrated in the guard's slice and recorded in `EXEMPT` with reasons. A false negative only lets a form slip past the guard; it breaks nothing.
- **Rebase onto #1480:** both tickets change `NewEntityDialog` and the import workflows. Expect a conflict, resolved by keeping #1480's label and commit changes and this ticket's hook.
- **Rollback:** the change is web-only plus one additive core util. Reverting the PR restores the per-form behaviour, and no data is touched.

## Files touched

- **New:**
  - `packages/core/src/utils/key.util.ts`
  - `packages/core/src/__tests__/utils/key.util.test.ts`
  - `apps/web/src/utils/use-label-key.util.ts`
  - `apps/web/src/__tests__/use-label-key.util.test.ts`
  - `apps/web/src/__tests__/label-key-form.guard.test.ts`
  - `apps/web/src/stories/CreateConnectorEntityDialog.component.stories.tsx`
  - `apps/web/src/stories/CreateColumnDefinitionDialog.component.stories.tsx`
  - `apps/web/src/stories/CreateFieldMappingDialog.component.stories.tsx`
  - `apps/web/src/modules/RegionEditor/stories/NewEntityDialog.stories.tsx`
  - `release-notes/unreleased/1481-key-follows-label.md` (`kind: update`). Its wording, confirmed by the user: "When you create an entity, column, view, unit, period set or field mapping, its key now fills in as you type the name, and stops once you change the key yourself."
- **Edit:**
  - `packages/core/src/utils/index.ts`
  - the nine form files above
  - `apps/web/src/utils/period-set-form.util.ts`
  - `apps/web/src/workflows/RestApiConnector/utils/rest-api-validation.util.ts`
  - `apps/web/src/modules/RegionEditor/ReviewStep.component.tsx`
  - the stories for forms 3, 4, 5, 7 and 9
  - the forms' existing tests
  - `apps/web/CLAUDE.md`
  - after #1480 merges: its sheet-key builder

## Next step

`docs/KEY_FOLLOWS_LABEL.plan.md` sequences this as six slices:
1. the core derivation;
2. the hook;
3. the UI of all nine forms with their stories, gated on product sign-off;
4. the container wiring;
5. the guard and docs;
6. the switch at rebase onto #1480.
