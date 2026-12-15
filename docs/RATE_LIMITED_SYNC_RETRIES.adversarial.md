# RATE_LIMITED_SYNC_RETRIES — Adversarial Review

Adversarial probes for [#1310](https://github.com/EnterpriseBT/portal-ai/issues/1310). A sync now retries a 429 only on the API's standard `Retry-After` header:
- **30 s or less:** waited out in place.
- **Up to 15 min:** a delayed job retry.
- **Anything else:** the sync stops on that attempt.

**Branch under test:** `fix/1310-rate-limited-sync-retries` (PR [#1329](https://github.com/EnterpriseBT/portal-ai/pull/1329)).

The hostile actor here is mostly **the upstream API**. It's a customer-configured URL, so every byte of its `Retry-After` header is untrusted. The rest are a user acting on a connector while its retry waits.

**Safe** means three things:
- **Bounded requests:** the number of requests to the upstream has a hard limit. It never loops.
- **Bounded waits:** every wait is at most 30 s in place or 15 min as a delayed job.
- **Clean messages:** the user's message never echoes raw header text and never says "Infinity", "NaN" or a negative time.

Tags: untagged probes can be driven from the browser (the connector page, the job, the stub's `/stats`). `— backend` means an in-page API call or a DB or log read. `— manual` needs a human.

## Preflight

### Environment
- [ ] Same as `docs/RATE_LIMITED_SYNC_RETRIES.smoke.md` §Preflight: the branch checked out, core rebuilt, `npm run dev` up and the API reloaded.

### Fixtures
- [ ] The smoke doc's stub, **plus two modes**. Add these two lines at the top of the request handler, before the `page` line:

```js
  if (u.pathname.startsWith("/ra/")) { mode = "ra"; global.ra = decodeURIComponent(u.pathname.slice(4)); hits = {}; return res.end("ra=" + global.ra); }
  if (mode === "ra" && u.searchParams.get("cursor") === "p2") { hits.page2 = (hits.page2 || 0) + 1; res.writeHead(429, { "content-type": "application/json", "retry-after": global.ra }); return res.end("{}"); }
```

  and this case in the `switch`:

```js
    case "dup": res.writeHead(429, [["content-type", "application/json"], ["retry-after", "5"], ["retry-after", "10"]]); return res.end("{}");
```

  `curl -s localhost:4310/ra/<url-encoded value>` makes page 2 answer 429 with exactly that `Retry-After` on every request.
- [ ] The smoke doc's **SMOKE 1310 rate limit** connector (base URL `http://localhost:4310`, cursor endpoint `/items`), created and synced once in `ok` mode.

### Reset between runs
- [ ] Between probes, cancel any pending sync job on the connector, then set the stub's mode (which resets `/stats`).
- [ ] Afterwards, delete the connector and stop the stub.

## §1 — Boundary & limit inputs (the `Retry-After` value)
- [ ] `/ra/30`, then **Sync now**. Expected safe: the exact in-place cap is waited out in place. After ~30 s page 2 is requested again. `/stats` reaches `"page2":3` after two in-place retries, then the job goes **pending** with a "~1 minute" message (`upstreamRetryAfterMs` 30000). Cancel the job. No request after the cancel.
- [ ] `/ra/31`, then **Sync now**. Expected safe: no in-place retry, so `"page2":1`. The job is **pending** at 1/3 ("…wait about a minute, so the sync will retry automatically then"). Cancel.
- [ ] `/ra/900` (exactly 15 min), then **Sync now**. Expected safe: **pending** at 1/3 with "about 15 minutes". `"page2":1`. Cancel.
- [ ] `/ra/901`, then **Sync now**. Expected safe: **failed** at 1/3 with "…asked to wait about 16 minutes before trying again…". `"page2":1`. The connector unlocks at once.
- [ ] `/ra/0`, then **Sync now**. Expected safe: bounded. 2 in-place retries per attempt, and 3 attempts with no delay between them, so `"page2"` **stops at 9**. Final failure at 3/3. The message names a wait. Wording to note: "about a minute" for a zero wait.
- [ ] `/ra/` + a **400-digit** number (`"9".repeat(400)`), then **Sync now**. Expected safe: **failed** at 1/3. `"page2":1`. The message contains no `Infinity`, `NaN` or `e+`. The job row's error is readable text. No worker error in the API log.
- [ ] `/ra/` + a URL-encoded HTTP-date **in the past** (e.g. `Wed, 21 Oct 2015 07:28:00 GMT`). Expected safe: treated as a 0 wait, the same bounded 9 requests as `/ra/0`. It must not be treated as a negative delay.
- [ ] `/ra/` + an HTTP-date **10 minutes ahead** (`date -u -d '+10 min' '+%a, %d %b %Y %H:%M:%S GMT'`). Expected safe: **pending** at 1/3 with "about 10 minutes". Cancel.

## §2 — Malformed & injection input (the header text)
- [ ] For each of `-5`, `1.5`, `5s`, `soon`, `%20` (a single space) and an 8 KB run of `A`: `/ra/<value>`, then **Sync now**. Expected safe: treated as **no header**. **Failed** at 1/3 with "…and it didn't say how long to wait…". `"page2":1`. The raw value never appears in the toast or the job error.
- [ ] `/ra/%2030%20` (`" 30 "`). Expected safe: trimmed and read as 30 s. The same as the `/ra/30` row.
- [ ] `/ra/<script>alert(1)</script>` (URL-encoded). Expected safe: the no-header message. Nothing from the header is rendered in the toast, job detail or lock alert. No script runs.
- [ ] `/mode/dup`: two `Retry-After` headers (5 and 10, which fetch joins as `"5, 10"`). Expected safe: either treated as unparseable (no-header message, `"page2":1`) **or** read as one bounded wait. Never more than the §1 request bounds. Record what happened.
- [ ] A 503 carrying `Retry-After: 3600`. Use `/mode/unavailable` with the header added, or note it as a code read. Expected safe: the header is ignored on 503, and retries are unchanged (18 page-2 requests, 3 attempts). — backend

## §3 — Concurrency & races
- [ ] `/ra/120`, **Sync now**, and while the job is **pending**, cancel it (job detail → Cancel, or `POST /api/jobs/:id/cancel`). Expected safe: **cancelled**, the lock clears, and **no request** reaches the stub after 120 s (`/stats` unchanged at `"page2":1` after 2.5 min).
- [ ] While a `/ra/120` sync is pending, start another (`POST /api/connector-instances/:id/sync` in-page). Expected safe: `409 ENTITY_LOCKED_BY_JOB` naming the sync. No second job row. — backend
- [ ] While a `/ra/60` sync is pending, restart the API (`touch apps/api/src/index.ts`). Switch the stub to `/mode/ok` before the 60 s are up. Expected safe: the delayed retry survives the restart and runs about 60 s after the first attempt. Attempt 2 completes. `lost_executions` stays 0. — backend

## §4 — Auth & permission boundaries
- N/A. No route, permission or capability changed. The sync, cancel and endpoint routes keep their existing checks.

## §5 — Multi-tenant isolation
- N/A. Nothing reads or writes across orgs.
- The noisy-neighbour bound is a design constant (≤ 2 × 30 s in place per request, 2 worker slots). It's recorded in the discovery doc, not probed here.

## §6 — State & lifecycle abuse
- [ ] While a `/ra/120` sync is pending, PATCH the endpoint's pagination (in-page `PATCH /api/connector-instances/:id/api-endpoints/:entityId`). Expected safe: `409 ENTITY_LOCKED_BY_JOB`. The endpoint is unchanged. — backend
- [ ] While a `/ra/120` sync is pending, delete the connector (More actions → Delete). Expected safe: refused while locked. After **Cancel**, the delete succeeds, and no request reaches the stub when the 120 s elapse.
- [ ] `/ra/60`, **Sync now**, then switch the stub to `/mode/ok` during the wait. Expected safe: the delayed retry completes (attempt 2/3). Records r1, r2 and r3 are present. Nothing is duplicated (still 3 live rows).

## §7 — Misuse sequences
- [ ] `/mode/no-header`, then click **Sync now** five times in a row, each after the previous one fails. Expected safe: exactly 5 page-2 requests in total (`"page2":5`). No retries pile up between syncs. Each fails at 1/3.
- [ ] A user follows the message's advice and sets **Max pages = 1** on the endpoint (in-page PATCH), then syncs in `/mode/no-header`. Expected safe: the sync now **completes** as a partial import of page 1 (r1, r2, with the "Sync limits" note). Page 2 is never requested. — backend
- [ ] `portalops jobs redispatch` of a pending rate-limited sync (local env). Expected safe: the re-queued job keeps the `upstreamRetryAfter` backoff and its remaining attempt budget. It never gets more than 3 attempts in total. — manual

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off
- [ ] Every probe walked; findings resolved or waived with a reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro (stub mode / `Retry-After` value): · Identifiers (org, connector instance id, job id):
