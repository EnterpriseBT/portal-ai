# Pin a view or entity without the agent — Plan

**This plan implements source pins (a pin whose base is one curated view's or one entity's rows) TDD-first:**
- the one-source schema and model
- the `SessionScope` seam
- source resolution for each kind of data access, including guarded each-viewer composition
- the create route
- the web entry points and pin-page states
- the docs

Spec: `docs/PIN_VIEW_OR_ENTITY.spec.md`. Discovery: `docs/PIN_VIEW_OR_ENTITY.discovery.md`. Issue: #1389. It builds on shipped #1248 (pin data access: user, group or each viewer; `pin_viewer_sources`) and #640 (the definer and revocation).

Seven slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1389-pin-view-or-entity`**, one feature in one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package, focused on the files a slice touches (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary (after slice 1, also `npm run build` from the root: it is a core model change).
5. Move to the next slice.

Sequencing rationale. Leaf contract first, then the seam with no behaviour change, then the server behaviour by data-access mode, then the route that creates the rows, then the UI:

- **Slice 1:** the schema, model and contracts. Every later slice types against them. Station pins narrow `stationId` where it became nullable.
- **Slice 2:** the `SessionScope` refactor. It is a pure reshaping that station suites prove unchanged, and it lands before any source behaviour, so a regression is attributable.
- **Slice 3:** source resolution with no reader's base, plus `executePin` for creator and group modes, plus source deleted. Integration tests insert source pins through the repository, since there's no route yet.
- **Slice 4:** each-viewer composition, viewer sources and definer change/exposure. It carries the Paid-invoices acceptance and the hidden-column test.
- **Slice 5:** `POST /sources`, `include=source`, OpenAPI and the route map. It closes the API.
- **Slice 6:** the pure UI components in Storybook, the **design sign-off gate** (product signs off before wiring).
- **Slice 7:** the wiring (SDK, containers, navigation), plus the docs.

---

## Slice 1 — One-source schema, model and contracts

This slice makes `portal_results` hold exactly one source, and gives core the `PinSource` vocabulary and the create body. No behaviour reads the new columns yet.

**Files**

- New:
  - `apps/api/drizzle/0159_pin-sources.sql`, `apps/api/drizzle/meta/0159_snapshot.json`, plus `meta/_journal.json` (from `npm run db:generate -- --name pin-sources`, hand-checked against the spec's SQL).
  - `release-notes/unreleased/1389-pin-view-or-entity.md`: `kind: feature`, "Pin a saved view or an entity's records straight from its page, without opening a portal." It's the first slice to change shipped source.
- Edit:
  - `packages/core/src/models/portal-result.model.ts`: nullable `stationId`, `curatedViewId`, `connectorEntityId`, the one-source refine, `PinSource`, `pinSourceOf`.
  - `packages/core/src/contracts/portal.contract.ts`: `PinSourceBodySchema`, and the list shape's `sourceKind`/`sourceName`/`sourceDeleted`.
  - `packages/core/src/contracts/pinned-result.contract.ts`: `PinnedSourceTableContentSchema`.
  - The #1248 viewer-source contract: nullable `curatedViewId` in `ChooseViewerSourceBody`, and `entityReadable` on candidates.
  - `apps/api/src/db/schema/portal-results.table.ts`, `type-checks.ts`, `zod.ts`: the columns, the check and the indexes.
  - **Station-only consumers of `row.stationId`** narrow through `pinSourceOf` and throw `PORTAL_RESULT_NOT_REEXECUTABLE` on a non-station pin. No source pin exists yet, so this is unreachable until slice 3 replaces it where needed. The consumers:
    - `portal-results.router.ts` (the list filter)
    - `dissolve-precompute.processor.ts:165-173`
    - `portal-map-tile.service.ts`
    - `pin-definer-change.service.ts` (`pipelineOf` already reads the pipeline)

**Steps**

1. **Tests (spec: core ≈10, the database's half of the api integration ≈4):**
   - `portal-result.model.test.ts`: each single source parses; none or two fails; `pinSourceOf` maps each kind.
   - The `PinSourceBodySchema` cases.
   - A new `__integration__/db/pin-sources.integration.test.ts`: the database refuses no source and refuses two sources, accepts each single source, and existing station rows stay valid.
   - Run them and confirm they fail.
2. **Implement** the model, contracts, table, parity files and migration, then narrow the consumers. Green.
3. Root `npm run build` (core model ripple: the web/site typed fixtures, per memory), then lint and type-check.

**Done when:** the model, contract and database cases pass, and the full build is green with no behaviour change for station pins.

**Risk:**
- The drizzle generator may name or order the check differently from the spec: hand-edit the SQL and keep the snapshot consistent.
- Commit the journal with the migration.
- The `.js` suffix on the new core relative imports.

---

## Slice 2 — `SessionScope` seam, with station behaviour unchanged

This slice replaces the bare `stationId` in the session builder with `SessionScope`, so a later slice can add the source arm. The only scope in use is `{ kind: "station" }`.

**Files**

- Edit:
  - `apps/api/src/services/portal-sql.service.ts`:
    - the `SessionScope`/`SourceBase` types and `SOURCE_VIEW_KEY`
    - `resolveGrantedViewColumns(scope, …)`, `resolveViewsForSession(scope, …)`, `sessionViewsKey(scope, …)` with `scopeKey`
    - `runSqlQuery`/`explainSqlQuery` accept `scope?` beside `stationId`, with exactly one set; the source arm throws `500 PORTAL_SQL_FORBIDDEN` "not yet supported"
  - Every caller passes `{ kind: "station", stationId }`:
    - `portal-map-tile.service.ts`
    - `dissolve-precompute.processor.ts`
    - the station-context builders and the `station_context` tool
    - `pin-definer-change.service.ts` (`assertWithinCaller`)
    - `viewer-source.service.ts` callers if any
  - The tests that call these signatures directly.

**Steps**

1. **Tests:**
   - In the `portal-sql.service` unit tests, the memo key: the station scope key is equal to today's string for the same inputs (no cache churn), and differs by scope kind.
   - Both `stationId` and `scope`, or neither, is a 500.
   - Run them and confirm they fail.
2. **Implement** the reshaping. Station suites run unchanged: `portal-sql*`, `portal-map-tile*`, `viewer-source*`, `pin-definer-change*`, `portal-viz-refresh*`, plus the `sql_query`/`station_context` tool tests. Green.
3. Lint and type-check.

**Done when:** the new key and guard cases pass, and every existing station suite is green with only call-shape edits.

**Risk:** this is the widest diff, though mechanical. Keep it free of behaviour so review is a call-shape check. If `sessionViewsKey` changes for station scopes, the per-request memo still works, but keep it identical anyway.

---

## Slice 3 — Source resolution and `executePin` (creator and group modes), source deleted

A view or entity pin returns its source's rows as its definer, user or group, sees them. A deleted source answers its own code.

**Files**

- Edit:
  - `portal-sql.service.ts`: the source arm of `resolveGrantedViewColumns` for the **no-`base`** rows of the spec table.
    - **View:** `read curated_view`, its projection and its filter.
    - **Entity:** `read entity`, all live columns and no filter.
    - **Fail-closed `[]`:** unreadable, deleted or another org.
    - The `filterSql` arm goes through `buildGuardedView` as today.
  - `portal-viz-refresh.service.ts`: the `executePin` source branch.
    - `resolveExecution` runs first.
    - A deleted source throws `SourceDeletedError` (422).
    - Otherwise the derived `SELECT <cols> FROM "source" ORDER BY "_record_id"` runs through `runPipeline` with the source scope.
    - Empty `views` throws `SourceUnreadableError`.
  - `pin-definer.service.ts`: `SourceUnreadableError` is recognized by `isUnavailable`.
  - `api-codes.constants.ts`: `PORTAL_RESULT_SOURCE_DELETED` and its recommendation entry.
  - Tests: `portal-sql.service` (the source scope, no base), `portal-viz-refresh.service.test.ts`, `pin-definer.service.test.ts`, `portal-viz-refresh.integration.test.ts`.

**Steps**

1. **Tests:**
   - **Spec api unit, portal-sql, the no-base subset (≈7):** view, entity, unreadable, deleted, another org, memo key by source.
   - **portal-viz-refresh (≈6):** the derived SQL and column order; deleted → 422 while a lost definer wins; creator unreadable → unavailable; station unchanged.
   - **pin-definer:** `SourceUnreadableError` is unavailable.
   - **Integration** (source pins inserted through the repository):
     - creator mode shows the creator's rows to a reader without view read
     - group mode
     - deleted view → 422
     - creator removed from the org → access lost
     - capped paging on a large entity
   - Run them and confirm they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** a source pin row serves live rows in user and group modes, refuses deleted and unreadable sources with the right codes, and station pins are unchanged.

**Risk:** the derived SQL must pass `assertRelationsAllowed` (it names only `source`) and run under the reader role. Cover it with the integration tests, not mocks.

---

## Slice 4 — Each-viewer composition, viewer sources, definer change

A source pin running as each viewer serves each reader their own base, with the pinned view's filter composed only when the base covers the filter's columns. Definer change and exposure work for source pins.

**Files**

- Edit:
  - `portal-sql.service.ts`: the `base` rows of the spec table.
    - base = entity: `read entity`, V's projection and filter.
    - base = view B: `read B`, V ∩ B columns, B's filter AND V's filter.
    - A base on another entity, a base not covering `collectViewFilterFields(V)`, or an empty intersection gives `[]`.
    - Both filters go through the guarded build when either is `filterSql`.
  - `viewer-source.service.ts`:
    - The source-pin `candidates` (key `source`, `entityReadable`, qualifying views).
    - The `state` default: entity, then first view, then none.
    - `baseFor`.
    - `choose(…, null)`.
  - `pin-definer.service.ts`: viewer mode on a source pin returns `{ principal, base, key }` and never throws `ViewerNoSourceError`. `PinExecution.base`.
  - `portal-viz-refresh.service.ts`: viewer mode with no qualifying base returns an inline empty result (200).
  - `pin-definer-change.service.ts`:
    - The source-pin branches of `withSources` (a no-op), `assertWithinCaller` (403 naming the entity label) and `sampler`/`countRows`.
  - `portal-results.router.ts`: `PUT …/viewer-sources/:key` accepts `curatedViewId: null` only on a source pin (else `422 PORTAL_RESULT_SOURCE_INVALID` (the code the route already answers for an unusable choice)).
  - Tests: the matching unit and integration files.

**Steps**

1. **Tests:**
   - **Spec portal-sql, the base subset (≈7):** base = entity; base = view intersection and both filters; base on another entity; filter column not in base; structured and `filterSql` keys; memo key by base.
   - **viewer-source (≈9).**
   - **pin-definer (≈3).**
   - **portal-viz-refresh:** viewer with no base → 200 empty.
   - **pin-definer-change (≈4).**
   - **Integration:**
     - **The Paid-invoices acceptance:** a West-only rep sees paid West invoices only.
     - **The hidden-column filter** gives an empty result, never rows.
     - A `filterSql` view in viewer mode is composed in the reader session.
     - `PUT viewer-sources/source` with `null` (entity readable vs not).
   - Run them and confirm they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** every D3 case in the spec passes, including both security cases, and #1248's station-pin viewer suites are unchanged.

**Risk:**
- **Composing two `filterSql` filters** in `buildGuardedView` is the trickiest code in the ticket. If it doesn't fit cleanly, stop and revisit the spec rather than weakening the guard.
- **Execution keys must include the base,** or two readers would share a handle (the existing #1248 rule).

---

## Slice 5 — Create route and `include=source`

Users can create source pins through the API, and lists and details name their source.

**Files**

- Edit:
  - `portal-results.router.ts`: `POST /sources`.
    1. Strict body.
    2. Pin create check.
    3. Source loaded through its repository plus `ObjectAccessService.readableInOrg` (404).
    4. Insert with `type: "data-table"`, `content: {}`, the name defaulting to the label, and the user definer.
    5. Answer 201.
    - It also gets an `@openapi` block. The `GET /` and `GET /:id` routes accept `include=source`.
  - `portal-results.repository.ts`: LEFT JOIN `curated_views` and `connector_entities`, including deleted rows, for `label` and `deleted`.
  - `swagger.config.ts`: register `PinSourceBody`.
  - `__tests__/config/route-authorization.map.ts`: the new entry from the spec.
  - Tests: `portal-results.router.integration.test.ts`.

**Steps**

1. **Tests (spec route integration ≈11):**
   - 201 for a view and for an entity; the default name.
   - 400 for both ids and for an unknown key.
   - 403 without pin create.
   - 404 for an unreadable source, another org's source and a deleted source.
   - `include=source` gives the name, also to a reader who can't read the source, and sets `sourceDeleted`.
   - The route-map and OpenAPI guards.
   - Run them and confirm they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the API acceptance criteria hold end to end through HTTP: create, read data, delete the source and see 422.

**Risk:** none specific: the source name is shown to every pin reader by design.

---

## Slice 6 — Pure UI components and Storybook sign-off

This slice adds the presentational pieces with stories, for product to sign off before wiring. Nothing calls the API yet.

**Files**

- Edit:
  - **`CuratedViewDetail.view.tsx`'s UI component:** an `onPin` prop and a `pinGate` prop rendering a Pin `GatedButton` beside Edit and Delete. Container wiring comes in slice 7.
  - **`EntityDetailHeader.component.tsx`:** a Pin secondary action from a new `pin` gate.
  - **`entity-actions.util.ts`:** the `pin` gate in `entityDetailActionGates`.
  - **`PinnedResultDetail.view.tsx`'s UI:**
    - The source line: a link when readable, the plain name when not, or "<kind> deleted".
    - Open Portal hidden for source pins.
    - The `source-deleted` notice.
  - **The `ViewerSourcePicker` component:** an "All of <entity>" option and a "You can't read any of <entity>" line.
  - **`PinnedResultCard.component.tsx`:** "from <source>" and "source deleted".
  - **`pin-data.util.ts` / `pin-content.util.ts`:** the `source-deleted` state and its notice copy.
  - Stories for each state, beside the existing stories.
  - Tests: `CuratedViewDetailView.test.tsx`, `EntityDetailHeader.test.tsx`, `PinnedResultDetail.test.tsx` and the `PinnedResultCard` test (spec web ≈14, axe included).

**Steps**

1. **Tests (spec web, the UI-only cases):**
   - The Pin button's shown, enabled and disabled-with-hint states.
   - The entity Pin action and its gate.
   - The pin page's source-line variants, the deleted notice, the picker option and no-access line, Open Portal hidden, axe.
   - The card variants.
   - Run them and confirm they fail.
2. **Implement** the pure components and stories. Green.
3. Lint and type-check. Then **stop for the Storybook sign-off** before slice 7.

**Done when:** the UI tests pass and the product sign-off is recorded on the PR.

**Risk:** the copy must name permissions, never roles (`permission-copy.guard`). The Pin gate hint is "Needs pin create".

---

## Slice 7 — Wiring and docs

This slice connects the buttons to the API and ships the Help copy.

**Files**

- Edit:
  - `apps/web/src/api/portal-results.api.ts`: `pinSource()` (invalidates `portalResults.root`). `chooseViewerSource` accepts `null`.
  - **The `CuratedViewDetail` container and `EntityDetail.view.tsx`:** pin, navigate to `/portal-results/$portalResultId`, and an error toast.
  - **The pin list and detail containers:** fetch with `include=portal,source`.
  - `packages/core/src/content/glossary.util.ts`: the **Pinned Result** wording.
  - `faq.util.ts`: "How do I pin a saved view or an entity?"
  - `troubleshooting.util.ts`: "A pin says its source was deleted".
  - `help-search.util.ts`: aliases.
  - Tests: `CuratedViewDetail.container.test.tsx` (posts `{ curatedViewId }`, navigates, toasts on error), the entity container equivalent, and `help-findability.test.ts`.

**Steps**

1. **Tests (spec web container ≈2 + the entity container + help findability):** run them and confirm they fail.
2. **Implement.** Green.
3. Lint, type-check, then `npm run lint:release-notes` and `npm run build` from the root.

**Done when:** every spec acceptance criterion is walkable in the running app.

**Risk:** web partial module mocks break on a new SDK export (memory). Add `pinSource` to the existing fakes.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Migration, model, contracts, release note | Database and model tests, root build |
| 2 | `SessionScope` reshaping | Station suites unchanged |
| 3 | Source rows for user and group; source deleted | Data-route integration |
| 4 | Each-viewer composition, viewer sources, definer change | Paid-invoices and hidden-column integration |
| 5 | `POST /sources`, `include=source` | Route integration, route-map and OpenAPI guards |
| 6 | Pure UI and stories | UI tests, axe, **Storybook sign-off** |
| 7 | SDK, containers, docs | Container tests, help findability, release-notes lint, build |

## Cross-slice notes

- **Migration:** `0159` must still be the next number when slice 1 lands. If `main` gains a migration first, renumber before merging and keep the journal consistent.
- **Core model ripple:** after slice 1, rebuild core (and spreadsheet-parsing) before running the web or api suites or any local smoke, since the dev servers run stale core dist.
- **The rollback step:** soft-delete the source pins, per the spec's Risks section. It goes in the PR body in slice 5, when source pins first become creatable.
- **Docs in sync:**
  - In this PR: glossary, FAQ, troubleshooting and help aliases (slice 7), and the release note (slice 1).
  - The ACR: the pin page gains states but no new interaction pattern, so check `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` but expect no row change.
  - No tool description or system prompt changes, since there's no agent surface.
- **Review chain after slice 7:** `/code-review`; `/security-review`, which is required here because the change touches data access and multi-tenancy; `/smoke`; `/adversarial-review`, with the composition (hidden-column) probes first.

## Next step

Implementation begins on this branch with slice 1, tests first, once discovery, spec and plan are confirmed.
