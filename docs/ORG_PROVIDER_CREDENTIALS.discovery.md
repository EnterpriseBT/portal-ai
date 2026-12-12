# Org provider credentials — Discovery

**Issue:** [EnterpriseBT/portal-ai#1181](https://github.com/EnterpriseBT/portal-ai/issues/1181) · epic #1175 · branch `feat/1181-org-provider-credentials` off `epic/ai-model-control`

**Why this exists.** Some customers want AI to run under their own provider contract: their own Anthropic key with a zero-retention agreement, their own Bedrock account, their own Azure OpenAI resource. Today every model call runs on the install's credentials (`account: "platform"`). This ticket lets an org save credentials, point roles at them, and pay for those roles itself. Calls on an org's account fail closed: they never fall back to the platform's account. The org's billing for those roles relaxes to match.

Most of the policy was settled in the epic discovery (`docs/AI_MODEL_CONTROL.discovery.md`, #1170):
- Decision 4 sets the precedence and the `ai_credential.manage` permission.
- Decision 5 sets the reach: catalog entries only, `byoOnly` included, no tier list.
- Decision 6 refuses org-entered endpoints on SaaS.
- Decision 8 sets billing per role, on `plus`, `pro` and `enterprise`.
- Decision 9 sets the crypto: AES-GCM with AAD and a key ring, masked status.
- Decision 10 says an org-connected provider is not our subprocessor, pending legal review.

This doc doesn't reopen those decisions. It works out what they left open: how a credential is shaped per provider, how a selection names one, where clients are built, the save-time test, how a rejected key surfaces, and how billing reads the account. **This is the credential layer that makes "account" a real choice per role.**

## The current shape

### Secrets at rest

| Piece | Location | Note |
|---|---|---|
| AES-256-GCM util | `apps/api/src/utils/crypto.util.ts:11-92` | `encryptCredentials(Record)` returns JSON `{iv, authTag, data, v:1}`. `v` is written but never read; no AAD. Key from `ENCRYPTION_KEY` (`getKey()` :31) |
| Precedent repository | `apps/api/src/db/repositories/organization-toolpacks.repository.ts:13-160` | Encrypts and decrypts only inside the repository; lenient list path for an undecryptable "poison row" (#531, :116-145) |
| Toolpack status | `packages/core/src/contracts/toolpack.contract.ts:54-80`, `routes/toolpacks.router.ts:79-84` | Presence only (`{has}`); no masked suffix exists server-side |
| #1178 view type | `apps/web/src/utils/ai-models-view.util.ts:224-244` | `AiProviderAccountView {id, name, provider, maskedKey, status: active\|rejected, rejectedReason, usedBy}`, `AiCredentialRoleChoice` |

### Model resolution

| Piece | Location | Note |
|---|---|---|
| Catalog connections | `apps/api/src/config/ai-catalog.config.ts:56-111` | Six types. A connection names env vars, never holds a secret. Azure has `resourceName` or `baseURL` (:79, :447); Bedrock has `region` (:69) |
| `byoOnly` and BYO policy | same file, :132, :137, :214, :590 | `AI_BYO_POLICY {enabled, connectionTypes}`, disabled by default; nothing reads it yet |
| Serving a selection | same file, `servingForSelection` :743 | Answers `not_in_install` for `account !== "platform"` (:756, "until #1181") |
| Client registry | `apps/api/src/services/ai-providers/provider-registry.ts:41-75` | A module-global `factories` map keyed by `connection.id`, shared by every org. Adapters read secrets from `ProviderBuildOptions.env` (`types.ts:42-53`; e.g. `anthropic.provider.ts:26`) |
| Call path | `apps/api/src/services/ai.service.ts:580-612` | `resolveModel` is synchronous and hard-codes `account: "platform"` (:604). `classify` (:95) maps 401/403/404 to `auth` with fixed copy |
| Selection loading | `ai-model-selection.service.ts` `forCall` :116 | Fails open; logs and skips a non-platform row (:133) |
| Selection writes | same, `update` :236, `assertSelectable` :284 | Advisory-locked transaction; refuses non-platform with `AI_MODEL_ACCOUNT_UNSUPPORTED` |
| Selection table | `apps/api/src/db/schema/organization-ai-models.table.ts:19-35` | `role`, `model_id`, `account` (text, so no migration to widen it); partial unique (org, role) |
| Account enum | `packages/core/src/registries/ai-model-roles.ts:137` | `AiAccountSchema = ["platform"]`. Feeds `ai.usage` logs and the attribution stored on portal messages |

### Entitlement, billing, permissions, deletion

| Piece | Location | Note |
|---|---|---|
| `byoModelCredentials` | `packages/core/src/registries/tier-catalog.ts:67` (false on standard, true on plus/pro/enterprise), `tiers.table.ts:81`, CLI `tier.ts:131` | Already shipped by #1177; needs an `EntitlementService` check (pattern: `customRbacEntitled`, `entitlement.service.ts:270`) and a web hook (pattern: `use-custom-rbac-entitled.util.ts:14`) |
| Turn caps | `services/agent-turn-ceiling.service.ts:38` (`checkAdmission`), called at `portal.router.ts:1087`, `portal.service.ts:1024` | Fail-open; `agentTurnsPerMin`/`Day` |
| Chart units | `tools/visualize-d3.tool.ts:118` (`VISUALIZE_D3_UNITS_PER_CALL = 80`), registered at `tools.service.ts:703` | 80 units model one Opus call against the geocode-row baseline (1 unit) |
| Who pays | `services/cost-gate.service.ts:26,149` | `CostBearer = "application" \| "organization"`; an organization bearer is never charged |
| RBAC vocabulary | `packages/core/src/models/permission.model.ts:46-67, :162, :377`; `permission.service.ts:42`; `permission-refusal.ts:26` | `ai_model` is `{verbs:["write"], instanceScope:false}`; owner/admin hold `*/*` (`seed.service.ts:728-745`) |
| Org delete | `services/organization-delete.service.ts:270-275`; guard `organization-delete.service.integration.test.ts:189-255` | Hard-deletes toolpacks and AI models in the transaction; PURGED/RETAINED sets |
| Egress guard | `apps/api/src/utils/guarded-fetch.util.ts` | Public unicast, 80/443; operator endpoints bypass it by design (`provider-registry.ts:4-6`) |
| Error scrubbing | `ai.service.ts:69-92` (`AiCallError.toJSON` drops the cause), `utils/logger.util.ts:32, :100-118` | `sanitizeError` keeps `message` and `stack` raw; some providers echo a key fragment in 401 text |

### Web

The #1178 components (`AiProviderAccounts`, `AiCredentialKeyDialog`, `AiCredentialUseForDialog`) are used only in stories and tests so far. The key dialog's zod schema is local and has one `apiKey` field (`AiCredentialKeyDialog.component.tsx:30-36`). That fits Anthropic and OpenAI, but not Bedrock (two keys and a region) or Vertex (a service-account JSON). `AiModelsSection` (`AiModelsSection.component.tsx:242`) is the container. Settings is already its own route chunk (`autoCodeSplitting`, `routes/settings.tsx`), so credential screens shouldn't count against the initial-load budget unless a shared eager module imports them.

## The design space

### Decision 1 — What a credential holds, per provider

A. One `apiKey` string for every provider (the #1178 dialog as drawn). B. A discriminated union per connection type, with only the fields that provider's auth needs.

| | A | B |
|---|---|---|
| Anthropic, OpenAI | ✓ | ✓ `apiKey` |
| Bedrock | ✗ (needs `accessKeyId`, `secretAccessKey`, `region`) | ✓ |
| Azure OpenAI | ✗ (needs a resource) | ✓ `apiKey`, `resourceName` |
| Vertex | ✗ (needs a service-account JSON and location) | ✓ |
| Contract | trivial | one core schema, shared by the dialog and the API's 400 |

**Lean: B.** The BYO policy may permit any connection type, so the credential must carry what that provider needs:
- `anthropic` / `openai`: `apiKey`.
- `bedrock`: `accessKeyId`, `secretAccessKey`, `region`, where the region is one of the regions the install's Bedrock connections declare.
- `azure`: `apiKey` and `resourceName`, a DNS label `^[a-z0-9-]{2,64}$`. The host stays `<resource>.openai.azure.com`, so this isn't an org-entered endpoint in Decision 6's sense; no free `baseURL`.
- `vertex`: `serviceAccountJson`, with `project` read from it, and `location` from the install's declared locations.
- `openai-compatible`: `apiKey` only, applied to the operator-declared endpoint (residency).

The secret fields are encrypted together as one blob. The non-secret fields (region, resource, location, the hint) are plain columns.

### Decision 2 — How a selection names a credential

A. `account: "platform" | { credentialId }`. B. `account: "platform" | "org"` plus `credentialId`, required exactly when the account is `org`.

**Lean: B.** It keeps `account` a flat enum: logs, attribution and `ai-account-name.util.ts` already branch on it. The selection table adds a nullable `credential_id` with a foreign key, plus a check that it's set exactly when `account = 'org'`. Attribution stored on messages records `account: "org"` and the credential's name at the time. It never records the credential id, which messages don't need.

### Decision 3 — Where org clients are built

A. Put org clients in the registry's `factories` map. B. A separate bounded LRU keyed by `credentialId:version`, built by the same adapters with a synthetic `env` (or a `secrets` field on `ProviderBuildOptions`).

**Lean: B.** The `factories` map is process-wide and keyed by connection: exactly the cross-org sharing the PRD forbids. The LRU is capped at 500 entries (epic, Enterprise-scale). The version is bumped on Replace, so a replaced key's client is never reused. The adapter takes the catalog entry's connection for its non-secret settings, and the credential's fields override them. A test plants two orgs on one provider and asserts that the two clients and keys stay distinct.

### Decision 4 — The save-time test

When adding a credential and when assigning roles to it, the PRD asks for a call that proves the key works and that the model meets the role's capability floor.

**Lean:**
- **Credential save:** one call with output capped at a single token, against the cheapest catalog entry the credential's provider serves and the org may reach. No call means no row.
- **"Use this key for" save:** for each role moving onto the credential, #1176's capability check for that role's model on that credential. All roles pass or nothing is saved.
- **Limits:** both calls time out (15 s) and run outside the selection's advisory lock. The result maps to a fixed cause (`invalid_key`, `no_model_access`, `out_of_credit`, `rate_limited`, `unreachable`, `below_capability_floor`), never to provider text.

### Decision 5 — A rejected key in use

A. Errors only, with no stored state. B. Record `status = rejected`, `rejected_reason`, `rejected_at` on 401/403, and clear it on the next successful call or on Replace.

**Lean: B for auth failures; A for transient ones.** A revoked key should read "AI is paused for …" in Settings (#1178) without the org having to hit it first. Rate limits and lapsed credit stay call errors, because they clear on their own. A new `AiCallError` kind `org_credential_rejected` carries the cause, and the call fails without retrying on the platform's account. The status write is best-effort, so a failed write never masks the call error.

### Decision 6 — Billing reads the account per role

The agent's admission check gets the resolved `agent` selection. On the org's account, the daily cap is skipped and the per-minute rate stays. The visualize tool's cost resolver reads `chart_codegen`'s account. On the org's account it charges the class baseline (1 unit) instead of 80: the codegen tokens are the org's, and the sandboxed render stays ours. `ai.usage` already logs `account`; it gains `credentialId`. Tavily and Mapbox are unchanged.

**Lean: as stated.** The cost gate's who-pays rule (`cost-gate.service.ts:26`) is the precedent; this applies it per role rather than per tool.

### Decision 7 — Crypto changes

A. A new util just for this table. B. Extend `crypto.util.ts`:
- **AAD:** an optional `aad` argument, used by credentials (`org:<orgId>|credential:<id>`).
- **Key ring:** decrypt picks the key by `v` from a ring (`ENCRYPTION_KEY` as current at `ENCRYPTION_KEY_VERSION`, default 1, plus `ENCRYPTION_KEYS_PREVIOUS` as JSON `{v: key}`).
- **Old blobs:** existing blobs (`v:1`, no AAD) keep decrypting unchanged.

**Lean: B** (epic Decision 9). Connector and toolpack secrets gain rotation for free. Adopting AAD in those callers is separate work, because their rows predate it. The two new env vars join the Helm values, `docs/DEPLOYMENT_SECURITY_REVIEW.md` and the egress-parity classification.

### Decision 8 — API surface

A. Credentials and role assignment in one endpoint. B. `GET/POST /api/organization/ai-credentials`, `PUT /:id` (Replace), `DELETE /:id`, all under `ai_credential.manage`. Role assignment stays on the existing `PATCH /api/organization/ai-models`.

**Lean: B.**
- **Permissions:** a PATCH that moves a role onto or off an org credential needs `ai_model.write` and `ai_credential.manage`. Holding a key lets you spend under it, and choosing models is a separate grant.
- **Responses:** GET returns name, provider, non-secret fields, `keyHint`, status and the roles using the credential. A secret is never returned, not even on create, since the user just typed it.
- **Deleting:** DELETE refuses with `409 AI_CREDENTIAL_IN_USE`, naming the roles, while any role uses the credential. Otherwise it hard-deletes; the audit entry stays.
- **Members:** `ai-models` GET shows each role's account name ("Acme Anthropic key") to everyone who can read the section, members included. Names aren't secret.

## Tradeoff comparison

| | D1 union | D2 enum + id | D3 LRU | D4 two tests | D5 stored rejection | D6 per-role bill | D7 extend util | D8 split API |
|---|---|---|---|---|---|---|---|---|
| Migration | yes (table) | yes (column) | no | no | yes (columns) | no | no | no |
| Contract change | new | widened | no | new codes | view fields | no | env vars | new routes |
| Spread to spec | yes | yes | yes | yes | yes | yes | yes | yes |

## Recommendation

1. A new `organization_ai_credentials` table:
   - `id`, `organization_id`, `name` (unique per org among live rows), `provider`;
   - the non-secret config (`region`, `resource_name`, `location`, `project`);
   - `secrets` (encrypted blob, AAD-bound), `key_hint`, `version`;
   - `status`, `rejected_reason`, `rejected_at`, plus base columns.

   It is hard-deleted on remove and on org delete, and listed as PURGED in #802's guard.
2. A core request contract `AiCredentialBodySchema`, a discriminated union by provider (Decision 1). It is `.strict()` per variant and uses `nameField`, with secret strings ≤ 4096 and the JSON ≤ 16 KB. The dialog and the API share it.
3. `AiAccountSchema` widens to `"platform" | "org"`. `AiModelSelectionSchema` gains `credentialId`, refined so it's present exactly for `org`. The selection table gains `credential_id` with a foreign key and a check constraint.
4. Resolution order for an org-account selection:
   1. the install's BYO policy allows the provider;
   2. the tier has `byoModelCredentials`;
   3. the entry is in the catalog (`byoOnly` allowed);
   4. the credential is live and not rejected.

   Any failure fails closed with its cause; nothing falls back to the platform. Retirement falls back to the role default on the same credential when the provider matches (#1179's notice); otherwise it fails closed.
5. Org clients come from a bounded LRU keyed by `credentialId:version`. The registry's shared map is never used for them.
6. Save-time tests per Decision 4. Causes are a fixed enum mapped to user copy and troubleshooting entries.
7. Auth rejections mark the credential `rejected`; transient errors don't. `AiCallError` kind `org_credential_rejected`.
8. Secret scrubbing: on the org-credential path, every error's `message`, `stack` and `cause` chain is passed through a redactor seeded with that credential's secret values before logging or classifying. A test plants a known key and scans responses, logs, audit entries and tool errors.
9. Billing per Decision 6; `ai.usage` adds `credentialId`.
10. `crypto.util.ts` gains AAD and a key ring per Decision 7, backwards compatible with existing blobs.
11. Routes per Decision 8.
    - RBAC: `ai_credential` resource with verb `manage`, added to `CALLER_CAPABILITY_ACTIONS`, refusal copy, and the route map with `locks: none`.
    - Audit: `ai_credential.create`, `ai_credential.replace` and `ai_credential.delete`, with no secret material.
12. Web:
    - the Settings → AI models "Provider accounts" subsection, wired with the #1178 components;
    - the key dialog grows per-provider fields from the core contract;
    - "Use this key for" calls the PATCH;
    - hidden without `ai_credential.manage`; an upgrade prompt without the entitlement;
    - stays in the Settings route chunk.
13. Docs in the PR:
    - troubleshooting entries for each cause;
    - FAQ and glossary entries for provider accounts;
    - `DEPLOYMENT_SECURITY_REVIEW.md` (secrets handling, key ring, no new egress on SaaS);
    - the subprocessors note per Decision 10;
    - Helm values for the key-ring env vars;
    - the release note.

## Open questions

1. **Azure deployment names.** An Azure catalog entry's model id is a deployment name (`ai-catalog.config.ts:127`), which the org's own resource may not use. **Lean:** the org's resource must expose a deployment with the catalog's name. The save-time test verifies it and answers `no_model_access` with copy that names the deployment.
2. **Operator `baseURL` on a BYO client.** If an install routes Anthropic through a gateway (`ANTHROPIC_BASE_URL`), should org keys go through it too? **Lean:** yes, through the connection's non-secret settings. The operator chose that path for its egress posture, and only the secret is the org's.
3. **Re-testing after Replace.** Replace runs the credential test, but should it also re-run the capability check for every role on the credential? **Lean:** yes. Replace can change the account behind the key, so it re-runs all of them, and nothing changes if any fails.
4. **Legal review of Decision 10.** **Lean:** ship the "not our subprocessor" note as worded in the epic, flagged in the PR for counsel. It doesn't block the code.

## Enterprise-scale considerations

- **Concurrency & correctness.**
  - Credential create, Replace and delete each run in one transaction under the org's advisory lock, the one `update` (:236) already takes, so a delete can't race a PATCH assigning a role to the credential.
  - The in-use check and the delete share that transaction.
  - Save-time calls run before the lock, then the write re-checks the credential version.
  - **Lean:** as stated.
- **Accuracy & auditability.** Audit entries for create, Replace, delete and role moves; `ai.usage` carries account and credential id as the per-call record. **Lean:** log lines, no ledger. Billing doesn't meter tokens.
- **Failure modes.**
  - Org-account calls fail closed on every layer: policy, tier, credential, provider.
  - Platform-account calls keep #1179's fallback.
  - An undecryptable credential (wrong key ring, copied row) reads as `rejected: undecryptable` in the list and fails closed in calls. It never takes the list down (#531's poison-row precedent).
  - The status write after a rejection is best-effort.
- **Scale & unbounded growth.**
  - The client LRU is capped at 500.
  - **Lean:** at most 20 credentials per org (a `409` beyond that), and the list is unpaginated under that cap.
- **Multi-tenancy.**
  - AAD binds each blob to its org and id.
  - Clients are keyed by credential, never by provider.
  - A cross-org test proves both.
  - Every route loads the credential org-scoped first (404 if absent).
- **Contract stability.**
  - `resolveModel` keeps its signature; the credential layer sits behind `servingForSelection`.
  - A future org-endpoint feature would add a variant to the union, behind `guardedFetch`.
- **Data lifecycle.** Credentials are hard-deleted on remove and purged on org delete. A rejected credential stays until the org replaces or removes it. Key-ring rotation re-encrypts lazily on the next Replace; there's no bulk re-encryption job. **Lean:** acceptable, since old keys stay in the ring until an operator retires them.

## What this doesn't decide

- **Org-entered endpoints on SaaS.** Refused (epic Decision 6); the union leaves room for them.
- **Bulk re-encryption under a new key.** Not needed while old keys stay in the ring; a `portalops` job if an operator must retire a key early.
- **AAD for connector and toolpack secrets.** Their rows predate AAD; adopting it there is a separate migration.
- **Usage dashboards per account.** The logs carry the data; a Settings view is later work if customers ask.

## Next step

`docs/ORG_PROVIDER_CREDENTIALS.spec.md` pins the table, the request and response contracts, the error codes, the resolution changes and the test plan. `docs/ORG_PROVIDER_CREDENTIALS.plan.md` slices it, roughly:
1. crypto AAD and key ring;
2. the credential model, table and repository, with org-delete purge;
3. the routes, RBAC and entitlement, with the save-time credential test;
4. selections on the org account, resolution, the client LRU and failing closed;
5. scrubbing and rejection status;
6. billing per role;
7. the Settings wiring;
8. docs.
