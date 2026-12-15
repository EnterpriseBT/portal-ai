# Interactive charts and maps by default — Plan

**A test-first sequence for interactive charts and maps.** It covers:
- the `visualize_d3` codegen prompt's INTERACTIVITY section and example;
- the Charting and Mapping guidance;
- the map legend and filter contract;
- the default popup and click selection;
- `MapLegend` with hover highlighting and legend filtering in `MapWidget`;
- the stories and documentation.

Spec: `docs/INTERACTIVE_CHARTS_MAPS.spec.md`. Discovery: `docs/INTERACTIVE_CHARTS_MAPS.discovery.md`. Issue: #1320.

There are six slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1320-interactive-charts-maps`, in PR #1342**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
```

Each slice:
1. write failing tests;
2. make the smallest change that turns them green;
3. run the focused tests;
4. run `npm run lint && npm run type-check` in each touched package at the boundary;
5. move to the next slice.

Before slice 1, merge `main` into the branch. The branch was cut before #1340 and #1341.

**Sequencing rationale.** The chart half (API prompts) and the map half (web) don't depend on each other, so the charts go first: they're the smaller change, and they carry the release note. The map work runs pure utilities, then the popup wiring, then the new component and filtering, so each widget change sits on utilities that are already tested.
- **Slice 1:** the codegen prompt, the whole chart deliverable. It's the first shipped-source change, so it adds the release note.
- **Slice 2:** the agent guidance in the Charting and Mapping sections, plus the prefix budget.
- **Slice 3:** the map-config legend `match`, `layerIndex`, `legendFilter` and `whenHighlighted`. These are pure; the only widget change keeps the inline legend rendering the moved Other entry.
- **Slice 4:** `featureDetailsText`, then the click popup and selection, which need no legend work.
- **Slice 5:** `MapLegend`, hover highlighting, the theme highlight colour, and legend filtering. It builds on slice 3's contract.
- **Slice 6:** the stories, the ACR and the glossary.

No migration.

---

## Slice 1: the codegen prompt's INTERACTIVITY section and example

This delivers interactive-by-default charts through the codegen prompt (spec §1).

**Files**
- Edit: `apps/api/src/prompts/visualize-d3.prompt.ts`. The OUTPUT RULES exception, the `INTERACTIVITY (DEFAULT)` section (bullets 1–8), the extended bar-chart example, and the `LEGEND TOGGLE PATTERN` snippet.
- Edit: `apps/api/src/__tests__/prompts/visualize-d3.prompt.test.ts`. A new `describe("#1320 interactivity")`.
- New: `release-notes/unreleased/1320-interactive-charts-maps.md` (`kind: update`, the spec §7 sentence).

**Steps**
1. **Tests (spec API, 9 cases).**
   - The section sits between COLOUR and EXAMPLE and applies unless the instruction says otherwise.
   - It names the `__portalChart` state fields, the aria/tabindex/keys/Escape rules, the `aria-pressed`/`aria-disabled` toggles with rescaling, opacity dimming with theme tooltip colours, and the OUTPUT RULES exception.
   - The example and the snippet each pass `validateProgram`, and the example parses with `new Function`.

   Run them; they fail.
2. **Implement** the prompt text. Extract the example and the snippet into exported constants (`D3_EXAMPLE_PROGRAM`, `D3_LEGEND_TOGGLE_SNIPPET`) interpolated into the system prompt, so the tests validate the exact code the model sees. Run the tests; they pass.
3. Run `npm run lint:release-notes`, lint and type-check in `apps/api`. Record the system prompt's length before and after in the commit message (spec, Risks: prompt cost).

**Done when:** the 9 cases pass, the existing #269, #278 and #1022 pins stay green, and `lint:release-notes` passes.

**Risk:** the example must stay free of colour literals. A tooltip border written as a named colour would fail `validateProgram`, so it uses `api.theme.text`.

---

## Slice 2: Charting and Mapping guidance

**Files**
- Edit: `apps/api/src/prompts/system.prompt.ts` (the spec §2 paragraphs).
- Edit: `apps/api/src/__tests__/prompts/system.prompt.test.ts`.
- Edit, only if the guard fails: `apps/api/src/__tests__/services/agent-prefix.budgets.ts` (`PROMPT_CHAR_BUDGETS.stable`: measured size plus 10%, with a `#1320` comment).

**Steps**
1. **Tests (spec API, 2 cases):**
   - Charting says charts are interactive by default and to pass on the user's interactivity;
   - Mapping asks for a `popup.template` with identifying and colour-by columns, unless the user describes one.

   Run them; they fail.
2. **Implement** the two paragraphs. Run `tools.service.test.ts` ("agent prompt prefix budget"), and raise the budget only if it fails. Run the tests; they pass.
3. Lint and type-check in `apps/api`.

