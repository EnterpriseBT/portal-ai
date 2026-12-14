# Search and sort every row of a paged table — Plan

**The plan implements server-side search and column sort over a query handle, in six test-first slices: pure SQL building first, then derived handles and the route, then the core table, then the web wiring and the docs.**

Spec: `docs/PAGED_TABLE_SEARCH_SORT.spec.md`. Discovery: `docs/PAGED_TABLE_SEARCH_SORT.discovery.md`. Issue: #1305. It builds on #1267 (merged as `99059751a`): the saved copy, cursor pages past it, `useHandlePages` and `DataTableBlock`'s `paging`.

The six slices each sit behind a green test suite and leave the repo compilable. They land as **commits on `feat/1305-paged-table-search-sort`**: one feature, one PR (#1319).

Run tests from each package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern portal-sql-handle
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` in each package touched. A core change also runs the root `npm run build`, because web and site fixtures are typed against core.
5. Move to the next slice.

Sequencing rationale:
- **Slice 1** is pure and has no dependencies. The contract and the SQL builders are what every later slice calls.
- **Slice 2** puts the builder into `runSqlQuery` and `produce`. It's the first slice that touches a real database, proven by integration tests before anything is exposed.
- **Slice 3** exposes derived handles on the route. It needs slice 2's production, and its access tests need the route.
- **Slice 4** is the core table and the notice. It's independent of the API, but placed after it so the web slice can follow at once.
- **Slice 5** wires the web. It needs slice 3's parameters and slice 4's props.
- **Slice 6** is docs only, once the behaviour it describes exists.

---

## Slice 1 — Contract and the view builders

The read contract accepts `search`, `sortBy` and `sortDir`, and the pure util builds the search predicate, the wrapped SQL and its order, plus the saved-copy filter and sort. Nothing calls them yet.

**Files**

- Edit: `packages/core/src/contracts/portal-sql.contract.ts`:
  - `QUERY_HANDLE_SEARCH_MAX_LENGTH`;
  - the three query params and the `sortDir`-needs-`sortBy` refinement;
  - the response's optional `scope`.
- Edit: `packages/core/src/__tests__/contracts/portal-sql.contract.test.ts`.
- Edit: `apps/api/src/services/portal-sql-order.util.ts`: export `isScalarKeyType`.
- New: `apps/api/src/services/portal-sql-view.util.ts`: `HandleView`, `viewFromQuery`, `viewKey`, `searchPredicateSql`, `buildViewSql`, `applyViewToRows`.
- New: `apps/api/src/__tests__/services/portal-sql-view.util.test.ts`.
- Edit: `apps/api/src/__tests__/services/portal-sql-order.util.test.ts`.
- New: `release-notes/unreleased/1305-paged-table-search-sort.md`:
  - `kind: update`;
  - "Large tables now search and sort every row, not just the page you're on."

  This is the branch's first shipped-source change, so `lint:release-notes` holds from here on.

**Steps**

1. **Tests (spec cases 1–11, 28).**
   - `viewFromQuery` returns null for an empty view, and `sortDir` defaults to asc.
   - `viewKey` is stable.
   - The predicate: column selection, `FALSE` when there are none, and escaping of `%`, `_`, `\` and `'` (including an injection-shaped term).
   - `buildViewSql`: an unknown column is a 400; continuable and non-continuable orders; a json sort column gives no order; a search without a sort keeps the parent's order.
   - `applyViewToRows` follows the client rules.
   - `isScalarKeyType`.
   - The contract's trim, max, refinement and `scope`.

   Run; they fail.
2. **Implement.**
   - `searchPredicateSql` reuses `escapeLike` (`utils/filter-sql.util.ts`), `sqlLiteral` and `quoteIdent`.
   - `buildViewSql` reuses `fenceSql` and `orderBySql`.
   - `applyViewToRows` copies `DataTableBlock`'s compare (`localeCompare`, numeric).

   Green.
3. Lint and type-check (api, core). Then the root build.

**Done when:** cases 1–11 and 28 pass, and nothing outside the tests imports `portal-sql-view.util.ts`.

**Risk:** core's NodeNext build needs `.js` on relative imports. Type-check misses it, so the root build is the check.

---

## Slice 2 — Producing a derived result

`runSqlQuery` takes `view`: the describe always runs, the query is wrapped, the view's order is staged, and the count covers the view. `produce` passes `view` through, and `produceViewFromSaved` stages a parent's saved copy filtered and sorted.

**Files**

- Edit: `apps/api/src/services/portal-sql.service.ts`: the `view` param in `runSqlQuery`. With it, the describe runs, then `buildViewSql`, `LIMIT rowCap+1`, `appliedOrder` from the view, and `computeExactTotal` over the view SQL.
- Edit: `apps/api/src/services/portal-sql-handle.service.ts`:
  - `ProduceOptions.view`;
  - `StoredHandleMeta._viewOf` / `_viewScope`;
  - `produceViewFromSaved`;
  - `getPage` adds `scope: "saved"`.
- Edit: `apps/api/src/__tests__/services/portal-sql-handle.service.test.ts` (cases 16–17).
- Edit: `apps/api/src/__tests__/__integration__/services/portal-sql-handle.integration.test.ts` (cases 23–25 and 27, driven through `produce` + `getPage`).

**Steps**

1. **Tests (spec cases 16, 17, 23, 24, 25, 27).**
   - `produce` with `view` runs as the given user, and `portalResultId` is carried.
   - A no-SQL parent goes through the saved copy, with `scope: "saved"` when the parent was truncated.
   - Integration, with the cap lowered in the test:
     - a search across the cap returns every match once, with an exact count;
     - a tied, null-bearing text sort pages every row once across the boundary;
     - a hostile term matches literally;
     - a join is staged sorted and isn't continuable.

   Run; they fail.
2. **Implement** the `view` branch in `runSqlQuery` beside `stableOrder`'s (`portal-sql.service.ts:1873-1893`), then the handle-service additions. Green.
3. Lint and type-check (api).

**Done when:** cases 16, 17, 23–25 and 27 pass, and the full handle integration file is green (the existing #1267 cases are unaffected).

**Risk:** the describe now runs for a query with its own top-level LIMIT too. Integration case 27 and the existing LIMIT case cover it. The count runs over the view SQL, so a timeout gives `matchedCountExact: false`, as today.

---

## Slice 3 — Derived handles on the read route

`resolveView` reuses or builds a derived handle per (parent, view), with the 20-entry mapping and the single-flight. The route authorizes the parent, resolves the view, charges the bucket once per build, and serves the derived handle's page.

**Files**

- Edit: `apps/api/src/services/portal-sql-handle.service.ts`: `resolveView`, the mapping keys (`…:views`, `…:views:order`) and the in-process single-flight map.
- Edit: `apps/api/src/routes/portal-sql-handle.router.ts`: `viewFromQuery`, `resolveView` with `beforeBuild: handlePageRateLimit`, then `pageRerunsQuery` and `getPage` on the derived handle, plus the `@openapi` params and `scope`.
- Edit: `apps/api/src/config/swagger.config.ts`: the re-registered query and response schemas.
- Edit: `apps/api/src/__tests__/services/portal-sql-handle.service.test.ts` (cases 12–15).
- Edit: `apps/api/src/__tests__/routes/portal-sql-handle.router.test.ts` (cases 18–22).
- Edit: `apps/api/src/__tests__/__integration__/services/portal-sql-handle.integration.test.ts` (case 26, through the route or `authorizeCallerRead` + `resolveView`).

**Steps**

1. **Tests (spec cases 12–15, 18–22, 26).**
   - A null view leaves the parent untouched.
   - Build once, then reuse, with `beforeBuild` called once.
   - Two concurrent calls build once.
   - The mapping evicts its 21st entry, and a missing derived handle rebuilds.
   - The route:
     - authorizes on the parent, and a pin reads as its definer;
     - answers 404 for another user's handle;
     - refuses a bad `sortBy` with no build, and `sortDir` without `sortBy`, and a 201-character search;
     - charges the bucket once per build, and answers 429 with no build when it's refused;
     - refuses a parent cursor sent with a search;
     - never returns the derived id.
   - Integration: detaching the reader's view between the build and the next page answers 404 with no rows.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check (api).

**Done when:** cases 12–15, 18–22 and 26 pass, and `route-authorization.map.ts` needs no change (same route, same classification). Check with its guard.

**Risk:** a parent that expires between `getMeta` and `resolveView` follows the existing 404 path. Keep `resolveView`'s Redis reads after authorization, so an unauthorized caller can't trigger a build.

---

## Slice 4 — `DataTableBlock` server search and sort, and the notice

`DataTableBlockPaging` takes `search` and `sort`: the search box and sortable headers in paging mode, the no-match row, and the announced match count. `partialDataNote` gains `scope: "saved"`.

**Files**

- Edit: `packages/core/src/ui/DataTableBlock.tsx`. Its styling goes in the theme (both JSONs / `a11yComponents()`), never `sx`.
- Edit: `packages/core/src/utils/partial-data-note.util.ts`.
- Edit: `packages/core/src/__tests__/ui/DataTableBlock.test.tsx` (cases 29–32, with axe on each state).
- Edit: `packages/core/src/__tests__/utils/partial-data-note.util.test.ts` (case 33).
- No story change: core has no `DataTableBlock` story (only `DataTable.stories.tsx`).

**Steps**

1. **Tests (spec cases 29–33).**
   - Typing calls `onChange` without filtering, and the box keeps its name.
   - Header clicks cycle asc → desc → off, with `aria-sort`.
   - No matches shows the message and hides the pager.
   - The count is announced once per change.
   - The saved-scope note reads with of / at least / more than.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check (core), then the root build.

**Done when:** cases 29–33 pass; client mode's existing tests are unchanged and green.

**Risk:** the announcement must not repeat on every page change (announce only after a search or sort change). Case 32 asserts that.

---

## Slice 5 — Web: the pager hook, the table widget and Show data

`useHandlePages` holds the search (debounced) and sort, resets the cursors on change, and returns `paging.search` and `paging.sort`. The table widget and Show data both use it, so all three surfaces behave the same.

**Files**

- Edit: `apps/web/src/api/portal-sql.api.ts`: `HandleSnapshotParams` and `handleSnapshotUrl`.
- Edit: `apps/web/src/modules/TableWidget/utils/use-handle-pages.util.ts`: the `serverView` option, the state, the debounce, the reset and `scope`.
- Edit: `apps/web/src/modules/TableWidget/TableWidget.component.tsx`: passes `serverView`, and `scope` to the notice.
- Edit: `apps/web/src/components/VisualDataTable.component.tsx`: the container moves onto `useHandlePages(handleId, { serverView: true })` and drops its offset state.
- Edit: `apps/web/src/modules/TableWidget/__tests__/TableWidget.test.tsx` (cases 34–38 and 40).
- Edit: `apps/web/src/__tests__/VisualDataTable.test.tsx` (case 39).

**Steps**

1. **Tests (spec cases 34–40).**
   - Typing debounces into one request at page one.
   - A sort sends `sortBy`/`sortDir`, and clearing it returns to the unsorted params.
   - A search clears the kept cursors, and Next past the saved rows uses the view's cursor.
   - A sort-column 400 shows no Retry, and a 500 during a build offers Retry.
   - `scope: "saved"` shows its notice.
   - Show data pages past the saved rows by cursor, then searches and sorts (axe).
   - A one-page table keeps searching and sorting in the browser without a request.

   Run; they fail.
2. **Implement.** Use fake timers for the debounce in tests. Green.
3. Lint and type-check (web).

**Done when:** cases 34–40 pass, and the full TableWidget, VisualDataTable, D3Widget, MapWidget and PortalSession suites are green (Show data is rendered under charts and maps).

**Risk:** `PortalSession.test.tsx` looped on an unstable mock in #1267. Any new hook return must be referentially stable, or its mock must be. Show data gains cursor paging it didn't have before; check a capped chart's Show data past 100,000 rows in the smoke.

---

## Slice 6 — Help, the ACR and docs in sync

The user-facing and buyer-facing docs say what now ships.

**Files**

- Edit: `packages/core/src/content/glossary.util.ts`: "Query Handle" says a table searches and sorts every row.
- Edit: `packages/core/src/content/troubleshooting.util.ts`: "I only see some of my rows" says a custom tool's result searches its saved rows only, and says so.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: 1.3.1 (`aria-sort` on server-sorted headers), 4.1.3 (the match count is announced), and the date.
- Edit: `apps/web/CLAUDE.md`: the "Show data" bullet that says a handle's paging has "no search or sort over a partial result" (now false).

**Steps**

1. **Tests.** `help-findability.test.ts` and the glossary-route and permission-copy guards must stay green. Add an alias if a phrasing such as "sort a big table" misses the entry. Run.
2. **Edit** the copy. Green.
3. Lint (core), and `npm run lint:release-notes` at the root.

**Done when:** the guards pass, and every surface in the root `CLAUDE.md` → "What changed → what to check" table for a user-visible table change has been rechecked.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Contract params, the view util, the release note | Cases 1–11, 28; root build |
| 2 | `runSqlQuery` view, derived production, the saved-copy path | Cases 16–17, 23–25, 27; handle integration green |
| 3 | `resolveView`, the route, OpenAPI | Cases 12–15, 18–22, 26; route-authorization guard |
| 4 | `DataTableBlock` server search and sort, the notice | Cases 29–33 with axe; root build |
| 5 | The web hook, the table widget, Show data | Cases 34–40; widget suites green |
| 6 | Glossary, troubleshooting, ACR, `apps/web/CLAUDE.md` | Help guards; `lint:release-notes` |

## Cross-slice notes

- **Core changes ripple.** Slices 1 and 4 change core types that web and site fixtures read. Run the root `npm run build` before pushing either.
- **The API dev server keeps stale core** after a core rebuild (nodemon watches `apps/api/src` only). Restart it before any manual check after slices 1 and 4.
- **No migration, no seed, no new `ApiCode`.** The route's classification in `route-authorization.map.ts` is unchanged.
- **Security review is required** (data access: SQL re-runs with the reader's or a pin definer's access). The point to show it is the wrapper built after validation (spec Key decision 2). Its inputs are only `sqlLiteral` and `quoteIdent` output, covered by cases 4, 5 and 25.
- **Doc sync:** besides slice 6, check whether the FAQ answers about tables mention search or sort (none found while writing the spec). The release note lands in slice 1 and may be reworded in slice 6.

## Next step

Implementation starts on `feat/1305-paged-table-search-sort` with slice 1, tests first, one commit per slice, once this plan is confirmed.
