# Job settings ceiling at API boot — Condensed design (#1515)

**Issue:** [EnterpriseBT/portal-ai#1515](https://github.com/EnterpriseBT/portal-ai/issues/1515) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The API's boot guard for the five job scheduling settings (#1459) refuses anything below 1 or any fraction, but it has no upper bound: `2147483648`, `1e20` and `9007199254740993` all pass. The Helm chart has refused values above 2147483647 since #1508, so a value set through Helm `config`, a CloudFormation stack parameter or a hand-set env still gets in. This adds the same ceiling to the guard and to the two stack parameters. It touches `apps/api` and `infra/cloudformation`.

**What a huge value actually does** (survey; corrects the issue's guess). BullMQ 5.81 caps its worker's blocking wait at 10 s (`maximumBlockTimeout`), so a huge `JOB_ORG_DEFER_MS` doesn't reach Node's 32-bit timer and doesn't cause a tight loop. Instead, `holdBack` moves the job to the delayed set at `Date.now() + JOB_ORG_DEFER_MS`, so a job held back for its organization's cap **never runs again**: it sits delayed for millennia. A huge cap or concurrency means "no limit", which contradicts the chart's bound.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Boot guard | `apps/api/src/config/job-scheduling.config.ts:35` `assertJobSchedulingConfig` | `!Number.isInteger(value) \|\| value < 1` → throws `<NAME> must be a whole number of at least 1 (got …)` |
| Called at boot | `apps/api/src/index.ts:152` | before the workers start |
| Settings read | `apps/api/src/environment.ts:335-354` | `Number(process.env.… \|\| default)` |
| The delay | `apps/api/src/queues/jobs.worker.ts:250-251` | `moveToDelayed(Date.now() + JOB_ORG_DEFER_MS, token)` |
| Stack params | `infra/cloudformation/backend.yml:49-58` | `JobsBulkWorkerConcurrency`, `JobsPerOrgCapPipeline`: `MinValue: 1`, no `MaxValue` |
| Chart bound | `deploy/helm/portalai/values.schema.json` `$defs.jobSetting` | integer 1..2147483647 (#1508) |
| Tests | `apps/api/src/__tests__/config/job-scheduling.config.test.ts` | refuses 0, −1, 1.5, NaN; nothing large |

## Decision — the ceiling

- **2147483647 for all five** (chosen). It matches the chart exactly, so the two install paths agree, and it is the largest delay Node and BullMQ treat as a number of milliseconds without surprise (~24.8 days of defer).
- Per-setting ceilings (e.g. a defer of at most an hour): rejected. It would be a product judgement the chart doesn't make, and it would make the chart and the guard disagree again.

The message becomes `<NAME> must be a whole number from 1 to 2147483647 (got …)`, the chart's wording. The stack parameters gain `MaxValue: 2147483647`, so a bad stack update fails in CloudFormation before a task boots and refuses.

## Plan — 1 slice

**Files:** edit `apps/api/src/config/job-scheduling.config.ts` (the bound and message, one `JOB_SETTING_MAX` const); edit `infra/cloudformation/backend.yml` (`MaxValue` on both parameters); new `release-notes/unreleased/1515-job-settings-ceiling.md` (`kind: none`: operators only).

**Tests** (`cd apps/api && npm run test:unit -- --testPathPattern='config/job-scheduling'`), in `job-scheduling.config.test.ts`:
- each of the five refuses `2147483648` and `1e20`, the message naming the setting and `2147483647`. These fail on the old source on an assertion (`toThrow` with no throw).
- each accepts `2147483647`.

Then `npm run lint`, `npm run type-check` in `apps/api`, `npm run format:check`, `npm run lint:release-notes`, and `cfn-lint` / `validate-template` on `backend.yml` if available.

## Smoke (manual, against your dev stack)

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `0973cfe4`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_BULK_WORKER_CONCURRENCY above 2147483647 | caught |
| `apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_BULK above 2147483647 | caught |
| `apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_QUERY above 2147483647 | caught |
| `apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_PIPELINE above 2147483647 | caught |
| `apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOB_ORG_DEFER_MS above 2147483647 | caught |

16 other cases in these files passed on both sources.

`apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_BULK_WORKER_CONCURRENCY above 2147483647, on the old source:

```text
Error: expect(received).toThrow(expected)

Expected pattern: /JOBS_BULK_WORKER_CONCURRENCY must be a whole number from 1 to 2147483647 \(got 2147483648\)/

Received function did not throw
    at apps/api/src/__tests__/config/job-scheduling.config.test.ts:72:9
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_BULK above 2147483647, on the old source:

```text
Error: expect(received).toThrow(expected)

Expected pattern: /JOBS_PER_ORG_CAP_BULK must be a whole number from 1 to 2147483647 \(got 2147483648\)/

Received function did not throw
    at apps/api/src/__tests__/config/job-scheduling.config.test.ts:72:9
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_QUERY above 2147483647, on the old source:

```text
Error: expect(received).toThrow(expected)

Expected pattern: /JOBS_PER_ORG_CAP_QUERY must be a whole number from 1 to 2147483647 \(got 2147483648\)/

Received function did not throw
    at apps/api/src/__tests__/config/job-scheduling.config.test.ts:72:9
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOBS_PER_ORG_CAP_PIPELINE above 2147483647, on the old source:

```text
Error: expect(received).toThrow(expected)

Expected pattern: /JOBS_PER_ORG_CAP_PIPELINE must be a whole number from 1 to 2147483647 \(got 2147483648\)/

Received function did not throw
    at apps/api/src/__tests__/config/job-scheduling.config.test.ts:72:9
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/config/job-scheduling.config.test.ts` › assertJobSchedulingConfig (#1459) #1515: refuses a JOB_ORG_DEFER_MS above 2147483647, on the old source:

```text
Error: expect(received).toThrow(expected)

Expected pattern: /JOB_ORG_DEFER_MS must be a whole number from 1 to 2147483647 \(got 2147483648\)/

Received function did not throw
    at apps/api/src/__tests__/config/job-scheduling.config.test.ts:72:9
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

### Walkthrough

1. **Regression proof** — backend: review the section above.
2. Stop the API, run it once with `JOB_ORG_DEFER_MS=2147483648 npm run dev` — backend: it refuses to boot, logging `JOB_ORG_DEFER_MS must be a whole number from 1 to 2147483647 (got 2147483648)`.
3. Same with `JOBS_PER_ORG_CAP_QUERY=1e20` — backend: refused, naming `JOBS_PER_ORG_CAP_QUERY` and `got 100000000000000000000`.
4. Same with `JOB_ORG_DEFER_MS=2147483647` — backend: boots normally (`/api/health` answers).
5. Restore the env and restart; the API boots with the defaults.
6. `aws cloudformation validate-template` on `backend.yml` — backend: valid; the two parameters show `MaxValue` in the template. (A stack update with `JobsPerOrgCapPipeline=2147483648` fails its parameter check, not the deploy — manual, not run: it would need a change set against a real stack.)

## Out of scope

- Per-setting product ceilings (see Decision).
- Moving the guard into a shared schema for env parsing: no other setting has this gap today.
