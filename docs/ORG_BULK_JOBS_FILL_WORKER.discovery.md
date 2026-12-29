# One organization's jobs can fill the shared worker — Discovery

**Issue:** [EnterpriseBT/portal-ai#1459](https://github.com/EnterpriseBT/portal-ai/issues/1459) · Bug · `full`

**Why this exists.** Every background job runs on one BullMQ queue with one worker per API process, at `concurrency: 2`. Nothing counts an organization's running jobs. One organization that starts two long bulk jobs (a `bulk_transform` can cover up to 1,000,000 records) takes both slots of a process. Another organization's sync or file import then sits in `pending` until one of them finishes, and the UI says it is "running". #86 declared `MAX_CONCURRENT_BULK_PER_ORG = 2` but never read it, and #1451 removed it. A cap of 2 wouldn't have helped anyway, because it equals the per-process slot count.

This ticket is the scheduling rule that stops one tenant's work from occupying all the capacity, plus the honest "waiting to start" state the user sees while a job waits.

## The current shape

### Queue, worker and capacity

| Piece | Location | Note |
|---|---|---|
| Queue `async-jobs` | `apps/api/src/queues/jobs.queue.ts:8`, defaults `:28-33` | 3 attempts, exponential backoff from 2 s. OSS `bullmq ^5.71.0` (`apps/api/package.json:68`), not Pro, so BullMQ **groups are not available** |
| Worker | `apps/api/src/queues/jobs.worker.ts:218`, `concurrency: 2` at `:395` | Comment `:391-394`: capped "to bound concurrent memory pressure from streaming XLSX / CSV parsers … cranking back up requires separate workers per type". Was 5 until commit `58050707` |
| Worker host | `apps/api/src/index.ts:297-298` | Runs inside the API process. No flag disables it and there is no separate entry point. `maintenance` queue at concurrency 1 (`maintenance.worker.ts:59`) runs crons, not `JobType` rows |
| ECS | `infra/cloudformation/backend.yml:920-950`, one `api` container (`:660-680`) | No autoscaling. Prod runs `DesiredCount=2`, so **4 slots fleet-wide** (`.github/workflows/deploy-prod.yml:759`). app-dev runs 1 task, so **2 slots** |
| Helm | `deploy/helm/portalai/templates/api-deployment.yaml:9` | `api.replicaCount` defaults to 1 (`values.yaml:23-34`), with no separate worker deployment |
| DB pool | `apps/api/src/db/client.ts:33` (`max: 10`) | The HTTP requests and the workers share it (`lock-gate.service.ts:36-41`) |

### Job types and how they start

`JobTypeEnum` is at `packages/core/src/models/job.model.ts:49-62`, `JOB_LOCK_SCOPES` at `:1032-1059`, and `JOB_LOCK_KEYS` at `:934-938`. `JOB_LOCK_KEYS` gives each of the three bulk types a **portal** lock, so a portal runs one bulk job at a time.

| Class | Types | Started by |
|---|---|---|
| Bulk (agent / bulk-action) | `bulk_transform` (`tools/transform-entity-records.tool.ts:854`), `bulk_geocode` (`tools/bulk-geocode-records.tool.ts:178`), `bulk_action` (`services/bulk-action/bulk-action.service.ts:93`), `sql_query` (`tools/sql-query.tool.ts:348`) | The user, through the agent or a bulk-action route |
| Data pipeline | `connector_sync` (`services/sync.service.ts:184`), `file_upload_parse` (`services/file-upload-session.service.ts:421`), `layout_plan_commit` (`routes/layout-plans.router.ts:256`), `entity_record_clear` (`routes/entity-record.router.ts:1634`) | The user |
| System side effects | `revalidation` (`services/revalidation.service.ts:26`), `dissolve_precompute` (`services/dissolve-precompute.service.ts:66`), `entity_data_delete` (`services/entity-data-delete.service.ts:35`) | Another write; the user didn't ask for these directly |

Only the data-pipeline class runs the XLSX/CSV parsers that the concurrency comment is about. The bulk processors do their work in Postgres (SQL projection), call webhooks (tool dispatch), or call a geocoder.

### Enqueue and execution

- **`JobsService.create`** (`apps/api/src/services/jobs.service.ts:63`) inserts a `pending` row and then calls `dispatch` (`:163`), which runs `getJobsQueue().add(type, payload, { jobId: row.id })`. **`JobLockService.enqueueExclusive`** (`services/job-lock.service.ts:384-446`) takes advisory locks on the job's scopes, refuses an overlap with `409 ENTITY_LOCKED_BY_JOB` (`lockedError`, `:130-161`), inserts the row, and dispatches after commit (`:445`). Nothing counts jobs per org. `findRunningForOrganization` (`:453`) serves org delete only.
- **Worker handler** (`jobs.worker.ts:223-300`). It reads the row, skips a terminal one, counts a lost execution when the row is still `active` (`:249-250`), moves the row to `active`, stamping `startedAt` (`:266-285`), and runs the processor (`:296`). `organizationId` comes from the payload (`jobs.service.ts:127-143`).
- **`pending` means three things.** It covers a new row, a row waiting for a slot, and a retry in backoff (`statusForFailedAttempt`, `jobs.worker.ts:208-216`). Only a null `startedAt` tells you the job never ran.
- **Other places that call `getJobsQueue()` directly.** Cancel (`jobs.service.ts:227`), the stranded-job sweep (`services/job-reconciliation.service.ts:83`, which reaps a row only when its BullMQ entry is absent **and** its heartbeat is stale) and `jobs redispatch` (`services/job-redispatch.service.ts:95,101`). Any change to how many queues there are reaches all three.

### Existing per-org admission patterns

`AdmissionGate` (`apps/api/src/utils/admission-gate.util.ts:1-30`) is a per-process gate with a `perKeyLimit` per org, used by the lock gate (`services/lock-gate.service.ts:44-50`, 2 per org, `TOOL_WRITE_BUSY`) and map tiles (`services/portal-map-tile.service.ts:142-154`, `TILE_GATE_PER_ORG = 2`). It is **in-memory and per-process by design** (its header says so), which fits a request-scoped pool. It can't count a fleet-wide resource. The cost gate's Redis rate window (`services/cost-gate.service.ts:154-215`) is per-org too, but it meters spend, not occupancy.

### What the user sees today

- **Status badge.** `Job.component.tsx:115` and `JobDetail.view.tsx:152` show a grey "Pending". The progress bar shows only when the job is `active` (`JobDetail.view.tsx:187`).
- **Lock alert.** `ConnectorInstanceLockAlert.component.tsx:70-89` says "<Label> is running — started X ago", using `startedAt ?? created`, and adds "may be stuck" after 15 minutes (`:26`). A queued job therefore reads as running, then as stuck.
- **Chat block.** `BulkJobProgressBlock.component.tsx:271-272` shows "Running" from enqueue onwards.
- **Help.** The FAQ says "Pending — queued, not started yet" (`packages/core/src/content/faq.util.ts:616`). No troubleshooting entry covers "my job hasn't started" (`troubleshooting.util.ts:254,310-320` cover failed and paused).

### Operator tools

`portalops service scale` (`packages/devops-cli/src/commands/service.ts:46-55`) sets `DesiredCount`. That is the only capacity knob, and it scales HTTP and workers together (`packages/devops-cli/COMMANDS.md:144-148`). `jobs status` counts non-terminal rows by status and type. `jobs redispatch` re-adds rows whose BullMQ entry is gone (`COMMANDS.md:150-169`).

## The design space

### Decision 1 — What stops one org taking every slot

- **A. Refuse at enqueue.** Count the org's non-terminal jobs in `enqueueExclusive` / `create` and return a new `409` past N. This is server-enforced and simple. But system jobs (revalidation, data delete, dissolve) can't be refused without failing the user's write, and refusing work the platform could simply run later is a worse experience than queuing it. It also only protects other orgs when N is below the fleet's slot count, which is 2 on app-dev.
- **B. Hold rows in Postgres and dispatch on release.** Keep a job's row `pending` with no BullMQ entry until the org has room, and dispatch the next held row whenever one of the org's jobs ends. This is FIFO and fair. But every terminal path (completion, the failure hooks, cancel, the reaping sweep, org delete) must remember to dispatch, and one miss strands a job. The stranded-job sweep and `jobs redispatch` would also both need to learn that a held row isn't stranded.
- **C. Admission at activation, in the worker.** Before the handler moves a row to `active`, it takes a per-org advisory transaction lock, counts the org's `active` rows of that class fleet-wide, and if the org is at its cap, calls `job.moveToDelayed(now + JOB_ORG_DEFER_MS)` and throws `DelayedError` (open-source BullMQ, no attempt consumed). BullMQ still holds the job, so cancel, the sweep and redispatch need no change. This costs a re-check every few seconds, and the org's own deferred jobs aren't strictly FIFO. Same-scope jobs can't both be queued anyway, because `enqueueExclusive` refuses the overlap.
- **D. BullMQ Pro groups.** These give real per-group round-robin and concurrency, but they mean a paid dependency and a library swap for every queue user. No case here needs more than C provides.

| | A refuse | B hold in DB | C defer at activation | D Pro groups |
|---|---|---|---|---|
| Protects other orgs on 2 slots | only if N=1 | yes | yes | yes |
| System jobs | must exempt | fine | fine | fine |
| Terminal paths touched | none | all (miss = stranded) | none | none |
| Sweep / redispatch / cancel | unchanged | must learn "held" | unchanged | rewritten |
| Fleet-wide correctness | DB count | DB count | DB count under advisory lock | Redis |

**Lean: C.** It fixes the repro on every deployment shape, keeps BullMQ as the only waiting room, and adds a single check-then-act point (activation) that a per-org advisory lock makes atomic across processes. `AdmissionGate` is the wrong tool because it is per-process.

### Decision 2 — Does bulk work share a queue with syncs and imports

- **A. One queue, per-org cap only.** On app-dev, two orgs each running one hour-long `bulk_transform` still fill both slots, and a third org's import waits. That is capacity, not fairness, but it looks the same to the third org.
- **B. A second queue and worker for the bulk class** (`bulk_transform`, `bulk_geocode`, `bulk_action`, `sql_query`) in the same process. Syncs, imports, commits and system jobs keep the parser-bounded worker. This is what the `:391-394` comment anticipated. The bulk processors don't hold the parsers' sharedStrings cache, so the new worker doesn't reopen the memory bound. The cost is `getJobsQueue()` becoming `queueFor(type)` at dispatch, cancel, the sweep and redispatch, plus a few more DB connections on a 10-connection pool.
- **C. A separate ECS service for workers.** This allows independent scaling, but it is a new deployment shape for CloudFormation and Helm with no concrete case behind it today, and `service scale` would need a second knob.

**Lean: B.** The issue's repro is bulk work blocking a sync or import, and B makes that impossible by construction. C is speculative until someone needs to scale workers apart from HTTP.

### Decision 3 — Which jobs count, and the cap

Every job counts for its org **within its queue's class**, system jobs included: a revalidation is still that org's load. The caps are per class and fleet-wide:

- **Bulk: 1 per org.** One org's bulk jobs run one at a time, and with portal locks they already mostly do. The second bulk worker slot stays free for another org.
- **Pipeline: 1 per org on a 2-slot fleet.** Set by environment, so prod (4 slots) can run 2.

The caps are not tier-gated: monetization is capability tiering, never throughput. The cap is an env config (`JOBS_PER_ORG_CAP_BULK` / `_PIPELINE`), and the boot guard refuses a cap below 1.

**Lean: as above** (pipeline default confirmed under Open question 1).

### Decision 4 — What the user sees while a job waits

- Keep the `pending` status, because a new enum value ripples through every consumer. Add a nullable `jobs.waiting_reason` (`org_limit` | `capacity`). The worker writes it when it defers a job and clears it on activation. A null `startedAt` with no reason reads as "Waiting to start".
- **Copy.**
  - Org limit: "Waiting to start: your organization's other <class> job finishes first."
  - Capacity: "Waiting for a free worker."
- **Surfaces.** The lock alert says "<Label> is waiting to start" and doesn't apply the "may be stuck" hint to a waiting job. The chat block shows a "Queued" chip. JobDetail and the Jobs list show the badge with its waiting reason in a tooltip. The FAQ status line changes. Add a troubleshooting entry for "My job says Pending and hasn't started".
- **Agent tool results.** These carry `queued: true` and the reason, so the agent tells the user the job is queued rather than started (output over prose).

**Lean: as above.** A queued job **keeps its lock scopes**, so its data is read-only while it waits. That is correct, because the job will write that data, and the alert now says so honestly.

## Tradeoff comparison

| | C: defer at activation | B: bulk queue | caps 1/1, env | `waiting_reason` |
|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes |
| New pattern | per-org activation lock | second worker | env config | nullable column |
| Migration | no | no | no | yes (1 column) |

## Recommendation

1. Split jobs into two classes, each with its own BullMQ queue and worker in the API process. **Bulk** covers `bulk_transform`, `bulk_geocode`, `bulk_action` and `sql_query`. **Pipeline** covers everything else and keeps the `concurrency: 2` memory bound. A `queueFor(type)` helper replaces `getJobsQueue()` at dispatch, cancel, the stranded-job sweep and redispatch.
2. At activation, before a row goes `active`, the worker takes a per-org, per-class advisory transaction lock and counts the org's `active` rows in that class. At the cap, it sets `waiting_reason = 'org_limit'`, moves the job to delayed by `JOB_ORG_DEFER_MS`, and throws `DelayedError`. Under the cap, it clears `waiting_reason` and activates the job in the same transaction.
3. Per-org caps are env-configured per class (bulk 1, pipeline 1, prod pipeline 2), with a boot guard, and are not tier-gated.
4. The web renders a never-started `pending` job as "Waiting to start" with its reason, in the lock alert, the chat bulk block, JobDetail and the Jobs list. Agent enqueue results carry `queued`.
5. Update the docs in the same PR: the FAQ status line, a new troubleshooting entry, `apps/api/CLAUDE.md` → "Async Job State & Data Locking" (classes, caps, the activation check), the `portalops jobs` section of `COMMANDS.md` (redispatch is queue-aware), and a `kind: fix` release note.
6. On deploy, bulk-class jobs already sitting in `async-jobs` drain through the pipeline worker, whose processor map is exhaustive. No migration step is needed.

## Open questions

All five were decided by the user on 2026-12-29, as leaned.

1. **Pipeline cap default.** With a cap of 1, one org's import waits behind its own sync on app-dev. With 2, one org can fill app-dev's pipeline slots, which is the bug for syncs. **Decided: 1 by default and 2 on prod,** because app-dev's 2 slots can't give two tenants a slot each otherwise.
2. **Does a lost execution count against the cap?** A row re-delivered after `SIGKILL` is still `active` and counts itself. **Decided: exclude the job's own row from the count,** so a resumed job never defers behind itself.
3. **Cap on queued depth.** Should an org be refused past N waiting jobs? Bulk jobs are already one per portal, and pipeline jobs are scope-locked, so depth is bounded by objects. **Decided: no refusal now; revisit with a concrete flood.**
4. **Does `sql_query` belong to the bulk class?** It's an agent read that can run long, and putting it with the bulk jobs keeps it off the parser worker. **Decided: yes.**
5. **`JOB_ORG_DEFER_MS`.** A short delay re-checks often (Redis and DB churn), and a long one leaves a free slot idle. **Decided: 5 s,** which is small next to jobs that run for minutes.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: count and activate under `pg_advisory_xact_lock(org, class)` in one transaction, so two processes can't both admit an org's (cap+1)th job. Deferral consumes no attempt and doesn't touch `lock_scopes`.
- **Accuracy & auditability.** N/A, because there's no billing or ledger impact. `waiting_reason` is display state, and `jobs` stays the record of truth.
- **Failure modes.** Lean: if the activation check can't read the DB, it fails like any processor error (retry). It doesn't fail open, because admitting would recreate the bug, and the job retries anyway. If Redis is lost, the existing sweep and redispatch apply unchanged.
- **Scale & unbounded growth.** Lean: deferral is bounded by objects (decision 3), and each re-check is one indexed count. Add an index on `(organization_id, status)` if the spec finds none.
- **Multi-tenancy.** Lean: this ticket *is* the noisy-neighbor protection. It is fleet-wide per org, not per process.
- **Contract stability.** Lean: caps are resolved through one `orgJobCap(orgId, class)` function reading env. If a future residency install needs a per-org override, only that function changes, with no call-site re-plumbing. Deliberately not a tier axis.
- **Data lifecycle.** N/A, because no windows or retention change.

## What this doesn't decide

- A separate ECS/Helm worker deployment or autoscaling: there is no case yet, and `service scale` covers capacity.
- Raising the pipeline worker's concurrency: that stays bound by parser memory, and the streaming-parser work would have to change first.
- Priority between job types inside a class (for example, syncs before system jobs).
- Preempting a running job: a long job that is already running keeps its slot.

## Next step

`docs/ORG_BULK_JOBS_FILL_WORKER.spec.md` will pin the class map, the activation contract and the `waiting_reason` column, and `.plan.md` will slice the work:

1. `queueFor` and the bulk queue and worker, including cancel, the sweep and redispatch.
2. The activation cap with its advisory lock (integration-tested across two workers).
3. The `waiting_reason` migration and model.
4. The web "Waiting to start" surfaces.
5. Help content, CLAUDE.md, COMMANDS.md and the release note.
