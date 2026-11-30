# Dashboard browse by tag — Spec

Pins the contract for the dashboard's Browse by tag section ([#1082](https://github.com/EnterpriseBT/portal-ai/issues/1082)):
- the chip counts, from the existing tag list;
- one new cross-type read of a tag's objects;
- the `BrowseByTagUI` type change;
- the container and dashboard wiring.

Discovery: `docs/DASHBOARD_BROWSE_BY_TAG.discovery.md` (confirmed 2026-11-29, open questions taken at their leans).

## Key decisions (flag for review)

1. **Chips:** the first 24 readable tags by name, from the existing `GET /api/entity-tags?include=usage`. A chip's count is the sum of its per-type `usage`. A 0 tag shows.
2. **Matches:** one new route, `GET /api/entity-tags/:id/objects`, with `limit`, `offset` and `search`. A single `UNION ALL` over the five taggable types, each arm under its own `visibilityPredicate`, ordered `name, type, id`, returning a total. An unknown, other-org or unreadable tag is `404 ENTITY_TAG_NOT_FOUND`.
3. **Search:** case-insensitive "contains" on the object's name. Entities and views also match their `key`, as `findTargets` does. Tag description isn't searched; this lists objects.
4. **Type names:** `BrowseByTagUI` switches to core's `TagTargetType`, with `LAUNCHER_TYPE_ICON` and `launcherTypeNoun`. Its private `TaggedType` and icon map go.
5. **Freshness:** the matches query is keyed under `queryKeys.entityTags.root` with `refetchOnMount: "always"`. No mutation gains a new invalidation.
6. **No new `ApiCode`:** `ENTITY_TAG_NOT_FOUND`, `ENTITY_TAG_INVALID_QUERY` and `ENTITY_TAG_FETCH_FAILED` cover it.
7. **Failure modes:** visibility is fail-closed (`false` when nothing is visible; 404 for a tag the caller can't read). A failed chips or matches read is an inline error with Retry, and never blanks the dashboard.

## Scope

### In scope
- Core contracts for the objects read.
- The repository union, service, route, OpenAPI component and route-map entry.
- The SDK method and query key.
- The `BrowseByTagUI` type change, with its stories and fixtures.
- The `BrowseByTag` container, and the dashboard's `tags` slot.
- Help copy and the ACR note.

### Out of scope
- Count-sorted or user-chosen chips.
- Tagging from the dashboard.
- Keyset paging.
- An agent tool.
- Any change to the tag list's own behavior.

## Surface

### Core: `packages/core/src/contracts/entity-tag.contract.ts`

```ts
// ── Objects carrying a tag (#1082) ──
export const TaggedObjectListRequestQuerySchema = PaginationRequestQuerySchema.pick({
  search: true, limit: true, offset: true,
});
export type TaggedObjectListRequestQuery = z.infer<typeof TaggedObjectListRequestQuerySchema>;

/** One object carrying the tag, as the caller can read it. */
export const TaggedObjectSchema = z.object({
  type: TagTargetTypeSchema,
  id: z.string(),
  name: z.string(),
});
export type TaggedObject = z.infer<typeof TaggedObjectSchema>;

export const TaggedObjectListResponsePayloadSchema = PaginatedResponsePayloadSchema.extend({
  objects: z.array(TaggedObjectSchema),
});
export type TaggedObjectListResponsePayload = z.infer<typeof TaggedObjectListResponsePayloadSchema>;
```

`limit` keeps the shared default of 20 and the cap of 100, and `offset` defaults to 0. The schema isn't `.strict()`: `usePagination`'s `queryParams` always carries `sortBy`/`sortOrder`, as every list's does, and the order here is fixed, so other keys are dropped rather than refused (the tag list's query behaves the same).

### API repository: `apps/api/src/db/repositories/entity-tag-assignments.repository.ts`

```ts
/** #1082: one page of the live objects carrying `tagId`, across every
 *  taggable type, each type filtered by `visible[type]` (the caller's read
 *  predicate, `undefined` = all). Sorted by name, type, id; with the total. */
async findTaggedObjects(
  tagId: string,
  organizationId: string,
  visible: Record<TagTargetType, SQL | undefined>,
  opts: { search?: string; limit: number; offset: number },
  client: DbClient = db
): Promise<{ rows: { type: TagTargetType; id: string; name: string }[]; total: number }>
```

