# Interactive charts and maps by default — Spec

**Issue:** [EnterpriseBT/portal-ai#1320](https://github.com/EnterpriseBT/portal-ai/issues/1320) · **Discovery:** `docs/INTERACTIVE_CHARTS_MAPS.discovery.md`

This spec pins the contract for interactive-by-default charts and maps. Charts get it from the `visualize_d3` codegen prompt: tooltips on hover and focus, roving keyboard focus, series highlighting and legend toggles. Maps get it in `MapWidget`: hover and keyboard highlighting, legend filtering and a default click popup. It also covers the agent guidance that goes with both. The D3 sandbox runtime, `MapSpec` and the tool descriptions don't change.

## Key decisions (confirmed 2026-12-15)

1. **Chart state lives on `api.container.__portalChart`**, the one object that survives a re-invocation. The sandbox clears the container's DOM but keeps the element (`sandbox-bootstrap.js:191-221`). The OUTPUT RULES "no globals" line names it as the one exception. The program is fixed when the iframe starts (`init`, `sandbox-bootstrap.js:256-267`), so a new chart is a new iframe and its state starts empty.
2. **Roving tabindex:** the plot is one tab stop, and arrow keys move between marks. The focused mark carries an `aria-label` with its values, which is what's announced. There's no live region.
3. **The worked example gains the interactivity.** It's a single-series bar chart (the discovery wrongly called it a multi-series line chart), so it gains tooltips, roving focus, highlighting and the state object. Legend toggles get a short pattern of their own in the INTERACTIVITY section.
4. **Map highlighting is a `hover` feature-state** beside `selected`, drawn by the same paint path. Its colour is the theme's `palette.text.primary`, replacing the literal at `MapWidget.component.tsx:251`. Aggregate bins and heatmaps get none.
5. **Map legend filtering is `setFilter` on the live map**, ANDed with each layer's base filter. It is re-applied after a rebuild and reset when the spec changes. Gradient legends stay display-only.
6. **One entry always stays visible** in each chart or map legend. On a map, the last visible entry's toggle is a `disable` gate.
7. **Default popup:** the Mapping prompt asks for a `popup.template`. When a spec has none, the click popup and the "Features in view" label both use `featureDetailsText`: the colour-by column first, then up to four other plain, non-internal properties.
8. **The retry rate is checked at smoke**, from the existing codegen logs over a set of real chart requests. A visible rise blocks the merge. There's no new telemetry.
9. **Legend choices last until the view reloads** (PRD). Stored charts aren't regenerated; every map gets the widget behaviour.

## Scope

### In scope
- The `VISUALIZE_D3_CODEGEN_SYSTEM` INTERACTIVITY section, the OUTPUT RULES exception, and the extended example.
- One sentence each in `### Charting` and `### Mapping`.
- `MapWidget`: hover highlighting, selection on click, the default popup, and legend filtering through a new pure `MapLegend` component.
- The `map-config.util.ts` legend and filter contract, and `featureDetailsText` in `rendered-features.util.ts`.
- Tests, stories, the ACR, the glossary and a release note.

### Out of scope
- `MapSpec` fields, tool descriptions and their `builtin-toolpacks.ts` mirrors, and the sandbox runtime (per the ticket).
- Regenerating stored charts, saving legend choices, and gradient range filters (per the PRD).
- Running chart programs server-side to check their interactivity.

## Surface

### 1. `apps/api/src/prompts/visualize-d3.prompt.ts`

**OUTPUT RULES**: the globals line becomes:
> Do not fetch, import, or reference any global other than `api` and standard browser APIs. There is no network access; all data is in api.data. The one thing you may keep between calls is `api.container.__portalChart` (see INTERACTIVITY).

**A new `INTERACTIVITY (DEFAULT)` section**, placed after COLOUR AND LABELLING and before EXAMPLE. Its bullets, in this order:

1. **Applies by default.** These rules apply unless the instruction asks for different interactivity or none. What the instruction asks for replaces or extends them.
2. **State:**
   - Keep interaction state only in `const state = (api.container.__portalChart ||= { hidden: [], focus: 0, focusWithin: false });`.
   - `hidden` holds the names of hidden series, and `focus` is the index of the focused mark.
   - Everything else is rebuilt on every call.
3. **Details:**
   - Every data mark has `role="graphics-symbol"` and an `aria-label` naming its values ("Region: West, Revenue: 1.2M").
   - One tooltip `div` is created inside `api.container` on each call; never append to `document.body`. It's absolutely positioned, with `background: api.theme.background`, `color: api.theme.text` and `border: 1px solid api.theme.text`.
   - The tooltip shows the same text on pointer hover and on keyboard focus. It hides on leave, on blur and on Escape.
4. **Keyboard:**
   - The marks use a roving tabindex: the mark at `state.focus` (clamped) has `tabindex="0"` and all others `-1`.
   - ArrowRight/ArrowDown move to the next mark and ArrowLeft/ArrowUp to the previous; Home and End jump to the first and last.
   - Moving focus updates `state.focus`.
   - `state.focusWithin` follows `focusin`/`focusout` on `api.container`, where a `focusout` whose `relatedTarget` is outside the container clears it. After a redraw, when `state.focusWithin` is set, the mark at `state.focus` is focused again.
5. **Highlighting:**
   - On hover or focus, every mark not in the active series is set to `opacity: 0.25`, and leaving restores them.
   - With one series, the active mark gets `stroke: api.theme.text` instead.
   - Highlighting uses opacity and theme colours only.
6. **Legend toggles (two or more series):**
   - The legend is HTML, beside or below the plot: one `<button type="button" aria-pressed>` per series, holding its swatch and name.
   - Activating a button adds the series to or removes it from `state.hidden`. The program then redraws by calling its own `draw()`, which wraps all the rendering.
   - Axes rescale to the visible series.
   - The only visible series' button gets `aria-disabled="true"` and ignores activation.
   - After a toggle, focus returns to that series' button.
7. **Other interactions:** zoom or brushing only where the chart type calls for it, such as a dense time series, or when the instruction asks.
8. **Listeners:** with many marks, attach one delegated listener to the plot group instead of one per mark.

**EXAMPLE**: the bar chart keeps its data, sizing and colours. It gains:
- the `state` line;
- `draw()` wrapping;
- the tooltip `div`;
- `role`/`aria-label`/`tabindex` on each `rect`;
- the arrow-key handler;
- single-series highlighting;
- focus restore.

A second snippet of about 12 lines, `LEGEND TOGGLE PATTERN`, shows the `aria-pressed` button loop and the never-hide-the-last guard. Both must pass `validateProgram` (no colour literals), and the existing pin `visualize-d3.prompt.test.ts:129` extends to both.

`buildCodegenPrompt` doesn't change.

### 2. `apps/api/src/prompts/system.prompt.ts`

- **`### Charting`** gains a fourth paragraph:
  > Charts come back interactive (tooltips, keyboard focus, highlighting, and legend toggles for several series), so don't ask for that in `instruction`. Pass on any interactivity the user does name, such as "let me zoom into a date range" or "no tooltips".
- **`### Mapping`** gains a paragraph after the colouring one:
  > Pass a `popup.template` naming the feature's identifying columns (its name or id) and the column it's coloured by, e.g. `{{name}} · {{zoning}}`, unless the user describes the popup they want.
- **Amended at smoke (fa711bc3e):** the agent drew three maps without a template, because `visualize_map`'s schema called `popup.template` an optional *layer* field. The sentence moved into `visualize_map`'s description and its `builtin-toolpacks.ts` mirror, the schema now describes `popup` as the spec-level field it is, and the Mapping paragraph is gone. One rule, in the tool, per `apps/api/CLAUDE.md` → "Agent Prompt Prefix".
- **Budget:** `PROMPT_CHAR_BUDGETS.stable` (`apps/api/src/__tests__/services/agent-prefix.budgets.ts:104`) rises only if the guard fails. If it does, the new value is the measured size plus 10%, with a `#1320` comment.

### 3. `apps/web/src/modules/MapWidget/utils/map-config.util.ts`

```ts
export interface LegendEntry {
  label: string;
  color: string;
  /** Stable within its legend: the value's string, or OTHER_LEGEND_KEY. */
  key: string;
  /** A MapLibre filter expression true for exactly the features drawn in
   *  this entry's colour. */
  match: unknown[];
}
export const OTHER_LEGEND_KEY = "__other";

export type MapLegend =
  | { kind: "swatches"; layerIndex: number; column: string;
      entries: LegendEntry[];
      /** Values past the last categorical colour; `entries` then ends with
       *  the OTHER_LEGEND_KEY entry, drawn in `other`. */
      more: number }
  | { kind: "gradient"; layerIndex: number; column: string;
      min: number; max: number; stops: GradientStop[] };
```

`resolveColorBy(colorBy, rows, colours, layerIndex)` builds each entry's `match`:

| Kind | Entry | `match` |
|---|---|---|
| Categorical | value `v` | `["==", ["get", col], v]` |
| Categorical | Other (`more > 0`) | `["!", ["in", ["get", col], ["literal", shown]]]`, which also matches an absent value |
| Step | band `i` of `n` | `["all", ["has", col], …bounds]`, where the bounds are `[">=", ["to-number", ["get", col], 0], sorted[i]]` when `i > 0`, and `["<", …, sorted[i+1]]` when `i < n-1` |

The "+N more" entry moves from the widget into `entries`, with the label `Other (N more, listed under Features in view)`.

```ts
/** A layer's filter with the hidden legend entries removed. */
export function legendFilter(
  base: unknown[] | undefined,
  hidden: readonly unknown[][]
): unknown[] | undefined;
// hidden.length === 0 → base (unchanged, same reference)
// otherwise → ["all", ...(base ? [base] : []), ["!", ["any", ...hidden]]]
```

`MapLibreLayer` gains `layerIndex: number` and `legendFiltered: boolean`. It's true for raw layers, and for the `-agg` fill when the fill is coloured by `colorBy`. It's false for a density fill, whose bins carry no colour-by value.

The highlight: `SELECTED` becomes `HIGHLIGHTED = ["any", ["boolean", ["feature-state", "selected"], false], ["boolean", ["feature-state", "hover"], false]]`, and `whenSelected` is renamed `whenHighlighted` with the same zoom rule.

`buildLegend` passes each layer's index through.

### 4. `apps/web/src/modules/MapWidget/utils/rendered-features.util.ts`

```ts
/** A feature's details when the spec has no popup template (#1320): the
 *  colour-by column first, then up to four other plain properties whose names
 *  don't start with "_", as "name: value" joined by ", ". */
export function featureDetailsText(
  props: Record<string, unknown>,
  colorBy?: string
): string;
```

This replaces `fallbackLabel`, which listed three fields. `collectRenderedFeatures` uses it when there's no template. Its colour-by suffix then never repeats, because the value is already in the label.

### 5. `apps/web/src/modules/MapWidget/MapLegend.component.tsx` (new, pure UI)

```ts
export interface MapLegendUIProps {
  legends: MapLegend[];
  /** layerIndex → hidden entry keys. */
  hidden: Readonly<Record<number, readonly string[]>>;
  onToggle: (layerIndex: number, key: string) => void;
}
export const MapLegendUI: React.FC<MapLegendUIProps>;
```

- **Swatches:** "Colour: {column}" stays as the caption. Each entry renders through `GatedButton` (`variant="text"`, `size="small"`) with `aria-pressed={!hidden}`, the swatch, and the label.
- **The last visible entry** of a legend gets `gate={{ kind: "disable", reason: "At least one category stays shown" }}`. Every other entry gets `allow`.
- **A hidden entry** looks muted through the theme (`aria-pressed="false"` styling in `a11yComponents()`, never an `sx` colour).
- **Gradient:** unchanged, moved here as-is. `data-testid`s keep their names (`map-widget-legend`, `map-widget-legend-swatch`, `map-widget-legend-gradient`), and each entry button adds `map-widget-legend-entry`.

### 6. `apps/web/src/modules/MapWidget/MapWidget.component.tsx`

- **Highlight colour:** `THEME_MAP[mode === "dark" ? "brand.dark" : "brand"].palette.text.primary`, replacing the `#ffffff`/`#000000` literal.
- **Hover:**
  - `m.on("mousemove", l.id, e)` takes `e.features[0]`. When it has an `id` and no `_agg`, the widget sets `{ hover: true }` on `{ source, sourceLayer?, id }` and clears the previous hover target.
  - `mouseleave` clears the hover, along with the cursor as today. The hover target is kept in `hoverTargetRef`.
  - Unlike the existing `selected` path, a hover never opens a popup.
- **Click:**
  - The click handler is registered on every layer, whether or not there's a template.
  - It sets `selected` the way `handleSelectFeature` does, clearing the previous selection, and opens a popup with `popupText(template, props)`, or with `featureDetailsText(props, colorByForLayer[l.id])` when there's no template.
  - Closing the popup clears the selection.
  - A click on an aggregate bin opens nothing, as today: bins have no id and fail the `_agg` check.
- **Legend state:**
  - `const [hiddenLegend, setHiddenLegend] = useState<Record<number, string[]>>(defaultHiddenLegend ?? {})`, reset to `{}` when `spec` changes.
  - A `hiddenLegendRef` mirrors it for the mount effect.
  - **Applying it:** an effect on `[hiddenLegend, mlLayers]` calls `m.setFilter(l.id, legendFilter(l.filter, matches))` for each `legendFiltered` layer, once the layers exist (`m.getLayer(l.id)`). The layer attach in `style.load` applies the ref's current value right after `addLayer`.
  - **Toggling:** a toggle sets `announceNextIdleRef`. The next `idle` then announces the in-view count through the existing `StatusMessage`, as a move does.
- **New optional prop:** `defaultHiddenLegend?: Record<number, string[]>`, the initial hidden entries, for stories and tests.
- **Legend markup:** the inline JSX at lines 833-918 is replaced by `<MapLegendUI legends={legend} hidden={hiddenLegend} onToggle={…} />`.

### 6b. `apps/web/src/modules/MapWidget/MapFeatureList.component.tsx` (amended during the adversarial phase)

- **`MapFeatureListUI` gains** `expanded: boolean` and `onToggleExpanded: () => void`.
- **The heading stays** ("Features in view (N)"), so the count is always visible and the section stays named.
- **A disclosure button** follows the heading: visible text "Show list" / "Hide list", accessible name "Show list of features in view" / "Hide list of features in view" (label in name), `aria-expanded`, and `aria-controls` naming the list.
- **Collapsed,** the list (and its "and N more" row) stays in the DOM with `hidden`, so `aria-controls` always resolves. With no features in view there's no button, only "No features in view."
- **`MapWidget`** holds `featureListOpen` (default `false`) and passes it down. The count announcement (`StatusMessage`) sits outside the list, so it announces whether the list is open or not.
- **Why collapsed by default:** a long list stays out of the way, and a keyboard user meets one tab stop instead of up to 200 (`RENDERED_FEATURE_CAP`).
- **Hidden categories with nothing in view** (amended after the adversarial walk): `hiddenCount?: number` and `onShowAll?: () => void`. The widget passes `hiddenCount` only when, with nothing drawn, a source still has a feature in view (`anyFeatureInBounds` over `querySourceFeatures`, aggregate bins skipped), so panning away from the data offers nothing. With no features in view and `hiddenCount > 0`, the text reads "No features in view. N categories are hidden." ("1 category is") and a "Show all categories" button follows; pressing it clears every hidden legend entry and moves focus to the legend's first entry. A map's categories are fixed when it's drawn, so after its rows change the categories left shown can have none, and this keeps the map recoverable without the legend.
- **Legend keys** (`map-config.util.ts`, same amendment): a value's key is `=` plus the value (`legendValueKey`) and the Other entry's is `other`, so no category can share Other's toggle. An empty value's label is "(empty)" and a whitespace-only one's "(blank)" (`legendValueLabel`).

### 7. Documentation

- **`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`**, with the evaluated build and date updated:
  - 2.1.1: the chart's roving focus and the map legend toggles.
  - 4.1.2: legend toggle buttons with `aria-pressed`, and chart marks named by `aria-label`.
  - 1.4.13: chart tooltips are dismissible with Escape, shown on hover and focus, and stay while hovered or focused.
  - 1.4.11: the highlight colour comes from the theme.
- **`packages/core/src/content/glossary.util.ts`:** "Visualization Widget" (:443) mentions tooltips, keyboard focus and legend toggles; "Map Visualization" (:452) mentions hover highlighting and legend filtering. No FAQ change: `faq.util.ts:453` already calls maps interactive.
- **`release-notes/unreleased/1320-interactive-charts-maps.md`** (`kind: update`):
  > Charts and maps are now interactive from the start: hover or tab through a chart for details, highlight a series, and show or hide series from its legend; on a map, features highlight under the pointer, a click shows their details, and legend categories can be hidden.

## Migration / Seed

None. There's no schema or seed change.

## TDD test plan

Run with `npm run test:unit -- --testPathPattern <file>` in `apps/api`, `apps/web` and `packages/core`. Never call jest directly.

### API (`apps/api`)
- **`src/__tests__/prompts/visualize-d3.prompt.test.ts`**, a new `describe("#1320 interactivity")`:
  - the section exists between COLOUR and EXAMPLE, and says it applies unless the instruction says otherwise;
  - it names `api.container.__portalChart` with `hidden`, `focus` and `focusWithin`;
  - it names `aria-label`, `role="graphics-symbol"`, `tabindex`, the arrow keys, Home/End and Escape;
  - it requires `aria-pressed` buttons, `aria-disabled` on the last visible series, and axis rescaling;
  - it calls for dimming by opacity and tooltip colours from `api.theme`;
  - OUTPUT RULES names the one exception;
  - the example and the legend snippet each pass `validateProgram`;
  - the example parses as a function body.

  That's 9 cases.
- **`src/__tests__/prompts/system.prompt.test.ts`:**
  - Charting says charts are interactive by default and to pass on the user's interactivity;
  - Mapping asks for a `popup.template` with identifying and colour-by columns, unless the user describes one.

  That's 2 cases.
- **`tools.service.test.ts`** ("agent prompt prefix budget") stays green, raising the budget per §2 if needed. No new case.

### Web (`apps/web`)
- **`src/modules/MapWidget/__tests__/map-config.util.test.ts`:**
  - categorical entries' `match` and keys;
  - the Other entry with `more`, and its `match` including absent values;
  - step bands' bounds (first, middle and last);
  - `legendFilter` with no hidden entries (same reference), with hidden entries and no base, and ANDed with the `_agg` base;
  - `legendFiltered` true for raw layers and colour-by bins, false for a density fill;
  - `layerIndex` on legends;
  - `whenHighlighted` reads both states and leaves zoom expressions alone.

  That's 10 cases.
- **`src/modules/MapWidget/__tests__/rendered-features.util.test.ts`:**
  - `featureDetailsText` puts the colour-by column first, takes at most four others, and skips `_` names and objects;
  - the list label without a template uses it and doesn't repeat the colour-by value.

  That's 4 cases.
- **`src/modules/MapWidget/__tests__/MapLegend.test.tsx`** (new):
  - entries are buttons with `aria-pressed`;
  - a click calls `onToggle(layerIndex, key)`;
  - Enter and Space toggle;
  - the last visible entry is `aria-disabled`, describes its reason and doesn't call `onToggle`;
  - the Other entry renders;
  - a gradient renders with no buttons;
  - axe passes with entries shown and with some hidden.

  That's 8 cases.
- **`src/modules/MapWidget/__tests__/MapWidget.test.tsx`**, with the mock gaining `setFilter = jest.fn()`:
  - hover sets `hover` on the feature, and moving between features clears the previous one;
  - leaving clears it;
  - hovering a bin sets nothing;
  - a click with no template opens a popup with `featureDetailsText`;
  - a click sets `selected`, and closing the popup clears it;
  - toggling a legend entry calls `setFilter` with the hidden `match`, and toggling it back restores the base filter;
  - a legend toggle by keyboard does the same;
  - the hidden state resets when the spec changes;
  - `defaultHiddenLegend` is applied on attach;
  - the highlight colour is the theme's `text.primary` in both modes;
  - the in-view count is announced after a toggle.

  That's 12 cases.

### Core (`packages/core`)
- **`src/__tests__/content/help-findability.test.ts`**: the existing suite stays green with the glossary edits. Add an alias only if a phrasing misses. No new case.

**Totals ≈ 45 cases.**

## Acceptance criteria

- [ ] A chart requested with no mention of interactivity has tooltips on hover and keyboard focus and highlights the active series. With two or more series, its legend shows and hides series.
- [ ] A map requested with no mention of interactivity:
  - shows a feature's details when it's clicked or picked from "Features in view", with or without a template;
  - highlights the feature under the pointer or keyboard selection;
  - hides and shows legend categories.
- [ ] Hiding a series or category can be undone, its toggle's state is announced (`aria-pressed`), and at least one entry stays visible on a chart and on a map.
- [ ] Hidden features drop out of "Features in view", and the new count is announced.
- [ ] Interactivity named in the prompt ("let me zoom into a date range", "no tooltips") is honoured over the default.
- [ ] Every default interaction is keyboard-operable, and axe passes for `MapLegend` and `MapWidget`.
- [ ] Generated programs still pass `validateProgram`. At smoke, the codegen retry rate over the smoke's chart requests shows no visible rise from the existing logs.
- [ ] Legend choices reset on reload and when the spec changes. A gradient legend has no toggles.
- [ ] A map's "Features in view" list starts collapsed, with its count in the heading. One press, by mouse or keyboard, shows or hides it, and the button reports its state through `aria-expanded`. (Amended during the adversarial phase.)

## Risks & rollback

- **The codegen retry rate.** Longer, more interactive programs may fail validation or throw more often.
  - **Detected:** at smoke, from the existing codegen logs; at runtime, by the sandbox's error report.
  - **Fails safe:** after three attempts the tool falls back to a table, and "Show data" always stays.
  - **Rollback:** revert the prompt commit. Stored charts are unaffected.
- **Prompt cost.** The codegen system prompt grows by roughly 2–3k characters per chart call. The spec records the measured size in the plan's slice 1.
- **The map filter after a rebuild.** A rebuild re-adds layers without filters, so the attach path applies `hiddenLegendRef`, which is tested. A missed apply would only show everything, which is safe.
- **Tiled filters.** A hidden category's features stay in tiles already loaded, just undrawn. Because no query runs, the hiding is client-side only, as the PRD intends.
- **Rollback overall:** revert the branch. There's no migration or contract change.

## Files touched

- **Edit:**
  - `apps/api/src/prompts/visualize-d3.prompt.ts`
  - `apps/api/src/prompts/system.prompt.ts`
  - `apps/api/src/__tests__/services/agent-prefix.budgets.ts` (only if the budget guard fails)
  - `apps/api/src/__tests__/prompts/visualize-d3.prompt.test.ts`
  - `apps/api/src/__tests__/prompts/system.prompt.test.ts`
  - `apps/web/src/modules/MapWidget/utils/map-config.util.ts`
  - `apps/web/src/modules/MapWidget/utils/rendered-features.util.ts`
  - `apps/web/src/modules/MapWidget/MapWidget.component.tsx`
  - `apps/web/src/modules/MapWidget/MapFeatureList.component.tsx`, its test and stories (amended)
  - `apps/api/src/tools/visualize-map.tool.ts`, its test, and `packages/core/src/registries/builtin-toolpacks.ts` (amended at smoke)
  - `apps/web/src/modules/MapWidget/__tests__/{map-config.util,rendered-features.util,MapWidget}.test.ts(x)`
  - `apps/web/src/modules/MapWidget/stories/MapWidget.stories.tsx` (`HighlightedFeature`, via a play step that picks the first "Features in view" item; `LegendWithHiddenCategories`, via `defaultHiddenLegend`)
  - `packages/core/src/ui/ThemeProvider.tsx` (`aria-pressed="false"` muting in `a11yComponents()`)
  - `packages/core/src/content/glossary.util.ts`
  - `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`
- **New:**
  - `apps/web/src/modules/MapWidget/MapLegend.component.tsx`
  - `apps/web/src/modules/MapWidget/__tests__/MapLegend.test.tsx`
  - `apps/web/src/modules/MapWidget/stories/MapLegend.stories.tsx`
  - `release-notes/unreleased/1320-interactive-charts-maps.md`

## Next step

`docs/INTERACTIVE_CHARTS_MAPS.plan.md` sequences this as six TDD slices on this branch:
1. the codegen prompt and example, with pins;
2. the Charting and Mapping guidance, with pins and the budget;
3. legend `match`, `legendFilter` and `whenHighlighted` in `map-config.util`;
4. `featureDetailsText` and the default popup and click selection;
5. `MapLegend`, hover highlighting and legend filtering in `MapWidget`;
6. stories, theme muting, the ACR, the glossary and the release note.
