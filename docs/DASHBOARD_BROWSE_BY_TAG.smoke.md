# dashboard-browse-by-tag — Smoke Suite

Manual smoke test for [#1082](https://github.com/EnterpriseBT/portal-ai/issues/1082): the dashboard's Browse by tag section. It shows a chip for each tag with the count of objects you can read, and pressing one lists those objects with search and paging. Data comes from the new `GET /api/entity-tags/:id/objects`. **Branch under test:** `feat/1082-dashboard-browse-by-tag` (PR [#1145](https://github.com/EnterpriseBT/portal-ai/pull/1145)).

Run **§Preflight** once. After it, each section is independent. Untagged steps can be walked by `/smoke-walk`; steps tagged `— manual` need a person.

---

## Preflight

### Environment

- [ ] `git checkout feat/1082-dashboard-browse-by-tag && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`. The core contracts and Help copy changed. There's no migration.
- [ ] Restart the API dev server after the core build, since nodemon doesn't watch core.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`).

### Fixtures

- [ ] Sign in as the e2e owner in the `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:auth` if the session has expired).
- [ ] On **Tags**, create `Smoke Finance` (green) and `Smoke Empty`. Leave `Smoke Empty` on nothing.
- [ ] Put `Smoke Finance` on these four objects through each object's Tags row: the **Playground** station, the **Administrate** station, the Sandbox connector (**Connectors**), and one of its entities (**Entities**).
- [ ] For §5, create twelve throwaway stations named `Smoke Page 01` … `Smoke Page 12` and tag each `Smoke Finance`. This is quickest through the Tags tool pack in an Administrate portal, or through the API. That brings `Smoke Finance` to 16 objects.

### Reset between runs

- [ ] Delete `Smoke Finance`, `Smoke Empty` and the `Smoke Page` stations. Deleting the tags removes their assignments.

---

## §1 — Chips and counts

- [ ] Open **Dashboard**. The workbench shows a **Browse by tag** section, with a Label icon and an **All tags** link to `/tags`.
- [ ] Expected: a `Smoke Finance (16)` chip (4 after the §5 stations are gone) and a `Smoke Empty (0)` chip. A tag with no objects still shows.
- [ ] Chips run alphabetically by name, and there are at most 24. With 24 or fewer tags in the org, every tag shows.
- [ ] Nothing is listed under the chips until one is pressed.

## §2 — Listing a tag's objects

- [ ] Press `Smoke Finance`. Expected: its chip shows pressed (`aria-pressed="true"`). Under the chips, a search box, paging controls and a list named "Tagged Smoke Finance" appear.
- [ ] Each row shows the object's sidebar icon, its name as a link, and its type: **Station**, **Connector** or **Entity**.
- [ ] Rows are sorted by name. Clicking **Playground** opens `/stations/<id>`, the connector opens `/connectors/<id>`, and the entity opens `/entities/<id>`.
- [ ] Press `Smoke Finance` again. Expected: the list hides and the chip shows unpressed.
- [ ] Press `Smoke Empty`. Expected: "Nothing you can see has this tag." appears.

## §3 — Search

- [ ] With `Smoke Finance` pressed, type `play` in the search box. Expected: only **Playground** is listed, and the toolbar's count reads 1.
- [ ] Type `zzz`. Expected: "No items tagged Smoke Finance match your search."
- [ ] With `zzz` still in the box, press `Smoke Empty`. Expected: the box clears at once, and the list says "Nothing you can see has this tag." The "match your search" text never shows.
- [ ] Press `Smoke Finance` again. Expected: all of its objects are listed with no search applied. In the network panel, no `/objects` request after the switch carries `search=`.

## §4 — Freshness

- [ ] Remove `Smoke Finance` from the **Administrate** station on its page, then go back to **Dashboard**. Expected: the chip reads one fewer, and pressing it no longer lists Administrate.
- [ ] Rename the **Playground** station to `Playground 2`, then return to the dashboard and press the tag. Expected: the row reads `Playground 2`. Rename it back afterwards.
- [ ] Delete `Smoke Empty` on **Tags**, then return to the dashboard. Expected: its chip is gone. If it had been pressed, its list is gone too.

## §5 — Paging

- [ ] Press `Smoke Finance` with 16 objects. Expected: page one lists 10 rows and the toolbar reports 16. **Next page** shows the remaining rows, with none repeated and none skipped.
- [ ] While on page 2, delete or untag eight of the `Smoke Page` stations in another tab, then reload the dashboard and press the tag. Expected: you land on a page that has rows, never an empty page beside a non-zero count.

## §6 — Visibility for a member

- [ ] Switch to the e2e member (`npm run --workspace @portalai/e2e e2e:use member`). If that session has expired, run `e2e:auth:member` first. — manual if the member session can't be refreshed
- [ ] Give the member read on tags, through a policy on Access or by DB. Members hold no tag permission by default. Open the dashboard.
- [ ] Expected: each chip counts only the objects the member can read. Pressing `Smoke Finance` lists only those objects, and the toolbar total equals the chip count.
- [ ] Without the tag read, the member sees no `Smoke` chips. `GET /api/entity-tags/<Smoke Finance id>/objects` answers `404 ENTITY_TAG_NOT_FOUND`. — backend

## §7 — API contract

- [ ] `GET /api/entity-tags/<id>/objects?limit=abc` answers `400 ENTITY_TAG_INVALID_QUERY`. — backend
- [ ] `GET /api/entity-tags/<id>/objects?sortBy=created&sortOrder=asc` answers 200, ignoring the sort keys. — backend
- [ ] Swagger (`http://localhost:3001/api/docs`) lists `GET /api/entity-tags/{id}/objects` under Entity Tags, with its response as `TaggedObjectListResponse`.

## §8 — Help and accessibility

- [ ] On **Help**, search "browse by tag". Expected: the "How do tags work?" answer mentions the dashboard's Browse by tag section (first 24 tags, counts, press to list), and so does the **Tag** glossary entry.
- [ ] Keyboard: Tab reaches each chip, and Enter or Space toggles it. Focus stays on the chip, and the list's links follow it in tab order. — manual
- [ ] Screen reader: a chip reads as a toggle button with its count. After a search, the toolbar announces the result count. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/tag/object ids):
