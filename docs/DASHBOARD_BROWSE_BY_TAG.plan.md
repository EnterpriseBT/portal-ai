# Dashboard browse by tag — Plan

**TDD-sequenced implementation of the dashboard's Browse by tag: the objects-read contracts and the cross-type union, the `GET /api/entity-tags/:id/objects` route, the `BrowseByTagUI` move onto core type names, and the container wired into the dashboard.**

Spec: `docs/DASHBOARD_BROWSE_BY_TAG.spec.md`. Discovery: `docs/DASHBOARD_BROWSE_BY_TAG.discovery.md`. Issue: #1082 (epic #1085). Builds on the merged #1123 (`BrowseByTagUI`, the workbench's `tags` slot) and the existing `GET /api/entity-tags?include=usage`.

Four slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1082-dashboard-browse-by-tag`** (draft PR #1145): one feature, one PR (per `CLAUDE.md` → "Phase = commit, not PR").

Run tests from each package, only for the touched files (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` at the boundary; (5) next slice. After a core change, `npm run build --workspace @portalai/core` before the API or web uses it.

Sequencing rationale:
- **Slice 1:** the core contracts and the repository union. These are the leaf pieces: the query, independent of permissions and HTTP.
- **Slice 2:** the service and route compose slice 1 with `PermissionSet`. The agreement test lands here, because it needs the route.
- **Slice 3:** the web UI's type change and `detailHref`. Pure UI, no SDK. It sits ahead of the container so the container is written against the final props.
- **Slice 4:** the SDK, container, dashboard wiring and docs. It needs slice 2's route (the SDK types) and slice 3's props.

No migration, no seed.

---

## Slice 1 — Core contracts and the repository union

The objects-read schemas in core, and `findTaggedObjects` over all five taggable types. Nothing calls it yet.

**Files**

- Edit: `packages/core/src/contracts/entity-tag.contract.ts`: `TaggedObjectListRequestQuerySchema`, `TaggedObjectSchema`, `TaggedObjectListResponsePayloadSchema` and their types.
- Edit: `packages/core/src/__tests__/contracts/tag-list.contract.test.ts`.
- Edit: `apps/api/src/db/repositories/entity-tag-assignments.repository.ts`: `findTaggedObjects`.
- Edit: `apps/api/src/__tests__/__integration__/db/repositories/entity-tag-assignments.repository.integration.test.ts`.

**Steps**

1. **Tests (spec cases 1–4).** Defaults, the 100 cap, `sortBy`/`sortOrder` dropped, and the payload's shape with an unknown `type` refused. Run; fail.
2. **Implement** the three schemas. Green. Rebuild core.
3. **Tests (spec cases 5–10).** One fixture tags one object of each type, plus untagged, soft-deleted and other-org objects and a soft-deleted assignment. Cover order and stable paging across name ties, search on name and key, and `visible[type] = sql\`false\`` dropping rows and total. Run; fail.
4. **Implement** `findTaggedObjects`: one arm per `TAG_TARGET_TYPES` entry built from `TARGET_TABLES`/`TARGET_COLUMNS`, `UNION ALL`, `ORDER BY name, type, id`, `LIMIT`/`OFFSET`, and a `count(*)` over the same union. Green.
5. Lint + type-check.

**Done when:** cases 1–10 pass; nothing outside the tests calls `findTaggedObjects`.

**Risk:** drizzle won't bind a JS array as a PG array, so build each arm with `sql` fragments and `sql.join`, not an `ANY($ids)`. The name column differs per type (`label` on entities), and `key` exists only on entities and views. Mirror `findTargets` rather than re-deriving either.

---

## Slice 2 — Service, route, OpenAPI and route map

`TagAssignmentService.listTaggedObjects` and `GET /api/entity-tags/:id/objects`, with the agreement test holding the union to each type's list.

**Files**

- Edit: `apps/api/src/services/tag-assignment.service.ts`: `listTaggedObjects`.
- Edit: `apps/api/src/routes/entity-tag.router.ts`: the route and its `@openapi` block.
- Edit: `apps/api/src/config/swagger.config.ts`: `TaggedObjectListResponse`.
- Edit: `apps/api/src/__tests__/config/route-authorization.map.ts`: the `GET /api/entity-tags/{id}/objects` entry.
- Edit: `apps/api/src/__tests__/__integration__/routes/entity-tag.router.integration.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/routes/search-visibility.agreement.integration.test.ts`.

**Steps**

1. **Tests (spec cases 11–17).** The owner sees everything with `total`. A member sees the shared pin but not another member's. Other-org, unreadable and deleted tags are 404s. `?limit=abc` is `400 ENTITY_TAG_INVALID_QUERY`, and `search` narrows the results and `total`. Run; fail.
2. **Tests (spec case 18).** For a member, the objects read equals the union of each type's own list route filtered to the tag. Run; fail.
3. **Implement:**
   - **Service:** load the tag org-scoped, then `can("resource.read")`, else 404. Build `visible` from `visibilityPredicate` per type, and call the repository. A failure there is `500 ENTITY_TAG_FETCH_FAILED`.
   - **Route:** `safeParse` with `invalidPayload`, then `HttpService.success`. Register the route ahead of any `/:id` handler it could shadow, or after it if Express's matching makes that moot. Check this.
   - **Docs and guards:** add the `@openapi` block, the swagger component and the route-map entry.

   Green.
4. Run the guard suites the entries touch: `route-authorization` (unit), `swagger.config.test.ts`. Lint + type-check.

