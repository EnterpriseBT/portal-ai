# CORE_DATE_PICKER_EVERYWHERE — Adversarial Review

Adversarial probes for [#1398](https://github.com/EnterpriseBT/portal-ai/issues/1398): core's date and date-time fields on every date input (record dialogs, bulk edit, the advanced filter builder in lists and views), plus the server's new filter date check. **Branch under test:** `feat/1398-core-date-picker-everywhere` (PR [#1406](https://github.com/EnterpriseBT/portal-ai/pull/1406)).

The change's attack surface:
- The filter date check (`filterDateValueError`) is new and only refuses. It runs on every record-list filter, every view save and a view's ad-hoc reader filter, and it decides between a 400 and Postgres.
- Two client gates decide what is sent: `hasInvalidFilterValues` and `serializeRecordFields`.
- The DateTimeField reads stored values in UTC.

Untagged probes are browser-drivable. `— backend` probes are API requests, run in-page with the signed-in token (`fetch` with the `@@auth0spajs@@` localStorage token), or with curl. `— manual` needs a human.

## Preflight

### Environment

- [ ] `git checkout feat/1398-core-date-picker-everywhere && git pull --ff-only && npm install && npm run build --workspace=packages/core && npm run dev` (web :3000, API :3001). Hard-reload the web app after the core build.
- [ ] Signed in as the e2e owner. The member fixture (`e2e:auth:all`) is needed for §5.

### Fixtures

- [ ] The smoke fixture: the `dates_smoke` entity (`due` DATE, `seen_at` DATETIME, `notes` text) with records Alpha–Echo, and the views "Due soon" and "Smoke 1398 notes invalid". `ENTITY` below is its id.
- [ ] A second org's entity id on hand (§5). Any `connector_entities.id` whose `organization_id` isn't the e2e org's (`db:studio`).

### Reset between runs

- [ ] §1–§3 are read-only. §6 and §7 change views and records: delete the probe views they name (each label starts `Adv 1398`) and re-import `dates.csv` if a record changed.

## §1 — Boundary & limit inputs

- [ ] Filter `due eq "2024-02-29"` → 200. `due eq "2025-02-29"` → 400 `… is not a valid date`. — backend
- [ ] Filter `due gt "0001-01-01"` and `due lt "9999-12-31"` → 200 each. `due gt "10000-01-01"` (a five-digit year) → 400, never a 500. — backend
- [ ] Filter `seen_at gt "2025-03-01T23:59"` → 200. `"2025-03-01T24:00"`, `"2025-03-01T23:60"` and `"2025-03-01T23:59:60"` → 400 each. Postgres reads `24:00` as the next midnight, but refusing it is the safe side: a clean 400, not a 500. — backend
- [ ] Filter `due between ["2025-12-31","2025-01-01"]` (minimum after maximum) → 200 with 0 records, not an error. — backend
- [ ] Filter `due between "2025-01-01,2025-06-30,2025-12-31"` (three ends in one string) → a clean 400 or a 200 that uses the first two ends. Never a 500. Note which. — backend
- [ ] The filter builder: type `29Feb2025` into a due condition's Value. It shows "Enter a date" once left, and no `filters=` request is sent. Type `29Feb2024`: it applies.
- [ ] New Record: in Seen at, type `31Dec9999` + `2359`. It saves `9999-12-31T23:59`, and the row reads `9999-12-31 23:59:00`.

## §2 — Malformed & injection input

- [ ] Filter value as each of these, on `due gt` (each request on its own) → 400 `… is not a valid date` each, and never a 500. — backend
  - `123`
  - `true`
  - `{"a":1}`
  - `["2025-01-01",{"x":1}]`
  - `"2025-01-01'; DROP TABLE entity_records;--"`
- [ ] Filter value with lookalike or padded input → 400 each:
  - full-width digits, `"２０２５-０１-０１"`;
  - a leading space, `" 2025-01-01"`;
  - a trailing newline, `"2025-01-01\n"`;
  - `"2025-1-1"`. — backend
- [ ] Postgres's special date words, `"today"`, `"now"`, `"infinity"`, `"epoch"`, on `due gt` → 400 each. Postgres casts all four, so before this branch they were accepted. Record what the agent and saved views actually send (§6) to judge whether refusing them breaks anything. — backend
- [ ] Paste the text `2025-03-01` into a record dialog's Due Day section (Ctrl+V). The field either fills (01 Mar 2025) or ignores the paste. It never shows a half-filled value that saves as empty or as `invalid`.
- [ ] POST a record directly, with `normalizedData` `{"due":"invalid","seen_at":"2025-13-01T00:00"}` → the API refuses it (400) or stores it marked invalid. Never a 500, and the list's Valid column says so. — backend

## §3 — Concurrency & races

- [ ] New Record with a half-typed Due (`15Mar`): press Enter three times fast, then click Save twice. No POST is sent (network panel), and the dialog stays open with one "Enter a date".
- [ ] Advanced Filters: type `01Mar2025` into a due `>` condition, then within half a second backspace the year. The list ends on the last valid filter (`due > 2025-03-01` applied). The chip and the list never disagree after the requests settle, and no response arrives for a filter that isn't the applied one.
- [ ] Two tabs on the same entity list: in tab A apply `due > 2025-03-01`; in tab B leave a due condition incomplete, then reload tab A. Tab A restores a valid applied filter from its saved state, never the incomplete one.

## §4 — Auth & permission boundaries

- N/A: no new permission surface. The date check runs inside routes that already enforce read on the entity or view, and refuses more input, never less.

## §5 — Multi-tenant isolation

- [ ] Filter request for the **other org's** entity id with an invalid date (`due gt "invalid"`) → **404** (the entity isn't found for this caller), never a 400 that names `due`. The column-name message must not confirm a column exists in an entity the caller can't read. — backend
- [ ] Same, with a field name the other entity has and this caller's org doesn't → 404. The response body names no field. — backend
- [ ] As the **member** (who can't read `dates_smoke`), a filter request on `ENTITY` with `due gt "invalid"` → the same 404 or 403 the member gets without a filter, never the 400 `Value for field "due" …`. — backend

## §6 — State & lifecycle abuse

- [ ] **A view saved before this branch with a value the check now refuses.** Insert a view on `ENTITY` (label `Adv 1398 old today`) whose stored filter is `due gt "today"`, using `db:studio` or psql. — backend
  - Open it: its records load as before (stored filters aren't re-checked on read).
  - Rename it in Edit View without touching the filter. Record whether the save is refused (400 `CURATED_VIEW_INVALID_FILTER`) and whether the dialog says why.
  - Safe: either it saves, or the dialog names the date to fix. Never a save that silently drops or rewrites the filter.
- [ ] Same, with a stored empty value `due gt ""` (label `Adv 1398 old empty`). — backend
  - Opening it is expected to fail, as it did before the branch: the stored filter isn't re-checked on read. Record what the page shows.
  - Edit View: the Value field shows empty, and Save shows "Enter a date" and sends nothing.
- [ ] **Saved list state from an older build.** In DevTools → Application → localStorage, find this entity list's saved pagination state. Set its advanced filter to `due gt ""`, then reload.
  - Safe: the list loads, either unfiltered or with the condition held back, or shows a clean error with a way to clear it.
  - Not safe: an endless error, or a filter stuck so that Clear all can't remove it.
- [ ] **A column's type changes under a view.** Save a view (label `Adv 1398 text`) with `notes eq "invalid"`. Then change `notes`' column definition to a date type, if Column Definitions allows it. Open the view, then Edit View → Save.
  - Safe: a clean 400 naming `notes`, or the builder showing "Enter a date". Never a 500, and never a save that turns the text into a date.
- [ ] **A record with an unreadable stored date.** Set a record's `due` to `2025-02-30` in the DB (or `0000-00-00` where the column stores text). Open Edit Record and save with only the notes changed.
  - Safe: the stored value is sent back unchanged, or the field asks for a date. It's never silently cleared to null. — backend

## §7 — Misuse sequences

- [ ] In the builder, set a due condition to `between` with both ends, then switch the operator back to `>`. The Value is a single date, or empty with "Enter a date" after Save. It's never an array sent as one value, and the request never 500s.
- [ ] Switch a condition holding the word `invalid` from `notes` to `due`. The value is reset, or held as an incomplete date. A `due eq "invalid"` request is never sent.
- [ ] Switch a due condition with a real date to `notes`. It applies as text (`notes eq "2025-03-01"`) or resets. No 400.
- [ ] Set a due condition to `is empty`, then back to `>`. No request carries `null` or `""` for the date, and the list keeps its last filter until a date is entered.
- [ ] Ask the portal agent: *"Show the dates_smoke records due after today, and save that as a view called Adv 1398 agent."*
  - The agent's filter carries a concrete date (`YYYY-MM-DD`, after `current_time`), never `today`.
  - The view saves and lists the right records.
  - If the agent's write is refused, the refusal names the date and the agent retries with a valid one. No raw `is not a valid date` loop.
- [ ] Bulk edit with **Set Date** ticked and the field left empty, then Update. Record whether this clears Due on the selected records or is refused. Safe: whichever it does, the dialog makes it clear before Update. It never sends `due: "invalid"`. — manual (a judgement on the copy)
- [ ] New Record: fill Due, open its calendar, press Escape twice. The first Escape closes the calendar; the second closes the dialog without saving. Reopen: nothing was created.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
