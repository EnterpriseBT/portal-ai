# Org model settings — Spec

**Issue:** [EnterpriseBT/portal-ai#1179](https://github.com/EnterpriseBT/portal-ai/issues/1179) · **Epic:** #1175 · **Discovery:** `docs/ORG_MODEL_SETTINGS.discovery.md` (epic decisions: `docs/AI_MODEL_CONTROL.discovery.md`)

This spec pins the contract for an org's saved AI model choice per role:
- the table;
- the permission and audit vocabulary;
- the read and save API, with what it refuses;
- how the resolver receives the choice and falls back;
- the model attribution every AI response and portal assistant message carries.

## Key decisions (flag for review)

1. **One row per changed role.** `organization_ai_models` holds `(organization_id, role)`, unique among live rows. No row means the role default. Saving the default value resets the role (its row is soft-deleted), so orgs keep following an operator's change of default. No backfill.
2. **The wrappers load the choice.** `AiService.generateText` and `generateObject` load the org's selection themselves. `AiService.stream` stays synchronous, so `PortalService.streamResponse` loads it and passes `selection`. `selection` never reaches the model SDK.
3. **No selection cache.** Each AI call reads at most six indexed rows, so a save applies on every API instance at once. The plan comes from `TierService`, which #1252 keeps fresh within ~5 s.
4. **Fallback is computed, never stored.** One pure function decides what serves for `(role, saved choice, plan list)`, and both the resolver and GET use it, so GET's `effective` is what the next call gets.
5. **A failed selection read serves the role default,** logged at error (the org's saved choice is being ignored, and the GET answers 500 on the same failure); the AI call itself never fails. The default is always allowed on every plan.
6. **Permission and audit names.**
   - The permission is `ai_model.write`: a new class-only resource type, with no migration or backfill. Members are refused by the seed's member policy.
   - GET is open to every member.
   - The audit action is **`ai_model.update`**, following the `resource.verb` naming of `connector.credential.update`. Discovery wrote `org.ai_model.update`; this is the one name that changed.
7. **Attribution is a snapshot,** `{modelId, displayName, account}`, so it survives catalog changes.
   - `provider` stays in logs only.
   - Interpret responses carry a list, since one interpret can make several calls or none.

## Scope

### In scope
- Core:
  - the `ai_model` resource type and `ai_model.write` action;
  - the `ai_model.update` audit action;
  - `AiAccountSchema` and `AiModelAttributionSchema`;
  - the `organization-ai-models` contract;
  - the `model` field on portal messages, the AI response contracts and the d3 block.
- API:
  - the table, repository, migration and org-delete;
  - `AiModelSelectionService`;
  - the resolver wiring;
  - two routes, with their route-map entries and `@openapi` blocks;
  - attribution on every AI response, and the portal message column.
- Web: `sdk.aiModels.get` / `sdk.aiModels.update` with their query keys. No UI; that's #1180.
- Docs: `troubleshooting.util.ts` (a refused change, a fallback) and the release note (`kind: none`).

### Out of scope
- The Settings section, confirmation, notices and labels (#1180).
- Org credentials and `account: "org"` (#1181). This ticket refuses any account but `platform`.
- Residency installs' plan model lists (#1249).
- Backfilling `model` on old portal messages.

## Surface

### Core — `packages/core/src/registries/ai-model-roles.ts`
- `export const AiAccountSchema = z.enum(["platform"]);` and `AiAccount = z.infer<…>`. This replaces the type alias at :106; #1181 widens it.
- `export const AiModelAttributionSchema = z.object({ modelId: z.string().min(1), displayName: z.string().min(1), account: AiAccountSchema })`, with its type `AiModelAttribution`.
- `export function toModelAttribution(a: AiAttribution): AiModelAttribution` picks those three fields.

### Core — permission vocabulary (`packages/core/src/models/permission.model.ts`)
- Add `"ai_model"` to `PERMISSION_RESOURCE_TYPES` (:46). It is not in `DATA_RESOURCE_TYPES`.
- Add to `RESOURCE_CAPABILITIES` (:348): `ai_model: { verbs: ["write"], instanceScope: false, ownership: false }`.
- Add `"ai_model.write"` to `CALLER_CAPABILITY_ACTIONS` (:160).

### Core — audit (`packages/core/src/models/audit-log.model.ts:23`)
- Add `"ai_model.update"`, with metadata `{ role: AiModelRole, from: AiModelSelection | null, to: AiModelSelection | null }`. `null` means the role default.

### Core — `packages/core/src/contracts/organization-ai-models.contract.ts` (new, exported from `contracts/index.ts`)
```ts
AiModelSelectionSchema = z.object({ modelId: z.string().min(1), account: AiAccountSchema }).strict()
AiModelChoiceSchema = z.object({ modelId, displayName, retiresOn: z.string().nullable() })   // ISO date from catalog `deprecated.retiresOn`
AiModelFallbackReasonSchema = z.enum(["not_in_install", "retired", "not_in_plan"])
OrganizationAiModelRoleSchema = z.object({
  role: AiModelRoleSchema, name: z.string(), description: z.string(),
  default: AiModelChoiceSchema,
  selected: AiModelSelectionSchema.nullable(),        // the saved row, as stored
  effective: AiModelChoiceSchema.extend({ account: AiAccountSchema }),
  fallback: z.object({ reason: AiModelFallbackReasonSchema }).nullable(),  // set iff selected && effective ≠ selected
  choices: z.array(AiModelChoiceSchema),               // tierEntriesForRole order: default first
})
OrganizationAiModelsGetResponsePayloadSchema = z.object({ roles: z.array(OrganizationAiModelRoleSchema) })  // AI_MODEL_ROLES order, all six
OrganizationAiModelsPatchRequestBodySchema = z.object({
  selections: z.partialRecord(AiModelRoleSchema, AiModelSelectionSchema.nullable()),
}).strict().refine(b => Object.keys(b.selections).length > 0, "selections must name at least one role")
OrganizationAiModelsPatchResponsePayloadSchema = OrganizationAiModelsGetResponsePayloadSchema
```
If `AI_MODEL_ROLES` has no exported schema yet, add `AiModelRoleSchema = z.enum(AI_MODEL_ROLES)` beside it.

### Core — attribution fields
- `PortalMessageSchema` (`models/portal-message.model.ts:17`): `model: AiModelAttributionSchema.nullable().optional()`. It's optional, so every existing create path still parses.
- `CuratedViewFilterSqlSuggestResponsePayloadSchema` (`curated-view.contract.ts:265`) and `SuggestTransformResponseSchema` (`api-connector.contract.ts:197`) get `model: AiModelAttributionSchema`.
- `InterpretResponsePayloadSchema` (:45) and `LayoutPlanInterpretDraftResponsePayloadSchema` (:205) in `connector-instance-layout-plans.contract.ts` get `models: z.array(AiModelAttributionSchema)`. The list is distinct by `modelId` + `account`, and empty when the interpret made no model call.
- The d3 block content contract (`d3-widget.contract.ts`) gets `model: AiModelAttributionSchema.optional()`. It's optional because charts saved before this have none.

### API — table `apps/api/src/db/schema/organization-ai-models.table.ts` (new)
```ts
organizationAiModels = pgTable("organization_ai_models", {
  ...baseColumns,
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  role: text("role").notNull(),          // AiModelRole, validated by core
  modelId: text("model_id").notNull(),
  account: text("account").notNull(),    // AiAccount, validated by core
}, (t) => [uniqueIndex("organization_ai_models_org_role_unique").on(t.organizationId, t.role).where(sql`deleted IS NULL`)])
```
Register it in `schema/index.ts`, `schema/zod.ts` and `schema/type-checks.ts`, against the core model `OrganizationAiModelSchema` in the new `packages/core/src/models/organization-ai-model.model.ts` (schema, model class and factory).

Add `portal_messages.model jsonb NULL` (`portal-messages.table.ts:18`) as `.$type<AiModelAttribution>()`.

### API — `OrganizationAiModelsRepository` (`db/repositories/organization-ai-models.repository.ts`, new; on `DbService.repository.organizationAiModels`)
- `findByOrganizationId(organizationId, client?) → OrganizationAiModelSelect[]`: live rows only.
- `upsertForRole(organizationId, role, sel: {modelId, account}, actorId, client) → OrganizationAiModelSelect`: one `INSERT … ON CONFLICT (organization_id, role) WHERE deleted IS NULL DO UPDATE`, so it updates the live row or inserts one, and concurrent saves for a role converge on one live row with no retry.
- `resetRole(organizationId, role, actorId, client) → boolean`: soft-deletes the live row, if there is one, and says whether it did.

### API — the decision function (`apps/api/src/config/ai-catalog.config.ts`)
```ts
export function servingForSelection(role: AiModelRole, selection: { modelId: string } | undefined,
  allowedModels: AllowedModels): { entry: AiCatalogEntry; fallback: AiModelFallbackReason | null }
```
- No selection → `{ entry: roleEntry(role), fallback: null }`.
- A selection in `tierEntriesForRole(role, allowedModels)` → that entry, with `fallback: null`.
- Otherwise the default, with a reason checked in this order:
  1. `not_in_install`: no catalog entry has that id, or the entry is `byoOnly`, or it isn't offered for the role;
  2. `retired`: `isRetired(entry)`;
  3. `not_in_plan`: anything else.

`AiService.servingEntry` (`ai.service.ts:606`) calls it, and keeps its once-per-org/role/model warning when `fallback` is set.

### API — `AiModelSelectionService` (`services/ai-model-selection.service.ts`, new)
- **`forCall(organizationId: string | undefined, role) → Promise<AiPlatformSelection | undefined>`**
  - No org id or no row → `undefined`.
  - Otherwise `{ modelId, allowedModels }` from the row and `TierService.resolveTier(org)`.
  - A row on an account other than `"platform"` → `undefined`, plus a warning `ai.selection_account_unsupported` (only the platform's account can serve until #1181; `servingForSelection` reports such a row as `not_in_install`, so `describe` matches). Found by the adversarial walk.
  - The rows and the org are read in parallel. Any throw → `undefined`, plus an error log `ai.selection_load_failed {organizationId, role}`. This is fail-open to the default.
- **`orLoad(selection, organizationId, role)`**: a passed selection wins (`null` means the default); only `undefined` loads one with `forCall`.
- **`describe(organizationId) → Promise<OrganizationAiModelsGetResponsePayload>`**: builds all six roles through `servingForSelection` and `tierEntriesForRole`. A failure to resolve the plan throws; GET doesn't guess.
- **`update(organizationId, selections, actor) → Promise<{ payload, changes: AuditChange[] }>`**
  1. It validates every named role first, and refuses the whole request on the first failure, in role order:
     - an `account` other than `"platform"` → 400 `AI_MODEL_ACCOUNT_UNSUPPORTED` (unreachable from the route until #1181 widens the account enum: the body parse answers `ORGANIZATION_AI_MODELS_INVALID_PAYLOAD` first, and the OpenAPI block says so);
     - an id with no catalog entry, or one that's `byoOnly`, not offered for the role, or retired → 400 `AI_MODEL_NOT_AVAILABLE`;
     - `!EntitlementService.modelEntitled(org, role, id)` → 403 `AI_MODEL_NOT_IN_PLAN`.
  2. It normalises: a selection equal to `roleEntry(role).id` on `platform` becomes `null`.
  3. In one transaction, which first takes a per-org `pg_advisory_xact_lock`, for each role it calls `upsertForRole` (non-null) or `resetRole` (null). The previous value comes from rows read inside the transaction, under the lock, so overlapping saves record a chained history.
  4. `changes` lists only the roles whose stored value changed, each `{role, from, to}`.
  5. It returns `describe(org)` read after commit.

### API — resolver wiring (`apps/api/src/services/ai.service.ts`)
- `generateText` (:754) and `generateObject` (:803):
  - `const selection = await AiModelSelectionService.orLoad(args.selection, organizationId, role)`;
  - `AiCallContext.selection` is `AiPlatformSelection | null | undefined`. A run of several calls loads it once and passes it to each: `LayoutPlanInterpretService.analyze` (through `createInterpretDeps({ selection })`) and `visualize_d3` (once per execute, across its retries). So the run reads the database once and serves one model throughout.
  - then `resolveModel({ role, organizationId, selection })`;
  - destructure `selection` out of `callArgs`.
- `stream` (:656): destructure `selection` out of the args, and pass it to `resolveModel`. It's still synchronous.
- `PortalService.streamResponse` (`portal.service.ts:1392`) awaits `AiModelSelectionService.forCall(organizationId, "agent")` before `AiService.stream` (:1477) and passes it.

### API — routes (`routes/organization-ai-models.router.ts`, new)
- Mounted in `protected.router.ts` as `protectedRouter.use("/organization/ai-models", …)` **before** `/organization` (:78), so `ai-models` is never read as `/:id`.
- **`GET /api/organization/ai-models`**
  - Auth: `getApplicationMetadata`; any member of the org.
  - Returns `200 OrganizationAiModelsGetResponsePayload`.
  - Route map: `kind: read`, by caller org, no `locks` needed.
- **`PATCH /api/organization/ai-models`**
  1. `getApplicationMetadata`.
  2. Then `PermissionService.loadSet(meta)` and `set.check("ai_model.write")`, otherwise `permissionDenied` → 403 `PERMISSION_DENIED`.
  3. Then `safeParse` the body, failing with `invalidPayload(ApiCode.ORGANIZATION_AI_MODELS_INVALID_PAYLOAD, …)` (400).
  4. Then `AiModelSelectionService.update`.
  5. After commit, one `AuditService.record({...auditContextFromRequest(req), action: "ai_model.update", targetType: "organization", targetId: orgId, metadata: change})` per change, fail-open.
  6. Returns `200 OrganizationAiModelsPatchResponsePayload`.

  Route map: `locks: { none: "org AI model settings; no job reads or writes them" }`.
- `@openapi` blocks on both, with `OrganizationAiModelsGetResponsePayload` and `OrganizationAiModelsPatchRequestBody` registered in `swagger.config.ts`.
- New `ApiCode`s (`constants/api-codes.constants.ts`):
  - `AI_MODEL_ACCOUNT_UNSUPPORTED`
  - `AI_MODEL_NOT_AVAILABLE`
  - `AI_MODEL_NOT_IN_PLAN`
  - `ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`
  - `ORGANIZATION_AI_MODELS_UPDATE_FAILED` (a PATCH's 500; the GET's stays `ORGANIZATION_FETCH_FAILED`)
- API permission plumbing:
  - `"ai_model.write"` in `PermissionAction` (`permission.service.ts:43`);
  - `ACTION_MAP` (`permission-set.ts:71`): `{ verb: "write", resourceType: "ai_model" }`;
  - refusal copy (`permission-refusal.ts:23`): `"change the organization's AI models"`.

### API — attribution
- `persistAssistantTurn` (`portal.service.ts:1635`) takes `model: AiModelAttribution | null`. The three callers (:1595 stopped, :1612 normal, :1720 cancelled) pass `toModelAttribution(attribution)` from `streamResponse`. `notifyJobTerminal` (:1273) writes `null`.
- `curated-view-filter-suggest.ai.ts:143` and `jsonata-suggest.ai.ts:78` return `model` with their result, and their routes (`curated-view.router.ts:453`, `connector-instance.router.ts:1274`) add it to the payload.
- `createInterpretDeps` (`spreadsheet-parsing-llm.service.ts:67`) accepts `onModel?: (a: AiAttribution) => void`, and `LayoutPlanInterpretService.analyze` returns `{ plan, models }`, the distinct models its calls ran on. Both interpret routes return `models`. The REST connector's column classifier (`classifier.ai.ts`) is left out: its route's response has no model field, so nothing would carry the value.
- `visualize-d3.tool.ts` adds `model` to both `type: "d3"` returns (:209, :218).

### Org delete
- `OrganizationDeleteService.cascade()` (`organization-delete.service.ts:145`) deletes `organizationAiModels` by org id, beside `organizationToolpacks` (:270).
- The #802 guard (`organization-delete.service.integration.test.ts:182`) lists `"organization_ai_models"` in `PURGED` (:188) and in case 3 (:132).

### Web
- `apps/web/src/api/ai-models.api.ts` (new): `useAuthQuery` GET and `useAuthMutation` PATCH. Following the per-call invalidation rule (#970/#985), it exports `aiModelSaveKeys()` (the settings and the activity log, since a save writes `ai_model.update` entries), which a save passes as its call's `invalidate`; a 403 refetches the settings and the caller's capabilities (`onPermissionDenied`).
- Query keys go in `api/keys.ts`, and the SDK wiring in `api/sdk.ts`.

## Migration

- `npm run db:generate -- --name organization-ai-models` produces `0151_organization-ai-models.sql`. It creates the table and its partial unique index, and runs `ALTER TABLE portal_messages ADD COLUMN model jsonb`. It's additive, so `lint:migrations` passes.
- Commit the `.sql` with `meta/_journal.json` and `meta/0151_snapshot.json`.
- There's no backfill (no row means default; old messages stay `null`).

## Seed

No change. The seed's owner and admin policies already grant `* *`, and the member policy only covers `DATA_RESOURCE_TYPES`.

## TDD test plan

Run from each package with `npm run test:unit` / `npm run test:integration` (`-- --testPathPattern <file>` to focus), never raw jest.

### Core (`packages/core`)
- **`__tests__/contracts/organization-ai-models.contract.test.ts`** (new), 7 cases:
  1. The PATCH body accepts one role, several roles, and `null`.
  2. It refuses an empty `selections`.
  3. It refuses an unknown role key.
  4. It refuses an unknown top-level key (strict).
  5. It refuses `account: "org"`.
  6. It refuses an empty `modelId`.
  7. The GET payload parses a sample with a fallback, and with none.
- **`__tests__/models/permission.model.test.ts`** (extend), 2 cases:
  8. `ai_model` is a resource type with only `write`, class-only.
  9. `ai_model.write` is a caller capability, and `ai_model` is not in `DATA_RESOURCE_TYPES`.
- **Model and attribution** (extend `portal-message.model.test.ts`, `ai-model-roles.test.ts`), 3 cases:
  10. A portal message parses with no `model`, `model: null`, and a snapshot.
  11. `toModelAttribution` keeps exactly `modelId`, `displayName` and `account`.
  12. `ai_model.update` is in `AUDIT_ACTIONS`.

### API unit (`apps/api`)
- **`__tests__/config/ai-catalog.config.test.ts`** (extend; `servingForSelection`), 6 cases:
  13. No selection serves the default with no fallback.
  14. An allowed selection serves itself.
  15. An unknown id serves the default with `not_in_install`.
  16. A `byoOnly` id falls back with `not_in_install`.
  17. A retired entry falls back with `retired`.
  18. A catalog entry not on the plan falls back with `not_in_plan`.
- **`__tests__/services/ai-model-selection.service.test.ts`** (new; repo, tier and entitlement mocked), 11 cases:
  19. `forCall` with no org id → `undefined`, and no DB read.
  20. `forCall` with no row → `undefined`.
  21. `forCall` with a row → `{modelId, allowedModels}` from the row and the tier.
  22. `forCall` when the repo throws → `undefined`, plus one error log.
  23. `describe` returns all six roles in order, with defaults and choices.
  24. `describe` gives `effective` and `fallback` from `servingForSelection` after a downgrade.
  25. `update` refuses an `org` account (400), and writes nothing.
  26. `update` refuses an unknown or retired id (400 `AI_MODEL_NOT_AVAILABLE`).
  27. `update` refuses a model not in the plan (403), and writes nothing when the other roles named are valid.
  28. `update` turns a selection equal to the default into a reset.
  29. `changes` omit roles whose stored value didn't change, and carry `from`/`to`.
- **`__tests__/services/ai.service.test.ts`** (extend), 4 cases:
  30. `generateObject` with an org whose row selects an allowed model serves it, and the attribution names it.
  31. The same for `generateText`.
  32. `stream` serves the `selection` it is passed, and the SDK args never contain `selection`.
  33. A failed selection load serves the default, and the call succeeds.
- **`__tests__/services/portal.service.test.ts`** (extend), 2 cases:
  34. `streamResponse` passes the org's agent selection to `AiService.stream`.
  35. The stored assistant message has `model` set on the normal, stopped and cancelled paths.
- **Attribution in responses** (extend `curated-view-filter-suggest.ai.test.ts`, `jsonata-suggest.ai.test.ts`, `spreadsheet-parsing-llm.service.test.ts`, `visualize-d3.tool.test.ts`), 4 cases:
  36. The filter suggester returns `model`.
  37. The transform suggester returns `model`.
  38. The interpret deps report each call through `onModel`.
  39. The d3 block carries `model`.
- **Permission plumbing** (extend `permission-set` / `permission.service` tests), 1 case:
  40. Owner and admin seed sets grant `ai_model.write`, and member's doesn't.

### API integration (`apps/api`, `__tests__/__integration__/`)
- **`db/repositories/organization-ai-models.repository.integration.test.ts`** (new), 4 cases:
  41. Upsert inserts, then updates in place, leaving one live row.
  42. Reset soft-deletes, and a later upsert inserts a new live row.
  43. Two orgs' rows are independent.
  44. The partial unique index refuses a second live row for the same role.
- **`routes/organization-ai-models.router.integration.test.ts`** (new), 10 cases:
  45. GET as a member returns six roles, all on their defaults, for a new org.
  46. PATCH as owner saves an allowed model; GET shows it as `selected` and `effective`.
  47. PATCH as a member → 403 `PERMISSION_DENIED`, and nothing is written.
  48. A model outside the plan → 403 `AI_MODEL_NOT_IN_PLAN`.
  49. An id the install doesn't know → 400 `AI_MODEL_NOT_AVAILABLE`.
  50. A malformed body → 400 `ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`.
  51. After moving the org to a plan without the model, GET shows `fallback: not_in_plan` and the default as `effective`. Moving back restores `effective` with no new save.
  52. A user in two orgs sees and changes only the active org's selection.
  53. A change writes one `ai_model.update` audit row per changed role, with role, from, to and actor; resaving the same value writes none.
  54. `null` resets the role, and saving the default value also resets it (no live row).
- **`services/organization-delete.service.integration.test.ts`** (extend), 1 case:
  55. Deleting an org removes its `organization_ai_models` rows. The guard lists the table in `PURGED`.
- **Route map** (`route-authorization.map.ts`): both routes classified; the existing guard test fails without them, so there are no new cases.

### Web (`apps/web`)
- **`__tests__/ai-models.api.test.ts`** (new), 1 case:
  56. A save's `aiModelSaveKeys()` prefix-matches the ai-models query.

**Totals ≈ 56 cases:** 12 core, 28 API unit, 15 API integration, 1 web. The migration has no test of its own; the integration suite runs it.

## Acceptance criteria

- [ ] An org's saved choice applies only to that org's AI calls; a user in two orgs gets each org's own choice.
- [ ] A user without `ai_model.write` is refused server-side (403 `PERMISSION_DENIED`), and nothing is written.
- [ ] A choice the install doesn't offer, or the plan doesn't include, is refused (400 / 403); a valid choice saves.
- [ ] After a downgrade removes the choice, AI calls for that role keep working on the default, and GET shows `fallback` with its reason. Re-upgrading restores the saved choice with no new save.
- [ ] An org that never saved a choice uses each role's current default, and follows it when the operator changes it.
- [ ] Every change appears in the Activity log as `ai_model.update`, with the role, old and new model and account, and the actor.
- [ ] Every AI feature's response, and every stored portal assistant message, names the model that produced it and its account.
- [ ] Deleting the org removes its selections.
- [ ] Each selection stores its account explicitly; no role changes account unless its selection is saved.

## Risks & rollback

- **The resolver serves the wrong model.** The same pure function feeds the resolver and GET (cases 13–18, 51), so what Settings shows is what serves. Fail mode: a failed selection read serves the default, which is fail-open on availability and never costs more than the plan allows.
- **A cost increase from the selection read.** One indexed query per AI call, at most six rows; negligible next to a model call. Detected through the existing per-call latency logs.
- **Route shadowing.** Mounting after `/organization` would make `PATCH /organization/ai-models` hit `PATCH /organization/:id`. Pinned by mount order and integration case 46.
- **Permission drift between core, `ACTION_MAP` and the seed.** Cases 8, 9 and 40, plus the existing capability guard tests.
- **Rollback.** Revert the PR. The migration is additive; the table and column can stay unused.

## Files touched

- **Core**
  - Edit:
    - `registries/ai-model-roles.ts`
    - `models/permission.model.ts`
    - `models/audit-log.model.ts`
    - `models/portal-message.model.ts`
    - `contracts/{curated-view,api-connector,connector-instance-layout-plans,d3-widget}.contract.ts`
    - `contracts/index.ts`
    - `models/index.ts`
  - New:
    - `contracts/organization-ai-models.contract.ts`
    - `models/organization-ai-model.model.ts`
  - Tests as listed.
- **API**
  - New:
    - `db/schema/organization-ai-models.table.ts`
    - `db/repositories/organization-ai-models.repository.ts`
    - `services/ai-model-selection.service.ts`
    - `routes/organization-ai-models.router.ts`
    - `drizzle/0151_organization-ai-models.sql` and its meta files
  - Edit:
    - `db/schema/{index,zod,type-checks,portal-messages.table}.ts`
    - `services/db.service.ts`
    - `config/ai-catalog.config.ts`
    - `services/ai.service.ts`
    - `services/portal.service.ts`
    - `services/{curated-view-filter-suggest.ai,spreadsheet-parsing-llm.service}.ts`
    - `adapters/rest-api/{jsonata-suggest.ai,classifier.ai}.ts`
    - `adapters/register.ts`
    - `tools/visualize-d3.tool.ts`
    - `routes/{protected,curated-view,connector-instance,connector-instance-layout-plans,layout-plans}.router.ts`
    - `services/{permission.service,permission-set,permission-refusal,organization-delete.service}.ts`
    - `constants/api-codes.constants.ts`
    - `config/swagger.config.ts`
    - `__tests__/config/route-authorization.map.ts`
- **Web**
  - New: `api/ai-models.api.ts`
  - Edit: `api/keys.ts`, `api/sdk.ts`, `utils/audit-summary.util.ts` (the `ai_model.update` summary)
- **Docs**
  - `packages/core/src/content/troubleshooting.util.ts` (two entries)
  - `release-notes/unreleased/1179-org-model-settings.md` (`kind: none`)

## Next step

`docs/ORG_MODEL_SETTINGS.plan.md` slices this into about six TDD commits on this branch:
1. the core vocabulary and contracts;
2. the table, repository, migration and org-delete;
3. `servingForSelection` and `AiModelSelectionService`;
4. the resolver wiring in the wrappers and portal;
5. the routes, SDK and audit;
6. attribution on the responses and portal messages, with the docs.
