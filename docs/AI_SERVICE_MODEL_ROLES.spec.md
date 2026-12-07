# AI service and model roles — Spec

**Issue:** [EnterpriseBT/portal-ai#1172](https://github.com/EnterpriseBT/portal-ai/issues/1172) · **Epic:** #1175 · **Discovery:** [`AI_SERVICE_MODEL_ROLES.discovery.md`](AI_SERVICE_MODEL_ROLES.discovery.md)

This spec pins the contract for the refactor. Each of the six model call sites names a **role**. `AiService.resolveModel` turns the role into a model and call settings from install config. Three wrappers (`stream`, `generateText`, `generateObject`) are the only way to call a model. They return attribution, log usage, apply timeouts and turn provider errors into fixed, user-safe messages. An operator overrides a role's model with one `AI_MODEL_<ROLE>` variable, and a bad value refuses boot. The provider stays Anthropic, and the default models are unchanged.

## Key decisions (flag for review)

1. **Six roles, frozen:** `agent`, `chart_codegen`, `spreadsheet_interpret`, `api_field_classifier`, `api_transform_suggester`, `view_filter_suggester`. Their ids, names and descriptions live in core (`@portalai/core/registries`). Their defaults and call settings live in the API.
2. **A built-in model list (`AI_MODELS`) is the only source of valid model ids.** Today it holds the three Anthropic models in use, each id equal to its model string. #1176 grows it into the catalog.
3. **Six literal variables, `AI_MODEL_<ROLE>`:**
   - unset means the role's default;
   - an empty, whitespace-only or unlisted value refuses boot with `AI_MODEL_CONFIG_INVALID`;
   - `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` are deleted with no alias.
4. **Wrappers return `{ result, attribution }`.** Attribution is `{ role, modelId, provider, account }`, and `account` is always `"platform"` here. This ticket doesn't put attribution in any API response; #1179 does that.
5. **`generateObject` stays the SDK call under the wrapper**, despite its v6 deprecation. #1176 owns the structured-output mode.
6. **Per-role timeouts and retries are code constants**, not operator variables. The agent gets a per-chunk and per-step limit with no total cap. Retries are unchanged.
7. **Provider errors become `AiCallError { role, kind }`, whose message is a fixed sentence per kind.** The raw error is logged once by the wrapper and never reaches a user, the agent or an HTTP body. This changes the error wording users see on the agent stream, on `visualize_d3` and on the transform-suggest 502 (`kind: fix` release note).
8. **The usage log is a pino `ai.usage` line, not a table.** It is a stated downgrade: the log is a pricing input, not a billing record.
9. **One test hook:** `AiService.setModelForTesting(role, model)`, backed by `MockLanguageModelV3`. The per-file `generateObject` / `generateText` / `anthropic` seams go, as do `VisualizeD3Deps.generateCode`, `__setJsonataSuggesterForTesting` and `__setFilterSqlSuggesterForTesting`. `configureRestApiAdapterDeps({classifier})` stays, because it is adapter injection, not an AI seam.
10. **`organizationId` is threaded to every call** (it is optional in the wrapper signature). It feeds usage logs now, and #1179/#1181 resolve against it later.
11. **The `*.haiku.ts` files are renamed to `*.ai.ts`.**

## Scope

### In scope

- Core role registry; API model list, role settings and boot guard; `resolveModel`; the three wrappers; `AiCallError`; usage and error logging; the test hook and its helpers.
- Migrating all six call sites and their tests; removing the old seams.
- A boundary guard test; declaring `ai` and dropping `ollama-ai-provider-v2`.
- Docs and parity updates, and a release note.

### Out of scope

- Other providers, the catalog's full fields, the structured-output mode (#1176).
- Tier model lists (#1177); org selection, persisting attribution, API response fields (#1179); Settings UI and labels (#1178/#1180); org credentials (#1181).
- Default models, prompts, prompt caching (#1176), credit prices.

## Surface

### Core: `packages/core/src/registries/ai-model-roles.ts` (new, re-exported from `registries/index.ts`)

```ts
export const AI_MODEL_ROLES = [
  "agent", "chart_codegen", "spreadsheet_interpret",
  "api_field_classifier", "api_transform_suggester", "view_filter_suggester",
] as const;
export type AiModelRole = (typeof AI_MODEL_ROLES)[number];

export interface AiModelRoleInfo { name: string; description: string }
export const AI_MODEL_ROLE_INFO: Record<AiModelRole, AiModelRoleInfo>;

export type AiProvider = "anthropic";
export type AiAccount = "platform";
export interface AiAttribution {
  role: AiModelRole; modelId: string; provider: AiProvider; account: AiAccount;
}
```

The `AI_MODEL_ROLE_INFO` copy:

| Role | `name` | `description` |
|---|---|---|
| `agent` | Portal agent | Answers questions and runs tools in portal sessions. |
| `chart_codegen` | Chart builder | Writes the code behind custom charts. |
| `spreadsheet_interpret` | Spreadsheet reader | Reads an uploaded spreadsheet's layout and matches its columns to your fields. |
| `api_field_classifier` | API field matcher | Matches an API connector's fields to your columns. |
| `api_transform_suggester` | API transform suggester | Suggests a transform that shapes an API response into records. |
| `view_filter_suggester` | View filter suggester | Turns a description of the rows you want into a view filter. |

The copy follows the permission-copy guard: no role names and no model names.

### API config: `apps/api/src/config/ai-models.config.ts` (new; pattern of `config/deploy-mode.ts`)

```ts
export interface AiModelEntry { id: string; provider: AiProvider; model: string }
export const AI_MODELS: readonly AiModelEntry[] = [
  { id: "claude-sonnet-4-6",         provider: "anthropic", model: "claude-sonnet-4-6" },
  { id: "claude-opus-4-8",           provider: "anthropic", model: "claude-opus-4-8" },
  { id: "claude-haiku-4-5-20251001", provider: "anthropic", model: "claude-haiku-4-5-20251001" },
];

export type AiReasoning = "low" | "medium" | "high" | "max";
export interface AiRoleSettings {
  defaultModelId: string;
  reasoning?: AiReasoning;
  timeout: number | { totalMs?: number; stepMs?: number; chunkMs?: number };
  maxRetries: number;
}
export const AI_ROLE_SETTINGS: Record<AiModelRole, AiRoleSettings>;
export const AI_ROLE_ENV_VARS: Record<AiModelRole, string>; // agent → "AI_MODEL_AGENT", …

export class AiModelConfigError extends Error { name = "AiModelConfigError" }
/** Raw override → entry id. undefined ⇒ default; "" / whitespace / unlisted ⇒ throws. */
export function parseRoleOverride(role: AiModelRole, raw: string | undefined): string;
/** The model entry for a role under the given env (defaults to `environment`). */
export function roleModel(role: AiModelRole, env?: AiModelEnv): AiModelEntry;
/** Boot guard: parses all six; throws the first AiModelConfigError. */
export function assertAiModelConfig(env?: AiModelEnv): void;
```

`AI_ROLE_SETTINGS`:

| Role | `defaultModelId` | `reasoning` | `timeout` | `maxRetries` |
|---|---|---|---|---|
| `agent` | `claude-sonnet-4-6` | — | none (code review: the SDK's step and chunk timers also run while tools execute, so they ended turns mid-tool) | 3 |
| `chart_codegen` | `claude-opus-4-8` | `high` | `180_000` | 2 |
| `spreadsheet_interpret` | `claude-haiku-4-5-20251001` | — | `30_000` | 2 |
| `api_field_classifier` | `claude-haiku-4-5-20251001` | — | `30_000` | 2 |
| `api_transform_suggester` | `claude-haiku-4-5-20251001` | — | `30_000` | 2 |
| `view_filter_suggester` | `claude-haiku-4-5-20251001` | — | `30_000` | 2 |

**Error message, verbatim shape:** `AI_MODEL_AGENT is "<value>", which is not a known model. Expected one of: claude-sonnet-4-6, claude-opus-4-8, claude-haiku-4-5-20251001.` For an empty value, the message says `AI_MODEL_AGENT is set but empty. Unset it to use the default (claude-sonnet-4-6), or set one of: …`.

The `chart_codegen` row's comment cites `VISUALIZE_D3_UNITS_PER_CALL` (`tools/visualize-d3.tool.ts:108`) and `docs/TIER_PRICING_MODEL.md` §7. The `agent` row cites the #498 turn caps.

### `apps/api/src/environment.ts`

- Remove `INTERPRET_CLASSIFIER_MODEL` and `INTERPRET_AXIS_NAME_MODEL` (:86-94).
- Add six raw reads with **no default and no `||`**, so an empty string survives to the guard: `AI_MODEL_AGENT: process.env.AI_MODEL_AGENT`, and the same for the other five roles.
- `AiModelEnv` is `Pick<typeof environment, …the six>`.

### `apps/api/src/index.ts` and `ApiCode`

- Add `AI_MODEL_CONFIG_INVALID` to `constants/api-codes.constants.ts`, next to `DEPLOY_MODE_CONFIG_INVALID`. Its doc: boot-time, logged at fatal, no HTTP surface.
- `start()` runs `assertAiModelConfig()` in its **own** try/catch, immediately after the deploy-mode block. On a throw it calls `logger.fatal({ err, code: ApiCode.AI_MODEL_CONFIG_INVALID }, "AI model config is invalid — refusing to start")` then `process.exit(1)`.
- On success it logs `{ aiModels: { agent: "<id>", … } }` at info.

### `apps/api/src/services/ai.service.ts` (rewritten)

Keep `buildAnthropicSettings` and the lazy, memoized `getAnthropic()` (#567, #579). Remove these, with no aliases: `DEFAULT_MODEL` and `CODEGEN_MODEL` and their getters, `providers`, `generateCode`, `GenerateTextFn`, `CodegenEffort` and `AiStreamResult`.

```ts
export interface ResolvedModel {
  model: LanguageModel;
  callSettings: {
    timeout: AiRoleSettings["timeout"]; maxRetries: number;
    providerOptions?: Parameters<typeof generateText>[0]["providerOptions"]; // reasoning → { anthropic: { thinking: { type: "adaptive" }, effort } }
  };
  attribution: AiAttribution;
}

interface AiCallContext { role: AiModelRole; organizationId?: string }
type Managed = "model" | "maxRetries" | "timeout" | "providerOptions";

export class AiService {
  static resolveModel(ctx: AiCallContext): ResolvedModel;
  static stream(args: AiCallContext & Omit<Parameters<typeof streamText>[0], Managed>):
    { result: StreamTextResult<…>; attribution: AiAttribution };
  static generateText(args: AiCallContext & Omit<Parameters<typeof generateText>[0], Managed>):
    Promise<{ result: GenerateTextResult<…>; attribution: AiAttribution }>;
  static generateObject<S extends z.ZodType>(args: AiCallContext & { schema: S; prompt: string; system?: string }):
    Promise<{ result: GenerateObjectResult<z.infer<S>>; attribution: AiAttribution }>;
  /** Classify any caught model error (stream error chunks included). Idempotent on an AiCallError. */
  static toAiCallError(role: AiModelRole, err: unknown): AiCallError;
  /** Test only: throws unless NODE_ENV === "test". `null` clears one role; `clearModelsForTesting()` clears all. */
  static setModelForTesting(role: AiModelRole, model: LanguageModel | null): void;
  static clearModelsForTesting(): void;
}
```

How the wrappers behave:

- **`resolveModel`:**
  - With a test model set for the role, it returns that model with the role's real call settings, and the attribution's `modelId` is the configured id.
  - Otherwise it returns `getAnthropic()(roleModel(role).model)`.
  - `organizationId` is accepted and unused.
- **Timeouts and retries:** every wrapper applies `maxRetries` and `providerOptions` from `callSettings`; a caller can't pass them, because they are omitted from the argument types. A **total** timeout is enforced by the wrapper itself, with an abort signal on its own timer: the SDK's `generateObject` ignores `timeout`, and one timer for both single-shot wrappers keeps them identical (found in slice 3). `stream` passes no timeout for the agent: in AI SDK 6.0.280 the step and chunk timers run until the step's tools finish, so a slow tool (`visualize_d3`) would end the turn (found in code review). Each tool bounds its own work.
- **`generateText` / `generateObject`:**
  - They await the SDK call, then log one `ai.usage` line.
  - On a throw they log one `ai.error` line and rethrow `toAiCallError(role, err)`.
- **`stream`:**
  - It composes `onFinish`, logging `ai.usage` from `totalUsage` plus `steps.length`. It also composes `onError`, logging `ai.error`.
  - It returns synchronously, so `attribution` is available before the first chunk.

**`ai.usage` log fields:** `{ event: "ai.usage", role, modelId, provider, account, organizationId, inputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens, durationMs, steps? }`. The token counts come from `LanguageModelUsage` (`inputTokenDetails.cacheReadTokens` / `cacheWriteTokens`, `outputTokenDetails.reasoningTokens`). An absent count is logged as `null`, never `0`.

**`ai.error` log fields:** `{ event: "ai.error", role, modelId, organizationId, kind, durationMs, err }`, where `err` is the raw error and the logger's `err` serializer sanitizes it (sanitizing it first would leave `{ type: "object" }`; found in slice 6), at `warn`.

### `AiCallError` (exported from `ai.service.ts`)

```ts
export type AiCallErrorKind = "timeout" | "unavailable" | "auth" | "invalid_output" | "provider_error" | "cancelled";
export class AiCallError extends Error {
  readonly name = "AiCallError";
  constructor(readonly role: AiModelRole, readonly kind: AiCallErrorKind, options?: ErrorOptions);
}
export const AI_CALL_ERROR_MESSAGES: Record<AiCallErrorKind, string>;
```

Classification unwraps a `RetryError` to its `lastError` first, then:

| Condition | `kind` | Message |
|---|---|---|
| The caller's own `abortSignal` was aborted (added in code review) | `cancelled` | The request was cancelled. |
| Error `name` is `AbortError` or `TimeoutError`, or the timeout signal fired | `timeout` | The AI model took too long to respond. Try again. |
| `APICallError` with status 429, 503 or 529 | `unavailable` | The AI service is busy right now. Try again in a moment. |
| `APICallError` with status 401 or 403 | `auth` | The AI service isn't set up correctly. Contact your administrator. |
| `NoObjectGeneratedError`, or a JSON/type-validation error | `invalid_output` | The AI model returned a response that couldn't be used. Try again. |
| Anything else | `provider_error` | The AI service returned an error. Try again. |

`message` is always the table text. The original error is the `cause`, and it is never serialized to a response.

### Call sites

**`services/portal.service.ts:1181`**
- Calls `AiService.stream({ role: "agent", organizationId, system, messages, tools, stopWhen, prepareStep })`, without `maxRetries`.
- The `"error"` chunk (:1209-1219) and the catch (:1231-1238) both call `sse.sendError(AiService.toAiCallError("agent", err).message)`. Its own `logger.error` keeps `portalId` and logs `sanitizeError(err)`.
- It logs `attribution` with `portalId` at turn start.

**`tools/visualize-d3.tool.ts`**
- `VisualizeD3Deps` loses `generateCode`.
- Codegen calls `AiService.generateText({ role: "chart_codegen", organizationId, system: VISUALIZE_D3_CODEGEN_SYSTEM, prompt })` and reads `result.text`.
- The catch returns `{ code: "VISUALIZE_D3_CODEGEN_FAILED", message: err instanceof AiCallError ? err.message : AI_CALL_ERROR_MESSAGES.provider_error }`.
- The `tool-error-text.guard.test.ts` allowlist entry (:89-94) is re-reasoned to "AiCallError carries fixed copy". The "codegen usage" log line is removed, since `ai.usage` replaces it.

**`services/spreadsheet-parsing-llm.service.ts`**
- `CreateInterpretDepsOptions` loses `model`, `classifierModel`, `axisNameRecommenderModel` and `generateObject`, and gains `organizationId?: string`. `DEFAULT_INTERPRET_MODEL` is removed.
- Both stages call `AiService.generateObject({ role: "spreadsheet_interpret", … })`.
- `usage.modelId` comes from `attribution.modelId`. The existing `interpret.llm.call` / `interpret.llm.error` events stay.
- `LlmResponseError` remains for schema failures. An `AiCallError` propagates unchanged.

**`services/layout-plan-interpret.service.ts:67-68`**
- The two `environment.INTERPRET_*` lines are replaced with `organizationId: orgId`.

**`adapters/rest-api/classifier.haiku.ts` → `classifier.ai.ts`**
- Options lose `model` and `generateObject`.
- `ColumnDefinitionClassifier.classify(candidates, catalog, context?: { organizationId?: string })`. `rest-api.adapter.ts:1532` passes the instance's org, and `classifier.stub.ts` accepts and ignores the parameter.
- A caught `AiCallError` maps to `ClassifierError(kind === "timeout" ? "timeout" : "network-error", err.message)`.

**`adapters/rest-api/jsonata-suggest.haiku.ts` → `jsonata-suggest.ai.ts`**
- Options lose `model`, `generateObject` and `anthropic`. `JsonataSuggesterInput` gains `organizationId?: string`, and the suggest-transform route sets it.
- The `JsonataSuggestError` message is the `AiCallError` message, so the 502 at `connector-instance.router.ts:1388-1393` carries fixed copy.
- The `getJsonataSuggester()` singleton stays; `__setJsonataSuggesterForTesting` is removed.

**`services/curated-view-filter-suggest.haiku.ts` → `curated-view-filter-suggest.ai.ts`**
- Same treatment: `FilterSqlSuggesterInput.organizationId?`.
- `__setFilterSqlSuggesterForTesting` is removed.

### Test helper: `apps/api/src/__tests__/helpers/ai-mock-model.util.ts` (new)

```ts
mockObjectModel(object: unknown | ((prompt: string) => unknown), usage?): MockLanguageModelV3
mockTextModel(text: string | ((prompt: string) => string), usage?): MockLanguageModelV3
mockStreamModel(chunks: LanguageModelV3StreamPart[]): MockLanguageModelV3
mockErrorModel(error: unknown): MockLanguageModelV3   // doGenerate/doStream reject
mockHangingModel(): MockLanguageModelV3              // never settles; honours abortSignal
promptsOf(model): string[]                           // flattened prompts from doGenerateCalls/doStreamCalls
```

Integration suites call `AiService.setModelForTesting(role, …)` in `beforeEach` and `AiService.clearModelsForTesting()` in `afterEach`.

### Boundary guard: `apps/api/src/__tests__/ai-provider-boundary.guard.test.ts` (new)

It scans `apps/api/src` (excluding `__tests__` and `__integration__`). Only `services/ai.service.ts` and `config/ai-models.config.ts` may:

- import from `@ai-sdk/anthropic` or any `@ai-sdk/*` provider;
- reference `providers.anthropic` or a `providerOptions` key;
- import `streamText`, `generateText` or `generateObject` from `"ai"`.

Each failure names the file and the line.

### Dependencies

- `apps/api/package.json` adds `"ai": "^6.0.280"` and removes `ollama-ai-provider-v2`.
- The lockfile is regenerated, and a second install must leave it unchanged.

### Docs and parity, in this PR

| File | Change |
|---|---|
| `apps/api/.env.example` | Delete the `INTERPRET_*` lines (:265-270). Add an "AI model roles" block beside the `ANTHROPIC_*` lines (:105-112) with six commented `# AI_MODEL_<ROLE>=` lines, each with its default and the valid ids. |
| `__tests__/…/subprocessor-egress-parity.test.ts` :54-57 | Delete the two `INTERPRET_*` entries; add six `AI_MODEL_*` entries → `"anthropic"`. |
| `deploy/helm/portalai/values.yaml` | Six commented examples under `config:` (:109). |
| `deploy/helm/portalai/README.md` | The values table's `config` row (:141) names the role variables. The Egress "LLM" bullet (:322-324) says every role calls the Anthropic API (or `ANTHROPIC_BASE_URL`) and names the six variables. |
| `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 (:21-26) | One row per role: role, default model, variable. :23 loses `INTERPRET_*`. |
| `docs/TIER_PRICING_MODEL.md` | :9, :24 and §7 step 1 (:159) point at `AI_ROLE_SETTINGS` in `config/ai-models.config.ts`. A §7 note: changing a role's model in prod (`AI_MODEL_AGENT` / `AI_MODEL_CHART_CODEGEN`) requires a re-run, because the #498 caps assume Sonnet 4.6 and `VISUALIZE_D3_UNITS_PER_CALL` assumes Opus 4.8. :33 and :78 cite the `ai.usage` log as the measured input. |
| `release-notes/unreleased/1172-ai-error-messages.md` | `kind: fix`: "When an AI feature can't reach its model, you now see a clear message saying what happened instead of the provider's raw error." |

## Migration

None: no schema change.

## Seed

None.

## TDD test plan

Run from each package: `npm run test:unit -- --testPathPattern <file>` and, for the API, `npm run test:integration -- --testPathPattern <file>`. Never run jest directly.

### Core: `packages/core/src/__tests__/registries/ai-model-roles.test.ts`
- `AI_MODEL_ROLES` lists exactly the six ids, unique, in snake_case.
- Every role has a non-empty `name` and a `description` ending with a full stop.
- No `name` or `description` contains a model or vendor name (`Claude`, `Sonnet`, `Opus`, `Haiku`, `Anthropic`).

≈ 3 cases.

### API config: `apps/api/src/__tests__/config/ai-models.config.test.ts`
- With no env set, each role resolves to the default in the table (six assertions).
- A valid override changes that role only; the other five keep their defaults.
- An empty value throws and its message names the variable and the default. A whitespace-only value does the same.
- An unknown value throws, naming the variable, the value and every valid id.
- `assertAiModelConfig` passes on a clean env and throws on the first bad role.
- Every role has an env var, and every default id is in `AI_MODELS`.
- Every `AI_ROLE_ENV_VARS` value is a key of `environment`.
- `AI_MODELS` ids are unique.

≈ 10 cases.

### API service: `apps/api/src/__tests__/services/ai.service.test.ts` (rewritten)

**resolveModel**
- Returns the role's attribution (`account: "platform"`, `provider: "anthropic"`).
- `chart_codegen` carries `providerOptions.anthropic` `{ thinking: { type: "adaptive" }, effort: "high" }`; the other roles carry no `providerOptions`.
- `timeout` and `maxRetries` match the table.

**generateObject / generateText**
- Return `{ result, attribution }`.
- Pass the role's timeout, retries and provider options through to the model call (asserted on the mock's `doGenerateCalls`).
- Log one `ai.usage` line with every field; an absent cache count is `null`.

**stream**
- Returns attribution synchronously.
- Logs `ai.usage` on finish with `steps` and summed usage.
- Logs `ai.error` on an error chunk.

**Classification:** each row of the `AiCallError` table, plus `RetryError` unwrapping.

**Leak checks**
- A provider error whose message contains `sk-ant-api03-SECRET` produces an `AiCallError` whose `message` and `JSON.stringify` don't contain it.
- The `ai.error` log keeps the sanitized error.

**Timeout:** a `mockHangingModel` under fake timers rejects with `kind: "timeout"` after the role's timeout.

**Test hook:** `setModelForTesting` throws when `NODE_ENV` isn't `test`, and `clearModelsForTesting` restores real resolution.

≈ 22 cases.

### Boundary guard: `ai-provider-boundary.guard.test.ts`
- The current tree passes.
- A synthetic source string that imports each forbidden name fails, and the failure names the file and line.

≈ 4 cases.

### Migrated suites (behaviour preserved; seams swapped for the mock model)

| Suite | New or changed cases |
|---|---|
| `adapters/rest-api/classifier.ai.test.ts` (renamed) | Org id reaches `ai.usage`; an `AiCallError` timeout maps to `ClassifierError("timeout")` |
| `adapters/rest-api/jsonata-suggest.ai.test.ts` (renamed) | The `JsonataSuggestError` message is the fixed copy |
| `services/curated-view-filter-suggest.ai.test.ts` (renamed) | Same as the transform suggester |
| `services/spreadsheet-parsing-llm.service.test.ts` | `usage.modelId` comes from attribution; both stages use `spreadsheet_interpret` |
| `services/layout-plan-interpret.service.test.ts` | `organizationId` threaded |
| `tools/visualize-d3.tool.test.ts`, `visualize-d3.colour-log.test.ts` | A provider failure returns `VISUALIZE_D3_CODEGEN_FAILED` with fixed copy |
| `services/portal.service.test.ts` (off `jest.unstable_mockModule("ai")`, onto a mock of `AiService.stream`; see the plan's slice 6) | The error chunk sends fixed copy; usage is logged at finish; attribution is logged at start |
| `rest-api.adapter.test.ts` | `classify` receives `{ organizationId }` |

`portal-narration-step.contract.test.ts`, `portal-tool-error.contract.test.ts` and `ai-sdk-zod.guard.test.ts` pass **unchanged**.

≈ 12 new or changed cases. The existing cases are migrated, and their names must be diffed before and after.

### Integration
- `connector-instances.suggest-transform.integration.test.ts`: off `__setJsonataSuggesterForTesting`, onto `setModelForTesting("api_transform_suggester", …)`. A new case: a provider error returns a 502 whose message is the fixed copy.
- `curated-view.router.integration.test.ts`: the same migration.
- The `configureRestApiAdapterDeps` integration suites are unchanged.

≈ 2 new cases.

**Totals ≈ 55 new or changed cases**, plus the migrated suites, which keep their existing case names.

## Acceptance criteria

- [ ] With no `AI_MODEL_*` set, the six call sites use `claude-sonnet-4-6`, `claude-opus-4-8` and Haiku 4.5 exactly as today. `chart_codegen` still sends adaptive thinking at high effort.
- [ ] Setting one `AI_MODEL_<ROLE>` to a listed id changes only that role's model, as the `ai.usage` lines show.
- [ ] An empty, whitespace-only or unlisted `AI_MODEL_<ROLE>` stops the API at boot, logging `AI_MODEL_CONFIG_INVALID` with a message naming the variable and the valid ids.
- [ ] `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` are read nowhere and documented nowhere.
- [ ] No file in `apps/api/src` other than `ai.service.ts` and `ai-models.config.ts` imports a provider package, references `providerOptions`, or calls `streamText` / `generateText` / `generateObject`. The guard enforces it.
- [ ] Every model call logs one `ai.usage` line with role, model, account, organization and token counts, the agent loop included.
- [ ] Every single-shot model call carries its role's timeout, and a hung one fails with the timeout message. The agent stream has none, so a tool can run as long as it needs.
- [ ] No provider error text reaches the agent stream, a tool result or an HTTP body.
- [ ] The per-file AI seams and the two `__set…ForTesting` setters are gone, and every AI test uses `setModelForTesting`.
- [ ] The provider is still Anthropic, through `ANTHROPIC_BASE_URL` when it is set, and nothing changes for users beyond the error wording.

## Risks & rollback

- **Timeouts cut off real calls.** Opus at high effort on a large schema, or a long agent pause between chunks, could exceed its limit. Detect it through `ai.error` lines with `kind: "timeout"` and their `durationMs` in app-dev. The fix is a one-line constant change; the timeouts fail closed with a clean message.
- **The mock-model migration silently drops tests** (the #848 lesson). Mitigation: diff the `describe`/`it` names per suite before and after each slice.
- **The `generateObject` wrapper changes Anthropic's structured-output path.** It does not, because the same SDK call runs underneath. The schema-parse checks at each call site stay as a second line of defence.
- **The lockfile churns** when `ai` is declared and ollama is removed. Verify with a second install (lockfile-churn memory).
- **Rollback:** revert the PR. No data or schema is involved. An install that set an `AI_MODEL_*` variable would ignore it after a revert, which is harmless.

## Files touched

**New**
- `packages/core/src/registries/ai-model-roles.ts`, `packages/core/src/__tests__/registries/ai-model-roles.test.ts`
- `apps/api/src/config/ai-models.config.ts`, `apps/api/src/__tests__/config/ai-models.config.test.ts`
- `apps/api/src/__tests__/helpers/ai-mock-model.util.ts`, `apps/api/src/__tests__/ai-provider-boundary.guard.test.ts`
- `release-notes/unreleased/1172-ai-error-messages.md`

**Edit**
- `packages/core/src/registries/index.ts`
- `apps/api/src/environment.ts`, `index.ts`, `constants/api-codes.constants.ts`, `services/ai.service.ts`
- `services/portal.service.ts`, `tools/visualize-d3.tool.ts`, `services/spreadsheet-parsing-llm.service.ts`, `services/layout-plan-interpret.service.ts`
- `adapters/rest-api/classifier.types.ts`, `classifier.stub.ts`, `rest-api.adapter.ts`, `jsonata-suggest.types.ts`
- `routes/connector-instance.router.ts` (sets `organizationId`), `services/curated-view-filter-sql.service.ts` (:119, sets `organizationId`)

**Rename**
- `classifier.haiku.ts` → `classifier.ai.ts`
- `jsonata-suggest.haiku.ts` → `jsonata-suggest.ai.ts`
- `curated-view-filter-suggest.haiku.ts` → `curated-view-filter-suggest.ai.ts`
- each file's test

**Tests edited:** the suites in the TDD table, `tool-error-text.guard.test.ts`, `subprocessor-egress-parity.test.ts`, and the five `configureRestApiAdapterDeps` suites only if `classify`'s new parameter touches their stubs.

**Config and docs:** `apps/api/package.json`, `package-lock.json`, `apps/api/.env.example`, `deploy/helm/portalai/values.yaml`, `deploy/helm/portalai/README.md`, `docs/DEPLOYMENT_SECURITY_REVIEW.md`, `docs/TIER_PRICING_MODEL.md`

## Next step

`/plan 1172` writes `docs/AI_SERVICE_MODEL_ROLES.plan.md` as about seven test-first slices, each a commit on this branch:
1. The core role registry.
2. The config, env and boot guard.
3. `resolveModel`, the wrappers, `AiCallError`, the logging and the mock-model helper.
4. Migrate the four setup roles and rename the files.
5. Migrate `chart_codegen`.
6. Migrate the agent loop.
7. Remove the old seams, add the boundary guard, clean up the dependencies, and update the docs, parity files and release note.
