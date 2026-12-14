# Content-Security-Policy on the web app — Plan

**This plan implements, test-first, the policy builder, its guard against the security review, the chart sandbox's move to a served document, the CSP report endpoint, and the three surfaces that send the policy (Vite, the image's nginx, CloudFront). The basemap `{url}` rule comes last.**

Spec: `docs/CONTENT_SECURITY_POLICY.spec.md`. Discovery: `docs/CONTENT_SECURITY_POLICY.discovery.md`. Issue: #1285. It builds on shipped #910 (basemap modes), #566/#607 (image runtime config), #268 (chart sandbox) and #916 (`publicRateLimit`).

There are eight slices. Each sits behind a green test suite and leaves the repo compilable, and each lands as **one commit on `feat/1285-content-security-policy` / PR #1303** (one feature, one PR, per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, never invoking jest directly:

```bash
cd apps/web && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
```

Each slice follows the same loop:

1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Move to the next slice.

Sequencing rationale — pure policy logic first, then the evidence that ties it to the review, then the changes that make a strict policy *possible* (the sandbox out of `srcdoc`, a place for reports to land), and only then the surfaces that switch it on, dev first so violations show while we build:

- **Slice 1:** the builder. Pure functions with no caller yet.
- **Slice 2:** the guard that ties builder hosts to the egress classification and §1, plus §1's new Uploads row. It needs only slice 1.
- **Slice 3:** the sandbox move. This prerequisite comes before any surface sends a policy, because a parent policy would otherwise break every chart. It is the first shipped-source change, so it carries the release note.
- **Slice 4:** the report endpoint. It comes before any surface names it in `report-uri`, so dev doesn't fill the console with 404s.
- **Slice 5:** Vite dev headers. This is the first surface that enforces, so every later walk runs under the policy.
- **Slice 6:** the image (nginx render plus Helm).
- **Slice 7:** CloudFront plus the deploy workflows.
- **Slice 8:** basemap `{url}` gating and the remaining docs.

There is no migration.

---

## Slice 1 — The policy builder

`csp-policy.mjs` with `buildCsp`, `cspInputFromEnv`, `uploadOriginFor` and the constants, plus the `print-csp.mjs` CLI. Nothing calls it yet.

**Files**

- New: `apps/web/scripts/csp-policy.mjs` + `csp-policy.d.mts`: the full spec surface ("`apps/web/scripts/csp-policy.mjs`").
- New: `apps/web/scripts/print-csp.mjs`: the JSON-printing CLI that exits 1 on `CspConfigError`.
- New: `apps/web/src/__tests__/csp-policy.test.ts`.

**Steps**

1. **Tests.** Write the spec's `csp-policy.test.ts` cases (≈ 24): defaults, report-only, identity (OIDC frames, Auth0 connect-only), the four `uploadOriginFor` branches plus the override, basemap none/custom/`BASEMAP_HOSTS`/throws, `CSP_GOOGLE` on/off/auto without leaking the value, dev hashes, the "never" assertions (no `*`, no `'unsafe-eval'`, no inline script, no bare scheme), dedupe and sort, and `CspConfigError`. Hold the `CHART_SANDBOX_CSP === SANDBOX_CSP` parity case for slice 3, where the served sandbox is introduced; here, assert the literal. Run them and watch them fail.
2. **Implement** the module, following `render-config.mjs`'s shape (plain ESM, a `.d.mts` for the jest import, and a CLI guard on `import.meta.url`). Run the tests green.
3. Lint and type-check.

**Done when:** the builder cases pass and nothing outside tests imports the module.

**Risk:** none. It's pure code. Check that the web jest config transforms `scripts/*.mjs` the way `render-config.test.ts` already does.

---

## Slice 2 — Egress / §1 guard + the Uploads row

This slice ties every host the builder can emit to the browser-egress classification, and the builder's inputs to §1's browser rows.

**Files**

