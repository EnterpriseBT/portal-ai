/** #1417: the `application_name` a job's compute transaction carries, so its
 *  cancel watchdog signals that backend only while the compute runs on it.
 *  At most 51 characters, within Postgres's 63. Only hex digits and dashes
 *  come from the id, so it's safe inside a quoted literal. */
export function computeApplicationName(jobId: string): string {
  return `bulk_transform:${jobId.replace(/[^0-9a-fA-F-]/g, "")}`;
}
