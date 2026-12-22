# Platform SQL function library — Plan

**This plan implements #1370, sequenced test-first:**
- the core function registry and derived allowlist;
- the `platform` schema and the one shared scope helper;
- the functions family by family;
- `function_lookup` with companion composition;
- the gate's refusals;
- the period functions and their reference registration;
- result units and the Help Functions surface;
- finally the Financial pack's retirement and the durable architecture doc.

Spec: `docs/PLATFORM_SQL_FUNCTION_LIBRARY.spec.md`. Discovery: `docs/PLATFORM_SQL_FUNCTION_LIBRARY.discovery.md`. Issue: #1370 (standalone). It builds on **shipped #1349** (exact decimals, units) and **shipped #1350** (period sets, `period_set_references`, `PeriodSetReferenceService`, `period_lookup`), both on `main`.

There is a pre-slice spike (not committed), then ten slices. Each slice sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1370-platform-sql-function-library` / PR #1416**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, filtered to the touched files. Never invoke jest directly.

```bash
cd packages/core && npm run test:unit -- --testPathPattern <files>
cd apps/api      && npm run test:unit -- --testPathPattern <files>
cd apps/api      && npm run test:integration -- --testPathPattern <files>
cd apps/web      && npm run test:unit -- --testPathPattern <files>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` (and `npm run build` when core changes) at the boundary.
5. Move to the next slice.

**One deviation from the spec, to confirm:** the spec's single migration `0162` becomes **six forward migrations (0162–0167), one per slice that installs or retires something** (slice 6 added the sixth). Each slice then migrates on its own, and a local database that applied an earlier slice never has to re-run an edited migration. The spec's §3 content is unchanged, only split; its Migration section is updated in the same commit as this plan.

**Sequencing rationale:**

- **Spike:** proves IF inlining and short-circuiting, MIN/MAX overload resolution, an ordered aggregate, and a `STABLE` SQL function over a temp view, all under the reader role with `search_path`. Its outcome decides whether slice 6 carries a CASE rewrite.
- **Slice 1:** the registry with **native entries only**, plus the derived allowlist. Behaviour is unchanged, which the frozen-names test proves. Every later slice adds a family's registry entries together with its functions, so "every platform entry exists in Postgres" is green at every boundary.
- **Slice 2:** the `platform` schema, grants and `applyPlatformSqlScope` (search path), threaded through every executor including bulk transform. It also carries the first, simplest families (math, text, date, logic, ratios). It unblocks every later function slice.
- **Slice 3:** financial closed forms and solvers, with array forms. Its reference fixtures come from the Financial tools, which still exist; they're retired only in slice 10.
- **Slice 4:** aggregates, EMA and the schedules.
- **Slice 5:** companions + `function_lookup` + the generated `sql_query` description. This lands **before** the gate refusals, so no refusal ever names a tool that doesn't exist, and the guard test that enforces it lands with it.
- **Slice 6:** the gate: call details, arity, error translation and the `REPLACE` fix.
- **Slice 7:** the period functions: the view, literal keys, unknown-key refusals and reference registration on save. They need slice 2's scope helper and slice 6's call details.
- **Slice 8:** result units. They need the unit rules of slices 2–4 and the parsed target list from slice 6.
- **Slice 9:** the Help Functions surface over the finished library.
- **Slice 10:** the Financial pack's retirement, prompt patterns, copy, `EXPRESSION_VOCABULARY.md` and the `CLAUDE.md` row. It comes last, so the replacements are all live before anything is removed.

---

## Spike (pre-slice, not committed) — done 2026-12-22

**Outcome: every case passed, so slice 6 carries no CASE rewrite.**
- IF parses as a `FuncCall` and short-circuits row by row.
- `min(3, 2)`, `min(5, 4, 1)` and `min(1, 2.5)` resolve to the scalar overloads, while `min(col)` stays the aggregate.
- An ordered aggregate takes `ORDER BY` inside the call.
- A `STABLE` SQL function reads a temp view created after it.
- `trim` and `round` keep their native meaning.
- One finding for slice 2: `LEAST`/`GREATEST` are grammar constructs, so bodies use them bare (`pg_catalog.least` doesn't exist). The spec §2 note is updated.

The original spike brief follows.


Before any slice, resolve the spec's Key decision 11 and the resolution risks. The work is a throwaway integration test in `apps/api/src/__tests__/__integration__/` that, inside one rolled-back transaction:
1. creates a scratch schema;
2. `CREATE FUNCTION scratch.if(boolean, anycompatible, anycompatible)` as a `LANGUAGE sql IMMUTABLE` CASE body;
3. adds `scratch.min(anycompatible, anycompatible)` and `scratch.min(anycompatible, anycompatible, VARIADIC anycompatiblearray)`;
4. adds an ordered aggregate `scratch.irr_spike(numeric ORDER BY …)` with a PL/pgSQL final function;
5. adds a `STABLE` SQL function reading `pg_temp._spike_view`, created with `check_function_bodies = off`;
6. creates the temp view;
7. runs `SET LOCAL search_path = scratch, public` and `SET LOCAL ROLE portalai_sql_reader`.

It asserts:
- `SELECT if(x = 0, NULL, 1 / x)` over rows that include `x = 0` returns NULL without a division error;
- `min(1, 2)` gives 1, while `min(col)` stays the aggregate;
- `if(…)` parses through `libpg-query` as a `FuncCall` named `if`;
- the ordered aggregate accepts `ORDER BY` inside the call;
- the temp-view function resolves per session.

**Outcome recorded on PR #1416** as a comment.
- **All pass:** slice 6 carries no rewrite.
- **IF doesn't short-circuit:** slice 6 adds the CASE rewrite (spec Key decision 11) for `if`, `ifs` and `switch`, using `libpg-query` deparse, and slice 2's IF tests move to slice 6.
- **MIN/MAX is ambiguous:** they drop to the 2-argument overload plus a fixed set of 3–10-argument overloads.

The test file is deleted, not committed.

---

## Slice 1 — Registry with native entries + derived allowlist

The core registry exists and the allowlist is derived from it, with nothing installed yet. Behaviour is unchanged: the derived sets equal today's.

**Files**

- New: `packages/core/src/registries/function-library.ts`: the types (spec §1); `FUNCTION_LIBRARY` holding **compact** `sql`/`spatial` entries for every name in today's two sets, and **library** native entries for ROUND, CEILING, FLOOR, ABS, MOD, POWER, CONCAT, LEFT, RIGHT, UPPER, TRIM, COALESCE and NOW (params, arity, unit, example, `nullWhen`; NOW `volatile`); `findFunction`, `isLibraryFunction`, `functionSignature`, `FunctionNameSchema`, `isReservedFunctionName`, `LIBRARY_FAMILIES`.
- Edit: `packages/core/src/registries/index.ts`: export it.
- Edit: `apps/api/src/services/portal-sql-parse.util.ts`: `PORTAL_SQL_ALLOWED_FUNCTIONS` and `POSTGIS_ALLOWED_FUNCTIONS` become derived from `FUNCTION_LIBRARY`, and the literal sets are deleted. Export `RESERVED_VERBS` and the side-effect prefix regex from `portal-sql-validation.util.ts` for the guard.
- New: `apps/api/src/__tests__/services/fixtures/allowed-functions-pre-1370.ts`: today's names, frozen (generated once from the current sets before they're deleted).
- New: `release-notes/unreleased/1370-platform-sql-functions.md` (`kind: feature`, spec §11's sentence). This is the first shipped-source change.

**Steps**

1. **Tests:**
   - The spec's core `registries/function-library.test.ts` (~14 + ~2): the invariants, `functionSignature` (optional, variadic), case-insensitive `findFunction`, `isReservedFunctionName` by name and sqlName.
   - In `portal-sql-parse.util.test.ts`, the derived sets **equal** the frozen fixture exactly.
   - An api test checks no `sqlName` matches `RESERVED_VERBS` or the side-effect prefixes.

   Run; fail.
2. **Implement** the registry, then derive the sets. Generate the compact entries from the frozen list in one pass, and add each one-line description by hand. Green.
3. Lint + type-check + `npm run build` (core's NodeNext build needs `.js` on relative imports).

**Done when:** the registry tests pass; the derived allowlist equals the frozen one; every existing `portal-sql-*` and `curated-view-filter-sql` test still passes, since the latter spreads the set at `:367`.

**Risk:** a compact entry's description mis-states a native function. These are lookup-only, so it's low risk; review the list once.

---

## Slice 2 — `platform` schema, the scope helper, and the simple families

Functions resolve by bare name in every executor, and the math, text, date, logic and ratio families are installed.

**Files**

- New: `apps/api/drizzle/0162_platform-schema.sql` (+ journal + snapshot; `npm run db:generate -- --custom --name platform-schema`):
  - `CREATE SCHEMA` / `REVOKE CREATE`;
  - the functions MIN, MAX, SUBSTITUTE, DATEDIFF, EDATE, EOMONTH, WEEKDAY, TODAY, IF, IFS (1–10 pairs), SWITCH (1–10 pairs), MARGIN, GROWTH_RATE, CHANGE, SHARE_OF_TOTAL, PER_UNIT, CAP_RATE, DEBT_YIELD and DSCR (spec §2 bodies and NULL rules);
  - `USAGE` on the schema to `PUBLIC`, `CREATE` revoked (spec §3 step 4); functions keep the default `EXECUTE` to `PUBLIC`, so later migrations need no grants.
- Edit: `packages/core/src/registries/function-library.ts`: the library entries for those functions.
- Edit: `apps/api/src/services/portal-sql.service.ts`:
  - `applyPlatformSqlScope(tx, organizationId)` (search path only in this slice);
  - `OpenSqlSessionOptions.organizationId` (required), with `openSqlSession` calling the helper before the view DDL;
  - every caller passes the org id (`runSqlQuery`, the second entry point, the `:2279` dry-run).
- Edit: `portal-map-tile.service.ts`, `queues/processors/dissolve-precompute.processor.ts`: pass `organizationId`.
- Edit: `bulk-transform.service.ts`: the `EXPLAIN` (`:203`), count (`:250`) and batch reads (`:318`, `:341`) each run in `db.transaction`, calling `applyPlatformSqlScope` first.

**Steps**

1. **Tests:**
   - New `__integration__/services/platform-functions.integration.test.ts`:
     - every `implementation: "platform"` entry exists in `platform` with its arity range;
     - the reader can EXECUTE them;
     - MIN/MAX (2+ args scalar, 1-arg aggregate unchanged);
     - IF/IFS/SWITCH, including the short-circuit case and SWITCH's default;
     - DATEDIFF/EDATE/EOMONTH/WEEKDAY against spreadsheet values;
     - TODAY in the org zone;
     - every ratio, including MARGIN(100, 60) = 0.4 and each zero base → NULL;
     - SUBSTITUTE.
   - `portal-sql-reader-role.integration.test.ts`: the reader can't `CREATE` in `platform`.
   - `bulk-transform-sql-gate.integration.test.ts`: a `MARGIN(...)` transform equals the same expression in `sql_query`.
   - Map-tile and dissolve tests still pass with the org id threaded.

   Run; fail.
2. **Implement** the migration, the entries, the helper and the threading. Green.
3. Lint + type-check.

**Done when:** a `sql_query` in any org can call `DSCR(noi, debt_service)` and `IF(...)` by bare name, and a bulk transform gets the same answer.

**Risk:** this is the widest slice (every executor). The existing map-tile, dissolve and view-session integration suites are the regression net. Run them all in this slice.

---

## Slice 3 — Financial closed forms and solvers (array forms)

**Files**

- New: `apps/api/drizzle/0163_platform-financial.sql`:
  - PMT, PV, FV, SLN, DB, DDB, IPMT, PPMT, CUMIPMT, CUMPRINC, PRICE, YIELD and DURATION;
  - the array forms `NPV(rate, numeric[])`, `XNPV(rate, numeric[], date[])`, `IRR(numeric[], [guess])` and `XIRR(numeric[], date[], [guess])`;
  - the solvers in PL/pgSQL (Newton with a bisection fallback, 100 iterations, 1e-10 tolerance, NULL when there's no root);
  - grants.
- Edit: `function-library.ts`: those entries, with the `same_as` unit rules.
- New: `apps/api/src/__tests__/__integration__/services/fixtures/financial-reference.ts`: spreadsheet reference inputs and outputs. These are seeded from `financial.compute.tool.test.ts` and `analytics.service.test.ts`'s financial blocks (inputs plus the spreadsheet value), and cross-checked against a spreadsheet for every function those tests don't cover (DB, IPMT, PPMT, CUMIPMT, CUMPRINC, PRICE, DURATION).

**Steps**

1. **Tests:** platform-functions integration, financial block:
   - each function against the fixtures (closed forms to 10 places, solvers to 6);
   - IRR with no sign change → NULL;
   - XIRR with mismatched lengths → NULL;
   - YIELD that doesn't converge → NULL;
   - spreadsheet signs (PMT of a positive loan is negative);
   - a Free-tier org's `sql_query` computes `NPV(0.1, ARRAY[…])`.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** every financial scalar matches the spreadsheet, and the Financial tools still exist and pass (nothing is removed yet).

**Risk:** the bond basis conventions (0–4). Fixtures cover each basis for PRICE. A basis that can't be matched is a kick-back to the spec, not a silent drop.

---

## Slice 4 — Aggregates, EMA and schedules

**Files**

- New: `apps/api/drizzle/0164_platform-aggregates.sql`:
  - the aggregates `NPV(rate, value ORDER BY …)`, `XNPV(rate, value, date)`, `IRR(value ORDER BY …)`, `XIRR(value, date)`, MEDIAN, PERCENTILE, STDEV, VAR and EMA, with state and final functions `platform._<agg>_state` / `_final` that reuse slice 3's solvers;
  - `AMORTIZATION_SCHEDULE` and `DEPRECIATION_SCHEDULE` as `RETURNS TABLE`;
  - grants.
- Edit: `function-library.ts`: those entries (`kind: "aggregate"` / `"table"`).
- Edit: `apps/api/src/services/curated-view-filter-sql.util.ts`: `SET_RETURNING_FUNCTIONS` gains both schedules.

**Steps**

1. **Tests:**
   - Platform-functions integration:
     - the aggregate forms equal the array forms over the same flows;
     - `GROUP BY property` IRR;
     - EMA as `OVER (ORDER BY …)` against hand values;
     - MEDIAN, PERCENTILE (inclusive), STDEV and VAR as sample statistics;
     - `AMORTIZATION_SCHEDULE(200000, 0.06, 360)` gives 360 rows, with the balance ending at exactly 0 and Σpayment = principal + Σinterest;
     - DEPRECIATION_SCHEDULE for each method; an unknown method gives no rows;
     - the **10k-group IRR under the 30s timeout**.
   - Validation unit test: `FROM amortization_schedule(…)` passes.
   - `curated-view-filter-sql.util.test.ts`: a schedule in a filter is refused.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** the spec's IRR-over-records and amortization acceptance criteria hold.

**Risk:** solver performance at 10k groups. If it's over budget, tune the iteration start (a seeded guess from the array form) before touching the timeout.

---

## Slice 5 — Companion composition + `function_lookup`

**Files**

- Edit: `packages/core/src/models/tool-capability.model.ts`: `SystemToolSlugSchema`; `companions` with a refine that refuses self-reference; `customToolCapabilityError` refuses `companions`.
- Edit: `packages/core/src/registries/tool-capabilities.ts`: `SYSTEM_TOOL_CAPABILITIES: Record<SystemToolSlug, ToolCapability>`; the `function_lookup` entry (`alwaysAvailable: false`).
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`: `sql_query`'s capability gets `companions: ["function_lookup"]`.
- Edit: `packages/core/src/registries/tool-phase-labels.ts`: "Looking up functions".
- New: `packages/core/src/content/function-search.util.ts`: `searchFunctions(query, { family?, limit })` over help-search's BM25.
- New: `apps/api/src/tools/function-lookup.tool.ts` (spec §8).
- Edit: `apps/api/src/services/tools.service.ts`: an exhaustive `SYSTEM_TOOL_BUILDERS`; the `alwaysAvailable` tools are built from it; `buildCompanions` runs after pack and custom tools; `BUILTIN_TOOL_NAMES`.
- Edit: `apps/api/src/tools/sql-query.tool.ts`: the family/name lines generated from the registry; the quoted period-key rule; the pointer to `function_lookup`.
- Edit: `apps/api/src/services/portal-sql-parse.util.ts`: export `FUNCTION_LOOKUP_TOOL`.
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`: the `function_lookup` budget; `sql_query`'s budget re-measured (the commit says why).
- Edit: `apps/api/src/prompts/system.prompt.ts`: the "for an unfamiliar function, call function_lookup" line in SQL Guidance.

**Steps**

1. **Tests:**
   - core `tool-capability.model.test.ts` (~3);
   - `tool-capabilities.test.ts` (function_lookup not always available; `sql_query` declares it);
   - `function-search.test.ts` (~8: "loan payment" → PMT first, "debt service coverage" → DSCR, exact name wins, family filter, miss);
   - `tools/function-lookup.tool.test.ts` (~5);
   - `tools.service.test.ts` (~5: built with `data_query`, absent without a declaring tool, built once, budgets);
   - new `tools/tool-companions.guard.test.ts` (~4, with seeded negatives: a removed declaration fails, an undeclared citation fails);
   - `system.prompt.test.ts`: the lookup rule present.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check + core build.

**Done when:** a `data_query` station's agent can call `function_lookup("loan payment")` and get PMT's signature and example, and removing the companion declaration fails CI.

**Risk:** budget churn in `sql_query`'s description. The generated family list is kept to names only.

---

## Slice 6 — The gate: call details, arity, error translation, `REPLACE`

**Files**

- Edit: `apps/api/src/services/portal-sql-parse.util.ts`:
  - `ParsedFunctionCall` and `calls` (spec §4);
  - `assertFunctionCallsAllowed(parsed)` replaces `assertFunctionsAllowed`;
  - refusals with `details.reason`, `signature` and `lookupTool` (`unknown_function`, `wrong_arity`, `schema_qualified_function`);
  - messages name `FUNCTION_LOOKUP_TOOL`.
- Edit: every caller of `assertFunctionsAllowed` (`portal-sql-validation.util.ts`, `bulk-transform.service.ts`, `transform-entity-records.tool.ts` via `parsePortalSqlExpression`, `curated-view-filter-sql.util.ts`).
- Edit: `portal-sql-validation.util.ts`: `RESERVED_VERBS` skips a word followed by optional whitespace and `(`.
- Edit: `portal-sql.service.ts` `translateExecutionError`: 42883 / 42804 → `wrong_argument_types` or `unknown_function`, by registry name.
- If the spike said so: the CASE rewrite for `if`, `ifs` and `switch`, and slice 2's IF tests move here.

**Steps**

1. **Tests:**
   - `portal-sql-parse.util.test.ts` (~10): argCount, `count(*)`, string literals, non-literal positions, nested calls, aggregate `ORDER BY`.
   - `portal-sql-validation.util.test.ts` (~10): each reason and message; `PMT(0.05, 360)` refused with PMT's signature; a variadic MIN with 1 argument stays the aggregate (no refusal); `replace(…)` passes while `REPLACE INTO` still fails.
   - The error-translation tests (~3).
   - The tool-companions guard still green: the refusal constants name `function_lookup`, which is a declared companion.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** the spec's "PMT with two arguments is refused with its signature" and "unknown function names the lookup" criteria hold.

**Risk:** the `REPLACE` loosening. The AST gate's SELECT-only rule is the real barrier. Add a test that every `RESERVED_VERBS` statement form is still refused. This slice is the security review's focus.

---

## Slice 7 — Period functions and reference registration

**Files**

- New: `apps/api/drizzle/0166_platform-period-functions.sql`: `check_function_bodies = off`; PERIOD_OF, PERIOD_START and PERIOD_END (`STABLE`, over `_period_set_periods`, with optional offset); grants.
- Edit: `function-library.ts`: the period entries, with `literal: "period_set_key"` on the key param.
- Edit: `portal-sql.service.ts`: `applyPlatformSqlScope` builds `_period_set_periods` (spec §5: stored, fiscal-year alias, computed calendar sets); `openSqlSession` grants it to the reader; the `unknown_period_set` check in every executor; the `non_literal_argument` refusal goes live (`assertFunctionCallsAllowed` reads `literal`).
- Edit: `portal-sql-parse.util.ts`: `collectPeriodSetKeys`.
- Edit: `bulk-transform.service.ts`: `DROP VIEW pg_temp._period_set_periods` before each transaction commits.
- Edit: `portal-result-pin.service.ts` + `routes/portal-results.router.ts` (create and `/sources`, now one transaction with `replaceForReferrer`; delete → `removeForReferrer`), `pin-definer-change.service.ts`, `curated-view.service.ts` (create and update), `curated-view-delete.service.ts`.

**Steps**

1. **Tests:**
   - New `portal-sql-period-functions.integration.test.ts` (~12):
     - built-ins;
     - `fiscal_year` with and without a fiscal set;
     - a custom set with a Mar 15 – Sep 14 window next to quarters;
     - offset ±n;
     - a calendar edit changes the result;
     - an org B key is unknown in org A;
     - an unknown key is refused with the known keys;
     - an out-of-span date → NULL;
     - computed calendar names equal `period-set.util.ts`'s generator.
   - The non-literal key is refused (validation unit test).
   - `period-set-reference` + `period-sets.router` integration (~6): a pin or view using a set blocks its delete (409); deleting the pin or view frees it; a pin with an unknown key leaves no pin row.
   - `bulk-transform-sql-gate` (~3): the same PERIOD_OF value as `sql_query`; cross-org; no view left on the pooled connection.
   - `portal-sql-reader-role`: the reader can't read `period_set_periods` directly.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** the spec's period acceptance criteria hold, including the 409 and the refusal of `PERIOD_OF(d, some_column)`.

**Risk:** the pin create path moving into a transaction. The existing `portal-results.router` integration suite must stay green; run it whole.

---

## Slice 8 — Result units

**Files**

- Edit: `portal-sql.service.ts` `describeResultColumns`: the target-list pass (spec §6) for `same_as`, `per` and `builtin`, using the parsed statement already held by `runSqlQuery`.

**Steps**

1. **Tests:** `portal-sql-units.integration.test.ts` (~5): PMT over a USD column → USD; `PER_UNIT(USD, sq ft)` → "USD / sq ft"; MARGIN unitless; `SELECT *` untouched. Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** a pinned PMT column shows its currency.

**Risk:** a column-position mismatch. The pass only runs when the target list has no `*` and its length equals the field count.

---

## Slice 9 — Help Functions surface

**Files**

- Edit: `packages/core/src/content/help-search.util.ts`: `HelpSurface` gains `function`; `HELP_CORPUS` gains one document per library entry; `SURFACE_TAB`.
- Edit: `content/help-url.util.ts`: `HELP_TAB.functions`, `HelpEntrySurface`, `functionHelpUrl`.
- Edit: `content/glossary.util.ts`: "Function library" and "Period function". If either has an in-app route, also edit `apps/web/src/utils/glossary-routes.util.ts`.
- Edit: `apps/api/src/tools/platform-help.tool.ts`: `ENTRY_ID` accepts `function:`.
- Edit: `apps/web/src/utils/routes.util.ts` (`HelpTab.Functions`), `views/Help.view.tsx` (the tab), `utils/help-block-renderer.util.tsx` (a `function` entry).
- New: `apps/web/src/components/FunctionReference.component.tsx` (pure UI) + `FunctionReference.stories.tsx`.
- Edit: `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts`.

**Steps**

1. **Tests:**
   - `help-findability.test.ts` (every function by its name, plus the six paraphrases);
   - `help-url.util.test.ts`;
   - `platform-help.tool.test.ts` (a function entry cited);
   - web `FunctionReference.component.test.tsx` (~5 incl. axe);
   - `Help.view.test.tsx` (~2: the tab, and the deep link `?tab=functions#function-entry-pmt`);
   - the help-block renderer test.

   Run; fail.
2. **Implement.** If an existing paraphrase drops out of the top 3, re-tune `HELP_MATCH_FLOOR` and record the before/after in the commit. Green.
3. Lint + type-check + core build.

**Done when:** searching Help for "debt service coverage" opens DSCR's entry, and `functionHelpUrl("PMT")` deep-links to it.

**Risk:** the BM25 ranking shift. The findability suite is the gate, and the re-tune stays in this slice.

---

## Slice 10 — Retire the Financial pack; patterns, copy and the architecture doc

**Files**

- New: `apps/api/drizzle/0167_retire-financial-pack.sql`: the spec §3 step 5 `UPDATE`s.
- Delete (api):
  - the 11 Financial tool files, `services/technical-indicator-stream.ts`, and their `AnalyticsService` methods;
  - the `financial` dependency in `apps/api/package.json`, plus the lockfile;
  - `financial.compute.tool.test.ts`, `technical-indicator.tool.test.ts`, `var-cvar.pushdown.test.ts`, `__integration__/tools/var-cvar-pushdown.integration.test.ts`, and the financial `analytics.service.test.ts` blocks.
- Edit (api):
  - `tools.service.ts`, `agent-prefix.budgets.ts`;
  - `transform-fold.ts` (drop the kind), `portal-viz-refresh.service.ts` (`{ refreshable: false, reason: "retired_transform" }`);
  - `system.prompt.ts`: drop `PACK_ELSEWHERE.financial` and the profile; add the VaR/CVaR, portfolio and indicator pattern lines;
  - `compute-tool-purity.guard.test.ts`, `__integration__/setup.ts`.
- Edit (core): `builtin-toolpacks.ts`, `tier-catalog.ts`, `station-data-packs.ts`, `tool-phase-labels.ts`, `faq.util.ts:476`, `glossary.util.ts:323,332`, and the pinning tests.
- Edit (web): `utils/tool-pack-icons.util.ts` and the ToolPack chip, util, icon, StationList and Toolpacks view tests. Also the web rendering of a `retired_transform` refresh: "This result can no longer be refreshed."
- Edit (site): `pages/features.astro:88`, `lib/site-config.fixture.json`.
- Edit (demo and docs): `apps/api/src/demo/demo-data.ts`, `dataset-manifest.ts` as needed, `docs/DEMO_ORG.runbook.md`, `docs/TIER_PRICING_MODEL.md`.
- New: `docs/EXPRESSION_VOCABULARY.md` (spec §0: the axes, the five rules and their enforcement).
- Edit: root `CLAUDE.md`, a "What changed → what to check" row.

**Steps**

1. **Tests:**
   - The migration test (~3): it runs the retirement twice over seeded `financial` rows; the rows are retired and the tier array stripped; a station left with no packs still loads.
   - The viz-refresh test: a stored `technical_indicator` block → `retired_transform`.
   - The web rendering of that state.
   - `system.prompt.test.ts`: no financial profile, and the patterns present.
   - The core and web pinning tests updated to expect no `financial`.
   - The tool-companions guard and the build-name tests green with the tools gone.

   Run; fail.
2. **Implement** the deletions and edits. Green.
3. Lint + type-check + `npm run build` at the root (core, web, site and api).
4. Run `scripts/scan-pinned-pipelines.ts` against app-dev before merge (spec risk). A pinned pipeline calling a name the registry lacks is fixed in this slice.

**Done when:**
- The Financial pack is absent from the catalog, the registry, the prompt and the site.
- Old transcripts with Financial tool calls still open.
- A stored indicator chart reports that it can't be refreshed.
- `EXPRESSION_VOCABULARY.md` is in place and the root `CLAUDE.md` points to it.

**Risk:** the deletion's blast radius (about 30 test files name these tools). The removal goes slowly, with a root build at the boundary. Per memory, the core change ripples into web and site typed fixtures.

---

## Slice 11 — Aggregate performance at volume

The aggregates must hold up on large datasets, not only the 10k-group IRR that slice 4 bounds. Today every platform aggregate is `PARALLEL = RESTRICTED`, and IRR, XNPV, XIRR, MEDIAN and PERCENTILE keep every value of a group in a `double precision[]` state until the final function. Slice 4 measured IRR and MEDIAN over 1M rows at about 1.4 s, linear. This slice measures the rest at a larger scale first and changes only what misses its budget.

**Files**

- New: `apps/api/scripts/bench-platform-aggregates.mts` (`npm run bench:platform-aggregates`): it refuses any database URL without `portal_ai_test`. It generates the rows in a temp table and reports each aggregate's time and peak memory next to the native equivalent:
  - MEDIAN and PERCENTILE vs `percentile_cont … WITHIN GROUP`;
  - STDEV and VAR vs `stddev_samp` / `var_samp`;
  - NPV, IRR, XNPV, XIRR and EMA on their own.
  - PERIOD_OF over a stored set and a built-in one, per row (slice 7: one indexed lookup per call for a stored set, date arithmetic for a built-in).

  Each runs at 1M and 10M rows in one group, and at 10M rows over 100k groups (hash aggregation, which spills to disk under `work_mem`).
- Edit, only where the numbers call for it: a migration (`0168_platform-aggregates-parallel`, `CREATE OR REPLACE AGGREGATE`) with a `COMBINEFUNC` and `PARALLEL = SAFE` for the order-independent aggregates:
  - STDEV and VAR on `float8_combine`;
  - MEDIAN and PERCENTILE on `array_cat`;
  - XNPV and XIRR, whose state is dated, so order doesn't matter.

  NPV, IRR and EMA read their rows in order, and Postgres never parallelizes an ordered aggregate, so they stay as they are.
- Edit: the spec's performance section records the measured numbers, the budget each met, and whatever was left alone and why.

**Steps**

1. **Measure.** Run the benchmark against the test database and record the baseline in the PR. **Budget:**
   - every aggregate finishes 10M rows inside the 30 s statement timeout;
   - order-independent ones stay within 2× of their native equivalent;
   - nothing grows faster than linearly, which means no copy of the array per row.
2. **Tests (~6),** where a change lands. In `platform-functions.integration.test.ts`, each changed aggregate returns the same result:
   - with parallel aggregation forced on (`SET LOCAL parallel_setup_cost = 0`, `min_parallel_table_scan_size = 0`, `debug_parallel_query = on`) and off;
   - over NULLs and an empty group.

   Run; fail.
3. **Implement** the combine functions and safety markings the measurements justify. Green, then re-run the benchmark and record the after numbers.
4. Lint + type-check + `lint:migrations`.

**Done when:** every aggregate meets the budget at 10M rows, the numbers are in the spec, and every changed aggregate returns the same result in parallel and serial.

**Risk:** timings vary by machine, so the suites assert results, never times (per `apps/api/CLAUDE.md`: no plan or timing assertions). The benchmark is the evidence, and slice 4's 10k-group bound stays the only one in CI.

---

## Sequence summary

| # | Lands | Gating check |
|---|---|---|
| — | Spike (not committed) | IF short-circuits, MIN/MAX resolve, the aggregate and the temp-view function work; outcome on PR #1416 |
| 1 | Registry (natives) + derived allowlist + release note | Derived sets equal the frozen names |
| 2 | `platform` schema, `applyPlatformSqlScope`, math/text/date/logic/ratios (0162) | Every executor calls by bare name; transform = `sql_query` |
| 3 | Financial scalars + solvers (0163) | Spreadsheet fixtures to 10 / 6 places |
| 4 | Aggregates, EMA, schedules (0164) | IRR GROUP BY; schedule totals; 10k groups < 30s |
| 5 | Companions + `function_lookup` | Guard test fails on a removed declaration |
| 6 | Gate refusals, error translation, `REPLACE` fix | PMT/2 args refused with its signature |
| 7 | Period functions + references (0166) | Pin with a set → delete 409; literal key enforced |
| 8 | Result units | PMT over USD → USD |
| 9 | Help Functions surface | "debt service coverage" → DSCR |
| 10 | Financial retirement (0167), patterns, copy, `EXPRESSION_VOCABULARY.md` | Root build green; scan-pinned-pipelines clean |
| 11 | Aggregate performance at volume (0168 if needed) | 10M rows within the timeout; parallel = serial results |

## Cross-slice notes

- **Migrations:** 0162–0167 are hand-written (slice 6 added `0165_platform-ratio-float`, moving the period and retirement migrations up one) (`db:generate -- --custom`). Each commits its `.sql`, journal entry and snapshot together. The schema grants `USAGE` to `PUBLIC` once (0162), so none repeats a grant. Each is `CREATE OR REPLACE`, so a re-run is safe. `npm run db:migrate` locally after each, since `npm run dev` seeds but doesn't migrate.
- **Core builds:** core changes in slices 1, 2–5, 7, 9 and 10 need `npm run build` in core before api and web tests see them. Dev servers run stale core dist.
- **The registry/existence invariant:** each function slice adds its entries **with** its migration, so the existence test is green at every boundary. A registry entry with no function, or the reverse, fails it.
- **Tool citations:** no refusal names `function_lookup` before slice 5 builds it. The refusal changes are in slice 6.
- **Doc sync (same PR):**
  - the `sql_query` description and prompt (slices 5 and 10);
  - Help glossary/FAQ/Functions (slices 9 and 10);
  - the site (slice 10);
  - `DEMO_ORG.runbook.md` and `TIER_PRICING_MODEL.md` (slice 10);
  - `EXPRESSION_VOCABULARY.md` and the root `CLAUDE.md` (slice 10);
  - the release note (slice 1).

  The `builtin-toolpacks.ts` mirror changes only in slices 5 (`companions`) and 10 (the pack removed); `function_lookup` has no mirror. The troubleshooting row for "function not allowed / wrong arguments" goes in slice 6 if the refusal is user-visible in a pin editor. Today only the agent sees it, so it's not needed.
- **The security review focuses on:** slice 2 (the schema owner, grants, search path), slice 6 (the `REPLACE` loosening) and slice 7 (the org-filtered view, cross-org keys).
- **Testing locally:** run only the touched files with `--testPathPattern`, never the full suites; CI shards them.

## Next step

Once discovery, spec and plan are confirmed, run the spike, record its outcome on PR #1416, then start slice 1 test-first, one commit per slice on this branch.
