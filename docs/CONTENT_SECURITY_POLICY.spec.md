# Content-Security-Policy on the web app — Spec

**Issue:** [EnterpriseBT/portal-ai#1285](https://github.com/EnterpriseBT/portal-ai/issues/1285) · **Discovery:** `docs/CONTENT_SECURITY_POLICY.discovery.md`

This spec pins three things: one dependency-free policy builder, the three surfaces that send its output (Vite dev server, the web image's nginx, CloudFront), the chart sandbox's move to a served document, and a report endpoint on our own API. It also pins the basemap spec-URL rule that makes the code agree with the policy.

## Key decisions (flag for review)

1. **One builder, three senders (D1).** `apps/web/scripts/csp-policy.mjs` is plain ESM with no dependencies: `buildCsp(input)` and `cspInputFromEnv(env)`. Vite, the image's startup render and the SaaS deploy workflows call it. No surface hand-writes a policy, and every surface sends it as a response header, never as `<meta>`.
2. **The chart sandbox becomes a served document (D2).** `/assets/chart-sandbox-<hash>.html` carries its own header policy, which is today's `SANDBOX_CSP`. The app's `script-src` never carries `'unsafe-inline'` or `'unsafe-eval'`; `frame-src 'self'` admits the sandbox.
3. **Per-install inputs come from values the install already sets (D3).** These resolve the discovery's open questions and refine it in two places:
   - **Uploads:** the upload origin is derived from the existing `UPLOAD_S3_ENDPOINT` / `_BUCKET` / `_REGION` / `_FORCE_PATH_STYLE`, which Helm already puts in the shared ConfigMap the web container reads (`templates/_env.tpl:29-32`). It mirrors the AWS SDK's addressing in `apps/api/src/services/s3.service.ts:29-44`. There is **no new `UPLOAD_ORIGIN` key**; `UPLOAD_ORIGIN` exists only as an explicit override.
   - **Identity iframe:** oidc-client-ts defaults `silent_redirect_uri` to `redirect_uri`, so with no refresh token it renews in an iframe on the issuer. **`frame-src` therefore includes the OIDC issuer.** Auth0 SPA v2 with `useRefreshTokens` and no `useRefreshTokensFallback` opens no iframe, so the Auth0 tenant is in `connect-src` only.
   - **Basemap:** the `default` hosts are pinned from the live CARTO styles. They are `basemaps.cartocdn.com`, `tiles.basemaps.cartocdn.com` and `tiles-{a,b,c,d}.basemaps.cartocdn.com` (glyphs, sprite, tilejson, tiles), plus `tile.openstreetmap.org`.
4. **Rollout (D4).** A per-install `CSP_MODE` is `enforce` | `report-only`. Dev, app-dev and the image default to `enforce`; prod ships `report-only` for one release, then a one-line flip. Reports go to `POST /api/public/csp-report`, which is anonymous, rate-limited per IP, body-capped at 8 KiB, logged as one structured line and never persisted.
5. **Fail closed (enterprise lens).** The image's startup render exits non-zero on an input it can't turn into a policy, so the container never serves a permissive one. The only inputs that can trip it are `custom` basemap mode with no style URL and an unparseable origin.
6. **A map spec's basemap `{url}` under `default` (D5)** is honoured only when its origin is a `default` basemap origin; otherwise the map falls back to CARTO light/dark. That makes the Helm README's "applies to every map" true in every mode.

## Scope

### In scope

1. The policy builder, its types, and the CLI that prints the SaaS header values.
2. The Vite dev server sends the policy on HTML documents, with the hashes of Vite's own inline scripts.
3. The chart sandbox is served from a URL instead of `srcdoc`.
4. Web image: an nginx header include rendered at startup (CSP + COOP + `Reporting-Endpoints`); Helm `web.csp.mode` and `web.basemap.hosts`.
5. CloudFront: CSP parameters, a separate cache behavior for the sandbox, and both deploy workflows computing the values.
6. `POST /api/public/csp-report`.
7. Basemap `{url}` gating in `resolveBasemapStyle`.
8. A guard test tying builder hosts to the browser-egress classification and to §1, plus the docs.

### Out of scope

`apps/site`; HSTS, Referrer-Policy and Permissions-Policy; an emotion nonce, which would remove `'unsafe-inline'` from `style-src`; Auth0 Universal Login and Stripe Checkout pages; persisting or alerting on reports.

## Surface

### `apps/web/scripts/csp-policy.mjs` (new) + `csp-policy.d.mts`

```ts
export type CspMode = "enforce" | "report-only";
export interface CspInput {
  mode: CspMode;
  apiOrigin: string | null;          // null ⇒ same-origin (/api)
  identity: { origin: string; frames: boolean } | null; // frames: OIDC silent renew
  uploadOrigin: string | null;
  basemapOrigins: string[];          // [] for BASEMAP_MODE=none
  google: boolean;
  reportUri: string | null;          // absolute, or a same-origin path
  dev?: { inlineScriptHashes: string[]; hmrOrigins: string[] };
}
export interface CspHeaders {
  name: "Content-Security-Policy" | "Content-Security-Policy-Report-Only";
  value: string;
  reportingEndpoints: string | null; // `csp="<reportUri>"`, absolute when reportUri is absolute
}
export const DEFAULT_BASEMAP_ORIGINS: readonly string[];
export const GOOGLE_ORIGINS: { script: string[]; connect: string[]; frame: string[] };
export const CHART_SANDBOX_CSP: string;          // === SANDBOX_CSP (parity test)
export function uploadOriginFor(s3: { endpoint?: string; bucket?: string; region?: string; forcePathStyle?: boolean }): string | null;
export function buildCsp(input: CspInput): CspHeaders;
export function cspInputFromEnv(env: Record<string, string | undefined>): CspInput; // throws CspConfigError
export class CspConfigError extends Error {}
```

**Directives emitted by `buildCsp`.** They come in this order, origins are de-duplicated and sorted, and the output never contains `*` or a bare scheme other than those listed here:

| Directive | Sources |
|---|---|
| `default-src` | `'self'` |
| `script-src` | `'self'` + `GOOGLE_ORIGINS.script` if google + `dev.inlineScriptHashes` (`'sha256-…'`) |
| `style-src` | `'self' 'unsafe-inline'` |
| `img-src` | `'self' data: blob:` + `basemapOrigins` |
| `font-src` | `'self'` |
| `connect-src` | `'self'` + `apiOrigin` + `identity.origin` + `uploadOrigin` + `basemapOrigins` + `GOOGLE_ORIGINS.connect` if google + `dev.hmrOrigins` |
| `frame-src` | `'self'` + `identity.origin` if `identity.frames` + `GOOGLE_ORIGINS.frame` if google |
| `worker-src` | `'self' blob:` |
| `object-src`, `base-uri` | `'none'` |
| `form-action` | `'self'` |
| `frame-ancestors` | `'none'` |
| `report-uri` / `report-to` | `reportUri` / `csp`, only when `reportUri` is set |

The constants:

- `DEFAULT_BASEMAP_ORIGINS` = `https://basemaps.cartocdn.com`, `https://tiles.basemaps.cartocdn.com`, `https://tiles-{a,b,c,d}.basemaps.cartocdn.com` (four entries) and `https://tile.openstreetmap.org`.
- `GOOGLE_ORIGINS`:
  - script: `https://apis.google.com`, `https://accounts.google.com`
  - connect: `https://www.googleapis.com`
  - frame: `https://docs.google.com`

  The smoke's report-only Picker walk may add a named host; never a wildcard.

**`cspInputFromEnv` reads:**

| Key | Effect |
|---|---|
| `CSP_MODE` | default `enforce`; any other value throws |
| `API_ORIGIN` | origin of the value, else `null` |
| `AUTH_PROVIDER`, `OIDC_ISSUER`, `AUTH0_DOMAIN` | `oidc` ⇒ `{origin: origin(OIDC_ISSUER), frames: true}`. Otherwise, with `AUTH0_DOMAIN` set, `{origin: "https://"+domain, frames: false}`; else `null` |
| `UPLOAD_ORIGIN` | explicit override |
| `UPLOAD_S3_*` | `uploadOriginFor`. Endpoint set ⇒ the endpoint origin if path-style, else `<bucket>.<endpoint host>`. No endpoint ⇒ `https://<bucket>.s3.<region>.amazonaws.com` |
| `BASEMAP_MODE` | default `default` ⇒ `DEFAULT_BASEMAP_ORIGINS`; `none` ⇒ `[]` |
| `BASEMAP_MODE=custom` | `BASEMAP_HOSTS` (comma-separated origins); else the origins of `BASEMAP_STYLE_URL` + `BASEMAP_STYLE_URL_DARK`. No style URL throws |
| `CSP_GOOGLE` | `on` / `off` / `auto` (default). `auto` ⇒ `GOOGLE_OAUTH_CLIENT_ID` non-empty. Presence only; the value is never emitted |
| `CSP_REPORT_URI` | default `${apiOrigin ?? ""}/api/public/csp-report` |

### `apps/web/scripts/print-csp.mjs` (new)

`node apps/web/scripts/print-csp.mjs` prints `{"name","value","reportingEndpoints"}` JSON for `cspInputFromEnv(process.env)` and exits 1 on `CspConfigError`. The SaaS workflows call it.

### Chart sandbox (`apps/web/src/modules/D3Widget/…`)

- A Vite plugin `chartSandbox()` (in `apps/web/vite.config.ts`, beside `rawD3Umd`) emits `assets/chart-sandbox-[hash].html` with the body `buildSandboxSrcdoc(…)` produces today, meta CSP kept. It exposes the URL as `virtual:chart-sandbox-url` (a `.d.ts` declares it). In dev it serves the same document from memory at `/assets/chart-sandbox-dev.html`.
- `D3SandboxFrame.component.tsx:192-195`: `srcDoc={SANDBOX_SRCDOC}` → `src={CHART_SANDBOX_URL}`. `sandbox="allow-scripts"` and the postMessage bridge are unchanged (the origin was opaque `"null"` before and still is). `sandbox-srcdoc.util.ts` keeps `buildSandboxSrcdoc` (the plugin calls it) and drops the `SANDBOX_SRCDOC` export.
- Every surface serves that path with header `Content-Security-Policy: <CHART_SANDBOX_CSP>; frame-ancestors 'self'` and none of the app policy.

### Vite (`apps/web/vite.config.ts`)

A `cspDevHeaders()` plugin sets the app policy only on HTML document responses, through a `transformIndexHtml` `post` hook plus a middleware. The input is `cspInputFromEnv({...loadEnv(mode, "../api", "UPLOAD_S3_"), AUTH0_DOMAIN: VITE_AUTH0_DOMAIN, CSP_MODE, CSP_GOOGLE: "auto", GOOGLE_OAUTH_CLIENT_ID from ../api env})`, with `dev.inlineScriptHashes` set to the sha256 of each inline `<script>` in the transformed HTML (the React-refresh preamble) and `dev.hmrOrigins` = `ws://localhost:3000`. `server.headers` keeps COOP.

### Web image

- `apps/web/scripts/render-csp-headers.mjs` (new): `renderCspHeadersConf(env) → string`, nginx `add_header` lines for the CSP (name per mode), `Reporting-Endpoints` when set, and `Cross-Origin-Opener-Policy same-origin-allow-popups`, each `always`.
- `40-render-config.sh` also runs `node /opt/render-csp-headers.mjs > /var/cache/nginx/csp-headers.conf`. That path is owned by uid 101 and is not under the web root. `set -e` makes a throw stop the container.
- `nginx.conf`: `include /var/cache/nginx/csp-headers.conf;` in `location /`. A new `location ~ ^/assets/chart-sandbox-[^/]+\.html$` sends the sandbox header with immutable caching. The Dockerfile copies the two new `.mjs` files to `/opt`.
- Helm: `web.csp.mode` (default `enforce`) → `CSP_MODE`; `web.basemap.hosts` (list, default `[]`) → `BASEMAP_HOSTS`. Both go through `_env.tpl` / `web-deployment.yaml`.

### CloudFront (`infra/cloudformation/frontend.yml`)

- New parameters: `ContentSecurityPolicy` (String, required), `CspMode` (`enforce` | `report-only`, default `enforce`) and `ReportingEndpoints` (String, default `""`).
- `FrontendResponseHeadersPolicy`:
  - enforce: `SecurityHeadersConfig.ContentSecurityPolicy {ContentSecurityPolicy, Override: true}`;
  - report-only: a `CustomHeadersConfig` item `Content-Security-Policy-Report-Only` instead (`!If` + `AWS::NoValue`);
  - `Reporting-Endpoints` as a custom header when set.
- New `ChartSandboxResponseHeadersPolicy` (literal `CHART_SANDBOX_CSP; frame-ancestors 'self'`, plus nosniff). A `CacheBehaviors` entry `PathPattern: /assets/chart-sandbox-*` uses it.
- `deploy-dev.yml` / `deploy-prod.yml`, "Deploy frontend stack": run `print-csp.mjs` with
  - `CSP_MODE` (dev `enforce`, prod `report-only`)
  - `API_ORIGIN` (the env's API URL)
  - `AUTH0_DOMAIN` (the `*_VITE_AUTH0_DOMAIN` secret)
  - `UPLOAD_S3_BUCKET=portalai-<env>-uploads`, `UPLOAD_S3_REGION=$AWS_REGION`
  - `CSP_GOOGLE=on`

  Then pass the three parameters.

### API: `POST /api/public/csp-report` (`apps/api/src/routes/public-csp-report.router.ts`, new)

- **Mounting.** It is mounted in `app.ts` **before** `express.json()`/`jsonBodyOnly` (`app.ts:79-107`). Browsers send `application/csp-report` and `application/reports+json`, which `jsonBodyOnly` would 415, so the route parses its own body: `express.json({ type: ["application/csp-report", "application/reports+json", "application/json"], limit: "8kb" })`.
- **Rate limit.** `publicRateLimit(environment.PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN /* default 60 */, ApiCode.CSP_REPORT_RATE_LIMITED, "csp-report")`.
- **Logging.** It accepts both shapes (`{"csp-report": {...}}` and a `[{type:"csp-violation", body}]` array) and logs at most 20 entries per request via `createLogger({module: "csp-report"})` at `warn`. Each entry logs `{documentUri, blockedUri, effectiveDirective, disposition, sourceFile, lineNumber}`, with each string truncated to 512 characters and URLs reduced to origin + path (no query or fragment, which could carry tokens).
- **Responses.** It always answers `204`. A body over 8 KiB gets `413`, and an unparseable body `400 CSP_REPORT_INVALID`.
- **Other.** New `ApiCode`s: `CSP_REPORT_RATE_LIMITED` and `CSP_REPORT_INVALID`. It carries an `@openapi` block, no auth and no CORS needs (browsers send reports no-cors).

### Basemap (`apps/web/src/modules/MapWidget/utils/map-config.util.ts:778-795`)

In `default` mode, `typeof basemap === "object"` returns `basemap.url` only if `new URL(basemap.url).origin` is in `DEFAULT_BASEMAP_ORIGINS` (a web-side copy held equal by a parity test). Otherwise it returns `CARTO_LIGHT`/`CARTO_DARK` by `mode`. `MapBasemapSchema`'s JSDoc (`map-spec.contract.ts:20`) records the rule.

## Migration / Seed

None: no schema change.

## TDD test plan

All tests run through the package scripts (`npm run test:unit` in `apps/web`, and `npm run test:unit` / `npm run test:integration` in `apps/api`), never raw jest.

### `apps/web/src/__tests__/csp-policy.test.ts` (new): ≈ 24 cases

- **Defaults.** An empty env yields enforce, the `default` basemap origins, no Google, a same-origin `report-uri`, and `frame-ancestors 'none'`.
- **Report-only.** `report-only` changes only the header name.
- **Identity.** `oidc` puts the issuer origin in connect and frame; Auth0 puts the tenant in connect only.
- **Uploads.** One case per `uploadOriginFor` branch: AWS virtual-host, path-style endpoint, virtual endpoint, and none. The `UPLOAD_ORIGIN` override wins.
- **Basemap.** `none` gives no basemap origin. `custom` uses the style URL origins, `BASEMAP_HOSTS` wins, and `custom` without a style URL throws.
- **Google.** `CSP_GOOGLE` on/off/auto, and the auto value never appears in the output.
- **Dev.** The dev hashes appear only in `script-src`.
- **Never in the output.** No `*`, no `'unsafe-inline'` in `script-src`, no `'unsafe-eval'` anywhere, no `https:`/`http:` bare scheme. Origins are de-duplicated and sorted.
- **Errors.** An invalid `CSP_MODE` or origin throws `CspConfigError`.
- **Parity.** `CHART_SANDBOX_CSP === SANDBOX_CSP`.

### `apps/web/src/__tests__/render-csp-headers.test.ts` (new): ≈ 5 cases

Lines are `always`; the header name follows the mode; COOP is present; `Reporting-Endpoints` is present when set; a throw propagates.

### `apps/web/src/__tests__/csp-browser-egress.guard.test.ts` (new): ≈ 5 cases

- Every host `buildCsp` can emit across all flag combinations is a key in the browser-egress guard's `HOSTS` (exported from that test's module to a shared `browser-egress-hosts.ts`) and maps to a subprocessor whose `reachedBy` includes `"browser"`.
- Each §1 browser row of `DEPLOYMENT_SECURITY_REVIEW.md` names a builder input, and each builder input has a row. The table is parsed by its `Vector` column: Map basemap tiles, Sign-in, Google Picker, **Uploads**.

### Sandbox + map: ≈ 6 cases

- `D3SandboxFrame` tests: the frame has `src` equal to the sandbox URL, `sandbox="allow-scripts"`, and no `srcdoc`.
- `sandbox-srcdoc.util.test.ts`: the builder output is unchanged.
- `map-config.util.test.ts`: a default-mode `{url}` on a CARTO origin is honoured, a foreign origin falls back to CARTO light/dark, and `custom`/`none` are unchanged. The `DEFAULT_BASEMAP_ORIGINS` web copy equals the builder's.

### API: `apps/api/src/__tests__/public-csp-report.integration.test.ts` (new): ≈ 8 cases

- Responses: `application/csp-report` → 204 + one log line; `application/reports+json` array → 204 + N lines (capped at 20); 9 KiB → 413; malformed → 400 `CSP_REPORT_INVALID`; over the per-IP limit → 429 `CSP_REPORT_RATE_LIMITED`.
- What's logged: query and fragment are stripped from logged URLs; no auth is needed.
- Mounting: the route is reachable even though `jsonBodyOnly` 415s other non-JSON bodies.

### Infra/docs pins: ≈ 3 cases

- `apps/web/src/__tests__/csp-surfaces.guard.test.ts`: `frontend.yml` has `ContentSecurityPolicy` wired into `FrontendResponseHeadersPolicy` and a sandbox behavior whose policy literal equals `CHART_SANDBOX_CSP; frame-ancestors 'self'`.
- Both deploy workflows run `print-csp.mjs` before the frontend stack deploy.
- `nginx.conf` includes `csp-headers.conf` in `location /`.

**Totals ≈ 51 cases.**

## Acceptance criteria

- [ ] With enforce on, every page works in light and dark with no CSP violation in the console. This covers sign-in, session renewal after expiry (Auth0 and residency OIDC), connectors (file upload, including the S3 PUT, and the Google Picker), portals with charts and with maps (`default`, `custom` and `none`), and billing redirects.
- [ ] A deliberate probe (an injected `<img>`, `<script>`, font and `<iframe>` from an unlisted host) is blocked, with a violation in the console and a report line in the API log.
- [ ] A residency install with `BASEMAP_MODE=custom` has exactly its style/tile origins in the policy; with `none` it has no basemap origin. Checked on the rendered `csp-headers.conf`.
- [ ] Prod sends `Content-Security-Policy-Report-Only`; dev and app-dev send `Content-Security-Policy`.
- [ ] A chart renders, and `/assets/chart-sandbox-*.html` carries the sandbox policy, not the app's.
- [ ] A map spec naming a foreign basemap URL renders on CARTO under `default`.
- [ ] §1's browser rows (now including Uploads) match the builder, and the Helm README documents `web.csp.mode` and `web.basemap.hosts`.

## Risks & rollback

- **An unseen vector breaks a feature under enforce (fail closed).** Dev and app-dev enforce from the first commit, so walks surface it, and prod is report-only for a release. Detection is the console plus `csp-report` log lines. Rollback is setting `CspMode=report-only` (CloudFront) or `web.csp.mode=report-only` (Helm), with no rebuild.
- **The sandbox move breaks charts.** This is covered by the D3 widget tests and the smoke. Rollback is reverting the slice, which returns to srcdoc, and the parent policy would then need `'unsafe-eval'`, so revert both together.
- **An image refuses to start on a bad basemap config.** This is intended: the startup error names the key.
- **Report flood.** The per-IP limiter fails open on a Redis outage (`public-rate-limit.middleware.ts`), and the 8 KiB cap plus the 20-entry cap bound each request.

## Files touched

- **New:** `apps/web/scripts/{csp-policy.mjs,csp-policy.d.mts,print-csp.mjs,render-csp-headers.mjs,render-csp-headers.d.mts}`, `apps/web/src/virtual-chart-sandbox.d.ts`, `apps/api/src/routes/public-csp-report.router.ts`, and the tests above.
- **Edit (web):** `apps/web/vite.config.ts`, `apps/web/nginx.conf`, `apps/web/Dockerfile`, `apps/web/scripts/40-render-config.sh`, `D3SandboxFrame.component.tsx`, `sandbox-srcdoc.util.ts`, `map-config.util.ts`, `subprocessor-browser-egress.guard.test.ts` (hosts → shared module).
- **Edit (infra):** `infra/cloudformation/frontend.yml`, `.github/workflows/deploy-dev.yml`, `.github/workflows/deploy-prod.yml`, `deploy/helm/portalai/{values.yaml,templates/_env.tpl,templates/web-deployment.yaml,README.md}`.
- **Edit (API/core):** `apps/api/src/app.ts`, `apps/api/src/environment.ts`, `apps/api/src/constants/api-codes.constants.ts`, `packages/core/src/contracts/map-spec.contract.ts` (JSDoc).
- **Docs:** `docs/DEPLOYMENT_SECURITY_REVIEW.md` (§1 Uploads row, CSP note, the report endpoint in the SaaS baseline), `docs/LOCAL_DEVELOPMENT.md` (`CSP_MODE`), `troubleshooting.util.ts` (a blocked map basemap / blank frame symptom, if the smoke shows a user-visible one), and `release-notes/unreleased/1285-content-security-policy.md` (`kind: update`).

## Next step

`/plan 1285` writes `docs/CONTENT_SECURITY_POLICY.plan.md` as about eight TDD slices on this branch:

1. The builder and its tests.
2. The egress/§1 guard and docs.
3. The sandbox move.
4. The Vite dev headers.
5. The report endpoint.
6. The image/nginx/Helm render.
7. CloudFront and the workflows.
8. Basemap `{url}` gating and the release note.
