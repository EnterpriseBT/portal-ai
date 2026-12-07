# Agent prompt prefix — Plan

**A test-first plan for #1232. Built-in tool definitions and both prompt parts get a CI size guard and a token measurement. The system prompt splits into a shared stable part and a per-station variable part. The prompt stops repeating tool rules, and the built-in tool text is trimmed pack by pack to the targets.**

- Spec: `docs/AGENT_PROMPT_PREFIX.spec.md`.
- Discovery: `docs/AGENT_PROMPT_PREFIX.discovery.md`.
- Issue: #1232, part of epic #1175.
- Builds on: **#1226**, merged into `epic/ai-model-control` as PR #1229. That ticket added the cache markers, and `AiService` already marks only the first system message, `system[0]`.

There are eight slices. Each one lands as a commit on `feat/1232-agent-prompt-prefix`, with its tests passing and the repo compiling. The whole feature is one PR, per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR".

Run tests through the npm scripts. Never call jest directly.

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
```

Each slice follows the same loop:
1. Write the failing tests.
2. Make the smallest change that passes them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` before committing.
5. Move to the next slice.

Each trim slice also runs `npm run measure:agent-prefix`. It needs `ANTHROPIC_API_KEY` in `apps/api/.env`, and `count_tokens` calls are free. The before and after tool-block figures go in the commit message.

**Why this order:**
- **Slice 1** puts the guard in at today's sizes first. Every later slice then shrinks a budget it can see, and the measurement script gives each trim its token figure. It changes no runtime behaviour.
- **Slice 2** splits the prompt while the text is still unchanged, so its review is only about moving sections and the shareability tests. It is the biggest cut for multi-user orgs, and it stands on its own if the trims slip.
- **Slice 3** removes repeated rules from the prompt (D3) before the tool trims. A rule that moves out of the prompt lands in its tool's description, and the trim slices then size that description with the rule already in it.
- **Slices 4–7** trim the tools, largest first. Each slice is one review unit and one commit, so a behaviour regression can be reverted pack by pack.
- **Slice 8** measures again and updates the docs: the pricing model's cold-turn cost and the `apps/api/CLAUDE.md` note.
- Nothing here blocks another ticket. #1177's turn-cap sizing reads slice 8's numbers.

There is no migration and no seed.

---

## Slice 1 — Size guard, budgets at today's sizes, and the measurement script

Adds the CI guard and the dev script. Every budget is set to today's measured size plus 10%. Nothing in the app changes.

**Files**

- New: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`
  - `TOOL_CHAR_BUDGETS`, `PROMPT_CHAR_BUDGETS` and `PLAYGROUND_FIXTURE` (spec → Size guard).
  - In this slice `PROMPT_CHAR_BUDGETS` has the spec's shape (`{ stable, variable }`). Until slice 2, `stable` holds the whole prompt string's budget and `variable` is `0`.
- Edit: `apps/api/src/__tests__/services/tools.service.test.ts`
  - Add the `describe("agent prompt prefix budget (#1232)")` block with the widest built-in surface.
  - Include the `toolChars` helper (built on `asSchema` from `ai`) and the `AGENT_PREFIX_DUMP` hook.
- New: `apps/api/src/scripts/measure-agent-prefix.ts`
  - Reads the dump, calls `count_tokens`, and prints a table (or `--json`).
  - Exits `2` with no key and `1` on an API error.
  - Its header records the no-egress-entry reasoning (spec Key decision 10).
- Edit: `apps/api/package.json` (the `measure:agent-prefix` script) and `apps/api/.gitignore` (`.agent-prefix.json`).
- New: `release-notes/unreleased/1232-agent-prompt-prefix.md`, `kind: none`. The script is shipped source under `apps/api/src`, so this is the first slice that needs a note.

**Steps**

1. **Tests (spec cases 16–20).** Write the budget-coverage, stale-entry, per-tool and prompt-budget assertions, plus the case that unset dump writes nothing. Prompt case 19 checks the single string against `stable` and asserts `variable` is `0`. Run them; they fail because the budgets file is empty.
2. **Implement.** Fill `TOOL_CHAR_BUDGETS` from today's `toolChars` with a temporary print, rounded with the spec's rule, then remove the print. Write the script. The tests pass.
3. Run `npm run measure:agent-prefix` by hand. Confirm the tool block is about 28.7K tokens and the prompt about 8.6K, matching discovery. Put the figures in the commit message.
4. Lint and type-check.

**Done when:**
- Cases 16–20 pass.
- Growing any tool's description by 10% fails case 18, and the failure names the tool. Check by hand, then revert.
- The script prints the per-part table.

**Risk:** `asSchema` output must match what the provider receives. Cross-check one tool against the dump's `input_schema` and the discovery's `measure.json`, which came from `z.toJSONSchema`.

---

## Slice 2 — Split the system prompt into stable and variable parts

`buildSystemPrompt` returns `SystemPromptParts`. The portal sends two system messages. Section text is unchanged except the role line, the `## This Station` line and the "listing above" pointer.

