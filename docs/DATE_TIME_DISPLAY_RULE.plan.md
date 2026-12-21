# Date and time display rule — Plan

**The steps to build the date and time rule, each written tests-first:**

- the core formatter and time-zone helpers;
- the display components and zone hooks;
- moving every display surface onto them;
- zone-aware `DateTimeField` entry;
- the editable org timezone;
- the agent's viewer and org zones;
- the site;
- the guard and docs.

Spec: `docs/DATE_TIME_DISPLAY_RULE.spec.md`. Discovery: `docs/DATE_TIME_DISPLAY_RULE.discovery.md`. Issue: #1407. Builds on shipped #1398 (`DateField`/`DateTimeField`) and #1350 (period sets, `orgToday`).

There are eleven slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1407-date-time-display-rule` / PR #1412**, per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR".

Run tests from each package, only the touched files. Never invoke jest directly.

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web      && npm run test:unit -- --testPathPattern <file>
cd apps/api      && npm run test:unit -- --testPathPattern <file>
cd apps/api      && npm run test:integration -- --testPathPattern <file>
```

Each slice:

1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Do a focused run.
4. At the boundary, run `npm run lint && npm run type-check`. Any slice that edits core also runs `npm run build` at the root, since a core change ripples into web and site fixtures, and core needs `.js` on relative imports.
5. Move on to the next slice.

Sequencing rationale: pure core logic comes first, then the components that render it, then each surface moves onto them. The contract changes (org PATCH, portal turn) each get their own slice. The guard lands **last**, because it can only be green once every ad hoc formatter is gone.

- **Slices 1–2:** leaf helpers and components. No surface uses them yet.
- **Slices 3–5:** the display sweep, in three reviewable batches.
- **Slice 6:** entry. It depends on the hooks from slice 2.
- **Slices 7–8:** the org timezone, first the API and CLI, then the UI.
- **Slice 9:** the agent. It needs `isValidIanaTimeZone` (slice 1) and the viewer hook (slice 2).
- **Slice 10:** the site. It needs only `formatCalendarDate`.
- **Slice 11:** the guard and the remaining docs.

No migration and no seed change (spec → Migration / Seed).

---

## Slice 1 — Core date-display and time-zone utilities

These are the pure functions every later slice uses. The API switches to the core IANA validator.

**Files**

- New: `packages/core/src/utils/date-display.util.ts`, which holds:
  - `DisplayZone`, `InstantPrecision`, `InstantInput`;
  - `formatInstant`, `formatInstantWithZone`, `zoneLabel`;
  - `formatCalendarDate`, `formatRelative`;
  - `resolveDisplayZone`, `isOffsetInstantString`.
- New: `packages/core/src/utils/time-zone.util.ts`: `isValidIanaTimeZone`, `timeZoneOptions`, `timeZoneOffsetLabel`.
- Edit: the core utils barrel, to export both.
- Edit: `apps/api/src/utils/timezone.util.ts` drops `isValidIanaTimezone`. Its callers import the core helper:
  - `tools/current-time.tool.ts`
  - `tools/station-context.tool.ts`
  - `services/portal.service.ts`
- New: `release-notes/unreleased/1407-date-time-display-rule.md` (`kind: update`): "Dates and times now look the same everywhere in the app, and each time shows which time zone it is in: yours, or your organization's for calendars and periods." This is the first shipped-source change, so `lint:release-notes` stays green from here.

**Steps**

1. **Write the tests first** (spec → Core: `date-display.util.test.ts` ≈ 18 cases, `time-zone.util.test.ts` ≈ 6). They cover:
   - New York, Kolkata and UTC at each precision;
   - the same output under a `de-DE` default locale;
   - EST/EDT labels across a DST boundary;
   - a fallback zone labelled `UTC`;
   - calendar dates never shifting under extreme zones;
   - relative buckets and the future clamp;
   - offset-string detection;
   - the memoised formatter.

   Run them; they fail.
2. **Implement** both modules on `Intl.DateTimeFormat`, with fixed English month names and a module-level formatter cache. Repoint the API imports. Green.
3. Lint, type-check and the root build.

**Done when:** both suites pass and the API's existing `current-time` / `station-context` tests are still green. No display uses the new module yet.

**Risk:** `Intl` short zone names differ slightly between Node ICU builds. The tests assert `EST`/`EDT`/`GMT+5:30` only for zones where full ICU is stable.

