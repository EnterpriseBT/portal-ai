# Org provider credentials — Spec

Pins the contract for #1181: org-saved provider credentials, selections on the org's account, failing closed, and billing per role. It builds on `docs/ORG_PROVIDER_CREDENTIALS.discovery.md` (decisions 1–8, confirmed 2026-12-11) and the epic's `docs/AI_MODEL_CONTROL.discovery.md` (decisions 4–6 and 8–10).

## Key decisions (flag for review)

1. **Credential shape.** A credential's body is a union by provider, and its secret fields are encrypted together as one blob. Non-secret fields are columns. Azure takes a `resourceName` only, never a URL.
2. **How a selection names it.** `account: "platform" | "org"`, plus a `credentialId` that is present exactly when the account is `org`. Attribution stores `account` and the credential's name at the time, never its id.
3. **Clients.** Org clients come from a bounded LRU (500) keyed by `credentialId:version`. The registry's shared `factories` map is never used for them.
4. **Resolution order on the org's account:** BYO policy → tier `byoModelCredentials` → catalog entry (`byoOnly` allowed, tier list ignored) → credential live and not rejected. Any failure fails closed with a cause. Retirement falls back to the role default on the same credential when the provider matches; otherwise it fails closed.
5. **Save-time tests:**
   - Adding or replacing a key: one call capped at one output token, on the cheapest reachable entry for the provider.
   - Assigning roles: a capability check per role on its model.
   - Replace re-runs the capability check for every role already on the credential.
   - Causes are a fixed enum; provider text never reaches a response.
6. **Rejection.** A 401 or 403 on an org call marks the credential `rejected`, best-effort. Rate limits and lapsed credit don't.
7. **Billing.**
   - `agent` on the org's account skips the daily turn cap; the per-minute cap stays.
   - `chart_codegen` on the org's account charges `visualize_d3` 1 unit instead of 80.
   - When the account can't be read, the platform rules apply (caps and 80 units).
8. **Crypto.** `crypto.util.ts` gains optional AAD and a key ring read by `v`. Existing blobs decrypt unchanged.
9. **Permissions.**
   - The credential routes need `ai_credential.manage`.
   - A PATCH moving a role onto or off an org credential needs `ai_model.write` and `ai_credential.manage`.
   - Credential names are visible to anyone who can read the AI models section.
10. **Limits and resolved questions.**
    - At most 20 credentials per org.
    - Azure: the org's resource must use the catalog's deployment names.
    - An operator's non-secret connection settings (e.g. an Anthropic `baseURL` gateway) apply to org clients too.

## Scope

### In scope

- Credential storage, crypto hardening, routes, RBAC, entitlement and BYO-policy enforcement.
- Selections on the org's account, resolution, the client cache, failing closed, retirement.
- Save-time tests, rejection status, secret scrubbing.
- Billing per role, usage logging of the credential.
- Purge on org delete; the Settings subsection; docs, Helm values and the release note.

### Out of scope

Org-entered endpoints on SaaS; bulk re-encryption under a new key; AAD for connector and toolpack secrets; usage dashboards per account (discovery, "What this doesn't decide").

## Surface

### Core — `packages/core/src/registries/ai-model-roles.ts`

```ts
export const AiAccountSchema = z.enum(["platform", "org"]);
export const AiModelAttributionSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  account: AiAccountSchema,
  /** The org credential's name when `account` is "org" (#1181). */
  accountName: z.string().min(1).optional(),
});
// AiAttribution gains `credentialId?: string` (logs only) and `accountName?: string`.
```

`toModelAttribution` copies `accountName`. It never copies `credentialId`.

### Core — new `packages/core/src/contracts/ai-credentials.contract.ts`

