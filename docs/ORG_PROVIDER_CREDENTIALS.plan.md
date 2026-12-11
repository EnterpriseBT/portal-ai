# Org provider credentials — Plan

**TDD-sequenced implementation of org-saved provider credentials. The order is:**
1. crypto hardening;
2. the credential store;
3. org clients and the key test;
4. the credential routes;
5. selections on the org's account, with failing closed;
6. billing per role;
7. the Settings wiring;
8. docs.

Spec: `docs/ORG_PROVIDER_CREDENTIALS.spec.md`. Discovery: `docs/ORG_PROVIDER_CREDENTIALS.discovery.md`. Issue: #1181 (epic #1175). Builds on the epic's shipped children:
- #1176: the catalog, provider adapters, BYO policy and capability probe;
- #1177: `byoModelCredentials` on tiers;
- #1179 and #1180: selections and the AI models section;
- #1178: the credential components.

Eight slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1181-org-provider-credentials`**, one PR into `epic/ai-model-control` (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly — `feedback_use_npm_test_scripts`):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
cd apps/web && npm run test:unit -- --testPathPattern <pattern>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run them focused.
4. At the boundary, run `npm run lint && npm run type-check`, plus `npm run build` in `packages/core` after any core change. Web and site fixtures type against core's dist (`feedback_core_model_change_run_full_build`).
5. Start the next slice.

Sequencing rationale:
- **Slice 1:** the crypto changes are a leaf. Every later slice stores secrets through them.
- **Slice 2:** the store (contracts, model, table, migration, repository and org-delete purge) comes before anything reads a credential.
- **Slice 3:** org clients, redaction and the key and role tests come before the routes, which call them on save.
- **Slice 4:** RBAC and the credential routes use slices 2–3; selections can't name a credential until one can be saved.
- **Slice 5:** the account widening lands here, together with the resolution that serves it. Widening `AiAccountSchema` earlier would let an `org` row exist with nothing to serve it. The leak and isolation tests need routes and resolution, so they live here.
- **Slice 6:** billing reads the account from slice 5.
- **Slice 7:** the web wiring is last among the code, since it consumes every route.
- **Slice 8:** docs that describe the finished behaviour.

---

## Slice 1 — Crypto: AAD and a key ring

`crypto.util.ts` gains optional AAD and decrypt-by-version. Existing callers and blobs are unchanged. This is the first slice that changes shipped source, so it carries the release note.

**Files**

- Edit: `apps/api/src/utils/crypto.util.ts`: `CryptoOptions`, `CredentialDecryptError`, the key ring (spec, "crypto.util.ts").
- Edit: `apps/api/src/environment.ts`: `ENCRYPTION_KEY_VERSION`, `ENCRYPTION_KEYS_PREVIOUS`; boot validation.
- Edit: `apps/api/.env.example`, `deploy/helm/portalai/{values.yaml,values.schema.json,README.md,templates/_env.tpl}`: the two vars, with `ENCRYPTION_KEYS_PREVIOUS` as a Secret. Run `node scripts/check-helm.mjs`.
- Edit: the egress-parity classification (`apps/api/src/__tests__/subprocessor-egress-parity.test.ts`): both vars are secrets, not egress.
- New: `release-notes/unreleased/1181-own-provider-accounts.md`, `kind: feature`: "Organizations on Plus and above can run AI features on their own provider account, such as their own Anthropic, OpenAI, Bedrock, Azure OpenAI or Vertex AI account."

**Steps**

1. **Tests (spec, API unit: `crypto.util.test.ts`, 7 cases).**
   - Round trip with AAD.
   - Wrong AAD and missing AAD throw `aad_mismatch`.
   - A stored v1 blob without AAD decrypts.
   - A blob written under a previous key decrypts by `v`.
   - An unknown `v` throws `unknown_key_version`.
   - Boot refuses a short key and a duplicate version.

   Run; fail.
2. **Implement.** Encrypt writes `v = ENCRYPTION_KEY_VERSION` and `aad: true` when given AAD. Decrypt chooses the key by `v` and sets AAD only when the payload says so, else refuses an `opts.aad` caller. Green.
3. Run the existing toolpack and connector-instance repository tests unchanged; they still pass. Then lint, type-check and `lint:release-notes`.

**Done when:** the 7 cases pass and every existing encrypt/decrypt caller is untouched.

**Risk:** a stored blob without `v` (none expected; the util always wrote `v:1`). Treat a missing `v` as 1.

---

## Slice 2 — The credential store

Contracts, model, table, migration and repository, plus the org-delete purge. Nothing reads a credential for a call yet.

**Files**

- New: `packages/core/src/contracts/ai-credentials.contract.ts` (spec, "ai-credentials.contract.ts"). Export it from `contracts/index.ts`.
- New: `packages/core/src/models/organization-ai-credential.model.ts`. Export it from `models/index.ts`.
- New: `apps/api/src/db/schema/organization-ai-credentials.table.ts`. Edit `schema/index.ts`, `zod.ts` and `type-checks.ts`.
- Edit: `apps/api/src/db/schema/organization-ai-models.table.ts`: `credentialId` column and the check constraint.
- New: the migration `npm run db:generate -- --name organization-ai-credentials`. Commit the `.sql`, `_journal.json` and the snapshot together.
- New: `apps/api/src/db/repositories/organization-ai-credentials.repository.ts`. Register it in `repositories/index.ts`.
- Edit: `apps/api/src/services/organization-delete.service.ts`: hard-delete after `organization_ai_models`. Cache eviction is added in slice 3.

**Steps**

1. **Tests.**
   - Spec core `ai-credentials.contract.test.ts`, 10 cases.
   - Spec API integration `organization-ai-credentials.repository.integration.test.ts`, 4 cases:
     - a copied row fails AAD;
     - the poison row lists as `undecryptable`;
     - `markRejected` ignores a stale version;
     - the FK and check constraint hold.
   - `organization-delete.service.integration.test.ts`: credentials purged, `PURGED` gains the table (1 case).

   Run; fail.
2. **Implement** the contract, model, table and migration (`npm run db:migrate` locally), then the repository. AAD is `org:<orgId>|credential:<id>` with the id pre-generated. The key hint is derived per provider. Green.
3. `npm run build` in core; lint, type-check, `lint:migrations`.

**Done when:** 15 cases pass, the migration applies on a fresh database, and the guard test lists the table.

**Risk:** the check constraint on `organization_ai_models` must hold for existing rows. All are `account = 'platform'` with a null `credential_id`, which the migration doesn't change.

---

## Slice 3 — Org clients, redaction and the save-time tests

Builds clients from a credential without touching the shared registry, scrubs secrets from errors, and maps test calls to fixed causes. Covered by unit tests; no route calls them yet.

**Files**

- New: `apps/api/src/services/ai-providers/org-client-cache.ts` (spec, "OrgClientCache").
- New: `apps/api/src/utils/secret-redaction.util.ts`.
- New: `apps/api/src/services/ai-credential-test.service.ts`: `testKey`, `testRole`.
- Edit: `apps/api/src/config/ai-catalog.config.ts`: `orgEntriesForRole`, plus a by-provider helper `orgEntriesForProvider` used by `testKey`.
- Edit: `organization-delete.service.ts`: `OrgClientCache.evict` per purged id.

**Steps**

1. **Tests.**
   - Spec API unit `org-client-cache.test.ts`, 8 cases.
   - `secret-redaction.util.test.ts`, 5 cases.
   - `ai-credential-test.service.test.ts`, 7 cases, using the stub endpoint (`__tests__/services/ai-providers/stub-endpoint.ts`) for each provider status.
   - `ai-catalog.config.test.ts`: `orgEntriesForRole` (the 1 case from the spec's 9).

   Run; fail.
2. **Implement.**
   - The LRU on a `Map`.
   - `syntheticEnv` and `withOverrides` per connection type.
   - A guard that `OrgClientCache` never writes the registry's map: assert via `ProviderRegistry`'s test hook, or by checking map size before and after.
   - The redactor, covering substrings ≥ 8 characters.
   - Cause mapping from `classify`'s inputs.

   Green.
3. Lint and type-check.

**Done when:** 21 cases pass and two orgs' clients for one provider are distinct objects with distinct keys.

**Risk:** the Vertex adapter reads its key file from an env var name. `syntheticEnv` must map `credentialsJsonEnv` (or a fixed name the override sets) and must never fall back to ADC on an org client. Add one case asserting an org Vertex client with no JSON throws rather than using ADC.

---

## Slice 4 — RBAC, entitlement and the credential routes

`ai_credential.manage`, the entitlement and policy checks, and `GET/POST/PUT/DELETE /api/organization/ai-credentials` with the save-time test.

**Files**

- Edit: `packages/core/src/models/permission.model.ts`: resource, capability and caller action (spec, "RBAC").
- Edit: `apps/api/src/services/permission.service.ts`, `permission-refusal.ts`: the action and its copy.
- Edit: `apps/api/src/services/entitlement.service.ts`: `byoModelCredentialsEntitled(orgId)`, fail-closed like `customRbacEntitled`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: the nine `AI_CREDENTIAL_*` codes.
- New: `apps/api/src/routes/organization-ai-credentials.router.ts`. Mount it in `protected.router.ts`. Add components to `config/swagger.config.ts` and entries to `__tests__/config/route-authorization.map.ts` (`locks: none — org settings, no job scope`).
- Edit: `apps/api/src/__tests__/services/permission-set.test.ts`: owner and admin hold it; member doesn't.

**Steps**

1. **Tests.**
   - Spec core `permission.model.test.ts`, 2 cases.
   - Spec API integration `organization-ai-credentials.router.integration.test.ts`, 14 cases. Replace's role re-test covers the "no roles yet" path here; the path with roles is completed in slice 5.

   Run; fail.
2. **Implement** the routes.
   - Ordered checks: entitlement → policy → limit → name, then the test call outside the lock.
   - The write under the org advisory lock re-checks the version.
   - Audit entries carry no secret.
   - `OrgClientCache.evict` on Replace and delete.

   Green.
3. `npm run build` in core; lint, type-check. The route-map guard passes.

**Done when:** 16 cases pass, a member gets 403, and another org's id gets 404.

**Risk:** the 409 for a credential in use needs `organization_ai_models.credential_id`, which exists from slice 2. Its "in use" test inserts a selection row directly, since PATCH can't name a credential until slice 5. Note that in the test.

---

## Slice 5 — Selections on the org's account

Widens the account, serves org selections through `OrgClientCache`, fails closed, marks rejections, and proves no leak and no cross-org reuse.

**Files**

- Edit: `packages/core/src/registries/ai-model-roles.ts`: `AiAccountSchema` gains `"org"`; attribution gains `accountName`.
- Edit: `packages/core/src/contracts/organization-ai-models.contract.ts`: selection refine, role fields, `credential_unavailable`, `orgChoices`.
- Edit: `apps/api/src/config/ai-catalog.config.ts`: `servingForSelection`'s `OrgAccountContext` and `failClosed`.
- Edit: `apps/api/src/services/ai.service.ts`:
  - `AiOrgSelection`;
  - the two new `AiCallErrorKind`s and their messages;
  - the org path in `resolveModel` and `classify`;
  - `markRejected` fire-and-forget;
  - `credentialId` on `ai.usage`.
- Edit: `apps/api/src/services/ai-model-selection.service.ts`:
  - `forCall` (an org row's read failure throws);
  - `assertSelectable` for `org`;
  - `update` runs `testRole` per moved role before the transaction;
  - `describe`;
  - `accountFor` (used in slice 6, added here with its tests).
- Edit: `apps/api/src/routes/organization-ai-models.router.ts`: requires `ai_credential.manage` for org-account changes.
- Edit: `api-codes.constants.ts`: remove `AI_MODEL_ACCOUNT_UNSUPPORTED` and its mentions.
- Edit: `apps/web/src/utils/ai-account-name.util.ts` and the attribution label, so web still type-checks with the widened enum. It shows `accountName` for `org`.

**Steps**

1. **Tests.**
   - Spec core `organization-ai-models.contract.test.ts`, 4 cases, and `ai-model-roles.test.ts`, 1 case.
   - API unit `ai-catalog.config.test.ts`, the other 8 cases; `ai.service.test.ts`, 7 cases; `ai-model-selection.service.test.ts`, 6 cases.
   - API integration `organization-ai-models.router.integration.test.ts`, 4 cases; `org-credential-isolation.integration.test.ts`, 2 cases; `secret-leak.integration.test.ts`, 1 case.
   - Web: an `ai-account-name.util` case for `org`.

   Run; fail.
2. **Implement** in that order: core, catalog, service, selection service, router. Then complete slice 4's Replace path, which re-tests the roles on the credential. Green.
3. `npm run build` in core; lint, type-check in every package (web and site fixtures type against the widened enum).

**Done when:** 33 cases pass, org calls run on the org's key, every fail-closed rule throws its kind, and the planted key appears nowhere.

**Risk:** this is the largest slice. If review wants it smaller, split it at "resolution + fail closed" versus "selection writes + leak and isolation tests". Both halves stay green on their own, because the PATCH stays refused for `org` until the second half.

---

## Slice 6 — Billing per role

The agent's daily cap and the visualize units read each role's account.

**Files**

- Edit: `apps/api/src/services/agent-turn-ceiling.service.ts`: skip `perDay` when `accountFor(org, "agent") === "org"`.
- Edit: `apps/api/src/services/cost-gate.service.ts`: `CostResolver` gains `ctx`, and `resolveCallCost(toolName, input, ctx)`.
- Edit: `apps/api/src/services/tools.service.ts`: the visualize resolver uses `accountFor(org, "chart_codegen")`.
- Edit: existing resolver registrations, to ignore `ctx` (type change only).

**Steps**

1. **Tests.** Spec API unit `agent-turn-ceiling.service.test.ts`, 3 cases; the visualize and cost-gate cases, 4. Run; fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** 7 cases pass. A read failure keeps the caps and the 80 units.

**Risk:** none beyond the signature change, which type-check sweeps.

---

## Slice 7 — Settings: Provider accounts

Wires the #1178 components to the routes, with per-provider key fields and the org account in the pickers.

**Files**

- New: `apps/web/src/api/ai-credentials.api.ts`. Edit `api/sdk.ts` and `api/keys.ts`.
- New: `apps/web/src/utils/use-byo-model-credentials-entitled.util.ts`.
- Edit:
  - `components/AiModelsSection.component.tsx`: the subsection, gated by `can("ai_credential.manage")`;
  - `AiProviderAccounts.component.tsx`;
  - `AiCredentialKeyDialog.component.tsx`: the core schema, per-provider fields, Vertex file input;
  - `AiCredentialUseForDialog.component.tsx`;
  - `AiModelPicker.component.tsx`, `AiModelRoleRow.component.tsx`: `orgChoices`, the account selector, the fail-closed notice;
  - `utils/ai-models-view.util.ts`.
- Edit: the stories and `stories/ai-models-fixtures.ts`.
- Any new styling goes in both theme JSONs.

**Steps**

1. **Tests.** Spec web `AiCredentialKeyDialog.test.tsx`, 6; `AiModelsSection.integration.test.tsx`, 6; picker and row tests, 4; `ai-credentials.api.test.ts`, 3. Every component test calls `expectNoAxeViolations`. Run; fail.
2. **Implement** the pure UI components first, then the container. Mutations invalidate through their `invalidate` option, never `invalidateQueries` in a per-call callback. Green.
3. Lint and type-check, then `npm run build` and `npm run lint:web-bundle`. If the budget fails and the code is confirmed Settings-only, raise the baseline (`node scripts/check-web-bundle.mjs --write-baseline`), pre-approved for this ticket. Record it in the commit and on the PR's CI row.

**Done when:** 19 cases pass, and the subsection works in the dev stack: add a key, assign roles, see "AI is paused" for a rejected key.

**Risk:** the bundle (above). Also, `api/ai-credentials.api.ts` must not be imported from any eager module.

---

## Slice 8 — Docs

**Files**

- Edit: `packages/core/src/content/troubleshooting.util.ts`: one entry per test cause, and "AI is paused for a feature" for `org_credential_rejected` and `org_credential_unavailable`, naming the permission, never a role.
- Edit: `faq.util.ts` ("Can we use our own AI provider account?"), `glossary.util.ts` ("Provider account"), `subprocessors.util.ts` (the epic's Decision 10 note, flagged for legal), and `help-search` aliases as findability needs.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: secrets handling, the key ring, no org egress on SaaS.
- Edit: `apps/web/src/utils/glossary-routes.util.ts`: route the new term to Settings → AI models.

**Steps**

1. **Tests.** Spec web help-findability cases, 2. The existing content and permission-copy guards also apply. Run; fail.
2. **Implement** the copy. Each troubleshooting entry quotes the error the user sees. Green.
3. `npm run build` in core; lint, type-check, `lint:release-notes`.

**Done when:** findability passes, and every new error message has a matching troubleshooting entry.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | Crypto AAD and key ring, env and Helm, release note | 7 unit cases; existing secret repositories pass |
| 2 | Contract, model, table, migration, repository, purge | 15 cases; migration on a fresh database |
| 3 | `OrgClientCache`, redaction, key and role tests | 21 unit cases |
| 4 | RBAC, entitlement, credential routes | 16 cases; route-map guard |
| 5 | Org account in selections, fail closed, rejection, leak and isolation | 33 cases |
| 6 | Turn caps and units per role | 7 cases |
| 7 | Settings Provider accounts | 19 web cases; bundle budget |
| 8 | Troubleshooting, FAQ, glossary, subprocessors, security review | findability and copy guards |

About 120 cases are named in the slices. The spec's other ≈20 are guard and suite updates (`strict-request-bodies`, route map, `permission-set`) that ride along with their slices.

## Cross-slice notes

- **Core dist.** Every slice that edits core runs `npm run build` in `packages/core` before web, API or site type-checks: they import the dist. A widened enum (slice 5) ripples into web and site fixtures.
- **Migration.** There's only one (slice 2), committed with its journal and snapshot. It's expand-only, so `lint:migrations` stays quiet.
- **The org advisory lock** is shared by credential writes (slice 4) and selection writes (slice 5), so a delete can't race an assignment. Test calls always run before taking it.
- **Fail closed is the rule for org rows** from slice 5 on. Any new code path reading a selection must not treat an org row like #1179's platform fallback. `forCall`'s org branch throws, and the tests pin it.
- **Cache invalidation (web).** Credential mutations invalidate both the credentials and the AI models keys, since `usedBy`, `effective` and `orgChoices` change.
- **The security review is required** (secrets plus a new client path). Run `/security-review` after slice 7, before the smoke walk.
- **Docs in sync.** Slice 8 covers the user-facing ones. Slice 1 covers Helm and `.env.example`. `CLAUDE.md` needs no change unless the crypto util becomes a documented convention; decide at slice 1 review.

## Next step

Once this plan is confirmed, implementation starts on this branch with slice 1, tests first, one commit per slice.
