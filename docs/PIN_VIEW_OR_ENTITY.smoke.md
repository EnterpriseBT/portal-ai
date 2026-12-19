# PIN_VIEW_OR_ENTITY — Smoke Suite

Manual smoke test for [#1389](https://github.com/EnterpriseBT/portal-ai/issues/1389): pin a saved view or an entity from its page, without the assistant. Such a pin shows its source's rows live, names its source, survives the source's deletion with a notice, and, run as each viewer, shows each reader the pinned view's rows within a view of their own. **Branch under test:** `feat/1389-pin-view-or-entity` (PR [#1400](https://github.com/EnterpriseBT/portal-ai/pull/1400)).

Run **Preflight** once. Each section after it is independent unless it says otherwise. Steps tagged `— manual` need a human (judgment, or a second identity's real sign-in). Steps tagged `— backend` are API or database probes outside a browser walk. `/smoke-walk` can walk everything else.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1389-pin-view-or-entity && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`. The contracts changed (`PinSourceBody`, the pin's `source*` fields, the nullable viewer-source choice), and the dev servers read core's dist.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`. This applies migration **0159_pin-sources**: `station_id` becomes nullable, `curated_view_id` and `connector_entity_id` are added, and `portal_results_one_source_chk` is added. `npm run dev` seeds but doesn't migrate, and without 0159 every pin list answers 500.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
- [ ] The e2e sessions are fresh: `npm run --workspace @portalai/e2e e2e:auth:all` (owner, admin, member).

### Fixtures

The `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:seed`) has no demo dataset. Build the rest as the **owner**, labelled `smoke-1389` so it's easy to clean up. By default the member reads no entity in this org, which is what §4 relies on.

| Alias | What | How |
|---|---|---|
| **Customers** | Upload `apps/api/fixtures/demo/customers.csv` as a CSV connector named "smoke-1389 customers". It is 400 rows with 8 columns (customer_id, name, segment, region, signup_date, street_address, latitude, longitude); 94 are `segment = enterprise`, 152 are `region = West`, and 37 are both. Its entity is "Customers". | Connectors → Add → File upload |
| **Enterprise view** | View "smoke-1389 Enterprise customers" on Customers, filtered to `segment = enterprise`, every column (94 rows) | Customers page → More actions → Create view |
| **West view** | View "smoke-1389 West customers" on Customers, filtered to `region = West`, every column (152 rows) | as above |
| **West names** | View "smoke-1389 West names" on Customers, filtered to `region = West`, projecting only **name** and **region** (no `segment`) | as above |
| Member shares | Share **West view** and **West names** with the member (Read) | each view → Share |

### Reset between runs

- [ ] Delete the `smoke-1389` pins, and re-create **Enterprise view** if §6 deleted it. Restore the admin's membership after §7 with `npm run --workspace @portalai/e2e e2e:seed`.
- [ ] Clean-up at the end: delete the `smoke-1389` pins, the three views and the "smoke-1389 customers" connector.

---

## §1 — Page header actions

- [ ] As the owner, open **Enterprise view**'s page. The header's only button is **Edit**. **More actions** opens a menu of exactly **Pin** and **Delete**, in that order, with Delete in the error colour.
- [ ] Open **Customers**' entity page. The header's button is **Edit**, and **More actions** lists **Create view**, **Pin** and **Delete**.
- [ ] A pin's page keeps its own shape: **Unpin** as the button, and Rename, Data access, Share and Delete in its menu (unchanged by this ticket).

## §2 — Pin a view

- [ ] On **Enterprise view**'s page, choose **More actions → Pin**. While it saves, the menu item reads as unavailable with "Pinning…". The app then lands on `/portal-results/<id>`; no portal opens.
- [ ] The new pin is named **"smoke-1389 Enterprise customers"** and shows a table of **94** rows with the view's 8 columns, headed by field keys (`customer_id`, `name`, `segment`, …). Every row's `segment` is `enterprise`.
- [ ] The pin's details have a **Source** row. It is a link reading "smoke-1389 Enterprise customers" that opens the view's page.
- [ ] On **Pinned Results**, the pin's card reads "**from smoke-1389 Enterprise customers**".
- [ ] Live, not a copy: edit **Enterprise view**'s filter to `segment = enterprise AND region = West` and save. Reload the pin: it shows **37** rows. Then set the filter back to `segment = enterprise`.
- [ ] Rename the pin "smoke-1389 enterprise pin" from its menu: the Source row still names the view.

## §3 — Pin an entity

- [ ] On **Customers**' page, choose **More actions → Pin**. The app lands on a pin named **"Customers"** showing **400** rows and all 8 columns.
- [ ] Its Source row links to the Customers entity page, and its card reads "**from Customers**".
- [ ] Page through the table to the last page and back, sort by `name`, and search "Hardware". Each change re-reads the entity, and the results match the entity page's own table for the same sort and search.

