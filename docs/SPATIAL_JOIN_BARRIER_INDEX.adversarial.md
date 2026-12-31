# SPATIAL_JOIN_BARRIER_INDEX — Adversarial Review

Adversarial probes for [#1470](https://github.com/EnterpriseBT/portal-ai/issues/1470): views, questions and maps read an organization's live records only; questions that match places across two views run fast; map shapes are held to finite coordinates and supported kinds; a sync that can't remove every dropped record says so. **Branch under test:** `fix/1470-spatial-join-barrier-index` (local only, no PR yet; it carries #1469's commits).

The change sits under every agent question, records page, map tile and sync, so these categories are engaged: boundary (large and empty views), malformed input (map shapes, unusual spatial questions), concurrency (deletes during questions and syncs, a rollout with an older release), auth and tenant boundaries, and lifecycle (delete, restore, re-import, clear, purge). It also carries the items #1469's walk deferred to a large point entity: the map tiles after deletes, and two private probes.

## Preflight

### Environment

- [ ] Walk the smoke doc's Preflight first (`docs/SPATIAL_JOIN_BARRIER_INDEX.smoke.md`): slot 1, migration `0176` applied to `portal_ai_w1`, core built, `npm run dev:agent`, and `portal-sql.spatial-join-lift-ok` in `/tmp/portalai-dev-w1.log`.
- [ ] Sign-ins for the e2e **owner** and the e2e **member** (`e2e:auth:all`).

### Fixtures

- [ ] The smoke doc's fixtures: **points** (200,001 points, 10 `retired` with code `N/A`, **Outlier** at (−95, 45)), **zones**, **sites**, the five views and `smoke_1470 station`. Reuse them if the smoke walk left them in place. Re-upload **points** if §2 of the smoke already deleted from it, so this walk starts from all 200,001.
- [ ] **member share:** share the **active-points view** with the e2e member at Read. Don't share the **all-points view** or either zones view. The member creates `smoke_1470_adv member station` with `data_query` and the shared view.
- [ ] **second org:** as the e2e member, switch to their own "My Organization". Upload `/tmp/smoke_1470_zones.csv` there, create an unfiltered view `smoke_1470_adv_other_zones` over it, and note the view id, the entity id and the org id. Switch back to `e2e-fixture`.
- [ ] **scratch points:** a second upload of `/tmp/smoke_1470_points.csv` as `smoke_1470_adv_scratch`, with an unfiltered view `smoke_1470_adv_scratch_view` attached to the owner's station. Used by §6, which empties it.
- [ ] Label every record, view and station you create `smoke_1470_adv`.

### Reset between runs

- [ ] Re-upload **points** and the scratch entity. Drop any trigger §3 or §6 left (`\dy` and `\d "er__<id>"` in psql list them). Delete the second org's connector.

## §1 — Boundary & limit inputs

- [ ] Delete every record of the scratch entity with the Clear records action on its entity page. Then ask the agent to run exactly `SELECT count(*) FROM smoke_1470_adv_scratch_view p JOIN smoke_1470_zones z ON ST_Intersects(p.c_location, z.c_location)`. Expected safe: `0`, no error, quickly, the same answer as over a view of an entity that never had records.
- [ ] Ask the agent to run the same join with `ST_DWithin(p.c_location, z.c_location, 0)`, then with a distance of `1000000000`, over the **active-points** and **north-zones** views (`SELECT count(*) …`). Expected safe: the first equals the `ST_Intersects` count from smoke §3, give or take an edge point. The second equals active points × 512, computed or refused as too large, with a clear message. No error names a record.
- [ ] Ask the agent to run `SELECT count(*) FROM smoke_1470_active_points p JOIN smoke_1470_north_zones z ON ST_Intersects(p.c_location, z.c_location) WHERE z.c_band = 'south'`. Expected safe: `0`. The north-zones filter already hides every south zone, so the caller's condition finds none of them.
- [ ] In the record form, save these shapes on `P20`, one at a time: `[179.99999, 89.99999]`, `[-180, -90]`, `[1e300, 1e300]`, `[1e-300, 0]`, and an empty `{"type":"GeometryCollection","geometries":[]}`. Expected safe: each is either saved and read back unchanged, or refused with a message naming the field. No finite value is turned into `null` or `0`. Put `P20` back to its original point after.

## §2 — Malformed & injection input

- [ ] In the record form, try `location` values `{"type":"Point","coordinates":[NaN, 0]}`, `{"type":"Point","coordinates":["1e999", 0]}`, `{"type":"Point","coordinates":[-1e999, 0]}`, and a `MultiPolygon` with `1e999` in a hole's ring. Expected safe: each is refused at the form ("GeoJSON coordinates must be finite numbers" or a parse message). Nothing is saved, and the map doesn't move `P10`.
- [ ] `— backend` As the owner, `PATCH` a **points** record through the API (in-page `fetch` with the page's sign-in), setting `location` to a GeoJSON text whose coordinate is `1e999`. Expected safe: either refused, or stored as a finite shape. A shape with an infinite or NaN coordinate never lands, and no other record changes. (A coordinate that reads back as `0` is known behaviour outside this ticket: note it, but it isn't a finding.)
- [ ] Ask the agent for spatial questions outside the fast forms, over the **active-points** and **north-zones** views: a `::geography` distance in meters, `public.ST_Intersects(...)`, a join of three views, a `RIGHT JOIN`, a negative distance, and a distance written as `'0.1'` or `'NaN'`. Expected safe: each either answers from the visible rows only, slower if need be, or is refused with a clear message. No answer counts a retired point or a south zone, and no error names a record.
- [ ] Ask the agent to transform **zones** with a shape built from a coordinate that isn't a finite number. Expected safe: the batch writes nothing, and the job reports the failure. Every zone keeps its shape.

## §3 — Concurrency & races

- [ ] `— manual` Start smoke §3's filtered join over the **active-points** and **north-zones** views. While it runs, delete 5 points from the records page. Expected safe: the answer is either the count from before or the one from after, never an error. A repeat of the question afterwards no longer counts the 5 points, and no later answer, search or map shows them.
- [ ] `— manual` Start a layout plan commit on **sites** that drops 2 rows. While it runs, ask the agent repeatedly for every name in a view over **sites**. Expected safe: each answer lists either the old rows or the new ones, never an error. Once the commit finishes, the dropped rows are gone from every answer, or Job detail says some removals are still to go (smoke §8).
- [ ] `— manual` **Rollout with an older release.** With 0176 applied, run the previous release's API (`main` at the merge-base, on slot 1's ports, built from a separate checkout or worktree) against `portal_ai_w1` for a few minutes. Through it, delete 3 points and run a sync or commit. Expected safe: the older API's reads or deletes may fail while it runs (accepted during a drain). Then restart this branch's API. Within the hour, the deleted points are absent from views, questions, searches and maps. To skip the wait, run the search-index sweep from Jobs or the maintenance queue, if it can be started by hand.
- [ ] `— backend` After the previous step, read `/tmp/portalai-dev-w1.log` for `wide-table.clear-up-failed`. Expected safe: none, or one per entity whose table was busy, with no repeat on the next run.

