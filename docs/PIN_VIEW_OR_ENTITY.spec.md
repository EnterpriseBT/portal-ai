# Pin a view or entity without the agent — Spec

**Issue:** [EnterpriseBT/portal-ai#1389](https://github.com/EnterpriseBT/portal-ai/issues/1389) · **Discovery:** `docs/PIN_VIEW_OR_ENTITY.discovery.md`

This spec pins the contract for a **source pin**: a `portal_results` row whose base is one curated view's or one connector entity's rows. It is created from the source's page, stores no query, and resolves its one source for whoever the pin runs as.

## Key decisions (flag for review)

1. **D1 — the source is the recipe.** A source pin stores `{ columns? }` content with no `pipeline`. Its SQL is derived at read time.
2. **D2 — one session builder.** `resolveGrantedViewColumns`/`resolveViewsForSession` take a `SessionScope` (a station, or one source) in place of a bare `stationId`. A source session holds one temp view, `source`.
3. **D3 — each viewer, guarded composition.**
   - The pinned view's filter is ANDed over the reader's own base: the entity if they read it, or a readable view of it.
   - A base qualifies only if it projects every column the filter names (`collectViewFilterFields`) and shares at least one column with the pinned view. The pin shows the shared columns.
   - With no qualifying base, the data is empty, never a refusal, and the page names the **entity**.
4. **D4 — a sibling route,** `POST /api/portal-results/sources`.
5. **D5 — source deleted** is a typed `422 PORTAL_RESULT_SOURCE_DELETED`. View and entity deletes are unchanged. A lost definer still answers first.
6. **Discovery Q1–Q5, taken as confirmed:**
   - The reader's base choice reuses `pin_viewer_sources` under key `source`. No row means the default, and choosing the entity deletes the row.
   - A source pin is a table only.
   - An entity pin shows all of the entity's columns, live.
   - Cards show the source's name with `include=source`.
   - The base pages like any capped result.
7. **Object names are not sensitive; records are.** Every reader of a pin sees the pinned view's or entity's name, whether or not they can read it, since knowing a platform object exists reveals no client data. Only record data (rows and column values) is gated, which is what the D3 coverage rule protects.

## Scope

### In scope

1. The migration: two nullable FKs, a nullable `station_id`, and a one-source check.
2. The core model and contract changes: `PinSource`, the create body, and nullable `stationId`.
3. `SessionScope` through the session builder, `executePin` and the definer-change and exposure paths.
4. Each-viewer composition and the source pin's viewer-source candidates.
5. `POST /api/portal-results/sources`, plus `include=source` on the list and detail routes.
6. Source deleted end to end.
7. Pin buttons on the view page and the entity page, and the pin page's source line and states.
8. Docs: glossary, FAQ, troubleshooting and a release note.

### Out of scope

- Summaries and filters (#1265), board tiles (#1386), metrics (#1372).
- An agent tool, joins, per-tier pin limits.
- Restoring a deleted source.
- Maps from a source pin.

## Surface

### Migration — `apps/api/drizzle/0159_pin-sources.sql`

```sql
ALTER TABLE "portal_results" ALTER COLUMN "station_id" DROP NOT NULL;
ALTER TABLE "portal_results" ADD COLUMN "curated_view_id" text REFERENCES "curated_views"("id");
ALTER TABLE "portal_results" ADD COLUMN "connector_entity_id" text REFERENCES "connector_entities"("id");
ALTER TABLE "portal_results" ADD CONSTRAINT "portal_results_one_source_chk"
  CHECK (num_nonnulls("station_id", "curated_view_id", "connector_entity_id") = 1);
CREATE INDEX "portal_results_curated_view_idx" ON "portal_results" ("curated_view_id") WHERE deleted IS NULL;
CREATE INDEX "portal_results_connector_entity_idx" ON "portal_results" ("connector_entity_id") WHERE deleted IS NULL;
```

Generate it with `npm run db:generate -- --name pin-sources` (from `apps/api`), then hand-check it against the block above. Commit the `.sql`, `meta/_journal.json` and `0159_snapshot.json` together. The change is expand-only: no `DROP` and no backfill, since every existing row has a station. The FKs have no `ON DELETE`, because deletes are soft.

### Drizzle table — `apps/api/src/db/schema/portal-results.table.ts`

- `stationId: text("station_id").references(() => stations.id)` (drop `.notNull()`).
- `curatedViewId: text("curated_view_id").references(() => curatedViews.id)`.
- `connectorEntityId: text("connector_entity_id").references(() => connectorEntities.id)`.
- `check("portal_results_one_source_chk", sql\`num_nonnulls(${table.stationId}, ${table.curatedViewId}, ${table.connectorEntityId}) = 1\`)`, beside the existing `portal_results_definer_id_chk`. The precedent is `favorites.table.ts:51`.
- The two partial indexes above.

### Core model — `packages/core/src/models/portal-result.model.ts`

```ts
stationId: z.string().nullable(),
curatedViewId: z.string().nullable(),
connectorEntityId: z.string().nullable(),
```

A second `.refine` requires exactly one of the three non-null (message: `"A pin has exactly one source"`, path `["stationId"]`). It also exports:

```ts
export type PinSource =
  | { kind: "station"; stationId: string }
  | { kind: "curated_view"; curatedViewId: string }
  | { kind: "connector_entity"; connectorEntityId: string };
export function pinSourceOf(p: Pick<PortalResult, "stationId" | "curatedViewId" | "connectorEntityId">): PinSource;
```

`pinSourceOf` throws on a row with no source or more than one, which the database check makes unreachable. `type-checks.ts`/`zod.ts` stay in parity.

### Contracts — `packages/core/src/contracts/`

- **`portal.contract.ts`** adds a strict body (each arm `.strict()`; `nameField()` optional):
  ```ts
  export const PinSourceBodySchema = z.union([
    z.object({ curatedViewId: z.string().min(1), name: nameField().optional() }).strict(),
    z.object({ connectorEntityId: z.string().min(1), name: nameField().optional() }).strict(),
  ]);
  export type PinSourceBody = z.infer<typeof PinSourceBodySchema>;
  ```
- **The list shape** (`portal.contract.ts:318`) gains three optional fields, present with `include=source`:
  - `sourceKind: "station" | "curated_view" | "connector_entity"`.
  - `sourceName: string | null`.
  - `sourceDeleted: boolean`.
- **`pinned-result.contract.ts`** adds `PinnedSourceTableContentSchema = z.object({ columns: z.array(z.string()).optional() }).strict()`, validated in place of `PinnedDataTableContentSchema` when the pin's source isn't a station.
- **`ChooseViewerSourceBody`** (#1248): `curatedViewId` becomes `z.string().min(1).nullable()`. `null` means "the entity itself" and is accepted only on a source pin. On a station pin it is `422 PORTAL_RESULT_SOURCE_INVALID` (the code the route already answers for an unusable choice).
- **Viewer-source candidates payload:** each source gains `entityReadable: boolean`. On a source pin, `views` lists only qualifying bases.

### Session scope — `apps/api/src/services/portal-sql.service.ts`

```ts
export type SessionScope =
  | { kind: "station"; stationId: string }
  | { kind: "source"; source: Exclude<PinSource, { kind: "station" }>; base?: SourceBase };
/** Viewer mode: the reader's own base the pinned source composes over. */
export type SourceBase =
  | { kind: "connector_entity"; connectorEntityId: string }
  | { kind: "curated_view"; curatedViewId: string };
export const SOURCE_VIEW_KEY = "source";
```

**Signature changes:**
- `resolveGrantedViewColumns(scope: SessionScope, organizationId, principal, client?, opts?)`.
- `resolveViewsForSession(scope: SessionScope, …)`.
- `sessionViewsKey(scope, …)` → `views:${scopeKey(scope)}:${org}:${executionKey}`, where `scopeKey` is `station:<id>`, `view:<id>[+base:<kind>:<id>]` or `entity:<id>[+base:…]`.
- `forgetSessionViews` keeps a station-only parameter.
- Every existing caller passes `{ kind: "station", stationId }`. That covers the map tiles, `buildStationContext`/`station_context`, `sql_query`, the dissolve processor and definer change.

**Source scope resolution**, always one granted entry under key `source`:

| Mode | Source | Gate | Columns | Filter |
|---|---|---|---|---|
| no `base` | view V | `resource.read curated_view` V for the principal | V's projection | V's filter |
| no `base` | entity E | `resource.read entity` E | all live columns (`entityColumnNames`) | none |
| `base` = entity E | view V or entity E | `resource.read entity` E | V's projection (or all) | V's filter |
| `base` = view B (of E) | view V or entity E | `resource.read curated_view` B | V ∩ B | B's filter AND V's filter |

- **Fail-closed rules:**
  - Each row loads org-scoped.
  - An unreadable or deleted source or base returns `views: []`.
  - A `base` whose entity differs from the source's entity returns `views: []`.
  - A view pin's `base` must project every column in `collectViewFilterFields(V)`, or it returns `views: []`.
- **Filter rendering:** a structured filter renders with `renderFilterGroupToSql`, both filters ANDed in parentheses after the org/soft-delete guard. If either filter is `filterSql`, the entry goes through `buildGuardedView` carrying both filters, served only in the reader session (`renderViewFilterWhere`'s existing refusal stands for the API role).
- **The `_meta_*` views** describe the one `source` entry, labelled with the source's label.

**How a SQL call names its source.** The source rides `SessionOptions.source: { source: SessionSource; base?: SourceBase | null }`, set with a null `stationId`. It doesn't get a new parameter. Session options already travel from a pin read through `AnalyticsService.sqlQuery` to `runSqlQuery`, and the handle layer persists them for re-runs, so the source follows the same path as #1248's aliases. Handles persist it as `_source` beside `_aliases` (slice 3).

`scopeOfCall(stationId, session)` turns a call into a `SessionScope`: a station, or the session's source. Both or neither is a 500 `PORTAL_SQL_FORBIDDEN`.

`stationScope(id)` builds the station arm, and `scopeKey(scope)` keeps a station's memo key identical to before (its bare id).

### Pin execution — `apps/api/src/services/portal-viz-refresh.service.ts`, `pin-definer.service.ts`

- **`executePin(row, viewer, deps)`** branches on `pinSourceOf(row)`:
  - **station:** unchanged.
  - **source:** `resolveExecution` runs first (a lost definer or deleted group wins). Then:
    1. **A deleted source** throws `SourceDeletedError` → `422 PORTAL_RESULT_SOURCE_DELETED`, "This pin's source was deleted." It is not routed through `unavailableError`: the fact is shown to every reader of the pin.
    2. **The derived SQL** is `SELECT <quoted columns> FROM "source" ORDER BY "_record_id"`, where the columns are the scope's resolved columns in projection order. It runs through `runPipeline` with `{ kind: "source", source, base? }`, so capping and handles behave as for any pin (#1267).
    3. **An empty `views`** from the scope gives a different result per mode:
       - **creator or group mode:** `SourceUnreadableError`, which `isUnavailable` recognizes, so it goes through `unavailableError` like a lost view today.
       - **viewer mode:** an inline empty result, `200`, with no rows and no refusal.
- **`PinDefinerService.resolveExecution`, viewer mode on a source pin:** it doesn't consult `ViewerSourceService.sourcesOf`, and returns `{ principal: user(requester), base, key }`. `base` comes from `ViewerSourceService.baseFor(row, userId)` and may be `null`; the key includes `base`. `ViewerNoSourceError` is never thrown for a source pin.
- **`PinExecution`** gains `base?: SourceBase | null`.

### Viewer sources — `apps/api/src/services/viewer-source.service.ts`

- **`candidates(row, userId)` on a source pin** returns one entry, with key `source`:
  - `connectorEntityId` is E (V's entity for a view pin).
  - `entityLabel` is E's label.
  - `entityReadable` is `read E`.
  - `views` are the readable views of E that qualify under the D3 rule. An entity pin has no filter, so any readable view of E with at least one column qualifies.
- **`state`** default when there's no choice row: the entity if `entityReadable`, else the first qualifying view by label, else none. A stored choice that no longer qualifies falls back the same way.
- **`baseFor(row, userId): Promise<SourceBase | null>`** is the effective base.
- **`choose(row, userId, "source", curatedViewId | null)`:** `null` soft-deletes the reader's row, and is refused unless `entityReadable`. A view id must be a qualifying candidate, else `422 PORTAL_RESULT_SOURCE_INVALID` (the code the route already answers for an unusable choice).

### Definer change and exposure — `apps/api/src/services/pin-definer-change.service.ts`

- **`pipelineOf`** is used only for station pins. For source pins:
  - `withSources` is a no-op.
  - `assertWithinCaller` refuses `403 PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER` when the target group reads the source and the caller doesn't. The message names the source.
  - `sampler`/`countRows` count `SELECT count(*) FROM "source"` under each side's `SessionScope`.
- **Switching a source pin to each viewer** needs `write`, as today. No source recording is needed.

### Create route — `POST /api/portal-results/sources` (`apps/api/src/routes/portal-results.router.ts`)

1. `PinSourceBodySchema.safeParse`, else `invalidPayload(PORTAL_RESULT_INVALID_PAYLOAD, …)`.
2. `PermissionService.check(ctx, "resource.write", { type: "pin", createdBy: userId })`.
3. Load the source by id through its repository (`findById` skips deleted rows), then `ObjectAccessService.readableInOrg(set, organizationId, "curated_view" | "entity", row)`. A missing, deleted, unreadable or other-org source is 404: `CURATED_VIEW_NOT_FOUND` / `CONNECTOR_ENTITY_NOT_FOUND`.
4. Insert:
   - The source FK, with `stationId`, `portalId`, `messageId` and `blockIndex` null.
   - `type: "data-table"`.
   - `content: {}`.
   - `name: body.name ?? source.label`.
   - The definer is the caller (`user`).
5. Answer `201` with the same `PortalResultMutationPayload` as `POST /`.

**Supporting changes:**
- **OpenAPI:** an `@openapi` block that `$ref`s `PinSourceBody`, registered in `swagger.config.ts`.
- **Route map:** `route-authorization.map.ts` gets `"POST /api/portal-results/sources": { kind: "authorized", by: "owned create resource.write pin + read on the source via ObjectAccessService.readableInOrg (404) (#1389)", locks: { none: "pins; reads the source, writes no entity data" } }`.
- **Dissolve:** `DissolvePrecomputeService.enqueueForPin` is not called, since a source pin is never `geo`.

### List and detail — `include=source`

- `portal-results.repository.ts` batch-loads (`withSources`, one query per kind) `curated_views` and `connector_entities` **without** the soft-delete filter, to read `label` and `deleted`, when the list asks for `include=source`.
- The route sets `sourceName` to the source's label for every reader of the pin, with no read check on the source: a name carries no record data.
- `sourceDeleted` is `deleted IS NOT NULL`.
- The `GET /:id` detail route (and `PUT /:id/definer`, which answers the same shape) always carries the three fields: one row, one lookup.
- **Error code:** `ApiCode.PORTAL_RESULT_SOURCE_DELETED`, with a JSDoc and an entry in the recommendation map beside `PORTAL_RESULT_NOT_REEXECUTABLE` (`api-codes.constants.ts:1184`).

### Web — `apps/web`

- **SDK:** `portal-results.api.ts` adds `pinSource: () => useAuthMutation<PortalResultMutationPayload, PinSourceBody>({ url: "/api/portal-results/sources", onSuccess-invalidate portalResults.root })`. `chooseViewerSource` accepts `curatedViewId: string | null`.
- **View page:** `CuratedViewDetail.view.tsx` gets a **Pin** `GatedButton` in the header actions, beside Edit and Delete.
  - Gate: `useCreateGate("pin", "Needs pin create")`; the page is only reachable with read on the view.
  - Clicking it calls `sdk.portalResults.pinSource().mutate({ curatedViewId })`, then navigates to `/portal-results/$portalResultId`.
  - A failure shows an error toast.
- **Entity page:** a **Pin** item in `EntityDetailHeader`'s `secondaryActions`, through a new `pin` gate in `entityDetailActionGates` (`allowed`: pin create). It isn't blocked by a job lock, since it reads only.
- **Pin page:** `PinnedResultDetail.view.tsx` source line:
  - Station pins: unchanged ("Source: Portal deleted" / Open Portal).
  - Source pins:
    - Readable source: "Source: <name>", linking to `/curated-views/$id` or the entity page.
    - Deleted source: "Source: <view|entity> deleted".
    - Unreadable source: "Source: <name>" as plain text, with no link.
  - Open Portal is hidden.
- **Refusal notices:** `pin-data.util.ts` maps `PORTAL_RESULT_SOURCE_DELETED` to a `source-deleted` state. `REFUSAL_NOTICES` gets "This pin's source was deleted. The pin stays so you can rename or delete it."
- **Viewer mode on a source pin:**
  - `ViewerSourcePicker` lists "All of <entity label>" (when `entityReadable`) and then the qualifying views.
  - With no candidates it shows "You can't read any of <source name>." above the empty table.
- **Cards:** `PinnedResultCard` shows "from <sourceName>" for source pins (list fetched with `include=portal,source`), or "source deleted".

### Docs

- `glossary.util.ts`: extend the **Pinned Result** definition (`:397`). It can come from a portal result or directly from a saved view or entity, with no agent.
- `faq.util.ts`: a new entry, "How do I pin a saved view or an entity?", plus aliases in `help-search.util.ts` ("pin a view", "pin a table").
- `troubleshooting.util.ts`: "A pin says its source was deleted". Cause: the view or entity was deleted. Fix: re-create it and pin it again, or delete the pin.
- `release-notes/unreleased/1389-pin-view-or-entity.md`: `kind: feature`, "Pin a saved view or an entity's records straight from its page, without opening a portal."

## Migration

`0159_pin-sources` as above. It is ordered after `0158_period-sets`, with no seed and no backfill. CI runs every migration in one transaction, and this one adds no enum value, so the `ADD VALUE` hazard doesn't apply.

**Hard-delete order.** The new foreign keys have no `ON DELETE`, so anything that hard-deletes views or entities must delete pins first. `OrganizationDeleteService` and `ResetService` (and the integration teardown) used to delete `portal_results` after `curated_views`; they now delete it right after `pin_viewer_sources`. The shared `seedPopulatedOrg` fixture holds a view pin and an entity pin to prove it. No other path hard-deletes a view or an entity.

## Seed

None. No seeded rows change.

## TDD test plan

Run tests per package: `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`. Never call jest directly.

### core

- **`packages/core/src/__tests__/models/portal-result.model.test.ts`:**
  - Each single source parses.
  - None, or two, fails with "exactly one source".
  - `pinSourceOf` maps each kind.
- **`packages/core/src/__tests__/contracts/portal.contract.test.ts`** (or the existing contract test for `PinResultBodySchema`):
  - `PinSourceBodySchema` accepts each arm.
  - It rejects both ids, neither, and an unknown key.
  - `name` is optional and length-capped.
- **Strict-body sweep** (`strict-request-bodies.test.ts`) passes with the union. **≈ 10 cases.**

### api — unit

- **`__tests__/services/portal-sql.service*.test.ts`:** source scope resolution per table row.
  - View with no base; entity with no base; base = entity; base = view (intersection and both filters).
  - Unreadable source → `[]`; deleted source → `[]`; base on another entity → `[]`.
  - Filter column not in base → `[]`; structured and `filterSql` filter keys.
  - The memo key differs by scope and base. **≈ 13**
- **`__tests__/services/viewer-source.service.test.ts`:** source-pin candidates.
  - Entity readable or not; views qualify only with filter coverage plus a shared column.
  - Default base order; a stale choice falls back.
  - `choose(null)` refused without entity read; a non-qualifying view is refused. **≈ 9**
- **`__tests__/services/pin-definer.service.test.ts`:**
  - Viewer mode on a source pin returns `base` (or null) and never throws `ViewerNoSourceError`.
  - The key includes the base.
  - `SourceUnreadableError` is unavailable. **≈ 4**
- **`__tests__/services/portal-viz-refresh.service.test.ts`:**
  - The derived SQL and column order.
  - Source deleted → 422 `PORTAL_RESULT_SOURCE_DELETED`, but a lost definer wins.
  - Creator mode with an unreadable source → unavailable; viewer mode with no base → 200 empty.
  - A station pin is unchanged. **≈ 7**
- **`__tests__/services/pin-definer-change.service.test.ts`:**
  - A group target beyond the caller → 403 naming the entity.
  - Exposure counts for a source pin.
  - Switching to viewer mode doesn't record sources. **≈ 4**

### api — integration

- **`__tests__/__integration__/db/pin-definer-columns.integration.test.ts`** (or a new `pin-sources.integration.test.ts`):
  - The database refuses a row with no source.
  - It refuses a row with two sources.
  - It accepts each single source.
  - The migration leaves existing rows valid. **≈ 4**
- **`__tests__/__integration__/routes/portal-results.router.integration.test.ts`:** `POST /sources`.
  - 201 for a view and for an entity; the name defaults to the label.
  - A body with both ids → 400; an unknown key → 400.
  - No pin create → 403; unreadable source → 404; another org's id → 404; deleted source → 404.
  - `include=source` gives the name (including to a reader who can't read the source) and sets `sourceDeleted`. **≈ 11**
- **`__tests__/__integration__/routes/portal-viz-refresh.integration.test.ts`:** `GET /:id/data` on source pins.
  - **The Paid-invoices acceptance:** as each viewer, a West-only rep sees paid West invoices only.
  - A filter on a column the rep's view hides gives an empty result, not rows.
  - Creator mode shows the creator's rows to a reader without view read.
  - Group mode.
  - A deleted view → 422 `SOURCE_DELETED`.
  - A creator removed from the org → access lost.
  - A `filterSql` view in viewer mode is composed in the reader session.
  - Capped paging works on a large entity. **≈ 9**
- **Route-map and OpenAPI guards** pass with the new route (existing suites).

### web

- **`apps/web/src/__tests__/CuratedViewDetailView.test.tsx`:** Pin is shown and enabled with pin create, disabled with the hint without it, and calls `onPin`. **≈ 3**
- **`apps/web/src/__tests__/CuratedViewDetail.container.test.tsx`:** pinning posts `{ curatedViewId }` and navigates to the pin; an error toasts. **≈ 2**
- **`apps/web/src/__tests__/EntityDetailHeader.test.tsx`:** the Pin secondary action and its gate. **≈ 2**
- **`apps/web/src/__tests__/PinnedResultDetail.test.tsx`:**
  - Source line: readable (linked), unreadable (plain name), deleted.
  - The `source-deleted` notice.
  - The viewer picker's "All of <entity>" option and the no-access line.
  - Open Portal hidden for source pins.
  - axe. **≈ 7**
- **`apps/web/src/__tests__/PinnedResultCard*.test.tsx`:** "from <source>" and "source deleted". **≈ 2**
- **Docs:** `help-findability.test.ts` (the new FAQ phrasing) and `permission-copy.guard` pass.

**Totals ≈ 87 cases.**

## Acceptance criteria

- [ ] From the Paid invoices view page, a user with pin create clicks **Pin** and lands on the new pin, which shows the view's rows live. No portal is opened.
- [ ] The same works from an entity's page, showing all of its columns.
- [ ] The database refuses a `portal_results` row with no source or with two.
- [ ] Paid invoices pinned to run as each viewer shows a West-only rep paid West invoices, labelled with their base.
- [ ] A pinned view whose filter uses a column the reader's base hides shows that reader an empty pin naming the entity, never those rows.
- [ ] Deleting a pinned view or entity succeeds, and the pin then shows "source deleted" on its page and card.
- [ ] A pin whose creator leaves the org stops returning data, as before (#640).
- [ ] Creating a pin of a view or entity the caller can't read is a 404.
- [ ] Station pins behave exactly as before: their suites pass unchanged apart from the `SessionScope` call shape.
- [ ] The glossary, FAQ, troubleshooting entry and release note ship.

## Risks & rollback

- **The `SessionScope` refactor touches every SQL session caller,** including map tiles and `sql_query`. Detection: the existing station suites, which run unchanged against `{ kind: "station" }`. It fails closed, since an unknown scope resolves to no views.
- **Composition leaking a hidden column.** Guarded by the coverage rule plus an integration test that asserts an empty result. It fails closed: a base that doesn't qualify serves nothing.
- **Record values leaking through a name or label.** Names of views and entities are shown freely by design. Nothing else on these surfaces may carry record data (no sample values in labels or messages).
- **Rollback.** The migration is expand-only, so reverting the code leaves source pins in the table. The older API assumes `stationId` is a string, so reading those rows would fail. A code rollback therefore pairs with soft-deleting the source pins (`UPDATE portal_results SET deleted = … WHERE station_id IS NULL`). The PR records that step before merge.

## Files touched

- **New**
  - `apps/api/drizzle/0159_pin-sources.sql`, `meta/0159_snapshot.json`, plus `meta/_journal.json`
  - `release-notes/unreleased/1389-pin-view-or-entity.md`
- **core**
  - `models/portal-result.model.ts`
  - `contracts/portal.contract.ts`
  - `contracts/pinned-result.contract.ts`
  - The viewer-source contract (`ChooseViewerSourceBody`, candidates payload)
  - `content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts`, `help-search.util.ts`
- **api**
  - `db/schema/portal-results.table.ts`, `type-checks.ts`, `zod.ts`
  - `db/repositories/portal-results.repository.ts`
  - `routes/portal-results.router.ts`
  - `services/portal-sql.service.ts`
  - `services/portal-viz-refresh.service.ts`
  - `services/pin-definer.service.ts`
  - `services/pin-definer-change.service.ts`
  - `services/viewer-source.service.ts`
  - The callers of `resolveViewsForSession`/`resolveGrantedViewColumns` (`portal-map-tile.service.ts`, `dissolve-precompute.processor.ts`, the station-context builders)
  - `constants/api-codes.constants.ts`
  - `config/swagger.config.ts`
  - `__tests__/config/route-authorization.map.ts`
- **web**
  - `api/portal-results.api.ts`
  - `views/CuratedViewDetail.view.tsx`
  - `views/EntityDetail.view.tsx`
  - `components/EntityDetailHeader.component.tsx`
  - `utils/entity-actions.util.ts`
  - `views/PinnedResultDetail.view.tsx`
  - `components/PinnedResultCard.component.tsx`
  - The `ViewerSourcePicker` component
  - `utils/pin-data.util.ts`, `utils/pin-content.util.ts`
- **Tests:** the files named in the test plan.

## Next step

`docs/PIN_VIEW_OR_ENTITY.plan.md` slices this into about six TDD commits on this branch:

1. The migration, model and contracts.
2. The `SessionScope` refactor, with station behaviour unchanged.
3. Source resolution plus `executePin`, for creator and group modes.
4. Each-viewer composition and viewer sources.
5. The create route, `include=source` and source deleted.
6. The web entry points, pin-page states and docs.

The UI pieces are pure components, shown in Storybook for sign-off before they're wired.
