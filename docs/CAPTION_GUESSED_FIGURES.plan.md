# Data-derived chart and map captions — Plan

**Implements #1355's fix in four TDD slices: the web describes every chart and map from its data, inline results gain a row count, the tools stop asking for a caption, and the docs follow.**

Spec: `docs/CAPTION_GUESSED_FIGURES.spec.md`. Discovery: `docs/CAPTION_GUESSED_FIGURES.discovery.md`. Issue: #1355. Builds on #796's `deriveVisualSummary` and #1267's count fields.

4 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1355-caption-guessed-figures`** — one fix, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly):

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit
cd apps/web && npm run test:unit
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` at the boundary; (5) next slice. A core change is rebuilt (`npm run --workspace @portalai/core build`) before the web or api run that reads it.

Sequencing rationale:
- **Slice 1** goes first because it fixes what the reader sees, for old and new blocks alike, before anything stops sending a caption.
- **Slice 2** adds the count field before slice 3 removes the caption, so the agent never has a result with neither.
- **Slice 3** is the contract change, landing the tools, their core mirrors and the prompt together, since the parity test holds them in step.
- **Slice 4** is the docs, once the behaviour they describe exists.

---

## Slice 1 — Every figure is described from its data

The chart and map widgets and their placeholders caption every figure with `deriveVisualSummary`, never a stored `summary`. `visualSummary` is deleted.

**Files**

- Edit: `packages/core/src/utils/visual-summary.util.ts` — delete `visualSummary`; update the module comment (spec §1).
- Edit: `apps/web/src/modules/D3Widget/D3Widget.component.tsx`, `D3WidgetGate.component.tsx`, `apps/web/src/modules/MapWidget/MapWidget.component.tsx`, `MapWidgetGate.component.tsx` — call `deriveVisualSummary(toSummaryInput(…))` (spec §8).
- Edit: `apps/web/src/modules/D3Widget/stories/D3Widget.stories.tsx`, `apps/web/src/modules/MapWidget/stories/MapWidget.stories.tsx`, `apps/web/src/stories/VisualFigure.component.stories.tsx` — drop agent-written summaries; show derived text.
- New: `release-notes/unreleased/1355-caption-guessed-figures.md` — `kind: fix`, the sentence from spec §9.

**Steps**

1. **Tests (spec test plan: web, 6 cases; core, −3).**
   - Write them first:
     - `D3Widget.test.tsx` and `MapWidget.test.tsx`: a block carrying `summary: "Map of 1,320 cities…"` with 18 rows is captioned with the derived text, and the stored text appears nowhere.
     - `D3WidgetGate.test.tsx` and `MapWidgetGate.test.tsx`: the placeholder's description is the derived text.
   - In `visual-summary.util.test.ts`, delete the `visualSummary` cases.
   - Update the existing web tests that assert an agent summary as the caption.
   - Run; the new cases fail.
2. **Implement.** Delete `visualSummary`, rebuild core, and switch the four call sites. Green.
3. Lint + type-check in core and web; `npm run lint:release-notes`; build Storybook (`npm run --workspace @portalai/web build-storybook`).

**Done when:** no web source reads a block's `summary`; `grep -rn visualSummary` finds nothing outside the git history; the 6 web cases pass.

**Risk:** a test elsewhere renders a chart with an agent summary and asserts it; the full web run of `D3Widget|MapWidget|VisualFigure|Pin` catches it.

---

## Slice 2 — Inline results carry `rowCount`

New inline chart and map blocks carry `rowCount`, so the agent reads a count on every result.

**Files**

- Edit: `packages/core/src/contracts/d3-widget.contract.ts`, `map-spec.contract.ts` — `rowCount` on the inline schemas; `summary`'s comment (spec §2).
- Edit: `apps/api/src/tools/visualize-d3.tool.ts`, `visualize-map.tool.ts` — `rowCount: rows.length` on the inline block (spec §3, §4).

**Steps**

1. **Tests (spec test plan: core contracts, 4; api, the `rowCount` case in each tool test).**
   - `d3-widget.contract.test.ts` and `map-spec.contract.test.ts`: an inline block with `rowCount` parses and keeps it, and one with a stored `summary` still parses.
   - `visualize-d3.tool.test.ts` and `visualize-map.tool.test.ts`: the inline block's `rowCount` equals `rows.length`.
   - Run; fail.
