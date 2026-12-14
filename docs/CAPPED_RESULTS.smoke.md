# capped-results — Smoke Suite

Manual smoke test for [#1267](https://github.com/EnterpriseBT/portal-ai/issues/1267): every table, chart, map and Show data view says when it shows part of a result (with the true total), a large table pages past the 100,000 saved rows to its last row, and the agent keeps a capped result's true total. **Branch under test:** `feat/1267-capped-results` (PR [#1306](https://github.com/EnterpriseBT/portal-ai/pull/1306)).

Run **§Preflight** once. After it, each section is independent. Steps are agent-walkable (`/smoke-walk`) unless tagged `— manual` (needs a human: a screen reader, a judgment) or `— backend` (a psql, redis-cli or `.env` step outside the browser).

---

## Preflight

### Environment

- [ ] `git checkout feat/1267-capped-results && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (core gained `PartialDataNotice` and `partialDataNote`, and lost `TABLE_DISPLAY_ROW_LIMIT`; the API and web read the built dist). No migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000); restart the API if it was already running, since it keeps a stale core (nodemon watches `apps/api/src` only).
- [ ] Sign in lands on the dashboard (`/`).

### Fixtures

The saved copy's cap is fixed at 100,000 rows, so the walk needs one entity of **120,000 rows**.

- [ ] Generate the file — backend:
  ```bash
  node -e 'const n=120000,o=["record_no,name,amount,lat,lng"];for(let i=1;i<=n;i++)o.push(`${i},Row ${i},${i%500},${(i%140)-70+0.5},${(i%340)-170+0.5}`);require("fs").writeFileSync("/tmp/capped-120k.csv",o.join("\n")+"\n")'
  wc -l /tmp/capped-120k.csv   # 120001
  ```
  `amount` repeats every 500 rows, so ordering by it leaves long ties that only the record id orders.
- [ ] Import its first 20 rows through **Connectors → Catalog → File Upload → Connect**: `head -21 /tmp/capped-120k.csv > /tmp/capped120k.csv`, upload that, **Select entire sheet**, **+ Add row axis**, **+ Create new entity** labelled **capped120k**, **Interpret**, **Commit plan**. (The whole 120,000-row file fails at Interpret with `LAYOUT_PLAN_INTERPRET_FAILED`, which is outside this ticket.)
- [ ] Add rows 21–120,000 — backend. Take the entity id from the URL of its page (`E`), then:
  ```bash
  cd apps/api && set -a && . ./.env && set +a
  E=<entity id>
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v E="$E" -v T="er__$E" <<'SQL'
  BEGIN;
  CREATE TEMP TABLE g AS
    SELECT gen_random_uuid()::text AS id, i,
           ((i % 140) - 70 + 0.5)::numeric AS lat, ((i % 340) - 170 + 0.5)::numeric AS lng
    FROM generate_series(21, 120000) i;
  CREATE TEMP TABLE src AS
    SELECT created_by, organization_id FROM entity_records WHERE connector_entity_id = :'E' LIMIT 1;
  INSERT INTO entity_records (id, created, created_by, organization_id, connector_entity_id, data, source_id, checksum, synced_at, origin, is_valid)
    SELECT g.id, (extract(epoch FROM now()) * 1000)::bigint, src.created_by, src.organization_id, :'E',
           jsonb_build_object('lat', lat::text, 'lng', lng::text, 'name', 'Row ' || i, 'amount', (i % 500)::text, 'record_no', i::text),
           'row-' || (i + 1), md5(i::text), (extract(epoch FROM now()) * 1000)::bigint, 'sync', true
    FROM g, src;
  INSERT INTO :"T" (entity_record_id, organization_id, synced_at, is_valid, source_id, c_name, c_record_no, c_amount, c_lat, c_lng)
    SELECT g.id, src.organization_id, (extract(epoch FROM now()) * 1000)::bigint, true, 'row-' || (i + 1), 'Row ' || i, i, i % 500, lat, lng
    FROM g, src;
  COMMIT;
  ANALYZE :"T";
  SELECT count(*) FROM :"T" WHERE deleted IS NULL;   -- 120000
  SQL
  ```
- [ ] On **Views → Create View**, make a view of **capped120k** (label and key `capped120k`), then add it to a station through the station's **More actions → Edit → Views**. The station's toolpacks must include **Data Query** and, for §4 and §5, **Visualize** and **GIS**.
- [ ] §4 and §5 need a plan with Visualize and GIS. The e2e fixture org is on **standard**, which has neither; for the walk run `npx portalai org set-tier <org id> pro --env local --yes`, and set it back to `standard` afterwards.
- [ ] Open a new portal on that station. Prompts below are sent in it unless a step says otherwise.

### Reset between runs

- [ ] Read-only apart from the fixture: no reset needed. Restore `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN` after §7 and re-attach anything §6 detaches.

---

## §1 — A large table pages to its last row (slices 4–6)

- [ ] Prompt: **"Show me the capped120k records."**
- [ ] The agent answers in one sentence with the true count, e.g. "Found 120,000 …". It never gives "100,000", "100,001" or "5,000" as the count, and never says the table is capped.
- [ ] The table shows rows 1–100, and the pager reads **"1–100 of 120,000"**. There is no search box and no Last-page button.
- [ ] Set **Rows per page** to **100** (the default) and page with **Next**. Within the first 100,000 rows the page range advances by 100 each time.
- [ ] Jump near the cap: change Rows per page to **25**, then back to **100**; the table returns to page one (**"1–100 of 120,000"**).
- [ ] Page from **"99,901–100,000"** to the next page: it reads **"100,001–100,100 of 120,000"** and shows rows whose `record_no` continue the order (no gap, no repeat with the previous page). — manual (reaching page 1,000 by Next is slow by hand; an agent walk may set the page through repeated Next or read the network)
- [ ] Keep paging with **Next** to the end. The last page reads **"119,901–120,000 of 120,000"** and **Next** is disabled.
- [ ] From a page past 100,000, press **Previous**: the page before it loads (the same rows as when first visited).
- [ ] DevTools → Network: a page within the first 100,000 rows requests `GET /api/portal-sql/handle/<id>?limit=100&offset=<n>`; a page past it requests `?limit=100&cursor=<…>` with no `offset`. The response carries `range`, `truncated: true`, `matchedCount: 120000`, `continuable: true` and `nextCursor`, and no `sampled` field.

## §2 — Ordered, tied and inserted rows page once each (slice 5)

- [ ] Prompt: **"Run SQL over capped120k ordered by amount descending, then record_no, and show every row."** The SQL the agent runs has `ORDER BY` on plain columns and no `LIMIT`.
- [ ] Page past row 100,000 (as in §1). Rows on each side of the boundary follow the order: `amount` never rises within the descending run, and no `record_no` appears twice across the boundary pages.
- [ ] Prompt: **"Show capped120k ordered by amount."** (ties on every `amount` value). Page past 100,000: every page holds 100 distinct rows, and the boundary page continues the tie run it was in.
- [ ] While on a page past 100,000, add one record whose `amount` sorts after the current page (e.g. edit a record's `amount` on the entity page, or import one more row), then press **Next**: the new row appears in its place further on; no row already shown appears again. — manual

## §3 — A result that can't continue says so (slice 6)

- [ ] Prompt: **"Show capped120k ordered by amount times two."** The SQL orders by an expression (`ORDER BY amount * 2`).
- [ ] Above the table: **"Showing the first 100,000 of 120,000 rows. The rest can't be paged here."**
- [ ] The pager reads **"… of 120,000"**; paging to **"99,901–100,000"** works and **Next** is then disabled.
- [ ] Prompt: **"Join capped120k with itself on amount and show the record numbers."** (a join; stop the agent if it adds a LIMIT). Past 100,000 rows the same notice shows, with "of at least" when the total is a lower bound.

## §4 — Charts and Show data say what they draw (slice 7)

- [ ] Prompt: **"Chart amount against record_no for every capped120k row."**
- [ ] While drawing, the caption reads **"Rendering … of 120,000 rows…"**. Once drawn, below the chart: **"This chart draws the first 100,000 of 120,000 rows."**
- [ ] The page did not shift when the notice appeared (its line was reserved). — manual
- [ ] Open **Show data** under the chart (it opens in place, 10 rows a page): **"Showing the first 100,000 of 120,000 rows."** shows above its table. Set **Rows per page** to **100** and press **Last page**: it reads **"99,901–100,000 of 100,000"** and **Next** is disabled.
- [ ] A chart of a small result (prompt: **"Chart amount for record_no under 50."**) shows no notice, and its Show data searches and sorts.
- [ ] If the turn ends while the chart is still drawing, the counter starts over once: the saved chart draws from a fresh read (#1038), not the in-turn copy. That restart is expected.

## §5 — Maps say what they draw (slice 7)

- [ ] Prompt: **"Map capped120k by lat and lng for record_no up to 12000."**
- [ ] If the map renders inline (no tile notices under it), the line under it reads **"Showing the first 10,000 of 12,000 features."**; if it renders as tiles, the tile notices apply instead and no cap line shows.
- [ ] A map of under 10,000 points (**"Map record_no up to 500."**) shows no cap line, and the map didn't shift. — manual for the shift

## §6 — Expiry, lost access and failures (slice 6)

- [ ] **Expiry.** On a table from §1 sitting on page 3, delete the handle's saved rows — backend: `redis-cli -h redis --scan --pattern 'portal-sql:handle:<id>:*' | xargs redis-cli -h redis del` (the dev container's Redis host is `redis`) (the id is in the Network request). Press **Next**. The table runs the query again, lands on page 4, and says **"Rows now come from a fresh run."**
- [ ] **Lost access.** On a table past page 1, detach **capped120k**'s view from the station (station settings), then press **Next**. The table is replaced by **"This result is no longer available to you."**: no rows stay on screen, and there's no pager and no Retry (#1038: rows never outlive access). Re-attach the view afterwards.
- [ ] **A failed page.** Stop the API (`Ctrl-C` in its terminal) and press **Next**: the rows stay, an error **"This page didn't load."** (or the network message) shows with **Retry**. Start the API again and press **Retry**: the page loads. — manual

## §7 — Paging past the cap is limited per user, never charged (slice 5)

- [ ] Set `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN=3` in `apps/api/.env` and restart the API. — backend
- [ ] Note the usage figures in **Settings → Billing**.
- [ ] On a table past row 100,000, press **Next** four times within a minute. The fourth page fails with **"Too many table page requests."**; the response is `429` with code `PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED` and a `Retry-After` header.
- [ ] Pages within the first 100,000 rows still load during the wait (they read the saved copy and don't count).
- [ ] **Settings → Billing** usage is unchanged by the paging.
- [ ] Restore the setting (remove the line) and restart the API. — backend

## §8 — The agent keeps a capped result's true total (slice 8)

- [ ] In the portal from §1, prompt: **"What is the average amount across all of those rows?"** The agent runs an aggregate in SQL (e.g. `AVG(amount)`) rather than answering from rows, and states one figure over all 120,000 rows (249.5).
- [ ] Reload the portal and prompt: **"How many rows did that first table have?"** The agent answers **120,000**, not 100,000 or 100,001.
- [ ] The stored message holds the cap and total — backend: `psql "$DATABASE_URL" -Atc "select blocks::text from portal_messages where portal_id = '<portal id>' order by created" | grep -o '"truncated": true[^}]*'` shows `"matchedCount": 120000`, and no row values.

## §9 — Help and announcements (slice 9)

- [ ] **Help → FAQ**, "Why do some results appear inline and others as a separate streamed table?": it says a table pages through every row and a chart or map draws at most the first 100,000 rows; it no longer says "You still see every row".
- [ ] **Help → Glossary**, "Query Handle": the same, with no "Either way you see every row".
- [ ] **Help → Troubleshooting**, search **"missing rows"** and **"only 100,000"** (the search filters the tab you're on): the top result is **"I only see some of my rows"**, its cause naming joins and combined queries among the results that stop at the copy, and its fix.
- [ ] With VoiceOver or NVDA, open §3's table and §4's chart: each partial-data sentence is announced once, politely, without moving focus; a failed page (§6) is announced as an alert. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/portal/entity/handle ids):
