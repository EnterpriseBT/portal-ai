# Tier writes reach running API instances promptly — Spec

This pins the tier freshness probe: a repository fingerprint of the `tiers` table, a service that clears the API's two tier caches when the fingerprint changes, and the boot timer that runs it every 5 s. Discovery: `docs/TIER_CACHE_INVALIDATION.discovery.md`. Issue: [#1252](https://github.com/EnterpriseBT/portal-ai/issues/1252) (epic #1175, ahead of #1179).

## Key decisions (flag for review)

1. **Pull, not push.** Each instance probes on its own timer. There's no Redis message, no `NOTIFY` trigger, and no CLI change (discovery Decision 1 C).
2. **The fingerprint is an `md5` over every row's `id:xmin`**, deleted rows included. It's clock-free and catches any writer: the CLI, `psql`, the seed (Decision 2 B).
3. **A boot-time `setInterval(...).unref()` every 5 s**, a constant, mirroring the stranded-job sweep. Never on a request path (Decision 3 A; open question 1).
4. **A change clears `TierService.invalidate()` and `SiteConfigService.clearCache()`**, and nothing else (Decision 4).
5. **Fail open to the existing 60 s TTL.** A failed probe clears nothing, warns once per failure streak, and logs recovery at info. `CACHE_TTL_MS` is unchanged.
6. **The probe query runs in its own read-only transaction with `SET LOCAL statement_timeout = '2000ms'`**, so a saturated pool skips a tick (open question 2).
7. **Every deployment shape gets it, with no switch**: ECS, Helm residency and local (open question 3).
8. **Code review additions.**
   - **Generation counters.** `TierService` and `SiteConfigService` each get one: `invalidate` / `clearCache` bump it, and a load that began before a clear isn't stored after it. Without this, a read racing a probe could re-cache the old row for a full TTL.
   - **A client-side deadline.** The probe bounds the whole read at 2.5 s, since `statement_timeout` doesn't cover the wait for a pool connection. A read still waiting keeps later ticks skipped.
   - **`stop()` returns a promise** that resolves after any probe in progress, and shutdown awaits it.

## Scope

### In scope
- `TiersRepository.changeFingerprint()`.
- `TierFreshnessService` (`probe`, `start`, `stop`, `resetForTests`).
- Boot wiring in `apps/api/src/index.ts`.
- `COMMANDS.md` wording for `tier` writes.
- A release note.

