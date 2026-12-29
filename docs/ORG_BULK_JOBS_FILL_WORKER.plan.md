# Per-org job limits on the shared worker — Plan

**TDD-sequenced implementation of the per-org job cap.** It covers the class and cap-key map, the `waiting_reason` column and its index, the `bulk-jobs` queue and worker with cross-queue lookups, the cap check at activation under an advisory lock, the agent's `queued` result, and the web's "Waiting to start" state.

- **Spec:** `docs/ORG_BULK_JOBS_FILL_WORKER.spec.md`
- **Discovery:** `docs/ORG_BULK_JOBS_FILL_WORKER.discovery.md`
- **Issue:** #1459 (Bug, `full`). It builds on shipped #391 (the stranded-job sweep), #464 (lost executions) and #852 (`jobs redispatch`), all on `main`.

The plan has six slices. Each sits behind a green test suite and leaves the repo compilable, and each lands as **one commit on `fix/1459-org-bulk-jobs-fill-worker`**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, and only the touched files (`-- --testPathPattern <file>`). Never invoke jest directly: the scripts set the `NODE_OPTIONS` that ESM needs.

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice follows the same loop:

1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. Rebuild core (`npm run build` in `packages/core`) before running api or web tests against a core change.
5. Move to the next slice.

**Sequencing rationale.** Data shape first, then routing, then the behavior, and the surfaces last.

- **Slice 1:** the core enums and maps, plus the DB column and index. `type-checks.ts` ties `JobSchema` to the table, so the model and the migration must land together.
- **Slice 2:** the second queue and worker, and the cross-queue lookups. This changes where jobs run but adds no cap yet, so it is behaviour-neutral for users. The deploy drain is proven here.
- **Slice 3:** the cap. It needs slice 1's column and index and slice 2's per-class worker. **This is the bug fix.**
- **Slice 4:** the agent and API surfaces that report waiting, `queued` and `RunningJobSummary.waitingReason`. They read the state that slice 3 writes.
- **Slice 5:** the web wait states. They read slice 4's summary field and slice 3's event field.
- **Slice 6:** help content and the developer docs.

---

## Slice 1 — Class map, cap keys, `waiting_reason` column and index

This slice delivers the shared vocabulary and the storage. Nothing reads them yet except the create path.

**Files**

- **Edit:** `packages/core/src/models/job.model.ts`
  - Add `JobQueueClassEnum`, `JOB_QUEUE_CLASS`, `JobCapKeyEnum`, `JOB_CAP_KEY` (`sql_query` → `query`) and `JobWaitingReasonEnum`.
  - Add `waitingReason` to `JobSchema` (nullable, no default).
- **Edit:** `packages/core/src/contracts/job.contract.ts`: add `JobUpdateEventSchema.waitingReason` (optional and nullable).
- **Edit:** `packages/core/src/__tests__/models/job.model.test.ts`.
- **Edit:** `apps/api/src/db/schema/jobs.table.ts`
  - Add the `waitingReason` text column with `CHECK (waiting_reason IN ('org_limit'))`.
  - Add the partial index `jobs_org_type_active_idx` on `(organization_id, type)` where `status = 'active'`.
- **Edit:** `apps/api/src/db/schema/zod.ts` and `type-checks.ts`, if the new column needs an entry.
- **New:** `apps/api/drizzle/<n>_job-waiting-reason.sql`, plus `meta/_journal.json` and `meta/<n>_snapshot.json`, from `npm run db:generate -- --name job-waiting-reason`. All three are committed together.
- **Edit:** `apps/api/src/services/jobs.service.ts`: `insertRow` sets `waitingReason: null` explicitly.
- **Edit:** `apps/api/src/__tests__/services/jobs.service.test.ts`.
- **Edit:** an existing integration test of the migrated schema, or `job-events.service.integration.test.ts`: assert that `jobs_org_type_active_idx` exists, through `pg_indexes`.
- **New:** `release-notes/unreleased/1459-org-job-limits.md`, with `kind: fix` and this text: "One organization's long bulk jobs no longer hold up other organizations' syncs and imports, and a job waiting its turn now says so instead of looking stuck."

**Steps**

