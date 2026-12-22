# Platform SQL function library — Spec

This spec pins the contract for #1370: the `platform` schema and its functions, the core `FUNCTION_LIBRARY` registry that becomes the SQL allowlist, the gate's arity and literal checks and their refusals, the period functions and their reference registration, `function_lookup`, the Help Functions surface, result units, and the Financial pack's retirement. Decisions come from [the discovery doc](PLATFORM_SQL_FUNCTION_LIBRARY.discovery.md) and [EnterpriseBT/portal-ai#1370](https://github.com/EnterpriseBT/portal-ai/issues/1370).

## Key decisions (flag for review)

1. **The functions live in schema `platform` and are reached by bare name.** `openSqlSession` sets `search_path = platform, public`, and `pg_catalog` stays implicitly first. A native function never changes meaning. Where Postgres already has the spreadsheet function (ROUND, ABS, MOD, POWER, CEILING, FLOOR, CONCAT, LEFT, RIGHT, UPPER, TRIM, COALESCE, NOW), the registry documents the native one, with the native semantics.
2. **`FUNCTION_LIBRARY` is the single source of the allowlist** (confirmed 2026-12-22). `PORTAL_SQL_ALLOWED_FUNCTIONS` and `POSTGIS_ALLOWED_FUNCTIONS` become derived sets. Native SQL and PostGIS functions get compact `sql` and `spatial` entries, which lookup searches and Help doesn't render.
3. **Every function with no answer returns NULL**, never an error (PRD). This covers a solver that doesn't converge, a zero denominator, a date outside #1350's span, and an unsupported option value. Each entry's `nullWhen` says when.
4. **Range functions are ordered aggregates plus array overloads.** Examples: `IRR(amount ORDER BY period)` and `IRR(ARRAY[…])`. MIN and MAX with 2+ arguments are scalar overloads; one-argument MIN and MAX stay Postgres' aggregates.
5. **Spreadsheet sign conventions hold** (confirmed): PMT of a positive loan is negative. AMORTIZATION_SCHEDULE reports positive amounts.
6. **Unit rules are applied to `sql_query` results now** (confirmed). This covers a top-level call over a plain entity column (Surface §6).
7. **Period functions read an org-filtered temp view `_period_set_periods`**, with no SECURITY DEFINER and no session setting. The set key must be a string literal.
8. **Every function behaves the same everywhere SQL runs** (confirmed 2026-12-22). One helper, `applyPlatformSqlScope`, sets the search path and builds the org's period view. `openSqlSession` calls it for sql_query, pins, curated views, map tiles and dissolve. Bulk transforms (and `transform_entity_records`, which runs through them) call it too, wrapping each statement that evaluates agent SQL in a short transaction. Today those statements run straight on the pool.
9. **The Financial pack is a clean drop** (PRD). The migration soft-deletes its station rows and strips it from tier rows. A station left with no packs stays valid. Stored `technical_indicator` blocks report "can no longer be refreshed". PSAR, Ichimoku and ADX are dropped (confirmed). `var_cvar` and `portfolio_metrics` become documented patterns. `technical_indicator` becomes patterns plus `EMA`.
10. **`function_lookup` is a system tool built only as a declared companion** (decided 2026-12-22). Composition is explicit and fails loudly, with no inferred availability.
    - A tool that needs it says so by name: `companions: ["function_lookup"]` on `sql_query`'s capability today, and on #1371/#1374's formula-writing tools later.
    - The tool assembly builds exactly what's declared.
    - It isn't in any pack, so it has no `builtin-toolpacks.ts` mirror, and it doesn't move when formulas arrive (Surface §0, §8).
11. **IF, IFS and SWITCH are inlinable `LANGUAGE sql` bodies over CASE**, with no gate rewrite. The spike (2026-12-22) showed they short-circuit row by row: `IF(x = 0, NULL, 1 / x)` returns NULL on the zero row. A constant `1 / 0` in a branch not taken still raises at plan time, exactly as a hand-written CASE does, so this isn't a difference worth rewriting for.
12. **The two axes and their rules are written down once, durably**, in `docs/EXPRESSION_VOCABULARY.md` (Surface §0), so #1371–#1374 build on them rather than re-deciding.

## Scope

### In scope

