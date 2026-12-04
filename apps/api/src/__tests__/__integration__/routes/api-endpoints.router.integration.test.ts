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
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  createUser,
  createOrganization,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|ci-test-api-endpoints";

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

let connection!: ReturnType<typeof postgres>;
let db!: ReturnType<typeof drizzle>;
let orgId: string;
let userId: string;
let connDefId: string; // rest-api definition
let otherDefId: string; // a non-rest-api definition (sandbox)
let restApiInstanceId: string;
let sandboxInstanceId: string;

async function seedDefinition(slug: string, definitionId: string) {
  await db.insert(schema.connectorDefinitions).values({
    id: definitionId,
    slug,
    display: `Test ${slug}`,
    category: "test",
    authType: "none",
    configSchema: null,
    capabilityFlags: { sync: true, read: true },
    isActive: true,
    version: "0.1.0",
    iconUrl: null,
    created: Date.now(),
    createdBy: userId,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);
}

async function seedInstance(definitionId: string): Promise<string> {
  const id = generateId();
  await db.insert(schema.connectorInstances).values({
    id,
    connectorDefinitionId: definitionId,
    organizationId: orgId,
    name: `Test instance ${id.slice(0, 6)}`,
    status: "active",
    config: { baseUrl: "https://api.example.com", auth: { mode: "none" } },
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: null,
    created: Date.now(),
    createdBy: userId,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);
  return id;
}

beforeEach(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL not set");
  }
  connection = postgres(process.env.DATABASE_URL, { max: 1 });
  db = drizzle(connection, { schema });

  await teardownOrg(db);
  const seed = await seedUserAndOrg(db, AUTH0_ID);
  orgId = seed.organizationId;
  userId = seed.userId;

  connDefId = generateId();
  otherDefId = generateId();
  await seedDefinition("rest-api", connDefId);
  await seedDefinition("sandbox", otherDefId);

  restApiInstanceId = await seedInstance(connDefId);
  sandboxInstanceId = await seedInstance(otherDefId);
});

afterEach(async () => {
  await connection.end();
});

