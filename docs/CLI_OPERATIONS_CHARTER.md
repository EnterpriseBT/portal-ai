# Portal.ai CLI Operations Charter

The standing **operation → CLI index** for maintaining, inspecting, and configuring Portal.ai environments (`local`, `app-dev` and `prod`), usable by a **human or a Claude agent**. Every relevant maintenance, logging, and configuration task appears once, mapped to its owning CLI, rated operable or not, and pointed at the per-surface guide that carries the full runbook.

This charter is a **thin index**, not a runbook. It answers *"which CLI, and roughly how"* and reports coverage; the exact commands, flags, examples, auth setup, and allowlists live in the four per-surface guides:

| Surface | Guide | Owning CLI(s) |
|---|---|---|
| AWS | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | `aws` |
| Stripe | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | `stripe` |
| Auth0 | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | `auth0` |
| Native | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | `portalops`, `portalai` |

> **Priority:** AWS and Auth0 are where operator console time concentrates — they are the surfaces this charter (and its guides) covers most thoroughly.

## How to read this

Each surface below carries one operations table. Every row is one operation, with these columns:

| Column | Meaning | Allowed values |
|---|---|---|
| **Operation** | The task an operator/agent actually asks for, in imperative phrasing (e.g. "Tail app-dev API logs for an error"). | free text |
| **Category** | Which kind of work; drives the coverage denominator (logging reported separately). | `maintenance` · `logging` · `configuration` |
| **Envs** | Which environments the operation applies to. | subset of `local` · `app-dev` · `prod` |
| **Owning CLI** | The one CLI that performs it. | `aws` · `stripe` · `auth0` · `portalops` · `portalai` |
| **Command** | A canonical, copy-paste one-liner **including any guard flags** — the starting point; the full runbook is in the guide. `—` if none exists. | command or `—` |
| **Operable?** | Whether the operation meets the CLI-operable predicate (below) in **every** env it applies to. | `yes` · `no` |
| **Guide ref** | Link to the per-surface guide section with the full command/flags/examples. | link or `—` |
| **Disposition** | The classification of the row — never blank. | `covered` · `gap → #<n>` · `exception: <reason>` · `deploy-infra: <reason>` |

**CLI-operable predicate.** An operation is **operable** iff **all three** hold:

1. **A documented command exists** — native (`portalops`/`portalai`) or vendor-CLI (`aws`/`stripe`/`auth0`).
2. **Non-interactive or flag-guarded** — runnable without an interactive-only prompt; confirmations are explicit flags (`--yes`, `--confirm-prod`). A REPL/hold-open with a documented one-shot form (e.g. `portalops db psql -- -c <sql>`) counts as operable via that form.
3. **Machine-readable output** — emits JSON (`--json` / `--output json`) or the guide documents how to parse it.

`Operable? = yes` requires the predicate to hold in **every** environment listed in `Envs`. An operation operable in `local` but not `app-dev` is a **parity defect** — rated `no`, with the disposition naming the missing environment.

**Coverage bar.** Let `D` = the count of `maintenance` + `configuration` operations (logging excluded) and `N` = those rated `operable`. The bar passes iff:

- `N / D ≥ 0.90`, **and**
- every operation in the whole table (all categories) has a non-blank `Disposition` (100% classified).