- Migrations `0162`–`0168`: the schema, functions, grants, Financial retirement and the aggregates at volume (slice 11).
- The core registry `function-library.ts`, plus help-link and signature helpers.
- Gate changes: parser call details, arity and literal checks, refusal reasons, 42883/42804 translation, the `REPLACE` false positive.
- The session: search_path and the `_period_set_periods` view on every `openSqlSession` caller.
- Period-set reference registration on pin and curated-view writes.
- Result-unit application in `describeResultColumns`.
- The `function_lookup` tool and companion composition (`companions` on a tool's capability, with its guard test), the `sql_query` description, `system.prompt.ts` and budgets.
- `docs/EXPRESSION_VOCABULARY.md`: the two axes and five rules, durable.
- The Help `function` surface and Functions tab, `platform_help`, and findability.
- Financial pack retirement across core, the API, web, the site, docs and the demo.
- The release note.

### Out of scope

- Tenant-defined functions (#1372) and custom formulas or metrics in lookup (#1374). #1372 applies rule 4 (reserved built-in names) at save using `isReservedFunctionName`.
- Grammar type checking (#1371) and editor autocomplete (#1261). Only the registry and `functionHelpUrl` ship for them.
- On-write refusal of volatile functions (#1377).
- Currency conversion.
- Bond day-count bases beyond 0–4.
- `amortize`'s `extraPayment` and non-monthly `compounding` options. A schedule takes `periods_per_year` instead.

## Surface

### 0. Where things live (the architecture this ticket fixes)

Two separate axes. Tools are what the agent calls. Expressions are what SQL and formulas call, wherever they run. An expression vocabulary is never a tool, and a tool is never part of the vocabulary.

**Axis 1: tools** (packaging and payment)

| Layer | Defined by | Runs in | Availability |
|---|---|---|---|
| System tools | Platform | API | `alwaysAvailable` (orientation: `current_time`, `station_context`, `period_lookup`), or built only as a declared companion (`function_lookup`) |
| Built-in toolpacks | Platform | API | Attached per station; the tier decides entitlement. The paid axis covers only what SQL can't express (numeric methods), plus custom toolpacks |
| Custom toolpacks | Org | Org's webhook | Plus and above; can't be always-available or declare companions |

**Axis 2: the expression vocabulary** (never tier-gated)

| Layer | Defined by | Stored | Source of truth |
|---|---|---|---|
| Built-in functions (this ticket) | Platform | The database's `platform` schema | `FUNCTION_LIBRARY` in core (static) |
| Custom formulas and metrics (#1372) | Org | Rows, compiled to SQL; no tenant code runs in the database | The org library (RBAC, versions) |

There is no platform library of formulas or metrics. A metric is bound to an org's own entities (#1397's decision), so the platform's built-in formulas are this ticket's ratio family.

**Consumers of the vocabulary:**
- Type checker (#1371).
- Autocomplete (#1261).
- Browse: Help → Functions here; #1373's Built-in functions tab later.
- Agent search: `function_lookup` searches the registry here, and #1374 adds the org entries the reader can read.

**Rules** (each enforced where marked):
1. **A computation lives in one layer.** If SQL can express it, it's a function, never also a tool. *Enforced by:* the Financial pack retirement here; a pack tool that duplicates a function is refused in review against this doc.
2. **Each layer has one source.** The registry drives the allowlist, Help, lookup, the `sql_query` description and autocomplete. *Enforced by:* the derived allowlist (§4) and the generated description (§8).
3. **The vocabulary is never tier-gated.** *Enforced by:* the Free-tier `sql_query` NPV test.
4. **Built-in names are reserved.** A custom formula or metric may not take a built-in's name, so a call is never ambiguous. *Here:* `FunctionNameSchema` plus an exported `isReservedFunctionName(name)`. *For #1372 to apply at save:* the requirement is recorded on #1372.
5. **A tool that refers to another tool declares it as a companion, unless that tool is always available.** *Enforced by:* the companion guard test (§8).

**Durable record:** `docs/EXPRESSION_VOCABULARY.md` (new, unsuffixed, so the sweep keeps it) holds this section's tables and rules, and links to the registry, `tool-capabilities.ts` and the guard tests. The root `CLAUDE.md`'s "What changed → what to check" table gains a row: "a built-in function, or a tool that cites another tool" → `EXPRESSION_VOCABULARY.md`, the registry, the companion declarations.

### 1. Registry: `packages/core/src/registries/function-library.ts` (new)

The registry is exported from `registries/index.ts`. Its shape follows `units.ts`: a frozen array, a private `Map`, finders and a Zod refine.

```ts
export type FunctionFamily =
  | "math" | "text" | "date" | "period" | "financial" | "statistical"
  | "ratio" | "schedule" | "logic"          // the library: Help renders these
  | "sql" | "spatial";                      // compact: lookup only

export type FunctionValueType =
  | "number" | "integer" | "string" | "boolean" | "date" | "datetime"
  | "number[]" | "date[]" | "any";

export interface FunctionParam {
  name: string;                 // "rate", "nper"
  type: FunctionValueType;
  description: string;
  optional?: true;              // trailing optional params only
  variadic?: true;              // last param; repeats
  /** The argument must be a string literal; today only a period-set key. */
  literal?: "period_set_key";
}

export type FunctionUnitRule =
  | { kind: "unitless" }
  | { kind: "same_as"; arg: number }                 // 1-based
  | { kind: "per"; numerator: number; denominator: number } // "USD / sq ft"
  | { kind: "builtin"; key: string };                // a BUILTIN_UNITS key, e.g. "day"

interface FunctionEntryBase {
  /** Display name, upper case: "PMT", "PERIOD_OF". */
  name: string;
  /** What SQL calls, lower case: `name.toLowerCase()` for every library entry. */
  sqlName: string;
  family: FunctionFamily;
  /** "native": Postgres provides it. "platform": a 0162–0166 migration installs it. */
  implementation: "native" | "platform";
  kind: "scalar" | "aggregate" | "window" | "table";
  // Slice 4: an aggregate that also has a non-aggregate overload names it as a call,
  // e.g. "IRR(ARRAY[…])", "MIN(a, b)". One entry per name; aggregate detection
  // (implicit LIMIT, view filters) treats only an aggregate without one as always
  // an aggregate, since syntax can't tell IRR(array_column) from IRR(amount).
  scalarForm?: string;
  /** The name the parser reports when the grammar rewrites a call: trim(x) → "btrim". */
  parsedAs?: string;
  /** SQL syntax the parser never reports as a call (COALESCE); kept off the allowlist. */
  construct?: true;
  description: string;          // one line
  aliases: readonly string[];   // "loan payment", "debt service coverage"
  volatile: boolean;            // TODAY, NOW: #1377 reads this
}

export interface LibraryFunction extends FunctionEntryBase {
  family: Exclude<FunctionFamily, "sql" | "spatial">;
  params: readonly FunctionParam[];
  minArity: number;
  maxArity: number | null;      // null = variadic
  returns: FunctionValueType | { table: readonly { name: string; type: FunctionValueType }[] };
  unit: FunctionUnitRule;
  example: string;              // a runnable SQL expression or query
  nullWhen: string | null;      // when it returns NULL; null = never
}

export interface CompactFunction extends FunctionEntryBase {
  family: "sql" | "spatial";
  implementation: "native";
}

export type FunctionEntry = LibraryFunction | CompactFunction;

export const FUNCTION_LIBRARY: readonly FunctionEntry[];
export function findFunction(sqlName: string): FunctionEntry | undefined;  // case-insensitive
export function isLibraryFunction(e: FunctionEntry): e is LibraryFunction;
export function functionSignature(e: LibraryFunction): string;
//   "PMT(rate, nper, pv, [fv], [type])"; variadic: "MIN(value1, value2, …)"
export const FunctionNameSchema: z.ZodType<string>;  // refine: findFunction(x) !== undefined
export function isReservedFunctionName(name: string): boolean;  // any entry's name or sqlName, case-insensitive (rule 4)
export const LIBRARY_FAMILIES: readonly FunctionFamily[]; // display order for Help
```

Slice 1 found two parser facts that need these fields. `trim(x)` reaches the gate as `btrim`, and COALESCE, GREATEST, LEAST and NULLIF are expressions, not calls. The arity check (§4) looks an entry up by `parsedAs ?? sqlName` and skips constructs.

**Invariants (guard test):**
- Names are unique.
- `sqlName` is lower case and contains no `.`.
- No `sqlName` matches `RESERVED_VERBS` or starts with `pg_`, `lo_`, `dblink` or `query_to_`. The regexes are exported from the API util and re-checked in an api test.
- `minArity ≤ maxArity`.
- Optional params trail the required ones.
- `unit.arg` indexes a param.
- A `literal` param is a string.
- Every library entry has a non-empty example.

`functionHelpUrl(name: string): string` is in `content/help-url.util.ts`. It returns `buildHelpUrl({ tab: HELP_TAB.functions, entry: { surface: "function", slug: contentEntrySlug(name) } })`, for example `/help?tab=functions#function-entry-pmt`. The formula editor (#1261) links each suggestion through it.

### 2. The library (installed in `platform` unless marked native)

Types: `number` is `numeric` and `integer` is `int`, except the financial family, whose arguments are `double precision` so an integer, numeric or float argument casts implicitly (slice 3); they compute in double precision. Rates are fractions (0.06). Results are `numeric`, at full precision for closed forms. Solver results are rounded to 12 places (`MAX_SCALE`).

| Family | Function | Returns | NULL when |
|---|---|---|---|
| math | `ROUND(n, [digits])`, `CEILING(n)`, `FLOOR(n)`, `ABS(n)`, `MOD(n, d)`, `POWER(n, p)` (all native) | number | Native rules (`MOD` by zero raises, as in Postgres) |
| math | `MIN(v1, v2, …)`, `MAX(v1, v2, …)` (2+ args; `anycompatible`). One registry entry each, kind `aggregate`, arity 1+: the one-argument form is Postgres's aggregate. Aggregate detection (implicit `LIMIT`, curated-view filters) counts arguments, so `MIN(a, b)` is scalar | same as args | Every argument is NULL |
| text | `CONCAT`, `LEFT`, `RIGHT`, `UPPER`, `TRIM` (all native; TRIM strips ends only) | string | Native rules |
| text | `SUBSTITUTE(text, old, new)` | string | Any argument is NULL |
| date | `DATEDIFF(start, end, [unit])`, unit `'day'` (default), `'month'` or `'year'`; whole units, `end − start` | integer, unitless (the unit is an argument, so the result's unit isn't fixed by the call's shape; slice 2) | Unknown unit |
| date | `EDATE(date, months)`, `EOMONTH(date, months)` | date | — |
| date | `WEEKDAY(date, [type])`, type 1 (Sun=1, default), 2 (Mon=1) or 3 (Mon=0) | integer | Another type |
| date | `TODAY()` (volatile, org time zone); `NOW()` (native, volatile) | date / datetime | — |
| period | `PERIOD_OF(date, 'key', [offset])` | string (the period name) | The date falls outside the set's span |
| period | `PERIOD_START(date, 'key', [offset])`, `PERIOD_END(date, 'key', [offset])` (end inclusive) | date | Same |
| financial | `PMT(rate, nper, pv, [fv], [type])`, `PV(rate, nper, pmt, [fv], [type])`, `FV(rate, nper, pmt, [pv], [type])` | number, `same_as` pv/pmt | `nper = 0`; type ∉ {0, 1} |
| financial | `NPV(rate, value ORDER BY …)` aggregate; `NPV(rate, number[])`. Blank (NULL) values are skipped, like a spreadsheet range | number, `same_as` 2 | No values; rate = −1 |
| financial | `XNPV(rate, number[], date[])`; over rows, `XNPV(rate, array_agg(v ORDER BY d), array_agg(d ORDER BY d))` (the aggregate form was dropped in slice 11) | number | Array lengths differ; no values; a blank value or date; a date before the first; rate ≤ −1 |
| financial | `IRR(value ORDER BY …)` aggregate; `IRR(number[], [guess])`. Blank values are skipped | number | No sign change; doesn't converge in 100 iterations |
| financial | `XIRR(number[], date[], [guess])`; over rows, through `array_agg` (slice 11) | number | Same, or lengths differ |
| financial | `SLN(cost, salvage, life)`, `DB(cost, salvage, life, period, [month])`, `DDB(cost, salvage, life, period, [factor])` | number, `same_as` 1 | life ≤ 0; period out of range |
| financial | `IPMT` / `PPMT(rate, per, nper, pv, [fv], [type])`, `CUMIPMT` / `CUMPRINC(rate, nper, pv, start, end, type)` | number | per or start/end out of range |
| financial | `PRICE(settlement, maturity, rate, yld, redemption, frequency, [basis])`, `YIELD(settlement, maturity, rate, pr, redemption, frequency, [basis])`, `DURATION(settlement, maturity, coupon, yld, frequency, [basis])` | number | settlement ≥ maturity; frequency ∉ {1, 2, 4}; basis ∉ 0–4; no YIELD from 0% to 1000% gives the price. DURATION times each coupon in coupon periods from settlement (DSC/E, then 1 apart), which is what the published example matches |
| financial | `EMA(value, alpha)` aggregate; used `OVER (ORDER BY …)` for a running value | number, `same_as` 1 | alpha ∉ (0, 1] |
| statistical | `MEDIAN(x)`, `PERCENTILE(number[], p)` (inclusive, `percentile_cont`; over rows `PERCENTILE(array_agg(x), p)`, slice 11), `STDEV(x)`, `VAR(x)` (sample) | number, `same_as` 1 (VAR unitless) | No rows; p ∉ [0, 1]; STDEV/VAR with fewer than 2 rows |
| ratio | `MARGIN(revenue, cost)` = (r − c) / r; `GROWTH_RATE(current, prior)` = (c − p) / p; `SHARE_OF_TOTAL(part, total)`; `CAP_RATE(noi, value)`; `DEBT_YIELD(noi, loan)`; `DSCR(noi, debt_service)` | number, unitless | The base (second argument) is 0 |
| ratio | `CHANGE(current, prior)` = c − p | number, `same_as` 1 | — |
| ratio | `PER_UNIT(amount, units)` | number, `per` 1/2 | units = 0 |
| logic | `IF(cond, then, [else])`, `IFS(c1, v1, …)` (1–10 pairs), `SWITCH(expr, m1, v1, …, [default])` (1–10 pairs; an `anyelement` and a `text` overload of each, since Postgres can't infer `anyelement` from untyped literals alone); `COALESCE` (native) | `anycompatible` | No branch matches (IFS, SWITCH without default) |
| schedule | `AMORTIZATION_SCHEDULE(principal, annual_rate, periods, [periods_per_year = 12])` → `TABLE(period int, payment numeric, interest numeric, principal numeric, balance numeric)` | table | No rows when periods ≤ 0 or principal ≤ 0 |
| schedule | `DEPRECIATION_SCHEDULE(cost, salvage, life, [method = 'sln'])`, method `'sln'`, `'db'` or `'ddb'` → `TABLE(period int, depreciation numeric, accumulated numeric, book_value numeric)` | table | No rows for an unknown method or life ≤ 0 |

**Schedule rule:** every amount is positive. AMORTIZATION_SCHEDULE rounds the payment and each row's interest to 12 decimal places (0169: unrounded, the scale grew by the rate's 20 places a row, 7,180 by row 360). The last period's principal equals the remaining balance, so `balance` ends at exactly 0 and `SUM(payment) = principal + SUM(interest)`.

**Solvers** (IRR, XIRR, YIELD, the PV-based inverse) use Newton's method from `guess` (default 0.1), falling back to bisection between the first two neighbouring rates of a grid from −99% to 100000% whose present values differ in sign. Present values are summed in log space: a term too small for double precision counts as 0, and a rate whose value overflows is skipped, so a 10,000-flow series still solves (slice 4). YIELD bisects the price over [0%, 1000%], since price falls as yield rises. They stop at |Δ| < 1e-10 or 100 iterations, and return NULL when there's no root. They are PL/pgSQL, `IMMUTABLE`, `PARALLEL SAFE`. Every other function is `LANGUAGE sql IMMUTABLE PARALLEL SAFE`, except TODAY (`STABLE`; it follows the session's time zone) and the period family (`STABLE`; it reads the temp view). Bodies schema-qualify function calls (`pg_catalog.`, `platform.`) and carry no `SET` clause, so Postgres can inline them. Grammar constructs (`LEAST`, `GREATEST`, `COALESCE`, `NULLIF`, `CASE`) aren't functions, can't be qualified and aren't resolved through the search path, so bodies use them bare (spike, 2026-12-22).

### 3. Migrations `apps/api/drizzle/0162`–`0168`

The content below is split across seven forward migrations: `0162_platform-schema` (steps 1, 4 and the simple families), `0163_platform-financial`, `0164_platform-aggregates`, `0165_platform-ratio-float` (slice 6: a `double precision` overload of each ratio function that converts to numeric and calls the numeric form, so a float column or `avg()` resolves; integer arguments resolve to it, as float8 is the numeric category's preferred type, and convert exactly), `0166_platform-period-functions` (with step 2), `0167_retire-financial-pack` (step 5) and `0168_platform-aggregates-at-volume` (slice 11, below). Step 4's grants are on the schema, and functions keep Postgres's default `EXECUTE` to `PUBLIC`, so the later migrations need no grant block.

The migration is hand-written, and its journal entry and snapshot are committed with it. In order:

1. `CREATE SCHEMA IF NOT EXISTS platform; REVOKE CREATE ON SCHEMA platform FROM PUBLIC;`
2. *(Not needed, slice 7.)* The period functions are PL/pgSQL, whose bodies aren't checked against relations at creation, and they name the view as `pg_temp._period_set_periods`, so no setting is changed for the migrations after them.
3. `CREATE OR REPLACE FUNCTION platform.<fn>` / `CREATE OR REPLACE AGGREGATE platform.<agg>` for every `implementation: "platform"` entry. State and final functions are named `platform._<agg>_state` / `_final`; they are not in the registry, so they aren't callable.
4. `REVOKE CREATE ON SCHEMA platform FROM PUBLIC` and `GRANT USAGE ON SCHEMA platform TO PUBLIC`; functions keep Postgres's default `EXECUTE` to `PUBLIC`. (Changed in slice 2 from a 0118-style grant to the reader role: every function is pure, or `SECURITY INVOKER` over session data the caller can already read, so nothing is exposed by letting any role call them, and no install has a migration that silently skipped its grant because the reader role was provisioned later.)
5. Financial retirement:
   ```sql
   UPDATE station_toolpacks
   SET deleted = (extract(epoch from now()) * 1000)::bigint, deleted_by = portalai_system_id()
   WHERE builtin_slug = 'financial' AND deleted IS NULL;
   UPDATE tiers SET builtin_toolpacks = builtin_toolpacks - 'financial'
   WHERE builtin_toolpacks ? 'financial';
   ```
   Both are no-ops on a second run. `lint:migrations` sees no destructive DDL.

### 4. The SQL gate (`apps/api/src/services/portal-sql-parse.util.ts`, `portal-sql-validation.util.ts`)

- `ParsedPortalSql` gains `calls: ReadonlyArray<ParsedFunctionCall>`. `functions` stays the set of names.
  ```ts
  export interface ParsedFunctionCall {
    name: string;              // as in `functions`
    argCount: number;          // FuncCall.args length; `*` (count(*)) is 0
    /** Literal string args by 0-based position (A_Const sval). */
    stringLiterals: ReadonlyMap<number, string>;
    /** Positions whose arg is not a constant. */
    nonLiteralArgs: ReadonlySet<number>;
  }
  ```
- `PORTAL_SQL_ALLOWED_FUNCTIONS` = the `sqlName`s of the non-spatial entries, and `POSTGIS_ALLOWED_FUNCTIONS` = the spatial ones. Both are derived from `FUNCTION_LIBRARY`, and the two literal `Set`s are deleted. Before deleting them, a one-off check confirms the registry covers every name the sets hold today; it's committed as a test over a frozen copy of today's names.
- `assertFunctionsAllowed(functions)` → `assertFunctionCallsAllowed(parsed: ParsedPortalSql)`. Every caller of the old function moves to the new one. Refusals stay `ApiError(400, PORTAL_SQL_FORBIDDEN, message, details)`, with `details: { reason, function?, signature? }`.
- **The lookup pointer is `sql_query`'s, not the gate's (slice 6).** The gate also serves `visualize_d3`, bulk transforms and view filters (a person's own SQL), none of which has `function_lookup`, and `tool-companions.guard.test.ts` refuses a tool naming a companion it doesn't declare. So the gate's and `translateExecutionError`'s messages name no tool, and `sql_query`'s `withFunctionLookup` re-throws a 4xx refusal whose reason is `unknown_function`, `wrong_arity` or `wrong_argument_types` with ``Call `function_lookup` for its arguments and an example.`` appended and `details.lookupTool: "function_lookup"`.

| reason | When | Message |
|---|---|---|
| `schema_qualified_function` | the name contains `.` | `schema-qualified function not allowed: x.y` (unchanged) |
| `unknown_function` | not in the registry | `function not allowed: foo` (unchanged) |
| `wrong_arity` | a library entry, argCount outside [min, max] | `PMT takes 3 to 5 arguments, got 2: PMT(rate, nper, pv, [fv], [type]).` (`takes 2 arguments`, `takes at least 2 arguments` for an exact or open-ended arity) |
| `non_literal_argument` | a `literal` param position is not a string literal | `PERIOD_OF's set key must be a quoted set key such as 'fiscal_quarter', not a column or expression.` |

  Arity is checked only for library entries, by the name a call parses as (`parsedAs ?? sqlName`). Compact entries are checked by name, as today. An integration test checks every library entry's range against every `pg_proc` overload of that name, so the gate never refuses an argument count Postgres accepts; the one exception is `concat()` with no arguments (an empty string).
- `reservedVerbIn(scanInput)` (new, exported) replaces the single `RESERVED_VERBS.exec`: it skips a verb that is **an allowlisted function's name** followed by optional whitespace and `(`, and returns the first other one. Today only `REPLACE` qualifies, so `replace(…)` passes while `COPY (…)`, `EXPLAIN (…)`, `VACUUM (…)` and every other verb are still refused before the parser, with or without a parenthesis; a test sweeps the whole verb list. The AST gate (SELECT only) still refuses `REPLACE` as a statement. This fixes the existing `replace()` false positive.
- `collectPeriodSetKeys(parsed): string[]` (new, exported) returns the distinct literal keys passed to period functions.
- `curated-view-filter-sql.util.ts`'s `SET_RETURNING_FUNCTIONS` gains `amortization_schedule` and `depreciation_schedule`.

### 5. The session (`apps/api/src/services/portal-sql.service.ts`)

- New, exported from `portal-sql.service.ts`: `applyPlatformSqlScope(tx: SessionTx, organizationId: string): Promise<void>`. It is the one place the library's environment is set up, and every path that evaluates user or agent SQL calls it inside that statement's transaction. It runs:
  1. `SET LOCAL search_path = platform, public`;
  2. `CREATE TEMP VIEW _period_set_periods AS …` (below).
- `OpenSqlSessionOptions` gains a required `organizationId: string`. Every caller passes it: `runSqlQuery`, the second entry point, the dry-run at `:2279`, `portal-map-tile.service.ts` and `dissolve-precompute.processor.ts`. `openSqlSession` calls `applyPlatformSqlScope` right after the time zone, before any view DDL, so guarded views bind platform functions. It also gives `PortalSqlReaderRoleService.enter` `_period_set_periods` to grant `SELECT` on.
- **Bulk transform** (`bulk-transform.service.ts`; `transform-entity-records.tool.ts` runs through it): each statement that evaluates the agent's expression runs in `db.transaction`. That means the pre-flight `EXPLAIN` (`:203`), the count (`:250`) and each batch read (`:318`, `:341`). Each transaction calls `applyPlatformSqlScope` first, then `DROP VIEW pg_temp._period_set_periods` before commit, so a pooled connection never keeps it (a failure rolls the `CREATE` back). The upsert (`:554`) writes already-computed values and is unchanged. These statements run as the API role, but the period functions read only the org-filtered view, so a transform sees exactly what a `sql_query` in that org sees.
- **`_period_set_periods`** (built by `applyPlatformSqlScope(tx, organizationId)` in `utils/platform-sql-scope.util.ts`; `periodViewSql` gives its DDL) returns `(set_key text, ordinal int, fiscal_year int, name text, start_date date, end_date date)`:
  - the org's live stored periods, by their own key;
  - the rows of the org's `is_fiscal_year` set again, under `fiscal_year`.

  The org id is embedded as a quoted literal. Both branches read `period_set_periods_lookup_idx`. **The built-in calendar sets aren't in the view (slice 7):** `calendar_year`, `calendar_quarter` and `calendar_month`, and `fiscal_year` when the org marks no set, don't depend on the org, so `platform._period` computes them by date arithmetic over the 1950–2149 span, with `period-set.util.ts`'s names (`"2027"`, `"2027 Q1"`, `"Feb 2027"`). A test pins every built-in to the TypeScript generator on dates across the span. Generated rows would have cost a scan of up to 2,400 month rows per call, for every row a query reads.
- **The functions** (`0166`): `platform._period(d, set_key, n)` (PL/pgSQL, `STABLE`, `PARALLEL RESTRICTED` because a parallel worker can't read a temp view) finds the period holding `d`, then moves `n` periods in date order. `PERIOD_OF`, `PERIOD_START` and `PERIOD_END` take `date` or `timestamptz` (a timestamp counts as its date in the session's zone) and return its name, first day or last day (inclusive). A NULL date or offset gives NULL without checking the key.
- **An unknown key is refused by the functions themselves (slice 7).** When no period holds the date, `_period` checks whether the key names any set. If not, it raises 22023 `unknown period set: 'x'. Known: calendar_month, calendar_quarter, calendar_year, fiscal_year, <the org's keys>`. `translateExecutionError` turns that into 400 `PORTAL_SQL_FORBIDDEN`, reason `unknown_period_set` (`periodSetError`). This holds wherever SQL runs (`sql_query`, pins, views, map tiles, dissolve, bulk transforms) with no per-executor check, and another org's key is unknown because the view holds only this org's sets. A query that evaluates no row never reaches the check, so it returns nothing; the save paths below check every key up front. The message names no tool (a view filter's refusal reaches a person); it already lists the keys `period_lookup` would.
- `translateExecutionError` gains `functionTypeError(code, message)` (in `portal-sql-parse.util.ts`), reason `wrong_argument_types`:
  - 42883 `function margin(text, integer) does not exist` for a library function: `wrong argument types for MARGIN: margin(text, integer); it takes MARGIN(revenue, cost). Cast an argument to the type it needs, e.g. amount::numeric.`; for a compact entry, `wrong argument types: st_area(text). Cast …`. A 42883 for a name the gate allowed is always a type mismatch, so there's no `unknown_function` case here.
  - 42804 from a polymorphic function (`arguments declared "anyelement" are not all alike`, IF/SWITCH/MIN/MAX), which names no function: `wrong argument types: a function's values (…) must share one type. Cast …`.
  - Any other 42883 (an operator) or 42804 is left as it was.

### 6. Result units (`describeResultColumns`)

After the catalog read, a number column whose unit is still null is checked against the statement's parsed target list. This happens only when the target list has no `*` and its length equals the field count. If the target at that position is a `FuncCall` to a library entry with a `same_as`, `per` or `builtin` rule, and each argument the rule names is a plain `ColumnRef` to a view column, the unit comes from those columns through `_meta_columns`:
- `same_as` takes that column's unit and currency.
- `per` builds `"<num> / <den suffix>"`, as `resolveColumnUnit` does.
- `builtin` takes the built-in's suffix.

Scale stays null. Any failure leaves the unit null, as today. The contract (`ResultNumberColumnSchema`, the handle `schema`) is unchanged.

As built (slice 8), in `services/portal-sql-result-units.util.ts` (pure: `unitTargets`, `referencedColumns`, `resolveUnits`) and `withFunctionUnits` in `portal-sql.service.ts`:
- It also gives up on a set operation (UNION and the like) and on `t.*`. A curated view's own page (`params.view`) skips the pass, since its wrapper projects the view's columns, not the statement's.
- Arguments resolve recursively: a library call with a rule (`ROUND(PMT(…, amount), 2)`), a cast, or a column reference, plain or qualified by a FROM alias. An unqualified column that more than one FROM relation has, or that a subquery or function in the FROM might supply, gets no unit. Only number result types are labelled.
- `per` gives `"<numerator unit> / <denominator unit>"` with the numerator's currency, and nothing when either side has no unit, either side is already a rate, or the denominator is a currency (USD over USD is a plain ratio).
- One `_meta_columns` read for every referenced (view, column) pair, in a savepoint.
- `SUM`, `AVG` and the other compact natives carry no rule, so `SUM(fee)` stays unitless (#1349's behaviour); `MIN`/`MAX`, `ROUND` and the rest of the library's `same_as` entries carry their argument's unit.
- Copy: `sql_query`'s description (and its core mirror) and the "A total or chart shows no unit" troubleshooting entry now say which functions keep a unit.

`function-search.util.ts` moved from `content/` to `registries/` in this slice: it reads the registry, and `content/` must import nothing outside itself because the marketing site builds from it (`content-purity.test.ts`, which slice 5 broke).

### 7. Period-set references on save

`PeriodSetReferenceService.replaceForReferrer(tx, orgId, type, id, keys)` and `removeForReferrer` (`services/period-set-reference.service.ts:41,77`) gain callers. Each runs in the write's transaction. A non-empty `unknownKeys` aborts the write with the `unknown_period_set` refusal.

| Write | Call |
|---|---|
| Pin create `POST /api/portal-results` (`portal-result-pin.service.ts:89` `materialize`), now in one transaction with `portalResults.create` | `replaceForReferrer(…, "pin", pinId, collectPeriodSetKeys(parse(sql)))` |
| Pin from a source `POST /api/portal-results/sources` | none: it stores no query (its view registers its own sets) |
| Definer change (`pin-definer-change.service.ts`) | none: it records the pin's sources and never changes `content.pipeline.sql` |
| Pin delete `DELETE /api/portal-results/:id` | `removeForReferrer(…, "pin", id)` |
| Curated view create / update (`curated-view.service.ts:615,749`), over `filterSql` | `replaceForReferrer(…, "curated_view", id, keys)` |
| Curated view delete (`curated-view-delete.service.ts:44`) | `removeForReferrer` per id, in `deleteByIds`, so an entity or connector delete's cascade frees them too |

Each registering write goes through `PeriodSetReferenceService.registerSql(orgId, type, id, keys, tx)`, which throws the `unknown_period_set` refusal (worded like the functions', with the org's keys) so the write's transaction rolls back. The pin create now writes the pin and its references in one transaction. A view's keys come from `periodSetKeysOfFilter(filterSql)`, and an update re-registers when the SQL filter changes or a structured filter clears it.

### 8. `function_lookup` (`apps/api/src/tools/function-lookup.tool.ts`, new)

```ts
export const FunctionLookupInputSchema = z.object({
  query: z.string().min(1).max(120)
    .describe('A function name or what it does: "PMT", "loan payment", "debt service coverage".'),
  family: z.enum([...all FunctionFamily]).optional(),
}).strict();
```

- **Result:** `{ matches: Array<{ name, family, signature, description, example, alsoCallableAs?, returns, nullWhen, volatile }>, total }`, the top 5 by score. An exact `name` / `sqlName` match is always first, then a query equal to one of an entry's aliases (+10, help search's exact-title bonus for aliases). `alsoCallableAs` is a dual-form entry's `scalarForm` (slice 4). A compact entry returns `signature: null, example: null, returns: null`.
- **On a miss:** `{ matches: [], families: LIBRARY_FAMILIES }`.
- **Ranking:** `searchFunctions(query, opts)` in core (`content/function-search.util.ts`), using help-search's BM25 over name (weight 3), aliases (3), description (1) and family (1). `searchHelp` is generic over a `RankedDocument` corpus (slice 5), so the function corpus has its own surface and never mixes into `HELP_CORPUS`; each corpus is indexed once.
- **Registration:** `SYSTEM_TOOL_CAPABILITIES.function_lookup` (pure, free, `resultKind: "scalar"`, `alwaysAvailable: false`), `BUILTIN_TOOL_NAMES`, the `tool-phase-labels.ts` label "Looking up functions", and a budget in `agent-prefix.budgets.ts`. It is built only through companions (below).

**Companion composition** (new; replaces any implicit availability rule):
- **Core model (`models/tool-capability.model.ts`):**
  - New `SystemToolSlugSchema = z.enum(["current_time", "station_context", "period_lookup", "function_lookup"])`, with type `SystemToolSlug`.
  - `ToolCapabilitySchema` gains `companions: z.array(SystemToolSlugSchema).optional()`, documented as "system tools this tool needs alongside it; built whenever this tool is".
  - A superRefine refuses a companion listed twice. A capability doesn't carry its tool's name, so "no tool lists itself" is a registry test (`tool-capabilities.test.ts`) instead (slice 5).
  - `customToolCapabilityError` refuses `companions` ("custom tools cannot declare companions").
- **Core registry (`registries/tool-capabilities.ts`):**
  - `SYSTEM_TOOL_CAPABILITIES` is typed `Record<SystemToolSlug, ToolCapability>`, so a slug without an entry, or an entry without a slug, fails type-check.
  - `sql_query`'s capability in `builtin-toolpacks.ts` gains `companions: ["function_lookup"]`.
- **API (`tools.service.ts`):**
  - A `SYSTEM_TOOL_BUILDERS: Record<SystemToolSlug, (ctx) => Tool>` map is exhaustive, so a missing builder fails type-check.
  - The `alwaysAvailable` system tools are built from it, as today.
  - After every pack and custom tool is built, `buildCompanions(tools, ctx)` builds each declared companion once from the same map. Nothing else builds `function_lookup`.
- **Refusal text:** gate messages name the lookup through an exported `FUNCTION_LOOKUP_TOOL = "function_lookup"` constant (§4), never a literal.
- **Guard test (fails CI loudly):** for every built-in tool's capability, description, input-schema descriptions, and the refusal constants its execution path emits, any other tool slug named must be either `alwaysAvailable` or listed in that tool's `companions`.
  - Example: `sql_query` names `function_lookup` and `period_lookup`. The first must be a companion; the second is always available.
  - A build-level assertion in `tools.service.test.ts` checks the other direction: a station with `data_query` gets `function_lookup`, and a station without any declaring tool doesn't.
- **Description:** `Search the SQL function library by name or purpose; returns signatures, an example and when each returns NULL. Use before calling a function you haven't used.`

The `sql_query` description replaces any function prose with one line per library family listing names only (e.g. `financial: PMT, PV, FV, NPV, XNPV, IRR, XIRR, …`). It adds that `function_lookup` gives signatures; the quoted period-key rule lands with the period functions (slice 7), so the description never names a function that isn't installed. This line list is generated from the registry at module load (platform functions only; PostgreSQL's own are the model's), so it can't drift.

`system.prompt.ts`: `PACK_ELSEWHERE.financial` and the `financial` profile go. SQL Guidance gains the patterns for VaR / CVaR, portfolio metrics (CAGR, drawdown, Sortino, beta and alpha via `regr_slope` / `regr_intercept`) and indicators (SMA / Bollinger / ROC / Donchian / VWAP / OBV / Williams %R by window, EMA / RSI / MACD via `EMA`), each as one line. It also gains a rule: "for an unfamiliar function, call function_lookup", shown only when an effective pack has a tool declaring that companion (`companionAvailable`), so a `visualize`-only station's SQL Guidance never names a tool it lacks.

### 9. Help

- **Search:** `HelpSurface` adds `"function"`. `HELP_CORPUS` adds one document per library entry: title = name, body = description + signature + `nullWhen`, aliases = entry aliases, category = family.
- **URLs:** `HELP_TAB.functions = "functions"`, `HelpEntrySurface` and `SURFACE_TAB` gain `function`, and `platform-help.tool.ts` `ENTRY_ID` accepts `function:`.
- **Web:** `HelpTab.Functions` (`routes.util.ts`) and a Functions tab in `Help.view.tsx`, rendered by `FunctionReference.component.tsx` (pure UI, grouped by `LIBRARY_FAMILIES`). Each entry shows its signature, description, example, "Returns NULL when …" and a volatile note, and is anchored `function-entry-<slug>`.
- **`help` result blocks:** `help-block-renderer.util.tsx` renders a `function` entry with its signature.
- **Findability:** `help-findability.test.ts` covers every function by its name. New paraphrases are: "debt service coverage" → DSCR, "cap rate" → CAP_RATE, "loan payment" → PMT, "internal rate of return" → IRR, "value at risk" → PERCENTILE, "fiscal quarter of a date" → PERIOD_OF. If the corpus growth moves an existing paraphrase out of the top 3, `HELP_MATCH_FLOOR` is re-tuned in the same slice.


As built (slice 9):
- `content/` can't import the registry (the content purity rule, which the marketing site's build relies on), so `HELP_CORPUS` stays help content only. `registries/function-search.util.ts` builds the function entries (`HELP_FUNCTION_DOCUMENTS`: title = name, body = signature, description and "Returns NULL when: …", category = family), `HELP_AND_FUNCTION_CORPUS`, `searchHelpAndFunctions`, `findHelpOrFunctionDocument` and `functionHelpUrl`. `platform_help` and the Help page's search rank that combined corpus; `content/` knows only the `function` surface and the `functions` tab slug.
- `functionHelpUrl` lives beside the function search, not in `help-url.util.ts`, because it slugs the name with `contentEntrySlug`.
- `searchHelpAndFunctions` puts a function the query names exactly first, since IF is a stopword the ranker can't match.
- The help block contract's `surface` gains `function`; the block labels it "Function", and its body's first line is the signature.
- PERCENTILE gains the aliases "value at risk" and "VaR". `HELP_MATCH_FLOOR` needed no change: every existing paraphrase and nonsense query held.
- The Functions tab sits between Troubleshooting and Version history (index 4). Its entries are h4 under a family's h3, and h3 in a search's flat list. It takes no `?category=`.
- Glossary: "Function Library" and "Period Function" (Analytics). Neither has an in-app page route.
### 10. Financial pack retirement (code)

- **Core:** `"financial"` is removed from `BuiltinToolpackSlugSchema`, `FINANCIAL_PACK` and its capabilities (`builtin-toolpacks.ts:38,582-849,2395-2432,2739`), from `tier-catalog.ts:204`, `station-data-packs.ts:22` and `tool-phase-labels.ts:65-76`, and from the `Paid` icon entry in `tool-pack-icons.util.ts`.
- **API:**
  - Delete the tool files `tvm`, `npv`, `irr`, `xnpv`, `xirr`, `depreciation`, `amortize`, `bond-math`, `var-cvar`, `portfolio-metrics` and `technical-indicator`, with `technical-indicator-stream.ts` and their `AnalyticsService` methods.
  - Remove them from `tools.service.ts` (imports, names, build block) and from `agent-prefix.budgets.ts`, and drop the `financial` npm dependency.
  - `transform-fold.ts`: the `technical_indicator` kind is removed. `portal-viz-refresh.service.ts` answers a block whose transform kind is unknown with the typed outcome `{ refreshable: false, reason: "retired_transform" }`, which the web shows as "This result can no longer be refreshed."
- **Tests:** every listed test that names these tools is updated or deleted. `financial.compute.tool.test.ts`'s reference values move into the SQL function integration fixtures **before** the tools are deleted.

### 11. Copy and docs

- **Marketing site:** `features.astro:88` names "financial functions in every query" in place of the pack, and the `site-config.fixture.json` entries go.
- **Help content:** the FAQ and glossary lines at `faq.util.ts:476` and `glossary.util.ts:323,332` are rewritten. The glossary gains "Function library" and "Period function".
- **Docs:** `docs/DEMO_ORG.runbook.md` (the demo step becomes `SELECT IRR(...)`) and `docs/TIER_PRICING_MODEL.md` (Financial removed from Plus).
- **Demo seed:** the demo seed's pack list.
- **Release note:** `release-notes/unreleased/1370-platform-sql-functions.md`, `kind: feature`: "Financial maths (NPV, IRR, loan payments, depreciation and amortization schedules), business ratios and fiscal-period functions now work in queries and formulas on every plan, in place of the Financial tools."

### As built (slice 10)

- **The transform-handle machinery went with the indicator tool** (decided at the slice, 2026-12-22). `technical_indicator` was its only kind, so `transform-fold.ts`, `produceFromTransform`, the `_transform` handle meta, the cursor re-fold and the result sink's `transform` arm are removed rather than left empty. A transform handle still cached in Redis reads as a saved copy until its TTL lapses.
- **The retired refresh is the house refusal, not a new response shape.** `PortalVizRefreshService` answers a pipeline carrying a `transform` with `422 VIZ_WIDGET_NOT_REFRESHABLE`, message "This result can no longer be refreshed.", `details.reason: "retired_transform"` (`RETIRED_TRANSFORM`). `useWidgetRefresh` reports `retired`, and the table, chart and map widgets show `StoredResultNoticeUI` with reason `retired`. A pin of a transform pipeline is still refused at pin time.
- **Dependencies:** `technicalindicators` is dropped along with `financial`. Core's unused `pureMath` capability helper is removed (no pack tool is pure-math now).
- **Rule 3's test** is a `tools.service.test.ts` case: the catalog's `standard` tier builds `sql_query`, whose description lists NPV, IRR and PMT. The tier gate lives in the tool builder, so that is where it's pinned.
- **Prompt patterns:** three lines in SQL Guidance (VaR / CVaR, portfolio metrics, indicators); the stable prompt stays inside its budget.
- **Docs:** `TIER_PRICING_MODEL.md` gains a dated update line rather than a rewrite of the 2026-09-02 decision record. `DEMO_ORG.runbook.md` step 8 runs `PMT` / `AMORTIZATION_SCHEDULE` / `IRR` through `sql_query`. The release note says "every query" (formulas ship with #1372).

### As built (adversarial walk)

- **Run-time refusals.** `translateExecutionError` gains `executionValueError(code, message)` (`portal-sql-parse.util.ts`): SQLSTATE class 22 (division by zero, a date or number out of range, text a cast can't read) is 400 `PORTAL_SQL_FORBIDDEN`, reason `data_error` with `sqlstate`, "the query failed on a value: <a fixed phrase for the code, e.g. division by zero>. Guard the value (NULLIF(divisor, 0), a range check) or cast it." Never Postgres's message, which can quote the value: session views aren't security barriers, so a caller's condition can run on a row the view's filter excludes (security review of the walk fixes); 42809 "OVER specified, but irr is not a window function" is reason `not_a_window_function`, naming the function and a library function's signature. Both reached the agent as a bare "Failed query" before. `sql_query` adds the `function_lookup` pointer to `not_a_window_function`.
- **0170 `ROUND` overloads.** `platform.round(double precision | integer | bigint, integer)` convert to numeric and call `pg_catalog.round`, so `ROUND(x, 2)` over a float resolves (it was a wrong-argument-types refusal), and a whole number keeps every digit rather than resolving to the float form. `ROUND` is now `implementation: "platform"`, as MIN and MAX are.

### As built (slice 11): aggregates at volume

Measured with `npm run bench:platform-aggregates` (`apps/api/src/scripts/bench-platform-aggregates.ts`, refuses any database but `portal_ai_test`) on the test database: PostgreSQL 17.10, `work_mem` 4MB, 2 parallel workers, the API's 30 s statement timeout. The rows sit in an unlogged table, since a temp table is never scanned in parallel. Each group's flows are conventional (one outflow, then inflows 30 days apart). The plan placed the script in `apps/api/scripts/`; the API's scripts live in `src/scripts/`, so it went there.

| Function | 1M rows, 1 group: before → after | 10M rows, 1 group: before → after | 10M rows, 100k groups: before → after | Native (10M, 1 / 100k groups) |
|---|---|---|---|---|
| MEDIAN | 0.29 → 0.27 s | 2.91 → 2.81 s | 10.6 → 6.5 s | `percentile_cont`: 1.6 / 2.5 s |
| PERCENTILE | timed out (100k rows did too) → 0.28 s | timed out → 2.35 s | 21.9 → 2.27 s | `percentile_cont`: 1.9 / 2.1 s |
| STDEV, VAR | 0.02 s | 0.2 s | 0.8 s | `stddev_samp`, `var_samp`: same |
| NPV | 0.70 → 0.82 s | 21.6 s, and NULL → 7.7 s | 8.7 → 9.2 s | — |
| IRR | → 1.7 s | → 13.9 s | timed out → 25.5 s | — |
| XNPV | timed out → 0.64 s | timed out → 7.2 s | timed out → 6.8 s | — |
| XIRR | timed out → 1.9 s | timed out → 18.7 s | timed out → 24.6 s | — |
| EMA | 1.3 s | 12.7 s | 13.5 s | — |
| PERIOD_OF, built-in set, per row | 5.4 → 0.16 s | timed out → 1.3 s | | — |
| PERIOD_OF, stored set, per row | 23 → 11.5 s | timed out | | — |
| PERIOD_OF, stored set, day first | 0.08 s | 0.30 s | | — |

The before numbers are 0164–0166 with the first benchmark's flows; IRR's "before" was not comparable (those flows had no root), so it shows only the after. What `0168_platform-aggregates-at-volume` changed, and why:

- **PERCENTILE, XNPV and XIRR lost their aggregate forms** (decided at the slice, 2026-12-22). A multi-argument aggregate's state can't grow in place: only the built-in one-argument `array_append` does, and SQL and PL/pgSQL state functions (five tried) copy it on every row, so a 100k-row group passed the timeout. Over rows they take `array_agg(...)`, which grows linearly; PERCENTILE gained `PERCENTILE(number[], fraction)`. Calling a dropped form is Postgres's 42883, which the gate turns into `wrong_argument_types` naming the array signature. MEDIAN, NPV, IRR, STDEV, VAR and EMA keep their aggregate forms.
- **MEDIAN and PERCENTILE sort with `percentile_cont`** over the array, which interpolates exactly as the old `_percentile_of` did; `_sorted` and `_percentile_of` are dropped. MEDIAN declares `SSPACE`, so the planner knows its state is large. It has no combine function: merging partial arrays with `array_cat` copies them, which measured slower than one process.
- **MEDIAN over many groups stays 2.6× native**, outside the plan's 2× target. The gap is its `float8[]` transition (about 0.4 µs a row) against `array_agg`'s internal state; `PERCENTILE(array_agg(x), 0.5)` runs at native speed, and only a C function could close it. One group is 1.8×.
- **NPV no longer opens a subtransaction per row.** Its state function's `EXCEPTION` block became explicit guards. That fixed a correctness bug as well: over 10M flows a distant flow's discount factor overflowed, and the whole NPV came back NULL. A flow too distant to discount now counts as 0, as the solvers' `_pv_at` already treated one, and the array form does the same instead of raising `value out of range`.
- **The rate solver** (IRR, XIRR) evaluates the present value and its slope in one pass (`_pv_and_slope`, replacing `_pv_slope_at`) and is Newton safeguarded once it has bracketed the root (rtsafe: a step that leaves the bracket, or fails to halve the last, bisects), so an overshoot far to the left, where each Newton step moves about (1 + r) / n, no longer crawls for the whole budget. Flows that change sign once have exactly one rate, so the search starts from the rate equating inflows and outflows at their average times; other flows start from `guess`, as before. IRR's time array comes from `generate_series`, and `_flow_years` fills its array in place with float8 division (the numeric division was most of its cost, and gives the same values); 0163's `t := t || x` loops copied the array every element.
- **PERIOD_OF, PERIOD_START and PERIOD_END** are single-expression SQL, so the planner inlines them: a built-in calendar set at offset 0 is date arithmetic on the row (and parallel safe once the key is a literal), and anything else calls `_period_name` / `_period_start` / `_period_end`, which look a stored set's current period up directly and fall back to `_period`. A stored-set lookup still costs about 10 µs a row, so per-row PERIOD_OF over 10M rows misses the timeout; PERIOD_OF's description says to total by day first and take the period of each day (decided at the slice, 2026-12-22), and the benchmark times that pattern.
- **A transform expression is evaluated one row at a time** (decided after the code review, 2026-12-22). `transform_entity_records` reads its source a page at a time, so an aggregate was refused by Postgres's own message, and a window function (`EMA(...) OVER`, a rolling `avg`, `lag`) ran over one page and restarted at each page boundary, quietly wrong past the first page. `parsePortalSqlExpression` now refuses either, in a target or a WHERE fragment: `400 PORTAL_SQL_FORBIDDEN`, `details: { reason: "row_set_function", function }`, by aggregate syntax (`*`, `DISTINCT`, an ORDER BY inside the call, `FILTER`, `WITHIN GROUP`), `OVER`, or an aggregate's name. The tool's `expression.value` says so, and the troubleshooting entry "The assistant won't fill a column with a running total, rolling average or group statistic" explains it. Computing such a column over the whole source and writing it back is a follow-up ticket.
- **Tests:** six cases in `platform-functions.integration.test.ts` (MEDIAN under a forced-parallel plan equals the serial one, over blanks and no rows; PERCENTILE over `array_agg`; NPV past the overflow, over rows and an array; IRR and XIRR over 5,000 flows at a known rate; the dropped form's refusal) and two in `portal-sql-period-functions.integration.test.ts` (the inlined and stored-lookup paths equal `_period` day by day across the span's edges, with offsets). No case asserts a time.

## Migration

There are seven hand-written migrations, `0162`–`0168` (§3), one per plan slice. Each journal entry is generated with `npm run db:generate -- --custom --name <name>`, then the SQL is filled in. They change no schema tables, so there are no Zod/Drizzle model changes. They follow `0158` (period sets) and `0161` (decimals) by index.

## Seed

There's no seed change beyond the demo pack list (`seed-org.ts:40` lists packs from the schema, so it follows). The tier rows are reconciled by the migration and by `portalops tier apply` from the edited catalog.

## TDD test plan

Run per package: `npm run test:unit` (core, api, web) and `npm run test:integration` (api), filtered to the touched files with `-- --testPathPattern`.

### core (`packages/core/src/__tests__/`)
- `registries/function-library.test.ts`: the invariants of §1; that `functionSignature` handles optional, variadic and literal params; that `findFunction` is case-insensitive; that every library family is non-empty. (~14)
- `content/function-search.test.ts`: the alias routes ("loan payment" → PMT first, "debt service coverage" → DSCR); exact name wins; family filter; miss. (~8)
- `content/help-findability.test.ts` + `fixtures/help-paraphrases.ts`: every function by name; the six new paraphrases. Existing paraphrases still pass. (~+8)
- `content/help-url.util.test.ts`: `functionHelpUrl("PMT")`. (~2)
- `registries/builtin-toolpacks.test.ts`, `tier-catalog.test.ts`, `station-data-packs.test.ts`, `tool-capabilities.test.ts`, `tool-phase-labels.test.ts`: financial gone; `function_lookup` capability (not always available); `sql_query` declares it. (~6 edits)
- `models/tool-capability.model.test.ts`: `companions` accepts system slugs only, refuses self-reference; `customToolCapabilityError` refuses companions. (~3)
- `registries/function-library.test.ts`: `isReservedFunctionName` by name and sqlName, case-insensitive. (~2)

### api unit (`apps/api/src/__tests__/`)
- `services/portal-sql-parse.util.test.ts`: `calls` argCount, `count(*)`, string literals, nonliteral positions, nested calls, aggregate `ORDER BY`; derived allowlists equal the frozen pre-change names ∪ the new library; `collectPeriodSetKeys`. (~12)
- `services/portal-sql-validation.util.test.ts`: each refusal reason and message (unknown, arity low and high, variadic, non-literal key, period in transform); `replace(…)` now passes while `REPLACE INTO` still fails; `FROM amortization_schedule(…)` passes. (~12)
- `services/portal-sql-errors.test.ts` (or the existing service test): 42883/42804 translation, known and unknown names. (~3)
- `services/curated-view-filter-sql.util.test.ts`: a schedule in a filter is refused. (~1)
- `tools/function-lookup.tool.test.ts`: result shape, top 5, miss, compact entry. (~5)
- `services/tools.service.test.ts` + `agent-prefix.budgets.ts`: `function_lookup` built with `data_query` and absent without any declaring tool; built once even if several tools declare it; financial tools never built; budgets. (~5)
- `tools/tool-companions.guard.test.ts` (new): every tool slug named in a built-in tool's description, schema or refusal constants is always available or a declared companion. Seeded negative cases prove that a removed declaration and an undeclared citation both fail. (~4)
- `prompts/system.prompt.test.ts`: no `financial` profile; SQL Guidance holds the patterns and the lookup rule. (~3)
- `services/portal-viz-refresh` test: a stored `technical_indicator` block → `retired_transform`. (~1)
- Deleted: `financial.compute.tool.test.ts`, `technical-indicator.tool.test.ts`, `var-cvar.pushdown.test.ts` and the financial `analytics.service.test.ts` blocks.

### api integration (`apps/api/src/__tests__/__integration__/`)
- `services/platform-functions.integration.test.ts` (new):
  - Every `implementation: "platform"` entry exists in `platform` with its declared arity range; the reader role can EXECUTE.
  - Spreadsheet reference fixtures for each financial function: closed forms to 10 places, solvers to 6.
  - IRR and XIRR non-convergence → NULL.
  - Ratios, including the zero bases → NULL; MARGIN(100, 60) = 0.4.
  - MIN and MAX: 2+ args scalar, one-arg aggregate unchanged.
  - The spike cases: IF short-circuits `1/x` over a zero row; IFS; SWITCH default.
  - DATEDIFF, EDATE, EOMONTH, WEEKDAY against spreadsheet values; TODAY in the org zone.
  - Schedules: row count, `balance` ends at 0, Σpayment = principal + Σinterest; an unknown method gives no rows.
  - EMA as a window; MEDIAN, PERCENTILE, STDEV, VAR.
  - `SELECT IRR(amount ORDER BY period) … GROUP BY property` over 10k groups under the timeout.
  - (~45)
- `services/portal-sql-period-functions.integration.test.ts` (new):
  - PERIOD_OF, START and END on built-ins, `fiscal_year` with and without a fiscal set, a stored custom set with a one-off window (Mar 15 – Sep 14) alongside quarters, and offset ±n.
  - A calendar edit changes the result.
  - Org B's key is unknown to an org A query; an unknown key gives the refusal with known keys.
  - A date outside the span → NULL.
  - (~12)
- `services/portal-sql-units.integration.test.ts`: PMT over a USD column → USD; PER_UNIT(USD, sq ft) → "USD / sq ft"; MARGIN unitless; `SELECT *` untouched. (~5)
- `services/period-set-reference.service.integration.test.ts` + `routes/period-sets.router.integration.test.ts`:
  - A pin using PERIOD_OF with a set blocks its delete (409 naming the pin).
  - A curated view filter likewise.
  - Deleting the pin or view frees the set.
  - A pin with an unknown key is refused and leaves no pin row.
  - (~6)
- `services/portal-sql-reader-role.integration.test.ts`: the reader can't create in `platform`; can't read `period_set_periods` directly. (~2)
- `services/bulk-transform-sql-gate.integration.test.ts`:
  - PMT and `PERIOD_OF(date, 'fiscal_quarter')` in a transform give the same values as the same expression in `sql_query`.
  - An org B key is unknown to an org A transform.
  - After a batch, the pooled connection holds no `_period_set_periods`.
  - (~4)
- Migration: a test runs 0167's retirement block twice over seeded `station_toolpacks` / `tiers` rows holding `financial`, then checks the rows are retired, the array is stripped, and a station left with no packs still loads. (~3)
- `routes/toolpacks.router.integration.test.ts`, `station-toolpacks.repository.integration.test.ts`, `setup.ts`: financial removed. (~3 edits)
- Tier: a Free-tier org calls `SELECT NPV(0.1, ARRAY[…])` through `sql_query`. (~1)

### web (`apps/web/src/__tests__/`)
- `FunctionReference.component.test.tsx`: grouped by family, signature, example, NULL note, the anchor ids, axe. (~5)
- `Help.view.test.tsx`: the Functions tab and deep link `?tab=functions#function-entry-pmt` scroll target. (~2)
- `help-block-renderer` test: a `function` entry. (~1)
- ToolPack chip, util, icon, StationList and Toolpacks view tests: financial removed. (~5 edits)

**Totals ≈ 187 cases** (about 152 new, 35 edited).

## Acceptance criteria

- [ ] Each financial function matches the spreadsheet for the reference inputs: closed forms to 10 places, solvers to 6.
- [ ] `SELECT property, IRR(amount ORDER BY period) FROM cash_flows GROUP BY property` works in `sql_query` over any number of records.
- [ ] `SELECT * FROM AMORTIZATION_SCHEDULE(200000, 0.06, 360)` returns 360 rows. The payments total the principal plus the interest, and the balance ends at 0.
- [ ] The Financial pack is gone from the tier catalog, the toolpack registry, the agent prompt and the site. A Free org's `sql_query` computes NPV.
- [ ] `MARGIN(100, 60)` is 0.4, and `DSCR(noi, debt_service)` matches the hand calculation. `DSCR(noi, 0)` is NULL.
- [ ] Searching Help or `function_lookup` for "debt service coverage" finds DSCR, and "loan payment" finds PMT with its signature and example.
- [ ] `PMT(0.05, 360)` is refused with PMT's signature and `function_lookup`'s name. An unregistered function is refused naming `function_lookup`.
- [ ] `PERIOD_OF(date, 'fiscal_quarter')` returns the period from the org's calendar, and changes when the calendar does. A one-off Mar 15 – Sep 14 window works alongside quarters.
- [ ] A pin calling `PERIOD_OF(…, 'campaign_window')` blocks deleting that set (409). `PERIOD_OF(d, some_column)` is refused.
- [ ] Every library function has a Help entry with its signature and an example, findable by its spreadsheet name, and `functionHelpUrl` deep-links to it.
- [ ] `IRR` with no sign change and `GROWTH_RATE(x, 0)` return NULL inside a multi-row query without failing it.
- [ ] `TODAY` and `NOW` are `volatile: true` in the registry.
- [ ] A station with `data_query` has `function_lookup`, and a station without any tool that declares it doesn't. Removing `sql_query`'s `companions` declaration fails CI.
- [ ] `docs/EXPRESSION_VOCABULARY.md` states the two axes and five rules, and the root `CLAUDE.md` points to it.
- [ ] Old conversations with Financial tool calls still open, and a stored `technical_indicator` chart says it can no longer be refreshed.

## Risks & rollback

- **The Help ranking shifts** as ~80 documents join the corpus. *Detected by* the findability and paraphrase suites. *Mitigation:* re-tune the floor in the same slice.
- **Solver performance** at volume. *Detected by* the 10k-group integration test, and measured by `npm run bench:platform-aggregates` (slice 11). The 30s statement timeout is the hard bound (fail-closed: the query times out, and no partial result is served).
- **Name resolution surprises** (MIN and MAX overloads, IF inlining). *Detected by* slice 1's spike before anything else lands. *Fallback:* CASE rewrite at the gate (Key decision 11).
- **The derived allowlist loses a name** an existing pin uses. *Detected by* the frozen-names test, and `scripts/scan-pinned-pipelines.ts` run against app-dev before merge.
- **Reader role missing on an install.** The library is granted to `PUBLIC`, so it needs no reader-specific grant; `PortalSqlReaderRoleService.assertUsable` still fails closed without the role. The migrations are `CREATE OR REPLACE`, so a re-run is safe.
- **Rollback.** Migrations are forward-only. A defective function is replaced by a new `CREATE OR REPLACE` migration. Reverting the code leaves `platform` installed but unused. The Financial pack can't come back without re-adding the code, which is acceptable because there's no critical production data. A stale `financial` slug degrades quietly if anything re-adds one.

## Files touched

**New**
- `packages/core/src/registries/function-library.ts`, `content/function-search.util.ts`
- `apps/api/drizzle/0162`–`0168` (`platform-schema`, `platform-financial`, `platform-aggregates`, `platform-ratio-float`, `platform-period-functions`, `retire-financial-pack`, `platform-aggregates-at-volume`), each with its journal entry and snapshot
- `apps/api/src/tools/function-lookup.tool.ts`
- `apps/api/src/__tests__/tools/tool-companions.guard.test.ts`
- `docs/EXPRESSION_VOCABULARY.md` (durable)
- `apps/web/src/components/FunctionReference.component.tsx` (+ stories)
- `release-notes/unreleased/1370-platform-sql-functions.md`
- The tests listed above

**Edit**
- core: `models/tool-capability.model.ts`, `registries/index.ts`, `builtin-toolpacks.ts`, `tier-catalog.ts`, `station-data-packs.ts`, `tool-phase-labels.ts`, `tool-capabilities.ts`, `content/help-search.util.ts`, `help-url.util.ts`, `faq.util.ts`, `glossary.util.ts`
- api:
  - SQL gate and session: `portal-sql-parse.util.ts`, `portal-sql-validation.util.ts`, `portal-sql.service.ts`, `curated-view-filter-sql.util.ts`, `portal-map-tile.service.ts`, `dissolve-precompute.processor.ts`
  - Transforms: `bulk-transform.service.ts`, `transform-entity-records.tool.ts`
  - Pin and curated-view writes: `portal-result-pin.service.ts`, `routes/portal-results.router.ts`, `pin-definer-change.service.ts`, `curated-view.service.ts`, `curated-view-delete.service.ts`
  - Viz refresh: `portal-viz-refresh.service.ts`, `transform-fold.ts`
  - Agent tools and prompt: `tools.service.ts`, `sql-query.tool.ts`, `platform-help.tool.ts`, `system.prompt.ts`, `analytics.service.ts`, `__tests__/services/agent-prefix.budgets.ts`
  - `apps/api/package.json`
- api deletions: the 11 Financial tool files, `technical-indicator-stream.ts`
- web: `views/Help.view.tsx`, `utils/routes.util.ts`, `utils/help-block-renderer.util.tsx`, `utils/tool-pack-icons.util.ts`
- site: `pages/features.astro`, `lib/site-config.fixture.json`
- docs: `DEMO_ORG.runbook.md`, `TIER_PRICING_MODEL.md`, root `CLAUDE.md` (the "What changed → what to check" row)

## Next step

`docs/PLATFORM_SQL_FUNCTION_LIBRARY.plan.md` sequences this as about ten test-first slices on this branch:
1. A spike on IF, MIN/MAX and aggregate resolution.
2. The registry, with the derived allowlist and the frozen-names test.
3. The `platform` schema with math, text, date, logic and ratios.
4. Financial closed forms and solvers on reference fixtures.
5. Aggregates, EMA and schedules.
6. Gate calls, arity, refusals and error translation.
7. The period view, functions and reference registration.
8. Result units.
9. Companion composition and its guard test, `function_lookup`, the `sql_query` description, the prompt, the Help surface and `EXPRESSION_VOCABULARY.md`.
10. Financial retirement (fixtures move first), copy and the release note.
