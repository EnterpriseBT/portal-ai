# ORG_BULK_JOBS_FILL_WORKER — Smoke Suite

Manual smoke test for [#1459](https://github.com/EnterpriseBT/portal-ai/issues/1459): one organization's bulk jobs no longer fill the shared jobs worker. Bulk work runs on its own `bulk-jobs` queue and worker, each organization runs at most its cap of jobs per kind (bulk, query, pipeline), and a job held back says it is waiting to start. **Branch under test:** `fix/1459-org-bulk-jobs-fill-worker` (PR [#1479](https://github.com/EnterpriseBT/portal-ai/pull/1479)).

Run **§Preflight** once. Sections are independent after it, except that each one that holds a job running releases it at its end. Steps tagged `— manual` need a human; `— backend` steps are psql/CLI/API checks outside the browser. Every other step is walkable by `/smoke-walk`.

---

## Preflight

### Environment

- [ ] `git checkout fix/1459-org-bulk-jobs-fill-worker && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (core gained `JOB_QUEUE_CLASS`, `JOB_CAP_KEY`, `jobWaitState` and the waiting copy).
- [ ] Migration **`0175_job-waiting-reason`** (after main's `0174_job-error-details`): `npm run worktree:up -- --e2e` in a worktree (or `cd apps/api && npm run db:migrate` in the main checkout). It adds `jobs.waiting_reason` (CHECK `IN ('org_limit')`) and the partial indexes `jobs_org_type_active_idx` and `jobs_org_type_waiting_idx`. A database that recorded this change as an earlier 0174 has to be reset first. — backend
- [ ] `npm run dev:agent` boots cleanly. The API log shows one "Jobs worker started" line per queue: `queue: "async-jobs"` with `concurrency: 2`, and `queue: "bulk-jobs"` with `JOBS_BULK_WORKER_CONCURRENCY` (default 2). — backend
- [ ] The caps are at their defaults: `JOBS_PER_ORG_CAP_BULK=1`, `JOBS_PER_ORG_CAP_QUERY=3`, `JOBS_PER_ORG_CAP_PIPELINE=1`, `JOB_ORG_DEFER_MS=5000` (unset in `apps/api/.env`). — backend

### Fixtures

All fixture names start with `smoke_1459`. Record the ids in the walk report.

| Alias | What | Org |
|---|---|---|
| **org A** | `e2e-fixture` (the owner `qa@portalsai.io`'s active org) | A |
| **org B** | the member `e2e-member@portalsai.io`'s own org ("My Organization", where the member is owner and which is their active org) | B |
| **A1, A2, A3** | three Sandbox entities `smoke_1459_a1` … `a3`, 20 records each | A |
| **B1** | Sandbox entity `smoke_1459_b1`, 20 records | B |

- [ ] Create each entity on the org's **Sandbox** connector (`POST /api/connector-entities` `{connectorInstanceId, key, label}`), then load 20 records into it (`POST /api/connector-entities/{id}/records/import`, rows `{sourceId, checksum, data, normalizedData}` with `name: "row N"`). The UI's "New entity" and record dialogs do the same; either is fine.

### Holding a job running

A bulk action deleting an entity's records runs for well under a second, too fast to watch. To hold one **active**, lock that entity's records from psql before starting it, and release them when the step says so:

```sql
-- psql "$DATABASE_URL" (this stack's database), one session per held entity
BEGIN;
SELECT id FROM entity_records WHERE connector_entity_id = '<entity id>' FOR UPDATE;
-- … leave the session open: the job is active and blocked on these rows …
ROLLBACK;  -- release: the job finishes
```

Only that entity's rows are locked, so other entities and other organizations are unaffected.

### Reset between runs

- [ ] Delete the `smoke_1459_*` entities (Entities → entity → Delete), or reload their records with the import call above. Roll back any open psql session. Restore any env you lowered and restart the API.

---

## §1 — An organization's second bulk job waits, then starts by itself

- [ ] Hold **A1** (psql, above). On A1's page select all records → **Delete** → confirm. Jobs: a **Bulk action** job is `Active`.
- [ ] On **A2**'s page select all records → **Delete** → confirm. The toast confirms the job started.
- [ ] Open that second job's page (`/jobs/<id>`). The badge reads **Pending** and the line under it reads **"Waiting to start: your organization's other job finishes first."** The Jobs list card shows the same line.
- [ ] `select status, waiting_reason, started_at from jobs where id = '<A2 job>'` → `pending | org_limit | NULL`. — backend
- [ ] `ROLLBACK` the A1 session. Within about 5 s (`JOB_ORG_DEFER_MS`) the A2 job turns **Active** then **Completed** without a reload, and A2's records are gone.
- [ ] The A2 job's page shows **Attempt 1 / 3**: the deferrals spent no attempt. `select attempts, waiting_reason from jobs where id = '<A2 job>'` → `1 | NULL`. — backend

## §2 — Other organizations, and other kinds of job, keep running

- [ ] Hold **A1** and start its delete again (reload A1's records first), so org A is at its bulk cap.
- [ ] As the **member** (org B), on **B1**'s page select all records → **Delete** → confirm. The job **completes** at once: org A's running and waiting jobs never hold org B back.
- [ ] As the member, on **B1**, **Revalidate** records. The revalidation completes at once.
- [ ] As the owner (org A), **Revalidate** **A3**. It completes while A1's bulk job is still active: a pipeline job is capped separately from bulk.
- [ ] Release A1.

## §3 — The lock alert and the Jobs line: held back vs not picked up

- [ ] **Held back.** Hold A1 and start its delete, then start A2's delete. On **A2**'s page the alert's title reads **"Bulk action is waiting to start"**, its line reads **"Bulk action, waiting to start (queued just now)"** (a job queued under a minute ago; older ones read "queued 2m ago" and so on), there is **no** "may be stuck" hint, and record edits are paused.
- [ ] Backdate the waiting job: `update jobs set created = created - 3600000 where id = '<A2 job>'` and reload A2's page. Still **no** stuck hint: a job held back by its organization's limit starts by itself. — backend
- [ ] Release A1; A2's job runs and the alert disappears.
- [ ] **Not picked up (fresh).** Insert a pending bulk job no worker will see, locking A3, created 2 minutes ago (`updated = now()` so the stranded sweep, which reads `COALESCE(updated, created)`, leaves it alone during the walk). — backend
  ```sql
  insert into jobs (id, organization_id, type, status, progress, metadata, lock_scopes, attempts, max_attempts, lost_executions, created, created_by, updated)
  values ('smoke_1459_unpicked', '<org A>', 'bulk_action', 'pending', 0, '{}', '["entity:<A3>"]', 0, 3, 0,
          (extract(epoch from now())*1000)::bigint - 120000, 'smoke_1459', (extract(epoch from now())*1000)::bigint);
  ```
- [ ] On **A3**'s page the alert's title reads **"Bulk action is running"** (not "waiting to start"), its line reads **"Bulk action, not started yet (queued 2m ago)"**, with **no** stuck hint. `/jobs/smoke_1459_unpicked` reads **"Waiting for a free worker."**
- [ ] **Not picked up (past 15 minutes).** `update jobs set created = created - 1200000 where id = 'smoke_1459_unpicked'` (now 22 minutes ago; this backdates `created` rather than lowering an env, since the hint's 15 minutes is a web constant). Reload A3: the line reads **"Bulk action, not started yet (queued 22m ago) — this job may be stuck. View job to check or cancel it."** — backend for the update
- [ ] **View job** opens `/jobs/smoke_1459_unpicked`, whose line reads **"Not picked up after 15 minutes, so it may be stuck. Cancel it to release its data."** and which offers **Cancel**. Cancel it: the job reads **Cancelled** and A3's alert is gone.

## §4 — A write refused while a job waits

- [ ] Hold A1, start its delete, start A2's delete (A2's job waits). On A2, open a record and try to **edit** it (or call `PATCH /api/connector-entities/<A2>/records/<id>` from the page). The refusal reads **"Bulk action is waiting to start on this entity. Try again when it finishes."**, code `ENTITY_LOCKED_BY_JOB`, and `details.runningJobs[0].waitingReason` is `"org_limit"`.
- [ ] With `smoke_1459_unpicked` re-inserted on A3 (§3), the same write on A3 reads **"Bulk action is running on this entity. Try again when it finishes."** Delete the row afterwards.
- [ ] Release A1.

## §5 — Cancelling a waiting job

- [ ] Hold A1, start its delete, then start A2's delete (A2's job waits, `org_limit`).
- [ ] On A2's job page click **Cancel** and confirm. The job reads **Cancelled**; A2's lock alert is gone, and editing an A2 record now succeeds.
- [ ] Release A1. Wait 15 s. The cancelled job still reads **Cancelled**, never ran (A2's 20 records are all still there), and its row never went back to `active`: `select status, started_at from jobs where id = '<A2 job>'` → `cancelled | NULL`. — backend for the query

## §6 — A freed slot goes to the job that waited longest

- [ ] Hold A1 and start its delete. Start A2's delete (older), wait 10 s, then start A3's delete (newer). Both wait with `org_limit`.
- [ ] Hold A2 too (a second psql session), then release A1. The **A2** job (older) becomes **Active**, and the **A3** job stays **Pending** with the waiting line, though it was re-checked as often.
- [ ] Release A2. The A3 job then starts and completes. `select id, created, started_at from jobs where id in (…) order by started_at` lists A2 before A3. — backend for the query

## §7 — The stranded sweep and `jobs redispatch` leave a waiting job alone

- [ ] With A2's job waiting (A1 held), backdate it so the sweep would consider it: `update jobs set created = created - 3600000, updated = updated - 3600000 where id = '<A2 job>'`. Run a sweep (restart the API: it sweeps at boot) and check the job is still `pending` with `waiting_reason = 'org_limit'`. — backend
- [ ] `cd apps/api && npm run jobs:redispatch -- --dry-run` (the script `portalops jobs redispatch --env local` spawns, run here so it reads this stack's `.env`): the summary counts the waiting job under `present`, and `redispatched` doesn't list it. — backend
- [ ] Release A1; the job completes.

## §8 — The assistant: a queued bulk job and its queries

Use a portal on the **Playground** station of org A.

- [ ] Hold A1 and start its delete. In the portal: **"Delete every record in smoke_1459_a2."** After the confirmation, the tool's result block shows the job as **queued**, and the assistant says it will start when the organization's running bulk job finishes; it does **not** say it has started.
- [ ] Release A1; the block moves to running, then to its finished state.
- [ ] **Three queries at once.** Set `SQL_QUERY_JOB_COST_THRESHOLD=1` in `apps/api/.env` and restart the API, so every query runs as a job. Insert three `active` `sql_query` rows for org A (`id` `smoke_1459_q1`…`q3`, `status='active'`, `started_at=now`, no queue entry), filling its query cap of 3. — backend
- [ ] Ask: **"Count the records in smoke_1459_a3 with a SQL query."** Accept the background run when asked. The query job is created **Pending** with `waiting_reason = 'org_limit'`.
- [ ] After **3 minutes** the assistant reports the query was cancelled because the organization's other queries were still running (tool result code `SQL_QUERY_JOB_TIMED_OUT`, message starting "Queued:", `details.queued: true`, `details.started: false`), and the job reads **Cancelled**.
- [ ] Delete the three `smoke_1459_q*` rows and ask again: the query answers. Restore `SQL_QUERY_JOB_COST_THRESHOLD` and restart.

## §9 — Deploy drain and more than one API process

- [ ] **Drain.** With the API stopped, add a `bulk_action` job to the **`async-jobs`** queue (the pre-split way: a node script calling `new Queue("async-jobs").add("bulk_action", JobsService.queuePayload(row), {jobId})` for a pending `bulk_action` row on A3). Start the API: the pipeline worker runs it to **Completed**. — backend
- [ ] **Two processes.** Start a second API process against the same database and Redis on another port, hold A1, start A1's and A2's deletes, and confirm A2 waits (`org_limit`) whichever process picks it up, and never runs while A1's job is active. — manual

## §10 — Help content and the release note

- [ ] Help → search **"job says pending"**: the troubleshooting entry **"My job says Pending and hasn't started"** opens. Its fix names **"Not picked up after 15 minutes, so it may be stuck"** and how to cancel.
- [ ] Help → FAQ **"What do job statuses mean?"** describes Pending as **"waiting to start"**.
- [ ] `release-notes/unreleased/1459-*.md` exists with `kind: fix` and reads "One organization's long bulk jobs no longer hold up other organizations' syncs and imports…". — backend

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