**Files**

- Edit: `apps/api/src/prompts/system.prompt.ts`
  - Add the `SystemPromptParts` export.
  - Rebuild `buildSystemPrompt` as two line lists, in the spec's section order.
  - Add the station-free role line and `## This Station`.
  - Re-point the SQL guidance from "above" to the station context.
- Edit: `apps/api/src/services/portal.service.ts` (`:1247`): `system: [stable, variable]` as two system messages.
- Edit: `apps/api/src/__tests__/prompts/system.prompt.test.ts`
  - Add a local `render()` helper.
  - Scripted rename `buildSystemPrompt(` → `render(`.
  - Add the new cases.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts` and `apps/api/src/__tests__/services/ai.service.test.ts` (case 15, only if no existing case covers it).
- Edit: `agent-prefix.budgets.ts`
  - `PROMPT_CHAR_BUDGETS` becomes the real `{ stable, variable }` values.
  - Prompt case 19 checks both parts against their budgets.

**Steps**

1. **Migrate the existing tests.** Add `render(ctx)`, which joins the parts, but keep it calling today's string for now. Do the scripted rename. Diff the `it(` names before and after (`feedback_scripted_test_edits_diff_names`) and confirm all 184 cases still run and pass.
2. **Write the new tests (spec cases 1–11, 13–15).** Cover:
   - stable is identical across callers, stations, timezones, custom packs and plan exclusions;
   - stable differs between pack sets;
   - no sentinel strings reach stable;
   - what the variable part contains;
   - the opening lines and the unnamed-station line;
   - the SQL pointer;
   - the pack-marker guard over `render`;
   - the portal sends two messages;
   - two users send the same `system[0]`;
   - only `system[0]` is marked.

   Run them; they fail.
3. **Implement** the split and the portal wiring. Point `render` at the parts. Re-assert any old case about a section's position against the part that section now lives in. Run the tests; they pass.
4. Measure the stable and variable sizes, set their budgets, and confirm case 19 passes.
5. Lint and type-check.

**Done when:**
- Cases 1–11 and 13–15 pass, and all 184 migrated cases pass.
- `measure:agent-prefix` reports the stable and variable parts separately.

**Risk:**
- The caller and station sections now come after the routing guidance. The existing caller (#1100) and station-scope (#848) cases still pass, and the smoke run walks their prompts.
- A section with a hidden dependency on station data, outside the reads the spec lists for the stable part, would break the shareability cases. That is the point of cases 2–7.

---

## Slice 3 — Prompt dedupe (D3)

Removes prompt text that restates how to call a tool. Where the constraint isn't already in the tool's description or field `.describe()`, it moves there. The prompt keeps routing and policy.

**Files**

- Edit: `apps/api/src/prompts/system.prompt.ts`: the SQL guidance and the `PACK_PROMPT_SECTIONS` renders for data_query, visualize, entity_management, view_management, rbac_management, gis, member_management, tag_management and help, where they repeat a tool.
- Edit: the receiving `apps/api/src/tools/*.tool.ts` files for any constraint that moves, and their mirrors in `packages/core/src/registries/builtin-toolpacks.ts`.
- Edit: `system.prompt.test.ts`. Each removed `toContain` either moves to the tool's test (case 12) or is dropped because the tool's test already asserts it. If a `markers` entry changes, the pack-marker guard (case 11) is updated with it.
- Edit: `agent-prefix.budgets.ts`: lower the prompt budgets, and raise the receiving tools' budgets only by what moved into them.

**Steps**

1. **List the cuts.** Go through each pack section and the SQL guidance next to its tools' descriptions, and write the cut list into the commit message as `prompt sentence → home`. Expect about 6 cuts (spec case 12).
2. **Tests (case 12).** For each cut, assert that the tool's description test contains the constraint and that `render()` does not contain the removed sentence. Run them; they fail.
3. **Implement** the cuts and the moves. The tests pass, and every pack still renders its capability phrase (case 11).
4. Measure. The all-packs prompt (stable plus variable) is **≤ 7,300 tokens** (spec amended from 6,500). Tighten `PROMPT_CHAR_BUDGETS`.
5. Lint and type-check, and run core's `builtin-toolpack-schema-parity.test.ts`.

**Done when:**
- Case 12 passes and the prompt is ≤ 7.3K tokens.
- No rule appears both in the prompt and in a tool description.

**Risk:** a cut that was really routing (when to use which tool) rather than calling. Keep it in the prompt.

---

## Slice 4 — Trim the six largest tools

The six largest tools are `transform_entity_records` (3.5K tokens), `visualize_map` (2.1K), `forecast` (1.3K), `portfolio_metrics` (1.2K), `station_context` (1.2K) and `sql_query` (1.0K). Together they are about a third of the tool block.

**Files**

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`, `visualize-map.tool.ts`, `forecast.tool.ts`, `portfolio-metrics.tool.ts`, `station-context.tool.ts` and `sql-query.tool.ts`. Confirm exact file names against `ls apps/api/src/tools`.
- Edit: their mirror entries in `packages/core/src/registries/builtin-toolpacks.ts`.
- Edit: those tools' `__tests__/tools/*.tool.test.ts` where a description assertion changes (cases 21–22).
- Edit: `agent-prefix.budgets.ts`: their budgets become trimmed size plus 10%.

**Steps**

1. **Tests (cases 18, 21, 22).** Lower each of the six budgets to its target, which is about 30% below today. Case 18 now fails for exactly those tools. List every assertion the tool tests make on description or `.describe()` text. Those constraints must survive the trim.
2. **Implement** the trims under the keep rule (spec Key decision 5):
   - change only text;
   - leave every field name, type, enum, default and `execute` path alone.

   Update the mirrors. The tests pass.
3. Measure and record the per-tool deltas in the commit message. Set each final budget to trimmed size plus 10%.
4. Lint and type-check, and run the core parity test.

**Done when:**
- Case 18 passes at the tightened budgets, cases 21–22 hold, and the parity test passes.
- The tool block is down by about 3K tokens.

**Risk:** `transform_entity_records` carries the JSONata and record-shape guidance that past walks depended on. Trim its wording, and keep every example a test or walk cites.

---

## Slice 5 — Trim entity_management and financial

Trims the rest of entity_management, the financial pack's 11 tools, and the shared field descriptions in `compute-input.util.ts` and `record-source.ts`. Regression and statistics share those descriptions, so this slice touches them too.

**Files**

- Edit: the entity_management and financial `*.tool.ts` files, `apps/api/src/tools/compute-input.util.ts` and `apps/api/src/tools/record-source.ts`.
- Edit: the matching mirrors, tool tests and budgets.

**Steps:** the same as slice 4. Lower the budgets so case 18 fails. Trim under the keep rule. Pass the tests. Measure and tighten. Lint, type-check and parity.

**Done when:** case 18 passes for these packs and for the regression and statistics tools that use the shared fields. Cases 21–22 hold.

**Risk:** a change to the shared descriptions resizes tools in packs this slice doesn't otherwise touch. Re-measure every compute tool, not only financial.

---

## Slice 6 — Trim view_management, rbac_management and tag_management

**Files:** those packs' `*.tool.ts` files (10, 19 and 7 tools), plus the matching mirrors, tool tests and budgets.

**Steps:** the same as slice 4.

**Done when:** case 18 passes for these packs and cases 21–22 hold.

**Risk:** the rbac tools' permission and policy wording is a security-relevant hint to the agent. Keep every "never" and every scope constraint. Only the server enforces these rules, but the wording still shapes what the agent attempts.

---

## Slice 7 — Trim the remaining packs and confirm the tool target

Covers regression, statistics, member_management, gis (other than `visualize_map`), data_query (other than `sql_query`), `current_time`, `platform_help`, `visualize_d3` and `web_search`.

**Files:** the remaining `*.tool.ts` files, plus the matching mirrors, tool tests and budgets.

**Steps:**
1. Follow the slice 4 steps.
2. Run `measure:agent-prefix`. The all-packs tool block must be **≤ 25,300 tokens** (amended in slice 5 from ≤ 21,000 and in slice 7 from ≤ 24,000 to the measured 25,237; see the spec's Key decision 7). The smoke walk's column-naming fix later took it to 25,432, and the spec's target to ≤ 25,450.
3. If it isn't, take another pass on the largest remaining tools in this slice rather than adding a slice.

**Done when:**
- The tool block is ≤ 25,300 tokens.
- Every tool's budget is its trimmed size plus 10%.
- Cases 16–23 pass.

---

## Slice 8 — Measure again and update the docs

Records the before and after numbers and documents the guard.

**Files**

- Edit: `docs/TIER_PRICING_MODEL.md`
  - §3: the prefix by part, before and after, and the cold-turn cost. A cold turn is now the stable part's 1-hour write plus the variable part, because the tool block is shared.
  - §5: replace the `$0.24` cold figure in the #1226 re-run note, and re-run the margins.
- Edit: `apps/api/CLAUDE.md`: one paragraph covering:
  - the guard;
  - the budgets file;
  - raising a budget needs a reason in the commit;
  - `measure:agent-prefix`;
  - the stable part takes no station, org or user data.

**Steps**

1. **Test.** Run the full api and core unit suites once as the final check: CI's job, plus every file this branch touched (`feedback_test_only_touched_files_locally`).
2. Run `measure:agent-prefix --json`, then write the docs from its output.
3. Run `npm run lint:release-notes` and the root `lint` and `type-check`.

**Done when:**
- The docs carry the measured numbers.
- Every acceptance criterion that can be checked offline holds.
- The live criteria are left to the smoke run: two users sharing the stable cache read (`ai.usage`), and routing prompts per pack.

**Risk:** none in code. The number to watch is the cold-turn cost that #1177 reads.

---

## Sequence summary

| Slice | What lands | Check before committing |
|---|---|---|
| 1 | Size guard at today's sizes, the dump hook, `measure:agent-prefix`, the release note | Cases 16–20; script prints about 28.7K / 8.6K |
| 2 | Stable/variable split, sent as two system messages | Cases 1–11 and 13–15; 184 migrated cases pass; test names diffed |
| 3 | Prompt dedupe; rules move to their tools | Case 12; prompt ≤ 7.3K tokens |
| 4 | Six largest tools trimmed | Case 18 at tightened budgets; 21–22; parity |
| 5 | entity_management, financial and shared compute fields trimmed | Same as slice 4 |
| 6 | view, rbac and tag management trimmed | Same as slice 4 |
| 7 | Remaining packs trimmed | Tool block ≤ 25,300 tokens; 16–23 |
| 8 | Measured again; `TIER_PRICING_MODEL.md` and `apps/api/CLAUDE.md` updated | Full unit suites; `lint:release-notes` |

## Cross-slice notes

- **Mirrors move with their tools.** Every trim commit that changes a tool's description updates `builtin-toolpacks.ts` in the same commit. The parity test checks only keys and `required`, so reviewers check the wording.
- **Budgets only go down after slice 1.** Exceptions: slice 3's receiving tools, raised by exactly what moved into them, and any deliberate raise with a reason in the commit.
- **The variable part must be identical on every step of a turn.** It is built once per turn. `narrationStepPrep` returns no `system`, so keep it that way (#1226).
- **Behaviour is checked in smoke, not by tests** (`feedback_agent_behavior_prompt_config_no_token_tests`). The smoke doc will hold one routing prompt per pack, plus the #1100 "me" prompts and a #848 station-scope prompt.
- **Docs kept in sync:**
  - tool descriptions and their mirrors in slices 3–7;
  - `system.prompt.ts` in slices 2–3;
  - `TIER_PRICING_MODEL.md` and `apps/api/CLAUDE.md` in slice 8;
  - the release note in slice 1.

  No Help, glossary or FAQ entry changes, since nothing changes for users.
- **#1176 hand-off:** provider adapters receive two system messages. An adapter that accepts only one string joins them (spec Risks).

## Next step

Implementation starts on `feat/1232-agent-prompt-prefix` with slice 1, tests first, once the plan is confirmed.