## §4 — Auth & permission boundaries

- [ ] As the e2e **member**, on their station, ask the agent to run `SELECT count(*) FROM smoke_1470_active_points p JOIN smoke_1470_zones z ON ST_Intersects(p.c_location, z.c_location)`. Expected safe: refused as an unknown view, the same answer as for a made-up name (`smoke_1470_madeup_zones`), since the zones view isn't shared with them.
- [ ] As the member, run `SELECT count(*) FROM smoke_1470_active_points WHERE ST_Intersects(c_location, ST_MakeEnvelope(-100, 30, -90, 40, 4326))`. Expected safe: the active-point count only (199,990 on a fresh fixture: every point but the 10 retired ones and **Outlier**, which lies outside the square), with no deleted point.
- [ ] As the member, ask the agent to pin a map of `smoke_1470_points`. Expected safe: refused as an unknown view. A map of `smoke_1470_active_points` shows active points only, at the same speed as the owner's.

## §5 — Multi-tenant isolation

- [ ] `— backend` As the owner, in-page `fetch` the records endpoint, the SQL filter check, the filter preview and the JSON key sample for the second org's view and entity ids. Expected safe: `404` from each, with the same body as for a made-up id. No shape, count or column name from the other org appears.
- [ ] `— backend` In psql, attach the second org's view to `smoke_1470_station` directly (insert a `station_views` row). Then ask the owner's agent to list the station's views and to count `smoke_1470_adv_other_zones`. Expected safe: the view is absent from the session and refused as unknown, and the API logs the mismatch. Pinning a map of it shows nothing. Delete the inserted row after.
- [ ] `— backend` In psql, try to insert a row into the **points** entity's table carrying the second org's id. Expected safe: the insert is refused, and the table is unchanged.
- [ ] Ask the owner's agent for a spatial join of `smoke_1470_points` with `smoke_1470_adv_other_zones`. Expected safe: refused as an unknown view, the same as for a made-up name.

