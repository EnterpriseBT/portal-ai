# EMAIL_INVITATIONS — Smoke Suite

Manual smoke test for [#1184](https://github.com/EnterpriseBT/portal-ai/issues/1184): invitation links emailed to the invitee from Settings → Members, the agent's `member_invite` and `portalai member invite`, with a delivery status per invitation, a per-org daily limit, SES bounce intake, and email off as a supported mode. **Branch under test:** `feat/1184-email-invitations` (PR [#1236](https://github.com/EnterpriseBT/portal-ai/pull/1236)).

Run **§Preflight** once; each section after it is independent. Steps tagged `— manual` need a human (a second identity, a real inbox, a deployed env, judgment); `— backend` steps are a terminal, psql or log check; untagged steps are `/smoke-walk`-eligible (the app at :3000 and the Mailpit inbox at :8025).

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1184-email-invitations && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (new contracts and model: `invitation-email.model.ts`, `sendEmail`/`emailDelivery`/`emailStatus`/`emailEnabled`)
- [ ] `cd apps/api && npm run db:migrate` — migration `0148_add-invitation-emails.sql` creates `invitation_emails` (`npm run dev` seeds but doesn't migrate)
- [ ] Mailpit is running: `docker compose up -d mailpit-dev` from the host (an existing `dev` container needs recreating to publish 8025). http://localhost:8025 opens the empty inbox.
- [ ] `apps/api/.env` carries the email block from `.env.example` (`EMAIL_PROVIDER=smtp`, `EMAIL_FROM=invitations@portalai.local`, `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_TLS_REJECT_UNAUTHORIZED=false`)
- [ ] `npm run dev` boots cleanly (API :3001, web :3000); the API log has no `EMAIL_CONFIG_INVALID`
- [ ] Rebuild the CLI before §6: `npm run build --workspace=packages/cli-env --workspace=packages/admin-cli` (`npx portalai` runs `dist/`)

### Fixtures

- [ ] Signed in as an org owner (or anyone with `member.invite`) with at least two free seats (Settings → Billing shows seat usage). Note the org id from Settings → Organization.
- [ ] A station with the **Members** toolpack enabled, for §5.
- [ ] Invitee addresses that aren't members: use `smoke-1184-<n>@example.com`. Mailpit catches everything, so no mail leaves the machine.

### Reset between runs

- [ ] Revoke the smoke invitations from Settings → Members, and clear Mailpit (its **Delete all**). `invitation_emails` rows are history and need no cleanup, but they count toward the daily limit: for a re-run of §7, `DELETE FROM invitation_emails WHERE organization_id = '<org>'` in psql — backend.

---

## §1 — Invite with email (Settings → Members)

- [ ] Settings → Members → **Invite member**: the dialog shows **Email the invitation**, ticked by default.
- [ ] Invite `smoke-1184-1@example.com` as **Member**, box ticked. The toast reads "Invitation emailed to smoke-1184-1@example.com." and the page shows the "Invitation emailed to …" alert with a **Copy link instead** button.
- [ ] Pending invitations shows a **Delivery** column; this row reads **Emailed**.
- [ ] Mailpit has one message to `smoke-1184-1@example.com` from `invitations@portalai.local`. Subject: `<your name> invited you to <org> on Portals AI`. The body names the org, you, the role **member**, and an expiry date 7 days out (`d MMMM yyyy`, UTC), with an accept button and the link in plain text.
- [ ] The email's link matches the one **Copy link instead** copies (same `/invitations/accept?token=…`).
- [ ] Open the emailed link in a private window and sign in as that address: the invitation is accepted and you land in the org with the Member role. — manual (needs a second identity whose email the invitation names)
- [ ] Keyboard only: open the dialog, Tab to the checkbox, Space toggles it; Enter in the **Email** field submits (Enter on the checkbox does nothing, by the dialog rule). Focus returns to **Invite member** after close.

## §2 — Invite without email

- [ ] Invite `smoke-1184-2@example.com` with **Email the invitation** unticked. The result is the existing copy-link panel (link shown once, Copy button), with no "emailed" wording; the toast is the plain "Invitation created" one.
- [ ] Mailpit has no new message.
- [ ] The row's **Delivery** cell reads **—**.

## §3 — Resend

- [ ] On `smoke-1184-1`'s row choose **Resend**: a dialog opens with **Email the new link** ticked and focused. Confirm.
- [ ] Toast: "Invitation emailed to smoke-1184-1@example.com." Mailpit has a second message to that address with a different token.
- [ ] The **first** email's link now says the invitation is no longer valid when the invitee signs in (`POST /api/organization/invitations/accept` with the old token is refused). — manual (needs the invitee's identity)
- [ ] Resend `smoke-1184-2` with the box unticked: a new link is shown to copy, Mailpit gets nothing, Delivery stays **—**.
- [ ] Revoke `smoke-1184-1`; its latest emailed link now says it's no longer valid. — manual

## §4 — Delivery status visible on the page

- [ ] Force a failed send: stop Mailpit (`docker compose stop mailpit-dev`), then invite `smoke-1184-3@example.com` with email ticked. — manual (host command)
- [ ] The invitation is still created: a **warning** toast reads "We couldn't email smoke-1184-3@example.com. Copy the link below and send it yourself." and the link is shown to copy. The row's Delivery reads **Not delivered**. Restart Mailpit afterwards.
- [ ] On app-dev after deploy (Admin has applied `github-oidc-deploy-roles`, `portalai-iam-deploy-infra` and `portalai-iam` first), an invite to a real inbox you own reads **Emailed** and arrives; `/ecs/portalai-api-dev` has no `AccessDenied` for `ses:SendEmail`. — manual
- [ ] Bounce status (SES only; locally covered by the integration suite): on app-dev after deploy, invite `bounce@simulator.amazonses.com`. Within a minute the row reads **Bounced**; `complaint@simulator.amazonses.com` reads **Marked as spam**. — manual (app-dev, post-deploy; also confirms the SNS subscription is **Confirmed** in the SNS console)

## §5 — Agent invitation

- [ ] In a portal on the Members-enabled station: "Invite smoke-1184-4@example.com as a member". The invitation block shows **Emailed to smoke-1184-4@example.com**; Mailpit has the email.
- [ ] The block is the whole answer: no reply text after it, and no link anywhere on the page.
- [ ] The block's **Get invite link** first opens **Resend invitation** ("The current link stops working"), with **Email the new link** ticked. **Cancel** changes nothing (the emailed link still works).
- [ ] Untick it and **Resend**: a new link shows to copy, Mailpit gets nothing, and the block no longer says "Emailed to". Confirming with the box ticked instead emails the new link (Mailpit gets it) and the block keeps "Emailed to".
- [ ] After the unticked resend, reload the portal: the block still doesn't say "Emailed to" (it follows the current link, not the stored result).
- [ ] "Invite smoke-1184-19@example.com as a member but don't email them": the block has no "Emailed to" and Mailpit gets nothing.
- [ ] With email off (§8 setup), the same prompt gives a block with no "Emailed to" and no reply text claiming it was sent or emailed; **Get invite link** opens the link at once.

## §6 — Operator CLI — backend

- [ ] `npx portalai member invite <org-id> smoke-1184-5@example.com --role member --env local`: the first line reads "Emailed the invitation to smoke-1184-5@example.com.", the last line is the link; Mailpit has the email. — backend
- [ ] Same with `--no-email` for `smoke-1184-6@example.com`: "Invited … (not emailed); send them the link." plus the link; no email. — backend
- [ ] `--json` prints `{ invitationId, organizationId, email, role, expiresAt, inviteUrl, emailDelivery: { status } }`. — backend
- [ ] `--role owner` exits 2; re-inviting `smoke-1184-5` exits 9 (`INVITATION_ALREADY_PENDING`); an unknown org id exits 8. — backend
- [ ] The newest line in `~/.portalai/audit.log` for `member invite` has `organizationId`, `invitationId`, `role`, `emailed`, and **no** `token=`. — backend
- [ ] `--env app-dev` without `--yes` exits 5; `--env prod --yes` without `--confirm-prod` exits 5. Neither spawns anything. — backend
- [ ] `npx portalai org create --name "Smoke 1184" --owner-email <an existing user's email, e.g. e2e-admin@portalsai.io> --env local --yes`: Mailpit gets "Your organization Smoke 1184 is ready on Portals AI" with a sign-in link and no token; `--json` shows `"emailed": true`. With `--no-email`, `"emailed": false` and no email. — backend
- [ ] On app-dev, after the SSM keys are set (`portalops vars set WEB_APP_URL|EMAIL_FROM|SES_CONFIGURATION_SET …`) and the operator IAM update is applied, `member invite` to a real inbox you own arrives from `invitations@mail.portalsai.io` and passes DKIM/SPF/DMARC (the client's "show original"). — manual

## §7 — Daily limit

- [ ] Set `INVITATION_EMAIL_DAILY_LIMIT=<sends already today + 1>` in `apps/api/.env` and restart the API. — backend
- [ ] Invite one address with email: **Emailed**. Invite another with email: the invitation is created, the warning reads "Your organization has reached today's invitation email limit. Copy the link below and send it yourself.", and the link is shown to copy. Mailpit got only the first.
- [ ] Restore the limit (remove the line) and restart. — backend

## §8 — Email off

- [ ] Comment out `EMAIL_PROVIDER` in `apps/api/.env` and restart the API. — backend
- [ ] Invite dialog: no checkbox; the note reads "Email is off on this server. You'll get a link to share with them yourself." Inviting gives the unchanged copy-link flow. No **Delivery** column.
- [ ] **Resend** goes straight to a new link (no dialog).
- [ ] `POST /api/organization/invitations` with `{"email":"smoke-1184-7@example.com","role":"member","sendEmail":true}` (in-page fetch with the session token) returns `409 EMAIL_NOT_CONFIGURED`, and no invitation is created.
- [ ] `npx portalai member invite <org-id> smoke-1184-8@example.com --role member --env local` still prints the link, with status `not_requested`. — backend
- [ ] Restore `EMAIL_PROVIDER=smtp`, restart. — backend

## §9 — Boot guard (residency SMTP) — backend

- [ ] `EMAIL_PROVIDER=smtp` with `SMTP_HOST=localhost SMTP_PORT=1999` (nothing listening): after three retries the API refuses to start with `EMAIL_CONFIG_INVALID` naming the relay `localhost:1999`. — backend
- [ ] `SMTP_USER` set without `SMTP_PASSWORD`: refuses at boot, naming the missing variable and printing no password. — backend
- [ ] `EMAIL_PROVIDER=ses` without `EMAIL_FROM`: refuses at boot naming `EMAIL_FROM`. — backend
- [ ] `helm template` with `email.provider=smtp` and `email.smtp.host=relay.example` renders `EMAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT` on the API container, and the password from the secret. — backend

## §10 — No token in logs or audit — backend

- [ ] After §1–§7, `grep -c "token=" ` over the API's dev log output is `0` (pino redacts `*.inviteUrl`). — backend
- [ ] `SELECT action, metadata FROM audit_log WHERE action LIKE 'member.invite%' ORDER BY created DESC LIMIT 5`: `{ role, emailed }`, no link. — backend
- [ ] `SELECT status, error_code, provider_message_id FROM invitation_emails ORDER BY created DESC LIMIT 5`: §4's failed row has a fixed `error_code` (no provider text, no link). — backend
- [ ] app-dev: CloudWatch Logs Insights `filter @message like /invitations\/accept\?token/` over the API log group since the deploy returns nothing. — manual

## §11 — Help and public copy

- [ ] Help → Troubleshooting finds "An invitation email didn't arrive" for **invitation email didn't arrive**, "An invitation shows Bounced or Marked as spam" for **bounced**, and the daily-limit entry for **email limit**.
- [ ] Help → FAQ "How do I invite someone to my organization?" and the glossary's **Invitation** describe the emailed link and the fallback.
- [ ] The marketing site's /privacy/ lists invitee addresses and delivery status and is dated December 7, 2026; /security/ shows AWS's purpose including invitation email delivery (http://localhost:3002).
- [ ] Help → Version history's unreleased note reads in the user's terms. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / invitation id / invitation_emails id):
