# Dashboard browse by tag — Discovery

**Issue:** [EnterpriseBT/portal-ai#1082](https://github.com/EnterpriseBT/portal-ai/issues/1082) · epic [#1085](https://github.com/EnterpriseBT/portal-ai/issues/1085)

**Why this exists.** Since #1070 a tag can sit on entities, stations, pinned results, connectors and views, so it's the org's way of saying "these belong together". Nothing shows everything under one tag at once. The Tags page counts each tag's objects per kind, and `#` in the command palette finds tagged objects by tag name, capped per type. #1123 built the dashboard section's UI (`BrowseByTagUI`, approved in Storybook) without wiring.

This ticket wires it: chips for the org's tags with a count of readable tagged objects, and pressing one lists, in place, every readable object carrying it, paginated and searchable. It is **the cross-type "what carries this tag" read that turns tags into navigation**.

PRD answers (2026-11-29): a plain dashboard section for every member, with no agent tool or operator variant. Freshness comes from the mutations' cache invalidation, with no polling. A tag with nothing readable shows with count 0.

## The current shape

### Tags and assignments

| Piece | Location | Note |
|---|---|---|
| Tags table | `apps/api/src/db/schema/entity-tags.table.ts:88` | Org-scoped; soft delete; unique (org, name) where live (`:106`) |
| Assignments | `apps/api/src/db/schema/entity-tag-assignments.table.ts:25` | One polymorphic table: a nullable FK per type, with a CHECK that exactly one is set (`:54-57`) |
| Assignment indexes | same file `:58-74` | Unique (target, tag) per type; `entity_tag_assignments_tag_idx` on the tag id where live, "for tag filter and usage counts" |
| Target types | `packages/core/src/models/tag-target.model.ts:10` | `entity`, `station`, `pin`, `connector_instance`, `curated_view`; each is also its permission type |
| Type maps | `apps/api/src/db/repositories/entity-tag-assignments.repository.ts:49`, `:64` | `TARGET_COLUMNS` and `TARGET_TABLES` |
| `countObjectsByTag` | same `:299` | Grouped count per tag for one type, joined to its table, with a visibility predicate |
| `findTargets` | same `:331` | One page of a type's live, visible objects. Name is `label` for entities and `name` elsewhere; search covers name and key; ordered by name then id; returns a total |
| `taggedWithAny` | same `:374` | Subquery predicate: the object carries one of these tags |

### Reads that exist today

| Read | Location | What it gives |
|---|---|---|
| `GET /api/entity-tags?include=usage` | `apps/api/src/routes/entity-tag.router.ts:80` | Tags filtered by `visibilityPredicate("tag")` (`entity-tag.service.ts:115`), each with `usage`: a per-type count of **readable** objects, zeros included (`tag-assignment.service.ts:473-509`; `TagUsageSchema` at `packages/core/src/contracts/entity-tag.contract.ts:19`). Paginated by `PaginationRequestQuerySchema` (limit ≤ 100) |
| `SearchService.byTag` | `apps/api/src/services/search.service.ts:235-276` | `#` search: tags by name prefix, then per type `baseFilter` (org, live, visibility) plus `taggedWithAny`, ordered by name and id, **capped per type**. No offset, no total |
| `TagAssignmentService.listTargets` | `tag-assignment.service.ts:262` | The agent's `tag_target_list`: all objects of one type, not those carrying a tag |
| Per-object tag GETs | `apps/api/src/routes/tag-assignment.router.ts:48` | One object's tags; the object must be readable, else 404 |

Visibility is `PermissionSet.visibilityPredicate(type, {createdByCol, idCol})` (`apps/api/src/services/permission-set.ts:309`). It's `undefined` when everything is visible and `false` when nothing is. Shares arrive as granted ids (`permission.service.ts:167-172`). Each type's own list uses it the same way, so a cross-type read built from it matches the per-type pages. The route-map precedent for a cross-type read is `GET /api/search`: "org filter + visibilityPredicate per type, readable tags only" (`route-authorization.map.ts:480-482`).

### Web

| Piece | Location | Note |
|---|---|---|
| `BrowseByTagUI` | `apps/web/src/components/BrowseByTag.component.tsx:67` | Props `tags`, `selectedTagId`, `onSelectTag`, `matches`, `matchesStatus`, `matchesToolbar`, `matchesFiltered` (`:42-59`). Its own `TaggedType` (`station \| pin \| view \| connector \| entity`, `:22`) and icon map (`:34`). Empty state via `emptyListHelp("tags")` (`:85-93`). Clears the selection when the selected tag disappears (`:81-83`) |
| `TagCountChipUI` | `components/TagCountChip.component.tsx:23` | Toggle chip "name (count)", `aria-pressed`/`aria-controls` |
| Workbench slot | `components/DashboardWorkbench.component.tsx:25`, `:103-110` | "Browse by tag" with See all → `/tags`. `Dashboard.view.tsx:16`, `:36-50` doesn't pass `tags` yet |
| Pagination pattern | `views/PinnedResultsListView.view.tsx:61-111` | `usePagination` → `PaginationToolbar {...toolbarProps}` → `sdk.x.list(queryParams)` → `SyncTotal` → `isFiltered` |
| SDK, keys | `api/entity-tags.api.ts:47`, `api/keys.ts:181-199` | `queryKeys.entityTags`, `queryKeys.tagAssignments` |
| Invalidation | `utils/tag-invalidation.util.ts:15`, `:28`; `delete-invalidation.util.ts:22-90` | Assign/unassign: `tagAssignments.root` + `entityTags.root`. Rename/delete/agent tag tools: `tagCatalogChangeKeys()`. Create: `entityTags.root`. Object deletes include both roots. **Object renames don't touch either** |
| Type icon, route | `utils/launcher-items.util.ts:56`, `:79` | `LAUNCHER_TYPE_ICON` (core type names) and the private `DETAIL_ROUTE` used by `toLauncherItem` (`:89`) |
| Stories | `stories/BrowseByTag.component.stories.tsx`; `dashboard-fixtures.ts:91`, `:131` | Populated, TagSelected, MatchesLoading, MatchesError, Empty |

Help: glossary "Tag" (`packages/core/src/content/glossary.util.ts:224-229`), FAQ "How do tags work?" (`faq.util.ts:215-220`) and the dashboard sections in the favorites FAQ (`:236`). None mentions the dashboard.

## The design space

### Decision 1 — Chip counts

- **A. Reuse `GET /api/entity-tags?include=usage`** and sum each tag's per-type usage for the chip. It already counts only readable objects, zeros included, and its route is classified and documented.
- **B. A new endpoint** returning one total per tag.

| | A | B |
|---|---|---|
| New contract | None | A route, OpenAPI, route-map entry |
| Visibility | Already correct, tested (#1070) | Re-derived |
| Cost | Five grouped counts per page of tags | Same queries |

**Lean: A.** The read exists and is right. The sum is a one-line client derivation.

### Decision 2 — How many chips

The tag list is paginated (max 100), and an org's tags are unbounded.

- **A. The first N by name** (N = 24), with the workbench's existing See all → `/tags` for the rest.
- **B. Every tag**, paging through the list. Unbounded fetch and an unbounded chip wall.
- **C. Top N by count.** Needs a server sort over computed usage that the list doesn't have.

**Lean: A.** Bounded, predictable and alphabetical like the Tags page. Count-sorting is a later product call, not needed to make tags navigable.

### Decision 3 — The matches read

- **A. `GET /api/entity-tags/:id/objects?limit&offset&search`**: one `UNION ALL` over the five types, each with org, live, the type's `visibilityPredicate` and "carries this tag", plus `search` on name (and key, as `findTargets` does). Ordered by `(name, type, id)` with `LIMIT`/`OFFSET`, and the total from a count over the same union.
- **B. Merge in Node**: query each type for `offset + limit` rows and merge. The work grows with the offset, and the total needs five more counts.
- **C. Five per-type requests from the web**: five paginations, which can't give one ordered list.

| | A | B | C |
|---|---|---|---|
| One stable global order | Yes (`name, type, id`; id unique within a type) | Yes | No |
| Work per page | Bounded by the index on the tag id | Grows with offset | Five requests |
| Matches the per-type pages' visibility | Same predicate | Same | Same |

**Lean: A**, as a repository method beside `findTargets` (`findTaggedObjects(tagId, org, visibleByType, {search, limit, offset})`) built from `TARGET_TABLES`/`TARGET_COLUMNS`. The service first loads the tag org-scoped and readable (`visibilityPredicate("tag")`), else 404, as `byTag` filters tags. Each row is `{type, id, name}` (core type names), and the payload is `{objects, total}`. Offset paging is fine at a tag's scale; keyset is the documented step if one grows huge.

### Decision 4 — The UI's type names

`BrowseByTagUI` has its own `TaggedType` and icon map, duplicating `LAUNCHER_TYPE_ICON` and `TAG_TARGET_NOUNS`.

- **A. Switch the component to core's `TagTargetType`** and its icons and nouns, in #1123's component and stories (the PRD says UI changes go there, not a fork).
- **B. Map core → UI names in the container.**

**Lean: A.** One vocabulary, no translation table. Export `DETAIL_ROUTE`'s builder from `launcher-items.util.ts` for each match's `href`.

### Decision 5 — Freshness

The matches query is keyed under `queryKeys.entityTags.root`, `[...root, "objects", tagId, params]`. That covers tag, untag, rename and delete of tags, agent tag tools and object deletes. Object renames invalidate only their own type's root.

- **A. `refetchOnMount: "always"` on the matches query**, so returning to the dashboard after a rename elsewhere refetches the open list.
- **B. Add `entityTags.root` to every object rename's `invalidate`.** That's five call sites, and it refreshes every tag query on each rename.

**Lean: A.** It meets "refresh on return" with one option, and leaves rename mutations alone.

## Tradeoff comparison

| | D1 reuse usage | D2 first 24 | D3 UNION endpoint | D4 core names | D5 refetch on mount |
|---|---|---|---|---|---|
| New contract | No | No | Yes | No | No |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. Chips come from `sdk.entityTags.list({ include: "usage", sortBy: "name", sortOrder: "asc", limit: 24, offset: 0 })`. Each chip's count is the sum of its readable per-type usage. A 0 tag shows, and pressing it shows the nothing-visible state.
2. New `GET /api/entity-tags/:id/objects` (`limit`, `offset`, `search`): the tag must be in the caller's org and readable, else `404`. One `UNION ALL` of the five types under each type's visibility predicate, ordered `name, type, id`, returns `{ objects: { type, id, name }[], total }`. Search covers name (and key for entities and views). It is classified in `route-authorization.map.ts` like `/api/search`, with a registered `TaggedObjectListPayload` schema in `@openapi`.
3. Core: `TaggedObjectListRequestQuerySchema` (`PaginationRequestQuerySchema`, no `sortBy`) and `TaggedObjectSchema`/payload in `entity-tag.contract.ts`.
4. Web: a `BrowseByTag` container (in `BrowseByTag.component.tsx`) owns the selection and a `usePagination` for the matches. Selecting another tag resets search and page. It passes `matchesToolbar`, `matchesFiltered` (`isFiltered`) and `matchesStatus`, and the dashboard renders it in the workbench's `tags` slot.
5. `BrowseByTagUI` takes core `TagTargetType` with `LAUNCHER_TYPE_ICON`/`TAG_TARGET_NOUNS`, and its stories and fixtures follow. `launcher-items.util.ts` exports the detail-href builder.
6. `sdk.entityTags.objects(tagId, params)` is keyed under `entityTags.root`, with `refetchOnMount: "always"`. Today's invalidations cover the rest.
7. Docs: glossary "Tag", FAQ "How do tags work?" and the dashboard-sections FAQ say tags can be browsed from the dashboard. The ACR notes the section.

## Open questions

1. **Chip cap: 24?** A larger org may have more tags than fit, and See all goes to `/tags`. Lean: 24, by name.
2. **Should the chips hide tags the caller can't read?** Tags have their own visibility (`visibilityPredicate("tag")`), which the list already applies, so "every member sees the same tag set" holds only where tag read is granted to all, the default. Lean: keep the list's tag visibility; no special case.
3. **Should search match entity and view keys?** `findTargets` does, and a key is what some users type. Lean: yes, same as `findTargets`.

## Enterprise-scale considerations

- **Concurrency & correctness:** read-only. A tag deleted mid-session 404s its objects read; the UI already clears the selection when the tag leaves the list. Lean: render a 404 on the matches as the error state until the list refetch removes the chip.
- **Accuracy & auditability:** N/A because there are no writes or billing.
- **Failure modes:** a failed chips or matches read shows `DataResult`'s inline error with Retry and never blanks the dashboard. Visibility is fail-closed: `false` for nothing visible, 404 for an unreadable tag.
- **Scale & unbounded growth:** chips capped at 24, matches paged (limit ≤ 100). Each union arm seeks `entity_tag_assignments_tag_idx`. Lean: offset paging, with keyset noted for a very large tag. No query plan asserted in tests (CLAUDE.md).
- **Multi-tenancy:** every arm filters `organization_id`; the tag is loaded org-scoped first. An integration test covers another org's tag id (404) and a cross-org object never appearing.
- **Contract stability:** a sixth taggable type joins by adding its arm through `TARGET_TABLES`/`TAG_TARGET_TYPES`, which are exhaustive, so type-check forces it.
- **Data lifecycle:** N/A because nothing is stored.

## What this doesn't decide

- Count-sorted or per-user-chosen chips (out of scope by the PRD).
- Tagging from the dashboard (out of scope).
- Keyset paging for the matches (not needed at tag scale).
- An agent tool for tag browsing (out of scope by the PRD answers).

## Next step

`docs/DASHBOARD_BROWSE_BY_TAG.spec.md` pins the endpoint, contracts, container and UI prop change, then `docs/DASHBOARD_BROWSE_BY_TAG.plan.md` slices it, likely four ways:
1. core contracts plus the repository union and its integration tests;
2. the route, OpenAPI and route map;
3. `BrowseByTagUI` on core types, with its stories;
4. the container, the dashboard wiring and docs.
