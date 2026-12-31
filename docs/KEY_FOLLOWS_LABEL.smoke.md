# KEY_FOLLOWS_LABEL — Smoke Suite

Manual smoke test for [#1481](https://github.com/EnterpriseBT/portal-ai/issues/1481) — in every create form with a label (or name, or source field) and a key, the key now fills in from the label as the user types, stops following once the user edits it, and follows again after the user clears it. One derivation (`labelToKey`, accents folded: "Café" → `cafe`) serves all nine forms and the sheet-entity keys a spreadsheet import proposes. Pivot-axis and cell-value bindings show their key read-only, from the name. **Branch under test:** `feat/1481-key-follows-label` (PR not opened yet).

Run **§Preflight** once. Every section after it is independent. Steps are agent-walkable unless tagged `— manual` (a human must walk it) or `— backend` (a test run or code check outside the browser). Data a step creates is named `smoke_1481 …` (key `smoke_1481_…`); §Reset removes it.

This is a feature, so there is no Regression proof.

---

## Preflight

### Environment

- [ ] `git checkout feat/1481-key-follows-label && git pull --ff-only` (or the worktree at `.claude/worktrees/1481-key-follows-label`)
- [ ] `npm install && npm run build --workspace=packages/core` — core gains `labelToKey`, `KEY_PATTERN` and `suffixReservedKey`; web reads core's dist. No migration.
- [ ] `npm run dev` (or, in a worktree, `npm run worktree:up -- --e2e` then `npm run dev:agent`) boots cleanly; `npm run worktree:check` names this checkout.
- [ ] Signed in as the e2e owner, in the `e2e-fixture` org (enterprise tier).

### Fixtures

- [ ] A small workbook for §8–§10: `smoke_1481.xlsx` with two tabs — `Café Sales` (a header row `Region, Month, Amount` and 3 data rows) and `Pivot` (a crosstab: `Region` down column A with `North`, `South`; months `Jan`, `Feb`, `Mar` across row 1; numbers in the body).
- [ ] An entity to map onto for §3: the `smoke_1481 Café Orders` entity §1 creates (or any existing entity).

### Reset between runs

- [ ] Delete what the walk created: entities `smoke_1481_cafe_orders` and `cafe_sales` (or the key the import gave it), column definition `smoke_1481_cafe_amount`, its field mapping, view `smoke_1481_cafe_view`, period set `smoke_1481_team_sprints`, unit `smoke_1481_desk_seats`, and any file-upload connector instance named after `smoke_1481.xlsx`.

---

## §1 — Entity (Entities → Create Entity) · form 1

- [ ] Open **Entities** → **Create Entity**. The dialog "New Entity" opens with focus in **Label**; **Label** comes before **Key** in the form.
- [ ] Type `smoke_1481 Café Orders` one character at a time, without leaving the field. After each keystroke **Key** shows the derivation of the text so far (after `smoke_1481 Caf` it reads `smoke_1481_caf`; at the end `smoke_1481_cafe_orders`). Key's helper text reads "Filled in as you type; edit to choose your own."
- [ ] Edit **Key** to `smoke_1481_orders`, then add ` X` to the label. **Key** stays `smoke_1481_orders`; its helper text becomes `e.g. "customer_orders"`.
- [ ] Clear **Key**, then type `Y` at the end of the label. **Key** fills again: `smoke_1481_cafe_orders_xy`.
- [ ] Cancel, then open **Create Entity** again. Both fields are empty, and typing `2024 Café Sales` gives `f_2024_cafe_sales` (following again).
- [ ] Set the label to `smoke_1481 Café Orders` (key `smoke_1481_cafe_orders`), pick any connector instance, **Create**. The new entity's detail page shows key `smoke_1481_cafe_orders`.
- [ ] Open the entity's **Edit** dialog and change its label. The key does not change (edit dialogs don't derive).
- [ ] From a connector instance's page, **Create Entity** opens the same dialog: typing `smoke_1481 Café Orders` shows `smoke_1481_cafe_orders` (cancel without creating).

## §2 — Column definition (Column Definitions → Create Column Definition) · form 2

- [ ] Open **Column Definitions** → **Create Column Definition**. Focus is in **Label**; **Label** comes before **Key** (previously Key came first and had focus).
- [ ] Type `smoke_1481 Café Amount`. **Key** reads `smoke_1481_cafe_amount`, updating on each keystroke; helper "Filled in as you type; edit to choose your own."
- [ ] Edit **Key** to `smoke_amt`, change the label to `smoke_1481 Amount`. **Key** stays `smoke_amt`; helper becomes `e.g. customer_name`.
- [ ] Clear **Key**, type ` 2` on the label. **Key** fills: `smoke_1481_amount_2`.
- [ ] Cancel and reopen: empty fields, following again (`Revenue (USD)` → `revenue_usd`).
- [ ] Create with label `smoke_1481 Café Amount`, Type `number`. The detail page shows key `smoke_1481_cafe_amount`.