## §4 — Each viewer: the pinned view within the reader's own view

- [ ] On the **Enterprise view** pin (§2), open **Data access → Each viewer → Review → Confirm**. The Data access row reads "Each viewer".
- [ ] Still as the owner (who reads the whole entity), the pin's source picker offers **"All of Customers"** as well as the owner's views that use every column the pinned filter uses (**West view**, but not **West names**, which has no `segment`). With "All of Customers" chosen, the pin shows **94** rows.
- [ ] Choose **West view** in the picker: the pin shows **37** rows, every one `enterprise` and `West`.
- [ ] Share the pin with the member (Read). As the member, open it: the picker offers **West view** only (no "All of Customers", since the member can't read the entity, and no **West names**). The pin shows **37** rows, every one `enterprise` and `West`, and the picker shows the chosen view. — manual (member sign-in)
- [ ] As the member, the Source row reads "smoke-1389 Enterprise customers" as **plain text, not a link**: the member can't open that view, but its name isn't hidden. — manual (member sign-in)

## §5 — Each viewer with no view that qualifies

- [ ] As the owner, unshare **West view** from the member, leaving **West names**, which projects no `segment`.
- [ ] As the member, open the **Enterprise view** pin. It shows **no rows**, and the picker area says **"You can't read any of Customers"**. It names the entity and never shows a row, and the request is not refused (no error toast or error page). — manual (member sign-in)
- [ ] In the member's browser devtools, `GET /api/portal-results/<pin id>/data` answers 200 with empty rows, never rows from **West names** or the entity. — backend
- [ ] Re-share **West view** with the member, and the 37 rows return. — manual (member sign-in)

## §6 — A deleted source

- [ ] As the owner, delete **Enterprise view** from its page (More actions → Delete → confirm). The delete succeeds, and the pin doesn't block it.
- [ ] Open the **Enterprise view** pin. In place of its table it says "**This pin's source was deleted. The pin stays so you can rename or delete it.**" The Source row reads "**View deleted**", not a link.
- [ ] Its card on Pinned Results reads "**View deleted**".
- [ ] Open **Data access** on that pin. The dialog opens, its preview shows that the pin has no data, and it doesn't fail with an error (the code-review fix).
- [ ] The pin can still be renamed and deleted.
- [ ] Repeat with an entity pin: delete the "smoke-1389 customers" connector (or the Customers entity). The **Customers** pin shows the same notice and reads "**Entity deleted**". Do this last; re-uploading restores the fixture.

## §7 — A creator who leaves (#640 unchanged)

- [ ] As the **admin**, share **West view** with the admin if they can't read it, then pin it from its page and share the pin with the member (Read). — manual (admin sign-in)
- [ ] Remove the admin from the org (Members → remove). As the member, the pin no longer shows data and says its creator's access was lost, exactly as a portal pin would. — manual (member sign-in)
- [ ] Restore: `npm run --workspace @portalai/e2e e2e:seed`.

## §8 — Refusals and the database rule

- [ ] As the member, in-page: `POST /api/portal-results/sources` with `{"curatedViewId": "<Enterprise view id>"}` (a view the member can't read) answers **404 `CURATED_VIEW_NOT_FOUND`**, and no pin is created. — backend
- [ ] The same with `{"connectorEntityId": "<Customers id>"}` answers **404 `CONNECTOR_ENTITY_NOT_FOUND`**. — backend
- [ ] A body with both ids, or neither, answers **400** naming the body; an unknown key answers 400 too (the body is strict). — backend
- [ ] In `psql`, inserting a `portal_results` row with no station, view or entity id, or with two of them, fails on `portal_results_one_source_chk`. — backend

## §9 — Station pins unchanged

- [ ] In a Playground portal, ask "Show customer count by region as a table, from smoke-1389 West customers" (attach **West view** to Playground first), then pin the table. The pin opens, shows its rows, and has **no** Source row; its card has no "from …" line.
- [ ] That pin's Data access dialog and Share work as before #1389.

## §10 — Help and the release note

- [ ] Help → search "pin a view": the first results include the FAQ "**How do I pin a saved view or an entity?**", and its answer says to choose Pin from the page's actions menu.
- [ ] Help → search "my pinned view was deleted": the troubleshooting entry "**A pin says its source was deleted**" is in the top results.
- [ ] The glossary's **Pinned Result** mentions pinning a view or an entity from its page, without the assistant.
- [ ] `release-notes/unreleased/1389-pin-view-or-entity.md` exists with `kind: feature`. — backend

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / pin / view / entity ids):
