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
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  jobLockScopes,
  lockScopeKey,
  type JobType,
} from "@portalai/core/models";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
  createUser,
  createOrganizationUser,
  denyForUser,
} from "../utils/application.util.js";
import { seedCuratedViewWithDependents } from "../utils/seed-populated-org.util.js";

const AUTH0_ID = "auth0|ci-test-user";
const MEMBER_SUB = "auth0|ci-ce-member";
// Mutable so a single request can act as the owner or a plain member (#599).
let currentSub = AUTH0_ID;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: currentSub } } as never;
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
const { JobsService } = await import("../../../services/jobs.service.js");

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  fieldMappings,
  columnDefinitions,
  entityRecords,
  entityTagAssignments,
  entityTags,
  entityGroups,
  entityGroupMembers,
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

function createConnEntity(
  organizationId: string,
  connectorInstanceId: string,
  overrides?: Partial<Record<string, unknown>>
) {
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
    ...overrides,
  };
}

/** Seed a connector definition + instance and return their IDs. */
async function seedConnectorInstance(
  db: ReturnType<typeof drizzle>,
  organizationId: string,
  instanceOverrides?: Partial<Record<string, unknown>>
) {
  const def = createConnectorDefinition();
  await db.insert(connectorDefinitions).values(def as never);
  const instance = createConnectorInstance(
    def.id,
    organizationId,
    instanceOverrides
  );
  await db.insert(connectorInstances).values(instance as never);
  return { connectorDefinitionId: def.id, connectorInstanceId: instance.id };
}