### Out of scope
- Push invalidation (Redis or `NOTIFY`).
- `StripeService.priceCache`.
- A per-org `modelChoices` cache (#1179 would hook into `probe`'s clear).
- Residency tier editing (#1249).
- Any CLI change.

## Surface

### `apps/api/src/db/repositories/tiers.repository.ts`

```ts
/**
 * A digest that changes whenever any `tiers` row is inserted, updated or
 * soft-deleted, by any writer (#1252). Built from each row's `xmin`, so it
 * doesn't depend on a writer's clock or on `updated` being set. Includes
 * deleted rows. `null` when the table is empty.
 */
async changeFingerprint(
  opts: { statementTimeoutMs: number },
  client: typeof db = db
): Promise<string | null>
```

SQL, inside `client.transaction`:

```sql
SET LOCAL statement_timeout = '<n>ms';  -- Math.trunc(n), as portal-map-tile.service.ts:1455 does
SET LOCAL transaction_read_only = on;
SELECT md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) AS fingerprint FROM tiers;
```

Returns the `fingerprint` column (`string | null`). Errors propagate.

### `apps/api/src/services/tier-freshness.service.ts` (new)

```ts
export const TIER_FRESHNESS_INTERVAL_MS = 5_000;
export const TIER_FRESHNESS_STATEMENT_TIMEOUT_MS = 2_000;

export class TierFreshnessService {
  /** Read the fingerprint; on a change since the last probe, clear the tier
   *  caches. Resolves `true` when it cleared, `false` otherwise (the
   *  baseline probe, no change, or a failure). Never throws. */
  static probe(): Promise<boolean>;

  /** One probe now, then every `intervalMs`; the timer is unref'd. Calling
   *  it twice doesn't start a second timer. */
  static start(intervalMs?: number): void;

  /** Clear the timer (shutdown and tests). */
  static stop(): void;

  /** Test seam: forget the baseline and the failure streak. */
  static resetForTests(): void;
}
```

`probe` behaviour:

| State | Fingerprint read | Result |
|---|---|---|
| no baseline yet | value `v` (incl. `null`) | baseline := `v`; clears both caches (dropping anything cached before a baseline existed, code review); returns `false`; no info log |
| baseline `b` | `v === b` | returns `false` |
| baseline `b` | `v !== b` | `TierService.invalidate()`, `SiteConfigService.clearCache()`, baseline := `v`, info log `{ msg: "Tier change detected; tier caches cleared" }`, returns `true` |
| any | throws | returns `false`, clears nothing, keeps the baseline. Warn `{ err }` "Tier freshness probe failed; caches fall back to their TTL" only on the first failure of a streak |
| failing streak | then succeeds | info "Tier freshness probe recovered", then the rows above apply |

A probe that is still running when the next tick fires is skipped (an in-flight flag), so ticks never pile up behind a slow pool.

Logger: `createLogger({ module: "tier-freshness" })`.

### `apps/api/src/index.ts`

`start()` calls `TierFreshnessService.start()` next to the stranded-job sweep. The shutdown handler calls `TierFreshnessService.stop()` before `gracefulShutdown(...)` (`index.ts:325`), so no probe starts while the pool closes. Scripts never call `start()`, so they don't probe.

### `packages/devops-cli/COMMANDS.md`

In the `tier` section, the sentence about when a write takes effect becomes: "A tier write reaches every running API instance within about 5 s (each instance checks the `tiers` table every 5 s, #1252); if that check fails, within the 60 s cache window."

### Release note

`release-notes/unreleased/1252-plan-changes-take-effect.md`:

```
---
kind: update
---
A change our team makes to your plan now takes effect within a few seconds.
```

## Migration

None. `xmin` is a Postgres system column, and no schema changes.

## Seed

None.

## TDD test plan

All tests run from `apps/api`: `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`.

### Repository — `src/__tests__/__integration__/db/repositories/tiers.repository.integration.test.ts` (extend)
1. Two reads with no write in between return the same fingerprint.
2. An UPDATE that leaves `updated` unchanged (a raw `set display_name`) changes it.
3. An UPDATE that stamps an `updated` *older* than the table's max (a clock running behind) changes it.
4. An INSERT changes it.
5. A soft delete (`deleted` set) changes it.
6. It returns a 32-character hex digest. (`null` for an empty table is Postgres's `string_agg` over no rows; emptying `tiers` here would fight the `organizations.tier` FK, so the `null` path is covered by unit case 11.)
7. A no-op UPDATE (a column set to its current value) also changes it: any row write counts, which over-clears harmlessly (see Risks).

### Service — `src/__tests__/services/tier-freshness.service.test.ts` (new; mocks `DbService.repository.tiers.changeFingerprint`, spies on `TierService.invalidate` and `SiteConfigService.clearCache`)
8. The first probe sets the baseline, clears nothing and returns `false`.
9. An unchanged fingerprint returns `false` and clears nothing.
10. A changed fingerprint clears both caches once and returns `true`; the next unchanged probe returns `false`.
11. `null` → value and value → `null` each count as changes.
12. A throwing read returns `false`, clears nothing and keeps the baseline. Three failures in a row warn once.
13. Recovery after a streak logs info once; a change detected on recovery clears.
14. Passes `statementTimeoutMs: 2000`.
15. An overlapping tick is skipped: with a deferred promise, the second probe doesn't call the repository.
16. `start()` with fake timers probes at once and then every interval. A second `start()` adds no timer, and `stop()` halts it.

### End to end — `src/__tests__/services/tier.service.test.ts` (extend)
17. A cached `resolveTier("acme")` policy is served again until `probe()` sees a change. After that, the next `resolveTier("acme")` reads the new row (`findBySlug` called again) inside the 60 s TTL.
18. An org that changes slug (`standard` → `plus`) resolves `plus`'s policy at once, with no probe needed (the self-serve path, pinned).

### Boot wiring
There's no boot test harness for `index.ts`, so the two added lines are covered by case 16 (`start`/`stop` behaviour) and the smoke walk (an API restart, then a `psql` write seen within ~5 s).

**Totals ≈ 18 cases** (7 integration, 11 unit).

## Acceptance criteria

- [ ] After `portalops tier update --env local --slug <s> --allowed-models …` shrinks a plan's list, the next `EntitlementService.modelChoices` on a running API uses the new list within about 5 s, not 60.
- [ ] The same holds for a write the app didn't make: a raw `UPDATE tiers …` in `psql`.
- [ ] A change to a public tier shows in `GET /api/public/site-config` within about 5 s.
- [ ] With the probe failing (e.g. the DB unreachable), the API logs one warning and the caches still expire at 60 s. Requests are unaffected.
- [ ] `resolveTier` and every AI call path issue no extra query. The probe is the only new query: one per instance per 5 s, read-only, capped at 2 s.
- [ ] Moving an org to another plan takes effect at once, as today.

## Risks & rollback

- **Pool pressure.** One extra short query per instance every 5 s, on the shared 10-connection pool. The 2 s statement timeout and the skip-if-in-flight flag bound it. Detected by the warn log. Rollback: remove the `start()` call; behaviour returns to the 60 s TTL.
- **False changes.** Anything that rewrites a `tiers` row version (a `VACUUM FULL` rewrite, the seed re-running) clears the caches once. The cost is one `findBySlug` per slug afterwards, which is harmless.
- **Missed changes.** None for row writes, because every insert and update creates a new row version. A DDL change to `tiers` doesn't change the data, so there's nothing to miss.
- **Fail mode.** Fail open to the 60 s window, which is today's behaviour, so a stale entitlement lasts at most a minute. This is the documented, bounded downgrade.

## Files touched

- Edit: `apps/api/src/db/repositories/tiers.repository.ts`, adding `changeFingerprint`.
- New: `apps/api/src/services/tier-freshness.service.ts`.
- Edit: `apps/api/src/index.ts`, adding start and stop.
- New: `apps/api/src/__tests__/services/tier-freshness.service.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/db/repositories/tiers.repository.integration.test.ts`.
- Edit: `apps/api/src/__tests__/services/tier.service.test.ts`.
- Edit: `packages/devops-cli/COMMANDS.md`.
- New: `release-notes/unreleased/1252-plan-changes-take-effect.md`.

## Next step

`docs/TIER_CACHE_INVALIDATION.plan.md` carves this into three TDD slices on this branch:
1. the repository fingerprint (cases 1–7, integration);
2. `TierFreshnessService` (cases 8–16) with the release note;
3. boot wiring, the `tier.service` end-to-end cases (17–18) and `COMMANDS.md`.
