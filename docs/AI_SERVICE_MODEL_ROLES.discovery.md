# AI service and model roles — Discovery

**Issue:** [EnterpriseBT/portal-ai#1172](https://github.com/EnterpriseBT/portal-ai/issues/1172) · epic #1175 · decisions from #1170 ([`AI_MODEL_CONTROL.discovery.md`](AI_MODEL_CONTROL.discovery.md), PR #1224)

**Why this exists.** Six call sites each wire their own model call. Each has its own model name, its own test hook and its own logging, and all go through the Anthropic provider object. None has a timeout. The agent loop logs no token usage, so the pricing model's per-turn cost is still an estimate. Every later child of the epic needs to decide *which model, on which account* for a call: #1176 adds providers and the catalog, #1177 tier lists, #1179 org selection and #1181 org credentials. Without one seam, each of them touches six files.

This is the refactor that makes the AI service the only place a model is chosen and called. Call sites name a **role**, and `resolveModel` turns the role into a model and call settings. Shared wrappers log usage, clean errors, apply timeouts and report which model served the call. It is Anthropic-only and changes nothing for users.

## The current shape

### Call sites

| Role (to be) | Call site | Call today | Model today | Test seam today |
|---|---|---|---|---|
| `agent` | `services/portal.service.ts:1181` | `streamText`, `maxRetries: 3`, `stopWhen`, `prepareStep` | `AiService.providers.anthropic(AiService.DEFAULT_MODEL)` (`ai.service.ts:45`, `claude-sonnet-4-6`) | `jest.unstable_mockModule("ai")` in `portal.service.test.ts:193-208` |
| `chart_codegen` | `services/ai.service.ts:108-133` `generateCode`, from `tools/visualize-d3.tool.ts:128-129` | `generateText` + `providerOptions.anthropic` thinking adaptive, effort high | `CODEGEN_MODEL` (`ai.service.ts:50`, `claude-opus-4-8`) | `generateText` param; `visualize-d3.tool.test.ts` injects it 15× |
| `spreadsheet_interpret` | `services/spreadsheet-parsing-llm.service.ts:102-114,170-171` (classifier + axis-name); deps built at `layout-plan-interpret.service.ts:67-68` | `generateObject` | `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` (`environment.ts:91-94`, Haiku 4.5) | `generateObject` seam, ~40 refs in its test |
| `api_field_classifier` | `adapters/rest-api/classifier.haiku.ts:67,87,149` (batches of 8) | `generateObject` | Fixed in file | 10 injection sites + `configureRestApiAdapterDeps({classifier})` (`rest-api.adapter.ts:1309-1318`) in 5 integration files |
| `api_transform_suggester` | `adapters/rest-api/jsonata-suggest.haiku.ts:107,121` | `generateObject` | Fixed in file | 13 sites + `__setJsonataSuggesterForTesting` (:96), 12 uses in one integration file |
| `view_filter_suggester` | `services/curated-view-filter-suggest.haiku.ts:151,162` | `generateObject`, module-level singleton | Fixed in file | 5 sites + `__setFilterSqlSuggesterForTesting` (:140), 3 uses |

Two contract tests drive the real `streamText` with `simulateReadableStream`: `portal-narration-step.contract.test.ts` and `portal-tool-error.contract.test.ts`. They must keep passing unchanged, because they pin the agent loop's behaviour.

### Config, boot and docs

- `environment.ts` is a plain object of `process.env` reads. It has no validation and never throws (:80-94).
- Bad config refuses boot in exactly one place: `index.ts:62-94`. A single try/catch there runs `assertDeployModeConsistency()` (:68) and the SSO parsers, and ends with `logger.fatal` + `process.exit(1)`.
  - The pattern to copy is `config/deploy-mode.ts`: a typed error class (`DeployModeConfigError` :23) and a parser that checks a `const` allow-list and lists the expected values (`parseDeployMode` :34-42).
  - The only boot ApiCode today is `DEPLOY_MODE_CONFIG_INVALID` (`constants/api-codes.constants.ts:52`).
- `env-example-parity.test.ts` and `subprocessor-egress-parity.test.ts` both find variables with the regex `process\.env\.([A-Z][A-Z0-9_]*)`. That has two consequences:
  - Each role's variable must be read **literally**. A dynamic read like `process.env[\`AI_MODEL_${role}\`]` is invisible to the scan, so `.env.example` would fail as declaring a dead variable.
  - The egress map at :54-57 must lose its two `INTERPRET_*` entries and gain the six role variables.
- Helm:
  - Variables go through generic maps: `config` (ConfigMap, `values.yaml:109`) and `secrets` (`:117`).
  - `values.schema.json:30-31` types both as plain objects, so new keys need no schema change.
  - README lines to update: the values table (:141-142) and the Egress "LLM" bullet (:322-324).
- No deployed config sets `INTERPRET_*`. The only Anthropic setting in infra is `ANTHROPIC_API_KEY`, passed as a secret (`backend.yml:732`, the deploy workflows, `devops-cli/src/catalog.ts:47`).
- `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 LLM rows are at :21-26; :23 names `INTERPRET_*`.
- `docs/TIER_PRICING_MODEL.md` points at `ai.service.ts` model ids in three places: :9, :24 and §7 step 1 (:159). The `visualize_d3` row is :33, and the constant it cites is `VISUALIZE_D3_UNITS_PER_CALL = 80` (`tools/visualize-d3.tool.ts:108`).

### Errors and logging

- `utils/logger.util.ts` is pino. It provides `createLogger(context)` (:253), `sanitizeError` (:36) and `errorSummary` (:98).
- `be81b071` (#1161) made `toolFailure` the one way a tool turns an error into a result. `tool-error-text.guard.test.ts` fails any `.message` read that isn't on its allowlist.
- **Provider text still reaches users** in three places:
  - the agent stream's error chunk and its thrown path (`portal.service.ts:1209-1219`, `:1231-1238`, `sse.sendError(err.message)`);
  - `VISUALIZE_D3_CODEGEN_FAILED`, which relays `err.message` to the agent (`visualize-d3.tool.ts:168-176`; allowlisted at `tool-error-text.guard.test.ts:89-94`);
  - the transform suggester's 502 (`connector-instance.router.ts:1388-1393`, fed from `jsonata-suggest.haiku.ts:138`).
- Two call sites are already clean: the view-filter suggester maps its error to a fixed string (`curated-view-filter-sql.service.ts:140-144`), and the classifier degrades to heuristics.
- The callers each classify errors themselves (`classifier.haiku.ts:154-167`, `jsonata-suggest.haiku.ts:126-138`, `curated-view-filter-suggest.haiku.ts:167-179`). Their `timeout` reason exists, but no call passes a timeout.

### Dependencies

- **`ai` is not declared anywhere.** It is installed at 6.0.280 only as a peer of `ollama-ai-provider-v2` (`package-lock.json:10479-10484`). That package is in `apps/api/package.json:74` but imported nowhere.
- `@ai-sdk/anthropic` is ^3.0.58 (3.0.117 installed).
- In `ai` v6:
  - `generateText`, `streamText` and `generateObject` all take `abortSignal`, `timeout` and `maxRetries`.
  - `timeout` can be `{ totalMs, stepMs, chunkMs }` (`dist/index.d.ts:379`). `chunkMs` is what catches a stalled stream.
  - `generateObject` is `@deprecated` in favour of `generateText` with `output`.
  - `ai/test` exports `MockLanguageModelV3`.

## The design space

### Decision 1 — What an override can name, and how "unknown" is decided

- **A. A built-in model list in the AI service.** Each entry is an id, a provider and a model string. The seed holds today's three Anthropic models. An override must name an entry, and #1176 grows this list into the catalog (display name, roles, capabilities, `byoOnly`, deprecation).
- **B. Any non-empty string.** It is passed to the provider unchecked. That fails the acceptance criterion "unknown override refused at boot".
- **C. Ask the provider at boot whether the model exists.** That adds a network dependency to boot, which an offline or in-cluster install can't tolerate.

| | A | B | C |
|---|---|---|---|
| Meets "refused at boot" | Yes | No | Yes, but slowly and network-bound |
| Path to #1176's catalog | Same structure | Rework | Rework |
| Offline/air-gapped boot | Fine | Fine | Breaks |

**Lean: A.** The list *is* #1176's catalog in its smallest form. The boot error names the variable and lists the valid ids. The seed carries the three models in use today, under ids equal to their model strings (`claude-sonnet-4-6`, `claude-opus-4-8`, `claude-haiku-4-5-20251001`). That way the role defaults and the override values read the same.

### Decision 2 — Operator variables

- **A. One literal variable per role:** `AI_MODEL_AGENT`, `AI_MODEL_CHART_CODEGEN`, `AI_MODEL_SPREADSHEET_INTERPRET`, `AI_MODEL_API_FIELD_CLASSIFIER`, `AI_MODEL_API_TRANSFORM_SUGGESTER`, `AI_MODEL_VIEW_FILTER_SUGGESTER`.
- **B. One JSON variable** (`AI_MODEL_ROLES={"agent":"…"}`), like `SSO_*`.

| | A | B |
|---|---|---|
| Parity tests (literal regex scan) | Satisfied naturally | One entry; the roles are invisible to the scan |
| Helm `config:` ergonomics | One key per line | Quoted JSON in YAML |
| Matches the issue text | Yes | No |

**Lean: A**, read in `environment.ts` as six literal `process.env.X` lines. The rules for each variable:
- Unset means the role's default.
- Set to an empty or whitespace string is refused at boot, so a blank `config:` value fails loudly instead of quietly falling back.
- `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` are deleted with no alias.

### Decision 3 — Where role identity lives

- **A. Everything in the API's AI service:** ids, user-facing names, descriptions and defaults.
- **B. Split.** Ids, user-facing names and descriptions go in `packages/core`, because #1180's Settings section and the output labels render them in web. Defaults and call settings stay in the API.

**Lean: B.** The issue requires each role's name and description "for Settings and the output labels". Those are web surfaces, and core is how web and api share vocabulary. Defaults stay server-side, because they are install config, and a later per-provider mapping (#1176) shouldn't ship to the browser.

### Decision 4 — Wrapper shape and attribution

The AI service exposes `stream`, `generateText` and `generateObject`. Each takes `{ role, organizationId?, …callArgs }`, and each returns the SDK's result plus `attribution: { role, modelId, provider, account: "platform" }`.
- For `stream`, the attribution is known before the first chunk, so the portal can record it at turn start.
- `organizationId` is accepted and unused now. It is the parameter #1177, #1179 and #1181 resolve against, so call sites never change again.
- `resolveModel({ role, organizationId? })` returns `{ model, callSettings, attribution }`. Call settings are provider-neutral: `{ reasoning?: "high" | …, timeout, maxRetries }`. The service maps `reasoning` to `providerOptions.anthropic` thinking/effort.

There is one sub-choice: `generateObject` is deprecated in v6.
- **A.** Keep it underneath the wrapper.
- **B.** Implement the wrapper on `generateText` + `Output.object` now.

**Lean: A.** B changes how Anthropic is asked for structured output, which risks the "behaves as today" criterion. #1176 already owns the structured-output mode decision (native schema vs JSON mode + zod), and the wrapper's name keeps call sites stable when it switches.

### Decision 5 — The one test hook

- **A.** `jest.mock("ai")` everywhere, as the portal test does today.
- **B.** An injectable caller on the service: `AiService.setCallerForTesting({ streamText, generateText, generateObject })`.
- **C.** A model override on the resolver: `AiService.setModelForTesting(role → MockLanguageModelV3)` from `ai/test`.

| | A | B | C |
|---|---|---|---|
| Wrapper code (logging, timeouts, errors, attribution) exercised in tests | Bypassed | Bypassed | Real SDK + real wrapper run |
| Migration cost for ~100 low-level seam uses | Medium | Low (same shapes) | Higher: fakes become mock model responses |
| One seam for unit + integration | No (ESM module mocks per file) | Yes | Yes |

**Lean: C**, with a small helper that turns a canned object or text into a `MockLanguageModelV3`. That keeps the migration of the existing fakes mostly mechanical. C is the only option that tests the wrapper itself, and the wrapper is where this ticket's guarantees live: timeouts, error cleaning, usage logs and attribution.

What goes:
- the per-file `generateObject` / `generateText` / `anthropic` params;
- `__setJsonataSuggesterForTesting` and `__setFilterSqlSuggesterForTesting`.

What stays: `configureRestApiAdapterDeps({classifier})`. It is adapter dependency injection that replaces the whole classifier, heuristics included, not an AI hook (see Open question 2).

### Decision 6 — Timeouts and retries

- **A. Per-role constants in the role table:**
  - `agent`: `{ chunkMs: 60_000, stepMs: 180_000 }`. There is no total cap, because a 10-step turn with tools is legitimately long; `chunkMs` catches a hung stream.
  - `chart_codegen`: 180 s total (adaptive thinking at high effort).
  - The four setup roles: 30 s.
  - `maxRetries`: 3 for `agent` (unchanged), 2 elsewhere (the SDK default, unchanged).
- **B. Also expose each timeout as an operator variable.** That is twelve more variables before anyone has asked for one.

**Lean: A.** #1176's in-cluster models are the case that might need longer timeouts. That ticket can add one per-catalog-entry timeout multiplier if a slow GPU proves it necessary. The numbers above are starting points, to be checked against the p99 of the new usage logs (`durationMs`).

### Decision 7 — Error cleaning

The wrappers catch every provider error. They log it once through `sanitizeError` with role, model and a classified `kind` (`timeout | rate_limited | overloaded | auth | invalid_output | provider_error`). Then they throw `AiCallError { role, kind }`, whose `message` is a fixed, user-safe sentence per kind. The three leaks change as follows:
- **Portal:** the SSE error sends the `AiCallError` message; unknown errors get a fixed fallback.
- **`visualize_d3`:** it relays the `AiCallError` message, so the allowlist entry's claim "carries no server internals" becomes true by construction.
- **Transform 502:** it carries the `AiCallError` message.

The callers' own error-classification code collapses onto `kind`. Users see wording change only on these error paths. That is the one intended visible difference, and it needs a `kind: fix` release note.

**Lean: as described.** It is the #1161 rule applied to model calls, and #1181 needs exactly this boundary to keep key fragments out of responses.

### Decision 8 — Usage logging

Each call logs one `ai.usage` line. The fields are `role`, `modelId`, `provider` and `account`; the token counts `inputTokens`, `outputTokens`, `reasoningTokens`, `cacheReadTokens` and `cacheWriteTokens`; and `durationMs`, `organizationId` and `steps`. For `stream`, the line comes from `onFinish`'s `totalUsage`. The log replaces `generateCode`'s "codegen usage" line.

**Lean: pino log, not a table.** Its consumer is the pricing model's re-run (§7), which reads aggregates from CloudWatch. A durable per-call ledger is a billing record. If #1177/#1179 need one for per-model metering, they add it behind this same wrapper.

## Tradeoff comparison

| | D1 A | D2 A | D3 B | D4 A | D5 C | D6 A | D7 | D8 log |
|---|---|---|---|---|---|---|---|---|
| Carried by the spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Reworked by a later child | #1176 extends the list | No | No | #1176 may swap `generateObject` internals | No | #1176 may add a multiplier | No | Possibly a ledger |

## Recommendation

1. A role table, `AI_MODEL_ROLES`: the six ids, names and one-line descriptions live in `packages/core`; the API's AI service adds each role's default model id, reasoning setting, timeout and retries.
2. A built-in model list in the AI service (seed: `claude-sonnet-4-6`, `claude-opus-4-8`, `claude-haiku-4-5-20251001`, all provider `anthropic`). Each role's default and every override must name an entry.
3. Six literal variables, `AI_MODEL_<ROLE>`, read in `environment.ts`. `assertAiModelConfig()` runs in `index.ts`'s boot try-block and throws `AiModelConfigError` for an empty or unknown value; the message names the variable and the valid ids. Add a new ApiCode `AI_MODEL_CONFIG_INVALID`.
4. `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` are deleted from `environment.ts`, `.env.example` and the egress map, with no alias.
5. `resolveModel({ role, organizationId? })` returns `{ model, callSettings, attribution }`, and the wrappers `stream` / `generateText` / `generateObject` take `{ role, organizationId?, … }` and return the result plus `attribution`.
6. `reasoning` is a role setting the service maps to Anthropic thinking/effort. No file outside the AI service imports `@ai-sdk/anthropic` or passes `providerOptions.anthropic`, and a guard test enforces it, in the shape of `ai-sdk-zod.guard.test.ts`.
7. Every call gets the role's timeout (Decision 6). Retries stay as today.
8. The wrappers throw `AiCallError { role, kind }` with a fixed message per kind; the three leaks above use it.
9. One `ai.usage` log line per call, including the agent loop.
10. One test hook, `AiService.setModelForTesting`, backed by `MockLanguageModelV3`, with a helper for canned responses. The per-file seams and the two `__set…ForTesting` setters are removed. Both portal contract tests pass unchanged.
11. Declare `ai` in `apps/api/package.json` and remove the unused `ollama-ai-provider-v2`.
12. Docs and parity, all in this PR:
    - `.env.example`;
    - the `subprocessor-egress-parity.test.ts` map;
    - Helm `values.yaml` (commented examples under `config:`) and the README values table and Egress bullet;
    - `DEPLOYMENT_SECURITY_REVIEW.md` §1 rows naming role + variable;
    - `TIER_PRICING_MODEL.md`: :9, :24 and §7 step 1 point at the role defaults, plus a note that changing a role's prod model requires a §7 re-run. The `chart_codegen` row cites `VISUALIZE_D3_UNITS_PER_CALL`.
13. A release note with `kind: fix` for the cleaned error messages. If review judges that wording change too small to mention, use `kind: none` instead.

## Open questions

1. **Does `configureRestApiAdapterDeps({classifier})` count as a "per-file AI test hook"?** It swaps the whole classifier, heuristics fallback included, for 5 integration files. Lean: keep it. It is adapter dependency injection, not an AI seam. Its `haiku` default goes through the wrapper like every other call.
2. **Should the `.haiku.ts` files be renamed** now that the model is configurable (`classifier.haiku.ts` → `field-classifier.ai.ts`, …)? Lean: yes, in this PR. The names state a model that is now a default, and a rename is cheap while every importer is being touched anyway.
3. **Should the `agent` role's `chunkMs` of 60 s be lower?** Adaptive thinking can pause between chunks. Lean: 60 s; tune it from `durationMs` and the first in-cluster window (#1223).
4. **Does the interpret call need `organizationId` passed through `createInterpretDeps`?** Today interpret runs in a job without an org-scoped caller. Lean: yes. Thread it now, because #1179's org selection needs it and the deps are being rebuilt anyway.

## Enterprise-scale considerations

- **Concurrency & correctness:** the resolver is pure over boot-time config, so it has no shared mutable state; the module singleton in the view-filter suggester goes away. Lean: no locks needed.
- **Accuracy & auditability:** the usage logs are a pricing input, not a billing record. This is a conscious, stated downgrade: a ledger is #1177/#1179's call if per-model metering needs one. Attribution is returned per call, so #1179 can persist it on `portal_messages`.
- **Failure modes:** bad config fails closed at boot, never at first call. Provider errors fail closed for the request with a clean message, and timeouts bound every call. The classifier's fail-soft heuristics fallback is unchanged. Lean: as stated.
- **Scale & unbounded growth:** one log line per call. The classifier sends batches of 8, so a large probe writes many lines. Lean: acceptable at info level; aggregate in CloudWatch.
- **Multi-tenancy:** N/A for resolution, because install config is global. `organizationId` is carried in the signature and the logs so #1179/#1181 plug in per org.
- **Contract stability:** the role ids and the `AI_MODEL_<ROLE>` variables become an operator contract (Helm values). Lean: freeze the six ids now; a seventh role is additive.
- **Data lifecycle:** N/A: no stored data. Logs follow existing retention.

## What this doesn't decide

- Providers other than Anthropic, the catalog's full fields and structured-output mode (#1176).
- Tier allowed-model lists and caps (#1177).
- Org selection and its storage (#1179), the Settings section (#1178/#1180) and credentials (#1181).
- Default models, prompts or credit prices.

## Next step

`/spec 1172` pins down the role table, the model list, the variable names, the boot error, the wrapper signatures, `AiCallError` kinds, the `ai.usage` fields and the test-hook helper. `/plan 1172` then slices the work test-first, in this order:
1. The role table and model list, plus the boot assertion.
2. `resolveModel` and the wrappers, with the mock-model hook.
3. Migrate the setup roles (interpret, the classifier, the transform suggester, the view-filter suggester).
4. Migrate `chart_codegen`.
5. Migrate the agent loop (usage + timeout + error chunk).
6. Remove the old seams, add the provider-import guard, the dependency cleanup and the docs/parity updates.
