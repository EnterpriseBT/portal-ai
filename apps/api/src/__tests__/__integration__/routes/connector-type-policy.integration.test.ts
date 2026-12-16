/**
 * #1276: a connector type the install doesn't offer. Its connections stay
 * readable and deletable (an entity delete is a change, so it's refused), but nothing can create, set up, sync or change
 * them: every such route answers 409 CONNECTOR_TYPE_NOT_OFFERED. Offering the
 * type again restores sync and writes with the stored flags untouched.
 */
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
import { eq } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";

const AUTH0_ID = "auth0|ci-test-user";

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

const { app } = await import("../../../app.js");

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  connectorInstanceLayoutPlans,
} = schema;

type Db = ReturnType<typeof drizzle>;

const now = Date.now();
const audit = {
  created: now,
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};
const FLAGS = { read: true, write: true, sync: true };

function definitionRow(slug: string, display: string) {
  return {
    id: generateId(),
    slug,
    display,
    category: "test",
    authType: "none",
    configSchema: null,
    capabilityFlags: { ...FLAGS, push: false },
    isActive: true,
    version: "1.0.0",
    ...audit,
  };
}

function instanceRow(
  connectorDefinitionId: string,
  organizationId: string,
  config: Record<string, unknown> | null = null
) {
  return {
    id: generateId(),
    connectorDefinitionId,
    organizationId,
    name: "Policy Test",
    status: "active" as const,
    config,
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: FLAGS,
    ...audit,
  };
}

function columnRow(organizationId: string, key: string) {
  return {
    id: generateId(),
    organizationId,
    key,
    label: key,
    type: "string",
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    ...audit,
  };
}

/** A sync plan the Google Sheets adapter accepts (column identity). */
function syncPlan(): Record<string, unknown> {
  return {
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Sheet1"],
      dimensions: { Sheet1: { rows: 2, cols: 2 } },
      anchorCells: [{ sheet: "Sheet1", row: 1, col: 1, value: "email" }],
    },
    regions: [
      {
        id: "r1",
        sheet: "Sheet1",
        bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 2 },
        targetEntityDefinitionId: "people",
        headerAxes: ["row"],
        segmentsByAxis: { row: [{ kind: "field", positionCount: 2 }] },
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
        columnBindings: [],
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
  };
}

