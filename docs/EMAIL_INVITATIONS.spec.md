# Email invitees their invitation link — Spec

Pins the contract for #1184: the email capability (`ses` / `smtp` / `off`), the invitation and organization-ready emails, the send record and its per-org limit, SES bounce intake, the `sendEmail` / `emailDelivery` / `emailEnabled` wire fields, the web dialog and status column, the `member_invite` tool, and `portalai member invite`. Decisions come from [`EMAIL_INVITATIONS.discovery.md`](EMAIL_INVITATIONS.discovery.md); issue [#1184](https://github.com/EnterpriseBT/portal-ai/issues/1184).

## Key decisions (flag for review)

1. **One `Mailer`, provider by `EMAIL_PROVIDER`.** `ses` (SES v2 API over HTTPS, default credential chain), `smtp` (nodemailer to the operator's relay), `off` (the default when unset). Residency may use any of the three.
2. **Send is synchronous, after the seat lock**, with a 10 s timeout. The invitation is created whatever the send's outcome, and the one-time `inviteUrl` is always returned, so a failed send falls back to the link at once. No queue: Resend is the retry.
3. **Emailing is the caller's explicit choice.** `sendEmail: boolean` is required on create and on resend. The UI's checkbox (ticked by default) and the CLI's `--no-email` set it. `sendEmail: true` on an install with email off is a `409 EMAIL_NOT_CONFIGURED`, never a silent drop.
4. **Every send is a row** in `invitation_emails`. It carries delivery status (`sent` / `failed` / `bounced` / `complained`), bounce correlation by provider message id, and the rate count.
5. **Per-org limit, DB-counted and fail-closed:** rows for the org in the last rolling 24 h, checked under `SyncLockService.withSeatLock`. Over `INVITATION_EMAIL_DAILY_LIMIT` (default 100) the invitation is still created or rotated and `emailDelivery.status` is `rate_limited`.
6. **Bounces come from SES only,** through a configuration set → SNS → `POST /api/webhooks/ses`. SMTP installs show `sent` / `failed` only.
7. **`member_invite` takes no new input.** It sends whenever the install can and reports `emailDelivery` in its block. The block's "Get invite link" resends with `sendEmail: false`.
8. **The CLI prints the link** (stdout; `inviteUrl` in `--json`) and runs as a **local spawn on every env**. An ECS one-off returns its output through CloudWatch, which would log the token. It sends through SES on the operator's AWS session, with the env's email config read from SSM.
9. **The token and link never reach a log, an audit line, a job or a stored error.** `*.inviteUrl` joins the logger's redact paths, and provider errors are reduced to a fixed `errorCode` before they're logged or stored.
10. **SMTP boot check:** config-shape problems are fatal at once. A connect/auth `verify()` retries 3× (1 s, 2 s, 4 s) and is then fatal.
11. **Sending domain:** a dedicated subdomain (`mail.portalsai.io`) with its own SPF/DKIM, aligned to DMARC. SES production access is requested for prod only. app-dev verifies the QA and team addresses.
12. **Org-ready email:** `org create --owner-email` sends it unless email is off or `--no-email` is given. It carries a sign-in link, no token, and its outcome is `emailed: true|false` in the output, never a failure.
13. Discovery's remaining open questions take their leans: SSM keys `email-from`, `email-configuration-set`, `web-app-url`; the link stays available after a successful send ("Copy link instead"); complaints and bounces rely on SES's account-level suppression list.

## Scope

### In scope

The `Mailer` and its boot guard; two templates (invitation, organization ready); `invitation_emails` with model, migration and repository; `SeatService` sends and the limit; the API fields; the SES webhook; the web dialog, status column and block; the `member_invite` tool, its mirror and the prompt; `portalai member invite` and `org create` mail; CloudFormation (SES identity, DKIM, SPF, configuration set, SNS, IAM); Helm values; local Mailpit; and every doc surface the issue lists.

### Out of scope

Bulk invite. A custom inviter message. Other notification emails (#1230 reuses the `Mailer`). Per-org automatic sending pauses on bounce rate. A retry queue. SMTP bounce intake (DSN parsing).

## Surface

### Configuration — `apps/api/src/environment.ts`

| Var | Type / default | Notes |
|---|---|---|
| `EMAIL_PROVIDER` | `"ses" \| "smtp" \| "off"`, unset → `off` | Any other value is a boot error. |
| `EMAIL_FROM` | address, required unless `off` | e.g. `invitations@mail.portalsai.io`. |
| `EMAIL_FROM_NAME` | string, default `Portals AI` | Display name; CR/LF refused at boot. |
| `SES_REGION` | default `AWS_REGION` | |
| `SES_CONFIGURATION_SET` | optional | Required for bounce events; without it, statuses stop at `sent`/`failed`. |
| `SES_EVENTS_TOPIC_ARN` | optional | The only TopicArn the webhook accepts; unset → the webhook answers 404. |
| `SMTP_HOST`, `SMTP_PORT` | required for `smtp`; port 1–65535 | |
| `SMTP_SECURITY` | `"tls" \| "starttls"`, default `starttls` | No plaintext mode. |
| `SMTP_USER`, `SMTP_PASSWORD` | both or neither | `SMTP_PASSWORD` is a secret (Helm `secrets`). |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | boolean, default `true` | |
| `INVITATION_EMAIL_DAILY_LIMIT` | integer ≥ 1, default 100 | Per org, rolling 24 h. |

Egress parity: `SES_*` → `EGRESS` `"aws"`; `SMTP_*` → `INTERNAL` ("the operator's own relay", like `CUSTOMER_IDP`); `EMAIL_*` and `INVITATION_EMAIL_DAILY_LIMIT` → `INTERNAL` (config, not a host).

### Mailer — `apps/api/src/services/mailer.service.ts` (new)

```ts
export type EmailKind = "invitation" | "organization_ready";
export interface OutboundEmail { kind: EmailKind; to: string; subject: string; text: string; html: string }
export type SendOutcome =
  | { status: "sent"; provider: "ses" | "smtp"; messageId: string | null }
  | { status: "failed"; provider: "ses" | "smtp"; errorCode: EmailErrorCode };
export type EmailErrorCode = "timeout" | "rejected" | "auth" | "connection" | "throttled" | "unknown";

export interface MailTransport { readonly provider: "ses" | "smtp"; send(msg: OutboundEmail, signal: AbortSignal): Promise<{ messageId: string | null }>; verify?(): Promise<void> }

export class MailerService {
  static isEnabled(): boolean;
  static send(msg: OutboundEmail): Promise<SendOutcome>;   // never throws; 10 s AbortSignal
  static setTransportForTests(t: MailTransport | null): void;
}
```

Transports: `transports/ses.transport.ts` (`@aws-sdk/client-sesv2` `SendEmailCommand`, `ConfigurationSetName` when set) and `transports/smtp.transport.ts` (nodemailer). `send` maps provider errors to `EmailErrorCode` and logs `{ kind, provider, errorCode }` only: never the recipient's link, the body or the provider's message text. `send` on `off` throws `Error("mailer disabled")`, a programming error, since callers check `isEnabled()` first.

### Boot guard — `apps/api/src/config/email.config.ts` (new)

`assertEmailConfig(env = environment): Promise<void>` throws `EmailConfigError` listing every problem (the same `problems[]` shape as `assertDeployModeConsistency`). It runs from `index.ts` `start()` right after the deploy-mode guard, and exits with `ApiCode.EMAIL_CONFIG_INVALID`. For `smtp`, after the shape checks pass, it calls `transport.verify()` up to 3 times with 1 s / 2 s / 4 s backoff, then fails naming host:port and the `EmailErrorCode`, never the password. `off` with other `EMAIL_*`/`SMTP_*`/`SES_*` vars set logs a warning, not an error.

### Templates — `apps/api/src/emails/` (new)

- `invitation.email.ts`: `renderInvitationEmail({ organizationName, inviterName, role, expiresAt, inviteUrl }): OutboundEmail`. The subject is `<inviter> invited you to <org> on Portals AI`. The body names the org, inviter, role and the expiry date (UTC, `d MMMM yyyy`) and carries the accept link and a plain-text copy of it.
- `organization-ready.email.ts`: `renderOrganizationReadyEmail({ organizationName, signInUrl })`.
- `escape.util.ts`: `escapeHtml` for every interpolated value in HTML, and `headerSafe` (strips CR/LF and control characters, caps at 200 chars) for every subject value.
- The layout is a single-column HTML table, under 20 KB, readable as text, with no remote images.

### Table — `apps/api/src/db/schema/invitation-emails.table.ts` (new) + `packages/core/src/models/invitation-email.model.ts` (new)

| Column | Type | Notes |
|---|---|---|
| `...baseColumns` | | `created` is the send time. |
| `organization_id` | text, FK organizations, not null | |
| `invitation_id` | text, FK invitations, not null | |
| `provider` | text enum `ses \| smtp` | |
| `status` | text enum `INVITATION_EMAIL_STATUSES = ["sent","failed","bounced","complained"]` | |
| `provider_message_id` | text, nullable | |
| `error_code` | text enum `EmailErrorCode`, nullable | Never free text. |
| `status_at` | bigint, not null | The last status change. |

Indexes: `(organization_id, created, id) WHERE deleted IS NULL` (rate count and history); `(invitation_id, created) WHERE deleted IS NULL` (latest per invitation); unique `provider_message_id WHERE provider_message_id IS NOT NULL AND deleted IS NULL`. Repository `invitation-emails.repository.ts`: `countSince(orgId, sinceMs)`, `oldestSince(orgId, sinceMs)`, `latestByInvitationIds(ids)`, `markByMessageId(messageId, status, at)` (only upgrades `sent` → `bounced`/`complained`; an unknown id is a no-op). The audit action list gains nothing: send outcomes live here, and the existing actions' metadata gains `emailed`.

### Contracts — `packages/core/src/contracts/invitation.contract.ts`

```ts
InviteCreateRequestSchema = z.object({ email, role, sendEmail: z.boolean() }).strict();
InviteResendRequestSchema = z.object({ sendEmail: z.boolean() }).strict();               // new; resend had no body
EmailDeliverySchema = z.object({
  status: z.enum(["sent", "failed", "rate_limited", "not_requested"]),
  retryAfterSeconds: z.number().int().positive().optional(),                             // rate_limited only
});
InvitationResponseSchema = InvitationSchema.omit({ tokenHash: true }).extend({
  inviteUrl: z.string().optional(),
  emailDelivery: EmailDeliverySchema.optional(),                                          // create/resend only
  emailStatus: z.enum(INVITATION_EMAIL_STATUSES).nullable(),                              // latest send, null = never emailed
});
InvitationListResponseSchema = z.object({ invitations: z.array(InvitationResponseSchema), emailEnabled: z.boolean() });
```

`InvitationBlockContent` (`invitation-block.contract.ts`) gains `emailDelivery: EmailDeliverySchema.optional()`; it stays `.strict()` and link-free.

### SeatService — `apps/api/src/services/seat.service.ts`

- `invite(caller, req: InviteCreateRequest, auditCtx)`:
  - **Before the lock:** `sendEmail && !MailerService.isEnabled()` → `409 EMAIL_NOT_CONFIGURED`.
  - **Inside `withSeatLock`, after the row is created:** when `sendEmail`, count the org's rows since `now − 24h`. At or over the limit, the decision is `rate_limited`, with `retryAfterSeconds` from `oldestSince` + 24 h − now. Otherwise the send is *admitted*: a `sent` placeholder row is inserted in the lock, so concurrent invites count it.
  - **After the lock:** render and `MailerService.send`, then update the placeholder with the outcome (`messageId`, or `failed` + `errorCode`).
  - **Returns** `toResponse(created, inviteUrl, emailDelivery)`. The audit metadata becomes `{ role, emailed: boolean }`.
- `resend(caller, invitationId, req: InviteResendRequest, auditCtx)`: the same checks. The rotation and the rate check run under `withSeatLock` (resend had no lock), and the send follows the lock.
- `listInvitations` batch-loads `emailStatus` through `latestByInvitationIds`, and the route adds `emailEnabled: MailerService.isEnabled()`.
- The inviter's display name is the user's name, else their email. The organization's name is taken as stored, then escaped by the template.

Placeholder rows that never resolve (the process dies mid-send) stay `sent`. The status may read optimistic, but the row still counts toward the limit, so the limit holds.

### API codes — `apps/api/src/constants/api-codes.constants.ts`

`EMAIL_NOT_CONFIGURED` (409), `EMAIL_CONFIG_INVALID` (boot exit), `WEBHOOK_SES_UNCONFIGURED` (404).

### Routes — `apps/api/src/routes/organization.router.ts`, `webhook.router.ts`

- `POST /api/organization/invitations`: body `InviteCreateRequestSchema`.
- `POST /api/organization/invitations/:id/resend`: body `InviteResendRequestSchema` (via `invalidPayload` with the existing `ORGANIZATION_INVALID_PAYLOAD`).
- `GET /api/organization/invitations`: `{ invitations, emailEnabled }`.
- All three update their `@openapi` blocks and register `InviteResendRequest` and `EmailDelivery` in `swagger.config.ts`.
- `POST /api/webhooks/ses` (new): `express.text`, 404 `WEBHOOK_SES_UNCONFIGURED` when `SES_EVENTS_TOPIC_ARN` is unset, `validateSnsSignature`, `TopicArn` must equal the configured ARN (else 400 `WEBHOOK_INVALID_SIGNATURE`), SubscriptionConfirmation fetches its SubscribeURL only if the URL's host is `sns.<region>.amazonaws.com`. A Notification whose `Message.eventType` is `Bounce` (`Permanent` only) or `Complaint` calls `markByMessageId(mail.messageId, …)`. Any other event or a transient bounce answers 200 with no change. It logs message ids only, never addresses. The route map entry is `kind: "exempt"`, reason "SNS-signed provider callback", `locks: { none: "updates send status only" }`. The outbound-fetch guard's existing `webhook.router.ts` exemption covers the SubscribeURL fetch.

### Logger — `apps/api/src/utils/logger.util.ts`

`BASE_REDACT_PATHS` gains `*.inviteUrl`, `*.signInUrl`, `inviteUrl`.

### Web — `apps/web/src`

- **`InviteMemberDialog.component.tsx`:** `InviteMemberDialogUI` takes `emailEnabled: boolean`. When `true`, it renders a checkbox labelled "Email the invitation", ticked by default, part of the form state. When `false`, no checkbox, and the helper text reads "Email is off on this server. You'll get a link to share with them yourself." It submits `{ email, role, sendEmail }`.
- **`MembersTab.component.tsx`:** after a create or resend, a toast reports `emailDelivery`:
  - `sent`: "Invitation emailed to X." The link field is collapsed behind "Copy link instead".
  - `failed`: "We couldn't email X. Copy the link below and send it yourself." Warning toast, link shown.
  - `rate_limited`: "Your organization has reached today's invitation email limit. Copy the link below and send it yourself." Link shown.
  - `not_requested`: today's link field.
- **Resend:** opens a small confirm with the same checkbox when `emailEnabled`. Otherwise it resends with `sendEmail: false`, as today.
- **`PendingInvitationList.component.tsx`:** a "Delivery" column showing `emailStatus` as a text chip: Emailed / Not delivered (failed) / Bounced / Marked as spam / "—" when never emailed. Colour is never the only signal.
- **`InvitationBlock.component.tsx`:** "Get invite link" calls `sdk.invitations.resend(id, { sendEmail: false })`, and the block shows "Emailed to X" when `emailDelivery.status === "sent"`.
- **`api/invitations.api.ts`:** `create` and `resend` take the new bodies, and `list` returns `emailEnabled`.

### Agent — `apps/api/src/tools/rbac/invitation.tool.ts`, `builtin-toolpacks.ts`, `system.prompt.ts`

`member_invite` calls `SeatService.invite(ctx, { email, role, sendEmail: MailerService.isEnabled() }, AGENT_AUDIT)` and returns the block with `emailDelivery`. New description: "Invites someone by email with a system role (admin or member) and emails them the invitation when this server can send email; the result's emailDelivery says whether it was emailed, failed or hit the daily limit. The result never contains a link: the user can get one from the block. Refuses an existing member, an already-pending invitation (show it with invitation_show instead) and a full seat count. Needs member.invite." It is mirrored verbatim in `builtin-toolpacks.ts`. `system.prompt.ts`: replace "No email is sent … you can't" with "say it was emailed only when emailDelivery.status is sent; otherwise say the user can copy the link from the block". The #1102 claim guards are reworded to key on that field.

### Admin CLI — `packages/admin-cli`

- `portalai member invite <orgId> <email> --role <admin|member> --env <env> [--no-email] [--yes] [--confirm-prod] [--json]`.
  - It runs `runApiScript(def, "db:invite-member", […])` on every env. New script `apps/api/src/db/invite-member.ts` calls `SeatService.invite` with an operator `PermissionContext` (the system principal, `member.invite` granted), and prints one JSON line `{ invitationId, email, role, expiresAt, inviteUrl, emailDelivery }`.
  - On AWS envs the CLI passes `EMAIL_PROVIDER=ses`, `EMAIL_FROM` (SSM `email-from`), `SES_CONFIGURATION_SET` (SSM `email-configuration-set`, optional) and `WEB_APP_URL` (SSM `web-app-url`). A missing `email-from` means email off: no `EMAIL_PROVIDER`, and the invitation is still made. A missing `web-app-url` is exit 3.
  - Human output prints the link on its own line. `--json` prints the payload.
  - The audit line is `{ organizationId, invitationId, role, emailed }`: never the email address beyond the target, never the link.
  - Exit codes: 8 org not found; 9 `MEMBER_ALREADY_EXISTS` / `INVITATION_ALREADY_PENDING` / `SEAT_LIMIT_EXCEEDED`; 2 for a bad role or an owner role; 7 script failure.
- `portalai org create … [--no-email]`: `db:create-org` gains `--send-email`. It sends the organization-ready email to the owner after the org commits and adds `emailed: boolean` to its JSON line. The same SSM env passing applies.

### Infra and deployment

- **`infra/cloudformation/dns-email.yml`:** an SES `EmailIdentity` for `mail.portalsai.io` with Easy DKIM (3 CNAMEs), a custom MAIL FROM (`bounce.mail.portalsai.io` MX + SPF `v=spf1 include:amazonses.com ~all`), and a DMARC record for the subdomain.
- **`backend.yml`:**
  - a `ConfigurationSet` with an SNS event destination (Bounce, Complaint) → topic `portalai-${Env}-ses-events`, subscribed over HTTPS to `https://<api>/api/webhooks/ses`;
  - task policy `ses:SendEmail` on the identity, conditioned on `ses:FromAddress`;
  - container env `EMAIL_PROVIDER=ses`, `EMAIL_FROM`, `SES_CONFIGURATION_SET`, `SES_EVENTS_TOPIC_ARN`.
- **`infra/cloudformation/iam.yml`** (`DevOperatorWritePolicy` / `ProdOperatorWritePolicy`): operator `ses:SendEmail` on the identity, and SSM read on `email-*` and `web-app-url`.
- **Helm `values.yaml` + README:** an `email:` block (`provider`, `from`, `fromName`, `smtp.{host,port,security,user,tlsRejectUnauthorized}`, `ses.{region,configurationSet,eventsTopicArn}`), `SMTP_PASSWORD` via `secrets`/`existingSecret`, the Egress section's SMTP `extraEgress` example, and the values table.
- **`docker-compose.yml`:** an `axllent/mailpit` service (SMTP 1025, UI 8025). `apps/api/.env.example`: `EMAIL_PROVIDER=smtp`, `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURITY=starttls` with a local `SMTP_TLS_REJECT_UNAUTHORIZED=false`. Mailpit accepts STARTTLS with a self-signed cert.

## Migration

`npm run db:generate -- --name add-invitation-emails`: creates `invitation_emails` and its three indexes. Expand-only, no backfill (existing invitations read `emailStatus: null`). Commit the `.sql`, `meta/_journal.json` and the snapshot together. Org deletion retains `invitations` against the tombstoned org, so `invitation_emails` is classified **retained** beside it in `organization-delete.service.integration.test.ts`'s table guard. Neither org reset nor org delete removes either table.

## Seed

None.

## TDD test plan

Run from each package: `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`.

### core (`packages/core/src/__tests__/`)
- `contracts/invitation.contract.test.ts`: `sendEmail` required on create and resend; unknown key 400; `EmailDelivery` shapes; list carries `emailEnabled` (6).
- `contracts/invitation-block.contract.test.ts`: `emailDelivery` accepted, `inviteUrl` still refused (2).
- `content/help-findability.test.ts`: the new troubleshooting entries are found by "invitation email didn't arrive", "bounced", "email limit" (3).

### api unit (`apps/api/src/__tests__/`)
- `config/email.config.test.ts`: each provider's required vars; unknown provider; half SMTP auth; CR/LF in `EMAIL_FROM_NAME`; `verify` retries 3× then fatal, and the message names no password; `off` with stray vars warns (9).
- `services/mailer.service.test.ts`: the fake transport receives the message; the 10 s timeout → `failed/timeout`; provider error → mapped code; the log line carries no link or body (5).
- `emails/invitation.email.test.ts`: escapes `<script>` in org/inviter names; subject strips CR/LF; names the org, inviter, role, expiry and link; organization-ready has no token (5).
- `services/seat.service.test.ts` (extend): `sendEmail` false → `not_requested`, no row; email off + true → 409 before any write; sent; failed → invitation still created and `inviteUrl` returned; at the limit → `rate_limited` + `retryAfterSeconds`; resend sends to the new token; audit `emailed` (8).
- `tools/invitation.tool.test.ts` (extend): emails when enabled; result has `emailDelivery` and no `inviteUrl`; email off → `not_requested` (3).
- `utils/logger.util.test.ts` (extend): `inviteUrl` redacted (1).
- `subprocessor-egress-parity.test.ts`: the new vars classified (existing test, no new cases).
- `routes/webhook.router.ses.test.ts`: unconfigured 404; bad signature 400; wrong TopicArn 400; SubscriptionConfirmation off-host URL refused; permanent bounce marks the row; transient ignored; complaint marks the row (7).

### api integration (`apps/api/src/__tests__/__integration__/`)
- `routes/invitation-email.integration.test.ts`: create with email (fake transport) → row `sent` + list `emailStatus`; list `emailEnabled`; the rate limit holds under 5 concurrent invites at limit−2 (exactly 2 sent); resend under the lock; a bounce via the webhook flips the list status (5). The org-delete table guard classifies `invitation_emails` as retained.
- `db/invitation-emails.repository.integration.test.ts`: `countSince`, `latestByInvitationIds`, `markByMessageId` upgrade-only and unknown no-op (4).

### web (`apps/web/src/__tests__/`)
- `InviteMemberDialog.test.tsx` (extend): checkbox ticked by default; unticked submits `sendEmail: false`; `emailEnabled` false → no checkbox and the helper copy; axe (4).
- `MembersTab` container test (extend): a toast and link per `emailDelivery` status (4).
- `PendingInvitationList.test.tsx` (extend): each status chip's text; "—" when null (5).
- `InvitationBlock.test.tsx` (extend): "Get invite link" sends `sendEmail: false`; "Emailed to X" (2).

### admin-cli (`packages/admin-cli/src/__tests__/`)
- `member-invite.test.ts`: guards (`--yes`, `--confirm-prod`); SSM config passed on AWS envs; missing `email-from` → no provider and the link is still printed; `--no-email`; exit-code mapping; the audit line has no link (7).
- `provision.test.ts` (extend): `org create --no-email`; `emailed` in the output (2).

**Totals ≈ 83 cases.**

## Acceptance criteria

- [ ] With the checkbox on, the invitee gets an email naming the organization, the inviter, the role and the expiry date, and its link accepts the invitation when they sign in with that address.
- [ ] With the checkbox off, no email is sent and the copy-link flow is unchanged.
- [ ] Resend with email sends a new link, and the earlier emailed link is refused. A revoked invitation's emailed link says it's no longer valid.
- [ ] Members shows each pending invitation's delivery status; a failed or bounced send is visible without leaving the page.
- [ ] An agent-created invitation is emailed when the server can send, and the tool result says so without a link.
- [ ] `portalai member invite` prints the link, emails it unless `--no-email` or email is off, and refuses on app-dev without `--yes` and on prod without `--confirm-prod`. `org create --owner-email` emails the owner.
- [ ] With email off on an install: no email, no checkbox, copy-link unchanged, and `sendEmail: true` refused with `EMAIL_NOT_CONFIGURED`.
- [ ] A residency install with invalid SMTP settings or credentials fails at boot with a clear error.
- [ ] Past the per-org limit, the send is refused with a clear message; the invitation is still created and its link can be copied.
- [ ] No invitation token or link appears in logs, audit entries, error messages or CloudWatch.

## Risks & rollback

- **Deliverability.** SES sandbox, DKIM not yet verified, or a recipient's spam filter: sends report `sent` but don't arrive. Detected in the app-dev smoke with verified addresses; the fallback link is always available. Rollback: unset `EMAIL_PROVIDER` and the app reverts to copy-link with no code change.
- **Optimistic `sent`.** SES accepted is not delivered. A bounce arrives later through SNS. A webhook outage leaves `sent`, and SNS retries.
- **Shared reputation (SaaS).** One org's bad list raises the account bounce rate. Bounded by the per-org cap; an automatic pause is a follow-up.
- **The limit fails closed.** No DB means no invitation either, so it can't fail open.
- **Crash-looping on a flaky relay.** Bounded retries at boot, then a clear fatal. The operator can set `EMAIL_PROVIDER=off` to boot.
- **Merge conflict with #1232.** `system.prompt.ts` and `builtin-toolpacks.ts` are restructured on `epic/ai-model-control`. Kept to one final slice. Whichever lands on `main` second rebases it.

## Files touched

- **New (api):** `services/mailer.service.ts`, `services/transports/ses.transport.ts`, `services/transports/smtp.transport.ts`, `config/email.config.ts`, `emails/invitation.email.ts`, `emails/organization-ready.email.ts`, `emails/escape.util.ts`, `db/schema/invitation-emails.table.ts`, `db/repositories/invitation-emails.repository.ts`, `db/invite-member.ts`, `drizzle/<n>_add-invitation-emails.sql` + meta.
- **New (core):** `models/invitation-email.model.ts`.
- **Edit (api):** `environment.ts`, `index.ts`, `services/seat.service.ts`, `routes/organization.router.ts`, `routes/webhook.router.ts`, `db/create-org.ts`, `db/schema/zod.ts`, `db/schema/type-checks.ts`, `db/repositories/index.ts`, `services/db.service.ts`, the reset service's org order, `constants/api-codes.constants.ts`, `utils/logger.util.ts`, `config/swagger.config.ts`, `tools/rbac/invitation.tool.ts`, `prompts/system.prompt.ts`, `__tests__/config/route-authorization.map.ts`, `__tests__/subprocessor-egress-parity.test.ts`, `package.json` (`@aws-sdk/client-sesv2`, `nodemailer`, `db:invite-member`), `.env.example`.
- **Edit (core):** `contracts/invitation.contract.ts`, `contracts/invitation-block.contract.ts`, `registries/builtin-toolpacks.ts`, `content/glossary.util.ts`, `content/faq.util.ts`, `content/troubleshooting.util.ts`, `content/subprocessors.util.ts`.
- **Edit (web):** `components/InviteMemberDialog.component.tsx`, `components/MembersTab.component.tsx`, `components/PendingInvitationList.component.tsx`, `components/InvitationBlock.component.tsx`, `api/invitations.api.ts`.
- **Edit (CLI):** `packages/admin-cli/src/bin.ts`, `commands/member.ts`, `commands/provision.ts`, `COMMANDS.md`.
- **Edit (site):** `apps/site/src/pages/privacy.astro`.
- **Edit (infra/deploy):** `infra/cloudformation/dns-email.yml`, `backend.yml`, `iam.yml`, `.github/workflows/deploy-{dev,prod}.yml` (stack params), `deploy/helm/portalai/values.yaml`, `templates/` (env + secret wiring), `README.md`, `docker-compose.yml`.
- **Edit (docs):** `docs/DEPLOYMENT_SECURITY_REVIEW.md`, `docs/CLI_OPERATIONS_CHARTER.md`, `docs/LOCAL_DEVELOPMENT.md` (Mailpit), `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (the dialog checkbox and status column, if a row changes), `release-notes/unreleased/1184-email-invitations.md`.

## Next step

`docs/EMAIL_INVITATIONS.plan.md` sequences this into about eight TDD slices on this branch:
1. the Mailer, transports, boot guard and env classification;
2. templates and escaping;
3. the `invitation_emails` model, table, migration and repository;
4. `SeatService` sends, the limit and the API contract;
5. the web dialog, toasts, status column and block;
6. the SES webhook and infra;
7. the CLI commands and their scripts;
8. docs, help and privacy.

The agent tool and prompt come last, as the ninth slice, to keep the #1232 conflict small.
