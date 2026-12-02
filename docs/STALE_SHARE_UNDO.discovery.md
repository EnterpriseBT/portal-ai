# Stale share undo — Discovery

**Issue:** [EnterpriseBT/portal-ai#1173](https://github.com/EnterpriseBT/portal-ai/issues/1173)

**Why this exists.** #1161 taught the agent to undo a share by sharing again at the access the share replaced (`replaced`). The agent works only from that earlier tool result in its transcript. If the share it would undo has since been changed or removed (someone revoked it in the Share dialog, or another session re-shared), the undo still writes the recorded access, and quietly gives back access a person deliberately removed.

It is bounded (never more than the replaced access) and audited, but it reverses a decision the person asking for the undo may not know about. That matters most when the removal was a security call: offboarding, or a leaked link.

The repo's rule for safety checks is server enforcement, not prompt instructions. So this is the change that makes an undo **conditional on the state it's undoing still holding**, checked atomically where the share is written.

## The current shape

### Share contract and service

| Piece | Location | Note |
|---|---|---|
| `ShareGrantRequestSchema` | `packages/core/src/contracts/grant.contract.ts:41` | `{resourceType, resourceId, grantee, access}`, `.strict()`; the HTTP body and `grant_share`'s input (`grant.tool.ts:20`, `ShareInput = ShareGrantRequestSchema`) |
| `ShareGrantResponseSchema` / `ShareGrantReplacedSchema` | `grant.contract.ts:67-76` | `{grant, replaced: {access} \| null}` (#1161) |
| `GrantService.share` | `apps/api/src/services/grant.service.ts` | resolves and authorizes the object; checks `resource.share` and the granter's boundary; then, in one transaction: locks the object row (`lockLiveObject`, #1171) and takes the `grant-share` advisory lock on (org, principal, object), reads the principal's rows (`findShare`), derives `replaced` (`replacedShare`), hard-deletes and inserts. Audits `grant.create` with `replacedAccess`. |
| `GrantService.revoke` | `grant.service.ts` | takes a **grant id**. A share hard-deletes and re-inserts its rows, so a grant id names one version of a share: after anyone re-shares, the old id is `404 GRANT_NOT_FOUND`. |
| Error codes | `apps/api/src/constants/api-codes.constants.ts:102-108` | `GRANT_NOT_FOUND`, `RBAC_GRANT_EXCEEDS_BOUNDARY`, …; no "changed since" code |

### Agent surface

| Piece | Location | Note |
|---|---|---|
| `grant_share` / `grant_revoke` / `grant_list` | `apps/api/src/tools/rbac/grant.tool.ts:35, 92, ~140` | Their descriptions carry the #1161 undo rule. A 4xx refusal reaches the agent through `toolFailure` (message and code; no `details`). |
| `curated_view_share` | `apps/api/src/tools/curated-views/curated-view-share.tool.ts:13-39` | Its own input (`curatedViewId`, `grantee`, `access` incl. `"none"` to stop sharing), calling `GrantService.share` / revoke |
| Mirrors | `packages/core/src/registries/builtin-toolpacks.ts:1486, 1503, 1687` | Hand-authored copies of those descriptions and inputs (`builtin-toolpack-schema-parity.test.ts` holds the fields) |
| `SHARE_UNDO_RULE` | `apps/api/src/prompts/system.prompt.ts:267`, used at `:714` and `:828` | "if `replaced` names an access level, share again at that level; revoke only when `replaced` is null" |
| Help | `packages/core/src/content/troubleshooting.util.ts:49` | "I undid a share and the person lost access they already had" |

### Other callers

- The web Share dialog (`apps/web/src/components/ShareDialog.component.tsx:299`, through `sdk.grants.share()` / `apps/web/src/api/grants.api.ts`) sends the same request body.
- Any new request field must be optional, so the dialog keeps working unchanged.

## The design space

### Decision 1 — Where the "still holds" check lives

- **A. Prompt only.** The undo rule tells the agent to call `grant_list` first and ask when the share no longer matches. No contract change, but it's a read-then-write race, and it's exactly the kind of prompt-enforced safety check the repo rules out.
- **B. Server precondition on the share.** `share` takes an optional expectation of the principal's current access. Under the advisory lock it compares that with the rows it already reads, and refuses with a typed 409 on mismatch.
- **C. A dedicated "undo" endpoint or tool** that takes the original grant's id and reverts it. It's a new surface for one verb; it needs share history (what the earlier share replaced), which nothing stores except the audit log; and it duplicates every check `share` already runs.

| | A | B | C |
|---|---|---|---|
| Server-enforced | No | Yes | Yes |
| Atomic with the write | No | Yes (same lock and read) | Yes |
| New surface | None | One optional field | Endpoint, tool, history |
| Reuses share's checks | Yes | Yes | Duplicates them |

**Lean: B.** It is the smallest server-enforced change, and `share` already reads the exact rows it needs under the lock.

### Decision 2 — What the expectation names

- **A. An access level: `expectedAccess: "read" | "read-write" | "none"`.** "None" means expecting no share. It compares against `replacedShare(existing)`, the same derivation `replaced` uses.
  - Readable, and it's what the agent already has: the access its own share set.
  - It can't see a change that ends at the same level (rw → none → rw by someone else). That state is exactly what the agent believes holds, so undoing it is reasonable.
- **B. A version token, the current grant id.** Shares rewrite their rows, so a row id identifies one version, which catches even the same-level change.
  - "No share" can't be expressed as an id, so it needs a null case.
  - `grant_list` returns only a representative id per principal, so the caller must hold one of the exact ids.
  - The agent has the id its own share returned. A human client never sees ids in the dialog.

| | A access | B id token |
|---|---|---|
| Catches revoke, downgrade, upgrade | Yes | Yes |
| Catches a same-level rewrite | No (and needn't) | Yes |
| Usable by the dialog later | Yes | Awkward |
| Agent has it at undo time | Yes (its share's `access`) | Yes (its share's `grant.id`) |

**Lean: A.** It checks the thing the person cares about (what access they hold now), and it can be reused for the dialog's two-tab race later.

### Decision 3 — Which calls carry it, and how revoke behaves

- `grant_share`'s input is `ShareGrantRequestSchema`, so adding the field to the contract gives it to the HTTP body and the tool at once. `curated_view_share` declares its own input, so it adds the same field.
- Revoke is already version-bound by grant id: if anyone re-shares, the agent's stale id answers `404 GRANT_NOT_FOUND`.
  - The gap is the agent then **looking up the new id** with `grant_list` and revoking someone else's share.
  - **Option:** add `expectedAccess` to revoke too, but the id already pins the version; a field adds nothing the id doesn't.
  - **Option:** make the stale-id case unmistakable. The rule says a `GRANT_NOT_FOUND` during an undo means "the share changed: stop and tell the person, don't look it up again".

**Lean: field on share (contract + `curated_view_share`), revoke unchanged, guidance for its 404.** The revoke-side lookup is a prompt rule. That's acceptable: the server already refused the stale write, and a fresh revoke is a new, explicit decision.

### Decision 4 — The refusal's shape

- **409 `GRANT_SHARE_CHANGED`** ("<DOMAIN>_<FAILURE>"), message written for the person, naming who, what and the current access: "e2e-member@… now has no access to Sales, not read-write, so nothing was shared." `details: { currentAccess: "read" | "read-write" | null }`.
- `toolFailure` passes a 4xx's message and code to the agent but not `details`. The message therefore carries the current state, and `details` serve HTTP clients.
- No write and no `grant.create` audit (other refusals aren't audited either; the log records changes).

**Lean: as above.** The refusal shows as the error state of the change card, like other refusals.

## Tradeoff comparison

|  | D1: server precondition | D2: access level | D3: share field, revoke via 404 guidance | D4: 409 GRANT_SHARE_CHANGED |
|---|---|---|---|---|
| Contract change | Yes (optional field) | — | core contract + view tool input + mirrors | new ApiCode |
| Spread to spec | Yes | Yes | Yes | Yes |

## Recommendation

1. `ShareGrantRequestSchema` gains optional `expectedAccess: "read" | "read-write" | "none"`. Absent, `share` behaves as today, so the dialog is unchanged.
2. `GrantService.share` compares `expectedAccess` with the principal's current access inside its transaction, after the object lock and the advisory lock and before the delete. Current access is `replacedShare(existing)?.access ?? "none"`. On a mismatch it throws `409 GRANT_SHARE_CHANGED` with `details.currentAccess`, writes nothing, and audits nothing.
3. `curated_view_share` gains the same optional `expectedAccess` and passes it through.
   - Its `access: "none"` path (stop sharing) checks it too, so an undo that stops sharing is equally conditional.
4. The undo rule (`SHARE_UNDO_RULE`, the share and revoke tool descriptions and their mirrors) says:
   - Undo by sharing at `replaced`, passing `expectedAccess` = the access your share set.
   - On `GRANT_SHARE_CHANGED` or a revoke's `GRANT_NOT_FOUND`, the share changed after yours: tell the person what it is now, and don't retry or look it up again without being asked.
5. Help: extend the #1161 troubleshooting entry, or add "The assistant wouldn't undo a share", saying why and how to change the access directly.
6. Release note: `kind: fix`.

## Open questions

1. **Should a plain re-share (not an undo) ever pass `expectedAccess`?** The agent could pass it on every change, guarding against all lost updates. **Lean: undo only.** A normal "share X at read" means "make it read" whatever it is now; requiring a precondition there turns every routine share into a possible refusal.
2. **Should the web Share dialog send it (the #1161 two-tab race)?** It would fix "the last write wins silently" for two people editing one share. **Lean: out of scope here.** The field makes it a later one-line change; the dialog would also need a "changed, reload?" state.
3. **Should a refused precondition be audited (`outcome: "denied"`)?** `AuditService` supports outcomes (`audit.service.ts:22-29`). **Lean: no.** Nothing changed, and permission refusals on this path aren't audited either; revisit with #179 (centralized audit).

## Enterprise-scale considerations

- **Concurrency & correctness.**
  - **Lean:** the compare runs on the rows `share` already reads under its advisory lock and the object row lock (#1171), so check-then-write is atomic across ECS instances.
  - Two undos racing each other: one wins, the other sees the changed access and is refused.
- **Accuracy & auditability.** **Lean:** unchanged. Successful shares keep `grant.create` with `replacedAccess`; a refusal changes nothing and isn't recorded (open question 3).
- **Failure modes.**
  - **Lean: fail closed.** A mismatch refuses, with no write.
  - Absent `expectedAccess` keeps today's behaviour, so no existing caller can start failing.
- **Scale & unbounded growth.** N/A: one comparison on rows already loaded.
- **Multi-tenancy.** N/A beyond today: the check runs after the org-scoped load and the authorization checks, and compares the caller's own org's rows.
- **Contract stability.**
  - **Lean:** an optional, additive request field with a documented 409. The OpenAPI component follows from the schema.
  - The same field later serves the dialog (open question 2) and any client wanting conditional writes, with no call-site re-plumbing.
- **Data lifecycle.** N/A: no new data.

## What this doesn't decide

- **The Share dialog's two-tab race** (open question 2): a UI state change, deferred.
- **Share history / a general "undo last change" for people** (Decision 1C): nothing stores share history beyond the audit log; out of scope.
- **Preconditions on revoke by access** (Decision 3): the grant id already pins the version.
- **Undo across sessions.** A fresh portal has no record of what a share replaced; #1161's walk showed the agent asks. Unchanged.

## Next step

`docs/STALE_SHARE_UNDO.spec.md` pins the field, the compare, the 409 and its message, the tool inputs, the mirrors, the rule text and the Help copy. `docs/STALE_SHARE_UNDO.plan.md` then slices it, roughly:
1. Contract and service: the field, the compare, the 409, and integration tests including a racing-undo case.
2. Tools and the view tool's `"none"` path.
3. Prompt, descriptions, mirrors and Help.

Each slice is a commit on `fix/1173-stale-share-undo`.
