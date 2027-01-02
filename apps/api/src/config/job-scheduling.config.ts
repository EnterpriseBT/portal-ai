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
 * The largest value any job scheduling setting may take (#1515): the Helm
 * chart's bound (#1508). Past it, a defer interval would hold a job back
 * for good and a cap would lift silently.
 */
const JOB_SETTING_MAX = 2_147_483_647;

/**
 * Refuse to boot on a job scheduling setting the workers can't run with
 * (#1459). A bulk worker concurrency of 0, a negative or a fraction would
 * start a worker that takes no jobs; a cap below 1 would admit no job of
 * its kind at all; a defer interval below 1 ms would re-check in a loop.
 * Each must also be at most 2147483647 (#1515).
 */
export function assertJobSchedulingConfig(
  config: JobSchedulingConfig = environment
): void {
  for (const name of [
    "JOBS_BULK_WORKER_CONCURRENCY",
    "JOBS_PER_ORG_CAP_BULK",
    "JOBS_PER_ORG_CAP_QUERY",
    "JOBS_PER_ORG_CAP_PIPELINE",
    "JOB_ORG_DEFER_MS",
  ] as const) {
    const value = config[name];
    if (!Number.isInteger(value) || value < 1 || value > JOB_SETTING_MAX) {
      throw new Error(
        `${name} must be a whole number from 1 to ${JOB_SETTING_MAX} (got ${String(value)})`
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
