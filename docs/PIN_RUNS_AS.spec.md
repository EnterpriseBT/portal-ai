# Whose access a pin runs with — Spec

**Issue:** [EnterpriseBT/portal-ai#1248](https://github.com/EnterpriseBT/portal-ai/issues/1248) · **Discovery:** `docs/PIN_RUNS_AS.discovery.md`

This spec covers the permission engine's group principal, the `publish` verb, the pin's run-as setting (a person, a group or each viewer), and how each mode runs, caches and is shown.

## Key decisions (confirmed in discovery)

1. **Principal-typed context (D1).** `PermissionSetContext.userId` is `string | null`, with a `principal` discriminant (amended in slice 1: the request `PermissionContext` is unchanged). For a group set, caller conditions (`created_by_caller`, the caller half of `created_by_caller_or_system`) never match and emit SQL `false`.
2. **A group's own access only (D2).** The org's member role isn't added.
3. **Publish as a group (D3)** requires all four:
   - `publish pin:<id>`;
   - active membership of the group;
   - `read group:<id>`;
   - the publisher can read every view the group-run pin reads (`PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER`).
4. **Viewer mode by aliasing (D4).** The pin records its `sources`. Each viewer's chosen readable view of each source entity is aliased to the original key in their session, and the SQL is never rewritten. A viewer's choice lives in `pin_viewer_sources`.
5. **A deleted group stays bound and is checked live (D5)**, answering `PORTAL_RESULT_DEFINER_GROUP_DELETED`.
6. **What each change needs (D6).** Setting a person or a group needs `publish`; setting each viewer needs `write`. MemberAccess gains `allow publish pin created_by_caller`.
7. **Ordering and gaps (Q1–Q6):**
   - No base-edit rule here; it's recorded on #1265.
   - No new entitlement.
   - Viewer candidates aren't limited to the pin's station.
   - No agent tool.
   - Exposure counts are bounded by the statement timeout.
   - `role` is dropped from the definer types.
8. **Fail closed.** Every unresolvable definer gives the 422 unavailable state, never someone else's data. Every definer change is audited and runs under `GrantService.lockPrincipal(…, "shared")` on a group target.

## Scope

### In scope

The engine's principal sets; principal-aware session resolution; the `publish` vocabulary, seed and backfill; definer types and the nullable id; the definer change API with preview; live checks per mode; viewer sources and choices; principal-aware handle, tile and dissolve keys; the exposure endpoint; the web access control, labels and share copy; docs and the release note.

### Out of scope

Base-edit rules (#1265); running workflows or recomputes as a group; pin sources and viewer-relative views (#1389, #1388); boards (#1386, #1387); an agent publish tool; a new tier entitlement.

## Surface

### Engine — `apps/api/src/services/permission.service.ts`, `permission-set.ts`

> **Amended in slice 1.** The request's `PermissionContext` keeps `userId: string`. The nullable id lives on a separate `PermissionSetContext` that only `PermissionSet` accepts, because it's the only reader of caller conditions (three sites). That keeps the type checker's null handling where caller conditions are evaluated, without touching the 122 request-context readers that always have a signed-in user.

```ts
export type PermissionPrincipal =
  | { type: "user"; id: string }
  | { type: "group"; id: string };

export interface PermissionSetContext {
  userId: string | null;           // null: no caller (a group)
  organizationId: string;
  roles: OrgRole[];
  principal?: PermissionPrincipal;
}

static async loadSetForPrincipal(
  principal: PermissionPrincipal,
  organizationId: string,
  client?: DbClient
): Promise<PermissionSet>
```

- **`loadSetForPrincipal`.** A `user` principal resolves roles through `findEffectiveRoleNames`, then calls `loadSet`. A `group` principal loads attachments and grants for `[{group, id}]` only (org-filtered), and builds `new PermissionSet({ userId: null, organizationId, roles: [], principal }, …)`. A missing, deleted or foreign-org group throws `GroupNotFoundForPrincipalError`.
- **`PermissionSet`** takes a `PermissionSetContext`:
  - `matches` treats `ownedByCaller` as false when `userId` is null;
  - `visibilityPredicate` emits no caller branch;
  - `assertStatementsWithinBoundary` throws `500` with no caller.
- **`PermissionAction`** gains `"resource.publish"` (slice 2).

### RBAC vocabulary — `packages/core/src/models/permission.model.ts`

- `PERMISSION_VERBS` adds `"publish"` after `"share"`.
- `PUBLISHABLE_RESOURCE_TYPES = ["pin"] as const satisfies readonly PermissionResourceType[]` sits beside `SHAREABLE_RESOURCE_TYPES`.
- `objectCapability(t)` appends `publish` when `t` is publishable. `RESOURCE_CAPABILITIES["*"].verbs` adds `publish`.
- `isVerbValidForResource("publish", t)` is true only for `pin` and `*`.
- **Capabilities.** `ObjectCapabilities` for a pin gains `publish: boolean`, through a new `PublishableObjectCapabilities` contract extending `ShareableObjectCapabilities`. `ObjectCapabilitiesService` computes it with `set.can("resource.publish", obj)`.
- **Refusal copy.** `permission-refusal.ts` gets a `resource.publish` phrase: "You don't have permission to change whose access this pinned result runs with."

### Pin model and table

**Core** (`packages/core/src/models/portal-result.model.ts`):

- `PIN_DEFINER_PRINCIPAL_TYPES = ["user", "group", "viewer"] as const`.
- `definerPrincipalId: z.string().nullable()`, refined so it's `null` exactly when the type is `viewer`.

**Table** (`portal-results.table.ts`): `definer_principal_id` becomes nullable, with a CHECK `portal_results_definer_id_chk`: `(definer_principal_type = 'viewer') = (definer_principal_id IS NULL)`. The drizzle-zod schema and type-checks change with it.

**Pipeline** (`packages/core/src/contracts/d3-widget.contract.ts`): `VizPipelineSchema` gains

```ts
sources: z.array(z.object({
  key: z.string().min(1),            // the view key the SQL names
  viewId: z.string().min(1),         // the definer's view at record time
  connectorEntityId: z.string().min(1),
})).optional(),
```

- `PortalResultPinService.materialize` writes `sources` from the session it planned with.
- A pin without `sources` gets them recorded when it switches to viewer mode, from the current definer's session. If they can't be recorded, the switch fails with `422 PORTAL_RESULT_SOURCES_UNRESOLVED`.

**New table `pin_viewer_sources`** (`apps/api/src/db/schema/pin-viewer-sources.table.ts`) and model `pin-viewer-source.model.ts`:

| column | type | note |
|---|---|---|
| `baseColumns` | | id, created, created_by, … |
| `organization_id` | text NOT NULL | |
| `portal_result_id` | text NOT NULL → `portal_results.id` | |
| `user_id` | text NOT NULL | the viewer |
| `view_key` | text NOT NULL | a `sources[].key` |
| `curated_view_id` | text NOT NULL → `curated_views.id` | the viewer's choice |

The unique index is `(portal_result_id, user_id, view_key) WHERE deleted IS NULL`. Repository: `PinViewerSourcesRepository` with `findForViewer(pinId, userId)` and `upsertChoice(...)`. The rows are soft-deleted with the pin.

### Session resolution — `apps/api/src/services/portal-sql.service.ts`

```ts
export type SessionPrincipal =
  | { type: "user"; userId: string }
  | { type: "group"; groupId: string };

export interface SessionOptions {
  /** viewer mode: alias a readable view to a recorded key */
  aliases?: Array<{ key: string; curatedViewId: string }>;
}

resolveGrantedViewColumns(stationId, organizationId, principal: SessionPrincipal, client?, opts?: SessionOptions)
resolveViewsForSession(stationId, organizationId, principal: SessionPrincipal, client?, opts?: SessionOptions)
sessionViewsKey(stationId, organizationId, principal, opts?) // `views:${stationId}:${principalKey}:${orgId}${aliasHash}`
principalKey(p): string // "user:<id>" | "group:<id>"
```

- The same principal and options thread through `explainSqlQuery` / `runPipeline` (today's `userId` argument becomes `principal`; a user caller passes `{type: "user", userId}`).
- **Aliases replace, never add.** An aliased view is built under the alias key only if the principal can read it. Station attachment isn't required for an aliased view (Q3), but the original station view with that key is dropped.
- **Projection check.** If the aliased view's projection lacks a column the SQL reads, planning fails with the existing `STALE_REFERENCE`.

> **Amended in slice 3.**
> - `runSqlQuery` / `explainSqlQuery` keep `userId` (the caller, for logs and cost) and gain optional `principal` and `session`; the principal defaults to `{type: "user", userId}`.
> - `sessionExecutionKey(principal, opts)` (`principalKey` plus an order-free alias hash) is the one execution key. The memo key is `views:${stationId}:${orgId}:${executionKey}`.
> - A query handle stores `_principal`, `_aliases` and `_executionKey` beside `_userId`, and every re-run of its SQL (cursor pages, keyset stream, aggregate, derived views) passes them on. Storing the key alone would re-run a group's or viewer's handle with the caller's access.

### Definer service — `apps/api/src/services/pin-definer.service.ts`

```ts
static async resolveExecution(
  row: DefinerRow,
  requester: { userId: string }
): Promise<{
  principal: SessionPrincipal;
  aliases?: SessionOptions["aliases"];
  /** cache/handle identity */
  key: string;
}>
```

What it does per definer type:

- **`user`:** today's membership check, giving `{type: "user"}` and key `user:<id>`.
- **`group`:** the group must exist, be live and be in the row's org; otherwise `DefinerGroupDeletedError`. Gives `{type: "group"}` and key `group:<id>`.
- **`viewer`:** loads the requester's `pin_viewer_sources`. For each source with no choice, it takes the first candidate by label (`ViewerSourceService.candidates`). If a source has no candidate it throws `ViewerNoSourceError`; otherwise it gives `{type: "user", userId: requester}` with aliases and key `viewer:<userId>:<sha256(sorted aliases)>`.

Other changes in the service:

- **`unavailableError`** adds two cases. `DefinerGroupDeletedError` gives `422 PORTAL_RESULT_DEFINER_GROUP_DELETED` to callers with `publish`, otherwise the neutral `PORTAL_RESULT_DATA_UNAVAILABLE`. `ViewerNoSourceError` always gives `PORTAL_RESULT_DATA_UNAVAILABLE`, worded "You can't read any source of this pin's data."
- **`authorizeHandleRead`** compares `handle.executionKey` (new, replacing the `userId` check) with `resolveExecution(row, ctx).key`.
- **`assertDefinerActive`** is removed; every caller moves to `resolveExecution`.
- **`describe`** returns `{ mode: "user" | "group" | "viewer", definer?: {id, displayName}, viewerIsDefiner }`, where `displayName` is the group's name for `group`.

### `ViewerSourceService` (new, `apps/api/src/services/viewer-source.service.ts`)

```ts
static candidates(pin: DefinerRow, userId: string): Promise<Array<{
  key: string;
  connectorEntityId: string;
  views: Array<{ id: string; label: string }>; // readable, projecting every column the SQL uses
}>>
static choose(pin: DefinerRow, userId: string, key: string, curatedViewId: string): Promise<void>
```

`choose` refuses a view that isn't in `candidates` with `422 PORTAL_RESULT_SOURCE_INVALID`.

> **Amended in slice 6.**
> - **Projection coverage** is measured against the identifiers the query names: a candidate must project every column of the source's entity that appears as an identifier in the SQL (comments and string literals removed; `sqlIdentifierTokens`). That over-approximates the columns a query reads, so it never offers a view the query can't run against; planning still refuses anything it misses with `STALE_REFERENCE`.
> - **The viewer key** is `sessionExecutionKey(principal, {aliases})`, i.e. `user:<reader>:a<hash>` (the slice 3 key), not a separate `viewer:` prefix. A viewer pin whose query names no views keys as `user:<reader>`, which is the same execution.
> - **Recording at pin time** is best effort and stores only a non-empty list; a pin without sources records them when it switches.
> - **`GET /:id/viewer-sources`** answers `{ sources: [{ key, connectorEntityId, views: [{id, label}], chosenViewId, effectiveViewId }] }`, and the PUT answers the same; its body error is `PORTAL_RESULT_VIEWER_SOURCE_INVALID_PAYLOAD`.

### Routes — `apps/api/src/routes/portal-results.router.ts`

Every route below is classified in `route-authorization.map.ts`, carries an `@openapi` block, and uses component schemas registered in `swagger.config.ts`.

**Set the definer: `PUT /api/portal-results/:id/definer`.** The body is `PinDefinerChangeBodySchema` (strict): `{type: "user"} | {type: "group", groupId} | {type: "viewer"}`.

1. Load the pin with `ObjectAccessService.loadForVerb` (verb `publish`, or `write` for `viewer`).
2. For `group`:
   - membership via `userGroups.findGroupIdsByUser`; refused with `403 PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER`;
   - `can("resource.read", group)`, else `404 GROUP_NOT_FOUND`;
   - the boundary: every key in the group session must also be in the caller's session, else `403 PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER` with `details.views` (labels).
3. For `viewer`, record `sources` if they're missing.
4. One transaction does the update and the audit `pin.definer.change` (`from`, `to`). A `group` target first takes `GrantService.lockPrincipal(tx, org, "group", id, "shared")`.
5. The response is `{ portalResult, definer }`.
6. The route map entry is `locks: none` (the reason: a pin is not job-locked data).

**Preview: `POST /api/portal-results/:id/definer/preview`.** Same body and checks, with no write. It runs the pipeline as the current execution and as the proposed one (for `viewer`, as the caller's own viewer execution). It returns `{ before, after }`, each the data route's payload.

> **Amended in slice 5.**
> - **Preview sides** are `{kind: "rows", rows, truncated}` (a sample of 25), `{kind: "map"}` for a map (its query is planned, not run), or `{kind: "unavailable", code}`, not the data route's payload. The data route's handle belongs to the pin and is checked against its *current* execution, so a handle produced for the proposed side couldn't be paged; a capped sample needs no handle.
> - **The audit** is written after the change commits, fail-open, like every other `AuditService.record` caller, not in the update's transaction.
> - **The boundary check** can only refuse through a deny on the publisher: a member inherits their groups' grants, so a group never reads more than its members by allow alone. It is the publisher-deny-bypass guard the risks name.

**Viewer sources:**

- `GET /api/portal-results/:id/viewer-sources` returns `candidates` plus the requester's choices. It needs `read`, and only applies in viewer mode (else `409 PORTAL_RESULT_NOT_VIEWER_MODE`).
- `PUT /api/portal-results/:id/viewer-sources/:key` with body `{curatedViewId}` calls `choose`. It needs `read` and is the requester's own row.

**Exposure: `GET /api/portal-results/:id/exposure`.** It needs `share`, and for a person or group definer returns `{ mode, sources: [{key, label, rowCount | null, columnCount}] }` from a `COUNT(*)` per session view as the execution. Each count is bounded by the query statement timeout; on timeout `rowCount` is `null`. In viewer mode it returns `{ mode: "viewer", sources: [] }`.

**Changed routes.** `GET /:id` and the list carry the new `describe` shape. `GET /:id/data`, map tiles and dissolve run through `resolveExecution`.

### Caches

- **Handles.** The query handle meta stores `executionKey`.
- **Tiles.** `executeAs` becomes the resolved execution. `scopeHash` comes from that session, so viewer and group scopes separate on their own.
- **Dissolve.** Precompute is enqueued per execution key on first serve. There's no fan-out at switch time, and unserved scopes are reaped as today.
- **Web.** `queryKeys.portalResults.data(id, executionKey?)`. The GET payload carries `executionKey` for the requester, so two viewers' caches can never collide.

### Error codes — `apps/api/src/constants/api-codes.constants.ts`

| Code | Meaning |
|---|---|
| `PORTAL_RESULT_DEFINER_GROUP_DELETED` | 422; the group a pin runs as is gone (sent to callers with publish) |
| `PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER` | 403; publishing as a group you're not in |
| `PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER` | 403; the group reads a view you can't |
| `PORTAL_RESULT_SOURCES_UNRESOLVED` | 422; can't record a pin's sources for viewer mode |
| `PORTAL_RESULT_SOURCE_INVALID` | 422; a viewer source choice that isn't a candidate |
| `PORTAL_RESULT_NOT_VIEWER_MODE` | 409 |
| `PORTAL_RESULT_DEFINER_INVALID_PAYLOAD` | 400 (`invalidPayload`) |

`PORTAL_RESULT_DEFINER_UNSUPPORTED` is removed (no compat alias).

### Web — `apps/web`

- **SDK** (`api/portal-results.api.ts`): `setDefiner(id)`, `previewDefiner(id)`, `viewerSources(id)`, `chooseViewerSource(id, key)`, `exposure(id)`. Every mutation invalidates `portalResults.root` and declares `onPermissionDenied`.
- **`PinAccessSetting.component.tsx`** (`PinAccessSettingUI` plus a container) goes on `PinnedResultDetail`. It's a radio group, "Whose access does this pin run with?", offering Mine / A group / Each viewer. The group choice uses an async searchable group picker (no frontloaded list) and opens the preview dialog. Its gates are `publish` for person and group, and `write` for viewer.
- **`PinDefinerPreviewDialog.component.tsx`:** before and after, side by side, with Confirm.
> **Amended at the slice 8a review.** The setting and the preview are one dialog, `PinAccessDialog.component.tsx`, opened from a "Data access" page action shown only to a caller who can change it (`publish` or `write`); `PinAccessSetting` and `PinDefinerPreviewDialog` are gone. Step one is a radio row (wrapping on narrow screens) of icon-and-label choices, Mine / A group / Each viewer, with only the selected choice's explanation shown (each one stays its radio's description). How the pin runs now sits inline after the question, as a small outlined chip carrying the matching choice's icon and "Current: **<access>**" (the access in bold; warning-coloured for a deleted group), and describes the radio group. Review moves the same dialog to the before-and-after comparison, with Back and Confirm: a "Current: <access>" chip, an arrow, and the new access's chip; a line saying whose data readers will see (for each viewer, "Each reader will see only the data they can read. Below is what you would see."); then **one** table (`PinDefinerPreviewDiff`) of both samples, each row matched by its values (`diffPreviewSamples`) and tinted through core `DataTable`'s new `rowTone` (theme-coloured `data-tone`): green, blue and red. A leading "Visibility" column names each row in short words ("<New> only", "Both", "Not visible to <new>"; <new> is the group, or "you" for the caller's own access and for each viewer), and the legend says it in full ("Visible to <new> only", "Visible to both", "Not visible to <new>"), and a legend of coloured dots gives the counts. Confirm is held when a person or group change would show no data; a change to each viewer stays confirmable when only the caller reads nothing. Readers who can't change it see how the pin runs from its labels alone.

- **`ViewerSourcePicker.component.tsx`:** shown in viewer mode when a source has more than one candidate, naming each source ("West invoices"). *Amended at the slice 8a review:* "Your data comes from", one note that only views with every column the pin uses are offered, then one aligned row per source, its entity's name then its view: a 320px select among several views (named by the entity's name), the one view as a chip, or a warning chip "No view you can read". Views carry the app's views icon (Layers). `PinViewerSourceState` gains `entityLabel` (the source entity's label) for it.
- **Labels**, in `PinnedResultCard` and `PinnedResultDetail`: "Data as <name> sees it", "Published as <group>", or "Your data" (viewer mode, naming the chosen sources). *Amended at the slice 8a review:* the access chip (`PinAccessChip`, the Data access dialog's icon and words, `pinAccessLabel`): "<name>'s", "<group> (group)", "Each viewer", or a warning "A deleted group (no data)"; none on text pins. A card leaves off the caller's own access; the pin's page always has a "Data access" row, reading "Yours" for it (amended after slice 9, so every pin's page says whose access it runs with). The pin's `definer` gains `deleted: true` (with an empty `displayName`) when its group was deleted, set by `PinDefinerService.describeMany`.
- **Deleted group:** "This pin ran as a group that was deleted" with a Choose action when the user can publish; the neutral copy otherwise.
- **`ShareDialog`** for a pin shows a line from `exposure` ("Shares about 21,960 Invoices rows and 12 columns as Finance analysts sees them"), or the viewer-mode line.

### Docs

- **Glossary:** "Published pin", "Run as each viewer".
- **FAQ:** "Whose data does a shared pin show?"
- **Troubleshooting:** a refused publish naming `publish` and group membership; a deleted group; "You can't read any source of this pin's data".
- **Release note:** `kind: feature`.
- **`DEPLOYMENT_SECURITY_REVIEW.md`:** no egress change, so no entry.

## Migration

- **`npm run db:generate -- --name pin-definer-group-viewer`:**
  - `definer_principal_id` DROP NOT NULL;
  - add `portal_results_definer_id_chk`;
  - create `pin_viewer_sources` and its index.

  The commit includes the `.sql`, `meta/_journal.json` and the snapshot.
- **`…_backfill-member-publish-pin.sql`:** inserts `allow publish pin created_by_caller` into every org's MemberAccess, with the deterministic `sysstmt:` id, `portalai_system_id()`, `ON CONFLICT DO NOTHING` and a `-- backfill:member-publish-pin` marker (template: `0106`).
- **No data migration** for definer rows: every existing row is `user`. Plan slice 3 starts with a count check that no row is `role`.

## Seed

`SEED_SYSTEM_POLICIES.MemberAccess` (`seed.service.ts:800-813`) gains `allow publish pin created_by_caller` with the matching deterministic id.

## TDD test plan

Run from each package: `npm run test:unit -- --testPathPattern <file>`, and from `apps/api` `npm run test:integration -- --testPathPattern <file>`.

### packages/core
- `__tests__/models/permission.model.test.ts`: `publish` is valid on `pin` and `*` only; `verbsForResource("pin")` includes it; `validateStatement` refuses `publish station`. (4)
- `__tests__/models/portal-result.model.test.ts`: the definer id is null exactly for viewer; `role` is refused. (3)
- `__tests__/contracts/d3-widget.contract.test.ts`: `sources` is optional and validated. (2)
- `__tests__/contracts/portal.contract.test.ts`: the definer change body is strict, a union, and carries a `groupId` for group. (4)

### apps/api — unit
- `permission-set.test.ts`, null user:
  - `created_by_caller` and the caller half of `created_by_caller_or_system` never match;
  - `created_by_system` matches;
  - `visibilityPredicate` emits no caller branch;
  - deny over allow is unchanged. (6)
- `permission.service.test.ts`, `loadSetForPrincipal`:
  - a group loads only its own attachments and grants;
  - a deleted or foreign-org group throws;
  - a user principal equals `loadSet`. (5)
- `pin-definer.service.test.ts`, `resolveExecution` for each type:
  - a deleted group;
  - a viewer with no source;
  - the default choice;
  - key stability and uniqueness;
  - `unavailableError` mapping per capability. (10)
- `viewer-source.service.test.ts`:
  - candidates filter by read and by projection coverage;
  - `choose` refuses a non-candidate. (5)
- `permission-refusal.test.ts`: the publish phrase. (1)

### apps/api — integration
- `portal-results-definer.integration.test.ts`:
  - publish as a group (success) and each refusal: no `publish`, non-member, an unreadable group, exceeds caller;
  - unpublish;
  - viewer needs `write` only;
  - an audit row per change;
  - publishing and a group delete serialize. (12)
- `portal-results-group-execution.integration.test.ts`:
  - the data equals the group's readable views, whoever views it;
  - adding or removing members doesn't change it;
  - a group policy change does;
  - a `created_by_caller` group statement grants nothing;
  - after the group is deleted: 422 per capability, then republish works. (8)
- `portal-results-viewer-mode.integration.test.ts`:
  - the West rep sees West, labelled; the admin sees everything;
  - a non-reader gets the neutral state;
  - choosing among several views;
  - handles aren't shared across viewers;
  - tile ETag/scopeHash differs per viewer;
  - a pin without sources records them on switch. (9)
- `portal-results-exposure.integration.test.ts`: counts as the definer; `null` on timeout; viewer mode; needs `share`. (4)
- `seed-backfill-coverage.test.ts`, the existing guard: the new MemberAccess entry is covered by its marker (0 new cases; it must stay green).
- `create-capability.agreement` / `object-capabilities` agreement: `publish` on pins matches the route. (2)

### apps/web
- `PinAccessSetting.test.tsx`: renders each mode; gates (`publish` hides person and group, `write` for viewer); the group picker is async; axe. (7)
- `PinDefinerPreviewDialog.test.tsx`: the dialog checklist (Enter, pending, FormAlert, axe, Cancel). (9)
- `ViewerSourcePicker.test.tsx`: lists candidates, chooses, axe. (3)
- `PinnedResultCard.test.tsx` / `PinnedResultDetail` tests: the three labels and the deleted-group state. (5)
- `ShareDialog.test.tsx`: exposure line, viewer line, null count shown as "about". (3)
- Guards (`action-gate`, `permission-copy`, `mutation-invalidate`, `permission-denied-invalidation`) stay green.

**Totals ≈ 112 cases.**

## Acceptance criteria

- [ ] A pin published as a group shows exactly the data from the station views that group can read, whoever views it.
- [ ] Publishing is refused without `publish pin:<id>` (`403 PERMISSION_DENIED`), without membership (`403 PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER`), or when the group reads a view the publisher can't (`403 PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER`), each naming what's missing.
- [ ] Adding or removing group members doesn't change a published pin; changing the group's policies or grants does, on the next view.
- [ ] A `created_by_caller` statement in the group's policies grants the pin nothing.
- [ ] A deleted group leaves its pins answering `PORTAL_RESULT_DEFINER_GROUP_DELETED` to those who can publish, neutral to others, and republishing works.
- [ ] The policy editor offers `publish` on pins only; `isVerbValidForResource` refuses it elsewhere.
- [ ] In viewer mode a rep with only West invoices sees West, labelled; the admin sees every region; a member with no source sees the neutral unavailable state.
- [ ] Two viewers never receive each other's results, handles or tiles.
- [ ] Viewer mode needs `write`; a person or group definer needs `publish` (+ membership for a group).
- [ ] Sharing a person- or group-run pin shows what the share exposes before it's sent.
- [ ] Every definer change is audited.

## Risks & rollback

- **`userId: null` reaches code that assumed a string.** Detected by tsc (every reader must narrow it) and by the engine unit tests. The failure mode is closed: a null user matches nothing it was owned by.
- **Aliasing widens a session.** An alias is only built from a view the principal can read, so the session can't exceed the viewer's own access. The integration test asserts the non-reader gets the neutral state.
- **Publisher deny bypass.** The boundary check runs at publish time only. A publisher who later loses access doesn't unpublish the pin; that matches #640, where shares convey the definer's access.
- **Backfill.** Insert-only and idempotent. Rollback is a forward migration deleting the statement by its deterministic id.
- **Schema.** DROP NOT NULL plus a CHECK is expand-only. Rolling back the code leaves no viewer rows unless one was written; reverting with viewer rows present needs a forward migration setting them to the creator.

## Files touched

- **core:**
  - `models/permission.model.ts`
  - `models/portal-result.model.ts`
  - `models/pin-viewer-source.model.ts` (new)
  - `contracts/d3-widget.contract.ts`
  - `contracts/portal.contract.ts`
  - `contracts/pinned-result.contract.ts`
  - `content/{glossary,faq,troubleshooting}.util.ts`
- **api:**
  - services: `permission.service.ts`, `permission-set.ts`, `permission-refusal.ts`, `object-capabilities.service.ts`, `portal-sql.service.ts`, `portal-sql-handle.service.ts`, `pin-definer.service.ts`, `viewer-source.service.ts` (new), `portal-result-pin.service.ts`, `portal-viz-refresh.service.ts`, `portal-map-tile.service.ts`, `dissolve-precompute.service.ts`, `seed.service.ts`
  - routes: `routes/portal-results.router.ts`
  - db: `db/schema/{portal-results,pin-viewer-sources}.table.ts`, `zod.ts`, `type-checks.ts`, `db/repositories/pin-viewer-sources.repository.ts` (new)
  - `constants/api-codes.constants.ts`, `config/swagger.config.ts`
  - two migrations
  - `__tests__/config/route-authorization.map.ts`
- **web:**
  - `api/portal-results.api.ts`, `api/keys.ts`
  - `components/PinAccessSetting.component.tsx`, `PinDefinerPreviewDialog.component.tsx`, `ViewerSourcePicker.component.tsx` (new)
  - `PinnedResultCard.component.tsx`, `ShareDialog.component.tsx`, `views/PinnedResultDetail.view.tsx`, stories
- `release-notes/unreleased/1248-pin-runs-as.md`

## Next step

`/plan 1248` sequences this into about eight TDD slices on this branch:

1. The engine's principal context and group set.
2. The `publish` vocabulary, seed and backfill.
3. Definer types, the migration and `resolveExecution` for user and group.
4. Principal-aware sessions, handles, tiles and dissolve.
5. The definer route, boundary check, preview and audit.
6. Viewer mode: sources, aliases, choices and routes.
7. Exposure, plus the web access control, labels and share line.
8. Docs and the release note.

Security review is required before merge.