1. **Write the tests** (spec, core cases 1–5, `insertRow` sets `waitingReason: null`, the migration's index case):
   - `JOB_QUEUE_CLASS` and `JOB_CAP_KEY` are exhaustive and map the types as the spec says.
   - `JobSchema` and `JobUpdateEventSchema` accept the new fields.
   - `insertRow` writes `null`.
   - The index exists.

   Run them and watch them fail.
2. **Implement** the core additions, the table column and index, and generate the migration. Apply it locally with `npm run db:migrate` in `apps/api`. Set the `insertRow` field. The tests go green.
3. Rebuild core, then run lint and type-check across core and api.

**Done when:** the slice's core, api unit and index cases pass, and type-check is green in api and web. Web's typed `Job` fixtures may need `waitingReason: null`, since a core model change ripples into web; run the root type-check.

**Risk:** the migration number. Assign it now (expected to be `0174`). If another branch lands one on `main` first, renumber the `.sql`, the journal entry and the snapshot together.

---

## Slice 2 — `bulk-jobs` queue, second worker, cross-queue lookups

Bulk-class jobs now run on their own worker, and every lookup finds a job on either queue. There is no cap yet.

**Files**

- **Edit:** `apps/api/src/queues/jobs.queue.ts`
  - Add `BULK_JOBS_QUEUE_NAME`, `getBulkJobsQueue()`, `queueFor(type)` and `findQueuedJob(bullJobId)`.
  - `closeJobsQueue` closes both queues.
- **Edit:** `apps/api/src/queues/jobs.worker.ts`: `createJobsWorker(processors, { queueName, concurrency })`. The handler is unchanged.
- **Edit:** `apps/api/src/index.ts`
  - Start the `async-jobs` worker at 2 and the `bulk-jobs` worker at `JOBS_BULK_WORKER_CONCURRENCY`.
  - Close both on shutdown.
  - Call `assertJobSchedulingConfig()` among the boot guards.
- **New:** `apps/api/src/config/job-scheduling.config.ts`: `assertJobSchedulingConfig()`, covering `JOBS_BULK_WORKER_CONCURRENCY` only in this slice.
- **Edit:** `apps/api/src/environment.ts`: add `JOBS_BULK_WORKER_CONCURRENCY` (default 2).
- **Edit:** `apps/api/.env.example`: a commented line for the new var, for `env-example-parity.test.ts`.
- **Edit:** `apps/api/src/__tests__/subprocessor-egress-parity.test.ts`: classify the new var as `TUNING`.
- **Edit:** `apps/api/src/services/jobs.service.ts`: `dispatch` uses `queueFor`, and `cancel` uses `findQueuedJob`.
- **Edit:** `apps/api/src/services/job-reconciliation.service.ts:83`: use `findQueuedJob`.
- **Edit:** `apps/api/src/services/job-redispatch.service.ts:95,101`: `getQueuedJob` uses `findQueuedJob`, and `add` uses `queueFor`.
- **Edit:** `infra/cloudformation/backend.yml`: add the parameter `JobsBulkWorkerConcurrency` (default `"2"`) and its container env entry.
- **Edit:** `.github/workflows/deploy-dev.yml`, in the "Deploy backend stack" step: add `JobsBulkWorkerConcurrency=1`. Put any comment above the command, never inside the `\`-continued argument list (see the warning at `:264-268`).
- **New:** `apps/api/src/__tests__/queues/queue-routing.test.ts`.
- **New:** `apps/api/src/__tests__/config/job-scheduling.config.test.ts`.
- **Edit tests:**
  - `apps/api/src/__tests__/queues/lazy-queue.test.ts`
  - `apps/api/src/__tests__/services/job-reconciliation.service.test.ts`
  - `apps/api/src/__tests__/services/job-redispatch.service.test.ts`
  - `apps/api/src/__tests__/services/jobs.service.test.ts`
  - `apps/api/src/__tests__/__integration__/queues/jobs.queue.integration.test.ts`

**Steps**

1. **Write the tests:**
   - `queueFor` routes by class.
   - `findQueuedJob` falls back to the second queue, returns `undefined` when both miss, and throws when a queue errors.
   - Importing creates neither queue, and `closeJobsQueue` closes both.
   - Dispatch routes by class, and cancel finds the job on either queue.
   - The sweep doesn't reap a job held on the other queue.
   - Redispatch re-adds a bulk row to `bulk-jobs`.
   - The config guard refuses a bad concurrency value.
   - **Integration:** a bulk-type job added straight to `async-jobs` completes, which proves the deploy drain.

   Run them and watch them fail.
2. **Implement** the queue helpers, the worker options, the two workers, and the lookup swaps. The tests go green.
3. Run lint and type-check.

**Done when:** the routing, lookup, drain and guard cases pass. A `bulk_transform` enqueued locally appears in `bulk-jobs` (in `jobs.queue.integration`).

**Risk:** the only sound proof of the rolling-deploy overlap (old tasks on `async-jobs` only) is the drain test. Note the rollback (`jobs redispatch` for whatever is on `bulk-jobs`) in the PR body when it opens.

---

## Slice 3 — The cap at activation (the fix)

An org over its cap now waits in BullMQ's delayed set, and other orgs run.

**Files**

- **Edit:** `apps/api/src/services/sync-lock.service.ts`: add `JOB_ORG_CAP_LOCK_NAMESPACE = 0x4a4f_4243` beside the other namespaces.
- **Edit:** `apps/api/src/db/repositories/jobs.repository.ts`
  - `countActiveForOrg(orgId, types, excludeJobId, client)`.
  - `markWaiting(jobId, reason, client)`, which returns whether a row changed (`WHERE waiting_reason IS NULL`).
- **Edit:** `apps/api/src/services/job-events.service.ts`: `activateWithinOrgCap(jobId, cap, patch)`, as one transaction:
  1. Take the lock.
  2. Count the org's active jobs under the cap key.
  3. At the cap, mark the row waiting (first deferral only) and publish a `pending` event with `waitingReason`.
  4. Under the cap, apply the `active` patch, clear `waiting_reason` and publish the `active` event after commit.
- **Edit:** `apps/api/src/queues/jobs.worker.ts`. The handler takes `(bullJob, token)`. It replaces the opening `transition(…, "active")` with `activateWithinOrgCap`. If the job isn't admitted, it calls `moveToDelayed(now + JOB_ORG_DEFER_MS, token)` and throws `DelayedError`. All of this happens before the `try`.
- **Edit:** `apps/api/src/config/job-scheduling.config.ts`: `orgJobCap(capKey)`, with the guard extended to the three caps and `JOB_ORG_DEFER_MS`.
- **Edit:** `apps/api/src/environment.ts`, `apps/api/.env.example` and `subprocessor-egress-parity.test.ts`: add `JOBS_PER_ORG_CAP_BULK`, `JOBS_PER_ORG_CAP_QUERY`, `JOBS_PER_ORG_CAP_PIPELINE` and `JOB_ORG_DEFER_MS`.
- **Edit:** `infra/cloudformation/backend.yml`: add the parameter `JobsPerOrgCapPipeline` (default `"1"`) and its container env entry.
- **Edit:** `.github/workflows/deploy-prod.yml`, in the backend deploy: add `JobsPerOrgCapPipeline=2`.
- **Edit tests:**
  - `apps/api/src/__tests__/queues/jobs.worker.test.ts`
  - `apps/api/src/__tests__/config/job-scheduling.config.test.ts`
  - `apps/api/src/__tests__/__integration__/services/job-events.service.integration.test.ts`
  - `apps/api/src/__tests__/__integration__/queues/jobs.queue.integration.test.ts`
  - `apps/api/src/__tests__/__integration__/services/job-reconciliation.integration.test.ts`

**Steps**

1. **Write the tests.**
   - **Worker unit:** a job that isn't admitted is delayed and the processor isn't called; an admitted job runs; a terminal row is still skipped first.
   - **Config:** `orgJobCap` per key, and the guard over every var.
   - **`activateWithinOrgCap` integration:**
     - It admits under the cap and stamps `startedAt`.
     - It refuses at the cap, and only the first refusal writes.
     - It excludes the job's own `active` row.
     - It counts by cap key: a pipeline job isn't blocked by a bulk job, and `sql_query` isn't blocked by a `bulk_transform`.
     - Other orgs don't count.
     - Two concurrent activations admit exactly one.
   - **Two-worker integration:**
     - Org A's two bulk jobs run serially while org B's job runs alongside.
     - A deferred job keeps `attemptsMade`.
   - **Sweep:** a waiting job isn't reaped after the stale threshold.

   Run them and watch them fail.
2. **Implement** the repository methods, the service method, the worker deferral, the config and the infra parameter. The tests go green.
3. Run lint and type-check.

**Done when:** every activation and two-worker case passes. Running the worker unit tests shows that no `failed` event or `catch` path fires on a deferral.

**Risk:**
- **The concurrency test.** Use two separate pooled transactions with a barrier, not `Promise.all` on one connection.
- **Integration timing.** Set `JOB_ORG_DEFER_MS` small (for example 200 ms) through the environment so the test doesn't sleep.
- **BullMQ semantics.** Confirm that `moveToDelayed` with the token and then `DelayedError` leaves `attemptsMade` unchanged on the installed 5.81.x. The integration case asserts it.

---

## Slice 4 — Agent `queued` result and the waiting reason in lock summaries

The agent and the lock endpoints now report the waiting state.

**Files**

- **Edit:** `packages/core/src/contracts/connector-instance.contract.ts`: add `RunningJobSummarySchema.waitingReason` (nullable).
- **Edit:** `apps/api/src/services/job-lock.service.ts`: add `waitingReason` to `RunningJobSummary`, mapped in `findRunning` and `lockedError`.
- **Edit:** `apps/api/src/tools/transform-entity-records.tool.ts`, `bulk-geocode-records.tool.ts` and `bulk-action-start.tool.ts`
  - The enqueue result gains `queued`, from an unlocked `countActiveForOrg` against `orgJobCap`.
  - Each tool's `description` says that a queued job starts on its own.
- **Edit:** `packages/core/src/registries/builtin-toolpacks.ts`: the mirrored descriptions for the same tools.
- **Edit:** `apps/api/src/prompts/system.prompt.ts`: "When a bulk tool returns `queued: true`, tell the user it will start when their organization's running bulk job finishes; don't say it has started."
- **Edit tests:**
  - `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`
  - `bulk-geocode-records.tool.test.ts`
  - `bulk-action-start.tool.test.ts`
  - the `job-lock` unit and integration tests that assert the summary shape

**Steps**

1. **Write the tests:** the `queued` case for each of the three tools (true or false against a stubbed count), and `findRunning` returning `waitingReason`. Run them and watch them fail.
2. **Implement.** The `builtin-toolpack-schema-parity.test.ts` must stay green. The tests go green.
3. Rebuild core, then run lint and type-check.

**Done when:** the tool cases and the summary case pass, and the parity test is green.

**Risk:** `bulk-action-start` is also reachable over REST (`routes/bulk-action.router.ts:81`). Add `queued` to the REST response only if the service returns it there anyway; don't widen the route contract in this slice.

---

## Slice 5 — Web "Waiting to start" states

**Files**

- **Edit:** `apps/web/src/utils/running-job-label.util.ts`: add `jobWaitState(job)`.
- **Edit:** `apps/web/src/components/ConnectorInstanceLockAlert.component.tsx`
  - The title says "is waiting to start" when every listed job waits, with mixed wording when some run.
  - Each line reads "waiting to start (queued X ago)".
  - No stuck hint for a waiting job.
- **Edit:** `apps/web/src/components/BulkJobProgressBlock.component.tsx`: a `queued` reducer state and the "Queued" chip.
- **Edit:** `apps/web/src/views/JobDetail.view.tsx` and `apps/web/src/components/Job.component.tsx`: the wait-state line.
- **Edit tests:**
  - `apps/web/src/__tests__/running-job-label.util.test.ts`
  - `ConnectorInstanceLockAlert.test.tsx`
  - `BulkJobProgressBlock.test.tsx`
  - `JobDetailView.test.tsx`
- **Stories:** update the existing stories of the touched UI components, if any, with a waiting variant, for the Storybook sign-off.

**Steps**

1. **Write the tests:**
   - `jobWaitState` for each of its 4 outcomes.
   - The lock alert's waiting title, no stuck hint, and mixed title.
   - The block going from "Queued" to "Running".
   - The JobDetail line for each wait state.

   All of them render the pure `…UI` components. Run them and watch them fail.
2. **Implement.** Styling comes from the theme, not ad hoc `sx`. The tests go green.
3. Run lint and type-check, plus `npm run lint:web-bundle` (the bundle budget).

**Done when:** the web cases pass, the bundle stays within budget, and the copy matches the spec's wording.

**Risk:** the lock alert's copy is also checked by the permission-copy guards. The copy names no role.

---

## Slice 6 — Help content and developer docs

**Files**

- **Edit:** `packages/core/src/content/faq.util.ts:616`. The "Pending" line becomes: "Pending: waiting to start. A job waits when your organization already has one of the same kind running, or for a free worker."
- **Edit:** `packages/core/src/content/troubleshooting.util.ts`: a new entry, "My job says Pending and hasn't started", with its cause (another job of the same kind in the organization, or every worker busy) and its fix (it starts by itself; cancel it from the job page if it's no longer needed). Add `aliases` if findability misses.
- **Edit:** `apps/api/CLAUDE.md` → "Async Job State & Data Locking": the two classes, the cap keys, the cap check at activation, the rule that a waiting job keeps its locks, and the rule that a new `JobType` needs a `JOB_QUEUE_CLASS` entry. Update "When you add a new long-running job" step 1 too.
- **Edit:** `packages/devops-cli/COMMANDS.md`, the `jobs` section: redispatch routes by class, `jobs status` counts `pending` rows that include waiting jobs, and the `service scale` note still holds (both workers live in the API process).
- **Edit tests:** `packages/core/src/__tests__/content/help-findability.test.ts`, for the new symptom phrasing.

**Steps**

1. **Write the test:** "job pending not started" finds the new entry. Run it and watch it fail.
2. **Write the copy.** The test goes green.
3. Run lint and type-check, plus `npm run lint:release-notes`.

**Done when:** the findability case passes and the docs describe the shipped behavior.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core maps and fields, `waiting_reason` and index migration, release note | core, api unit and index cases; root type-check |
| 2 | `bulk-jobs` queue and worker, `queueFor` / `findQueuedJob`, bulk concurrency config (app-dev 1) | routing, lookup and drain cases |
| 3 | `activateWithinOrgCap`, worker deferral, cap config, prod pipeline cap 2 | activation, concurrency and two-worker integration cases |
| 4 | `queued` on the bulk tools, `waitingReason` in lock summaries, tool docs and prompt | tool cases and toolpack parity |
| 5 | Web wait states | web cases and bundle budget |
| 6 | FAQ, troubleshooting, `apps/api/CLAUDE.md`, `COMMANDS.md` | findability case and `lint:release-notes` |

## Cross-slice notes

- **Migration.** There is one migration (slice 1). Its number is assigned at implementation; it is expected to be `0174`, since #1469 needs none. Renumber the `.sql`, the journal and the snapshot together if `main` moves first.
- **Core rebuilds.** Slices 1 and 4 change core. Rebuild it before running api or web tests or a local smoke, because dev servers run a stale core dist.
- **Env vars.** Each new var lands with its reader in the same slice: in `environment.ts`, `.env.example` (`env-example-parity`) and `subprocessor-egress-parity` (`TUNING`). Otherwise those guards fail the slice.
- **Unused code.** Every export lands in the slice that first uses it (for example, `orgJobCap` in slice 3, not slice 2), so `lint:unused` stays clean at each boundary.
- **Doc sync.** Slice 4 handles the tool description, the mirror and the prompt. Slice 6 handles the FAQ, troubleshooting, `apps/api/CLAUDE.md` and `COMMANDS.md`. Nothing goes in the glossary ("Job Status" stays accurate) or the marketing site. No accessibility-report row changes, since this adds copy to existing alerts and chips.
- **Smoke prerequisites.** The smoke (`/smoke`) needs two orgs locally, or the e2e org plus a second org. On app-dev, it first confirms the live task definition (`deploy-dev.yml` says 512/4096, while an older memory note says 512 MB) and expects bulk turn-taking at concurrency 1.

## Next step

Implementation starts on this branch with slice 1, tests first and one commit per slice, once the plan is confirmed. After slice 6, `/maid` cleans up the branch, then `/code-review` and `/security-review` run (required: multi-tenancy).
