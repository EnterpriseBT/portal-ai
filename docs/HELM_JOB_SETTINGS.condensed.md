# Helm job settings — Condensed design (#1508)

**Branch:** `chore/1508-helm-job-settings`

## Current shape

#1459 (PR #1479) added five job scheduling settings. Each is read in `apps/api/src/environment.ts` and checked by `assertJobSchedulingConfig`, which refuses to boot on anything but a whole number of at least 1:

| Setting | Default | What it does |
|---|---|---|
| `JOBS_BULK_WORKER_CONCURRENCY` | 2 | Bulk jobs (transform, geocode, bulk action) one API process runs at once, on their own worker. |
| `JOBS_PER_ORG_CAP_BULK` | 1 | Bulk jobs one organization may run at once, across every API process. |
| `JOBS_PER_ORG_CAP_QUERY` | 3 | Agent SQL queries one organization may run at once. An agent turn waits on its query, so the default is higher. |
| `JOBS_PER_ORG_CAP_PIPELINE` | 1 | Syncs, imports and system jobs one organization may run at once. The SaaS prod task sets 2. |
| `JOB_ORG_DEFER_MS` | 5000 | How often a job held back by its organization's cap is re-checked. |

The SaaS task sets them through CloudFormation (`JobsBulkWorkerConcurrency`, `JobsPerOrgCapPipeline`). The Helm chart has no value for any of them and the README doesn't mention them. A residency operator can set them only through `config`, if they know the names.

## Decision: first-class `jobs.*` values

The chart already gives first-class values to install-wide tuning the operator is likely to change (`ai.promptCaching`, `connectors.active`). Job limits are that kind of setting: an install with many organizations or large imports will size them. So:

```yaml
jobs:
  bulkWorkerConcurrency: null   # JOBS_BULK_WORKER_CONCURRENCY
  perOrgCap:
    bulk: null                  # JOBS_PER_ORG_CAP_BULK
    query: null                 # JOBS_PER_ORG_CAP_QUERY
    pipeline: null              # JOBS_PER_ORG_CAP_PIPELINE
  orgDeferMs: null              # JOB_ORG_DEFER_MS
```

- **Unset (`null`) renders nothing**, so the app's default applies, and a later default change reaches installs that never set it. This is the same as `ai.promptCaching`.
- **`values.schema.json`** allows `null` or an integer from 1 to 2147483647, so `helm install` refuses `0`, `-1`, `1.5`, `"2"` or a huge value before a pod starts. The floor is the boot guard's. The ceiling comes from code review: without it, rendering clamped a value past 2^63 to int64's maximum, and a huge `JOB_ORG_DEFER_MS` would hold back a job indefinitely.
- **A `config` key wins**, as it does for the AI keys, through the same `hasKey $.Values.config` rule in `_env.tpl`. An install already setting them in `config` keeps working.
- The five keys go into `configData`, so the migrate and upgrade hook jobs get the same values. They don't run workers, but it keeps a single source.

The README gets one row per value, in the Values reference. It also gets a *Job limits* note: the caps count across every API replica, because they're checked in the database. The worker concurrency is per replica, so a bulk import's memory scales with it times the replica count. A held-back job reads as "waiting to start" and keeps its data locked.

## Plan — 1 slice

1. `scripts/check-helm.mjs`, test first:
   - unset renders no `JOBS_*` / `JOB_ORG_DEFER_MS` key;
   - each value set renders its key;
   - a `config` key wins;
   - the schema refuses `0`, `1.5` and `"2"` on each value.

   Then `values.yaml`, `values.schema.json`, `_env.tpl` and the README.

No release note: no shipped source changes.

## Smoke (manual, against `helm template`)

- [ ] `helm template p deploy/helm/portalai <image args>` renders no job setting. — backend
- [ ] `--set jobs.perOrgCap.pipeline=2 --set jobs.bulkWorkerConcurrency=4` renders `JOBS_PER_ORG_CAP_PIPELINE: "2"` and `JOBS_BULK_WORKER_CONCURRENCY: "4"` in the ConfigMap and in the hook config. — backend
- [ ] `--set jobs.perOrgCap.query=0` fails schema validation and names the value. — backend
- [ ] `--set jobs.orgDeferMs=1000 --set config.JOB_ORG_DEFER_MS=2000` renders `JOB_ORG_DEFER_MS: "2000"`, once. — backend
- [ ] The README's Values reference lists all five values, and the *Job limits* note reads correctly. — manual

## Out of scope

- Changing a default, or what the caps do.
- A per-organization override of the caps.
