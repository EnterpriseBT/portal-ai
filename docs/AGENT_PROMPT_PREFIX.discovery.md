# Agent prompt prefix — Discovery

**Issue:** [EnterpriseBT/portal-ai#1232](https://github.com/EnterpriseBT/portal-ai/issues/1232) · Feature · epic #1175 · branch `feat/1232-agent-prompt-prefix`, off `epic/ai-model-control`

**Why this exists.** Every portal agent turn sends a prompt prefix: the tool definitions, then the system prompt.
- On the e2e Playground station, with all 13 built-in packs, the #1226 walk measured it at **37,403 tokens**.
- #1226 caches it, so a warm turn costs $0.012–0.04. A cold turn still writes the prefix to the 1-hour cache at 2× input, about **$0.22**, and on Sonnet each 10K tokens removed saves about $0.06 per cold turn.
- #1177 sizes turn caps on the resulting cost, and #1227 sets prices once the epic lands.

So the prefix should be as small as it can be without the agent picking or calling tools worse, and as **shareable** as possible, so that fewer turns are cold at all.

This is the ticket that measures the prefix by part, cuts the built-in parts, and makes the cached system block the same for every user of a station.

**Scope decisions (on the issue, 2026-12-07):**
- **Custom toolpacks:** measured but not changed.
- **Approach:** trimming text and structural changes are both allowed, chosen here from the measurement. Every tool stays callable and keeps its behaviour.

## The current shape

### Where the 37K tokens go (measured 2026-12-07)

These are exact `count_tokens` figures for Sonnet 4.6 (`claude-sonnet-4-6`), with the definitions built from the tool classes and `buildSystemPrompt`. Tools plus system prompt come to 28,697 + 8,581 = **37,278**, which matches the walk's 37,403 (the remainder is the conditional tools and the real station's entity list).

| Part | Tokens | Share |
|---|---|---|
| Tool definitions, all built-in packs (80 tools) | **28,697** | 77% |
| — of which descriptions (schemas emptied) | ~9,750 | |
| — of which input schemas | ~18,950 | |
| System prompt, all packs | **8,581** | 23% |
| — with no packs (base sections only) | 2,008 | |
| — data_query only | 3,633 | |