```ts
const secret = z.string().trim().min(1).max(4096);
const name = nameField("Name");

export const AiCredentialCreateBodySchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("anthropic"), name, apiKey: secret }).strict(),
  z.object({ provider: z.literal("openai"), name, apiKey: secret }).strict(),
  z.object({ provider: z.literal("openai-compatible"), name, apiKey: secret }).strict(),
  z.object({ provider: z.literal("azure"), name, apiKey: secret,
    resourceName: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/) }).strict(),
  z.object({ provider: z.literal("bedrock"), name,
    accessKeyId: z.string().regex(/^[A-Z0-9]{16,128}$/),
    secretAccessKey: secret, region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/) }).strict(),
  z.object({ provider: z.literal("vertex"), name,
    serviceAccountJson: z.string().min(2).max(16_384), // parsed server-side
    location: z.string().regex(/^[a-z]+(-[a-z0-9]+)+$/) }).strict(),
]);

/** Replace keeps provider and name; same secret fields as create, no `name`. */
export const AiCredentialReplaceBodySchema = /* per-provider variants without `name` */;

export const AiCredentialStatusSchema = z.enum(["active", "rejected"]);
export const AiCredentialRejectionSchema = z.enum([
  "invalid_key", "no_model_access", "out_of_credit", "rate_limited",
  "unreachable", "below_capability_floor", "undecryptable",
]);

export const AiCredentialSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: AiConnectionTypeSchema,
  /** Non-secret settings, by provider. */
  region: z.string().nullable(),
  resourceName: z.string().nullable(),
  location: z.string().nullable(),
  project: z.string().nullable(),
  /** Masked: e.g. "…4f2a"; for Vertex, the service account's email. */
  keyHint: z.string(),
  status: AiCredentialStatusSchema,
  rejectedReason: AiCredentialRejectionSchema.nullable(),
  rejectedAt: z.number().nullable(),
  /** Roles whose selection names this credential. */
  usedBy: z.array(AiModelRoleSchema),
  created: z.number(),
  updated: z.number().nullable(),
});

export const AiCredentialsListResponsePayloadSchema = z.object({
  credentials: z.array(AiCredentialSchema),
  /** Providers this org may save credentials for: BYO policy ∩ tier entitlement. */
  providers: z.array(AiConnectionTypeSchema),
  entitled: z.boolean(),
});
export const AiCredentialResponsePayloadSchema = z.object({ credential: AiCredentialSchema });
```

Both body schemas are `.strict()` per variant, so `strict-request-bodies.test.ts` covers them. The web key dialog imports them, replacing its local `AiCredentialKeyFormSchema`.

### Core — `organization-ai-models.contract.ts`

```ts
export const AiModelSelectionSchema = z
  .object({ modelId: z.string().min(1), account: AiAccountSchema, credentialId: z.string().min(1).optional() })
  .strict()
  .refine((s) => (s.account === "org") === (s.credentialId !== undefined), {
    message: "credentialId is required for the org's account and only there", path: ["credentialId"] });
```

`OrganizationAiModelRoleSchema`:
- `selected` and `effective` gain `credentialId: string | null` and `accountName: string | null`.
- `fallback.reason` gains `"credential_unavailable"`. It's set when an org-account role can't run: the credential is rejected or missing, the BYO policy or tier refuses it, or the default's provider doesn't match. In that case the role **fails closed**, and `effective` describes the model that would run.
- A new per-role `orgChoices: AiModelChoiceSchema[]` lists the catalog entries for the role whose provider the org may use, `byoOnly` included and in catalog order. It's empty without the entitlement.

### Core — RBAC (`packages/core/src/models/permission.model.ts`)

- `PERMISSION_RESOURCE_TYPES` gains `"ai_credential"`.
- `RESOURCE_CAPABILITIES.ai_credential = { verbs: ["manage"], instanceScope: false, ownership: false }`.
- `CALLER_CAPABILITY_ACTIONS` gains `"ai_credential.manage"`.

API side:
- `PermissionAction` gains `"ai_credential.manage"`.
- `permission-refusal.ts` copy: "manage the organization's AI provider accounts".

No migration and no backfill.

### Core — usage and entitlement