**Done when:** both cases pass and the prefix-budget guard is green.

---

## Slice 3: the legend and filter contract in `map-config.util`

This is pure utility work (spec §3), plus the one widget change needed to keep the tree green.

**Files**
- Edit: `apps/web/src/modules/MapWidget/utils/map-config.util.ts`:
  - `LegendEntry.key` and `.match`;
  - `OTHER_LEGEND_KEY`;
  - `layerIndex` on `MapLegend`, and the Other entry inside `entries`;
  - the `layerIndex` parameter on `resolveColorBy`;
  - `legendFilter`;
  - `layerIndex` and `legendFiltered` on `MapLibreLayer`;
  - `HIGHLIGHTED` and `whenHighlighted`.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`. Only the inline legend: render `entries` as given, so the Other entry, now inside `entries`, isn't appended again.
- Edit: `apps/web/src/modules/MapWidget/__tests__/map-config.util.test.ts`, and any `MapWidget.test.tsx` assertion on the old "+N more, listed under…" label.

**Steps**
1. **Tests (spec web map-config, 10 cases):**
   - categorical `match` and keys;
   - the Other entry's `match`, including absent values;
   - step bands (first, middle and last);
   - `legendFilter` with no hidden entries (same reference), with hidden entries and no base, and ANDed with `_agg`;
   - `legendFiltered` on raw layers, colour-by bins and density fills;
   - `layerIndex`;
   - `whenHighlighted` with both states and with zoom expressions.

   Run them; they fail.
2. **Implement.** Update the existing selection tests that name `SELECTED`: `whenHighlighted` keeps today's `selected` behaviour and adds `hover`. Run the tests; they pass.
3. Run `map-config.util`, `MapWidget` and `MapFeatureList` tests, then lint and type-check in `apps/web`.

**Done when:**
- the 10 cases pass;
- `MapWidget` renders the same legend as before, apart from the Other entry's new label;
- nothing yet calls `legendFilter`.

**Risk:** existing tests may assert the exact paint expressions that contain `SELECTED`. Update them to the `HIGHLIGHTED` form, not around it.

---

## Slice 4: `featureDetailsText`, the default popup and click selection

**Files**
- Edit: `apps/web/src/modules/MapWidget/utils/rendered-features.util.ts`. `featureDetailsText` replaces `fallbackLabel`.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`:
  - register the click handler on every layer;
  - open the popup with the template's text, or `featureDetailsText` when there's no template;
  - set `selected` on click, and clear it when the popup closes.
- Edit: `apps/web/src/modules/MapWidget/__tests__/rendered-features.util.test.ts` and `MapWidget.test.tsx`.

**Steps**
1. **Tests:**
   - spec web rendered-features, 4 cases;
   - from the spec's `MapWidget` cases: a click with no template opens a popup with `featureDetailsText`; a click sets `selected`, and closing the popup clears it.

   Run them; they fail.
2. **Implement.** Share one `openFeaturePopup` helper between the click handler and `handleSelectFeature`, so the selection, popup text and close behaviour can't drift. Run the tests; they pass.
3. Lint and type-check in `apps/web`.

