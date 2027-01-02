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
import { and, sql, eq } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import type { FilterExpression } from "@portalai/core/contracts";
import {
  jobLockScopes,
  lockScopeKey,
  type JobType,
} from "@portalai/core/models";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { JobLockService } from "../../../services/job-lock.service.js";
import { entityRecordClearProcessor } from "../../../queues/processors/entity-record-clear.processor.js";
import { revalidationProcessor } from "../../../queues/processors/revalidation.processor.js";
import { wideTableRepo } from "../../../db/repositories/wide-table.repository.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  projectToWideRow,
  buildMappingsForProjection,
} from "../../../services/wide-table-projection.util.js";

const AUTH0_ID = "auth0|ci-test-user";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: AUTH0_ID } } as never;
    next();
  },
}));

// Mock Auth0Service (required by profile router which shares the protected router)
jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

const { app } = await import("../../../app.js");

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  entityRecords,
} = schema;

// ── Helpers ────────────────────────────────────────────────────────

const now = Date.now();

function createConnectorDefinition(
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    slug: `slug-${generateId()}`,
    display: "Test Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: null,
    capabilityFlags: { sync: true, read: true, write: false },
    isActive: true,
    version: "1.0.0",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createConnectorInstance(
  connectorDefinitionId: string,
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    connectorDefinitionId,
    organizationId,
    name: "Test Instance",
    status: "active" as const,
    config: null,
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: { read: true, write: true },
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createConnEntity(organizationId: string, connectorInstanceId: string) {
  return {
    id: generateId(),
    organizationId,
    connectorInstanceId,
    key: `entity_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label: "Test Entity",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createColumnDef(
  organizationId: string,
  key: string,
  type: string,
  label?: string
) {
  return {
    id: generateId(),
    organizationId,
    key,
    label: label ?? key,
    type,
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createFieldMapping(
  organizationId: string,
  connectorEntityId: string,
  columnDefinitionId: string,
  sourceField: string
) {
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    columnDefinitionId,
    sourceField,
    isPrimaryKey: false,
    normalizedKey: sourceField,
    required: false,
    defaultValue: null,
    format: null,
    enumValues: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createEntityRecord(
  organizationId: string,
  connectorEntityId: string,
  data: Record<string, unknown>,
  sourceId: string,
  createdBy: string
) {
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    data,
    normalizedData: data,
    sourceId,
    checksum: generateId().slice(0, 16),
    syncedAt: now,
    validationErrors: null,
    isValid: true,
    created: now,
    createdBy,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

/** Seed the full chain: user, org, definition, instance, entity, column definitions, field mappings. */
async function seedFullStack(
  db: ReturnType<typeof drizzle>,
  auth0Id: string = AUTH0_ID
) {
  const { userId, organizationId } = await seedUserAndOrg(db, auth0Id);

  // #1276: the instance below has write on, so its type must allow writes.
  const def = createConnectorDefinition({
    capabilityFlags: { sync: true, read: true, write: true },
  });
  await db.insert(connectorDefinitions).values(def as never);

  const inst = createConnectorInstance(def.id, organizationId);
  await db.insert(connectorInstances).values(inst as never);

  const entity = createConnEntity(organizationId, inst.id);
  await db.insert(connectorEntities).values(entity as never);

  // Column definitions for all testable types
  const cols = {
    user_id: createColumnDef(organizationId, "user_id", "number", "User ID"),
    name: createColumnDef(organizationId, "name", "string", "Name"),
    score: createColumnDef(organizationId, "score", "number", "Score"),
    is_active: createColumnDef(
      organizationId,
      "is_active",
      "boolean",
      "Active"
    ),
    signup_date: createColumnDef(
      organizationId,
      "signup_date",
      "date",
      "Signup Date"
    ),
    last_login: createColumnDef(
      organizationId,
      "last_login",
      "datetime",
      "Last Login"
    ),
  };

  await db.insert(columnDefinitions).values(Object.values(cols) as never);

  // Field mappings connect column definitions to the entity
  const mappings = Object.entries(cols).map(([key, col]) =>
    createFieldMapping(organizationId, entity.id, col.id, key)
  );
  await db.insert(fieldMappings).values(mappings as never);

  // Reconcile the wide table so `er__<id>` exists with c_<key> columns
  // for every field-mapping. After Phase 2, reads project from here.
  wideTableStatementCache.clear();
  await wideTableReconcilerService.reconcileEntity(
    entity.id,
    db as unknown as DbClient
  );

  return { userId, organizationId, connectorEntityId: entity.id, cols };
}

/**
 * Insert rows into both `entity_records` and the corresponding
 * `er__<id>` wide table so post-Phase-2 read paths (which JOIN the
 * wide table) find matching rows.
 */
async function insertEntityRecordsWithWide(
  db: ReturnType<typeof drizzle>,
  connectorEntityId: string,
  rows: Array<ReturnType<typeof createEntityRecord>>
) {
  if (rows.length === 0) return;
  await db.insert(entityRecords).values(rows as never);
  const dbClient = db as unknown as DbClient;
  const stmt = await wideTableStatementCache.get(connectorEntityId, dbClient);
  const mappings = buildMappingsForProjection(stmt.columns);
  // Build a (normalizedKey → pgType) map so we can coerce empty
  // strings to NULL for non-text typed columns (numeric/date/etc).
  // The old JSONB path stored "" verbatim; the typed-column path
  // rejects it. NULL is the right typed equivalent.
  const pgTypeByKey = new Map<string, string>(
    stmt.columns.map((c) => [c.normalizedKey, c.pgType])
  );
  await wideTableRepo.upsertMany(
    connectorEntityId,
    rows.map((r) => {
      const sanitized: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r.normalizedData ?? {})) {
        sanitized[k] = coerceForPgType(v, pgTypeByKey.get(k));
      }
      return projectToWideRow(
        {
          id: r.id,
          organizationId: r.organizationId,
          sourceId: r.sourceId,
          syncedAt: r.syncedAt,
          isValid: r.isValid,
          normalizedData: sanitized,
        },
        mappings
      );
    }),
    dbClient
  );
}

/**
 * Coerce a JS value into something Postgres will accept for the given
 * pgType. Empty strings, non-numeric strings in numeric columns, and
 * non-date strings in date columns all become NULL — matching the
 * JSONB regex-guard behaviour the filter/sort SQL used pre-Phase-2.
 */
function coerceForPgType(value: unknown, pgType: string | undefined): unknown {
  if (!pgType) return value;
  if (value === null || value === undefined) return null;
  if (pgType === "text" || pgType === "jsonb") {
    return value;
  }
  if (pgType === "text[]") {
    return Array.isArray(value) ? value : [String(value)];
  }
  if (value === "") return null;
  const s = String(value);
  if (pgType === "numeric") {
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  }
  if (pgType === "boolean") {
    if (s === "true") return true;
    if (s === "false") return false;
    return null;
  }
  if (pgType === "date" || pgType === "timestamptz") {
    return Number.isNaN(Date.parse(s)) ? null : s;
  }
  return value;
}

describe("Entity Record Router — Sorting", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  /** Build the records URL for a given entity. */
  const recordsUrl = (connectorEntityId: string) =>
    `/api/connector-entities/${connectorEntityId}/records`;

  // ── Helper: seed records and assert sort order ──────────────────

  async function seedRecordsAndSort(opts: {
    sortBy: string;
    sortOrder: "asc" | "desc";
    records: Record<string, unknown>[];
    expectedOrder: unknown[];
    fieldKey: string;
  }) {
    const { userId, organizationId, connectorEntityId } = await seedFullStack(
      db as ReturnType<typeof drizzle>
    );

    const rows = opts.records.map((data, i) =>
      createEntityRecord(
        organizationId,
        connectorEntityId,
        data,
        String(i + 1),
        userId
      )
    );
    await insertEntityRecordsWithWide(
      db as ReturnType<typeof drizzle>,
      connectorEntityId,
      rows
    );

    const res = await request(app)
      .get(recordsUrl(connectorEntityId))
      .query({
        sortBy: opts.sortBy,
        sortOrder: opts.sortOrder,
        limit: 100,
      })
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const actual = res.body.payload.records.map(
      (r: { normalizedData: Record<string, unknown> }) =>
        r.normalizedData[opts.fieldKey]
    );
    expect(actual).toEqual(opts.expectedOrder);
  }

  // ── Number sorting ─────────────────────────────────────────────

  describe("number columns", () => {
    const records = [
      {
        user_id: "3",
        name: "Charlie",
        score: "10.5",
        is_active: "true",
        signup_date: "2023-01-01",
        last_login: "2023-01-01T00:00:00Z",
      },
      {
        user_id: "1",
        name: "Alice",
        score: "2.3",
        is_active: "false",
        signup_date: "2022-06-15",
        last_login: "2022-06-15T12:00:00Z",
      },
      {
        user_id: "20",
        name: "Bob",
        score: "100",
        is_active: "true",
        signup_date: "2024-03-10",
        last_login: "2024-03-10T08:30:00Z",
      },
      {
        user_id: "5",
        name: "Diana",
        score: "7.8",
        is_active: "false",
        signup_date: "2023-09-20",
        last_login: "2023-09-20T16:45:00Z",
      },
    ];

    it.each([
      ["sortOrder", "sideways"],
      ["limit", "lots"],
    ])(
      "#678: an invalid %s is a 400 ENTITY_RECORD_INVALID_QUERY, not a 500",
      async (param, value) => {
        const { connectorEntityId } = await seedFullStack(
          db as ReturnType<typeof drizzle>
        );
        const res = await request(app)
          .get(recordsUrl(connectorEntityId))
          .query({ [param]: value })
          .set("Authorization", "Bearer test-token");
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("ENTITY_RECORD_INVALID_QUERY");
        // #745: the message names the parameter; details carry the issues.
        expect(res.body.message).toMatch(
          new RegExp(`^Invalid entity record query: ${param}: `)
        );
        expect(res.body.details.issues[0].path).toEqual([param]);
      }
    );

    it("should sort by numeric column ascending (user_id)", async () => {
      await seedRecordsAndSort({
        sortBy: "user_id",
        sortOrder: "asc",
        records,
        expectedOrder: ["1", "3", "5", "20"],
        fieldKey: "user_id",
      });
    });

    it("should sort by numeric column descending (user_id)", async () => {
      await seedRecordsAndSort({
        sortBy: "user_id",
        sortOrder: "desc",
        records,
        expectedOrder: ["20", "5", "3", "1"],
        fieldKey: "user_id",
      });
    });

    it("should sort by decimal number column ascending (score)", async () => {
      await seedRecordsAndSort({
        sortBy: "score",
        sortOrder: "asc",
        records,
        expectedOrder: ["2.3", "7.8", "10.5", "100"],
        fieldKey: "score",
      });
    });

    it("should sort by decimal number column descending (score)", async () => {
      await seedRecordsAndSort({
        sortBy: "score",
        sortOrder: "desc",
        records,
        expectedOrder: ["100", "10.5", "7.8", "2.3"],
        fieldKey: "score",
      });
    });
  });

  // ── String sorting ─────────────────────────────────────────────

  describe("string columns", () => {
    const records = [
      {
        user_id: "1",
        name: "Charlie",
        score: "1",
        is_active: "true",
        signup_date: "2023-01-01",
        last_login: "2023-01-01T00:00:00Z",
      },
      {
        user_id: "2",
        name: "Alice",
        score: "2",
        is_active: "true",
        signup_date: "2023-01-02",
        last_login: "2023-01-02T00:00:00Z",
      },
      {
        user_id: "3",
        name: "Bob",
        score: "3",
        is_active: "true",
        signup_date: "2023-01-03",
        last_login: "2023-01-03T00:00:00Z",
      },
    ];

    it("should sort by string column ascending (name)", async () => {
      await seedRecordsAndSort({
        sortBy: "name",
        sortOrder: "asc",
        records,
        expectedOrder: ["Alice", "Bob", "Charlie"],
        fieldKey: "name",
      });
    });

    it("should sort by string column descending (name)", async () => {
      await seedRecordsAndSort({
        sortBy: "name",
        sortOrder: "desc",
        records,
        expectedOrder: ["Charlie", "Bob", "Alice"],
        fieldKey: "name",
      });
    });
  });

  // ── Date sorting ───────────────────────────────────────────────

  describe("date columns", () => {
    const records = [
      {
        user_id: "1",
        name: "A",
        score: "1",
        is_active: "true",
        signup_date: "2024-03-10",
        last_login: "2024-03-10T08:30:00Z",
      },
      {
        user_id: "2",
        name: "B",
        score: "2",
        is_active: "true",
        signup_date: "2022-06-15",
        last_login: "2022-06-15T12:00:00Z",
      },
      {
        user_id: "3",
        name: "C",
        score: "3",
        is_active: "true",
        signup_date: "2023-01-01",
        last_login: "2023-01-01T00:00:00Z",
      },
      {
        user_id: "4",
        name: "D",
        score: "4",
        is_active: "true",
        signup_date: "2023-09-20",
        last_login: "2023-09-20T16:45:00Z",
      },
    ];

    it("should sort by date column ascending (signup_date)", async () => {
      await seedRecordsAndSort({
        sortBy: "signup_date",
        sortOrder: "asc",
        records,
        expectedOrder: ["2022-06-15", "2023-01-01", "2023-09-20", "2024-03-10"],
        fieldKey: "signup_date",
      });
    });

    it("should sort by date column descending (signup_date)", async () => {
      await seedRecordsAndSort({
        sortBy: "signup_date",
        sortOrder: "desc",
        records,
        expectedOrder: ["2024-03-10", "2023-09-20", "2023-01-01", "2022-06-15"],
        fieldKey: "signup_date",
      });
    });
  });

  // ── Datetime sorting ───────────────────────────────────────────

  describe("datetime columns", () => {
    const records = [
      {
        user_id: "1",
        name: "A",
        score: "1",
        is_active: "true",
        signup_date: "2023-01-01",
        last_login: "2024-03-10T08:30:00Z",
      },
      {
        user_id: "2",
        name: "B",
        score: "2",
        is_active: "true",
        signup_date: "2023-01-02",
        last_login: "2022-06-15T12:00:00Z",
      },
      {
        user_id: "3",
        name: "C",
        score: "3",
        is_active: "true",
        signup_date: "2023-01-03",
        last_login: "2023-01-01T00:00:00Z",
      },
      {
        user_id: "4",
        name: "D",
        score: "4",
        is_active: "true",
        signup_date: "2023-01-04",
        last_login: "2023-09-20T16:45:00Z",
      },
    ];

    it("should sort by datetime column ascending (last_login)", async () => {
      // Postgres `timestamptz` outputs via JSONB as "+00:00" rather than
      // "Z" — different serialisation, same instant.
      await seedRecordsAndSort({
        sortBy: "last_login",
        sortOrder: "asc",
        records,
        expectedOrder: [
          "2022-06-15T12:00:00+00:00",
          "2023-01-01T00:00:00+00:00",
          "2023-09-20T16:45:00+00:00",
          "2024-03-10T08:30:00+00:00",
        ],
        fieldKey: "last_login",
      });
    });

    it("should sort by datetime column descending (last_login)", async () => {
      await seedRecordsAndSort({
        sortBy: "last_login",
        sortOrder: "desc",
        records,
        expectedOrder: [
          "2024-03-10T08:30:00+00:00",
          "2023-09-20T16:45:00+00:00",
          "2023-01-01T00:00:00+00:00",
          "2022-06-15T12:00:00+00:00",
        ],
        fieldKey: "last_login",
      });
    });
  });

  describe("null and empty value handling", () => {
    it("should sort numeric column with missing values (nulls last)", async () => {
      await seedRecordsAndSort({
        sortBy: "score",
        sortOrder: "asc",
        records: [
          {
            user_id: "1",
            name: "A",
            score: "50",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          {
            user_id: "2",
            name: "B",
            score: "",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          {
            user_id: "3",
            name: "C",
            score: "10",
            is_active: "true",
            signup_date: "2023-01-03",
            last_login: "2023-01-03T00:00:00Z",
          },
        ],
        // Empty string treated as null, pushed to end
        expectedOrder: ["10", "50", null],
        fieldKey: "score",
      });
    });

    it("should sort numeric column with missing values descending (nulls last)", async () => {
      await seedRecordsAndSort({
        sortBy: "score",
        sortOrder: "desc",
        records: [
          {
            user_id: "1",
            name: "A",
            score: "50",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          {
            user_id: "2",
            name: "B",
            score: "",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          {
            user_id: "3",
            name: "C",
            score: "10",
            is_active: "true",
            signup_date: "2023-01-03",
            last_login: "2023-01-03T00:00:00Z",
          },
        ],
        expectedOrder: ["50", "10", null],
        fieldKey: "score",
      });
    });

    it("should sort date column with missing values (nulls last)", async () => {
      await seedRecordsAndSort({
        sortBy: "signup_date",
        sortOrder: "asc",
        records: [
          {
            user_id: "1",
            name: "A",
            score: "1",
            is_active: "true",
            signup_date: "2024-01-15",
            last_login: "2024-01-15T00:00:00Z",
          },
          {
            user_id: "2",
            name: "B",
            score: "2",
            is_active: "true",
            signup_date: "",
            last_login: "2023-01-01T00:00:00Z",
          },
          {
            user_id: "3",
            name: "C",
            score: "3",
            is_active: "true",
            signup_date: "2023-06-01",
            last_login: "2023-06-01T00:00:00Z",
          },
        ],
        expectedOrder: ["2023-06-01", "2024-01-15", null],
        fieldKey: "signup_date",
      });
    });

    it("should handle records where the sort key is entirely absent", async () => {
      const { userId, organizationId, connectorEntityId } = await seedFullStack(
        db as ReturnType<typeof drizzle>
      );

      // One record has score, the other doesn't have the key at all
      const rows = [
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "1",
            name: "A",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          "1",
          userId
        ),
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "2",
            name: "B",
            score: "42",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          "2",
          userId
        ),
      ];
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        connectorEntityId,
        rows
      );

      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ sortBy: "score", sortOrder: "asc", limit: 100 })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // Record with score=42 comes first, missing key sorts last
      const scores = res.body.payload.records.map(
        (r: { normalizedData: Record<string, unknown> }) =>
          r.normalizedData.score ?? null
      );
      expect(scores).toEqual(["42", null]);
    });
  });

  // ── Invalid / mixed data handling ───────────────────────────────

  describe("invalid data handling", () => {
    it("should not fail when numeric column contains non-numeric text", async () => {
      await seedRecordsAndSort({
        sortBy: "score",
        sortOrder: "asc",
        records: [
          {
            user_id: "1",
            name: "A",
            score: "25",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          {
            user_id: "2",
            name: "B",
            score: "N/A",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          {
            user_id: "3",
            name: "C",
            score: "10",
            is_active: "true",
            signup_date: "2023-01-03",
            last_login: "2023-01-03T00:00:00Z",
          },
        ],
        // Non-numeric "N/A" coerced to NULL on the wide-table side,
        // pushed to end. The raw `data` JSONB still keeps "N/A" — only
        // the typed wide column is null-coerced.
        expectedOrder: ["10", "25", null],
        fieldKey: "score",
      });
    });

    it("should fall back to created sort for non-sortable boolean column", async () => {
      const { userId, organizationId, connectorEntityId } = await seedFullStack(
        db as ReturnType<typeof drizzle>
      );

      const rows = [
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "1",
            name: "A",
            score: "1",
            is_active: "false",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          "1",
          userId
        ),
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "2",
            name: "B",
            score: "2",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          "2",
          userId
        ),
      ];
      rows[0].created = now - 1000;
      rows[1].created = now;

      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        connectorEntityId,
        rows
      );

      // Boolean is not sortable, so it falls back to created asc
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ sortBy: "is_active", sortOrder: "asc", limit: 100 })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const ids = res.body.payload.records.map(
        (r: { sourceId: string }) => r.sourceId
      );
      expect(ids).toEqual(["1", "2"]);
    });
  });

  // ── Table column sorting (fallback) ────────────────────────────

  describe("table column sorting", () => {
    it("should sort by built-in created column ascending", async () => {
      const { userId, organizationId, connectorEntityId } = await seedFullStack(
        db as ReturnType<typeof drizzle>
      );

      const rows = [
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "1",
            name: "A",
            score: "1",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          "1",
          userId
        ),
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "2",
            name: "B",
            score: "2",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          "2",
          userId
        ),
      ];
      // Offset the created timestamps so ordering is deterministic
      rows[0].created = now - 1000;
      rows[1].created = now;

      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        connectorEntityId,
        rows
      );

      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ sortBy: "created", sortOrder: "asc", limit: 100 })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const ids = res.body.payload.records.map(
        (r: { sourceId: string }) => r.sourceId
      );
      expect(ids).toEqual(["1", "2"]);
    });

    it("should fall back to created when sortBy is unknown", async () => {
      const { userId, organizationId, connectorEntityId } = await seedFullStack(
        db as ReturnType<typeof drizzle>
      );

      const rows = [
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "1",
            name: "A",
            score: "1",
            is_active: "true",
            signup_date: "2023-01-01",
            last_login: "2023-01-01T00:00:00Z",
          },
          "1",
          userId
        ),
        createEntityRecord(
          organizationId,
          connectorEntityId,
          {
            user_id: "2",
            name: "B",
            score: "2",
            is_active: "true",
            signup_date: "2023-01-02",
            last_login: "2023-01-02T00:00:00Z",
          },
          "2",
          userId
        ),
      ];
      rows[0].created = now - 1000;
      rows[1].created = now;

      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        connectorEntityId,
        rows
      );

      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ sortBy: "nonexistent_field", sortOrder: "desc", limit: 100 })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // Falls back to sorting by created desc
      const ids = res.body.payload.records.map(
        (r: { sourceId: string }) => r.sourceId
      );
      expect(ids).toEqual(["2", "1"]);
    });
  });
});

// ═══════════════════════════════════════════════════════════════════
// Advanced Filters integration tests
// ═══════════════════════════════════════════════════════════════════

describe("Entity Record Router — Advanced Filters", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  const recordsUrl = (connectorEntityId: string) =>
    `/api/connector-entities/${connectorEntityId}/records`;

  /** Base64-encode a FilterExpression. */
  function encodeFilters(expr: FilterExpression): string {
    return Buffer.from(JSON.stringify(expr)).toString("base64");
  }

  /** Seed the full stack + a standard set of records for filter tests. */
  async function seedFilterData() {
    const { userId, organizationId, connectorEntityId } = await seedFullStack(
      db as ReturnType<typeof drizzle>
    );

    const records = [
      {
        user_id: "1",
        name: "Alice",
        score: "90",
        is_active: "true",
        signup_date: "2023-01-15",
        last_login: "2023-01-15T10:00:00Z",
      },
      {
        user_id: "2",
        name: "Bob",
        score: "75",
        is_active: "false",
        signup_date: "2023-06-20",
        last_login: "2023-06-20T14:30:00Z",
      },
      {
        user_id: "3",
        name: "Charlie",
        score: "60",
        is_active: "true",
        signup_date: "2024-01-10",
        last_login: "2024-01-10T08:00:00Z",
      },
      {
        user_id: "4",
        name: "Diana",
        score: "85",
        is_active: "false",
        signup_date: "2022-11-05",
        last_login: "2022-11-05T16:45:00Z",
      },
      {
        user_id: "5",
        name: "Eve",
        score: "",
        is_active: "true",
        signup_date: "",
        last_login: "",
      },
    ];

    const rows = records.map((data, i) =>
      createEntityRecord(
        organizationId,
        connectorEntityId,
        data,
        String(i + 1),
        userId
      )
    );
    await insertEntityRecordsWithWide(
      db as ReturnType<typeof drizzle>,
      connectorEntityId,
      rows
    );

    return { connectorEntityId };
  }

  /** Extract sorted names from response. */
  function names(res: request.Response): string[] {
    return res.body.payload.records.map(
      (r: { normalizedData: Record<string, unknown> }) => r.normalizedData.name
    );
  }

  describe("string filters", () => {
    it("should filter by eq on string column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "name", operator: "eq", value: "Alice" }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).toEqual(["Alice"]);
    });

    it("should filter by contains (case-insensitive)", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "name", operator: "contains", value: "ali" }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).toEqual(["Alice"]);
    });

    it("should filter by starts_with", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "name", operator: "starts_with", value: "Ch" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).toEqual(["Charlie"]);
    });

    it("should filter by ends_with", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "name", operator: "ends_with", value: "na" }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).toEqual(["Diana"]);
    });

    it("should filter by neq on string column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "name", operator: "neq", value: "Alice" }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).not.toContain("Alice");
      expect(res.body.payload.total).toBe(4);
    });

    it("should filter by not_contains", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "name", operator: "not_contains", value: "li" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // "Alice" and "Charlie" contain "li"
      const result = names(res);
      expect(result).not.toContain("Alice");
      expect(result).not.toContain("Charlie");
    });
  });

  describe("numeric filters", () => {
    it("should filter by gt on number column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "score", operator: "gt", value: 80 }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // scores > 80: Alice(90), Diana(85)
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Alice");
      expect(result).toContain("Diana");
    });

    it("should filter by lte on number column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "score", operator: "lte", value: 75 }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // scores <= 75: Bob(75), Charlie(60)
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Bob");
      expect(result).toContain("Charlie");
    });

    it("should filter by between on number column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "score", operator: "between", value: ["70", "90"] },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // 70 <= score <= 90: Alice(90), Bob(75), Diana(85)
      const result = names(res);
      expect(result).toHaveLength(3);
      expect(result).toContain("Alice");
      expect(result).toContain("Bob");
      expect(result).toContain("Diana");
    });

    it("should filter by eq on number column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "score", operator: "eq", value: 60 }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(names(res)).toEqual(["Charlie"]);
    });
  });

  describe("boolean filters", () => {
    it("should filter by eq true on boolean column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: true }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // active: Alice, Charlie, Eve
      const result = names(res);
      expect(result).toHaveLength(3);
      expect(result).toContain("Alice");
      expect(result).toContain("Charlie");
      expect(result).toContain("Eve");
    });

    it("should filter by eq false on boolean column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: false }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // inactive: Bob, Diana
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Bob");
      expect(result).toContain("Diana");
    });
  });

  describe("date filters", () => {
    it("should filter by gte on date column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "signup_date", operator: "gte", value: "2023-06-01" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // signup >= 2023-06-01: Bob(2023-06-20), Charlie(2024-01-10)
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Bob");
      expect(result).toContain("Charlie");
    });

    it("should filter by between on date column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              {
                field: "signup_date",
                operator: "between",
                value: ["2023-01-01", "2023-12-31"],
              },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // 2023-01-01 to 2023-12-31: Alice(2023-01-15), Bob(2023-06-20)
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Alice");
      expect(result).toContain("Bob");
    });
  });

  // ── is_empty / is_not_empty ─────────────────────────────────────

  describe("empty/not-empty filters", () => {
    it("should filter by is_empty on string column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "score", operator: "is_empty", value: null }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // Only Eve has empty score
      expect(names(res)).toEqual(["Eve"]);
    });

    it("should filter by is_not_empty on string column", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "score", operator: "is_not_empty", value: null },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // 4 records with non-empty scores
      expect(res.body.payload.total).toBe(4);
      expect(names(res)).not.toContain("Eve");
    });
  });

  describe("AND / OR combinators", () => {
    it("should combine conditions with AND", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "is_active", operator: "eq", value: true },
              { field: "score", operator: "gt", value: 80 },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // active AND score>80: only Alice(90, active)
      expect(names(res)).toEqual(["Alice"]);
    });

    it("should combine conditions with OR", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "or",
            conditions: [
              { field: "name", operator: "eq", value: "Alice" },
              { field: "name", operator: "eq", value: "Bob" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Alice");
      expect(result).toContain("Bob");
    });

    it("should support nested AND inside OR", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "or",
            conditions: [
              // Group 1: active AND score > 80 → Alice
              {
                combinator: "and",
                conditions: [
                  { field: "is_active", operator: "eq", value: true },
                  { field: "score", operator: "gt", value: 80 },
                ],
              },
              // Group 2: signup before 2023 → Diana
              {
                combinator: "and",
                conditions: [
                  { field: "signup_date", operator: "lt", value: "2023-01-01" },
                ],
              },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const result = names(res);
      expect(result).toHaveLength(2);
      expect(result).toContain("Alice");
      expect(result).toContain("Diana");
    });
  });

  // ── Pagination reset with filters ───────────────────────────────

  describe("pagination with filters", () => {
    it("should return correct total count for filtered results", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 2,
          offset: 0,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: true }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.total).toBe(3); // Alice, Charlie, Eve
      expect(res.body.payload.records).toHaveLength(2); // limited to 2
    });

    it("should paginate filtered results with offset", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 2,
          offset: 2,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: true }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.total).toBe(3);
      expect(res.body.payload.records).toHaveLength(1); // 3rd of 3
    });
  });

  // #805: a NUL in a search or filter value reached Postgres and 500ed.
  describe("NUL characters", () => {
    it("refuses a NUL in the search with 400", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(`${recordsUrl(connectorEntityId)}?search=Bo%00b`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.REQUEST_INVALID_CHARACTERS);
    });

    it("refuses a NUL in a filter value with 400", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "name", operator: "contains", value: "Bo\u0000b" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_FILTER);
      expect(res.body.message).toContain("conditions.0.value");
    });
  });

  describe("filters combined with search", () => {
    it("should apply both search and advanced filters", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          search: "Bob",
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: false }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // search matches Bob, filter restricts to inactive → Bob
      expect(names(res)).toEqual(["Bob"]);
    });

    it("should return empty when search and filters are mutually exclusive", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          search: "Alice",
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "eq", value: false }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      // Alice is active, filter is inactive → no results
      expect(res.body.payload.total).toBe(0);
      expect(res.body.payload.records).toHaveLength(0);
    });
  });

  // ── No filters (backwards compatibility) ────────────────────────

  describe("backwards compatibility", () => {
    it("should return all records when filters param is absent", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ limit: 100 })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.total).toBe(5);
    });
  });

  describe("error handling", () => {
    it("should return 400 for invalid base64 filters", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ limit: 100, filters: "not-valid{{{" })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ENTITY_RECORD_INVALID_FILTER");
    });

    it("should return 400 for invalid filter schema", async () => {
      const { connectorEntityId } = await seedFilterData();
      const bad = Buffer.from(JSON.stringify({ bad: "data" })).toString(
        "base64"
      );
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ limit: 100, filters: bad })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ENTITY_RECORD_INVALID_FILTER");
    });

    it("should return 400 for unknown field in filter", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [
              { field: "nonexistent_col", operator: "eq", value: "x" },
            ],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ENTITY_RECORD_INVALID_FILTER");
    });

    it("should return 400 for invalid operator/type combo", async () => {
      const { connectorEntityId } = await seedFilterData();
      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({
          limit: 100,
          filters: encodeFilters({
            combinator: "and",
            conditions: [{ field: "is_active", operator: "gt", value: 1 }],
          }),
        })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ENTITY_RECORD_INVALID_FILTER");
    });

    it("should return 400 when filter depth exceeds limit", async () => {
      const { connectorEntityId } = await seedFilterData();

      // Build depth-5 nesting (exceeds MAX_FILTER_DEPTH=4)
      let inner: FilterExpression = {
        combinator: "and",
        conditions: [{ field: "name", operator: "eq", value: "x" }],
      };
      for (let i = 0; i < 4; i++) {
        inner = { combinator: "and", conditions: [inner] };
      }

      const res = await request(app)
        .get(recordsUrl(connectorEntityId))
        .query({ limit: 100, filters: encodeFilters(inner) })
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ENTITY_RECORD_INVALID_FILTER");
    });
  });
});

// ═══════════════════════════════════════════════════════════════════
// GET /:recordId — Single record fetch
// ═══════════════════════════════════════════════════════════════════

describe("Entity Record Router — GET /:recordId", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  const recordUrl = (connectorEntityId: string, recordId: string) =>
    `/api/connector-entities/${connectorEntityId}/records/${recordId}`;

  it("should return 200 with the record and columns", async () => {
    const { userId, organizationId, connectorEntityId } =
      await seedFullStack(db);

    const row = createEntityRecord(
      organizationId,
      connectorEntityId,
      {
        user_id: "1",
        name: "Alice",
        score: "90",
        is_active: "true",
        signup_date: "2023-01-15",
        last_login: "2023-01-15T10:00:00Z",
      },
      "src-1",
      userId
    );
    await insertEntityRecordsWithWide(
      db as ReturnType<typeof drizzle>,
      row.connectorEntityId,
      [row]
    );

    const res = await request(app)
      .get(recordUrl(connectorEntityId, row.id))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.record.id).toBe(row.id);
    expect(res.body.payload.record.sourceId).toBe("src-1");
    expect(res.body.payload.columns).toBeInstanceOf(Array);
    expect(res.body.payload.columns.length).toBeGreaterThan(0);
  });

  it("should return 404 when record does not exist", async () => {
    const { connectorEntityId } = await seedFullStack(db);

    const res = await request(app)
      .get(recordUrl(connectorEntityId, generateId()))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("ENTITY_RECORD_NOT_FOUND");
  });

  it("should return 404 (CONNECTOR_ENTITY_NOT_FOUND) for a cross-tenant entity id", async () => {
    const { userId, organizationId, connectorEntityId } =
      await seedFullStack(db);

    // A genuinely separate org/user — distinct auth0 sub so the unique
    // users.auth0_id index (#583) is satisfied (the two stacks are different
    // tenants, which is the whole point of this cross-entity isolation test).
    const stack2 = await seedFullStack(db, `auth0|other-${generateId()}`);

    const row = createEntityRecord(
      organizationId,
      connectorEntityId,
      {
        user_id: "2",
        name: "Bob",
        score: "75",
        is_active: "false",
        signup_date: "2023-06-20",
        last_login: "2023-06-20T14:30:00Z",
      },
      "src-2",
      userId
    );
    await insertEntityRecordsWithWide(
      db as ReturnType<typeof drizzle>,
      row.connectorEntityId,
      [row]
    );

    // Request the record under the *other tenant's* entity. #599: this is
    // rejected at entity resolution (the entity isn't in the caller's org) —
    // it never reaches the record lookup, closing the cross-tenant IDOR.
    const res = await request(app)
      .get(recordUrl(stack2.connectorEntityId, row.id))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("CONNECTOR_ENTITY_NOT_FOUND");
  });
});

// ── POST / — Create single record ───────────────────────────────────

describe("Entity Record Router — POST /", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  /** Seed a chain with configurable capability flags. */
  async function seedWithCapabilities(
    db: ReturnType<typeof drizzle>,
    opts: {
      definitionWrite: boolean;
      enabledCapabilityFlags?: { write?: boolean; read?: boolean } | null;
    }
  ) {
    const { userId, organizationId } = await seedUserAndOrg(db, AUTH0_ID);

    const def = createConnectorDefinition({
      capabilityFlags: { sync: true, read: true, write: opts.definitionWrite },
    });
    await db.insert(connectorDefinitions).values(def as never);

    const inst = createConnectorInstance(def.id, organizationId, {
      enabledCapabilityFlags: opts.enabledCapabilityFlags ?? null,
    });
    await db.insert(connectorInstances).values(inst as never);

    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);

    const colDef = createColumnDef(organizationId, "name", "string", "Name");
    await db.insert(columnDefinitions).values(colDef as never);

    const mapping = createFieldMapping(
      organizationId,
      entity.id,
      colDef.id,
      "name"
    );
    await db.insert(fieldMappings).values(mapping as never);

    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );

    return { userId, organizationId, connectorEntityId: entity.id };
  }

  const recordsUrl = (connectorEntityId: string) =>
    `/api/connector-entities/${connectorEntityId}/records`;

  // ── Success cases ──────────────────────────────────────────────────

  it("should create a record with normalizedData and return 201", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Alice" } });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.payload.record.normalizedData).toEqual({ name: "Alice" });
  });

  // #805: a NUL in a record value passed the contract and failed at the
  // jsonb write as a 500.
  it("refuses a NUL in a record value with 400 and writes nothing", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Al\u0000ice" } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REQUEST_INVALID_CHARACTERS);
    expect(res.body.details).toEqual({
      location: "body",
      path: "normalizedData.name",
    });
    const rows = await db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, connectorEntityId));
    expect(rows).toHaveLength(0);
  });

  it("should mirror normalizedData into data", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Bob" } });

    expect(res.status).toBe(201);
    expect(res.body.payload.record.data).toEqual(
      res.body.payload.record.normalizedData
    );
  });

  it("should auto-generate sourceId when omitted", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Charlie" } });

    expect(res.status).toBe(201);
    // UUID v4 format
    expect(res.body.payload.record.sourceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
  });

  it("should use provided sourceId when present", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Dana" }, sourceId: "custom-123" });

    expect(res.status).toBe(201);
    expect(res.body.payload.record.sourceId).toBe("custom-123");
  });

  it("should set checksum to 'manual'", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Eve" } });

    expect(res.status).toBe(201);
    expect(res.body.payload.record.checksum).toBe("manual");
  });

  it("should set origin to 'manual'", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Grace" } });

    expect(res.status).toBe(201);
    expect(res.body.payload.record.origin).toBe("manual");
  });

  it("should set syncedAt to approximately current timestamp", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const before = Date.now();
    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Frank" } });
    const after = Date.now();

    expect(res.status).toBe(201);
    expect(res.body.payload.record.syncedAt).toBeGreaterThanOrEqual(before);
    expect(res.body.payload.record.syncedAt).toBeLessThanOrEqual(after);
  });

  it("should make new record appear in subsequent GET / list", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Grace" } });

    const listRes = await request(app)
      .get(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(listRes.status).toBe(200);
    expect(listRes.body.payload.records).toHaveLength(1);
    expect(listRes.body.payload.records[0].normalizedData).toEqual({
      name: "Grace",
    });
  });

  // ── Error cases ────────────────────────────────────────────────────

  it("should return 400 for missing normalizedData (empty body)", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
    // #745: the message names the field; details carry the issues.
    expect(res.body.message).toMatch(
      /^Invalid entity record payload: normalizedData: /
    );
    expect(res.body.details.issues[0].path).toEqual(["normalizedData"]);
  });

  it("should return 400 for invalid body (normalizedData is not an object)", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: true },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: "not-an-object" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
    // #745: the message names the field; details carry the issues.
    expect(res.body.message).toMatch(
      /^Invalid entity record payload: normalizedData: /
    );
    expect(res.body.details.issues[0].path).toEqual(["normalizedData"]);
  });

  it("should return 404 for non-existent connectorEntityId", async () => {
    // Seed user/org so metadata middleware passes
    await seedUserAndOrg(db, AUTH0_ID);

    const res = await request(app)
      .post(recordsUrl(generateId()))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Nobody" } });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
  });

  it("should return 422 when write capability is disabled", async () => {
    const { connectorEntityId } = await seedWithCapabilities(db, {
      definitionWrite: true,
      enabledCapabilityFlags: { write: false },
    });

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Blocked" } });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
  });
});

// ── Phase 3: Write Capability Guarded Deletes ───────────────────────

describe("Entity Record Router — Write Capability Deletes", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  /** Seed a chain with configurable capability flags. */
  async function seedWithCapabilities(
    db: ReturnType<typeof drizzle>,
    opts: {
      definitionWrite: boolean;
      enabledCapabilityFlags?: { write?: boolean; read?: boolean } | null;
    }
  ) {
    const { userId, organizationId } = await seedUserAndOrg(db, AUTH0_ID);

    const def = createConnectorDefinition({
      capabilityFlags: { sync: true, read: true, write: opts.definitionWrite },
    });
    await db.insert(connectorDefinitions).values(def as never);

    const inst = createConnectorInstance(def.id, organizationId, {
      enabledCapabilityFlags: opts.enabledCapabilityFlags ?? null,
    });
    await db.insert(connectorInstances).values(inst as never);

    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);

    const colDef = createColumnDef(organizationId, "name", "string", "Name");
    await db.insert(columnDefinitions).values(colDef as never);

    const mapping = createFieldMapping(
      organizationId,
      entity.id,
      colDef.id,
      "name"
    );
    await db.insert(fieldMappings).values(mapping as never);

    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );

    return { userId, organizationId, connectorEntityId: entity.id };
  }

  const recordsUrl = (connectorEntityId: string) =>
    `/api/connector-entities/${connectorEntityId}/records`;

  const singleRecordUrl = (connectorEntityId: string, recordId: string) =>
    `/api/connector-entities/${connectorEntityId}/records/${recordId}`;

  // ── DELETE /:recordId — Single record delete ──────────────────────

  describe("DELETE /api/connector-entities/:id/records/:recordId", () => {
    it("should return 422 when instance has write disabled", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: false },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Alice" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .delete(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("should soft-delete record when write capability is resolved to true", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Charlie" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .delete(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.id).toBe(row.id);
    });

    it("should return 404 for non-existent record", async () => {
      const { connectorEntityId } = await seedWithCapabilities(db, {
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .delete(singleRecordUrl(connectorEntityId, generateId()))
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_NOT_FOUND);
    });

    it("should return 422 when enabledCapabilityFlags is null even if definition has write: true", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: null,
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Dave" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .delete(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("deleted record should no longer appear in GET records list", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Eve" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      await request(app)
        .delete(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token");

      // Verify not in list
      const listRes = await request(app)
        .get(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token");

      expect(listRes.status).toBe(200);
      expect(listRes.body.payload.records).toHaveLength(0);
      expect(listRes.body.payload.total).toBe(0);
    });
  });

  // ── PATCH /:recordId — Update single record ───────────────────────

  describe("PATCH /api/connector-entities/:id/records/:recordId", () => {
    it("should return 422 CONNECTOR_INSTANCE_WRITE_DISABLED when write is disabled", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: false },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Alice" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .patch(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token")
        .send({ data: { name: "Updated" } });

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("should update record when write is enabled", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Alice" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .patch(singleRecordUrl(connectorEntityId, row.id))
        .set("Authorization", "Bearer test-token")
        .send({
          data: { name: "Updated" },
          normalizedData: { name: "Updated" },
        });

      expect(res.status).toBe(200);
      expect(res.body.payload.record.id).toBe(row.id);
      expect(res.body.payload.record.data).toEqual({ name: "Updated" });
      expect(res.body.payload.record.normalizedData).toEqual({
        name: "Updated",
      });
    });

    it("should return 404 for non-existent record", async () => {
      const { connectorEntityId } = await seedWithCapabilities(db, {
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .patch(singleRecordUrl(connectorEntityId, generateId()))
        .set("Authorization", "Bearer test-token")
        .send({ data: { name: "Updated" } });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_NOT_FOUND);
    });

    it("#745: a malformed body names the field", async () => {
      const { connectorEntityId } = await seedWithCapabilities(db, {
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .patch(singleRecordUrl(connectorEntityId, generateId()))
        .set("Authorization", "Bearer test-token")
        .send({ data: "not-an-object" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid entity record payload: data: /
      );
      expect(res.body.details.issues[0].path).toEqual(["data"]);
    });

    it("#745: a body with neither data nor normalizedData stays a semantic 400", async () => {
      const { connectorEntityId } = await seedWithCapabilities(db, {
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .patch(singleRecordUrl(connectorEntityId, generateId()))
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        "At least one of data or normalizedData must be provided"
      );
      expect(res.body.details).toBeUndefined();
    });
  });

  describe("POST /api/connector-entities/:id/records/import (#745)", () => {
    it("#745: a malformed body names the field", async () => {
      const { connectorEntityId } = await seedWithCapabilities(db, {
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .post(`${recordsUrl(connectorEntityId)}/import`)
        .set("Authorization", "Bearer test-token")
        .send({ records: [] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid entity record import payload: records: /
      );
      expect(res.body.details.issues[0].path).toEqual(["records"]);
    });
  });

  // ── DELETE / — Bulk clear with write guard ────────────────────────

  describe("DELETE /api/connector-entities/:id/records (bulk)", () => {
    it("should return 422 when write is disabled", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: false },
        });

      const row = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Frank" },
        "src-1",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row.connectorEntityId,
        [row]
      );

      const res = await request(app)
        .delete(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("should succeed when write capability is enabled", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      const row1 = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Gina" },
        "src-1",
        userId
      );
      const row2 = createEntityRecord(
        organizationId,
        connectorEntityId,
        { name: "Hank" },
        "src-2",
        userId
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        row1.connectorEntityId,
        [row1, row2]
      );

      const res = await request(app)
        .delete(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token");

      // #453: the clear is now an enqueue — 202 + the job, nothing deleted
      // synchronously.
      expect(res.status).toBe(202);
      expect(res.body.payload.job.type).toBe("entity_record_clear");
    });

    // #451: the join-based cascade must clear BOTH entity_records and the
    // er__<id> wide rows — the old id-list path materialised every id to do
    // this; the count alone did not prove the wide table was cleared.
    // #453: the route now enqueues; this walks route → processor end-to-end.
    it("clears both entity_records and the wide table, and is an idempotent no-op on re-delete", async () => {
      const { userId, organizationId, connectorEntityId } =
        await seedWithCapabilities(db, {
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      const rows = ["Ivy", "Jon", "Kay"].map((name, i) =>
        createEntityRecord(
          organizationId,
          connectorEntityId,
          { name },
          `src-${i}`,
          userId
        )
      );
      await insertEntityRecordsWithWide(
        db as ReturnType<typeof drizzle>,
        connectorEntityId,
        rows
      );

      const liveRecordCount = async () => {
        const r = (await (db as unknown as DbClient).execute(
          sql`SELECT count(*)::int AS n FROM "entity_records"
              WHERE "connector_entity_id" = ${connectorEntityId} AND "deleted" IS NULL`
        )) as unknown as Array<{ n: number }>;
        return Number(r[0].n);
      };
      const liveWideCount = async () => {
        const r = (await (db as unknown as DbClient).execute(
          sql`SELECT count(*)::int AS n
              FROM ${sql.raw(`"er__${connectorEntityId}"`)}`
        )) as unknown as Array<{ n: number }>;
        return Number(r[0].n);
      };

      expect(await liveRecordCount()).toBe(3);
      expect(await liveWideCount()).toBe(3);

      const runClearViaRoute = async () => {
        const res = await request(app)
          .delete(recordsUrl(connectorEntityId))
          .set("Authorization", "Bearer test-token");
        expect(res.status).toBe(202);
        const job = res.body.payload.job as {
          id: string;
          metadata: Record<string, unknown>;
        };
        const result = await entityRecordClearProcessor({
          data: { jobId: job.id, type: "entity_record_clear", ...job.metadata },
          updateProgress: () => undefined,
        } as never);
        // The pending job row still locks the instance (that is the point) —
        // release it so a re-delete exercises idempotency, not the 409.
        await (db as ReturnType<typeof drizzle>)
          .update(schema.jobs)
          .set({ status: "completed" })
          .where(eq(schema.jobs.id, job.id));
        return result as { deleted: number };
      };

      const first = await runClearViaRoute();
      expect(first.deleted).toBe(3);

      // Both tables tombstoned — no live rows left in either.
      expect(await liveRecordCount()).toBe(0);
      expect(await liveWideCount()).toBe(0);

      // Second route→processor pass finds nothing live → 0, no error.
      const second = await runClearViaRoute();
      expect(second.deleted).toBe(0);
      expect(await liveWideCount()).toBe(0);
    });
  });
});

describe("Entity Record Router — Clear-all enqueue (#453)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema }) as unknown as DbClient;
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  const recordsUrl = (connectorEntityId: string) =>
    `/api/connector-entities/${connectorEntityId}/records`;

  /** Directly seed a non-terminal job row so tests don't race the queue. */
  async function seedActiveJob(
    organizationId: string,
    type: string,
    metadata: Record<string, unknown>
  ) {
    const id = generateId();
    await (db as ReturnType<typeof drizzle>).insert(schema.jobs).values({
      id,
      organizationId,
      type,
      status: "active",
      progress: 10,
      metadata,
      result: null,
      error: null,
      startedAt: now,
      completedAt: null,
      bullJobId: null,
      attempts: 1,
      maxAttempts: 3,
      lostExecutions: 0,
      // #769: the scopes the lock check reads, as job creation writes them.
      lockScopes: jobLockScopes(type as JobType, metadata).map(lockScopeKey),
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    return id;
  }

  async function seedWithRecords(count: number) {
    const seeded = await seedFullStack(db as ReturnType<typeof drizzle>);
    const rows = Array.from({ length: count }, (_, i) =>
      createEntityRecord(
        seeded.organizationId,
        seeded.connectorEntityId,
        { user_id: i, name: `r${i}` },
        `src-${i}`,
        seeded.userId
      )
    );
    await insertEntityRecordsWithWide(
      db as ReturnType<typeof drizzle>,
      seeded.connectorEntityId,
      rows
    );
    return seeded;
  }

  it("returns 202 with the job and persists a pending entity_record_clear row", async () => {
    const { organizationId, connectorEntityId, userId } =
      await seedWithRecords(3);

    const res = await request(app)
      .delete(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(202);
    expect(res.body.success).toBe(true);
    expect(res.body.payload.job.type).toBe("entity_record_clear");

    const [jobRow] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, res.body.payload.job.id));
    expect(jobRow).toBeDefined();
    expect(jobRow!.status).toBe("pending");
    expect(jobRow!.metadata).toEqual({
      connectorEntityId,
      connectorInstanceId: expect.any(String),
      organizationId,
      userId,
    });
    // Enqueue-only: nothing is deleted synchronously anymore.
    const [live] = await (db as ReturnType<typeof drizzle>)
      .select({ n: sql<number>`count(*)::int` })
      .from(entityRecords)
      .where(
        sql`${entityRecords.connectorEntityId} = ${connectorEntityId} AND ${entityRecords.deleted} IS NULL`
      );
    expect(live!.n).toBe(3);
  });

  it("refuses with 409 ENTITY_LOCKED_BY_JOB under a non-terminal connector_sync, creating no job", async () => {
    const seeded = await seedWithRecords(1);
    const [inst] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorEntities)
      .where(eq(connectorEntities.id, seeded.connectorEntityId));
    await seedActiveJob(seeded.organizationId, "connector_sync", {
      connectorInstanceId: inst!.connectorInstanceId,
      organizationId: seeded.organizationId,
    });

    const res = await request(app)
      .delete(recordsUrl(seeded.connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);

    const clears = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.type, "entity_record_clear"));
    expect(clears).toHaveLength(0);
  });

  it("a non-terminal clear locks the whole instance: second clear AND the sync route's lock guard both refuse", async () => {
    const seeded = await seedWithRecords(1);
    const [inst] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorEntities)
      .where(eq(connectorEntities.id, seeded.connectorEntityId));
    const clearJobId = await seedActiveJob(
      seeded.organizationId,
      "entity_record_clear",
      {
        connectorEntityId: seeded.connectorEntityId,
        connectorInstanceId: inst!.connectorInstanceId,
        organizationId: seeded.organizationId,
        userId: seeded.userId,
      }
    );

    // Self-lock: a second clear through the real route.
    const res = await request(app)
      .delete(recordsUrl(seeded.connectorEntityId))
      .set("Authorization", "Bearer test-token");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
    expect(
      (res.body.details?.runningJobs as Array<{ id: string }>).map((j) => j.id)
    ).toContain(clearJobId);

    // Resync exclusion (#453 review decision): the clear holds the whole
    // connector, so a sync (an instance-scoped job) is refused (#769).
    await expect(
      JobLockService.enqueueExclusive(seeded.userId, {
        organizationId: seeded.organizationId,
        type: "connector_sync",
        metadata: {
          connectorInstanceId: inst!.connectorInstanceId,
          organizationId: seeded.organizationId,
        },
      })
    ).rejects.toMatchObject({ code: ApiCode.ENTITY_LOCKED_BY_JOB });
  });

  it("returns 422 when the instance write capability is off, creating no job", async () => {
    const seeded = await seedWithRecords(1);
    const [inst] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorEntities)
      .where(eq(connectorEntities.id, seeded.connectorEntityId));
    await (db as ReturnType<typeof drizzle>)
      .update(connectorInstances)
      .set({ enabledCapabilityFlags: { read: true, write: false } })
      .where(eq(connectorInstances.id, inst!.connectorInstanceId));

    const res = await request(app)
      .delete(recordsUrl(seeded.connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);

    const clears = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.type, "entity_record_clear"));
    expect(clears).toHaveLength(0);
  });

  it("processor end-to-end: tombstones both tables, parents untouched, reports the count", async () => {
    const seeded = await seedWithRecords(4);
    const [inst] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorEntities)
      .where(eq(connectorEntities.id, seeded.connectorEntityId));

    const bullJob = {
      data: {
        jobId: generateId(),
        type: "entity_record_clear",
        connectorEntityId: seeded.connectorEntityId,
        connectorInstanceId: inst!.connectorInstanceId,
        organizationId: seeded.organizationId,
        userId: seeded.userId,
      },
      updateProgress: () => undefined,
    };

    const result = await entityRecordClearProcessor(bullJob as never);
    expect(result).toEqual({ deleted: 4 });

    const [liveRecords] = await (db as ReturnType<typeof drizzle>)
      .select({ n: sql<number>`count(*)::int` })
      .from(entityRecords)
      .where(
        sql`${entityRecords.connectorEntityId} = ${seeded.connectorEntityId} AND ${entityRecords.deleted} IS NULL`
      );
    expect(liveRecords!.n).toBe(0);

    const [liveWide] = await (db as ReturnType<typeof drizzle>).execute(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(`er__${seeded.connectorEntityId}`)}`
    );
    expect((liveWide as { n: number }).n).toBe(0);

    // Parents untouched: entity, instance, field mappings all live.
    const [entityRow] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorEntities)
      .where(eq(connectorEntities.id, seeded.connectorEntityId));
    expect(entityRow!.deleted).toBeNull();
    const [instRow] = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.id, inst!.connectorInstanceId));
    expect(instRow!.deleted).toBeNull();
    const liveMappings = await (db as ReturnType<typeof drizzle>)
      .select()
      .from(fieldMappings)
      .where(
        sql`${fieldMappings.connectorEntityId} = ${seeded.connectorEntityId} AND ${fieldMappings.deleted} IS NULL`
      );
    expect(liveMappings.length).toBeGreaterThan(0);

    // Idempotent second pass — nothing left to delete.
    const second = await entityRecordClearProcessor(bullJob as never);
    expect(second).toEqual({ deleted: 0 });
  });
});

