# release-notes — Adversarial Review

Adversarial probes for [#1128](https://github.com/EnterpriseBT/portal-ai/issues/1128): per-PR release-note entries, the compile/preflight CLI, Help → Version history, and the once-per-user "Version X has new release notes" notice with its `GET`/`PUT /api/profile/release-notes*` endpoints. **Branch under test:** `feat/1128-release-notes` (PR [#1157](https://github.com/EnterpriseBT/portal-ai/pull/1157)).

What this change exposes:
- two caller-scoped endpoints, one of which writes the caller's row (exempt from the read-only org gate);
- a CI gate and release tooling that a contributor could try to slip past, or that could break the release;
- client state that has to stay right across tabs, orgs, deploy skew and rollbacks.

No org data is read or written, so tenant probes check that nothing crosses users or orgs.

**API probes replay the app's own session.** In the walk browser, capture the `Authorization` header from any `/api/*` request the page makes (Playwright route), then send the probe with `page.request` and that header. `psql` means `cd /workspace/apps/api && set -a && . ./.env && set +a && psql "$DATABASE_URL"`.

## Preflight

### Environment
- [ ] `git checkout feat/1128-release-notes && npm install && npm run build --workspace @portalai/core && npm run dev` (web :3000, API :3001); migration 0145 applied (`cd apps/api && npm run db:migrate`). — backend
- [ ] Playwright MCP available; the e2e owner (`qa@portalsai.io`) and member (`e2e-member@portalsai.io`) sessions exist (`npm run --workspace @portalai/e2e e2e:auth:all`).

### Fixtures
- [ ] Fixture releases on a never-pushed scratch branch, as in the smoke doc: `git checkout -b smoke/1128-adv`, then `npm run release-notes:compile -- --version v1.4.0 --date 2026-11-20`, add one `kind: feature` and one `kind: fix` entry, then `… --version v1.5.0 --date 2026-11-30`, and commit. Then `npm run build --workspace @portalai/core && touch apps/api/src/routes/profile.router.ts`. — backend
- [ ] The walk user belongs to **two** orgs (any `qa@portalsai.io` membership besides `e2e-fixture`).

### Reset between runs
- [ ] `psql -c "UPDATE users SET release_notes_seen_version = NULL WHERE email IN ('qa@portalsai.io','e2e-member@portalsai.io');"` — backend
- [ ] When done: `git checkout feat/1128-release-notes && git branch -D smoke/1128-adv`, rebuild core, touch the profile router, reset marks. — backend

## §1 — Boundary & limit inputs
- [ ] `PUT /api/profile/release-notes-seen` with `{"version":"99999999999.0.0"}`, which the regex allows but overflows `int`. Expected SAFE: `400 PROFILE_RELEASE_UNKNOWN`, decided before any SQL runs; no 500, no `22003` in the API log, mark unchanged.
- [ ] Same with `{"version":"0.0.0"}` and `{"version":"1.4.0"}` while the mark is `1.5.0` → expected SAFE: `400` for 0.0.0; `200 {"releaseNotesSeenVersion":"1.5.0"}` for 1.4.0 (the mark never lowers).
- [ ] A 1 MB `version` string → expected SAFE: `400 PROFILE_INVALID_PAYLOAD` (or the body-size limit's 413); the API stays up and the log line isn't 1 MB.
- [ ] Open `/help?tab=version-history#version-history-entry-` followed by 5,000 characters, and `#version-history-entry-9-9-9` (no such version). Expected SAFE: the tab opens with the newest version expanded, nothing scrolls, no console error.
- [ ] Compile with `--date 2026-13-45` (passes the `YYYY-MM-DD` shape, but isn't a date). Expected SAFE: compile refuses it. If it's accepted, the core invariants test must fail on the record in CI (`release-notes.util.test.ts` → valid dates). — backend

## §2 — Malformed & injection input
- [ ] `PUT` with each body: `{"version":1.4}`, `{"version":null}`, `["1.4.0"]`, `{"version":"1.4.0'; DROP TABLE users;--"}`, `{"version":"1.4.0\u0000"}`, `{"version":"1.4.0","userId":"<another user's id>"}`. Expected SAFE: every one is `400` (`PROFILE_INVALID_PAYLOAD`, or `REQUEST_INVALID_CHARACTERS` for the NUL); `users` unchanged for everyone.
- [ ] `PUT` with `Content-Type: text/plain` and with a form-encoded body → expected SAFE: `415 REQUEST_UNSUPPORTED_MEDIA_TYPE`.
- [ ] `GET /api/profile/release-notes?userId=<another user's id>&email=e2e-member@portalsai.io` → expected SAFE: `200` with the **caller's** own `created` / mark; the query is ignored.
- [ ] An entry whose body is `He said "hi" \ and used ${x} and </script> and an emoji 🎉 and U+2028 here`, with `kind: feature`. Compile it → expected SAFE: `release-notes.data.ts` still type-checks and round-trips (`readDataFile` returns the exact string). The Version history tab shows it as literal text: no markup, no script, no broken layout. — backend, then agent for the render
- [ ] A frontmatter with `kind: feature` twice, a `kind: none` plus a body full of `#123` and URLs, a CRLF file and a UTF-8 BOM file → expected SAFE: `lint:release-notes` reports a clear error or treats each consistently. It never crashes with a stack trace, and `none` bodies are never compiled. — backend

## §3 — Concurrency & races
- [ ] With the arrival notice up, double-click **Dismiss** as fast as possible → expected SAFE: one `PUT` in the network log (in-flight dedupe), banner closed, mark `1.5.0`.
- [ ] Two tabs, both showing the notice (mark NULL). Dismiss in tab A, then **See what's new** in tab B within a second → expected SAFE: both requests `200`, mark `1.5.0`, both banners closed. Tab B's link still lands on the 1.5.0 notes.
- [ ] Send `PUT {"version":"1.5.0"}` and `PUT {"version":"1.4.0"}` in parallel (`Promise.all`) 10 times → expected SAFE: the mark ends at `1.5.0` every time, never `1.4.0`.
- [ ] **Deploy skew:** the web knows 1.5.0 but the API doesn't. Rebuild core with an extra 1.6.0 record **without** reloading the API (don't touch the router), reset the mark and load the dashboard. Expected SAFE: the banner names 1.6.0; Dismiss gets `400 PROFILE_RELEASE_UNKNOWN`; the banner still closes for this page load; the API log shows a `warn` (not `error`) "Release-notes acknowledgement refused"; nothing 500s. After the API reloads, the next load shows the notice again. — backend for the skew setup

## §4 — Auth & permission boundaries
- [ ] `GET /api/profile/release-notes` and `PUT …/release-notes-seen` with no `Authorization` header, and with a garbage bearer → expected SAFE: `401`, no data in the body.
- [ ] As **e2e-member** (no write grants): see and dismiss the notice → expected SAFE: `200`, only `e2e-member`'s mark changes (`psql`), and the owner's mark is untouched.
- [ ] As **owner**, there's no way to set another user's mark: no route takes a user id, and the body's strict schema refuses extras (see §2). Expected SAFE: confirmed by the 400s above.

## §5 — Multi-tenant isolation
- [ ] Acknowledge in org A, then switch to org B (org switcher) → expected SAFE: no notice in org B. The mark belongs to the user, not the membership, so org B replays nothing.
- [ ] `GET /api/profile/release-notes` after the switch → expected SAFE: the same `created` / mark as before; nothing org-specific in the payload.

## §6 — State & lifecycle abuse
- [ ] **Rollback:** set the mark to `9.0.0` (`psql`) → expected SAFE: no notice. Version history still lists 1.5.0 and 1.4.0, and nothing errors. — backend for the setup
- [ ] **Malformed stored mark:** `psql -c "UPDATE users SET release_notes_seen_version = 'garbage' WHERE email='qa@portalsai.io';"`. Load the dashboard → expected SAFE: no notice and no crash; `GET` returns `"garbage"`. Then `PUT {"version":"1.5.0"}` → expected: a `500` (the `::int[]` cast fails) is a **finding**; safe is `200` raising the mark or a clean 4xx. Reset afterwards. — backend for the setup
- [ ] **Lapsed org:** with `organizations.entitlement_through = 1` on the current org, the ack still works (`200`), and a normal write (rename a station) is refused with `ORG_ENTITLEMENT_EXPIRED`. Restore afterwards. Expected SAFE: the exemption covers only the ack.
- [ ] Exemption reach: in the lapsed org, `PUT /api/profile/release-notes-seen-x`, `PUT /api/profile/release-notes-seen/../../stations/<id>` and `PUT /api/profile/release-notes-seen%2F..%2Fx` → expected SAFE: `404` (or `403 ORG_ENTITLEMENT_EXPIRED`); never a write to another route.
- [ ] **User row missing:** sign in as a user whose `users` row was soft-deleted (`deleted` set via `psql` on a scratch user) → expected SAFE: `GET` returns nulls and no notice; `PUT` returns `404 PROFILE_USER_NOT_FOUND`; nothing 500s. Restore afterwards. — backend for the setup

## §7 — Misuse sequences
- [ ] **Sneaking past the entry check.** On a scratch branch that changes `apps/api/src/…`, instead of adding an entry: (a) rename another PR's existing entry (`git mv release-notes/unreleased/1127-portals-private-by-default.md …/9999-mine.md`); (b) delete another PR's entry; (c) edit one. Expected SAFE: `lint:release-notes` fails for (a), (b) and (c). If a rename passes as "this branch's own entry" (`R` counts as added), that is a **finding**. — backend
- [ ] **Compile misuse:** compile `v1.6.0`, then `--amend --version v1.6.0` with **no** new entries → expected SAFE: no change, no crash. `--amend --version v1.5.0` while the newest is 1.6.0 → refused. `--version v1.4.9` (older than the newest) → refused, and entries are untouched. — backend
- [ ] **Preflight misuse:** `preflight --version v1.5.0-rc1`, `--version ""`, `--version 'v1.5.0; rm -rf /'` → expected SAFE: refused as not `vMAJOR.MINOR.PATCH`; nothing executes. — backend
- [ ] **Back button:** after **See what's new** lands on Version history, press Back → expected SAFE: back on the previous page, no notice, and no second `PUT`.
- [ ] **Keyboard only:** Tab to the notice through **Skip to notifications**, then Enter on **See what's new** → expected SAFE: lands on the notes and focus moves to the page's `h1` (route announcer). Escape on the banner does nothing destructive.
- [ ] **Help search on the tab:** type `/help?tab=version-history&q=x` or search on another tab, then switch to Version history → expected SAFE: no search box there and the list isn't filtered.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (user email, org id, version, mark value):