---

## Slice 2 — Display components and zone hooks

**Files**

- New: `packages/core/src/ui/DateTimeText.tsx` (`DateTimeTextUI`), `CalendarDateText.tsx` and `TimeZoneField.tsx`, each with a test and a story.
- New: `apps/web/src/utils/time-zone.util.ts`: `useViewerTimeZone()` and `useOrgTimeZone()`, the latter over `sdk.organizations.current()`.

**Steps**

1. **Write the tests first:**
   - `DateTimeText.test.tsx` (≈ 7): each variant's text, `<time dateTime>` carrying an offset, the tooltip opening on focus, axe.
   - `CalendarDateText.test.tsx` (≈ 2).
   - `TimeZoneField.test.tsx` (≈ 5): filtering, offset labels, required, axe.
   - Web `time-zone.util.test.ts` (≈ 4): the viewer zone from mocked `Intl`, the org zone, `null` while loading, the fallback flag.

   Run them; they fail.
2. **Implement.** The focusable tooltip trigger is styled through the theme, not `sx` (core `CLAUDE.md`). Green.
3. Lint, type-check and the root build.

**Done when:** the four suites pass, the stories render, and `component-axe.guard` is green.

**Risk:** a tooltip on a `tabIndex=0` span adds tab stops in dense lists. Slice 3 keeps `absolute-bare` tooltips only where a column header doesn't already give the zone.

---

## Slice 3 — `Formatter`, record surfaces and agent tables

These are the highest-traffic surfaces: record table, detail and metadata, and the agent's `DataTableBlock`.

**Files**

- Edit: `apps/web/src/utils/format.util.ts`. It drops the module-level `DateFactory("UTC")` and the `format` option. `date` becomes a calendar date, and `datetime(value, zone)` takes a zone.
- Edit: `EntityRecordDataTable.component.tsx` (zoned `datetime` headers and `absolute-bare` cells), `EntityRecordFieldValue.component.tsx` and `EntityRecordMetadata.component.tsx`. Each container passes `useViewerTimeZone()`.
- Edit: `packages/core/src/ui/DataTableBlock.tsx`. A column whose cells are offset instants is formatted and its header is zoned. The zone comes in as a prop, which the web's `TableWidget` passes in.

**Steps**

1. **Write the tests first:**
   - Update `format.util.test.ts` (≈ 5): `datetime` in the given zone, `date` as a calendar date, `canonicalFormat` ignored for display.
   - The record UI tests (≈ 4): the new format and zoned headers.
   - `DataTableBlock` (≈ 3): an offset-instant column is formatted and zoned, a plain or zoneless text cell is unchanged.

   Run them; they fail.
2. **Implement.** Green.
3. Lint, type-check and the root build.

**Done when:** a record's `datetime` reads `21 Dec 2026, 14:30` under an `Updated (EST)`-style header. A `date` value never shifts.

**Risk:** this is the `canonicalFormat` display change (spec Q1). The release note from slice 1 covers it, and the glossary text changes in slice 11.

---

## Slice 4 — Absolute-time surfaces

**Files.** Each file moves from `toLocaleString`, `toLocaleDateString` or `DateFactory("UTC")` to `DateTimeTextUI` or `CalendarDateText`, using the class and precision from the spec's migration map:

- Jobs: `Job.component.tsx`, `views/JobDetail.view.tsx` (seconds).
- `views/EntityGroups.view.tsx`.
- `AuditLogActivity.component.tsx` and `UsageLedgerDialog.component.tsx` (zoned header).
- `MemberList.component.tsx`, `PendingInvitationList.component.tsx`, `InvitationBlock.component.tsx`.
- `views/Settings.view.tsx` (last login, created, updated).
- `ConnectorInstance.component.tsx`, `views/ConnectorInstance.view.tsx`, `EntityDetailHeader.component.tsx`.
- `views/ColumnDefinitionDetail.view.tsx`, `views/Toolpacks.view.tsx`, `ToolpackMetadataModal.component.tsx`, `HealthCheck.component.tsx`.
- `MessageTimestamp.component.tsx`.
- `VersionHistory.component.tsx` moves to `CalendarDateText`, dropping its UTC pin.

**Steps**

