import {
  JOB_CAP_KEY,
  JOB_QUEUE_CLASS,
  JobModel,
  JobModelFactory,
  JobProgressDetailSchema,
  JobSchema,
  JobStatusEnum,
  JobTypeEnum,
  TERMINAL_JOB_STATUSES,
  isJobWaitingToStart,
  jobWaitState,
} from "../../models/job.model.js";
import {
  UUID_REGEX,
  StubIDFactory,
  buildCoreModelFactory,
} from "../test-utils.js";
import type { Job } from "../../models/job.model.js";

// ── Helpers ──────────────────────────────────────────────────────────

function buildValidJob(overrides: Partial<Job> = {}): Partial<Job> {
  return {
    id: "job-1",
    created: Date.now(),
    createdBy: "user-1",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    organizationId: "org-1",
    type: "system_check",
    status: "pending",
    progress: 0,
    metadata: {},
    result: null,
    error: null,
    startedAt: null,
    completedAt: null,
    bullJobId: null,
    attempts: 0,
    maxAttempts: 3,
    lostExecutions: 0,
    errorDetails: null,
    lockScopes: [],
    progressDetail: null,
    waitingReason: null,
    ...overrides,
  };
}

describe("JobSchema", () => {
  it("should parse a valid job object", () => {
    const data = buildValidJob();
    const result = JobSchema.safeParse(data);
    expect(result.success).toBe(true);
  });

  it("should reject missing required fields", () => {
    const result = JobSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("should reject an invalid status value", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ status: "unknown" as never })
    );
    expect(result.success).toBe(false);
  });

  it("should reject an invalid type value", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ type: "invalid_type" as never })
    );
    expect(result.success).toBe(false);
  });

  it("should accept nullable fields as null", () => {
    const result = JobSchema.safeParse(
      buildValidJob({
        result: null,
        error: null,
        startedAt: null,
        completedAt: null,
        bullJobId: null,
      })
    );
    expect(result.success).toBe(true);
  });

  it("should accept result as a record", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ result: { recordsSynced: 42 } })
    );
    expect(result.success).toBe(true);
  });

  it("should accept metadata as a record", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ metadata: { connectorId: "c-1", batch: 5 } })
    );
    expect(result.success).toBe(true);
  });

  it("should accept a nonzero lostExecutions (#464)", () => {
    const result = JobSchema.safeParse(buildValidJob({ lostExecutions: 2 }));
    expect(result.success).toBe(true);
  });

  it("should reject a job missing lostExecutions (#464)", () => {
    const { lostExecutions: _omit, ...withoutLostExecutions } = buildValidJob();
    const result = JobSchema.safeParse(withoutLostExecutions);
    expect(result.success).toBe(false);
  });

  it("should reject a job missing lockScopes (#769)", () => {
    const { lockScopes: _omit, ...withoutLockScopes } = buildValidJob();
    const result = JobSchema.safeParse(withoutLockScopes);
    expect(result.success).toBe(false);
  });
});

describe("JobSchema.waitingReason (#1459)", () => {
  it("accepts null and org_limit", () => {
    expect(JobSchema.safeParse(buildValidJob()).success).toBe(true);
    expect(
      JobSchema.safeParse(buildValidJob({ waitingReason: "org_limit" })).success
    ).toBe(true);
  });

  it("rejects any other reason", () => {
    expect(
      JobSchema.safeParse(buildValidJob({ waitingReason: "capacity" as never }))
        .success
    ).toBe(false);
  });
});

describe("JOB_QUEUE_CLASS and JOB_CAP_KEY (#1459)", () => {
  const BULK = ["bulk_transform", "bulk_geocode", "bulk_action"];

  it("puts the three bulk types in the bulk class and every other type in pipeline", () => {
    for (const type of JobTypeEnum.options) {
      expect(JOB_QUEUE_CLASS[type]).toBe(
        BULK.includes(type) ? "bulk" : "pipeline"
      );
    }
  });

  it("caps sql_query under its own key and every other type under its class", () => {
    for (const type of JobTypeEnum.options) {
      expect(JOB_CAP_KEY[type]).toBe(
        type === "sql_query" ? "query" : JOB_QUEUE_CLASS[type]
      );
    }
  });
});

