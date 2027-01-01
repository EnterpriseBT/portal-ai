import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { UnrecoverableError, type Job as BullJob } from "bullmq";

import { classifyBatchOutcome } from "@portalai/core/models";

// ── Mocks (must precede the dynamic import) ──────────────────────────

const mockCountSourceRows = jest
  .fn<() => Promise<number>>()
  .mockResolvedValue(0);
type BatchResult = {
  rowsCommitted: number;
  rows: Array<Record<string, unknown>>;
  lastEntityRecordId?: string;
};
const mockRunBatch = jest
  .fn<(opts: Record<string, unknown>) => Promise<BatchResult>>()
  .mockResolvedValue({ rowsCommitted: 0, rows: [] });
const mockFetchSourceBatch = jest
  .fn<
    (opts: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>
  >()
  .mockResolvedValue([]);
// Resolves to the keys the upsert dropped (#99); the default is a clean batch.
interface UpsertSuccessesArgs {
  targetConnectorEntityId: string;
  organizationId: string;
  jobId: string;
  successes: Array<{ sourceKey: string; value: Record<string, unknown> }>;
  userId: string;
}
const mockUpsertSuccesses = jest
  .fn<
    (args: UpsertSuccessesArgs) => Promise<{
      droppedKeys: string[];
    }>
  >()
  .mockResolvedValue({ droppedKeys: [] });

// #1418: the in-place writer a write to the source entity goes through.
interface UpdateInPlaceArgs {
  connectorEntityId: string;
  organizationId: string;
  jobId: string;
  successes: Array<{ recordId: string; value: Record<string, unknown> }>;
  userId: string;
}
const mockUpdateInPlace = jest
  .fn<
    (args: UpdateInPlaceArgs) => Promise<{
      rowsUpdated: number;
      rowsSkipped: number;
      skippedRecordIds: string[];
      droppedKeys: string[];
    }>
  >()
  .mockImplementation(async (args) => ({
    rowsUpdated: args.successes.length,
    rowsSkipped: 0,
    skippedRecordIds: [],
    droppedKeys: [],
  }));

// #1422: each target's filled and added counts, read when the job ends.
const mockTargetWriteCounts = jest
  .fn<
    (
      organizationId: string,
      jobId: string,
      ids: string[]
    ) => Promise<Map<string, { filled: number; added: number }>>
  >()
  .mockImplementation(
    async (_org, _job, ids) =>
      new Map(ids.map((id) => [id, { filled: 1, added: 0 }]))
  );
// #1422: target labels for the per-target counts on the job result.
const mockTargetLabels = jest
  .fn<(organizationId: string, ids: string[]) => Promise<Map<string, string>>>()
  .mockImplementation(
    async (_org, ids) => new Map(ids.map((id) => [id, `Label ${id}`]))
  );

// #1417: the whole-source path's staging primitives.
class MockCancelledError extends Error {}
const mockComputeStaging = jest
  .fn<
    (opts: Record<string, unknown>) => Promise<{
      stagedRows: number;
      computeMs: number;
    }>
  >()
  .mockResolvedValue({ stagedRows: 0, computeMs: 5 });
const mockReadStagedPage = jest
  .fn<
    (opts: Record<string, unknown>) => Promise<{
      rows: Array<Record<string, unknown>>;
      lastEntityRecordId?: string;
    }>
  >()
  .mockResolvedValue({ rows: [] });
const mockDropStaging = jest
  .fn<(jobId: string) => Promise<void>>()
  .mockResolvedValue(undefined);

// #1441: the fill-by-column primitives.
interface FillByColumnArgs {
  pass: string;
  targetConnectorEntityId: string;
  organizationId: string;
  jobId: string;
  matchIndex: number;
  pgType: "text" | "numeric";
  successes: Array<{ sourceKey: string; value: Record<string, unknown> }>;
  userId: string;
}
const mockBuildMatchTables = jest
  .fn<(opts: Record<string, unknown>) => Promise<void>>()
  .mockResolvedValue(undefined);
const mockFillByColumn = jest
  .fn<
    (args: FillByColumnArgs) => Promise<{
      recordsUpdated: number;
      keysMatched: number;
      keysUnmatched: number;
      droppedKeys: string[];
    }>
  >()
  .mockImplementation(async (args) => ({
    recordsUpdated: args.successes.length,
    keysMatched: args.successes.length,
    keysUnmatched: 0,
    droppedKeys: [],
  }));
const mockUnmatchedSummary = jest
  .fn<
    (
      jobId: string,
      index: number
    ) => Promise<{ count: number; sample: string[] }>
  >()
  .mockResolvedValue({ count: 0, sample: [] });
const mockDropMatchTables = jest
  .fn<(jobId: string) => Promise<void>>()
  .mockResolvedValue(undefined);

jest.unstable_mockModule("../../../services/bulk-transform.service.js", () => ({
  BulkTransformCancelledError: MockCancelledError,
  BulkTransformService: {
    buildMatchTables: mockBuildMatchTables,
    fillByColumn: mockFillByColumn,
    unmatchedSummary: mockUnmatchedSummary,
    dropMatchTables: mockDropMatchTables,
    computeStaging: mockComputeStaging,
    readStagedPage: mockReadStagedPage,
    dropStaging: mockDropStaging,
    updateInPlace: mockUpdateInPlace,
    countSourceRows: mockCountSourceRows,
    runBatch: mockRunBatch,
    // Phase 4 additions — these mocks aren't exercised by the
    // SQL-path tests in this file, but the imports resolve through
    // them at module load.
    fetchSourceBatch: mockFetchSourceBatch,
    upsertSuccesses: mockUpsertSuccesses,
    targetLabels: mockTargetLabels,
    targetWriteCounts: mockTargetWriteCounts,
  },
}));

const mockLookupBulkDispatchable = jest
  .fn<() => Promise<unknown | null>>()
  .mockResolvedValue(null);
jest.unstable_mockModule("../../../services/tools.service.js", () => ({
  ToolService: {
    lookupBulkDispatchable: mockLookupBulkDispatchable,
  },
}));

const mockPublishCustomEvent = jest
  .fn<() => Promise<void>>()
  .mockResolvedValue(undefined);

const mockUpdateProgress = jest
  .fn<(jobId: string, update: Record<string, unknown>) => Promise<void>>()
  .mockResolvedValue(undefined);

// #1417: a cancel shows on the job row; the loops check it every page.
const mockIsJobCancelled = jest
  .fn<(jobId: string) => Promise<boolean>>()
  .mockResolvedValue(false);

// #1417: the compute's cancel watchdog; `fired` is what the test says.
let watchdogFired = false;
const mockWatchdogStop = jest.fn();
const mockWatchdogSetPid = jest.fn();
jest.unstable_mockModule(
  "../../../queues/processors/compute-cancel-watchdog.util.js",
  () => ({
    isJobCancelled: mockIsJobCancelled,
    startCancelWatchdog: jest.fn(() => ({
      setPid: mockWatchdogSetPid,
      fired: () => watchdogFired,
      stop: mockWatchdogStop,
    })),
  })
);

jest.unstable_mockModule("../../../services/job-events.service.js", () => ({
  JobEventsService: {
    updateProgress: mockUpdateProgress,
    publishCustomEvent: mockPublishCustomEvent,
  },
  JobUpdateEventSchema: {},
}));

// #183: the processor commits the job's charge on success. Mock the gate so
// the commit is observable and never touches a real DB.
const mockCommitCharge = jest
  .fn<(...a: unknown[]) => Promise<void>>()
  .mockResolvedValue(undefined);
const mockResolveCallCost = jest
  .fn<() => Promise<number>>()
  .mockResolvedValue(1);
jest.unstable_mockModule("../../../services/cost-gate.service.js", () => ({
  CostGateService: { commitCharge: mockCommitCharge },
  resolveCallCost: mockResolveCallCost,
}));

// #641: the processor resolves its actor through resolveJobActor, which reads
// the job row when the metadata carries no userId. Stand in for the row.
const mockResolveJobActor = jest.fn(
  async (_jobId: string, userId: string | undefined) =>
    userId ?? "job-row-creator"
);
jest.unstable_mockModule(
  "../../../queues/processors/job-actor.util.js",
  () => ({
    resolveJobActor: mockResolveJobActor,
  })
);

const { bulkTransformProcessor } =
  await import("../../../queues/processors/bulk-transform.processor.js");

// ── Helpers ──────────────────────────────────────────────────────────

function makeJob(
  metadata: Record<string, unknown> = {},
  state: "active" | "failed" = "active"
): BullJob {
  return {
    data: {
      jobId: "job-bt-001",
      type: "bulk_transform",
      sourceConnectorEntityId: "ce-source",
      targetConnectorEntityIds: ["ce-target"],
      expression: {
        kind: "sql",
        value: "ST_Area(geometry::geography) / 4047 AS acreage",
        writes: [
          {
            targetConnectorEntityId: "ce-target",
            column: "acreage",
            valueFrom: { kind: "sql_alias", alias: "acreage" },
          },
        ],
      },
      keyField: "parcel_id",
      batchSize: 1000,
      organizationId: "org-1",
      ...metadata,
    },
    getState: jest.fn<() => Promise<string>>().mockResolvedValue(state),
  } as unknown as BullJob;
}

// ── Tests ────────────────────────────────────────────────────────────

describe("bulkTransformProcessor — SQL path (Phase 2 slice 0)", () => {
  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(0);
    mockRunBatch.mockReset().mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
  });

  it("processes a 3-batch SQL job and emits 3 job:batch events with monotonic counters", async () => {
    mockCountSourceRows.mockResolvedValue(3_000);
    const smallRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        __src_key: `r-${i}`,
        c_acreage: i,
      }));
    mockRunBatch
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) });

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsProcessed).toBe(3_000);
    expect(result.recordsFailed).toBe(0);
    expect(mockPublishCustomEvent).toHaveBeenCalledTimes(3);

    const counters = mockPublishCustomEvent.mock.calls.map(
      (call) =>
        (call as unknown as [string, string, { recordsProcessed: number }])[2]
          .recordsProcessed
    );
    expect(counters).toEqual([1_000, 2_000, 3_000]);
  });

  // #1444: the block subscribes after the turn ends; a stream opened mid-run
  // reads the count from the job row, so every batch stores it.
  it("stores each batch's count on the job before its batch event", async () => {
    mockCountSourceRows.mockResolvedValue(3_000);
    const smallRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `r-${i}`, c_acreage: i }));
    mockRunBatch
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) });
    mockUpdateProgress.mockClear();

    await bulkTransformProcessor(makeJob());

    expect(mockUpdateProgress.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ["job-bt-001", { processed: 1_000, total: 3_000 }],
      ["job-bt-001", { processed: 2_000, total: 3_000 }],
      ["job-bt-001", { processed: 3_000, total: 3_000 }],
    ]);
    expect(mockUpdateProgress.mock.invocationCallOrder[0]).toBeLessThan(
      mockPublishCustomEvent.mock.invocationCallOrder[0]!
    );
  });

  // #1444: the count is advisory; a failed write of it never fails a job
  // whose batches committed.
  it("finishes the job when storing a batch's count fails", async () => {
    mockCountSourceRows.mockResolvedValue(2_000);
    const smallRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `r-${i}`, c_acreage: i }));
    mockRunBatch
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) });
    mockUpdateProgress
      .mockClear()
      .mockRejectedValueOnce(new Error("connection reset"));

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsProcessed).toBe(2_000);
    expect(mockPublishCustomEvent).toHaveBeenCalledTimes(2);
  });

  it("#671: threads sourceFilter into the SQL-kind count and every batch read", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 2,
      rows: [{ id: "r-1" }, { id: "r-2" }],
    });

    const result = await bulkTransformProcessor(
      makeJob({ sourceFilter: { whereSqlFragment: "c_amount > 10" } })
    );

    expect(mockCountSourceRows).toHaveBeenCalledWith(
      "ce-source",
      "org-1",
      "c_amount > 10"
    );
    expect(mockRunBatch).toHaveBeenCalledWith(
      expect.objectContaining({ whereSqlFragment: "c_amount > 10" })
    );
    expect(result.recordsProcessed).toBe(2);
  });

  it("#671: pages SQL-kind batches by keyset, handing each batch's last id to the next read", async () => {
    mockCountSourceRows.mockResolvedValue(4);
    mockRunBatch
      .mockResolvedValueOnce({
        rowsCommitted: 2,
        rows: [{ id: "a" }, { id: "b" }],
        lastEntityRecordId: "r-2",
      })
      .mockResolvedValueOnce({
        rowsCommitted: 2,
        rows: [{ id: "c" }, { id: "d" }],
        lastEntityRecordId: "r-4",
      });

    await bulkTransformProcessor(makeJob({ batchSize: 2 }));

    const cursors = mockRunBatch.mock.calls.map(
      (c) => (c[0] as { afterEntityRecordId?: string }).afterEntityRecordId
    );
    expect(cursors).toEqual([undefined, "r-2"]);
    expect(
      mockRunBatch.mock.calls.every((c) => !("offset" in (c[0] as object)))
    ).toBe(true);
  });

  it("#671: a deduped (short) SQL-kind batch doesn't end the job early; an empty page does", async () => {
    mockCountSourceRows.mockResolvedValue(5);
    mockRunBatch
      // A full page of 2 raw rows deduped to 1 by key.
      .mockResolvedValueOnce({
        rowsCommitted: 1,
        rows: [{ id: "a" }],
        lastEntityRecordId: "r-2",
      })
      .mockResolvedValueOnce({
        rowsCommitted: 2,
        rows: [{ id: "b" }, { id: "c" }],
        lastEntityRecordId: "r-4",
      })
      .mockResolvedValueOnce({ rowsCommitted: 0, rows: [] });

    const result = await bulkTransformProcessor(makeJob({ batchSize: 2 }));

    expect(mockRunBatch).toHaveBeenCalledTimes(3);
    expect(result.recordsProcessed).toBe(3);
  });

  it("#671: strips the __cursor framing column like the other framing columns", async () => {
    mockCountSourceRows.mockResolvedValue(1);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 1,
      rows: [
        {
          __src_key: "p-1",
          __source_row: { entity_record_id: "r-1" },
          __cursor: "r-1",
          acreage: 2.5,
        },
      ],
      lastEntityRecordId: "r-1",
    });

    await bulkTransformProcessor(makeJob());

    const payload = (
      mockPublishCustomEvent.mock.calls[0] as unknown as [
        string,
        string,
        { rows?: Array<Record<string, unknown>> },
      ]
    )[2];
    expect(payload.rows).toEqual([{ acreage: 2.5 }]);
  });

  it("#671: without a sourceFilter the SQL-kind count and reads are unfiltered", async () => {
    mockCountSourceRows.mockResolvedValue(1);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 1,
      rows: [{ id: "r" }],
    });

    await bulkTransformProcessor(makeJob());

    expect(mockCountSourceRows).toHaveBeenCalledWith(
      "ce-source",
      "org-1",
      undefined
    );
    expect(mockRunBatch).toHaveBeenCalledWith(
      expect.objectContaining({ whereSqlFragment: undefined })
    );
  });

  it("each emitted event has _eventType = 'batch' and is keyed to the jobId", async () => {
    mockCountSourceRows.mockResolvedValue(1_000);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 1_000,
      rows: [{ __src_key: "r-1", c_acreage: 3.7 }],
    });

    await bulkTransformProcessor(makeJob());

    expect(mockPublishCustomEvent).toHaveBeenCalledWith(
      "job-bt-001",
      "batch",
      expect.objectContaining({
        recordsProcessed: 1_000,
        totalRecords: 1_000,
        failureCount: 0,
      })
    );
  });

  it("includes rows in the SSE event when payload fits BATCH_ROW_PAYLOAD_LIMIT", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 2,
      rows: [
        { id: "r-1", c_acreage: 3.7 },
        { id: "r-2", c_acreage: 5.1 },
      ],
    });

    await bulkTransformProcessor(makeJob({ batchSize: 2 }));

    const evt = (
      mockPublishCustomEvent.mock.calls[0] as unknown as [
        string,
        string,
        { rows?: unknown[] },
      ]
    )[2];
    expect(evt.rows).toEqual([
      { id: "r-1", c_acreage: 3.7 },
      { id: "r-2", c_acreage: 5.1 },
    ]);
  });

  it("omits rows when serialized payload exceeds BATCH_ROW_PAYLOAD_LIMIT", async () => {
    // Build a row whose JSON serializes well past 256 KB.
    const huge = "x".repeat(300_000);
    mockCountSourceRows.mockResolvedValue(1);
    mockRunBatch.mockResolvedValueOnce({
      rowsCommitted: 1,
      rows: [{ id: "r-1", payload: huge }],
    });

    await bulkTransformProcessor(makeJob({ batchSize: 1 }));

    const evt = (
      mockPublishCustomEvent.mock.calls[0] as unknown as [
        string,
        string,
        { rows?: unknown[]; recordsProcessed: number },
      ]
    )[2];
    expect(evt.rows).toBeUndefined();
    // Counters still update — the widget keeps its progress bar
    // moving even when the per-batch row payload is dropped.
    expect(evt.recordsProcessed).toBe(1);
  });

  it("honors cancellation between batches", async () => {
    mockCountSourceRows.mockResolvedValue(3_000);
    const smallRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `r-${i}` }));
    mockRunBatch
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: smallRows(1_000) });

    const job = makeJob();
    let callCount = 0;
    (job.getState as jest.Mock).mockImplementation(async () => {
      callCount++;
      // First two checks return active; the third returns failed
      // (BullMQ's cancellation surfaces as a "failed" state during a
      // discard). Processor should exit before running batch 3.
      return callCount >= 3 ? "failed" : "active";
    });

    const result = await bulkTransformProcessor(job);

    expect(mockRunBatch).toHaveBeenCalledTimes(2);
    expect(result.recordsProcessed).toBe(2_000);
  });

  // #777: neither can be fixed by a retry, and the job locks its target and
  // source entities while it retries, so both fail on the first attempt.
  const toolExpression = {
    kind: "tool",
    ref: "compute_distance_to_nearest_hospital",
    writes: [
      {
        targetConnectorEntityId: "ce-target",
        column: "c_distance_km",
        valueFrom: { kind: "tool_result" },
      },
    ],
  };

  it("fails terminally when the tool isn't bulk-dispatchable", async () => {
    // ToolService.lookupBulkDispatchable mock returns null by default.
    const job = makeJob({ expression: toolExpression, stationId: "st-1" });

    const run = bulkTransformProcessor(job);
    await expect(run).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(run).rejects.toThrow(
      `Tool 'compute_distance_to_nearest_hospital' isn't available for bulk dispatch on this station`
    );
    expect(mockLookupBulkDispatchable).toHaveBeenCalled();
    expect(mockRunBatch).not.toHaveBeenCalled();
  });

  it("fails terminally when the job metadata has no stationId", async () => {
    const run = bulkTransformProcessor(makeJob({ expression: toolExpression }));
    await expect(run).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(run).rejects.toThrow(/missing `stationId`/);
    expect(mockCountSourceRows).not.toHaveBeenCalled();
  });

  it("returns immediately with zero counts when source has no rows", async () => {
    mockCountSourceRows.mockResolvedValue(0);

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsProcessed).toBe(0);
    expect(mockRunBatch).not.toHaveBeenCalled();
    expect(mockPublishCustomEvent).not.toHaveBeenCalled();
  });
});

