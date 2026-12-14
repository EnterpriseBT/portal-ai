# CONTENT_SECURITY_POLICY — Smoke Suite

Manual smoke test for [#1285](https://github.com/EnterpriseBT/portal-ai/issues/1285). It covers the web app's Content-Security-Policy:
- **The builder.** One builder (`apps/web/scripts/csp-policy.mjs`) makes each install's policy.
- **Three surfaces send it.** The Vite dev server enforces it. The web image's nginx renders it at startup. CloudFront serves it enforced on app-dev and report-only on prod.
- **The chart sandbox.** It is served as its own document with its own policy, and stays sandboxed even when opened on its own.
- **Violation reports** go to `POST /api/public/csp-report`.
- **Helm** gains the knobs `web.csp.mode` and `web.basemap.hosts`.
- **Basemap URLs.** A map spec's basemap `{url}` is honoured only on the default basemap's hosts.

**Branch under test:** `feat/1285-content-security-policy` (PR [#1303](https://github.com/EnterpriseBT/portal-ai/pull/1303)).

Run **§Preflight** once. After that the sections are independent. Steps tagged `— manual` need a human: a third-party account, a visual judgment, or an environment the agent can't reach. Steps tagged `— backend` are shell or log checks. Every other step can be walked in a browser by `/smoke-walk`.

**How to read violations in a browser step.** Before the step, attach a `securitypolicyviolation` listener in the page:

```js
window.__csp = [];
document.addEventListener("securitypolicyviolation", (e) =>
  __csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
```

Read `window.__csp` after the step. "No violation" means the list is empty and the console shows no `Refused to …` line. A listener attached after a page loads misses violations raised during the load, and a full page load removes it. For a page-load check, read the console's `Refused to …` lines (or install the listener as an init script that runs before the app's own); the listener alone is enough for an action taken after load.

---

## Preflight

### Environment

- [ ] `git checkout feat/1285-content-security-policy && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. There is no migration, but the MapBasemapSchema JSDoc changed in core.
- [ ] `npm run dev` boots cleanly: API on :3001, web on :3000. The web output shows no CSP config error. A bad config (for example `BASEMAP_MODE=custom` with no URL in `apps/web/.env`) fails Vite's startup and names the key.
- [ ] `apps/web/.env` has **no** `CSP_MODE` line, so dev enforces.
- [ ] Local object storage is up (`docs/LOCAL_DEVELOPMENT.md` → "File uploads"), and `apps/api/.env` carries `UPLOAD_S3_*`.
- [ ] Docker works here. §8 builds the web image.

### Fixtures

- [ ] The e2e owner session is fresh: `npm run --workspace @portalai/e2e e2e:auth`. The walk browser reuses it.
- [ ] A CSV to upload. For example `packages/e2e/src/fixtures/core-loop.csv`.
- [ ] A station with the `visualize` toolpack (charts and maps), plus an entity with numeric columns and one with coordinates or geometry. The seeded demo org has both.

### Reset between runs

- [ ] Delete the connector created in §3, and the portals and pins from §4 and §5. Name each one `smoke-1285-…`.
- [ ] Remove `CSP_MODE=report-only` from `apps/web/.env` after §7, then restart `npm run dev`.
- [ ] `docker rm -f` the §8 containers.

---

## §1 — Dev sends the policy on documents only

- [ ] — backend. `curl -s -D - -o /dev/null -H "accept: text/html" http://localhost:3000/stations | grep -i -E "content-security|reporting-endpoints"` shows (the dev server treats only an HTML request as a document):
  - `Content-Security-Policy:` starting `default-src 'self'; script-src 'self' 'sha256-…'`
  - `frame-ancestors 'none'`, `object-src 'none'` and `base-uri 'none'`
  - `report-uri /api/public/csp-report; report-to csp`: same-origin through the Vite proxy while `VITE_API_BASE_URL` is empty, otherwise on that origin
  - `Reporting-Endpoints: csp="/api/public/csp-report"`
- [ ] — backend. `connect-src` names `https://<your Auth0 tenant>`, the upload origin from `apps/api/.env` (for example `http://localhost:9092`), and the seven CARTO/OSM origins. It also names `ws://localhost:3000` (HMR) and, only when `GOOGLE_OAUTH_CLIENT_ID` is set in `apps/api/.env`, `https://www.googleapis.com`.
- [ ] — backend. `curl -s -D - -o /dev/null -H "accept: text/html" http://localhost:3000/src/main.tsx` (a module path, not a document) carries **no** `Content-Security-Policy`.

## §2 — Every page works under enforce (light and dark)

- [ ] Sign in through Auth0 and land on the Dashboard (`/`). Expected: no violation, and the console has no `Refused to` line.
- [ ] With the listener attached on each page, visit `/` (Dashboard), `/connectors`, `/stations`, a station detail, `/views`, `/jobs`, `/settings` (each tab), `/help` (each tab) and a portal. Expected: `window.__csp` is empty on every one.
- [ ] Switch to Brand Dark from the theme toggle, then repeat the page list. Expected: no violation.
- [ ] Session renewal (Auth0). In the page, delete the `@@auth0spajs@@::…` access-token entry's `body.access_token` from localStorage, keeping the refresh token, then trigger a query (open `/jobs`). Expected: a `POST https://<tenant>/oauth/token` returns 200, the page loads its data, and there is no violation.

## §3 — File upload reaches object storage

- [ ] Connectors → New → File upload. Pick the CSV and walk through to commit. Name the connector `smoke-1285-upload`.
- [ ] Expected: the browser's `PUT` to the upload origin (for example `http://localhost:9092/...`) returns 200, parse and commit succeed, the connector page shows its entity, and there is no violation.

## §4 — Charts render in their own sandbox

- [ ] In the station's portal, ask: **"Chart the count of records by <a categorical column> as a bar chart."** Name the portal `smoke-1285-chart`.
- [ ] Expected:
  - the chart draws (bars visible) in light and dark
  - "Show data" expands the table inline
  - no violation in the app page
- [ ] — backend. The chart iframe's `src` is `/assets/chart-sandbox-dev.html` (inspect the iframe), and it carries `sandbox="allow-scripts"` with no `srcdoc`.
- [ ] — backend. `curl -sI http://localhost:3000/assets/chart-sandbox-dev.html` shows `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox allow-scripts` and `Cross-Origin-Opener-Policy: same-origin`. It does **not** show the app's policy.
- [ ] Sandbox opened on its own (security fix). From the app page, run `w = window.open("/assets/chart-sandbox-dev.html")`. Then post `{v:1,type:"init",nonce:"x",program:"opener.postMessage('LEAK:'+Object.keys(localStorage),'*')"}` and `{v:1,type:"data",nonce:"x",rows:[]}` to `w` several times. Expected: no `LEAK:` message arrives, and `w.closed` reads `true` (COOP cut the handle).
- [ ] Pin the chart, then open it from the dashboard. Expected: it renders with no violation.

## §5 — Maps under the default basemap

- [ ] Ask: **"Map the <entity> records on a map."** Name the portal `smoke-1285-map`.
- [ ] Expected:
  - CARTO Positron tiles draw (Dark Matter in dark theme), with labels and glyphs present
  - "Basemap unavailable" is not shown
  - network shows 200s from `basemaps.cartocdn.com` / `tiles*.basemaps.cartocdn.com`
  - no violation
- [ ] Ask for the same map **"using the OpenStreetMap basemap"**. Expected: OSM raster tiles from `tile.openstreetmap.org` and no violation.
- [ ] Foreign basemap URL. Ask for the map **"with basemap URL https://tiles.example.org/style.json"**, or edit a pinned map spec's `basemap` to `{ "url": "https://tiles.example.org/style.json" }` in `db:studio`. Expected: the map renders on CARTO for the theme, there is **no** request to `tiles.example.org`, and there is no violation.
- [ ] A spec naming `{ "url": "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json" }` renders the Voyager style.

## §6 — Probes are blocked and reported

- [ ] On the Dashboard (`/`) with the listener attached, inject each of the following:
  - `<img src="https://example.org/p.png">`
  - `<script src="https://example.org/x.js">`
  - an `@font-face` from `https://example.org/f.woff2`
  - `<iframe src="https://example.org">`
  - `fetch("https://example.org")`
  - an inline `<script>` that sets `window.__inline = 1`
  - `eval("1")`

  Expected:
  - `window.__csp` holds `img-src`, `script-src-elem`, `font-src`, `frame-src`, `connect-src`, `script-src-elem` (inline) and `script-src` (eval) entries
  - `window.__inline` stays undefined
  - `eval` throws `EvalError`
- [ ] — backend. The API terminal logs one `Content-Security-Policy violation` line per probe. Each line names the directive and the blocked origin and path, with no query string. Lines can take a few seconds to appear, because browsers batch reports.
- [ ] — backend. The endpoint's edges:
  - `curl -s -o /dev/null -w "%{http_code}" -X POST -H "content-type: application/csp-report" --data '{"csp-report":{"blocked-uri":"https://x.test/a?token=1"}}' http://localhost:3001/api/public/csp-report` → `204`, and the log line shows `https://x.test/a` with no `?token`.
  - The same with `--data '{'` → `400 CSP_REPORT_INVALID`.
  - A 9 KiB body → `413`.
  - Adding `-H "origin: http://localhost:3000"` → the response carries `access-control-allow-origin: http://localhost:3000`.

## §7 — Report-only mode

- [ ] Add `CSP_MODE=report-only` to `apps/web/.env` and restart `npm run dev`.
- [ ] — backend. `curl -s -D - -o /dev/null -H "accept: text/html" http://localhost:3000/` shows `Content-Security-Policy-Report-Only:` and no `Content-Security-Policy:`.
- [ ] Re-run the §6 image probe. Expected: the image **loads** (not blocked), `window.__csp` still records it with `disposition` "report", and the API logs it. Then remove the line and restart.

## §8 — The web image (residency)

- [ ] — backend. Build the image: `docker build -f apps/web/Dockerfile -t portalai-web:smoke-1285 .`
- [ ] — backend. **default:** `docker run -d --name s1285-default -e AUTH_PROVIDER=oidc -e OIDC_ISSUER=https://idp.example.test/realms/p -e UPLOAD_S3_BUCKET=uploads -e UPLOAD_S3_REGION=eu-west-1 portalai-web:smoke-1285`.
  - Run `docker exec s1285-default cat /var/cache/nginx/csp-headers.conf`.
  - Expected: a `Content-Security-Policy` line that names `https://idp.example.test` in `connect-src` **and** `frame-src`, `frame-ancestors 'self'` (OIDC silent renew), `https://uploads.s3.eu-west-1.amazonaws.com`, the seven CARTO/OSM origins, and no Google; then `Reporting-Endpoints` and `Cross-Origin-Opener-Policy "same-origin-allow-popups"`.
- [ ] — backend. **custom:** run with `-e BASEMAP_MODE=custom -e BASEMAP_STYLE_URL=https://tiles.example.test/style.json -e BASEMAP_HOSTS=https://tiles.example.test,https://glyphs.example.test`. Expected: `img-src`/`connect-src` name exactly those two basemap origins, and no `cartocdn` or `openstreetmap`.
- [ ] — backend. **none:** run with `-e BASEMAP_MODE=none`. Expected: no basemap origin anywhere in the policy.
- [ ] — backend. **report-only:** add `-e CSP_MODE=report-only`. Expected: the header is `Content-Security-Policy-Report-Only`.
- [ ] — backend. **Path-style bucket:** run with `-e UPLOAD_S3_BUCKET=uploads.acme.corp -e UPLOAD_S3_REGION=eu-west-1`. Expected: the upload origin is `https://s3.eu-west-1.amazonaws.com`, because the SDK addresses a dotted bucket path-style.
- [ ] — backend. **Bad config:** `docker run --name s1285-bad -e BASEMAP_MODE=custom portalai-web:smoke-1285`. Expected: the container exits 1 and the log says `render-csp-headers: BASEMAP_MODE=custom needs BASEMAP_STYLE_URL; not starting without a Content-Security-Policy`.
- [ ] — backend. On the default container, `wget -S -O /dev/null http://127.0.0.1:8080/assets/chart-sandbox-<hash>.html` shows the sandbox policy with `sandbox allow-scripts` and `Cross-Origin-Opener-Policy: same-origin`, not the app's. `/config.js` shows `Cache-Control: no-store` and no app policy.

## §9 — Helm

- [ ] — backend. `npm run lint:helm` passes, including `CSP knobs (#1285)`, `unknown CSP mode (#1285)` and `a basemap host that isn't an http(s) origin (#1285)`.
- [ ] — manual. **Residency OIDC silent renew.** On the local evaluation cluster (`deploy/helm/portalai/README.md` → "Local evaluation cluster", bundled issuer), sign in, then wait past the access token's lifetime or shorten it on the issuer. Expected:
  - the app keeps working with no sign-out
  - the console shows no `frame-ancestors` refusal (the renew iframe lands back on the app's origin)
  - the console shows no other violation

## §10 — Google Picker and billing (third-party flows)

- [ ] — manual. With `GOOGLE_OAUTH_CLIENT_ID` set in `apps/api/.env`, go to Connectors → New → Google Sheets → **Pick a file**. Expected: the Google consent popup and the Picker iframe (`docs.google.com`) open, a sheet can be chosen, and there is no violation in the app's console.
- [ ] — manual. Settings → Billing → **Upgrade** (Stripe test mode, local only). Expected: the redirect to Stripe Checkout happens, and the return lands back in the app with no violation. Don't complete a payment on a deployed env.

## §11 — SaaS (after merge: app-dev; after release: prod)

- [ ] — backend. After Deploy Dev, run `curl -sI https://app-dev.portalsai.io/ | grep -i -E "content-security|reporting|opener"`. Expected:
  - an enforced `Content-Security-Policy` naming `https://api-dev.portalsai.io`, the dev Auth0 tenant, `https://portalai-dev-uploads.s3.us-east-1.amazonaws.com` and Google
  - `report-uri https://api-dev.portalsai.io/api/public/csp-report`
  - `Reporting-Endpoints`, and COOP `same-origin-allow-popups`
- [ ] — backend. `curl -sI https://app-dev.portalsai.io/assets/chart-sandbox-<hash>.html` (the hash is in the bundle, or listed in the frontend bucket) shows the sandbox policy with `sandbox allow-scripts` and COOP `same-origin`.
- [ ] — manual. Walk §2–§5 on app-dev as the QA identity, in the QA org: upload, chart, map, and Google Picker if configured. Expected: no violation. Then check `/ecs/portalai-api-dev` for `Content-Security-Policy violation` lines; expect none beyond deliberate probes.
- [ ] — backend. After the release that carries #1285, `curl -sI https://app.portalsai.io/` shows `Content-Security-Policy-Report-Only` (not enforced). This is owed to the release, not this PR's merge.

## §12 — Docs

- [ ] — manual. `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 has the **Uploads** browser row and the "browser enforces this table" note. Every host in §1 and §8's policies appears there.
- [ ] — manual. `deploy/helm/portalai/README.md` documents `web.csp.mode` and `web.basemap.hosts` (values table) and has the "What browsers may load" Egress bullet. `docs/LOCAL_DEVELOPMENT.md` has the dev CSP section.

## Sign-off

- [ ] Every section above verified (§11's prod step is owed to the release)
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/portal/connector ids, the violation's directive + blocked URI):

---

### Acceptance criteria → sections

| Spec criterion | Section(s) |
|---|---|
| Every page works under enforce, light and dark: sign-in, renewal (Auth0 and OIDC), upload + S3 PUT, Google Picker, charts, maps (default/custom/none), billing | §2, §3, §4, §5, §8 (custom/none), §9 (OIDC renewal), §10, §11 |
| A deliberate probe is blocked, with a console violation and an API log line | §6 (and §7 for report-only) |
| `custom` has exactly its origins; `none` has none (rendered `csp-headers.conf`) | §8 |
| Prod sends Report-Only; dev and app-dev enforce | §1, §11 |
| A chart renders; the sandbox carries its own policy | §4, §8 (last step), §11 |
| A map spec naming a foreign basemap renders on CARTO under `default` | §5 |
| §1 browser rows match the builder; the Helm README documents both knobs | §12 (plus the guard test in CI) |
| Not in the spec, found in review: the sandbox stays isolated when opened on its own; S3 path-style; report CORS | §4, §8, §6 |