`TierEntitlements.byoModelCredentials` already exists (#1177). The web's `useByoModelCredentialsEntitled()` reads `usage.tier.entitlements`, on the pattern of `use-custom-rbac-entitled.util.ts`.

### API — `apps/api/src/utils/crypto.util.ts`

```ts
interface EncryptedPayload { iv: string; authTag: string; data: string; v: number; aad?: true }
export interface CryptoOptions { aad?: string }
export function encryptCredentials(data: Record<string, unknown>, opts?: CryptoOptions): string;   // writes v = current version
export function decryptCredentials(blob: string, opts?: CryptoOptions): Record<string, unknown>; // key chosen by v
export class CredentialDecryptError extends Error { reason: "unknown_key_version" | "aad_mismatch" | "corrupt" }
```

- **Key ring:**
  - `ENCRYPTION_KEY` is the current key, at version `ENCRYPTION_KEY_VERSION` (an integer ≥ 1, default 1).
  - `ENCRYPTION_KEYS_PREVIOUS` is optional JSON `{ "<v>": "<base64 32 bytes>" }`.
  - Boot validates every key's length and refuses a duplicate version.
- **AAD:** with `opts.aad`, `cipher.setAAD(Buffer.from(aad))` and the payload records `aad: true`. Decrypting such a blob without the AAD, or with different AAD, throws `CredentialDecryptError("aad_mismatch")`.
- **Existing blobs:** they carry no `aad` and `v: 1`, so they decrypt as before. No other caller changes.
- **Deployment:** both env vars are added to `environment.ts`, the Helm values, `values.schema.json`, `docs/DEPLOYMENT_SECURITY_REVIEW.md` and the egress-parity classification (secret, not egress).

### API — table `apps/api/src/db/schema/organization-ai-credentials.table.ts`

```ts
export const organizationAiCredentials = pgTable("organization_ai_credentials", {
  ...baseColumns,
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  provider: text("provider").$type<AiConnectionType>().notNull(),
  region: text("region"), resourceName: text("resource_name"),
  location: text("location"), project: text("project"),
  secrets: text("secrets").notNull(),          // encryptCredentials(…, { aad: `org:${orgId}|credential:${id}` })
  keyHint: text("key_hint").notNull(),
  version: integer("version").notNull().default(1),   // bumped on Replace
  status: text("status").$type<"active" | "rejected">().notNull().default("active"),
  rejectedReason: text("rejected_reason"),
  rejectedAt: bigint("rejected_at", { mode: "number" }),
}, (t) => [
  uniqueIndex("organization_ai_credentials_org_name_unique").on(t.organizationId, t.name).where(sql`deleted IS NULL`),
  index("organization_ai_credentials_org_idx").on(t.organizationId).where(sql`deleted IS NULL`),
]);
```

- **Secret field shapes:**
  - `anthropic`, `openai` and `openai-compatible`: `{apiKey}`.
  - `azure`: `{apiKey}`.
  - `bedrock`: `{accessKeyId, secretAccessKey}`.
  - `vertex`: `{serviceAccountJson}`.
- **Key hint:** the last 4 characters of `apiKey` or `accessKeyId` as `"…abcd"`. For Vertex, the JSON's `client_email`; Vertex's `project` comes from the JSON's `project_id`.
- **Removal:** rows are hard-deleted, never soft-deleted.
- **Schema plumbing:** the core Zod model is `organization-ai-credential.model.ts`, plus `zod.ts` and `type-checks.ts` per the dual-schema workflow. The model omits `secrets`.

`organization_ai_models` gains:
- a `credential_id text references organization_ai_credentials(id)`;
- a check `(account = 'org') = (credential_id IS NOT NULL)`.

### API — repository `organization-ai-credentials.repository.ts`

Encryption and decryption happen only here, on the toolpack repository's pattern.

```ts
findByOrganizationId(orgId): Promise<AiCredentialRow[]>          // no secrets; lists usedBy via organization_ai_models
findForCall(orgId, id): Promise<{ row: AiCredentialRow; secrets: AiCredentialSecrets } | null>
   // CredentialDecryptError → { row, secrets: null } (poison row)
createWithSecrets(orgId, input, secrets, tx): Promise<AiCredentialRow>   // id pre-generated so AAD can name it
replaceSecrets(orgId, id, secrets, nonSecret, tx): Promise<AiCredentialRow>  // version + 1, status active, rejection cleared
markRejected(orgId, id, version, reason): Promise<void>          // only when the stored version still matches
hardDeleteForOrg(orgId, id, tx): Promise<void>
```

A list row whose blob can't be decrypted reports `status: "rejected"` and `rejectedReason: "undecryptable"`.

### API — routes `apps/api/src/routes/organization-ai-credentials.router.ts`

All routes are mounted at `/api/organization/ai-credentials` in `protected.router.ts`, carry `@openapi` blocks with components registered in `swagger.config.ts`, and have entries in `route-authorization.map.ts` (non-GET routes declare `locks: none — org settings, no job scope`).

| Method, path | Permission | Behaviour |
|---|---|---|
| `GET /` | `ai_credential.manage` (else 403) | `AiCredentialsListResponsePayload`, unpaginated |
| `POST /` | same | Checks, in order: policy and entitlement, count limit, a duplicate name → **test call** → insert. `201 AiCredentialResponsePayload`; audit `ai_credential.create` |
| `PUT /:id` | same | Org-scoped load (404) → test call, plus the capability check for each role using it → `replaceSecrets`. Audit `ai_credential.replace` |
| `DELETE /:id` | same | Org-scoped load (404) → in use? `409` → hard delete. `204`; audit `ai_credential.delete` |

Create, Replace and delete run in one transaction under the org advisory lock that `AiModelSelectionService.update` takes. Test calls run **before** the lock. The write re-reads the row and fails `409 AI_CREDENTIAL_CHANGED` if its `version` moved. Audit entries carry `{credentialId, name, provider}`, never secrets or hints.

**New `ApiCode`s** (`constants/api-codes.constants.ts`):

| Code | Status | Message |
|---|---|---|
| `AI_CREDENTIAL_INVALID_PAYLOAD` | 400 | via `invalidPayload` |
| `AI_CREDENTIAL_NOT_FOUND` | 404 | |
| `AI_CREDENTIAL_NOT_ENTITLED` | 403 | "Your plan doesn't include using your own AI provider accounts." |
| `AI_CREDENTIAL_PROVIDER_NOT_ALLOWED` | 403 | "This installation doesn't allow your own {Provider} account." |
| `AI_CREDENTIAL_NAME_TAKEN` | 409 | |
| `AI_CREDENTIAL_LIMIT_REACHED` | 409 | "An organization can save up to 20 provider accounts." |
| `AI_CREDENTIAL_TEST_FAILED` | 422 | Fixed copy per cause; `details: { cause: AiCredentialRejection, role?, modelId? }` |
| `AI_CREDENTIAL_IN_USE` | 409 | `details.roles` |
| `AI_CREDENTIAL_CHANGED` | 409 | |

`AI_MODEL_ACCOUNT_UNSUPPORTED` is retired. Its guard-test mentions go, and it isn't reused.

### API — `AiCredentialTestService` (new)

```ts
static async testKey(orgId, provider, nonSecret, secrets): Promise<void>   // throws AI_CREDENTIAL_TEST_FAILED
static async testRole(orgId, role, entry, credential): Promise<void>       // #1176's capability check on the org client
```

- **`testKey`** picks the cheapest entry: the first entry in `orgEntriesForProvider(provider)` whose role settings allow `maxOutputTokens: 1`. Ordering is by catalog order, since the catalog lists cheaper models first by convention. It calls `generateText` with prompt `"ok"`, `maxOutputTokens: 1`, timeout 15 s and `maxRetries: 0`.
- **`testRole`** reuses #1176's role capability probe with the same timeout. No `ai.usage` billing applies; both calls log `event: "ai.credential_test"`.
- **Mapping to causes:**

| Provider response | Cause |
|---|---|
| 401, 403, `CredentialsProviderError` | `invalid_key` |
| 404, model not found | `no_model_access` |
| 402, or a body that classifies as billing | `out_of_credit` |
| 429 | `rate_limited` |
| timeout or network | `unreachable` |
| probe fails the floor | `below_capability_floor` |

### API — resolution

**`ai-catalog.config.ts`:**
- `servingForSelection(role, selection, allowed, now, config, org?: OrgAccountContext)`.
- `OrgAccountContext = { byoPolicy, byoEntitled, credential: { id, provider, status } | null }`.
- For `account: "org"` it returns `{ entry, fallback: null }` when every rule in Key decision 4 holds.
- On retirement it returns `{ entry: roleDefault, fallback: "retired" }` when the default's provider matches the credential's.
- Otherwise it returns `{ entry, fallback: "credential_unavailable", failClosed: true }`.
- `SelectionServing` gains `failClosed?: true`. A new `orgEntriesForRole(role, provider, now, config)` returns the role's catalog entries for that provider, `byoOnly` included.

**`AiCallContext.selection`** widens to `AiPlatformSelection | AiOrgSelection | null`, with `AiOrgSelection = { modelId, account: "org", credential: LoadedCredential, byoEntitled, byoPolicy }`. `forCall` loads the credential via `findForCall` for an org row.
- **Read failures:** a read that fails for an org row **throws**, as `AiCallError(role, "org_credential_unavailable")`. It never serves the platform. A read that fails for a platform row still fails open.

**`AiService.resolveModel`:**
- When `servingForSelection` sets `failClosed`, it throws `AiCallError(role, "org_credential_unavailable", { cause })`.
- Otherwise it takes the model from `OrgClientCache.languageModel(entry, credential)`.
- Attribution is `{ account: "org", credentialId, accountName: credential.name }`.

**`AiCallErrorKind`** gains:
- `"org_credential_rejected"`: "Your organization's {Provider} account refused the request ({cause}). An admin can replace the key in Settings → AI models."
- `"org_credential_unavailable"`: "This feature is set to your organization's own AI provider account, which can't be used right now. An admin can check it in Settings → AI models."

On the org path, `classify` maps 401/403 to `org_credential_rejected` and calls `markRejected` fire-and-forget. A 429 stays `unavailable`; a 402 or billing failure maps to `org_credential_rejected` with cause `out_of_credit`, without marking. No retry ever switches the account.

**`ai.usage`** gains `credentialId` (null for platform).

### API — `services/ai-providers/org-client-cache.ts` (new)

```ts
export class OrgClientCache {
  static readonly MAX = 500;
  static languageModel(entry: AiCatalogEntry, credential: LoadedCredential, config?: AiConfig): LanguageModel;
  static evict(credentialId: string): void;   // on Replace and delete
  static size(): number;                      // tests
}
```

- **Cache key:** `${credential.id}:${credential.version}:${mode}`, an LRU on a `Map`.
- **How a client is built:** `ADAPTERS[type].build(withOverrides(connection, credential), { env: syntheticEnv(credential), structuredOutput })`.
  - `syntheticEnv` maps the connection's `*Env` names to the decrypted values. For Vertex it maps `credentialsJsonEnv` to a fixed name.
  - `withOverrides` sets Bedrock `region`, Azure `resourceName` (clearing `baseURL`), and Vertex `project` and `location`.
  - It never reads `process.env`.
- **Endpoint guard:** no org value can set a URL, so `guardedFetch` isn't involved. The connection's operator `baseURL` stays.

`ProviderRegistry` is unchanged; a guard test asserts `OrgClientCache` never writes to its map.

### API — scrubbing, `utils/secret-redaction.util.ts` (new)

```ts
export function redactSecrets<T>(err: T, secrets: string[]): T;   // replaces each secret, and each ≥8-char substring of it, with "[redacted]"
```

It is applied in `AiService` to every error on an org-credential call before classification and logging. It covers `message`, `stack`, `cause` (recursively) and the `APICallError` fields `url`, `requestBodyValues`, `responseBody` and `responseHeaders`. `AiCredentialTestService` applies it the same way.

### API — billing

- **`AgentTurnCeilingService.checkAdmission(organizationId, now)`:**
  - It reads `AiModelSelectionService.accountFor(organizationId, "agent")`, which returns `Promise<"platform" | "org">` and answers `"platform"` when the read fails.
  - On `"org"` it skips the `perDay` check; the `perMin` check stays.
- **Cost resolvers:**
  - `CostResolver` becomes `(input: unknown, ctx: { organizationId: string }) => number | Promise<number>`, and `resolveCallCost(toolName, input, ctx)` passes it on from `CostGateContext`.
  - The visualize resolver returns `accountFor(org, "chart_codegen") === "org" ? 1 : VISUALIZE_D3_UNITS_PER_CALL`.
  - Existing resolvers ignore `ctx`.

### API — `AiModelSelectionService`

- **`assertSelectable(orgId, role, sel)`** for `account: "org"`:
  - the credential exists in the org (else `404 AI_CREDENTIAL_NOT_FOUND`);
  - the provider is allowed (`403 AI_CREDENTIAL_PROVIDER_NOT_ALLOWED`);
  - the org is entitled (`403 AI_CREDENTIAL_NOT_ENTITLED`);
  - the entry is in `orgEntriesForRole` (`400 AI_MODEL_NOT_AVAILABLE`);
  - the credential isn't rejected (`409 AI_CREDENTIAL_TEST_FAILED` with its cause).
- **`update`:**
  - **Permission:** the router additionally requires `ai_credential.manage` when any selection in the body, or any row it replaces, has `account: "org"`.
  - **Capability check:** `AiCredentialTestService.testRole` runs per moved role before the transaction. It's all or nothing.
- **`describe`:** fills the role fields above.

### API — org delete

`OrganizationDeleteService` hard-deletes `organization_ai_credentials` in the transaction, **after** `organization_ai_models` (FK order), and calls `OrgClientCache.evict` for each id. The #802 guard's `PURGED` set gains `"organization_ai_credentials"`.

### Web

- **Placement.** `AiModelsSection` gains the Provider accounts subsection, rendered with `AiProviderAccounts`. It shows only when `can("ai_credential.manage")`. Without the entitlement it shows `entitled: false` with the upgrade action.
- **Data.** New SDK `sdk.aiCredentials.{list, create, replace, remove}` in `api/ai-credentials.api.ts`, with query keys in `api/keys.ts`. Each mutation invalidates the credentials and AI models keys through its `invalidate` option.
- **`AiCredentialKeyDialogUI`:**
  - It takes per-provider fields from `AiCredentialCreateBodySchema`. Changing the provider switches the fields.
  - Vertex has a file input that reads the JSON into the field.
  - `onSubmit` receives the body.
- **`AiCredentialUseForDialog`** opens after a create succeeds and PATCHes the selected roles to `{account: "org", credentialId, modelId}`. `modelId` is the role's current model when its provider matches, else the first entry of `orgChoices`.
- **`AiModelPicker`** lists `orgChoices` under the credential's name group when the role is on an org account. The account selector per role offers "Portals AI" (or the install's name) and each credential for a provider the role can use.
- **Status.** A `rejected` credential shows "AI is paused for …" and its roles' rows show the fail-closed notice. Copy comes from the cause, never provider text.
- **Bundle.** Everything stays in the Settings route chunk. `api/ai-credentials.api.ts` is imported only from Settings code.