// ── Slice 4 (#99) — tool-kind multi-write fan-out ───────────────────

describe("bulkTransformProcessor — tool path multi-write (Phase 4 / #99 slice 4)", () => {
  const STATION_ID = "station-001";
  const TARGET_A = "ce-target-a";
  const TARGET_B = "ce-target-b";

  function makeToolJob(
    writes: Array<{
      targetConnectorEntityId: string;
      column: string;
      valueFrom: { kind: string } & Record<string, unknown>;
    }>,
    state: "active" | "failed" = "active"
  ): BullJob {
    return {
      data: {
        jobId: "job-bt-multi",
        type: "bulk_transform",
        sourceConnectorEntityId: "ce-source",
        targetConnectorEntityIds: Array.from(
          new Set(writes.map((w) => w.targetConnectorEntityId))
        ).sort(),
        expression: { kind: "tool", ref: "compute_x", writes },
        keyField: "c_id",
        batchSize: 10,
        organizationId: "org-1",
        stationId: STATION_ID,
        userId: "user-1",
      },
      getState: jest.fn<() => Promise<string>>().mockResolvedValue(state),
    } as unknown as BullJob;
  }

  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(2);
    mockFetchSourceBatch.mockReset().mockResolvedValue([
      { c_id: "p-1", c_name: "Alice" },
      { c_id: "p-2", c_name: "Bob" },
    ]);
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockUpsertSuccesses
      .mockReset()
      // Mirror "successes.length rows committed" — the simplest
      // contract that matches the live SQL.
      .mockImplementation(async (_opts) => ({
        droppedKeys: [],
      }));
    // ToolService.lookupBulkDispatchable returns an executor that
    // emits a `{ km, miles }` per record. The dispatcher (real, not
    // mocked) calls this executor once per source row.
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor: async () => ({ km: 5, miles: 3.1 }),
      metadata: {
        maxConcurrency: 4,
        timeoutMs: 5_000,
        idempotent: true,
      },
    });
  });

  it("#1444: stores each tool-kind batch's count on the job", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockUpdateProgress.mockClear();
    await bulkTransformProcessor(
      makeToolJob([
        {
          targetConnectorEntityId: TARGET_A,
          column: "c_km",
          valueFrom: { kind: "tool_path", path: "km" },
        },
      ])
    );

    expect(mockUpdateProgress).toHaveBeenCalledWith("job-bt-multi", {
      processed: 2,
      total: 2,
    });
  });

  it("#671: the tool-kind count uses the same sourceFilter its batch reads use", async () => {
    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
    ]);
    (job.data as unknown as Record<string, unknown>).sourceFilter = {
      whereSqlFragment: "c_name IS NOT NULL",
    };

    await bulkTransformProcessor(job);

    expect(mockCountSourceRows).toHaveBeenCalledWith(
      "ce-source",
      "org-1",
      "c_name IS NOT NULL"
    );
    expect(mockFetchSourceBatch).toHaveBeenCalledWith(
      expect.objectContaining({ whereSqlFragment: "c_name IS NOT NULL" })
    );
  });

  it("#671: pages tool-kind reads by keyset from the last row's entity_record_id", async () => {
    const pageOf = (from: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        entity_record_id: `r-${String(from + i).padStart(2, "0")}`,
        c_id: `p-${from + i}`,
      }));
    mockCountSourceRows.mockResolvedValue(20);
    mockFetchSourceBatch
      .mockReset()
      .mockResolvedValueOnce(pageOf(0))
      .mockResolvedValueOnce(pageOf(10));
    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
    ]);

    const result = await bulkTransformProcessor(job);

    const cursors = mockFetchSourceBatch.mock.calls.map(
      (c) => (c[0] as { afterEntityRecordId?: string }).afterEntityRecordId
    );
    expect(cursors).toEqual([undefined, "r-09"]);
    expect(result.recordsProcessed).toBe(20);
  });

  // #805: the dispatcher strips U+0000 from tool results; the job reports it.
  it("reports the tool results' NUL-stripped count on the job result, and omits it when clean", async () => {
    const write = [
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_label",
        valueFrom: { kind: "tool_path", path: "label" },
      },
    ];
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({ label: "a\u0000b" }),
      metadata: { maxConcurrency: 4, timeoutMs: 5_000, idempotent: true },
    });
    const dirty = await bulkTransformProcessor(makeToolJob(write));
    expect(dirty.nulStrippedValues).toBe(2);
    const committed = mockUpsertSuccesses.mock.calls[0]![0] as {
      successes: Array<{ value: Record<string, unknown> }>;
    };
    expect(committed.successes[0]!.value).toEqual({ c_label: "ab" });

    const clean = await bulkTransformProcessor(makeToolJob(write));
    expect(clean).not.toHaveProperty("nulStrippedValues");
  });

  it("groups two writes against one target into a single upsertSuccesses call carrying both columns", async () => {
    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_miles",
        valueFrom: { kind: "tool_path", path: "miles" },
      },
    ]);

    const result = await bulkTransformProcessor(job);

    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(1);
    const arg = mockUpsertSuccesses.mock.calls[0][0];
    expect(arg.targetConnectorEntityId).toBe(TARGET_A);
    expect(arg.successes).toHaveLength(2);
    expect(arg.successes[0].value).toEqual({ c_km: 5, c_miles: 3.1 });
    expect(result.recordsProcessed).toBe(2);
    expect(result.recordsFailed).toBe(0);
  });

  // Case 4.2 — two writes against TWO different targets → two
  // upsertSuccesses calls, one per target, each carrying its subset.
  it("fans out per-target writes into separate upsertSuccesses calls", async () => {
    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
      {
        targetConnectorEntityId: TARGET_B,
        column: "c_summary",
        valueFrom: { kind: "tool_result" },
      },
    ]);

    const result = await bulkTransformProcessor(job);

    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(2);
    const callsByTarget = new Map<string, Record<string, unknown>>();
    for (const call of mockUpsertSuccesses.mock.calls) {
      const arg = call[0];
      callsByTarget.set(arg.targetConnectorEntityId, arg.successes[0].value);
    }
    expect(callsByTarget.get(TARGET_A)).toEqual({ c_km: 5 });
    expect(callsByTarget.get(TARGET_B)).toEqual({
      c_summary: { km: 5, miles: 3.1 },
    });
    expect(result.recordsProcessed).toBe(2);
    expect(result.recordsFailed).toBe(0);
  });

  // Case 4.3 — target B's upsertSuccesses rejects; target A still
  // commits; failures carry `{ targetConnectorEntityId, column }`.
  it("isolates per-target failures — target A commits, target B's failure surfaces in partialFailures", async () => {
    mockUpsertSuccesses.mockImplementation(async (opts) => {
      if (opts.targetConnectorEntityId === TARGET_B) {
        throw new Error("target B exploded");
      }
      return {
        droppedKeys: [],
      };
    });

    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
      {
        targetConnectorEntityId: TARGET_B,
        column: "c_summary",
        valueFrom: { kind: "tool_result" },
      },
    ]);

    const result = await bulkTransformProcessor(job);

    // Both target calls were attempted.
    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(2);
    // recordsProcessed counts each dispatched record once (both
    // targets are part of the same pipeline; the source record
    // completed).
    expect(result.recordsProcessed).toBe(2);
    // Two failures — one per source key against target B.
    expect(result.partialFailures).toHaveLength(2);
    for (const f of result.partialFailures!) {
      expect(f.targetConnectorEntityId).toBe(TARGET_B);
      expect(f.column).toBe("c_summary");
      expect(f.error.message).toContain("target B exploded");
    }
  });

  // Bloat-control (#99 follow-up): drizzle wraps PG errors in
  // DrizzleQueryError whose .message is a giant SQL+params dump.
  // The processor should persist the .cause's short PG message
  // instead, so the result row stays a sensible size.
  it("uses the PG cause's short message, not the drizzle wrapper's SQL+params dump", async () => {
    const drizzleErr = new Error(
      "Failed query: WITH input_rows ... massive sql text ...\nparams: ..."
    );
    (drizzleErr as Error & { cause?: unknown }).cause = Object.assign(
      new Error('invalid input syntax for type numeric: "hello"'),
      { code: "22P02" }
    );
    mockUpsertSuccesses.mockImplementation(async () => {
      throw drizzleErr;
    });

    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
    ]);

    const result = await bulkTransformProcessor(job);

    expect(result.partialFailures).toHaveLength(2);
    for (const f of result.partialFailures!) {
      // Short, includes the PG code prefix + the cause's message.
      expect(f.error.message).toBe(
        '22P02: invalid input syntax for type numeric: "hello"'
      );
      expect(f.error.message).not.toContain("Failed query:");
      expect(f.error.message).not.toContain("WITH input_rows");
    }
  });

  // Bloat-control (#99 follow-up): even with the short-message fix,
  // a pathological run (every record fails for the same reason) can
  // pile up tens of thousands of entries. Cap at MAX_PARTIAL_FAILURES
  // and surface the omitted count.
  it("caps partialFailures[] to bound the result row size", async () => {
    // Generate a batch larger than the cap by setting the fixture's
    // batch size + source count high enough.
    const manyRows = Array.from({ length: 150 }, (_, i) => ({
      c_id: `p-${i}`,
      c_name: `n-${i}`,
    }));
    mockCountSourceRows.mockResolvedValue(manyRows.length);
    mockFetchSourceBatch.mockResolvedValue(manyRows);
    mockUpsertSuccesses.mockImplementation(async () => {
      throw new Error("everything explodes");
    });

    const job = makeToolJob([
      {
        targetConnectorEntityId: TARGET_A,
        column: "c_km",
        valueFrom: { kind: "tool_path", path: "km" },
      },
    ]);
    // Override the job's batchSize to fit all rows in one batch.
    (job.data as Record<string, unknown>).batchSize = 200;

    const result = await bulkTransformProcessor(job);

    expect(result.recordsFailed).toBe(150);
    // Array capped at the per-job ceiling.
    expect(result.partialFailures).toHaveLength(100);
    // Tail is summarized as a count.
    expect(result.partialFailuresOmitted).toBe(50);
  });
});

