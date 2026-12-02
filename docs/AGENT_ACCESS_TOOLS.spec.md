# Agent access tools: raw SQL in tool results, and share-then-undo — Spec

This spec pins the contract for [#1161](https://github.com/EnterpriseBT/portal-ai/issues/1161):
- one error helper for tools that catch their own errors, plus a guard;
- concurrency-safe group membership writes;
- a share result that reports what it replaced, so an undo can restore it.

The design is in [`AGENT_ACCESS_TOOLS.discovery.md`](AGENT_ACCESS_TOOLS.discovery.md).

## Key decisions (flag for review)

1. **One helper, every self-catching tool.** `toolFailure` in `apps/api/src/tools/tool-error.util.ts` replaces the `err.message` returns in `runRbac` and the nine data-plane tools listed below.
   - A 4xx `ApiError` keeps its message and code, so the agent still relays real refusals (a job lock, a not-found, a duplicate).
   - Anything else is logged and answered with a fixed message and `TOOL_EXECUTION_FAILED`, the code `handleToolError` already stores.
2. **A guard keeps it that way.** `tool-error-text.guard.test.ts` fails on any `.message` of a caught error under `apps/api/src/tools`, except in files on a reasoned allowlist: the helper itself, the two utils whose `.message` use is 4xx-only, and three tools that hand the agent diagnostics on its *own* SQL or generated program.
3. **Set writes tolerate an existing row.** `setGroupMembers` and `setUserGroups` insert with `onConflictDoNothing` on `(user_id, group_id) WHERE deleted IS NULL`. Concurrent calls wanting different end states stay last-writer-wins, which is what "set" means.
4. **A share reports what it replaced.**
   - `GrantService.share` returns `{ grant, replaced }`, where `replaced` is `{ access }` or `null`. It is read in the same transaction that deletes the old rows, so it is exactly what was replaced.
   - The HTTP response, `grant_share` and `curated_view_share` all carry it.
   - The change card shows it as `previously: read` through the existing item `summary`, with no change to core's card component.
   - The audit metadata records `replacedAccess`.
5. **The undo rule lives where the agent reads it.** `grant_share`'s, `grant_revoke`'s and `curated_view_share`'s descriptions and the system prompt say:
   - a share replaces the principal's earlier share;
   - to undo one whose `replaced` names an access level, re-share at that level;
   - revoke only when `replaced` is null.
6. **Discovery's open questions, taken as decided:**
   - the web share dialog doesn't change;
   - `grant_revoke` neither refuses nor warns;
   - the helper reuses `TOOL_EXECUTION_FAILED`.

## Scope

### In scope

- The new helper and its use in `runRbac` and nine data-plane tools; the guard test.
- `user-groups.repository.ts`'s two set writes, and the false comment above them.
- Core's share response contract.
- `GrantService.share`, the `POST /api/grants` route, `grant_share`, `curated_view_share`, their builtin-toolpacks mirrors, and the system prompt.

### Out of scope

- A server-side share history or "restore previous" (discovery Decision 3B).
- The web share dialog showing the replacement.
- Error text in routes and services. The HTTP side is already sanitized by `HttpService.error` (#687).
- Changing data-plane tools' error *shape*. They keep `{ error: string }`, now with an added `code`.

## Surface

### `apps/api/src/tools/tool-error.util.ts` (new)

```ts
export interface ToolFailure {
  error: string;
  code: string; // an ApiCode
}

/** What a tool returns for an error it caught (#1161, #687 parity). */
export function toolFailure(
  err: unknown,
  opts: { tool: string; fallback: string }
): ToolFailure;
```

| Caught | Returns | Logged |
|---|---|---|
| `ApiError` with `status < 500` | `{ error: err.message, code: err.code }` | no |
| `ZodError` | `{ error: err.issues[0]?.message ?? "Invalid input", code: ApiCode.TOOL_INPUT_INVALID }` | no |
| `ApiError` with `status >= 500` (or no status), any other `Error`, a non-`Error` value | `{ error: opts.fallback, code: ApiCode.TOOL_EXECUTION_FAILED }` | `logger.error({ err, tool: opts.tool }, "tool failed")` |

- It never throws.
- The 403 re-throw for the permission gate stays in each caller, before it calls `toolFailure`.
- The logger is `createLogger({ module: "tool-error" })`.

### `apps/api/src/tools/rbac/rbac-tool.util.ts` — `runRbac`

- **Signature:** `Promise<T | ToolFailure>`. The current `{ error: string; code?: string }` is widened in practice: `code` is now always present.
- **Body:** `catch (err) { if (err instanceof ApiError && err.status === 403) throw err; return toolFailure(err, { tool: "rbac", fallback: "The access operation failed." }); }`.
- **Behaviour change:** a 5xx now returns `{ error: "The access operation failed.", code: "TOOL_EXECUTION_FAILED" }`, logged, instead of `{ error: "Internal server error" }` unlogged. The JSDoc is updated to match.

### The nine data-plane tools

Each `catch` that returns an error's text calls `toolFailure(err, { tool: <the tool's slug>, fallback: <its current fallback string> })`. That covers both the outer catch and any per-item scope or validation catch; per-item catches spread the result (`...toolFailure(…)`) where they built `{ error: err.message ?? … }`.

| File | Catches |
|---|---|
| `connector-entity-create.tool.ts` | `:253` |
| `connector-entity-delete.tool.ts` | `:52`, `:70`, `:120` |
| `connector-entity-update.tool.ts` | `:58`, `:108` |
| `entity-record-create.tool.ts` | `:119`, `:258` |
| `entity-record-delete.tool.ts` | `:65`, `:125` |
| `entity-record-update.tool.ts` | `:73`, `:153` |
| `field-mapping-create.tool.ts` | `:131`, `:282` |
| `field-mapping-delete.tool.ts` | `:86`, `:110`, `:171` |
| `field-mapping-update.tool.ts` | `:130`, `:240` |

### `apps/api/src/__tests__/tools/tool-error-text.guard.test.ts` (new)

- **The rule:** every non-test `.ts` file under `apps/api/src/tools` is scanned for `/\b(err|error|e)\.message\b/`. A file with a match fails unless it is a key of `ALLOWED`, whose value is the reason.
- **`ALLOWED`** (11 entries, each with its reason in the test):
  - `tool-error.util.ts`: the helper; `.message` only for a 4xx `ApiError` or a `ZodError` issue.
  - `curated-views/curated-view-tool.util.ts`, `tags/tag-tool.util.ts`, and `bulk-geocode-records.tool.ts` (`toEnvelope`): `.message` only for a 4xx `ApiError`; anything else is logged and answered generically.
  - `entity-record-update.tool.ts`: re-throws a 4xx `ApiError` with its own message, prefixed by the failing item's index.
  - `geocode.tool.ts`, `reverse-geocode.tool.ts`: only an `ApiError` from the geocoding service (its 422 refusals and 503 provider failures); any other error re-throws to `handleToolError`.
  - `webhook.tool.ts` (`outboundRefusal`): only `guardedFetch`'s own refusal, an `ApiError` carrying a known block reason (#931).
  - `transform-entity-records.tool.ts`: the Postgres error on the agent's *own* SQL expression, carried in an `ApiError`'s details so it can fix the expression.
  - `visualize-d3.validate.ts`: the validation error for the agent's own generated chart program.
  - `visualize-d3.tool.ts`: the codegen model's error, fed back so the chart can be regenerated.
- **Found by the guard during implementation:** `bulk_geocode_records`' pre-flight returned a non-`ApiError`'s text too, and now goes through `toolFailure`. `connector_entity_create` and `field_mapping_create` raised their authored "already exists" message as a plain `Error` on a unique-key race; it is now a `409` `ApiError` (`CONNECTOR_ENTITY_KEY_CONFLICT`, `FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY`), so the message still reaches the agent.
- **Self-check:** the test also asserts every `ALLOWED` key exists, so the list can't go stale.

### `apps/api/src/db/repositories/user-groups.repository.ts`

- **`setGroupMembers` and `setUserGroups`:** the `createMany(rows)` insert becomes
  ```ts
  (client as typeof db).insert(userGroup).values(rows).onConflictDoNothing({
    target: [userGroup.userId, userGroup.groupId],
    where: sql`deleted IS NULL`,
  })
  ```
  The `where` restates the partial index's predicate, which an `ON CONFLICT` must do to match a partial index, as `entity-tag-assignments.repository.ts:201-209` does. The returned `MembershipDiff` is unchanged.
- **The comment at `:88-89`** becomes: "Inserts added rows with ON CONFLICT DO NOTHING against the partial unique index, so a concurrent add of the same pair (the member-centric mirror in the same step) is a no-op rather than a unique violation (#1161)."

### `packages/core/src/contracts/grant.contract.ts`

```ts
/** The share a POST replaced, or null when the principal had none (#1161). */
export const ShareGrantReplacedSchema = z.object({ access: GrantAccessSchema });
export type ShareGrantReplaced = z.infer<typeof ShareGrantReplacedSchema>;

