# Key follows label — Discovery

**Issue:** [EnterpriseBT/portal-ai#1481](https://github.com/EnterpriseBT/portal-ai/issues/1481) · Feature · full

**Why this exists.** A platform object has a readable label and a normalized key (`customer_orders`), and the user often types both. Three forms fill the key in as the label is typed. The rest make the user write the key by hand and report the format rule only as an error afterwards. The three that do derive a key each use their own function, and those functions disagree: "2024 Sales" gives `2024_sales` (which fails the key pattern), `sales` or `f_2024_sales` depending on the form. The same task should behave the same way everywhere.

This ticket adds one label-to-key derivation, one "follow the label until the key is edited" hook, and a guard test that fails CI when a label+key form doesn't use them. Every create form in scope adopts them, with the label placed first.

**PRD gate.** The PRD gate passes without changes to the issue body:
- **Actors:** any user who can create the object. The agent and API callers are out of scope because they send the key explicitly.
- **Surfaces:** the forms are listed below.
- **Bespoke paths:** N/A, since this is a form behaviour.
- **Lifecycle:** "an existing object's key never changes" covers it. Replaying spreadsheet imports is handled by Decision 1.
- **States:** an empty label and a key that is already taken are both in the acceptance criteria.

## The current shape

### Audit: every form where the user enters a label and a key

The table covers `apps/web/src` and `packages/core/src/ui`. Paths are relative to `apps/web/src` unless they start with `packages/`.

| # | Form | Object | Field order | Key follows label today | Verdict |
|---|---|---|---|---|---|
| 1 | `components/CreateConnectorEntityDialog.component.tsx:69` | Entity | Label :163, Key :176 | No (`handleChange` :101) | **To fix.** It has no `…UI` split because it calls `sdk.connectorInstances.search` (:85), so it needs one for a story. |
| 2 | `components/CreateColumnDefinitionDialog.component.tsx:104` | Column definition | **Key :263 (autofocused), then Label :276** | No | **To fix**, including the field order and the autofocus. |
| 3 | `components/CuratedViewEditorDialog.component.tsx:109` (`CuratedViewEditorUI`, create mode) | View | Label :200, Key :214 | No (`onKeyChange={setKeyValue}` :554, state in container :339) | **To fix** |
| 4 | `components/UnitDialog.component.tsx:49` (`UnitDialogUI`, create) | Unit | Name :141, Suffix :146, Key :151 | No | **To fix.** Move Key up so it directly follows Name. |
| 5 | `workflows/RestApiConnector/ApiEndpointForm.component.tsx:150` (`ApiEndpointFormUI`) | Entity, through an endpoint | **Key :242 (autofocused :180), then Label :243** | No (`onChange` :762) | **To fix**, including the field order and the autofocus. `validateEndpoint` (`rest-api-validation.util.ts:587`) has no pattern check. |
| 6 | `modules/RegionEditor/NewEntityDialog.component.tsx:79` (`NewEntityDialogUI`) | Entity | Label :201, Key :217 | Yes (`slugify` :43, `keyDirty` :89) | **To fix (migrate).** `slugify` keeps a leading digit. #1480 touches this file. |
| 7 | `components/PeriodSetEditorDialog.component.tsx:108` (create) | Period set | Name :294, Key :306 | Yes (`keyFromName` :158/:177, `keyEdited` :125) | **To fix (migrate).** Keep the reserved-key suffix. Presets set the name programmatically (:177). |
| 8 | `components/CreateFieldMappingDialog.component.tsx:108` | Field mapping | Source field :256, Key :271 | Yes, from the source field (`toSnakeCase` :71, `normalizedKeyManuallyEdited` :146) | **To fix (migrate).** It keeps the source field as its basis. `toSnakeCase` doesn't clip and keeps a leading digit. |
| 9 | `modules/RegionEditor/BindingEditorPopover.component.tsx:177` (synthetic locators) | Binding / field mapping | Name :277, Key :345 | No. The key is pre-filled when the popover opens (`ReviewStep.component.tsx:340`), and the "Defaults to …" hint uses the *saved* name (`ReviewStep.component.tsx:244–260`). | **To fix.** The default follows the *draft* name live, using the plan derivation (Decision 1). |
| — | `EditConnectorEntityDialog` (:100) | Entity | Label only | — | **Exempt:** it has no key field. |
| — | `EditColumnDefinitionDialog` (:358) | Column definition | Key is `disabled` | — | **Exempt:** the key is immutable after creation (`COLUMN_DEFINITION_KEY_IMMUTABLE`). |
| — | `EditFieldMappingDialog` (:335) | Field mapping | Key is editable and has no basis field | — | **Exempt:** this is an edit form, and an existing key never follows. |
| — | `CuratedViewEditorUI` (edit mode), `UnitDialogUI` (edit, `disabled`), `PeriodSetEditorDialogUI` (edit, shows text :302) | — | — | — | **Compliant:** the key is fixed on edit. |
| — | `workflows/RestApiConnector/InferredColumnsTable.component.tsx:121` | Inferred column | Key only, one per row | — | **Exempt:** the user types no label to derive from. |
| — | `components/KeyValueTable.component.tsx` | Header / query-param rows | — | — | **Exempt:** these rows aren't a platform object (out of scope in the PRD). |
| — | Toolpacks, stations, entity groups, org/portal/pin renames | — | Name only | — | **N/A:** there is no key field. A custom pack's slug is its name (`apps/api/src/routes/toolpacks.router.ts:76`). |

No computed-field, metric, role, group or saved-filter form with a key exists today. The guard (Decision 5) catches one added later.

### The four derivations

| Function | Where | Leading digit | Clip | Empty input | Accents | Reserved |
|---|---|---|---|---|---|---|
| `slugify` | `NewEntityDialog.component.tsx:43` | kept (invalid) | 58 | `""` | → `_` | — |
| `toSnakeCase` | `CreateFieldMappingDialog.component.tsx:71` | kept (invalid) | none | `""` | → `_` | — |
| `keyFromName` | `utils/period-set-form.util.ts:232` | dropped | literal 58 (can leave a trailing `_`) | `""` | → `_` | adds `_set` for `RESERVED_PERIOD_SET_KEYS` (`packages/core/src/models/period-set.model.ts:20`) |
| `sourceFieldToNormalizedKey` | `packages/spreadsheet-parsing/src/plan/normalized-key.ts:42` | prefixed `f_` | 58 (`DERIVED_KEY_MAX_LENGTH`, pinned to core), trailing `_` trimmed after the cut | `"field"` | → `_` | — |

`sourceFieldToNormalizedKey` is part of the **plan contract**, not just a form default. `resolveNormalizedKey` (`apps/api/src/services/field-mappings/reconcile.ts:99`) derives the key again at every commit for any binding without a `normalizedKey` override. `normalizedKey` is one of `VALIDATION_RULE_FIELDS`. Changing this function's output therefore changes the keys of existing imports on their next commit.

Dependency direction: `@portalai/core` depends on `@portalai/spreadsheet-parsing` (`packages/core/package.json:143`), not the other way round. Web reaches the parser only through `@portalai/core/contracts` (`packages/core/src/contracts/spreadsheet-parsing.contract.ts:168`).

### Key rules and conflicts

- `KEY_MAX_LENGTH = 58` and `keyField()` are in `packages/core/src/contracts/text-limits.contract.ts:20,59`.
- The pattern `^[a-z][a-z0-9_]*$` is written inline in each contract and model, for example `units.contract.ts:27`. No shared constant exports it.
- The curated-view key (`CuratedViewKeySchema`, `curated-view.contract.ts:130`) is only `max(63)` plus `RESERVED_VIEW_KEYS`, which includes `source_id`.
- How a taken key is reported today:
  - Units, period sets, views and field mappings return 409 codes, and the forms show them in the `FormAlert` banner. None of these forms puts the error on the Key field.
  - NewEntityDialog alone checks ownership on the field before submitting (`validateKey`, :151).
  - **A gap:** creating a column definition or an entity with a taken key hits the `*_org_key_unique` index (`column-definitions.table.ts:70`, `connector-entities.table.ts:33`) and comes back as a 500 `*_CREATE_FAILED` (`column-definition.router.ts:501`).

### Precedents

- Hooks live in `apps/web/src/utils/use-*.util.ts`, and `use-dialog-autofocus.util.ts` is listed in apps/web/CLAUDE.md's Utility Reference. `packages/core/src/utils` has no string or key util yet.
- Guard tests live in `apps/web/src/__tests__/*.guard.test.ts`.
  - They share `guard-source.util.ts` (`sourceFiles`, `blankLiterals`).
  - `dialog-contract.guard.test.ts` parses JSX with the `typescript` compiler, with rules R1–R7 and an `EXEMPT` record that needs a reason per entry.
  - `native-date-input.guard.test.ts` is the regex model, with `it.each` must-catch and must-ignore samples.
- Web stories live in `apps/web/src/stories/*.stories.tsx`.
  - Forms 3, 4 and 7 already have stories, and so do 5 (`workflows/RestApiConnector/stories/ApiEndpointForm.stories.tsx`) and 9 (`modules/RegionEditor/stories/BindingEditorPopover.stories.tsx`).
  - Forms 1, 2, 6 and 8 have none.
- apps/web/CLAUDE.md "Form & Dialog Pattern" covers lines 5–53. The #801 limits bullet is at line 34, and the Dialog & Form Test Checklist is at lines 262–281.

## The design space

### Decision 1: the derivation, where it lives and what its rules are

- **A. Change `sourceFieldToNormalizedKey` and use it everywhere.** There is literally one function. But any rule change (for example, accents) rewrites the derived keys of existing imports on their next commit.
- **B. Write `labelToKey` in core, defined as "transliterate, then apply the plan rules", with a form-friendly empty result.** It lives in `packages/core/src/utils/key.util.ts` and calls `sourceFieldToNormalizedKey` internally, so the character rules, the `f_` prefix and the clip exist only once. `sourceFieldToNormalizedKey` itself stays byte-for-byte frozen.
- **C. Write a new function in core with its own rules, plus a parity test against the parser.** That leaves two copies to keep in step.

| | A | B | C |
|---|---|---|---|
| Replayed plans keep their keys | Only if no rule improves | Yes (parser untouched) | Yes |
| Copies of the character rules | 1 | 1 | 2 + parity test |
| "Café Sales" → | `caf_sales` | `cafe_sales` | `cafe_sales` |
| Same label → same key across forms | Yes | Yes, except a binding default on a non-ASCII header | Same as B |

**Decided: B.** The rules of `labelToKey(text)` are:
1. NFKD-normalise and strip combining marks, so "Café" becomes `cafe`.
2. Lowercase, then turn each run of characters outside `[a-z0-9]` into a single `_`, then trim `_` from both ends.
3. **Empty result:** return `""`, not `"field"`, so the form's required check fires instead of the form making up a key. A label like "売上" or "!!!" therefore gives no key.
4. **Leading digit:** prefix `f_`, so "2024 Sales" becomes `f_2024_sales`. This matches the plan derivation, and "2024 Sales" and "2025 Sales" stay distinct.
5. Clip to `KEY_MAX_LENGTH` (58) and trim any trailing `_`.

The function applies **no reserved-key rules**; per-object rules go in a wrapper (Decision 3). Core already depends on the parser, so web gets this without a new dependency edge.

### Decision 2: the shared "follow until edited" behaviour, as a hook or a component

- **A. A hook, `useLabelKey`, in `apps/web/src/utils/use-label-key.util.ts`.**
  - It takes `{ resetToken, initialLabel?, derive = labelToKey, locked }` and returns `{ label, key, onLabelChange, onKeyChange, setLabel, following }`.
  - The "follow or stop following" logic is a pure reducer exported next to it, so the reducer is unit-tested without React.
  - It fits forms whose state lives in the `…UI` component (UnitDialog, PeriodSet, NewEntity) and forms whose state lives in a container (CuratedView :339, ApiEndpointForm). Local interaction state is allowed in a UI component under the root file policy.
- **B. A `<LabelKeyFields>` component.** It renders both fields, so it enforces the order and helper text. But the forms' layouts differ too much: UnitDialog has a Suffix field, ApiEndpointForm uses a `field()` helper, PeriodSet has presets, and the binding popover has its own layout.

| | A hook | B component |
|---|---|---|
| Fits all 9 layouts | Yes | Needs escape hatches |
| Enforces label-before-key | No (the guard does) | Yes |
| Testable without a DOM | Yes (reducer) | No |

**Decided: A.** How the hook behaves:
- **Following:** the key re-derives on every label change, including a label set programmatically (period-set presets).
- **Stopping:** a user edit to the key stops following.
- **Clearing:** if the user clears the key to `""`, the next label change makes it follow again. The emptied field is left alone at that moment, so someone deleting a key to retype it isn't interrupted.
- **Reset:** a change of `resetToken` (the dialog opening, or `open` going true) resets to following.
- **Edit mode:** `locked` (used on edit) never derives.

### Decision 3: per-object variations: period sets, views, field mappings and bindings

- **Period sets:** `derive = periodSetKeyFromName`, defined as `labelToKey`, plus `_set` when the result is in `RESERVED_PERIOD_SET_KEYS`. It replaces `keyFromName`. The behaviour visibly changes in one way: a leading digit is now prefixed instead of dropped ("2024 Plan" gives `f_2024_plan`, not `plan`). The PRD's exception covers only the reserved handling, so the change follows the convention.
- **Views:** `labelToKey` never yields a leading `_`, so only "Source ID" → `source_id` hits `RESERVED_VIEW_KEYS`. **Decided:** use the same pattern as period sets: `derive` appends `_view` to a reserved key. The schema's own refusal stays as the backstop.
- **Units:** built-in unit and currency keys are refused server-side (409 `UNIT_KEY_RESERVED`). **Decided:** apply no client-side wrapper. The banner explains the refusal, and the user edits the key in place.
- **Field mappings (form 8):** the basis is the Source Field input (it plays the "label" role), with `derive = labelToKey`. The key is sent explicitly, so no replay depends on it.
- **Bindings (form 9):** `derive = sourceFieldToNormalizedKey` (frozen). The popover's "follow" state *is* the existing "no override" state (`ReviewStep.component.tsx:446` treats the derived value as no override). What the user sees therefore equals what the server derives at commit.

**Decided:** use these four as stated. A form chooses its basis and its `derive`, and nothing else differs.

### Decision 4: field order and focus

**Decided:** the label (or name, or source field) comes before the key in every form, and the first focus lands on the label:
- In forms 2 and 5, move the autofocus from Key to the label.
- In UnitDialog, put Key directly after Name (Name, Key, Suffix), so the pair reads together.
- Change the key's helper text to one shared line, "Filled in from the label; edit to choose your own", while the key is following. Keep each form's own example hint afterwards.

### Decision 5: the CI guard and how it recognises a label+key form

- **A. A regex over the source**, in the style of `native-date-input`: flag any file with a `label="…Key"` string. This is cheap, but it misses `field("key", "Entity key")` in ApiEndpointForm and anything else computed.
- **B. An AST guard**, in the style of `dialog-contract`, in `apps/web/src/__tests__/label-key-form.guard.test.ts`:
  - It walks `.tsx` files with `sourceFiles`.
  - A file counts as a **key form** if it has (i) a JSX `label` attribute whose literal text matches `/\bkey\b/i`, or (ii) a call whose string arguments include a label matching `/\bkey\b/i`.
  - Rules: **K1**, a key form calls `useLabelKey`. **K2**, the label/name field appears in the source before the key field. **K3**, no web source outside the hook declares its own label-to-key function. K3 is detected as a `.replace(/[^a-z0-9]+/g, "_")` chain outside `use-label-key.util.ts`.
  - An `EXEMPT` record needs a reason per entry: the edit dialogs, InferredColumnsTable, KeyValueTable, and any "API key" secret field.
  - A stale-exemption check fails when an exempt file no longer matches.
  - `it.each` lists must-catch and must-ignore samples.

**Decided: B.** It follows the AST guard precedent already in the repo and catches the computed-label case. Because K3 forbids any other label-to-key function, a new form can't quietly reintroduce its own `slugify`.

### Decision 6: Storybook stories for sign-off

**Decided:** each of forms 1–9 gets a story file, new for forms 1, 2, 6 and 8 and extended for the rest.
- **What the stories show:** each has an interactive *Following* story (with a `play` function that types "2024 Café Sales" into the label so product sees the key fill in), *Key edited* (the label changes after a key edit and the key is kept), *Key taken* (the existing 409 or ownership error), and *Edit* (the key is locked, where the form has an edit mode).
- **Making them renderable without the SDK:** stories render the `…UI` component (root file policy), so CreateConnectorEntityDialog is split into `CreateConnectorEntityDialogUI` plus its container. CreateColumnDefinitionDialog and CreateFieldMappingDialog are already props-only, and their stories render them as they are.
- **Sign-off:** product signs off the stories before the per-form wiring lands (`feedback_ui_tickets_storybook_signoff`). The plan's first slice therefore lands the hook and the stories.

### Decision 7: wording in CLAUDE.md

**Decided:** add one bullet to apps/web/CLAUDE.md's Form & Dialog Pattern, after the #801 bullet, plus a row in the Utility Reference and a line in the Dialog & Form Test Checklist. Nothing changes in the root CLAUDE.md. The draft bullet:

> **Label + key (#1481).** A create form that takes a label (or name) and a key for a platform object puts the label first and gets the key from `useLabelKey`. Typing the label fills the key live through core's `labelToKey`. Once the user edits the key, label changes leave it alone, and clearing the key lets it follow again. Reopening the form starts fresh. An existing object's key never follows. Don't write a per-form slug function; a per-object rule (reserved keys) is a `derive` wrapper. `label-key-form.guard.test.ts` fails a form that shows a key field without the hook or with the key first; an exemption names its reason.

## Tradeoff comparison

| | D1 B (core `labelToKey`, parser frozen) | D2 A (hook) | D3 (per-form `derive`) | D5 B (AST guard) | D6 (stories first) |
|---|---|---|---|---|---|
| New package edge | No | No | No | No | No |
| Changes persisted data | No | No | No | No | No |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. Add `labelToKey(text: string): string` to `packages/core/src/utils/key.util.ts`, exported from the core utils barrel. It applies NFKD and strips combining marks, then the `sourceFieldToNormalizedKey` rules (prefix `f_`, clip to 58, trim trailing `_`), and returns `""` when nothing usable remains. `sourceFieldToNormalizedKey` is unchanged.
2. Add `useLabelKey` to `apps/web/src/utils/use-label-key.util.ts`, built on an exported pure reducer.
   - It follows on every label change, including programmatic ones, and stops on a user edit to the key.
   - Clearing the key resumes following at the next label change.
   - It resets on `resetToken`, and never derives when `locked`.
3. Forms 1–9 adopt the hook, with the label first and focused, and `slugify`, `toSnakeCase` (web) and `keyFromName` are deleted.
   - Period sets use `labelToKey` plus the `_set` reserved suffix, and views add `_view` for a reserved key.
   - Field mappings follow the Source Field input.
   - Bindings follow the draft name through `sourceFieldToNormalizedKey`, where "following" means "no override".
4. `ApiEndpointForm`'s `validateEndpoint` checks the existing key pattern, so a hand-edited key fails before Save rather than at the API.
5. Add `label-key-form.guard.test.ts` with rules K1–K3, a reasoned `EXEMPT` record, a stale-exemption check, and must-catch/must-ignore samples.
6. Split `CreateConnectorEntityDialog` into `…UI` plus a container. Add or extend a story for each of forms 1–9, covering Following (with a `play` function), Key edited, Key taken and Edit.
7. Add the Decision 7 bullet, a Utility Reference row and a Test Checklist line to apps/web/CLAUDE.md. The release note is `kind: update`.

## Settled questions

The user confirmed every lean on 2026-12-30. Each former open question is now a decision.

1. **Leading digit: prefix `f_`.** A neutral `k_` would read better for an entity or view, but it would break parity with the binding default. `f_` keeps one rule everywhere and keeps "2024 Sales" and "2025 Sales" distinct.
2. **Clearing an edited key makes it follow again**, at the next label change (Decision 2).
3. **A taken key on column-definition and entity create is a separate bug: [#1484](https://github.com/EnterpriseBT/portal-ai/issues/1484).** Today it comes back as a 500, not a conflict (`column-definition.router.ts:501`, `connector-entity.router.ts:632`), and live keys make collisions such as two "Customer Name" columns more likely. #1484 maps the `*_org_key_unique` violation to a conflict for both creates. **The acceptance criterion "a key that is already taken still shows the existing conflict error" depends on #1484 for forms 1 and 2.** This ticket's smoke checks that criterion for those two forms only once #1484 has merged; until then, a 500 there is #1484's defect, not this ticket's.
4. **A 409 stays in the banner and doesn't move onto the Key field.** The banner is the existing behaviour, and the user can correct the key in place.
5. **The curated-view key schema stays as it is** (63 characters, no snake pattern), since the key format is out of scope. Generated keys already satisfy the stricter rule.
6. **Non-ASCII header defaults are accepted as they are:** "Café" gives `caf` in a binding default but `cafe` in a typed form. Freezing the plan derivation matters more than these few headers. Revisit only by pinning derived keys into stored plans.
7. **Forms 1 and 2 get no field-level ownership pre-check** like NewEntityDialog's, because it needs a lookup endpoint per object.

## Coordination with #1480

[#1480](https://github.com/EnterpriseBT/portal-ai/issues/1480) is a bug, discovered in a parallel worktree. It keeps a new entity's typed label through the commit, and gives sheet-derived entity options a key that is unique in the organization (`entityOptionsFromWorkbook`, `workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts:967`).

- **Where the two touch:**
  - Both change `NewEntityDialog`: #1480 changes what its label feeds, and #1481 replaces `slugify`/`keyDirty` with `useLabelKey`.
  - Both need a label-to-key function: #1480 builds a key from the workbook or connector name plus the tab.
- **What #1481 leaves to #1480:** sheet-key uniqueness, the cross-connector check before Commit, and the API's refusal message.
- **Order:** #1481 lands after #1480. #1480 builds its sheet keys on `sourceFieldToNormalizedKey` (from `@portalai/core/contracts`), so switching them to `labelToKey` at rebase is a one-line change.
- **If #1481 is first:** #1480 adapts at rebase.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A, because the change is client-only. Two users who generate the same key still race to the existing unique index. #1484 makes the loser get a conflict instead of a 500 on entity and column-definition create (settled question 3).
- **Accuracy & auditability:** N/A, because no record of truth changes. Keys are still sent explicitly.
- **Failure modes:** a derivation can't produce an invalid key. It returns either a key that matches the pattern or `""`, which the required check catches. It never makes up a key.
- **Scale:** N/A, because this is a per-keystroke pure function on short strings.
- **Multi-tenancy:** key uniqueness stays per organization and server-enforced. Nothing here weakens it.
- **Contract stability:** the API and agent-tool contracts are unchanged. The plan derivation is frozen, so replayed imports keep their keys. A future computed-field or metric form plugs into the same hook, and the guard enforces that.
- **Data lifecycle:** existing keys are never rewritten, and edit forms never follow.

## What this doesn't decide

- The key format, its length, and when a key can change (out of scope in the PRD).
- Sheet-entity key uniqueness and the label being kept through the commit: that is #1480.
- Mapping key 409s onto the field (settled question 4): not planned.
- The column/entity create 500 on a taken key: #1484 (settled question 3).
- API and agent-tool key generation: callers still send the key.

## Next step

`/spec 1481` will set out the contracts for `labelToKey` (with a table of examples), `useLabelKey` and the guard's rules, along with acceptance criteria per form. `/plan 1481` will slice the work as follows:
1. `labelToKey` and its tests.
2. The hook, its reducer and the guard. The guard starts with forms 1–9 in a pending list that only shrinks.
3. The stories, for product sign-off.
4. One slice per form or pair of forms, each removing its pending entry and its old helper.
5. The CLAUDE.md wording and the release note.
