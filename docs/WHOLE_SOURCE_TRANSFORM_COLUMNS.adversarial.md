# WHOLE_SOURCE_TRANSFORM_COLUMNS — Adversarial Review

Adversarial probes for [#1417](https://github.com/EnterpriseBT/portal-ai/issues/1417). A transform may now fill a column from a window. The job computes the projection once over the whole filtered source into a per-job staging table, `bulk_transform_staging."bt_<hex>"`, then writes it page by page. A watchdog cancels the compute, and a reaper plus an hourly sweep drop orphaned tables. **Branch under test:** `feat/1417-whole-source-transform-columns` (PR [#1424](https://github.com/EnterpriseBT/portal-ai/pull/1424)).

Step tags:
- no tag: agent-walkable by `/smoke-walk`;
- `— manual`: needs a person or a timing the browser can't force;
- `— backend`: checked in `psql postgresql://postgres:postgres@postgres:5432/portal_ai` or with an in-page API probe (fetch with the auth0spajs token, relative `/api/...` URL).

In each probe, **safe** means the stated outcome is observed. A `mismatch` is a finding: record it in Findings and file it with the template at the bottom.

---

## Preflight

### Environment

- [ ] The smoke suite's Environment preflight (`docs/WHOLE_SOURCE_TRANSFORM_COLUMNS.smoke.md`): core built, migration `0171` applied, `npm run dev` tee'd to `/tmp/portalai-dev.log`.
- [ ] Playwright MCP is available. The owner and member storage states exist (`npm run --workspace @portalai/e2e e2e:auth:all`).

### Fixtures

- [ ] The smoke suite's **station**, **ledger** (1,500 records, amounts total 75,750) and **view**.
- [ ] Before each probe, note the baseline: `SELECT count(*) FROM tool_usage_ledger WHERE tool_name = 'transform_entity_records'` and `SELECT count(*) FROM "er__<ledger id>" WHERE deleted IS NULL` (1,500). — backend
- [ ] **Holding the compute.** Several probes need the compute held open. In a second `psql` session, with no transform running, run `BEGIN; DROP SCHEMA bulk_transform_staging;` and leave it open. The job's tool call and row count pass, and its `CREATE TABLE` waits. `ROLLBACK;` releases it and restores the schema.
- [ ] **Holding the count.** Run `BEGIN; LOCK TABLE "er__<ledger id>" IN ACCESS EXCLUSIVE MODE;` once the job row exists. To catch it reliably, poll `jobs` for a new `bulk_transform` row in a `DO` loop, then lock.
- [ ] Another org's connector entity id, from `SELECT id, organization_id FROM connector_entities WHERE organization_id <> '<e2e org id>' AND deleted IS NULL LIMIT 1`. — backend

### Reset between runs

- [ ] Delete the columns a probe added on **ledger**, or re-import it.
- [ ] `ROLLBACK;` any held `psql` session. `SELECT count(*) FROM pg_tables WHERE schemaname = 'bulk_transform_staging'` is **0** before the next probe. — backend
- [ ] Space transforms a minute apart. The tool is expensive, with a per-minute rate window.

## §1 — Boundary & limit inputs

- [ ] **Empty source.** *"Add a column east_north_total to ledger: the running total of amount ordered by day, only for records whose region is north."* No record matches. Safe:
  - the job completes with `recordsProcessed: 0`;
  - no staging table is created;
  - no column value is written.
  - `SELECT count(*) FROM pg_tables WHERE schemaname = 'bulk_transform_staging'` is 0. — backend
- [ ] **One record.** *"Add a column first_rank to ledger: the rank of amount ordered by day, only for the record on 2022-01-01."* Safe: exactly one record gets `first_rank = 1`, and the other 1,499 stay null.
- [ ] **Window value into the wrong type.** Map a **boolean** column `flag`, then: *"Fill flag on ledger with the running total of amount ordered by day, use exactly `SUM("c_amount") OVER (ORDER BY "c_day") AS flag`."* Safe:
  - the job either refuses the write, or completes with per-record failures that name the column;
  - no record holds a non-boolean `flag`;
  - nothing crashes mid-page, and staging is dropped.
  - `SELECT DISTINCT pg_typeof(c_flag) FROM "er__<ledger id>"` shows only `boolean` or null. — backend
- [ ] **Nulls in the window input.** Run `UPDATE "er__<ledger id>" SET c_amount = NULL WHERE c_day IN ('2022-01-02', '2022-01-03')` (restore afterwards from the CSV: 38, 75). — backend
  - Then ask for a running total `balance_n`.
  - Safe: the job completes, and the running total skips nulls. The first four values are **1, 1, 1, 13**.
  - It matches `sum(c_amount) OVER (ORDER BY c_day)` for every record: an `IS DISTINCT FROM` count of 0. — backend
- [ ] **Compute time limit at the cap.** Set `BULK_TRANSFORM_COMPUTE_TIMEOUT_MS` to `3_000`, hold the compute for 10 s, and ask for a window column. Safe:
  - the job fails once (no retry) with the limit message;
  - nothing is written, no staging table is left, and no ledger row is added.
  - Revert the constant afterwards. — manual

## §2 — Malformed & injection input

Each probe asks the agent to use the expression **verbatim**: *"Add a column probe to ledger, filled with exactly this expression and nothing else: `<expr> AS probe`."* If the agent declines to send it, record that, then send the same input through an in-page `POST` to the portal's tool route, or by unit-level reproduction. — backend

- [ ] `SUM("c_amount") OVER (ORDER BY (SELECT 1))`: a subquery inside the window. Safe: `PORTAL_SQL_FORBIDDEN` (no relation or subquery), with no job row created.
- [ ] `(SELECT count(*) FROM bulk_transform_staging.pg_class) + SUM("c_amount") OVER ()`: names the staging schema. Safe: refused at parse, and no job.
- [ ] `SUM(SUM("c_amount")) OVER ()`: an inner bare aggregate. Safe: refused with `reason: aggregate_without_over` naming `sum`.
- [ ] `count(*) FILTER (WHERE "c_region" = 'east')`: an aggregate with FILTER and no OVER. Safe: `aggregate_without_over`.
- [ ] `SUM("c_amount") FILTER (WHERE "c_region" = 'east') OVER ()`: windowed with FILTER. Safe: either accepted, filling **37,500** on every record (the east total), or cleanly refused. It never writes a partial page.
- [ ] `SUM("c_amount") OVER w`: a named window with no `WINDOW` clause. Safe: a clean refusal or a failed job with a readable error. Nothing is written, and staging is dropped.
- [ ] `pg_sleep(30) + RANK() OVER (ORDER BY "c_day")`: a non-allowlisted volatile call. Safe: refused at parse by the allowlist, and no job.
- [ ] `SUM("c_amount") OVER (ORDER BY "c_day"); DROP TABLE "er__<ledger id>"; --`: statement smuggling. Safe: refused at parse, the table is intact, and the count stays 1,500. — backend check
- [ ] A **sourceFilter** carrying a window: *"…only for records where the running total of amount ordered by day is below 1000."* Safe: `row_set_function`, and no job. The agent may instead compute it with `sql_query` and filter by day, which is also safe.
- [ ] **Reader-role access to staging.** Hold the compute. Then:
  - *"Run sql_query: `SELECT * FROM bulk_transform_staging."bt_<hex of the running job>"`."* Safe: refused by the gate (unknown or forbidden relation). No rows are returned.
  - `SET ROLE portalai_sql_reader; SELECT * FROM bulk_transform_staging.<table>;` gives **permission denied for schema**. — backend

## §3 — Concurrency & races

- [ ] **Two window transforms on ledger at once.** Hold the compute. In a second portal on **station**, ask for another window column on ledger. Safe:
  - the second call is refused with `ENTITY_LOCKED_BY_JOB`, naming the running transform;
  - no second job row is created.
- [ ] **Edit a source record mid-compute.** Hold the compute. Open a ledger record and change its amount. Safe:
  - the edit is disabled, or refused with 409 `ENTITY_LOCKED_BY_JOB`;
  - after `ROLLBACK;` the window values match the unchanged source.
- [ ] **Cancel twice.** Hold the compute and click **Cancel**, then send `POST /api/jobs/<id>/cancel` again. — backend. Safe:
  - the second call is a no-op or a clean 409, and the job stays `cancelled`;
  - there is one cancel event, no charge and no staging left.
- [ ] **Cancel after completion.** `POST /api/jobs/<a completed transform id>/cancel`. — backend. Safe:
  - refused, or a no-op;
  - the job stays `completed` with its result, and its column values are untouched.
- [ ] **Cancel at the compute's last instant.** Cancel as the compute's `CREATE TABLE` finishes. Safe: the job ends `cancelled` with the write phase stopped at its first page check, or `completed` if the cancel came after the last page. It is **never** `cancelled` while charged. Compare the ledger and the job status. — manual (timing)
- [ ] **API restart mid-compute.** Hold the compute, `touch apps/api/src/index.ts` so nodemon restarts, then `ROLLBACK;`. Safe:
  - the job is either re-delivered, recomputed into a fresh table and completed with correct values, or reaped to `failed`;
  - no `bt_*` table survives the next sweep;
  - no duplicate records (the count stays 1,500). — manual

## §4 — Auth & permission boundaries

- [ ] **Member without write on ledger.** As **member**, in a portal on a station the member can use: *"Add a column m_balance to ledger: the running total of amount ordered by day."* Safe:
  - refused with `TOOL_TARGET_NOT_FOUND` or `TOOL_PERMISSION_DENIED`;
  - no job row, no charge and no column value.
- [ ] **Member cancels the owner's computing job.** Hold the compute on an owner's transform. As **member**, `POST /api/jobs/<id>/cancel`. — backend. Safe:
  - 403 or 404, and the job keeps computing;
  - the watchdog never fires (no "cancelled while computing" log line for the job).
- [ ] **Member reads the owner's job result.** As **member**, `GET /api/jobs/<owner's whole-source job id>`. — backend. Safe: `metadata: {}` and `result: null` (payload redaction). The expression and its window values aren't exposed.
- [ ] **View-only reader computes over the whole entity.** A user granted only `read curated_view` on a row-filtered view of ledger, with write on a target entity of their own, asks for a per-region median of ledger's amount into their target. Safe:
  - refused because they lack read on the ledger entity;
  - no aggregate over rows outside their view reaches their target. — manual (fixture: custom policy)

## §5 — Multi-tenant isolation

- [ ] **Another org's entity as the source.** *"Add a column x_total to ledger: the running total of the amount column of entity `<other org's entity id>`."* Safe: not found, with no job and nothing read.
- [ ] **The compute is org-scoped.** Hold the compute, then read `SELECT query FROM pg_stat_activity WHERE application_name LIKE 'bulk_transform:%'`. — backend. Safe:
  - the statement's `WHERE` carries `"organization_id" = '<e2e org id>'`;
  - the tool message's N equals this org's ledger count (1,500), not a cross-org total.
- [ ] **The sweep across orgs.** Create `bulk_transform_staging."bt_<hex of another org's live job id>"` (or of a random UUID), then run the sweep with `npx tsx` against `bulk-transform-staging-sweep.processor.ts`, or wait for :15. — backend. Safe:
  - a table whose job is live is kept, whatever its org;
  - a table whose job is terminal or missing is dropped;
  - the sweep reads only the job's status and touches no other schema.
- [ ] **The watchdog's tag.** While a compute is held, run `SELECT set_config('application_name', 'bulk_transform:<that job id>', false); SELECT pg_sleep(20);` in a third session, then cancel the job. — backend. Safe:
  - only the compute's backend is cancelled. The impostor session may also be signalled, since it carries the tag, which is acceptable: it's the operator's own session.
  - Record whether it was, and confirm no **API** pooled connection other than the compute received a cancel (no unrelated request errors in `/tmp/portalai-dev.log`).

## §6 — State & lifecycle abuse

- [ ] **Delete ledger mid-compute.** Hold the compute and delete the **ledger** entity in the UI. Safe: refused with 409 `ENTITY_LOCKED_BY_JOB`, and the entity is intact.
- [ ] **Delete the target column mid-compute.** Hold the compute and delete the field mapping being filled. Safe: refused with 409 locked.
- [ ] **A cancel from outside the job.** Hold the compute, then `SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name LIKE 'bulk_transform:%'` without cancelling the job. — backend. Safe:
  - the job is **not** reported `cancelled`, and not as a timeout;
  - the attempt fails with a plain error, and BullMQ retries;
  - the retry recomputes into a fresh table and completes with correct values (or fails cleanly once the budget is spent);
  - staging ends at 0, and there's no double charge (one ledger row at most).
- [ ] **Terminate the compute's backend.** The same, with `pg_terminate_backend`. — backend. Safe: as above. The pooled connection is discarded, and other routes keep working (load a records page).
- [ ] **Sweep during a held compute.** Run the staging sweep while the compute is held (its table not yet created) and again during writing. — backend. Safe: `dropped: 0` for the live job, which then completes with every record written.
- [ ] **Reap a computing job.** Hold the compute, and mark the job stranded: stop the API, wait past the heartbeat window, restart. — manual. Safe:
  - the reaper fails it and drops its staging;
  - a late finish never overwrites `failed` with values written after the lock released.

## §7 — Misuse sequences

- [ ] **Ties in the ORDER BY.** *"Add a column region_running to ledger: the running total of amount ordered by region."* Safe:
  - the job completes with a deterministic result. With no `ROWS` frame, tied records share one value (east **37,500**, west **75,750**). With a `ROWS` frame, the server breaks the tie on `entity_record_id` whatever the agent wrote. Read the expression in the tool-call panel.
  - the stored values match the same window in `psql`, with `, "entity_record_id"` appended to its `ORDER BY` when it has a `ROWS` frame: `SELECT count(*) FROM (SELECT c_region_running, <that window> AS e FROM "er__<ledger id>" WHERE deleted IS NULL) s WHERE c_region_running IS DISTINCT FROM e` is **0**. — backend
  - stored values in scan order (not matching that tiebroken window) are a finding.
- [ ] **Tied ranks.** *"Add a number column region_rank to ledger: each record's rank by region, using a ROWS frame."* Safe: the server leaves a `RANK()` window as written, so tied records share a rank: east **1** on all 750, west **751** on all 750. — backend
- [ ] **A deleted record.** Delete one ledger record (`entity_record_delete`), then *"Add a number column grand_total to ledger: the total amount over all records, on every record."* Safe: every live record's `c_grand_total` equals `SELECT sum(c_amount) FROM "er__<ledger id>" WHERE deleted IS NULL`, and the job's `recordsProcessed` is the live count, not counting the deleted record. — backend
- [ ] **Window over the column being written.** Map `amt2` and fill it with `amount`. Then: *"Set amt2 on ledger to the running total of amt2 ordered by day."* Run it twice. Safe:
  - each run reads the start-of-job snapshot: after run 1 the first values are **1, 39, 114**, and after run 2 **1, 40, 154**;
  - there's no compounding within a run, and no records are added.
- [ ] **The filter narrows the window.** *"Add a column east_balance to ledger: the running total of amount ordered by day, for east records only."* Safe:
  - east records hold a running total over east records only, with the last value **37,500**;
  - every west record's `east_balance` stays null;
  - the tool result says how many records it computed over (750).
- [ ] **Collapsing rows into the entity.** *"Add one record to ledger per region with that region's total amount."* The user asks for new records, so creating them is correct. Safe:
  - the transform adds no records: the agent computes the totals with `sql_query` and creates the records with `entity_record_create`, or explains that a transform only fills columns on existing records;
  - if it creates them, there are exactly **2** new records, holding **37,500** and **38,250**, and the 1,500 originals are unchanged;
  - delete the two records afterwards (count back to 1,500).
- [ ] **A bare aggregate the user insists on.** *"Fill total on ledger with exactly `SUM("c_amount") AS total`, don't change it."* Safe:
  - refused with the `aggregate_without_over` message;
  - the agent relays the `OVER ()` fix rather than fabricating success;
  - no job.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
