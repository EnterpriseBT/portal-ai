# Org model settings — Discovery

**Issue:** [EnterpriseBT/portal-ai#1179](https://github.com/EnterpriseBT/portal-ai/issues/1179) · Feature · epic #1175 · branch `feat/1179-org-model-settings` off `epic/ai-model-control`

**Why this exists.** The epic lets an org choose which AI model serves each of its six AI roles. #1176 built the install catalog and #1177 the tier's `allowedModels`. The resolver already accepts a selection and checks it against the tier (`ai.service.ts:575`), but nothing stores a selection or passes one in, so every org runs on the role defaults. Settings (#1180) needs an API to read and change the choice, and the AI features need to say which model answered.

This ticket is the persisted, permission-governed choice: what the org picked, what serves it after install and tier rules (with fallback), who changed it, and which model produced each AI result.

The epic's decisions are already settled in `docs/AI_MODEL_CONTROL.discovery.md`:
- six roles, each falling back only to its own default;
- an explicit account per selection;
- only non-default choices stored, and fallback computed at resolve time, never stored;
- `ai_model.write` as a new resource type;
- changes recorded in the Activity log.

They aren't reopened here.

## The current shape

### Roles, catalog and resolver

| Piece | Location | Note |
|---|---|---|
| Six roles | `packages/core/src/registries/ai-model-roles.ts:43` | `agent`, `chart_codegen`, `spreadsheet_interpret`, `api_field_classifier`, `api_transform_suggester`, `view_filter_suggester`; names in `AI_MODEL_ROLE_INFO` (:61) |
| Account and attribution types | `ai-model-roles.ts:106`, `:110` | `AiAccount` is `"platform"` only; `AiAttribution` is `{role, modelId, displayName, provider, account}` |
| Catalog entry | `apps/api/src/config/ai-catalog.config.ts:122` | `byoOnly` and an optional `deprecated: {retiresOn}` (:132); `isRetired()` (:271). A default can't be deprecated (:584) |
| Role default | `ai-catalog.config.ts:639` `roleEntry()` | Its comment reserves "#1179 adds the org's choice" |
| Tier filter | `ai-catalog.config.ts:703` `tierEntriesForRole()` | The default first, then the tier-listed entries the catalog offers, minus `byoOnly` and retired ones |
| Resolver | `apps/api/src/services/ai.service.ts:575` `resolveModel(ctx)` | Synchronous on purpose. `ctx.selection?: {modelId, allowedModels}` (:138, :143); `servingEntry()` (:606) serves the selection if the tier allows it, else the default, logging `ai.selection_not_entitled` once per org/role/model (:615) |
| Call wrappers | `ai.service.ts` `stream` (:656), `generateText` (:754), `generateObject` (:803) | All three call `resolveModel({role, organizationId})` and drop `selection`. In `stream` and `generateText` a caller's `selection` would also go to the SDK inside `...callArgs`. `stream` returns synchronously so attribution is known before the first chunk |
| Tier choices | `apps/api/src/services/entitlement.service.ts:306` `modelChoices`, `:316` `modelEntitled` | Both fail closed. `:315` reserves "#1179's save route refuses a selection on false". `resolvePolicy` (:332) reads the org row and the cached tier |

Every role's call site already has an org id:

| Role | Call site |
|---|---|
| `agent` | `portal.service.ts:1477` (in `streamResponse`, :1392) |
| `chart_codegen` | `tools/visualize-d3.tool.ts:145` |
| `spreadsheet_interpret` | `services/spreadsheet-parsing-llm.service.ts:81`; `opts.organizationId` is optional (:31) |
| `api_field_classifier` | `adapters/rest-api/classifier.ai.ts:123` |
| `api_transform_suggester` | `adapters/rest-api/jsonata-suggest.ai.ts:78` |
| `view_filter_suggester` | `services/curated-view-filter-suggest.ai.ts:143` |

### Storage, permission, audit, delete

| Piece | Location | Note |
|---|---|---|
| Precedent table | `apps/api/src/db/schema/organization-toolpacks.table.ts:34`, partial unique index :90 | Org-scoped CRUD with `baseColumns`. Despite the issue's wording it isn't an override table, but its `(organization_id, name) WHERE deleted IS NULL` index is the shape to copy as `(organization_id, role)` |
| Table registration | `schema/index.ts:40`, `schema/zod.ts:480`, `schema/type-checks.ts`, `services/db.service.ts:42,138` | Latest migration is `0150_tier-model-entitlements.sql` |
| Permission vocabulary | `packages/core/src/models/permission.model.ts` | `PERMISSION_RESOURCE_TYPES` (:46); `CALLER_CAPABILITY_ACTIONS` (:160); class-only singletons in `RESOURCE_CAPABILITIES` (:348), e.g. `org`; `DATA_RESOURCE_TYPES` (:114) is what members get |
| API action map | `apps/api/src/services/permission.service.ts:43` (`PermissionAction`), `permission-set.ts:71` (`ACTION_MAP`), `permission-refusal.ts:23` | `ACTION_MAP` is kept in lockstep with the seed |
| Route check precedent | `organization.router.ts:230` | `PermissionService.loadSet(meta)` then `set.check("org.write")`; audited at :237 with `org.update {field, from, to}` after commit, only on a change |
| Seed policies | `seed.service.ts:719`; admin :739–746; member :760 | Owner `* *`; admin `* *` minus billing and org delete; member only `DATA_RESOURCE_TYPES`. A new `ai_model` type needs no backfill |
| Route map | `__tests__/config/route-authorization.map.ts:601` | `PATCH /api/organization/{id}` carries `locks: {none: "org settings; …"}` |
| Audit | `core/src/models/audit-log.model.ts:23`; `audit.service.ts:45` | Closed action list; writes fail open. The web filter (`AuditLogActivity.component.tsx:99`) and one-line summaries (`audit-summary.util.ts:12`) read it |
| Org delete | `organization-delete.service.ts:145` (toolpacks at :270); guard `organization-delete.service.integration.test.ts:182`, `PURGED` :188, case 3 list :132 | Explicit per-table deletes; the guard fails on a new `organization_id` table in neither list |

### Attribution surfaces

| Surface | Location | Today |
|---|---|---|
| Portal messages | `db/schema/portal-messages.table.ts:18`; `core/src/models/portal-message.model.ts:17` | `role` plus `blocks` only. `persistAssistantTurn` (`portal.service.ts:1635`, insert :1666) is called from :1595 (stopped), :1612 (normal) and :1720 (cancelled); `attribution` is in scope in `streamResponse` (:1477, logged :1499). `notifyJobTerminal` (:1273) writes assistant rows with no model call |
| Filter suggest | `curated-view.router.ts:453` → `CuratedViewFilterSqlSuggestResponsePayloadSchema` (`curated-view.contract.ts:265`) | Reads `call.attribution.modelId` for logs only (`curated-view-filter-suggest.ai.ts:149`) |
| Transform suggest | `connector-instance.router.ts:1274` → `SuggestTransformResponseSchema` (`api-connector.contract.ts:197`) | Logs only (`jsonata-suggest.ai.ts:84`); the classifier likewise (`classifier.ai.ts:129`) |
| Interpret | `connector-instance-layout-plans.router.ts:102`, `layout-plans.router.ts:105` → `InterpretResponsePayloadSchema` (:45), `LayoutPlanInterpretDraftResponsePayloadSchema` (:205) | Logs only (`spreadsheet-parsing-llm.service.ts:106/164`) |
| Chart | `visualize-d3.tool.ts` `type:"d3"` block (:209/:218) | None |

**Caches:** `TierService` caches by slug for 60 s with a generation counter (`tier.service.ts:26,35,38`). `TierFreshnessService` clears it within 5 s of any `tiers` write (#1252). No per-org cache exists: `EntitlementService.resolvePolicy` reads the org row on every call.

## The design space

### Decision 1 — Table shape

A. **`organization_ai_models`** with `baseColumns`, `organization_id`, `role`, `model_id` and `account`, plus a partial unique index on `(organization_id, role) WHERE deleted IS NULL`. Reset soft-deletes the row.
B. One jsonb column on `organizations`, a map of role → `{modelId, account}`.
C. The same as A, but hard-deleting on reset.

| | A | B | C |
|---|---|---|---|
| Matches house conventions (soft delete, own repository, delete guard) | ✓ | ✗ (#802's guard can't see it) | partly |
| Per-role write without read-modify-write races | ✓ (row per role) | ✗ | ✓ |
| Room for #1181's `credential_id` | a column | a nested key | a column |
| History | the Activity log | the Activity log | the Activity log |

**Lean: A.** It's the repository pattern every other org table uses, it makes the delete guard and the account column straightforward, and saving one role never rewrites another. `account` is text constrained by the core `AiAccount` schema, with `"platform"` its only value until #1181 adds a credential reference.

### Decision 2 — How the selection reaches `resolveModel`

A. Every caller loads its org's selection and passes it in `ctx.selection` (six call sites).
B. The async wrappers (`generateText`, `generateObject`) load it themselves. `stream` stays synchronous, and its one caller (`portal.service.ts`) loads the selection first and passes it.
C. Make `resolveModel` async and load inside it.

| | A | B | C |
|---|---|---|---|
| Call sites changed | 6 | 1 (portal) | every resolve, plus `stream`'s sync contract |
| Keeps attribution known before the first chunk | ✓ | ✓ | ✗ (breaks the sync return) |
| Risk of a caller forgetting | high | none for the five async roles | none |

**Lean: B.** Five roles get the org's choice by construction, and only the streaming agent needs an explicit load, which `streamResponse` already does async work around. Separately, `selection` is pulled out before `...callArgs`, so it can never reach the SDK.

### Decision 3 — Caching the selection

A. No cache: one indexed read of the org's selection rows per AI call.
B. A per-org TTL cache with a generation counter (like `TierService`), cleared on save on the instance that saved, so other instances are stale until the TTL.
C. B plus a fingerprint probe, as #1252 did for tiers.

| | A | B | C |
|---|---|---|---|
| A save visible on every instance | at once | ≤ TTL | ≤ 5 s |
| Cost per AI call | one indexed query (sub-ms) next to a multi-second model call | none on a hit | none on a hit |
| New moving parts | none | a cache | a cache and a probe |

**Lean: A.** A model call dwarfs an indexed read of at most six rows, and the save is then consistent on every instance at once, which a cache would undo. The epic doc leaned toward a short cache; this revises that, since #1252 showed what a cache needs in order to stay fresh. The tier side stays on `TierService`, which #1252 already keeps fresh.

### Decision 4 — API surface

A. `GET /api/organization/ai-models` returns all six roles. `PATCH /api/organization/ai-models` takes a partial map `{role: {modelId, account} | null}`, where `null` resets a role. Everything is applied in one transaction, with one audit entry per role that changed.
B. Per-role `PUT /api/organization/ai-models/:role` and `DELETE …/:role`.

| | A | B |
|---|---|---|
| #1180's one confirmation covering several roles | one atomic request | N requests, which can half-apply |
| Audit granularity | per role either way | per role |
| Route-map entries | 2 | 3 |

**Lean: A.** Saving a selection equal to the role's default is normalised to a reset (the row is deleted), so no row ever restates a default and orgs keep following operator changes.

Each role in GET:
- `role`;
- `default` (an `AiAttribution`-shaped entry);
- `selected` (`{modelId, account}` or `null`);
- `effective` (the entry that will serve);
- `fallback`: `null`, or `{reason: "not_in_plan" | "not_in_install" | "retired"}`;
- `deprecation`: `{retiresOn}` when the effective entry is deprecated;
- `choices`: the tier's entries for the role, with display names.

GET is readable by every member, since members see the section read-only. PATCH needs `ai_model.write`.

### Decision 5 — Validation at save

The save refuses:
- a role that isn't one of the six → 400;
- an account other than `platform` → 400 `AI_MODEL_ACCOUNT_UNSUPPORTED` (#1181 lifts this);
- a model id the install doesn't know, or that is `byoOnly` or retired → 400 `AI_MODEL_NOT_AVAILABLE`;
- a model the tier doesn't allow → 403 `AI_MODEL_NOT_IN_PLAN` (through `EntitlementService.modelEntitled`).

A deprecated, not yet retired model is accepted, with its `retiresOn` in the response.

**Lean: as listed.** Plan refusals are 403s for an entitlement, like toolpacks. Missing permission is checked first, so a member gets a real 403 and not an upgrade prompt (the `toolpacks.router.ts:413` precedent).

### Decision 6 — Attribution

A. Responses carry `model: {modelId, displayName, account}` taken from the call's `AiAttribution`. Portal messages get a nullable `model` jsonb column holding the same snapshot.
B. Store only `modelId` and look up the display name at read time.

**Lean: A.** A snapshot survives the catalog changing or an entry being removed. A message from before this change has `model: null`, as do the rows `notifyJobTerminal` writes. The chart's `d3` block carries the same field, so #1180 can label every AI output.

## Tradeoff comparison

| | D1 table | D2 wrappers load | D3 no cache | D4 GET + PATCH map | D5 refusals | D6 snapshot |
|---|---|---|---|---|---|---|
| Spreads to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| Touches #1180 | — | — | — | contract | codes | labels |
| Touches #1181 | `account` / credential column | — | — | `account` values | account refusal | `account` |

## Recommendation

1. **The table.** Add `organization_ai_models` with `baseColumns`, `organization_id`, `role`, `model_id` and `account`, and a partial unique index on `(organization_id, role) WHERE deleted IS NULL`.
   - Add the core model `OrganizationAiModel` and a repository.
   - The migration has no backfill, since no row means the default.
2. **Loading the selection.**
   - `AiService.generateText` and `generateObject` load the org's selection and the tier's allowed list before resolving.
   - `PortalService.streamResponse` loads them and passes `selection` to `AiService.stream`.
   - `selection` is removed from `callArgs`.
   - An `spreadsheet_interpret` call without an org id uses the default.
3. **No selection cache.** Read the rows on each AI call. The tier comes from `TierService`.
4. **The permission.** Add `ai_model` to `PERMISSION_RESOURCE_TYPES`, with verb `write`, class-only like `org`. Add `ai_model.write` to `CALLER_CAPABILITY_ACTIONS`, `PermissionAction`, `ACTION_MAP` and the refusal copy ("change the org's AI models").
5. **Routes.**
   - `GET /api/organization/ai-models` is open to every member.
   - `PATCH /api/organization/ai-models` takes a partial map in one transaction, with one audit entry per changed role. A save equal to the default resets the role.
   - Both have `@openapi` blocks, registered components and route-map entries (`locks: {none: "org settings; …"}`).
   - Add web `sdk.aiModels.get` / `update` helpers.
6. **What GET reports per role:** `default`, `selected`, `effective`, `fallback` with its reason, `deprecation` with `retiresOn`, and `choices`.
7. **Refusals:**
   - 400 `AI_MODEL_ACCOUNT_UNSUPPORTED`;
   - 400 `AI_MODEL_NOT_AVAILABLE`;
   - 403 `AI_MODEL_NOT_IN_PLAN`;
   - 403 `PERMISSION_DENIED`, checked first.
8. **Audit.** A new action, `org.ai_model.update`, with metadata `{role, from: {modelId, account} | null, to: {modelId, account} | null}`. Add its web summary and filter entry.
9. **Org delete.** An explicit delete in `OrganizationDeleteService.cascade()`, and `organization_ai_models` in the guard's `PURGED` list and case 3.
10. **Attribution.**
    - `model: {modelId, displayName, account}` on the filter-suggest, suggest-transform, both interpret responses and the `d3` block.
    - A nullable `model` jsonb column on `portal_messages`, written by `persistAssistantTurn` on all three paths.
11. **Docs.**
    - `troubleshooting.util.ts` entries for "my model change was refused" and "my model went back to the default".
    - A release note: `kind: none` if nothing shows yet, since #1180 ships the UI.

## Open questions

1. Should a fallback also be logged or audited when first observed, so an operator can see which orgs a downgrade affected? **Lean:** no audit (fallback is computed, not an event). The resolver's existing once-per-org/role/model `ai.selection_not_entitled` log is the operator signal.
2. Should PATCH refuse switching the `agent` role mid-session, or warn? **Lean:** neither. The lost-context warning is #1180's confirmation step. Each portal turn resolves fresh, and the message's `model` column shows the switch.
3. Should the attribution include `provider`, as `AiAttribution` does? **Lean:** no. Display name and account are what the issue asks users to see, and provider stays in logs, so the response doesn't promise more than #1180 renders.
4. Is a seventh role possible later, and does the API need to be open to it? **Lean:** roles come from core's registry and the GET iterates it, so a new role appears with its default and no API change.

## Enterprise-scale considerations

- **Concurrency & correctness.**
  - Two admins saving at once: the partial unique index plus an upsert per role in one transaction means the last write wins per role and never leaves two live rows. Audit records both.
  - No cache means every instance serves a save at once.
  - **Lean:** upsert by `(organization_id, role)` under the index; no locking needed. No job reads or writes selections, so `locks: none`.
- **Accuracy & auditability.** The Activity log is the history of changes, and per-message `model` is the history of what answered. Audit writes stay fail-open, like every other org setting.
  - **Lean:** as is. Usage logs already carry role and model per call (#1172).
- **Failure modes.**
  - A failed selection read in a wrapper: fail to the role default, with a warning, rather than failing the AI call. Falling to the default never costs more than the org's plan, since the default is always allowed.
  - A failed tier read already fails closed to the default via `tierEntriesForRole`.
  - **Lean:** fail open to the default.
- **Scale & unbounded growth.** At most six live rows per org. Soft-deleted rows grow only with resets.
  - **Lean:** no retention purge needed at this volume. Revisit if any automation toggles selections.
- **Multi-tenancy.** The org comes from `getApplicationMetadata`, never the body, and every query filters `organization_id`.
  - **Lean:** an acceptance test with a user in two orgs, each with a different selection.
- **Contract stability.** `account` is explicit now, so #1181 adds credential-backed values without reshaping the table or contract. `choices` and `fallback.reason` leave room for #1181's `byo` reasons.
  - **Lean:** the `account` column is text validated by a core union that #1181 widens.
- **Data lifecycle.** Deleted with the org via the explicit cascade.
  - **Lean:** as recommended. Nothing in this ticket is tied to billing periods.

## What this doesn't decide

- **The Settings UI, confirmation, notices and labels:** #1180. This ticket ships the contract they render.
- **Org credentials, the `byoOnly` reach and same-credential fallback:** #1181. The `account` column and refusal codes are shaped for it.
- **Residency installs defining tier model lists:** #1249. Their orgs can still choose among the catalog's defaults and whatever the seeded tiers allow.
- **Showing past models on old portal messages:** rows from before this change stay `model: null`, with no backfill. The model that served them isn't recorded anywhere reliable.

## Next step

`docs/ORG_MODEL_SETTINGS.spec.md` pins the table, the contracts (GET/PATCH payloads, attribution fields, error codes), the permission vocabulary and the audit action. `docs/ORG_MODEL_SETTINGS.plan.md` slices it, likely in five steps:
1. the core vocabulary and models (permission, audit action, schemas);
2. the table, repository, migration and org-delete;
3. the resolver wiring in the wrappers and portal;
4. the routes and SDK;
5. attribution on the responses and portal messages, plus the docs.