function createColumnDefinition(
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    key: `col_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label: "Test Column",
    type: "string",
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
    ...overrides,
  };
}

function createFieldMapping(
  organizationId: string,
  connectorEntityId: string,
  columnDefinitionId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    columnDefinitionId,
    sourceField: `source_${generateId().replace(/-/g, "").slice(0, 8)}`,
    isPrimaryKey: false,
    normalizedKey: "source_field",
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
    ...overrides,
  };
}

describe("Connector Entity Router", () => {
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
    currentSub = AUTH0_ID;
    await connection.end();
  });

  describe("GET /api/connector-entities", () => {
    it("should return an empty list when no entities exist", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.connectorEntities).toEqual([]);
      expect(res.body.payload.total).toBe(0);
    });

    it("should return paginated connector entities", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      for (let i = 0; i < 3; i++) {
        await (db as ReturnType<typeof drizzle>)
          .insert(connectorEntities)
          .values(
            createConnEntity(organizationId, connectorInstanceId, {
              label: `Entity ${i}`,
            }) as never
          );
      }

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&limit=2&offset=0`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(2);
      expect(res.body.payload.total).toBe(3);
    });

    it("#599: RBAC-gates raw entity reads — owner sees all, a member sees none", async () => {
      const dbT = db as ReturnType<typeof drizzle>;
      const { userId: ownerId, organizationId } = await seedUserAndOrg(
        dbT,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        dbT,
        organizationId
      );
      // Owned by a real admin user (not the system sentinel) — members read
      // their own + system-provisioned rows, so this stays invisible to them.
      await dbT.insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          label: "Admin-provisioned",
          createdBy: ownerId,
        }) as never
      );
      // A plain member of the same org — MemberAccess only, no `*`.
      const member = createUser(MEMBER_SUB);
      await dbT.insert(schema.users).values(member as never);
      await dbT.insert(schema.organizationUsers).values(
        createOrganizationUser(organizationId, member.id, {
          role: "member",
        }) as never
      );

      const url = `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}`;

      currentSub = AUTH0_ID;
      const ownerRes = await request(app)
        .get(url)
        .set("Authorization", "Bearer test-token");
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.payload.connectorEntities.length).toBeGreaterThan(0);

      // The member did not create the entity, so the RBAC visibility filter
      // (entity.createdBy) excludes it — the raw-API bypass is closed (#599).
      currentSub = MEMBER_SUB;
      const memberRes = await request(app)
        .get(url)
        .set("Authorization", "Bearer test-token");
      expect(memberRes.status).toBe(200);
      expect(memberRes.body.payload.connectorEntities).toHaveLength(0);
    });

    it("should scope results to the requested connector instance", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId: instA } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      const { connectorInstanceId: instB } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values([
          createConnEntity(organizationId, instA, {
            label: "Instance A Entity",
          }),
          createConnEntity(organizationId, instB, {
            label: "Instance B Entity",
          }),
        ] as never);

      const res = await request(app)
        .get(`/api/connector-entities?connectorInstanceIds=${instA}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      expect(res.body.payload.connectorEntities[0].label).toBe(
        "Instance A Entity"
      );
    });

    it("returns each entity with its owning connectorInstance when include=connectorInstance (C2)", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId,
        { name: "CRM Export" }
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        key: "contacts",
        label: "Contacts",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const res = await request(app)
        .get("/api/connector-entities?include=connectorInstance")
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      const returned = res.body.payload.connectorEntities[0];
      expect(returned.connectorInstance).toBeDefined();
      expect(returned.connectorInstance.id).toBe(connectorInstanceId);
      expect(returned.connectorInstance.name).toBe("CRM Export");
    });

    it("should return nested fieldMappings with columnDefinition when include=fieldMappings", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        label: "Entity With Mappings",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const colDef = createColumnDefinition(organizationId, {
        label: "First Name",
        key: `col_${generateId().replace(/-/g, "").slice(0, 8)}`,
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(columnDefinitions)
        .values(colDef as never);

      const mapping = createFieldMapping(organizationId, entity.id, colDef.id, {
        sourceField: "first_name",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(fieldMappings)
        .values(mapping as never);

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&include=fieldMappings`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);

      const returnedEntity = res.body.payload.connectorEntities[0];
      expect(returnedEntity.fieldMappings).toBeDefined();
      expect(returnedEntity.fieldMappings).toHaveLength(1);
      expect(returnedEntity.fieldMappings[0].sourceField).toBe("first_name");
      expect(returnedEntity.fieldMappings[0].columnDefinition).toBeDefined();
      expect(returnedEntity.fieldMappings[0].columnDefinition.id).toBe(
        colDef.id
      );
      expect(returnedEntity.fieldMappings[0].columnDefinition.label).toBe(
        "First Name"
      );
    });

    it("should return flat data without fieldMappings key when include is not set", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        label: "Flat Entity",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const colDef = createColumnDefinition(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(columnDefinitions)
        .values(colDef as never);

      const mapping = createFieldMapping(organizationId, entity.id, colDef.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(fieldMappings)
        .values(mapping as never);

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      expect(res.body.payload.connectorEntities[0]).not.toHaveProperty(
        "fieldMappings"
      );
    });

    it("should filter entities by search matching label", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values([
          createConnEntity(organizationId, connectorInstanceId, {
            key: "contacts",
            label: "Contacts",
          }),
          createConnEntity(organizationId, connectorInstanceId, {
            key: "deals",
            label: "Deals",
          }),
          createConnEntity(organizationId, connectorInstanceId, {
            key: "accounts",
            label: "Accounts",
          }),
        ] as never);

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&search=deal`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      expect(res.body.payload.connectorEntities[0].label).toBe("Deals");
      expect(res.body.payload.total).toBe(1);
    });

    it("should filter entities by search matching key", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values([
          createConnEntity(organizationId, connectorInstanceId, {
            key: "contacts",
            label: "People",
          }),
          createConnEntity(organizationId, connectorInstanceId, {
            key: "deals",
            label: "Opportunities",
          }),
        ] as never);

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&search=contacts`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      expect(res.body.payload.connectorEntities[0].key).toBe("contacts");
      expect(res.body.payload.total).toBe(1);
    });

    it("should be case-insensitive when filtering by search", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "contacts",
          label: "Contacts",
        }) as never
      );

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&search=CONTACTS`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);
      expect(res.body.payload.total).toBe(1);
    });

    it("should return no results when search does not match any entity", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "contacts",
          label: "Contacts",
        }) as never
      );

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&search=zzzznotfound`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(0);
      expect(res.body.payload.total).toBe(0);
    });

    it("should exclude soft-deleted field mappings from include=fieldMappings", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        label: "Entity With Deleted Mapping",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const colDefA = createColumnDefinition(organizationId, {
        label: "Active Col",
      });
      const colDefB = createColumnDefinition(organizationId, {
        label: "Deleted Col",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(columnDefinitions)
        .values([colDefA, colDefB] as never);

      const activeMapping = createFieldMapping(
        organizationId,
        entity.id,
        colDefA.id,
        { sourceField: "active_field" }
      );
      const deletedMapping = createFieldMapping(
        organizationId,
        entity.id,
        colDefB.id,
        {
          sourceField: "deleted_field",
          deleted: now,
          deletedBy: "SYSTEM_TEST",
        }
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(fieldMappings)
        .values([activeMapping, deletedMapping] as never);

      const res = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}&include=fieldMappings`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntities).toHaveLength(1);

      const returnedEntity = res.body.payload.connectorEntities[0];
      expect(returnedEntity.fieldMappings).toHaveLength(1);
      expect(returnedEntity.fieldMappings[0].sourceField).toBe("active_field");
    });
  });

  describe("GET /api/connector-entities/:id", () => {
    it("should return 404 when entity does not exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .get(`/api/connector-entities/${generateId()}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });

    it("should return a connector entity by id", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        label: "My Entity",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const res = await request(app)
        .get(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.connectorEntity.id).toBe(entity.id);
      expect(res.body.payload.connectorEntity.label).toBe("My Entity");
    });

    it("should not return soft-deleted entities", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const entity = createConnEntity(organizationId, connectorInstanceId, {
        deleted: now,
        deletedBy: "SYSTEM_TEST",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const res = await request(app)
        .get(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/connector-entities", () => {
    it("should return 400 for invalid payload", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD);
      // #745: the message names the field; details carry the issues.
      expect(res.body.message).toMatch(
        /^Invalid connector entity payload: connectorInstanceId: /
      );
      expect(res.body.details.issues[0].path).toEqual(["connectorInstanceId"]);
    });

    it("should return 400 for invalid key format", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId: generateId(),
          key: "Invalid Key",
          label: "Test",
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid connector entity payload: key: /
      );
      expect(res.body.details.issues[0].path).toEqual(["key"]);
    });

    it("should return 404 when connector instance does not exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId: generateId(),
          key: "accounts",
          label: "Accounts",
        });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
    });

    it("should create a connector entity successfully", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId,
          key: "contacts",
          label: "Contacts",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      const created = res.body.payload.connectorEntity;
      expect(created.key).toBe("contacts");
      expect(created.label).toBe("Contacts");
      expect(created.connectorInstanceId).toBe(connectorInstanceId);
    });

    it("created entity should be retrievable via GET", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const createRes = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId,
          key: "deals",
          label: "Deals",
        });

      const id = createRes.body.payload.connectorEntity.id;

      const getRes = await request(app)
        .get(`/api/connector-entities/${id}`)
        .set("Authorization", "Bearer test-token");

      expect(getRes.status).toBe(200);
      expect(getRes.body.payload.connectorEntity.id).toBe(id);
      expect(getRes.body.payload.connectorEntity.key).toBe("deals");
    });

    // Case 25 — wide-table reconciler triggers on connector-entity create
    it("creating an entity provisions the empty `er__<id>` wide table", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );

      const createRes = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId,
          key: "leads",
          label: "Leads",
        });

      expect(createRes.status).toBe(201);
      const newId = createRes.body.payload.connectorEntity.id;

      const cols = await (db as ReturnType<typeof drizzle>).execute<{
        column_name: string;
      }>(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'er__${newId}'` as any
      );
      const colNames = new Set(
        (cols as unknown as { column_name: string }[]).map((r) => r.column_name)
      );
      expect(colNames).toEqual(
        new Set([
          "entity_record_id",
          "organization_id",
          "synced_at",
          "is_valid",
          "source_id",
        ])
      );
    });
  });

  describe("POST /api/connector-entities — a key already in use (#1484)", () => {
    it("answers 409 naming the connector that holds the key, and writes nothing", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const holder = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId,
        { name: "CRM export" }
      );
      const target = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, holder.connectorInstanceId, {
          key: "customers",
        }) as never
      );

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({
          connectorInstanceId: target.connectorInstanceId,
          key: "customers",
          label: "Customers",
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT);
      expect(res.body.message).toBe(
        'The key "customers" is already used by an entity on the connector "CRM export". Choose another key.'
      );
      expect(res.body.details).toEqual({
        key: "customers",
        conflictingConnectorInstanceId: holder.connectorInstanceId,
        conflictingConnectorName: "CRM export",
      });
      const onTarget = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(connectorEntities)
        .where(
          eq(connectorEntities.connectorInstanceId, target.connectorInstanceId)
        );
      expect(onTarget).toHaveLength(0);
    });

    it("answers 409 when the key is held on the same connector", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "customers",
        }) as never
      );

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId, key: "customers", label: "Customers" });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT);
      expect(res.body.details.conflictingConnectorInstanceId).toBe(
        connectorInstanceId
      );
    });

    it("lets a deleted entity's key be used again", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "customers",
          deleted: now,
          deletedBy: "SYSTEM_TEST",
        }) as never
      );

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId, key: "customers", label: "Customers" });

      expect(res.status).toBe(201);
    });

    it("allows a key another organization uses", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      const other = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        "auth0|ci-dup-other"
      );
      const otherInst = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        other.organizationId
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(
          createConnEntity(
            other.organizationId,
            otherInst.connectorInstanceId,
            { key: "customers" }
          ) as never
        );

      const res = await request(app)
        .post("/api/connector-entities")
        .set("Authorization", "Bearer test-token")
        .send({ connectorInstanceId, key: "customers", label: "Customers" });

      expect(res.status).toBe(201);
    });
  });

  describe("POST /api/connector-entities/keys-in-use (#1480)", () => {
    it("returns the keys in use in the caller's organization, with their connector's name", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "sheet1",
        }) as never
      );
      // Another organization's entity with the same key is not reported.
      const other = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        "auth0|ci-keys-other"
      );
      const otherInst = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        other.organizationId
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(
          createConnEntity(
            other.organizationId,
            otherInst.connectorInstanceId,
            { key: "orders" }
          ) as never
        );

      const res = await request(app)
        .post("/api/connector-entities/keys-in-use")
        .set("Authorization", "Bearer test-token")
        .send({ keys: ["sheet1", "orders", "free_key"] });

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        inUse: [
          {
            key: "sheet1",
            connectorInstanceId,
            connectorName: "Test Instance",
          },
        ],
      });
    });

    it("refuses a caller who may not create connectors", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      await denyForUser(db as ReturnType<typeof drizzle>, {
        organizationId,
        userId,
        verb: "write",
        resourceType: "connector_instance",
      });

      const res = await request(app)
        .post("/api/connector-entities/keys-in-use")
        .set("Authorization", "Bearer test-token")
        .send({ keys: ["sheet1"] });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    });

    it("answers a malformed body with 400", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/connector-entities/keys-in-use")
        .set("Authorization", "Bearer test-token")
        .send({ keys: ["Not A Key"] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD);
    });

    it("returns no entity id, label or record", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const { connectorInstanceId } = await seedConnectorInstance(
        db as ReturnType<typeof drizzle>,
        organizationId
      );
      await (db as ReturnType<typeof drizzle>).insert(connectorEntities).values(
        createConnEntity(organizationId, connectorInstanceId, {
          key: "contacts",
        }) as never
      );

      const res = await request(app)
        .post("/api/connector-entities/keys-in-use")
        .set("Authorization", "Bearer test-token")
        .send({ keys: ["contacts"] });

      expect(res.status).toBe(200);
      expect(Object.keys(res.body.payload.inUse[0]).sort()).toEqual([
        "connectorInstanceId",
        "connectorName",
        "key",
      ]);
    });
  });

  describe("DELETE /api/connector-entities/:id", () => {
    it("should return 404 when entity does not exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .delete(`/api/connector-entities/${generateId()}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });

    it("should soft-delete a connector entity", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      // Use a write-enabled definition so the delete guard passes
      const def = createConnectorDefinition({
        capabilityFlags: { sync: true, read: true, write: true },
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(def as never);
      const inst = createConnectorInstance(def.id, organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(inst as never);

      const entity = createConnEntity(organizationId, inst.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorEntities)
        .values(entity as never);

      const deleteRes = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.payload.id).toBe(entity.id);

      // Should not be retrievable after deletion
      const getRes = await request(app)
        .get(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(getRes.status).toBe(404);
    });
  });
});