1. **Tests first.** Update each touched component's existing UI test to the new text, and add a zone assertion where the surface is standalone. `JobDetail` checks seconds and the zone. `VersionHistory` checks a release date that doesn't shift under `Pacific/Pago_Pago`. Run; they fail.
2. **Implement**, one container at a time. A pure `…UI` component takes `zone` as a prop, and its container calls the hook (Component File Policy). Green.
3. Lint and type-check.

**Done when:** none of these files calls a locale or UTC formatter.

**Risk:** this batch is wide. If the diff is too large to review, it can split by area (jobs/audit, then members/settings/connectors) without changing the order.

---

## Slice 5 — Relative-time surfaces and retiring the old helpers

**Files**

- Edit, to `variant="relative"`:
  - `AttentionJobRow`, `DashboardRecentPortals`, `FavoriteStations`, `PinnedResultCard`, `PortalCard`
  - `views/PinnedResultDetail.view.tsx`, `views/StationDetail.view.tsx`
  - `ConnectorInstanceLockAlert.component.tsx`
  - `packages/core/src/ui/WidgetFreshnessBar.tsx`, which takes a `zone` prop
- Edit: `packages/core/src/utils/date.factory.ts` drops `relativeTime`. `apps/web/src/utils/relative-time.util.ts` drops `formatAgo` and keeps `isPast` / `isOlderThan`.

**Steps**

1. **Tests first.** Update the callers' tests to `5m ago`, with the absolute time and zone shown on focus. Delete the `relativeTime` / `formatAgo` tests, since `formatRelative` now covers them. Run; they fail.
2. **Implement.** Green.
3. Lint, type-check and the root build.

**Done when:** nothing references `relativeTime(` or `formatAgo(`.

---

## Slice 6 — `DateTimeField` takes a zone and emits an offset

**Files**

