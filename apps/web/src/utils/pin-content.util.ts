import type { PortalResult } from "@portalai/core/models";

import type { PinDataRefusal } from "./pin-data.util";

/**
 * Reconstruct a block that ContentBlockRenderer can handle. A data pin stores
 * its recipe, not rows (#640): its widget renders the live delivery from
 * `portalResults.data`, so it starts from an empty inline binding.
 */
export const toContentBlock = (
  result: Pick<PortalResult, "type" | "content">
): { type: string; content: unknown } => {
  if (result.type === "text") {
    return { type: result.type, content: result.content };
  }
  return { type: result.type, content: { ...result.content, rows: [] } };
};

/** #640: why a pin shows no data, in the words its reader may see. */
export const REFUSAL_NOTICES: Record<
  PinDataRefusal,
  { severity: "info" | "warning"; testId: string; text: string }
> = {
  "not-reexecutable": {
    severity: "warning",
    testId: "pinned-not-reexecutable",
    text: "This pin can't refresh — re-pin it from a new result.",
  },
  "access-lost": {
    severity: "warning",
    testId: "pinned-definer-access-lost",
    text: "The access this pin's data is shown with is gone, so it has no data. Re-run the prompt and pin the new result.",
  },
  "group-deleted": {
    severity: "warning",
    testId: "pinned-definer-group-deleted",
    text: "The group this pin's data is shown as was deleted, so it has no data. Choose whose access it runs with.",
  },
  "source-deleted": {
    severity: "warning",
    testId: "pinned-source-deleted",
    text: "This pin's source was deleted. The pin stays so you can rename or delete it.",
  },
  unavailable: {
    severity: "info",
    testId: "pinned-data-unavailable",
    text: "This pin's data isn't available.",
  },
};
