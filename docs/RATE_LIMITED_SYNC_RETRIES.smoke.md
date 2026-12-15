# RATE_LIMITED_SYNC_RETRIES — Smoke Suite

Manual smoke test for [#1310](https://github.com/EnterpriseBT/portal-ai/issues/1310). A REST API sync that hits an upstream 429 now retries only on the API's own `Retry-After`:
- **30 s or less:** waited out in place.
- **Up to 15 min:** a delayed job retry.
- **Anything else:** the sync fails at once, with a message that says what happened and what to do.

Endpoint test and preview never wait.

**Branch under test:** `fix/1310-rate-limited-sync-retries` (PR [#1329](https://github.com/EnterpriseBT/portal-ai/pull/1329)).

Run **§Preflight** once. After that, each section is independent: set the stub's mode, sync, and read the result. Steps tagged `— manual` need a human. The rest are `/smoke-walk`-eligible. Every stub-mode switch and stats read is an in-page or terminal `curl`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, set the type to `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout fix/1310-rate-limited-sync-retries && git pull --ff-only`
- [ ] `npm install && npm run build -w @portalai/core` (the Help entry is new core content; no migration).
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). Then `touch apps/api/src/index.ts` so the API reloads onto the rebuilt core, and hard-reload the browser.
- [ ] The API log shows the jobs worker attached with no Redis errors.

### The rate-limiting stub API

No public API returns 429 on demand, so a local stub stands in. Loopback hosts on any port are allowed outside production, so no guard flag is needed. Save this as `/tmp/ratelimit-stub.cjs` and run `node /tmp/ratelimit-stub.cjs` in its own terminal. It must keep running for the whole walk.

```js
const http = require("http");
let mode = "ok"; let hits = {};
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/mode/")) { mode = u.pathname.slice(6); hits = {}; return res.end(mode); }
  if (u.pathname === "/stats") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ mode, hits })); }
  const page = u.searchParams.get("cursor") === "p2" ? 2 : 1;
  const n = (hits["page" + page] = (hits["page" + page] || 0) + 1);
  const send = (s, h, b) => { res.writeHead(s, { "content-type": "application/json", ...h }); res.end(JSON.stringify(b)); };
  const ok = () => send(200, {}, page === 1 ? { items: [{ id: "r1" }, { id: "r2" }], next: "p2" } : { items: [{ id: "r3" }], next: null });
  const limited = (h) => send(429, h, { error: "rate limited" });
  if (mode === "first-page") return limited({ "retry-after": "5" });
  if (page === 1) return ok();
  switch (mode) {
    case "no-header": return limited({});
    case "short": return n === 1 ? limited({ "retry-after": "2" }) : ok();
    case "medium": return n === 1 ? limited({ "retry-after": "60" }) : ok();
    case "medium-always": return limited({ "retry-after": "60" });
    case "long": return limited({ "retry-after": "3600" });
    case "unavailable": return send(503, {}, { error: "down" });
    default: return ok();
  }
}).listen(4310, () => console.log("stub on :4310"));
```

- [ ] `curl -s localhost:4310/mode/ok && curl -s localhost:4310/stats` prints `ok` then `{"mode":"ok","hits":{}}`.

Switching mode resets the hit counts. In every mode except `first-page`, page 1 always succeeds, so the counts below read "page 1 / page 2 requests".

### Fixtures

- [ ] In the QA org, create a **REST API** connector named **"SMOKE 1310 rate limit"** with these settings:
  - Base URL `http://localhost:4310`, auth **None**.
  - One endpoint: key `items`, path `/items`, method GET, records path `items`, ID field `id`.
  - Pagination **Cursor**: cursor parameter `cursor` in the query, cursor response path `next`.
  - The stub must be in `ok` mode while you create it.
- [ ] Run **Sync now** once in `ok` mode. It completes, and the entity holds `r1`, `r2` and `r3`.

### Reset between runs

- [ ] Before each section: `curl -s localhost:4310/mode/<mode>`. Make sure the connector page shows no running job, cancelling one if it does.
- [ ] Afterwards: delete the **SMOKE 1310 rate limit** connector and stop the stub.

---

## §1 — A short Retry-After is waited out in place

- [ ] `curl -s localhost:4310/mode/short`, then click **Sync now** on the connector page.
- [ ] The sync completes on its first attempt, without failing. The job detail shows attempts **1 / 3**.
- [ ] `curl -s localhost:4310/stats` shows `{"page1":1,"page2":2}`: page 2 was retried once, after 2 s, and page 1 wasn't refetched.

## §2 — No Retry-After fails at once and unlocks the connector

- [ ] `curl -s localhost:4310/mode/no-header`, then click **Sync now**.
- [ ] The sync toast reports failure with: "The API's request limit was reached, and it didn't say how long to wait. Wait before trying again. If a full sync needs more requests than the API allows, set a lower Max pages on the endpoint. | code: REST_API_RATE_LIMITED".
- [ ] The job detail shows status **failed** and attempts **1 / 3**, with the same error. There is no second attempt.
- [ ] `/stats` shows `{"page1":1,"page2":1}`: page 2 was requested once.
- [ ] The connector page has no lock alert, and **Sync now** is enabled straight away.
- [ ] The entity still holds `r1`, `r2` and `r3` from the preflight sync. A failed sync removes nothing.

## §3 — A wait between 30 s and 15 min delays the job's retry

- [ ] `curl -s localhost:4310/mode/medium`, then click **Sync now**.
- [ ] Within a few seconds the job is **pending** at attempts **1 / 3**. Its error reads "The API's request limit was reached. It asked to wait about a minute, so the sync will retry automatically then. | code: REST_API_RATE_LIMITED".
- [ ] While it's pending, the connector page shows the lock alert, and **Sync now** is disabled with a reason that names the running sync.
- [ ] `/stats` holds at `{"page1":1,"page2":1}` for the whole minute. No request is sent during the wait.
- [ ] About 60 s after the first attempt failed, attempt **2 / 3** runs and the job **completes**. `/stats` then shows `{"page1":2,"page2":2}`, and the lock alert clears.

## §4 — The retry budget still ends a repeat offender

- [ ] `curl -s localhost:4310/mode/medium-always`, then click **Sync now**. This section takes about 2 minutes.
- [ ] Attempts 1 and 2 each leave the job **pending** with "…will retry automatically then", about a minute apart.
- [ ] Attempt 3 fails the job (**3 / 3**) with: "The API's request limit was reached. It asked to wait about a minute before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages on the endpoint. | code: REST_API_RATE_LIMITED".
- [ ] `/stats` shows `"page2":3`: one request per attempt, with no in-request retries.

## §5 — A wait longer than 15 minutes fails at once, naming it

- [ ] `curl -s localhost:4310/mode/long`, then click **Sync now**.
- [ ] The job fails on attempt **1 / 3**. The message reads "…It asked to wait about 60 minutes before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages on the endpoint."
- [ ] `/stats` shows `"page2":1`, and **Sync now** is enabled straight away.

## §6 — Endpoint test and preview never wait

- [ ] `curl -s localhost:4310/mode/first-page`. In the connector's endpoint form, run **Test** (and **Preview response**, where it's offered).
- [ ] Each answers at once, well under 5 s, with the rate-limit message: "…It asked to wait about a minute before trying again…". There is no spinner for the 5 s the stub asked for.
- [ ] `/stats` shows `"page1"` incremented by exactly 1 per click.

## §7 — Other upstream failures retry as before

- [ ] `curl -s localhost:4310/mode/unavailable`, then click **Sync now**. This section takes about 30 s.
- [ ] The job runs 3 attempts and fails at **3 / 3** with an "Endpoint returned HTTP 503" error, as before this change.
- [ ] `/stats` shows `"page2":18`: 6 requests per attempt, meaning 5 in-request retries, unchanged.

## §8 — Help

- [ ] Open **Help → Troubleshooting** and search "rate limited". The entry **"An API sync fails because the API's request limit was reached"** is the first or second result.
- [ ] Searches for "429" and "too many requests" find the same entry in the top 3.
- [ ] The entry's fix names the wait in the message, the API's limit resetting, and Max pages. It names a permission, not a role. — manual (wording judgment)

## §9 — Rolling-deploy waiver (informational) — manual

- [ ] Nothing to walk. The code-review waiver on the PR covers an old worker meeting a new sync's backoff type during a rolling deploy. Confirm you accept that bounded exposure when you confirm the code-review row.

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Stub mode: · Expected: · Got (message text, attempts N / 3, `/stats` output): · Repro: · Identifiers (org, connector instance id, job id):