// ═══════════════════════════════════════════════════════════════════
// Phase 4: Entity Delete with Guards & Impact
// ═══════════════════════════════════════════════════════════════════

describe("Connector Entity Router — Delete with Guards & Impact", () => {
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
    currentSub = AUTH0_ID;
    await connection.end();
  });

  /** Seed a chain with configurable capability flags and optionally related data. */
  async function seedWithCapabilities(opts: {
    definitionWrite: boolean;
    enabledCapabilityFlags?: { write?: boolean; read?: boolean } | null;
  }) {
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

    return {
      userId,
      organizationId,
      connectorInstanceId: inst.id,
      connectorDefinitionId: def.id,
      entity,
    };
  }

  /** #802: a curated view over the entity, attached to a fresh station, with
   *  a resource grant. */
  async function seedViewOnStation(
    organizationId: string,
    connectorEntityId: string,
    fieldMappingId: string,
    granteeUserId: string
  ) {
    const station = {
      id: generateId(),
      organizationId,
      name: `station-${generateId().slice(0, 8)}`,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(schema.stations).values(station as never);
    const viewId = await seedCuratedViewWithDependents(
      db as ReturnType<typeof drizzle>,
      {
        organizationId,
        connectorEntityId,
        fieldMappingId,
        stationId: station.id,
        granteeUserId,
        key: `view_${generateId().slice(0, 8)}`,
      }
    );
    return { viewId, stationId: station.id };
  }

  /** Seed related child data for an entity (records, mappings, tags, group members). */
  async function seedRelatedData(organizationId: string, entityId: string) {
    // Column definition + field mapping
    const colDef = createColumnDefinition(organizationId);
    await db.insert(columnDefinitions).values(colDef as never);

    const mapping = createFieldMapping(organizationId, entityId, colDef.id);
    await db.insert(fieldMappings).values(mapping as never);

    const record = {
      id: generateId(),
      organizationId,
      connectorEntityId: entityId,
      data: { name: "Alice" },
      normalizedData: { name: "Alice" },
      sourceId: `src-${generateId().slice(0, 8)}`,
      checksum: "abc123",
      syncedAt: now,
      validationErrors: null,
      isValid: true,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(entityRecords).values(record as never);

    // Entity tag + assignment
    const tag = {
      id: generateId(),
      organizationId,
      name: `tag-${generateId().slice(0, 8)}`,
      color: "#000000",
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(entityTags).values(tag as never);

    const tagAssignment = {
      id: generateId(),
      organizationId,
      connectorEntityId: entityId,
      entityTagId: tag.id,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(entityTagAssignments).values(tagAssignment as never);

    // Entity group + member
    const group = {
      id: generateId(),
      organizationId,
      name: `group-${generateId().slice(0, 8)}`,
      description: null,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(entityGroups).values(group as never);

    const member = {
      id: generateId(),
      organizationId,
      entityGroupId: group.id,
      connectorEntityId: entityId,
      linkFieldMappingId: mapping.id,
      isPrimary: false,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await db.insert(entityGroupMembers).values(member as never);

    return { colDef, mapping, record, tag, tagAssignment, group, member };
  }

  describe("DELETE /api/connector-entities/:id (with guards)", () => {
    it("should return 422 CONNECTOR_INSTANCE_WRITE_DISABLED when instance lacks write capability", async () => {
      const { entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: false },
      });

      const res = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("should return 422 ENTITY_HAS_EXTERNAL_REFERENCES when other entities reference it via refEntityKey", async () => {
      const { organizationId, connectorInstanceId, entity } =
        await seedWithCapabilities({
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      // Create another entity with a field mapping that references the first entity's key
      const otherEntity = createConnEntity(organizationId, connectorInstanceId);
      await db.insert(connectorEntities).values(otherEntity as never);

      const colDef = createColumnDefinition(organizationId, {
        type: "reference",
      });
      await db.insert(columnDefinitions).values(colDef as never);

      const refMapping = createFieldMapping(
        organizationId,
        otherEntity.id,
        colDef.id,
        {
          refEntityKey: entity.key,
        }
      );
      await db.insert(fieldMappings).values(refMapping as never);

      const res = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.ENTITY_HAS_EXTERNAL_REFERENCES);
    });

    it("should succeed and cascade soft-delete to records, field mappings, tag assignments, and group members", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      await seedRelatedData(organizationId, entity.id);

      const res = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.id).toBe(entity.id);
      // #802: records go off-request; the response names the job instead.
      expect(res.body.payload.cascaded).not.toHaveProperty("entityRecords");
      expect(res.body.payload.recordsJobId).toEqual(expect.any(String));
      expect(res.body.payload.cascaded.fieldMappings).toBe(1);
      expect(res.body.payload.cascaded.entityTagAssignments).toBe(1);
      expect(res.body.payload.cascaded.entityGroupMembers).toBe(1);
      expect(res.body.payload.cascaded.curatedViews).toBe(0);
    });

    it("#802: deletes the entity's curated views and detaches them from stations", async () => {
      const { userId, organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });
      const { mapping } = await seedRelatedData(organizationId, entity.id);
      const viewId = await seedViewOnStation(
        organizationId,
        entity.id,
        mapping.id,
        userId
      );

      const res = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.cascaded.curatedViews).toBe(1);

      // The view is gone — 404, not the 500 an orphaned view answered.
      const viewRes = await request(app)
        .get(`/api/curated-views/${viewId.viewId}`)
        .set("Authorization", "Bearer test-token");
      expect(viewRes.status).toBe(404);

      // …and the station no longer lists it.
      const stationRes = await request(app)
        .get(`/api/curated-views?stationId=${viewId.stationId}`)
        .set("Authorization", "Bearer test-token");
      expect(stationRes.status).toBe(200);
      expect(stationRes.body.payload.curatedViews).toHaveLength(0);

      // No grant outlives the view.
      const grants = await db
        .select()
        .from(schema.permissionGrants)
        .where(eq(schema.permissionGrants.organizationId, organizationId));
      expect(
        grants.filter(
          (g) =>
            g.resourceId === viewId.viewId || g.conditionParam === viewId.viewId
        )
      ).toHaveLength(0);
    });

    it("#802: tombstones the children in the request and leaves the records to an entity_data_delete job", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const related = await seedRelatedData(organizationId, entity.id);

      const res = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(200);

      // The record is still live — no worker runs in this process — and the
      // job that will delete it is queued with the entity.
      const [recordBefore] = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, related.record.id));
      expect(recordBefore.deleted).toBeNull();
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, res.body.payload.recordsJobId));
      expect(job.type).toBe("entity_data_delete");
      expect(job.metadata).toMatchObject({
        organizationId,
        connectorEntityIds: [entity.id],
        connectorInstanceId: null,
      });

      // Running that job deletes the record.
      await entityDataDeleteProcessor({
        data: { jobId: job.id, type: job.type, ...job.metadata },
        updateProgress: async () => {},
      } as never);
      const [recordRows] = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, related.record.id));
      expect(recordRows.deleted).not.toBeNull();

      const [mappingRows] = await db
        .select()
        .from(fieldMappings)
        .where(eq(fieldMappings.id, related.mapping.id));
      expect(mappingRows.deleted).not.toBeNull();

      const [tagAssignmentRows] = await db
        .select()
        .from(entityTagAssignments)
        .where(eq(entityTagAssignments.id, related.tagAssignment.id));
      expect(tagAssignmentRows.deleted).not.toBeNull();

      const [memberRows] = await db
        .select()
        .from(entityGroupMembers)
        .where(eq(entityGroupMembers.id, related.member.id));
      expect(memberRows.deleted).not.toBeNull();
    });

    it("#802: while the records job is pending, no write reaches the entity's records", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });
      const related = await seedRelatedData(organizationId, entity.id);

      const del = await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");
      expect(del.status).toBe(200);

      const base = `/api/connector-entities/${entity.id}/records`;
      const writes = [
        request(app)
          .post(base)
          .send({ data: { name: "Mallory" } }),
        request(app)
          .patch(`${base}/${related.record.id}`)
          .send({ data: { name: "Mallory" } }),
        request(app).delete(`${base}/${related.record.id}`),
        request(app).delete(base),
        request(app).post(`${base}/revalidate`).send({}),
      ];
      for (const write of writes) {
        const res = await write.set("Authorization", "Bearer test-token");
        expect(res.status).toBe(404);
        expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
      }

      // The record is untouched: still live, still Alice, for the job.
      const [record] = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, related.record.id));
      expect(record.deleted).toBeNull();
      expect(record.data).toEqual({ name: "Alice" });
    });

    it("#802: two simultaneous deletes — one succeeds, the other is a 404, one job", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });
      await seedRelatedData(organizationId, entity.id);

      const responses = await Promise.all([
        request(app)
          .delete(`/api/connector-entities/${entity.id}`)
          .set("Authorization", "Bearer test-token"),
        request(app)
          .delete(`/api/connector-entities/${entity.id}`)
          .set("Authorization", "Bearer test-token"),
      ]);

      expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
      const jobs = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.type, "entity_data_delete"));
      expect(
        jobs.filter((j) =>
          (
            (j.metadata as { connectorEntityIds?: string[] })
              .connectorEntityIds ?? []
          ).includes(entity.id)
        )
      ).toHaveLength(1);
    });

    it("#802: a queue that never answers doesn't hold the response (Redis down)", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });
      await seedRelatedData(organizationId, entity.id);
      // ioredis holds a command while Redis is down instead of failing it.
      const dispatch = jest
        .spyOn(JobsService, "dispatch")
        .mockImplementationOnce(() => new Promise(() => {}));

      try {
        const started = Date.now();
        const res = await request(app)
          .delete(`/api/connector-entities/${entity.id}`)
          .set("Authorization", "Bearer test-token")
          .timeout(5000);

        expect(res.status).toBe(200);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(dispatch).toHaveBeenCalled();
      } finally {
        dispatch.mockRestore();
      }
    });

    it("#802: still succeeds when the records job can't be queued", async () => {
      const { organizationId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });
      await seedRelatedData(organizationId, entity.id);
      const dispatch = jest
        .spyOn(JobsService, "dispatch")
        .mockRejectedValueOnce(new Error("redis down"));

      try {
        const res = await request(app)
          .delete(`/api/connector-entities/${entity.id}`)
          .set("Authorization", "Bearer test-token");

        // The delete committed; the purge's stranded scope reclaims the
        // records the job would have removed.
        expect(res.status).toBe(200);
        expect(dispatch).toHaveBeenCalled();
        const [entityRow] = await db
          .select()
          .from(connectorEntities)
          .where(eq(connectorEntities.id, entity.id));
        expect(entityRow.deleted).not.toBeNull();
      } finally {
        dispatch.mockRestore();
      }
    });

    it("should return 404 for non-existent entity", async () => {
      await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .delete(`/api/connector-entities/${generateId()}`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });

    it("deleted entity should no longer appear in GET list", async () => {
      const { connectorInstanceId, entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      await request(app)
        .delete(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token");

      const listRes = await request(app)
        .get(
          `/api/connector-entities?connectorInstanceIds=${connectorInstanceId}`
        )
        .set("Authorization", "Bearer test-token");

      expect(listRes.status).toBe(200);
      expect(listRes.body.payload.connectorEntities).toHaveLength(0);
    });
  });

  describe("GET /api/connector-entities/:id/impact", () => {
    it("should return correct counts including refFieldMappings", async () => {
      const { organizationId, connectorInstanceId, entity } =
        await seedWithCapabilities({
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });

      await seedRelatedData(organizationId, entity.id);

      // Create an external reference from another entity
      const otherEntity = createConnEntity(organizationId, connectorInstanceId);
      await db.insert(connectorEntities).values(otherEntity as never);

      const refColDef = createColumnDefinition(organizationId, {
        type: "reference",
      });
      await db.insert(columnDefinitions).values(refColDef as never);

      await db.insert(fieldMappings).values(
        createFieldMapping(organizationId, otherEntity.id, refColDef.id, {
          refEntityKey: entity.key,
        }) as never
      );

      const res = await request(app)
        .get(`/api/connector-entities/${entity.id}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.entityRecords).toBe(1);
      expect(res.body.payload.fieldMappings).toBe(1);
      expect(res.body.payload.entityTagAssignments).toBe(1);
      expect(res.body.payload.entityGroupMembers).toBe(1);
      expect(res.body.payload.refFieldMappings).toBe(1);
      expect(res.body.payload.curatedViews).toBe(0);
    });

    it("#802: counts every live view the delete would remove", async () => {
      const { userId, organizationId, connectorInstanceId, entity } =
        await seedWithCapabilities({
          definitionWrite: true,
          enabledCapabilityFlags: { write: true },
        });
      const { mapping } = await seedRelatedData(organizationId, entity.id);
      await seedViewOnStation(organizationId, entity.id, mapping.id, userId);
      await seedViewOnStation(organizationId, entity.id, mapping.id, userId);

      // A view over another entity isn't counted.
      const otherEntity = createConnEntity(organizationId, connectorInstanceId);
      await db.insert(connectorEntities).values(otherEntity as never);
      await seedViewOnStation(
        organizationId,
        otherEntity.id,
        mapping.id,
        userId
      );

      const res = await request(app)
        .get(`/api/connector-entities/${entity.id}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.curatedViews).toBe(2);
    });

    it("should return 404 for non-existent entity", async () => {
      await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .get(`/api/connector-entities/${generateId()}/impact`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });
  });

  // ── PATCH /:id — Update connector entity ───────────────────────────

  describe("PATCH /api/connector-entities/:id", () => {
    it("#745: a malformed body names the field", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/connector-entities/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({ label: "" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid connector entity payload: label: /
      );
      expect(res.body.details.issues[0].path).toEqual(["label"]);
    });

    it("should return 422 CONNECTOR_INSTANCE_WRITE_DISABLED when write is disabled", async () => {
      const { entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: false },
      });

      const res = await request(app)
        .patch(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token")
        .send({ label: "Updated Label" });

      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("should update entity when write is enabled", async () => {
      const { entity } = await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .patch(`/api/connector-entities/${entity.id}`)
        .set("Authorization", "Bearer test-token")
        .send({ label: "Updated Label" });

      expect(res.status).toBe(200);
      expect(res.body.payload.connectorEntity.id).toBe(entity.id);
      expect(res.body.payload.connectorEntity.label).toBe("Updated Label");
    });

    it("should return 404 for non-existent entity", async () => {
      await seedWithCapabilities({
        definitionWrite: true,
        enabledCapabilityFlags: { write: true },
      });

      const res = await request(app)
        .patch(`/api/connector-entities/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({ label: "Updated Label" });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });
  });
});

describe("GET /api/connector-entities/:id/running-jobs (#453)", () => {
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
    currentSub = AUTH0_ID;
    await connection.end();
  });

  async function seedEntity() {
    const { organizationId } = await seedUserAndOrg(db, AUTH0_ID);
    const { connectorInstanceId } = await seedConnectorInstance(
      db,
      organizationId
    );
    const entity = createConnEntity(organizationId, connectorInstanceId);
    await db.insert(connectorEntities).values(entity as never);
    return {
      organizationId,
      connectorInstanceId,
      connectorEntityId: entity.id,
    };
  }

  async function seedJob(
    organizationId: string,
    type: string,
    status: string,
    metadata: Record<string, unknown>
  ) {
    const id = generateId();
    await db.insert(schema.jobs).values({
      id,
      organizationId,
      type,
      status,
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
      // #769: as job creation writes them; the lock reads these.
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

  const url = (id: string) => `/api/connector-entities/${id}/running-jobs`;

  it("returns instance-locking AND entity-targeted jobs, deduped, excluding terminal ones", async () => {
    const { organizationId, connectorInstanceId, connectorEntityId } =
      await seedEntity();

    // Instance-level lock (connector_sync holds connectorInstanceId).
    const syncJobId = await seedJob(
      organizationId,
      "connector_sync",
      "active",
      {
        connectorInstanceId,
        organizationId,
      }
    );
    // Entity-level lock (bulk_transform targets the entity).
    const bulkJobId = await seedJob(
      organizationId,
      "bulk_transform",
      "pending",
      { targetConnectorEntityIds: [connectorEntityId], organizationId }
    );
    // Overlap case: an entity_record_clear locks the instance AND names the
    // entity — it must appear exactly once (the dedupe risk in the plan).
    const clearJobId = await seedJob(
      organizationId,
      "entity_record_clear",
      "active",
      { connectorEntityId, connectorInstanceId, organizationId, userId: "u-1" }
    );
    // Terminal jobs never lock.
    await seedJob(organizationId, "connector_sync", "completed", {
      connectorInstanceId,
      organizationId,
    });

    const res = await request(app)
      .get(url(connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    const ids = (res.body.payload.runningJobs as Array<{ id: string }>).map(
      (j) => j.id
    );
    expect(ids.sort()).toEqual([syncJobId, bulkJobId, clearJobId].sort());
    // Dedupe: the clear appears once despite matching both queries.
    expect(ids.filter((id) => id === clearJobId)).toHaveLength(1);
  });

  it("returns an empty array when the entity is idle", async () => {
    const { connectorEntityId } = await seedEntity();

    const res = await request(app)
      .get(url(connectorEntityId))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.runningJobs).toEqual([]);
  });

  it("404s for a foreign-org or unknown entity", async () => {
    await seedEntity();

    const res = await request(app)
      .get(url(generateId()))
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
  });
});