- Edit: `packages/core/src/ui/DateTimeField.tsx` gets a `timeZone: DisplayZone` prop, a zone-labelled format, `toValue` emitting `YYYY-MM-DDTHH:mm:ssZ`, and `toDate` reading an offset or a legacy zoneless value.
- New: `packages/core/src/ui/zoned-date-adapter.util.ts`. Delete `utc-date-adapter.util.ts`.
- New: `packages/core/src/__tests__/DateTimeField.offset.test.ts`.
- Edit: `DynamicRecordField.component.tsx` and `AdvancedFilterBuilder.component.tsx` pass the viewer zone from their containers.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`. The 3.3.2 row (`:77`) changes from "UTC" to "the zone the field shows", with the date updated.

**Steps**

1. **Write the tests first:**
   - Extend `DateTimeField.test.tsx` (≈ +8): the zone label, 14:30 in New York emitting `…T14:30:00-05:00`, a `…Z` value shown in the field's zone, a legacy zoneless value read as UTC, the spring-forward gap normalised, an emitted value round-tripping unchanged. The #1398 cases are kept with a UTC zone.
   - The offset guard (≈ 3).
   - The record-dialog and filter tests assert an offset in the submitted value.

   Run them; they fail.
2. **Implement.** Green.
3. Lint, type-check and the root build.

**Done when:** every `DateTimeField` emission carries an offset, and a New York user's 14:30 is stored as 19:30Z.

**Risk:** the DST gap. The spec's single exception gets a dedicated test. Check that MUI's `timezone` prop together with the custom `parse` doesn't double-shift typed text.

---

## Slice 7 — Org timezone: contract, API, audit, CLI

**Files**

- Edit: `packages/core/src/contracts/organization.contract.ts`. `name` and `timezone` become optional, with the IANA refine and the "Nothing to update" refine.
- Edit: `apps/api/src/services/organization-update.service.ts` takes a partial patch and returns `previous`.
- Edit: `apps/api/src/routes/organization.router.ts`. It writes one audit row per changed field, the Stripe sync stays name-only, and the `@openapi` text changes.
- Edit: `apps/api/src/config/swagger.config.ts` (the component).
- Edit: `packages/admin-cli/src/commands/org.ts` validates `--timezone` and exits 2. Update `packages/admin-cli/COMMANDS.md` to match.
- New: `release-notes/unreleased/1407-organization-time-zone.md` (`kind: feature`): "People who can edit the organization can now change its time zone in Settings → Organization. Calendars and periods follow it."

**Steps**

1. **Write the tests first:**
   - The contract (≈ 6).
   - `organization-update.service` unit (≈ 2).
   - Router integration (≈ 6): 200 with persistence and an audit row, 400 for an invalid zone, 403 without `org.write`, 404 for another org, two rows for name + timezone, no row for the same zone.
   - admin-cli (≈ 2).

   Run them; they fail.
2. **Implement.** Green.
3. Lint, type-check, the root build, and `strict-request-bodies` (core) still green.

**Done when:** `PATCH /api/organization/:id {timezone}` works end to end with an audit row, and the CLI refuses an invalid zone.

**Risk:** this touches auth and data access, which is why the security review is required for this PR.

---

## Slice 8 — Settings dialog and the org-zone Calendar

**Files**

- New: `apps/web/src/components/EditOrganizationTimezoneDialog.component.tsx`, holding `…UI` and its container. It uses core `TimeZoneField` and `sdk.organizations.update`, invalidates `[organizations.root, auditLog.root]`, and shows a success toast.
- Edit: `views/Settings.view.tsx`. The timezone row shows `<zone> (<offset>)` and a fallback note, and there is a `GatedButton` "Change" behind `org.write`.
- Edit: `CalendarTab.component.tsx` uses `useOrgTimeZone()`, shows a loading state while it's `null`, and labels "Today in <zone>". The period dialogs render their dates with `CalendarDateText`.

**Steps**

1. **Write the tests first:**
   - The dialog UI test (≈ 6).
   - Settings (≈ 3): enabled with `org.write`, disabled with the reason without it, the fallback label.
   - `CalendarTab` (≈ 2): changing the org query's timezone moves "today" without a remount.

   Run them; they fail.
2. **Implement**, following the Form & Dialog Pattern and Dialog & Form Test Checklist in `apps/web/CLAUDE.md`. Green.
3. Lint and type-check.

**Done when:** an owner changes the zone in Settings and the Calendar's "today" updates without a reload. A member without `org.write` sees it read-only.

---

## Slice 9 — The agent: turn zone, `current_time`, prompt, SQL zone

**Files**

- Edit: `packages/core/src/contracts/portal.contract.ts`. `SendMessageBodySchema`, `CreatePortalBodySchema` and `StartPortalBodySchema` gain an optional `timeZone`.
- Edit: the web portal send, create and start callers pass `useViewerTimeZone().timeZone`.
- Edit: `apps/api/src/services/portal.service.ts` threads `viewerTimeZone`. It also collapses `loadOrganizationTimezone` into the shared `resolveOrgTimezone`.
- Edit: `apps/api/src/services/tools.service.ts`. `buildAnalyticsTools` gets its options argument.
- Edit: `apps/api/src/tools/current-time.tool.ts`. It returns the `{ now, viewer, organization }` output, and its description changes.
- Edit: `apps/api/src/tools/station-context.tool.ts` uses the shared fallback.
- Edit: `apps/api/src/prompts/system.prompt.ts` (the variable part only).
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`. The commit says why the budget moved.
- Edit: `apps/api/src/services/portal-sql.service.ts`. `OpenSqlSessionOptions.timeZone` and `SET LOCAL TIME ZONE`, passed in from the `sql_query` callers.

**Steps**

1. **Write the tests first:**
   - The portal contract (≈ 4).
   - The web send carrying `timeZone` (≈ 1).
   - `current-time.tool` (≈ 4): the viewer zone, no zone giving `source: "organization"`, an invalid org zone giving `fallback`, periods following the org date across midnight with a Tokyo viewer and a New York org.
   - `system.prompt` (≈ 3): both zones in the variable part, none in the stable part, within budget.
   - Portal send integration (≈ 2).
   - `portal-sql.service` integration (≈ 2): `current_setting('TimeZone')` and `now()::date` follow the org zone.
   - `coercion.util` (≈ 2).

   Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** a turn sent from a browser in `Asia/Tokyo`, for an org in `America/New_York`, gets `current_time` with both blocks. The prompt names both zones, and `sql_query` runs in New York time.

**Risk:** the prefix budget, and agent wording drift. Behaviour stays deterministic through the tool output, not through prose (`feedback_agent_behavior_prompt_config_no_token_tests`).

---

## Slice 10 — Marketing site legal dates

**Files**

- Edit: `apps/site/src/pages/privacy.astro`, `terms.astro`, `security.astro`. Each derives its label from `EFFECTIVE_DATE_ISO` via `formatCalendarDate`, and `EFFECTIVE_DATE_LABEL` is dropped.

**Steps**

