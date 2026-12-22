# Exact decimals, currency codes and units — Plan

**This plan implements, test-first:**
- exact decimal numbers with a per-column scale and unit;
- the org units catalogue;
- decimal strings end to end;
- unit metadata in `sql_query` and tools;
- the core number display rule;
- the Storybook-first UI.

Spec: `docs/EXACT_DECIMALS_CURRENCY_UNITS.spec.md`. Discovery: `docs/EXACT_DECIMALS_CURRENCY_UNITS.discovery.md`. Issue: #1349 (standalone; #1370 depends on it). It builds on the shipped #1350 (the period-set catalogue pattern) and #1407 (the date display rule and its guard).

There are 11 slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1349-exact-decimals-currency-units`**, one feature in one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, scoped to the touched files (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
cd apps/web && npm run test:unit -- --testPathPattern <pattern>
```

**Each slice:**
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Run `npm run build` at the root for any slice that changes a core model or contract: a new core field ripples into web and site fixtures.

**Sequencing rationale:**
- **Slices 1–2:** pure core logic (decimals, registry, display) that every later slice consumes. Nothing is wired.
- **Slice 3:** the pure-UI components and stories, built on 1–2. **Product sign-off gate:** the issue requires sign-off before any container or API wiring lands, so slices 4+ wait for it.
- **Slice 4:** the schema (definition fields, the `units` table, the migration and seed). Every API slice reads it.
- **Slice 5:** `/api/units`, which the column routes' `unitOrgUnitId` check and the UI wiring need.
- **Slice 6:** exact coercion on write, plus the scale-change re-coerce. It produces decimal strings before anything reads them as strings.
- **Slice 7:** decimal-string reads, the riskiest contract change, isolated with its consumer sweep.
- **Slice 8:** `sql_query` metadata and result units. **#1370 unblocks after this slice:** it has exact numerics and unit metadata to build its registry on.
- **Slice 9:** tools and charts, which consume slice 8's handle schema, and the mapping recommenders, which read slice 4's unit fields.
- **Slice 10:** wiring the signed-off UI to the API, and the web display delegation.
- **Slice 11:** Help content, agent-facing docs, conventions.

---

## Slice 1 — Core decimal util, unit registry, `OrgUnit` model

Pure core: exact decimal parsing and rounding, the ISO 4217 and built-in unit registry, and `resolveColumnUnit`. Nothing consumes them yet.

**Files**

- New: `packages/core/src/utils/decimal.util.ts`: `parseDecimal`, `roundHalfEven`, `sumDecimals`, `MAX_INTEGER_DIGITS`, `MAX_SCALE`.
- New: `packages/core/src/registries/units.ts`: `CURRENCIES`, `CurrencyCodeSchema`, `BUILTIN_UNITS`, `BuiltinUnitKeySchema`.
- New: `packages/core/src/models/unit.model.ts`:
  - `OrgUnitSchema`, `OrgUnitModel` and `OrgUnitModelFactory`;
  - the `ResolvedUnit` type;
  - `resolveColumnUnit`, typed on its own `{ unitCurrency, unitBuiltin, unitOrgUnitId }` input so it doesn't wait on slice 4.
