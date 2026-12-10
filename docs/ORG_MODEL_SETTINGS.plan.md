# Org model settings — Plan

**This plan implements an org's saved AI model choice per role in TDD order:**
- the core vocabulary;
- the table;
- the shared "what serves" function and selection service;
- the resolver wiring;
- the read/save API;
- attribution on every AI output.

Spec: `docs/ORG_MODEL_SETTINGS.spec.md` (cases 1–56). Discovery: `docs/ORG_MODEL_SETTINGS.discovery.md`. Issue: #1179 (epic #1175).

It builds on shipped pieces:
- #1176's install catalog (`ai-catalog.config.ts`);
- #1177's tier `allowedModels` and `AiCallContext.selection`;
- #1252's tier freshness probe.

There are six slices. Each sits behind a green test suite and leaves the repo compilable. They land as commits on `feat/1179-org-model-settings` / PR #1266, one feature in one PR.

Run tests from each package, never jest directly:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice goes:
1. write the failing tests;
2. make the smallest change that turns them green;
3. run them focused;
4. at the boundary, `npm run lint && npm run type-check`, plus `npm run build --workspace=packages/core` whenever core changed, since api and web read core's build;
5. move to the next slice.

Sequencing rationale:
- **Slice 1** is the vocabulary everything else imports: core schemas, the permission and audit names, and the attribution type. It has no behavior yet.
- **Slice 2** adds storage and its delete path, still unread.
- **Slice 3** adds the pure decision (`servingForSelection`) and the service on top of it. The resolver adopts the pure function here so GET and the resolver can never disagree.
- **Slice 4** wires the selection into the AI calls. From this slice on, a saved row changes which model serves.
- **Slice 5** exposes the read/save API, which is what #1180 needs.
- **Slice 6** adds attribution, which touches every AI feature, plus the help docs. It goes last because it's the widest diff and depends on nothing after it.

---

## Slice 1 — Core vocabulary and contracts

Every schema and name later slices import. Nothing reads them yet.

**Files**

- Edit `packages/core/src/registries/ai-model-roles.ts`:
  - `AiAccountSchema`, which replaces the type alias;
  - `AiModelRoleSchema`;
  - `AiModelAttributionSchema`;
  - `toModelAttribution`.
- Edit `packages/core/src/models/permission.model.ts`:
  - `ai_model` in `PERMISSION_RESOURCE_TYPES` and `RESOURCE_CAPABILITIES`;
  - `ai_model.write` in `CALLER_CAPABILITY_ACTIONS`.
- Edit `packages/core/src/models/audit-log.model.ts`: `ai_model.update`.
- Edit `packages/core/src/models/portal-message.model.ts`: optional, nullable `model`.
- New `packages/core/src/contracts/organization-ai-models.contract.ts`, exported from `contracts/index.ts`.
- New `packages/core/src/models/organization-ai-model.model.ts` (schema, model and factory), exported from `models/index.ts`.
- API permission plumbing, kept in lockstep with core so type-check stays green:
  - `"ai_model.write"` in `PermissionAction` (`permission.service.ts`);
  - `ACTION_MAP` (`permission-set.ts`);
  - refusal copy (`permission-refusal.ts`).
- Web: the `ai_model.update` summary in `apps/web/src/utils/audit-summary.util.ts`. It's needed if that map is exhaustive over `AUDIT_ACTIONS`; otherwise it goes in slice 5.
- New `release-notes/unreleased/1179-org-model-settings.md`, `kind: none`. Nothing changes for users until #1180.

**Steps**

1. **Tests (spec cases 1–12, 40).** First the new contract test, then extend `permission.model.test.ts`, `portal-message.model.test.ts` and `ai-model-roles.test.ts`. Then extend the API permission tests so owner and admin seed sets grant `ai_model.write` and member's doesn't. Run them; they fail.
2. **Implement** the schemas and vocabulary. Green.
3. Build core, then lint and type-check across core, api and web. The capability and permission-copy guard tests must stay green.

**Done when:** cases 1–12 and 40 pass, and nothing outside tests uses the new contract yet.

**Risk:**
- `AiAccount` changing from a type alias to an inferred type must leave every `AiAttribution` site compiling.
- An exhaustive `Record<CallerCapabilityAction, …>` or `Record<AuditAction, …>` anywhere fails type-check until it gets an entry. Add each entry in this slice.

---

## Slice 2 — Table, repository, migration, org delete

