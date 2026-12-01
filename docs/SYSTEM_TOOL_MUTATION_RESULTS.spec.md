# System toolpack mutation results — Spec

**Issue:** [EnterpriseBT/portal-ai#1156](https://github.com/EnterpriseBT/portal-ai/issues/1156) · **Discovery:** `docs/SYSTEM_TOOL_MUTATION_RESULTS.discovery.md`

This spec pins three things:
- the extended `mutation-result` block contract;
- the relaxed capability rule;
- how each RBAC, member, view and tag write tool maps its result onto the block, plus the web renderer that links items to their pages.

## Key decisions (flag for review)

1. **The capability rule.** `mutation-result` is coherent with `writes: []` for `computeShape: "mutate"`, so control-plane tools stay off the per-object authorization gate and available on read-only stations. `progress` still requires writes, and custom tools are still refused `mutation-result` (`customToolCapabilityError`).
2. **One block, extended.** New verbs; optional `label` and `ref` on items; an optional block-level `target` for relationship verbs; optional `unchanged[]` and `refused[]`. Every new field is optional, so existing `entity_management` blocks and stored transcripts still parse.
3. **The `set` verb** for `group_set_members`, `member_set_roles` and `member_set_groups`: items are the resulting set, and no diff is computed.
4. **No atomicity change.**
   - `unchanged[]` carries the no-op items tools already report (`already_assigned`, `not_assigned`, `alreadyAttached`, `notAttached`).
   - `refused[]` is in the contract but no tool fills it yet: every tool stays all-or-nothing, and an all-refused call still returns the typed refusal with no block.
5. **Links come from `ref: { type, id }` mapped by the web.** Only types with a detail page link: `curated_view`, `station`, `connector_entity`, `connector_instance`. Everything else is plain text.
   - Links render for every viewer, with no per-item permission check, and stored links persist after an object is deleted (both decided in the PRD).
   - **`entity_management` gets no `ref`.** The issue requires its blocks to render exactly as before, which resolves discovery's open question 2.
6. **Bounded and validated.**
   - `resolveDisplayBlock` `safeParse`s the tool result and builds no block when it fails.
   - A block stores at most `MUTATION_ITEM_CAP = 50` items (and the same cap for `unchanged` and `refused`), with `count` the true total.
   - A result with no changed items (`items` empty) builds no block.

## Scope

### In scope
- The core contract: verbs, item, target, unchanged, refused, cap, and a tool-result schema.
- The core capability rule and the `rbacWrite` capability change.
- The guard that ties `mutate` tools to a block kind.
- `resolveDisplayBlock`'s mutation-result arm.
- The core `MutationResultBlock` rendering, and the web renderer with `RouterLink` and a `ref` → route map.
- The 27 tools listed under Surface → Tools: results, descriptions and mirrors.
- `system.prompt.ts` block lists and framing.

### Out of scope
- New detail pages for roles, policies, groups, tags or members.
- Partial-success semantics in any tool.
- Read tools, and the `invitation` and `bulk-job-progress` blocks.
- `entity_management` result shapes, apart from what the shared schema already accepts.

## Surface

### Core contract — `packages/core/src/contracts/portal.contract.ts`

Replaces `MutationItemSchema` / `MutationOperationSchema` (`:334`, `:341`) and extends the Single and Bulk schemas (`:363`, `:374`):

```ts
export const MUTATION_ITEM_CAP = 50;

export const MutationOperationSchema = z.enum([
  "created", "updated", "deleted",                 // unchanged
  "attached", "detached", "shared", "revoked",     // #1156 relationships
  "assigned", "unassigned", "set",
]);

/** What an item refers to. `type` is open: the web links the types it has pages for. */
export const MutationRefSchema = z.object({ type: z.string().min(1), id: z.string().min(1) });

export const MutationItemSchema = z.object({
  entityId: z.string(),
  label: z.string().optional(),          // display name; falls back to entityId
  ref: MutationRefSchema.optional(),     // link target
  summary: z.record(z.string(), z.unknown()).optional(),
});

/** The shared other side of a relationship verb ("… to station Sales"). */
export const MutationTargetSchema = z.object({
  entity: z.string(),                    // "station", "tag", "role", "member", …
  label: z.string().optional(),
  ref: MutationRefSchema.optional(),
});

export const MutationUnchangedItemSchema = z.object({
  label: z.string(), ref: MutationRefSchema.optional(), reason: z.string(),   // "already attached"
});
export const MutationRefusedItemSchema = z.object({
  label: z.string(), ref: MutationRefSchema.optional(), code: z.string(), reason: z.string(),
});

const mutationExtras = {
  target: MutationTargetSchema.optional(),
  unchanged: z.array(MutationUnchangedItemSchema).max(MUTATION_ITEM_CAP).optional(),
  refused: z.array(MutationRefusedItemSchema).max(MUTATION_ITEM_CAP).optional(),
};
```

- **Single:** `{ type, operation, entity, item, ...mutationExtras }`.
- **Bulk:** `{ type, operation, entity, count: int ≥ 2, items: 2..MUTATION_ITEM_CAP, ...mutationExtras }`, refined so `count ≥ items.length`, since `count` is the true total and items may be capped.
- **`MutationToolResultSchema`** is new, the shape a write tool returns:
  ```ts
  z.object({
    success: z.literal(true),
    operation: MutationOperationSchema,
    entity: z.string().min(1),
    items: z.array(MutationItemSchema).min(1),   // capped by resolveDisplayBlock
    count: z.number().int().min(1).optional(),   // true total, defaults to items.length
    ...mutationExtras with unchanged/refused uncapped (the server caps them),
  }).passthrough()
  ```
- `isBulkMutationResult` is unchanged.

### Core capability — `packages/core/src/models/tool-capability.model.ts`

The coherence rule (`:202-210`) becomes:
- `progress` requires a non-empty `writes[]`, with the message `"resultKind 'progress' requires a non-empty writes[]"`.
- `mutation-result` requires `writes.length > 0` **or** `computeShape === "mutate"`, with the message `"resultKind 'mutation-result' requires a mutating tool (non-empty writes[] or computeShape 'mutate')"`.
- `customToolCapabilityError` is unchanged in behaviour (`:296` still refuses `mutation-result` and `progress`). Its doc comment (`:271-277`) no longer claims the base rule implies writes.

### Built-in capabilities — `packages/core/src/registries/builtin-toolpacks.ts`

- `rbacWrite()` (`:2183`) keeps `writes: []`, `locks: []`, `computeShape: "mutate"` and `free`, and declares **`resultKind: "mutation-result"`**. Its comment says why: the block renders while the tool stays a control-plane write.
- `member_invite` stays `{ ...rbacWrite(), resultKind: "invitation" }`.
- Each listed tool's mirror `description` adds a sentence: "Shows a mutation-result card in the chat."

### Guard — new `packages/core/src/__tests__/registries/mutate-result-kind.guard.test.ts`

For every entry in `ALL_TOOL_CAPABILITIES` with `computeShape === "mutate"`, `resultKind` ∈ {`mutation-result`, `progress`, `invitation`}. It fails naming the tool. Its allowlist starts with the tools not yet converted and is empty when the work lands; the last slice asserts it's empty.

### Server — `apps/api/src/services/portal.service.ts` `resolveDisplayBlock` (`:617-641`)

- **Parse:** `MutationToolResultSchema.safeParse(toolResult)`. On failure, return `null`.
- **Cap and count:**
  - `items` is sliced to `MUTATION_ITEM_CAP`;
  - `count = result.count ?? result.items.length`;
  - `unchanged` and `refused` are sliced to `MUTATION_ITEM_CAP`.
- **Shape:** Single when `count === 1`, else Bulk with `count`. `target`, `unchanged` and `refused` are carried when present.
- **Persistence and live:** both store and stream `sseResult` = the block content, as today. `replayTurn` runs the same parse, so an old turn's stored result in an old shape builds no block.

### Core block — `packages/core/src/ui/MutationResultBlock.tsx`

Props:
```ts
export interface MutationResultBlockProps {
  content: MutationResultContentBlock;
  /** Renders a link; core can't import the router. Omitted → plain text. */
  linkComponent?: React.ElementType;
  /** Maps a ref to an href, or null when the type has no page. */
  hrefFor?: (ref: MutationRef) => string | null;
}
```

- **Headline:** `"<Verb> <subject>[ <preposition> <target>]"`.
  - `OPERATION_LABELS` adds `attached` / `detached` / `shared` / `revoked` / `assigned` / `unassigned` / `set`.
  - Prepositions: attached → "to"; detached → "from"; shared → "with"; revoked → "from"; assigned → "to"; unassigned → "from"; set → "for".
  - Severity: success for created, attached, shared, assigned and set; info for updated; warning for deleted, detached, revoked and unassigned.
  - **Subject:** a single item reads `<entity> <label>`, or just `<entity>` with no label (today's cards, unchanged). A bulk result reads `<count> <entity>s`. Its items are listed only when they carry labels, so `entity_management`'s bulk cards keep their one-line form, and the list adds "and N more" when `count > items.length`.
- **Items:** each item (bulk) is listed as its label. It renders as `linkComponent` when `ref && hrefFor(ref)` returns a string, plain text otherwise. The `target` follows the same rule.
- **Unchanged:** a "No change" sub-list of `label — reason`.
- **Refused:** a "Not done" sub-list of `label — reason`.
- Lists use the theme's list styling (no `sx`, no bullets), and the existing `formatSummary` is unchanged for single items.

### Web renderer — new `apps/web/src/utils/mutation-result-renderer.util.tsx`

- `registerMutationResultRenderer()` registers `"mutation-result"`. It `safeParse`s `MutationResultContentBlockSchema`; when the parse fails it renders nothing.
- On success it renders `<MutationResultBlock content linkComponent={RouterLink} hrefFor={mutationRefHref} />`. It's registered in `main.tsx` beside the help and invitation renderers.
- `mutationRefHref(ref)`, in the same file, is exported for tests:
  - `curated_view` → `/views/<id>`
  - `station` → `/stations/<id>`
  - `connector_entity` → `/entities/<id>`
  - `connector_instance` → `/connectors/<id>`
  - anything else → `null`.

### Tools — result mapping (atomicity unchanged)

Each returns `MutationToolResultSchema`.

| Tool | operation | entity | items (label, ref) | target | unchanged |
|---|---|---|---|---|---|
| `policy_create` / `_update` / `_delete` | created / updated / deleted | `policy` | the policy (`name`; no ref) | — | — |
| `role_create` / `_update` / `_delete` | created / updated / deleted | `role` | the role (`name`) | — | — |
| `group_create` / `_update` / `_delete` | created / updated / deleted | `group` | the group (`name`) | — | — |
| `group_set_members` | set | `member` | resulting members (email or name) | the group | — |
| `member_set_roles` | set | `role` | resulting roles (role name) | the member | — |
| `member_set_groups` | set | `group` | resulting groups (group name) | the member | — |
| `grant_share` | shared | the resource type (`station` \| `pin` \| `curated view`) | the resource (label; ref when station or curated view) | the principal (`principalLabel`) | — |
| `grant_revoke` | revoked | same | the resource | the principal | — |
| `invitation_revoke` | revoked | `invitation` | the invitation (invitee email) | — | — |
| `member_remove` | deleted | `member` | the member (email or name) | — | — |
| `curated_view_create` / `_update` / `_delete` | created / updated / deleted | `curated view` | the view (`label`; ref `curated_view` except on delete) | — | — |
| `curated_view_share` | shared, or revoked when it revokes | `curated view` | the view (ref) | the principal | — |
| `curated_view_attach` | attached | `curated view` | `added[]` (ref) | the station (ref `station`) | `alreadyAttached[]`, reason "already attached" |
| `curated_view_detach` | detached | `curated view` | `removed[]` (ref) | the station | `notAttached[]`, reason "not attached" |
| `tag_create` / `_update` / `_delete` | created / updated / deleted | `tag` | the tag (`name`; no ref) | — | — |
| `tag_assign` | assigned | per object type, or `object` when mixed | the objects that gained a tag (ref when station, curated view, entity or connector; a pin has none). Items carry no status: the verb says it | the tag, when one tag; with several, each item's `summary.tags` lists the tag names | pairs `already_assigned`, reason "already tagged" |
| `tag_unassign` | unassigned | same | the objects that lost a tag | same | pairs `not_assigned`, reason "wasn't tagged" |

- **Rules:**
  - A deleted object never carries a `ref`.
  - An item with no display name uses its id as `label`.
  - **When nothing changed** (attach with only `alreadyAttached`, assign with only `already_assigned`), the tool still returns `success: true`, with `items: []` and `unchanged`. That fails the parse, so no block is built and the agent says nothing changed.
- **Labels** come from what each service already returns where it carries them (`GrantView.principalLabel`, the `name` / `label` on created and updated rows, and `name` from the RBAC services' `remove()`, which already load the row; their REST routes still answer `{ id }`). Everywhere else they come from `ControlPlaneLabels` (`apps/api/src/tools/control-plane-labels.util.ts`):
  - **What it reads:** one org-scoped batched read per kind, after the service has authorized and applied the write (before it, for `member_remove` and `grant_revoke`, whose rows go away).
  - **What it reads by:** users by id, roles by slug, groups by id, a shared resource by type and id, a grant's sides, an invitation's email.
  - **Its limits:** it never decides anything, and a miss falls back to the id. That keeps the services and their REST contracts untouched; the earlier "services return labels" idea would have changed six service return shapes.
- **Error paths are unchanged:** `runRbac`, `runViewTool` and `runTagTool` keep the typed refusals.

### Agent contract

- `apps/api/src/prompts/system.prompt.ts`:
  - The `blocks` lists for `rbac_management` (`:658`), `view_management` (`:769`) and `tag_management` (`:849`) gain `"mutation results"`, and `member_management` (`:708`) becomes `["invitations", "mutation results"]`.
  - The framing rule (`:1722-1731`) covers relationship verbs and "no change" items: frame the card in a sentence, and never repeat its list.
- Each tool's `description` in `apps/api/src/tools/...` gains the same sentence as its mirror. `builtin-toolpack-schema-parity.test.ts` still passes, since parameters are unchanged.

## Migration
None. No schema change.

## Seed
None.

## TDD test plan

Run per package with `npm run test:unit` / `npm run test:integration`. Never run raw jest.

### Core (`packages/core`) — ≈ 26
- **`src/__tests__/contracts/portal.contract.test.ts` (+10):**
  - each new verb parses, and an unknown verb fails;
  - item `label` and `ref` are optional and `ref` needs a non-empty `type` and `id`;
  - `target`, `unchanged` and `refused` parse;
  - over-cap `items`, `unchanged` or `refused` fail;
  - bulk `count < items.length` fails;
  - a pre-#1156 `entity_management` block still parses;
  - `MutationToolResultSchema` accepts a real tool result and refuses `items: []`.
- **`src/__tests__/models/tool-capability.model.test.ts` (+4):**
  - `mutation-result` with `writes: []` and `mutate` is coherent;
  - with `writes: []` and `map` it isn't;
  - `progress` with `writes: []` still fails;
  - a custom tool with `mutation-result` is still refused.
- **`src/__tests__/registries/mutate-result-kind.guard.test.ts` (new, 2):** every built-in `mutate` tool passes; a synthetic `mutate` + `scalar` capability fails.
- **`src/__tests__/registries/builtin-toolpacks.test.ts` (+2):**
  - every listed write is `mutation-result` with `writes: []`;
  - `member_invite` is still `invitation`;
  - the member and view `writes: []` and no-descriptor assertions stay green.
- **`src/__tests__/ui/MutationResultBlock.test.tsx` (+8):**
  - each verb's headline and preposition;
  - target with and without a link;
  - items link only when `hrefFor` returns a string;
  - "and N more" when `count > items.length`;
  - the unchanged and refused sub-lists;
  - an `entity_management` block renders exactly as before (snapshot of text);
  - axe passes with target, unchanged and refused.

### API (`apps/api`) — ≈ 34
- **`src/__tests__/services/portal.service.test.ts` (+7), `resolveDisplayBlock`:**
  - a relationship result becomes a block with target and unchanged;
  - 60 items are capped to 50 with `count: 60`;
  - `items: []` gives null;
  - a malformed result gives null;
  - an unknown verb gives null;
  - an old-shape control-plane result gives null (replay);
  - entity results are unchanged.
- **One unit test file per pack** asserting each tool's result parses as `MutationToolResultSchema` with the mapped operation, entity, labels, refs, target and unchanged:
  - `src/__tests__/tools/rbac-mutation-results.test.ts` (≈ 12: policy, role, group ×3 each, set_members, set_roles, set_groups, share, revoke);
  - `member-mutation-results.test.ts` (2);
  - `curated-view-mutation-results.test.ts` (≈ 7: including attach with alreadyAttached, and nothing-changed giving `items: []`);
  - `tag-mutation-results.test.ts` (≈ 6: including mixed types, several tags, already_assigned).

  Services are mocked as the existing tool tests do.
- **`src/__tests__/__integration__/` (+2):** one portal turn calling `curated_view_attach` stores a `mutation-result` block and returns it on reload. One `tag_assign` refused for permission stores no block and returns `TOOL_PERMISSION_DENIED`.
- `builtin-toolpack-schema-parity.test.ts` and `system.prompt.test.ts` are updated for the new block lists.

### Web (`apps/web`) — ≈ 5
- **`src/__tests__/mutation-result-renderer.util.test.tsx` (new):**
  - `mutationRefHref` maps the four types and gives null otherwise;
  - the registered renderer links a curated view through `RouterLink` (href `/views/<id>`);
  - invalid content renders nothing;
  - axe passes.

**Totals ≈ 65 cases.**

## Acceptance criteria
- [ ] Every successful create, update or delete by the agent through the RBAC, member, view or tag packs shows a `mutation-result` card. It appears live and again on reload.
- [ ] Attach, detach, share, revoke, assign, unassign and set show a card naming the relationship and both sides.
- [ ] No-op items (already attached or tagged, not attached or tagged) are listed under "No change". A call where nothing changed shows no card.
- [ ] A call refused for permission, not found or a lock shows no card, and the agent relays the typed refusal as today.
- [ ] Curated views, stations, entities and connectors in a card link to their pages. Other objects render as plain text.
- [ ] `entity_management` cards render exactly as before.
- [ ] A custom tool still can't declare `mutation-result`, and read tools still produce no card.
- [ ] CI fails if a built-in mutating tool declares a non-block result kind.

## Risks & rollback
- **Capability-rule regression:** a data-plane tool could drop `writes` and keep `mutation-result`. It stays coherent only if it's `mutate`, and the write gate still keys on `writes`. The guard and the existing tests hold `entity_management`'s writes.
- **A result that doesn't parse builds no block.** The agent's prose still reports the change (fail closed on display, never on the write).
- **Stored transcripts:** every field is optional, so old blocks parse and render as before.
- **Rollback:** revert the PR. Blocks stored meanwhile carry new verbs, which an older client renders through the existing raw-verb fallback (`OPERATION_LABELS[op] ?? op`).

## Files touched
- **Core:**
  - Edit: `contracts/portal.contract.ts`, `models/tool-capability.model.ts`, `registries/builtin-toolpacks.ts` (`rbacWrite` and the mirrors' descriptions), `ui/MutationResultBlock.tsx`.
  - New: `__tests__/registries/mutate-result-kind.guard.test.ts`.
  - Tests: `portal.contract.test.ts`, `tool-capability.model.test.ts`, `builtin-toolpacks.test.ts`, `MutationResultBlock.test.tsx`.
- **API:**
  - Edit: `services/portal.service.ts`.
  - Tools: `tools/rbac/{policy,role,group,grant,member,invitation}.tool.ts`, `tools/curated-views/curated-view-{create,update,delete,share,attach,detach}.tool.ts`, `tools/tags/tag-{create,update,delete,assign,unassign}.tool.ts`.
  - `tools/control-plane-labels.util.ts` (new) and its integration test; the RBAC services' `remove()` also return `name`.
  - Prompt: `prompts/system.prompt.ts`.
  - New tests: the four `*-mutation-results.test.ts` files and two integration cases.
- **Web:**
  - New: `utils/mutation-result-renderer.util.tsx` and its test.
  - Edit: `main.tsx`.
- **Release note:** `release-notes/unreleased/1156-mutation-result-cards.md` (`kind: feature`).

## Next step

`docs/SYSTEM_TOOL_MUTATION_RESULTS.plan.md` sequences about seven TDD slices on this branch:

1. The core contract, the capability rule and the guard. The guard starts with an allowlist of the tools still `scalar`, which shrinks to empty by the last slice.
2. The core block's rendering.
3. The web renderer and links.
4. `resolveDisplayBlock`.
5. RBAC tools.
6. Member and view tools.
7. Tag tools, the prompt and docs.

Each tool slice flips its tools' capability alongside their results, so every commit stays coherent.
