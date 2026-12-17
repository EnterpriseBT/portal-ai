# Share with groups and roles — Plan

**TDD-sequenced implementation of sharing stations, pins and curated views with groups and roles. It lands as nine slices: the `group`/`role` read vocabulary, the grantee contract and checks, labels, the lifecycle, the grantee search, the Share dialog, the agent, stream re-authorization and docs.**

Spec: `docs/SHARE_WITH_GROUPS_AND_ROLES.spec.md`. Discovery: `docs/SHARE_WITH_GROUPS_AND_ROLES.discovery.md`. Issue: #845. Builds on shipped #621 (grants and sharing), #622 (groups and custom roles) and #1173 (conditional shares).

Nine slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/845-share-with-groups-and-roles` / PR #1366**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice: (1) write failing tests; (2) make the smallest change that turns them green; (3) do a focused run (`-- --testPathPattern`); (4) run `npm run lint && npm run type-check` at the boundary (a full root `npm run build` after the core changes in slices 1 and 2); (5) move to the next slice.

Sequencing rationale:

- **Slice 1:** the read vocabulary and its default. Every later check asks `read group` / `read role`, so it lands first and stands alone: the policy editor can already author a deny.
- **Slice 2:** the grantee contract and the write path, the first point at which a group or role share can exist. It depends on slice 1's `read` check.
- **Slice 3:** labels. Shares from slice 2 list correctly. The gather becomes one query here, beside the other principal batching.
- **Slice 4:** lifecycle. The delete cascade and member-list filtering only matter once slice 2 writes such grants.
- **Slice 5:** grantee search, which reuses slice 1's searchable `group`/`role` and slice 3's labels. It is the server half of the picker and the agent tool.
- **Slice 6:** the Share dialog, on slice 5's route.
- **Slice 7:** the agent, on slice 5's service and slice 3's labels.
- **Slice 8:** portal-events re-authorization. It is independent, but its integration test revokes access through group removal, which needs slice 2.
- **Slice 9:** docs, once the behavior they describe exists.

---

## Slice 1 — `group` / `role` read vocabulary, member default, backfill

Groups and roles become readable resource types. Members read all of them by default, an instance deny hides one, and existing orgs get the default on upgrade.

**Files**

- Edit: `packages/core/src/models/permission.model.ts`:
  - `PERMISSION_RESOURCE_TYPES` + `group`, `role`;
  - `RESOURCE_CAPABILITIES` entries;
  - `INSTANCE_SEARCHABLE_TYPES`;
  - `OWNERSHIPLESS_RESOURCE_TYPES`.
- Edit: `apps/api/src/services/rbac-object-search.service.ts`: `SEARCH_CONFIG.group` (groups.name) and `SEARCH_CONFIG.role` (roles.name). The parity test pins it to `INSTANCE_SEARCHABLE_TYPES`.
- Edit: `apps/api/src/services/seed.service.ts`: `MemberAccess` gains `allow read group` and `allow read role`.
- New: `apps/api/drizzle/0154_backfill-member-group-role-read.sql` (+ `meta/_journal.json` and the snapshot, committed together), modelled on `0111`, with the `portalai_system_id()` principal and the `-- backfill:member-group-role-read` marker.
- New: `release-notes/unreleased/845-share-with-groups-and-roles.md`, `kind: feature`: "You can now share a station, pinned result or view with a group or a role, so everyone in it gets access at once."

**Steps**

1. **Tests (spec: core matrix ≈3, permission-set ≈3, seed parity, migration ≈1).**
   - `permission.model.test.ts`: `verbsForResource("group")` is `["read"]`; instance-scoped; no ownership.
   - `permission-set.test.ts`: `allow read group` plus `deny read group:g1` → `can` false for g1 and true for g2, and `visibilityPredicate("group")` excludes g1.
   - Seed test: a provisioned org's `MemberAccess` holds both statements with the deterministic ids.
   - Migration integration: 0154 run twice on a seeded org yields the seed's rows, and the second run is a no-op.
   - The RBAC object-search integration test finds a group and a role by name, and the policy editor's search hides a denied one.

   Run; fail.
2. **Implement** the vocabulary, search config, seed and migration (`npm run db:generate -- --name backfill-member-group-role-read` for the journal entry, then hand-write the SQL). Green.
3. Root `npm run build` (core ripples to web and site), then lint and type-check.

**Done when:** members `can` read any group or role; a deny statement hides one; the policy editor offers `group`/`role` with an object picker; 0154 is idempotent.

**Risk:** a `Record<PermissionResourceType, …>` elsewhere fails type-check until it gains entries (only `RESOURCE_CAPABILITIES` today). The `seed-backfill-coverage` guard may need the new marker registered.

---

## Slice 2 — grantee contract, write path, read check, in-transaction liveness

A group or role can be shared, unshared, conditionally shared and revoked. Its members get exactly the access, and an unreadable, missing or foreign principal is refused identically.

**Files**

- Edit: `packages/core/src/contracts/grant.contract.ts`: `ShareGranteeSchema` + `group`/`role`; doc comments.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `RBAC_GRANTEE_NOT_FOUND`.
- Edit: `apps/api/src/services/grant.service.ts`:
  - `ResolvedPrincipal` widened;
  - `granteePrincipal` for four kinds (member sysrole = team);
  - `resolvePrincipal(caller, grantee)` with the org, liveness and `read` checks;
  - `share` resolves inside the transaction after `lockAndReadShare`, and takes the per-principal advisory lock `grant-principal:<org>:<type>:<id>` (shared mode).
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`: `granteeSchema` enum plus `groupId`/`roleId` fields. The parity test requires it in the same commit as the contract.
- Edit: `apps/api/src/tools/curated-views/curated-view-share.tool.ts`: the grantee `.describe` text names group and role. The share-grantee tool doesn't exist yet, so the text names `group_list` / `role_list` until slice 7.