Storage and its lifecycle, still unread by any AI path.

**Files**

- New `apps/api/src/db/schema/organization-ai-models.table.ts`.
- Edit `schema/index.ts`, `schema/zod.ts` and `schema/type-checks.ts`.
- Edit `portal-messages.table.ts`: add the `model jsonb` column. It lands here so there's one migration.
- New `apps/api/src/db/repositories/organization-ai-models.repository.ts`, registered on `DbService.repository` (`services/db.service.ts`).
- New migration, `npm run db:generate -- --name organization-ai-models` → `drizzle/0151_organization-ai-models.sql`, with `meta/_journal.json` and `meta/0151_snapshot.json` committed together.
- Edit `organization-delete.service.ts`: the explicit delete.
- Edit `organization-delete.service.integration.test.ts`: `PURGED` and case 3.

**Steps**

1. **Tests (cases 41–44, 55).** The new repository integration test and the org-delete extension. Run them; they fail.
2. **Implement** the table, migration, repository (`findByOrganizationId`, `upsertForRole`, `resetRole`) and delete. Apply locally with `npm run db:migrate`. Green.
3. Lint, type-check and `lint:migrations`.

**Done when:** cases 41–44 and 55 pass, and the #802 guard is green with the new table listed.

**Risk:** the drizzle snapshot must be generated from a clean epic baseline. Check `0151` holds only this table and column.

---

## Slice 3 — `servingForSelection` and `AiModelSelectionService`

The pure "what serves" decision, and the service that loads, describes and saves selections. The resolver adopts the pure function now, with no change in behavior.

**Files**

- Edit `apps/api/src/config/ai-catalog.config.ts`: export `servingForSelection`.
- Edit `apps/api/src/services/ai.service.ts`: `servingEntry` delegates to `servingForSelection` and keeps its once-per-org/role/model warning.
- New `apps/api/src/services/ai-model-selection.service.ts`: `forCall`, `describe`, `update`.
- Edit `apps/api/src/constants/api-codes.constants.ts`:
  - `AI_MODEL_ACCOUNT_UNSUPPORTED`
  - `AI_MODEL_NOT_AVAILABLE`
  - `AI_MODEL_NOT_IN_PLAN`
  - `ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`

**Steps**

1. **Tests (cases 13–29).** Extend `ai-catalog.config.test.ts` and add `ai-model-selection.service.test.ts`. Run them; they fail.
2. **Implement.** `update` validates every named role before its transaction and normalises a default selection to a reset. `forCall` fails open to `undefined` with a warning. Green.
3. Run the existing `ai.service.test.ts`: its #1177 selection cases must still pass unchanged. Lint and type-check.

**Done when:** cases 13–29 pass. Nothing calls `forCall` or the service yet.

**Risk:** `servingEntry`'s existing warning test must still see one warning per org/role/model.

---

## Slice 4 — Resolver wiring

From here, a saved row decides which model serves.

**Files**

- Edit `apps/api/src/services/ai.service.ts`:
  - `generateText` and `generateObject` load `forCall` when the caller passed no `selection`;
  - all three wrappers take `selection` out of the SDK call args.
- Edit `apps/api/src/services/portal.service.ts`: `streamResponse` awaits `forCall(organizationId, "agent")` and passes it to `AiService.stream`.

**Steps**

1. **Tests (cases 30–34).** Extend `ai.service.test.ts` and `portal.service.test.ts`. Run them; they fail.
2. **Implement.** Green.
3. Run the full API unit suite, since every AI feature's tests now go through `forCall`. Mock it where a test's DB mock lacks the repository. Lint and type-check.

**Done when:** cases 30–34 pass and the API unit suite is green.

**Risk:** tests that mock `DbService.repository` without `organizationAiModels`. `forCall` fails open, so they keep passing on the default, but they would log the load-failure warning. Where that's noisy, add the repository to the shared mock.

---

## Slice 5 — Routes, SDK, audit

The read/save API #1180 builds on.

**Files**

