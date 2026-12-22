# Exact decimals, currency codes and units — Discovery

**Issue:** [EnterpriseBT/portal-ai#1349](https://github.com/EnterpriseBT/portal-ai/issues/1349)

**Why this exists.** A number in Portal passes through a JS float at least twice: once when it is coerced on the way in (`currency` rounds with `parseFloat(num.toFixed(2))`), and once when a record is read back out (the wide-table row is rebuilt as jsonb and parsed into a JS number). Sums drift by fractions of a cent, and a value carries no record of what it measures: "currency" today is a definition key with a hard-coded `$` display pattern. #1370 (the platform SQL function library) builds on exact, unit-aware numbers, so this ships to main on its own ahead of it.

This is the ticket that makes a number column an **exact quantity with a declared scale and unit**, from ingest to storage, read, aggregate and display. The unit describes the data; it never polices what a user does with it.

## The current shape

### Declaring a number column

| Piece | Location | Note |
|---|---|---|
| Column types | `packages/core/src/models/column-definition.model.ts:17-32` | One `number` type; no decimal/integer/money type |
| Column definition fields | `column-definition.model.ts:56-69` | `type`, `validationPattern`, `canonicalFormat` (free text), `system`, `geoRole`. No scale, no unit |
| Seeded number definitions | `apps/api/src/services/seed.service.ts:200-249` | `integer` `#,##0`, `decimal` `#,##0.00`, `percentage` `0.00%`, `currency` `$#,##0.00`, `quantity`: all `type: "number"`, the "currency" is the `$` in a pattern |
| Mapping-level coercion format | `apps/api/src/db/schema/field-mappings.table.ts:44` | `currency`, `precision:N`, `eu`/`,`; never validated for numbers (`field-mapping-validation.service.ts:118-130`) |
| Editor | `apps/web/src/components/CreateColumnDefinitionDialog.component.tsx`, `EditColumnDefinitionDialog.component.tsx`; `utils/column-definition-form.util.ts:49-58,116-127` | Fixed `NUMBER_CANONICAL_FORMAT_OPTIONS` list (USD, EUR, GBP, JPY, decimals); no `XUI`/`X` split yet |
| Routes | `apps/api/src/routes/column-definition.router.ts` POST `:417`, PATCH `:598`, DELETE `:1128` | DELETE already refuses with `COLUMN_DEFINITION_HAS_DEPENDENCIES`; type change refused `:681` |

A column definition is org-level and shared. Wide-table columns are keyed per `(connector_entity, field_mapping)` with the definition id alongside (`apps/api/src/db/schema/wide-table-columns.table.ts:29-47`). Unit and scale belong to the definition: it is the thing that says what a column measures.

### The float hops

| Hop | Location | Representation today |
|---|---|---|
| Coerce | `apps/api/src/utils/coercion.util.ts:45-94` (`coerceNumber`, `applyNumberFormat`) | `Number(str)`, strict literal regex (#968); `toFixed` rounds in binary, not half-even; strips `$€£¥` and drops the currency |
| Single choke point | `NormalizationService.normalizeWithMappings` (`services/normalization.service.ts:138`) | Every writer funnels here: layout-plan commit (`layout-plan-commit.service.ts:899,964`), REST sync (`adapters/rest-api/rest-api.adapter.ts:1151`), record routes (`entity-record.router.ts:779,1010`), batch/bulk writes, agent record tools, revalidation |
| Sources | `packages/spreadsheet-parsing/src/workbook/types.ts:8`; REST `JSON.parse` | XLSX and JSON numbers arrive as floats; CSV as strings |
| Store | `wide-table.repository.ts:93-161` (`wideValueExpr`) → `er__` column | `numeric`, unconstrained (`wide-table-reconciler.service.ts:68-98`): **storage is already exact** |
| Raw | `entity_records.data` jsonb (`entity-records.table.ts:52`) | Source payload as sent; the re-coerce source |
| Read | `wide-table-statement.cache.ts:68-128,173,359-367` → `entity-records.repository.ts:850,1018` | `jsonb_build_object` turns `numeric` into a jsonb number → JS float |
| Direct SQL | `apps/api/src/db/client.ts:32-37` (no type parsers) | `numeric` and `SUM()` already come back as **strings**; relied on at `portal-sql-view.util.ts:193`, `portal-sql-order.util.ts:167`, `bulk-transform.service.ts:421` |
| Web edit | `apps/web/src/utils/record-field-serialization.util.ts:74-86,227` | Form → JS number; `<TextField type="number">` (`DynamicRecordField.component.tsx:168-189`) |
| Web display | `apps/web/src/utils/format.util.ts:73-103` (`Formatter.number`, `numberWithFormat`) | Scrapes `$` and decimals from `canonicalFormat`, `toLocaleString()`; agent `DataTableBlock.tsx:432` renders `String(v)` |

### Aggregation and charts

- `sql_query` runs over temp views on the `er__` columns (`services/portal-sql.service.ts:419-481`); `SUM` is exact in Postgres but nothing knows units. `detectPgType` (`portal-sql-handle.service.ts:1322-1329`) labels the returned numeric strings `text`. `_meta_columns` (`portal-sql.service.ts:1860-1890`) does not project `canonical_format`, though `system.prompt.ts:1164` tells the agent to honour it (an existing gap).
- Compute tools (`tools/compute-input.util.ts`, `services/analytics.service.ts:601,684,955-975`, `portfolio-metrics.tool.ts`, `var-cvar.tool.ts`) take rows as `Number(...)`.
- Charts are model-written D3 (`tools/visualize-d3.tool.ts`, sandbox `apps/web/src/modules/D3Widget/`). Column metadata is `{name,type}` only (`prompts/visualize-d3.prompt.ts:11-14,241-243`), and `inferType` (`visualize-d3.tool.ts:65-72`) calls numeric strings `"string"`.
- No metric concept exists yet; curated views only filter.

### Re-coercion, locks, org catalogues

- **Re-coerce path exists:** the `revalidation` job re-normalises from raw `data` into the wide table under the entity's job lock (`queues/processors/revalidation.processor.ts:72`), enqueued by `RevalidationService.enqueueAfterEdit` from the column-definition PATCH when `canonicalFormat`/`validationPattern` change (`column-definition.router.ts:799-830`).
- **Two locks:** `withEntityLock` (`db/advisory-lock.util.ts:51`, DDL only) and `JobLockService` (`services/job-lock.service.ts`, scopes `JOB_LOCK_SCOPES` at `packages/core/src/models/job.model.ts:986`).
- **Org catalogue precedent: period sets (#1350).** Table + references table (`db/schema/period-sets.table.ts`, `period-set-references.table.ts`), routes checking `org.write` (`routes/period-sets.router.ts:294,390,467`), audited `period_set.*`, and delete refused `409 PERIOD_SET_IN_USE` with `{referrers:[{type,id,name}], hiddenCount}` (`services/period-set.service.ts:295-340`, `packages/core/src/contracts/period-sets.contract.ts:112-122`). Web: `CalendarTabUI`/`CalendarTab` on `views/Settings.view.tsx:174-184,273`.
- **Display-rule precedent: #1407.** `packages/core/src/utils/date-display.util.ts` + `DateTimeText`/`CalendarDateText`, rule text in `apps/web/CLAUDE.md`, guarded by `date-format.guard.test.ts` (web and core).
- No unit or currency-code concept exists anywhere (`period-set.model.ts:211`'s "unit" is a period length).

## The design space

### Decision 1 — Where unit and scale live

**A. On the column definition.** `scale` and `unit` become definition fields, next to `type`. **B. On the field mapping.** Per-entity, like `format`. **C. Both**, mapping overriding.

| | A | B | C |
|---|---|---|---|
| Matches "what the column measures" | Yes | Per-entity drift | Two sources of truth |
| Revenue in USD and EUR entities | Two definitions | One definition | One definition |
| Existing display reads it | Yes (`canonicalFormat` is here) | No | Partly |

**Lean: A.** A definition is the shared meaning of a column; a EUR revenue column is a different definition. The mapping's `format` shrinks to a parse hint (`eu` separators). Its `currency` and `precision:N` values are retired with no alias, because the definition's scale replaces them.

### Decision 2 — Currency per column or per record

**A. Per column only.** **B. Per column, or per record from a sibling field:** a definition's unit is either fixed, or "currency per record", where the entity's mapping names a sibling text field holding an ISO 4217 code. **C. Every number carries its own unit in storage** (composite value).

How other platforms split:

- **Currency per record only where conversion is owned.** Salesforce and HubSpot multi-currency, and accounting systems (QuickBooks, Xero, NetSuite), store a code per record because they also keep a home currency and dated exchange rates, and convert before any roll-up.
- **Per field or measure everywhere else.** Spreadsheets, Airtable, Notion and BI tools (Looker, Power BI, Tableau) treat currency as a format. They expect data to arrive in one unit, normalised upstream.

Conversion is out of scope here, so Portal sits in the second group.

| | A | B | C |
|---|---|---|---|
| Multi-currency source data | Cleansed by the user (below) | Stored mixed | Stored mixed |
| Correct without conversion | Yes | Only per currency | Only per currency |
| Storage change | None | One validated code column | Every number column |

**Decided: A** (2026-12-21). A column mixing currencies is a data-quality problem that no platform heuristic resolves accurately. Making the data consistent is the user's job, as it is in every analysis tool that doesn't own exchange rates. Source data shaped as `value` + `currency code` is imported as a number column and a text column. To cleanse it in the platform, the user writes a conversion formula over the rows it applies to, for example `value * 1.08` where `currency_code = 'EUR'`, as a computed column (#1375/#1377), into a column whose unit is the target currency. Named units are per column for the same reason.

### Decision 3 — The unit's shape

**A. Flat:** a currency code or a named unit; `$/sqft` is an org unit named "$/sqft". **B. Rate:** currency, named unit, or currency per named unit (`USD / sqft`).

**Lean: B.** "$/sqft" is still a USD value, and it displays and labels as "USD / sqft" distinct from EUR/sqft. A flat name hides that and forces one org unit per currency. The denominator is a named unit only, with no unit algebra (conversion is out of scope).

### Decision 4 — Catalogue model

**A. All units as org rows**, seeded per org (needs the `backfill:system-column` style migration). **B. Static core registry** for ISO 4217 and built-in named units (sqft, m², hours, FTE, seats, percent), plus an org `units` table for org additions, on the period-set pattern (`org.write`, audit, `UNIT_IN_USE` 409 with `referrers` + `hiddenCount`).

**Lean: B.** Built-ins ship with the release rather than per-org seeding, and the org table follows a pattern that is already reviewed. Inline creation from the column's unit picker is authorised by the column-write check, and the settings tab (rename/delete) by `org.write`, as the PRD answers. A new `unit` resource type needs no migration (`permission.model.ts:41-47`).

### Decision 5 — Scale enforcement and re-coercion

**A. `numeric(p,s)` columns.** Postgres enforces scale, but rounds half away from zero, and a scale change is `ALTER … TYPE` (a rewrite under the DDL lock). **B. Unconstrained `numeric`, scale enforced at the coerce choke point**, rounding half-even in a decimal library. A scale change enqueues revalidation, which re-coerces from raw `data` under the job lock.

| | A | B |
|---|---|---|
| Rounding rule the PRD asks for | Would be wrong if hit | Half-even |
| Widening scale recovers digits | No (already rounded) | Yes (raw has them) |
| Fits existing re-coerce path | No (DDL) | Yes (`enqueueAfterEdit`) |
| DB-side guarantee | Yes | Coercion is the only writer to `er__` |

**Lean: B.** Every writer already funnels through `normalizeWithMappings`. A unit change is a relabel and needs no job.

### Decision 6 — Wire representation

**A. Decimal strings everywhere** a number column's value crosses a boundary: the record API (`readValueExpr` emits `to_jsonb(col::text)`), tools, `sql_query` rows, and web forms. Arithmetic in JS uses one decimal library (`decimal.js`-class) in core. **B. Numbers on the wire, strings only in SQL.**

**Lean: A.** B keeps the float hop the ticket exists to remove. Sources that hand us floats (XLSX, JSON) enter via `String(n)`: the shortest round-trip decimal, so `0.1` stays `"0.1"`. This is a contract change for every web and tool consumer of record values, and `Number(...)` sites in compute tools (statistics, not money) convert explicitly.

### Decision 7 — Units in queries, and what happens on a mix

With one unit per column (D2), a mix can only arise when a user or the agent **combines columns** with different units: `usd_col + eur_col`, a `UNION` of the two, or a tool fed both.

**A. A quantity type in the SQL sandbox.** Unit-bearing columns are exposed in `sql_query` temp views as a composite type that raises `UNIT_MISMATCH` on mixed arithmetic. **B. Refuse in the platform's own aggregates.** #1370 functions and tools that take named columns refuse a mix; raw SQL doesn't. **C. Units are descriptive metadata only.** Nothing refuses. A result carries a unit only when the platform knows it: every input shares that unit. Otherwise it carries none, and the platform never guesses one.

| | A | B | C |
|---|---|---|---|
| Blocks a mix | Everywhere | In platform functions and tools | Nowhere |
| Assumes intent | Yes | Yes | No |
| Agent SQL ergonomics | One cast to learn | Invisible | Invisible |
| Build cost | Sandbox type, operators, aggregates | A check per function and tool | Metadata and result-unit derivation |

**Decided: C** (2026-12-21). Users are responsible for their data and the operations they run over it. Mixing units is rarely useful, but refusing it means the platform is guessing at intent: a "USD" column may hold values already converted, or a user may add two columns on purpose. The platform's job is to keep numbers exact and to label them honestly. It never refuses on the strength of the label, and never invents a label.

Result units, from where the platform can know them:
- **Directly projected columns:** Postgres's row description names each output column's source table and column, through the postgres.js result's `columns`. The spec verifies the driver field.
- **Platform functions:** #1370's registry declares how a function's result unit follows from its inputs (e.g. SUM keeps its input's unit). Inputs with different units give a unitless result.
- **Any other expression** is unitless.

**A declared unit always wins.** Derived units are only a default for ad-hoc results. A unit declared on a column, including a computed column (#1375/#1377, whose definition carries its own unit), overrides anything derivation would give. This matches the usual pattern: Power BI measure formats, Looker's `value_format` and Airtable formula-field formatting all let the user's declaration win. It deliberately doesn't copy the spreadsheet habit of inheriting the first operand's format, which labels `$A1 + €B1` as dollars.

### Decision 8 — Display

**A. One number display rule on #1407's pattern:** core `number-display.util.ts` (`Intl.NumberFormat`: currency style for codes, suffix for named units, `currency / unit` for rates, the browser locale's separators, the column's scale), a `NumberText` component, and a guard test against stray `toLocaleString`/`toFixed` on values. **B. Extend `Formatter.numberWithFormat`.**

**Lean: A.** B keeps scraping patterns out of `canonicalFormat`. For number definitions, `canonicalFormat` is replaced by scale + unit, migrated (`currency` → USD scale 2, `decimal` → 2, `integer`/`quantity` → 0, `percentage` → unit percent scale 2) and dropped.

## Tradeoff comparison

|  | D1 definition | D2 per-column currency | D3 rates | D4 registry + org table | D5 coerce-time scale | D6 decimal strings | D7 units as metadata | D8 display rule |
|---|---|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Migration | Backfill from `canonicalFormat` | — | — | Org table | — | — | `_meta_columns` projection | Drop number `canonicalFormat` |

## Recommendation

1. A number column definition declares `scale` (0–12) and an optional `unit`, one per column: a currency (ISO 4217), a named unit, or a currency per named unit. Mixed-currency source data is cleansed by the user, for example with a conversion formula in a computed column.
2. ISO 4217 and built-in named units ship as a static core registry. Org units live in an org `units` table on the period-set pattern: created inline from the unit picker (column-write) or on a Units settings tab (`org.write`), audited, and delete refused `409 UNIT_IN_USE` naming referrers.
3. Coercion produces a decimal string rounded half-even to the column's scale. It uses one decimal library and is the only writer of `er__` values. The mapping's `currency`/`precision:N` formats are retired; `eu` stays as a parse hint.
4. A scale change enqueues revalidation (job-locked) to re-coerce from raw data. A unit change relabels.
5. Number values cross every boundary as decimal strings: record API, tools, `sql_query` rows, web forms.
6. Units are descriptive metadata, and nothing refuses a mix:
   - `_meta_columns` projects scale and unit.
   - A directly projected result column carries its source column's unit, and a #1370 function's result carries the unit its registry rule derives.
   - A unit declared on a column (computed columns included) always overrides a derived one.
   - Inputs with different units, or any other expression, give a unitless result: labelled honestly, never guessed, never refused.
7. One core number display rule (`number-display.util.ts`, `NumberText`, guard test) formats every surface. `visualize_d3`'s schema carries scale and unit, and the codegen prompt formats axes from them.
8. The pure-UI pieces are built first with stories for product sign-off: unit picker, scale field, `NumberText` variants (including unitless), Units settings tab.

## Open questions

1. **A built-in conversion function?** You can cleanse in the platform with a plain multiplication in a computed column, filtered to the rows that need it. A `CONVERT(value, rate)` adds nothing over `value * rate`, and a function worth having looks the rate up, which needs the exchange-rate tables this ticket excludes. **Lean: no function here.** A Help FAQ/troubleshooting entry ("my data mixes currencies") shows the computed-column pattern. A rate-table conversion function is the out-of-scope follow-up.
2. **Should the agent comment when a user's request combines different units?** **Lean: no rule beyond labelling.** The agent sees each column's unit in `_meta_columns` and reports results with the units they carry. Adding a warning would be the platform second-guessing the user, which D7 rules out.
3. **Precision ceiling.** Unconstrained `numeric` has none. **Lean: refuse values above 28 significant integer digits at coerce,** so a runaway source can't store unbounded strings.
4. **Raw floats already stored in `data`.** XLSX/JSON numbers beyond about 15 significant digits were lost at the source parse. **Lean: accept.** Money and measures fit in 15 digits, and re-coercion can't recover what the source parser dropped.
5. **Compute tools (statistics, VaR).** **Lean: they keep floats internally,** converting from strings explicitly. Their outputs carry a unit only when all inputs share one.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: a scale change rides the existing revalidation job and job lock (writes 409 while it runs). Unit delete takes an advisory lock like period sets, so a concurrent column save can't attach a unit mid-delete.
- **Accuracy & auditability.** Lean: this is the accuracy fix. Raw `data` stays the record of truth that re-coercion derives from, and unit CRUD is audited.
- **Failure modes.** Lean: fail closed on bad data, never on intent. An unparseable value is a record error, and a mixed-unit result comes back unitless (D7), not refused or mislabelled.
- **Scale & unbounded growth.** Lean: re-coercion is the existing batched revalidation, paged. Decimal-string payloads are slightly larger than floats, which is negligible.
- **Multi-tenancy.** Lean: org units are org-scoped rows behind RLS-equivalent org filters, and built-ins are global read-only.
- **Contract stability.** Lean: the unit field is shaped so conversion (exchange rates, unit algebra) plugs in later as #1370 functions with a unit rule, without re-plumbing columns. If per-record currency is ever needed, it arrives with conversion, as it does on the platforms that offer it.
- **Data lifecycle.** N/A because nothing here is windowed or retained differently. A deleted entity's columns release their unit references with it.

## What this doesn't decide

- Currency conversion, exchange-rate tables and unit conversion (out of scope per the issue), and with them per-record currency (D2).
- The computed columns used to cleanse mixed-currency data (#1375/#1377). This ticket only documents the pattern.
- Metrics: no metric concept exists yet. Metrics derive result units the same way when their tickets land.
- #1370's function library, which builds on the unit metadata and declares how each function's result unit follows from its inputs, rather than being shaped here.
- Unit translation and localisation of named-unit labels (labels are org-entered text).

## Next step

`/spec 1349` writes `docs/EXACT_DECIMALS_CURRENCY_UNITS.spec.md`: the definition fields, unit registry and `units` contract, coercion rules, wire format, unit metadata and result-unit derivation, display rule and migrations. `/plan 1349` slices it roughly as follows:

1. Storybook pure-UI components for sign-off.
2. Core unit registry and decimal/display utilities.
3. Definition fields and migration.
4. Exact coercion and re-coerce on scale change.
5. Decimal-string reads.
6. The org `units` table and routes.
7. Unit metadata in `sql_query` and `_meta_columns`.
8. Result units in tools, charts and agent contract docs.
9. Wiring the signed-off UI.