**Steps**

1. **Tests.**
   - Core: `grant.contract.test.ts` (≈6).
   - API unit: `grant.service.test.ts` (`granteePrincipal` ≈4, `resolvePrincipal` ≈6).
   - API integration: new `grants-group-role.integration.test.ts`:
     - share/list/caps for station, pin and curated view with a group and a custom role (≈8);
     - the sharer ceiling (≈1);
     - membership add/remove and role assign/strip on the next request (≈4);
     - revoke by id (≈1);
     - conditional share/unshare (≈2);
     - cross-org id (≈1);
     - a denied group refused 404 (one case of the deny ≈5).
   - `builtin-toolpack-schema-parity.test.ts` updated.

   Run; fail.
2. **Implement.** Green.
3. Root build, then lint and type-check.

**Done when:** every spec acceptance item about access holds for group and role grantees through the API. The share list may still show a group's raw label, which slice 3 fixes.

**Risk:** `resolvePrincipal` moving into the transaction changes the order of the 400 member check versus the 404 object check. Keep `resolveObject` and the `resource.share` check first, so a missing object still answers before a bad grantee.

---

## Slice 3 — principal labels (list, unshare, agent cards) + one-query gather

Every surface names a share's principal by the same rules: member, "The team", group or role name, "Hidden …" or "Removed …".

**Files**

- New: `apps/api/src/services/principal-label.service.ts`.
- Edit: `apps/api/src/db/repositories/users.repository.ts`, `groups.repository.ts`, `roles.repository.ts`: `findByIdsIncludingDeleted`.
- Edit: `apps/api/src/services/grant.service.ts`: `list` → `labelPrincipals`; `shareeLabel` group/role branches.
- Edit: `apps/api/src/tools/control-plane-labels.util.ts`: `principal(caller, type, id)`. Update its callers (`rbac/grant.tool.ts`, plus any others the type-check finds).
- Edit: `apps/api/src/db/repositories/permission-grants.repository.ts`: `findByPrincipals` as one query.

**Steps**

1. **Tests.**
   - `principal-label.service.test.ts` (≈5).
   - `grant.service.test.ts` `labelPrincipals` (≈6, including one query per type).
   - Integration: share-list labels for group, role, hidden (deny) and a pre-seeded orphan "Removed group".
   - The existing permission suites pin `findByPrincipals`' result set.

   Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** no surface shows "The team" for a custom role or a raw id for a group; the gather issues one grant query per request.

**Risk:** `ControlPlaneLabels.principal`'s signature change touches agent result cards, so run the rbac tool tests.

---

## Slice 4 — lifecycle: delete cascade, member-list filtering, group roster read

Deleting a group or role removes its shares atomically against concurrent shares. Member lists reveal only readable groups and roles.

**Files**

- Edit: `apps/api/src/services/group.service.ts`:
  - `remove` takes the `grant-principal` advisory lock (exclusive), runs `hardDeleteByPrincipal` in its transaction, and records `grantsRemoved` in the audit;
  - `listMembers` checks `read group:<id>` (404 when absent).