- Edit: `packages/core/package.json` (`big.js` and `@types/big.js`), and the barrels (`utils`, `registries`, `models` index files).
- Edit: the lockfile (run a second install to confirm it's stable).
- New: `release-notes/unreleased/1349-exact-decimals-units.md`: `kind: feature`, "Numbers are now exact, and number columns can carry a currency or unit, such as US dollars or square feet, shown wherever the value appears."
- New tests: `packages/core/src/__tests__/utils/decimal.util.test.ts`, `__tests__/registries/units.test.ts`, `__tests__/models/unit.model.test.ts`.

**Steps**

1. **Tests (spec, Core: decimal ~14, registry ~4, unit model ~6).** Run; fail.
   - **Decimals:** `0.1 + 0.2 → "0.3"`; half-even (2.345 → 2.34, 2.355 → 2.36, -2.345 → -2.34); `1e21 → "1000000000000000000000"`; `-0 → "0"`; 28 vs 29 integer digits; `NaN`/`Infinity` → null.
   - **Registry:** USD has 2 minor units, JPY 0; no built-in key equals a lowercased ISO code.
   - **`resolveColumnUnit`:** currency, named, rate (`"USD / sq ft"`), org unit, a missing org unit → null.
2. **Implement**, with `Big.RM = roundHalfEven` set on a local `Big()` constructor rather than globally. The ISO list is checked in as a generated constant. Green.
3. Lint, type-check, root build.

**Done when:** the ~24 cases pass, and the core exports are referenced only by their tests.

**Risk:** a global `Big.RM` mutation would affect other `big.js` users. Use `Big()` to make a private constructor.

---

## Slice 2 — Number display rule, `NumberText`, core guard

The one formatter every surface will call, plus the guard that keeps it the only one.

**Files**

- New: `packages/core/src/utils/number-display.util.ts`: `formatNumber`, `NumberDisplay`.
- New: `packages/core/src/ui/NumberText.tsx` (pure UI), exported from the `ui` barrel.
- New: `packages/core/src/__tests__/number-format.guard.test.ts`, on the `date-format.guard.test.ts` model, using `guard-source.util.ts`.
  - It fails on `toLocaleString(`, `Intl.NumberFormat` or `.toFixed(` outside `ALLOWED`.
  - `ALLOWED`, each with its reason: `number-display.util.ts`; `tier-display.util.ts` (prices); and the count formatters (`DataTableBlock.tsx:94,286`, `SelectAllMatchingBanner.tsx`, `BulkActionBar.tsx`, `partial-data-note.util.ts`, `visual-summary.util.ts`), which format counts, not stored values.
- New tests: `__tests__/utils/number-display.util.test.ts`, `__tests__/ui/NumberText.test.tsx`.

**Steps**

1. **Tests (spec, Core: display ~12, NumberText ~3, guard ~2).** Run; fail.
   - **Every display row:** USD "$1,234.50"; JPY scale 0; EUR under `de-DE` "1.234,50 €"; "1,234 sq ft"; "12.5%" with no ×100; rate "$12.50 / sq ft"; unitless; scale null keeps the stored places; a 20-digit string stays exact; half-even display.
   - **`NumberText`:** the hidden currency name; axe.
   - **The guard:** passes on the tree; fails on a planted fixture.
2. **Implement** `formatNumber` on `Intl.NumberFormat`, with string input, `roundingMode: "halfEven"`, and fraction digits set to scale. Green.
3. Lint, type-check, root build.

**Done when:** the display cases pass and the guard is green on the current tree.

**Risk:** Node's ICU and jsdom must support NumberFormat v3 (string input, `roundingMode`). If the test runtime lacks it, pin the Node version check in the test setup rather than falling back to floats.

---

## Slice 3 — Pure-UI components and stories (product sign-off gate)

The screens product signs off: props only, no SDK and no containers.

**Files**

- New (web, UI-only files; their containers arrive in slice 10):
  - `apps/web/src/components/UnitPicker.component.tsx` (`UnitPickerUI`);
  - `NumberColumnSettings.component.tsx` (`NumberColumnSettingsUI`);
  - `UnitsTab.component.tsx` (`UnitsTabUI`);
  - `UnitDialog.component.tsx` (`UnitDialogUI`);
  - `DeleteUnitDialog.component.tsx` (`DeleteUnitDialogUI`).
- New stories, `apps/web/src/stories/`, one per component, with the variants the spec's Web UI table lists. Also `packages/core/src/stories/NumberText.stories.tsx`.
- New tests, `apps/web/src/__tests__/`: `UnitPicker.test.tsx`, `NumberColumnSettings.test.tsx`, `UnitsTab.test.tsx`, `UnitDialog.test.tsx`, `DeleteUnitDialog.test.tsx`.

**Steps**

1. **Tests (spec, Web ~40).** The Dialog & Form Test Checklist applies to both dialogs: Enter submits, nothing dismisses while pending, `FormAlert` shows, the R6 axe check. Also:
   - the picker's currency / named / rate / none selection and its inline "Add unit" form;
   - the settings' scale field (0–12 or "exact") and the scale-change notice;
   - the tab's read-only rendering without write;
   - the delete dialog's referrer names and "and N more you can't see".

   Run; fail.
2. **Implement** the UI, styled through the theme (no ad hoc `sx`), with validation through the units and column-definition contracts. The units contract (`packages/core/src/contracts/units.contract.ts`) lands here, because the dialogs validate against it: request bodies and `UnitInUseDetailsSchema`, plus `__tests__/contracts/units.contract.test.ts`. Green.
3. Lint, type-check, root build. Run Storybook locally and review each story.

**Done when:** the tests and axe pass and the stories render. **Stop here for product sign-off in Storybook.** Record it on the PR before slice 4 starts.

**Risk:** a sign-off change reshapes props. That's cheap here, since nothing is wired yet.

---

## Slice 4 — Definition fields, `units` table, migration, seed

The schema every API slice reads.

**Files**

- Edit: `packages/core/src/models/column-definition.model.ts` (the four fields), and `packages/core/src/contracts/column-definition.contract.ts` (the fields plus `superRefine`). The update response's `revalidation` field waits for slice 6.
- New: `apps/api/src/db/schema/units.table.ts` and `apps/api/src/db/repositories/units.repository.ts`, registered on `DbService.repository`.
- Edit: `apps/api/src/db/schema/column-definitions.table.ts` (the columns, CHECKs and index), `zod.ts` and `type-checks.ts`.
- New: the migration, via `npm run db:generate -- --name exact-decimals-units`. Hand-add the data step (the spec's mapping table plus the field-mapping format fold-in) and `NOT VALID`/`VALIDATE` on the CHECKs. Commit the `.sql`, `meta/_journal.json` and the snapshot together.
- Edit: `apps/api/src/services/seed.service.ts` (number entries: scale and unit, with no `canonicalFormat`) and `apps/api/src/demo/dataset-manifest.ts`.
- Edit: `apps/api/src/routes/column-definition.router.ts`.
  - **POST and PATCH** accept and persist the fields.
  - **`unitOrgUnitId`** must name a live unit in the org (`400 COLUMN_DEFINITION_UNIT_UNKNOWN`), checked under the shared unit lock from `utils/unit-lock.util.ts`, which is new here.
- Edit: `apps/api/src/constants/api-codes.constants.ts` (`COLUMN_DEFINITION_UNIT_UNKNOWN`).
- Edit (web, so the contract's number refine doesn't break the dialogs):
  - `CreateColumnDefinitionDialog` and `EditColumnDefinitionDialog` stop offering a canonical format for `number`;
  - `NUMBER_CANONICAL_FORMAT_OPTIONS` is deleted from `column-definition-form.util.ts`;
  - the dialogs' tests are adjusted.

  Rendering `NumberColumnSettingsUI` there waits for slice 10.
- New/extended tests:
  - `__tests__/contracts/column-definition.contract.test.ts`;
  - `__integration__/db/repositories/units.repository.integration.test.ts`;
  - `__integration__/db/exact-decimals-migration.integration.test.ts`;
  - the create/patch cases in `__integration__/routes/column-definition.router.integration.test.ts`.

**Steps**

1. **Tests (spec: CD contract part of ~10, repository ~3, migration ~6, CD router: unit and scale create/patch, non-number refusal, unknown org unit 400).** Run; fail.
2. **Implement** the model and table first (the dual-schema guards must pass), then the migration, seed and routes. Green.
3. Lint, type-check, root build, `npm run lint:migrations`.

**Done when:**
- the migration maps every row of the spec's table on a pre-seeded fixture;
- the backfill-coverage and dual-schema guards pass;
- the dialogs no longer send `canonicalFormat` for numbers.

**Risk:** the CHECKs fail on existing rows if the data step misses a case. That's why they're `NOT VALID` and only `VALIDATE`d after the data step, and why the migration test seeds every pattern plus an unknown one.

---

## Slice 5 — `UnitService` and `/api/units`

**Files**

- New: `apps/api/src/services/unit.service.ts` (`create`/`update`/`remove`, the 200-unit limit, reserved keys, the in-use refusal under the exclusive unit lock, and the audit entries).
- New: `apps/api/src/routes/units.router.ts`, mounted on the protected router, with `@openapi` blocks.
- Edit: `config/swagger.config.ts` (the `OrgUnit` and units payload components), `api-codes.constants.ts` (`UNIT_*`), and `__tests__/config/route-authorization.map.ts` (four routes, `locks: none` with reasons).
- New tests: `__integration__/services/unit.service.integration.test.ts` and `__integration__/routes/units.router.integration.test.ts`.

**Steps**

1. **Tests (spec: service ~8, router ~10).** Run; fail.
   - **Service:** reserved keys (`usd`, `sqft`); a taken key; the limit; `UNIT_IN_USE` with names and `hiddenCount`; a delete racing a column attach.
   - **Router:** `org.write` vs column creator vs plain member on POST; PATCH and DELETE need `org.write`; another org's unit is a 404.
2. **Implement**, mirroring `PeriodSetService.remove` and `period-sets.router.ts`. Green.
3. Lint, type-check.

**Done when:** the units routes pass, and the route-authorization guard and OpenAPI checks are green.

**Risk:** the inline-create authorization rule (org.write *or* the column create rule) must call the same `CREATE_RULES` check as the column-definition POST, not a copy.

---

## Slice 6 — Exact coercion, format retirement, scale-change re-coerce

The write path produces half-even decimal strings, and a scale change re-checks stored values.

**Files**

- Edit: `apps/api/src/utils/coercion.util.ts` (`CoerceOptions`, decimal-string output, `applyNumberFormat` deleted).
- Edit: `apps/api/src/services/normalization.service.ts`, which passes `{ scale: cd.scale }`.
- Edit: `apps/api/src/db/repositories/wide-table.repository.ts` (`wideValueExpr` binds numeric as text `::numeric`).
- Edit: `apps/api/src/services/field-mapping-validation.service.ts`, which refuses `currency`/`precision:N`.
- Edit: `apps/api/src/tools/field-mapping-create.tool.ts` and `field-mapping-update.tool.ts`, which run the same `validateFormat` the route does (they skipped it before, so an agent could still set a retired format).
- Edit: `apps/api/src/services/revalidation.service.ts` (`enqueueForScaleChange`), `routes/column-definition.router.ts` (`scale` joins `REVALIDATION_FIELDS`, the response carries `revalidation.pendingEntityIds`), and `column-definition.contract.ts` (the response field).
- Tests: `__tests__/utils/coercion.util.test.ts`, `__tests__/services/normalization.service.test.ts`, `__tests__/services/field-mapping-validation.service.test.ts`, a `wideValueExpr` unit case, and the column-definition router's scale-change cases.

**Steps**

1. **Tests (spec: coercion ~14, normalization ~3, validation ~3, router: scale change enqueues, refusal reported, unit change enqueues nothing).** Run; fail.
2. **Implement.** Then grep `apps/api/src` for code that treated `coerce`'s number output as a JS number (`record-import.util.ts`, `bulk-action.service.ts`, the record write services, and the agent record tools) and adjust it. Green.
3. Lint, type-check.

**Done when:**
- an import of a scale-2 column stores `12.35` for `12.345`;
- `"10 HP"` is still an error;
- a scale PATCH queues revalidation, or reports the entity as pending.

**Risk:** callers that compared coerced values numerically. The grep in step 2 covers them, and the existing suites for those services run in the focused set.

---

## Slice 7 — Decimal-string reads and the web record field

Record payloads carry decimal strings, and the record editor keeps them exact.

**Files**

- Edit: `apps/api/src/services/wide-table-statement.cache.ts` (`readValueExpr`: `to_jsonb(ref::text)` for numeric).
- Edit: `apps/web/src/utils/record-field-serialization.util.ts` (keep the string and validate it with `parseDecimal`), and `apps/web/src/components/DynamicRecordField.component.tsx` (`TextField` with `inputMode="decimal"`, plus the unit adornment from the column's resolved unit).
- Edit: core `contracts/entity-record.contract.ts` (`scale`, `unit` on `ResolvedColumn`) and `models/unit.model.ts` (`ResolvedUnitSchema`); api `utils/resolve-columns.util.ts` and `utils/adapter.util.ts` resolve them.
- **Sweep:** grep web, core and api for `Number(`, `+`, and comparisons on `normalizedData` or record values. Fix any arithmetic, such as sorting or totals in tables (use `sumDecimals` / string-aware compare).
- Tests: `__tests__/services/wide-table-statement.cache.test.ts`, `apps/web/src/__tests__/record-field-serialization.util.test.ts`, and the new `__integration__/services/exact-decimals.integration.test.ts`.

**Steps**

1. **Tests (spec: statement cache ~2, serialization ~4, exact-decimals ~4).** Run; fail.
   - The `0.1 + 0.2` import with `SUM = "0.3"`.
   - The record API returns `"0.1"`.
   - A scale-change revalidation rounds stored values half-even. This uses slice 6's enqueue.
2. **Implement**, then do the sweep. Green.
3. Lint, type-check, root build.

**Done when:** the integration test proves the issue's first acceptance criterion end to end.

**Risk:** this is the contract change the spec flags. A missed arithmetic site concatenates strings silently. The sweep is a required step, and the web suites for the record table, record detail and edit dialog run in the focused set.

---

## Slice 8 — `sql_query` scale, unit and result units

**Files**

- Edit: `apps/api/src/services/portal-sql.service.ts` (`_meta_columns` gets `scale` and `unit`, with the built-ins as a `VALUES` list and org units joined).
- Edit: `apps/api/src/services/portal-sql-handle.service.ts` (result types from the row description; handle schema `{ name, type, unit, scale }`; source-column resolution).
- Edit: `apps/api/src/tools/sql-query.tool.ts`, its `builtin-toolpacks.ts` mirror, `prompts/system.prompt.ts` (`:539-542` and `:1164`) and `agent-prefix.budgets.ts`. The doc sync lives here because this is the slice where the tool's output changes.
- New test: `__integration__/services/portal-sql-units.integration.test.ts`.

**Steps**

1. **First, the spike.** Confirm postgres.js reports `table`/`number` for a column projected from a temp view. If it doesn't, take the spec's `pg_attribute` fallback. Record the result in the commit message.
2. **Tests (spec: portal-sql-units ~6).** Run; fail.
   - `_meta_columns` scale and unit;
   - a projected column carries `"USD / sq ft"`;
   - `SUM(usd)` is unitless, and `usd + eur` returns a value, unitless and not refused;
   - the type is `numeric`.
3. **Implement.** Green.
4. Lint, type-check, and the prompt-budget test.

**Done when:** the cases pass and the agent prefix stays inside its budgets (any raise is explained in the commit). **#1370 can start.**

**Risk:** the row-description assumption (step 1), plus prompt budget growth. Keep the added prompt lines to the unit-column metadata.

---

## Slice 9 — Tools, charts and the mapping recommender

**Files**

- Edit (mapping recommender, spec "Mapping recommender"): `packages/spreadsheet-parsing/src/interpret/types.ts` and `interpret/llm/prompt.ts` (catalog `unit` and `scale`, the prefer-matching-unit line); `apps/api/src/services/layout-plan-interpret.service.ts` (`loadCatalog` resolves units); `apps/api/src/adapters/rest-api/classifier.types.ts`, `classifier.prompt.ts` and the REST catalog builder. Tests: the parser's prompt test, a `loadCatalog` test and the REST classifier prompt test.

- Edit: `apps/api/src/tools/compute-input.util.ts` (`toFiniteNumber`) and its callers `services/analytics.service.ts`, `tools/portfolio-metrics.tool.ts` and `tools/var-cvar.tool.ts`.
- Edit: `apps/api/src/tools/visualize-d3.tool.ts` (`inferType` from the schema type, and the `CodegenSchemaColumn` unit and scale) and `prompts/visualize-d3.prompt.ts` (the example axis uses `api.format`).
- Edit: `apps/web/src/modules/D3Widget/` (the `api.format(columnName, value)` bridge backed by `formatNumber`) and `packages/core/src/ui/DataTableBlock.tsx` (numeric cells through `NumberText`).
- Tests: `visualize-d3.tool.test.ts`, a compute-input test, the D3Widget bridge test, and the `DataTableBlock` numeric-cell test.

**Steps**

1. **Tests (spec, tools ~4, plus the bridge and cell cases).** Run; fail.
2. **Implement.** Green.
3. Lint, type-check, root build, and `npm run lint:web-bundle`. `big.js` now reaches the bundle through core; raise the budget in the commit with its reason if needed.

**Done when:** a D3 chart's axis and the agent's data tables show unit-formatted values, and both mapping recommenders' prompts show each definition's unit and scale.

**Risk:** the sandbox's `validateProgram` rejects calls it doesn't recognise, so add `api.format` to its allowlist in the same slice.

**As built:** no `toFiniteNumber` (the compute tools already take decimal strings through `Number()`); `validateProgram` has no call allowlist. Inline results carry `numberColumns`, which the table and chart widgets read alongside a handle's schema; the frame's `api.format` is held to `formatNumber` by a parity test.

---

## Slice 10 — Wire the signed-off UI

**Files**

- New: `apps/web/src/api/units.api.ts`. Edit `api/sdk.ts` and `api/keys.ts` (`queryKeys.units.root`, `onPermissionDenied` on PATCH and DELETE).
- Edit, adding containers beside the slice-3 UI in the same files: `UnitPicker` (with inline create), `UnitsTab`, `UnitDialog`, `DeleteUnitDialog`.
- New: `components/ColumnNumberChangeConfirm.component.tsx` (`ColumnNumberChangeConfirmUI`, spec "Unit and scale changes confirm first") with its stories and test. **Its stories go to product for sign-off** before the Edit dialog wires it.
- Edit: `CreateColumnDefinitionDialog` and `EditColumnDefinitionDialog` render `NumberColumnSettingsUI` with `UnitPicker`; the Edit dialog confirms a unit or scale change through `ColumnNumberChangeConfirmUI`, with the impact counts. The scale-change toast reads `revalidation.pendingEntityIds` and offers Revalidate. The toast goes in the call's `toast` option.
- Edit: `views/Settings.view.tsx` (the Units tab, gated by `can("org.write")` for writes) and `utils/routes.util.ts` (the tab index).
- Edit: `apps/web/src/utils/format.util.ts` (`Formatter.number`/`numberWithFormat` deleted; `format` delegates to `formatNumber`), with its callers `EntityRecordDataTable.component.tsx` and `EntityRecordFieldValue.component.tsx`.
- New: `apps/web/src/__tests__/number-format.guard.test.ts`, with `tier-format.util.ts` and count formatters allowed, each with its reason.
- Tests: `format.util.test.ts`, the column-definition dialog tests, `SettingsUnitsTab`/`UnitsTab.integration.test.tsx` (on the `CalendarTab.integration.test.tsx` model), and the guard.

**Steps**

1. **Tests (spec: web format ~4, CD dialogs ~6, guard ~2, plus the container integration tests).** Run; fail.
2. **Implement.** Check each screen against its signed-off story. Green.
3. Lint, type-check, root build, `lint:web-bundle`.

**Done when:**
- the screens match the signed-off stories;
- the web guard is green;
- no number display bypasses `formatNumber`.

**Risk:** the mutation-invalidate, toast, permission-denied and dialog-contract guards will catch pattern slips. Run them in the focused set.

---

## Slice 11 — Help content, docs, conventions

**Files**

- Edit, in `packages/core/src/content/`:
  - `glossary.util.ts`: Unit and Scale;
  - `faq.util.ts`: "My data mixes currencies", with the computed-column cleansing pattern;
  - `troubleshooting.util.ts`: the retired `currency`/`precision` mapping formats ("Set decimal places on the column instead"), and "my total shows no unit" (the inputs have different units).
  - Add `aliases` where `help-findability.test.ts` needs them.
- Edit:
  - `apps/web/CLAUDE.md`: the number display rule beside the date rule;
  - `packages/core/CLAUDE.md`: a pointer row;
  - `docs/CUSTOM_TOOLPACK_INTEGRATION.md`, only if custom tools receive record values: they now arrive as decimal strings.
- Tests: `help-findability.test.ts`, the permission-copy guards.

**Steps**

1. **Tests.** Findability cases for the new entries. Run; fail.
2. **Write** the content: permissions, never roles. Green.
3. Lint, type-check, `npm run lint:release-notes`.

**Done when:** the doc-sync checklist (root `CLAUDE.md` → "What changed → what to check") is walked and every affected surface is updated.

**Risk:** none.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | decimals, registry, `OrgUnit`, release note | core unit tests |
| 2 | `formatNumber`, `NumberText`, core guard | display cases, guard |
| 3 | pure UI, stories, units contract | web tests + axe; **product sign-off** |
| 4 | definition fields, `units` table, migration, seed | migration test, dual-schema guards |
| 5 | `UnitService`, `/api/units` | route authorization matrix |
| 6 | exact coercion, format retirement, scale re-coerce | coercion and router cases |
| 7 | decimal-string reads, record field | `0.1 + 0.2 = 0.3` end to end |
| 8 | `sql_query` scale, unit, result units; agent docs | portal-sql-units; prompt budgets; **#1370 unblocked** |
| 9 | tools, D3 `api.format`, `DataTableBlock`, mapping recommenders see units | tool, widget and prompt tests, bundle budget |
| 10 | UI wiring, `Formatter` delegation, web guard | screens match stories |
| 11 | Help, glossary, FAQ, troubleshooting, CLAUDE.md | findability, copy guards |

## Cross-slice notes

- **Core changes ripple.** Slices 1–4, 7, 9 and 10 touch core: run the root `npm run build` before pushing, and rebuild core's dist before any local smoke (dev servers run a stale core dist).
- **Migration:** one migration (slice 4), committed with its journal and snapshot. It's expand-only, so `lint:migrations` passes with no `destructive-ok`.
- **The contract change lands in two steps.** Writes become strings in slice 6, reads in slice 7. Between them the record API still returns JSON numbers, so no consumer sees a mix.
- **The scale-change integration case** (stored values rounded after revalidation) lives in slice 7, after both the enqueue (slice 6) and the string reads exist.
- **Agent contract docs** change in slice 8, with the output they describe (`sql_query` tool, mirror, system prompt, budgets). Slice 9 covers `visualize_d3`'s prompt.
- **Release note:** added in slice 1. Edit its wording in slice 11 if the shipped scope reads differently.
- **Doc sync** (root `CLAUDE.md` table): glossary and FAQ for the new concepts, troubleshooting for new refusals and results, the tool contract, and CLAUDE.md for the new display convention. It's spread across slices 8 and 11.
- **Merge gate:** feature (full), so code-review, security (it touches data access and multi-tenancy: the units routes), smoke and adversarial are all required.

## Next step

Implementation begins on this branch with slice 1, tests first, once this plan is confirmed. Slices 4+ wait for product's Storybook sign-off after slice 3.
