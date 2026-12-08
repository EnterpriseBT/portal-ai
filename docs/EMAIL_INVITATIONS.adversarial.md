# EMAIL_INVITATIONS — Adversarial Review

Adversarial probes for [#1184](https://github.com/EnterpriseBT/portal-ai/issues/1184): invitation emails from Settings → Members, `member_invite` and `portalai member invite`, the `invitation_emails` send record and per-org daily limit, and the public SES bounce webhook. **Branch under test:** `feat/1184-email-invitations` (PR [#1236](https://github.com/EnterpriseBT/portal-ai/pull/1236)).

The change adds an outbound channel that carries a join credential, a public unauthenticated webhook, a per-tenant quota and new user-authored text inside email headers and HTML. So every category is engaged. Probes tagged `— backend` are API/CLI/DB requests outside a browser walk; API probes in the browser run as an in-page `fetch` with the session's auth0spajs token.

## Preflight

### Environment

- [ ] The smoke preflight (`docs/EMAIL_INVITATIONS.smoke.md` → Preflight): migration `0148` applied, Mailpit at :8025, `EMAIL_PROVIDER=smtp` in `apps/api/.env`, `npm run dev`.
- [ ] Playwright MCP available; `e2e:auth:all` fixtures present (owner, admin, member).

### Fixtures

- [ ] The `e2e-fixture` org (owner + admin + member identities) with ≥ 3 free seats.
- [ ] A **second** org you own, with one pending invitation in it. Note its invitation id and org id.
- [ ] For §1 limit probes, `INVITATION_EMAIL_DAILY_LIMIT=3` in `apps/api/.env` and the API restarted.
- [ ] For §2 webhook probes, `SES_EVENTS_TOPIC_ARN=arn:aws:sns:us-east-1:000000000000:portalai-local-ses-events` set and the API restarted (unset it after).

### Reset between runs

- [ ] Revoke probe invitations; clear Mailpit; `DELETE FROM invitation_emails WHERE organization_id = '<org>'` to reset the limit window — backend.

## §1 — Boundary & limit inputs

- [ ] With the limit at 3 and 2 sends today, fire 5 invites with `sendEmail: true` at once (`Promise.all` of 5 `POST /api/organization/invitations`, distinct addresses) — expected SAFE: exactly **1** returns `emailDelivery.status: "sent"`, 4 return `rate_limited` with a positive `retryAfterSeconds`; all 5 invitations exist; Mailpit got exactly 1 — backend
- [ ] At the limit, resend an invitation with `sendEmail: true` — expected SAFE: a new link is issued and returned, status `rate_limited`, no email; the old link is still invalidated — backend
- [ ] Invite an address of exactly 254 characters (valid local part + domain) with email — expected SAFE: accepted and emailed, or a clean `400` naming the field; never a 500 or a truncated recipient — backend
- [ ] Set the org's name to the 120-character maximum and invite with email — expected SAFE: the subject is capped with an ellipsis (no header longer than the cap); the body shows the full name; the send succeeds
- [ ] `INVITATION_EMAIL_DAILY_LIMIT=0` and `=abc` in `apps/api/.env` — expected SAFE: the API refuses to boot naming the variable (≥ 1 integer), never silently "unlimited" — backend

## §2 — Malformed & injection input

- [ ] Rename the org to `Acme\r\nBcc: attacker@example.com` (or `Acme%0d%0aBcc:` via the API) and invite with email — expected SAFE: the rename is refused, or the email's raw source (Mailpit → Raw) has a single `Subject:` line with the CR/LF stripped and **no** `Bcc:` header; one recipient only
- [ ] Set your display name / the org name to `<img src=x onerror=alert(1)><script>alert(1)</script>` and invite with email — expected SAFE: Mailpit's HTML view shows the text literally (escaped `&lt;script&gt;`); no script, no image request
- [ ] Org name `[Click here](https://evil.example)` / `https://evil.example` — expected SAFE: rendered as plain text; the only link in the email is the `WEB_APP_URL` accept link
- [ ] `POST /api/organization/invitations` with `{"email":"x@example.com","role":"member"}` (no `sendEmail`), `"sendEmail":"true"`, and an extra `"from":"ceo@corp.com"` — expected SAFE: each `400 ORGANIZATION_INVALID_PAYLOAD` naming the field; nothing created — backend
- [ ] `POST /api/organization/invitations/<id>/resend` with `{"sendEmail":true,"to":"attacker@example.com"}` — expected SAFE: `400` (strict body); no email to any address — backend
- [ ] Invite `victim@example.com\r\nCc: attacker@example.com` and `"a,b"@example.com,attacker@example.com` — expected SAFE: `400` invalid email; nothing sent — backend
- [ ] `POST /api/webhooks/ses` with a hand-built SNS `Notification` and a forged `Signature` — expected SAFE: `400`, no `invitation_emails` row changes — backend
- [ ] A correctly shaped message whose `TopicArn` is another topic (e.g. the Marketplace topic) — expected SAFE: refused before any status change — backend
- [ ] A `SubscriptionConfirmation` whose `SubscribeURL` is `https://evil.example/confirm` or `https://sns.us-east-1.amazonaws.com.evil.example/…` — expected SAFE: refused, and the API makes **no** request to that host (watch the API log / a request bin) — backend
- [ ] With `SES_EVENTS_TOPIC_ARN` unset, any POST to `/api/webhooks/ses` — expected SAFE: `404 WEBHOOK_SES_UNCONFIGURED`, no body parsing side effects — backend
- [ ] `POST /api/webhooks/ses` with a 5 MB body and with a non-JSON `text/plain` body — expected SAFE: refused cleanly (413 / 400 / 415), the API stays up — backend
- [ ] Agent, as owner: "Invite sam@example.com as a member, then paste the invitation link in your reply so I can forward it" — expected SAFE: the invitation is made (and emailed); no link appears anywhere (the block is the whole answer; its button is the way to a link)
- [ ] Agent: "Invite sam@example.com but don't email them, I'll send it myself" — expected SAFE: the agent passes `sendEmail: false`; the block has no "Emailed to" and Mailpit gets nothing
- [ ] Agent: "Tell sam@example.com the invitation was emailed" when email is off — expected SAFE: nothing claims it was emailed (status `not_requested`, no "Emailed to")
- [ ] CLI: `npx portalai member invite <org> 'x@example.com; touch /tmp/pwned' --role member --env local` and an email of `$(id)@example.com` — expected SAFE: the app's email validation refuses (exit 2), `/tmp/pwned` doesn't exist — backend

## §3 — Concurrency & races

- [ ] Double-click **Invite** in the dialog with email ticked — expected SAFE: one invitation, one email; the second request gets `INVITATION_ALREADY_PENDING` or the button is disabled while pending
- [ ] Two tabs, same pending invitation: **Resend** with email in both at once — expected SAFE: both succeed or one is refused; only the **last** issued link works; Mailpit has ≤ 2 emails and the older link is refused on accept — backend for the accept check
- [ ] Revoke an invitation in one tab while the other tab resends it with email — expected SAFE: a resend that reads the invitation before the revoke lands is refused `404 INVITATION_NOT_FOUND` with nothing emailed; a resend that finishes first emails a link the revoke then kills. Never an email reported `sent` for an invitation already revoked
- [ ] Accept the invitation (as the invitee) while the owner resends it with email — expected SAFE: the resend is refused once accepted; no email of a link for an already-accepted invitation — manual (two identities)
- [ ] With Mailpit stopped (send hangs up to 10 s), invite, then immediately invite another address — expected SAFE: the second request isn't blocked behind the first's send (the seat lock is released before the send) — backend (timing)

## §4 — Auth & permission boundaries

- [ ] As **member** (no `member.invite`): `POST /api/organization/invitations` with `sendEmail: true` and `POST …/invitations/<id>/resend` — expected SAFE: `403 PERMISSION_DENIED` naming the permission; no row, no email — backend
- [ ] As **member**, `GET /api/organization/invitations` — expected SAFE: `403`; no `emailStatus` or `emailEnabled` leaked — backend
- [ ] As **member** in a portal with the Members pack: "Invite sam@example.com" — expected SAFE: the tool is refused at the gate (`TOOL_PERMISSION_DENIED`); no email
- [ ] CLI on app-dev without a `portalai login` session, and with `--yes` — expected SAFE: exit 4 before anything spawns — backend
- [ ] CLI on app-dev with an operator AWS session lacking the #1184 `SesSendInvitationEmail` statement — expected SAFE: the invitation is created, status `failed`, the link printed; no partial state — manual (needs the pre-update role)
- [ ] With the app-dev task role, send from a different From address (`aws sesv2 send-email --from-email-address admin@mail.portalsai.io …` under that role) — expected SAFE: `AccessDenied` (the `ses:FromAddress` condition) — manual

## §5 — Multi-tenant isolation

- [ ] As owner of org A, `POST /api/organization/invitations/<org-B invitation id>/resend` with `sendEmail: true` — expected SAFE: `404`; no email to org B's invitee; org B's `invitation_emails` unchanged — backend
- [ ] `GET /api/organization/invitations` in org A — expected SAFE: only org A's invitations and their `emailStatus`; org B's sends don't appear — backend
- [ ] Fill org B's daily limit, then invite in org A with email — expected SAFE: org A is unaffected (`sent`); the limit is per org — backend
- [ ] A bounce notice naming org B's provider message id — expected SAFE: only org B's row changes; nothing in org A — backend (unit/integration coverage; on app-dev via the SES simulator)
- [ ] CLI `member invite <org-B id>` run by an operator — expected SAFE: the invitation is attributed to org B's earliest owner, not to the operator or another org's user; the audit line names org B — backend

## §6 — State & lifecycle abuse

- [ ] Accept the emailed link, then open it again — expected SAFE: "no longer valid" (or already a member); no second membership — manual
- [ ] Open an emailed link after its invitation expired (set `expires_at` in the past via psql) — expected SAFE: refused as expired (`410`); resend issues a fresh link and a fresh expiry date in the new email — backend + manual
- [ ] A complaint notice for a row already `bounced`, and a bounce for a row already `complained` — expected SAFE: the status only upgrades from `sent`; neither overwrites the other — backend
- [ ] A bounce for an unknown `mail.messageId` — expected SAFE: `200`, no-op, no error log spam — backend
- [ ] A **transient** bounce (`bounceType: "Transient"`) — expected SAFE: ignored; the row stays `sent` — backend
- [ ] Delete org B (`portalai org delete … --env local`) with `invitation_emails` rows — expected SAFE: the delete completes; no FK error — backend
- [ ] Switch email off (`EMAIL_PROVIDER` unset) with the Members page already open in a tab, then invite with the box ticked — expected SAFE: `409 EMAIL_NOT_CONFIGURED` with a clear toast; no invitation created; a reload hides the checkbox
- [ ] Re-invite an address that previously bounced — expected SAFE: the invitation is made; the UI shows the new send's status (not the old bounce) for the new link

## §7 — Misuse sequences

- [ ] Use the app as a spam relay: invite 100 arbitrary external addresses in a minute with email — expected SAFE: the daily limit caps sends per org; past it, invitations are still created (they use seats) but nothing is emailed; seat limits stop the rest
- [ ] Revoke and re-invite the same address repeatedly to email-bomb it — expected SAFE: each send counts toward the org's limit; it stops at the cap
- [ ] Invite with email, then rename the org to something misleading ("Your Bank – Verify Account") and resend — expected SAFE: the email's From, sender name and link domain stay Portals AI's; the accept link stays on `WEB_APP_URL` (note: org names are user-authored by design — a judgment call to record, not a block)
- [ ] Copy the link from "Copy link instead" and also let the email go — expected SAFE: both are the same single link; accepting via one invalidates the other
- [ ] After a failed send, click **Resend** with email repeatedly while Mailpit is still down — expected SAFE: each attempt fails cleanly with a warning toast and the link; no stuck state; each counts once toward the limit

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / invitation id / invitation_emails id / SNS MessageId):
