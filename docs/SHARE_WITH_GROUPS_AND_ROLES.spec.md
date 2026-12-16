# Share with groups and roles — Spec

The contract for sharing a station, pin or curated view with an org group or a role. It covers the `read group` / `read role` vocabulary that decides who may see and target them, the share-grantee search, the group- and role-delete cascade, and stream re-authorization. Builds on [`SHARE_WITH_GROUPS_AND_ROLES.discovery.md`](SHARE_WITH_GROUPS_AND_ROLES.discovery.md) · [#845](https://github.com/EnterpriseBT/portal-ai/issues/845).

## Key decisions (flag for review)

1. **Visibility is ordinary RBAC** (discovery D1, decided). `group` and `role` become permission resource types with the single verb `read`. `MemberAccess` allows `read group` and `read role` unconditionally, so by default every member can share with any group or role. An admin hides one with `deny read group:<id>` / `deny read role:<id>`, authored in the existing policy editor.
2. **`read` is the one test** for listing a group or role in the picker, accepting it as a grantee, naming it in a share list or agent card, and reading its member list. One the caller can't read answers exactly like one that doesn't exist.
3. **"The team" needs no `read role`.** It is the base member role (`sysrole:<org>:member`), always offered and always shareable. A `{type:"role"}` naming that id is the same principal and the same rows, labelled "The team", and the picker never lists it as a role.
4. **Group or role delete hard-deletes its grants** in the delete's transaction (D3). Rows written before the cascade existed label as "Removed group" / "Removed role".
5. **Member lists reveal only readable groups and roles** (discovery open question 1, decided): `GET /api/groups/:id/members` needs `read group:<id>`. `GET /api/organization/members` drops from each member's `groupIds` / `roleSlugs` any group or role the caller can't read.
6. **Picker search matches display names** (discovery open question 2, decided). System role names are their slugs (`seed.service.ts:646`), so searching names already finds "admin".
7. **Server freshness stays per request.** There is no cache to invalidate. The client converges through `onPermissionDenied`, and the open portal-events stream re-authorizes on its existing 25s heartbeat with **freshly resolved roles**, ending the stream on a deny.
8. **Sharing with a group or role is not tier-gated.** The picker offers whatever groups and roles exist; their authoring stays behind `customRbac`.

## Scope

### In scope
- Core: the grantee union, the grantee-search contract, the `group`/`role` resource vocabulary, and the share mirror in `builtin-toolpacks.ts`.
- API: GrantService mapping, existence and read checks, and batched labels; `GET /api/grants/grantees`; the group/role-delete cascade; member-list filtering; a one-query grant gather; portal-events stream re-authorization; the `MemberAccess` seed plus its backfill migration.
- Web: `ShareDialog`'s async grantee picker and its share-list labels; capability refresh after membership edits.
- Agent: `share_grantee_search`, the grantee wording in the `grant_share` / `curated_view_share` descriptions, principal labels, and `system.prompt.ts`.
- Docs: glossary, FAQ, troubleshooting, the release note, and the OpenAPI text.

### Out of scope
- Publishing a pin as a group (#1248).
- A web undo toast for shares. The #1173 undo path is the agent's, and it works generically.
- A push "permissions changed" channel. A portal turn already running keeps the permission set it started with (its 15-minute cap bounds it).
- Cleanup of policy statements that name a deleted group's id (`deny read group:<id>`). They are inert, since no object has that id.
- Making other object types shareable.

## Surface

### Core — `packages/core/src/models/permission.model.ts`
- `PERMISSION_RESOURCE_TYPES` (`:46`) gains `"group"` and `"role"`.
- `RESOURCE_CAPABILITIES` gains `group: { verbs: ["read"], instanceScope: true, ownership: false }`, and the same for `role`.
- `INSTANCE_SEARCHABLE_TYPES` (`:333`) gains `"group"` and `"role"`. That puts them in the policy editor's object picker (`StatementEditor.component.tsx:252,278`) with no web change.
- `OWNERSHIPLESS_RESOURCE_TYPES` gains `"group"` and `"role"`, so `can("resource.read", {type:"group", id})` and the authoring boundary resolve by verb + id, with no `createdBy`.

### Core — `packages/core/src/contracts/grant.contract.ts`
```ts
export const ShareGranteeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string() }),
  z.object({ type: z.literal("team") }),
  z.object({ type: z.literal("group"), groupId: z.string().min(1) }),
  z.object({ type: z.literal("role"), roleId: z.string().min(1) }),
]);

/** `GET /api/grants/grantees` — who the caller may share with. */
export const ShareGranteeSearchRequestQuerySchema = z.object({
  q: z.string().max(120).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const ShareGranteeOptionSchema = z.object({
  grantee: ShareGranteeSchema,
  /** "The team", a member's email (else name), a group's or role's name. */
  label: z.string(),
});
export const ShareGranteeSearchResponseSchema = z.object({
  options: z.array(ShareGranteeOptionSchema),
});
```
`GrantViewSchema.principalLabel`'s doc becomes: a member's email or name, "The team", a group or role name, "Hidden group/role" (unreadable) or "Removed group/role" (gone). The module header's "`station` | `pin`" becomes the three types. Every type is exported from `@portalai/core/contracts`.

### API — `apps/api/src/services/grant.service.ts`
- `ResolvedPrincipal.principalType` becomes `PolicyPrincipalType`.
- `granteePrincipal(organizationId, grantee)`: `group` → `{group, groupId}`; `role` → `{role, roleId}`, where the member sysrole id equals team's principal.
- `resolvePrincipal(caller: PermissionContext, grantee)` (it previously took `organizationId`):
  - **team**: as today.
  - **user**: as today (`400 RBAC_GRANTEE_NOT_MEMBER`).
  - **group**: `groups.findById` must be live with `organizationId === caller.organizationId`, and `set.can("resource.read", {type:"group", id})` must hold. Otherwise `404 RBAC_GRANTEE_NOT_FOUND`, "That group or role doesn't exist or you can't see it." Label: its name.
  - **role**: the same through `roles.findById`. The member sysrole short-circuits to team.
- `share` calls `resolvePrincipal` **inside the transaction, after `lockAndReadShare`**, so a group deleted concurrently can't gain a grant after its cascade ran. `group.service`'s and `role.service`'s removes take the same advisory lock namespace per principal (`grant-principal:<org>:<type>:<id>`) before their cascade.
- `unshare`: `shareeLabel` handles `group` and `role`. The name shows if the principal exists, is in the org and is readable; otherwise "That group" / "That role". It never refuses, as today.
- `list` → `GrantService.labelPrincipals(caller, rows)`: one batched lookup per type (new `findByIdsIncludingDeleted` on the users, groups and roles repositories, so a missing row can be told from an unreadable one) plus one `loadSet`. It applies the label rules above.
- `revoke`: unchanged. It needs `resource.share` on the object, not `read` on the principal, so a hidden group's share can still be revoked.

### API — `apps/api/src/services/principal-label.service.ts` (new)
`PrincipalLabelService.labels(caller, principals: {principalType, principalId}[]): Promise<Map<string, string>>`, keyed `type:id`. It is the one implementation behind `GrantService.labelPrincipals` and `ControlPlaneLabels.principal`. The latter's signature becomes `principal(caller: PermissionContext, type, id)` and returns `{entity: "the team"}`, `{entity: "member", label}`, `{entity: "group", label}` or `{entity: "role", label}`.

### API — `apps/api/src/services/share-grantee.service.ts` (new)
`ShareGranteeService.search(caller, q, limit): Promise<ShareGranteeOption[]>`. The order is fixed: team (when `q` is empty or "the team" contains it), then members, groups and roles, each capped at `limit`, and the whole response capped at `limit`.
- **Members**: `organizationUsers.searchMembers(organizationId, q, limit)` (new). It joins users, filters live members by `ILIKE` on email or name with `ilikeContains`, and orders by email then id.
- **Groups / roles**: `RbacObjectSearchService.search(caller, "group" | "role", q, limit)`. `SEARCH_CONFIG` (`rbac-object-search.service.ts`) gains `group` (groups: `name`) and `role` (roles: `name`). Roles exclude `sysrole:<org>:member`. The visibility predicate already applies `read` with instance denies (`permission-set.ts` `visibilityPredicate`).

### API — `apps/api/src/routes/grant.router.ts`
`GET /api/grants/grantees?q&limit`, registered before `/:id`. It parses with `ShareGranteeSearchRequestQuerySchema`, failing with `400 GRANT_INVALID_QUERY` via `invalidPayload`. It needs only org membership, the same boundary as the member list (`seat.service.ts:224-232`). It carries an `@openapi` block that `$ref`s a registered `ShareGranteeSearchResponse`, and its row in `route-authorization.map.ts` is classified as a read with no locks. The POST and DELETE OpenAPI text is fixed: grantees name group and role, and `resourceType` adds `curated_view` (`:30-37,125`).

### API — `ApiCode`
`RBAC_GRANTEE_NOT_FOUND` is added beside `RBAC_GRANTEE_NOT_MEMBER` (`api-codes.constants.ts:162`).

### API — lifecycle and engine
- `GroupService.remove` / `RoleService.remove` (`group.service.ts:296`, `role.service.ts:323`): inside the existing transaction, after the advisory lock above, call `permissionGrants.hardDeleteByPrincipal(org, "group" | "role", id, tx)`. The returned count goes into the RBAC audit entry's metadata as `grantsRemoved`.
- `GroupService.listMembers` (`group.service.ts:156`): after `load`, a caller without `read group:<id>` gets the same 404 that `load` throws for a missing group.
- `SeatService.listMembers` (`seat.service.ts:224`): load one set; filter each member's `groupIds` to readable groups and `roleSlugs` to readable roles. The member role's slug always stays.
- `PermissionGrantsRepository.findByPrincipals` (`permission-grants.repository.ts:33`) becomes one query: `organization_id = ? AND (principal_type, principal_id) IN (…)`, built as `or(and(eq, eq)…)`. Same result set.

### API — `apps/api/src/routes/portal-events.router.ts` (`:505`)
Each 25s heartbeat re-authorizes:
- re-resolve `roles` with `userRole.findEffectiveRoleNames(userId, org)`;
- re-run `PortalAccessService.load(freshCtx, portalId)`.

On a throw, the stream sends `event: access-revoked` with `data: {}` and ends, cleaning up the subscriber the same way `close` does. An infra error during re-auth is logged and the stream is kept open (fail-open on availability only). Membership has already been checked server-side on every REST request, so this re-check bounds what a stream can deliver after a revoke, not what a user can do.

### API — seed and backfill
- `SEED_SYSTEM_POLICIES` → `MemberAccess` (`seed.service.ts:754`) gains `{allow, read, "group", null}` and `{allow, read, "role", null}`.
- Migration `0154_backfill-member-group-role-read.sql` follows `0111_backfill-member-data-delete.sql`:
  - `INSERT … SELECT` from live system `MemberAccess` policies, cross-joined with `(group), (role)`;
  - ids `sysstmt:<org>:MemberAccess:allow:read:<rt>:none` (byte-identical to the seed);
  - `created_by` written as `portalai_system_id()`;
  - `ON CONFLICT DO NOTHING`;
  - marker `-- backfill:member-group-role-read`.

### Web — `apps/web/src/components/ShareDialog.component.tsx`
- `ShareDialogUIProps`: `memberOptions` is replaced by `onSearchGrantees: (q: string) => Promise<SelectOption[]>`. Option `value` is the grantee serialised as `team` · `user:<id>` · `group:<id>` · `role:<id>`, and each option's icon names its kind (person, group, badge, team).
- The grantee field becomes `AsyncSearchableSelect` (`inputRef` from `useDialogAutoFocus`), defaulting to `team`, with `onSearchError` routed to the dialog's `FormAlert`.
- `handleShare` parses the value back into a `ShareGrantee`.
- The share list renders `principalLabel` with the same kind icon. Revoke is unchanged.
- The container drops `sdk.members.list`. New `sdk.grants.grantees()` is a `useAuthMutation` GET with `url: ({q, limit}) => …` and `dedupeInFlight` on; the container maps its options to `SelectOption`s.
- The station cascade is unchanged; each selected view share carries the same grantee.

### Web — capability refresh after membership edits
The group membership save (`GroupEditorDialog`), the member's groups save and the member role save (`MembersTab`), and group/role delete add `stations.root`, `portalResults.root`, `curatedViews.root`, `grants` and `organizations.current()` to their `invalidate`. The editor's own access can change, and share lists relabel.

### Agent
- **New** `share_grantee_search` (`apps/api/src/tools/rbac/share-grantee.tool.ts`):
  - input `{ query: string ≤120, limit?: 1–50 }`;
  - returns `{ options: [{ grantee, label }] }` from `ShareGranteeService.search`;
  - `costHint: free`, read-only, no lock;
  - listed in **both** `rbac_management` and `view_management`, like `MEMBER_LIST_TOOL` (`builtin-toolpacks.ts:1236`);
  - gets an agent-prefix budget.
- `granteeSchema` mirror (`builtin-toolpacks.ts:1223`): `enum: ["user","team","group","role"]` plus `groupId` and `roleId` fields, with the description "Who to share with: a member, the team, a group or a role; find them with share_grantee_search".
- `grant_share` and `curated_view_share` descriptions name group and role grantees and `share_grantee_search` (`grant.tool.ts`, `curated-view-share.tool.ts:22-24`). `grant_share`'s card `target` comes from `ControlPlaneLabels.principal`.
- `system.prompt.ts:613-618`: the discover-ids rule adds "a group or role to share with: `share_grantee_search`". `role_list` and `group_list` remain for authoring.

## Migration

`0154_backfill-member-group-role-read.sql` is data-only (above). No schema change: the `principal_type` CHECK already admits `group`/`role`, and `resource_type` is text with no CHECK. It is expand-only, so `lint:migrations` passes without a marker.

## Seed

The `MemberAccess` statements above. A new org gets them from `seedRbacSystemPolicies`; existing orgs get them from 0154, with ids identical across the two paths.

## TDD test plan

Run from each package with `npm run test:unit` / `npm run test:integration` (never jest directly).

### Core (`packages/core`)
- `src/__tests__/contracts/grant.contract.test.ts`: group/role grantees parse; empty `groupId`/`roleId` is refused; the search query defaults and bounds (limit 0/51 refused, `q` > 120 refused). **≈6**
- `src/__tests__/models/permission.model.test.ts` (verb matrix guard): `group`/`role` take only `read`, are instance-scoped and have no ownership; `verbsForResource("group")` is `["read"]`. **≈3**
- `strict-request-bodies.test.ts` still passes with the widened `ShareGrantRequestSchema`. **0 new**

### API unit (`apps/api`)
- `__tests__/services/grant.service.test.ts`:
  - `granteePrincipal` maps all four kinds; member sysrole equals team. **≈4**
  - `resolvePrincipal`: live readable group/role resolves with its name; deleted, foreign-org and denied ones each give `404 RBAC_GRANTEE_NOT_FOUND`, with identical message and body. **≈6**
  - `labelPrincipals`: one query per type for N rows; member sysrole "The team"; custom role name; group name; hidden; removed. **≈6**
- `__tests__/services/principal-label.service.test.ts`: the label rules, and the `ControlPlaneLabels.principal` shapes. **≈5**
- `__tests__/services/share-grantee.service.test.ts`: order team → members → groups → roles; caps; team omitted on a non-matching `q`; member sysrole never listed as a role; a denied group or role is absent. **≈6**
- `__tests__/services/permission-set.test.ts`: `allow read group` plus `deny read group:g1` → `can` false for g1 and true for g2; `visibilityPredicate("group")` excludes g1. **≈3**
- `__tests__/tools/share-grantee.tool.test.ts` and the `grant.tool` cases: group/role grantee card targets; schema-parity (`builtin-toolpack-schema-parity.test.ts`) updated. **≈5**
- `__tests__/services/tools.service.test.ts` agent-prefix budget for the new tool; `seed-backfill-coverage` / seed parity: `MemberAccess` read group/role statements. **≈3**

### API integration (`apps/api`)
- `__tests__/integration/grants-group-role.integration.test.ts`:
  - share a station, a pin and a curated view with a group, then with a custom role: a group member, a role holder and a non-member each see exactly the expected list rows, capabilities and by-id reads (read vs read-write; never `share`/`delete`). **≈8**
  - Sharer ceiling: a read-only sharer refused `read-write` for a group (`RBAC_GRANT_EXCEEDS_BOUNDARY`). **≈1**
  - Membership: add a user to the group → next request reads; remove → next request 404; assign/strip the role likewise. **≈4**
  - Revoke a group share by id → every member loses access at once. **≈1**
  - Conditional share/unshare with `expectedAccess` for a group grantee (match and 409). **≈2**
  - Delete the group / custom role → its grants are gone, the share list no longer shows it, and the audit entry carries `grantsRemoved`. A pre-seeded orphan row labels "Removed group". **≈3**
  - Deny: with `deny read group:g1` on the member role, g1 is absent from `GET /api/grants/grantees`, a share to it gives 404 `RBAC_GRANTEE_NOT_FOUND`, the share list labels an existing g1 share "Hidden group", `GET /api/groups/g1/members` gives 404, and `GET /api/organization/members` omits g1 from `groupIds`. **≈5**
  - Cross-org group id → 404 identical to a missing id. **≈1**
- `__tests__/integration/grant-grantees.integration.test.ts`: query validation (`GRANT_INVALID_QUERY`), search by email/name/group/role name, limit. **≈4**
- `__tests__/integration/portal-events-reauth.integration.test.ts`, with heartbeat interval injected: losing the station share through group removal → `access-revoked` and the stream ends; a DB error on re-auth keeps the stream. **≈2**
- `route-authorization.map.ts` guard: the new route classified. **0 new**
- Migration 0154 applied twice on a seeded org: rows equal the seed's, and the second run is a no-op. **≈1**

### Web (`apps/web`)
- `src/__tests__/components/ShareDialog.test.tsx` (UI):
  - picker searches through `onSearchGrantees`; picking a group, a role or a member submits the right `ShareGrantee`; team is the default;
  - a search error shows in `FormAlert`;
  - share-list rows show group/role labels and revoke;
  - attached-view cascade passes the group grantee;
  - axe with the listbox open;
  - the existing dialog checklist kept green. **≈8**
- `src/__tests__/api/grants.api.test.ts`: `grantees` builds the URL from `q`/`limit`. **≈1**
- Membership-edit invalidation: `GroupEditorDialog` / `MembersTab` saves invalidate the listed keys. **≈3**

### Docs
- `help-findability.test.ts`: "share with a group" and "share with a role" find the new FAQ entry; the permission-copy guards pass on the new troubleshooting rows. **≈2**

**Totals ≈ 115 cases.**

## Acceptance criteria

- [ ] A station, pin or curated view can be shared with a group or a role at read or read-write, from the Share dialog and through the agent; every group member and role holder gets that access and no more.
- [ ] A share never conveys more than the sharer's own `share` capability on the object.
- [ ] Adding or removing a group member, or assigning or removing a role, changes access on the next request. A stale affordance refreshes on first use, and an open portal-events stream ends within one heartbeat.
- [ ] The share list names each group and role share and can revoke it; revoking removes access for every member at once.
- [ ] Deleting a group or role removes its shares; nothing in a share list carries a missing name that still grants.
- [ ] By default any member can find and share with any group or role. After an admin denies `read` on one, it is absent from the picker and member lists, a share to it is refused like a missing one, and existing shares to it read "Hidden group/role".
- [ ] Sharing a station with a group or role also shares the selected attached views with it.
- [ ] Existing orgs gain the member `read group` / `read role` default on upgrade.

## Risks & rollback

- **Fail mode.** Every new check fails closed: an unresolvable or unreadable principal is a 404, and a deleted principal's rows grant nothing even before the cascade (the gather only sees live memberships and live roles). Stream re-auth fails open on infra errors only. That costs at most event delivery to someone whose REST access is already refused, and never a write.
- **Default exposure.** The backfill makes every group and role name readable to members. That is the decided product rule; an org restricts it with a deny, and owners and admins are unaffected.
- **Delete-vs-share race.** Closed by the per-principal advisory lock plus the in-transaction liveness check. The integration test drives the delete and share orders both ways.
- **Gather rewrite.** `findByPrincipals` change is pinned by the existing permission suites (same rows).
- **Rollback.** Revert the code; 0154 is insert-only and its statements are harmless without the code that reads `group`/`role` resource types. Forward-fix only, per `db:upgrade` policy.

## Files touched

- **Core:**
  - edit `packages/core/src/contracts/grant.contract.ts`
  - edit `packages/core/src/models/permission.model.ts`
  - edit `packages/core/src/registries/builtin-toolpacks.ts`
  - edit `packages/core/src/content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts`
- **API:**
  - new `apps/api/src/services/principal-label.service.ts`, `share-grantee.service.ts`
  - new `apps/api/src/tools/rbac/share-grantee.tool.ts`
  - new `apps/api/drizzle/0154_backfill-member-group-role-read.sql` + journal/snapshot
  - edit `apps/api/src/services/grant.service.ts`, `group.service.ts`, `role.service.ts`, `seat.service.ts`, `seed.service.ts`, `rbac-object-search.service.ts`
  - edit `apps/api/src/db/repositories/permission-grants.repository.ts`, `organization-users.repository.ts`, `groups.repository.ts` / `roles.repository.ts` / `users.repository.ts` (new `findByIdsIncludingDeleted`)
  - edit `apps/api/src/routes/grant.router.ts`, `portal-events.router.ts`
  - edit `apps/api/src/constants/api-codes.constants.ts`
  - edit `apps/api/src/config/swagger.config.ts`
  - edit `apps/api/src/tools/control-plane-labels.util.ts`, `rbac/grant.tool.ts`, `curated-views/curated-view-share.tool.ts`, the tool registry
  - edit `apps/api/src/prompts/system.prompt.ts`
  - edit `apps/api/src/__tests__/config/route-authorization.map.ts`, `__tests__/services/agent-prefix.budgets.ts`
- **Web:**
  - edit `apps/web/src/components/ShareDialog.component.tsx` + stories
  - edit `apps/web/src/api/grants.api.ts`, `api/keys.ts`
  - edit `apps/web/src/modules/AccessAuthoring/GroupEditorDialog.component.tsx`, `apps/web/src/components/MembersTab.component.tsx` (and the role/group delete call sites in `modules/AccessAuthoring/`)
- **Docs:**
  - new `release-notes/unreleased/845-share-with-groups-and-roles.md` (`kind: feature`)

## Next step

`/plan 845` writes `docs/SHARE_WITH_GROUPS_AND_ROLES.plan.md` as about eight TDD slices on this branch:
1. `group`/`role` vocabulary + `MemberAccess` seed + 0154 backfill;
2. contract + GrantService mapping, read check and in-transaction liveness;
3. principal labels (list, unshare, agent) + batched gather;
4. group/role-delete cascade + member-list filtering;
5. share-grantee service + route;
6. ShareDialog async picker + membership-edit invalidation (Storybook sign-off);
7. agent tool, mirror and prompt;
8. portal-events re-auth, docs and release note.
