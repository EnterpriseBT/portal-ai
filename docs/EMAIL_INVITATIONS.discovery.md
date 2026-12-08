# Email invitees their invitation link — Discovery

**Issue:** [EnterpriseBT/portal-ai#1184](https://github.com/EnterpriseBT/portal-ai/issues/1184)

**Why this exists.** An invitation's accept link is shown once to the inviter, who copies it and delivers it themselves. Inviting a team is a copy, paste and message per person, and a missed message lets the invitation expire unused after 7 days. The platform sends no email at all: no provider, no SMTP settings, no templates (`infra/cloudformation/dns-email.yml:105` says so in a comment).

This is the ticket that gives Portals an email capability (SES on SaaS, an operator's SMTP relay or nothing on residency installs) and uses it for two messages: the invitation and the operator's "your organization is ready" note. #1230 (the sign-up alert to sales) is its next consumer.

## The current shape

### Invitations

| Piece | Location | Note |
|---|---|---|
| Table | `apps/api/src/db/schema/invitations.table.ts:20-50` | `tokenHash` only (sha256, never the plaintext), `status` pending/accepted/revoked/expired, one live pending invite per (org, email). No delivery columns. |
| Link | `apps/api/src/utils/invite-link.util.ts:71-85` | `inviteLinkBase()` 503s `INVITATION_LINK_UNCONFIGURED` on a loopback/non-public `WEB_APP_URL` in production; `buildInviteUrl` → `/invitations/accept?token=…`. |
| `SeatService.invite` | `apps/api/src/services/seat.service.ts:78-159` | `member.invite` check, duplicate and `SEAT_LIMIT_EXCEEDED` under `withSeatLock` (advisory lock, 10 s budget, `sync-lock.service.ts:412-419`), token minted at `:130`, audit `member.invite` fire-and-forget, returns the one-time `inviteUrl`. |
| `SeatService.resend` | `seat.service.ts:385-411` | Rotates `tokenHash` + `expiresAt` (no lock), audits, returns the new `inviteUrl`. |
| Routes | `apps/api/src/routes/organization.router.ts:644,695,742,792,888` | create / list / revoke / resend / accept; permission checked in the service. |
| Contract | `packages/core/src/contracts/invitation.contract.ts:20-59` | `InviteCreateRequestSchema` is `.strict()` `{email, role}`; response has an optional `inviteUrl`. |

The plaintext token exists only inside `invite` and `resend`, so a send has to happen there or be handed the URL from there.

### Web

`InviteMemberDialog.component.tsx` (form `{email, role}`; its doc comment says "no email is sent", `:47-48`), `MembersTab.component.tsx` (holds `lastInviteUrl`, shows it through `InviteLinkFieldUI`, `:124-126,199,272-296`), `PendingInvitationList.component.tsx` (expiry column `:52`, Resend `:77-83`, Revoke `:89-96`). SDK: `api/invitations.api.ts`; keys `["invitations", …]` (`api/keys.ts:61-63`). The agent's invitation block offers "Get invite link", which calls resend (`InvitationBlock.component.tsx:102-123`).

### Agent

The create tool is **`member_invite`** (`apps/api/src/tools/rbac/invitation.tool.ts:44-70`), not `invitation_create` as the issue says. It returns a `.strict()` link-free block (`packages/core/src/contracts/invitation-block.contract.ts:17-43`). Its mirror is `builtin-toolpacks.ts:1939-2001`. `system.prompt.ts:766-775` tells the agent "No email is sent … you can't", and the #1102 claim guards at `:1743,1772` forbid "the invitation has been sent".

### Configuration, egress and inbound

- **Boot guard:** `assertDeployModeConsistency()` (`apps/api/src/config/deploy-mode.ts:80-112`, called at `index.ts:62-90`) collects `problems[]` over an injectable `DeployModeEnv` and refuses to boot. That's the place for an email check.
- **Optional vendors are off when their key is unset** (`TAVILY_API_KEY`, `GEOCODING_API_KEY`, `environment.ts:96-97`).
- **Egress parity:** `subprocessor-egress-parity.test.ts:32-100` makes every `process.env.X` classify as `EGRESS` → a `SubprocessorId` (SES → `"aws"`) or `INTERNAL` with a reason (an SMTP relay is the operator's own host, like `CUSTOMER_IDP`). AWS's purpose text in `subprocessors.util.ts:51-57` doesn't mention email.
- **Network:** the SaaS API security group and the Helm NetworkPolicy allow only TCP 443/80 plus DB/Redis (`DEPLOYMENT_SECURITY_REVIEW.md:140`, Helm README `:334-339`). SES's HTTPS API fits; an SMTP relay on 587/465 needs `extraEgress`.
- **AWS:** SDK clients use the default credential chain (`s3.service.ts:35,46`). The task policy is in `backend.yml:424-466`; mail DNS (Google SPF `~all`, DMARC) in `dns-email.yml:108-127`.
- **SNS inbound precedent:** `POST /api/webhooks/aws-marketplace` (`webhook.router.ts:209-280`): `express.text`, 404 when unconfigured, `validateSnsSignature` via `sns-validator` (already a dependency), SubscriptionConfirmation handling. Route map: `route-authorization.map.ts:912-923`.

### Rate limits, jobs, logs

- **Rate counters:** `incrementFixedWindow` (`utils/rate-limit.util.ts:81-91`) is Redis-backed and its callers fail open. Per-org limiting was deferred in the authed limiter (`authenticated-rate-limit.middleware.ts:17-18`).
- **Jobs:** BullMQ `async-jobs` rows are visible to every member in Jobs (`JobPayloadRedactionService` only redacts for non-creators), so a token can't ride in a job.
- **Logs:** `BASE_REDACT_PATHS` (`logger.util.ts:104-128`) covers `*.token` but not `*.inviteUrl`. `redact-url.util.ts:21-25` only protects request URLs.

### Operator CLI

- **`org create`** (`admin-cli/src/commands/provision.ts:43-62`) runs `db:create-org` through `runApiScript`, a spawn on the **operator's machine** that only gets `DATABASE_URL`, `ENCRYPTION_KEY` and `SYSTEM_ID` (`cli-env/src/spawn.ts:68-117`).
- **`runApiTask`** (`cli-env/src/ecs-task.ts:183+`) runs in the env's API task with its role and config. It is the precedent from `org delete` (#1088).
- **`member add`** (`commands/member.ts:13-27`) writes the DB directly with no seat check, so `member invite` can't copy it.

### Help, legal

- **Glossary "Invitation"** (`glossary.util.ts:542-549`) and the **FAQ** (`faq.util.ts:302-314`) both say to copy and send the link yourself.
- **Troubleshooting** has no invitation entries.
- **The privacy page** (`apps/site/src/pages/privacy.astro:38`) covers only the user's own email, nothing about invitees or bounce data.

## The design space

### Decision 1 — Provider shape

**A. One `Mailer` interface, provider chosen by `EMAIL_PROVIDER` = `ses` | `smtp` | `off`.** `ses` uses the SES v2 API over HTTPS with the default credential chain. `smtp` uses nodemailer to the operator's relay. `off`, the default when unset, sends nothing. Tests inject an in-memory fake.
**B. SMTP everywhere**, with SES's SMTP interface on SaaS: one driver, but it needs IAM-derived SMTP credentials as a secret and port 587 opened in the SaaS security group, and it loses the SES message id for bounce correlation.
**C. A third-party ESP** (Postmark, SendGrid): a new subprocessor and DPA for a capability AWS already covers.

| | A | B | C |
|---|---|---|---|
| New subprocessor | none (AWS) | none | yes |
| SaaS egress change | none (443) | open 587 | none |
| Bounce correlation | message id | weak | yes |
| Residency without SMTP | `off` or own SES | relay only | vendor lock |

**Lean: A.** It keeps SaaS on 443 and on an existing subprocessor, and `ses` stays available to a residency operator on their own AWS account.

### Decision 2 — When the send happens

**A. Synchronously, after the seat lock is released,** with a bounded timeout. The result is recorded and returned with the invitation. **B. A BullMQ job** retries, but carries the plaintext token through Redis and job rows that members can see. **C. Fire-and-forget after the response** means the inviter never learns of a failure.

**Lean: A.** The response already carries the one-time link, so a failed send hands the inviter the fallback immediately, and Resend is the retry. No token is stored anywhere new.

### Decision 3 — Delivery record and status

**A. Columns on `invitations`** (last status, message id): small, but Resend overwrites the history the rate limit and bounce correlation need. **B. A new `invitation_emails` table**, one row per send: invitation id, org id, provider message id, status (`sent`/`failed`/`bounced`/`complained`), error code, timestamps. The pending list shows the latest row's status.

**Lean: B.** One row per send gives bounce correlation by message id, a durable, DB-derived per-org rate count, and an audit trail. It needs no Redis.

### Decision 4 — Bounces

**SES:** a configuration set publishes Bounce and Complaint events to an SNS topic, delivered to a new `POST /api/webhooks/ses` that copies the marketplace route (signature check, TopicArn allowlist, 404 when unconfigured). It marks the matching send row. **SMTP:** a relay's acceptance is all we see, since bounces return as DSNs to the relay's mailbox, so the statuses there are `sent` and `failed` only.

**Lean:** as above. The UI simply never shows `bounced` on an SMTP install.

### Decision 5 — Per-org rate limit

**A. Redis fixed window,** fail-open like every other caller. **B. A DB count** of `invitation_emails` rows for the org in a rolling 24 h, checked under the existing per-org seat lock, so it's atomic across API instances. It fails closed by construction: no DB means no invitation either.

**Lean: B**, with an install-level `INVITATION_EMAIL_DAILY_LIMIT` (default 100). Over the limit, the invitation is still created and the response reports the send as `rate_limited`. Not a tier axis: invites are core loop, not a paid capability.

### Decision 6 — API contract and how the web learns email is on

`InviteCreateRequestSchema` and the resend body take a required **`sendEmail: boolean`**: the handler takes the value from the payload instead of assuming one. `sendEmail: true` on an install with email off is refused (`EMAIL_NOT_CONFIGURED`), never silently dropped. Responses gain `emailDelivery: { status: "sent" | "failed" | "rate_limited" | "not_requested", … }` and keep the one-time `inviteUrl`. Capability reaches the web through **`GET /invitations` → `{ invitations, emailEnabled }`**, which Members already fetches. That avoids a runtime-config key the web container could drift on.

**Lean:** as stated. The alternative, a web `config.js` key, splits the source of truth between two containers.

### Decision 7 — Agent tool opt-out

**A. No new input:** `member_invite` emails whenever the install can, and the block reports `emailDelivery`. **B. A `send_email` boolean** for "invite them but don't email".

**Lean: A.** "Don't email" is rare. The block's "Get invite link" still gives a link, which needs `sendEmail: false` on its resend so it doesn't email. One less input also keeps the prompt prefix #1232 is shrinking from growing.

### Decision 8 — CLI execution and the printed link

`portalai member invite` **prints the link exactly as the UI shows it** (decided in review): with email off on the env, or the operator opting out, the printed link is how the invitation gets delivered. **Emailing is optional** (`--no-email`), just as the UI's checkbox is. The link goes to stdout (in `--json`, an `inviteUrl` field) and never to the audit line or any log.

That rules out the #1088 route. An ECS one-off's output comes back **through CloudWatch** (`cli-env/src/ecs-task.ts:104-111`), so a link printed in the env's API task would be written to the env's log group.

**A. A local spawn (`runApiScript`) on every env.** `SeatService.invite` runs on the operator's machine against the env's DB (it needs only Postgres, since the seat lock is an advisory lock). The link prints to the operator's own terminal. The email goes out through SES on the operator's AWS session, using the env's email config (`EMAIL_FROM`, configuration set), which the CLI reads from SSM and passes to the script the way `demo create` passes its toolpack config. Operator write roles gain `ses:SendEmail` on the sending identity.
**B. ECS one-off with the output encrypted:** the CLI makes a one-time keypair and passes the public key, and the task logs the link as ciphertext. Uses the task role, but adds crypto plumbing to `runApiTask`, and the token still lands in CloudWatch, encrypted.
**C. An app-API call** with the device-flow token: the CLI's session is attribution-only today (`admin-cli/src/session.ts`), and operators aren't members of the orgs they act on.

| | A | B | C |
|---|---|---|---|
| Token leaves the operator's machine | never | as ciphertext in CloudWatch | never |
| New plumbing | SSM email config + an IAM grant | keypair + decrypt in `cli-env` | an operator API surface |
| Same rules as the app | `SeatService` | `SeatService` | yes |

**Lean: A**, for `member invite` and for the org-ready mail in `org create`, which already spawns locally (`db:create-org`). The org-ready mail carries a sign-in link (`WEB_APP_URL`), no token. With email off on the env, `member invite` still creates the invitation, prints the link and reports `emailed: false`; `--no-email` does the same with email on.

## Tradeoff comparison

| | D1 Mailer A | D2 sync | D3 send table | D4 SNS | D5 DB count | D6 `sendEmail` | D7 no input | D8 by env shape |
|---|---|---|---|---|---|---|---|---|
| New infra | SES identity + config set | — | migration | SNS topic + sub | — | — | — | SSM email config + operator `ses:SendEmail` |
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. Add a `Mailer` with `ses` / `smtp` / `off` drivers selected by `EMAIL_PROVIDER`, plus `EMAIL_FROM` and the SMTP host/port/user/password/TLS settings. Unset means `off`.
2. Extend `assertDeployModeConsistency` to refuse boot on an incomplete provider config. `smtp` also runs a connect-and-auth check, so bad credentials fail at boot, not at send time.
3. Send synchronously from `SeatService.invite`/`resend` after the seat lock, with a 10 s timeout. Record each send in a new `invitation_emails` table and return `emailDelivery` alongside the one-time `inviteUrl`.
4. Require `sendEmail: boolean` on create and resend. Refuse `sendEmail: true` with `EMAIL_NOT_CONFIGURED` when email is off. Add `emailEnabled` to the list response.
5. Enforce a per-org rolling-24 h limit (`INVITATION_EMAIL_DAILY_LIMIT`, default 100) counted from `invitation_emails` under the seat lock. Over the limit, the invitation is created and the send reported `rate_limited`.
6. SES Bounce/Complaint events go through SNS to `POST /api/webhooks/ses` (signature + TopicArn checks), which marks the send row. SMTP installs show `sent`/`failed` only.
7. Templates are in-repo TS functions producing text and HTML. Inviter-controlled values are HTML-escaped and CR/LF-stripped in the subject. There is no free text.
8. Add `*.inviteUrl` to `BASE_REDACT_PATHS`, and sanitize provider errors before logging or storing their codes.
9. Web: an "Email the invitation" checkbox (ticked), not rendered when `emailEnabled` is false, with a line saying the link must be shared by hand. Resend follows the same choice. A delivery-status column goes in `PendingInvitationList`.
10. `member_invite` emails without a new input and its block reports delivery. Update the tool description, its mirror and `system.prompt.ts` together.
11. Add `portalai member invite <orgId> <email> --role <role> [--no-email]`, which prints the link (stdout / `--json` `inviteUrl`, never the audit line) and emails it unless `--no-email` or the env has email off. Also add the `org create` org-ready email. Both run as a local spawn (`runApiScript`) on every env, sending through SES on the operator's AWS session with the env's email config read from SSM.
12. Infra: an SES domain identity on a dedicated sending subdomain, DKIM CNAMEs, SPF `include:amazonses.com` and a configuration set → SNS topic in CloudFormation. `ses:SendEmail` goes on the task role and on the operator write roles, and the env's email config is put in SSM. Local dev uses the `smtp` driver against a Mailpit container in `docker-compose.yml`.

## Open questions

Decided in review (2026-12-07):

- **Sending domain:** a dedicated subdomain (e.g. `mail.portalsai.io`) with its own SPF/DKIM and DMARC alignment, so invitation reputation can't hurt staff mail on the Google Workspace domain.
- **SES sandbox:** request production access for prod only. In app-dev, verify the QA and team addresses, and walk the smoke with those.
- **CLI link and opt-out:** `member invite` prints the link as the UI does, and emailing is optional in the UI (the checkbox) and the CLI (`--no-email`). See Decision 8.

Still open:

1. **`smtp` boot check vs. a flaky relay:** a hard connect check can crash-loop pods when the relay is briefly down. Lean: config-shape errors are fatal. The connect/auth check retries 3× with backoff and is then fatal, which is what the acceptance criterion asks.
2. **Which SSM keys hold the env's email config,** and who owns them (`portalops vars`)? Lean: `email-from` and `email-configuration-set` as SSM parameters next to `demo-toolpack-url`, set with `portalops vars`. A missing parameter means email is off for that env's CLI, matching the API's unset-means-off.
3. **Should the inviter still see the link after a successful send?** Lean: yes, collapsed behind "Copy link instead". The response still returns it once, as today.
4. **Do complaints (spam reports) suppress future sends to that address?** Lean: rely on SES's account-level suppression list. A complained or bounced address shows that status. Per-org auto-pause on high bounce rates is out of scope (see below).
5. **`org create --owner-email` on an env with email off:** Lean: create the org, skip the email, and report `emailed: false` in `--json`, not a failure. Provisioning matters more than the note.

## Enterprise-scale considerations

- **Concurrency & correctness:** the rate count and the invitation write share the per-org seat lock, so two API instances can't both pass the limit. The send happens after the lock, so a slow provider never holds it. Lean: as designed. Resend's existing lack of a lock is fine for rotation, but its rate check must take the seat lock too.
- **Accuracy & auditability:** `invitation_emails` is the durable record of what was sent, when and how it ended. Audit metadata on `member.invite` and `member.invite.resend` gains `emailed: true|false`, ids only, never the link.
- **Failure modes:** provider down or timed out means the invitation is created, the send is recorded `failed`, and the link is shown: fail-safe for the inviter, never a lost invitation. The rate limit is DB-backed, so it can't fail open. A bounce webhook outage just leaves statuses at `sent`, since SNS retries delivery.
- **Scale & unbounded growth:** the per-org daily cap bounds sends. One row per send is bounded by that cap. SES's account send-rate quota (default 14/s) is far above it.
- **Multi-tenancy:** SaaS orgs share one SES sending reputation, so one org's bad list can hurt everyone's deliverability. Lean: the per-org cap plus bounce/complaint visibility now; an automatic per-org pause on a high bounce rate is a follow-up once there's volume to measure.
- **Contract stability:** `Mailer.send({ kind, to, subject, text, html })` lets #1230 and later notification emails reuse it without new plumbing. `emailDelivery` is an object, so new statuses don't break clients.
- **Data lifecycle:** send rows live as long as their invitation and are deleted with it, including org deletion. Invitee addresses go to AWS, which is already a subprocessor; the privacy page gains a line saying so.

## What this doesn't decide

- Bulk invite, a custom inviter message, and other notification emails (the issue's out of scope). #1230 builds on the `Mailer`.
- Automatic per-org sending pauses on high bounce or complaint rates: the follow-up named above, once real volume exists.
- Branded HTML design beyond a simple, accessible layout in the brand fonts and colours.
- Retry queues for failed sends: Resend is the retry.

**Conflict note:** slice 10 edits `system.prompt.ts` and `builtin-toolpacks.ts`, which #1232 is restructuring on `epic/ai-model-control`. Keep it the last slice and a small textual change. Whichever lands on `main` second resolves the conflict.

## Next step

`docs/EMAIL_INVITATIONS.spec.md` fixes the contract: env vars, the `invitation_emails` schema, `sendEmail` / `emailDelivery` / `emailEnabled`, the webhook, the CLI commands and the error codes. `docs/EMAIL_INVITATIONS.plan.md` then slices it roughly as: Mailer + boot guard + egress classification; the send table + `SeatService` send + rate limit; the API contract + web dialog/status column; the SES webhook + infra; the CLI commands; docs/help/privacy; and last, the agent tool + prompt.
