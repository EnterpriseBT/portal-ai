# System toolpack mutation results — Plan

**This is the test-first sequence for the spec:**
- the extended `mutation-result` contract and capability rule;
- the core block and the web renderer with links;
- the server's parse and cap;
- then each pack's write tools, converted one pack at a time.

Spec: `docs/SYSTEM_TOOL_MUTATION_RESULTS.spec.md`. Discovery: `docs/SYSTEM_TOOL_MUTATION_RESULTS.discovery.md`. Issue: #1156. It builds on the shipped `help` and `invitation` web-renderer pattern (#1049, #847).

There are eight slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1156-system-tool-mutation-results` / PR #1158** (`CLAUDE.md` → "Phase = commit, not PR").

```bash
cd packages/core && npm run test:unit -- --testPathPattern='<files>'
cd apps/api && npm run test:unit -- --testPathPattern='<files>' && npm run test:integration -- --testPathPattern='<files>'
cd apps/web && npm run test:unit -- --testPathPattern='<files>'
npm run lint:release-notes
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. Run the root `npm run build` after any core change.
5. Move to the next slice.

**Why this order.** Contract first, display next, tools last:

- **Slices 1–4** build the pipe:
  - 1: the schema, the capability rule, and a guard that tracks progress.
  - 2: the block that renders it.
  - 3: the web links.
  - 4: the server parse.

  No tool changes yet, so nothing user-visible moves.
- **Slices 5–8** convert tools pack by pack. Each moves its tools' capability to `mutation-result` *in the same commit* as their results, so no tool ever declares the block while returning an old shape (that would silently show nothing).

  The guard's allowlist starts as every not-yet-converted `mutate` tool and shrinks each slice. Slice 8 asserts it's empty.
- **`rbacWrite()`** keeps `resultKind: "scalar"` until the end. Converted tools use a new `controlPlaneWrite()`, which is `rbacWrite()` with `mutation-result`. Slice 8 folds them together so `rbacWrite()` is the spec's single helper.

No migration.

---

## Slice 1 — Contract, capability rule and guard

**Files**

- Edit:
  - `packages/core/src/contracts/portal.contract.ts`: `MUTATION_ITEM_CAP`, the verbs, `MutationRefSchema`, the extended item, `MutationTargetSchema`, `MutationUnchangedItemSchema`, `MutationRefusedItemSchema`, Single and Bulk with extras plus the `count ≥ items.length` refine, and `MutationToolResultSchema` (spec → Core contract).
  - `packages/core/src/models/tool-capability.model.ts`: the split rule and messages; the `customToolCapabilityError` comment.
- New:
  - `packages/core/src/__tests__/registries/mutate-result-kind.guard.test.ts`, with `NOT_YET_CONVERTED` listing the 27 scalar `mutate` tools.
  - `release-notes/unreleased/1156-mutation-result-cards.md` (`kind: feature`): "When the assistant changes roles, policies, groups, members, views or tags, the chat now shows a card of what changed, linking to the views, stations, entities and connectors it touched."

**Steps**

1. **Tests (spec → TDD Core).** Write the `portal.contract.test.ts` +10 cases and the `tool-capability.model.test.ts` +4 cases. The guard needs two cases: every `mutate` tool not in `NOT_YET_CONVERTED` is a block kind, and a synthetic `mutate` + `scalar` capability fails. Run them; they fail.
2. **Implement** the schemas and the rule. Green, and the existing coherence test over all capabilities (`builtin-toolpacks.test.ts:139`) stays green.
3. Run lint, type-check, the root `build` and `lint:release-notes`.

**Done when:**
- the new contract parses old `entity_management` blocks;
- the rule accepts `mutate` + `writes: []` + `mutation-result`;
- the guard passes with 27 tools allowlisted.

**Risk:** web or API code typed against `operation: "created" | "updated" | "deleted"` now sees a wider union. Type-check finds any `switch` with no default.

---

## Slice 2 — The core block renders verbs, targets, no-change and refused

**Files**

- Edit: `packages/core/src/ui/MutationResultBlock.tsx` (the `linkComponent` and `hrefFor` props, labels, prepositions, severities, subject, "and N more", the sub-lists).
- Test: `packages/core/src/__tests__/ui/MutationResultBlock.test.tsx`.

**Steps**