**Done when:**
- the 6 cases pass;
- the existing keyboard-pick (#796) and popup-text (#1016) tests stay green;
- a map with no template now shows details on click.

---

## Slice 5: `MapLegend`, hover highlighting and legend filtering

**Files**
- New: `apps/web/src/modules/MapWidget/MapLegend.component.tsx` (`MapLegendUI`, spec §5).
- New: `apps/web/src/modules/MapWidget/__tests__/MapLegend.test.tsx`.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`:
  - the theme highlight colour;
  - `hover` feature-state on `mousemove`/`mouseleave`;
  - `hiddenLegend`, `hiddenLegendRef` and `defaultHiddenLegend`;
  - the `setFilter` effect, and applying the filter on attach;
  - resetting on a spec change;
  - `announceNextIdleRef`;
  - `MapLegendUI` replaces the inline legend.
- Edit: `apps/web/src/modules/MapWidget/__tests__/MapWidget.test.tsx` (the mock's `setFilter = jest.fn()`).
- Edit: `packages/core/src/ui/ThemeProvider.tsx` (`aria-pressed="false"` muting in `a11yComponents()`).

**Steps**
1. **Tests:**
   - spec `MapLegend`, 8 cases, axe included;
   - the remaining `MapWidget` cases: hover set and clear, hover across features, no hover on bins, toggle by click and by keyboard calling `setFilter` and restoring, reset on a spec change, `defaultHiddenLegend` on attach, the highlight colour in both modes, and the in-view announcement after a toggle.

   Run them; they fail.
2. **Implement.** The legend's `GatedButton` gates come from a pure helper in `MapLegend.component.tsx`'s props (`hidden` plus the entries), never a raw `disabled`, to satisfy `action-gate.guard.test.ts`. Run the tests; they pass.
3. Run the `component-axe.guard` and `action-gate.guard` tests in `apps/web`, and the theme tests in `packages/core`. Then lint and type-check in both packages.

**Done when:**
- every spec `MapWidget` and `MapLegend` case passes, and the guards are green;
- the old inline legend JSX is gone.

**Risk:**
- Hover handlers fire often. Set feature-state only when the hovered id changes.
- The filter must also be applied in the attach path, or a rebuild shows hidden features again.

---

## Slice 6: stories and docs

**Files**
- Edit: `apps/web/src/modules/MapWidget/stories/MapWidget.stories.tsx`. `HighlightedFeature` uses a play step that picks the first "Features in view" item; `LegendWithHiddenCategories` uses `defaultHiddenLegend`.
- New: `apps/web/src/modules/MapWidget/stories/MapLegend.stories.tsx`. Stories for: all shown, some hidden, the last visible entry disabled, an Other entry, and a gradient.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (rows 2.1.1, 4.1.2, 1.4.13 and 1.4.11, plus the evaluated build and date).
- Edit: `packages/core/src/content/glossary.util.ts` ("Visualization Widget", "Map Visualization").

**Steps**
1. **Tests:** the `help-findability.test.ts` suite (core) and the glossary-route parity test (web) run against the glossary edits. Add an alias only if a phrasing misses. The glossary-route test is `apps/web/src/__tests__/glossary-routes.util.test.ts`. The stories are checked by `npm run --workspace @portalai/web build-storybook`.
2. **Implement** the edits. Run the tests; they pass.
3. Lint and type-check in `apps/web` and `packages/core`.

**Done when:** the stories render and the docs match the shipped behaviour.

---

## Slice 7: a collapsible "Features in view" list (amended during the adversarial phase)

Spec §6b. The list starts collapsed behind a disclosure button, like "Show data".

**Files**
- Edit: `apps/web/src/modules/MapWidget/MapFeatureList.component.tsx`: `expanded` and `onToggleExpanded` props, the disclosure button, and the list kept with `hidden` when collapsed.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`: `featureListOpen` state, default `false`.
- Edit: `apps/web/src/modules/MapWidget/__tests__/MapFeatureList.test.tsx` and `MapWidget.test.tsx`: the list tests open the list first.
- Edit: `apps/web/src/modules/MapWidget/stories/MapFeatureList.stories.tsx` (collapsed and expanded), and `MapWidget.stories.tsx` where a play step picks an item.
- Edit: the glossary's "Map Visualization" example, the ACR's map keyboard-route wording, `apps/web/CLAUDE.md` → "A map has a keyboard route", and the release note's sentence.

**Steps**
1. **Tests:** collapsed by default with the count in the heading; the button's name, `aria-expanded` and `aria-controls`; pressing it (click, Enter, Space) shows and hides the list; no button when nothing is in view; axe passes collapsed and expanded; in `MapWidget`, picking a feature still opens its details once the list is open. Run; they fail.
2. **Implement** the props, the button and the state. Green.
3. Lint and type-check in `apps/web`; build Storybook.

**Done when:** the list is collapsed on every map until opened, and the #796 keyboard-route tests pass through the button.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Codegen INTERACTIVITY section, example and snippet, release note | 9 prompt cases; `lint:release-notes` |
| 2 | Charting and Mapping guidance | 2 prompt cases; prefix budget guard |
| 3 | Legend `match`, `layerIndex`, `legendFilter`, `whenHighlighted` | 10 util cases; widget tests unchanged |
| 4 | `featureDetailsText`, default popup, click selection | 6 cases; #796 and #1016 tests green |
| 5 | `MapLegend`, hover highlighting, legend filtering, theme muting | about 18 cases; axe and action-gate guards |
| 6 | Stories, ACR, glossary | Help tests; stories build |
| 7 | Collapsible "Features in view" (amended) | list and widget tests; axe; stories build |

## Cross-slice notes

- **Tests only after wiring.** No test is written to fail across a slice boundary. The legend-filtering tests live in slice 5, where `setFilter` is wired, not in slice 3.
- **Doc sync** (CLAUDE.md, "Keeping Documentation in Sync"):
  - The release note lands in slice 1.
  - The ACR and glossary land in slice 6.
  - The tool descriptions and their `builtin-toolpacks.ts` mirrors don't change (out of scope), so no mirror edit is needed.
- **Smoke-only check:** the codegen retry rate is measured at smoke (spec, Key decision 8), not in a unit test.
- **Core ripple:** slice 5 touches `packages/core`'s `ThemeProvider`. Rebuild core before any local walk, since the dev servers run a stale core dist.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice. It begins once you've confirmed this plan.
