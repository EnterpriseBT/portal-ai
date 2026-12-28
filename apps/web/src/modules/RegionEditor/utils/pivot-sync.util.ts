import type { RegionDraft } from "./region-editor.types";
import { isDraftPivoted } from "./region-orientation.util";

/**
 * Extend a region update so the settings that depend on a pivot match the
 * segments it leaves behind: a first pivot gets a default cell-value field,
 * and losing the last one clears the cell-value field and the anchor cell.
 *
 * Validation rejects an anchor on a region with no pivot, where its controls
 * are hidden, so a stale one would block Interpret with no way out (#1466).
 * Run every update that can add or remove a pivot through this.
 */
export function withPivotSync(
  region: RegionDraft,
  updates: Partial<RegionDraft>
): Partial<RegionDraft> {
  const projected: RegionDraft = { ...region, ...updates };
  if (isDraftPivoted(projected)) {
    if (projected.cellValueField) return updates;
    return {
      ...updates,
      cellValueField: { name: "value", nameSource: "user" },
    };
  }
  return {
    ...updates,
    ...(projected.cellValueField && { cellValueField: undefined }),
    ...(projected.axisAnchorCell && { axisAnchorCell: undefined }),
  };
}
