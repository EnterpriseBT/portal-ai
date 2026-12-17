# Whose access a pin runs with — Discovery

**Issue:** [EnterpriseBT/portal-ai#1248](https://github.com/EnterpriseBT/portal-ai/issues/1248)

**Why this exists.** A pin's data runs as its definer (#640), and the definer is always one person. When that person leaves or loses access, every viewer's pin empties, and when their access changes, the pin changes for everyone with no edit to it. A team's shared report depends on one individual. Some shared pins need the opposite: one pin that shows each viewer their own data, instead of an admin keeping one pin per region.

This ticket gives a pin one setting, **whose access it runs with**: a person (today's default), a group (publishing), or each viewer. The group mode needs the permission engine to answer "can this group read X" with no person present. That is an engine capability the custom-logic work (scheduled workflows, recomputes) will reuse. So this is the ticket that lets a permission set start from a principal rather than a user, and pins are its first consumer.

## The current shape

### Permission engine

| Piece | Location | Note |
|---|---|---|
| Set loading | `apps/api/src/services/permission.service.ts:127-175` (`loadSet`) | Principals = `user:<id>` + `ctx.roles` + the user's groups (`userGroups.findGroupIdsByUser`, :149); policy statements and grants flattened into one `PermissionSet` |
| Context | `permission-set.ts:25` | `PermissionContext = {userId, organizationId, roles}`; nothing models a non-user caller |
| Resolution | `permission-set.ts:404` (`resolve`), `:418-437` (`matches`) | deny → allow → implicit deny; `created_by_caller` = `createdBy === ctx.userId`; `created_by_system` = system id; #1127's `created_by_caller_or_system` (:447) |
| SQL visibility | `permission-set.ts:310, 348-353` (`visibilityPredicate`) | emits `createdBy = ctx.userId` for caller conditions |
| Roles | `user-roles.repository.ts:77` (`findEffectiveRoleNames`) | no implicit member role: MemberAccess applies only through an assigned `member` role |
| Capabilities | `object-capabilities.service.ts:42-75`; `permission.service.ts:100, 209, 218, 245` | `share` added for a `SHAREABLE` set; `CREATE_RULES` has pin = `owned` |
| Refusal copy | `permission-refusal.ts` (`permissionDenied`, `resourcePhrase`) | `resource.share` has a phrase; a new verb falls back to the generic message |

### RBAC vocabulary (`packages/core/src/models/permission.model.ts`)

`PERMISSION_VERBS` (:26), `SHAREABLE_RESOURCE_TYPES` (:141), `objectCapability` (:348), `RESOURCE_CAPABILITIES` (:363, whose `"*"` row lists verbs explicitly at :400), `isVerbValidForResource` (:447), `validateStatement` (:468) and `POLICY_PRINCIPAL_TYPES = [user, role, group]` (:521). `resource.<verb>` normalizes generically (`permission-set.ts:374`; agent gate `permission-gate.service.ts:134`). The policy editor's verb menu is `verbsForResource(type)` (`apps/web/src/modules/AccessAuthoring/StatementEditor.component.tsx:22-60, 237`). `share` reached members through `SEED_SYSTEM_POLICIES.MemberAccess` (`seed.service.ts:800-813`, deterministic `sysstmt:` ids) plus the backfill `drizzle/0106_backfill-member-share-delete.sql`.

### Groups and grants

`GroupService.remove` (`group.service.ts:315-366`) takes `GrantService.lockPrincipal` exclusively (`grant.service.ts:279`), hard-deletes the group's grants, soft-deletes memberships, attachments and the group, and audits it. A group a caller can't read is treated as absent (`group.service.ts:52-58`; MemberAccess allows `read group`, `seed.service.ts:760`). Authoring groups is Enterprise-only (`EntitlementService.customRbacEntitled`, `entitlement.service.ts:270`; `tier-catalog.ts:57, 266-284`; `GroupService.gate`, `group.service.ts:32-40`), but sharing with a group or role is never entitlement-checked.

### Pins

| Piece | Location | Note |
|---|---|---|
| Definer types | `packages/core/src/models/portal-result.model.ts:26-48` | `["user","role"]`; columns `portal-results.table.ts:51-54`, text with no CHECK (`drizzle/0124_pin-definer-columns.sql`) |
| Write site | `portal-results.router.ts:263-265` | create always writes `user` + caller; nothing rebinds |
| Live check | `pin-definer.service.ts:6, 64-82` | "checked live, never swept"; non-`user` → `500 PORTAL_RESULT_DEFINER_UNSUPPORTED` |
| Unavailable | `pin-definer.service.ts:89-107` | 422: neutral `PORTAL_RESULT_DATA_UNAVAILABLE` for viewers, `PORTAL_RESULT_DEFINER_ACCESS_LOST` for managers; stale references map here too |
| Display | `pin-definer.service.ts:178-213`; `PinnedResultCard.component.tsx:81-88`; `PinnedResultDetail.view.tsx:108-110, 222-224, 386-388` | "Data as {name} sees it" |
| Recipe | `d3-widget.contract.ts:33-43`; `portal-result-pin.service.ts:83-200` | `pipeline = {sql, stationId, organizationId, transform?}`; SQL names views **by key**; no view or entity ids stored |
| Execution | `portal-viz-refresh.service.ts:178-244` (`executePin`) | asserts definer, runs as `userId = definerId` |
| Session | `portal-sql.service.ts:612-690` (`resolveGrantedViewColumns`), `:1230-1264` (`resolveViewsForSession`, memo key `views:${stationId}:${userId}:${orgId}`) | station views ∩ readable; each becomes a temp view named by its key |
| Handle reads | `pin-definer.service.ts:119-175` (`authorizeHandleRead`) | checks `definerPrincipalId === handle.userId` per page |
| Tiles | `portal-map-tile.service.ts:670-697, 1594-1662` | `scopeHash` over session DDL (`portal-sql.service.ts:349-358`) in the ETag; no server cache |
| Dissolve | `map-dissolve-geometries.table.ts:47-114`; `dissolve-precompute.service.ts:208-229` | keyed by owner + `scope_hash`; precompute per definer; unserved scopes reaped |
| Client cache | `apps/web/src/api/keys.ts:251`; `portal-results.api.ts:63-80` | `portalResults.data(id)`, no viewer in the key |
| Editing | `portal.contract.ts:196-198`; `portal-results.router.ts:764` | rename only; #1265 (Editable pins) not started |
| Agent | `apps/api/src/tools/rbac/*.tool.ts`; `builtin-toolpacks.ts:1367+, 1569-1610` | `grant_share` accepts `pin`; no pin tools exist |

## The design space

### Decision 1 — How the engine evaluates a group

**A. Sentinel user id.** Build the existing context with an impossible `userId`, so `created_by_caller` never matches. **B. Principal-typed context.** `PermissionContext` gains `principal: {type: "user", id} | {type: "group", id}`, `loadSetForPrincipal` loads only that principal's attachments and grants, and `matches` / `visibilityPredicate` treat caller conditions as false (SQL `false`) when there is no user.

| | A sentinel | B principal-typed |
|---|---|---|
| Blast radius | none | every `ctx.userId` reader must handle `null` |
| Failure mode | a sentinel compared in SQL or audit fails open or reads oddly | the type checker finds every site |
| Reuse (workflows, recomputes) | a hack to copy | the capability the issue asks for |

**Lean: B.** It's a security boundary, and B makes "no caller" a type the compiler checks rather than a magic string. `assertStatementsWithinBoundary` never runs for a group set (nothing is authored as a group).

### Decision 2 — What a group's access includes

**A.** Only the group's own policy attachments and grants. **B.** Those plus the org's member role, since every group member is at least a member.

**Lean: A.** The acceptance criterion is "exactly the data that group can read, whoever views it". B makes a pin's output depend on how the member role is configured, which the publisher didn't choose and can't see in the group.

### Decision 3 — Who may publish as a group

Membership alone (the issue) versus a new grantable resource "use group". There's also a gap the issue doesn't name. Deny wins across all of a person's principals, so a member whose own role denies view X still can't read X, while the group can. Publishing as that group would show X to everyone, the publisher included: **a deny bypass**.

**Lean:** require `publish pin:<id>` **+** membership **+** `read group:<id>` (an unreadable group is absent, `group.service.ts:52-58`), **+** a boundary check that every view the group-run pin reads is readable by the publisher, refused like `RBAC_GRANT_EXCEEDS_BOUNDARY`. Membership stays the "may use" test, with no new resource.

### Decision 4 — Each-viewer execution: finding the viewer's source

The recipe names views by key, with no entity ids. Three options:

- **A.** Rewrite the SQL per viewer.
- **B.** Record each referenced view's `connectorEntityId` on the pin, and build each viewer's session with **the viewer's chosen view of that entity aliased to the original key**, reusing `resolveViewsForSession`'s temp-view naming.
- **C.** Viewer mode only for single-entity pins.

| | A rewrite | B alias | C single |
|---|---|---|---|
| SQL safety | parse and rewrite user SQL | SQL untouched | untouched |
| Multi-entity pins | yes | yes | no |
| New state | none | `sources[]` on the pipeline + a per-viewer choice | none |

**Lean: B.** Record `sources: [{key, viewId, connectorEntityId}]`: at materialize for new pins, and from the definer's session when an existing pin switches mode. A viewer's candidates are the views of each entity they can read whose projection covers the columns the SQL uses (planning settles this, as today's `STALE_REFERENCE` does), so the picker never offers a source that fails. The default is the first candidate by label, and the choice is stored per (pin, user) in a small `pin_viewer_sources` table. No candidate means the neutral unavailable state.

### Decision 5 — Group deletion

Freeze the pin as unpublished, reassign it to whoever deleted the group, or leave it bound to the deleted group.

**Lean: stay bound, checked live.** `assertDefinerActive` sees the soft-deleted group and returns a new `PORTAL_RESULT_DEFINER_GROUP_DELETED` 422: neutral for viewers, and "Published as a deleted group — choose whose access it runs with" for anyone with `publish pin`. That keeps #640's "checked live, never swept". Reassigning to the deleter silently gives a pin to someone who didn't publish it.

### Decision 6 — What changing the setting requires

| To | Requires | Why |
|---|---|---|
| Group | `publish` + Decision 3 | widens whose access viewers see |
| A person (unpublish, or from viewer) | `publish`; the caller becomes the definer | viewers start seeing the caller's data, which is a widening too |
| Each viewer | `write` (the issue) | can only narrow |

New verb `publish`, pins only. MemberAccess gains `allow publish pin created_by_caller` (seed + backfill, mirroring `share`), so today's creators keep control of their own pins.

## Tradeoff comparison

| | D1 principal ctx | D2 group-only | D3 member + boundary | D4 alias | D5 bound + live | D6 publish verb |
|---|---|---|---|---|---|---|
| Migration | no | no | no | yes (`pin_viewer_sources`; `sources` in JSON) | no | yes (MemberAccess backfill) |
| Core contract | yes | no | new error code | yes | new error code | yes |
| Security review weight | high | med | high | high | low | med |

## Recommendation

1. `PermissionContext` carries a typed principal. `PermissionService.loadSetForPrincipal({type: "group", id, organizationId})` loads only that group's attachments and grants, and caller conditions evaluate false (SQL `false`) for it.
2. `resolveGrantedViewColumns` / `resolveViewsForSession` take a principal. The memo key becomes `views:${stationId}:${principalKey}:${orgId}`.
3. `publish` joins `PERMISSION_VERBS` and `RESOURCE_CAPABILITIES["*"]`; `PUBLISHABLE_RESOURCE_TYPES = ["pin"]`; `objectCapability` and `ObjectCapabilitiesService` add it for pins; `permissionDenied` gets a `resource.publish` phrase; MemberAccess gains `allow publish pin created_by_caller`, with a backfill migration.
4. `PIN_DEFINER_PRINCIPAL_TYPES` becomes `["user", "group", "viewer"]`. `role` is dropped, since no row uses it and only create writes the column (verify with a count before the cut). A `viewer` row's principal id is null.
5. `PUT /api/portal-results/:id/definer` with `{type: "user"} | {type: "group", groupId} | {type: "viewer"}`, checked per Decision 6. A group needs membership, a readable group and the boundary check. `POST …/definer/preview` returns before/after output for the caller.
6. `assertDefinerActive` handles a group (live, in the org, not deleted → else `PORTAL_RESULT_DEFINER_GROUP_DELETED`) and a viewer (the requester is the principal). `authorizeHandleRead` compares the handle's principal key, not just a user id.
7. Viewer mode: record `sources` on the pipeline; build each viewer's session by aliasing their chosen readable view to each key; store choices in `pin_viewer_sources`; the client data key gains the viewer's source set; tiles follow `scopeHash`. Dissolve precompute runs lazily per viewer scope (no fan-out at switch time).
8. Share dialog: `GET /api/portal-results/:id/exposure` returns per-source row and column counts as the definer sees them; viewer-mode pins say each person sees only their own data.
9. Web: one "Whose access does this pin run with?" control on `PinnedResultDetail`, with an async group picker; cards and detail say "Data as <name> sees it" / "Published as <group>" / "Your data".
10. Agent: no publish tool in this ticket (Open question 4).
11. Docs: glossary, FAQ and troubleshooting entries (refused publish, deleted group, no readable source), the release note, and `DEPLOYMENT_SECURITY_REVIEW.md` if the review template lists pin access.

## Open questions

1. **Editable pins comes after this ticket, so its "editing interplay" deliverable has nothing to bind to.** Pins are rename-only today. Lean: drop it here and record the rule ("a base edit on a group- or viewer-run pin is limited to views both the editor and the definer side can read") as an acceptance criterion on #1265.
2. **Tier.** Groups can only be authored on Enterprise, so publishing is effectively Enterprise wherever groups exist, while viewer mode needs no groups. Lean: no new entitlement. Publishing follows group availability, and viewer mode is on every tier (core loop, never an upsell).
3. **Should viewer mode's candidates be limited to the pin's station?** Lean: no. Any readable view of the entity counts, because running as the viewer can't show more than they already read, and the pin is already detached from its station's session. The phase-2 "pin sources" ticket drops the station dependency anyway.
4. **An agent publish tool?** No pin tools exist, and publishing widens access. Lean: not in this ticket. Pins get an agent surface in their own ticket, where the first pin tool can be designed with its server-side gate.
5. **Exposure counts cost** one `COUNT(*)` per source as the definer whenever the share dialog opens. Lean: acceptable if bounded by the same statement timeout as queries, and shown as "about N" when the count times out.
6. **Does dropping `role` from the definer types break anything?** The comment at `portal-result.model.ts:26` anticipated role-rebinding for team shares, and the issue's own out-of-scope list excludes roles as definers. Lean: drop it.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the definer change runs in one transaction that takes `GrantService.lockPrincipal` shared on the target group, so a concurrent group delete either finishes first (and the publish is refused as not found) or waits. The viewer choice is an upsert on (pin, user).
- **Accuracy & auditability.** Lean: every definer change is audited (`pin.definer.change` with from/to principal), like `group.delete`. "Whose access did this pin show on day X" is then answerable from the audit log.
- **Failure modes.** Lean: fail closed everywhere. An unresolvable group, a deleted group or a viewer with no source gives the 422 unavailable state, never the definer's or the publisher's data. Exposure counts degrade to "about", and the share still proceeds.
- **Scale & unbounded growth.** Lean: viewer mode multiplies sessions and dissolve scopes by viewers. Sessions are per request (memoized), dissolve is lazy and reaped by the existing retention purge, and `pin_viewer_sources` grows at most pins × viewers, with soft deletes cascading on pin delete.
- **Multi-tenancy.** Lean: a group definer must be in the pin's org, checked on every run. `loadSetForPrincipal` filters by `organizationId` like `loadSet`.
- **Contract stability.** Lean: the principal-typed context is the seam the workflow and recompute tickets plug into. The definer API takes a discriminated union, so a future principal type (a service identity) is additive.
- **Data lifecycle.** N/A because there are no retention windows here. Choices and audit rows follow the pin's lifecycle.

## What this doesn't decide

- Base-edit rules: owned by #1265 (Open question 1).
- Running workflows or recomputes as a group: they reuse Decision 1 in their own tickets.
- Pin sources (pins without a station) and views that refer to the viewer: Phase 2 tickets (#1389, #1388) built on this one.
- Boards (#1386, #1387): tiles run as their pins, so nothing here changes for them.

## Next step

`/spec 1248` fixes the definer API, the error codes, the `sources` shape and the migrations. `/plan 1248` slices them TDD-first:

1. The principal-typed engine and the group set.
2. The `publish` vocabulary with its seed and backfill.
3. Definer types, live checks and group execution.
4. The publish route, boundary check and preview.
5. Viewer mode: sources, alias session, picker, cache keys.
6. The web access control, labels and share exposure.
7. Docs.