describe("Connector types the install doesn't offer (#1276)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: Db;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
  });

  afterEach(async () => {
    await connection.end();
  });

  const setActive = (definitionId: string, isActive: boolean) =>
    db
      .update(connectorDefinitions)
      .set({ isActive } as never)
      .where(eq(connectorDefinitions.id, definitionId));

  const expectNotOffered = (
    res: request.Response,
    display = "Google Sheets"
  ) => {
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_TYPE_NOT_OFFERED);
    expect(res.body.message).toBe(
      `${display} isn't available on this install.`
    );
  };

  /**
   * A Google Sheets connection that can read, write and sync, with an entity,
   * one mapped column, one record and a sync plan, built while the type is
   * offered. The type is then deactivated unless `active` is set.
   */
  async function seedConnection(opts: { active?: boolean } = {}) {
    const { organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = definitionRow("google-sheets", "Google Sheets");
    await db.insert(connectorDefinitions).values(def as never);
    const inst = instanceRow(def.id, organizationId, {
      spreadsheetId: "1abc",
      title: "x",
    });
    await db.insert(connectorInstances).values(inst as never);
    await db.insert(connectorInstanceLayoutPlans).values({
      id: generateId(),
      connectorInstanceId: inst.id,
      planVersion: "1.0.0",
      revisionTag: null,
      plan: syncPlan(),
      interpretationTrace: null,
      supersededBy: null,
      ...audit,
    } as never);

    const entity = {
      id: generateId(),
      organizationId,
      connectorInstanceId: inst.id,
      key: `entity_${generateId().replace(/-/g, "").slice(0, 8)}`,
      label: "Policy Entity",
      ...audit,
    };
    await db.insert(connectorEntities).values(entity as never);
    const nameCol = columnRow(organizationId, "name");
    const scoreCol = columnRow(organizationId, "score");
    await db.insert(columnDefinitions).values([nameCol, scoreCol] as never);
    await db.insert(fieldMappings).values({
      id: generateId(),
      organizationId,
      connectorEntityId: entity.id,
      columnDefinitionId: nameCol.id,
      sourceField: "name",
      isPrimaryKey: false,
      normalizedKey: "name",
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      ...audit,
    } as never);
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entity.id,
      db as unknown as DbClient
    );

    const created = await request(app)
      .post(`/api/connector-entities/${entity.id}/records`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Alice" } });
    expect(created.status).toBe(201);

    if (!opts.active) await setActive(def.id, false);
    return {
      organizationId,
      definitionId: def.id,
      instanceId: inst.id,
      entityId: entity.id,
      recordId: created.body.payload.record.id as string,
      scoreColumnId: scoreCol.id,
    };
  }

  // ── Refused ───────────────────────────────────────────────────────

  it("refuses to create a connection of the type", async () => {
    const { organizationId, definitionId } = await seedConnection();
    const res = await request(app)
      .post("/api/connector-instances")
      .set("Authorization", "Bearer test-token")
      .send({
        connectorDefinitionId: definitionId,
        organizationId,
        name: "New",
        status: "active",
      });
    expectNotOffered(res);
    const rows = await db
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.connectorDefinitionId, definitionId));
    expect(rows).toHaveLength(1);
  });

  it("refuses to edit a connection of the type", async () => {
    const { instanceId } = await seedConnection();
    const res = await request(app)
      .patch(`/api/connector-instances/${instanceId}`)
      .set("Authorization", "Bearer test-token")
      .send({ name: "Renamed" });
    expectNotOffered(res);
  });

  it("refuses to sync a connection of the type", async () => {
    const { instanceId } = await seedConnection();
    const res = await request(app)
      .post(`/api/connector-instances/${instanceId}/sync`)
      .set("Authorization", "Bearer test-token");
    expectNotOffered(res);
  });

  it("refuses to test a connection of the type", async () => {
    const { instanceId } = await seedConnection();
    const res = await request(app)
      .post(`/api/connector-instances/${instanceId}/test-connection`)
      .set("Authorization", "Bearer test-token")
      .send({});
    expectNotOffered(res);
  });

  it("refuses to add a REST endpoint while REST APIs aren't offered", async () => {
    const { organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const def = definitionRow("rest-api", "REST API");
    await db.insert(connectorDefinitions).values(def as never);
    const inst = instanceRow(def.id, organizationId, {
      baseUrl: "https://api.example.com",
    });
    await db.insert(connectorInstances).values(inst as never);
    await setActive(def.id, false);

    const res = await request(app)
      .post(`/api/connector-instances/${inst.id}/api-endpoints`)
      .set("Authorization", "Bearer test-token")
      .send({});
    expectNotOffered(res, "REST API");
  });

  it("refuses to create a record", async () => {
    const { entityId } = await seedConnection();
    const res = await request(app)
      .post(`/api/connector-entities/${entityId}/records`)
      .set("Authorization", "Bearer test-token")
      .send({ normalizedData: { name: "Bob" } });
    expectNotOffered(res);
  });

  it("refuses to update a record", async () => {
    const { entityId, recordId } = await seedConnection();
    const res = await request(app)
      .patch(`/api/connector-entities/${entityId}/records/${recordId}`)
      .set("Authorization", "Bearer test-token")
      .send({ data: { name: "Updated" }, normalizedData: { name: "Updated" } });
    expectNotOffered(res);
  });

  it("refuses to create a field mapping", async () => {
    const { entityId, scoreColumnId } = await seedConnection();
    const res = await request(app)
      .post("/api/field-mappings")
      .set("Authorization", "Bearer test-token")
      .send({
        connectorEntityId: entityId,
        columnDefinitionId: scoreColumnId,
        sourceField: "score",
        normalizedKey: "score",
      });
    expectNotOffered(res);
  });

  it("refuses to create an entity on a connection of the type", async () => {
    const { instanceId } = await seedConnection();
    const res = await request(app)
      .post("/api/connector-entities")
      .set("Authorization", "Bearer test-token")
      .send({ connectorInstanceId: instanceId, key: "other", label: "Other" });
    expectNotOffered(res);
  });

  it("refuses a file upload while file uploads aren't offered", async () => {
    await seedUserAndOrg(db, AUTH0_ID);
    const def = definitionRow("file-upload", "File Upload");
    await db.insert(connectorDefinitions).values(def as never);
    await setActive(def.id, false);

    const res = await request(app)
      .post("/api/file-uploads/presign")
      .set("Authorization", "Bearer test-token")
      .send({
        files: [{ fileName: "a.csv", contentType: "text/csv", sizeBytes: 10 }],
      });
    expectNotOffered(res, "File Upload");
  });

  it("refuses to start a Google connection while Google Sheets isn't offered", async () => {
    await seedConnection();
    const res = await request(app)
      .post("/api/connectors/google-sheets/authorize")
      .set("Authorization", "Bearer test-token")
      .send({});
    expectNotOffered(res);
  });

  it.each([
    "/api/connector-instances/probe-endpoint-draft",
    "/api/connector-instances/preview-endpoint-page",
    "/api/connector-instances/suggest-transform",
  ])(
    "refuses %s while REST APIs aren't offered, before any call goes out",
    async (url) => {
      await seedUserAndOrg(db, AUTH0_ID);
      const def = definitionRow("rest-api", "REST API");
      await db.insert(connectorDefinitions).values(def as never);
      await setActive(def.id, false);

      const res = await request(app)
        .post(url)
        .set("Authorization", "Bearer test-token")
        .send({});
      expectNotOffered(res, "REST API");
    }
  );

  it("refuses to import records", async () => {
    const { entityId } = await seedConnection();
    const res = await request(app)
      .post(`/api/connector-entities/${entityId}/records/import`)
      .set("Authorization", "Bearer test-token")
      .send({});
    expectNotOffered(res);
  });

  it("refuses to delete an entity, a change to the connection", async () => {
    const { entityId } = await seedConnection();
    const res = await request(app)
      .delete(`/api/connector-entities/${entityId}`)
      .set("Authorization", "Bearer test-token");
    expectNotOffered(res);
  });

  it("leaves the type's connections out of a capability=write list", async () => {
    const { instanceId, definitionId } = await seedConnection();
    const list = () =>
      request(app)
        .get("/api/connector-instances?capability=write")
        .set("Authorization", "Bearer test-token");
    const ids = (res: request.Response) =>
      (res.body.payload.connectorInstances as { id: string }[]).map(
        (c) => c.id
      );

    const inactive = await list();
    expect(inactive.status).toBe(200);
    expect(ids(inactive)).not.toContain(instanceId);

    await setActive(definitionId, true);
    expect(ids(await list())).toContain(instanceId);
  });

  it("tells a field-mapping list whether the install offers each row's type", async () => {
    const { entityId } = await seedConnection();
    const res = await request(app)
      .get(
        `/api/field-mappings?connectorEntityId=${entityId}&include=connectorEntity`
      )
      .set("Authorization", "Bearer test-token");
    expect(res.status).toBe(200);
    const [row] = res.body.payload.fieldMappings;
    expect(row.connectorEntity.connectorInstance.connectorDefinition).toEqual({
      isActive: false,
    });
  });

  // ── Still open ────────────────────────────────────────────────────

  it("still reads the connection, its entity and its records", async () => {
    const { instanceId, entityId } = await seedConnection();
    const get = (url: string) =>
      request(app).get(url).set("Authorization", "Bearer test-token");

    expect((await get(`/api/connector-instances/${instanceId}`)).status).toBe(
      200
    );
    expect((await get(`/api/connector-entities/${entityId}`)).status).toBe(200);
    const records = await get(`/api/connector-entities/${entityId}/records`);
    expect(records.status).toBe(200);
    expect(records.body.payload.total).toBe(1);
  });

  it("still deletes a connection of the type", async () => {
    const { instanceId } = await seedConnection();
    const res = await request(app)
      .delete(`/api/connector-instances/${instanceId}`)
      .set("Authorization", "Bearer test-token");
    expect(res.status).toBe(200);
  });

  // ── Offered again ─────────────────────────────────────────────────

  it("syncs again once the type is offered again", async () => {
    const { instanceId, definitionId } = await seedConnection();
    await setActive(definitionId, true);
    const res = await request(app)
      .post(`/api/connector-instances/${instanceId}/sync`)
      .set("Authorization", "Bearer test-token");
    expect(res.status).toBe(202);
  });

  it("writes again once the type is offered again, with the stored flags unchanged", async () => {
    const { instanceId, definitionId, entityId, recordId } =
      await seedConnection();
    await setActive(definitionId, true);

    const res = await request(app)
      .patch(`/api/connector-entities/${entityId}/records/${recordId}`)
      .set("Authorization", "Bearer test-token")
      .send({ data: { name: "Updated" }, normalizedData: { name: "Updated" } });
    expect(res.status).toBe(200);

    const [inst] = await db
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.id, instanceId));
    expect(inst!.enabledCapabilityFlags).toEqual(FLAGS);
  });
});
