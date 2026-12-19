# Pin a view or entity without the agent — Discovery

**Issue:** [EnterpriseBT/portal-ai#1389](https://github.com/EnterpriseBT/portal-ai/issues/1389)

**Why this exists.** Today every pin is the residue of an agent turn. A `portal_results` row needs a station (`station_id` is `NOT NULL`), and its data is the SQL the agent wrote, stored in `content.pipeline` and replayed on every read. To keep a table of the Paid invoices view, someone has to open a portal, ask the agent to select from the view, and pin the result. That detour also attaches a station to a pin that has nothing to do with one. Exploring a dataset (decision 16 of the Phase 2 review) means pinning its rows and then summarizing them, and #1265's editable-pins epic gives a pin's **base** summaries, filters and charts. #1389 gives that base a second origin.

This is the pin kind whose base is one source's rows: a curated view or a connector entity. It is created from the source's page, stores no query, and resolves its one source for whoever it runs as.

## The current shape

### The pin row and its recipe

| Piece | Location | Note |
|---|---|---|
| Table | `apps/api/src/db/schema/portal-results.table.ts:33-72` | `station_id` is `NOT NULL` (:40-42). The #1248 run-as pair `definer_principal_type`/`_id` comes with `portal_results_definer_id_chk` (:60-63). There's no SQL column: the query lives in `content`. |
| Core model | `packages/core/src/models/portal-result.model.ts:37-56` | `stationId: z.string()` is required. Drizzle parity is held by `type-checks.ts`/`zod.ts`. |
| Recipe | `packages/core/src/contracts/d3-widget.contract.ts` (`VizPipelineSchema`) | Requires `sql`, `stationId` and `organizationId`. #1248 adds `sources[] {key, viewId, connectorEntityId}`. |
| Stored content | `packages/core/src/contracts/pinned-result.contract.ts` | Every data kind requires a `pipeline` ("a recipe, not a snapshot", #640). Types are `text`/`data-table`/`d3`/… |
| Create | `apps/api/src/routes/portal-results.router.ts:170-300` + `portal-result-pin.service.ts:89-162` | Checks `resource.write` on `{type:"pin"}`, cuts a portal message block down to a recipe, and writes `stationId: portal.stationId`. |
| Station delete | `apps/api/src/routes/station.router.ts:1183-1187` | Nulls `portal_id`. The pin outlives its portal but keeps its station. |

**Code that assumes a station:**
- Pin create, router :261 and :268.
- `?stationId=` list filter, router :502-513.
- `MaterializeScope.stationId`.
- The dissolve processor, `dissolve-precompute.processor.ts:165-173`.
- `pipelineOf(row).stationId` throughout `pin-definer-change.service.ts` (:229, :421, :487, :532).
- `pin-definer.service.ts:265`.
- Map tiles, `portal-map-tile.service.ts:927-1168`.
- `executePin`, which answers `422 NOT_REEXECUTABLE` without a parsed pipeline (`portal-viz-refresh.service.ts:196-203`).

### Execution

- **Data route.** `GET /api/portal-results/:id/data` (router :383-423) calls `PortalVizRefreshService.executePin`. That calls `PinDefinerService.resolveExecution` (`pin-definer.service.ts:122-167`), which returns a principal and an execution key:
  - **`user`** needs active membership, else `DefinerAccessLostError` (the #640 revocation path).
  - **`group`** needs the group to exist.
  - **`viewer`** runs as the requester, with `aliases` from `ViewerSourceService.aliasesFor`, and throws `ViewerNoSourceError` when a source has no stand-in. `unavailableError` (:173-200) words the refusals.
- **Session.** `resolveViewsForSession` (`portal-sql.service.ts:1335-1375`) builds temp views from `resolveGrantedViewColumns` (:676-770), which takes the station's attached views ∩ views the principal can read. An alias swaps in another readable view under the station's key and never adds one (:726-742). `renderViewFilterWhere` (:888-916) is the single filter renderer.
- **Viewer stand-ins.** `viewer-source.service.ts:107-200`. A reader's candidates are org views of the same entity that they can read and that project every column the SQL names. The choice is stored in `pin_viewer_sources`; otherwise the first by label is used. Each-viewer means "a view *you* can read on the same entity". **No path applies a view's filter for a reader who can't read that view.**
- **Reading one view outside a session.** `queryCuratedViewRecords` (`portal-sql.service.ts:848-866`, route `curated-view.router.ts:624`) checks `resource.read` on the view by **user id only**, so it can't serve a group principal. Entity records are read with Drizzle (`entity-record.router.ts:219+`); per #829, read on the entity reads every record.

### Sources and their deletes

- **View delete:** `CuratedViewDeleteService.deleteByIds` (`curated-view-delete.service.ts:44-116`) soft-deletes the view and its mappings, station links and tags. It has no pin check.
- **Entity delete:** `ConnectorEntityValidationService.validateDelete` (`connector-entity-validation.service.ts:37-68`) guards only `ENTITY_HAS_EXTERNAL_REFERENCES`. `executeDelete` then cascades into the entity's views and a records job. It has no pin check.
- **Reference registry precedent:** `period-set-reference.service.ts` (#1370) registers referrers and refuses `409 PERIOD_SET_IN_USE`. #1389 deliberately does **not** block deletes.

### Web

- **Pin page:** `PinnedResultDetail.view.tsx:162-272`. Its header carries Unpin, Rename, Data access, Share, Open Portal (only with `portalId`) and Delete. It already shows **"Source: Portal deleted"** when `portalId == null` (:248-252), which is the precedent for "source deleted". `ViewerSourcePicker` is at :475-480, and `PinnedResultContent.component.tsx:42-72` renders through `ContentBlockRenderer`.
- **Refusal states:** `utils/pin-data.util.ts` → `REFUSAL_NOTICES` (`utils/pin-content.util.ts:20-44`). SDK: `api/portal-results.api.ts:54-173`.
- **View page:** `CuratedViewDetail.view.tsx:142-176`. Its `PageHeader` primary action is Edit/Delete `GatedButton`s, and it has no `secondaryActions`.
- **Entity page:** `EntityDetailHeader.component.tsx:52-92`. `secondaryActions` holds "Create view", gated by `useCreateGate("curated_view", …)` (`EntityDetail.view.tsx:694`) via `entityDetailActionGates` (`utils/entity-actions.util.ts:56+`).
- **Lists:** `PinnedResultCard.component.tsx:76-78` ("from {portalName}"), `FavoritePins.component.tsx:86` and `SidebarFavorites.component.tsx:193`. Search and RBAC resolvers key pins by id, name and org only, so a null station doesn't touch them.

## The design space

### Decision 1 — What a source pin stores

- **A. A synthesized recipe.** Write `SELECT * FROM <key>` into a `VizPipeline`, make `stationId` optional, and run it through `executePin` unchanged.
- **B. Store only the source.** Content is `{ columns? }` and the base is derived at read time from the FK: one temp view for the source, `SELECT <its columns> FROM src`.
- **C. A hidden per-pin station.** Keep `station_id` required and give each source pin a private station.

| | A | B | C |
|---|---|---|---|
| Matches "stores no query" | No | Yes | No |
| Survives a view's columns changing | No (stale `SELECT *` column hint) | Yes | No |
| `stationId` assumptions to fix | All of them become optional | Branch at the pin's kind | None, but a phantom station per pin |
| #1265 base | The stored SQL | A derived SQL with the same shape | The stored SQL |

**Lean: B.** The source is the recipe. Deriving the base at read time keeps it current with the view's definition, and #1265's summaries compile over a base SQL either way, so they just get the derived one. The pin keeps `type: "data-table"`, and the kind is read from which FK is set.

### Decision 2 — Where resolution lives

- **A. Generalize `resolveGrantedViewColumns`** to take a *source set* (a station's attached views, or one view or entity) and keep one session builder.
- **B. A separate single-source reader**, extending `queryCuratedViewRecords` to principals.

| | A | B |
|---|---|---|
| One filter renderer and one org/soft-delete guard | Yes | Duplicated or refactored anyway |
| Group principal | Free (sessions already take `SessionPrincipal`) | Needs a principal-aware permission load |
| #1265 summaries run over it | Yes (they run in the session) | No, it would need a session too |

**Lean: A.** The issue names this seam, and summaries have to run in a session regardless. A source pin's session holds exactly one temp view under a fixed key (`source`). An entity source resolves as the entity's full column projection, gated by `resource.read` on the entity.

### Decision 3 — Each-viewer semantics for a view pin

- **A. Today's stand-in rule.** The reader picks a readable view on the same entity, and the pinned view's filter is dropped.
- **B. Compose.** The reader's own readable base on the entity is either the entity itself, if they can read it, or a readable view of it that they pick. The **pinned view's filter is ANDed on top**, the columns are the pinned view's ∩ the base's, and the pin is labelled with the base's name.
- **C. Require read on the pinned view**, falling back to empty.

| | A | B | C |
|---|---|---|---|
| West-only rep sees *paid* West invoices (acceptance) | No (all West invoices) | Yes | No (empty) |
| Reveals rows the reader can't read | No | No (the filter only narrows their own rows) | No |
| Reveals values of columns the reader can't see | No | **Yes, unless guarded** (see below) | No |

**The hidden-column leak.** Under plain B, take a pinned view "Flagged invoices" (`risk_flag = true`) and a reader whose base doesn't project `risk_flag`. Every row that appears in their copy of the pin has `risk_flag = true`, so they learn a column they can't read, row by row. Narrowing rows they own is not enough of a guarantee: the filter's columns must be theirs too.

**Lean: B, guarded.** The pinned view's filter composes over a reader's base **only when the base projects every column the filter names**. That is the column-coverage rule stand-in candidates already follow for a station pin's SQL (`viewer-source.service.ts:107-174`), extended to the filter.
- **Paid invoices:** `status` is projected by West invoices, so the rep sees paid West invoices.
- **Flagged invoices:** `risk_flag` isn't projected, so the base doesn't qualify.

**What each-viewer is for:** one pin that gives every reader the list relevant to them. A rep sees their region's paid invoices and a manager sees their team's, with nobody maintaining a view per person. The pin contributes the condition, and each reader's own access decides which rows it applies to.

Each-viewer mode shares a **condition**, never data: every row and column still comes from the reader's own access. Sharing data the reader can't read is the creator or group mode, which already needs `publish` (#1248). What a reader can still infer is the filter's effect on columns they can read, which is accepted.

**How it is built:** a `filterSql` view's filter renders only inside the reader session (`portal-sql.service.ts:888-916`), so composition happens there and not in Drizzle. Coverage reads the filter's columns with `collectViewFilterFields` (`packages/core/src/contracts/filter.contract.ts:183`), which returns a structured filter's fields or a SQL filter's referenced keys. It is the same function that refuses deleting a mapping a view's filter uses (`curated-view-dependency.service.ts:120`, #644), so both filter kinds are covered by one rule.

**When the reader has no qualifying base:** either they can read no base, or none of their bases covers the filter's columns. The pin renders **empty with the source named** (the PRD answer: left out, never refused). It does not throw `ViewerNoSourceError`.

### Decision 4 — Create surface

- **A. A discriminated body on `POST /api/portal-results`.**
- **B. A sibling route, `POST /api/portal-results/sources`**, with a strict body `{ curatedViewId } | { connectorEntityId }` plus `name`.

**Lean: B.** The existing body is shaped around a portal message, and a strict union across two unrelated shapes produces worse 400s. The route checks the pin create rule plus `resource.read` on the source, loaded org-scoped through `ObjectAccessService` (unreadable means 404). It is `locks: none` (a read-only source reference), and the definer defaults to `user` = caller, as today.

### Decision 5 — Source deleted

- **A. FKs with no cascade.** Resolution sees `deleted IS NOT NULL` on the source and answers a typed `422 PORTAL_RESULT_SOURCE_DELETED`, mapped to a "Source deleted" notice and header line.
- **B. Null the FK on delete**, as station delete nulls `portal_id`.

**Lean: A.** Deletes are soft, so the FK stays valid, and nulling it would break the `num_nonnulls = 1` check. The delete paths stay untouched (the issue rules out blocking). An entity delete cascades into its views, so a view pin goes to source-deleted through the same check. A source restore has no path today. The check is separate from #640 revocation: a lost definer still answers `DefinerAccessLostError` first.

## Tradeoff comparison

| | D1 B (source is the recipe) | D2 A (one session builder) | D3 B (compose filter) | D4 B (sibling route) | D5 A (soft-delete check) |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New contract | Content + model nullable `stationId` | Source set input | Stand-in candidates incl. the entity | Request body + OpenAPI | Error code + notice |

## Recommendation

1. **Migration `0159`.** Add nullable `curated_view_id` and `connector_entity_id` FKs on `portal_results`, drop `NOT NULL` on `station_id`, and add `portal_results_one_source_chk CHECK (num_nonnulls(station_id, curated_view_id, connector_entity_id) = 1)`. The precedent is `favorites_one_target`. Commit the journal and snapshot with it. Core's model makes `stationId` nullable and adds the two ids, with a matching refine.
2. A source pin is `type: "data-table"` with content `{ columns?: string[] }` and no `pipeline`. Its base is derived at read time as `SELECT <projection> FROM source`.
3. `resolveGrantedViewColumns`/`resolveViewsForSession` take a source set: a station's views or one source. `executePin` branches on the pin's kind, and the execution key includes the source id.
4. In each-viewer mode, a view pin composes the pinned view's filter over the reader's own readable base (the entity, or a view of it they pick) and names that base. A base qualifies only if it projects every column **the filter** names and shares at least one column with the pinned view. The pin shows the columns the two have in common. With no qualifying base, the pin returns empty rows with the source named.
5. Add `POST /api/portal-results/sources`. It needs the pin create rule plus `resource.read` on the source, is classified in `route-authorization.map.ts`, and has an `@openapi` block and a registered body component.
6. Source deleted is a typed `422 PORTAL_RESULT_SOURCE_DELETED`, shown as a notice plus a "Source: <view|entity> deleted" header line. View and entity deletes are unchanged.
7. Every `stationId` consumer (definer change, map tiles, dissolve, the list filter, the pin page's Open Portal) branches on kind. Definer change for a source pin is bounded by the caller's read on the source, not their station views.
8. Add a Pin `GatedButton` to `CuratedViewDetail` (header actions) and the entity page's `secondaryActions`, gated by `useCreateGate("pin", …)` plus source read. It opens the new pin's page.
9. Docs: a glossary entry (pin of a view or entity), an FAQ entry (pinning a view), troubleshooting (source deleted), and a `kind: feature` release note.

## Open questions

1. **Does a source pin keep using `pin_viewer_sources` for the reader's base choice?** It is keyed by pin and source key, and a source pin has one key. **Lean: yes**, keyed by `source`, with the entity itself offered as a candidate when it's readable.
2. **Map-shaped sources** (an entity with geometry): render a table only, or offer a map? **Lean: table only.** Maps come as #1265/#1264 summaries; tiles and dissolve refuse a source pin.
3. **Entity pin columns:** all of the entity's mapped columns, or a stored subset? **Lean: all, live.** A subset is a view, and the user can pin the view.
4. **Should "from {portalName}" on cards become "from {view|entity name}"?** **Lean: yes**, with an `include=source` join on the list (never a frontloaded list), and "Source deleted" when the source has gone.
5. **Row cap.** Is the base paged like a capped result (#1267)? **Lean: yes**, the same capped-result paging the data route already serves.

## Enterprise-scale considerations

- **Concurrency & correctness:** pin create reads the source, then inserts. A delete racing the insert leaves a pin of a deleted source, which is exactly the state D5 renders. **Lean: no lock needed**; the outcome is well defined.
- **Accuracy & auditability:** the pin's FK records exactly what was pinned, and `createdBy` plus the definer columns record who and as whom. **Lean: no new audit surface.**
- **Failure modes:** resolution fails closed. An unreadable source, a lost definer or a deleted source each refuse with a typed code. Only viewer mode with no readable base yields an empty result, by design. **Lean: as stated.**
- **Scale & unbounded growth:** the base is one source's rows, so it is no larger than the view's own records page. It reuses capped-result paging (Q5) and the per-request cancellation policy of the existing data route. **Lean: no new limits** (per-tier pin limits are out of scope).
- **Multi-tenancy:** the source is loaded org-scoped before any verb check, and the temp view carries the org guard (`resolveGrantedViewColumns`). **Lean: a cross-org source id 404s**, covered by an integration test.
- **Contract stability:** the source set is the seam that #1265 (summaries over the base) and #1372 (metrics over a view) plug into without re-plumbing. **Lean: shape it as a discriminated `PinSource` in core.**
- **Data lifecycle:** soft-deleted sources leave pins in a terminal source-deleted state. They purge with the pin, and no retention change is needed. **Lean: N/A beyond D5.**

## What this doesn't decide

- Summaries and filters on a source pin: #1265.
- Board tiles' removed state: #1386.
- Metric values and the "a view a metric uses can't be deleted" rule: #1372.
- An agent tool to pin a view or entity: UI-only (PRD).
- Joins in a source pin: station pins remain the only joining kind.
- Per-tier limits on pin counts.

## Next step

`docs/PIN_VIEW_OR_ENTITY.spec.md` fixes the contracts: the migration, the core model and `PinSource`, the create route and its body, the error code, and the each-viewer composition rule. `docs/PIN_VIEW_OR_ENTITY.plan.md` slices the work TDD-first:

1. The migration and model, with the database refusal tests.
2. Source-set resolution and `executePin` for creator, group and viewer modes.
3. The create route, with RBAC and cross-org tests.
4. Source-deleted handling, plus the `stationId` consumers' branches.
5. The web Pin buttons and pin-page states, signed off in Storybook first.
6. Docs and the release note.
