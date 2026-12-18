# PIN_RUNS_AS — Smoke Suite

Manual smoke test for [#1248](https://github.com/EnterpriseBT/portal-ai/issues/1248): choose whose access a pin's data runs with (its creator, a group, or each viewer), with a before-and-after preview, the access chip on cards and pages, the viewer source picker, the share dialog's exposure line, and the Help entries. **Branch under test:** `feat/1248-pin-runs-as` (PR [#1396](https://github.com/EnterpriseBT/portal-ai/pull/1396)).

Run **Preflight** once. Each section after it is independent unless it says otherwise. Steps tagged `— manual` need a human (judgment, or a second identity's real sign-in); `— backend` steps are API or DB probes outside a browser walk. Everything else is walkable by `/smoke-walk`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1248-pin-runs-as && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`: the contracts changed (`publish`, `definer.deleted`, `entityLabel`, `MyGroups*`), and the dev servers read core's dist.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`: two migrations, **0156** (backfills `allow publish pin created_by_caller` into each org's MemberAccess policy) and **0157** (definer id nullable, its CHECK, and the `pin_viewer_sources` table). `npm run dev` seeds but doesn't migrate.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
- [ ] The e2e sessions are fresh: `npm run --workspace @portalai/e2e e2e:auth:all` (owner, admin, member).

### Fixtures

The `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:seed`) has the Playground station but no demo dataset. Build the rest as the **owner**, labelled `smoke-1248` so it's easy to clean up:

| Alias | What | How |
|---|---|---|
| **Customers** | Upload `apps/api/fixtures/demo/customers.csv` (400 rows: 152 West, 93 Midwest, 64 Northeast, 91 South) as a CSV connector named "smoke-1248 customers"; its entity is "Customers" with a `region` column | Connectors → Add → File upload |
| **West view** | View "smoke-1248 West customers" on Customers, filtered to `region = West`, every column | Customers page → Create view |
| **All view** | View "smoke-1248 All customers" on Customers, no filter, every column | Customers page → Create view |
| Station | Attach both views to the **Playground** station | Station page → Views |
| **West reps** | Group "smoke-1248 West reps", owner as a member, granted **read** on the West view only. A group runs a pin's own query with the group's grants, so it reads the **Region pin** only once it can read the view that query names (§3 adds that grant) | Access → Groups |
| **All readers** | Group "smoke-1248 All readers", the **member** as a member, granted **read** on the All view | Access → Groups |
| Member grant | The member gets **read** on the West view (direct share) | West view → Share |
| **Region pin** | In a Playground portal, as the owner: "Show customer count by region as a table, from smoke-1248 All customers". Pin the table; rename it "smoke-1248 region counts" | Portal → pin action |

### Reset between runs

- [ ] Set **Region pin** back to "Mine" from its Data access dialog. Restore any group you deleted (§5) by recreating it as above.
- [ ] Clean-up at the end: unpin the `smoke-1248` pins, delete both groups, both views and the "smoke-1248 customers" connector.

---

## §1 — The access chip on pages and cards

- [ ] As the owner, open **Region pin**'s page. Its details have a **Data access** row with a person-icon chip reading **"Yours"**.
- [ ] On Pinned Results, **Region pin**'s card shows **no** access chip (a card leaves out your own access).
- [ ] Share **Region pin** with the member (Read). As the member, its card shows a chip "**<owner's name>'s**" with the person icon, and its page's Data access row reads the same.
- [ ] A text pin (pin any text answer) shows no Data access row and no chip.

## §2 — The Data access dialog: choices and permissions

- [ ] As the owner, on **Region pin**'s page, open **⋯ More actions → Data access**. The dialog is titled for the pin's data access, shows "Whose access does this pin run with?" followed by a chip "**Current: Yours**", and three icon choices in one row: **Mine**, **A group**, **Each viewer**. Only the selected choice's explanation shows.
- [ ] Mine is the pin's current access: choosing it and pressing **Review** is held, with a reason saying it already runs that way.
- [ ] Choose **A group**, search "west": only groups you belong to are offered (**smoke-1248 West reps**; not **All readers**).
- [ ] As the member (Read only on the pin), the page has no **Data access** action at all (it needs `publish`, or `write` for each viewer).
- [ ] At phone width (≤ 600px) the three choices wrap, still readable — manual

## §3 — Publishing as a group, with the preview

- [ ] As the owner, choose **A group → smoke-1248 West reps → Review**. The review step shows "**Current: Yours**" → arrow → "**smoke-1248 West reps (group)**", and the line "Everyone who can read this pin will see its data as smoke-1248 West reps sees it."
- [ ] The table "Sample rows now and after the change" has a **Visibility** column. West reps can't read **smoke-1248 All customers** (the view the pin's query names), so all four rows are red, **Not visible to smoke-1248 West reps**, the legend reads "Visible to smoke-1248 West reps only (0)", "Visible to both (0)", "Not visible to smoke-1248 West reps (4)", and **Confirm** is held: "With this access, the pin would show no data".
- [ ] Grant **West reps** read on the **All** view too, then **Back → Review** again: all four rows are blue, **Both**, the legend reads 0 / 4 / 0, and Confirm is enabled.
- [ ] Switch to **Mine** and back to the group: the sentence always names the access chosen last (pick a group, switch to Mine, Review → "as you see it").
- [ ] Choose the group again, **Review → Confirm**. A "Data access changed" toast shows; the page's Data access row reads "**smoke-1248 West reps (group)**" with the groups icon, and the table shows the four regions as the group reads them.
- [ ] The member (who reads the pin through the share) sees the same four regions, and the card's chip reads "smoke-1248 West reps (group)" with the groups icon.
- [ ] In `db:studio`, `audit_log` has a `pin.definer.change` row for the pin with the old and new definer — backend

## §4 — Refusals name what's missing

- [ ] As the member, create a pin from a Playground portal over **smoke-1248 West customers** ("Count customers by segment from smoke-1248 West customers", pin it). Open Data access, choose **A group → smoke-1248 All readers → Review**. All readers can't read the West view, so every row reads **Not visible to smoke-1248 All readers** and Confirm is held ("With this access, the pin would show no data"). The API doesn't refuse such a change (`PUT …/definer` answers 200): whether a group's data is empty is the group's grants' business, not a permission.
- [ ] `PUT /api/portal-results/<id>/definer` naming a group that reads a view the caller can't: `403 PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER` naming the view — backend (the integration suite covers it; the member can't build a pin over a view they can't read)
- [ ] `PUT /api/portal-results/<Region pin id>/definer` with `{"type":"group","groupId":"<All readers id>"}` as the owner (not a member of All readers): `403 PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER`, "You aren't a member of smoke-1248 All readers, so this pin can't run with its access." — backend
- [ ] The same PUT as the member on **Region pin** (Read share only): `403 PERMISSION_DENIED`, naming the permission ("change whose access this pinned result runs with"), no role named — backend

## §5 — Group membership vs. the group's access; a deleted group

- [ ] With **Region pin** published as **West reps** (§3): remove the owner from the group. The pin is unchanged: still four regions, still labelled as the group.
- [ ] Re-add the owner. Revoke the group's read on the **All** view. Reload the pin: it says "The group this pin's data is shown as no longer has access to it." (the group's grants changed), and the details leave out the Data access row.
- [ ] Add a `created_by_caller` allow statement (`read curated_view` where created by caller) to a policy attached to **West reps**. Reload the pin: still no access (a group has no caller, so it grants nothing, though the owner created the view). Grant the All view again: the four regions return.
- [ ] Delete **West reps**. As the owner (who can change the pin's access), **Region pin**'s page shows a notice that its group was deleted, with a **Choose access** button; the Data access row shows the warning chip "**A deleted group (no data)**"; the card shows the same warning chip.
- [ ] As the member, the same pin shows only the neutral "This pin's data isn't available." with no group named.
- [ ] As the owner, press **Choose access → Mine → Review → Confirm**. The pin shows all four regions again and reads "Yours".

## §6 — Each viewer

- [ ] As the owner, open **Region pin**'s Data access, choose **Each viewer → Review**. The step says "Each reader will see only the data they can read. Below is what you would see.", and the table is titled "Sample rows now and as you'd see them". **Confirm**.
- [ ] The Data access row reads "**Each viewer**" (eye icon), and under the header "**Your data comes from**" lists **Customers** with a dropdown offering both **smoke-1248 All customers** and **smoke-1248 West customers** (Layers icon on each).
- [ ] Choose **smoke-1248 West customers**: the dropdown shows "Saving…", then the table shows only West. Reload: the choice is kept.
- [ ] As the member (reading West directly and All through All readers): the row reads "Each viewer"; **Customers** offers both views; choose **smoke-1248 West customers** and the table shows only West.
- [ ] Take the member's view access away (remove them from All readers, revoke their West share). As the member the pin shows "You can't read any source of this pin's data.", and the source row shows a warning chip "**No view you can read**". Restore both.
- [ ] Owner and member load the pin's table at the same time; open "Show data" and page through it in both. Each only ever sees their own rows (owner: their chosen view; member: West). — manual
- [ ] Pin a result over 100 rows ("SELECT c_region, c_segment FROM smoke_1248_all"), share it Read with the member and set it to **Each viewer**, so its data rides a query handle. The owner's handle id (`queryHandle` from `GET /api/portal-results/<id>/data`) requested with the member's session: `422 PORTAL_RESULT_DATA_UNAVAILABLE`, never the owner's rows; the member's own handle pages only their rows — backend

## §7 — The share dialog says what sharing exposes

- [ ] Set **Region pin** back to **Mine**. Open **Share**: above the picker, "**Everyone you share this pin with sees its data as you see it: 400 rows and 8 columns of smoke-1248 All customers.**" (400 = 152+93+64+91).
- [ ] Publish it as **West reps** again (with its read on the All view) and reopen Share: "… sees its data as smoke-1248 West reps sees it: 400 rows and 8 columns of smoke-1248 All customers." (only the view the pin's query reads with that access, and one you can read).
- [ ] Set it to **Each viewer** and reopen Share: "Everyone you share this pin with sees only the data they can read themselves."
- [ ] A text pin's Share dialog has no exposure line.

## §8 — Policy editor offers publish on pins only

- [ ] Access → Policies → a custom policy → add a statement. With resource type **Pin**, the verbs include **publish**; with any other type (e.g. Curated view, Station), **publish** isn't offered.
- [ ] `POST` a policy statement with `verb: "publish"` on `curated_view`: `400` naming the verb as invalid for that resource — backend

## §9 — Help

- [ ] Help → search "**publish pin as group**": the top results include the glossary term **Data Access**.
- [ ] Help → search "**pin group was deleted**": the top results include the troubleshooting entry "**A pin says its group was deleted**".
- [ ] Glossary → **Each Viewer** and **Data Access** link to the Pinned Results page; the FAQ "**What do people see when I share a pinned result?**" describes all three access choices.

## §10 — Error & edge cases

- [ ] Stop the API mid-way through a Data access review (after Review, before the sample loads): Confirm stays disabled with "**The preview didn't load**" and the error shows, rather than spinning forever. Restart the API. — manual
- [ ] Open Share and the Data access review repeatedly in quick succession (or loop `GET /api/portal-results/<id>/exposure` past the widget-refresh limit): it answers `429 VIZ_REFRESH_RATE_LIMITED` rather than running unbounded queries — backend
- [ ] Look over the review table and legend in both themes (Settings → theme): the three tints are distinguishable, and each row's state is also written in its Visibility column — manual

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / pin / group / view ids):
