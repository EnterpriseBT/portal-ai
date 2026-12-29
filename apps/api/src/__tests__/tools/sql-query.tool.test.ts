/* global AbortController */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockAnalyticsSqlQuery = jest.fn<() => Promise<unknown>>();
const mockProduce = jest.fn<() => Promise<unknown>>();
const mockExplainSqlQuery =
  jest.fn<() => Promise<{ totalCost: number; estimatedRows: number }>>();
const mockJobsCreate = jest.fn<() => Promise<{ id: string }>>();
const mockAwaitJobTerminal = jest.fn<() => Promise<unknown>>();
const mockRecordRejection = jest.fn<() => Promise<void>>();
const mockValidateAck =
  jest.fn<
    () => Promise<{ ok: true } | { ok: false; reason: "missing" | "stale" }>
  >();

jest.unstable_mockModule("../../services/analytics.service.js", () => ({
  AnalyticsService: {
    sqlQuery: mockAnalyticsSqlQuery,
  },
}));

jest.unstable_mockModule("../../services/portal-sql-handle.service.js", () => ({
  PortalSqlHandleService: {
    produce: mockProduce,
  },
}));

jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  stationScope: (stationId: string) => ({ kind: "station", stationId }),
  SOURCE_VIEW_KEY: "source",
  userPrincipal: (userId: string) => ({ type: "user", userId }),
  sessionExecutionKey: (p: {
    type: string;
    userId?: string;
    groupId?: string;
  }) => `${p.type}:${p.userId ?? p.groupId}`,
  PortalSqlService: {
    explainSqlQuery: mockExplainSqlQuery,
  },
}));

const mockJobsCancel = jest.fn<(id: string) => Promise<unknown>>(
  async () => ({})
);
jest.unstable_mockModule("../../services/jobs.service.js", () => ({
  JobsService: {
    create: mockJobsCreate,
    cancel: mockJobsCancel,
  },
}));

const mockAtOrgCap = jest.fn<() => Promise<boolean>>(async () => false);
jest.unstable_mockModule("../../services/job-events.service.js", () => ({
  JobEventsService: { atOrgCap: mockAtOrgCap },
}));

jest.unstable_mockModule("../../utils/await-job-terminal.util.js", () => ({
  awaitJobTerminal: mockAwaitJobTerminal,
}));

jest.unstable_mockModule(
  "../../services/cost-acknowledgement.service.js",
  () => ({
    CostAcknowledgementService: {
      recordRejection: mockRecordRejection,
      validate: mockValidateAck,
    },
    computeSqlQuerySignature: () => "sig-fixed",
  })
);

// `environment` is NOT mocked — the real default
// SQL_QUERY_JOB_COST_THRESHOLD (1_000_000) is what the escalation tests
// straddle (totalCost 2_000_000 escalates; 10 runs sync). Mocking the
// whole module would strip LOG_LEVEL and break the shared logger.
const { SqlQueryTool } = await import("../../tools/sql-query.tool.js");
const { ApiError } = await import("../../services/http.service.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");

beforeEach(() => {
  jest.clearAllMocks();
});

/**
 * The durable pipeline every SQL-backed result now carries (#349) — both
 * helpers below build with the same station/org and run the same SQL, so the
 * inline assertions expect exactly this alongside their rows.
 */
const INLINE_PIPELINE = {
  sql: "SELECT * FROM things",
  stationId: "station-1",
  organizationId: "org-1",
};

/** Build with NO portal context → synchronous-only path (no escalation). */
async function execSync(sql = "SELECT * FROM things") {
  const t = new SqlQueryTool().build("station-1", "org-1", "user-1");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (t as any).execute(
    { sql },
    { toolCallId: "t", messages: [], abortSignal: new AbortController().signal }
  );
}

