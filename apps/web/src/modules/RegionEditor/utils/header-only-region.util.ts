import {
  isDraftCrosstab,
  isDraftPivoted,
  orientationFromDraft,
} from "./region-orientation.util";
import type { RegionDraft } from "./region-editor.types";

/**
 * #1458: a region drawn over only its header row (or header column) has no
 * records, and with fixed bounds it never will: rows added to the source
 * later fall outside it. Geometric only; reads no cells. Pivoted, crosstab
 * and headerless regions are never header-only, and a growing Extent (a
 * records terminator) reads past the bounds, so it isn't either.
 */
export function isHeaderOnlyRegion(draft: RegionDraft): boolean {
  if (draft.recordAxisTerminator) return false;
  if (isDraftPivoted(draft) || isDraftCrosstab(draft)) return false;
  const axes = draft.headerAxes ?? [];
  if (axes.length !== 1) return false;
  const { bounds } = draft;
  const orientation = orientationFromDraft(draft);
  if (orientation === "rows-as-records" && axes[0] === "row") {
    return bounds.endRow === bounds.startRow;
  }
  if (orientation === "columns-as-records" && axes[0] === "column") {
    return bounds.endCol === bounds.startCol;
  }
  return false;
}
