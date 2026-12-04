# web-bundle — Smoke Suite

Manual smoke test for [#1131](https://github.com/EnterpriseBT/portal-ai/issues/1131). What shipped:
- a smaller first load: MapLibre and d3 load lazily, sign-in loads only its own SDK, and core declares `sideEffects`;
- a CI bundle budget;
- reload-on-new-build when a chunk is gone;
- a hosted deploy that keeps old chunks (manifest-based retention), caches assets for a year and invalidates only unhashed files;
- gzip in the residency web image.

**Branch under test:** `feat/1131-web-bundle` (PR [#1210](https://github.com/EnterpriseBT/portal-ai/pull/1210)).

**Two halves:**
- **§1–§5** run **before merge**, against your local stack and a local image build.
- **§6–§8** run **after merge** on app-dev, because the deploy changes only act once the merge's `deploy-dev` publishes with them. Prod repeats §6–§7 after its release.

Each section is independent after its preflight.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment (local, §1–§5)

- [ ] `git checkout feat/1131-web-bundle && git pull --ff-only`
- [ ] `npm install`. No migration. Rebuild the packages: `npm run build` (core's `sideEffects` and the lodash-es swap must reach web's build).
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`), and you can sign in.
- [ ] A production build of web: `npm run build --workspace @portalai/web` (for §1, §4 and §5).
- [ ] Docker reachable (`docker info`), for §5.

### Environment (app-dev, §6–§8)

- [ ] The PR is merged and its `deploy-dev` run is green, including `verify-login`. In the run's "Invalidate CloudFront cache" step, note the `Invalidating:` line.
- [ ] AWS credentials for the account (`aws sts get-caller-identity`).
- [ ] The app-dev bucket name: `aws cloudformation describe-stacks --stack-name portalai-dev-frontend --query "Stacks[0].Outputs[?ExportName=='dev-FrontendBucketName'].OutputValue" --output text`.

### Fixtures

- [ ] **Local:** the e2e org, with a portal you can prompt. The agent needs `ANTHROPIC_API_KEY` in `apps/api/.env`.
- [ ] **app-dev:** the QA org (`e2e:auth:app-dev`).

### Reset between runs

- [ ] §2 leaves a portal with a map and a chart; delete it or keep it. §4 edits a scratch copy of `dist`, never `apps/web/dist`. §6–§8 change nothing beyond what the deploy did.

---

## §1 — The first load (slices 1–4)

- [ ] **The budget passes.** `npm run lint:web-bundle` prints "within budget", and its total is under 450,000 B. Expected:
  - `index.js` ≈ 359,705 B and `index.css` ≈ 620 B (± the 5 KB tolerance);
  - no `maplibre.js` row;
  - `allowSignatures` in `apps/web/bundle-budget.json` is `[]`.
- [ ] **`apps/web/dist/index.html`** has one `<script type="module">` (`/assets/index-*.js`), one stylesheet, and no `modulepreload` at all (`grep -c modulepreload apps/web/dist/index.html` → `0`).
- [ ] **Cold load of the dashboard.** In the dev stack, sign in and load `/`. In DevTools → Network (JS), filter `maplibre`, then `d3`, then `oidc` / `OidcSession`. Expected: no request for any of them on a hosted (Auth0) session. `Auth0Session.provider` loads once. — manual (Vite dev serves modules unbundled; this checks the import graph, and §6 checks the built chunks on app-dev)
- [ ] **The guard fails on a regression.** Temporarily change `apps/web/src/main.tsx`'s MapWidget import back to `./modules/MapWidget` (the barrel), then rebuild web and run `npm run lint:web-bundle`. Expected:
  - exit 1, with a line naming `maplibre` in the initial load;
  - `bootstrap-imports.guard.test.ts` fails on the barrel import.
  - Revert the change. — backend

## §2 — Maps and charts still render (slice 2)

- [ ] **A chart.** In a portal, ask: "Make a bar chart of the number of records per entity in this station." Expected:
  - the chart block renders (a figure with a title and summary, and an iframe chart);
  - DevTools → Network shows the `D3Widget.component-*` chunk load only when the block first comes into view.
- [ ] **A map.** In a portal on a station with geometry or lat/lng data (the demo data's sites), ask: "Show these sites on a map." Expected:
  - the map renders with its basemap and points;
  - the `maplibre-*` chunk and `maplibre-gl-worker-*` load on first view;
  - no console error about the worker (`blocked module script` / MIME).
- [ ] **Offscreen and back.** Scroll the chart and map out of view and back. Expected: each shows its placeholder at the same height, then re-renders, with no layout jump.

## §3 — Sign-in (slice 3)

- [ ] **Hosted (Auth0).** Sign out, then sign in with Google in the dev stack. Expected:
  - you land on the dashboard;
  - a deep link (`/stations`) opened while signed out returns you there after sign-in.
- [ ] **Residency (OIDC).** Run the web image (§5) with `AUTH_PROVIDER=oidc` and a reachable issuer (the chart's bundled Keycloak on a kind cluster, or any OIDC test issuer). Expected:
  - sign-in redirects to the issuer and back;
  - Network shows `OidcSession.provider-*` and no `Auth0Session.provider-*`. — manual
- [ ] **Incomplete OIDC config fails closed.** Run the image with `AUTH_PROVIDER=oidc` and `OIDC_ISSUER` empty. Expected: the app shows no signed-in content and the console names "OIDC config incomplete". It never falls back to Auth0. — manual

## §4 — A tab on an old build (slice 5, as revised in code review)

- [ ] **Reload onto a newer build.** Copy `apps/web/dist` to a scratch directory and serve it with `npx vite preview --outDir <scratch> --port 4179`. Then:
  1. open `/login` in a tab;
  2. in the scratch copy, change `version.json`'s `version` to anything else, and delete the chunk of a route the tab hasn't loaded yet (e.g. `invitations.accept-*.js`);
  3. navigate to that route in the open tab.

  Expected: the page reloads once (navigation type `reload`). If the chunk is still missing after that, no further reload happens.
- [ ] **Route chunks vs. this PR's recovery.** With `version.json` unchanged, delete another unloaded route's chunk (e.g. `not-invited-*.js`) and navigate to it. Expected: TanStack Router reloads once on its own, as it did before this PR (sessionStorage holds `tanstack_router_reload:<error>`); there is no further reload. A failed **non-route** lazy chunk on the current build (the D3 or Map widget, a sign-in session provider) is left to its error boundary with no reload. That case can't be staged here without a signed-in session, so `chunk-reload.util.test.ts`'s "leaves a failed import on the current build alone" covers it.

## §5 — Residency web image (slice 7) — backend

- [ ] `docker build -f apps/web/Dockerfile -t portalai-web:smoke .` succeeds. Run it (`docker run -d --name web-smoke -e AUTH_PROVIDER=auth0 portalai-web:smoke`). Then, from inside it, request the entry chunk with and without `Accept-Encoding: gzip`, using `docker exec web-smoke node -e "…http.get…"`, as the slice 7 commit describes. Expected:
  - with gzip: `Content-Encoding: gzip`, the `.gz` file's size, `Cache-Control: public, max-age=31536000, immutable`, `Vary: Accept-Encoding`;
  - without it: no encoding, the raw size.
- [ ] Same check for `/` and `/stations/123` (`no-cache`, gzip), `/config.js` (`no-store`) and `/assets/nope-12345678.js` (404).
- [ ] `npm run lint:helm` passes.
- [ ] The Trivy gate on the merge's `deploy-dev` web-image build is green.

## §6 — Hosted caching on app-dev (slice 6) — backend

- [ ] **Asset headers.** `curl -sI https://app-dev.portalsai.io/assets/<the current index-*.js>`. Expected: `cache-control: public, max-age=31536000, immutable`.
- [ ] **Entry headers.** `curl -sI` on `https://app-dev.portalsai.io/`, `/index.html` and `/version.json`. Expected: `cache-control: no-cache` on each.
- [ ] **Invalidation.** The deploy log's `Invalidating:` line lists `/` and the files outside `assets/` (`/index.html`, `/version.json`, `/config.js`, the favicons, `/samples/*`, …), and no `/*` or `/assets/…` path.
- [ ] **A cold load fetches no lazy chunks.** In a fresh browser profile, sign in to app-dev as the QA user and open the dashboard. Expected: Network shows no `maplibre-*`, `D3Widget.component-*`, `d3` source or `OidcSession.provider-*` request.
- [ ] **The manifest is written.** `aws s3 ls s3://<dev bucket>/deploy-manifests/` lists a `<time>.json` for this deploy. `aws s3 cp s3://<dev bucket>/deploy-manifests/<it> -` holds `deployedAt` and the build's `assets/` keys only.

## §7 — Old chunks survive a deploy (slice 6) — backend

- [ ] **Before the next merge**, note one lazy chunk the current build references (e.g. `assets/help.index-*.js`, from `index.html`'s chunk graph or Network).
- [ ] **After the next merge deploys**, `aws s3 ls s3://<dev bucket>/assets/<that chunk>` still lists it, and the deploy log's `prune:` line reads `0 of N` (the manifests don't reach back 30 days yet).
- [ ] **A tab on the previous build.** Open app-dev and leave the tab open across the next deploy, without reloading. Then navigate to a route it hasn't loaded yet (Help, Settings). Expected: the route loads from the previous build's chunks, with no reload. The update banner may offer the new version. — manual (needs a deploy to happen while the tab is open)
- [ ] **Pruning after the window** (≥ 31 days after the first deploy with this change): a deploy's `prune:` line names chunks only builds older than the window referenced, and none the previous build used. — manual (calendar)

## §8 — Records (slice 7, docs)

- [ ] `apps/web/README.md`, the root `README.md` deploy steps, `docs/PROD_DEPLOY.runbook.md`'s troubleshooting rows and `deploy/helm/portalai/README.md` describe the shipped behaviour (manifest retention, invalidation of unhashed files, reload on a newer build, gzip).
- [ ] **Prod, after its release:** repeat §6–§7 on `app.portalsai.io`. — manual

---

## Sign-off

- [ ] §1–§5 verified before merge, against my own running stack and a local image
- [ ] §6–§8 verified on app-dev after merge
- [ ] <date + name> — confirmed

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / portal / chunk names / deploy run):
