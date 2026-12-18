import type { PortalResultListResponsePayload } from "@portalai/core/contracts";

type PinRow = PortalResultListResponsePayload["portalResults"][number];

/**
 * #1248: whose access a pin's data runs with, as its card names it: a
 * person ("Data as Ana sees it", left off the caller's own pins), a group
 * ("Published as Finance analysts"), or each reader ("Your data"). Text
 * pins hold no data, so they carry none.
 */
export function definerLabel(
  result: Pick<PinRow, "type" | "mode" | "definer" | "viewerIsDefiner">
): string | null {
  if (result.type === "text") return null;
  if (result.mode === "viewer") return "Your data";
  if (!result.definer) return null;
  if (result.mode === "group") {
    return `Published as ${result.definer.displayName}`;
  }
  return result.viewerIsDefiner
    ? null
    : `Data as ${result.definer.displayName} sees it`;
}
