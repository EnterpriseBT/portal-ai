# Local development & testing

The runbook for the **local inner-loop**: running the stack and standing up fake/forwarded external callers against your local API (`:3001`). These are **local development tools** — distinct from operating a *deployed* environment (that's the [CLI Operations Charter](./CLI_OPERATIONS_CHARTER.md) and the per-surface vendor guides). None of this is agent-auto: the commands here forward, mock, or trigger against your own machine and are run by a developer.

## Running the stack

```bash
npm run dev          # all dev servers — web :3000, api :3001, site :3002
npm run dev:agent    # the same, with all output also written to /tmp/portalai-dev.log
```
`apps/api`'s `dev` runs the server (nodemon) **and** an ngrok tunnel concurrently (`concurrently --names server,tunnel`). To run just the API without the tunnel: `npm run dev:server` (from `apps/api`).

## Worktree stacks (#1237)

Each git worktree can run its own stack beside the main checkout's: its own ports, databases, Redis number and env files.

```bash
git worktree add .claude/worktrees/<n>-<slug> -b <branch>
cd .claude/worktrees/<n>-<slug>
npm run worktree:up        # a few minutes the first time, seconds after that
npm run dev                # or dev:agent, which logs to /tmp/portalai-dev-w<slot>.log
```

For a browser walk, use `npm run worktree:up -- --e2e`: it also signs in the test users and creates the `e2e-fixture` org, starting the stack for that if it isn't running. `/smoke-walk` can then walk it from any Claude session, loading this worktree's sign-in into the browser itself (#1523). It needs the slot's address in the local Auth0 tenant ([one-time step](./AUTH0_CLI_OPS.md)) and the test users in the main checkout's `packages/e2e/.env`.

`worktree:up` takes the lowest free slot, copies the main checkout's env files with that slot's values, installs and builds, creates the databases, then migrates, seeds and applies tiers. Run it again after pulling new migrations; it keeps your data.

| | Main checkout | Slot 1 | Slot *n* (1–8) |
|---|---|---|---|
| Web / API / site | 3000 / 3001 / 3002 | 3010 / 3011 / 3012 | add 10*n* |
| Storybook, core / web | 7006 / 7007 | 7016 / 7017 | add 10*n* |
| Database | `portal_ai` | `portal_ai_w1` | `portal_ai_w<n>` |
| Integration tests | `portal_ai_test` | `portal_ai_test_w1` | `portal_ai_test_w<n>` |
| Redis | 0 | 8 | 7 + *n* |

- **Shared by every stack:** the `s3mock-dev` upload store, and the `mailpit-dev` inbox, where all their mail arrives.
- **Main checkout only:** the ngrok tunnel and `stripe listen`, since each needs a fixed registered address.
- **Google and Microsoft connector sign-ins:** `worktree:up` points both callbacks at the slot's own API, if the main checkout's are local addresses (an ngrok one is copied unchanged). Each provider accepts only registered addresses, so once per slot you use, add `http://localhost:30<slot>1/api/connectors/google-sheets/callback` to the local Google OAuth client and `http://localhost:30<slot>1/api/connectors/microsoft-excel/callback` to the local Microsoft app registration. A worktree set up before #1487 needs `worktree:up` run again.
- **How many at once:** an idle stack uses about 1.6 GB. Three ran together in a 23 GB container beside an editor; check `free -m` before adding more.
- **Editing an env file:** change any line `worktree:up` doesn't set. A change to the main checkout's file isn't copied again; to pick it up, make the same edit in the worktree.

**Checking which stack you're looking at.** `npm run worktree:check` prints this checkout's web URL if both its servers run from this checkout. Otherwise it names what is down, or the checkout and branch it found. `/smoke-walk` runs it first. By hand, open `/__checkout` on any web port.

**Removing one.** Stop the stack, then:

```bash
npm run worktree:down      # in the worktree: drops its data, frees the slot, deletes its env files
cd /workspace && git worktree remove .claude/worktrees/<n>-<slug>
```

If the folder went first, `npm run worktree:status` shows the slot as `folder missing`, and `npm run worktree:down -- <slot>` clears it.

**When it refuses.** The common errors:

| Message | Do this |
|---|---|
| `can't reach Postgres` / `Redis` | Start the services it names |
| `slot n needs port …, which is in use` | Stop whatever holds the port |
| `… isn't a local server` | Point the main checkout's `DATABASE_URL` or `REDIS_URL` at the local service |
| `slot n still holds database …` | Left by a removed worktree: `npm run worktree:down -- <n>`. A second clone of the repo uses the same names, so check it isn't that clone's |
| `slot n's stack is running` | Stop its `npm run dev` first |
| `database … is being accessed by other users` | Close the `psql` or `db:studio` connected to it |

## File uploads (local object storage)

Uploads go to **`s3mock-dev`**, a local S3 stand-in that starts with the devcontainer (#974). No AWS credentials are involved. It shares the `dev` container's network, so `http://localhost:9092` is the same store for the API, for the agent's Playwright browser inside the container, and for your browser on the host (`dev` publishes 9092). That matters because a presigned upload URL names one host. Its bucket, `portalai-uploads-local`, lives on the `s3mock-data` volume, so uploads survive restarts and rebuilds.

`apps/api/.env.example` is set up for it. To switch an existing `apps/api/.env`, set:

```bash
AWS_ACCESS_KEY_ID=local          # s3mock ignores signatures; any value signs
AWS_SECRET_ACCESS_KEY=local
UPLOAD_S3_BUCKET=portalai-uploads-local
UPLOAD_S3_ENDPOINT=http://localhost:9092
UPLOAD_S3_FORCE_PATH_STYLE=true
```

and restart the API. `curl http://localhost:9092/` lists the bucket. Files uploaded to the AWS dev bucket before the switch aren't copied over; re-upload anything you need.

The two `AWS_*` keys replace any real ones your `.env` held, and they are process-wide: every AWS client in the API (Marketplace, Secrets Manager) signs with them, not only uploads. Local work against real AWS uses the credentials below instead. `s3mock-dev` also holds port 9193 (its unused HTTPS listener) inside `dev`.

**Opting into real S3.** Comment out `UPLOAD_S3_ENDPOINT` and `UPLOAD_S3_FORCE_PATH_STYLE`, set a real `UPLOAD_S3_BUCKET`, and give the SDK working credentials. The admin IAM user is MFA-gated, so static access keys are denied. Use an `aws login` session instead: start the API with `AWS_PROFILE` set to a profile like the one below. With `AWS_PROFILE` set, the SDK uses the profile and ignores static keys, but it logs a warning when both are present, so remove the two `AWS_*` keys from `.env` (and unset any your shell exported, e.g. by an earlier `eval "$(aws configure export-credentials --format env)"`).

```ini
[profile portalai-api]
credential_process = aws configure export-credentials --profile <your aws login profile> --format process
```

The `--profile` must name the `aws login` profile, not this one: the child `aws` inherits `AWS_PROFILE`, so without it the process resolves itself forever. The short-lived session then refreshes on its own.

The e2e stack has its own `s3mock` (port 9090, bucket `portalai-uploads-e2e`), which `e2e:stack:up` / `down` start and stop. The two never share a bucket or a port.

## Content-Security-Policy in dev (#1285)

The Vite dev server sends the web app's Content-Security-Policy on every page, the same policy the deployed app gets (`apps/web/scripts/csp-policy.mjs`), built from this machine's config: the Auth0 tenant in `apps/web/.env`, and the upload store (`UPLOAD_S3_*`) and Google (`GOOGLE_OAUTH_CLIENT_ID`) in `apps/api/.env`. So a load from a host the policy doesn't name fails here first, as a `Refused to …` error in the browser console. Fix it by naming the host as a policy input and adding its row to `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1, never with a wildcard.

- **Chasing a violation.** Set `CSP_MODE=report-only` in `apps/web/.env` and restart `npm run dev`: the browser then only reports, and nothing is blocked. Remove the line when you're done.
- **Reports.** The browser posts each violation to `POST /api/public/csp-report`, which logs one `Content-Security-Policy violation` line in the API's output.
- **The chart sandbox** is served at `/assets/chart-sandbox-dev.html` with its own policy, not the app's.

## Email (local mail catcher)

Invitation emails go to **`mailpit-dev`**, a mail catcher that starts with the devcontainer (#1184). Nothing is delivered: open **http://localhost:8025** to read what the API sent. Like `s3mock-dev` it shares the `dev` container's network, so the API reaches its SMTP port at `localhost:1025`, and `dev` publishes the inbox on 8025. Messages are kept in memory and cleared when it restarts. `apps/api/.env.example` carries the settings:

```bash
EMAIL_PROVIDER=smtp
EMAIL_FROM=invitations@portalai.local
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_SECURITY=starttls
SMTP_TLS_REJECT_UNAUTHORIZED=false   # mailpit's certificate is self-signed
```

Leave `EMAIL_PROVIDER` unset to work with email off, as a residency install without a relay would: the invite dialog then offers no email option and the link is shared by hand. With `EMAIL_PROVIDER=smtp`, the API connects to the relay at boot and refuses to start if it can't (after three retries), so start `mailpit-dev` first.

## Fresh reset → fully provisioned

After a full local reset (`docker compose down -v` + devcontainer rebuild, or `portalops db reset --env local --yes`), **one command** provisions everything — pending migrations, the system seed (bootstrap `standard` tier + connector definitions), and the tier catalog with env-local Stripe price ids. The last step matters: `db:seed` alone is deliberately bootstrap-only (#218), so without it a freshly reset stack silently shows only the `standard` tier.

```bash
DATABASE_URL=postgresql://… STRIPE_SECRET_KEY=sk_test_… \
  npx portalops local provision --env local --yes
```

It also creates the standing **`demo` tier** (#511) if absent — free, unlimited, all toolpacks, so any local org can `portalai org set-tier <org> demo --env local` and run the demo dataset. Idempotent — a re-run reports every step `ok` (tier apply all-noop, `demo-tier` `exists`) and changes nothing. Add `--e2e-org` to also seed the `e2e-fixture` org (a bare flag reads the email from `E2E_AUTH0_USERNAME`; the test user must have logged in once via `e2e:auth`, which stays a separate, interactive step — see `packages/e2e/README.md`). Local-only by contract: `--env app-dev`/`prod` exit 2 — deployed envs are provisioned by CI/deploy. Full contract, per-step `--json` output, and failure semantics: [packages/devops-cli/COMMANDS.md → local](../packages/devops-cli/COMMANDS.md#local).

### One command for an unlimited testing org (#537)

To land a fresh env with an org already on an unlimited tier (unlimited allocations + all toolpack entitlements), add `--owner-tier`:

```bash
npx portalops local provision --env local --e2e-org admin@portalsai.io --owner-tier demo
# then land in that org (the seeded org has a synthetic owner; you're a member):
npx portalai member switch <orgId> admin@portalsai.io --env local
```

`--owner-tier <slug>` assigns the tier to the seeded `--e2e-org` org after `tier-apply`/`demo-tier` have run (so `demo`, `enterprise`, etc. exist). It **requires `--e2e-org`** — the tier attaches to that org, not to the default org the app creates on first login. The test user (`admin@portalsai.io`) must have logged in once so the user row exists.

## Local Stripe webhook loop

Forward live test-mode Stripe events to your local webhook endpoint and fire test events:

```bash
# 1. Forward events → local endpoint. Prints a whsec_… signing secret —
#    put it in apps/api/.env as STRIPE_WEBHOOK_SECRET so signature verify passes.
stripe listen --forward-to localhost:3001/api/webhooks/stripe

# 2. In another shell, fire a test event:
stripe trigger checkout.session.completed
```
The API records each delivery in the `stripe_events` ledger (`outcome`: `applied|noop|unmatched|ignored|foreign`). **Deployed-env** Stripe *inspection* (events/subscriptions/prices) lives in the [Stripe CLI ops guide](./STRIPE_CLI_OPS.md), not here — `listen`/`trigger` are local-only.

## Testing custom webhook tools (toolpacks)

`webhook:toolpack` runs a **mock custom-toolpack server** (`apps/api/src/scripts/mock-toolpack-server.ts`) exposing the schema/metadata/runtime endpoints a registered toolpack must implement — for exercising the registration + call flow locally without a real external service.

```bash
npm run webhook:toolpack     # from apps/api — starts the mock toolpack server
```
- Set `MOCK_TOOLPACK_SIGNING_SECRET` in `.env` to make the mock **verify** the outbound signing headers (`X-Portalai-Signature`/`-Timestamp`/`-Webhook-Id`) and return `401 SIGNATURE_MISSING`/`TIMESTAMP_STALE`/`SIGNATURE_INVALID` on failure; unset, it warns and accepts unsigned requests (useful before a registration exists).
- In non-production the outbound address guard already allows loopback (`127.0.0.1`/`localhost`), so registering a toolpack pointed at the mock works with no `OUTBOUND_ALLOWED_PRIVATE_HOSTS` entry. To try a private host, list the dev container's compose address (`hostname -I`, e.g. `172.18.0.5:8080`) and point the URL there.
- Author contract (header shapes, verification recipes, failure modes): [`docs/CUSTOM_TOOLPACK_INTEGRATION.md`](./CUSTOM_TOOLPACK_INTEGRATION.md).

## Exposing local `:3001` (ngrok tunnel)

For flows that need a **public** URL hitting your local API — OAuth provider callbacks (Google Sheets / Microsoft Excel connectors) or real webhook delivery from a provider:

```bash
npm run tunnel               # from apps/api — ngrok to the API's PORT (DEV_TUNNEL=off skips it)
```
Set `NGROK_AUTHTOKEN` in `apps/api/.env`. Point the provider's redirect/webhook URL at the ngrok host (matching `*_OAUTH_REDIRECT_URI`). `npm run dev` already starts a tunnel; `tunnel` is the standalone form.

## Turborepo cache on your machine

`turbo` is on your PATH in the devcontainer — a symlink to `node_modules/.bin/turbo`, so it is always exactly the version in the lockfile. Two turbo versions compute different task hashes, which is why this is a symlink and not `npm install -g turbo`.

Your container is **not** linked to the shared remote cache, and that is deliberate. CI is the only writer. A developer machine is not a reproducible build environment — uncommitted edits, a local `apps/api/.env` that the API build reads through `dotenv-cli`, whatever happens to be in `node_modules` — so an artifact it uploaded would later be consumed by CI on trust. Keeping provenance inside CI is also what makes the artifact signing meaningful.

Your local `.turbo/` cache still works normally and gives you the same skipping between local runs.

If you ever want to *read* the shared cache (e.g. to skip building dependencies you have not touched), do it read-only and per-shell, never by linking the repo:

```bash
TURBO_TOKEN=<token> TURBO_TEAM=<slug> npx turbo run build --cache=remote:r,local:rw
```

The guard (`npm run lint:ci-cache`) enforces the CI half of this; nothing enforces the local half, so it is on you.

## Smoke (manual, against your dev stack)

1. `npm run dev` boots cleanly — web on `:3000`, api on `:3001` (health: `curl localhost:3001/api/health` → 200).
2. **Stripe loop:** `stripe listen --forward-to localhost:3001/api/webhooks/stripe` prints a `whsec_…`; with it set as `STRIPE_WEBHOOK_SECRET`, `stripe trigger checkout.session.completed` shows the event forwarded and a `200` from the local endpoint (no `400 WEBHOOK_INVALID_SIGNATURE`).
3. **Mock toolpack:** `npm run webhook:toolpack` starts the mock server; a toolpack registered against its local URL passes schema fetch + a runtime call (with `MOCK_TOOLPACK_SIGNING_SECRET` set, unsigned calls get `401`).
4. **Tunnel:** `npm run tunnel` prints a public `https://…ngrok…` URL that reaches `curl <ngrok-url>/api/health` → 200.
5. **Uploads:** `curl localhost:9092/` lists `portalai-uploads-local`, and a CSV uploaded from Connectors → File Upload reaches Draw regions (its PUT goes to `localhost:9092`).

## Troubleshooting

- **An upload fails with "S3 PUT failed … HTTP 403".** `apps/api/.env` still points at AWS with static keys, which the MFA requirement denies. Switch it to `s3mock-dev` (see "File uploads" above) and restart the API.
- **An upload fails with a network error, or `curl localhost:9092` refuses.** `s3mock-dev` isn't running. Start it with `docker compose up -d s3mock-dev` from the host (or Rebuild Container). It shares `dev`'s network, so it must start after `dev`, and a recreated `dev` needs it recreated too.
- **`npm run dev` stops at `db:seed`, or the API refuses to start, with "CONNECTOR_TYPES offers google-sheets, but … are not set".** Every connector type the install offers needs its settings (#1362), and an unset `CONNECTOR_TYPES` offers all five. Fill in the named keys in `apps/api/.env`, or set `CONNECTOR_TYPES` to the types you have keys for (`.env.example`'s `sandbox,file-upload,rest-api` needs none), then run `npm run db:seed`.
- **The API refuses to start with `EMAIL_CONFIG_INVALID` and "the SMTP relay at localhost:1025 could not be reached".** `mailpit-dev` isn't running. Start it with `docker compose up -d mailpit-dev` from the host (or Rebuild Container; an existing `dev` needs recreating to publish 8025). To work without it, unset `EMAIL_PROVIDER` in `apps/api/.env`.
- **After a pull, services don't resolve by name, or the e2e stack can't reach them.** The compose network was renamed from `mcp-net` to `portal-net` (#882). A container started before the pull stays on the old network, and one recreated since (say by `e2e:stack:up`) is on the new one, so the two can't see each other. It shows up two ways:
  - an app process fails with `getaddrinfo ENOTFOUND postgres` (or `redis`);
  - `e2e:stack:up` can't resolve `postgres-test`, so it falls back to `localhost:5433` / `:6380` / `:9090`. Those reach nothing inside the devcontainer, so the error is `ECONNREFUSED` on localhost, or a service that "did not come up".

  To fix it:
  1. Run **Rebuild Container**. Compose recreates every service onto `portal-net`; the named volumes (`pgdata`, `redis-data`, `s3mock-data`) are untouched. (A container built before #1172 may still hold an `ollama_data` volume; nothing uses it, and `docker volume rm` it reclaims the space.)
  2. The e2e profile's `s3mock` moves the next time `e2e:stack:up` starts it.
  3. Remove the empty old network. Its prefix is your compose project, named after your checkout folder, so look it up first: `docker network ls --filter name=mcp-net`, then `docker network rm <that name>`. It refuses harmlessly if anything still uses it.

  A branch cut before #882 still declares `mcp-net`, so starting compose from it recreates the old network and splits the stack again. Merge `main` into the branch first, or rebuild again after switching back.

- **Every SQL tool fails with `PORTAL_SQL_UNAVAILABLE`.** Agent SQL runs under the restricted `portalai_sql_reader` role (#660), which migration `0118` creates. `npm run dev` seeds but doesn't migrate, so run `npm run db:migrate` (from `apps/api`) once. The API log's `portal-sql.reader-role-unavailable` line gives the reason; the next SQL call re-checks, so no restart is needed.

- **Maps 500 with `Cannot find SRID (3857) in spatial_ref_sys`.** PostGIS's coordinate-system table on your local DB is empty. `CREATE EXTENSION postgis` (migration `0076`) populates it (~8500 rows) on a fresh DB, so this only happens if it was truncated out-of-band. Repopulate from the PostGIS-shipped SQL:
  ```bash
  docker exec "$(docker ps --filter name=postgres-1 --format '{{.Names}}' | grep -v test | head -1)" sh -c \
    "psql -U postgres -d portal_ai -f /usr/local/share/postgresql/contrib/postgis-3.5/spatial_ref_sys.sql"
  ```
  (The container's name starts with your compose project, which is named after your checkout folder; `docker ps` shows it.)
  Verify: `SELECT count(*) FROM spatial_ref_sys;` → `8500`. (`db:reset` is org-scoped and does **not** touch this table; app-dev/prod RDS are unaffected.)

## Out of scope

- **Deployed-env operations** — inspecting/operating `app-dev`/`prod` is the [charter](./CLI_OPERATIONS_CHARTER.md) + vendor guides (#224–#226) and the native CLIs (#227), not this runbook.
- **Allowlisting** — these commands are local, interactive/hold-open (`listen`, `tunnel`) or event-creating (`trigger`); they are run by a developer, not agent-auto.
