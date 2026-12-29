# Per-org job limits on the shared worker — Spec

**Issue:** [EnterpriseBT/portal-ai#1459](https://github.com/EnterpriseBT/portal-ai/issues/1459) · Bug · `full` · **Discovery:** `docs/ORG_BULK_JOBS_FILL_WORKER.discovery.md`

This spec pins four things: a second BullMQ queue and worker for bulk work, a per-org cap checked when a job activates, enforced fleet-wide under a Postgres advisory lock, a nullable `jobs.waiting_reason`, and the "Waiting to start" state on the web. No request is refused. A job over its org's cap waits in BullMQ's delayed set and starts when the org has room.

## Key decisions (flag for review)

1. **Two classes.**
   - **Bulk:** `bulk_transform`, `bulk_geocode`, `bulk_action`, `sql_query`.
   - **Pipeline:** every other type, including the system jobs.

   Each class has its own queue and worker in the API process. The pipeline worker keeps `concurrency: 2` (parser memory).
2. **The cap is checked at activation (discovery D1-C).** Before a job's row goes `active`, the worker counts the org's `active` rows in that class under `pg_advisory_xact_lock`. At the cap, it delays the job `JOB_ORG_DEFER_MS = 5_000` and throws `DelayedError`. This consumes no attempt and leaves `lock_scopes` untouched.
3. **Caps (confirmed 2026-12-29).** Bulk writes (`bulk_transform`, `bulk_geocode`, `bulk_action`) are 1 per org, `sql_query` is 1 per org under its own key (KD 7), and pipeline is 1 per org, 2 on prod through a CloudFormation parameter. The caps are not tier-gated.
3a. **Bulk worker concurrency (confirmed 2026-12-29).** It is 2 by default and 1 on app-dev, set in deploy config from the start (see *Resources*).
4. **A re-delivered job excludes its own row from the count (confirmed).** So a lost execution never defers behind itself.
5. **There is no cap on waiting jobs (confirmed).** Portal locks and scope locks already bound how many can queue.
6. **`waiting_reason` stores only `org_limit` (confirmed 2026-12-29).** This narrows discovery, which also listed `capacity`. The worker can't observe a job that no worker has picked up, so "waiting for a free worker" is **derived** on the web: `pending`, `startedAt` null and no reason. A `pending` job with `startedAt` set reads "Retrying".
7. **`sql_query` has its own cap key (confirmed 2026-12-29).** It runs on the bulk queue, but it counts under the cap key `query` (cap 1), separate from the bulk writes' key `bulk`. The tool awaits the job inline (`apps/api/src/tools/sql-query.tool.ts:364`), and that wait has no deadline of its own (`apps/api/src/utils/await-job-terminal.util.ts:11`). Under the `bulk` key, an org's running transform would freeze every escalated query in its other portals. Under its own key, a query waits only behind the org's previous query (≤ 120 s statement limit), and it holds a bulk slot for no longer than that.

## Scope

### In scope

1. A core class map, `JOB_QUEUE_CLASS`, and the `waitingReason` field on the `Job` model and contracts.
2. A `bulk` queue and worker. A `queueFor(type)` helper for adds, and `findQueuedJob(bullJobId)` searching every queue for lookups (cancel, the stranded-job sweep, redispatch).
3. The activation cap in the worker, done atomically in `JobEventsService.activateWithinOrgCap`.
4. The migration adding `jobs.waiting_reason` and the partial index `jobs_org_type_active_idx`.
5. Env config: the three caps, the bulk worker's concurrency, the defer interval, and a boot guard for them. CloudFormation parameters carry the prod pipeline cap (2) and app-dev's bulk concurrency (1).
6. Web: "Waiting to start" copy in the lock alert, the chat bulk block, JobDetail and the Jobs list badge.
7. Agent: the bulk tools' enqueue results carry `queued`, and the tool descriptions, the `builtin-toolpacks.ts` mirrors and the system prompt say what that means.
8. Docs: the FAQ status line, a troubleshooting entry, `apps/api/CLAUDE.md` → "Async Job State & Data Locking", the `jobs` section of `packages/devops-cli/COMMANDS.md`, and a release note.

### Out of scope

- A separate worker service (ECS or Helm), autoscaling, or tier-based caps.
- Raising the pipeline worker's concurrency, or preempting a running job.
- Resizing any task.

## Surface

### Core — `packages/core/src/models/job.model.ts`

```ts
export const JobQueueClassEnum = z.enum(["bulk", "pipeline"]);
export type JobQueueClass = z.infer<typeof JobQueueClassEnum>;
/** Exhaustive over JobType, like JOB_LOCK_SCOPES: type-check fails on a new type until it's classed. */
export const JOB_QUEUE_CLASS: Record<JobType, JobQueueClass> = {
  bulk_transform: "bulk", bulk_geocode: "bulk", bulk_action: "bulk", sql_query: "bulk",
  connector_sync: "pipeline", file_upload_parse: "pipeline", layout_plan_commit: "pipeline",
  entity_record_clear: "pipeline", revalidation: "pipeline", dissolve_precompute: "pipeline",
  entity_data_delete: "pipeline", system_check: "pipeline",
};
export const JobCapKeyEnum = z.enum(["bulk", "query", "pipeline"]);
export type JobCapKey = z.infer<typeof JobCapKeyEnum>;
/** Which count a type is capped under (KD 7): its class, except sql_query → "query". Exhaustive. */
export const JOB_CAP_KEY: Record<JobType, JobCapKey> = { ...JOB_QUEUE_CLASS, sql_query: "query" };
export const JobWaitingReasonEnum = z.enum(["org_limit"]);
```

- `JobSchema` (`:1090`) gains `waitingReason: JobWaitingReasonEnum.nullable()`. It has no Zod default, like `lostExecutions`. `JobsService.insertRow` sets it to `null` explicitly, because a required model field breaks the create path otherwise.
- `JobUpdateEventSchema` (`contracts/job.contract.ts:121`) gains `waitingReason: JobWaitingReasonEnum.nullable().optional()`.
- `RunningJobSummarySchema` (`contracts/connector-instance.contract.ts:245`) and the API's `RunningJobSummary` (`apps/api/src/services/job-lock.service.ts:57`) gain `waitingReason: string | null`.

### DB — `apps/api/src/db/schema/jobs.table.ts`

- A new column: `waitingReason: text("waiting_reason")`, nullable. Values are guarded by the Zod enum and a `CHECK (waiting_reason IN ('org_limit'))`. It is text, not a `pgEnum`, so a later value is a CHECK swap and avoids enum `ADD VALUE`.
- A new index: `index("jobs_org_type_active_idx").on(table.organizationId, table.type).where(sql\`status = 'active'\`)`. Today the only index on `jobs` is the GIN `jobs_lock_scopes_live_idx` (`:110-113`), and nothing serves `WHERE organization_id = ? AND type IN (…) AND status = 'active'`. The partial index stays as small as the number of running jobs.
- drizzle-zod and type-checks are updated as for any column.

### Queues — `apps/api/src/queues/`

- `jobs.queue.ts`: adds `BULK_JOBS_QUEUE_NAME = "bulk-jobs"`, `getBulkJobsQueue()` (same lazy pattern and `defaultJobOptions`), and `closeJobsQueue` closing both. It also adds:
  - `queueFor(type: JobType): Queue`, which returns the bulk queue when `JOB_QUEUE_CLASS[type] === "bulk"` and `getJobsQueue()` otherwise.
  - `findQueuedJob(bullJobId: string): Promise<BullJob | undefined>`, which tries `async-jobs` and then `bulk-jobs`. It throws only when a queue is unreachable.
- `jobs.worker.ts`: `createJobsWorker(processors, { queueName, concurrency })`. `index.ts:297` starts two of them:
  - `async-jobs` at `2`; the memory comment stays.
  - `bulk-jobs` at `environment.JOBS_BULK_WORKER_CONCURRENCY` (default 2).

  Both use the same handler and the full processor map, so **any type on either queue runs** (see Deploy drain). Shutdown (`index.ts:400`) closes both.
- **Activation.** The handler signature becomes `async (bullJob, token)`. In the handler (`:223-300`), the opening `JobEventsService.transition(jobId, "active", …)` (`:266`) is replaced by:

  ```ts
  const admitted = await JobEventsService.activateWithinOrgCap(jobId, {
    organizationId: bullJob.data.organizationId,
    capKey: JOB_CAP_KEY[type],
    capTypes: typesWithCapKey(JOB_CAP_KEY[type]),
    cap: orgJobCap(JOB_CAP_KEY[type]),
  }, patch /* the existing active patch */);
  if (!admitted) {
    await bullJob.moveToDelayed(Date.now() + environment.JOB_ORG_DEFER_MS, token);
    throw new DelayedError();
  }
  ```

  This runs after the terminal and lost-execution pre-read and **before** the `try` (`:286`), so the `catch` and `worker.on("failed")` never see a deferral. `DelayedError` is not a failure in BullMQ: no attempt is consumed and no `failed` event fires.
- `orgJobCap(capKey: JobCapKey): number` lives in a new `apps/api/src/config/job-scheduling.config.ts` and is the single seam for a future per-org override. `assertJobSchedulingConfig()` in the same file is called among the boot guards in `index.ts`, before the workers start. It refuses to boot unless every cap, the bulk concurrency and the defer interval are integers ≥ 1.

### Service — `JobEventsService.activateWithinOrgCap(jobId, cap, patch): Promise<boolean>`

This is one transaction on a pooled connection:

1. `SELECT pg_advisory_xact_lock(JOB_ORG_CAP_LOCK_NAMESPACE, hashtext(org || ':' || capKey))`. The two-int form uses a new `JOB_ORG_CAP_LOCK_NAMESPACE = 0x4a4f_4243` in `services/sync-lock.service.ts`, beside the other namespaces.
2. `SELECT count(*) FROM jobs WHERE organization_id = $org AND type = ANY($capTypes) AND status = 'active' AND id <> $jobId`. The `id <>` clause is decision 4.
3. **At or above the cap:** `UPDATE jobs SET waiting_reason = 'org_limit', updated = now WHERE id = $jobId AND waiting_reason IS NULL`. It returns `false`. If the update touched a row (the first deferral), it publishes a `pending` event with `waitingReason: "org_limit"` after commit. Later deferrals write nothing, so a waiting job causes no DB or pub/sub churn every 5 s.
4. **Below the cap:** apply the existing `active` patch plus `waiting_reason = null` and `startedAt`, return `true`, and publish the `active` event after commit, exactly as `transition` does.

The lock serialises activation per org and cap key across every process. Two tasks can't both admit the org's (cap+1)th job. If the transaction throws (database unreachable), the error propagates out of the handler *before* the `try`: BullMQ retries the attempt and the row stays `pending`. The check **fails closed**: no job is admitted unchecked.

### Lookups that span queues

- `JobsService.dispatch` (`services/jobs.service.ts:163`) uses `queueFor(job.type).add(…)`.
- `JobsService.cancel` (`:227`), `JobReconciliationService` (`services/job-reconciliation.service.ts:83`) and the redispatch `getQueuedJob` (`services/job-redispatch.service.ts:95`) use `findQueuedJob`.
- Redispatch's `add` (`:101`) uses `queueFor(row.type)`.
- `findQueuedJob` searches both queues so that a job queued under the old routing (Deploy drain below) is still found. Otherwise the sweep would reap a live pre-deploy bulk job as stranded, because its BullMQ entry would be absent from `bulk-jobs`.

### Deploy drain

At deploy, bulk-type jobs already waiting in `async-jobs` are **processed by the `async-jobs` worker**. Its processor map is exhaustive over `JobType` (`processors/index.ts:27-40`), and activation reads the cap key from the type, not the queue, so they are capped like any other bulk job. Cancel, the sweep and redispatch find them through `findQueuedJob`. During a rolling deploy, an old task enqueues everything on `async-jobs`, which new tasks drain. New tasks enqueue bulk jobs on `bulk-jobs`, which old tasks don't consume, so those wait at most until the rollout completes. No migration step and no operator action are needed.

### Resources: DB pool and app-dev memory

- **DB pool (`db/client.ts:33`, `max: 10`, shared with HTTP).**
  - The two extra bulk slots add at most 2 concurrent pooled queries.
  - The long statements are already outside the pool: a whole-source transform's compute runs on `openDedicatedConnection` (`services/bulk-transform.service.ts:716`), and session locks run on `openLockConnection` (`services/sync-lock.service.ts:336`).
  - `activateWithinOrgCap` holds one pooled connection for a few milliseconds.
  - The pool stays at 10. The worst case of 4 job slots each holding a pooled connection leaves 6 for HTTP, and the request-side admission gate (#698) already turns pool exhaustion into a typed wait or rejection.
- **app-dev (`Cpu=512`, `Memory=4096`, 1 task, `.github/workflows/deploy-dev.yml:278-279`).**
  - The bulk processors hold bounded batches (`DEFAULT_BULK_BATCH = 1_000`), a capped staged result set (`sql_query`), or webhook calls under `pLimit`. None of them holds the parser's workbook cache.
  - app-dev runs half of prod's CPU on a single task, so it starts with **`JOBS_BULK_WORKER_CONCURRENCY=1`**. That gives app-dev 3 job slots in all: 2 pipeline and 1 bulk.
  - **What concurrency 1 means on app-dev.**
    - One org's bulk work still never delays another org's sync, import or commit, which is the issue's repro.
    - Bulk jobs from different orgs, and an org's query alongside a transform, take turns on the single bulk slot.
    - Org B's bulk job or escalated query waits behind org A's running transform. Its row shows "Waiting for a free worker", not `org_limit`.
    - Per-org fairness *within* bulk work is therefore only observable on prod (2 tasks × 2 = 4 bulk slots). The app-dev smoke exercises it with two orgs' queries or short transforms and accepts turn-taking.
  - Prod (`Cpu=1024`, `Memory=4096` in `deploy-prod.yml:293-294`, 2 tasks) runs the default of 2.
  - An auto-memory note recorded app-dev as 256 CPU / 512 MB. `deploy-dev.yml` now states 512/4096 on every deploy (#424). The smoke confirms the live task definition before reading anything into memory results.

### Env and infra

| Var | Default | Where set |
|---|---|---|
| `JOBS_PER_ORG_CAP_BULK` | 1 | code default |
| `JOBS_PER_ORG_CAP_QUERY` | 1 | code default |
| `JOBS_PER_ORG_CAP_PIPELINE` | 1 | `infra/cloudformation/backend.yml`: new param `JobsPerOrgCapPipeline` (default `"1"`) → container env; `deploy-prod.yml` passes `JobsPerOrgCapPipeline=2` |
| `JOBS_BULK_WORKER_CONCURRENCY` | 2 | `backend.yml`: new param `JobsBulkWorkerConcurrency` (default `"2"`) → container env; `deploy-dev.yml`'s "Deploy backend stack" step (`:251`) passes `JobsBulkWorkerConcurrency=1` (the later "Update backend stack" step inherits it) |
| `JOB_ORG_DEFER_MS` | 5000 | code default |

All five are read in `apps/api/src/environment.ts` and classified as `TUNING` in `apps/api/src/__tests__/subprocessor-egress-parity.test.ts`, like `JOB_STRANDED_THRESHOLD_MS` (`:176`). Helm keeps the code defaults, so `values.yaml` and its README don't change.

### Agent tools

- The enqueue results of `transform-entity-records.tool.ts`, `bulk-geocode-records.tool.ts` and `bulk-action-start.tool.ts` gain `queued: boolean`. It is true when, at enqueue, the org already has `orgJobCap` active jobs under that cap key; the count comes from the same indexed query, without the lock, and is advisory.
- Each tool's `description`, its mirror in `packages/core/src/registries/builtin-toolpacks.ts` and `system.prompt.ts` say that a queued job starts automatically when the organization's running bulk job finishes. The agent must not tell the user the job has started.
- No new `ApiCode`, because nothing is refused.

### Web

- **`utils/running-job-label.util.ts`:** a new `jobWaitState(job): "org_limit" | "capacity" | "retrying" | null`. It returns null unless the job is `pending`. A non-null `waitingReason` returns that reason. Otherwise, `startedAt` null returns `"capacity"` and `startedAt` set returns `"retrying"`.
- **`ConnectorInstanceLockAlert.component.tsx`:**
  - The title reads "<Label> is waiting to start" when every listed job is waiting, and "is running" otherwise.
  - Each line reads "<Label>, waiting to start (queued X ago)".
  - The `STALE_JOB_HINT_MS` hint (`:26`) is not applied to a waiting job.
- **`BulkJobProgressBlock.component.tsx`:** a new reducer state, `queued`, entered on a `pending` event with `waitingReason` and left on `active`. The status chip (`:271`) shows "Queued" with the copy "Starts when your organization's running bulk job finishes".
- **`JobDetail.view.tsx`** (badge at `:152`) **and the Jobs list `Job.component.tsx`** (`:115`): the badge is unchanged. A secondary line from `jobWaitState` reads one of:
  - "Waiting to start: your organization's other job finishes first."
  - "Waiting for a free worker."
  - "Retrying after a failed attempt."

## Migration

Generate it with `npm run db:generate -- --name job-waiting-reason`. It adds the `waiting_reason` column with its CHECK and the index `jobs_org_type_active_idx`. There is no backfill: existing rows are null, which is correct.

**The migration number is assigned at implementation.** The branch is off `main` after `0173`. #1469 turned out to need no migration, so this branch is expected to take the next slot. Still, any branch that lands a migration on `main` first forces a renumber, and the PR that merges second renumbers its `.sql` and `meta/_journal.json` and regenerates its snapshot. Commit the `.sql`, the journal and the snapshot together. `CREATE INDEX` without `CONCURRENTLY` is fine: `jobs` is small and the index is partial.

## Seed

There is no seed change.

## TDD test plan

### core (`npm run test:unit` in `packages/core`)

`src/__tests__/models/job.model.test.ts`:
- `JOB_QUEUE_CLASS` covers every `JobType` and puts the 4 bulk types in `bulk`.
- `JOB_CAP_KEY` maps `sql_query` to `query` and every other type to its class.
- `JobSchema` accepts `waitingReason: null` and `"org_limit"` and rejects other strings.
- `JobUpdateEventSchema` accepts an event without `waitingReason`.

*5 cases.*

### api unit (`npm run test:unit` in `apps/api`)

- **`src/__tests__/queues/jobs.worker.test.ts`:**
  - When the job isn't admitted, the handler calls `moveToDelayed(now + JOB_ORG_DEFER_MS, token)`, throws `DelayedError`, and never runs the processor or writes `failed`.
  - When it is admitted, the processor runs.
  - A terminal row is still skipped before admission.

  *4 cases.*
- **`src/__tests__/queues/lazy-queue.test.ts`:** importing creates neither queue, and `closeJobsQueue` closes both. *2 cases.*
- **New `src/__tests__/queues/queue-routing.test.ts`:** `queueFor` per class, and `findQueuedJob` falling back to the second queue, returning `undefined` when both miss, and throwing when a queue errors. *4 cases.*
- **`src/__tests__/services/job-reconciliation.service.test.ts`:** a job found only in the other queue is not reaped. *1 case.*
- **`src/__tests__/services/job-redispatch.service.test.ts`:** a bulk row is re-added to `bulk-jobs`, and a row present in either queue counts as present. *2 cases.*
- **`src/__tests__/services/jobs.service.test.ts`:** dispatch routes by class, cancel removes the job from whichever queue holds it, and `insertRow` sets `waitingReason: null`. *3 cases.*
- **New `src/__tests__/config/job-scheduling.config.test.ts`:** `assertJobSchedulingConfig` refuses 0, a negative value or a non-integer for each var and accepts the defaults, and `orgJobCap` reads each of the 3 keys. *5 cases.*
- **`src/__tests__/subprocessor-egress-parity.test.ts`:** the existing parity test passes with the 4 vars classified. *0 new cases.*
- **Tool tests for the 3 bulk tools:** `queued` is true or false against a stubbed count. *3 cases.*

### api integration (`npm run test:integration` in `apps/api`)

- **`src/__tests__/__integration__/services/job-events.service.integration.test.ts` (`activateWithinOrgCap`):**
  - Admits under the cap and stamps `startedAt`, clearing `waiting_reason`.
  - Refuses at the cap, setting `org_limit` once (a second refusal writes nothing).
  - Excludes the job's own `active` row (a re-delivery).
  - Counts only types under the cap key: a pipeline job isn't blocked by an active bulk job, and a `sql_query` isn't blocked by an active `bulk_transform`.
  - Other orgs don't count.
  - **Concurrency:** two concurrent activations for one org at cap 1 admit exactly one.

  *6 cases.*
- **`src/__tests__/__integration__/queues/jobs.queue.integration.test.ts`:**
  - With both workers running against real Redis and cap 1, org A's two bulk jobs run serially while org B's bulk job runs alongside the first.
  - A deferred job's `attemptsMade` is unchanged.
  - A bulk-type job added to `async-jobs` (the deploy drain) completes.

  *3 cases.*
- **`src/__tests__/__integration__/services/job-reconciliation.integration.test.ts`:** a pending bulk job waiting in `bulk-jobs` past the stale threshold isn't reaped. *1 case.*
- **Migration:** covered by the integration suite's fresh-DB migrate. A test asserts the index exists (`pg_indexes`). *1 case.*

### web (`npm run test:unit` in `apps/web`)

- **`src/__tests__/running-job-label.util.test.ts`:** `jobWaitState` for each of the 4 outcomes. *4 cases.*
- **`src/__tests__/ConnectorInstanceLockAlert.test.tsx`:**
  - Shows "waiting to start" for a waiting job.
  - Shows no stuck hint for a waiting job older than 15 minutes.
  - Uses the mixed title "is running" when one job runs and one waits.

  *3 cases.*
- **`src/__tests__/BulkJobProgressBlock.test.tsx`:** a `pending` event carrying `waitingReason` shows "Queued", and a following `active` event shows "Running". *2 cases.*
- **`src/__tests__/JobDetailView.test.tsx`:** the secondary line for each wait state. *3 cases.*

### Content (core)

The help-findability test passes for "job pending not started" against the new troubleshooting entry. *1 case.*

**Totals ≈ 57 cases.**

## Acceptance criteria

- [ ] With org A running a `bulk_transform`, org A's second bulk job shows "Waiting to start: your organization's other job finishes first" and starts by itself within about 5 s of the first finishing.
- [ ] With org A running two bulk jobs' worth of work, org B's file import or sync starts immediately, on app-dev's single task.
- [ ] On prod (bulk concurrency 2 per task), org B's bulk job starts while org A's bulk job runs. On app-dev (concurrency 1) it waits, showing "Waiting for a free worker".
- [ ] An escalated query in another portal answers while the org's bulk transform runs (its own cap key).
- [ ] With cap 1, two API processes never run two of one org's bulk jobs at once.
- [ ] A queued job keeps its data locks, and the lock alert says it is waiting to start, not running or stuck.
- [ ] Cancelling a queued job removes it and releases its locks.
- [ ] A queued job is neither reaped by the stranded-job sweep nor re-added by `jobs redispatch`.
- [ ] A deferral doesn't spend a retry: the job's attempt count reads 1 when it finally runs.
- [ ] The agent says a bulk job is queued, not started, when `queued` is true.
- [ ] Bulk jobs already queued when the deploy lands complete.
- [ ] The FAQ and the troubleshooting entry describe "Pending: waiting to start", and the release note is present.

## Risks & rollback

- **Memory on app-dev with 3 slots.** Detected by the smoke (exit 137 or a 502 under a bulk job plus two imports). It is already mitigated by bulk concurrency 1 there. Prod's 4 slots per task run on the same 4 GB, and the prod smoke watches the task's memory metric.
- **Fails closed.** A DB error at activation delays the job (BullMQ retry) rather than admitting it. That costs latency and never memory or fairness. A Redis loss falls back on the existing sweep and redispatch, which now span both queues.
- **A cap set too low idles slots.** It is env-tunable: a stack parameter change, with no code change.
- **Rollback.** Revert the PR. The `waiting_reason` column and index are additive and harmless to old code. Any jobs on `bulk-jobs` at rollback must be re-added to `async-jobs` with `portalops jobs redispatch` after the old code is live, because old code doesn't consume `bulk-jobs`. The rollback note goes in the PR body.

## Files touched

- **core:**
  - `src/models/job.model.ts`
  - `src/contracts/job.contract.ts`
  - `src/contracts/connector-instance.contract.ts`
  - `src/registries/builtin-toolpacks.ts`
  - `src/content/faq.util.ts`
  - `src/content/troubleshooting.util.ts`
  - tests
- **api:**
  - `src/db/schema/jobs.table.ts`
  - `drizzle/<n>_job-waiting-reason.sql` and its meta
  - `src/queues/jobs.queue.ts`
  - `src/queues/jobs.worker.ts`
  - `src/index.ts`
  - `src/environment.ts`
  - `src/config/job-scheduling.config.ts` (new)
  - `src/services/job-events.service.ts`
  - `src/services/jobs.service.ts`
  - `src/services/job-lock.service.ts`
  - `src/services/job-reconciliation.service.ts`
  - `src/services/job-redispatch.service.ts`
  - `src/services/sync-lock.service.ts`
  - `src/db/repositories/jobs.repository.ts`
  - the three bulk tools
  - `src/prompts/system.prompt.ts`
  - tests
  - `CLAUDE.md`
- **web:**
  - `src/utils/running-job-label.util.ts`
  - `src/components/ConnectorInstanceLockAlert.component.tsx`
  - `src/components/BulkJobProgressBlock.component.tsx`
  - `src/views/JobDetail.view.tsx`
  - `src/components/Job.component.tsx`
  - tests
- **infra:**
  - `infra/cloudformation/backend.yml`
  - `.github/workflows/deploy-prod.yml`
  - `.github/workflows/deploy-dev.yml`
- **devops-cli:** `COMMANDS.md`. Redispatch is queue-aware, and `jobs status` is unchanged.
- **release-notes:** `release-notes/unreleased/1459-org-job-limits.md` (`kind: fix`).

## Next step

`docs/ORG_BULK_JOBS_FILL_WORKER.plan.md` will slice the work into about six commits:

1. The core class map and model fields.
2. The migration and the column/index.
3. The queue routing: `queueFor`, `findQueuedJob`, and the second worker, with cancel, the sweep and redispatch.
4. `activateWithinOrgCap` and the worker deferral, including the concurrency integration test.
5. The env config, the boot guard and the infra parameter.
6. The web wait states, the agent `queued` result and the docs.

Each slice goes test-first on this branch.
