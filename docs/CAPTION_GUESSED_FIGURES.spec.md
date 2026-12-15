# Data-derived chart and map captions — Spec

Pins the contract for [#1355](https://github.com/EnterpriseBT/portal-ai/issues/1355): the agent stops writing a chart's or map's caption, every figure is described from its data, and every result tells the agent its row count. Decisions: `docs/CAPTION_GUESSED_FIGURES.discovery.md`.

## Key decisions (flag for review)

1. **The agent writes no caption.** `summary` leaves both tools' input, the core mirrors and the system prompt.
2. **The caption is `deriveVisualSummary`, for every figure**, old blocks included: title, then the total row count (chart) or feature count (map), then fields, or layers and colour. A stored `summary` is ignored, though the content schemas still accept it so old blocks parse.
3. **A stray `summary` in a call is dropped, not refused.** Both input schemas are plain `z.object` (non-strict), so Zod strips it; no code is needed for this, only a test that holds it.
4. **Inline results carry `rowCount`.** The agent reads a count from a field on every result, not only on handle results.
5. **Grouped charts read "N rows"**, true of what's plotted, with the fields saying what a row is.

## Scope

### In scope

- `visualize_d3` and `visualize_map` input, block content and model view; their core mirrors; the two system-prompt paragraphs; the prefix budgets.
- The web's caption for charts and maps, live and stored, and their placeholders.
- The docs that describe the agent-written summary.

### Out of scope

- Checking or rewriting agent text (ruled out).
- Removing stored `summary` values from the database (no backfill; they're unread).
- The table fallback, which never carried a summary.

## Surface

### 1. `packages/core/src/utils/visual-summary.util.ts`

- **`visualSummary(summary, input)` is deleted.** No alias (a clean cut).
- **`deriveVisualSummary(input: VisualSummaryInput): string` is unchanged** in signature and output. Its module comment says it is the caption of every chart and map since #1355, built only from what's held for certain.

### 2. `packages/core/src/contracts/d3-widget.contract.ts` and `map-spec.contract.ts`

- **`D3BaseContentSchema.summary` and `GeoBaseContentSchema.summary` stay `z.string().optional()`.** Their comment becomes: written by the agent before #1355; still accepted so those blocks and pins parse, and never read.
- **`D3InlineContentSchema` and `GeoInlineContentSchema` gain `rowCount: z.number().int().nonnegative().optional()`**: the number of rows in `rows`, set by the tool on new inline blocks. Optional, so older inline blocks parse.

### 3. `apps/api/src/tools/visualize-d3.tool.ts`

- **`InputSchema` loses `summary`** (now `sql`, `instruction`, `title?`). `descriptionField` is no longer imported if unused.
- **`execute` destructures no `summary`, and `summaryField` is gone**: no block it returns carries `summary`.
- **The inline block gains `rowCount: rows.length`** beside `rows`. The handle block already spreads the envelope's `rowCount` / `matchedCount` / `matchedCountExact` / `truncated`.
- **The description** drops any mention of a summary.

### 4. `apps/api/src/tools/visualize-map.tool.ts`

- **`InputSchema` loses `summary`**; the `execute` input type (`:150-155`) loses it; `summaryField` is gone.
- **The inline block gains `rowCount: rows.length`**, counting the rows after `geoInlineRows`.
- **The description** drops any mention of a summary.

### 5. `packages/core/src/registries/builtin-toolpacks.ts`

- **The `visualize_d3` mirror** (`:256-269`) drops the `summary` property, drops it from `required` (now `["sql", "instruction"]`) and drops it from its example.
- **The `visualize_map` mirror** (`:301-324`) likewise (`required` now `["sql", "spec"]`).

### 6. `apps/api/src/prompts/system.prompt.ts`

- **The Charting paragraph** "Always pass a `summary`…" (`:373-376`) and **the Mapping paragraph** (`:427-430`) are removed, with their surrounding blank lines.

### 7. `apps/api/src/__tests__/services/agent-prefix.budgets.ts`

- **`visualize_d3`, `visualize_map` and the stable prompt are lowered** to their new measured size plus 10%, rounded up to 50. The commit names the drop.

### 8. The web

- **`D3Widget` (`apps/web/src/modules/D3Widget/D3Widget.component.tsx:407-415`) and `MapWidget` (`MapWidget.component.tsx:1197-1206`)** compute `summary = deriveVisualSummary(toSummaryInput({…}))`, never reading `parsedContent.summary`.
- **`D3WidgetGate` (`:131`) and `MapWidgetGate` (`:129`)** do the same for their placeholders.
- **`VisualFigureUI`'s `summary` prop is unchanged**: it's the resolved text.
- **Stories** drop the agent-written `summary` from block content (`D3Widget.stories.tsx:83`, `MapWidget.stories.tsx:19`); `VisualFigure.component.stories.tsx` shows derived text ("Chart: Population by region. 10 rows; fields region, population.").

### 9. Docs

- **`apps/web/CLAUDE.md`**, "Charts and maps are figures…": the summary is `deriveVisualSummary`'s, from the data the widget draws (title, count, fields or layers); the agent writes none (#1355).
- **`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`** 1.1.1: "described by a visible summary that the agent must write" becomes "described by a visible summary derived from its data: its title, row or feature count and fields (#1355)"; the evaluated-build line names #1355.
- **`packages/core/src/content/glossary.util.ts:446`** ("Visualization Widget"): "a short written summary of what it shows" becomes "a short description of what it plots: how many rows or features, and which fields".
- **`release-notes/unreleased/1355-caption-guessed-figures.md`**, `kind: fix`: "A chart's or map's caption now always states how many rows or features it shows, taken from the data, instead of a description written before the data arrived."

## Migration / Seed

None. There's no schema or seed change.

## TDD test plan

Run from each package: `npm run test:unit` (never jest directly).

### core

- `packages/core/src/__tests__/utils/visual-summary.util.test.ts`: the `visualSummary` cases (`:148-155`) go; the `deriveVisualSummary` cases stay. (−3 cases)
- `packages/core/src/__tests__/registries/builtin-toolpacks.test.ts:283-295` ("visualization summary (#796)") becomes "no agent-written summary (#1355)": neither mirror has a `summary` property, in `required` or in an example. (2 cases)
- `packages/core/src/__tests__/contracts/d3-widget.contract.test.ts` and `map-spec.contract.test.ts`: an inline block with `rowCount` parses and keeps it; one with a stored `summary` still parses. (4 cases)

### api

- `apps/api/src/__tests__/tools/visualize-d3.tool.test.ts`: input without `summary` is valid; an input with `summary` validates and the block has no `summary`; the inline block's `rowCount` equals `rows.length`; the description doesn't mention a summary. (4 cases)
- `apps/api/src/__tests__/tools/visualize-map.tool.test.ts:545` ("VisualizeMapTool summary (#796)") is rewritten to the same four cases for the map. (4 cases)
- `apps/api/src/__tests__/prompts/system.prompt.test.ts`: Charting and Mapping no longer contain "`summary`". (2 cases)
- `apps/api/src/__tests__/tools/builtin-toolpack-schema-parity.test.ts`: unchanged, and must pass (the tool and its mirror both lose the key).
- `apps/api/src/__tests__/services/tools.service.test.ts` prefix budget: passes at the lowered budgets.

### web

- `apps/web/src/modules/D3Widget/__tests__/D3Widget.test.tsx`: a block carrying `summary: "Map of 1,320 cities…"` and 18 rows is described by "Chart: T. 18 rows; fields …", and the stored text appears nowhere. (2 cases)
- `apps/web/src/modules/MapWidget/__tests__/MapWidget.test.tsx`: the same for a map ("Map: T. 18 features in 1 layer (points)…"). (2 cases)
- `apps/web/src/modules/D3Widget/__tests__/D3WidgetGate.test.tsx` and `apps/web/src/modules/MapWidget/__tests__/MapWidgetGate.test.tsx`: the placeholder's description is the derived text. (2 cases)
- Existing tests asserting an agent summary as the caption are updated to the derived text.

**Totals ≈ 22 new or rewritten cases**, minus 3 removed.

## Acceptance criteria

- A new chart or map shows "Chart: {title}. N rows; fields …" or "Map: {title}. N features …" under its title, with N from the data: never a figure the agent wrote.
- A pinned or stored chart or map that carries an old agent-written summary shows the derived caption instead.
- A call to either tool that still sends `summary` draws the chart or map; the stored block has no `summary`.
- Neither tool's description, its core mirror nor the system prompt asks for a summary.
- An inline chart or map result read by the agent carries `rowCount`.
- The prefix budgets for both tools and the stable prompt are lower than before.

## Risks & rollback

- **A model with a cached prompt keeps sending `summary`.** Harmless: Zod strips it (Key decision 3, held by a test).
- **The caption loses the takeaway** ("Seattle is the largest"). Accepted: the agent's reply carries it, and "Show data" holds the values.
- **Rollback** is a revert; stored blocks never lost their `summary`, so the old captions would return with it.

## Files touched

- Edit: `packages/core/src/utils/visual-summary.util.ts`, `packages/core/src/contracts/d3-widget.contract.ts`, `packages/core/src/contracts/map-spec.contract.ts`, `packages/core/src/registries/builtin-toolpacks.ts`, `packages/core/src/content/glossary.util.ts`.
- Edit: `apps/api/src/tools/visualize-d3.tool.ts`, `apps/api/src/tools/visualize-map.tool.ts`, `apps/api/src/prompts/system.prompt.ts`, `apps/api/src/__tests__/services/agent-prefix.budgets.ts`.
- Edit: `apps/web/src/modules/D3Widget/D3Widget.component.tsx`, `D3WidgetGate.component.tsx`, `apps/web/src/modules/MapWidget/MapWidget.component.tsx`, `MapWidgetGate.component.tsx`, the three stories named above.
- Edit tests: the core, api and web test files named in the test plan.
- Edit docs: `apps/web/CLAUDE.md`, `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`.
- New: `release-notes/unreleased/1355-caption-guessed-figures.md`.

## Next step

`docs/CAPTION_GUESSED_FIGURES.plan.md` slices this into about three TDD commits on `fix/1355-caption-guessed-figures`: the web describes every figure from its data and `visualSummary` goes (core, web, with the release note); the tools and mirrors drop `summary`, inline blocks gain `rowCount`, the prompt paragraphs go and the budgets drop (api, core); then the docs.