## §3 — Field mapping (a column definition → Field Mappings → Create) · form 8

- [ ] On `smoke_1481_cafe_amount`'s detail page, **Create** a field mapping. The dialog "New Field Mapping" opens; **Source Field** comes before **Normalized Key** (first focus stays on the Connector Entity picker, as signed off in the plan's slice 3 record).
- [ ] Pick connector entity `smoke_1481 Café Orders`, type Source Field `smoke_1481 Ünïcödé Field`. **Normalized Key** reads `smoke_1481_unicode_field`, updating on each keystroke.
- [ ] Edit **Normalized Key** to `amount_src`, change the Source Field. The key stays `amount_src`. Clear it and type on the Source Field: it follows again.
- [ ] Cancel and reopen: following again. Create the mapping with Source Field `Amount` → key `amount`; the mappings list shows `amount`.

## §4 — View (Views → Create View) · form 3

- [ ] Open **Views** → **Create View**, pick entity `smoke_1481 Café Orders`. **Label** comes before **Key**; Key's helper reads "Filled in as you type; edit to choose your own."
- [ ] Type label `smoke_1481 Café View`. **Key** reads `smoke_1481_cafe_view`.
- [ ] Change the label to `Source ID`. **Key** reads `source_id_view` (the reserved `source_id` gets `_view`).
- [ ] Edit **Key** to `my_view`, change the label: key stays `my_view`, helper "The queryable name for this view (unique per organization)." Clear it and type on the label: it follows again.
- [ ] Cancel and reopen: following again. Save with label `smoke_1481 Café View`; the view's page shows key `smoke_1481_cafe_view`.
- [ ] Edit that view ("Edit View") and change its label to `smoke_1481 Renamed`. No key field changes; after Save the key is still `smoke_1481_cafe_view`.

## §5 — Period set (Settings → Calendar → Add period set) · form 7

- [ ] Open **Settings → Calendar → Add period set**. Focus is in **Name**; **Name** comes before **Key**. Key's helper starts "Filled in as you type; edit to choose your own."
- [ ] Type `smoke_1481 Team Sprints`. **Key** reads `smoke_1481_team_sprints`.
- [ ] Clear the name and key, then choose **Start from → Two-week sprints**. Name fills `Sprints` and Key `sprints`.
- [ ] Set the name to `Fiscal year`. **Key** reads `fiscal_year_set`. Name `2024 Plan` gives `f_2024_plan`.
- [ ] Edit **Key** to `my_set`, change the name: key stays `my_set`, helper "How queries and the assistant name this set. It can't change later." Clear it and type on the name: it follows again.
- [ ] Cancel and reopen: following again. Save `smoke_1481 Team Sprints` (two-week sprints preset fields); the list shows key `smoke_1481_team_sprints`.
- [ ] Edit it (`Edit smoke_1481 Team Sprints`) and rename it to `smoke_1481 Sprints 2`. There is no key field; after Save the key is still `smoke_1481_team_sprints`.

## §6 — Unit (Settings → Units → Add unit) · form 4

- [ ] Open **Settings → Units → Add unit**. The fields are in the order **Name**, **Key**, **Shown after values**, with focus in **Name**.
- [ ] Type `smoke_1481 Desk Seats`. **Key** reads `smoke_1481_desk_seats`; helper starts "Filled in as you type; edit to choose your own."
- [ ] Edit **Key** to `seats`, change the name: key stays `seats`, helper "The name queries and formulas use. It can't change later." Clear it and type on the name: it follows again.
- [ ] Cancel and reopen: following again. Add `smoke_1481 Desk Seats` (key `smoke_1481_desk_seats`, shown after `desks`).
- [ ] Edit it (`Edit smoke_1481 Desk Seats`): **Key** is disabled with "A unit's key can't change."; renaming to `smoke_1481 Seats` leaves it `smoke_1481_desk_seats`.

## §7 — REST endpoint (Connectors → Catalog → REST API → Endpoints → Add endpoint) · form 5

- [ ] Start the REST API connector workflow and reach the Endpoints step; **Add endpoint**. **Entity label** comes before **Entity key**, with focus in **Entity label**.
- [ ] Type `smoke_1481 Users`. **Entity key** reads `smoke_1481_users`, with helper "Filled in as you type; edit to choose your own."
- [ ] Edit **Entity key** to `2024_sales` and leave the field. It shows "Use lowercase letters, numbers and underscores, starting with a letter". Change it to `f_2024_sales`: the error goes.
- [ ] Clear the key and type on the label: it follows again. Cancel, **Add endpoint** again: following again.
- [ ] Add an endpoint (label `smoke_1481 Users`, path `/users`, GET), then edit it ("Edit endpoint") and change the label: the key stays `smoke_1481_users`. Cancel the workflow without creating the connector.

## §8 — New entity in the region editor (file upload → draw a region → Create new entity) · form 6

