/**
 * What a bulk tool's result says when the job it just queued has to wait
 * (#1459): the organization already runs its limit of bulk jobs, and this
 * one starts when that finishes. It leads the result's `message`, beside the
 * `queued` field, so the agent doesn't tell the user the job has started.
 */
export const QUEUED_JOB_MESSAGE =
  "Queued: it starts by itself when your organization's running bulk job finishes.";

/** `message`, led by {@link QUEUED_JOB_MESSAGE} when the job is queued. */
export function withQueuedNote(message: string, queued: boolean): string {
  return queued ? `${QUEUED_JOB_MESSAGE} ${message}` : message;
}