- **One arm per `TAG_TARGET_TYPES` entry:**
  - `SELECT '<type>' AS type, t.id, <name> AS name FROM <TARGET_TABLES[type]> t`;
  - `WHERE t.organization_id = $org AND t.deleted IS NULL AND <visible[type]>`;
  - `AND EXISTS (SELECT 1 FROM entity_tag_assignments a WHERE a.<TARGET_COLUMNS[type]> = t.id AND a.entity_tag_id = $tag AND a.deleted IS NULL)`;
  - with `search`: `AND (<name> ILIKE %s% [OR <key> ILIKE %s%])`, through `ilikeContains`.
- The name column is `label` for entities and `name` otherwise, and `key` exists only on entities and views, both as `findTargets` does.
- **Page:** `SELECT * FROM (<arms joined by UNION ALL>) u ORDER BY name, type, id LIMIT $limit OFFSET $offset`.
- **Total:** `SELECT count(*)` over the same union.
- The arms are built from `TARGET_TABLES`/`TARGET_COLUMNS`, so a new taggable type joins by type-check.

### API service: `apps/api/src/services/tag-assignment.service.ts`

```ts
/** #1082: the objects carrying a tag that the caller can read. The tag must
 *  be live, in the caller's org and readable, else 404 ENTITY_TAG_NOT_FOUND. */
static async listTaggedObjects(
  ctx: PermissionContext,
  tagId: string,
  opts: { search?: string; limit: number; offset: number }
): Promise<{ objects: TaggedObject[]; total: number }>
```

- It loads the tag with `entityTags.findById` and checks its org. It then calls `PermissionService.loadSet(ctx)` and `set.can("resource.read", {type: "tag", id, createdBy})`, the same as `GET /api/entity-tags/:id`.
- It builds `visible` from `set.visibilityPredicate(type, {createdByCol: TARGET_TABLES[type].createdBy, idCol: TARGET_TABLES[type].id})` for each type, then calls `findTaggedObjects`.
- A repository failure is `500 ENTITY_TAG_FETCH_FAILED`, through the file's existing wrap pattern.

### API route: `apps/api/src/routes/entity-tag.router.ts`

`entityTagRouter.get("/:id/objects", getApplicationMetadata, …)`:
- It parses `TaggedObjectListRequestQuerySchema`. A failure is `invalidPayload(ApiCode.ENTITY_TAG_INVALID_QUERY, "Invalid tagged object query", error)`.
- It calls `TagAssignmentService.listTaggedObjects(req.application!.metadata, id, …)`.
- It answers `HttpService.success<TaggedObjectListResponsePayload>(res, { objects, total, limit, offset })`.
- `@openapi`: tags `[Entity Tags]`, bearer security, path `id`, and query `limit`, `offset`, `search`. The `200` is `$ref: '#/components/schemas/TaggedObjectListResponse'`; `400`, `404` and `500` are `ApiErrorResponse`.

`apps/api/src/config/swagger.config.ts` registers `TaggedObjectListResponse: z.toJSONSchema(TaggedObjectListResponsePayloadSchema, JSON_SCHEMA_OPTS)`.

`apps/api/src/__tests__/config/route-authorization.map.ts`:
```ts
"GET /api/entity-tags/{id}/objects": {
  kind: "authorized",
  by: "tag in org + resource.read tag (404); org filter + visibilityPredicate per type (#1082)",
},
```

### Web SDK: `apps/web/src/api/entity-tags.api.ts`, `api/keys.ts`

```ts
// keys.ts, under entityTags
objects: (id: string, params?: TaggedObjectListRequestQuery) =>
  [...queryKeys.entityTags.root, "objects", id, params] as const,

// entity-tags.api.ts
objects: (id: string, params?: TaggedObjectListRequestQuery,
          options?: QueryOptions<TaggedObjectListResponsePayload>) =>
  useAuthQuery<TaggedObjectListResponsePayload>(
    queryKeys.entityTags.objects(id, params),
    buildUrl(`${ENTITY_TAGS_URL}/${encodeURIComponent(id)}/objects`, params),
    undefined,
    { refetchOnMount: "always", ...options }
  ),
```

### Web util: `apps/web/src/utils/launcher-items.util.ts`

