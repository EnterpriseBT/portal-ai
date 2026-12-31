# Worktree OAuth callbacks — Condensed design (#1487)

**Issue:** [EnterpriseBT/portal-ai#1487](https://github.com/EnterpriseBT/portal-ai/issues/1487) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A worktree's API copies the main checkout's Google and Microsoft redirect URIs, so signing in to either from a worktree returns to the main checkout's API on :3001. No worktree can walk a Google Sheets or Excel connector. `worktree:up` should point both at the slot's own API. The change is in the root `scripts/`, plus docs; no app source changes.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `envFilesFor(cfg, main)` | `scripts/worktree-stack.lib.mjs` | Sets the slot's keys in `apps/api/.env`: ports, URLs, database, Redis. Neither redirect URI is among them |
| `mainUrls()` | `scripts/worktree-stack.mjs` | Parses the main checkout's `apps/api/.env`, but returns only the database and Redis URLs |
| `removeEnvFiles()` | `scripts/worktree-stack.mjs` | Calls `envFilesFor` with placeholder URLs to list file names, so the new input must be optional |
| `writeEnvFile()` | `scripts/worktree-stack.lib.mjs` | Rewrites a slot-owned key on every `worktree:up`, so existing worktrees are fixed by running it again |
| Who reads the values | `apps/api/src/services/google-auth.service.ts:128`, `:165`; `apps/api/src/services/microsoft-auth.service.ts:153`, `:194` | Sent as `redirect_uri` for both the sign-in and the token exchange. The provider refuses an address that isn't registered |
| Self-test | `scripts/worktree-stack.self-test.mjs` | Run by `npm run lint:worktree-stack`, a CI step |
| Docs that go stale | `docs/LOCAL_DEVELOPMENT.md:37` | Says the Google and Microsoft sign-ins work in the main checkout only |

## Decision — which values are rewritten

- **A. Always build the URI** from the slot's API port and a path written in the script. This would overwrite an ngrok address and duplicate the callback paths.
- **B. Rewrite only a local value, and only its port.** Keep the scheme, host and path from the main checkout's value.

**Decision: B**, as the ticket proposes:
- "Local" means the host is `localhost`, `127.0.0.1` or `[::1]`. `assertLocalServer` also accepts compose service names, which a browser can't open, so it isn't reused.
- A non-local, empty, missing or unparseable value is not a slot key: the line is copied as it is, and `worktree:up` doesn't fail on it.
- A worktree that needs another local callback can't keep a hand edit, because `worktree:up` owns the key. That is how `WEB_APP_URL` already behaves.

## Plan — 1 slice

**Files**
- Edit: `scripts/worktree-stack.lib.mjs` — a small helper that moves a local URL to a port, and the two keys in `envFilesFor` when it applies.
- Edit: `scripts/worktree-stack.mjs` — `mainUrls()` also returns the two redirect URIs.
- Edit: `docs/LOCAL_DEVELOPMENT.md` — correct line 37, and add the one-time step: register `http://localhost:30<n>1/api/connectors/google-sheets/callback` on the local Google OAuth client and `…/microsoft-excel/callback` on the local Microsoft app registration, for each slot you use.
- No release note: `lint:release-notes` covers app and package source only.

**Tests** — edit `scripts/worktree-stack.self-test.mjs`. Written first; case 1 must fail on the current source.
1. For slot 2, both local URIs come out on port 3021 with their paths kept.
2. An ngrok URI, an empty one and a missing one add no key.

Run `npm run lint:worktree-stack`.

## Smoke (manual, against your dev stack)

Slot 5: web on http://localhost:3050, API on :3051.

### Regression proof

- [ ] Proof reviewed — backend

**`npm run regression-proof -- --base origin/main` verdict: no proof** ("The branch has no new or changed tests"). It looks only at jest tests inside `apps/` and `packages/`; this fix's test is the repo-level `scripts/worktree-stack.self-test.mjs`.

**Same check by hand:** the branch's self-test beside `scripts/worktree-stack.lib.mjs` from the merge base `47215cd3`, in a scratch folder. It fails there on the assertion (exit 1):

```
✕ a local OAuth callback moves to the slot's API; any other is left alone
  Expected values to be strictly deep-equal:
+ actual - expected

+ {}
- {
-   GOOGLE_OAUTH_REDIRECT_URI: 'http://localhost:3021/api/connectors/google-sheets/callback',
-   MICROSOFT_OAUTH_REDIRECT_URI: 'http://127.0.0.1:3021/api/connectors/microsoft-excel/callback'
- }

worktree-stack self-test: 1 of 25 case(s) failed
```

On the fix (`npm run lint:worktree-stack`, exit 0):

```
worktree-stack self-test: 25 case(s) passed
```

### Walkthrough

- [ ] In the worktree, run `npm run worktree:up`. In its `apps/api/.env`, both redirect URIs name `localhost:3051`. The main checkout's file still names 3001. — backend
- [ ] Run `worktree:up` again. It doesn't report writing `apps/api/.env`. — backend
- [ ] Slot 5's two callbacks are registered in the Google and Microsoft consoles (done by the user, 2026-12-31). — manual
- [ ] Start the stack, open Connectors → Add connector → Google Sheets, and sign in. You return to the slot's stack and the flow continues to choosing a spreadsheet. — manual
- [ ] The same with Microsoft Excel. — manual

## Out of scope

- Registering the callbacks automatically: both consoles are changed by hand.
- `stripe listen` and the ngrok tunnel, which stay with the main checkout.
