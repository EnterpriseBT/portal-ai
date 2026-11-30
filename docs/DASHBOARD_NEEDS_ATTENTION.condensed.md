# Dashboard needs attention — Condensed design (#1083)

**Issue:** [EnterpriseBT/portal-ai#1083](https://github.com/EnterpriseBT/portal-ai/issues/1083) · Feature · **small / condensed** (discovery, spec, plan and smoke in one doc). Child of epic #1085, on `feat/1083-dashboard-needs-attention` off `epic/dashboard-redesign`.

**Why.** Failed imports and syncs, and jobs still running, show only on the Jobs page or the affected object's page. The dashboard's Needs attention section lists **the caller's own** such jobs, each naming what ran and where, and linking to the job. Scope was narrowed on 2026-11-30 from "mine plus jobs on my objects" to "mine". The broader scope needed a new cross-object read; this needs only two additive list options that already have precedents.

**Packages.** Web wires #1123's component. Core and API gain `mine` and `include=target` on the job list; both are additive, and both follow existing patterns.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Job list | `apps/api/src/routes/jobs.router.ts:108` | Filters by org, `status` (comma list), `type`, `search` and job visibility. Payloads are redacted to the creator (#692). No owner filter, no target names |
| List query | `packages/core/src/contracts/job.contract.ts:29` | `JobListRequestQuerySchema`: `sortBy`, `status`, `type` |
| `mine` precedent | `packages/core/src/contracts/portal.contract.ts:36` | `mine: z.literal("true")`, which the router turns into `createdBy = userId` (#1075) |
| What a job ran on | `packages/core/src/models/job.model.ts:884` | `jobs.lock_scopes`: `instance:<id>` (sync, import, clear) or `entity:<id>` (revalidation, geocode, transform). Others lock nothing. Metadata holds ids only |
| Live status | `apps/web/src/components/Job.component.tsx:60` | A row opens `sdk.jobs.stream(id)` only while its job is live, and overlays the streamed status |
| The UI (#1123) | `apps/web/src/components/NeedsAttention.component.tsx`, `AttentionJobRow.component.tsx` | `AttentionJob {id, type, status, where, updated}`; an "All clear" empty state; rows link to `/jobs/:id` |

## Decision: what counts, and how it stays live

- **Which jobs.** The caller's own jobs (`mine=true`), in two groups:
  - **Needs attention now:** `pending`, `active`, `stalled` or `awaiting_confirmation`, however old.
  - **Recent failures:** `failed` in the last **24 hours** (by `updated`).
  - Each group is its own read (newest 50 of each), so failures the web filters out never crowd a live job out of the fetch.
  - Newest first, at most **8** rows. Older ones are on the Jobs page, which the section's see-all links to.
- **Where it ran.** `GET /api/jobs?include=target` attaches `target: {kind: "connector_instance" | "entity", id, name} | null`. It is batch-loaded from each row's first lock scope, keeping only objects that are live, in the org, and readable by the caller (an org-scoped read under the type's `visibilityPredicate`). The row's title becomes "Connector sync on Sales CRM".
- **Hidden rows.** A row is hidden when it has lock scopes but `target` is null: its object was deleted or is no longer readable (PRD: nothing to act on). A job with no lock scopes, such as a file parse or a SQL query, shows its type alone.
- **Superseded failures.** A failure leaves once a later job of the same type on the same scopes **completed**. That is computed in the web from a third read, the caller's newest 50 `mine=true&status=completed` jobs (the list has no date filter). A job with no lock scopes is never superseded: another run of its type is other work. The rows wait for this read too, so a superseded failure never flashes in, and its failure shows the section's error with Retry. There's no per-user dismiss (PRD).
- **Live.**
  - `AttentionJobRow` gains its container. Like `Job.component`, it streams only while the job is live and overlays the streamed status.
  - Only the first **3** live rows stream: each is an EventSource, and over HTTP/1.1 a browser holds 6 connections per origin. The rest update on the next visit.
  - On `completed` or `cancelled`, the row tells the section, which drops it locally. No reload, no polling, no extra cache writes. On `failed`, the row stays, now shown as failed.
  - A job that fails or starts elsewhere appears on the next dashboard visit (`refetchOnMount: "always"`, as #1082 does).
- **Empty.** "All clear" (#1123's state), so the layout doesn't jump.

## Plan: 3 slices

1. **Core + API: `mine` and `include=target` on the job list.**
   - Files: `job.contract.ts` (`mine: z.literal("true").optional()`, `include`, and an optional `target` on the row schema); `jobs.router.ts` (the filter and include); a small `JobTargetService.attach(set, ctx, rows)` batch loader over new `findNamesByIds` finders on the connector-instance and entity repositories; `swagger.config.ts`.
   - Tests (`npm run test:integration -- --testPathPattern jobs.router`):
     - `mine` returns only the caller's jobs;
     - `target` is named for an instance job and an entity job;
     - `target` is null for a deleted object, for an object the caller can't read, and for another org's object behind a forged scope;
     - another creator's payload stays redacted.
   - Core: `npm run test:unit -- --testPathPattern job.contract`.
2. **Web: the `AttentionJobRow` container.**
   - Files: `AttentionJobRow.component.tsx` (the container: stream while live, overlay status, `onSettled`).
   - Tests (`npm run test:unit -- --testPathPattern AttentionJobRow`): it streams only when live; a completed stream calls `onSettled`; a failed one stays and shows "Failed"; axe.
3. **Web: the `NeedsAttention` container and the dashboard slot.**
   - Files: `NeedsAttention.component.tsx` (the two reads, window, cap, the hide and supersede rules, the dropped set); `jobs.api.ts`; `Dashboard.view.tsx` (`needsAttention` prop into the workbench's attention slot); `getting-started.util.ts` or `faq.util.ts` copy; the ACR note.
   - Tests (`NeedsAttention.test.tsx`, `DashboardView.test.tsx`), with the SDK mocked:
     - asks for `mine=true` with both status lists and `include=target`;
     - drops failures older than 24h, superseded failures, and rows whose target is gone;
     - caps at 8; "All clear"; a settled row leaves; axe.

## Smoke (manual, against your dev stack)

Sandbox can't sync, and local jobs finish too fast to watch, so steps 1–4 drive jobs by hand: insert a `jobs` row for the e2e user (`lock_scopes = ARRAY['instance:<sandbox id>']`), and finish one live the way the worker does (update the row, then publish `{jobId, status, …}` on Redis `job:events:<id>`).

1. As the e2e owner, insert an `active` `connector_sync` row on Sandbox. Expected: Needs attention lists "Sync on Sandbox" as Running, linking to its job page.
2. Set it `completed` and publish the event. Expected: its row leaves without a reload (no new `/api/jobs` request).
3. Insert a `failed` `connector_sync` row of yours with `updated = now`, then reload. Expected: a Failed row with its relative time ("just now"). Set its `updated` to 25h ago and reload: it's gone.
4. With a failure showing, insert a later `completed` sync on the same connector. Expected: on return to the dashboard (reload, and in-app navigation), the failure is gone (superseded).
5. Delete the connector a failed job ran on. Expected: that row disappears; the Jobs page still lists the job.
6. As the member, run a job of your own. Expected: the owner's section never shows the member's job, and the member's shows only theirs.
7. With nothing qualifying, the section reads "All clear" and keeps its place in the layout.
8. `GET /api/jobs?mine=true&include=target` as the member returns only their rows, each `target` named or null. Another creator's job never appears.

## Adversarial

Jobs are seeded as in Smoke. Tags: agent-walkable (default), `— backend` (API or DB, outside the browser). Categories §3 (concurrency) and §7 (misuse) are N/A: the section is read-only, and its one race (a stream event against a refetch) is A8.

- **§1 Boundary.** A1 `?mine=false`, `?mine=TRUE`, `?mine=` → `400 JOB_INVALID_QUERY`, never a widened list — backend. A2 `?include=target,bogus` and `?include=` → no 500; unknown values ignored, `target` only when asked — backend. A3 10 live jobs of yours → 8 rows, newest first, and only 3 open job streams.
- **§2 Malformed.** A4 lock scopes `instance:`, `bogus:x` and `instance:' OR 1=1 --` → `target` null, no 500, and the row is left out. A5 a connector named `<img src=x onerror=alert(1)>` → the row shows that text literally; nothing runs.
- **§4/§5 Auth & tenancy.** A6 the member's own job whose scope names the owner's private connector → `target` null, no name in the response, no row. A7 the member's job naming a connector in another org → `target` null, no row — backend.
- **§6 Lifecycle.** A8 a live row whose stream sends `failed` → the row stays, as Failed. A9 a failure with a completion of the same work created *before* it → not superseded, still shown. A10 a `stalled` job created 10 days ago → still shown. A11 an entity-scoped job whose entity is soft-deleted → no row.

## Out of scope

- Jobs other people ran on your objects (a cross-object read; dropped from scope 2026-11-30).
- Per-user dismiss, notifications, email, and retrying from the dashboard.
- An org-wide job event stream. New failures show on the next visit.
