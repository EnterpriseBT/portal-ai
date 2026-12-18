# Fiscal calendar and custom period sets — Spec

**Issue:** [EnterpriseBT/portal-ai#1350](https://github.com/EnterpriseBT/portal-ai/issues/1350) · **Discovery:** `docs/FISCAL_CALENDAR_PERIOD_SETS.discovery.md`

This spec covers the org-level period-set model:
- a core definition schema and a single period generator
- the `period_sets`, `period_set_periods` and `period_set_references` tables
- REST at `/api/organization/period-sets`
- the delete refusal for a set that's in use
- current periods in `current_time`, and a new `period_lookup` tool
- a Calendar tab in Settings

There is no SQL surface here. #1370 ships in the same release and adds `PERIOD_OF`, `PERIOD_START` and `PERIOD_END` over these tables.

## Key decisions (flag for review)

1. **One generator, stored rows (D1).** `generatePeriods` in core expands a stored set into `period_set_periods` rows for fiscal years 1950–2149 on every write (narrowed from 1900–2199 on 2026-12-18). A date outside that span resolves to null. The editor preview, the API and #1370 all read what the same function produced.
2. **Built-in calendar sets are not stored.** `calendar_year`, `calendar_quarter` and `calendar_month` come from fixed definitions through the same generator, on demand. `fiscal_year` is an alias for the marked set, or for `calendar_year` when none is marked. All four keys are reserved.
3. **Fiscal-year marker (D3).** `is_fiscal_year` sits on the set, with a partial unique index per org. Only a pattern set whose periods are whole years may carry it. A months pattern with `monthsPerPeriod: 12` qualifies, and so does a weeks pattern with `periodWeeks: [52]`. Anything else gets `400 PERIOD_SET_NOT_A_YEAR`, on create, on edit and when marking.
4. **Anchoring.** A months or weeks pattern either anchors to the fiscal year (the default for new sets) or carries its own start. Two rules govern it:
   - An anchored set must use the fiscal year's unit (months follow a months fiscal year, weeks follow a weeks one). With no fiscal year marked, an anchored months set follows the calendar year, and an anchored weeks set is refused.
   - A write that would break this rule for an existing anchored set gets `409 PERIOD_SET_ANCHOR_MISMATCH`, which names those sets. That covers re-marking, editing or unmarking the fiscal year.
   - Every anchored set regenerates in the same transaction as any write to the fiscal year.
5. **Fiscal-year naming.** Each months or weeks pattern has `fiscalYearLabel: "end" | "start"`, defaulting to `"end"`. An anchored set takes its fiscal-year label from the fiscal year itself.
6. **Cycle sets** (added 2026-12-18) cover sprints and any other fixed cadence: periods of 7–364 days repeat from a start date, are numbered continuously and stop at an optional `endDate`. A cycle has no tie to any year, never follows the fiscal year and can't be marked as it.
7. **Keys are fixed.** `key` (`/^[a-z][a-z0-9_]{0,62}$/`) is set at creation and is not accepted on update. `name` can be edited.
8. **Caps.** An org has at most 50 stored sets (`400 PERIOD_SET_LIMIT_REACHED`), and a listed set has at most 500 periods (`400 PERIOD_SET_INVALID_PAYLOAD`).
9. **Listed sets.** Periods in one set can't overlap (`400 PERIOD_SET_PERIODS_OVERLAP`, naming the pair), and names are unique within the set. A gap resolves to null.
10. **The delete refusal (D4).** `period_set_references` records what uses a set, keyed by `(referrer_type, referrer_id)`.
   - #1370 and #1351 fill it through `PeriodSetReferenceService.replaceForReferrer`. #1350 fills nothing itself.
   - A delete is refused with `409 PERIOD_SET_IN_USE` when any reference exists, or when an anchored set follows the fiscal-year set being deleted.
   - The 409's details name the referrers the caller can read and count the rest. Anchored sets are always named.
11. **Concurrency.** Every write and delete takes `pg_advisory_xact_lock(periodSetsLockKey(orgId))`, following `ai-credential.service.ts:407-423`. The write, the regeneration and the reference check run in one transaction.
12. **Access.** Any org member can read. Writes need `org.write` (`organization.router.ts:229-231`). The agent can only resolve dates.
13. **Audit.** The actions are `period_set.create`, `period_set.update` and `period_set.delete`. Metadata is `{ key, name, before?, after? }` with the full definitions, because an edit moves historical results.

## Scope

### In scope

- Core: the definition schemas, the `PeriodSet` model, the generator and resolver, the built-in sets and constants, the REST contract, and the audit actions.
- API: three tables and a migration, repositories, `PeriodSetService`, `PeriodSetReferenceService`, a router, `ApiCode`s, `current_time` periods, the `period_lookup` tool, and a prompt line.
- Web: the `sdk.periodSets` domain and the Calendar tab. Its pure UI components get stories, and **product signs them off in Storybook before any container wiring lands**. Activity summary lines.
- Docs: a glossary entry for *Period set* and *Fiscal year*, FAQ, troubleshooting, and a release note.

### Out of scope

- Any SQL surface: the `periods` view was dropped, and `PERIOD_*` belongs to #1370.
- Filling the reference registry (#1370 for pins and views, #1351 for as-of reads).
- A REST `resolve` endpoint, since there's no caller yet. The tools call the service.
- Hierarchy between sets, rendering periods on charts, holiday calendars, and a CLI.

## Surface

### Core — `packages/core/src/models/period-set.model.ts` (new)

```ts
export const PERIOD_SET_KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
export const RESERVED_PERIOD_SET_KEYS = ["fiscal_year", "calendar_year", "calendar_quarter", "calendar_month"] as const;
export const MAX_PERIOD_SETS = 50;
export const MAX_LISTED_PERIODS = 500;
// PERIOD_SPAN = { firstFiscalYear: 1950, lastFiscalYear: 2149 } lives in utils/period-set.util.ts (no value import from utils → models: base.model imports the utils barrel).

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);          // calendar date, no time
const Anchor = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fiscal_year") }),
  z.object({ type: z.literal("fixed"), startMonth: z.number().int().min(1).max(12), startDay: z.number().int().min(1).max(28) }),
]);
const WeeksAnchor = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fiscal_year") }),
  z.object({ type: z.literal("fixed"),                                 // fiscal year ends on…
    yearEnd: z.object({ weekday: z.number().int().min(0).max(6),       // 0 = Sunday
      month: z.number().int().min(1).max(12), rule: z.enum(["last", "nearest"]) }) }),
]);

export const MonthsPatternSchema = z.object({
  kind: z.literal("pattern"), unit: z.literal("months"), anchor: Anchor,
  monthsPerPeriod: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(6), z.literal(12)]),
  fiscalYearLabel: z.enum(["end", "start"]).default("end"),
  nameTemplate: z.string().min(1).max(64),                             // tokens {fy} {fy2} {n}
});
export const WeeksPatternSchema = z.object({
  kind: z.literal("pattern"), unit: z.literal("weeks"), anchor: WeeksAnchor,
  periodWeeks: z.array(z.number().int().min(1).max(52)).min(1).max(52), // repeats within the year
  fiscalYearLabel: z.enum(["end", "start"]).default("end"),
  nameTemplate: z.string().min(1).max(64),
}).refine((d) => 52 % d.periodWeeks.reduce((a, b) => a + b, 0) === 0, "periodWeeks must divide 52");
export const CyclePatternSchema = z.object({                          // sprints, any fixed cadence; no year tie
  kind: z.literal("pattern"), unit: z.literal("cycle"),
  startDate: IsoDate,                                                  // first day of period 1
  lengthDays: z.number().int().min(7).max(364),
  endDate: IsoDate.nullable().default(null),                           // last period is the one containing endDate
  nameTemplate: z.string().min(1).max(64),                             // tokens {n} {fy} {fy2}
}).refine((d) => d.endDate === null || d.endDate >= d.startDate, "endDate before startDate");
export const ListedSetSchema = z.object({
  kind: z.literal("listed"),
  periods: z.array(z.object({ name: z.string().min(1).max(64), start: IsoDate, end: IsoDate }))
    .min(1).max(MAX_LISTED_PERIODS),
}); // refinements: start <= end; unique names. Overlap is checked by the service so it can name the pair.

export const PeriodSetDefinitionSchema = z.union([MonthsPatternSchema, WeeksPatternSchema, CyclePatternSchema, ListedSetSchema]);

export const PeriodSetSchema = CoreSchema.extend({
  organizationId: z.string(), key: z.string().regex(PERIOD_SET_KEY_PATTERN), name: z.string().min(1).max(80),
  kind: z.enum(["pattern", "listed"]), definition: PeriodSetDefinitionSchema, isFiscalYear: z.boolean(),
});
// + PeriodSetModel / PeriodSetModelFactory, as in organization-ai-credential.model.ts
```

**What a 53-week year does.** In a weeks pattern, the extra week joins the **last** period of the year (the NRF convention), except in a set of single weeks (`periodWeeks: [1]`), where it is its own week 53. The year end for `rule: "last"` is the last given weekday in `month`. For `"nearest"`, it is the given weekday nearest the last day of `month`.

**What a cycle does.** Periods of `lengthDays` run back to back from `startDate`, numbered continuously from 1 (the `ordinal` column holds that count, not a position in the year). Generation stops at the end of the span, or at the period containing `endDate`; that last period keeps its full length. A date before `startDate` resolves to null. Each period's `fiscalYear` is the fiscal year containing its start, so a cycle can still be filtered by fiscal year. A cycle has no anchor, never follows the fiscal year, and can't be marked as the fiscal year.

**Name tokens.**
- `{fy}`: the four-digit fiscal-year label.
- `{fy2}`: its last two digits.
- `{n}`: the period's position in the fiscal year, from 1; for a cycle, the continuous count from `startDate`.

When the editor offers no template, it pre-fills one: `FY{fy}` for 12 months, `FY{fy} H{n}` for 6, `FY{fy} Q{n}` for 3, `FY{fy} P{n}` otherwise, `FY{fy} W{n}` for `[1]`, and `Sprint {n}` for a cycle.

### Core — `packages/core/src/utils/period-set.util.ts` (new)

```ts
export interface GeneratedPeriod { name: string; ordinal: number; fiscalYear: number; start: string; end: string } // ISO dates, inclusive
export interface FiscalYearContext { definition: MonthsPattern | WeeksPattern } // null ⇒ calendar year
export function generatePeriods(def: PeriodSetDefinition, fiscalYear: FiscalYearContext | null,
  span?: { firstFiscalYear: number; lastFiscalYear: number }): GeneratedPeriod[];
export function isYearSet(def: PeriodSetDefinition): boolean;          // the marker rule
export function findOverlap(periods: ListedPeriod[]): [string, string] | null;
export function periodAt(periods: GeneratedPeriod[], date: string): GeneratedPeriod | null; // binary search
export const BUILTIN_PERIOD_SETS: Record<"calendar_year" | "calendar_quarter" | "calendar_month", { name: string; definition: MonthsPattern }>;
```

`generatePeriods` is pure and deterministic, works only in calendar dates, and makes no timezone conversion. A **listed** set gets the ordinal of each period within its list, and its `fiscalYear` is the fiscal year containing the period's start, worked out against the fiscal-year context.

### Core — contract `packages/core/src/contracts/period-sets.contract.ts` (new)

- `PeriodSetCreateRequestSchema`, strict: `{ key, name, definition, isFiscalYear?: boolean }`.
- `PeriodSetUpdateRequestSchema`, strict: `{ name?, definition?, isFiscalYear? }`. `key` is not accepted, so it fails as an unknown field.
- `PeriodSetListResponse`: `{ periodSets: PeriodSetSummary[]; builtins: BuiltinPeriodSetSummary[]; fiscalYearKey: string }`.
  - `PeriodSetSummary` is `PeriodSet` plus `{ periodCount, firstStart, lastEnd }`.
  - `fiscalYearKey` is the marked set's key, or `"calendar_year"`.
- `PeriodSetGetResponse`: `{ periodSet: PeriodSet }`.
- `PeriodSetPeriodsResponse`: `{ periods: GeneratedPeriod[] }`.
- `PeriodSetInUseDetails`: `{ referrers: { type: "period_set" | "pin" | "curated_view"; id: string; name: string }[]; hiddenCount: number }`.
- `PeriodResolution`: `{ set: string; setName: string; fiscalYear: boolean; builtin: boolean; period: { name: string; start: string; end: string } | null }`. This is shared by both tools.

Exported from `contracts/index.ts` next to `ai-credentials.contract.js` (:20).

### Core — audit actions

`AUDIT_ACTIONS` (`packages/core/src/models/audit-log.model.ts:22`) gains `"period_set.create"`, `"period_set.update"` and `"period_set.delete"`. The `audit_log.action` column is a text enum (`audit-log.table.ts:33`). `apps/web/src/utils/audit-summary.util.ts` gets a summary line for each.

### API — tables (`apps/api/src/db/schema/`)

- **`period-sets.table.ts`**: `baseColumns` plus
  - `organization_id` (text, FK to `organizations`)
  - `key`, `name`, `kind` (text)
  - `definition` (jsonb, not null)
  - `is_fiscal_year` (boolean, not null, default false)
  - Indexes: unique `(organization_id, key) WHERE deleted IS NULL`; unique `(organization_id) WHERE is_fiscal_year AND deleted IS NULL`; `(organization_id) WHERE deleted IS NULL`.
  - Rows are hard-deleted, as in `organization-ai-credentials.table.ts`.
- **`period-set-periods.table.ts`**: these are derived rows with no `baseColumns`.
  - `period_set_id` (FK, `ON DELETE CASCADE`), `organization_id`, `ordinal` (int), `fiscal_year` (int), `name` (text), `start_date` (date), `end_date` (date).
  - PK `(period_set_id, start_date)`.
  - Index `(organization_id, period_set_id, start_date, end_date)` for #1370's range lookups.
- **`period-set-references.table.ts`**:
  - `period_set_id` (FK, `ON DELETE RESTRICT`, the database's own backstop behind the 409), `organization_id`, `referrer_type` (text, so widening the vocabulary needs no migration), `referrer_id` (text), `created` (bigint).
  - PK `(period_set_id, referrer_type, referrer_id)`; index `(referrer_type, referrer_id)`.

Register them in `schema/index.ts`, `zod.ts` and `type-checks.ts` (the `PeriodSet` sync), and add repositories on `DbService.repository` (`periodSets`, `periodSetPeriods`, `periodSetReferences`). Period rows are written as chunked multi-row `VALUES` of 1,000 each, because drizzle can't bind an array.

### API — `PeriodSetService` (`apps/api/src/services/period-set.service.ts`)

`list(orgId)`, `get(orgId, id)`, `periods(orgId, id, { from?, to? })` (at most 500 rows), `create(orgId, userId, req)`, `update(orgId, userId, id, req)`, `remove(orgId, id)`, `resolveDate(orgId, date): PeriodResolution[]` (built-ins first, then stored sets by name), and `lookup(orgId, setKey, periodName)`.

A create or update runs these steps in one transaction:
1. Take the advisory lock.
2. Check the cap and the key.
3. Validate the definition.
4. Apply the marker rule and the anchor-unit rule.
5. Write the row.
6. Delete and regenerate its periods.
7. If the fiscal year was involved, regenerate every anchored set.

The audit entry is written after commit, as in `organization.router.ts:237`.

### API — `PeriodSetReferenceService` (`apps/api/src/services/period-set-reference.service.ts`)

`replaceForReferrer(orgId, referrerType, referrerId, setKeys: string[], tx): Promise<{ unknownKeys: string[] }>` and `removeForReferrer(orgId, referrerType, referrerId, tx)`. These are the seams #1370 and #1351 call. `referrersOf(orgId, setId, canRead)` builds `PeriodSetInUseDetails`.

### API — router `apps/api/src/routes/period-sets.router.ts`

It is mounted in `protected.router.ts` before `/organization` (next to :81-87). `@openapi` is on every route. Reads are open to any member; writes check `org.write`.

| Method + path | Body / query | 2xx | Errors |
|---|---|---|---|
| `GET /` | — | `200 PeriodSetListResponse` | — |
| `GET /:id` | — | `200 PeriodSetGetResponse` | 404 |
| `GET /:id/periods` | `?from=&to=` ISO dates | `200 PeriodSetPeriodsResponse` | 400, 404 |
| `POST /` | `PeriodSetCreateRequest` | `201 PeriodSetGetResponse` | 400, 403, 409 |
| `PATCH /:id` | `PeriodSetUpdateRequest` | `200 PeriodSetGetResponse` | 400, 403, 404, 409 |
| `DELETE /:id` | — | `204` | 403, 404, 409 |

New `ApiCode`s (`apps/api/src/constants/api-codes.constants.ts`, next to the `AI_CREDENTIAL_*` codes at :129-148):

| Code | Status | When |
|---|---|---|
| `PERIOD_SET_INVALID_PAYLOAD` | 400 | Zod failure, `key` on update, more than 500 listed periods |
| `PERIOD_SET_NOT_FOUND` | 404 | The id doesn't exist in the caller's org |
| `PERIOD_SET_KEY_RESERVED` | 400 | The key is one of `RESERVED_PERIOD_SET_KEYS` |
| `PERIOD_SET_KEY_TAKEN` | 409 | The key already exists in the org |
| `PERIOD_SET_LIMIT_REACHED` | 400 | A 51st set |
| `PERIOD_SET_PERIODS_OVERLAP` | 400 | Listed periods overlap; details `{ periods: [a, b] }` |
| `PERIOD_SET_NOT_A_YEAR` | 400 | The fiscal-year marker is set on, or kept on, a set that isn't a year |
| `PERIOD_SET_ANCHOR_MISMATCH` | 409 | Sets anchored to the fiscal year would break; details `{ sets: [{ id, key, name }] }` |
| `PERIOD_SET_IN_USE` | 409 | Delete while referenced or followed; details `PeriodSetInUseDetails` |

### API — agent

- **`current_time`** (`apps/api/src/tools/current-time.tool.ts`) adds `periods: PeriodResolution[]` for the org's local date, which is the date part of `localTime`. Its description gains: "`periods` gives the current period in every period set; `fiscalYear: true` marks the organization's fiscal year."
- **`period_lookup`** (new, `apps/api/src/tools/period-lookup.tool.ts`) takes the input `{ date?: string /* YYYY-MM-DD */; set?: string; period?: string }`. It must have either `date`, or both `set` and `period`.
  - With a date, it returns `{ date, periods: PeriodResolution[] }`.
  - With a set and period, it returns `{ set, setName, period: { name, start, end } }`.
  - A miss returns `{ error: "PERIOD_NOT_FOUND", known: <first 5 period names of that fiscal year> }` or `{ error: "PERIOD_SET_NOT_FOUND", known: <set keys> }`.
  - It is registered in `SYSTEM_TOOL_CAPABILITIES` (`packages/core/src/registries/tool-capabilities.ts:33`) with the same fields as `current_time`, added to `BUILTIN_TOOL_NAMES` (`tools.service.ts:239`), and wired next to `current_time` (:629-640). As a system tool it has no `builtin-toolpacks.ts` mirror.
- **`system.prompt.ts:1154`** gets a following line: "Named periods ("Q2", "FY2027", "the goal window") are the organization's own; resolve them with `period_lookup`, never by assuming a January year."

### Web

- **Tab.** `SettingsTab.Calendar = "calendar"` at `SETTINGS_TAB_INDEX` 6 (`routes.util.ts:42-61`), rendered for every member in `Settings.view.tsx:236-242`. The affordances to create, edit, delete and mark come from `decideActionGate({ allowed: can("org.write") })`, as for the rename (:159).
- **SDK.** `apps/web/src/api/period-sets.api.ts` defines `sdk.periodSets.list/get/periods/create/update/remove`, registered in `sdk.ts`. `keys.ts` gains `periodSets`. Every mutation invalidates `periodSets` and `auditLog`.
- **Components.** Each follows the Component File Policy: `…UI` is pure and has its stories, and the container wires it.
  - `CalendarTab.component.tsx` has the list of built-in and stored sets, plus the fiscal-year marker and empty states.
  - `PeriodSetEditorDialog.component.tsx` handles pattern (months, weeks or cycle) and listed sets. It has a live preview from the core `generatePeriods` (one fiscal year, or a cycle's first eight periods), and inline overlap and not-a-year errors.
  - `FiscalYearMarker.component.tsx` is a select of eligible sets plus "Calendar year".
  - `DeletePeriodSetDialog.component.tsx` shows the 409's named referrers and "and N you can't see".
- **Stories.** `apps/web/src/stories/{CalendarTab,PeriodSetEditorDialog,FiscalYearMarker,DeletePeriodSetDialog}.component.stories.tsx` cover these states:
  - empty, only built-ins
  - a Feb-1 fiscal year with anchored quarters
  - a 4-4-5 year with 53 weeks
  - a two-week sprint cycle, and one with an end date
  - a listed goal window
  - read-only (no `org.write`)
  - the overlap and not-a-year errors
  - the in-use refusal

## Migration

`npm run db:generate -- --name period-sets` produces `0158_period-sets.sql`, and the journal and snapshot are committed with it. It creates three new tables, so there's no backfill and no enum `ADD VALUE`.

## Seed

None. An org with no stored sets resolves through the built-ins.

## TDD test plan

Run per package: `npm run test:unit` / `npm run test:integration` with `--testPathPattern`.

### Core (`packages/core/src/__tests__/`)

- `utils/period-set.util.test.ts` (about 32 cases):
  - A Feb-1 fiscal year means Q1 runs Feb 1 – Apr 30, Q4 ends Jan 31, and the label is FY2027 with `"end"` and FY2026 with `"start"`.
  - Calendar built-ins.
  - Month sets of 1, 2, 4 and 6 months.
  - 4-4-5, 4-5-4 and 5-4-4 placement for a known retail year: the right week and month for set dates, including the year boundary.
  - `"last"` and `"nearest"` year ends.
  - A 53-week year adds its week to the final period.
  - `periodWeeks: [1]` gives 52 or 53 weeks.
  - A 14-day cycle from 2025-01-08: continuous numbering across the year boundary (Sprint 26 starts 2025-12-24 and Sprint 27 starts 2026-01-07, with no renumbering), the cadence holds through a 53-week fiscal year, a 21-day cycle works, a date before the start is null, generation stops at the period containing `endDate`, and `fiscalYear` is the year containing each start.
  - An anchored set follows the fiscal year; with no fiscal year marked, months follow the calendar year.
  - Listed periods: a goal window from Mar 15 to Sep 14 alongside quarters, so a Jun 1 date is in both.
  - A gap resolves to null.
  - `findOverlap` finds touching versus overlapping ranges.
  - `isYearSet` true and false cases (a cycle is never a year).
  - Span edges: 1950-06-01 resolves, and 1949-06-01 and 2150-06-01 resolve to null.
  - The name template renders every token.
  - The generator is deterministic.
- `models/period-set.model.test.ts` (about 10): the key pattern, reserved keys, `periodWeeks` must divide 52, cycle `lengthDays` bounds and `endDate` ≥ `startDate`, the listed limit of 500, start ≤ end, unique names, strict update with no `key`.
- `contracts/period-sets.contract.test.ts` (about 3).

### API

- `__tests__/__integration__/routes/period-sets.router.integration.test.ts` (about 24 cases):
  - CRUD round trip.
  - A member can read, and a member without `org.write` gets 403 on each write.
  - Cross-org returns 404.
  - A reserved key and a taken key are refused, and a deleted set's key can be reused.
  - The 51st set is refused.
  - Overlapping periods are refused with the pair named.
  - `NOT_A_YEAR` on create, on marking and on editing the marked set.
  - Two concurrent marks leave one winner.
  - Re-marking the fiscal year regenerates anchored sets in the same transaction (period rows checked).
  - `ANCHOR_MISMATCH` lists the sets.
  - Deleting the fiscal-year set while sets follow it gets `IN_USE`; deleting it with none following falls back to `calendar_year`.
  - A delete with references in the registry gets `IN_USE`, with readable ones named and the rest counted as `hiddenCount`.
  - Deleting cascades the period rows.
  - An audit entry for each write, with before and after.
  - `GET /:id/periods` windowing and its limit of 500.
- `__tests__/__integration__/db/repositories/period-sets.repository.integration.test.ts` (about 5): chunked insert of about 10.4k rows (a weekly set over the span), the partial unique indexes, and `RESTRICT` on references.
- `__tests__/services/period-set-reference.service.test.ts` (about 4): replace, remove, unknown keys and idempotency.
- `__tests__/tools/current-time.tool.test.ts` (+3): `periods` uses the org's local date across a UTC day boundary, and includes the built-ins and the fiscal-year flag.
- `__tests__/tools/period-lookup.tool.test.ts` (about 6): date mode, name mode ("FY2026 Q1" ends Apr 30 for a Feb-1 fiscal year), both misses, and refusing invalid input.
- `system.prompt` snapshot or pin test (+1).

### Web (`apps/web/src/__tests__/`)

- `CalendarTab.test.tsx` (about 6): the list, the marker, read-only gating and the empty state.
- `PeriodSetEditorDialog.test.tsx` (about 11): the kind switch (including cycle), preview updates, overlap and not-a-year errors, key locked on edit, the a11y checklist.
- `FiscalYearMarker.test.tsx` (about 3).
- `DeletePeriodSetDialog.test.tsx` (about 3).
- `api/period-sets.api.test.ts` (about 3).
- `Settings.view` tab test (+2).
- `audit-summary.util` (+3).

**Totals ≈ 118 cases.**

## Acceptance criteria

- [ ] With a fiscal year starting Feb 1 and anchored quarters, `period_lookup` gives Q1 of each fiscal year as Feb 1 – Apr 30 (Feb 2026 – Jan 2027 is FY2027 with the default `"end"` label, FY2026 with `"start"`), and moving the fiscal year to Jul 1 moves the quarters in the same save.
- [ ] In a 4-4-5 set, each date falls in the right fiscal week and month, including in a 53-week year.
- [ ] A goal window from Mar 15 to Sep 14 resolves alongside quarters, so one date sits in both.
- [ ] Only a whole-year pattern set can be marked as the fiscal year. Deleting the marked set with nothing following it falls back to the calendar year.
- [ ] A set in use can't be deleted; the refusal names what the caller can read and counts the rest.
- [ ] Members without `org.write` see the Calendar tab read-only.
- [ ] Product has signed off the four components in Storybook, and the shipped screens match the stories.
- [ ] The glossary, FAQ, troubleshooting (both refusals) and the release note are updated.

## Risks & rollback

- **Cost of a regenerate cascade.** Re-marking the fiscal year with 50 weekly anchored sets writes up to about 520k rows in one transaction. That's rare and admin-driven, and it fails closed (rolled back). It's measured in the repository test; the span is already the narrowed 1950–2149, so if it's still slow the next lever is regenerating only the sets whose rows actually change.
- **Generator bugs move historical results.** Fixed-date tests guard the conventions, and the audit entry keeps the before and after definitions so a client's prior calendar can be restored by hand.
- **The 409 leaking pin names.** Only referrers the caller can read are named, and the rest are counted.
- **Rollback.** The tables are new and nothing outside them reads them until #1370, so the migration's down step drops them. A revert in the same release also removes #1370's period functions.

## Files touched

- **Core (new):** `models/period-set.model.ts`, `utils/period-set.util.ts`, `contracts/period-sets.contract.ts`, plus their tests.
- **Core (edit):** `models/index`, `contracts/index.ts`, `models/audit-log.model.ts`, `registries/tool-capabilities.ts`, `content/{glossary,faq,troubleshooting}.util.ts`.
- **API (new):** the three `db/schema/*.table.ts` files, three repositories, `services/period-set.service.ts`, `services/period-set-reference.service.ts`, `routes/period-sets.router.ts`, `tools/period-lookup.tool.ts`, `drizzle/0158_period-sets.sql` and its meta, plus tests.
- **API (edit):** `schema/{index,zod,type-checks}.ts`, `services/db.service.ts`, `routes/protected.router.ts`, `constants/api-codes.constants.ts`, `tools/current-time.tool.ts`, `services/tools.service.ts`, `prompts/system.prompt.ts`.
- **Web (new):** `api/period-sets.api.ts`, the four components and their stories and tests.
- **Web (edit):** `api/sdk.ts`, `api/keys.ts`, `utils/routes.util.ts`, `views/Settings.view.tsx`, `utils/audit-summary.util.ts`, `utils/glossary-routes.util.ts`.
- **Release note:** `release-notes/unreleased/1350-fiscal-calendar.md` (`kind: feature`).
- **ACR:** check `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, since this adds a new tab and dialog.

## Next step

`docs/FISCAL_CALENDAR_PERIOD_SETS.plan.md` (`/plan 1350`) carves about 8 slices on this branch:
1. The core schema and generator.
2. Pure UI components and stories, with a **sign-off pause**.
3. Tables and repositories.
4. Service and router.
5. The reference registry and the 409.
6. The agent tools and prompt.
7. Web wiring.
8. Docs and the release note.
