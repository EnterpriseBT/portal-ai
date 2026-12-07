# Agent prompt caching — Discovery

**Issue:** [EnterpriseBT/portal-ai#1226](https://github.com/EnterpriseBT/portal-ai/issues/1226) · Bug · full · child of epic [#1175](https://github.com/EnterpriseBT/portal-ai/issues/1175)

**Why this exists.** The #1172 smoke walk logged the first `ai.usage` line for a portal agent turn: **78,182 input tokens over 2 steps, with 0 cache read and 0 cache write**. Nothing on the agent path asks the provider to cache, so every step re-sends roughly 22K tokens of tool definitions, up to about 8.5K tokens of system prompt, and the conversation history at full price. `docs/TIER_PRICING_MODEL.md` §3 assumes the opposite: a typical turn of about 12K cache-read tokens plus 2K fresh, about $0.035. The tier turn caps (#498) are sized from $0.08 for a heavy turn. At the price the walk actually logged, input alone is about $0.23 a turn, so the caps' margins don't hold.

This is the change that makes the agent loop cache its stable prefix through `AiService`, using a provider-neutral role setting. It also re-runs the pricing model on measured numbers.

## The current shape

### Agent loop (`apps/api/src/services/portal.service.ts`)

| Piece | Location | Caching relevance |
|---|---|---|
| `streamResponse` | `:1160` | Builds the system prompt (`:1175`) and the tools (`:1177`) on every turn, then calls `AiService.stream({ role: "agent", system, messages, tools, stopWhen, prepareStep })` (`:1188-1196`). |
| Station context | `portal-events.router.ts:209-220`, `buildStationContext` `:1651` | Rebuilt for every message on purpose (#95), scoped to the turn's user. It holds no timestamps. |
| `narrationStepPrep` | `:276-322` | **Changes the system string on every step.** Step 0 gets `system + NEXT_TOOL_REMINDER`. Later steps get `system + renderedBlockReminder/changeCardReminder + NEXT_TOOL_REMINDER`. |
| History replay | `reconstructModelMessages` `:1465`, `RECENT_TURNS_FULL_RESULTS = 2` `:1403`, `summarizeToolResult` `:1447` | Tool results from the last 2 assistant turns are replayed in full; older ones are summarized. **The window moves**, so each new turn rewrites the third-most-recent turn's results into summaries. |

### System prompt (`apps/api/src/prompts/system.prompt.ts`, `buildSystemPrompt` `:1106`)

The prompt is built in this order:
1. the station name (`:1119`);
2. `callerSection` (`:1066`: the user's name, email, id and roles);
3. the static rules (`:1124-1230`);
4. the org timezone (`:1234`);
5. "Available Data": the entity roster (`:1337`), groups, SQL guidance, `PACK_PROMPT_SECTIONS` (`:303`, in registry order via `effectiveSections` `:959`), custom packs, connectors, scope and style.

Sizes: about **14.0K characters** for a `data_query`-only station and **34.2K characters (about 8.5K tokens)** with all 13 packs. The prompt is stable for a given (station, user) across turns, but per-user content sits at the very top.

### Tools (`ToolService.buildAnalyticsTools`, `apps/api/src/services/tools.service.ts:517-1204`)

- **Size:** about 80 tools, about 90K characters (about 22K tokens). This is the **largest static block**, and Anthropic renders it first.
- **Order:** the built-in tools come in code insertion order, so it's deterministic. Custom packs come from `organizationToolpacks.findManyByIds` with **no `ORDER BY`** (`db/repositories/organization-toolpacks.repository.ts:~285-294`), so their order can change between turns and silently break the cache.
- **What varies:** the set depends on the station's packs intersected with the tier's entitlements (`:571`). Write tools are dropped when no connector allows writes (`:1087-1098`). Custom tool descriptions get a cost note (`:1049-1052`).
- **Gates:** the gate wrappers (`:1110-1191`) replace `execute` and `toModelOutput` only, never `description` or `inputSchema`.

### AI service (`apps/api/src/services/ai.service.ts`, `config/ai-models.config.ts`)

| Piece | Location | Note |
|---|---|---|
| `AiRoleSettings` | `ai-models.config.ts:49-55` | `defaultModelId`, `reasoning?`, `timeout?`, `maxRetries`. The agent entry is at `:65-68`. |
| `reasoningOptions` → `resolveModel` | `ai.service.ts:162-166`, `:258-280` | The only place `providerOptions` is built today. It is a `Managed` key (`:160`), so call sites can't set it. |
| `stream` | `:303-338` | Spreads `...rest, model, ...callSettings`. This is where system, tools, messages and `prepareStep` would be marked for caching. |
| `usageFields` | `:171-179` | Already logs `cacheReadTokens` / `cacheWriteTokens`. **`inputTokens` is the total** (noCache + read + write, per `@ai-sdk/anthropic` `dist/index.js:1886`), so it stays high after the fix; only the split changes. |
| Boundary guard | `__tests__/ai-provider-boundary.guard.test.ts:20-23,67-68` | `providerOptions` may appear only in `ai.service.ts` and `ai-models.config.ts`. |

### Provider support (`@ai-sdk/anthropic` 3.0.117, `ai` 6.0.280)

- **Where `cacheControl` is honoured:** on a tool's `providerOptions` (`:1512-1531`), a system message's (`:2306`), a message's (applied to its last part) or a part's (`:2372`, `:2473`, `:2606`).
- **Call level:** a top-level `providerOptions.anthropic.cacheControl` becomes the request's `cache_control`, which is Anthropic's automatic caching up to the last cacheable block (`:3688`).
- **Breakpoint limit:** at most 4 breakpoints (`MAX_CACHE_BREAKPOINTS`, `:1158`). An extra one is **dropped with a warning**, not refused.
- **TTL:** `ephemeral` with `ttl: "5m" | "1h"`.
- **Per-step system:** `PrepareStepResult.system` accepts `SystemModelMessage[]` (`ai/dist/index.d.ts:1025`), so a step can send a cached base followed by an uncached reminder.
- **Anthropic's rules:** the render order is tools → system → messages. A breakpoint caches everything before it. Writes cost 1.25× base (5m) or 2× (1h), and reads 0.1×. The minimum cacheable prefix is 1,024 tokens on Sonnet 4.6 and Opus 4.8, and 4,096 on Haiku 4.5; a shorter prefix silently doesn't cache. A lookup reaches back at most 20 blocks from a breakpoint.

### Other roles

- **`chart_codegen`:** `VISUALIZE_D3_CODEGEN_SYSTEM` (`prompts/visualize-d3.prompt.ts:16`, about 1.5K tokens) goes through `AiService.generateText` (`tools/visualize-d3.tool.ts:142`) on Opus 4.8. It is above Opus's 1,024-token floor, and it is the same text for every tenant.
- **`spreadsheet_interpret`:** sends a `prompt` only, with no `system` (`services/spreadsheet-parsing-llm.service.ts:80`). Its instructions are inlined per call (`packages/spreadsheet-parsing/src/interpret/llm/prompt.ts:53`), on Haiku 4.5 with its 4,096-token floor.

## The design space

### Decision 1 — Where the caching choice lives

- **A. A role setting.** `AiRoleSettings` gains `cache?: { ttl: "5m" | "1h" }`. `AiService` translates it into provider options and places the breakpoints, so call sites stay provider-neutral and the guard holds unchanged.
- **B. Call sites mark their own blocks.** Portal sets `providerOptions` on its system message and tools. This needs a guard exception, and it puts Anthropic's syntax in a call site #1176 means to make provider-neutral.
- **C. A neutral per-call marker.** For example `system: [{ text, cacheable: true }]`, which `AiService` translates. It's more flexible than A, but it adds API surface before a second caller needs it.

| | A | B | C |
|---|---|---|---|
| Guard and the #1176 contract | intact | breached | intact |
| Call-site knowledge of caching | none, beyond prompt structure | provider syntax | a flag |
| Config-driven per role | yes | no | no |

**Lean: A.** Caching is a property of a role's traffic, like its timeout, and keeping it in config keeps the provider boundary where #1172 drew it.

### Decision 2 — Breakpoint placement (at most 4)

- **A. Automatic only.** The top-level `cacheControl` caches up to the last block. Within a turn it helps, but every turn's write lands after the newest content, so the next turn, whose system string differs per step and whose history window has moved, finds nothing to match.
- **B. Three explicit anchors plus automatic.** (1) On the **last tool**, which caches the tools even when the system changes. (2) On the **stable base system message**, which caches tools and system. (3) On the **last summarized history message**, the end of the region the moving window has already summarized, which stays byte-identical into the next turn. (4) Automatic caching for the tail, which serves step N+1 from step N. That uses all four slots. Per Anthropic's docs, **the automatic breakpoint takes one of the 4 slots**. **Four explicit markers plus automatic is a 400**, as is an explicit marker on the last block whose TTL differs from the automatic one. So the cap is three explicit markers plus automatic, and the history marker must never sit on the final block. It can't today, because the final block is always the turn's new user message or the step's latest tool result.
- **C. Anchors only (1 and 2), no history breakpoints.** Simpler, but every step re-pays the whole history.

| | A | B | C |
|---|---|---|---|
| Within-turn hits (step N+1) | yes | yes | prefix only |
| Cross-turn hits | no | tools, system and summarized history | tools and system |
| Slots used | 1 | 4 (3 explicit + automatic) | 2 |
| Needs the system split per step | no | yes | yes |

**Lean: B.** Tools and system are about 30K of the roughly 39K tokens per step, and the anchors are what make them survive between turns. The summarized-history breakpoint is the one placement that the moving window doesn't invalidate. It costs nothing extra: the prefix is written once, and the marker only adds a read point at a stable position, so it pays whenever the next turn comes soon and is free when it doesn't. The limits fail in two ways. Our SDK drops an extra explicit marker with only a warning, and the API refuses a fifth slot with a 400. So the count is pinned by a test against both: a unit test on the request the SDK builds, and a live verification (see Recommendation 6).

### Decision 3 — How the per-step system reminder stops busting the cache

- **A.** `narrationStepPrep` returns `system` as `[base, reminder]` (`SystemModelMessage[]`), and `AiService` marks only the first message.
- **B.** Move the reminders into a trailing user or assistant message. This changes what the model sees and risks the narration behaviour that the contract test pins.

**Lean: A.** It's the smallest change that keeps the model's input the same. `portal-narration-step.contract.test.ts` (`:24-33`, `:64-81`) is updated to join the system messages.

### Decision 4 — Prompt order: move per-user content below the static rules?

- **A. Leave the order alone.** The prefix is stable for a (station, user) conversation, which is where the turns repeat.
- **B. Put the static rules and pack sections first, and the caller and station name later.** That shares a cache entry across users of the same station, but the tools come first and vary by station, tier and connector write flags, so sharing across users helps only when their tool sets are identical too.

**Lean: A.** The measurable win is within a conversation; B moves the agent's instructions for a speculative gain. Revisit with `ai.usage` data.

### Decision 5 — TTL

Gaps between turns have no typical value: a customer may reply in seconds, minutes or hours, and one conversation can mix all three. Within a turn, steps are seconds apart. A cache read refreshes an entry's timer for free, and the lifetime counts from the **start** of the request. So a 5m entry stays warm through any run of turns that start under 5 minutes apart. A 1h write costs 2× base against 1.25×, and it pays only for gaps of 5–60 minutes. Beyond an hour, neither TTL helps.

- **A. 5m everywhere.** This is the cheapest option when gaps are short. Every gap of 5–60 minutes re-writes the roughly 30K-token prefix at 1.25×.
- **B. 1h everywhere.** This doubles the write on the history tail too, which changes every turn and is rarely re-read after a long gap.
- **C. Split by stability: 1h on the tools and system markers, 5m on the history marker and the automatic tail.** The expensive prefix, which is stable for the whole conversation, survives a 5–60 minute gap. The tail, which changes every turn, stays on the cheap TTL. Anthropic requires longer-TTL entries to come before shorter ones, and tools → system → history satisfies that by construction.

| Gap pattern | A (5m) | B (1h) | C (split) |
|---|---|---|---|
| Seconds | cheapest | 2× writes for nothing | the prefix write costs 0.75× more, once per conversation |
| 5–60 min | the prefix is re-written at 1.25× every gap | hit | the prefix hits; only the tail is re-written |
| Hours | miss | miss | miss |

**Lean: C.** With gaps we can't predict, insuring the large stable prefix costs at most 0.75× of about 30K tokens once per conversation, while the tail stays cheap. `ai.usage` should record writes by TTL so that this choice can be checked against real traffic (Open question 1).

### Decision 6 — Which roles

**Lean:**
- **agent:** yes.
- **chart_codegen:** yes, with a single 5m marker on the system prompt. Its 1.5K-token system prompt is above the Opus floor and identical for every tenant on the platform account, so chart requests from all orgs keep it warm.
- **spreadsheet_interpret:** no. It has no system prompt and sits below Haiku's 4,096-token floor.
- **The setup roles:** no. They're single-shot, and their prompts are small.

## Tradeoff comparison

| | D1: role setting | D2: 3 explicit + automatic | D3: split system | D4: keep order | D5: 1h prefix / 5m tail | D6: agent + codegen |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | No (noted) | Yes | Yes |
| Guard change | None | None | None | — | — | — |
| Pricing re-run needed | — | Yes | — | — | Yes | — |

## Recommendation

1. Add `cache?: { prefixTtl: "5m" | "1h"; conversationTtl?: "5m" | "1h" }` to `AiRoleSettings`. Set it on `agent` to `{ prefixTtl: "1h", conversationTtl: "5m" }`, and on `chart_codegen` to `{ prefixTtl: "5m" }`. A role with no `conversationTtl` gets no history marker and no automatic caching. `AiService` refuses a config where `conversationTtl` outlives `prefixTtl`, since longer TTLs must come first.
2. `AiService.stream` / `generateText`, when the role has `cache`:
   - mark the last tool and the first system message with `prefixTtl`;
   - when `conversationTtl` is set, turn on top-level automatic caching with it;
   - wrap `prepareStep` so each step's first system message stays marked.
3. Mark the last summarized history message as a further breakpoint, with `conversationTtl`. `AiService` finds it by a neutral boundary that `reconstructModelMessages` returns (an index), not by provider syntax in portal.
4. `narrationStepPrep` returns `[base, reminder]` system messages. The base is the turn's `buildSystemPrompt` output, unchanged.
5. Order the custom toolpacks deterministically in `findManyByIds`: add an `ORDER BY` on a stable key, so the tool prefix is byte-identical between turns.
6. Enforce the breakpoint limit: `AiService` places at most 3 explicit markers plus the automatic one, never puts an explicit marker on the final block, and checks both before sending. Two tests verify the count:
   - **A unit test** on the request the SDK actually builds (the mock model's `doStreamCalls[i]`), counting marked tools, system messages and message parts plus the top-level option. It covers step 0, a later step and a turn whose summarized region is empty, which means one fewer marker.
   - **A verified live check** in the smoke, against the real API: a 3-turn conversation is accepted (no 400). Step 1 and turn 2 report a nonzero `cacheReadTokens`, and the turn-2 read covers at least the tools and system size.
7. Keep `ai.usage` as it is (`cacheReadTokens` / `cacheWriteTokens` already logged). Document that `inputTokens` is the total, and add an `uncachedInputTokens` field so the cost driver is one field rather than a subtraction.
8. Re-run `docs/TIER_PRICING_MODEL.md` §7 from measured `ai.usage` lines (a 3-turn conversation, light and heavy), and update §3's per-turn numbers and its stale `portal.service.ts:697-704` citation.

## Open questions

1. **Can `ai.usage` split cache writes by TTL?** Anthropic reports `cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`, and Decision 5's split needs them to be checked against traffic. It's unconfirmed whether `@ai-sdk/anthropic` 3.0.117 surfaces them (in `providerMetadata` or the raw usage). Lean: log them when present. If the SDK drops them, log the total and note the gap, rather than parsing the raw response outside the SDK.
2. **Is it worth adding `uncachedInputTokens`, given that the provider total already exists?** Lean: yes. It's the field a cost dashboard (#1177) will sum, and having it avoids each consumer re-deriving it.

Settled with the user:
- **Turn gaps vary by customer, from seconds to hours**, which led to Decision 5's split TTL.
- **The breakpoint count is verified by a test**: the unit count plus the live check (Recommendation 6).
- **Tier caps are out of scope.** This ticket re-runs §7 and records the margins.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A, because caching is stateless on our side. Concurrent turns are separate requests, and the provider keys its cache on the exact prefix.
- **Accuracy & auditability:** Lean: `ai.usage` carries read, write and uncached tokens per turn, which is what pricing (#1177) bills against. No new store is needed.
- **Failure modes:** Lean: fail open on cost, fail closed on shape. A cache miss, an unsupported provider or a prefix below the minimum costs money, never correctness. An over-limit or misplaced marker is the one case that turns into a failure: the API answers 400, which fails the turn. So `AiService` checks the count and placement before sending, and the tests pin it.
- **Scale & unbounded growth:** N/A. There are at most 4 breakpoints per request, and the history window is already bounded. A turn of up to 10 steps stays inside Anthropic's 20-block lookback, because tool runs collapse to one position each, and the explicit anchors don't depend on the lookback anyway.
- **Multi-tenancy:** Lean: no cross-tenant exposure. A cache hit needs a byte-identical prefix, and a tenant's prefix carries that tenant's caller, entities and tools. The shared `chart_codegen` system prompt is platform text with nothing tenant-specific in it. A timing side channel would require an attacker to reproduce another tenant's exact prompt, which they can't see.
- **Contract stability:** Lean: the role's `cache` setting is provider-neutral. A #1176 adapter maps it to its own caching (or ignores it) behind `AiService`, and no call site changes.
- **Data lifecycle:** N/A. The provider holds cache entries for the TTL only. We store nothing new.

## What this doesn't decide

- Reordering the system prompt for cross-user cache sharing (D4). It's deferred until `ai.usage` shows whether the hit rate needs it.
- Changing the tier turn caps. You want to raise them in general, which is a pricing decision and belongs in its own ticket. The measured §7 re-run from this one is its input.
- Caching for `spreadsheet_interpret`. It would first need its instructions split into a `system` prompt, and they're below Haiku's cache floor anyway.
- Making the history window stable, for example by summarizing at storage time. That's a larger change to replay semantics.

## Next step

`docs/AGENT_PROMPT_CACHING.spec.md` pins:
- the `cache` role setting;
- the four breakpoint placements, the TTL split and the count invariant;
- the `prepareStep` split;
- the `ORDER BY`;
- the `ai.usage` field.

`docs/AGENT_PROMPT_CACHING.plan.md` slices it roughly as:
1. the config and the `AiService` marking, with mock-model assertions;
2. the portal system split and the history boundary;
3. the deterministic toolpack order;
4. the `ai.usage` fields and the pricing re-run from a measured local walk, which doubles as the live breakpoint check.
