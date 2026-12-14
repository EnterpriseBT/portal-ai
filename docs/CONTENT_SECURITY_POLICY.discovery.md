# Content-Security-Policy on the web app — Discovery

**Issue:** [EnterpriseBT/portal-ai#1285](https://github.com/EnterpriseBT/portal-ai/issues/1285)

**Why this exists.** The web app's document carries no Content-Security-Policy, so "the browser loads nothing from an unlisted host" rests on source review plus two guard tests that scan source for literal URLs. Both leaks found in December (#1277 Cloudinary icons from seed data, #1282 profile pictures from the identity token) arrived as runtime data, which no source scan can see. A residency customer's security review asks for evidence that the browser *cannot* reach an unlisted host. `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 lists the browser vectors, but nothing enforces the list.

This is the browser-enforced allowlist that turns §1's browser rows from a description into a guarantee, rendered per install from the same config that decides those rows.

## The current shape

### Where the document is served, and what each surface sets today

| Surface | Where | Headers today | Per-install inputs available |
|---|---|---|---|
| SaaS (app-dev, prod) | `infra/cloudformation/frontend.yml:162-182` `FrontendResponseHeadersPolicy`, attached at :214 | `X-Content-Type-Options`, COOP `same-origin-allow-popups` (:177-181) | Stack params are only `Environment`, `Subdomain`, `DomainName`, `CertificateArn`, `HostedZoneId` (:4-21); deploy passes them at `deploy-dev.yml:194-208` and `deploy-prod.yml:215-219`. The env values (`VITE_AUTH0_DOMAIN`, `VITE_API_BASE_URL`) exist only in the separate frontend build step (`deploy-dev.yml:336-349`) |
| Image / residency | `apps/web/nginx.conf:6-44` | `Cache-Control` only. **No COOP**, so the image lacks even what SaaS sends | `apps/web/scripts/40-render-config.sh` runs `render-config.mjs` at startup to write `window.__RUNTIME_CONFIG__` (`RUNTIME_KEYS` :16-33: `AUTH_PROVIDER`, `OIDC_*`, `BASEMAP_MODE`, `BASEMAP_STYLE_URL[_DARK]`, …). Helm feeds the shared ConfigMap through `envFrom` (`web-deployment.yaml:39-42`, `templates/_env.tpl`), so `config.*` keys such as `GOOGLE_*` and `PUBLIC_API_BASE_URL` reach the web container too |
| Dev | `apps/web/vite.config.ts:186-188` `server.headers` | COOP only | `VITE_*` env, and `/api` proxied to :3001 (:192-197) |

`apps/web/index.html` has **no inline script**: `<script src="/config.js">` (:12) and the module entry (:59) are both same-origin, so `script-src 'self'` covers the app shell with no hash.

### What the browser actually loads (the policy's inputs)

| Directive need | Host(s) | Source | Per-install? |
|---|---|---|---|
| connect: API, SSE, data tiles | API origin (SaaS `api-dev.portalsai.io` / `api.…`, cross-origin; image builds with `VITE_API_BASE_URL=""`, so it's same-origin `/api`) | `api.util.ts:111`, `portal-stream.util.ts:153`, `tile-protocol.util.ts:34,227` | yes |
| connect: sign-in token endpoint | Auth0 tenant / OIDC issuer | `Auth0Session.provider.tsx` (`useRefreshTokens`, `localstorage`); `OidcSession.provider.tsx` (`offline_access`, `automaticSilentRenew`) | yes |
| connect: **file upload PUT** | S3 bucket host (SaaS) / `objectStorage.publicHost` (`values.yaml:328`) or the operator's S3 | `FileUploadConnector/utils/file-upload-workflow.util.ts` (presigned PUT) | yes. **Not in the issue, and not in §1's browser rows** |
| script + connect + frame: Google Picker | `apis.google.com`, `accounts.google.com/gsi/client`, `www.googleapis.com/oauth2/v3/userinfo` (`google-picker.util.ts:30-32`); `docs.google.com` (the Picker frame, never named in source) | GIS token client is a popup (:245-268), so no frame for it | yes: only when Google is configured |
| connect + img: basemap | `basemaps.cartocdn.com` style JSONs and `tile.openstreetmap.org` (`map-config.util.ts:697-710`); the CARTO style pulls tiles/glyphs/sprites from further `*.cartocdn.com` hosts that source never names | `BASEMAP_MODE` via `resolveBasemapStyle` (:778-795) | yes |
| worker | Vite-bundled MapLibre worker under `/assets` (`MapWidget.component.tsx:5-19`, `setWorkerUrl`) | | no: `'self'` |
| font | self-hosted (`packages/core/src/assets/scss/fonts.scss:2-48`) | | no: `'self'` |
| style | emotion injects `<style>` at runtime; `sx`/`style=` throughout | | no: needs `'unsafe-inline'` |
| Stripe | none: billing is a top-level `window.location.replace` to hosted Checkout/portal (`SubscriptionBilling.component.tsx:265-271`) | | no host; at most `form-action`/navigation, which CSP doesn't restrict for `location` |

### The chart sandbox

`D3SandboxFrame.component.tsx:192-195` renders `<iframe sandbox="allow-scripts" srcDoc={SANDBOX_SRCDOC}>`. The srcdoc carries its own meta CSP, `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'` (`sandbox-srcdoc.util.ts:15-16`), and inlines the D3 UMD plus the bootstrap, which runs the agent's program via `new Function()`. **An `about:srcdoc` document inherits its parent's policy container**, so a parent CSP is enforced inside the frame *in addition to* its meta CSP. A parent `script-src` without `'unsafe-inline'`/`'unsafe-eval'` breaks every chart.

### Guard tests, docs, precedent

- `subprocessor-browser-egress.guard.test.ts` regex-extracts every `https?://host` and `VITE_*` in shipped source, requires each to be classified in `HOSTS`/`VITE_VARS` (:29-61), fails on stale entries (:117-124), and cross-checks `SUBPROCESSORS[].reachedBy` (:126-158). `profile-picture.guard.test.ts` is a line-regex guard with a self-test (:50-55).
- `DEPLOYMENT_SECURITY_REVIEW.md` §1 browser table (:43-49) has three rows: basemap, sign-in, Google Picker. It has no upload row and no mention of a CSP.
- Helm README: `web.basemap.*` (:185-187) and Egress (:581-590), which says the mode "applies to every map, including a map whose spec names its own basemap URL". That is true for `none`/`custom` but **not** for `default`, where `resolveBasemapStyle` returns a spec `{url}` verbatim (:793; contract `map-spec.contract.ts:23`, `z.string().url()`).
- Precedent for a hashed, strict policy: the API's OAuth callback page (`apps/api/src/utils/oauth-callback-html.util.ts:145-151`, #922). The API runs `helmet` defaults (`apps/api/src/app.ts:73`). There's no report endpoint anywhere.

## The design space

### Decision 1 — One policy, three deliveries: where the policy is computed

- **A. Three hand-written copies** (CloudFormation literal, nginx `add_header`, Vite `server.headers`). Simple, but the copies drift, and the CloudFormation copy has no env values to work with.
- **B. One pure builder, three callers.** `buildCsp(installConfig) → { header, value }` is a plain-ESM module in `apps/web/scripts/` (importable by `vite.config.ts`, by `render-config.mjs` in the image, and by Node in the deploy workflow). The image renders an nginx `add_header` include at startup beside `config.js`. The SaaS workflow prints the value and passes it as a new `ContentSecurityPolicy` stack parameter (CloudFront `SecurityHeadersConfig.ContentSecurityPolicy`). Vite calls it with the dev env.
- **C. `<meta http-equiv>` injected into `index.html`.** One mechanism everywhere, but it can't carry `frame-ancestors` or reporting, the image would have to rewrite `index.html` at startup, and the policy applies only after the meta tag is parsed.

| | A | B | C |
|---|---|---|---|
| Drift between surfaces | high | none: one function | none |
| `frame-ancestors`, `report-to` | yes | yes | **no** |
| Testable as a pure function | no | yes | partly |
| SaaS needs new stack inputs | yes (literal) | one param | no |

**Lean: B.** A single pure function is the thing the guard test can pin against §1, and response headers are the only form that carries `frame-ancestors` and reporting.

### Decision 2 — The chart sandbox under a parent CSP

- **A. Widen the parent:** add sha256 hashes of the two inline scripts and `'unsafe-eval'` to the app's `script-src`. `'unsafe-eval'` then applies to the whole app, and `SANDBOX_SRCDOC` changes every d3 bump, so the hash has to be computed at build.
- **B. Serve the sandbox as its own document** (`/chart-sandbox.html`, emitted by a Vite plugin beside the existing `rawD3Umd`). It keeps `sandbox="allow-scripts"` (opaque origin, unchanged postMessage contract), gets its own header CSP (today's meta policy, moved to a header and kept as meta too), and the parent gets `frame-src 'self'`. A URL-loaded frame doesn't inherit the parent policy.
- **C. Keep srcdoc and move the program to a blob: worker.** A rewrite of #268's design, out of proportion here.

**Lean: B.** It keeps `'unsafe-eval'` confined to the opaque-origin frame where #268 put it, and leaves the app's `script-src` as just `'self'` plus per-install hosts. All three surfaces must serve the file, and nginx must cache it like `/assets`.

### Decision 3 — Per-install inputs: where each host comes from

| Input | SaaS (workflow → stack param) | Image / residency (`render-config.mjs` env) | Dev |
|---|---|---|---|
| API origin | `VITE_API_BASE_URL` | `'self'` (same-origin `/api`), plus `PUBLIC_API_BASE_URL` if it's a different origin | proxy → `'self'` |
| Identity | `VITE_AUTH0_DOMAIN` | `OIDC_ISSUER` origin (Auth0 domain when `AUTH_PROVIDER=auth0`) | `VITE_AUTH0_DOMAIN` |
| Uploads | the uploads bucket's virtual-host origin | new `UPLOAD_ORIGIN`, defaulted by Helm from `objectStorage.publicHost` / the configured S3 endpoint | local S3/MinIO endpoint |
| Basemap | `default` hosts | by `BASEMAP_MODE`: CARTO+OSM / origin(s) of `BASEMAP_STYLE_URL[_DARK]` plus the tile host they name / none | `default` |
| Google | on | on only when `GOOGLE_OAUTH_CLIENT_ID` is in the shared ConfigMap (presence only; never written to `config.js`) | on if set |

For `custom` the policy can't see inside the operator's style JSON, which may reference separate tile/glyph/sprite hosts. **Lean:** an explicit `web.basemap.hosts` list (defaulted to the style URL's origin) rather than fetching the style at startup.

**Lean: as tabled.** Every input is something the install already decides; the builder adds no new knob except `UPLOAD_ORIGIN` and `basemap.hosts`, and both default from existing values.

### Decision 4 — Rollout: report-only first, and where reports go

- **A. Enforce everywhere at once.** It's quickest, but an unseen vector breaks a prod page for users.
- **B. A per-env mode param** (`enforce` | `report-only`): app-dev and dev enforce from day one, and prod ships `Content-Security-Policy-Report-Only` for one release, then flips. Images default to `enforce`, with `web.csp.mode` as the override.
- Reports: **(i)** no collector, console only; **(ii)** a new `POST /api/csp-report` on our own API: unauthenticated by necessity, body-capped, rate-limited, logged as one structured line, no DB. Reports stay inside the install's boundary.

**Lean: B + (ii).** Report-only on prod is worth nothing unless the reports land somewhere we read. The endpoint is new unauthenticated surface, so the security review covers it explicitly.

### Decision 5 — A map spec's own basemap URL under `default`

- **A. Let the CSP silently block it:** the map renders without a basemap, and nothing says why.
- **B. Make the code match the policy:** under `default`, `resolveBasemapStyle` honours `{url}` only when its origin is in the policy's basemap hosts and otherwise falls back to CARTO. The map tool's description and the Helm README sentence become true for every mode.
- **C. Widen `connect-src` to `https:`:** this defeats the point.

**Lean: B.** It's a deliberate contract change to what a spec can name, made visibly. The builder's host list is the single source, which both `resolveBasemapStyle` and the policy read.

## Tradeoff comparison

|  | D1 builder + headers | D2 served sandbox | D3 per-install inputs | D4 report-only → enforce | D5 code follows policy |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New contract | stack param, nginx include | `/chart-sandbox.html` | `UPLOAD_ORIGIN`, `web.basemap.hosts`, `web.csp.mode` | `POST /api/csp-report` | map spec `{url}` semantics |

## Recommendation

1. Add a pure `buildCsp(installConfig)` in `apps/web/scripts/` as the single source of the policy. Vite, the image's startup render, and the SaaS deploy workflow call it; no surface hand-writes a policy.
2. Policy shape: `default-src 'self'`, `script-src 'self'` (+ Google when on), `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:` (+ basemap hosts), `font-src 'self'`, `connect-src 'self'` + API + identity + uploads + basemap (+ Google userinfo), `frame-src 'self'` (+ `docs.google.com` when Google is on), `worker-src 'self' blob:`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, plus `report-to`/`report-uri`. There are no wildcards; whether `data:`/`blob:` can be dropped gets verified in the spec.
3. SaaS: a `ContentSecurityPolicy` (+ mode) parameter on `frontend.yml`, set in `SecurityHeadersConfig` (or as a custom header for report-only), computed by the deploy workflows from the same env the frontend build uses.
4. Image: `render-config.mjs` also writes an nginx `add_header` include for `Content-Security-Policy` (and COOP, closing the existing gap), applied to `/` and `/index.html`. Helm adds `web.csp.mode`, `web.basemap.hosts` and an `UPLOAD_ORIGIN` default.
5. The chart sandbox moves from `srcdoc` to a served `/chart-sandbox.html` with its own header CSP. The app's `script-src` never carries `'unsafe-eval'` or `'unsafe-inline'`.
6. Prod ships report-only for one release, then enforces. Reports go to a new rate-limited, body-capped `POST /api/csp-report` that logs one structured line.
7. Under `BASEMAP_MODE=default`, a spec's basemap `{url}` is honoured only for an allowed origin and otherwise falls back to CARTO; the map tool description and the Helm README follow.
8. A guard test asserts that every host `buildCsp` can emit is a classified host in `subprocessor-browser-egress.guard.test.ts`'s `HOSTS`, and that each §1 browser row maps to a builder input (and back). §1 gains an **Uploads** row and a CSP note, and the Helm README documents the policy and its knobs.

## Open questions

1. Does auth0-spa-js v2 with `useRefreshTokens` and no `useRefreshTokensFallback` ever open the hidden `/authorize` iframe, and does oidc-client-ts fall back to an iframe when the IdP issues no refresh token? **Lean:** no and no-by-config. Omit the identity host from `frame-src`, and prove it in smoke by letting a session expire with the policy enforced.
2. Does the Google Picker's `api.js` loader pull scripts or styles from hosts beyond `apis.google.com` (e.g. `*.gstatic.com`)? **Lean:** add exactly what a report-only walk of the Picker shows, named per host, never a wildcard.
3. Does MapLibre v6 or MUI need `blob:`/`data:` in `img-src`/`worker-src` once `setWorkerUrl` is used? **Lean:** start without them on app-dev and add only what a violation proves is needed.
4. Is the unauthenticated report endpoint worth its surface, versus console-only? **Lean:** yes. Without it, report-only on prod yields no evidence. Cap it at 8 KiB, apply per-IP rate limiting, and never echo or persist the body beyond the log line.
5. Which origin does the SaaS uploads bucket's presigned URL use (virtual-host vs path style, regional host)? **Lean:** read it off a real presigned URL in the spec and pass that exact origin to the builder.

## Enterprise-scale considerations

- **Concurrency & correctness** — N/A because the policy is static per deploy/pod start; no shared state.
- **Accuracy & auditability** — Lean: the policy is the audit evidence. Each surface sends the builder's output verbatim, and the guard test ties it to §1, so the review's browser rows and the enforced list can't diverge. Report lines give a record of attempted violations per install.
- **Failure modes** — Lean: fail closed. An unlisted host is blocked, which is the point. The cost is a broken feature, mitigated by report-only on prod for one release and by the builder refusing to start the image on an invalid input (e.g. `custom` with no style URL), rather than emitting a permissive policy.
- **Scale & unbounded growth** — Lean: the report endpoint is the only growth surface. A single page load can emit many reports, so it gets a per-IP rate limit and a body cap, with no persistence.
- **Multi-tenancy** — N/A because the policy is per install, not per org. Within SaaS every org shares one document, and a per-org host (e.g. a custom toolpack's icon) must route through the API, never load directly.
- **Contract stability** — Lean: new vectors plug in as builder inputs plus a §1 row; the guard test forces both. The residency knobs default from existing values, so existing installs upgrade without new config beyond `UPLOAD_ORIGIN` where uploads use an external S3.
- **Data lifecycle** — N/A because nothing is stored; report lines follow the install's existing log retention.

## What this doesn't decide

- The marketing site (`apps/site`), which the issue puts out of scope; the builder could serve it later.
- Other hardening headers (HSTS, Referrer-Policy, Permissions-Policy). They're a cheap add to the same headers policy but belong to a separate decision; list them as a follow-up if the spec doesn't fold them in.
- A nonce-based `style-src` (removing `'unsafe-inline'` for emotion). A static host can't mint per-response nonces, so that is its own ticket.
- Pages we don't serve (Auth0 Universal Login, Stripe Checkout).

## Next step

`/spec 1285` writes `docs/CONTENT_SECURITY_POLICY.spec.md`: the builder's input/output contract, the exact directive table per install shape, the new Helm/stack knobs, the report endpoint contract and the acceptance criteria. `/plan 1285` then slices it test-first:

1. The builder and its guard test.
2. Vite (dev enforces).
3. The sandbox move.
4. The image/nginx render plus Helm.
5. CloudFront plus the workflows.
6. The report endpoint.
7. Basemap spec-URL semantics.
8. Docs: §1, the Helm README, the tool description, and a release note.