// #757: a manual write whose geometry the wide-table audit refuses must not
// commit an entity_records row with no er__ mirror (invisible to every read).
describe("Entity Record Router — geometry writes (#757)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  const POINT = { type: "Point", coordinates: [-122.4, 37.8] };

  async function seedGeometryEntity() {
    const { userId, organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = createConnectorDefinition({
      capabilityFlags: { sync: true, read: true, write: true },
    });
    await db.insert(connectorDefinitions).values(def as never);
    const inst = createConnectorInstance(def.id, organizationId, {
      enabledCapabilityFlags: { write: true },
    });
    await db.insert(connectorInstances).values(inst as never);
    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);
    for (const [key, type] of [
      ["name", "string"],
      ["geom", "geometry"],
    ] as const) {
      const colDef = createColumnDef(organizationId, key, type);
      await db.insert(columnDefinitions).values(colDef as never);
      await db
        .insert(fieldMappings)
        .values(
          createFieldMapping(organizationId, entity.id, colDef.id, key) as never
        );
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );
    return { userId, organizationId, connectorEntityId: entity.id };
  }

  const recordsUrl = (id: string) => `/api/connector-entities/${id}/records`;

  async function countRecords(connectorEntityId: string): Promise<number> {
    const rows = await db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, connectorEntityId));
    return rows.length;
  }

  it("create with an empty-string geometry → 400 naming the field, nothing written", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Empty", geom: "" } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
    expect(res.body.message).toMatch(/geom/);
    expect(await countRecords(connectorEntityId)).toBe(0);
  });

  it("create with a non-GeoJSON object → 400, nothing written", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Bad", geom: { foo: 1 } } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
    expect(await countRecords(connectorEntityId)).toBe(0);
  });

  it("create with a null geometry → 201 and visible in the list", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "NoGeom", geom: null } });
    expect(res.status).toBe(201);

    const list = await request(app)
      .get(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token");
    expect(list.status).toBe(200);
    expect(list.body.payload.records.map((r: { id: string }) => r.id)).toEqual([
      res.body.payload.record.id,
    ]);
  });

  it("create with a GeoJSON point → 201 and readable", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Pt", geom: POINT } });
    expect(res.status).toBe(201);

    const got = await request(app)
      .get(`${recordsUrl(connectorEntityId)}/${res.body.payload.record.id}`)
      .set("Authorization", "Bearer test-token");
    expect(got.status).toBe(200);
    expect(got.body.payload.record.normalizedData.geom).toMatchObject({
      type: "Point",
    });
  });

  it("import of clean rows → 201 and visible (the route used to 500 on every import)", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(`${recordsUrl(connectorEntityId)}/import`)
      .set("Authorization", "Bearer test-token")
      .send({
        records: [
          {
            sourceId: "good-1",
            checksum: "c1",
            data: { name: "Good" },
            normalizedData: { name: "Good", geom: POINT },
          },
          {
            sourceId: "good-2",
            checksum: "c2",
            data: { name: "NoGeom" },
            normalizedData: { name: "NoGeom", geom: null },
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.payload).toEqual({ created: 2, updated: 0, unchanged: 0 });
    const list = await request(app)
      .get(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token");
    expect(list.body.payload.records).toHaveLength(2);
  });

  // #1470: another writer can add a record under the same source id between
  // the import reading the entity and writing to it. The import then updates
  // that record, and its table row carries that record's id.
  it("import of a source id another writer added meanwhile → 201, the table row is that record's", async () => {
    const { userId, organizationId, connectorEntityId } =
      await seedGeometryEntity();
    const { DbService } = await import("../../../services/db.service.js");
    const repo = DbService.repository.entityRecords;
    const original = repo.findBySourceIds.bind(repo);
    const otherId = generateId();
    const spy = jest
      .spyOn(repo, "findBySourceIds")
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        const found = await original(...args);
        await db.insert(entityRecords).values({
          id: otherId,
          organizationId,
          connectorEntityId,
          data: { name: "Other" },
          sourceId: "dup-1",
          checksum: "other",
          syncedAt: Date.now(),
          origin: "manual",
          validationErrors: null,
          isValid: true,
          created: Date.now(),
          createdBy: userId,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
        return found;
      });
    let res;
    try {
      res = await request(app)
        .post(`${recordsUrl(connectorEntityId)}/import`)
        .set("Authorization", "Bearer test-token")
        .send({
          records: [
            {
              sourceId: "dup-1",
              checksum: "c1",
              data: { name: "Imported" },
              normalizedData: { name: "Imported", geom: POINT },
            },
          ],
        });
    } finally {
      spy.mockRestore();
    }

    expect(res.status).toBe(201);
    const live = await db
      .select({ id: entityRecords.id })
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, connectorEntityId));
    expect(live.map((r) => r.id)).toEqual([otherId]);
    const wide = (await db.execute(
      sql.raw(`SELECT "entity_record_id" AS id FROM "er__${connectorEntityId}"`)
    )) as unknown as Array<{ id: string }>;
    expect(wide.map((r) => r.id)).toEqual([otherId]);
  });

  it("import with one bad geometry → 400 naming its sourceId, neither row written", async () => {
    const { connectorEntityId } = await seedGeometryEntity();

    const res = await request(app)
      .post(`${recordsUrl(connectorEntityId)}/import`)
      .set("Authorization", "Bearer test-token")
      .send({
        records: [
          {
            sourceId: "good-1",
            checksum: "c1",
            data: { name: "Good" },
            normalizedData: { name: "Good", geom: POINT },
          },
          {
            sourceId: "bad-1",
            checksum: "c2",
            data: { name: "Bad" },
            normalizedData: { name: "Bad", geom: "nope" },
          },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
    expect(res.body.message).toMatch(/bad-1/);
    expect(res.body.details.rejectedCount).toBe(1);
    expect(res.body.details.rejected).toEqual([
      expect.objectContaining({ sourceId: "bad-1", fields: ["geom"] }),
    ]);
    expect(await countRecords(connectorEntityId)).toBe(0);
  });

  it("PATCH with an empty-string geometry → 400 (not 500), row unchanged", async () => {
    const { connectorEntityId } = await seedGeometryEntity();
    const created = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Pt", geom: POINT } });
    expect(created.status).toBe(201);
    const id = created.body.payload.record.id;

    const res = await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Renamed", geom: "" } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
    expect(res.body.message).toMatch(/geom/);

    const got = await request(app)
      .get(`${recordsUrl(connectorEntityId)}/${id}`)
      .set("Authorization", "Bearer test-token");
    expect(got.body.payload.record.normalizedData.name).toBe("Pt");
    expect(got.body.payload.record.normalizedData.geom).toMatchObject({
      type: "Point",
    });
  });

  // #1514: the column holds no height, and the write failed with a 500.
  it("a shape with a height is created and edited, and listed flat", async () => {
    const { connectorEntityId } = await seedGeometryEntity();
    const listed = async () => {
      const list = await request(app)
        .get(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token");
      return list.body.payload.records.map(
        (r: { normalizedData: { geom: unknown } }) => r.normalizedData.geom
      );
    };

    const created = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({
        normalizedData: {
          name: "High",
          geom: { type: "Point", coordinates: [-111.9, 40.7, 1300] },
        },
      });
    expect(created.status).toBe(201);
    expect(await listed()).toEqual([
      { type: "Point", coordinates: [-111.9, 40.7] },
    ]);

    const edited = await request(app)
      .patch(
        `${recordsUrl(connectorEntityId)}/${created.body.payload.record.id}`
      )
      .set("Authorization", "Bearer test-token")
      .send({
        normalizedData: {
          geom: {
            type: "LineString",
            coordinates: [
              [0, 0, 5],
              [1, 1, null],
            ],
          },
        },
      });
    expect(edited.status).toBe(200);
    expect(await listed()).toEqual([
      {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
    ]);
  });

  // #1482: PostGIS reads a null coordinate as 0, so each was saved there.
  describe("a null coordinate", () => {
    const NULL_POINT = { type: "Point", coordinates: [null, 0] };
    const NULL_LINE = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, null],
      ],
    };

    it("create → 400 naming the field, nothing written", async () => {
      const { connectorEntityId } = await seedGeometryEntity();

      const res = await request(app)
        .post(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { name: "Null", geom: NULL_POINT } });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
      expect(res.body.message).toMatch(/geom/);
      expect(await countRecords(connectorEntityId)).toBe(0);
    });

    it("PATCH → 400, the old shape kept", async () => {
      const { connectorEntityId } = await seedGeometryEntity();
      const created = await request(app)
        .post(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { name: "Pt", geom: POINT } });
      const id = created.body.payload.record.id;

      const res = await request(app)
        .patch(`${recordsUrl(connectorEntityId)}/${id}`)
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { geom: NULL_LINE } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);

      const got = await request(app)
        .get(`${recordsUrl(connectorEntityId)}/${id}`)
        .set("Authorization", "Bearer test-token");
      expect(got.body.payload.record.normalizedData.geom).toMatchObject(POINT);
    });

    it("saved before it was refused, doesn't stop an edit to another field", async () => {
      const { connectorEntityId } = await seedGeometryEntity();
      const created = await request(app)
        .post(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { name: "Old", geom: POINT } });
      const id = created.body.payload.record.id;
      await db
        .update(entityRecords)
        .set({ data: { name: "Old", geom: NULL_POINT } } as never)
        .where(eq(entityRecords.id, id));

      const res = await request(app)
        .patch(`${recordsUrl(connectorEntityId)}/${id}`)
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { name: "New" } });
      expect(res.status).toBe(200);
      expect(res.body.payload.record.normalizedData).toMatchObject({
        name: "New",
        geom: POINT,
      });

      // Sent again, it is refused, under either of the keys a patch can use.
      for (const body of [
        { normalizedData: { geom: NULL_POINT } },
        { data: { geom: NULL_POINT } },
      ]) {
        const again = await request(app)
          .patch(`${recordsUrl(connectorEntityId)}/${id}`)
          .set("Authorization", "Bearer test-token")
          .send(body);
        expect(again.status).toBe(400);
      }
    });

    it("an edit reaches every geometry field that reads the edited source field", async () => {
      const { connectorEntityId, organizationId } = await seedGeometryEntity();
      const second = createColumnDef(organizationId, "geom_b", "geometry");
      await db.insert(columnDefinitions).values(second as never);
      await db.insert(fieldMappings).values({
        ...createFieldMapping(
          organizationId,
          connectorEntityId,
          second.id,
          "geom_b"
        ),
        sourceField: "shape",
      } as never);
      await db
        .update(fieldMappings)
        .set({ sourceField: "shape" })
        .where(
          and(
            eq(fieldMappings.connectorEntityId, connectorEntityId),
            eq(fieldMappings.normalizedKey, "geom")
          )
        );
      wideTableStatementCache.clear();
      await wideTableReconcilerService.reconcileEntity(
        connectorEntityId,
        db as unknown as DbClient
      );
      const created = await request(app)
        .post(recordsUrl(connectorEntityId))
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { name: "Two", geom: POINT, geom_b: POINT } });
      const id = created.body.payload.record.id;
      // As a sync stores it: one raw value, read by both fields.
      await db
        .update(entityRecords)
        .set({ data: { name: "Two", shape: POINT } } as never)
        .where(eq(entityRecords.id, id));

      const MOVED = { type: "Point", coordinates: [5, 6] };
      const res = await request(app)
        .patch(`${recordsUrl(connectorEntityId)}/${id}`)
        .set("Authorization", "Bearer test-token")
        .send({ normalizedData: { geom: MOVED } });
      expect(res.status).toBe(200);
      expect(res.body.payload.record.normalizedData).toMatchObject({
        geom: MOVED,
        geom_b: MOVED,
      });
    });

    it("import → 400 naming its sourceId, neither row written", async () => {
      const { connectorEntityId } = await seedGeometryEntity();
      const row = (sourceId: string, geom: unknown) => ({
        sourceId,
        checksum: sourceId,
        data: { name: sourceId },
        normalizedData: { name: sourceId, geom },
      });

      const res = await request(app)
        .post(`${recordsUrl(connectorEntityId)}/import`)
        .set("Authorization", "Bearer test-token")
        .send({ records: [row("good-1", POINT), row("bad-1", NULL_LINE)] });

      expect(res.status).toBe(400);
      expect(res.body.details.rejected).toEqual([
        expect.objectContaining({ sourceId: "bad-1", fields: ["geom"] }),
      ]);
      expect(await countRecords(connectorEntityId)).toBe(0);
    });
  });

  it("PATCH with a GeoJSON point and with null both succeed", async () => {
    const { connectorEntityId } = await seedGeometryEntity();
    const created = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "A", geom: null } });
    const id = created.body.payload.record.id;

    const set = await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { geom: POINT } });
    expect(set.status).toBe(200);
    expect(set.body.payload.record.normalizedData.geom).toMatchObject({
      type: "Point",
    });

    const cleared = await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { geom: null } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.payload.record.normalizedData.geom ?? null).toBeNull();
  });
});

