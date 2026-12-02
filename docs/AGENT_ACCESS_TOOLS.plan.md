# Agent access tools: raw SQL in tool results, and share-then-undo — Plan

**This plan implements #1161's three fixes, TDD-sequenced: no server text in self-caught tool errors, concurrency-safe group membership writes, and a share result that reports what it replaced so the agent can undo it.**

Spec: `docs/AGENT_ACCESS_TOOLS.spec.md`. Discovery: `docs/AGENT_ACCESS_TOOLS.discovery.md`. Issue: #1161. Builds on #1156's mutation-result cards.

Four slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1161-agent-access-tools`**, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd packages/core && npm run test:unit
```

Each slice:
1. write failing tests;
2. make the smallest change that greens them;
3. focused run (`-- --testPathPattern <file>`);
4. `npm run lint && npm run type-check` at the boundary;
5. next slice.

**Sequencing rationale**

1. **The error helper and the guard.** They're a leaf: nothing else depends on them, and they close the leak on every tool at once, including the rbac set tools before their race is fixed.
2. **Concurrency-safe set writes.** Independent of slice 1. It goes second so the integration case for the parallel calls runs with the leak already closed.
3. **`replaced` through contract, service and route.** The data has to exist before the tools can return it. Core's contract changes here, so web compiles against the new response in the same commit.
4. **Tools, card summaries, mirrors, prompt and Help copy.** These consume slice 3's data and carry the agent-facing contract. The end-to-end undo test lives here because it needs both.

---

## Slice 1 — One error helper for self-catching tools, and the guard

`toolFailure` replaces every `err.message` return in `runRbac` and the nine data-plane tools; the guard keeps new tools from reintroducing it.

**Files**

