# A chart or map caption states guessed figures — Discovery

**Issue:** [EnterpriseBT/portal-ai#1355](https://github.com/EnterpriseBT/portal-ai/issues/1355)

**Why this exists.** A chart's or map's caption is its `summary`, and the agent writes it as an input to `visualize_d3` or `visualize_map`, in the same call as the SQL, before the query has run. Both tools ask it for "what it shows and its main takeaway, with the notable values", which are figures the agent can't know yet. In #1320's smoke walk it guessed: a view named `smoke_cities_1320` became "Map of 1,320 cities…" while the query returned 18 rows. The tool result then echoed the agent's own summary back, and the follow-up prose repeated "All 1,320 cities are mapped". The widget under the caption said "Features in view (18)".

The caption is the figure's text alternative (#796): the first thing a screen-reader user hears about it, and the line every reader takes as its description. A wrong figure there is a confident misstatement about the user's own data. This is the fix that takes the caption out of the agent's hands: the figure is described from its data, led by the total row count, and the agent no longer writes a claim before it has seen a row.

## The current shape

### The `summary` input

| Piece | Location | Note |
|---|---|---|
| `visualize_map` field | `apps/api/src/tools/visualize-map.tool.ts:50-55` | Required: `descriptionField("Summary").trim().min(1)`; describe asks for "the notable values" |
| `visualize_d3` field | `apps/api/src/tools/visualize-d3.tool.ts:50-56` | Same shape and wording |
| Stored on the block | map `:287`, spread at `:356` / `:377`; d3 `:177`, spread at `:234` / `:244` | The table fallback drops it on purpose (d3 `:175`, `:265-277`) |
| Core mirrors | `packages/core/src/registries/builtin-toolpacks.ts:256-269` (d3), `:301-324` (map) | Required, with an example summary each; `builtin-toolpack-schema-parity.test.ts` checks keys and required keys |
| Mirror test | `packages/core/src/__tests__/registries/builtin-toolpacks.test.ts:283-295` | "visualization summary (#796)": requires it and checks the examples carry one |
| Prompt copies | `apps/api/src/prompts/system.prompt.ts:373-376` (Charting), `:427-430` (Mapping) | "Always pass a `summary`… main takeaway with the key values" |
| Tool tests | `apps/api/src/__tests__/tools/visualize-map.tool.test.ts:545` ("VisualizeMapTool summary (#796)") | And the d3 equivalent |

### What the agent gets back

The tool result is the block through `toModelView` (`apps/api/src/services/model-output.util.ts:117-197`), so the agent reads its own `summary` back, beside `spec`/`program`, `pipeline` and `title`. A handle result also carries `rowCount`, `matchedCount`, `matchedCountExact` and `truncated`. A small inline result carries only `rows`, with no count field, unless it's over 100 KB (`:150-160`). #1267's `cappedHandleView` (`:55-61`) records the house rule: "Prefer a field the agent echoes over prose it may misread."

### What the reader sees

| Surface | Location | Note |
|---|---|---|
| `VisualFigureUI` caption | `apps/web/src/components/VisualFigure.component.tsx:31-63` | Shows the resolved summary under the title as the figure's `aria-describedby`, and "Show data" |
| `visualSummary` | `packages/core/src/utils/visual-summary.util.ts:75-80` | The agent's text whenever it's non-blank, else the derived summary |
| `deriveVisualSummary` | same file, `:34-72` | From data only. Chart: "Chart: {title}. 18 rows; fields city, region." Map: "Map: {title}. 18 features in 1 layer (points); coloured by region." "N+" when the count isn't exact; "No rows." at 0; the title alone when the count is unknown |
| Count input | `apps/web/src/utils/visual-summary-input.util.ts:43-48` | `matchedCount ?? rowCount` from a handle, else `rows.length`; exactness tracked |
| Widgets | `apps/web/src/modules/D3Widget/D3Widget.component.tsx:407-415` (passed at `:236`); `apps/web/src/modules/MapWidget/MapWidget.component.tsx:1197-1206` (at `:1074`, `:1256`) | Both call `visualSummary(content.summary, …)` |

Stored blocks keep the handle envelope's counts (`apps/api/src/services/stored-result.util.ts:35`, `:139-147`); a saved small result loses its `rows`, and so its count, until it's delivered again, when the derived summary has it.

### Where the rule is documented

`apps/web/CLAUDE.md` ("Charts and maps are figures…": "The summary is the block's `summary`, which `visualize_d3` and `visualize_map` require, or `deriveVisualSummary`'s fallback") and `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`'s figure rows (1.1.1) describe the agent-written summary.

## The design space

### Decision 1 — Who writes the caption

- **A. The agent, with better wording.** Tell it the summary comes before the query and to quote no figures it hasn't computed. A model can still misread guidance, and the caption remains a claim made blind.
- **B. The data.** Remove `summary` from both tools' input; every figure is described by `deriveVisualSummary`: its title, then the total row count (or feature count), then the fields or the map's layers and colour. Nothing the agent writes before the query reaches the caption.
- **C. Check the agent's text on the server.** A runtime text filter over model output, which the repo rules out.

| | A | B | C |
|---|---|---|---|
| A wrong figure can reach the caption | Yes, less often | No | Sometimes |
| Tool description length | Grows | Shrinks | Same |
| Caption says what the chart shows | Yes, in prose | Its count and fields, not its takeaway | Yes |

**Lean: B** (decided with the user). The takeaway belongs in the agent's chat reply, written after the result, under #1102's rules; the caption states only what the data says.

### Decision 2 — Stored blocks that already carry a `summary`

- **A. Keep rendering them.** Old pins keep their prose, including any guessed figures.
- **B. Ignore it.** The web describes every figure from its data, old and new alike; content schemas still accept a stored `summary` so old blocks parse.

**Lean: B.** The guessed figures this ticket exists for live in exactly those stored summaries, and one rule for every figure is simpler to document.

### Decision 3 — What the tool result tells the agent

With `summary` gone there's nothing to echo. What it still lacks on the small-result path is a count field.

**Lean:** every `visualize_d3` / `visualize_map` result's model view carries `rowCount` (and `matchedCount`, `matchedCountExact` when known), small results included, so the follow-up prose takes its figures from a field (#1267's rule).