/** Build WITH portal context → job-tier escalation wired (#130 E1b). */
async function execEsc(
  input: { sql?: string; acknowledgeCost?: boolean } = {}
) {
  const t = new SqlQueryTool().build(
    "station-1",
    "org-1",
    "user-1",
    "portal-1"
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (t as any).execute(
    { sql: "SELECT * FROM things", ...input },
    { toolCallId: "t", messages: [], abortSignal: new AbortController().signal }
  );
}

describe("SqlQueryTool — inline-vs-handle branch (Phase 3)", () => {
  it("returns inline rows when row count ≤ INLINE_ROWS_THRESHOLD", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ x: i }));
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows });

    const result = await execSync();

    expect(result).toEqual({ rows, pipeline: INLINE_PIPELINE });
    expect(mockProduce).not.toHaveBeenCalled();
  });

  it("returns inline at exactly the threshold (100 rows)", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ x: i }));
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows });

    const result = await execSync();

    expect(result).toEqual({ rows, pipeline: INLINE_PIPELINE });
    expect(mockProduce).not.toHaveBeenCalled();
  });

  it("falls through to handle path when row count > INLINE_ROWS_THRESHOLD", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ x: i }));
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows });
    mockProduce.mockResolvedValueOnce({
      envelope: {
        queryHandle: "qh-x",
        rowCount: 200,
        schema: [{ name: "x", type: "integer" }],
        truncated: false,
        samplePeek: rows.slice(0, 10),
      },
    });

    const result = await execSync();

    expect(mockProduce).toHaveBeenCalledTimes(1);
    expect(mockProduce).toHaveBeenCalledWith(
      expect.objectContaining({
        stationId: "station-1",
        organizationId: "org-1",
      })
    );
    expect((result as { queryHandle: string }).queryHandle).toBe("qh-x");
    expect((result as { rowCount: number }).rowCount).toBe(200);
  });

  it("falls through to handle path when the inline response is truncated by the row cap", async () => {
    mockAnalyticsSqlQuery.mockResolvedValueOnce({
      rows: Array.from({ length: 500 }, (_, i) => ({ x: i })),
      truncated: true,
      totalCount: 5_000,
      hint: "result truncated",
    });
    mockProduce.mockResolvedValueOnce({
      envelope: {
        queryHandle: "qh-y",
        rowCount: 5_000,
        schema: [],
        truncated: false,
        samplePeek: [],
      },
    });

    const result = await execSync();
    expect((result as { queryHandle: string }).queryHandle).toBe("qh-y");
  });

  it("falls through to handle path when the inline response was collapsed to a sample", async () => {
    mockAnalyticsSqlQuery.mockResolvedValueOnce({
      truncated: true,
      sample: [{ x: 1 }],
      totalCount: 10_000_000,
      columnSizes: { x: 4 },
      hint: "too big",
    });
    mockProduce.mockResolvedValueOnce({
      envelope: {
        queryHandle: "qh-z",
        rowCount: 10_000_000,
        schema: [],
        truncated: true,
        samplePeek: [],
      },
    });
    const result = await execSync();
    expect((result as { queryHandle: string }).queryHandle).toBe("qh-z");
  });

  it("does NOT probe EXPLAIN when there is no portal context", async () => {
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });
    await execSync();
    expect(mockExplainSqlQuery).not.toHaveBeenCalled();
  });
});