- New:
  - `apps/api/src/tools/tool-error.util.ts` (`toolFailure`, `ToolFailure`);
  - `apps/api/src/__tests__/tools/tool-error.util.test.ts`;
  - `apps/api/src/__tests__/tools/tool-error-text.guard.test.ts`;
  - `release-notes/unreleased/1161-agent-access-tools.md` (`kind: fix`, the spec's sentence).
- Edit:
  - `apps/api/src/tools/rbac/rbac-tool.util.ts` (`runRbac`: the 403 re-throw, then `toolFailure`; JSDoc);
  - the nine data-plane tools in the spec's table, every listed catch;
  - `apps/api/src/__tests__/tools/rbac/rbac-tools.test.ts`;
  - the existing unit tests for `entity-record-create` and `connector-entity-delete`.

**Steps**

1. **Tests (spec 1–12).**
   - The helper's five cases.
   - `runRbac`'s three, replacing the two cases at `:145-167` that assert today's leak.
   - The guard's two, which fail on the current tree, listing the nine tools and `runRbac`.
   - The two representative tool cases.

   Run; they fail.
2. **Implement** the helper. Switch `runRbac` and each listed catch to it, keeping each tool's current fallback string as `fallback`. Per-item catches spread the result. Green.
3. Search the touched tools' tests for assertions on the old `{ error: "<raw text>" }` shape and update them to the new message plus `code`. These are tests, so the update belongs in this slice.
4. Lint + type-check.

**Done when:** cases 1–12 pass, the guard is green with exactly the spec's six `ALLOWED` entries, and the whole `apps/api` unit suite is green.

**Risk:** a tool test asserting a raw-message result passes today by accident. Step 3's search finds those. A tool whose 4xx message the agent relies on keeps it: only 5xx and non-`ApiError` text changes.

---

## Slice 2 — Group membership set writes tolerate an existing row

Concurrent group-centric and member-centric set calls adding the same pair both succeed.

**Files**

- Edit:
  - `apps/api/src/db/repositories/user-groups.repository.ts` (`setGroupMembers`, `setUserGroups`: the insert with `onConflictDoNothing` on `(user_id, group_id) WHERE deleted IS NULL`; the corrected comment);
  - `apps/api/src/__tests__/__integration__/db/repositories/groups.repository.integration.test.ts`.

**Steps**

1. **Tests (spec 13–15).**
   - The concurrent pair: `Promise.all` of the two calls, each in its own `DbService.transaction`, ending with exactly one live row.
   - The two re-add no-ops.

   Run `npm run test:integration -- --testPathPattern groups.repository`. Case 13 should fail with the unique violation the issue reproduced.
2. **Implement** the two inserts. Green.
3. Lint + type-check.

**Done when:** cases 13–15 pass, and the rest of the rbac integration suite (`rbac-tools.integration.test.ts`, `rbac.repository.integration.test.ts`) is green.

**Risk:** case 13 must really interleave, or it passes without the fix. If `Promise.all` serializes on the pool, hold the first transaction open (insert, then `await` a promise the test resolves after the second call starts). Confirm it fails before the fix.

---

## Slice 3 — `replaced` through contract, service and route

`POST /api/grants` and `GrantService.share` report the share they replaced, and the audit records it.

**Files**

- Edit:
  - `packages/core/src/contracts/grant.contract.ts` (`ShareGrantReplacedSchema`; `ShareGrantResponseSchema` gains `replaced`);
  - `packages/core/src/__tests__/contracts/grant.contract.test.ts`;
  - `apps/api/src/services/grant.service.ts` (`share` returns `{ grant, replaced }`; `findShare` before `hardDeleteShare` in the transaction; audit `replacedAccess`);
  - `apps/api/src/routes/grant.router.ts` (responds `{ grant, replaced }`);
  - the two share tools, only to destructure `{ grant }`, so they compile with today's behaviour;
  - `apps/api/src/__tests__/__integration__/routes/grant.router.integration.test.ts`.

**Steps**

1. **Tests (spec 16–18, 23).** The contract case, then the route's first-share null, re-share `{access:"read"}`, and audit `replacedAccess`. Run; they fail.
2. **Implement** the contract, service and route. Build core (`npm run build --workspace=packages/core`) so the API and web resolve the new type. Green.
3. Lint + type-check across the root (`npm run type-check`). Web's `grants.api.ts` uses `ShareGrantResponse`, so the added field must compile there.

**Done when:** cases 16–18 and 23 pass, the root type-check is green, and the OpenAPI spec (`/api/docs/spec`) shows `replaced` on `ShareGrantResponse`.

**Risk:** the share tools' existing tests assert on the old return. The destructure keeps their output identical, so they stay green until slice 4 changes them on purpose.

---

## Slice 4 — Tools, card summaries, mirrors, prompt and Help

The agent sees `replaced`, the card shows "previously", and every place the agent reads states the undo rule.

**Files**

- Edit:
  - `apps/api/src/tools/rbac/grant.tool.ts` (`grant_share` result `replaced` + item summary; both descriptions);
  - `apps/api/src/tools/curated-views/curated-view-share.tool.ts` (the same, and its description);
  - `packages/core/src/registries/builtin-toolpacks.ts` (the three mirrors' descriptions);
  - `apps/api/src/prompts/system.prompt.ts` (the rbac paragraph and the view-sharing pointer);
  - `packages/core/src/content/troubleshooting.util.ts` (the "I undid a share and lost access" entry; name the access needed, never a role);
  - tests: `rbac-mutation-results.test.ts`, `curated-views/curated-view-tools.test.ts`, `__integration__/tools/rbac-tools.integration.test.ts`, `system.prompt.test.ts`, `packages/core/src/__tests__/registries/builtin-toolpacks.test.ts`.

**Steps**

1. **Tests (spec 19–22, 24, 25).**
   - The tool results.
   - The end-to-end undo: read, then read-write (`replaced: read`), then read again, leaving the member at read.
   - The prompt rule and the mirror descriptions.

   Run; they fail.
2. **Implement** the tool results, summaries, descriptions, mirrors and prompt. Add the troubleshooting entry, whose own findability and copy tests (`help-findability.test.ts`, `permission-copy.guard.test.ts`) must pass. Green.
3. Lint + type-check. Run `builtin-toolpack-schema-parity.test.ts`; it should be unchanged, since no parameter changed.

**Done when:** cases 19–25 pass along with core's Help tests and the permission-copy guards, and the whole `apps/api` unit and integration suites and `packages/core` unit suite are green.

**Risk:** the card's `formatSummary` prints `key: value`, so the summary keys are user-visible copy. `access` and `previously` read naturally ("access: read-write · previously: read"); don't rename them to code-like keys.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `toolFailure`; `runRbac` and nine tools switched; guard; release note | 1–12 green; guard lists exactly the six allowed files |
| 2 | `onConflictDoNothing` on both set writes | 13–15 green; case 13 proven to fail before the fix |
| 3 | `replaced` in contract, service, route, audit | 16–18, 23 green; root type-check green |
| 4 | Tool results, card summary, descriptions, mirrors, prompt, Help entry | 19–25 green; core Help and copy guards green |

25 cases in total, matching the spec.

## Cross-slice notes

- **Core changes in slices 3 and 4.** Rebuild core before running API or web tests that import the changed contract or registry; a stale `dist` fails in confusing ways.
- **Doc sync, in this PR:**
  - the three tool surfaces (tool files, builtin-toolpacks mirrors, system prompt), slice 4;
  - Help's troubleshooting entry, slice 4;
  - the release note, slice 1.

  No README or durable doc describes these tool errors or share semantics.
- **Smoke.** After implementation, `/smoke 1161` maps the issue's two repros to a walkthrough against the dev stack. The parallel set call and the share-then-undo can both be prompted in a portal session and walked by `/smoke-walk`, with the card's "previously: read" as observable evidence.

## Next step

Implementation starts on `fix/1161-agent-access-tools` with slice 1, tests first, one commit per slice, once this plan is confirmed.
