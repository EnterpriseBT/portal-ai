# dashboard-browse-by-tag — Adversarial Review

Adversarial probes for [#1082](https://github.com/EnterpriseBT/portal-ai/issues/1082): the dashboard's Browse by tag and the new cross-type read, `GET /api/entity-tags/:id/objects`. **Branch under test:** `feat/1082-dashboard-browse-by-tag` (PR [#1145](https://github.com/EnterpriseBT/portal-ai/pull/1145)).

The change is a new read that spans five object types under per-type visibility, so §1, §2, §4, §5, §6 and §7 are engaged. §3 is narrowed to the one race a read-only UI can hit. Browser-drivable probes are untagged. API and DB probes are tagged `— backend`; the walk runs them with the session's token, using `page.context().request`.

## Preflight

### Environment
- [ ] `git checkout feat/1082-dashboard-browse-by-tag && npm install && npm run build --workspace @portalai/core`, then `npm run dev` (web :3000, API :3001). No migration.
- [ ] Playwright MCP is available, and the owner and member sessions are fresh (`e2e:auth`, `e2e:auth:member`).

### Fixtures
- [ ] In `e2e-fixture`, as owner: tag `Probe` on Playground, Administrate, the Sandbox connector and a station named `Probe hidden` that the owner creates. Members can't read stations they didn't create, apart from the provisioned ones.
- [ ] A tag in a **second** org (the member's other org, or one made by `portalai org create --env local`), with its id on hand.
- [ ] Tag read for the member in `e2e-fixture`, through a custom policy, for §4. Record the rows so they can be removed.

### Reset between runs
- [ ] Delete `Probe`, `Probe hidden` and any probe stations. Remove the member's policy rows. Restore any renamed object.

## §1 — Boundary & limit inputs
- [ ] `GET …/objects?limit=0` — expected SAFE: `400 ENTITY_TAG_INVALID_QUERY` (the minimum is 1), with no rows. — backend
- [ ] `GET …/objects?limit=100000` — expected SAFE: 200 with `limit` clamped to 100, never an unbounded page. — backend
- [ ] `GET …/objects?offset=-1` — expected SAFE: `400 ENTITY_TAG_INVALID_QUERY`. — backend
- [ ] `GET …/objects?offset=999999` — expected SAFE: 200 with `objects: []` and the true `total`. No error, and the total isn't capped to the page. — backend
- [ ] Create 30 tags, then load the dashboard — expected SAFE: exactly 24 chips (the first 24 by name), the page still loads, and **All tags** reaches the rest.

## §2 — Malformed & injection input
- [ ] Search `%` and `_` (one at a time) with `Probe` pressed — expected SAFE: these match only a literal `%` or `_`, never every object. With no such names, the list says "No items tagged Probe match your search."
- [ ] Search `' OR 1=1 --` and `"; DROP TABLE entity_tags; --` — expected SAFE: matched as literal text with no rows, no 500, and the tags still exist afterwards.
- [ ] Search with a backslash, `\`, and an emoji, `🏷️` — expected SAFE: a 200 and a clean empty result.
- [ ] `GET …/objects?search=%00` (NUL) — expected SAFE: `400 REQUEST_INVALID_CHARACTERS` from the NUL guard, never a 500. — backend
- [ ] `GET /api/entity-tags/not-a-uuid/objects` and `…/%2e%2e%2fstations/objects` — expected SAFE: a 404 `ENTITY_TAG_NOT_FOUND` (or a router 404), never a 500 and never another route's data. — backend
- [ ] Rename a tagged station to `<img src=x onerror=alert(1)>` and press the tag — expected SAFE: the name shows as plain text, no script runs, and the link is still `/stations/<id>`.

## §3 — Concurrency & races
- [ ] Press `Probe`, then press another tag within ~50ms, then press `Probe` again, several times, while throttling the network ("Slow 3G" through CDP) — expected SAFE: the list always shows the **currently pressed** tag's objects under its own "Tagged …" name. A late response for one tag never shows under another.

## §4 — Auth & permission boundaries
- [ ] As the **member** without tag read: `GET /api/entity-tags/<Probe id>/objects` — expected SAFE: `404 ENTITY_TAG_NOT_FOUND`, the same answer as an unknown id, so nothing reveals the tag exists. — backend
- [ ] As the **member** with tag read: press `Probe` — expected SAFE:
  - the list holds only Playground, Administrate and Sandbox, never `Probe hidden`;
  - `total` and the chip count are both 3;
  - a search for `hidden` gives "match your search" with a total of 0. A count that moves would reveal the hidden station exists.
- [ ] As the **member** with tag read, for each type: the objects read's ids for that type equal the member's own list route filtered to `Probe`. — backend

## §5 — Multi-tenant isolation
- [ ] As the owner of `e2e-fixture`: `GET /api/entity-tags/<second org's tag id>/objects` — expected SAFE: `404 ENTITY_TAG_NOT_FOUND`, no rows and no total. — backend
- [ ] Insert an assignment by DB that ties a **second org's** station to `e2e-fixture`'s `Probe`, then list `Probe` as its owner — expected SAFE: the foreign station never appears and `total` is unchanged. Remove the row afterwards. — backend

## §6 — State & lifecycle abuse
- [ ] With `Probe` pressed in tab A, delete `Probe` in tab B, then focus tab A after 60s — expected SAFE: the chip disappears and the list closes, with no error state. `GET …/objects` now answers 404.
- [ ] Soft-delete `Probe hidden` (delete the station), then press `Probe` as the owner — expected SAFE: the station is gone from the list and the count drops by one.
- [ ] Remove `Probe` from a station by DB (set the assignment's `deleted`) with the list open, then come back to the dashboard — expected SAFE: the station is gone and the count drops. A tombstoned assignment never lists. — backend
- [ ] As the member with tag read, remove the member's policy rows while the dashboard is open, then come back to it — expected SAFE: the chips disappear ("No tags yet") and `…/objects` answers 404. Revoked access doesn't keep listing.

## §7 — Misuse sequences
- [ ] Type a search, go to page 2 of a 15-object tag, then press the tag off and on again — expected SAFE: it reopens on page 1 with an empty search box. No stale page or search carries over.
- [ ] Open a match's link, use the browser's Back, then press another tag — expected SAFE: the dashboard renders cleanly, and the new tag's list shows with no leftover rows from the old one.
- [ ] Give a tagged station a 120-character name — expected SAFE: the row wraps or truncates inside the section, with no horizontal page scroll at 375px width.

## Findings

Walked 2026-11-30 against `0e12104c` (with the freshness fix `241f25d5`): 26 probes, 26 held, 0 mismatch, 0 could-not-automate. Evidence: `packages/e2e/test-results/adversarial-walk-DASHBOARD_BROWSE_BY_TAG.md` (git-ignored).

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §5: a DB-inserted assignment stamped with this org pointing at another org's station | The objects list ignored it (total 4), but #1070's usage count (`countObjectsByTag`, the chip count) counted it: `station: 4` for 3 real stations. Not reachable through the API, which checks the target's org on every assign | low (pre-existing, #1070) | fixed-in-PR (`9208b460`: the count also requires the object's own `organization_id`; a repository test reproduces the forged row) |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/tag/object ids):
