# Share with groups and roles — Discovery

**Issue:** [EnterpriseBT/portal-ai#845](https://github.com/EnterpriseBT/portal-ai/issues/845)

**Why this exists.** A station, pin or curated view can be shared today with one member (`{type:"user"}`) or the whole org (`{type:"team"}`). Teams need the middle option: share with a defined set of people ("Finance analysts") or everyone holding a role, without granting member by member and without exposing the object to everyone. #622 already made groups a principal, `permission_grants` already accepts `role` and `group`, and the engine already resolves a caller's roles and groups into principals. What's missing is every layer that *writes, labels and offers* such a grant, plus the lifecycle rules once those rows exist.

This is the change that lets a sharer target any group or role, at no more than their own `share` capability, with the cleanup and read rules that make group and role grants safe to hold.

## The current shape

### Works as-is (engine)

| Piece | Location | Note |
|---|---|---|
| Grant table | `apps/api/src/db/schema/permission-grants.table.ts:29-32,60-63` | `principal_id` is text with no FK (polymorphic); a CHECK already admits `user`/`role`/`group`. No migration. |
| Principal gather | `apps/api/src/services/permission.service.ts:127-175` | user, plus roles via `roles.findByNames` (`:138-144`), plus live group memberships via `userGroups.findGroupIdsByUser` (`:149-155`); unions their grants (`:169-173`). |
| No permission cache | `permission.service.ts:182-188`, `require-permission.middleware.ts:53` | `loadSet` runs on every request, so a membership or role change applies on the next request. Nothing to invalidate server-side. |
| Visibility + capabilities | `permission-set.ts:310-363`; `object-capabilities.service.ts:62-76` | Built in memory from merged statements and grants, blind to principal type. Wired in for stations (`station-query.service.ts:73`), pins (`portal-results.router.ts:507`) and curated views (`curated-view.service.ts:476`). |
| Sharer ceiling | `grant.service.ts:300,307-308` (`assertWithinBoundary`, `permission-set.ts:167-177`) | Checks only the sharer, so it holds for any grantee. |
| Conditional share / undo (#1173) | `grant.service.ts:155-188,346-354,404-486` | Advisory lock keyed on principal type and id; `expectedAccess` is grantee-agnostic. Agent-side only: the web app has no undo toast. |
| Revoke | `grant.service.ts:535-579`; `grant.router.ts:215-231` | Revokes by grant id; generic. |
| Station → views cascade | `ShareDialog.component.tsx:302-345` | Client-side: one `curated_view` read share per selected view, reusing the same `grantee`. Carries any grantee shape. |

### Gaps

| Layer | Location | Gap |
|---|---|---|
| Contract | `packages/core/src/contracts/grant.contract.ts:25-28` | `ShareGranteeSchema` = `user` \| `team`. `GrantViewSchema.principalType` (`:75`) already takes `group`; the `principalLabel` doc (`:77`) assumes member or team. |
| Principal mapping | `grant.service.ts:40-44,212-222,251-279,232-247` | `ResolvedPrincipal` is typed `"user" \| "role"`; `granteePrincipal` maps only team → `sysrole:<org>:member` and user. `resolvePrincipal` checks user membership (`RBAC_GRANTEE_NOT_MEMBER`) but has no existence check for a group or role. |
| Share-list labels | `grant.service.ts:512-526` | Every `role` row reads "The team" (wrong for custom roles); a `group` row falls through to `users.findById` and shows its raw id. One lookup per row (N+1). |
| Agent labels | `apps/api/src/tools/control-plane-labels.util.ts:256-271` | `principal` maps any role to the team; no group case. |
| Group/role delete | `group.service.ts:296-317`; `role.service.ts:323-344` | Soft-deletes memberships and attachments; **never touches `permission_grants`**. The rows go inert (the gather only sees live memberships and live roles) but stay, and would list as shares. The only by-principal precedent is member removal: `hardDeleteByPrincipal` (`seat.service.ts:739`, `permission-grants.repository.ts:160-180`), user only, but org-scoped and type-generic. |
| Picker read surface | `group.service.ts:30-39,136-147`; `role.service.ts:33-42,206-235` | `GET /api/groups` and `GET /api/roles` need the `customRbac` entitlement + `member.role.assign`, return everything and take no search. A plain sharer can't list either. Today members see their own group *names* (`organization.router.ts:68-91`), every member's group *ids* and role slugs (`seat.service.ts:223-300`), and any group's roster (`group.service.ts:156-162`, #637). |
| ShareDialog | `ShareDialog.component.tsx:32,112-118,153-168,287` | A flat `TextField select`: hard-coded "The team" plus the full roster from `sdk.members.list` (frontloaded, no search). An async primitive exists, `AsyncSearchableSelect` (`packages/core/src/ui/searchable-select/AsyncSearchableSelect.tsx:41`), but no RBAC picker uses it. |
| Agent tools | `builtin-toolpacks.ts:1223-1232`; `grant.tool.ts:20,73-76`; `curated-view-share.tool.ts:22-24`; `system.prompt.ts:613-618` | Mirror `granteeSchema` enum is `["user","team"]`; descriptions say "use `member_list` or team". `group_list`/`role_list` (`group.tool.ts:34-54`, `role.tool.ts:25-45`) sit behind the authoring gate, so a plain sharer's agent can't resolve a group. |
| Open streams | `portal-events.router.ts:216,481,500-502`; `job-events.router.ts:85-93` | Read is checked once at open, then events are forwarded with no re-check. Already true for revoked user shares. |
| Gather cost | `permission-grants.repository.ts:33-53` | `findByPrincipals` runs one query per principal, so every group a user belongs to adds a query to *every* request. |
| Docs | `glossary.util.ts:517,526,544`; `faq.util.ts:372,417`; `troubleshooting.util.ts:64,79,146` | Share says "a teammate or the whole team" and calls curated views read-only, contradicting the dialog. Nothing covers group or role shares. |

## The design space

### Decision 1 — Who may target a group or role (picker read rule) — **decided**

The acceptance criteria require that the picker never reveals a group or role, or its membership, to a caller who can't read it. Today no rule says who can read a group by name.

- **A. Authoring gate.** Only `customRbac` + `member.role.assign` callers see groups and roles. Most sharers never get the feature.
- **B. Any org member, unconditionally.** There's no way for an admin to hide a sensitive group ("Layoff planning").
- **C. Belongs-to or authors.** Sharers target only their own groups and roles. Safe, but it blocks the main use case of sharing with a group you aren't in.
- **D. New `read` on resource types `group` and `role`, allowed to members by default.** Any member can share with any group or role. An admin who wants one hidden adds a `deny read group:<id>` (or `role:<id>`) statement through ordinary RBAC; deny always wins (`permission.model.ts:10-11,18`).

| | A | B | C | D |
|---|---|---|---|---|
| Any member can share with any group or role | No | Yes | No | Yes, by default |
| Admin can hide one group or role | n/a | No | n/a | Yes, `deny read` with a resource id |
| New vocabulary | No | No | No | Two resource types, no migration (`resource_type` is text with no CHECK) |
| Existing-org backfill | No | No | No | Yes: a `MemberAccess` statement, like `0106_backfill-member-share-delete.sql` / `0111_backfill-member-data-delete.sql` |

**Decided: D** (user, 2026-12-16).
- `PERMISSION_RESOURCE_TYPES` (`packages/core/src/models/permission.model.ts:46`) gains `group` and `role`.
- `MemberAccess` (`apps/api/src/services/seed.service.ts:754`) gains `allow read group` and `allow read role` with no condition, and a paired backfill migration adds them to every existing org with the seed's deterministic statement ids. Owner and admin already have them through `allow * *`.
- `read group:<id>` / `read role:<id>` is the **only** test for showing or targeting a group or role when sharing. The authoring endpoints (`GET /api/groups`, `GET /api/roles`) keep their `member.role.assign` gate, because `read` conveys a name, not authoring.
- A group or role the caller can't read is absent from the picker and refused on share with the same not-found response as a missing one, so a deny leaves no existence oracle.
- "The team" stays always available. It's the base member role, whose existence every member already knows.

### Decision 2 — Picker read surface

- **A. Relax `GET /api/groups` / `GET /api/roles`.** Overloads authoring endpoints with a second read rule and still frontloads.
- **B. One grantee search: `GET /api/share-grantees?q=&limit=`.** Returns typed options (`team` / `user` / `group` / `role`) filtered by Decision 1, name-searched and capped. Backs both `ShareDialog` (`AsyncSearchableSelect`) and a new agent tool.

| | A | B |
|---|---|---|
| Authoring gate untouched | No | Yes |
| No frontloaded lists | No | Yes; also retires the full-roster `sdk.members.list` load |
| One read rule for UI and agent | No | Yes |

**Lean: B.** It has two concrete callers (the dialog and the agent), so it isn't speculative, and it satisfies "never frontload lists".

### Decision 3 — Group or role deleted

- **A. Leave the inert rows** and label them "Deleted group" with revoke. The rows grant nothing, but they clutter every share list forever and violate "never a share under a missing name".
- **B. Hard-delete the principal's grants in the delete transaction**, using `hardDeleteByPrincipal(org, "group"|"role", id)`, the member-removal precedent.
- **C. Block deletion while grants exist.** Safe, but it turns "delete a group" into a hunt across objects the admin may not be able to read.

**Lean: B.** It matches member removal, and grants already hard-delete by design (`permission-grants.table.ts:13-20`). Group and role deletes have no restore path, so nothing needs the rows back. The list labeler still renders a missing principal as "Removed group/role" defensively, for rows written before this change.

### Decision 4 — Membership changes: staleness in the UI and in open streams

The server applies changes on the next request. The client holds object capabilities on each payload for the global 60s `staleTime` (`apps/web/src/client.ts:78`), and `onPermissionDenied` invalidates on 403/404 (`api.util.ts:341-347,563-567`).

- **A. Next-request semantics plus existing recovery.** The membership-editing mutations invalidate `organizations.current` and the object roots for the actor. A different affected user converges at the next refetch or on the first denied action.
- **B. Push invalidation.** A per-user SSE "permissions changed" event on membership and role writes. Instant, but it's new realtime infrastructure for a 60s window.
- **Streams, either way:** re-authorize open portal-event and job-event streams on their heartbeat (re-run the read check and close on deny), closing the gap for user revokes too.

**Lean: A plus heartbeat re-authorization.** "No stale capability left" is met because a stale affordance can't act (the server refuses, then the UI refetches), and open streams stop delivering within one heartbeat.

### Decision 5 — Role addressing and the team overlap

`team` is a `role` grant on `sysrole:<org>:member`, so `{type:"role", roleId:<member sysrole>}` would be the same principal under a second name.

**Lean:** address roles by **role id** (what the gather resolves to). The server **normalises** a member-sysrole `roleId` to the team principal (same row, same advisory lock). The picker never lists the base member role, and the list labels it "The team".

## Tradeoff comparison

| | D1 `read group`/`read role`, member default | D2 grantee search | D3 hard-delete | D4 next-request + heartbeat | D5 role id + normalise |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| Touches authz | Yes | Yes | Yes | Yes | No |
| New endpoint / tool / migration | 1 backfill migration | 1 route, 1 tool | — | — | — |

## Recommendation

1. `ShareGranteeSchema` gains `{type:"group", groupId}` and `{type:"role", roleId}`; `GrantViewSchema.principalLabel` documents group and role names.
2. `PERMISSION_RESOURCE_TYPES` gains `group` and `role`. `MemberAccess` gains `allow read group` and `allow read role`, with a paired backfill migration for existing orgs. The policy editor's resource picker can target both, so an admin can `deny read` one group or role.
3. `GrantService` widens `ResolvedPrincipal` to `PolicyPrincipalType`. `granteePrincipal` maps group → `group`/`groupId` and role → `role`/`roleId` (normalising the base member role to team). `resolvePrincipal` refuses a group or role that isn't live in the caller's org, or that the caller can't `read`, with one not-found code, so non-existence and a deny look identical.
4. `GrantService.list` and `ControlPlaneLabels.principal` batch-resolve labels by type: users by email, groups by name, roles by name, the member sysrole as "The team", and a missing principal as "Removed group" / "Removed role".
5. `GroupService.remove` and `RoleService.remove` call `permissionGrants.hardDeleteByPrincipal` inside their existing transactions.
6. A new `GET /api/share-grantees?q=&limit=` returns typed, capped, name-searched options under the Decision 1 rule. `ShareDialog` replaces its flat select with `AsyncSearchableSelect` over it, keeping "The team" as the default.
7. The agent gets a share-grantee search tool on the same service. The grantee mirror in `builtin-toolpacks.ts`, the `grant_share` / `curated_view_share` descriptions and `system.prompt.ts:613-618` name group and role grantees and point at that tool.
8. `findByPrincipals` becomes one `IN`-list query, so more groups don't mean more queries per request.
9. The portal-event and job-event streams re-authorize read on heartbeat and close on deny.
10. The station → views cascade stays client-side and works unchanged. A test pins it for a group grantee.
11. Docs: glossary Share (fix the read-only claim), Group and Role; an FAQ entry "Can I share with a group or role?"; troubleshooting rows for "a group or role isn't in the share list" and "I lost access after leaving a group", naming permissions, never roles; a `kind: feature` release note; the stale OpenAPI text in `grant.router.ts:30-37,125`.

## Open questions

1. **Should the open group-roster read (`GET /api/groups/:id/members`, `group.service.ts:156-162`, #637) move behind `read group:<id>`?** Otherwise a `deny read` hides a group's name in the picker but not its roster. Members keep roster access by default either way. **Decided: yes** (user, 2026-12-16), so one deny hides both name and membership.
2. **Should the picker search match role slugs, or display names only?** **Decided:** display names, plus slugs for system roles (whose names are fixed), so "admin" finds the admin role (user, 2026-12-16).
3. **Does sharing with a group need the `customRbac` entitlement?** Groups and custom roles can only be authored when entitled, but they keep resolving after a lapse. Lean: no gate on sharing itself (sharing is core loop, never tiered); the picker simply offers what exists.
4. **Should a share to a group convey `share` to its members?** Today shares convey only `read` / `read-write`. Lean: unchanged; `share` stays with owners and authors, so the ceiling holds trivially.
5. **Should the web app gain the #1173 undo toast now?** It exists only agent-side. Lean: no; out of scope, since this ticket's undo requirement is the agent path, which works generically.
6. **Is the heartbeat re-authorization cadence fine at the existing SSE heartbeat interval?** Lean: yes. Reuse the existing heartbeat; spec pins the interval.

## Enterprise-scale considerations

- **Concurrency & correctness** — share and unshare already serialise on an advisory lock keyed on principal (`grant.service.ts:169-178`); group and role keys reuse it. A delete-vs-share race (a share lands after the group's grants are deleted) is closed by checking liveness inside the share transaction under that lock. Lean: re-read the group or role within the lock.
- **Accuracy & auditability** — grants hard-delete; group and role deletes already write RBAC audit events. Lean: the delete's audit entry records the count of grants removed.
- **Failure modes** — fail closed: an unresolvable principal grants nothing (already true), and the picker's search failing leaves the team and selected value intact.
- **Scale & unbounded growth** — a group share is one row per verb regardless of member count; the gather is the hot path, fixed by recommendation 7. The grantee search is capped and paginated.
- **Multi-tenancy** — every lookup is org-scoped, and a foreign or unreadable group id gets the same not-found response (no existence oracle).
- **Contract stability** — the discriminated union stays open for future grantee kinds (#1248's published-pin groups) without re-plumbing; the D1 rule is ordinary policy, so orgs tune it (deny a group, or drop the member default) without a code change.
- **Data lifecycle** — grants follow their principal's life (member removal, group/role delete) and their object's (station/pin/view delete); org delete already clears all grants.

## What this doesn't decide

- Publishing a pin as a group (#1248), which reuses D3's lifecycle.
- A push "permissions changed" channel (D4-B); revisit only if the 60s window draws complaints.
- Making other object types shareable.
- The web undo toast for shares (open question 4).

## Next step

`/spec 845` turns the recommendation into the contract (grantee schema, the share-grantees route and tool, the D1 rule, label shapes, delete cascade, stream re-auth) and the acceptance criteria. `/plan 845` then slices it roughly as: (0) `group`/`role` resource types + `MemberAccess` seed and backfill; (1) contract + `GrantService` mapping, existence and normalisation; (2) labels + batched gather; (3) group/role delete cascade; (4) share-grantees route; (5) `ShareDialog` async picker; (6) agent tool, mirror and prompt; (7) stream heartbeat re-auth; (8) docs + release note.
