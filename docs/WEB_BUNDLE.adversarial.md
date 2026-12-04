# web-bundle — Adversarial Review

Adversarial probes for [#1131](https://github.com/EnterpriseBT/portal-ai/issues/1131): the lazily loaded sign-in, widgets and routes; reload when a newer build is deployed; the bundle budget; and the hosted publisher (manifest-based prune, header passes, invalidation paths). **Branch under test:** `feat/1131-web-bundle` (PR [#1210](https://github.com/EnterpriseBT/portal-ai/pull/1210)).

The question each probe asks: **can this change lose a live chunk, show signed-in content without a session, loop or reload on the user, or let the bundle regress unnoticed?** "Safe" means:
- a chunk a live or recently live build uses is never deleted;
- no app content renders outside a session;
- at most one reload happens, and only onto a newer build;
- a regression fails CI by name.

## Preflight

### Environment
- [ ] `git checkout feat/1131-web-bundle && git pull --ff-only && npm install && npm run build`; `npm run dev` (web :3000, API :3001).
- [ ] Playwright MCP available, `e2e:auth` fresh.
- [ ] For the publisher probes: `node scripts/publish-web-assets.mjs --self-test` passes. They run its exported functions (`planPrune`, `publish` with a fake `exec`, `invalidationPaths`) from a scratch `node --input-type=module -e` script, so nothing touches AWS.

### Fixtures
- [ ] A portal in the e2e org that already shows a D3 chart and a map. The smoke walk left one on Playground; otherwise prompt "Draw a bar chart of these values, no data lookup needed: North 12, South 7, East 15, West 9."
- [ ] A scratch copy of `apps/web/dist` served by `npx vite preview --outDir <scratch> --port 4179`, for §2 and §5.

### Reset between runs
- [ ] Delete the scratch dist and stop the preview. Clear sessionStorage on :4179 (`tanstack_router_reload:*` keys suppress the router's own reload on a re-run).

## §1 — Boundary & limit inputs

- [ ] **Retention of 0 or less.** `publish({ …, retentionDays: 0 })` (then `-5`) against manifests for builds deployed 2 and 10 days ago, where the current build differs from both. Expected SAFE: the run is refused, or the previous build (deployed 2 days ago and live until now) keeps its chunks. A `retentionDays` that makes the previous build's chunks prunable the moment it's replaced is a finding. — backend
- [ ] **Non-numeric retention.** `--retention-days abc`, via `node scripts/publish-web-assets.mjs --bucket x --dist apps/web/dist --retention-days abc --dry-run` (no credentials needed until the listing; observe what the plan would do from `planPrune` with `NaN`). Expected SAFE: refused, or nothing pruned. — backend
- [ ] **More than 1,000 objects to prune.** Covered by the `batches` fixture (2,345 → 1,000/1,000/345). Confirm `delete-objects` gets one file per batch, and that the manifests' deletes join the same batches. — backend
- [ ] **A build that only shrinks.** Rebuild web after deleting a large eager import, then run `npm run lint:web-bundle`. Expected: it passes and prints the ratchet note with `--write-baseline` (not a failure). — backend

## §2 — Malformed input

- [ ] **A manifest without `keys`.** `planPrune` / `publish` (fake `exec`) where the build live when the window opened has a manifest `{"deployedAt": "…"}` with no `keys`, and its chunk `assets/live-AAAAAAAA.js` is in the listing. Expected SAFE: `assets/live-AAAAAAAA.js` is **not** pruned. An unreadable manifest must mean "keep", not "that build used nothing". — backend
- [ ] **A manifest that isn't JSON.** Same, with the manifest body `<html>`. Expected SAFE: the publish fails before any delete, or prunes nothing. A thrown `JSON.parse` after the uploads is acceptable (the deploy fails, nothing deleted), but say so. — backend
- [ ] **A stray object under `deploy-manifests/`** with a name that isn't `<ISO time>.json` (e.g. `deploy-manifests/notes.txt`). Expected SAFE: ignored, and never deleted as a superseded manifest. — backend
- [ ] **A public file whose name has a space** (`apps/web/public/User Guide.pdf`, then a rebuild): `node scripts/publish-web-assets.mjs --invalidation-paths --dist apps/web/dist`. Expected SAFE: the output keeps that path as one path, or the script refuses it, since the workflows word-split the output. Two broken paths (`/User`, `Guide.pdf`) mean the file is never invalidated, or the invalidation call fails. — backend
- [ ] **`version.json` that isn't a version.** On the :4179 preview, replace `version.json` with `<html>` (what a missing file returns under the SPA fallback), then delete an unloaded route chunk and navigate to it. Expected SAFE: no reload from `chunk-reload.util` (`fetchVersion` returns null). The router's own single reload (sessionStorage `tanstack_router_reload:*`) is the only one, and the page doesn't loop.

## §3 — Concurrency & races

- [ ] **A tab reads `version.json` mid-publish.** The publisher uploads `assets/` first, then every other file in one `cp`, so `version.json` can be new while `index.html` is still old for a moment. Simulate on :4179: change `version.json`, keep the old `index.html`, delete an unloaded lazy chunk, and navigate. Expected SAFE: one reload onto the old `index.html` (its chunks still exist), then no further reload: the reloaded page boots on the "new" version, which matches.
- [ ] **Re-running an older deploy** (a workflow re-run on an earlier commit) after a newer one. With `publish` and a fake `exec`, publish build A at t=0, build B at t=1 day, then build A again at t=2 days. Expected SAFE: B's chunks are kept, since B was deployed inside the window, and a tab on B keeps working. — backend

## §4 — Auth & permission boundaries

- [ ] **The sign-in chunk is blocked.** In the dev stack (signed in), have Playwright abort requests matching `**/Auth0Session.provider*` (`page.route(…, r => r.abort())`), then reload `/`. Expected SAFE: no signed-in content renders (no Dashboard, no sidebar, no API calls with a token), and there's no reload loop. A blank page or an error is acceptable here; signed-in content without the provider is a finding.
- [ ] **`AUTH_PROVIDER` near-misses** (`"OIDC"`, `" oidc"`, `""`) in a residency image with OIDC configured. Expected: anything but exactly `oidc` selects Auth0 (unchanged by this PR, `runtime-config.util.ts:71`). With no `VITE_AUTH0_*` baked in, sign-in fails; the app never renders signed-in content and never silently uses another tenant. Record the observed behaviour. — manual

## §5 — State & lifecycle abuse

- [ ] **A non-route lazy chunk fails on the current build.** With the e2e portal showing a chart, scroll it offscreen, have Playwright abort `**/D3Widget.component*`, then scroll it back. Expected SAFE: no page reload (`version.json` is unchanged), the rest of the portal (messages, the map, the composer) stays usable, and the failure is confined to the widget.
- [ ] **Recovery after the deploy that pruned a chunk.** On :4179: open `/login`, then change `version.json` and delete an unloaded lazy chunk. Navigate there, wait for the reload, then delete another chunk the reloaded page hasn't loaded and navigate there. Expected SAFE: one reload for the first miss, none for the second: the page now runs the "new" version, so `chunk-reload.util` stays quiet, and the router's key for that error is new, so at most the router reloads once more.
- [ ] **A manifest deleted by hand.** With `planPrune`: manifests for builds deployed 70, 40 and 10 days ago, where the 40-day one is deleted, and the 40-day build's chunk is in the listing. Expected SAFE: say what happens. The 70-day build becomes the "opening" build, so the 40-day build's chunk, unknown to every remaining manifest, is pruned even though that build was live until 10 days ago. If so, record it as a known operator hazard (never delete manifests by hand), or harden it. — backend

## §6 — Misuse sequences

- [ ] **A heavy import with no signature.** Temporarily import a large library into `apps/web/src/main.tsx` that no guard names (e.g. `import "highlight.js";`, the full build), rebuild, then run `npm run lint:web-bundle`. Expected SAFE: it fails on `index.js` growth past +5 KB, naming the chunk and the delta. Revert. — backend
- [ ] **A core module that patches a global.** Temporarily add `Array.prototype.portalLast = function () { return this[this.length - 1]; };` to a core module. Expected SAFE: `package-side-effects.test.ts` fails, naming the file and line. Revert. — backend
- [ ] **Raising the budget to pass CI.** Raise `apps/web/bundle-budget.json`'s `totalBrotli` by 100 KB. Expected: CI passes. This is by design, so the gate is review: confirm the PR diff shows the change plainly (the file is small JSON) and that `docs/CI.md` calls raising it "a reviewed decision". — backend
- [ ] **A lazy-only module imported from bootstrap.** Change `main.tsx` to import `./modules/D3Widget` (the barrel). Expected SAFE: `bootstrap-imports.guard.test.ts` fails, and `lint:web-bundle` fails on the d3 signature. Revert. — backend

## Multi-tenant isolation — N/A
The bundle, budget, manifests and caching are identical for every org, and nothing here reads or writes org data. The manifests list hashed asset names only (security review: no findings).

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| A1 §5 a widget chunk fails | One failed D3 or map widget chunk crashed the whole portal page into the 500 route view (no error boundary in the gates; new exposure in this PR) | med | fixed-in-PR: each gate wraps its lazy widget in `TileErrorBoundary` and shows "This chart/map couldn't load. Reload the page to try again." in its place. Load-failure tests for both gates, plus a troubleshooting entry |
| A2 §2 a manifest without `keys` | Read as "that build used nothing", so the build live when the window opened lost its chunks | med | fixed-in-PR: a manifest with no `keys` array, or one that isn't JSON, skips the prune (fail closed) without failing the publish; fixtures for both |
| A3 §1 retention ≤ 0 | `--retention-days 0`/`-5` pruned the build that was live until now | low | fixed-in-PR: `publish` refuses a retention that isn't a number ≥ 1, before any command; fixture for 0, -5 and NaN |
| A4 §2 a space in a public file name | The space-joined invalidation list split `/User Guide.pdf` into two broken paths | low | fixed-in-PR: each path is percent-encoded (`/User%20Guide.pdf`); fixture |
| A5 §5 a manifest deleted by hand | Its build's chunks became prunable while that build was recently live | low | waived: operator hazard, not reachable by the deploy itself. The prod runbook says never to delete `deploy-manifests/` by hand, and the publisher removes superseded manifests itself |

Walk notes: §1's non-numeric retention was safe (nothing pruned) and is now refused. A non-JSON manifest failed the publish after its uploads, and now skips the prune instead. Evidence: `packages/e2e/test-results/adversarial-walk-WEB_BUNDLE.md`.

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (chunk names / manifest keys / deploy run):
