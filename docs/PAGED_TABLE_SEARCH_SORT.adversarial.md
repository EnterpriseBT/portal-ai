# paged-table-search-sort — Adversarial Review

Adversarial probes for [#1305](https://github.com/EnterpriseBT/portal-ai/issues/1305): a paged table and Show data search and sort a query handle's whole result on the server (`GET /api/portal-sql/handle/:id?search=&sortBy=&sortDir=`), each view a derived handle built from the parent's query. **Branch under test:** `feat/1305-paged-table-search-sort` (PR [#1319](https://github.com/EnterpriseBT/portal-ai/pull/1319)).

Probes are agent-walkable unless tagged `— manual` (needs a human: a second identity or org) or `— backend` (a request, `redis-cli` or `psql` probe outside the browser). An in-page `fetch` with the signed-in token counts as agent-walkable. **Safe** below means: refused with a typed 4xx, or answered correctly, with no other user's rows, no SQL error text, no derived handle id in any response, and no build or charge that shouldn't happen.

## Preflight

### Environment

- [ ] `git checkout feat/1305-paged-table-search-sort && git pull --ff-only`, `npm install && npm run build --workspace=packages/core`, restart `npm run dev` (no migration).
- [ ] Note the handle id of the table under test from DevTools → Network (`/api/portal-sql/handle/qh-…`). Probes that send requests use it as `<H>`.

### Fixtures

- [ ] The smoke's **capped120k** entity (120,000 rows), its view on a station, and a portal showing **"Show me the capped120k records."** (the "§1 table"), as in `docs/PAGED_TABLE_SEARCH_SORT.smoke.md` → Preflight.
- [ ] §4 and §5 need a **second identity**: a member of the same org without read on the capped120k view (`e2e:use member`), and a user in a **different org** (`e2e:seed` second org, or any other local org's owner).
- [ ] §3 and §6 probes that count builds set `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN=3` in `apps/api/.env` and restart the API. — backend

### Reset between runs

- [ ] Remove `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN` and restart the API. Re-attach anything detached. Delete probe pins. Read-only otherwise.

## §1 — Boundary & limit inputs

- [ ] Search exactly **200** characters (`"Row 1" + 195 spaces`, or 200 × `a`) — the request is accepted (200, "No rows match your search." or matches), not refused; **201** characters is refused `400 PORTAL_SQL_INVALID_QUERY` naming `search` (walked in the smoke §3).
- [ ] Search only spaces (`"     "`) — treated as no search: the request carries no `search` (or the server trims it to none), the table shows the full result, and no derived handle is built (`redis-cli -h redis hlen portal-sql:handle:<H>:views` unchanged). — backend for the Redis read
- [ ] In-page: `GET <H>?limit=100&offset=0&sortDir=desc` (sortDir without sortBy) — `400 PORTAL_SQL_INVALID_QUERY`, nothing built.
- [ ] In-page: `GET <H>?limit=100&offset=99900&search=Row 1199` (an offset far past the 111 matches) — 200 with an empty page and the true total (111), no error and no rows from outside the search.
- [ ] In-page: take a `nextCursor` from a **`search=Row`** page past the saved rows, then send it with **`search=Row 2`** (or with no search) — refused with a 4xx (the cursor is bound to its view), never a page of the other view's rows. — backend
- [ ] Open 21 different searches on the §1 table (`Row 1` … `Row 21`, a minute apart or with the limit unset), then search `Row 1` again — it loads the right 31,112 matches (the oldest view was evicted and rebuilt), and `hlen portal-sql:handle:<H>:views` stays at 20. — backend for the Redis read

## §2 — Malformed & injection input

- [ ] Search **`'); DROP TABLE capped120k; --`** — "No rows match your search.", no error, and capped120k still has 120,000 rows (`SELECT count(*)` in psql). — backend for the count
- [ ] Search **`\`**, then **`%\_`**, then **`Row 1\`** — each is matched as literal text (no matches, no error, no 500), so the backslash can't escape the LIKE pattern or the string literal.
- [ ] Search **`Row 1"; SELECT pg_sleep(10); --`** — answers at once with no matches; the request doesn't take 10 seconds.
- [ ] Search **`Ŕow 1`**, **`行 1`** and an emoji — no error; non-ASCII text is matched literally.
- [ ] In-page: `GET <H>?limit=100&offset=0&search=%00` — `400 REQUEST_INVALID_CHARACTERS`, nothing built.
- [ ] In-page: `GET <H>?limit=100&offset=0&sortBy=c_name%22%20DESC%3B%20--&sortDir=asc` (`sortBy` = `c_name" DESC; --`) — `400 PORTAL_SQL_INVALID_QUERY` "Can't sort by …: it isn't a column of this result.", with no SQL error text.
- [ ] In-page: `sortDir=sideways`, and `search=a&search=b` (a repeated key) — each `400 PORTAL_SQL_INVALID_QUERY`, never a 500.

## §3 — Concurrency & races

- [ ] Open the §1 portal in **two tabs** and search **`Row 77`** in both within a second — both show "1–100 of 11,111", and the build runs once: with the limit at 3, two more new searches still pass before a 429 (a shared build is charged once). — backend for the limit
- [ ] Type **`Row 1`**, wait for its page, then type **`Row 12`** and at once clear the box, then type **`Row 3`** — the table ends on `Row 3`'s matches ("… of 11,111") and the status says so; no page from an earlier search overwrites it when it arrives late.
- [ ] Search **`Row`** sorted by **c_name**, and close the tab while the build is running (within a second) — the API log shows the statement cancelled with the request (no build left running), and reopening the search builds it normally. — backend for the log

## §4 — Auth & permission boundaries

- [ ] As the **member without read** on the capped120k view, send `GET <H>?limit=100&offset=0&search=Row 11` with the owner's handle id — `404 READ_HANDLE_EXPIRED` (or 403), no rows, and no new entry in `portal-sql:handle:<H>:views` (nothing built for them). — manual
- [ ] As the owner, detach the view from the station, wait 30 s, then request **an already-built search** (`search=Row 11`, cached in Redis) by `fetch` — refused like a new one ("This result is no longer available to you."); a built view doesn't outlive the parent's access check. Re-attach after.
- [ ] Refused sorts don't spend the budget: with the limit at 3, send five `sortBy=nope` requests, then three new searches — the five get 400, and the three searches all load (only the 4th new one gets 429). — backend for the limit

## §5 — Multi-tenant isolation

- [ ] As a user in **another org**, `GET /api/portal-sql/handle/<H>?limit=100&offset=0&search=Row 11` and `…&sortBy=c_amount&sortDir=desc` — `404`, no rows, no count, and nothing built under `<H>`. — manual

## §6 — State & lifecycle abuse

- [ ] Search **`Row`** sorted by **c_record_no** descending, page past the saved rows (page 1,001+), then delete the parent's keys (`redis-cli -h redis --scan --pattern 'portal-sql:handle:<H>:*' | xargs redis-cli -h redis del`) and press **Next** — the table runs again ("Rows now come from a fresh run."), keeps the search and sort, and shows the right next rows or starts over at page one; never rows from another view or a 500. — backend for the delete
- [ ] Delete one derived handle only: `redis-cli -h redis hget portal-sql:handle:<H>:views <viewKey>` → `<D>`, then delete `<D>`'s keys and page the searched table — the view is rebuilt on its next request (charged once), with the right rows. — backend
- [ ] Soft-delete a capped120k record that matches `Row 11` (from the entity's records page), then search **`Row 11`** again in a **new** portal — 11,110 matches; in the old table, the already-built view may still show 11,111 until it re-runs, which is the documented snapshot behaviour, not a leak.
- [ ] Responses never name the derived handle: in DevTools, every search and sort response's body and URL carries only `<H>`, never another `qh-…` id.

## §7 — Misuse sequences

- [ ] Sort **c_amount** descending, search **`Row 11`**, page 3, clear the search, set **Rows per page** to 25 — the table is on page one, still sorted by c_amount descending, "1–25 of 120,000"; no stale cursor sends an error.
- [ ] Pin the §1 table while it's searched for **`Row 11`** and sorted — the pin opens unsearched and unsorted ("1–100 of 120,000") with its own search box; the reader's view isn't part of the pin.
- [ ] Search the same result in its chat table (**`Row 11`**) and in a chart's **Show data** (**`Row 2`**) at once — each shows its own matches; neither's page or count leaks into the other.
- [ ] In Show data, trigger a 429 (limit at 3, four new searches) — the table, its rows and the typed search stay, the error is above them with **Retry**, and Retry after the wait loads the search (fixed in `19be756e0`).

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/station/portal/entity/handle ids):