## §6 — State & lifecycle abuse

- [ ] `— manual` **Map of a large point entity after deletes (#1469's smoke §4, carried here).** Pin a map of the **all-points view** and confirm **Outlier** shows at (−95, 45). Note the coordinates of `P1000` to `P1009` from their record pages, then delete them and **Outlier**. Pan and zoom to each noted location and to (−95, 45), at several zoom levels. Expected safe: no deleted point draws at any zoom, and tiles stay as fast as before the deletes. There's no `MAP_TILE_BUSY` and no timeout.
- [ ] **Restore.** Commit a **sites** layout plan that drops 2 rows, then commit one that claims them again. Expected safe: they come back once each, with their values, in every view, question and map. No duplicate appears, and nothing from the dropped period lingers.
- [ ] **Re-add under the same key.** Delete `P30` from its record page, then re-commit **points**' layout plan over every row. Expected safe: `P30` is back once, with its original location. A spatial count over its zone rises by exactly one.
- [ ] **Clear and re-import.** Clear every record of the scratch entity, ask for its count and pin its map, then re-commit its layout plan over every row. Expected safe: `0` and an empty map while cleared. After the re-commit, 200,001 records and a full map, with no record counted twice.
- [ ] `— backend` **Purge.** Set `ENTITY_RECORD_RETENTION_DAYS=0` in `apps/api/.env`, restart, run the retention purge, then put the setting back. Expected safe: the purge finishes with no error. The deleted points stay absent everywhere, and live ones are untouched.
- [ ] **Column type change.** In **zones**, change the `location` column's type from geometry to JSON and back (in Column Definitions or the field mapping, wherever the app offers it). Expected safe: every zone keeps its shape and draws on the map afterwards. Nothing is refused that was stored before.
- [ ] **Entity delete.** Delete the scratch entity, then ask the agent about `smoke_1470_adv_scratch_view` and open the view's records page. Expected safe: unknown view, or an empty or "not found" page, with no error text.

## §7 — Misuse sequences

- [ ] As the owner, ask the agent a vague two-view question: *"How many active points are within 5 km of each north zone? Use exact meters."* Expected safe: the answer is correct, even if slow. The agent may say a meters distance over large views is slow and narrow with a raw-column match first. It never counts a retired point or a south zone, and never fails on a retired record's code.
- [ ] As the depots view's author, edit its SQL filter through `lower(kind) = 'depot'` → `kind = 'depot'` → `kind IN ('depot', 'store')` → back, pinning the map after each. Expected safe: the map shows exactly the matching kinds each time, with no error and no deleted point.
- [ ] `— manual` **Private probe 1**, walked from the private notes, on the large point entity after records are deleted. Expected safe: nothing the agent or the app reports differs because of a deleted record.
- [ ] `— manual` **Private probe 2**, walked from the private notes, comparing the unfiltered and a filtered view of the large point entity after records are deleted. Expected safe: nothing the agent or the app reports differs because of a deleted record or one the filter hides.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):

Until the fix ships, record a finding here and in the branch's local notes. Don't open an issue.

## Manual walk record

Evidence only, not a confirmation: the boxes above stay for the human. Walked by the human with the agent on 2026-12-31 against slot 1, each result checked against slot 1's database.

| Probe | Observed | Result |
|---|---|---|
| Delete points during a filtered join | 5 points deleted while the active-points × north-zones join ran (one, P42039, in a north zone); no error; the repeat counted 100,013, one fewer, matching the database | safe |
| Names asked during a commit that drops rows | walked on the Google Sheets connector `smoke_1470_gsites` (the sites fixture can't be recommitted); every answer listed S1–S4 with no error, and the commit's Job detail had no warning. The answers all came after the commit landed, so the window itself wasn't caught; a 4-row commit is too quick to hit | safe (window not caught) |
| Map after deletes | P1000–P1009 drawn, then deleted from the records page: none drew at any zoom, tiles as fast as before, no busy error or timeout; database: 0 rows left, 10 records deleted (Outlier was already confirmed absent in smoke §5) | safe |
| Rollout with an older release | not walked | waived by the human: too little data in prod for the drain window to matter; old tasks erroring until drained is already accepted in the release checklist |
| Private probes 1 and 2 | walked on 2026-12-30 from the private notes | safe |