// #1459: why a pending job hasn't started, read the same way by the lock
// alerts, the Jobs pages and the API's lock refusal.
describe("jobWaitState and isJobWaitingToStart (#1459)", () => {
  const pending = {
    status: "pending" as const,
    waitingReason: null,
    startedAt: null,
  };

  it("is org_limit for a job held back by its organization's limit, started before or not", () => {
    expect(jobWaitState({ ...pending, waitingReason: "org_limit" })).toBe(
      "org_limit"
    );
    expect(
      jobWaitState({ ...pending, waitingReason: "org_limit", startedAt: 1 })
    ).toBe("org_limit");
  });

  it("is capacity for a pending job no worker has started", () => {
    expect(jobWaitState(pending)).toBe("capacity");
  });

  it("is retrying for a pending job that started before", () => {
    expect(jobWaitState({ ...pending, startedAt: 1 })).toBe("retrying");
  });

  it("is null for any status but pending", () => {
    for (const status of JobStatusEnum.options.filter((s) => s !== "pending")) {
      expect(
        jobWaitState({ status, waitingReason: "org_limit", startedAt: null })
      ).toBeNull();
    }
  });

  // #1459 code review: only a job held back by its organization's limit is
  // known to start by itself; one no worker has picked up may be stranded.
  it("counts only a job held back by its organization's limit as waiting to start", () => {
    expect(
      isJobWaitingToStart({ ...pending, waitingReason: "org_limit" })
    ).toBe(true);
    expect(isJobWaitingToStart(pending)).toBe(false);
    expect(isJobWaitingToStart({ ...pending, startedAt: 1 })).toBe(false);
    expect(
      isJobWaitingToStart({
        status: "active",
        waitingReason: null,
        startedAt: 1,
      })
    ).toBe(false);
  });
});

describe("JobStatusEnum", () => {
  it.each([
    "pending",
    "active",
    "completed",
    "failed",
    "stalled",
    "cancelled",
    "awaiting_confirmation",
  ])("should accept '%s'", (status) => {
    expect(JobStatusEnum.safeParse(status).success).toBe(true);
  });

  it("should reject an unknown status", () => {
    expect(JobStatusEnum.safeParse("running").success).toBe(false);
  });

  it("awaiting_confirmation should not be a terminal status", () => {
    expect(TERMINAL_JOB_STATUSES).not.toContain("awaiting_confirmation");
  });
});

describe("JobTypeEnum", () => {
  it("should accept 'system_check'", () => {
    expect(JobTypeEnum.safeParse("system_check").success).toBe(true);
  });

  it("should reject an unknown type", () => {
    expect(JobTypeEnum.safeParse("data_import").success).toBe(false);
  });
});

describe("JobModelFactory", () => {
  describe("constructor", () => {
    it("should accept a CoreModelFactory", () => {
      const factory = new JobModelFactory({
        coreModelFactory: buildCoreModelFactory(),
      });
      expect(factory).toBeInstanceOf(JobModelFactory);
    });
  });

  describe("create", () => {
    let factory: JobModelFactory;
    let stubIdFactory: StubIDFactory;

    beforeEach(() => {
      stubIdFactory = new StubIDFactory("job-id");
      factory = new JobModelFactory({
        coreModelFactory: buildCoreModelFactory(stubIdFactory),
      });
    });

    it("should return a JobModel instance", () => {
      const model = factory.create("user-1");
      expect(model).toBeInstanceOf(JobModel);
    });

    it("should assign the generated id", () => {
      const model = factory.create("user-1");
      expect(model.toJSON().id).toBe("job-id-1");
    });

    it("should set createdBy", () => {
      const model = factory.create("admin-42");
      expect(model.toJSON().createdBy).toBe("admin-42");
    });

    it("should set a created timestamp", () => {
      const before = Date.now();
      const model = factory.create("user-1");
      const after = Date.now();
      const created = model.toJSON().created;

      expect(created).toBeDefined();
      expect(created).toBeGreaterThanOrEqual(before);
      expect(created).toBeLessThanOrEqual(after);
    });

    it("should not set updated, updatedBy, deleted, or deletedBy", () => {
      const json = factory.create("user-1").toJSON();

      expect(json.updated).toBeNull();
      expect(json.updatedBy).toBeNull();
      expect(json.deleted).toBeNull();
      expect(json.deletedBy).toBeNull();
    });

    it("should produce unique ids across multiple calls", () => {
      const defaultFactory = new JobModelFactory({
        coreModelFactory: buildCoreModelFactory(),
      });
      const ids = new Set(
        Array.from({ length: 50 }, () => defaultFactory.create("u").toJSON().id)
      );
      expect(ids.size).toBe(50);
    });

    it("should produce UUID-formatted ids with the default IDFactory", () => {
      const defaultFactory = new JobModelFactory({
        coreModelFactory: buildCoreModelFactory(),
      });
      const model = defaultFactory.create("user-1");
      expect(model.toJSON().id).toMatch(UUID_REGEX);
    });

    it("should return a different instance on each call", () => {
      const a = factory.create("user-a");
      const b = factory.create("user-b");

      expect(a).not.toBe(b);
      expect(a.toJSON().id).not.toBe(b.toJSON().id);
    });

    it("should expose JobSchema via the schema getter", () => {
      const model = factory.create("user-1");
      const shape = model.schema.shape;
      expect(shape).toHaveProperty("organizationId");
      expect(shape).toHaveProperty("type");
      expect(shape).toHaveProperty("status");
      expect(shape).toHaveProperty("progress");
      expect(shape).toHaveProperty("metadata");
      expect(shape).toHaveProperty("bullJobId");
    });

    it("should allow updating job-specific fields after creation", () => {
      const model = factory.create("user-1");
      model.update({
        organizationId: "org-1",
        type: "system_check",
        status: "active",
        progress: 50,
        metadata: { source: "upload" },
        startedAt: Date.now(),
      });

      const json = model.toJSON();
      expect(json.organizationId).toBe("org-1");
      expect(json.type).toBe("system_check");
      expect(json.status).toBe("active");
      expect(json.progress).toBe(50);
      expect(json.metadata).toEqual({ source: "upload" });
      expect(json.id).toBe("job-id-1");
    });

    it("should pass validation when all required fields are set", () => {
      const model = factory.create("system");
      model.update({
        organizationId: "org-1",
        type: "system_check",
        status: "pending",
        progress: 0,
        metadata: {},
        result: null,
        error: null,
        startedAt: null,
        completedAt: null,
        bullJobId: null,
        attempts: 0,
        maxAttempts: 3,
        lostExecutions: 0,
        errorDetails: null,
        lockScopes: [],
        progressDetail: null,
        waitingReason: null,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });

      const result = model.validate();
      expect(result.success).toBe(true);
    });

    it("should fail validation when job-specific required fields are missing", () => {
      const model = factory.create("user-1");
      model.update({
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });

      const result = model.validate();
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((i) => i.path[0]);
        expect(paths).toContain("organizationId");
      }
    });
  });
});