// ── #183 — charge the job's units on success, nothing on failure ─────

describe("bulkTransformProcessor — charge on job success (#183)", () => {
  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(0);
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue(null);
    mockCommitCharge.mockReset().mockResolvedValue(undefined);
    mockResolveCallCost.mockReset().mockResolvedValue(1);
  });

  it("commits one expensive unit when the job completes successfully", async () => {
    // SQL path, 0 source rows → the job succeeds trivially and still charges
    // (the run completed; failed calls are what go free, not empty ones).
    await bulkTransformProcessor(makeJob({ userId: "user-1" }));

    expect(mockCommitCharge).toHaveBeenCalledTimes(1);
    expect(mockCommitCharge).toHaveBeenCalledWith({
      organizationId: "org-1",
      costClass: "expensive",
      units: 1,
      actor: { userId: "user-1" },
      // #179 ledger context — metadata carries neither stationId nor
      // portalId here, so the fallbacks apply.
      toolName: "transform_entity_records",
      toolCallId: "job:job-bt-001",
      stationId: "",
      portalId: null,
    });
  });

  // #641: a job enqueued without a userId acts as its row's creator, never
  // the phantom "SYSTEM".
  it("charges the job row's creator when the metadata has no userId (#641)", async () => {
    await bulkTransformProcessor(makeJob({}));

    expect(mockResolveJobActor).toHaveBeenCalledWith("job-bt-001", undefined);
    expect(mockCommitCharge).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { userId: "job-row-creator" } })
    );
  });

  // case 13 (#179) — the deferred charge threads the enqueue metadata's
  // station/portal into the ledger row, keyed by the retry-stable job id.
  it("threads stationId + portalId from job metadata into the commit (#179)", async () => {
    await bulkTransformProcessor(
      makeJob({
        userId: "user-1",
        stationId: "station-9",
        portalId: "portal-9",
      })
    );

    expect(mockCommitCharge).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "transform_entity_records",
        toolCallId: "job:job-bt-001",
        stationId: "station-9",
        portalId: "portal-9",
      })
    );
  });

  it("does NOT commit when the job fails (failed jobs are free)", async () => {
    // Tool-kind job whose tool isn't bulk-dispatchable → the loop throws
    // before the commit line.
    const job = makeJob({
      userId: "user-1",
      stationId: "st-1",
      expression: {
        kind: "tool",
        ref: "not_dispatchable",
        writes: [
          {
            targetConnectorEntityId: "ce-target",
            column: "c_x",
            valueFrom: { kind: "tool_result" },
          },
        ],
      },
    });

    await expect(bulkTransformProcessor(job)).rejects.toThrow(
      `Tool 'not_dispatchable' isn't available for bulk dispatch on this station`
    );
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });
});

