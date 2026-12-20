# core-date-picker-everywhere — Smoke Suite

Manual smoke test for [#1398](https://github.com/EnterpriseBT/portal-ai/issues/1398): every date and date-time input in the app now uses core's `DateField` / `DateTimeField` (typed or picked from a calendar, shown as "01 Feb 2025" and "14:30 UTC"). An incomplete date is refused, never saved as empty, and the API refuses a filter date that isn't a real date. **Branch under test:** `feat/1398-core-date-picker-everywhere` (PR [#1406](https://github.com/EnterpriseBT/portal-ai/pull/1406)).

Run **§Preflight** once. Each section after it stands alone. Steps tagged `— manual` need a person; `— backend` steps are a command or an API call; the rest are walkable by `/smoke-walk`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1398-core-date-picker-everywhere && git pull --ff-only`
- [ ] `npm install` (the branch adds `dayjs` to core's dependencies) and `npm run build --workspace=packages/core`: the dev servers run core's built `dist`, which must hold the new fields. No migration.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`). Hard-reload the web app after the core build.
- [ ] Signed in as the e2e owner (the org the `@portalai/e2e` owner fixture uses).

### Fixtures

The seed has no entity with date columns, so upload one. Save this as `dates.csv`:

```csv
name,due,seen_at,notes
Alpha,2025-02-01,2025-02-01T14:30:00Z,first
Bravo,2025-03-15,2025-03-09T02:30:00Z,inside a US daylight-saving gap
Charlie,,2025-06-30T23:45:00Z,no due date
```

- [ ] Connectors → add a **File upload** connector named **"Dates smoke"**, upload `dates.csv`, and in the mapping step make **due** a **Date** and **seen_at** a **Date and time** (name and notes stay text). Commit the import.
- [ ] The entity **dates** shows 3 records. Below it's called **the dates entity**.
- [ ] Create one view on it named **"Due soon"** with no filter (used in §5).

### Reset between runs

- [ ] Edits in §2–§3 change records: re-import `dates.csv` (or delete the connector and redo Fixtures) before a full re-run. §4 and §6 are read-only.

---

## §1 — Create a record (AC1, AC5, AC6)

Open the dates entity → **New Record**.

- [ ] **Due** shows the placeholders `DD MMMM YYYY`, with a calendar button named "Choose date". **Seen at** shows `DD MMMM YYYY hh:mm UTC`, where "UTC" is fixed text you can't select or edit.
- [ ] Click **Due**'s Day part and type `15Mar2025`: the field reads **15 Mar 2025**. Type `0105` + `Jan` + `2026` + `0930` into **Seen at** from its Day part: it reads **01 Jan 2026 09:30 UTC**.
- [ ] Click **Choose date** on Due: a calendar opens on March 2025. Pick **20**: the field reads **20 Mar 2025** and the calendar closes.
- [ ] Open the calendar again and press **Escape**: only the calendar closes; the New Record dialog stays open with your values (AC3).
- [ ] Enter name `Delta`, Save. The new record shows Due **2025-03-20** and Seen at **2026-01-01 09:30** (UTC) in the table. In the network panel the create body carries `"due":"2025-03-20"` and `"seen_at":"2026-01-01T09:30"` — the same shapes the native inputs sent.
- [ ] Open New Record again. In **Due** type only `15Mar`, then Tab out: **"Enter a date"** shows under Due, and it's marked invalid. Click Save: nothing is sent, the dialog stays, and focus lands on Due's Day part.
- [ ] Same for **Seen at** with only `01Jan2026`: **"Enter a date and time"**.
- [ ] Type `31Apr2025` into Due: it's refused the same way (an impossible date).
- [ ] Clear Due completely (select its parts, Backspace) and leave Seen at empty; name `Echo`, Save. The record saves with **no** Due or Seen at, and the body sends `null` for both (AC6).
- [ ] Cancel from an empty, untouched Due shows no "Enter a date" flash.

## §2 — Edit a record (AC4, AC9)

- [ ] Open **Alpha** → Edit. **Due** reads **01 Feb 2025**; **Seen at** reads **01 Feb 2025 14:30 UTC**. Before this branch Seen at showed empty here (AC9).
- [ ] Change only **notes** to `edited`, Save. The record keeps Due 2025-02-01 and Seen at 2025-02-01 14:30. If the request body includes `seen_at`, it names the same instant (AC4).
- [ ] Edit Alpha again, change Seen at's hour to `16`, Save: Seen at is now **2025-02-01 16:30**.
- [ ] Edit **Charlie** (no due date): Due is empty; Tab through every field and Save with notes changed. Due stays empty, and nothing else changes.

## §3 — Bulk edit (AC1, AC5)

- [ ] Select **Alpha** and **Bravo** → **Edit fields** in the selection bar (the **Edit records** dialog). Pick the **due** field: it renders the date field. Type `01Jul2025`, apply: both records now have Due **2025-07-01**.
- [ ] Open **Edit fields** again, type an incomplete date (`01Jul`), apply: "Enter a date" shows and nothing is sent.

## §4 — List filters (AC1, AC3, AC5)

On the dates entity's records list, open **Advanced Filters**.