- Edit: `apps/api/src/services/role.service.ts`: `remove`, likewise.
- Edit: `apps/api/src/services/seat.service.ts`: `listMembers` filters `groupIds` / `roleSlugs` by `read`.

**Steps**

1. **Tests (integration).**
   - Delete a group or custom role → grants gone, the list no longer shows it, audit `grantsRemoved` (≈3).
   - The deny cases: roster 404, and `groupIds` omitted from the member list (rest of ≈5).
   - Race: share and delete in both orders leave no grant for a deleted principal (two cases, holding the lock from a second connection).

   Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** no grant can name a group or role deleted after the cascade landed; a denied group is invisible in every member-facing list.

**Risk:** the roster and member-list changes alter #637 / #621 responses for denied callers only. Existing default-member tests must stay green unchanged.

---

## Slice 5 — share-grantee search: service + `GET /api/grants/grantees`

**Files**

- Edit: `packages/core/src/contracts/grant.contract.ts`: `ShareGranteeSearchRequestQuerySchema`, `ShareGranteeOptionSchema`, `ShareGranteeSearchResponseSchema`.
- Edit: `apps/api/src/db/repositories/organization-users.repository.ts`: `searchMembers(organizationId, q, limit)`.
- New: `apps/api/src/services/share-grantee.service.ts`.
- Edit: `apps/api/src/routes/grant.router.ts`: the route (before `/:id`), with `@openapi`, plus fixes to the POST/GET OpenAPI text.
- Edit: `apps/api/src/config/swagger.config.ts`: register `ShareGranteeSearchResponse`.
- Edit: `apps/api/src/__tests__/config/route-authorization.map.ts`: classify the route.

**Steps**

1. **Tests.**
   - `grant.contract.test.ts` (query defaults and bounds).
   - `share-grantee.service.test.ts` (≈6).
   - `grant-grantees.integration.test.ts` (≈4), plus the denied group's absence (the deny case).

   Run; fail.
2. **Implement.** Green.
3. Root build, then lint and type-check.

**Done when:** a member gets team, members, groups and roles for a query, capped, with denied ones absent and the member sysrole never listed as a role.

**Risk:** none beyond keeping the route ahead of `/:id` (a `GET /grantees` would otherwise hit no route, since `/:id` is DELETE only, but register it first anyway).

---

## Slice 6 — Share dialog: async grantee picker + capability refresh

**Files**

- Edit: `apps/web/src/api/grants.api.ts`, `api/keys.ts`: `sdk.grants.grantees` (an imperative GET via `useAuthMutation`).
- Edit: `apps/web/src/components/ShareDialog.component.tsx`:
  - `onSearchGrantees` replaces `memberOptions`;
  - `AsyncSearchableSelect` with kind icons;
  - value (de)serialisation;
  - share-list icons;
  - the container drops `sdk.members.list`.
- Edit: ShareDialog stories (team default, group selected, role selected, hidden/removed rows, search error).
- Edit: `apps/web/src/modules/AccessAuthoring/GroupEditorDialog.component.tsx`, `apps/web/src/components/MembersTab.component.tsx` and the group/role delete call sites: add the spec's keys to `invalidate`.

**Steps**

1. **Tests.**
   - `ShareDialog.test.tsx` (≈8, axe with the listbox open, the full dialog checklist).
   - `grants.api.test.ts` (≈1).
   - Invalidation tests for the membership and role saves (≈3).

   Run; fail.
2. **Implement.** Green.
3. Lint (zero warnings, jsx-a11y), type-check and `npm run lint:web-bundle`.
4. **Storybook sign-off:** share the ShareDialog stories and get product sign-off on the picker screens before closing the slice.

**Done when:** from the Share dialog a user can find and share with a member, group or role, see it listed by name, and revoke it; the station's attached views carry the same grantee.

**Risk:** the bundle budget. `AsyncSearchableSelect` is already in core and used elsewhere in web, so expect little or no growth; check `lint:web-bundle`.

---

## Slice 7 — agent: `share_grantee_search`, mirror, descriptions, prompt

**Files**

- New: `apps/api/src/tools/rbac/share-grantee.tool.ts`, registered with the tool service.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`: the tool spec listed in `rbac_management` and `view_management` (one definition, like `MEMBER_LIST_TOOL`); `granteeSchema` description names the tool.
- Edit: `apps/api/src/tools/rbac/grant.tool.ts` (`grant_share` description and card target via `ControlPlaneLabels.principal`) and `curated-views/curated-view-share.tool.ts` (grantee description now names `share_grantee_search`).
- Edit: `apps/api/src/prompts/system.prompt.ts`: the discover-ids rule.
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`: the new tool's budget; re-measure the touched tools and prompt.

