# Tier writes reach running API instances promptly — Plan

**This plan implements the tier freshness probe in TDD order: the `tiers` fingerprint first, then the service that clears the tier caches on a change, then the boot wiring and docs.**

Spec: `docs/TIER_CACHE_INVALIDATION.spec.md`. Discovery: `docs/TIER_CACHE_INVALIDATION.discovery.md`. Issue: #1252 (epic #1175). It builds on #1177's `EntitlementService.modelChoices`, already on `epic/ai-model-control`.

The work is 3 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1252-tier-cache-invalidation`**: one feature, one PR (#1258), per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR".

Run the tests from `apps/api` (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern tiers.repository
```

Each slice follows the same loop:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Move to the next slice.

**Sequencing rationale.**
- **Slice 1 (fingerprint)** is the leaf. It's the only part that needs a real database, and nothing calls it yet.
- **Slice 2 (service)** builds on it, with the repository mocked. It holds all the probe logic and is still unused at runtime.
- **Slice 3 (wiring)** turns it on in `index.ts`, adds the end-to-end `resolveTier` cases, and syncs the docs. Landing it unblocks #1179, which can then rely on a downgrade reaching every instance within about 5 s.

---

## Slice 1 — `TiersRepository.changeFingerprint`

A read-only, time-capped digest of every `tiers` row's `id:xmin`, deleted rows included.

**Files**

- Edit: `apps/api/src/db/repositories/tiers.repository.ts`. Add `changeFingerprint({ statementTimeoutMs }, client = db)`. It runs one transaction: `SET LOCAL statement_timeout` (as `portal-map-tile.service.ts:1455` does), `SET LOCAL transaction_read_only = on`, then the `md5(string_agg(...))` select with no `notDeleted()` filter.
- Edit: `apps/api/src/__tests__/__integration__/db/repositories/tiers.repository.integration.test.ts`. Add the cases below.
- New: `release-notes/unreleased/1252-plan-changes-take-effect.md`. It's `kind: update` with the spec's sentence. It lands here because this is the first commit touching `apps/api/src`, and `lint:release-notes` would fail the branch without it.

**Steps**

1. **Tests (spec cases 1–7).** These cover:
   - two reads with no write in between are equal;
   - a raw `display_name` UPDATE changes it;
   - an UPDATE stamping an `updated` older than the max changes it;
   - an INSERT changes it;
   - a soft delete changes it;
   - it's a 32-character hex digest;
   - a no-op UPDATE changes it.

   They use the file's existing `drizzle(connection, { schema })` client, passed as `client`. Run them; they fail.
2. **Implement** `changeFingerprint`. The tests go green.
3. Lint and type-check.

**Done when:** cases 1–7 pass in `npm run test:integration -- --testPathPattern tiers.repository`, and nothing outside the test calls the method.

**Risk:** every case writes real `tiers` rows. Use scratch slugs and soft-delete or remove them in `afterEach`, following the file's existing cleanup, so other suites' seeded tiers are untouched.

---

## Slice 2 — `TierFreshnessService`

The probe's state machine (baseline, change → clear, failure streak, skipping overlapping probes) and its `start`/`stop` timer. Nothing calls it at runtime yet.

**Files**

- New: `apps/api/src/services/tier-freshness.service.ts`. Add `TIER_FRESHNESS_INTERVAL_MS = 5_000` and `TIER_FRESHNESS_STATEMENT_TIMEOUT_MS = 2_000`, plus `probe`, `start`, `stop` and `resetForTests`. It reads through `DbService.repository.tiers.changeFingerprint` and uses `createLogger({ module: "tier-freshness" })`.
- New: `apps/api/src/__tests__/services/tier-freshness.service.test.ts`. It mocks `db.service.js` the same way `tier.service.test.ts` does, and spies on `TierService.invalidate` and `SiteConfigService.clearCache`.

**Steps**

