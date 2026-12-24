# WHOLE_SOURCE_TRANSFORM_COLUMNS — Smoke Suite

Manual smoke test for [#1417](https://github.com/EnterpriseBT/portal-ai/issues/1417). A transform can fill a column from a window: a running total, an EMA, a rank, a rolling average or a per-group statistic. The job computes the projection once over every source record its filter selects, into a staging table, then writes the results page by page. While it computes, the portal and the Jobs view say "Computing over N source records". A cancel stops it in either phase. A one-row projection runs exactly as before.

**Branch under test:** `feat/1417-whole-source-transform-columns` (PR [#1424](https://github.com/EnterpriseBT/portal-ai/pull/1424)).

Run **§Preflight** once. After it, each section stands alone unless it says otherwise. Step tags:
- no tag: agent-walkable by `/smoke-walk`;
- `— manual`: needs a person;
- `— backend`: checked in `psql postgresql://postgres:postgres@postgres:5432/portal_ai` or with an in-page API probe.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1417-whole-source-transform-columns && git pull --ff-only`
- [ ] `npm install`, then `npm run build --workspace=packages/core`. The job model, the transform constants, the tool mirror and the troubleshooting content changed, and the dev servers run core's dist.
- [ ] `cd apps/api && npm run db:migrate && cd ../..` applies **`0171_bulk-transform-staging-schema`** (`npm run dev` seeds but doesn't migrate). — backend
  - Check with `\dn bulk_transform_staging`: the schema exists.
  - Check with `SELECT has_schema_privilege('portalai_sql_reader', 'bulk_transform_staging', 'USAGE')`: it returns `f`.
- [ ] Restart `npm run dev`, capturing its output so a refusal's wording can be read: `npm run dev 2>&1 | tee /tmp/portalai-dev.log`.
  - API on :3001, web on :3000.
  - Logging in lands on the dashboard.

### Fixtures

| Alias | What | How |
|---|---|---|
| **station** | A station with the Entity Management pack (it carries `transform_entity_records`) | The org's Playground station, or any station with the pack |
| **ledger** | A file-imported entity `ledger` with 1,500 records: `day` (date, one per record, unique), `amount` (number), `region` (text, `east`/`west` alternating) | Generate the CSV with the command after this table. Then Connectors → Catalog → File Upload, region `A1:C1501`, new entity `ledger`, attached to **station**. 1,500 records is more than one 1,000-record page, so a window that restarted per page would show it |
| **view** | A curated view `ledger` over **ledger**, all columns, attached to **station** | In a portal on **station**: "Create a curated view named ledger over the ledger entity with all its columns, and attach it to this station." |

Generate the CSV:

```bash
python3 -c "import datetime as d;print('day,amount,region');[print(f'{d.date(2022,1,1)+d.timedelta(i)},{(i*37)%100+1},{\"east\" if i%2==0 else \"west\"}') for i in range(1500)]" > /tmp/ledger.csv
```

Its first rows are `2022-01-01,1,east` · `2022-01-02,38,west` · `2022-01-03,75,east`. The amounts total **75,750**.

Note the **ledger** entity id (`connector_entities.id`) and its wide table `er__<id>`; the backend steps read them. The wide columns are `c_day`, `c_amount` and `c_region`. Columns the walk adds get `c_<key>` too.

### Reset between runs

- [ ] Delete the columns the walk maps on **ledger** (`balance`, `ema`, `amount_rank`, `rolling_avg`, `region_median`, `share`, `doubled_total`, `doubled`), or delete and re-import the entity.
- [ ] `transform_entity_records` is an expensive tool with a per-minute rate window, so two transforms within a minute can return `TOOL_USAGE_RATE_LIMITED`. Wait a minute and ask the agent to retry.
- [ ] Release any `psql` lock held from §4 (`ROLLBACK;` in that session) before moving on.

---

## §1 — A running total fills every record, across pages (slices 3 and 5)

In a portal on **station**:

- [ ] Prompt: **"Add a number column balance to ledger: the running total of amount ordered by day."**
  - The agent maps `balance` and calls `transform_entity_records` with source and target **ledger**, no `keyField`.
  - Its `expression.value` is a window, such as `SUM("c_amount") OVER (ORDER BY "c_day") AS balance`. Read it in the tool-call panel's input.
- [ ] The tool result reads **"Computing over 1500 records, then writing them."**
- [ ] The progress block first shows **"Computing over 1,500 source records"** with a moving (indeterminate) bar and no ETA. It may pass too quickly to see on 1,500 records: §4 holds it open.
- [ ] The block then shows **"1,500 / 1,500 records"**, Completed, with no failures.
- [ ] The **ledger** records view still shows **1,500 records**: no records were added.
  - Sorted by day, the first balances are **1**, **39** and **114**.
  - The last balance (2026-02-08) is **75,750**.
- [ ] Prompt: **"With a query, compute the running total of amount ordered by day over all of ledger's records, then show day, balance and that running total for 2024-09-26, 2024-09-27 and 2024-09-28."**
  - The query computes the running total before it filters to the three days. Read it in the tool-call panel: a total summed only over the filtered days doesn't test anything.
  - The two columns agree on all three days.
  - 2024-09-27 is the 1,001st record, the first one past the 1,000-record page, so a total that restarted at the page boundary would differ here.
- [ ] `psql`: `SELECT count(*) FROM (SELECT c_balance, sum(c_amount) OVER (ORDER BY c_day) AS expected FROM "er__<ledger id>" WHERE deleted IS NULL) s WHERE c_balance IS DISTINCT FROM expected` returns **0**. — backend
- [ ] `psql`: `SELECT count(*) FROM pg_tables WHERE schemaname = 'bulk_transform_staging'` returns **0**: the job dropped its staging table. — backend

## §2 — Other windows fill a column (slices 3 and 5)

One prompt each. Each job completes without failures and adds no records (the count stays 1,500).

- [ ] **"Add a column ema to ledger: an exponential moving average of amount with smoothing 0.2, ordered by day."**
  - The projection uses `ema(...) OVER (ORDER BY ...)`.
  - The first record's `ema` equals its `amount` (**1**).
- [ ] **"Add a column amount_rank to ledger: each record's rank by amount, highest first."**
  - The projection uses `RANK() OVER (ORDER BY "c_amount" DESC)`.
  - The records with amount **100** have rank **1**.
- [ ] **"Add a column rolling_avg to ledger: the average amount over each day and the 6 days before it."**
  - The projection uses a frame, such as `AVG(...) OVER (ORDER BY "c_day" ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`.
  - The first record's `rolling_avg` is **1**.
- [ ] **"Add a column region_median to ledger: the median amount of each record's region, on every record in that region."**
  - The projection uses a platform median `OVER (PARTITION BY "c_region")`.
  - Every `east` record holds **50** and every `west` record **51**.
  - `psql`: `SELECT c_region, count(DISTINCT c_region_median) FROM "er__<ledger id>" GROUP BY 1` returns 1 per region. — backend
- [ ] **"Add a column share to ledger: each record's amount as a share of its region's total amount."**
  - The values per region sum to **1**: `psql`: `SELECT c_region, round(sum(c_share)::numeric, 6) FROM "er__<ledger id>" GROUP BY 1`. — backend

## §3 — Refusals (slice 5)

The refusals come before a job starts. Read them in the tool-call panel's result, or in `/tmp/portalai-dev.log`.

- [ ] Prompt: **"Call transform_entity_records on ledger to fill a new column total_amount with the expression SUM(amount) AS total_amount, exactly as written."**
  - The call is refused with **`PORTAL_SQL_FORBIDDEN`**, `details.reason` **`aggregate_without_over`**.
  - The message says the function computes over many rows and to add `OVER (PARTITION BY …)` or `OVER ()`.
  - If the agent then retries with `OVER ()`, that job fills every record with **75,750**.
- [ ] Prompt: **"Fill balance on ledger only for records whose rank by amount is under 10. Pass that rank condition as the sourceFilter whereSqlFragment."** If the agent sends a window in the filter, it's refused with `PORTAL_SQL_FORBIDDEN`, reason **`row_set_function`**. — manual (skip if the agent writes the filter another way)
- [ ] `psql`: no `bulk_transform` job row was created by either refused call (`SELECT type, status, created FROM jobs ORDER BY created DESC LIMIT 3`). — backend

## §4 — The computing phase and cancel (slices 3 and 6)

This section holds the compute open by locking the staging schema from a second session. The compute creates its table there, so it waits; the tool call and the job's row count don't touch the schema, so they go through. (A lock on **ledger**'s wide table holds the tool call and the count instead, never the compute.) In `psql`, with no transform running (the schema must be empty):

```sql
BEGIN; DROP SCHEMA bulk_transform_staging;
```

Leave the session open: `ROLLBACK;` restores the schema and releases the lock.

- [ ] Prompt: **"Add a column doubled_total to ledger: twice the running total of amount ordered by day."**
- [ ] While the lock is held, the progress block shows **"Computing over 1,500 source records"** with an indeterminate bar. It shows no ETA and no "x / N records", and **Cancel** is enabled.
- [ ] Open **Jobs** in another tab. The bulk transform's card shows an indeterminate bar (an active card has no text label), and its detail page says **"Computing over 1,500 source records"** with an indeterminate bar.
- [ ] Click **Cancel** in the portal block.
  - Within about **2 seconds** the block shows **Cancelled**.
  - The Jobs detail shows `cancelled`.
  - Keep the lock held: the watchdog stops the compute statement while it's blocked.
- [ ] Release the lock (`ROLLBACK;`). — backend
  - `SELECT has_schema_privilege('portalai_sql_reader', 'bulk_transform_staging', 'USAGE')` is still **false**: the rollback restored the schema with its grants. (`portalai_sql_reader` unless `PORTAL_SQL_READER_ROLE` names another.)
  - `SELECT count(*) FROM "er__<ledger id>" WHERE c_doubled_total IS NOT NULL` returns **0**: nothing was written.
  - `SELECT count(*) FROM pg_tables WHERE schemaname = 'bulk_transform_staging'` returns **0**.
- [ ] `psql`: `SELECT tool_name, units, created FROM tool_usage_ledger ORDER BY created DESC LIMIT 3` shows **no new `transform_entity_records` row** for the cancelled job, compared with before the prompt. — backend
- [ ] Cancel while **writing**. Ask for **"doubled_total"** again, with no lock held, and click **Cancel** while the block shows "x / 1,500 records".
  - The job ends **Cancelled**.
  - `SELECT count(*) FROM "er__<ledger id>" WHERE c_doubled_total IS NOT NULL` is a whole number of pages (**0** or **1,000**), never 1,500. — manual (timing: 1,500 records write in about a second, so this may need a larger ledger)
  - `SELECT status, result FROM jobs WHERE type = 'bulk_transform' ORDER BY created DESC LIMIT 1` shows `cancelled` with a `result` carrying its `recordsProcessed`. — backend
  - `tool_usage_ledger` has **no new `transform_entity_records` row** for this job either: a cancel in either phase isn't charged. — backend

## §5 — The compute time limit (slice 2)

- [ ] Temporarily set `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS` in `packages/core/src/constants/large-data-ops.constants.ts` to `5_000`. Rebuild core and touch an API source file so nodemon restarts. — manual
- [ ] Take the staging-schema lock as in §4, and ask for a window column, such as **"Add a column limit_test to ledger: the running total of amount ordered by day."** Keep the lock until the job fails, then `ROLLBACK;`.
  - After about 5 seconds the job **fails** with "The computation ran longer than its 5-second limit, so nothing was written. Narrow the source with a filter, or simplify the expression."
  - The job is not retried: the Jobs detail shows one attempt.
  - Nothing is written, no staging table is left, and there's no new `tool_usage_ledger` row. — manual
- [ ] Revert the constant, rebuild core and restart the API. — manual

## §6 — No staging table outlives its job (slice 4)

- [ ] `psql`: create a stale table, and one for a job that isn't running: — backend
  ```sql
  CREATE TABLE bulk_transform_staging."bt_00000000000000000000000000000000" (x int);
  ```
- [ ] Run the sweep once from `apps/api` with `npx dotenv -e .env -- tsx -e "import('./src/queues/processors/bulk-transform-staging-sweep.processor.ts').then(m => m.bulkTransformStagingSweepProcessor()).then(r => { console.log(r); process.exit(0); })"`. — backend
  - It prints `{ scanned: 1, dropped: 1, failed: 0 }`.
  - `\dt bulk_transform_staging.*` shows no tables.
- [ ] The maintenance queue registers the sweep: in the API log at boot, or with `redis-cli KEYS 'bull:maintenance:repeat:*'`, a scheduler **`bulk-transform-staging-sweep`** exists with pattern `15 * * * *`. — backend

## §7 — A one-row projection is unchanged (slice 5)

- [ ] Prompt: **"Add a column doubled to ledger: twice the amount."**
  - The projection has no window (`"c_amount" * 2 AS doubled`).
  - The tool result reads **"Importing 1500 records. ETA …s."**, not "Computing over…".
  - The progress block never shows "Computing"; it counts "x / 1,500 records" from the start.
  - The job completes, and each record's `doubled` is twice its `amount`.
- [ ] `psql`: `SELECT progress_detail FROM jobs WHERE type = 'bulk_transform' ORDER BY created DESC LIMIT 1` has **no `phase`** key. — backend

## §8 — Copy and help (slice 5)

- [ ] Help → search **"running total column"**. The troubleshooting entry **"The assistant won't fill a column with a sum, median or count across records"** is a top result. Its fix says to ask per group of records, over all records, or as a running figure, and that a filter narrows what it's computed over.
- [ ] Help → search **"moving average column"**: the same entry is found.
- [ ] `docs/EXPRESSION_VOCABULARY.md` says a transform's projection may use a window computed over every source record its filter selects, and that an aggregate without `OVER` is refused. — manual (read the file)
- [ ] The tool description in the agent's tool list (Swagger at `http://localhost:3001/api/docs` doesn't carry it; read `expression.value` in `apps/api/src/tools/transform-entity-records.tool.ts`) says a window is computed over every record the filter selects and that an aggregate needs `OVER`. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/entity/job ids):