describe("Entity Record Router — validity on manual writes (#760)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  // `name` is required; `note` and `geom` are optional.
  async function seedRequiredEntity() {
    const { organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = createConnectorDefinition({
      capabilityFlags: { sync: true, read: true, write: true },
    });
    await db.insert(connectorDefinitions).values(def as never);
    const inst = createConnectorInstance(def.id, organizationId, {
      enabledCapabilityFlags: { write: true },
    });
    await db.insert(connectorInstances).values(inst as never);
    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);
    for (const [key, type] of [
      ["name", "string"],
      ["note", "string"],
      ["geom", "geometry"],
    ] as const) {
      const colDef = createColumnDef(organizationId, key, type);
      await db.insert(columnDefinitions).values(colDef as never);
      await db.insert(fieldMappings).values({
        ...createFieldMapping(organizationId, entity.id, colDef.id, key),
        required: key === "name",
      } as never);
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );
    return { connectorEntityId: entity.id };
  }

  const recordsUrl = (id: string) => `/api/connector-entities/${id}/records`;

  async function stored(recordId: string) {
    const [row] = await db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.id, recordId));
    return row;
  }

  async function wideIsValid(connectorEntityId: string, recordId: string) {
    const rows = await db.execute(
      sql`SELECT is_valid FROM ${sql.raw(`"er__${connectorEntityId}"`)} WHERE entity_record_id = ${recordId}`
    );
    return (rows as unknown as Array<{ is_valid: boolean }>)[0]?.is_valid;
  }

  async function create(
    connectorEntityId: string,
    normalizedData: Record<string, unknown>
  ) {
    const res = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData });
    expect(res.status).toBe(201);
    return res.body.payload.record as {
      id: string;
      isValid: boolean;
      validationErrors: Array<{ field: string }> | null;
    };
  }

  it("create with a required field blank → invalid, naming the field", async () => {
    const { connectorEntityId } = await seedRequiredEntity();

    const record = await create(connectorEntityId, { name: "", note: "x" });

    expect(record.isValid).toBe(false);
    expect(record.validationErrors).toEqual([
      expect.objectContaining({ field: "name" }),
    ]);
    const row = await stored(record.id);
    expect(row.isValid).toBe(false);
    expect(await wideIsValid(connectorEntityId, record.id)).toBe(false);
  });

  it("create with every required field set → valid", async () => {
    const { connectorEntityId } = await seedRequiredEntity();

    const record = await create(connectorEntityId, { name: "Ada" });

    expect(record.isValid).toBe(true);
    expect(record.validationErrors).toBeNull();
    expect(await wideIsValid(connectorEntityId, record.id)).toBe(true);
  });

  it("create stores the normalized values, as a revalidation would", async () => {
    const { connectorEntityId } = await seedRequiredEntity();

    const record = await create(connectorEntityId, { name: "", note: "x" });

    const got = await request(app)
      .get(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token");
    // A required field that fails is stored null, with the error recorded;
    // the value as sent stays in `data`.
    expect(got.body.payload.record.normalizedData).toMatchObject({
      name: null,
      note: "x",
    });
    expect((await stored(record.id)).data).toEqual({ name: "", note: "x" });
  });

  it("import stores each row with its own validity", async () => {
    const { connectorEntityId } = await seedRequiredEntity();

    const res = await request(app)
      .post(`${recordsUrl(connectorEntityId)}/import`)
      .set("Authorization", "Bearer test-token")
      .send({
        records: [
          {
            sourceId: "ok",
            checksum: "c1",
            data: { name: "Ada" },
            normalizedData: { name: "Ada" },
          },
          {
            sourceId: "blank",
            checksum: "c2",
            data: { name: "" },
            normalizedData: { name: "" },
          },
        ],
      });
    expect(res.status).toBe(201);

    const rows = await db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, connectorEntityId));
    const bySource = Object.fromEntries(rows.map((r) => [r.sourceId, r]));
    expect(bySource.ok.isValid).toBe(true);
    expect(bySource.ok.validationErrors).toBeNull();
    expect(bySource.blank.isValid).toBe(false);
    expect(bySource.blank.validationErrors).toEqual([
      expect.objectContaining({ field: "name" }),
    ]);
    expect(await wideIsValid(connectorEntityId, bySource.blank.id)).toBe(false);
  });

  it("PATCH recomputes validity both ways", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, { name: "Ada" });
    const url = `${recordsUrl(connectorEntityId)}/${record.id}`;

    const blanked = await request(app)
      .patch(url)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "" } });
    expect(blanked.status).toBe(200);
    expect(blanked.body.payload.record.isValid).toBe(false);
    expect((await stored(record.id)).validationErrors).toEqual([
      expect.objectContaining({ field: "name" }),
    ]);
    expect(await wideIsValid(connectorEntityId, record.id)).toBe(false);

    const filled = await request(app)
      .patch(url)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Grace" } });
    expect(filled.status).toBe(200);
    expect(filled.body.payload.record.isValid).toBe(true);
    expect((await stored(record.id)).validationErrors).toBeNull();
    expect(await wideIsValid(connectorEntityId, record.id)).toBe(true);
  });

  it("PATCH validates the whole record, not just the patched keys", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, { name: "" });

    // Patching only `note` leaves the blank required `name` in place.
    const res = await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { note: "hi" } });
    expect(res.status).toBe(200);
    expect(res.body.payload.record.isValid).toBe(false);
  });

  it("PATCH keeps the stored data in step with the edit", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, {
      name: "Before",
      note: "n",
    });

    await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "After" } })
      .expect(200);

    expect((await stored(record.id)).data).toEqual({
      name: "After",
      note: "n",
    });
  });

  it("a concurrent edit waits for the row lock, so neither edit is lost", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, { name: "a", note: "b" });
    const { DbService } = await import("../../../services/db.service.js");
    const { RecordWriteService } =
      await import("../../../services/record-write.service.js");
    const patch = (tx: unknown, normalizedData: Record<string, unknown>) =>
      RecordWriteService.patchRecord(tx as never, {
        connectorEntityId,
        recordId: record.id,
        patch: { normalizedData },
        userId: "u",
      });

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let bDone = false;
    let b!: Promise<unknown>;
    const a = DbService.transaction(async (tx) => {
      await patch(tx, { name: "X" });
      // A holds its row lock while B starts its own edit.
      b = DbService.transaction((tx2) => patch(tx2, { note: "Y" })).then(
        () => (bDone = true)
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(bDone).toBe(false);
      release();
    });
    await held;
    await a;
    await b;

    expect((await stored(record.id)).data).toEqual({ name: "X", note: "Y" });
  });

  it("an edit survives Re-validate All (it used to revert to the old value)", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, { name: "Before" });

    await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "After" } })
      .expect(200);

    await revalidationProcessor({
      data: { jobId: generateId(), type: "revalidation", connectorEntityId },
      updateProgress: async () => undefined,
    } as never);

    const got = await request(app)
      .get(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token");
    expect(got.body.payload.record.normalizedData.name).toBe("After");
  });

  it("a refused PATCH leaves data and validity as they were", async () => {
    const { connectorEntityId } = await seedRequiredEntity();
    const record = await create(connectorEntityId, { name: "Ada" });

    // #757's geometry refusal throws inside the write's transaction.
    const res = await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${record.id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "", geom: "nope" } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);

    const row = await stored(record.id);
    expect(row.data).toEqual({ name: "Ada" });
    expect(row.isValid).toBe(true);
    expect(row.validationErrors).toBeNull();
  });
});

