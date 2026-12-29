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
import postgres from "postgres";
import { eq } from "drizzle-orm";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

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
  entityGroups,
  entityGroupMembers,
  connectorEntities,
  connectorInstances,
  connectorDefinitions,
  fieldMappings,
  columnDefinitions,
  entityRecords,
} = schema;

// ── Helpers ────────────────────────────────────────────────────────

const now = Date.now();

function createEntityGroup(
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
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
    ...overrides,
  };
}

function createConnectorDefinition() {
  return {
    id: generateId(),
    slug: `slug-${generateId()}`,
    display: "Test Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: null,
    capabilityFlags: { sync: true },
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

function createConnectorInstance(
  connectorDefinitionId: string,
  organizationId: string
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
  };
}

function createConnectorEntity(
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

function createColumnDef(
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    key: `col_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label: "Email",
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
  const uniqueSuffix = generateId().replace(/-/g, "").slice(0, 8);
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    columnDefinitionId,
    sourceField: "email",
    isPrimaryKey: false,
    normalizedKey: `nk_${uniqueSuffix}`,
    required: false,
    defaultValue: null,
    format: null,
    enumValues: null,
    refNormalizedKey: null,
    refEntityKey: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createEntityRecord(
  organizationId: string,
  connectorEntityId: string,
  normalizedData: Record<string, unknown>
) {
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    data: normalizedData,
    normalizedData,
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
}

describe("Entity Group Member Router", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  interface SeedResult {
    organizationId: string;
    groupId: string;
    connectorInstanceId: string;
  }

  async function seedGroupWithInfra(): Promise<SeedResult> {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    const group = createEntityGroup(organizationId, { name: "People" });
    await (db as ReturnType<typeof drizzle>)
      .insert(entityGroups)
      .values(group as never);

    const connDef = createConnectorDefinition();
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorDefinitions)
      .values(connDef as never);
    const connInst = createConnectorInstance(connDef.id, organizationId);
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorInstances)
      .values(connInst as never);

    return {
      organizationId,
      groupId: group.id,
      connectorInstanceId: connInst.id,
    };
  }

  async function seedEntityWithMapping(
    organizationId: string,
    connectorInstanceId: string,
    sourceField = "email",
    columnKey = sourceField
  ) {
    const entity = createConnectorEntity(organizationId, connectorInstanceId);
    await (db as ReturnType<typeof drizzle>)
      .insert(connectorEntities)
      .values(entity as never);
    const colDef = createColumnDef(organizationId, { key: columnKey });
    await (db as ReturnType<typeof drizzle>)
      .insert(columnDefinitions)
      .values(colDef as never);
    const mapping = createFieldMapping(organizationId, entity.id, colDef.id, {
      sourceField,
      normalizedKey: sourceField,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(fieldMappings)
      .values(mapping as never);
    return { entityId: entity.id, fieldMappingId: mapping.id };
  }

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

  describe("GET /api/entity-groups/:id/members", () => {
    it("should return members with enriched details", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      // #986: the source field differs from its column's key, so a member
      // names the mapping it links on, not the shared column definition.
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "work_email",
        "email"
      );

      await (db as ReturnType<typeof drizzle>)
        .insert(entityGroupMembers)
        .values({
          id: generateId(),
          organizationId,
          entityGroupId: groupId,
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
          isPrimary: false,
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);

      const res = await request(app)
        .get(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(200);
      expect(res.body.payload.members).toHaveLength(1);
      expect(res.body.payload.members[0].connectorEntityLabel).toBeDefined();
      expect(res.body.payload.members[0].linkFieldMappingSourceField).toBe(
        "work_email"
      );
    });
  });

  describe("POST /api/entity-groups/:id/members", () => {
    it("should add a member, return 201", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId
      );

      const res = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.payload.entityGroupMember.connectorEntityId).toBe(
        entityId
      );
      expect(res.body.payload.entityGroupMember.isPrimary).toBe(false);
    });

    it("should return 409 if entity already a member", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId
      );

      // Add first time
      await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
        });

      // Try again
      const res = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
        });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.ENTITY_GROUP_MEMBER_ALREADY_EXISTS);
    });

    it("should return 400 if link field mapping does not belong to the connector entity", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const { entityId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "email"
      );
      // Create a second entity with its own mapping
      const { fieldMappingId: otherMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "name"
      );

      const res = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: otherMappingId,
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(
        ApiCode.ENTITY_GROUP_MEMBER_LINK_FIELD_INVALID
      );
    });

    it("should clear existing primary and set new member as primary with isPrimary: true", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const seed1 = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "email"
      );
      const seed2 = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "name"
      );

      // Add first member as primary
      const res1 = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: seed1.entityId,
          linkFieldMappingId: seed1.fieldMappingId,
          isPrimary: true,
        });

      expect(res1.status).toBe(201);
      expect(res1.body.payload.entityGroupMember.isPrimary).toBe(true);

      // Add second member as primary
      const res2 = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: seed2.entityId,
          linkFieldMappingId: seed2.fieldMappingId,
          isPrimary: true,
        });

      expect(res2.status).toBe(201);
      expect(res2.body.payload.entityGroupMember.isPrimary).toBe(true);

      // Verify first member is no longer primary via list
      const listRes = await request(app)
        .get(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token");

      const members = listRes.body.payload.members;
      const firstMember = members.find(
        (m: { connectorEntityId: string }) =>
          m.connectorEntityId === seed1.entityId
      );
      expect(firstMember.isPrimary).toBe(false);
    });
  });

  describe("PATCH /api/entity-groups/:id/members/:memberId", () => {
    it("should update isPrimary correctly with transactional primary swap", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const seed1 = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "email"
      );
      const seed2 = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "name"
      );

      // Add two members, first as primary
      await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: seed1.entityId,
          linkFieldMappingId: seed1.fieldMappingId,
          isPrimary: true,
        });

      const res2 = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: seed2.entityId,
          linkFieldMappingId: seed2.fieldMappingId,
        });

      const member2Id = res2.body.payload.entityGroupMember.id;

      // Promote member2 to primary
      const patchRes = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${member2Id}`)
        .set("Authorization", "Bearer test-token")
        .send({ isPrimary: true });

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.payload.entityGroupMember.isPrimary).toBe(true);

      // Verify member1 lost primary
      const listRes = await request(app)
        .get(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token");

      const m1 = listRes.body.payload.members.find(
        (m: { connectorEntityId: string }) =>
          m.connectorEntityId === seed1.entityId
      );
      expect(m1.isPrimary).toBe(false);
    });

    it("should update linkFieldMappingId and validate ownership", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId
      );

      // Create a second field mapping on the SAME entity
      const colDef2 = createColumnDef(organizationId, { key: "name" });
      await (db as ReturnType<typeof drizzle>)
        .insert(columnDefinitions)
        .values(colDef2 as never);
      const mapping2 = createFieldMapping(
        organizationId,
        entityId,
        colDef2.id,
        { sourceField: "name" }
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(fieldMappings)
        .values(mapping2 as never);

      const addRes = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
        });

      const memberId = addRes.body.payload.entityGroupMember.id;

      // Update to new mapping (same entity — should succeed)
      const patchRes = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token")
        .send({ linkFieldMappingId: mapping2.id });

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.payload.entityGroupMember.linkFieldMappingId).toBe(
        mapping2.id
      );

      // Try to update to a mapping from a DIFFERENT entity — should fail
      const { fieldMappingId: otherMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId,
        "phone"
      );

      const failRes = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token")
        .send({ linkFieldMappingId: otherMappingId });

      expect(failRes.status).toBe(400);
      expect(failRes.body.code).toBe(
        ApiCode.ENTITY_GROUP_MEMBER_LINK_FIELD_INVALID
      );
    });
  });

  describe("DELETE /api/entity-groups/:id/members/:memberId", () => {
    it("should remove member, return 200", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId
      );

      const addRes = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({
          connectorEntityId: entityId,
          linkFieldMappingId: fieldMappingId,
        });

      const memberId = addRes.body.payload.entityGroupMember.id;

      const deleteRes = await request(app)
        .delete(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token");

      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.payload.id).toBe(memberId);

      // Should no longer appear in list
      const listRes = await request(app)
        .get(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token");

      expect(listRes.body.payload.members).toHaveLength(0);
    });
  });

  describe("GET /api/entity-groups/:id/members/overlap", () => {
    // #1461: records are keyed by the mapping's normalizedKey, which can
    // differ from its column definition's key.
    it.each([
      ["keys match", undefined, undefined],
      ["column keys differ from normalized keys", "col_email", "col_contact"],
    ])(
      "should return overlap statistics (%s)",
      async (_label, sourceColumnKey, targetColumnKey) => {
        const { organizationId, groupId, connectorInstanceId } =
          await seedGroupWithInfra();
        const seed1 = await seedEntityWithMapping(
          organizationId,
          connectorInstanceId,
          "email",
          sourceColumnKey
        );

        // Add member to group
        await (db as ReturnType<typeof drizzle>)
          .insert(entityGroupMembers)
          .values({
            id: generateId(),
            organizationId,
            entityGroupId: groupId,
            connectorEntityId: seed1.entityId,
            linkFieldMappingId: seed1.fieldMappingId,
            isPrimary: true,
            created: now,
            createdBy: "SYSTEM_TEST",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never);

        // Reconcile entity1 and seed records via the wide-table helper.
        const { wideTableReconcilerService } =
          await import("../../../services/wide-table-reconciler.service.js");
        await wideTableReconcilerService.reconcileEntity(
          seed1.entityId,
          db as unknown as DbClient
        );
        const r1a = createEntityRecord(organizationId, seed1.entityId, {
          email: "a@test.com",
        });
        const r1b = createEntityRecord(organizationId, seed1.entityId, {
          email: "b@test.com",
        });
        await (db as ReturnType<typeof drizzle>)
          .insert(entityRecords)
          .values([r1a, r1b] as never);

        // Create target entity with records.
        const seed2 = await seedEntityWithMapping(
          organizationId,
          connectorInstanceId,
          "contact_email",
          targetColumnKey
        );
        await wideTableReconcilerService.reconcileEntity(
          seed2.entityId,
          db as unknown as DbClient
        );
        const r2a = createEntityRecord(organizationId, seed2.entityId, {
          contact_email: "a@test.com",
        });
        const r2c = createEntityRecord(organizationId, seed2.entityId, {
          contact_email: "c@test.com",
        });
        await (db as ReturnType<typeof drizzle>)
          .insert(entityRecords)
          .values([r2a, r2c] as never);

        // Mirror into both wide tables.
        const { wideTableRepo } =
          await import("../../../db/repositories/wide-table.repository.js");
        const { wideTableStatementCache } =
          await import("../../../services/wide-table-statement.cache.js");
        const { projectToWideRow, buildMappingsForProjection } =
          await import("../../../services/wide-table-projection.util.js");
        const stmt1 = await wideTableStatementCache.get(
          seed1.entityId,
          db as unknown as DbClient
        );
        const m1 = buildMappingsForProjection(stmt1.columns);
        await wideTableRepo.upsertMany(
          seed1.entityId,
          [r1a, r1b].map((r) =>
            projectToWideRow(
              {
                id: r.id,
                organizationId: r.organizationId,
                sourceId: r.sourceId,
                syncedAt: r.syncedAt,
                isValid: r.isValid,
                normalizedData: r.normalizedData,
              },
              m1
            )
          ),
          db as unknown as DbClient
        );
        const stmt2 = await wideTableStatementCache.get(
          seed2.entityId,
          db as unknown as DbClient
        );
        const m2 = buildMappingsForProjection(stmt2.columns);
        await wideTableRepo.upsertMany(
          seed2.entityId,
          [r2a, r2c].map((r) =>
            projectToWideRow(
              {
                id: r.id,
                organizationId: r.organizationId,
                sourceId: r.sourceId,
                syncedAt: r.syncedAt,
                isValid: r.isValid,
                normalizedData: r.normalizedData,
              },
              m2
            )
          ),
          db as unknown as DbClient
        );

        const res = await request(app)
          .get(
            `/api/entity-groups/${groupId}/members/overlap?targetConnectorEntityId=${seed2.entityId}&targetLinkFieldMappingId=${seed2.fieldMappingId}`
          )
          .set("Authorization", "Bearer test-token");

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.payload.sourceRecordCount).toBe(2);
        expect(res.body.payload.targetRecordCount).toBe(2);
        expect(res.body.payload.matchingRecordCount).toBe(1);
        expect(res.body.payload.overlapPercentage).toBeGreaterThan(0);
        expect(res.body.payload.overlapPercentage).toBeLessThanOrEqual(100);
      }
    );
  });

  // ── #745: schema failures name the field ───────────────────────────

  describe("schema failures (#745)", () => {
    it("#745: POST with a malformed body is ENTITY_GROUP_MEMBER_INVALID_PAYLOAD naming the field", async () => {
      const { groupId } = await seedGroupWithInfra();
      const res = await request(app)
        .post(`/api/entity-groups/${groupId}/members`)
        .set("Authorization", "Bearer test-token")
        .send({ linkFieldMappingId: "x" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_GROUP_MEMBER_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid entity group member payload: connectorEntityId: /
      );
      expect(res.body.details.issues[0].path).toEqual(["connectorEntityId"]);
    });

    it("#745: PATCH with a malformed body is ENTITY_GROUP_MEMBER_INVALID_PAYLOAD naming the field", async () => {
      const { groupId } = await seedGroupWithInfra();
      const res = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${generateId()}`)
        .set("Authorization", "Bearer test-token")
        .send({ isPrimary: "yes" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_GROUP_MEMBER_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid entity group member payload: isPrimary: /
      );
      expect(res.body.details.issues[0].path).toEqual(["isPrimary"]);
    });

    it("#745: overlap without its query parameters is ENTITY_GROUP_MEMBER_INVALID_QUERY naming the parameter", async () => {
      const { groupId } = await seedGroupWithInfra();
      const res = await request(app)
        .get(
          `/api/entity-groups/${groupId}/members/overlap?targetLinkFieldMappingId=x`
        )
        .set("Authorization", "Bearer test-token");

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_GROUP_MEMBER_INVALID_QUERY);
      expect(res.body.message).toMatch(
        /^Invalid entity group member query: targetConnectorEntityId: /
      );
      expect(res.body.details.issues[0].path).toEqual([
        "targetConnectorEntityId",
      ]);
    });
  });

  describe("cross-tenant / wrong-group member ids (#685)", () => {
    async function insertMember(
      organizationId: string,
      entityGroupId: string,
      connectorEntityId: string,
      linkFieldMappingId: string
    ) {
      const id = generateId();
      await (db as ReturnType<typeof drizzle>)
        .insert(entityGroupMembers)
        .values({
          id,
          organizationId,
          entityGroupId,
          connectorEntityId,
          linkFieldMappingId,
          isPrimary: false,
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      return id;
    }

    async function isLive(memberId: string) {
      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(entityGroupMembers)
        .where(eq(entityGroupMembers.id, memberId));
      return row?.deleted === null;
    }

    /** Another org with its own group, entity and member. */
    async function otherOrgMember() {
      const owner = createUser(`auth0|other-${generateId()}`);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.users)
        .values(owner as never);
      const org = createOrganization(owner.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.organizations)
        .values(org as never);
      const group = createEntityGroup(org.id, { name: "Theirs" });
      await (db as ReturnType<typeof drizzle>)
        .insert(entityGroups)
        .values(group as never);
      const connDef = createConnectorDefinition();
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorDefinitions)
        .values(connDef as never);
      const connInst = createConnectorInstance(connDef.id, org.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(connectorInstances)
        .values(connInst as never);
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        org.id,
        connInst.id
      );
      return insertMember(org.id, group.id, entityId, fieldMappingId);
    }

    it("PATCH/DELETE with a member of another group in the same org is a 404, and nothing changes", async () => {
      const { organizationId, groupId, connectorInstanceId } =
        await seedGroupWithInfra();
      const otherGroup = createEntityGroup(organizationId, { name: "Other" });
      await (db as ReturnType<typeof drizzle>)
        .insert(entityGroups)
        .values(otherGroup as never);
      const { entityId, fieldMappingId } = await seedEntityWithMapping(
        organizationId,
        connectorInstanceId
      );
      const memberId = await insertMember(
        organizationId,
        otherGroup.id,
        entityId,
        fieldMappingId
      );

      const patch = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token")
        .send({ isPrimary: true });
      expect(patch.status).toBe(404);
      expect(patch.body.code).toBe(ApiCode.ENTITY_GROUP_MEMBER_NOT_FOUND);

      const del = await request(app)
        .delete(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token");
      expect(del.status).toBe(404);
      expect(await isLive(memberId)).toBe(true);
    });

    it("PATCH/DELETE with another org's member id is a 404, and nothing changes", async () => {
      const { groupId } = await seedGroupWithInfra();
      const memberId = await otherOrgMember();

      const patch = await request(app)
        .patch(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token")
        .send({ isPrimary: true });
      expect(patch.status).toBe(404);

      const del = await request(app)
        .delete(`/api/entity-groups/${groupId}/members/${memberId}`)
        .set("Authorization", "Bearer test-token");
      expect(del.status).toBe(404);
      expect(await isLive(memberId)).toBe(true);
    });
  });
});
