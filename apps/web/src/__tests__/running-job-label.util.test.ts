import { JobTypeEnum } from "@portalai/core/models";

import {
  jobLockReason,
  jobWaitLine,
  joinRunningJobLabels,
  runningJobLabel,
} from "../utils/running-job-label.util";

describe("joinRunningJobLabels", () => {
  it("joins labels in prose", () => {
    expect(joinRunningJobLabels([{ type: "connector_sync" }])).toBe("Sync");
    expect(
      joinRunningJobLabels([
        { type: "layout_plan_commit" },
        { type: "connector_sync" },
      ])
    ).toBe("Import and Sync");
  });
});

describe("runningJobLabel (#769)", () => {
  it("names every job type, from core's labels", () => {
    for (const type of JobTypeEnum.options) {
      expect(runningJobLabel({ type })).not.toBe(type);
    }
    expect(runningJobLabel({ type: "entity_record_clear" })).toBe(
      "Delete records"
    );
    expect(runningJobLabel({ type: "bulk_geocode" })).toBe("Geocoding");
  });

  it("falls back to the raw type for one it doesn't know", () => {
    expect(runningJobLabel({ type: "future_job" })).toBe("future_job");
  });
});

describe("jobLockReason (#769)", () => {
  const job = (type: string, lockScopes: string[]) => ({
    type,
    lockScopes,
    status: "active",
    startedAt: 1,
    waitingReason: null,
  });

  it("is null when nothing is running", () => {
    expect(jobLockReason([], { kind: "connectorEntity", id: "e1" })).toBeNull();
  });

  it("on an entity page, names this entity or its connector", () => {
    expect(
      jobLockReason([job("revalidation", ["entity:e1"])], {
        kind: "connectorEntity",
        id: "e1",
      })
    ).toBe(
      "Revalidation is running on this entity — try again when it finishes."
    );
    expect(
      jobLockReason([job("connector_sync", ["instance:c1"])], {
        kind: "connectorEntity",
        id: "e1",
      })
    ).toBe("Sync is running on this connector — try again when it finishes.");
  });

  it("on a connector page, says when the job holds one of its entities", () => {
    expect(
      jobLockReason([job("connector_sync", ["instance:c1"])], {
        kind: "connectorInstance",
        id: "c1",
      })
    ).toBe("Sync is running on this connector — try again when it finishes.");
    expect(
      jobLockReason([job("revalidation", ["entity:e1"])], {
        kind: "connectorInstance",
        id: "c1",
      })
    ).toBe(
      "Revalidation is running on one of this connector's entities — try again when it finishes."
    );
  });

  it("on a column-definition page, points at the entities that use it", () => {
    expect(
      jobLockReason([job("bulk_geocode", ["entity:e1"])], {
        kind: "columnDefinition",
        id: "cd1",
      })
    ).toBe(
      "Geocoding is running on an entity that uses this column definition — try again when it finishes."
    );
  });

  // #1459: in the API's 409 words.
  it("says a job that hasn't started is waiting to start", () => {
    const waiting = {
      ...job("bulk_transform", ["entity:e1"]),
      status: "pending",
      startedAt: null,
      waitingReason: "org_limit",
    };
    expect(
      jobLockReason([waiting], { kind: "connectorEntity", id: "e1" })
    ).toBe(
      "Bulk transform is waiting to start on this entity — try again when it finishes."
    );
    // A job no worker has picked up isn't known to be waiting its turn.
    expect(
      jobLockReason([{ ...waiting, waitingReason: null }], {
        kind: "connectorEntity",
        id: "e1",
      })
    ).toBe(
      "Bulk transform is running on this entity — try again when it finishes."
    );
    // One running job among them, and they read as running.
    expect(
      jobLockReason([waiting, job("revalidation", ["entity:e1"])], {
        kind: "connectorEntity",
        id: "e1",
      })
    ).toBe(
      "Bulk transform and Revalidation are running on this entity — try again when they finish."
    );
  });

  it("joins several jobs", () => {
    expect(
      jobLockReason(
        [
          job("layout_plan_commit", ["instance:c1"]),
          job("connector_sync", ["instance:c1"]),
        ],
        { kind: "connectorInstance", id: "c1" }
      )
    ).toBe(
      "Import and Sync are running on this connector — try again when they finish."
    );
  });
});

describe("jobWaitLine (#1459)", () => {
  const pending = { status: "pending", startedAt: null, waitingReason: null };

  it("says why a pending job hasn't started", () => {
    expect(jobWaitLine({ ...pending, waitingReason: "org_limit" })).toBe(
      "Waiting to start: your organization's other job finishes first."
    );
    expect(jobWaitLine(pending)).toBe("Waiting for a free worker.");
    expect(jobWaitLine({ ...pending, startedAt: 1 })).toBe(
      "Retrying after a failed attempt."
    );
  });

  it("is null for a job that isn't pending", () => {
    expect(
      jobWaitLine({ status: "active", startedAt: 1, waitingReason: null })
    ).toBeNull();
  });

  // #1459 code review: a job no worker has picked up in a long time isn't
  // waiting its turn; it may be stranded, and the user can cancel it.
  it("says a job no worker has picked up for a long time may be stuck", () => {
    const now = Date.now();
    expect(jobWaitLine({ ...pending, created: now - 20 * 60_000 }, now)).toBe(
      "Not picked up after 15 minutes, so it may be stuck. Cancel it to release its data."
    );
    expect(jobWaitLine({ ...pending, created: now - 60_000 }, now)).toBe(
      "Waiting for a free worker."
    );
    // A job held back by its organization's limit starts by itself.
    expect(
      jobWaitLine(
        {
          ...pending,
          waitingReason: "org_limit",
          created: now - 60 * 60_000,
        },
        now
      )
    ).toBe("Waiting to start: your organization's other job finishes first.");
  });
});
