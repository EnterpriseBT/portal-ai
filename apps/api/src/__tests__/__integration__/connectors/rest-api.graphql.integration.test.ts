/**
 * GraphQL endpoints on the API connector, end to end (#1164).
 *
 *   1. a relay sync follows pageInfo across three pages, sending the cursor
 *      as a GraphQL variable (null on the first page) in a JSON POST;
 *   2. the draft probe infers columns from a GraphQL response;
 *   3. a 200 with `errors` fails the sync with the upstream message and
 *      writes nothing;
 *   4. errors on page 2 fail the sync and delete nothing;
 *   5. editing the endpoint while its sync runs is refused (409).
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
import type {
  Request,
  Response as ExpressResponse,
  NextFunction,
} from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, and, isNull } from "drizzle-orm";
import postgres from "postgres";
import { lockScopeKey } from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|ci-test-rest-api-graphql";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: ExpressResponse, next: NextFunction) => {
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
  restApiAdapter,
  configureRestApiAdapterDeps,
  __resetRestApiAdapterDepsForTests,
} = await import("../../../adapters/rest-api/rest-api.adapter.js");
const { ProbeCache } =
  await import("../../../adapters/rest-api/probe-cache.util.js");

let connection!: ReturnType<typeof postgres>;
let db!: ReturnType<typeof drizzle>;
let orgId: string;
let userId: string;
let instanceId: string;
let originalFetch: typeof globalThis.fetch;

const QUERY =
  "query($after: String, $first: Int) { repository { issues(first: $first, after: $after) { nodes { id title } pageInfo { hasNextPage endCursor } } } }";

const GRAPHQL_CONFIG = {
  path: "/graphql",
  method: "GRAPHQL",
  recordsPath: "data.repository.issues.nodes",
  idField: "id",
  graphql: { query: QUERY, variables: { first: 2 } },
  pagination: {
    strategy: "relay",
    hasNextPagePath: "data.repository.issues.pageInfo.hasNextPage",
    endCursorPath: "data.repository.issues.pageInfo.endCursor",
    cursorVariable: "after",
  },
};

beforeEach(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
  connection = postgres(process.env.DATABASE_URL, { max: 1 });
  db = drizzle(connection, { schema });

  await teardownOrg(db);
  const seed = await seedUserAndOrg(db, AUTH0_ID);
  orgId = seed.organizationId;
  userId = seed.userId;

  const connDefId = generateId();
  await db.insert(schema.connectorDefinitions).values({
    id: connDefId,
    slug: "rest-api",
    display: "API",
    category: "api",
    authType: "multi",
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

  instanceId = generateId();
  await db.insert(schema.connectorInstances).values({
    id: instanceId,
    connectorDefinitionId: connDefId,
    organizationId: orgId,
    name: "GraphQL API",
    status: "active",
    config: {
      baseUrl: "https://mock.example.com",
      auth: { mode: "none" },
    },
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

  originalFetch = globalThis.fetch;
  __resetRestApiAdapterDepsForTests();
  configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  __resetRestApiAdapterDepsForTests();
  await connection.end();
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** A GraphQL connection page: two issues, with pageInfo. */
function issuesPage(n: number, hasNextPage: boolean) {
  return {
    data: {
      repository: {
        issues: {
          nodes: [
            { id: `i${n * 2 - 1}`, title: `Issue ${n * 2 - 1}` },
            { id: `i${n * 2}`, title: `Issue ${n * 2}` },
          ],
          pageInfo: {
            hasNextPage,
            endCursor: hasNextPage ? `c${n + 1}` : null,
          },
        },
      },
    },
  };
}

/** Serves page n for the cursor `c<n>` (page 1 for a null cursor). */
function relayUpstream(
  pages: number,
  failOn?: { page: number; message: string }
) {
  const fetchMock = jest.fn<typeof fetch>(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as {
      variables: { after: string | null };
    };
    const n = body.variables.after ? Number(body.variables.after.slice(1)) : 1;
    if (failOn && failOn.page === n) {
      return jsonResponse({
        data: issuesPage(n, n < pages).data,
        errors: [{ message: failOn.message }],
      });
    }
    return jsonResponse(issuesPage(n, n < pages));
  });
  globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  return fetchMock;
}