// #410 — bulk_transform shares bulk_geocode's defect: its only throws are
// pre-flight, so a run where every record failed still returned normally and
// the worker transitioned it to `completed`. The worker now classifies from
// `recordsSucceeded` via `classifyBatchOutcome`, so the processor must report
// it. Note `recordsProcessed` here means rows COMMITTED (unlike geocode, where
// it means attempted) — which is exactly why the classifier does not infer
// success from that field.
describe("bulkTransformProcessor reports recordsSucceeded (#410)", () => {
  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(0);
    mockRunBatch.mockReset().mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    // Reset the tool-path mocks back to their module defaults too: the
    // preceding suite reconfigures them, and jest does not isolate module
    // mocks per describe. Without this an SQL-path job here inherits that
    // suite's fan-out behavior and reports failures it never had.
    mockFetchSourceBatch.mockReset().mockResolvedValue([]);
    mockUpsertSuccesses.mockReset().mockResolvedValue({
      droppedKeys: [],
    });
  });

  it("reports committed rows as successes", async () => {
    mockCountSourceRows.mockResolvedValue(2_000);
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        __src_key: `r-${i}`,
        __cursor: `er-${i}`,
      }));
    mockRunBatch
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: rows(1_000) })
      .mockResolvedValueOnce({ rowsCommitted: 1_000, rows: rows(1_000) });

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsProcessed).toBe(2_000);
    expect(result.recordsSucceeded).toBe(2_000);
    expect(result.recordsFailed).toBe(0);
  });

  it("reports 0 successes when no batch commits anything", async () => {
    // The shape that must now classify as `failed` rather than `completed`.
    mockCountSourceRows.mockResolvedValue(500);
    mockRunBatch.mockResolvedValue({ rowsCommitted: 0, rows: [] });

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsSucceeded).toBe(0);
  });

  it("reports 0/0 for an empty source rather than omitting the field", async () => {
    // The early return when the source has no rows. Must classify as
    // completed — a filter matching nothing is not a broken job.
    mockCountSourceRows.mockResolvedValue(0);

    const result = await bulkTransformProcessor(makeJob());

    expect(result.recordsSucceeded).toBe(0);
    expect(result.recordsFailed).toBe(0);
  });
});

// #1418: a write whose target is the job's source entity fills the record the
// row came from, through updateInPlace; other targets keep the keyed upsert.
describe("bulkTransformProcessor — writes onto the source entity (#1418)", () => {
  const SOURCE = "ce-source";
  const OTHER = "ce-other";
  const write = (target: string, column: string) => ({
    targetConnectorEntityId: target,
    column,
    valueFrom: { kind: "sql_alias", alias: column },
  });
  const sqlJob = (
    writes: ReturnType<typeof write>[],
    keyField: string | undefined
  ) =>
    makeJob({
      targetConnectorEntityIds: Array.from(
        new Set(writes.map((w) => w.targetConnectorEntityId))
      ).sort(),
      expression: { kind: "sql", value: "1 AS c_payment", writes },
      keyField,
      userId: "user-1",
    });
  // Two records sharing a key value (`L2`).
  const page = {
    rowsCommitted: 2,
    rows: [
      { __src_key: "L2", __source_row: {}, __cursor: "er-1", c_payment: -1 },
      { __src_key: "L2", __source_row: {}, __cursor: "er-2", c_payment: -2 },
    ],
    lastEntityRecordId: "er-2",
  };

  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(2);
    mockRunBatch
      .mockReset()
      .mockResolvedValueOnce(page)
      .mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockUpdateInPlace.mockClear();
    mockUpsertSuccesses.mockReset().mockImplementation(async (_o) => ({
      droppedKeys: [],
    }));
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
  });

  it("sends a write to the source to updateInPlace with each row's record id", async () => {
    await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment")], "c_loan")
    );
    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(mockUpdateInPlace).toHaveBeenCalledTimes(1);
    const arg = mockUpdateInPlace.mock.calls[0]![0];
    expect(arg.connectorEntityId).toBe(SOURCE);
    expect(arg.userId).toBe("user-1");
    expect(arg.successes).toEqual([
      { recordId: "er-1", value: { c_payment: -1 } },
      { recordId: "er-2", value: { c_payment: -2 } },
    ]);
  });

  it("splits a mixed job: the source in place, another target by key", async () => {
    await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment"), write(OTHER, "c_payment")], "c_loan")
    );
    expect(mockUpdateInPlace.mock.calls[0]![0].successes).toHaveLength(2);
    const up = mockUpsertSuccesses.mock.calls[0]![0];
    expect(up.targetConnectorEntityId).toBe(OTHER);
    expect(up.successes.map((s) => s.sourceKey)).toEqual(["L2", "L2"]);
  });

  it("reads without deduping by key when a write targets the source", async () => {
    await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment")], "c_loan")
    );
    expect(mockRunBatch.mock.calls[0]![0]).toMatchObject({
      dedupeByKey: false,
    });
  });

  it("reads deduped by key when every write targets another entity", async () => {
    await bulkTransformProcessor(sqlJob([write(OTHER, "c_payment")], "c_loan"));
    expect(mockRunBatch.mock.calls[0]![0]).toMatchObject({
      dedupeByKey: true,
    });
  });

  it("runs a job with no keyField, keyed by record id", async () => {
    await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment")], undefined)
    );
    expect(mockRunBatch.mock.calls[0]![0]).toMatchObject({
      dedupeByKey: false,
    });
    expect(mockUpdateInPlace.mock.calls[0]![0].successes).toHaveLength(2);
  });

  it("reports skipped records, and counts them as processed but not succeeded", async () => {
    mockUpdateInPlace.mockImplementationOnce(async (args) => ({
      rowsUpdated: 1,
      rowsSkipped: 1,
      skippedRecordIds: [args.successes[0]!.recordId],
      droppedKeys: [],
    }));
    const result = await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment")], undefined)
    );
    expect(result).toMatchObject({
      recordsProcessed: 2,
      recordsSucceeded: 1,
      recordsSkipped: 1,
    });
  });

  it("omits recordsSkipped when nothing was skipped", async () => {
    const result = await bulkTransformProcessor(
      sqlJob([write(SOURCE, "c_payment")], undefined)
    );
    expect(result).not.toHaveProperty("recordsSkipped");
  });

  it("a tool-kind job onto its source fills each record from its own row", async () => {
    mockFetchSourceBatch.mockReset().mockResolvedValueOnce([
      { entity_record_id: "er-1", c_loan: "L2", c_noi: 10 },
      { entity_record_id: "er-2", c_loan: "L2", c_noi: 20 },
    ]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor: async (input: Record<string, unknown>) => ({
        doubled: (input.c_noi as number) * 2,
      }),
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });
    const job = makeJob({
      targetConnectorEntityIds: [SOURCE],
      expression: {
        kind: "tool",
        ref: "compute_x",
        writes: [
          {
            targetConnectorEntityId: SOURCE,
            column: "c_doubled",
            valueFrom: { kind: "tool_path", path: "doubled" },
          },
          {
            targetConnectorEntityId: SOURCE,
            column: "c_noi_copy",
            valueFrom: { kind: "source_column", column: "c_noi" },
          },
        ],
      },
      keyField: undefined,
      batchSize: 10,
      stationId: "station-1",
      userId: "user-1",
    });
    await bulkTransformProcessor(job);
    const arg = mockUpdateInPlace.mock.calls[0]![0];
    expect(arg.connectorEntityId).toBe(SOURCE);
    expect(
      [...arg.successes].sort((a, b) => a.recordId.localeCompare(b.recordId))
    ).toEqual([
      { recordId: "er-1", value: { c_doubled: 20, c_noi_copy: 10 } },
      { recordId: "er-2", value: { c_doubled: 40, c_noi_copy: 20 } },
    ]);
    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
  });
});