**Steps**

1. **Tests.**
   - `share-grantee.tool.test.ts` and `grant.tool` group/role card targets (≈5).
   - Schema parity.
   - Agent-prefix budgets.
   - The cost-gate and lock-gate wrap guards cover the new tool by construction.

   Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** in a session with either pack, the agent can resolve "Finance analysts" and share a view with it, and the result card names the group.

**Risk:** the prompt budget. Keep the guidance in the tool descriptions, not the prompt (`apps/api/CLAUDE.md` → "Agent Prompt Prefix").

---

## Slice 8 — portal-events stream re-authorization

**Files**

- Edit: `apps/api/src/routes/portal-events.router.ts`: each heartbeat re-resolves roles, re-runs `PortalAccessService.load`, and on a deny sends `access-revoked` and tears down. The interval is injectable for tests.
- Edit: the OpenAPI block for the stream: document the `access-revoked` event.
- Edit: `apps/web/src/utils/portal-chat-lock.util.ts`: close on `access-revoked`.

**Steps**

1. **Tests.** `portal-events-reauth.integration.test.ts` (≈2): losing access via group removal ends the stream; an infra error on re-auth keeps it. Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** an open portal-events stream stops delivering within one heartbeat of the caller losing read.

**Risk:** the web consumer (`apps/web/src/utils/portal-chat-lock.util.ts:42`) must treat `access-revoked` as terminal, closing its `EventSource` instead of letting it reconnect into a 404 loop. Add that handling and a unit test in this slice.

---

## Slice 9 — docs

**Files**

- Edit: `packages/core/src/content/glossary.util.ts`: Share (group/role, fix the curated-view "read-only" claim), Group and Role (sharing, and a deny hides one).
- Edit: `packages/core/src/content/faq.util.ts`: "Can I share with a group or a role?".
- Edit: `packages/core/src/content/troubleshooting.util.ts`:
  - "A group or role isn't in the share list" (needs `read group` / `read role`);
  - "I lost access after leaving a group".

  Both name permissions, never roles.
- Edit, if affected: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, since the Share dialog's grantee field changes interaction pattern. Walk its keyboard and screen-reader rows.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: only if its RBAC section enumerates resource types.

**Steps**

1. **Tests.** `help-findability.test.ts` aliases (≈2); the permission-copy guards pass. Run; fail.
2. **Write the entries.** Green.
3. Lint, type-check and `npm run lint:release-notes`.

**Done when:** Help answers sharing with a group or role, and the two refusal paths, in users' terms.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | `group`/`role` read vocabulary, member default, 0154 backfill, release note | matrix + deny + seed + migration tests; root build |
| 2 | grantee contract, write path, read check, in-transaction liveness | group/role share integration suite |
| 3 | principal labels, one-query gather | label suite; permission suites unchanged |
| 4 | delete cascade, member-list filtering, roster read | lifecycle + race + deny integration |
| 5 | `GET /api/grants/grantees` | service + route tests; route map guard |
| 6 | Share dialog picker + capability refresh | dialog checklist + axe; bundle budget; Storybook sign-off |
| 7 | agent tool, mirror, prompt | tool + parity + prefix budget |
| 8 | portal-events re-auth | stream integration |
| 9 | glossary, FAQ, troubleshooting, ACR | findability + permission-copy guards |

## Cross-slice notes

- **Core rebuilds.** Slices 1, 2 and 5 change core. Run the root build before pushing, and rebuild core before any local smoke (dev servers read core's `dist`).
- **Lock namespace.** `grant-principal:<org>:<type>:<id>` is introduced in slice 2 (shared, in `share`) and taken exclusive in slice 4 (`remove`). Keep the key builder in one helper beside `entityLockKey`.
- **Interim states.** After slice 2 the share list may show a group's raw id. After slice 2 the agent's share descriptions point at `group_list`/`role_list` (authoring-gated) until slice 7. Both are fixed before the PR leaves draft.
- **Migration.** 0154 must be the highest index at merge; re-number it if `main` lands another migration first. Commit the journal and snapshot with the SQL.
- **Doc sync.** Release note in slice 1. Tool descriptions, mirror and prompt in slices 2 and 7. Help content and ACR in slice 9. OpenAPI in slices 5 and 8.
- **Review chain.** Security review is required (authorization, multi-tenancy). Smoke and adversarial follow implementation.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, once this plan is confirmed.