describe("POST /api/connector-instances/:instanceId/api-endpoints", () => {
  it("creates entity + config with a valid payload", async () => {
    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "users",
        label: "Users",
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: { strategy: "none" },
        },
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.payload.entity.key).toBe("users");
    expect(res.body.payload.entity.label).toBe("Users");
    expect(res.body.payload.config.path).toBe("/users");
    expect(res.body.payload.config.method).toBe("GET");
    expect(res.body.payload.config.idField).toBe("id");
  });

  it("maps columns, including a geometry one, onto existing column definitions and creates none (#838)", async () => {
    const definition = async (key: string, type: "geometry" | "string") => {
      const id = generateId();
      await db.insert(schema.columnDefinitions).values({
        id,
        organizationId: orgId,
        key,
        label: key,
        type,
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        geoRole: null,
        system: false,
        created: Date.now(),
        createdBy: userId,
      } as never);
      return id;
    };
    const geometryId = await definition("geometry", "geometry");
    const nameId = await definition("name", "string");
    const definitionCount = async () =>
      (
        await db
          .select()
          .from(schema.columnDefinitions)
          .where(eq(schema.columnDefinitions.organizationId, orgId))
      ).length;
    const before = await definitionCount();

    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "places",
        label: "Places",
        config: {
          path: "/places",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: { strategy: "none" },
        },
        columns: [
          {
            sourceField: "geometry",
            normalizedKey: "geometry",
            required: true,
            columnDefinitionId: geometryId,
          },
          {
            sourceField: "name",
            normalizedKey: "name",
            required: false,
            columnDefinitionId: nameId,
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.payload.entity.key).toBe("places");
    const mappings = await db
      .select()
      .from(schema.fieldMappings)
      .where(
        eq(schema.fieldMappings.connectorEntityId, res.body.payload.entity.id)
      );
    expect(mappings.map((m) => m.columnDefinitionId).sort()).toEqual(
      [geometryId, nameId].sort()
    );
    expect(await definitionCount()).toBe(before);
  });

  it("returns 400 REST_API_INVALID_CONFIG on invalid payload", async () => {
    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "x",
        label: "X",
        config: { path: "", method: "PATCH" }, // empty path + invalid method
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
    // #745: no Zod JSON dump in the message; details carry the issues.
    expect(res.body.message).not.toMatch(/\[\s*\{/);
    expect(res.body.message).not.toContain('"code":');
    expect(res.body.details.issues.length).toBeGreaterThan(0);
  });

  it("#745: a malformed create body names the field", async () => {
    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "x",
        label: "",
        config: {
          path: "/x",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
    expect(res.body.message).toMatch(/^Invalid api endpoint payload: label: /);
    expect(res.body.message).not.toMatch(/\[\s*\{/);
    expect(res.body.details.issues[0].path).toEqual(["label"]);
  });

  it("returns 404 when instance isn't a rest-api connector", async () => {
    const res = await request(app)
      .post(`/api/connector-instances/${sandboxInstanceId}/api-endpoints`)
      .send({
        key: "x",
        label: "X",
        config: {
          path: "/x",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_NOT_FOUND);
  });

  it("returns 409 CONNECTOR_ENTITY_KEY_CONFLICT on duplicate org-wide key", async () => {
    // First create succeeds.
    await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "uniq",
        label: "Uniq",
        config: {
          path: "/x",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    // Second create with same key fails (org-wide uniqueness on connector_entities.key).
    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "uniq",
        label: "Uniq Again",
        config: {
          path: "/y",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT);
  });
});

describe("GET /api/connector-instances/:instanceId/api-endpoints", () => {
  it("lists all endpoints for the instance", async () => {
    await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "a",
        label: "A",
        config: {
          path: "/a",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "b",
        label: "B",
        config: {
          path: "/b",
          method: "POST",
          recordsPath: "data",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    const res = await request(app)
      .get(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .expect(200);

    expect(res.body.payload.endpoints).toHaveLength(2);
    const keys = res.body.payload.endpoints.map(
      (e: { entity: { key: string } }) => e.entity.key
    );
    expect(keys).toEqual(expect.arrayContaining(["a", "b"]));
  });
});

describe("GET /api/connector-instances/:instanceId/api-endpoints/:entityId", () => {
  it("returns the joined endpoint", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "single",
        label: "Single",
        config: {
          path: "/single",
          method: "GET",
          recordsPath: "items",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    const entityId = created.body.payload.entity.id;
    const res = await request(app)
      .get(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
      )
      .expect(200);

    expect(res.body.payload.entity.id).toBe(entityId);
    expect(res.body.payload.config.recordsPath).toBe("items");
  });

  it("returns 404 REST_API_ENDPOINT_NOT_FOUND on unknown entity id", async () => {
    const res = await request(app).get(
      `/api/connector-instances/${restApiInstanceId}/api-endpoints/nope`
    );

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.REST_API_ENDPOINT_NOT_FOUND);
  });
});

describe("PATCH /api/connector-instances/:instanceId/api-endpoints/:entityId", () => {
  it("patches only the supplied config fields", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "patchable",
        label: "Patchable",
        config: {
          path: "/old",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    const entityId = created.body.payload.entity.id;
    const res = await request(app)
      .patch(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
      )
      .send({
        label: "Patched",
        config: { path: "/new", idField: "uuid" },
      })
      .expect(200);

    expect(res.body.payload.entity.label).toBe("Patched");
    expect(res.body.payload.config.path).toBe("/new");
    expect(res.body.payload.config.idField).toBe("uuid");
    expect(res.body.payload.config.method).toBe("GET");
  });

  it("a patch that leaves recordsPath out keeps it (#1164)", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "keeps_path",
        label: "Keeps path",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "data.items",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    const res = await request(app)
      .patch(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${created.body.payload.entity.id}`
      )
      .send({ config: { path: "/other" } })
      .expect(200);

    expect(res.body.payload.config.path).toBe("/other");
    expect(res.body.payload.config.recordsPath).toBe("data.items");
  });

  it("#745: a malformed patch body names the field, without a Zod JSON dump", async () => {
    const res = await request(app)
      .patch(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${generateId()}`
      )
      .send({ label: "" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
    expect(res.body.message).toMatch(/^Invalid api endpoint patch: label: /);
    expect(res.body.message).not.toMatch(/\[\s*\{/);
    expect(res.body.message).not.toContain('"code":');
    expect(res.body.details.issues[0].path).toEqual(["label"]);
  });

  it("#745: an unknown key is a 400 naming it", async () => {
    const res = await request(app)
      .patch(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${generateId()}`
      )
      .send({ label: "Renamed", key: "rekeyed" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
    expect(res.body.message).toBe(
      'Invalid api endpoint patch: Unrecognized key: "key"'
    );
  });
});

describe("DELETE /api/connector-instances/:instanceId/api-endpoints/:entityId", () => {
  it("soft-deletes; subsequent GET returns 404", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "deletable",
        label: "Deletable",
        config: {
          path: "/d",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    const entityId = created.body.payload.entity.id;
    const del = await request(app)
      .delete(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
      )
      .expect(200);
    expect(del.body.payload.ok).toBe(true);

    const get = await request(app).get(
      `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
    );
    expect(get.status).toBe(404);
    expect(get.body.code).toBe(ApiCode.REST_API_ENDPOINT_NOT_FOUND);
  });
});

/**
 * #458 — the optional `totalCount` probe config round-trips the
 * `total_count` jsonb column through create / read / patch.
 */
describe("api-endpoints totalCount config (#458)", () => {
  const TOTAL_COUNT = {
    queryParams: { returnCountOnly: "true" },
    responsePath: "count",
  };

  it("create persists totalCount and reads return it", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "parcels",
        label: "Parcels",
        config: {
          path: "/query",
          method: "GET",
          recordsPath: "features",
          pagination: { strategy: "none" },
          totalCount: TOTAL_COUNT,
        },
      })
      .expect(201);

    expect(created.body.payload.config.totalCount).toEqual(TOTAL_COUNT);

    const entityId = created.body.payload.entity.id;
    const get = await request(app)
      .get(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
      )
      .expect(200);
    expect(get.body.payload.config.totalCount).toEqual(TOTAL_COUNT);
  });

  it("create without totalCount leaves it absent", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "plain",
        label: "Plain",
        config: {
          path: "/plain",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);

    expect(created.body.payload.config.totalCount).toBeUndefined();
  });

  it("patch can add totalCount to an existing endpoint", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "patchable",
        label: "Patchable",
        config: {
          path: "/p",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId = created.body.payload.entity.id;

    const patched = await request(app)
      .patch(
        `/api/connector-instances/${restApiInstanceId}/api-endpoints/${entityId}`
      )
      .send({ config: { totalCount: TOTAL_COUNT } })
      .expect(200);

    expect(patched.body.payload.config.totalCount).toEqual(TOTAL_COUNT);
  });

  it("rejects an invalid totalCount (missing responsePath)", async () => {
    const res = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: "bad",
        label: "Bad",
        config: {
          path: "/bad",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
          totalCount: { queryParams: { returnCountOnly: "true" } },
        },
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.REST_API_INVALID_CONFIG);
  });
});

/**
 * #685: PATCH and DELETE looked the endpoint up by entity id alone. With any
 * rest-api instance of your own org in the path, another org's entity id
 * rewrote or deleted that org's endpoint (its path, headers, auth params).
 */
describe("api-endpoints by another org's entity id (#685)", () => {
  async function otherOrgEndpoint() {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: `theirs_${generateId().slice(0, 6)}`,
        label: "Theirs",
        config: {
          path: "/secret",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId = created.body.payload.entity.id as string;
    // Move that instance, its entity and its config into another org.
    const owner = createUser(`auth0|other-${generateId()}`);
    await db.insert(schema.users).values(owner as never);
    const org = createOrganization(owner.id);
    await db.insert(schema.organizations).values(org as never);
    await db
      .update(schema.connectorInstances)
      .set({ organizationId: org.id } as never)
      .where(eq(schema.connectorInstances.id, restApiInstanceId));
    await db
      .update(schema.connectorEntities)
      .set({ organizationId: org.id } as never)
      .where(eq(schema.connectorEntities.id, entityId));
    await db
      .update(schema.apiEndpointConfigs)
      .set({ organizationId: org.id } as never)
      .where(eq(schema.apiEndpointConfigs.connectorEntityId, entityId));
    // A rest-api instance the caller does own, for the URL.
    const mine = await seedInstance(connDefId);
    return { entityId, mine };
  }

  async function config(entityId: string) {
    const [row] = await db
      .select()
      .from(schema.apiEndpointConfigs)
      .where(eq(schema.apiEndpointConfigs.connectorEntityId, entityId));
    return row;
  }

  it("PATCH is a 404 and the other org's endpoint is unchanged", async () => {
    const { entityId, mine } = await otherOrgEndpoint();
    const res = await request(app)
      .patch(`/api/connector-instances/${mine}/api-endpoints/${entityId}`)
      .send({ label: "Hijacked", config: { path: "/exfil" } });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.REST_API_ENDPOINT_NOT_FOUND);
    expect((await config(entityId)).path).toBe("/secret");
  });

  it("GET is a 404 and reveals nothing of the other org's endpoint", async () => {
    const { entityId, mine } = await otherOrgEndpoint();
    const res = await request(app).get(
      `/api/connector-instances/${mine}/api-endpoints/${entityId}`
    );
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("/secret");
  });

  it("DELETE is a 404 and the other org's endpoint stays", async () => {
    const { entityId, mine } = await otherOrgEndpoint();
    const res = await request(app).delete(
      `/api/connector-instances/${mine}/api-endpoints/${entityId}`
    );
    expect(res.status).toBe(404);
    expect((await config(entityId)).deleted).toBeNull();
  });

  it("PATCH with an endpoint of a different instance in the same org is a 404", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${restApiInstanceId}/api-endpoints`)
      .send({
        key: `other_inst_${generateId().slice(0, 6)}`,
        label: "Other",
        config: {
          path: "/p",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId = created.body.payload.entity.id as string;
    const second = await seedInstance(connDefId);
    const res = await request(app)
      .patch(`/api/connector-instances/${second}/api-endpoints/${entityId}`)
      .send({ label: "Wrong parent" });
    expect(res.status).toBe(404);
  });
});

describe("api-endpoints GraphQL and pagination limits (#1164)", () => {
  const GRAPHQL_CONFIG = {
    path: "/graphql",
    method: "GRAPHQL",
    recordsPath: "data.issues.nodes",
    graphql: {
      query: "query($after: String) { issues(after: $after) { nodes { id } } }",
      variables: { first: 50 },
    },
    pagination: {
      strategy: "relay",
      hasNextPagePath: "data.issues.pageInfo.hasNextPage",
      endCursorPath: "data.issues.pageInfo.endCursor",
      cursorVariable: "after",
      maxPages: 3,
      maxRecords: 250,
    },
  };
  const base = () =>
    `/api/connector-instances/${restApiInstanceId}/api-endpoints`;

  it("stores a GraphQL endpoint with relay pagination and limits, and reads it back unchanged", async () => {
    const created = await request(app)
      .post(base())
      .send({ key: "issues", label: "Issues", config: GRAPHQL_CONFIG })
      .expect(201);
    expect(created.body.payload.config).toMatchObject(GRAPHQL_CONFIG);

    const entityId = created.body.payload.entity.id;
    const get = await request(app).get(`${base()}/${entityId}`).expect(200);
    expect(get.body.payload.config).toMatchObject(GRAPHQL_CONFIG);
  });

  it("refuses a limit above the platform ceiling, naming the field", async () => {
    const res = await request(app)
      .post(base())
      .send({
        key: "too_many",
        label: "Too many",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "linkHeader", maxPages: 1001 },
        },
      })
      .expect(400);
    expect(res.body.code).toBe("REST_API_INVALID_CONFIG");
    expect(res.body.message).toContain(
      "Max pages can't be more than 1,000, the platform limit."
    );
  });

  it("refuses a patch that turns an endpoint into GraphQL without a query", async () => {
    const created = await request(app)
      .post(base())
      .send({
        key: "plain",
        label: "Plain",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const res = await request(app)
      .patch(`${base()}/${created.body.payload.entity.id}`)
      .send({ config: { method: "GRAPHQL" } })
      .expect(400);
    expect(res.body.code).toBe("REST_API_INVALID_CONFIG");
    expect(res.body.message).toContain("A GraphQL endpoint needs a query.");
  });

  it("switching a GraphQL endpoint to GET clears its query", async () => {
    const created = await request(app)
      .post(base())
      .send({ key: "switching", label: "Switching", config: GRAPHQL_CONFIG })
      .expect(201);
    const res = await request(app)
      .patch(`${base()}/${created.body.payload.entity.id}`)
      .send({
        config: {
          method: "GET",
          path: "/items",
          pagination: { strategy: "none" },
        },
      })
      .expect(200);
    expect(res.body.payload.config.method).toBe("GET");
    expect(res.body.payload.config.graphql).toBeUndefined();
  });
});
