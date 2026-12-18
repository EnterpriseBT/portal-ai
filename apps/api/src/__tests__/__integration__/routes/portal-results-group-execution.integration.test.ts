/**
 * #1248: a pin that runs as a group.
 *
 * Its data is the group's own access, whoever reads it: a reader with no
 * access of their own sees exactly what the group sees, membership changes
 * nothing, and only the group's own grants and policies move it. A statement
 * that needs a caller (`created_by_caller`) grants a group nothing. Once the
 * group is deleted the pin answers 422: the reason for a caller who can
 * choose whose access it runs with, a neutral state for everyone else.
 *
 * The group-definer row is written directly; choosing a group through the API
 * arrives with the definer route.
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
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { WideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import {
  WideTableStatementCache,
  wideTableStatementCache as singletonStatementCache,
} from "../../../services/wide-table-statement.cache.js";
import { SeedService } from "../../../services/seed.service.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
  createOrganizationUser,
  attachCuratedView,
} from "../utils/application.util.js";

const OWNER_SUB = `auth0|group-exec-owner-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|group-exec-reader-${generateId().slice(0, 8)}`;
let currentSub = OWNER_SUB;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: currentSub } } as never;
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

type Db = ReturnType<typeof drizzle>;

const base = (now: number, createdBy: string) => ({
  created: now,
  createdBy,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

describe("a pin that runs as a group (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler!: WideTableReconcilerService;

  let orgId!: string;
  let ownerId!: string;
  let readerId!: string;
  let groupId!: string;
  let stationId!: string;
  let dealsEntityId!: string;
  /** Big deals only, granted to the group. */
  let bigDealsViewId!: string;
  /** Every deal, granted to nobody yet. */
  let allDealsViewId!: string;

  const typed = () => db as Db;

  const grant = async (
    principalType: "user" | "group",
    principalId: string,
    resourceType: "curated_view" | "pin",
    resourceId: string
  ) => {
    const id = generateId();
    await typed()
      .insert(schema.permissionGrants)
      .values({
        ...base(Date.now(), ownerId),
        id,
        organizationId: orgId,
        principalType,
        principalId,
        effect: "allow",
        verb: "read",
        resourceType,
        resourceId,
        condition: null,
        conditionParam: null,
      } as never);
    return id;
  };

  /** A custom policy with one `read curated_view` statement, on the group. */
  const attachGroupPolicy = async (statement: {
    resourceId: string | null;
    condition: "created_by_caller" | null;
  }) => {
    const now = Date.now();
    const policyId = generateId();
    await typed()
      .insert(schema.permissionPolicies)
      .values({
        ...base(now, ownerId),
        id: policyId,
        organizationId: orgId,
        name: `Group views ${policyId.slice(0, 6)}`,
        kind: "custom",
        description: null,
      } as never);
    await typed()
      .insert(schema.permissionStatements)
      .values({
        ...base(now, ownerId),
        id: generateId(),
        organizationId: orgId,
        policyId,
        effect: "allow",
        verb: "read",
        resourceType: "curated_view",
        resourceId: statement.resourceId,
        condition: statement.condition,
      } as never);
    await typed()
      .insert(schema.policyAttachments)
      .values({
        ...base(now, ownerId),
        id: generateId(),
        organizationId: orgId,
        policyId,
        principalType: "group",
        principalId: groupId,
      } as never);
  };

  /** A data-table pin over `sqlText`, running as the group, shared with the
   *  reader (read only: no write, no publish). */
  const groupPin = async (sqlText: string) => {
    const now = Date.now();
    const portalId = generateId();
    await typed()
      .insert(schema.portals)
      .values({
        ...base(now, ownerId),
        id: portalId,
        organizationId: orgId,
        stationId,
        name: "Portal",
      } as never);
    const pinId = generateId();
    await typed()
      .insert(schema.portalResults)
      .values({
        ...base(now, ownerId),
        id: pinId,
        organizationId: orgId,
        stationId,
        portalId,
        name: "Deals by group",
        type: "data-table",
        content: {
          columns: ["name"],
          pipeline: { sql: sqlText, stationId, organizationId: orgId },
        },
        definerPrincipalType: "group",
        definerPrincipalId: groupId,
      } as never);
    await grant("user", readerId, "pin", pinId);
    return pinId;
  };

  const readData = (pinId: string, as: "owner" | "reader") => {
    currentSub = as === "owner" ? OWNER_SUB : READER_SUB;
    return request(app).get(`/api/portal-results/${pinId}/data`);
  };

  const rowsOf = async (pinId: string, as: "owner" | "reader") => {
    const res = await readData(pinId, as);
    expect(res.status).toBe(200);
    expect(res.body.payload.kind).toBe("inline");
    return (res.body.payload.rows as Array<{ name: string }>).map(
      (r) => r.name
    );
  };

  const BIG = `SELECT "c_name" AS name FROM big_deals ORDER BY "c_name"`;
  const ALL = `SELECT "c_name" AS name FROM all_deals ORDER BY "c_name"`;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    reconciler = new WideTableReconcilerService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new WideTableStatementCache()
    );
    singletonStatementCache.clear();
    await teardownOrg(typed());
    currentSub = OWNER_SUB;
    const now = Date.now();

    const owner = createUser(OWNER_SUB);
    const reader = createUser(READER_SUB);
    ownerId = owner.id;
    readerId = reader.id;
    await typed()
      .insert(schema.users)
      .values([owner, reader] as never);
    const org = createOrganization(owner.id);
    orgId = org.id;
    await typed()
      .insert(schema.organizations)
      .values(org as never);
    await new SeedService().seedRbacSystemPolicies(orgId, db);
    await typed()
      .insert(schema.organizationUsers)
      .values([
        createOrganizationUser(orgId, ownerId, { role: "owner" }),
        createOrganizationUser(orgId, readerId),
      ] as never);

    groupId = generateId();
    await typed()
      .insert(schema.groups)
      .values({
        ...base(now, ownerId),
        id: groupId,
        organizationId: orgId,
        name: "Sales",
        description: null,
      } as never);

    const definitionId = generateId();
    await typed()
      .insert(schema.connectorDefinitions)
      .values({
        ...base(now, "SYSTEM_TEST"),
        id: definitionId,
        slug: `test-group-exec-${generateId().slice(0, 8)}`,
        display: "Connector",
        category: "crm",
        authType: "oauth2",
        configSchema: {},
        capabilityFlags: { read: true, write: true, sync: true },
        isActive: true,
        version: "1.0.0",
      } as never);
    const instanceId = generateId();
    await typed()
      .insert(schema.connectorInstances)
      .values({
        ...base(now, "SYSTEM_TEST"),
        id: instanceId,
        connectorDefinitionId: definitionId,
        organizationId: orgId,
        name: "Instance",
        status: "active",
        config: {},
        credentials: null,
        lastSyncAt: null,
        lastErrorMessage: null,
        enabledCapabilityFlags: { read: true, write: true, sync: true },
      } as never);
    stationId = generateId();
    await typed()
      .insert(schema.stations)
      .values({
        ...base(now, ownerId),
        id: stationId,
        organizationId: orgId,
        name: "Station",
        description: null,
        toolPacks: ["data_query"],
      } as never);

    dealsEntityId = generateId();
    await typed()
      .insert(schema.connectorEntities)
      .values({
        ...base(now, "SYSTEM_TEST"),
        id: dealsEntityId,
        organizationId: orgId,
        connectorInstanceId: instanceId,
        key: "deals",
        label: "Deals",
      } as never);
    for (const [i, [key, type]] of (
      [
        ["name", "string"],
        ["amount", "number"],
      ] as const
    ).entries()) {
      const columnDefinitionId = generateId();
      await typed()
        .insert(schema.columnDefinitions)
        .values({
          ...base(now, "SYSTEM_TEST"),
          id: columnDefinitionId,
          organizationId: orgId,
          key: `${key}_${i}`,
          label: key,
          type,
          description: null,
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
          system: false,
        } as never);
      await typed()
        .insert(schema.fieldMappings)
        .values({
          ...base(now + i, "SYSTEM_TEST"),
          id: generateId(),
          organizationId: orgId,
          connectorEntityId: dealsEntityId,
          columnDefinitionId,
          sourceField: key,
          isPrimaryKey: false,
          normalizedKey: key,
          required: false,
          defaultValue: null,
          format: null,
          enumValues: null,
          refNormalizedKey: null,
          refEntityKey: null,
        } as never);
    }
    await reconciler.reconcileEntity(dealsEntityId, db);

    const row = async (sourceId: string, name: string, amount: number) => {
      const id = generateId();
      await typed()
        .insert(schema.entityRecords)
        .values({
          ...base(now, "SYSTEM_TEST"),
          id,
          organizationId: orgId,
          connectorEntityId: dealsEntityId,
          sourceId,
          isValid: true,
          validationErrors: null,
          normalizedData: {},
          syncedAt: now,
          data: {},
          checksum: `checksum-${sourceId}`,
          origin: "sync",
        } as never);
      return sql`(${id}, ${orgId}, ${now}, true, ${sourceId}, ${name}, ${amount})`;
    };
    await db.execute(
      sql`INSERT INTO ${sql.raw(`"er__${dealsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount") VALUES ${sql.join(
        [await row("d-1", "big", 100), await row("d-2", "small", 10)],
        sql`, `
      )}`
    );

    bigDealsViewId = await attachCuratedView(typed(), {
      stationId,
      organizationId: orgId,
      connectorEntityId: dealsEntityId,
      key: "big_deals",
      label: "Big deals",
      createdBy: ownerId,
      filter: {
        combinator: "and",
        conditions: [{ field: "amount", operator: "gt", value: 50 }],
      },
    });
    allDealsViewId = await attachCuratedView(typed(), {
      stationId,
      organizationId: orgId,
      connectorEntityId: dealsEntityId,
      key: "all_deals",
      label: "All deals",
      createdBy: ownerId,
    });
    await grant("group", groupId, "curated_view", bigDealsViewId);
  });

  afterEach(async () => {
    try {
      await reconciler.dropTable(dealsEntityId, db);
    } catch {
      /* ignore */
    }
    singletonStatementCache.clear();
    await connection.end();
  });

  it("serves the group's data to every reader, including one with no access of their own", async () => {
    const pinId = await groupPin(BIG);
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
    expect(await rowsOf(pinId, "owner")).toEqual(["big"]);
  });

  it("names the group as whose access the pin runs with", async () => {
    const pinId = await groupPin(BIG);
    for (const as of ["owner", "reader"] as const) {
      currentSub = as === "owner" ? OWNER_SUB : READER_SUB;
      const res = await request(app)
        .get(`/api/portal-results/${pinId}`)
        .expect(200);
      expect(res.body.payload.portalResult).toMatchObject({
        mode: "group",
        definer: { id: groupId, displayName: "Sales" },
        viewerIsDefiner: false,
      });
    }
  });

  it("doesn't change when a member joins or leaves the group", async () => {
    const pinId = await groupPin(BIG);
    const membershipId = generateId();
    await typed()
      .insert(schema.userGroup)
      .values({
        ...base(Date.now(), ownerId),
        id: membershipId,
        organizationId: orgId,
        userId: ownerId,
        groupId,
      } as never);
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
    await typed()
      .delete(schema.userGroup)
      .where(eq(schema.userGroup.id, membershipId));
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
  });

  it("follows the group's own grants: revoking its view empties the pin", async () => {
    const pinId = await groupPin(BIG);
    await typed()
      .delete(schema.permissionGrants)
      .where(
        and(
          eq(schema.permissionGrants.principalId, groupId),
          eq(schema.permissionGrants.resourceId, bigDealsViewId)
        )
      );
    const reader = await readData(pinId, "reader");
    expect(reader.status).toBe(422);
    expect(reader.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
    const owner = await readData(pinId, "owner");
    expect(owner.status).toBe(422);
    expect(owner.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST);
    expect(owner.body.message).toMatch(/^The group /);
  });

  it("follows the group's policies: one granting another view opens it", async () => {
    const pinId = await groupPin(ALL);
    expect((await readData(pinId, "reader")).status).toBe(422);
    await attachGroupPolicy({ resourceId: allDealsViewId, condition: null });
    expect(await rowsOf(pinId, "reader")).toEqual(["big", "small"]);
  });

  it("gets nothing from a statement that needs a caller (created_by_caller)", async () => {
    const pinId = await groupPin(ALL);
    await attachGroupPolicy({
      resourceId: null,
      condition: "created_by_caller",
    });
    const res = await readData(pinId, "reader");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
  });

  describe("once the group is deleted", () => {
    const deleteGroup = () =>
      typed()
        .update(schema.groups)
        .set({ deleted: Date.now(), deletedBy: ownerId } as never)
        .where(eq(schema.groups.id, groupId));

    it("tells a caller who can choose whose access it runs with", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      const res = await readData(pinId, "owner");
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED);
    });

    it("shows any other reader the neutral state", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      const res = await readData(pinId, "reader");
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
    });
  });
});
