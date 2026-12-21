# Date and time display rule — Discovery

**Issue:** [EnterpriseBT/portal-ai#1407](https://github.com/EnterpriseBT/portal-ai/issues/1407)

**Why this exists.** Dates and times are shown and entered several ways at once, and almost nothing says which zone a time is in. About 33 non-test files in web and core format dates themselves, using four different rules: the browser zone with no label (`toLocaleString`), UTC with no label (`Formatter`, `DateFactory("UTC")`), the org zone (`orgToday`), and relative "ago" text from two different helpers that word it differently. `DateTimeField` (#1398) shows and takes UTC. The API reads a value with no zone as UTC, so a user in New York who types 14:30 saves 14:30 UTC, and the record table then shows it back as an unlabelled `14:30:00`. Every org has a required `timezone`, but it is "UTC" for every org ever provisioned, it can't be edited in the product, and only the agent and period sets read it.

This is the ticket that sets **one rule for which zone a time is in, one format, one formatter every display goes through, and a guard that keeps it that way**.

## The current shape

### Display (web, core)

| Surface | Code path | Zone today | Format today |
|---|---|---|---|
| Record table / detail / metadata | `apps/web/src/components/EntityRecordDataTable.component.tsx:135`, `EntityRecordFieldValue.component.tsx:63`, `EntityRecordMetadata.component.tsx:23` → `Formatter` (`apps/web/src/utils/format.util.ts:4`, `new DateFactory("UTC")`) | UTC, unlabelled | column `canonicalFormat` or `yyyy-MM-dd HH:mm:ss` |
| Jobs, entity groups | `Job.component.tsx:27`, `views/JobDetail.view.tsx:35`, `views/EntityGroups.view.tsx:57` | UTC, unlabelled | `MM/dd/yyyy hh:mm:ss a`, `MM/dd/yyyy` |
| Audit, usage ledger, members, invitations, settings, connectors, toolpacks, health | `AuditLogActivity.component.tsx:43`, `UsageLedgerDialog.component.tsx:47`, `MemberList.component.tsx:201`, `views/Settings.view.tsx:405`, `views/ConnectorInstance.view.tsx:533`, `views/Toolpacks.view.tsx:52`, `HealthCheck.component.tsx:39`, … | browser, unlabelled | `toLocaleString()` / `toLocaleDateString()` (locale-dependent) |
| Portal message timestamp | `MessageTimestamp.component.tsx:18-46` | browser | "Jul 8, 2:34 PM"; zone only in tooltip (`timeStyle: long`) |
| Relative "ago" | `DateFactory.relativeTime` (`packages/core/src/utils/date.factory.ts:160`, ~9 callers incl. `packages/core/src/ui/WidgetFreshnessBar.tsx:110`) vs `formatAgo` (`apps/web/src/utils/relative-time.util.ts:7`) | n/a | "5m ago" vs "5 min ago" |
| Agent table blocks | `packages/core/src/ui/DataTableBlock.tsx:393` | whatever the server serialized | raw `String(value)` |
| Release notes | `VersionHistory.component.tsx:37-45` | pinned UTC (a calendar date) | `dateStyle: "long"` |
| Period sets "today" | `apps/web/src/utils/period-set-display.util.ts:244` `orgToday`, sole caller `CalendarTab.component.tsx:264` | org, UTC fallback | `en-CA` `YYYY-MM-DD` |
| Marketing site legal dates | `apps/site/src/pages/privacy.astro:16`, `terms.astro:9`, `security.astro:23` | none (hand-written constants) | "December 12, 2026" |

`DateFactory` (`packages/core/src/utils/date.factory.ts:37`) is the only helper that takes a zone. It does date arithmetic and has no named display formats or zone labels, and every web caller passes `"UTC"`. Nothing in React wraps date formatting. Native date inputs are already banned by `apps/web/src/__tests__/native-date-input.guard.test.ts` and its core twin, which are the precedent for the new guard (`guard-source.util.ts` gives `sourceFiles` and `blankLiterals`).

### Entry

`DateTimeField` (`packages/core/src/ui/DateTimeField.tsx:121`) runs the MUI picker with `timezone="UTC"` and a custom `AdapterDayjsUtc` (`packages/core/src/ui/utc-date-adapter.util.ts`). It shows `DD MMM YYYY HH:mm [UTC]` and emits a **zoneless** `YYYY-MM-DDTHH:mm`. It is used in `DynamicRecordField.component.tsx:190,207` (create/edit/bulk-edit record dialogs) and `AdvancedFilterBuilder.component.tsx:491`. `DateField` (`packages/core/src/ui/DateField.tsx`) emits a zoneless calendar date `YYYY-MM-DD`, which is correct. The API's `parseDate` (`apps/api/src/utils/coercion.util.ts:157-188`) reads a zoneless value as UTC. Stored datetimes are `timestamptz`, and `coerceDatetime` (`:203-215`) serializes them back as UTC with an offset.

### Org timezone

- **Model and storage.** `timezone: z.string()` (`packages/core/src/models/organization.model.ts:14`) is stored in `text("timezone").notNull()` (`apps/api/src/db/schema/organizations.table.ts:23`). Every org is provisioned as `"UTC"` (`apps/api/src/services/application.service.ts:844-856`, `apps/api/src/utils/system.util.ts:24`).
- **Editing.** The only way to edit it is the operator CLI, `portalai org update --timezone` (`packages/admin-cli/src/commands/org.ts:65`), which does not validate the value. That is how an unrecognised zone can get in.
- **Update contract.** `OrganizationUpdateRequestSchema` (`packages/core/src/contracts/organization.contract.ts:105`) is `{ name }.strict()`, so a `timezone` is a 400 today. `PATCH /api/organization/:id` (`apps/api/src/routes/organization.router.ts:197-260`) checks `org.write`, writes through `OrganizationUpdateService.apply` with a row lock, and audits `org.update`.
- **Settings UI.** Settings shows the timezone read-only (`views/Settings.view.tsx:401`). Rename is the pattern to copy: a `GatedButton`, `decideActionGate({ allowed: can("org.write") })` at `:160`, `RenameOrganizationDialogUI`, and invalidating `organizations.root` + `auditLog.root`.
- **How the web reads it.** There is no org context. Components call `sdk.organizations.current()` (`apps/web/src/api/organizations.api.ts:23`).
- **Validation and fallback.** IANA validation already exists as `isValidIanaTimezone` (`apps/api/src/utils/timezone.util.ts:1`). The invalid-zone-to-UTC fallback is copied three times on the API (`apps/api/src/tools/current-time.tool.ts:20-37`, `station-context.tool.ts:263`, `apps/api/src/services/portal.service.ts:2096`).

### Agent

`current_time` (`apps/api/src/tools/current-time.tool.ts:39-70`) returns `{ now, timezone, localTime, periods }`, all in the org zone. The system prompt's "Current time" section (`apps/api/src/prompts/system.prompt.ts:1151`) tells the agent to resolve relative expressions in the org zone and to write datetimes with the org's offset. The agent has no idea what the viewer's zone is. `current_time` and `period_lookup` are always-available system tools (`packages/core/src/registries/tool-capabilities.ts:26-47`) **with no `builtin-toolpacks` mirror**, so the mirror deliverable is vacuous unless a pack tool changes. `sql_query` allows `now()`, `date_trunc` and `AT TIME ZONE` (`apps/api/src/services/portal-sql-parse.util.ts:70-80`), but no session `TimeZone` is set, so `now()::date` is a UTC date.

## Research: how comparable platforms do it

| Platform | Default display zone | Shared zone used for | Zone shown how |
|---|---|---|---|
| Salesforce | user profile zone | fiscal periods (org-wide calendar) | setting |
| HubSpot | computer zone for timelines | **account zone** for analytics, scheduled sends | setting |
| Looker | query zone (viewer or fixed) | relative periods resolve in the query zone; saved query keeps its zone | per-query zone dropdown |
| Tableau Cloud | not converted | **site zone** for `TODAY()`/`NOW()` | captions; exports drift a day |
| Metabase, Sigma | one instance/account zone | everything | setting |
| Jira | user profile zone, admin default | default for unset users | setting |
| Airtable | each collaborator's local zone | per-field toggle "same time zone for all collaborators" | field option |
| Linear | local | **team zone** sets cycle start | setting |

Sources: Salesforce help 000198681 and the SOQL date-formats reference, HubSpot "change your language and region settings", Looker "using time zone settings", Tableau "tz_for_extracts", Metabase "timezones", Sigma "account time zone", Airtable "timezones and locales", Linear "use cycles". Salesforce's `TODAY` zone and the Power BI and monday.com behaviour are **unverified** (forum posts only).

Takeaways:

- **Business periods anchor to one shared zone almost everywhere** (account, site, team or fiscal calendar), while **record timestamps follow the viewer**. That is the issue's rule.
- Few products put the zone next to the time. The failure stories in their docs come from hidden zones: HubSpot timelines disagree with analytics, and Tableau exports land a day off. Always labelling the zone is stricter than the norm, and worth it.
- Typed values, where it's documented, are read in the zone that surface shows (Sigma, Looker filters).

## The design space

### Decision 1 — Which zone each surface uses

- **A. Viewer zone by default, org zone on named surfaces.** This is the issue's rule and the CRM/Linear pattern.
- **B. Org zone everywhere.** The Metabase/Sigma pattern: one zone, no surprise between teammates. But a New York user's "updated 14:30" would show London time.
- **C. Viewer zone everywhere,** with the org zone only inside the period maths. This leaves "today" on the Calendar tab and in the agent disagreeing between two viewers.

| | A | B | C |
|---|---|---|---|
| Matches the issue's acceptance criteria | yes | no (the viewer default is required) | no (org surfaces required) |
| Cross-viewer agreement on periods | yes | yes | no |
| Personal timestamps read naturally | yes | no | yes |

**Lean: A**, with three classes, each stated in the formatter's API rather than chosen by each call site:

1. **Instant, viewer zone.** The default for every timestamp: records, jobs, audit, members, messages, connectors.
2. **Instant, org zone.** Period sets and their "today", the Calendar tab, and the agent's period answers.
3. **Calendar date.** No zone at all: record `date` values, period boundaries, release dates, legal effective dates.

### Decision 2 — Calendar dates versus instants

A record `date` value, a period boundary or a release date is a calendar day, not a moment. Converting one through a zone is the "day early" bug class (#1217, and VersionHistory's UTC pin works around it).

**Lean: a calendar date is formatted as written, with no conversion and no zone label.** Only instants are converted and labelled. A date *derived from* an instant (a member's "joined" date) is an instant shown at date precision: it uses the surface's zone, and the full time and zone are one hover or focus away.

### Decision 3 — The format

- **A. `dd MMM yyyy` and 24-hour `HH:mm`.** These match #1398's pickers, and the month spelled out reads the same in every locale.
- **B. ISO, `yyyy-MM-dd HH:mm:ss`.** This is what record tables show today. It is unambiguous, but it is machine text in a people-facing UI.
- **C. Intl locale styles.** Ruled out by the issue (out of scope: locale-dependent formats).

**Lean: A.** Dates read "21 Dec 2026", times "14:30", together "21 Dec 2026, 14:30 EST". Seconds appear only in the hover or focus detail, and only where they matter, such as job timing. There is one relative wording, "5m ago" (`formatAgo` is folded into it), and the absolute time and zone are always one hover or focus away.

### Decision 4 — How the zone is shown

- **A. A short zone label inline after every absolute time** (Intl `timeZoneName: "short"`, e.g. `EST`, `GMT+5:30`).
- **B. Hover only.**
- **C. Inline for standalone values, in the column header for tables, and hover or focus for relative text.**

Option A is noisy in 200-row tables. Option B fails "visible" for keyboard and touch users unless the trigger is focusable.

**Lean: C.** The hover or focus detail uses a focusable tooltip, never `title=`, so that keyboard users can reach it (the ACR row for 1.3.1 / 2.1.1 applies). When the org zone fell back because of an invalid value, the label reads `UTC` explicitly, never a silent local time.

### Decision 5 — Where the formatter lives and how components get the zone

- **A. Extend `DateFactory`.** It mixes arithmetic with display.
- **B. A new pure core module plus a core display component.** The module is `packages/core/src/utils/date-display.util.ts`, with `formatInstant(value, zone, precision)`, `formatCalendarDate`, `formatRelative` and `zoneLabel`. The component is a pure `<DateTimeText>` that takes `zone` as a prop. The web resolves the zone through two hooks, `useViewerTimeZone()` and `useOrgTimeZone()`, the latter over `sdk.organizations.current()`.
- **C. B plus a new org React context.**

**Lean: B.** Core can't fetch the org, so the zone arrives as a prop, which fits the Component File Policy: the UI is pure, the wiring sits in web. A React Query hook already re-renders on invalidation, which meets "changes without a reload" without a provider (C).

`Intl.DateTimeFormat` instances are memoised per zone and precision, so a large table doesn't build one per cell. `Formatter.date`/`datetime` delegate to the new module, and `DateFactory` keeps only arithmetic.

### Decision 6 — Entry

`DateTimeField` takes a `timeZone` prop in place of the hard-coded UTC adapter. It moves to dayjs's `utc`+`timezone` plugins, which MUI supports natively. It shows the zone label as fixed text (the same pattern #1398 uses for "UTC") and **emits ISO 8601 with an explicit offset** (`2026-12-21T14:30:00-05:00`). Record dialogs pass the viewer zone. A filter passes the zone of the surface it filters.

The API keeps reading a zoneless value as UTC for CSV imports and agent writes, since API shapes are out of scope. The web never relies on that. A test pins that every `DateTimeField` emission carries an offset.

**Lean: as stated.** The alternative, the API rejecting zoneless values, breaks imports, which the issue rules out.

### Decision 7 — Editing the org timezone

- **Contract.** `OrganizationUpdateRequestSchema` becomes `{ name?, timezone? }` with at least one field, still `.strict()`. `timezone` is refined by a core `isValidIanaTimeZone`, moved out of the API util so that web, API and admin-cli share it.
- **Service and audit.** The service writes under the existing row lock. The audit row records `field: "timezone"` with the old and new value.
- **UI.** Settings gets a gated "Change" action and a new `EditOrganizationTimezoneDialog`, which follows the rename dialog pattern. The dialog uses a core `TimeZoneField`: an Autocomplete over `Intl.supportedValuesOf("timeZone")` plus `UTC`, each labelled with its current offset. A member without `org.write` sees the read-only value and the gate's reason.
- **CLI.** admin-cli `org update --timezone` validates with the same helper. Exit 2 is a usage error.

**Lean: as stated.** A combined "Edit organization" dialog was considered. Two single-field dialogs match the existing rename pattern and its tests, and keep each audit row to one field.

### Decision 8 — The agent

- **A. Org zone only, as today.** This conflicts with the rule for "what time is it".
- **B. Each portal turn carries the viewer's browser zone.**
  - `current_time` returns `viewer: { timeZone, localTime }` and `organization: { timeZone, localTime, periods, fallback }`.
  - The prompt says: state times in the viewer zone and name it; resolve business periods and "today" for period questions in the org zone; write a user-given time ("tomorrow 9am") with the viewer zone's offset; always name the zone used.
- **C. The agent asks which zone.** That is friction on every time question.

**Lean: B.** It follows CLAUDE.md's "make the tool's output unambiguous": the agent echoes a labelled field instead of reasoning about zones. A turn with no viewer zone (a non-interactive run) falls back to the org zone and says so.

`sql_query` runs with `SET LOCAL TIME ZONE` set to the org zone, so `now()::date` and `date_trunc` follow business periods, as they do for the period functions. Agent table cells with a datetime column type go through `formatInstant` in the viewer zone.

### Decision 9 — The guard

- **A. A source-scanning guard test** in web and core, on the `native-date-input.guard` precedent.
  - It bans `toLocaleDateString`, `toLocaleTimeString`, `Intl.DateTimeFormat`, `Intl.RelativeTimeFormat`, date-fns `format` imports and `.toISOString().slice(` outside the display module.
  - It also bans `.toLocaleString(` on a `new Date(…)` receiver or an identifier ending in `At`, `Date` or `Time`.
  - It uses `blankLiterals`, an explicit allowlist (the display module, the period maths in `packages/core/src/utils/period-set.util.ts`, `orgToday`) and `it.each` must-catch / must-ignore cases.
- **B. A typed ESLint rule** keyed on a `Date` receiver. It is precise, but needs type-aware linting.
- **C. Ban all `toLocaleString`.** This forces every number call through `Formatter.number` too, which is scope creep.

**Lean: A.** It is the repo's established pattern. The heuristic covers today's 33 files, and the allowlist names each exception.

## Tradeoff comparison

| | D1 A | D2 cal-date | D3 A | D4 C | D5 B | D6 | D7 | D8 B | D9 A |
|---|---|---|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Contract change | — | — | — | — | — | web→API value shape | org PATCH | portal turn + `current_time` | — |

## Recommendation

1. Three time classes: instant in the viewer zone (the default), instant in the org zone (period sets, "today", Calendar, agent period answers), and calendar date (no zone).
2. One format: `dd MMM yyyy`, `HH:mm` (24-hour), joined as `21 Dec 2026, 14:30 EST`, and one relative wording, `5m ago`.
3. Every absolute instant shows its zone. Standalone values show it inline, table columns in the header, and relative text in a focusable hover/focus tooltip. A fallback zone is labelled `UTC`.
4. A core `date-display.util.ts` and a pure `<DateTimeText>` replace every ad hoc formatter. The web's `useViewerTimeZone()` / `useOrgTimeZone()` supply the zone, and `Formatter` delegates to the core module.
5. `DateTimeField` takes `timeZone`, labels it, and emits ISO 8601 with an explicit offset. Record dialogs use the viewer zone.
6. The org PATCH accepts a `timezone` validated by a shared core `isValidIanaTimeZone`. Settings gains an `org.write`-gated `EditOrganizationTimezoneDialog` with a core `TimeZoneField`. admin-cli validates the same way.
7. Portal turns carry the viewer zone. `current_time` returns labelled viewer and organization blocks, the system prompt is rewritten to match, and `sql_query` runs in the org zone.
8. The marketing site derives its legal-date labels from the ISO constants through `formatCalendarDate`.
9. A guard test in web and core fails CI on date formatting outside the display module.
10. Docs: a glossary entry "Time zone", FAQ "Which time zone are times shown in?", troubleshooting "A time looks wrong", the ACR 3.3.2 row (`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md:77`), and a release note.

## Open questions

1. **Does a column's `canonicalFormat` still govern display?** Today `Formatter` shows record dates in it, which conflicts with "one format app-wide". Lean: `canonicalFormat` keeps governing parsing and agent writes, and display uses the app format. The glossary entry for "Canonical format" is updated to say so.
2. **DST-gap entry** (02:30 on a spring-forward day doesn't exist). Lean: dayjs normalises it to the next valid instant and the field shows the normalised time back (03:30). This is the one stated exception to "reads back unchanged", and it gets a spec test.
3. **Should a viewer be able to switch an org-zone surface to their own zone** (Looker's per-query dropdown)? Lean: no. Period surfaces stay pinned to the org zone, and the per-user setting stays out of scope as the issue says.
4. **Does any scheduler read the org timezone** (sync cadence, digests), so that a timezone edit shifts a running schedule? The survey found none; the callers are agent tools, the prompt and period sets. Lean: the spec confirms none, and the edit needs no job lock.
5. **The usage send-limit "resets at midnight UTC"** (`packages/core/src/content/faq.util.ts:80`): org zone or UTC? Lean: it stays a fixed UTC schedule. That is a billing contract, not a business period, and it is labelled `UTC` wherever shown.
6. **Agent tables without column types.** If a tool result carries no type, `DataTableBlock` can't tell an ISO string from text. Lean: format only cells whose column type is `datetime`/`date`, and leave untyped cells as returned.

## Enterprise-scale considerations

- **Concurrency & correctness.** A timezone edit goes through the existing row lock in `OrganizationUpdateService`; last write wins, which is right for a single setting. Lean: no new locking.
- **Accuracy & auditability.** Every timezone change writes an `org.update` audit row with old and new values. Stored instants never change. Lean: as stated.
- **Failure modes.** An invalid stored zone, or one the browser's Intl doesn't support, falls back to UTC and is labelled `UTC`, failing visibly, never silently local. The three duplicated API fallbacks are collapsed into one helper. Lean: as stated.
- **Scale & unbounded growth.** Formatter instances are memoised per zone and precision, so a large table costs one formatter, not one per row. Lean: as stated. Zone list size is fixed (about 420).
- **Multi-tenancy.** The org zone comes from the current org's query, so switching orgs switches the zone through the existing query keys. Lean: no cross-org leakage path.
- **Contract stability.** Zone resolution goes through `useViewerTimeZone()`, so a later per-user setting plugs in as "profile zone ?? browser zone" without touching call sites. Lean: as stated.
- **Data lifecycle.** Period boundaries are calendar dates, so a timezone change shifts only "today", never a period's definition. Lean: as stated.

## What this doesn't decide

- **Export and API value formats.** They stay ISO 8601 in UTC, as the issue says.
- **A per-user timezone setting.** Out of scope per the issue; the hook seam above leaves room for it.
- **Per-column pinned zones (Airtable's toggle) for wall-clock fields.** No design partner has asked, and it adds a field-level setting. File it if one does.
- **Prompting for a timezone at signup or provisioning.** Orgs still start at `UTC`, now visibly labelled and editable; asking during onboarding is a separate onboarding change.

## Next step

`docs/DATE_TIME_DISPLAY_RULE.spec.md` pins the three time classes, the formatter API, the org PATCH and `current_time` contracts, and the acceptance tests. `docs/DATE_TIME_DISPLAY_RULE.plan.md` slices the work:

1. The core display module, `<DateTimeText>` and the zone hooks.
2. Migrate the display surfaces in batches.
3. `DateTimeField` zone and offset emission.
4. Org timezone editing: contract, API, CLI, Settings.
5. The agent: turn zone, `current_time`, prompt, `sql_query` zone.
6. The site.
7. The guard, which lands last so it goes green once the sweep is complete.
8. Docs and the release note.
