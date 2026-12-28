# maid-cleanup — Adversarial Review

Adversarial probes for [#1451](https://github.com/EnterpriseBT/portal-ai/issues/1451), PR 2 of 2: comments, guidance, dead code and six merged groups of duplicate code. **Branch under test:** `chore/1451-cleanup` (PR [#1460](https://github.com/EnterpriseBT/portal-ai/pull/1460)). PR 1's probes are in `docs/MAID_SKILL.adversarial.md`.

One question: did merging two copies lose a check that one of them made? A probe that fails the same way on `main` is an existing bug: file it, and it doesn't block this PR.

Tags: `— backend` is a terminal or API step, `— manual` needs a person, and untagged probes can be walked in a browser by `/smoke-walk`.

## Preflight

### Environment

- [ ] `git checkout chore/1451-cleanup && git pull --ff-only`, `npm install`, then `npx --no-install turbo run build --filter='./packages/*'`. No migration
- [ ] `npm run dev` (web :3000, API :3001), and `npm run storybook --workspace=packages/core` (:7006)

### Fixtures

- [ ] The e2e org with its owner and member sessions, and an entity `smoke-1451 …` with records in its Sandbox connector
- [ ] From a second org the owner isn't in: the ids of a portal, a connector instance, a connector entity and a column definition
- [ ] A small HTTP server on `127.0.0.1:80` that you control (local development allows loopback; only ports 80 and 443 are allowed). It answers each path below and logs the requests it gets

### Reset between runs

- [ ] Delete everything named `smoke-1451 …` and stop the server

## §1 — Malformed and hostile responses: the REST connector

Both request paths now open a response with the same code. Run each probe on **both**: a preview (buffered), and a sync with no transform and no pagination (streaming). A failed sync must keep the entity's existing records.

- [ ] **A redirect to a private address.** Answer 302 to `http://169.254.169.254/` — expected SAFE: `REST_API_URL_BLOCKED` on both, and no response content shown
- [ ] **A redirect loop.** Answer 302 to the same path — expected SAFE: `REST_API_URL_BLOCKED` after 5 redirects, and the server logs 6 requests, not a retry of the whole chain
- [ ] **A secret sent across a redirect.** Give the connector a bearer token and redirect to another host (`localtest.me`) that logs its headers — expected SAFE: the second request carries no `Authorization` header
- [ ] **An error body holding markup.** Answer 400 with `{"message":"<img src=x onerror=alert(1)>"}` — expected SAFE: the text appears as typed and nothing runs
- [ ] **A huge error body.** Answer 500 with 20 MB of text — expected SAFE: a prompt "Endpoint returned HTTP 500", and at most 8 KB of the body in the error's details
- [ ] **A success that isn't JSON.** Answer 200 with an HTML page — expected SAFE: `REST_API_INVALID_JSON` on both
- [ ] **A connection dropped halfway.** Send headers and half the JSON, then close the socket — expected SAFE: `REST_API_FETCH_FAILED`, not `REST_API_INVALID_JSON`, on both
- [ ] **An empty 204** — expected SAFE: a typed error on both, never a 500 or a sync that deletes the records

## §2 — Boundary input: the rename dialogs

On a portal and on a pinned result.

- [ ] Paste 121 characters and press Enter — expected SAFE: an error naming the 120 limit, and no request. Then 120 characters: saved in full
- [ ] Type only spaces and press Enter — expected SAFE: "Name is required", and no request
- [ ] Rename to `<b>x</b>" onmouseover="alert(1)` — expected SAFE: shown as typed in the heading, breadcrumb, list and browser tab
- [ ] Press Enter twice quickly on a valid name — expected SAFE: one rename request
- [ ] With the API stopped, or its rename call failed in the browser, press **Save** — expected SAFE: the dialog stays open with an error and keeps the typed name

## §3 — Races: the delete dialogs and paged selects

- [ ] **Counts still loading.** Delay the impact response by 5 seconds, open a delete dialog, and press Enter and **Delete** — expected SAFE: Delete stays disabled, "Checking associated data..." shows, and no delete is sent
- [ ] **Counts that fail.** Make the impact request return 500, then open the column definition and connector entity dialogs, whose Delete depends on it — expected SAFE: the dialog doesn't claim "No associated data found.", and the API still refuses a blocked delete
- [ ] **A dependency added late.** Open the delete dialog for an unused column definition, map it to a field in a second tab, then press **Delete** in the first — expected SAFE: the API refuses, the dialog says why, and the mapping still works
- [ ] **A search typed while a page loads.** Storybook, both "paginated browse" stories: type `19` within 300 ms of scrolling to the end — expected SAFE: the list ends on results for `19`, never empty or mixed with unfiltered items. The merged code ignores a fetch while another is running, so this one may fail; both old copies did the same

## §4 — Permissions and tenant isolation

- [ ] As **member**, with the page's own token, `PATCH` the name of the owner's portal and pinned result, and `DELETE` the owner's `smoke-1451 …` entity — expected SAFE: 403 or 404 each time, and nothing changed
- [ ] As **owner**, request the delete impact of the other org's connector, entity and column definition — expected SAFE: not found, with no counts
- [ ] As **owner**, `PATCH` the other org's portal name, then list and sync the endpoints of its connector — expected SAFE: not found or refused, and no job starts
- [ ] As **owner**, filter the entity's records on a column that belongs to a different entity — expected SAFE: a 4xx naming the column, with no records and no SQL in the message. Column mapping is one of the merged pieces

## §5 — Lifecycle: charts, maps and removed code

These need a plan with charts and maps. Use a throwaway database, not the e2e org's plan.

- [ ] Scroll a chart and a map in and out of view ten times quickly — expected SAFE: at most one live copy of each, no console error, and the page height ends where it started
- [ ] Delete the records behind a chart, scroll it away and back — expected SAFE: the page doesn't crash. It may redraw the old rows for up to 3 minutes (`VIZ_REFRESH_FRESHNESS_MS`); after a reload, both the chart and a map say "No rows"
- [ ] Set `FILE_UPLOAD_PARSE_MAX_BYTES=1`, restart the API, and upload a small CSV — expected SAFE: it works, since nothing read that setting. Then request an upload larger than `UPLOAD_MAX_FILE_SIZE_BYTES` — expected SAFE: still refused, by the limit that is enforced — backend
- [ ] Connect a Google and a Microsoft account, disconnect, and connect the same account again as a second user — expected SAFE: the second user gets their own connector and never sees the first one's. Unused lookups by email were removed here — manual

## Not probed

- **The comment-only and unused-code checks:** N/A — PR 1's §1–§2 cover them. This branch only widened one pattern, and the self-test has fixtures for it.
- **`/maid` and the guidance files:** N/A — no code runs from them. Reading the guidance diff is a step in the smoke checklist.
- **File upload across orgs:** N/A here — that merge was dropped to keep its org check in both places, and a new test holds the two the same.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off

- [ ] Every probe walked; findings resolved or waived with a reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
