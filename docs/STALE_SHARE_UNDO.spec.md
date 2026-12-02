# Stale share undo — Spec

Pins the conditional share that makes the agent's undo safe: an optional `expectedAccess` on a share, checked atomically by the server, refused with `409 GRANT_SHARE_CHANGED` when the share has changed since. Discovery: `docs/STALE_SHARE_UNDO.discovery.md`. Issue: [#1173](https://github.com/EnterpriseBT/portal-ai/issues/1173).

## Key decisions (flag for review)

1. **A server precondition, not a prompt rule.** `share` compares `expectedAccess` with the principal's current access on the rows it already reads under its advisory lock and the object row lock (#1171). Check-then-write is atomic across instances.
2. **The precondition names an access level** (`"read" | "read-write" | "none"`), not a grant id. A change that ends at the same level isn't refused: it's the state the caller expects.
3. **Optional and additive.** Absent `expectedAccess` keeps today's behaviour exactly, so the web Share dialog, which doesn't send it, is unchanged.
4. **Fail closed, write nothing, audit nothing** on a mismatch. Refusals on this path aren't audited today, and nothing changed.
5. **Stopping a view share (`curated_view_share` with `access: "none"`) gets the same precondition, atomically.**
   - It moves from tool-side list-then-revoke to a new `GrantService.unshare` that takes the same locks as `share`.
   - The undo of a view share that replaced nothing is a stop-sharing, so it must be equally conditional.
6. **Revoke by grant id is unchanged.** A re-share rewrites the rows, so a stale id is already `404 GRANT_NOT_FOUND`. The rule tells the agent to stop there, not look the share up again.
7. **The agent passes `expectedAccess` only when undoing.** A routine share means "make it X" whatever it is now.
8. **The two-tab race in the web dialog is out of scope.** The field makes that a later change.

## Scope

### In scope

- The core contract field and the 409 code and message.
- `GrantService.share`'s compare, and the new `GrantService.unshare`.
- The `curated_view_share` input and its `"none"` path.
- The undo rule (system prompt), the three tool descriptions and their mirrors.
- A new Help troubleshooting entry.
- The release note.

### Out of scope

