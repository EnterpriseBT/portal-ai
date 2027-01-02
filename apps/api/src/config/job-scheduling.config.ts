import type { JobCapKey } from "@portalai/core/models";

import { environment } from "../environment.js";

/** The job scheduling settings the boot guard checks (#1459). */
interface JobSchedulingConfig {
  JOBS_BULK_WORKER_CONCURRENCY: number;
  JOBS_PER_ORG_CAP_BULK: number;
  JOBS_PER_ORG_CAP_QUERY: number;
  JOBS_PER_ORG_CAP_PIPELINE: number;
  JOB_ORG_DEFER_MS: number;
}

const CAP_SETTING: Record<
  JobCapKey,
  keyof Pick<
    JobSchedulingConfig,
    | "JOBS_PER_ORG_CAP_BULK"
    | "JOBS_PER_ORG_CAP_QUERY"
    | "JOBS_PER_ORG_CAP_PIPELINE"
  >
> = {
  bulk: "JOBS_PER_ORG_CAP_BULK",
  query: "JOBS_PER_ORG_CAP_QUERY",
  pipeline: "JOBS_PER_ORG_CAP_PIPELINE",
};

/**
 * The largest value each job scheduling setting may take (#1515), the
 * Helm chart's bounds (#1508). Past 2147483647 a cap lifts silently. The
 * defer interval stops at an hour: a job held back for its organization's
 * cap keeps its data locks while it waits, and the stranded sweep leaves
 * it alone, so a defer of weeks would hold both for weeks.
 */
const JOB_SETTING_MAX: Record<keyof JobSchedulingConfig, number> = {
  JOBS_BULK_WORKER_CONCURRENCY: 2_147_483_647,
  JOBS_PER_ORG_CAP_BULK: 2_147_483_647,
  JOBS_PER_ORG_CAP_QUERY: 2_147_483_647,
  JOBS_PER_ORG_CAP_PIPELINE: 2_147_483_647,
  JOB_ORG_DEFER_MS: 3_600_000,
};

/**
 * Refuse to boot on a job scheduling setting the workers can't run with
 * (#1459). A bulk worker concurrency of 0, a negative or a fraction would
 * start a worker that takes no jobs; a cap below 1 would admit no job of
 * its kind at all; a defer interval below 1 ms would re-check in a loop.
 * Each also has a ceiling, `JOB_SETTING_MAX` (#1515).
 */
export function assertJobSchedulingConfig(
  config: JobSchedulingConfig = environment
): void {
  for (const name of Object.keys(JOB_SETTING_MAX) as Array<
    keyof JobSchedulingConfig
  >) {
    const value = config[name];
    const max = JOB_SETTING_MAX[name];
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new Error(
        `${name} must be a whole number from 1 to ${max} (got ${String(value)})`
      );
    }
  }
}

/**
 * How many jobs under `capKey` one organization may run at once, across
 * every API process (#1459). The single place a cap is resolved, so a
 * per-organization override would change only this function.
 */
export function orgJobCap(
  capKey: JobCapKey,
  config: JobSchedulingConfig = environment
): number {
  return config[CAP_SETTING[capKey]];
}
