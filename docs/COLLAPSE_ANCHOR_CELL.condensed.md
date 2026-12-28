# Clear a moved anchor cell when the last pivot goes — Condensed design (#1466)

**Issue:** [EnterpriseBT/portal-ai#1466](https://github.com/EnterpriseBT/portal-ai/issues/1466) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Collapsing a crosstab whose anchor cell was moved blocks **Interpret**. The anchor stays on the region, validation says it "only applies to pivoted regions", and the panel has already hidden both that message and the controls that reset it. The user is stuck unless they redraw the region or add a pivot back. The fix is in `apps/web` only.

## Current shape

Paths are under `apps/web/src/modules/RegionEditor/`.

| Piece | Location | Note |
|---|---|---|
| `withPivotSync` | `RegionConfigurationPanel.component.tsx:144` | Clears `cellValueField` when no pivot is left, but not `axisAnchorCell` |
| Panel edits that can remove the last pivot | same file: collapse `:470`, convert `:505`, delete `:592` and `:606` | All four go through `withPivotSync` |
| Resizing a region | `RegionDrawingStep.component.tsx`, `handleBoundsChange` (doc comment at `:281`) | Doesn't use `withPivotSync` |
| `adjustTailSegment` | `utils/adjust-segments-for-bounds.util.ts:21` | Drops tail segments as the region shrinks, so it can drop the only pivot |
| Anchor validation | `utils/region-editor-validation.util.ts:113` | An anchor on a region with no pivot is an error |
| Anchor message and reset | `RegionConfigurationPanel.component.tsx:1277–1311` | Shown only while the region is pivoted |

The ticket covers the collapse. Reading the code found two more ways in: converting or deleting the last pivot segment, and **shrinking the region past its last pivot**. The resize case came from reading, and a test failed on it before the fix.

## Decision — where to clear the anchor

- **A. Clear it in `withPivotSync`, and use that for resizing too.** Every edit that removes the last pivot also removes the settings that depend on one.
- **B. Stop treating it as an error, and ignore the anchor when there is no pivot.** This unblocks Interpret, but the stale anchor is still sent as a hint, and comes back if a pivot is added later.
- **C. Keep showing the message and reset button.** The user would have to clear a setting that no longer applies.

**Decision: A.** It follows what `cellValueField` already does. `withPivotSync` moves to its own util so the panel and the drawing step share one copy, and uses the existing `isDraftPivoted` in place of the panel's `hasAnyPivot`. The validation rule stays as a backstop.

An anchor is kept while any pivot remains, on either axis. Once cleared it isn't restored: adding a pivot back starts from the top-left default.

## Plan — 1 slice

**Files**

- New: `utils/pivot-sync.util.ts` — `withPivotSync`, moved from the panel. With no pivot left, it also sets `axisAnchorCell: undefined` when one was set.
- Edit: `RegionConfigurationPanel.component.tsx` — import it and delete the local copies.
- Edit: `RegionDrawingStep.component.tsx` — pass the `handleBoundsChange` update through it.
- New: `release-notes/unreleased/1466-collapse-anchor-cell.md` — `kind: fix`.

**Tests** (written first; `npm run test:unit` in `apps/web`, these files only)

- New `__tests__/pivot-sync.util.test.ts`: last pivot removed clears the anchor and the cell-value field; a pivot left on either axis keeps both; no anchor set adds no `axisAnchorCell` key; the default cell-value field is still added with a first pivot.
- `__tests__/RegionConfigurationPanel.test.tsx`: collapsing, converting and deleting the last pivot each clear the anchor.
- `__tests__/RegionDrawingStep.test.tsx`: with an anchor set, Interpret still runs after collapsing the crosstab, and after shrinking the region past its only pivot. Shrinking with the pivot kept leaves the anchor alone.

Then type-check, lint, `lint:unused` and `lint:release-notes`. No help or glossary text mentions this, so no other docs change.

## Smoke (against your dev stack)

Use a CSV with a header row, a label column and at least four data columns.

1. [ ] Connectors → Catalog → File Upload. Upload the file, draw a region over all of it, and set it up as a crosstab with a pivot on the **column** axis only. Set the anchor **Row** to the region's second row. **Interpret** is accepted (no region errors).
2. [ ] Go back to the region step and choose **Collapse crosstab (remove column axis)**. The anchor controls disappear and **Interpret** opens the review step.
3. [ ] Repeat step 1, then delete the pivot segment instead of collapsing. **Interpret** works.
4. [ ] Draw a region whose only pivot is the last segment of the row axis, and move the anchor to the region's second row. Shrink the region from the right until that segment is gone. **Interpret** works.
5. [ ] Set up a crosstab with pivots on both axes, move the anchor, then collapse the column axis. The anchor controls stay and keep the value you set.

## Out of scope

- An anchor left outside the region after a resize or move, with a pivot still there. The message and controls stay visible, so the user can fix it.
- Leftover column bindings and header strategy after a collapse. Interpret rebuilds both.
- The `spreadsheet-parsing` package: it accepts an anchor with no pivot.
