# paged-table-search-sort — Smoke Suite

Manual smoke test for [#1305](https://github.com/EnterpriseBT/portal-ai/issues/1305): a table over a query handle, and Show data, search and sort the whole result on the server, past the 100,000 saved rows where the result pages that far. **Branch under test:** `feat/1305-paged-table-search-sort` (PR [#1319](https://github.com/EnterpriseBT/portal-ai/pull/1319)).

Run **§Preflight** once. After it, each section is independent. Steps are agent-walkable (`/smoke-walk`) unless tagged `— manual` (needs a human: a screen reader, a second identity, a custom tool) or `— backend` (a psql, redis-cli or `.env` step outside the browser).

---

## Preflight

### Environment

- [ ] `git checkout feat/1305-paged-table-search-sort && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (core's `DataTableBlock` gained `paging.search` / `paging.sort`, and `partialDataNote` a `scope`; the API and web read the built dist). No migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). Restart the API if it was already running: nodemon watches `apps/api/src` only, so it keeps a stale core.
- [ ] Sign in lands on the dashboard (`/`).

### Fixtures

The walk needs one entity of **120,000 rows**, so a search or sort can reach rows past the 100,000 saved ones. It's the #1267 fixture; if **capped120k** still exists locally, reuse it.

- [ ] Generate the file — backend:
  ```bash
  node -e 'const n=120000,o=["record_no,name,amount,lat,lng"];for(let i=1;i<=n;i++)o.push(`${i},Row ${i},${i%500},${(i%140)-70+0.5},${(i%340)-170+0.5}`);require("fs").writeFileSync("/tmp/capped-120k.csv",o.join("\n")+"\n")'
  ```
- [ ] Import its first 20 rows through **Connectors → Catalog → File Upload → Connect** (`head -21 /tmp/capped-120k.csv > /tmp/capped120k.csv`; **Select entire sheet**, **+ Add row axis**, **+ Create new entity** labelled **capped120k**, **Interpret**, **Commit plan**).
- [ ] Add rows 21–120,000 — backend: the `psql` block in `git show 99059751a:docs/CAPPED_RESULTS.smoke.md` (Fixtures, third step), with `E` = the entity id from its page's URL. It ends `SELECT count(*) … -- 120000`.
- [ ] On **Views → Create View**, make a view of **capped120k** (label and key `capped120k`) and add it to a station (**More actions → Edit → Views**). The station's toolpacks include **Data Query**, and **Visualize** for §5.
- [ ] §5 needs a plan with Visualize. The e2e fixture org is on **standard**; for the walk run `npx portalai org set-tier <org id> pro --env local --yes`, and set it back to `standard` afterwards. — backend
- [ ] Open a new portal on that station. Prompts below are sent in it unless a step says otherwise.

A result names the entity's columns `c_record_no`, `c_name`, `c_amount`, `c_lat` and `c_lng`, and the steps below use those names. Counts the steps rely on (`c_name` is `Row <c_record_no>`):

| Search | Matches | Of them past the 100,000 saved rows |
|---|---|---|
| `Row 11` | 11,111 (11, 110–119, 1,100–1,199, 11,000–11,999, 110,000–119,999) | 10,000 |
| `Row 1199` | 111 (1,199, 11,990–11,999, 119,900–119,999) | 100 |
| `Row` | 120,000 | 20,000 |

### Reset between runs

- [ ] Read-only apart from the fixture. Restore `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN` after §7, re-attach anything §6 detaches, and set the org's tier back after §5.

## §1 — A search covers every row (slices 3–5)

- [ ] Prompt: **"Show me the capped120k records."** The table reads **"1–100 of 120,000"**, and a search box named **"Search Query results"** now shows beside the pager.
- [ ] Type **`Row 11`** in the search box. No request goes out while typing; about 300 ms after the last key, one `GET /api/portal-sql/handle/<id>?limit=100&offset=0&search=Row+11` is sent (DevTools → Network).
- [ ] The pager reads **"1–100 of 11,111"** and every row's `c_name` contains "Row 11".
- [ ] The status line announces **"11,111 rows match"** once (read the table's `role="status"` text; it doesn't repeat on page changes).
- [ ] Press **Go to last page** (shown when every match is saved) or page with **Next** to the end: the last pages hold rows with `c_record_no` over 100,000 (the result has no order, so they're mixed with lower ones): the search reached rows past the saved 100,000.
- [ ] Clear the search box: the table returns at once (no 300 ms wait) to **"1–100 of 120,000"**, page one, with the result's own rows.
- [ ] Type **`Row`**: the pager reads **"… of 120,000"**. Page to **"99,901–100,000"** with **Go to last saved page**, then **Next**: it reads **"100,001–100,100 of 120,000"**, the request carries `cursor=…&search=Row` and no `offset`, and no row repeats the previous page's. — the agent may read the network instead of the rows

## §2 — A sort covers every row (slices 3–5)

- [ ] On the §1 table with the search cleared, click the **c_amount** header. The header reports `aria-sort="ascending"`; the request carries `sortBy=c_amount&sortDir=asc`; the first page's `c_amount` values are all `0`.
- [ ] The status line announces **"Sorted by c_amount, ascending"**.
- [ ] Click **c_amount** again: `aria-sort="descending"`, `sortDir=desc`, the first rows' `c_amount` is `499`. A third click: no `aria-sort`, no `sortBy` in the request, and the table is back in the query's own order at page one.
- [ ] Sort **c_record_no** descending and page past the saved rows (**Go to last saved page**, then **Next**): page **"100,001–100,100"** shows `c_record_no` 20,000 down to 19,901, with no gap and no repeat across the boundary.
- [ ] Search **`Row 1199`** while sorted by **c_record_no** descending: **"1–100 of 111"**; the first row is `Row 119999` and the last on page two is `Row 1199`.

## §3 — No matches, literal search, and limits (slices 1, 3, 4)

- [ ] Search **`zzz`**: the table body says **"No rows match your search."**, the pager is hidden, and the search box still holds `zzz`. Clear it: the full table returns at page one.
- [ ] Search **`%`**, then **`_`**, then **`Row 1'`**: each says **"No rows match your search."** (a wildcard would have matched every row), and none shows an error.
- [ ] Paste 201 characters into the search box: the table shows the server's refusal (400 `PORTAL_SQL_INVALID_QUERY`, the first failing field named), and editing the text recovers. — the agent may send the request in-page instead
- [ ] A table whose rows fit one page — prompt **"Show capped120k records with record_no under 30."** — searches and sorts in the browser: typing in its search filters at once, and DevTools shows no handle request carrying `search` or `sortBy`.

## §4 — A result that can't continue, and combined results (slice 2, code review)

- [ ] Prompt: **"Run exactly this SQL and show the rows: `SELECT * FROM capped120k ORDER BY c_amount * 2`"** (a sort by a calculation the result doesn't output, which a cursor can't carry). The table says the rest can't be paged here. Search **`Row 11`**: the pager reads **"… of 11,111"**, so the search still ran over the whole result, not just the saved rows.
- [ ] Prompt: **"Run exactly this SQL and show the rows: `SELECT a._record_id AS id, b._record_id AS id, a.c_name FROM capped120k a JOIN capped120k b ON a.c_record_no = b.c_record_no WHERE a.c_record_no <= 300`"**. Search **`Row 29`**: it finds the matching rows (no query error). Click the **id** header: the table says **"Can't sort by id: the result has more than one column by that name."**, the header returns to unsorted, and the rows stay.
- [ ] Prompt: **"Run exactly this SQL and show the rows: `SELECT c_record_no, json_build_object('n', c_name) AS meta FROM capped120k WHERE c_record_no <= 300`"**. Click the **meta** header: the rows sort (by the JSON text), with no error.

## §5 — Show data and the pin page search the same way (slice 5)

- [ ] Prompt: **"Run exactly this SQL and chart c_amount against c_record_no as a scatter plot: `SELECT * FROM capped120k`"** (every column, so Show data has `c_name` to search and `_record_id` to page past the saved rows by). Open **Show data** under the chart: its table has a search box named after the chart (**Search <chart title> data**) beside its pager.
- [ ] Search **`Row 11`**: **"1–10 of 11,111"**. Keeping the search, sort by **c_record_no** descending: the first row is `Row 119999`.
- [ ] Clear both, set **Rows per page** to **100**, press **Go to last saved page**, then **Next**: **"100,001–100,100 of 120,000"** (Show data now pages past the saved rows too).
- [ ] **Pin result** on the §1 table and open the pin's page. Its table searches (**`Row 11`** → **"… of 11,111"**) and sorts (**c_amount** descending) as in the chat.
- [ ] As a second member who can read the pin but not the **capped120k** view, open the pin's page and search **`Row 11`**: the matches load (the pin reads as its definer). — manual

## §6 — Expiry, lost access, and a re-run (slices 3, 5)

- [ ] **Expiry keeps the view.** On the §1 table, search **`Row 11`** and go to page 3. Delete the parent handle's keys — backend: `redis-cli -h redis --scan --pattern 'portal-sql:handle:<parent id>:*' | xargs redis-cli -h redis del` (the parent id is the one in the request URL). Press **Next**: the table runs again, still searched for `Row 11`, and says **"Rows now come from a fresh run."**
- [ ] **Lost access.** On a searched table, detach **capped120k**'s view from the station, wait 30 seconds, then type a new search (**`Row 12`**). The table is replaced by **"This result is no longer available to you."**, with no rows, pager or Retry. Re-attach the view afterwards.
- [ ] **A refused sort is dropped.** With the §1 table sorted by **c_amount**, ask: **"Show me only c_record_no and c_name from capped120k."** On the new table nothing is sorted (or, if the sort carried over, the table says **"Can't sort by c_amount: it isn't a column of this result."** and shows rows in the result's own order). Either way the table is usable. — manual (depends on whether the widget's handle changes in place)

## §7 — A search is limited per user, built once (slice 3)

- [ ] Set `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN=3` in `apps/api/.env` and restart the API. — backend
- [ ] On the §1 table, search **`Row 1`**, **`Row 2`** and **`Row 3`** within a minute (each builds once). Search **`Row 1`** again: it loads, since that search is already built and isn't counted again.
- [ ] Search **`Row 4`**: the table shows **"Too many table page requests."** with **Retry**; the response is `429 PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED` with a `Retry-After` header.
- [ ] Pages of an already-built search within its saved rows still load during the wait. **Settings → Billing** usage is unchanged.
- [ ] Remove the setting and restart the API. — backend

## §8 — A result with no query to re-run searches its saved rows (slice 2)

- [ ] From a custom tool whose rows are staged as a handle of more than 100,000 rows, show the table and search it: it says **"Search and sort cover the first 100,000 rows of N; the rest isn't included."**, and the response carries `scope: "saved"`. — manual (needs a custom toolpack returning over 100,000 rows; the integration and unit suites cover the saved-copy path otherwise)

## §9 — Help and announcements (slice 6)

- [ ] **Help → Glossary**, "Query Handle": "A table pages, searches and sorts through every row".
- [ ] **Help → Troubleshooting**, search **"sort a big table"** and **"search a big table"**: the top result is **"I only see some of my rows"**, whose fix says search and sort cover every row, and whose cause says a result that stops at its saved copy searches only that copy.
- [ ] With VoiceOver or NVDA on the §1 table: a search is announced once as its page arrives (**"11,111 rows match"**), a sort as **"Sorted by c_amount, descending"**, focus stays in the search box, and typing isn't interrupted by announcements for text not yet searched. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/portal/entity/handle ids):
