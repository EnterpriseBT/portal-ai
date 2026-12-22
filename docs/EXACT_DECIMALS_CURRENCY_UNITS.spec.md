# Exact decimals, currency codes and units — Spec

**Issue:** [EnterpriseBT/portal-ai#1349](https://github.com/EnterpriseBT/portal-ai/issues/1349) · **Discovery:** `docs/EXACT_DECIMALS_CURRENCY_UNITS.discovery.md`

This spec makes a number column an exact decimal with a declared scale and an optional unit. It pins:
- the column-definition fields and the org `units` catalogue (table, routes, in-use refusal);
- exact coercion (decimal strings, half-even);
- decimal strings at every boundary;
- unit metadata in `sql_query`;
- the core number display rule;
- the Storybook-first UI;
- the migration off `canonicalFormat` for numbers.

## Key decisions (flag for review)

1. **Unit and scale live on the column definition** (D1). The field mapping's `format` keeps only parse hints (`eu`, `,`, a separator pattern). `currency` and `precision:N` are retired with no alias.
2. **One unit per column** (D2). A unit is a currency, a named unit, or a currency per named unit (D3). There is no per-record currency.
3. **Units are descriptive metadata only** (D7).
   - Nothing refuses an operation because of units.
   - A result carries a unit only when the platform knows it: a directly projected column.
   - Anything else is unitless, never guessed.
   - A declared unit on a column always wins over a derived one.
4. **Scale is enforced at the coerce choke point**, half-even, on unconstrained `numeric` (D5). A scale change re-coerces from raw `data` through revalidation. A unit change relabels.
5. **Decimal strings cross every boundary** (D6). One decimal library, `big.js` (small, has half-even), lives in core, so web and API share it.
6. **The built-in catalogue is a static core registry.** Org units are rows on the period-set pattern (D4).
   - Create: `org.write`, or the column-definition create rule (inline from the picker).
   - Rename and delete: `org.write`.
   - Delete of a unit in use: refused `409 UNIT_IN_USE` naming its columns, under an advisory lock.
7. **A scale-change enqueue is not best-effort.** Today `enqueueAfterEdit` logs and swallows a refusal. For a scale change, the PATCH response reports any entity whose re-coerce couldn't be queued (`revalidation.pendingEntityIds`), and the UI raises a warning toast with a Revalidate action.
8. **Precision ceiling:** at most 28 integer digits; more is a record error (discovery Q3). Scale is 0–12 or `null` (exact as given).

## Scope

### In scope

1. Core unit registry, `ColumnUnit` helpers, the `OrgUnit` model, the decimal util and the number display rule.
2. Column-definition fields `scale`, `unitCurrency`, `unitBuiltin`, `unitOrgUnitId`, on the model, table, contracts and routes.
3. The `units` table, repository, `UnitService`, `/api/units` routes, audit, and the `UNIT_*` codes.
4. Exact coercion and normalization, decimal-string writes and reads.
5. Scale-change re-coerce through revalidation.
6. Field-mapping format retirement.
7. `sql_query`: `_meta_columns` scale and unit, numeric result typing, and result-column units.
8. Tools: compute-tool inputs, `visualize_d3` schema and formatter, `DataTableBlock` number cells.
9. Web:
   - pure UI with stories first;
   - the column-definition dialogs, the Units settings tab and the record field;
   - `Formatter` delegating to core.
10. Migration, seed, demo manifest, docs and prompt surfaces, and the release note.

### Out of scope

- Proposing or creating a column definition during a connector's mapping step (decided 2026-12-21: the recommender sees units but picks only existing definitions).

- Currency or unit conversion and exchange rates.
- Per-record currency.
- Unit algebra (deriving `USD / sqft` from a division).
- #1370's function registry and its result-unit rules; this spec only exposes the metadata they read.
- Metrics.
- The computed columns used to cleanse mixed data (#1375/#1377).
- Translated unit labels.

## Surface

### Decimal util — `packages/core/src/utils/decimal.util.ts` (new)

Built on `big.js` (new dependency of `@portalai/core`), with `Big.DP = 40` and `Big.RM = Big.roundHalfEven`.

```ts
export const MAX_INTEGER_DIGITS = 28;
export const MAX_SCALE = 12;
/** Exact decimal from a JS number (shortest round-trip, String(n)) or a
 *  numeric literal (exponent allowed). Null for anything else, non-finite,
 *  or more than MAX_INTEGER_DIGITS before the point. Never returns an
 *  exponent form: "1e3" → "1000", "-0" → "0". */
export function parseDecimal(input: string | number): string | null;
/** Half-even to `scale` places, padded: ("2.345", 2) → "2.34", ("1", 2) → "1.00". */
export function roundHalfEven(decimal: string, scale: number): string;
/** Exact sum of decimal strings ("0.1","0.2") → "0.3"; used by tests and web totals. */
export function sumDecimals(values: readonly string[]): string;
```

### Unit registry — `packages/core/src/registries/units.ts` (new)

```ts
export interface CurrencyInfo { code: string; minorUnits: number; name: string }
/** Active ISO 4217 codes (generated list, checked in; no runtime Intl dependency for validity). */
export const CURRENCIES: readonly CurrencyInfo[];
export const CurrencyCodeSchema: z.ZodType<string>; // /^[A-Z]{3}$/ refined to CURRENCIES
export interface BuiltinUnit { key: string; label: string; suffix: string }
/** sqft "sq ft", sqm "m²", acre "ac", hour "h", day "d", fte "FTE", seat "seats",
 *  percent "%", kg "kg", lb "lb", km "km", mi "mi". Keys are reserved for org units. */
export const BUILTIN_UNITS: readonly BuiltinUnit[];
export const BuiltinUnitKeySchema: z.ZodType<string>;
```

`percent` shows the stored value with a `%` suffix and never multiplies it: 12.5 shows as "12.5%".

### `OrgUnit` model — `packages/core/src/models/unit.model.ts` (new)

`OrgUnitSchema = CoreSchema.extend({ organizationId, key: /^[a-z][a-z0-9_]*$/, label, suffix })`, with the `OrgUnitModel` / `OrgUnitModelFactory` layering of `user.model.ts`.

```ts
/** A column's unit, resolved for display and metadata. */
export interface ResolvedUnit {
  currency: string | null;            // ISO 4217
  named: { key: string; label: string; suffix: string } | null;
  label: string;                      // "USD", "sq ft", "USD / sq ft"
}
export function resolveColumnUnit(
  cd: Pick<ColumnDefinition, "unitCurrency" | "unitBuiltin" | "unitOrgUnitId">,
  orgUnits: ReadonlyMap<string, OrgUnit>
): ResolvedUnit | null;
```

### Column definition — model, table, contracts

**`packages/core/src/models/column-definition.model.ts`**: `ColumnDefinitionSchema` gains these fields (flat, so the dual-schema guard holds):

```ts
scale: z.number().int().min(0).max(MAX_SCALE).nullable(),
unitCurrency: CurrencyCodeSchema.nullable(),
unitBuiltin: BuiltinUnitKeySchema.nullable(),
unitOrgUnitId: z.string().nullable(),
```

**`apps/api/src/db/schema/column-definitions.table.ts`** adds:
- `scale smallint`;
- `unit_currency text`;
- `unit_builtin text`;
- `unit_org_unit_id text REFERENCES units(id)`.

It also adds these CHECKs:
- `column_definitions_number_fields_check`: `type = 'number' OR (scale IS NULL AND unit_currency IS NULL AND unit_builtin IS NULL AND unit_org_unit_id IS NULL)`.
- `column_definitions_one_named_unit_check`: `unit_builtin IS NULL OR unit_org_unit_id IS NULL`.
- `column_definitions_number_canonical_format_check`: `type <> 'number' OR canonical_format IS NULL`.
- `column_definitions_scale_range_check`: `scale IS NULL OR scale BETWEEN 0 AND 12`.

It adds the index `column_definitions_org_unit_idx (unit_org_unit_id) WHERE deleted IS NULL`, which the in-use check needs. `zod.ts` and `type-checks.ts` are updated.

**`packages/core/src/contracts/column-definition.contract.ts`**:
- **Create/update body schemas** gain the four fields (optional, default `null` on create).
- **`.superRefine`:**
  - non-`number` types must leave them null;
  - `number` must leave `canonicalFormat` null;
  - at most one of `unitBuiltin` / `unitOrgUnitId`.
- **The update response** gains `revalidation: { pendingEntityIds: string[] }`, always present and empty when nothing was skipped.

**Routes (`apps/api/src/routes/column-definition.router.ts`):**
- **POST and PATCH** validate that `unitOrgUnitId` names a live unit in the caller's org; otherwise `400 COLUMN_DEFINITION_UNIT_UNKNOWN`.
- **PATCH:**
  - `REVALIDATION_FIELDS` gains `scale`;
  - a change to `scale` alone enqueues revalidation per mapped entity through `RevalidationService.enqueueForScaleChange` (below);
  - unit changes enqueue nothing.
- **System definitions** (`COLUMN_DEFINITION_SYSTEM_READONLY`) stay read-only, scale and unit included.

### Units catalogue

**Table `apps/api/src/db/schema/units.table.ts`** (new):
- columns `baseColumns`, `organization_id` (FK), `key`, `label`, `suffix`;
- `units_org_key_unique (organization_id, key) WHERE deleted IS NULL`;
- `units_org_created_idx (organization_id, created, id) WHERE deleted IS NULL`.

It also gets `zod.ts`/`type-checks.ts` entries and `UnitsRepository` on `DbService.repository`.

**Contracts `packages/core/src/contracts/units.contract.ts`** (new):
- **Request bodies:**
  - `UnitCreateRequestBodySchema` `{ key: keyField(), label: nameField("Label"), suffix: z.string().trim().min(1).max(16) }.strict()`;
  - `UnitUpdateRequestBodySchema` `{ label?, suffix? }.strict()`. The key is immutable, because a key is what an agent or formula names.
- **List query:** `UnitListQuerySchema` (`limit`, `offset`, `search`).
- **`UnitInUseDetailsSchema`:** `{ referrers: [{ type: "column_definition", id, name }], hiddenCount }`, mirroring `PeriodSetInUseDetailsSchema`.

**`UnitService` (`apps/api/src/services/unit.service.ts`)** — static methods:
- `create(ctx, body)`;
- `update(ctx, id, body)`;
- `remove(ctx, id)`. It takes `pg_advisory_xact_lock` on the unit (`utils/unit-lock.util.ts`, a namespace beside `period-set-lock.util.ts`), counts live column definitions with `unit_org_unit_id = id`, and refuses `409 UNIT_IN_USE` with readable names and a `hiddenCount`. Column-definition POST/PATCH that set `unitOrgUnitId` take the same lock (shared), so a unit can't be attached mid-delete.
- `limit`: 200 units per org; beyond that, `409 UNIT_LIMIT_REACHED`.

Writes are audited as `unit.create`, `unit.update` and `unit.delete`, like `period_set.*`.

**Routes `apps/api/src/routes/units.router.ts`**, mounted at `/api/units`, each with `@openapi` and `$ref` components, classified in `route-authorization.map.ts`:

| Method · path | Authorization | Lock | Responses |
|---|---|---|---|
| `GET /api/units` | any member of the org | — | `200 { units: OrgUnit[], total }` |
| `POST /api/units` | `org.write` **or** the `column_definition` create rule | `none` (no job touches units) | `201 { unit }` · `400 UNIT_INVALID_PAYLOAD` · `409 UNIT_KEY_TAKEN` / `UNIT_KEY_RESERVED` (a built-in key or an ISO code, case-insensitive) / `UNIT_LIMIT_REACHED` |
| `PATCH /api/units/:id` | `org.write` | `none` | `200 { unit }` · `404 UNIT_NOT_FOUND` |
| `DELETE /api/units/:id` | `org.write` | `none` | `204` · `404` · `409 UNIT_IN_USE` |

Every row is loaded org-scoped first; another org's id is a 404.

**`ApiCode` additions:**
- `UNIT_INVALID_PAYLOAD`, `UNIT_INVALID_QUERY`, `UNIT_NOT_FOUND`, `UNIT_KEY_TAKEN`, `UNIT_KEY_RESERVED`, `UNIT_LIMIT_REACHED`, `UNIT_IN_USE`, `UNIT_WRITE_FAILED`;
- `COLUMN_DEFINITION_UNIT_UNKNOWN`.

A number too large to store is a record's validation error ("Number has more than 28 digits before the decimal point"), stored with the record like "Expected a number", so it has no `ApiCode`.

### Coercion and normalization

**`apps/api/src/utils/coercion.util.ts`:**

```ts
export interface CoerceOptions { scale?: number | null }
export function coerceNumber(value: unknown, format?: string | null, options?: CoerceOptions): CoercionResult;
export function coerce(type: ColumnDataType, value: unknown, format?: string | null, options?: CoerceOptions): CoercionResult;
```

- **How a value is read:**
  - `typeof value === "number"` → `parseDecimal(value)`;
  - a string → the existing strip (`$€£¥`, whitespace, grouping and `isEuropeanNumberFormat`), then `NUMERIC_LITERAL`, then `parseDecimal`.
- **Result:** `value` is a **decimal string**, rounded with `roundHalfEven(d, scale)` when `scale` is not null. The errors are "Expected a number" and the too-large message.
- **`applyNumberFormat` is deleted.** `currency` and `precision:N` no longer mean anything to coercion.

**`NormalizationService.normalizeWithMappings`** passes `{ scale: cd.scale }` to `coerce`; `MappingWithColumnDef` already carries the definition.

**`FieldMappingValidationService.validateFormat`:** for a `number` column, `format` must be null, `eu`, `,`, or a separator pattern (`/^[^A-Za-z]*$/`, no letters). `currency` and `precision:N` answer `400 FIELD_MAPPING_INVALID_FORMAT` with the message "Set decimal places on the column instead."

### Writes and reads

- **Write:** `wideValueExpr` (`db/repositories/wide-table.repository.ts`) binds a `numeric` column's value as a text parameter cast `::numeric`. A JS number reaching it (a seed or fixture writing a wide row directly) is read by its shortest round-trip decimal, as coercion reads one; a unit test pins both.
- **Read:** `readValueExpr` (`services/wide-table-statement.cache.ts:173`) returns `to_jsonb(${ref}::text)` for `numeric`, so every record payload (`entity-records.repository.ts:850,1018`) carries number values as decimal strings. Null stays JSON `null`.
- **Resolved columns:** `ResolvedColumnSchema` (`contracts/entity-record.contract.ts`) gains optional `scale` and `unit` (`ResolvedUnitSchema`, from `models/unit.model.ts`); both `resolveColumns` (`utils/resolve-columns.util.ts`, `utils/adapter.util.ts`) always send them, resolving org units in one read. Absent reads as neither, so older fixtures stay valid.
- **In-memory ordering:** every comparator that orders record values in memory orders two numeric values (a number or a decimal string) by value with `compareDecimals` (core `decimal.util.ts`): `DataTableBlock`'s sort, `record-source.ts`, `portal-sql-handle.service.ts`, and `adapter.util.ts`'s filter and sort. A group's link overlap compares number columns by their unpadded decimal (`"100.00"` links to `"100"`).
- **Web edit:** `record-field-serialization.util.ts` `case "number"` keeps the trimmed string and validates it with `parseDecimal` ("Must be a valid number"). The number field is `TextField` `inputMode="decimal"` (not `type="number"`, which round-trips through a float), with the unit as an end adornment.

### Scale-change re-coerce

**`RevalidationService.enqueueForScaleChange(entityIds, organizationId, userId): Promise<{ pendingEntityIds: string[] }>`** (new) calls `enqueue` per entity:
- a running revalidation on the same entity is reused (`onSameJob: "reuse"`);
- a refusal by another job adds the entity to `pendingEntityIds` rather than logging it away.

The PATCH already runs under `withUnlocked` on the column definition, which covers every entity that maps it, so a refusal needs a job to start in the post-commit gap.

### `sql_query`

- **`_meta_columns`** (`services/portal-sql.service.ts:1860-1890`) adds `cd."scale" AS "scale"` and `"unit"`: the resolved label (`"USD"`, `"sq ft"`, `"USD / sq ft"`), joined from `units` for org units and from a `VALUES` list of built-ins. `canonical_format` stays unprojected.
- **Result column types** come from the row description (postgres.js `result.columns[i].type`, OID 1700 → `numeric`), replacing `detectPgType`'s sampling (`portal-sql-handle.service.ts:1322-1329`), which stays only for handles that carry no column metadata.
- **Result units:**
  - **Source:** a result column whose row description names a source relation (`columns[i].table`, `columns[i].number`) that is one of the session's entity temp views resolves to that view column's field mapping. It then carries its definition's resolved `unit` and `scale` in the handle schema: `{ name, type, unit: string | null, scale: number | null }`.
  - **Everything else** has `unit: null`.
  - **Verified (slice 8 spike):** postgres.js reports the temp view's OID and attnum for a projected view column, and 0 for a computed one. `describeResultColumns` (`portal-sql.service.ts`) joins them through `pg_attribute`/`pg_class` to `_meta_columns` in a savepoint, in the query's own session, and also names each column's type with `format_type`.
  - **Inline results** carry `numberColumns: { <column>: { unit, scale, currency? } }` for every number column (a computed one with `unit: null`), only when the result has one, so a result without numbers costs no extra tokens. The handle schema carries `currency` beside `unit` only when set; `_meta_columns` projects `unit_currency` for it. A display is built from the label and currency by core's `resultColumnDisplay` (the named part is what follows `"<currency> / "`).
- **Rows** carry numeric values as strings, as today.

### Tools

- **Compute inputs:** no change. The statistical tools already read every value through `Number()` (`AnalyticsService.extractNumericColumn` and the streaming folds), which takes a decimal string. They compute in floats, as before; their outputs carry no unit. (Verified in slice 9; the planned `toFiniteNumber` had no job.)
- **`visualize_d3`:**
  - `CodegenSchemaColumn` gains `unit: string | null; scale: number | null`, taken from the handle schema.
  - A handle column of a number type (`numeric`, `integer`, `bigint`, …), or an inline result's `numberColumns` entry, reaches the codegen as `number`, with its unit and places printed beside it. The block carries `numberColumns` inline.
  - The sandbox hands a number column's values to the program as JS numbers (a chart computes in floats).
  - The sandbox API gains `api.format(columnName, value): string`: the `formatNumber` rule re-stated in the frame (it can't import core), held to `formatNumber` by a parity test (`sandbox-format.test.ts`). A computed float shows at most 6 places when its column names none.
  - `validateProgram` checks syntax and colours only, so `api.format` needs no allowlist.
  - The codegen prompt's example formats the value axis with `api.format`.
- **`DataTableBlock`** (`packages/core/src/ui/DataTableBlock.tsx`) takes `numberDisplays` (core `resultNumberDisplays`, from a handle schema or `numberColumns`) and renders a cell of such a column through `NumberText`. Only a column read from an entity's number column (one with a unit or places) is formatted: a computed one (a sum, `EXTRACT(YEAR …)`) shows as returned, so a year never reads "2,024". `TableWidget` passes it for in-turn, refreshed and persisted tables; inline content and the refresh endpoint's inline response carry `numberColumns`.

### Mapping recommender (decided 2026-12-21)

The connector workflows' column recommender sees each definition's unit and scale, so it can prefer "Area (sq ft)" over a generic number when a header or sample values name a unit. It still only picks an existing definition: proposing or creating one during mapping is out of scope.

- **Spreadsheet path:** `ColumnDefinitionCatalogEntry` (`packages/spreadsheet-parsing/src/interpret/types.ts`) gains optional `unit?: string | null` (the resolved label, such as `"USD / sq ft"`) and `scale?: number | null`. `formatCatalogEntry` (`interpret/llm/prompt.ts`) prints them when set, and the prompt adds one line: when a header or sample values name a unit or currency, prefer a definition with that unit.
- **REST path:** the same two fields on `apps/api/src/adapters/rest-api/classifier.types.ts`'s catalog entry, printed by `classifier.prompt.ts`.
- **Catalog builders:** `layout-plan-interpret.service.ts` `loadCatalog` and the REST classifier's catalog load the org's units once and set `unit` through `resolveColumnUnit`.
- The heuristic (non-LLM) path is unchanged: it matches headers to labels and keys only.

### Number display rule — `packages/core/src/utils/number-display.util.ts` (new)

```ts
export interface NumberDisplay { scale: number | null; unit: ResolvedUnit | null }
/** Locale separators (viewer's locale), exact string input (Intl.NumberFormat v3),
 *  roundingMode "halfEven", fraction digits = scale (or as stored when null).
 *  Currency → style "currency" ("$1,234.50", "€1.234,50" by locale); named → "1,234 sq ft",
 *  percent → "12.5%"; rate → "$12.50 / sq ft". Unparseable → the raw string. */
export function formatNumber(value: string | number, display: NumberDisplay, locale?: string): string;
```

- **`NumberText`** (`packages/core/src/ui/NumberText.tsx`, pure UI): it takes `value` and `display`, and renders `<span>` with `formatNumber`. When the unit is a currency, a visually hidden currency name is added for screen readers, because "$" alone is ambiguous across dollar currencies.
- **`Formatter.number` / `numberWithFormat`** (`apps/web/src/utils/format.util.ts`) are deleted. `Formatter.format(value, "number", { display })` delegates to `formatNumber`, and every caller passes the column's display (`EntityRecordDataTable.component.tsx`, `EntityRecordFieldValue.component.tsx`).
- **`number-format.guard.test.ts`** (web and core, on the `date-format.guard` model) fails CI on `toLocaleString(`, `Intl.NumberFormat` or `.toFixed(` applied to a displayed value outside its `ALLOWED` list. `number-display.util.ts` is allowed; `tier-format.util.ts` (prices) is allowed with a reason.

### Web UI (Storybook sign-off first)

Each item is a `*.component.tsx` on the `XUI` / `X` split, with stories rendering the UI. The UI components are pure:

| Component | File | Stories |
|---|---|---|
| `UnitPickerUI` / `UnitPicker` | `components/UnitPicker.component.tsx` | currency, named unit, rate, none, inline "Add unit" form open, inline create error |
| `NumberColumnSettingsUI` | `components/NumberColumnSettings.component.tsx` | scale set / exact, with unit, scale-change notice ("Stored values will be re-checked") |
| `NumberText` | core `ui/NumberText.tsx` | USD, JPY scale 0, EUR in `de-DE`, sq ft, percent, rate, unitless, exact (scale null), 28-digit value |
| `UnitsTabUI` / `UnitsTab` | `components/UnitsTab.component.tsx` | empty, list, read-only (no `org.write`) |
| `UnitDialogUI` / `UnitDialog` | `components/UnitDialog.component.tsx` | create, rename, key taken, pending |
| `DeleteUnitDialogUI` / `DeleteUnitDialog` | `components/DeleteUnitDialog.component.tsx` | confirm, in use (names + "and 2 more you can't see") |
| `ColumnNumberChangeConfirmUI` (decided 2026-12-21) | `components/ColumnNumberChangeConfirm.component.tsx` | unit change, scale change, both, counts loading, nothing mapped yet |

- **Wiring, after sign-off:**
  - `CreateColumnDefinitionDialog` and `EditColumnDefinitionDialog` render `NumberColumnSettingsUI` for `number` in place of the canonical-format select;
  - `NUMBER_CANONICAL_FORMAT_OPTIONS` is deleted;
  - the Settings view adds a **Units** tab (index in `utils/routes.util.ts`);
  - `api/units.api.ts` provides `sdk.units.list/create/update/remove`, with `queryKeys.units.root` and `onPermissionDenied` on per-object mutations;
  - the scale-change toast reads `revalidation.pendingEntityIds`.
  - **Unit and scale changes confirm first** (decided 2026-12-21). When an edit changes a number column's unit or decimal places, `EditColumnDefinitionDialog` shows `ColumnNumberChangeConfirmUI` before saving, as it does today for a validation-rule change. It names the entities and records the column touches, from `GET /api/column-definitions/:id/impact`, and says what happens: a unit change relabels every value everywhere the column shows and **doesn't convert them**; a scale change re-checks stored values from their source. A column mapped nowhere saves without the step.
- **Dialogs** follow the Form & Dialog Pattern and the Test Checklist.

## Migration

1. **Generated** (`npm run db:generate -- --name exact-decimals-units`): the `units` table, the four column-definition columns, the CHECKs and the index. The CHECKs are added `NOT VALID` and then `VALIDATE`d after the backfill in step 2. There is no destructive DDL.
2. **Data**, in the same migration after the DDL. It maps number definitions' `canonical_format` to scale and unit, then sets `canonical_format = NULL` for every `type = 'number'` row:

   | `canonical_format` | `unit_currency` / `unit_builtin` | `scale` |
   |---|---|---|
   | `$#,##0.00` | USD | 2 |
   | `€#,##0.00` | EUR | 2 |
   | `£#,##0.00` | GBP | 2 |
   | `¥#,##0` | JPY | 0 |
   | `#,##0.00` | — | 2 |
   | `#,##0.000` | — | 3 |
   | `#,##0` | — | 0 |
   | `0.00%` | `percent` | 2 |
   | anything else, or null | — | null |

   Field mappings with `format = 'currency'` or `'precision:N'` set their definition's scale to 2 or N **only when that definition's scale is still null and every such mapping on it agrees**. Their `format` is then set to NULL. Stored `er__` values are not rewritten; they display at the column's scale, and a later revalidation rounds them.

3. **Ordering:** the `units` table is created before the FK column. There is no system-column backfill marker, because no key is added.

## Seed

`SYSTEM_COLUMN_DEFINITIONS` (`services/seed.service.ts:200-249`) drops `canonicalFormat` from the number entries and sets:

| Key | Scale | Unit |
|---|---|---|
| `integer` | 0 | — |
| `decimal` | 2 | — |
| `percentage` | 2 | `percent` |
| `currency` | 2 | USD |
| `quantity` | 0 | — |

Existing orgs get the same values from the migration's mapping. `demo/dataset-manifest.ts:115-189` swaps `currency` formats for definitions with a unit.

## TDD test plan

Run with `npm run test:unit` / `npm run test:integration` from each package, scoped by `--testPathPattern` (never raw jest).

### Core (`packages/core`)

- `__tests__/utils/decimal.util.test.ts`:
  - `0.1 + 0.2` → `"0.3"`;
  - half-even (2.345 → 2.34, 2.355 → 2.36, -2.345 → -2.34);
  - `1e21`, `-0`, 28 vs 29 integer digits, `NaN`/`Infinity` → null. (~14)
- `__tests__/registries/units.test.ts`: ISO list sanity (USD 2, JPY 0); no built-in key collides with a lowercase ISO code. (~4)
- `__tests__/models/unit.model.test.ts`: `resolveColumnUnit` gives currency, named, rate, org unit, or null; a missing org unit gives null. (~6)
- `__tests__/utils/number-display.util.test.ts`: every row of the display rule, plus `de-DE` separators, exact 20-digit string and halfEven display. (~12)
- `__tests__/ui/NumberText.test.tsx`: renders, hidden currency name, axe. (~3)
- `__tests__/contracts/column-definition.contract.test.ts` and `units.contract.test.ts`: superRefine rules, strictness, suffix length. (~10)
- `__tests__/number-format.guard.test.ts`. (~2)

### API (`apps/api`)

- `__tests__/utils/coercion.util.test.ts`: decimal strings out; scale rounding; float inputs (`0.1`, `1234.5`); EU strings; `"10 HP"` still an error; too-large. (~14)
- `__tests__/services/normalization.service.test.ts`: passes the definition's scale; the over-scale value is stored rounded. (~3)
- `__tests__/services/wide-table-statement.cache.test.ts`: numeric read expression is `to_jsonb(...::text)`. (~2)
- `__tests__/__integration__/db/repositories/units.repository.integration.test.ts`: org scoping, unique key. (~3)
- `__tests__/__integration__/services/unit.service.integration.test.ts`: create, reserved and taken keys, limit, in-use refusal with `hiddenCount`, delete racing an attach (lock). (~8)
- `__tests__/__integration__/routes/units.router.integration.test.ts`: authorization matrix (`org.write` vs column creator vs plain member), cross-org 404, 409 shapes. (~10)
- `__tests__/__integration__/routes/column-definition.router.integration.test.ts` (extend):
  - unit and scale create/patch;
  - non-number refusal; unknown org unit 400;
  - scale change enqueues revalidation and reports `pendingEntityIds` when refused;
  - unit change enqueues nothing. (~8)
- `__tests__/__integration__/services/exact-decimals.integration.test.ts`:
  - import records `0.1` and `0.2`, then `SUM` through `sql_query` returns `"0.3"`;
  - the record API returns decimal strings;
  - revalidation after a scale change rounds stored values half-even. (~4)
- `__tests__/__integration__/services/portal-sql-units.integration.test.ts`:
  - `_meta_columns` scale and unit;
  - a projected column carries `"USD / sq ft"`;
  - `SUM(usd)` is unitless, and `usd + eur` returns a value, unitless and not refused;
  - result type `numeric`. (~6)
- `__tests__/services/field-mapping-validation.service.test.ts`: retired formats 400; `eu` ok. (~3)
- Migration: `__tests__/__integration__/db/exact-decimals-migration.integration.test.ts` seeds pre-migration rows and asserts the mapping table, the mapping-format fold-in, and the cleared `canonical_format`. (~6)
- Tools: `visualize-d3.tool.test.ts` (schema unit and number type), compute-input conversion. (~4)

### Web (`apps/web`)

- `__tests__/UnitPicker.test.tsx`, `NumberColumnSettings.test.tsx`, `UnitsTab.test.tsx`, `UnitDialog.test.tsx`, `DeleteUnitDialog.test.tsx`: the Dialog Test Checklist, axe on each. (~40)
- `__tests__/format.util.test.ts`: `Formatter.format` delegates; the old pattern tests are removed. (~4)
- `__tests__/record-field-serialization.util.test.ts`: strings preserved, invalid rejected. (~4)
- `__tests__/CreateColumnDefinitionDialog.test.tsx` / `EditColumnDefinitionDialog.test.tsx`: number settings replace the format select. (~6)
- `__tests__/number-format.guard.test.ts`. (~2)

**Totals ≈ 205 cases.**

## Acceptance criteria

- [ ] 0.1 + 0.2 summed over records (`sql_query` `SUM`) is exactly `0.3`, and the record API returns `"0.1"`/`"0.2"`.
- [ ] A value with more places than its column's scale is stored rounded half-even, the same through import, sync, record edit and agent write.
- [ ] A rent column in USD / sq ft shows "$12.50 / sq ft" (locale separators) in the records table, record detail, edit field, agent tables and a D3 chart axis.
- [ ] Summing a USD column returns an exact total, and `_meta_columns` tells the agent the column is USD; the total itself, like `usd_col + eur_col`, is unitless (D7), neither refused nor labelled with a guessed unit.
- [ ] An org unit can be added from a column's unit picker by someone who can create columns. Renaming and deleting units on Settings → Units needs `org.write`. Deleting a unit in use is refused, naming the columns.
- [ ] Changing a populated column's scale re-coerces its values, and writes to its entities 409 while that runs. A unit change re-labels instead.
- [ ] Existing number columns keep their currency and decimals after the migration.
- [ ] Product has signed off the stories, and the shipped screens match them.

## Risks & rollback

- **Contract change for record values (number → string).** Any consumer doing arithmetic on `normalizedData` breaks quietly by string concatenation. Mitigations: type-check plus a grep of web/core for `Number(`/arithmetic on record values in the implementation slice; the integration test pins the string. Rollback: revert the `readValueExpr` change alone; storage is unchanged.
- **Display-only rounding of legacy values.** Values stored before the migration with more digits than the new scale display rounded until revalidated. This is a recorded downgrade: storage is exact, only display rounds, and Revalidate is available.
- **Swallowed re-coerce.** Mitigated by `pendingEntityIds` and the warning toast (decision 7).
- **Bundle size:** `big.js` is about 6 KB min; it runs `lint:web-bundle`. If the budget fails, raise it with the reason in the commit.
- **Migration:** expand-only, with `NOT VALID` then `VALIDATE` constraints. A bad mapping is fixed by a forward migration. The mapping covers every pattern the UI and seed ever offered. Any other pattern loses only a display string that never affected coercion; the migration test pins the mapping.
- **Fail mode:** coercion fails closed per record (record error); nothing fails on units.

## Files touched

- **Core, new:** `utils/decimal.util.ts`, `utils/number-display.util.ts`, `registries/units.ts`, `models/unit.model.ts`, `contracts/units.contract.ts`, `ui/NumberText.tsx`, plus tests and the guard.
- **Core, edited:**
  - `models/column-definition.model.ts`, `contracts/column-definition.contract.ts`, `ui/DataTableBlock.tsx`, `package.json` (`big.js`);
  - `content/glossary.util.ts` (Unit, Scale), `content/faq.util.ts` (mixed currencies → computed column), `content/troubleshooting.util.ts` (retired mapping formats; a result with no unit);
  - `registries/builtin-toolpacks.ts` (the `sql_query` mirror).
- **API, new:** `db/schema/units.table.ts`, `db/repositories/units.repository.ts`, `services/unit.service.ts`, `utils/unit-lock.util.ts`, `routes/units.router.ts`, the migration, and tests.
- **API, edited:**
  - `db/schema/column-definitions.table.ts`, `zod.ts`, `type-checks.ts`;
  - `utils/coercion.util.ts`, `services/normalization.service.ts`, `services/field-mapping-validation.service.ts`;
  - `db/repositories/wide-table.repository.ts`, `services/wide-table-statement.cache.ts`;
  - `routes/column-definition.router.ts`, `services/revalidation.service.ts`;
  - `services/portal-sql.service.ts`, `services/portal-sql-handle.service.ts`;
  - `tools/compute-input.util.ts`, `services/analytics.service.ts`, `tools/portfolio-metrics.tool.ts`, `tools/var-cvar.tool.ts`, `tools/visualize-d3.tool.ts`, `prompts/visualize-d3.prompt.ts`, `tools/sql-query.tool.ts`;
  - `prompts/system.prompt.ts` (`:539-542` currency guidance, `:1164` `_meta_columns`), `__tests__/services/agent-prefix.budgets.ts`;
  - `constants/api-codes.constants.ts`, `config/swagger.config.ts`, `__tests__/config/route-authorization.map.ts`;
  - `services/seed.service.ts`, `demo/dataset-manifest.ts`.
- **Web:**
  - new: the six components above and their tests and stories, and `api/units.api.ts`;
  - edited: `api/sdk.ts`, `api/keys.ts`, `utils/format.util.ts`, `utils/column-definition-form.util.ts`, `utils/record-field-serialization.util.ts`, `components/DynamicRecordField.component.tsx`, `components/CreateColumnDefinitionDialog.component.tsx`, `components/EditColumnDefinitionDialog.component.tsx`, `views/Settings.view.tsx`, `utils/routes.util.ts`, `modules/D3Widget/` (the `api.format` bridge), `EntityRecordDataTable.component.tsx`, `EntityRecordFieldValue.component.tsx`.
- **Docs:** `apps/web/CLAUDE.md` (the number display rule beside the date rule), `packages/core/CLAUDE.md` (pointer row), and `release-notes/unreleased/1349-exact-decimals-units.md` (`kind: feature`).

## Next step

`/plan 1349` writes `docs/EXACT_DECIMALS_CURRENCY_UNITS.plan.md`, about 10 TDD slices on this branch:

1. Core decimal util and unit registry.
2. Core display rule, `NumberText` and the guard.
3. Pure-UI components and stories → **product sign-off gate**.
4. Column-definition fields, the `units` table and the migration.
5. `/api/units` and `UnitService`.
6. Exact coercion, validation and the scale-change re-coerce.
7. Decimal-string reads and the web record field.
8. `sql_query` metadata and result units.
9. Tools and charts.
10. Wiring the signed-off UI, plus docs and prompts.
