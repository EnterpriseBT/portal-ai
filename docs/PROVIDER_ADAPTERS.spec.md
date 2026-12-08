# Provider adapters and the model catalog — Spec

Pins the install-level model catalog, its named connections, the provider registry behind `AiService.resolveModel`, and the boot guard that checks them. Discovery: `docs/PROVIDER_ADAPTERS.discovery.md` (confirmed 2026-12-08). Issue: #1176, a child of epic #1175. The epic's decisions are in `docs/AI_MODEL_CONTROL.discovery.md`.

## Key decisions (flag for review)

1. **Named connections + a catalog, as JSON env vars.** The new variables are `AI_CONNECTIONS`, `AI_MODEL_CATALOG` and `AI_BYO_POLICY`. A connection never holds a secret: it names the env var that does, or uses the platform's ambient identity. Unset, empty or `none` means the implicit `anthropic` connection and today's three entries. An install that sets nothing behaves exactly as before.
2. **SaaS ships no config change.** CloudFormation is untouched and SaaS resolves the implicit catalog, so #1177 already has three models to tier. A platform-account provider other than Anthropic on SaaS waits for #1182's DPA notice. **This refines discovery's open question 1:** no `ai-model-catalog` SSM parameter yet. ECS `ValueFrom` can't be optional, and nothing needs it until #1177 does.
3. **`SUBPROCESSORS` gains no entries here.** The public list is SaaS's, and the parity test fails on a published processor the API never reaches. Each operator-chosen provider is documented in the Helm README and the security review §1 as the operator's own choice. #1182 adds a platform entry when SaaS uses one. **This deviates from the ticket's deliverable list. Confirm.**
4. **Schema portability by rewriting, not transforming.** The five response schemas drop unions, optional fields, number bounds and `minLength`. Non-empty strings are enforced by a `.refine`, which zod doesn't emit into JSON schema but still validates.
5. **`structuredOutput: "json"` is valid only on `openai-compatible`.** That's the one SDK provider that takes `supportsStructuredOutputs: false`. Every other type is native.
6. **Bedrock's older API version for Claude ≤ 4.6** isn't a config field. The Bedrock adapter sends what the AI SDK's Converse path needs, and a stub test pins the request body. If a Claude 4.5/4.6 model needs a pinned version that the SDK doesn't set, slice 3 adds it to the adapter, not the catalog. **Confirm.**
7. **Fail closed at boot, no failover at runtime.** Every config problem is collected and reported at once under `AI_MODEL_CONFIG_INVALID`. A provider outage stays today's status-classified `AiCallError`. No role silently moves to another provider.

## Scope

### In scope
- Catalog and connection config, the BYO policy shape, the boot guard and `checkCapabilityFloor`.
- A provider registry and adapters for `anthropic`, `bedrock`, `azure`, `vertex` (Claude and Gemini), `openai` and `openai-compatible`.
- Per-type options mappers (reasoning, cache markers), with drops logged at boot.
- Portable response schemas.
- Attribution widened with the catalog id, display name and connection type.
- Helm values, `.env.example`, the security review §1, egress parity, and the boundary and zod guards.

