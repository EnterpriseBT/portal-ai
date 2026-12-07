# Email invitees their invitation link — Plan

**TDD-sequenced implementation of the email capability (`Mailer`, transports, boot guard), the two templates, the `invitation_emails` record and per-org limit, the `sendEmail` / `emailDelivery` / `emailEnabled` contract, the Members UI, SES bounce intake and infra, `portalai member invite` and the org-ready mail, the doc surfaces, and last the `member_invite` tool and prompt.**

Spec: `docs/EMAIL_INVITATIONS.spec.md`. Discovery: `docs/EMAIL_INVITATIONS.discovery.md`. Issue: #1184. It builds on the shipped invitation flow (#584) and the `WEB_APP_URL` guard (#889).

Nine slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1184-email-invitations`**, one feature in one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
cd packages/admin-cli && npm run test:unit -- --testPathPattern <file>
```

Each slice: (1) write failing tests; (2) make the smallest change that turns them green; (3) a focused run; (4) `npm run lint && npm run type-check` at the boundary; (5) the next slice.

Sequencing rationale: leaf capability first, then the record, then the contract that wires them, then each consumer.

- **Slice 1:** the `Mailer` and boot guard. Nothing sends yet. It carries the release note and Mailpit so later slices can be walked locally.
- **Slice 2:** templates. Pure functions.
- **Slice 3:** the `invitation_emails` model, table, migration and repository. No caller yet.
- **Slice 4:** the contract and `SeatService`. This is where email actually goes out. Web and the agent tool pass `sendEmail: false` so they keep today's behavior and the tree stays green.
- **Slice 5:** the web UI turns emailing on for users.
- **Slice 6:** the SES webhook plus infra and Helm. Bounces need the slice 3 repository and the slice 4 sends.
- **Slice 7:** the CLI. It needs `SeatService` from slice 4 and the template from slice 2.
- **Slice 8:** docs, help, privacy and the security review.
- **Slice 9:** the agent tool, its mirror and the prompt. It is last and small because `system.prompt.ts` and `builtin-toolpacks.ts` are being restructured by #1232 on `epic/ai-model-control`.

---

## Slice 1 — `Mailer`, transports, boot guard

The email capability with nothing calling it.

**Files**

- New: `apps/api/src/services/mailer.service.ts`, `services/transports/ses.transport.ts`, `services/transports/smtp.transport.ts`: `MailerService`, `MailTransport`, `SendOutcome`, `EmailErrorCode` (spec → Mailer).
- New: `apps/api/src/config/email.config.ts`: `assertEmailConfig`, `EmailConfigError` (spec → Boot guard).
- Edit: `apps/api/src/environment.ts`: the spec's config table.
- Edit: `apps/api/src/index.ts`: call `assertEmailConfig` after `assertDeployModeConsistency`, exit with `EMAIL_CONFIG_INVALID`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `EMAIL_CONFIG_INVALID`, `EMAIL_NOT_CONFIGURED`.
- Edit: `apps/api/src/utils/logger.util.ts`: `*.inviteUrl`, `*.signInUrl`, `inviteUrl` in `BASE_REDACT_PATHS`.
- Edit: `apps/api/src/__tests__/subprocessor-egress-parity.test.ts`: classify `SES_*` (`aws`), `SMTP_*`, `EMAIL_*` and `INVITATION_EMAIL_DAILY_LIMIT` (`INTERNAL`).
- Edit: `apps/api/package.json` + `package-lock.json`: `@aws-sdk/client-sesv2`, `nodemailer` (+ `@types/nodemailer`). Run a second `npm install` to confirm the lock is stable.
- Edit: `docker-compose.yml` (Mailpit), `apps/api/.env.example` (the local SMTP block), `docs/LOCAL_DEVELOPMENT.md` (Mailpit UI at :8025).
- New: `release-notes/unreleased/1184-email-invitations.md`: `kind: feature`, e.g. "Invitations can now be emailed straight to the person you invite, and Members shows whether each email was delivered."