1. **Tests (spec → `MutationResultBlock.test.tsx` +8).** The case for an `entity_management` block rendering exactly as before goes first, and it passes against the current component. Run the rest; they fail.
2. **Implement.** Green. Any styling goes in the theme (`CLAUDE.md` → styling in the theme, no `sx`).
3. Run lint, type-check and `build`. Core's `component-axe` guard stays green.

**Done when:** every verb reads correctly, links render only when `hrefFor` returns a string, and the old cards are unchanged.

**Risk:** the plain-text fallback must be the default when `linkComponent` is absent, since core and API consumers never pass one.

---

## Slice 3 — The web renderer and links

**Files**

- New: `apps/web/src/utils/mutation-result-renderer.util.tsx` (`registerMutationResultRenderer`, `mutationRefHref`) and `apps/web/src/__tests__/mutation-result-renderer.util.test.tsx`.
- Edit: `apps/web/src/main.tsx` (register it beside help and invitation).

**Steps**

1. **Tests (spec → Web, ≈ 5):** the four `ref` types map; others give null; a curated view links through `RouterLink`; invalid content renders nothing; axe passes. Run them; they fail.
2. **Implement.** Green.
3. Run lint, type-check and the web guards (`component-axe`, route guards).

**Done when:** a stored or streamed block with a `curated_view` ref renders a router link in the app. No tool emits refs yet.

---

## Slice 4 — `resolveDisplayBlock` parses and caps

**Files**

- Edit: `apps/api/src/services/portal.service.ts` (the mutation-result arm, `:617-641`).
- Test: `apps/api/src/__tests__/services/portal.service.test.ts`.

**Steps**

1. **Tests (spec → API `portal.service` +7):**
   - a relationship result becomes a block;
   - 60 items are capped to 50 with `count: 60`;
   - `items: []` gives null;
   - malformed input gives null;
   - an unknown verb gives null;
   - an old-shape control-plane result gives null;
   - entity results are unchanged.

   Run them; they fail.
2. **Implement** the `safeParse`, slice, count and carry. Green, and the existing `entity_management` block tests stay green.
3. Run lint and type-check.

**Done when:** the server builds the extended block for any valid result. The tools are still scalar, so nothing is visible yet.

---

## Slice 5 — RBAC create, update and delete (9 tools)

`policy_*`, `role_*` and `group_*` create, update and delete.

**Files**

- Edit:
  - `apps/api/src/tools/rbac/{policy,role,group}.tool.ts`: results per the spec's mapping table, plus descriptions.
  - `packages/core/src/registries/builtin-toolpacks.ts`: add `controlPlaneWrite()` beside `rbacWrite()` (it lands here, its first use, since lint is zero-warning); these nine move to it, their mirror descriptions gain the card sentence, and they leave `NOT_YET_CONVERTED`.
- New: `apps/api/src/__tests__/tools/rbac-mutation-results.test.ts` (the nine cases).

**Steps**

1. **Tests:** each tool's result parses as `MutationToolResultSchema` with the mapped operation, entity and label, and no `ref`. Then the guard list shrinks and the `builtin-toolpacks.test.ts` "is `mutation-result` with `writes: []`" case covers these nine. Run them; they fail.
2. **Implement.** Green. `builtin-toolpack-schema-parity.test.ts` stays green, since parameters are unchanged.
3. Run lint, type-check and core `build`.

**Done when:** a portal turn creating a role shows the card live and on reload. That's a manual check on the dev stack; slice 8 adds the integration test.

---

## Slice 6 — RBAC relationships and members (7 tools)

`group_set_members`, `member_set_roles`, `member_set_groups`, `grant_share`, `grant_revoke`, `invitation_revoke` and `member_remove`.

**Files**

- Edit:
  - `apps/api/src/tools/rbac/{group,member,grant,invitation}.tool.ts`.
  - `SeatService.removeMember`'s result, so it returns the removed member's label (spec → label sources).
  - `builtin-toolpacks.ts`: the moves, the mirror descriptions, and the list shrinks.
- Tests:
  - extend `rbac-mutation-results.test.ts` with the `set` verb and target, share and revoke with `principalLabel`;
  - new `member-mutation-results.test.ts` (2 cases);
  - the `SeatService` unit test for the label.

**Steps**

1. **Tests.** Run them; they fail.
2. **Implement.** Green, and `member_invite` stays `invitation`.
3. Run lint and type-check.