### Out of scope
- Tier narrowing (#1177), the org's choice (#1179), org credentials, the save-time test call and enforcing the BYO policy (#1181).
- SaaS platform providers other than Anthropic, and `SUBPROCESSORS` entries for them (#1182).
- Prompt variants per provider, and in-cluster quality verdicts (#1223).

## Surface

### `packages/core/src/registries/ai-model-roles.ts`

```ts
export const AI_CONNECTION_TYPES = ["anthropic", "bedrock", "azure", "vertex", "openai", "openai-compatible"] as const;
export type AiConnectionType = (typeof AI_CONNECTION_TYPES)[number];
export interface AiAttribution {
  role: AiModelRole;
  modelId: string;      // catalog id
  displayName: string;  // catalog displayName, e.g. "Claude Haiku 4.5"
  provider: AiConnectionType;
  account: AiAccount;   // still "platform"
}
```

`AiProvider` is removed and its importers switch to `AiConnectionType`. There is no compatibility alias (house rule).

### `apps/api/src/config/ai-catalog.config.ts` (new, pure)

Zod schemas, internal config. They aren't request contracts, so `.strict()` is used for typo safety.

```ts
const Id = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const EnvName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

export const AiConnectionSchema = z.discriminatedUnion("type", [
  z.object({ id: Id, type: z.literal("anthropic"), apiKeyEnv: EnvName.default("ANTHROPIC_API_KEY"), baseURL: z.url().optional() }).strict(),
  z.object({ id: Id, type: z.literal("bedrock"), region: z.string().min(1),
             accessKeyIdEnv: EnvName.optional(), secretAccessKeyEnv: EnvName.optional(), sessionTokenEnv: EnvName.optional() }).strict(),
  z.object({ id: Id, type: z.literal("azure"), resourceName: z.string().optional(), baseURL: z.url().optional(),
             apiKeyEnv: EnvName, apiVersion: z.string().optional() }).strict(),
  z.object({ id: Id, type: z.literal("vertex"), project: z.string().min(1), location: z.string().min(1),
             credentialsJsonEnv: EnvName.optional() }).strict(),
  z.object({ id: Id, type: z.literal("openai"), apiKeyEnv: EnvName, baseURL: z.url().optional(), organization: z.string().optional() }).strict(),
  z.object({ id: Id, type: z.literal("openai-compatible"), baseURL: z.url(), apiKeyEnv: EnvName.optional() }).strict(),
]);

export const AiCatalogEntrySchema = z.object({
  id: Id,
  connection: Id,
  model: z.string().min(1),             // the provider's model string (Azure: the deployment name)
  displayName: z.string().min(1).max(60),
  roles: z.array(z.enum(AI_MODEL_ROLES)).min(1),
  capabilities: z.object({
    tools: z.boolean(),
    streaming: z.boolean(),
    structuredOutput: z.enum(["native", "json", "none"]),
    contextTokens: z.number().int().positive(),
    reasoning: z.boolean().default(false),
  }).strict(),
  byoOnly: z.boolean().default(false),
  deprecated: z.object({ retiresOn: z.iso.date() }).strict().optional(),
}).strict();

export const AiByoPolicySchema = z.object({
  enabled: z.boolean(),
  connectionTypes: z.array(z.enum(AI_CONNECTION_TYPES)),
}).strict().refine((p) => !p.enabled || p.connectionTypes.length > 0, "an enabled policy names at least one connection type");

export type AiConnection = z.infer<typeof AiConnectionSchema>;
export type AiCatalogEntry = z.infer<typeof AiCatalogEntrySchema>;
export type AiByoPolicy = z.infer<typeof AiByoPolicySchema>;

export interface AiConfig {
  connections: ReadonlyMap<string, AiConnection>;
  catalog: readonly AiCatalogEntry[];          // every entry as configured, retired included
  roleDefaults: Record<AiModelRole, string>;   // catalog ids
  byoPolicy: AiByoPolicy;                      // default { enabled: false, connectionTypes: [] }
  promptCaching: boolean;
}

export const AI_CONNECTIONS_ENV_VAR = "AI_CONNECTIONS";
export const AI_MODEL_CATALOG_ENV_VAR = "AI_MODEL_CATALOG";
export const AI_BYO_POLICY_ENV_VAR = "AI_BYO_POLICY";

/** The implicit config when AI_CONNECTIONS / AI_MODEL_CATALOG are unset, "" or "none". */
export const DEFAULT_CONNECTION: AiConnection;   // { id: "anthropic", type: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY", baseURL: env.ANTHROPIC_BASE_URL || undefined }
export const DEFAULT_CATALOG: readonly AiCatalogEntry[];
// claude-sonnet-4-6 "Claude Sonnet 4.6", claude-opus-4-8 "Claude Opus 4.8",
// claude-haiku-4-5-20251001 "Claude Haiku 4.5": connection "anthropic", every
// role, { tools, streaming, structuredOutput: "native", contextTokens: 200000,
// reasoning: true }. Ids unchanged, so existing AI_MODEL_<ROLE> values still resolve.

export const ROLE_CAPABILITY_FLOOR: Record<AiModelRole, (c: AiCatalogEntry["capabilities"]) => string[]>;
/** Every unmet floor requirement for `entry` serving `role`; [] when it qualifies. Exported for #1181. */
export function checkCapabilityFloor(entry: AiCatalogEntry, role: AiModelRole): string[];

/** Whether an entry is past its retirement date at `now` (UTC calendar day). */
export function isRetired(entry: AiCatalogEntry, now: number): boolean;

/** A recognisable moving alias in `model` for `type`, or null. */
export function aliasProblem(type: AiConnectionType, model: string): string | null;

/** Pure. Collects every problem and throws one AiModelConfigError listing them all. */
export function resolveAiConfig(env: AiConfigEnv, now?: number): { config: AiConfig; warnings: string[] };
```

**Floor** (the epic's Decision 3):
- `agent`: `tools`, `streaming` and `contextTokens ≥ 65536`.
- `chart_codegen`: `contextTokens ≥ 16384`.
- `spreadsheet_interpret`, `api_field_classifier`, `api_transform_suggester` and `view_filter_suggester`: `structuredOutput !== "none"`.

Messages read like `"tool calling"`, `"streaming"`, `"a context of at least 65,536 tokens (declares 32,768)"` and `"structured output"`.

**Alias patterns** (`aliasProblem`):
- Any type: a model containing `latest` as a segment (`-latest`, `:latest`, `@latest`, `/latest`).
- `anthropic`: none beyond that. Undated 4.6+ ids are pinned.
- `openai`: a family name with no date suffix (`gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gpt-4.1-mini`, `gpt-4.1-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `o1`, `o3`, `o3-mini`, `o4-mini`). The list lives in the function, with one test per pattern.
- `bedrock`: an `anthropic.` model without a regional profile prefix (`us.`, `eu.`, `apac.`, `global.`), with the hint `"use the inference profile id, e.g. us.anthropic.claude-sonnet-4-6"`.
- `azure`: none, because the model is the operator's deployment name, which Azure pins to a version.
- `vertex` and `openai-compatible`: none beyond `latest`. Undated Claude 4.6+ ids are pinned, and in-cluster names are the operator's responsibility (stated in the README).

**Connections and catalog when set:**
- The implicit `anthropic` connection is always present unless `AI_CONNECTIONS` defines its own `anthropic` id. It is lazy, so an install whose catalog never names it makes no call to Anthropic.
- Its secret is **not** checked at boot, so an install without `ANTHROPIC_API_KEY` boots as today.
- A set `AI_MODEL_CATALOG` replaces the default catalog entirely.

**`resolveAiConfig` problems:** each problem is one line, and all of them are reported together.

1. `AI_CONNECTIONS` / `AI_MODEL_CATALOG` / `AI_BYO_POLICY` isn't JSON, or fails its schema. The message names the variable, the first issue's path and its message.
2. A duplicate connection id, or a duplicate catalog id.
3. An entry names an unknown connection.
4. An explicitly configured connection's named secret env var is unset or blank (`apiKeyEnv` for `anthropic`, `azure` and `openai`, and for `openai-compatible` when given), or only one of Bedrock's key-id/secret pair is given.
5. An Azure connection with neither `resourceName` nor `baseURL`, or with both.
6. `structuredOutput: "json"` on a connection whose type isn't `openai-compatible`.
7. An entry below the floor of a role it lists. The message carries the entry, the role and each unmet requirement.
8. A recognisable alias.
9. A role default (`AI_MODEL_<ROLE>`, else `AI_ROLE_SETTINGS[role].defaultModelId`) that isn't in the catalog, doesn't list the role, is `byoOnly`, or is `deprecated`. An empty `AI_MODEL_<ROLE>` keeps today's message.
10. `AI_PROMPT_CACHING` isn't `on` or `off` (today's message).

**Warnings:**
- An entry already retired at boot (it stays in `catalog` but no default may name it).
- Each setting a connection type drops (see the mappers below).

`AiConfigEnv` is `AiModelEnv` plus the three new variables and, because problem 4 has to check named secret variables, the whole of `process.env` (an injected `Record<string, string | undefined>`).

### `apps/api/src/config/ai-models.config.ts` (edit)

- `AI_MODELS`, `AiModelEntry`, `parseRoleOverride`, `roleModel` and `assertAiModelConfig` are **removed**. Their checks move into `resolveAiConfig`.
- `AI_ROLE_SETTINGS`, `AI_ROLE_ENV_VARS`, `parsePromptCaching`, `roleCache` and `AiModelConfigError` stay.
- New in `ai-catalog.config.ts` (beside `resolveAiConfig`, so `ai-models.config.ts` doesn't import it back), memoized, read once:

```ts
/** Boot: resolve from the env (throwing on a bad config), keep it, return warnings. */
export function initAiConfig(env?: AiConfigEnv): { config: AiConfig; warnings: string[] };
export function getAiConfig(): AiConfig;
export function setAiConfigForTesting(config: AiConfig | undefined): void;

/** The active entry serving `role` (its default; #1179 adds the org's choice). */
export function roleEntry(role: AiModelRole, config?: AiConfig): AiCatalogEntry;

/** The connection serving `entry`. */
export function entryConnection(entry: AiCatalogEntry, config?: AiConfig): AiConnection;

/** Every non-retired, non-byoOnly entry that lists `role`. For #1177 and #1179. */
export function entriesForRole(role: AiModelRole, now?: number, config?: AiConfig): AiCatalogEntry[];
```

`apps/api/src/index.ts` replaces `assertAiModelConfig()` with `initAiConfig(process.env)` and logs the following. Fatal stays `AI_MODEL_CONFIG_INVALID`, with no new `ApiCode`.

- Each warning, at `warn`.
- `"AI model roles resolved"`, carrying `{ aiModels: {role: id}, connections: {id: type}, catalog: n, promptCaching }`.

### `apps/api/src/services/ai-providers/` (new; the only place a provider package is imported)

```ts
// provider-registry.ts
export class ProviderRegistry {
  /** One SDK provider per (connection id, structured-output mode), built lazily and memoized. */
  static languageModel(entry: AiCatalogEntry, config?: AiConfig): LanguageModel;
  static mapper(type: AiConnectionType): ProviderOptionsMapper;
  /** Tests: every provider built after this uses `fetch`; clears the memo. */
  static setFetchForTesting(fetch: typeof globalThis.fetch | undefined): void;
}

// types.ts
export interface ProviderOptionsMapper {
  /** Provider options for a role's reasoning on `entry`, or null when dropped. */
  reasoning(reasoning: AiReasoning, entry: AiCatalogEntry): ProviderOptions | null;
  /** The per-message cache marker for `ttl`, or null when the provider caches
   *  automatically or not at all (then no markers are written). */
  cacheMarker(ttl: "5m" | "1h", entry: AiCatalogEntry): ProviderOptions | null;
  /** Boot warnings for settings this type drops for `entry` under its roles. */
  drops(entry: AiCatalogEntry): string[];
}
```

| Type | Package / factory | Auth | `reasoning` | `cacheMarker` |
|---|---|---|---|---|
| `anthropic` | `@ai-sdk/anthropic` `createAnthropic` | `apiKeyEnv`, `baseURL` | today's `{anthropic:{thinking:{type:"adaptive"}, effort}}` | `{anthropic:{cacheControl:{type:"ephemeral", ttl}}}` |
| `bedrock` | `@ai-sdk/amazon-bedrock` `createAmazonBedrock` | named keys, else the default AWS chain (`fromNodeProviderChain`) | Anthropic thinking/effort under `bedrock`, if slice 3's stub shows it on the wire; else null + drop warning | `{bedrock:{cachePoint:{type:"default"}}}` for `anthropic.` models (TTL "1h" is sent as the default point and noted in `drops`); null otherwise |
| `vertex` | `@ai-sdk/google-vertex` (Gemini) / `@ai-sdk/google-vertex/anthropic` (a model starting `claude-`) | `credentialsJsonEnv` (JSON service-account) else ADC | Claude: as Anthropic if on the wire, else dropped; Gemini: `thinkingConfig` budget by level | Claude: Anthropic marker; Gemini: null (implicit) |
| `openai` | `@ai-sdk/openai` `createOpenAI` | `apiKeyEnv`, `baseURL`, `organization` | `{openai:{reasoningEffort}}` when `capabilities.reasoning`, else null | null (automatic) |
| `azure` | `@ai-sdk/azure` `createAzure` | `apiKeyEnv`, `resourceName`/`baseURL`, `apiVersion` | as OpenAI under `azure` | null (automatic) |
| `openai-compatible` | `@ai-sdk/openai-compatible` `createOpenAICompatible({ name: id, baseURL, supportsStructuredOutputs: structuredOutput === "native" })` | optional `apiKeyEnv` | null (dropped) | null (server prefix caching) |

`max` maps to OpenAI's `high`. Every factory receives `fetch` only under test, so operator endpoints use the global `fetch` and **never `guardedFetch`**. A test asserts that no `ai-providers` file imports `guarded-fetch.util`.

### `apps/api/src/services/ai.service.ts` (edit)

- `resolveModel(ctx)`:
  - `entry = roleEntry(ctx.role)`; `model = testModels.get(role) ?? ProviderRegistry.languageModel(entry)`.
  - `providerOptions` comes from `mapper.reasoning(...)` (omitted when null).
  - Attribution is `{role, modelId: entry.id, displayName: entry.displayName, provider: connection.type, account: "platform"}`.
- `withCacheControl` / `markSystem` / `applyCachePlan` / `markStep` take the marker from `mapper.cacheMarker(ttl, entry)`. When it's null, the call goes out unmarked: a null marker means no cache plan.
- `getAnthropic` and `buildAnthropicSettings` move into `ai-providers/anthropic.provider.ts`.
- `cacheWritesByTtl` keeps reading `providerMetadata.anthropic` and adds `providerMetadata.bedrock.usage.cacheWriteInputTokens` to the untimed `cacheWriteTokens`. It already comes from `inputTokenDetails`, so nothing new is needed for the other providers.

### Response schemas (portable)

- `packages/spreadsheet-parsing/src/interpret/llm/schema.ts`:
  - `columnDefinitionId: z.string().refine(nonEmpty).nullable()`;
  - `rationale: z.string().nullable()`;
  - `sourceHeader` and `name` use `.refine(nonEmpty)`.
  - Consumers treat a null `rationale` as absent.
- `adapters/rest-api/jsonata-suggest.ai.ts`: `expression: z.string().refine(nonEmpty)`.
- `services/curated-view-filter-suggest.ai.ts`: `filterSql` the same.
- `adapters/rest-api/classifier.ai.ts`: already portable; it joins the test.

**Portable** means that `z.toJSONSchema(schema)` has:
- no `anyOf` except a two-member `{T, null}`;
- no `oneOf` or `allOf`;
- no `additionalProperties` other than `false`;
- no `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength` or `pattern`;
- every property required.

### Helm (`deploy/helm/portalai`)

`values.yaml` gains:

```yaml
ai:
  connections: []        # list of AI_CONNECTIONS objects; secrets via `secrets` (e.g. OPENAI_API_KEY)
  catalog: []            # list of AI_MODEL_CATALOG entries
  roleDefaults: {}       # role → catalog id, rendered as AI_MODEL_<ROLE>
  promptCaching: ""      # "", "on" or "off"
  byoPolicy: { enabled: false, connectionTypes: [] }
```

- `_env.tpl` renders `AI_CONNECTIONS` / `AI_MODEL_CATALOG` as `toJson` when the list is non-empty, `AI_BYO_POLICY` only when `enabled`, each `roleDefaults` key as its `AI_MODEL_<ROLE>`, and `AI_PROMPT_CACHING` when set. As with email, a key already in `config` keeps its value.
- `values.schema.json` types `ai` loosely: arrays of objects, `roleDefaults` keys limited to the six roles. The API is the validator.
- README: an `ai.*` values table, an "AI providers" section (an in-cluster vLLM example with IRSA for Bedrock, the pinning responsibility, and the guard bypass), and the Egress section listing each provider type's host plus the `extraEgress` the operator adds.

### Other docs and guards

- `.env.example`: a commented AI providers block with a vLLM example.
- `DEPLOYMENT_SECURITY_REVIEW.md` §1: the AI rows say the destination is "Anthropic (SaaS); on an install, the operator's catalog: Anthropic, Bedrock, Azure OpenAI, Vertex, OpenAI or an in-cluster endpoint", with choices `on / self-host / in-cluster / drop`.
- `subprocessor-egress-parity.test.ts`: `AI_CONNECTIONS`, `AI_MODEL_CATALOG` and `AI_BYO_POLICY` → `"anthropic"`, since on SaaS they resolve to Anthropic only, with a comment pointing at #1182.
- `ai-provider-boundary.guard.test.ts`: allowed importers become `services/ai-providers/**`, `ai.service.ts` and `ai-models.config.ts` (`providerOptions` only).
- `ai-sdk-zod.guard.test.ts`: `it.each` gains the five packages.

## Migration
None. No schema change.

## Seed
None.

## TDD test plan

Run from each package: `cd apps/api && npm run test:unit`, `cd packages/spreadsheet-parsing && npm run test:unit`, `cd packages/core && npm run test:unit`.

### `apps/api/src/__tests__/config/ai-catalog.config.test.ts` (new)
1. Unset, `""` and `none` → the default connection and catalog, the default role ids, and no warnings.
2. A valid two-connection catalog (vLLM + Bedrock) resolves; `entriesForRole` lists several entries per role.
3. Each of problems 1–10 refuses, and one config with five problems lists all five.
4. `checkCapabilityFloor` per role, at each boundary (65,535 / 65,536; 16,383 / 16,384; `none`).
5. `aliasProblem`: one case per pattern, plus pinned ids that pass (`claude-sonnet-4-6`, `us.anthropic.claude-sonnet-4-6-v1:0`, `gpt-4o-2024-08-06`).
6. `isRetired` the day before, of and after `retiresOn` (UTC). A retired entry gives a warning, not an error; a retired role default is an error.
7. A `byoOnly` entry is never returned by `entriesForRole` and can't be a default.
8. A secret named by `apiKeyEnv` but unset refuses, and the message names the variable, never a value.

About 34 cases.

### `apps/api/src/__tests__/services/ai-providers/provider-registry.test.ts` (new)
9. One provider per connection: memoized, rebuilt after `setFetchForTesting`.
10. `openai-compatible` builds separate providers for `native` and `json` entries on one connection.
11. Each mapper's `reasoning`, `cacheMarker` and `drops` per type (table-driven).
12. No `ai-providers` file imports `guarded-fetch.util`.

About 12 cases.

### `apps/api/src/__tests__/services/ai-providers/provider-wire.test.ts` (new; HTTP stub per type via the injected `fetch`)
13. Per type (×6), a `generateText`, a streamed tool call, and a `generateObject` on a portable schema each reach the stub's host and parse the response.
14. Anthropic and Bedrock-Claude cache markers appear on the wire; OpenAI-family requests carry none.
15. Bedrock and Vertex-Claude reasoning: the request body either carries thinking/effort or is asserted to omit it, matching the mapper (this is where Key decision 6 and discovery's open question 3 are settled).
16. Every role on one `openai-compatible` connection: every request goes to that host and no other (acceptance 2).

About 22 cases.

### `apps/api/src/__tests__/services/ai.service.test.ts` (extend)
17. Attribution carries the catalog id, display name and connection type.
18. A null cache marker → no `providerOptions` cache keys on the system, tools or messages.
19. A dropped reasoning setting → no `providerOptions` on the call.

About 5 cases.

### Schema portability: `apps/api/src/__tests__/ai-schema-portability.test.ts` (new)
20. Each of the five response schemas meets the portability rules.
21. An empty string still fails zod validation.

About 7 cases.

### Guards and existing suites (extend)
- Boundary guard (new allow-list), zod guard (five packages), egress parity (three variables).
- `ai-models.config.test.ts`: the removed functions' cases move to the catalog test, and the caching cases stay.
- `spreadsheet-parsing` `schema.test.ts`: the nullable `rationale` and `columnDefinitionId`.

About 8 cases.

**Totals ≈ 88 cases.**

## Acceptance criteria

- [ ] Each connection type serves every role its entries allow, proven by the wire tests against a stub per type.
- [ ] An install with every role on an `openai-compatible` connection sends no request to any other host.
- [ ] A floor miss, a default missing from the catalog, a connection missing its settings or secret, a recognisable alias, or a deprecated default stops the API at boot, listing every problem.
- [ ] A catalog with several entries per role boots, and `entriesForRole` returns each one.
- [ ] With none of the new variables set, the config resolves to today's three models and roles, and existing `AI_MODEL_<ROLE>` values still work.
- [ ] Prompt caching markers go out on Anthropic, Bedrock-Claude and Vertex-Claude. Other types send none, and each drop is logged once at boot.
- [ ] Every AI log line and every attribution names the catalog id and the connection type.
- [ ] `helm template` with an `ai.catalog` renders valid JSON env, and without one renders no `AI_*` keys.

## Risks & rollback

- **An AI SDK provider package diverges from `ai` 6.0.280's provider spec**, for example in zod or provider-utils versions. The zod guard and type-check catch it. Pin each package to the major that depends on `@ai-sdk/provider` 3.x.
- **The portable schemas change model behaviour.** A nullable `rationale` may come back null more often. Consumers already treat it as optional, and the existing interpret tests cover it.
- **Bedrock's or Vertex's thinking options aren't forwarded.** They're dropped with a boot warning, so cost and quality differ quietly rather than erroring. #1223 measures it live.
- **Boot now fails on a config that used to boot.** Only for installs that set the new variables, which none do today. Unset paths are pinned by acceptance 5.
- **Rollback.** Revert the PR inside the epic branch. Nothing persists, since there's no migration or stored ids.

## Files touched

- **Core:** edit `packages/core/src/registries/ai-model-roles.ts`.
- **API config:** new `apps/api/src/config/ai-catalog.config.ts`; edit `config/ai-models.config.ts`, `environment.ts` and `index.ts`.
- **API providers and service:**
  - new `services/ai-providers/{provider-registry,types,anthropic.provider,bedrock.provider,vertex.provider,openai.provider,azure.provider,openai-compatible.provider}.ts`;
  - edit `services/ai.service.ts`.
- **Schemas:** edit `packages/spreadsheet-parsing/src/interpret/llm/schema.ts` and its consumers in `services/spreadsheet-parsing-llm.service.ts`; edit `adapters/rest-api/jsonata-suggest.ai.ts` and `services/curated-view-filter-suggest.ai.ts`.
- **Script:** edit `scripts/measure-agent-prefix.ts`. It refuses unless the agent's entry is on an `anthropic` connection.
- **Packages:** `apps/api/package.json` + lockfile gain `@ai-sdk/amazon-bedrock`, `@ai-sdk/azure`, `@ai-sdk/google-vertex`, `@ai-sdk/openai` and `@ai-sdk/openai-compatible`.
- **Tests:**
  - new: `ai-catalog.config.test.ts`, `ai-providers/provider-registry.test.ts`, `ai-providers/provider-wire.test.ts`, `ai-schema-portability.test.ts`;
  - edit: `ai.service.test.ts`, `ai-models.config.test.ts`, `ai-provider-boundary.guard.test.ts`, `ai-sdk-zod.guard.test.ts`, `subprocessor-egress-parity.test.ts` and spreadsheet-parsing `schema.test.ts`.
- **Helm:** `deploy/helm/portalai/{values.yaml,values.schema.json,templates/_env.tpl,README.md}`.
- **Docs:** `apps/api/.env.example` and `docs/DEPLOYMENT_SECURITY_REVIEW.md`.
- **Release note:** `release-notes/unreleased/1176-provider-adapters.md`, `kind: none` (install config only; users see nothing until #1180).

## Next step

`docs/PROVIDER_ADAPTERS.plan.md` slices this into about seven TDD commits on `feat/1176-provider-adapters`:
1. The catalog and config with the boot guard, still Anthropic-only.
2. The registry and mapper seam, with Anthropic moved behind it.
3. Bedrock and Vertex.
4. OpenAI, Azure and OpenAI-compatible.
5. Portable schemas.
6. Attribution and usage.
7. Helm, docs and guards.