## Tradeoff comparison

| | D1: data writes it (B) | D2: ignore stored (B) | D3: count field |
|---|---|---|---|
| Packages | api, core, web | web, core | api |
| Contract change | Tool input loses a required field | Content schemas keep it optional | Model view gains fields |
| Spread to spec | Yes | Yes | Yes |

## Recommendation

1. `visualize_d3` and `visualize_map` drop `summary` from their input schema and description, and the core mirrors drop it and their example summaries. A call that still sends `summary` is accepted and the field ignored, so a cached prompt or old example can't fail a chart.
2. The Charting and Mapping paragraphs about `summary` leave `system.prompt.ts`.
3. Neither tool writes `summary` to a new block. The stored content schemas keep `summary` optional, so existing blocks and pins still parse.
4. The web describes every chart and map with `deriveVisualSummary` (title, total row or feature count, fields or layers), ignoring any stored `summary`; `visualSummary` loses its `summary` parameter.
5. Every `visualize_d3` / `visualize_map` result's model view carries `rowCount` (and `matchedCount`, `matchedCountExact` when known), small results included.
6. `apps/web/CLAUDE.md`, the ACR's figure rows and the glossary (if it names the summary) say figures are described from their data. The prefix budgets for both tools and the stable prompt are lowered to their new measured sizes.

## Open questions

1. **Ignore a stray `summary` or reject it?** Request schemas are `.strict()`, but a tool input refusal costs the user a failed chart over a dropped field. Lean: strip it silently for this release; the description no longer mentions it, so the model stops sending it.
2. **Is the derived line enough of a text alternative?** It gives count and fields but not the shape of the data (which region leads). Lean: yes for the caption; "Show data" holds the values, and the agent's reply carries the takeaway.
3. **Count wording for aggregated charts.** A grouped chart's rows are groups ("10 rows"), not records. Lean: keep "rows"; it's true of what's plotted, and the fields line says what a row is.

## Enterprise-scale considerations

- **Concurrency & correctness.** N/A because nothing here writes shared state.
- **Accuracy & auditability.** Lean: the caption is derived at render time from the result it describes, so it can't disagree with the data, and it updates on re-delivery. The agent's claims live only in its reply, which #1102 governs.
- **Failure modes.** Lean: an unknown count gives the title alone (fail-quiet), never a placeholder number.
- **Scale & unbounded growth.** N/A because the derivation is O(fields); a capped result already reads "N+" (#1267).
- **Multi-tenancy.** N/A because no tenant data crosses.
- **Contract stability.** Lean: the tool input loses a required field, but a stray one is ignored (Open question 1), and stored content keeps accepting it, so no pin or block breaks.
- **Data lifecycle.** Lean: no backfill; stored summaries stay in the database, unread.

## What this doesn't decide

- **Checking or rewriting the agent's text** (Decision 1C): ruled out by the agent-behaviour rules, not deferred.
- **The follow-up prose generally.** #1102's rules govern it; this ticket only gives it a count field to read.
- **Lowercased text values in the wide table** ("West" → "west"), seen in the same walk: a separate bug.
- **Charts whose generated code collapses on long labels**, from #1320's adversarial walk: codegen quality, separate.

## Next step

`docs/CAPTION_GUESSED_FIGURES.spec.md` pins the tool schemas, the model-view fields and the caption's derivation, and `docs/CAPTION_GUESSED_FIGURES.plan.md` slices it, likely in three: the figure describes itself from its data (web, core); the tools drop `summary` and the prompt paragraphs go, with the budgets re-measured (api, core); and the model view's count fields (api), with the docs in step. Each slice is one TDD commit on `fix/1355-caption-guessed-figures`.