1. **Write the test first:** a site page test asserting `12 Dec 2026` and `<time datetime="2026-12-12">` (≈ 1). Run; it fails.
2. **Implement.** Green.
3. The site's build and lint.

---

## Slice 11 — The guard and the remaining docs

**Files**

- New: `apps/web/src/__tests__/date-format.guard.test.ts` and `packages/core/src/__tests__/date-format.guard.test.ts`. Both use `blankLiterals` and the spec's banned patterns, with an `ALLOWED` list that gives a reason for each entry, and must-catch / must-ignore cases.
- Edit: `packages/core/src/content/glossary.util.ts`. Add a new "Time zone" entry, and update "Canonical format": it governs parsing, not display.
- Edit: `packages/core/src/content/faq.util.ts`. Add "Which time zone are times shown in?". The send-limit line keeps "midnight UTC".
- Edit: `packages/core/src/content/troubleshooting.util.ts`. Add "A time looks wrong". The cause is a viewer-zone vs org-zone surface, or the org zone being unset. The fix is the zone label, and changing the org zone needs `org.write`.
- Edit: `help-search.util.ts` aliases ("timezone", "wrong time", "UTC").
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`. Add the focusable time tooltip to the 1.3.1 / 2.1.1 rows' methods.

**Steps**

1. **Write the tests first:**
   - The guard suites, which must pass on the swept tree. Their must-catch cases fail before the patterns exist.
   - The `help-findability.test.ts` phrasing cases for the new entries.
   - `glossary-routes.util` if the new term gets a route.

   Run; they fail.
2. **Implement** the guard and the content. Green.
3. Lint, type-check and the root build. Run `npm run lint:release-notes` once on the branch.

**Done when:** adding `new Date().toLocaleDateString()` to any web or core file fails `npm run test:unit`.

**Risk:** guard false positives on number `…Time` variables. Fix by renaming, or add an allowlist entry with a reason.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | Core formatter + time-zone utils; API uses core validator; release note | utils suites |
| 2 | `DateTimeText`, `CalendarDateText`, `TimeZoneField`; web zone hooks | UI + hook suites, axe |
| 3 | `Formatter`, record surfaces, agent table cells | format + record + DataTableBlock tests |
| 4 | Absolute-time surfaces | touched component tests |
| 5 | Relative surfaces; retire `relativeTime`/`formatAgo` | no references left |
| 6 | `DateTimeField` zone + offset; ACR 3.3.2 | field + offset guard |
| 7 | Org PATCH `timezone`, audit, OpenAPI, CLI; feature note | contract + router integration |
| 8 | Settings dialog; org-zone Calendar | dialog + Settings + Calendar tests |
| 9 | Agent turn zone, `current_time`, prompt, SQL zone | tool + prompt + SQL integration |
| 10 | Site legal dates | site page test |
| 11 | Date-format guard; glossary/FAQ/troubleshooting/ACR | guard green on swept tree |

## Cross-slice notes

- **Core changes ripple.** Run the root build after slices 1, 2, 3, 5 and 6. Rebuild core's dist before any local walk, since the dev servers run stale core.
- **Component File Policy.** Every new or edited display component stays pure (`…UI`, `zone` as a prop). Only containers call `useViewerTimeZone` / `useOrgTimeZone`, so UI tests and stories need no providers.
- **Partial module mocks.** Web tests that partially mock `format.util` or `api.util` can break when a new export appears. Fix those mocks in the slice that adds the export.
- **Release notes.** There are two files: `1407-date-time-display-rule.md` (slice 1, `update`) and `1407-organization-time-zone.md` (slice 7, `feature`). The `sql_query` zone change is covered by the "periods follow your organization's time zone" wording. If you want it stated explicitly, add it to the slice-9 commit.
- **Doc-sync surfaces.**
  - ACR: slices 6 and 11.
  - admin-cli `COMMANDS.md`: slice 7.
  - glossary, FAQ, troubleshooting and help aliases: slice 11.
  - `current_time` description and system prompt: slice 9. `builtin-toolpacks.ts` needs no mirror change, because both are system tools.
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md`: no change, as there is no new egress.
- **Guard last.** Slice 11's sweep test is the proof that slices 3–5 missed nothing. If it finds a straggler, fix it in that slice's commit.

## Next step

Implementation starts on this branch once the plan is confirmed: slice 1 first, tests first, one commit per slice.