### Docs

- **`troubleshooting.util.ts`:** one entry per test cause, plus "AI is paused for a feature" for both new error kinds.
- **`faq.util.ts`:** "Can we use our own AI provider account?"
- **`glossary.util.ts`:** "Provider account".
- **`subprocessors.util.ts`:** a note per the epic's Decision 10, flagged for legal.
- **`docs/DEPLOYMENT_SECURITY_REVIEW.md`:** secrets handling, the key ring, and that there's no org egress on SaaS.
- **Helm:** `values.yaml`, `values.schema.json`, `README.md` for the key-ring vars.
- **Release note:** `release-notes/unreleased/1181-own-provider-accounts.md`, `kind: feature`.

## Migration

`npm run db:generate -- --name organization-ai-credentials` (from `apps/api`):
- creates `organization_ai_credentials`;
- adds `organization_ai_models.credential_id` and its FK;
- adds the check constraint `organization_ai_models_org_account_credential_check`.

It is expand-only: no existing row has `account = 'org'`, so the check holds. Commit the `.sql`, `_journal.json` and the snapshot together.

## Seed

None. No per-org seeded rows; the tier flag already exists.

## TDD test plan

Run each package's tests through its npm scripts:
- `cd packages/core && npm run test:unit`
- `cd apps/api && npm run test:unit` and `npm run test:integration`
- `cd apps/web && npm run test:unit`

