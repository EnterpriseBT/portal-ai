import { jest, describe, it, expect, beforeEach } from "@jest/globals";

/**
 * Queue routing (#1459). Bulk work runs on its own queue and worker, so a
 * job is added to the queue its type's class names, and a job is looked up
 * on every queue: a job queued under the old routing (before a deploy, or by
 * an older task mid-rollout) must still be found by cancel, the stranded-job
 * sweep and redispatch.
 */

const getJobByQueue = new Map<
  string,
  jest.Mock<(id: string) => Promise<unknown>>
>();

class MockQueue {
  name: string;
  on = jest.fn();
  close = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
  getJob: jest.Mock<(id: string) => Promise<unknown>>;
  constructor(name: string) {
    this.name = name;
    this.getJob = jest.fn<(id: string) => Promise<unknown>>();
    getJobByQueue.set(name, this.getJob);
  }
}

jest.unstable_mockModule("bullmq", () => ({ Queue: MockQueue }));

const {
  queueFor,
  findQueuedJob,
  closeJobsQueue,
  JOBS_QUEUE_NAME,
  BULK_JOBS_QUEUE_NAME,
} = await import("../../queues/jobs.queue.js");

const getJobOn = (name: string) => {
  const getJob = getJobByQueue.get(name);
  if (!getJob) throw new Error(`queue ${name} was never constructed`);
  return getJob;
};

beforeEach(async () => {
  await closeJobsQueue();
  getJobByQueue.clear();
});

describe("queueFor (#1459)", () => {
  it("sends the bulk types to the bulk-jobs queue", () => {
    for (const type of [
      "bulk_transform",
      "bulk_geocode",
      "bulk_action",
    ] as const) {
      expect((queueFor(type) as unknown as MockQueue).name).toBe(
        BULK_JOBS_QUEUE_NAME
      );
    }
  });

  it("sends every other type to the async-jobs queue", () => {
    for (const type of [
      "connector_sync",
      "file_upload_parse",
      "revalidation",
      "entity_data_delete",
      // #1459 code review: an agent turn awaits its query, so a query never
      // queues behind another organization's bulk job.
      "sql_query",
    ] as const) {
      expect((queueFor(type) as unknown as MockQueue).name).toBe(
        JOBS_QUEUE_NAME
      );
    }
  });
});

describe("findQueuedJob (#1459)", () => {
  it("finds a job on the bulk queue when async-jobs doesn't hold it", async () => {
    queueFor("connector_sync");
    queueFor("bulk_transform");
    const entry = { id: "job-1" };
    getJobOn(JOBS_QUEUE_NAME).mockResolvedValue(undefined);
    getJobOn(BULK_JOBS_QUEUE_NAME).mockResolvedValue(entry);

    await expect(findQueuedJob("job-1")).resolves.toBe(entry);
  });

  it("finds a bulk job still on async-jobs, queued before the split", async () => {
    queueFor("connector_sync");
    queueFor("bulk_transform");
    const entry = { id: "job-2" };
    getJobOn(JOBS_QUEUE_NAME).mockResolvedValue(entry);

    await expect(findQueuedJob("job-2")).resolves.toBe(entry);
  });

  it("returns undefined when neither queue holds it", async () => {
    queueFor("connector_sync");
    queueFor("bulk_transform");
    getJobOn(JOBS_QUEUE_NAME).mockResolvedValue(undefined);
    getJobOn(BULK_JOBS_QUEUE_NAME).mockResolvedValue(undefined);

    await expect(findQueuedJob("job-3")).resolves.toBeUndefined();
  });

  it("throws when a queue can't be read: absence must be observed", async () => {
    queueFor("connector_sync");
    queueFor("bulk_transform");
    getJobOn(JOBS_QUEUE_NAME).mockResolvedValue(undefined);
    getJobOn(BULK_JOBS_QUEUE_NAME).mockRejectedValue(new Error("redis down"));

    await expect(findQueuedJob("job-4")).rejects.toThrow("redis down");
  });
});