1. **Tests (spec cases 8–16).** These cover:
   - the baseline probe clears nothing;
   - an unchanged fingerprint gives `false`;
   - a change clears both caches once;
   - `null` ↔ value counts as a change;
   - a throw gives `false`, keeps the baseline, and warns once over three failures;
   - recovery logs at info;
   - `statementTimeoutMs: 2000` is passed;
   - an overlapping probe is skipped (deferred promise);
   - fake timers: `start` probes at once and then each interval, a second `start` is a no-op, and `stop` halts it.

   Call `resetForTests()` and `stop()` in `afterEach`. Run them; they fail.
2. **Implement** the service. The tests go green.
3. Lint and type-check.

**Done when:** cases 8–16 pass. `tier.service.test.ts` and `site-config.service.test.ts` still pass unchanged.

**Risk:** the logger spy. If the module logger isn't easy to spy on, assert the warn count through `createLogger`'s mock, as other service tests do. Check one before writing case 12.

---

## Slice 3 — Boot wiring, end-to-end cache behaviour, docs

The probe starts with the API and stops on shutdown. The end-to-end `resolveTier` cases pin the user-visible effect.

**Files**

- Edit: `apps/api/src/index.ts`. Call `TierFreshnessService.start()` beside the stranded-job sweep, and `TierFreshnessService.stop()` before `gracefulShutdown(...)` (`index.ts:325`).
- Edit: `apps/api/src/__tests__/services/tier.service.test.ts`. Add cases 17–18.
- Edit: `packages/devops-cli/COMMANDS.md`. In the `tier` section, add the sentence from the spec about a write reaching every instance within about 5 s.

**Steps**

1. **Tests (spec cases 17–18).**
   - **Case 17:** a cached `resolveTier("acme")` is served again until `TierFreshnessService.probe()` sees a changed fingerprint (mocked); the next call re-reads `findBySlug` inside the TTL.
   - **Case 18:** an org moving from `standard` to `plus` resolves `plus` at once.

   Case 17 fails until slice 2's service is imported into the test. If it already passes, that's because slices 1–2 landed, and it pins behaviour rather than driving it. That's acceptable for an end-to-end pin.
2. **Wire** `index.ts` and update `COMMANDS.md`.
3. Lint, type-check, the full `apps/api` unit suite, and `npm run lint:release-notes`.

**Done when:** cases 17–18 pass, `index.ts` starts and stops the probe, and the smoke (to be written by `/smoke`) can be walked. The walk:
- restart the API;
- `tier update --allowed-models` shrinks a plan, and `modelChoices` reflects it within about 5 s;
- the same with a raw `psql` UPDATE;
- `GET /api/public/site-config` updates within about 5 s;
- with the DB paused, the API logs one warning.

**Risk:** `index.ts` has no boot harness, so the wiring is verified only by the smoke. Keep the change to the two lines.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `changeFingerprint` + release note | integration cases 1–7 |
| 2 | `TierFreshnessService` | unit cases 8–16 |
| 3 | boot wiring, end-to-end cases, `COMMANDS.md` | unit cases 17–18, full api unit suite, release-note lint, smoke |

## Cross-slice notes

- **No migration and no schema change.** `xmin` is a system column. `npm run db:generate` must report nothing.
- **Doc sync (in this PR):**
  - `packages/devops-cli/COMMANDS.md` (slice 3) is the only durable doc whose claim changes ("up to 60 s" becomes "about 5 s").
  - `docs/LOCAL_DEVELOPMENT.md` has no tier-cache note to change.
  - No Help, FAQ or glossary entry describes the 60 s window.

  Check `grep -rn "60 s\|60s\|CACHE_TTL" packages/core/src/content docs/*.md` once at slice 3 to confirm.
- **#1179 hook.** If #1179 adds a per-org `modelChoices` cache, it clears it inside `probe()`'s change branch. Note that on #1179 when this merges.
- **Test isolation.** `TierFreshnessService` holds static state. Every test file that imports it calls `resetForTests()` and `stop()`, or a leaked interval keeps Jest open.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch with slice 1, tests first, one commit per slice.
