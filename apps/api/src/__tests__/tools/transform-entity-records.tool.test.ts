/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ── Mocks ────────────────────────────────────────────────────────────

const mockFindEntityById = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAssertNoneRunning = jest
  .fn<(...args: unknown[]) => Promise<void>>()
  .mockResolvedValue();
const mockAssertStationScope = jest
  .fn<(...args: unknown[]) => Promise<void>>()
  .mockResolvedValue();
const mockCountSourceRows = jest
  .fn<() => Promise<number>>()
  .mockResolvedValue(0);
const mockExplain = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockCanCastConstant = jest
  .fn<() => Promise<boolean>>()
  .mockResolvedValue(true);
type JobsCreateParams = {
  organizationId: string;
  type: string;
  metadata?: Record<string, unknown>;
};
const mockEnqueueExclusive = jest
  .fn<(userId: string, params: JobsCreateParams) => Promise<{ id: string }>>()
  .mockResolvedValue({ id: "job-created-1" });

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      connectorEntities: { findById: mockFindEntityById },
    },
  },
}));

const mockAssertEntitiesActive = jest
  .fn<(ids: string[]) => Promise<void>>()
  .mockResolvedValue();
jest.unstable_mockModule(
  "../../services/connector-type-policy.service.js",
  () => ({
    ConnectorTypePolicy: { assertEntitiesActive: mockAssertEntitiesActive },
  })
);

jest.unstable_mockModule("../../services/job-lock.service.js", () => ({
  JobLockService: {
    assertNoneRunning: mockAssertNoneRunning,
    enqueueExclusive: mockEnqueueExclusive,
  },
}));

// #1459: whether the organization already runs its cap of bulk jobs.
const mockAtOrgCap = jest
  .fn<(orgId: string, type: string, jobId: string) => Promise<boolean>>()
  .mockResolvedValue(false);
jest.unstable_mockModule("../../services/job-events.service.js", () => ({
  JobEventsService: { atOrgCap: mockAtOrgCap },
}));

jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  assertStationScope: mockAssertStationScope,
  assertWriteCapability: jest.fn<() => Promise<void>>().mockResolvedValue(),
  resolveStationCapabilities: jest
    .fn<() => Promise<unknown[]>>()
    .mockResolvedValue([]),
  resolveCapabilities: jest.fn(),
  resolveEntityCapabilities: jest.fn(async () => ({})),
}));

jest.unstable_mockModule("../../services/bulk-transform.service.js", () => ({
  BulkTransformService: {
    countSourceRows: mockCountSourceRows,
    runBatch: jest.fn(),
    explainExpression: mockExplain,
    canCastConstant: mockCanCastConstant,
    targetLabels: jest.fn(
      async (_org: string, ids: string[]) =>
        new Map(ids.map((id) => [id, `label of ${id}`]))
    ),
  },
}));

const mockLookupBulkDispatchable = jest
  .fn<() => Promise<unknown | null>>()
  .mockResolvedValue(null);
jest.unstable_mockModule("../../services/tools.service.js", () => ({
  ToolService: {
    lookupBulkDispatchable: mockLookupBulkDispatchable,
  },
}));

// Cost-acknowledgement gate (#85 §4b server enforcement).
const mockRecordRejection = jest.fn<() => Promise<void>>().mockResolvedValue();
const mockValidateAck = jest
  .fn<
    () => Promise<{ ok: true } | { ok: false; reason: "missing" | "stale" }>
  >()
  .mockResolvedValue({ ok: true });
jest.unstable_mockModule(
  "../../services/cost-acknowledgement.service.js",
  () => ({
    CostAcknowledgementService: {
      recordRejection: mockRecordRejection,
      validate: mockValidateAck,
    },
    computeJobSignature: jest.fn(() => "sig-fixed"),
  })
);

// Wide-table statement cache — drives the keyField pre-flight (#85).
// Default mock returns a column set that covers both the source
// keyField check (Step 2a) and the target alias check (Step 2b)
// for VALID_INPUT — `acreage` matches the default expression's
// alias, `c_parcel_id` matches its keyField.
const mockWideTableStatementCacheGet = jest
  .fn<
    (id: string) => Promise<{
      columns: { columnName: string; pgType: string }[];
    }>
  >()
  .mockResolvedValue({
    columns: [
      { columnName: "c_parcel_id", pgType: "text" },
      { columnName: "c_id", pgType: "text" },
      { columnName: "c_diameter_km_min", pgType: "numeric" },
      { columnName: "c_diameter_km_max", pgType: "numeric" },
      { columnName: "acreage", pgType: "numeric" },
    ],
  });
jest.unstable_mockModule(
  "../../services/wide-table-statement.cache.js",
  () => ({
    wideTableStatementCache: { get: mockWideTableStatementCacheGet },
  })
);

const { TransformEntityRecordsTool, targetPlans } =
  await import("../../tools/transform-entity-records.tool.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");
const { ApiError } = await import("../../services/http.service.js");

// ── Helpers ──────────────────────────────────────────────────────────

const STATION_ID = "station-001";
const ORG_ID = "org-001";
const USER_ID = "user-001";
const PORTAL_ID = "portal-001";

// Slice 0 (#99): the tool's contract migrated from a top-level
// `targetConnectorEntityId` + per-expression `targetColumn` to an
// explicit `writes[]` mapping. Single-write happy path keeps shape +
// behavior compatible with the prior tests.
const TARGET_ID = "ce-target";
const VALID_INPUT = {
  sourceConnectorEntityId: "ce-source",
  expression: {
    kind: "sql" as const,
    value: "ST_Area(geometry::geography) / 4047 AS acreage",
    writes: [
      {
        targetConnectorEntityId: TARGET_ID,
        column: "acreage",
        valueFrom: { kind: "sql_alias" as const, alias: "acreage" },
      },
    ],
  },
  keyField: "c_parcel_id",
  batchSize: 1_000,
};