**Done when:** cases 11–18 pass and the route-map, swagger and `@openapi` guards are green.

**Risk:** the agreement test is only as strong as its fixture. Give the member at least one hidden object of every type, or a type whose predicate is wrong still agrees vacuously.

---

## Slice 3 — `BrowseByTagUI` on core type names, and `detailHref`

The UI drops its private `TaggedType` and `TYPES` map for `TagTargetType`, `LAUNCHER_TYPE_ICON` and `launcherTypeNoun`. `launcher-items.util.ts` exports `detailHref`. The dashboard still renders the #1123 placeholder.

**Files**

- Edit: `apps/web/src/utils/launcher-items.util.ts`: export `detailHref`, and use it in `toLauncherItem`.
- Edit: `apps/web/src/components/BrowseByTag.component.tsx`: the `TagMatch` type, icon and noun (UI only).
- Edit: `apps/web/src/stories/BrowseByTag.component.stories.tsx`, `stories/dashboard-fixtures.ts`, `stories/dashboard-tile-fixtures.tsx`: the fixtures' `type` values.
- Edit tests: `apps/web/src/__tests__/launcher-items.util.test.ts`, `BrowseByTag.test.tsx`.

**Steps**

1. **Tests (spec cases 19, 21).** `detailHref` covers each type and encodes the id, and each match shows its core type's icon and capitalized noun. Move the existing BrowseByTag cases (case 20) onto core type names. Run; fail.
2. **Implement** the type change and `detailHref`. Green.
3. Lint + type-check (it catches any story or fixture still using the old names).

**Done when:** cases 19–21 pass with axe; `toLauncherItem`'s existing tests stay green.

**Risk:** `LauncherItemType` is `SearchResultType` (the five taggable types plus `portal`). So `TagTargetType` is a subset, and indexing `LAUNCHER_TYPE_ICON` and `detailHref` with it type-checks one way. That holds as long as core keeps every tag target in `SEARCH_RESULT_TYPES`. A future tag target missing there fails type-check, which is the right failure.

---

## Slice 4 — SDK, container, dashboard wiring and docs

The `BrowseByTag` container on the real reads, the `browseByTag` dashboard prop, and the Help and ACR copy.

**Files**

- Edit: `apps/web/src/api/keys.ts`: `entityTags.objects`.
- Edit: `apps/web/src/api/entity-tags.api.ts`: `objects`, with `refetchOnMount: "always"`.
- Edit: `apps/web/src/components/BrowseByTag.component.tsx`: the `BrowseByTag` container and `BROWSE_TAG_CHIP_LIMIT`.
- Edit: `apps/web/src/views/Dashboard.view.tsx`: the `browseByTag` prop, passed as the workbench's `tags`.
- Edit: `apps/web/src/__tests__/DashboardView.test.tsx`.
- Edit docs: `packages/core/src/content/glossary.util.ts` ("Tag"), `faq.util.ts` ("How do tags work?" and the dashboard sections), `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (the #1082 note and date).

**Steps**

1. **Tests (spec cases 22–27)**, with the SDK mocked in `DashboardView.test.tsx`:
   - chips with summed counts, including a 0;
   - a press requests only that tag's objects, and the chips stay enabled meanwhile;
   - search sends `search`, and switching tags resets the search and page;
   - a matches error, and a chips error with Retry;
   - the section in the workbench, with axe.

   Run; fail.
2. **Implement** the key, the SDK method, the container (chips in `DataResult`, `selectedTagId`, `usePagination` reset on select, `SyncTotal`, `matchesStatus`) and the dashboard prop. Green.
3. **Docs:** update the glossary and FAQ, then run `glossary.util.test.ts` and `faq.util.test.ts`, plus the help-findability test. Add the ACR note. Rebuild core.
4. Lint + type-check + format.

**Done when:** cases 22–27 pass, the dashboard renders the live section, and the content tests are green.

**Risk:** web partial module mocks break when `api.util`/`sdk` gain an export. Check that `DashboardView.test.tsx`'s SDK mock covers `entityTags.objects` and `entityTags.list` with the include, and that other dashboard tests mocking `sdk` don't fall over on the new method.

---

## Sequence summary

| Slice | Lands | Gating check |
|---|---|---|
| 1 | Core contracts and `findTaggedObjects` | Core cases 1–4; repository cases 5–10 |
| 2 | Service, route, OpenAPI, route map | Route cases 11–17, agreement 18, the route-map and swagger guards |
| 3 | `BrowseByTagUI` on core types, `detailHref` | Web cases 19–21 with axe; stories type-check |
| 4 | SDK, container, dashboard, Help, ACR | Web cases 22–27; glossary, FAQ and findability tests |

## Cross-slice notes

- **Core rebuild:** rebuild after slice 1's contracts and slice 4's content edits. The API dev server doesn't pick up a core rebuild on its own; restart it before any manual check.
- **Freshness:** no mutation gains an invalidation. The objects query sits under `entityTags.root`, which tag mutations already invalidate, and `refetchOnMount: "always"` covers object-side changes (tagging from another page, a delete) on return to the dashboard.
- **Doc sync:** the glossary and FAQ are shared with the marketing site, so their copy describes only what ships. The ACR note moves the report's date.
- **Merge gate:** code-review, security (a new data-access read across five types), smoke and adversarial are all required for a full feature.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch: slice 1 first, tests first, one commit per slice.