- [ ] Add a condition **due · >**. Its value field is a date field named **"Value"** with a calendar button. Pick **01 Mar 2025**: the list narrows to records due after that, and a chip reads `due > 2025-03-01`.
- [ ] Change the operator to **between**: two fields named **"Minimum"** and **"Maximum"**. Pick 01 Jan 2025 and 31 Dec 2025: the list shows the records in range.
- [ ] With the filter applied, in **Minimum** type a partial date (clear the day and type `1`, leaving it incomplete), then Tab out. "Enter a date" shows under it, and the **list keeps showing the last applied results** — no request with an incomplete date (check the network panel: no new `filters=` request, or one identical to before). Complete the date: the list updates.
- [ ] Add a condition on **seen_at · <** with a date-time value: the field reads `… UTC` and the list filters by it.
- [ ] Open a value's calendar inside the popover and press **Escape**: the calendar closes, the Advanced filters popover stays open (AC3).
- [ ] Code-review fix: add **notes · is** `invalid` (the word). It applies like any text filter: the list requests it and shows no records (none have that note). It's never treated as an incomplete date.
- [ ] Smoke fix: add a condition and pick **due** as its column, with no value yet: no `filters=` request is sent (no 500 in the console), and the list keeps its last results. Type a date year digit by digit: no request answers 400.
- [ ] Reload the page: the last applied filter is restored in both the builder and the list.

## §5 — View dialog (AC3, AC5)

Open the **"Due soon"** view → Edit.

- [ ] In builder mode add **due · >** with a partial date; Save. The dialog stays open, "Enter a date" shows under the field, focus lands in it, and no save request is sent.
- [ ] Complete the date as **01 Jun 2025**, Save: the view saves and shows only records due after it.
- [ ] Edit again, open the value's calendar, press **Escape**: the calendar closes, the dialog stays open.
- [ ] Smoke fix: add a **due · >** condition and leave its value empty; Save. "Enter a date" shows under it (not before Save), and nothing is sent.
- [ ] Code-review fix: change the condition to **notes · is** `invalid`, Save: it saves.

## §6 — API refuses a filter date that isn't a date (AC7) — backend

Run each in the browser console on the app (signed in), with `ENTITY` the dates entity's id and the token from the auth0spajs localStorage entry; or with curl and a token. `f` is `btoa(JSON.stringify(expr))`.

- [ ] `{"combinator":"and","conditions":[{"field":"due","operator":"gt","value":"invalid"}]}` → **400** `ENTITY_RECORD_INVALID_FILTER`, message `Value for field "due" is not a valid date`. Not a 500.
- [ ] `… "value":"2025-02-30"` → 400, same message.
- [ ] `{"field":"seen_at","operator":"gt","value":"2025-02-01T25:00"}` → 400, `… is not a valid date and time`.
- [ ] Code-review fix, accepted (200): `{"field":"due","operator":"gte","value":"2025-01-01T00:00:00Z"}`, `{"field":"seen_at","operator":"gt","value":"2025-03-01 14:30:00+00"}`, and `{"field":"due","operator":"between","value":"2025-01-01,2025-12-31"}`.
- [ ] Creating a view through the API with an invalid filter date answers 400 `CURATED_VIEW_INVALID_FILTER`.
- [ ] Smoke fix: an empty value, `{"field":"due","operator":"gt","value":""}` and `{"field":"due","operator":"between","value":["","2025-12-31"]}`, answers **400** `… is not a valid date`, not 500. `{"field":"due","operator":"is_empty","value":null}` still answers 200.
- [ ] Smoke fix: a year before 100, `{"field":"due","operator":"gt","value":"0020-03-01"}`, answers 200.

## §7 — UTC across daylight saving (code-review fix) — manual

- [ ] Set your machine's (or Chrome DevTools → Sensors → Location's) time zone to **America/New_York** and reload.
- [ ] Edit **Bravo**: Seen at reads **09 Mar 2025 02:30 UTC** (not 03:30). Change only its day to 10 via the calendar and Save: Seen at is **2025-03-10 02:30**.
- [ ] In a new record, type `09Mar20250230` into Seen at: it reads **09 Mar 2025 02:30 UTC** and saves as `2025-03-09T02:30`.
- [ ] Reset the time zone afterwards.

## §8 — Calendar settings still work (regression, #1350)

- [ ] Settings → **Calendar**: open a period set, change a period's start date by typing and by the calendar; Save. It saves as before.
- [ ] A partly typed start date shows "Enter a date" and blocks Save.

## §9 — Disabled fields, Storybook (AC6)

- [ ] Core Storybook (`npm run storybook`, :7006) → **DateTimeField / Disabled** and **DateField / Disabled**: the calendar button is disabled and can't open.
- [ ] **DateTimeField / Default** shows `08 Jan 2025 14:30 UTC`, and **StoredOffsetValue** (`2025-02-01T14:30:00.000+00:00`) shows `01 Feb 2025 14:30 UTC`; **AriaLabelled** has no visible label and its group reads as named.

## §10 — Accessibility (AC8)

- [ ] Keyboard only, in New Record: Tab into Due, type digits, Arrow Up/Down change the part, Tab reaches the calendar button, Enter opens the calendar, arrow keys and Enter pick a day, focus returns to the field.
- [ ] With a screen reader (VoiceOver/NVDA): Due reads as a group named "Due" with Day, Month and Year spinbuttons; an incomplete date reads as invalid with "Enter a date"; a filter row's field reads "Value" / "Minimum" / "Maximum", and its calendar dialog is named the same. — manual

## §11 — No native date inputs remain (AC2) — backend

- [ ] `grep -rnE 'type=\{?["'"'"'](date|datetime-local|time|month|week)["'"'"']' apps/web/src packages/core/src --include=*.tsx --include=*.ts | grep -v __tests__` prints nothing.
- [ ] Add `<input type="date" />` to any web component temporarily: `cd apps/web && npm run test:unit -- --testPathPattern native-date-input` fails naming the file. Revert.

## §12 — Help

- [ ] Help → search **"invalid date"**: **"A date field says Enter a date"** ranks in the top results, under Troubleshooting, with its cause and fix.

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / connector / entity / record ids):
