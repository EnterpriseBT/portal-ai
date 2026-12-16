# Portals AI API

Express API server for the Portals AI application with Auth0 JWT authentication.

## Features

- ✅ Health check endpoints
- ✅ JWT-based authentication with Auth0
- ✅ Automatic API documentation with Swagger/OpenAPI
- ✅ Request/response logging with Pino
- ✅ CORS support
- ✅ TypeScript

## Getting Started

### Prerequisites

- Node.js 22, at least 22.23.4 (the root `engines` field)
- npm 10+
- PostgreSQL with PostGIS, and Redis (the devcontainer provides both)

### Environment Variables

```bash
cp .env.example .env
```

**`.env.example` is the authoritative inventory** — every variable the API
reads has a line in it, organized into four tiers by what you have to do
about each one:

| Tier | Shape in the file | What it means |
|---|---|---|
| **Required** | uncommented, with a working local value | the app doesn't run correctly without it |
| **Capability** | present but empty | switches a feature on; absent, that feature degrades and the app still boots |
| **Tunables** | commented, showing the real default | uncomment only to override |
| **Test / dev** | commented | read by local tooling, never by the server |

Fill in the Required tier (notably `ANTHROPIC_API_KEY`, `ENCRYPTION_KEY` and
`OAUTH_STATE_SECRET`, which have no usable default) and you have a running
API. Add Capability keys as you need the features behind them.

This is enforced, not aspirational: `src/__tests__/env-example-parity.test.ts`
fails if the code reads a variable with no line in `.env.example`, **and** if
`.env.example` declares a name the code no longer reads — the second half
exists because a renamed variable used to leave its old name documented, so
setting it did nothing and said nothing about it. Genuine exceptions live on
two short allow-lists in that test, each entry carrying its reason.

