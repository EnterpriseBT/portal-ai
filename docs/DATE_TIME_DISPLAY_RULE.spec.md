# Date and time display rule — Spec

**Issue:** [EnterpriseBT/portal-ai#1407](https://github.com/EnterpriseBT/portal-ai/issues/1407) · **Discovery:** `docs/DATE_TIME_DISPLAY_RULE.discovery.md`

This spec pins the contract for one rule on dates and times across web, core, the API's agent path and the marketing site. It covers:

- three time classes;
- one format;
- one core formatter and display component, with two web zone hooks;
- `DateTimeField` taking a zone and emitting an explicit offset;
- an editable org timezone (contract, service, audit, admin-cli, Settings);
- the agent's viewer and org zones;
- a source guard.

## Key decisions (flag for review)

Discovery D1–D9 and Q1–Q6 are ratified here, with the leans confirmed:

1. **Three classes** (D1, D2).
   - `viewer` instant: the default.
   - `org` instant: period sets and "today", the Calendar tab, and the agent's period answers.
   - Calendar date: never converted, never zone-labelled.
   - A date derived from an instant (for example "joined") is an instant at `date` precision.
2. **One format** (D3): `21 Dec 2026`, `14:30` (24-hour), joined as `21 Dec 2026, 14:30 EST`. Seconds appear only at `second` precision, used in hover detail and job timing. There is one relative wording, `5m ago`; `formatAgo`'s "5 min ago" is retired.
3. **How the zone is shown** (D4).
   - A standalone value shows the zone inline.
   - A table column carries it in the header by the zone's IANA name (`Updated (America/New_York)`, or `UTC`), since a column's rows can span both sides of daylight saving; cells omit it, and each cell's tooltip gives its own EST or EDT. (Changed at code review: an abbreviation header misread summer rows in winter.)
   - Relative text reveals the absolute time and zone in a focusable tooltip.
   - The org-zone fallback is labelled `UTC`.
4. **Placement** (D5). The pure functions and a pure `<DateTimeText>` live in core. The web resolves the zone through `useViewerTimeZone()` / `useOrgTimeZone()`, with no new React context. `Formatter.date`/`datetime` delegate to core, and `DateFactory` keeps arithmetic only.
5. **Entry** (D6). `DateTimeField` takes `timeZone`, shows its label, and emits ISO 8601 **with an offset**. The API's "zoneless means UTC" reading is unchanged (imports, agent writes), and the web never relies on it.
6. **Org timezone** (D7). The PATCH accepts `timezone`, validated by a shared core `isValidIanaTimeZone`. It writes under the existing row lock, audits old and new, and is gated on `org.write`. admin-cli validates the same way.
7. **Agent** (D8).
   - A turn carries the viewer's browser zone.
   - `current_time` returns labelled `viewer` and `organization` blocks.
   - The prompt routes periods and business "today" to the org zone and everything else to the viewer zone, and the agent always names the zone.
   - A turn without a viewer zone uses the org zone.
   - `sql_query` runs with `SET LOCAL TIME ZONE` set to the org zone.
8. **Display format over a column's `canonicalFormat`** (Q1). `canonicalFormat` still governs parsing and agent writes, but no longer display.
9. **DST gap** (Q2). A nonexistent local time normalises forward and reads back normalised. This is the one stated exception to "reads back unchanged".
10. **Settled leans** (Q3–Q5).
    - No per-surface zone switcher (Q3).
    - No scheduler reads the org zone, so an edit needs no job lock (Q4).
    - The send-limit reset stays a labelled UTC schedule (Q5).
11. **Agent table cells** (Q6). `DataTableBlock` columns carry no type (`columns: string[]`, `packages/core/src/ui/DataTableBlock.tsx:109`). A cell whose whole value is an ISO 8601 instant **with an offset** renders through `formatInstant` in the viewer zone, and its column header gains the zone. Any other cell renders as returned.

## Scope

### In scope

1. A core display module `packages/core/src/utils/date-display.util.ts` and a pure `<DateTimeText>` (`packages/core/src/ui/DateTimeText.tsx`).
2. A core `isValidIanaTimeZone` and `timeZoneOptions()`. The API's `isValidIanaTimezone` is deleted and its callers import the core one.
3. The web zone hooks `apps/web/src/utils/time-zone.util.ts`.
4. Migrating every display surface in the discovery inventory (about 33 files) and `MessageTimestamp`.
5. `DateTimeField` `timeZone` prop + offset emission. A dayjs `utc`+`timezone` adapter replaces `AdapterDayjsUtc`.
6. The org PATCH `timezone`, `OrganizationUpdateService`, the audit row, admin-cli validation, and the Settings dialog + core `TimeZoneField`.
7. The portal turn's `timeZone`, the `current_time` output, the system prompt section, and the `sql_query` session zone.
8. Site legal dates through `formatCalendarDate`.
9. Guards: date formatting (web, core) and `DateTimeField` offset emission.
10. Docs: glossary, FAQ, troubleshooting, the `canonicalFormat` glossary text, ACR rows, a release note, and the agent prefix budget.

### Out of scope

- Export and API response value shapes.
- A per-user timezone setting.
- Per-column pinned zones.
- Locale-dependent formats.
- Asking for a timezone at signup or provisioning.
- Rejecting zoneless datetimes at the API.

## Surface

### Core: `packages/core/src/utils/date-display.util.ts` (new)

```ts
/** A zone a surface shows instants in. `fallback` = the org zone was unset/unrecognised. */
export interface DisplayZone { timeZone: string; fallback: boolean }

export type InstantPrecision = "date" | "minute" | "second";

/** A Date, epoch ms or an ISO 8601 string WITH an offset. */
export type InstantInput = Date | number | string;

/** "21 Dec 2026" / "21 Dec 2026, 14:30" / "21 Dec 2026, 14:30:05"; zone NOT appended. "" for an unparseable input. */
export function formatInstant(value: InstantInput, zone: DisplayZone, precision?: InstantPrecision /* "minute" */): string;

/** formatInstant + " " + zoneLabel, e.g. "21 Dec 2026, 14:30 EST". */
export function formatInstantWithZone(value: InstantInput, zone: DisplayZone, precision?: InstantPrecision): string;

/** Intl short zone name at that instant ("EST", "GMT+5:30"); "UTC" for UTC or a fallback zone. */
export function zoneLabel(zone: DisplayZone, at?: InstantInput): string;

/** A calendar date `YYYY-MM-DD` (or a longer ISO string's date part) as "21 Dec 2026", no conversion. */
export function formatCalendarDate(value: string): string;

/** "just now" | "5m ago" | "3h ago" | "2d ago"; future clamps to "just now". Replaces DateFactory.relativeTime + formatAgo. */
export function formatRelative(value: InstantInput, nowMs?: number): string;

/** Resolve a stored org zone: valid → {timeZone, fallback:false}; else {timeZone:"UTC", fallback:true}. */
export function resolveDisplayZone(timeZone: string | null | undefined): DisplayZone;

/** True when `value` is an ISO 8601 date-time string carrying Z or ±hh:mm. */
export function isOffsetInstantString(value: unknown): value is string;
```

- **Format output.** Month names are the fixed English abbreviations (`Jan`…`Dec`) and times use a 24-hour `HH:mm`, so the output is the same in every locale.
- **Implementation.** It builds on `Intl.DateTimeFormat` with `timeZone`, memoising one formatter per `(timeZone, precision)` in a module `Map`.
- **No locale paths.** It is the only module allowed `Intl.DateTimeFormat`, `toLocale{Date,Time}String` or date-fns `format` (see Guard).
- **Retired helpers.** `DateFactory.relativeTime` is deleted and its callers use `formatRelative`. `apps/web/src/utils/relative-time.util.ts`'s `formatAgo` is deleted, while `isPast` / `isOlderThan` stay.

### Core: `packages/core/src/utils/time-zone.util.ts` (new)

```ts
export function isValidIanaTimeZone(tz: string): boolean;          // Intl try/catch; "" → false (moved from apps/api/src/utils/timezone.util.ts:1)
export function timeZoneOptions(): readonly string[];               // ["UTC", ...Intl.supportedValuesOf("timeZone")], deduped, sorted after UTC
export function timeZoneOffsetLabel(tz: string, at?: Date): string; // "GMT-05:00"
```

`apps/api/src/utils/timezone.util.ts` keeps `formatIsoWithOffset` and drops `isValidIanaTimezone`. Its callers import from `@portalai/core/utils`. The three API fallbacks collapse into one `resolveOrgTimezone`:

- `current-time.tool.ts:20` — kept, now returning `{ timeZone, fallback }`;
- `station-context.tool.ts:263`;
- `portal.service.ts:2096`.

### Core: `<DateTimeText>` (`packages/core/src/ui/DateTimeText.tsx`, new, pure UI)

```ts
export interface DateTimeTextUIProps {
  value: InstantInput;
  zone: DisplayZone;
  precision?: InstantPrecision;        // default "minute"
  /** "absolute" (default): text + inline zone; "relative": formatRelative text, absolute+zone in tooltip; "absolute-bare": no inline zone (table cell under a zoned header). */
  variant?: "absolute" | "relative" | "absolute-bare";
  nowMs?: number;                      // tests
}
export const DateTimeTextUI: React.FC<DateTimeTextUIProps>;
```

- **Markup.** It renders `<time dateTime={ISO with offset}>`.
- **Tooltip.** The `relative` and `absolute-bare` variants wrap the text in a `Tooltip` showing `formatInstantWithZone(value, zone, "second")`, on an element with `tabIndex={0}`, so focus opens it.
- **Accessibility.** Its test calls `expectNoAxeViolations`.

A `<CalendarDateText value>` is a second pure component file (`CalendarDateText.tsx`) rendering `<time dateTime="YYYY-MM-DD">` and `formatCalendarDate`.

### Web: `apps/web/src/utils/time-zone.util.ts` (new)

```ts
/** The browser's zone (Intl.DateTimeFormat().resolvedOptions().timeZone), resolveDisplayZone'd. */
export function useViewerTimeZone(): DisplayZone;
/** sdk.organizations.current()'s timezone, resolveDisplayZone'd; while loading → the viewer zone is NOT substituted: returns null. */
export function useOrgTimeZone(): DisplayZone | null;
```

A consumer of `useOrgTimeZone` renders its loading state while the hook returns `null`, so an org-zone surface never flashes the viewer zone.

Changing the timezone invalidates `organizations.root` (`apps/web/src/api/keys.ts:40`), which re-renders every org-zone surface without a reload.

`orgToday(timezone, now)` (`period-set-display.util.ts:244`) keeps its signature. Its caller `CalendarTab.component.tsx:264` passes `useOrgTimeZone()`.

### Web: `Formatter` (`apps/web/src/utils/format.util.ts`)

- **`date` and `datetime` signatures.** `Formatter.date(value)` → `formatCalendarDate`. `Formatter.datetime(value, zone: DisplayZone)` → `formatInstant(…, "minute")`.
- **Removed.** The module-level `new DateFactory("UTC")` (`:4`) and the `format` option are removed. `Formatter.format(value, type, opts)` takes `opts.zone` for `datetime` and ignores `canonicalFormat` for `date` and `datetime`.
- **Tables.** `EntityRecordDataTable` passes the viewer zone and appends `(zoneLabel)` to each `datetime` column header.

### Display surfaces (migration map)

| Surface (discovery inventory) | Class | Precision | Rendering |
|---|---|---|---|
| Record table / detail / metadata `datetime` | viewer | minute | table: zoned header + `absolute-bare`; detail/metadata: `absolute` |
| Record `date` values, period boundaries, release notes, legal dates | calendar | — | `CalendarDateText` |
| Jobs list | viewer | minute | `relative` |
| Job detail started/finished | viewer | second | `absolute` |
| Audit, usage ledger "When" | viewer | minute | zoned header + `absolute-bare` |
| Members joined, invitations sent/expiry, entity groups | viewer | date | `absolute` at `date` precision (zone in its tooltip via `absolute-bare`) |
| Settings last login, org created/updated, connector sync/created, toolpacks, column definition, health | viewer | minute | `absolute` |
| Portal message timestamp | viewer | minute | `absolute-bare` (tooltip carries zone, as today) |
| Relative "ago" surfaces (AttentionJobRow, DashboardRecentPortals, FavoriteStations, PinnedResultCard, PortalCard, PinnedResultDetail, StationDetail, WidgetFreshnessBar, ConnectorInstanceLockAlert) | viewer | — | `relative` |
| Calendar tab, period dialogs' "today" | org | date | `orgToday` + `CalendarDateText`, with "Today in <zone label>" |
| Agent `DataTableBlock` offset-instant cells | viewer | minute | `absolute-bare`, header gains `(zoneLabel)` |
| Sidebar footer year | — | — | `new Date().getFullYear()` stays, allowlisted (not a displayed instant) |

### Entry: `DateTimeField` (`packages/core/src/ui/DateTimeField.tsx`)

```ts
export type DateTimeFieldProps = PickerFieldBaseProps & PickerFieldName & {
  /** ISO 8601 with offset ("2026-12-21T14:30:00-05:00"), a legacy zoneless "YYYY-MM-DDTHH:mm" (read as UTC), "" or INVALID_DATE. */
  value: string;
  /** The zone the field shows and takes times in. */
  timeZone: DisplayZone;
  referenceDate?: string;
};
```

- **Format.** `format={"DD MMM YYYY HH:mm [" + zoneLabel(timeZone, draft) + "]"}`, with `timezone={timeZone.timeZone}` and `ampm={false}`.
- **Emission.** `toValue` emits `date.tz(timeZone).format("YYYY-MM-DDTHH:mm:ssZ")` (always seconds `:00`, always an offset).
- **Adapter.** `utc-date-adapter.util.ts` becomes `zoned-date-adapter.util.ts`, which registers `utc`, `timezone` and `customParseFormat` and parses typed text in `timeZone`.
- **DST gap.** A gap time normalises forward through dayjs.tz.
- **Call sites.**
  - `DynamicRecordField.component.tsx:190,207` passes `useViewerTimeZone()` from its container.
  - `AdvancedFilterBuilder.component.tsx:491` passes the viewer zone.
- **Serialization.** `record-field-serialization.util.ts:62-70` passes the offset value through unchanged.

### Contract: org update (`packages/core/src/contracts/organization.contract.ts:105`)

```ts
export const OrganizationUpdateRequestSchema = z
  .object({
    name: organizationNameField().optional(),
    timezone: z.string().refine(isValidIanaTimeZone, { message: "Choose a time zone from the list" }).optional(),
  })
  .strict()
  .refine((b) => b.name !== undefined || b.timezone !== undefined, { message: "Nothing to update" });
```

An invalid zone, an empty body or an unknown key is `400 ORGANIZATION_INVALID_PAYLOAD` via `invalidPayload` (existing code).

### API: `OrganizationUpdateService.apply` (`apps/api/src/services/organization-update.service.ts`)

```ts
export interface OrganizationUpdatePatch { name?: string; timezone?: string }
export interface OrganizationUpdateResult { organization: Organization; previous: { name: string; timezone: string } }
```

- **Write.** It runs one transaction under the existing `findByIdForUpdate` lock and writes only the provided fields plus `updated`/`updatedBy`.
- **Audit.** The route, post-commit and fail-open, writes one `org.update` audit row **per changed field**: `metadata: { field: "timezone", from, to }`. The name row is unchanged.
- **Stripe.** The name sync still fires only when the name changed.
- **Permission.** The `org.write` check is unchanged and runs before `apply`.
- **OpenAPI.** The route's `@openapi` block and the registered `OrganizationUpdateRequest` component gain `timezone`.

### admin-cli

`portalai org update --timezone <tz>` validates with `isValidIanaTimeZone` before writing. An invalid value exits `2` with `{"error":{"code":"USAGE","message":"Unknown time zone: <tz>"}}`. `packages/admin-cli/COMMANDS.md` is updated to match.

### Web: Settings → Organization

- **Settings view.** `Settings.view.tsx:401` shows `<zone> (<offset label>)`, plus "UTC (fallback: the saved zone isn't recognised)" when `fallback`. A `GatedButton` "Change" is gated through `decideActionGate({ allowed: can("org.write") })`.
- **The dialog.** `EditOrganizationTimezoneDialog.component.tsx` (new) holds `EditOrganizationTimezoneDialogUI` plus its container, following `RenameOrganizationDialogUI`:
  - It uses `TimeZoneField`, submits through `sdk.organizations.update(orgId)` with `{ timezone }`, and invalidates `[organizations.root, auditLog.root]`.
  - A success toast reads "Time zone changed to <zone>."
  - A server error shows in the form's error alert.
- **`TimeZoneField`.** `packages/core/src/ui/TimeZoneField.tsx` (new, pure) is an `Autocomplete` over `timeZoneOptions()`. Each option is labelled `<zone> (<offset label>)`, the value is the IANA name, and the field is required.

### Agent

- **Send contract.** `SendMessageBodySchema`, `CreatePortalBodySchema` and `StartPortalBodySchema` (`packages/core/src/contracts/portal.contract.ts:121-176`) each gain `timeZone: z.string().refine(isValidIanaTimeZone).optional()`. The web sends `useViewerTimeZone().timeZone` on every send, create and start.
- **Plumbing.** The turn path threads `viewerTimeZone?: string` into `ToolService.buildAnalyticsTools(organizationId, stationId, userId, portalId, { viewerTimeZone })` (`apps/api/src/services/tools.service.ts:529`, called at `portal.service.ts:1480`) and into `buildSystemPrompt`'s **variable** part, never the stable part.
- **`current_time` output.**

```ts
{
  now: string;                          // UTC ISO
  viewer: { timeZone: string; localTime: string; source: "browser" | "organization" };
  organization: { timeZone: string; localTime: string; fallback: boolean; periods: ResolvedPeriods };
}
```

- **`current_time` description.** It states that the agent should resolve and state times in `viewer.localTime`, and resolve periods and business "today" from `organization.localTime`. It names the zone in every stated time, and says "UTC" when `organization.fallback`.
- **System prompt** (`system.prompt.ts:1151-1160`, variable part).
  - It names both zones.
  - A user-given time ("tomorrow 9am") is written with the viewer zone's offset.
  - Period questions use the org zone.
  - `datetime` writes are ISO 8601 with the offset of the zone used.
  - `agent-prefix.budgets.ts` is updated for the `current_time` description, with the reason given in the commit.
- **`sql_query`.** `openSqlSession` (`portal-sql.service.ts:548`) runs `SET LOCAL TIME ZONE '<org zone>'` after `statement_timeout`. The zone is passed through `OpenSqlSessionOptions.timeZone`, already validated, and quoted through the existing literal-quoting helper.
- **Mirror.** No `builtin-toolpacks.ts` change: `current_time` and `sql_query` have no mirrored fields that change.

### Marketing site

`privacy.astro`, `terms.astro` and `security.astro` keep `EFFECTIVE_DATE_ISO`, derive the label as `formatCalendarDate(EFFECTIVE_DATE_ISO)` (`12 Dec 2026`), and drop `EFFECTIVE_DATE_LABEL`.

### Guards

- **The date-format guard.** `apps/web/src/__tests__/date-format.guard.test.ts` and `packages/core/src/__tests__/date-format.guard.test.ts` (new) run over `blankLiterals` source.
  - **Banned:** `toLocaleDateString(`, `toLocaleTimeString(`, `Intl.DateTimeFormat`, `Intl.RelativeTimeFormat`, a date-fns or `@date-fns/tz` `format` import, `.toISOString().slice(` / `.substring(`, `getHours()`/`getMinutes()` and `relativeTime(`.
  - **Also banned:** `.toLocaleString(` whose receiver is `new Date(` or an identifier matching `/(At|Date|Time|Timestamp)$/`.
  - **`ALLOWED`:** `date-display.util.ts`, `time-zone.util.ts`, `date.factory.ts` (arithmetic), `period-set.util.ts`, `period-set-display.util.ts`, `SidebarNav.component.tsx` (year), `zoned-date-adapter.util.ts`. Each entry has a reason.
  - **Cases:** `it.each` must-catch and must-ignore cases, including `count.toLocaleString()` being ignored.
- **The offset-emission guard.** `packages/core/src/__tests__/DateTimeField.offset.test.ts` checks that every emitted non-empty, non-invalid value matches `isOffsetInstantString`.

## Migration

`organizations.timezone` is already `text NOT NULL`, so the org zone needs no schema change.

**Added in implementation (slice 9):** `portal_messages.time_zone text NULL` (`0160_portal-message-time-zone.sql`, additive). A turn runs on the SSE stream, possibly on a later connection than the send, and as the pending message's author. So the sender's zone is stored on the message it was sent with, and the stream reads it from there. Assistant messages and messages sent before this leave it null, and their turns use the org zone (`viewer.source: "organization"`). No backfill: existing values stay, and an invalid one renders as the labelled UTC fallback until it is edited.

## Seed

No change. Provisioning still writes `"UTC"` (`application.service.ts:844-856`).

## TDD test plan

Run each package's own scripts: `npm run test:unit -- --testPathPattern <file>` / `npm run test:integration -- --testPathPattern <file>`. Never call jest directly.

### Core (`packages/core`)

- **`src/__tests__/utils/date-display.util.test.ts`**
  - Formats an instant in New York, Kolkata and UTC at each precision.
  - Output is the same under `process.env.LANG`/a `de-DE` default locale.
  - Zone labels across a DST boundary (EST vs EDT).
  - A fallback zone labels `UTC`.
  - `formatCalendarDate` never shifts (a `2026-01-01` value under a `Pacific/Kiritimati` and a `Pacific/Pago_Pago` default zone).
  - `formatRelative` buckets and future-clamps.
  - `isOffsetInstantString` accepts `Z` and `±hh:mm`, and rejects zoneless strings and dates.
  - Unparseable input gives `""`.
  - Memoisation returns the same formatter. ≈ 18 cases.
- **`src/__tests__/utils/time-zone.util.test.ts`**
  - Valid and invalid zones and `""`.
  - Options start with `UTC` and include `America/New_York`.
  - The offset label. ≈ 6 cases.
- **`src/__tests__/ui/DateTimeText.test.tsx`**
  - Each variant's text.
  - `<time dateTime>` carries an offset.
  - The tooltip opens on focus with the zone.
  - axe. ≈ 7 cases.
- **`CalendarDateText.test.tsx`**: ≈ 2 cases.
- **`TimeZoneField.test.tsx`**
  - Filter by typing.
  - Option labels with offsets.
  - Required error.
  - axe. ≈ 5 cases.
- **`DateTimeField.test.tsx`** (extend)
  - Shows the zone label.
  - Typing 14:30 in New York emits `…T14:30:00-05:00`.
  - A stored `…Z` value displays in the field's zone.
  - A legacy zoneless value is read as UTC.
  - A spring-forward gap (02:30 New York) emits the normalised instant.
  - Round-trips an emitted value unchanged.
  - The existing #1398 cases are kept with a `UTC` zone. ≈ +8 cases.
- **`DateTimeField.offset.test.ts`**: ≈ 3 cases.
- **`date-format.guard.test.ts`** (core): sweep plus ≈ 12 catch/ignore cases.
- **`organization.contract` test** (`src/__tests__/contracts/organization.contract.test.ts`)
  - A timezone only, a name only, both.
  - Empty → error, invalid zone → error, unknown key → error. ≈ 6 cases.
- **`portal.contract`**
  - `timeZone` is optional.
  - Invalid → error on each of the three bodies. ≈ 4 cases.

### Web (`apps/web`)

- **`time-zone.util.test.ts`**
  - The viewer zone from mocked `Intl`.
  - The org zone resolves.
  - `null` while loading.
  - Fallback flagged. ≈ 4 cases.
- **`format.util.test.ts`** (update)
  - `datetime` in the given zone.
  - `date` is calendar.
  - `canonicalFormat` ignored for display. ≈ 5 cases changed.
- **`EntityRecordDataTable`, `EntityRecordFieldValue` and `JobDetail`**: UI tests assert the new format and zoned headers. ≈ 6 cases.
- **`EditOrganizationTimezoneDialog.test.tsx`** (UI)
  - Pre-selects the current zone.
  - Submit sends `{ timezone }`.
  - The server error shows.
  - Cancel.
  - axe. ≈ 6 cases.
- **`Settings.view` tests**
  - "Change" is enabled with `org.write`.
  - It is disabled with its reason without it.
  - The fallback label. ≈ 3 cases.
- **`CalendarTab`**: changing the org query's timezone re-renders "today" without a remount. ≈ 2 cases.
- **`DataTableBlock`** (core UI test): an offset-instant cell is formatted with a zoned header, and a plain text cell is unchanged. ≈ 3 cases.
- **`date-format.guard.test.ts`** (web): sweep plus shared cases.
- **Portal send**: the sdk call includes `timeZone`. ≈ 1 case.

### API (`apps/api`)

- **`__tests__/routes/organization.router.integration.test.ts`** (extend)
  - PATCH a timezone → 200, persisted, one `org.update` audit row with `field: "timezone"`.
  - An invalid zone → 400.
  - Without `org.write` → 403 `PERMISSION_DENIED`.
  - Another org's id → 404.
  - Name + timezone → two audit rows.
  - The same zone → no audit row. ≈ 6 cases.
- **`organization-update.service` unit**: a partial patch leaves the other field; `previous` is returned. ≈ 2 cases.
- **`current-time.tool` unit**
  - The viewer zone from the turn.
  - No viewer zone → `source: "organization"`.
  - An invalid org zone → `fallback: true`, `"UTC"`.
  - Periods follow the org date across midnight (viewer Tokyo, org New York). ≈ 4 cases.
- **`portal-sql.service` integration**
  - `SELECT now()::date` / `current_setting('TimeZone')` reflects the org zone.
  - A fallback org → `UTC`. ≈ 2 cases.
- **`system.prompt` unit**
  - Both zones are named in the variable part.
  - The stable part has no zone text.
  - Prefix budget. ≈ 3 cases.
- **Portal send integration**: `timeZone` reaches `buildAnalyticsTools`; an invalid one → 400. ≈ 2 cases.
- **`coercion.util`**: an offset value stores the right instant (pins the existing behaviour the web now relies on). ≈ 2 cases.

### admin-cli and site

- **`packages/admin-cli`** `org update` test: an invalid `--timezone` exits 2 with no write; a valid one writes. ≈ 2 cases.
- **`apps/site`**: the legal page build renders `12 Dec 2026` (existing page test or a new one). ≈ 1 case.

**Totals ≈ 135 cases**, of which about 100 are new and about 35 are updated.

## Acceptance criteria

- [ ] **Format and zone.** Every date and time in the web app uses `dd MMM yyyy` / `HH:mm`. Every absolute instant shows its zone inline, in its column header, or in a focusable tooltip. Calendar dates show no zone and never shift.
- [ ] **Viewer-zone surfaces.** Two viewers in different browser zones see a record's `updated` time in their own zone, each labelled.
- [ ] **Org-zone surfaces.** Two viewers in different browser zones see the same Calendar "today", labelled with the org zone.
- [ ] **Entry round-trip.** A time typed into any date-time field is saved as the instant meant in the zone the field shows, and reads back unchanged. The one exception is a DST-gap time, which reads back normalised.
- [ ] **Editing the org timezone.** It changes in Settings for a member with `org.write`. The Calendar's "today" and every org-zone surface update without a reload, and stored instants are unchanged. Each change writes an audit row.
- [ ] **Without `org.write`.** A member sees the zone read-only, with the reason. The API answers 403 for that member's PATCH.
- [ ] **Unset or unrecognised org zone.** It renders as `UTC` with a fallback label, and the agent says UTC.
- [ ] **The agent.**
  - It answers "what time is it" in the viewer's zone and names it.
  - It schedules "tomorrow 9am" at 09:00 in the viewer's zone and names it.
  - It resolves "this quarter" and business "today" in the org zone.
  - `sql_query`'s `now()::date` is the org's date.
- [ ] **Marketing site.** Legal dates read `12 Dec 2026`.
- [ ] **Guard.** Adding `new Date().toLocaleDateString()` to any web or core source file fails `npm run test:unit`.

## Risks & rollback

- **Users who set a `canonicalFormat`** see their dates in the app format. This is intended (Q1). The glossary entry and the release note say so. Rollback is reverting the `Formatter` change.
- **SQL results change for non-UTC orgs.** `now()::date`, `date_trunc` and `timestamptz::text` now follow the org zone. Every org is UTC today, so nothing changes until an owner edits the zone. The release note names it. If it misbehaves, removing the one `SET LOCAL` line restores UTC.
- **Fail mode.** The zone resolution falls back to UTC, **labelled**. A broken zone can never make a time render silently wrong, and the fallback never blocks a page or turn.
- **Guard false positives.** A number variable named `…Time` with `.toLocaleString()` would trip the heuristic. The fix is renaming the variable or adding an allowlist entry with a reason.
- **Old browsers without `Intl.supportedValuesOf`.** `timeZoneOptions()` falls back to `["UTC"]` plus the current value, so the picker still saves the existing zone.

## Files touched

- **Core (new):**
  - `packages/core/src/utils/date-display.util.ts`, `packages/core/src/utils/time-zone.util.ts`
  - `packages/core/src/ui/DateTimeText.tsx`, `CalendarDateText.tsx`, `TimeZoneField.tsx`, `zoned-date-adapter.util.ts`
  - tests and stories for each
- **Core (edit):**
  - `packages/core/src/ui/DateTimeField.tsx`; delete `utc-date-adapter.util.ts`
  - `packages/core/src/utils/date.factory.ts` (drop `relativeTime`)
  - `packages/core/src/ui/DataTableBlock.tsx`, `packages/core/src/ui/WidgetFreshnessBar.tsx`
  - `packages/core/src/contracts/organization.contract.ts`, `packages/core/src/contracts/portal.contract.ts`
  - `packages/core/src/content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts`, `help-search.util.ts` aliases
- **Web (new):** `apps/web/src/utils/time-zone.util.ts`, `apps/web/src/components/EditOrganizationTimezoneDialog.component.tsx`, `apps/web/src/__tests__/date-format.guard.test.ts`
- **Web (edit):**
  - `apps/web/src/utils/format.util.ts`, `relative-time.util.ts`
  - `views/Settings.view.tsx`, `CalendarTab.component.tsx`, `DynamicRecordField.component.tsx`, `AdvancedFilterBuilder.component.tsx`
  - the ~30 display files in the discovery inventory
  - the portal send/create/start sdk callers
- **API:**
  - `apps/api/src/utils/timezone.util.ts`, `tools/current-time.tool.ts`, `tools/station-context.tool.ts`
  - `services/portal.service.ts`, `services/tools.service.ts`, `services/portal-sql.service.ts`, `services/organization-update.service.ts`
  - `routes/organization.router.ts`, `prompts/system.prompt.ts`, `config/swagger.config.ts`, `__tests__/services/agent-prefix.budgets.ts`
- **admin-cli:** `packages/admin-cli/src/commands/org.ts`, `COMMANDS.md`
- **Site:** `apps/site/src/pages/privacy.astro`, `terms.astro`, `security.astro`
- **Docs:**
  - `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (3.3.2 row `:77`; 1.3.1/2.1.1 for the focusable tooltip)
  - `release-notes/unreleased/1407-date-time-display-rule.md` (`kind: update`)

## Next step

`docs/DATE_TIME_DISPLAY_RULE.plan.md` slices this into about 9 TDD commits on this branch:

1. The core display + time-zone utils.
2. `DateTimeText`/`CalendarDateText` and the web hooks.
3. `Formatter` and the record surfaces.
4. The remaining display surfaces, in one or two batches.
5. `DateTimeField` zone + offset.
6. The org timezone contract, API, CLI and Settings dialog.
7. The agent: turn zone, `current_time`, prompt, SQL zone.
8. The site.
9. The guard, landing last once the sweep is green, plus docs and the release note.
