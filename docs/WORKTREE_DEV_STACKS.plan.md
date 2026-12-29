# Concurrent dev stacks from git worktrees — Plan

**Test-first sequence for giving each worktree its own ports, databases, sign-in and cleanup.**

Spec: `docs/WORKTREE_DEV_STACKS.spec.md`. Discovery: `docs/WORKTREE_DEV_STACKS.discovery.md`. Issue: #1237.

Five slices, each leaving every check green. They land as **commits on `chore/1237-worktree-dev-stacks`**, in one PR.

Run tests from each package (never invoke jest directly: the scripts set the `NODE_OPTIONS` ESM needs), and the root script's own tests from the root:

```bash
cd <pkg> && npm run test:unit -- --testPathPattern "<file>"
cd apps/api && npm run test:integration -- --testPathPattern "<file>"
npm run lint:worktree-stack
```

Each slice: (1) write failing tests; (2) smallest change to pass them; (3) run them; (4) lint, type-check, `format:check` and `lint:unused`; (5) commit.

Order:

- **Slices 1–2** teach the apps to read ports and test databases from env files. With no such files, nothing changes, so they are safe alone.
- **Slice 3** adds the command that writes those files. Its first real run needs 1 and 2.
- **Slice 4** lets a stack say which checkout it serves. `/smoke-walk` needs slice 3's slots to know where to look.
- **Slice 5** adds test sign-in, which is the only part that needs your Auth0 step, and finishes the docs.

---

## Slice 1 — Ports from the env

Every port is read from the env, with today's value as the default. A taken port is an error.

**Files**

- New: `apps/web/scripts/dev-ports.mjs` and `.d.mts` — `devPorts(env)` returns the web port and API address, so a test needn't load the Vite config.
- New: `apps/web/src/__tests__/dev-ports.test.ts`.
- New: `release-notes/unreleased/1237-worktree-dev-stacks.md` — `kind: none`.
- Edit: `apps/web/vite.config.ts`, `apps/site/astro.config.mjs`, `apps/api/src/config/swagger.config.ts`.
- Edit: `package.json` in `apps/api`, `apps/web`, `apps/site` and `packages/core` — `dev` and `storybook` scripts, and `dotenv-cli` where it's missing; `package-lock.json`.
- Edit: `docker-compose.yml` (published ports), the `.env.example` files.

**Steps**

1. **Tests (web cases 1–2).** Defaults with an empty env; ports from the env. Run; fail.
2. **Implement** `devPorts`, then use the env in each script and config.
3. **Check by hand:** start the main stack and see 3000, 3001 and 3002. Start it again with 3000 taken and see it fail. Stop it and see that no site server is left.
4. Lint, type-check, commit.

**Done when:** the main checkout starts exactly as before, and each app moves when its env file names another port.

**Risk:** this changes how everyone's `npm run dev` starts. Step 3 is the check for that.

---

## Slice 2 — Test databases from an env file

**Files**

- New: `apps/api/src/__tests__/__integration__/utils/test-env.util.ts` — `loadTestEnv(file)`: does nothing if the file is missing, and never replaces a variable already set.
- New: `apps/api/src/__tests__/__integration__/setup-env.integration.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/setup.ts` — call it before reading any variable.
- Edit: `.gitignore` (`.env.test`), `apps/api/src/__tests__/__integration__/README.md`.

**Steps**

1. **Test (integration case 1).** The file is read, and a variable already set wins. Run; fail.
2. **Implement** `loadTestEnv` and call it.
3. **Check by hand:** with a `.env.test` naming a scratch database on the test server, one suite runs there. Drop the scratch database and the file.
4. Lint, type-check, commit.

**Done when:** a run without the file still uses `portal_ai_test` and Redis 0, and a run with it uses what it names.

**Risk:** none for CI, which sets both variables.

---

## Slice 3 — Slots, `up`, `status` and `down`

The largest slice. It stays whole because `up` without `down` would leave databases nobody can remove safely.

**Files**

- New: `scripts/worktree-stack.lib.mjs` — `slotConfig`, `claimSlot`, `writeEnv`, `assertSlotTarget`.
- New: `scripts/worktree-stack.mjs` — the commands, and `--self-test`.
- Edit: root `package.json` — `worktree:up`, `worktree:status`, `worktree:down`, `lint:worktree-stack`, and `dev:agent` writing to the slot's log.
- Edit: `.github/workflows/unit-test.yml` — run the self-test.
- Edit: `docs/LOCAL_DEVELOPMENT.md` — the worktree section: set up, ports, data, remove, troubleshooting.

**Steps**