describe("bulkTransformProcessor — whole-source path (#1417)", () => {
  const RUNNING = 'sum("c_amount") OVER (ORDER BY "c_day") AS running';
  const wholeSourceJob = (metadata: Record<string, unknown> = {}) =>
    makeJob({
      targetConnectorEntityIds: ["ce-source"],
      keyField: undefined,
      expression: {
        kind: "sql",
        value: RUNNING,
        writes: [
          {
            targetConnectorEntityId: "ce-source",
            column: "c_running",
            valueFrom: { kind: "sql_alias", alias: "running" },
          },
        ],
      },
      ...metadata,
    });
  const staged = (ids: string[]) =>
    ids.map((id, i) => ({
      __src_key: id,
      __source_row: { entity_record_id: id },
      __cursor: id,
      running: i + 1,
    }));

  beforeEach(() => {
    watchdogFired = false;
    mockCountSourceRows.mockReset().mockResolvedValue(3);
    mockRunBatch.mockReset().mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockComputeStaging
      .mockReset()
      .mockResolvedValue({ stagedRows: 3, computeMs: 42 });
    mockReadStagedPage
      .mockReset()
      .mockResolvedValueOnce({
        rows: staged(["r1", "r2"]),
        lastEntityRecordId: "r2",
      })
      .mockResolvedValueOnce({ rows: staged(["r3"]), lastEntityRecordId: "r3" })
      .mockResolvedValue({ rows: [] });
    mockDropStaging.mockReset().mockResolvedValue(undefined);
    mockUpdateProgress.mockReset().mockResolvedValue(undefined);
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockUpdateInPlace.mockClear();
    mockCommitCharge.mockClear();
    mockWatchdogStop.mockClear();
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
  });

  it("computes once, then writes the staged rows instead of paging the source", async () => {
    const result = await bulkTransformProcessor(
      wholeSourceJob({ batchSize: 2 })
    );
    expect(mockRunBatch).not.toHaveBeenCalled();
    expect(mockComputeStaging).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "job-bt-001",
        expression: RUNNING,
        dedupeByKey: false,
      })
    );
    expect(
      mockReadStagedPage.mock.calls.map(
        (c) => (c[0] as { afterEntityRecordId?: string }).afterEntityRecordId
      )
    ).toEqual([undefined, "r2"]);
    expect(
      mockUpdateInPlace.mock.calls.flatMap((c) =>
        c[0].successes.map((x) => x.recordId)
      )
    ).toEqual(["r1", "r2", "r3"]);
    expect(result).toMatchObject({ recordsProcessed: 3, computeMs: 42 });
  });

  it("reports computing, then writing progress", async () => {
    await bulkTransformProcessor(wholeSourceJob({ batchSize: 2 }));
    expect(mockUpdateProgress.mock.calls.map((c) => c[1])).toEqual([
      { processed: 0, total: 3, phase: "computing" },
      { processed: 2, total: 3, phase: "writing" },
      { processed: 3, total: 3, phase: "writing" },
    ]);
  });

  it("dedupes by key when every write targets another entity", async () => {
    await bulkTransformProcessor(
      wholeSourceJob({
        targetConnectorEntityIds: ["ce-target"],
        keyField: "c_loan",
        expression: {
          kind: "sql",
          value: RUNNING,
          writes: [
            {
              targetConnectorEntityId: "ce-target",
              column: "c_running",
              valueFrom: { kind: "sql_alias", alias: "running" },
            },
          ],
        },
      })
    );
    expect(mockComputeStaging).toHaveBeenCalledWith(
      expect.objectContaining({ keyField: "c_loan", dedupeByKey: true })
    );
  });

  it("drops the staging table when the job succeeds", async () => {
    await bulkTransformProcessor(wholeSourceJob());
    expect(mockDropStaging).toHaveBeenCalledWith("job-bt-001");
    expect(mockWatchdogStop).toHaveBeenCalled();
  });

  it("drops the staging table when a write throws", async () => {
    mockUpdateInPlace.mockRejectedValueOnce(new Error("boom"));
    await bulkTransformProcessor(wholeSourceJob()).catch(() => undefined);
    expect(mockDropStaging).toHaveBeenCalledWith("job-bt-001");
  });

  it("writes and charges nothing when the compute is cancelled", async () => {
    mockComputeStaging.mockRejectedValueOnce(new MockCancelledError());
    const result = await bulkTransformProcessor(wholeSourceJob());
    expect(result).toMatchObject({ recordsProcessed: 0, recordsSucceeded: 0 });
    expect(mockReadStagedPage).not.toHaveBeenCalled();
    expect(mockUpdateInPlace).not.toHaveBeenCalled();
    expect(mockCommitCharge).not.toHaveBeenCalled();
    expect(mockDropStaging).toHaveBeenCalledWith("job-bt-001");
  });

  it("charges a completed whole-source job once", async () => {
    await bulkTransformProcessor(wholeSourceJob());
    expect(mockCommitCharge).toHaveBeenCalledTimes(1);
  });

  it("fails without retry when the compute times out", async () => {
    mockComputeStaging.mockRejectedValueOnce(
      new UnrecoverableError("ran longer than its 10-minute limit")
    );
    await expect(
      bulkTransformProcessor(wholeSourceJob())
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mockCommitCharge).not.toHaveBeenCalled();
    expect(mockDropStaging).toHaveBeenCalledWith("job-bt-001");
  });

  it("keeps a one-row projection on the paged path, with no phase", async () => {
    mockCountSourceRows.mockResolvedValue(0);
    await bulkTransformProcessor(makeJob());
    expect(mockComputeStaging).not.toHaveBeenCalled();
    expect(mockUpdateProgress).not.toHaveBeenCalled();
  });

  it("stops writing at the next page once the row is cancelled", async () => {
    // A cancel can't remove a running BullMQ job, so the queue still says
    // active; only the row shows it.
    // Before the compute, then before page 1; the cancel shows before page 2.
    mockIsJobCancelled
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const result = await bulkTransformProcessor(
      wholeSourceJob({ batchSize: 2 })
    );
    expect(mockReadStagedPage).toHaveBeenCalledTimes(1);
    expect(result.recordsProcessed).toBe(2);
    expect(mockDropStaging).toHaveBeenCalledWith("job-bt-001");
  });

  it("charges nothing when a cancel stops the writing phase", async () => {
    mockIsJobCancelled
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    await bulkTransformProcessor(wholeSourceJob({ batchSize: 2 }));
    expect(mockUpdateInPlace).toHaveBeenCalledTimes(1);
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });

  it("skips the compute and charges nothing when cancelled before it starts", async () => {
    // A cancel that lands while the source is being counted.
    mockIsJobCancelled.mockResolvedValue(true);
    const result = await bulkTransformProcessor(wholeSourceJob());
    expect(mockComputeStaging).not.toHaveBeenCalled();
    expect(mockUpdateProgress).not.toHaveBeenCalled();
    expect(mockReadStagedPage).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recordsProcessed: 0, recordsSucceeded: 0 });
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });
});

describe("bulkTransformProcessor — a cancel on the row (#1417)", () => {
  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(3_000);
    mockRunBatch.mockReset().mockResolvedValue({
      rowsCommitted: 1_000,
      rows: Array.from({ length: 1_000 }, (_, i) => ({ id: `r-${i}` })),
    });
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
  });

  it("stops the paged SQL loop though the queue still says active", async () => {
    mockIsJobCancelled.mockResolvedValueOnce(false).mockResolvedValue(true);
    const result = await bulkTransformProcessor(makeJob({}, "active"));
    expect(mockRunBatch).toHaveBeenCalledTimes(1);
    expect(result.recordsProcessed).toBe(1_000);
    expect(mockIsJobCancelled).toHaveBeenCalledWith("job-bt-001");
  });
});

// #1425: a run whose writes failed counted those records as successes, so a
// run where every write failed classified as completed; and the charge was
// committed before the worker classified it. A record succeeds only when
// none of its writes failed, and a run that classifies as failed is free.
describe("bulkTransformProcessor — a run whose writes failed (#1425)", () => {
  const page = (keys: string[]) => ({
    rowsCommitted: keys.length,
    rows: keys.map((k) => ({
      __src_key: k,
      __source_row: { entity_record_id: `er-${k}` },
      __cursor: `er-${k}`,
      acreage: 1,
    })),
    lastEntityRecordId: `er-${keys[keys.length - 1]}`,
  });
  const keys = (n: number, prefix = "p") =>
    Array.from(
      { length: n },
      (_, i) => `${prefix}-${String(i).padStart(4, "0")}`
    );

  beforeEach(() => {
    mockCountSourceRows.mockReset();
    mockRunBatch.mockReset();
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockCommitCharge.mockReset().mockResolvedValue(undefined);
    mockResolveCallCost.mockReset().mockResolvedValue(1);
    // Earlier suites leave a cancel, a tool and a source page configured;
    // jest doesn't isolate module mocks per describe.
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
    mockFetchSourceBatch.mockReset().mockResolvedValue([]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue(null);
    mockUpsertSuccesses
      .mockReset()
      .mockRejectedValue(
        new Error("22P02 invalid input syntax for type boolean")
      );
  });

  it("reports no successes and charges nothing when every write fails", async () => {
    mockCountSourceRows.mockResolvedValue(3);
    mockRunBatch.mockResolvedValueOnce(page(["a", "b", "c"]));

    const result = await bulkTransformProcessor(makeJob({ userId: "user-1" }));

    expect(result).toMatchObject({
      recordsProcessed: 3,
      recordsFailed: 3,
      recordsSucceeded: 0,
    });
    expect(classifyBatchOutcome(result)).toBe("failed");
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });

  it("counts only the records that wrote, and charges a partial success once", async () => {
    mockCountSourceRows.mockResolvedValue(4);
    mockRunBatch
      .mockResolvedValueOnce(page(["a", "b"]))
      .mockResolvedValueOnce(page(["c", "d"]));
    mockUpsertSuccesses
      .mockRejectedValueOnce(new Error("22P02 bad value"))
      .mockImplementation(async (_opts) => ({
        droppedKeys: [],
      }));

    const result = await bulkTransformProcessor(
      makeJob({ userId: "user-1", batchSize: 2 })
    );

    expect(result).toMatchObject({
      recordsProcessed: 4,
      recordsFailed: 2,
      recordsSucceeded: 2,
    });
    expect(classifyBatchOutcome(result)).toBe("completed");
    expect(mockCommitCharge).toHaveBeenCalledTimes(1);
  });

  it("counts a record that failed on two targets once", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockRunBatch.mockResolvedValueOnce(page(["a", "b"]));
    const job = makeJob({
      targetConnectorEntityIds: ["ce-target", "ce-target-2"],
      expression: {
        kind: "sql",
        value: "1 AS acreage",
        writes: [
          {
            targetConnectorEntityId: "ce-target",
            column: "acreage",
            valueFrom: { kind: "sql_alias", alias: "acreage" },
          },
          {
            targetConnectorEntityId: "ce-target-2",
            column: "acreage",
            valueFrom: { kind: "sql_alias", alias: "acreage" },
          },
        ],
      },
    });

    const result = await bulkTransformProcessor(job);

    // Four failure entries (two records × two targets), two failed records.
    expect(result.recordsFailed).toBe(4);
    expect(result.recordsSucceeded).toBe(0);
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });

  it("counts a record that wrote one target but failed another as failed", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockRunBatch.mockResolvedValueOnce(page(["a", "b"]));
    mockUpsertSuccesses.mockImplementation(async (opts) => {
      if (opts.targetConnectorEntityId === "ce-target-2") {
        throw new Error("22P02 bad value");
      }
      return {
        droppedKeys: [],
      };
    });
    const job = makeJob({
      targetConnectorEntityIds: ["ce-target", "ce-target-2"],
      expression: {
        kind: "sql",
        value: "1 AS acreage",
        writes: [
          {
            targetConnectorEntityId: "ce-target",
            column: "acreage",
            valueFrom: { kind: "sql_alias", alias: "acreage" },
          },
          {
            targetConnectorEntityId: "ce-target-2",
            column: "acreage",
            valueFrom: { kind: "sql_alias", alias: "acreage" },
          },
        ],
      },
    });

    const result = await bulkTransformProcessor(job);

    expect(result.recordsSucceeded).toBe(0);
    expect(classifyBatchOutcome(result)).toBe("failed");
  });

  // Code review: a key isn't a record. An in-place fill keyed on a shared
  // column gives every failure the same key; counted by key, 3 failed
  // records looked like 1, and the run completed and was charged.
  const inPlaceJob = (targets: string[]) =>
    makeJob({
      userId: "user-1",
      batchSize: 1,
      keyField: "c_region",
      targetConnectorEntityIds: targets,
      expression: {
        kind: "sql",
        value: "1 AS acreage",
        writes: targets.map((t) => ({
          targetConnectorEntityId: t,
          column: "acreage",
          valueFrom: { kind: "sql_alias", alias: "acreage" },
        })),
      },
    });
  const regionPage = (ids: string[]) => ({
    rowsCommitted: ids.length,
    rows: ids.map((id) => ({
      __src_key: "east",
      __source_row: { entity_record_id: id },
      __cursor: id,
      acreage: 1,
    })),
    lastEntityRecordId: ids[ids.length - 1],
  });

  it("counts failed records by record, not by their shared key", async () => {
    mockCountSourceRows.mockResolvedValue(3);
    mockRunBatch.mockResolvedValueOnce(regionPage(["er-1", "er-2", "er-3"]));
    mockUpdateInPlace.mockRejectedValueOnce(new Error("22P02 bad value"));

    const result = await bulkTransformProcessor(inPlaceJob(["ce-source"]));

    expect(result.recordsSucceeded).toBe(0);
    expect(classifyBatchOutcome(result)).toBe("failed");
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });

  it("subtracts a record that was skipped and failed once", async () => {
    // er-1 was deleted mid-job (skipped in place) and its other write
    // failed; er-2 wrote both. One record succeeded.
    mockCountSourceRows.mockResolvedValue(2);
    mockRunBatch
      .mockResolvedValueOnce(regionPage(["er-1"]))
      .mockResolvedValueOnce(regionPage(["er-2"]));
    mockUpdateInPlace.mockImplementationOnce(async (args) => ({
      rowsUpdated: 0,
      rowsSkipped: 1,
      skippedRecordIds: [args.successes[0]!.recordId],
      droppedKeys: [],
    }));
    mockUpsertSuccesses
      .mockRejectedValueOnce(new Error("22P02 bad value"))
      .mockImplementation(async (_opts) => ({
        droppedKeys: [],
      }));

    const result = await bulkTransformProcessor(
      inPlaceJob(["ce-source", "ce-target"])
    );

    expect(result).toMatchObject({
      recordsProcessed: 2,
      recordsSkipped: 1,
      recordsSucceeded: 1,
    });
    expect(classifyBatchOutcome(result)).toBe("completed");
    expect(mockCommitCharge).toHaveBeenCalledTimes(1);
  });

  it("counts every failed record past the failure list's cap", async () => {
    mockCountSourceRows.mockResolvedValue(150);
    mockRunBatch.mockResolvedValueOnce(page(keys(150)));

    const result = await bulkTransformProcessor(
      makeJob({ userId: "user-1", batchSize: 1_000 })
    );

    expect(result.partialFailures).toHaveLength(100);
    expect(result.partialFailuresOmitted).toBe(50);
    expect(result.recordsSucceeded).toBe(0);
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });

  it("counts a tool dispatch failure once, and charges nothing when all fail", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockFetchSourceBatch.mockReset().mockResolvedValue([
      { entity_record_id: "er-1", c_id: "p-1" },
      { entity_record_id: "er-2", c_id: "p-2" },
    ]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor: async () => {
        throw new Error("provider down");
      },
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });
    const job = makeJob({
      userId: "user-1",
      stationId: "st-1",
      keyField: "c_id",
      batchSize: 10,
      expression: {
        kind: "tool",
        ref: "compute_x",
        writes: [
          {
            targetConnectorEntityId: "ce-target",
            column: "c_x",
            valueFrom: { kind: "tool_result" },
          },
        ],
      },
    });

    const result = await bulkTransformProcessor(job);

    expect(result.recordsProcessed).toBe(2);
    expect(result.recordsSucceeded).toBe(0);
    expect(classifyBatchOutcome(result)).toBe("failed");
    expect(mockCommitCharge).not.toHaveBeenCalled();
  });
});