// #761: the per-record wide-table write bound jsonb and text[] values raw, so
// a PATCH (which writes every mapped column since #760) or a revalidation on
// an entity with an array, json or reference-array column failed.
describe("Entity Record Router — array and json columns (#761)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  async function seedTypedEntity() {
    const { organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = createConnectorDefinition({
      capabilityFlags: { sync: true, read: true, write: true },
    });
    await db.insert(connectorDefinitions).values(def as never);
    const inst = createConnectorInstance(def.id, organizationId, {
      enabledCapabilityFlags: { write: true },
    });
    await db.insert(connectorInstances).values(inst as never);
    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);
    for (const [key, type] of [
      ["name", "string"],
      ["tags", "array"],
      ["refs", "reference-array"],
      ["meta", "json"],
    ] as const) {
      const colDef = createColumnDef(organizationId, key, type);
      await db.insert(columnDefinitions).values(colDef as never);
      await db
        .insert(fieldMappings)
        .values(
          createFieldMapping(organizationId, entity.id, colDef.id, key) as never
        );
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );
    return { connectorEntityId: entity.id };
  }

  const recordsUrl = (id: string) => `/api/connector-entities/${id}/records`;
  const VALUES = {
    name: "Ada",
    tags: ["a", "b"],
    refs: ["r1", "r2"],
    meta: { k: 1 },
  };

  async function read(connectorEntityId: string, recordId: string) {
    const got = await request(app)
      .get(`${recordsUrl(connectorEntityId)}/${recordId}`)
      .set("Authorization", "Bearer test-token")
      .expect(200);
    return got.body.payload.record.normalizedData as Record<string, unknown>;
  }

  it("a PATCH writes, and a revalidation keeps, every column", async () => {
    const { connectorEntityId } = await seedTypedEntity();
    const created = await request(app)
      .post(recordsUrl(connectorEntityId))
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: VALUES })
      .expect(201);
    const id = created.body.payload.record.id as string;

    await request(app)
      .patch(`${recordsUrl(connectorEntityId)}/${id}`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Grace", tags: ["c"] } })
      .expect(200);
    expect(await read(connectorEntityId, id)).toMatchObject({
      ...VALUES,
      name: "Grace",
      tags: ["c"],
    });

    await revalidationProcessor({
      data: { jobId: generateId(), type: "revalidation", connectorEntityId },
      updateProgress: async () => undefined,
    } as never);
    expect(await read(connectorEntityId, id)).toMatchObject({
      ...VALUES,
      name: "Grace",
      tags: ["c"],
    });
  });
});