It exports `detailHref(type: LauncherItemType, id: string): string`, which returns `${DETAIL_ROUTE[type]}/${encodeURIComponent(id)}`, and `toLauncherItem` uses it.

### Web UI: `apps/web/src/components/BrowseByTag.component.tsx`

- The private `TaggedType` and the `TYPES` map are removed. `TagMatch` becomes `{ id: string; name: string; type: TagTargetType; href: string }`.
- A match's icon is `LAUNCHER_TYPE_ICON[type]`, and its secondary text is `launcherTypeNoun(type)` with the first letter capitalized ("Station", "Pinned result", "View", "Connector", "Entity").
- Other props, states and copy are unchanged.

`BrowseByTag` is the container in the same file. It takes no props.
- **Chips:**
  - It calls `sdk.entityTags.list({ include: "usage", sortBy: "name", sortOrder: "asc", limit: BROWSE_TAG_CHIP_LIMIT /* 24 */, offset: 0 })`, rendered in `DataResult` (an inline error with Retry).
  - Each row's count is `Object.values(tag.usage ?? {}).reduce((a, b) => a + b, 0)`.
- **Selection:** it keeps `selectedTagId`. `onSelectTag` sets the selection and calls `pagination` reset (search cleared, first page), so choosing another tag or deselecting starts fresh.
- **Matches:**
  - It uses `usePagination({ defaultSortBy: "name", defaultSortOrder: "asc", … })` for search and paging only, with no sort control.
  - It calls `sdk.entityTags.objects(selectedTagId, pagination.queryParams /* limit, offset, search */, { enabled: selectedTagId !== null })`.
  - `SyncTotal` feeds `pagination.setTotal`.
  - It passes `matchesToolbar = <PaginationToolbar {...pagination.toolbarProps} />`, `matchesFiltered = pagination.isFiltered` and `matchesStatus` from the query (`loading` while pending, `error` on error, `ready` otherwise).
- A match's `href` is `detailHref(type, id)`.
- The chips stay enabled while the matches load.

### Web view: `apps/web/src/views/Dashboard.view.tsx`

`DashboardViewUIProps` gains `browseByTag: React.ReactNode`. It's passed as the workbench's `tags`, and the container passes `<BrowseByTag />`.

### Docs
- `packages/core/src/content/glossary.util.ts`: the "Tag" term adds that the dashboard's Browse by tag lists everything carrying a tag.
- `faq.util.ts`: "How do tags work?" says the same. The dashboard-sections answer names Browse by tag.
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: a #1082 build note (the toggle chips' `aria-pressed`/`aria-controls`, the named list and the toolbar announcements), with a new date.

## Migration

None. The existing `entity_tag_assignments_tag_idx` serves each arm's tag filter.

## Seed

None.

## TDD test plan

Run from each package: `npm run test:unit -- --testPathPattern <file>`, `npm run test:integration -- --testPathPattern <file>`.

### Core: `packages/core/src/__tests__/contracts/tag-list.contract.test.ts` (extend)
1. Defaults: `limit` 20, `offset` 0.
2. `limit` 500 is capped at 100.
3. `sortBy`/`sortOrder` are accepted and dropped from the parsed query.
4. The payload parses `{objects, total, limit, offset}` and rejects an unknown `type`.

### API repository: `apps/api/src/__tests__/__integration__/db/repositories/entity-tag-assignments.repository.integration.test.ts` (extend)
5. All five types carrying the tag are listed, and an untagged object isn't.
6. The order is name, then type, then id, and pages are stable: `offset` and `limit` across ties give no repeats and no gaps.
7. A soft-deleted object, and a soft-deleted assignment, are excluded.
8. Search matches the name, and the key for entities and views.
9. `visible[type] = sql\`false\`` drops that type from both rows and total.
10. Another org's objects carrying the tag are excluded.

### API route: `apps/api/src/__tests__/__integration__/routes/entity-tag.router.integration.test.ts` (extend)
11. The owner gets every tagged object, with `total`.
12. A member sees only readable objects: a pin shared with them is in, another member's pin is out, and `total` matches.
13. Another org's tag id is a 404.
14. An unreadable tag is a 404.
15. A deleted tag is a 404.
16. `?limit=abc` is `400 ENTITY_TAG_INVALID_QUERY`.
17. `search` narrows the results and `total`.

