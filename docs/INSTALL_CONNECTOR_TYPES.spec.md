# Choose which connector types an install offers — Spec

**Issue:** [EnterpriseBT/portal-ai#1276](https://github.com/EnterpriseBT/portal-ai/issues/1276) · **Discovery:** `docs/INSTALL_CONNECTOR_TYPES.discovery.md` · **PR:** [#1361](https://github.com/EnterpriseBT/portal-ai/pull/1361)

This spec pins the contract for an install-level allowlist of active connector types:
- the setting, its parser and the boot refusal;
- the seed writing `is_active`;
- one policy check, with its error code and call sites;
- read-only through the existing capability flags;
- the catalog card, the connector page and the agent context;
- skipping the Sandbox connector at provisioning;
- the documentation surfaces.

## Key decisions (flag for review)

1. **The setting is an allowlist.** `CONNECTOR_TYPES` names the active types and every other type is inactive. Unset means all five are active; set but empty, or naming an unknown slug, refuses boot.
2. **The DB row is the one truth.** The seed writes each definition's `is_active` from the setting on every `db:seed` / `db:upgrade`. Every runtime check reads `definition.isActive`, so the API and the worker agree. A change takes effect through `helm upgrade`, whose hook seeds before the rollout.
3. **Inactive types stay in the catalog.** Connect becomes a disabled "Inactive" button with the tooltip "Not available on this install".
4. **An active type keeps its own capabilities.**
   - Sandbox and file upload are read/write.
   - Google Sheets, Microsoft Excel and REST are read and sync, with no new entities or record edits.
5. **An inactive type's connections are read-only, file uploads included.**
   - Data stays readable, and the connection can be deleted.
   - Refused: record, entity and field-mapping writes; sync; test-connection; setup edits; reconnect.
   - Stored `enabledCapabilityFlags` are never changed, so re-activating restores the connection exactly.
6. **One refusal: `409 CONNECTOR_TYPE_NOT_OFFERED`**, message `"<Display> isn't available on this install."`, raised by `ConnectorTypePolicy.assertActive`. A capability-flag refusal on an active type stays `422 CONNECTOR_INSTANCE_WRITE_DISABLED`.
7. **The write check reads the type's ceiling.** `assertWriteCapability` resolves through `resolveCapabilities`, so a connection's stored flags can never exceed its type.
   - Creating a connection now refuses flags above the type's limits with the same `400 CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED` that editing returns. One shared check serves both routes.
   - Today `POST /api/connector-instances` accepts `write: true` for REST silently. Only a hand-made API call can send it: the web never sends flags, and no agent tool creates connections.
8. **Google picker config:** `GET /api/connector-config` returns `google: null` while `google-sheets` is inactive.
9. **Sandbox inactive:** org provisioning skips the Sandbox connector and its Playground attach; the rest of provisioning is unchanged. Demo orgs get no guard. `portalai demo create` only runs against our own environments, which never set `CONNECTOR_TYPES`, and a failed load already deletes the half-made org.
10. **Failure mode is fail-closed.** A bad setting refuses boot and upgrade. A sync job queued before deactivation fails `UnrecoverableError` in the processor, so its lock releases.

## Scope

### In scope

- `CONNECTOR_TYPES` env, its parser and the boot refusal (API and `db:upgrade`).
- The Helm value `connectors.active`.
- The seed, `ConnectorTypePolicy`, and capability resolution.
- Enforcement at every create, setup, sync and write path listed below.
- The connector-config change and the provisioning behaviour.
- The web catalog card and filter default, and the web read-only state on connector, entity, record and field-mapping pages.
- The agent context and tool refusals.
- Docs and the release note.

### Out of scope

- Requiring OAuth keys for an active Google or Microsoft type: a follow-up ticket.
- Per-org or per-plan connector choices.
- The `push` capability's behaviour: it stays false everywhere and only falls under the same ceiling.
- Custom toolpack webhooks.

## Surface

### Setting — `apps/api/src/config/connector-types.config.ts` (new)

```ts
export const CONNECTOR_SLUGS = ["sandbox", "file-upload", "google-sheets", "microsoft-excel", "rest-api"] as const;
export type ConnectorSlug = (typeof CONNECTOR_SLUGS)[number];

export class ConnectorTypesConfigError extends Error {}   // message names the bad entry

export const ConnectorTypesConfig = {
  /** Parsed from environment.CONNECTOR_TYPES on each call (no module cache, like SsoConfig). */
  active(): ReadonlySet<ConnectorSlug>;
  isActive(slug: string): boolean;
};
```

**Parsing rules:**
- `undefined` → all five.
- Otherwise split on `,`, trim each entry, and drop empty entries.
- An empty result throws `ConnectorTypesConfigError("CONNECTOR_TYPES is set but names no connector type")`.
- An unknown slug throws `…: unknown connector type "<slug>"; expected one of <list>`.
- Duplicates are allowed. Case-sensitive.

**Wiring:**
- `environment.ts` gains `CONNECTOR_TYPES: process.env.CONNECTOR_TYPES`.
- `apps/api/src/constants/api-codes.constants.ts` gains `CONNECTOR_TYPES_CONFIG_INVALID` and `CONNECTOR_TYPE_NOT_OFFERED`.

### Boot refusal — `apps/api/src/index.ts`

- A new block after the deploy-mode guard calls `ConnectorTypesConfig.active()`.
- On throw: `logger.fatal({ err, code: ApiCode.CONNECTOR_TYPES_CONFIG_INVALID }, "Connector types config is invalid — refusing to start")` and `process.exit(1)`.
- On success: `logger.info({ connectorTypes: [...set] }, "Connector types resolved")`.

### Seed — `apps/api/src/services/seed.service.ts:446`

- Each of the four `isActive: true` literals (455/473/494/515) and the sandbox entry become `isActive: ConnectorTypesConfig.isActive("<slug>")`.
- Nothing else changes, and `upsertManyBySlug` keeps overwriting, which is now the point.
- `db-upgrade.ts` needs no change: a bad setting throws inside `seed()` → rollback → `UPGRADE FAILED`, non-zero exit.
- Correct the comment at `db-upgrade.ts:84`: the seed is upsert-by-slug, not insert-if-absent.

### Helm — `deploy/helm/portalai/`

- `values.yaml`: a documented `connectors: { active: [] }` block next to `config:`. An empty list means unset (all five).
- `templates/_env.tpl`, inside `portalai.configData`: `{{- with .Values.connectors.active }}CONNECTOR_TYPES: {{ join "," . | quote }}{{- end }}`. The API, the worker and the upgrade hook all render from it.

### Policy — `apps/api/src/services/connector-type-policy.service.ts` (new)

```ts
export const ConnectorTypePolicy = {
  /** Throws 409 CONNECTOR_TYPE_NOT_OFFERED "<display> isn't available on this install." */
  assertActive(definition: { isActive: boolean; display: string }): void;
  /** Loads by slug (findBySlug), 404 CONNECTOR_DEFINITION_NOT_FOUND when missing, then assertActive. */
  assertSlugActive(slug: ConnectorSlug): Promise<void>;
};
```

**Call sites** (each runs after the existing 404/permission checks, so an unreadable object still answers 404):

| Path | Location | Check |
|---|---|---|
| `POST /api/connector-instances` | `connector-instance.router.ts:892-912` | `assertActive(definition)` |
| Layout-plan commit creating a file-upload instance | `layout-plan-draft.service.ts:184` | `assertActive(definition)` |
| File-upload `POST /presign`, `/confirm`, `/parse` | `file-uploads.router.ts` | `assertSlugActive("file-upload")` |
| Google `GET /authorize`, `/callback` (create and reconnect) | `google-sheets-connector.router.ts`; service `:99` | `assertSlugActive("google-sheets")` |
| Microsoft `GET /authorize`, `/callback`, `/workbooks` | `microsoft-excel-connector.router.ts`; service `:138` | `assertSlugActive("microsoft-excel")` |
| `POST /instances/:id/select-sheet`, `/select-workbook` | same routers | `assertActive` on the instance's definition |
| `PATCH /api/connector-instances/:id` | `connector-instance.router.ts:1793` | `assertActive(definition)` |
| REST endpoint writes (POST/PATCH/DELETE `/:entityId`, `discover-columns`) | `requireRestApiInstance`, `api-endpoints.router.ts:166` | `assertActive` when `verb === "write"` |
| Layout-plan interpret, patch and commit on an instance | `connector-instance-layout-plans.router.ts` | `assertActive` on write routes |
| Sync, test-connection, eligibility | `SyncService.resolveAdapter`, `sync.service.ts:40` | `assertActive(definition)` after the definition load |
| Bulk re-sync | `wide-table-resync.service.ts:81` | Skips an inactive type into `skippedUnsupported`; it's not a failure |
| Sync worker | `connector-sync.processor.ts:176` | `!definition.isActive` → `UnrecoverableError("Connector type <slug> isn't available on this install")` |

`DELETE /api/connector-instances/:id` and every read route are unchecked.

### Capabilities — `apps/api/src/utils/resolve-capabilities.util.ts`

- **`resolveCapabilities(definition: { capabilityFlags; isActive }, instance)`.** When `!definition.isActive` it returns `{ read: <as today>, write: false, push: false }`; otherwise it's unchanged.
- **`assertWriteCapability(connectorEntityId)`** loads the instance's definition after the instance:
  - definition inactive → `409 CONNECTOR_TYPE_NOT_OFFERED`;
  - otherwise `resolveCapabilities(definition, instance).write === false` → `422 CONNECTOR_INSTANCE_WRITE_DISABLED` (unchanged code and message).
  - Every existing caller inherits this: entity-record, connector-entity, field-mapping routes and the agent write tools.
- **`resolveStationCapabilities`** passes the definition through unchanged, so station capability results reflect inactive types.
- **New `assertFlagsWithinCeiling(ceiling: CapabilityFlags, requested?: Partial<CapabilityFlags>): void`.**
  - For each of `read`, `write`, `sync`, `push`: requested `true` while the ceiling is not → `400 CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED` "This connector type does not support <reads|writes|sync|push>". These are the existing PATCH messages.
  - It replaces the four inline checks in PATCH (`connector-instance.router.ts:1790-1830`).
  - `POST /api/connector-instances` calls it before the inherit spread at `:941-944`, which stays as it is.
  - The OAuth services keep `{ ...definition.capabilityFlags }`, which is already within the ceiling.
- **`connector-entity-create.tool.ts:133`** keeps `resolveCapabilities`, now type-aware. Its failure message becomes the policy message when the type is inactive.

### Agent context — `apps/api/src/prompts/system.prompt.ts:37`

- `ConnectorInstanceContext` gains `active: boolean` (the definition's `isActive`).
- `writable` is computed by the type-aware `resolveCapabilities`, so it's false for an inactive type and the write tools are withheld as today.
- The prompt line for an inactive connection reads `"<name> (<display>): read-only — this connector type isn't available on this install; its data can be read but not synced or changed."`
- `loadConnectorInstanceContexts` (`portal.service.ts:2266`) fills both fields.

### Connector config — `apps/api/src/services/connector-config.service.ts:27`

`google` is `null` when `!ConnectorTypesConfig.isActive("google-sheets")`, as well as when any of its three env vars is missing.

### Provisioning — `application.service.ts:960`

- **`provisionOrganizationWorkspace`:**
  - When the `sandbox` definition is missing or inactive, it creates no Sandbox instance and stations with `attachSandbox` attach nothing.
  - A missing definition no longer throws `ORGANIZATION_PROVISIONING_FAILED`. The seed always inserts it, so absence is now only inactivity in practice.

### Catalog API — `connector-definition.router.ts:110-175`

No contract change: the list returns every definition with `isActive`, and the optional `isActive` filter stays.

### Web

- **`components/ConnectorDefinition.component.tsx`** (`ConnectorDefinitionCardUI`):
  - With `canConnect` and `!cd.isActive`, the action is `{ label: "Inactive", gate: { kind: "disable", reason: TYPE_INACTIVE_REASON } }` with no icon.
  - Without `canConnect`, nothing renders, as today.
  - The Status chip stays.
- **New `utils/connector-type.util.ts`:**
  - `export const TYPE_INACTIVE_REASON = "Not available on this install";`
  - `export function isConnectorTypeActive(instance?: { connectorDefinition?: { isActive: boolean } | null }): boolean`, which is true unless a definition says `false`.
- **`views/Connector.view.tsx:186`**: the `isActive` filter's `defaultValue` becomes `[]`, so every type shows.
- **`utils/connector-instance-actions.util.ts`**: `ConnectorInstanceActionGateInput` gains `isTypeActive: boolean`. When it's false:
  - `edit`, `sync`, `reconnect`, `editLayoutPlan` and `createEntity` are `disable` with `TYPE_INACTIVE_REASON`;
  - `canEditFlags` is false;
  - `delete` is unchanged.
  - Permission still wins: a non-writer still gets `hide`.
- **`utils/entity-actions.util.ts` and the record and field-mapping gate helpers:**
  - `isWriteEnabled` callers pass `isWriteEnabled && isConnectorTypeActive(instance)`.
  - The disable reason is `TYPE_INACTIVE_REASON` when the type is the cause, else `WRITES_DISABLED_REASON`.
  - Call sites: `EntityDetail.view.tsx:759`, `EntityRecordDetail.view.tsx:497`, `ColumnDefinitionDetail.view.tsx:608`, `ConnectorInstance.view.tsx:373`.
- **New `components/ConnectorTypeInactiveAlert.component.tsx`** (pure UI, no props): an `Alert severity="info"`. `views/ConnectorInstance.view.tsx` renders it above the page body when `!isConnectorTypeActive(ci)`. It reads "This connector type isn't available on this install. Its data stays readable; syncing and changes are paused until an administrator makes it available again."
- **`ConnectorDefinitionCardUI` stories**: active, inactive and no-permission, for the Storybook sign-off.

### Docs

- `deploy/helm/portalai/README.md`: the values table, and an "Offering fewer connector types" note in the Egress section.
- `apps/api/.env.example`: `CONNECTOR_TYPES` with the rules.
- `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1:
  - correct line 15 ("an absent key disables the connector");
  - name `CONNECTOR_TYPES` as the switch on each connector row and in the SaaS baseline.
- `packages/core/src/content/faq.util.ts:49`: the sources answer says an install may offer fewer.
- `troubleshooting.util.ts`: a new entry.
  - Symptom: "A connector shows Inactive, or its sync and edits are paused".
  - Cause: the install doesn't make that type available.
  - Fix: an install administrator adds it to the install's connector types.
- `release-notes/unreleased/1276-install-connector-types.md`, `kind: feature`: "Administrators of a self-hosted install can choose which connector types it offers; other types show as Inactive, and their existing connections stay readable."

## Migration

None: `connector_definitions.is_active` already exists.

## Seed

The seed change is above. No backfill: the next `db:seed` / `db:upgrade` sets every row from the setting.

## TDD test plan

Run from each package with `npm run test:unit` / `npm run test:integration` (never raw jest).

### API unit

- `apps/api/src/__tests__/config/connector-types.config.test.ts`:
  - unset → all five;
  - a list;
  - whitespace and empty entries;
  - an empty string throws;
  - an unknown slug throws, naming it;
  - duplicates;
  - `isActive`.
  - (7 cases)
- `apps/api/src/__tests__/utils/resolve-capabilities.util.test.ts`:
  - inactive → write and push false, read kept;
  - active unchanged;
  - `assertFlagsWithinCeiling`: each flag above the ceiling → 400 naming it; within the ceiling passes; omitted passes;
  - `assertWriteCapability`: inactive → 409, active with write off → 422, a REST instance whose stored write is true → 422.
  - (8 cases)
- `apps/api/src/__tests__/services/connector-type-policy.service.test.ts`: `assertActive` passes and throws (code, status, message); `assertSlugActive` missing → 404. (4 cases)
- `apps/api/src/__tests__/services/connector-config.service.test.ts`: `google` is null when inactive and present when active with keys. (2 cases)
- `apps/api/src/__tests__/prompts/system.prompt.test.ts`: an inactive connection renders the read-only line, and `writable` is false. (2 cases)
- `apps/api/src/__tests__/queues/connector-sync.processor.test.ts`: an inactive definition → `UnrecoverableError`, no adapter call. (1 case)

### API integration

- `apps/api/src/__tests__/__integration__/services/seed.service.integration.test.ts`:
  - `CONNECTOR_TYPES=file-upload` → only file-upload active;
  - a second seed with unset → all active again (no resurrection or loss either way).
  - (2 cases)
- `apps/api/src/__tests__/__integration__/routes/connector-type-policy.integration.test.ts` (new), with a type deactivated in the DB:
  - create 409;
  - PATCH 409;
  - sync 409;
  - test-connection 409;
  - REST endpoint POST 409;
  - record create, record update and field-mapping create 409;
  - entity create 409;
  - file-upload presign 409;
  - Google authorize 409;
  - GET instance, its entities and records 200;
  - DELETE instance 200;
  - re-activate → sync 202 and record update 200, with stored flags unchanged.
  - (15 cases)
- `apps/api/src/__tests__/__integration__/routes/connector-instance.router.integration.test.ts`: POST with `enabledCapabilityFlags.write: true` for rest-api → 400 `CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED`, nothing created; PATCH's existing refusals still pass. (1 case)
- `apps/api/src/__tests__/__integration__/services/wide-table-resync.integration.test.ts`: an inactive type is skipped, not failed. (1 case)
- `apps/api/src/__tests__/__integration__/services/provisioned-stations.integration.test.ts`: sandbox inactive → no Sandbox instance, Playground has no connector, the rest provisioned. (1 case)
- `apps/api/src/__tests__/tools/entity-record-create.tool.test.ts` (unit): inactive type → item failure with the policy message. (1 case)

### Web unit

- `apps/web/src/__tests__/ConnectorDefinition.test.tsx`:
  - inactive renders a disabled "Inactive" button (`aria-disabled`, tooltip "Not available on this install");
  - active renders Connect;
  - no permission renders neither;
  - axe.
  - (4 cases)
- `apps/web/src/__tests__/connector-instance-actions.util.test.ts`: inactive → the five gates disable with the reason and delete is allowed; non-writer + inactive → hide. (2 cases)
- `apps/web/src/__tests__/entity-actions.util.test.ts`: the type reason beats the write-flag reason. (1 case)
- `apps/web/src/__tests__/connector-type.util.test.ts`: `isConnectorTypeActive` for a missing definition, active and inactive. (3 cases)
- `apps/web/src/__tests__/ConnectorTypeInactiveAlert.test.tsx` (new): renders the copy as a status, and axe. (2 cases)
- The catalog's filter default (`Connector.view.tsx`, which has no test of its own) is covered by the smoke walk.

### Core

`help-findability.test.ts` already covers the new troubleshooting entry. Add one alias case: "connector inactive". (1 case)

**Totals ≈ 58 cases.**

## Acceptance criteria

- [ ] With `CONNECTOR_TYPES=file-upload,rest-api`, after `helm upgrade` (or `db:seed`):
  - the catalog shows all five types;
  - Sandbox, Google Sheets and Microsoft Excel show a disabled "Inactive" button with the tooltip "Not available on this install".
- [ ] A connection of an inactive type can't be created through the API, an OAuth callback, a file upload or the agent: `409 CONNECTOR_TYPE_NOT_OFFERED`.
- [ ] An upgrade never re-activates a type the setting leaves out, and leaving the setting unset activates all five.
- [ ] An empty or misspelled `CONNECTOR_TYPES` stops the API and the upgrade hook from starting, naming the problem.
- [ ] An existing connection of an inactive type:
  - stays readable, with its data in views, portals and agent answers;
  - can be deleted;
  - can't be synced, tested, reconfigured, reconnected, or have records, entities or field mappings changed, in the app or by the agent;
  - its page says why.
- [ ] Re-activating the type restores every such connection exactly as it was.
- [ ] Active Google Sheets, Microsoft Excel and REST connections still can't add entities or edit records. Creating one through the API with `write: true` is refused the same way editing refuses it.
- [ ] With `google-sheets` inactive, `GET /api/connector-config` returns `google: null`.
- [ ] With `sandbox` inactive, a new org has no Sandbox connector and is otherwise provisioned as before.
- [ ] Each doc surface above is updated, and the release note is present.

## Risks & rollback

- **A setting change made only to the ConfigMap, without `helm upgrade`, doesn't reseed.**
  - The DB rows keep the old state, while the boot guard validates the new value.
  - Detection: the API logs the parsed set at boot, and `db:upgrade` applies the change.
  - The README says to change it through Helm.
- **Fail-closed boot on a typo** is deliberate: residency prefers a refused rollout to an install offering a forbidden source.
- **A job queued before deactivation** fails non-retryably, and its lock releases through the processor's existing failure path.
- **Rollback:** unset `CONNECTOR_TYPES` and `helm upgrade`; every type is active again and nothing was deleted. Reverting the code needs no migration.

## Files touched

- **New:**
  - `apps/api/src/config/connector-types.config.ts`
  - `apps/api/src/services/connector-type-policy.service.ts`
  - `apps/web/src/utils/connector-type.util.ts`
  - `apps/web/src/components/ConnectorTypeInactiveAlert.component.tsx`
  - the release note
  - the new tests listed above
- **API edits:**
  - `environment.ts`, `index.ts`
  - `constants/api-codes.constants.ts`
  - `services/seed.service.ts`, `scripts/db-upgrade.ts` (comment)
  - `utils/resolve-capabilities.util.ts`
  - `routes/connector-instance.router.ts`, `routes/api-endpoints.router.ts`, `routes/file-uploads.router.ts`
  - `routes/google-sheets-connector.router.ts`, `routes/microsoft-excel-connector.router.ts`, `routes/connector-instance-layout-plans.router.ts`
  - `services/layout-plan-draft.service.ts`, `services/google-sheets-connector.service.ts`, `services/microsoft-excel-connector.service.ts`
  - `services/sync.service.ts`, `services/wide-table-resync.service.ts`, `queues/processors/connector-sync.processor.ts`
  - `services/connector-config.service.ts`
  - `services/application.service.ts`
  - `services/portal.service.ts`, `prompts/system.prompt.ts`
  - `tools/connector-entity-create.tool.ts`
- **Web edits:**
  - `components/ConnectorDefinition.component.tsx` (+ stories)
  - `views/Connector.view.tsx`, `views/ConnectorInstance.view.tsx`, `views/EntityDetail.view.tsx`, `views/EntityRecordDetail.view.tsx`, `views/ColumnDefinitionDetail.view.tsx`
  - `utils/connector-instance-actions.util.ts`, `utils/entity-actions.util.ts`
- **Core:** `content/faq.util.ts`, `content/troubleshooting.util.ts`.
- **Helm:** `values.yaml`, `templates/_env.tpl`, `README.md`.
- **Docs:** `apps/api/.env.example`, `docs/DEPLOYMENT_SECURITY_REVIEW.md`.

## Departures (recorded during implementation and review)

Where the shipped code differs from the surface above, and why:

1. **`assertSlugActive` doesn't 404 a missing row.** It refuses only a row marked inactive; a flow that needs the row already reports a missing one its own way (`35dbee682`).
2. **More write paths run the policy.** `assertInstanceActive` serves routes that hold the instance. `assertEntitiesActive` refuses `records/import`, `transform_entity_records` and `bulk_geocode_records` into an entity whose connection's type isn't offered. The REST `probe-endpoint-draft`, `preview-endpoint-page` and `suggest-transform` refuse before calling the customer's host or the model (`70dd1a50f`).
3. **Deleting an entity is a change to its connection, so it's refused** for an inactive type. Deleting the connection itself stays open.
4. **`capability=write` / `push` lists leave out connections of an inactive type**, so the Create Entity picker never offers one. The field-mapping list's `connectorEntity` include carries the connection's `connectorDefinition.isActive` for the column page's rows (`70dd1a50f`).
5. **Provisioning still fails on a missing `sandbox` row** (#848: the seed hasn't run); only an inactive row skips the Sandbox.
6. **The agent names the type as the reason.** When no connection on the station can write, the read-only block names each connection whose type isn't offered and drops the enable-writes advice when that's the only cause (`9bb1fc586`). `station_context` gives an entity `capabilities.readOnlyReason` ("<Display> isn't available on this install.") so a mixed station doesn't read it as a permission (`b94a6a1cf`).
7. **The first risk is now a boot refusal.** An API whose `CONNECTOR_TYPES` disagrees with the catalog rows refuses to start with `CONNECTOR_TYPES_OUT_OF_SYNC` (`ConnectorTypePolicy.assertCatalogMatchesConfig`), instead of only logging the parsed set. The adversarial walk found the drift failed open: Google authorize and Sandbox writes worked while the boot log listed only `file-upload` (`ac1d277d7`).

## Next step

`docs/INSTALL_CONNECTOR_TYPES.plan.md` sequences this as about six TDD slices, each a commit on `feat/1276-install-connector-types`:
1. setting, parser, boot guard and Helm;
2. seed;
3. policy and capability resolution, with API enforcement including the worker and the shared create/edit flag check;
4. connector config and provisioning;
5. the web card, gates and alert (with the Storybook sign-off);
6. agent context, docs and the release note.