2. **Implement.** Add the optional field, rebuild core, and set it in both tools. Green.
3. Lint + type-check in core and api.

**Done when:** the 6 cases pass; handle blocks are unchanged.

**Risk:** none; the field is optional and additive.

---

## Slice 3 — The tools stop asking for a caption

`summary` leaves both tools' input, their blocks, the core mirrors and the system prompt; the prefix budgets drop.

**Files**

- Edit: `apps/api/src/tools/visualize-d3.tool.ts`, `visualize-map.tool.ts` — remove `summary` from `InputSchema`, the execute input type and `summaryField` (spec §3, §4).
- Edit: `packages/core/src/registries/builtin-toolpacks.ts` — both mirrors drop the property, `required` entry and example (spec §5).
- Edit: `apps/api/src/prompts/system.prompt.ts` — remove the two paragraphs (spec §6).
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts` — lower `visualize_d3`, `visualize_map` and the stable prompt to measured + 10% (spec §7).

**Steps**

1. **Tests (spec test plan: api, 8 + 2; core, 2).**
   - `visualize-d3.tool.test.ts` and `visualize-map.tool.test.ts` (the latter's "summary (#796)" describe, rewritten):
     - an input without `summary` is valid;
     - an input with `summary` validates, and its block has no `summary`;
     - the description doesn't mention a summary.
   - `system.prompt.test.ts`: Charting and Mapping don't contain "`summary`".
   - `builtin-toolpacks.test.ts`: the #796 describe becomes "no agent-written summary (#1355)".
   - Run; fail.
2. **Implement.** Make the removals in one change, rebuild core, then run the prefix-budget test and lower each budget to its reported size + 10%, rounded up to 50. Green, with `builtin-toolpack-schema-parity.test.ts` unchanged and passing.
3. Lint + type-check in core and api.

**Done when:** the 12 cases, the parity test and the lowered budgets pass; `grep -n summary` in both tool files finds only the stripped-input test comment, if any.

**Risk:** the commit must name each budget's old and new size (`apps/api/CLAUDE.md`, "Agent Prompt Prefix").

---

## Slice 4 — Docs follow

**Files**

- Edit: `apps/web/CLAUDE.md` — the "Charts and maps are figures" bullet (spec §9).
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` — 1.1.1 and the evaluated-build line.
- Edit: `packages/core/src/content/glossary.util.ts:446` — the "Visualization Widget" sentence.

**Steps**

1. **Tests.** Run the core content tests (`npm run test:unit -- --testPathPattern 'glossary|help'`) and the permission-copy guards (`--testPathPattern permission-copy` in api and web), which scan durable docs and content. They should already pass; this slice adds no behaviour.
2. **Edit** the three docs. Rerun. Green.
3. Lint + type-check in core.

**Done when:** no durable doc or help text says the agent writes a chart's or map's summary (`grep -rn "agent must write\|written summary"` finds none).

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Captions from data; `visualSummary` gone; release note | 6 web cases, Storybook builds, `lint:release-notes` |
| 2 | `rowCount` on inline blocks | 6 core/api cases |
| 3 | `summary` out of tools, mirrors, prompt; budgets lowered | 12 cases, parity test, prefix budgets |
| 4 | Docs | Content and copy guards |

## Cross-slice notes

- **Rebuild core** after slices 1–3 before running web or api (`project_core_build_needs_js_extensions`: core is NodeNext; a stale `dist` hides a change).
- **Run the full root build** before pushing slice 1 (`feedback_core_model_change_run_full_build`): deleting `visualSummary` ripples into anything typed against it.
- **The release note lands in slice 1**, the first slice to touch shipped source.
- **Smoke** (after slice 4): a fresh chart and map from data whose name holds a number (the #1320 repro), an old pin with a stored summary, and the agent's reply reading the row count.

## Next step

Implementation begins on `fix/1355-caption-guessed-figures` with slice 1, tests first, once this plan is confirmed.
