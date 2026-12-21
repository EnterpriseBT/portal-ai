# EXACT_DECIMALS_CURRENCY_UNITS — Smoke Suite

Manual smoke test for [#1349](https://github.com/EnterpriseBT/portal-ai/issues/1349): exact decimal numbers, per-column decimal places and units (currencies, built-in units, org units, and rates), Settings → Units, and units in `sql_query`, tables and charts. **Branch under test:** `feat/1349-exact-decimals-currency-units` (PR [#1415](https://github.com/EnterpriseBT/portal-ai/pull/1415)).

Run **§Preflight** once. After that the sections are independent, except that §4–§8 use the **Leases** entity built in §3.

**Tags.** Untagged steps can be walked by `/smoke-walk` in a browser. `— manual` steps need a human (visual judgment, a real vendor account, or an LLM whose choice varies). `— backend` steps are checked in `db:studio`, psql or an in-page API probe.

Filing bugs: open an issue against `EnterpriseBT/portal-ai` with type `Bug`, and link this file's section in the issue body (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1349-exact-decimals-currency-units && git pull --ff-only`
- [ ] `npm install && npm run build -w packages/core && npm run build -w packages/spreadsheet-parsing`. New core exports include `decimal.util`, `number-display.util`, `NumberText` and the units registry, and the dev servers read core's built `dist`.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`. Migration `0161_exact-decimals-units` creates the `units` table and adds four columns to `column_definitions`: `scale`, `unit_currency`, `unit_builtin` and `unit_org_unit_id`. It then maps number formats to scale and unit, and validates the CHECKs. It should apply without error.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`), and the API log shows no errors at startup.

### Fixtures

- [ ] **Owner identity:** the e2e owner (`npm run e2e:auth`) in an org whose tier has the `data_query` and `visualize` packs on its station.
- [ ] **Member identity without `org.write`:** the e2e member fixture (`e2e:use member`). For §2's read-only step, give it the column-definition create rule. For §3's inline add, check whether it already has that rule.
- [ ] **`leases.csv`:** save this file locally for §3. `Desks` is deliberately unitless, and the `Rent / sq ft` header names a unit.

  ```csv
  Lease,Rent / sq ft,Monthly rent,Desks,Share
  A-100,12.345,10000.10,12,0.1
  B-200,12.355,2500.20,8,0.2
  C-300,"$1,234.5",1.005,4,0.125
  D-400,32.5,0.30,1,0.0
  ```

### Reset between runs

- [ ] Delete the **Leases** connector instance. Then delete the `Rent (USD / sq ft)` column definition and the `desk`/`desks` org units created in §2–§3. Delete each unit only after the columns that use it, since an in-use unit refuses to delete.

---

## §1: The migration applies, and system columns carry places and units (AC 7)

app-dev and prod hold no real orgs (confirmed 2026-12-21), so preserving existing number formats is not walked here. Migration 0161's data mapping is still pinned by `exact-decimals-migration.integration.test.ts`. This section checks only that the migration applies and that seeded columns are right.

- [ ] **System columns** — backend. Run `SELECT key, scale, unit_currency, unit_builtin, canonical_format FROM column_definitions WHERE system AND type = 'number' AND organization_id = '<org>'`. Expect:
  - `integer` 0/—;
  - `decimal` 2/—;
  - `percentage` 2/`percent`;
  - `currency` 2/`USD`;
  - `quantity` 0/—;
  - `canonical_format` NULL on every row.

## §2: Settings → Units (AC 5)

- [ ] As owner, go to **Settings** and open the **Units** tab (`/settings?tab=units`). With no org units, it reads: "You haven't added any units. The built-in units below and every currency are always available to number columns." The built-in list shows Square feet (sq ft), Square metres (m²), Acres, Hours, Days, Full-time equivalents, Seats, Percent, Kilograms, Pounds, Kilometres and Miles.
- [ ] Click **Add unit** and fill in Name "Desks", Key "desks", Shown after values "desks", then click **Add unit**. Expect:
  - the toast "Unit added";
  - a row "Desks · desks" in the list.
- [ ] **Edit Desks:** change Shown after values to "desk". Expect:
  - the Key field is read-only, with the helper "A unit's key can't change.";
  - after saving, the toast "Unit saved" and the row showing "desk".
- [ ] **Reserved key:** Add unit with Key "usd", then again with Key "sqft". Each is refused inline with a reserved-key error, and the dialog stays open.
- [ ] **Taken key:** Add unit again with Key "desks". It is refused inline as taken.
- [ ] **Read-only view:** switch to the member without `org.write` and open Settings → Units. Expect:
  - the list is visible;
  - no rename or delete actions are offered;
  - Add unit shows only if the member has the column-definition create rule.
- [ ] **API refuses the member** — backend, using an in-page fetch with the member token:
  - `PATCH /api/units/<desks id>` with `{ "label": "x" }` → `403`;
  - `DELETE /api/units/<desks id>` → `403`.
- [ ] **Another org's unit:** with an id from another org, `PATCH /api/units/<id>` and `DELETE` → `404 UNIT_NOT_FOUND` — backend.

## §3: Number column settings, the unit picker and inline add (AC 5, 3)

- [ ] As owner, go to **Column Definitions** and click **Create**, with Type **Number**. Expect:
  - the canonical-format select is **gone**;
  - **Decimal places** appears, with the helper "Values are rounded to this many places when they're saved, ties to the nearest even digit." and an "Exact, as given" option;
  - a **Currency** field and a **Unit** field appear, with an **Add** button beside Unit; each unit option says whether it's "Built-in" or "Your organization's".
- [ ] Create **Rent** with key `rent_sqft`, Decimal places 2, Currency **USD**, Unit **Square feet (sq ft)**. Save. The column's page shows its unit as `USD / sq ft`.
- [ ] Create **Seat count**, Decimal places 0. In the unit picker, click **Add** (plus icon) and add org unit "Workstations", key `workstation`, suffix "ws".
  - The new unit is selected at once.
  - It appears in Settings → Units.
- [ ] As the member *with* the column-definition create rule, repeat the inline add with key `pod`. It succeeds. With **no** create rule, no Add button is shown.
- [ ] **Upload the file.** Connectors → File upload → upload `leases.csv`. Name the entity **Leases** and map:
  - `Rent / sq ft` → Rent;
  - `Monthly rent` → the system `currency` column;
  - `Desks` → Seat count;
  - `Share` → the system `decimal` column.
  - Commit.
- [ ] **Recommender** — manual. On the mapping step, the recommender proposes **Rent (USD / sq ft)** for `Rent / sq ft`, and proposes no new column definitions. Its choice varies by model, so a miss is a note, not a failure.

## §4: Exact storage, half-even rounding (AC 1, 2)

- [ ] Records → Leases. **Rent** shows:
  - A-100 `$12.34 / sq ft`;
  - B-200 `$12.36 / sq ft`;
  - C-300 `$1,234.50 / sq ft`;
  - D-400 `$32.50 / sq ft`.
  These are half-even: `12.345` → `12.34` and `12.355` → `12.36`.
- [ ] **Monthly rent:** C-300's `1.005` shows `$1.00` (half-even, not `$1.01`).
- [ ] **Record API** — backend, using an in-page `GET /api/entity-records?connectorEntityId=<leases>`. In `normalizedData`:
  - number values are **strings**, `"12.34"` and `"0.1"`;
  - none is a JS number, so there is no `0.30000000000000004` anywhere.
- [ ] **Record edit:** edit A-100 and set Rent to `7.125`. Expect:
  - the field is a text input with a `/ sq ft` style end adornment;
  - after saving, it shows `$7.12 / sq ft` (half-even);
  - typing `abc` is refused with "Must be a valid number".
- [ ] **Agent write:** prompt "Set lease B-200's rent per square foot to 9.995." After the tool call, B-200 shows `$10.00 / sq ft`.
- [ ] **Sync path** — manual. With a Google Sheets connector, map a column to a scale-2 number definition and put `2.675` in a cell. After sync, the record shows `2.68`. This needs a real Google account.

## §5: Display everywhere (AC 3)

- [ ] **Record detail:** open B-200. Rent reads `$10.00 / sq ft` (or `$12.36 / sq ft` if §4 was skipped), Seat count reads `8 ws`, and Share reads `0.20`.
- [ ] **Locale** — manual. Set the browser locale to `de-DE` and reload Records. Rent reads `12,34 $ / sq ft` or the locale's equivalent, with German separators.
- [ ] **Agent table:** prompt "Show me every lease with its rent per square foot as a table." Expect:
  - the in-turn table's Rent cells show `$… / sq ft`;
  - after reload, the persisted table renders the same way.
- [ ] **Computed column in a table:** prompt "Show the year each lease was created and the lease name." The year column reads `2026`, not `2,026`.
- [ ] **D3 chart** — manual for the visual check. Prompt "Chart rent per square foot by lease as a bar chart." The value axis ticks are formatted like `$12.50 / sq ft`, and the bars are the right heights.

## §6: `sql_query` sums and units (AC 1, 4)

- [ ] Prompt "What is the exact total of the Share column across all leases?" Expect:
  - the answer is **0.42** (0.10 + 0.20 + 0.12 + 0.00), exactly: Share is a 2-place column, so C-300's `0.125` is stored as `0.12`;
  - the tool result's row value is `"0.42"`.
- [ ] Prompt "What's the total monthly rent?" Expect:
  - the total is exact;
  - the tool result's `numberColumns` gives the summed column `unit: null`, because a calculated value carries no unit;
  - the answer names USD only because `_meta_columns` says the source column is USD. The platform labels nothing it calculates.
- [ ] Prompt "Using sql_query, add rent per square foot to monthly rent for each lease." Expect:
  - an exact result;
  - **not refused**;
  - the result column has `unit: null`, with no guessed unit and no warning that the units differ.
- [ ] Prompt "Which columns does Leases have, and what units are they in?" `_meta_columns` reports `Rent` as `USD / sq ft` with scale 2, `Seat count` as `ws` with scale 0, and `Share` with scale 2 and no unit.

## §7: Changing a populated column's places or unit (AC 6)

- [ ] **Change the places.** Column Definitions → Rent → Edit, and set Decimal places from 2 to 1. Expect:
  - a confirmation opens titled "This changes the column everywhere it's used";
  - it names 1 entity and 4 records;
  - it says stored values will be re-checked from their source.
- [ ] Confirm. Expect:
  - the toast "Decimal places saved. Stored values are being re-checked.";
  - after the revalidation job completes, Records → Leases shows A-100 `$7.1 / sq ft` (from `7.125`) and B-200 `$10.0 / sq ft`.
- [ ] **Writes refused while it runs** — backend. Hold the revalidation in flight by holding a lock on its `er__` wide table from psql (`BEGIN; LOCK TABLE "er__<leases id>" IN ACCESS EXCLUSIVE MODE;`). While it is held:
  - editing a Leases record is refused with `409`;
  - the UI shows the job-lock state.
  - Release the lock afterwards.
- [ ] **Busy entity warning** — backend. Start another job on Leases (for example a sync), then change the places again. Expect:
  - the toast is a **warning**: "Decimal places saved, but 1 entity was busy with another job and not re-checked. Revalidate their records from the entity page once it finishes.";
  - the PATCH response's `revalidation.pendingEntityIds` holds Leases.
- [ ] **Change the unit.** Edit Rent and change the currency USD → EUR. Expect:
  - the confirmation names both units ("USD / sq ft" → "EUR / sq ft");
  - it says values are relabelled, **not converted**;
  - confirm, then: no revalidation job starts (check the Jobs list), and values show `€… / sq ft` with the same digits.
- [ ] **Column not mapped anywhere:** edit Seat count's unit *before* mapping it, or on a fresh column. It saves with no confirmation step.

## §8: Deleting an in-use unit (AC 5)

- [ ] Settings → Units → **Delete Workstations**. The delete is refused, with:
  - "Workstations is used by columns. Change their unit first." (`UNIT_IN_USE`);
  - "Used by" naming **Seat count**.
- [ ] Make Seat count unreadable to the member, then as the member delete Workstations — backend, or with a member given `org.write` for this step. Expect:
  - the refusal says "and 1 more you can't see" instead of naming the column;
  - nothing about the hidden column's records is shown.
- [ ] Change Seat count's unit to none, then delete Workstations. Expect:
  - the toast "Unit deleted";
  - the row disappears.

## §9: Retired mapping formats

- [ ] Connector entity Leases → field mapping for `Monthly rent` → Edit, and set format to `currency`. Save is refused with "Set decimal places on the column instead." Then try `precision:3`: it gets the same refusal.
- [ ] Format `eu` saves. Format `,` saves.
- [ ] **Agent tool:** prompt "Set the Monthly rent mapping's format to currency." The tool is refused with the same message, and the agent relays it.

## §10: Error and edge cases

- [ ] **Too many digits:** add a record to Leases with Monthly rent `12345678901234567890123456789` (29 integer digits). The record is saved with the validation error "Number has more than 28 digits before the decimal point"; it does not fail silently.
- [ ] **Huge exponent:** Monthly rent `1e999999999` returns an error at once ("Expected a number" or the 28-digit message). The API stays responsive, with no long pause and no error in its log.
- [ ] **Tiny value:** Monthly rent `1e-200` gives the error "Number has more than 100 digits after the decimal point".
- [ ] **Text that looks like a number:** in a text column holding `02134` and `2134`, filtering a records query for `2134` returns only `2134`.
- [ ] **Column with another org's unit:** `POST /api/column-definitions` with `unitOrgUnitId` set to another org's unit id → `400 COLUMN_DEFINITION_UNIT_UNKNOWN` — backend.
- [ ] **Org reset or delete:** after `portalai org reset`, or deleting a throwaway org, it has no rows left in `units` — backend, `--env local` only.

## §11: Help content

- [ ] Help → search "set a currency". The glossary entry **Unit** is the top hit, and its example shows `$32.50 / sq ft`. It links to Settings → Units.
- [ ] Help → search "decimal places". **Decimal Places** is found and links to Column Definitions. It mentions half-even rounding and 28 + 12 digits.
- [ ] Help → FAQ "My data mixes currencies. How do I total it?": the answer says units never convert, with one unit per column.
- [ ] Help → Troubleshooting has the three new entries:
  - "Set decimal places on the column instead";
  - "A total or chart shows no unit";
  - "more than 28 digits".
- [ ] Help → Version history (unreleased build) shows the release note mentioning Settings → Units — manual, if unreleased notes aren't rendered locally.

## §12: Storybook sign-off matches what shipped (AC 8) — manual

- [ ] `npm run storybook` (web :7007, core :7006). Compare each signed-off story with the shipped screen:
  - UnitPicker, NumberColumnSettings and ColumnNumberChangeConfirm (§3, §7);
  - UnitsTab, UnitDialog and DeleteUnitDialog (§2, §8);
  - NumberText (§4–§5).
  Note any drift in layout or copy.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/entity/column definition/unit/job ids):