const toolWrite = (column: string) => ({
  targetConnectorEntityId: TARGET_ID,
  column,
  valueFrom: { kind: "tool_result" as const },
});

function buildTool() {
  return new TransformEntityRecordsTool().build(
    PORTAL_ID,
    STATION_ID,
    ORG_ID,
    USER_ID
  );
}

async function exec(input: Record<string, unknown> = VALID_INPUT) {
  const t = buildTool();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (t as any).execute(input, {
    toolCallId: "t",
    messages: [],
    abortSignal: new AbortController().signal,
  });
}

// ── Tests ────────────────────────────────────────────────────────────

describe("TransformEntityRecordsTool — pre-flight", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindEntityById.mockReset();
    mockAssertNoneRunning.mockReset().mockResolvedValue(undefined);
    mockAssertStationScope.mockReset().mockResolvedValue(undefined);
    mockCountSourceRows.mockReset().mockResolvedValue(100);
    mockExplain.mockReset().mockResolvedValue(undefined);
    mockEnqueueExclusive.mockReset().mockResolvedValue({ id: "job-created-1" });
    mockAtOrgCap.mockReset().mockResolvedValue(false);
    // Reset the wide-table cache + cast-check mocks so per-target
    // `.mockResolvedValueOnce` / `.mockImplementation` calls in slice-2
    // tests don't leak forward; restore the broad default that the
    // single-target happy paths rely on.
    mockWideTableStatementCacheGet.mockReset().mockResolvedValue({
      columns: [
        { columnName: "c_parcel_id", pgType: "text" },
        { columnName: "c_id", pgType: "text" },
        { columnName: "c_diameter_km_min", pgType: "numeric" },
        { columnName: "c_diameter_km_max", pgType: "numeric" },
        { columnName: "acreage", pgType: "numeric" },
      ],
    });
    mockCanCastConstant.mockReset().mockResolvedValue(true);
    // Default: both entities found
    mockFindEntityById.mockImplementation(async (id) => ({
      id,
      organizationId: ORG_ID,
      connectorInstanceId: "ci-1",
    }));
  });

  it("happy path: passes all pre-flight checks and enqueues the job", async () => {
    const result = (await exec()) as {
      jobId: string;
      expectedRecords: number;
    };

    expect(result.jobId).toBe("job-created-1");
    expect(result.expectedRecords).toBe(100);
    expect(mockEnqueueExclusive).toHaveBeenCalledTimes(1);
    expect(mockEnqueueExclusive.mock.calls[0][1].type).toBe("bulk_transform");
  });

  // #1459: a job enqueued while the organization already runs its cap of
  // bulk jobs waits; the result says so, so the agent doesn't say it started.
  it.each([
    [false, /^Importing 100 records/],
    [
      true,
      /^Queued: it starts by itself when your organization's running bulk job finishes\. Importing 100 records/,
    ],
  ])(
    "reports queued: %s from the organization's running jobs",
    async (queued, message) => {
      mockAtOrgCap.mockResolvedValue(queued);
      const result = (await exec()) as { queued: boolean; message: string };

      expect(mockAtOrgCap).toHaveBeenCalledWith(
        ORG_ID,
        "bulk_transform",
        "job-created-1"
      );
      expect(result.queued).toBe(queued);
      expect(result.message).toMatch(message);
    }
  );

  // #1459 code review: the job is already queued when this check runs, so
  // its failure mustn't read as the job not starting.
  it("reports a queued job as started when the queued check fails", async () => {
    mockAtOrgCap.mockRejectedValue(new Error("db down"));
    const result = (await exec()) as {
      jobId: string;
      queued: boolean;
      success?: boolean;
    };
    expect(result.jobId).toBe("job-created-1");
    expect(result.queued).toBe(false);
    expect(result.success).toBeUndefined();
  });

  it("rejects when the source entity isn't found", async () => {
    mockFindEntityById.mockImplementation(async (id) =>
      id === VALID_INPUT.sourceConnectorEntityId ? undefined : { id }
    );
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects when the target entity isn't found", async () => {
    mockFindEntityById.mockImplementation(async (id) =>
      id === TARGET_ID
        ? undefined
        : { id, organizationId: ORG_ID, connectorInstanceId: "ci-1" }
    );
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
  });

  it("#1276: rejects when a target's connector type isn't offered, before any lock or enqueue", async () => {
    mockAssertEntitiesActive.mockRejectedValueOnce(
      new ApiError(
        409,
        ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
        "Google Sheets isn't available on this install."
      )
    );
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.CONNECTOR_TYPE_NOT_OFFERED);
    expect(mockAssertEntitiesActive).toHaveBeenCalledWith([TARGET_ID]);
    expect(mockAssertNoneRunning).not.toHaveBeenCalled();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects when a running job holds a target or the source (#769)", async () => {
    mockAssertNoneRunning.mockRejectedValueOnce(
      new ApiError(
        409,
        ApiCode.ENTITY_LOCKED_BY_JOB,
        "Revalidation is running on this entity."
      )
    );
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    const targets = (mockAssertNoneRunning.mock.calls[0] as unknown[])[0] as {
      id: string;
    }[];
    expect(targets.map((t) => t.id)).toContain("ce-source");
  });

  it("rejects expression.kind === 'tool' when the tool isn't bulk-dispatchable", async () => {
    // Default lookup mock returns null → tool not registered or
    // bulkDispatch metadata missing.
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_x",
        writes: [toolWrite("acreage")],
      },
    })) as { code: string };
    expect(result.code).toBe(ApiCode.BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("accepts expression.kind === 'tool' when bulkDispatch is declared", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 10,
        timeoutMs: 5_000,
        idempotent: true,
        estimatedMsPerCall: 200,
        costHint: "metered",
      },
    });
    mockCountSourceRows.mockResolvedValueOnce(50_000);

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_distance",
        writes: [toolWrite("acreage")],
      },
    })) as { jobId?: string; estimatedSeconds?: number };

    expect(result.jobId).toBe("job-created-1");
    // ETA: 50_000 * 200ms / (10 * 1000) = 1000s
    expect(result.estimatedSeconds).toBe(1_000);
    expect(mockEnqueueExclusive).toHaveBeenCalled();
  });

  it("rejects costHint expensive without acknowledgeCost AND records the pending acknowledgement", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 5,
        timeoutMs: 5_000,
        idempotent: true,
        costHint: "expensive",
      },
    });
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_costly",
        writes: [toolWrite("acreage")],
      },
    })) as { code: string };

    expect(result.code).toBe(ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED);
    // Server stashes the rejection so a future legitimate retry can
    // be validated against it. Without this side effect, the agent
    // could never escape the gate.
    expect(mockRecordRejection).toHaveBeenCalledTimes(1);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("accepts costHint expensive when acknowledgeCost passes server validation", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 5,
        timeoutMs: 5_000,
        idempotent: true,
        costHint: "expensive",
      },
    });
    mockValidateAck.mockResolvedValueOnce({ ok: true });
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_costly",
        writes: [toolWrite("acreage")],
      },
      acknowledgeCost: true,
    })) as { jobId?: string };

    expect(result.jobId).toBe("job-created-1");
    expect(mockEnqueueExclusive).toHaveBeenCalled();
    expect(mockValidateAck).toHaveBeenCalledTimes(1);
  });

  it("rejects acknowledgeCost when validation returns missing (agent skipped first rejection)", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 5,
        timeoutMs: 5_000,
        idempotent: true,
        costHint: "expensive",
      },
    });
    mockValidateAck.mockResolvedValueOnce({ ok: false, reason: "missing" });
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_costly",
        writes: [toolWrite("acreage")],
      },
      acknowledgeCost: true,
    })) as { code: string; details?: { reason?: string } };

    expect(result.code).toBe(
      ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID
    );
    expect(result.details?.reason).toBe("missing");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects acknowledgeCost when validation returns stale (agent retried same turn)", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 5,
        timeoutMs: 5_000,
        idempotent: true,
        costHint: "expensive",
      },
    });
    mockValidateAck.mockResolvedValueOnce({ ok: false, reason: "stale" });
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_costly",
        writes: [toolWrite("acreage")],
      },
      acknowledgeCost: true,
    })) as { code: string; details?: { reason?: string } };

    expect(result.code).toBe(
      ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID
    );
    expect(result.details?.reason).toBe("stale");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("threads sourceFilter.whereSqlFragment into the job metadata", async () => {
    // Retry-failed-only contract (Phase 4 slice 5). The agent passes
    // sourceFilter through; the tool persists it in job.metadata;
    // the processor injects it into the cursor's WHERE clause.
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 10,
        timeoutMs: 5_000,
        idempotent: true,
      },
    });
    mockCountSourceRows.mockResolvedValueOnce(3);

    await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_x",
        writes: [toolWrite("acreage")],
      },
      sourceFilter: {
        whereSqlFragment: "c_parcel_id IN ('p-99','p-499','p-999')",
      },
    });

    const metadata = mockEnqueueExclusive.mock.calls[0][1].metadata as Record<
      string,
      unknown
    >;
    expect(metadata.sourceFilter).toEqual({
      whereSqlFragment: "c_parcel_id IN ('p-99','p-499','p-999')",
    });
  });

  it("#660: a source entity in another org is not found (no cross-org transform)", async () => {
    mockFindEntityById.mockImplementation(async (id) =>
      id === VALID_INPUT.sourceConnectorEntityId
        ? {
            id,
            organizationId: "org-someone-else",
            connectorInstanceId: "ci-9",
          }
        : { id, organizationId: ORG_ID, connectorInstanceId: "ci-1" }
    );
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#660: rejects an expression with a sub-select (cross-tenant read) before EXPLAIN or enqueue", async () => {
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        ...VALID_INPUT.expression,
        value: "(SELECT count(*) FROM entity_records) AS stolen",
      },
    } as never)) as { code: string; message?: string };
    expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(mockExplain).not.toHaveBeenCalled();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#660: rejects a sourceFilter.whereSqlFragment with a sub-select, for either expression kind", async () => {
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: { maxConcurrency: 10, timeoutMs: 5_000, idempotent: true },
    });
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool",
        ref: "compute_x",
        writes: [toolWrite("acreage")],
      },
      sourceFilter: {
        whereSqlFragment: "c_parcel_id IN (SELECT c FROM er__other)",
      },
    })) as { code: string };
    expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it.each([
    `'{"entity_record_id":"zzz"}'::json AS "__source_row"`,
    "'k' AS __src_key",
    "1 AS __CURSOR",
  ])(
    "#671: rejects a projection using a reserved alias (%s), before EXPLAIN and with no job",
    async (value) => {
      const result = (await exec({
        ...VALID_INPUT,
        expression: { ...VALID_INPUT.expression, value },
      })) as { code: string; message?: string };
      expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
      expect(result.message).toMatch(/reserved/);
      expect(mockExplain).not.toHaveBeenCalled();
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    }
  );

  it("#671: counts expectedRecords with the sourceFilter, so the message and guard match what will run", async () => {
    mockCountSourceRows.mockResolvedValueOnce(2);
    const result = (await exec({
      ...VALID_INPUT,
      sourceFilter: { whereSqlFragment: "c_acreage > 10" },
    })) as { expectedRecords?: number; message?: string };

    expect(mockCountSourceRows).toHaveBeenCalledWith(
      "ce-source",
      ORG_ID,
      "c_acreage > 10"
    );
    expect(result.expectedRecords).toBe(2);
    expect(result.message).toMatch(/Importing 2 records/);
  });

  // #1417: a window is computed over the whole filtered source.
  const windowed = (value: string) => ({
    ...VALID_INPUT,
    expression: { ...VALID_INPUT.expression, value },
  });

  // #1428: nothing to transform starts no job.
  type ZeroResult = {
    expectedRecords?: number;
    message?: string;
    jobId?: string;
    blockKind?: string;
    code?: string;
  };

  it("#1428: a filter that selects no records starts no job and says so", async () => {
    mockCountSourceRows.mockResolvedValueOnce(0);
    const result = (await exec({
      ...VALID_INPUT,
      sourceFilter: { whereSqlFragment: "c_acreage > 1e9" },
    })) as ZeroResult;

    expect(result.expectedRecords).toBe(0);
    expect(result.message).toBe(
      "No records in the source match the filter, so there's nothing to transform. No job was started."
    );
    expect(result.jobId).toBeUndefined();
    expect(result.blockKind).toBeUndefined();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1428: a source with no records starts no job", async () => {
    mockCountSourceRows.mockResolvedValueOnce(0);
    const result = (await exec(VALID_INPUT)) as ZeroResult;

    expect(result.expectedRecords).toBe(0);
    expect(result.message).toBe(
      "The source has no records, so there's nothing to transform. No job was started."
    );
    expect(result.jobId).toBeUndefined();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1428: a windowed projection over no records starts no job either", async () => {
    mockCountSourceRows.mockResolvedValueOnce(0);
    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        ...VALID_INPUT.expression,
        value: 'SUM("c_acreage") OVER (ORDER BY "c_parcel_id") AS acreage',
      },
      sourceFilter: { whereSqlFragment: "c_acreage > 1e9" },
    })) as ZeroResult;

    expect(result.expectedRecords).toBe(0);
    expect(result.message).not.toMatch(/Computing over/);
    expect(result.blockKind).toBeUndefined();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1428: an invalid expression on an empty source is refused for the expression", async () => {
    mockCountSourceRows.mockResolvedValueOnce(0);
    mockExplain.mockRejectedValueOnce(
      new Error('column "nope" does not exist')
    );
    const result = (await exec(VALID_INPUT)) as ZeroResult;

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1417: accepts a windowed projection and says it computes first", async () => {
    const result = (await exec(
      windowed('SUM("c_acreage") OVER (ORDER BY "c_parcel_id") AS acreage')
    )) as {
      jobId?: string;
      message?: string;
      blockContent?: { wholeSource?: boolean };
    };
    expect(result.jobId).toBe("job-created-1");
    expect(result.blockContent?.wholeSource).toBe(true);
    expect(result.message).toMatch(
      /^Computing over 100 records, then writing them\. /
    );
  });

  it("#1417: refuses a bare aggregate, naming the OVER it needs", async () => {
    const result = (await exec(windowed('SUM("c_acreage") AS acreage'))) as {
      code: string;
      message?: string;
      details?: { reason?: string };
    };
    expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(result.details?.reason).toBe("aggregate_without_over");
    expect(result.message).toMatch(/OVER/);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1417: still refuses a window in the sourceFilter", async () => {
    const result = (await exec({
      ...VALID_INPUT,
      sourceFilter: {
        whereSqlFragment: 'RANK() OVER (ORDER BY "c_acreage") < 10',
      },
    })) as { code: string; details?: { reason?: string } };
    expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(result.details?.reason).toBe("row_set_function");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("#1417: a one-row projection keeps the paged message, without wholeSource", async () => {
    const result = (await exec()) as {
      message?: string;
      blockContent?: Record<string, unknown>;
    };
    expect(result.message).toMatch(/^Importing 100 records/);
    expect(result.blockContent).not.toHaveProperty("wholeSource");
  });

  it("#669: rejects a sourceFilter.whereSqlFragment that escapes its parentheses, before EXPLAIN and with no job", async () => {
    const result = (await exec({
      ...VALID_INPUT,
      sourceFilter: { whereSqlFragment: "c_acreage > 1) OR (c_acreage < 0" },
    })) as { code: string; message?: string };
    expect(result.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(result.message).toMatch(/single condition/);
    expect(mockExplain).not.toHaveBeenCalled();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects when EXPLAIN fails (BULK_JOB_EXPRESSION_INVALID)", async () => {
    mockExplain.mockRejectedValueOnce(new Error("syntax error at AS"));
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects when source has more rows than MAX_BULK_RECORDS", async () => {
    mockCountSourceRows.mockResolvedValueOnce(10_000_000);
    const result = (await exec()) as { code: string };
    expect(result.code).toBe(ApiCode.BULK_JOB_MAX_RECORDS_EXCEEDED);
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  // Case 2.5 — declared SQL alias that no writes[] entry references.
  it("rejects when a projection alias is declared but no write references it", async () => {
    // First cache.get() is for the source's keyField check (Step 2a),
    // then one per unique target (the new per-write loader).
    mockWideTableStatementCacheGet
      .mockResolvedValueOnce({
        columns: [
          { columnName: "c_id", pgType: "text" },
          { columnName: "c_diameter_km_min", pgType: "numeric" },
          { columnName: "c_diameter_km_max", pgType: "numeric" },
        ],
      })
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_diameter_avg_km", pgType: "numeric" }],
      });

    const result = (await exec({
      ...VALID_INPUT,
      keyField: "c_id",
      expression: {
        kind: "sql" as const,
        // Includes the key under an invented name + a real derived col;
        // writes[] only picks up the derived col.
        value:
          "c_id::text AS asteroid_id, (c_diameter_km_min + c_diameter_km_max) / 2 AS c_diameter_avg_km",
        writes: [
          {
            targetConnectorEntityId: TARGET_ID,
            column: "c_diameter_avg_km",
            valueFrom: {
              kind: "sql_alias" as const,
              alias: "c_diameter_avg_km",
            },
          },
        ],
      },
    })) as {
      code: string;
      message?: string;
      details?: {
        unreferencedAliases?: string[];
      };
    };

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(result.details?.unreferencedAliases).toEqual(["asteroid_id"]);
    expect(result.message).toContain("asteroid_id");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  // Case 2.2 — valid multi-write across two targets succeeds; the
  // metadata's targetConnectorEntityIds denormalizes to a sorted unique
  // array of two.
  it("accepts valid multi-write across two targets and denormalizes targetConnectorEntityIds", async () => {
    const TARGET_A = "ce-target-a";
    const TARGET_B = "ce-target-b";
    // Per-target cache mock: source first, then TARGET_B alphabetically
    // first since `targetConnectorEntityIds` is sorted, then TARGET_A.
    mockWideTableStatementCacheGet.mockImplementation(async (id: string) => {
      if (id === "ce-source") {
        return {
          columns: [
            { columnName: "c_parcel_id", pgType: "text" },
            { columnName: "c_diameter_km_min", pgType: "numeric" },
            { columnName: "c_diameter_km_max", pgType: "numeric" },
            { columnName: "acreage", pgType: "numeric" },
          ],
        };
      }
      if (id === TARGET_A) {
        return { columns: [{ columnName: "c_km", pgType: "numeric" }] };
      }
      if (id === TARGET_B) {
        return { columns: [{ columnName: "c_summary", pgType: "text" }] };
      }
      return { columns: [] };
    });
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: {
        maxConcurrency: 10,
        timeoutMs: 5_000,
        idempotent: true,
      },
    });
    mockFindEntityById.mockImplementation(async (id) => ({
      id,
      organizationId: ORG_ID,
      connectorInstanceId: "ci-1",
    }));

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool" as const,
        ref: "compute_x",
        writes: [
          {
            targetConnectorEntityId: TARGET_A,
            column: "c_km",
            valueFrom: { kind: "tool_path" as const, path: "km" },
          },
          {
            targetConnectorEntityId: TARGET_B,
            column: "c_summary",
            valueFrom: { kind: "tool_result" as const },
          },
        ],
      },
    })) as { jobId?: string };

    expect(result.jobId).toBe("job-created-1");
    const metadata = mockEnqueueExclusive.mock.calls[0][1].metadata as {
      targetConnectorEntityIds: string[];
    };
    expect(metadata.targetConnectorEntityIds).toEqual(
      [TARGET_A, TARGET_B].sort()
    );
  });

  // Case 2.3 — unknown column on the second target is rejected,
  // naming the bad { targetConnectorEntityId, column }.
  it("rejects when a write's column doesn't exist on its target", async () => {
    const TARGET_A = "ce-target-a";
    const TARGET_B = "ce-target-b";
    mockWideTableStatementCacheGet.mockImplementation(async (id: string) => {
      if (id === "ce-source") {
        return { columns: [{ columnName: "c_parcel_id", pgType: "text" }] };
      }
      if (id === TARGET_A) {
        return { columns: [{ columnName: "c_km", pgType: "numeric" }] };
      }
      if (id === TARGET_B) {
        // Doesn't include `c_zombie` — the write below should fail.
        return { columns: [{ columnName: "c_real", pgType: "text" }] };
      }
      return { columns: [] };
    });
    mockLookupBulkDispatchable.mockResolvedValueOnce({
      executor: async () => ({}),
      metadata: { maxConcurrency: 10, timeoutMs: 5_000, idempotent: true },
    });

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "tool" as const,
        ref: "compute_x",
        writes: [
          {
            targetConnectorEntityId: TARGET_A,
            column: "c_km",
            valueFrom: { kind: "tool_path" as const, path: "km" },
          },
          {
            targetConnectorEntityId: TARGET_B,
            column: "c_zombie",
            valueFrom: { kind: "tool_result" as const },
          },
        ],
      },
    })) as {
      code: string;
      message?: string;
      details?: { write?: { targetConnectorEntityId: string; column: string } };
    };

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(result.details?.write?.targetConnectorEntityId).toBe(TARGET_B);
    expect(result.details?.write?.column).toBe("c_zombie");
    expect(result.message).toContain("c_zombie");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  // Case 2.4 — sql_alias write references an alias that isn't declared
  // in expression.value.
  it("rejects when a sql_alias write references an undeclared alias", async () => {
    mockWideTableStatementCacheGet
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_parcel_id", pgType: "text" }],
      })
      .mockResolvedValueOnce({
        columns: [{ columnName: "acreage", pgType: "numeric" }],
      });

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "sql" as const,
        value: "ST_Area(geometry::geography) / 4047 AS acreage",
        writes: [
          {
            targetConnectorEntityId: TARGET_ID,
            column: "acreage",
            // Alias 'square_meters' isn't declared in the projection.
            valueFrom: { kind: "sql_alias" as const, alias: "square_meters" },
          },
        ],
      },
    })) as { code: string; message?: string; details?: { alias?: string } };

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(result.details?.alias).toBe("square_meters");
    expect(result.message).toContain("square_meters");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  // Case 2.6 — constant value that can't cast to the target column's
  // pgType. The cast check goes through BulkTransformService.canCastConstant
  // which the test mock controls.
  it("rejects when a constant write's value can't cast to the target column's pgType", async () => {
    mockWideTableStatementCacheGet
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_parcel_id", pgType: "text" }],
      })
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_count", pgType: "bigint" }],
      });
    mockCanCastConstant.mockResolvedValueOnce(false);

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "sql" as const,
        value: "1 AS dummy",
        writes: [
          {
            targetConnectorEntityId: TARGET_ID,
            column: "c_count",
            valueFrom: { kind: "constant" as const, value: "not a number" },
          },
        ],
      },
    })) as {
      code: string;
      message?: string;
      details?: { pgType?: string };
    };

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(result.details?.pgType).toBe("bigint");
    expect(result.message).toContain("bigint");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  // Case 2.7 — source_column write references a column that doesn't
  // exist on the source's wide table.
  it("rejects when a source_column write names a column missing from the source", async () => {
    mockWideTableStatementCacheGet
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_parcel_id", pgType: "text" }],
      })
      .mockResolvedValueOnce({
        columns: [{ columnName: "c_copy", pgType: "text" }],
      });

    const result = (await exec({
      ...VALID_INPUT,
      expression: {
        kind: "sql" as const,
        value: "1 AS dummy",
        writes: [
          {
            targetConnectorEntityId: TARGET_ID,
            column: "c_copy",
            valueFrom: {
              kind: "source_column" as const,
              column: "c_zombie",
            },
          },
        ],
      },
    })) as {
      code: string;
      message?: string;
      details?: { write?: { column: string } };
    };

    expect(result.code).toBe(ApiCode.BULK_JOB_EXPRESSION_INVALID);
    expect(result.message).toContain("c_zombie");
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  it("rejects when keyField is not a wide-column on the source", async () => {
    mockWideTableStatementCacheGet.mockResolvedValueOnce({
      columns: [
        { columnName: "c_id", pgType: "text" },
        { columnName: "c_diameter_km_min", pgType: "numeric" },
      ],
    });
    const result = (await exec({
      ...VALID_INPUT,
      keyField: "asteroid_id",
    })) as { code: string; details?: { availableColumns?: string[] } };
    expect(result.code).toBe(ApiCode.BULK_JOB_KEY_FIELD_INVALID);
    expect(result.details?.availableColumns).toEqual(
      expect.arrayContaining(["c_id", "c_diameter_km_min"])
    );
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });

  describe("the key rule (#1418)", () => {
    const SOURCE_ID = VALID_INPUT.sourceConnectorEntityId;
    const write = (targetConnectorEntityId: string, column: string) => ({
      targetConnectorEntityId,
      column,
      valueFrom: { kind: "sql_alias" as const, alias: column },
    });
    const sqlExpression = (
      writes: ReturnType<typeof write>[],
      value = "ST_Area(geometry::geography) / 4047 AS acreage"
    ) => ({ kind: "sql" as const, value, writes });

    it("enqueues a job whose writes all target the source, with no keyField in its metadata", async () => {
      const result = (await exec({
        sourceConnectorEntityId: SOURCE_ID,
        expression: sqlExpression([write(SOURCE_ID, "acreage")]),
      })) as { jobId?: string; code?: string };

      expect(result.code).toBeUndefined();
      expect(result.jobId).toBe("job-created-1");
      const metadata = mockEnqueueExclusive.mock.calls[0][1].metadata as Record<
        string,
        unknown
      >;
      expect(metadata).not.toHaveProperty("keyField");
      expect(metadata.targetConnectorEntityIds).toEqual([SOURCE_ID]);
    });

    it("refuses a keyField when every write targets the source, before enqueue", async () => {
      const result = (await exec({
        sourceConnectorEntityId: SOURCE_ID,
        expression: sqlExpression([write(SOURCE_ID, "acreage")]),
        keyField: "c_parcel_id",
      })) as { code: string; recommendation?: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_KEY_FIELD_NOT_ALLOWED);
      expect(result.recommendation).toBe("Leave out keyField.");
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("requires a keyField when a write targets another entity, naming that target", async () => {
      const result = (await exec({
        sourceConnectorEntityId: SOURCE_ID,
        expression: VALID_INPUT.expression,
      })) as {
        code: string;
        details?: { targetConnectorEntityIds?: string[] };
      };

      expect(result.code).toBe(ApiCode.BULK_JOB_KEY_FIELD_REQUIRED);
      expect(result.details?.targetConnectorEntityIds).toEqual([TARGET_ID]);
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("names only the other targets when a mixed job has no keyField", async () => {
      const result = (await exec({
        sourceConnectorEntityId: SOURCE_ID,
        expression: sqlExpression([
          write(SOURCE_ID, "acreage"),
          write(TARGET_ID, "acreage"),
        ]),
      })) as {
        code: string;
        details?: { targetConnectorEntityIds?: string[] };
      };

      expect(result.code).toBe(ApiCode.BULK_JOB_KEY_FIELD_REQUIRED);
      expect(result.details?.targetConnectorEntityIds).toEqual([TARGET_ID]);
    });

    it("enqueues a mixed job with a valid keyField", async () => {
      const result = (await exec({
        sourceConnectorEntityId: SOURCE_ID,
        expression: sqlExpression([
          write(SOURCE_ID, "acreage"),
          write(TARGET_ID, "acreage"),
        ]),
        keyField: "c_parcel_id",
      })) as { jobId?: string; code?: string };

      expect(result.code).toBeUndefined();
      expect(result.jobId).toBe("job-created-1");
      const metadata = mockEnqueueExclusive.mock.calls[0][1].metadata as Record<
        string,
        unknown
      >;
      expect(metadata.keyField).toBe("c_parcel_id");
    });

    it("still refuses an unknown keyField on a write to another entity", async () => {
      const result = (await exec({
        ...VALID_INPUT,
        keyField: "parcel_number",
      })) as { code: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_KEY_FIELD_INVALID);
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });
  });

  describe("targetPlans (#1441)", () => {
    it("names each target's match and whether it can add records", () => {
      const plans = targetPlans({
        targetConnectorEntityIds: ["src", "col", "key"],
        sourceConnectorEntityId: "src",
        matchBy: [{ targetConnectorEntityId: "col", column: "c_loan" }],
        labels: new Map([
          ["src", "adv_keys"],
          ["col", "ledger"],
        ]),
      });

      expect(plans).toEqual([
        {
          targetConnectorEntityId: "src",
          target: "adv_keys",
          matchedBy: "record",
          addsRecords: false,
          summary: `"adv_keys" fills its own records and adds none.`,
        },
        {
          targetConnectorEntityId: "col",
          target: "ledger",
          matchedBy: "column",
          matchColumn: "c_loan",
          addsRecords: false,
          summary: `"ledger" fills the records whose c_loan matches a key and adds none.`,
        },
        {
          targetConnectorEntityId: "key",
          target: "key",
          matchedBy: "source_id",
          addsRecords: true,
          summary: `"key" fills the record whose source_id matches a key, and adds a record for each key none holds.`,
        },
      ]);
    });
  });

  describe("matchBy: fill another entity by its column (#1441)", () => {
    const SOURCE_ID = VALID_INPUT.sourceConnectorEntityId;
    const OTHER_ID = "ce-other";
    const write = (targetConnectorEntityId: string, column = "acreage") => ({
      targetConnectorEntityId,
      column,
      valueFrom: { kind: "sql_alias" as const, alias: "acreage" },
    });
    const input = (
      matchBy: Array<{ targetConnectorEntityId: string; column: string }>,
      writes = [write(TARGET_ID)]
    ) => ({
      ...VALID_INPUT,
      expression: { ...VALID_INPUT.expression, writes },
      matchBy,
    });
    const metadata = () =>
      mockEnqueueExclusive.mock.calls[0][1].metadata as Record<string, unknown>;

    it("enqueues each entry with its column's type", async () => {
      const result = (await exec(
        input([{ targetConnectorEntityId: TARGET_ID, column: "c_id" }])
      )) as { jobId?: string; code?: string };

      expect(result.code).toBeUndefined();
      expect(metadata().matchBy).toEqual([
        { targetConnectorEntityId: TARGET_ID, column: "c_id", pgType: "text" },
      ]);
    });

    it("says per target in its result how it's matched and whether it can add records", async () => {
      const result = (await exec(
        input(
          [{ targetConnectorEntityId: TARGET_ID, column: "c_id" }],
          [write(TARGET_ID), write(OTHER_ID)]
        )
      )) as {
        message: string;
        targets: Array<{
          targetConnectorEntityId: string;
          addsRecords: boolean;
        }>;
      };

      expect(
        result.targets.map((t) => [t.targetConnectorEntityId, t.addsRecords])
      ).toEqual([
        [OTHER_ID, true],
        [TARGET_ID, false],
      ]);
      expect(result.message).toContain(
        `"label of ${TARGET_ID}" fills the records whose c_id matches a key and adds none.`
      );
      expect(result.message).toContain(
        `"label of ${OTHER_ID}" fills the record whose source_id matches a key, and adds a record for each key none holds.`
      );
    });

    it("leaves matchBy out of the metadata when it isn't given", async () => {
      await exec();
      expect(metadata()).not.toHaveProperty("matchBy");
    });

    it("enqueues a job filling one target by a number column and upserting another", async () => {
      const result = (await exec(
        input(
          [{ targetConnectorEntityId: TARGET_ID, column: "c_diameter_km_min" }],
          [write(TARGET_ID), write(OTHER_ID)]
        )
      )) as { jobId?: string; code?: string };

      expect(result.code).toBeUndefined();
      expect(metadata().matchBy).toEqual([
        {
          targetConnectorEntityId: TARGET_ID,
          column: "c_diameter_km_min",
          pgType: "numeric",
        },
      ]);
    });

    it("refuses an entry for the source entity", async () => {
      const result = (await exec(
        input(
          [{ targetConnectorEntityId: SOURCE_ID, column: "c_id" }],
          [write(SOURCE_ID), write(TARGET_ID)]
        )
      )) as { code: string; message: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_TARGET_INVALID);
      expect(result.message).toContain("filled by record id");
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("refuses an entry for a target no write uses", async () => {
      const result = (await exec(
        input([{ targetConnectorEntityId: OTHER_ID, column: "c_id" }])
      )) as { code: string; message: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_TARGET_INVALID);
      expect(result.message).toContain(OTHER_ID);
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("refuses two entries for one target", async () => {
      const result = (await exec(
        input([
          { targetConnectorEntityId: TARGET_ID, column: "c_id" },
          { targetConnectorEntityId: TARGET_ID, column: "c_parcel_id" },
        ])
      )) as { code: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_TARGET_INVALID);
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("refuses a column the target doesn't have, naming it", async () => {
      const result = (await exec(
        input([{ targetConnectorEntityId: TARGET_ID, column: "c_loan" }])
      )) as { code: string; message: string; recommendation?: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_COLUMN_INVALID);
      expect(result.message).toContain("c_loan");
      expect(result.recommendation).toBeDefined();
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("refuses a column that isn't text or a number, naming its type", async () => {
      mockWideTableStatementCacheGet.mockResolvedValue({
        columns: [
          { columnName: "c_parcel_id", pgType: "text" },
          { columnName: "c_opened", pgType: "date" },
          { columnName: "acreage", pgType: "numeric" },
        ],
      });

      const result = (await exec(
        input([{ targetConnectorEntityId: TARGET_ID, column: "c_opened" }])
      )) as { code: string; message: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_COLUMN_TYPE);
      expect(result.message).toContain("c_opened");
      expect(result.message).toContain("date");
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });

    it("refuses a write to the column the target is matched on", async () => {
      const result = (await exec(
        input([{ targetConnectorEntityId: TARGET_ID, column: "acreage" }])
      )) as { code: string; message: string };

      expect(result.code).toBe(ApiCode.BULK_JOB_MATCH_COLUMN_WRITTEN);
      expect(result.message).toContain("acreage");
      expect(mockEnqueueExclusive).not.toHaveBeenCalled();
    });
  });

  it("threads portalId + organizationId + stationId + userId into the job metadata", async () => {
    await exec();
    const metadata = mockEnqueueExclusive.mock.calls[0][1].metadata as Record<
      string,
      unknown
    >;
    expect(metadata.portalId).toBe(PORTAL_ID);
    expect(metadata.organizationId).toBe(ORG_ID);
    // stationId + userId are the ids the worker reads back to call
    // lookupBulkDispatchable for tool-kind expressions. Missing
    // stationId would fail the job even when the pre-flight passed.
    expect(metadata.stationId).toBe(STATION_ID);
    expect(metadata.userId).toBe(USER_ID);
    expect(metadata.sourceConnectorEntityId).toBe(
      VALID_INPUT.sourceConnectorEntityId
    );
  });

  it("computes estimatedSeconds based on expectedRecords", async () => {
    mockCountSourceRows.mockResolvedValueOnce(50_000);
    const result = (await exec()) as { estimatedSeconds: number };
    // Rough seconds: small enough to fit comfortably; just assert positive
    expect(result.estimatedSeconds).toBeGreaterThan(0);
  });
});

// #811: the lock gate refuses this tool before it runs (and so before the
// cost gate inside it admits the call), reading the entity ids from the
// tool's real input through `TOOL_AUTHORIZATION`'s `entityIdArgs`.
describe("TransformEntityRecordsTool — behind the lock gate (#811)", () => {
  it("is refused before it runs when its source or a target is locked", async () => {
    const { wrapWithLockGate } =
      await import("../../services/lock-gate.service.js");
    const { TOOL_AUTHORIZATION } = await import("@portalai/core/registries");
    jest.clearAllMocks();
    mockAssertNoneRunning
      .mockReset()
      .mockRejectedValue(
        new ApiError(
          409,
          ApiCode.ENTITY_LOCKED_BY_JOB,
          "Sync is running on this connector."
        )
      );

    const tools = { transform_entity_records: buildTool() };
    wrapWithLockGate(
      tools as never,
      { organizationId: ORG_ID },
      (name) => TOOL_AUTHORIZATION[name]
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = await (tools.transform_entity_records as any).execute(
      VALID_INPUT,
      {
        toolCallId: "t",
        messages: [],
        abortSignal: new AbortController().signal,
      }
    );

    expect(out).toEqual({
      error: expect.objectContaining({ code: ApiCode.ENTITY_LOCKED_BY_JOB }),
    });
    expect(mockAssertNoneRunning).toHaveBeenCalledTimes(1);
    expect(mockAssertNoneRunning).toHaveBeenCalledWith(
      [
        { kind: "connectorEntity", id: "ce-source" },
        { kind: "connectorEntity", id: TARGET_ID },
      ],
      { organizationId: ORG_ID }
    );
    // The tool body never ran.
    expect(mockFindEntityById).not.toHaveBeenCalled();
    expect(mockCountSourceRows).not.toHaveBeenCalled();
    expect(mockEnqueueExclusive).not.toHaveBeenCalled();
  });
});

describe("TransformEntityRecordsTool — expression guidance (#1417)", () => {
  // The compute breaks ties on the record id except where they're meant to
  // match; the agent says which when it explains the values.
  it("says how a window's ties are broken", () => {
    const text = JSON.stringify(
      (
        new TransformEntityRecordsTool().schema as unknown as {
          toJSONSchema?: () => unknown;
        }
      ).toJSONSchema?.() ?? new TransformEntityRecordsTool().schema
    );
    expect(text).toContain(
      "Ties in the window's order break on `entity_record_id`, except RANK-type functions"
    );
  });
});

describe("TransformEntityRecordsTool — a keyed write adds records (#1422)", () => {
  it("says a key no record holds adds a record, and why row-position imports match nothing", () => {
    const { description } = new TransformEntityRecordsTool();
    expect(description).toContain(
      "it fills the record whose `source_id` equals the key, and adds a record for each key no record holds"
    );
    expect(description).toContain("`source_id`s like `row-2`");
  });

  it("says matchBy fills a target's records by its own column and never adds one (#1441)", () => {
    const { description } = new TransformEntityRecordsTool();
    expect(description).toContain("pass `matchBy`");
    expect(description).toContain("never adds a record");
  });

  it("matches its mirror in the built-in toolpacks", async () => {
    const { BUILTIN_TOOLPACKS } = await import("@portalai/core/registries");
    const mirror = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
      (t) => t.name === "transform_entity_records"
    );
    expect(mirror?.description).toBe(
      new TransformEntityRecordsTool().description
    );
  });
});
