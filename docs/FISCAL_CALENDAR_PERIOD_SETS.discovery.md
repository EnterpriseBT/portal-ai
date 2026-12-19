# Fiscal calendar and custom period sets — Discovery

**Issue:** [EnterpriseBT/portal-ai#1350](https://github.com/EnterpriseBT/portal-ai/issues/1350)

**Why this exists.** Many organizations don't run January to December, and "Q1", "H1" or "the six-month goal window" mean different dates from client to client. Today the platform only knows the calendar: `date_trunc` and `date_part` are the only period maths that `sql_query` allows, and nothing in the product knows that a client's year starts on Feb 1 or that their months are 4-4-5 weeks. Two tickets wait on this one. Record history (#1351) has to turn "end of Q2" into a date for an as-of read, and the platform SQL function library (#1370) ships `PERIOD_START`, `PERIOD_END` and `PERIOD_OF` as Postgres functions that "change when the calendar does". Phase 3's period dimension groups by these same periods.

This is the **org-level calendar model**: named period sets, a pattern or a list for each, and one shared resolver. The resolver turns any date into its period in every set, and it gives the same answer in TypeScript, in SQL and to the agent.

Settled before drafting, at the PRD gate on 2026-12-18 and now in the issue body:

- **Who edits:** the `write org` permission edits sets. Anyone who can read the org reads them. The agent only resolves periods.
- **Where:** a new Calendar tab in Settings plus REST endpoints, with no CLI.
- **Lifecycle:** periods are resolved from the live definition. A delete of a set that's in use is refused with a 409 that names its referrers. Deleting the fiscal-year set falls back to the calendar year. All tiers get this.
- **Edge states:** a date no listed period covers resolves to null. Periods that overlap within one set are refused; sets may overlap each other.

## The current shape

### Organization and org-level config

| Piece | Location | Note |
|---|---|---|
| Org model | `packages/core/src/models/organization.model.ts:12-34` | `timezone: z.string()` (:14), an IANA zone; no settings JSON |
| Org table | `apps/api/src/db/schema/organizations.table.ts:18-58` | `timezone text NOT NULL` (:23) |
| Org-level config as its own tables | `apps/api/src/db/schema/organization-ai-models.table.ts` (#1179), `organization-ai-credentials.table.ts` (#1181) | Precedent: one table per concern, vocabulary as text so it grows without a migration |
| Rename gate | `apps/api/src/routes/organization.router.ts:229-231` | `PermissionService.loadSet(…)` then `set.check("org.write")`; `AuditService.record` with `org.update` (:237) |
| Caller capabilities | `packages/core/src/models/permission.model.ts:184-197` | `org.write` at :188, so the web app can gate on it with no new vocabulary |
| Timezone helpers | `apps/api/src/utils/timezone.util.ts`; `packages/core/src/utils/date.factory.ts:37` | `DateFactory(timeZone)` wraps date-fns v4 with `TZDate` |

### End-to-end CRUD precedent: AI credentials (#1181)

Table, repository, service and router: `organization-ai-credentials.{table,repository}.ts`, `ai-credential.service.ts`, `organization-ai-credentials.router.ts`. The router is mounted before `/organization` in `apps/api/src/routes/protected.router.ts:81-87`. Core has `organization-ai-credential.model.ts` and `contracts/ai-credentials.contract.ts`, and the web app has `apps/web/src/api/ai-credentials.api.ts`, registered in `sdk.ts`, with keys in `keys.ts:47-54`. The 409 that names its referrers is `ai-credential.service.ts:407-423`: it takes an advisory xact lock, finds the users, and throws `ApiError(409, AI_CREDENTIAL_IN_USE, …, { roles })`. The counter-pattern is `curated-view-dependency.service.ts:134-196`, which returns only `{ curatedViewCount }` so that it never names a view the caller can't read.

### Settings surface

`SettingsTab` and `SETTINGS_TAB_INDEX` are in `apps/web/src/utils/routes.util.ts:42-61` (Profile 0 … Access 5, appended so deep links stay stable). `Settings.view.tsx` gates on `useCapabilities().can(…)` (:154-162; rename at :159), falls back from tabs that aren't available (:166-176), and renders the panels at :244-589. The container/UI split to copy is `AiModelsSection.component.tsx`: `AiModelsSectionUI` at :103 and the container at :350, with stories in `stories/AiModelsSection.component.stories.tsx`.

### The query path

`sql_query` (`apps/api/src/tools/sql-query.tool.ts:38-80`) runs through `PortalSqlService`. Each call builds org-scoped `CREATE TEMP VIEW`s (`portal-sql.service.ts:148,315,367-377`), grants them to a restricted reader role (`portal-sql-reader-role.service.ts:72-92`), and runs `READ ONLY` with a `statement_timeout`. Functions go through an allowlist (`PORTAL_SQL_ALLOWED_FUNCTIONS`, `portal-sql-parse.util.ts:287`), and schema-qualified and `pg_*` calls are rejected (`portal-sql-validation.util.ts:150,421-424`). Pins keep **raw SQL text** (`content.pipeline.sql`, `contracts/d3-widget.contract.ts:33-36`). Curated views keep a structured `filter` or `filter_sql` with the keys it uses pulled out into `filter_sql_keys` (`curated-views.table.ts:41-51`). That extraction is the precedent for pulling a reference out of SQL at save time.

### Dates and the agent

No production code mentions fiscal periods or 4-4-5. "fiscalQuarter" appears only as a mocked LLM label in the spreadsheet-parsing tests (`recommend-segment-axis-names.test.ts:73-101`), and the stage itself has no fiscal logic, so the issue's "fiscal segment naming" reference is something to name later, not code to reuse. `current_time` (`apps/api/src/tools/current-time.tool.ts`) is a pure system tool with empty input that returns `{ now, timezone, localTime }`. System tools are declared in `SYSTEM_TOOL_CAPABILITIES` (`packages/core/src/registries/tool-capabilities.ts:33-60`) and wired in `tools.service.ts:629-640`, and they have no `builtin-toolpacks.ts` mirror. The prompt sends the agent to `current_time` before it resolves any relative date (`system.prompt.ts:1154`).

## The design space

### Decision 1 — Where periods are computed

**A. Store definitions, resolve in TypeScript only.** The SQL side has nothing to read, so #1370's Postgres functions would have to re-implement every pattern in PL/pgSQL. That gives two resolvers that can drift.
**B. Store definitions, and materialize period rows on every write.** One core TypeScript generator expands each set into `period_set_periods` rows (set, name, ordinal, fiscal-year label, start date, end date). The API, SQL and #1370's functions all read those rows. A pattern set is expanded over a bounded span of fiscal years.
**C. Store definitions, resolve arithmetically in SQL functions.** This is a single resolver, but 4-4-5 with 53-week years ("last Saturday of January" or "nearest to Jan 31") is awkward in PL/pgSQL, and the web editor's preview would need a round trip.

| | A | B | C |
|---|---|---|---|
| One resolver | No | Yes (TS generator) | Yes (SQL) |
| SQL can join periods | No | Yes, an indexed range join | Only through function calls |
| Any date resolves | Yes | Inside the span; null outside | Yes |
| Editor preview offline | Yes | Yes (same generator in core) | No |

**Lean: B.** A single generator in core serves the editor preview, the API and (through #1370) SQL, and #1370's functions become thin lookups over an indexed table. The span is a stated limit: fiscal years 1950–2149 (about 2,400 rows for a monthly set and about 10,400 for a weekly one; narrowed from 1900–2199 on 2026-12-18). That covers any business date, and a date outside it resolves to null like a gap.

### Decision 2 — The set definition shape

A set is either `pattern` or `listed`. Patterns:

- `months`: a start month and day, plus `monthsPerPeriod` of 1, 3, 6 or 12. This covers the fiscal year, quarters, halves and fiscal months.
- `weeks`: a week grouping such as `[4,4,5]` repeated, `[4,5,4]` or `[5,4,4]`, or single weeks. Its year end is a weekday plus a month plus a `last` or `nearest` rule, which handles the 52/53-week year, and a 53rd-week placement.
- `cycle` (added 2026-12-18, for sprints and any fixed cadence): a `startDate`, a `lengthDays` of 7–364 and an optional `endDate`. Periods repeat back to back from the start date with **no tie to any year**: numbering is continuous (Sprint 1 … 87 across year boundaries), a 53-week year doesn't bend the cadence, and any length works (three-week sprints included). Week patterns can't do this, because their periods must divide a 52-week fiscal year and restart each year. A cadence change is a new cycle set from the change date, with `endDate` closing the old one.

A months or weeks pattern may **anchor to the fiscal year** rather than carry its own start; a cycle never does. Then moving the fiscal year from Jan to Feb moves its quarters with it. Listed sets carry `{ name, start, end }[]`. Period names come from a template such as `FY{fy} Q{n}`.

**Lean: as above**, with anchoring to the fiscal year as the default for new pattern sets. The acceptance case "a fiscal year starting Feb 1 → end of Q1 is Apr 30" then holds by construction.

### Decision 3 — The fiscal-year marker

**A.** A nullable `organizations.fiscal_year_period_set_id` FK with `ON DELETE SET NULL`. **B.** An `is_fiscal_year` boolean on the set, with a partial unique index per org.

**Lean: B.** It leaves the org model and its type-check sync alone, and deleting the set falls back to the calendar year naturally. The calendar year is a **built-in virtual set** (`calendar_year`, plus `calendar_quarter` and `calendar_month`). It is generated, not stored, so an org with no sets still resolves.

**Which sets may carry the marker.** Only a **pattern set whose periods are whole years**: a `months` pattern with `monthsPerPeriod: 12`, or a `weeks` pattern whose periods are a 52/53-week year. Marking anything else is refused with a 400 (`PERIOD_SET_NOT_A_YEAR`). The fiscal year is what anchored sets follow, and "follow" is only well defined against a known year start. Each quarter or fiscal month is then a fixed slice of that year. A listed set has years of uneven length (a 15-month transition year has no clean Q1–Q4), and a set with shorter periods isn't a year at all. An org that changed its fiscal year models the old years as a listed set alongside the marked one. Editing the marked set into a non-year shape is refused the same way, so the rule holds after creation too.

### Decision 4 — How queries reach periods, and how references are tracked

The 409 on delete needs to know what references a set. Nothing references sets yet: no as-of reads exist, and #1370's functions aren't written. **#1370 follows this ticket directly and ships in the same release** (decided 2026-12-18), so SQL's only route to a set can be #1370's period functions, with no window in a release where raw SQL can reach a set untracked.

**A. One `periods` session view** (`set_key`, `set_name`, `period_name`, `fiscal_year`, `ordinal`, `start_date`, `end_date`), with a set chosen by a `set_key` string literal. References would come from scanning the parsed SQL for literals compared to `set_key`, which is fragile.
**B. A typed reference registry.** A `period_set_references` table (`period_set_id`, `referrer_type`, `referrer_id`) is filled by consumers that reference a set **structurally**: #1351's as-of reads, #1370's `PERIOD_OF(date, 'set_key')` (the parser pulls out the literal argument of a known function, as `filter_sql_keys` does), and later Phase 3's period dimension. #1350 builds the registry and the 409; #1370 fills it when a pin or view is saved.
**C. No tracking.** A delete leaves a dangling reference that errors when it's read. That contradicts the decision made at the gate.

**Lean: B, with no raw SQL surface in #1350.** This ticket exposes no `periods` view to `sql_query`; #1370's `PERIOD_OF`, `PERIOD_START` and `PERIOD_END` are the only way SQL reaches a set, and they require the set key as a **string literal** (`PERIOD_OF(d, some_column)` is refused). The parser can then always pull out which sets a saved pin uses, so every SQL use is tracked and "block delete in use" holds completely. The three functions stay in #1370, because installing them means designing #1370's function install (platform schema, reader-role grants, how a function knows its org). The 409 names the referrers the caller can read and counts the rest, joining the AI-credentials and curated-view patterns so that it never leaks a pin's name.

### Decision 5 — The agent surface

**A.** Extend `current_time` to return the current period in every set. **B.** A new pure system tool, `period_lookup({ date? } | { set, period })`, that returns the period a date falls in for every set, or a named period's start and end. **C.** Use `sql_query` over the `periods` view only.

**Lean: A + B.** `current_time` gains `periods` (the current period per set, with the fiscal year flagged), so "this quarter" needs no extra call. `period_lookup` answers "end of Q2 FY2027" without SQL. Both are free system tools with no toolpack mirror. `system.prompt.ts` gains one line next to the `current_time` guidance.

## Tradeoff comparison

| | D1 materialize | D2 pattern shape | D3 flag on set | D4 registry | D5 tool |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| Migration | Two tables | — | Partial index | One table | — |
| Touches #1351/#1370 contract | Yes (rows) | No | No | Yes (registry) | No |

## Recommendation

1. Add `period_sets` (org, key, name, kind `pattern`/`listed` (patterns: months, weeks or cycle), `definition` jsonb validated by a core Zod schema, `is_fiscal_year` with a partial unique index per org, allowed only on a pattern set whose periods are whole years, else `400 PERIOD_SET_NOT_A_YEAR`) and `period_set_periods` (set, name, ordinal, fiscal_year, start_date, end_date), with a GiST or btree index for range lookups.
2. Add a pure generator in `packages/core` that expands a definition into periods and is used by the editor preview, the API write path and tests. Pattern sets cover fiscal years 1950–2149.
3. Write each set and regenerate its rows in one transaction. When the fiscal-year set changes, every set anchored to it regenerates in the same transaction.
4. Provide built-in virtual sets `calendar_year`, `calendar_quarter` and `calendar_month`. `fiscal_year` aliases the marked set, or `calendar_year` when no set is marked.
5. Resolve by calendar date. A datetime resolves through the org timezone.
6. Reject listed periods that overlap within one set (400), and resolve a gap to null.
7. Serve REST at `/api/organization/period-sets`: list, get, create, update and delete reads are open to org members, and writes need `org.write`. Audit every write with `period_set.create|update|delete`.
8. Add a `period_set_references` registry and refuse a delete with `409 PERIOD_SET_IN_USE`. It names the referrers the caller can read and counts the rest.
9. Expose no SQL surface here. #1370's period functions, shipped in the same release, are SQL's only route to a set; they take the set key as a string literal and register a pin's or view's references at save time. The acceptance line "a goal window is usable in a query alongside quarters" moves to #1370.
10. Return current periods from `current_time` and add a new `period_lookup` system tool.
11. Add a Calendar tab in Settings (appended as index 6). The pure UI pieces (`PeriodSetList`, the `PeriodSetEditor` for pattern and listed sets with a live preview, and the `FiscalYearMarker`) get Storybook stories and sign-off before wiring.

## Open questions

All four were confirmed as leaned on 2026-12-18.

1. **What is a fiscal year called, by its start year or its end year?** For example, Feb 2026–Jan 2027 is either FY2026 or FY2027. Lean: a per-set option, defaulting to the **end** year, which is the common retail and US convention.
2. **Can a set's key change after creation?** References and #1370 calls use the key. Lean: no; the key is fixed at creation and the name can be edited.
3. **Is there a cap on sets per org?** Lean: 50 sets, and 500 periods per listed set, refused with 400. That bounds generation and the lookup tables.
4. **Does a set refer to the period sets nested inside it?** For example, Q1 might contain fiscal months 1–3. Lean: no; each set stands alone and the Phase 3 period dimension decides any hierarchy.

## Enterprise-scale considerations

- **Concurrency & correctness:** two editors could race on the fiscal-year marker, or a delete could race with a new reference. Lean: the partial unique index, plus an advisory xact lock per org around write+regenerate and delete+reference check, as in `ai-credential.service.ts:407-423`.
- **Accuracy & auditability:** a calendar change silently moves historical period results. Lean: an `AuditService` entry with the before and after definitions. Versioned sets were considered and declined at the PRD gate.
- **Failure modes:** a generation failure rolls the write back, so a set is never half-materialized. A lookup with no row returns null and never invents a period.
- **Scale & unbounded growth:** at most about 10.4k rows per weekly set times the 50-set cap is about 520k rows for a worst-case org. Generation is O(rows) on write only.
- **Multi-tenancy:** every table carries `organization_id`, and #1370's functions must scope their lookups to the caller's org.
- **Contract stability:** the reference registry and the `period_set_periods` row shape are what #1351, #1370 and Phase 3 build on. Freeze them in the spec.
- **Data lifecycle:** periods are the business's own windows, which is the point of the ticket. Sets are deleted with the org, and rows cascade from their set.

## What this doesn't decide

- Rendering periods on charts, and grouping or comparing by them: Phase 3's period dimension.
- `PERIOD_OF` and the other SQL functions: #1370, which reads this ticket's rows and registry.
- As-of reads: #1351.
- Holiday and working-day calendars, which are out of scope in the issue.
- A `portalai` CLI command, deferred at the PRD gate until an operator needs one.

## Next step

`/spec 1350` sets the contract: the Zod definition schema, the table and row shape, the REST contract and error codes, the reference registry that #1370 fills, and the `current_time`/`period_lookup` output. `/plan 1350` slices it roughly like this:

1. The core definition schema and the generator, test-first against the acceptance cases (Feb-1 Q1 → Apr 30, 4-4-5 week and month placement, a 53-week year, a listed goal window).
2. Pure UI components and stories, which wait for **product sign-off**.
3. Tables, migration, repository and service, with regenerate-on-write.
4. Routes, the 409 registry and audit.
5. The agent tools and prompt.
6. The web container wiring.
7. Docs: glossary, FAQ, troubleshooting and the release note.
