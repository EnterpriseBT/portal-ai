# Agent access tools: raw SQL in tool results, and share-then-undo — Discovery

**Issue:** [EnterpriseBT/portal-ai#1161](https://github.com/EnterpriseBT/portal-ai/issues/1161)

**Why this exists.** The #1156 adversarial walk found two bugs in the agent's access tools, and both reproduce on `main`.

**1. Raw SQL reaches the model.** The agent called `group_set_members` and `member_set_groups` in the same step. One of them collided on `user_group`'s unique index, and the tool returned the database error verbatim: the full `insert into "user_group" …` statement went to the model and into the stored transcript. Two faults combine:
- the set writes don't tolerate a row that already exists;
- the rbac tools' error wrapper hands any unexpected error's text straight to the agent. That breaks #687's rule that a server failure's text never reaches a client.

**2. "Undo" removes access the person already had.** A member held **read** on a station. The agent shared it at **read-write**, then "undid" that by revoking the grant id it got back. The member ended with **no** access. `GrantService.share` replaces a principal's existing share, and nothing told the agent what it replaced, so the obvious undo destroyed the earlier access silently.

This ticket closes both: tool errors that never carry internals, set writes that are safe under concurrency, and a share result that tells the agent, and the person reading the card, what an undo has to put back.

## The current shape

### The error path for agent tools

| Piece | Location | Behaviour |
|---|---|---|
| `runRbac` | `apps/api/src/tools/rbac/rbac-tool.util.ts:45-62` | A 403 is re-thrown to the permission gate (`:51`). A 5xx `ApiError` returns `{error:"Internal server error"}` with nothing logged (`:54-56`, #847). Another `ApiError` returns `{error, code}` (`:57`). **Any non-`ApiError` returns `err.message`** (`:58-60`), which is the leak. No path logs. |
| Users of `runRbac` | `apps/api/src/tools/rbac/*` | All 24 rbac tools: members and invitations, roles, policies, groups, grants |
| Same catch-all in other packs | `connector-entity-delete.tool.ts:120`, `entity-record-create.tool.ts:258`, `entity-record-delete.tool.ts:125`, `connector-entity-update.tool.ts:108`, `field-mapping-create.tool.ts:282`, `transform-entity-records.tool.ts:686` | `err.message ?? …` returned to the agent |
| Correct precedent | `apps/api/src/tools/curated-views/curated-view-tool.util.ts:39-85` (`runViewTool`) | A 4xx passes through with its code. A 5xx or unexpected error is logged (`:78`) and answered with a generic coded message. |
| Generic thrown-error path | `apps/api/src/services/portal.service.ts:462-513` (`handleToolError`) | Already safe: logs, and stores `TOOL_EXECUTION_FAILED` / "The tool failed while running." (#846, #687). A tool that catches its own error bypasses it. |
| HTTP side | `services/http.service.ts:61-81`, `app.ts:284-289` | A 500's message is replaced by `INTERNAL_ERROR_MESSAGE` and the original logged. |

### Group membership set writes

| Piece | Location | Note |
|---|---|---|
| `GroupService.setMembers` / `setGroupsForUser` | `apps/api/src/services/group.service.ts:333-354`, `:357-395` | Gate, validate, then a default-isolation transaction calling the repository |
| `setGroupMembers` / `setUserGroups` | `apps/api/src/db/repositories/user-groups.repository.ts:90-119`, `:122-155` | Each reads the live rows, soft-deletes the removed ones, and inserts the added ones with a plain `createMany`. No conflict handling, no lock. The comment at `:88-89` says a re-add is a no-op; it throws. |
| `user_group` | `apps/api/src/db/schema/user-group.table.ts:14-34` | Partial unique index `user_group_unique (user_id, group_id) WHERE deleted IS NULL` |
| Precedent | `apps/api/src/db/repositories/entity-tag-assignments.repository.ts:201-209` | `onConflictDoNothing` against a partial unique index, restating `deleted IS NULL`. Also `favorites.repository.ts:91`, `station-views.repository.ts:92`. |

Under READ COMMITTED, the group-centric and member-centric calls each read a snapshot without the pair, and both insert it. The second insert fails.

### Shares

| Piece | Location | Note |
|---|---|---|
| `GrantService.share` | `apps/api/src/services/grant.service.ts:131-213` | Set-the-share semantics: in one transaction it hard-deletes the principal's rows on the object, then inserts the new verb rows (`:176-189`). Returns `GrantView` (`:206-212`; contract `packages/core/src/contracts/grant.contract.ts:54-66`). **The previous access is discarded and not reported**, not even in the audit metadata. |
| `GrantService.revoke` | `grant.service.ts:262-306` | By grant id, hard-deletes **every** row the principal holds on that object (`permission-grants.repository.ts:137`) |
| `permission_grants` | `apps/api/src/db/schema/permission-grants.table.ts:22-75` | One row per verb; no unique index; hard-deleted, so there is no history to restore from |
| Callers of `share` | `tools/rbac/grant.tool.ts:48`, `tools/curated-views/curated-view-share.tool.ts:59` (its `access:"none"` revokes through `list` + `revoke`, `:79-89`), `routes/grant.router.ts:89` | |
| `grant_share` | `grant.tool.ts:31-70` | Returns `{success, operation:"shared", …, grant}`, the `grant` kept "for grant_revoke" (`:64`), which invites the bad undo. The description (`:35`) doesn't mention replacement. |
| `grant_revoke` | `grant.tool.ts:72-118` | Input `{grantId}`, "from grant_list" |
| Mirror + card | `packages/core/src/registries/builtin-toolpacks.ts:1486-1525`, `:2185-2196`; `packages/core/src/ui/MutationResultBlock.tsx` | `resultKind: "mutation-result"` through `rbacWrite()`. The card shows "Shared" / "Revoked". |
| System prompt | `apps/api/src/prompts/system.prompt.ts:681-698`, `:777-839`, `:1736-1743` | Covers finding ids, set semantics and the change card. **Nothing on undoing a share, or on a share replacing the earlier one.** |

### Tests

- `apps/api/src/__tests__/tools/rbac/rbac-tools.test.ts`: **`:160-167` asserts the leak** (`"connection reset"` passes through); `:145-158` covers the 5xx case.
- Integration:
  - `__integration__/tools/rbac-tools.integration.test.ts`;
  - `__integration__/routes/grant.router.integration.test.ts` ("re-sharing read replaces them" `:238`; revoke `:408`);
  - `__integration__/db/repositories/groups.repository.integration.test.ts`, which doesn't cover the two set methods.
- Cards: `tools/rbac-mutation-results.test.ts`; `packages/core/src/__tests__/ui/MutationResultBlock.test.tsx`.
- Contract surfaces: `builtin-toolpack-schema-parity.test.ts`, `packages/core/src/__tests__/registries/builtin-toolpacks.test.ts`, `__tests__/prompts/system.prompt.test.ts`.

## The design space

### Decision 1 — Where to stop internals reaching the agent

- **A. Fix `runRbac` only.** Log, and answer an unexpected error like a 500. This fixes the reported path; six other tools keep the same catch-all.
- **B. One shared helper for every tool that catches its own errors.** Move `runViewTool`'s handling into one function (log the original; a non-`ApiError` or 5xx returns a generic coded message; a 4xx passes through). Use it in `runRbac`, the six data-plane tools and the tag util. Add a guard test that fails on a tool returning an unexpected error's `.message`.
- **C. Stop catching in tools.** Let unexpected errors throw to `handleToolError`, which is already safe. That changes each tool's result shape from a typed `{error}` to a thrown failure, and some tools rely on returning a typed error to the agent.

| | A | B | C |
|---|---|---|---|
| Closes the reported leak | Yes | Yes | Yes |
| Closes the same leak elsewhere | No | Yes | Yes |
| Keeps typed tool results | Yes | Yes | No |
| Stops it coming back | No | Yes (guard) | Partly |

**Lean: B.** It's the same bug in seven places with one correct precedent already in the codebase. A shared helper plus a guard keeps a new tool from reintroducing it, which is how #687 is enforced on the HTTP side.

### Decision 2 — Making the set writes concurrency-safe

- **A. Tolerate the existing row.** The insert uses `onConflictDoNothing` on `(user_id, group_id) WHERE deleted IS NULL`, as `entity-tag-assignments` does. Two calls adding the same pair both succeed.
- **B. Serialize the writes.** Take an advisory lock before reading. The two calls key on different things (a group vs a user), so one lock key can't cover both unless it is org-wide, which serializes every membership change in an org.
- **C. SERIALIZABLE isolation plus retry.** Correct, but heavy, and it needs retry plumbing in two services.

| | A | B | C |
|---|---|---|---|
| Fixes the collision | Yes | Yes | Yes |
| Cost | One clause, a known pattern | Org-wide lock or two-key ordering | Retries and isolation changes |
| Concurrent calls wanting different end states | Last writer wins | Serialized, still last writer wins | Same |

**Lean: A.** The failure is two calls adding the *same* pair, which is an idempotent intent; tolerating the row fixes it with an existing pattern. When concurrent calls want *different* end states, the later write wins under any option, which is the expected meaning of "set". Fix the wrong comment at `:88-89` too.

### Decision 3 — Making a share undoable

- **A. Report what was replaced.** `share` returns `replaced: { access: "read" | "read-write" } | null` with the grant. `grant_share` and `curated_view_share` surface it. The descriptions and the system prompt say a share replaces the principal's earlier share, and that undoing one which replaced earlier access means re-sharing at that level; only when `replaced` is null is the undo a revoke. The card shows the replacement ("Shared read-write with Sam · was read").
- **B. Server-side restore.** Keep a history of replaced shares and give `grant_revoke` (or a new `grant_restore`) a "put back what was there" path. Grants are hard-deleted with no history, so this needs a new table or soft-delete, and a decision about how far back an undo reaches.
- **C. Make shares additive.** Change the contract so a share adds rather than replaces. That breaks the intended one-share-per-principal-per-object model and every caller, including the HTTP route the web UI uses.

| | A | B | C |
|---|---|---|---|
| Fixes the reported undo | Yes, the agent restores the prior level | Yes, the server restores it | Yes |
| Contract change | Adds an optional `replaced` field | New history plus an endpoint or tool | Changes share semantics |
| Visible to the person | Yes, on the card | Only if the card says so | — |
| Size | Small | Large | Large, breaking |

**Lean: A.** The information exists at the moment of replacement and is simply thrown away. Returning it, saying it on the card and teaching the undo fixes the bug without new storage, and leaves room for B later if a real undo history is wanted. Because the agent reads `replaced` from the tool output rather than recalling it, the fix doesn't rely on the prompt being remembered.

## Tradeoff comparison

|  | Shared error helper + guard | `onConflictDoNothing` | `replaced` in share results |
|---|---|---|---|
| Spread to spec | Yes | Yes | Yes |
| Packages | api | api | core (contract, card, mirror), api (service, tools, prompt, route) |
| Contract change | No (tool error text only) | No | Yes: optional `replaced` on the share response |

## Recommendation

1. Add one shared helper for tool-caught errors, modelled on `runViewTool`:
   - log the original error;
   - answer a non-`ApiError` or a 5xx with a generic message and code (`TOOL_EXECUTION_FAILED`);
   - pass a 4xx through with its code.

   Use it in `runRbac`, the six data-plane tools listed above and `tag-tool.util.ts`.
2. Add a guard test that fails when a tool under `apps/api/src/tools` returns an unexpected error's `.message` to the agent.
3. Change `setGroupMembers` and `setUserGroups` to insert with `onConflictDoNothing` on `(user_id, group_id) WHERE deleted IS NULL`, and correct the comment that claims a re-add is a no-op.
4. Make `GrantService.share` return `replaced: { access } | null`, computed from the principal's rows before they are deleted, and record it in the audit metadata.
5. Surface `replaced` in `grant_share` and `curated_view_share` results and on the mutation-result card. Keep the builtin-toolpacks mirror in sync.
6. Teach the replacement in `grant_share`'s and `grant_revoke`'s descriptions and in the system prompt: undoing a share that replaced earlier access means re-sharing at the `replaced` level; revoking is right only when `replaced` is null.
7. Add `replaced` (optional) to the HTTP `POST` grant response, so the route and the tools return the same shape.

## Open questions

1. **Should the web UI show the replacement too?** The HTTP route will return `replaced`, and the share dialog could say "Sam had read; this changes it to read-write". Lean: not in this ticket. The bug is the agent's undo, the dialog already shows the current share before it is changed, and the field is enough for a later UI change.
2. **Should `grant_revoke` refuse, or warn, when used on a share that replaced earlier access?** A revoke can't know that without history. Lean: no; the guidance plus `replaced` covers it, and a revoke is legitimate when the person really wants no access.
3. **Which error code should the shared helper use?** `TOOL_EXECUTION_FAILED` matches `handleToolError`'s stored code. Lean: reuse it, so the agent sees one code for "a tool failed internally" wherever it came from.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: `onConflictDoNothing` makes concurrent adds of the same pair idempotent. Different desired end states resolve last-writer-wins, the defined meaning of "set". `share` reads the replaced rows in the same transaction that deletes them, so `replaced` is exactly what it replaced.
- **Accuracy & auditability.** Lean: the share's audit metadata gains the replaced access, so the audit log shows a change of access level instead of only the new one. That also helps answer "who removed this person's access".
- **Failure modes.** Lean: a tool's unexpected error fails closed toward the agent (a generic message) and open toward operators (the original logged with its stack). This matches the HTTP side.
- **Scale & unbounded growth.** N/A because nothing here grows with use.
- **Multi-tenancy.** Lean: the raw SQL that leaked carried row ids and could carry other columns. Removing it closes a path for internal identifiers to reach a transcript. Shares stay scoped by the existing gates.
- **Contract stability.** Lean: `replaced` is an optional field on the share response and the tool output, so existing callers keep working. The shared error helper gives any future tool one way to fail.
- **Data lifecycle.** N/A because grants stay hard-deleted and no history is added.

## What this doesn't decide

- **A server-side undo history for shares** (Decision 3B): needs storage and retention decisions. Leave it for a ticket with a real need.
- **The web share dialog showing the replacement** (open question 1): a UI change, not the bug.
- **Auditing every `err.message` in services and routes:** out of scope, since the HTTP side is already sanitized by `HttpService.error`. This ticket covers what agent tools return.

## Next step

`/spec 1161` pins:
- the shared helper's signature and codes;
- the guard's rule;
- the repository change;
- the `replaced` field in core's grant contract, the service, the tools, the card and the route;
- the description and prompt text.

`/plan 1161` will likely slice it as:
1. the shared error helper and guard (bug 1's leak);
2. the `onConflictDoNothing` set writes with a concurrency integration test (bug 1's race);
3. `replaced` through contract, service and route;
4. the tools, card, mirror and prompt (bug 2's undo).
