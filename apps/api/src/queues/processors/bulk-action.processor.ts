import { UnrecoverableError } from "bullmq";

import type { TypedJobProcessor } from "../jobs.worker.js";

/**
 * Processor for `bulk_action` jobs (#1304).
 *
 * The job type is registered ahead of its runner, and nothing enqueues one
 * yet. A job that arrives anyway fails unrecoverably, so it releases its lock
 * at once rather than retrying.
 */
export const bulkActionProcessor: TypedJobProcessor<"bulk_action"> = async (
  bullJob
) => {
  throw new UnrecoverableError(
    `Bulk action ${bullJob.id} can't run: bulk actions aren't available yet.`
  );
};