- New `apps/api/src/routes/organization-ai-models.router.ts`: GET and PATCH, with `@openapi` blocks.
- Edit `apps/api/src/routes/protected.router.ts`: mount at `/organization/ai-models` before `/organization`.
- Edit `apps/api/src/config/swagger.config.ts`: register the GET payload and PATCH body.
- Edit `apps/api/src/__tests__/config/route-authorization.map.ts`: both routes; PATCH with `locks: { none: … }`.
- New `apps/api/src/__tests__/__integration__/routes/organization-ai-models.router.integration.test.ts`.
- New `apps/web/src/api/ai-models.api.ts`.
- Edit `apps/web/src/api/keys.ts` and `api/sdk.ts`.
- New `apps/web/src/__tests__/ai-models.api.test.ts`.
- Edit `apps/web/src/utils/audit-summary.util.ts`, if it wasn't needed in slice 1.

**Steps**

1. **Tests (cases 45–54, 56).** Run them; they fail. The route-map guard also fails until the routes exist and are classified.
2. **Implement** the router: permission first, then parse, then `update`, then one fail-open audit record per change after commit. Then the SDK. Green.
3. Lint and type-check across api and web.

**Done when:**
- cases 45–54 and 56 pass;
- the route-authorization guard is green;
- the routes appear in `/api/docs`.

**Risk:** route shadowing by `PATCH /organization/:id` if the mount order is wrong. Case 46 catches it.

---

## Slice 6 — Attribution everywhere, and the docs

Each AI output names its model and account.

**Files**

- Core contracts: `model` on the filter-suggest and suggest-transform payloads, `models` on both interpret payloads, and an optional `model` on the d3 block (`d3-widget.contract.ts`).
- Edit `apps/api/src/services/portal.service.ts`: `persistAssistantTurn` takes `model`; its three callers pass it; `notifyJobTerminal` writes `null`.
- Edit `curated-view-filter-suggest.ai.ts` and `jsonata-suggest.ai.ts`, and their routes in `curated-view.router.ts` and `connector-instance.router.ts`.
- Edit `spreadsheet-parsing-llm.service.ts`, `classifier.ai.ts` and `adapters/register.ts`: an `onModel` collector.
- Edit both interpret routes (`connector-instance-layout-plans.router.ts`, `layout-plans.router.ts`).
- Edit `visualize-d3.tool.ts`.
- ~~Edit `packages/core/src/content/troubleshooting.util.ts`~~: deferred to #1180. "My AI model change was refused" and "My AI model went back to the default" describe the Settings picker, which #1180 ships; Help says what ships, as #1177 did.

**Steps**

1. **Tests (cases 35–39).** Extend `portal.service.test.ts` and the four AI feature tests. Update the integration tests whose response assertions are strict (filter-suggest, suggest-transform, interpret) to expect the new field. Run them; they fail.
2. **Implement.** Green.
3. Build core. Run the API unit suite and the touched integration files. Run lint and type-check across core, api and web; web fixtures typed against these payloads may need the field.

**Done when:**
- cases 35–39 pass;
- every AI response and stored assistant message carries its model;
- the help search findability test passes with the new troubleshooting entries.

**Risk:** typed web fixtures and stories for these payloads. Run the full root build before pushing, as is required whenever a core model changes.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core schemas, permission and audit names, release note | Cases 1–12 and 40; capability and copy guards |
| 2 | Table, migration 0151, repository, org delete | Cases 41–44 and 55; #802 guard |
| 3 | `servingForSelection`, `AiModelSelectionService`, error codes | Cases 13–29; the #1177 resolver tests unchanged |
| 4 | Selection wired into AI calls | Cases 30–34; full API unit suite |
| 5 | GET/PATCH, SDK, audit | Cases 45–54 and 56; route-map guard |
| 6 | Attribution, troubleshooting docs | Cases 35–39; root build |

## Cross-slice notes

- **Rebuild core after each slice that changes it.** The API and web read `packages/core` from its build.
- **The migration lands once, in slice 2.** It covers the new table and the `portal_messages.model` column together. Commit the journal and snapshot with it.
- **Per-org caching.** No cache is added (spec decision 3), so #1252's probe needs no new hook. If a later ticket adds a per-org selection cache, it must be cleared by the save route and covered across instances.
- **Doc sync in this PR:**
  - `troubleshooting.util.ts` (slice 6);
  - the release note (slice 1);
  - `CLAUDE.md` and the READMEs need no change, since no convention changes.
  - Swagger docs come from the `@openapi` blocks (slice 5).
  - Glossary and FAQ wording on choosing models belongs to #1180, which ships what users see.
- **Security review applies.** The change adds a permission, data access and per-org state, so security is required on the merge gate.

## Next step

Implementation starts on this branch, slice 1 first, once the discovery, spec and plan are confirmed.
