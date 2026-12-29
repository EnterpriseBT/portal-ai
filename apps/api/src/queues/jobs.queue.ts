import { Queue } from "bullmq";
import type { Job as BullJob } from "bullmq";

import { JOB_QUEUE_CLASS } from "@portalai/core/models";
import type { JobType } from "@portalai/core/models";

import { redisConnection } from "../utils/redis.util.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "jobs-queue" });

export const JOBS_QUEUE_NAME = "async-jobs";

/**
 * #1459: bulk-class jobs (`JOB_QUEUE_CLASS`) run on their own queue and
 * worker, so one organization's long bulk work can never fill the slots
 * syncs, imports and system jobs need.
 */
export const BULK_JOBS_QUEUE_NAME = "bulk-jobs";

const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2000 },
  removeOnComplete: { age: 7 * 24 * 3600 }, // 7 days
  removeOnFail: { age: 30 * 24 * 3600 }, // 30 days
};

let _jobsQueue: Queue | null = null;
let _bulkJobsQueue: Queue | null = null;

function createQueue(name: string): Queue {
  const queue = new Queue(name, {
    connection: redisConnection(),
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  // #391: an unhandled `error` event on the queue's connection crashes the
  // process; log and stay up — the reconciliation sweep repairs job rows.
  queue.on("error", (err) => {
    logger.warn({ err, queue: name }, "Jobs queue error (staying up)");
  });
  return queue;
}

/**
 * Lazily construct the jobs queue.
 *
 * BullMQ's `new Queue()` eagerly opens an ioredis connection. Constructing at
 * module load meant that merely *importing* any module in this graph (e.g. a
 * tool → `jobs.service` → here) opened a Redis socket as a side effect. In
 * unit tests, where no Redis is running, ioredis then armed a reconnect
 * `setTimeout` that kept the event loop alive, so Jest hung after the suite
 * had already passed (#220 — a `--detectOpenHandles` blind spot, since a
 * pending timer is not a "handle"). Deferring construction to first use keeps
 * imports side-effect-free.
 */
export const getJobsQueue = (): Queue => {
  if (!_jobsQueue) _jobsQueue = createQueue(JOBS_QUEUE_NAME);
  return _jobsQueue;
};

const getBulkJobsQueue = (): Queue => {
  if (!_bulkJobsQueue) _bulkJobsQueue = createQueue(BULK_JOBS_QUEUE_NAME);
  return _bulkJobsQueue;
};

/** The queue a job of `type` is added to: its class's (#1459). */
export const queueFor = (type: JobType): Queue =>
  JOB_QUEUE_CLASS[type] === "bulk" ? getBulkJobsQueue() : getJobsQueue();

/**
 * Look a job up on every queue (#1459). A job is normally on its class's
 * queue, but one queued before the bulk queue existed (or by an older task
 * mid-rollout) sits on `async-jobs`, and cancel, the stranded-job sweep and
 * redispatch must still find it. Throws when a queue can't be read: absence
 * must be observed, not assumed.
 */
export const findQueuedJob = async (
  bullJobId: string
): Promise<BullJob | undefined> => {
  for (const queue of [getJobsQueue(), getBulkJobsQueue()]) {
    const job = await queue.getJob(bullJobId);
    if (job) return job;
  }
  return undefined;
};

/** Close the jobs queues' Redis connections, each only if it was ever
 *  constructed. */
export const closeJobsQueue = async (): Promise<void> => {
  const open = [_jobsQueue, _bulkJobsQueue];
  _jobsQueue = null;
  _bulkJobsQueue = null;
  await Promise.all(open.map((queue) => queue?.close()));
};