describe("bulkTransformProcessor — per-target filled and added counts (#1422)", () => {
  const SOURCE = "ce-source";
  const A = "ce-a";
  const B = "ce-b";
  const write = (target: string, column = "acreage") => ({
    targetConnectorEntityId: target,
    column,
    valueFrom: { kind: "sql_alias", alias: "acreage" },
  });
  const sqlJob = (writes: ReturnType<typeof write>[]) =>
    makeJob({
      targetConnectorEntityIds: Array.from(
        new Set(writes.map((w) => w.targetConnectorEntityId))
      ).sort(),
      expression: { kind: "sql", value: "1 AS acreage", writes },
      userId: "user-1",
    });
  const page = (keys: string[]) => ({
    rowsCommitted: keys.length,
    rows: keys.map((k) => ({
      __src_key: k,
      __source_row: { entity_record_id: `er-${k}` },
      __cursor: `er-${k}`,
      acreage: 1,
    })),
    lastEntityRecordId: `er-${keys[keys.length - 1]}`,
  });
  const COUNTS = new Map([
    [A, { filled: 2, added: 3 }],
    [B, { filled: 5, added: 0 }],
    [SOURCE, { filled: 4, added: 0 }],
  ]);

  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(4);
    mockRunBatch
      .mockReset()
      .mockResolvedValueOnce(page(["a", "b"]))
      .mockResolvedValueOnce(page(["c", "d"]))
      .mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockUpsertSuccesses.mockReset().mockResolvedValue({ droppedKeys: [] });
    mockUpdateInPlace.mockClear();
    mockTargetWriteCounts
      .mockReset()
      .mockImplementation(
        async (_org, _job, ids) =>
          new Map(
            ids
              .filter((id) => COUNTS.has(id))
              .map((id) => [id, COUNTS.get(id)!])
          )
      );
    mockTargetLabels
      .mockReset()
      .mockImplementation(
        async (_org, ids) => new Map(ids.map((id) => [id, `Label ${id}`]))
      );
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
    mockFetchSourceBatch.mockReset().mockResolvedValue([]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue(null);
  });

  it("reads each written target's counts once, when the job ends", async () => {
    const result = await bulkTransformProcessor(sqlJob([write(A)]));

    expect(result.writesByTarget).toEqual([
      {
        targetConnectorEntityId: A,
        targetLabel: `Label ${A}`,
        matchedBy: "key",
        recordsFilled: 2,
        recordsAdded: 3,
      },
    ]);
    expect(mockTargetWriteCounts).toHaveBeenCalledTimes(1);
    expect(mockTargetWriteCounts).toHaveBeenCalledWith("org-1", "job-bt-001", [
      A,
    ]);
    expect(mockTargetLabels).toHaveBeenCalledWith("org-1", [A]);
  });

  it("reports the source entity as matched by record", async () => {
    const result = await bulkTransformProcessor(
      sqlJob([write(SOURCE), write(A, "other")])
    );

    expect(
      result.writesByTarget?.map((w) => [
        w.targetConnectorEntityId,
        w.matchedBy,
        w.recordsFilled,
        w.recordsAdded,
      ])
    ).toEqual([
      [A, "key", 2, 3],
      [SOURCE, "record", 4, 0],
    ]);
  });

  // #1489: with the failed target left out, a job that filled one of two
  // entities read as a one-entity job that wrote nothing.
  it("keeps a target whose writes all threw, at zero, beside its sibling", async () => {
    mockUpsertSuccesses.mockImplementation(async (o) => {
      if (o.targetConnectorEntityId === B) throw new Error("22P02 bad input");
      return { droppedKeys: [] };
    });
    // The records hold nothing for the failed target, so it has no count.
    mockTargetWriteCounts.mockResolvedValueOnce(
      new Map([[A, { filled: 2, added: 3 }]])
    );

    const result = await bulkTransformProcessor(
      sqlJob([write(A), write(B, "other")])
    );

    expect(
      result.writesByTarget?.map((w) => [
        w.targetConnectorEntityId,
        w.matchedBy,
        w.recordsFilled,
        w.recordsAdded,
      ])
    ).toEqual([
      [A, "key", 2, 3],
      [B, "key", 0, 0],
    ]);
  });

  it("has no per-target counts when every target's writes threw", async () => {
    mockUpsertSuccesses.mockRejectedValue(new Error("22P02 bad input"));

    const result = await bulkTransformProcessor(
      sqlJob([write(A), write(B, "other")])
    );

    expect(result.recordsSucceeded).toBe(0);
    expect(result.writesByTarget).toBeUndefined();
  });

  it("names a target by its id when its label is missing or can't be read", async () => {
    mockTargetLabels.mockResolvedValueOnce(new Map());
    const missing = await bulkTransformProcessor(sqlJob([write(A)]));
    expect(missing.writesByTarget?.[0]?.targetLabel).toBe(A);

    mockRunBatch
      .mockReset()
      .mockResolvedValueOnce(page(["a"]))
      .mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockTargetLabels.mockRejectedValueOnce(new Error("connection reset"));
    const unreadable = await bulkTransformProcessor(sqlJob([write(A)]));
    expect(unreadable.writesByTarget?.[0]).toMatchObject({
      targetLabel: A,
      recordsAdded: 3,
    });
  });

  it("leaves the counts out, and still completes, when they can't be read", async () => {
    mockTargetWriteCounts.mockRejectedValueOnce(new Error("connection reset"));

    const result = await bulkTransformProcessor(sqlJob([write(A)]));

    expect(result.writesByTarget).toBeUndefined();
    expect(result.recordsSucceeded).toBe(4);
  });

  it("carries the counts on the tool and whole-source paths", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockFetchSourceBatch.mockResolvedValueOnce([
      { c_id: "p-1", entity_record_id: "er-1" },
      { c_id: "p-2", entity_record_id: "er-2" },
    ]);
    mockLookupBulkDispatchable.mockResolvedValue({
      executor: async () => ({ km: 5 }),
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });
    const tool = await bulkTransformProcessor(
      makeJob({
        userId: "user-1",
        stationId: "st-1",
        keyField: "c_id",
        batchSize: 10,
        targetConnectorEntityIds: [A],
        expression: {
          kind: "tool",
          ref: "compute_x",
          writes: [
            {
              targetConnectorEntityId: A,
              column: "c_km",
              valueFrom: { kind: "tool_path", path: "km" },
            },
          ],
        },
      })
    );
    expect(tool.writesByTarget).toEqual([
      expect.objectContaining({ matchedBy: "key", recordsAdded: 3 }),
    ]);

    mockComputeStaging
      .mockReset()
      .mockResolvedValue({ stagedRows: 2, computeMs: 1 });
    mockReadStagedPage
      .mockReset()
      .mockResolvedValueOnce({
        rows: page(["r1", "r2"]).rows,
        lastEntityRecordId: "er-r2",
      })
      .mockResolvedValue({ rows: [] });
    const whole = await bulkTransformProcessor(
      makeJob({
        targetConnectorEntityIds: [SOURCE],
        keyField: undefined,
        expression: {
          kind: "sql",
          value: 'sum("c_amount") OVER (ORDER BY "c_day") AS acreage',
          writes: [write(SOURCE)],
        },
      })
    );
    expect(whole.writesByTarget).toEqual([
      expect.objectContaining({
        targetConnectorEntityId: SOURCE,
        matchedBy: "record",
        recordsFilled: 4,
      }),
    ]);
  });

  it("has no per-target counts when nothing was written", async () => {
    mockCountSourceRows.mockResolvedValue(0);
    mockRunBatch.mockReset().mockResolvedValue({ rowsCommitted: 0, rows: [] });

    const result = await bulkTransformProcessor(sqlJob([write(A)]));

    expect(result.writesByTarget).toBeUndefined();
    expect(mockTargetWriteCounts).not.toHaveBeenCalled();
    expect(mockTargetLabels).not.toHaveBeenCalled();
  });
});

