# AGENT_PROMPT_PREFIX — Smoke Suite

Manual smoke test for [#1232](https://github.com/EnterpriseBT/portal-ai/issues/1232). The agent's system prompt is now two parts: a **stable** part with no station, org or user data, cached for 1h with the tool block and shared by every station with the same packs, and a **variable** part per station and caller. Every built-in tool's description is shorter, and a CI guard holds each tool and prompt part to a character budget. **Branch under test:** `feat/1232-agent-prompt-prefix` (no PR yet; it opens into `epic/ai-model-control`).

Run **§Preflight** once. §2 must run within an hour of its first turn, because it checks a 1h cache entry. Every other section is independent. The browser drives the prompts; the truth for caching is the API log, so those checks are tagged `— backend`.

**Reading the log.** Every `ai.usage` check reads this (turbo prefixes each line, so `sed` strips everything before the JSON). On an agent line the numbers are summed over the turn's steps:

```bash
grep '"ai.usage"' /tmp/api.log | sed 's/^[^{]*//' | jq -c '{time, role, steps, inputTokens, uncachedInputTokens, cacheReadTokens, cacheWrite5mTokens, cacheWrite1hTokens}'
```

---

## Preflight

### Environment

- [ ] `git checkout feat/1232-agent-prompt-prefix && git pull --ff-only`. No migration, no seed change.
- [ ] Rebuild core, which this branch changes (the toolpack mirrors): `npm run build --workspace @portalai/core`. The API dev server doesn't pick up a core change on its own.
- [ ] `apps/api/.env`:
  - `LOG_FORMAT=json`;
  - a real `ANTHROPIC_API_KEY`;
  - **no** `AI_PROMPT_CACHING` line (default on);
  - **no** `AI_MODEL_AGENT` override (the agent runs on `claude-sonnet-4-6`);
  - `TAVILY_API_KEY` set if §4's web search step should return results (without it the call still routes, and returns a typed failure).
- [ ] `npm run dev 2>&1 | tee /tmp/api.log` boots cleanly (API :3001, web :3000). The `AI model roles resolved` line shows `promptCaching: "on"`. — backend

### Fixtures

- [ ] The e2e fixture org exists (`npm run --workspace @portalai/e2e e2e:seed`) and sessions for **owner and admin** are fresh (`npm run --workspace @portalai/e2e e2e:auth:all`).
- [ ] The fixture org is on a tier with no daily agent-turn cap, since the walk takes about 22 turns: `npx portalai org set-tier <org-id> enterprise --env local --yes`. Note the previous tier to restore it afterwards. — backend
- [ ] Two stations, **"Smoke 1232 A"** and **"Smoke 1232 B"**, each with **all 13 built-in packs** and the **Sandbox** connector attached, and **no custom toolpack**. Create them as the owner with the New station dialog. The two must match exactly, or §2c measures a different prefix.

### Reset between runs

- [ ] Clear the log before each run: `: > /tmp/api.log` (`tee` keeps appending).
- [ ] A cache entry from an earlier run lives for an hour. For §2a to show the 1h **write**, start more than an hour after the last turn on these packs. If it's sooner, §2a shows a read instead, which isn't a failure, but record it.
- [ ] §4 creates an entity and a group, both named `smoke-1232…`; §4's last steps delete them. Restore the org's tier after the walk with `npx portalai org set-tier <org-id> <previous-tier> --env local --yes`. — backend

---

## §1 — The prefix is within its targets

- [ ] From `apps/api`, run `npm run measure:agent-prefix`. It prints the table without errors and names `claude-sonnet-4-6`. — backend
- [ ] **Tool block (80 tools) ≤ 25,450** tokens, with a "tool-use overhead" row under it. Record the number as **T**. — backend
- [ ] **System: stable + System: variable ≤ 7,300** tokens. Record stable as **S**. — backend
- [ ] The per-tool rows plus the overhead row add up to the tool block. — backend

## §2 — Two users and two stations share the stable cache

### §2a — The owner's first turn writes the shared prefix

- [ ] As the **owner**, open a new portal on **Smoke 1232 A** and send **"What time is it right now? Use the clock tool."** The agent calls `current_time` and answers.
- [ ] That turn's `role: "agent"` line has `cacheWrite1hTokens` close to **T + S** (the tool block and the stable part, within a few hundred tokens), and `cacheReadTokens > 0` from its second step. Record `cacheWrite1hTokens` as **P**. If the cache was already warm (see Reset), it shows `cacheReadTokens ≥ P` and `cacheWrite1hTokens` 0 instead: record that. — backend

### §2b — A second user on the same station reads it

- [ ] Within the hour, switch to the **admin**: `npm run --workspace @portalai/e2e e2e:use admin`, then restart the MCP session. Open a **new** portal on **Smoke 1232 A** and send the same prompt.
- [ ] The admin's turn has **`cacheReadTokens ≥ P`** on its first step and **`cacheWrite1hTokens` = 0**. Its only write is `cacheWrite5mTokens` for the variable part and the messages (roughly 1–2K). Before #1232 this turn rewrote the whole system prompt at the 1h price. — backend

### §2c — A second station with the same packs reads it

- [ ] Still as the admin and within the hour, open a new portal on **Smoke 1232 B** and send the same prompt.
- [ ] That turn also has **`cacheReadTokens ≥ P`** and **`cacheWrite1hTokens` = 0**. — backend
- [ ] Across §2 there's no `"ai.error"` line and no 400: `grep -c '"ai.error"\|"status":400' /tmp/api.log` → 0. — backend
- [ ] Switch back with `npm run --workspace @portalai/e2e e2e:use owner` and restart the MCP session.

## §3 — The stable part holds no station, org or user data

- [ ] The §1 run left `apps/api/.agent-prefix.json` (the Playground fixture's prompt). `jq -r '.system.stable' apps/api/.agent-prefix.json | grep -c -E 'Playground|Pat Example|pat@example.com|America/New_York|Sales CRM|Store sheet|Customer Identity|customers'` → **0**. — backend
- [ ] The same names are all in the variable part: `jq -r '.system.variable' apps/api/.agent-prefix.json | grep -c -E 'Playground|Pat Example|Sales CRM|Customer Identity'` → **4 or more**. — backend
- [ ] §2b and §2c are the live evidence: the owner and admin have different names, emails and roles, and the stations have different names, yet the admin's turns read the owner's prefix. A tenant or station detail in the stable part would have broken that read.

## §4 — Every pack still routes to the right tool

As the owner, in new portals on **Smoke 1232 A**, send each prompt and read the tool chips. Each step passes when the named tool is called, possibly after a lookup tool such as `station_context`, `sql_query` or `member_list`.

- [ ] *data_query:* **"Show me the customers."** → `display_entity_records`. The closing sentence gives the count ("Found N customers.") and doesn't say where the table is (no "below" / "above").
- [ ] *data_query:* **"How many orders were placed in each year?"** → `sql_query`, and the SQL in the chip has no `LIMIT`. The reply doesn't say where the table is.
- [ ] *visualize:* **"Make a bar chart of total order amount by product category."** → `visualize_d3`, and a chart renders.
- [ ] *gis:* **"Map the customers, coloured by region."** → `visualize_map`, a map renders with a legend, and the SQL has no `LIMIT`.
- [ ] *statistics:* **"Cluster the customers into 3 groups by latitude and longitude."** → `cluster`.
- [ ] *regression:* **"Forecast the monthly order amount for the next 6 months."** → `forecast`.
- [ ] *financial:* **"What's the NPV of -1000, 300, 400 and 500 at an 8% discount rate?"** → `npv`.
- [ ] *web_search:* **"Search the web for the latest news about interest rates."** → `web_search`.
- [ ] *help:* **"What is a station in Portals AI?"** → `platform_help`, and a help block renders.
- [ ] *view_management:* **"List the curated views I can see."** → `curated_view_list`.
- [ ] *member_management:* **"How many seats are we using?"** → `seat_usage`.
- [ ] *tag_management:* **"List our tags."** → `tag_list`.
- [ ] *rbac_management:* **"List the roles in this organization."** → `role_list`.
- [ ] *entity_management:* **"Create a new entity with key smoke_1232_notes and label 'Smoke 1232 Notes' under the Sandbox connector."** → `connector_entity_create` (after `station_context`), and a change card shows the entity.
- [ ] *group membership (the code-review fix):* **"Create a group called smoke-1232-group with no policies, and add the owner and the admin to it."** → `group_create`, then `group_set_members`.
- [ ] Then **"Now also add the member to smoke-1232-group."** The agent calls `member_list` (to read the current members) **before** `group_set_members`, and the change card shows **three** members. A card with only the member means the read-first rule failed: file it.
- [ ] Clean up: **"Delete the group smoke-1232-group."** → `group_delete`, and **"Delete the smoke_1232_notes entity."** → `connector_entity_delete`. Both cards show the deletion.
- [ ] Every §4 turn streams and renders as before: tool chips, tables, charts, the map, cards and the help block look the same as on `epic/ai-model-control`. Nothing user-visible changed, which matches the `kind: none` release note. — manual (visual judgment)

## §5 — CI fails a prefix that grows past its budget

- [ ] Add a sentence of about 200 characters to `geocode`'s description in `apps/api/src/tools/geocode.tool.ts`. From `apps/api`, run `npm run test:unit -- --testPathPattern 'services/tools.service.test' -t 'agent prompt prefix budget'`. It fails, and the failure lists **`geocode: N chars, budget 500`**, naming the tool. — backend
- [ ] Add a line to the stable part (for example, an extra `stable.push("…")` of about 3,000 characters in `system.prompt.ts`). The same command fails and names **`stable`**. — backend
- [ ] `git checkout -- apps/api/src/tools/geocode.tool.ts apps/api/src/prompts/system.prompt.ts`, then the same command passes. — backend

## §6 — The pricing model records the change

- [ ] `docs/TIER_PRICING_MODEL.md` §3 has the #1232 tables: the prefix by part before and after (38,035 → 32,626 tokens), and the cold, station-cold and warm turn costs ($0.206, $0.025, $0.011). — manual (doc read)
- [ ] §5 has the "#1226 / #1232 re-run" block: `turnCost = f × $0.206 + (1 − f) × $0.03`, the re-run margins (plus 74.2% / 66.0%, pro 74.9% / 67.6%) and ceilings, with #1226's $0.24 figures kept for comparison. — manual (doc read)
- [ ] If §2's numbers differ much from the model (P far from 31,600, or a station-cold turn well over $0.03 at §1's rates), note them for the pricing doc. — manual

## §7 — Error and edge cases

- [ ] **Caching off.** Set `AI_PROMPT_CACHING=off` in `apps/api/.env`, restart, and in a new portal on Smoke 1232 A send **"What time is it right now? Use the clock tool."** The turn answers normally. Its `agent` line has `cacheReadTokens`, `cacheWrite5mTokens` and `cacheWrite1hTokens` all 0 or null, and there's no `ai.error`. Remove the line and restart afterwards. — backend
- [ ] **A station with fewer packs doesn't read the all-packs prefix.** In a new portal on the **Playground** station (4 packs), send the same prompt. Its first step shows a fresh `cacheWrite1hTokens` (a different tool block and stable part), not a read of P. That's expected: the prefix is shared per pack set. — backend

## §8 — CI

- [ ] Once the PR is open, its required checks are green: Static Checks (`build`, `type-check`, `lint`, `lint:web-bundle`), Unit Tests and Integration Tests. `lint:release-notes` passes with the `kind: none` entry. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/portal ids, the `ai.usage` line):