Tools by pack (each pack counted alone, so each figure includes Anthropic's fixed tool-use overhead):

| Pack | Tools | Tokens | Largest tools |
|---|---|---|---|
| entity_management | 10 | 6,353 | `transform_entity_records` 3,532 |
| financial | 11 | 4,480 | `portfolio_metrics` 1,197 |
| rbac_management | 19 | 4,307 | |
| view_management | 10 | 4,131 | `curated_view_create` / `_update` |
| gis | 4 | 2,722 | `visualize_map` 2,062 |
| tag_management | 7 | 2,503 | |
| regression | 3 | 2,286 | `forecast` 1,300 |
| data_query | 3 | 1,744 | `sql_query` 1,040 |
| statistics | 2 | 1,650 | |
| member_management | 6 | 1,384 | |
| system (`current_time`, `station_context`) | 2 | 1,293 | `station_context` 1,159 |
| help / visualize / web_search | 1 each | 895 / 824 / 586 | |

The system prompt's per-pack sections, by character count (`PACK_PROMPT_SECTIONS`, `apps/api/src/prompts/system.prompt.ts:303-958`):

| Pack | Characters |
|---|---|
| data_query | +5.6K (SQL guidance, `:1371-1498`) |
| visualize | +4.9K (SQL guidance, `:1371-1498`) |
| entity_management | +4.0K |
| view_management | +3.8K |
| rbac_management | +2.7K |
| gis | +2.3K |
| member_management | +2.2K |
| tag_management | +2.1K |
| help | +1.5K |
| statistics, regression, financial | ≈ 0 |

### How the prefix is assembled

| Piece | Location | Note |
|---|---|---|
| Per-turn tool set | `ToolService.buildAnalyticsTools`, `apps/api/src/services/tools.service.ts:517` | Station packs ∩ tier entitlements (`:563-571`) plus `ALWAYS_ENTITLED_PACKS` (`packages/core/src/registries/tool-capabilities.ts:68`). **Already per station**: the Sales station (data_query only) wrote a 6,125-token prefix. |
| Tool order | `tools.service.ts:627-1082` | System tools, then built-ins in a fixed order, custom webhook tools last. Conditional tools: `resolve_identity` (`:667`), geocoding (`:727`), the portal-only bulk tools, and the write gate's removals (`:1084`). |
| Wrappers | cost `:1110`, lock `:1150`, permission `:1162`, input-character `:1173`, handle `:1183`, model-output cap `:1191` | They wrap `execute` only, so the model sees nothing from them. The only description change is the custom-tool cost advisory (`:1047-1052`). |
| Tool definitions | `apps/api/src/tools/*.tool.ts` | Each has a `description` and a Zod `InputSchema` with per-field `.describe()`. The AI SDK (`ai@6.0.280`) converts the Zod v4 schema. No definition depends on station data. |
| Core mirror | `packages/core/src/registries/builtin-toolpacks.ts:170` on | Hand-written descriptions plus `parameterSchema`. `builtin-toolpack-schema-parity.test.ts` compares **keys and `required` only**, not descriptions (its header says so). |
| System prompt | `buildSystemPrompt`, `system.prompt.ts:1106-1823` | Section order: the role line (station name), **"Who You're Talking To"** (`callerSection` `:1066`: name, email, userId, roles), routing guidance, current time (timezone only), available data (entity keys and labels), SQL guidance, pack sections, organization-provided tools, plan exclusions, station scope, response style. |
| Cache markers | `AiService` `cacheMarkers` / `applyCachePlan`, `apps/api/src/services/ai.service.ts:269-337` | The last tool (1h) and `system[0]` (1h), then history and tail (5m). Tools render first, so **the tool block is cached on its own and shared by every station with the same tool list**, across orgs on one API key. |
| Custom tools | `WebhookTool`, `apps/api/src/tools/webhook.tool.ts:139` | Built per turn from `organization_toolpacks.tools`. `jsonSchemaToZod` (`:405`) already drops field descriptions and enums. |
| Tests | `apps/api/src/__tests__/services/tools.service.test.ts` (registration, wrapping, registry consistency `:1903`); `apps/api/src/__tests__/prompts/system.prompt.test.ts` (184 `toContain` cases, pack-marker guard `:1671`) | There is no size test, no snapshot and no tool-selection eval. |
| Measurement | none | Nothing in the repo calls `count_tokens`. `ai.usage` reports `cacheWrite1hTokens` per turn. |

### What a "cold turn" actually is

The tool block and the system block are separate cache entries.
- **The 28.7K tool block** is shared by every portal, user, station and org that sends the same tool list. In production it will usually be warm.
- **The 8.6K system block** begins with the caller's identity and the station name, so it is cached per **(station, user)**. Every new user on a station, and every user after an idle hour, writes it again.

So the cold cost an org actually pays is closer to the system block than to the whole 37K. That makes the system block's shareability worth as much as its size.

## The design space

### Decision 1 — Make the system block shareable

- **A. Leave it as is.** It's cached per (station, user).
- **B. Split it in two.** A stable system message carries everything that doesn't name the station or the user: role guidance, SQL guidance, pack sections, response style. It is marked 1h, as `system[0]` is now. A second, unmarked system message carries the station name, the caller, the entity list, attachment gaps, plan exclusions and station scope.
- **C. Move the variable parts into the conversation**, as a per-turn context message after the history.

| | A | B | C |
|---|---|---|---|
| Shared across users/stations | No | Stable block: yes, for the same pack set | Yes |
| Change size | None | Reorder `buildSystemPrompt` into two outputs | Large: history and replay change shape |
| Risk | — | Low. The variable block is per turn and the same on every step (#1226's lesson was about per-step change) | The model may weigh context-in-message differently; it also adds bytes after the history marker every turn |

**Lean: B.** It's the biggest effective cut for multi-user orgs. The stable block's 1h write is paid once per pack set instead of once per user per station, and the AI SDK already accepts a system message array.

### Decision 2 — Cut the tool definitions

- **A. Trim wording** in descriptions and field `.describe()` text, concentrating on the largest tools: `transform_entity_records` 3.5K, `visualize_map` 2.1K, `forecast` 1.3K, `portfolio_metrics` 1.2K, `station_context` 1.2K, `sql_query` 1.0K, and the entity_management and financial packs.
- **B. Slim the schemas structurally:**
  - drop a field `.describe()` that restates the tool description;
  - collapse long enums described twice;
  - move shared field descriptions used across the financial, regression and statistics compute tools (`compute-input.util.ts`, `record-source.ts`) into one tighter wording.
- **C. Both, with a size budget per tool** that CI enforces.

| | A | B | C |
|---|---|---|---|
| Expected cut | ~10–15% of tools | ~15–20% (schemas are 2/3 of tool tokens) | ~25–30% |
| Behaviour risk | Wording the agent relied on goes | Field hints the agent relied on go | Both, bounded by review of each tool |
| Stays cut | No | No | Yes |

**Lean: C.**
- **Target:** the all-packs tool block from 28.7K to **≤ 21K tokens**.
- **Mirror:** each changed description moves with its core mirror in the same commit.
- **Rule for what stays:** constraints the model can't infer from the schema (formats, limits, when *not* to call), and anything a test or a past walk pinned.

### Decision 3 — Stop saying things twice in the prompt and the tools

The SQL guidance and the larger pack sections restate parts of their tools' descriptions.
- **A. Leave both.**
- **B. One home per rule:**
  - how to call a tool lives in that tool's description;
  - the prompt keeps cross-tool routing and policy (when to use which pack, what never to do).
- **C. Move everything into the prompt** and leave the descriptions minimal.

**Lean: B.** It follows the agent/tool contract in `CLAUDE.md`, where the description is the tool's contract and the prompt routes. Target: the all-packs system prompt from 8.6K to **≤ 6.5K tokens**.

### Decision 4 — Deferred tool loading (provider tool search)

`@ai-sdk/anthropic@3.0.117` supports per-tool `deferLoading` and the `toolSearchRegex` / `toolSearchBm25` tools (beta `advanced-tool-use-2025-11-20`). Deferred tools leave the prefix until the model searches for them.
- **A. Adopt now** for rarely used packs (financial, regression, rbac).
- **B. Not in this ticket.** Record the measurement and leave it as a follow-up.

| | A | B |
|---|---|---|
| Prefix cut | Up to ~50% | — |
| Cost | Beta header; an extra search step in turns that need a deferred tool | — |
| Providers (#1176) | Anthropic only. Bedrock, Vertex, Azure OpenAI and OpenAI need a fallback path | No coupling |
| Testability | Whether the model finds the tool can't be pinned deterministically (house rule: no live-model evals) | — |

**Lean: B.** It couples a cost win to one provider just as #1176 adds four more, and its failure mode is the agent not finding a tool, which the test approach can't catch. Revisit after #1176 if Decisions 1–3 fall short.

### Decision 5 — Measure once, guard forever

- **A. Measure by hand** for this ticket and record the numbers in `TIER_PRICING_MODEL.md`.
- **B. Add a dev script plus a CI size guard:**
  - the script (`npm run measure:agent-prefix` in apps/api) builds every built-in tool definition and the system prompt for a pack set, and reports `count_tokens` figures by part. It uses the developer's key; it is not run in CI;
  - the guard test fails when a tool's description plus JSON schema, or the all-packs system prompt, grows past its character budget.

**Lean: B.** Without a guard the prefix grows back one tool at a time. Budgets in characters keep CI offline and deterministic.

## Tradeoff comparison

| | D1 split system | D2 trim + budget | D3 one home per rule | D4 no tool search | D5 script + guard |
|---|---|---|---|---|---|
| Tokens cut (all packs) | 0, but shareable | ~7.5K | ~2K | — | — |
| Cold cost an org pays | Large drop | Drop | Drop | — | — |
| Touches the core mirror | No | Yes | Yes | No | No |
| Behaviour risk | Low | Medium (review per tool) | Medium | None | None |
| Spread to spec | Yes | Yes | Yes | Note only | Yes |

## Recommendation

1. **Split the system prompt.** `buildSystemPrompt` returns a stable part (role guidance, SQL guidance, pack sections, organization-tool rules, response style) and a variable part (station name, caller, current-time timezone, entities, attachments, plan exclusions, station scope). They are sent as two system messages, and only the first is cache-marked. The stable part depends only on the effective pack set and the plan's excluded and other-plan packs.
2. **Shrink the tool definitions**, largest first, to an all-packs tool block of ≤ 21K tokens. Each change keeps the constraints the model can't infer from the schema, and moves with its `builtin-toolpacks.ts` mirror.
3. **One home per rule.** Remove pack-section and SQL-guidance text that restates a tool's description; the prompt keeps routing and policy. The all-packs system prompt goes to ≤ 6.5K tokens.
4. **No deferred tool loading in this ticket.** Record the option and its measured upside in the spec as a post-#1176 follow-up.
5. **Add `npm run measure:agent-prefix`** (dev-only, uses `count_tokens`) and a CI guard test with per-tool and system-prompt character budgets.
6. **Record before and after** in `docs/TIER_PRICING_MODEL.md` §3: the prefix by part, the cold-turn cost, and the stable block's shareability. Re-run §5's margins.
7. **Keep #1226's byte-stability:** no per-turn or per-step content in the stable block or the tools, and a test that asserts the stable block is identical for two different callers on the same pack set.

## Open questions

1. **Should the station name stay in the stable block's opening role line?** It's the only reason two stations with the same packs couldn't share a block. Lean: move it to the variable part, and open the stable block with a generic role line.
2. **Does "Current time" belong in the variable part?** It holds only the org timezone, which is per org, not per turn. Lean: variable part, since it's per org and would fragment the stable block across timezones.
3. **Should custom tools still sit after the built-ins**, putting the tool marker on a custom tool, so a station with custom packs gets its own tool-cache entry? Lean: yes, as now. Changing it would spend a marker (all 4 are used), and custom stations are fewer. Record the cost.
4. **How strict are the budgets?** Lean: each tool's budget is its trimmed size plus 10%. The all-packs system prompt gets a single budget. A deliberate increase updates the budget in the same PR, with a reason.
5. **Does the measurement script's `count_tokens` call need a subprocessor or egress entry?** Lean: no. It's dev tooling calling the same Anthropic API with the developer's key, and it never runs in an install. Say so in the script header.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A. No state, locks or jobs are added; the prefix is built per turn as today.
- **Accuracy & auditability:** `ai.usage` stays the record of what each turn wrote and read. Lean: the before/after numbers go in `TIER_PRICING_MODEL.md`, and the measurement script makes them reproducible.
- **Failure modes:** a trimmed description that loses a needed constraint shows up as the agent misusing a tool, which costs quality, not data, since every gate is server-side. Lean: trim per tool with review, and keep each constraint any test or past walk pinned. A cache miss after the split only costs money (fails open on cost, as #1226).
- **Scale & unbounded growth:** the guard is the point. Lean: CI budgets stop the prefix growing back as packs gain tools.
- **Multi-tenancy:** the stable block is shared across orgs on one API key. That's safe because a cache hit only reuses bytes the request itself sent (#1226's security review). Lean: the stable block must contain no org, station or user data, and a test asserts two callers and two stations with the same packs get identical stable blocks.
- **Contract stability:** #1176's adapters receive two system messages. Lean: provider-neutral; an adapter that takes one system string joins them, losing only the cache split.
- **Data lifecycle:** N/A. Nothing is stored.

## What this doesn't decide

- **Deferred tool loading or tool search.** It's provider-specific beta work that couples to #1176. Revisit after #1176 with these measurements.
- **Turn caps and prices:** #1177 and #1227.
- **Removing, merging or changing what any tool does:** out of scope per the issue.
- **Custom toolpack text:** left as the org wrote it, and no size limit is added.
- **#1226's cache TTLs and marker plan:** unchanged.

## Next step

`docs/AGENT_PROMPT_PREFIX.spec.md` pins:
- the two-part `buildSystemPrompt` output and how `PortalService.streamResponse` sends it;
- the measurement script's interface;
- the budget guard;
- the target numbers.

`docs/AGENT_PROMPT_PREFIX.plan.md` slices it roughly as:
1. the measurement script and the guard, with budgets at today's sizes;
2. the system prompt split, plus the shareability test;
3. one-home-per-rule prompt cuts;
4. tool trims pack by pack (entity_management, financial, gis, view and rbac, then the rest), each tightening its budget and moving its mirror;
5. a re-measure and the `TIER_PRICING_MODEL.md` update.
