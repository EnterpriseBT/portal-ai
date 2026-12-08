# Sign-up alert email to sales — Condensed design (#1230)

**Issue:** [EnterpriseBT/portal-ai#1230](https://github.com/EnterpriseBT/portal-ai/issues/1230) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Sales wants to reach every new self-serve customer while volume is low, and today a sign-up is visible only in the database. When a first sign-in provisions a brand-new organization, the API emails an operator-set inbox with the owner, the org, the time and the tier. It reuses #1184's mailer, so it needs no new provider or egress host. Packages: `apps/api` (plus its config in infra, Helm and the devops-cli catalog).

## Current shape

| Piece | Location | Note |
|---|---|---|
| First-login provisioning | `apps/api/src/services/application.service.ts` (`ensureProvisioned`, ~l.392) | Under `withProvisioningLock`. The fresh-provision branch commits `provisionOrganizationInTx`, then records audit post-commit, fail-open (`void AuditService.record`) |
| Paths that must stay silent | same file: `joinPendingInvites`, `join_single_org` member join, `provisionOrganizationFor` / `createDemoOrganization` / `seedOrganization` (CLI) | None of them reach the fresh-provision branch |
| Mailer | `apps/api/src/services/mailer.service.ts` | `isEnabled()`, `send()` never throws, 10 s timeout, logs kind / provider / outcome only |
| Templates | `apps/api/src/emails/*.email.ts` | `renderEmailLayout`, `escapeHtml`, `headerSafe` / `headerName` |
| Email config | `apps/api/src/config/email.config.ts` | `resolveEmailConfig` collects every problem and refuses boot |
| Task env from SSM | `infra/cloudformation/backend.yml` (`Secrets` `ValueFrom` ssm) | A missing parameter stops the task starting; `SSO_ENTERPRISE_CONNECTIONS` stores `none` for off |

## Decisions

1. **Variable `SIGNUP_ALERT_EMAIL`, one address.**
   - Unset, empty or `none` means off. A group inbox serves several people, and one recipient keeps `OutboundEmail.to` as it is.
   - Validated at boot through `resolveEmailConfig`: a valid address of at most 254 characters with no CR/LF; anything else refuses boot naming the variable.
   - Set while email is off: ignored, with one boot log line. Sign-up behaves exactly as today.
2. **SaaS wiring.** SSM `/portalai/<env>/signup-alert-email`, read into the task as an ECS secret (`ValueFrom`), like `SSO_ENTERPRISE_CONNECTIONS`.
   - Every env must store the key; `none` = off.
   - `admin@portalsai.io` on app-dev and prod, set with `portalops vars set` **before** the deploy that adds the reference.
   - The task's existing `ssm:GetParameters` grant on `/portalai/<env>/*` covers it.
   - Helm: `email.signupAlertEmail`, default `""`, so a residency install never mails us.
3. **Where it fires.** Only in `ensureProvisioned`'s fresh-provision branch, after the transaction commits, beside the audit writes.
   - Called as `void SignupAlertService.notify({ user, organization })`. Never awaited, so the response doesn't wait on it.
   - It catches everything. A re-sign-in returns earlier (live membership), so it can't fire twice, and the provisioning lock prevents a parallel duplicate.
   - The first user of a `join_single_org` (Helm) install provisions through this branch too; Helm leaves the alert off.
4. **The message**, kind `signup_alert`, from `EMAIL_FROM`:
   - Subject: `New sign-up: <owner name or email>`.
   - Body: owner name, owner email, organization name and id, sign-up time (UTC ISO), and tier name (falling back to the slug).
   - Every user-controlled value is escaped in HTML and flattened in headers, as #1184 does. It has no links and no `sendEmail`-style audit row.
5. **Logs carry no personal data.** `MailerService.send` already logs only kind, provider and outcome. `notify` adds only the org id: `"Sign-up alert sent"` or `"failed"` with the error code. Other errors are caught and logged with the org id and the error name only.

## Plan — 2 slices

**Slice 1 — config + template + service + hook (api)**
- Files:
  - Edit: `config/email.config.ts` (`signupAlertTo`), `environment.ts`, `services/transports/mail-transport.ts` (`EmailKind`), `services/application.service.ts`, `.env.example`.
  - New: `emails/signup-alert.email.ts`, `services/signup-alert.service.ts`.
  - New: `release-notes/unreleased/1230-signup-sales-alert.md` (`kind: none`).
- Tests (`npm run test:unit` / `test:integration` in `apps/api`):
  - `email.config.test.ts`: unset, `none` and a valid address; an invalid or CR/LF value refuses boot; set with email off is ignored.
  - `signup-alert.email.test.ts`: fields, escaping, a long name capped in the subject.
  - `signup-alert.service.test.ts`: sends once; off → no send; a send failure or throw resolves and logs no name or email.
  - Integration (`application.service`): a fresh sign-up calls `notify` once; a re-sign-in, an invitee and `provisionOrganizationFor` / `seedOrganization` / `createDemoOrganization` don't.
  - Parity: `subprocessor-egress-parity.test.ts` classifies `SIGNUP_ALERT_EMAIL`.

**Slice 2 — infra, Helm, catalog, docs**
- Files:
  - `backend.yml` (secret), `catalog.ts` (+ its tests and the deploy-parity test).
  - Helm `values.yaml`, `values.schema.json`, `templates/_env.tpl`, `README.md` (values table, Egress).
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` (personal data to the mail provider), `SUBPROCESSORS` (AWS purpose), `apps/site/src/pages/privacy.astro` if it doesn't already cover contacting new customers, `packages/devops-cli/COMMANDS.md`.

## Smoke (manual, against your dev stack + app-dev)

1. Local: `SIGNUP_ALERT_EMAIL=signup-alerts@example.com` and `EMAIL_PROVIDER=smtp` (Mailpit), restart. Sign in with a new Auth0 user. Mailpit gets one "New sign-up: …" naming the owner, email, org, UTC time and tier `Standard`. — manual (new identity)
2. Sign out and back in as that user: no second email.
3. Accept an invitation as another new user: no alert. `npx portalai org create … --env local --yes`: only the owner's "ready" email, no alert.
4. `SIGNUP_ALERT_EMAIL=none`: a new sign-up sends nothing. `SIGNUP_ALERT_EMAIL=bad@`: the API refuses to boot naming the variable. — backend
5. Stop Mailpit and sign up a new user: sign-in isn't delayed. The log has `"Sign-up alert failed"` with the org id, and `grep` for the user's email in the log finds nothing. — backend
6. app-dev after deploy: `vars describe` shows `signup-alert-email`. A new QA-owned sign-up delivers to admin@portalsai.io. — manual

## Out of scope

- Digests, other events (invite accepted, tier change, deletion), CRM or Slack, and any user-facing setting (per the ticket).
- More than one recipient address: a group inbox covers it.
