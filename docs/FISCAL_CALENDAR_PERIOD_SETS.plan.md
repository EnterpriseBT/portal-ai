# Fiscal calendar and custom period sets — Plan

**This plan implements, test-first, everything the spec covers:**
- the core definition schema and period generator
- the pure UI components and their stories for product sign-off
- the three tables and their migration
- `PeriodSetService` and its router
- the reference registry and the delete refusal
- the agent's period resolution
- the Calendar tab wiring
- the Help and docs updates

Spec: `docs/FISCAL_CALENDAR_PERIOD_SETS.spec.md`. Discovery: `docs/FISCAL_CALENDAR_PERIOD_SETS.discovery.md`. Issue: #1350. Nothing it depends on is unshipped. #1370 follows directly and ships in the same release. It calls `PeriodSetReferenceService.replaceForReferrer` (slice 5) and reads `period_set_periods` (slice 3).

The work is 8 slices. Each sits behind a green test suite, leaves the repo compilable, and lands as **one commit on `feat/1350-fiscal-calendar-period-sets`**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, scoped to the touched files. Never invoke jest directly.

```bash
cd packages/core && npm run test:unit -- --testPathPattern period-set
cd apps/api && npm run test:unit -- --testPathPattern '<pattern>'
cd apps/api && npm run test:integration -- --testPathPattern '<pattern>'
cd apps/web && npm run test:unit -- --testPathPattern '<pattern>'
```

Each slice follows five steps:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. After core changes, also run a full root `npm run build`, because core needs `.js` on relative imports and that ripples into web and site fixtures.
5. Move to the next slice.

Sequencing rationale:

- **Slice 1** is pure core logic: schemas, the generator and the contract. Every later slice imports it, and the editor's live preview needs the generator.
- **Slice 2** is the pure UI and stories. It comes this early because **product sign-off gates slice 7**. Slices 3–6 are backend work that proceeds while sign-off is pending.
- **Slice 3** adds the tables, migration and repositories, with no routes yet.
- **Slice 4** adds the service and router: CRUD, the fiscal-year marker and anchoring rules, and regeneration on write. It refuses a delete only for sets that follow the fiscal year.
- **Slice 5** adds the reference registry and the full `PERIOD_SET_IN_USE` refusal. **This unblocks #1370**, whose pins and views register here.
- **Slice 6** is the agent surface: `current_time` periods, `period_lookup` and the prompt line.
- **Slice 7** is the web wiring. It needs slice 2's sign-off and slice 4's routes.
- **Slice 8** is Help content and the docs sweep.

---

## Slice 1 — Core model, generator and contract

This slice adds the definition schemas, `PeriodSet` model, `generatePeriods` and its helpers, the built-in calendar sets, the REST contract and the audit actions. Nothing outside core uses them yet.

**Files**

- New: `packages/core/src/models/period-set.model.ts`, with the schemas, constants and `PeriodSetModel`/`Factory` (spec → Surface → Core model).
- New: `packages/core/src/utils/period-set.util.ts`, with `generatePeriods`, `isYearSet`, `findOverlap`, `periodAt` and `BUILTIN_PERIOD_SETS`.
- New: `packages/core/src/contracts/period-sets.contract.ts`.
- Edit: the models and utils barrels, `contracts/index.ts`, and `models/audit-log.model.ts` (the three `period_set.*` actions).
- New: `release-notes/unreleased/1350-fiscal-calendar.md` with `kind: feature`: "You can now set your organization's fiscal year and define your own periods, such as quarters, 4-4-5 retail months, two-week sprints or a goal window, under Settings → Calendar. The assistant uses them when you ask about a period like Q2 or FY2027."

**Steps**

1. **Write the tests first.**
   - `utils/period-set.util.test.ts` (about 32 cases):
     - Feb-1 Q1 runs Feb 1 – Apr 30, Q4 ends Jan 31, and the label is `"end"`/`"start"`.
     - Calendar built-ins.
     - 1-, 2-, 4- and 6-month sets.
     - 4-4-5, 4-5-4 and 5-4-4 placement against a known retail year, including the year boundary.
     - `"last"` and `"nearest"` year ends.
     - A 53-week year adds its week to the final period.
     - Weekly `[1]`.
     - Cycles: a 14-day cycle's continuous numbering across the year boundary, its cadence through a 53-week fiscal year, a 21-day cycle, a date before the start, the stop at `endDate`, and `fiscalYear` per period.
     - An anchored set follows the fiscal year, or the calendar year when there is none.
     - A goal window alongside quarters.
     - A gap resolves to null.
     - `findOverlap`, including touching ranges.
     - `isYearSet`, where a cycle is never a year.
     - Span edges: 1950 resolves, 1949 and 2150 resolve to null.
     - Template tokens, and determinism.
   - `models/period-set.model.test.ts` (about 10) and `contracts/period-sets.contract.test.ts` (about 3).
   - Run them and watch them fail.
