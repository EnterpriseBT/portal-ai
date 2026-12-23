/**
 * The chat message the failures table's Retry button sends (#85 Phase 4,
 * retry-failed-only): the agent reads it and calls transform_entity_records
 * again with a sourceFilter over the failed keys.
 *
 * #1418: a job with no keyField reports record ids as its keys, so the
 * message names the column the keys are values of. A block stored before
 * the column was recorded keeps the old wording.
 */
export function retryFailedMessage(
  content: { jobId: string; sourceKeyColumn?: string },
  failedKeys: string[]
): string {
  const head = `Retry the failed records from job ${content.jobId}. `;
  const column = content.sourceKeyColumn;
  if (!column) {
    return (
      head +
      `The failed source keys are: ${failedKeys.join(", ")}. ` +
      `Call transform_entity_records again with the same expression ` +
      `and a sourceFilter.whereSqlFragment that scopes to these keys.`
    );
  }
  return (
    head +
    `Their keys are values of the source column "${column}": ` +
    `${failedKeys.join(", ")}. ` +
    `Call transform_entity_records again with the same inputs and a ` +
    `sourceFilter.whereSqlFragment of "${column}" IN (...) over these keys.`
  );
}
