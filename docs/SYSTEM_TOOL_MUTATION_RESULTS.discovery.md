# System toolpack mutation results — Discovery

**Issue:** [EnterpriseBT/portal-ai#1156](https://github.com/EnterpriseBT/portal-ai/issues/1156)

**Why this exists.** When the portal agent writes data through `entity_management`, the transcript shows a `mutation-result` card saying what changed. The other system packs that write (`rbac_management`, `member_management` apart from `member_invite`, `view_management`, `tag_management`) return their own shapes, so the agent restates the change in prose and the transcript keeps no card. Creating or deleting a role, a view or a tag leaves no trace, and a share, attach or assign can't be shown at all.

This is the work that makes every system-pack write render the same `mutation-result` block, extended for relationships (A attached to B), for no-op and refused items, and for links to the objects that have a page.

## The current shape

### The block contract

| Piece | Location | Note |
|---|---|---|
| `MutationItemSchema` | `packages/core/src/contracts/portal.contract.ts:334` | `{ entityId, summary? }`: no label, no link |
| `MutationOperationSchema` | `portal.contract.ts:341` | `created \| updated \| deleted` |
| `MutationResultContentBlockSchema` | `portal.contract.ts:386` | union of Single `{ operation, entity, item }` (`:363`) and Bulk `{ …, count ≥ 2, items ≥ 2 }` (`:374`) |
| Stored message blocks | `portal.contract.ts:62` | `{ type, content: unknown }`: stored verbatim, never validated |
| Block in core | `packages/core/src/ui/MutationResultBlock.tsx` | `OPERATION_LABELS` → Alert severity, falls back to the raw verb; no links. Test with axe: `packages/core/src/__tests__/ui/MutationResultBlock.test.tsx:124` |
| Dispatcher | `packages/core/src/ui/ContentBlockRenderer.tsx:78-85` | built-in renderer. Web overrides via `registerBlockRenderer` (`:95`), as `help-block-renderer.util.tsx:14` and `invitation-block-renderer.util.tsx:14` do to pass `linkComponent={RouterLink}` (registered in `main.tsx:20-21`) |

### Capabilities

- `packages/core/src/models/tool-capability.model.ts`:
  - **The coherence rule** at `:202-210` makes `mutation-result` and `progress` require a non-empty `writes[]`.
  - `mutation-result` also needs `production.kind: "value"` (`:223-231`).
  - **Custom tools** are refused `mutation-result` separately, by `customToolCapabilityError` (`:279-309`, the check at `:296`), enforced in `toolpack-registration.service.ts:289`. Its doc comment (`:271-277`) leans on the coherence rule, so it changes with it.
- `packages/core/src/registries/builtin-toolpacks.ts`:
  - `entityWrite` (`:2138-2150`): `mutate`, `mutation-result`, real `writes` and `locks`.
  - `rbacWrite` (`:2183-2194`): `mutate`, **`writes: []`**, `locks: []`, `resultKind: "scalar"`.
  - Every rbac, member, view and tag write uses `rbacWrite` (`:2399-2448`), except `member_invite`, which is `invitation` (`:2420`).
- **Why `writes: []` matters twice:**
  1. Every write-gated tool must have a `TOOL_AUTHORIZATION` descriptor (guard: `apps/api/src/__tests__/services/tools.service.test.ts:1442-1460`). Control-plane tools are authorized by their own services instead, surfaced through the gate's catch-403 (`builtin-toolpacks.ts:2450-2462`).
  2. `tools.service.ts:1084-1099` removes every write-gated tool from a station with no write-enabled connector (`isWriteGated`, `tool-capabilities.ts:100`). With `writes: []`, these tools stay available on read-only stations, which is the reason `rbacWrite`'s own comment gives (`:2174-2182`).

### Server-side block building

- `resolveDisplayBlock` (`apps/api/src/services/portal.service.ts:484-645`) keys on `ALL_TOOL_CAPABILITIES[tool].resultKind`.
  - The mutation-result arm (`:617-641`) needs `success === true`, string `operation` and `entity`, and a non-empty `items[]`. It casts `operation` to the three verbs, picks Single or Bulk by count, and **runs no schema parse**.
  - The help and invitation arms (`:542`, `:555`) `safeParse` strict schemas and return null on failure.
- **Live:** `handleToolResult` (`:354-397`) stores the raw `tool-result` part, then the display block. The web builds the live block in `streamingBlockFor` (`apps/web/src/utils/portal-stream.util.ts:73`).
- **Reload** renders stored blocks.
- **Reconnect** (`replayTurn`, `:1277-1325`, #504) re-derives blocks from the stored `tool-result` parts with the *current* capabilities. An old turn's old-shape results simply build no block.

### Today's result shapes (none matches `{ operation, entity, items }`)

| Tools | Returns | Atomicity |
|---|---|---|
| policy / role / group create, update | `{ success, policy\|role\|group }` | single |
| policy / role / group delete, `grant_revoke`, `member_remove` | `{ success, id }` / `{ success, userId }` | single |
| `group_set_members` | `{ success, group }` | set replace |
| `member_set_roles` / `member_set_groups` | `{ success, userId, roles, roleSlugs }` / `{ success, userId, groupIds }` | set replace |
| `grant_share` | `{ success, grant }` | single |
| `invitation_revoke` | `{ success, invitationId, status }` | single |
| curated view create, update / delete | `{ success, curatedView }` / `{ success, … }` | single |
| `curated_view_share` | `{ success, grant }` or `{ success, revoked }` (`share.tool.ts:33-59`) | single |
| `curated_view_attach` / `detach` | `{ success, stationId, added[], alreadyAttached[] }` / `{ …, removed[], notAttached[] }` (`attach.tool.ts:52-63`, `:92`) | all-or-nothing |
| tag create, update / delete | `{ success, entityTag }` / `{ success, id, removedFrom }` | single |
| `tag_assign` / `tag_unassign` | `{ success, results: [{ type, id, tagId, status }] }`, status `assigned \| already_assigned`, `removed \| not_assigned` (`tag-assign.tool.ts:42-48`) | **all-or-nothing**: one refusal applies nothing |

- **Refusals:**
  - rbac: a 403 is re-thrown and becomes `TOOL_PERMISSION_DENIED` (`rbac-tool.util.ts:44-62`).
  - views and tags: also map a 404 to `TOOL_TARGET_NOT_FOUND`.
- **No tool has true partial success.**

### Where a link could go

- **Pages that exist** (`ApplicationRoute`, `apps/web/src/utils/routes.util.ts:3`):
  - a curated view (`/views/$viewId`);
  - a station (`/stations/$stationId`);
  - an entity and a record;
  - the tags list (`/tags`, no per-tag page);
  - Settings `?tab=members` and `?tab=access`.
- **No page exists for a role, policy, group, tag or member.** Access authoring's Policies / Roles / Groups sub-tab is component state (`modules/AccessAuthoring/AccessAuthoring.component.tsx:86-90,167`) and has no URL.

### Agent contract

- `system.prompt.ts` lists which blocks each pack renders:
  - `entity_management`: `["mutation results"]` (`:511`);
  - `member_management`: `["invitations"]` (`:708`);
  - rbac (`:658`), view (`:769`), tag (`:849`): `[]`.
- The framing rule is at `:1722-1731`.
- **Guards:**
  - Schema parity: `builtin-toolpack-schema-parity.test.ts`.
  - Coherence over all capabilities: `builtin-toolpacks.test.ts:139`. Member and view packs `writes: []` with no descriptor: `:481-488`, `:534`. The write-gated set: `tool-capabilities.test.ts:49`.
  - Nothing yet ties `computeShape: "mutate"` to a result kind.

## The design space

### Decision 1 — letting control-plane writes declare `mutation-result`

- **A. Relax the rule.** `mutation-result` is coherent with `writes: []` when `computeShape` is `mutate`. `progress` keeps requiring writes.
- **B. Give them real `writes[]`.** That drags them onto the descriptor gate and off read-only stations, which the issue rules out.
- **C. A new field** (`plane: "control"`) that the rule reads.

| | A | B | C |
|---|---|---|---|
| Keeps read-only stations and service authz | yes | no | yes |
| New vocabulary | none | none | a field on every capability |
| Custom tools still refused | yes, by `customToolCapabilityError` | yes | yes |

**Lean: A.** `computeShape: "mutate"` already says "this tool changes state". The rule only has to stop equating "changes state" with "writes entity data". The custom-tool refusal is independent and stays, with its comment corrected.

### Decision 2 — the block's item shape and relationships

- **A. Extend items.** Add `label` and `ref: { type, id }`, plus a block-level `target: { entity, ref, label }` for relationship verbs ("Attached 3 views to station Sales"), so items are always the many side.
- **B. A separate `relationship-result` block type.** That means a second renderer, a second guard, and the agent framing two kinds.

**Lean: A.** One block, one framing rule. The `target` carries the shared side, so attach, share, assign and set all read the same way. `entity_management` items keep working, since every new field is optional.

### Decision 3 — the verbs

- Add `attached`, `detached`, `shared`, `revoked`, `assigned`, `unassigned`.
- For `group_set_members` / `member_set_roles` / `member_set_groups`, the choices are:
  - **(a)** a `set` verb listing the resulting set;
  - **(b)** compute the diff and report `assigned` + `unassigned`.

  The services return only the final set, so (b) needs a before-read or a service change.

**Lean: (a) `set`.** It's honest to what the call did: "Roles set for alice@…: Editor, Viewer". Rendering the diff is a later improvement if anyone asks.

### Decision 4 — partial success with all-or-nothing tools

- **A. Contract only.**
  - The block gains `unchanged[]`: no-op items such as `already_assigned`, `alreadyAttached`, `notAttached`, each `{ ref, label, reason }`.
  - It also gains `refused[]`: `{ ref?, label, code, reason }`.
  - Tools keep their atomicity, so `refused[]` stays empty until a tool reports per-item refusals.
- **B. Also make assign, attach and set-members partial,** applying what's allowed and refusing the rest. That changes behaviour the agent relies on.

**Lean: A.** No tool silently changes semantics. `unchanged[]` covers what the tools report today, and `refused[]` is ready for any tool that later goes partial. Per the issue, a call where everything was refused still produces no block, and the agent relays the typed refusal.

### Decision 5 — links

- **A. Link only real detail pages:** curated view, station, entity, record. Everything else is plain text.
- **B. Link to the nearest surface:** a member to Settings → Members, a role, policy or group to Settings → Access, a tag to `/tags`. That's a page, but not the object.
- **C. Build detail routes** for role, policy, group, tag and member first.

| | A | B | C |
|---|---|---|---|
| Link opens *that* object | yes | no (a list or tab) | yes |
| Scope | small | small | large: five new pages |
| Matches the issue's "when one exists" | yes | stretches it | goes past it |

**Lean: A**, with B for members only if you want it (Settings → Members does list the member). It's the honest reading of "links when a detail page exists", and the issue doesn't ask for new pages. A follow-up can make Access authoring addressable.

### Decision 6 — where a link's href comes from

- **A. The server sends `ref: { type, id }`, and the web maps types to routes.** A web-registered renderer passes `linkComponent={RouterLink}` and a `hrefFor(ref)` resolver, the help and invitation pattern.
- **B. The server sends `href`.** That couples API results to web routes, and a stored transcript freezes the URL.

**Lean: A.** Routes stay the web's business, so a route rename doesn't strand old transcripts. Core stays router-free.

### Decision 7 — validation and limits

The mutation-result arm parses nothing today. The lean:
- **Parse:** `safeParse` the extended schema in `resolveDisplayBlock` (an invalid result builds no block, as help and invitation do).
- **Cap:** at most 50 items, with `count` the true total. A `tag_assign` over hundreds of objects shouldn't store a huge block.
- **Guard:** fail CI when a built-in `mutate` tool declares any kind other than `mutation-result`, `progress` or `invitation`.

## Tradeoff comparison

| | Relax rule (1A) | Extend items + target (2A) | `set` verb (3a) | `unchanged` + `refused` (4A) | Real pages only (5A) | `ref` → web route (6A) |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| Touches behaviour | no | no | no | no | no | no |

## Recommendation

1. **Coherence:** `mutation-result` is coherent with `writes: []` for `computeShape: "mutate"`. `progress` still requires writes, and `customToolCapabilityError` still refuses `mutation-result` for custom tools (its comment updated).
2. **Verbs:** `MutationOperationSchema` adds `attached`, `detached`, `shared`, `revoked`, `assigned`, `unassigned`, `set`.
3. **Items and target:** an item adds optional `label` and `ref: { type, id }`. The block adds optional `target`, `unchanged[]` and `refused[]`, and `count` stays the true total with at most 50 items stored.
4. **Server:** `resolveDisplayBlock` parses the result against the extended schema and builds no block when it fails, or when nothing changed and everything was refused.
5. **Tools:** every listed rbac, member, view and tag write declares `mutation-result` and returns `{ success, operation, entity, items, target?, unchanged?, refused? }`. Atomicity is unchanged.
6. **Web:**
   - Register a mutation-result renderer with `RouterLink` and a `ref` → route map: curated view, station, entity, record. Other types render as plain text.
   - The core block renders verbs, target, unchanged and refused, with axe asserted.
7. **Agent contract:** the rbac, member, view and tag packs list `"mutation results"` in `system.prompt.ts`. Each tool's description and its `builtin-toolpacks.ts` mirror say what the block shows.
8. **Guard:** a test fails CI when a built-in `mutate` tool's `resultKind` isn't `mutation-result`, `progress` or `invitation`.

## Open questions

1. **Should a member link to Settings → Members?** It's the one list that shows that object. **Lean:** no, keep 5A pure. A link that doesn't open the object reads as broken.
2. **Should `entity_management` adopt `label` and `ref`?** It would make records and entities link. **Lean:** yes for `ref`, since records and entities have pages. Its shapes are otherwise unchanged, as the issue requires.
3. **Should `curated_view_share` revoke use `revoked` or `deleted`?** **Lean:** `revoked`, with the view as the item and the principal as the `target`. `grant_revoke` the same.
4. **Does `replayTurn` need anything?** Old turns' stored results don't parse under the new schema, so they build no block, which is what they had. **Lean:** no change, with a test pinning it.

## Enterprise-scale considerations

- **Concurrency & correctness:** display only; tools keep their transactions and atomicity. Lean: N/A beyond the no-semantics-change rule.
- **Accuracy & auditability:** the block is a transcript record, not an audit trail; the audit log is separate. Lean: render only what the service result says, never a re-read.
- **Failure modes:** a result that doesn't parse builds no block and the agent's prose still reports the change. Lean: fail closed on the block, never on the tool.
- **Scale & unbounded growth:** a bulk assign could list hundreds of items. Lean: store at most 50 items, with the true `count`.
- **Multi-tenancy:** labels come from the org-scoped service result. Links render for every viewer, and pages enforce access on open (decided in the PRD). Lean: as above.
- **Contract stability:** `ref.type` is an open enum the web maps. New pages light up links without touching stored blocks. Lean: as above.
- **Data lifecycle:** stored blocks keep their links after an object is deleted (decided in the PRD). Lean: N/A beyond that.

## What this doesn't decide

- **Detail pages** for roles, policies, groups, tags or members: a separate, larger ticket.
- **Partial-success semantics** for any tool: that would change behaviour the agent relies on.
- **Read tools' rendering,** and the `invitation` and `bulk-job-progress` blocks: out of scope in the issue.

## Next step

`docs/SYSTEM_TOOL_MUTATION_RESULTS.spec.md` pins the extended block schema, the coherence rule, each tool's result mapping and the `ref` → route table. `docs/SYSTEM_TOOL_MUTATION_RESULTS.plan.md` slices it roughly as follows:

1. Core contract and capability rule, with the guard.
2. The core block's rendering.
3. The web renderer with links.
4. The tools, one slice per pack (rbac, member, view, tag), each with its prompt and mirror sync.