2. **Implement.** Write the generator in calendar dates only (UTC `Date` arithmetic on `YYYY-MM-DD`, with no timezone conversion). Get the year-end rule right before the period walk. Run the tests to green.
3. Lint, type-check, and run the root `npm run build`.

**Done when:** all core cases pass and the build is green; no API or web code imports the new modules yet.

**Risk:** the 4-4-5 and 53-week conventions. Pin the expected dates against a published retail calendar in the fixtures, not against the implementation's own output.

---

## Slice 2 — Pure UI components and stories (sign-off gate)

This slice adds the four `…UI` components, driven entirely by props, with their stories and unit tests. There are no containers, SDK calls or route yet.

**Files**

- New: `apps/web/src/components/CalendarTab.component.tsx` (`CalendarTabUI` only for now).
- New: `PeriodSetEditorDialog.component.tsx`, `FiscalYearMarker.component.tsx`, `DeletePeriodSetDialog.component.tsx`, each `…UI` only for now.
- New: `apps/web/src/stories/{CalendarTab,PeriodSetEditorDialog,FiscalYearMarker,DeletePeriodSetDialog}.component.stories.tsx`, covering the states listed in the spec → Web → Stories.
- New: `apps/web/src/__tests__/{CalendarTab,PeriodSetEditorDialog,FiscalYearMarker,DeletePeriodSetDialog}.test.tsx`.

**Steps**

1. **Write the tests first.** Cover the spec's web cases for the UI layer:
   - list rendering, the marker, read-only gating through props, and the empty state
   - the editor's kind switch (months, weeks, cycle, listed), a live preview from `generatePeriods`, the overlap and not-a-year errors, and the key locked on edit
   - the eligible options in the marker
   - the in-use dialog's named referrers plus "and N you can't see"
   - the Dialog & Form Test Checklist and an axe pass for each
   
   Run them and watch them fail.
2. **Implement** the components with styling from the theme rather than ad hoc `sx`. Run the tests to green.
3. Lint, type-check, and run `npm run storybook` to spot-check.

**Done when:** the UI tests pass and the stories render every listed state. **Then pause slice 7 for product sign-off in Storybook.** Slices 3–6 continue in the meantime.

**Risk:** sign-off feedback may change props. Any change lands as a follow-up commit on this slice's files before slice 7.

---

## Slice 3 — Tables, migration and repositories

**Files**

- New: `apps/api/src/db/schema/{period-sets,period-set-periods,period-set-references}.table.ts`.
- Edit: `apps/api/src/db/schema/{index,zod,type-checks}.ts`.
- New: `apps/api/src/db/repositories/{period-sets,period-set-periods,period-set-references}.repository.ts`. `periodSetPeriods.replaceForSet(setId, rows, tx)` inserts with chunked multi-row `VALUES` of 1,000.
- Edit: `apps/api/src/services/db.service.ts`, to register the repositories.
- New: `apps/api/drizzle/0158_period-sets.sql`, generated with `npm run db:generate -- --name period-sets`. Commit `meta/_journal.json` and the snapshot with it.
- New: `apps/api/src/__tests__/__integration__/db/repositories/period-sets.repository.integration.test.ts`.

**Steps**

1. **Write the tests first** (about 5 cases):
   - a chunked insert of about 10.4k rows for one weekly set, with the elapsed time logged
   - the partial unique index on `(org, key)`, with a key reusable after a hard delete
   - one fiscal-year set per org
   - `RESTRICT` blocks deleting a referenced set
   - period rows cascade when their set is deleted
   
   Run them and watch them fail.
2. **Implement** the tables and repositories, then generate the migration. Run the tests to green.
3. Lint and type-check, and run `npm run db:migrate` locally.

**Done when:** the repository cases pass and the migration applies to a fresh database and to the local one.

**Risk:** the insert timing. If the weekly insert is slow, measure the 50-set cascade here before slice 4 depends on it.

---

## Slice 4 — `PeriodSetService` and router

**Files**

