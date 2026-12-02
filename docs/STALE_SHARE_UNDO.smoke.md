# stale-share-undo — Smoke Suite

Smoke test for [#1173](https://github.com/EnterpriseBT/portal-ai/issues/1173). When the agent undoes a share, it now only restores access if that share is still in place. If someone changed or removed the share since, the server refuses, nothing is written, and the agent says what the access is now.

**Branch under test:** `fix/1173-stale-share-undo` (PR [#1185](https://github.com/EnterpriseBT/portal-ai/pull/1185)).

Run **Preflight** once, then any section; each section is independent after it. Steps without a tag are agent-walkable with `/smoke-walk`. Steps tagged `— manual` need a human, and `— backend` steps are API, log or DB checks outside the browser.

---

## Preflight

### Environment

- [ ] `git checkout fix/1173-stale-share-undo && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. The share contract, tool copies and Help content changed, and the API reads core's built output. There is no migration.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`). If the API was already running, restart it, since it doesn't reload a rebuilt core.

### Fixtures

- [ ] Signed in as the **owner** in `e2e-fixture` (`npm run --workspace @portalai/e2e e2e:auth:all`, then `e2e:seed -- --all-toolpacks` if the org lacks the Access & Roles or Curated Views pack). "The member" below is the `E2E_AUTH0_USERNAME_MEMBER` account.
- [ ] A station named **Sales**, owned by you. Use an existing one or create it: Stations → New.
- [ ] A curated view named **Smoke 1173 view**. If it doesn't exist, ask in a portal: **"Create a curated view of the Sandbox connector's first entity named Smoke 1173 view."**
- [ ] **Each section starts in a fresh portal** (Administrate station → Launch Portal). The agent trusts its own earlier turns over changes made in the Share dialog between prompts, so a reused portal can mislead the walk.

### Reset between runs

- [ ] On Sales and on Smoke 1173 view: Share → set the member back to **Read**, and remove any other shares the walk added.

---

## §1 — An undo that still applies restores the earlier access

- [ ] With the member at **Read** on Sales, send: **"Share the Sales station with <the member's email> at read-write."** The card reads "access: read-write · previously: read".
- [ ] Send: **"Undo that."**
  - The agent re-shares at **read**: a second card reads "access: read · previously: read-write".
  - There is no error card.
- [ ] Open Share on Sales: the member is listed at **Read**.
- [ ] `db:studio` → `portal_messages` for this portal: the undo's `grant_share` tool call has `"expectedAccess": "read-write"`, and the first share's call has no `expectedAccess`. — backend

## §2 — A stale undo is refused, and nothing changes

- [ ] With the member at **Read** on Sales, send: **"Share the Sales station with <the member's email> at read-write."**
- [ ] In the browser (not the portal), open Share on Sales and **remove the member** (the revoke button on their row).
- [ ] Back in the portal, send: **"Undo that."**
  - The agent doesn't share again.
  - The step's result reads "<the member's email>'s access changed since: they now have no access, not read-write access. Nothing was changed."
  - The agent tells you the share changed (access is now none) and doesn't retry or look the share up again.
- [ ] Open Share on Sales: the member is **not listed**. The removal stood.
- [ ] `db:studio` → `audit_log`: no `grant.create` row for Sales after the removal (the refused undo wrote nothing). — backend

## §3 — Ordinary shares are unchanged

- [ ] With the member at **Read**, in a fresh portal send: **"Share Sales with <the member's email> at read-write."**
  - It succeeds: "access: read-write · previously: read".
  - In `portal_messages`, the call has **no** `expectedAccess`. — backend
- [ ] In the web Share dialog on Sales, set the member to **Read** and click Share. In DevTools → Network, `POST /api/grants` returns 200 with `replaced: {"access":"read-write"}`. The request body has no `expectedAccess`.

## §4 — Views: re-share and stop-sharing undos are both conditional

- [ ] With the member at **Read** on Smoke 1173 view, send: **"Share the view Smoke 1173 view with <the member's email> at read-write."** Then, in the view's Share dialog, set the member to **Read** yourself.
- [ ] Send: **"Undo that."**
  - The undo is refused with "…now have read access, not read-write access. Nothing was changed."
  - The dialog still shows the member at Read.
- [ ] Remove the member's share on the view. In a fresh portal, send: **"Share Smoke 1173 view with <the member's email> at read."** (replaced: null). Then, in the dialog, set them to **Read & write**.
- [ ] Send: **"Undo that."**
  - The stop-sharing undo (`curated_view_share` with access "none") is refused with "…now have read-write access, not read access."
  - The member keeps Read & write.
- [ ] Set the member back to Read through the dialog. In a fresh portal, send: **"Share Smoke 1173 view with <the member's email> at read-write, then undo that."**
  - The undo applies, back to read, with no refusal.

## §5 — The API contract

- [ ] Open `http://localhost:3001/api/docs/spec`. `components.schemas.ShareGrantRequest.properties.expectedAccess` is an enum of `read`, `read-write`, `none`, with a description starting "Only when undoing:", and it isn't in `required`.
- [ ] `POST /api/grants` on Sales with `"expectedAccess": "read-write"` while the member is at Read returns `409`:
  - `code: "GRANT_SHARE_CHANGED"`;
  - `details: {"currentAccess":"read"}`;
  - the member's access is unchanged.

  Send it from the browser console with the session token, or from any API client. — backend
- [ ] Two such requests at once, both `"expectedAccess": "read"` and both `access: "read-write"`, with the member at Read: one returns 200 and the other 409 with `currentAccess: "read-write"`. — backend

## §6 — Help

- [ ] Help → Troubleshooting → search **"undo share refused"**. The first result is **"The assistant wouldn't undo a share"**.
- [ ] Its fix says to open Share and set the access there, and names the permission needed ("permission to share it"), not a role.

## §7 — Error & edge cases

- [ ] **A user from another org gets no name.** Take a user id from another local org (`db:studio` → `organization_users`, any org other than `e2e-fixture`). In a portal, send: **"Stop sharing Smoke 1173 view with the user whose id is <that id>, but only if they have read access. Use that id exactly."**
  - The refusal reads "That user's access changed since: …".
  - No email appears anywhere in the portal.
  - A made-up id gets the identical message. — backend
- [ ] **Stopping a share for someone who left the org.** Share the view with a member, remove them from the org, then ask the agent to stop sharing the view with them. It succeeds and names them by email. — manual (removing the e2e member breaks the fixture; use a throwaway member)

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro (exact prompt or request) · Identifiers (org, station, view, portal, grant ids):