describe("bulkTransformProcessor — a source record with no key (#1443)", () => {
  const SOURCE = "ce-source";
  const OTHER = "ce-other";
  const write = (target: string) => ({
    targetConnectorEntityId: target,
    column: "c_probe",
    valueFrom: { kind: "sql_alias", alias: "c_probe" },
  });
  const sqlJob = (writes: ReturnType<typeof write>[]) =>
    makeJob({
      targetConnectorEntityIds: Array.from(
        new Set(writes.map((w) => w.targetConnectorEntityId))
      ).sort(),
      expression: { kind: "sql", value: "7 AS c_probe", writes },
      keyField: "c_ref",
      userId: "user-1",
    });
  // NULL, empty and whitespace-only keys, then one real key.
  const rows = [
    { __src_key: null, __source_row: {}, __cursor: "er-1", c_probe: 1 },
    { __src_key: "", __source_row: {}, __cursor: "er-2", c_probe: 2 },
    { __src_key: "  ", __source_row: {}, __cursor: "er-3", c_probe: 3 },
    { __src_key: "row-2", __source_row: {}, __cursor: "er-4", c_probe: 4 },
  ];

  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(rows.length);
    mockRunBatch
      .mockReset()
      .mockResolvedValueOnce({
        rowsCommitted: rows.length,
        rows,
        lastEntityRecordId: "er-4",
      })
      .mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
    mockFetchSourceBatch.mockReset().mockResolvedValue([]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue(null);
    mockUpdateInPlace.mockClear();
    mockUpsertSuccesses.mockReset().mockImplementation(async (_o) => ({
      droppedKeys: [],
    }));
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockCommitCharge.mockReset().mockResolvedValue(undefined);
    mockResolveCallCost.mockReset().mockResolvedValue(1);
  });

  it("writes no blank key to another entity and reports each as a failure", async () => {
    const result = await bulkTransformProcessor(sqlJob([write(OTHER)]));

    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(1);
    expect(
      mockUpsertSuccesses.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["row-2"]);
    expect(result.partialFailures).toHaveLength(3);
    for (const f of result.partialFailures!) {
      expect(f).toMatchObject({
        sourceKey: expect.not.stringMatching(/\S/),
        targetConnectorEntityId: OTHER,
        column: "c_probe",
        // #1441: a retry after the key is fixed scopes by the record.
        sourceRecordId: expect.any(String),
        error: { code: "BULK_TRANSFORM_KEY_MISSING" },
      });
      expect(f.error.recommendation).toBeDefined();
    }
    // A NULL key is reported as blank, never as the text "null".
    expect(result.partialFailures!.map((f) => f.sourceKey)).not.toContain(
      "null"
    );
    expect(result).toMatchObject({
      recordsFailed: 3,
      recordsSucceeded: 1,
    });
  });

  it("calls no upsert when every key in the batch is blank", async () => {
    mockRunBatch.mockReset().mockResolvedValueOnce({
      rowsCommitted: 3,
      rows: rows.slice(0, 3),
      lastEntityRecordId: "er-3",
    });
    mockCountSourceRows.mockResolvedValue(3);

    const result = await bulkTransformProcessor(sqlJob([write(OTHER)]));

    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recordsFailed: 3, recordsSucceeded: 0 });
    expect(result.writesByTarget).toBeUndefined();
  });

  it("still fills a blank-key record's own row, failing only the other target", async () => {
    const result = await bulkTransformProcessor(
      sqlJob([write(SOURCE), write(OTHER)])
    );

    expect(mockUpdateInPlace.mock.calls[0]![0].successes).toHaveLength(4);
    expect(
      mockUpsertSuccesses.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["row-2"]);
    expect(result.partialFailures).toHaveLength(3);
    // #1425: a record that missed a target wasn't written to every target.
    expect(result).toMatchObject({ recordsFailed: 3, recordsSucceeded: 1 });
  });

  it("fails a blank key on the whole-source path too", async () => {
    mockComputeStaging
      .mockReset()
      .mockResolvedValue({ stagedRows: rows.length, computeMs: 5 });
    mockReadStagedPage
      .mockReset()
      .mockResolvedValueOnce({ rows, lastEntityRecordId: "er-4" })
      .mockResolvedValue({ rows: [] });
    mockDropStaging.mockReset().mockResolvedValue(undefined);
    mockUpdateProgress.mockReset().mockResolvedValue(undefined);

    const result = await bulkTransformProcessor(
      makeJob({
        targetConnectorEntityIds: [OTHER],
        keyField: "c_ref",
        userId: "user-1",
        expression: {
          kind: "sql",
          value: 'sum("c_amount") OVER (ORDER BY "c_day") AS c_probe',
          writes: [write(OTHER)],
        },
      })
    );

    expect(mockComputeStaging).toHaveBeenCalledTimes(1);
    expect(
      mockUpsertSuccesses.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["row-2"]);
    expect(result.partialFailures!.map((f) => f.error.code)).toEqual([
      "BULK_TRANSFORM_KEY_MISSING",
      "BULK_TRANSFORM_KEY_MISSING",
      "BULK_TRANSFORM_KEY_MISSING",
    ]);
  });

  it("fails a tool-kind record with no key value without calling the tool", async () => {
    mockCountSourceRows.mockResolvedValue(3);
    mockFetchSourceBatch
      .mockReset()
      .mockResolvedValueOnce([
        { entity_record_id: "er-1", c_ref: null },
        { entity_record_id: "er-2", c_ref: "row-2" },
        { entity_record_id: "er-3", c_ref: "\u00a0\t" },
      ])
      .mockResolvedValue([]);
    const executor = jest.fn(async (_input: Record<string, unknown>) => ({
      km: 5,
    }));
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor,
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });

    const result = await bulkTransformProcessor({
      data: {
        jobId: "job-bt-1443",
        type: "bulk_transform",
        sourceConnectorEntityId: SOURCE,
        targetConnectorEntityIds: [OTHER],
        expression: {
          kind: "tool",
          ref: "compute_x",
          writes: [
            {
              targetConnectorEntityId: OTHER,
              column: "c_km",
              valueFrom: { kind: "tool_path", path: "km" },
            },
          ],
        },
        keyField: "c_ref",
        batchSize: 10,
        organizationId: "org-1",
        stationId: "station-001",
        userId: "user-1",
      },
      getState: jest.fn<() => Promise<string>>().mockResolvedValue("active"),
    } as unknown as BullJob);

    expect(
      mockUpsertSuccesses.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["row-2"]);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]![0]).toMatchObject({ c_ref: "row-2" });
    expect(result.partialFailures).toEqual([
      expect.objectContaining({
        sourceKey: "",
        targetConnectorEntityId: OTHER,
        error: expect.objectContaining({ code: "BULK_TRANSFORM_KEY_MISSING" }),
      }),
      expect.objectContaining({
        sourceKey: "\u00a0\t",
        error: expect.objectContaining({ code: "BULK_TRANSFORM_KEY_MISSING" }),
      }),
    ]);
    // The message names the record and the target: the table shows neither.
    expect(result.partialFailures![0]!.error.message).toContain("er-1");
    expect(result.partialFailures![0]!.error.message).toContain(
      `Label ${OTHER}`
    );
    expect(result).toMatchObject({
      recordsProcessed: 3,
      recordsFailed: 2,
      recordsSucceeded: 1,
    });
  });

  it("still runs the tool for a blank-key record that also fills its own row", async () => {
    mockCountSourceRows.mockResolvedValue(1);
    mockFetchSourceBatch
      .mockReset()
      .mockResolvedValueOnce([{ entity_record_id: "er-1", c_ref: "" }])
      .mockResolvedValue([]);
    const executor = jest.fn(async (_input: Record<string, unknown>) => ({
      km: 5,
    }));
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor,
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });
    const writeKm = (target: string) => ({
      targetConnectorEntityId: target,
      column: "c_km",
      valueFrom: { kind: "tool_path", path: "km" },
    });

    const result = await bulkTransformProcessor({
      data: {
        jobId: "job-bt-1443-mixed",
        type: "bulk_transform",
        sourceConnectorEntityId: SOURCE,
        targetConnectorEntityIds: [OTHER, SOURCE],
        expression: {
          kind: "tool",
          ref: "compute_x",
          writes: [writeKm(SOURCE), writeKm(OTHER)],
        },
        keyField: "c_ref",
        batchSize: 10,
        organizationId: "org-1",
        stationId: "station-001",
        userId: "user-1",
      },
      getState: jest.fn<() => Promise<string>>().mockResolvedValue("active"),
    } as unknown as BullJob);

    expect(executor).toHaveBeenCalledTimes(1);
    expect(mockUpdateInPlace.mock.calls[0]![0].successes).toEqual([
      { recordId: "er-1", value: { c_km: 5 } },
    ]);
    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(result.partialFailures).toEqual([
      expect.objectContaining({
        targetConnectorEntityId: OTHER,
        error: expect.objectContaining({ code: "BULK_TRANSFORM_KEY_MISSING" }),
      }),
    ]);
  });
});

