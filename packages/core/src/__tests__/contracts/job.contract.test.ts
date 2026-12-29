import {
  JobListRequestQuerySchema,
  JobSnapshotEventSchema,
  JobTargetSchema,
  JobUpdateEventSchema,
} from "../../contracts/job.contract.js";

// #458 — the SSE event schemas carry the structured progress detail so a
// reconnecting client sees the same counts as the live stream.

const baseSnapshot = {
  jobId: "job-1",
  status: "active" as const,
  progress: 40,
  error: null,
  result: null,
  startedAt: 1000,
  completedAt: null,
};

describe("JobSnapshotEventSchema.progressDetail (#458)", () => {
  it("accepts a null progressDetail", () => {
    const result = JobSnapshotEventSchema.safeParse({
      ...baseSnapshot,
      progressDetail: null,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a populated progressDetail", () => {
    const result = JobSnapshotEventSchema.safeParse({
      ...baseSnapshot,
      progressDetail: { processed: 123954, total: 397960 },
    });
    expect(result.success).toBe(true);
  });

  it("accepts an unknown total", () => {
    const result = JobSnapshotEventSchema.safeParse({
      ...baseSnapshot,
      progressDetail: { processed: 123954, total: null },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a snapshot missing progressDetail (required on the snapshot)", () => {
    expect(JobSnapshotEventSchema.safeParse(baseSnapshot).success).toBe(false);
  });
});

describe("JobUpdateEventSchema.progressDetail (#458)", () => {
  const baseUpdate = {
    jobId: "job-1",
    status: "active" as const,
    progress: 40,
    timestamp: 1000,
  };

  it("accepts an update without progressDetail (custom events omit it)", () => {
    expect(JobUpdateEventSchema.safeParse(baseUpdate).success).toBe(true);
  });

  it("accepts an update with progressDetail", () => {
    const result = JobUpdateEventSchema.safeParse({
      ...baseUpdate,
      progressDetail: { processed: 50, total: 200 },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a malformed progressDetail", () => {
    const result = JobUpdateEventSchema.safeParse({
      ...baseUpdate,
      progressDetail: { processed: -1, total: null },
    });
    expect(result.success).toBe(false);
  });
});

describe("job list: mine and include=target (#1083)", () => {
  it("accepts mine=true and leaves it unset by default", () => {
    expect(JobListRequestQuerySchema.parse({ mine: "true" }).mine).toBe("true");
    expect(JobListRequestQuerySchema.parse({}).mine).toBeUndefined();
  });

  it("refuses any other mine", () => {
    expect(JobListRequestQuerySchema.safeParse({ mine: "false" }).success).toBe(
      false
    );
  });

  it("takes an include", () => {
    expect(JobListRequestQuerySchema.parse({ include: "target" }).include).toBe(
      "target"
    );
  });

  it("parses a connector or entity target and refuses another kind", () => {
    expect(
      JobTargetSchema.parse({
        kind: "connector_instance",
        id: "c1",
        name: "CRM",
      })
    ).toEqual({ kind: "connector_instance", id: "c1", name: "CRM" });
    expect(
      JobTargetSchema.safeParse({ kind: "station", id: "s1", name: "x" })
        .success
    ).toBe(false);
  });
});

describe("JobSnapshotEventSchema.waitingReason (#1459)", () => {
  const snapshot = {
    ...baseSnapshot,
    status: "pending" as const,
    progressDetail: null,
  };

  it("accepts a snapshot with or without a waiting reason", () => {
    expect(JobSnapshotEventSchema.safeParse(snapshot).success).toBe(true);
    expect(
      JobSnapshotEventSchema.safeParse({ ...snapshot, waitingReason: null })
        .success
    ).toBe(true);
    expect(
      JobSnapshotEventSchema.parse({ ...snapshot, waitingReason: "org_limit" })
        .waitingReason
    ).toBe("org_limit");
  });
});

describe("JobUpdateEventSchema.waitingReason (#1459)", () => {
  const baseUpdate = {
    jobId: "job-1",
    status: "pending" as const,
    progress: 0,
    timestamp: 1000,
  };

  it("accepts an update without waitingReason", () => {
    expect(JobUpdateEventSchema.safeParse(baseUpdate).success).toBe(true);
  });

  it("accepts org_limit and null, and rejects another reason", () => {
    for (const waitingReason of ["org_limit", null]) {
      expect(
        JobUpdateEventSchema.safeParse({ ...baseUpdate, waitingReason }).success
      ).toBe(true);
    }
    expect(
      JobUpdateEventSchema.safeParse({ ...baseUpdate, waitingReason: "busy" })
        .success
    ).toBe(false);
  });
});
