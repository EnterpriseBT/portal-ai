/**
 * The maintenance worker's job-name dispatch (#442).
 *
 * The scheduler and the worker agree only by convention: `maintenance.queue`
 * registers a repeatable job by name, and `maintenance.worker` switches on
 * that name. Register one without the other and the failure is nightly,
 * silent, and only visible as a "Maintenance job failed" log line — there is
 * no jobs-table row and no SSE for this queue by design.
 *
 * So this asserts the pairing directly: every job name the queue registers
 * is a name the worker dispatches, and an unknown name still throws rather
 * than resolving quietly.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

type Handler = (job: { name: string }) => Promise<unknown>;

let capturedHandler: Handler | undefined;

class FakeWorker {
  constructor(_name: string, handler: Handler, _opts: unknown) {
    capturedHandler = handler;
  }
  on(): this {
    return this;
  }
}

const mockUpsertJobScheduler = jest.fn<(...a: unknown[]) => Promise<unknown>>();

class FakeQueue {
  upsertJobScheduler = mockUpsertJobScheduler;
  close = async () => undefined;
  // #391: the lazy constructor attaches an "error" log handler.
  on = () => undefined;
}

jest.unstable_mockModule("bullmq", () => ({
  Worker: FakeWorker,
  Queue: FakeQueue,
}));

const mockLedger = jest.fn<() => Promise<unknown>>();
const mockEntityRecord = jest.fn<() => Promise<unknown>>();
const mockMessageDissolve = jest.fn<() => Promise<unknown>>();
const mockAuditLog = jest.fn<() => Promise<unknown>>();
const mockDissolveScope = jest.fn<() => Promise<unknown>>();
const mockSearchIndexSweep = jest.fn<() => Promise<unknown>>();
const mockStagingSweep = jest.fn<() => Promise<unknown>>();

jest.unstable_mockModule(
  "../../queues/processors/ledger-retention-purge.processor.js",
  () => ({ ledgerRetentionPurgeProcessor: mockLedger })
);
jest.unstable_mockModule(
  "../../queues/processors/entity-record-retention-purge.processor.js",
  () => ({ entityRecordRetentionPurgeProcessor: mockEntityRecord })
);
jest.unstable_mockModule(
  "../../queues/processors/message-dissolve-retention-purge.processor.js",
  () => ({ messageDissolveRetentionPurgeProcessor: mockMessageDissolve })
);
jest.unstable_mockModule(
  "../../queues/processors/audit-log-retention-purge.processor.js",
  () => ({ auditLogRetentionPurgeProcessor: mockAuditLog })
);
jest.unstable_mockModule(
  "../../queues/processors/dissolve-scope-retention-purge.processor.js",
  () => ({ dissolveScopeRetentionPurgeProcessor: mockDissolveScope })
);
jest.unstable_mockModule(
  "../../queues/processors/wide-table-search-index-sweep.processor.js",
  () => ({ wideTableSearchIndexSweepProcessor: mockSearchIndexSweep })
);
jest.unstable_mockModule(
  "../../queues/processors/bulk-transform-staging-sweep.processor.js",
  () => ({ bulkTransformStagingSweepProcessor: mockStagingSweep })
);

const { createMaintenanceWorker } =
  await import("../../queues/maintenance.worker.js");
const {
  registerMaintenanceSchedulers,
  LEDGER_RETENTION_PURGE_JOB,
  ENTITY_RECORD_RETENTION_PURGE_JOB,
  MESSAGE_DISSOLVE_RETENTION_PURGE_JOB,
  AUDIT_LOG_RETENTION_PURGE_JOB,
  DISSOLVE_SCOPE_RETENTION_PURGE_JOB,
  WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB,
  BULK_TRANSFORM_STAGING_SWEEP_JOB,
} = await import("../../queues/maintenance.queue.js");

describe("maintenance worker dispatch", () => {
  beforeEach(() => {
    capturedHandler = undefined;
    mockLedger.mockReset().mockResolvedValue({ purged: 0 });
    mockEntityRecord.mockReset().mockResolvedValue({ purgedOrphan: 0 });
    mockMessageDissolve.mockReset().mockResolvedValue({ purged: 0 });
    mockAuditLog.mockReset().mockResolvedValue({ purged: 0 });
    mockDissolveScope.mockReset().mockResolvedValue({ purged: 0 });
    mockSearchIndexSweep.mockReset().mockResolvedValue({ built: 0 });
    mockStagingSweep.mockReset().mockResolvedValue({ dropped: 0 });
    mockUpsertJobScheduler.mockReset().mockResolvedValue(undefined);
    createMaintenanceWorker();
  });

  it("dispatches the ledger retention purge", async () => {
    await capturedHandler!({ name: LEDGER_RETENTION_PURGE_JOB });
    expect(mockLedger).toHaveBeenCalledTimes(1);
    expect(mockEntityRecord).not.toHaveBeenCalled();
  });

  it("dispatches the entity-record retention purge (#442)", async () => {
    await capturedHandler!({ name: ENTITY_RECORD_RETENTION_PURGE_JOB });
    expect(mockEntityRecord).toHaveBeenCalledTimes(1);
    expect(mockLedger).not.toHaveBeenCalled();
  });

  it("dispatches the message-dissolve retention purge (#542)", async () => {
    await capturedHandler!({ name: MESSAGE_DISSOLVE_RETENTION_PURGE_JOB });
    expect(mockMessageDissolve).toHaveBeenCalledTimes(1);
    expect(mockLedger).not.toHaveBeenCalled();
    expect(mockEntityRecord).not.toHaveBeenCalled();
  });

  it("dispatches the audit-log retention purge (#575)", async () => {
    await capturedHandler!({ name: AUDIT_LOG_RETENTION_PURGE_JOB });
    expect(mockAuditLog).toHaveBeenCalledTimes(1);
    expect(mockLedger).not.toHaveBeenCalled();
  });

  it("dispatches the dissolve-scope retention purge (#643)", async () => {
    await capturedHandler!({ name: DISSOLVE_SCOPE_RETENTION_PURGE_JOB });
    expect(mockDissolveScope).toHaveBeenCalledTimes(1);
    expect(mockLedger).not.toHaveBeenCalled();
    expect(mockMessageDissolve).not.toHaveBeenCalled();
  });

  it("dispatches the wide-table search-index sweep (#649)", async () => {
    await capturedHandler!({ name: WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB });
    expect(mockSearchIndexSweep).toHaveBeenCalledTimes(1);
    expect(mockDissolveScope).not.toHaveBeenCalled();
  });

  it("dispatches the bulk-transform staging sweep (#1417)", async () => {
    await capturedHandler!({ name: BULK_TRANSFORM_STAGING_SWEEP_JOB });
    expect(mockStagingSweep).toHaveBeenCalledTimes(1);
    expect(mockSearchIndexSweep).not.toHaveBeenCalled();
  });

  it("schedules the staging sweep hourly at :15 (#1417)", async () => {
    await registerMaintenanceSchedulers();
    const call = mockUpsertJobScheduler.mock.calls.find(
      (c) => c[0] === BULK_TRANSFORM_STAGING_SWEEP_JOB
    );
    expect(call?.[1]).toEqual({ pattern: "15 * * * *" });
  });

  it("schedules the search-index sweep hourly (#649)", async () => {
    await registerMaintenanceSchedulers();
    const call = mockUpsertJobScheduler.mock.calls.find(
      (c) => c[0] === WIDE_TABLE_SEARCH_INDEX_SWEEP_JOB
    );
    expect(call?.[1]).toEqual({ pattern: "45 * * * *" });
  });

  it("throws on an unknown job name rather than resolving quietly", async () => {
    await expect(capturedHandler!({ name: "not-a-job" })).rejects.toThrow(
      /Unknown maintenance job/
    );
  });

  it("every registered scheduler name has a worker branch", async () => {
    // The guard that matters: this fails if a future job is added to the
    // scheduler and not to the worker, which would otherwise only surface
    // as a nightly log line.
    await registerMaintenanceSchedulers();

    const registeredNames = mockUpsertJobScheduler.mock.calls.map(
      (c) => c[0] as string
    );
    expect(registeredNames.length).toBeGreaterThan(0);

    for (const name of registeredNames) {
      await expect(capturedHandler!({ name })).resolves.not.toThrow();
    }
  });
});