- New: `apps/api/src/services/period-set.service.ts`, implementing `list`, `get`, `periods`, `create`, `update`, `remove`, `resolveDate` and `lookup`. Every write takes `periodSetsLockKey(orgId)` and runs in one transaction: validate, the marker rule, the anchor-unit rule, write, regenerate, then cascade to anchored sets.
- New: `apps/api/src/routes/period-sets.router.ts`, with `@openapi` on each route. Reads are open to members; writes check `org.write`. Audit entries are written after commit.
- Edit: `apps/api/src/routes/protected.router.ts`, mounting the router before `/organization`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`, adding the nine `PERIOD_SET_*` codes.
- New: `apps/api/src/__tests__/__integration__/routes/period-sets.router.integration.test.ts`.

**Steps**

1. **Write the tests first.** Take the router cases from the spec except the registry-backed `IN_USE` ones (about 21):
   - the CRUD round trip
   - member read, and a 403 on each write without `org.write`
   - a 404 across orgs
   - reserved and taken keys
   - the 51st set
   - overlapping periods, with the pair named
   - `NOT_A_YEAR` on create, on marking and on editing the marked set
   - two concurrent marks leave one winner
   - re-marking the fiscal year regenerates anchored sets, checked through their period rows
   - `ANCHOR_MISMATCH`
   - deleting the fiscal-year set while sets follow it gets `IN_USE` naming them; with no followers it falls back to `calendar_year`
   - period rows cascade
   - an audit entry with before and after
   - `GET /:id/periods` windowing and its 500-row limit
   
   Run them and watch them fail.
2. **Implement.** Run the tests to green.
3. Lint and type-check.

**Done when:** the router cases pass, and `GET /` returns the built-ins and `fiscalYearKey`.

**Risk:** this is where the regeneration cascade first runs in one transaction. Keep the timing check from slice 3 green.

---

## Slice 5 — Reference registry and the full in-use refusal

**Files**

- New: `apps/api/src/services/period-set-reference.service.ts`, implementing:
  - `replaceForReferrer` and `removeForReferrer`, the seams for #1370 and #1351
  - `referrersOf(orgId, setId, canRead)`, which resolves `pin` and `curated_view` names through the same read check their own routes use, counts unreadable referrers as `hiddenCount`, and always names `period_set` followers
- Edit: `period-set.service.ts`, so `remove` checks the registry in the same locked transaction.
- New: `apps/api/src/__tests__/services/period-set-reference.service.test.ts`.
- Edit: `period-sets.router.integration.test.ts`, adding the registry-backed `IN_USE` cases.

**Steps**

1. **Write the tests first.**
   - Service (about 4): replace, remove, unknown keys returned, idempotent replace.
   - Router (+3): a delete with references gets `IN_USE`, with readable referrers named and the rest counted in `hiddenCount`; and a removed reference unblocks the delete.
   
   Insert references through the service, because no product code fills the registry yet. Run the tests and watch them fail.
2. **Implement.** Run the tests to green.
3. Lint and type-check.

**Done when:** the cases pass and the seam's signature matches the spec, so #1370 can call it.

**Risk:** the read check for pins depends on how the pin's access is computed (#1248's pin-access modes). Reuse the existing access resolver; don't re-derive it.

---

## Slice 6 — Agent: `current_time` periods, `period_lookup` and the prompt

**Files**

- Edit: `apps/api/src/tools/current-time.tool.ts`, adding `periods` from `PeriodSetService.resolveDate` on the org's local date, and the description line.
- New: `apps/api/src/tools/period-lookup.tool.ts`.
- Edit: `packages/core/src/registries/tool-capabilities.ts`, adding the `period_lookup` entry.
- Edit: `apps/api/src/services/tools.service.ts`, adding it to `BUILTIN_TOOL_NAMES` and wiring it next to `current_time`.
- Edit: `apps/api/src/prompts/system.prompt.ts`, adding the line after :1154.
- Edit or new: `apps/api/src/__tests__/tools/current-time.tool.test.ts` (+3), `period-lookup.tool.test.ts` (about 6), and the prompt pin (+1).

**Steps**

1. **Write the tests first.**
   - `current_time`: the local date across a UTC day boundary, the built-ins included, and the fiscal-year flag.
   - `period_lookup`: date mode; name mode, where "FY2026 Q1" ends Apr 30; both misses with `known`; and refused input.
   
   Run them and watch them fail.
2. **Implement.** Run the tests to green.
3. Lint, type-check, and the core build.

**Done when:** the tool cases pass, and the tool-capability guard tests still pass with the new system tool.

**Risk:** existing guard tests that list every built-in tool or capability. Update them deliberately, and don't loosen them.

---

## Slice 7 — Web wiring: SDK, containers and the Settings tab

This slice **starts only after product signs off slice 2 in Storybook.**

**Files**

- New: `apps/web/src/api/period-sets.api.ts`, with `sdk.periodSets.*`.
- Edit: `apps/web/src/api/sdk.ts` and `apps/web/src/api/keys.ts`. Mutations invalidate `periodSets` and `auditLog`.
- Edit: the four component files, adding each container next to its `…UI`.
- Edit: `apps/web/src/utils/routes.util.ts`, adding `SettingsTab.Calendar` at index 6.
- Edit: `apps/web/src/views/Settings.view.tsx`, adding the tab and the panel gated by `decideActionGate`.
- Edit: `apps/web/src/utils/audit-summary.util.ts`, adding the three actions.
- Tests:
  - New: `apps/web/src/__tests__/api/period-sets.api.test.ts` (about 3).
  - Edit: the Settings view tab tests (+2) and `audit-summary.util` (+3).
  - New: a `CalendarTab` integration test against a mocked SDK (create, then mark the fiscal year, then delete refused with `IN_USE`).

**Steps**

1. **Write the tests first.** Run them and watch them fail.
2. **Implement.** Run the tests to green.
3. Lint, type-check, the root build, and `npm run lint:web-bundle`. The editor imports the core generator, so lazy-load the Calendar panel if the bundle budget is tight.

**Done when:** the web cases pass, the bundle stays within budget, and the screens match the signed-off stories.

**Risk:** the web bundle budget.

---

## Slice 8 — Help content and the docs sweep

**Files**

- Edit: `packages/core/src/content/glossary.util.ts`, adding *Period set* and *Fiscal year*. Edit `apps/web/src/utils/glossary-routes.util.ts` so both terms link to Settings → Calendar.
- Edit: `packages/core/src/content/faq.util.ts`, adding "How do I set my fiscal year?" and "Can I define my own quarters or a 4-4-5 calendar?".
- Edit: `packages/core/src/content/troubleshooting.util.ts`, adding "A period set can't be deleted" (in use) and "A set can't be marked as the fiscal year" (not a whole year). Name the permission each needs, never a role.
- Add `aliases` where a help-findability test misses ("retail calendar", "financial year").
- Check `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` for the new tab and dialog's rows and update them if a method or date changes.
- Check `apps/web/src/utils/getting-started.util.ts`. Leave it unchanged unless setting a calendar belongs in onboarding, which it probably doesn't.

**Steps**

1. **Write the tests first.** Help-findability cases for the new entries, and the glossary-route test. Run them and watch them fail.
2. **Implement** the content. Run the tests to green.
3. Lint, type-check, the root build, and `npm run lint:release-notes`.

**Done when:** Help finds the new entries by their aliases and every surface in the CLAUDE.md inventory has been checked.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core schema, generator, contract, audit actions, release note | Core unit tests + root build |
| 2 | Pure UI components and stories | Web unit tests; **pause for product sign-off** |
| 3 | Tables, migration, repositories | Repository integration tests; migration applies |
| 4 | Service and router (CRUD, marker, anchoring, regeneration, audit) | Router integration tests |
| 5 | Reference registry and the full in-use refusal (**unblocks #1370**) | Service and router tests |
| 6 | `current_time` periods, `period_lookup`, prompt line | Tool tests + capability guards |
| 7 | SDK, containers, Settings tab, Activity lines | Web tests + bundle budget; after sign-off |
| 8 | Glossary, FAQ, troubleshooting, ACR check | Help-findability tests |

That's about 118 cases in total, matching the spec.

## Cross-slice notes

- **Migration.** `0158` is the next number on `main` today. If another PR lands a migration first, regenerate rather than renaming by hand, and commit the journal with the `.sql`.
- **Stale builds.** The core build runs before any local API or web check, because the dev servers and `npx` run stale core `dist`.
- **The release note** lands in slice 1, the first shipped-source change, so `lint:release-notes` passes from the first commit.
- **Sign-off is a human gate.** The agent never records it. Slice 7's commit message cites who signed off and when, as the user reports it.
- **#1370's handoff.** It needs `period_set_periods` (slice 3), `replaceForReferrer` (slice 5), and the fact that built-in calendar sets aren't stored, so `PERIOD_OF(d, 'calendar_quarter')` must calculate those itself. Post that last point on #1370 when this PR opens.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice. Before it does, the discovery, spec and plan have to be reviewed and confirmed.
