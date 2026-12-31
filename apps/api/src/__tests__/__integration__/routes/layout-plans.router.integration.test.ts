import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";

import type { LayoutPlan, WorkbookData } from "@portalai/core/contracts";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  denyForUser,
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import type { LayoutPlanCommitDraftRequestBody } from "@portalai/core/contracts";

const AUTH0_ID = "auth0|layout-plan-draft-user";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: AUTH0_ID } } as never;
    next();
  },
}));

jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

// Mock LayoutPlanInterpretService.analyze to return a fixed plan so interpret
// tests don't touch an LLM.
const mockAnalyze =
  jest.fn<
    (...args: unknown[]) => Promise<{ plan: LayoutPlan; models: unknown[] }>
  >();
/** #1179: the models an interpret ran on, as the stubbed analysis reports. */
const INTERPRET_MODELS = [
  {
    modelId: "claude-haiku-4-5-20251001",
    displayName: "Claude Haiku 4.5",
    account: "platform" as const,
  },
];
const analysis = (plan: LayoutPlan) => ({ plan, models: INTERPRET_MODELS });

jest.unstable_mockModule(
  "../../../services/layout-plan-interpret.service.js",
  () => ({
    LayoutPlanInterpretService: {
      analyze: mockAnalyze,
      loadCatalog: jest.fn(async () => []),
    },
  })
);

// In-memory Redis shim for the chunked workbook cache, which file-upload
// sessions and the google-sheets / microsoft-excel connectors share.
// Supports the methods that cache exercises: set / get / mget / del
// (variadic) / scanStream.
const redisStore = new Map<string, string>();
jest.unstable_mockModule("../../../utils/redis.util.js", () => ({
  // The queue modules the app imports build their connection here.
  redisConnection: () => ({
    url: process.env.REDIS_URL!,
    maxRetriesPerRequest: null,
  }),
  getRedisClient: () => ({
    set: async (key: string, value: string): Promise<"OK"> => {
      redisStore.set(key, value);
      return "OK";
    },
    get: async (key: string): Promise<string | null> =>
      redisStore.get(key) ?? null,
    mget: async (...keys: string[]): Promise<(string | null)[]> =>
      keys.map((k) => redisStore.get(k) ?? null),
    del: async (...keys: string[]): Promise<number> => {
      let n = 0;
      for (const k of keys) if (redisStore.delete(k)) n++;
      return n;
    },
    scanStream({ match }: { match: string }) {
      const re = new RegExp(
        "^" +
          match
            .split("*")
            .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join(".*") +
          "$"
      );
      const matched = [...redisStore.keys()].filter((k) => re.test(k));
      return (async function* () {
        if (matched.length > 0) yield matched;
      })();
    },
  }),
  closeRedis: async () => undefined,
}));

// In-memory S3 — tests never reach the network. `file_uploads` rows still
// get written so the real resolveWorkbook path (cache-miss fallback)
// transparently re-streams from this map.
jest.unstable_mockModule("../../../services/s3.service.js", () => ({
  S3Service: {
    createPresignedPutUrl: jest.fn(async () => "https://s3.test/ignore"),
    getObjectStream: jest.fn(),
    headObject: jest.fn(async () => ({
      contentLength: 0,
      contentType: "text/csv",
    })),
    deleteObject: jest.fn(async () => undefined),
  },
}));

const { app } = await import("../../../app.js");
const { AiCallError, AI_CALL_ERROR_MESSAGES } =
  await import("../../../services/ai.service.js");
// Dynamic import so this lands AFTER `jest.unstable_mockModule` has
// registered the redis / S3 / auth0 / interpret mocks above. A static
// import would resolve before any mocks register, which leaves the
// service holding a real Redis client (cache misses everything →
// commit/interpret fall through to the real S3 path).
const { LayoutPlanDraftService } =
  await import("../../../services/layout-plan-draft.service.js");
const { layoutPlanCommitProcessor } =
  await import("../../../queues/processors/layout-plan-commit.processor.js");

const {
  connectorInstances,
  connectorDefinitions,
  connectorInstanceLayoutPlans,
  connectorEntities,
  entityRecords,
  fieldMappings,
} = schema;

type Db = ReturnType<typeof drizzle>;

const now = Date.now();