Pass `--testPathPattern` to focus a run.

### Core

| Test file | Cases | Count |
|---|---|---|
| `__tests__/contracts/ai-credentials.contract.test.ts` | each provider variant accepts a valid body and refuses unknown keys; secret length caps; Azure resource and Bedrock region patterns; Replace refuses `name` | 10 |
| `__tests__/contracts/organization-ai-models.contract.test.ts` | `credentialId` required for `org` and refused for `platform`; new role fields parse | 4 |
| `__tests__/models/permission.model.test.ts` | `ai_credential.manage` is a valid action and caller capability | 2 |
| `__tests__/registries/ai-model-roles.test.ts` | attribution keeps `accountName` and drops `credentialId` | 1 |

### API unit

| Test file | Cases | Count |
|---|---|---|
| `__tests__/utils/crypto.util.test.ts` | round trip with AAD; wrong AAD and missing AAD throw `aad_mismatch`; a v1 blob without AAD still decrypts; previous-key decrypt by `v`; unknown `v` throws; boot validation | 7 |
| `__tests__/services/ai-providers/org-client-cache.test.ts` | builds from the credential, not `process.env`; two orgs on one provider get distinct clients and keys; Replace (version) misses the cache; LRU evicts at `MAX`; never touches the registry map; Azure, Bedrock and Vertex overrides | 8 |
| `__tests__/config/ai-catalog.config.test.ts` | `servingForSelection` on the org account for each failing rule (`credential_unavailable` + `failClosed`); `byoOnly` reachable; tier list ignored; retirement with matching and mismatched provider; `orgEntriesForRole` | 9 |
| `__tests__/services/ai.service.test.ts` | org selection resolves on the org client with org attribution; a fail-closed case throws `org_credential_unavailable`; 401 → `org_credential_rejected` and marks rejected; 429 stays `unavailable` and doesn't mark; no retry on the platform; `ai.usage` carries `credentialId` | 7 |
| `__tests__/utils/secret-redaction.util.test.ts` | message, stack, cause chain, `APICallError` fields, substrings | 5 |
| `__tests__/services/ai-credential-test.service.test.ts` | cause mapping per provider response; one-token cap; timeout → `unreachable`; redaction applied | 7 |
| `__tests__/services/agent-turn-ceiling.service.test.ts` | org agent skips `perDay` but not `perMin`; account read failure keeps caps | 3 |
| `__tests__/tools/visualize-d3.tool.test.ts` and `cost-gate.service` tests | 1 unit on org `chart_codegen`, 80 on platform, 80 on read failure; resolver receives `ctx` | 4 |
| `__tests__/services/ai-model-selection.service.test.ts` | `assertSelectable` refusals for org; `forCall` throws on an org-row read failure; `describe` fills `orgChoices` and the credential fields | 6 |

