# Agent prompt caching — Spec

**Issue:** [EnterpriseBT/portal-ai#1226](https://github.com/EnterpriseBT/portal-ai/issues/1226) · **Epic:** #1175 · **Discovery:** `docs/AGENT_PROMPT_CACHING.discovery.md`

This spec pins how the `agent` and `chart_codegen` roles ask the provider to cache their stable prompt prefix:
- a provider-neutral `cache` role setting;
- the cache markers `AiService` places from it (three explicit plus one automatic, never more);
- the split of the agent's per-step system prompt;
- a deterministic custom-toolpack order;
- the `ai.usage` fields that show whether caching works;
- the pricing re-run that follows from measured numbers.

## Key decisions (flag for review)

1. **The caching choice is a role setting** (discovery D1). `AiRoleSettings.cache` holds TTLs only. `AiService` alone turns it into provider options, so the boundary guard (`__tests__/ai-provider-boundary.guard.test.ts`) is unchanged.
2. **Markers** (discovery D2):
   - the last tool and the first system message, at `prefixTtl`;
   - the last settled history message, at `conversationTtl`;
   - top-level automatic caching, at `conversationTtl`.

   Anthropic counts the automatic breakpoint as one of its 4 slots, and four explicit markers plus automatic is a 400. So the limit holds **by construction**, and a unit test counts the markers on the request the SDK actually builds.
3. **Split TTL** (discovery D5): `agent` uses `prefixTtl: "1h"` and `conversationTtl: "5m"`. Turn gaps range from seconds to hours across customers, so the stable tools and system prefix are insured against 5–60 minute gaps while the per-turn tail stays cheap. A longer TTL must come before a shorter one, and the type enforces it.
4. **`chart_codegen`** gets `prefixTtl: "5m"` only: one system marker, no history and no automatic caching.
5. **Settled history** is the prefix of replayed messages that the moving full-results window has already summarized. `reconstructModelMessages` reports its length, and the portal passes that count through as a neutral number.
6. **Fail open on cost, closed on shape.** A cache miss only costs money. A malformed marker set is a 400 that fails the turn, so marker placement is a pure, tested function.
7. **An install can turn caching off.** `AI_PROMPT_CACHING=off` disables every marker on every role, for a residency or compliance install that doesn't want prompt prefixes kept at the provider. It is unset or `on` by default. Any other value refuses boot, as a bad `AI_MODEL_<ROLE>` does.
8. **Tier caps don't change.** §7 of `docs/TIER_PRICING_MODEL.md` is re-run from measured `ai.usage`, and changing the caps is its own ticket.

## Amendment (code review, 2026-12-07)

`/code-review` found that the step reminders, as the second system message, sit before every message: Anthropic renders tools → system → messages. A step whose reminder changes (after a table, chart or change card) therefore missed the settled-history and tail caches, and rewrote the history at 1.25× instead of reading it at 0.1×. The smoke walk's chart turn showed it: its second step read only the 37K prefix. This supersedes Key decision 3's automatic marker and the surface below where they differ:

1. **The reminders move after the messages.** `narrationStepPrep()` takes no argument and returns `{ messages: [...messages, stepReminderMessage(reminders)] }`: one user message whose single text part is `<system-reminder>\n…\n</system-reminder>`. It is sent for that step only; the SDK rebuilds the next step from the original and response messages, so it is never stored. The system prompt is the same on every step.
2. **The tail marker is explicit, and automatic caching is gone.** `CachePlan.automatic` becomes `tail: boolean` (true when `conversationTtl` is set). `AiService` wraps `prepareStep` (or supplies one) so each step marks **its last input message** at `conversationTtl`, never a message `prepareStep` appends. A `prepareStep` that returns `messages` must keep the step's input as a prefix; one that doesn't gets no tail marker (fails open).
3. **The count is still 4 at most:** the last tool (1h), the first system message (1h), the settled message (5m) and the tail (5m). No top-level `providerOptions.anthropic.cacheControl` is set.
4. **Tests:** `cacheMarkers` returns `tail`; the stream cases expect `message:<last>` in place of `request`; two new cases cover an appended message (unmarked, the step's last input message marked) and a replaced message list (no tail); the narration unit and contract tests read the reminders from the last message and assert the system prompt is identical on every step.
5. **Acceptance addition:** in a turn whose second step follows a rendered block, that step reads the history as well as the prefix (its read exceeds the prefix size P).

## Amendment (adversarial walk, 2026-12-07)

The walk found that the first turn after any turn that used tools read only the prefix and about 350 tokens of history. Replayed tool results carried #1071's per-result mark (`{ fromEarlierTurn: true, result }`, or a `[From an earlier turn]` prefix on text), so they never matched what the live step had sent, and everything after the turn's first tool call was rewritten at 1.25× instead of read at 0.1×. This supersedes the parts of the surface above where they differ:

1. **Replay sends each result exactly as its live step did.** `replayResult` returns the stored summary for a row result, else `toModelView(content)`, with no wrapper and no prefix. The tool message uses the SDK's default model output (text for a string, JSON otherwise, `null` for none), matching `wrapWithModelOutputCap`. `EARLIER_TURN_PREFIX` is removed.
2. **"From an earlier turn" is said by position.**
   - `EARLIER_RESULTS_REMINDER` joins a step's reminders, first, whenever its messages hold a tool message before the user's latest message. It goes after the history, so it costs nothing cached.
   - The system prompt's rule says that every tool result before the user's latest message came from an earlier turn, a row result's "[Previous … result …]" included.
3. **What still changes bytes:**
   - A result whose rows aren't stored (#1038) replays as its summary.
   - A result older than the full-results window is summarized when the window moves.
   - A tool's own `toModelOutput` shape is not stored.

   Each costs one history rewrite, then reads resume.
4. **Tests:** replay equals the cap wrap's live output for a JSON, a text and a capped result. The narration step adds the reminder when history holds an earlier tool result, keeps it on later steps, and leaves it out otherwise. The system prompt states the positional rule and no longer names `fromEarlierTurn`.

## Scope

### In scope
- The `cache` setting on `AiRoleSettings`, set on `agent` and `chart_codegen`.
- Cache marking in `AiService.stream` and `AiService.generateText`, including the wrapped `prepareStep`.
- `narrationStepPrep` returning the system prompt as a base message plus a reminder message.
- A settled-message count from `reconstructModelMessages`, carried through `PortalWithMessages`, `streamResponse` and `AiService.stream`.
- `ORDER BY created, id` in `OrganizationToolpacksRepository.findManyByIds`.
- The `AI_PROMPT_CACHING` install switch (`on` | `off`): boot-validated, logged at boot, and documented in `.env.example`, the Helm chart and the security review.
- New `ai.usage` fields: `uncachedInputTokens`, `cacheWrite5mTokens` and `cacheWrite1hTokens`.
- Doc updates in `TIER_PRICING_MODEL.md` (§1 rate row, §3 measured per-turn cost and citation, §5 margins) and `DEPLOYMENT_SECURITY_REVIEW.md` (how long the provider holds the cache).
- A release note.

### Out of scope
- Reordering the system prompt (D4).
- Caching for `spreadsheet_interpret` and the setup roles.
- Changing the tier caps.
- Making the history window stable at storage time.
- Keep-alive or pre-warm requests.

## Surface

### `apps/api/src/config/ai-models.config.ts`

```ts
/** How long the provider keeps a cached prefix. A longer TTL must come
 *  first in the prompt, so the conversation's can't outlive the prefix's. */
export type AiCacheSettings =
  | { prefixTtl: "1h"; conversationTtl?: "5m" | "1h" }
  | { prefixTtl: "5m"; conversationTtl?: "5m" };

export interface AiRoleSettings {
  defaultModelId: string;
  reasoning?: AiReasoning;
  timeout?: AiTimeout;
  maxRetries: number;
  /** Absent: nothing is cached. `prefixTtl` covers the tools and the first
   *  system message. `conversationTtl` (absent: no history marker and no
   *  automatic caching) covers the settled history and the growing tail. */
  cache?: AiCacheSettings;
}
```

- `agent` gains `cache: { prefixTtl: "1h", conversationTtl: "5m" }`.
- `chart_codegen` gains `cache: { prefixTtl: "5m" }`.
- The other four roles have no `cache`.
- The agent's comment gains one line: changing its `cache` setting means re-running §7.

The install switch:

```ts
export const AI_PROMPT_CACHING_ENV_VAR = "AI_PROMPT_CACHING";

/** Unset ⇒ true. "on" ⇒ true, "off" ⇒ false (trimmed, case-sensitive).
 *  Anything else, empty included, throws AiModelConfigError naming the
 *  variable and "on" / "off". */
export function parsePromptCaching(raw: string | undefined): boolean;

/** The cache settings a role runs with: its `cache`, or undefined when
 *  the install turned caching off. */
export function roleCache(
  role: AiModelRole,
  env: AiModelEnv = environment
): AiCacheSettings | undefined;
```

- `AiModelEnv` adds `AI_PROMPT_CACHING`.
- `assertAiModelConfig` also calls `parsePromptCaching`, so a bad value is a fatal `AI_MODEL_CONFIG_INVALID` at boot.
- `environment.ts` adds `AI_PROMPT_CACHING: process.env.AI_PROMPT_CACHING`.
- The `index.ts` boot line `AI model roles resolved` adds `promptCaching: "on" | "off"`.

### `apps/api/src/services/ai.service.ts`

**`cacheMarkers`** is a pure function, exported for tests:

```ts
export interface CachePlan {
  /** Name of the tool to mark (the last key of `tools`), or null. */
  tool: string | null;
  /** Mark the first system message. */
  system: boolean;
  /** Index into `messages` to mark, or null. */
  message: number | null;
  /** Turn on top-level automatic caching. */
  automatic: boolean;
}

export function cacheMarkers(args: {
  cache: AiCacheSettings | undefined;
  toolNames: string[];
  hasSystem: boolean;
  messageCount: number;
  settledMessages: number | undefined;
}): CachePlan;
```

| Case | Result |
|---|---|
| `cache` undefined | all null or false |
| tools present | `tool` is the last tool name; none: `null` |
| a system prompt | `system` is true |
| `conversationTtl` set and `0 < settledMessages < messageCount` | `message` is `settledMessages - 1`, so the marker is never on the last message; otherwise `null` |
| `conversationTtl` set | `automatic` is true |

Invariant: the explicit markers are at most 3, plus at most 1 automatic.

`AiService` reads `roleCache(role)` for the plan, never `AI_ROLE_SETTINGS[role].cache` directly, so the install switch covers every role.

**Applying a plan** is a private helper that `stream` and `generateText` call before the SDK call:
- It turns `system` into `SystemModelMessage[]`: a string becomes one message, and an array keeps its order. The first message gets `providerOptions.anthropic.cacheControl = { type: "ephemeral", ttl: prefixTtl }`.
- It shallow-copies the marked tool with the same `providerOptions`.
- It copies `messages` and adds `cacheControl` (`conversationTtl`) to the marked message's `providerOptions`.
- When `automatic`, it merges `anthropic.cacheControl: { type: "ephemeral", ttl: conversationTtl }` into the call's top-level `providerOptions`, alongside any `reasoningOptions`.
- Existing `providerOptions` on a message or tool are merged, never replaced.

**`stream`** gains one call-site argument, `settledMessages?: number`: the number of leading `messages` that the next turn will resend byte-identical. It's ignored when the role has no `conversationTtl`.

When the role has `cache`, `stream` wraps the caller's `prepareStep`:
- if the result carries `system`, it is normalized to `SystemModelMessage[]` with the first message marked at `prefixTtl`;
- if not, the SDK keeps the already-marked initial system;
- `prepareStep` results never add a marker.

**`generateText`** applies the plan with `toolNames: []`, `messageCount: 0` and no `settledMessages`, so `chart_codegen` marks only its system prompt.

**`usageFields(usage, steps)`** adds:

| Field | Source | Absent |
|---|---|---|
| `uncachedInputTokens` | `usage.inputTokenDetails.noCacheTokens` | `null` |
| `cacheWrite5mTokens` | the sum over steps of `providerMetadata.anthropic.usage.cache_creation.ephemeral_5m_input_tokens` | `null` when no step reports it |
| `cacheWrite1hTokens` | as above, `ephemeral_1h_input_tokens` | `null` |

`inputTokens` keeps its meaning, the total of uncached, read and write tokens, and its JSDoc says so. `stream` passes `event.steps`, and `generateText` passes `result.steps`.

### `apps/api/src/services/portal.service.ts`

- **`narrationStepPrep(system: string)`** now returns `{ system: SystemModelMessage[] }`: `[{ role: "system", content: system }, { role: "system", content: reminders.join("\n\n") }]`. The reminders are unchanged (`NEXT_TOOL_REMINDER`, plus `renderedBlockReminder` / `changeCardReminder` as today), and the base string is byte-identical on every step.
- **`reconstructModelMessages(messages)`** returns `{ messages: ModelMessage[]; settledCount: number }`. `settledCount` is the number of model messages built from stored rows before `cutoff`. It is 0 when `cutoff === -1`.
- **`PortalWithMessages`** gains `readonly settledMessageCount: number`, a lazy getter that shares the `coreMessages` projection.
- **`streamResponse`** gains `settledMessageCount: number` and passes `settledMessages: settledMessageCount` to `AiService.stream`.
- **`routes/portal-events.router.ts`** (`:108`, `:222`) destructures `settledMessageCount` and passes it through.

### `apps/api/src/db/repositories/organization-toolpacks.repository.ts`

`findManyByIds` adds `.orderBy(asc(organizationToolpacks.created), asc(organizationToolpacks.id))`. Its JSDoc says why: the tool definitions are the cached prefix, so their order must be identical from turn to turn.

### Docs
- **`docs/TIER_PRICING_MODEL.md`:**
  - §1 gains the row "Sonnet 4.6 cache write (1h) | 1M tokens | $6.00", taken from the pricing page on the re-run date.
  - §3 replaces the estimated per-turn derivation with the measured light and heavy turns (the smoke's `ai.usage` lines) and the citation `portal.service.ts:697-704` with the current `streamResponse` line.
  - §5 margins are recomputed.
  - §6 records "caps unchanged; revisit in a separate ticket".
- **`docs/DEPLOYMENT_SECURITY_REVIEW.md`:**
  - the agent and codegen LLM rows (§1) and the Anthropic subprocessor row note that **prompt prefixes are cached at Anthropic for up to 1 hour (agent) or 5 minutes (codegen)**, isolated per workspace and never shared across organizations;
  - `AI_PROMPT_CACHING=off` disables provider-side caching for an install that requires it.
- **`apps/api/.env.example`, `deploy/helm/portalai/values.yaml` (a commented `config` example) and the Helm README's `config` row and LLM egress bullet:** `AI_PROMPT_CACHING`, its default and what `off` means (no prefix is kept at the provider; turns cost more).
- **`release-notes/unreleased/1226-agent-prompt-caching.md`:** `kind: none`. Users see no change; the platform's cost drops.

## Migration
None. No schema change.

## Seed
None.

## TDD test plan

Run from `apps/api`: `npm run test:unit` and `npm run test:integration` (never raw jest).

### `__tests__/config/ai-models.config.test.ts` (+7)
1. `agent.cache` is `{ prefixTtl: "1h", conversationTtl: "5m" }`.
2. `chart_codegen.cache` is `{ prefixTtl: "5m" }`.
3. The four other roles have no `cache`.
3a. `parsePromptCaching`: unset and `"on"` return true, `"off"` returns false, and `" off "` is trimmed.
3b. `parsePromptCaching`: `""`, `"OFF"`, `"false"` and `"0"` throw `AiModelConfigError`, naming `AI_PROMPT_CACHING` and the two valid values.
3c. `roleCache`: under `off`, every role returns undefined; unset returns each role's own `cache`.
3d. `assertAiModelConfig` throws for a bad `AI_PROMPT_CACHING`.

### `__tests__/services/ai.service.test.ts` (+14)

**`cacheMarkers`** (pure):
4. No `cache` gives an empty plan.
5. The tool marker is the last tool name, and `null` with no tools.
6. `system` follows `hasSystem`.
7. `message` is `settled - 1` when `0 < settled < count`.
8. `message` is `null` when `settled` is 0, undefined or ≥ `count`, so the last message is never marked.
9. No `conversationTtl` gives `message: null` and `automatic: false`.
10. Property check over a grid of inputs: explicit markers ≤ 3 and total ≤ 4.

**`stream`**, against a mock model that records the V3 request in `doStreamCalls`:
11. The agent's step 0 marks the last tool (`ttl: "1h"`), the first system message (`"1h"`), `messages[settled-1]` (`"5m"`) and top-level `providerOptions.anthropic.cacheControl` (`"5m"`), and **counts exactly 4 markers**.
12. Step 1, through `narrationStepPrep`: the base system message is marked and the reminder isn't, and the total is still ≤ 4.
13. A turn with `settledMessages: 0` marks 3.
14. A role without `cache` (`api_field_classifier` streamed from a mock model) has no `cacheControl` anywhere.
15. A tool's and a message's existing `providerOptions` survive the merge.
15a. With `AI_PROMPT_CACHING=off`, the agent's request carries no `cacheControl` anywhere, and neither does `chart_codegen`'s.

**`generateText`:**
16. `chart_codegen` marks only its system message (`"5m"`): no top-level `cacheControl`, and its `reasoningOptions` are intact.

**`ai.usage`:**
17. It logs `uncachedInputTokens`, plus `cacheWrite5mTokens` / `cacheWrite1hTokens` summed over steps from `providerMetadata`, and `null` when no step reports them.

### `__tests__/services/portal-narration-step.contract.test.ts` (edit, +1)
- The system recorder joins every system message, so the existing reminder assertions hold.
18. Every step's first system message is the identical base string.

### `__tests__/services/portal.service.test.ts` (+3)
19. `settledMessageCount` is 0 with two or fewer assistant rows.
20. With four assistant rows, `settledMessageCount` equals the model messages built before the cutoff, and those messages are the summarized ones.
21. `streamResponse` passes `settledMessages` to `AiService.stream`.

### `__tests__/__integration__/db/repositories/organization-toolpacks.repository.integration.test.ts` (+1)
22. `findManyByIds` returns rows ordered by `created, id` whatever order the ids are passed in.

### `__tests__/subprocessor-egress-parity.test.ts` (edit)
- Classify `AI_PROMPT_CACHING` as `anthropic`, like the `AI_MODEL_*` variables. The test fails until it is.

### Unchanged and confirmed green
- The `ai-provider-boundary.guard.test.ts` guard, with no allowlist change.
- `portal-tool-error.contract.test.ts`.

**Totals ≈ 27 cases** (26 unit, 1 integration). The live marker check runs in the smoke, not in a suite, because no test calls the real model.

## Acceptance criteria
- [ ] A portal turn of two or more steps logs `ai.usage` with `cacheReadTokens > 0`, so step 1 reads what step 0 wrote.
- [ ] A second turn in the same session within 5 minutes logs `cacheReadTokens` at least the size of the tools and system prompt. A turn after a gap of 6–60 minutes still reads the tools and system prompt (`cacheWrite1hTokens` was written on the first turn).
- [ ] No agent or codegen request is refused for its cache markers: no 400 in a 3-turn walk.
- [ ] Two charts within 5 minutes: the second `chart_codegen` `ai.usage` shows `cacheReadTokens > 0`.
- [ ] Roles without `cache` log `cacheWriteTokens` 0 or null, unchanged.
- [ ] With `AI_PROMPT_CACHING=off`, the boot log shows `promptCaching: "off"` and a 2-step turn logs `cacheReadTokens` and `cacheWriteTokens` of 0. A value such as `AI_PROMPT_CACHING=no` refuses boot with `AI_MODEL_CONFIG_INVALID`.
- [ ] `ai.usage` carries `uncachedInputTokens`, `cacheWrite5mTokens` and `cacheWrite1hTokens`.
- [ ] `TIER_PRICING_MODEL.md` §1/§3/§5/§6 and `DEPLOYMENT_SECURITY_REVIEW.md` are updated from the measured walk.

## Risks & rollback
- **A marker shape the API refuses (400).** It fails every agent turn, so it's fail-closed with a high cost. It's detected by the `ai.error` `kind: provider_error` spike and the smoke's 3-turn walk. Rollback needs no code: set `AI_PROMPT_CACHING=off` and restart.
- **Caching silently does nothing** (an invalidator we missed, or a prefix below the minimum). The cost stays as today and the fix fails open. It's detected by `cacheReadTokens` staying 0 in the walk. The tests pin the byte-stable inputs (system base, tool order).
- **The 1h write never pays back** (most gaps are under 5 minutes or over an hour). The cost is at most 0.75× of the prefix once per conversation. `cacheWrite1hTokens` against reads shows it, and the fix is changing `prefixTtl` in config.
- **Provider-side retention.** Prompt prefixes now sit in Anthropic's cache for up to 1 hour. That's within the existing subprocessor terms. It is documented in the security review, and `AI_PROMPT_CACHING=off` turns it off for an install that can't accept it.
- **#1176 adapters.** A non-Anthropic provider ignores `cacheControl`. The adapter maps `cache` to its own mechanism or drops it, with no call-site change.

## Files touched
- Edit: `apps/api/src/config/ai-models.config.ts`, `apps/api/src/environment.ts`, `apps/api/src/index.ts`, `apps/api/.env.example`
- Edit: `deploy/helm/portalai/values.yaml`, `deploy/helm/portalai/README.md`
- Edit: `apps/api/src/services/ai.service.ts`
- Edit: `apps/api/src/services/portal.service.ts`
- Edit: `apps/api/src/routes/portal-events.router.ts`
- Edit: `apps/api/src/db/repositories/organization-toolpacks.repository.ts`
- Edit (tests): `apps/api/src/__tests__/config/ai-models.config.test.ts`, `__tests__/subprocessor-egress-parity.test.ts`, `__tests__/services/ai.service.test.ts`, `__tests__/services/portal-narration-step.contract.test.ts`, `__tests__/services/portal.service.test.ts`, `__tests__/routes/portal-events.router.test.ts` (its `pendingTurn` / `answeredTurn` fixtures gain `settledMessageCount: 0`), `__tests__/__integration__/db/repositories/organization-toolpacks.repository.integration.test.ts`; `__tests__/helpers/ai-mock-model.util.ts` if a recorder helper for marked parts is needed
- Edit: `docs/TIER_PRICING_MODEL.md`, `docs/DEPLOYMENT_SECURITY_REVIEW.md`
- New: `release-notes/unreleased/1226-agent-prompt-caching.md`

## Next step
`docs/AGENT_PROMPT_CACHING.plan.md` sequences about 4 slices on this branch:
1. The `cache` config, the `AI_PROMPT_CACHING` switch, `cacheMarkers`, and marking in `stream` and `generateText`, with the `ai.usage` fields (cases 1–17, plus 3a–3d and 15a).
2. The portal system split, the settled count and the router wiring (cases 18–21).
3. The deterministic toolpack order (case 22).
4. The measured smoke walk, then the pricing and security-review doc updates.