- New: `apps/web/src/__tests__/browser-egress-hosts.ts`: holds `HOSTS` (moved out of `subprocessor-browser-egress.guard.test.ts`), with the CARTO tile hosts (`tiles.basemaps.cartocdn.com`, `tiles-{a..d}`) → `carto` and `docs.google.com` → `google` added.
- Edit: `apps/web/src/__tests__/subprocessor-browser-egress.guard.test.ts`: import `HOSTS`. Its stale-entry check must allow hosts that only the builder names, so it takes the union of the source scan and `buildCsp`'s hosts.
- New: `apps/web/src/__tests__/csp-browser-egress.guard.test.ts`.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1: add an **Uploads** browser row (presigned PUT to the upload bucket / `objectStorage.publicHost`, its control `UPLOAD_S3_*`, provider AWS S3 or the operator's store), and note that the web app's CSP is built from these rows.
- Edit: `packages/core/src/content/subprocessors.util.ts`, **only if** the Uploads row needs AWS S3 to gain `"browser"` in `reachedBy`. Check the entry first. If it does, the browser guard's two-way check needs the matching `HOSTS` key. Name a **pattern** for the bucket host in the guard, since the bucket name varies by env, rather than adding a wildcard to the policy.

**Steps**

1. **Tests.** Write the spec's `csp-browser-egress.guard.test.ts` cases (≈ 5): every builder-emittable host across the flag combinations is classified to a browser subprocessor, §1's `Vector` rows ↔ builder inputs both ways, and the moved `HOSTS` still satisfy the existing guard. Run them and watch them fail on the missing Uploads row and the CARTO tile / `docs.google.com` hosts.
2. **Implement** the module move, the new host entries and the §1 row. Run the tests green.
3. Lint and type-check.

**Done when:** both browser-egress guards pass and §1 has four browser rows.

**Risk:** the core `subprocessors.util.ts` change, if needed, is public (the marketing site's subprocessor list), so word it like the existing entries. Rebuild core before web's tests (`feedback_core_model_change_run_full_build`).

---

## Slice 3 — Chart sandbox as a served document

This slice moves the sandbox from `srcdoc` to `/assets/chart-sandbox-[hash].html`. Charts work exactly as before, with no policy anywhere yet.

**Files**

- Edit: `apps/web/vite.config.ts`: add the `chartSandbox()` plugin, which emits the asset at build, serves `/assets/chart-sandbox-dev.html` in dev, and provides `virtual:chart-sandbox-url`.
- New: `apps/web/src/virtual-chart-sandbox.d.ts`.
- Edit: `apps/web/src/modules/D3Widget/D3SandboxFrame.component.tsx` (`srcDoc` → `src`) and `utils/sandbox-srcdoc.util.ts` (drop the `SANDBOX_SRCDOC` export; keep `buildSandboxSrcdoc` and `SANDBOX_CSP`).
- Edit: the D3 widget tests, which assert `src`, `sandbox="allow-scripts"` and no `srcdoc`. Jest maps `virtual:chart-sandbox-url` to a stub in `moduleNameMapper`.
- Edit: `apps/web/src/__tests__/csp-policy.test.ts`: add the `CHART_SANDBOX_CSP === SANDBOX_CSP` parity case.
- New: `release-notes/unreleased/1285-content-security-policy.md`: `kind: update`, for example "The app now tells your browser exactly which services it may load content from, and the browser blocks anything else." This is the first shipped-source change, so `lint:release-notes` needs the file here.

**Steps**

1. **Tests.** Write the spec's sandbox cases: the frame uses `src` with the sandbox URL, the builder output is unchanged, and the policy parity holds. Run them and watch them fail.
2. **Implement** the plugin and the frame change. Run the tests green. Then `npm run build` in `apps/web` and confirm `dist/assets/chart-sandbox-*.html` exists and the bundle references it. Run `npm run lint:web-bundle`, since the D3 source has moved from the JS bundle into an HTML asset, which should *shrink* the bundle.
3. Lint and type-check.

**Done when:** the widget tests pass, the build emits the sandbox, and a chart renders in dev, checked by hand in a portal with a chart.

**Risk:** the postMessage bridge's origin checks. The frame stays opaque (`"null"`), so nothing should change, but confirm the bridge doesn't compare `event.source` against something `srcdoc`-specific. Also confirm the publish script uploads `assets/*.html` as immutable along with the other assets (`scripts/publish-web-assets.mjs`).

---

## Slice 4 — `POST /api/public/csp-report`

This slice gives reports a home before any policy names it.

**Files**

- New: `apps/api/src/routes/public-csp-report.router.ts`, with an `@openapi` block.
- Edit: `apps/api/src/app.ts`: mount it **before** `express.json()` and `jsonBodyOnly`, with a comment explaining why.
- Edit: `apps/api/src/environment.ts` (`PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN`, default 60) and `apps/api/src/constants/api-codes.constants.ts` (`CSP_REPORT_RATE_LIMITED`, `CSP_REPORT_INVALID`).
- Edit: whatever env-classification guard flags a new env var (`subprocessor-egress-parity.test.ts`): classify it as not egress.
- New: `apps/api/src/__tests__/public-csp-report.integration.test.ts`.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md` SaaS baseline: name the anonymous report endpoint and what it logs.

**Steps**

1. **Tests.** Write the spec's ≈ 8 API cases: both body types → 204 with log lines (capped at 20 entries), 413 over 8 KiB, 400 `CSP_REPORT_INVALID`, 429 over the limit, query and fragment stripped from logged URLs, no auth, and reachable despite `jsonBodyOnly`. Run them and watch them fail.
2. **Implement** the router and the mount. Run the tests green.
3. Lint and type-check.

**Done when:** the integration cases pass.

**Risk:** the rate-limit counter uses Redis. The integration suite already runs the SSO route's limiter, so follow that test's setup.

---

## Slice 5 — Vite dev server sends the policy

From here on dev enforces, so every later slice and walk runs under the policy.

**Files**

- Edit: `apps/web/vite.config.ts`: add the `cspDevHeaders()` plugin (a `transformIndexHtml` `post` hook to hash Vite's inline scripts, plus a middleware that sets the header on HTML documents only, with the sandbox path excluded so it gets only its own header). The input is assembled as in the spec's Vite section, and `CSP_MODE` comes from `apps/web/.env` for a report-only escape hatch.
- New: `apps/web/src/__tests__/csp-dev-headers.test.ts`: tests for the plugin's pure parts, exported from a small `apps/web/scripts/csp-dev.mjs`: the inline-script extractor/hasher and the "is this an HTML document request" predicate.
- Edit: `docs/LOCAL_DEVELOPMENT.md`: the dev policy, `CSP_MODE=report-only`, and where violations show.

**Steps**

1. **Tests.** Write cases for the hasher (each inline script, never `src` scripts) and the predicate (`/` and deep routes yes; `/assets/*`, `/@vite/*`, `/api/*` and the sandbox no). Run them and watch them fail.
2. **Implement** the plugin. Run the tests green. Then walk dev by hand: sign in, open a chart and a map, run a file upload (the S3 PUT) and open the Google Picker. Fix any violation either in the builder input (a missing host) or by recording it as a spec gap, never with a wildcard. If the React-refresh preamble can't be hashed cleanly, stop and raise it, since the spec rejects `'unsafe-inline'`.
3. Lint and type-check.

**Done when:** the dev walk shows no violations and the console shows a violation for a probe `<img src="https://example.org/x.png">`.

**Risk:** this is the spec's least certain mechanism (Key decision 3 / hand-off). Hold it to its own slice so a fallback decision is isolated.

---

## Slice 6 — Web image: nginx render + Helm

**Files**

- New: `apps/web/scripts/render-csp-headers.mjs` + `.d.mts`.
- Edit: `apps/web/scripts/40-render-config.sh` (render to `/var/cache/nginx/csp-headers.conf`), `apps/web/nginx.conf` (`include` in `location /`, plus the sandbox `location`), and `apps/web/Dockerfile` (copy both `.mjs` files to `/opt`).
- Edit: `deploy/helm/portalai/values.yaml` (`web.csp.mode`, `web.basemap.hosts`), `templates/_env.tpl` / `templates/web-deployment.yaml` (→ `CSP_MODE`, `BASEMAP_HOSTS`), and `README.md` (a CSP section covering what each value adds, the report endpoint, the `custom` basemap host list, and the report-only override).
- New: `apps/web/src/__tests__/render-csp-headers.test.ts`.

**Steps**

1. **Tests.** Write the spec's ≈ 5 render cases. Add a `csp-surfaces.guard.test.ts` case that `nginx.conf` includes the conf in `location /` and has the sandbox location. Run them and watch them fail.
2. **Implement** the changes. Run the tests green. Then build the image and run it three ways: `BASEMAP_MODE=default`, `custom` with a style URL, and `none`. Read `/var/cache/nginx/csp-headers.conf` back from each and `curl -I` both `/` and a sandbox asset. Also check that `custom` with no URL stops the container, and that every CI job running the bare image still starts. Docker here is DooD, so pass config by env, not by bind mount.
3. Lint and type-check. If Helm templates changed, run `helm template` with the README's examples.

**Done when:** the render cases pass and the three image runs serve the expected headers.

**Risk:** `add_header` inheritance. A location with its own `add_header` (`Cache-Control`) drops the server-level ones, so the include must sit in each location that needs it, which the guard pins.

---

## Slice 7 — CloudFront + deploy workflows

**Files**

- Edit: `infra/cloudformation/frontend.yml`: the `ContentSecurityPolicy` / `CspMode` / `ReportingEndpoints` parameters, the `!If` wiring in `FrontendResponseHeadersPolicy`, `ChartSandboxResponseHeadersPolicy`, and the `/assets/chart-sandbox-*` cache behavior.
- Edit: `.github/workflows/deploy-dev.yml` and `deploy-prod.yml`: run `print-csp.mjs` before "Deploy frontend stack" (dev `enforce`, prod `report-only`), then pass the parameters. The Auth0 domain secret must be in that step's env.
- Edit: `apps/web/src/__tests__/csp-surfaces.guard.test.ts`: add the CloudFormation and workflow cases.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: note in the SaaS baseline that prod starts report-only.

**Steps**

1. **Tests.** Write the spec's infra cases: the parameters are wired, the sandbox behavior's policy literal equals `CHART_SANDBOX_CSP; frame-ancestors 'self'`, and both workflows run `print-csp.mjs` before the stack deploy. Run them and watch them fail.
2. **Implement** the changes. Run the tests green. Validate the template (`npm run lint` covers cfn-lint if wired; otherwise run `aws cloudformation validate-template` against the file, which is read-only). Before relying on the custom-header path for report-only, confirm that CloudFront accepts `Content-Security-Policy-Report-Only` as a custom header name.
3. Lint and type-check.

**Done when:** the guard passes and the template validates. Live verification happens after merge, when app-dev deploys (smoke).

**Risk:** this can't be exercised before merge, since app-dev deploys from `main`. The smoke's app-dev section owns it, with the rollback set by `CspMode` alone.

---

## Slice 8 — Basemap `{url}` gating + remaining docs

**Files**

- Edit: `apps/web/src/modules/MapWidget/utils/map-config.util.ts`: in `default` mode, honour `{url}` only for a `DEFAULT_BASEMAP_ORIGINS` origin (a web-side copy), and fall back to CARTO otherwise.
- Edit: `apps/web/src/modules/MapWidget/__tests__/map-config.util.test.ts` (or wherever the existing `resolveBasemapStyle` cases live), plus a parity case: the web copy equals the builder's.
- Edit: `packages/core/src/contracts/map-spec.contract.ts`: the `MapBasemapSchema` JSDoc.
- Edit: the Helm README Egress paragraph, which becomes true for `default` too.
- Edit, if the walks found a user-visible symptom: `packages/core/src/content/troubleshooting.util.ts`.

**Steps**

1. **Tests.** Write the spec's map cases: a CARTO-origin `{url}` is honoured, a foreign one falls back by light/dark, `custom` and `none` are unchanged, and the parity holds. Run them and watch them fail.
2. **Implement** the change. Run the tests green.
3. Lint and type-check. Then run the root `npm run build`, because core's JSDoc changed.

**Done when:** the map cases pass and a spec naming a foreign basemap renders on CARTO in dev with no CSP violation.

**Risk:** none beyond the intended contract change.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | `csp-policy.mjs` builder + CLI | ≈ 24 unit cases |
| 2 | egress/§1 guard, shared `HOSTS`, §1 Uploads row | ≈ 5 guard cases + existing browser guard |
| 3 | sandbox served from `/assets/chart-sandbox-*.html`, release note | widget tests, build emits asset, bundle budget |
| 4 | `POST /api/public/csp-report` | ≈ 8 integration cases |
| 5 | Vite dev enforces | hasher/predicate cases, dev walk + probe |
| 6 | image nginx render + Helm knobs | ≈ 5 render cases, three image runs |
| 7 | CloudFront + workflows | infra guard cases, template validates |
| 8 | basemap `{url}` gating + docs | map cases, root build |

## Cross-slice notes

- **The sandbox header has to be excluded everywhere the app policy is set.** That means Vite (slice 5), nginx (slice 6) and CloudFront (slice 7). `csp-surfaces.guard.test.ts` grows a case each time a surface lands.
- **Host lists live in three places, each pinned by a test:**
  - the builder;
  - the browser-egress `HOSTS` (slice 2 guard);
  - the web-side basemap origins (slice 8 parity).
- **Doc-sync inventory** (root `CLAUDE.md` → "Keeping Documentation in Sync"):
  - §1 + the SaaS baseline (slices 2, 4, 7);
  - the Helm README (slices 6, 8);
  - `LOCAL_DEVELOPMENT.md` (slice 5);
  - the release note (slice 3);
  - troubleshooting, only if a walk shows a user-visible symptom.

  The ACR doesn't change, since no interactive pattern changes.
- **The smoke needs the deployed surfaces.** CloudFront only exists after merge, so the smoke doc splits into local/image steps (pre-merge) and app-dev/prod steps (post-deploy). Prod's report-only to enforce flip is a follow-up after one release of clean report logs. It goes in `project_next_prod_release_checklist` when this ships.

## Next step

Implementation begins on this branch with slice 1, tests first and one commit per slice.
