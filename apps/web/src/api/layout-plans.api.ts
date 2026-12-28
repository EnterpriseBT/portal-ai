import type {
  LayoutPlanCommitDraftRequestBody,
  LayoutPlanCommitDraftResponsePayload,
  LayoutPlanInterpretDraftRequestBody,
  LayoutPlanInterpretDraftResponsePayload,
} from "@portalai/core/contracts";

import { useAuthMutation, LONG_WRITE_TIMEOUT_MS } from "../utils/api.util";

/**
 * Layout-plan flow of the spreadsheet connector workflows, before a plan is
 * stored. (Edit layout also re-runs `interpret`.)
 *
 * - `interpret` is pure compute server-side — nothing is persisted, nothing
 *   to clean up on abort.
 * - `commit` enqueues the job that writes the plan and its records. A file
 *   upload's commit creates the ConnectorInstance, which a failed job deletes
 *   again (#887); Google Sheets and Excel commit into an existing one.
 */
export const layoutPlans = {
  interpret: () =>
    useAuthMutation<
      LayoutPlanInterpretDraftResponsePayload,
      LayoutPlanInterpretDraftRequestBody
    >({
      url: "/api/layout-plans/interpret",
      timeoutMs: LONG_WRITE_TIMEOUT_MS,
    }),

  commit: () =>
    useAuthMutation<
      LayoutPlanCommitDraftResponsePayload,
      LayoutPlanCommitDraftRequestBody
    >({
      url: "/api/layout-plans/commit",
      timeoutMs: LONG_WRITE_TIMEOUT_MS,
    }),
};