// ── JobModel static helpers ──────────────────────────────────────

describe("JobModel.isTerminalStatus", () => {
  it.each(["completed", "failed", "cancelled"] as const)(
    "should return true for terminal status '%s'",
    (status) => {
      expect(JobModel.isTerminalStatus(status)).toBe(true);
    }
  );

  it.each(["pending", "active", "stalled", "awaiting_confirmation"] as const)(
    "should return false for non-terminal status '%s'",
    (status) => {
      expect(JobModel.isTerminalStatus(status)).toBe(false);
    }
  );
});

describe("JobModel.TERMINAL_STATUSES", () => {
  it("should equal TERMINAL_JOB_STATUSES", () => {
    expect(JobModel.TERMINAL_STATUSES).toEqual(TERMINAL_JOB_STATUSES);
  });

  it("should contain exactly completed, failed, and cancelled", () => {
    expect([...JobModel.TERMINAL_STATUSES].sort()).toEqual([
      "cancelled",
      "completed",
      "failed",
    ]);
  });
});

// ── BulkTransform (#85) ──────────────────────────────────────────────

import {
  BulkTransformExpressionSchema,
  BulkTransformMetadataSchema,
  BulkTransformResultSchema,
  BulkTransformWriteSchema,
  JOB_TYPE_SCHEMAS,
  DissolvePrecomputeMetadataSchema,
  DissolvePrecomputeResultSchema,
} from "../../models/job.model.js";
import { DEFAULT_BULK_BATCH } from "../../constants/large-data-ops.constants.js";

const TARGET = "ce-target";
const SOURCE = "ce-source";

const writeToolResult = (column: string) => ({
  targetConnectorEntityId: TARGET,
  column,
  valueFrom: { kind: "tool_result" as const },
});

const writeSqlAlias = (column: string, alias: string) => ({
  targetConnectorEntityId: TARGET,
  column,
  valueFrom: { kind: "sql_alias" as const, alias },
});