- [ ] **Connectors → Catalog → File Upload → Connect**, upload `smoke_1481.xlsx`, draw a region on `Café Sales`, choose **+ Create new entity**. The "Create new entity" dialog has focus in **Label**, before **Key**.
- [ ] Type `smoke_1481 Café Deals`. **Key** reads `smoke_1481_cafe_deals`; helper "Stable identifier used by code and integrations. Filled in as you type; edit to choose your own."
- [ ] Edit **Key** to `deals`, change the label: key stays. Clear it and type on the label: it follows again.
- [ ] Cancel and reopen the dialog: following again.

## §9 — Bindings in the review step (pivot axis / cell value read-only; column editable) · form 9

- [ ] Continue the §8 import on the `Pivot` tab: draw the crosstab, **Interpret**, open the review step. Open a pivot axis binding: **Axis name** has focus; **Normalized key** is read-only with helper "Comes from the name, and changes when the name does."
- [ ] Type the axis name `Café Month`. **Normalized key** reads `caf_month` (the import's own derivation; spec-accepted difference from the forms' `cafe`). Typing into the key field changes nothing.
- [ ] Clear the axis name. It shows "Name is required." and **Apply** does nothing (the popover stays open; the binding is unchanged).
- [ ] Open a cell-value binding: **Field name** + read-only key, same behaviour (`Amount Total` → `amount_total`).
- [ ] Open a column binding (a header-row field from `Café Sales`): its **Normalized key** is editable with "Defaults to the normalised source name ("…"). Edit to override."
- [ ] Apply a pivot axis name `Café Month`, commit the import, and open the created entity: it has a field with key `caf_month` — manual if the import can't be committed in the walk.

## §10 — Sheet entity keys (spreadsheet import)

- [ ] Commit the §8 import with the `Café Sales` tab's region bound to its staged sheet entity (the picker shows `Café Sales — new`). The created entity's key is `cafe_sales` (or `smoke_1481_cafe_sales` when the workbook name is prefixed because `cafe_sales` is taken).

## §11 — Same label, same key, everywhere

- [ ] Type `2024 Café Sales` as the label/name/source field in forms 1–8 (cancel each). Every key reads `f_2024_cafe_sales`, except: a period set named `Fiscal year` / a view labelled `Source ID` (reserved suffixes, §4/§5), and a binding name (`f_2024_caf_sales`, §9).
- [ ] Type `!!!` as the label in Create Entity: **Key** is empty, and on Create the required error shows on Key; nothing is created.

## §12 — Taken key

- [ ] Units: **Add unit** with name `smoke_1481 Desk Seats` again (key `smoke_1481_desk_seats`, taken). The conflict error shows (`UNIT_KEY_TAKEN`). Edit **Key** to `smoke_1481_desk_seats_2` in place, without closing the dialog: the banner stays until the next submit (the dialog's error resets only when it opens, as on `main`; follow-up #1498), and Add then succeeds (delete it after).
- [ ] Period sets: **Add period set** with name `smoke_1481 Team-Sprints` (a different name, so the name check doesn't answer first) and key `smoke_1481_team_sprints` (taken). The conflict error shows (`PERIOD_SET_KEY_TAKEN`). Edit **Key** in place: the banner stays until the next submit, which then succeeds (delete it after).
- [ ] Entity and column definition with a taken key (`smoke_1481_cafe_orders`, `smoke_1481_cafe_amount`) — **blocked on #1484** (a taken key returns a 500 today); walk once #1484 has merged. Not a mismatch for this PR. — manual

## §13 — Guard and replay — backend

- [ ] `cd apps/web && npm run test:unit -- --testPathPattern label-key-form.guard` passes; a scratch component with `label="Key"` and no `useLabelKey` makes it fail (delete it after). — backend
- [ ] `packages/spreadsheet-parsing` has no diff on the branch (`git diff origin/main...HEAD --stat -- packages/spreadsheet-parsing` is empty), so a replayed plan derives the keys it did before. — backend

## §14 — Storybook sign-off — manual

- [ ] Product's sign-off of all nine forms' stories is recorded in `docs/KEY_FOLLOWS_LABEL.plan.md` (slice 3, 2026-12-30) and the four binding stories' re-sign-off (slice 4, 2026-12-30). Nothing to redo unless the stories changed since. — manual
- [ ] The release note (`release-notes/unreleased/1481-key-follows-label.md`, `kind: update`) reads right in Help → Version history once compiled. — manual

---

## Sign-off

- [ ] §1–§11 verified (agent evidence reviewed or walked by hand)
- [ ] §12 units + period sets verified; entity + column definition recorded as blocked on #1484
- [ ] §13–§14 confirmed
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

```
**Section:** §<X> — <name>
**Step:** <which step>
**Expected:** <what this doc says>
**Got:** <observed value, screenshot>
**Repro:** <form, exact typed text, order of edits>
**Identifiers:** <org / entity / view / period set ids>
```