The [Coverage](#coverage) section reports `N/D` as a fraction and percent, the logging sub-figure separately, and any parity defects. Numbers are reported honestly — a shortfall is enumerated and routed, never rounded up to clear the bar.

**Guard convention.** Per-environment guard expectations are not a separate column — they live inline in the `Command` as the flags the task actually needs: `--yes` for `app-dev` (staging) mutations; `--yes --confirm-prod` for the future prod non-destructive case; destructive `prod` operations are shown as blocked, not as a runnable command. There is no actor/role tagging — authentication is configured per-env and the human drives the session, so every operable row is assumed unattended-operable.

**Vendor mutation safety is the credential, not a prompt.** For the vendor CLIs (`aws`/`stripe`/`auth0`), the safety boundary on a mutating row is a **read-scoped credential** — a read-only IAM identity, a restricted read key, or a read-only M2M — that makes the write **server-side-impossible**. It is **not** a Claude Code permission prompt (bypassable per session mode) and **not** the `.claude` allowlist (which only reduces prompts for reads). Run agents/inspection under the read-scoped credential; mutations require an operator with a write-capable credential. Native CLIs (`portalops`/`portalai`) additionally carry the server-enforced `--yes`/`--confirm-prod` guards above. Per the standing rule, safety gates are enforced, not prompted.

For AWS this is now concrete (#397): the read-scoped credential is the `portalai-{env}-operator-read` role and the write credential is `portalai-{env}-operator-write` (prod-write MFA-gated), both assumed by the assume-only `portalai-operator` user — defined in `infra/cloudformation/iam.yml`, which also replaced `AdministratorAccess` on the `github-cicd-deploy-{dev,prod}` roles with scoped policies. See [`AWS_CLI_OPS.md`](AWS_CLI_OPS.md) → *Operator roles*.

**Overlap rule (compose-test).** Native-over-vendor glue is allowed **only** when the native command *composes* vendor primitives into a Portal-domain operation; a thin passthrough of a vendor CLI is rejected (use the vendor CLI directly, per its guide). See [Overlap decisions](#overlap-decisions).

## AWS

> **Out-of-band, runbook-driven (#369).** Two operations below have no CLI at all: they happen in a vendor console, behind a paid account we hold no API credential for. They are *classified*, not omitted — an operation a human performs by hand is still an operation, and leaving it off the charter is how the next one also goes unrecorded. Their `Guide ref` points at a runbook rather than an issue, and the runbook is the executable artifact.

_Auth: ambient AWS credentials (SSO / `AWS_PROFILE` / CI OIDC); per-env scoping is the identity's ability to act on that env's resources. `local` has **no** AWS surface (it runs from `.env` / docker-compose), so these operations apply to `app-dev` and `prod`. Region `us-east-1`. Resource names follow `portalai-${env}` (`app-dev` → `dev`); exact identifiers and full flag sets are pinned in [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) — the `Command` here is the canonical starting point._

| Operation | Category | Envs | Owning CLI | Command | Operable? | Guide ref | Disposition |
|---|---|---|---|---|---|---|---|
| Tail live API logs for an error | logging | app-dev | aws | `aws logs tail /ecs/portalai-api-dev --follow --format short` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Search API logs over a time window | logging | app-dev | aws | `aws logs filter-log-events --log-group-name /ecs/portalai-api-dev --filter-pattern ERROR --start-time <epoch-ms>` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Check API service health / running task count | maintenance | app-dev | aws | `aws ecs describe-services --cluster portalai-dev --services portalai-api-dev` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Open a shell in a running API task (debug) | maintenance | app-dev | aws | `aws ecs execute-command --cluster portalai-dev --task <task-id> --container <container> --interactive --command "/bin/sh"` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Force a new deployment / restart the API | maintenance | app-dev | aws | `aws ecs update-service --cluster portalai-dev --service portalai-api-dev --force-new-deployment` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Run an ad-hoc one-off task (e.g. migration) | maintenance | app-dev | aws | `aws ecs run-task --cluster portalai-dev --task-definition portalai-api-dev --overrides <json>` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Check the RDS instance status | maintenance | app-dev | aws | `aws rds describe-db-instances --query "DBInstances[?contains(DBInstanceIdentifier,'portalai')]"` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Inspect a CloudFormation stack's status / outputs | maintenance | app-dev | aws | `aws cloudformation describe-stacks --stack-name portalai-dev-backend` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Deploy / update an infra stack (ad-hoc; normal path is CI) | configuration | app-dev | aws | `aws cloudformation deploy --stack-name portalai-dev-backend --template-file infra/cloudformation/backend.yml --tags Project=portalai Env=dev` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Inspect uploaded files in the S3 upload bucket | maintenance | app-dev | aws | `aws s3 ls s3://<upload-bucket>/` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| List the service's running tasks (get a task id) | maintenance | app-dev | aws | `aws ecs list-tasks --cluster portalai-dev --service-name portalai-api-dev` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Inspect the deployed task definition (image / revision) | maintenance | app-dev | aws | `aws ecs describe-task-definition --task-definition portalai-api-dev` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Check ALB target health for the API service | maintenance | app-dev | aws | `aws elbv2 describe-target-health --target-group-arn <api-target-group-arn>` | yes | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | covered |
| Inject a new secret into the running API task | configuration | app-dev | aws | `—` | no | [#224](https://github.com/EnterpriseBT/portal-ai/issues/224) | deploy-infra: needs a `ValueFrom` mapping in `backend.yml` (no single CLI command wires a secret into the task def) — see `stripe-secret-key` finding |
| Inspect the domain's DNS records | maintenance | all | aws | `aws route53 list-resource-record-sets --hosted-zone-id <zone-id>` | yes | [#369](https://github.com/EnterpriseBT/portal-ai/issues/369) | covered |
| Publish / update mail DNS (MX, SPF, DMARC, DKIM) | configuration | all | aws | `aws cloudformation deploy --stack-name portalai-dns-email --template-file infra/cloudformation/dns-email.yml --tags Project=portalai Env=shared` | yes | [#369](https://github.com/EnterpriseBT/portal-ai/issues/369) | covered — domain-wide, not per-env |
| Provision a mailbox / alias (Google Workspace) | configuration | all | — | `—` | no | [`docs/PORTALSAI_MAIL.runbook.md`](PORTALSAI_MAIL.runbook.md) | **out-of-band, runbook-driven** — a vendor console with a paid seat and no API we hold credentials for |
| Obtain the DKIM key after domain verification | configuration | all | — | `—` | no | [`docs/PORTALSAI_MAIL.runbook.md`](PORTALSAI_MAIL.runbook.md) | **out-of-band, runbook-driven** — generated by Google only after verification, then passed to the stack as `DkimValue` |
| Complete the deployment security review (per residency client; SaaS baseline once) | configuration | prod | — | `—` | no | [`docs/DEPLOYMENT_SECURITY_REVIEW.md`](DEPLOYMENT_SECURITY_REVIEW.md) | **out-of-band, runbook-driven (#582)** — a human review with the client's security team (egress / subprocessor DPA / telemetry / deployment checklist); the template carries the SaaS baseline as its worked example |

## Auth0

Runbook: [`docs/AUTH0_CLI_OPS.md`](AUTH0_CLI_OPS.md).

_Auth: `auth0` CLI, authenticated per-tenant (`auth0 login`). **Each environment has its own Auth0 tenant — `local` and `app-dev` are separate** (`app-dev` → `portalsai-staging.us.auth0.com`); select the target tenant with `auth0 tenants use <tenant>` before running directory ops, and never assume a change in one tenant reflects in the other. `prod` has its own tenant. The `auth0` CLI is non-interactive with a global `--json` flag; exact subcommand syntax is pinned in [#226](https://github.com/EnterpriseBT/portal-ai/issues/226)._

| Operation | Category | Envs | Owning CLI | Command | Operable? | Guide ref | Disposition |
|---|---|---|---|---|---|---|---|
| Tail tenant logs (login / auth troubleshooting) | logging | local · app-dev | auth0 | `auth0 logs tail --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Search tenant logs (e.g. failed logins) | logging | local · app-dev | auth0 | `auth0 logs list --filter "type:f" --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Find a user by email | maintenance | local · app-dev | auth0 | `auth0 users search --query "email:user@example.com" --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Get a user's profile | maintenance | local · app-dev | auth0 | `auth0 users show <user-id> --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Block / unblock or update a user | configuration | local · app-dev | auth0 | `auth0 users update <user-id> --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Delete a user | configuration | local · app-dev | auth0 | `auth0 users delete <user-id> --force` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Assign / remove a user's role | configuration | local · app-dev | auth0 | `auth0 users roles add <user-id> --roles <role-id>` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Show a user's assigned roles | maintenance | local · app-dev | auth0 | `auth0 users roles show <user-id> --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| List roles & their permissions | maintenance | local · app-dev | auth0 | `auth0 roles list --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| List / inspect applications | configuration | local · app-dev | auth0 | `auth0 apps list --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Update an application (callbacks, grant types) | configuration | local · app-dev | auth0 | `auth0 apps update <client-id> --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Select the tenant for an environment | configuration | local · app-dev | auth0 | `auth0 tenants use <tenant>` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| List tenants / confirm the active tenant | maintenance | local · app-dev | auth0 | `auth0 tenants list --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |
| Inspect APIs / audiences | maintenance | local · app-dev | auth0 | `auth0 apis list --json` | yes | [#226](https://github.com/EnterpriseBT/portal-ai/issues/226) | covered |

## Stripe

_Auth: `stripe` CLI with a per-env (restricted) key — test-mode for `local`/`app-dev`, live-mode for `prod`. Prices are the source of truth in Stripe (no amounts in code — the app resolves by **lookup key** only); creating/updating prices is an operator act here, the app never creates them. Full runbook: [#225](https://github.com/EnterpriseBT/portal-ai/issues/225)._

| Operation | Category | Envs | Owning CLI | Command | Operable? | Guide ref | Disposition |
|---|---|---|---|---|---|---|---|
| List / inspect recent Stripe events (webhook debugging) | logging | local · app-dev | stripe | `stripe events list --limit 10` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Retrieve a specific event | maintenance | local · app-dev | stripe | `stripe events retrieve <event-id>` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Inspect a customer's subscription(s) | maintenance | local · app-dev | stripe | `stripe subscriptions list --customer <cus-id>` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Look up a customer by email | maintenance | local · app-dev | stripe | `stripe customers list --email user@example.com` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| List products & prices (incl. lookup keys) | configuration | local · app-dev | stripe | `stripe prices list --lookup-keys <key> --active` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Create a price + lookup key (new / updated tier) | configuration | local · app-dev | stripe | `stripe prices create --product <prod-id> --currency usd --unit-amount <cents> --lookup-key <key>` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Move a subscription to a new price | configuration | local · app-dev | stripe | `stripe subscriptions update <sub-id> -d "items[0][price]"=<price-id>` | yes | [#225](https://github.com/EnterpriseBT/portal-ai/issues/225) | covered |
| Forward webhook events to a local endpoint (dev) | logging | local | stripe | `stripe listen --forward-to localhost:3001/api/webhooks/stripe` | yes | [#244](https://github.com/EnterpriseBT/portal-ai/issues/244) | covered |
| Trigger a test webhook event | maintenance | local · app-dev | stripe | `stripe trigger checkout.session.completed` | yes | [#244](https://github.com/EnterpriseBT/portal-ai/issues/244) | covered |

## Native (`portalops` / `portalai`)

_Invocation: in the devcontainer both CLIs are on `PATH` — run `portalops` / `portalai` directly (the examples below assume this). They resolve to each package's built `dist/bin.js`, so rebuild after a source change; outside the container, prefix with `npx`._

_Auth: `cli-env` — AWS-IAM (infra/DB) + Auth0 device-flow (app API); `--env` required on every command, `--json` on every command. Guards are keyed on env `kind`: `local` unrestricted, `app-dev` (staging) mutations need `--yes`, `prod` destructive **blocked** + non-destructive needs `--yes --confirm-prod`. For `--env local`, DB-touching ops (`db *`, `org`/`user`/`member`, `tier apply`) read `DATABASE_URL` (and `AUTH0_*` for `login`) from the CLI's **own package `.env`** (`packages/admin-cli/.env` / `packages/devops-cli/.env`, git-ignored, auto-loaded for local only — #632; copy from the committed `.env.example`), or from an explicit shell export (which wins). app-dev/prod ignore the file and resolve from AWS. `vars` is **`app-dev`/`prod` only** — `local` config lives in `.env`, not an AWS catalog. Full runbook: [#227](https://github.com/EnterpriseBT/portal-ai/issues/227)._

| Operation | Category | Envs | Owning CLI | Command | Operable? | Guide ref | Disposition |
|---|---|---|---|---|---|---|---|
| List env config values (masked) | configuration | app-dev | portalops | `portalops vars list --env app-dev --json` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Get one config value | configuration | app-dev | portalops | `portalops vars get <KEY> --env app-dev --json` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Set a config value / secret | configuration | app-dev | portalops | `portalops vars set <KEY> <value> --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Apply a full config file (validate-then-write) | configuration | app-dev | portalops | `portalops vars apply <file> --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Open a DB tunnel to the env's database | maintenance | app-dev | portalops | `portalops db tunnel --env app-dev` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered (hold-open stream) |
| Run a one-shot SQL query | maintenance | local · app-dev | portalops | `portalops db psql --env app-dev -- -c "SELECT 1"` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Reset the database (destructive) | maintenance | local · app-dev | portalops | `portalops db reset --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered (destructive — blocked in prod) |
| Seed the database | maintenance | local · app-dev | portalops | `portalops db seed --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Converge tier catalog to the DB (Stripe price resolution) | configuration | local · app-dev | portalops | `portalops tier apply --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Compose the env's `DATABASE_URL` (password redacted unless `--write`) | configuration | app-dev · prod | portalops | `portalops db url --env app-dev --json` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered |
| Truncate + re-seed the database (destructive) | maintenance | local · app-dev | portalops | `portalops db reset-seed --env app-dev --yes` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (destructive — blocked in prod) |
| Upgrade the database: migrations + seed under one advisory lock | maintenance | local · app-dev · prod | portalops | `portalops db upgrade --env app-dev --yes` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (#581; ECS one-off task, or the app's `db:upgrade` locally) |
| Report each cache's encryption | maintenance | app-dev · prod | portalops | `portalops cache status --env app-dev --json` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (#852; read-only) |
| Scale the API service's task count | maintenance | app-dev · prod | portalops | `portalops service scale <n> --env app-dev --yes` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (scale to 0 refuses while jobs are active) |
| Show live non-terminal jobs by status and type | maintenance | local · app-dev · prod | portalops | `portalops jobs status --env app-dev --json` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (read-only) |
| Re-queue live jobs missing from the queue | maintenance | local · app-dev · prod | portalops | `portalops jobs redispatch --env app-dev --yes` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered (#867; fails fast when Redis is unreachable) |
| Update a custom tier's fields / set its blurb | configuration | local · app-dev · prod | portalops | `portalops tier update <slug> … --env app-dev --yes` · `portalops tier description <slug> … --env app-dev --yes` | yes | [COMMANDS.md](../packages/devops-cli/COMMANDS.md) | covered |
| One-shot local provisioning after a full reset (migrate + seed + tier apply + optional e2e org) | maintenance | local | portalops | `portalops local provision --env local --yes` | yes | [#490](https://github.com/EnterpriseBT/portal-ai/issues/490) | covered (local-only by contract — other envs exit 2) |
| List / inspect organizations | maintenance | local · app-dev | portalai | `portalai org list --env app-dev --json` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Create / provision an organization | configuration | local · app-dev | portalai | `portalai org create --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Set an org's tier | configuration | local · app-dev | portalai | `portalai org set-tier <org-id> <tier> --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Add / remove an org member | configuration | local · app-dev | portalai | `portalai member add <org-id> <email> --env app-dev --yes` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Invite someone to an org (prints the link; emails it when the env can) | configuration | local · app-dev · prod | portalai | `portalai member invite <org-id> <email> --role member --env app-dev --yes` | yes | [#1184](https://github.com/EnterpriseBT/portal-ai/issues/1184) | covered |
| List / inspect users | maintenance | local · app-dev | portalai | `portalai user list --env app-dev --json` | yes | [#227](https://github.com/EnterpriseBT/portal-ai/issues/227) | covered |
| Create a demo org with the demo dataset | maintenance | local · app-dev · prod | portalai | `portalai demo create --name <name> --owner-email <email> --env app-dev --yes` | yes | [#1035](https://github.com/EnterpriseBT/portal-ai/issues/1035) | covered (prod with `--confirm-prod`) |
| Delete a demo org | maintenance | local · app-dev · prod | portalai | `portalai demo delete <id> --env app-dev --yes` | yes | [#1035](https://github.com/EnterpriseBT/portal-ai/issues/1035) | covered (marked demo orgs only; prod with `--confirm-prod`) |
| Create the standing `demo` custom tier | configuration | local · app-dev · prod | portalops | `portalops tier create --env app-dev --slug demo --display-name "Demo" --visible-to-org <id> --yes` | yes | [#511](https://github.com/EnterpriseBT/portal-ai/issues/511) | covered (local via `local provision`; app-dev/prod one-time) |

## Common workflows

Cross-surface recipes for tasks that span more than one CLI — the one piece of substance this charter owns, since no single per-surface guide can. Each step names its owning CLI + canonical command; the step's detail lives in that surface's guide.

### Add a subscription tier

1. **Stripe** — create the price + a unique lookup key (no amounts in code; the lookup key is the app's handle):
   `stripe prices create --product <prod-id> --currency usd --unit-amount <cents> --lookup-key <tier-lookup-key>`
2. **core** — add the tier entry to `packages/core/src/registries/tier-catalog.ts` referencing that `<tier-lookup-key>` (+ its toolpack entitlements). Commit through the normal PR flow.
3. **portalops** — converge the DB to the catalog (resolves the lookup key → the env's price id):
   `portalops tier apply --env app-dev --yes`

### Update a tier's price

1. **Stripe** — create the new price and **transfer the existing lookup key** to it (prices are immutable; the lookup key is what moves):
   `stripe prices create --product <prod-id> --currency usd --unit-amount <new-cents> --lookup-key <tier-lookup-key> --transfer-lookup-key`
2. **portalops** — re-converge so the DB resolves the lookup key to the new price id:
   `portalops tier apply --env app-dev --yes`

_(No `TIER_CATALOG` change — the catalog references the lookup key, not the price id.)_

### Provision a new app secret to app-dev

1. **portalops** — set the value in the env's Secrets Manager (exactly what `portalops vars` is for):
   `portalops vars set <KEY> <value> --env app-dev --yes`
2. **deploy-infra (one-time)** — add a `ValueFrom` mapping for `<KEY>` to `infra/cloudformation/backend.yml` so the ECS task receives it, then redeploy. This half is **not** a `portalops` op — it is CI/IaC (the ownership line: `portalops` owns the config *value*, deploy/IaC owns wiring it into the task). See finding (a).

## Overlap decisions

**Rule (compose-test):** native-over-vendor glue is allowed **only** when the native command *composes* vendor primitives into a Portal-domain operation. A thin passthrough of a vendor CLI (e.g. a hypothetical `portalops aws-logs` that just shells out to `aws logs`) is **rejected** — use the vendor CLI directly, per its guide.

**Recorded precedent** — the three shipped native-over-vendor cases all pass the test and stand as the pattern:

| Native op | Vendor primitive(s) | What it composes into (Portal domain) |
|---|---|---|
| `portalops vars *` | Secrets Manager + SSM read/write | a curated env-config catalog with masking + validate-then-write |
| `portalops db tunnel` / `db psql` | `aws ssm start-session` + bastion | a `resolveEnvConnection`-backed DB session (connection-string rewrite, lifecycle) |
| `portalops tier apply` | Stripe `prices.list` (read) | tier-catalog → DB convergence in one transaction (lookup-key resolution) |

**Standing rule:** any *new* native-over-vendor command a guide proposes must clear the compose-test **in this document** (add a row above with its Portal-domain justification) or it is rejected and becomes a vendor-CLI runbook entry instead. No wrapping for convenience.

## Gap list & findings

**Non-operable operations** (from the tables above):

| Operation | Surface | Why not operable | Disposition |
|---|---|---|---|
| Inject a new secret into the running API task | AWS | No single `aws` CLI command wires a secret into the ECS task definition — it needs a `ValueFrom` mapping in `backend.yml` (CloudFormation/CI). The config *value* is settable via `portalops vars set` (operable); only the deploy-side wiring is missing. | **deploy-infra** — see finding (a) |

**Findings:**

- **(a) `stripe-secret-key` deploy wiring — resolved.** The key was in the `portalops vars` catalog but not wired into the task. `backend.yml` now carries the `STRIPE_SECRET_KEY` (and `STRIPE_WEBHOOK_SECRET`) `ValueFrom`, and both deploy workflows pass `SecretArnStripeSecretKey`, so the live app resolves it. The general operation it illustrated — injecting a *new* secret into the running task — is still a deploy-side wiring step rather than a CLI command ([#225](https://github.com/EnterpriseBT/portal-ai/issues/225)). Illustrates the ownership line — `portalops` owns the config *value*; deploy/IaC owns wiring it into the task.
- **(b) Audit-log reader — declined (conscious exception).** Every mutating native CLI op appends to `~/.portalai/audit.log` (best-effort, local JSONL), but there is **no query command** to read it. Decision: the log stays **write-only**; a reader is out of scope. AWS-side operation auditing is covered by **CloudTrail** (see the AWS surface / [#224](https://github.com/EnterpriseBT/portal-ai/issues/224)); centralized/server-side audit is a separate concern (#179). **Disposition:** `exception` — not a gap to fill.

No other non-operable operations. Every inventoried operation carries a disposition (100% classified).

## Coverage

Computed from the tables above (51 operations total).

**Maintenance + configuration (the bar's denominator):** `D = 61`, of which `N = 58` are operable → **95.1%** (`58/61`) — clears the **≥ 90%** bar. The three non-operable ops are unchanged (#369's two out-of-band mail steps + the deploy-side secret wiring). The native index now lists 26 operations, all operable: #490's `local provision`, #1035's `demo create`/`demo delete` (which replaced #509's `demo seed`/`demo reset`), #511's `tier create`, and (recounted in #615) `db url`, `db reset-seed`, `db upgrade`, `cache status`, `service scale`, `jobs status`, `jobs redispatch` and `tier update`/`description`.

**Logging (reported separately):** `6 / 6` operable → **100%**.

**Classified:** `67 / 67` operations carry a non-blank disposition → **100% classified**, zero unclassified gaps.

**Parity defects:** none. AWS operations are `app-dev`-only *by nature* (no AWS surface exists for `local`), not parity defects; Auth0 (separate per-env tenants) and native operations are operable across every environment they list.

Per-surface:

| Surface | Ops | Operable | Non-operable | Maint+config operable |
|---|---:|---:|---:|---:|
| AWS | 18 | 15 | 3 | 13 / 16 |
| Auth0 | 14 | 14 | 0 | 12 / 12 |
| Stripe | 9 | 9 | 0 | 7 / 7 |
| Native | 26 | 26 | 0 | 26 / 26 |
| **Total** | **67** | **64** | **3** | **58 / 61 (95.1%)** |

Three operations are non-operable. One — inject a new secret into the running ECS task — is a deploy-side wiring step (the class finding (a) illustrated; the Stripe instance is resolved), not a missing CLI command; its config *value* half is operable via `portalops vars set`. The other two are #369's mailbox provisioning and DKIM retrieval: **out-of-band by nature**, performed in a vendor console, and carried by [`docs/PORTALSAI_MAIL.runbook.md`](PORTALSAI_MAIL.runbook.md) rather than by a command. See [Gap list & findings](#gap-list--findings).
