# Choose which connector types an install offers — Plan

**This plan implements an install-level allowlist of active connector types, in TDD order.** It runs from the setting and its boot refusal, through the seed and one policy check enforced at every create, setup, sync and write path, to the read-only web state and the docs.

Spec: `docs/INSTALL_CONNECTOR_TYPES.spec.md`. Discovery: `docs/INSTALL_CONNECTOR_TYPES.discovery.md`. Issue: #1276. PR: #1361.

There are 7 slices. Each sits behind a green test suite, leaves the repo compilable, and lands as a **commit on `feat/1276-install-connector-types`**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package; never invoke jest directly:

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. write failing tests;
2. make the smallest change that greens them;
3. run the focused tests;
4. run `npm run lint && npm run type-check` in each touched package at the boundary;
5. move to the next slice.

**Sequencing rationale:**
1. The setting is a leaf: everything else reads `ConnectorTypesConfig`.
2. The seed is the only writer of `is_active`. Until it lands, the later slices' integration tests flip the row directly, which is also how they stay independent of env.
3. Capability resolution and the shared flag check are pure, and the write paths already call them, so read-only for records, entities and field mappings arrives here with no new call sites.
4. The policy check at the create, setup, sync and worker paths builds on slice 3's error code and helpers.
5. Connector config, provisioning and the agent context are small consumers of slices 1–3.
6. The web reads `connectorDefinition.isActive` from payloads that already carry it, so it waits only for the API contract to settle.
7. Docs describe the finished behaviour.

---

## Slice 1 — The setting, its parser and the boot refusal

`CONNECTOR_TYPES` is parsed, validated at boot, and rendered by Helm. Nothing reads it yet besides the boot log.

**Files**

- New:
  - `apps/api/src/config/connector-types.config.ts`: `CONNECTOR_SLUGS`, `ConnectorSlug`, `ConnectorTypesConfigError`, `ConnectorTypesConfig.active()` and `.isActive()`.
  - `apps/api/src/__tests__/config/connector-types.config.test.ts`.
  - `release-notes/unreleased/1276-install-connector-types.md`: `kind: feature`, with the spec's sentence.
- Edit:
  - `apps/api/src/environment.ts`: `CONNECTOR_TYPES`.
  - `apps/api/src/constants/api-codes.constants.ts`: `CONNECTOR_TYPES_CONFIG_INVALID` and `CONNECTOR_TYPE_NOT_OFFERED`.
  - `apps/api/src/index.ts`: the boot block after the deploy-mode guard.
  - `deploy/helm/portalai/values.yaml`: `connectors.active: []`, documented.
  - `deploy/helm/portalai/templates/_env.tpl`: `CONNECTOR_TYPES` inside `portalai.configData`.
  - `apps/api/.env.example`: `CONNECTOR_TYPES` and its rules.

**Steps**

