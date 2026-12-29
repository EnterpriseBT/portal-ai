# Concurrent dev stacks from git worktrees — Discovery

**Issue:** [EnterpriseBT/portal-ai#1237](https://github.com/EnterpriseBT/portal-ai/issues/1237) (Task, `full`)

**Why this exists.** Parallel tickets run in git worktrees, but only `/workspace` can run the app. A worktree has none of the git-ignored files the stack needs, and every checkout wants the same ports, database and Redis. So a branch can't be walked while another holds the stack, a walk can silently test the wrong branch, and one branch's migration lands under the others. On #1419 the env files had to be copied in and removed by hand for each walk.

This is the setup that gives each worktree its own running stack, tests and sign-in, and removes them when the worktree goes.

## The current shape

### Ports and URLs

| Piece | Location | Today |
|---|---|---|
| Web port and `/api` proxy | `apps/web/vite.config.ts:265-283` | Pinned to 3000 and `localhost:3001`, no `strictPort`: Vite takes the next free port silently |
| Web waits for the API | `apps/web/package.json:7` | `wait-on tcp:3001`, which another stack's API would satisfy |
| API port and URLs | `apps/api/src/environment.ts:5-8, 130-134, 179, 197` | Already env-driven: `PORT`, `CORS_ORIGIN`, `PUBLIC_API_BASE_URL`, `WEB_APP_URL`, OAuth redirects |
| ngrok | `apps/api/package.json:8` | `dev` always opens a tunnel to 3001 |
| Site, Storybooks | `apps/site/astro.config.mjs:21`, `packages/core/package.json:72`, `apps/web/package.json:17` | Pinned to 3002, 7006, 7007 |
| CLIs' `local` URLs | `packages/cli-env/src/registry.ts:51-52` | Pinned; overrides can't replace a built-in (`:126-129`) |
| Ports published to the host | `docker-compose.yml:10-19` | 3000–3002, 7006, 7007, 9092, 8025 |

**A shell `PORT=…` does nothing.** Turbo runs `dev` in strict env mode and the task declares no env (`turbo.json:35-41`), so values must come from the `.env` files. The main `apps/api/.env` also has no `WEB_APP_URL`, so a worktree's file must add one.

### Data services

- **Redis:** every connection comes from `redisConnection()` (`apps/api/src/utils/redis.util.ts:32-42`), so an index in `REDIS_URL` isolates all keys and both job queues. There are 16 databases: the dev stack uses 0 and `packages/e2e/e2e-stack.sh:83` uses 5.
- **Redis channels aren't isolated by an index.** `job:events:<id>`, `portal:events:<id>` and `portal-turn-cancel:<id>` reach every stack. They are named by row id, so they only collide when two databases share rows.
- **Postgres:** advisory locks and extensions belong to one database. The `portalai_sql_reader` role is shared by the whole server, so teardown must never drop it.
- **File storage:** keys are `<UPLOAD_S3_PREFIX>/<orgId>/<uploadId>/<file>` (`file-upload-session.service.ts:254`). A stack deletes only objects its own rows name.
- **Boot sweep:** jobs with no queue entry are failed (`job-reconciliation.service.ts:75-103`), so an existing database pointed at a new Redis index loses its running jobs.

### Integration tests

**The issue says per-branch test databases exist. They don't.** Every checkout uses `portal_ai_test` (`apps/api/src/__tests__/__integration__/setup.ts:21-23`), and setup truncates it (`:75-106`). Two worktrees running the suite wipe each other's data. The suite also defaults to Redis database 0, the dev stack's (`:43`).

### Bootstrap, sign-in and sessions

- `portalops local provision` migrates, seeds, applies tiers and can create the test org (`packages/devops-cli/src/commands/local.ts:151-195`). It creates no database or env file.
- The CLIs read their own package's `.env`, whose `DATABASE_URL` wins over the API's (`packages/cli-env/src/spawn.ts:77-79, 97`). **A copied CLI `.env` would point a worktree's commands at the main database.**
- **The `e2e-fixture` org** lands on `standard` (`packages/e2e/package.json:21`), which has no map tools or SQL view filters (`tier-catalog.ts:155-170`). `enterprise` has both (`:281-284`); `demo` has no SQL filters. On #1419 this meant setting data up by hand.
- **Saved sign-ins are tied to the port.** They hold `localStorage` for `http://localhost:3000` only. The web app builds its Auth0 URLs from `window.location.origin` (`Auth0Session.provider.tsx:67-138`), so it needs no change.
- **The local Playwright server** reads the relative path `packages/e2e/.auth/storageState.json` when the Claude session starts (`.mcp.json`).
- **Nothing says which checkout serves a stack.** `/api/health` returns version and SHA, which are `dev` and `local` here (`health.router.ts:80-84`). `/smoke-walk` checks only that `:3000` responds (`.claude/skills/smoke-walk/SKILL.md:40-42`).

## The design space

### Decision 1 — How a worktree gets its ports

Auth0's docs allow a wildcard only in a subdomain, so each web port must be listed exactly in the local tenant.

- **A. Calculate from the ticket number** (Sanjay's comment: `3000 + (n % 300) * 10`). No stored state, but 300 possible ports, and two tickets can land on the same one.
- **B. A small numbered pool.** Bootstrap claims the lowest free slot and records it in one file all worktrees share.
- **C. Any free port at start.** Nothing to manage, but Auth0 can't know it.

| | A | B | C |
|---|---|---|---|
| Works with Auth0's exact list | No (300 URLs) | Yes (8 URLs) | No |
| Collisions | Possible | None, claims are exclusive | None |
| Stored state | None | One small file | None |

**Lean: B, eight slots.** Slot *n* gets web `3000+10n`, API `3001+10n`, site `3002+10n`: 3010/3011/3012 up to 3080/3081/3082. The main checkout is slot 0 and doesn't change.

### Decision 2 — How a stack reads its settings

- **A. Env files written by the bootstrap.** Each app already reads its own `.env`. The bootstrap copies the main file and replaces the values that differ.
- **B. Shell variables passed through turbo.** Needs every variable declared, and a plain `npm run dev` in a new terminal would start on the main ports.

**Lean: A.** `npm run dev` stays the only command. Vite reads its port, proxy target and `wait-on` port from the env with today's values as defaults, and `strictPort` turns a taken port into an error.

### Decision 3 — What goes in the worktree's database

- **A. A new database, migrated and seeded.** Measured today: 3 s to migrate and 4 s to seed on the in-memory test server.
- **B. Clone a prepared template** (Sanjay's comment). The copy took 0.1 s, but the template needs refreshing as migrations land, and one branch's migration could get into it.
- **C. Clone `portal_ai`.** Real data at once, but shared row ids make Redis channels cross between stacks, and either stack could delete the other's uploaded files.

| | A | B | C |
|---|---|---|---|
| Time | ~7 s | ~0.1 s plus upkeep | <1 s |
| Isolated from other stacks | Yes | Yes | No |
| Can go stale | No | Yes | No |

**Lean: A.** Seven seconds doesn't justify maintaining a template.

### Decision 4 — Redis isolation

- **A. One database number per slot:** slots 1–8 use 8–15.
- **B. A key prefix per worktree.** No limit, but every key and both queues would need it, in production code, for a dev-only need.

**Lean: A.** Eight slots fit the 16 databases, so the server needs no setting change.

### Decision 5 — Test databases

- **A. One per slot** (`portal_ai_test_<slot>`), chosen when no `INTEGRATION_TEST_DATABASE_URL` is set.
- **B. Leave it shared** and keep running one suite at a time.

**Lean: A.** Wiping another session's run is the same problem this ticket exists for. The suite reads the slot from the shared file, and uses that slot's Redis number. CI and the main checkout keep today's names.

### Decision 6 — Where the command lives

- **A. `portalops local worktree …`.** Next to `provision`, but the CLI must be installed and built first, which a new worktree isn't. Running main's copy would mix main's env with the worktree's scripts.
- **B. A plain Node script** run as `npm run worktree:up`, `worktree:status` and `worktree:down`. It installs and builds first, then calls the worktree's own `portalops local provision`.

**Lean: B.** It has to work before anything is built.

### Decision 7 — How a walk knows it has the right stack

- **A. `/api/health` reports the checkout path and branch** in development only.
- **B. The skill looks up the process on the port** and its folder. No app change, but only works on Linux in the same container, and it's easy to skip.

**Lean: A, for both servers.** The API and Vite each report their own checkout, so a mixed pair is caught. Outside development the field is absent, since a path must never reach a deployed response.

### Decision 8 — Signing in from a worktree

- **A. Sign in per worktree.** Bootstrap runs the existing `e2e:auth` against the slot's URL.
- **B. Copy the main sign-in and change its port.** Faster, but both copies would then use the same refresh token. If the tenant rotates them, using one copy signs out the other.

**Lean: A.** This also creates the user rows the test org needs, so the order is: start the stack, sign in, then seed the org.

## Tradeoff comparison

| | Slot pool | Env files | New database | Redis number | Test database | Script | Health field | Own sign-in |
|---|---|---|---|---|---|---|---|---|
| Changes shipped code | No | Dev config only | No | No | No | No | Yes, dev only | No |
| Changes the main checkout | No | No, same defaults | No | No | No | No | Adds a field | No |
| Needs a vendor step | Yes, Auth0 | No | No | No | No | No | No | Uses Auth0's |

## Recommendation

1. A pool of eight slots, recorded in one file in the shared git directory. Claims are exclusive, so two bootstraps can't take the same slot.
2. `npm run worktree:up` installs, builds, claims a slot, writes the env files, creates the database, migrates, seeds and provisions tiers. It is safe to run again.
3. Before changing anything it checks Postgres, Redis and the slot's ports, and each error names the fix. If a later step fails, running it again continues from there.
4. The env files are written for the API, web, both CLIs and e2e. Each `DATABASE_URL` points at the slot's database, and `WEB_APP_URL` is always set.
5. `npm run worktree:up -- --e2e` starts the stack if needed, signs in the test users and seeds `e2e-fixture` on `enterprise`, so maps and SQL filters can be walked. The main checkout's `e2e:seed` moves to the same tier.
6. Web and API ports come from the env, with today's values as defaults and `strictPort` on.
7. The dev log is per slot, and worktree stacks open no ngrok tunnel.
8. Integration tests use the slot's own database and Redis number.
9. The API and Vite report checkout and branch in development. `/smoke-walk` compares both with its own worktree and refuses on a mismatch, naming what it found.
10. `npm run worktree:down` drops the slot's two databases, clears its Redis number and frees the slot. It refuses while the stack is running, and only touches names recorded for that slot. A worktree that was never set up is a clean no-op.
11. `npm run worktree:status` lists the slots and marks any whose folder is gone, which `worktree:down <slot>` then clears.
12. Google, Microsoft and Stripe webhook testing stays on the main checkout, because each needs a fixed registered address.

## Open questions

1. **Can the local Auth0 tenant take the eight ports?** It needs `http://localhost:3010` to `:3080` added to callback URLs, logout URLs and web origins. That is a write to a vendor account, so you'd run it, or approve it. **Lean: you add all eight once, and the exact values go in `docs/AUTH0_CLI_OPS.md`.**
2. **How does a Claude session's browser get the worktree's sign-in?** It loads when the session starts. **Lean: run `worktree:up` first, then start the session in the worktree.** For a session that moves into a worktree later, `/smoke-walk` says to restart the Playwright server.
3. **Can you open a worktree's app from your own browser?** Compose publishes only the main ports, and VS Code usually forwards others when they open. **Lean: publish the slot ports in `docker-compose.yml`, so it doesn't depend on the editor.** It takes effect at the next container rebuild.
4. **Should Storybook get slot ports?** The issue says "where they're used". **Lean: yes, from the env (7016/7017 for slot 1), but not started by `dev`.** UI tickets need a Storybook sign-off, so two can be open together.
5. **How many stacks can run at once?** The container has 23 GB, with 14 GB free when checked. A stack's memory use isn't measured. **Lean: eight slots can exist, and the docs give a running limit once the first slice measures it.**
6. **Should `git worktree remove` clean up by itself?** Git has no hook for it. **Lean: no. `worktree:down` runs first, and `worktree:status` finds anything left behind.**

## Enterprise-scale considerations

- **Concurrency & correctness** — Two bootstraps can start together. **Lean: claim a slot by creating its file exclusively, so the second gets the next one.**
- **Accuracy & auditability** — N/A because this is local development data.
- **Failure modes** — The costly mistake is touching the wrong database. **Lean: stop on doubt.** Teardown refuses any name that isn't the slot's own, and never falls back to `portal_ai`.
- **Scale & unbounded growth** — Capped at eight slots; a ninth bootstrap fails and lists who holds them. Each stack opens up to 10 main database connections of the server's 100.
- **Multi-tenancy** — N/A for tenants. The health field is the one shipped change. **Lean: absent unless the API runs in development, with a test for it.**
- **Contract stability** — The slot file is internal. The env names keep today's defaults, so nobody using only the main checkout notices.
- **Data lifecycle** — Data lives as long as the worktree. Files in s3mock stay behind, since it's disposable.

## What this doesn't decide

- **Remote dev environments, or CI's sharding.** Out of scope in the issue.
- **Separate s3mock or Mailpit.** New databases have new ids, so files can't collide. Mailpit shows every stack's mail in one inbox.
- **Running `e2e-stack.sh` twice.** It pins its own ports and database for CI's specs, and nobody needs two at once locally.
- **Google, Microsoft and Stripe callbacks per slot.** Each needs vendor registration per port, for a rare need.

Two statements in the issue need correcting with this doc: per-branch test databases don't exist, and s3mock files are keyed by organization and upload, not by content.

## Next step

`docs/WORKTREE_DEV_STACKS.spec.md` pins the slot file, script commands, env names, health field and error messages. `docs/WORKTREE_DEV_STACKS.plan.md` then slices it, roughly: ports from the env; the slot file with `up`, `status` and `down`; test databases per slot; the health field with the `/smoke-walk` check; and test sign-in with the docs.