describe("SqlQueryTool — job-tier escalation (#130 E1b)", () => {
  it("escalates predictively when EXPLAIN cost crosses the threshold", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 2_000_000,
      estimatedRows: 5_000_000,
    });

    await expect(execEsc()).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED,
    });
    // No wasted synchronous attempt, and the rejection is recorded.
    expect(mockAnalyticsSqlQuery).not.toHaveBeenCalled();
    expect(mockRecordRejection).toHaveBeenCalledWith(
      "portal-1",
      "sig-fixed",
      expect.any(Number)
    );
  });

  it("runs synchronously when EXPLAIN cost is under the threshold", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 10,
      estimatedRows: 5,
    });
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });

    const result = await execEsc();

    expect(result).toEqual({ rows: [{ x: 1 }], pipeline: INLINE_PIPELINE });
    expect(mockRecordRejection).not.toHaveBeenCalled();
    expect(mockJobsCreate).not.toHaveBeenCalled();
  });

  it("degrades to the sync path when the EXPLAIN probe itself throws", async () => {
    mockExplainSqlQuery.mockRejectedValueOnce(new Error("explain blew up"));
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });

    const result = await execEsc();

    expect(result).toEqual({ rows: [{ x: 1 }], pipeline: INLINE_PIPELINE });
    expect(mockRecordRejection).not.toHaveBeenCalled();
  });

  it("escalates via the 30s timeout backstop when the sync run times out", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 10,
      estimatedRows: 5,
    });
    mockAnalyticsSqlQuery.mockRejectedValueOnce(
      new ApiError(400, ApiCode.PORTAL_SQL_TIMEOUT, "query timed out (30s)")
    );

    await expect(execEsc()).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED,
    });
    expect(mockRecordRejection).toHaveBeenCalledTimes(1);
  });

  it("returns a non-timeout refusal without escalating (#1426)", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 10,
      estimatedRows: 5,
    });
    mockAnalyticsSqlQuery.mockRejectedValueOnce(
      new ApiError(400, ApiCode.PORTAL_SQL_FORBIDDEN, "nope")
    );

    await expect(execEsc()).resolves.toMatchObject({
      success: false,
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
    });
    expect(mockRecordRejection).not.toHaveBeenCalled();
  });

  // #1426: a refusal is a result the agent can act on, not a crash.
  it("keeps the cost estimate on the cost rejection it returns", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 2_000_000,
      estimatedRows: 5_000_000,
    });

    await expect(execEsc()).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_COST_NOT_ACKNOWLEDGED,
      recommendation: expect.any(String),
      details: { estimatedCost: 2_000_000, estimatedRows: 5_000_000 },
    });
  });

  it("returns the EXPLAIN probe's refusal without running the query again", async () => {
    mockExplainSqlQuery.mockRejectedValueOnce(
      new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        "schema-qualified relation not allowed: pg_catalog.pg_class"
      )
    );

    await expect(execEsc()).resolves.toMatchObject({
      success: false,
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
      message: "schema-qualified relation not allowed: pg_catalog.pg_class",
    });
    expect(mockAnalyticsSqlQuery).not.toHaveBeenCalled();
  });

  it("falls back to the sync path when the EXPLAIN probe times out", async () => {
    mockExplainSqlQuery.mockRejectedValueOnce(
      new ApiError(400, ApiCode.PORTAL_SQL_TIMEOUT, "query timed out (30s)")
    );
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });

    await expect(execEsc()).resolves.toEqual({
      rows: [{ x: 1 }],
      pipeline: INLINE_PIPELINE,
    });
  });

  it("falls back to the sync path when the EXPLAIN probe fails with a 5xx", async () => {
    mockExplainSqlQuery.mockRejectedValueOnce(
      new ApiError(503, ApiCode.DB_ADMISSION_TIMEOUT, "busy")
    );
    mockAnalyticsSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });

    await expect(execEsc()).resolves.toEqual({
      rows: [{ x: 1 }],
      pipeline: INLINE_PIPELINE,
    });
  });

  it("still throws a server failure from the sync path", async () => {
    mockExplainSqlQuery.mockResolvedValueOnce({
      totalCost: 10,
      estimatedRows: 5,
    });
    const fault = new ApiError(
      500,
      ApiCode.TOOL_EXECUTION_FAILED,
      "Database error (XX000)"
    );
    mockAnalyticsSqlQuery.mockRejectedValueOnce(fault);

    // handleToolError stores the generic failure; no raw text is returned.
    await expect(execEsc()).rejects.toBe(fault);
  });

  it("on retry-with-ack (valid) enqueues the job and returns the handle envelope", async () => {
    mockValidateAck.mockResolvedValueOnce({ ok: true });
    mockJobsCreate.mockResolvedValueOnce({ id: "job-1" });
    mockAwaitJobTerminal.mockResolvedValueOnce({
      status: "completed",
      result: {
        queryHandle: "qh-job",
        rowCount: 9_000,
        schema: [],
        truncated: false,
        samplePeek: [],
      },
      error: null,
    });

    const result = await execEsc({ acknowledgeCost: true });

    expect(mockExplainSqlQuery).not.toHaveBeenCalled();
    expect(mockJobsCreate).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        type: "sql_query",
        organizationId: "org-1",
        metadata: expect.objectContaining({
          sql: "SELECT * FROM things",
          stationId: "station-1",
          organizationId: "org-1",
        }),
      })
    );
    expect(result).toMatchObject({ type: "data-table", queryHandle: "qh-job" });
    // #1038: an escalated table re-runs like a synchronous one, so it's kept
    // as a recipe (it had none, and was stored as not kept).
    expect(result).toMatchObject({ pipeline: INLINE_PIPELINE });
  });

  it("refuses retry-with-ack when the acknowledgement is invalid (no prior rejection)", async () => {
    mockValidateAck.mockResolvedValueOnce({ ok: false, reason: "missing" });

    await expect(execEsc({ acknowledgeCost: true })).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID,
    });
    expect(mockJobsCreate).not.toHaveBeenCalled();
  });

  it("surfaces a cancelled escalated job as SQL_QUERY_JOB_CANCELLED", async () => {
    mockValidateAck.mockResolvedValueOnce({ ok: true });
    mockJobsCreate.mockResolvedValueOnce({ id: "job-2" });
    mockAwaitJobTerminal.mockResolvedValueOnce({
      status: "cancelled",
      result: null,
      error: null,
    });

    await expect(execEsc({ acknowledgeCost: true })).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_JOB_CANCELLED,
    });
  });

  // #1459 code review: an escalated query can wait behind the
  // organization's other queries, so the turn waits a bounded time: the
  // query's own 120s plus a queue allowance.
  it("awaits the job with a deadline covering queue time and the query's timeout", async () => {
    mockValidateAck.mockResolvedValueOnce({ ok: true });
    mockJobsCreate.mockResolvedValueOnce({ id: "job-4" });
    mockAwaitJobTerminal.mockResolvedValueOnce({
      status: "completed",
      result: { queryHandle: "qh", rowCount: 1, schema: [], truncated: false },
      error: null,
    });

    await execEsc({ acknowledgeCost: true });

    expect(mockAwaitJobTerminal).toHaveBeenCalledWith(
      "job-4",
      expect.objectContaining({ deadlineMs: 180_000 })
    );
  });

  it.each([true, false])(
    "answers a query past its deadline with SQL_QUERY_JOB_TIMED_OUT and cancels it (queued: %s)",
    async (queued) => {
      mockValidateAck.mockResolvedValueOnce({ ok: true });
      mockJobsCreate.mockResolvedValueOnce({ id: "job-5" });
      mockAtOrgCap.mockResolvedValueOnce(queued);
      mockAwaitJobTerminal.mockResolvedValueOnce({
        status: queued ? "pending" : "active",
        result: null,
        error: null,
        timedOut: true,
      });

      const result = await execEsc({ acknowledgeCost: true });

      expect(result).toMatchObject({
        success: false,
        code: ApiCode.SQL_QUERY_JOB_TIMED_OUT,
        details: { jobId: "job-5", queued },
      });
      expect(String((result as { message: string }).message)).toMatch(
        queued ? /Queued/ : /didn't finish/
      );
      expect(mockJobsCancel).toHaveBeenCalledWith("job-5");
    }
  );

  it("surfaces a failed escalated job as SQL_QUERY_JOB_FAILED", async () => {
    mockValidateAck.mockResolvedValueOnce({ ok: true });
    mockJobsCreate.mockResolvedValueOnce({ id: "job-3" });
    mockAwaitJobTerminal.mockResolvedValueOnce({
      status: "failed",
      result: null,
      error: "boom",
    });

    await expect(execEsc({ acknowledgeCost: true })).resolves.toMatchObject({
      success: false,
      code: ApiCode.SQL_QUERY_JOB_FAILED,
    });
  });
});

