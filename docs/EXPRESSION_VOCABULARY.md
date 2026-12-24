# Tools and the expression vocabulary

Portals has two separate axes of computation. **Tools** are what the agent calls. **Expressions** are what SQL and formulas call, wherever they run. An expression vocabulary is never a tool, and a tool is never part of the vocabulary. This page is the durable record of that split (#1370). Read it before adding a built-in function, a toolpack tool that computes something, or a tool whose description names another tool.

## Axis 1: tools (packaging and payment)

| Layer | Defined by | Runs in | Availability |
|---|---|---|---|
| System tools | Platform | API | `alwaysAvailable` (orientation: `current_time`, `station_context`, `period_lookup`), or built only as a declared companion (`function_lookup`) |
| Built-in toolpacks | Platform | API | Attached per station; the tier decides entitlement. The paid axis covers only what SQL can't express (numeric methods such as clustering, regression and forecasting), plus custom toolpacks |
| Custom toolpacks | Org | Org's webhook | Plus and above; can't be always-available or declare companions |

Capabilities live in `packages/core/src/registries/tool-capabilities.ts` (system tools) and `packages/core/src/registries/builtin-toolpacks.ts` (pack tools); entitlement lives in `packages/core/src/registries/tier-catalog.ts`.

## Axis 2: the expression vocabulary (never tier-gated)

| Layer | Defined by | Stored | Source of truth |
|---|---|---|---|
| Built-in functions | Platform | The database's `platform` schema (migrations `0162`-`0166`) | `FUNCTION_LIBRARY` in `packages/core/src/registries/function-library.ts` |
| Custom formulas and metrics (#1372) | Org | Rows, compiled to SQL; no tenant code runs in the database | The org library (RBAC, versions) |

There is no platform library of formulas or metrics. A metric is bound to an org's own entities, so the platform's built-in formulas are the registry's ratio family (`MARGIN`, `DSCR`, `CAP_RATE` and the rest).

**Where an expression runs over many rows.** `sql_query` and a pinned result run a whole query. A transform's projection (`transform_entity_records`) is computed per source record, but it may use a window function (`… OVER (PARTITION BY …)`, `OVER (ORDER BY …)`), aggregates and the platform's aggregates included: the job then computes the projection once over every source record its filter selects, as the job found them, and writes the results (#1417). An aggregate without `OVER` is refused there (`aggregate_without_over`), since it has no record to write to. A `sourceFilter` is one row at a time and refuses every row-set function.

**Consumers of the vocabulary:** the SQL gate's allowlist (`portal-sql-parse.util.ts`), `sql_query`'s description (it lists the names by family), `function_lookup` (signatures on demand), result units (`portal-sql-result-units.util.ts`), Help → Functions, and later the formula type checker (#1371) and autocomplete (#1261).

## The rules

1. **A computation lives in one layer.** If SQL can express it, it's a function, never also a tool. The Financial pack was retired for this reason (#1370): its maths became functions and its dataset tools (VaR/CVaR, portfolio metrics, indicators) became SQL patterns in the system prompt's SQL guidance. *Enforced by:* review against this page; a pack tool that duplicates a function is refused.
2. **Each layer has one source.** The registry drives the allowlist, Help, `function_lookup`, the `sql_query` description and autocomplete. *Enforced by:* `function-library-allowlist.test.ts` (the gate's allowlist is derived, and no name an existing query used is lost) and the generated `sql_query` description.
3. **The vocabulary is never tier-gated.** Functions run inside `sql_query`, which every tier entitles. *Enforced by:* `tools.service.test.ts` ("the free tier builds sql_query with the financial functions").
4. **Built-in names are reserved.** A custom formula or metric may not take a built-in's name, so a call is never ambiguous. *Enforced by:* `FunctionNameSchema` and `isReservedFunctionName(name)` in the registry; #1372 applies them at save.
5. **A tool that refers to another tool declares it as a companion, unless that tool is always available.** `sql_query` names `function_lookup`, so it declares it, and the prompt mentions `function_lookup` only when a pack that declares it is effective. *Enforced by:* `apps/api/src/__tests__/tools/tool-companions.guard.test.ts`.

## Adding a built-in function

1. Add the entry to `FUNCTION_LIBRARY`: family, parameters, unit rule, an example, when it returns NULL.
2. Install it with a forward `CREATE OR REPLACE` migration in the `platform` schema, granted as `0162` grants (usage to `PUBLIC`; functions keep the default `EXECUTE`).
3. Add reference values to the function integration fixtures (`platform-functions.integration.test.ts`).
4. Help, `function_lookup`, the allowlist and the `sql_query` description follow from the registry. Check the `sql_query` prompt budget (`agent-prefix.budgets.ts`).