describe("BulkTransform schemas (#85, #99)", () => {
  it("JobTypeEnum includes bulk_transform", () => {
    expect(JobTypeEnum.safeParse("bulk_transform").success).toBe(true);
  });

  it("BulkTransformWriteSchema accepts all five valueFrom kinds", () => {
    const kinds: Array<{ kind: string; extra: Record<string, unknown> }> = [
      { kind: "tool_result", extra: {} },
      { kind: "tool_path", extra: { path: "a.b[0]" } },
      { kind: "sql_alias", extra: { alias: "acreage" } },
      { kind: "source_column", extra: { column: "c_id" } },
      { kind: "constant", extra: { value: 42 } },
    ];
    for (const { kind, extra } of kinds) {
      const parsed = BulkTransformWriteSchema.parse({
        targetConnectorEntityId: TARGET,
        column: "c_x",
        valueFrom: { kind, ...extra },
      });
      expect(parsed.valueFrom.kind).toBe(kind);
    }
  });

  it("BulkTransformWriteSchema rejects a write missing targetConnectorEntityId", () => {
    const result = BulkTransformWriteSchema.safeParse({
      column: "c_x",
      valueFrom: { kind: "tool_result" },
    });
    expect(result.success).toBe(false);
  });

  it("BulkTransformWriteSchema rejects a write missing column", () => {
    const result = BulkTransformWriteSchema.safeParse({
      targetConnectorEntityId: TARGET,
      valueFrom: { kind: "tool_result" },
    });
    expect(result.success).toBe(false);
  });

  it("BulkTransformMetadataSchema requires non-empty targetConnectorEntityIds", () => {
    const empty = BulkTransformMetadataSchema.safeParse({
      sourceConnectorEntityId: SOURCE,
      targetConnectorEntityIds: [],
      expression: {
        kind: "sql",
        value: "1 AS x",
        writes: [writeSqlAlias("c_x", "x")],
      },
      keyField: "k",
    });
    expect(empty.success).toBe(false);

    const missing = BulkTransformMetadataSchema.safeParse({
      sourceConnectorEntityId: SOURCE,
      expression: {
        kind: "sql",
        value: "1 AS x",
        writes: [writeSqlAlias("c_x", "x")],
      },
      keyField: "k",
    });
    expect(missing.success).toBe(false);
  });

  it("BulkTransformExpressionSchema (tool variant) rejects when writes is missing", () => {
    const result = BulkTransformExpressionSchema.safeParse({
      kind: "tool",
      ref: "compute_x",
    });
    expect(result.success).toBe(false);
  });

  it("BulkTransformExpressionSchema (tool variant) rejects when writes is empty", () => {
    const result = BulkTransformExpressionSchema.safeParse({
      kind: "tool",
      ref: "compute_x",
      writes: [],
    });
    expect(result.success).toBe(false);
  });

  it("BulkTransformResultSchema round-trips partialFailures with optional target + column and droppedByTarget[]", () => {
    const parsed = BulkTransformResultSchema.parse({
      recordsProcessed: 47000,
      recordsFailed: 3,
      durationMs: 998000,
      partialFailures: [
        // Tool-dispatch failure — no per-write target/column attribution.
        {
          sourceKey: "p-99",
          error: {
            success: false,
            message: "Tool call failed.",
            code: "BULK_DISPATCH_CALL_TIMEOUT",
            recommendation: "Retry; the hospital API returned a 500.",
          },
        },
        // Per-write failure — names the target + column that failed.
        {
          sourceKey: "p-42",
          targetConnectorEntityId: TARGET,
          column: "c_distance_km",
          error: {
            success: false,
            message: "Constraint violation on target write.",
            code: "BULK_DISPATCH_UPSERT_FAILED",
          },
        },
      ],
      droppedByTarget: [
        {
          targetConnectorEntityId: TARGET,
          droppedColumns: ["c_zombie"],
        },
      ],
      droppedRecords: 5,
      partialFailuresOmitted: 42,
    });
    expect(parsed.partialFailures?.[0].targetConnectorEntityId).toBeUndefined();
    expect(parsed.partialFailures?.[1].targetConnectorEntityId).toBe(TARGET);
    expect(parsed.partialFailures?.[1].column).toBe("c_distance_km");
    expect(parsed.droppedByTarget?.[0].droppedColumns).toEqual(["c_zombie"]);
    expect(parsed.partialFailuresOmitted).toBe(42);
  });

  it("BulkTransformMetadataSchema accepts an sql-kind expression with writes[]", () => {
    const parsed = BulkTransformMetadataSchema.parse({
      sourceConnectorEntityId: SOURCE,
      targetConnectorEntityIds: [TARGET],
      expression: {
        kind: "sql",
        value: "ST_Area(geometry::geography) / 4047 AS acreage",
        writes: [writeSqlAlias("c_acreage", "acreage")],
      },
      keyField: "parcel_id",
    });
    expect(parsed.expression.kind).toBe("sql");
    expect(parsed.batchSize).toBe(DEFAULT_BULK_BATCH);
  });

  it("BulkTransformMetadataSchema parses without a keyField when every write targets the source (#1418)", () => {
    const parsed = BulkTransformMetadataSchema.parse({
      sourceConnectorEntityId: SOURCE,
      targetConnectorEntityIds: [SOURCE],
      expression: {
        kind: "sql",
        value: "PMT(c_rate, c_term, c_principal) AS payment",
        writes: [
          {
            targetConnectorEntityId: SOURCE,
            column: "c_payment",
            valueFrom: { kind: "sql_alias", alias: "payment" },
          },
        ],
      },
    });
    expect(parsed.keyField).toBeUndefined();
  });

  it("BulkTransformMetadataSchema carries matchBy with each column's type (#1441)", () => {
    const base = {
      sourceConnectorEntityId: SOURCE,
      targetConnectorEntityIds: [TARGET],
      expression: {
        kind: "sql" as const,
        value: "c_name AS label",
        writes: [writeSqlAlias("c_label", "label")],
      },
      keyField: "c_loan",
    };
    expect(BulkTransformMetadataSchema.parse(base).matchBy).toBeUndefined();
    const parsed = BulkTransformMetadataSchema.parse({
      ...base,
      matchBy: [
        { targetConnectorEntityId: TARGET, column: "c_loan", pgType: "text" },
      ],
    });
    expect(parsed.matchBy).toEqual([
      { targetConnectorEntityId: TARGET, column: "c_loan", pgType: "text" },
    ]);
    expect(
      BulkTransformMetadataSchema.safeParse({
        ...base,
        matchBy: [
          {
            targetConnectorEntityId: TARGET,
            column: "c_on",
            pgType: "boolean",
          },
        ],
      }).success
    ).toBe(false);
  });

  it("BulkTransformMetadataSchema accepts a tool-kind expression with writes[]", () => {
    const parsed = BulkTransformMetadataSchema.parse({
      sourceConnectorEntityId: SOURCE,
      targetConnectorEntityIds: [TARGET],
      expression: {
        kind: "tool",
        ref: "compute_distance_to_nearest_hospital",
        args: { radius_km: 50 },
        writes: [writeToolResult("c_distance_to_hospital")],
      },
      keyField: "parcel_id",
      batchSize: 500,
      acknowledgeCost: true,
    });
    expect(parsed.expression.kind).toBe("tool");
    if (parsed.expression.kind === "tool") {
      expect(parsed.expression.ref).toBe(
        "compute_distance_to_nearest_hospital"
      );
      expect(parsed.expression.writes[0].column).toBe("c_distance_to_hospital");
    }
    expect(parsed.batchSize).toBe(500);
    expect(parsed.acknowledgeCost).toBe(true);
  });

  it("rejects a mixed-shape expression (kind sql with tool's ref key)", () => {
    const result = BulkTransformExpressionSchema.safeParse({
      kind: "sql",
      ref: "compute_x",
      writes: [writeSqlAlias("c_x", "x")],
    });
    expect(result.success).toBe(false);
  });

  it("defaults batchSize to DEFAULT_BULK_BATCH when omitted", () => {
    const parsed = BulkTransformMetadataSchema.parse({
      sourceConnectorEntityId: "a",
      targetConnectorEntityIds: ["b"],
      expression: {
        kind: "sql",
        value: "1 AS x",
        writes: [writeSqlAlias("c_x", "x")],
      },
      keyField: "k",
    });
    expect(parsed.batchSize).toBe(DEFAULT_BULK_BATCH);
  });

  it("rejects batchSize past 10_000", () => {
    const result = BulkTransformMetadataSchema.safeParse({
      sourceConnectorEntityId: "a",
      targetConnectorEntityIds: ["b"],
      expression: {
        kind: "sql",
        value: "1 AS x",
        writes: [writeSqlAlias("c_x", "x")],
      },
      keyField: "k",
      batchSize: 50_000,
    });
    expect(result.success).toBe(false);
  });

  it("JOB_TYPE_SCHEMAS has a bulk_transform entry whose schemas match the exported types", () => {
    expect(JOB_TYPE_SCHEMAS.bulk_transform).toBeDefined();
    expect(JOB_TYPE_SCHEMAS.bulk_transform.metadata).toBe(
      BulkTransformMetadataSchema
    );
    expect(JOB_TYPE_SCHEMAS.bulk_transform.result).toBe(
      BulkTransformResultSchema
    );
  });
});