### API integration

| Test file | Cases | Count |
|---|---|---|
| `__tests__/__integration__/routes/organization-ai-credentials.router.integration.test.ts` | CRUD happy path; masked responses; 403 without the permission; 403 not entitled; 403 provider not allowed; 409 name taken; 409 limit; 422 test failure stores nothing; 409 in use; 404 for another org's id; audit entries without secrets; Replace bumps version and re-tests roles | 14 |
| `__tests__/__integration__/routes/organization-ai-models.router.integration.test.ts` | PATCH to the org account needs both permissions; capability-check failure saves nothing; GET shows the account name to a member | 4 |
| `__tests__/__integration__/db/repositories/organization-ai-credentials.repository.integration.test.ts` | a row copied to another org fails to decrypt (AAD); poison row lists as `undecryptable`; `markRejected` ignores a stale version; FK and check constraint | 4 |
| `__tests__/__integration__/services/organization-delete.service.integration.test.ts` | credentials purged; guard set updated | 1 |
| `__tests__/__integration__/services/org-credential-isolation.integration.test.ts` | two orgs, same provider, stub endpoint records the key per call: each org's calls carry only its key | 2 |
| `__tests__/__integration__/services/secret-leak.integration.test.ts` | plant a known key; drive save, a failing test, a rejected call, the list and the audit read; scan responses, captured logs, audit rows and tool errors for the key and its 8-char substrings | 1 |
| `route-authorization.map.ts` guard | the new routes are classified | 0 (existing guard) |