### API agreement: `apps/api/src/__tests__/__integration__/routes/search-visibility.agreement.integration.test.ts` (extend)
18. For a member, the objects read lists exactly the tagged objects each type's own list route returns.

### API guards
The route-map guard, the swagger component test (`swagger.config.test.ts`) and the `@openapi` presence check pass with the new entries. No new test file is needed.

### Web: `apps/web/src/__tests__/BrowseByTag.test.tsx` (update + extend)
19. Each match shows its core type's icon and noun.
20. The existing states (empty, loading, error, filtered, nothing-visible, toggle, clearing a selection that disappeared) still pass on core type names, with axe.

### Web: `apps/web/src/__tests__/launcher-items.util.test.ts` (extend)
21. `detailHref` builds each type's route and encodes the id.

### Web: `apps/web/src/__tests__/DashboardView.test.tsx` (extend; SDK mocked)
22. Chips render with summed counts, and a 0 tag shows.
23. Pressing a tag requests only its objects, and the chips stay enabled while they load.
24. Searching sends `search`, and choosing another tag resets search and page.
25. A matches error shows the error state, and the chips still work.
26. A chips error shows inline Retry.
27. The section renders in the workbench's Browse by tag, with axe.

**Totals ≈ 27 cases** (4 core, 14 API, 9 web), plus the existing BrowseByTag cases carried onto the new types.

## Acceptance criteria

- [ ] Chips show the first 24 readable tags by name, each with the count of tagged objects the caller can read. A tag with none shows 0.
- [ ] Pressing a tag lists, under the chips, only the readable objects carrying it, each with its type's sidebar icon, a name linking to its page, and its type.
- [ ] The list is paginated with search through `PaginationToolbar`. `total` counts only readable matches (and, with a search, only those matching it). No request is unbounded.
- [ ] Pressing the tag again hides the list. Pressing another switches to it and resets the search and page.
- [ ] An unreadable object never appears and never changes a count. Another org's tag id is a 404.
- [ ] Deleting a tag removes its chip, and an open list for it closes.
- [ ] Tagging, untagging, deleting or renaming an object refreshes counts and the open list on return to the dashboard.
- [ ] With no tags, the section shows the teaching empty state linking to the Tags page.
- [ ] Every new or changed component's tests run `expectNoAxeViolations`.

## Risks & rollback

- **Visibility drift between the union and the per-type lists.** It would leak or hide objects. Case 18 holds the two together, and both use `PermissionSet.visibilityPredicate`. Fail-closed by construction.
- **Union cost on a heavily tagged org.** Each arm seeks the tag index, then filters by visibility. A big tag pays for `OFFSET` at depth, and keyset is the documented next step. No plan is asserted in tests.
- **The `BrowseByTagUI` type change** breaks its stories and fixtures if missed. Type-check catches it.
- **Rollback:** revert the PR. The new route is additive and no schema changes.

## Files touched

- Edit: `packages/core/src/contracts/entity-tag.contract.ts`.
- Edit: `apps/api/src/db/repositories/entity-tag-assignments.repository.ts`, `services/tag-assignment.service.ts`, `routes/entity-tag.router.ts`, `config/swagger.config.ts`, `__tests__/config/route-authorization.map.ts`.
- Edit tests: `packages/core/src/__tests__/contracts/tag-list.contract.test.ts`; the API repository, route and agreement integration tests above; `apps/web/src/__tests__/BrowseByTag.test.tsx`, `launcher-items.util.test.ts`, `DashboardView.test.tsx`.
- Edit: `apps/web/src/api/entity-tags.api.ts`, `api/keys.ts`, `utils/launcher-items.util.ts`, `components/BrowseByTag.component.tsx`, `views/Dashboard.view.tsx`.
- Edit stories: `apps/web/src/stories/BrowseByTag.component.stories.tsx`, `stories/dashboard-fixtures.ts`, `stories/dashboard-tile-fixtures.tsx`.
- Edit docs: `packages/core/src/content/glossary.util.ts`, `faq.util.ts`, `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`.

## Next step

`docs/DASHBOARD_BROWSE_BY_TAG.plan.md` slices this into about three TDD commits:
1. core contracts plus the repository union (cases 1–10);
2. the service, route, OpenAPI and route map, with the agreement test (11–18);
3. the web: the UI type change, the SDK, the container, the dashboard wiring and docs (19–27).
