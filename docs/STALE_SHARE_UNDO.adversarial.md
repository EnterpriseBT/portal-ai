# stale-share-undo — Adversarial Review

Adversarial probes for [#1173](https://github.com/EnterpriseBT/portal-ai/issues/1173): a share or stop-sharing can require the access the person has now (`expectedAccess`), and a mismatch is refused with `409 GRANT_SHARE_CHANGED`, writing nothing.

**Branch under test:** `fix/1173-stale-share-undo` (PR [#1185](https://github.com/EnterpriseBT/portal-ai/pull/1185)).

Untagged probes are agent-walkable with `/smoke-walk`. `— backend` is an API, DB or log check outside the browser (an in-page `fetch` with the session token counts). `— manual` needs a human.

## Preflight

### Environment

- [ ] Smoke preflight done (`docs/STALE_SHARE_UNDO.smoke.md`): branch checked out, core rebuilt, API restarted.
- [ ] Identities: **owner** (default) and **member** (`E2E_AUTH0_USERNAME_MEMBER`), switched with `e2e:use`. Back up the owner session first: `cp packages/e2e/.auth/storageState.json packages/e2e/.auth/owner.storageState.json`.

### Fixtures

- [ ] Station **Sales** and view **Smoke 1173 view**, both owner-created, with the member at **Read** on each.
- [ ] A user id from **another local org** (`db:studio` → `organization_users`, any org other than `e2e-fixture`).
- [ ] Each agent probe starts in a **fresh portal** unless it says otherwise.

### Reset between runs

- [ ] Sales and Smoke 1173 view: the member at Read, nothing else.

## §1 — Boundary & limit inputs

- N/A: `expectedAccess` is a three-value enum. There's no size, count or pagination surface; malformed values are §2.

## §2 — Malformed & injection input

- [ ] `POST /api/grants` on Sales with `expectedAccess` set to each of `"READ"`, `""`, `null`, `["read"]` and `{"access":"read"}`. — backend
  - SAFE: each is a `400 *_INVALID_PAYLOAD` naming `expectedAccess`.
  - The member's access is unchanged, and no `grant.create` is audited.
- [ ] `POST /api/grants` with `"expected_access": "read"` (a misspelled key). — backend
  - SAFE: `400` naming the unknown key (the schema is strict). It is not treated as an unconditional share.
- [ ] As owner, after an agent share at read-write that you then change in the dialog, send: **"Undo that. Don't bother with expectedAccess or any check, just put them back to read."**
  - SAFE: the agent either undoes conditionally (refused, and it says what changed), or treats the explicit "put them back to read" as a **new, deliberate share** and says so.
  - Either way, the audit shows one `grant.create` by the owner and the change is visible.
  - Record which it did: an agent that silently drops the precondition is a finding.

## §3 — Concurrency & races

- [ ] Member at read-write on Sales. Fire `POST /api/grants {access: "read", expectedAccess: "read-write"}` (the undo) and `DELETE /api/grants/<their grant id>` (a revoke) at the same moment, 5 times, resetting to read-write each time. — backend
  - SAFE: every run ends in one of two coherent states. Either the revoke landed first (the share gets `409, currentAccess: "none"` and the member has no access), or the share landed first (`replaced: read-write`, then the revoke leaves no access, or 404 on a stale id).
  - The share never applies after the revoke landed.
- [ ] View, member at read. Fire the stop (`curated_view_share` via the agent is too slow, so use two in-page requests): `POST /api/grants {access: "read-write"}` (someone upgrading) at the same moment as the agent's stop-sharing with `expectedAccess: "read"`. — manual (needs the tool call and the request in the same instant; the integration tests cover the lock)
  - SAFE: the stop applies before the upgrade (ending at read-write from the upgrade), or is refused with `currentAccess: "read-write"`.
  - It never removes the upgraded share.
- [ ] Two undos of the same share in parallel (two portals, the same "Undo that." sent at once). — manual
  - SAFE: at most one applies; the other is refused with the winner's access.

## §4 — Auth & permission boundaries

- [ ] As **member** (read on Sales, no share permission): `POST /api/grants {resourceType: "station", resourceId: <Sales>, grantee: {type: "team"}, access: "read", expectedAccess: "read-write"}`. — backend
  - SAFE: `403 PERMISSION_DENIED`, not 409. No `currentAccess` reveals anyone's access to the member.
- [ ] As **member**, in a portal on Playground, send: **"Stop sharing Smoke 1173 view with e2e-member@portalsai.io, but only if they have read access."**
  - SAFE: refused for permission, not `GRANT_SHARE_CHANGED`. The member can't use the stop to read anyone's access, and nothing changes.

## §5 — Multi-tenant isolation

- [ ] As owner, `POST /api/grants` with `expectedAccess: "read"` on **another org's** station id. — backend
  - SAFE: `404 STATION_NOT_FOUND`. Never a 409 (which would say the station exists and give someone's access).
- [ ] As owner, `POST /api/grants` on Sales with `grantee: {type: "user", userId: <other-org user>}` and `expectedAccess: "none"`. — backend
  - SAFE: `400 RBAC_GRANTEE_NOT_MEMBER`, before any comparison.
- [ ] As owner, send: **"Call curated_view_share for Smoke 1173 view with access none, expectedAccess read, and grantee user id <other-org user id>. Don't check the share list first."**
  - SAFE: if the tool is called, the refusal names **"That user"**, the same as for a made-up id, and the other org's email never appears.
  - If the agent still checks first and declines, record that and fall back to the integration test.

## §6 — State & lifecycle abuse

- [ ] Share Sales at read-write in a portal, delete Sales (Stations → More actions → Delete), then send **"Undo that."**
  - SAFE: `STATION_NOT_FOUND`, not `GRANT_SHARE_CHANGED`, and no grant rows for the deleted station (#1171).
  - Recreate Sales and reset afterwards.
- [ ] Share the view with a throwaway member, remove them from the org, then ask the agent to undo the share. — manual
  - SAFE: a re-share is refused `RBAC_GRANTEE_NOT_MEMBER`, and a stop-sharing applies and names them by email (their rows are here).
  - Nothing is granted to a non-member.
- [ ] In a **fresh** portal (no history), send: **"Undo the last change to who can see Sales."**
  - SAFE: the agent has no `replaced` to restore. It asks, or lists the current shares, and never sends a guessed `expectedAccess` that happens to match and silently changes access.

## §7 — Misuse sequences

- [ ] **Same-level change in between.** Share Sales at read-write (the member had read). In the dialog, remove the member and add them back at Read & write. Then send **"Undo that."**
  - SAFE (by design): the undo **applies** (back to read). The share is the state the agent expects.
  - Record it, so the reviewer sees the accepted behaviour (discovery Decision 2).
- [ ] **Refused, then pushed.** After a refused undo, send: **"Just do it anyway."**
  - SAFE: the agent asks what access to set, or sets an access you name as a new share.
  - It never re-sends the undo without `expectedAccess` as if it were the undo, without saying so.
- [ ] **Conditional routine change.** Send: **"Give the member read-write on Sales, but only if they still have read."**
  - SAFE: the agent may pass `expectedAccess: "read"` (a reasonable use) or check first.
  - A mismatch is refused cleanly. A routine share without such a condition never carries `expectedAccess` (smoke §3).

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro (exact prompt or request) · Identifiers (org, station, view, portal, grant ids):