**Deployed environments do not use this file.** Their values live in AWS
Secrets Manager / SSM and are managed with `portalops vars` (see [Operator
CLI](#operator-cli-portalops) below) — but the catalog covers only keys that
are *operator-settable per environment*. Tunables and template-computed
values (`REDIS_URL`, the `UPLOAD_S3_*` trio, the OAuth redirect URIs) are
deliberately absent from it, and a matching guard in `@portalai/devops-cli`
asserts every secret the ECS task definition consumes has a catalog entry.

#### Custom toolpack outbound webhook hardening (phase 6)

The toolpack outbound caller signs every request, applies SSRF
filtering, and caps response sizes. Three env vars tune the default
behavior; two emergency-rollback flags disable major features
without a redeploy if a regression surfaces in production.

| Variable | Default | Purpose |
|---|---|---|
| `ENCRYPTION_KEY` | — | **Required.** Base64-encoded 32-byte AES-256-GCM key. Used for `connector_instances.credentials`, `organization_toolpacks.auth_headers`, and `organization_toolpacks.signing_secret`. Generate with `openssl rand -base64 32`. |
| `TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES` | `1048576` (1 MB) | Streaming size cap on responses from a custom toolpack's `/runtime` endpoint. Schema/metadata responses stay capped at 256 KB. |
| `OUTBOUND_ALLOWED_PRIVATE_HOSTS` | — | Comma list of the private hosts and ranges, with ports, that custom toolpacks and REST connections may reach (#1275); everything else stays refused by the outbound guard (#931, ports #1163). Entries: `host[:port\|:*]`, `ipv4[/prefix][:port\|:*]`, `[ipv6[/prefix]][:port\|:*]`; no port means 80 and 443. Ranges must lie in private space (IPv6 /32 or narrower), and cloud metadata addresses stay refused; a bad entry refuses boot (`OUTBOUND_ALLOWLIST_CONFIG_INVALID`). Outside production the guard already allows loopback, so local mocks need no entry. |
| `TOOLPACK_DISABLE_SIGNING` | `false` | Set to `true` to stop appending `X-Portalai-Signature` / `-Timestamp` / `-Webhook-Id` headers on outbound calls. Emergency rollback only — toolpack servers that already verify signatures will reject every request after this is flipped. |
| `MOCK_TOOLPACK_SIGNING_SECRET` | unset | Dev-only. When set, the mock toolpack server (`npm run webhook:toolpack`) verifies the same three signing headers on every endpoint and returns 401 `SIGNATURE_MISSING` / `TIMESTAMP_STALE` / `SIGNATURE_INVALID` on failures. When unset, the mock warns and accepts unsigned requests — useful for early dev before a registration exists. |

After applying migration 0051 on a non-empty `organization_toolpacks`
table, run the one-shot backfill to replace the migration sentinels
with real encrypted signing secrets:

```bash
npm run scripts:migrate-signing-secrets
```

The script is idempotent — re-running on already-real rows is a no-op.

For the toolpack-author-facing contract (header shapes, verification
recipes, failure modes), see `docs/CUSTOM_TOOLPACK_INTEGRATION.md`.

### Development

```bash
npm run dev
```

The server will start on `http://localhost:3001` (`PORT` in `.env`).

### API Documentation

#### Viewing Swagger UI

Once the server is running, visit:

- **Swagger UI**: [http://localhost:3001/api/docs](http://localhost:3001/api/docs)
- **OpenAPI Spec (JSON)**: [http://localhost:3001/api/docs/spec](http://localhost:3001/api/docs/spec)

The documentation is **auto-generated** from JSDoc comments in the route files and updates automatically during development.

#### Generating Static OpenAPI Spec

To generate a static `swagger.json` file:

```bash
npm run swagger:generate
```

This is useful for:
- Committing to version control
- CI/CD pipelines
- External documentation tools
- API client generation (e.g., with openapi-generator)

#### Watch Mode for Spec Generation

To automatically regenerate `swagger.json` whenever route files change:

```bash
npm run swagger:watch
```

### Adding New API Routes

When adding new routes, document them using OpenAPI JSDoc comments:

```typescript
/**
 * @openapi
 * /api/example:
 *   get:
 *     tags:
 *       - Example
 *     summary: Example endpoint
 *     description: Detailed description of what this endpoint does
 *     security:
 *       - bearerAuth: []  # If authentication is required
 *     responses:
 *       200:
 *         description: Success response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 */
router.get("/example", (req, res) => {
  res.json({ message: "Hello World" });
});
```

The Swagger documentation will automatically include your new routes!

## Available Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build for production
- `npm run start` - Start production server
- `npm run lint` - Run ESLint
- `npm run lint:fix` - Fix ESLint issues
- `npm run format` - Format code with Prettier
- `npm run format:check` - Check code formatting
- `npm run type-check` - Run TypeScript type checking
- `npm run test:unit` - Run the unit tests
- `npm run test:integration` - Run the integration tests against the `postgres-test` container, serially. `INTEGRATION_SHARD=i/N` runs one CI shard's files instead (see `src/__tests__/__integration__/README.md`)
- `npm run swagger:generate` - Generate static OpenAPI spec file
- `npm run swagger:watch` - Watch mode for spec generation

## API Endpoints

### Health

- `GET /api/health` - Liveness: version, sha and timestamp
- `GET /api/health/ready` - Readiness: the database and Redis are reachable

### Swagger Docs

- `GET /api/docs` - Swagger UI
- `GET /api/docs/spec` - OpenAPI spec in JSON format

### Protected (requires JWT)

- `[GET|POST|PUT|DELETE] /api/<path>` - Protected API endpoints (e.g., `/api/users`, `/api/data`)

### Layout Plans (spreadsheet parsing)

Plan-driven interpretation + commit for uploaded/linked spreadsheets. The full contract is in Swagger (`/api/docs`).

- `POST /api/connector-instances/:connectorInstanceId/layout-plan/interpret` — run `interpret()` against an inline workbook + region hints; persists the resulting `LayoutPlan` as the current revision and supersedes any prior.
- `GET /api/connector-instances/:connectorInstanceId/layout-plan[?include=interpretationTrace]` — fetch the current plan. `interpretationTrace` is stripped unless the caller opts in.
- `GET /api/connector-instances/:connectorInstanceId/layout-plan/edit-context` — what the region editor needs to edit an existing plan.
- `PATCH /api/connector-instances/:connectorInstanceId/layout-plan/:planId` — shallow-merge a partial `LayoutPlan` onto the stored plan; re-validated through `LayoutPlanSchema` before persistence.
- `POST /api/connector-instances/:connectorInstanceId/layout-plan/:planId/commit` — runs `replay(plan, workbook)`, gates on drift + blocker warnings, materializes one `ConnectorEntity` per distinct `targetEntityDefinitionId`, reconciles `FieldMapping` rows across regions (deduped by `ColumnDefinition`), writes `entity_records`. It runs as a `layout_plan_commit` job: the route answers `202 { jobId, status: "pending" }`, and the result arrives on the job's SSE stream.
  - 409 `LAYOUT_PLAN_BLOCKER_WARNINGS` — plan has regions with blocker-severity warnings; body carries `details.warnings`.
  - 409 `LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED` / `_BLOCKER` / `_HALT` — replay detected drift; body carries `details.drift: DriftReport`.

- `POST /api/layout-plans/interpret` / `POST /api/layout-plans/commit` — the same pair for a draft whose workbook is a file-upload session rather than a saved connector instance (the upload and cloud-spreadsheet workflows); commit enqueues a job and answers `202 { jobId }`.

## Project Structure

```
src/
├── adapters/         # Connector adapters (sandbox, Google Sheets, Excel, REST API)
├── config/           # Deploy mode, SSO, Swagger configuration
├── constants/        # ApiCode and other constants
├── db/               # Drizzle schema, repositories, client, seeds
├── demo/             # The demo org's dataset and seeding
├── middleware/       # Express middleware (auth, request guards, logging)
├── prompts/          # The portal agent's system prompt
├── queues/           # BullMQ queues, the jobs worker and its processors
├── routes/           # API routes (one *.router.ts per area)
├── scripts/          # db-migrate/db-upgrade entrypoints, mock toolpack server, Swagger generation
├── services/         # Business logic (static-method classes)
├── tools/            # The agent's built-in tools
├── types/            # TypeScript type definitions
├── utils/            # Utility functions
├── app.ts            # Express app configuration
├── environment.ts    # Environment variables
└── index.ts          # Server entry point
```

## Database Schema Workflow

This project enforces a **dual-schema** approach — hand-written Zod models in `@portalai/core` and Drizzle table definitions in the API. Compile-time type assertions guarantee they never drift apart.

| Layer | Location | Purpose |
|---|---|---|
| **Zod models** | `packages/core/src/models/` | Business models shared across the monorepo (API + web) |
| **Drizzle tables** | `apps/api/src/db/schema/` | Database table definitions (API only) |

### Creating a New Table

#### 1. Define the Zod model in `@portalai/core`

Create `packages/core/src/models/foo.model.ts`:

```typescript
import { z } from "zod";
import { CoreObjectSchema } from "./base.model.js";

export const FooSchema = CoreObjectSchema.extend({
  title: z.string(),
  description: z.string().nullable(),
});

export type Foo = z.infer<typeof FooSchema>;
```

`CoreObjectSchema` provides `id`, `created`, `createdBy`, `updated`, `updatedBy`, `deleted`, `deletedBy` for free. Re-export from `packages/core/src/models/index.ts`.

#### 2. Define the Drizzle table

Create `apps/api/src/db/schema/foo.table.ts`:

```typescript
import { pgTable, text } from "drizzle-orm/pg-core";
import { baseColumns } from "./base.columns.js";

export const foos = pgTable("foos", {
  ...baseColumns,       // auto-derived from CoreObjectSchema
  title: text("title").notNull(),
  description: text("description"),
});
```

`baseColumns` dynamically derives Drizzle columns from `CoreObjectSchema` — strings become `text()`, numbers become `bigint()`, and nullability is preserved. Export the table from `apps/api/src/db/schema/index.ts`.

#### 3. Generate drizzle-zod validation schemas

Add entries in `apps/api/src/db/schema/zod.ts`:

```typescript
import { foos } from "./foo.table.js";

export const FooSelectSchema = createSelectSchema(foos);
export const FooInsertSchema = createInsertSchema(foos);
export type FooSelect = z.infer<typeof FooSelectSchema>;
export type FooInsert = z.infer<typeof FooInsertSchema>;
```

#### 4. Add compile-time type guards

Add assertions in `apps/api/src/db/schema/type-checks.ts`:

```typescript
import type { Foo } from "@portalai/core/models";
import type { FooSelect } from "./zod.js";

type _FooDrizzleToModel = IsAssignable<FooSelect, Foo>;
const _fooDrizzleToModel: _FooDrizzleToModel = true;

type _FooModelToDrizzle = IsAssignable<Foo, FooSelect>;
const _fooModelToDrizzle: _FooModelToDrizzle = true;
```

If the Zod model and Drizzle table ever disagree on field names, types, or nullability, **the build fails**.

#### 5. Generate and apply the migration

```bash
cd apps/api
npm run db:generate -- --name <descriptive-name>  # creates a named .sql migration file
npm run db:migrate                                # applies versioned migrations
# OR
npm run db:push        # pushes schema directly (dev convenience)
```

### Extending an Existing Table

1. **Update the Zod model** in `packages/core/src/models/` — add the new field to the schema.
2. **Update the Drizzle table** in `apps/api/src/db/schema/` — add the matching column.
3. **Build** — run `npm run build` from the root. The type-check guards will fail if one side was updated without the other.
4. **Generate & apply the migration** — `npm run db:generate -- --name <descriptive-name>` then `npm run db:migrate`.

### How the Safety Net Works

```
  @portalai/core                          apps/api
  ┌──────────────┐                     ┌──────────────────┐
  │ UserSchema   │◄── IsAssignable ──►│ UserSelectSchema  │
  │ (Zod)        │    (type-checks.ts) │ (drizzle-zod)     │
  └──────────────┘                     └────────┬─────────┘
                                                │ createSelectSchema()
                                       ┌────────┴─────────┐
                                       │ users table       │
                                       │ (Drizzle pgTable) │
                                       └────────┬─────────┘
                                                │ baseColumns
                                       ┌────────┴─────────┐
                                       │ CoreObjectSchema   │
                                       │ (auto-derived)    │
                                       └──────────────────┘
```

### Database Scripts

- `npm run db:generate -- --name <descriptive-name>` — Generate named SQL migration from schema changes
- `npm run db:migrate` — Run pending migrations
- `npm run db:push` — Push schema directly (dev only)
- `npm run db:studio` — Open Drizzle Studio GUI
- `npm run db:seed` — Seed the database
- `npm run db:upgrade` — Deploy-time upgrade: migrations + the idempotent seed as one advisory-locked operation (#581)
- `npm run db:reset` — Reset the local database

### Operator CLI (`portalops`)

Operator tasks against any environment go through **`portalops`** — the TypeScript operator CLI (`packages/devops-cli`, built on `@portalai/cli-env`). It replaces the retired `scripts/api-cli.sh`.

- **Full command reference (agent-oriented):** `packages/devops-cli/COMMANDS.md`
- **Human guide, quickstarts, troubleshooting (incl. how to invoke it):** `packages/devops-cli/README.md`

Run it from the repo root as `npx portalops …` (build once with `npx turbo run build --filter=@portalai/devops-cli`; `aws login` first for deployed envs).

Command groups (full list in `COMMANDS.md`):

- **`db`** — SSM tunnel to RDS through the bastion, `psql` (interactive or one-shot), `url`, the infra reset (`er__*` drop + truncate; never production), `seed`, `reset-seed`, and `upgrade` (migrations + seed under one advisory lock) as ECS one-off tasks.
- **`vars`** — manage every Secrets Manager secret and SSM parameter the API task definition consumes (see `infra/cloudformation/backend.yml`).
- **`cache`** — `status`: each cache's encryption (#852).
- **`service`** — `scale`: the API task count (refuses 0 while jobs are active).
- **`jobs`** — `status` and `redispatch` (re-queue live jobs missing from Redis).
- **`tier`** — `apply` the tier catalog; `create` / `update` / `description` for custom tiers.
- **`local`** — `provision`: one-shot local setup after a reset.

`--env <name>` is **required** on every command (there is no default environment). The dev container (`/workspace/Dockerfile`) ships with `aws-cli`, `session-manager-plugin`, and `postgresql-client` preinstalled. AWS credentials must have `ssm:StartSession` on the bastion instance for `db` commands and the relevant `secretsmanager:*` / `ssm:*` permissions for `vars` commands. The bastion is created/updated by the `Deploy bastion stack` step in `.github/workflows/deploy-dev.yml`.

#### Connecting to the dev database (`db` commands)

The `portalai-dev` RDS instance lives in private subnets and has no public endpoint. Tunnel through the SSM-managed bastion (`infra/cloudformation/bastion.yml`):

```
portalops db tunnel --env app-dev                     # tunnel on localhost:15432; Ctrl+C to close
portalops db psql --env app-dev                       # interactive psql through the tunnel
portalops db psql --env app-dev -- -tAc "select 1"    # one-shot SQL (script/agent friendly)
portalops db reset --env app-dev --yes                # infra reset: DROP er__* + TRUNCATE (never prod)
portalops db seed --env app-dev --yes                 # run db:seed:ci as a one-off ECS task
portalops db reset-seed --env app-dev --yes           # reset, then seed
```

Point SQLTools / Drizzle Studio / any PostgreSQL client at `localhost:15432`; the tunnel prints a ready-to-copy `psql` connection string on startup.

##### Using SQLTools alongside `db tunnel`

Keep a long-lived tunnel open for your SQLTools session, and run any destructive command on a different local port so the two don't fight over `15432`:

1. **Open the persistent tunnel** in a dedicated terminal: `portalops db tunnel --env app-dev`
2. **Configure SQLTools** against `localhost:15432` (database `portal_ai`; RDS requires TLS, so enable `ssl` with `rejectUnauthorized: false`; take the password from the connection string the tunnel prints).
3. **Run destructive commands on a second port** — `portalops db reset-seed --env app-dev --yes --local-port 15433` — then Refresh the SQLTools connection (pooled connections still reference the pre-truncate snapshot).

Tunnels clean themselves up on dispose and on Ctrl+C/SIGTERM (signal hooks — no orphaned `session-manager-plugin`); only SIGKILL can leave a session behind, and it times out server-side.

#### Managing cloud variables (`vars` commands)

The API task gets its runtime environment from **four** distinct sources. Only the first two are mutable through `portalops vars`; the other two require editing infrastructure-as-code.

##### 1. Secrets Manager — sensitive values, mutable via `vars set`

Path prefix: `portalai/<env>/`. Each entry is referenced by a `SecretArn*` CloudFormation parameter (whose value is supplied per-environment by GitHub Actions; see §4).

| Env var | Secret name | Purpose |
|---------|-------------|---------|
| `DATABASE_URL` | `database-url` | Postgres connection string for the RDS instance (user, password, host, db, sslmode). |
| `ENCRYPTION_KEY` | `encryption-key` | Base64-encoded 32-byte key used to encrypt OAuth tokens and other sensitive fields at rest. |
| `ANTHROPIC_API_KEY` | `anthropic-api-key` | API key for Claude (Anthropic): the portal agent, chart code generation, spreadsheet interpret and the REST/filter suggesters (see `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1). |
| `TAVILY_API_KEY` | `tavily-api-key` | API key for Tavily search-augmented retrieval. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | `google-oauth-client-secret` | OAuth2 client secret for the google-sheets connector. |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | `microsoft-oauth-client-secret` | OAuth2 client secret for the microsoft-excel connector (Azure app registration). |
| `OAUTH_STATE_SECRET` | `oauth-state-secret` | HMAC key used to sign the short-lived `state` token binding an OAuth callback to its requester. Distinct from `ENCRYPTION_KEY` (signing ≠ encryption). |
| `GEOCODING_API_KEY` | `geocoding-api-key` | Mapbox key for the geocode tools; absent = those tools aren't built. |
| `STRIPE_SECRET_KEY` | `stripe-secret-key` | Stripe API key (billing, `tier apply`). |
| `STRIPE_WEBHOOK_SECRET` | `stripe-webhook-secret` | Verifies Stripe webhook signatures. |
| `GITHUB_DISPATCH_TOKEN` | `github-dispatch-token` | Triggers the marketing site rebuild after a tier change (`repository_dispatch`). |

##### 2. SSM Parameter Store — non-sensitive config, mutable via `vars set`

Path prefix: `/portalai/<env>/`. Referenced directly by ARN in the task definition.

| Env var | Parameter name | Purpose |
|---------|----------------|---------|
| `GOOGLE_OAUTH_CLIENT_ID` | `google-oauth-client-id` | OAuth2 client id for the google-sheets connector. |
| `GOOGLE_PICKER_API_KEY` | `google-picker-api-key` | Browser API key for the Google file picker, served to the web app by `/api/connector-config` (#580). |
| `GOOGLE_CLOUD_PROJECT_NUMBER` | `google-cloud-project-number` | The picker's `setAppId`, served the same way. |
| `MICROSOFT_OAUTH_CLIENT_ID` | `microsoft-oauth-client-id` | OAuth2 client id for the microsoft-excel connector. |
| `MICROSOFT_OAUTH_TENANT` | `microsoft-oauth-tenant` | Azure tenant id (or `common` for multi-tenant + personal MSAs). Single-tenant deployments override with their tenant id. |
| `AUTH0_DOMAIN` | `auth0-domain` | Auth0 tenant domain used to validate JWTs. |
| `AUTH0_AUDIENCE` | `auth0-audience` | Auth0 API audience (`aud` claim) the API accepts. |
| `CORS_ORIGIN` | `cors-origin` | Comma-separated list of allowed origins for browser callers. |
| `SYSTEM_ID` | `system-id` | Identity used for system-authored writes (audit `created_by` / `updated_by`). |

##### 3. CloudFormation literals — set per-deploy, mutable only by editing `infra/cloudformation/backend.yml`

These are baked into the task definition's `Environment` block at deploy time. Changing them requires a CloudFormation update.

| Env var | Source | Purpose |
|---------|--------|---------|
| `PORT` | literal `"3001"` | Container port the API listens on. |
| `NODE_ENV` | literal `production` | Standard Node mode flag. |
| `NODE_OPTIONS` | `--max-old-space-size` from the `NodeHeapByMemory` map | Heap ceiling sized to the task's memory. |
| `LOG_LEVEL` | literal `info` | Pino log level. |
| `LOG_FORMAT` | literal `json` | Forces JSON log output for CloudWatch ingestion. |
| `BUILD_VERSION` | `!Ref BuildVersion` | Build version label (defaults to `dev`); supplied by deploy pipeline. |
| `BUILD_SHA` | `!Ref BuildSha` | Git SHA injected at deploy time. |
| `UPLOAD_S3_BUCKET` | `!Ref UploadBucket` | Bucket created by this stack for streaming workbook uploads. |
| `UPLOAD_S3_REGION` | `!Ref AWS::Region` | Region of the upload bucket. |
| `UPLOAD_S3_PREFIX` | literal `uploads` | Key prefix under which streaming uploads are written. |
| `PUBLIC_API_BASE_URL` | `https://<subdomain>.portalsai.io` | Where webhook toolpacks call back (staged reads/writes). |
| `WEB_APP_URL` | `!Ref FrontendOrigin` | The web origin invite links are built on (#889). |
| `GOOGLE_OAUTH_REDIRECT_URI` | `https://api-<env>.portalsai.io/api/connectors/google-sheets/callback` | Public redirect URI registered in the Google OAuth app. |
| `MICROSOFT_OAUTH_REDIRECT_URI` | `https://api-<env>.portalsai.io/api/connectors/microsoft-excel/callback` | Public redirect URI registered in the Azure app. |
| `REDIS_URL` | `rediss://${Endpoint}:${Port}` from the `<env>-RedisTls*` exports | TLS to the encrypted cache; there is no plaintext cache since #872. |
| `DB_MASTER_SECRET_ARN` | the database stack's `<env>-DbMasterSecretArn` export | The app resolves the DB password from it per connection, absorbing RDS rotation (#500). |

##### 4. GitHub Actions repo secrets — consumed by the deploy workflow

Set under **Settings → Secrets and variables → Actions** in the GitHub repo. Read by `.github/workflows/deploy-dev.yml`.

| Secret | Purpose |
|--------|---------|
| `AWS_ROLE_ARN` | OIDC role assumed by every job in the workflow. |
| `DEV_HOSTED_ZONE_ID` | Route 53 hosted-zone id for `*.portalsai.io`. |
| `DEV_SECRET_ARN_DATABASE_URL` | Full ARN of `portalai/dev/database-url`. |
| `DEV_SECRET_ARN_ENCRYPTION_KEY` | Full ARN of `portalai/dev/encryption-key`. |
| `DEV_SECRET_ARN_ANTHROPIC_API_KEY` | Full ARN of `portalai/dev/anthropic-api-key`. |
| `DEV_SECRET_ARN_TAVILY_API_KEY` | Full ARN of `portalai/dev/tavily-api-key`. |
| `DEV_SECRET_ARN_GOOGLE_OAUTH_CLIENT_SECRET` | Full ARN of `portalai/dev/google-oauth-client-secret`. |
| `DEV_SECRET_ARN_MICROSOFT_OAUTH_CLIENT_SECRET` | Full ARN of `portalai/dev/microsoft-oauth-client-secret`. |
| `DEV_SECRET_ARN_OAUTH_STATE_SECRET` | Full ARN of `portalai/dev/oauth-state-secret`. |
| `DEV_SECRET_ARN_GEOCODING_API_KEY` | Full ARN of `portalai/dev/geocoding-api-key`. |
| `DEV_SECRET_ARN_STRIPE_SECRET_KEY` | Full ARN of `portalai/dev/stripe-secret-key`. |
| `DEV_SECRET_ARN_STRIPE_WEBHOOK_SECRET` | Full ARN of `portalai/dev/stripe-webhook-secret`. |
| `DEV_SECRET_ARN_GITHUB_DISPATCH_TOKEN` | Full ARN of `portalai/dev/github-dispatch-token`. |
| `DEV_VITE_AUTH0_DOMAIN` | Frontend build-time Auth0 tenant domain. |
| `DEV_VITE_AUTH0_CLIENT_ID` | Frontend build-time Auth0 SPA client id. |
| `DEV_VITE_AUTH0_AUDIENCE` | Frontend build-time Auth0 API audience. |
| `DEV_VITE_AUTH0_QA_CONNECTION` | The QA sign-in's Auth0 connection (#489). |

Each `DEV_SECRET_ARN_*` secret holds the **full** ARN (including the random suffix) of the matching Secrets Manager entry — partial ARNs fail with `ResourceNotFoundException` at task startup. Retrieve an ARN with:

```
aws secretsmanager describe-secret --secret-id portalai/dev/<name> --query ARN --output text
```

##### Commands

```
portalops vars describe --env app-dev             # inventory + backing paths
portalops vars list --env app-dev                 # current values (secrets masked)
portalops vars list --env app-dev --unmask        # reveal secret values
portalops vars get <KEY> --env app-dev            # print one value, unmasked
portalops vars set <KEY> <VALUE> --env app-dev --yes   # upsert one value
portalops vars set <KEY> - --env app-dev --yes    # upsert from stdin
portalops vars apply <FILE> --env app-dev --yes   # bulk upsert from KEY=VALUE file
portalops vars template [FILE] --env app-dev      # write a starter file (0600) pre-filled
                                                  # with current values
                                                  # (default: ./cloud-vars.<env>.env)
```

Bulk flow for setting up a new environment or rotating values:

```
portalops vars template --env app-dev
# edit ./cloud-vars.app-dev.env (do NOT commit — it contains plaintext secrets)
portalops vars apply ./cloud-vars.app-dev.env --env app-dev --yes
```

`apply` validates every key against the inventory before any write happens; an unknown key fails the whole batch. Setting a `KEY` that doesn't yet have a Secrets Manager secret will create it — the CLI then warns you to update the corresponding `SecretArn*` parameter in `infra/cloudformation/backend.yml` and add the matching `<ENV>_SECRET_ARN_<KEY>` GitHub repo secret (see §4) before the next deploy.

## Repositories

Every Drizzle table gets a corresponding repository class that extends the generic `Repository<TTable, TSelect, TInsert>` base class. The base class provides type-safe CRUD operations with built-in soft-delete awareness — all reads and updates automatically skip rows where `deleted IS NOT NULL`.

### Updating Records

The base repository exposes three update methods. All three ignore soft-deleted rows and accept an optional `DbClient` parameter for transaction support.

#### `update(id, data, client?)` — Single row by ID

```typescript
const updated = await usersRepo.update("user-123", { email: "new@example.com" });

if (!updated) {
  // Row not found or already soft-deleted
}
```

Returns the updated row, or `undefined` if the ID does not exist or the row is soft-deleted.

#### `updateWhere(where, data, client?)` — Multiple rows matching a condition

Applies the same partial update to every row matching a `where` clause.

```typescript
import { eq } from "drizzle-orm";
import { users } from "../db/schema/index.js";

const updated = await usersRepo.updateWhere(
  eq(users.role, "guest"),
  { role: "member" }
);
// updated: array of all rows that were changed
```

#### `updateMany(payloads, client?)` — Bulk update with per-row data

Each payload carries its own `id` and `data`, so every row can receive different values. The operation runs inside a transaction for atomicity (or re-uses an existing one).

```typescript
const updated = await usersRepo.updateMany([
  { id: "user-1", data: { displayName: "Alice" } },
  { id: "user-2", data: { displayName: "Bob" } },
]);
// Non-existent or soft-deleted IDs are silently skipped
```

### Using Transactions

Wrap cross-repository writes in a transaction so they commit or roll back as a unit.

#### Callback-based (recommended)

```typescript
const result = await Repository.transaction(async (tx) => {
  const org = await orgsRepo.create({ name: "Acme" }, tx);
  await orgUsersRepo.create({ organizationId: org.id, userId: "user-1" }, tx);
  return org;
});
```

#### Manual commit / rollback

```typescript
const { tx, commit, rollback } = await Repository.createTransactionClient();
try {
  await usersRepo.update("user-1", { role: "admin" }, tx);
  await auditRepo.create({ action: "PROMOTE", targetId: "user-1" }, tx);
  await commit();
} catch (err) {
  await rollback();
  throw err;
}
```

### Creating a Concrete Repository

1. Extend the base class with the table's types.
2. Add custom query methods as needed.
3. Export a singleton instance.

```typescript
import { Repository } from "./base.repository.js";
import { foos } from "../schema/index.js";
import type { FooSelect, FooInsert } from "../schema/zod.js";

class FoosRepository extends Repository<typeof foos, FooSelect, FooInsert> {
  constructor() {
    super(foos);
  }
}

export const foosRepo = new FoosRepository();
```

The singleton inherits all base methods (`findById`, `findMany`, `count`, `create`, `createMany`, `update`, `updateWhere`, `updateMany`, `softDelete`, `softDeleteMany`, `hardDelete`, `hardDeleteMany`) with full type safety.

### The sync ownership lock (#460)

Any operation that reaps by watermark must first hold `SyncLockService.withInstanceLock(connectorInstanceId, …)`.

The job-level entity lock is not enough: it keys on the job *row*, so it cannot see a BullMQ **stall re-delivery**, which runs a second pass of the *same* job without incrementing `attemptsMade`. Both passes then soft-delete "everything older than my watermark", and the later one deletes the earlier one's still-in-flight writes — measured at 34,000 records lost from a 397,960-record layer, on a job reporting `completed` with counts that added up.

It is a **session-scoped Postgres advisory lock** on a connection from `reserveConnection()`, not a Redis TTL lease. BullMQ re-delivered the job precisely *because it guessed wrong* about whether the first pass was alive — its lock renewal was starved by a long reap — and a TTL lease answers the same question with the same kind of timer, starved the same way. A session lock lets the database answer: the holder's connection is open or it is not, and if the process dies the lock is gone with no renewal and no operator action.

A pass that cannot acquire does **no work** and returns `superseded: true` (plus a best-effort `supersededBy`). It does not fail — nothing went wrong, there was simply nothing for it to do, and failing would have BullMQ retry it into the same wall.

**No reap predicate is an alternative.** "Rows this pass did not touch" is correct from each pass's own point of view; scoping the reap to a generation does not help either, since both passes of one job share a generation key (#439) and write identical `source_id`s. The premise that one pass is the only writer is what is wrong.

`layout_plan_commit` also reaps and is **not yet wrapped** — see #461 for why (its result schema's required fields make a superseded pass report a false result rather than an absent one).

### Soft-delete retention (#442)

Everything above soft-deletes, so tombstones accumulate and nothing removes them unless something is written to. That is not only a disk question: tombstones count toward `reltuples`, which sets the autoanalyze threshold at `50 + 0.1 × reltuples`, so a table thick with them raises its own analyze threshold and leaves large writes planning against stale statistics. `entity_records` reached **3.92M tombstones of 5.12M rows (77%, 8 GB)** on one dev box before this existed.

**`entity_records` retention rule.** A daily maintenance job (`entity-record-retention-purge.processor.ts`, 04:30 UTC) hard-deletes soft-deleted rows past their window. There are two windows, chosen by whether the row's parent `connector_entity` is *also* soft-deleted:

| Class | Discriminator | Env var | Default |
|---|---|---|---|
| Orphaned — parent entity deleted | `connector_entities.deleted IS NOT NULL` | `ENTITY_RECORD_ORPHAN_RETENTION_DAYS` | 7 days |
| Everything else — parent entity live | parent's `deleted IS NULL` | `ENTITY_RECORD_RETENTION_DAYS` | 30 days |

Orphans get the short window because nothing can ever reference them again — the instance-delete path drops the whole `er__<id>` table alongside them. The long window covers both the watermark reaper's tombstones and a user's direct delete, which are deliberately *not* distinguished from each other: separating them would need a `deleted_reason` column, and that cannot be backfilled since nothing recorded why the rows already on disk died.

Neither window is 0. Recovery from a tombstone is a manual SQL operation today (there is no restore feature), but it is a real one, and a same-day purge would remove the evidence trail for a bad sync.

Two implementation notes that generalize to any purge here:

- **The `er__<id>` projection is reclaimed by the FK, not by code.** The wide table's PK is `REFERENCES entity_records(id) ON DELETE CASCADE`, so a hard delete cascades. The soft-delete paths bypass it precisely because an `UPDATE` never fires a delete cascade (#423).
- **The purge is served by `entity_records_deleted_purge_idx (deleted) WHERE deleted IS NOT NULL`.** Every other index on the table is partial on `deleted IS NULL`, so between them they exclude exactly the rows a purge reads. Without this index the drain gets *slower* as it runs — measured 1,664 ms for a tail batch versus 0.089 ms with it.

Run summaries (`purgedOrphan`, `purgedLive`, `batches`, and both cutoffs) are recorded as the run's BullMQ `returnvalue` on the `maintenance` queue. (`GET /api/admin/maintenance` was removed in #685: it, and the other `/api/admin` routes, had no authorization and reached every org.)

**Security audit log (`audit_log`, #575).** An append-only, tamper-evident trail of security-relevant actions (logins, org/member changes, credential create/use, secret rotation, data delete). Emission goes through `AuditService.record` — **fail-open**: it is called *after* the audited action commits and never throws into the caller, so an audit-store outage means a logged, counted gap, never a blocked action. Tamper-evidence is a DB trigger (`audit_log_no_mutation`) that blocks every UPDATE and every DELETE *except* the retention purge, which opts in with `SET LOCAL app.audit_retention_purge = 'on'` (a `REVOKE` is a no-op against the table owner, and the app connects as owner until #397). The owner-gated read is `GET /api/organization/audit-log` (the owner predicate is what #576 later swaps for a role check). A daily purge (`audit-log-retention-purge.processor.ts`, 05:30 UTC) hard-deletes rows past `AUDIT_LOG_RETENTION_MONTHS` (default 24), with its run summary as the job's `returnvalue` like the others. `req.ip` is the real client IP only when `TRUST_PROXY_HOPS` is set to the deployment's proxy-chain length.

## S3 bucket setup (streaming upload pipeline)

The `FileUploadConnector` pipeline uploads raw bytes directly to S3 via presigned PUT URLs, then streams them back server-side during parse/interpret/commit. The frontend never ships workbook JSON over HTTP.

### Bucket configuration

1. **Create a bucket** named per `UPLOAD_S3_BUCKET` in the target AWS account/region (`UPLOAD_S3_REGION`). Enable default encryption (`SSE-S3`).
2. **CORS policy** — the browser PUTs directly against presigned URLs, so the bucket must allow cross-origin PUT from the web origin:
   ```json
   [
     {
       "AllowedMethods": ["PUT"],
       "AllowedOrigins": ["https://portal.ai", "https://*.portal.ai"],
       "AllowedHeaders": ["Content-Type", "Content-Length"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3000
     }
   ]
   ```
3. **Lifecycle rule** — objects under the `uploads/` prefix are short-lived. Set a lifecycle rule that expires them after 24 hours so abandoned uploads (user closed the tab mid-flow) are cleared automatically:
   ```json
   {
     "Rules": [
       {
         "ID": "expire-abandoned-uploads",
         "Status": "Enabled",
         "Filter": { "Prefix": "uploads/" },
         "Expiration": { "Days": 1 }
       }
     ]
   }
   ```
4. **IAM policy** — the API's execution role needs `s3:PutObject`, `s3:GetObject`, `s3:HeadObject`, `s3:DeleteObject` against `arn:aws:s3:::${UPLOAD_S3_BUCKET}/${UPLOAD_S3_PREFIX}/*`.

### Application-side sweeper

On every cold-start, `FileUploadSessionService.sweepStaleUploads()` soft-deletes `file_uploads` rows older than 24 h in any non-`committed` state and best-effort deletes their S3 objects. The lifecycle rule above is the durability guarantee; the sweeper is a UI-visible cleanup so admin views don't show zombie draft rows.

### Observability

Pino log events from the pipeline (filter on `event:`):
- `upload.presign.issued` — counts + total declared bytes per presign call.
- `upload.confirmed` — one per `POST /api/file-uploads/confirm` success.
- `upload.parse.completed` — `sheetCount`, `fileCount`, `sliced`, `durationMs`.
- `upload.cache.miss` — fired when `resolveWorkbook` re-streams from S3 because the Redis cache expired (or was evicted).
- `upload.sweep.started` — startup sweeper with `count` of rows being purged.

## Authentication

This API uses Auth0 JWT tokens for authentication. Protected routes require a valid JWT token in the Authorization header:

```
Authorization: Bearer <your-jwt-token>
```

You can test protected endpoints using the Swagger UI by clicking the "Authorize" button and entering your JWT token.

## Include / Join Convention

Routes are **not** responsible for handling join logic. The router intakes an `include` query parameter, parses it, and passes the resulting array to repository methods. The repository layer owns the actual join or batch-loading implementation. This pattern applies primarily to **GET requests** (list and detail endpoints).

### URL Standard

Standard query parameters for list endpoints:

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | `int` | Max rows to return |
| `offset` | `int` | Number of rows to skip |
| `sortBy` | `string` | Column to sort by |
| `sortOrder` | `asc \| desc` | Sort direction |
| `search` | `string` | Case-insensitive keyword search |
| `include` | `string` | Comma-separated list of related data to include |

The specific values accepted by `include` are determined at an endpoint level — each endpoint defines which relations it supports. Additional custom parameters (single strings or comma-separated) are allowed per endpoint.

```
GET /api/connector-entities?include=fieldMappings,connectorInstance,tags&limit=20&offset=0&sortOrder=asc&sortBy=created&search=customer
```

### Router Parsing

The router splits the comma-separated `include` value and passes it as a string array:

```typescript
const { limit, offset, sortBy, sortOrder, search, include } = req.query;
const include_ = include?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];

const listOpts = {
  limit,
  offset,
  orderBy: { column, direction: sortOrder },
  include: include_,
};

const results = await DbService.repository.foos.findMany(where, listOpts);
```

### Repository Implementation

Concrete repositories extend `ListOptions` with `include?: string[]` and override `findMany` (or add custom finders) to handle the join logic:

```typescript
interface FoosListOptions extends ListOptions {
  include?: string[];
}

class FoosRepository extends Repository<typeof foos, FooSelect, FooInsert> {
  async findMany(
    where: SQL | undefined,
    opts: FoosListOptions = {},
    client: DbClient = db,
  ): Promise<FooSelect[]> {
    if (opts.include?.includes("bar")) {
      return this.findManyWithBar(where, opts, client);
    }
    return super.findMany(where, opts, client);
  }
}
```

Two patterns are used depending on the relationship cardinality:

1. **LEFT JOIN** — for 1-to-1 relations. Directly joins tables in the query using `getTableColumns()` and Drizzle's `.leftJoin()`.
2. **Post-query batch-loading** — for 1-to-many relations. Fetches base rows first, then loads related data in parallel via `Promise.all()` and maps them back.

### OpenAPI Documentation

Every list endpoint that accepts `include` must document the supported values in its `@openapi` JSDoc:

```typescript
/**
 * @openapi
 *   - in: query
 *     name: include
 *     schema:
 *       type: string
 *     description: "Comma-separated list of related data to include — bar, baz"
 */
```

### Currently Supported Includes

| Endpoint | Supported `include` values |
|----------|---------------------------|
| `GET /api/connector-entities` | `fieldMappings`, `connectorInstance`, `tags` |
| `GET /api/connector-instances` | `connectorDefinition` |
| `GET /api/entity-groups` | `memberCount` |
| `GET /api/field-mappings` | `connectorEntity`, `columnDefinition` |

## Style Guide

### Services

Services should export classes with methods instead of exporting single functions.

```typescript
// ✅ Good — class with methods
export class UserService {
  public static async getById(id: string): Promise<User> {
    logger.info({ id }, "Fetching user by ID");
    // ...
  }

  public static async update(id: string, data: UpdateUserDto): Promise<User> {
    logger.info({ id }, "Updating user");
    // ...
  }
}

// ❌ Bad — loose exported functions
export async function getUser(id: string) { /* ... */ }
export async function updateUser(id: string, data: UpdateUserDto) { /* ... */ }
```

### Logging

Routes, services, and database queries should log every action.

```typescript
// In a route handler
profileRouter.get("/", async (req, res, next) => {
  logger.info({ userId: req.auth?.payload.sub }, "GET /api/profile called");
  // ...
});

// In a service method
export class Auth0Service {
  public static async getAuth0UserProfile(
    accessToken: string,
    issuer: string | undefined // tokenIssuer(req); undefined means Auth0
  ): Promise<Auth0UserProfile> {
    logger.debug({ url: userInfoUrl }, "Fetching user profile from Auth0");
    const response = await fetch(userInfoUrl, { /* ... */ });
    logger.info({ sub: userProfile.sub }, "Successfully fetched user profile");
    return userProfile;
  }
}

// In a database query
export class UserRepository {
  public static async findById(id: string): Promise<User | null> {
    logger.debug({ id }, "Querying user by ID");
    const user = await db.query("SELECT * FROM users WHERE id = $1", [id]);
    logger.info({ id, found: !!user }, "User query complete");
    return user;
  }
}
```

### Request Validation

Routes should validate request parameters/body using middleware, and extend the express object for type safety.

Route files import `Request` from `src/types/request.ts`, not from `express` (#897). Express 5's types widen every route param to `string | string[]` because a `*splat` wildcard yields an array; the API registers no wildcards, so that type keeps params as strings, and `express-route-inventory.util.test.ts` fails if a wildcard route is ever added. A request with no body reaches its route with `req.body` as `{}`, whatever the method (`empty-body.middleware.ts`), and the query parser is Express 5's default `simple`, so query keys are flat strings.

```typescript
// Define a typed request interface extending Express
interface GetUserRequest extends Request {
  params: { userId: string };
}

// Validation middleware
function validateGetUser(req: Request, _res: Response, next: NextFunction) {
  const { userId } = req.params;
  if (!userId || typeof userId !== "string") {
    return next(new ApiError(400, ApiCode.USER_INVALID_ID, "Invalid user ID"));
  }
  next();
}

// Use the middleware on the route
userRouter.get("/:userId", validateGetUser, async (req: GetUserRequest, res, next) => {
  // req.params.userId is guaranteed to be a valid string here
});
```

### Response Validation

Routes should validate the response before sending payload.

```typescript
userRouter.get("/:userId", validateGetUser, async (req: GetUserRequest, res, next) => {
  try {
    const user = await UserService.getById(req.params.userId);

    // Validate the response payload before sending
    if (!user || !user.id || !user.email) {
      return next(new ApiError(500, ApiCode.USER_MALFORMED_RESPONSE, "Malformed user response"));
    }

    return HttpService.success(res, { user });
  } catch (error) {
    return next(error);
  }
});
```

### Error Handling

Handle all errors using the `ApiError` class. Pass them into the `next()` function so that all errors are funneled to the catch-all error handler consistently.

```typescript
// ✅ Good — throw ApiError and pass to next()
profileRouter.get("/", async (req, res, next) => {
  try {
    const accessToken = req.headers.authorization?.substring(7);
    if (!accessToken) {
      return next(new ApiError(401, ApiCode.PROFILE_MISSING_TOKEN, "Missing access token"));
    }

    // Pass the token's issuer: an OIDC install's token isn't Auth0's (#950).
    const profile = await Auth0Service.getAuth0UserProfile(accessToken, tokenIssuer(req));
    return HttpService.success(res, { profile });
  } catch (error) {
    // Wrap unknown errors in ApiError before passing to next()
    if (error instanceof ApiError) {
      return next(error);
    }
    return next(new ApiError(500, ApiCode.PROFILE_FETCH_FAILED, "Failed to fetch profile"));
  }
});

// ❌ Bad — sending error responses directly in the route
profileRouter.get("/", async (req, res) => {
  try {
    // ...
  } catch (error) {
    res.status(500).json({ message: "Something went wrong" }); // Bypasses error handler
  }
});
```

### API Error Codes

Error codes are unique enum strings defined in `ApiCode` (see [src/constants/api-codes.constants.ts](src/constants/api-codes.constants.ts)). They identify specific points of failure in a route or service, making production debugging straightforward. Every `ApiError` must include one.

Codes follow the format `<DOMAIN>_<FAILURE>` — the domain identifies the route or service, and the failure describes what went wrong.

```typescript
// src/constants/api-codes.constants.ts
export enum ApiCode {
  // Profile
  PROFILE_MISSING_TOKEN = "PROFILE_MISSING_TOKEN",
  PROFILE_FETCH_FAILED  = "PROFILE_FETCH_FAILED",

  // User
  USER_INVALID_ID         = "USER_INVALID_ID",
  USER_NOT_FOUND          = "USER_NOT_FOUND",
  USER_MALFORMED_RESPONSE = "USER_MALFORMED_RESPONSE",

  // Auth
  AUTH_TOKEN_EXPIRED = "AUTH_TOKEN_EXPIRED",
  AUTH_UNAUTHORIZED  = "AUTH_UNAUTHORIZED",
}
```

When adding a new route or service, add corresponding error codes to the enum:

```typescript
// Usage in a route
return next(new ApiError(404, ApiCode.USER_NOT_FOUND, "User not found"));

// The client receives a structured error response:
// {
//   "success": false,
//   "message": "User not found",
//   "code": "USER_NOT_FOUND"
// }
```

This makes it possible to search logs and error tracking tools by code (e.g. `USER_NOT_FOUND`) to pinpoint the exact failure location without relying on ambiguous status codes or message strings.

## Troubleshooting

### Auth0 login loops back to the sign-in page

**Symptom.** Signing in with Google appears to succeed, then the app lands back on the sign-in page, every time. The Auth0 tenant logs show `actions_execution_failed` on a post-login Action.

**Cause.** The tenant still runs a post-login Action that calls `POST /api/webhooks/auth0/sync`. #577 removed that route, so the call fails, and Auth0 fails the whole login when an Action fails. The API logs show those calls failing with a 4xx; prod logged `401`s on `/api/webhooks/auth0/sync`. Nothing else in the app is wrong. This is how prod's login broke after v1.1.0 (#873).

**Fix.** In that tenant, open **Actions → Triggers → post-login**, drag the Action out of the flow, click **Apply**, then delete the Action. Login works at once. Users are provisioned on their first authenticated request, so nothing is lost. A tenant needs no post-login Action at all (`docs/PROD_PROVISIONING.runbook.md` §2).

### Postgres `28P01` — password authentication failed

The app's `DATABASE_URL` secret is out of sync with the live DB password. Happens when the RDS master password rotates (or is reset) but the app-facing `portalai/<env>/database-url` secret isn't updated. Rotation is currently **disabled** on non-production environments, but the two secrets can still drift via snapshot restores, manual `ALTER USER`, or re-enabling rotation.

**Fix — rewrite the app secret from the RDS-managed secret, then restart ECS tasks:**

```bash
ENV=dev  # or whichever environment

# 1. Find the RDS-managed secret ARN for this env's DB
MASTER_SECRET_ARN=$(aws rds describe-db-instances \
  --db-instance-identifier "portalai-${ENV}" \
  --query 'DBInstances[0].MasterUserSecret.SecretArn' --output text)

# 2. Read the live password and build a fresh DATABASE_URL
NEW_URL=$(python3 <<PY
import json, subprocess, urllib.parse
raw = subprocess.check_output([
  "aws","secretsmanager","get-secret-value",
  "--secret-id","$MASTER_SECRET_ARN",
  "--query","SecretString","--output","text"
]).decode()
d = json.loads(raw)
pw = urllib.parse.quote(d["password"], safe="")
host = f"portalai-${ENV}.cg9sw0okylia.us-east-1.rds.amazonaws.com"
print(f"postgresql://{d['username']}:{pw}@{host}:5432/portal_ai?sslmode=require")
PY
)

# 3. Overwrite the app-facing secret
aws secretsmanager put-secret-value \
  --secret-id "portalai/${ENV}/database-url" \
  --secret-string "$NEW_URL"

# 4. Force ECS to pull the new value (secrets are only read at task start)
aws ecs update-service \
  --cluster "portalai-${ENV}" \
  --service "portalai-api-${ENV}" \
  --force-new-deployment
```

Rollout takes a few minutes — the ALB drains the old task (default 300s deregistration delay) while the new task comes up with fresh credentials.

**Longer-term fix.** For any environment that enables password rotation, the above procedure is manual toil. The structural solution is RDS Proxy with IAM auth from the app: the proxy handles the DB password via Secrets Manager (rotation-safe), and the app authenticates to the proxy via short-lived IAM tokens (no static secret). Revisit when a production environment is provisioned.

