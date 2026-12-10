# tier-cache-invalidation — Smoke Suite

Manual smoke test for [#1252](https://github.com/EnterpriseBT/portal-ai/issues/1252): a tier write from outside the API reaches every running instance's tier caches within about 5 s. **Branch under test:** `feat/1252-tier-cache-invalidation` (PR [#1258](https://github.com/EnterpriseBT/portal-ai/pull/1258)).

Plan data is read in the browser with an in-page `fetch` carrying the session's Auth0 token (the walk-probe pattern), against:
- `GET http://localhost:3001/api/organization/usage`, whose `payload.tier` is the org's resolved plan policy;
- `GET http://localhost:3001/api/public/site-config`, the public plans.

Each step names the value to read.

## Preflight

### Environment

- [ ] `git checkout feat/1252-tier-cache-invalidation && git pull --ff-only`
- [ ] `npm install`, then `npm run build --workspace=packages/core` and `npm run build --workspace=packages/devops-cli`. There's **no migration**.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). If it was already running, restart the API (or `touch apps/api/src/index.ts`) so `start()` runs the probe.
- [ ] The API log shows no `Tier freshness probe failed` line after boot. The baseline probe logs nothing.

### Fixtures

- [ ] Signed in at http://localhost:3000 as the e2e owner in the `e2e-fixture` org, which is on the `enterprise` tier (`select tier from organizations where name = 'e2e-fixture'`).
- [ ] `enterprise` is public: `select is_public from tiers where slug = 'enterprise'` → `t`.

### Reset between runs

- [ ] `npx portalops tier apply --env local --yes` converges `enterprise` back to the catalog (models list and display name).

## §1 — A `portalops` write reaches the running API within ~5 s (plan slices 2–3)

- [ ] Read `/api/organization/usage` and note `payload.tier.entitlements.allowedModels.agent`. With the catalog's enterprise list, it holds all three built-in ids. This read warms the 60 s cache.
- [ ] Within 10 s of that read, run `npx portalops tier update --env local --slug enterprise --allowed-models '{"agent":["claude-haiku-4-5-20251001"]}' --yes --json` → exit 0.
- [ ] Within about 5 s, the API log shows `Tier change detected; tier caches cleared` once.
- [ ] Read `/api/organization/usage` again, less than 60 s after the first read → `allowedModels.agent` is `["claude-haiku-4-5-20251001"]`. It changed inside the old cache window.
- [ ] Reset: `npx portalops tier apply --env local --yes`. After about 5 s, `allowedModels.agent` is back to the three ids.

## §2 — A write the app didn't make (`psql`) reaches it too

- [ ] `curl -s http://localhost:3001/api/public/site-config` and note the `enterprise` entry's `displayName`. This warms the site-config cache. Read it with `curl`, not the browser: the route sends `Cache-Control: public, max-age=60, s-maxage=300` (`public-site.router.ts:123`), so a browser or CDN re-serves its own copy for up to 60 s / 300 s. That HTTP layer is separate from the API's in-process cache, which is what this ticket clears.
- [ ] In `psql`: `update tiers set display_name = 'Enterprise smoke-1252' where slug = 'enterprise';` (this stamps no `updated`).
- [ ] Within about 5 s, the API log shows `Tier change detected; tier caches cleared`.
- [ ] `curl` it again, inside 60 s → the entry reads `Enterprise smoke-1252`.
- [ ] Reset: `npx portalops tier apply --env local --yes`. The name is back after about 5 s.

## §3 — A plan switch takes effect at once — backend

- [ ] `npx portalai org set-tier <e2e-fixture org id> plus --env local --yes` (the org must have no live Stripe subscription, or it refuses with exit 9). An immediate read of `/api/organization/usage` → `payload.tier.tier` is `plus`, with no probe log line needed. If confirmed, `packages/admin-cli/COMMANDS.md`'s "the app sees it within ≤60s (tier cache)" is wrong and gets corrected in this PR: the cache is keyed by tier slug, so a switch is immediate.
- [ ] Set it back to `enterprise` the same way; the next read shows `enterprise`.

## §4 — Error & edge cases

- [ ] **Probe failure falls back to the TTL — manual** (needs the Docker host). `docker pause` the local Postgres container for about 15 s:
  - the API log shows `Tier freshness probe failed; caches fall back to their TTL` **once**, not every 5 s;
  - `docker unpause` it, and within about 5 s the log shows `Tier freshness probe recovered` once.

  Requests that hit the DB fail while it's paused, which is expected for a paused database. Nothing about them is tier-specific.
- [ ] **No change, no clearing.** Leave the API idle for 30 s with no tier writes → no `Tier change detected` lines.
- [ ] **No hot-path query.** `resolveTier` and AI calls issue no new query. That's pinned by the unit tests (spec cases 8–18) and isn't observable from the stack, so there's no walk step for it.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org id, tier slug, API log lines with timestamps):