**Steps**

1. **Tests (spec: `email.config.test.ts` 9, `mailer.service.test.ts` 5, `logger.util.test.ts` 1).** Write them against a fake `MailTransport` and an injected env. Cover each provider's required vars, the `verify` retry-then-fatal with no password in the message, the timeout → `failed/timeout`, the error mapping, the log line carrying no body, and the `inviteUrl` redaction. Run; they fail.
2. **Implement** the service, transports, guard and env reads. Classify the vars until parity is green. Add Mailpit.
3. Lint + type-check. Boot the API locally with `EMAIL_PROVIDER=smtp` against Mailpit and with it unset, and confirm both start.

**Done when:** the 15 cases and the parity test pass and the API boots in both modes. Nothing calls `MailerService.send` yet.

**Risk:** the nodemailer and SES SDK versions must resolve in the prod Docker image (memory: a core-only dep can break the image). The deps are declared in `apps/api`, so the image installs them.

---

## Slice 2 — Templates and escaping

**Files**

- New: `apps/api/src/emails/escape.util.ts`, `emails/invitation.email.ts`, `emails/organization-ready.email.ts` (spec → Templates).
- New: `apps/api/src/__tests__/emails/invitation.email.test.ts`.

**Steps**

1. **Tests (spec: `invitation.email.test.ts` 5).** `<script>` in org and inviter names escaped in HTML; CR/LF stripped from the subject and capped at 200 characters; the invitation names the org, inviter, role and the UTC expiry date and carries the link in HTML and text; the organization-ready email carries the sign-in URL and no token. Run; they fail.
2. **Implement** the three files. Green.
3. Lint + type-check.

**Done when:** the 5 cases pass.

**Risk:** none. Pure code.

---

## Slice 3 — `invitation_emails` record

**Files**

- New: `packages/core/src/models/invitation-email.model.ts`: schema, `INVITATION_EMAIL_STATUSES`, model and factory (exported from the models index).
- New: `apps/api/src/db/schema/invitation-emails.table.ts`, plus `zod.ts` and `type-checks.ts` entries.
- New: `apps/api/src/db/repositories/invitation-emails.repository.ts`: `countSince`, `oldestSince`, `latestByInvitationIds`, `markByMessageId`. Registered in `repositories/index.ts` and `DbService`.
- New: `apps/api/drizzle/<n>_add-invitation-emails.sql` + `meta/_journal.json` + snapshot (`npm run db:generate -- --name add-invitation-emails`), committed together.
- Edit: `organization-delete.service.integration.test.ts`'s table guard: `invitation_emails` **retained**, beside `invitations` (org deletion keeps both); the integration teardown clears it before `invitations`.
- New: `apps/api/src/__tests__/__integration__/db/invitation-emails.repository.integration.test.ts`.

**Steps**

1. **Tests (spec: repository integration 4, plus a unique-message-id case and the org-delete table guard).** `countSince` windowing; `latestByInvitationIds` picks the newest per invitation; `markByMessageId` upgrades `sent` → `bounced` only and treats an unknown id as a no-op; a duplicate live message id is refused. Run; they fail.
2. **Implement** the model, table, migration and repository; `db:migrate` locally. Green.
3. Lint + type-check; `npm run lint:migrations`.

**Done when:** the 5 cases pass and the migration applies to a fresh DB.

**Risk:** the drizzle journal must be committed with the `.sql` (memory: a missing journal skips the migration).

---

## Slice 4 — Contract and `SeatService` sends

Email goes out from the API. Callers keep today's behavior.

**Files**

