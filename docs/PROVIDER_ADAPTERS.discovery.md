# Provider adapters and the model catalog — Discovery

**Issue:** [EnterpriseBT/portal-ai#1176](https://github.com/EnterpriseBT/portal-ai/issues/1176) · Feature · child of epic #1175 (branch `epic/ai-model-control`)

**Why this exists.** #1172 sends every model call through `AiService`, but `AiService.resolveModel` always ends in `getAnthropic()(entry.model)`. The model list is three Anthropic entries fixed in code, and an install's only control is `ANTHROPIC_BASE_URL`. A customer who wants AI on a model it controls, whether Bedrock in its own AWS account or vLLM inside its cluster, has nowhere to plug it in. The tier (#1177) and the org (#1179) also need a list of models to narrow and pick from, and none exists.

This is the install-level layer of the epic. It is a **provider registry** behind #1172's single seam, plus an operator-declared **model catalog**. Each catalog entry names a model, the connection that serves it, the roles it may take and the capabilities the operator vouches for. Boot checks it, and every later layer refers to it by id.

The epic's discovery (`docs/AI_MODEL_CONTROL.discovery.md`) already settles the provider verdicts (Decision 1), per-role fallback (Decision 2), the capability floor (Decision 3), caching (Decision 8) and the guard bypass for operator endpoints (Recommendation 6). This doc doesn't reopen them. It decides how they become configuration and code.

## The current shape

### The AI service and its one seam

| Piece | Location | Today |
|---|---|---|
| Roles | `packages/core/src/registries/ai-model-roles.ts:11` | `AI_MODEL_ROLES` (six), `AI_MODEL_ROLE_INFO` (vendor-free names) |
| Provider type | `ai-model-roles.ts:59` | `AiProvider = "anthropic"`, commented "Grows with #1176" |
| Attribution | `ai-model-roles.ts:65` | `AiAttribution {role, modelId, provider, account:"platform"}`, returned by every wrapper; only logs read it |
| Model list | `apps/api/src/config/ai-models.config.ts:30` | `AI_MODELS`: three `{id, provider, model}` entries, all Anthropic; the header calls it "the seed of the model catalog #1176 builds out" |
| Role settings | `ai-models.config.ts:76` | `AI_ROLE_SETTINGS`: `defaultModelId`, provider-neutral `reasoning`, `timeout`, `maxRetries`, `cache` |
| Overrides | `ai-models.config.ts:124,154,176` | `AI_MODEL_<ROLE>` → `parseRoleOverride` → `roleModel(role, env)` |
| Boot guard | `ai-models.config.ts:212`; `apps/api/src/index.ts:106` | `assertAiModelConfig()` → fatal `AI_MODEL_CONFIG_INVALID` |
| Provider | `apps/api/src/services/ai.service.ts:44,62` | `buildAnthropicSettings` (key + optional base URL); `getAnthropic()`, memoized |
| **The seam** | `ai.service.ts:507` | `AiService.resolveModel(ctx)` → `getAnthropic()(entry.model)` |
| Reasoning | `ai.service.ts:168` | hard-coded `{anthropic:{thinking:{type:"adaptive"}, effort}}` |
| Caching | `ai.service.ts:247-292` (plan), `:298` (apply) | `CachePlan`/`cacheMarkers()` are provider-neutral; `withCacheControl()` writes `providerOptions.anthropic.cacheControl` |
| Usage log | `ai.service.ts:187` | reads `providerMetadata.anthropic.usage.cache_creation` |
| Errors | `ai.service.ts:77-142` | `AiCallError` classified by HTTP status only, so already provider-agnostic |
| Boundary guard | `__tests__/ai-provider-boundary.guard.test.ts` | only `ai.service.ts` and `ai-models.config.ts` may import a provider package or set `providerOptions` |

### Call sites (the only callers of `AiService`)

| Role | Call | Shape |
|---|---|---|
| `agent` | `services/portal.service.ts:1263` | `stream` with stable + variable system messages, tools, `prepareStep: narrationStepPrep()` (`:330`), `stopWhen` (`:173`) |
| `chart_codegen` | `tools/visualize-d3.tool.ts:144` | `generateText`, reasoning `high`, retry loop |
| `spreadsheet_interpret` | `services/spreadsheet-parsing-llm.service.ts:80` | `generateObject`; confidence is clamped after the call because Anthropic's schema rejects min/max (`:240`) |
| `api_field_classifier` | `adapters/rest-api/classifier.ai.ts:122` | `generateObject` (`ClassificationResponseSchema`, `:48`) |
| `api_transform_suggester` | `adapters/rest-api/jsonata-suggest.ai.ts:74` | `generateObject` (`:37`) |
| `view_filter_suggester` | `services/curated-view-filter-suggest.ai.ts:139` | `generateObject` (`:112`) |

`scripts/measure-agent-prefix.ts:31,94` calls Anthropic directly to count tokens, and it requires the agent's provider to be `anthropic`.

### Config, deploy and egress surfaces

| Surface | Location | Today |
|---|---|---|
| Env | `apps/api/src/environment.ts:81-98` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, six `AI_MODEL_*`, `AI_PROMPT_CACHING` |
| Pattern to copy | `config/email.config.ts:137,328` | pure `resolve…` that collects every problem, plus an async `assert…` with injected checks, wired in at `index.ts:133` |
| `.env.example` | `apps/api/.env.example:105-131` | Anthropic key, base URL, commented `AI_MODEL_*`, caching |
| Helm | `values.yaml:110-127,332`; `_env.tpl:88`; `values.schema.json:30`; README `:142,177,325-352` | no `ai:` block: AI vars are comments under `config`, the key goes in `secrets` |
| CloudFormation | `infra/cloudformation/backend.yml:70,407,792` | `ANTHROPIC_API_KEY` only; no `AI_MODEL_*` |
| Egress parity | `__tests__/subprocessor-egress-parity.test.ts:32,58-67,104,261` | every `process.env.X` is in `EGRESS` (→ subprocessor id) or `INTERNAL` |
| Subprocessors | `packages/core/src/content/subprocessors.util.ts:17,89,100` | Anthropic `usedWhen: null`; a conditional entry uses a lower-case "when …" phrase |
| Security review | `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 `:21-26`, `:55`, `:123,133,144` | one row per role, all Anthropic |
| `guardedFetch` | `utils/guarded-fetch.util.ts:1-30,153` | webhook, REST connector and toolpack calls only; model calls already use the global `fetch` |
| SDK packages | `apps/api/package.json:51,59,92` | `ai` 6.0.280, `@ai-sdk/anthropic` 3.0.117, zod 4; no other provider is installed. `__tests__/ai-sdk-zod.guard.test.ts:41` checks each provider shares the API's zod |

## The design space

### Decision 1 — Where providers are configured: provider types vs named connections

- **A. One config per provider type.** For example `OPENAI_API_KEY` and `OPENAI_COMPATIBLE_BASE_URL`.
- **B. Named connections.** `AI_CONNECTIONS` lists `{id, type, …settings}` and each catalog entry names a connection. An install can run two vLLM servers (Decision 1 of the epic picks gpt-oss-120b and Qwen3.6-27B, each on its own GPU) or Bedrock in two regions. Several versions from one provider share a connection's credentials, as the ticket requires.

| | A | B |
|---|---|---|
| Two in-cluster endpoints | Impossible | Two connections |
| Bedrock in two regions | Impossible | Two connections |
| Config size | Smallest | One extra list |
| BYO (#1181) | Needs a new shape | An org credential is just another connection, owned by the org |

**Lean: B.** The in-cluster story needs more than one endpoint per type. #1181's org credential then has the same shape as an operator connection, one level down.

### Decision 2 — How the catalog is expressed

- **A. JSON in env vars.** `AI_CONNECTIONS` and `AI_MODEL_CATALOG`. Helm renders both from structured `ai.connections` and `ai.catalog` values.
- **B. A mounted file.** `AI_CONFIG_FILE` points at YAML: a ConfigMap in Helm, but a file to bake or mount on ECS.
- **C. One env var per entry.** For example `AI_MODEL_CATALOG_0_ID`: unreadable, and it has no ordering.

| | A | B | C |
|---|---|---|---|
| Helm | Typed values → JSON | ConfigMap + mount | Many vars |
| ECS / SaaS | One SSM parameter | Needs a volume or a baked image | Many params |
| Same shape everywhere (CLIs stay deployment-agnostic) | Yes | Diverges | Yes |
| Secrets kept out of it | Yes, connections name a secret env var | Yes | Yes |

**Lean: A.** One shape for Helm, ECS and local `.env`. Connections never hold a secret: they name the env var that does (`apiKeyEnv`), or use the platform's ambient identity (the AWS chain or IRSA for Bedrock, workload identity or `GOOGLE_APPLICATION_CREDENTIALS` for Vertex). So the Helm Secret and the SSM SecureStrings stay the only secret stores. Unset means today's three Anthropic entries on an implicit `anthropic` connection built from `ANTHROPIC_API_KEY`/`ANTHROPIC_BASE_URL`, so an install that sets nothing behaves exactly as before.

### Decision 3 — The adapter seam

- **A. The official AI SDK package per provider:** `@ai-sdk/amazon-bedrock`, `azure`, `google-vertex`, `openai` and `openai-compatible`, each created lazily per connection and memoized like `getAnthropic()`.
- **B. OpenAI-compatible for everything except Anthropic,** pointing at gateways or compatibility endpoints.
- **C. A gateway** such as LiteLLM or the AI SDK gateway.

| | A | B | C |
|---|---|---|---|
| Bedrock auth (SigV4, IRSA) | Native | Lost | In the gateway |
| Caching / reasoning options | Per provider | Generic only | Depends on the gateway |
| New egress or component | None | None | A gateway the customer runs (or a host) |
| Matches the epic's verdict | Yes ("configuration over one seam") | Partly | No (LiteLLM "Not a target") |

**Lean: A.** Every package takes a custom `fetch`, which the HTTP stub tests need. `resolveModel` becomes `registry.languageModel(entry)`. The boundary guard keeps every provider import inside a new `services/ai-providers/` folder, and each new package joins the zod guard.

### Decision 4 — Provider-neutral call settings

`reasoning`, thinking and `cache` stay provider-neutral in `AI_ROLE_SETTINGS`. Each provider type gets a small **options mapper**:

- **Anthropic:** today's thinking/effort and `cacheControl`.
- **Bedrock:** `cachePoint` markers at the same `cacheMarkers()` places. Thinking and effort pass through only if a stubbed request shows the SDK forwards them; otherwise they're dropped.
- **Vertex (Claude):** `cacheControl`. **Vertex (Gemini):** implicit caching, no markers.
- **OpenAI / Azure:** caching is automatic, so no markers; `reasoningEffort` only on reasoning models.
- **OpenAI-compatible:** prefix caching is the server's own; nothing sent.

Options:
- **A. Map or drop silently.**
- **B. Map, and log what was dropped once at boot per entry.**
- **C. Refuse a role setting the entry can't honour.**

**Lean: B.** Dropping caching on a provider that caches automatically isn't an error, and refusing would block every in-cluster model. One boot line per entry (for example "claude-sonnet-bedrock: effort dropped") makes the difference visible without failing.

### Decision 5 — Structured output across providers

The setup roles use `generateObject`. OpenAI strict mode needs optional fields to be `.nullable()`, Gemini rejects `z.union`/`z.record`, and Anthropic already rejects number min/max (`spreadsheet-parsing-llm.service.ts:240`).

- **A. Transform each schema per provider at call time.**
- **B. Make our four response schemas portable once:** no unions, records or number bounds; nullable rather than optional. A test then runs each schema through every provider's restriction set.
- Per entry, `structuredOutput: "native" | "json"` selects native JSON schema or JSON mode plus zod validation (OpenAI-compatible's `supportsStructuredOutputs`).

**Lean: B plus the per-entry mode.** There are four small schemas we own. A portable form plus a test is cheaper and easier to read than a transform layer, and the mode covers servers without native schema support.

### Decision 6 — Capability floor: where it lives and when it runs

The floor itself is the epic's Decision 3. The question is placement.

- **A. Boot only.**
- **B. A pure `checkCapabilityFloor(entry, role)`** returning every unmet requirement, run by boot across every (entry, allowed role) pair and every role default, and exported for #1181's save-time test.

**Lean: B.** It's the same function in both places, so boot and save can't drift. Boot copies `email.config.ts`: a pure resolve that collects every problem, refusing with `AI_MODEL_CONFIG_INVALID` and listing them all.

### Decision 7 — Pinning and deprecation checks

- **Aliases:** refuse what's recognisable. A `latest` segment, `-latest`, an Anthropic id ending `-latest`, an OpenAI family name without a date where the provider documents a dated snapshot, a Vertex `@latest`, and a Bedrock id without its version suffix. The operator owns everything else, in-cluster names included, and the README says so.
- **Deprecation:** an entry may carry `deprecated: {retiresOn: "YYYY-MM-DD"}`. A role default that is deprecated refuses boot. Past `retiresOn`, the entry drops out of the resolved catalog at resolve time, not only at boot, so a long-running task honours the date. #1179/#1181's fallback then applies.

**Lean: as stated.** The alias rules are a per-provider pattern list in one place, with a test per pattern.

## Tradeoff comparison

| | Connections (B) | JSON env (A) | SDK packages (A) | Map + log drops (B) | Portable schemas (B) | Shared floor fn (B) |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| New dependency | — | — | 5 `@ai-sdk/*` | — | — | — |
| Touches callers | No | No | No | No | 4 schemas | No |

## Recommendation

1. Install config gains `AI_CONNECTIONS` (JSON: `{id, type, region?, baseURL?, resourceName?, project?, location?, apiKeyEnv?, apiVersion?}`, with `type` ∈ `anthropic | bedrock | azure | vertex | openai | openai-compatible`) and `AI_MODEL_CATALOG` (JSON entries `{id, connection, model, displayName, roles[], capabilities{tools, streaming, structuredOutput: "native"|"json"|"none", contextTokens}, byoOnly?, deprecated?{retiresOn}}`).
2. Unset `AI_CONNECTIONS`/`AI_MODEL_CATALOG` resolves to an implicit `anthropic` connection (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) and today's three entries, so nothing changes for an install that sets nothing.
3. `AI_MODEL_<ROLE>` keeps its name and now takes a catalog id; the role default comes from `AI_ROLE_SETTINGS` unless overridden.
4. `AI_BYO_POLICY` (JSON `{enabled, connectionTypes[]}`, default disabled) is defined and validated here and enforced by #1181.
5. A provider registry in `services/ai-providers/` builds one memoized AI SDK provider per connection. `AiService.resolveModel` asks it for `languageModel(entry)`, and the boundary guard moves to that folder.
6. Each connection type has an options mapper for reasoning, thinking and cache markers. Prompt caching turns on wherever the provider supports it. Unsupported settings are dropped with one boot log line per entry.
7. The four `generateObject` response schemas become portable (nullable, not optional; no union, record or number bounds), checked by a schema-portability test. `structuredOutput` per entry picks native schema or JSON mode plus zod.
8. A pure `resolveAiConfig(env)` collects every problem: an unknown connection, missing provider settings or secret env var, a duplicate id, an entry below its roles' capability floor, a role default not in the catalog or not allowed for that role or deprecated, a recognisable alias, and an invalid BYO policy. Boot refuses with `AI_MODEL_CONFIG_INVALID`. `checkCapabilityFloor(entry, role)` is exported for #1181.
9. `AiAttribution` gains the catalog id, the display name and the connection type. `AiProvider` widens to the six connection types.
10. Operator connections use the global `fetch` and never `guardedFetch`. A comment and a test pin that this stays so.
11. Docs in this PR: Helm `ai.connections`/`ai.catalog`/`ai.byoPolicy` values (schema, `_env.tpl` JSON render, README values table + Egress), `.env.example`, `DEPLOYMENT_SECURITY_REVIEW.md` §1, a conditional `SUBPROCESSORS` entry per platform provider, and egress-parity classification of each new variable.
12. Tests use an HTTP stub per connection type, through each provider's injected `fetch`: tool calling, streaming, `generateObject` and the cache or option fields on the wire. One install test puts every role on `openai-compatible` and asserts no request leaves for a third-party host.

## Open questions

1. **What does SaaS's catalog hold?** Adding a non-Anthropic platform provider on SaaS is a new subprocessor and needs DPA notice (#1182). **Lean:** SaaS keeps Anthropic only in this ticket. CloudFormation gains an optional `ai-model-catalog` SSM parameter, so more Anthropic versions (for example Opus for `agent` on a higher tier, #1177) need no deploy change. Bedrock on SaaS waits for #1182.
2. **Where does the AWS identity for Bedrock come from on Helm?** **Lean:** the default credential chain (IRSA on EKS, instance role elsewhere). `accessKeyIdEnv`/`secretAccessKeyEnv` are allowed but not recommended; the README shows IRSA.
3. **Do Bedrock and Vertex forward Anthropic thinking and effort through the AI SDK?** **Lean:** decide in slice tests by inspecting the stubbed request body. Pass through if the field reaches the wire, otherwise drop and log (Decision 4). #1223 confirms live.
4. **Does `measure-agent-prefix` follow the catalog?** **Lean:** no. It stays an Anthropic token count, refusing clearly when the agent's entry isn't on an `anthropic` connection; Bedrock-Claude counts as the same tokenizer later if needed.
5. **Should the usage log's cache metrics generalize now?** **Lean:** yes, minimally: read `cachedInputTokens` from the SDK's normalized usage, and keep Anthropic's TTL split only when its metadata is present, so #1177's pricing re-run sees cache hits on every provider.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A beyond memoization, because config is immutable for a process's life. Providers are memoized per connection id, so there's one client per connection and no per-request construction.
- **Accuracy & auditability.** **Lean:** every call's log line carries the catalog id, the connection type and the usage, so #1177's pricing and any chargeback can attribute cost per model. Catalog changes are operator config; their record is the deploy, and the org-facing Activity log entry belongs to #1179.
- **Failure modes.** **Lean:** config errors fail closed at boot, listing every problem at once. A provider outage at runtime is today's `AiCallError` (status-classified), with no cross-provider failover: the epic's Decision 2 keeps roles on their own default, and a silent switch to another provider would move data somewhere the operator didn't choose.
- **Scale & unbounded growth:** N/A, because the catalog is operator-sized (tens of entries). Boot validation is linear.
- **Multi-tenancy.** **Lean:** the catalog is install-wide, and per-org narrowing is #1177/#1179. Nothing here reads an org. `byoOnly` entries are excluded from platform resolution, so no org can reach one on the platform's account.
- **Contract stability.** **Lean:** catalog ids are the stable key that #1177's tier lists and #1179's saved choices will store. An id is never reused for another model: a new version is a new entry, and retirement goes through `deprecated`. The README states this as the operator contract.
- **Data lifecycle.** **Lean:** `retiresOn` is a calendar date, checked at resolve time against UTC, aligned to the provider's published retirement rather than to a technical window.

## What this doesn't decide

- Per-tier narrowing (#1177), the org's saved choice and its permission (#1179), and org credentials and their save-time test (#1181). Only the policy shape and `checkCapabilityFloor` are built here.
- Platform-account providers other than Anthropic on SaaS, which need DPA notice through #1182.
- Per-provider prompt variants: the epic's open question 4 says none in this epic.
- The live quality verdict for in-cluster models, which comes from #1223 window 1.

## Next step

`docs/PROVIDER_ADAPTERS.spec.md` pins the JSON shapes, `resolveAiConfig`'s error list, the registry's interface and the Helm values schema. `docs/PROVIDER_ADAPTERS.plan.md` then slices them, roughly:
1. Catalog and connection config with the boot guard, still Anthropic-only.
2. The provider registry and stub harness, with OpenAI and OpenAI-compatible.
3. Bedrock, Azure and Vertex.
4. Options mappers and caching.
5. Portable schemas and the structured-output mode.
6. Attribution and usage.
7. Helm, CloudFormation, the egress docs and parity.

Each slice is a commit on `feat/1176-provider-adapters`.
