# Concurrent dev stacks from git worktrees — Spec

**Issue:** [EnterpriseBT/portal-ai#1237](https://github.com/EnterpriseBT/portal-ai/issues/1237) · **Discovery:** `docs/WORKTREE_DEV_STACKS.discovery.md`

Pins the slot table, the `worktree:*` commands, the env files they write, the port settings each app reads, the test databases, and how a stack says which checkout it serves.

## Key decisions (flag for review)

1. **Eight slots.** Names, ports and Redis numbers all come from the slot number, so nothing else is stored or chosen.
2. **Env files are the only settings channel.** `npm run dev` stays the one command.
3. **A new database per slot,** migrated and seeded. No template.
4. **Stop on doubt.** `worktree:down` can only name a slot's own databases and Redis number, and nothing falls back to the main ones.
5. **A stack reports its checkout only under nodemon and Vite's dev server.** `NODE_ENV` is a weaker switch: the API image sets `production`, but the code defaults to `development` (`apps/api/src/environment.ts:2`), so a build run any other way would report its path.
6. **`worktree:down` deletes the env files it wrote.** Left behind, they would point an old worktree at a slot another one now holds.
7. **The `e2e-fixture` org moves to `enterprise`,** in the main checkout too.

## Scope

### In scope

The commands, slot files and env files; ports from the env for web, API, site and Storybook; per-slot dev and test databases; the checkout report and the `/smoke-walk` check; published ports; docs.

### Out of scope

- Google, Microsoft and Stripe callbacks, and ngrok, on a slot. They stay on the main checkout.
- `e2e-stack.sh`, CI, s3mock and Mailpit.
- Copying the app-dev and prod QA sign-ins into a worktree. Run `e2e:auth:app-dev` there if needed.
- Writing to the Auth0 tenant. You add the URLs.

## Surface

### Slots — `scripts/worktree-stack.lib.mjs` (new)

`slotConfig(n)` for `n` from 1 to 8. Anything else throws.

| Field | Slot *n* | Slot 1 | Main checkout |
|---|---|---|---|
| `webPort` / `apiPort` / `sitePort` | `3000` / `3001` / `3002` + 10*n* | 3010 / 3011 / 3012 | 3000 / 3001 / 3002 |
| `coreStorybookPort` / `webStorybookPort` | `7006` / `7007` + 10*n* | 7016 / 7017 | 7006 / 7007 |
| `database` | `portal_ai_w<n>` | `portal_ai_w1` | `portal_ai` |
| `testDatabase` | `portal_ai_test_w<n>` | `portal_ai_test_w1` | `portal_ai_test` |
| `redisDb` | 7 + *n* | 8 | 0 |
| `logPath` | `/tmp/portalai-dev-w<n>.log` | | `/tmp/portalai-dev.log` |

**Slot file:** `<git common dir>/portalai-stacks/<n>.json`, holding `{ "slot": n, "path": "<worktree root>", "createdAt": "<ISO time>" }`. All worktrees share that directory, and git ignores it.

**`claimSlot(dir, path)`**
- Returns the slot already recorded for `path`, if any.
- Otherwise creates the lowest free file with the exclusive flag (`wx`). On `EEXIST` it tries the next.
- It then reads the directory again. If the same path holds two slots, it keeps the lower and frees the other.
- With none free, it fails and lists each slot's path.

### Commands — `scripts/worktree-stack.mjs` (new)

Root `package.json` scripts `worktree:up`, `worktree:status`, `worktree:down` and `worktree:check`. Exit codes: `0` done, `1` failed, `2` wrong usage. Every failure prints one line saying what is wrong and one saying what to run.

**`worktree:up [-- --e2e]`**, from inside a worktree:

1. Refuse in the main checkout.
2. Check Postgres, the test Postgres, Redis, and the main checkout's env files. Nothing is changed before this passes.
3. Claim a slot. A newly claimed slot is released again if one of its ports is taken, or if its databases or Redis number already hold something.
4. Write the env files.
5. `npm ci`, skipped when `node_modules/.package-lock.json` is newer than `package-lock.json`.
6. Build core, spreadsheet-parsing and the devops CLI with their dependencies.
7. Create the two databases if missing.
8. Run the worktree's own `portalops local provision` (migrate, seed, tiers).
9. Print the slot, URLs and database.

Rules:
- **Running it again** repeats steps 5–8 as needed and keeps the data. That is also how a worktree picks up new migrations.
- **Children get the slot's values explicitly,** so a `DATABASE_URL` exported in the shell can't send a migration to the main database.
- **A record with databases but no env files** is a leftover from a removed worktree. It fails and names `worktree:down`.
- **`--e2e`** then signs in the owner, admin and member (`e2e:auth:all`) and runs `e2e:seed`. If the stack isn't running, it starts it for this and stops it afterwards.

**`worktree:status`** lists each claimed slot: number, path, branch, web URL, running or stopped, and `folder missing` when the path is gone.

**`worktree:down [-- <n>]`**, for this worktree's slot or the one given:

1. No slot: say so and exit `0`.
2. Refuse if the slot belongs to another folder that still exists, or if any of its ports is in use.
3. Drop both databases, clear the Redis number, delete the env files and `packages/e2e/.auth/*.storageState.json`, then delete the slot file last, so a failure can be run again.

`assertSlotTarget(name, n)` guards every drop and clear. It accepts only that slot's exact names and Redis 8–15. The shared `portalai_sql_reader` role is never touched.

**`worktree:check`** reads both reports below for this checkout's ports. Success prints the web URL. Otherwise it exits `1`, naming what is down, or the checkout and branch it found. It works in the main checkout too.

### Env files written

Each is a copy of the main checkout's file with these keys set. An existing file keeps its other lines, and only these keys are corrected.

| File | Keys set |
|---|---|
| `apps/api/.env` | `PORT`, `CORS_ORIGIN`, `WEB_APP_URL`, `PUBLIC_API_BASE_URL`, `DATABASE_URL`, `REDIS_URL`, `DEV_TUNNEL=off` |
| `apps/api/.env.test` | `INTEGRATION_TEST_DATABASE_URL`, `REDIS_URL` (only these two) |
| `apps/web/.env` | `WEB_PORT`, `API_PORT`, `STORYBOOK_PORT`, `VITE_SITE_URL` |
| `apps/site/.env` | `SITE_PORT`, `SITE_APP_URL` (`SITE_CONFIG_URL` stays unset, so the site uses its sample data as it does today) |
| `packages/core/.env` | `STORYBOOK_PORT` |
| `packages/devops-cli/.env`, `packages/admin-cli/.env` | `DATABASE_URL` |
| `packages/e2e/.env` | `E2E_BASE_URL` |

- The main checkout has no `.env` in `apps/site` or `packages/core`, so those are created with only these keys.
- Database and Redis hosts and credentials come from the main URLs; only the database name or number changes.
- Files are written with mode `600`. `.gitignore` gains `.env.test`.

### Ports from the env

Every default is today's value.

| File | Change |
|---|---|
| `apps/web/package.json` | `dev` loads `.env`, waits on `${API_PORT:-3001}`; `storybook` uses `${STORYBOOK_PORT:-7007}` |
| `apps/web/vite.config.ts` | `port` from `WEB_PORT`, proxy target from `API_PORT`, `strictPort: true` |
| `apps/api/package.json` | the tunnel uses `${PORT:-3001}`, and prints one line instead when `DEV_TUNNEL=off` |
| `apps/api/src/config/swagger.config.ts:945` | server URL uses `environment.PORT`, default 3001 |
| `apps/site/package.json`, `astro.config.mjs` | `dev` loads `.env`; `port` from `SITE_PORT`; `vite.server.strictPort` makes a taken port an error. `astro dev` gains `--ignore-lock`: when an agent starts it, Astro otherwise detaches and outlives the stack |
| `packages/core/package.json` | `storybook` uses `${STORYBOOK_PORT:-7006}` |
| root `package.json` | `dev:agent` writes to this checkout's `logPath` |
| `docker-compose.yml` | `dev` also publishes 3010–3012 … 3080–3082 and 7016–7017 … 7086–7087 |

### Which checkout serves a stack

**API:** `GET /api/health` gains an optional field (`packages/core/src/contracts/health.contract.ts`):

```ts
checkout: z.object({ path: z.string(), branch: z.string().nullable() }).optional()
```

- `readCheckout()` in `apps/api/src/utils/checkout.util.ts` asks git on each request, so a branch switch shows at once. `branch` is `null` on a detached HEAD.
- It returns `undefined` unless `DEV_CHECKOUT` is `1`. Only `apps/api/nodemon.json` sets it, never an env file or `.env.example`. A git failure also returns `undefined`, and health stays `200`.
- The `HealthResponse` schema in `swagger.config.ts` gets the field.

**Web:** Vite's dev server answers `GET /__checkout` with the same object. The plugin has `apply: "serve"`, so no build contains it.

### Integration tests — `apps/api/src/__tests__/__integration__/setup.ts`

Before reading any variable, it loads `apps/api/.env.test` if the file exists. Variables already set win, so CI is unchanged.

### `/smoke-walk` — `.claude/skills/smoke-walk/SKILL.md`

- Preflight starts with `npm run worktree:check`, stops the walk if it fails, and uses the URL it prints instead of `http://localhost:3000`.
- If the page lands on login although `.auth/storageState.json` exists, it says to restart the Playwright server, which loads sign-ins only when it starts.

### Test org — `packages/e2e/package.json`

`e2e:seed` adds `--tier enterprise`. If that tier is missing, the existing error names `portalops tier apply`. The main checkout's local database has only `standard` today, so it needs one `portalops local provision --env local --yes` first.

### Auth0 (your step)

For slots 1–8, `http://localhost:3010` to `http://localhost:3080` in steps of 10, added to the local tenant application's callback URLs, logout URLs and web origins. `docs/AUTH0_CLI_OPS.md` lists them.

No table, migration or seed changes.

## TDD test plan

Run with `npm run test:unit` or `npm run test:integration` in each package. Root scripts have no Jest, so they self-test as the other `scripts/` do: `npm run lint:worktree-stack`, added to `unit-test.yml`.

### `scripts/worktree-stack.mjs --self-test` (18)

- Slots: values for 1 and 8; 0 and 9 refused; no value shared between slots or with the main checkout.
- Claims, in a temporary folder: lowest free; same path gets the same slot; an existing file means the next slot; a double claim keeps the lower; none free lists the holders.
- Env files: keys replaced, missing keys added, other lines kept, a second run changes nothing; host and password kept with only the database changed.
- `assertSlotTarget`: refuses `portal_ai`, `portal_ai_test`, another slot's name, and Redis 0 and 5.
- `down` with fakes: refuses while running; refuses another live folder; deletes the slot file last.
- `check` with fakes: match, wrong checkout, API and web from different checkouts, nothing running.

### API unit (6)

- `src/__tests__/utils/checkout.util.test.ts`: off by default; path and branch when on; detached HEAD; git failure.
- `src/__tests__/routes/health.router.test.ts`: no `checkout` field by default; present when on.

### Core unit (2)

- `src/contracts/__tests__/health.contract.test.ts`: valid with and without `checkout`.

### Web unit (3)

- `src/__tests__/dev-ports.test.ts`: default ports, ports from the env, and no `/__checkout` in a build.

### Integration (1)

- `src/__tests__/__integration__/setup-env.integration.test.ts`: `.env.test` is read, and a variable already set wins.

**Totals ≈ 30 cases.** Creating and dropping real databases is covered by the smoke walk.

## Acceptance criteria

- [ ] Two worktrees and the main checkout run `npm run dev` at once, each serving its own branch, signed in.
- [ ] A migration in one worktree is absent from the other's database and from `portal_ai`.
- [ ] Two worktrees run integration tests at once without affecting each other or a dev stack.
- [ ] A second `worktree:up` changes no file or data.
- [ ] A taken port, or Postgres or Redis being down, fails naming the fix, with no slot left claimed.
- [ ] `/smoke-walk` walks its own worktree's stack, and refuses another's, naming it.
- [ ] After `worktree:up -- --e2e`, the test org can use maps and SQL view filters.
- [ ] `worktree:down` removes that slot's data and nothing else, and does nothing in a worktree that was never set up.
- [ ] With no worktrees, the main checkout uses the same ports, database and commands as before.
- [ ] `/api/health` from the built API has no `checkout` field.

## Risks & rollback

- **Dropping the wrong database** is the worst case. `assertSlotTarget` refuses anything but the slot's own names, and doubt always stops the command.
- **`strictPort` changes the main checkout:** a taken 3000 or 3002 now fails instead of moving to another port. That is intended.
- **A path in a deployed response:** needs `DEV_CHECKOUT=1`, which only nodemon sets. A test covers the default.
- **Memory:** a stack's use isn't measured. The first slice that runs two stacks records it in the docs.
- **Postgres connections:** the main pool is up to 10 per stack, of the server's 100.
- **Published ports** need a container rebuild. Until then a slot works inside the container and through the editor's forwarding.
- **Rollback:** revert the PR. Nothing persistent changes for the main checkout; run `worktree:down` for each slot first.

## Files touched

- **New:** `scripts/worktree-stack.mjs`, `scripts/worktree-stack.lib.mjs`, `apps/api/src/utils/checkout.util.ts`, the tests above, `release-notes/unreleased/1237-worktree-dev-stacks.md` (`kind: none`).
- **Edit, config:** root, api, web, site, core and e2e `package.json`; `package-lock.json`; `apps/api/nodemon.json`; `apps/web/vite.config.ts`; `apps/site/astro.config.mjs`; `docker-compose.yml`; `.gitignore`; `.github/workflows/unit-test.yml`; the `.env.example` files.
- **Edit, code:** `health.contract.ts`, `health.router.ts`, `swagger.config.ts`, `__integration__/setup.ts`.
- **Edit, docs:** `docs/LOCAL_DEVELOPMENT.md` (worktree section), `docs/ISSUE_PR_WORKFLOW.md`, `docs/AUTH0_CLI_OPS.md`, `packages/e2e/README.md`, `apps/api/src/__tests__/__integration__/README.md`, `CLAUDE.md` (Key Scripts, Environment URLs), `.claude/skills/smoke-walk/SKILL.md`.

## Next step

`docs/WORKTREE_DEV_STACKS.plan.md` sequences this into about five commits: ports from the env; slots with `up`, `status` and `down`; test databases; the checkout report with `worktree:check` and `/smoke-walk`; then `--e2e`, the test org's tier and the docs.
