import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "queued-job.util" });

/**
 * What a bulk tool's result says when the job it just queued has to wait
 * (#1459): the organization already runs its limit of bulk jobs, and this
 * one starts when that finishes. It leads the result's `message`, beside the
 * `queued` field, so the agent doesn't tell the user the job has started.
 */
const QUEUED_JOB_MESSAGE =
  "Queued: it starts by itself when your organization's running bulk job finishes.";

/** `message`, led by {@link QUEUED_JOB_MESSAGE} when the job is queued. */
export function withQueuedNote(message: string, queued: boolean): string {
  return queued ? `${QUEUED_JOB_MESSAGE} ${message}` : message;
}

/**
 * Whether a job the tool has already queued will wait for its organization's
 * limit, from `check`. The job runs either way, so a failed check reads as
 * not queued (and is logged) rather than turning a started job into the
 * tool's "couldn't start" error.
 */
export async function queuedOrFalse(
  check: () => Promise<boolean>,
  context: { jobId: string; tool: string }
): Promise<boolean> {
  try {
    return await check();
  } catch (err) {
    logger.warn(
      { ...context, err },
      "Queued check failed after the job was queued; reporting it as started"
    );
    return false;
  }
}