### Web

| Test file | Cases | Count |
|---|---|---|
| `__tests__/AiCredentialKeyDialog.test.tsx` | fields switch by provider; core schema errors shown; Vertex file read; Replace hides name and provider; axe | 6 |
| `__tests__/AiModelsSection.integration.test.tsx` | subsection hidden without `ai_credential.manage`; upgrade without the entitlement; create → "Use this key for" → PATCH body; delete in use shows the 409 roles; rejected status copy | 6 |
| `__tests__/AiModelPicker.test.tsx` / `AiModelRoleRow.test.tsx` | org account lists `orgChoices` and the account selector; fail-closed notice | 4 |
| `__tests__/api/ai-credentials.api.test.ts` | SDK paths and invalidation keys | 3 |
| `__tests__/troubleshooting` / help findability | new entries findable | 2 |

**Totals ≈ 141 cases.** The migration needs no test of its own: the repository integration suite runs on it.

## Acceptance criteria

- [ ] A saved key never appears in any API response, log line, audit entry or error message (secret-leak integration test).
- [ ] Two orgs on one provider each call with their own key; no client is shared (isolation test).
- [ ] Saving a key that fails its test, or moving a role whose model is below its floor, stores nothing.
- [ ] A rejected org key fails calls with `org_credential_rejected` and marks the credential rejected; nothing retries on the platform.
- [ ] A retired org-account model runs the role default on the same credential when the provider matches; otherwise the call fails closed.
- [ ] An org without `byoModelCredentials` can't save credentials; after a downgrade its org-account roles fail closed with a notice.
- [ ] An install whose BYO policy disallows a provider refuses it on save and at call time.
- [ ] Deleting the org purges its credentials.
- [ ] `agent` on the org's account has no daily cap but keeps the per-minute cap; `visualize_d3` charges 1 unit while `chart_codegen` is on the org's account.
- [ ] Saving a credential changes no role until the org confirms; a credential in use can't be deleted.
- [ ] Mixed setups work: each call runs on exactly the account its role names.
- [ ] Each troubleshooting entry matches the error the org sees.
- [ ] Rotating `ENCRYPTION_KEY` with the old key in `ENCRYPTION_KEYS_PREVIOUS` keeps every stored secret readable.

