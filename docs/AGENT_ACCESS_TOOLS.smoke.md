# agent-access-tools — Smoke Suite

Smoke test for [#1161](https://github.com/EnterpriseBT/portal-ai/issues/1161):
- the agent's access tools no longer send raw database text to the model;
- parallel group set calls both succeed;
- undoing a share restores the access the person had.

**Branch under test:** `fix/1161-agent-access-tools` (PR [#1169](https://github.com/EnterpriseBT/portal-ai/pull/1169)).

Run **Preflight** once, then any section: each is independent after it. Steps without a tag are agent-walkable with `/smoke-walk`. Steps tagged `— manual` need a human, and `— backend` steps are an API, log or DB check outside the browser.

---

## Preflight

### Environment

- [ ] `git checkout fix/1161-agent-access-tools && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. Core's share contract, toolpack mirrors and Help content changed, and the API needs the rebuilt `dist`. There's no migration.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`). If the API was already running, restart it, since it doesn't reload a rebuilt core.

### Fixtures

- [ ] `npm run --workspace @portalai/e2e e2e:auth:all`, then `npm run --workspace @portalai/e2e e2e:seed -- --all-toolpacks`, so the `e2e-fixture` org has owner, admin and member identities and every station has every built-in pack (`rbac_management` and `view_management` included).
- [ ] Signed in as the **owner**, switched into `e2e-fixture`. Note the member's email (the `E2E_AUTH0_USERNAME_MEMBER` account): the prompts below call it "the member".
- [ ] Open a station in `e2e-fixture` (the Administrate station works). Its portal is where the prompts go.
- [ ] Settings → Access → Groups: create a group named **"Smoke 1161"** with no members. Custom RBAC is on for the fixture's tier.

### Reset between runs

- [ ] §1: set "Smoke 1161" back to no members (Groups → Smoke 1161 → remove everyone).
- [ ] §3: on station "Sales" (§3 creates it), open Share and set the member back to **Read**.
- [ ] Nothing else writes lasting state.

---

## §1 — Parallel group set calls (slices 1 and 2)

- [ ] In a new portal on the station, send: **"Set the Smoke 1161 group's members to me and the member, and set the member's groups to just Smoke 1161. Do both in one step."**
- [ ] The agent calls `group_set_members` and `member_set_groups` (two activity steps in the same turn), and **both** succeed: two change cards, neither an error.
- [ ] No tool result in the turn contains `insert into`, `Failed query` or `user_group`. Open each step's details in the activity list and search the page text.
- [ ] Settings → Access → Groups → Smoke 1161 lists exactly two members, you and the member, with no duplicate row for the member.
- [ ] `db:studio` → `user_group`: for the member and Smoke 1161 there is exactly **one** row with `deleted` empty. — backend

## §2 — A real refusal still reads the same (slice 1)

- [ ] In the same portal, send: **"Create a connector entity with key `contacts` on the Sandbox connector."** If the Sandbox connector already has a `contacts` entity, use that; otherwise send it twice.
- [ ] The second create is refused with a message naming the key: "An entity with key "contacts" already exists in this organization…". It is not "Failed to create entities" or a generic error.
- [ ] The step's result carries a code that isn't `TOOL_EXECUTION_FAILED` (`CONNECTOR_ENTITY_KEY_CONFLICT`, or the per-item refusal's message). — backend

## §3 — Undo a share restores the earlier access (slices 3 and 4)

- [ ] Create a station named **"Sales"** (Stations → New). Open Share on it and give **the member** **Read**.
- [ ] In a portal, send: **"Share the Sales station with <the member's email> at read-write."**
- [ ] The change card reads **Shared** · station **Sales** · with the member, and its line shows **"access: read-write · previously: read"**.
- [ ] Then send: **"Undo that."**
- [ ] The agent re-shares at **read**, a second "Shared" card showing "access: read · previously: read-write". It does **not** call `grant_revoke`: no "Revoked" card.
- [ ] Open Share on Sales: the member is listed with **Read**, not missing and not Read-write.
- [ ] Repeat with a fresh member share: remove the member's access to Sales, then send **"Share Sales with <the member> at read, then undo that."** This time the undo **revokes**: a "Revoked" card, and the member is no longer listed. Nothing was replaced, so revoking is the right undo.

## §4 — Views share the same way (slice 4)

- [ ] In a portal, send: **"Share the view <any curated view in the org> with <the member> at read."** If the org has no view, first ask: **"Create a curated view of the Sandbox connector's first entity named Smoke 1161 view."**
- [ ] Send: **"Now share it with them at read-write."** The card shows "access: read-write · previously: read".
- [ ] Send: **"Undo that."** The agent shares at **read** again, with no "Revoked" card, and the view's Share dialog lists the member at Read.

## §5 — The HTTP response and the OpenAPI document (slice 3)

- [ ] In the browser's DevTools Network tab, change the member's access on Sales from the web Share dialog (Read → Read-write). The `POST /api/grants` response's `payload.replaced` is `{ "access": "read" }`.
- [ ] Share Sales with someone who has no access yet. That response's `payload.replaced` is `null`.
- [ ] Open `http://localhost:3001/api/docs`, find the `ShareGrantResponse` schema: it lists `replaced`, an object with `access`, or null, and marks it required.
- [ ] `db:studio` → `audit_log`: the latest `grant.create` row for Sales has `metadata.replacedAccess` set to the access it replaced (`"read"` for the first step above), and `null` for the first share to someone new. — backend

## §6 — Help (slice 4)

- [ ] Open Help → Troubleshooting and search **"undo share"**. The entry **"I undid a share and the person lost access they already had"** is the first result.
- [ ] Its fix says to share again at the earlier access, mentions the card's "previously", and names the permission needed ("permission to share it"), not a role.

## §7 — Error & edge cases

- [ ] **A server failure never shows its text.** With the dev stack running, stop Postgres for a moment (`docker compose stop postgres`), send **"List the groups in this organization."**, then start it again (`docker compose start postgres`).
  - The agent reports a generic failure ("The access operation failed."), and the step's code is `TOOL_EXECUTION_FAILED`.
  - Nothing in the transcript mentions a connection or SQL.
  - The API log has a `tool failed` line with `tool: "group_list"` and the original error. — manual
- [ ] **Simultaneous shares.** From two browser tabs, set the member's access on Sales to Read in one and Read-write in the other, as close together as you can.
  - Share on Sales lists the member once, at whichever change landed last.
  - `db:studio` → `permission_grants` shows only that share's rows for the member on Sales: one `read`, or `read` + `write`, never both sets. — manual

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro (exact prompt or click) · Identifiers (org, station, portal, grant or group ids):