describe("DissolvePrecompute schemas (#472)", () => {
  it("JobTypeEnum includes dissolve_precompute", () => {
    expect(JobTypeEnum.safeParse("dissolve_precompute").success).toBe(true);
  });

  it("metadata parses portalResultId + organizationId + userId", () => {
    const r = DissolvePrecomputeMetadataSchema.safeParse({
      portalResultId: "pr-1",
      organizationId: "org-1",
      userId: "u-1",
    });
    expect(r.success).toBe(true);
  });

  it("#643: metadata requires userId (keys the per-scope dissolve)", () => {
    expect(
      DissolvePrecomputeMetadataSchema.safeParse({
        portalResultId: "pr-1",
        organizationId: "org-1",
      }).success
    ).toBe(false);
  });

  it("#542: metadata accepts a message-block owner, rejects both/neither", () => {
    // message owner
    expect(
      DissolvePrecomputeMetadataSchema.safeParse({
        organizationId: "org-1",
        messageId: "m-1",
        blockIndex: 0,
        userId: "u-1",
      }).success
    ).toBe(true);
    // both owners set → rejected
    expect(
      DissolvePrecomputeMetadataSchema.safeParse({
        organizationId: "org-1",
        portalResultId: "pr-1",
        messageId: "m-1",
        blockIndex: 0,
      }).success
    ).toBe(false);
    // neither owner → rejected
    expect(
      DissolvePrecomputeMetadataSchema.safeParse({ organizationId: "org-1" })
        .success
    ).toBe(false);
    // message owner missing blockIndex → rejected
    expect(
      DissolvePrecomputeMetadataSchema.safeParse({
        organizationId: "org-1",
        messageId: "m-1",
      }).success
    ).toBe(false);
  });

  it("result parses a full run and a skipped run", () => {
    expect(
      DissolvePrecomputeResultSchema.safeParse({
        columnName: "c_own_type",
        valuesDissolved: 3,
        rowsWritten: 9,
      }).success
    ).toBe(true);
    expect(
      DissolvePrecomputeResultSchema.safeParse({
        columnName: null,
        valuesDissolved: 0,
        rowsWritten: 0,
        skipped: "non-polygon",
      }).success
    ).toBe(true);
    expect(
      DissolvePrecomputeResultSchema.safeParse({
        columnName: "c_zip",
        valuesDissolved: 40,
        rowsWritten: 120,
        degraded: true,
      }).success
    ).toBe(true);
  });

  it("JOB_TYPE_SCHEMAS has a dissolve_precompute entry matching the exported schemas", () => {
    expect(JOB_TYPE_SCHEMAS.dissolve_precompute).toBeDefined();
    expect(JOB_TYPE_SCHEMAS.dissolve_precompute.metadata).toBe(
      DissolvePrecomputeMetadataSchema
    );
    expect(JOB_TYPE_SCHEMAS.dissolve_precompute.result).toBe(
      DissolvePrecomputeResultSchema
    );
  });
});

