# tier-cache-invalidation — Adversarial Review

Adversarial probes for [#1252](https://github.com/EnterpriseBT/portal-ai/issues/1252): each API instance checks a fingerprint of the `tiers` table every 5 s and clears its plan caches when it changes. **Branch under test:** `feat/1252-tier-cache-invalidation` (PR [#1258](https://github.com/EnterpriseBT/portal-ai/pull/1258)).

The change adds no route, input or per-org data, so most probes are database-side (`— backend`). Watch the API log (`module: "tier-freshness"`) and read plan data as in the smoke doc:
- `GET /api/organization/usage`, read in-page with the session token, gives `payload.tier`;
- `curl -s http://localhost:3001/api/public/site-config` gives the public plans.

## Preflight

### Environment
- [ ] `git checkout feat/1252-tier-cache-invalidation && git pull --ff-only`. Rebuild core and the CLIs, then restart `npm run dev`. There's no migration.
- [ ] `psql "$DATABASE_URL"` open, with the URL from `apps/api/.env`.

### Fixtures
- [ ] Signed in as the e2e owner in `e2e-fixture` (org `2bb6a4ed…`, `enterprise`, no Stripe subscription).

### Reset between runs
- [ ] `npx portalops tier apply --env local --yes`, and `npx portalai org set-tier <org> enterprise --env local --yes` if a probe moved the org.

## §1 — Boundary & limit inputs
- N/A — nothing here takes input. The one bounded value, the 2 s statement timeout, is a constant.

## §2 — Malformed & injection input
- N/A — the fingerprint is built from `id` (a uuid) and `xmin` (an integer), so a hostile `display_name` or slug can't shape it. The only raw SQL interpolates a constant (security review).

## §3 — Concurrency & races
- [ ] **A burst of writes.** In `psql`, run 10 updates in one go: `DO $$ BEGIN FOR i IN 1..10 LOOP UPDATE tiers SET display_name = 'Enterprise burst ' || i WHERE slug = 'enterprise'; PERFORM pg_sleep(0.1); END LOOP; END $$;`
  - **Safe:** at most two `Tier change detected` lines (the burst spans at most one tick boundary).
  - **Safe:** within ~5 s of the burst ending, site-config reads `Enterprise burst 10`, never a middle value, and stays there.
  - — backend
- [ ] **An uncommitted write.** `BEGIN; UPDATE tiers SET display_name = 'Enterprise uncommitted' WHERE slug = 'enterprise';` and hold it for 15 s.
  - **Safe:** no `Tier change detected`, and site-config still reads `Enterprise`, because the probe can't see uncommitted rows.
  - Then `COMMIT;` → detected within ~5 s, and the new name is served.
  - — backend
- [ ] **A rolled-back write.** The same, but `ROLLBACK;` → **Safe:** no `Tier change detected` at any point. — backend
- [ ] **Two instances** — manual. Start a second API on another port with the same database (e.g. `PORT=3011` from `apps/api`). One `tier update` →
  - **Safe:** each instance logs `Tier change detected` once within ~5 s;
  - **Safe:** each serves the new list.

## §4 — Auth & permission boundaries
- N/A — nothing a caller can reach. Probes run on a timer under the API's own database credentials.

## §5 — Multi-tenant isolation
- N/A — `tiers` is global platform config with no org column. A clear drops every org's cached plan, and each reloads its own on its next request.

## §6 — State & lifecycle abuse
- [ ] **A locked `tiers` table** (the probe stuck behind a lock). Run `BEGIN; LOCK TABLE tiers IN ACCESS EXCLUSIVE MODE;` and hold it for 20 s.
  - **Safe:** one `Tier freshness probe failed` warning, not one per tick.
  - **Safe:** a cached usage read is still answered, since a plan already in the cache needs no query.
  - Then `COMMIT;` → **Safe:** one `Tier freshness probe recovered` within ~5 s, and no stuck read afterwards (the next idle 30 s logs nothing).
  - — backend
- [ ] **Postgres restarts** — manual (Docker host). `docker restart` the local Postgres container.
  - **Safe:** one warning while it's down.
  - **Safe:** `recovered` once after it's up.
  - **Safe:** a later `tier update` is still detected within ~5 s, so the probe survived the dropped connections.
- [ ] **A plan deleted out from under an org.** `UPDATE tiers SET deleted = extract(epoch from now())*1000 WHERE slug = 'plus';` while the org is on `plus` (set-tier it there first).
  - **Safe:** within ~5 s usage falls back to `standard` (resolveTier's existing fallback), not a stale `plus` for 60 s.
  - Undo with `UPDATE tiers SET deleted = NULL WHERE slug = 'plus';` → `plus` again within ~5 s.
  - — backend
- [ ] **A rewrite of the whole table.** `VACUUM FULL tiers;`
  - **Safe:** at most one `Tier change detected` (a harmless clear, per the spec's Risks), with the plans served unchanged.
  - **Safe:** no warning.
  - — backend
- [ ] **No settings leak onto pooled connections.** After the probes above have run for a minute, make an ordinary write in the app: rename a tag, or star a station.
  - **Safe:** it succeeds. A failure like `cannot execute UPDATE in a read-only transaction` would mean the probe's read-only mode or timeout escaped its transaction.

## §7 — Misuse sequences
- [ ] **The seed re-run against a live API.** `npm run db:seed --workspace=apps/api`.
  - **Safe:** a clear only if the seed actually rewrote rows; the plans served still match the catalog; no warning.
  - — backend
- [ ] **Every tier deleted.** In a transaction, `UPDATE tiers SET deleted = …` on every row, then `COMMIT`.
  - **Safe:** detected; a usage read answers the existing `500 TIER_DEFAULT_MISSING` path, not a stale cached plan.
  - Restore with `UPDATE tiers SET deleted = NULL;` → plans back within ~5 s.
  - — backend

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org id, tier slug, API log lines with timestamps):
