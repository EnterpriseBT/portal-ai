import type { PortalResultListResponsePayload } from "@portalai/core/contracts";
import type { PinDefinerPrincipalType } from "@portalai/core/models";

import { accessName } from "./pin-access.util";
import type { PinDataRefusal } from "./pin-data.util";

type PinRow = PortalResultListResponsePayload["portalResults"][number];

/** Whose access a pin runs with, as its chip shows it. */
export interface PinAccessLabel {
  kind: PinDefinerPrincipalType;
  name: string;
  /** The group was deleted: the pin shows no data. */
  warning: boolean;
}

/**
 * #1248: whose access a pin's data runs with, in the Data access dialog's
 * words: a person ("Ana Ruiz's", or "Yours"), a group ("Finance analysts
 * (group)", or "A deleted group (no data)"), or each viewer. Text pins hold
 * no data, so they carry none. A card leaves the caller's own access off
 * (`includeOwn: false`) to keep the list quiet; the pin's page always says it.
 */
export function pinAccessLabel(
  result: Pick<PinRow, "type" | "mode" | "definer" | "viewerIsDefiner">,
  { includeOwn = false }: { includeOwn?: boolean } = {}
): PinAccessLabel | null {
  if (result.type === "text") return null;
  if (result.mode === "viewer") {
    return {
      kind: "viewer",
      name: accessName({ kind: "viewer", name: null }),
      warning: false,
    };
  }
  if (!result.definer) return null;
  if (result.mode === "user" && result.viewerIsDefiner && !includeOwn) {
    return null;
  }
  const deleted = result.mode === "group" && result.definer.deleted === true;
  return {
    kind: result.mode,
    name: accessName({
      kind: result.mode,
      name: result.definer.displayName,
      isCaller: result.mode === "user" && result.viewerIsDefiner,
      deleted,
    }),
    warning: deleted,
  };
}

/**
 * #1248: a pin as its page should describe it once its data has answered.
 * The data read is newer than the pin's own read, so a group deleted between
 * the two shows in the refusal first: mark the definer deleted then, so the
 * Data access row and dialog agree with the notice without a reload.
 */
export function withDataRefusal<T extends Pick<PinRow, "mode" | "definer">>(
  result: T,
  refusal: PinDataRefusal | null
): T {
  if (
    refusal !== "group-deleted" ||
    result.mode !== "group" ||
    !result.definer ||
    result.definer.deleted
  ) {
    return result;
  }
  return { ...result, definer: { ...result.definer, deleted: true } };
}