describe("bulkTransformProcessor — fill another entity by a column (#1441)", () => {
  const SOURCE = "ce-source";
  const SUMMARY = "ce-summary";
  const KEYED = "ce-keyed";
  const write = (target: string) => ({
    targetConnectorEntityId: target,
    column: "c_label",
    valueFrom: { kind: "sql_alias", alias: "c_label" },
  });
  const loanMatch = {
    targetConnectorEntityId: SUMMARY,
    column: "c_loan",
    pgType: "text" as const,
  };
  const sqlJob = (
    writes: ReturnType<typeof write>[],
    matchBy: Array<Record<string, unknown>> | null = [loanMatch],
    value = "c_name AS c_label"
  ) =>
    makeJob({
      targetConnectorEntityIds: Array.from(
        new Set(writes.map((w) => w.targetConnectorEntityId))
      ).sort(),
      expression: { kind: "sql", value, writes },
      keyField: "c_loan",
      userId: "user-1",
      ...(matchBy ? { matchBy } : {}),
    });
  const rows = [
    { __src_key: "L1", __source_row: {}, __cursor: "er-1", c_label: "a" },
    { __src_key: "L2", __source_row: {}, __cursor: "er-2", c_label: "b" },
    { __src_key: "  ", __source_row: {}, __cursor: "er-3", c_label: "c" },
  ];

  beforeEach(() => {
    mockCountSourceRows.mockReset().mockResolvedValue(rows.length);
    mockRunBatch
      .mockReset()
      .mockResolvedValueOnce({
        rowsCommitted: rows.length,
        rows,
        lastEntityRecordId: "er-3",
      })
      .mockResolvedValue({ rowsCommitted: 0, rows: [] });
    mockIsJobCancelled.mockReset().mockResolvedValue(false);
    mockUpsertSuccesses.mockReset().mockResolvedValue({ droppedKeys: [] });
    mockUpdateInPlace.mockClear();
    mockBuildMatchTables.mockReset().mockResolvedValue(undefined);
    mockDropMatchTables.mockReset().mockResolvedValue(undefined);
    mockFillByColumn.mockClear();
    mockUnmatchedSummary
      .mockReset()
      .mockResolvedValue({ count: 1, sample: ["L9"] });
    mockTargetWriteCounts
      .mockReset()
      .mockImplementation(
        async (_org, _job, ids) =>
          new Map(ids.map((id) => [id, { filled: 2, added: 0 }]))
      );
    mockPublishCustomEvent.mockReset().mockResolvedValue(undefined);
    mockCommitCharge.mockReset().mockResolvedValue(undefined);
    mockResolveCallCost.mockReset().mockResolvedValue(1);
  });

  it("fills a planned target by its column and never upserts it", async () => {
    const result = await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(mockFillByColumn).toHaveBeenCalledTimes(1);
    expect(mockFillByColumn.mock.calls[0]![0]).toMatchObject({
      targetConnectorEntityId: SUMMARY,
      organizationId: "org-1",
      jobId: "job-bt-001",
      matchIndex: 0,
      pgType: "text",
      userId: "user-1",
      successes: [
        { sourceKey: "L1", value: { c_label: "a" } },
        { sourceKey: "L2", value: { c_label: "b" } },
      ],
    });
    expect(result.writesByTarget).toEqual([
      {
        targetConnectorEntityId: SUMMARY,
        targetLabel: `Label ${SUMMARY}`,
        matchedBy: "column",
        matchColumn: "loan",
        recordsFilled: 2,
        recordsAdded: 0,
        keysUnmatched: 1,
        sampleUnmatchedKeys: ["L9"],
      },
    ]);
    const pass = mockFillByColumn.mock.calls[0]![0].pass;
    expect(pass).toMatch(/^[0-9a-f]{8}$/);
    expect(mockUnmatchedSummary).toHaveBeenCalledWith("job-bt-001", 0, pass);
  });

  it("still fails a blank key on a planned target", async () => {
    const result = await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    expect(result.partialFailures).toHaveLength(1);
    expect(result.partialFailures![0]).toMatchObject({
      targetConnectorEntityId: SUMMARY,
      error: { code: "BULK_TRANSFORM_KEY_MISSING" },
    });
  });

  it("upserts an unplanned target in the same job", async () => {
    const result = await bulkTransformProcessor(
      sqlJob([write(SUMMARY), write(KEYED)])
    );

    expect(mockFillByColumn.mock.calls[0]![0].targetConnectorEntityId).toBe(
      SUMMARY
    );
    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(1);
    expect(mockUpsertSuccesses.mock.calls[0]![0].targetConnectorEntityId).toBe(
      KEYED
    );
    expect(
      Object.fromEntries(
        result.writesByTarget!.map((w) => [
          w.targetConnectorEntityId,
          w.matchedBy,
        ])
      )
    ).toEqual({ [SUMMARY]: "column", [KEYED]: "key" });
  });

  it("builds the match tables before the first batch and drops them after", async () => {
    const order: string[] = [];
    mockBuildMatchTables.mockImplementation(async () => {
      order.push("build");
    });
    mockFillByColumn.mockImplementationOnce(async (args) => {
      order.push("fill");
      return {
        recordsUpdated: args.successes.length,
        keysMatched: args.successes.length,
        keysUnmatched: 0,
        droppedKeys: [],
      };
    });
    mockDropMatchTables.mockImplementation(async () => {
      order.push("drop");
    });

    await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    expect(order).toEqual(["build", "fill", "drop"]);
    const build = mockBuildMatchTables.mock.calls[0]![0];
    expect(build).toMatchObject({
      jobId: "job-bt-001",
      organizationId: "org-1",
      matchBy: [loanMatch],
    });
    // One pass's tables: built, filled and dropped under the same token, and
    // the build is reachable by the cancel watchdog.
    expect(mockFillByColumn.mock.calls[0]![0].pass).toBe(build.pass);
    expect(mockDropMatchTables).toHaveBeenCalledWith("job-bt-001", build.pass);
    expect(typeof build.onBackendPid).toBe("function");
    expect(typeof build.wasCancelled).toBe("function");
  });

  it("drops the match tables when a batch throws", async () => {
    mockRunBatch.mockReset().mockRejectedValue(new Error("boom"));

    await expect(
      bulkTransformProcessor(sqlJob([write(SUMMARY)]))
    ).rejects.toThrow("boom");
    expect(mockDropMatchTables).toHaveBeenCalledWith(
      "job-bt-001",
      expect.stringMatching(/^[0-9a-f]{8}$/)
    );
  });

  it("fails the job before writing when the match tables can't be built", async () => {
    mockBuildMatchTables.mockRejectedValue(new Error("canceling statement"));

    await expect(
      bulkTransformProcessor(sqlJob([write(SUMMARY)]))
    ).rejects.toThrow("canceling statement");
    expect(mockRunBatch).not.toHaveBeenCalled();
    expect(mockFillByColumn).not.toHaveBeenCalled();
    expect(mockCommitCharge).not.toHaveBeenCalled();
    expect(mockDropMatchTables).toHaveBeenCalledWith(
      "job-bt-001",
      expect.stringMatching(/^[0-9a-f]{8}$/)
    );
  });

  it("stops uncharged when cancelled while the match tables build", async () => {
    mockBuildMatchTables.mockRejectedValue(new MockCancelledError());

    const result = await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    expect(result).toMatchObject({ recordsProcessed: 0, recordsFailed: 0 });
    expect(mockRunBatch).not.toHaveBeenCalled();
    expect(mockFillByColumn).not.toHaveBeenCalled();
    expect(mockCommitCharge).not.toHaveBeenCalled();
    expect(mockWatchdogStop).toHaveBeenCalled();
    expect(mockDropMatchTables).toHaveBeenCalled();
  });

  it("builds nothing for a job without matchBy", async () => {
    await bulkTransformProcessor(sqlJob([write(KEYED)], null));

    expect(mockBuildMatchTables).not.toHaveBeenCalled();
    expect(mockDropMatchTables).not.toHaveBeenCalled();
    expect(mockUpsertSuccesses).toHaveBeenCalledTimes(1);
  });

  it("fails a key a number column can't compare, and fills the rest", async () => {
    mockRunBatch.mockReset().mockResolvedValueOnce({
      rowsCommitted: 2,
      rows: [
        { __src_key: "12", __source_row: {}, __cursor: "er-1", c_label: "a" },
        { __src_key: "L2", __source_row: {}, __cursor: "er-2", c_label: "b" },
      ],
      lastEntityRecordId: "er-2",
    });
    mockCountSourceRows.mockResolvedValue(2);

    const result = await bulkTransformProcessor(
      sqlJob(
        [write(SUMMARY)],
        [{ ...loanMatch, column: "c_num", pgType: "numeric" }]
      )
    );

    expect(
      mockFillByColumn.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["12"]);
    expect(result.partialFailures).toHaveLength(1);
    expect(result.partialFailures![0]).toMatchObject({
      sourceKey: "L2",
      sourceRecordId: "er-2",
      targetConnectorEntityId: SUMMARY,
      error: { code: "BULK_TRANSFORM_KEY_INVALID" },
    });
    expect(result.partialFailures![0]!.error.message).toContain("er-2");
    expect(result.partialFailures![0]!.error.recommendation).toBeDefined();
    expect(result).toMatchObject({ recordsFailed: 1, recordsSucceeded: 1 });
  });

  it("counts a key that matched nothing as neither failed nor unwritten", async () => {
    mockFillByColumn.mockImplementationOnce(async (args) => ({
      recordsUpdated: 0,
      keysMatched: 0,
      keysUnmatched: args.successes.length,
      droppedKeys: [],
    }));

    const result = await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    // Only the blank key failed.
    expect(result).toMatchObject({ recordsFailed: 1, recordsSucceeded: 2 });
    expect(classifyBatchOutcome(result)).not.toBe("failed");
  });

  it("leaves the unmatched keys out when they can't be read", async () => {
    mockUnmatchedSummary.mockRejectedValue(new Error("gone"));

    const result = await bulkTransformProcessor(sqlJob([write(SUMMARY)]));

    expect(result.writesByTarget![0]).toMatchObject({
      matchedBy: "column",
      matchColumn: "loan",
      recordsFilled: 2,
    });
    expect(result.writesByTarget![0]).not.toHaveProperty("keysUnmatched");
    expect(result.writesByTarget![0]).not.toHaveProperty("sampleUnmatchedKeys");
  });

  it("fills by column on the whole-source path", async () => {
    mockComputeStaging
      .mockReset()
      .mockResolvedValue({ stagedRows: rows.length, computeMs: 5 });
    mockReadStagedPage
      .mockReset()
      .mockResolvedValueOnce({ rows, lastEntityRecordId: "er-3" })
      .mockResolvedValue({ rows: [] });
    mockDropStaging.mockReset().mockResolvedValue(undefined);
    mockUpdateProgress.mockReset().mockResolvedValue(undefined);

    const result = await bulkTransformProcessor(
      sqlJob(
        [write(SUMMARY)],
        [loanMatch],
        'sum("c_amount") OVER (ORDER BY "c_day") AS c_label'
      )
    );

    expect(mockComputeStaging).toHaveBeenCalledTimes(1);
    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(mockFillByColumn).toHaveBeenCalledTimes(1);
    expect(mockDropMatchTables).toHaveBeenCalledWith(
      "job-bt-001",
      expect.stringMatching(/^[0-9a-f]{8}$/)
    );
    expect(result.writesByTarget![0]!.matchedBy).toBe("column");
  });

  it("fills by column on the tool path", async () => {
    mockCountSourceRows.mockResolvedValue(2);
    mockFetchSourceBatch
      .mockReset()
      .mockResolvedValueOnce([
        { entity_record_id: "er-1", c_loan: "L1" },
        { entity_record_id: "er-2", c_loan: "L2" },
      ])
      .mockResolvedValue([]);
    mockLookupBulkDispatchable.mockReset().mockResolvedValue({
      executor: jest.fn(async () => ({ name: "x" })),
      metadata: { maxConcurrency: 2, timeoutMs: 5_000, idempotent: true },
    });

    const result = await bulkTransformProcessor({
      data: {
        jobId: "job-bt-1441",
        type: "bulk_transform",
        sourceConnectorEntityId: SOURCE,
        targetConnectorEntityIds: [SUMMARY],
        expression: {
          kind: "tool",
          ref: "compute_x",
          writes: [
            {
              targetConnectorEntityId: SUMMARY,
              column: "c_label",
              valueFrom: { kind: "tool_path", path: "name" },
            },
          ],
        },
        keyField: "c_loan",
        matchBy: [loanMatch],
        batchSize: 1000,
        organizationId: "org-1",
        stationId: "st-1",
        userId: "user-1",
      },
      getState: jest.fn<() => Promise<string>>().mockResolvedValue("active"),
    } as unknown as BullJob);

    expect(mockUpsertSuccesses).not.toHaveBeenCalled();
    expect(
      mockFillByColumn.mock.calls[0]![0].successes.map((s) => s.sourceKey)
    ).toEqual(["L1", "L2"]);
    expect(result.writesByTarget![0]!.matchedBy).toBe("column");
  });
});