- The web Share dialog sending `expectedAccess`.
- Preconditions on `grant_revoke`.
- Share history or a general undo.
- Auditing refused preconditions (#179).

## Surface

### `packages/core/src/contracts/grant.contract.ts`

```ts
/** #1173: the access a conditional share expects the principal to hold now —
 *  "none" for no share. */
export const ExpectedAccessSchema = z.enum(["read", "read-write", "none"]);
export type ExpectedAccess = z.infer<typeof ExpectedAccessSchema>;

export const ShareGrantRequestSchema = z
  .object({
    resourceType: ShareResourceTypeSchema,
    resourceId: z.string().min(1),
    grantee: ShareGranteeSchema,
    access: GrantAccessSchema,
    /** #1173: share only if the principal's current access is this; else
     *  409 GRANT_SHARE_CHANGED and nothing is written. */
    expectedAccess: ExpectedAccessSchema.optional(),
  })
  .strict();

/** `details` of a 409 GRANT_SHARE_CHANGED. */
export const GrantShareChangedDetailsSchema = z.object({
  currentAccess: ExpectedAccessSchema,
});
```

`grant_share`'s input is `ShareGrantRequestSchema` (`apps/api/src/tools/rbac/grant.tool.ts:20`), so the tool gains the field with no tool-side change. The OpenAPI `ShareGrantRequest` component follows from the schema (`swagger.config.ts:483`).

### `apps/api/src/constants/api-codes.constants.ts`

`GRANT_SHARE_CHANGED = "GRANT_SHARE_CHANGED"`, next to `GRANT_NOT_FOUND`.

### `apps/api/src/services/grant.service.ts`

**`share(caller, req, auditCtx)`**: same signature; `req.expectedAccess` is new.

- Inside the transaction, after `lockLiveObject` and the `grant-share` advisory lock and after `findShare`, before `hardDeleteShare`:
  ```ts
  const current: ExpectedAccess = replacedShare(existing)?.access ?? "none";
  if (req.expectedAccess && req.expectedAccess !== current) {
    throw GrantService.shareChanged(principal.label, req.expectedAccess, current);
  }
  ```
- The transaction rolls back: no rows change and no `grant.create` audit is written. With `expectedAccess` absent, behaviour is unchanged.

**`private static shareChanged(label, expected, current): ApiError`** → `409 GRANT_SHARE_CHANGED`.
- Message: `` `${label}'s access changed since: they now have ${describe(current)}, not ${describe(expected)}. Nothing was changed.` ``
- `describe` maps `"none"` → `"no access"`, `"read"` → `"read access"`, `"read-write"` → `"read-write access"`.
- `details: { currentAccess: current }`.
- The message carries the current state, because `toolFailure` passes a 4xx's message and code to the agent but not `details`.

**`static async unshare(caller, req, auditCtx): Promise<{ revoked: GrantView | null }>`** (new). `req: { resourceType, resourceId, grantee, expectedAccess?: ExpectedAccess }`.
1. Runs the same checks as `share`: `resolveObject`, `resource.share`, and `resolvePrincipal` for a user grantee.
2. In one transaction: `lockLiveObject`, the same `grant-share` advisory lock, then `findShare`.
3. Computes `current` as in `share`. If `expectedAccess` is set and differs, throws `shareChanged` and writes nothing.
4. If `current === "none"`, returns `{ revoked: null }`.
5. Otherwise it `hardDeleteShare`s, then records `grant.revoke` (metadata `{principalType, principalId}`, as `revoke` does), and returns `{ revoked: GrantView }` with the access it removed.

`revoke(caller, grantId, auditCtx)` is unchanged.

### `apps/api/src/routes/grant.router.ts`

`POST /api/grants`'s `@openapi` adds:
```yaml
409:
  description: The share changed since the caller's expectedAccess (GRANT_SHARE_CHANGED); nothing was written. details.currentAccess is the principal's access now.
  content: { application/json: { schema: { $ref: '#/components/schemas/ApiErrorResponse' } } }
```
The route body doesn't change: the service throws and `next(error)` answers.

### `apps/api/src/tools/curated-views/curated-view-share.tool.ts`

- **Input** gains `expectedAccess: ExpectedAccessSchema.optional().describe("Only when undoing: the access your own earlier share set (read, read-write, or none). The share is refused if it has changed since.")`.
- **`access !== "none"`:** passes `expectedAccess` into `GrantService.share`. The rest is unchanged.
- **`access === "none"`:** calls `GrantService.unshare(ctx, { resourceType: "curated_view", resourceId, grantee, expectedAccess }, AGENT_AUDIT)` in place of list-then-revoke.
  - `revoked: null` → `{ success: true, revoked: false }`, as today.
  - Otherwise, today's revoked card, with the target from `revoked.principalLabel`.
- A `GRANT_SHARE_CHANGED` refusal reaches the agent through `runViewTool` → `toolFailure` as `{ error: <message>, code: "GRANT_SHARE_CHANGED" }`.

### Agent guidance (all text exact in the PR; meaning pinned here)

**`SHARE_UNDO_RULE`** (`apps/api/src/prompts/system.prompt.ts:267`) becomes:

> A share **replaces** the principal's earlier share on that object. `grant_share` and `curated_view_share` return `replaced`: the access the principal had before (null when they had none). To undo a share:
> - If `replaced` names an access level, share again at that level, passing `expectedAccess` = the access your share set.
> - Revoke only when `replaced` is null: `curated_view_share` with access "none" and `expectedAccess` set, or `grant_revoke` with your share's grant id.
>
> If the undo is refused with `GRANT_SHARE_CHANGED`, or the revoke with `GRANT_NOT_FOUND`, the share changed after yours: tell the person what it is now and don't retry or look it up again unless they ask. Pass `expectedAccess` only when undoing.

**The three descriptions** carry the same instruction in one sentence each:
- `grant_share` (`grant.tool.ts:35`) and its mirror (`builtin-toolpacks.ts:1486`), which also gains an `expectedAccess` enum property, not required.
- `grant_revoke` (`grant.tool.ts:92`) and its mirror (`:1505`): on `GRANT_NOT_FOUND` during an undo, the share changed; stop.
- `curated_view_share` (`curated-view-share.tool.ts:39`) and its mirror (`:1687`), which also gains the property.

`builtin-toolpack-schema-parity.test.ts` holds the mirror fields.

### Help: `packages/core/src/content/troubleshooting.util.ts`

A new entry after the #1161 one:
- **symptom:** "The assistant wouldn't undo a share"
- **cause:** "Someone changed or removed that share after the assistant made it, so undoing it would overwrite their change. The assistant checks before it undoes a share and stops if it changed."
- **fix:** "Open Share on the item to see who has access now, and set the access you want there or ask the assistant to set it. Changing who can see an item needs permission to share it."
- **aliases:** `["undo share refused", "share changed", "couldn't undo share"]`

It names a permission, not a role (`permission-copy.guard.test.ts`).

### Release note

`release-notes/unreleased/1173-stale-share-undo.md`, `kind: fix`:

> When you ask the assistant to undo a share and someone has changed that share since, it now tells you what changed instead of overwriting their change.

## Migration

None: no schema change.

## Seed

None.

## TDD test plan

Run from each package: `npm run test:unit` / `npm run test:integration` (with `--testPathPattern`). Never invoke jest directly.

### core: `packages/core/src/__tests__/contracts/grant.contract.test.ts`

- `expectedAccess` is optional.
- It accepts `read`, `read-write` and `none`, and rejects other values.
- The schema is still strict (an unknown key fails).
- `GrantShareChangedDetailsSchema` parses `{currentAccess: "none"}`.

≈ 4

### api integration: `apps/api/src/__tests__/__integration__/routes/grant.router.integration.test.ts`

1. A matching `expectedAccess` (read-write, current read-write) re-shares at read and returns 200 with `replaced: {access: "read-write"}`.
2. Mismatch, revoked since: expected read-write, current none.
   - 409 `GRANT_SHARE_CHANGED`, `details.currentAccess: "none"`.
   - The message names the member and says "no access".
   - No grant rows, and no new `grant.create` audit.
3. Mismatch, downgraded since: expected read-write, current read. 409 `currentAccess: "read"`, and the rows are unchanged.
4. Mismatch, the team grantee: the message uses "The team".
5. `expectedAccess: "none"` with no share → 200. With a share → 409.
6. Absent `expectedAccess` behaves as today (the existing cases stay green).
7. Two undos racing: both send `expectedAccess: "read-write"`, one restoring read and one restoring none-via-share-at-read. Exactly one succeeds; the other gets 409 `currentAccess: "read"`.
8. The OpenAPI document's `ShareGrantRequest` lists `expectedAccess` with its enum, not required.

≈ 8

### api integration: `GrantService.unshare` (in `apps/api/src/__tests__/__integration__/tools/curated-view-tools.integration.test.ts`, through the tool)

1. `access: "none"` with a matching `expectedAccess` revokes. The card is unchanged and `grant.revoke` is audited.
2. `access: "none"` with a mismatch → `{ error, code: "GRANT_SHARE_CHANGED" }`, and the share is untouched.
3. `access: "none"` with no share and no `expectedAccess` → `{ success: true, revoked: false }`, as today.
4. `access: "read"` with a mismatching `expectedAccess` → the refusal, and the rows are unchanged.

≈ 4

### api integration: `apps/api/src/__tests__/__integration__/tools/rbac-tools.integration.test.ts`

1. The #1161 end-to-end undo case passes `expectedAccess`, and the restore succeeds.
2. A stale undo: share read → read-write; revoke out of band; `grant_share` read with `expectedAccess: "read-write"`.
   - Result `{ error: "<label>'s access changed since: they now have no access…", code: "GRANT_SHARE_CHANGED" }`.
   - No rows.

≈ 2

### api unit

- `apps/api/src/__tests__/prompts/system.prompt.test.ts`: the rule names `expectedAccess`, `GRANT_SHARE_CHANGED` and `GRANT_NOT_FOUND`, and appears in both the access and the view sections. ≈ 2
- `apps/api/src/__tests__/tools/rbac/rbac-tools.test.ts` and `apps/api/src/__tests__/tools/curated-views/curated-view-tools.test.ts`:
  - the descriptions name `expectedAccess`;
  - the view tool's `"none"` path calls `unshare` with `expectedAccess`, and maps `revoked: null`.

  ≈ 3

### core unit

- `apps/api/src/__tests__/tools/builtin-toolpack-schema-parity.test.ts`: green with the new mirror property (api unit, listed here because it guards the core mirror).
- `packages/core/src/__tests__/content/help-findability.test.ts`: "undo share refused" finds the new entry.
- `permission-copy.guard.test.ts`: green.

≈ 2

**Totals ≈ 25 cases.**

## Acceptance criteria

- [ ] An undo whose share was changed or removed since is refused. The person sees what the access is now, and nothing is written or audited.
- [ ] An undo whose share still holds behaves as #1161: it restores the replaced access.
- [ ] A share without `expectedAccess` behaves exactly as before, from the web dialog and the agent alike.
- [ ] Stopping a view share as an undo is conditional and atomic.
- [ ] Two racing undos of the same share: at most one applies.
- [ ] The agent stops on `GRANT_SHARE_CHANGED` and on an undo's `GRANT_NOT_FOUND`, and passes `expectedAccess` only when undoing.
- [ ] Help finds "The assistant wouldn't undo a share" for "undo share refused".
- [ ] OpenAPI documents `expectedAccess` and the 409.

## Risks & rollback

- **The agent passes `expectedAccess` on a routine share.** A wrong guess then refuses a legitimate change. Detection: the prompt test pins "only when undoing", and smoke. The cost is a refusal (fail-closed), never a wrong grant.
- **The agent ignores the stop rule after a refusal** and re-shares without the field. That is a new, explicit share by someone who may share, audited as such. The server already refused the stale undo; this is the person's decision, not a silent overwrite.
- **Rollback:** revert the PR. The field is optional, so no client depends on it until the agent sends it.

## Files touched

- **Edit (core):**
  - `packages/core/src/contracts/grant.contract.ts`
  - `packages/core/src/registries/builtin-toolpacks.ts`
  - `packages/core/src/content/troubleshooting.util.ts`
- **Edit (api):**
  - `apps/api/src/constants/api-codes.constants.ts`
  - `apps/api/src/services/grant.service.ts`
  - `apps/api/src/routes/grant.router.ts` (`@openapi` only)
  - `apps/api/src/tools/rbac/grant.tool.ts`
  - `apps/api/src/tools/curated-views/curated-view-share.tool.ts`
  - `apps/api/src/prompts/system.prompt.ts`
- **Tests:** those named in the test plan.
- **New:** `release-notes/unreleased/1173-stale-share-undo.md`.

## Next step

`docs/STALE_SHARE_UNDO.plan.md` sequences this in three TDD slices on `fix/1173-stale-share-undo`:
1. The contract field, the code, and `share`'s compare with its route tests (the release note lands here).
2. `GrantService.unshare` and the view tool's `"none"` path.
3. The agent guidance, the mirrors and Help.