// ── entity_record_clear (#453) ───────────────────────────────────────

import {
  EntityRecordClearMetadataSchema,
  EntityRecordClearResultSchema,
} from "../../models/job.model.js";

describe("entity_record_clear schemas (#453)", () => {
  const METADATA = {
    connectorEntityId: "ce-1",
    connectorInstanceId: "ci-1",
    organizationId: "org-1",
    userId: "user-1",
  };

  it("metadata parses a full object", () => {
    expect(EntityRecordClearMetadataSchema.parse(METADATA)).toEqual(METADATA);
  });

  it("metadata rejects a missing connectorInstanceId", () => {
    // The instance id is the lock scope (JOB_LOCK_SCOPES, #769) — a clear job that
    // cannot lock its instance must never be mintable.
    const { connectorInstanceId: _omitted, ...rest } = METADATA;
    expect(EntityRecordClearMetadataSchema.safeParse(rest).success).toBe(false);
  });

  it("result rejects a negative deleted count", () => {
    expect(
      EntityRecordClearResultSchema.safeParse({ deleted: -1 }).success
    ).toBe(false);
    expect(EntityRecordClearResultSchema.parse({ deleted: 0 })).toEqual({
      deleted: 0,
    });
  });

  it("is registered in JOB_TYPE_SCHEMAS", () => {
    expect(JOB_TYPE_SCHEMAS.entity_record_clear.metadata).toBe(
      EntityRecordClearMetadataSchema
    );
    expect(JOB_TYPE_SCHEMAS.entity_record_clear.result).toBe(
      EntityRecordClearResultSchema
    );
  });
});

