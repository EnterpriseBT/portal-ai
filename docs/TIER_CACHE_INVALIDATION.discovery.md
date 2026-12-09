# Tier writes reach running API instances promptly — Discovery

**Issue:** [EnterpriseBT/portal-ai#1252](https://github.com/EnterpriseBT/portal-ai/issues/1252) · Feature · child work for epic #1175 (lands before #1179)

**Why this exists.** A plan change made with `portalops tier create | update | apply` reaches a running API only when that instance's in-process tier cache expires: up to 60 s per instance. The CLI writes the `tiers` table from its own process, so `TierService.invalidate()` can't reach the API. Toolpack entitlements have lived with this since #241. With AI model lists now a plan entitlement (#1177), and #1179 about to serve an org's saved model choice through them, a downgrade (dropping Opus from a deal's list) keeps serving the old list for up to a minute on each instance. This is the freshness mechanism that makes a tier write visible to every API instance within seconds, without a database round trip on the hot path, and that degrades to today's 60 s window when it fails.

## The current shape

### The API's tier caches

| Piece | Location | Note |
|---|---|---|
| Policy cache | `apps/api/src/services/tier.service.ts:35` | one static `Map<slug, {policy, expires}>`, per process |
| TTL | `tier.service.ts:26` `CACHE_TTL_MS = 60_000` | |
| Fill | `TierService.resolveTier` (`tier.service.ts:124–153`) | `tiers.findBySlug`, falls back to `standard`, stamps `expires` |
| Invalidate | `TierService.invalidate(slug?)` (`tier.service.ts:185`) | only tests call it today |
| Second cache | `SiteConfigService` (`apps/api/src/services/site-config.service.ts:37,45,110`), `clearCache()` at `:116` | 60 s snapshot of public tiers + prices; stale the same way |
| Not tier-keyed | `StripeService.priceCache` (`stripe.service.ts:25,40`) | keyed by price id; out of scope |

**Readers of `resolveTier`:**
- `EntitlementService.resolvePolicy` (`entitlement.service.ts:330–334`), which backs `modelChoices` (`:306`), `modelEntitled` (`:316`) and the pack/RBAC checks;
- the cost gate (`cost-gate.service.ts:161,244`) and the agent-turn ceiling (`agent-turn-ceiling.service.ts:47`);
- `tools.service.ts:563`, `toolpacks.router.ts:432`, `organization.router.ts:1304` and `station-context.tool.ts:52`.

`AiService.resolveModel` (`ai.service.ts:575`) is synchronous and takes the allowed list from its caller (`AiPlatformSelection`, `:138–149`). #1179 will build that from `modelChoices`, so model freshness is this cache's freshness.

**Billing reads rows directly** (`billing.service.ts:471–476, 520, 531, 766`). Because the cache is keyed by slug, not org, an org moved to another plan resolves that plan's policy immediately. That's the issue's self-serve path, already fresh, and nothing here changes it.

### Writers

- **The CLI.** `packages/devops-cli/src/commands/tier.ts` writes through `resolveEnvConnection`: `.env` locally, an SSM tunnel on AWS (`:335–356`).
  - Every UPDATE stamps `updated: Date.now()` from the operator's machine (`updateSetsFor` `:268–275`, `buildTierUpdateSets` `:581–598`, `setDescription` `:311–316`).
  - Inserts set only `created`, so `updated` stays NULL. The CLI never deletes a tier.
- **The API.** Its only tier write is the seed (`seed.service.ts:415`).
- **Anyone else.** An operator in `portalops db psql` writes too, and nothing in the app sees it.

### Redis and the CLI

- **The API side.** The API has one shared ioredis client (`apps/api/src/utils/redis.util.ts`) and two pub/sub users:
  - `JobEventsService` keeps a shared duplicate subscriber (`services/job-events.service.ts:32–49`);
  - the portal turn-cancel channel opens one per turn (`routes/portal-events.router.ts:86–111`).

  Both use error listeners and `withRedisTimeout` (`utils/redis-timeout.util.ts`, 1 s).
- **The CLI side.** No CLI command reaches Redis.
  - `jobs redispatch` says the API image is "the only thing that can reach the private Redis" (`packages/devops-cli/src/commands/jobs.ts:1–9`).
  - On AWS it publishes through an ECS one-off in the API task (`runApiTask`, `packages/cli-env/src/ecs-task.ts:183`), and locally through `runApiScript`.

### Deploy shapes

- **ECS:** one task by default (`infra/cloudformation/backend.yml:46–48`). Prod runs two (`.github/workflows/deploy-prod.yml:740`), and `portalops service` can scale either.
- **Helm:** `api.replicaCount: 1` by default but raisable (`deploy/helm/portalai/values.yaml:24`).
- **Redis** is present in every shape (BullMQ and readiness need it). There's no RDS Proxy, so a session-level `LISTEN` would be possible.

### Background timers to mirror

`apps/api/src/index.ts:275,308` already runs two fail-open `setInterval(...).unref()` loops at boot: the upload sweep and the stranded-job sweep (#391). The second is the closer model: deliberately in-process, with multi-instance safety coming from what it does, not from coordination.

## The design space

### Decision 1 — How an API instance learns a tier changed

- **A. Redis pub/sub from the CLI.** The CLI publishes `tiers:changed` after a write, and each API instance subscribes and clears its caches.
  - It's push, so instant, and the pattern exists.
  - But the CLI can't reach Redis on AWS: every tier write would also launch an ECS one-off. That adds tens of seconds and an infra dependency to a DB write.
  - It also misses any writer that isn't the CLI: `psql`, the seed, a future admin route.
- **B. Postgres `LISTEN/NOTIFY` via a trigger on `tiers`.** Any writer fires a `NOTIFY` in its own transaction, and each API instance holds a dedicated `LISTEN` connection.
  - Instant, and it covers every writer.
  - But it's a new pattern: a migration with a trigger function, a long-lived connection outside the 10-connection pool, and reconnect handling.
  - A notification sent while an instance's listener is reconnecting is lost, so B still needs a fallback.
- **C. A throttled change probe.** Each instance runs a background timer every few seconds that reads a cheap fingerprint of the `tiers` table. When the fingerprint changes, it clears the tier caches.
  - Covers every writer, needs no CLI change, Redis or migration, and never touches the hot path.
  - Its staleness is bounded by the interval rather than instant.
- **D. A shorter TTL** for model lists only. That's a `findBySlug` per slug per short window per instance: more queries than C for the same bound, and model lists only.

| | A pub/sub | B NOTIFY | C probe | D short TTL |
|---|---|---|---|---|
| Staleness after a write | ~instant (after an ECS task starts) | ~instant | ≤ interval (5 s) | ≤ TTL |
| Writers covered | CLI only | all | all | all |
| New infrastructure | ECS one-off per write | trigger + listener connection | one timer | none |
| Hot-path cost | none | none | none | more misses |
| When it fails | TTL | TTL (lost notifications) | TTL | — |
| Steady load | none | one idle connection per instance | one tiny query per instance per interval | a query per slug per window |

**Lean: C.** It meets the acceptance bar ("within a few seconds") for every writer, with the least new machinery and none in the CLI. One tiny query every 5 s per instance is negligible next to the stranded-job sweep. B is the upgrade if seconds ever become too slow. It reuses C's "clear on change" path, so C doesn't paint us into a corner.

### Decision 2 — What the fingerprint is

- **A. `max(greatest(created, coalesce(updated, 0)))`.** It reads the app's own stamps. But those stamps come from the operator's laptop clock: a laptop running behind writes an `updated` older than the current max, and the change goes unseen. A `psql` edit that doesn't stamp `updated` is invisible too.
- **B. A digest of each row's `xmin`.** `select md5(string_agg(id || ':' || xmin::text, ',' order by id)) from tiers`. Postgres gives every inserted or updated row version a new `xmin`, whoever wrote it and whatever their clock says. The table holds tens of rows, so the digest is microseconds. Freezing doesn't rewrite `xmin` in Postgres ≥ 9.4, so the digest doesn't flap.
- **C. A `tiers_version` counter row** bumped by a trigger. Exact, but it needs a migration and a trigger, which is the cost B in Decision 1 was rejected for.

**Lean: B.** It's clock-free and writer-agnostic with no schema change. It covers soft-deleted rows too (a soft delete is an update), which matters because `SiteConfigService` lists tiers.

### Decision 3 — Where the probe runs

- **A. A boot-time interval timer**, `setInterval(...).unref()` in `index.ts`, like the two sweeps. Never on a request path. The first tick sets the baseline.
- **B. Lazily in `resolveTier`.** When the last probe is older than the interval, kick one off without awaiting it. Idle instances never query, but the request that notices a change still serves stale data. It also puts timing logic on the hot path.

**Lean: A.** It matches the existing timers, keeps `resolveTier` unchanged, and makes the bound "interval + query time" for every caller. Scripts and one-offs don't start the API's `start()`, so they don't run it.

### Decision 4 — What a detected change clears

`TierService.invalidate()` (all slugs) and `SiteConfigService.clearCache()`. `StripeService.priceCache` is keyed by Stripe price id, which a tier write doesn't change in place. A new price id simply misses it.

**Lean: both tier caches, nothing else.**

## Tradeoff comparison

|  | D1: probe (C) | D2: `xmin` digest | D3: boot timer | D4: tier + site-config caches |
|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes |
| New dependency | none | none | none | none |
| Migration | no | no | no | no |

## Recommendation

1. Add `TierFreshnessService` (`apps/api/src/services/tier-freshness.service.ts`) with `probe(): Promise<boolean>`. It reads the `xmin` digest of `tiers` (all rows, deleted included). It sets the baseline on first run, and on any later change calls `TierService.invalidate()` and `SiteConfigService.clearCache()` and returns `true`.
2. Read the digest through a `tiers` repository method (`tiers.changeFingerprint()`) so the SQL lives in the repository layer.
3. Start it in `index.ts`'s `start()`: one probe at boot, then `setInterval(probe, TIER_FRESHNESS_INTERVAL_MS).unref()`, with `TIER_FRESHNESS_INTERVAL_MS = 5_000` a constant in the service.
4. A failed probe logs at warn once per failure streak (a recovery logs at info) and leaves the caches alone. `CACHE_TTL_MS` stays 60 s as the bound.
5. Leave the CLI unchanged. `COMMANDS.md`'s `tier` section says a write reaches every API instance within about 5 s.
6. Leave billing's direct row reads and the slug-keyed cache as they are. The self-serve plan change stays fresh, which a test pins.

## Open questions

1. **Interval length.** 5 s meets "within a few seconds" at one query per instance per tick. 1 s would cost 5× for little gain. **Lean: 5 s, as a constant** (no env var, so no Helm, CloudFormation or doc surface). Raise it to config only if an operator ever needs it.
2. **Probe through the request-cancellation pool?** The probe runs outside any request, so the admission rules (`DB_ADMISSION_MAX_WAIT_MS`) don't apply. Under a saturated pool it could wait. **Lean: give it a short statement timeout** (`SET LOCAL statement_timeout` in its own transaction, ~2 s) so a busy pool skips a tick rather than queueing behind requests.
3. **Should the residency (Helm) install get it?** It runs the same image, so it does automatically. Its tier writes come from the seed or `psql`, both of which C covers. **Lean: yes, no switch.**

## Enterprise-scale considerations

- **Concurrency & correctness.** Each instance probes and clears only its own caches, so there's nothing to coordinate. A tick that races a `resolveTier` fill at worst re-reads a row once. Clearing is idempotent. **Lean: no locking needed.**
- **Accuracy & auditability.** Writes are already audited by the CLI (`~/.portalai/audit.log`). The probe logs at info when it clears, which records when each instance picked up a change. **Lean: an info log on change, nothing durable.**
- **Failure modes.** The probe fails open to the existing 60 s TTL: a stale entitlement for at most a minute, the behaviour shipped today. It never fails to "never refresh", because the TTL is untouched. **Lean: fail open to the TTL.**
- **Scale & unbounded growth.** One query per instance per 5 s, over a table of tens of rows. It stays negligible at 100 instances (20 queries a second, each microseconds). **Lean: N/A beyond the statement timeout.**
- **Multi-tenancy.** Tiers are global, so one change clears every org's view of that slug, which is correct. There's no per-tenant state. **Lean: N/A, because tiers aren't tenant-scoped.**
- **Contract stability.** `probe()` is the single "tiers changed" path. A future push mechanism (Decision 1 B) calls the same clear. **Lean: keep the clear in one method.**
- **Data lifecycle.** **N/A, because nothing is stored.**

## What this doesn't decide

- **Push invalidation (`NOTIFY` or Redis).** Deferred until 5 s is shown to be too slow. It reuses `probe()`'s clear.
- **`StripeService.priceCache`.** Keyed by price id and unaffected by tier writes.
- **Residency tier editing (#1249).** This makes any write visible, but doesn't add a write path there.
- **Caching `modelChoices` per org.** It doesn't exist. #1179 decides whether to add one, and would hook it into the same clear.

## Next step

The spec (`docs/TIER_CACHE_INVALIDATION.spec.md`) pins the service and repository signatures, the digest SQL, the timer wiring and the log lines. The plan (`docs/TIER_CACHE_INVALIDATION.plan.md`) slices it into about three TDD commits:
1. the repository fingerprint, with an integration test showing that an update and an insert each change it;
2. `TierFreshnessService.probe()` with mocked caches, covering the baseline, change → clear, and failure → warn-once;
3. the boot wiring, `COMMANDS.md`, and an integration test that a CLI-style write is seen within one tick.
