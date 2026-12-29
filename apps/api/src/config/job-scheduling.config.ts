import { environment } from "../environment.js";

/** The job scheduling settings the boot guard checks (#1459). */
interface JobSchedulingConfig {
  JOBS_BULK_WORKER_CONCURRENCY: number;
}

/**
 * Refuse to boot on a job scheduling setting the workers can't run with
 * (#1459). A bulk worker concurrency of 0, a negative or a fraction would
 * start a worker that takes no jobs, or that BullMQ rejects only once the
 * first job arrives, so it is refused up front.
 */
export function assertJobSchedulingConfig(
  config: JobSchedulingConfig = environment
): void {
  const concurrency = config.JOBS_BULK_WORKER_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(
      `JOBS_BULK_WORKER_CONCURRENCY must be a whole number of at least 1 (got ${String(concurrency)})`
    );
  }
}
