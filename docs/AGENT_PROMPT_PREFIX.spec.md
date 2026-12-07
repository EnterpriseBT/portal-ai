# Agent prompt prefix — Spec

**Issue:** [EnterpriseBT/portal-ai#1232](https://github.com/EnterpriseBT/portal-ai/issues/1232) · Feature · epic #1175 · **Discovery:** `docs/AGENT_PROMPT_PREFIX.discovery.md`

This spec pins four things:
- the two-part system prompt and how a portal turn sends it;
- the size targets for the built-in tool definitions and the system prompt;
- the CI size guard;
- the `measure:agent-prefix` dev script.

No tool changes what it does, no schema or data changes, and custom toolpacks are left as the org wrote them.

## Key decisions (flag for review)

1. **The split (D1).** The system prompt becomes two system messages:
   - **stable** (cache-marked 1h): holds no station, org or user data, and depends only on the effective built-in pack set and on whether geocoding is configured for the deployment;
   - **variable** (unmarked): holds everything else.
   `AiService` already marks only `system[0]`, so it doesn't change.
2. **The station name moves to the variable part** (discovery open question 1). The stable part opens with a role line that names no station.
3. **The org timezone, plan exclusions, Station Scope and Organization-Provided Tools are variable** (open question 2, and the multi-tenancy rule). The Organization-Provided Tools section names packs the org created.
4. **Custom tools stay after the built-ins**, so the tool cache marker still lands on the last tool (open question 3). A station with custom packs keeps its own tool-cache entry.
5. **Tool trims (D2)** shrink each tool's `description` and its fields' `.describe()` text, largest first. A tool's call shape and behaviour don't change. Text stays when:
   - it states a constraint the model can't infer from the schema (format, limit, when not to call);
   - a test asserts it;
   - a past walk fixed something with it.
6. **One home per rule (D3).** How to call a tool lives in that tool's description. The prompt keeps routing (which pack or tool for which request) and policy.
7. **Targets**, measured by `count_tokens` on `claude-sonnet-4-6` with all 13 built-in packs:
   - tool block from 28,697 to **≤ 25,450** tokens. Amended after the smoke walk from ≤ 25,300 to the measured 25,432: the walk found the agent inventing column names, and the fix tells each column input which tool-given name it takes (`normalizedKey` or `wideColumnName` from `station_context`) and that a geocode target must be a geometry column. Those 132 tokens are what stops a guessed name, so they stay. Before that it was the result slice 7 measured (25,237), amended in slice 7 from ≤ 24,000: the view, rbac and tag tools gave 626 tokens, not the projected ~1,500, because much of their size is schema structure (a curated view's row filter, the tag tools' object types) that D2 leaves alone. It was first amended in slice 5 from ≤ 21,000: after slices 4–5 the block was 26,408, and the tools left to trim held 13,417 tokens of which only 54% is wording. 21,000 would need about 75% of that wording cut, including the rbac and view tools' permission and scope text, or schema changes outside D2;
   - system prompt (stable plus variable, Playground fixture) from 8,581 to **≤ 7,300** tokens. Amended in slice 3 from ≤ 6,500: deduplication reached 7,187 (8,876 on the fixture before it), and what remains is the SQL guidance shared by three tools and rules fixed by past walks, which aren't repeated anywhere.
8. **Budgets (D5, open question 4)** are in characters, so the guard runs offline in CI:
   - each built-in tool's budget is its size after trimming plus 10%, rounded up to the next 50;
   - the system prompt gets one budget for the stable part and one for the variable part, set the same way.
   A deliberate increase raises the budget in the same PR and says why in the commit.
9. **No deferred tool loading (D4).** It's recorded as a follow-up after #1176, with this ticket's measurements.
10. **The measurement script needs no subprocessor or egress entry** (open question 5). It's developer tooling that calls the Anthropic API with the developer's own key, and it never ships in an install. Its header says so.

## Scope

### In scope
1. `buildSystemPrompt` returns `{ stable, variable }`. `PortalService.streamResponse` sends them as two system messages.
2. Prompt dedupe: remove pack-section and SQL-guidance text that repeats a tool description.
3. Trim every built-in tool's description and schema text toward the targets, with the matching `builtin-toolpacks.ts` mirror updated in the same commit.
4. A CI size guard covering the tool definitions and both prompt parts.
5. `npm run measure:agent-prefix`, which reports the tokens in each part.
6. Before and after numbers in `docs/TIER_PRICING_MODEL.md` (§3 and §5), and a note on the guard in `apps/api/CLAUDE.md`.
7. A release note with `kind: none`.

### Out of scope
- Deferred tool loading and tool search (D4).
- Removing, merging or renaming tools, or changing their inputs or behaviour.
- Custom toolpack text and size limits.
- #1226's cache TTLs and marker plan.
- Turn caps (#1177) and prices (#1227).

## Surface

### `apps/api/src/prompts/system.prompt.ts`

```ts
export interface SystemPromptParts {
  /** No station, org or user data. Byte-identical for every caller of a
   *  station with the same effective built-in packs (and deployment
   *  geocoding setting). Cache-marked 1h by AiService as system[0]. */
  stable: string;
  /** Station, caller and org context. Same on every step of a turn. */
  variable: string;
}

export function buildSystemPrompt(rawContext: StationContext): SystemPromptParts;
```

`StationContext` is unchanged. `promptSafeContext` still runs once at the top.

**The stable part reads only** `effectiveToolPacks`, through `effectiveSections` and `sqlAuthoringAvailable`, and `geocodingAvailable`, through the GIS `render` and its `geocodingGuidance`. `geocodingAvailable` is a deployment-wide env condition, so it varies by install, never by org. The stable part holds, in this order:
1. The role line, with no station name: `You are an analytics assistant for a station in Portals AI.`
2. "Your role: route to a tool", the routing guidance.
3. "SQL Guidance" and "Schema Introspection (live)", when SQL authoring is available. Their pointer to the entity list stops saying "above". It refers to the "`## Available Data` section of the station context" instead.
4. Each effective pack's `render`, in registry order.
5. "Response Style".

**The variable part holds, in this order:**
1. `## This Station`: `This is the "<stationName>" station.` A name that cleans to nothing gives `This is an unnamed station.`
2. "Who You're Talking To", when `caller` is set.
3. "Current time", which holds the timezone.
4. "Available Data": the attachment gaps, the entities, and "Cross-Entity Relationships".
5. "Connector Instances" and "Read-only connectors".
6. "Organization-Provided Tools".
7. "Not Included In This Plan".
8. `## Geocoding On This Station`, when the session has gis and geocoding is configured: how to use `bulk_geocode_records` on a station that allows writes, or that a whole column can't be geocoded on a read-only one.
9. "Station Scope".

**Amendment (slice 2).** The GIS section's geocoding paragraph read `stationWritable`, which is per station: it named `bulk_geocode_records` only where the write gate keeps it. The shareability tests caught it. The stable GIS text now names only `geocode` and points at `## Geocoding On This Station`, which carries the per-station half. #615's rule still holds: the prompt names no tool the session lacks.

Every section keeps its current text, apart from the moves, the role line and the deduplication below.

**Deduplication (D3).** The plan names each cut. A cut is allowed only where the removed sentence states how to call a tool and the same constraint is (or is moved) into that tool's `description` or a field's `.describe()`. A `PackPromptSection.markers` entry may change only with its pack-marker guard test (`system.prompt.test.ts:1671`) updated in the same commit, and every pack still declares its capability phrase.

### `apps/api/src/services/portal.service.ts`

In `streamResponse` (`:1247`):

```ts
const { stable, variable } = buildSystemPrompt(stationContext);
// …
AiService.stream({
  role: "agent",
  organizationId,
  system: [
    { role: "system", content: stable },
    { role: "system", content: variable },
  ],
  // messages, tools, stopWhen, prepareStep, settledMessages unchanged
});
```

`AiService` is not changed. `markSystem` (`ai.service.ts:314`) already marks only index 0, so the stable part carries the 1h marker. The variable part is covered by the 5m history and tail markers, which come after it in the rendered prefix. The marker count stays 4. `narrationStepPrep` returns no `system`, so the system prompt is the same on every step.

### Tool definitions: `apps/api/src/tools/*.tool.ts` and the core mirror

- **What changes:** only the `description` strings and the `.describe()` text in each tool's Zod `InputSchema`. That includes the shared field descriptions in `compute-input.util.ts` and `record-source.ts`.
- **What stays the same:** every field's name, type, optionality, enum values and defaults, and every `execute` path.
- **Mirror:** each changed description moves with its mirror entry in `packages/core/src/registries/builtin-toolpacks.ts`. `builtin-toolpack-schema-parity.test.ts` keeps holding keys and `required`, and stays green unchanged.
- **Order of work, largest first:**
  1. `transform_entity_records`;
  2. `visualize_map`;
  3. `forecast`;
  4. `portfolio_metrics`;
  5. `station_context`;
  6. `sql_query`;
  7. then entity_management, financial, view_management, rbac_management, tag_management, regression, statistics, member_management, gis, and the single-tool packs.

### Size guard: `apps/api/src/__tests__/services/tools.service.test.ts`

A new `describe("agent prompt prefix budget (#1232)")` uses `setupStationMocks` (`:285`) with every built-in pack, write capability, a `portalId`, a visible entity group and `GEOCODING_API_KEY` set. That's the widest built-in surface, the same setup as the registry-consistency block at `:1903`.

The size of one tool:

```ts
// "size" of one tool, in characters, as the provider receives it
const toolChars = (t: Tool) =>
  (t.description ?? "").length +
  JSON.stringify(asSchema(t.inputSchema).jsonSchema).length; // asSchema from "ai"
```

The budgets live in `apps/api/src/__tests__/services/agent-prefix.budgets.ts`, which is test data, not a test:

```ts
export const TOOL_CHAR_BUDGETS: Record<string, number>;   // every built-in tool, incl. current_time / station_context
export const PROMPT_CHAR_BUDGETS: { stable: number; variable: number };
```

The prompt budgets are checked against `buildSystemPrompt(PLAYGROUND_FIXTURE)`:
- all 13 packs;
- a caller with two roles;
- 4 entities;
- 1 entity group;
- 2 connector instances;
- `geocodingAvailable: true`;
- no plan exclusions.
The fixture is defined in the same budgets file.

**Dump hook.** When `AGENT_PREFIX_DUMP` is set to a path, the same block writes `{ tools: [{ name, description, input_schema }], system: { stable, variable } }` for the fixture to that path. That's the only output the measurement script reads. Unset, nothing is written.

### `npm run measure:agent-prefix` (apps/api)

```json
"measure:agent-prefix": "AGENT_PREFIX_DUMP=.agent-prefix.json npm run test:unit -- --testPathPattern 'services/tools.service.test' -t 'agent prompt prefix budget' && dotenv -e .env -- tsx src/scripts/measure-agent-prefix.ts .agent-prefix.json"
```

- **Script:** new, `apps/api/src/scripts/measure-agent-prefix.ts`.
- **Input:** it reads the dump.
- **Calls:** it calls `POST https://api.anthropic.com/v1/messages/count_tokens` with `ANTHROPIC_API_KEY`, `anthropic-version: 2023-06-01` and model `claude-sonnet-4-6`, using `fetch`. It is never imported by the app.
- **Output:** it prints a table:
  - the whole tool block;
  - each tool, counted as its own single-tool request minus a request with one minimal tool, so Anthropic's fixed tool-use overhead isn't counted in every tool;
  - the stable part;
  - the variable part;
  - the total.
  - With `--json`, it prints the same figures as JSON.
- **Exit codes:** `2` with no key, `1` on an API error.
- **Header:** says it's dev tooling that calls the Anthropic API with the developer's own key, never runs in CI or an install, and so has no subprocessor or egress entry.
- **gitignore:** `.agent-prefix.json` is added to `apps/api/.gitignore`.

### Docs

- **`docs/TIER_PRICING_MODEL.md` §3:** the prefix by part, before and after. The cold-turn cost becomes the stable part's 1h write plus the variable part, since the tool block is shared.
- **`docs/TIER_PRICING_MODEL.md` §5:** the #1226 re-run note's `$0.24` cold figure is replaced with the new one, and the margins are re-run.
- **`apps/api/CLAUDE.md`:** one paragraph:
  - the guard exists;
  - the budgets file;
  - raising a budget needs a reason;
  - `measure:agent-prefix`;
  - the stable part takes no station, org or user data.
- **Release note:** `release-notes/unreleased/1232-agent-prompt-prefix.md`, with `kind: none`.

## Migration / Seed

None. There's no schema or data change.

## TDD test plan

Tests run from `apps/api` with `npm run test:unit -- --testPathPattern <file>`, and from `packages/core` with `npm run test:unit`. Never run jest directly.

### `apps/api/src/__tests__/prompts/system.prompt.test.ts`

**Migration of the existing cases.** The 184 existing cases move to a local `render(ctx) = parts.stable + "\n\n" + parts.variable`. It's a scripted rename of `buildSystemPrompt(` to `render(`, with the test names diffed before and after. Cases about a section's position are re-asserted against the part the section now lives in.

**New cases:**
1. Returns `{ stable, variable }`, both non-empty.
2. Stable is identical for two callers (different name, email, userId and roles) on the same context.
3. Stable is identical for two stations with the same packs: different name, entities, groups, attachments, connector instances and `stationWritable`.
4. Stable is identical across org timezones.
5. Stable is identical with and without custom packs, excluded custom packs, `unentitledToolPacks` and `otherPlanToolPacks`.
6. Stable differs between two different effective pack sets.
7. Stable contains none of the sentinel strings: the station name, userId, email, timezone, an entity key, a custom pack name, a connector instance name.
8. Variable carries the station name, the caller section, the timezone, the entity list, Station Scope and plan exclusions.
9. Stable opens with the station-free role line. Variable opens with `## This Station`, and a name that cleans to nothing renders `This is an unnamed station.`
10. The SQL guidance no longer says "listing above" and points at the station context.
11. The pack-marker guard (`:1671`) still holds over `render`, for each slug in and out.
12. Each deduped rule (one case per cut, about 6) is asserted in its tool's description test and absent from the prompt.

### `apps/api/src/__tests__/services/portal.service.test.ts`

13. `AiService.stream` receives `system` as exactly two system messages, `[stable, variable]`, matching `buildSystemPrompt(stationContext)`.
14. Two turns by different users on the same station send an identical `system[0]`.

### `apps/api/src/__tests__/services/ai.service.test.ts`

15. A two-message system marks only `system[0]` with the role's prefix TTL, and `system[1]` carries no `cacheControl`. Add this case if no existing case already covers it.

### `apps/api/src/__tests__/services/tools.service.test.ts`: size guard

16. Every tool in the widest built-in surface has a `TOOL_CHAR_BUDGETS` entry.
17. `TOOL_CHAR_BUDGETS` names no tool that isn't registered (no stale entries).
18. Each tool's `toolChars` is within its budget. The failure message names the tool, its size and its budget.
19. The fixture's `stable` and `variable` are each within `PROMPT_CHAR_BUDGETS`.
20. With `AGENT_PREFIX_DUMP` unset, no file is written.

### Tool tests (`apps/api/src/__tests__/tools/*.tool.test.ts`)

21. Every existing description or schema assertion stays green, or is updated in the trim commit with the reason.
22. A constraint asserted today, such as a limit or a "never call when…" rule, is not removed.

### `packages/core`

23. `builtin-toolpack-schema-parity.test.ts` and the registry tests stay green with no new cases.

**Totals:** about 30 new cases (11 + ~6 dedupe in the prompt tests, 2 portal, 1 ai, 5 guard, plus tool-test updates), and 184 migrated prompt cases. No migration or seed test.

## Acceptance criteria

- [ ] `npm run measure:agent-prefix` reports, with all 13 built-in packs on `claude-sonnet-4-6`:
  - a tool block of **≤ 25,450** tokens (amended from ≤ 25,300; see Key decision 7);
  - a stable plus variable system prompt of **≤ 7,300** tokens.
- [ ] Two different users on one station:
  - the second user's first turn reads the stable system block from cache. `ai.usage` shows `cacheReadTokens` ≥ the tool block plus the stable block, and a 1h write only for what follows;
  - two stations with the same packs share it the same way.
- [ ] The stable block contains no station name, org data or user data.
- [ ] Every built-in tool is still offered and callable with the same inputs. The agent still picks the right tool for the smoke doc's routing prompts, one per pack.
- [ ] CI fails when any built-in tool or either prompt part grows past its budget, and the failure names the part.
- [ ] `TIER_PRICING_MODEL.md` records the before and after prefix and the cold-turn cost. §5's margins are re-run.
- [ ] The CI suites, `lint`, `type-check` and `lint:release-notes` are green.

## Risks & rollback

| Risk | Detection | Mitigation |
|---|---|---|
| A trim removes a constraint the agent relied on, and it misuses a tool | Smoke routing prompts; existing tool tests; walks after deploy | The keep rule (Key decision 5); trims reviewed tool by tool; one commit per pack, so a revert is narrow. It fails safe on data: every gate is server-side (permission, write gate, cost gate), so a misuse is refused, not executed. |
| Moving the station and caller after the routing guidance changes how the agent weighs them | Smoke: the "me" prompts from #1100, and a station-scope prompt from #848 | Section text unchanged; covered by the existing caller and scope tests |
| Something per-org leaks into the stable part, giving a per-org cache entry, or org data in a shared entry | Cases 2–7 and 14 | The stable builder reads only the pack set and geocoding. A cache hit reuses only bytes the request itself sent (#1226 security review), so the cost is a miss, not a disclosure. |
| A #1176 provider takes one system string | #1176's adapter tests | The adapter joins the parts. It loses only the cache split; behaviour is the same. |
| Budgets get raised casually | PR review | Each raise is in the same PR, with a reason in the commit; `apps/api/CLAUDE.md` says so |

It fails open on cost: a split that misses the cache costs a cold write, as today.

**Rollback:** `git revert` the slice commits. No data or config is involved.

## Files touched

- **Edit:** `apps/api/src/prompts/system.prompt.ts`; `apps/api/src/services/portal.service.ts`.
- **Edit (trims):** `apps/api/src/tools/*.tool.ts`, about 80 tools across 13 packs plus the system tools; `apps/api/src/tools/compute-input.util.ts`; `apps/api/src/tools/record-source.ts`; `packages/core/src/registries/builtin-toolpacks.ts`.
- **New:** `apps/api/src/__tests__/services/agent-prefix.budgets.ts`; `apps/api/src/scripts/measure-agent-prefix.ts`; `release-notes/unreleased/1232-agent-prompt-prefix.md`.
- **Edit (tests):** `system.prompt.test.ts`; `portal.service.test.ts`; `ai.service.test.ts` (if case 15 is new); `tools.service.test.ts`; affected `__tests__/tools/*.tool.test.ts`.
- **Edit (config and docs):** `apps/api/package.json` (script); `apps/api/.gitignore`; `docs/TIER_PRICING_MODEL.md`; `apps/api/CLAUDE.md`.

There's no new dependency and no env var.

## Next step

`docs/AGENT_PROMPT_PREFIX.plan.md` slices this into about 8 commits on `feat/1232-agent-prompt-prefix`:
1. The size guard, budgets at today's sizes, the dump hook, the measurement script, and the release note.
2. The system prompt split, the portal wiring, and the shareability tests.
3. Prompt dedupe (D3), tightening the prompt budgets.
4. Trims to the six largest tools.
5. Trims to entity_management and financial.
6. Trims to view, rbac and tag management.
7. Trims to the remaining packs.
8. Re-measure, plus the `TIER_PRICING_MODEL.md` and `apps/api/CLAUDE.md` updates.

Each trim slice tightens its tools' budgets and moves their mirrors.
