# Interactive charts and maps by default — Discovery

**Issue:** [EnterpriseBT/portal-ai#1320](https://github.com/EnterpriseBT/portal-ai/issues/1320)

**Why this exists.** A chart from `visualize_d3` or a map from `visualize_map` comes back static unless the user asks for interactivity, so getting tooltips or a filterable legend means asking again and re-rendering. Nothing in the chart codegen prompt mentions interactivity. A map shows click details only when the agent happens to pass `popup.template`. The map widget highlights a feature only when it's picked from "Features in view" (#796), and its legend is display-only.

This is the change that makes the first chart or map a user gets explorable. Charts get it through the codegen prompt: a chart is a generated program, and the sandbox runtime stays as it is. Maps get it in `MapWidget` itself, so every map benefits, old or new.

PRD answers recorded on the issue (2026-12-15):
- Stored charts aren't regenerated; only charts made after this ships are interactive.
- Legend choices last until the view reloads.
- Gradient legends stay display-only.

## The current shape

### Chart codegen (API)

| Piece | Location | Note |
|---|---|---|
| `VISUALIZE_D3_CODEGEN_SYSTEM` | `apps/api/src/prompts/visualize-d3.prompt.ts:16-99` | Sections: RUNTIME CONTRACT (:18), OUTPUT RULES (:39), PROGRESSIVE RENDERING (:46), SIZING & LABELS (:53), COLOUR AND LABELLING (:62), EXAMPLE (:75) |
| "no global other than `api`" | `visualize-d3.prompt.ts:43` | Matters for where interaction state can live |
| Retry loop | `apps/api/src/tools/visualize-d3.tool.ts:61,192-263` | 3 attempts, then a table fallback; colour rejections logged (:246-258) |
| `validateProgram` | `apps/api/src/tools/visualize-d3.validate.ts:48-71` | Rejects only a body that doesn't parse, and colour literals, schemes and interpolators. Never runs the program |
| Prompt pins | `apps/api/src/__tests__/prompts/visualize-d3.prompt.test.ts` | One `describe` per issue (#269, #278, #1022); the example must pass the colour check (:129) |

### Chart sandbox (web, unchanged by this ticket)

| Piece | Location | Note |
|---|---|---|
| The frame | `apps/web/src/modules/D3Widget/D3SandboxFrame.component.tsx:193-197` | `sandbox="allow-scripts"`, titled `<title> (chart)` |
| `renderPass` | `apps/web/src/modules/D3Widget/utils/sandbox-bootstrap.js:191-221` | Runs `root.innerHTML = ""`, then calls the program with `{d3, container, data, params, theme, width, height}`. Runs on every data batch (:277), theme change (:280) and resize (:284), coalesced by rAF |
| `api.theme` | `apps/web/src/modules/D3Widget/utils/sandbox-theme.util.ts:46-66` | `background` (the figure's paper), `text`, fonts, `categorical`, `dashes`, `symbols`. No tooltip or border token |
| Figure wrapper | `apps/web/src/components/VisualFigure.component.tsx:31-89` | `role="figure"`, summary, "Show data" |

So every re-invocation wipes the chart's DOM, any focus inside it and the program's locals. `api.container` is the same element on every call, so it's the one place that survives between calls. The sandbox offers no tooltip, focus or announcement helpers, and no live region.

### Map widget (web)

| Piece | Location | Note |
|---|---|---|
| `MapWidgetUI` / `MapWidget` | `apps/web/src/modules/MapWidget/MapWidget.component.tsx:157` / `:961` | The mount effect (:290-577) rebuilds the whole map when `spec`, `mlLayers` or `layerData` change |
| Spec → MapLibre | `apps/web/src/modules/MapWidget/utils/map-config.util.ts:459-641` | points/cluster → circle, polygons → fill + outline, lines → line, heatmap; tiled layers add an `-agg` fill for server bins (`_agg == 1`, no feature id) |
| Selection styling | `map-config.util.ts:420-445` | `feature-state "selected"` widens stroke and radius via `whenSelected`; zoom expressions are left unhighlighted |
| Highlight colour | `MapWidget.component.tsx:251` | Literal `#ffffff` / `#000000` by mode, not from the theme |
| Hover and click | `MapWidget.component.tsx:522-538` | Hover only changes the cursor. Click opens a text popup (#1016) only when a template is set, and sets no feature-state |
| Keyboard pick (#796) | `MapWidget.component.tsx:582-653` | `handleSelectFeature` sets `selected`, opens a popup, returns focus |
| Colour and legend | `map-config.util.ts:263-400`, legend JSX `MapWidget.component.tsx:833-918` | Categorical (`match` of the first 8, then `other`), step bands, gradient. The legend is inline Box/Typography: swatches with "+N more", or a gradient bar |
| Features in view | `MapFeatureList.component.tsx`, `utils/rendered-features.util.ts:104-141` | Built from `queryRenderedFeatures` on every `idle` (`MapWidget.component.tsx:345-373`), skipping `_agg` bins. A view count is announced through `StatusMessage` (:926) |
| Popup text | `utils/tile-source.util.ts:95-130` | `{{col}}` placeholders, plain text, missing → `⟨col⟩` |
| `popup` contract | `packages/core/src/contracts/map-spec.contract.ts:206-207` | One spec-level `template`; `visualize-map.tool.ts:96-100` rejects unknown columns |

Inline layers are GeoJSON with `generateId: true`. Tiled raw features carry `_fid` (`apps/api/src/services/portal-map-tile.service.ts:708,749`). Both can be filtered client-side with `setFilter`, because `queryRenderedFeatures` honours layer filters. Hidden features therefore drop out of "Features in view" without any change to the list.

### Agent guidance

`### Charting` (`apps/api/src/prompts/system.prompt.ts:345-381`) and `### Mapping` (:382-428) are pack sections under the prefix budget (`apps/api/src/__tests__/services/agent-prefix.budgets.ts`). Mapping says per-call rules live in the tool description (:401-403, ONE_HOME #1232). The ticket keeps the tool descriptions unchanged.

## The design space

### Decision 1 — Where a chart keeps its interaction state

The legend choices have to survive a re-invocation, which wipes the DOM and the program's locals.

- **A. On `api.container`.** The program reads and writes one property on the container (e.g. `api.container.__portal`), which persists across calls. The prompt names it and amends the "no globals" rule to allow it.
- **B. In the DOM via `dataset`.** The same idea as A, but strings only, so a hidden-series set must be serialized.
- **C. A runtime state API** (`api.state`). This is cleaner, but it's a sandbox change, which the ticket rules out.

| | A | B | C |
|---|---|---|---|
| Runtime change | none | none | yes (out of scope) |
| Program complexity | low | serialization | lowest |
| Survives theme/resize redraw | yes | yes | yes |

**Lean: A.** One named property is the least the model has to get right. The prompt pins its name, so every program reads the same place.

### Decision 2 — How chart marks become keyboard-reachable

- **A. Every mark is a tab stop.** Simple, but a 500-point scatter becomes 500 Tab presses before the next control.
- **B. Roving tabindex.** The plot is one tab stop, arrow keys move between marks, and the focused mark shows its tooltip. The focused index is kept in the container state (Decision 1) so focus returns after a redraw.
- **C. No mark focus.** Leave keyboard users the "Show data" table. This fails the acceptance criterion.

**Lean: B.** It's the standard pattern (as with the grid in #794), and it keeps the page's Tab order sane. Each focused mark carries an `aria-label` with its values, which screen readers announce on focus, so there's no need for a live region. Legend toggles are real `<button aria-pressed>`s in the plot's tab order.

### Decision 3 — How the codegen prompt teaches interactivity

- **A. Rules only.** Add a new INTERACTIVITY section of bullets.
- **B. Rules plus an extended example.** The worked example (:75-99) gains a tooltip, roving focus and a legend toggle.
- **C. Rules plus a separate interactive example.**

| | A | B | C |
|---|---|---|---|
| Prompt growth | small | medium | large |
| Model compliance | weakest | strong | strong |
| Risk to the retry rate | longer programs, no model | one model to copy | two models to reconcile |

**Lean: B.** Codegen follows the example more reliably than prose. The example is already a multi-series line chart, so a legend toggle and tooltips fit it directly. The example has to keep passing `validateProgram`, which the existing pin (`visualize-d3.prompt.test.ts:129`) already enforces.

### Decision 4 — Map hover and keyboard highlight

- **A. Reuse `selected` for hover.** Hovering would clobber a keyboard selection.
- **B. A separate `hover` feature-state** on the same paint path. `whenSelected` reads `selected || hover`, and the two are set independently.

**Lean: B.** The highlight colour moves from the literal at `MapWidget.component.tsx:251` to a theme value (`palette.text.primary`, which contrasts in both themes). Aggregated bins and heatmaps get no highlight, since they have no single feature to pick. Click also sets `selected`, so clicking and keyboard inspection look the same.

### Decision 5 — Map legend filtering

- **A. Rebuild with a filtered spec.** This rebuilds the map (mount effect :561-577) and loses the viewport.
- **B. `setFilter` on the live map.** The legend filter is ANDed with each layer's base filter (the `_agg` terms) and re-applied after any rebuild.
- **C. Filter `layerData` in React.** Inline only; tiles can't be filtered this way.

**Lean: B.** It works for inline and tiled layers alike, issues no query and keeps the view.
- **Categorical:** hiding a value filters `!in`. The "+N more" entry becomes an "Other" toggle that hides everything outside the first eight.
- **Step bands:** filter by numeric range.
- **Component:** the legend moves out of the 950-line UI into its own pure `MapLegend.component.tsx`, following the Component File Policy: a new component gets a new file.

### Decision 6 — Making a map's click popup a default

- **A. Prompt only.** Mapping guidance tells the agent to always pass `popup.template`. Whether that happens depends on the model, and maps made before this ship without one.
- **B. A widget fallback.** With no template, the popup and "Features in view" label show the colour-by column and the feature's other non-geometry properties, up to a few.
- **C. Both.** The prompt asks for a template naming the identifying columns, and the widget falls back when there's none.

**Lean: C.** The acceptance criterion ("shows a feature's details when clicked") then holds deterministically, old maps included. The prompt still gets the better, agent-chosen template. The prompt line is one sentence within the Mapping section's budget.

## Tradeoff comparison

|  | State on container | Roving focus | Extended example | `hover` state | `setFilter` | Prompt + fallback |
|---|---|---|---|---|---|---|
| Runtime change | No | No | No | No | No | No |
| Contract change | Prompt only | Prompt only | Prompt only | No | No | No |
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. The codegen prompt gains an INTERACTIVITY section, which applies unless the instruction says otherwise. It covers:
   - tooltips on hover and focus, with `aria-label`ed marks;
   - roving-tabindex keyboard focus, restored after a redraw;
   - highlighting the hovered or focused series, with the others dimmed by opacity;
   - with two or more series, legend entries as `<button aria-pressed>` toggles that rescale the axes and keep one series visible;
   - zoom or brushing only where the chart type calls for it;
   - state kept in one named property on `api.container`. The OUTPUT RULES line at :43 is amended to allow it.
2. The worked example gains tooltips, roving focus and legend toggles, still free of colour literals. Tooltip colours use `api.theme.background` and `api.theme.text`.
3. `### Charting` says the agent needn't ask for interactivity in `instruction`, and should pass on any specific interactivity the user asks for.
4. `### Mapping` says to always pass a `popup.template` naming the feature's identifying columns and its colour-by column, unless the user describes a popup.
5. `MapWidget` gets:
   - a `hover` feature-state for highlighting, alongside `selected`, with a theme colour;
   - a click that also selects the feature;
   - a default popup and label built from the colour-by column and the feature's other non-geometry properties when the spec has no template.
6. A new pure `MapLegend` component renders categorical and step entries as `aria-pressed` toggles, with "+N more" as an "Other" toggle. Filtering is `setFilter` on the live map, ANDed with the base filters and re-applied after a rebuild. Gradient legends stay display-only. At least one entry stays visible.
7. Tests:
   - deterministic prompt pins in `visualize-d3.prompt.test.ts` and `system.prompt.test.ts`;
   - `MapWidget` and `MapLegend` unit tests through the existing maplibre mock, by pointer and keyboard, with axe;
   - `map-config.util` tests for the combined filters.
8. Storybook: a highlighted-feature story and a legend-with-hidden-categories story.
9. Docs:
   - ACR rows 2.1.1, 4.1.2 and 1.4.11 for the new map controls and the chart keyboard path;
   - the glossary's Map Visualization and Visualization Widget entries mention tooltips and legend filtering;
   - a release note (`kind: update`).

## Open questions

1. **Should the map's one-visible-entry rule match the chart's?** The ticket requires it for charts only. Lean: yes. A map with every category hidden looks broken, and one rule is easier to explain.
2. **How is the codegen retry rate measured?** The tool logs colour rejections but not retries in general. Lean: no new telemetry. The spec adds a sample-instruction check to the smoke (a few real chart requests, retries counted from the existing logs) and treats a visible rise as a blocker.
3. **Where does the default popup's list of properties stop?** Lean: the colour-by column first, then up to four other non-geometry, non-internal properties (skipping `_fid`, `_agg` and `_count`) in their stored order.
4. **Does a legend filter's state reset when the spec changes?** Lean: yes. A new spec is a new map, and the PRD keeps choices only until the view reloads.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A because all state is per viewer, client-side and never persisted.
- **Accuracy & auditability:** N/A because nothing is recorded or billed.
- **Failure modes:** a chart program that mishandles interactivity can still throw at runtime. The sandbox already reports that, and "Show data" stays available. Lean: no new handling. The validator stays syntax- and colour-only, since running programs server-side is out of scope.
- **Scale & unbounded growth:** roving focus keeps a large chart to one tab stop. The prompt asks for delegated listeners, not one listener per mark. Map filtering runs on the GPU through layer filters, with no query and no per-feature JS loop. Lean: those two rules are enough.
- **Multi-tenancy:** N/A because no shared state or new endpoint is added.
- **Contract stability:** `MapSpec` is unchanged (the ticket rules out new fields). The `api.container` state property is prompt-only, so a later runtime `api.state` could replace it without breaking stored programs. Lean: name the property so it's greppable.
- **Data lifecycle:** N/A because legend state lasts until a reload, by decision.
- **Cost:** a longer codegen prompt adds input tokens to every chart. Lean: keep the section and the example lean, and record the prompt's length change in the spec.

## What this doesn't decide

- Regenerating stored charts, saving legend choices, gradient range filters: out of scope per the PRD answers.
- New `MapSpec` fields, tool-description changes and sandbox runtime helpers: out of scope per the ticket.
- Running chart programs server-side to validate interactivity: a separate, larger change.

## Next step

`docs/INTERACTIVE_CHARTS_MAPS.spec.md` turns the recommendation into a contract:
- the exact prompt sections and pins;
- `MapLegend`'s props;
- the filter expressions;
- the acceptance criteria.

`docs/INTERACTIVE_CHARTS_MAPS.plan.md` then slices it roughly as:
1. codegen prompt and example, with pins;
2. Charting and Mapping guidance, with pins;
3. map hover highlight and theme colour;
4. default popup;
5. `MapLegend` and filtering;
6. stories, docs and the release note.