1. **Self-tests (slots, claims, env files, `assertSlotTarget`, `down`: 14 cases).** Database, Redis and port access are passed in, so the tests touch nothing real. Run; fail.
2. **Implement the library,** then the commands on top of it. `assertSlotTarget` comes before any code that drops or clears.
3. **Check with two scratch worktrees:**
   - Both stacks and the main one run at once, each on its own ports.
   - A migration in one is absent from the other and from `portal_ai`.
   - The same integration suite passes in both at the same time.
   - A second `up` changes nothing.
   - `down` removes that slot's data only. Compare the list of databases and Redis key counts before and after.
4. **Measure memory** for one and two stacks, and write the running limit into `docs/LOCAL_DEVELOPMENT.md`.
5. Lint, commit.

**Done when:** all of step 3 holds, and `status` lists no slots at the end.

**Risk:** dropping the wrong database. The guard is tested before any drop is written, and the first real `down` runs against a scratch worktree with nothing in it.

---

## Slice 4 — Which checkout serves a stack

**Files**

- New: `apps/api/src/utils/checkout.util.ts` — `readCheckout()`.
- New: `apps/api/src/__tests__/utils/checkout.util.test.ts`.
- New: `apps/web/scripts/checkout-info.mjs` and `.d.mts` — the dev-server plugin for `/__checkout`.
- Edit: `packages/core/src/contracts/health.contract.ts` and its test; `apps/api/src/routes/health.router.ts` and its test; `apps/api/src/config/swagger.config.ts`; `apps/api/nodemon.json`; `apps/web/vite.config.ts`; `apps/web/src/__tests__/dev-ports.test.ts`.
- Edit: `scripts/worktree-stack.mjs` and root `package.json` — `worktree:check`.
- Edit: `.claude/skills/smoke-walk/SKILL.md`.

**Steps**

1. **Tests.** Core cases 1–2, API cases 1–6, web case 3, and the four `check` self-tests. Run; fail.
2. **Implement** the contract field, then the API and web reports, then `worktree:check`. Build core before testing the API.
3. **Check by hand:** `worktree:check` passes in the main checkout with its stack up. From a worktree whose ports another checkout is using, it fails and names that checkout.
4. **Check the built API:** `node dist/index.js` returns no `checkout` field.
5. Change the skill's preflight. Lint, type-check, commit.

**Done when:** `/smoke-walk` can't start against another checkout's stack.

**Risk:** the new field changes a shared contract. It is optional, so existing readers don't notice.

---

## Slice 5 — Test sign-in and the remaining docs

**Files**

- Edit: `scripts/worktree-stack.mjs` — `up -- --e2e`.
- Edit: `packages/e2e/package.json` — `--tier enterprise` on `e2e:seed`.
- Edit: `packages/e2e/README.md`, `docs/AUTH0_CLI_OPS.md`, `docs/ISSUE_PR_WORKFLOW.md`, `CLAUDE.md`.

**Steps**

1. **Self-tests (2 more than the spec lists).** `--e2e` uses a running stack and leaves it running; it starts and stops one when none is. Run; fail.
2. **Implement** `--e2e`: start if needed, sign in, seed, stop what it started.
3. Update the docs, including removing worktrees after a merge.
4. **Check by hand, once Auth0 has the addresses:** `worktree:up -- --e2e` in a scratch worktree. The test org then draws a map and saves a view with a SQL filter, without database edits.
5. Lint, commit.

**Done when:** a new worktree goes from nothing to a signed-in test org with one command.

**Risk:** step 4 waits on you. Steps 1–3 don't, so the slice can be committed first, and the check becomes part of the smoke walk.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Ports from the env | 2 web cases; main stack starts as before |
| 2 | Test databases from a file | 1 integration case |
| 3 | `up`, `status`, `down` | 14 self-tests; two scratch worktrees |
| 4 | Checkout report, `worktree:check`, `/smoke-walk` | 13 cases; the built API stays silent |
| 5 | `--e2e`, test org tier, docs | 2 self-tests; a real sign-in |

## Cross-slice notes

- **Your steps:** add the eight web addresses to the local Auth0 tenant before slice 5's last check. Rebuild the dev container any time after slice 1. Run `portalops local provision --env local --yes` once in the main checkout before its next `e2e:seed`.
- **Scratch worktrees** are mine to create and remove, with names starting `scratch-1237`. The main `portal_ai` and Redis 0 are only read, to show they didn't change.
- **No migration.** The migration check in slice 3 uses a throwaway file in a scratch worktree, never committed.
- **Docs land with the slice that makes them true,** so none describes a command that doesn't exist yet.
- **`package-lock.json`** changes only for `dotenv-cli` in slice 1. Run `npm install` twice and commit the settled result.

## Next step

Once discovery, spec and plan are confirmed, slice 1 starts on this branch, tests first. After slice 5: `/maid`, then `/code-review`.
