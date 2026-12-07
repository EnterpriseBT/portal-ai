# Agent prompt caching — Plan

**TDD-sequenced implementation of the following, with the pricing and security docs updated from a measured walk:**
- the `cache` role setting and the `AI_PROMPT_CACHING` install switch;
- `AiService`'s cache markers and the `ai.usage` cache fields;
- the agent's split system prompt and its settled-history count;
- a deterministic custom-toolpack order.

Spec: `docs/AGENT_PROMPT_CACHING.spec.md`. Discovery: `docs/AGENT_PROMPT_CACHING.discovery.md`. Issue: #1226 (epic #1175). It builds on **#1172, merged into `epic/ai-model-control`**: `AiService.stream` / `generateText`, `AI_ROLE_SETTINGS`, `ai.usage` and the provider boundary guard.

Five slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `fix/1226-agent-prompt-caching`**, one PR into `epic/ai-model-control` (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from the package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Move to the next slice.

**Sequencing rationale:**
- **Slice 1:** config only. It adds the types, the switch and the boot guard. Nothing reads `cache` yet, so behavior is unchanged.
- **Slice 2:** `AiService` turns the settings into markers and logs the new usage fields. From this commit, `chart_codegen` caches fully. The agent gets its tools marker and the automatic tail, but its system marker misses between steps until slice 3 splits the system prompt. That is safe: the cost is no worse than today, and the request shape is valid.
- **Slice 3:** the portal splits the system prompt and passes the settled-history count, which completes the agent's four markers.
- **Slice 4:** the toolpack order is independent and small, kept apart so the repository change reviews alone.
- **Slice 5:** the measured walk. It is the live verification of the marker count, and its numbers feed the pricing re-run.

No migration and no seed.

---

## Slice 1 — The `cache` setting and the `AI_PROMPT_CACHING` switch

The config types, the agent's and codegen's `cache` values, `parsePromptCaching` / `roleCache`, the boot guard and log, and the docs for the new variable.

**Files**

- Edit: `apps/api/src/config/ai-models.config.ts`:
  - `AiCacheSettings`;
  - `AiRoleSettings.cache`;
  - the `agent` and `chart_codegen` values, plus the agent comment's §7 line;
  - `AI_PROMPT_CACHING_ENV_VAR`, `parsePromptCaching` and `roleCache`;
  - `AiModelEnv` widened;
  - `assertAiModelConfig` calls `parsePromptCaching`.
- Edit: `apps/api/src/environment.ts`: `AI_PROMPT_CACHING`.
- Edit: `apps/api/src/index.ts`: `promptCaching: "on" | "off"` on the `AI model roles resolved` line.
- Edit: `apps/api/.env.example`, `deploy/helm/portalai/values.yaml` (a commented `config` example) and `deploy/helm/portalai/README.md` (the `config` row and the LLM egress bullet).
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`:
  - the agent and codegen §1 rows and the Anthropic subprocessor row record provider-side prefix caching (up to 1h for the agent, 5m for codegen, isolated per workspace);
  - `AI_PROMPT_CACHING=off` is named as the way to disable it.

  These are written now, because the switch lands in this slice.
- Edit: `apps/api/src/__tests__/subprocessor-egress-parity.test.ts`: classify `AI_PROMPT_CACHING` as `anthropic`.
- New: `release-notes/unreleased/1226-agent-prompt-caching.md`: `kind: none`, with the line "Internal: AI requests reuse cached prompt prefixes; nothing changes for users."

**Steps**

1. **Tests (spec cases 1–3, 3a–3d).** In `__tests__/config/ai-models.config.test.ts`, cover:
   - the agent, codegen and other roles' `cache` values;
   - `parsePromptCaching`: valid, trimmed and refused values;
   - `roleCache` under `off` and unset;
   - `assertAiModelConfig` throwing on a bad value.

   Then add the egress-parity classification. Run; they fail.
2. **Implement** the config surface, the `environment.ts` entry and the boot-log field. Green.
3. Run `helm template` with the chart's test values (`--set-string` for any numeric tag) to confirm the values file still renders.
4. Lint and type-check.

**Done when:**
- cases 1–3d pass and the parity test is green;
- `AI_PROMPT_CACHING=no npm run dev` refuses boot with `AI_MODEL_CONFIG_INVALID`;
- unset, the boot log shows `promptCaching: "on"`;
- no request has changed yet.

**Risk:** the parity test fails until the variable is classified. That is expected, and it's why the classification is in this slice.

---

## Slice 2 — `AiService` cache markers and the `ai.usage` cache fields

This slice adds:
- `cacheMarkers` and the private plan application;
- `stream`'s `settledMessages` argument and the wrapped `prepareStep`;
- `generateText` marking;
- the three new `ai.usage` fields.

**Files**

- Edit: `apps/api/src/services/ai.service.ts`:
  - `CachePlan` and `cacheMarkers` (exported);
  - the plan application (system normalized to `SystemModelMessage[]`, the tool copy, the message copy, top-level `cacheControl` merged with `reasoningOptions`), driven by `roleCache(role)`;
  - `stream`: the `settledMessages` argument and the `prepareStep` wrap;
  - `generateText` marking;
  - `usageFields(usage, steps)`: `uncachedInputTokens`, `cacheWrite5mTokens`, `cacheWrite1hTokens`;
  - JSDoc: `inputTokens` is the total.
- Edit: `apps/api/src/__tests__/services/ai.service.test.ts`.
- Edit, only if needed: `apps/api/src/__tests__/helpers/ai-mock-model.util.ts`, adding a `cacheMarks(call)` helper that lists every `cacheControl` on a recorded V3 request (prompt messages and parts, tools, top-level) with its location and TTL. Cases 11–15a count markers through it.

**Steps**

1. **Tests (spec cases 4–10: `cacheMarkers`).** Pure-function cases, including the grid property check (≤ 3 explicit, ≤ 4 total, never the last message). Run; they fail. Implement `cacheMarkers`. Green.
2. **Tests (spec cases 11–15, 15a: `stream`).** Against `MockLanguageModelV3` via `setModelForTesting("agent", …)`:
   - step 0 has exactly 4 marks, with locations and TTLs (`1h` for the tool and system, `5m` for the message and the automatic tail);
   - step 1 through a `prepareStep` that returns `[base, reminder]` marks only the base;
   - `settledMessages: 0` gives 3 marks;
   - `api_field_classifier` has no marks;
   - existing `providerOptions` are merged;
   - `AI_PROMPT_CACHING=off` gives no marks, through `roleCache`'s env argument or an env stub.

   Run; they fail. Implement the plan application and the `prepareStep` wrap. Green.
3. **Tests (spec case 16: `generateText`).** `chart_codegen` marks only its system message at `5m`, has no top-level `cacheControl`, and keeps its adaptive-thinking options. Implement. Green.
4. **Tests (spec case 17: `ai.usage`).** Mock steps whose `providerMetadata.anthropic.usage.cache_creation` carries 5m and 1h counts produce the summed fields, a step without them gives `null`, and `uncachedInputTokens` comes from `noCacheTokens`. Implement. Green.
5. Confirm that `ai-provider-boundary.guard.test.ts` is green with **no allowlist change**, and that the existing `ai.service.test.ts` cases are unchanged.
6. Lint and type-check.

**Done when:**
- cases 4–17 and 15a pass;
- the agent's request carries the tools marker, a system marker and automatic caching;
- codegen's carries its system marker;
- `ai.usage` logs the new fields.

**Risk:** this is the slice where a request shape the API refuses would appear.
- The mock can't catch a 400 the real API would return. Slice 5's walk is the live check.
- Until then, the count invariant (case 10) and the "never the last message" rule (case 8) are the guards.
- Watch for the type of the SDK's `PrepareStepResult.system`: normalize all three forms (string, single message, array).

---

## Slice 3 — Portal: split system prompt and settled history

This slice adds:
- `narrationStepPrep` returning `[base, reminder]`;
- `reconstructModelMessages` returning the settled count;
- `PortalWithMessages.settledMessageCount`;
- `streamResponse` and the router passing it through.

**Files**

- Edit: `apps/api/src/services/portal.service.ts`:
  - `narrationStepPrep` returns `{ system: SystemModelMessage[] }`;
  - `reconstructModelMessages` returns `{ messages, settledCount }`;
  - `PortalWithMessages.settledMessageCount`, a lazy getter sharing the projection;
  - `streamResponse` takes `settledMessageCount` and passes `settledMessages`.
- Edit: `apps/api/src/routes/portal-events.router.ts` (`:108`, `:222`): destructure the count and pass it.
- Edit: `apps/api/src/__tests__/services/portal-narration-step.contract.test.ts`: the recorder joins every system message, plus case 18.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts`: cases 19–21, plus any `narrationStepPrep` assertions that compared a string.
- Edit: `apps/api/src/__tests__/routes/portal-events.router.test.ts`: the `pendingTurn` / `answeredTurn` fixtures gain `settledMessageCount: 0`, and the call to `streamResponse` asserts that it's passed.

**Steps**

1. **Tests (spec case 18).** Update the narration contract test's recorder, then assert that every step's first system message is the identical base. Run; it fails, because the system is still one string. Implement the split. Green, and the existing reminder assertions hold.
2. **Tests (spec cases 19–20).** `getPortal` with 2 and with 4 assistant rows: `settledMessageCount` is 0, then equals the count of summarized model messages before the cutoff. Implement. Green.
3. **Tests (spec case 21 and the router).** `streamResponse` passes `settledMessages` to the mocked `AiService.stream`, and the router passes `settledMessageCount` through. Implement. Green.
4. Run the whole `portal.service`, `portal-events.router` and `portal-narration-step` files, since the `narrationStepPrep` return type changed.
5. Lint and type-check.

**Done when:**
- cases 18–21 pass;
- an agent step 0 now carries all four markers, as slice 2's test proved against the mock;
- the portal GET response is unchanged, because the router picks only `portal`, `messages` and `pinnedBlocks`.

**Risk:**
- `portal.service.test.ts` has many cases that read `narrationStepPrep`'s return as a string. Diff the test names before and after editing so none is dropped by a scripted edit.
- The base system string must be passed through **unchanged**. A trailing join or newline difference silently breaks the cache. Case 18 pins it.

---

## Slice 4 — Deterministic custom-toolpack order

**Files**

- Edit: `apps/api/src/db/repositories/organization-toolpacks.repository.ts`: `findManyByIds` adds `.orderBy(asc(created), asc(id))`, with a JSDoc line on why.
- Edit: `apps/api/src/__tests__/__integration__/db/repositories/organization-toolpacks.repository.integration.test.ts`.

**Steps**

1. **Tests (spec case 22).** Create three toolpacks, then call `findManyByIds` with their ids in reverse and shuffled order. Rows come back in `created, id` order. Run; it fails, or passes by accident, so assert on ids whose insertion order differs from the order they're passed in. Implement. Green.
2. Lint and type-check.

**Done when:** case 22 passes. The tool definitions and the system prompt's custom-pack section are now byte-stable between turns.

**Risk:** none. The order changes once, for orgs with custom packs, and nothing depends on it.

---

## Slice 5 — Measured walk and pricing re-run

This slice is the live verification. It confirms the marker count against the real API, measures the cache, and updates the pricing doc with what was measured. Its "test" is the walk, recorded in the smoke doc (`/smoke 1226` scaffolds it after slice 4). No suite calls the real model.

**Files**

- Edit: `docs/TIER_PRICING_MODEL.md`:
  - **§1:** add the row "Sonnet 4.6 cache write (1h) | 1M tokens | $6.00", read from the pricing page on the walk date.
  - **§3:** the measured light and heavy turns replace the estimated derivation, and the stale `portal.service.ts:697-704` citation becomes the current `streamResponse` line.
  - **§5:** the margins are recomputed.
  - **§6:** record "caps unchanged; revisit in a separate ticket".

**Steps**

1. Against the dev stack (`LOG_FORMAT=json`, API log teed to `/tmp/api.log`), with caching on:
   - run a 3-turn portal session, with turns 1 and 2 under 5 minutes apart and turn 3 after 6 minutes or more;
   - generate 2 charts under 5 minutes apart;
   - repeat one turn with `AI_PROMPT_CACHING=off`.
2. Read the `ai.usage` lines and check them against the spec's acceptance criteria:
   - no 400s;
   - step reads above 0;
   - turn 2 reads at least the size of the tools and system prompt;
   - turn 3 still reads the prefix (the 1h write);
   - the second chart reads its system prompt;
   - `off` gives zero reads and writes.
3. Price the measured turns at §1's rates. Update §3, §5 and §6.

**Done when:** every acceptance criterion holds against the real API, and the pricing doc carries the measured numbers.

**Risk:**
- A 400 here sends the work back to slice 2: fix it, add a regression case to `cacheMarkers`, and walk again.
- If reads stay at 0, the prefix isn't byte-stable. Diff two consecutive request bodies with the markers stripped to find the invalidator (spec Risks). The likely suspects are a non-deterministic tool schema and a station-context field that changes between turns.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | The `cache` config, the `AI_PROMPT_CACHING` switch, the boot guard and log, the env, Helm and security-review docs, the release note | Cases 1–3d, egress parity |
| 2 | `cacheMarkers`, marking in `stream` and `generateText`, the `prepareStep` wrap, the `ai.usage` fields | Cases 4–17, 15a; boundary guard unchanged |
| 3 | The split system prompt, the settled count through `getPortal`, the router and `streamResponse` | Cases 18–21; the narration contract test |
| 4 | `findManyByIds` order | Case 22 (integration) |
| 5 | The measured walk and the §1/§3/§5/§6 re-run | Acceptance criteria against the real API |

## Cross-slice notes

- **Release note:** slice 1 adds it (`kind: none`), since slice 1 is the first to change `apps/api/src`.
- **Doc sync:** the security review, `.env.example` and Helm land with the switch in slice 1. The pricing doc lands with the measurement in slice 5. No Help, glossary or tool-description change is needed: users and the agent see the same behavior.
- **Env in tests:** `roleCache` takes `env` like `roleModel`, so tests pass an env object rather than mutating `process.env`.
- **Merging `providerOptions`:** `chart_codegen` already carries `reasoningOptions`. Slice 2's plan application merges `anthropic.cacheControl` into it and never replaces it (case 16).
- **Smoke and adversarial:** `/smoke 1226` after slice 4 scaffolds slice 5's walk as the smoke doc. Adversarial probes worth having:
  - a portal with more than 10 steps, against the 20-block lookback;
  - a custom pack whose schema changes between turns;
  - `AI_PROMPT_CACHING` with odd values.

## Next step

Implementation begins on this branch once discovery, spec and plan are confirmed: slice 1 first, tests first, one commit per slice.
