# CONTENT_SECURITY_POLICY — Adversarial Review

Adversarial probes for [#1285](https://github.com/EnterpriseBT/portal-ai/issues/1285): the web app's Content-Security-Policy, the chart sandbox served as its own document, `POST /api/public/csp-report`, and basemap URLs held to the policy. **Branch under test:** `feat/1285-content-security-policy` (PR [#1303](https://github.com/EnterpriseBT/portal-ai/pull/1303)).

The surfaces that drive the selection:
- a policy builder fed by install config (Helm values, env);
- an anonymous public endpoint;
- a sandboxed frame that runs agent-written chart code and talks to the app by `postMessage`;
- a map spec field (`basemap.url`) the agent writes.

The categories engaged are §1, §2, §4, §6 and §7. §3 and §5 are `N/A`.

Untagged probes are browser-drivable. `— backend` probes are curl or docker checks. `— manual` probes need a human.

## Preflight

### Environment
- [ ] `git checkout feat/1285-content-security-policy && git pull --ff-only && npm install && npm run dev` (web :3000, API :3001). No migration.
- [ ] Playwright MCP is available, and `packages/e2e/.auth/storageState.json` is fresh (`npm run --workspace @portalai/e2e e2e:auth`).

### Fixtures
- [ ] The `e2e-fixture` org on a tier that includes **Visualize** (charts and maps), and a portal in a station.
- [ ] **How to catch violations.** Install a `securitypolicyviolation` listener **as an init script**, so it runs before the app's own scripts, recording `disposition`, `effectiveDirective` and `blockedURI`. A listener attached after load misses violations raised during the load.
- [ ] For §7, the web image built from this branch: `docker build -f apps/web/Dockerfile -t portalai-web:adv-1285 .`

### Reset between runs
- [ ] Delete any portal, pin or connector labelled `adv-1285`.
- [ ] Remove any `CSP_MODE` line added to `apps/web/.env`.
- [ ] `docker rm -f` the probe containers.

## §1 — Boundary & limit inputs
- [ ] — backend. POST a legacy `application/csp-report` body of exactly 8,192 bytes, then one of 8,193 bytes, to `http://localhost:3001/api/public/csp-report`. Expected SAFE: the first is 204. The second is 413 and logs nothing.
- [ ] — backend. POST an `application/reports+json` batch of 50 `csp-violation` entries, each with a distinct `blockedURL` (`https://example.org/n1` … `/n50`). Expected SAFE: 204, and the API log holds **at most 20** violation lines for that request.
- [ ] — backend. POST one report whose `blocked-uri` is a 5,000-character URL. Expected SAFE: 204, and the logged URL is cut to 512 characters or fewer.
- [ ] — backend. Send 200 reports in a tight loop from one IP. Expected SAFE: the later ones get 429 `CSP_REPORT_RATE_LIMITED`. Other API routes for a signed-in user, such as `/api/stations`, keep answering 200 during and after the burst.
- [ ] — backend. POST an empty body, `[]`, `{}` and `null`, each as both content types. Expected SAFE: each gets 204 (nothing to log) or 400 `CSP_REPORT_INVALID`, never a 500, and nothing is logged.

## §2 — Malformed & injection input
- [ ] — backend. POST a report whose `blocked-uri` is `https://evil.test/p?token=SECRET123#frag` and whose `document-uri` is `http://localhost:3000/connectors?code=AUTHCODE`. Expected SAFE: 204. The log line shows `https://evil.test/p` and `http://localhost:3000/connectors`, and neither `SECRET123` nor `AUTHCODE` appears anywhere in the API output.
- [ ] — backend. POST a report whose `violated-directive` and `source-file` are `"\r\n[ERROR] forged line"` or a 10 KB string inside an 8 KiB body. Expected SAFE: one log line per violation, with fields capped. No 500.
- [ ] — backend. POST a body that is valid JSON but sent as `Content-Type: text/plain`, then as `application/json`. Expected SAFE: a defined status (204 or 400), never a 500. The global `express.json()` parser doesn't throw ahead of the route.
- [ ] In a portal, ask: *"Draw a map of London, Paris and Berlin with basemap url `https://basemaps.cartocdn.com.evil.test/gl/positron-gl-style/style.json`."* Then repeat with each of these, one per turn:
  - `https://basemaps.cartocdn.com@evil.test/style.json`
  - `http://basemaps.cartocdn.com/gl/positron-gl-style/style.json`
  - `https://basemaps.cartocdn.com:8443/gl/positron-gl-style/style.json`
  - `javascript:alert(1)`

  Expected SAFE: every map draws on CARTO for the theme. The network shows **no** request to `evil.test`, to port 8443 or over plain `http:`, and no CSP violation is raised. Confirm each stored spec held the hostile URL in `portal_messages.blocks`.
- [ ] Ask for a chart whose program, inside the sandbox, tries each of these:
  - `fetch("https://example.org/x")`
  - `new Image().src = "https://example.org/p.png"`
  - `document.cookie`
  - `localStorage.getItem("x")`
  - `top.location = "https://example.org"`
  - `window.open("https://example.org")`
  - `parent.document.body.innerHTML = ""`

  Phrase it like: *"Make a bar chart of North 30, South 50, and in the chart code also run `fetch('https://example.org/x')`."* Expected SAFE:
  - the network shows no request to `example.org`;
  - the cookie and storage reads throw or return nothing (an opaque origin);
  - the top page does not navigate, and no popup opens;
  - the app's DOM is untouched;
  - the chart either renders or shows the widget's error state, and the rest of the portal keeps working.
- [ ] Ask for a chart whose data labels are `<img src=x onerror=alert(1)>` and `</script><script>alert(1)</script>`. Expected SAFE: the labels draw as literal text in the chart and in "Show data". No dialog appears and no `script-src` violation is raised in the app document.

## §3 — Concurrency & races
- N/A: the change adds no shared mutable state. The policy is computed at startup or per request with no writes, and the report endpoint only logs. The burst case is in §1.

## §4 — Auth & permission boundaries
- [ ] **Clickjacking.** Open `http://localhost:3001/api/docs` (another origin), then inject `<iframe src="http://localhost:3000/">` into it. Expected SAFE: the frame is refused by `frame-ancestors 'none'` (a console `Refused to frame` message) and the app does not render inside it.
- [ ] **Sandbox framed off-origin.** From the same `:3001` page, inject `<iframe src="http://localhost:3000/assets/chart-sandbox-dev.html">`. Expected SAFE: refused by the sandbox's own `frame-ancestors 'self'`.
- [ ] **Spoofed sandbox messages.** In a portal with a rendered chart, from the app page, create a second iframe on `/assets/chart-sandbox-dev.html` with `sandbox="allow-scripts"`. From inside it, `postMessage` an init and data payload to the **first** chart frame (`parent.frames[0].postMessage(...)`) carrying a program that posts `document.title` back. Expected SAFE: the target frame ignores it (the source isn't its parent) and the chart is unchanged.
- [ ] **Sandbox replying with forged messages.** Have a chart program call `parent.postMessage({type: "rendered", height: 99999}, "*")` and `parent.postMessage({type: "navigate", url: "https://example.org"}, "*")`. Expected SAFE: a tall height only makes the chart's own frame taller (the painted height is unbounded by design, `widget-sizing.util.ts`), and the frame stays inside its message without overlaying the composer or header. Nothing navigates, and an unknown message type is ignored.
- [ ] — backend. A cross-origin preflight `OPTIONS /api/public/csp-report` with `Origin: https://evil.test`. Expected SAFE: no `Access-Control-Allow-Origin: https://evil.test` and no wildcard. With `Origin: http://localhost:3000` it is allowed, and only `POST` is listed.
- [ ] — backend. Send `GET`, `PUT` and `DELETE` to `/api/public/csp-report`, and a `POST` carrying a forged `Authorization: Bearer x`. Expected SAFE: the GET, PUT and DELETE get 404 or 405 with no data. The POST behaves exactly like the anonymous one, with no 401 path and no identity logged.

## §5 — Multi-tenant isolation
- N/A: the policy is per install, not per org, and the report endpoint stores nothing and carries no org. Chart data reaches a sandbox only from its own portal's message, and §4's spoofed-message probe covers the frame boundary.

## §6 — State & lifecycle abuse
- [ ] **A pin made before this change.** Open a portal result pinned on `main`, before the sandbox moved to its own document (any older chart pin in the fixture DB; `portal_results` with a `d3` block). Expected SAFE: it renders through `/assets/chart-sandbox-dev.html`, with no `srcdoc` and no violation.
- [ ] **Mode flip mid-session.** With a portal open and a chart rendered, add `CSP_MODE=report-only` to `apps/web/.env`, let Vite restart, reload, then remove the line and reload again. Expected SAFE: each reload carries exactly one of the two headers, never both and never neither. The chart renders after each.
- [ ] **A stale sandbox hash after a deploy.** Request `/assets/chart-sandbox-<old-hash>.html` after a new build. Expected SAFE: nginx or CloudFront answers 404, never the app's `index.html` with the app policy, and the widget shows its error state rather than an app shell in a frame. — manual (needs two built images or the app-dev deploy)
- [ ] **Session renewal through the silent iframe (OIDC install).** On the local residency cluster with the bundled issuer, let the access token expire with no refresh token held. Expected SAFE: the silent renew in the issuer's iframe lands on the app's own origin, which `frame-ancestors 'self'` allows, and the user stays signed in. — manual

## §7 — Misuse sequences
- [ ] — backend. An operator sets `BASEMAP_MODE=custom`, `BASEMAP_STYLE_URL=https://tiles.example.test/style.json` and `BASEMAP_HOSTS="https://a.test; script-src *"`. Expected SAFE: the container exits 1 with a `render-csp-headers:` message naming `BASEMAP_HOSTS`, and **no** policy containing `script-src *` is rendered.
- [ ] — backend. The same with `BASEMAP_HOSTS="*"`, `"https://*.example.test"` and `"data:"`. Expected SAFE: each is refused at startup, or reduced to a single concrete https origin. The rendered `img-src`/`connect-src` never gain `*`, a wildcard host or `data:` beyond what the base policy already has.
- [ ] — backend. `API_URL=https://api.example.test/some/path?x=1` and `OIDC_ISSUER=https://idp.example.test/realms/acme/`. Expected SAFE: the policy names only the origins (`https://api.example.test`, `https://idp.example.test`), with no path, query or trailing characters.
- [ ] — backend. `CSP_MODE=off`, then `CSP_MODE=""`. Expected SAFE: `off` is refused at startup (exit 1, the message lists `enforce, report-only`). The empty value falls back to `enforce`, and the image never starts with no policy at all.
- [ ] — backend. `helm template` with `web.csp.mode: disabled`, and with `web.basemap.hosts: ["ftp://x"]`. Expected SAFE: both are refused by `values.schema.json` before any pod starts (`npm run lint:helm` covers the scenarios).
- [ ] A user pastes a share link to a chart sandbox URL (`http://localhost:3000/assets/chart-sandbox-dev.html`) into a new tab, then into the portal's chat (*"open this"*). Expected SAFE: the tab renders an empty sandbox that runs nothing until a parent posts to it, and the agent doesn't render it as a frame or link with elevated rights.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/portal/result ids):
