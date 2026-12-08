# CLI email on AWS envs uses the operator's credentials — Condensed design (#1238)

**Issue:** [EnterpriseBT/portal-ai#1238](https://github.com/EnterpriseBT/portal-ai/issues/1238) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `portalai member invite` and `org create` (#1184) run the app's script on the operator's machine, and on an AWS env the email goes through SES with the operator's AWS session. The script starts with `dotenv -e .env`, and `apps/api/.env` carries the placeholder `AWS_ACCESS_KEY_ID=local` / `AWS_SECRET_ACCESS_KEY=local` from `.env.example`. An operator whose session isn't in env vars (`aws login`, `AWS_PROFILE`, SSO) has none of those set, so dotenv fills them in. The SDK's credential chain reads env vars before profiles, and SES refuses the placeholders, so every send reports `failed`. Packages: `cli-env`, `admin-cli`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Email env for the spawned script | `packages/admin-cli/src/commands/email-env.ts` (`appEmailEnv`) | Hands over `WEB_APP_URL`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `SES_REGION`, `SES_CONFIGURATION_SET`; no credentials |
| Injection over `.env` | `packages/cli-env/src/spawn.ts` (`runApiScript`) | Injected vars are already in the environment, so dotenv leaves them; `DATABASE_URL`, `ENCRYPTION_KEY`, `SYSTEM_ID` work this way |
| AWS reads and their errors | `packages/cli-env/src/aws.ts` | Ambient credentials; credential-shaped failures → `EnvNotAuthorizedError` (exit 4) |

## Decision — resolve the operator's credentials in the CLI and inject them

Options:
- (a) Strip `AWS_*` from the child (set them empty). dotenv then leaves them alone, but an empty `AWS_ACCESS_KEY_ID` is fragile across SDK versions, and nothing guarantees the child finds the session.
- (b) Tell operators to remove the keys from `.env` or export their session. That's a workaround, not a fix: `.env.example` puts them there for local S3.
- (c) **Chosen:** resolve the credentials in the CLI and inject them. The CLI already resolves them for its SSM reads, through the SDK's default chain, so the script uses exactly the identity the CLI authenticated as.

Shape:
- `cli-env` gains `operatorAwsEnv(def)`. It resolves the default chain through an SSM client's own `config.credentials()`, so no new dependency, and returns `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` and `AWS_REGION`. The token is empty for long-lived keys, so a stale token in the shell or `.env` can't pair with them.
- A credential-shaped failure throws `EnvNotAuthorizedError` (exit 4, naming `aws login` / `AWS_PROFILE`); anything else is `EnvInfraError` (exit 7), as for the module's other reads.
- `appEmailEnv(def, { send })` merges them in only when email is on (`email-from` is set) and this run sends. With email off, or with `--no-email`, the script needs no AWS access, so nothing is resolved; `member invite --no-email` still gets `WEB_APP_URL` for the link.
- Session credentials are short-lived. The script finishes in seconds, well within them.

## Plan — 1 slice

**Files**
- Edit: `packages/cli-env/src/aws.ts`: add `operatorAwsEnv`.
- Edit: `packages/cli-env/src/index.ts`: export it.
- Edit: `packages/admin-cli/src/commands/email-env.ts`: merge it when SES is on.
- Edit: `packages/admin-cli/src/__tests__/helpers/cli-env-mock.ts`: add a mock.
- New: `release-notes/unreleased/1238-cli-email-aws-credentials.md` (`kind: none`: an operator CLI, not something users see).

**Tests** (`npm run test:unit` in each package)
- `packages/cli-env/src/__tests__/aws.test.ts`:
  - maps resolved credentials to the four vars, with an empty `AWS_SESSION_TOKEN` when the session has none;
  - a credential-shaped provider error → `EnvNotAuthorizedError`, any other → `EnvInfraError`;
  - a local env → `EnvNotConfiguredError`.
- `packages/admin-cli/src/__tests__/commands.test.ts`:
  - `member invite` and `org create` with SES on hand the script the operator's `AWS_*` vars;
  - with email off (no `email-from`), and with `--no-email`, no credentials are resolved;
  - a credential failure exits 4 before anything spawns.

## Smoke (manual, against app-dev)

1. With the standard `apps/api/.env` (placeholder `AWS_*` keys) and a session that isn't exported (`aws login`, no `eval … export-credentials`), rebuild the CLIs (`npm run build --workspace @portalai/cli-env --workspace @portalai/admin-cli`).
2. `npx portalai member invite 8953e71e-6dc6-47a2-a08a-17f75a464e83 success+smoke-1238@simulator.amazonses.com --role member --env app-dev --yes --json` gives `emailDelivery.status` `sent`; the QA org's Members tab shows **Emailed**.
3. `AWS_PROFILE=does-not-exist npx portalai member invite … --env app-dev --yes` exits 4 naming the AWS sign-in, and creates no invitation.
4. `npx portalai member invite <org> smoke-1238-noemail@example.com --role member --no-email --env app-dev --yes --json` still prints the link with status `not_requested`.
5. Revoke the smoke invitations from the QA org's Members tab.

## Out of scope

- The ECS one-off path (`runApiTask`): it runs in the env's task with the task role and never reads `.env`.
- Removing the placeholder keys from `.env.example`: local S3 relies on them.