- Edit: `packages/core/src/contracts/invitation.contract.ts`: `sendEmail` on create, the new `InviteResendRequestSchema`, `EmailDeliverySchema`, `emailStatus`, `emailEnabled` (spec → Contracts).
- Edit: `packages/core/src/contracts/invitation-block.contract.ts`: optional `emailDelivery`.
- Edit: `apps/api/src/services/seat.service.ts`: `invite` / `resend` / `listInvitations` per spec → SeatService (the 409 before writes, the placeholder row under the lock, the send after it, resend now under `withSeatLock`, audit `emailed`).
- Edit: `apps/api/src/routes/organization.router.ts`: create and resend bodies, list `emailEnabled`, `@openapi`; `config/swagger.config.ts`: register `InviteResendRequest`, `EmailDelivery`.
- Edit (keep green, behavior unchanged):
  - `apps/web/src/api/invitations.api.ts`, `MembersTab.component.tsx` and `InvitationBlock.component.tsx` send `sendEmail: false`;
  - `apps/api/src/tools/rbac/invitation.tool.ts` passes `sendEmail: false` (its description is untouched until slice 9);
  - web/test fixtures gain `emailStatus: null`.
- New: `apps/api/src/__tests__/__integration__/routes/invitation-email.integration.test.ts`.

**Steps**

1. **Tests:**
   - spec: core `invitation.contract.test.ts` 6 and `invitation-block.contract.test.ts` 2;
   - spec: `seat.service.test.ts` 8;
   - spec: route integration 4 (create → row `sent` + list `emailStatus`; `emailEnabled`; 5 concurrent invites at limit−2 send exactly 2; resend under the lock).

   Use `MailerService.setTransportForTests`. Run; they fail.
2. **Implement** the contract, the service and the routes, then update callers to `sendEmail: false`. Green, including the existing web and tool suites.
3. Lint + type-check across core, api and web (a core contract change ripples to web fixtures: run the root build).

**Done when:** the 20 cases pass, and the existing invitation, web and tool tests pass unchanged apart from fixtures.

**Risk:**
- **The placeholder-row ordering is the concurrency guarantee.** The integration case with concurrent invites is the gate. Don't mock the lock there.
- **Resend gaining the seat lock** changes its latency under contention. It stays within the lock's 10 s budget because the send happens after the lock.

---

## Slice 5 — Members UI

**Files**

- Edit: `apps/web/src/components/InviteMemberDialog.component.tsx`: `emailEnabled` prop, the checkbox ticked by default, the off-copy, submits `sendEmail`.
- Edit: `MembersTab.component.tsx`: pass `emailEnabled` from the list; a toast per `emailDelivery` status; the link collapsed behind "Copy link instead" after `sent`; Resend's confirm with the checkbox.
- New: `apps/web/src/components/ResendInvitationDialog.component.tsx` (`…UI` + container per the component file policy) for Resend's confirm.
- Edit: `PendingInvitationList.component.tsx`: the Delivery column with text chips.
- Edit: `InvitationBlock.component.tsx`: "Emailed to X" when `emailDelivery.status === "sent"`.
- Edit: matching stories.

**Steps**

1. **Tests:**
   - spec: `InviteMemberDialog` 4 (incl. axe), `MembersTab` 4, `PendingInvitationList` 5, `InvitationBlock` 1 ("Emailed to X"; the `sendEmail: false` case landed in slice 4);
   - new: `ResendInvitationDialog` 3 (ticked default, unticked sends false, axe).

   Run; they fail.
2. **Implement.** Green.
3. Lint + type-check; `npm run lint:web-bundle`.

**Done when:** the 17 cases pass, and a local walk against Mailpit delivers an invitation and shows *Emailed* in the Delivery column.

**Risk:** the toast and dialog patterns follow `apps/web/CLAUDE.md` (Form & Dialog, Toast, Mutation Cache Invalidation). The ACR row for the invite dialog is re-checked in slice 8.

---

## Slice 6 — SES bounce intake, infra and Helm

**Files**

