# fiscal-calendar-period-sets — Smoke Suite

Manual smoke test for [#1350](https://github.com/EnterpriseBT/portal-ai/issues/1350): an organization's fiscal year and its own period sets (fiscal quarters and months, 4-4-5 retail calendars, sprint cycles, dated lists) under **Settings → Calendar**, and the assistant resolving named periods through `period_lookup`. **Branch under test:** `feat/1350-fiscal-calendar-period-sets` (PR [#1399](https://github.com/EnterpriseBT/portal-ai/pull/1399)).

Run **§Preflight** once. §1–§3 build on each other (one org's calendar, in order); §4–§9 are independent after §3. Steps tagged `— manual` need a human; `— backend` need psql or `db:studio`; the rest are `/smoke-walk`-eligible.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1350-fiscal-calendar-period-sets && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (new models, contracts, `DateField`; the dev servers read core's dist)
- [ ] `cd apps/api && npm run db:migrate && cd ../..` applies `0158_period-sets.sql` (tables `period_sets`, `period_set_periods`, `period_set_references`). `npm run dev` seeds but doesn't migrate.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000)

### Fixtures

- [ ] Signed in as the e2e **owner** (has `org.write`) in the e2e org.
- [ ] The e2e **member** identity (no `org.write`) is available for §7 (`e2e:use member`).
- [ ] The org's timezone is known (Settings → Organization); "today" below means today in that timezone.

### Reset between runs

- [ ] `psql`: `DELETE FROM period_set_references WHERE organization_id = '<org>'; DELETE FROM period_sets WHERE organization_id = '<org>';` (periods cascade). — backend

## §1 — The Calendar tab and the built-ins

- [ ] Open `/settings?tab=calendar`. The **Calendar** tab is selected; the Fiscal year select reads **Calendar year**; the table lists Calendar year, Calendar quarter and Calendar month, each with a **Built-in** chip and a monospace key (`calendar_year`, `calendar_quarter`, `calendar_month`).
- [ ] Calendar year carries the **Fiscal year** chip.
- [ ] **View periods of Calendar quarter** opens a dialog for this year: the status line reads "4 periods overlap <year>", rows `<year> Q1` … `<year> Q4`, the current quarter has a **Current** chip, Length reads "3 months". No request to `/periods` is made (Network panel).
- [ ] Previous year / Next year move the year and the status line follows; away from this year, **This year** returns.

## §2 — The fiscal year (AC: whole-year sets only; label; moving it)

- [ ] **Add period set → Start from: Fiscal year.** Name "Fiscal year", Starts on February 1 (Start month 2, Start day 1), Period length 12 months, "This is our fiscal year" ticked. The preview shows `FY2027` running 1 Feb 2026 – 31 Jan 2027. Save.
- [ ] A "Period set added" toast; the row shows the **Fiscal year** chip, and the Fiscal year select reads **Fiscal year**.
- [ ] Settings → Activity has *Added the period set "Fiscal year" as the fiscal year*.

## §3 — Fiscal quarters follow it (AC 1)

- [ ] **Add period set → Start from: Fiscal quarters**, name "Fiscal quarters". Starts reads "With the fiscal year"; the "Name each fiscal year by" field is hidden. Save.
- [ ] View periods → year 2026: `FY2026 Q4` ends 31 Jan 2026, `FY2027 Q1` runs 1 Feb – 30 Apr 2026, then Q2 1 May – 31 Jul, Q3 1 Aug – 31 Oct, Q4 1 Nov 2026 – 31 Jan 2027.
- [ ] Edit "Fiscal year": "Name each fiscal year by" → the year it starts in. Save. Fiscal quarters' 1 Feb – 30 Apr 2026 is now `FY2026 Q1`.
- [ ] Edit "Fiscal quarters": "This is our fiscal year" is disabled, with the reason that only whole years with a start of their own can be the fiscal year.
- [ ] Edit "Fiscal year" to start on July 1 (Start month 7). Save. Fiscal quarters' periods move in the same save: `FY2026 Q1` now runs 1 Jul – 30 Sep 2026 (named by the year it starts in).
- [ ] Portal, with the station under test: "What are the dates of Q1 of FY2027 in our fiscal quarters?" The agent calls `period_lookup` (tool chip) and answers 1 July – 30 September 2027, not January–March.

## §4 — A 4-4-5 retail calendar (AC 2)

- [ ] **Add period set → Start from: Retail 4-4-5 calendar.** Year ends on Saturday, Rule nearest, Month January; Weeks per period 4-4-5. Save as "Retail calendar".
- [ ] View periods → 2023: P1 runs 29 Jan – 25 Feb 2023 (4 weeks), P2 26 Feb – 25 Mar (4 weeks), P3 26 Mar – 29 Apr (5 weeks).
- [ ] The 53-week year: the year's last period, `FY2024 P12`, runs 24 Dec 2023 – 3 Feb 2024 and its Length reads "6 weeks" (the 53rd week joins the last period). The next period, `FY2025 P1`, starts 4 Feb 2024.
- [ ] Edit it: Weeks per period → Custom…, "4,4,4" refuses with the message that the pattern must divide 52 weeks.
- [ ] Fiscal year select: "Retail calendar" isn't offered as a choice (not a year set). Make a 52-week year set ("Retail year", Year ends Saturday nearest January, Custom weeks "52"): choosing it is **disabled** while Fiscal quarters follows, with the reason that a set of months follows the fiscal year and a year of weeks can't place it.

## §5 — Sprints and a goal window side by side (AC 3)

- [ ] **Start from: Two-week sprints**: First period starts defaults to today; set 2025-01-06. Save as "Sprints". The calendar picker opens on the start date for Ends (optional).
- [ ] **Start from: Custom list**, name "Goal", one period "Spring goal" 15 Mar 2025 – 14 Sep 2025, via the date picker (type the digits and pick from the calendar once each). Save.
- [ ] Add a second period overlapping the first (1 Sep – 30 Sep 2025): Save refuses with a message naming both periods.
- [ ] Portal: "Which periods does 1 June 2025 fall in?" The agent calls `period_lookup` and names the built-ins, the fiscal quarter, the sprint containing it, and "Spring goal".
- [ ] Portal: "When is Sprint 12?" answers 9 June – 22 June 2025.

## §6 — Marking and deleting the fiscal year (AC 4)

- [ ] Fiscal year select → Calendar year: a confirm dialog "Make Calendar year your fiscal year?" names the sets that follow it. **Change fiscal year**: the select reads Calendar year, the toast says "Fiscal year changed", Activity reads *"Fiscal year" is no longer the fiscal year*. Fiscal quarters now runs January–March.
- [ ] Choose "Fiscal year" again and confirm. Then **Delete "Fiscal year"**: refused; "Used by" names "Fiscal quarters" (as a period set line, no link), Delete is held with "Remove these uses first".
- [ ] Delete "Fiscal quarters", then delete "Fiscal year": succeeds; the select falls back to **Calendar year**, and View periods on "Sprints" shows sprints labelled by calendar fiscal years (Activity *Deleted the period set "Fiscal year"*).

## §7 — Read-only for members without org.write (AC 6)

- [ ] As the e2e **member**, open `/settings?tab=calendar`: the tab shows; no Add period set; no Edit or Delete on any row; the Fiscal year select is read-only; View periods works.
- [ ] As the member, `PATCH /api/organization/period-sets/<id>` from the page (in-page fetch with the session token) answers `403 PERMISSION_DENIED`, "You don't have permission …" naming no role.

## §8 — A set in use (AC 5) — backend

- [ ] Create a pin (any portal result) and a view. In psql insert `period_set_references` rows naming "Goal" from both (`referrer_type` `pin` / `curated_view`, the org's id). — backend
- [ ] Delete "Goal" as the owner: refused; "Used by" links the pin (`/portal-results/<id>`) and the view (`/views/<id>`); Delete is held.
- [ ] As the member, who can't read that view: the refusal names the pin only if readable and reads "and 1 more you can't see" (or "N items you can't see").
- [ ] Soft-delete the pin and the view (UI delete), then delete "Goal": succeeds (no 500).

## §9 — Help, docs and sign-off surfaces (AC 7, 8)

- [ ] Help → Glossary: *Fiscal Year* and *Period Set* exist and link to **Settings → Calendar**.
- [ ] Help search "financial year", "retail calendar" and "period set in use" each find the new entries in the top three.
- [ ] Help → FAQ "How do I set my fiscal year?" and Troubleshooting "A period set can't be deleted" read as shipped.
- [ ] Product has signed off the Storybook stories (CalendarTab, PeriodSetEditorDialog, DeletePeriodSetDialog, FiscalYearMarker, PeriodSetPeriodsDialog, ConfirmFiscalYearDialog, DateField), and the shipped screens in §1–§6 match them. — manual
- [ ] The date picker in both themes: the calendar popup is legible and today is marked. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / period set ids / portal id):