// #1370: the gate's and Postgres's function refusals name no tool; sql_query,
// which declares function_lookup as a companion, adds the pointer.
describe("SqlQueryTool — function refusals point at function_lookup (#1370)", () => {
  it("ends an unknown function's message with a sentence that finds one", async () => {
    mockAnalyticsSqlQuery.mockRejectedValueOnce(
      new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        "function not allowed: foo_bar",
        { reason: "unknown_function", function: "foo_bar" }
      )
    );
    await expect(execSync()).resolves.toMatchObject({
      success: false,
      message:
        "function not allowed: foo_bar. Call `function_lookup` to find a function that does this.",
    });
  });

  it.each(["wrong_arity", "wrong_argument_types", "not_a_window_function"])(
    "adds the pointer to a %s refusal",
    async (reason) => {
      mockAnalyticsSqlQuery.mockRejectedValueOnce(
        new ApiError(
          400,
          ApiCode.PORTAL_SQL_FORBIDDEN,
          "MARGIN takes 2 arguments, got 1.",
          {
            reason,
            function: "MARGIN",
          }
        )
      );
      await expect(execSync()).resolves.toMatchObject({
        success: false,
        code: ApiCode.PORTAL_SQL_FORBIDDEN,
        message:
          "MARGIN takes 2 arguments, got 1. Call `function_lookup` for its arguments and an example.",
        details: { reason, function: "MARGIN", lookupTool: "function_lookup" },
      });
    }
  );

  it("leaves any other refusal as it was", async () => {
    const refusal = new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "schema-qualified function not allowed: platform.margin",
      { reason: "schema_qualified_function" }
    );
    mockAnalyticsSqlQuery.mockRejectedValueOnce(refusal);
    await expect(execSync()).resolves.toEqual({
      success: false,
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
      message: "schema-qualified function not allowed: platform.margin",
      details: { reason: "schema_qualified_function" },
    });
  });
});
