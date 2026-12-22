# Platform SQL function library — Discovery

**Issue:** [EnterpriseBT/portal-ai#1370](https://github.com/EnterpriseBT/portal-ai/issues/1370)

**Why this exists.** A formula can only be as expressive as the functions it can call. Today the financial maths a CRE analyst needs (PMT, NPV, IRR, XIRR, depreciation, bonds) lives only in the Financial built-in pack as agent tools. A tool takes one array of cash flows per call, so it can't run per row inside a query, and it is a Plus-tier pack. The `sql_query` allowlist has Postgres' own math and text functions, but no spreadsheet-named library, no business ratios and no way into the fiscal calendar #1350 just shipped. #1350 deliberately exposed no SQL surface. Its `period_set_references` table and `PeriodSetReferenceService` were written for this ticket and have no callers yet.

This is the function library that `sql_query`, pin summaries, curated views and later formulas (#1371) all call by one name. It comes with a core registry that type-checks, autocompletes, documents and lets the agent find those functions. It replaces the Financial pack, so no tool and function can disagree.

## The current shape

### The SQL gate

| Piece | Location | Note |
|---|---|---|
| Parser | `apps/api/src/services/portal-sql-parse.util.ts:16,241` | `libpg-query` (Postgres 17 grammar, WASM). `parsePortalSql` collects relations and `FuncCall` **names only**: no arity, argument types or literals (`:151-167`). |
| Allowlist | `portal-sql-parse.util.ts:287-445` (`PORTAL_SQL_ALLOWED_FUNCTIONS`), `:461` (PostGIS) | A flat `Set<string>`. `assertFunctionsAllowed` (`:613`) refuses schema-qualified calls and any unlisted name. It already lists `round`, `ceiling`, `floor`, `abs`, `mod`, `power`, `upper`, `left`, `right`, `trim`, `replace`, `concat`, `stddev`, `variance` and `percentile_cont`. |
| Regex deny-lists | `portal-sql-validation.util.ts:65,112,150` | `RESERVED_VERBS` (whole word: REPLACE, SET, CALL, DO…) and `pg_\|lo_\|dblink\|query_to_` prefixes, run with literals masked. **`replace()` is allowlisted but blocked by `REPLACE`.** None of the new names collide (checked). |
| Table functions | `__tests__/services/portal-sql-validation.util.test.ts:228` | `FROM generate_series(…)` already passes. A `RangeFunction` adds a function name, not a relation. |
| Execution errors | `portal-sql.service.ts:2816` (`translateExecutionError`) | Translates 42P01/42703/57014/25006. **42883 (no such function / argument types) reaches the agent raw.** |
| Session | `portal-sql.service.ts:666-700` (`openSqlSession`) | `DISCARD TEMP`, a 30s timeout, the org time zone, one temp view per granted view plus the `_meta_*` views, then `SET LOCAL ROLE portalai_sql_reader` and read-only. **No `search_path` is set anywhere.** |
| Reader role | `apps/api/drizzle/0118_portal-sql-reader-role.sql` | NOLOGIN; `USAGE ON SCHEMA public` only. Provisioning raises a NOTICE rather than failing when the role is absent. |
| Other gate callers | map tiles `portal-map-tile.service.ts:1200`, dissolve `dissolve-precompute.processor.ts:246`, viewer sources `viewer-source.service.ts:107`, pin definer change `pin-definer-change.service.ts:305`, bulk transform `bulk-transform.service.ts:42`, `transform-entity-records.tool.ts:259`, curated-view filter `curated-view-filter-sql.util.ts:421,450` | The curated-view filter has its own node allowlist and a `SET_RETURNING_FUNCTIONS` list (`:242-272`) that refuses table functions in a filter. |

### #1350 period sets and #1349 decimals

| Piece | Location | Note |
|---|---|---|
| Tables | `drizzle/0158_period-sets.sql` | `period_sets` (key, kind, definition, `is_fiscal_year`); materialized `period_set_periods` (ordinal, fiscal_year, name, start/end, index on org+set+dates); `period_set_references` (PK set+referrer, FK `RESTRICT`). |
| Built-ins | `packages/core/src/utils/period-set.util.ts:90` | `fiscal_year`, `calendar_year`, `calendar_quarter` and `calendar_month` are generated in TypeScript, **not stored**. `fiscal_year` resolves to the `is_fiscal_year` set, else `calendar_year` (`period-set.service.ts:396-410`). |
| Usage record | `services/period-set-reference.service.ts:43,77` | `replaceForReferrer` / `removeForReferrer` take the per-org lock and skip reserved keys. Referrer types: `pin`, `curated_view`, `period_set`. Delete answers 409 `PERIOD_SET_IN_USE` (`period-set.service.ts:295-344`). |
| Saves | pin `routes/portal-results.router.ts:259-283` → `portal-result-pin.service.ts:89` (**no transaction**); curated view `curated-view.service.ts:615-720,749-840` (transaction + `lockEntities`) | Neither registers period-set references yet. |
| Decimals | `wide-table-reconciler.service.ts:74`, `portal-sql.service.ts:151-160` | `number` → `numeric`. postgres-js returns strings. `describeResultColumns` gives computed columns `unit: null`. |

### Registries and Help

| Piece | Location | Note |
|---|---|---|
| Registry precedent | `packages/core/src/registries/units.ts:45-73` | Frozen array, private `Map`, `findX()`, a Zod refine schema. Exported via `registries/index.ts`, consumed by the API through dynamic import (`tools.service.ts:626`). |
| Help search | `packages/core/src/content/help-search.util.ts:24,49,78,168,295` | `HelpSurface = faq\|glossary\|troubleshooting`, BM25 with aliases at 3× and a body-only floor of 3.25 that "rises as the corpus grows". |
| `platform_help` | `apps/api/src/tools/platform-help.tool.ts:19,44` | `ENTRY_ID` regex hard-codes the three surfaces. |
| Lookup precedent | `apps/api/src/tools/period-lookup.tool.ts`, commit `629f3172` | A system tool: `tool-capabilities.ts:47` (`alwaysAvailable`, free), `tools.service.ts:244,647`, `tool-phase-labels.ts:36`, `system.prompt.ts:1161`, `agent-prefix.budgets.ts:69`. It answers a miss with the known names. |
| Value types | `models/column-definition.model.ts:22-37` | `ColumnDataTypeEnum`; number columns carry `scale` and unit. |

### The Financial pack

| Piece | Location |
|---|---|
| Tools | `apps/api/src/tools/{tvm,npv,irr,xnpv,xirr,depreciation,amortize,bond-math,var-cvar,portfolio-metrics,technical-indicator}.tool.ts`, over `AnalyticsService` (`analytics.service.ts:2124-2894`, npm `financial` at `:30`) |
| Registration | `builtin-toolpacks.ts:38,582-849,2395-2432,2739`; `tier-catalog.ts:204`; `station-data-packs.ts:22`; `tool-phase-labels.ts:65-76`; `tools.service.ts:65-74,262-272,806-831`; `system.prompt.ts:308,453-460`; `agent-prefix.budgets.ts:95-98` |
| Stored state | `station_toolpacks.builtin_slug` (free text); `tiers.builtin_toolpacks` jsonb (backfilled by `0069`). A stale slug degrades quietly (`entitlement.service.ts:119-131`), but it leaks a raw "financial" label into the site plan table (`site-config.service.ts:101`). Precedent: `0135_retire-deleted-station-toolpacks.sql`. |
| Transcripts | Raw tool calls and results are stored and hidden (`PortalMessage.component.tsx:110-118`). Replay passes `toolName` through. **Stored `technical_indicator` data-table blocks carry `pipeline.transform`, and viz refresh re-runs it** (`portal-viz-refresh.service.ts:399-415` → `transform-fold.ts:49-55` throws on an unknown kind). |
| Copy | `apps/site/src/pages/features.astro:88`, `site-config.fixture.json:107,209,318`, `faq.util.ts:476`, `glossary.util.ts:323,332`, `docs/DEMO_ORG.runbook.md:126-142`, `docs/TIER_PRICING_MODEL.md:271,275`, demo `demo-data.ts:470,737` |

## The design space

### Decision 1 — Where the functions live and how a call finds them

Qualified calls are refused, so whatever we install must resolve by bare name.

- **A. `public` schema.** Nothing changes in the session. However, `public` is shared with app tables and migrations, and a stray `CREATE` by a privileged path could shadow a function.
- **B. A `platform` schema, with `SET LOCAL search_path = platform, public` in every session that runs gated SQL.** `pg_catalog` stays implicitly first, so a native function never changes meaning. The migration owns the schema, revokes `CREATE` from PUBLIC, and grants the reader `USAGE` + `EXECUTE` in 0118's NOTICE-not-fail style.
- **C. B with `pg_catalog` listed after `platform`**, so platform functions can override natives (an Excel-style TRIM, say). Silently changing `trim()` for every existing pin is a correctness hazard.

| | A | B | C |
|---|---|---|---|
| Isolation from app schema | No | Yes | Yes |
| Natives keep their meaning | Yes | Yes | **No** |
| Touches every executor | No | Yes (one helper) | Yes |

**Lean: B.** It's one helper (`applyPlatformSqlSession`) called by `openSqlSession` and every other gate caller. Where a spreadsheet function already exists natively (ROUND, ABS, MOD, POWER, CONCAT, LEFT, RIGHT, UPPER, TRIM, COALESCE), the registry documents the native function rather than redefining it.

### Decision 2 — Implementation language for the solvers

IRR, XIRR, YIELD and RATE-style solves iterate.

- **A. PL/pgSQL:** Newton with a bisection fallback, on `numeric`. It's available on RDS and every residency Postgres.
- **B. A trusted JS language (plv8).** It is not part of stock Postgres, its RDS support varies by version, and the residency install contract would gain an extension.
- **C. A compiled C extension.** It can't be installed on RDS.

**Lean: A.** Set a 100-iteration cap and a 1e-10 tolerance, and return NULL when it doesn't converge (PRD). Non-iterative functions are `LANGUAGE sql IMMUTABLE` bodies Postgres can inline. Bodies schema-qualify their calls instead of using a `SET search_path` clause, which would block inlining.

### Decision 3 — Range functions: aggregates or arrays

NPV, IRR, XNPV, XIRR, MEDIAN and PERCENTILE take a range in a spreadsheet. The acceptance criterion `SELECT IRR(...)` "over a property's cash flows … on any number of records" is a GROUP BY.

- **A. Ordered aggregates:** `IRR(amount ORDER BY period)`, `XIRR(amount, flow_date)`, `NPV(rate, amount ORDER BY period)`, with the state collected into an array and a final function that solves.
- **B. Array arguments only:** `IRR(array_agg(amount ORDER BY period))`.
- **C. Both:** the aggregate plus an array overload for literal flows and for #1371 formulas over a record's own array column.

**Lean: C.** The aggregate is the natural SQL form. The array overload costs one wrapper. MEDIAN(x) and PERCENTILE(x, p) are aggregates over `percentile_cont`. STDEV and VAR are sample statistics, as in a spreadsheet. MIN and MAX with two or more arguments are scalar variadic overloads, while one-argument MIN and MAX stay Postgres' aggregates. Arity separates them, which the spike in the plan confirms.

### Decision 4 — How a wrong call is refused

- **A. Translate Postgres errors only:** map 42883 to the registry signature by function name.
- **B. Check at the gate:** extend `parsePortalSql` to record each call's argument count and literal arguments, check them against the registry's min/max arity, and refuse with the signature and the lookup tool's name. Postgres' 42883 and 42804 (type errors) are still translated by name as a backstop.

**Lean: B.** Arity and the literal-key rule (Decision 5) need the AST anyway. Type checking stays with Postgres, because inferring expression types at the gate would duplicate the planner. The unknown-function refusal (`assertFunctionsAllowed`) gains the lookup tool's name too. The same change unblocks `replace()`, by masking a function-call position out of the `RESERVED_VERBS` scan, or by listing SUBSTITUTE as the documented route.

### Decision 5 — How the period functions read the calendar

The reader role can't read `period_set_periods`, and the session has no org identity in SQL.

- **A. SECURITY DEFINER functions filtered by a `SET LOCAL portalai.org_id` setting.** That is a new trust channel. It is safe only while `set_config` stays off the allowlist forever.
- **B. A session temp view `_period_set_periods`, already filtered to the org**, built in the platform session helper beside the `_meta_*` views. PERIOD_START, PERIOD_END and PERIOD_OF are `STABLE` SQL functions over it. The four built-in sets are computed in SQL from `date_trunc` and the org's fiscal-year set.

**Lean: B.** It reuses the tenancy model the session already trusts, it needs no definer rights, and a calendar change shows up on the next query. The first argument must be a string literal key. A column or expression is refused at the gate, and an unknown key is refused with the known keys, as `period_lookup` does. Signatures:
- `PERIOD_OF(date, 'key' [, offset]) → text` (the period name)
- `PERIOD_START(date, 'key' [, offset]) → date`
- `PERIOD_END(date, 'key' [, offset]) → date`

The optional offset (n periods later or earlier) answers "next 4 fiscal weeks" without a separate relative-window family. A custom set's one-off window (Mar 15 – Sep 14) is a stored period like any other.

**Reference registration.** Saving a pin (all save paths: create, from a source, definer change) or a curated view calls `replaceForReferrer` with the literal keys the parse collected. Deleting one calls `removeForReferrer`. The pin save moves into a transaction so the references and the pin land together.

### Decision 6 — The registry and Help

- **A. The registry lists the spreadsheet library only, and the allowlist stays a separate hand-kept set.** The two drift apart, and "a function not in the registry is refused" is false.
- **B. The registry becomes the allowlist's single source.** Every allowed function has an entry. The library families get full entries (signature, unit rule, description, example, aliases, volatility, NULL conditions). The remaining native SQL functions and PostGIS get compact entries in `sql` and `spatial` families, which lookup can find and Help doesn't render.

**Lean: B.** `PORTAL_SQL_ALLOWED_FUNCTIONS` is derived from `FUNCTION_LIBRARY` in `packages/core/src/registries/function-library.ts`. An integration test asserts that every non-native entry exists in Postgres with the declared arity. Help gets a fourth surface, `function`, in `HELP_CORPUS` (title = name, aliases such as "cap rate" and "debt service coverage"), so `platform_help` cites it. That means touching `HelpSurface`, `SURFACE_TAB`/`HELP_TAB`, `ENTRY_ID`, a Functions tab and the findability test. **Risk:** roughly 80 new documents shift BM25 IDF and the body-only floor. The findability and paraphrase fixtures catch any regression, and the floor is re-tuned in the same slice.

### Decision 7 — The lookup tool

`function_lookup` is a **system tool** like `period_lookup`: always available on every tier and free. It searches the registry by name, alias or keyword with the same BM25 ranking and returns signatures, examples and NULL conditions for the top matches. The `sql_query` description names the families and function names only. The tool's description, `system.prompt.ts` and the budget change together. As a system tool it has no `builtin-toolpacks.ts` mirror. #1374 later adds custom formulas and metrics to the same search.

### Decision 8 — What replaces the three non-TVM tools

- **`var_cvar`: a documented pattern.** VaR is `PERCENTILE(returns, 1 - confidence)`, and CVaR is the AVG below it. Its pushdown already does exactly this in SQL.
- **`portfolio_metrics`: a documented pattern.** CAGR, max drawdown and Sortino are window functions plus STDEV over downside returns. Beta and alpha are `regr_slope` and `regr_intercept` against a benchmark join.
- **`technical_indicator`: patterns plus one function.** SMA, Bollinger, ROC, Donchian, VWAP, OBV and Williams %R are windows. EMA is recursive, so it ships as `EMA(value, alpha)`, a running aggregate used `OVER (ORDER BY date)`. RSI and MACD compose from it. PSAR, Ichimoku and ADX are dropped.

The patterns live in the system prompt's SQL Guidance section, where #130 put its patterns, and in Help function entries, so `platform_help` can find "value at risk".

**Lean: as above.** Stored `technical_indicator` blocks: the `transform-fold` kind maps to a typed "this result can no longer be refreshed" outcome, and the stream code is deleted. That is a clean cut, since there is no critical production data.

## Tradeoff comparison

| | D1 `platform` schema | D2 PL/pgSQL | D3 aggregate + array | D4 gate arity | D5 temp view | D6 registry = allowlist | D8 patterns + EMA |
|---|---|---|---|---|---|---|---|
| New extension or trust channel | No | No | No | No | No | No | No |
| Changes an existing contract | search_path | — | — | refusal text | session | allowlist source | Financial pack removed |
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. One migration creates schema `platform`, revokes `CREATE` from PUBLIC, installs every library function (`LANGUAGE sql IMMUTABLE` where possible, PL/pgSQL for the solvers), and grants the reader role `USAGE` + `EXECUTE` (NOTICE if the role is absent).
2. A shared session helper sets `search_path = platform, public` and builds an org-filtered `_period_set_periods` temp view. Every gate caller that executes SQL uses it.
3. `FUNCTION_LIBRARY` in core is the single source of the allowlist. Each entry has name, family, parameters (`ColumnDataTypeEnum` types), min/max arity, result type, unit rule, description, example, aliases, `volatile`, `nullWhen` and `literalArgs`.
4. Range functions ship as ordered aggregates plus array overloads. MIN and MAX with 2+ arguments are scalar overloads.
5. The parser records each call's argument count and literal arguments. The gate refuses wrong arity, a non-literal period key and an unknown key with the signature and `function_lookup`. 42883 and 42804 are translated by name.
6. Every function with no answer returns NULL (non-convergence, zero denominators, no solution). The registry's `nullWhen` documents each case.
7. Pin and curated-view saves register period-set references in the same transaction. Deletes remove them.
8. `function_lookup` ships as an always-available free system tool. Help gains a `function` surface that `platform_help` cites. A Functions tab lists the library families (not the `sql`/`spatial` compact entries), and each entry has a stable deep link (`#function-entry-<name>`). Core exports a helper that builds the link from a registry entry. The formula editor (#1261) uses it so every autocomplete suggestion links to its full Help entry, with the example and NULL conditions.
9. Business ratios, with arguments in this order:
   - `MARGIN(revenue, cost)` = (revenue − cost) / revenue
   - `GROWTH_RATE(current, prior)`
   - `CHANGE(current, prior)`
   - `SHARE_OF_TOTAL(part, total)`
   - `PER_UNIT(amount, units)`
   - `CAP_RATE(noi, value)`
   - `DEBT_YIELD(noi, loan)`
   - `DSCR(noi, debt_service)`

   Each puts the measured value first and the base second, and returns NULL on a zero base.
10. `AMORTIZATION_SCHEDULE(principal, annual_rate, periods [, periods_per_year])` and `DEPRECIATION_SCHEDULE(cost, salvage, life, method)` return `TABLE(period, …)`. They are added to the curated-view filter's `SET_RETURNING_FUNCTIONS`, since a filter takes no table function.
11. The Financial pack is removed from core, the API, the prompt and the site. A migration soft-deletes its `station_toolpacks` rows (0135 pattern) and strips `financial` from `tiers.builtin_toolpacks`. The `financial` npm dependency goes. Reference values captured from the spreadsheet become fixtures first.
12. TODAY and NOW are the first-cut volatile functions. Relative windows use the period functions' offset.

## Open questions

1. **Does `IF(...)` parse as a function call, and does it short-circuit?** `IF` is an unreserved keyword in the grammar, so it should parse. An inlined `LANGUAGE sql` body becomes a CASE, so `IF(x = 0, NULL, 1 / x)` shouldn't raise, except where constant folding meets a literal zero. Lean: the plan's first slice spikes IF, IFS, SWITCH and MIN/MAX overload resolution. If inlining doesn't hold, the gate rewrites them to CASE via `libpg-query` deparse.
2. **Should the result's unit rule be applied to `sql_query` results now, or only declared?** `describeResultColumns` gives computed columns no unit today. Lean: declare it in the registry now, and apply it for a top-level call over a plain column (e.g. PMT over a USD column keeps USD). This is small and makes pin summaries read correctly.
3. **Is dropping PSAR, Ichimoku and ADX acceptable?** No SQL pattern expresses them cleanly. Lean: yes. They were Financial-pack extras with no known user, and `/release` notes the removal.
4. **Should stations left with no packs once Financial goes be allowed?** The router refuses an empty selection, but a migration result is not a user action. Lean: allow it, since the station keeps `sql_query` and the system tools.
5. **Do spreadsheet sign conventions hold?** PMT returns a negative payment for a positive loan. Lean: yes, keep spreadsheet signs, since the acceptance criteria compare to the spreadsheet. AMORTIZATION_SCHEDULE reports positive payment amounts, because it is a table people read.

## Enterprise-scale considerations

- **Concurrency & correctness.** Reference registration takes #1350's per-org advisory lock inside the save transaction. A set delete racing a pin save either sees the reference or the pin save fails. Lean: move the pin save into a transaction (Decision 5).
- **Accuracy & auditability.** Everything is computed on `numeric`. Reference fixtures are pinned to spreadsheet values at each function's declared scale. Lean: the fixtures are the record of truth. There is no ledger, since the functions are free.
- **Failure modes.** NULL on no answer (PRD) keeps one bad row from failing a 100k-row query. A missing reader role leaves the migration's grants as a NOTICE, and the reader probe already fails closed. Lean: a `nullWhen` entry is required for every function that can return NULL.
- **Scale & unbounded growth.** Per-row PL/pgSQL solves are the cost: IRR over 360 flows for 100k groups is heavy but bounded by the 30s statement timeout. Lean: integration-test a 10k-group IRR under the timeout, with no further cap.
- **Multi-tenancy.** Period data reaches SQL only through the org-filtered temp view. Functions run as invoker, with no definer rights. Lean: a cross-org integration test (an org B key is unknown to an org A query).
- **Contract stability.** The registry entry shape is what #1371, #1261 and #1374 consume. `literalArgs`, `volatile` and the unit rule are in it from day one. Lean: version nothing; the registry is internal to the monorepo.
- **Data lifecycle.** Period functions read materialized #1350 rows spanning 1950–2149. A date outside that span returns NULL. Lean: document it in `nullWhen`.

## What this doesn't decide

- Tenant-defined functions (#1372) and how custom formulas join lookup (#1374).
- The formula grammar's type checker (#1371) and the editor's autocomplete (#1261). This ticket ships only the registry they read and the Help deep-link helper that #1261's suggestions link through.
- On-write refusal of volatile functions (#1377). This ticket only sets the flag.
- Currency conversion: out of scope per the PRD.
- Re-tiering any other pack. Only Financial retires.

## Next step

`docs/PLATFORM_SQL_FUNCTION_LIBRARY.spec.md` fixes the registry shape, the session helper, the refusal messages, each family's signatures and NULL rules, and the retirement migration. `.plan.md` slices it test-first:
1. A spike on IF, MIN/MAX and aggregate resolution.
2. The registry, with the allowlist derived from it.
3. The platform schema with the math, text and logic families.
4. Financial scalars and solvers against spreadsheet fixtures.
5. The aggregates and schedules.
6. Gate arity and refusals.
7. The period functions, temp view and reference registration.
8. `function_lookup` and the Help surface.
9. Financial pack retirement and its migration.
10. Copy, the site and the release note.
