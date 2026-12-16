import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
} from "@jest/globals";
import crypto from "crypto";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq as eqRaw, sql as sqlRaw } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { environment } from "../../../environment.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { seedCuratedViewWithDependents } from "../utils/seed-populated-org.util.js";

const AUTH0_ID = "auth0|ci-test-user";

// Set ENCRYPTION_KEY before anything imports crypto.util
const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
let _originalEncryptionKey: string | undefined;

beforeAll(() => {
  _originalEncryptionKey = environment.ENCRYPTION_KEY;
  environment.ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
});

// Mock the auth middleware to populate req.auth with our test sub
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
const { entityDataDeleteProcessor } =
  await import("../../../queues/processors/entity-data-delete.processor.js");

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  entityRecords,
  fieldMappings,
  columnDefinitions,
  entityTagAssignments,
  entityTags,
  entityGroupMembers,
  entityGroups,
  stationInstances,
  stations,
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
    enabledCapabilityFlags: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────

describe("Connector Instance Router", () => {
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

  // ── GET /api/connector-instances ────────────────────────────────

  describe("GET /api/connector-instances", () => {
    it("should return an empty list when no instances exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .get("/api/connector-instances")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.connectorInstances).toEqual([]);
      expect(res.body.payload.total).toBe(0);
    });

    it("should return paginated connector instances", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      // Insert 3 instances
      for (let i = 0; i < 3; i++) {
        await (db as ReturnType<typeof drizzle>)
          .insert(connectorInstances)
          .values(
            createConnectorInstance(def.id, orgId, {
              name: `Instance ${i}`,
            }) as never
          );
      }

      const res = await request(app)
        .get("/api/connector-instances?limit=2&offset=0")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(2);
      expect(res.body.payload.total).toBe(3);
      expect(res.body.payload.limit).toBe(2);
      expect(res.body.payload.offset).toBe(0);
    });

    it("should filter by connectorDefinitionId", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def1 = createConnectorDefinition();
      const def2 = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values([def1, def2] as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def1.id, orgId, { name: "A" }),
          createConnectorInstance(def2.id, orgId, { name: "B" }),
        ] as never);

      const res = await request(app)
        .get(`/api/connector-instances?connectorDefinitionId=${def1.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      expect(res.body.payload.connectorInstances[0].name).toBe("A");
    });

    it("should filter by status", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, {
            name: "Active",
            status: "active",
          }),
          createConnectorInstance(def.id, orgId, {
            name: "Pending",
            status: "pending",
          }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?status=pending")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      expect(res.body.payload.connectorInstances[0].name).toBe("Pending");
    });

    it("should filter by multiple statuses (comma-separated)", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, {
            name: "Active",
            status: "active",
          }),
          createConnectorInstance(def.id, orgId, {
            name: "Error",
            status: "error",
          }),
          createConnectorInstance(def.id, orgId, {
            name: "Pending",
            status: "pending",
          }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?status=active,error")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(2);
      const names = res.body.payload.connectorInstances.map(
        (ci: { name: string }) => ci.name
      );
      expect(names).toContain("Active");
      expect(names).toContain("Error");
      expect(names).not.toContain("Pending");
    });

    it("should attach connectorDefinition when include=connectorDefinition", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ display: "My Connector" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(createConnectorInstance(def.id, orgId) as never);

      const res = await request(app)
        .get("/api/connector-instances?include=connectorDefinition")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      const inst = res.body.payload.connectorInstances[0];
      expect(inst.connectorDefinition).toBeDefined();
      expect(inst.connectorDefinition.id).toBe(def.id);
      expect(inst.connectorDefinition.display).toBe("My Connector");
    });

    it("should filter by search (case-insensitive name match)", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, { name: "Salesforce Prod" }),
          createConnectorInstance(def.id, orgId, { name: "HubSpot Dev" }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?search=salesforce")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      expect(res.body.payload.connectorInstances[0].name).toBe(
        "Salesforce Prod"
      );
    });

    it("matches search text literally, so % and _ aren't wildcards (#1039)", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, { name: "sales_2025" }),
          createConnectorInstance(def.id, orgId, { name: "salesX2025" }),
          createConnectorInstance(def.id, orgId, { name: "100% Sync" }),
        ] as never);
      const names = async (search: string) => {
        const res = await request(app)
          .get("/api/connector-instances")
          .query({ search })
          .set("Authorization", "Bearer test-token");
        expect(res.status).toBe(200);
        return (
          res.body.payload.connectorInstances as Array<{ name: string }>
        ).map((i) => i.name);
      };

      expect(await names("%")).toEqual(["100% Sync"]);
      expect(await names("s_les")).toEqual([]);
      expect(await names("sales_2025")).toEqual(["sales_2025"]);
    });

    it("should filter by capability=write (only writable instances)", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, {
            name: "Writable",
            enabledCapabilityFlags: { read: true, write: true },
          }),
          createConnectorInstance(def.id, orgId, {
            name: "ReadOnly",
            enabledCapabilityFlags: { read: true, write: false },
          }),
          createConnectorInstance(def.id, orgId, {
            name: "NullFlags",
            enabledCapabilityFlags: null,
          }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?capability=write")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      expect(res.body.payload.connectorInstances[0].name).toBe("Writable");
    });

    it("should filter by multiple capabilities (AND logic)", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, {
            name: "ReadWrite",
            enabledCapabilityFlags: { read: true, write: true, sync: false },
          }),
          createConnectorInstance(def.id, orgId, {
            name: "WriteSync",
            enabledCapabilityFlags: { read: false, write: true, sync: true },
          }),
          createConnectorInstance(def.id, orgId, {
            name: "All",
            enabledCapabilityFlags: { read: true, write: true, sync: true },
          }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?capability=write,sync")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(2);
      const names = res.body.payload.connectorInstances.map(
        (ci: { name: string }) => ci.name
      );
      expect(names).toContain("WriteSync");
      expect(names).toContain("All");
      expect(names).not.toContain("ReadWrite");
    });

    it("should ignore invalid capability values", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values([
          createConnectorInstance(def.id, orgId, {
            name: "Writable",
            enabledCapabilityFlags: { read: true, write: true },
          }),
          createConnectorInstance(def.id, orgId, {
            name: "ReadOnly",
            enabledCapabilityFlags: { read: true, write: false },
          }),
        ] as never);

      const res = await request(app)
        .get("/api/connector-instances?capability=write,bogus")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstances).toHaveLength(1);
      expect(res.body.payload.connectorInstances[0].name).toBe("Writable");
    });
  });

  // ── GET /api/connector-instances/:id ────────────────────────────

  describe("GET /api/connector-instances/:id", () => {
    it("should return 404 when instance does not exist", async () => {
      // #630: the detail route now resolves the caller context; seed the org so
      // metadata resolves, then a random id is a genuine 404 (not a 500).
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .get(`/api/connector-instances/${generateId()}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("should return a connector instance by id", async () => {
      // #630: the instance must live in the caller's org (the owner reads it via
      // `* *`); a random org would now correctly 404 (cross-tenant boundary).
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      const instance = createConnectorInstance(def.id, orgId, {
        name: "My Instance",
      });

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .get(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.connectorInstance.id).toBe(instance.id);
      expect(res.body.payload.connectorInstance.name).toBe("My Instance");
    });

    it("should not return soft-deleted instances", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      const instance = createConnectorInstance(def.id, orgId, {
        deleted: now,
        deletedBy: "SYSTEM_TEST",
      });

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .get(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
    });

    it("should return connectorDefinition in the response", async () => {
      const def = createConnectorDefinition({
        display: "Salesforce CRM",
        slug: `sf-${generateId()}`,
      });
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const instance = createConnectorInstance(def.id, orgId, {
        name: "SF Production",
      });

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .get(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const returned = res.body.payload.connectorInstance;
      expect(returned.connectorDefinition).toBeDefined();
      expect(returned.connectorDefinition).toEqual(
        expect.objectContaining({
          id: def.id,
          display: "Salesforce CRM",
          slug: def.slug,
          category: def.category,
          authType: def.authType,
        })
      );
    });
  });

  // ── DELETE /api/connector-instances/:id ──────────────────────────

  /** Seed a full connector instance with all related data for cascade/impact tests. */
  async function seedInstanceWithRelatedData(orgId: string, userId: string) {
    const def = createConnectorDefinition();
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorDefinitions)
      .values(def as never);

    const instance = createConnectorInstance(def.id, orgId, {
      name: "To Delete",
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorInstances)
      .values(instance as never);

    // Connector entity
    const entity = {
      id: generateId(),
      organizationId: orgId,
      connectorInstanceId: instance.id,
      key: "accounts",
      label: "Accounts",
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorEntities)
      .values(entity as never);

    // Column definition (needed for field mapping FK)
    const colDef = {
      id: generateId(),
      organizationId: orgId,
      key: `col-${generateId()}`,
      label: "Name",
      type: "string" as const,
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(columnDefinitions)
      .values(colDef as never);

    // Field mapping
    const mapping = {
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: entity.id,
      columnDefinitionId: colDef.id,
      sourceField: "name",
      isPrimaryKey: false,
      normalizedKey: "name",
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(fieldMappings)
      .values(mapping as never);

    // Entity record
    const record = {
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: entity.id,
      sourceId: "src-1",
      data: { name: "Acme" },
      normalizedData: { name: "acme" },
      checksum: "abc123",
      syncedAt: now,
      validationErrors: null,
      isValid: true,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(entityRecords)
      .values(record as never);

    // Entity tag + assignment
    const tag = {
      id: generateId(),
      organizationId: orgId,
      name: "important",
      color: "#ff0000",
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(entityTags)
      .values(tag as never);

    const tagAssignment = {
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: entity.id,
      entityTagId: tag.id,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(entityTagAssignments)
      .values(tagAssignment as never);

    // Entity group + member
    const group = {
      id: generateId(),
      organizationId: orgId,
      name: "Test Group",
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(entityGroups)
      .values(group as never);

    const groupMember = {
      id: generateId(),
      organizationId: orgId,
      entityGroupId: group.id,
      connectorEntityId: entity.id,
      linkFieldMappingId: mapping.id,
      isPrimary: false,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(entityGroupMembers)
      .values(groupMember as never);

    // Station + station_instance link
    const station = {
      id: generateId(),
      organizationId: orgId,
      name: "Test Station",
      description: null,
      toolPacks: [],
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(stations)
      .values(station as never);

    const stationInstance = {
      id: generateId(),
      stationId: station.id,
      connectorInstanceId: instance.id,
      created: now,
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(stationInstances)
      .values(stationInstance as never);

    return {
      instance,
      entity,
      record,
      mapping,
      colDef,
      tag,
      tagAssignment,
      group,
      groupMember,
      station,
      stationInstance,
    };
  }

  /** #802: a second entity on the seeded instance, and one curated view over
   *  each entity, both attached to the seeded station with their grants. */
  async function seedViewsOnTwoEntities(
    orgId: string,
    userId: string,
    seeded: Awaited<ReturnType<typeof seedInstanceWithRelatedData>>
  ): Promise<string[]> {
    const secondEntity = {
      ...seeded.entity,
      id: generateId(),
      key: `second_${generateId().slice(0, 8)}`,
    };
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorEntities)
      .values(secondEntity as never);
    const viewIds: string[] = [];
    for (const entityId of [seeded.entity.id, secondEntity.id]) {
      viewIds.push(
        await seedCuratedViewWithDependents(db as ReturnType<typeof drizzle>, {
          organizationId: orgId,
          connectorEntityId: entityId,
          fieldMappingId: seeded.mapping.id,
          stationId: seeded.station.id,
          granteeUserId: userId,
          key: `view_${generateId().slice(0, 8)}`,
        })
      );
    }
    return viewIds;
  }

  describe("DELETE /api/connector-instances/:id", () => {
    it("should return 404 for non-existent connector instance", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .delete(`/api/connector-instances/${generateId()}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("should return 404 for already-deleted connector instance", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const instance = createConnectorInstance(def.id, generateId(), {
        deleted: now,
        deletedBy: "SYSTEM_TEST",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .delete(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
    });

    it("should delete a connector instance and return its id", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .delete(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.id).toBe(instance.id);
    });

    it("should cascade soft-delete to all related data and hard-delete station links", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      const res = await request(app)
        .delete(`/api/connector-instances/${seeded.instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);

      // Verify connector entity is soft-deleted
      const entityRows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(connectorEntities);
      const deletedEntity = entityRows.find((e) => e.id === seeded.entity.id);
      expect(deletedEntity).toBeDefined();
      expect(deletedEntity!.deleted).not.toBeNull();

      // #802: the record is left to the entity_data_delete job — still
      // live here, since no worker runs in this process.
      const records = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(entityRecords);
      const keptRecord = records.find((r) => r.id === seeded.record.id);
      expect(keptRecord).toBeDefined();
      expect(keptRecord!.deleted).toBeNull();

      // Verify field mapping is soft-deleted
      const mappings = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(fieldMappings);
      const deletedMapping = mappings.find((m) => m.id === seeded.mapping.id);
      expect(deletedMapping).toBeDefined();
      expect(deletedMapping!.deleted).not.toBeNull();

      // Verify tag assignment is soft-deleted
      const assignments = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(entityTagAssignments);
      const deletedAssignment = assignments.find(
        (a) => a.id === seeded.tagAssignment.id
      );
      expect(deletedAssignment).toBeDefined();
      expect(deletedAssignment!.deleted).not.toBeNull();

      // Verify group member is soft-deleted
      const members = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(entityGroupMembers);
      const deletedMember = members.find((m) => m.id === seeded.groupMember.id);
      expect(deletedMember).toBeDefined();
      expect(deletedMember!.deleted).not.toBeNull();

      // Verify station_instances join row is hard-deleted
      const stationLinks = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(stationInstances);
      const link = stationLinks.find((s) => s.id === seeded.stationInstance.id);
      expect(link).toBeUndefined();

      // Verify the connector instance itself is soft-deleted
      const instances = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(connectorInstances);
      const deletedInstance = instances.find(
        (i) => i.id === seeded.instance.id
      );
      expect(deletedInstance).toBeDefined();
      expect(deletedInstance!.deleted).not.toBeNull();
    });

    it("#802: deletes the views over every entity and detaches them from stations", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);
      const viewIds = await seedViewsOnTwoEntities(orgId, userId, seeded);

      const res = await request(app)
        .delete(`/api/connector-instances/${seeded.instance.id}`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);

      for (const viewId of viewIds) {
        const viewRes = await request(app)
          .get(`/api/curated-views/${viewId}`)
          .set("Authorization", "Bearer test-token");
        expect(viewRes.status).toBe(404);
      }

      const stationRes = await request(app)
        .get(`/api/curated-views?stationId=${seeded.station.id}`)
        .set("Authorization", "Bearer test-token");
      expect(stationRes.status).toBe(200);
      expect(stationRes.body.payload.curatedViews).toHaveLength(0);

      const grants = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.permissionGrants)
        .where(eqRaw(schema.permissionGrants.organizationId, orgId));
      expect(
        grants.filter(
          (g) =>
            viewIds.includes(g.resourceId ?? "") ||
            viewIds.includes(g.conditionParam ?? "")
        )
      ).toHaveLength(0);
    });

    it("should no longer return deleted instance in GET list", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId, {
        name: "Soon Gone",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      // Delete it
      await request(app)
        .delete(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      // Verify it's gone from list
      const listRes = await request(app)
        .get("/api/connector-instances")
        .set("Authorization", "Bearer test-token");

      expect(listRes.status).toBe(200);
      const names = listRes.body.payload.connectorInstances.map(
        (ci: { name: string }) => ci.name
      );
      expect(names).not.toContain("Soon Gone");
    });

    /** #802: run the entity_data_delete job a delete queued, as the worker
     *  would. */
    async function runRecordsJob(jobId: string) {
      const [job] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.id, jobId));
      expect(job.type).toBe("entity_data_delete");
      return entityDataDeleteProcessor({
        data: { jobId: job.id, type: job.type, ...job.metadata },
        updateProgress: async () => {},
      } as never);
    }

    it("#802: queues one entity_data_delete job for all of the instance's entities", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      const res = await request(app)
        .delete(`/api/connector-instances/${seeded.instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const [job] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.id, res.body.payload.recordsJobId));
      expect(job.metadata).toMatchObject({
        organizationId: orgId,
        connectorEntityIds: [seeded.entity.id],
        connectorInstanceId: seeded.instance.id,
      });

      expect(await runRecordsJob(job.id)).toMatchObject({ recordsDeleted: 1 });
      const [record] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(entityRecords)
        .where(eqRaw(entityRecords.id, seeded.record.id));
      expect(record.deleted).not.toBeNull();
    });

    it("#802: two simultaneous deletes — one succeeds, the other is a 404, one job", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      const responses = await Promise.all([
        request(app)
          .delete(`/api/connector-instances/${seeded.instance.id}`)
          .set("Authorization", "Bearer test-token"),
        request(app)
          .delete(`/api/connector-instances/${seeded.instance.id}`)
          .set("Authorization", "Bearer test-token"),
      ]);

      expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
      const jobs = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.type, "entity_data_delete"));
      expect(
        jobs.filter(
          (j) =>
            (j.metadata as { connectorInstanceId?: string })
              .connectorInstanceId === seeded.instance.id
        )
      ).toHaveLength(1);
    });

    it("#802: a queue that never answers doesn't hold the response (Redis down)", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);
      const { JobsService } = await import("../../../services/jobs.service.js");
      const dispatch = jest
        .spyOn(JobsService, "dispatch")
        .mockImplementationOnce(() => new Promise(() => {}));

      try {
        const res = await request(app)
          .delete(`/api/connector-instances/${seeded.instance.id}`)
          .set("Authorization", "Bearer test-token")
          .timeout(5000);

        expect(res.status).toBe(200);
        expect(res.body.payload.recordsJobId).toEqual(expect.any(String));
        expect(dispatch).toHaveBeenCalled();
      } finally {
        dispatch.mockRestore();
      }
    });

    it("#802: an instance with no entities queues no job", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .delete(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        id: instance.id,
        recordsJobId: null,
      });
    });

    it("drops each entity's er__ wide table and its catalog rows (#423)", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      // The wide table is created by the reconciler, never by a migration.
      await wideTableReconcilerService.ensureTable(seeded.entity.id, db);
      const wideTable = `er__${seeded.entity.id}`;

      const tableExists = async (): Promise<boolean> => {
        const rows = (await (db as ReturnType<typeof drizzle>).execute(
          sqlRaw`SELECT to_regclass(${wideTable}) IS NOT NULL AS present`
        )) as unknown as Array<{ present: boolean }>;
        return rows[0]?.present === true;
      };

      expect(await tableExists()).toBe(true);

      const res = await request(app)
        .delete(`/api/connector-instances/${seeded.instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.id).toBe(seeded.instance.id);

      // #802: the drop moved off-request with the records — the table is
      // still there until the entity_data_delete job runs.
      expect(await tableExists()).toBe(true);
      await runRecordsJob(res.body.payload.recordsJobId);

      // The physical projection is gone, not merely orphaned.
      expect(await tableExists()).toBe(false);

      // …along with the entity's metadata catalog rows.
      const catalogRows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.wideTableColumns)
        .where(
          eqRaw(schema.wideTableColumns.connectorEntityId, seeded.entity.id)
        );
      expect(catalogRows).toHaveLength(0);
    });

    it("still succeeds for an entity that never had a wide table (#423)", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      // No ensureTable call — the job's drop must be a no-op, not a failure.
      const res = await request(app)
        .delete(`/api/connector-instances/${seeded.instance.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(await runRecordsJob(res.body.payload.recordsJobId)).toMatchObject({
        wideTablesDropped: 0,
      });
    });
  });

  // ── GET /api/connector-instances/:id/impact ─────────────────────

  describe("GET /api/connector-instances/:id/impact", () => {
    it("should return 404 for non-existent connector instance", async () => {
      // #630: /impact now resolves the caller context; seed the org so metadata
      // resolves and a random id is a genuine 404 (not a 500).
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .get(`/api/connector-instances/${generateId()}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("should return all zeros for an instance with no associated data", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .get(`/api/connector-instances/${instance.id}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        connectorEntities: 0,
        entityRecords: 0,
        fieldMappings: 0,
        entityTagAssignments: 0,
        entityGroupMembers: 0,
        stations: 0,
        curatedViews: 0,
      });
    });

    it("should return correct counts for an instance with associated data", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);

      const res = await request(app)
        .get(`/api/connector-instances/${seeded.instance.id}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        connectorEntities: 1,
        entityRecords: 1,
        fieldMappings: 1,
        entityTagAssignments: 1,
        entityGroupMembers: 1,
        stations: 1,
        curatedViews: 0,
      });
    });

    it("#802: counts the views over every one of the instance's entities", async () => {
      const { organizationId: orgId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const seeded = await seedInstanceWithRelatedData(orgId, userId);
      await seedViewsOnTwoEntities(orgId, userId, seeded);

      const res = await request(app)
        .get(`/api/connector-instances/${seeded.instance.id}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.curatedViews).toBe(2);
    });
  });

  // ── PATCH /api/connector-instances/:id ─────────────────────────

  describe("PATCH /api/connector-instances/:id", () => {
    it("should return 404 for non-existent connector instance", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/connector-instances/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({ name: "New Name" });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("should return 400 for empty name", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/connector-instances/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({ name: "" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD);
      // #745: the message names the field; details carry the issues.
      expect(res.body.message).toMatch(
        /^Invalid connector instance payload: name: /
      );
      expect(res.body.details.issues[0].path).toEqual(["name"]);
    });

    it("should return 400 for missing name", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/connector-instances/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD);
    });

    it("should rename a connector instance and return updated record", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId, {
        name: "Old Name",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .patch(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token")
        .send({ name: "New Name" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.connectorInstance.name).toBe("New Name");
      expect(res.body.payload.connectorInstance.id).toBe(instance.id);
      expect(res.body.payload.connectorInstance.updatedBy).toBeDefined();
    });

    it("should update enabledCapabilityFlags", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: true },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .patch(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token")
        .send({
          name: "Test Instance",
          enabledCapabilityFlags: { read: true, write: true },
        });

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstance.enabledCapabilityFlags).toEqual(
        { read: true, write: true }
      );
    });

    it("should reject write: true when definition does not support writes", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: false },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .patch(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token")
        .send({
          name: "Test Instance",
          enabledCapabilityFlags: { read: true, write: true },
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(
        ApiCode.CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED
      );
    });

    it("should allow setting enabledCapabilityFlags to null", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId, {
        enabledCapabilityFlags: { read: true, write: false },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);

      const res = await request(app)
        .patch(`/api/connector-instances/${instance.id}`)
        .set("Authorization", "Bearer test-token")
        .send({ name: "Test Instance", enabledCapabilityFlags: null });

      expect(res.status).toBe(200);
      expect(
        res.body.payload.connectorInstance.enabledCapabilityFlags
      ).toBeNull();
    });
  });

  // ── POST /api/connector-instances ───────────────────────────────

  describe("POST /api/connector-instances", () => {
    // #685: the route resolves the caller like every other route, so each
    // test needs a real member of a real org, and creates in that org. (These
    // tests used to create into a random organizationId with a user who
    // belonged to no org, which is the bug.)
    let callerOrgId: string;
    beforeEach(async () => {
      callerOrgId = (
        await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID)
      ).organizationId;
    });

    it("should return 400 for invalid payload", async () => {
      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD);
    });

    it("should return 400 when name is empty", async () => {
      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: generateId(),
          organizationId: callerOrgId,
          name: "",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD);
      // #745: the message names the field; details carry the issues.
      expect(res.body.message).toMatch(
        /^Invalid connector instance payload: name: /
      );
      expect(res.body.details.issues[0].path).toEqual(["name"]);
    });

    it("should return 404 when connector definition does not exist", async () => {
      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: generateId(),
          organizationId: callerOrgId,
          name: "New Instance",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
        });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_DEFINITION_NOT_FOUND);
    });

    // #1276: create refuses a flag above the type's ceiling, like edit.
    it("refuses write: true on a type that can't write (400) and creates nothing", async () => {
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: false },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: callerOrgId,
          name: "Over the ceiling",
          status: "active",
          enabledCapabilityFlags: { read: true, write: true, sync: true },
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(
        ApiCode.CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED
      );
      expect(res.body.message).toBe(
        "This connector type does not support writes"
      );
      const rows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(connectorInstances)
        .where(eqRaw(connectorInstances.connectorDefinitionId, def.id));
      expect(rows).toHaveLength(0);
    });

    it("refuses a body organizationId that isn't the caller's org (403) and writes nothing (#685)", async () => {
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: generateId(),
          name: "New Instance",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
        });

      // #711: a tenancy refusal, not a missing permission.
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.ORGANIZATION_MISMATCH);
    });

    // #1163: a REST base URL on a port other than 80/443 is refused at
    // create, so it never reaches a sync.
    it("refuses a config.baseUrl on another port with 400 and writes nothing (#1163)", async () => {
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: callerOrgId,
          name: "Port 8443",
          status: "active",
          config: {
            baseUrl: "https://api.example.com:8443",
            auth: { mode: "none" },
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.REST_API_URL_PORT_NOT_ALLOWED);
      const rows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(connectorInstances)
        .where(eqRaw(connectorInstances.name, "Port 8443"));
      expect(rows).toHaveLength(0);
    });

    // #1163 (adversarial F1): the port rule skips a URL it can't parse, so a
    // base URL that isn't a URL is refused here instead of stored and
    // retried by every sync.
    it.each([
      ["https://api.example.com:65536"],
      ["https://api.example.com:-1"],
      ["https://example.org:８４４３"],
      ["not a url"],
      [42],
    ])(
      "refuses a config.baseUrl that isn't a URL (%p) with 400 and writes nothing (#1163)",
      async (baseUrl) => {
        const def = createConnectorDefinition();
        await (db as ReturnType<typeof drizzle>)
          .insert(connectorDefinitions)
          .values(def as never);

        const res = await request(app)
          .post("/api/connector-instances")
          .set("Authorization", "Bearer test-token")
          .send({
            connectorDefinitionId: def.id,
            organizationId: callerOrgId,
            name: "Bad base URL",
            status: "active",
            config: { baseUrl, auth: { mode: "none" } },
          });

        expect(res.status).toBe(400);
        expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
        expect(res.body.message).toContain("baseUrl");
        const rows = await (db as ReturnType<typeof drizzle>)
          .select()
          .from(connectorInstances)
          .where(eqRaw(connectorInstances.name, "Bad base URL"));
        expect(rows).toHaveLength(0);
      }
    );

    it("inherits enabledCapabilityFlags from the definition when the body omits them", async () => {
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: false, push: true },
      });
      const orgId = callerOrgId;

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: orgId,
          name: "Inherits flags",
          status: "active",
        });

      expect(res.status).toBe(201);
      const created = res.body.payload.connectorInstance;
      expect(created.enabledCapabilityFlags).toEqual({
        sync: true,
        read: true,
        write: false,
        push: true,
      });
    });

    it("merges partial enabledCapabilityFlags overrides on top of the definition's defaults", async () => {
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: true, push: false },
      });
      const orgId = callerOrgId;

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: orgId,
          name: "Partial override",
          status: "active",
          // Caller opts out of `write` only — `sync`/`read`/`push` should
          // still inherit from the definition rather than fall to `false`.
          enabledCapabilityFlags: { write: false },
        });

      expect(res.status).toBe(201);
      const created = res.body.payload.connectorInstance;
      expect(created.enabledCapabilityFlags).toEqual({
        sync: true,
        read: true,
        write: false,
        push: false,
      });
    });

    it("should create a connector instance successfully", async () => {
      const def = createConnectorDefinition();
      const orgId = callerOrgId;

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: orgId,
          name: "My New Instance",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      const created = res.body.payload.connectorInstance;
      expect(created.name).toBe("My New Instance");
      expect(created.connectorDefinitionId).toBe(def.id);
      expect(created.organizationId).toBe(orgId);
      expect(created.status).toBe("active");
      expect(created.config).toBeNull();
      // `credentials` is redacted from every response shape (see Slice 9).
      expect(created.credentials).toBeUndefined();
      // Connectors with no `toPublicAccountInfo` get the empty default.
      expect(created.accountInfo).toEqual({ identity: null, metadata: {} });
    });

    it("should create an instance with config and credentials but redact credentials from the response", async () => {
      const def = createConnectorDefinition();
      const orgId = callerOrgId;

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const res = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: orgId,
          name: "Configured Instance",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
          config: { endpoint: "https://api.example.com" },
          credentials: { apiKey: "secret-key-123" },
        });

      expect(res.status).toBe(201);
      const created = res.body.payload.connectorInstance;
      expect(created.config).toEqual({ endpoint: "https://api.example.com" });
      // Credentials must NEVER be returned over the wire — the API redacts
      // them. Deep-scan the body so a future regression slipping the field
      // through any nested object fails this test.
      expect(JSON.stringify(res.body)).not.toContain("secret-key-123");
      expect(created.credentials).toBeUndefined();
      // The unrecognized slug has no adapter — accountInfo defaults to empty.
      expect(created.accountInfo).toEqual({ identity: null, metadata: {} });
    });

    it("created instance should be retrievable via GET", async () => {
      const def = createConnectorDefinition();
      // #630: the caller (owner) must belong to the org so the GET-back resolves
      // metadata and passes the object read (`* *`).
      const orgId = callerOrgId;

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      const createRes = await request(app)
        .post("/api/connector-instances")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorDefinitionId: def.id,
          organizationId: orgId,
          name: "Retrievable Instance",
          status: "active",
          enabledCapabilityFlags: { read: true, write: false, sync: false },
        });

      const id = createRes.body.payload.connectorInstance.id;

      const getRes = await request(app)
        .get(`/api/connector-instances/${id}`)
        .set("Authorization", "Bearer test-token");

      expect(getRes.status).toBe(200);
      expect(getRes.body.payload.connectorInstance.id).toBe(id);
      expect(getRes.body.payload.connectorInstance.name).toBe(
        "Retrievable Instance"
      );
    });

    it("surfaces accountInfo.identity for google-sheets instances and never leaks credentials", async () => {
      const organizationId = callerOrgId;
      const def = createConnectorDefinition({ slug: "google-sheets" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);

      // Insert a row directly with already-encrypted credentials, mirroring
      // what the OAuth callback writes. The repository decrypts on read; the
      // serializer projects it to accountInfo.identity = email.
      const { encryptCredentials } =
        await import("../../../utils/crypto.util.js");
      const credentialsBlob = encryptCredentials({
        refresh_token: "1//super-secret-refresh-token",
        scopes: ["https://www.googleapis.com/auth/drive.file"],
        googleAccountEmail: "alice@example.com",
      });
      const instanceId = generateId();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(
          createConnectorInstance(def.id, organizationId, {
            id: instanceId,
            status: "pending",
            credentials: credentialsBlob,
          }) as never
        );

      const res = await request(app)
        .get(`/api/connector-instances/${instanceId}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      const body = res.body.payload.connectorInstance;
      expect(body.accountInfo).toEqual({
        identity: "alice@example.com",
        metadata: {},
      });
      expect(body.credentials).toBeUndefined();
      // Deep-scan: refresh_token must not appear anywhere in the response.
      expect(JSON.stringify(res.body)).not.toContain(
        "super-secret-refresh-token"
      );
    });
  });

  // ── POST /api/connector-instances/:id/sync ───────────────────────

  describe("POST /api/connector-instances/:id/sync", () => {
    /** Build a minimal-but-valid `LayoutPlan` for the gsheets-style sync gate. */
    function makeSyncPlan(opts: {
      identityKind?: "column" | "rowPosition";
    }): Record<string, unknown> {
      const identity =
        opts.identityKind === "rowPosition"
          ? { kind: "rowPosition", confidence: 0.3 }
          : {
              kind: "column",
              sourceLocator: {
                kind: "column",
                sheet: "Sheet1",
                col: 1,
              },
              confidence: 0.9,
            };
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
            identityStrategy: identity,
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

    async function seedSyncFixture(opts: {
      identityKind?: "column" | "rowPosition";
      withPlan?: boolean;
    }) {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ slug: "google-sheets" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId, {
        config: { spreadsheetId: "1abc", title: "x" },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);

      if (opts.withPlan !== false) {
        await (db as ReturnType<typeof drizzle>)
          .insert(schema.connectorInstanceLayoutPlans)
          .values({
            id: generateId(),
            connectorInstanceId: inst.id,
            planVersion: "1.0.0",
            revisionTag: null,
            plan: makeSyncPlan({ identityKind: opts.identityKind }),
            interpretationTrace: null,
            supersededBy: null,
            created: now,
            createdBy: "SYSTEM_TEST",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never);
      }

      return { organizationId, instanceId: inst.id, definitionId: def.id };
    }

    it("returns 404 when the instance does not exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post(`/api/connector-instances/${generateId()}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    // #772: file upload has no adapter. That is "can't sync", not a 500.
    it("returns 400 SYNC_NOT_SUPPORTED for a connector type with no adapter", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ slug: "file-upload" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);

      const res = await request(app)
        .post(`/api/connector-instances/${inst.id}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.SYNC_NOT_SUPPORTED);
      expect(res.body.message).toBe(
        'Connector type "file-upload" does not support sync'
      );
      const jobRows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.organizationId, organizationId));
      expect(jobRows).toHaveLength(0);
    });

    it("returns 404 when the instance has no committed plan", async () => {
      const { instanceId } = await seedSyncFixture({ withPlan: false });

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_NOT_FOUND);
    });

    it("accepts a sync request when the plan uses rowPosition identity (advisory, not blocking)", async () => {
      // `rowPosition` regions sync correctly but produce reap-and-recreate
      // deltas. The eligibility gate dropped the hard refusal in Phase B
      // of `RECORD_IDENTITY_REVIEW.spec.md`; the UI now renders a
      // non-blocking banner from `identityWarnings` instead.
      const { instanceId } = await seedSyncFixture({
        identityKind: "rowPosition",
      });

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(202);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.payload.jobId).toBe("string");
    });

    it("returns 202 + jobId and persists a pending connector_sync job", async () => {
      const { instanceId, organizationId } = await seedSyncFixture({});

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(202);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.payload.jobId).toBe("string");

      const [jobRow] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.id, res.body.payload.jobId));
      expect(jobRow).toBeDefined();
      expect(jobRow!.type).toBe("connector_sync");
      expect(jobRow!.organizationId).toBe(organizationId);
      const meta = jobRow!.metadata as Record<string, unknown>;
      expect(meta.connectorInstanceId).toBe(instanceId);
    });

    // #775: the route takes no body. An unknown key is refused by name, not
    // silently ignored.
    it("returns 400 naming an unknown body key and enqueues nothing", async () => {
      const { instanceId, organizationId } = await seedSyncFixture({});

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token")
        .send({ force: true, slug: "file-upload" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_INVALID_PAYLOAD);
      expect(res.body.message).toContain("force");

      const jobs = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.organizationId, organizationId));
      expect(jobs).toHaveLength(0);
    });

    it("answers 404 for an unknown instance whatever the body", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post(`/api/connector-instances/${generateId()}/sync`)
        .set("Authorization", "Bearer test-token")
        .send({ force: true });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("refuses a form-encoded body with 415 and enqueues nothing", async () => {
      const { instanceId, organizationId } = await seedSyncFixture({});

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token")
        .type("form")
        .send("force=true");

      expect(res.status).toBe(415);
      expect(res.body.code).toBe(ApiCode.REQUEST_UNSUPPORTED_MEDIA_TYPE);
      const jobs = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eqRaw(schema.jobs.organizationId, organizationId));
      expect(jobs).toHaveLength(0);
    });

    it("accepts an empty JSON object body", async () => {
      const { instanceId } = await seedSyncFixture({});

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(202);
      expect(typeof res.body.payload.jobId).toBe("string");
    });

    it("returns 409 SYNC_ALREADY_RUNNING when a sync is already in flight", async () => {
      const { instanceId, organizationId } = await seedSyncFixture({});

      // Seed an in-flight job directly so we don't race the queue.
      const inFlightJobId = generateId();
      await (db as ReturnType<typeof drizzle>).insert(schema.jobs).values({
        id: inFlightJobId,
        organizationId,
        type: "connector_sync",
        status: "active",
        progress: 50,
        metadata: { connectorInstanceId: instanceId, organizationId },
        result: null,
        error: null,
        startedAt: now,
        completedAt: null,
        bullJobId: null,
        attempts: 1,
        maxAttempts: 3,
        lockScopes: [`instance:${instanceId}`],
        created: now,
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.SYNC_ALREADY_RUNNING);
      expect(res.body.details?.jobId).toBe(inFlightJobId);
    });

    it("#769: a sync that wins a race past the pre-check still reads as SYNC_ALREADY_RUNNING", async () => {
      const { instanceId, organizationId } = await seedSyncFixture({});
      const inFlightJobId = generateId();
      await (db as ReturnType<typeof drizzle>).insert(schema.jobs).values({
        id: inFlightJobId,
        organizationId,
        type: "connector_sync",
        status: "pending",
        progress: 0,
        metadata: { connectorInstanceId: instanceId, organizationId },
        attempts: 0,
        maxAttempts: 3,
        lockScopes: [`instance:${instanceId}`],
        created: now,
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      // Two clicks: this request's pre-check ran before the other committed,
      // so only the exclusive enqueue sees it.
      const { SyncService } = await import("../../../services/sync.service.js");
      const spy = jest
        .spyOn(SyncService, "assertNoActiveSyncJob")
        .mockResolvedValueOnce(undefined);

      const res = await request(app)
        .post(`/api/connector-instances/${instanceId}/sync`)
        .set("Authorization", "Bearer test-token");
      spy.mockRestore();

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.SYNC_ALREADY_RUNNING);
      expect(res.body.details?.jobId).toBe(inFlightJobId);
    });
  });

  // ── Entity-lock convention (CLAUDE.md §"Async Job State") ────────

  describe("ENTITY_LOCKED_BY_JOB", () => {
    /**
     * Seed a fresh connector instance with its organization, then
     * insert a non-terminal job whose metadata locks that instance.
     * Mirrors the synchronous shape of a running `layout_plan_commit`
     * or `connector_sync` without going through the worker.
     */
    async function seedLockedInstance(
      jobType: "layout_plan_commit" | "connector_sync" = "layout_plan_commit",
      jobStatus: "pending" | "active" = "active"
    ) {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);
      const jobId = generateId();
      await (db as ReturnType<typeof drizzle>).insert(schema.jobs).values({
        id: jobId,
        organizationId,
        type: jobType,
        status: jobStatus,
        progress: 0,
        metadata: { connectorInstanceId: instance.id, organizationId },
        result: null,
        error: null,
        startedAt: now,
        completedAt: null,
        bullJobId: null,
        attempts: 0,
        maxAttempts: 3,
        // #769: both seeded types lock the whole connector.
        lockScopes: [`instance:${instance.id}`],
        created: now,
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      return { instanceId: instance.id, organizationId, jobId };
    }

    it("DELETE returns 409 ENTITY_LOCKED_BY_JOB while a layout_plan_commit job is in flight", async () => {
      const { instanceId, jobId } = await seedLockedInstance();
      const res = await request(app)
        .delete(`/api/connector-instances/${instanceId}`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
      expect(res.body.details?.runningJobs).toEqual([
        expect.objectContaining({
          id: jobId,
          type: "layout_plan_commit",
          status: "active",
        }),
      ]);
    });

    it("PATCH returns 409 ENTITY_LOCKED_BY_JOB while a connector_sync job is in flight", async () => {
      const { instanceId } = await seedLockedInstance("connector_sync");
      const res = await request(app)
        .patch(`/api/connector-instances/${instanceId}`)
        .set("Authorization", "Bearer test-token")
        .send({ name: "Renamed mid-sync" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
    });

    // POST /sync's lock behavior is covered by the existing
    // "returns 409 SYNC_ALREADY_RUNNING" test in the sync describe
    // block (the sync route runs `assertNoActiveSyncJob` ahead of the
    // generic lock so the response carries the in-flight jobId for
    // the UI's latch-on path). The
    // layout_plan_commit-blocks-sync case isn't covered at the route
    // level here because it requires a sync-eligible plan fixture; the
    // sync goes through `JobLockService.enqueueExclusive`, whose conflict
    // cases are in job-lock.integration.test.ts (#769).

    it("releases the lock when the job completes — DELETE succeeds again", async () => {
      const { instanceId, jobId } = await seedLockedInstance();
      // Worker finishes — terminal status releases the lock.
      await (db as ReturnType<typeof drizzle>)
        .update(schema.jobs)
        .set({ status: "completed", completedAt: now })
        .where(eqRaw(schema.jobs.id, jobId));

      const res = await request(app)
        .delete(`/api/connector-instances/${instanceId}`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);
    });

    it("GET /running-jobs returns the locking jobs as a trimmed summary", async () => {
      const { instanceId, jobId } = await seedLockedInstance();
      const res = await request(app)
        .get(`/api/connector-instances/${instanceId}/running-jobs`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);
      expect(res.body.payload.runningJobs).toEqual([
        expect.objectContaining({
          id: jobId,
          type: "layout_plan_commit",
          status: "active",
        }),
      ]);
      // No heavy job columns leak through.
      expect(res.body.payload.runningJobs[0]).not.toHaveProperty("metadata");
      expect(res.body.payload.runningJobs[0]).not.toHaveProperty("result");
    });

    it("GET /running-jobs returns empty when no job locks the instance", async () => {
      const { organizationId: orgId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const instance = createConnectorInstance(def.id, orgId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(instance as never);
      const res = await request(app)
        .get(`/api/connector-instances/${instance.id}/running-jobs`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);
      expect(res.body.payload.runningJobs).toEqual([]);
    });
  });

  // ── GET /api/connector-instances/:id (syncEligible field) ────────

  describe("GET /api/connector-instances/:id syncEligible", () => {
    function makePlanWithIdentity(
      identityKind: "column" | "rowPosition"
    ): Record<string, unknown> {
      const identity =
        identityKind === "rowPosition"
          ? { kind: "rowPosition", confidence: 0.3 }
          : {
              kind: "column",
              sourceLocator: {
                kind: "column",
                sheet: "Sheet1",
                col: 1,
              },
              confidence: 0.9,
            };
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
            identityStrategy: identity,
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

    it("is true when the plan uses column identity (sync-capable connector)", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ slug: "google-sheets" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.connectorInstanceLayoutPlans)
        .values({
          id: generateId(),
          connectorInstanceId: inst.id,
          planVersion: "1.0.0",
          revisionTag: null,
          plan: makePlanWithIdentity("column"),
          interpretationTrace: null,
          supersededBy: null,
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);

      const res = await request(app)
        .get(`/api/connector-instances/${inst.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstance.syncEligible).toBe(true);
    });

    it("stays true when the plan uses rowPosition identity (advisory, not blocking)", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ slug: "google-sheets" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.connectorInstanceLayoutPlans)
        .values({
          id: generateId(),
          connectorInstanceId: inst.id,
          planVersion: "1.0.0",
          revisionTag: null,
          plan: makePlanWithIdentity("rowPosition"),
          interpretationTrace: null,
          supersededBy: null,
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);

      const res = await request(app)
        .get(`/api/connector-instances/${inst.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstance.syncEligible).toBe(true);
      expect(res.body.payload.connectorInstance.identityWarnings).toEqual([
        { regionId: "r1" },
      ]);
    });

    it("is false when the instance has no committed plan", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({ slug: "google-sheets" });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);

      const res = await request(app)
        .get(`/api/connector-instances/${inst.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstance.syncEligible).toBe(false);
    });

    it("is undefined for connectors without sync capability (skips plan lookup)", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const def = createConnectorDefinition({
        slug: `nosync-${generateId()}`,
        capabilityFlags: { sync: false, read: true, write: false },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);

      const res = await request(app)
        .get(`/api/connector-instances/${inst.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorInstance.syncEligible).toBeUndefined();
    });
  });
});
