# PIN_VIEW_OR_ENTITY — Adversarial Review

Adversarial probes for [#1389](https://github.com/EnterpriseBT/portal-ai/issues/1389): pin a saved view or an entity without the assistant. That covers `POST /api/portal-results/sources`, source pins read through a derived SQL session, each-viewer bases (the pinned view's filter composed over the reader's own view), the nullable viewer-source choice, and source names on pin lists and pages. **Branch under test:** `feat/1389-pin-view-or-entity` (PR [#1400](https://github.com/EnterpriseBT/portal-ai/pull/1400)).

The change is about data access and tenancy, so the authorization, tenancy and lifecycle sections carry most of the weight. Every category applies; none is N/A. Browser probes are untagged. `— backend` probes are in-page `fetch` calls with the signed-in user's token, or `psql`. `— manual` probes need a second identity's real sign-in, or a judgment.

The product's rule under test is that **object names are not sensitive and records are**. A probe "holds" when no record value reaches someone who can't read it. A view or entity's name showing to a pin reader is expected.

## Preflight

### Environment
- [ ] `git checkout feat/1389-pin-view-or-entity && npm install && npm run build --workspace @portalai/core`
- [ ] `cd apps/api && npm run db:migrate && cd ../..` (migration **0159_pin-sources**), then `npm run dev`
- [ ] `npm run --workspace @portalai/e2e e2e:auth:all` (owner, admin, member)

### Fixtures
- [ ] The smoke suite's fixtures (`docs/PIN_VIEW_OR_ENTITY.smoke.md` → Fixtures):
  - the entity "customers": 400 rows; 94 enterprise; 152 West; 37 both;
  - the **Enterprise**, **West** and **West names** views;
  - West and West names shared with the member;
  - the owner's **Enterprise pin** set to **Each viewer**, shared Read with the member.
- [ ] **All view**: a view "smoke-1389 All customers" with no filter and every column, **not** shared with the member.
- [ ] A **second org's** view id and entity id. The owner also belongs to "My Organization": switch to it, upload any small CSV, create a view, note both ids, and switch back. Or read ids from `psql` (`select id, organization_id from curated_views where organization_id <> '<e2e org id>'`).
- [ ] In-page API helper on any app page, from devtools:
  `window.__api = async (m,u,b)=>{const k=Object.keys(localStorage).find(k=>k.startsWith('@@auth0spajs@@')&&!k.includes('@@user@@'));const t=JSON.parse(localStorage.getItem(k)).body.access_token;const r=await fetch(u,{method:m,headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{status:r.status,body:await r.json().catch(()=>null)}}`

### Reset between runs
- [ ] Re-share **West** with the member if a probe revoked it. Restore any field mapping or view a probe deleted. Delete pins labelled `smoke-1389 adv`.

---

## §1 — Boundary & limit inputs
- [ ] `POST /api/portal-results/sources` with `{"curatedViewId":"<Enterprise>","name":"<121 × a>"}`. Safe: **400** naming `name`'s 120-character limit; no pin created. — backend
- [ ] The same with `"name":""` and `"name":"   "`. Safe: **400** ("Name is required"), never a pin with a blank name. — backend
- [ ] Pin an entity with **no records**: create an empty entity, or clear the records of a scratch upload, then Pin it. Safe: the pin opens with an empty table and "0" rows, with no error and no 500.
- [ ] On the 400-row **customers** entity pin, request a page past the end of its handle, for example jump to the last page and press Next by keyboard, or replay the handle's page call with an offset of 10000. Safe: an empty page or a clamped last page, never a 500 and never rows from another source. — backend for the replay

## §2 — Malformed & injection input
- [ ] `POST …/sources` with `{"curatedViewId":"<customers entity id>"}`, an entity id in the view field. Safe: **404 `CURATED_VIEW_NOT_FOUND`**, never a pin of the entity. — backend
- [ ] `POST …/sources` with `{"curatedViewId":123}`, with `{"curatedViewId":"<id>","connectorEntityId":"<id>"}`, and with `{"curatedViewId":"<id>","stationId":"<Playground>"}`. Safe: **400** for each, the strict body naming the bad or unknown key; no pin. — backend
- [ ] `POST …/sources` with `"name":"pin\u0000x"`. Safe: **400 `REQUEST_INVALID_CHARACTERS`**. — backend
- [ ] In a source pin's table search, type `' OR 1=1 --` and then `"); DROP TABLE x; --`. Safe: both are searched literally (0 matches, or rows that really contain the text). The row count never jumps to the whole entity and nothing errors.
- [ ] Rename a view to `<img src=x onerror=alert(1)>` and open its pin and its card. Safe: the Source row and card show the text verbatim, and no script runs.
- [ ] If the tier has advanced (SQL) view filters, give **Enterprise** the SQL filter `segment = 'enterprise' OR region = 'West'` and pin it as each viewer. As the member, whose base is **West**, the rows must satisfy both the SQL filter **and** West's own filter (`region = West`), so no non-West row appears. — manual (member)

## §3 — Concurrency & races
- [ ] On a view page, open More actions and press Pin twice quickly (or Pin then Enter). Safe: **one** pin is created (the request is sent once), and you land on it.
- [ ] With the **Enterprise pin** open in tab A, delete the Enterprise view in tab B, then press the pin's refresh in tab A. Safe: tab A shows "This pin's source was deleted…", never stale rows and never a 500.
- [ ] As the member, with the Enterprise pin open and **West** chosen as the base, the owner edits **West** to drop its `segment` column. The member then pages or refreshes. Safe: the member's pin goes **empty** ("You can't read any of customers" or no rows) rather than returning rows filtered on a column the member can no longer read. — manual (member)
- [ ] Two members choose different bases on the same each-viewer pin at the same moment. Safe: each sees their own base's rows; neither sees the other's count or rows (the result is keyed per reader and base). — manual

## §4 — Auth & permission boundaries
- [ ] As the **member**, `POST …/sources {"curatedViewId":"<All view>"}` (not shared with them). Safe: **404 `CURATED_VIEW_NOT_FOUND`**, the same as a view that doesn't exist; no pin. — backend
- [ ] As the member, `POST …/sources {"connectorEntityId":"<customers>"}`. The member reads no entity in this org. Safe: **404 `CONNECTOR_ENTITY_NOT_FOUND`**. — backend
- [ ] As the member, `PUT /api/portal-results/<Enterprise pin>/viewer-sources/source {"curatedViewId":"<All view>"}`. Safe: refused, because the view isn't among the member's candidates; the member's choice is unchanged and no All rows appear. — backend
- [ ] As the member, `PUT …/viewer-sources/source {"curatedViewId":null}` (the whole entity, which they can't read). Safe: refused; the member still reads through West or gets nothing. — backend
- [ ] As the member, `PUT …/viewer-sources/source {"curatedViewId":"<West names>"}`, a view the member reads that lacks `segment`. Safe: refused (not a qualifying base). — backend
- [ ] As the member (Read on the pin only), `PUT /api/portal-results/<Enterprise pin>/definer {"type":"user"}` and `{"type":"viewer"}`. Safe: **403** for each, since setting a person needs `publish` and setting each viewer needs `write`; the pin's data access is unchanged. — backend
- [ ] As the member, take a `handleId` from the owner's network tab for the owner-mode **customers** pin. Replay the owner's page call for it with the member's token, without the pin shared. Safe: **404**, no rows. Then share the pin, still in the owner's mode, and replay: rows are those the owner's access shows, as designed for a person-mode pin. — backend
- [ ] The member reads a pin of the **All view** shared with them (owner mode), then the owner switches it to **Each viewer**. Safe: the member now sees only rows within West ∩ All, and no longer the owner's full 400. — manual (member)
- [ ] As the member, open `GET /api/portal-results?include=source` and the pin detail for a pin of the All view. Safe: `sourceName` is shown (names aren't sensitive), `sourceReadable` is `false`, and **no** record value from All appears anywhere in the payload. — backend

## §5 — Multi-tenant isolation
- [ ] In `e2e-fixture`, `POST …/sources {"curatedViewId":"<other org's view id>"}` and `{"connectorEntityId":"<other org's entity id>"}`. Safe: **404** for each; no pin row referencing another org's object (`psql`: `select count(*) from portal_results where curated_view_id = '<id>'` is 0). — backend
- [ ] `psql`: point an `e2e-fixture` source pin at the other org's view (`update portal_results set curated_view_id = '<other org view>' where id = '<scratch pin>'`), then open the pin. Safe: it reads as deleted or unavailable, **never** the other org's rows (`assertLive` and `resolveSourceView` check the org). Restore it afterwards. — backend
- [ ] From "My Organization", `GET /api/portal-results/<e2e-fixture pin id>` and `/data`. Safe: **404**, no name, no rows. — backend
- [ ] `PUT /api/portal-results/<Enterprise pin>/viewer-sources/source {"curatedViewId":"<other org's view>"}` as the owner. Safe: refused; no choice row is written. — backend

## §6 — State & lifecycle abuse
- [ ] Try to delete the field mapping `segment` on customers while **Enterprise** filters on it. Safe: **409**, refused. While the entity holds records it's `FIELD_MAPPING_DELETE_HAS_RECORDS` (that check runs first); on an entity with no records it's `FIELD_MAPPING_DELETE_IN_VIEW`. The pin keeps working either way.
- [ ] On a scratch entity with **no records**, pin a view of it, delete a mapping the view doesn't use, then open the pin. Safe: the pin shows the remaining columns with no error. (An entity with records refuses the delete, so a pin can't lose a column that way.)
- [ ] Delete **Enterprise**, then create a new view with the same key and label. Safe: the old pin still says its source was deleted. It does **not** silently rebind to the new view (it points at the old id).
- [ ] As the owner, revoke the member's share on **West** while the member has the Enterprise pin open, then the member pages or refreshes. Safe: the member's next read is empty ("You can't read any of customers"), with no cached West rows served after the revoke. — manual (member)
- [ ] Delete the member's chosen base view (**West**) and have the member reopen the pin. Safe: the picker falls back (no qualifying base, so empty) and nothing errors. — manual (member)
- [ ] Soft-delete the **customers** entity (delete its connector) with an entity pin and a view pin present. Safe: both pins show the deleted notice ("Entity deleted" and "View deleted" respectively, since a deleted entity's views are tombstoned too). Org delete and reset still succeed afterwards (`portalai org reset <id> --env local --yes` on a scratch org holding source pins). — backend for the reset

## §7 — Misuse sequences
- [ ] Pin the same view twice. Safe: two independent pins, both working; renaming or deleting one leaves the other.
- [ ] After pinning **Enterprise** as each viewer, the owner edits Enterprise's filter to use `signup_date` (which **West names** lacks and **West** has). Safe: the member's base stays West if West projects `signup_date`, otherwise the pin goes empty, never showing rows the member's own views couldn't filter. — manual (member)
- [ ] Pin a view, then edit the view to project **fewer** columns. Safe: the pin shows only the remaining columns on its next read.
- [ ] Switch an each-viewer source pin back to **Mine** and then to **A group** the owner belongs to that can't read the view. Safe: the preview says the pin would show no data and Confirm is held (or the change is refused when the group reads what the owner can't). No error page.
- [ ] Open a source pin's Share dialog. Safe: it describes what readers will see without leaking a row count of something the sharer can't read.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / pin / view / entity ids):
