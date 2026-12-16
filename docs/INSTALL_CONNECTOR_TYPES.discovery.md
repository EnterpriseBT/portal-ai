# Choose which connector types an install offers — Discovery

**Issue:** [EnterpriseBT/portal-ai#1276](https://github.com/EnterpriseBT/portal-ai/issues/1276)

**Why this exists.** A residency customer decides which data sources its install may use. One allows only file uploads; another forbids Google and Microsoft. Today every install offers all five connector types (`sandbox`, `file-upload`, `google-sheets`, `microsoft-excel`, `rest-api`), and an operator has no switch:
- The seed upserts every definition with `isActive: true` on each install and upgrade, so a definition turned off in the database comes back at the next `helm upgrade`.
- Even a missing OAuth key doesn't hide Google or Microsoft. Their cards still show, and the workflow fails at authorization.

This is the install-level policy that decides which connector types are active for that install's users and agent, keeps the rest visible as not offered, and keeps any data already brought in.

## The current shape

### Connector definitions and the seed

| Piece | Location | Note |
|---|---|---|
| Table | `apps/api/src/db/schema/connector-definitions.table.ts:21-41` | `slug`, `display`, `category`, `authType`, `configSchema`, `capabilityFlags`, **`isActive`**, `version`; partial unique index on `slug` |
| Seed | `SeedService.seedConnectorDefinitions`, `apps/api/src/services/seed.service.ts:446-546` | Hardcodes `isActive: true` for all five |
| Upsert | `ConnectorDefinitionsRepository.upsertManyBySlug`, `connector-definitions.repository.ts:56-77` | `ON CONFLICT (slug)` overwrites every column but `id`/`slug`, which is why a hand-flipped `is_active` comes back |
| Upgrade | `apps/api/src/scripts/db-upgrade.ts:87,105` | Migrate, then `SeedService.seed()` (`seed.service.ts:363`), under an advisory lock; Helm runs it as `templates/upgrade-job.yaml:41` with the hook env |
| Unused | `findActive()`, `connector-definitions.repository.ts:80` | No caller |

### Where a type is offered

| Surface | Location | Today |
|---|---|---|
| Catalog API | `GET /api/connector-definitions`, `connector-definition.router.ts:110-175` | Filters `isActive` only when the client asks (line 144) |
| Catalog web | `apps/web/src/views/Connector.view.tsx:186`; `ConnectorDefinition.component.tsx:76-78,102` | "Active" filter defaults on but can be cleared; an inactive card hides Connect and shows an Inactive chip |
| Deep link | `use-connector-create-param.util.ts:36,52` | `?create=` requires `isActive` |
| Create | `POST /api/connector-instances`, `connector-instance.router.ts:822` (definition at 892-912) | 404 only when the definition is missing; no active check |
| OAuth creates | `google-sheets-connector.service.ts:99`, `microsoft-excel-connector.service.ts:138` | Create instances from the callback via `findBySlug` |
| OAuth precedent | `ConnectorConfigService`, `connector-config.service.ts:27-44` (`GET /api/connector-config`) | `google: null` without its three env vars; the picker disables, and authorize 500s `GOOGLE_OAUTH_NOT_CONFIGURED` (`google-sheets-connector.router.ts:129`); Microsoft likewise (`microsoft-excel-connector.router.ts:98-108`) |
| Agent | `loadConnectorInstanceContexts`, `portal.service.ts:2266` → `ConnectorInstanceContext`, `system.prompt.ts:38-48` | No tool creates a connection; the agent meets types only through attached instances; `connector-entity-create.tool.ts:120-133` reads the definition's capability flags |

### Capability flags (what "read-only" already means)

- **Per type:** each definition's `capabilityFlags` (`sync`, `read`, `write`, `push`) is a ceiling, and each instance's `enabledCapabilityFlags` narrows it.
  - `resolveCapabilities` (`apps/api/src/utils/resolve-capabilities.util.ts`) merges the two.
  - Sandbox and file upload are `write: true`; Google Sheets, Microsoft Excel and REST are `write: false` (mirrors of their source); `push` is false everywhere and read nowhere yet.
- **So the synced types are already read-only in the platform.** Google Sheets and Microsoft Excel connections copy the definition's flags at creation (`google-sheets-connector.service.ts:172`, `microsoft-excel-connector.service.ts:215`), as does `POST /api/connector-instances` (`connector-instance.router.ts:941-944`). Their records can't be edited and no new entities added: only sync brings data in.
- **A gap:** that create route spreads the caller's `enabledCapabilityFlags` over the definition's without checking the ceiling, so an API call can create a REST connection with `write: true`. `PATCH` does check the ceiling (`connector-instance.router.ts:1790`).
- **One API check:** `assertWriteCapability` in the same file refuses `422 CONNECTOR_INSTANCE_WRITE_DISABLED` before every record, entity and field-mapping write. It runs on routes (`entity-record.router.ts`, `connector-entity.router.ts`, `field-mapping.router.ts`) and on the agent's write tools (`entity-record-create.tool.ts`, `entity-record-update.tool.ts`, `connector-entity-update.tool.ts`). It reads only the instance's flags today.
- **The web** disables those actions from `enabledCapabilityFlags.write` (`EntityDetail.view.tsx:759`, `EntityRecordDetail.view.tsx:497`, `ConnectorInstance.view.tsx:373`, `utils/entity-actions.util.ts`, `utils/connector-instance-actions.util.ts`).

### Existing connections

Instances reference their definition by `connector_definition_id` (`connector-instances.table.ts:26`). Nothing on these paths checks `definition.isActive`:

| Path | Location |
|---|---|
| Edit setup | `PATCH /api/connector-instances/:id`, `connector-instance.router.ts:1753` (definition at 1793); REST endpoints `api-endpoints.router.ts:180` |
| Manual sync | `POST /:id/sync`, `connector-instance.router.ts:2121` → `SyncService.assertEligibleForSync` (`sync.service.ts:128`) → `enqueueSync` (`:170`) |
| Bulk re-sync | `wide-table-resync.service.ts:81` |
| Worker | `connector-sync.processor.ts:168-185` (adapter from `definition.slug`) |
| Shared lookup | `SyncService.resolveAdapter`, `sync.service.ts:40-71`, also used by preview (router:2054) |

There is no scheduled sync (the `maintenance` queue only purges), and webhooks don't trigger syncs.

### Org provisioning and demo data

- `ApplicationService.provisionOrganizationWorkspace` (`application.service.ts:944-1047`; from `provisionOrganizationInTx` at 844, and re-run by `ResetService`):
  - looks up `findBySlug("sandbox")` (960) and throws `ORGANIZATION_PROVISIONING_FAILED` without it;
  - creates the "Sandbox" instance (970-987);
  - attaches it to stations with `attachSandbox` (Playground, `provisioned-stations.constants.ts:38,50`; 1013).
- Provisioning seeds no demo entities.
- `DemoSeedService` (`demo-seed.service.ts:125,187-234,539-562`) loads the demo dataset. It needs the Sandbox instance and the `file-upload` and `rest-api` definitions.

### Config plumbing

- **API env:** `apps/api/src/environment.ts` is a plain `process.env` map, with parsing in `apps/api/src/config/*`.
- **Boot refusals:** `assertDeployModeConsistency` (`deploy-mode.ts:80`), and the `sso.config.ts` / `ai-catalog.config.ts` parsers. `index.ts:70-100` exits 1 on them.
- **Helm:**
  - typed values go to env in `templates/_env.tpl:7` (`portalai.configData`);
  - that feeds both the ConfigMap and the upgrade hook's config (`upgrade-job.yaml:48-52`), so the seed sees the same variable;
  - the free-form `config:` lives at `values.yaml:145`.
- **Docs:**
  - Helm README values table (`deploy/helm/portalai/README.md:157-166`) and its Egress section (551);
  - `apps/api/.env.example:272-289`;
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1. Its intro (line 15) says "an absent key disables the connector", which isn't true of the catalog. The REST row is `on / drop`, with no switch named.

## The design space

### Decision 1 — The setting's shape

- **A. Allowlist** `CONNECTOR_TYPES=file-upload,rest-api` (Helm `connectors.active: [...]`): the types it names are active, every other is inactive. Unset means all five; set but empty is a configuration error.
- **B. Denylist** `CONNECTOR_TYPES_DISABLED=google-sheets,microsoft-excel`.
- **C. One boolean per type** (`CONNECTOR_REST_API_ENABLED=false`…).

| | A allowlist | B denylist | C per-type |
|---|---|---|---|
| Matches "names the types the install offers" | Yes | Inverted | Partly |
| A sixth type added later | Off on an install that set the list (opt-in, safe) | On by default (opt-out) | New variable each time |
| Typo safety | Unknown slug refused at boot | Unknown slug silently allows | Unknown variable ignored |

**Lean: A.** A security reviewer reads what the install offers. A new type stays off on an install that chose its list, which is the safe default for residency.

### Decision 2 — Where "offered" lives

- **A. Env at runtime only:** every check reads the setting; the DB's `is_active` stays seed-true.
- **B. Seed only:** the seed writes `is_active` from the setting, and every check reads `definition.isActive`.
- **C. Both:** as B, and the boot guard also refuses an unknown slug.

| | A | B | C |
|---|---|---|---|
| Upgrade can't resurrect a type | Yes (the DB flag is ignored) | Yes (the seed writes it) | Yes |
| One truth for API replicas and the worker | Env per process | DB row | DB row |
| A change takes effect | On restart | On the next seed (`helm upgrade` runs it) | Same as B |
| Two flags that can disagree | Yes (DB says active) | No | No |

**Lean: C.** `is_active` already exists, the catalog already understands it, and the API and worker read the same row. A residency setting changes through `helm upgrade`, which runs the seed hook before the workloads roll, so the row is right before any pod reads it. The boot guard catches a typo before anything runs.

### Decision 3 — Existing connections of a type that's turned off

- **A. Read-only, through the capability flags:** an inactive definition's ceiling drops to read only (`write`, `push` and `sync` off).
  - Its data stays readable by users, views and the agent.
  - Record, entity and field-mapping edits are refused by the existing `assertWriteCapability`, the agent's write tools included. Sync, setup edits and OAuth reconnect are refused too.
  - Deleting the connection stays allowed. The connector page says why.
  - This holds for file uploads too. An operator who wants uploaded data to stay editable keeps `file-upload` active: turning it off means the install doesn't take uploads.
- **B. Hidden:** treated as gone while off.
- **C. Refused at save only:** only a setup edit is blocked.

| | A | B | C |
|---|---|---|---|
| No data silently dropped | Yes | No (unreachable) | Yes |
| Policy enforced (no egress to a forbidden source) | Yes | Yes | No (sync still runs) |
| Visible to the user | Banner and disabled actions | Missing | Only on save |
| Resumes on re-enable | Yes | Yes | Yes |

**Lean: A.** It is the only option that both stops traffic to a forbidden source and keeps every row reachable. Going through the existing flags means:
- one rule for what can be done with the data in the platform;
- no new read-only concept;
- the later `push` (external writes) falls under the same ceiling.

Deleting stays allowed so a customer can clear a source it no longer permits. Comparable products behave the same way:
- Power Platform data policies suspend the apps and flows on a blocked connector rather than deleting them;
- Airtable, Notion and Salesforce keep synced data read-only in the product.

### Decision 4 — Enforcing it

- **One check, `ConnectorDefinitionPolicy.assertOffered(definition)`**, refusing with `409 CONNECTOR_TYPE_NOT_OFFERED` and a message naming the type ("Google Sheets isn't offered on this install."). It applies on:
  - instance create, including both OAuth callbacks;
  - setup edits and REST endpoint edits;
  - `SyncService.resolveAdapter`, which covers eligibility, manual sync, bulk re-sync and preview;
  - the sync processor, for jobs queued before the change, which fails `UnrecoverableError` so the lock releases;
  - entity create on that connection, through the route and the agent tool.
- **The write check:** `assertWriteCapability` resolves through `resolveCapabilities`, which reads the definition's ceiling and `definition.isActive`, so an inactive type's connections are read-only wherever writes are already checked. Reading the ceiling there also closes the create-route gap. The create route itself clamps `enabledCapabilityFlags` to the ceiling, as `PATCH` does.
- **The catalog** lists every type, as today. An inactive card's Connect becomes a disabled "Inactive" button (a `disable` gate) whose tooltip reads "Not available on this install", so operators see what they could add. The web's "Active" filter defaults off, so the full catalog shows.
- **The web:**
  - shows an info alert on a connection whose type isn't offered;
  - renders its blocked actions as `disable` gates with that reason, reusing the write-capability gates.
- **The agent's connection context** carries `offered: false`, so it says the connection is read-only instead of trying a sync.

**Lean: as listed.** One policy function keeps the routes, the worker and the agent tools agreeing. A per-route check drifts.

### Decision 5 — Sandbox off

- **A.** Provisioning skips the Sandbox instance and its Playground attach.
- **B.** Provisioning still requires it.

**Lean: A** (the PRD's answer). The rest of provisioning is unchanged. `DemoSeedService` refuses a demo org with a clear error when any type it needs (`sandbox`, `file-upload`, `rest-api`) isn't offered. Demo orgs are our hosted service's, where the setting is unset.

## Tradeoff comparison

|  | Allowlist (D1) | Seed + boot guard (D2) | Read-only (D3) | One policy check (D4) | Skip Sandbox (D5) |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New error code | `CONFIG` boot refusal | — | — | `CONNECTOR_TYPE_NOT_OFFERED` | — |
| Migration | No | No | No | No | No |

## Recommendation

1. Add `CONNECTOR_TYPES`, a comma-separated allowlist of the connector slugs that are active; every other type is inactive, and unset means all five. Helm `connectors.active` (a list; unset means all) renders it through `portalai.configData`, so the API, the worker and the upgrade hook read the same value.
2. Parse it in a new `config/connector-types.config.ts`. The API and `db:upgrade` refuse to start on an unknown slug or an empty list, naming the bad entry.
3. `seedConnectorDefinitions` writes each definition's `isActive` from the setting, so `helm upgrade` both applies a change and never resurrects a type.
4. One `ConnectorDefinitionPolicy.assertOffered` refuses with `409 CONNECTOR_TYPE_NOT_OFFERED`. It applies on create (OAuth callbacks included), setup edits, sync (`resolveAdapter`) and the sync processor.
5. Writes follow the type's capabilities:
   - `resolveCapabilities` treats an inactive definition's ceiling as read only;
   - `assertWriteCapability` resolves through it, so it reads the definition's ceiling as well as the connection's flags;
   - so record, entity and field-mapping writes are refused where they're already checked.
   The connection create route clamps `enabledCapabilityFlags` to the definition's ceiling, as `PATCH` does.
6. The catalog lists every type. An inactive card's Connect becomes a disabled "Inactive" button with the tooltip "Not available on this install", and the web's Active filter defaults off.
7. Existing connections of a type that's off are read-only, file uploads included. The connector page shows an alert; sync, setup and every write action are disabled with that reason; reads and deleting the connection work.
8. The agent's connection context marks such a connection not offered.
9. `GET /api/connector-config` reports Google as unavailable (`google: null`) when `google-sheets` is inactive.
10. Provisioning skips the Sandbox connector when `sandbox` is off. Demo-org creation refuses when a type it needs is off.
11. Docs:
   - Helm README values table and Egress section;
   - `apps/api/.env.example`;
   - `DEPLOYMENT_SECURITY_REVIEW.md` §1 (correct the "absent key disables" line, and name the switch per connector row);
   - FAQ (the sources list says an install may offer fewer);
   - a troubleshooting entry for a connector whose sync is paused because its type isn't offered.

## Open questions

None.

Resolved with the user:
- **Capabilities by state:** an active type keeps its own capabilities (sandbox and file upload read/write; Google Sheets, Microsoft Excel and REST read and sync, no new entities or record edits). An inactive type is read-only for every type, file uploads included. An operator who wants uploaded data editable keeps `file-upload` active.
- **The Google picker config:** `GET /api/connector-config` returns `google: null` when `google-sheets` is inactive, so the picker never loads for a type that isn't offered.
- **The catalog card:** a disabled "Inactive" button with the tooltip "Not available on this install".
- **An empty list** is a configuration error: the API and `db:upgrade` refuse to start.
- **OAuth keys for an active type** (refuse to start when an active Google or Microsoft type has no keys; an inactive type needs none) go to a follow-up ticket after this one.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the DB row is the one truth across replicas and the worker; the seed writes it under the upgrade's advisory lock before the rollout. A sync queued before the change fails in the processor with `UnrecoverableError`, so its lock releases.
- **Accuracy & auditability.** Lean: `db:upgrade` logs the offered set it applied. The setting lives in Helm values, which the customer's change control already records. No ledger is needed: this is configuration, not usage.
- **Failure modes.** Lean: fail closed on a bad setting (boot refusal with the bad slug named). A refusal at runtime is a typed 409, never a 500. If the seed hasn't run yet (a manual env change without `helm upgrade`), the old row stays in effect until it does; the README says to change it through Helm.
- **Scale & unbounded growth.** N/A because it's five rows and one check per request already loading the definition.
- **Multi-tenancy.** N/A because the policy is install-wide by design; per-org choice is out of scope.
- **Contract stability.** Lean: `assertOffered` is the single seam a later per-plan or per-org rule plugs into without touching call sites. The slug allowlist stays the operator contract.
- **Data lifecycle.** Lean: turning a type off never deletes or changes data, so re-enabling restores every connection as it was.

## What this doesn't decide

- Per-organization connector choices, and plan-based gating on the hosted service: out of scope per the PRD. The policy seam leaves room for them.
- Requiring OAuth keys for an active Google or Microsoft type: a follow-up ticket after this one. An install with an active type and no keys should refuse to start; an inactive type needs none.
- Custom toolpacks' webhooks, another egress path: not connector types, and governed by toolpack settings.

## Next step

`docs/INSTALL_CONNECTOR_TYPES.spec.md` pins:
- the setting and its parser;
- the seed change;
- `ConnectorDefinitionPolicy`, the error code and each call site;
- the catalog filter;
- the web gates and alert;
- the agent context flag;
- the provisioning skip;
- the doc surfaces.

`docs/INSTALL_CONNECTOR_TYPES.plan.md` will slice it roughly as:
1. setting, parser and boot guard;
2. seed;
3. policy and API enforcement, including the worker;
4. catalog and provisioning;
5. web read-only state;
6. agent context and docs.

Each slice is one commit on `feat/1276-install-connector-types`.
