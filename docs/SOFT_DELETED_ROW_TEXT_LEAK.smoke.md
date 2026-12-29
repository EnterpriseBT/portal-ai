# soft-deleted row text leak — Smoke Suite

Manual smoke test for [#1469](https://github.com/EnterpriseBT/portal-ai/issues/1469): a search or filter on a view no longer fails, or behaves differently, because of a record that was deleted. Every curated view in a caller's session now runs its organization and deleted-record guard before the caller's own conditions. The source under a stored SQL filter does the same unless the filter can't fail on any value.

**Branch under test:** `fix/1469-soft-deleted-row-text-leak` (PR to be opened after review; ships in the same release as #1470).

Run **§Preflight** once. After that the sections are independent. Steps tagged `— manual` need a human. Steps tagged `— backend` are checked from the API log, `psql` or the PR body. Every other step can be walked by `/smoke-walk`.

Filing bugs: use the template at the bottom, and keep the issue text behaviour-only until this fix ships.

---

## Preflight

### Environment

- [ ] `git checkout fix/1469-soft-deleted-row-text-leak` in its worktree, then `npm run worktree:up -- --e2e` (slot 4: web :3040, API :3041).
- [ ] `npm run build --workspace=packages/core`, then `npm run dev:agent`. No migration on this branch.
- [ ] Sign in as the e2e owner and land on the dashboard of the `e2e-fixture` org.

### Fixtures

| Alias | Shape | How |
|---|---|---|
| **sites** | A File Upload entity `smoke_1469_sites` with text columns `name`, `code` and `note`, and 6 records. Live rows have whole-number codes (`10`, `20`, `30`, `40`, `50`). One more row, **Retired depot**, has code `N/A`. | Import a CSV with those rows, then delete **Retired depot** from the records page. |
| **all-sites view** | A curated view over **sites** with no filter. | Views → Create view. |
| **coded-sites view** | A curated view over **sites** with the SQL filter `code::int >= 20`. | Views → Create view → SQL filter. |
| **named-sites view** | A curated view over **sites** with the SQL filter `name LIKE 'S%'`. | As above. |
| **station** | A station with the `data_query` toolpack and the three views attached. | Stations → Create station. |

The deleted record's code is the only value in the entity that can't be read as a number. That is what each section relies on.

### Reset between runs

- [ ] Delete the three views, the station and the **sites** connector, then re-import. Nothing else changes state.

## §1 — A caller's condition over an unfiltered view (slice 2)

- [ ] In the station's portal, ask: "Using sql_query on the all-sites view, list name and code where code::int > 15, ordered by code."
- [ ] Expected: four rows (codes 20, 30, 40, 50), no error, and no mention of **Retired depot** or `N/A` anywhere in the answer or the tool result.
- [ ] Ask: "Using sql_query on the all-sites view, count the rows where code::int > 0."
- [ ] Expected: `5`.
- [ ] Records page for the all-sites view: search `depot`.
- [ ] Expected: no records, no error toast.

## §2 — A stored SQL filter that could fail on a deleted value (slice 3)

- [ ] Open the coded-sites view's records page as its author.
- [ ] Expected: four records (codes 20–50), no error, no warning, and no hint that any other record exists.
- [ ] Edit the view: the SQL filter's preview shows the same four records and no error.
- [ ] Share the coded-sites view **Read** with the e2e **member**, sign in as them and open its records page. (The member reads no entity of their own, so the share is their only access.)
- [ ] Expected: the same four records, no error.
- [ ] In the portal, ask: "Using sql_query on the coded-sites view, list every name and code."
- [ ] Expected: the same four rows, no error.

## §3 — A row-safe stored filter still answers the same (slices 1 and 3)

- [ ] Open the named-sites view's records page.
- [ ] Expected: only the live records whose name starts with `S`. The deleted record never appears, even if its name matches.
- [ ] In the portal, ask: "Using sql_query on the named-sites view, list names containing 'depot'."
- [ ] Expected: no rows, no error.
- [ ] `— backend`: the API log shows no statement-timeout or barrier warning for these reads.

## §4 — Map tiles over an unfiltered view (slice 2)

- [ ] `— manual` With a point-geometry entity in the fixture org (any connector whose records carry a location), pin a map of its unfiltered view and pan and zoom across several tiles.
- [ ] Expected: tiles load at the same speed as on `main`, with no `MAP_TILE_BUSY` and no timeout.
- [ ] `— backend` The tile-session integration tests on this branch pass. They cover lifting the barrier for a row-safe tile, including a well-formed `LIKE`.

## §5 — Measurements, docs and release note (slice 4)

- [ ] `— backend` The PR body carries the measurement table from slice 4, and no read is near the 30 s limit at the measured sizes. The unfiltered spatial join is the known slow case: it's fixed by #1470, which ships in the same release.
- [ ] `— backend` `git diff main...HEAD -- apps/api/drizzle` is empty: no migration.
- [ ] `— backend` `docs/DEPLOYMENT_SECURITY_REVIEW.md` says every curated session view is a barrier, and `release-notes/unreleased/1469-soft-deleted-row-text-leak.md` reads in the user's terms.

## §6 — Error and edge cases

- [ ] In the portal, ask: "Using sql_query on the all-sites view, list name where code::int > 15 and note is null." Expected: the matching live rows, no error.
- [ ] A query whose condition fails on a **live** value still errors as before. Temporarily edit a live record's code to `abc`, then repeat §1's first prompt. Expected: the usual conversion error, naming no other record. Then restore the code.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro (behaviour only: no query plans or internals) · Identifiers (org, view and entity ids):