/** `POST /api/grants` response — the created/updated share, and what it replaced. */
export const ShareGrantResponseSchema = z.object({
  grant: GrantViewSchema,
  replaced: ShareGrantReplacedSchema.nullable(),
});
```

`swagger.config.ts` already registers `ShareGrantResponse` from this schema, so the OpenAPI shape follows.

### `apps/api/src/services/grant.service.ts` — `GrantService.share`

- **Return type:** `Promise<{ grant: GrantView; replaced: ShareGrantReplaced | null }>`.
- **Inside the transaction, before `hardDeleteShare`:**
  - `existing = await permissionGrants.findShare(org, principalType, principalId, resourceType, resourceId, tx)`;
  - `replaced = existing.length > 0 ? { access: deriveAccess(existing) } : null`.
- **Audit metadata** gains `replacedAccess: replaced?.access ?? null`.
- **Callers:**
  - `routes/grant.router.ts:89-94` responds `{ grant, replaced }`;
  - `grant.tool.ts` and `curated-view-share.tool.ts` destructure the result.

### `apps/api/src/tools/rbac/grant.tool.ts`

- **`grant_share`'s result** adds `replaced` (top level).
- **Its item's `summary`** is `{ access: req.access }`, or `{ access: req.access, previously: replaced.access }`. The card then reads "access: read-write · previously: read".
- **`grant_share`'s description** becomes: "Shares a station, pin, or curated view with an org member (or the whole team) at read or read-write access. read-write never conveys delete. Sharing replaces the principal's existing share on that object: the result's `replaced` names the access it replaced, or is null. The caller must be able to share the object. The chat shows the result as a change card."
- **`grant_revoke`'s description** gains: "It removes the principal's whole share. To undo a grant_share whose `replaced` named an access level, call grant_share again at that level instead; revoke only when `replaced` was null."

### `apps/api/src/tools/curated-views/curated-view-share.tool.ts`

- On the share branch, the result adds `replaced`, and each card item carries `summary: { access, previously? }` as above.
- The description gains the same replacement and undo sentence.

### `packages/core/src/registries/builtin-toolpacks.ts`

The `grant_share`, `grant_revoke` and `curated_view_share` mirrors' descriptions carry the replacement and undo sentences. Their `parameterSchema`s are unchanged.

### `apps/api/src/prompts/system.prompt.ts`

**rbac section** (after the set-semantics paragraph, `:690-698`), a new paragraph:

> "A share **replaces** the principal's earlier share on that object. `grant_share` and `curated_view_share` return `replaced`: the access the principal had before (null when they had none). To undo a share, use it: if `replaced` names an access level, share again at that level; revoke only when `replaced` is null. Revoking a share that replaced earlier access leaves the person with none."

**View-sharing section** (`:777-839`): one sentence pointing to the same rule.

## Migration

None. No schema change: `onConflictDoNothing` uses the existing `user_group_unique` index.

## Seed

None.

## TDD test plan

Run with `npm run test:unit` and `npm run test:integration` in `apps/api`, and `npm run test:unit` in `packages/core`.

### `apps/api/src/__tests__/tools/tool-error.util.test.ts` (new) — 5

1. A 404 `ApiError` passes through with its message and code, and nothing is logged.
2. A 500 `ApiError` returns the fallback with `TOOL_EXECUTION_FAILED`, and the error is logged.
3. An `Error("Failed query: insert into …")` returns the fallback, the SQL text appears nowhere in the result, and the error is logged.
4. A `ZodError` returns its first issue with `TOOL_INPUT_INVALID`.
5. A thrown string returns the fallback.

### `apps/api/src/__tests__/tools/rbac/rbac-tools.test.ts` (edit) — 3

6. Replace `:160-167`: an unexpected `Error("connection reset")` returns `{ error: "The access operation failed.", code: "TOOL_EXECUTION_FAILED" }`, with no `"connection reset"` anywhere.
7. Replace `:145-158`: a 5xx `ApiError` returns the same.
8. A 403 still re-throws.

### `apps/api/src/__tests__/tools/tool-error-text.guard.test.ts` (new) — 2

9. No tool file outside `ALLOWED` reads an error's `.message`.
10. Every `ALLOWED` key is an existing file.

### Data-plane tools (edit their existing unit tests) — 2

11. `entity-record-create` with a repository throwing a raw DB error returns its fallback and `TOOL_EXECUTION_FAILED`, with no SQL in the result.
12. `connector-entity-delete` with a 409 `ApiError` (a job lock) still returns that message and code.

The guard covers the other seven tools.

### `apps/api/src/__tests__/__integration__/db/repositories/groups.repository.integration.test.ts` (edit) — 3

13. `setGroupMembers` and `setUserGroups`, run concurrently (`Promise.all`, separate transactions) and both adding the same (user, group) pair, both resolve; exactly one live `user_group` row exists.
14. `setGroupMembers` re-adding a live member is a no-op with no error.
15. The same for `setUserGroups`.

### `apps/api/src/__tests__/__integration__/routes/grant.router.integration.test.ts` (edit) — 3

16. The first share answers `replaced: null`.
17. Re-sharing at read-write over read answers `replaced: { access: "read" }` and leaves a read-write share.
18. The audit row for that re-share has `metadata.replacedAccess === "read"`.

### Tool results (edit `apps/api/src/__tests__/tools/rbac-mutation-results.test.ts` and `curated-views/curated-view-tools.test.ts`) — 3

19. `grant_share` over an existing read share returns `replaced: { access: "read" }` and an item summary `{ access: "read-write", previously: "read" }`.
20. `grant_share` with no prior share returns `replaced: null` and summary `{ access }`.
21. `curated_view_share` returns `replaced` the same way.

### `apps/api/src/__tests__/__integration__/tools/rbac-tools.integration.test.ts` (edit) — 1

22. The documented undo, end to end: the member holds read; `grant_share` read-write returns `replaced: {access:"read"}`; then `grant_share` read (the undo). The member ends with read.

### Contract, mirror, prompt — 3

23. `packages/core` contract test: `ShareGrantResponseSchema` accepts `replaced: null` and `{ access: "read" }`, and rejects a missing `replaced`.
24. `system.prompt.test.ts`: the rbac section contains the replacement and undo rule.
25. `builtin-toolpacks.test.ts`: the `grant_share` / `grant_revoke` / `curated_view_share` mirror descriptions mention `replaced`. `builtin-toolpack-schema-parity.test.ts` stays green, since no parameter changes.

**Totals ≈ 25 cases.** No migration or seed test.

## Acceptance criteria

- [ ] **The parallel set calls.** Prompted to set G's members to "me and the member" and the member's groups to G in one step, both calls succeed, and no tool result in the stored transcript contains SQL.
- [ ] **No raw text from any self-catching tool.** For every tool covered by the guard, an unexpected server error reaches the agent as a generic message with `TOOL_EXECUTION_FAILED`, and the original is in the API log.
- [ ] **4xx refusals still read the same.** A job lock, a not-found or a duplicate keeps its own message and code.
- [ ] **The undo works.** With a member holding read on a station, "share it read-write, then undo that" leaves the member with **read**, and the card for the first share shows "previously: read".
- [ ] **`POST /api/grants` returns `replaced`** (null on a first share), and the OpenAPI document shows it.

## Risks & rollback

- **The agent ignores the guidance and revokes anyway.** The result carries `replaced` and the card shows it, so the person can see what was lost even if the agent errs. Detection: the end-to-end integration case (22) and smoke. Rollback: none needed; the tool contract is additive.
- **`onConflictDoNothing` masks a real error.** It applies only to the unique (user, group) conflict on live rows; any other constraint still throws. Fail mode: two calls adding the same pair now both succeed, which is the intent.
- **A 4xx that carried internal text.** The helper passes 4xx messages through by design. A 4xx written with internals in it is a bug in that 4xx, as on the HTTP side.
- **Behaviour change for rbac 5xx.** The agent now sees "The access operation failed." with a code, and the error is logged instead of dropped. That's strictly more information for operators and the same nothing for the model.

## Files touched

- **New:**
  - `apps/api/src/tools/tool-error.util.ts`
  - `apps/api/src/__tests__/tools/tool-error.util.test.ts`
  - `apps/api/src/__tests__/tools/tool-error-text.guard.test.ts`
- **Edit (api):**
  - `apps/api/src/tools/rbac/rbac-tool.util.ts`, `apps/api/src/tools/rbac/grant.tool.ts`
  - the nine data-plane tools above
  - `apps/api/src/tools/curated-views/curated-view-share.tool.ts`
  - `apps/api/src/db/repositories/user-groups.repository.ts`
  - `apps/api/src/services/grant.service.ts`, `apps/api/src/routes/grant.router.ts`
  - `apps/api/src/prompts/system.prompt.ts`
- **Edit (core):** `packages/core/src/contracts/grant.contract.ts`, `packages/core/src/registries/builtin-toolpacks.ts`
- **Edit (tests):** the tests named in the test plan
- **Docs:** `packages/core/src/content/troubleshooting.util.ts`, an entry: "I undid a share and the person lost access they already had", with the cause and how to restore it, naming the access needed rather than a role.
- **Release note:** `release-notes/unreleased/1161-agent-access-tools.md`, `kind: fix`: "When the assistant changes who can see something and you ask it to undo that, it now restores the earlier access instead of removing it, and its access tools no longer show raw database errors."

## Next step

`/plan 1161` sequences this into about four commits on `fix/1161-agent-access-tools`:
1. the helper, `runRbac` and the guard, with the nine tools migrated;
2. the concurrency-safe set writes;
3. `replaced` through the contract, service and route;
4. the tools, card summaries, mirrors, prompt, troubleshooting entry and release note.