function makeConnectorDefinition(id = generateId(), slug = "google-sheets") {
  return {
    id,
    slug,
    display: slug,
    category: "file",
    authType: "none",
    configSchema: {},
    capabilityFlags: { read: true, write: true },
    isActive: true,
    version: "1.0.0",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

async function seedColumnDefinition(
  db: Db,
  organizationId: string,
  key: string,
  label: string = key,
  type: "string" | "number" | "datetime" | "enum" = "string"
): Promise<string> {
  const id = generateId();
  await db.insert(schema.columnDefinitions).values({
    id,
    organizationId,
    key,
    label,
    type,
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: false,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);
  return id;
}

function makePlan(
  colEmailId: string,
  colNameId: string,
  overrides: Partial<LayoutPlan> = {}
): LayoutPlan {
  return {
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Sheet1"],
      dimensions: { Sheet1: { rows: 3, cols: 2 } },
      anchorCells: [{ sheet: "Sheet1", row: 1, col: 1, value: "email" }],
    },
    regions: [
      {
        id: "r1",
        sheet: "Sheet1",
        bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 2 },
        targetEntityDefinitionId: "contacts",
        headerAxes: ["row"],
        segmentsByAxis: {
          row: [{ kind: "field", positionCount: 2 }],
        },
        headerStrategyByAxis: {
          row: {
            kind: "row",
            locator: { kind: "row", sheet: "Sheet1", row: 1 },
            confidence: 0.95,
          },
        },
        identityStrategy: {
          kind: "column",
          sourceLocator: { kind: "column", sheet: "Sheet1", col: 1 },
          confidence: 0.9,
        },
        columnBindings: [
          {
            sourceLocator: { kind: "byHeaderName", axis: "row", name: "email" },
            columnDefinitionId: colEmailId,
            confidence: 0.9,
          },
          {
            sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
            columnDefinitionId: colNameId,
            confidence: 0.9,
          },
        ],
        skipRules: [],
        drift: {
          headerShiftRows: 0,
          addedColumns: "halt",
          removedColumns: { max: 0, action: "halt" },
        },
        confidence: { region: 0.9, aggregate: 0.9 },
        warnings: [],
      },
    ],
    confidence: { overall: 0.9, perRegion: { r1: 0.9 } },
    ...overrides,
  };
}

function makeWorkbook(): WorkbookData {
  return {
    sheets: [
      {
        name: "Sheet1",
        dimensions: { rows: 3, cols: 2 },
        cells: [
          { row: 1, col: 1, value: "email" },
          { row: 1, col: 2, value: "name" },
          { row: 2, col: 1, value: "a@x.com" },
          { row: 2, col: 2, value: "alice" },
          { row: 3, col: 1, value: "b@x.com" },
          { row: 3, col: 2, value: "bob" },
        ],
      },
    ],
  };
}

/**
 * Seed an upload session — writes one `file_uploads` row + populates
 * the chunked Redis layout the file-upload pipeline reads from:
 *
 *   - `upload-session:{id}:meta`                            session meta
 *   - `upload-session:{id}:sheet:{sheetId}:rows:{0}`        dense row chunk
 *
 * Sheet ids are minted via the same `sheetId()` helper the production
 * pipeline uses. `resolveWorkbook` reads these directly without needing
 * the mocked S3 path.
 */
async function seedUploadSession(
  db: Db,
  organizationId: string,
  workbook: WorkbookData,
  /** #685: uploads belong to their uploader; the caller must own the session. */
  createdBy: string
): Promise<string> {
  const uploadSessionId = generateId();
  const uploadId = generateId();
  await db.insert(schema.fileUploads).values({
    id: uploadId,
    organizationId,
    filename: "test.csv",
    contentType: "text/csv",
    sizeBytes: 100,
    s3Key: `uploads/${organizationId}/${uploadId}/test.csv`,
    status: "parsed",
    uploadSessionId,
    created: now,
    createdBy,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);

  const prefix = `upload-session:${uploadSessionId}`;
  const sheetMetas = workbook.sheets.map((sheet, i) => ({
    sheetId: sheetIdOf(i, sheet.name),
    name: sheet.name,
    rowCount: sheet.dimensions.rows,
    colCount: sheet.dimensions.cols,
    hasMerges: sheet.cells.some((c) => c.merged !== undefined),
  }));
  redisStore.set(
    `${prefix}:meta`,
    JSON.stringify({
      sheets: sheetMetas,
      status: "ready" as const,
      createdAt: now,
    })
  );
  workbook.sheets.forEach((sheet, i) => {
    const sheetId = sheetMetas[i]!.sheetId;
    const denseRows = sparseToDenseRows(sheet);
    // Seeded workbooks fit in a single chunk (default ROWS_PER_CHUNK=1000);
    // tests don't drive sessions that span the chunk boundary.
    redisStore.set(
      `${prefix}:sheet:${sheetId}:rows:0`,
      JSON.stringify(denseRows)
    );
  });
  return uploadSessionId;
}

/** Mirrors `sheetId` in workbook-preview.util.ts. */
function sheetIdOf(index: number, name: string): string {
  const slug = name.replace(/\s+/g, "_").toLowerCase();
  return `sheet_${index}_${slug}`;
}

/** Build dense row layout from a sparse `WorkbookData` sheet for cache seeding. */
function sparseToDenseRows(
  sheet: WorkbookData["sheets"][number]
): (string | number | boolean | null)[][] {
  const { rows, cols } = sheet.dimensions;
  const dense: (string | number | boolean | null)[][] = Array.from(
    { length: rows },
    () => new Array(cols).fill(null) as (string | number | boolean | null)[]
  );
  for (const cell of sheet.cells) {
    const r = cell.row - 1;
    const c = cell.col - 1;
    if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
    const v = cell.value;
    if (v === null || v === undefined) {
      dense[r]![c] = null;
    } else if (v instanceof Date) {
      dense[r]![c] = v.toISOString();
    } else if (
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      dense[r]![c] = v;
    } else {
      dense[r]![c] = String(v);
    }
  }
  return dense;
}

/**
 * #968: three rows from the prod upload, plus one clean row. `energy_cost`
 * is bound to a number column and `researched_at` to a datetime one, so the
 * first three rows each carry a cell that doesn't coerce.
 */
const TYPED_ROWS: [string, string, string][] = [
  ["Stim Packs", "10 HP", "Academy"],
  ["Lockdown", "100", "Covert Ops"],
  ["Personnel Cloaking", "25 + 1/s", "Covert Ops"],
  ["Yamato Cannon", "150", "2026-01-02T03:04:05Z"],
];

function makeTypedWorkbook(): WorkbookData {
  const header = ["name", "energy_cost", "researched_at"];
  const rows = [header, ...TYPED_ROWS];
  return {
    sheets: [
      {
        name: "Sheet1",
        dimensions: { rows: rows.length, cols: 3 },
        cells: rows.flatMap((row, r) =>
          row.map((value, c) => ({ row: r + 1, col: c + 1, value }))
        ),
      },
    ],
  };
}

function makeTypedPlan(ids: {
  name: string;
  energyCost: string;
  researchedAt: string;
}): LayoutPlan {
  const base = makePlan(ids.name, ids.energyCost);
  const region = base.regions[0]!;
  const binding = (name: string, columnDefinitionId: string) => ({
    sourceLocator: {
      kind: "byHeaderName" as const,
      axis: "row" as const,
      name,
    },
    columnDefinitionId,
    confidence: 0.9,
  });
  return {
    ...base,
    workbookFingerprint: {
      sheetNames: ["Sheet1"],
      dimensions: { Sheet1: { rows: TYPED_ROWS.length + 1, cols: 3 } },
      anchorCells: [{ sheet: "Sheet1", row: 1, col: 1, value: "name" }],
    },
    regions: [
      {
        ...region,
        targetEntityDefinitionId: "upgrades",
        bounds: {
          startRow: 1,
          startCol: 1,
          endRow: TYPED_ROWS.length + 1,
          endCol: 3,
        },
        segmentsByAxis: { row: [{ kind: "field", positionCount: 3 }] },
        columnBindings: [
          binding("name", ids.name),
          binding("energy_cost", ids.energyCost),
          binding("researched_at", ids.researchedAt),
        ],
      },
    ],
  };
}

describe("Layout Plans Draft Router", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let organizationId: string;
  let userId: string;
  let connectorDefinitionId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set — setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db as Db);
    mockAnalyze.mockReset();
    redisStore.clear();

    const seed = await seedUserAndOrg(db as Db, AUTH0_ID);
    organizationId = seed.organizationId;
    userId = seed.userId;

    const def = makeConnectorDefinition();
    await (db as Db).insert(connectorDefinitions).values(def as never);
    connectorDefinitionId = def.id;
  });

  afterEach(async () => {
    await connection.end();
  });

  describe("POST /api/layout-plans/interpret", () => {
    it("returns the plan without persisting anything", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      mockAnalyze.mockResolvedValue(analysis(makePlan(emailId, nameId)));

      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ uploadSessionId, regionHints: [] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.plan.planVersion).toBe("1.0.0");
      expect(res.body.payload.plan.regions).toHaveLength(1);
      // #1179: the models the interpret ran on.
      expect(res.body.payload.models).toEqual(INTERPRET_MODELS);

      // No ConnectorInstance or layout plan row should have been created.
      const instances = await (db as Db).select().from(connectorInstances);
      expect(
        instances.filter((i) => i.organizationId === organizationId)
      ).toHaveLength(0);
      const plans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans);
      expect(plans).toHaveLength(0);
    });

    it("rejects an invalid body", async () => {
      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
    });

    // #687: a 500's message no longer reaches the client, so the parser's
    // input errors (a hint naming a sheet that isn't there) answer 400 with
    // their explanation; any other failure stays a scrubbed 500.
    it("answers a parser input error with 400 and its explanation", async () => {
      mockAnalyze.mockRejectedValue(
        new Error(
          'UNKNOWN_SHEET: regionHint references sheet "Nope" which is not in the workbook'
        )
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ uploadSessionId, regionHints: [] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INTERPRET_FAILED);
      expect(res.body.message).toMatch(/^UNKNOWN_SHEET: .*"Nope"/);
    });

    // #1176 (adversarial F2): a failed model call keeps its fixed copy, so
    // the user learns whether to retry or contact an administrator.
    it("answers a failed model call with 502 and the AI service's fixed copy", async () => {
      mockAnalyze.mockRejectedValue(
        new AiCallError("spreadsheet_interpret", "auth", {
          cause: new Error("Incorrect API key provided: sk-SECRET"),
        })
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ uploadSessionId, regionHints: [] });

      expect(res.status).toBe(502);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INTERPRET_FAILED);
      expect(res.body.message).toBe(AI_CALL_ERROR_MESSAGES.auth);
      expect(JSON.stringify(res.body)).not.toContain("sk-SECRET");
    });

    it("answers any other interpret failure with a generic 500", async () => {
      mockAnalyze.mockRejectedValue(new Error("anthropic: socket hang up"));
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ uploadSessionId, regionHints: [] });

      expect(res.status).toBe(500);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INTERPRET_FAILED);
      expect(res.body.message).toBe("Internal server error");
    });
  });

  /**
   * Drives the draft commit pipeline through the same code path the
   * `layout_plan_commit` worker takes — `prepareDraftCommit`
   * (synchronous validation + UUID minting; the route's call) followed
   * by `layoutPlanCommitProcessor` (which invokes `runCommitDraft`,
   * and on a final-attempt failure also runs `rollbackFailedDraftCommit`;
   * the worker's full code path). Synthesises a single-attempt BullJob
   * (`attemptsMade: 0, opts.attempts: 1`) so the rollback fires
   * synchronously — every failure here is the final attempt by
   * construction. Behavior assertions can use this directly without
   * round-tripping through Bull's retry machinery. The HTTP route's
   * 202 + jobId envelope is exercised by the dedicated test below.
   */
  async function runDraftCommitInline(body: LayoutPlanCommitDraftRequestBody) {
    const prepared = await LayoutPlanDraftService.prepareDraftCommit(
      organizationId,
      userId,
      body
    );
    const bullJob = {
      data: {
        jobId: "test-job",
        type: "layout_plan_commit" as const,
        ...prepared.metadata,
      },
      attemptsMade: 0,
      opts: { attempts: 1 },
      updateProgress: async () => undefined,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return layoutPlanCommitProcessor(bullJob as any);
  }

  /** Run a job the route queued, as the worker would. */
  async function runQueuedCommitJob(jobId: string) {
    const [job] = await (db as Db)
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, jobId));
    return layoutPlanCommitProcessor({
      data: {
        jobId: job!.id,
        type: "layout_plan_commit",
        ...(job!.metadata as object),
      },
      attemptsMade: 0,
      opts: { attempts: 1 },
      updateProgress: async () => undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  }

  /** #1480: an entity another connector in the org owns. */
  async function seedEntityOwnedBy(
    connectorInstanceId: string,
    key: string,
    label = key
  ) {
    await (db as Db).insert(connectorEntities).values({
      id: generateId(),
      organizationId,
      connectorInstanceId,
      key,
      label,
      created: Date.now(),
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
  }

  describe("POST /api/layout-plans/commit", () => {
    it("#834: a commit whose plan binds a since-deleted column definition refuses before writing any mapping", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      await (db as Db)
        .update(schema.columnDefinitions)
        .set({ deleted: Date.now(), deletedBy: userId })
        .where(eq(schema.columnDefinitions.id, nameId));
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      await expect(
        runDraftCommitInline({
          connectorDefinitionId,
          name: "Deleted reference",
          plan: makePlan(emailId, nameId),
          uploadSessionId,
        })
      ).rejects.toMatchObject({
        status: 404,
        code: ApiCode.COLUMN_DEFINITION_NOT_FOUND,
      });
      const mappings = await (db as Db)
        .select()
        .from(schema.fieldMappings)
        .where(eq(schema.fieldMappings.organizationId, organizationId));
      expect(mappings).toHaveLength(0);
    });

    it("#834: a plan mapping another org's column definition → 404 COLUMN_DEFINITION_NOT_FOUND, and no instance is created", async () => {
      const other = await seedUserAndOrg(
        db as Db,
        `auth0|lp-834-other-${generateId()}`
      );
      const foreignId = await seedColumnDefinition(
        db as Db,
        other.organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "Foreign reference",
          plan: makePlan(foreignId, nameId),
          uploadSessionId,
        });

      expect([res.status, res.body.code]).toEqual([
        404,
        ApiCode.COLUMN_DEFINITION_NOT_FOUND,
      ]);
      const stray = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Foreign reference"));
      expect(stray).toHaveLength(0);
    });

    it("returns 202 with { connectorInstanceId, planId, jobId, status: pending } and persists a layout_plan_commit job", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "Async commit",
          plan: makePlan(emailId, nameId),
          uploadSessionId,
        });

      expect(res.status).toBe(202);
      expect(res.body.success).toBe(true);
      expect(res.body.payload).toEqual({
        connectorInstanceId: expect.any(String),
        planId: expect.any(String),
        jobId: expect.any(String),
        status: "pending",
      });

      const jobs = await (db as Db)
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, res.body.payload.jobId));
      expect(jobs).toHaveLength(1);
      expect(jobs[0].type).toBe("layout_plan_commit");
      expect(jobs[0].status).toBe("pending");
      expect(jobs[0].metadata).toMatchObject({
        kind: "draft",
        organizationId,
        connectorInstanceId: res.body.payload.connectorInstanceId,
        planId: res.body.payload.planId,
        connectorDefinitionId,
        name: "Async commit",
        isExistingInstance: false,
      });

      // Route creates the connector_instance + plan rows
      // synchronously (status="pending" for the fresh-create path)
      // so the client can navigate to /connectors/:id immediately and
      // see the lock alert. The worker flips to "active" on success
      // or hard-deletes on failure.
      const instances = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Async commit"));
      expect(instances).toHaveLength(1);
      expect(instances[0].id).toBe(res.body.payload.connectorInstanceId);
      expect(instances[0].status).toBe("pending");
      const plans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans);
      expect(plans).toHaveLength(1);
      expect(plans[0].id).toBe(res.body.payload.planId);
      expect(plans[0].connectorInstanceId).toBe(
        res.body.payload.connectorInstanceId
      );
    });

    it("creates the ConnectorInstance + plan row and commits records atomically", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const result = await runDraftCommitInline({
        connectorDefinitionId,
        name: "My CSV upload",
        plan: makePlan(emailId, nameId),
        uploadSessionId,
      });

      expect(result.connectorInstanceId).toBeDefined();
      expect(result.planId).toBeDefined();

      const instances = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.id, result.connectorInstanceId));
      expect(instances).toHaveLength(1);
      expect(instances[0].name).toBe("My CSV upload");
      expect(instances[0].organizationId).toBe(organizationId);

      const plans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans)
        .where(eq(connectorInstanceLayoutPlans.id, result.planId));
      expect(plans).toHaveLength(1);
      expect(plans[0].connectorInstanceId).toBe(result.connectorInstanceId);

      const entities = await (db as Db)
        .select()
        .from(connectorEntities)
        .where(
          eq(connectorEntities.connectorInstanceId, result.connectorInstanceId)
        );
      expect(entities.length).toBeGreaterThanOrEqual(1);
    });

    it("#968: a cell that doesn't parse as its column type is stored null and its record invalid, rather than failing the commit", async () => {
      const ids = {
        name: await seedColumnDefinition(db as Db, organizationId, "name"),
        energyCost: await seedColumnDefinition(
          db as Db,
          organizationId,
          "energy_cost",
          "Energy cost",
          "number"
        ),
        researchedAt: await seedColumnDefinition(
          db as Db,
          organizationId,
          "researched_at",
          "Researched at",
          "datetime"
        ),
      };
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeTypedWorkbook(),
        userId
      );

      const result = await runDraftCommitInline({
        connectorDefinitionId,
        name: "Upgrades",
        plan: makeTypedPlan(ids),
        uploadSessionId,
      });

      expect(result.recordCounts).toMatchObject({ created: 4, invalid: 3 });
      const [entity] = await (db as Db)
        .select()
        .from(connectorEntities)
        .where(
          eq(connectorEntities.connectorInstanceId, result.connectorInstanceId)
        );
      const records = await (db as Db)
        .select()
        .from(schema.entityRecords)
        .where(eq(schema.entityRecords.connectorEntityId, entity!.id));
      const bySource = new Map(
        records.map((r) => [
          (r.data as Record<string, unknown>)[ids.name] ?? r.sourceId,
          r,
        ])
      );
      const errorsOf = (name: string) =>
        (bySource.get(name)?.validationErrors ?? [])
          .map((e) => `${e.field}: ${e.error}`)
          .sort();
      expect(records).toHaveLength(4);
      expect(bySource.get("Stim Packs")?.isValid).toBe(false);
      expect(errorsOf("Stim Packs")).toEqual([
        "energy_cost: Expected a number",
        expect.stringMatching(/^researched_at: /),
      ]);
      expect(errorsOf("Lockdown")).toEqual([
        expect.stringMatching(/^researched_at: /),
      ]);
      expect(errorsOf("Personnel Cloaking")).toHaveLength(2);
      expect(bySource.get("Yamato Cannon")?.isValid).toBe(true);
      expect(bySource.get("Yamato Cannon")?.validationErrors).toBeNull();

      // The typed columns hold the coerced values, and null where coercion failed.
      const wide = (await (db as Db).execute(
        sql.raw(
          `SELECT c_name, c_energy_cost, c_researched_at FROM "er__${entity!.id}" ORDER BY c_name`
        )
      )) as unknown as Array<Record<string, unknown>>;
      expect(
        wide.map((r) => [
          r.c_name,
          r.c_energy_cost === null ? null : Number(r.c_energy_cost),
          r.c_researched_at === null ? null : "set",
        ])
      ).toEqual([
        ["Lockdown", 100, null],
        ["Personnel Cloaking", null, null],
        ["Stim Packs", null, null],
        ["Yamato Cannon", 150, "set"],
      ]);
    });

    // #973: a recommit that changes a field's rules re-checks the rows whose
    // content didn't change, rather than keeping their old validity.
    describe("#973: a recommit that changes field rules", () => {
      async function commitThenEdit(
        edit: (binding: Record<string, unknown>) => void
      ) {
        const ids = {
          name: await seedColumnDefinition(db as Db, organizationId, "name"),
          // An enum column with no values allowed yet: the first commit
          // checks nothing, and the plan edit adds the values.
          energyCost: await seedColumnDefinition(
            db as Db,
            organizationId,
            "energy_cost",
            "Energy cost",
            "enum"
          ),
          researchedAt: await seedColumnDefinition(
            db as Db,
            organizationId,
            "researched_at"
          ),
        };
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeTypedWorkbook(),
          userId
        );
        const first = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Upgrades",
          plan: makeTypedPlan(ids),
          uploadSessionId,
        });
        expect(first.recordCounts).toMatchObject({ created: 4, invalid: 0 });

        const [planRow] = await (db as Db)
          .select()
          .from(schema.connectorInstanceLayoutPlans)
          .where(
            eq(
              schema.connectorInstanceLayoutPlans.connectorInstanceId,
              first.connectorInstanceId
            )
          );
        const plan = structuredClone(planRow!.plan) as LayoutPlan;
        const binding = plan.regions[0]!.columnBindings.find(
          (b) =>
            b.sourceLocator.kind === "byHeaderName" &&
            b.sourceLocator.name === "energy_cost"
        ) as unknown as Record<string, unknown>;
        edit(binding);
        await (db as Db)
          .update(schema.connectorInstanceLayoutPlans)
          .set({ plan })
          .where(eq(schema.connectorInstanceLayoutPlans.id, planRow!.id));

        const { LayoutPlanCommitService } =
          await import("../../../services/layout-plan-commit.service.js");
        const recommit = () =>
          LayoutPlanCommitService.commit(
            first.connectorInstanceId,
            planRow!.id,
            organizationId,
            userId,
            { workbook: makeTypedWorkbook() }
          );
        return { recommit, instanceId: first.connectorInstanceId };
      }

      async function invalidNames(connectorInstanceId: string) {
        const [entity] = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(
            eq(connectorEntities.connectorInstanceId, connectorInstanceId)
          );
        const records = await (db as Db)
          .select()
          .from(schema.entityRecords)
          .where(eq(schema.entityRecords.connectorEntityId, entity!.id));
        return records
          .filter((r) => !r.isValid)
          .map((r) => ({
            name: (r.data as Record<string, unknown>).name,
            errors: (r.validationErrors ?? []).map(
              (e) => `${e.field}: ${e.error}`
            ),
          }))
          .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      }

      it("re-checks unchanged rows against a new enum, and the next recommit skips them again", async () => {
        const { recommit, instanceId } = await commitThenEdit((b) => {
          b.enumValues = ["100", "150"];
        });

        const second = await recommit();
        expect(second.recordCounts).toMatchObject({
          unchanged: 0,
          updated: 4,
          invalid: 2,
        });
        expect((await invalidNames(instanceId)).map((r) => r.name)).toEqual([
          "Personnel Cloaking",
          "Stim Packs",
        ]);

        const third = await recommit();
        expect(third.recordCounts).toMatchObject({
          unchanged: 4,
          updated: 0,
          invalid: 0,
        });
        // The skip keeps the flags the second commit wrote.
        expect(await invalidNames(instanceId)).toHaveLength(2);
      });
    });

    // #805: the session writer strips U+0000 on ingest and records how many
    // strings it changed; the commit that stores the data reports it.
    async function commitWithSessionCount(count?: number) {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );
      if (count !== undefined) {
        const metaKey = `upload-session:${uploadSessionId}:meta`;
        redisStore.set(
          metaKey,
          JSON.stringify({
            ...JSON.parse(redisStore.get(metaKey)!),
            nulStrippedValues: count,
          })
        );
      }
      return runDraftCommitInline({
        connectorDefinitionId,
        name: "My CSV upload",
        plan: makePlan(emailId, nameId),
        uploadSessionId,
      });
    }

    it("reports the session's NUL-stripped count on the commit result", async () => {
      const result = await commitWithSessionCount(2);
      expect(result.nulStrippedValues).toBe(2);
    });

    // Code review on #805: the count is report-only, so reading it must never
    // fail a commit that landed (a final-attempt failure rolls the commit
    // back), and it's read before the commit, ahead of markSessionCommitted's
    // background deleteSession on the same prefix.
    it("reads the count before the commit, and a failed read doesn't fail the commit", async () => {
      const { WorkbookCacheService } =
        await import("../../../services/workbook-cache.service.js");
      const { LayoutPlanCommitService } =
        await import("../../../services/layout-plan-commit.service.js");
      const realGetMeta = WorkbookCacheService.getSessionMeta;
      let calls = 0;
      const metaSpy = jest
        .spyOn(WorkbookCacheService, "getSessionMeta")
        .mockImplementation(async (prefix) => {
          calls++;
          // The first read is resolveWorkbook's; the second is the count.
          if (calls === 2) throw new Error("redis down");
          return realGetMeta.call(WorkbookCacheService, prefix);
        });
      const commitSpy = jest.spyOn(LayoutPlanCommitService, "commit");

      try {
        const result = await commitWithSessionCount(2);

        expect(result.connectorInstanceId).toBeDefined();
        expect(result).not.toHaveProperty("nulStrippedValues");
        expect(metaSpy.mock.invocationCallOrder[1]!).toBeLessThan(
          commitSpy.mock.invocationCallOrder[0]!
        );
      } finally {
        metaSpy.mockRestore();
        commitSpy.mockRestore();
      }
    });

    // #968: a commit that fails on its final attempt. Each target commits
    // in its own transaction, so when a later one fails, an earlier one's
    // entity holds a foreign key on the new instance.
    async function commitFailingOnReconcile(opts: {
      targets: 1 | 2;
      failOnCall: number;
    }) {
      const { wideTableReconcilerService } =
        await import("../../../services/wide-table-reconciler.service.js");
      const real = wideTableReconcilerService.reconcileEntity.bind(
        wideTableReconcilerService
      );
      let calls = 0;
      const spy = jest
        .spyOn(wideTableReconcilerService, "reconcileEntity")
        .mockImplementation(async (...args) => {
          calls++;
          if (calls === opts.failOnCall) throw new Error("reconcile failed");
          return real(...args);
        });
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const single = makeWorkbook();
      const workbook: WorkbookData =
        opts.targets === 1
          ? single
          : {
              sheets: [
                ...single.sheets,
                { ...single.sheets[0]!, name: "Sheet2" },
              ],
            };
      const base = makePlan(emailId, nameId);
      const plan: LayoutPlan =
        opts.targets === 1
          ? base
          : {
              ...base,
              workbookFingerprint: {
                ...base.workbookFingerprint,
                sheetNames: ["Sheet1", "Sheet2"],
                dimensions: {
                  Sheet1: { rows: 3, cols: 2 },
                  Sheet2: { rows: 3, cols: 2 },
                },
              },
              regions: [
                base.regions[0]!,
                {
                  ...base.regions[0]!,
                  id: "r2",
                  sheet: "Sheet2",
                  targetEntityDefinitionId: "contacts-2",
                  headerStrategyByAxis: {
                    row: {
                      kind: "row",
                      locator: { kind: "row", sheet: "Sheet2", row: 1 },
                      confidence: 0.95,
                    },
                  },
                  identityStrategy: {
                    kind: "column",
                    sourceLocator: { kind: "column", sheet: "Sheet2", col: 1 },
                    confidence: 0.9,
                  },
                },
              ],
              confidence: { overall: 0.9, perRegion: { r1: 0.9, r2: 0.9 } },
            };
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        workbook,
        userId
      );
      try {
        await expect(
          runDraftCommitInline({
            connectorDefinitionId,
            name: "Failing upload",
            plan,
            uploadSessionId,
          })
        ).rejects.toThrow("reconcile failed");
      } finally {
        spy.mockRestore();
      }
      const instances = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Failing upload"));
      const plans = instances[0]
        ? await (db as Db)
            .select()
            .from(connectorInstanceLayoutPlans)
            .where(
              eq(
                connectorInstanceLayoutPlans.connectorInstanceId,
                instances[0].id
              )
            )
        : [];
      return { instances, plans };
    }

    it("#968: a failed commit that wrote an earlier target marks its new instance `error`, rather than leaving it `pending`", async () => {
      const { instances, plans } = await commitFailingOnReconcile({
        targets: 2,
        failOnCall: 2,
      });

      expect(instances).toHaveLength(1);
      expect(instances[0]!.status).toBe("error");
      expect(instances[0]!.lastErrorMessage).toBeTruthy();
      // The plan stays with it, so the instance can still be opened.
      expect(plans).toHaveLength(1);
    });

    it("#968: a failed commit that wrote nothing still deletes its new instance and plan", async () => {
      const { instances } = await commitFailingOnReconcile({
        targets: 1,
        failOnCall: 1,
      });

      expect(instances).toHaveLength(0);
      const orphanPlans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans);
      expect(orphanPlans).toHaveLength(0);
    });

    it("omits the NUL-stripped count when the session stripped nothing", async () => {
      const result = await commitWithSessionCount();
      expect(result).not.toHaveProperty("nulStrippedValues");
    });

    // #1470: records the new plan no longer claims are removed after the
    // commit; when that can't finish, the result says so for the job page.
    it("reports a removal of stale records that couldn't finish on the commit result", async () => {
      const { DbService } = await import("../../../services/db.service.js");
      const reap = jest
        .spyOn(DbService.repository.entityRecords, "reapBeforeWatermark")
        .mockResolvedValue({ reaped: [], degraded: true });
      try {
        const result = await commitWithSessionCount();
        expect(reap).toHaveBeenCalled();
        expect(result.mirrorDegraded).toBe(true);
      } finally {
        reap.mockRestore();
      }
    });

    it("omits the unfinished-removal flag when the removal finished", async () => {
      const result = await commitWithSessionCount();
      expect(result).not.toHaveProperty("mirrorDegraded");
    });

    it("writes entity_records.normalizedData keyed by the same normalizedKey the FieldMapping rows use", async () => {
      // Seed catalog columns whose `key` differs from the spreadsheet's
      // header text. The source-derived default `normalizedKey` should
      // match the header (e.g. "Email Address" → "email_address"), NOT the
      // catalog's key (e.g. "email"). This regression test guards against
      // the writeRecords / reconcile key-mismatch bug.
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email",
        "Email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name",
        "Name"
      );

      const workbook: WorkbookData = {
        sheets: [
          {
            name: "Sheet1",
            dimensions: { rows: 2, cols: 2 },
            cells: [
              { row: 1, col: 1, value: "Email Address" },
              { row: 1, col: 2, value: "Full Name" },
              { row: 2, col: 1, value: "alice@example.com" },
              { row: 2, col: 2, value: "Alice Example" },
            ],
          },
        ],
      };
      const plan = makePlan(emailId, nameId);
      plan.workbookFingerprint = {
        sheetNames: ["Sheet1"],
        dimensions: { Sheet1: { rows: 2, cols: 2 } },
        anchorCells: [
          { sheet: "Sheet1", row: 1, col: 1, value: "Email Address" },
        ],
      };
      plan.regions[0].bounds = {
        startRow: 1,
        startCol: 1,
        endRow: 2,
        endCol: 2,
      };
      plan.regions[0].columnBindings = [
        {
          sourceLocator: {
            kind: "byHeaderName",
            axis: "row",
            name: "Email Address",
          },
          columnDefinitionId: emailId,
          confidence: 0.9,
        },
        {
          sourceLocator: {
            kind: "byHeaderName",
            axis: "row",
            name: "Full Name",
          },
          columnDefinitionId: nameId,
          confidence: 0.9,
        },
      ];
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        workbook,
        userId
      );

      const result = await runDraftCommitInline({
        connectorDefinitionId,
        name: "Source-derived keys",
        plan,
        uploadSessionId,
      });
      const connectorInstanceId = result.connectorInstanceId;

      const [entity] = await (db as Db)
        .select()
        .from(connectorEntities)
        .where(eq(connectorEntities.connectorInstanceId, connectorInstanceId));
      expect(entity).toBeDefined();

      const mappings = await (db as Db)
        .select()
        .from(fieldMappings)
        .where(eq(fieldMappings.connectorEntityId, entity.id));
      const mappingKeys = new Set(mappings.map((m) => m.normalizedKey));
      // Source-derived keys, NOT catalog keys.
      expect(mappingKeys).toEqual(new Set(["email_address", "full_name"]));

      const records = await (db as Db)
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entity.id));
      expect(records).toHaveLength(1);

      // `normalizedData` now lives on the wide table. Read via the
      // hydrated repo to verify the source-derived keys line up with
      // the FieldMapping rows.
      const { entityRecordsRepo } =
        await import("../../../db/repositories/entity-records.repository.js");
      const [hydrated] = await entityRecordsRepo.findHydratedMany(entity.id);
      expect(hydrated.normalizedData).toEqual({
        email_address: "alice@example.com",
        full_name: "Alice Example",
      });
    });

    it("rolls back the ConnectorInstance and plan row when commit fails", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const planWithBlocker = makePlan(emailId, nameId);
      planWithBlocker.regions[0].warnings = [
        {
          code: "SEGMENT_MISSING_AXIS_NAME",
          severity: "blocker",
          message: "Synthetic blocker for rollback test",
        },
      ];

      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );
      await expect(
        runDraftCommitInline({
          connectorDefinitionId,
          name: "Should not persist",
          plan: planWithBlocker,
          uploadSessionId,
        })
      ).rejects.toMatchObject({
        status: 409,
        code: ApiCode.LAYOUT_PLAN_BLOCKER_WARNINGS,
      });

      // No instance should have survived the rollback.
      const stray = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Should not persist"));
      expect(stray).toHaveLength(0);

      const strayPlans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans);
      expect(strayPlans).toHaveLength(0);
    });

    it("rejects an invalid body", async () => {
      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({ connectorDefinitionId, name: "x" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
      // #745: the message names the field; details carry the issues.
      expect(res.body.message).toMatch(/^Invalid commit request body: plan: /);
      expect(res.body.details.issues[0].path).toEqual(["plan"]);
    });

    it("returns 403 PERMISSION_DENIED and creates nothing when the caller may not create connector instances (#710)", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );
      await denyForUser(db as Db, {
        organizationId,
        userId,
        verb: "write",
        resourceType: "connector_instance",
      });

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "Refused commit",
          plan: makePlan(emailId, nameId),
          uploadSessionId,
        });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
      expect(
        await (db as Db)
          .select()
          .from(connectorInstances)
          .where(eq(connectorInstances.organizationId, organizationId))
      ).toHaveLength(0);
      expect(
        await (db as Db)
          .select()
          .from(schema.jobs)
          .where(eq(schema.jobs.organizationId, organizationId))
      ).toHaveLength(0);
    });

    // #801: commit makes the plan's targetEntityDefinitionId an entity's key and
    // label, so the commit request holds it to the key limit before anything
    // is created.
    it("#801: refuses a plan whose entity key is over the limit and creates nothing", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );
      const plan = makePlan(emailId, nameId);
      plan.regions[0] = {
        ...plan.regions[0],
        targetEntityDefinitionId: "e".repeat(59),
      };

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "Long label commit",
          plan,
          uploadSessionId,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain(
        "Entity key must be 58 characters or fewer"
      );
      const instances = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Long label commit"));
      expect(instances).toHaveLength(0);
      const jobs = await (db as Db).select().from(schema.jobs);
      expect(jobs).toHaveLength(0);
    });

    // #1349 review: a number binding can't carry a retired format.
    it("refuses a number binding with precision:2, naming the column, and creates nothing", async () => {
      const ids = {
        name: await seedColumnDefinition(db as Db, organizationId, "name"),
        energyCost: await seedColumnDefinition(
          db as Db,
          organizationId,
          "energy_cost",
          "Energy cost",
          "number"
        ),
        researchedAt: await seedColumnDefinition(
          db as Db,
          organizationId,
          "researched_at",
          "Researched at",
          "datetime"
        ),
      };
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeTypedWorkbook(),
        userId
      );
      const plan = makeTypedPlan(ids);
      plan.regions[0]!.columnBindings = plan.regions[0]!.columnBindings.map(
        (b) =>
          b.columnDefinitionId === ids.energyCost
            ? { ...b, format: "precision:2" }
            : b
      );

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "Retired format commit",
          plan,
          uploadSessionId,
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FIELD_MAPPING_INVALID_FORMAT);
      expect(res.body.message).toBe(
        "Energy cost: Set decimal places on the column instead."
      );
      const instances = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.name, "Retired format commit"));
      expect(instances).toHaveLength(0);
    });

    it("commits a stored plan's retired number format as no format", async () => {
      const ids = {
        name: await seedColumnDefinition(db as Db, organizationId, "name"),
        energyCost: await seedColumnDefinition(
          db as Db,
          organizationId,
          "energy_cost",
          "Energy cost",
          "number"
        ),
        researchedAt: await seedColumnDefinition(
          db as Db,
          organizationId,
          "researched_at",
          "Researched at",
          "datetime"
        ),
      };
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeTypedWorkbook(),
        userId
      );
      const plan = makeTypedPlan(ids);
      plan.regions[0]!.columnBindings = plan.regions[0]!.columnBindings.map(
        (b) =>
          b.columnDefinitionId === ids.energyCost
            ? { ...b, format: "currency" }
            : b
      );

      // The processor path a sync's stored plan takes: no route check.
      await runDraftCommitInline({
        connectorDefinitionId,
        name: "Stored retired format",
        plan,
        uploadSessionId,
      });
      const [mapping] = await (db as Db)
        .select()
        .from(schema.fieldMappings)
        .where(eq(schema.fieldMappings.columnDefinitionId, ids.energyCost));
      expect(mapping?.format).toBeNull();
    });

    // #1458: a region whose sheet holds only its header used to produce no
    // entity, so the commit completed with `connectorEntityIds: []` and an
    // Active connector that listed nothing.
    describe("#1458: a region with no data rows", () => {
      const headerOnlySheet = (name = "Sheet1") => ({
        name,
        dimensions: { rows: 1, cols: 2 },
        cells: [
          { row: 1, col: 1, value: "email" },
          { row: 1, col: 2, value: "name" },
        ],
      });

      function headerOnlyRegion(
        plan: LayoutPlan,
        overrides: Partial<LayoutPlan["regions"][number]> = {}
      ): LayoutPlan["regions"][number] {
        return {
          ...plan.regions[0]!,
          bounds: { startRow: 1, startCol: 1, endRow: 1, endCol: 2 },
          identityStrategy: { kind: "rowPosition", confidence: 0.3 },
          ...overrides,
        } as LayoutPlan["regions"][number];
      }

      async function liveRecordCount(entityId: string): Promise<number> {
        const rows = await (db as Db)
          .select()
          .from(entityRecords)
          .where(eq(entityRecords.connectorEntityId, entityId));
        return rows.filter((r) => r.deleted === null).length;
      }

      it("creates the entity with its fields and no records", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const base = makePlan(emailId, nameId);
        const plan: LayoutPlan = {
          ...base,
          workbookFingerprint: {
            ...base.workbookFingerprint,
            dimensions: { Sheet1: { rows: 1, cols: 2 } },
          },
          regions: [headerOnlyRegion(base)],
        };
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          { sheets: [headerOnlySheet()] },
          userId
        );

        const result = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Template",
          plan,
          uploadSessionId,
        });

        const entities = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(
            eq(
              connectorEntities.connectorInstanceId,
              result.connectorInstanceId
            )
          );
        expect(entities.map((e) => e.key)).toEqual(["contacts"]);
        const entity = entities[0]!;
        expect(result.connectorEntityIds).toEqual([entity.id]);
        expect(result.recordCounts).toMatchObject({ created: 0 });

        const mappings = await (db as Db)
          .select()
          .from(fieldMappings)
          .where(eq(fieldMappings.connectorEntityId, entity.id));
        expect(new Set(mappings.map((m) => m.normalizedKey))).toEqual(
          new Set(["email", "name"])
        );
        const [wide] = (await (db as Db).execute(
          sql`SELECT to_regclass(${`er__${entity.id}`}) IS NOT NULL AS present`
        )) as unknown as Array<{ present: boolean }>;
        expect(wide?.present).toBe(true);
        expect(await liveRecordCount(entity.id)).toBe(0);

        const [instance] = await (db as Db)
          .select()
          .from(connectorInstances)
          .where(eq(connectorInstances.id, result.connectorInstanceId));
        expect(instance?.status).toBe("active");
      });

      it("creates every entity when only one region has data", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const base = makePlan(emailId, nameId);
        const plan: LayoutPlan = {
          ...base,
          workbookFingerprint: {
            ...base.workbookFingerprint,
            sheetNames: ["Sheet1", "Leads"],
            dimensions: {
              Sheet1: { rows: 3, cols: 2 },
              Leads: { rows: 1, cols: 2 },
            },
          },
          regions: [
            base.regions[0]!,
            headerOnlyRegion(base, {
              id: "r2",
              sheet: "Leads",
              targetEntityDefinitionId: "leads",
            }),
          ],
          confidence: { overall: 0.9, perRegion: { r1: 0.9, r2: 0.9 } },
        };
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          { sheets: [...makeWorkbook().sheets, headerOnlySheet("Leads")] },
          userId
        );

        const result = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Contacts and leads",
          plan,
          uploadSessionId,
        });

        const entities = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(
            eq(
              connectorEntities.connectorInstanceId,
              result.connectorInstanceId
            )
          );
        const byKey = new Map(entities.map((e) => [e.key, e.id]));
        expect([...byKey.keys()].sort()).toEqual(["contacts", "leads"]);
        expect(new Set(result.connectorEntityIds)).toEqual(
          new Set(byKey.values())
        );
        expect(await liveRecordCount(byKey.get("contacts")!)).toBe(2);
        expect(await liveRecordCount(byKey.get("leads")!)).toBe(0);
      });

      it("a recommit that narrows a region to its header row removes the region's records", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const first = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Contacts",
          plan: makePlan(emailId, nameId),
          uploadSessionId: await seedUploadSession(
            db as Db,
            organizationId,
            makeWorkbook(),
            userId
          ),
        });
        const entityId = first.connectorEntityIds[0]!;
        expect(await liveRecordCount(entityId)).toBe(2);

        const [planRow] = await (db as Db)
          .select()
          .from(connectorInstanceLayoutPlans)
          .where(
            eq(
              connectorInstanceLayoutPlans.connectorInstanceId,
              first.connectorInstanceId
            )
          );
        const plan = structuredClone(planRow!.plan) as LayoutPlan;
        plan.regions[0]!.bounds = {
          startRow: 1,
          startCol: 1,
          endRow: 1,
          endCol: 2,
        };
        await (db as Db)
          .update(connectorInstanceLayoutPlans)
          .set({ plan })
          .where(eq(connectorInstanceLayoutPlans.id, planRow!.id));

        const result = await LayoutPlanDraftService.runRecommit({
          kind: "recommit",
          organizationId,
          userId,
          connectorInstanceId: first.connectorInstanceId,
          planId: planRow!.id,
          workbookSource: {
            kind: "uploadSession",
            uploadSessionId: await seedUploadSession(
              db as Db,
              organizationId,
              makeWorkbook(),
              userId
            ),
          },
        });

        expect(result.connectorEntityIds).toEqual([entityId]);
        expect(await liveRecordCount(entityId)).toBe(0);
      });
    });

    describe("#1480: entity labels", () => {
      it("a draft commit creates the entity with the label the user typed", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeWorkbook(),
          userId
        );

        const res = await request(app)
          .post("/api/layout-plans/commit")
          .set("Authorization", "Bearer test-token")
          .send({
            connectorDefinitionId,
            name: "Labelled upload",
            plan: makePlan(emailId, nameId),
            uploadSessionId,
            entityLabels: { contacts: "Header only contacts" },
          });
        expect(res.status).toBe(202);
        await runQueuedCommitJob(res.body.payload.jobId);

        const [entity] = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(
            eq(
              connectorEntities.connectorInstanceId,
              res.body.payload.connectorInstanceId
            )
          );
        expect(entity!.key).toBe("contacts");
        expect(entity!.label).toBe("Header only contacts");
      });

      it("a key another connector uses is refused before anything is written, naming that connector", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const ownerId = generateId();
        await (db as Db).insert(connectorInstances).values({
          id: ownerId,
          organizationId,
          connectorDefinitionId,
          name: "Sales 2024",
          status: "active",
          config: null,
          credentials: null,
          lastSyncAt: null,
          lastErrorMessage: null,
          enabledCapabilityFlags: null,
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
        await seedEntityOwnedBy(ownerId, "contacts");
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeWorkbook(),
          userId
        );

        const res = await request(app)
          .post("/api/layout-plans/commit")
          .set("Authorization", "Bearer test-token")
          .send({
            connectorDefinitionId,
            name: "Second spreadsheet",
            plan: makePlan(emailId, nameId),
            uploadSessionId,
          });

        expect(res.status).toBe(409);
        expect(res.body.code).toBe(
          ApiCode.CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR
        );
        expect(res.body.message).toContain('"Sales 2024"');
        expect(res.body.message).not.toContain(ownerId);
        const instances = await (db as Db)
          .select()
          .from(connectorInstances)
          .where(eq(connectorInstances.organizationId, organizationId));
        expect(instances.map((i) => i.id)).toEqual([ownerId]);
        expect(
          await (db as Db).select().from(connectorInstanceLayoutPlans)
        ).toHaveLength(0);
      });

      it("a target with no label is created with its key as the label", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const result = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Unlabelled upload",
          plan: makePlan(emailId, nameId),
          uploadSessionId: await seedUploadSession(
            db as Db,
            organizationId,
            makeWorkbook(),
            userId
          ),
        });
        const [entity] = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(eq(connectorEntities.id, result.connectorEntityIds[0]!));
        expect(entity!.label).toBe("contacts");
      });

      it("a target named like an Object property with no label is created with its key as the label", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const plan = makePlan(emailId, nameId);
        const result = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Prototype keys",
          plan: {
            ...plan,
            regions: plan.regions.map((r) => ({
              ...r,
              targetEntityDefinitionId: "constructor",
            })),
          },
          uploadSessionId: await seedUploadSession(
            db as Db,
            organizationId,
            makeWorkbook(),
            userId
          ),
          entityLabels: {},
        });
        const [entity] = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(eq(connectorEntities.id, result.connectorEntityIds[0]!));
        expect(entity!.key).toBe("constructor");
        expect(entity!.label).toBe("constructor");
      });

      it("a recommit keeps a label the user renamed, and the key", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const first = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Contacts",
          plan: makePlan(emailId, nameId),
          uploadSessionId: await seedUploadSession(
            db as Db,
            organizationId,
            makeWorkbook(),
            userId
          ),
        });
        const entityId = first.connectorEntityIds[0]!;
        await (db as Db)
          .update(connectorEntities)
          .set({ label: "Renamed contacts" })
          .where(eq(connectorEntities.id, entityId));

        const [planRow] = await (db as Db)
          .select()
          .from(connectorInstanceLayoutPlans)
          .where(
            eq(
              connectorInstanceLayoutPlans.connectorInstanceId,
              first.connectorInstanceId
            )
          );
        await LayoutPlanDraftService.runRecommit({
          kind: "recommit",
          organizationId,
          userId,
          connectorInstanceId: first.connectorInstanceId,
          planId: planRow!.id,
          workbookSource: {
            kind: "uploadSession",
            uploadSessionId: await seedUploadSession(
              db as Db,
              organizationId,
              makeWorkbook(),
              userId
            ),
          },
        });

        const [entity] = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(eq(connectorEntities.id, entityId));
        expect(entity!.label).toBe("Renamed contacts");
        expect(entity!.key).toBe("contacts");
      });
    });

    describe("#1480: a recommit's entity labels", () => {
      // A file-upload connector recommits over an upload session of its own.
      beforeEach(async () => {
        await (db as Db)
          .update(connectorDefinitions)
          .set({ slug: "file-upload" })
          .where(eq(connectorDefinitions.id, connectorDefinitionId));
      });

      /** Commit `contacts`, then store a plan whose region targets `key`. */
      async function committedPlanTargeting(key: string) {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const first = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Contacts",
          plan: makePlan(emailId, nameId),
          uploadSessionId: await seedUploadSession(
            db as Db,
            organizationId,
            makeWorkbook(),
            userId
          ),
        });
        const [planRow] = await (db as Db)
          .select()
          .from(connectorInstanceLayoutPlans)
          .where(
            eq(
              connectorInstanceLayoutPlans.connectorInstanceId,
              first.connectorInstanceId
            )
          );
        const plan = structuredClone(planRow!.plan) as LayoutPlan;
        plan.regions[0]!.targetEntityDefinitionId = key;
        await (db as Db)
          .update(connectorInstanceLayoutPlans)
          .set({ plan })
          .where(eq(connectorInstanceLayoutPlans.id, planRow!.id));
        return {
          instanceId: first.connectorInstanceId,
          planId: planRow!.id,
        };
      }

      /** POST the recommit over a fresh upload session of the instance. */
      async function recommitRoute(
        instanceId: string,
        planId: string,
        extra: Record<string, unknown>
      ) {
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeWorkbook(),
          userId
        );
        const now = Date.now();
        await (db as Db).insert(schema.jobs).values({
          id: generateId(),
          organizationId,
          type: "layout_plan_commit",
          status: "completed",
          progress: 100,
          metadata: {
            kind: "recommit",
            organizationId,
            userId,
            connectorInstanceId: instanceId,
            planId,
            workbookSource: { kind: "uploadSession", uploadSessionId },
          },
          result: null,
          error: null,
          startedAt: now,
          completedAt: now,
          bullJobId: null,
          attempts: 1,
          maxAttempts: 1,
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
        return request(app)
          .post(
            `/api/connector-instances/${instanceId}/layout-plan/${planId}/commit`
          )
          .set("Authorization", "Bearer test-token")
          .send({ uploadSessionId, ...extra });
      }

      async function entityByKey(instanceId: string, key: string) {
        const rows = await (db as Db)
          .select()
          .from(connectorEntities)
          .where(eq(connectorEntities.connectorInstanceId, instanceId));
        return rows.find((r) => r.key === key);
      }

      it("creates a new entity with the label the user typed", async () => {
        const { instanceId, planId } = await committedPlanTargeting("deals");

        const res = await recommitRoute(instanceId, planId, {
          entityLabels: { deals: "Deals pipeline" },
        });
        expect(res.status).toBe(202);
        await runQueuedCommitJob(res.body.payload.jobId);

        expect((await entityByKey(instanceId, "deals"))!.label).toBe(
          "Deals pipeline"
        );
      });

      it("never relabels an entity the connector already has", async () => {
        const { instanceId, planId } = await committedPlanTargeting("contacts");

        const res = await recommitRoute(instanceId, planId, {
          entityLabels: { contacts: "New label" },
        });
        expect(res.status).toBe(202);
        await runQueuedCommitJob(res.body.payload.jobId);

        expect((await entityByKey(instanceId, "contacts"))!.label).toBe(
          "contacts"
        );
      });

      it("refuses a label for a key no region of the stored plan targets", async () => {
        const { instanceId, planId } = await committedPlanTargeting("deals");

        const res = await recommitRoute(instanceId, planId, {
          entityLabels: { contacts: "Contacts" },
        });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
        expect(res.body.message).toContain('"contacts"');
      });

      it("refuses a label past the name limit", async () => {
        const { instanceId, planId } = await committedPlanTargeting("deals");

        const res = await recommitRoute(instanceId, planId, {
          entityLabels: { deals: "x".repeat(121) },
        });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
      });
    });

    describe("C1 duplicate-target guard", () => {
      it("returns 400 LAYOUT_PLAN_DUPLICATE_ENTITY when the plan has two regions with the same targetEntityDefinitionId", async () => {
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeWorkbook(),
          userId
        );

        const plan = makePlan(emailId, nameId);
        // Duplicate the single region with a new id — both still target
        // "contacts". (The plan schema rejects identical ids.)
        plan.regions = [plan.regions[0], { ...plan.regions[0], id: "r2" }];

        await expect(
          runDraftCommitInline({
            connectorDefinitionId,
            name: "Duplicate target",
            plan,
            uploadSessionId,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: ApiCode.LAYOUT_PLAN_DUPLICATE_ENTITY,
        });

        // No rows should survive the outer rollback.
        const stray = await (db as Db)
          .select()
          .from(connectorInstances)
          .where(eq(connectorInstances.name, "Duplicate target"));
        expect(stray).toHaveLength(0);
        const strayPlans = await (db as Db)
          .select()
          .from(connectorInstanceLayoutPlans);
        expect(strayPlans).toHaveLength(0);
        const strayEntities = await (db as Db).select().from(connectorEntities);
        expect(strayEntities).toHaveLength(0);
        const strayMappings = await (db as Db).select().from(fieldMappings);
        expect(strayMappings).toHaveLength(0);
      });

      it("succeeds when the plan has one region per distinct target", async () => {
        // Regression — baseline shape still passes.
        const emailId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "email"
        );
        const nameId = await seedColumnDefinition(
          db as Db,
          organizationId,
          "name"
        );
        const uploadSessionId = await seedUploadSession(
          db as Db,
          organizationId,
          makeWorkbook(),
          userId
        );

        const result = await runDraftCommitInline({
          connectorDefinitionId,
          name: "Distinct targets baseline",
          plan: makePlan(emailId, nameId),
          uploadSessionId,
        });

        expect(result.connectorInstanceId).toBeDefined();
      });
    });
  });

  // ── connectorInstanceId path (google-sheets et al.) ────────────────

  /**
   * Seed a pending ConnectorInstance + populate the chunked workbook cache
   * under `connector:wb:<slug>:{id}` (Phase 4 layout — meta + per-sheet
   * row chunks). Slug controls which resolver the dispatcher picks
   * (google-sheets vs. microsoft-excel).
   */
  async function seedPendingConnectorInstance(
    db: Db,
    organizationId: string,
    workbook: WorkbookData,
    options: { definitionId?: string; slug?: string } = {}
  ): Promise<string> {
    const slug = options.slug ?? "google-sheets";
    let definitionId = options.definitionId;
    if (!definitionId) {
      const def = makeConnectorDefinition(generateId(), slug);
      await db.insert(connectorDefinitions).values(def as never);
      definitionId = def.id;
    }
    const instanceId = generateId();
    await db.insert(connectorInstances).values({
      id: instanceId,
      organizationId,
      connectorDefinitionId: definitionId,
      name: `Pending ${slug} instance`,
      status: "pending" as const,
      config: null,
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: null,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    const prefix = `connector:wb:${slug}:${instanceId}`;
    const sheetMetas = workbook.sheets.map((sheet, i) => ({
      sheetId: sheetIdOf(i, sheet.name),
      name: sheet.name,
      rowCount: sheet.dimensions.rows,
      colCount: sheet.dimensions.cols,
      hasMerges: sheet.cells.some((c) => c.merged !== undefined),
    }));
    redisStore.set(
      `${prefix}:meta`,
      JSON.stringify({
        sheets: sheetMetas,
        status: "ready" as const,
        createdAt: now,
      })
    );
    workbook.sheets.forEach((sheet, i) => {
      const sheetId = sheetMetas[i]!.sheetId;
      redisStore.set(
        `${prefix}:sheet:${sheetId}:rows:0`,
        JSON.stringify(sparseToDenseRows(sheet))
      );
    });
    return instanceId;
  }

  describe("POST /api/layout-plans/interpret — connectorInstanceId path", () => {
    it("reads the workbook from connector:wb:google-sheets:{id} cache and returns the plan", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      mockAnalyze.mockResolvedValue(analysis(makePlan(emailId, nameId)));

      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId: ciId, regionHints: [] });

      expect(res.status).toBe(200);
      expect(res.body.payload.plan.regions).toHaveLength(1);
    });

    it("rejects body with both uploadSessionId and connectorInstanceId", async () => {
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );
      const uploadSessionId = await seedUploadSession(
        db as Db,
        organizationId,
        makeWorkbook(),
        userId
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId: ciId, uploadSessionId, regionHints: [] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
    });

    it("rejects body with neither session id", async () => {
      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ regionHints: [] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
      // #745: the message names the field; details carry the issues.
      expect(res.body.message).toMatch(
        /^Invalid interpret request body: uploadSessionId: Exactly one of/
      );
      expect(res.body.details.issues[0].path).toEqual(["uploadSessionId"]);
    });

    it("returns 404 when the connector instance does not exist", async () => {
      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId: "nonexistent", regionHints: [] });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("dispatches to the microsoft-excel resolver when the connector definition slug is microsoft-excel", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      mockAnalyze.mockResolvedValue(analysis(makePlan(emailId, nameId)));

      // Seed a microsoft-excel-shaped instance: cache key uses the
      // microsoft-excel slug so only the right dispatcher branch finds
      // it. If layout-plan-draft.service hardcoded gsheets again, the
      // cache lookup would miss and this would 404.
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { slug: "microsoft-excel" }
      );

      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId: ciId, regionHints: [] });

      expect(res.status).toBe(200);
      expect(res.body.payload.plan.regions).toHaveLength(1);
    });
  });

  describe("POST /api/layout-plans/commit — connectorInstanceId path", () => {
    it("#769: is refused while a job holds the connector, writing no plan", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );
      await (db as Db).insert(schema.jobs).values({
        id: `job-${ciId}`,
        organizationId,
        type: "connector_sync",
        status: "active",
        progress: 0,
        metadata: { connectorInstanceId: ciId, organizationId },
        attempts: 1,
        maxAttempts: 3,
        lockScopes: [`instance:${ciId}`],
        created: Date.now(),
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      const plansFor = async () =>
        (db as Db)
          .select()
          .from(connectorInstanceLayoutPlans)
          .where(eq(connectorInstanceLayoutPlans.connectorInstanceId, ciId));
      const before = (await plansFor()).length;

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "GS commit",
          plan: makePlan(emailId, nameId),
          connectorInstanceId: ciId,
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
      expect((await plansFor()).length).toBe(before);
    });

    it("#1480: is not refused for keys its own entities hold, and keeps their labels", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );
      await seedEntityOwnedBy(ciId, "contacts", "Kept contacts");

      const res = await request(app)
        .post("/api/layout-plans/commit")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId,
          name: "GS commit",
          plan: makePlan(emailId, nameId),
          connectorInstanceId: ciId,
          entityLabels: { contacts: "New label" },
        });
      expect(res.status).toBe(202);
      await runQueuedCommitJob(res.body.payload.jobId);

      const [entity] = await (db as Db)
        .select()
        .from(connectorEntities)
        .where(eq(connectorEntities.connectorInstanceId, ciId));
      expect(entity!.label).toBe("Kept contacts");
    });

    it("flips the pending instance to active without creating a new one", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );

      const result = await runDraftCommitInline({
        connectorDefinitionId,
        name: "GS commit",
        plan: makePlan(emailId, nameId),
        connectorInstanceId: ciId,
      });

      // Returns the SAME instance id — not a fresh one.
      expect(result.connectorInstanceId).toBe(ciId);

      const all = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.organizationId, organizationId));
      expect(all).toHaveLength(1);
      expect(all[0]?.status).toBe("active");
    });

    it("flips the pending instance to 'error' and keeps the plan when commit fails (existing-instance rollback)", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      // Use a definitely-bogus columnDefinitionId in the plan so commit fails.
      const ciId = await seedPendingConnectorInstance(
        db as Db,
        organizationId,
        makeWorkbook(),
        { definitionId: connectorDefinitionId, slug: "google-sheets" }
      );

      await expect(
        runDraftCommitInline({
          connectorDefinitionId,
          name: "GS bad",
          plan: makePlan(emailId, "nonexistent-cd"),
          connectorInstanceId: ciId,
        })
      ).rejects.toBeDefined();

      // Instance still present, flipped from 'pending' to 'error' so the
      // detail view can surface the failure (and the entry-point button
      // for the edit-layout-plan flow stops showing it as "in progress").
      const after = await (db as Db)
        .select()
        .from(connectorInstances)
        .where(eq(connectorInstances.id, ciId));
      expect(after).toHaveLength(1);
      expect(after[0]?.status).toBe("error");
      expect(after[0]?.lastErrorMessage).toBeTruthy();

      // Plan survives — the user can open it in the edit-layout-plan
      // view, fix whatever the commit halted on (drift, blocker
      // warnings, identity strategy), and recommit. Without this, an
      // OAuth-flow connector would be stranded with no plan and no
      // recovery affordance.
      const plans = await (db as Db)
        .select()
        .from(connectorInstanceLayoutPlans)
        .where(eq(connectorInstanceLayoutPlans.connectorInstanceId, ciId));
      expect(plans).toHaveLength(1);
    });

    it("returns 404 when the connectorInstanceId does not exist", async () => {
      const emailId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "email"
      );
      const nameId = await seedColumnDefinition(
        db as Db,
        organizationId,
        "name"
      );

      await expect(
        runDraftCommitInline({
          connectorDefinitionId,
          name: "GS missing",
          plan: makePlan(emailId, nameId),
          connectorInstanceId: "nonexistent",
        })
      ).rejects.toMatchObject({
        status: 404,
        code: ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
      });
    });
  });
});
