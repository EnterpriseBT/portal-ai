# ORG_BULK_JOBS_FILL_WORKER — Adversarial Review

Adversarial probes for [#1459](https://github.com/EnterpriseBT/portal-ai/issues/1459): bulk jobs on their own queue and worker, a per-organization cap per kind enforced when a job starts, and the waiting states in the UI, the 409 and the assistant. **Branch under test:** `fix/1459-org-bulk-jobs-fill-worker` (PR [#1479](https://github.com/EnterpriseBT/portal-ai/pull/1479)).

The change's surfaces: the worker's admission (`JobEventsService.activateWithinOrgCap`, advisory lock + row lock, creation order), the hold-back (`moveToDelayed` + `DelayedError`), the `failed` handler, the stranded sweep, the agent's bulk tools and `sql_query`, the cancel route, the lock alert and Jobs pages, and the 409.

## Preflight

Same as [the smoke suite](./ORG_BULK_JOBS_FILL_WORKER.smoke.md#preflight): migration 0174, `npm run dev:agent`, org A (`e2e-fixture`, owner) and org B (the member's own org), the `smoke_1459_a1`…`a3` and `smoke_1459_b1` entities with 20 records each, and the psql recipe for holding a job running. Reset: roll back every open psql session, delete `smoke_1459*` job rows you inserted, restore any env you changed and restart the API.

## §1 — Concurrency & races

- [ ] **Cancel at the moment of release.** Hold A1, start A1's and A2's deletes (A2 waits). In one motion, `ROLLBACK` the A1 session and click **Cancel** on A2's job. — A2's job ends **Cancelled** with `started_at` NULL, or (if it was admitted first) runs and its row's final status is what the cancel guard kept; it is never `active` again after reading `cancelled`, and A2's records are either all present (not run) or the job reads Completed (ran before the cancel). Nothing reads Cancelled while its records were deleted afterwards.
- [ ] **Cancel twice.** Cancel A2's waiting job from two tabs at once. — Both requests answer cleanly (one cancels, the other sees an already-cancelled job); the job is cancelled once; no 500.
- [ ] **Edit during the wait.** While A2's job waits, edit an A2 record from the record page and from `PATCH /api/connector-entities/<A2>/records/<id>`. — `409 ENTITY_LOCKED_BY_JOB` "…is waiting to start on this entity…"; the record is unchanged.
- [ ] **Burst of bulk jobs.** Hold A1; start deletes on A2 and A3 within the same second, then a bulk delete on B1 as the member. — Org A's two wait (`org_limit`) and start one at a time in creation order after A1 is released; org B's completes at once.
- [ ] **Re-delivery over the cap.** With A1's job active and held, mark a second org A bulk row `active` directly (`update jobs set status='active', started_at=… where id='<A2 job>'`) and restart the API (a stall re-delivery). — Both resume; neither sits behind the other forever (no deadlock); the API log shows no endless hold-back loop. — backend

## §2 — Auth & permission boundaries

- [ ] **Cancel a job you can't control.** As the admin or member of org A (`e2e-admin@…`), open the owner's waiting bulk job and try **Cancel** (and `POST /api/jobs/<id>/cancel`). — The control follows the job's cancel rule (creator or unconditional job control): refused with a typed 403 naming the permission, or allowed for a role that holds it; never a 500, and a refused cancel leaves the job waiting.
- [ ] **Read a waiting job's payload.** As the org A member, open the owner's waiting job. — The status, wait line and lock are visible; `metadata` is `{}` and `result` null (#692 redaction applies to waiting jobs too).

## §3 — Multi-tenant isolation

- [ ] **Cross-org cancel.** As the member in org B, `POST /api/jobs/<org A's waiting job id>/cancel` from the page. — `404`; org A's job keeps waiting.
- [ ] **Cross-org read.** As the member in org B, open `/jobs/<org A job id>`. — Not found; no status, wait line or entity name leaks.
- [ ] **One org's queue doesn't count against another.** Insert 5 `pending` rows with `waiting_reason='org_limit'` and old `created` for org A's bulk types, then start B1's delete as the member. — Org B's job starts at once (its count reads only its own organization). — backend for the inserts
- [ ] **Advisory lock keys.** With org A's cap held, org B's bulk job and org A's revalidation run concurrently with org A's waiting jobs. — No cross-org or cross-key waiting (separate `org:capKey` locks). — backend

## §4 — State & lifecycle abuse

- [ ] **A stranded job no worker will take.** Insert a pending bulk row on A3 with no queue entry and `created` and `updated` 30 minutes old; wait for the stranded sweep (or restart the API). — The sweep reaps it to `failed` with the stranded reason, and A3's lock alert clears. Until then the alert shows the stuck hint and **View job** → Cancel works. — backend for the insert
- [ ] **An orphaned waiting row.** Make A2's waiting job's queue entry fail for good while its row stays `pending` / `org_limit` (move the entry to failed with a manual worker, as in `job-reconciliation.integration.test.ts`), backdate `updated` past the threshold, and restart the API. — The sweep reaps it with "Stranded: the queue gave up on this job without recording why…", and a newer org A bulk job is no longer held behind it. — backend
- [ ] **Delete the entity a waiting job targets.** While A2's job waits, delete entity A2. — Refused with the lock 409 (the job holds A2's scope); the entity stays.
- [ ] **Job finished during the check.** Cancel a waiting job, then restart the API before its next re-check. — The processor never runs (`started_at` stays NULL, the entity's records are untouched), and the cancel removes the job's queue entry (`redis-cli -n <db> exists bull:bulk-jobs:<id>` → 0), so the worker never sees it. The worker's drop guard ("Dropping a queued job whose row ended before it started") only covers an entry the cancel couldn't remove, so no log line is expected here.
- [ ] **Bad cap settings.** Set `JOBS_PER_ORG_CAP_BULK=0` (then `2.5`, then `abc`) and start the API. — The API refuses to boot with an error naming `JOBS_PER_ORG_CAP_BULK`, rather than starting a worker that never admits a job. Restore it. — backend

## §5 — Misuse sequences

- [ ] **Re-run a query while one waits.** With org A's three query slots filled (three `active` `sql_query` rows inserted), ask the assistant the same SQL question twice in a row. — Each waits, then after 3 minutes answers `SQL_QUERY_JOB_TIMED_OUT` with "Queued: …" and its job is cancelled; nothing hangs the portal past that; no fourth query runs. — backend for the inserts
- [ ] **Abort the turn during the wait.** Ask a query that waits (slots filled), then stop the assistant's turn. — The query job is cancelled at once (not left waiting), and the next turn works.
- [ ] **Ask for a bulk job while one runs.** With A1 held, ask the assistant to delete every record of A2. — The result says queued and the assistant doesn't claim the job started; if the queued check itself errors, the result still carries the jobId with `queued: false` rather than "couldn't start".

## §6 — Boundary & limit inputs

N/A — the change adds no user-supplied input. Its limits are operator env settings (covered in §4's bad cap settings) and the 3-minute query deadline (covered in §5).

## §7 — Malformed & injection input

N/A — no new input fields or parsers; the bulk and query tools' inputs are unchanged.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
