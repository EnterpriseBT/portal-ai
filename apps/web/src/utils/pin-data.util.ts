import type { ApiError } from "./api.util";

/**
 * #640: why a pin shows no data. Each is a state of the pin, not a failed
 * request, so the UI renders it in place of the block and never retries it.
 *
 * - `not-reexecutable`: the pin has no stored query (pinned before #640).
 * - `access-lost`: its definer can no longer reach the data. Only a caller
 *   who manages the pin is told this.
 * - `group-deleted`: #1248, the group it runs as was deleted. Only a caller
 *   who can choose whose access it runs with (publish) is told this.
 * - `source-deleted`: #1389, the view or entity a pin was made from was
 *   deleted. Every reader is told: the pin names its source to them anyway.
 * - `unavailable`: the same, as every other reader sees it — nothing about
 *   another user's access. A reader of a pin that runs as each viewer with
 *   no view of its data gets this too.
 */
export type PinDataRefusal =
  | "not-reexecutable"
  | "access-lost"
  | "group-deleted"
  | "source-deleted"
  | "unavailable";

const REFUSALS: Record<string, PinDataRefusal> = {
  PORTAL_RESULT_NOT_REEXECUTABLE: "not-reexecutable",
  PORTAL_RESULT_DEFINER_ACCESS_LOST: "access-lost",
  PORTAL_RESULT_DEFINER_GROUP_DELETED: "group-deleted",
  PORTAL_RESULT_SOURCE_DELETED: "source-deleted",
  PORTAL_RESULT_DATA_UNAVAILABLE: "unavailable",
};

export function pinDataRefusal(
  error: Pick<ApiError, "code"> | null | undefined
): PinDataRefusal | null {
  return (error?.code && REFUSALS[error.code]) || null;
}

export function isPinDataRefusal(
  error: Pick<ApiError, "code"> | null | undefined
): boolean {
  return pinDataRefusal(error) !== null;
}
