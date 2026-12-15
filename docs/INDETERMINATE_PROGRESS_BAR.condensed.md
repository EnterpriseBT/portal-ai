# Indeterminate progress bar renders empty — Condensed design (#1307)

**Issue:** [EnterpriseBT/portal-ai#1307](https://github.com/EnterpriseBT/portal-ai/issues/1307) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A sync with no known total (any REST API endpoint without `totalCount`) shows a climbing "X records so far" count over an **empty** progress bar: only the track renders, so the sync looks stalled. `Progress`'s `animated` pulse sets `animation` on `.MuiLinearProgress-bar`, which replaces MUI's `indeterminate1/2` keyframes. Those keyframes are the only thing that sizes an indeterminate bar (`width: auto`, `left: 0`, no `right`), so each bar collapses to 0px. Determinate bars size by `transform` and aren't affected. The fix is in one package (`packages/core`); the web callers stay as they are.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Bar pulse (the bug) | `packages/core/src/ui/Progress.tsx:106-114` | `animated` → `"& .MuiLinearProgress-bar": { animation: "pulseGlow …" }`, also applied when `indeterminate` |
| Track shadow pulse | `packages/core/src/ui/Progress.tsx:94-105` | `animation` on the root (track), not on the bars. Harmless, so it stays |
| Variant switch | `packages/core/src/ui/Progress.tsx:73-74` | `indeterminate` → MUI `variant="indeterminate"` (#458) |
| Job card caller | `apps/web/src/components/Job.component.tsx:108-114` | `indeterminate={display.kind === "count"}` + `animated` |
| Sync toast caller | `apps/web/src/components/ConnectorInstanceSyncFeedback.component.tsx:134-144` | same, `color="inherit"` |
| Unit tests | `packages/core/src/__tests__/ui/Progress.test.tsx` | cover the variant and aria. Nothing checks the styles, because jsdom doesn't apply CSS |
| Stories | `packages/core/src/stories/Progress.stories.tsx` | no indeterminate story at all |

## Decision — how to keep a pulse without killing the indeterminate motion

- **A. Skip the bar's `pulseGlow` when `indeterminate`** (`animated && !indeterminate`). The track's shadow pulse still runs, and MUI's sliding segment is already the "working" signal.
- **B. Comma-chain the animations** (`pulseGlow …, indeterminate1 …`). This would re-declare MUI's internal keyframe names, which are emotion-hashed and private, so it breaks on the next MUI bump.
- **C. Put the pulse on a pseudo-element or `filter` on the root.** This means more CSS for a cosmetic effect that the sliding segment already provides.

**Decided: A.** It's the smallest change, it doesn't depend on MUI internals, and an indeterminate bar's own motion already shows the job is active. The pulse exists to make a slow *determinate* bar look alive, which an indeterminate bar doesn't need.

## Plan — one slice

**Files**
- Edit: `packages/core/src/ui/Progress.tsx`: gate the `& .MuiLinearProgress-bar` block on `animated && !indeterminate`, and add a comment saying why (any `animation` on the bar overrides MUI's indeterminate keyframes).
- Edit: `packages/core/src/stories/Progress.stories.tsx`: add `Indeterminate` and `IndeterminateAnimated` stories, so the regression shows up visually (jsdom can't show it).
- New: `release-notes/unreleased/1307-indeterminate-progress-bar.md`: `kind: fix`, e.g. "Syncs that don't know their total size show a moving progress bar again, instead of an empty one."

**Tests** (`packages/core/src/__tests__/ui/Progress.test.tsx`, run with `npm run test:unit -- --testPathPattern Progress` in core)
- `indeterminate` + `animated`: no emitted emotion rule targets `.MuiLinearProgress-bar` with `pulseGlow`. The test reads the CSS text that emotion injected into the document's `<style>` tags. jsdom stores the rules even though it doesn't apply them.
- determinate + `animated`: the `pulseGlow` rule is still emitted, which checks the guard isn't too broad.
- Then `type-check` and `lint` in core.

## Smoke (manual, against your dev stack)

1. Core Storybook (:7006) → Progress → **IndeterminateAnimated**: a segment slides across the track, so the bar is never just an empty track. **Default** with `animated`: the determinate bar still pulses.
2. Sync a REST API connector whose endpoint has no `totalCount` (for example a NASA NeoWs feed with Max pages ≈ 20): the sync toast on the connector page shows "X records so far" with a moving white segment on the filled toast.
3. While that sync runs, open **Jobs**: the job card shows the moving indeterminate bar. The job detail view shows it too.
4. Sync an endpoint *with* `totalCount` (or a file import): the determinate bar fills with a percent label, and it pulses as before.

## Out of scope

- Redesigning the pulse, or making it respect `prefers-reduced-motion` (MUI's own indeterminate motion doesn't either). That would be a separate accessibility ticket if anyone wants it.
- Computing a total for REST API syncs (`rest-api.adapter.ts`). An unknown total is legitimate (#458).
