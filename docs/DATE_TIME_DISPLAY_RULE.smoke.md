# DATE_TIME_DISPLAY_RULE — Smoke Suite

Manual smoke test for [#1407](https://github.com/EnterpriseBT/portal-ai/issues/1407): every date and time follows one rule. Instants show in the viewer's zone by default, and in the org's zone where business periods matter. Every instant names its zone. Calendar dates never shift. The org's time zone can be changed in Settings. The agent tells time in the asker's zone.

**Branch under test:** `feat/1407-date-time-display-rule` (PR [#1412](https://github.com/EnterpriseBT/portal-ai/pull/1412)).

Run **§Preflight** once before any section. After that, each section can be walked on its own.

Each step is agent-walkable by `/smoke-walk` unless it's tagged `— manual` (it needs a human) or `— backend` (a terminal or DB check).

**Two browser zones.** Several steps compare two viewers in different zones. The agent walks them in a second browser context created with Playwright's `timezoneId` and the same storage state. By hand, use Chrome DevTools → ⋮ → More tools → Sensors → Location → a preset (Tokyo) or a custom timezone ID, then reload. The `Asia/Tokyo` viewer and the `America/New_York` viewer are called **Tokyo** and **New York** below.

---

## Preflight

### Environment

- [ ] `git checkout feat/1407-date-time-display-rule && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. The branch adds core exports (`DateTimeText`, `columnZoneLabel`, `datetimeFieldInstant`, …), and the dev servers run core's `dist`.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`. Migration `0160_portal-message-time-zone.sql` adds the nullable `portal_messages.time_zone` column. `npm run dev` seeds but doesn't migrate.
- [ ] `npm run dev` boots cleanly: API `:3001`, web `:3000`, site `:3002`.
- [ ] Sign in as the e2e **owner** (`npm run e2e:auth` if the fixture has expired). Login lands on `/dashboard`.

### Fixtures

- [ ] The e2e org, with an entity that has a `datetime` column and a `date` column and at least one record holding both. If none exists, add the two columns to any entity in the e2e org and create one record through the UI.
- [ ] Set the org's time zone to `America/New_York` to start: `npx portalai org update <orgId> --timezone America/New_York --env local --yes`. This also checks the CLI path (§7). Rebuild `admin-cli` first if it's stale.
- [ ] The e2e **member** fixture, which doesn't have `org.write`, for §6.
- [ ] A station with the `data_query` toolpack, for §8.

### Reset between runs

- [ ] Put the org's zone back to `America/New_York` with the CLI command above. Records created during the walk are labelled `smoke-1407` and can be deleted from the entity's records page.

---

## §1 — Format and zone everywhere (slices 3–5)

Walk as **New York**.

- [ ] Open the entity's records page. The `datetime` column's header reads `<Label> (America/New_York)`: the zone's name, not EST/EDT. Each cell reads `dd MMM yyyy, HH:mm` with no zone, such as `15 Dec 2025, 14:30`.
- [ ] Hover or focus a `datetime` cell. A tooltip gives the full time with seconds and its own EST or EDT, such as `15 Dec 2025, 14:30:00 EST`.
- [ ] The `date` column's header has no zone, and its cells read `dd MMM yyyy` with a two-digit day, such as `01 Jan 1990`.
- [ ] Open the record. The `datetime` field reads inline with its zone, such as `15 Dec 2025, 14:30 EST`. The `date` field reads `01 Jan 1990` with no zone. The Metadata panel's Synced at, Created and Updated read in the format with the zone, never as raw numbers.
- [ ] Jobs list (`/jobs`, a card list): each card's time is relative (`just now`, `5m ago`), and its tooltip gives the full time with the zone. Open a job: its times show the zone inline.
- [ ] Settings → Members and Invitations: joined and expiry times use the format, with the zone named in the header or inline.
- [ ] Dashboard: the Needs attention rows, Recent portals and Favorite stations show relative times (`5m ago`, `3h ago`, `2d ago`).
- [ ] Tab to a relative time that isn't inside a link (a job row's time on `/jobs` or a station's detail page). It takes focus and shows the full time with its zone. Escape closes the tooltip, and focus stays on the time.
- [ ] Recent portals and Favorite stations rows, which are links: the relative time is plain text, and Tab moves from link to link with no extra stop on the time.
- [ ] A pinned result's freshness bar reads its relative time, and its tooltip names the zone.
- [ ] Help → Version history: each release date reads `dd MMM yyyy` with no zone.
- [ ] A portal message's timestamp shows the format with its zone.
- [ ] Toolpacks → a toolpack's metadata: its dates use the format, with the zone named.
- [ ] Visual check across the pages above: no date anywhere reads in another form, such as `12/21/2026`, `December 21, 2026`, `2026-12-21T…`, or a 12-hour `2:30 PM`. — manual

## §2 — Viewer-zone surfaces in two zones (slices 3–4)

- [ ] As **New York**, note a record's `updated` time on its detail page, for example `15 Dec 2025, 14:30 EST`.
- [ ] As **Tokyo**, the same record shows the same moment in Tokyo time, labelled: `16 Dec 2025, 04:30 GMT+9` (Tokyo has no short name in en-US, so its offset stands in). The records table header names `Asia/Tokyo`.
- [ ] The `date` field reads the same day in both zones.

## §3 — Entering dates and times (slice 6)

Walk as **New York**.

- [ ] Open a record's Edit dialog. The `datetime` field shows its time in New York and names the zone as fixed text after the minutes: `EST` or `EDT`, by the date shown.
- [ ] Type `21 Dec 2026 14:30`, save, and reopen. It reads `21 Dec 2026, 14:30 EST`. In `db:studio`, `er__<entityId>`'s column holds `2026-12-21T19:30:00…` UTC (or `14:30-05:00`). — backend
- [ ] Type `08 Jul 2026 14:30`. Once the field is left, its label reads `EDT`. Save and reopen: `08 Jul 2026, 14:30 EDT`.
- [ ] A time clocks skip: type `08 Mar 2026 02:30`, then save. It reads back `08 Mar 2026, 03:30 EDT`.
- [ ] The repeated hour: set the value to `2026-11-01T05:30:00Z` (01:30 EDT, the first time 01:30 happens), for example through the API or `db:studio`. Open Edit: it shows `01:30 EDT`. Change only the minutes to `45` and save. It reads back `01 Nov 2026, 01:45 EDT`, not EST. — backend
- [ ] As **Tokyo**, open the same record's Edit dialog. The field shows the time in Tokyo, labelled `GMT+9`. Save without changes; the stored instant doesn't change. — backend
- [ ] An advanced filter on the `datetime` column (records page → Filter → `datetime` field): the field names the viewer's zone, and filtering on a moment returns the expected records.
- [ ] A legacy zoneless value: set a record's `datetime` to `2025-06-15T10:00` (no zone) in `db:studio`. The table shows `15 Jun 2025, 06:00` under `(America/New_York)`, and the detail page shows `15 Jun 2025, 06:00 EDT`, not the raw string. — backend

## §4 — Org-zone surfaces: Calendar (slice 8)

- [ ] As **New York**, open Settings → Calendar. It reads `Today in America/New_York: <date>. Periods follow the organization's time zone.`
- [ ] As **Tokyo** at the same moment, the Calendar shows the same "today" and the same zone label. Walk this near New York midnight to see the difference from Tokyo's own date, or reason it from the two clocks.
- [ ] Open a period set's periods. Starts and Ends read `dd MMM yyyy` with no zone, and the current period carries the `Current` chip.

## §5 — Changing the org time zone (slices 7–8)

As the **owner** (`org.write`):

- [ ] Settings → Organization shows `Time zone: America/New_York (GMT-05:00)`, with a **Change** button named "Change time zone".
- [ ] Click Change. A dialog titled "Change time zone" opens with focus in the Time zone field.
- [ ] Type `Kiritimati`, pick `Pacific/Kiritimati (GMT+14:00)`, and press Enter. The dialog closes, and a toast reads `Time zone changed to Pacific/Kiritimati.`
- [ ] Without a reload, Settings → Organization reads `Pacific/Kiritimati (GMT+14:00)`, and Settings → Calendar's "Today in" names `Pacific/Kiritimati`, usually with tomorrow's date relative to New York.
- [ ] Stored instants haven't changed: a record's `updated` time still reads the same (it's in the viewer's zone).
- [ ] Settings → Activity has an `org.update` entry for the time zone, from `America/New_York` to `Pacific/Kiritimati`, attributed to you.
- [ ] Open Change again and click Save without picking a different zone. The dialog closes, and no request or Activity entry is recorded.
- [ ] Open Change, clear the field and press Enter. It shows "Choose a time zone from the list", the field is `aria-invalid`, and nothing is sent.
- [ ] Put it back to `America/New_York` through the dialog.

## §6 — Without `org.write` (slice 8)

Signed in as the e2e **member**:

- [ ] Settings → Organization shows the time zone read-only, and no Change button is rendered.
- [ ] From the member's page, run in the console: `fetch('/api/organization/<orgId>', {method:'PATCH', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + <token>}, body: JSON.stringify({timezone:'UTC'})})`. It answers `403 PERMISSION_DENIED` with "You don't have permission to …", and the org's zone is unchanged. Get the token from the auth0spajs localStorage entry.

## §7 — API and CLI contract (slice 7) — backend

- [ ] As the owner, `PATCH /api/organization/<orgId>` with `{"timezone":"Mars/Olympus"}` returns `400 ORGANIZATION_INVALID_PAYLOAD`, with "Choose a time zone from the list".
- [ ] `{}` returns 400 with "Nothing to update". `{"timezone":"UTC","locale":"en"}` returns 400 naming `locale`.
- [ ] `{"timezone":"UTC"}` returns 200, and Stripe isn't called. Check the API log: there's no customer-name sync on a time-zone-only change.
- [ ] `npx portalai org update <orgId> --timezone Mars/Olympus --env local --yes` exits `2` with `Unknown time zone: Mars/Olympus`, and nothing is written.
- [ ] `npx portalai org update <orgId> --timezone America/New_York --env local --yes --json` exits `0`. Activity shows an `org.update` entry with `via: "portalai"`.

## §8 — The agent (slice 9)

The org's zone is `America/New_York`. Walk as **Tokyo** in a station with `data_query`.

- [ ] Start a portal and ask "What time is it?" The answer gives the time in Tokyo and names the zone (`Asia/Tokyo`, JST or GMT+9). The `portal_messages` row for your message has `time_zone = 'Asia/Tokyo'`. — backend for the DB part
- [ ] Ask "Remind me what tomorrow at 9am is in UTC." It resolves 09:00 Tokyo time, which is 00:00 UTC, and says so.
- [ ] Ask "What dates does this quarter cover?" It answers with the org's quarter, on New York's calendar, and says it's the organization's.
- [ ] Ask "Run SQL: select now()::date as today". The result's `today` is New York's date, not Tokyo's. Between 00:00 and about 14:00 Tokyo time they differ by a day.
- [ ] Ask "Run SQL: select created from <entity> limit 3". The `created` column's header names `Asia/Tokyo`, and cells read `dd MMM yyyy, HH:mm` in Tokyo time, not raw `2025-… -05` text.
- [ ] As **New York**, ask "What time is it?" The answer gives New York time and names it.
- [ ] Set the org's zone to `Mars/Olympus` directly in `db:studio` (`organizations.timezone`). Settings → Organization reads `UTC (fallback: the saved zone isn't recognised)`. Change opens without an error, with the field showing `Mars/Olympus (not recognised)`. Ask the agent "What day is it for the business?" It says UTC. Put the zone back with the CLI afterwards. — backend for the DB part

## §9 — Views and maps follow the org's clock (code-review fix)

- [ ] On a tier with advanced view filters, create a curated view with the SQL filter `<a column> IS NOT NULL AND EXTRACT(TIMEZONE FROM now()) = -18000`, naming a column the entity's rows fill. With the org on `America/New_York` in winter, the view shows its rows.
- [ ] Change the org's zone to `UTC`. Without editing the view, it shows no rows.
- [ ] Put the zone back.

## §10 — Help and marketing site (slices 10–11)

- [ ] Help → search "timezone". The top results include the glossary's **Time Zone**, the FAQ "Which time zone are times shown in?" and the troubleshooting entry "A time looks wrong".
- [ ] Open the Time Zone glossary entry. It links to Settings.
- [ ] Site (`:3002`) `/privacy/`, `/security/`: "Last updated: 12 Dec 2026". `/terms/`: "Last updated: 22 Oct 2026". Each date's `<time datetime>` holds the ISO date.

## §11 — The guard (slice 11) — backend

- [ ] Add `export const x = () => new Date().toLocaleDateString();` to any file under `apps/web/src/utils/`. `cd apps/web && npm run test:unit -- --testPathPattern date-format.guard` fails, naming that file. Remove it.
- [ ] Do the same under `packages/core/src/utils/` with core's test. It fails, naming the file. Remove it.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Viewer zone / org zone: · Identifiers (org/entity/record/portal ids):
