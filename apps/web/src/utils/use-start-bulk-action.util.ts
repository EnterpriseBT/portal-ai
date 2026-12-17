import { useCallback } from "react";

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { BulkActionStartRequest } from "@portalai/core/contracts";
import type { BulkActionResult } from "@portalai/core/models";

import { sdk } from "../api/sdk";
// From keys, not the sdk barrel: tests that mock the sdk keep the real keys.
import { queryKeys } from "../api/keys";
import { sse } from "../api/sse.api";
import { awaitJobCompletion } from "./job-stream.util";
import { useToast } from "./toast.context";
import { serverErrorMessage } from "./permission-denied.util";
import {
  bulkActionResultMessage,
  bulkActionStartedMessage,
} from "./bulk-action-messages.util";

export interface StartBulkActionOptions {
  /** Refreshed as the job starts, so a lock alert shows at once. */
  lockKeys?: QueryKey[];
  /** Refreshed when the job ends: the rows it changed. */
  refreshKeys: QueryKey[];
}

/**
 * #1304: start a bulk action and follow it. The start's toast and its lock
 * refresh go through the call's options, so they land even if the user
 * leaves; when the job ends, a toast reports what changed and what was
 * skipped (with View job), and the changed rows refetch.
 */
export function useStartBulkAction() {
  const mutation = sdk.bulkActions.start();
  const { mutateAsync } = mutation;
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const connect = sse.create();

  const start = useCallback(
    async (req: BulkActionStartRequest, opts: StartBulkActionOptions) => {
      const started = await mutateAsync(req, {
        toast: {
          success: (r) =>
            bulkActionStartedMessage(req.actionId, r.expectedRows),
        },
        invalidate: [queryKeys.jobs.root, ...(opts.lockKeys ?? [])],
      });
      const viewJob = {
        label: "View job",
        onClick: () =>
          navigate({ to: "/jobs/$jobId", params: { jobId: started.jobId } }),
      };
      void awaitJobCompletion(connect, started.jobId)
        .then(({ result }) => {
          const { message, severity } = bulkActionResultMessage(
            req.actionId,
            result as Partial<BulkActionResult> | null
          );
          if (severity === "warning")
            toast.warning(message, { action: viewJob });
          else toast.success(message, { action: viewJob });
        })
        .catch((err: unknown) => {
          toast.error(serverErrorMessage(err, "The bulk action failed"), {
            action: viewJob,
          });
        })
        .finally(() => {
          for (const queryKey of [
            queryKeys.jobs.root,
            ...(opts.lockKeys ?? []),
            ...opts.refreshKeys,
          ]) {
            void queryClient.invalidateQueries({ queryKey });
          }
        });
      return started;
    },
    [mutateAsync, toast, navigate, connect, queryClient]
  );

  return {
    start,
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}
