# Provider adapters and the model catalog — Plan

**TDD-sequenced implementation of the model catalog and its boot guard, portable response schemas, the provider registry and options mappers, the five new provider types, and the Helm and documentation surface.**

Spec: `docs/PROVIDER_ADAPTERS.spec.md`. Discovery: `docs/PROVIDER_ADAPTERS.discovery.md`. Issue: #1176 (epic #1175). Builds on #1172's AI service, #1226's cache plan and #1232's prefix budgets, all merged into `epic/ai-model-control`.

The work lands as six slices. Each is behind a green test suite, leaves the repo compilable, and is one **commit on `feat/1176-provider-adapters` / PR #1242**, which targets the epic branch.

Run tests from each package; never invoke jest directly:

```bash
cd apps/api && npm run test:unit
cd packages/spreadsheet-parsing && npm run test:unit
cd packages/core && npm run test:unit
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Do a focused run (`-- --testPathPattern`).
4. Run `npm run lint && npm run type-check` at the boundary. Rebuild core / spreadsheet-parsing first when either changed.
5. Move to the next slice.

Sequencing rationale: config before providers, and pure before wired.
- **Slice 1:** the catalog and boot guard, still served by Anthropic. It replaces `AI_MODELS` / `roleModel`, so every later slice resolves through `roleEntry`. #1177 can build `allowedModels` on `entriesForRole` after this slice.
- **Slice 2:** portable schemas. A leaf change, but slice 4's OpenAI wire tests need them, since strict mode rejects today's spreadsheet schema.
- **Slice 3:** the registry and mapper seam, with Anthropic moved behind it, and the HTTP stub harness. No new provider yet, so any regression is the refactor's.
- **Slice 4:** OpenAI, Azure and OpenAI-compatible. They share one wire shape, and acceptance 2 (an in-cluster-only install) lands here. #1223's first smoke window can start after this slice.
- **Slice 5:** Bedrock and Vertex. These have the most unknowns (credential chains, cache points, thinking pass-through), so they're isolated last among providers.
- **Slice 6:** Helm, `.env.example`, the security review and the closing guards.

---

## Slice 1 — Catalog config and boot guard (Anthropic only)

`AI_CONNECTIONS` / `AI_MODEL_CATALOG` / `AI_BYO_POLICY` parse into `AiConfig`. `resolveAiConfig` collects every problem, `index.ts` boots on it, and `resolveModel` serves `roleEntry(role)` through today's `getAnthropic()`. Attribution gains `displayName`.

**Files**

- New: `apps/api/src/config/ai-catalog.config.ts`: schemas, `DEFAULT_CONNECTION` / `DEFAULT_CATALOG`, `ROLE_CAPABILITY_FLOOR`, `checkCapabilityFloor`, `isRetired`, `aliasProblem` and `resolveAiConfig` (spec → `ai-catalog.config.ts`).
- Edit: `apps/api/src/config/ai-models.config.ts`:
  - remove `AI_MODELS`, `AiModelEntry`, `parseRoleOverride`, `roleModel` and `assertAiModelConfig`;
  - add `getAiConfig`, `setAiConfigForTesting`, `roleEntry` and `entriesForRole`.
- Edit: `apps/api/src/environment.ts` (the three variables) and `apps/api/src/index.ts`. The boot block calls `resolveAiConfig`, logs the warnings and the summary, and stays fatal under `AI_MODEL_CONFIG_INVALID`.
- Edit: `packages/core/src/registries/ai-model-roles.ts`: `AI_CONNECTION_TYPES` and `AiConnectionType` replace `AiProvider`; `AiAttribution.displayName`. Update the importers.
- Edit: `apps/api/src/services/ai.service.ts`: `resolveModel` uses `roleEntry` (still `getAnthropic()(entry.model)`); attribution as spec'd.
- Edit: `scripts/measure-agent-prefix.ts`: reads `roleEntry("agent")`; refuses unless it's on an `anthropic` connection.
- Edit: `subprocessor-egress-parity.test.ts`: the three variables map to `"anthropic"`.
- New: `release-notes/unreleased/1176-provider-adapters.md`: `kind: none`, "Operators can serve AI features from their own choice of model provider."

**Steps**

1. **Tests (spec cases 1–8, 17).**
   - New `__tests__/config/ai-catalog.config.test.ts` (cases 1–8).
   - Move the override cases from `ai-models.config.test.ts` into it and keep its caching cases.
   - `ai.service.test.ts`: attribution carries `displayName` (case 17, connection type `anthropic`).
   - Run; they fail.
2. **Implement** the module, the memoized accessors and the boot wiring. Green.
3. Run the focused config, `ai.service`, `portal.service` and egress-parity suites, then lint and type-check across core and api.

**Done when:**
- Cases 1–8 and 17 pass.
- With no new variable set, the boot log shows today's three models.
- Nothing imports `AI_MODELS` or `roleModel`.

**Risk:** `AiProvider`'s importers live in core, web and api. Type-check across all of them, and rebuild core before api.

---

## Slice 2 — Portable response schemas

The five structured-output schemas meet the spec's portability rules. Behaviour is unchanged on Anthropic.

**Files**

- Edit: `packages/spreadsheet-parsing/src/interpret/llm/schema.ts`:
  - `columnDefinitionId` and `rationale` become nullable;
  - the non-empty checks become `.refine`.
- Edit: the consumers in `apps/api/src/services/spreadsheet-parsing-llm.service.ts`, and any spreadsheet-parsing mapper that reads `rationale`: null counts as absent.
- Edit: `adapters/rest-api/jsonata-suggest.ai.ts` and `services/curated-view-filter-suggest.ai.ts`.
- New: `apps/api/src/__tests__/ai-schema-portability.test.ts`.
- Edit: `packages/spreadsheet-parsing/src/interpret/llm/__tests__/schema.test.ts`.

**Steps**

1. **Tests (spec cases 20–21, plus spreadsheet-parsing `schema.test.ts`).**
   - The portability test runs `z.toJSONSchema` on all five schemas.
   - The empty-string rejections stay.
   - The spreadsheet schema accepts a null `rationale`.
   - Run; they fail on the union, `optional` and `minLength`.
2. **Implement** the schema rewrites and null handling. Green.
3. Run the interpret, classifier, suggester and filter-suggest suites, then lint and type-check; rebuild spreadsheet-parsing first.

**Done when:**
- Cases 20–21 pass.
- The existing interpret, classifier and suggester suites are green unchanged, apart from fixtures that sent an omitted `rationale`.

**Risk:** the spreadsheet prompt snapshot (`prompt.test.ts.snap`) may embed the schema. Update it deliberately and read the diff.

---

## Slice 3 — Provider registry and options seam (Anthropic behind it)

`services/ai-providers/` owns every provider import. `AiService` gets its model, reasoning options and cache marker from `ProviderRegistry` and the connection type's mapper, and a null marker means no cache plan. The HTTP stub harness lands with the Anthropic wire tests.

**Files**

- New: `services/ai-providers/{types,provider-registry,anthropic.provider}.ts`. `getAnthropic` and `buildAnthropicSettings` move into `anthropic.provider.ts`, built per connection from `apiKeyEnv` / `baseURL`.
- Edit: `services/ai.service.ts`:
  - `resolveModel` → `ProviderRegistry.languageModel`;
  - `reasoningOptions` → `mapper.reasoning`;
  - `withCacheControl` / `markSystem` / `applyCachePlan` / `markStep` take the mapper's marker;
  - null skips marking.
- Edit: `__tests__/ai-provider-boundary.guard.test.ts`: the allow-list becomes `services/ai-providers/**`.
- New: `__tests__/services/ai-providers/provider-registry.test.ts` and `__tests__/services/ai-providers/provider-wire.test.ts`, with a small stub helper (`__tests__/services/ai-providers/stub-endpoint.ts`) that records requests and answers in each provider's response shape.

**Steps**

1. **Tests (spec cases 9, 11 and 12 for `anthropic`; 13 and 14 for `anthropic`; 18–19).**
   - Registry memo and `setFetchForTesting`.
   - The Anthropic mapper table.
   - No `guarded-fetch` import.
   - Wire: text, a streamed tool call, an object, and cache markers on the wire.
   - `ai.service.test.ts`: a null marker gives an unmarked call, and a null reasoning value omits `providerOptions` (with a fake mapper).
   - Run; they fail.
2. **Implement** the registry, the Anthropic adapter and the service rewiring. Green.
3. Run the `ai.service`, `portal.service`, visualize-d3 and prompt-prefix budget suites (the cached-call shape must be byte-identical for Anthropic), then lint and type-check.

**Done when:**
- The new cases pass.
- `tools.service.test.ts`'s prefix budget and every existing `ai.service` caching case are unchanged.
- `getAnthropic` exists only in `ai-providers`.

**Risk:** the #1226 cache-plan tests assert exact `providerOptions` shapes. The Anthropic mapper must emit them unchanged, so diff a recorded request before and after.

---

## Slice 4 — OpenAI, Azure and OpenAI-compatible

Three adapters on the OpenAI wire shape. `openai-compatible` honours `structuredOutput` per entry, and an install whose every role is on one in-cluster endpoint talks to nothing else.

**Files**

- Edit: `apps/api/package.json` + lockfile: `@ai-sdk/openai`, `@ai-sdk/azure` and `@ai-sdk/openai-compatible`, on the major that depends on `@ai-sdk/provider` 3.x. Install twice and commit a stable lock.
- New: `services/ai-providers/{openai,azure,openai-compatible}.provider.ts`, registered in `provider-registry.ts`.
- Edit: `__tests__/ai-sdk-zod.guard.test.ts`: the three packages.
- Edit: `provider-registry.test.ts` and `provider-wire.test.ts`.

**Steps**

1. **Tests (spec cases 10; 11, 13 and 14 for the three types; 16).**
   - `native` and `json` providers on one connection.
   - The mapper rows: `reasoningEffort` only with `capabilities.reasoning`, `max` → `high`, no cache marker.
   - The wire tests per type, with no cache field on the wire.
   - Every role on one `openai-compatible` connection: the stub sees every request and no other host is called. Assert through the injected `fetch`'s recorded URLs.
   - Run; they fail.
2. **Implement** the adapters and registration. Green.
3. Run the focused suites, then lint and type-check.

**Done when:**
- Cases 10, 13 (×3), 14 (OpenAI family) and 16 pass.
- The zod guard is green with the new packages.

**Risk:** the AI SDK's `openai` provider defaults to the Responses API and `azure` follows it; the stub must answer that shape. If the packages pull a second zod, pin with `overrides` and record why.

---

## Slice 5 — Bedrock and Vertex

The two cloud-auth adapters. Bedrock uses the default AWS chain or named keys and inference-profile ids, and marks the cache with `cachePoint`. Vertex routes `claude-*` to its Anthropic provider and everything else to Gemini. Thinking and effort pass-through is settled on the wire here.

**Files**

- Edit: `apps/api/package.json` + lockfile: `@ai-sdk/amazon-bedrock` and `@ai-sdk/google-vertex`.
- New: `services/ai-providers/{bedrock,vertex}.provider.ts`, registered.
- Edit: `services/ai.service.ts`: `cacheWritesByTtl` also reads `providerMetadata.bedrock.usage.cacheWriteInputTokens` into the untimed total.
- Edit: `ai-sdk-zod.guard.test.ts`, `provider-registry.test.ts`, `provider-wire.test.ts`, and the `aliasProblem` cases if a real id disagrees with slice 1's patterns.

**Steps**

1. **Tests (spec cases 11, 13 and 14 for `bedrock` / `vertex`; 15).**
   - A Bedrock wire test with static test credentials through named env vars, so no ambient AWS is read. It asserts the `us.anthropic.…` path, a `cachePoint` on the system and tools, and the body for a ≤ 4.6 Claude model (Key decision 6).
   - Vertex wire tests for Claude (Anthropic marker) and Gemini (no marker; `thinkingConfig` per reasoning level), with credentials from `credentialsJsonEnv`.
   - Case 15: the request body carries or omits thinking/effort, and the mapper and its `drops` match what's observed.
   - Run; they fail.
2. **Implement** the adapters. Where case 15 shows a setting doesn't reach the wire, the mapper returns null and `drops` names it. Green.
3. Run the focused suites, then lint and type-check.

**Done when:**
- Cases 11, 13, 14 and 15 pass for both types.
- Key decision 6 is recorded in the slice's commit message: what the Claude ≤ 4.6 body needs, and whether the adapter adds it.

**Risk:** the AWS credential chain must never run in tests (the CI has no AWS). Every Bedrock test sets the named key variables. Vertex Gemini's schema limits are already met after slice 2.

---

## Slice 6 — Helm, docs and closing guards

The operator surface and the doc inventory. This slice adds no code.

**Files**

- Edit: `deploy/helm/portalai/values.yaml` (`ai.*`), `values.schema.json`, `templates/_env.tpl` (JSON rendering, `roleDefaults` → `AI_MODEL_<ROLE>`) and `README.md`:
  - the values table;
  - an "AI providers" section: a vLLM example, IRSA for Bedrock, pinning, the guard bypass and id stability;
  - the Egress hosts per type, and `extraEgress`.
- Edit: `apps/api/.env.example`: a commented AI providers block with a vLLM example.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1: the AI rows and choices (spec → Other docs).

**Steps**

1. **Tests.** There is no Helm unit framework in the repo, so the check is a scripted `helm template`, run in this slice and recorded in the commit:
   - with a two-connection `ai.catalog` it renders valid JSON env;
   - with defaults it renders no `AI_*` keys;
   - `helm lint` passes.
   - The egress-parity and boundary guards rerun green.
2. **Implement** the chart and docs.
3. `lint`, `format:check` and `lint:release-notes`.

**Done when:**
- Acceptance 8 holds by `helm template`.
- The security review and README name every connection type and the operator's pinning responsibility.

**Risk:** none beyond copy accuracy. Check every example id against slice 5's alias rules, so the README doesn't show a config that refuses boot.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Catalog, boot guard, `roleEntry`, attribution | cases 1–8, 17; default boot unchanged |
| 2 | Portable schemas | cases 20–21; interpret suites green |
| 3 | Registry + mapper seam, Anthropic moved, stub harness | cases 9, 11–14 (anthropic), 18–19; prefix budgets unchanged |
| 4 | OpenAI, Azure, OpenAI-compatible | cases 10, 13–14, 16 |
| 5 | Bedrock, Vertex | cases 11, 13–15 |
| 6 | Helm, `.env.example`, security review | `helm template` / lint; acceptance 8 |

## Cross-slice notes

- **Core rebuild.** Slice 1 changes `@portalai/core` types and slice 2 changes spreadsheet-parsing. Rebuild each before api's type-check, or a stale dist hides the change. Before pushing, run the full root build, since web fixtures may type `AiAttribution`.
- **`setAiConfigForTesting`.** From slice 1, tests that need a non-default catalog inject an `AiConfig` rather than mutating `process.env`. `setModelForTesting` keeps working above the registry.
- **No ambient credentials in tests.** Every provider test supplies its secret through a named env var it sets and restores. CI has no AWS, GCP or OpenAI credentials, and a test that reaches the default chain would hang or pass by accident.
- **Docs in this PR (CLAUDE.md → "Keeping Documentation in Sync").**
  - Slice 6 covers Helm, `.env.example` and the security review.
  - `SUBPROCESSORS` is deliberately unchanged (spec Key decision 3), as is `docs/CUSTOM_TOOLPACK_INTEGRATION.md`.
  - `docs/TIER_PRICING_MODEL.md` §7's "changing the model" note still holds.
  - Release note: slice 1, `kind: none`.
- **Review chain.** Security review is required: the change touches egress and secrets. Smoke runs against a local vLLM-less setup through the stubs, plus #1223's first live window. An adversarial pass probes malformed catalogs and secret leakage in boot errors.

## Next step

Implementation begins on `feat/1176-provider-adapters` with slice 1, tests first, once this plan is confirmed.
