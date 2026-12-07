# AGENT_PROMPT_CACHING — Smoke Suite

Manual smoke test for [#1226](https://github.com/EnterpriseBT/portal-ai/issues/1226). The portal agent caches its tools and system prompt for up to an hour and its settled history for 5 minutes. Chart codegen caches its system prompt for 5 minutes. `ai.usage` reports cache reads and writes by TTL, and `AI_PROMPT_CACHING=off` turns all of it off. **Branch under test:** `fix/1226-agent-prompt-caching` (no PR yet; it opens into `epic/ai-model-control`).

This walk is also plan slice 5. It is the live check of the marker count against the real Anthropic API, which no unit test can make, and its numbers feed the `TIER_PRICING_MODEL.md` re-run (§6).

Run **§Preflight** once. §1–§5 run in order, because §2's timing and §5's restart depend on what comes before them. The browser drives the prompts. The truth is in the API log, so the log checks are tagged `— backend`.

**Reading the log.** Every check below reads `ai.usage` lines with this command (turbo prefixes each line, so `sed` strips everything before the JSON):

```bash
grep '"ai.usage"' /tmp/api.log | sed 's/^[^{]*//' | jq -c '{time, role, steps, inputTokens, uncachedInputTokens, cacheReadTokens, cacheWriteTokens, cacheWrite5mTokens, cacheWrite1hTokens}'
```

On an agent line the numbers are summed over the turn's steps.

---

## Preflight

### Environment

- [ ] `git checkout fix/1226-agent-prompt-caching`. There is no migration and no seed, and core is unchanged, so no core rebuild is needed.
- [ ] `apps/api/.env`:
  - `LOG_FORMAT=json`;
  - a real `ANTHROPIC_API_KEY`;
  - **no** `AI_PROMPT_CACHING` line, so the default of on is what gets tested;
  - no `AI_MODEL_AGENT` / `AI_MODEL_CHART_CODEGEN` override, so the agent runs on Sonnet 4.6 and codegen on Opus 4.8.
- [ ] `npm run dev 2>&1 | tee /tmp/api.log` boots cleanly (API :3001, web :3000).
- [ ] The boot log's `AI model roles resolved` line shows `promptCaching: "on"`. — backend

### Fixtures

- [ ] The e2e fixture org has the agent-turn headroom for about 10 turns. The walk uses 7 to 9. Standard is 9 per day, so check the tier: `select o.tier, t.agent_turns_per_day from organizations o join tiers t on t.slug = o.tier where o.id = '<org>'`.
- [ ] A station with the **`visualize`** toolpack enabled and an entity with a numeric column. The Sandbox demo entities work, as does `core-loop.csv` uploaded as a file connector (`amount` by `city`).
- [ ] *(For §4c)* one custom toolpack registered and attached to the station. The demo toolpack works.

### Reset between runs

- [ ] Start each walk in a **new** portal session. Clear the log with `: > /tmp/api.log` (the `tee` keeps appending). A cache entry left over from an earlier walk inside its TTL makes turn 1 read instead of write. That isn't a failure, but it hides the §2a write check, so wait an hour or change the station's toolpacks to start cold.

---

## §1 — Agent: one multi-step turn reads its own prefix

- [ ] In a new portal on the station, send **"What time is it right now? Use the clock tool."** The agent calls `current_time`, then answers, which is 2 steps.
- [ ] The turn's `role: "agent"` line has `steps ≥ 2` and `cacheReadTokens > 0`, so step 1 read what step 0 wrote. — backend
- [ ] The same line has `cacheWrite1hTokens > 0` (tools and system prompt) and `cacheWrite5mTokens ≥ 0`. All three new fields are present: `uncachedInputTokens`, `cacheWrite5mTokens` and `cacheWrite1hTokens`. Note `cacheWrite1hTokens` as **P**, the prefix size. — backend
- [ ] `inputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens`, give or take rounding of zero. — backend
- [ ] No `"ai.error"` line, and no `400` / `cache_control` text anywhere in `/tmp/api.log` (`grep -c 'cache_control\|"status":400' /tmp/api.log` → 0). — backend

## §2 — Agent: later turns in the same session

### §2a — A second turn within 5 minutes

- [ ] Within 5 minutes of §1, in the same portal, send **"And what's the date one week from today?"**
- [ ] That turn's `agent` line has `cacheReadTokens ≥ P`, so the tools and system prompt were read rather than rewritten. Its `cacheWrite1hTokens` is 0, or far below P. — backend
- [ ] Its `uncachedInputTokens` is a small fraction of `inputTokens`. Record both numbers for §6. Before this fix the whole ~78K was uncached. — backend

### §2b — A third turn after a gap of 6 to 60 minutes

- [ ] Wait **at least 6 minutes and under 60** after §2a, then send **"Thanks — what time is it now?"** in the same portal. — manual (the timing)
- [ ] That turn's `agent` line still has `cacheReadTokens ≥ P`, because the 1h prefix outlived the 5m history entry. It may show a `cacheWrite5mTokens` rewrite of the history, which is expected. — backend
- [ ] Across §1–§2 there is no `ai.error` and no 400. — backend

### §2c — The step after a rendered block reads the history (spec amendment)

- [ ] In a new portal, send the §1 prompt, then **"Without using any tools, write about 600 words on good practices for naming columns in a sales dataset."** (about 1K tokens of history), then within 5 minutes **"Make a bar chart of these sales by city: London 120, Arlington 85, Paris 60, Tokyo 140."**
- [ ] The chart turn's `agent` line has `cacheReadTokens` greater than `2 × P` by at least the long answer's `outputTokens`: its second step, after the chart rendered, read the history and not just the prefix. Its `uncachedInputTokens` is only the reminders (under ~200). — backend

## §3 — Chart codegen: two charts within 5 minutes

- [ ] In a portal on the station, send **"Make a bar chart of total amount by city"** (or the same shape over the entity you chose). A chart renders.
- [ ] Within 5 minutes, send **"Now make a line chart of amount by name."** A second chart renders.
- [ ] There are two `role: "chart_codegen"` lines. The first has `cacheWrite5mTokens > 0` and `cacheWrite1hTokens` of 0. The second has `cacheReadTokens > 0`. — backend
- [ ] Neither codegen line shows an `ai.error`, and both charts render normally. Adaptive thinking still runs: `reasoningTokens > 0` if it's logged. — backend

## §4 — Roles without `cache`, and a stable prefix

### §4a — Other roles are unchanged

- [ ] Run any one Haiku role. Upload `core-loop.csv` through the file-upload connector (`spreadsheet_interpret`), or open a curated view's filter suggester (`view_filter_suggester`).
- [ ] Its `ai.usage` line has `cacheWriteTokens` and `cacheReadTokens` of 0 or null, with `cacheWrite5mTokens` / `cacheWrite1hTokens` 0 or null. — backend

### §4b — A UI turn looks the same as before

- [ ] The §1–§3 turns stream and render the same as they did before: the same text, tool chips and charts. Nothing user-visible changed, which matches the `kind: none` release note. — manual (visual judgment)

### §4c — Custom toolpacks don't break the prefix

- [ ] With the custom toolpack attached, start a new portal and send the §1 prompt, then the §2a prompt within 5 minutes.
- [ ] The second turn's `cacheReadTokens ≥` the first turn's `cacheWrite1hTokens`. The custom tools load in the same order each turn (`findManyByIds` orders by `created, id`). — backend

## §5 — The `AI_PROMPT_CACHING` switch

- [ ] Stop the stack. Set `AI_PROMPT_CACHING=no` in `apps/api/.env` and start `npm run dev 2>&1 | tee /tmp/api.log`. The API exits with a fatal `AI model config is invalid — refusing to start` line carrying `code: "AI_MODEL_CONFIG_INVALID"` and the message `AI_PROMPT_CACHING is "no". Expected "on" or "off", or unset it to keep caching on.` — backend
- [ ] Set `AI_PROMPT_CACHING=off` and restart. The boot log shows `promptCaching: "off"`. — backend
- [ ] Send the §1 prompt in a new portal. The `agent` line has `steps ≥ 2`, with `cacheReadTokens` and `cacheWriteTokens` both 0 and `cacheWrite5mTokens` / `cacheWrite1hTokens` 0 or null. — backend
- [ ] The turn renders normally. The switch costs money, not function.
- [ ] Remove the `AI_PROMPT_CACHING` line and restart. The boot log shows `promptCaching: "on"` again. — backend

## §6 — Pricing re-run from the measured walk

- [ ] **`docs/TIER_PRICING_MODEL.md`.** Commit this on the branch as slice 5's commit. — manual
  - **§1:** add "Sonnet 4.6 cache write (1h) | 1M tokens | $6.00", checked against the Anthropic pricing page on the walk date.
  - **§3:** replace the estimate with the measured light turn (§2a) and heavy turn (a turn of 4 or more steps, if the walk had one; otherwise §1). Fix the `portal.service.ts:697-704` citation to the current `streamResponse` line.
  - **§5:** recompute the margins.
  - **§6:** record "caps unchanged; revisit in a separate ticket".
- [ ] `docs/DEPLOYMENT_SECURITY_REVIEW.md` still matches what was measured. The agent prefix is cached up to 1h and the history 5m, codegen's system prompt 5m, and `AI_PROMPT_CACHING=off` disables both. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · `ai.usage` / `ai.error` line (redacted): · Identifiers (org/portal/station ids):

Note the plan's slice-5 risks when filing:
- A **400** sends the work back to slice 2: fix it, add a `cacheMarkers` regression case, and walk again.
- **Reads stuck at 0** mean the prefix isn't byte-stable. Diff two consecutive request bodies with the markers stripped. The usual suspects are a non-deterministic tool schema and a station-context field that changes between turns.