## Risks & rollback

- **Key leak through a provider error.** Mitigation: redaction on the org path, fixed copy and the planted-key test. The fail mode is closed: an unredactable error still surfaces only fixed copy.
- **Platform billing for an org call.** Mitigation: the org path never falls back, and the isolation and fail-closed tests cover it. The fail mode is closed.
- **Turn caps lifted by mistake.** `accountFor` reads `"platform"` on failure, so caps apply. The fail mode is closed (in our favour).
- **Key-ring misconfiguration** (a wrong `ENCRYPTION_KEY_VERSION`). Boot validation catches it; stored blobs list as `undecryptable` and fail closed, and no data is lost.
- **Bundle budget.** The code is Settings-only. If CI still exceeds the limit, raising the baseline is pre-approved for this ticket.
- **Rollback.** Revert the PR. The migration is additive; leftover credential rows are inert without the code. Delete them with the org-delete path or by hand.

## Files touched

**Core**
- New:
  - `contracts/ai-credentials.contract.ts`
  - `models/organization-ai-credential.model.ts`
- Edit:
  - `registries/ai-model-roles.ts`
  - `contracts/organization-ai-models.contract.ts`
  - `contracts/index.ts`
  - `models/index.ts`
  - `models/permission.model.ts`
  - `content/{troubleshooting,faq,glossary,subprocessors}.util.ts`

**API**
- New:
  - `db/schema/organization-ai-credentials.table.ts`
  - `db/repositories/organization-ai-credentials.repository.ts`
  - `routes/organization-ai-credentials.router.ts`
  - `services/ai-credential-test.service.ts`
  - `services/ai-providers/org-client-cache.ts`
  - `utils/secret-redaction.util.ts`
  - the migration
- Edit:
  - `utils/crypto.util.ts`
  - `environment.ts`
  - `db/schema/{organization-ai-models.table,index,zod,type-checks}.ts`
  - `db/repositories/index.ts`
  - `routes/{protected,organization-ai-models}.router.ts`
  - `config/{ai-catalog.config,swagger.config}.ts`
  - `services/{ai.service,ai-model-selection.service,agent-turn-ceiling.service,cost-gate.service,tools.service,organization-delete.service,permission.service,permission-refusal}.ts`
  - `tools/visualize-d3.tool.ts`
  - `constants/api-codes.constants.ts`
  - `__tests__/config/route-authorization.map.ts`

**Web**
- New:
  - `api/ai-credentials.api.ts`
  - `utils/use-byo-model-credentials-entitled.util.ts`
- Edit:
  - `api/{sdk,keys}.ts`
  - `components/{AiModelsSection,AiProviderAccounts,AiCredentialKeyDialog,AiCredentialUseForDialog,AiModelPicker,AiModelRoleRow}.component.tsx`
  - `utils/ai-models-view.util.ts`, `utils/ai-account-name.util.ts`
  - the stories and fixtures

**Deploy and docs**
- `deploy/helm/portalai/{values.yaml,values.schema.json,README.md,templates/_env.tpl}`
- `docs/DEPLOYMENT_SECURITY_REVIEW.md`
- `apps/api/.env.example`
- `release-notes/unreleased/1181-own-provider-accounts.md`

## Next step

`docs/ORG_PROVIDER_CREDENTIALS.plan.md` sequences this as about 8 TDD slices on this branch:
1. crypto AAD and key ring;
2. the contracts, model, table, migration and repository, with org-delete purge;
3. RBAC, entitlement and the credential routes, with the key test;
4. the org account in selections and resolution, the client cache and failing closed;
5. redaction, rejection status and the leak and isolation tests;
6. billing per role;
7. the Settings wiring;
8. docs, Helm and the release note.