async function createEndpoint() {
  const created = await request(app)
    .post(`/api/connector-instances/${instanceId}/api-endpoints`)
    .send({ key: "issues", label: "Issues", config: GRAPHQL_CONFIG })
    .expect(201);
  return created.body.payload.entity.id as string;
}

async function loadInstance() {
  const [row] = await db
    .select()
    .from(schema.connectorInstances)
    .where(eq(schema.connectorInstances.id, instanceId));
  return row;
}

async function activeRecords(entityId: string) {
  return db
    .select()
    .from(schema.entityRecords)
    .where(
      and(
        eq(schema.entityRecords.connectorEntityId, entityId),
        isNull(schema.entityRecords.deleted)
      )
    );
}

const sync = async () =>
  restApiAdapter.syncInstance!((await loadInstance()) as never, userId);

describe("API connector — GraphQL endpoints (#1164)", () => {
  it("a relay sync follows pageInfo across three pages, the cursor travelling as a variable", async () => {
    const entityId = await createEndpoint();
    const fetchMock = relayUpstream(3);

    const result = await sync();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sent = fetchMock.mock.calls.map(([, init]) => ({
      method: init?.method,
      contentType: new Headers(init?.headers).get("content-type"),
      variables: (JSON.parse(String(init?.body)) as { variables: unknown })
        .variables,
    }));
    expect(sent).toEqual([
      {
        method: "POST",
        contentType: "application/json",
        variables: { first: 2, after: null },
      },
      {
        method: "POST",
        contentType: "application/json",
        variables: { first: 2, after: "c2" },
      },
      {
        method: "POST",
        contentType: "application/json",
        variables: { first: 2, after: "c3" },
      },
    ]);
    expect(result.recordCounts.created).toBe(6);
    expect(
      (await activeRecords(entityId)).map((r) => r.sourceId).sort()
    ).toEqual(["i1", "i2", "i3", "i4", "i5", "i6"]);
  });

  it("the draft probe infers columns from a GraphQL response", async () => {
    relayUpstream(1);

    const res = await request(app)
      .post("/api/connector-instances/probe-endpoint-draft")
      .send({
        baseUrl: "https://mock.example.com",
        auth: { mode: "none" },
        credentials: null,
        endpoint: GRAPHQL_CONFIG,
      })
      .expect(200);

    expect(
      res.body.payload.columns.map((c: { key: string }) => c.key).sort()
    ).toEqual(["id", "title"]);
  });

  it("a 200 with errors fails the sync with the upstream message and writes nothing", async () => {
    const entityId = await createEndpoint();
    relayUpstream(3, { page: 1, message: "Bad credentials" });

    await expect(sync()).rejects.toMatchObject({
      code: "REST_API_GRAPHQL_ERRORS",
      message: "The API returned GraphQL errors: Bad credentials",
    });
    expect(await activeRecords(entityId)).toHaveLength(0);
  });

  it("errors on page 2 fail the sync, keep page 1's records, and delete nothing", async () => {
    const entityId = await createEndpoint();
    relayUpstream(3);
    await sync();
    expect(await activeRecords(entityId)).toHaveLength(6);

    relayUpstream(3, { page: 2, message: "Rate limit exceeded" });
    await expect(sync()).rejects.toMatchObject({
      code: "REST_API_GRAPHQL_ERRORS",
    });
    expect(await activeRecords(entityId)).toHaveLength(6);
  });

  it("editing the endpoint while its sync runs is refused", async () => {
    const entityId = await createEndpoint();
    await db.insert(schema.jobs).values({
      id: generateId(),
      organizationId: orgId,
      type: "connector_sync",
      status: "active",
      progress: 0,
      metadata: {},
      attempts: 0,
      maxAttempts: 3,
      lockScopes: [lockScopeKey({ kind: "connectorInstance", id: instanceId })],
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    const res = await request(app)
      .patch(`/api/connector-instances/${instanceId}/api-endpoints/${entityId}`)
      .send({
        config: {
          pagination: { ...GRAPHQL_CONFIG.pagination, maxPages: 5 },
        },
      })
      .expect(409);
    expect(res.body.code).toBe("ENTITY_LOCKED_BY_JOB");
  });
});