// #821: search ILIKEd one concat over every text-shaped column, which no
// index serves, and didn't escape the term, so `%` matched every row. It now
// matches each text column (string/enum/reference) on its own, with no cast,
// so the per-column trigram indexes serve it, and `\ % _` match literally.
describe("Entity Record Router — search (#821)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  const recordsUrl = (id: string) => `/api/connector-entities/${id}/records`;

  async function seedEntity(
    columns: ReadonlyArray<readonly [string, string]>,
    records: Array<Record<string, unknown>>
  ) {
    const { userId, organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = createConnectorDefinition();
    await db.insert(connectorDefinitions).values(def as never);
    const inst = createConnectorInstance(def.id, organizationId);
    await db.insert(connectorInstances).values(inst as never);
    const entity = createConnEntity(organizationId, inst.id);
    await db.insert(connectorEntities).values(entity as never);
    for (const [key, type] of columns) {
      const colDef = createColumnDef(organizationId, key, type);
      await db.insert(columnDefinitions).values(colDef as never);
      await db
        .insert(fieldMappings)
        .values(
          createFieldMapping(organizationId, entity.id, colDef.id, key) as never
        );
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );
    await insertEntityRecordsWithWide(
      db,
      entity.id,
      records.map((data, i) =>
        createEntityRecord(
          organizationId,
          entity.id,
          data,
          String(i + 1),
          userId
        )
      )
    );
    return entity.id;
  }

  const seedContacts = () =>
    seedEntity(
      [
        ["name", "string"],
        ["city", "string"],
        ["tags", "array"],
        ["refs", "reference-array"],
        ["meta", "json"],
      ],
      [
        { name: "Okafor", city: "100%_off" },
        { name: "Patel", city: "Boston" },
        { name: "O'Brien", city: "back\\slash" },
        {
          name: "Chen",
          city: null,
          tags: ["needle-tag"],
          refs: ["needle-ref"],
          meta: { k: "needle-json" },
        },
        { name: "Kim", city: "50 percent" },
      ]
    );

  async function search(connectorEntityId: string, term: string) {
    const res = await request(app)
      .get(recordsUrl(connectorEntityId))
      .query({ limit: 100, search: term })
      .set("Authorization", "Bearer test-token");
    expect(res.status).toBe(200);
    return {
      total: res.body.payload.total as number,
      names: (
        res.body.payload.records as Array<{
          normalizedData: Record<string, unknown>;
        }>
      )
        .map((r) => r.normalizedData.name)
        .sort(),
    };
  }

  it.each([["%"], ["_"], ["0%_"]])(
    "a LIKE wildcard in the term (%s) matches only cells that contain it",
    async (term) => {
      const id = await seedContacts();
      expect(await search(id, term)).toEqual({ total: 1, names: ["Okafor"] });
    }
  );

  it.each([["\\"], ["'"]])(
    "a backslash or quote in the term (%s) matches literally",
    async (term) => {
      const id = await seedContacts();
      expect(await search(id, term)).toEqual({ total: 1, names: ["O'Brien"] });
    }
  );

  it("matches any text column, case-insensitively", async () => {
    const id = await seedContacts();
    expect(await search(id, "BOST")).toEqual({ total: 1, names: ["Patel"] });
    expect(await search(id, "o")).toEqual({
      total: 3,
      names: ["O'Brien", "Okafor", "Patel"],
    });
  });

  it("doesn't match a value held only in an array, json or reference-array column", async () => {
    const id = await seedContacts();
    expect(await search(id, "needle")).toEqual({ total: 0, names: [] });
  });

  it("matches nothing on an entity with no text column", async () => {
    const id = await seedEntity(
      [
        ["score", "number"],
        ["meta", "json"],
      ],
      [
        { score: "1", meta: { k: "1" } },
        { score: "12", meta: { k: "x" } },
      ]
    );
    expect(await search(id, "1")).toEqual({ total: 0, names: [] });
  });

  it("walks a search by keyset cursor, every match exactly once", async () => {
    const id = await seedContacts();
    const seen: string[] = [];
    let cursor: string | null = null;
    let total = -1;
    for (let page = 0; page < 10; page++) {
      const res: request.Response = await request(app)
        .get(recordsUrl(id))
        .query({
          limit: 1,
          search: "o",
          sortBy: "created",
          sortOrder: "asc",
          ...(cursor ? { cursor } : {}),
        })
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);
      total = res.body.payload.total;
      for (const r of res.body.payload.records) seen.push(r.id);
      cursor = res.body.payload.nextCursor;
      if (!cursor) break;
    }
    expect(total).toBe(3);
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });
});

