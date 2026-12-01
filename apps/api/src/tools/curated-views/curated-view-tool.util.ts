import { ZodError } from "zod";

import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import { createLogger } from "../../utils/logger.util.js";
import { ControlPlaneLabels } from "../control-plane-labels.util.js";
import type { PermissionContext } from "../../services/permission.service.js";

const logger = createLogger({ module: "curated-view-tools" });

/** A 403 about the org's plan rather than the caller's permissions. */
const isPlanRefusal = (code: ApiCode): boolean =>
  code.endsWith("_NOT_ENTITLED");

/** A refusal or failure, returned *as a tool result* so the agent relays it. */
export type ViewToolError = { error: { code: ApiCode; message: string } };

/**
 * #645: run a `CuratedViewService` call for a `view_management` tool, so every
 * outcome is a typed tool result the agent can relay, never a throw that ends
 * the turn:
 *
 * - **An unattachable view** (`STATION_ATTACHMENT_NOT_READABLE`, a 403 from
 *   the attach path) becomes `TOOL_TARGET_NOT_FOUND` (#1036).
 * - **A permission 403** is re-thrown. The per-caller tool gate
 *   (`wrapWithPermissionGate`) turns it into `TOOL_PERMISSION_DENIED`, as for
 *   the rbac_management tools.
 * - **A plan 403** (`*_NOT_ENTITLED`, e.g. a SQL filter on a plan without
 *   advanced view filters) keeps its own code, so the agent can tell "your
 *   plan doesn't include this" from "you lack permission" and offer the
 *   structured filter instead.
 * - **404** becomes `TOOL_TARGET_NOT_FOUND`: the view or entity doesn't exist
 *   for this caller (unreadable == absent), the same answer entity tools give.
 * - **Any other 4xx** keeps its own code (`CURATED_VIEW_DUPLICATE_KEY`,
 *   `CURATED_VIEW_FILTER_SQL_NOT_ENTITLED`, …) and message.
 * - **A 5xx or an unexpected error** becomes `failedCode` with a generic
 *   message, logged here; its text never reaches the model (#687 parity).
 */
export async function runViewTool<T>(
  failedCode: ApiCode,
  fn: () => Promise<T>
): Promise<T | ViewToolError> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) {
      // #1036: a view that can't be attached (missing, cross-org or
      // unreadable — one message for all three) doesn't exist for this
      // caller, so it reads as not found, as an unreadable view does
      // everywhere else in this pack.
      if (err.code === ApiCode.STATION_ATTACHMENT_NOT_READABLE) {
        return {
          error: { code: ApiCode.TOOL_TARGET_NOT_FOUND, message: err.message },
        };
      }
      if (err.status === 403 && !isPlanRefusal(err.code)) throw err;
      if (err.status === 404) {
        // The same result the permission gate's `targetNotFound` gives.
        return {
          error: { code: ApiCode.TOOL_TARGET_NOT_FOUND, message: err.message },
        };
      }
      if (err.status !== undefined && err.status < 500) {
        return { error: { code: err.code, message: err.message } };
      }
    }
    // `validate` refused the input. The AI SDK checks the same schema before
    // execute runs (#846), so on the agent path this is defence in depth; a
    // direct call (a test, a future caller) still gets a typed refusal.
    if (err instanceof ZodError) {
      return {
        error: {
          code: ApiCode.CURATED_VIEW_INVALID_PAYLOAD,
          message: err.issues[0]?.message ?? "Invalid input",
        },
      };
    }
    logger.error({ err }, "curated view tool failed");
    return {
      error: {
        code: failedCode,
        message: "The curated view operation failed.",
      },
    };
  }
}

/** #1156: a curated view's link target on a change card. */
export const viewRef = (id: string) => ({ type: "curated_view", id }) as const;

/** How a change card shows a view the caller can't read: no name, no link. */
export const UNREADABLE_VIEW_LABEL = "a view you can't read";

/**
 * #1156: the items for a change card over curated views: named and linked
 * when the caller can read the view, otherwise {@link UNREADABLE_VIEW_LABEL}
 * with no link.
 */
export async function viewCardItems(
  ctx: PermissionContext,
  ids: string[]
): Promise<
  { entityId: string; label: string; ref?: { type: string; id: string } }[]
> {
  const labels = await ControlPlaneLabels.views(ctx, ids);
  return ids.map((id) => {
    const label = labels.get(id);
    return label === undefined
      ? { entityId: id, label: UNREADABLE_VIEW_LABEL }
      : { entityId: id, label, ref: viewRef(id) };
  });
}

/** #1156: the station an attach or detach names as its target. */
export async function stationCardTarget(
  ctx: PermissionContext,
  stationId: string
): Promise<{
  entity: string;
  label: string;
  ref?: { type: string; id: string };
}> {
  const station = await ControlPlaneLabels.resource(
    ctx.organizationId,
    "station",
    stationId
  );
  return { entity: "station", ...station };
}