- Edit: `apps/api/src/routes/webhook.router.ts`: `POST /api/webhooks/ses` (spec → Routes).
- Edit: `apps/api/src/__tests__/config/route-authorization.map.ts`: the exempt entry.
- New: `apps/api/src/__tests__/routes/webhook.router.ses.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/routes/invitation-email.integration.test.ts`: a bounce via the webhook flips the list's `emailStatus`.
- Edit: `infra/cloudformation/dns-email.yml` (SES identity, DKIM, MAIL FROM, subdomain DMARC), `backend.yml` (configuration set, SNS topic + HTTPS subscription, task policy `ses:SendEmail`, container env), `.github/workflows/deploy-dev.yml` / `deploy-prod.yml` (any new stack params).
- Edit: `deploy/helm/portalai/values.yaml`, `templates/` (env + `SMTP_PASSWORD` secret wiring), `README.md` (values table, Egress `extraEgress` SMTP example).

**Steps**

1. **Tests (spec: `webhook.router.ses.test.ts` 7, route integration 1).** Run; they fail.
2. **Implement** the route, then the CloudFormation and Helm changes. Validate the templates (`cfn-lint` where available) and run `helm template` with `email.provider=smtp` and `off`.
3. Lint + type-check, plus the devops-cli `deploy-parity.test.ts` if the security group changes (it shouldn't: SES is on 443).

**Done when:** the 8 cases pass; the templates validate; `helm template` renders the email env for each provider.

**Risk:**
- **Real SES setup is manual.** Production access for prod, verifying the QA and team addresses in app-dev, and confirming the SNS subscription after the first deploy all happen outside the code. They are listed for the smoke and the prod release checklist.
- **The webhook can't be tested end to end locally.** It is covered by the signed-fixture unit tests and an app-dev walk.

---

## Slice 7 — Operator CLI

**Files**

- New: `apps/api/src/db/invite-member.ts`: the script calls `SeatService.invite` as the system principal and prints one JSON line. `apps/api/package.json`: `db:invite-member`.
- Edit: `apps/api/src/db/create-org.ts`: `--send-email`, the org-ready email after commit, `emailed` in the output.
- Edit: `packages/admin-cli/src/bin.ts`, `commands/member.ts` (`memberInvite`), `commands/provision.ts` (`--no-email`, SSM env passing): reuse `demo.ts`'s `readConfig` / `getParam` pattern for `email-from`, `email-configuration-set` and `web-app-url`.
- Edit: `infra/cloudformation/iam.yml`: `DevOperatorWritePolicy` / `ProdOperatorWritePolicy` gain `ses:SendEmail` on the identity and SSM read on `email-*` and `web-app-url`.
- New: `packages/admin-cli/src/__tests__/member-invite.test.ts`. Edit: `provision.test.ts`.
- Edit: `packages/admin-cli/COMMANDS.md`, `docs/CLI_OPERATIONS_CHARTER.md` (the new row; fix the stale `member add` syntax at `:148`).

**Steps**

1. **Tests (spec: `member-invite.test.ts` 7, `provision.test.ts` 2).** Use a fake spawner and fake SSM reads, matching the existing `demo` tests. Run; they fail.
2. **Implement** the scripts and commands. Rebuild the CLI's `dist` before any manual run (memory: npx runs a stale `dist`).
3. Lint + type-check. Run `portalai member invite … --env local` against Mailpit by hand.

**Done when:** the 9 cases pass, and a local invite prints the link and lands in Mailpit.

**Risk:** the operator's AWS session needs the new IAM grant before an app-dev run, so the app-dev smoke of the CLI comes after the `iam.yml` deploy.

---

## Slice 8 — Docs, help, privacy, security review

**Files**

- Edit: `packages/core/src/content/glossary.util.ts` (Invitation), `faq.util.ts` (inviting a colleague), `troubleshooting.util.ts` (didn't arrive, bounced address, daily limit), `subprocessors.util.ts` (AWS purpose adds email delivery), and `__tests__/content/fixtures/help-paraphrases.ts` if needed.
- Edit: `apps/site/src/pages/privacy.astro`: invitee addresses and delivery status; `EFFECTIVE_DATE_ISO`.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: §1 egress rows (SES API, SNS inbound, the SMTP relay), §2, §4 and the SaaS baseline.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: re-check the rows the invite dialog and Members list affect, and the date.
- Check: `apps/web/src/utils/getting-started.util.ts` for invite-step copy.

**Steps**

1. **Tests (spec: `help-findability.test.ts` 3, plus the existing glossary-routes, permission-copy and `security-controls.test.ts` guards).** Run; they fail.
2. **Write** the copy: name permissions, never roles. Green.
3. Lint + type-check; `npm run lint:release-notes`; build `apps/site`.

**Done when:** the help cases and the guards pass, and every surface in the issue's docs list is updated.

**Risk:** the glossary and FAQ render on the marketing site too, so describe only what ships.

---

## Slice 9 — Agent tool, mirror and prompt

**Files**

- Edit: `apps/api/src/tools/rbac/invitation.tool.ts`: `sendEmail: MailerService.isEnabled()`, the new description, `emailDelivery` in the block.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`: the mirrored description.
- Edit: `apps/api/src/prompts/system.prompt.ts`: replace "No email is sent … you can't" and rework the #1102 guards to key on `emailDelivery.status`.
- Edit: `apps/api/src/__tests__/tools/invitation.tool.test.ts`, `__tests__/prompts/system.prompt.test.ts`.

**Steps**

1. **Tests (spec: `invitation.tool.test.ts` 3, plus updated prompt assertions and `builtin-toolpack-schema-parity.test.ts`).** Run; they fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** the tool cases, the prompt tests and the parity test pass.

**Risk:** **this slice conflicts with #1232.** Whichever branch reaches `main` second rebases these edits onto the other's prompt structure. Keep the diff to the few lines named.

---

## Sequence summary

| # | Slice | Lands | Gate |
|---|---|---|---|
| 1 | Mailer + boot guard | capability, env, Mailpit, release note | 15 cases + parity; API boots |
| 2 | Templates | invitation + org-ready email | 5 cases |
| 3 | Send record | model, table, migration, repo, reset | 5 cases; fresh-DB migrate |
| 4 | Contract + SeatService | email goes out from the API; callers send `false` | 20 cases; root build |
| 5 | Members UI | checkbox, toasts, Delivery column, Resend confirm | 17 cases; local walk |
| 6 | SES webhook + infra + Helm | bounces, CFN, Helm | 8 cases; templates validate |
| 7 | Operator CLI | `member invite`, org-ready mail, IAM | 9 cases; local run |
| 8 | Docs + help + privacy | every listed doc surface | help + guards |
| 9 | Agent tool + prompt | `member_invite` emails | tool + prompt + parity |

≈ 87 cases (the spec's 83, plus the 3 Resend-dialog cases and the reset case counted separately).

## Cross-slice notes

- **Release note:** added in slice 1 (the first `apps/api/src` change); refine its wording in slice 8 if the shipped copy differs.
- **Core contract ripple:** slice 4 changes `@portalai/core` contracts. Run the root `npm run build` before pushing (memory: a new core field ripples to web/site typed fixtures). Rebuild core before restarting the API dev server.
- **No token outside the response:**
  - **Slice 1:** redaction.
  - **Slice 4:** the audit carries only `emailed`, and rows store an `errorCode` enum.
  - **Slice 7:** the CLI's audit line holds no link.
  - **Adversarial review:** probes all of the above.
- **Manual and vendor steps** (smoke, `— manual`): SES production access (prod), verified app-dev recipients, DKIM verification, the SNS subscription confirmation, `portalops vars set` for `email-from`, `email-configuration-set` and `web-app-url` on app-dev and prod. Add them to the next prod release checklist.
- **Security review is required** (new egress, personal data to a provider, a new inbound webhook).

## Next step

Implementation begins on this branch with slice 1, tests first, one commit per slice, once you've confirmed this plan.