describe("JobProgressDetailSchema (#458)", () => {
  it("accepts a count with an unknown total", () => {
    const result = JobProgressDetailSchema.safeParse({
      processed: 123954,
      total: null,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a count with a known total", () => {
    const result = JobProgressDetailSchema.safeParse({
      processed: 123954,
      total: 397960,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a negative processed count", () => {
    expect(
      JobProgressDetailSchema.safeParse({ processed: -1, total: null }).success
    ).toBe(false);
  });

  it("rejects a zero or negative total", () => {
    expect(
      JobProgressDetailSchema.safeParse({ processed: 0, total: 0 }).success
    ).toBe(false);
    expect(
      JobProgressDetailSchema.safeParse({ processed: 0, total: -5 }).success
    ).toBe(false);
  });

  it("rejects non-integer counts", () => {
    expect(
      JobProgressDetailSchema.safeParse({ processed: 1.5, total: null }).success
    ).toBe(false);
  });

  // #1417: a whole-source transform reports its phase with the detail.
  it("accepts a computing or writing phase", () => {
    for (const phase of ["computing", "writing"] as const) {
      expect(
        JobProgressDetailSchema.safeParse({ processed: 0, total: 7, phase })
          .success
      ).toBe(true);
    }
  });

  it("rejects an unknown phase", () => {
    expect(
      JobProgressDetailSchema.safeParse({
        processed: 0,
        total: 7,
        phase: "reading",
      }).success
    ).toBe(false);
  });

  it("BulkTransformResultSchema takes a non-negative computeMs", () => {
    const base = { recordsProcessed: 3, recordsFailed: 0, durationMs: 10 };
    expect(
      BulkTransformResultSchema.safeParse({ ...base, computeMs: 4 }).success
    ).toBe(true);
    expect(
      BulkTransformResultSchema.safeParse({ ...base, computeMs: -1 }).success
    ).toBe(false);
  });

  it("JobSchema parses with a null progressDetail", () => {
    const result = JobSchema.safeParse(buildValidJob({ progressDetail: null }));
    expect(result.success).toBe(true);
  });

  it("JobSchema parses with a populated progressDetail", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ progressDetail: { processed: 50, total: 200 } })
    );
    expect(result.success).toBe(true);
  });

  // #1458
  it("JobSchema parses a failed job's error details", () => {
    const result = JobSchema.safeParse(
      buildValidJob({ errorDetails: { fileNames: ["a.csv"] } })
    );
    expect(result.success).toBe(true);
  });

  it("JobSchema rejects a job missing progressDetail (required, like lostExecutions)", () => {
    const { progressDetail: _omit, ...withoutDetail } = buildValidJob();
    expect(JobSchema.safeParse(withoutDetail).success).toBe(false);
  });
});

import {
  ConnectorSyncResultSchema,
  LayoutPlanCommitJobResultSchema,
} from "../../models/job.model.js";

describe("nulStrippedValues on import job results (#805)", () => {
  const sync = {
    recordCounts: { created: 1, updated: 0, unchanged: 0, deleted: 0 },
  };
  const bulk = { recordsProcessed: 1, recordsFailed: 0, durationMs: 5 };
  const commit = {
    connectorInstanceId: "ci",
    planId: "p",
    connectorEntityIds: ["e"],
    recordCounts: { created: 1, updated: 0, unchanged: 0, invalid: 0 },
  };

  it.each([
    ["ConnectorSyncResultSchema", ConnectorSyncResultSchema, sync],
    [
      "LayoutPlanCommitJobResultSchema",
      LayoutPlanCommitJobResultSchema,
      commit,
    ],
    ["BulkTransformResultSchema", BulkTransformResultSchema, bulk],
  ] as const)(
    "%s accepts a positive count and its absence",
    (_n, schema, base) => {
      expect(schema.safeParse({ ...base, nulStrippedValues: 3 }).success).toBe(
        true
      );
      expect(schema.safeParse(base).success).toBe(true);
    }
  );

  it.each([
    ["ConnectorSyncResultSchema", ConnectorSyncResultSchema, sync],
    [
      "LayoutPlanCommitJobResultSchema",
      LayoutPlanCommitJobResultSchema,
      commit,
    ],
    ["BulkTransformResultSchema", BulkTransformResultSchema, bulk],
  ] as const)(
    "%s rejects 0 and negatives (absent when none)",
    (_n, schema, base) => {
      expect(schema.safeParse({ ...base, nulStrippedValues: 0 }).success).toBe(
        false
      );
      expect(schema.safeParse({ ...base, nulStrippedValues: -1 }).success).toBe(
        false
      );
    }
  );
});

describe("replayWarnings on connector sync results (#1009)", () => {
  const sync = {
    recordCounts: { created: 1, updated: 0, unchanged: 0, deleted: 0 },
  };
  const overflow = {
    kind: "bounds-overflow" as const,
    regionId: "r1",
    sheet: "Q3",
    targetEntityDefinitionId: "contacts",
    bounds: { startRow: 2, startCol: 2, endRow: 100, endCol: 6 },
    sheetLastRow: 80,
    sheetLastCol: 8,
    recordsAxis: "row" as const,
  };
  const missing = {
    kind: "sheet-missing" as const,
    regionId: "r2",
    sheet: "Q4",
    targetEntityDefinitionId: "contacts",
    bounds: { startRow: 2, startCol: 2, endRow: 40, endCol: 6 },
    recordsAxis: null,
    targetEntityLabel: "Contacts",
  };

  it("accepts both warning kinds, and a count of the rest", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({
        ...sync,
        replayWarnings: [overflow, missing],
        replayWarningsOmitted: 3,
      }).success
    ).toBe(true);
  });

  it("still accepts a result without them", () => {
    expect(ConnectorSyncResultSchema.safeParse(sync).success).toBe(true);
  });

  it("rejects more than the cap", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({
        ...sync,
        replayWarnings: Array.from({ length: 21 }, (_, i) => ({
          ...missing,
          regionId: `r${i}`,
        })),
      }).success
    ).toBe(false);
  });

  it("rejects an omitted count of 0 (absent when none)", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({ ...sync, replayWarningsOmitted: 0 })
        .success
    ).toBe(false);
  });
});

