# Stale share undo — Plan

**This plan implements the conditional share from the spec in three TDD slices:**
1. the server precondition;
2. the atomic stop-sharing path;
3. the agent guidance and Help that make the agent use it.

Spec: `docs/STALE_SHARE_UNDO.spec.md`. Discovery: `docs/STALE_SHARE_UNDO.discovery.md`. Issue: #1173. It builds on #1161 (`replaced`, `SHARE_UNDO_RULE`) and #1171 (`lockLiveObject` in `GrantService.share`), both merged.

There are 3 slices. Each sits behind a green test suite and leaves the repo compilable, and each lands as **one commit on `fix/1173-stale-share-undo`**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern '<file>'
cd apps/api && npm run test:unit -- --testPathPattern '<file>'
cd apps/api && npm run test:integration -- --testPathPattern '<file>'
```

The API resolves `@portalai/core` from its `dist`. After any core change, run `npm run build --workspace=packages/core` before the API's tests and type-check.

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run them in a focused run.
4. Run `npm run lint && npm run type-check` (core and api) at the boundary.
5. Commit, then move to the next slice.

**Sequencing rationale:**
- **Slice 1** first: the contract field and the service compare are the leaf every caller needs. `grant_share`'s input is the contract schema, so its mirror property must land in the same slice, or the parity test goes red.
- **Slice 2** next: `unshare` reuses slice 1's compare and refusal. The view tool's input change and its mirror move together for the same reason.
- **Slice 3** last: guidance, descriptions and Help describe behaviour that slices 1 and 2 made real. Writing them first would document a field the server ignores.

---

## Slice 1 — The contract field and the share precondition

A share with `expectedAccess` is refused with `409 GRANT_SHARE_CHANGED` when the principal's current access differs, writing and auditing nothing. Without the field it behaves as today.

**Files**

- **Edit `packages/core/src/contracts/grant.contract.ts`:**
  - `ExpectedAccessSchema`;
  - `ShareGrantRequestSchema.expectedAccess` (optional);
  - `GrantShareChangedDetailsSchema`.
- **Edit `packages/core/src/registries/builtin-toolpacks.ts`:** `grant_share`'s `parameterSchema` gains `expectedAccess` (an enum, not required). The description doesn't change yet.
- **Edit `apps/api/src/constants/api-codes.constants.ts`:** `GRANT_SHARE_CHANGED`.
- **Edit `apps/api/src/services/grant.service.ts`:**
  - the compare inside `share`'s transaction (after `findShare`, before `hardDeleteShare`);
  - `private static shareChanged(label, expected, current)`.
- **Edit `apps/api/src/routes/grant.router.ts`:** the `@openapi` 409 entry on `POST /api/grants`.
- **New `release-notes/unreleased/1173-stale-share-undo.md`** (`kind: fix`, the spec's sentence). This is the first slice that changes shipped source.

**Steps**

1. **Tests:**
   - Core contract cases (spec: core ≈ 4).
   - Grant router integration cases 1–8 (spec: api integration, `grant.router.integration.test.ts`). This includes the racing-undo case 7 and the OpenAPI case 8.
   - `rbac-tools.integration.test.ts` case 2 (a stale `grant_share` returns `{error, code: "GRANT_SHARE_CHANGED"}`).

   Run them and confirm they fail.
2. **Implement:**
   - The schema, the mirror property and the code.
   - The compare, which uses `replacedShare(existing)?.access ?? "none"`.
   - The `shareChanged` message, written exactly as the spec pins it.
   - The `@openapi` 409 entry.

   Rebuild core, then run the tests to green.
3. Run `builtin-toolpack-schema-parity.test.ts`, `rbac-tools.integration.test.ts` in full (the #1161 cases stay green), then lint and type-check.

**Done when:**
- The cases above pass.
- A share without the field is unchanged: the whole grant router suite is green.
- Parity is green.

**Risk:**
- The racing-undo test depends on the advisory lock ordering from #1161. Assert on the outcome (exactly one 200, one 409 naming the winner's access), not on which one wins.

---

## Slice 2 — `GrantService.unshare` and the view tool

Stopping a view share becomes one locked transaction that honours `expectedAccess`, and `curated_view_share` passes the field on both paths.

**Files**

- **Edit `apps/api/src/services/grant.service.ts`:** `static async unshare(caller, req, auditCtx)`.
  - It runs the same object, permission and principal checks, then in one transaction takes `lockLiveObject` and the `grant-share` advisory lock and calls `findShare`.
  - It then runs the compare, does the `hardDeleteShare`, and audits `grant.revoke`.
  - It returns `{ revoked: GrantView | null }`.
- **Edit `apps/api/src/tools/curated-views/curated-view-share.tool.ts`:**
  - the input gains `expectedAccess`;
  - `"read" | "read-write"` passes it to `share`;
  - `"none"` calls `unshare` in place of list-then-revoke.
- **Edit `packages/core/src/registries/builtin-toolpacks.ts`:** `curated_view_share`'s `parameterSchema` gains `expectedAccess`.

**Steps**

1. **Tests:**
   - `curated-view-tools.integration.test.ts` cases 1–4 (spec: `unshare` through the tool).
   - `curated-view-tools.test.ts`: the `"none"` path calls `unshare` with `expectedAccess` and maps `revoked: null` (part of spec api unit ≈ 3).

   Run them and confirm they fail.
2. **Implement** `unshare` and the tool change. Rebuild core for the mirror, then run the tests to green.
3. Run the full curated-view tool suites (unit and integration) and parity, then lint and type-check.

**Done when:**
- The cases pass.
- The existing view share, stop-sharing and card tests are unchanged and green.
- Nothing calls the tool's old list-then-revoke code.

**Risk:**
- `unshare`'s audit must match `revoke`'s (`grant.revoke`, `{principalType, principalId}`). Check it against an existing revoke audit assertion so audit consumers see no difference.

---

## Slice 3 — Agent guidance, descriptions and Help

The agent passes `expectedAccess` when undoing and stops on a refusal. Help explains the refusal.

**Files**

- **Edit `apps/api/src/prompts/system.prompt.ts`:** `SHARE_UNDO_RULE`, per the spec.
- **Edit `apps/api/src/tools/rbac/grant.tool.ts`:** the `grant_share` and `grant_revoke` descriptions.
- **Edit `apps/api/src/tools/curated-views/curated-view-share.tool.ts`:** the description.
- **Edit `packages/core/src/registries/builtin-toolpacks.ts`:** the three mirror descriptions, word for word.
- **Edit `packages/core/src/content/troubleshooting.util.ts`:** the new "The assistant wouldn't undo a share" entry and its aliases.

**Steps**

1. **Tests:**
   - `system.prompt.test.ts`: the rule names `expectedAccess`, `GRANT_SHARE_CHANGED` and `GRANT_NOT_FOUND`, says "only when undoing", and appears in both sections.
   - `rbac-tools.test.ts`: the descriptions name the field and the stop rule.
   - `help-findability.test.ts`: "undo share refused" finds the entry.
   - `rbac-tools.integration.test.ts` case 1 (the #1161 end-to-end undo passes `expectedAccess` and restores).

   Run them and confirm they fail where they assert new text.
2. **Implement** the text. Rebuild core, then run the tests to green.
3. Run parity, `permission-copy.guard.test.ts` (api and web) and the Help suites, then lint and type-check.

**Done when:**
- Every spec acceptance criterion has a passing test.
- The mirrors match the tool descriptions.
- The Help entry names a permission, not a role.

**Risk:**
- Mirror text drift. Copy each description from the tool into its mirror in one edit, and grep both after.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | The contract field, `GRANT_SHARE_CHANGED`, `share`'s compare, the `grant_share` mirror property, the OpenAPI 409, the release note | Grant router suite (incl. race and OpenAPI), contract tests, parity |
| 2 | `GrantService.unshare`, the view tool's field and its `"none"` path, the view mirror property | Curated-view tool suites, parity |
| 3 | The undo rule, three descriptions and mirrors, the Help entry | Prompt, tool and Help tests, permission-copy guards |

## Cross-slice notes

- **Core rebuild.** Slices 1 and 2 change core's contract and registry, and slice 3 changes its registry and content. Rebuild core before the API's tests in each.
- **Docs in sync.**
  - Tool descriptions, their mirrors and the system prompt move together in slice 3 (CLAUDE.md → "a tool (capability/input/semantics)").
  - The user-visible refusal gets its troubleshooting entry in slice 3.
  - `CUSTOM_TOOLPACK_INTEGRATION.md` is unaffected (built-in tools only).
- **Web.** No web change, and the dialog doesn't send the field. Spot-check `ShareDialog` tests stay green at slice 1, since `ShareGrantRequest`'s type gains an optional key.
- **Code review and smoke follow slice 3** (`/code-review`, `/security-review` because this touches authorization, `/smoke`, `/adversarial-review`).

## Next step

Implementation begins on `fix/1173-stale-share-undo` with slice 1, tests first, once discovery, spec and plan are reviewed and confirmed.