**Done when:** set, share and revoke cards name both sides.

---

## Slice 7 — View tools (6 tools)

`curated_view_create`, `_update`, `_delete`, `_share`, `_attach` and `_detach`.

**Files**

- Edit:
  - `apps/api/src/tools/curated-views/curated-view-{create,update,delete,share,attach,detach}.tool.ts`.
  - `builtin-toolpacks.ts`: the moves, the descriptions, and the list shrinks.
- New: `apps/api/src/__tests__/tools/curated-view-mutation-results.test.ts` (≈ 7).

**Steps**

1. **Tests:**
   - `curated_view` refs on everything except delete;
   - attach with `alreadyAttached` → `unchanged`;
   - attach with only `alreadyAttached` → `items: []`;
   - share versus revoke;
   - detach with `notAttached`.

   Run them; they fail.
2. **Implement.** Green.
3. Run lint and type-check.

**Done when:** "Attached 2 curated views to station Sales" renders with three links.

---

## Slice 8 — Tag tools, prompt, integration, and folding the helpers (5 tools)

`tag_create`, `_update`, `_delete`, `_assign` and `_unassign`.

**Files**

- Edit:
  - `apps/api/src/tools/tags/tag-{create,update,delete,assign,unassign}.tool.ts`, with object and tag names from `ControlPlaneLabels.objects` / `.tags` (org-scoped batched reads, like the other packs), not a service change.
  - `apps/api/src/prompts/system.prompt.ts`: the block lists and the framing rule.
  - `builtin-toolpacks.ts`: fold `controlPlaneWrite()` into `rbacWrite()` (now `mutation-result`); `member_invite` keeps `{ ...rbacWrite(), resultKind: "invitation" }`; remove `NOT_YET_CONVERTED`, so the guard has no allowlist.
- Tests:
  - new `apps/api/src/__tests__/tools/tag-mutation-results.test.ts` (≈ 6: mixed types, several tags, `already_assigned`);
  - two integration cases in `apps/api/src/__tests__/__integration__/` (attach stores and reloads a block; a refused `tag_assign` stores none);
  - `system.prompt.test.ts` updated.

**Steps**

1. **Tests.** The guard with an empty list is the slice's closing assertion. Run them; they fail.
2. **Implement.** Green.
3. Run the full checks: root `build`, `type-check`, `lint`, `lint:release-notes`, and the core, api and web suites for every touched file.

**Done when:** every acceptance criterion holds, the guard has no allowlist, and `rbacWrite()` is the single control-plane helper.

---

## Sequence summary

| Slice | What lands | Gating check |
|---|---|---|
| 1 | Contract, capability rule, guard with an allowlist, release note | core contract, capability and guard tests; `build` |
| 2 | Core block rendering | `MutationResultBlock.test.tsx` and axe |
| 3 | Web renderer and `ref` → route | renderer test and axe |
| 4 | Server parse and cap | `portal.service.test.ts` |
| 5 | RBAC CRUD (9) | `rbac-mutation-results`, guard list shrinks |
| 6 | RBAC relationships and members (7) | rbac and member result tests |
| 7 | View tools (6) | view result tests |
| 8 | Tag tools (5), prompt, integration, empty guard | tag tests, integration, `system.prompt.test.ts` |

## Cross-slice notes

- **Capability and result move together.** A tool declaring `mutation-result` while returning an old shape fails the parse and shows nothing, with no error. That's why each tool slice flips both in one commit, and the guard's shrinking allowlist makes the remaining work visible.
- **Root build after core changes** (slices 1, 2, 5–8): a widened `MutationOperation` union and new exports can break typed fixtures in web or API.
- **The write gate stays keyed on `writes`.** No slice touches `isWriteGated` or `TOOL_AUTHORIZATION`. `tools.service.test.ts`'s descriptor guard and `tool-capabilities.test.ts:49` (the write-gated set) must stay green at every slice.
- **Doc sync** happens with each slice that changes behaviour:
  - each tool's description and its mirror move in that tool's slice;
  - `system.prompt.ts` in slice 8;
  - the ACR's 4.1.3 row needs no change, since the block stays a status card in the transcript, but check it in slice 8;
  - no Help content describes these cards.
- **The release note** lands in slice 1, the first shipped-source change.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on `feat/1156-system-tool-mutation-results` with slice 1, tests first, one commit per slice.