describe("ConnectorSyncResultSchema.truncated (#1164)", () => {
  const counts = { created: 1, updated: 0, unchanged: 0, deleted: 0 };

  it("carries per-endpoint truncations and is absent on a full run", () => {
    const truncated = [
      {
        connectorEntityId: "e1",
        entityLabel: "Issues",
        limit: "maxRecords" as const,
        value: 250,
        pagesFetched: 3,
        recordsImported: 250,
      },
    ];
    expect(
      ConnectorSyncResultSchema.parse({ recordCounts: counts, truncated })
        .truncated
    ).toEqual(truncated);
    expect(
      ConnectorSyncResultSchema.parse({ recordCounts: counts }).truncated
    ).toBeUndefined();
    expect(
      ConnectorSyncResultSchema.safeParse({
        recordCounts: counts,
        truncated: [],
      }).success
    ).toBe(false);
  });
});

describe("repeated source ids on a connector sync result (#1308)", () => {
  const sync = {
    recordCounts: { created: 8659, updated: 0, unchanged: 0, deleted: 0 },
  };
  const entry = {
    connectorEntityId: "e1",
    entityLabel: "Asteroids",
    idField: "id",
    repeated: 16341,
    fetched: 25000,
  };

  it("accepts a repeated count and per-endpoint entries", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({
        recordCounts: { ...sync.recordCounts, repeated: 16341 },
        repeatedSourceIds: [entry],
      }).success
    ).toBe(true);
  });

  it("still accepts a result without them (stored before #1308)", () => {
    expect(ConnectorSyncResultSchema.safeParse(sync).success).toBe(true);
  });

  it("rejects an empty list (absent when none)", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({ ...sync, repeatedSourceIds: [] })
        .success
    ).toBe(false);
  });

  it("rejects an entry with no repeats", () => {
    expect(
      ConnectorSyncResultSchema.safeParse({
        ...sync,
        repeatedSourceIds: [{ ...entry, repeated: 0 }],
      }).success
    ).toBe(false);
  });

  it("rejects an entry without its ID field", () => {
    const { idField: _omit, ...noIdField } = entry;
    expect(
      ConnectorSyncResultSchema.safeParse({
        ...sync,
        repeatedSourceIds: [noIdField],
      }).success
    ).toBe(false);
  });
});

describe("writesByTarget on bulk transform results (#1422)", () => {
  const base = { recordsProcessed: 3, recordsFailed: 0, durationMs: 5 };
  const entry = {
    targetConnectorEntityId: "e-target",
    targetLabel: "loan_summary",
    matchedBy: "key" as const,
    recordsFilled: 2,
    recordsAdded: 1,
  };

  it("accepts per-target filled and added counts", () => {
    const parsed = BulkTransformResultSchema.safeParse({
      ...base,
      writesByTarget: [
        entry,
        {
          ...entry,
          targetConnectorEntityId: "e-src",
          matchedBy: "record",
          recordsAdded: 0,
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a result stored before the field existed", () => {
    expect(BulkTransformResultSchema.safeParse(base).success).toBe(true);
  });

  it("accepts a target filled by a column, with its unmatched keys (#1441)", () => {
    const column = {
      ...entry,
      matchedBy: "column" as const,
      recordsAdded: 0,
      matchColumn: "loan",
      keysUnmatched: 1,
      sampleUnmatchedKeys: ["L9"],
    };
    expect(
      BulkTransformResultSchema.safeParse({ ...base, writesByTarget: [column] })
        .success
    ).toBe(true);
    expect(
      BulkTransformResultSchema.safeParse({
        ...base,
        writesByTarget: [
          {
            ...column,
            sampleUnmatchedKeys: Array.from({ length: 11 }, (_, i) => `K${i}`),
          },
        ],
      }).success
    ).toBe(false);
  });

  it("rejects a negative count and an unknown matchedBy", () => {
    expect(
      BulkTransformResultSchema.safeParse({
        ...base,
        writesByTarget: [{ ...entry, recordsAdded: -1 }],
      }).success
    ).toBe(false);
    expect(
      BulkTransformResultSchema.safeParse({
        ...base,
        writesByTarget: [{ ...entry, matchedBy: "value" }],
      }).success
    ).toBe(false);
  });
});