describe("Entity Record Router — a deleted record's key (#1442)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  /** A record keyed `k-2`, deleted through the API as a user deletes it. */
  async function seedDeletedKey() {
    const stack = await seedFullStack(db);
    const row = createEntityRecord(
      stack.organizationId,
      stack.connectorEntityId,
      { name: "Before" },
      "k-2",
      stack.userId
    );
    await insertEntityRecordsWithWide(db, stack.connectorEntityId, [row]);
    const del = await request(app)
      .delete(
        `/api/connector-entities/${stack.connectorEntityId}/records/${row.id}`
      )
      .set("Authorization", "Bearer test-token");
    expect(del.status).toBe(200);
    return { ...stack, deletedId: row.id };
  }

  async function liveRecordsKeyed(connectorEntityId: string, key: string) {
    const rows = await db
      .select({ id: entityRecords.id, deleted: entityRecords.deleted })
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, connectorEntityId));
    return { all: rows, live: rows.filter((r) => r.deleted == null), key };
  }

  async function wideRowsKeyed(connectorEntityId: string, key: string) {
    return (await db.execute(
      sql.raw(
        `SELECT "entity_record_id" FROM "er__${connectorEntityId}" WHERE "source_id" = '${key}'`
      )
    )) as unknown as Array<{ entity_record_id: string }>;
  }

  it("creates a new record under the key", async () => {
    const t = await seedDeletedKey();
    const res = await request(app)
      .post(`/api/connector-entities/${t.connectorEntityId}/records`)
      .set("Authorization", "Bearer test-token")
      .send({ sourceId: "k-2", normalizedData: { name: "After" } });
    expect(res.status).toBe(201);

    const { live, all } = await liveRecordsKeyed(t.connectorEntityId, "k-2");
    expect(all).toHaveLength(2);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(t.deletedId);
    const wide = await wideRowsKeyed(t.connectorEntityId, "k-2");
    expect(wide).toEqual([{ entity_record_id: live[0]!.id }]);
  });

  it("imports a row under the key as a new record", async () => {
    const t = await seedDeletedKey();
    const res = await request(app)
      .post(`/api/connector-entities/${t.connectorEntityId}/records/import`)
      .set("Authorization", "Bearer test-token")
      .send({
        records: [
          {
            data: { name: "After" },
            normalizedData: { name: "After" },
            sourceId: "k-2",
            checksum: "c-k-2",
          },
        ],
      });
    expect(res.status).toBe(201);

    const { live, all } = await liveRecordsKeyed(t.connectorEntityId, "k-2");
    expect(all).toHaveLength(2);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(t.deletedId);
    const wide = await wideRowsKeyed(t.connectorEntityId, "k-2");
    expect(wide).toHaveLength(1);
  });

  describe("a key repeated in one import (#1449)", () => {
    const importRow = (sourceId: string, name: string) => ({
      data: { name },
      normalizedData: { name },
      sourceId,
      checksum: `c-${name}`,
    });

    it("refuses a never-used key listed twice, naming it, and writes nothing", async () => {
      const stack = await seedFullStack(db);
      const res = await request(app)
        .post(
          `/api/connector-entities/${stack.connectorEntityId}/records/import`
        )
        .set("Authorization", "Bearer test-token")
        .send({
          records: [
            importRow("dup-1", "First"),
            importRow("other", "Other"),
            importRow("dup-1", "Second"),
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        'Invalid entity record import payload: records.2.sourceId: "dup-1" repeats records.0 with different values'
      );
      expect(res.body.details.issues[0].path).toEqual([
        "records",
        2,
        "sourceId",
      ]);
      const { all } = await liveRecordsKeyed(stack.connectorEntityId, "dup-1");
      expect(all).toHaveLength(0);
    });

    it("imports an exact copy of a new row once", async () => {
      const stack = await seedFullStack(db);
      const res = await request(app)
        .post(
          `/api/connector-entities/${stack.connectorEntityId}/records/import`
        )
        .set("Authorization", "Bearer test-token")
        .send({
          records: [
            importRow("copy-1", "Same"),
            importRow("other", "Other"),
            importRow("copy-1", "Same"),
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.payload).toEqual({
        created: 2,
        updated: 0,
        unchanged: 0,
      });
      const { all } = await liveRecordsKeyed(stack.connectorEntityId, "copy-1");
      expect(all).toHaveLength(2);
      const wide = await wideRowsKeyed(stack.connectorEntityId, "copy-1");
      expect(wide).toHaveLength(1);
    });

    it("counts an exact copy of an unchanged row once", async () => {
      const stack = await seedFullStack(db);
      const send = () =>
        request(app)
          .post(
            `/api/connector-entities/${stack.connectorEntityId}/records/import`
          )
          .set("Authorization", "Bearer test-token")
          .send({
            records: [importRow("copy-2", "Same"), importRow("copy-2", "Same")],
          });

      expect((await send()).body.payload).toEqual({
        created: 1,
        updated: 0,
        unchanged: 0,
      });
      const again = await send();
      expect(again.status).toBe(201);
      expect(again.body.payload).toEqual({
        created: 0,
        updated: 0,
        unchanged: 1,
      });
    });

    it("imports exact copies more than one write chunk apart", async () => {
      const stack = await seedFullStack(db);
      const filler = Array.from({ length: 1001 }, (_, i) =>
        importRow(`f-${i}`, `F${i}`)
      );
      const res = await request(app)
        .post(
          `/api/connector-entities/${stack.connectorEntityId}/records/import`
        )
        .set("Authorization", "Bearer test-token")
        .send({
          records: [
            importRow("copy-3", "Same"),
            ...filler,
            importRow("copy-3", "Same"),
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.payload.created).toBe(1002);
      const wide = await wideRowsKeyed(stack.connectorEntityId, "copy-3");
      expect(wide).toHaveLength(1);
    });

    it("refuses a deleted record's key listed twice, leaving the deleted record alone", async () => {
      const t = await seedDeletedKey();
      const res = await request(app)
        .post(`/api/connector-entities/${t.connectorEntityId}/records/import`)
        .set("Authorization", "Bearer test-token")
        .send({
          records: [importRow("k-2", "First"), importRow("k-2", "Second")],
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_PAYLOAD);
      const { all, live } = await liveRecordsKeyed(t.connectorEntityId, "k-2");
      expect(all.map((r) => r.id)).toEqual([t.deletedId]);
      expect(live).toHaveLength(0);
    });
  });
});