1. **Tests** (the spec's config cases, 7): mock `environment` as `deploy-mode.test.ts` does. Run; fail.
2. **Implement** the parser, then the boot block (fatal log with the code, `process.exit(1)`; info log of the set). Green.
3. Check Helm rendering with `helm template deploy/helm/portalai --set 'connectors.active={file-upload,rest-api}' | grep CONNECTOR_TYPES`, and again without the value (no line).
4. Lint and type-check.

**Done when:** the 7 config cases pass, the API boots with the variable unset, and `helm template` renders the variable only when the list is set.

**Risk:** `_env.tpl` is rendered into both the ConfigMap and the hook copy, so a whitespace slip in the template breaks both. Diff the `helm template` output before and after.

---

## Slice 2 — The seed writes `is_active` from the setting

**Files**

- Edit:
  - `apps/api/src/services/seed.service.ts`: the five `isActive` literals become `ConnectorTypesConfig.isActive("<slug>")`.
  - `apps/api/src/scripts/db-upgrade.ts:84`: the comment now says upsert-by-slug.
  - `apps/api/src/__tests__/__integration__/services/seed.service.integration.test.ts`.
  - `apps/api/src/__tests__/services/seed.service.test.ts`, if it pins `isActive: true`.

**Steps**

1. **Tests** (the spec's seed integration cases, 2):
   - with `CONNECTOR_TYPES=file-upload` set for the test, only file-upload is active after `seed()`;
   - a second `seed()` with the variable unset makes all five active.

   Restore the env in `afterEach`. Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** both cases pass and the existing seed tests stay green.

**Risk:** the integration suite seeds once globally. Set and restore the env inside the test, and reseed in `afterAll`, so later suites see all five active.

---

## Slice 3 — Capability resolution reads the type; one flag check for create and edit

An inactive type's connections become read-only wherever writes are already checked: records, entities, field mappings and the agent's write tools. Create and edit share one check for flags above the type's limits.

**Files**

- New:
  - `apps/api/src/services/connector-type-policy.service.ts`: `assertActive` and `assertSlugActive`.
  - `apps/api/src/__tests__/services/connector-type-policy.service.test.ts`.
- Edit:
  - `apps/api/src/utils/resolve-capabilities.util.ts`:
    - `resolveCapabilities` takes `isActive`;
    - `assertWriteCapability` loads the definition (inactive → 409, else ceiling and flags → 422);
    - new `assertFlagsWithinCeiling`.
  - `apps/api/src/routes/connector-instance.router.ts`:
    - PATCH's four inline checks (1790-1830) become `assertFlagsWithinCeiling`;
    - POST calls it before the inherit spread (941).
  - `apps/api/src/tools/connector-entity-create.tool.ts`: an inactive type's failure carries the policy message.
  - Tests:
    - `apps/api/src/__tests__/utils/resolve-capabilities.util.test.ts`;
    - `apps/api/src/__tests__/__integration__/routes/connector-instance.router.integration.test.ts`;
    - `apps/api/src/__tests__/tools/entity-record-create.tool.test.ts`.

**Steps**

1. **Tests:**
   - the policy cases (4);
   - the capability cases (8);
   - the tool case (1);
   - the create-route case (1): POST rest-api with `write: true` → 400, nothing created, and PATCH's existing refusals still pass.

   Run; fail.
2. **Implement.**
   - Every caller of `resolveCapabilities` already loads the full definition row, so widening the parameter type is enough. Type-check finds any that don't.
3. Green, then lint and type-check.

**Done when:** the 14 cases pass and the existing capability, station-capability and write-route suites stay green.

**Risk:**
- `assertWriteCapability` gains a definition lookup on every write: one indexed read per request, acceptable.
- A test fixture that creates a REST instance with `write: true` through POST now gets a 400. Fix such fixtures to insert through the repository, or to use a writable type.

---

## Slice 4 — Enforce the policy at create, setup, sync and the worker

**Files**

- Edit:
  - `apps/api/src/routes/connector-instance.router.ts`: POST (after the definition load at 892-912) and PATCH (1793).
  - `apps/api/src/services/layout-plan-draft.service.ts:184`.
  - `apps/api/src/routes/file-uploads.router.ts`: presign, confirm, parse.
  - `apps/api/src/routes/google-sheets-connector.router.ts`: authorize, callback, select-sheet.
  - `apps/api/src/routes/microsoft-excel-connector.router.ts`: authorize, callback, workbooks, select-workbook.
  - `apps/api/src/routes/api-endpoints.router.ts`: `requireRestApiInstance` when `verb === "write"`.
  - `apps/api/src/routes/connector-instance-layout-plans.router.ts`: write routes.
  - `apps/api/src/services/sync.service.ts`: `resolveAdapter`, which covers sync, eligibility and test-connection.
  - `apps/api/src/services/wide-table-resync.service.ts:81`: skip an inactive type.
  - `apps/api/src/queues/processors/connector-sync.processor.ts:176`: `UnrecoverableError`.
- New: `apps/api/src/__tests__/__integration__/routes/connector-type-policy.integration.test.ts`.
- Edit (tests):
  - `apps/api/src/__tests__/queues/processors/connector-sync.processor.test.ts`;
  - `apps/api/src/__tests__/__integration__/services/wide-table-resync.service.integration.test.ts`.

**Steps**

1. **Tests:**
   - the policy integration cases (15). Deactivate with a repository update in `beforeEach`, and reactivate in `afterEach`.
   - the processor case (1) and the re-sync case (1).

   Run; fail.
2. **Implement** each call site, after the existing 404 and permission checks so unreadable objects still answer 404. Green.
3. Lint and type-check.

**Done when:**
- the 17 cases pass;
- `DELETE` and every read route stay open;
- re-activating restores sync and writes with the stored flags unchanged.

**Risk:**
- The OAuth callback is a browser redirect: a 409 there must land on the workflow's existing error handling, not a raw JSON page. Check how the callback reports today's errors and refuse the same way.
- This is the largest slice. If it reviews heavily, split routes (create and setup) from sync and the worker into two commits.

---

## Slice 5 — Connector config, provisioning and the agent context

**Files**

- Edit:
  - `apps/api/src/services/connector-config.service.ts`: `google: null` while `google-sheets` is inactive.
  - `apps/api/src/services/application.service.ts:960`: a missing or inactive sandbox → no Sandbox instance and no Playground attach.
  - `apps/api/src/prompts/system.prompt.ts`: `ConnectorInstanceContext.active` and the read-only line.
  - `apps/api/src/services/portal.service.ts:2266`: fill `active`; `writable` via `resolveCapabilities`.
  - Tests:
    - `apps/api/src/__tests__/services/connector-config.service.test.ts`;
    - `apps/api/src/__tests__/__integration__/services/provisioned-stations.integration.test.ts`;
    - `apps/api/src/__tests__/prompts/system.prompt.test.ts`.

**Steps**

1. **Tests:** config (2), provisioning (1), prompt (2). Run; fail.
2. **Implement.** Green.
3. Lint and type-check. The prompt's stable-prefix budget test must still pass.

**Done when:**
- the 5 cases pass;
- existing provisioning tests (`application.util.ts`, the demo-seed util) stay green with sandbox active.

**Risk:** the system-prompt change sits in the variable part, beside the connection list, never in the cached stable prefix.

---

## Slice 6 — The web: Inactive card, read-only gates and the notice

**Files**

- New:
  - `apps/web/src/utils/connector-type.util.ts`: `TYPE_INACTIVE_REASON` and `isConnectorTypeActive`.
  - `apps/web/src/components/ConnectorTypeInactiveAlert.component.tsx`.
  - Tests: `apps/web/src/__tests__/connector-type.util.test.ts` and `apps/web/src/__tests__/ConnectorTypeInactiveAlert.test.tsx`.
- Edit:
  - `apps/web/src/components/ConnectorDefinition.component.tsx`: the disabled "Inactive" action. Its stories cover active, inactive and no permission.
  - `apps/web/src/views/Connector.view.tsx:186`: the filter default `[]`.
  - `apps/web/src/utils/connector-instance-actions.util.ts`: `isTypeActive`.
  - `apps/web/src/utils/entity-actions.util.ts`, and the record and field-mapping gate helpers: the type reason.
  - Views:
    - `apps/web/src/views/ConnectorInstance.view.tsx`: the notice and `isTypeActive`;
    - `EntityDetail.view.tsx`, `EntityRecordDetail.view.tsx` and `ColumnDefinitionDetail.view.tsx`: pass type-aware write state.
  - Tests:
    - `apps/web/src/__tests__/ConnectorDefinition.test.tsx`;
    - `connector-instance-actions.util.test.ts`;
    - `entity-actions.util.test.ts`.

**Steps**

1. **Tests:** card (4), instance gates (2), entity gates (1), util (3), notice (2). Run; fail.
2. **Implement.**
   - `ColumnDefinitionDetail`'s rows read `fm.connectorEntity?.connectorInstance`. Check whether that include carries `connectorDefinition`.
   - If it doesn't, those rows keep today's gate and the server's 409 is their refusal. Record that on the PR rather than widening the include in this slice.
3. Green, then lint and type-check, including web's guard tests (`action-gate`, `component-axe`).
4. Storybook: product signs off the card's three states and the notice before the smoke walk.

**Done when:**
- the 12 cases pass;
- the guards stay green;
- the stories render.

**Risk:** the card's `disable` gate must render through the suite item's `gate`, never a raw `disabled`, or `action-gate.guard.test.ts` fails.

---

## Slice 7 — Docs and Help

**Files**

- Edit:
  - `deploy/helm/portalai/README.md`: the values table, and "Offering fewer connector types" in the Egress section.
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1:
    - correct line 15;
    - name `CONNECTOR_TYPES` on each connector row and in the SaaS baseline.
  - `packages/core/src/content/faq.util.ts:49`: an install may offer fewer sources.
  - `packages/core/src/content/troubleshooting.util.ts`: the Inactive / paused-connection entry. Name the cause as the install's setting, never a role.
  - `packages/core/src/__tests__/content/help-findability.test.ts` (or wherever it lives): the "connector inactive" alias case.

**Steps**

1. **Test:** the findability case (1). Run; fail.
2. **Implement** the entries and docs. Green.
3. Lint and type-check, `npm run lint:release-notes`, and the doc-pointer and permission-copy guards.

**Done when:**
- the case passes;
- each doc surface in the spec's list is updated;
- the release-notes lint passes.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Setting, boot refusal, Helm, release note | 7 config cases; `helm template` |
| 2 | Seed writes `is_active` | 2 seed integration cases |
| 3 | Type-aware capabilities, the policy, the shared flag check | 14 cases |
| 4 | Enforcement at create, setup, sync and the worker | 17 cases |
| 5 | Picker config, provisioning, agent context | 5 cases |
| 6 | Web card, gates, notice, stories | 12 cases + guards + Storybook sign-off |
| 7 | Helm README, security review, FAQ, troubleshooting | 1 case + doc lints |

58 cases in all, matching the spec.

## Cross-slice notes

- **Testing inactivity:** from slice 3 on, integration tests deactivate a type by updating its `connector_definitions` row, not through the env. That's the same row the seed writes, and it keeps suites independent. Each suite restores the row.
- **`resolveCapabilities`'s wider parameter** is the one type that spans slices. Slice 3 changes it; slices 4–5 only call it.
- **Release note:** added in slice 1, the first slice that changes shipped source.
- **Docs in sync:** `.env.example` and the Helm values arrive with the setting in slice 1; the prose surfaces arrive in slice 7. All are in this PR.
- **Smoke:** needs `CONNECTOR_TYPES` set in `apps/api/.env`, then `npm run db:seed` and an API restart (dev seeds; it doesn't run the upgrade).

## Next step

Implementation starts on this branch with slice 1, tests first, once you've confirmed the plan.
